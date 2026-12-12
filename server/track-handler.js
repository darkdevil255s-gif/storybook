import {
    authConfiguration, adminConfiguration, cookieName, readCookie, validPostOrigin, jsonResponse, isLocalDevelopment
} from './security.js';
import { validToken, validChallenge, hasAdminSession, visitIdFromToken } from './tokens.js';
import { readSmallJson } from './auth-handler.js';
import { appendEvent, buildLogEntry } from './activity-log.js';

const PRE_LOGIN_EVENTS = new Set(['login_visit', 'location_denied', 'location_unavailable']);
const SESSION_EVENTS = new Set([
    'book_opened', 'chapter_opened', 'chapter_unlock_attempt', 'chapter_progress',
    'chapter_quiz', 'chapter_music', 'chapter_end', 'chapter_restart',
    'page_leave', 'location_updated', 'contact_shared', 'contact_declined'
]);

export async function handleTrack(request, { env = process.env, logEvent = appendEvent } = {}) {
    if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed.' }, 405, { Allow: 'POST' });
    if (new URL(request.url).protocol !== 'https:' && !isLocalDevelopment(request, env)) {
        return jsonResponse({ error: 'Use a secure connection.' }, 403);
    }
    let configuration;
    try { configuration = authConfiguration(env); }
    catch { return jsonResponse({ error: 'Book access is not configured yet.' }, 503); }

    if (!validPostOrigin(request, env)) return jsonResponse({ error: 'Invalid origin.' }, 403);
    const parsed = await readSmallJson(request, 4096);
    if (parsed.error) return jsonResponse({ error: parsed.error }, parsed.status);

    const { event, csrfToken, details, location, clientMeta, contact } = parsed.body;
    if (typeof event !== 'string') return jsonResponse({ error: 'Event name is required.' }, 400);

    const sessionCookie = readCookie(request, cookieName('session', request, env));
    const pendingCookie = readCookie(request, cookieName('pending', request, env));
    const hasValidSession = validToken(sessionCookie, 'session', request, configuration);
    const hasValidPending = validToken(pendingCookie, 'pending', request, configuration);
    const hasValidChallenge = validChallenge(request, csrfToken, configuration, env);

    if (!hasValidSession && !hasValidPending && !hasValidChallenge) {
        return jsonResponse({ error: 'Authentication required.' }, 401);
    }
    if (hasValidSession) {
        if (!SESSION_EVENTS.has(event) && !PRE_LOGIN_EVENTS.has(event)) {
            return jsonResponse({ error: 'Unknown event.' }, 400);
        }
    } else if (!PRE_LOGIN_EVENTS.has(event)) {
        return jsonResponse({ error: 'Book session required.' }, 403);
    }

    let isAdmin = false;
    try {
        const adminConfig = adminConfiguration(env);
        isAdmin = hasAdminSession(request, adminConfig, env);
    } catch { /* Admin config is optional for reader tracking. */ }

    const visitId = visitIdFromToken(hasValidSession ? sessionCookie : (hasValidPending ? pendingCookie : csrfToken));
    const mergedDetails = isAdmin ? { ...(details && typeof details === 'object' ? details : {}), isAdmin: true } : details;
    const mergedMeta = (contact && typeof contact === 'object' && hasValidSession)
        ? { ...(clientMeta && typeof clientMeta === 'object' ? clientMeta : {}), contact }
        : clientMeta;
    const entry = buildLogEntry(request, event, {
        visitId,
        details: mergedDetails,
        location: hasValidSession ? location : null,
        clientMeta: mergedMeta
    }, env);
    const result = await logEvent(entry, env);
    return jsonResponse({ ok: true, stored: Boolean(result?.stored) }, 200);
}
