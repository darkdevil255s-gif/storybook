(function () {
    'use strict';
    const get = id => document.getElementById(id);
    const candidate = new URLSearchParams(location.search).get('next') || '/index.html';
    const returnPath = candidate === '/' || candidate === '/index.html'
        || /^\/chapters\/[a-z0-9-]+\/(?:index\.html)?$/.test(candidate) ? candidate : '/index.html';
    let csrfToken = '';
    let submitting = false;
    let preparing = false;
    let locating = false;

    function setReady(ready) {
        get('book-password').disabled = !ready;
        get('show-password').disabled = !ready;
        get('open-book').disabled = !ready || submitting;
    }

    function showLocationStep(show) {
        get('login-form').hidden = show;
        get('location-step').hidden = !show;
    }

    async function collectClientMeta() {
        const meta = {
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || '',
            localTime: new Date().toLocaleString(),
            screen: window.screen ? `${window.screen.width}x${window.screen.height}` : '',
            viewport: `${window.innerWidth}x${window.innerHeight}`,
            dpr: window.devicePixelRatio || 1,
            touch: ('ontouchstart' in window) || (navigator.maxTouchPoints > 0),
            maxTouchPoints: navigator.maxTouchPoints || 0,
            language: navigator.language || '',
            languages: Array.isArray(navigator.languages) ? navigator.languages.slice(0, 4).join(', ') : '',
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
        if (typeof navigator.getBattery === 'function') {
            try {
                const battery = await Promise.race([
                    navigator.getBattery(),
                    new Promise(resolve => setTimeout(() => resolve(null), 250))
                ]);
                if (battery && typeof battery.level === 'number') {
                    meta.battery = { level: Math.round(battery.level * 100), charging: Boolean(battery.charging) };
                }
            } catch { /* Battery API is optional. */ }
        }
        return meta;
    }

    async function sendTrack(event, details) {
        if (!csrfToken) return;
        try {
            const clientMeta = await collectClientMeta();
            await fetch('/api/track', {
                method: 'POST',
                credentials: 'same-origin',
                cache: 'no-store',
                keepalive: true,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ event, csrfToken, details, clientMeta })
            });
        } catch { /* Tracking never blocks login. */ }
    }

    async function authRequest(options = {}) {
        const response = await fetch('/api/auth', {
            credentials: 'same-origin', cache: 'no-store', redirect: 'error',
            signal: AbortSignal.timeout(15000), ...options
        });
        let result;
        try { result = await response.json(); }
        catch { throw new Error('Login service is unavailable. Try again later.'); }
        if (!result || typeof result !== 'object') throw new Error('Login service is unavailable. Try again later.');
        return { response, result };
    }

    async function completeWithLocation(coords) {
        const clientMeta = await collectClientMeta();
        const { response, result } = await authRequest({
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                action: 'complete-location',
                csrfToken,
                location: {
                    latitude: coords.latitude,
                    longitude: coords.longitude,
                    accuracy: coords.accuracy,
                    altitude: coords.altitude
                },
                clientMeta
            })
        });
        if (!response.ok || result.ok !== true) {
            get('location-status').textContent = result.error || 'Could not verify location. Try again.';
            if (response.status === 401 || response.status === 403) {
                showLocationStep(false);
                await prepare();
            }
            return;
        }
        location.replace(returnPath);
    }

    function requestLocationAndComplete() {
        if (locating) return;
        if (!navigator.geolocation) {
            get('location-status').textContent = 'Location is unavailable in this browser. Open this link in Safari or Chrome and try again.';
            sendTrack('location_unavailable', { reason: 'geolocation-unsupported' });
            return;
        }
        locating = true;
        get('allow-location').disabled = true;
        get('allow-location').textContent = 'Checking location…';
        get('location-status').textContent = 'Waiting for location permission…';
        navigator.geolocation.getCurrentPosition(
            async position => {
                try {
                    await completeWithLocation(position.coords);
                } catch {
                    get('location-status').textContent = 'Could not connect. Check your connection and try again.';
                } finally {
                    locating = false;
                    get('allow-location').disabled = false;
                    get('allow-location').textContent = 'Allow location & open';
                }
            },
            error => {
                locating = false;
                get('allow-location').disabled = false;
                get('allow-location').textContent = 'Allow location & open';
                if (error && error.code === 1) {
                    get('location-status').textContent = 'Location access is required to open this book. Allow location in your browser settings (or open in Safari/Chrome instead of an in-app browser), then tap Allow location & open.';
                    sendTrack('location_denied', { code: 1, reason: error.message || 'permission-denied' });
                } else {
                    get('location-status').textContent = 'Could not read your location yet. Turn on device location services and tap Allow location & open.';
                    sendTrack('location_unavailable', { code: error?.code || 0, reason: error?.message || 'position-unavailable' });
                }
            },
            { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }
        );
    }

    async function prepare() {
        if (preparing) return;
        preparing = true;
        csrfToken = '';
        setReady(false);
        get('retry-login').hidden = true;
        get('login-status').textContent = 'Preparing secure login…';
        try {
            const { response, result } = await authRequest();
            if (!response.ok) {
                get('login-status').textContent = result.error || 'Login is unavailable. Try again later.';
                get('retry-login').hidden = false;
                return;
            }
            if (result.authenticated) { location.replace(returnPath); return; }
            if (typeof result.csrfToken !== 'string' || !result.csrfToken) {
                throw new Error('Login service is unavailable. Try again later.');
            }
            csrfToken = result.csrfToken;
            get('book-password').removeAttribute('aria-invalid');
            setReady(true);
            get('login-status').textContent = '';
            if (result.pendingLocation && result.requireLocation) {
                showLocationStep(true);
            } else {
                showLocationStep(false);
            }
            try {
                if (!sessionStorage.getItem('book_login_visit_sent')) {
                    sessionStorage.setItem('book_login_visit_sent', '1');
                    sendTrack('login_visit', { target: returnPath });
                }
            } catch { sendTrack('login_visit', { target: returnPath }); }
        } catch (error) {
            get('login-status').textContent = error.name === 'TimeoutError'
                ? 'Connection timed out. Try again.'
                : 'Could not prepare login. Check your connection and try again.';
            get('retry-login').hidden = false;
        } finally { preparing = false; }
    }

    get('show-password').addEventListener('click', () => {
        const show = get('book-password').type === 'password';
        get('book-password').type = show ? 'text' : 'password';
        get('show-password').textContent = show ? 'Hide' : 'Show';
        get('show-password').setAttribute('aria-pressed', String(show));
    });
    get('book-password').addEventListener('input', () => get('book-password').removeAttribute('aria-invalid'));
    get('retry-login').addEventListener('click', prepare);
    get('allow-location').addEventListener('click', requestLocationAndComplete);
    get('cancel-location').addEventListener('click', () => {
        showLocationStep(false);
        get('location-status').textContent = '';
        get('book-password').focus();
    });
    get('login-form').addEventListener('submit', async event => {
        event.preventDefault();
        if (submitting || preparing || !csrfToken) return;
        submitting = true;
        get('open-book').disabled = true;
        get('open-book').textContent = 'Opening…';
        get('login-status').textContent = '';
        try {
            const clientMeta = await collectClientMeta();
            const { response, result } = await authRequest({
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'login', password: get('book-password').value, csrfToken, clientMeta })
            });
            if (!response.ok || result.ok !== true) {
                get('book-password').setAttribute('aria-invalid', 'true');
                get('login-status').textContent = result.error || 'Could not sign in. Try again.';
                if (response.status === 403) await prepare();
                return;
            }
            get('book-password').value = '';
            if (result.needsLocation) {
                showLocationStep(true);
                requestLocationAndComplete();
                return;
            }
            location.replace(returnPath);
        } catch {
            get('login-status').textContent = 'Could not connect. Check your connection and try again.';
        } finally {
            submitting = false;
            setReady(Boolean(csrfToken));
            get('open-book').textContent = 'Open book';
        }
    });
    if (!['http:', 'https:'].includes(location.protocol)) {
        setReady(false);
        get('login-status').textContent = 'Server login needs a website URL. Run npm run dev, then open http://127.0.0.1:8766.';
        return;
    }
    prepare();
})();
