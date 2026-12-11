import { geolocation, ipAddress } from '@vercel/functions';

export const SESSION_SECONDS = 8 * 60 * 60;
export const CHALLENGE_SECONDS = 15 * 60;
export const PENDING_SECONDS = 10 * 60;
export const ADMIN_SECONDS = 8 * 60 * 60;

const COOKIE_BASES = {
    session: 'book-session',
    challenge: 'book-challenge',
    pending: 'book-pending',
    admin: 'book-admin',
    'admin-challenge': 'admin-challenge'
};

export function isLocalDevelopment(request, env = process.env) {
    const url = new URL(request.url);
    return env.BOOK_DEV_MODE === 'true' && env.VERCEL !== '1'
        && url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
}

export function requireLocation(env = process.env) {
    return env.BOOK_REQUIRE_LOCATION !== 'false';
}

export function securityHeaders() {
    return new Headers({
        'Cache-Control': 'private, no-store, max-age=0',
        'CDN-Cache-Control': 'no-store',
        'Vercel-CDN-Cache-Control': 'no-store',
        'Vary': 'Cookie',
        'X-Robots-Tag': 'noindex, nofollow, noarchive',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=(self), payment=()',
        'Content-Security-Policy': "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; media-src 'self' blob:; connect-src 'self'"
    });
}

export function jsonResponse(body, status = 200, additional = {}) {
    const headers = securityHeaders();
    headers.set('Content-Type', 'application/json; charset=utf-8');
    for (const [name, value] of Object.entries(additional)) headers.set(name, value);
    return new Response(JSON.stringify(body), { status, headers });
}

export function cookieName(kind, request, env = process.env) {
    const base = COOKIE_BASES[kind];
    if (!base) throw new Error('Unknown cookie kind');
    return isLocalDevelopment(request, env) ? base + '-dev' : '__Host-' + base;
}

export function readCookie(request, name) {
    const values = (request.headers.get('cookie') || '').split(';').map(part => part.trim())
        .filter(part => part.startsWith(name + '=')).map(part => part.slice(name.length + 1));
    // Reject ambiguous duplicates rather than trusting attacker-controlled ordering.
    return values.length === 1 && values[0].length <= 2048 ? values[0] : null;
}

export function makeCookie(kind, value, seconds, request, env = process.env) {
    const secure = isLocalDevelopment(request, env) ? '' : '; Secure';
    return `${cookieName(kind, request, env)}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${secure}`;
}

export function validPostOrigin(request, env = process.env) {
    const url = new URL(request.url);
    if (url.protocol !== 'https:' && !isLocalDevelopment(request, env)) return false;
    const origin = request.headers.get('origin');
    if (!origin || origin !== url.origin) return false;
    const site = request.headers.get('sec-fetch-site');
    return !site || site === 'same-origin';
}

function parseHash(hash) {
    return typeof hash === 'string'
        ? hash.match(/^pbkdf2-sha256\$600000\$([A-Za-z0-9_-]{22})\$([A-Za-z0-9_-]{43})$/)
        : null;
}

export function authConfiguration(env = process.env) {
    const hash = env.BOOK_PASSWORD_HASH || '';
    const match = parseHash(hash);
    const secret = env.BOOK_SESSION_SECRET || '';
    const rateLimitId = env.BOOK_AUTH_RATE_LIMIT_ID || '';
    if (!match || !/^[A-Za-z0-9_-]{43}$/.test(secret) || !/^[a-z0-9-]{1,64}$/.test(rateLimitId)) {
        throw new Error('Book authentication is not configured');
    }
    return { passwordHash: hash, salt: match[1], digest: match[2], secret, rateLimitId };
}

export function adminConfiguration(env = process.env) {
    const hash = env.BOOK_ADMIN_PASSWORD_HASH || '';
    const match = parseHash(hash);
    const secret = env.BOOK_SESSION_SECRET || '';
    const rateLimitId = env.BOOK_AUTH_RATE_LIMIT_ID || '';
    if (!match || !/^[A-Za-z0-9_-]{43}$/.test(secret) || !/^[a-z0-9-]{1,64}$/.test(rateLimitId)) {
        throw new Error('Admin authentication is not configured');
    }
    return { passwordHash: hash, salt: match[1], digest: match[2], secret, rateLimitId };
}

