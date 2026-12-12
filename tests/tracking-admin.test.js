import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import proxy from '../proxy.js';
import { handleAuth } from '../server/auth-handler.js';
import { handleTrack } from '../server/track-handler.js';
import { handleAdmin } from '../server/admin-handler.js';
import { hashPassword } from '../server/credentials.js';
import { appendEvent, readEvents, clearEvents, buildLogEntry } from '../server/activity-log.js';

const bookPhrase = randomBytes(18).toString('base64url');
const adminPhrase = randomBytes(18).toString('base64url');
const origin = 'https://example.test';
const passRateLimit = async () => ({ rateLimited: false });

async function makeEnv(extra = {}) {
    return {
        BOOK_PASSWORD_HASH: await hashPassword(bookPhrase),
        BOOK_ADMIN_PASSWORD_HASH: await hashPassword(adminPhrase, { minLength: 8 }),
        BOOK_SESSION_SECRET: randomBytes(32).toString('base64url'),
        BOOK_AUTH_RATE_LIMIT_ID: 'book-login',
        BOOK_REQUIRE_LOCATION: 'true',
        NODE_ENV: 'production',
        ...extra
    };
}

async function getBookChallenge(env) {
    const res = await handleAuth(new Request(origin + '/api/auth', { headers: { 'sec-fetch-site': 'same-origin' } }), { env });
    const body = await res.json();
    return { csrfToken: body.csrfToken, cookie: res.headers.get('set-cookie').split(';')[0], body };
}

async function getAdminChallenge(env) {
    const res = await handleAdmin(new Request(origin + '/api/admin', { headers: { 'sec-fetch-site': 'same-origin' } }), { env });
    const body = await res.json();
    return { csrfToken: body.csrfToken, cookie: res.headers.get('set-cookie').split(';')[0], body };
}

test('location gate blocks book access until valid GPS coordinates are submitted', async () => {
    const env = await makeEnv();
    const events = [];
    const logEvent = async entry => { events.push(entry); return { stored: true }; };
    const state = await getBookChallenge(env);
    assert.equal(state.body.requireLocation, true);

    const step1 = await handleAuth(new Request(origin + '/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: state.cookie, 'sec-fetch-site': 'same-origin' },
        body: JSON.stringify({ action: 'login', password: bookPhrase, csrfToken: state.csrfToken })
    }), { env, rateLimit: passRateLimit, logEvent });
    assert.equal(step1.status, 200);
    const step1Body = await step1.json();
    assert.equal(step1Body.needsLocation, true);
    const pendingCookie = step1.headers.get('set-cookie').split(';')[0];
    assert.ok(pendingCookie.startsWith('__Host-book-pending='));

    // Pending cookie alone must NOT pass middleware for book pages or media.
    const oldEnv = { ...process.env };
    Object.assign(process.env, env);
    try {
        assert.equal(proxy(new Request(origin + '/index.html', { headers: { Cookie: pendingCookie } })).status, 303);
        assert.equal(proxy(new Request(origin + '/chapters/04-one-last-time-perhaps/assets/kalle-kalle.mp3', { headers: { Cookie: pendingCookie } })).status, 401);
    } finally {
        process.env = oldEnv;
    }

    // Missing or invalid coordinates fail closed.
    const badLoc = await handleAuth(new Request(origin + '/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: `${state.cookie}; ${pendingCookie}`, 'sec-fetch-site': 'same-origin' },
        body: JSON.stringify({ action: 'complete-location', csrfToken: state.csrfToken, location: { latitude: 999, longitude: 0 } })
    }), { env, logEvent });
    assert.equal(badLoc.status, 400);

    // Valid coordinates upgrade to full session cookie and log GPS.
    const step2 = await handleAuth(new Request(origin + '/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: `${state.cookie}; ${pendingCookie}`, 'sec-fetch-site': 'same-origin' },
        body: JSON.stringify({
            action: 'complete-location',
            csrfToken: state.csrfToken,
            location: { latitude: 19.07609, longitude: 72.877426, accuracy: 18.4 }
        })
    }), { env, logEvent });
    assert.equal(step2.status, 200);
    const cookies = step2.headers.getSetCookie();
    assert.ok(cookies.some(c => c.startsWith('__Host-book-session=')));
    assert.ok(cookies.some(c => c.startsWith('__Host-book-pending=;') && c.includes('Max-Age=0')));
    const successLog = events.find(e => e.event === 'book_login_success');
    assert.equal(successLog.gps.latitude, 19.07609);
    assert.equal(successLog.gps.accuracy, 18);
});

test('failed book login never logs the submitted password', async () => {
    const env = await makeEnv({ BOOK_REQUIRE_LOCATION: 'false' });
    const events = [];
    const state = await getBookChallenge(env);
    const wrongGuess = 'incorrect-' + randomBytes(6).toString('hex');
    const res = await handleAuth(new Request(origin + '/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: state.cookie, 'sec-fetch-site': 'same-origin' },
        body: JSON.stringify({ action: 'login', password: wrongGuess, csrfToken: state.csrfToken })
    }), { env, rateLimit: passRateLimit, logEvent: async e => { events.push(e); return { stored: true }; } });
    assert.equal(res.status, 401);
    assert.equal(events.length, 1);
    assert.equal(events[0].event, 'book_login_failed');
    assert.ok(!JSON.stringify(events[0]).includes(wrongGuess));
});

