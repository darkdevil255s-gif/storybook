/* Chapter V opening: a cherry tree grows out of code, blossoms, and lets its petals fall.
   Canvas 2D only, no external libraries, so it runs offline like the rest of the book. */
(function () {
    'use strict';
    const overlay = document.getElementById('sakura-intro');
    const canvas = document.getElementById('sakura-canvas');
    const skip = document.getElementById('sakura-skip');
    if (!overlay || !canvas) return;

    const ctx = canvas.getContext('2d');
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const PINKS = ['#e8407e', '#ff4f8b', '#ff6f9f', '#ff8fb5', '#ffa6c4', '#ffbcd3', '#ffd2e1', '#ffe4ee', '#f26fa0', '#d9467f'];
    const TIMELINE = { grow: [0.15, 1.8], wood: [1.55, 3.0], bloom: [2.65, 4.3], petals: 3.7, total: 5.9 };

    function seeded(seed) {
        let s = seed >>> 0;
        return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
    }
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
    const ss = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

    let W = 0, H = 0, dpr = 1;
    let branches = [], blossoms = [], petals = [];
    let maxS = 1;
    let blossomSprites = [], petalSprites = [];
    let raf = 0, startTime = 0, revealed = false, doneCb = null;
    const liveClass = 'live';

    function makeBlossomSprite(color) {
        const c = document.createElement('canvas');
        c.width = c.height = 64;
        const x = c.getContext('2d');
        x.translate(32, 32);
        for (let i = 0; i < 5; i++) {
            x.save();
            x.rotate(i * Math.PI * 2 / 5);
            const g = x.createLinearGradient(0, -4, 0, -30);
            g.addColorStop(0, '#ffffff');
            g.addColorStop(0.35, color);
            g.addColorStop(1, color);
            x.fillStyle = g;
            x.beginPath();
            x.ellipse(0, -16, 9, 15, 0, 0, Math.PI * 2);
            x.fill();
            x.restore();
        }
        x.fillStyle = '#ffe08a';
        x.beginPath();
        x.arc(0, 0, 4, 0, Math.PI * 2);
        x.fill();
        return c;
    }

    function makePetalSprite(color) {
        const c = document.createElement('canvas');
        c.width = 32;
        c.height = 48;
        const x = c.getContext('2d');
        const g = x.createLinearGradient(0, 48, 0, 0);
        g.addColorStop(0, color);
        g.addColorStop(1, '#ffe8f0');
        x.fillStyle = g;
        x.beginPath();
        x.moveTo(16, 46);
        x.bezierCurveTo(-4, 30, 2, 4, 12, 2);
        x.lineTo(16, 7);
        x.lineTo(20, 2);
        x.bezierCurveTo(30, 4, 36, 30, 16, 46);
        x.fill();
        return c;
    }

    function buildTree() {
        const rand = seeded(2021);
        branches = []; blossoms = []; petals = []; maxS = 1;
        const unit = Math.min(H, W * 1.45);
        const baseX = W * 0.5, baseY = H * 0.9;

        function grow(x, y, ang, len, width, depth, s0) {
            if (branches.length > 850) return;
            const steps = depth < 2 ? 9 : depth < 5 ? 6 : 3;
            const pts = [{ x, y, s: s0 }];
            let px = x, py = y, a = ang;
            for (let i = 1; i <= steps; i++) {
                const wig = depth < 2 ? 0.07 : 0.2;
                a += (rand() - 0.5) * wig * 2;
                if (depth < 2) a += Math.sin(i * 0.8 + depth) * 0.05;
                px += Math.cos(a) * (len / steps);
                py += Math.sin(a) * (len / steps);
                pts.push({ x: px, y: py, s: s0 + len * i / steps });
            }
            const s1 = s0 + len;
            if (s1 > maxS) maxS = s1;
            branches.push({ pts, w0: width, w1: width * 0.68, depth });
            if (depth >= 8 || width < 1.1) { blossomsAt(px, py, s1, 3 + Math.floor(rand() * 3), 0.06, rand); return; }
            const n = depth === 0 ? 3 : depth < 3 ? (rand() < 0.55 ? 3 : 2) : (rand() < 0.28 ? 3 : 2);
            for (let i = 0; i < n; i++) {
                const spread = (depth === 0 ? 0.55 : 0.42) + rand() * 0.45;
                const side = i === 0 ? -1 : i === 1 ? 1 : (rand() < 0.5 ? -1 : 1);
                let na = a + side * spread * (0.7 + rand() * 0.5);
                if (depth < 4) na = na * 0.55 + (-Math.PI / 2) * 0.45;
                grow(px, py, na, len * (0.68 + rand() * 0.12), width * (0.6 + rand() * 0.08), depth + 1, s1);
            }
            if (depth >= 3 && depth < 7 && rand() < 0.45) {
                const k = 1 + Math.floor(rand() * (pts.length - 2));
                const side = rand() < 0.5 ? -1 : 1;
                grow(pts[k].x, pts[k].y, a + side * (0.7 + rand() * 0.4), len * 0.55, width * 0.45, depth + 2, pts[k].s);
            }
        }

        function blossomsAt(x, y, s, count, spread, rnd) {
            for (let i = 0; i < count; i++) {
                blossoms.push({
                    x: x + (rnd() - 0.5) * unit * spread,
                    y: y + (rnd() - 0.5) * unit * spread * 0.85,
                    s, r: 3.5 + rnd() * 4.5, rot: rnd() * 6.28,
                    ci: Math.floor(rnd() * PINKS.length)
                });
            }
        }

        grow(baseX, baseY, -Math.PI / 2 + 0.06, unit * 0.2, unit * 0.028, 0, 0);

        for (const b of branches) {
            if (b.depth >= 5) {
                for (let i = 1; i < b.pts.length; i++) {
                    if (rand() < 0.26) blossomsAt(b.pts[i].x, b.pts[i].y, b.pts[i].s, 1, 0.035, rand);
                }
            }
        }

        const NP = Math.round(clamp(W * H / 9000, 70, 150));
        for (let i = 0; i < NP; i++) {
            const b = blossoms[Math.floor(rand() * blossoms.length)] || { x: baseX, y: baseY };
            petals.push({
                x0: b.x, y0: b.y, o: rand(), sp: 0.055 + rand() * 0.06,
                ph: rand() * 6.28, sw: unit * (0.012 + rand() * 0.03),
                drift: (rand() - 0.5) * 0.5,
                rot: rand() * 6.28, vr: (rand() - 0.5) * 3,
                size: 4 + rand() * 5,
                ci: Math.floor(rand() * PINKS.length)
            });
        }

        blossomSprites = PINKS.map(makeBlossomSprite);
        petalSprites = PINKS.map(makePetalSprite);
    }

    function resize() {
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        W = window.innerWidth;
        H = window.innerHeight;
        canvas.width = Math.round(W * dpr);
        canvas.height = Math.round(H * dpr);
        canvas.style.width = W + 'px';
        canvas.style.height = H + 'px';
        buildTree();
    }

    function drawBranches(frontFraction, wood) {
        const front = frontFraction * maxS;
        for (const b of branches) {
            if (b.pts[0].s > front) continue;
            for (let i = 1; i < b.pts.length; i++) {
                const a = b.pts[i - 1], c = b.pts[i];
                if (a.s > front) break;
                const f = Math.min(1, (front - a.s) / Math.max(1e-6, c.s - a.s));
                const ex = a.x + (c.x - a.x) * f;
                const ey = a.y + (c.y - a.y) * f;
                const u = (i - 1 + f) / (b.pts.length - 1);
                const w = b.w0 + (b.w1 - b.w0) * u;
                ctx.beginPath();
                ctx.moveTo(a.x, a.y);
                ctx.lineTo(ex, ey);
                if (wood) {
                    ctx.globalCompositeOperation = 'source-over';
                    ctx.strokeStyle = b.depth < 2 ? '#6e5142' : b.depth < 4 ? '#7a5b4a' : '#8a6a58';
                    ctx.lineWidth = Math.max(1, w);
                } else {
                    const tipGlow = Math.max(0, 1 - (front - c.s) / (maxS * 0.08));
                    ctx.globalCompositeOperation = 'lighter';
                    ctx.strokeStyle = 'rgba(120,255,165,' + (0.22 + 0.55 * tipGlow).toFixed(3) + ')';
                    ctx.lineWidth = Math.max(1, w * 0.45);
                }
                ctx.lineCap = 'round';
                ctx.stroke();
            }
        }
        ctx.globalCompositeOperation = 'source-over';
    }

    function render(t) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, W, H);

        const bg = ctx.createRadialGradient(W * 0.5, H * 0.42, 0, W * 0.5, H * 0.42, Math.max(W, H) * 0.75);
        bg.addColorStop(0, '#1a1320');
        bg.addColorStop(0.55, '#0e0b13');
        bg.addColorStop(1, '#07060a');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, W, H);

        const growFront = ss(TIMELINE.grow[0], TIMELINE.grow[1], t) * 1.04;
        const woodFront = ss(TIMELINE.wood[0], TIMELINE.wood[1], t) * 1.04;
        const bloom = ss(TIMELINE.bloom[0], TIMELINE.bloom[1], t) * 1.12;

        if (growFront > 0) drawBranches(growFront, false);
        if (woodFront > 0) drawBranches(woodFront, true);

        for (const b of blossoms) {
            const ns = b.s / maxS;
        const open = ss(ns * 0.72 + 0.06, ns * 0.72 + 0.2, bloom);
            if (open <= 0.01) continue;
            const size = b.r * 2.4 * open;
            ctx.save();
            ctx.translate(b.x, b.y);
            ctx.rotate(b.rot + t * 0.18);
            ctx.globalAlpha = open;
            ctx.drawImage(blossomSprites[b.ci], -size, -size, size * 2, size * 2);
            ctx.restore();
        }
        ctx.globalAlpha = 1;

        if (t > TIMELINE.petals) {
            const span = H + 80;
            for (const p of petals) {
                const age = (((t - TIMELINE.petals) * p.sp + p.o) % 1);
                const y = p.y0 + age * (span - p.y0);
                const x = p.x0 + Math.sin(t * 1.2 + p.ph) * p.sw + age * W * 0.12 * p.drift;
                const a = Math.min(1, (t - TIMELINE.petals) * 2);
                ctx.save();
                ctx.translate(x, y);
                ctx.rotate(p.rot + t * p.vr);
                ctx.globalAlpha = a * 0.92;
                ctx.drawImage(petalSprites[p.ci], -p.size / 2, -p.size * 0.75, p.size, p.size * 1.5);
                ctx.restore();
            }
            ctx.globalAlpha = 1;
        }
    }

    // The tree is the art, not a splash: once it has grown it stays as the backdrop,
    // petals keep drifting, and the chapter scrolls up over it.
    function reveal() {
        if (revealed) return;
        revealed = true;
        overlay.classList.add(liveClass);
        document.body.classList.add('sakura-live');
        const cb = doneCb;
        doneCb = null;
        if (cb) cb();
    }

    function finishNow() {
        startTime = performance.now() - TIMELINE.total * 1000;
        render(TIMELINE.total);
        reveal();
    }

    function frame(now) {
        const t = (now - startTime) / 1000;
        render(t);
        if (t >= TIMELINE.total) reveal();
        raf = requestAnimationFrame(frame);
    }

    function onResize() {
        resize();
        if (reduced.matches) render(TIMELINE.total);
    }

    function play(done) {
        doneCb = done;
        overlay.hidden = false;
        overlay.classList.remove(liveClass);
        document.body.classList.remove('sakura-live');
        resize();
        if (reduced.matches) {
            // Calm static blossom: draw the finished tree once and free the page.
            render(TIMELINE.total);
            reveal();
            window.addEventListener('resize', onResize);
            return;
        }
        window.addEventListener('resize', onResize);
        startTime = performance.now();
        revealed = false;
        if (skip) skip.onclick = reveal;
        canvas.addEventListener('pointerdown', reveal, { once: true });
        window.addEventListener('keydown', function onKey(e) {
            if (e.key === 'Escape' || e.key === ' ' || e.key === 'Enter') {
                window.removeEventListener('keydown', onKey);
                reveal();
            }
        });
        raf = requestAnimationFrame(frame);
    }

    window.ChapterSakura = { play };
})();
