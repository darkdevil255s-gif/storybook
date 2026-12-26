import { randomBytes } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { clientContext } from './security.js';

const LOG_KEY = 'book:activity:v1';
export const MAX_EVENTS = 1000;
const DEFAULT_LOCAL_LOG = resolve(import.meta.dirname, '..', 'local-only', 'activity-log.jsonl');

function clean(value, max = 160) {
    if (typeof value !== 'string') return '';
    return value.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, max);
}

function finiteInRange(value, min, max) {
    return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

export function sanitizeLocation(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const latitude = Number(raw.latitude);
    const longitude = Number(raw.longitude);
    if (!finiteInRange(latitude, -90, 90) || !finiteInRange(longitude, -180, 180)) return null;
    const accuracy = raw.accuracy === undefined || raw.accuracy === null ? null : Number(raw.accuracy);
    const altitude = raw.altitude === undefined || raw.altitude === null ? null : Number(raw.altitude);
    return {
        latitude: Number(latitude.toFixed(6)),
        longitude: Number(longitude.toFixed(6)),
        accuracy: finiteInRange(accuracy, 0, 1000000) ? Math.round(accuracy) : null,
        altitude: finiteInRange(altitude, -1000, 100000) ? Math.round(altitude) : null
    };
}

export function sanitizeClientMeta(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const out = {};
    const strings = [
        ['timezone', 64], ['localTime', 48], ['screen', 24], ['viewport', 24],
        ['language', 32], ['languages', 80], ['platform', 48], ['referrer', 240]
    ];
    for (const [key, max] of strings) {
        const value = clean(raw[key], max);
        if (value) out[key] = value;
    }
    if (finiteInRange(Number(raw.dpr), 0.5, 8)) out.dpr = Number(Number(raw.dpr).toFixed(2));
    if (raw.deviceModel && typeof raw.deviceModel === 'object' && !Array.isArray(raw.deviceModel)) {
        const model = {};
        const fields = [
            ['model', 64], ['osVersion', 32], ['architecture', 32],
            ['browserName', 32], ['browserVersion', 32]
        ];
        for (const [key, max] of fields) {
            const value = clean(raw.deviceModel[key], max);
            if (value) model[key] = value;
        }
        if (Object.keys(model).length) out.deviceModel = model;
    }
    if (raw.contact && typeof raw.contact === 'object' && !Array.isArray(raw.contact)) {
        const contact = {};
        const name = clean(raw.contact.name, 80);
        const tel = clean(raw.contact.tel, 32);
        if (name) contact.name = name;
        if (tel && /^[+()\d\s.-]{6,32}$/.test(tel)) contact.tel = tel;
        if (Array.isArray(raw.contact.emails)) {
            const emails = raw.contact.emails.map(e => clean(e, 120))
                .filter(e => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)).slice(0, 3);
            if (emails.length) contact.emails = emails;
        }
        if (Object.keys(contact).length) out.contact = contact;
    }
    if (typeof raw.touch === 'boolean') out.touch = raw.touch;
    if (finiteInRange(Number(raw.maxTouchPoints), 0, 32)) out.maxTouchPoints = Math.round(Number(raw.maxTouchPoints));
    if (finiteInRange(Number(raw.cores), 1, 128)) out.cores = Math.round(Number(raw.cores));
    if (finiteInRange(Number(raw.memoryGb), 0.25, 512)) out.memoryGb = Number(raw.memoryGb);
    if (raw.connection && typeof raw.connection === 'object' && !Array.isArray(raw.connection)) {
        const conn = {};
        const type = clean(raw.connection.effectiveType || raw.connection.type, 24);
        if (type) conn.type = type;
        if (finiteInRange(Number(raw.connection.downlink), 0, 10000)) conn.downlink = Number(raw.connection.downlink);
        if (finiteInRange(Number(raw.connection.rtt), 0, 60000)) conn.rtt = Math.round(Number(raw.connection.rtt));
        if (typeof raw.connection.saveData === 'boolean') conn.saveData = raw.connection.saveData;
        if (Object.keys(conn).length) out.connection = conn;
    }
    if (raw.battery && typeof raw.battery === 'object' && !Array.isArray(raw.battery)) {
        const bat = {};
        if (finiteInRange(Number(raw.battery.level), 0, 100)) bat.level = Math.round(Number(raw.battery.level));
        if (typeof raw.battery.charging === 'boolean') bat.charging = raw.battery.charging;
        if (Object.keys(bat).length) out.battery = bat;
    }
    return Object.keys(out).length ? out : null;
}

