/* Chapter V epilogue: a portrait made only from the words he calls her.
   Luminance comes from portrait-data.js (a contrast-enhanced grid of the photoshoot photo),
   so no image load is needed. Supports a small size on the book page and a full-detail
   zoom/pan view for reading the individual words. */
(function () {
    'use strict';
    const canvas = document.getElementById('portrait-canvas');
    const grid = window.CHAPTER5_PORTRAIT;
    if (!canvas || !grid) return;

    // Every phrase is something he actually calls her or says to her.
    const WORDS = [
        'Pillu', 'Kiddo', 'Miss uh', 'Good girl', 'Sayloo', 'Dukkrrrr', 'Makda',
        'Jevlis ka', 'anything for my lady', 'always there for you', 'doi',
        'im sorry', 'Can I get a hug', "I'll be waiting", 'Jevlis ka', 'जेवलीस का?', 'खाना खाया?', 'ご飯食べた？',   'anything for my lady', 'माझ्या राणीसाठी काहीही', 'मेरी रानी के लिए कुछ भी', '君のためなら何でも',   'always there for you', 'मी नेहमी तुझ्यासोबत आहे', 'मैं हमेशा तुम्हारे साथ हूँ', 'いつもそばにいるよ',   'मला माफ कर', 'मुझे माफ कर दो', 'ごめんなさい',   'Can I get a hug?', 'एक मिठी मारू का?', 'क्या एक झप्पी मिलेगी?', 'ハグしてもいい？',   'मी वाट पाहत असेन', 'मैं इंतज़ार करूँगा', '待ってるね',    'Te amo', 'Te quiero',  'Je t’aime', 'Mon amour', 'Ti amo', 'Amore mio', 'Eu te amo', 'Meu amor', 'Ich liebe dich', 'Mein Schatz',  '愛してる',    '大好きだよ',    '사랑해',  '내 사랑',   'Σ’ αγαπώ', 'Αγάπη μου', 'أحبك',    'حبيبتي', 'Seni seviyorum', 'Aşkım', 'Я тебя люблю', 'Любимая',
    ];

    // Rows of words across the portrait height. More rows = finer portrait detail at 1x;
    // the text is small until you zoom in, which is the point.
    const ROWS = 92;
    const HOVER = 66;
    const MAX_ZOOM = 8;

    const ctx = canvas.getContext('2d');
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const stage = document.getElementById('portrait-stage');
    const zoomOut = document.getElementById('portrait-zoom-out');
    const zoomIn = document.getElementById('portrait-zoom-in');
    const zoomReset = document.getElementById('portrait-zoom-reset');
    const zoomLabel = document.getElementById('portrait-zoom-label');
    const hint = document.getElementById('portrait-hint');

    let byteCache = null;
    let W = 0, H = 0, dpr = 1;
    let words = [];
    let zoom = 1;
    let panX = 0, panY = 0;
    let mouse = { x: -999, y: -999 };
    let lastMove = 0;
    let running = false;
    let raf = 0;
    let t0 = performance.now();
    let rebuildTimer = 0;

    function luminance() {
        if (byteCache) return byteCache;
        const bin = atob(grid.data);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        byteCache = bytes;
        return bytes;
    }

    function seeded(seed) {
        let s = seed >>> 0;
        return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
    }

    // Base size: fit the stage (or the compact figure on narrow screens), in CSS pixels.
    function measure() {
        const wrapW = stage ? stage.clientWidth : (canvas.parentElement ? canvas.parentElement.clientWidth : 600);
        const wrapH = window.innerHeight * 0.72;
        let w = Math.min(wrapW, 760, wrapH * (grid.w / grid.h));
        if (w < 150) w = Math.max(150, wrapW);
        const h = w * (grid.h / grid.w);
        return { w, h };
    }

    // Words are laid out once in portrait (CSS px) space; zooming grows the canvas and its
    // backing store, so the same field of words gets bigger and stays crisp.
    function layout() {
        const size = measure();
        W = Math.round(size.w);
        H = Math.round(size.h);
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        // The stage keeps the base size; zoomed canvas is clipped by the stage, so the page never jumps.
        if (stage) stage.style.height = H + 'px';
        canvas.style.width = W + 'px';
        canvas.style.height = H + 'px';

        const line = H / ROWS;
        const fontPx = line * 0.8;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.font = '600 ' + fontPx.toFixed(2) + 'px Georgia, serif';
        ctx.textBaseline = 'middle';

        const data = luminance();
        const rand = seeded(7);
        words = [];
        for (let y = line / 2; y < H; y += line) {
            let x = -rand() * line * 2;
            while (x < W) {
                const text = WORDS[Math.floor(rand() * WORDS.length)];
                const w = ctx.measureText(text).width;
                const cx = Math.min(W - 1, Math.max(0, Math.round(x + w / 2)));
                const cy = Math.min(H - 1, Math.max(0, Math.round(y)));
                const gx = Math.min(grid.w - 1, Math.floor(cx / W * grid.w));
                const gy = Math.min(grid.h - 1, Math.floor(cy / H * grid.h));
                const lum = data[gy * grid.w + gx] / 255;
                words.push({ text, x, y, w, lum, seed: rand() * 10 });
                x += w + line * 0.45;
            }
        }
        sizeCanvas();
    }

    // On screen the canvas grows with zoom (CSS size), and the backing store grows with it,
    // so every glyph is rasterised at the size the reader is looking at.
    function sizeCanvas() {
        const cssW = Math.ceil(W * zoom);
        const cssH = Math.ceil(H * zoom);
        canvas.style.width = cssW + 'px';
        canvas.style.height = cssH + 'px';
        const cw = Math.round(cssW * dpr);
        const ch = Math.round(cssH * dpr);
        if (canvas.width !== cw) canvas.width = cw;
        if (canvas.height !== ch) canvas.height = ch;
    }

    function clampPan() {
        const stageW = stage ? stage.clientWidth : W;
        const stageH = stage ? stage.clientHeight : H;
        const maxX = Math.max(0, (W * zoom - stageW) / 2);
        const maxY = Math.max(0, (H * zoom - stageH) / 2);
        panX = Math.max(-maxX, Math.min(maxX, panX));
        panY = Math.max(-maxY, Math.min(maxY, panY));
    }

    function applyZoom() {
        clampPan();
        canvas.style.transform = zoom === 1 && !panX && !panY
            ? ''
            : 'translate(' + panX.toFixed(1) + 'px, ' + panY.toFixed(1) + 'px)';
        canvas.classList.toggle('zoomed', zoom > 1);
        if (stage) stage.classList.toggle('zoomed', zoom > 1);
        if (zoomLabel) zoomLabel.textContent = zoom.toFixed(1) + '×';
        if (zoomOut) zoomOut.disabled = zoom <= 1.001;
        if (zoomIn) zoomIn.disabled = zoom >= MAX_ZOOM - 0.001;
        if (zoomReset) zoomReset.disabled = zoom <= 1.001;
        if (hint) hint.hidden = zoom > 1;
        sizeCanvas();
        if (!running) draw(performance.now());
    }

    function setZoom(next, originX, originY) {
        const old = zoom;
        const target = Math.max(1, Math.min(MAX_ZOOM, next));
        if (Math.abs(target - old) < 0.001) return;
        // Keep the point under the cursor/tap roughly in place while zooming.
        // Screen offset of a portrait point p is: (p - W/2) * zoom + pan.
        const ox = originX === undefined ? W / 2 : originX;
        const oy = originY === undefined ? H / 2 : originY;
        panX = panX + (ox - W / 2) * (old - target);
        panY = panY + (oy - H / 2) * (old - target);
        zoom = target;
        applyZoom();
    }

    function draw(now) {
        const t = now - t0;
        let mx = mouse.x, my = mouse.y;
        // When nobody is touching the portrait, let a soft brush drift across it on its own.
        if (now - lastMove > 2400) {
            mx = W * (0.5 + 0.34 * Math.sin(t * 0.00055));
            my = H * (0.5 + 0.34 * Math.cos(t * 0.00075));
        }
        // Logical portrait space -> CSS size (scaled by zoom) -> device pixels (dpr).
        const scale = dpr * zoom;
        ctx.setTransform(scale, 0, 0, scale, 0, 0);
        ctx.fillStyle = '#0c0a10';
        ctx.fillRect(0, 0, W, H);
        const line = H / ROWS;
        const fontPx = line * 0.8;
        ctx.font = '600 ' + fontPx.toFixed(2) + 'px Georgia, serif';
        ctx.textBaseline = 'middle';
        for (const wd of words) {
            const dx = wd.x + wd.w / 2 - mx;
            const dy = wd.y - my;
            const near = Math.exp(-(dx * dx + dy * dy) / (HOVER * HOVER));
            const grey = Math.pow(wd.lum, 1.3) * 255;
            const tr = Math.min(255, 210 + 45 * wd.lum);
            const tg = 120 + 100 * wd.lum;
            const tb = 150 + 80 * wd.lum;
            const r = Math.round(grey + (tr - grey) * near);
            const g = Math.round(grey + (tg - grey) * near);
            const b = Math.round(grey + (tb - grey) * near);
            const lift = near * line * 0.4 * Math.sin(t / 380 + wd.seed);
            ctx.fillStyle = 'rgb(' + r + ',' + g + ',' + b + ')';
            ctx.fillText(wd.text, wd.x, wd.y - lift);
        }
    }

    function loop(now) {
        if (!running) return;
        draw(now);
        raf = requestAnimationFrame(loop);
    }

    function start() {
        if (running) return;
        if (reduced.matches) { draw(performance.now()); return; }
        running = true;
        t0 = performance.now();
        raf = requestAnimationFrame(loop);
    }

    function stop() {
        running = false;
        window.cancelAnimationFrame(raf);
    }

    // Hover highlight follows the pointer in unzoomed canvas coordinates.
    function toPortrait(clientX, clientY) {
        const rect = canvas.getBoundingClientRect();
        return {
            x: (clientX - rect.left) * (W / rect.width),
            y: (clientY - rect.top) * (H / rect.height)
        };
    }

    canvas.addEventListener('pointermove', e => {
        const p = toPortrait(e.clientX, e.clientY);
        mouse.x = p.x;
        mouse.y = p.y;
        lastMove = performance.now();
        if (reduced.matches) draw(lastMove);
    });
    canvas.addEventListener('pointerleave', () => {
        mouse.x = mouse.y = -999;
        lastMove = 0;
    });

    // Zoom controls.
    if (zoomIn) zoomIn.addEventListener('click', () => setZoom(zoom * 1.6));
    if (zoomOut) zoomOut.addEventListener('click', () => setZoom(zoom / 1.6));
    if (zoomReset) zoomReset.addEventListener('click', () => { zoom = 1; panX = panY = 0; applyZoom(); });

    // Wheel zoom over the stage (desktop).
    if (stage) {
        stage.addEventListener('wheel', e => {
            if (Math.abs(e.deltaY) < 1) return;
            // Let the page scroll normally at 1x; Ctrl+wheel (or already zoomed) zooms the portrait.
            if (zoom <= 1.001 && !e.ctrlKey) return;
            e.preventDefault();
            const p = toPortrait(e.clientX, e.clientY);
            setZoom(zoom * (e.deltaY < 0 ? 1.18 : 1 / 1.18), p.x, p.y);
        }, { passive: false });
    }

    // Pinch zoom + drag pan with pointer events (touch and pen).
    const pointers = new Map();
    let pinchStart = 0, pinchZoom = 1, dragStart = null;
    function dist() {
        const p = [...pointers.values()];
        return Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
    }
    canvas.addEventListener('pointerdown', e => {
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        canvas.setPointerCapture?.(e.pointerId);
        if (pointers.size === 2) {
            pinchStart = dist();
            pinchZoom = zoom;
            dragStart = null;
        } else if (pointers.size === 1 && zoom > 1) {
            dragStart = { x: e.clientX - panX, y: e.clientY - panY };
        }
    });
    canvas.addEventListener('pointermove', e => {
        if (!pointers.has(e.pointerId)) return;
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pointers.size === 2 && pinchStart > 0) {
            const d = dist();
            const p = [...pointers.values()];
            const c = toPortrait((p[0].x + p[1].x) / 2, (p[0].y + p[1].y) / 2);
            setZoom(pinchZoom * (d / pinchStart), c.x, c.y);
        } else if (pointers.size === 1 && dragStart && zoom > 1) {
            panX = e.clientX - dragStart.x;
            panY = e.clientY - dragStart.y;
            applyZoom();
        }
    });
    function endPointer(e) {
        pointers.delete(e.pointerId);
        if (pointers.size < 2) { pinchStart = 0; }
        if (pointers.size < 1) { dragStart = null; }
    }
    canvas.addEventListener('pointerup', endPointer);
    canvas.addEventListener('pointercancel', endPointer);

    // Double-tap / double-click toggles a comfortable reading zoom.
    canvas.addEventListener('dblclick', e => {
        const p = toPortrait(e.clientX, e.clientY);
        if (zoom > 1.01) { zoom = 1; panX = panY = 0; applyZoom(); }
        else setZoom(2.6, p.x, p.y);
    });

    window.addEventListener('keydown', e => {
        if (zoom <= 1) return;
        const step = 60;
        if (e.key === 'ArrowLeft') { panX += step; applyZoom(); e.preventDefault(); }
        else if (e.key === 'ArrowRight') { panX -= step; applyZoom(); e.preventDefault(); }
        else if (e.key === 'ArrowUp') { panY += step; applyZoom(); e.preventDefault(); }
        else if (e.key === 'ArrowDown') { panY -= step; applyZoom(); e.preventDefault(); }
        else if (e.key === '0' || e.key === 'Escape') { zoom = 1; panX = panY = 0; applyZoom(); }
    });

    window.addEventListener('resize', () => {
        window.clearTimeout(rebuildTimer);
        rebuildTimer = window.setTimeout(() => {
            layout();
            panX = panY = 0;
            applyZoom();
            if (reduced.matches) draw(performance.now());
        }, 150);
    });

    document.addEventListener('DOMContentLoaded', () => {
        layout();
        applyZoom();
        if (reduced.matches) draw(performance.now());
        if ('IntersectionObserver' in window) {
            const observer = new IntersectionObserver(entries => {
                entries.forEach(entry => {
                    if (entry.isIntersecting) start();
                    else stop();
                });
            }, { threshold: 0.05 });
            observer.observe(canvas);
        } else {
            start();
        }
    });
})();
