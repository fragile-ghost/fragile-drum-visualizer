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
        countInBars: 1, countInEachLoop: false,
        loop: false, loopStart: 0, loopEnd: 0,
        songVol: 0.9, songOffset: 0,   // seconds; song time = chart time + offset
      };
      this.onLoop = null;          // callback(passNumber) when a loop wraps
      this.loopPass = 0;
      this.song = null;            // HTMLAudioElement
      this.songGain = null;
      this._seekHold = 0;
      this._timer = null;
    }

    ensure() {
      if (this.ctx) return this.ctx;
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC({ latencyHint: 'interactive' });
      this.master = this.ctx.createGain(); this.master.connect(this.ctx.destination);
      this.metroBus = this.ctx.createGain(); this.metroBus.connect(this.master);
      this.drumBus = this.ctx.createGain(); this.drumBus.connect(this.master);
      // Shared noise buffer for cymbals and snares
      const len = this.ctx.sampleRate * 2;
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const ch = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
      this.applyVolumes();
      if (this.song && !this.songGain) this._wireSong();
      return this.ctx;
    }

    applyVolumes() {
      if (!this.ctx) return;
      this.metroBus.gain.value = this.opts.metronome ? this.opts.metroVol : 0;
      this.drumBus.gain.value = this.opts.drums ? this.opts.drumVol : 0;
      if (this.songGain) this.songGain.gain.value = this.opts.songVol;
      else if (this.song) this.song.volume = Math.min(1, this.opts.songVol);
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
    outLatency() { return this.ctx ? (this.ctx.outputLatency || this.ctx.baseLatency || 0) : 0; }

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
    // Countdown info for the visual count-in, or null.
    countIn() {
      if (!this.playing) return null;
      const ct = this.ctx.currentTime - this.outLatency();
      let a = null;
      for (const x of this.anchors) if (x.ctx <= ct) a = x;
      if (!a || !a.countIn) return null;
      const t = this.chartTimeAtCtx(ct);
      if (t >= a.countIn.until) return null;
      const beat = Math.floor((t - a.chart) / a.countIn.beatLen);
      return { remaining: a.countIn.beats - beat, beats: a.countIn.beats, until: a.countIn.until };
    }

    _countInFor(start) {
      if (!this.chart || !this.opts.countInBars) return null;
      const bar = this.chart.barAt(start);
      const beatLen = 60 / bar.bpm * 4 / bar.den;
      const beats = bar.num * this.opts.countInBars;
      return { beats, beatLen, until: start, from: start - beats * beatLen };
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
      if (!this.playing) { this.pausedAt = Math.max(0, this.pausedAt - d); return; }
      const ct = this.ctx.currentTime;
      const ch = this.chartTimeAtCtx(ct) - d;
      this._stopLive();
      this.anchors = [{ ctx: ct, chart: ch, rate: this.currentRate() }];
      this.cursor = ch;
    }

    pause() {
      if (!this.playing) return;
      this.pausedAt = Math.max(0, this.now());
      this.playing = false;
      clearInterval(this._timer);
      this._stopLive();
      if (this.song) this.song.pause();
    }

    seek(t) {
      t = Math.max(0, Math.min(t, this.chart ? this.chart.duration : t));
      if (this.playing) this.play(t); else this.pausedAt = t;
    }

    setRate(r) {
      if (this.playing) {
        const ct = this.ctx.currentTime;
        const ch = this.chartTimeAtCtx(ct);
        this.rate = r;
        this._stopLive();
        this.anchors = [{ ctx: ct, chart: ch, rate: r }];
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
      // Nothing from the chart plays during a count-in.
      if (ci && from < ci.until) from = Math.min(to, ci.until);
      if (from >= to) return;
      // Metronome
      if (this.opts.metronome) {
        for (const b of rangeOf(c.beats, from, to)) {
          this._click(at(b.t), b.down, false);
          if (this.opts.metroSub > 1) {
            const next = c.beats[c.beats.indexOf(b) + 1];
            const len = next ? next.t - b.t : 60 / c.bpmAt(b.t);
            for (let s = 1; s < this.opts.metroSub; s++) {
              const st = b.t + len * s / this.opts.metroSub;
              if (st < to) this._click(at(st), false, false, true);
            }
          }
        }
      }
      // Drum sounds
      if (this.opts.drums) for (const n of rangeOf(c.notes, from, to)) this._drum(at(n.t), n);
    }

    _track(node, stopAt) {
      this.live.add(node);
      node.onended = () => this.live.delete(node);
      node.stop(stopAt);
    }
    _stopLive() {
      for (const n of this.live) { try { n.stop(); } catch (e) { /* already stopped */ } }
      this.live.clear();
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

    // ---------- song sync (call every animation frame) ----------
    syncSong(active = true) {
      const a = this.song;
      if (!a) return;
      if (!active) { if (!a.paused) a.pause(); return; }
      if (!a.duration || isNaN(a.duration)) return;
      if (!this.playing) { if (!a.paused) a.pause(); return; }
      const want = this.chartTimeAtCtx(this.ctx.currentTime) + this.opts.songOffset;
      const rate = this.currentRate();
      if (want < 0 || want >= a.duration) { if (!a.paused) a.pause(); return; }
      if (a.playbackRate !== rate) a.playbackRate = rate;
      const nowMs = performance.now();
      if (a.paused) {
        if (nowMs < this._seekHold) return;
        a.currentTime = want; a.play().catch(() => {});
        this._seekHold = nowMs + 400;
        return;
      }
      if (nowMs < this._seekHold) return;
      if (Math.abs(a.currentTime - want) > 0.06) {
        a.currentTime = want + 0.02 * rate;
        this._seekHold = nowMs + 400;
      }
    }
  }

  // Items with .t in [from, to)
  function* rangeOf(arr, from, to) {
    let lo = 0, hi = arr.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m].t < from) lo = m + 1; else hi = m; }
    for (let i = lo; i < arr.length && arr[i].t < to; i++) yield arr[i];
  }

  window.PocketAudio = { Engine, rangeOf };
})();
