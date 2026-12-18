// Wires the UI, the playback engine, the highway and the timeline together.
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const { Engine } = window.PocketAudio;
  const { Highway } = window.PocketHighway;
  const { Timeline } = window.PocketTimeline;
  const Chart = window.PocketChart;

  // ---------- persistence ----------
  const KEY = 'pocket.settings.v1', OFFKEY = 'pocket.offsets.v1';
  const load = (k, d) => { try { return Object.assign(d, JSON.parse(localStorage.getItem(k) || '{}')); } catch (e) { return d; } };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage off */ } };
  const S = load(KEY, {
    speed: 100, trainer: false, trainStep: 5, trainMax: 100,
    metro: true, metroVol: 0.6, metroSub: 1, countIn: 1, countEach: false,
    drums: true, drumVol: 0.7, backing: true, backingVol: 0.6, sound: 'rock', drumKit: 'auto', songVol: 0.9, noteSpeed: 2.2, beats: true, mirror: false,
    tapLat: 30, ytShow: true, avLat: 0,
  });
  const offsets = load(OFFKEY, {});
  // Per-chart song source: { mode: 'file' | 'youtube' | 'external', yt, len, first }
  const SRCKEY = 'pocket.sources.v1';
  const sources = load(SRCKEY, {});
  const X = window.PocketExternal;
  const Store = window.PocketStore;
  const { makeWarp, warpOk, fitBeats, tempoFromTaps } = window.PocketAudio;
  const SONG_MAX = 50 * 1024 * 1024;   // songs bigger than this aren't kept across a refresh
  const KITKEY = 'pocket.kit.v1';
  const Kit = window.PocketKit;
  const K = load(KITKEY, Kit.defaultKit());
  const saveKit = () => save(KITKEY, K);
  const persist = () => save(KEY, S);

  // ---------- core objects ----------
  const engine = new Engine();
  engine.opts.avLatency = S.avLat / 1000;
  const hw = new Highway($('hw'));
  const tl = new Timeline($('tl'), {
    onSeek: (t) => { seekTo(t); },
    onLoop: (a, b) => { setLoop(a, b, true); },
  });

  const st = { chart: null, loop: false, loopA: 0, loopB: 3, file: null, songName: null, mode: 'file', armed: null };
  const yt = new X.YouTubeSource($('ytMount'));
  const isExt = () => st.mode === 'external';
  const isYt = () => st.mode === 'youtube';

  // ---------- toast ----------
  let toastT = 0;
  function toast(msg, err) {
    const el = $('toast'); el.textContent = msg; el.className = 'toast show' + (err ? ' err' : '');
    clearTimeout(toastT); toastT = setTimeout(() => { el.className = 'toast'; }, err ? 6000 : 3000);
  }

  // ---------- chart loading ----------
  function setChart(chart, parts, selected) {
    const wasPlaying = engine.playing;
    engine.pause();
    leadIn(chart);
    st.chart = chart; engine.chart = chart;
    engine.pausedAt = 0;
    $('title').textContent = chart.title;
    applyKitNow();
    // Drum part selector
    const sel = $('source');
    sel.innerHTML = '';
    (parts || []).forEach(s => { const o = document.createElement('option'); o.value = s.value; o.textContent = s.label; sel.appendChild(o); });
    if (parts && parts.length) sel.value = String(selected);
    $('sourceWrap').hidden = !parts || parts.length < 2;
    // Sections
    const box = $('sections'); box.innerHTML = '';
    chart.sections.forEach((s, i) => {
      const b = document.createElement('button');
      b.className = 'chip'; b.type = 'button'; b.textContent = s.name; b.dataset.i = i;
      b.addEventListener('click', () => setLoop(s.bar, s.endBar, true, true));
      box.appendChild(b);
    });
    $('loopA').max = $('loopB').max = chart.bars.length;
    // Where you left this chart last time: loop range, song source, playhead.
    const nb = chart.bars.length;
    try {
      const rec = sources[chart.title] || {};
      const la = clamp(+rec.loopA || 0, 0, nb - 1), lb = clamp(rec.loopB != null ? +rec.loopB || 0 : Math.min(3, nb - 1), la, nb - 1);
      setLoop(la, lb, false, false, true);
      applySource();
      if (rec.pos < 0) engine.pausedAt = rec.pos;   // in the song's intro, before bar 1
      else if (rec.pos > 0 && rec.pos < chart.duration - 0.05) engine.pausedAt = chart.barAt(rec.pos).t;
      if (rec.loop && !isExt()) setLoop(la, lb, true, false, true);
    } catch (e) {
      // Saved setup for this chart is unusable: start this chart fresh rather than stop.
      console.error('Pocket: could not restore the saved setup for this chart', e);
      delete sources[chart.title]; saveSrc();
      engine.pausedAt = 0;
      setLoop(0, Math.min(3, nb - 1), false, false, true);
      try { applySource(); } catch (e2) { console.error(e2); }
      warnOnce('restore', "Couldn't restore your saved setup for this chart, so it starts fresh.");
    }
    updateBpm();
    backingUI();
    songForChart(chart.title).catch((e) => console.error('Pocket: song restore failed', e));
    if (wasPlaying) togglePlay();
  }

  // Empty bars before the first drum note (common in MIDI exports) are cut so bar 1 is the first drum bar,
  // which is where a recording's drums line up. Per chart; saved loops, positions and sync points made
  // with a different cut are moved to match.
  function leadIn(chart) {
    const had = !!sources[chart.title];
    const rec = sources[chart.title] || (sources[chart.title] = {});
    if (!rec.keepLeadIn) Chart.trimLeadIn(chart);
    else chart.trimmed = { bars: 0, sec: 0 };
    const sec = chart.trimmed.sec, nb = chart.trimmed.bars;
    const d = sec - (rec.trimSec || 0), db = nb - (rec.trimBars || 0);
    if (had && (Math.abs(d) > 1e-6 || db)) {
      let moved = false;
      if (rec.points) for (const m of Object.keys(rec.points)) { if (rec.points[m].length) moved = true; rec.points[m] = rec.points[m].map(p => ({ c: p.c - d, s: p.s })); }
      // Not clamped to bar 1: a loop over the cut bars keeps its place, so turning the skip off again
      // brings it back. setChart clamps it for display.
      if (rec.loopA != null) { rec.loopA = (+rec.loopA || 0) - db; rec.loopB = (+rec.loopB || 0) - db; moved = moved || !!rec.loop; }
      // A position inside the cut bars shows as bar 1; remember where it was for when they come back.
      const cut = rec.posCut; delete rec.posCut;
      if (rec.pos) { const p = rec.pos - d; if (p < 0 && rec.pos > 0) rec.posCut = p; rec.pos = Math.max(0, p); }
      else if (cut != null && d < 0) rec.pos = Math.max(0, cut - d);
      if (moved) setTimeout(warnOnce, 1500, 'trim:' + chart.title, db > 0
        ? `Skipped ${db} empty bar${db > 1 ? 's' : ''} at the start. Your loop, position and sync points moved with them.`
        : `Kept the empty bars at the start. Your loop, position and sync points moved with them.`);
    }
    rec.trimSec = sec; rec.trimBars = nb;
    saveSrc();
    const lead = rec.keepLeadIn ? Chart.leadInBars(chart) : nb;
    $('trimLead').checked = !rec.keepLeadIn;
    $('trimLeadText').textContent = lead ? `Skip empty bars at the start (${lead} bar${lead > 1 ? 's' : ''} ${rec.keepLeadIn ? 'kept' : 'trimmed'})` : 'Skip empty bars at the start (none in this chart)';
  }

  // Remember where the playhead is, so a refresh comes back to the same bar.
  function savePos() {
    if (!st.chart) return;
    srcCur().pos = Math.max(engine.minT(), engine.playing ? engine.now() : engine.pausedAt);
    saveSrc();
  }

  // Bring back the chart that was open before the page was refreshed, or keep the demo.
  async function restoreLast() {
    try {
      const rec = await Store.get('chart');
      if (rec && rec.name && rec.bytes) {
        st.file = { name: rec.name, bytes: new Uint8Array(rec.bytes) };
        await parseChart(rec.selected == null ? null : rec.selected, true);
      }
    } catch (e) {
      console.error('Pocket: could not reopen the last chart', e);
      Store.del('chart');
      warnOnce('reopen', "Couldn't reopen your last chart, so the demo is loaded. Open the chart again.");
    }
  }
  function loadDemo() {
    st.file = null;
    Store.del('chart');
    setChart(Chart.makeDemo(), [], null);
    toast('Demo groove loaded');
  }

  async function openChartFile(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    st.file = { name: file.name, bytes };
    parseChart(null);
  }

  async function parseChart(selected, restoring) {
    const { name, bytes } = st.file;
    const base = name.replace(/\.[^.]+$/, '');
    const isMidi = /\.(mid|midi)$/i.test(name) || (bytes[0] === 0x4d && bytes[1] === 0x54 && bytes[2] === 0x68 && bytes[3] === 0x64);
    try {
      let r;
      if (isMidi) r = Chart.fromMidiBytes(bytes, base, selected);
      else { await alphaTabReady(); r = Chart.fromScoreBytes(bytes, base, selected); }
      if (!r.chart.notes.length) throw new Error('No drum notes found in that part.');
      setChart(r.chart, r.sources, r.selected);
      toast(restoring ? `Reopened ${r.chart.title}` : `Loaded ${r.chart.title}`);
      // Keep the file so a refresh reopens it.
      Store.put('chart', { name, bytes, selected: r.selected }).then((ok) => { if (!ok && !restoring) warnOnce('chart', "This browser won't keep the chart after a refresh (storage is off or full)."); });
    } catch (e) {
      console.error(e);
      toast(`Couldn't ${restoring ? 'reopen' : 'open'} ${name}: ${e.message || e}`, true);
    }
  }

  function alphaTabReady() {
    if (window.alphaTab) return Promise.resolve();
    return new Promise((res, rej) => {
      const t0 = Date.now();
      const iv = setInterval(() => {
        if (window.alphaTab) { clearInterval(iv); res(); }
        else if (Date.now() - t0 > 15000) { clearInterval(iv); rej(new Error('The Guitar Pro reader did not load.')); }
      }, 100);
    });
  }

  // restoring: the file came back from storage after a refresh, so don't switch modes or store it again.
  function openSongFile(file, restoring) {
    if (!restoring && st.mode !== 'file') setSourceMode('file');
    if (st.songUrl) URL.revokeObjectURL(st.songUrl);
    const url = st.songUrl = URL.createObjectURL(file);
    engine.setSong(url);
    st.songName = file.name;
    $('songName').textContent = file.name; setTimeout(renderSync, 0);
    updateNudge();
    engine.song.addEventListener('error', () => toast(`Your browser can't play ${file.name}. Try MP3 or WAV.`, true));
    st.songOwner = st.chart ? st.chart.title : null;
    st.songAt = restoring ? -1e9 : performance.now();
    st.songFile = file;
    if (!restoring) { storeSong(file); toast('Song loaded. Adjust the sync offset until the notes line up.'); }
  }
  function removeSong(forget) {
    if (forget && st.songOwner) Store.del('song:' + st.songOwner);
    engine.setSong(null);
    if (st.songUrl) { URL.revokeObjectURL(st.songUrl); st.songUrl = null; }
    st.songOwner = st.songFile = st.songName = null;
    $('songName').textContent = 'No song audio loaded'; setTimeout(renderSync, 0);
    updateNudge();
  }
  // Each chart keeps its own song across refreshes.
  function storeSong(file) {
    const owner = st.songOwner; if (!owner) return;
    if (file.size > SONG_MAX) { warnOnce('songsize', `${file.name} is over 50 MB, so it won't be kept after a refresh. Add it again next time.`); return; }
    Store.put('song:' + owner, { name: file.name, type: file.type, blob: file }).then((ok) => {
      if (!ok) warnOnce('song', "This browser won't keep the song after a refresh (storage is off or full).");
    });
  }
  async function songForChart(title) {
    if (st.songOwner === title) return;
    // A song dropped together with the chart arrives first: it belongs to the new chart.
    if (st.songFile && performance.now() - st.songAt < 5000) { Store.del('song:' + st.songOwner); st.songOwner = title; storeSong(st.songFile); return; }
    const rec = await Store.get('song:' + title);
    if (!st.chart || st.chart.title !== title || st.songOwner === title) return;
    if (rec && rec.blob) openSongFile(new File([rec.blob], rec.name || 'song', { type: rec.type || rec.blob.type || '' }), true);
    else if (engine.song) removeSong(false);
  }
  const warned = {};
  function warnOnce(key, msg) { if (warned[key]) return; warned[key] = true; toast(msg, true); }

  function routeFile(file) {
    if (!file) return;
    const chartExt = /\.(mid|midi|gp|gp3|gp4|gp5|gpx|gp7|musicxml|xml|mxl|cap)$/i.test(file.name);
    if (!chartExt && (/^audio\//.test(file.type) || /\.(mp3|wav|ogg|m4a|flac|aac|opus)$/i.test(file.name))) openSongFile(file);
    else openChartFile(file);
  }

  // ---------- kit ----------
  function applyKitNow() {
    const c = st.chart;
    hw.setLanes(K.pieces);
    if (!c) return;
    Chart.applyKit(c, K);
    tl.setChart(c);
    const parts = [c.format, `${c.bars.length} bars`].concat(c.trimmed && c.trimmed.bars ? [`${c.trimmed.bars} empty bar${c.trimmed.bars > 1 ? 's' : ''} skipped`] : []).concat([ `${c.notes.length} notes`, `${Math.round(c.startBpm)} BPM`, fmtTime(c.duration)]);
    $('meta').textContent = parts.join(' · ');
    const sum = [];
    const many = (n, one, more) => `${n} ${n === 1 ? one : more}`;
    if (c.moved) sum.push(`${many(c.moved, 'note', 'notes')} moved onto pieces you have`);
    if (c.optional) sum.push(`${many(c.optional, 'fast kick', 'fast kicks')} shown as optional (dashed)`);
    if (c.unmapped) sum.push(`${many(c.unmapped, 'note', 'notes')} turned off or not in the drum map`);
    $('kitSummary').textContent = sum.length ? sum.join('. ') + '.' : 'Every note in this chart fits your kit as written.';
    renderMap();
  }

  function renderMap() {
    const c = st.chart, box = $('mapTable');
    box.innerHTML = '';
    if (!c) return;
    const counts = new Map();
    for (const n of c.raw) counts.set(n.key, (counts.get(n.key) || 0) + 1);
    const keys = Array.from(counts.keys()).sort((a, b) => a - b);
    const laneName = (id) => id === 'kick' ? 'Kick' : (Kit.LANES.find(l => l.id === id) || {}).name || id;
    const targets = ['kick'].concat(Kit.LANES.filter(l => l.id === 'snare' || K.pieces.includes(l.id)).map(l => l.id));
    for (const key of keys) {
      const label = document.createElement('div');
      label.textContent = Kit.GM_NAMES[key] || `Note ${key}`;
      const small = document.createElement('small');
      small.textContent = `MIDI ${key} · ${counts.get(key)} hits`;
      label.appendChild(small);
      const sel = document.createElement('select');
      sel.setAttribute('aria-label', `Kit piece for ${label.firstChild.textContent}`);
      const auto = Kit.resolve(key, Object.assign({}, K, { map: {} }));
      const opts = [['', `Auto: ${auto ? laneName(auto.lane) : 'Off'}`]].concat(targets.map(id => [id, laneName(id)]), [['off', 'Off']]);
      for (const [v, t] of opts) { const o = document.createElement('option'); o.value = v; o.textContent = t; sel.appendChild(o); }
      sel.value = K.map[key] != null && (K.map[key] === 'off' || targets.includes(K.map[key])) ? K.map[key] : '';
      sel.addEventListener('change', () => {
        if (sel.value) K.map[key] = sel.value; else delete K.map[key];
        saveKit(); applyKitNow();
      });
      box.appendChild(label); box.appendChild(sel);
    }
  }

  function bindKit() {
    const pre = $('kitPreset');
    for (const [id, p] of Object.entries(Kit.PRESETS)) { const o = document.createElement('option'); o.value = id; o.textContent = p.name; pre.appendChild(o); }
    const co = document.createElement('option'); co.value = 'custom'; co.textContent = 'Custom'; pre.appendChild(co);
    const box = $('pieces');
    const boxes = {};
    for (const l of Kit.LANES) {
      const lab = document.createElement('label'); lab.className = 'check';
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.value = l.id;
      if (l.id === 'snare') { cb.disabled = true; }
      const dot = document.createElement('span'); dot.className = 'dot'; dot.style.background = l.color;
      lab.append(cb, dot, document.createTextNode(l.name));
      box.appendChild(lab); boxes[l.id] = cb;
      cb.addEventListener('change', () => {
        K.pieces = Kit.LANES.map(x => x.id).filter(id => id === 'snare' || boxes[id].checked);
        const match = Object.entries(Kit.PRESETS).find(([, p]) => sameSet(p.pieces, K.pieces));
        K.preset = match ? match[0] : 'custom';
        syncKitUI(); saveKit(); applyKitNow();
      });
    }
    function syncKitUI() {
      for (const l of Kit.LANES) boxes[l.id].checked = l.id === 'snare' || K.pieces.includes(l.id);
      pre.value = K.preset in Kit.PRESETS ? K.preset : 'custom';
      $('doublePedal').checked = K.doublePedal;
      $('kickGap').value = K.kickGapMs;
      $('gapRow').style.display = K.doublePedal ? 'none' : '';
    }
    pre.addEventListener('change', () => {
      const p = Kit.PRESETS[pre.value];
      if (p) { K.preset = pre.value; K.pieces = p.pieces.slice(); }
      syncKitUI(); saveKit(); applyKitNow();
    });
    $('doublePedal').addEventListener('change', (e) => { K.doublePedal = e.target.checked; syncKitUI(); saveKit(); applyKitNow(); });
    $('kickGap').addEventListener('change', (e) => { K.kickGapMs = numOr(e.target.value, 110, 0, 1000); syncKitUI(); saveKit(); applyKitNow(); });
    $('mapReset').addEventListener('click', () => { K.map = {}; saveKit(); applyKitNow(); });
    syncKitUI();
  }
  const sameSet = (a, b) => a.length === b.length && a.every(x => b.includes(x));

  // ---------- loop ----------
  // quiet: don't store the change (used while restoring a chart).
  function setLoop(a, b, enable, fromSection, quiet) {
    const c = st.chart; if (!c) return;
    a = clamp(a | 0, 0, c.bars.length - 1); b = clamp(b | 0, a, c.bars.length - 1);
    st.loopA = a; st.loopB = b;
    if (isExt()) {
      // No looping with an external player; a section tap just picks where the next start begins.
      if (fromSection && !engine.playing) { engine.pausedAt = c.bars[a].t; toast(`Next start: bar ${a + 1}. Press Arm when ready.`); }
      enable = false;
    }
    if (enable != null && enable !== false) st.loop = true;
    else if (enable === false) st.loop = false;
    $('loop').checked = st.loop;
    $('loopA').value = a + 1; $('loopB').value = b + 1;
    engine.opts.loop = st.loop;
    engine.opts.loopStart = c.bars[a].t;
    engine.opts.loopEnd = c.bars[b].end;
    document.querySelectorAll('.chip').forEach(ch => {
      const s = c.sections[+ch.dataset.i];
      ch.classList.toggle('on', st.loop && s.bar === a && s.endBar === b);
    });
    if (st.loop && (enable === true)) {
      const t = engine.now();
      if (t < engine.opts.loopStart || t >= engine.opts.loopEnd || fromSection) engine.seek(engine.opts.loopStart);
    }
    if (!quiet) { const r = srcCur(); r.loop = st.loop; r.loopA = a; r.loopB = b; saveSrc(); }
  }

  // ---------- transport ----------
  function togglePlay() {
    if (!st.chart) return;
    if (engine.playing) { engine.pause(); savePos(); if (st.guide) endGuide(); }
    else if (isExt()) { if (st.armed) cancelArm(); else arm(); }
    else {
      leadSync();
      let from = Math.max(engine.minT(), engine.pausedAt);
      if (from >= st.chart.duration - 0.05) from = engine.minT();
      if (st.loop && (from < engine.opts.loopStart || from >= engine.opts.loopEnd)) from = engine.opts.loopStart;
      engine.play(from);
      // Start the video inside this click or key press, so the browser lets it play with sound.
      if (isYt()) yt.start(engine.songWarp().toSong(engine.anchors[0].chart), engine.rate);
    }
    syncPlayBtn();
  }
  // Seeking while an external player runs would lose the sync, so it waits until you pause.
  function seekTo(t) {
    leadSync();
    if (isExt() && engine.playing) { toast('The chart is following your external player. Pause first, then arm again to start somewhere else.'); return; }
    // Jumping outside the loop means you want to be somewhere else: turn the loop off rather than play past its end.
    if (st.loop && (t < engine.opts.loopStart - 1e-6 || t >= engine.opts.loopEnd - 1e-6)) { setLoop(st.loopA, st.loopB, false); toast('Loop off'); }
    engine.seek(t);
    savePos();
  }
  function syncPlayBtn() {
    const b = $('play');
    b.textContent = engine.playing ? '❚❚' : st.armed ? '✕' : '▶';
    b.classList.toggle('on', engine.playing);
    b.setAttribute('aria-label', engine.playing ? 'Pause' : st.armed ? 'Cancel arm' : isExt() ? 'Arm' : 'Play');
    keepAwake(engine.playing);
    latInfo();
  }

  // ---------- phone helpers ----------
  // Keep the screen on while playing, so a phone on a music stand doesn't sleep mid-groove.
  let wakeLock = null, wantAwake = false;
  async function keepAwake(on) {
    wantAwake = on;
    if (!('wakeLock' in navigator)) return;
    try {
      if (on && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }
      else if (!on && wakeLock) { const w = wakeLock; wakeLock = null; await w.release(); }
    } catch (e) { wakeLock = null; }
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && wantAwake) keepAwake(true); });
  // iPhone: play through the silent switch, like a music app does.
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {}
  // Phone file pickers grey out .mid and Guitar Pro files they don't recognise, so let any file be picked there.
  if (window.matchMedia && matchMedia('(pointer: coarse)').matches) $('chartFile').removeAttribute('accept');

  // Full screen button. Shown on touch screens unless Pocket is already running as an installed app.
  // iPhone Safari has no full screen for pages, so there the button explains Add to Home Screen instead.
  (function () {
    const btn = $('fsBtn'), de = document.documentElement;
    const standalone = (window.matchMedia && matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches) || navigator.standalone === true;
    const canFS = !!(de.requestFullscreen || de.webkitRequestFullscreen) && (document.fullscreenEnabled || document.webkitFullscreenEnabled);
    const touch = window.matchMedia && matchMedia('(pointer: coarse)').matches;
    if (standalone || (!touch && !canFS)) return;
    btn.hidden = false;
    const isFS = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
    const sync = () => {
      const on = isFS();
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-label', on ? 'Exit full screen' : 'Full screen');
      btn.title = btn.getAttribute('aria-label');
    };
    btn.addEventListener('click', async () => {
      if (!canFS) { toast('On iPhone, tap Share, then Add to Home Screen. Pocket then opens full screen.'); return; }
      try {
        if (isFS()) await (document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen());
        else await (de.requestFullscreen ? de.requestFullscreen({ navigationUI: 'hide' }) : de.webkitRequestFullscreen());
      } catch (e) { toast("Your browser didn't allow full screen here.", true); }
    });
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('webkitfullscreenchange', sync);
    sync();
  })();
  function stepBar(d) {
    const c = st.chart; if (!c) return;
    const now = engine.now();
    if (now < -0.01 && d > 0 && !st.loop) { seekTo(0); return; }   // from the song's intro, next bar is bar 1
    const cur = c.barAt(Math.max(0, now + 0.01));
    // While looping, bar steps stay inside the loop.
    const lo = st.loop ? st.loopA : 0, hi = st.loop ? st.loopB : c.bars.length - 1;
    const target = c.bars[clamp(cur.i + d, lo, hi)];
    seekTo(target.t);
  }
  // With a song attached, the start is the song's 0:00 (before bar 1 if it has an intro).
  function toStart() { leadSync(); seekTo(st.loop ? engine.opts.loopStart : engine.minT()); }
  // Tell the engine whether a song is attached, so it may sit in the song's intro before bar 1.
  function leadSync() { engine.songLead = isYt() ? !!yt.ready : st.mode === 'file' && !!engine.song; }

  // ---------- external player: arm, then tap on the first hit ----------
  const firstNoteT = () => (st.chart && st.chart.notes.length ? st.chart.notes[0].t : 0);
  function firstSongT() { const v = X.parseTime($('extFirst').value); return v == null ? firstNoteT() : v; }
  // Where chart time t falls in the song, through the sync map.
  const songTimeOf = (t) => engine.songWarp().toSong(t);

  function arm() {
    const c = st.chart; if (!c || engine.playing) return;
    const ctx = engine.ensure();
    if (ctx.state === 'suspended') ctx.resume();
    const first = firstNoteT();
    let target = first, big, small;
    const p = engine.pausedAt;
    if (p > first + 0.5 && p < c.duration - 0.5) {
      const bar = c.barAt(p);
      target = Math.max(bar.t, first);
      big = `Play the song from about ${X.fmtTime(Math.max(0, songTimeOf(target) - 4))}, then tap on beat 1 of bar ${bar.i + 1}`;
      small = `Bar ${bar.i + 1} is at ${X.fmtTime(songTimeOf(target), true)} in the song.`;
    } else {
      big = 'Start the song, then tap on the first hit';
      small = `It comes at about ${X.fmtTime(songTimeOf(first), true)} in the song.`;
    }
    st.armed = { target };
    $('armBig').textContent = big;
    $('armSmall').textContent = `${small} Tap Space, Enter, or anywhere on this screen. ✕ (top right) or Esc cancels.`;
    $('armMsg').classList.add('show');
    $('arm').textContent = 'Cancel arm';
    syncPlayBtn();
  }
  function cancelArm() {
    if (!st.armed) return;
    st.armed = null;
    $('armMsg').classList.remove('show');
    $('arm').textContent = 'Arm: start on my tap';
    syncPlayBtn();
  }
  function tap(e) {
    const a = st.armed; if (!a) return;
    const ctx = engine.ensure();
    // The event fired a little before this code ran: measure from the event itself.
    const lag = e && e.timeStamp ? clamp(performance.now() - e.timeStamp, 0, 200) : 0;
    const tapCtx = ctx.currentTime - lag / 1000;
    // You tap a touch after you hear the hit, and our own sound reaches you outLatency after scheduling.
    const heard = tapCtx - S.tapLat / 1000 - engine.outLatency();
    cancelArm();
    // The song is at the tapped hit's place (by the sync map, before the fine offset). From here the
    // song clock runs in real time and the chart follows it through the map, so tempo stretches apply too.
    const w = engine.songWarp();
    st.extClock = { ctx: heard, song: w.base(a.target) };
    engine.startAt(heard, w.toChart(st.extClock.song));
    syncPlayBtn();
    if (st.guide === 1) guidePoint(null, a.target, st.extClock.song);
  }

  // ---------- speed ----------
  // dir: -1 or 1 when stepping with buttons or keys (YouTube then moves to its next allowed speed).
  function setSpeed(pct, quiet, dir) {
    if (isExt()) {
      showSpeed(100); engine.setRate(1);
      if (!quiet) toast("Speed stays at 100% with an external player.");
      return;
    }
    pct = clamp(Math.round(pct), 25, 150);
    if (isYt()) pct = clamp(Math.round((dir ? yt.stepRate(S.speed / 100, dir) : yt.snapRate(pct / 100)) * 100), 25, 150);
    S.speed = pct; persist();
    showSpeed(pct);
    engine.setRate(pct / 100);
    if (!quiet) toast(`Speed ${pct}%`);
  }
  function showSpeed(pct) {
    $('speed').value = pct; $('speedPct').textContent = pct;
    updateBpm();
  }
  const curPct = () => (isExt() ? 100 : S.speed);
  function updateBpm() {
    const c = st.chart; if (!c) return;
    const bpm = c.bpmAt(Math.max(0, engine.now()));
    $('bpmRead').textContent = `${Math.round(bpm * curPct() / 100)} BPM (song ${Math.round(bpm)})`;
  }
  engine.onLoop = () => {
    if (!S.trainer || isExt()) return null;
    if (S.speed >= S.trainMax) return null; // already at (or above) the target speed: never slow down
    let next = Math.min(S.trainMax, S.speed + S.trainStep);
    if (isYt()) { next = Math.round(yt.stepRate(S.speed / 100, 1) * 100); if (next > S.trainMax) return null; }
    if (next === S.speed) return null;
    S.speed = next; persist();
    setTimeout(() => { $('speed').value = next; $('speedPct').textContent = next; updateBpm(); toast(`Next pass at ${next}%`); }, 150);
    return next / 100;
  };

  // ---------- song offset ----------
  // Offsets are kept per chart and per source: a file, a YouTube upload and a Spotify track rarely line up the same.
  const offKey = () => (st.mode === 'file' ? st.chart.title : `${st.chart.title}|${st.mode}`);
  function setOffset(ms, store = true) {
    ms = Math.round(clamp(+ms || 0, -10000, 10000));
    $('songOffset').value = ms;
    engine.opts.songOffset = ms / 1000;
    engine._seekHold = 0;
    if (store && st.chart) { offsets[offKey()] = ms; save(OFFKEY, offsets); }
    // The chart follows the song (YouTube, external player) through the map, so it moves to match.
    rebuildWarp();
    updateNudge();
  }

  // ---------- sync map: sync points pin chart bars to song times ----------
  // Points are kept per chart and per source, as { c: chart seconds, s: song seconds before the fine offset }.
  function pointsFor() { const r = srcCur(); return (r.points && r.points[st.mode]) || []; }
  function setPoints(list) {
    const r = srcCur();
    r.points = Object.assign({}, r.points, { [st.mode]: list });
    saveSrc(); rebuildWarp();
  }
  function rebuildWarp() {
    if (!st.chart) return;
    let pts = pointsFor();
    // External player: "first chart note at song time" is a ready-made sync point.
    if (isExt() && !pts.length) { const F = X.parseTime($('extFirst').value); if (F != null) pts = [{ c: firstNoteT(), s: F }]; }
    engine.warp = makeWarp(pts, engine.opts.songOffset);
    // A file song is driven by the chart, so after a change the chart jumps to where the song is, not the song.
    if (st.mode === 'file' && engine.playing && engine.song && !engine.song.paused) {
      engine.follow(engine.warp.toChart(engine.song.currentTime), engine.rate, 0.001);
    }
    renderPoints();
  }
  // The song time you heard when you pressed a key: corrects for the key event's age and your tap latency.
  function songAtTap(e) {
    const back = (e && e.timeStamp ? clamp(performance.now() - e.timeStamp, 0, 200) / 1000 : 0) + S.tapLat / 1000;
    if (!engine.playing) return null;
    // A song or video you hear reaches you the audio delay after its own clock (Bluetooth adds a lot).
    if (isYt()) { const v = yt.videoTime(); return v == null ? null : v - (back + engine.outLatency()) * yt.player.getPlaybackRate(); }
    if (isExt()) {
      if (!st.extClock) return null;
      return st.extClock.song + (engine.ctx.currentTime - back - engine.outLatency() - st.extClock.ctx);
    }
    const a = engine.song;
    return a && !a.paused ? a.currentTime - (back + engine.outLatency()) * a.playbackRate : null;
  }
  function nearestDownbeat(t) {
    let best = st.chart.bars[0];
    for (const b of st.chart.bars) if (Math.abs(b.t - t) < Math.abs(best.t - t)) best = b;
    return best.t;
  }
  // Add a point. c: chart time it belongs to (default: the bar downbeat nearest to where the map puts the tap).
  function addPoint(e, c, sAbs) {
    if (!st.chart) return false;
    const s = sAbs != null ? sAbs : songAtTap(e);
    if (s == null) { toast(isExt() ? 'Arm and start first, then press P on a bar\'s first beat.' : 'Play the song first, then press P on a bar\'s first beat.', true); return false; }
    const w = engine.songWarp();
    if (c == null) c = nearestDownbeat(w.toChart(s));
    const list = pointsFor().filter(p => Math.abs(p.c - c) > 1e-3).concat([{ c, s: s - engine.opts.songOffset }]).sort((x, y) => x.c - y.c);
    if (!warpOk(list)) { toast("That point doesn't fit with the others: it would make the song run backwards or at a very odd tempo. Check the bar number, or Clear and start again.", true); return false; }
    setPoints(list);
    const bar = st.chart.barAt(c + 1e-6);
    toast(`Sync point: bar ${bar.i + 1} at ${X.fmtTime(s, true)} in the song`);
    return true;
  }
  function movePoint(i, dir) {
    const list = pointsFor().slice(), p = list[i]; if (!p) return;
    const bars = st.chart.bars, cur = st.chart.barAt(p.c + 1e-6).i;
    const nb = clamp(cur + dir, 0, bars.length - 1);
    const moved = Object.assign({}, p, { c: bars[nb].t });
    list[i] = moved;
    if (list.some((q, j) => j !== i && Math.abs(q.c - moved.c) < 1e-3) || !warpOk(list)) { toast("Can't move it there: it would cross another point.", true); return; }
    setPoints(list.sort((x, y) => x.c - y.c));
  }
  function renderPoints() {
    renderSync();
    const box = $('spList'); if (!box || !st.chart) return;
    const pts = pointsFor(), off = engine.opts.songOffset;
    box.innerHTML = '';
    $('spCount').textContent = pts.length ? `${pts.length} point${pts.length > 1 ? 's' : ''}` : 'None yet';
    pts.forEach((p, i) => {
      const row = document.createElement('div'); row.className = 'sp-row';
      const bar = st.chart.barAt(p.c + 1e-6);
      const onBar = Math.abs(bar.t - p.c) < 1e-3;
      const label = document.createElement('span');
      label.textContent = `${onBar ? `Bar ${bar.i + 1}` : `First hit, bar ${bar.i + 1}`} → ${X.fmtTime(p.s + off, true)}`;
      const mk = (txt, aria, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn small'; b.textContent = txt; b.setAttribute('aria-label', aria); b.addEventListener('click', fn); return b; };
      row.append(label,
        mk('◀', `Pin to the bar before bar ${bar.i + 1}`, () => movePoint(i, -1)),
        mk('▶', `Pin to the bar after bar ${bar.i + 1}`, () => movePoint(i, 1)),
        mk('✕', `Delete the point at bar ${bar.i + 1}`, () => setPoints(pointsFor().filter((_, j) => j !== i))));
      box.appendChild(row);
    });
    const w = engine.warp, info = $('spInfo');
    if (pts.length >= 2 && w) {
      const pct = (1 / w.ratio - 1) * 100;
      const a = st.chart.barAt(w.points[0].c + 1e-6).i + 1, b = st.chart.barAt(w.points[w.points.length - 1].c + 1e-6).i + 1;
      info.textContent = Math.abs(pct) < 0.1 ? `The recording keeps the chart's tempo (bars ${a} to ${b}).`
        : `The recording is ${Math.abs(pct).toFixed(1)}% ${pct > 0 ? 'faster' : 'slower'} than the chart between bars ${a} and ${b}; the chart stretches to match.` +
          (Math.abs(pct) > 8 ? ' That is a big difference: check that each point is on the right bar (◀ ▶ move it).' : '');
    } else if (pts.length === 1) info.textContent = 'One point sets where the song starts. Add a second one later in the song to match its tempo too.';
    else info.textContent = '';
  }

  // Quick setup: tap the first hit, then a downbeat about three quarters of the way through.
  function guideText(t) { const g = $('guideMsg'); g.textContent = t || ''; g.hidden = !t; }
  // Sync to song, step 2: the song plays from the top with the chart quiet; one tap on the first drum hit
  // pins bar 1 there. Then (step 3, optional) beat taps lock the beat while it plays on.
  function startGuide() {
    const c = st.chart; if (!c) return;
    stopAlign();
    setPoints([]);
    st.guide = 1;
    // Keep the chart quiet so you only hear the song.
    if (!st.quiet) { st.quiet = { drums: engine.opts.drums, metronome: engine.opts.metronome, countIn: engine.opts.countInBars }; }
    engine.opts.drums = false; engine.opts.metronome = false; engine.opts.countInBars = 0;
    if (isExt()) {
      if (engine.playing) { engine.pause(); syncPlayBtn(); }
      engine.pausedAt = 0;
      guideText('Start the song in your player, and tap on the screen on its first drum hit.');
      arm();
      return;
    }
    if (st.loop) setLoop(st.loopA, st.loopB, false);
    if (engine.playing) engine.pause();
    engine.pausedAt = 0;
    togglePlay();
    guideText('Listen… and tap on the very first drum hit.');
  }
  // The way out of Sync to song (and of arming for another player) at any point before it's done:
  // the ✕ button on the track, or Esc.
  function cancelSync() {
    const was = st.armed || st.guide;
    cancelArm();
    if (st.guide === 1 && engine.playing) { engine.pause(); syncPlayBtn(); }
    if (st.guide) endGuide();
    if (was) toast('Sync cancelled');
  }
  function unquiet() {
    if (!st.quiet) return;
    engine.opts.drums = st.quiet.drums; engine.opts.metronome = st.quiet.metronome; engine.opts.countInBars = st.quiet.countIn;
    st.quiet = null;
  }
  function flashPad() { const t = $('tapPad'); t.classList.add('flash'); setTimeout(() => t.classList.remove('flash'), 90); }
  function guidePoint(e, c, sAbs) {
    if (e) flashPad();
    if (st.guide === 1) {
      if (!addPoint(e, c != null ? c : firstNoteT(), sAbs)) return;
      unquiet();
      st.guide = 3; st.align = { taps: [] };
      guideText('Synced ✓  Optional: keep tapping along on the beat for a few bars to lock it in (later in the song is better). Click this message when you\'re done.');
      closeWiz();
    } else if (st.guide === 3) beatTap(e);
  }
  // Step 3: taps on the beat. Each steady run of 8 locks the beat where you tapped, automatically.
  function beatTap(e) {
    if (!st.align) st.align = { taps: [] };
    alignTap(e, true);
    const r = st.align && st.align.res, fit = st.align && st.align.fit;
    if (!r || !fit || st.align.taps.length < 8) return;
    if (fit.sd > 0.035) { if (st.align.taps.length >= 16) { st.align.taps.length = 0; toast('Those taps were a bit uneven. Try again on a steady part.', true); } return; }
    if (lockBeat(r)) {
      const bar = st.chart.barAt(r.lock ? r.lock.c + 1e-6 : 0).i + 1;
      toast(`Beat locked at bar ${bar} · song ${r.songBpm.toFixed(1)} BPM`);
    }
    st.align.taps.length = 0;
  }
  function endGuide() { if (st.guide === 3) st.align = null; st.guide = 0; guideText(''); unquiet(); renderSync(); }
  function onP(e) { if (st.guide) guidePoint(e); else addPoint(e); }

  // ---------- Sync to song: the simple path (the panel's Advanced holds the details) ----------
  // A recording is attached to this chart (audio file, YouTube video or an external player).
  function songAttached() { return isExt() || (isYt() && !!yt.videoId) || (st.mode === 'file' && !!engine.song); }
  // Backing track: the chart's other instruments. Tells you what's in it and why it might be quiet.
  function backingUI() {
    const c = st.chart, info = $('backingInfo');
    const B = (c && c.backing) || [];
    $('backingVolRow').hidden = !B.length || !S.backing;
    if (!c) { info.textContent = ''; return; }
    if (!B.length) { info.textContent = c.format === 'Demo' || !st.file ? 'Open a MIDI or Guitar Pro file with other instruments to hear them here.' : 'This file has only drums, so there is no backing to play.'; info.className = 'hint'; return; }
    const parts = new Set(B.map(n => n.ch)).size;
    if (S.backing && songAttached()) { info.textContent = `Paused while a song recording is attached, so you hear the real band instead. Remove the song to hear the file's ${parts} other part${parts > 1 ? 's' : ''}.`; info.className = 'hint warn'; return; }
    info.textContent = `${parts} other part${parts > 1 ? 's' : ''} in this file${S.backing ? '' : ' (off)'}.`;
    info.className = 'hint';
  }
  // ---------- instrument sounds (SoundFonts) ----------
  // Each sound set is a SoundFont file plus a style. rock: overdriven guitars through an amp, picked bass,
  // compressed drums. kit: the drum kit used unless you pick another (16 is the GM "Power" rock kit).
  const TIM = 'soundfonts/TimGM6mb.sf2', SONIVOX = 'soundfonts/sonivox.sf2';
  const SOUNDS = {
    rock: { file: TIM, rock: true, kit: 16, label: 'Rock' },
    rocklite: { file: SONIVOX, rock: true, kit: 8, label: 'Rock lite' },
    gm: { file: TIM, rock: false, kit: 0, label: 'General MIDI' },
    gmlite: { file: SONIVOX, rock: false, kit: 0, label: 'General MIDI lite' },
    custom: { custom: true, rock: false, kit: 0, label: 'your SoundFont' },
    synth: null,
  };
  const fonts = {};   // file -> Promise<SoundFont>
  let soundTok = 0;
  function getFont(set) {
    if (set.custom) {
      return Store.get('soundfont').then((rec) => {
        if (!rec || !rec.bytes) return null;
        const key = 'custom:' + rec.name + ':' + rec.bytes.byteLength;
        if (!fonts[key]) fonts[key] = Promise.resolve().then(() => Object.assign(window.PocketSoundFont.parseSf2(new Uint8Array(rec.bytes)), { fileName: rec.name }));
        return fonts[key];
      });
    }
    if (!fonts[set.file]) {
      fonts[set.file] = fetch(set.file).then((r) => { if (!r.ok) throw new Error('download failed (' + r.status + ')'); return r.arrayBuffer(); })
        .then((b) => window.PocketSoundFont.parseSf2(b))
        .catch((e) => { delete fonts[set.file]; throw e; });
    }
    return fonts[set.file];
  }
  function soundInfo(t, warn) { const el = $('soundInfo'); el.textContent = t || ''; el.className = 'hint' + (warn ? ' warn' : ''); }
  function kitOptions(font, auto) {
    const sel = $('drumKit'); sel.innerHTML = '';
    const add = (v, t) => { const o = document.createElement('option'); o.value = v; o.textContent = t; sel.appendChild(o); };
    const autoKit = font && font.kits.find(k => k.prog === auto);
    if (font) add('auto', `Match the sound set${autoKit ? ` (${autoKit.name})` : ''}`);
    if (font) for (const k of font.kits) add(String(k.prog), `${k.name} kit`);
    add('synth', 'Built-in synth drums');
    const want = String(S.drumKit);
    sel.value = Array.from(sel.options).some(o => o.value === want) ? want : (font ? 'auto' : 'synth');
  }
  async function applySound() {
    const tok = ++soundTok;
    const set = SOUNDS[S.sound];
    $('soundSet').value = S.sound;
    $('sfCustomRow').hidden = S.sound !== 'custom';
    if (!set) { engine.setSoundFont(null); kitOptions(null); soundInfo('Simple built-in synth sounds, with no download.'); return; }
    let font = null;
    soundInfo(`Loading ${set.label} sounds…`);
    try { font = await getFont(set); }
    catch (e) {
      if (tok !== soundTok) return;
      console.error('Pocket: sound set failed to load', e);
      engine.setSoundFont(null); kitOptions(null);
      soundInfo(location.protocol === 'file:'
        ? `Couldn't load the ${set.label} sounds when Pocket is opened straight from the folder. Double-click start.bat instead. Using the built-in synth for now.`
        : `Couldn't load the ${set.label} sounds (${e.message || e}). Using the built-in synth for now; it will try again next time.`, true);
      return;
    }
    if (tok !== soundTok) return;
    if (!font) { engine.setSoundFont(null); kitOptions(null); $('sfCustomName').textContent = ''; soundInfo('Choose a SoundFont (.sf2) file. Until then the built-in synth plays.', true); return; }
    const auto = font.kits.some(k => k.prog === set.kit) ? set.kit : (font.kits[0] ? font.kits[0].prog : 0);
    kitOptions(font, auto);
    const k = $('drumKit').value;
    engine.setSoundFont(font, { rock: set.rock, kit: k === 'auto' || k === 'synth' ? auto : +k, drums: k !== 'synth' });
    if (set.custom) $('sfCustomName').textContent = font.fileName || '';
    soundInfo(set.custom ? `Playing with ${font.name}.` : `${set.label} sounds ready${set.rock ? ': overdriven guitars, picked bass and a punchier kit' : ''}.`);
  }
  async function openSoundFont(file) {
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      window.PocketSoundFont.parseSf2(bytes);   // check it before keeping it
      const ok = await Store.put('soundfont', { name: file.name, bytes });
      if (!ok) warnOnce('sf2', "This browser won't keep the SoundFont after a refresh (storage is off or full).");
      Object.keys(fonts).filter(k => k.startsWith('custom:')).forEach(k => delete fonts[k]);
      if (!ok) fonts['custom:' + file.name + ':' + bytes.byteLength] = Promise.resolve(Object.assign(window.PocketSoundFont.parseSf2(bytes), { fileName: file.name }));
      S.sound = 'custom'; persist();
      await applySound();
      toast(`Loaded ${file.name}`);
    } catch (e) {
      console.error(e);
      toast(`Couldn't open ${file.name}: ${e.message || e}`, true);
    }
  }

  function songReady() { return isExt() || (isYt() ? !!yt.ready && !yt.error : !!engine.song); }
  function openWiz() {
    if (!st.chart) return;
    endGuide(); stopAlign();
    $('syncWiz').hidden = false; $('wiz1').hidden = false; $('wiz2').hidden = true; $('syncActions').hidden = true;
    markSrc();
    document.body.classList.remove('panel-off');
    $('syncWiz').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  function closeWiz() { $('syncWiz').hidden = true; $('syncActions').hidden = false; renderSync(); }
  function markSrc() { document.querySelectorAll('.wiz-choices .btn').forEach(b => b.classList.toggle('on', b.dataset.src === st.mode)); }
  function wizNext() {
    if (!songReady()) {
      toast(isYt() ? (yt.error ? 'That video won\'t play here. Try another link, or Other player.' : 'Paste the YouTube link and press Load first.') : 'Choose the audio file first.', true);
      return;
    }
    $('wiz1').hidden = true; $('wiz2').hidden = false;
  }
  function renderSync() {
    const el = $('syncSum'); if (!el || !st.chart) return;
    const pts = pointsFor(), w = engine.songWarp();
    const what = isYt() ? (yt.ready ? 'YouTube video' : null) : isExt() ? 'your other player' : engine.song ? ($('songName').textContent || 'audio file') : null;
    const ms = Math.round(engine.opts.songOffset * 1000);
    if (!what) { el.textContent = 'No song yet. Play along with a recording: an audio file, a YouTube video, or any other player.'; }
    else if (!pts.length && !(isExt() && X.parseTime($('extFirst').value) != null)) {
      el.innerHTML = ''; el.append(`Song: ${what}. `, Object.assign(document.createElement('b'), { textContent: 'Not synced yet.' }));
    } else {
      let txt = `Synced to ${what}: drums start at ${X.fmtTime(Math.max(0, w.toSong(firstNoteT())), true).replace(/(\.\d)\d+$/, '$1')}`;
      if (pts.length >= 2 && w.ratio) {
        const pct = (1 / w.ratio - 1) * 100;
        txt += Math.abs(pct) < 0.1 ? ', same tempo as the chart' : `, song is ${Math.abs(pct).toFixed(1)}% ${pct > 0 ? 'faster' : 'slower'} than the chart`;
      }
      el.textContent = txt + (ms ? ` (nudged ${ms > 0 ? '+' : ''}${ms} ms)` : '') + '.';
    }
    $('syncBtn').textContent = pts.length ? 'Redo sync' : 'Sync to song';
    $('nudgeEarly').hidden = $('nudgeLate').hidden = !pts.length;
    $('ytShowRow').hidden = !isYt();
  }

  // ---------- tap the beat: measure the song's tempo and where its beat sits against the chart ----------
  function startAlign() {
    if (st.guide) endGuide();
    st.align = { taps: [] };
    $('alignBox').hidden = false; $('alignApply').disabled = true; $('alignTempo').disabled = true;
    $('alignInfo').textContent = 'Play the song and tap B on every beat you hear. 8 taps or more.';
  }
  function stopAlign() { st.align = null; $('alignBox').hidden = true; }
  function alignTap(e, quiet) {
    if (!st.align) startAlign();
    const s = songAtTap(e);
    if (s == null) { toast('Play the song first, then tap B along with its beats.', true); return; }
    const T = st.align.taps;
    if (T.length && (s < T[T.length - 1] || s - T[T.length - 1] > 2.5)) T.length = 0;   // a pause or a jump: start over
    T.push(s); if (T.length > 32) T.shift();
    const fit = fitBeats(T);
    const r = fit && tempoFromTaps(fit, st.chart, engine.songWarp());
    st.align.res = r; st.align.fit = fit;
    if (quiet) return;
    if (T.length < 8 || !r) { $('alignInfo').textContent = `${T.length} taps so far…`; return; }
    const ms = Math.round(r.phase * 1000), sd = Math.round(fit.sd * 1000);
    $('alignInfo').textContent = `${T.length} taps · Song ${r.songBpm.toFixed(1)} BPM · chart ${Math.round(r.chartBpm * 10) / 10} · steady to ±${sd} ms. ` +
      `The song's beat is ${Math.abs(ms)} ms ${ms >= 0 ? 'late' : 'early'} against the chart's. ${sd > 40 ? 'Your taps are spread out, so take this with a pinch of salt. ' : ''}` +
      `Align beats fixes that without touching the tempo.${r.points ? '' : ' Keep tapping for a bar or two more to match the tempo as well.'}`;
    $('alignApply').disabled = false;
    $('alignTempo').disabled = !r.lock;
  }
  // Phase only: move the sync by the measured amount (at most half a beat), no tempo change.
  function applyAlign() {
    const r = st.align && st.align.res; if (!r) return;
    setOffset(Math.round((engine.opts.songOffset + r.phase) * 1000));
    toast(`Beats aligned: sync offset now ${$('songOffset').value} ms`);
    stopAlign();
  }
  // Lock the beat: pin the bar line in the middle of your taps to where you tapped it. The tempo then comes
  // from the distance to the other sync points, which is far more exact than a tempo measured over a few
  // bars (that one, carried across the whole song, could end up a bar out).
  // Near another point (under 16 bars) the stretch between them would be too short to trust, so that
  // point just moves by the measured phase instead.
  function lockBeat(r) {
    if (!r || !r.lock || !st.chart) return false;
    const off = engine.opts.songOffset, pts = pointsFor(), bars = st.chart.bars;
    const barOf = (c) => st.chart.barAt(c + 1e-6).i, lb = barOf(r.lock.c);
    let near = null;
    for (const p of pts) if (!near || Math.abs(barOf(p.c) - lb) < Math.abs(barOf(near.c) - lb)) near = p;
    let list;
    if (near && Math.abs(barOf(near.c) - lb) < 16) list = pts.map(p => (p === near ? { c: p.c, s: p.s + r.phase } : p));
    else list = pts.filter(p => Math.abs(barOf(p.c) - lb) >= 4).concat([{ c: r.lock.c, s: r.lock.s - off }]).sort((x, y) => x.c - y.c);
    if (!warpOk(list)) return false;
    setPoints(list);
    return bars.length > 0;
  }
  function applyTempo() {
    const r = st.align && st.align.res; if (!r) return;
    if (!lockBeat(r)) { toast("Those taps don't fit with your other sync points. Clear them and try again.", true); return; }
    toast('Beat locked here');
    stopAlign();
  }
  const nudge = (d) => setOffset((+$('songOffset').value || 0) + d);
  function updateNudge() {
    const ms = Math.round(engine.opts.songOffset * 1000);
    $('nudgeRead').textContent = `${ms > 0 ? '+' : ''}${ms} ms`;
    const on = isExt() || (isYt() && !!yt.videoId) || (st.mode === 'file' && !!engine.song);
    $('nudge').classList.toggle('show', on);
  }

  // ---------- song source ----------
  function srcCur() {
    const t = st.chart ? st.chart.title : '';
    return sources[t] || (sources[t] = { mode: 'file', yt: '', len: '', first: '' });
  }
  const saveSrc = () => save(SRCKEY, sources);

  function applySource() {
    const s = srcCur();
    $('ytUrl').value = s.yt || '';
    $('extLen').value = s.len || '';
    $('extFirst').value = s.first || '';
    $('extFirst').placeholder = X.fmtTime(firstNoteT(), true);
    setSourceMode(s.mode || 'file', false);
  }

  function setSourceMode(mode, store = true) {
    if (mode !== st.mode && engine.playing) { engine.pause(); syncPlayBtn(); }
    cancelArm();
    st.mode = mode;
    if (store) { srcCur().mode = mode; saveSrc(); }
    $('srcMode').value = mode;
    $('paneFile').classList.toggle('show', mode === 'file');
    $('paneYt').classList.toggle('show', mode === 'youtube');
    $('paneExt').classList.toggle('show', mode === 'external');
    $('songVolRow').hidden = mode === 'external';
    // An external player can't be slowed down or rewound from here.
    const ext = mode === 'external';
    ['slower', 'faster', 'speed', 'trainer', 'trainStep', 'trainMax', 'loop', 'loopA', 'loopB'].forEach(id => { $(id).disabled = ext; });
    $('speedLock').hidden = !ext; $('loopLock').hidden = !ext;
    if (ext) setLoop(st.loopA, st.loopB, false);
    setSpeed(S.speed, true);
    // YouTube
    if (mode === 'youtube') {
      const id = X.parseYouTube(srcCur().yt);
      if (id && id !== yt.videoId) loadYt(srcCur().yt, false);
      $('ytFileHint').hidden = location.protocol !== 'file:';
    } else yt.stop();
    showYtError(isYt() && yt.error ? yt.error.message : '');
    showYtBox();
    st.extClock = null; endGuide(); stopAlign();
    setOffset(st.chart ? offsets[offKey()] || 0 : 0, false);
    checkLength();
    syncPlayBtn();
  }

  // A problem with the video always shows, in the video box and under the link, until the next Load.
  function showYtBox() { $('ytBox').hidden = !(isYt() && yt.videoId && (S.ytShow || yt.error)); $('ytShow').checked = S.ytShow; }
  function showYtError(msg) {
    $('ytErr').textContent = msg || '';
    $('ytMsgText').textContent = msg || '';
    $('ytMsg').hidden = !msg;
    showYtBox();
  }
  function loadYt(url, announce = true) {
    const id = X.parseYouTube(url);
    if (!id) { toast("That doesn't look like a YouTube link.", true); return; }
    srcCur().yt = url.trim(); saveSrc();
    if (engine.playing) { engine.pause(); syncPlayBtn(); }
    $('ytRates').textContent = 'Loading the video…';
    showYtError('');
    yt.load(id).catch((e) => { $('ytRates').textContent = ''; showYtError(e.message || String(e)); });
    showYtBox(); updateNudge();
    if (announce && location.protocol === 'file:') toast('If the video won\'t play, open Pocket with start.bat.', true);
  }
  yt.onReady = () => {
    setTimeout(renderSync, 0);
    yt.setVolume(Math.min(1, S.songVol) * 100);
    $('ytRates').textContent = `Speeds YouTube allows: ${yt.rates.filter(r => r >= 0.25 && r <= 1.5).map(r => Math.round(r * 100) + '%').join(', ')}. Pocket snaps to the nearest one.`;
    if (isYt()) setSpeed(S.speed, true);
  };
  yt.onError = (msg) => { $('ytRates').textContent = ''; showYtError(msg); toast("This YouTube video can't play here. See the message in the video box.", true); };

  // Warn when the song you'll play is a different length from the chart (radio edit, live take...).
  function checkLength() {
    const el = $('extLen'), note = $('extLenNote'), c = st.chart;
    const raw = el.value.trim(), len = X.parseTime(raw);
    el.classList.toggle('bad', !!raw && len == null);
    $('extFirst').classList.toggle('bad', !!$('extFirst').value.trim() && X.parseTime($('extFirst').value) == null);
    note.textContent = '';
    if (!c || len == null) return;
    const implied = c.duration - firstNoteT() + firstSongT();
    if (Math.abs(len - implied) > 2) {
      note.textContent = `The chart runs to about ${X.fmtTime(implied)} of song time, but your song is ${X.fmtTime(len)}. It may be a different version or edit of the song, so the sync could drift in places.`;
    }
  }

  // ---------- bind UI ----------
  function bind() {
    $('chartFile').addEventListener('change', (e) => { routeFile(e.target.files[0]); e.target.value = ''; });
    $('songFile').addEventListener('change', (e) => { routeFile(e.target.files[0]); e.target.value = ''; });
    $('play').addEventListener('click', togglePlay);
    $('prevBar').addEventListener('click', () => stepBar(-1));
    $('nextBar').addEventListener('click', () => stepBar(1));
    $('toStart').addEventListener('click', toStart);

    $('speed').addEventListener('input', (e) => setSpeed(+e.target.value, true));
    $('slower').addEventListener('click', () => setSpeed(S.speed - 5, false, -1));
    $('faster').addEventListener('click', () => setSpeed(S.speed + 5, false, 1));
    const trainerUI = () => $('trainerOpts').classList.toggle('show', S.trainer);
    $('trainer').checked = S.trainer; trainerUI();
    $('trainer').addEventListener('change', (e) => { S.trainer = e.target.checked; persist(); trainerUI(); if (S.trainer && !st.loop) toast('Turn on Loop bars to use the speed trainer.'); });
    $('trainStep').value = S.trainStep; $('trainMax').value = S.trainMax;
    $('trainStep').addEventListener('change', (e) => { S.trainStep = clamp(+e.target.value || 5, 1, 25); persist(); });
    $('trainMax').addEventListener('change', (e) => { S.trainMax = clamp(+e.target.value || 100, 30, 150); persist(); });

    $('loop').addEventListener('change', (e) => setLoop(st.loopA, st.loopB, e.target.checked));
    $('loopA').addEventListener('change', (e) => setLoop(+e.target.value - 1, Math.max(+e.target.value - 1, st.loopB), st.loop || null));
    $('loopB').addEventListener('change', (e) => setLoop(st.loopA, +e.target.value - 1, st.loop || null));

    const bindCheck = (id, key, apply) => { const el = $(id); el.checked = S[key]; el.addEventListener('change', () => { S[key] = el.checked; persist(); apply(); }); apply(); };
    const bindVal = (id, key, apply, evt = 'input') => { const el = $(id); el.value = S[key]; el.addEventListener(evt, () => { S[key] = +el.value; persist(); apply(); }); apply(); };
    bindCheck('metro', 'metro', () => { engine.opts.metronome = S.metro; engine.applyVolumes(); });
    bindVal('metroVol', 'metroVol', () => { engine.opts.metroVol = S.metroVol; engine.applyVolumes(); });
    bindVal('metroSub', 'metroSub', () => { engine.opts.metroSub = S.metroSub; }, 'change');
    bindVal('countIn', 'countIn', () => { engine.opts.countInBars = S.countIn; }, 'change');
    bindCheck('countEach', 'countEach', () => { engine.opts.countInEachLoop = S.countEach; });
    bindCheck('drums', 'drums', () => { engine.opts.drums = S.drums; engine.applyVolumes(); });
    bindVal('drumVol', 'drumVol', () => { engine.opts.drumVol = S.drumVol; engine.applyVolumes(); });
    bindCheck('backing', 'backing', () => { engine.opts.backing = S.backing; engine._resumeHeld = true; engine.applyVolumes(); backingUI(); });
    bindVal('backingVol', 'backingVol', () => { engine.opts.backingVol = S.backingVol; engine.applyVolumes(); });
    bindVal('songVol', 'songVol', () => { engine.opts.songVol = S.songVol; engine.applyVolumes(); yt.setVolume(Math.min(1, S.songVol) * 100); });
    bindVal('noteSpeed', 'noteSpeed', () => { hw.lookahead = 4.8 - S.noteSpeed; });
    bindCheck('beats', 'beats', () => { hw.showBeats = S.beats; });
    bindCheck('mirror', 'mirror', () => { hw.mirror = S.mirror; hw.setLanes(K.pieces); });
    bindKit();
    $('soundSet').addEventListener('change', (e) => {
      S.sound = e.target.value; persist(); applySound();
      if (S.sound === 'custom' && $('sfCustomName').textContent === '') $('sfFile').click();
    });
    $('drumKit').addEventListener('change', (e) => { S.drumKit = e.target.value; persist(); applySound(); });
    $('sfFile').addEventListener('change', (e) => { openSoundFont(e.target.files[0]); e.target.value = ''; });
    applySound();
    // Kit map view and pad arranging
    hw.layout = K.layout || {};
    const setArr = (on) => {
      hw.arranging = on && hw.mode === 'map';
      $('arrange').classList.toggle('on', hw.arranging);
      $('arrange').textContent = hw.arranging ? 'Done arranging' : 'Arrange pads';
      $('arrange2').textContent = $('arrange').textContent;
      $('arrangeTip').classList.toggle('show', hw.arranging);
      $('hw').classList.toggle('arranging', hw.arranging);
    };
    const setMode = (m) => {
      hw.mode = m; S.viewMode = m; persist();
      $('viewMode').value = m;
      $('arrange').hidden = m !== 'map';
      $('arrangeRow').style.display = m === 'map' ? '' : 'none';
      setArr(false);
    };
    setMode(S.viewMode || 'map');
    $('viewMode').addEventListener('change', (e) => setMode(e.target.value));
    $('arrange').addEventListener('click', () => setArr(!hw.arranging));
    $('arrange2').addEventListener('click', () => { setArr(!hw.arranging); if (hw.arranging) $('hw').scrollIntoView({ block: 'nearest' }); });
    $('layoutReset').addEventListener('click', () => { K.layout = {}; hw.layout = {}; saveKit(); toast('Pads back to the standard layout'); });
    hw.enableArrange((id, uv) => { K.layout = Object.assign({}, K.layout, { [id]: uv }); saveKit(); });

    $('songOffset').addEventListener('change', (e) => setOffset(e.target.value));
    document.querySelectorAll('[data-off]').forEach(b => b.addEventListener('click', () => setOffset((+$('songOffset').value || 0) + +b.dataset.off)));
    document.querySelectorAll('[data-nudge]').forEach(b => b.addEventListener('click', (e) => nudge(+b.dataset.nudge * (e.shiftKey ? 5 : 1))));
    $('songRemove').addEventListener('click', () => removeSong(true));
    $('loadDemo').addEventListener('click', loadDemo);
    $('ytToExt').addEventListener('click', () => setSourceMode('external'));
    $('ytRetry').addEventListener('click', () => loadYt($('ytUrl').value || srcCur().yt || ''));
    // Save the playhead when the page goes away (refresh, close, switch tabs).
    window.addEventListener('pagehide', savePos);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') savePos(); });

    // Song source
    $('srcMode').addEventListener('change', (e) => setSourceMode(e.target.value));
    $('ytLoad').addEventListener('click', () => loadYt($('ytUrl').value));
    $('ytUrl').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); loadYt($('ytUrl').value); } });
    $('ytShow').addEventListener('change', (e) => { S.ytShow = e.target.checked; persist(); showYtBox(); });
    $('ytHide').addEventListener('click', () => { S.ytShow = false; persist(); showYtBox(); });
    $('extLen').addEventListener('change', (e) => { srcCur().len = e.target.value.trim(); saveSrc(); checkLength(); });
    $('extFirst').addEventListener('change', (e) => { srcCur().first = e.target.value.trim(); saveSrc(); checkLength(); rebuildWarp(); });
    $('syncBtn').addEventListener('click', openWiz);
    $('wizCancel').addEventListener('click', closeWiz);
    $('wizNext').addEventListener('click', wizNext);
    $('wizBack').addEventListener('click', () => { $('wiz1').hidden = false; $('wiz2').hidden = true; });
    $('wizStart').addEventListener('click', () => { startGuide(); });
    document.querySelectorAll('.wiz-choices .btn').forEach(b => b.addEventListener('click', () => { setSourceMode(b.dataset.src); markSrc(); renderSync(); }));
    $('nudgeEarly').addEventListener('click', () => { nudge(-10); renderSync(); });
    $('nudgeLate').addEventListener('click', () => { nudge(10); renderSync(); });
    $('trimLead').addEventListener('change', (e) => {
      if (!st.chart) return;
      savePos();   // so the playhead stays on the same music
      srcCur().keepLeadIn = !e.target.checked; saveSrc();
      // Rebuild the chart from its file, since the cut bars are gone from the current one.
      if (st.file) parseChart($('sourceWrap').hidden ? null : +$('source').value, true);
      else setChart(Chart.makeDemo(), [], null);
    });
    $('spAdd').addEventListener('click', (e) => onP(e));
    $('spClear').addEventListener('click', () => { setPoints([]); endGuide(); toast('Sync points cleared'); });
    // While playing, a click or tap on the track pauses; paused, the big button plays.
    $('hw').addEventListener('pointerdown', (e) => {
      if (st.guide && engine.playing) { e.preventDefault(); guidePoint(e); return; }   // Sync to song: taps on the track
      if (!engine.playing || st.armed || hw.arranging || st.align) return;
      e.preventDefault(); togglePlay();
    });
    $('bigPlay').addEventListener('click', () => togglePlay());
    // The big tap target for Sync to song: pointerdown (not click) so a tap counts the moment it lands.
    $('tapPad').addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); if (st.guide && engine.playing) guidePoint(e); });
    // Settings panel: open by default on wide screens, closed on phones so the track shows.
    const setPanel = (on) => { document.body.classList.toggle('panel-off', !on); $('panelBtn').setAttribute('aria-expanded', String(on)); };
    setPanel(window.innerWidth > 760 && window.innerHeight > 560);   // phones held sideways start closed too
    $('panelBtn').addEventListener('click', () => setPanel(document.body.classList.contains('panel-off')));
    // The panel sits between the header and the transport, whatever their height.
    const fitPanel = () => { const a = $('app').style; a.setProperty('--topH', $('app').querySelector('.top').offsetHeight + 'px'); a.setProperty('--footH', $('app').querySelector('.transport').offsetHeight + 'px'); };
    fitPanel(); window.addEventListener('resize', fitPanel);
    if (window.ResizeObserver) { const ro = new ResizeObserver(fitPanel); ro.observe($('app').querySelector('.top')); ro.observe($('app').querySelector('.transport')); }
    $('guideMsg').addEventListener('pointerdown', (e) => { e.preventDefault(); if (st.guide === 3) endGuide(); else if (st.guide) guidePoint(e); });
    $('alignBtn').addEventListener('click', () => (st.align ? stopAlign() : startAlign()));
    $('alignApply').addEventListener('click', applyAlign);
    $('alignStop').addEventListener('click', stopAlign);
    $('alignTempo').addEventListener('click', applyTempo);
    $('tapLat').value = S.tapLat;
    $('tapLat').addEventListener('change', (e) => { S.tapLat = clamp(+e.target.value || 0, 0, 300); e.target.value = S.tapLat; persist(); });
    $('arm').addEventListener('click', () => { if (st.armed) cancelArm(); else if (engine.playing) toast('Pause first, then arm again.'); else arm(); });
    $('armMsg').addEventListener('pointerdown', (e) => { e.preventDefault(); tap(e); });
    // pointerdown is stopped here so it never counts as a tap on the screen behind it.
    $('syncCancel').addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); });
    $('syncCancel').addEventListener('click', (e) => { e.stopPropagation(); cancelSync(); });
    bindLatency();
    $('source').addEventListener('change', (e) => { if (st.file) parseChart(+e.target.value); });

    // Drag and drop
    let dragDepth = 0;
    window.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; $('drop').classList.add('show'); });
    window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('drop').classList.remove('show'); } });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => {
      e.preventDefault(); dragDepth = 0; $('drop').classList.remove('show');
      Array.from(e.dataTransfer.files || []).forEach(routeFile);
    });

    // Keys
    window.addEventListener('keydown', (e) => {
      if (calKey(e)) return;
      if (cal.on) return;
      const tgt = e.target instanceof Element ? e.target : document.body;
      if (tgt.closest('input[type=number], input[type=text], input[type=url], select') || e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key;
      if (st.armed && (k === ' ' || k === 'Enter')) { e.preventDefault(); tap(e); return; }
      if (k === 'Escape' && (st.armed || st.guide === 1)) { cancelSync(); return; }
      if (k === 'Escape' && (st.guide || st.align)) { endGuide(); stopAlign(); return; }
      if (st.guide && engine.playing && (k === ' ' || k === 'Enter') && st.guide === 1) { e.preventDefault(); guidePoint(e); return; }
      if (st.guide === 3 && k === ' ') { endGuide(); }   // Space in step 3: done, and pause
      if (k === 'p' || k === 'P') { e.preventDefault(); onP(e); return; }
      if (k === 'a' || k === 'A' || k === 'b' || k === 'B') { e.preventDefault(); if (st.guide === 3) beatTap(e); else alignTap(e); return; }
      if (k === ' ') { e.preventDefault(); if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); togglePlay(); }
      else if (isExt() && (k === 'Enter' && !tgt.closest('button, a') || k === 't' || k === 'T')) { e.preventDefault(); if (!engine.playing) arm(); }
      else if (e.code === 'Comma' || e.code === 'Period') { e.preventDefault(); nudge((e.code === 'Comma' ? -1 : 1) * (e.shiftKey ? 50 : 10)); }
      else if (k === 'ArrowLeft') { e.preventDefault(); stepBar(-1); }
      else if (k === 'ArrowRight') { e.preventDefault(); stepBar(1); }
      else if (k === 'Home') { e.preventDefault(); toStart(); }
      else if (k === 'l' || k === 'L') setLoop(st.loopA, st.loopB, !st.loop);
      else if (k === '[') setSpeed(S.speed - 5, false, -1);
      else if (k === ']') setSpeed(S.speed + 5, false, 1);
      else if (k === 'm' || k === 'M') { $('metro').click(); toast(S.metro ? 'Metronome on' : 'Metronome off'); }
    });

    window.addEventListener('resize', () => hw.resize());
    if (window.ResizeObserver) new ResizeObserver(() => hw.resize()).observe($('hw'));
  }

  // ---------- audio delay (Bluetooth) ----------
  // The notes are drawn the audio delay behind the sound we schedule, so they reach the line when you hear it.
  // The delay is what the browser reports plus the extra you set here (or measure by tapping along to clicks).
  const LAT_MIN = -100, LAT_MAX = 1000;
  function setLatency(ms, quiet) {
    ms = clamp(Math.round(ms), LAT_MIN, LAT_MAX);
    S.avLat = ms; persist();
    engine.opts.avLatency = ms / 1000;
    $('avLat').value = ms;
    latInfo();
    if (!quiet) toast(`Audio delay ${ms} ms`);
  }
  function latInfo() {
    const rep = Math.round(engine.reportedLatency() * 1000);
    $('avLatInfo').textContent = engine.ctx
      ? `Your browser adds ${rep} ms on its own, so the notes are drawn ${rep + S.avLat} ms behind the sound in all.`
      : (S.avLat ? `The notes are drawn ${S.avLat} ms later than the sound is sent, plus whatever your browser reports.` : '');
  }

  // Calibration: steady clicks; you tap on each one as you hear it. Where your taps land between the
  // clicks is the delay. The ring flashes when each click should reach you by the current setting,
  // so once it's right, the flash and the sound line up.
  const CAL = { interval: 0.8, skip: 2, need: 14, maxClicks: 40 };
  const cal = { on: false, t0: 0, taps: [], timer: 0, raf: 0, next: 0, result: null };
  function calOpen() {
    if (engine.playing) { engine.pause(); syncPlayBtn(); }
    if (st.armed || st.guide) cancelSync();
    const ctx = engine.ensure();
    if (ctx.state === 'suspended') ctx.resume();
    $('calib').hidden = false;
    document.body.classList.add('calibrating');
    calStart();
  }
  function calStart() {
    calStopClicks();
    const ctx = engine.ctx;
    cal.on = true; cal.taps = []; cal.result = null; cal.next = 0;
    cal.t0 = ctx.currentTime + 0.8;
    $('calibRes').hidden = true; $('calibPad').disabled = false;
    $('calibMsg').textContent = 'Tap the circle (or press Space) right on each click you hear. Keep it steady, like playing along.';
    calCount();
    // Schedule a little ahead, from a timer, so the clicks stay steady even if the screen is busy.
    const ahead = () => {
      const horizon = engine.ctx.currentTime + 1.2;
      while (cal.next < CAL.maxClicks && cal.t0 + cal.next * CAL.interval < horizon) { calClick(cal.t0 + cal.next * CAL.interval, cal.next % 4 === 0); cal.next++; }
      if (cal.next >= CAL.maxClicks && engine.ctx.currentTime > cal.t0 + CAL.maxClicks * CAL.interval + 0.8) calFinish();
    };
    ahead(); cal.timer = setInterval(ahead, 100);
    const flash = () => {
      cal.raf = requestAnimationFrame(flash);
      const heard = engine.ctx.currentTime - engine.outLatency() - cal.t0;
      const k = Math.floor(heard / CAL.interval), on = k >= 0 && k < cal.next && heard - k * CAL.interval < 0.09;
      $('calibRing').classList.toggle('on', on);
    };
    cancelAnimationFrame(cal.raf); flash();
  }
  function calClick(when, accent) {
    const ctx = engine.ctx, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'triangle'; o.frequency.value = accent ? 1760 : 1320;
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(0.9, when + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, when + 0.06);
    o.connect(g); g.connect(engine.master);
    o.start(when); o.stop(when + 0.08);
    (cal.nodes = cal.nodes || []).push(o);
  }
  function calStopClicks() {
    clearInterval(cal.timer); cal.timer = 0;
    for (const o of cal.nodes || []) { try { o.stop(); } catch (e) { /* already done */ } }
    cal.nodes = [];
  }
  function calCount() {
    const got = Math.max(0, cal.taps.length - CAL.skip);
    $('calibCount').textContent = cal.taps.length <= CAL.skip ? 'Listen, and start tapping along' : `${got} of ${CAL.need}`;
  }
  function calTap(e) {
    if (!cal.on || cal.result) return;
    const ctx = engine.ctx;
    const lag = e && e.timeStamp ? clamp(performance.now() - e.timeStamp, 0, 200) : 0;
    const t = ctx.currentTime - lag / 1000;
    if (t < cal.t0 - 0.2) return;   // before the first click: not counted
    cal.taps.push(t);
    const p = $('calibPad'); p.classList.add('hit'); setTimeout(() => p.classList.remove('hit'), 80);
    calCount();
    if (cal.taps.length >= CAL.skip + CAL.need) calFinish();
  }
  function calFinish() {
    if (cal.result) return;
    calStopClicks(); cancelAnimationFrame(cal.raf); $('calibRing').classList.remove('on'); $('calibPad').classList.remove('hit');
    $('calibPad').disabled = true;
    // The first taps are you finding the beat, so they don't count.
    const fit = window.PocketAudio.fitTapDelay(cal.taps.slice(CAL.skip), cal.t0, CAL.interval, 8);
    cal.result = { fit };
    if (!fit) {
      $('calibMsg').textContent = 'Not enough steady taps to measure. Try again, tapping on every click.';
      $('calibCount').textContent = '';
      $('calibUse').hidden = true; $('calibRes').hidden = false;
      return;
    }
    const total = Math.round(fit.delay * 1000), rep = Math.round(engine.reportedLatency() * 1000);
    const extra = clamp(total - rep, LAT_MIN, LAT_MAX);
    cal.result.extra = extra;
    const uneven = fit.sd > 0.035;
    $('calibCount').textContent = `${total} ms`;
    $('calibMsg').textContent = `Sound reaches you about ${total} ms after it's sent` +
      (rep ? ` (your browser knows about ${rep} ms of that)` : '') + '.' +
      (uneven ? ` Your taps were a bit uneven (±${Math.round(fit.sd * 1000)} ms), so another try may be closer.` : '');
    $('calibUse').textContent = `Use ${extra} ms`;
    $('calibUse').hidden = false; $('calibRes').hidden = false;
    $('calibUse').focus();
  }
  function calClose() {
    calStopClicks(); cancelAnimationFrame(cal.raf);
    cal.on = false; cal.result = null;
    $('calib').hidden = true;
    document.body.classList.remove('calibrating');
    $('calibRing').classList.remove('on');
    latInfo();
  }
  function bindLatency() {
    $('avLat').value = S.avLat;
    latInfo();
    $('avLat').addEventListener('change', (e) => setLatency(numOr(e.target.value, 0, LAT_MIN, LAT_MAX), true));
    document.querySelectorAll('[data-lat]').forEach(b => b.addEventListener('click', () => setLatency(S.avLat + +b.dataset.lat, true)));
    $('calibBtn').addEventListener('click', calOpen);
    $('calibUse').addEventListener('click', () => { if (cal.result && cal.result.extra != null) setLatency(cal.result.extra); calClose(); });
    $('calibAgain').addEventListener('click', calStart);
    $('calibClose').addEventListener('click', calClose);
    // The circle, and anywhere else that isn't a button, counts as a tap: a phone on a stand is easy to hit.
    // pointerdown (not click) so a tap counts the moment it lands.
    $('calib').addEventListener('pointerdown', (e) => {
      const b = e.target instanceof Element && e.target.closest('button');
      if (b && b.id !== 'calibPad') return;
      e.preventDefault(); calTap(e);
    });
  }
  // Keys while calibrating. Returns true when the key was used.
  function calKey(e) {
    if (!cal.on) return false;
    if (e.key === 'Escape') { e.preventDefault(); calClose(); return true; }
    if ((e.key === ' ' || e.key === 'Enter') && !cal.result) { e.preventDefault(); if (!e.repeat) calTap(e); return true; }
    if (e.key === ' ' || e.key === 'Enter') return false;   // result showing: Space/Enter press the focused button
    return true;   // other keys do nothing while the clicks play
  }

  // ---------- frame loop ----------
  let lastRead = '';
  // One frame. Each part is guarded, so a failure in one (say, the YouTube player) can't stop
  // the notes from moving: the next frame is always requested first.
  const frameErrs = new Set();
  function guard(name, fn) {
    try { fn(); } catch (e) {
      if (!frameErrs.has(name)) {
        frameErrs.add(name); console.error(`Pocket: ${name} failed`, e);
        if (window.PocketShowError) window.PocketShowError(`${name}: ${e && e.message ? e.message : e}`);
      }
    }
  }
  function frame() {
    requestAnimationFrame(frame);
    guard('frame', frameBody);
  }
  function frameBody() {
    const c = st.chart;
    let t = engine.now();
    if (c && engine.playing && t > c.duration + 0.3) {
      engine.pause(); engine.pausedAt = c.duration; syncPlayBtn(); t = c.duration;
    }
    leadSync();
    if (songAttached() !== engine.opts.backingHold) { engine.setBackingHold(songAttached()); backingUI(); }
    guard('song sync', () => engine.syncSong(st.mode === 'file'));
    if (isYt()) guard('YouTube sync', () => yt.sync(engine));
    // External player: the song clock started at your tap runs in real time; the chart follows it through the map.
    if (isExt() && engine.playing && st.extClock) guard('external sync', () => {
      const w = engine.songWarp();
      const target = w.toChart(st.extClock.song + (engine.ctx.currentTime - st.extClock.ctx));
      engine.follow(target, 1 / w.slopeAt(target), 0.004);
    });
    // Focus mode: while playing (or armed for an external player) the track has the whole window.
    const focus = engine.playing || st.armed;
    const pad = !!(st.guide && engine.playing);
    if ($('tapPad').hidden === pad) $('tapPad').hidden = !pad;
    const canCancel = !!(st.armed || st.guide === 1);
    if ($('syncCancel').hidden === canCancel) $('syncCancel').hidden = !canCancel;
    if (focus !== st.focus) { st.focus = focus; document.body.classList.toggle('focus', focus); }
    if (c && focus) {
      const fb = c.barAt(Math.max(0, t));
      let fs = ''; for (const s2 of c.sections) if (s2.t <= Math.max(0, t) + 1e-6) fs = s2.name;
      const fr = t < 0 ? 'Intro' : `Bar ${fb.i + 1}${fs ? ' · ' + fs : ''}`;
      if (fr !== st.focusText) { st.focusText = fr; $('focusRead').textContent = fr; }
      $('focusBar').style.width = `${clamp(t / c.duration, 0, 1) * 100}%`;
    }
    hw.draw(c, t, { loop: st.loop, loopStart: engine.opts.loopStart, loopEnd: engine.opts.loopEnd, countIn: engine.countIn() });
    tl.draw(t, st);
    if (c) {
      const tt = Math.max(0, t);
      const bar = c.barAt(tt);
      const beat = Math.min(bar.num, Math.floor((tt - bar.t) / ((bar.end - bar.t) / bar.num)) + 1);
      let sec = '–';
      for (const s of c.sections) if (s.t <= tt + 1e-6) sec = s.name;
      const read = `${bar.i + 1}.${beat}|${sec}|${fmtTime(tt)}`;
      if (read !== lastRead) {
        lastRead = read;
        const [b, s, tm] = read.split('|');
        $('barRead').textContent = b; $('secRead').textContent = s; $('timeRead').textContent = tm;
        updateBpm();
      }
    }
  }

  function fmtTime(s) { s = Math.max(0, s); return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`; }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  // A number typed into a field, clamped; blank or unreadable gives the default (0 is a real value).
  function numOr(s, d, a, b) { const v = String(s).trim() === '' ? NaN : +s; return clamp(Number.isFinite(v) ? v : d, a, b); }

  bind();
  try { setChart(Chart.makeDemo(), [], null); } catch (e) { console.error('Pocket: demo setup failed', e); }
  try { setSpeed(S.speed, true); } catch (e) { console.error(e); }
  requestAnimationFrame(frame);
  restoreLast();

  window.Pocket = { engine, hw, st, yt, setChart, routeFile, setSourceMode, arm, tap, loadDemo, restoreLast };
})();