test('tracking endpoint enforces auth, event allowlists and sanitization', async () => {
    const env = await makeEnv({ BOOK_REQUIRE_LOCATION: 'false' });
    const events = [];
    const logEvent = async e => { events.push(e); return { stored: true }; };

    // Unauthenticated caller rejected.
    const anon = await handleTrack(new Request(origin + '/api/track', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: origin, 'sec-fetch-site': 'same-origin' },
        body: JSON.stringify({ event: 'chapter_opened', details: { chapter: '01-kiddo' } })
    }), { env, logEvent });
    assert.equal(anon.status, 401);

    // Challenge-only caller can log pre-login events, NOT chapter events.
    const state = await getBookChallenge(env);
    const preLoginOk = await handleTrack(new Request(origin + '/api/track', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: state.cookie, 'sec-fetch-site': 'same-origin' },
        body: JSON.stringify({ event: 'location_denied', csrfToken: state.csrfToken, details: { code: 1 } })
    }), { env, logEvent });
    assert.equal(preLoginOk.status, 200);

    const preLoginBlocked = await handleTrack(new Request(origin + '/api/track', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: state.cookie, 'sec-fetch-site': 'same-origin' },
        body: JSON.stringify({ event: 'chapter_unlock_attempt', csrfToken: state.csrfToken, details: { chapter: '04-one-last-time-perhaps', attempt: 'stay' } })
    }), { env, logEvent });
    assert.equal(preLoginBlocked.status, 403);

    // Full session caller can log chapter events and control chars are stripped.
    const loginRes = await handleAuth(new Request(origin + '/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: state.cookie, 'sec-fetch-site': 'same-origin' },
        body: JSON.stringify({ action: 'login', password: bookPhrase, csrfToken: state.csrfToken })
    }), { env, rateLimit: passRateLimit, logEvent });
    const sessionCookie = loginRes.headers.get('set-cookie').split(';')[0];

    const trackRes = await handleTrack(new Request(origin + '/api/track', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: sessionCookie, 'sec-fetch-site': 'same-origin' },
        body: JSON.stringify({
            event: 'chapter_unlock_attempt',
            details: { chapter: '04-one-last-time-perhaps', success: false, attempt: 'hello\n\x00world', attemptNumber: 1 },
            clientMeta: {
                deviceModel: { model: 'Pixel 8 Pro', osVersion: '14.0.0', architecture: 'arm' },
                contact: { name: 'Test Name', tel: '+91 98765 43210', emails: ['reader@example.com', 'not-an-email'] }
            }
        })
    }), { env, logEvent });
    assert.equal(trackRes.status, 200);
    const logged = events.find(e => e.event === 'chapter_unlock_attempt');
    assert.equal(logged.details.attempt, 'hello  world');
    assert.equal(logged.client.deviceModel.model, 'Pixel 8 Pro');
    assert.equal(logged.client.contact.tel, '+91 98765 43210');
    assert.deepEqual(logged.client.contact.emails, ['reader@example.com']);
});

