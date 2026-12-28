(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const D = window.CLIPS, still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  // The demo reports its own height. Nothing here asks it to load its networks: that waits for a click inside it.
  const fr = $('#demo iframe');
  let later = 0;
  addEventListener('message', (e) => {
    if (e.source !== fr.contentWindow || !e.data || e.data.type !== 'demo-height' || !(e.data.height > 200)) return;
    const h = Math.min(4000, Math.ceil(e.data.height)), set = () => { fr.style.height = h + 'px'; };
    clearTimeout(later); if (h >= fr.offsetHeight) set(); else later = setTimeout(set, 700);   // shrink only once the demo has settled
  });
  fr.src = fr.dataset.src;   // set after the listener, so that the first height is not missed

  $$('[data-link]').forEach((a) => {
    const url = window.LINKS[a.dataset.link];
    if (url) { a.href = url; if (/^https/.test(url)) { a.target = '_blank'; a.rel = 'noopener'; } return; }
    const s = el('span', a.className + ' is-soon'); s.append(...a.childNodes, el('small', '', 'coming soon')); a.replaceWith(s);
  });

  // The dialogue line spoken at time t; between two lines the last one stays.
  const lineAt = (c, t) => { let k = -1; c.lines.forEach((l, i) => { if (t >= l[0] - .05) k = i; }); return k; };
  function showLine(box, c, t) {
    const k = lineAt(c, t); if (box._k === k && box._c === c) return; box._k = k; box._c = c; box.replaceChildren();
    if (k < 0) return; const l = c.lines[k];
    box.append(el('b', l[2] ? 'b' : 'a', c.names[l[2]] + ': '), l[3]);
  }

  const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  const ICON = { play: 'M4 2.5v11l9-5.5z', pause: 'M4 2.5h3v11H4zM9 2.5h3v11H9z', off: 'M2 6v4h2.5L8 13V3L4.5 6zM10 6l4 4M14 6l-4 4', on: 'M2 6v4h2.5L8 13V3L4.5 6zM10.3 5.6a3.4 3.4 0 0 1 0 4.8M12 3.8a6 6 0 0 1 0 8.4' };
  const icon = (b, k, label) => { if (b._k === k) return; b._k = k; b.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${ICON[k]}"/></svg>`; b.setAttribute('aria-label', label); };
  const pc = (t, T) => (100 * t / T) + '%';

  // One clip has sound at a time.
  let loud = null;
  function setSound(p, on) {
    if (on && loud && loud !== p) setSound(loud, false);
    p.v.muted = !on; if (p.snd) icon(p.snd, on ? 'on' : 'off', on ? 'Turn the sound off' : 'Turn the sound on');
    loud = on ? p : loud === p ? null : loud;
  }
  const players = new Map();
  const near = new IntersectionObserver((es) => es.forEach((e) => { const p = players.get(e.target); if (e.isIntersecting) { p.load(); near.unobserve(e.target); } }), { rootMargin: '500px 0px' });
  const seen = new IntersectionObserver((es) => es.forEach((e) => {
    const p = players.get(e.target); p.visible = e.isIntersecting && e.intersectionRatio >= .2;
    if (p.visible) { if (p.auto && !p.held && (!still || p.started)) p.v.play().catch(() => {}); } else { p.v.pause(); if (loud === p && p.auto) setSound(p, false); }
  }), { threshold: [0, .2] });

  /* A clip and its bar: play, a slider over the whole clip with the speech of both persons on it, the time, sound.
     o.auto: loops silently while it is in view. o.lanes: rows of events above the slider. */
  function player(box, v, c, tick, o = {}) {
    const T = c.dur, url = `media/${c.id}.mp4`, p = { box, v, visible: false, started: false, held: false, touched: false, auto: o.auto !== false };
    v.playsInline = true; v.setAttribute('playsinline', ''); v.preload = 'none'; if (p.auto) { v.muted = true; v.loop = true; }
    p.load = () => { if (!v.getAttribute('src')) { v.src = url; v.load(); } };
    // A server without byte ranges cannot seek: then take the whole file once. Until then a wanted position waits.
    let whole = false, can = false, want = null;
    v.addEventListener('loadedmetadata', () => {
      if (whole || !/^http/.test(location.protocol) || (v.seekable.length && v.seekable.end(v.seekable.length - 1) > v.duration - 1)) { can = true; if (want != null) { v.currentTime = want; want = null; } return; }
      whole = true; fetch(url).then((q) => q.blob()).then((b) => { const on = !v.paused; want = want ?? v.currentTime; v.src = URL.createObjectURL(b); if (on) v.play().catch(() => {}); });
    });

    const bar = el('div', 'bar'), play = el('button', 'bt'), track = el('div', 'track'), r = el('input'), time = el('span', 'time');
    play.type = 'button'; r.type = 'range'; r.min = 0; r.max = T; r.step = .01; r.value = 0; r.setAttribute('aria-label', 'Position in the clip');
    const seg = (row, t0, t1, who, text) => { const i = el('i', who === 2 ? 'ab' : who ? 'b' : 'a', text); i.style.left = pc(t0, T); i.style.width = pc(Math.max(t1 - t0, T / 250), T); if (text) i.title = text; row.append(i); return i; };
    (o.lanes || []).forEach((L) => { const row = el('div', 'lane'); L.forEach((e) => seg(row, ...e)); track.append(row); });
    const talk = el('div', 'talk'); (c.lines || []).forEach((l) => seg(talk, l[0], l[1], l[2])); const head = el('div', 'head-line'), slot = el('div', 'slot'); slot.append(talk, r); track.append(slot, head);
    bar.append(play, track, time); if (!c.silent) { p.snd = el('button', 'bt'); p.snd.type = 'button'; bar.append(p.snd); p.snd.addEventListener('click', () => p.sound()); }
    (o.at || box).append(bar); if (o.lanes) bar.classList.add('has-lanes');
    if (o.lanes) new ResizeObserver(() => track.querySelectorAll('.lane i').forEach((i) => { i.classList.remove('cut'); i.classList.toggle('cut', i.scrollWidth > i.clientWidth); })).observe(track);   // a label that does not fit is left to the tooltip

    let drag = false, raf = 0;
    const show = (t) => { if (!drag) r.value = t; head.style.left = pc(t, T); time.textContent = `${mmss(t)} / ${mmss(T)}`; r.setAttribute('aria-valuetext', `${mmss(t)} of ${mmss(T)}`); tick(t); };
    const loop = () => { if (want == null) show(v.currentTime); raf = v.paused ? 0 : requestAnimationFrame(loop); };
    const state = () => icon(play, v.paused && !drag ? 'play' : 'pause', v.paused ? 'Play' : 'Pause');
    v.addEventListener('play', () => { state(); if (!p.auto && !v.muted) { if (loud && loud !== p) setSound(loud, false); setSound(p, true); } if (!raf) loop(); });
    v.addEventListener('pause', state);
    v.addEventListener('seeked', () => { if (can && want != null) { const t = want; want = null; if (Math.abs(t - v.currentTime) > .03) { v.currentTime = t; return; } } show(v.currentTime); });
    p.seek = (t) => {   // while one seek is running only the newest position is kept, so the picture follows the finger
      p.load(); p.started = p.touched = true; t = Math.max(0, Math.min(T - .05, t)); show(t);
      if (!can || v.seeking) want = t; else v.currentTime = t;
    };
    const on = () => { p.held = false; p.started = true; p.load(); v.play().catch(() => {}); };
    p.toggle = () => { if (v.paused) on(); else { p.held = true; v.pause(); } };
    p.sound = () => { const s = v.muted; if (s && p.auto && !p.touched) { p.load(); if (v.readyState) p.seek(0); } setSound(p, s); if (s) on(); };
    p.jump = (t) => { p.seek(t); on(); };
    play.addEventListener('click', p.toggle);
    let was = false; const from = (e) => { if (drag) return; drag = true; was = !v.paused; v.pause(); }, to = () => { if (!drag) return; drag = false; if (was) on(); else { p.held = true; state(); } };
    r.addEventListener('pointerdown', from); r.addEventListener('input', () => p.seek(+r.value)); ['pointerup', 'pointercancel'].forEach((k) => r.addEventListener(k, to)); r.addEventListener('change', to);
    r.addEventListener('keydown', (e) => { const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (d) { e.preventDefault(); p.seek(v.currentTime + d); } else if (e.key === ' ') { e.preventDefault(); p.toggle(); } });
    track.querySelectorAll('.lane').forEach((l) => l.addEventListener('click', (e) => { const b = track.getBoundingClientRect(); p.jump(e.target.tagName === 'I' ? parseFloat(e.target.style.left) / 100 * T : T * (e.clientX - b.left) / b.width); }));
    players.set(box, p); if (p.auto) near.observe(box); seen.observe(box); state(); if (p.snd) icon(p.snd, p.auto ? 'off' : 'on', 'Turn the sound on'); show(0); return p;
  }

  // Single clips
  $$('[data-clip]').forEach((f) => {
    const c = D.wall.find((x) => x.id === f.dataset.clip), b = $('.stage', f), v = $('video', f), line = $('.line', f);
    b.addEventListener('click', player(f, v, c, (t) => showLine(line, c, t), { at: $('.at', f) }).sound);
  });

  // The words and, under each line, what the script makes the two do. Every row is a place in the clip.
  function panel(box, c, jump) {
    const ol = $('.script', box), rows = [], acts = c.acts.map((a) => ({ a, k: Math.max(0, lineAt(c, a[0] + .1)) }));
    c.lines.forEach((l, k) => {
      const li = el('li'), say = el('button', 'say'), who = l[2] ? 'b' : 'a'; say.type = 'button';
      const q = el('span'); q.append(el('b', who, c.names[l[2]] + ': '), l[3]); say.append(el('time', '', mmss(l[0])), q); li.append(say); rows.push({ e: say, t0: l[0], t1: l[1], li });
      say.addEventListener('click', () => jump(l[0]));
      acts.filter((x) => x.k === k).forEach(({ a }) => {
        const d = el('button', 'do ' + (a[2] ? 'b' : 'a')); d.type = 'button'; const w = el('span'); w.append(el('b', '', c.names[a[2]]), ' ' + a[3]); d.append(el('time', '', mmss(a[0])), w); li.append(d); rows.push({ e: d, t0: a[0], t1: a[1], li });
        d.addEventListener('click', () => jump(a[0]));
      });
      ol.append(li);
    });
    let last = null, inside = false; ol.addEventListener('pointerenter', () => { inside = true; }); ol.addEventListener('pointerleave', () => { inside = false; });
    return (t, moving) => {
      let cur = null; rows.forEach((x) => { const n = t >= x.t0 - .03 && t < x.t1; if (x.n !== n) { x.n = n; x.e.classList.toggle('now', n); } if (t >= x.t0 - .03) cur = x.e.classList.contains('say') ? x : cur; });
      if (cur !== last) { last = cur; if (moving && !inside && ol.scrollHeight > ol.clientHeight + 4) ol.scrollTo({ top: cur ? cur.li.offsetTop - 12 : 0, behavior: still ? 'auto' : 'smooth' }); }
    };
  }

  // Several versions of one scene: one video holds them side by side, each is drawn into its own canvas, so they cannot drift.
  $$('[data-group]').forEach((box) => {
    const c = D.groups[box.dataset.group]; if (!c) return;
    const tiles = $('.tiles', box), line = $('.line', box), v = el('video'), poster = new Image(); let drawn = false;
    tiles.style.setProperty('--n', box.dataset.cols || c.tiles.length); tiles.classList.toggle('many', c.tiles.length > 2); tiles.setAttribute('aria-label', 'Sound for this scene');
    const cv = c.tiles.map((t) => { const s = el('span'), k = el('canvas'); if (t[0]) { const n = el('span', 'name', t[0]); if (t[1]) n.append(el('i', '', ' ' + t[1])); s.append(n); } k.width = c.w; k.height = c.h; s.append(k); tiles.append(s); return k; });
    const draw = (im) => cv.forEach((k, i) => k.getContext('2d').drawImage(im, i * c.w, 0, c.w, c.h, 0, 0, c.w, c.h));
    poster.onload = () => { if (!drawn) draw(poster); }; poster.src = `media/${c.id}.webp`; box.classList.add('clip');
    if (c.pending) { tiles.disabled = true; return; }
    let p = null, rows = null; if (c.acts) rows = panel(box, c, (t) => p.jump(t));
    p = player(box, v, c, (t) => {
      if (v.readyState >= 2 && (p && p.started || !v.paused)) { draw(v); drawn = true; }
      if (line) showLine(line, c, t);
      if (rows) rows(t, !v.paused);
    }, { at: $('.at', box), lanes: c.acts && [0, 1].map((w) => c.acts.filter((a) => a[2] === w).map((a) => [a[0], a[1], w, a[4]])).filter((l) => l.length) });
    if (c.silent) tiles.disabled = true; else tiles.addEventListener('click', p.sound);
  });

  // The long take
  (() => {
    const c = D.long, v = $('#long-video'), now = $('#long-line'), box = $('#long .long'), tick = (t) => showLine(now, c, t);
    if (c.pending) { tick(0); return; }
    const p = player(box, v, c, tick, { auto: false, at: $('#long-bar'), lanes: c.lanes.map((L) => L.map((e) => [e[0], e[1], e[2], e[3] || ''])) });
    v.addEventListener('click', p.toggle);
    c.jumps.forEach(([t, s]) => { const b = el('button', 'button is-normal is-rounded'); b.type = 'button'; b.append(el('small', '', mmss(t)), s); b.addEventListener('click', () => p.jump(t)); $('#jump').append(b); });
  })();

  // Pages side by side: arrows, dots or a swipe. On a phone a page of several clips becomes one clip per page.
  $$('.pager').forEach((g) => {
    const track = $('.pages', g), nav = el('div', 'dots'), small = matchMedia('(max-width: 600px)'), split = g.classList.contains('split');
    const arrow = (d, s, label) => { const b = el('button', 'arrow ' + (d < 0 ? 'prev' : 'next'), s); b.type = 'button'; b.setAttribute('aria-label', label); b.addEventListener('click', () => go((cur + d + stops.length) % stops.length)); return b; };
    let stops = [], cur = -1; const L = arrow(-1, '❮', 'Previous'), R = arrow(1, '❯', 'Next');
    const x = (e) => e.getBoundingClientRect().left - track.getBoundingClientRect().left + track.scrollLeft;
    const go = (i) => track.scrollTo({ left: x(stops[i]), behavior: still || Math.abs(i - cur) > 2 ? 'auto' : 'smooth' });
    const fit = () => { track.style.height = small.matches && stops[cur] ? stops[cur].offsetHeight + 2 + 'px' : ''; };   // on a phone the pages differ much in height
    const mark = () => { let k = 0, best = 1e9; stops.forEach((e, i) => { const d = Math.abs(x(e) - track.scrollLeft); if (d < best - 1) { best = d; k = i; } }); if (k === cur) return; cur = k; fit(); [...nav.children].forEach((b, i) => { b.classList.toggle('on', i === k); b.setAttribute('aria-current', i === k); }); if (nav.dataset.n) nav.dataset.at = `${k + 1} / ${stops.length}`; };
    const build = () => {
      stops = split && small.matches ? $$('.pages .clip', g) : $$('.page', g); cur = -1; nav.replaceChildren(); g.classList.toggle('one', stops.length < 2); delete nav.dataset.at; delete nav.dataset.n;
      if (stops.length > 10) nav.dataset.n = 1; else stops.forEach((e, i) => { const b = el('button'); b.type = 'button'; b.setAttribute('aria-label', e.dataset.name || `Page ${i + 1}`); if (e.dataset.name && !small.matches) { b.className = 'named'; b.textContent = e.dataset.name; } b.addEventListener('click', () => go(i)); nav.append(b); });
      mark(); fit();
    };
    g.append(L, nav, R); track.addEventListener('scroll', mark, { passive: true }); small.addEventListener('change', build); build(); const ro = new ResizeObserver(fit); $$('.page, .page .clip', g).forEach((e) => ro.observe(e));
    g.addEventListener('keydown', (e) => { if (e.target.matches('.arrow, .dots button')) { if (e.key === 'ArrowLeft') L.click(); if (e.key === 'ArrowRight') R.click(); } });
  });
  const film = $('#film-video'); film.addEventListener('play', () => { if (loud) setSound(loud, false); $('#long-video').pause(); });
})();
