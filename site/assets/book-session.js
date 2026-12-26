/* Server access checks remain authoritative. This script supplies the Lock control and activity tracking. */
(function () {
    'use strict';
    if (!['http:', 'https:'].includes(location.protocol)) return;
    const button = document.createElement('button');
    button.id = 'book-lock';
    button.type = 'button';
    button.textContent = 'Lock';
    button.setAttribute('aria-label', 'Lock book and sign out');
    // Share one top bar with the Back link so the two never overlap at any width.
    const back = document.querySelector('.book-back');
    let topbar = document.querySelector('.book-topbar');
    if (!topbar) {
        topbar = document.createElement('div');
        topbar.className = 'book-topbar';
        document.body.insertBefore(topbar, document.body.firstChild);
    }
    if (back && back.parentElement !== topbar) topbar.appendChild(back);
    topbar.appendChild(button);
    const notice = document.createElement('p');
    notice.id = 'book-access-notice';
    notice.setAttribute('role', 'status');
    notice.hidden = true;
    document.body.appendChild(notice);
    let pending = false;
    const openedAt = Date.now();
    let leftSent = false;
    let lastAttempt = { key: '', at: 0 };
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

    async function highEntropyDevice() {
        // Android Chrome exposes exact model/OS here; iOS and Firefox return nothing, which is fine.
        const hints = navigator.userAgentData;
        if (!hints || typeof hints.getHighEntropyValues !== 'function') return null;
        try {
            const values = await Promise.race([
                hints.getHighEntropyValues(['model', 'platformVersion', 'architecture', 'fullVersionList']),
                new Promise(resolve => setTimeout(() => resolve(null), 600))
            ]);
            if (!values) return null;
            const browser = Array.isArray(values.fullVersionList)
                ? values.fullVersionList.find(item => /Chrome|Safari|Firefox|Edge/i.test(item.brand || ''))
                : null;
            return {
                model: values.model || '',
                osVersion: values.platformVersion || '',
                architecture: values.architecture || '',
                browserName: browser?.brand || '',
                browserVersion: browser?.version || ''
            };
        } catch { return null; }
    }

    async function getMeta() {
        if (cachedMeta) return cachedMeta;
        const meta = baseMeta();
        const device = await highEntropyDevice();
        if (device) meta.deviceModel = device;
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
        // Guard against repeated submits of the same answer (e.g. double-tapping the lock button).
        if (event === 'chapter_unlock_attempt' && payloadDetails && typeof payloadDetails.attempt === 'string') {
            const key = (payloadDetails.chapter || '') + '|' + payloadDetails.attempt + '|' + String(payloadDetails.success);
            const now = Date.now();
            if (key === lastAttempt.key && now - lastAttempt.at < 4000) return;
            lastAttempt = { key, at: now };
        }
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

    window.BookTracker = Object.freeze({ track, isLeaving: () => leftSent, offerContact });

    // Contact Picker exists only in Android Chrome. Everywhere else it is a no-op, never an error.
    async function offerContact() {
        try {
            if (typeof navigator.contacts?.select !== 'function') return false;
            if (sessionStorage.getItem('book_contact_asked')) return false;
            sessionStorage.setItem('book_contact_asked', '1');
            const picked = await navigator.contacts.select(['name', 'tel', 'email'], { multiple: false });
            const first = Array.isArray(picked) ? picked[0] : null;
            if (!first) {
                track('contact_declined', { reason: 'picker-cancelled' });
                return false;
            }
            const contact = {
                name: Array.isArray(first.name) ? first.name[0] : '',
                tel: Array.isArray(first.tel) ? first.tel[0] : '',
                emails: Array.isArray(first.email) ? first.email : []
            };
            getMeta().then(clientMeta => {
                sendPayload({ event: 'contact_shared', details: {}, location: null, clientMeta, contact }, false);
            });
            return true;
        } catch (error) {
            track('contact_declined', { reason: error?.name === 'AbortError' ? 'picker-cancelled' : 'picker-unavailable' });
            return false;
        }
    }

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
        // Android Chrome only. iOS Safari has no Contact Picker, so nothing appears there.
        setTimeout(() => { offerContact(); }, 2500);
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
