// Playback clock, look-ahead scheduler, metronome, synthesized drum sounds, and song-audio sync.
(function () {
  'use strict';

  const LOOKAHEAD = 0.15;   // seconds of audio scheduled ahead
  const TICK_MS = 25;

  class Engine {
    constructor() {
      this.ctx = null;
      this.chart = null;
      this.playing = false;
      this.pausedAt = 0;          // chart time while paused
      this.rate = 1;
      this.anchors = [];          // [{ctx, chart, countIn?}] piecewise mapping ctx time -> chart time
      this.cursor = 0;            // chart time up to which events are scheduled
      this.live = new Set();      // scheduled nodes (so we can stop them on seek)
      this.opts = {
        metronome: true, metroVol: 0.6, metroSub: 1,
        drums: true, drumVol: 0.7,
        backing: true, backingVol: 0.6,   // the MIDI file's other instruments
        backingHold: false,               // true while a recording is attached: the real song plays instead
        countInBars: 1, countInEachLoop: false,
        loop: false, loopStart: 0, loopEnd: 0,
        songVol: 0.9, songOffset: 0,   // seconds; song time = chart time + offset
        avLatency: 0,                  // seconds of extra output delay the browser doesn't report (Bluetooth)
      };
      this.onLoop = null;          // callback(passNumber) when a loop wraps
      this.loopPass = 0;
      this.song = null;            // HTMLAudioElement
      this.songGain = null;
      this._seekHold = 0;
      this._seekLead = 0.02;      // seconds the song lags after a seek; learned as it plays
      this._seekCheck = false;    // measure the lag at the end of the next hold
      this._timer = null;
      // SoundFont sounds: { font, rock, kit } or null for the built-in synth. sfDrums: drums use it too.
      this.sf = null;
      this.sfDrums = true;
    }

    // Use a parsed SoundFont (or null for the built-in synth). rock: guitars through an amp, picked bass,
    // punchier drums. kit: the drum kit's program number in the SoundFont.
    setSoundFont(font, o = {}) {
      this.sf = font ? { font, rock: !!o.rock, kit: o.kit || 0 } : null;
      if (o.drums != null) this.sfDrums = !!o.drums;
      this._applyStyle();
    }
    _applyStyle() {
      if (!this.ctx || !this.drumComp) return;
      const rock = !!(this.sf && this.sf.rock), c = this.drumComp;
      c.threshold.value = rock ? -20 : 0; c.ratio.value = rock ? 4 : 1;
      c.attack.value = 0.008; c.release.value = 0.12; c.knee.value = rock ? 6 : 0;
    }
    // Shared guitar amp for the rock sounds: a soft clipper with the fizz and mud filtered off.
    _amp() {
      if (this.ampIn) return this.ampIn;
      const ctx = this.ctx;
      const ws = ctx.createWaveShaper();
      const n = 1024, curve = new Float32Array(n), k = 3.5;
      for (let i = 0; i < n; i++) { const x = i * 2 / (n - 1) - 1; curve[i] = Math.tanh(k * x) / Math.tanh(k); }
      ws.curve = curve; ws.oversample = '2x';
      const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 90;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 5200;
      const out = ctx.createGain(); out.gain.value = 0.3;
      ws.connect(hp); hp.connect(lp); lp.connect(out); out.connect(this.backBus);
      const pre = ctx.createGain(); pre.gain.value = 2.2; pre.connect(ws);
      this.ampIn = pre;
      return pre;
    }

    // Play one key from the SoundFont. dur: seconds until the key is let go (null for a drum hit, which
    // rings out). Returns false when the SoundFont has nothing for it.
    _sfNote(when, dur, bank, prog, key, vel, mul, dest, held) {
      const SF = window.PocketSoundFont, font = this.sf.font, G = SF.G, tc = SF.tc;
      const zones = font.zonesFor(bank, prog, key, Math.max(1, Math.min(127, vel | 0)));
      if (!zones.length) return false;
      const ctx = this.ctx;
      const drum = dur == null;
      for (const { sample: s, gens: g } of zones) {
        const ends = this._voiceEnds.filter(e => e > when);
        if (ends.length >= MAX_VOICES * (drum ? 1.5 : 1)) { this._voiceEnds = ends; return true; }
        const buf = font.buffer(ctx, s);
        const root = g[G.rootKey] >= 0 ? g[G.rootKey] : (s.root > 127 ? 60 : s.root);
        const cents = (key - root) * g[G.scaleTuning] + (g[G.coarseTune] || 0) * 100 + (g[G.fineTune] || 0) + s.corr;
        const rate = Math.pow(2, cents / 1200);
        const src = ctx.createBufferSource(); src.buffer = buf;
        src.playbackRate.value = rate;
        const sr = buf.sampleRate, len = buf.length;
        const off = Math.max(0, Math.min(len - 1, (g[G.startOffs] || 0) + (g[G.startCoarse] || 0) * 32768));
        const ls = s.loopStart - s.start + (g[G.startLoopOffs] || 0) + (g[G.startLoopCoarse] || 0) * 32768;
        const le = s.loopEnd - s.start + (g[G.endLoopOffs] || 0) + (g[G.endLoopCoarse] || 0) * 32768;
        const loop = ((g[G.sampleModes] || 0) & 1) === 1 && le > ls + 8 && le <= len && ls >= 0;
        if (loop) { src.loop = true; src.loopStart = ls / sr; src.loopEnd = le / sr; }
        const natural = (len - off) / sr / rate;   // how long the sample lasts unlooped
        // Envelope (timecents -> seconds; sustain is an attenuation in centibels).
        const dl = tc(g[G.delayVol]), a = held ? 0.03 : Math.max(0.001, tc(g[G.attackVol])), h = tc(g[G.holdVol]);
        const dc = tc(g[G.decayVol]), sl = Math.pow(10, -Math.max(0, Math.min(1440, g[G.sustainVol] || 0)) / 200);
        const rel = Math.min(drum ? 2 : 1.2, Math.max(0.02, tc(g[G.releaseVol])));
        // SoundFonts made for E-mu cards expect only 40% of their attenuation.
        const peak = mul * Math.pow(10, -0.4 * Math.max(0, g[G.attenuation] || 0) / 200) * Math.pow(vel / 127, 2);
        let end;
        if (drum) end = when + Math.min(loop ? dl + a + h + Math.max(dc, 0.3) : natural, 4);
        else end = when + Math.min(dur, MAX_NOTE, loop ? Infinity : natural);
        const stopAt = (drum ? end : end + rel) + 0.02;
        ends.push(stopAt); this._voiceEnds = ends;
        const gn = ctx.createGain(), G1 = gn.gain;
        const t0 = when + dl;
        G1.setValueAtTime(0, when);
        if (t0 > when) G1.setValueAtTime(0, t0);
        if (end <= t0 + a) G1.linearRampToValueAtTime(peak * Math.max(0.05, (end - t0) / a), end);
        else {
          G1.linearRampToValueAtTime(held ? peak * sl : peak, t0 + a);
          if (t0 + a + h < end) G1.setValueAtTime(held ? peak * sl : peak, t0 + a + h);
          const dStart = t0 + a + h;
          if (dc > 0 && sl < 0.999 && dStart < end) {
            const dEnd = Math.min(end, dStart + dc);
            const k = (dEnd - dStart) / dc;   // share of the decay done before the key is let go
            G1.exponentialRampToValueAtTime(Math.max(1e-4, peak * Math.pow(Math.max(sl, 1e-4), k)), dEnd);
            if (end > dEnd) G1.setValueAtTime(Math.max(1e-4, peak * Math.pow(Math.max(sl, 1e-4), k)), end);
          } else if (dStart < end) G1.setValueAtTime(held ? peak * sl : peak, end);
        }
        if (!drum) G1.exponentialRampToValueAtTime(1e-4, end + rel);
        else if (end < when + natural - 0.01 || loop) G1.linearRampToValueAtTime(0, end);
        // Exclusive class: a new hit cuts off the last one in its class (closed hi-hat cuts the open one).
        const ex = g[G.exclusiveClass] || 0;
        if (ex) {
          const k = bank + ':' + ex, old = this._excl[k];
          if (old && old.until > when) {
            try { old.gain.cancelScheduledValues(when); old.gain.setValueAtTime(old.gain.value, when); old.gain.linearRampToValueAtTime(0, when + 0.03); old.src.stop(when + 0.04); } catch (e) { /* already done */ }
          }
          this._excl[k] = { gain: G1, src, until: stopAt };
        }
        let node = src;
        const fc = g[G.initialFc];
        if (fc < 13000) {
          const f = ctx.createBiquadFilter(); f.type = 'lowpass';
          f.frequency.value = Math.min(20000, 8.176 * Math.pow(2, fc / 1200));
          node.connect(f); node = f;
        }
        node.connect(gn);
        const pan = (g[G.pan] || 0) / 500;
        if (pan && ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, pan)); gn.connect(p); p.connect(dest); }
        else gn.connect(dest);
        src.start(when, off / sr); this._track(src, stopAt);
      }
      return true;
    }

    ensure() {
      if (this.ctx) return this.ctx;
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC({ latencyHint: 'interactive' });
      this.master = this.ctx.createGain(); this.master.connect(this.ctx.destination);
      this.metroBus = this.ctx.createGain(); this.metroBus.connect(this.master);
      // Drums go through a compressor, which only squeezes with the rock sounds (for punch).
      this.drumComp = this.ctx.createDynamicsCompressor(); this.drumComp.connect(this.master);
      this.drumBus = this.ctx.createGain(); this.drumBus.connect(this.drumComp);
      this._excl = {};              // SoundFont exclusive classes (an open hi-hat cut off by a closed one)
      this.backBus = this.ctx.createGain(); this.backBus.connect(this.master);
      this.backFx = {};             // one low-pass filter per instrument family, made when first needed
      this._voiceEnds = [];         // end times of backing notes in flight (to cap how many play at once)
      // Shared noise buffer for cymbals and snares
      const len = this.ctx.sampleRate * 2;
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const ch = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
      this.applyVolumes();
      this._applyStyle();
      if (this.song && !this.songGain) this._wireSong();
      return this.ctx;
    }

    applyVolumes() {
      if (!this.ctx) return;
      this.metroBus.gain.value = this.opts.metronome ? this.opts.metroVol : 0;
      this.drumBus.gain.value = this.opts.drums ? this.opts.drumVol : 0;
      this.backBus.gain.value = this._backingOn() ? this.opts.backingVol : 0;
      if (this.songGain) this.songGain.gain.value = this.opts.songVol;
      else if (this.song) this.song.volume = Math.min(1, this.opts.songVol);
    }

    _backingOn() { return !!(this.opts.backing && !this.opts.backingHold && this.chart && this.chart.backing && this.chart.backing.length); }
    // A recording is attached (or not): its own instruments play, so the MIDI backing steps aside.
    setBackingHold(v) {
      v = !!v;
      if (v === this.opts.backingHold) return;
      this.opts.backingHold = v;
      this._resumeHeld = true;
      this.applyVolumes();
    }

    // ---------- song audio ----------
    setSong(url) {
      if (this.song) { this.song.pause(); this.song.src = ''; }
      this.songGain = null;
      if (!url) { this.song = null; return; }
      const a = new Audio();
      a.src = url; a.preload = 'auto';
      a.preservesPitch = true; a.mozPreservesPitch = true; a.webkitPreservesPitch = true;
      this.song = a;
      if (this.ctx) this._wireSong();
    }
    _wireSong() {
      try {
        const src = this.ctx.createMediaElementSource(this.song);
        this.songGain = this.ctx.createGain();
        src.connect(this.songGain); this.songGain.connect(this.master);
      } catch (e) { this.songGain = null; }
      this.applyVolumes();
    }

    // ---------- clock ----------
    // How long sound takes from being scheduled to reaching your ears: what the browser reports, plus the
    // extra delay you set (Bluetooth speakers and headphones add a lot that browsers often don't report).
    reportedLatency() { return this.ctx ? (this.ctx.outputLatency || this.ctx.baseLatency || 0) : 0; }
    outLatency() { return this.ctx ? this.reportedLatency() + (this.opts.avLatency || 0) : 0; }

    chartTimeAtCtx(ct) {
      let a = this.anchors[0];
      for (let i = 1; i < this.anchors.length; i++) if (this.anchors[i].ctx <= ct) a = this.anchors[i]; else break;
      return a.chart + (ct - a.ctx) * a.rate;
    }
    currentRate() {
      if (!this.playing) return this.rate;
      const ct = this.ctx.currentTime;
      let a = this.anchors[0];
      for (const x of this.anchors) if (x.ctx <= ct) a = x;
      return a.rate;
    }
    // Time the listener is hearing right now (used for visuals).
    now() {
      if (!this.playing) return this.pausedAt;
      return this.chartTimeAtCtx(this.ctx.currentTime - this.outLatency());
    }
    // Earliest chart time you can be at. With a song attached whose intro comes before bar 1 (by the sync
    // map), that is where the song starts: negative chart time, where nothing plays until bar 1.
    minT() {
      if (!this.songLead || !this.chart) return 0;
      const m = this.songWarp().toChart(0);
      return isFinite(m) ? Math.min(0, m) : 0;
    }
    // The song's own lead-in: the last bar before bar 1 is counted 4 3 2 1 on the beat of bar 1's tempo.
    _lead() {
      if (!this.songLead || !this.chart || this.minT() >= -1e-3) return null;
      const b = this.chart.bars[0], beatLen = (b.end - b.t) / b.num;
      return { beats: b.num, beatLen, from: -b.num * beatLen };
    }
    // Countdown info for the visual count-in, or null. During a song's intro before bar 1 it gives
    // { wait: seconds until the drums } until the last bar, then the count like a count-in.
    countIn() {
      if (!this.playing) return null;
      const ct = this.ctx.currentTime - this.outLatency();
      let a = null;
      for (const x of this.anchors) if (x.ctx <= ct) a = x;
      // An anchor set this very moment (the chart following a video) is not heard yet: the one in force is still it.
      if (!a && this.anchors.length && !this.anchors[0].countIn) a = this.anchors[0];
      if (a && !a.countIn) {
        const L = this._lead(), t = this.chartTimeAtCtx(ct);
        if (!L || t >= 0) return null;
        if (t < L.from) return { wait: -t / Math.max(0.01, a.rate), remaining: 0, beats: L.beats, until: 0 };
        return { remaining: L.beats - Math.floor((t - L.from) / L.beatLen), beats: L.beats, until: 0, lead: true };
      }
      if (!a || !a.countIn) return null;
      const t = this.chartTimeAtCtx(ct);
      if (t >= a.countIn.until) return null;
      const beat = Math.floor((t - a.countIn.from) / a.countIn.beatLen);
      return { remaining: a.countIn.beats - beat, beats: a.countIn.beats, until: a.countIn.until };
    }

    // Count-in clicks sit on the song's beat grid: when starting between beats (after a pause),
    // the last click falls one beat before the next beat of the song, so the pulse carries on unbroken.
    _countInFor(start) {
      if (!this.chart || !this.opts.countInBars) return null;
      // Starting inside a song's intro: the song's own lead-in counts you in instead.
      if (this.songLead && start < -1e-3) return null;
      const bar = this.chart.barAt(start);
      const beatLen = 60 / bar.bpm * 4 / bar.den;
      const beats = bar.num * this.opts.countInBars;
      let next = start;
      for (const b of rangeOf(this.chart.beats, start - 1e-6, start + beatLen * 2)) { next = b.t; break; }
      if (next - start > beatLen) next = start; // no beat nearby: count straight in
      return { beats, beatLen, until: start, from: next - beats * beatLen };
    }
    // The count-in of the anchor in force at chart time ch, if it has not finished yet.
    _liveCountIn(ch) {
      const a = this.anchors[this.anchors.length - 1];
      return a && a.countIn && ch < a.countIn.until ? a.countIn : null;
    }

    play(from) {
      this.ensure();
      if (this.ctx.state === 'suspended') this.ctx.resume();
      if (from == null) from = this.pausedAt;
      this._stopLive();
      const ci = this._countInFor(from);
      const t0 = this.ctx.currentTime + 0.06;
      const chartStart = ci ? ci.from : from;
      this.anchors = [{ ctx: t0, chart: chartStart, countIn: ci, rate: this.rate }];
      this.cursor = chartStart;
      this.loopPass = 0;
      this.playing = true;
      clearInterval(this._timer);
      this._timer = setInterval(() => this._schedule(), TICK_MS);
      this._schedule();
    }

    // Start with no count-in so that chart time `chart` falls on context time `atCtx` (which may be
    // slightly in the past, e.g. a tap that has already happened). Used when an external player sets the clock.
    startAt(atCtx, chart) {
      this.ensure();
      this._stopLive();
      this.anchors = [{ ctx: atCtx, chart, rate: this.rate }];
      this.cursor = Math.max(chart, this.chartTimeAtCtx(this.ctx.currentTime));
      this.loopPass = 0;
      this.playing = true;
      clearInterval(this._timer);
      this._timer = setInterval(() => this._schedule(), TICK_MS);
      this._schedule();
    }

    // Move the running chart back by d seconds (forward if d < 0) without stopping it.
    shift(d) {
      if (!this.playing) { this.pausedAt = Math.max(this.minT(), this.pausedAt - d); return; }
      const ct = this.ctx.currentTime;
      const ch = this.chartTimeAtCtx(ct) - d;
      const ci = this._liveCountIn(ch);
      this._stopLive();
      this.anchors = [{ ctx: ct, chart: ch, countIn: ci, rate: this.currentRate() }];
      this.cursor = ch;
    }

    pause() {
      if (!this.playing) return;
      // Pausing during a count-in keeps the start point instead of moving back into the bars before it.
      const ci = this.countIn();
      // (A song's intro is real song time, so pausing there stays put.)
      this.pausedAt = ci && ci.wait == null && !ci.lead ? ci.until : Math.max(this.minT(), this.now());
      this.playing = false;
      clearInterval(this._timer);
      this._stopLive();
      if (this.song) this.song.pause();
    }

    seek(t) {
      t = Math.max(this.minT(), Math.min(t, this.chart ? this.chart.duration : t));
      if (this.playing) this.play(t); else this.pausedAt = t;
    }

    setRate(r) {
      if (this.playing) {
        const ct = this.ctx.currentTime;
        const ch = this.chartTimeAtCtx(ct);
        const ci = this._liveCountIn(ch);
        this.rate = r;
        this._stopLive();
        this.anchors = [{ ctx: ct, chart: ch, countIn: ci, rate: r }];
        this.cursor = ch;
      } else this.rate = r;
      if (this.song) this.song.playbackRate = r;
    }

    // ---------- scheduler ----------
    _schedule() {
      if (!this.playing || !this.chart) return;
      const ctx = this.ctx;
      const horizon = ctx.currentTime + LOOKAHEAD;
      let guard = 0;
      while (guard++ < 8) {
        const last = this.anchors[this.anchors.length - 1];
        const endChart = last.chart + (horizon - last.ctx) * last.rate;
        if (this.cursor >= endChart) break;
        const o = this.opts;
        let to = endChart, wrap = false;
        if (o.loop && o.loopEnd > o.loopStart && this.cursor < o.loopEnd && endChart >= o.loopEnd) { to = o.loopEnd; wrap = true; }
        this._emit(this.cursor, to, last);
        this.cursor = to;
        if (!wrap) break;
        // Loop wrap: start a new anchor exactly where the loop ends.
        const wrapCtx = last.ctx + (o.loopEnd - last.chart) / last.rate;
        this.loopPass++;
        // The app may return a new speed for the next pass (speed trainer).
        const nr = this.onLoop ? this.onLoop(this.loopPass, wrapCtx) : null;
        if (nr) this.rate = nr;
        const ci = o.countInEachLoop ? this._countInFor(o.loopStart) : null;
        const start = ci ? ci.from : o.loopStart;
        this.anchors.push({ ctx: wrapCtx, chart: start, countIn: ci, rate: this.rate });
        this._resumeHeld = true;   // notes held across the loop start come back in on the next pass
        if (this.anchors.length > 6) this.anchors.splice(0, this.anchors.length - 6);
        this.cursor = start;
      }
    }

    _emit(from, to, anchor) {
      const at = (t) => anchor.ctx + (t - anchor.chart) / anchor.rate;
      const c = this.chart;
      // Count-in clicks
      const ci = anchor.countIn;
      if (ci) {
        for (let k = 0; k < ci.beats; k++) {
          const t = ci.from + k * ci.beatLen;
          if (t >= from && t < to) this._click(at(t), k % (ci.beats / this.opts.countInBars) === 0, true);
        }
      }
      // A song's intro before bar 1: click its last bar on the beat, if the metronome is on.
      const L = !ci && from < 0 && this.opts.metronome ? this._lead() : null;
      if (L) for (let k = 0; k < L.beats; k++) {
        const t = L.from + k * L.beatLen;
        if (t >= from && t < to) this._click(at(t), k === 0, false);
      }
      // Nothing from the chart plays during a count-in.
      if (ci && from < ci.until) from = Math.min(to, ci.until);
      if (from >= to) return;
      // Metronome
      if (this.opts.metronome) {
        const sub = this.opts.metroSub > 1 ? this.opts.metroSub : 1;
        // Start one beat early: that beat's subdivisions can fall inside this window.
        let i = firstIndex(c.beats, from);
        if (sub > 1 && i > 0) i--;
        for (; i < c.beats.length && c.beats[i].t < to; i++) {
          const b = c.beats[i];
          if (b.t >= from) this._click(at(b.t), b.down, false);
          if (sub > 1) {
            const next = c.beats[i + 1];
            const len = next && next.bar === b.bar ? next.t - b.t : (c.bars[b.bar].end - c.bars[b.bar].t) / c.bars[b.bar].num;
            for (let s = 1; s < sub; s++) {
              const st = b.t + len * s / sub;
              if (st >= from && st < to) this._click(at(st), false, false, true);
            }
          }
        }
      }
      // Drum sounds
      if (this.opts.drums) for (const n of rangeOf(c.notes, from, to)) this._drum(at(n.t), n);
      // Backing track: the MIDI file's other instruments.
      if (this._backingOn()) {
        const o = this.opts, B = c.backing;
        const endOf = (n) => (o.loop && o.loopEnd > o.loopStart && n.t < o.loopEnd ? Math.min(n.end, o.loopEnd) : n.end);
        // After a start, seek or speed change, notes that began earlier and are still held come back in.
        if (this._resumeHeld) {
          for (let i = firstIndex(B, from - MAX_NOTE), stop = firstIndex(B, from); i < stop; i++) {
            const n = B[i], e = endOf(n);
            if (e - from > 0.12) this._voice(at(from), (e - from) / anchor.rate, n, true);
          }
        }
        for (const n of rangeOf(B, from, to)) this._voice(at(n.t), (endOf(n) - n.t) / anchor.rate, n);
      }
      this._resumeHeld = false;
    }

    _track(node, stopAt) {
      this.live.add(node);
      node.onended = () => this.live.delete(node);
      node.stop(stopAt);
    }
    _stopLive() {
      for (const n of this.live) { try { n.stop(); } catch (e) { /* already stopped */ } }
      this.live.clear();
      this._voiceEnds = [];
      this._excl = {};
      this._resumeHeld = true;
    }

    // One backing note: a simple synth voice shaped like the note's General MIDI instrument family.
    // held: the note started before this point (after a seek), so it comes in softly with no attack.
    _voice(when, dur, n, held) {
      if (this.sf) {
        if (((n.prog | 0) >> 3) === 15) return;   // sound effects: skipped
        let prog = n.prog | 0, dest = this.backBus;
        if (this.sf.rock) {
          // Rock: clean electric guitars get overdrive, fingered or fretless bass gets a pick, and the
          // driven guitars go through the amp.
          if (prog >= 26 && prog <= 28) prog = 29;
          else if (prog === 32 || prog === 33 || prog === 35) prog = 34;
          if (prog === 29 || prog === 30) dest = this._amp();
        }
        const mul = 0.55 * Math.min(1, (n.vol == null ? 100 : n.vol) / 100);
        if (this._sfNote(when, Math.max(0.04, dur), 0, prog, n.key, n.vel, mul, dest, held)) return;
      }
      const v = voiceFor(n.prog);
      if (!v) return;
      const ctx = this.ctx;
      dur = Math.min(Math.max(dur, 0.04), MAX_NOTE);
      const ends = this._voiceEnds.filter(e => e > when);
      if (ends.length >= MAX_VOICES) { this._voiceEnds = ends; return; }   // too many at once: drop it (keeps phones smooth)
      const end = when + dur, stopAt = end + v.r + 0.02;
      ends.push(stopAt); this._voiceEnds = ends;
      let fx = this.backFx[v.name];
      if (!fx) {
        fx = this.backFx[v.name] = ctx.createBiquadFilter();
        fx.type = 'lowpass'; fx.frequency.value = v.cut; fx.Q.value = 0.7;
        fx.connect(this.backBus);
      }
      const peak = 0.2 * v.gain * Math.pow(Math.max(1, n.vel) / 127, 1.4) * Math.min(1, (n.vol == null ? 100 : n.vol) / 100);
      const g = ctx.createGain();
      const a = held ? 0.03 : v.a;
      const sus = Math.max(1e-4, peak * v.s);
      g.gain.setValueAtTime(0, when);
      if (dur <= a) {
        g.gain.linearRampToValueAtTime(peak * dur / a, end);
      } else {
        g.gain.linearRampToValueAtTime(held ? sus : peak, when + a);
        // Decay toward the sustain level; a short note is released part way down.
        const dEnd = Math.min(end, when + a + v.d);
        const lvl = held ? sus : Math.max(1e-4, sus + (peak - sus) * (1 - (dEnd - when - a) / v.d));
        g.gain.exponentialRampToValueAtTime(lvl, dEnd);
        if (end > dEnd) g.gain.setValueAtTime(lvl, end);
      }
      g.gain.exponentialRampToValueAtTime(1e-4, end + v.r);
      g.connect(fx);
      const f = 440 * Math.pow(2, (n.key - 69) / 12);
      for (const dt of v.detune) {
        const o = ctx.createOscillator(); o.type = v.wave;
        o.frequency.value = f * (1 + dt);
        o.connect(g); o.start(when); this._track(o, stopAt);
      }
    }

    _click(when, accent, countIn, sub) {
      const ctx = this.ctx;
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine';
      o.frequency.value = accent ? 1760 : sub ? 990 : 1320;
      const vol = (sub ? 0.35 : accent ? 1 : 0.7) * (countIn ? 1.1 : 1);
      g.gain.setValueAtTime(0, when);
      g.gain.linearRampToValueAtTime(vol, when + 0.002);
      g.gain.exponentialRampToValueAtTime(0.001, when + 0.05);
      o.connect(g);
      // Count-in always sounds, even with the metronome off.
      g.connect(countIn ? this.master : this.metroBus);
      o.start(when); this._track(o, when + 0.06);
    }

    _noise(when, dur, hp, bp, vol, q = 0.8) {
      const ctx = this.ctx;
      const src = ctx.createBufferSource(); src.buffer = this.noise;
      const f1 = ctx.createBiquadFilter(); f1.type = 'highpass'; f1.frequency.value = hp;
      const g = ctx.createGain();
      g.gain.setValueAtTime(vol, when);
      g.gain.exponentialRampToValueAtTime(0.001, when + dur);
      let node = src; node.connect(f1); node = f1;
      if (bp) { const f2 = ctx.createBiquadFilter(); f2.type = 'bandpass'; f2.frequency.value = bp; f2.Q.value = q; node.connect(f2); node = f2; }
      node.connect(g); g.connect(this.drumBus);
      src.start(when, Math.random() * 1.5); this._track(src, when + dur + 0.02);
    }
    _tone(when, f0, f1, dur, vol, type = 'sine') {
      const ctx = this.ctx;
      const o = ctx.createOscillator(); o.type = type;
      const g = ctx.createGain();
      o.frequency.setValueAtTime(f0, when);
      o.frequency.exponentialRampToValueAtTime(f1, when + dur * 0.6);
      g.gain.setValueAtTime(vol, when);
      g.gain.exponentialRampToValueAtTime(0.001, when + dur);
      o.connect(g); g.connect(this.drumBus);
      o.start(when); this._track(o, when + dur + 0.02);
    }

    _drum(when, n) {
      if (this.sf && this.sfDrums && n.key != null) {
        const vel = Math.max(20, n.vel) * (n.optional ? 0.6 : 1);
        if (this._sfNote(when, null, 128, this.sf.kit, n.key, vel, 1.4, this.drumBus, false)) return;
      }
      const v = Math.max(0.15, n.vel / 127) * (n.optional ? 0.45 : 1);
      switch (n.lane) {
        case 'kick': this._tone(when, 140, 45, 0.32, 1.1 * v); this._noise(when, 0.012, 1500, 0, 0.25 * v); break;
        case 'snare':
          if (n.style === 'rim') { this._tone(when, 1700, 1500, 0.05, 0.5 * v, 'triangle'); break; }
          this._tone(when, 220, 160, 0.12, 0.5 * v, 'triangle'); this._noise(when, 0.2, 1200, 0, 0.7 * v); break;
        case 'tom1': this._tone(when, 260, 170, 0.35, 0.9 * v); break;
        case 'tom2': this._tone(when, 200, 130, 0.38, 0.9 * v); break;
        case 'floor': this._tone(when, 140, 90, 0.45, 1 * v); break;
        case 'hh':
          if (n.style === 'open') this._noise(when, 0.4, 7000, 0, 0.35 * v);
          else if (n.style === 'pedal') this._noise(when, 0.05, 6000, 0, 0.25 * v);
          else this._noise(when, 0.06, 8000, 0, 0.4 * v);
          break;
        case 'ride':
          if (n.style === 'bell' || n.style === 'cowbell') { this._tone(when, 820, 800, 0.5, 0.25 * v, 'square'); }
          else { this._noise(when, 0.5, 6000, 9000, 0.35 * v, 0.6); this._tone(when, 540, 530, 0.3, 0.06 * v); }
          break;
        case 'crash': case 'crash2':
          if (n.style === 'splash') this._noise(when, 0.5, 5000, 0, 0.45 * v);
          else if (n.style === 'china') this._noise(when, 1.0, 2500, 4000, 0.55 * v, 0.5);
          else this._noise(when, 1.4, 4000, 0, 0.5 * v);
          break;
      }
    }

    // How chart time maps to song time: the app's sync map if set, else chart time + offset.
    songWarp() {
      if (this.warp) return this.warp;
      const off = this.opts.songOffset;
      return { toSong: (c) => c + off, toChart: (s) => s - off, slopeAt: () => 1, points: [], off };
    }

    // Steer the running chart toward chart time `target`, advancing at `rate` chart-seconds per second,
    // for when something else is the clock (a YouTube video, an external player). Small errors are
    // eased out by running up to 3% fast or slow; bigger ones (over `jump` seconds) move the chart at once.
    // Returns true when it jumped.
    follow(target, rate, jump = 0.08) {
      if (!this.playing || !isFinite(target)) return false;
      const ct = this.ctx.currentTime;
      const last = this.anchors[this.anchors.length - 1];
      if (last.ctx > ct) return false;                                  // a loop wrap is queued: let it happen
      const cur = this.chartTimeAtCtx(ct);
      if (last.countIn && cur < last.countIn.until) return false;      // leave the count-in alone
      const e = cur - target;
      if (Math.abs(e) > jump) {
        if (Math.abs(e) > 0.5) { this._stopLive(); this.cursor = target; }   // a real move: start scheduling afresh
        else this.cursor = Math.max(this.cursor, target);                   // a small step: don't play notes twice
        this.anchors = [{ ctx: ct, chart: target, rate }];
        return true;
      }
      const adj = Math.max(-0.03, Math.min(0.03, e));
      this.anchors = [{ ctx: ct, chart: cur, rate: rate * (1 - adj) }];
      return false;
    }

    // ---------- song sync (call every animation frame) ----------
    syncSong(active = true) {
      const a = this.song;
      if (!a) return;
      if (!active) { if (!a.paused) a.pause(); return; }
      if (!a.duration || isNaN(a.duration)) return;
      if (!this.playing) { if (!a.paused) a.pause(); return; }
      const w = this.songWarp();
      const chart = this.chartTimeAtCtx(this.ctx.currentTime);
      const want = w.toSong(chart);
      // The song runs at the chart's speed times the warp's stretch (a recording a bit slower or faster than the chart).
      const rate = this.currentRate() * w.slopeAt(chart);
      if (want < 0 || want >= a.duration) { if (!a.paused) a.pause(); return; }
      if (Math.abs(a.playbackRate - rate) > 1e-4) a.playbackRate = rate;
      const nowMs = performance.now();
      if (a.paused) {
        if (nowMs < this._seekHold) return;
        a.currentTime = want + this._seekLead * rate; a.play().catch(() => {});
        this._seekHold = nowMs + 400; this._seekCheck = true;
        return;
      }
      if (nowMs < this._seekHold) return;
      const err = a.currentTime - want; // negative: the song is behind
      if (this._seekCheck) {
        // Learn how late a seek lands on this browser and file, so the next one aims ahead by that much.
        this._seekCheck = false;
        if (Math.abs(err) < 0.5) this._seekLead = Math.max(0, Math.min(0.4, this._seekLead - err / rate));
      }
      if (Math.abs(err) > 0.06) {
        a.currentTime = want + this._seekLead * rate;
        this._seekHold = nowMs + 400; this._seekCheck = true;
      }
    }
  }

  // ---------- backing synth voices ----------
  const MAX_NOTE = 12;     // seconds: longer held notes are cut here
  const MAX_VOICES = 40;   // backing notes sounding at once
  // a: attack, d: decay, s: sustain level (share of peak), r: release, cut: low-pass Hz; detune: one oscillator per entry.
  const V = (name, wave, a, d, s, r, cut, gain, detune = [0]) => ({ name, wave, a, d, s, r, cut, gain, detune });
  const FAMILIES = [
    V('piano', 'triangle', 0.004, 0.8, 0.2, 0.25, 3500, 1),          // 0-7 pianos
    V('chrom', 'sine', 0.002, 0.6, 0.0, 0.3, 6000, 0.9),             // 8-15 bells, mallets
    V('organ', 'square', 0.01, 0.1, 0.85, 0.08, 2000, 0.45),         // 16-23 organs
    V('guitar', 'sawtooth', 0.003, 0.6, 0.25, 0.12, 2200, 0.55),     // 24-31 guitars (29-30 below)
    V('bass', 'triangle', 0.004, 0.5, 0.55, 0.08, 900, 1.5),         // 32-39 basses
    V('strings', 'sawtooth', 0.1, 0.3, 0.8, 0.3, 1800, 0.35, [-0.003, 0.003]),  // 40-47 strings
    V('strings', 'sawtooth', 0.1, 0.3, 0.8, 0.3, 1800, 0.35, [-0.003, 0.003]),  // 48-55 ensembles, choirs
    V('brass', 'sawtooth', 0.03, 0.2, 0.7, 0.1, 2500, 0.4),          // 56-63 brass
    V('reed', 'square', 0.03, 0.2, 0.7, 0.1, 2000, 0.35),            // 64-71 reeds
    V('pipe', 'sine', 0.04, 0.2, 0.8, 0.15, 5000, 0.8),              // 72-79 flutes
    V('lead', 'square', 0.005, 0.2, 0.7, 0.1, 3000, 0.35),           // 80-87 synth leads
    V('pad', 'sawtooth', 0.25, 0.5, 0.7, 0.5, 1400, 0.3, [-0.004, 0.004]),      // 88-95 synth pads
    V('pad', 'sawtooth', 0.25, 0.5, 0.7, 0.5, 1400, 0.3, [-0.004, 0.004]),      // 96-103 synth effects
    V('guitar', 'sawtooth', 0.003, 0.6, 0.25, 0.12, 2200, 0.55),     // 104-111 sitar, banjo...
    V('chrom', 'sine', 0.002, 0.6, 0.0, 0.3, 6000, 0.9),             // 112-119 percussive
    null,                                                             // 120-127 sound effects: skipped
  ];
  const DIST = V('dist', 'sawtooth', 0.004, 0.3, 0.75, 0.1, 2800, 0.4, [-0.006, 0.006]);   // overdrive / distortion guitar
  function voiceFor(prog) {
    prog = prog | 0;
    if (prog === 29 || prog === 30) return DIST;
    return FAMILIES[(prog >> 3) & 15];
  }

  // Index of the first item with .t >= from
  function firstIndex(arr, from) {
    let lo = 0, hi = arr.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m].t < from) lo = m + 1; else hi = m; }
    return lo;
  }
  // Items with .t in [from, to)
  function* rangeOf(arr, from, to) {
    for (let i = firstIndex(arr, from); i < arr.length && arr[i].t < to; i++) yield arr[i];
  }

  // Sync map: a piecewise-linear warp between chart time and song time, built from sync points
  // [{ c: chart seconds, s: song seconds }], plus a fine offset (seconds) on top.
  // No points: song = chart + offset. One point: a plain offset. Two or more: each stretch between points
  // gets its own tempo ratio; before the first and after the last, the nearest stretch's ratio carries on.
  function makeWarp(points, off = 0) {
    const P = (points || []).filter(p => isFinite(p.c) && isFinite(p.s)).slice().sort((a, b) => a.c - b.c);
    const n = P.length;
    const k = [];
    for (let i = 0; i + 1 < n; i++) k.push((P[i + 1].s - P[i].s) / (P[i + 1].c - P[i].c));
    const seg = (x, key) => {   // index of the stretch that covers x (on the chart or song axis)
      if (n < 3) return 0;
      let i = 0;
      while (i < n - 2 && x >= P[i + 1][key]) i++;
      return i;
    };
    const base = (c) => {
      if (!n) return c;
      if (n === 1) return c + (P[0].s - P[0].c);
      const i = seg(c, 'c'); return P[i].s + (c - P[i].c) * k[i];
    };
    const inv = (s) => {
      if (!n) return s;
      if (n === 1) return s - (P[0].s - P[0].c);
      const i = seg(s, 's'); return P[i].c + (s - P[i].s) / k[i];
    };
    const slopeAt = (c) => (n < 2 ? 1 : k[seg(c, 'c')]);
    return { toSong: (c) => base(c) + off, toChart: (s) => inv(s - off), slopeAt, base, points: P, off, ratio: n < 2 ? 1 : (P[n - 1].s - P[0].s) / (P[n - 1].c - P[0].c) };
  }
  // Points must run forward in both chart and song time, at a sane tempo ratio.
  function warpOk(points) {
    const P = points.slice().sort((a, b) => a.c - b.c);
    for (let i = 0; i + 1 < P.length; i++) {
      const dc = P[i + 1].c - P[i].c, ds = P[i + 1].s - P[i].s;
      if (dc <= 0.05 || ds <= 0.05) return false;
      const r = ds / dc;
      if (r < 0.5 || r > 2) return false;
    }
    return true;
  }

  // Fit a steady beat to taps (song seconds). Taps may skip a beat. Returns { a, b, sd, idx } with
  // tap i on beat idx[i] at song time a + b * idx[i] (b: seconds per beat), sd the taps' spread, or null.
  function fitBeats(taps) {
    const s = taps.slice().sort((x, y) => x - y);
    if (s.length < 4) return null;
    const d = s.slice(1).map((x, i) => x - s[i]).filter(x => x > 0.12).sort((x, y) => x - y);
    if (d.length < 3) return null;
    let b = d[d.length >> 1], a = s[0], idx = [];
    for (let pass = 0; pass < 3; pass++) {
      idx = s.map(x => Math.round((x - a) / b));
      const n = s.length, mi = idx.reduce((p, q) => p + q, 0) / n, ms = s.reduce((p, q) => p + q, 0) / n;
      let num = 0, den = 0;
      for (let i = 0; i < n; i++) { num += (idx[i] - mi) * (s[i] - ms); den += (idx[i] - mi) ** 2; }
      if (!(den > 0)) return null;
      b = num / den; a = ms - b * mi;
    }
    const res = s.map((x, i) => x - (a + b * idx[i]));
    const sd = Math.sqrt(res.reduce((p, q) => p + q * q, 0) / res.length);
    return { a, b, sd, idx, n: s.length };
  }
  // Sync points that make the chart's beats land on a tapped beat (fitBeats result) from the first to the
  // last whole bar the taps cover. Taps on every other beat (or twice a beat) are recognised.
  // Returns { points: [{c, s}] (song times include the offset), songBpm, chartBpm } or null.
  function tempoFromTaps(fit, chart, warp) {
    if (!fit) return null;
    const beats = chart.beats;
    const c0 = warp.toChart(fit.a);
    let j0 = 0;
    for (let j = 0; j < beats.length; j++) if (Math.abs(beats[j].t - c0) < Math.abs(beats[j0].t - c0)) j0 = j;
    const chartLen = (beats[j0 + 1] ? beats[j0 + 1].t - beats[j0].t : 0.5);
    let per = fit.b, mul = 1;
    const r = chartLen * warp.slopeAt(beats[j0].t) / per;     // chart beat / tapped beat, in song time
    if (r > 1.6 && r < 2.5) mul = 2;                            // tapped twice a beat (8ths)
    else if (r > 0.4 && r < 0.62) mul = 0.5;                    // tapped every other beat
    const beat = per * mul;                                     // song seconds per chart beat
    const last = Math.max(...fit.idx) * (1 / mul);
    const songOf = (j) => fit.a + beat * (j - j0);
    let first = null, end = null;
    for (let j = j0; j < beats.length && j <= j0 + last + 1e-6; j++) if (beats[j].down) { if (first == null) first = j; end = j; }
    const songBpm = 60 / beat;
    // Phase: how far the tapped beat sits from the chart's beat, at the middle of the taps (within half a beat).
    const sMid = fit.a + fit.b * Math.round(Math.max(...fit.idx) / 2), cMid = warp.toChart(sMid);
    let jm = j0;
    for (let j = 0; j < beats.length; j++) if (Math.abs(beats[j].t - cMid) < Math.abs(beats[jm].t - cMid)) jm = j;
    const phase = sMid - warp.toSong(beats[jm].t);
    const chartBpm = chart.bpmAt(beats[j0].t);
    // Lock point: the bar line nearest the middle of the taps, at the song time the taps put it.
    // One point, not two: a tempo measured over a few bars is off by a fraction of a percent, and
    // carried across a whole song that adds up to a bar. The tempo comes from the distance to other points.
    // Which chart beat the middle tap is on: when the map is already a fraction of a beat out there, ask the
    // nearest existing point instead, run forward at the tempo you tapped (much closer over a few bars).
    let cGuess = cMid, near = null;
    for (const p of warp.points || []) if (!near || Math.abs(p.c - cMid) < Math.abs(near.c - cMid)) near = p;
    if (near) cGuess = near.c + (sMid - warp.toSong(near.c)) * chartLen / beat;
    let jL = j0;
    for (let j = 0; j < beats.length; j++) if (Math.abs(beats[j].t - cGuess) < Math.abs(beats[jL].t - cGuess)) jL = j;
    let jd = null;
    for (let j = Math.max(0, jL - 8); j < Math.min(beats.length, jL + 9); j++) if (beats[j].down && (jd == null || Math.abs(j - jL) < Math.abs(jd - jL))) jd = j;
    const lock = jd == null ? null : { c: beats[jd].t, s: sMid + beat * (jd - jL) };
    if (first == null || end === first) return { points: null, lock, songBpm, chartBpm, phase };
    return { points: [{ c: beats[first].t, s: songOf(first) }, { c: beats[end].t, s: songOf(end) }], lock, songBpm, chartBpm, phase };
  }

  // Audio delay calibration. Clicks are scheduled every `interval` seconds from ctx time t0; taps (ctx times)
  // land when each click is heard. The delay is found from where the taps fall between clicks, so it works
  // whichever click a tap belongs to, as long as the delay is under 0.9 of an interval (it can be a bit early too).
  // Returns { delay, sd, n } in seconds (sd: how uneven the taps were), or null with fewer than `min` taps.
  function fitTapDelay(taps, t0, interval, min = 6) {
    const I = interval;
    const wrap = (x) => { x = ((x % I) + I) % I; return x >= I / 2 ? x - I : x; };
    const ph = taps.filter(Number.isFinite).map(t => t - t0);
    if (ph.length < min) return null;
    let sx = 0, sy = 0;
    for (const p of ph) { const a = 2 * Math.PI * p / I; sx += Math.cos(a); sy += Math.sin(a); }
    const mean = (Math.atan2(sy, sx) / (2 * Math.PI)) * I;
    const med = (xs) => { const v = xs.slice().sort((a, b) => a - b), m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
    let res = ph.map(p => wrap(p - mean));
    const c = med(res);
    // Drop stray taps (more than 120 ms off the rest), then measure again.
    const kept = res.filter(r => Math.abs(r - c) <= 0.12);
    if (kept.length < min) return null;
    res = kept;
    let delay = mean + med(res);
    while (delay >= 0.9 * I) delay -= I;
    while (delay < -0.1 * I) delay += I;
    const r0 = med(res), sd = Math.sqrt(res.reduce((a, r) => a + (r - r0) * (r - r0), 0) / res.length);
    return { delay, sd, n: res.length };
  }

  window.PocketAudio = { Engine, rangeOf, makeWarp, warpOk, fitBeats, tempoFromTaps, fitTapDelay };
})();
