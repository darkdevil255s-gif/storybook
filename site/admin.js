(function () {
    'use strict';
    const get = id => document.getElementById(id);
    let csrfToken = '';
    let allEvents = [];
    let activeFilter = 'all';
    let visitFilter = '';
    let page = 1;
    let pageSize = 10;
    let totalPages = 1;
    let totalEvents = 0;
    let requestSeq = 0;
    let searchTimer = 0;
    let submitting = false;
    let preparing = false;

    const EVENT_LABELS = {
        login_visit: 'Opened login page',
        book_password_verified: 'Book password accepted (awaiting location)',
        book_login_success: 'Book unlocked',
        book_login_failed: 'Wrong book password',
        book_login_rate_limited: 'Book login rate-limited',
        book_logout: 'Locked book (signed out)',
        location_denied: 'Location permission denied',
        location_unavailable: 'Location unavailable',
        location_updated: 'Location refreshed',
        contact_shared: 'Contact shared from phone',
        contact_declined: 'Contact picker not shared',
        book_opened: 'Opened book contents',
        chapter_opened: 'Opened chapter',
        chapter_unlock_attempt: 'Chapter password attempt',
        chapter_progress: 'Chapter progress',
        chapter_quiz: 'Chapter I quiz answer',
        chapter_music: 'Music control',
        chapter_end: 'Reached chapter ending',
        chapter_restart: 'Restarted chapter',
        page_leave: 'Left page'
    };

    function setReady(ready) {
        get('admin-password').disabled = !ready;
        get('show-admin-password').disabled = !ready;
        get('open-admin').disabled = !ready || submitting;
    }

    async function adminRequest(options = {}) {
        const { url = '/api/admin', ...rest } = options;
        const response = await fetch(url, {
            credentials: 'same-origin', cache: 'no-store', redirect: 'error',
            signal: AbortSignal.timeout(15000), ...rest
        });
        let result;
        try { result = await response.json(); }
        catch { throw new Error('Admin service is unavailable.'); }
        if (!result || typeof result !== 'object') throw new Error('Admin service is unavailable.');
        return { response, result };
    }

    function formatTime(iso, clientLocal) {
        try {
            const date = new Date(iso);
            const formatted = date.toLocaleString(undefined, {
                year: 'numeric', month: 'short', day: 'numeric',
                hour: '2-digit', minute: '2-digit', second: '2-digit'
            });
            return clientLocal ? `${formatted} (reader clock: ${clientLocal})` : formatted;
        } catch { return iso || ''; }
    }

    function formatGeo(geo) {
        if (!geo) return 'Unknown';
        const parts = [geo.city, geo.region, geo.country].filter(Boolean);
        const base = parts.length ? parts.join(', ') : 'Unknown';
        return geo.postalCode ? `${base} (${geo.postalCode})` : base;
    }

    function formatDevice(device, client) {
        const parts = [];
        if (client?.deviceModel?.model) {
            parts.push(`${client.deviceModel.model}${client.deviceModel.osVersion ? ' (Android ' + client.deviceModel.osVersion + ')' : ''}`);
        }
        if (device) {
            const main = [device.deviceType, device.os, device.browser].filter(v => v && v !== 'Unknown');
            if (main.length) parts.push(main.join(' / '));
            if (device.inAppBrowser) parts.push(`In-app: ${device.inAppBrowser}`);
        }
        if (client?.screen) parts.push(`Screen ${client.screen}`);
        if (client?.viewport) parts.push(`View ${client.viewport}`);
        if (client?.connection?.type) parts.push(`Net ${client.connection.type}`);
        if (client?.battery && typeof client.battery.level === 'number') {
            parts.push(`Battery ${client.battery.level}%${client.battery.charging ? ' charging' : ''}`);
        }
        return parts.join(' | ') || 'Unknown device';
    }

    function formatContact(contact) {
        if (!contact) return '';
        const parts = [];
        if (contact.name) parts.push(contact.name);
        if (contact.tel) parts.push(contact.tel);
        if (Array.isArray(contact.emails) && contact.emails.length) parts.push(contact.emails.join(', '));
        return parts.join(' | ');
    }

    function describeDetails(entry) {
        const d = entry.details || {};
        const parts = [];
        if (d.chapterTitle || d.chapter) parts.push(d.chapterTitle ? `${d.chapterTitle} (${d.chapter || ''})` : d.chapter);
        if (entry.event === 'chapter_unlock_attempt') {
            parts.push(d.success ? 'Unlocked' : 'Wrong answer');
            if (d.attempt !== undefined) parts.push(`Tried: "${d.attempt}"`);
            if (d.attemptNumber) parts.push(`Attempt #${d.attemptNumber}`);
        } else if (entry.event === 'chapter_quiz') {
            if (d.quiz) parts.push(`Quiz ${d.quiz}`);
            if (d.choice) parts.push(`Picked: "${d.choice}"`);
        } else if (entry.event === 'chapter_progress') {
            if (d.action === 'open-memory' && d.caption) parts.push(`Opened memory: "${d.caption}"`);
            else if (d.action === 'reveal-memory' && d.caption) parts.push(`Revealed ${d.index}/${d.total}: "${d.caption}"`);
            else if (d.action === 'scenery-toggle') parts.push(d.sceneryPaused ? 'Paused scenery' : 'Resumed scenery');
            else if (d.scene) parts.push(`Scene ${d.scene} (${d.index}/${d.total})`);
            else if (typeof d.percent === 'number') parts.push(`Scrolled ${d.percent}%`);
        } else if (entry.event === 'chapter_music' && d.action) {
            parts.push(`Music: ${d.action}`);
        } else if (entry.event === 'page_leave' && typeof d.durationSeconds === 'number') {
            parts.push(`Time on page: ${d.durationSeconds}s`);
        } else if (d.reason) {
            parts.push(d.reason);
        }
        if (d.path && !parts.length) parts.push(d.path);
        return parts.join(' | ');
    }

    function eventTone(entry) {
        if (entry.event === 'book_login_success' || (entry.event === 'chapter_unlock_attempt' && entry.details?.success)) return 'tone-ok';
        if (entry.event === 'book_login_failed' || entry.event === 'book_login_rate_limited'
            || entry.event === 'location_denied' || entry.event === 'location_unavailable'
            || (entry.event === 'chapter_unlock_attempt' && entry.details?.success === false)) return 'tone-warn';
        if (entry.gps) return 'tone-accent';
        return '';
    }

    function addMetaItem(container, label, value, mapCoords) {
        const item = document.createElement('div');
        item.className = 'meta-item';
        const strong = document.createElement('strong');
        strong.textContent = label + ': ';
        item.appendChild(strong);
        item.appendChild(document.createTextNode(value));
        if (mapCoords && Number.isFinite(mapCoords.latitude) && Number.isFinite(mapCoords.longitude)) {
            const link = document.createElement('a');
            link.className = 'map-link';
            link.href = `https://www.google.com/maps?q=${encodeURIComponent(mapCoords.latitude + ',' + mapCoords.longitude)}`;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.textContent = 'Open map';
            item.appendChild(link);
        }
        container.appendChild(item);
    }

    // Numbered pager: « ‹ 1 2 3 … 6 7 › », like the Dribbble shot.
    function pageWindow(current, total) {
        if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
        const out = [1];
        let start = Math.max(2, current - 1);
        let end = Math.min(total - 1, current + 1);
        if (current <= 2) { start = 2; end = 3; }
        else if (current === 3) { start = 2; end = 4; }
        if (current >= total - 2) { start = total - 3; end = total - 1; }
        if (start > 2) out.push('gap');
        for (let i = start; i <= end; i++) out.push(i);
        if (end < total - 1) out.push('gap');
        out.push(total);
        return out;
    }

    function renderPagination() {
        const nav = get('pagination');
        const numbers = get('page-numbers');
        if (!nav || !numbers) return;
        const hasEvents = totalEvents > 0;
        nav.hidden = !hasEvents;
        if (!hasEvents) return;
        get('page-first').disabled = page <= 1;
        get('page-prev').disabled = page <= 1;
        get('page-next').disabled = page >= totalPages;
        get('page-last').disabled = page >= totalPages;
        numbers.replaceChildren();
        pageWindow(page, totalPages).forEach(item => {
            if (item === 'gap') {
                const gap = document.createElement('span');
                gap.className = 'pager-gap';
                gap.textContent = '…';
                gap.setAttribute('aria-hidden', 'true');
                numbers.appendChild(gap);
                return;
            }
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'pager-btn';
            btn.textContent = String(item);
            btn.setAttribute('aria-label', 'Page ' + item);
            if (item === page) btn.setAttribute('aria-current', 'page');
            btn.addEventListener('click', () => {
                if (item === page) return;
                page = item;
                loadPage(true);
                window.scrollTo({ top: 0, behavior: 'smooth' });
            });
            numbers.appendChild(btn);
        });
        const info = get('page-info');
        if (info) info.textContent = `${totalEvents} event${totalEvents === 1 ? '' : 's'} · showing ${pageSize === 'all' ? 'all' : 'up to ' + pageSize + ' per page'}`;
    }

    function renderEvents() {
        const list = get('events-list');
        list.replaceChildren();
        get('clear-visit-filter').hidden = !visitFilter;
        renderPagination();
        if (!allEvents.length) {
            const empty = document.createElement('div');
            empty.className = 'empty-state';
            empty.textContent = totalEvents || activeFilter !== 'all' || visitFilter || get('log-search').value.trim()
                ? 'No events match the current filter.' : 'No activity recorded yet.';
            list.appendChild(empty);
            return;
        }
        for (const entry of allEvents) {
            const card = document.createElement('article');
            card.className = 'event-card ' + eventTone(entry);

            const top = document.createElement('div');
            top.className = 'event-top';
            const titleRow = document.createElement('div');
            titleRow.className = 'event-title-row';

            const name = document.createElement('span');
            name.className = 'event-name';
            name.textContent = EVENT_LABELS[entry.event] || entry.event;
            titleRow.appendChild(name);

            if (entry.event === 'chapter_unlock_attempt') {
                const badge = document.createElement('span');
                badge.className = 'badge ' + (entry.details?.success ? 'ok' : 'warn');
                badge.textContent = entry.details?.success ? 'Unlocked' : 'Wrong try';
                titleRow.appendChild(badge);
            }
            if (entry.gps) {
                const badge = document.createElement('span');
                badge.className = 'badge accent';
                badge.textContent = 'GPS';
                titleRow.appendChild(badge);
            }
            if (entry.details?.isAdmin) {
                const badge = document.createElement('span');
                badge.className = 'badge';
                badge.textContent = 'Admin browser';
                titleRow.appendChild(badge);
            }
            if (entry.visitId) {
                const visitBtn = document.createElement('button');
                visitBtn.type = 'button';
                visitBtn.className = 'visit-btn';
                visitBtn.textContent = 'Visit ' + entry.visitId;
                visitBtn.addEventListener('click', () => {
                    visitFilter = visitFilter === entry.visitId ? '' : entry.visitId;
                    page = 1;
                    loadPage(true);
                });
                titleRow.appendChild(visitBtn);
            }

            const time = document.createElement('span');
            time.className = 'event-time';
            time.textContent = formatTime(entry.ts, entry.client?.localTime);
            top.append(titleRow, time);
            card.appendChild(top);

            const detailText = describeDetails(entry);
            if (detailText) {
                const details = document.createElement('p');
                details.className = 'event-details';
                details.textContent = detailText;
                card.appendChild(details);
            }

            const meta = document.createElement('div');
            meta.className = 'event-meta';
            addMetaItem(meta, 'IP', entry.server?.ip || 'unknown');
            addMetaItem(meta, 'IP location', formatGeo(entry.server?.geo));
            if (entry.gps) {
                const acc = entry.gps.accuracy !== null ? ` (±${entry.gps.accuracy}m)` : '';
                addMetaItem(meta, 'GPS', `${entry.gps.latitude}, ${entry.gps.longitude}${acc}`, entry.gps);
            }
            addMetaItem(meta, 'Device', formatDevice(entry.server?.device, entry.client));
            const contact = formatContact(entry.client?.contact);
            if (contact) addMetaItem(meta, 'Contact', contact);
            if (entry.client?.timezone || entry.server?.geo?.timezone) {
                addMetaItem(meta, 'Timezone', entry.client?.timezone || entry.server?.geo?.timezone);
            }
            if (entry.client?.referrer) {
                addMetaItem(meta, 'Referrer', entry.client.referrer);
            }
            card.appendChild(meta);
            list.appendChild(card);
        }
    }

    function renderDashboard(data) {
        get('admin-login-panel').hidden = true;
        get('admin-dashboard').hidden = false;
        const banner = get('storage-banner');
        if (data.storage?.configured) {
            banner.className = 'storage-banner';
            banner.textContent = `Log storage active: ${data.storage.label}. Showing ${data.pagination ? data.pagination.total : data.events.length} recent events.`;
        } else {
            banner.className = 'storage-banner warn';
            banner.textContent = 'Persistent log storage is not connected yet. Add Upstash Redis (upstash/upstash-kv) in Vercel Marketplace so logs persist across visits.';
        }
        renderSummary(data.summary || {});
        allEvents = Array.isArray(data.events) ? data.events : [];
        if (data.pagination) {
            page = data.pagination.page;
            pageSize = data.pagination.pageSize;
            totalPages = data.pagination.totalPages;
            totalEvents = data.pagination.total;
        }
        renderEvents();
    }

    function logQuery() {
        const params = new URLSearchParams();
        params.set('view', 'logs');
        params.set('page', String(page));
        params.set('pageSize', String(pageSize));
        params.set('filter', activeFilter);
        const q = get('log-search').value.trim();
        if (q) params.set('q', q);
        if (visitFilter) params.set('visitId', visitFilter);
        return '/api/admin?' + params.toString();
    }

    // Fetch one page (server does filtering + pagination); stats come along in the same response.
    async function loadPage(showLoading) {
        const seq = ++requestSeq;
        if (showLoading) get('dash-status').textContent = 'Loading…';
        try {
            const { response, result } = await adminRequest({ url: logQuery() });
            if (seq !== requestSeq) return;
            if (!response.ok) {
                get('dash-status').textContent = result.error || 'Could not read activity logs.';
                return;
            }
            if (!result.authenticated) { await prepare(); return; }
            get('dash-status').textContent = '';
            if (result.pagination) {
                page = result.pagination.page;
                pageSize = result.pagination.pageSize;
                totalPages = result.pagination.totalPages;
                totalEvents = result.pagination.total;
            }
            allEvents = Array.isArray(result.events) ? result.events : [];
            if (result.summary) renderSummary(result.summary);
            renderEvents();
        } catch {
            if (seq === requestSeq) get('dash-status').textContent = 'Could not read activity logs.';
        }
    }

    function renderSummary(s) {
        get('stat-unlocks').textContent = String(s.bookUnlocks || 0);
        get('stat-failed').textContent = String(s.failedBookLogins || 0);
        get('stat-chapters').textContent = String((s.chaptersUnlocked || []).length);
        get('stat-wrong-ch').textContent = String(s.wrongChapterAttempts || 0);
        get('stat-gps').textContent = String(s.gpsCaptures || 0);
        get('stat-ips').textContent = String(s.uniqueIps || 0);
    }

    async function prepare() {
        if (preparing) return;
        preparing = true;
        csrfToken = '';
        setReady(false);
        get('retry-admin').hidden = true;
        get('admin-login-status').textContent = 'Preparing admin login…';
        try {
            const { response, result } = await adminRequest();
            if (!response.ok) {
                get('admin-login-status').textContent = result.error || 'Admin login is unavailable.';
                get('retry-admin').hidden = false;
                return;
            }
            csrfToken = result.csrfToken || '';
            if (result.authenticated) {
                renderDashboard(result);
                await loadPage(false);
                return;
            }
            get('admin-login-panel').hidden = false;
            get('admin-dashboard').hidden = true;
            setReady(true);
            get('admin-login-status').textContent = '';
        } catch {
            get('admin-login-status').textContent = 'Could not connect to admin service.';
            get('retry-admin').hidden = false;
        } finally { preparing = false; }
    }

    get('show-admin-password').addEventListener('click', () => {
        const show = get('admin-password').type === 'password';
        get('admin-password').type = show ? 'text' : 'password';
        get('show-admin-password').textContent = show ? 'Hide' : 'Show';
        get('show-admin-password').setAttribute('aria-pressed', String(show));
    });
    get('admin-password').addEventListener('input', () => get('admin-password').removeAttribute('aria-invalid'));
    get('retry-admin').addEventListener('click', prepare);

    get('admin-login-form').addEventListener('submit', async event => {
        event.preventDefault();
        if (submitting || preparing || !csrfToken) return;
        submitting = true;
        get('open-admin').disabled = true;
        get('open-admin').textContent = 'Opening…';
        get('admin-login-status').textContent = '';
        try {
            const { response, result } = await adminRequest({
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'login', password: get('admin-password').value, csrfToken })
            });
            if (!response.ok || result.ok !== true) {
                get('admin-password').setAttribute('aria-invalid', 'true');
                get('admin-login-status').textContent = result.error || 'Could not sign in.';
                if (response.status === 403) await prepare();
                return;
            }
            get('admin-password').value = '';
            await prepare();
        } catch {
            get('admin-login-status').textContent = 'Could not connect. Try again.';
        } finally {
            submitting = false;
            setReady(Boolean(csrfToken));
            get('open-admin').textContent = 'Open logs';
        }
    });

    get('refresh-logs').addEventListener('click', async () => {
        await loadPage(true);
    });

    get('export-logs').addEventListener('click', async () => {
        get('dash-status').textContent = 'Preparing export…';
        try {
            const params = new URLSearchParams({ view: 'logs', page: '1', pageSize: '100', filter: activeFilter });
            const q = get('log-search').value.trim();
            if (q) params.set('q', q);
            if (visitFilter) params.set('visitId', visitFilter);
            const { response, result } = await adminRequest({ url: '/api/admin?' + params.toString() });
            if (!response.ok || !Array.isArray(result.events)) throw new Error('export');
            const blob = new Blob([JSON.stringify(result.events, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = `book-activity-${new Date().toISOString().slice(0, 10)}.json`;
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            get('dash-status').textContent = '';
        } catch {
            get('dash-status').textContent = 'Could not export logs.';
        }
    });

    get('clear-logs').addEventListener('click', () => { get('clear-confirm').hidden = false; });
    get('cancel-clear').addEventListener('click', () => { get('clear-confirm').hidden = true; });
    get('confirm-clear').addEventListener('click', async () => {
        get('clear-confirm').hidden = true;
        try {
            const { response, result } = await adminRequest({
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'clear', csrfToken })
            });
            if (!response.ok) {
                get('dash-status').textContent = result.error || 'Could not clear logs.';
                return;
            }
            await loadPage(false);
            get('dash-status').textContent = 'Logs cleared.';
        } catch {
            get('dash-status').textContent = 'Could not clear logs.';
        }
    });

    get('admin-logout').addEventListener('click', async () => {
        try {
            await adminRequest({
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'logout', csrfToken })
            });
        } finally {
            allEvents = [];
            await prepare();
        }
    });

    document.querySelectorAll('.filter-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            activeFilter = btn.dataset.filter || 'all';
            page = 1;
            loadPage(true);
        });
    });
    get('log-search').addEventListener('input', () => {
        window.clearTimeout(searchTimer);
        searchTimer = window.setTimeout(() => { page = 1; loadPage(false); }, 220);
    });
    get('clear-visit-filter').addEventListener('click', () => {
        visitFilter = '';
        page = 1;
        loadPage(true);
    });
    get('page-first').addEventListener('click', () => {
        if (page <= 1) return;
        page = 1;
        loadPage(true);
        window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    get('page-prev').addEventListener('click', () => {
        if (page <= 1) return;
        page -= 1;
        loadPage(true);
        window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    get('page-next').addEventListener('click', () => {
        if (page >= totalPages) return;
        page += 1;
        loadPage(true);
        window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    get('page-last').addEventListener('click', () => {
        if (page >= totalPages) return;
        page = totalPages;
        loadPage(true);
        window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    get('page-size').addEventListener('change', () => {
        const value = get('page-size').value;
        pageSize = value === 'all' ? 'all' : Number(value);
        page = 1;
        loadPage(true);
    });

    if (!['http:', 'https:'].includes(location.protocol)) {
        setReady(false);
        get('admin-login-status').textContent = 'Admin logs require the server URL (npm run dev or Vercel).';
        return;
    }
    prepare();
})();
