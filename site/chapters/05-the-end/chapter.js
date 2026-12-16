/* Chapter V: the last page. No riddle, no password; only the reader and the credits. */
(function () {
    'use strict';
    const tools = window.ChapterTools;
    const SONGS = Array.isArray(window.CHAPTER5_SONGS) ? window.CHAPTER5_SONGS : [];
    const get = id => document.getElementById(id);
    const timers = tools.timers();
    let opened = false;
    let currentSong = -1;

    function buildToc() {
        const list = get('end-toc-list');
        const sections = [...document.querySelectorAll('.end-section')];
        if (!list || !sections.length) return;
        list.replaceChildren();
        sections.forEach((section, index) => {
            const title = section.querySelector('.end-section-title')?.textContent || 'Section';
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'end-toc-link';
            button.textContent = String(index + 1).padStart(2, '0') + ' ' + title;
            button.setAttribute('aria-current', 'false');
            button.addEventListener('click', () => {
                section.open = true;
                section.scrollIntoView({ behavior: tools.reducedMotion() ? 'auto' : 'smooth', block: 'start' });
                section.querySelector('summary')?.focus({ preventScroll: true });
                window.BookTracker?.track('chapter_progress', {
                    chapter: '05-the-end', action: 'section-open', index: index + 1, target: title
                });
            });            list.appendChild(button);
        });
    }

    function syncToc() {
        const sections = [...document.querySelectorAll('.end-section')];
        const links = [...document.querySelectorAll('.end-toc-link')];
        const open = sections.findIndex(section => section.open);
        links.forEach((link, i) => link.setAttribute('aria-current', String(i === open)));
    }

    function wireSections() {
        document.querySelectorAll('.end-section').forEach((section, index) => {
            const title = section.querySelector('.end-section-title')?.textContent || '';
            section.addEventListener('toggle', () => {
                syncToc();
                if (!section.open) return;
                // One section at a time keeps the fixed-height reading area predictable.
                document.querySelectorAll('.end-section[open]').forEach(other => {
                    if (other !== section) other.open = false;
                });
                section.scrollIntoView({ behavior: tools.reducedMotion() ? 'auto' : 'smooth', block: 'start' });
                window.BookTracker?.track('chapter_progress', {
                    chapter: '05-the-end', action: 'section-open', index: index + 1, target: title
                });
            });
        });
    }

    // Heartbeat slows and the glow dims as the reader nears the end of the chapter.
    function wirePulse() {
        const scene = get('heart-scene');
        const screen = get('end-screen');
        if (!scene || !screen) return;
        let frame = 0;
        const update = () => {
            frame = 0;
            const max = Math.max(1, document.documentElement.scrollHeight - innerHeight);
            const progress = Math.min(1, Math.max(0, scrollY / max));
            // 2.6s resting pulse easing down to 6.5s near the last line.
            const beat = (2.6 + progress * 3.9).toFixed(2) + 's';
            // Glow fades from rosy to nearly dark by the credits.
            const glow = (0.22 * (1 - progress * 0.82)).toFixed(3);
            scene.style.setProperty('--beat', beat);
            scene.style.setProperty('--glow', glow);
        };
        const onScroll = () => { if (!frame) frame = requestAnimationFrame(update); };
        window.addEventListener('scroll', onScroll, { passive: true });
        window.addEventListener('resize', onScroll, { passive: true });
        update();
    }

    function escapeHtml(value) {
        return String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    }

    function songFile(song) {
        if (!song || typeof song.file !== 'string' || !song.file) return '';
        // Local filenames only, so an entry cannot point at an external host.
        return /^[\w .&()'-]+\.mp3$/i.test(song.file) ? song.file : '';
    }

    function buildSongs() {
        const list = get('song-list');
        list.replaceChildren();
        SONGS.forEach((song, index) => {
            const item = document.createElement('li');
            const available = Boolean(songFile(song));
            const card = document.createElement('button');
            card.type = 'button';
            card.className = 'song-card' + (available ? '' : ' unavailable');
            card.dataset.index = String(index);
            card.setAttribute('aria-label', available
                ? 'Play ' + song.title + ', ' + song.stage
                : song.title + ', ' + song.stage + '. Audio not added yet.');
            card.innerHTML =
                '<span class="song-number">' + String(index + 1).padStart(2, '0') + '</span>' +
                '<span class="song-copy">' +
                '<span class="song-title">' + escapeHtml(song.title) + '</span>' +
                '<span class="song-stage">' + escapeHtml(song.stage || '') + '</span>' +
                '<span class="song-line">' + escapeHtml(song.line || '') + '</span>' +
                '</span>' +
                '<span class="song-play" aria-hidden="true">' + (available ? '▶' : '–') + '</span>';
            card.addEventListener('click', () => toggleSong(index));
            item.appendChild(card);
            list.appendChild(item);
        });
        if (!SONGS.length) {
            const item = document.createElement('li');
            item.className = 'credits-intro';
            item.textContent = 'The credits are still being written.';
            list.appendChild(item);
        }
    }

    function paintCards() {
        const audio = get('bg-music');
        document.querySelectorAll('.song-card').forEach(card => {
            const index = Number(card.dataset.index);
            const playing = index === currentSong && !audio.paused;
            card.classList.toggle('playing', playing);
            card.setAttribute('aria-pressed', String(playing));
            const icon = card.querySelector('.song-play');
            if (icon) icon.textContent = card.classList.contains('unavailable') ? '–' : (playing ? '❚❚' : '▶');
        });
    }

    function toggleSong(index) {
        const song = SONGS[index];
        const file = songFile(song);
        const audio = get('bg-music');
        if (!file) {
            get('song-status').textContent = 'That song has not been added to this chapter yet.';
            window.BookTracker?.track('chapter_music', { chapter: '05-the-end', action: 'unavailable', index: index + 1 });
            return;
        }
        if (currentSong === index && !audio.paused) {
            audio.pause();
            get('song-status').textContent = 'Music paused.';
            return;
        }
        currentSong = index;
        // Same gesture that clicked the card, so mobile browsers allow playback.
        tools.playMusic(audio, get('music-toggle'), file, 0.32);
        get('music-toggle').hidden = false;
        get('song-status').textContent = 'Now playing: ' + song.title + ' — ' + song.stage + '.';
        window.BookTracker?.track('chapter_music', {
            chapter: '05-the-end', action: 'play', index: index + 1, target: song.title
        });
    }

    function openChapter() {
        if (opened) return;
        opened = true;
        const button = get('open-last');
        button.disabled = true;
        button.textContent = 'Opening…';
        get('lock-heart').classList.add('healed');
        window.BookTracker?.track('chapter_unlock_attempt', {
            chapter: '05-the-end', chapterTitle: 'The End...?', success: true, attempt: 'last page', attemptNumber: 1
        });
        get('lock-screen').classList.add('fade-out');
        timers.later(() => {
            tools.setActive(get('lock-screen'), false);
            get('lock-screen').hidden = true;
            get('end-screen').hidden = false;
            tools.setActive(get('end-screen'), true);
            document.body.classList.add('unlocked');
            get('chapter-title').focus({ preventScroll: true });
            get('music-toggle').hidden = true;
            revealSections();
            window.BookTracker?.track('chapter_opened', { chapter: '05-the-end', chapterTitle: 'The End...?' });
        }, 700);
    }

    function revealSections() {
        const sections = [...document.querySelectorAll('.end-section')];
        if ('IntersectionObserver' in window && sections.length) {
            const milestones = new Map();
            [25, 50, 75, 100].forEach(pct => {
                const idx = Math.min(sections.length - 1, Math.max(0, Math.floor((sections.length - 1) * (pct / 100))));
                milestones.set(sections[idx], pct);
            });
            const seen = new Set();
            const observer = new IntersectionObserver(entries => {
                entries.forEach(entry => {
                    if (!entry.isIntersecting) return;
                    entry.target.classList.add('arriving');
                    const pct = milestones.get(entry.target);
                    if (pct && !seen.has(pct)) {
                        seen.add(pct);
                        window.BookTracker?.track('chapter_progress', { chapter: '05-the-end', percent: pct });
                        if (pct === 100) window.BookTracker?.track('chapter_end', { chapter: '05-the-end' });
                    }
                    observer.unobserve(entry.target);
                });
            }, { threshold: 0.02 });
            sections.forEach(section => observer.observe(section));
        }
    }

    document.addEventListener('DOMContentLoaded', () => {
        tools.setActive(get('end-screen'), false);
        tools.bindMusic(get('bg-music'), get('music-toggle'));
        buildToc();
        wireSections();
        syncToc();
        wirePulse();
        buildSongs();
        get('open-last').addEventListener('click', openChapter);
        const audio = get('bg-music');
        audio.addEventListener('play', paintCards);
        audio.addEventListener('pause', () => {
            paintCards();
            if (opened && !window.BookTracker?.isLeaving?.()) {
                window.BookTracker?.track('chapter_music', { chapter: '05-the-end', action: 'pause' });
            }
        });
        audio.addEventListener('ended', () => {
            get('song-status').textContent = 'That was the last song.';
            paintCards();
        });
        audio.addEventListener('error', () => {
            get('song-status').textContent = 'That song could not be loaded.';
            paintCards();
        });
        get('music-toggle').addEventListener('click', () => {
            if (currentSong < 0) return;
            tools.toggleMusic(audio, get('music-toggle'), songFile(SONGS[currentSong]), 0.32);
        });

        window.addEventListener('pagehide', () => {
            if (!opened) return;
            // Beacon so the final event survives navigation.
            window.BookTracker?.track('chapter_end', { chapter: '05-the-end', reason: 'left-credits' });
        });
    });
})();
