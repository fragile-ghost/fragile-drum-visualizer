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
    // The other instruments (a backing track to play along with): [{ t, end, key, vel, prog, ch }].
    const backing = (src.backing || []).map(n => ({
      t: tm.toSec(n.tick), end: tm.toSec(n.tick + Math.max(1, n.dur || 0)), key: n.key, vel: n.vel, prog: n.prog || 0, ch: n.ch, vol: n.vol == null ? 100 : n.vol,
    }));
    backing.sort((a, b) => a.t - b.t || a.key - b.key);
    let lastTick = src.notes.length ? src.notes[src.notes.length - 1].tick : 0;
    // The song can carry on after the drums stop (an outro): keep its bars so the backing plays to the end.
    for (const n of src.backing || []) lastTick = Math.max(lastTick, n.tick);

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
        // A time signature change that lands inside this bar starts a new bar where it is.
        const nx = sigs[si + 1];
        tick = nx && nx.tick > tick && nx.tick < tick + len ? nx.tick : tick + len;
      }
      // Attach MIDI markers to the bar they fall in (markers after the last bar are dropped).
      const lastBar = rawBars[rawBars.length - 1];
      const chartEndTick = lastBar ? lastBar.tick + lastBar.num * src.division * 4 / lastBar.den : 0;
      for (const mk of src.markers || []) {
        if (!mk.text || mk.tick >= chartEndTick) continue;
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
    let duration = Math.max(last.end, raw.length ? raw[raw.length - 1].t + 0.5 : 0);
    for (const n of backing) duration = Math.max(duration, Math.min(n.end, last.end + 4));

    const chart = {
      title: src.title || 'Untitled',
      format: src.format || 'MIDI',
      raw, notes: [], backing, bars, beats, sections, duration, unmapped: 0, moved: 0, optional: 0, division: src.division,
      startBpm: tm.bpmAtTick(0),
      bpmAt(t) { return barAt(bars, t).bpm; },
      barAt(t) { return barAt(bars, t); },
    };
    chart.trimmed = { bars: 0, sec: 0 };
    applyKit(chart, src.kit || window.PocketKit.defaultKit());
    return chart;
  }

  // Whole bars before the bar holding the first drum note (count-in or other instruments in a MIDI export).
  function leadInBars(chart) {
    return chart.raw.length ? barAt(chart.bars, chart.raw[0].t).i : 0;
  }

  // Cut the empty bars at the start, so the first bar with a drum note is bar 1 at time 0. Everything
  // timed moves earlier by the same amount; tempos stay right because each bar keeps its own BPM.
  // Sets chart.trimmed = { bars, sec }.
  function trimLeadIn(chart) {
    const k = leadInBars(chart);
    chart.trimmed = { bars: k, sec: k ? chart.bars[k].t : 0 };
    if (!k) return chart;
    const sec = chart.trimmed.sec;
    let carry = null;   // a section that started in the cut bars carries on into the new bar 1
    for (let i = 0; i < k; i++) if (chart.bars[i].section) carry = chart.bars[i].section;
    const bars = chart.bars.slice(k).map((b, i) => Object.assign(b, { i, t: b.t - sec, end: b.end - sec }));
    if (carry && !bars[0].section) bars[0].section = carry;
    const beats = chart.beats.filter(b => b.bar >= k).map(b => Object.assign(b, { t: b.t - sec, bar: b.bar - k }));
    const sections = [];
    for (const b of bars) if (b.section) sections.push({ name: b.section, bar: b.i, t: b.t });
    for (let j = 0; j < sections.length; j++) sections[j].endBar = j + 1 < sections.length ? sections[j + 1].bar - 1 : bars.length - 1;
    for (const n of chart.raw) n.t -= sec;
    for (const n of chart.backing || []) { n.t -= sec; n.end -= sec; }
    for (const n of chart.notes) n.t -= sec;
    Object.assign(chart, {
      bars, beats, sections, duration: chart.duration - sec, startBpm: bars[0].bpm,
      bpmAt(t) { return barAt(bars, t).bpm; },
      barAt(t) { return barAt(bars, t); },
    });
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
    if (!kit.doublePedal) optional = markOptionalKicks(chart, notes.filter(n => n.lane === 'kick'), (kit.kickGapMs || 0) / 1000);
    chart.notes = notes;
    chart.unmapped = unmapped; chart.moved = moved; chart.optional = optional;
    chart.lanesUsed = Array.from(new Set(notes.map(n => n.lane)));
    return chart;
  }

  // On a single pedal, kicks closer together than `gap` can't all be played. In each run of fast kicks,
  // keep the ones on the strongest beats (downbeat, then beats, 8ths, 16ths...) and mark the rest optional.
  function markOptionalKicks(chart, kicks, gap) {
    if (!(gap > 0) || kicks.length < 2) return 0;
    const bars = chart.bars, div = chart.division || 480;
    const strength = (n) => {
      if (n.tick == null || !bars.length) return 0;
      let lo = 0, hi = bars.length - 1;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (bars[m].tick <= n.tick) lo = m; else hi = m - 1; }
      const pos = n.tick - bars[lo].tick;
      if (pos === 0) return 5;
      let unit = div * 4 / bars[lo].den;
      for (let s = 4; s >= 1; s--, unit /= 2) if (Math.abs(pos / unit - Math.round(pos / unit)) < 1e-6) return s;
      return 0;
    };
    let optional = 0;
    for (let i = 0; i < kicks.length;) {
      let j = i + 1;
      while (j < kicks.length && kicks[j].t - kicks[j - 1].t < gap) j++;
      if (j - i > 1) {
        const run = kicks.slice(i, j);
        const order = run.map((n, k) => ({ n, k, s: strength(n) + (n.accent ? 0.5 : 0) })).sort((a, b) => b.s - a.s || a.k - b.k);
        const kept = []; // kept times, sorted
        for (const o of order) {
          const t = o.n.t;
          let lo = 0, hi = kept.length;
          while (lo < hi) { const m = (lo + hi) >> 1; if (kept[m] < t) lo = m + 1; else hi = m; }
          const clear = (lo === 0 || t - kept[lo - 1] >= gap - 1e-9) && (lo === kept.length || kept[lo] - t >= gap - 1e-9);
          if (clear) kept.splice(lo, 0, t);
          else { o.n.optional = true; optional++; }
        }
      }
      i = j;
    }
    return optional;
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

  // With no channel 10, guess which channel holds the drums: a track named like a drum part wins;
  // otherwise drums hit several sounds at once (kick + hat) far more often than other parts.
  function likeliestDrumChannel(midi, chans) {
    const drumName = /drum|perc|kit|batter|schlag/i;
    let best = null, bestScore = -1;
    for (const { ch } of chans) {
      const notes = midi.notes.filter(n => n.ch === ch);
      const tracks = new Set(notes.map(n => n.track));
      const named = midi.trackNames.some(tn => tracks.has(tn.track) && drumName.test(tn.text));
      let together = 0;
      for (let i = 0; i < notes.length; i++) {
        if ((i > 0 && notes[i - 1].tick === notes[i].tick) || (i + 1 < notes.length && notes[i + 1].tick === notes[i].tick)) together++;
      }
      const keys = new Set(notes.map(n => n.key));
      const kitLike = (keys.has(35) || keys.has(36)) && (keys.has(38) || keys.has(40)) ? 1 : 0;
      const score = (named ? 1000 : 0) + 100 * together / notes.length + 10 * kitLike;
      if (score > bestScore) { bestScore = score; best = ch; }
    }
    return best;
  }

  // Every note outside the drum part, with the instrument (GM program) and channel volume in force when it starts.
  // Channel 10 is always percussion, so it never goes into the backing.
  function backingNotes(midi, skip) {
    const progs = midi.programs || [], vols = midi.volumes || [];
    const out = [];
    const prog = new Array(16).fill(0), vol = new Array(16).fill(100);
    let pi = 0, vi = 0;
    for (const n of midi.notes) {   // notes are sorted by tick
      while (pi < progs.length && progs[pi].tick <= n.tick) { prog[progs[pi].ch] = progs[pi].prog; pi++; }
      while (vi < vols.length && vols[vi].tick <= n.tick) { vol[vols[vi].ch] = vols[vi].val; vi++; }
      if (n.ch === 9 || skip(n)) continue;
      out.push({ tick: n.tick, dur: n.dur, ch: n.ch, key: n.key, vel: n.vel, prog: prog[n.ch], vol: vol[n.ch] });
    }
    return out;
  }

  function fromMidiBytes(bytes, title, channel) {
    const midi = window.PocketMidi.readMidi(bytes);
    const chans = channelsIn(midi);
    if (!chans.length) throw new Error('This MIDI file has no notes.');
    let ch = channel;
    if (ch == null || !chans.some(c => c.ch === ch)) {
      ch = chans.some(c => c.ch === 9) ? 9 : likeliestDrumChannel(midi, chans);
    }
    const chart = buildChart({
      title, format: 'MIDI', division: midi.division, tempos: midi.tempos, timeSigs: midi.timeSigs, markers: midi.markers,
      notes: midi.notes.filter(n => n.ch === ch),
      backing: backingNotes(midi, n => n.ch === ch),
    });
    return { chart, sources: chans.map(c => ({ value: c.ch, label: `Channel ${c.ch + 1}${c.ch === 9 ? ' (drums)' : ''} · ${c.count} notes` })), selected: ch };
  }

  // ---------- Guitar Pro / MusicXML (via alphaTab) ----------
  function fromScoreBytes(bytes, fileTitle, trackIndex) {
    const at = window.alphaTab;
    if (!at) throw new Error('The Guitar Pro reader did not load.');
    const settings = new at.Settings();
    let score;
    try { score = at.importer.ScoreLoader.loadScoreFromBytes(new Uint8Array(bytes), settings); }
    catch (e) { throw new Error("it isn't a Guitar Pro or MusicXML file, or it is damaged."); }
    const drumTracks = score.tracks.filter(t => t.staves.some(s => s.isPercussion) || t.playbackInfo.primaryChannel === 9);
    if (!drumTracks.length) throw new Error('No drum track found in this file.');
    const track = drumTracks.find(t => t.index === trackIndex) || drumTracks[0];

    // Percussion tracks all play on channel 10, so move every other track to a spare channel
    // while generating; then the chosen track's notes are the only ones left on its channels.
    const spare = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15].filter(c => c !== track.playbackInfo.primaryChannel && c !== track.playbackInfo.secondaryChannel).pop();
    const saved = score.tracks.map(t => [t.playbackInfo.primaryChannel, t.playbackInfo.secondaryChannel]);
    for (const t of score.tracks) if (t !== track) { t.playbackInfo.primaryChannel = spare; t.playbackInfo.secondaryChannel = spare; }
    const mf = new at.midi.MidiFile();
    const handler = new at.midi.AlphaSynthMidiFileHandler(mf, true);
    const gen = new at.midi.MidiFileGenerator(score, settings, handler);
    try { gen.generate(); }
    finally { score.tracks.forEach((t, i) => { t.playbackInfo.primaryChannel = saved[i][0]; t.playbackInfo.secondaryChannel = saved[i][1]; }); }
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

    // The other tracks as a backing track: generate again with every track on its own channels.
    let backing = [];
    try {
      const mf2 = new at.midi.MidiFile();
      const h2 = new at.midi.AlphaSynthMidiFileHandler(mf2, true);
      new at.midi.MidiFileGenerator(score, settings, h2).generate();
      const full = window.PocketMidi.readMidi(mf2.toBinary());
      const d = (h2.tickShift || 0) - shift;
      backing = backingNotes(full, n => chans.has(n.ch)).map(n => Object.assign(n, { tick: n.tick - d }));
    } catch (e) { backing = []; }

    const title = [score.artist, score.title].filter(Boolean).join(' – ') || fileTitle;
    const chart = buildChart({
      title, format: 'Guitar Pro', division: midi.division, tempos: midi.tempos, timeSigs: midi.timeSigs, markers: [],
      notes: midi.notes.filter(n => chans.has(n.ch)), bars, backing,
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

  window.PocketChart = { buildChart, applyKit, fromMidiBytes, fromScoreBytes, makeDemo, leadInBars, trimLeadIn };
})();