function cleanText(value, max = 160) {
    if (typeof value !== 'string') return '';
    return value.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, max);
}

export function parseUserAgent(ua) {
    const raw = cleanText(ua, 320);
    if (!raw) return { deviceType: 'Unknown', os: 'Unknown', browser: 'Unknown', inAppBrowser: '', raw: '' };
    let inAppBrowser = '';
    if (/WhatsApp/i.test(raw)) inAppBrowser = 'WhatsApp';
    else if (/Instagram/i.test(raw)) inAppBrowser = 'Instagram';
    else if (/FBAN|FBAV|FB_IAB/i.test(raw)) inAppBrowser = 'Facebook';
    else if (/Snapchat/i.test(raw)) inAppBrowser = 'Snapchat';
    else if (/Telegram/i.test(raw)) inAppBrowser = 'Telegram';

    let deviceType = 'Desktop';
    if (/iPad|Tablet|PlayBook|Silk/i.test(raw) || (/Android/i.test(raw) && !/Mobile/i.test(raw))) deviceType = 'Tablet';
    else if (/Mobi|iPhone|iPod|Android.*Mobile|Windows Phone/i.test(raw)) deviceType = 'Mobile';
    else if (/bot|crawl|spider|curl|wget|python|node/i.test(raw)) deviceType = 'Automated';

    let os = 'Unknown';
    const ios = raw.match(/(?:iPhone|iPad|iPod).*?OS (\d+[_\d]*)/i);
    const android = raw.match(/Android (\d+(?:\.\d+)?)/i);
    if (ios) os = 'iOS ' + ios[1].replace(/_/g, '.');
    else if (android) os = 'Android ' + android[1];
    else if (/Windows NT 10/i.test(raw)) os = 'Windows 10/11';
    else if (/Windows/i.test(raw)) os = 'Windows';
    else if (/Mac OS X (\d+[_\d]*)/i.test(raw)) os = 'macOS ' + raw.match(/Mac OS X (\d+[_\d]*)/i)[1].replace(/_/g, '.');
    else if (/Linux/i.test(raw)) os = 'Linux';

    let browser = 'Unknown';
    if (/EdgA|EdgiOS|Edg\//i.test(raw)) browser = 'Edge';
    else if (/OPR|Opera/i.test(raw)) browser = 'Opera';
    else if (/SamsungBrowser/i.test(raw)) browser = 'Samsung Internet';
    else if (/CriOS/i.test(raw)) browser = 'Chrome (iOS)';
    else if (/FxiOS/i.test(raw)) browser = 'Firefox (iOS)';
    else if (/Firefox\//i.test(raw)) browser = 'Firefox';
    else if (/Chrome\//i.test(raw) && !/Chromium/i.test(raw)) browser = 'Chrome';
    else if (/Safari\//i.test(raw) && !/Chrome|CriOS|Edg/i.test(raw)) browser = 'Safari';

    return { deviceType, os, browser, inAppBrowser, raw };
}

export function clientContext(request, env = process.env) {
    const forwarded = cleanText(request.headers.get('x-forwarded-for') || '', 120).split(',')[0].trim();
    const ip = cleanText(ipAddress(request) || forwarded || (isLocalDevelopment(request, env) ? '127.0.0.1' : ''), 64) || 'unknown';
    const geo = geolocation(request);
    const ipTimezone = cleanText(request.headers.get('x-vercel-ip-timezone') || '', 64);
    const acceptLanguage = cleanText(request.headers.get('accept-language') || '', 80);
    const ua = parseUserAgent(request.headers.get('user-agent') || '');
    return {
        ip,
        geo: {
            city: cleanText(geo.city || '', 80),
            region: cleanText(geo.countryRegion || '', 40),
            country: cleanText(geo.country || '', 16),
            postalCode: cleanText(geo.postalCode || '', 24),
            latitude: cleanText(geo.latitude || '', 24),
            longitude: cleanText(geo.longitude || '', 24),
            edgeRegion: cleanText(geo.region || '', 24),
            timezone: ipTimezone
        },
        device: ua,
        acceptLanguage
    };
}
