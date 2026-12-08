// Turns MIDI / Guitar Pro data into a practice chart with timed notes, bars, beats and sections.
(function () {
  'use strict';

  // ---------- tempo map ----------
  function makeTempoMap(division, tempos) {
    const segs = [];
    const list = tempos.length && tempos[0].tick === 0 ? tempos.slice() : [{ tick: 0, uspq: 500000 }].concat(tempos);
    let sec = 0;
    for (let i = 0; i < list.length; i++) {
      const tp = list[i];
      if (i > 0) {
        const prev = segs[segs.length - 1];
        sec = prev.sec + (tp.tick - prev.tick) * prev.uspq / 1e6 / division;
        if (tp.tick === prev.tick) segs.pop();
      }
      segs.push({ tick: tp.tick, uspq: tp.uspq, sec });
    }
    function segAt(tick) {
      let lo = 0, hi = segs.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (segs[mid].tick <= tick) lo = mid; else hi = mid - 1; }
      return segs[lo];
    }
    return {
      segs,
      toSec(tick) { const s = segAt(tick); return s.sec + (tick - s.tick) * s.uspq / 1e6 / division; },
      bpmAtTick(tick) { return 60e6 / segAt(tick).uspq; },
    };
  }

  // ---------- chart building ----------
  // src: { title, division, tempos, timeSigs, markers, notes:[{tick,key,vel}], bars?:[{tick,num,den,section}] }
  function buildChart(src) {
    const tm = makeTempoMap(src.division, src.tempos);
    // Keep every note with its GM key; lanes are assigned later by applyKit().
    const raw = src.notes.map(n => ({ t: tm.toSec(n.tick), tick: n.tick, vel: n.vel, key: n.key }));
    raw.sort((a, b) => a.t - b.t || a.key - b.key);
    // Accents and ghost notes are judged against the chart's typical velocity,
    // since many exports use one velocity for everything.
    const vels = raw.map(n => n.vel).sort((a, b) => a - b);
    const med = vels.length ? vels[vels.length >> 1] : 100;
    for (const n of raw) {
      n.ghost = n.vel < 45 || n.vel <= med - 35;
      n.accent = n.vel >= 100 && n.vel >= med + 18;
    }
    const lastTick = src.notes.length ? src.notes[src.notes.length - 1].tick : 0;

    // Bars: from explicit list (Guitar Pro, repeats unrolled) or from time signatures (MIDI).
    let rawBars = src.bars && src.bars.length ? src.bars.slice() : null;
    if (!rawBars) {
      rawBars = [];
      const sigs = src.timeSigs.length && src.timeSigs[0].tick === 0 ? src.timeSigs : [{ tick: 0, num: 4, den: 4 }].concat(src.timeSigs);
      let si = 0, tick = 0;
      let guard = 0;
      while (tick <= lastTick && guard++ < 100000) {
        while (si + 1 < sigs.length && sigs[si + 1].tick <= tick) si++;
        const s = sigs[si];
        const len = s.num * src.division * 4 / s.den;
        rawBars.push({ tick, num: s.num, den: s.den });
        tick += len;
      }
      // Attach MIDI markers to the bar they fall in.
      for (const mk of src.markers || []) {
        if (!mk.text) continue;
        let bi = 0;
        while (bi + 1 < rawBars.length && rawBars[bi + 1].tick <= mk.tick) bi++;
        if (rawBars[bi] && !rawBars[bi].section) rawBars[bi].section = mk.text;
      }
    }
    if (!rawBars.length) rawBars.push({ tick: 0, num: 4, den: 4 });

    const bars = [], beats = [], sections = [];
    for (let i = 0; i < rawBars.length; i++) {
      const b = rawBars[i];
      const len = b.num * src.division * 4 / b.den;
      const endTick = rawBars[i + 1] ? rawBars[i + 1].tick : b.tick + len;
      const beatLen = src.division * 4 / b.den;
      const bar = { i, tick: b.tick, t: tm.toSec(b.tick), end: tm.toSec(endTick), num: b.num, den: b.den, section: b.section || null, bpm: tm.bpmAtTick(b.tick) };
      bars.push(bar);
      for (let k = 0; k < b.num; k++) {
        const bt = b.tick + k * beatLen;
        if (bt >= endTick) break;
        beats.push({ t: tm.toSec(bt), down: k === 0, bar: i, beat: k });
      }
      if (b.section) sections.push({ name: b.section, bar: i, t: bar.t });
    }
    // Section end bars
    for (let s = 0; s < sections.length; s++) {
      sections[s].endBar = s + 1 < sections.length ? sections[s + 1].bar - 1 : bars.length - 1;
    }
    const last = bars[bars.length - 1];
    const duration = Math.max(last.end, raw.length ? raw[raw.length - 1].t + 0.5 : 0);

    const chart = {
      title: src.title || 'Untitled',
      format: src.format || 'MIDI',
      raw, notes: [], bars, beats, sections, duration, unmapped: 0, moved: 0, optional: 0,
      startBpm: tm.bpmAtTick(0),
      bpmAt(t) { return barAt(bars, t).bpm; },
      barAt(t) { return barAt(bars, t); },
    };
    applyKit(chart, src.kit || window.PocketKit.defaultKit());
    return chart;
  }

  // Assign each note to a lane on the player's kit: remaps missing pieces, merges doubled-up
  // hits, and on a single pedal marks kicks that come too fast as optional.
  function applyKit(chart, kit) {
    const { resolve } = window.PocketKit;
    const notes = [];
    let unmapped = 0, moved = 0;
    const lastOn = {};
    for (const n of chart.raw) {
      const r = resolve(n.key, kit);
      if (!r) { unmapped++; continue; }
      if (r.moved) moved++;
      // Two sounds landing on one piece at the same moment become one hit.
      const prev = lastOn[r.lane];
      if (prev && n.t - prev.t < 0.012) { if (n.vel > prev.vel) { prev.vel = n.vel; prev.accent = n.accent; prev.ghost = n.ghost; } continue; }
      const nn = { t: n.t, tick: n.tick, key: n.key, vel: n.vel, ghost: n.ghost, accent: n.accent, lane: r.lane, style: r.style, optional: false };
      lastOn[r.lane] = nn;
      notes.push(nn);
    }
    let optional = 0;
    if (!kit.doublePedal) {
      const gap = (kit.kickGapMs || 0) / 1000;
      let lastKept = -1e9;
      for (const n of notes) {
        if (n.lane !== 'kick') continue;
        if (n.t - lastKept < gap) { n.optional = true; optional++; }
        else lastKept = n.t;
      }
    }
    chart.notes = notes;
    chart.unmapped = unmapped; chart.moved = moved; chart.optional = optional;
    chart.lanesUsed = Array.from(new Set(notes.map(n => n.lane)));
    return chart;
  }

  function barAt(bars, t) {
    let lo = 0, hi = bars.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (bars[mid].t <= t + 1e-6) lo = mid; else hi = mid - 1; }
    return bars[lo];
  }

  // ---------- MIDI ----------
  function channelsIn(midi) {
    const counts = new Map();
    for (const n of midi.notes) counts.set(n.ch, (counts.get(n.ch) || 0) + 1);
    return Array.from(counts, ([ch, count]) => ({ ch, count })).sort((a, b) => a.ch - b.ch);
  }

  function fromMidiBytes(bytes, title, channel) {
    const midi = window.PocketMidi.readMidi(bytes);
    const chans = channelsIn(midi);
    if (!chans.length) throw new Error('This MIDI file has no notes.');
    let ch = channel;
    if (ch == null || !chans.some(c => c.ch === ch)) {
      ch = chans.some(c => c.ch === 9) ? 9 : chans.slice().sort((a, b) => b.count - a.count)[0].ch;
    }
    const chart = buildChart({
      title, format: 'MIDI', division: midi.division, tempos: midi.tempos, timeSigs: midi.timeSigs, markers: midi.markers,
      notes: midi.notes.filter(n => n.ch === ch),
    });
    return { chart, sources: chans.map(c => ({ value: c.ch, label: `Channel ${c.ch + 1}${c.ch === 9 ? ' (drums)' : ''} · ${c.count} notes` })), selected: ch };
  }

  // ---------- Guitar Pro / MusicXML (via alphaTab) ----------
  function fromScoreBytes(bytes, fileTitle, trackIndex) {
    const at = window.alphaTab;
    if (!at) throw new Error('The Guitar Pro reader did not load.');
    const settings = new at.Settings();
    const score = at.importer.ScoreLoader.loadScoreFromBytes(new Uint8Array(bytes), settings);
    const drumTracks = score.tracks.filter(t => t.staves.some(s => s.isPercussion) || t.playbackInfo.primaryChannel === 9);
    if (!drumTracks.length) throw new Error('No drum track found in this file.');
    const track = drumTracks.find(t => t.index === trackIndex) || drumTracks[0];

    const mf = new at.midi.MidiFile();
    const handler = new at.midi.AlphaSynthMidiFileHandler(mf, true);
    const gen = new at.midi.MidiFileGenerator(score, settings, handler);
    gen.generate();
    const midi = window.PocketMidi.readMidi(mf.toBinary());
    const shift = handler.tickShift || 0;
    const chans = new Set([track.playbackInfo.primaryChannel, track.playbackInfo.secondaryChannel]);

    const bars = gen.tickLookup.masterBars.map(mb => ({
      tick: mb.start + shift,
      num: mb.masterBar.timeSignatureNumerator,
      den: mb.masterBar.timeSignatureDenominator,
      section: mb.masterBar.section ? (mb.masterBar.section.text || mb.masterBar.section.marker || null) : null,
    }));
    // A repeated section only gets its label the first time; add a pass count for repeats.
    const seen = new Map();
    for (const b of bars) {
      if (!b.section) continue;
      const n = (seen.get(b.section) || 0) + 1; seen.set(b.section, n);
      if (n > 1) b.section = `${b.section} (${n})`;
    }

    const title = [score.artist, score.title].filter(Boolean).join(' – ') || fileTitle;
    const chart = buildChart({
      title, format: 'Guitar Pro', division: midi.division, tempos: midi.tempos, timeSigs: midi.timeSigs, markers: [],
      notes: midi.notes.filter(n => chans.has(n.ch)), bars,
    });
    return {
      chart,
      sources: drumTracks.map(t => ({ value: t.index, label: t.name || `Track ${t.index + 1}` })),
      selected: track.index,
    };
  }

  // ---------- Built-in demo groove ----------
  function makeDemo() {
    const D = 480, bar = D * 4, e = D / 2, s = D / 4;
    const notes = [];
    const add = (tick, key, vel = 100) => notes.push({ tick, key, vel });
    const sections = [];
    let b = 0;
    const sec = (name) => sections.push({ tick: b * bar, text: name });

    // Intro: 2 bars of quarter hi-hats with crash on 1
    sec('Intro');
    for (let i = 0; i < 2; i++, b++) {
      for (let q = 0; q < 4; q++) add(b * bar + q * D, 42, q === 0 ? 105 : 80);
      if (i === 0) { add(b * bar, 49, 115); add(b * bar, 36); }
    }
    // Verse: 4 bars, 8th-note rock beat
    sec('Verse');
    for (let i = 0; i < 4; i++, b++) {
      const o = b * bar;
      for (let k = 0; k < 8; k++) add(o + k * e, i === 0 && k === 0 ? 49 : 42, k % 2 ? 72 : 100);
      add(o, 36); add(o + 2 * D + e, 36, 95); add(o + 2 * D, 36);
      add(o + D, 38, 110); add(o + 3 * D, 38, 110);
      if (i % 2 === 1) add(o + 3 * D + 3 * s, 38, 40); // ghost
    }
    // Fill
    sec('Fill');
    {
      const o = b * bar;
      for (let k = 0; k < 4; k++) add(o + k * s, 38, k === 0 ? 112 : 85);
      for (let k = 4; k < 8; k++) add(o + k * s, 48, 100);
      for (let k = 8; k < 12; k++) add(o + k * s, 45, 100);
      for (let k = 12; k < 16; k++) add(o + k * s, 43, 105);
      add(o, 36); add(o + 2 * D, 36); b++;
    }
    // Chorus: ride with open hats and crashes
    sec('Chorus');
    for (let i = 0; i < 4; i++, b++) {
      const o = b * bar;
      for (let k = 0; k < 8; k++) add(o + k * e, k === 0 && i % 2 === 0 ? 49 : 51, k % 2 ? 78 : 100);
      add(o, 36); add(o + e, 36, 90); add(o + 2 * D + e, 36, 95);
      add(o + D, 38, 115); add(o + 3 * D, 38, 115);
      for (let q = 0; q < 4; q++) add(o + q * D, 44, 70);
      if (i === 3) { add(o + 3 * D + e, 38, 100); add(o + 3 * D + 3 * s, 38, 100); }
    }
    // Breakdown: half-time with ghost notes and open hats
    sec('Breakdown');
    for (let i = 0; i < 2; i++, b++) {
      const o = b * bar;
      for (let k = 0; k < 8; k++) add(o + k * e, k === 3 || k === 7 ? 46 : 42, 90);
      add(o, 36); add(o + D + e, 36, 95);
      add(o + 2 * D, 38, 118);
      add(o + 3 * s, 38, 38); add(o + 2 * D + 3 * s, 38, 38); add(o + 3 * D + s, 38, 38);
      if (i === 1) { add(o + 3 * D + e, 50, 100); add(o + 3 * D + 3 * s, 47, 100); }
    }
    // Outro hit
    sec('Outro');
    add(b * bar, 49, 120); add(b * bar, 57, 120); add(b * bar, 36, 120);
    b++;

    notes.sort((x, y) => x.tick - y.tick);
    return buildChart({
      title: 'Demo groove (built in)', format: 'Demo', division: D,
      tempos: [{ tick: 0, uspq: Math.round(60e6 / 96) }], timeSigs: [{ tick: 0, num: 4, den: 4 }],
      markers: sections, notes,
    });
  }

  window.PocketChart = { buildChart, applyKit, fromMidiBytes, fromScoreBytes, makeDemo };
})();
