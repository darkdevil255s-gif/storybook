(function () {
    'use strict';
    const get = id => document.getElementById(id);
    const candidate = new URLSearchParams(location.search).get('next') || '/index.html';
    const returnPath = candidate === '/' || candidate === '/index.html'
        || /^\/(?:chapters\/[a-z0-9-]+|epilogue)\/(?:index\.html)?$/.test(candidate) ? candidate : '/index.html';
    let csrfToken = '';
    let submitting = false;
    let preparing = false;

    function setReady(ready) {
        get('book-password').disabled = !ready;
        get('show-password').disabled = !ready;
        get('open-book').disabled = !ready || submitting;
    }

    function setStatus(message) {
        get('login-status').textContent = message || '';
    }

    async function detectDeviceModel() {
        // Client Hints give the exact model on Android Chrome; everything else stays a readable fallback.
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
        const device = await detectDeviceModel();
        if (device) meta.deviceModel = device;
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
            }).catch(() => {});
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

    function readPosition() {
        return new Promise(resolve => {
            if (!navigator.geolocation) { resolve({ ok: false, code: 2, message: 'Location is not supported by this browser.' }); return; }
            // Triggers the browser permission prompt directly. No intermediate screen or message.
            navigator.geolocation.getCurrentPosition(
                position => resolve({ ok: true, coords: position.coords }),
                error => resolve({
                    ok: false,
                    code: error?.code || 0,
                    message: error?.code === 1 ? 'permission-denied' : (error?.message || 'position-unavailable')
                }),
                { enableHighAccuracy: true, timeout: 20000, maximumAge: 60000 }
            );
        });
    }

    function locationFailureMessage(code) {
        if (code === 1) {
            return 'Could not open the book. Please check if all the required permissions are given (location access for this site), then try again.';
        }
        if (code === 2) {
            return 'Could not read your location. Open this link in Safari or Chrome (not an in-app browser) and try again.';
        }
        return 'Location check timed out. Turn on device location, check the permissions, and try again.';
    }

    let cachedClientMeta = null;
    async function getClientMeta() {
        if (!cachedClientMeta) cachedClientMeta = await collectClientMeta();
        return cachedClientMeta;
    }

    async function completeWithLocation() {
        setStatus('');
        const position = await readPosition();
        if (!position.ok) {
            setStatus(locationFailureMessage(position.code));
            sendTrack(position.code === 1 ? 'location_denied' : 'location_unavailable', { code: position.code, reason: position.message });
            return false;
        }
        try {
            const clientMeta = await getClientMeta();
            const { response, result } = await authRequest({
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'complete-location',
                    csrfToken,
                    location: {
                        latitude: position.coords.latitude,
                        longitude: position.coords.longitude,
                        accuracy: position.coords.accuracy,
                        altitude: position.coords.altitude
                    },
                    clientMeta
                })
            });
            if (!response.ok || result.ok !== true) {
                setStatus(result.error || locationFailureMessage(1));
                if (response.status === 401 || response.status === 403) await prepare();
                return false;
            }
            location.replace(returnPath);
            return true;
        } catch {
            setStatus('Could not connect. Check your connection and try again.');
            return false;
        }
    }

    async function prepare() {
        if (preparing) return;
        preparing = true;
        csrfToken = '';
        setReady(false);
        get('retry-login').hidden = true;
        setStatus('Preparing secure login…');
        try {
            const { response, result } = await authRequest();
            if (!response.ok) {
                setStatus(result.error || 'Login is unavailable. Try again later.');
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
            setStatus('');
            // Password already verified in a previous visit: go straight to the browser location prompt.
            if (result.pendingLocation && result.requireLocation) {
                get('open-book').disabled = true;
                await completeWithLocation();
                get('open-book').disabled = false;
            }
            try {
                if (!sessionStorage.getItem('book_login_visit_sent')) {
                    sessionStorage.setItem('book_login_visit_sent', '1');
                    sendTrack('login_visit', { target: returnPath });
                }
            } catch { sendTrack('login_visit', { target: returnPath }); }
        } catch (error) {
            setStatus(error.name === 'TimeoutError'
                ? 'Connection timed out. Try again.'
                : 'Could not prepare login. Check your connection and try again.');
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
    get('login-form').addEventListener('submit', async event => {
        event.preventDefault();
        if (submitting || preparing || !csrfToken) return;
        submitting = true;
        get('open-book').disabled = true;
        get('open-book').textContent = 'Opening…';
        setStatus('');
        try {
            const clientMeta = await getClientMeta();
            const { response, result } = await authRequest({
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'login', password: get('book-password').value, csrfToken, clientMeta })
            });
            if (!response.ok || result.ok !== true) {
                get('book-password').setAttribute('aria-invalid', 'true');
                setStatus(result.error || 'Could not sign in. Try again.');
                if (response.status === 403) await prepare();
                return;
            }
            get('book-password').value = '';
            if (result.needsLocation) {
                get('open-book').textContent = 'Check location…';
                // Straight to the permission prompt; failure shows one retry message instead of a separate screen.
                const opened = await completeWithLocation();
                if (!opened) {
                    get('open-book').textContent = 'Try location again';
                    return;
                }
                return;
            }
            location.replace(returnPath);
        } catch {
            setStatus('Could not connect. Check your connection and try again.');
        } finally {
            submitting = false;
            setReady(Boolean(csrfToken));
            if (get('open-book').textContent !== 'Try location again') get('open-book').textContent = 'Open book';
        }
    });
    if (!['http:', 'https:'].includes(location.protocol)) {
        setReady(false);
        setStatus('Server login needs a website URL. Run npm run dev, then open http://127.0.0.1:8766.');
        return;
    }
    prepare();
})();
