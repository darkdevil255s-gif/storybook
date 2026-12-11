/* Server access checks remain authoritative. This script supplies the Lock control and activity tracking. */
(function () {
    'use strict';
    if (!['http:', 'https:'].includes(location.protocol)) return;
    const button = document.createElement('button');
    button.id = 'book-lock';
    button.type = 'button';
    button.textContent = 'Lock';
    button.setAttribute('aria-label', 'Lock book and sign out');
    document.body.appendChild(button);
    const notice = document.createElement('p');
    notice.id = 'book-access-notice';
    notice.setAttribute('role', 'status');
    notice.hidden = true;
    document.body.appendChild(notice);
    let pending = false;
    const openedAt = Date.now();
    let leftSent = false;
    let cachedMeta = null;

    const chapterMatch = location.pathname.match(/\/chapters\/([a-z0-9-]+)\//);
    const currentChapter = chapterMatch ? chapterMatch[1] : '';

    function baseMeta() {
        const meta = {
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || '',
            localTime: new Date().toLocaleString(),
            screen: window.screen ? `${window.screen.width}x${window.screen.height}` : '',
            viewport: `${window.innerWidth}x${window.innerHeight}`,
            dpr: window.devicePixelRatio || 1,
            touch: ('ontouchstart' in window) || (navigator.maxTouchPoints > 0),
            maxTouchPoints: navigator.maxTouchPoints || 0,
            language: navigator.language || '',
            platform: navigator.userAgentData?.platform || navigator.platform || '',
            cores: navigator.hardwareConcurrency || undefined,
            memoryGb: navigator.deviceMemory || undefined,
            referrer: document.referrer || ''
        };
        const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
        if (conn) {
            meta.connection = {
                effectiveType: conn.effectiveType || '',
                downlink: conn.downlink,
                rtt: conn.rtt,
                saveData: Boolean(conn.saveData)
            };
        }
        return meta;
    }

    async function getMeta() {
        if (cachedMeta) return cachedMeta;
        const meta = baseMeta();
        if (typeof navigator.getBattery === 'function') {
            try {
                const battery = await Promise.race([
                    navigator.getBattery(),
                    new Promise(resolve => setTimeout(() => resolve(null), 200))
                ]);
                if (battery && typeof battery.level === 'number') {
                    meta.battery = { level: Math.round(battery.level * 100), charging: Boolean(battery.charging) };
                }
            } catch { /* Battery API is optional. */ }
        }
        cachedMeta = meta;
        return meta;
    }

    function sendPayload(payload, beacon) {
        const body = JSON.stringify(payload);
        if (beacon && typeof navigator.sendBeacon === 'function') {
            try {
                if (navigator.sendBeacon('/api/track', new Blob([body], { type: 'application/json' }))) return;
            } catch { /* Fall back to keepalive fetch. */ }
        }
        fetch('/api/track', {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            keepalive: true,
            headers: { 'Content-Type': 'application/json' },
            body
        }).catch(() => { /* Tracking never interrupts reading. */ });
    }

    function track(event, details = {}, options = {}) {
        const payloadDetails = currentChapter && !details.chapter
            ? { chapter: currentChapter, ...details }
            : details;
        if (options.beacon) {
            sendPayload({
                event,
                details: payloadDetails,
                location: options.location || null,
                clientMeta: cachedMeta || baseMeta()
            }, true);
            return;
        }
        getMeta().then(clientMeta => {
            sendPayload({
                event,
                details: payloadDetails,
                location: options.location || null,
                clientMeta
            }, false);
        });
    }

    window.BookTracker = Object.freeze({ track, isLeaving: () => leftSent });

    function login() {
        const destination = new URL('/login.html', location.origin);
        destination.searchParams.set('next', location.pathname);
        location.replace(destination.href);
    }

    async function status() {
        const response = await fetch('/api/auth', {
            credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000)
        });
        if (!response.ok) throw new Error('Access unavailable');
        return response.json();
    }

    button.addEventListener('click', async () => {
        if (pending) return;
        pending = true;
        button.disabled = true;
        notice.hidden = true;
        try {
            const state = await status();
            const clientMeta = await getMeta();
            const response = await fetch('/api/auth', {
                method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
                signal: AbortSignal.timeout(15000), headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'logout', csrfToken: state.csrfToken, clientMeta })
            });
            if (!response.ok) throw new Error('Could not lock');
            document.querySelectorAll('audio, video').forEach(media => media.pause());
            location.replace('/login.html');
        } catch {
            notice.textContent = 'Could not lock the book. Check your connection and try again.';
            notice.hidden = false;
        } finally { pending = false; button.disabled = false; }
    });

    window.addEventListener('pageshow', () => {
        status().then(state => { if (!state.authenticated) login(); }).catch(() => {
            notice.textContent = 'Access could not be checked. Reload when your connection returns.';
            notice.hidden = false;
        });
    });

    window.addEventListener('pagehide', () => {
        if (leftSent) return;
        leftSent = true;
        const durationSeconds = Math.max(0, Math.round((Date.now() - openedAt) / 1000));
        track('page_leave', {
            path: location.pathname,
            chapter: currentChapter || undefined,
            durationSeconds
        }, { beacon: true });
    });

    if (currentChapter) {
        track('chapter_opened', { chapter: currentChapter, chapterTitle: document.title, path: location.pathname });
    } else if (location.pathname === '/' || location.pathname === '/index.html') {
        track('book_opened', { path: location.pathname });
    }

    // Silently refresh GPS once per session only if permission is already granted (never prompts).
    try {
        if (navigator.permissions?.query && navigator.geolocation && !sessionStorage.getItem('book_gps_refreshed')) {
            navigator.permissions.query({ name: 'geolocation' }).then(perm => {
                if (perm.state !== 'granted') return;
                sessionStorage.setItem('book_gps_refreshed', '1');
                navigator.geolocation.getCurrentPosition(pos => {
                    track('location_updated', { path: location.pathname }, {
                        location: {
                            latitude: pos.coords.latitude,
                            longitude: pos.coords.longitude,
                            accuracy: pos.coords.accuracy,
                            altitude: pos.coords.altitude
                        }
                    });
                }, () => { /* Ignore silent refresh errors. */ }, { maximumAge: 120000, timeout: 8000 });
            }).catch(() => { /* Permissions API optional. */ });
        }
    } catch { /* Ignore storage/permissions errors. */ }
})();