export function sanitizeDetails(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out = {};
    const stringFields = [
        ['chapter', 48], ['chapterTitle', 80], ['attempt', 120], ['scene', 40],
        ['caption', 80], ['choice', 160], ['action', 32], ['path', 120],
        ['reason', 120], ['target', 120]
    ];
    for (const [key, max] of stringFields) {
        const value = clean(raw[key], max);
        if (value) out[key] = value;
    }
    const boolFields = ['success', 'sceneryPaused', 'isAdmin'];
    for (const key of boolFields) {
        if (typeof raw[key] === 'boolean') out[key] = raw[key];
    }
    const intFields = [
        ['attemptNumber', 1, 10000], ['index', 0, 1000], ['total', 0, 1000],
        ['quiz', 1, 20], ['percent', 0, 100], ['durationSeconds', 0, 86400],
        ['code', 0, 999], ['passwordLength', 0, 256]
    ];
    for (const [key, min, max] of intFields) {
        const num = Number(raw[key]);
        if (raw[key] !== undefined && raw[key] !== null && finiteInRange(num, min, max)) {
            out[key] = Math.round(num);
        }
    }
    return out;
}

export function buildLogEntry(request, eventType, { visitId = '', details = {}, location = null, clientMeta = null } = {}, env = process.env) {
    return {
        id: randomBytes(6).toString('hex'),
        ts: new Date().toISOString(),
        event: clean(eventType, 48),
        visitId: clean(visitId, 24),
        server: clientContext(request, env),
        gps: sanitizeLocation(location),
        client: sanitizeClientMeta(clientMeta),
        details: sanitizeDetails(details)
    };
}

function redisConfig(env = process.env) {
    const url = (env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL || '').trim().replace(/\/$/, '');
    const token = (env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN || '').trim();
    if (!url || !token) return null;
    if (!/^https:\/\//.test(url) && !(env.BOOK_DEV_MODE === 'true' && /^http:\/\/127\.0\.0\.1(?::\d+)?$/.test(url))) {
        return null;
    }
    return { url, token };
}

function localLogPath(env = process.env) {
    if (env.BOOK_DEV_MODE !== 'true' || env.VERCEL === '1') return null;
    return env.BOOK_LOG_FILE ? resolve(env.BOOK_LOG_FILE) : DEFAULT_LOCAL_LOG;
}

export function storageStatus(env = process.env) {
    if (redisConfig(env)) return { configured: true, mode: 'upstash-redis', label: 'Upstash Redis' };
    if (localLogPath(env)) return { configured: true, mode: 'local-file', label: 'Local log file (dev only)' };
    return { configured: false, mode: 'none', label: 'Not connected' };
}

