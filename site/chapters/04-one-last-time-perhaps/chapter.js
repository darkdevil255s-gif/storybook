/* Chapter IV's key recalls what the reader's heart wanted when he was leaving.
   These client-side gates are a reading experience, not server-side authentication. */
(function () {
    'use strict';
    const tools = window.ChapterTools;
    const UNLOCK_ANSWERS = ['stay', 'to stay', 'stay.'];
    const MUSIC_FILE = 'kalle-kalle.mp3';
    const MUSIC_VOLUME = 0.3;
    const get = id => document.getElementById(id);
    const gateTimers = tools.timers();
    let opening = false;
    let unlocked = false;
    let wrongCount = 0;

    function openLetter() {
        opening = true;
        get('unlock-btn').disabled = true;
        get('unlock-btn').textContent = 'Opening…';
        // Start within the unlock gesture, not the fade timeout, so mobile browsers allow audio.
        tools.playMusic(get('bg-music'), get('music-toggle'), MUSIC_FILE, MUSIC_VOLUME).then(() => {
            if (get('bg-music').paused && !get('bg-music').error) {
                get('music-status').textContent = 'Press Play Song to start the song.';
                window.BookTracker?.track('chapter_music', { chapter: '04-one-last-time-perhaps', action: 'blocked' });
            }
        });
        get('lock-screen').classList.add('fade-out');
        gateTimers.later(() => {
            opening = false;
            unlocked = true;
            tools.setActive(get('lock-screen'), false);
            get('lock-screen').hidden = true;
            get('letter-screen').hidden = false;
            tools.setActive(get('letter-screen'), true);
            document.body.classList.add('unlocked');
            get('music-toggle').hidden = false;
            get('letter-title').focus({ preventScroll: true });
            revealSections();
            window.ChapterAutumn.start();
        }, 700);
    }

    function revealSections() {
        const sections = [...document.querySelectorAll('[data-reveal]')];
        if ('IntersectionObserver' in window && sections.length) {
            const milestones = new Map();
            [25, 50, 75, 100].forEach(pct => {
                const idx = Math.min(sections.length - 1, Math.max(0, Math.floor((sections.length - 1) * (pct / 100))));
                milestones.set(sections[idx], pct);
            });
            const seen = new Set();
            const progressObserver = new IntersectionObserver(entries => {
                entries.forEach(entry => {
                    if (!entry.isIntersecting) return;
                    const pct = milestones.get(entry.target);
                    if (pct && !seen.has(pct)) {
                        seen.add(pct);
                        window.BookTracker?.track('chapter_progress', { chapter: '04-one-last-time-perhaps', percent: pct });
                        if (pct === 100) window.BookTracker?.track('chapter_end', { chapter: '04-one-last-time-perhaps' });
                    }
                    progressObserver.unobserve(entry.target);
                });
            }, { threshold: 0.05 });
            milestones.forEach((_, el) => progressObserver.observe(el));
        }
        if (tools.reducedMotion() || !('IntersectionObserver' in window)) return;
        const observer = new IntersectionObserver(entries => {
            entries.forEach(entry => {
                if (!entry.isIntersecting) return;
                entry.target.classList.add('arriving');
                observer.unobserve(entry.target);
            });
        }, { threshold: 0.05, rootMargin: '0px 0px -5% 0px' });
        sections.forEach(section => observer.observe(section));
    }

    document.addEventListener('DOMContentLoaded', () => {
        tools.bindMusic(get('bg-music'), get('music-toggle'));
        window.ChapterAutumn.preview();
        get('unlock-form').addEventListener('submit', event => {
            event.preventDefault();
            if (opening || unlocked) return;
            const input = get('chapter-password');
            const rawAttempt = input.value.trim();
            const answer = tools.normalizeAnswer(rawAttempt);
            if (UNLOCK_ANSWERS.some(option => tools.normalizeAnswer(option) === answer)) {
                window.BookTracker?.track('chapter_unlock_attempt', {
                    chapter: '04-one-last-time-perhaps', chapterTitle: 'One Last Time, Perhaps.',
                    success: true, attempt: rawAttempt, attemptNumber: wrongCount + 1
                });
                input.removeAttribute('aria-invalid');
                get('lock-wrong').textContent = '';
                openLetter();
            } else {
                wrongCount++;
                window.BookTracker?.track('chapter_unlock_attempt', {
                    chapter: '04-one-last-time-perhaps', chapterTitle: 'One Last Time, Perhaps.',
                    success: false, attempt: rawAttempt, attemptNumber: wrongCount
                });
                input.setAttribute('aria-invalid', 'true');
                get('lock-wrong').textContent = answer
                    ? 'Not quite. Think of what your heart wanted when I was leaving.'
                    : 'Enter your answer to open the letter.';
                input.focus();
            }
        });
        get('music-toggle').addEventListener('click', () => {
            if (!unlocked) return;
            tools.toggleMusic(get('bg-music'), get('music-toggle'), MUSIC_FILE, MUSIC_VOLUME);
        });
        get('atmosphere-toggle').addEventListener('click', () => {
            if (!unlocked) return;
            window.ChapterAutumn.togglePause();
            window.BookTracker?.track('chapter_progress', {
                chapter: '04-one-last-time-perhaps',
                action: 'scenery-toggle',
                sceneryPaused: get('atmosphere-toggle').getAttribute('aria-pressed') === 'true'
            });
        });
        const audio = get('bg-music');
        audio.addEventListener('play', () => {
            get('music-status').textContent = 'Song is playing. Pause whenever you like.';
            if (unlocked || opening) window.BookTracker?.track('chapter_music', { chapter: '04-one-last-time-perhaps', action: 'play' });
        });
        audio.addEventListener('pause', () => {
            get('music-status').textContent = 'Music paused. Keep reading at your own pace.';
            if (unlocked && !window.BookTracker?.isLeaving?.()) {
                window.BookTracker?.track('chapter_music', { chapter: '04-one-last-time-perhaps', action: 'pause' });
            }
        });
        audio.addEventListener('error', () => { get('music-status').textContent = 'Song could not load. Press retry, or keep reading without music.'; });
        get('read-again').addEventListener('click', () => {
            window.BookTracker?.track('chapter_restart', { chapter: '04-one-last-time-perhaps' });
            tools.pauseMedia();
            window.ChapterAutumn.stop();
            location.reload();
        });
    });
})();
