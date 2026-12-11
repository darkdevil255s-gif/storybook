import {
    adminConfiguration, cookieName, readCookie, makeCookie, validPostOrigin, jsonResponse,
    ADMIN_SECONDS, CHALLENGE_SECONDS, isLocalDevelopment
} from './security.js';
import { createToken, validToken, hasAdminSession, validAdminChallenge } from './tokens.js';
import { verifyPassword } from './credentials.js';
import { checkLoginRateLimit } from './rate-limit.js';
import { readSmallJson } from './auth-handler.js';
import { readEvents, clearEvents, summarizeEvents, storageStatus } from './activity-log.js';

export async function handleAdmin(request, { env = process.env, rateLimit = checkLoginRateLimit } = {}) {
    if (!['GET', 'POST'].includes(request.method)) return jsonResponse({ error: 'Method not allowed.' }, 405, { Allow: 'GET, POST' });
    if (new URL(request.url).protocol !== 'https:' && !isLocalDevelopment(request, env)) {
        return jsonResponse({ error: 'Use a secure connection.' }, 403);
    }
    let configuration;
    try { configuration = adminConfiguration(env); }
    catch { return jsonResponse({ error: 'Admin access is not configured yet.' }, 503); }

    if (request.method === 'GET') {
        const site = request.headers.get('sec-fetch-site');
        if (site && site !== 'same-origin' && site !== 'none') return jsonResponse({ error: 'Open the admin page directly.' }, 403);
        const url = new URL(request.url);
        const authenticated = hasAdminSession(request, configuration, env);
        if (!authenticated && url.searchParams.get('view') === 'logs') {
            return jsonResponse({ error: 'Admin login required.' }, 401);
        }
        let csrfToken = readCookie(request, cookieName('admin-challenge', request, env));
        if (!validToken(csrfToken, 'admin-challenge', request, configuration)) {
            csrfToken = createToken('admin-challenge', request, configuration);
        }
        const cookieHeader = makeCookie('admin-challenge', csrfToken, CHALLENGE_SECONDS, request, env);
        if (!authenticated) {
            return jsonResponse({ authenticated: false, csrfToken, storage: storageStatus(env) }, 200, {
                'Set-Cookie': cookieHeader
            });
        }
        try {
            const limit = Number(url.searchParams.get('limit') || 500);
            const { events, storage } = await readEvents(limit, env);
            return jsonResponse({
                authenticated: true,
                csrfToken,
                storage,
                summary: summarizeEvents(events),
                events
            }, 200, { 'Set-Cookie': cookieHeader });
        } catch {
            return jsonResponse({ error: 'Could not read activity logs.' }, 500, { 'Set-Cookie': cookieHeader });
        }
    }

    if (!validPostOrigin(request, env)) return jsonResponse({ error: 'Open the admin page and try again.' }, 403);
    const parsed = await readSmallJson(request, 2048);
    if (parsed.error) return jsonResponse({ error: parsed.error }, parsed.status);
    const { action, csrfToken, password } = parsed.body;
    if (!validAdminChallenge(request, csrfToken, configuration, env)) {
        return jsonResponse({ error: 'Admin form expired. Reload the page and try again.' }, 403);
    }
    if (action === 'logout') {
        const response = jsonResponse({ ok: true }, 200, {
            'Clear-Site-Data': '"cache"',
            'Set-Cookie': makeCookie('admin', '', 0, request, env)
        });
        response.headers.append('Set-Cookie', makeCookie('admin-challenge', '', 0, request, env));
        return response;
    }
    if (action === 'clear') {
        if (!hasAdminSession(request, configuration, env)) {
            return jsonResponse({ error: 'Admin login required.' }, 401);
        }
        await clearEvents(env);
        return jsonResponse({ ok: true }, 200);
    }
    if (action !== 'login') return jsonResponse({ error: 'Unknown action.' }, 400);
    if (typeof password !== 'string' || !password || Buffer.byteLength(password, 'utf8') > 256) {
        return jsonResponse({ error: 'Enter the admin password.' }, 400);
    }
    let limit;
    try { limit = await rateLimit(request, configuration, env, 'admin'); }
    catch { return jsonResponse({ error: 'Admin access is temporarily unavailable. Try again later.' }, 503); }
    if (limit.error === 'not-found' || typeof limit.rateLimited !== 'boolean') {
        return jsonResponse({ error: 'Admin access is temporarily unavailable. Try again later.' }, 503);
    }
    if (limit.rateLimited) {
        return jsonResponse({ error: 'Too many attempts. Wait a few minutes and try again.' }, 429, { 'Retry-After': '300' });
    }
    if (!await verifyPassword(password, configuration)) {
        return jsonResponse({ error: 'That admin password is not correct.' }, 401);
    }
    return jsonResponse({ ok: true }, 200, {
        'Set-Cookie': makeCookie('admin', createToken('admin', request, configuration), ADMIN_SECONDS, request, env)
    });
}