async function redisPipeline(config, commands) {
    const response = await fetch(config.url + '/pipeline', {
        method: 'POST',
        headers: {
            Authorization: 'Bearer ' + config.token,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(commands),
        signal: AbortSignal.timeout(2500)
    });
    if (!response.ok) throw new Error('Redis request failed: ' + response.status);
    const data = await response.json();
    if (!Array.isArray(data)) throw new Error('Unexpected Redis response');
    for (const item of data) {
        if (item && item.error) throw new Error(item.error);
    }
    return data;
}

export async function appendEvent(entry, env = process.env) {
    const redis = redisConfig(env);
    if (redis) {
        try {
            await redisPipeline(redis, [
                ['LPUSH', LOG_KEY, JSON.stringify(entry)],
                ['LTRIM', LOG_KEY, 0, MAX_EVENTS - 1]
            ]);
            return { stored: true, mode: 'upstash-redis' };
        } catch {
            return { stored: false, mode: 'upstash-redis', reason: 'write-failed' };
        }
    }
    const file = localLogPath(env);
    if (file) {
        try {
            await mkdir(dirname(file), { recursive: true, mode: 0o700 });
            await appendFile(file, JSON.stringify(entry) + '\n', { encoding: 'utf8', mode: 0o600 });
            const content = await readFile(file, 'utf8');
            const lines = content.split('\n').filter(Boolean);
            if (lines.length > MAX_EVENTS + 100) {
                await writeFile(file, lines.slice(-MAX_EVENTS).join('\n') + '\n', { encoding: 'utf8', mode: 0o600 });
            }
            return { stored: true, mode: 'local-file' };
        } catch {
            return { stored: false, mode: 'local-file', reason: 'write-failed' };
        }
    }
    return { stored: false, mode: 'none', reason: 'unconfigured' };
}

export async function readEvents(limit = 400, env = process.env) {
    const capped = Math.max(1, Math.min(MAX_EVENTS, Number(limit) || 400));
    const status = storageStatus(env);
    const redis = redisConfig(env);
    if (redis) {
        const result = await redisPipeline(redis, [['LRANGE', LOG_KEY, 0, capped - 1]]);
        const rawList = Array.isArray(result[0]?.result) ? result[0].result : [];
        const events = [];
        for (const item of rawList) {
            try {
                const parsed = typeof item === 'string' ? JSON.parse(item) : item;
                if (parsed && typeof parsed === 'object') events.push(parsed);
            } catch { /* Skip malformed entries rather than breaking the log view. */ }
        }
        return { events, storage: status };
    }
    const file = localLogPath(env);
    if (file) {
        try {
            const content = await readFile(file, 'utf8');
            const lines = content.split('\n').filter(Boolean);
            const events = [];
            for (let i = lines.length - 1; i >= 0 && events.length < capped; i--) {
                try {
                    const parsed = JSON.parse(lines[i]);
                    if (parsed && typeof parsed === 'object') events.push(parsed);
                } catch { /* Skip malformed lines. */ }
            }
            return { events, storage: status };
        } catch (error) {
            if (error.code === 'ENOENT') return { events: [], storage: status };
            throw error;
        }
    }
    return { events: [], storage: status };
}

export async function clearEvents(env = process.env) {
    const redis = redisConfig(env);
    if (redis) {
        await redisPipeline(redis, [['DEL', LOG_KEY]]);
        return { cleared: true, mode: 'upstash-redis' };
    }
    const file = localLogPath(env);
    if (file) {
        await rm(file, { force: true });
        return { cleared: true, mode: 'local-file' };
    }
    return { cleared: false, mode: 'none' };
}

const LOGIN_EVENTS = new Set([
    'login_visit', 'book_password_verified', 'book_login_success', 'book_login_failed',
    'book_login_rate_limited', 'book_logout', 'location_denied', 'location_unavailable',
    'contact_shared', 'contact_declined'
]);
const WRONG_EVENTS = new Set(['book_login_failed', 'book_login_rate_limited', 'location_denied']);

// Mirrors the admin viewer's category/search filters so pagination happens on the server.
export function filterEvents(events, { filter = 'all', query = '', visitId = '' } = {}) {
    const q = String(query || '').trim().toLowerCase();
    const visit = String(visitId || '').trim();
    return events.filter(entry => {
        if (!entry || typeof entry !== 'object') return false;
        if (visit && entry.visitId !== visit) return false;
        if (filter === 'logins') {
            if (!LOGIN_EVENTS.has(entry.event)) return false;
        } else if (filter === 'chapters') {
            if (!String(entry.event || '').startsWith('chapter_') && entry.event !== 'book_opened') return false;
        } else if (filter === 'wrong') {
            const wrongChapter = entry.event === 'chapter_unlock_attempt' && entry.details?.success === false;
            if (!wrongChapter && !WRONG_EVENTS.has(entry.event)) return false;
        } else if (filter === 'gps') {
            if (!entry.gps) return false;
        }
        if (q && !JSON.stringify(entry).toLowerCase().includes(q)) return false;
        return true;
    });
}

export function summarizeEvents(events) {
    const ips = new Set();
    const visits = new Set();
    const chaptersOpened = new Set();
    const chaptersUnlocked = new Set();
    let bookUnlocks = 0;
    let failedBookLogins = 0;
    let rateLimitedLogins = 0;
    let gpsCaptures = 0;
    let locationDenials = 0;
    let wrongChapterAttempts = 0;

    for (const entry of events) {
        if (entry.server?.ip && entry.server.ip !== 'unknown') ips.add(entry.server.ip);
        if (entry.visitId) visits.add(entry.visitId);
        if (entry.gps) gpsCaptures++;
        if (entry.event === 'book_login_success') bookUnlocks++;
        else if (entry.event === 'book_login_failed') failedBookLogins++;
        else if (entry.event === 'book_login_rate_limited') rateLimitedLogins++;
        else if (entry.event === 'location_denied' || entry.event === 'location_unavailable') locationDenials++;
        else if (entry.event === 'chapter_opened' && entry.details?.chapter) chaptersOpened.add(entry.details.chapter);
        else if (entry.event === 'chapter_unlock_attempt') {
            if (entry.details?.success && entry.details?.chapter) chaptersUnlocked.add(entry.details.chapter);
            else if (entry.details?.success === false) wrongChapterAttempts++;
        }
    }
    return {
        totalEvents: events.length,
        uniqueIps: ips.size,
        uniqueVisits: visits.size,
        bookUnlocks,
        failedBookLogins,
        rateLimitedLogins,
        gpsCaptures,
        locationDenials,
        chaptersOpened: [...chaptersOpened],
        chaptersUnlocked: [...chaptersUnlocked],
        wrongChapterAttempts
    };
}
