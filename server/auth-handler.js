import {
    authConfiguration, cookieName, readCookie, makeCookie, validPostOrigin, jsonResponse,
    SESSION_SECONDS, CHALLENGE_SECONDS, PENDING_SECONDS, isLocalDevelopment, requireLocation
} from './security.js';
import {
    createToken, validToken, hasSession, hasPendingLocation, validChallenge, visitIdFromToken
} from './tokens.js';
import { verifyPassword } from './credentials.js';
import { checkLoginRateLimit } from './rate-limit.js';
import { appendEvent, buildLogEntry, sanitizeLocation } from './activity-log.js';

export async function readSmallJson(request, maxBytes = 4096) {
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        return { error: 'Use a JSON request.', status: 415 };
    }
    const reader = request.body?.getReader();
    if (!reader) return { error: 'Request body is required.', status: 400 };
    const chunks = [];
    let bytes = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            bytes += value.byteLength;
            if (bytes > maxBytes) {
                await reader.cancel();
                return { error: 'Request is too large.', status: 413 };
            }
            chunks.push(Buffer.from(value));
        }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid JSON');
        return { body };
    } catch { return { error: 'Request could not be read. Try again.', status: 400 }; }
}

export async function handleAuth(request, { env = process.env, rateLimit = checkLoginRateLimit, logEvent = appendEvent } = {}) {
    if (!['GET', 'POST'].includes(request.method)) return jsonResponse({ error: 'Method not allowed.' }, 405, { Allow: 'GET, POST' });
    if (new URL(request.url).protocol !== 'https:' && !isLocalDevelopment(request, env)) {
        return jsonResponse({ error: 'Use a secure connection.' }, 403);
    }
    let configuration;
    try { configuration = authConfiguration(env); }
    catch { return jsonResponse({ error: 'Book access is not configured yet. Contact the owner.' }, 503); }

    const locationRequired = requireLocation(env);

    if (request.method === 'GET') {
        const site = request.headers.get('sec-fetch-site');
        if (site && site !== 'same-origin' && site !== 'none') return jsonResponse({ error: 'Open the login page directly.' }, 403);
        let csrfToken = readCookie(request, cookieName('challenge', request, env));
        if (!validToken(csrfToken, 'challenge', request, configuration)) csrfToken = createToken('challenge', request, configuration);
        return jsonResponse({
            authenticated: hasSession(request, configuration, env),
            pendingLocation: hasPendingLocation(request, configuration, env),
            requireLocation: locationRequired,
            csrfToken
        }, 200, {
            'Set-Cookie': makeCookie('challenge', csrfToken, CHALLENGE_SECONDS, request, env)
        });
    }
    if (!validPostOrigin(request, env)) return jsonResponse({ error: 'Open the login page and try again.' }, 403);
    const parsed = await readSmallJson(request, 4096);
    if (parsed.error) return jsonResponse({ error: parsed.error }, parsed.status);
    const { action, csrfToken, password, location, clientMeta } = parsed.body;
    if (!validChallenge(request, csrfToken, configuration, env)) {
        return jsonResponse({ error: 'Login form expired. Reload the page and try again.' }, 403);
    }
    if (action === 'logout') {
        const sessionCookie = readCookie(request, cookieName('session', request, env));
        if (validToken(sessionCookie, 'session', request, configuration)) {
            await logEvent(buildLogEntry(request, 'book_logout', {
                visitId: visitIdFromToken(sessionCookie),
                clientMeta
            }, env), env);
        }
        const response = jsonResponse({ ok: true }, 200, {
            'Clear-Site-Data': '"cache"',
            'Set-Cookie': makeCookie('session', '', 0, request, env)
        });
        response.headers.append('Set-Cookie', makeCookie('pending', '', 0, request, env));
        response.headers.append('Set-Cookie', makeCookie('challenge', '', 0, request, env));
        return response;
    }
    if (action === 'complete-location') {
        const pendingCookie = readCookie(request, cookieName('pending', request, env));
        if (!validToken(pendingCookie, 'pending', request, configuration)) {
            return jsonResponse({ error: 'Login step expired. Enter the book password again.' }, 401);
        }
        const cleanLocation = sanitizeLocation(location);
        if (locationRequired && !cleanLocation) {
            return jsonResponse({ error: 'Location access is required to open this book.' }, 400);
        }
        const sessionToken = createToken('session', request, configuration);
        await logEvent(buildLogEntry(request, 'book_login_success', {
            visitId: visitIdFromToken(sessionToken),
            location: cleanLocation,
            clientMeta,
            details: { reason: 'location-verified' }
        }, env), env);
        const response = jsonResponse({ ok: true }, 200, {
            'Set-Cookie': makeCookie('session', sessionToken, SESSION_SECONDS, request, env)
        });
        response.headers.append('Set-Cookie', makeCookie('pending', '', 0, request, env));
        return response;
    }
    if (action !== 'login') return jsonResponse({ error: 'Unknown action.' }, 400);
    if (typeof password !== 'string' || !password || Buffer.byteLength(password, 'utf8') > 256) {
        return jsonResponse({ error: 'Enter your book password.' }, 400);
    }
    let limit;
    try { limit = await rateLimit(request, configuration, env, 'book'); }
    catch { return jsonResponse({ error: 'Book access is temporarily unavailable. Try again later.' }, 503); }
    if (limit.error === 'not-found' || typeof limit.rateLimited !== 'boolean') {
        return jsonResponse({ error: 'Book access is temporarily unavailable. Try again later.' }, 503);
    }
    if (limit.rateLimited) {
        await logEvent(buildLogEntry(request, 'book_login_rate_limited', {
            visitId: visitIdFromToken(csrfToken),
            clientMeta
        }, env), env);
        return jsonResponse({ error: 'Too many attempts. Wait a few minutes and try again.' }, 429, { 'Retry-After': '300' });
    }
    if (!await verifyPassword(password, configuration)) {
        await logEvent(buildLogEntry(request, 'book_login_failed', {
            visitId: visitIdFromToken(csrfToken),
            clientMeta,
            details: { passwordLength: Buffer.byteLength(password, 'utf8') }
        }, env), env);
        return jsonResponse({ error: 'That password is not correct. Try again.' }, 401);
    }
    const cleanLocation = sanitizeLocation(location);
    if (locationRequired && !cleanLocation) {
        const pendingToken = createToken('pending', request, configuration);
        await logEvent(buildLogEntry(request, 'book_password_verified', {
            visitId: visitIdFromToken(pendingToken),
            clientMeta,
            details: { reason: 'awaiting-location' }
        }, env), env);
        return jsonResponse({ ok: true, needsLocation: true }, 200, {
            'Set-Cookie': makeCookie('pending', pendingToken, PENDING_SECONDS, request, env)
        });
    }
    const sessionToken = createToken('session', request, configuration);
    await logEvent(buildLogEntry(request, 'book_login_success', {
        visitId: visitIdFromToken(sessionToken),
        location: cleanLocation,
        clientMeta
    }, env), env);
    const response = jsonResponse({ ok: true, needsLocation: false }, 200, {
        'Set-Cookie': makeCookie('session', sessionToken, SESSION_SECONDS, request, env)
    });
    response.headers.append('Set-Cookie', makeCookie('pending', '', 0, request, env));
    return response;
}