test('admin endpoint isolates reader sessions, enforces admin password and clears logs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'book-log-test-'));
    const logFile = join(dir, 'activity.jsonl');
    try {
        const env = await makeEnv({
            BOOK_REQUIRE_LOCATION: 'false',
            BOOK_DEV_MODE: 'true',
            VERCEL: '0',
            BOOK_LOG_FILE: logFile
        });
        const localOrigin = 'http://127.0.0.1:8766';
        const req = (path, opts = {}) => new Request(localOrigin + path, opts);

        // /admin redirects to /admin.html.
        const redir = proxy(new Request(origin + '/admin'));
        assert.equal(redir.status, 303);
        assert.ok(redir.headers.get('location').endsWith('/admin.html'));

        // Missing admin hash fails closed.
        const noAdmin = await handleAdmin(req('/api/admin'), { env: { ...env, BOOK_ADMIN_PASSWORD_HASH: '' } });
        assert.equal(noAdmin.status, 503);

        // Write one sample event to local log file.
        await appendEvent(buildLogEntry(req('/api/track', {
            headers: { 'x-vercel-ip-city': 'Pune', 'x-vercel-ip-country': 'IN', 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile Safari/604.1' }
        }), 'chapter_unlock_attempt', {
            visitId: 'visit123',
            details: { chapter: '04-one-last-time-perhaps', success: true, attempt: 'stay', attemptNumber: 1 },
            location: { latitude: 18.5204, longitude: 73.8567, accuracy: 25 }
        }, env), env);

        // Reader session cookie cannot read logs or clear logs.
        const bookState = await handleAuth(req('/api/auth', { headers: { 'sec-fetch-site': 'same-origin' } }), { env });
        const bookBody = await bookState.json();
        const bookCookie = bookState.headers.get('set-cookie').split(';')[0];
        const bookLogin = await handleAuth(req('/api/auth', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: localOrigin, Cookie: bookCookie, 'sec-fetch-site': 'same-origin' },
            body: JSON.stringify({ action: 'login', password: bookPhrase, csrfToken: bookBody.csrfToken })
        }), { env, rateLimit: passRateLimit });
        const readerSession = bookLogin.headers.get('set-cookie').split(';')[0];

        const adminChallengeRes = await handleAdmin(req('/api/admin', { headers: { 'sec-fetch-site': 'same-origin', Cookie: readerSession } }), { env });
        const adminChallengeBody = await adminChallengeRes.json();
        assert.equal(adminChallengeBody.authenticated, false);
        assert.equal(adminChallengeBody.events, undefined);
        const adminChallengeCookie = adminChallengeRes.headers.get('set-cookie').split(';')[0];

        const readerLogsAttempt = await handleAdmin(req('/api/admin?view=logs', { headers: { Cookie: readerSession } }), { env });
        assert.equal(readerLogsAttempt.status, 401);

        // Wrong admin password rejected.
        const wrongAdmin = await handleAdmin(req('/api/admin', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: localOrigin, Cookie: adminChallengeCookie, 'sec-fetch-site': 'same-origin' },
            body: JSON.stringify({ action: 'login', password: bookPhrase, csrfToken: adminChallengeBody.csrfToken })
        }), { env, rateLimit: passRateLimit });
        assert.equal(wrongAdmin.status, 401);

        // Correct admin password gets admin cookie and reads logs.
        const okAdmin = await handleAdmin(req('/api/admin', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: localOrigin, Cookie: adminChallengeCookie, 'sec-fetch-site': 'same-origin' },
            body: JSON.stringify({ action: 'login', password: adminPhrase, csrfToken: adminChallengeBody.csrfToken })
        }), { env, rateLimit: passRateLimit });
        assert.equal(okAdmin.status, 200);
        const adminCookie = okAdmin.headers.get('set-cookie').split(';')[0];

        const logsRes = await handleAdmin(req('/api/admin', { headers: { Cookie: `${adminCookie}; ${adminChallengeCookie}` } }), { env });
        assert.equal(logsRes.status, 200);
        const logsData = await logsRes.json();
        assert.equal(logsData.authenticated, true);
        assert.equal(logsData.events.length, 2);
        assert.equal(logsData.events[0].event, 'book_login_success');
        assert.equal(logsData.events[1].event, 'chapter_unlock_attempt');
        assert.equal(logsData.events[1].server.geo.city, 'Pune');
        assert.equal(logsData.events[1].details.attempt, 'stay');
        assert.equal(logsData.summary.gpsCaptures, 1);
        assert.equal(logsData.summary.bookUnlocks, 1);

        // Clear logs requires admin session + CSRF.
        const clearRes = await handleAdmin(req('/api/admin', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: localOrigin, Cookie: `${adminCookie}; ${adminChallengeCookie}`, 'sec-fetch-site': 'same-origin' },
            body: JSON.stringify({ action: 'clear', csrfToken: adminChallengeBody.csrfToken })
        }), { env });
        assert.equal(clearRes.status, 200);
        const afterClear = await readEvents(50, env);
        assert.equal(afterClear.events.length, 0);
        await clearEvents(env);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('Upstash Redis REST pipeline stores and reads events when configured', async () => {
    const stored = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        assert.equal(url, 'https://redis.example.test/pipeline');
        assert.equal(init.headers.Authorization, 'Bearer test-token');
        const cmds = JSON.parse(init.body);
        const out = [];
        for (const cmd of cmds) {
            if (cmd[0] === 'LPUSH') { stored.unshift(cmd[2]); out.push({ result: stored.length }); }
            else if (cmd[0] === 'LTRIM') { stored.splice(cmd[3] + 1); out.push({ result: 'OK' }); }
            else if (cmd[0] === 'LRANGE') { out.push({ result: stored.slice(cmd[2], cmd[3] + 1) }); }
            else if (cmd[0] === 'DEL') { stored.length = 0; out.push({ result: 1 }); }
        }
        return new Response(JSON.stringify(out), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    try {
        const env = { UPSTASH_REDIS_REST_URL: 'https://redis.example.test', UPSTASH_REDIS_REST_TOKEN: 'test-token' };
        const entry = buildLogEntry(new Request(origin + '/api/track'), 'book_opened', { visitId: 'v1' }, env);
        const write = await appendEvent(entry, env);
        assert.equal(write.stored, true);
        assert.equal(write.mode, 'upstash-redis');
        const read = await readEvents(10, env);
        assert.equal(read.events.length, 1);
        assert.equal(read.events[0].event, 'book_opened');
        await clearEvents(env);
        assert.equal(stored.length, 0);
    } finally {
        globalThis.fetch = originalFetch;
    }
});
