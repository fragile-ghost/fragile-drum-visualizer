// Canvas renderer: a perspective note highway that runs into a drum kit row.
(function () {
  'use strict';
  const { LANES, KICK } = window.PocketKit;
  const { rangeOf } = window.PocketAudio;

  const FLASH = 0.16; // seconds a pad stays lit after a hit
  const PAST = 0.12;  // seconds notes remain visible after the hit line
  const SNAP = 0.025; // arrange-mode grid, as a fraction of the kit area

  // Kit map default: a right-handed kit seen from the throne. [across, down] within the kit area.
  const DEFAULT_LAYOUT = {
    crash: [0.20, 0.10], hh: [0.08, 0.475], snare: [0.30, 0.65],
    tom1: [0.40, 0.25], tom2: [0.60, 0.25], floor: [0.72, 0.65], floor2: [0.90, 0.75],
    ride: [0.85, 0.30], crash2: [0.75, 0.00], kick: [0.50, 0.90],
  };
  const clamp01 = (v) => Math.max(0, Math.min(1, v));

  class Highway {
    constructor(canvas) {
      this.cv = canvas;
      this.g = canvas.getContext('2d');
      this.lanes = LANES.slice();
      this.lookahead = 2.2;   // seconds of chart visible
      this.showBeats = true;
      this.mirror = false;
      this.mode = 'map';      // 'map' (kit map) or 'lanes' (straight highway)
      this.layout = {};
      this.arranging = false;
      this.dragging = null;
      this.resize();
    }

    // pieces: lane ids on the player's kit
    setLanes(pieces) {
      let ls = LANES.filter(l => l.id === 'snare' || pieces.includes(l.id));
      if (this.mirror) ls = ls.slice().reverse();
      this.lanes = ls;
    }

    resize() {
      const r = this.cv.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      this.W = Math.max(200, r.width); this.H = Math.max(200, r.height);
      this.cv.width = Math.round(this.W * dpr); this.cv.height = Math.round(this.H * dpr);
      this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const W = this.W, H = this.H;
      this.hitY = H * 0.78;
      this.topY = H * 0.04;
      this.cx = W / 2;
      this.hw = Math.min(W * 0.94, this.lanes.length * 118, H * 1.25);
      this.K = 2.8;
      const s1 = 1 / (1 + this.K);
      this.vy = (this.topY - this.hitY * s1) / (1 - s1);
    }

    sc(z) { return 1 / (1 + this.K * Math.max(-0.2, z)); }
    yAt(z) { return this.vy + (this.hitY - this.vy) * this.sc(z); }
    xAt(z, X) { return this.cx + (X - this.cx) * this.sc(z); }
    laneX(i) { const lw = this.hw / this.lanes.length; return this.cx - this.hw / 2 + lw * (i + 0.5); }

    drawLanes(chart, t, state) {
      const g = this.g, W = this.W, H = this.H;
      if (this.lanes.length * 118 !== this._lw) { this._lw = this.lanes.length * 118; this.resize(); }
      g.clearRect(0, 0, W, H);

      // Backdrop: stage glow
      const bg = g.createRadialGradient(this.cx, this.hitY, 10, this.cx, this.hitY, Math.max(W, H));
      bg.addColorStop(0, '#2a1d2e'); bg.addColorStop(0.45, '#151219'); bg.addColorStop(1, '#0b0a0e');
      g.fillStyle = bg; g.fillRect(0, 0, W, H);

      const n = this.lanes.length, lw = this.hw / n;
      const L = this.cx - this.hw / 2, R = this.cx + this.hw / 2;
      const zFar = 1, zNear = -PAST / this.lookahead;

      // Highway surface
      const quad = (z0, z1, x0, x1) => {
        g.beginPath();
        g.moveTo(this.xAt(z0, x0), this.yAt(z0)); g.lineTo(this.xAt(z0, x1), this.yAt(z0));
        g.lineTo(this.xAt(z1, x1), this.yAt(z1)); g.lineTo(this.xAt(z1, x0), this.yAt(z1)); g.closePath();
      };
      const surf = g.createLinearGradient(0, this.topY, 0, this.hitY);
      surf.addColorStop(0, 'rgba(30,26,36,0.2)'); surf.addColorStop(1, 'rgba(38,32,44,0.95)');
      quad(zNear, zFar, L, R); g.fillStyle = surf; g.fill();
      for (let i = 0; i < n; i++) {
        const ln = this.lanes[i];
        quad(zNear, zFar, L + lw * i + 2, L + lw * (i + 1) - 2);
        const lg = g.createLinearGradient(0, this.topY, 0, this.hitY);
        lg.addColorStop(0, hexA(ln.color, 0)); lg.addColorStop(1, hexA(ln.color, 0.10));
        g.fillStyle = lg; g.fill();
      }
      g.strokeStyle = 'rgba(255,255,255,0.08)'; g.lineWidth = 1;
      for (let i = 0; i <= n; i++) {
        const X = L + lw * i;
        g.beginPath(); g.moveTo(this.xAt(zNear, X), this.yAt(zNear)); g.lineTo(this.xAt(zFar, X), this.yAt(zFar)); g.stroke();
      }

      if (!chart) { this._drawKit(null, t); return; }
      const zOf = (nt) => (nt - t) / this.lookahead;

      // Loop region tint
      if (state.loop && state.loopEnd > state.loopStart) {
        const z0 = Math.max(zNear, zOf(state.loopStart)), z1 = Math.min(zFar, zOf(state.loopEnd));
        if (z1 > z0) { quad(z0, z1, L, R); g.fillStyle = 'rgba(120,200,255,0.05)'; g.fill(); }
        const ze = zOf(state.loopEnd);
        if (ze > zNear && ze < zFar) {
          g.setLineDash([8, 6]); g.strokeStyle = 'rgba(140,210,255,0.8)'; g.lineWidth = 2;
          g.beginPath(); g.moveTo(this.xAt(ze, L), this.yAt(ze)); g.lineTo(this.xAt(ze, R), this.yAt(ze)); g.stroke();
          g.setLineDash([]);
        }
      }

      // Beat and bar lines
      if (this.showBeats) {
        for (const b of rangeOf(chart.beats, t - PAST, t + this.lookahead)) {
          const z = zOf(b.t), y = this.yAt(z), s = this.sc(z);
          g.strokeStyle = b.down ? 'rgba(200,190,220,0.30)' : 'rgba(200,190,220,0.09)';
          g.lineWidth = b.down ? 1.5 : 1;
          g.beginPath(); g.moveTo(this.xAt(z, L), y); g.lineTo(this.xAt(z, R), y); g.stroke();
          if (b.down) {
            g.fillStyle = 'rgba(255,255,255,0.55)';
            g.font = `600 ${Math.max(10, 15 * s)}px "Barlow Condensed", system-ui, sans-serif`;
            g.textAlign = 'right'; g.textBaseline = 'middle';
            g.fillText(String(b.bar + 1), this.xAt(z, L) - 8 * s, y);
          }
        }
        for (const sec of rangeOf(chart.sections, t - PAST, t + this.lookahead)) {
          const z = zOf(sec.t), y = this.yAt(z), s = this.sc(z);
          g.font = `700 ${Math.max(11, 18 * s)}px "Barlow Condensed", system-ui, sans-serif`;
          g.textAlign = 'left'; g.textBaseline = 'middle';
          const x = this.xAt(z, R) + 10 * s;
          const tw = g.measureText(sec.name).width;
          g.fillStyle = 'rgba(255,216,77,0.16)';
          roundRect(g, x - 6, y - 12 * s - 2, tw + 12, 24 * s + 4, 6); g.fill();
          g.fillStyle = '#ffd84d'; g.fillText(sec.name, x, y);
        }
      }

      // Notes (far to near so nearer gems overlap farther ones)
      const ci = state.countIn;
      const vis = [];
      for (const nt of rangeOf(chart.notes, t - PAST, t + this.lookahead)) {
        if (ci && nt.t < ci.until) continue;
        vis.push(nt);
      }
      const laneIndex = {};
      this.lanes.forEach((l, i) => { laneIndex[l.id] = i; });
      for (let k = vis.length - 1; k >= 0; k--) {
        const nt = vis[k];
        const z = zOf(nt.t), y = this.yAt(z), s = this.sc(z);
        const fade = z < 0 ? Math.max(0, 1 + z * this.lookahead / PAST) : Math.min(1, (1 - z) * 6);
        g.globalAlpha = fade * (nt.ghost ? 0.6 : 1);
        if (nt.lane === 'kick') {
          const x0 = this.xAt(z, L + lw * 0.15), x1 = this.xAt(z, R - lw * 0.15), h = Math.max(3, (nt.accent ? 9 : 6) * s);
          if (nt.optional) { // too fast for a single pedal: shown as an outline
            g.strokeStyle = hexA(KICK.color, 0.5); g.lineWidth = 1.5; g.setLineDash([6, 5]);
            roundRect(g, x0, y - h / 2, x1 - x0, h, h / 2); g.stroke(); g.setLineDash([]);
            continue;
          }
          g.fillStyle = hexA(KICK.color, 0.85);
          roundRect(g, x0, y - h / 2, x1 - x0, h, h / 2); g.fill();
          g.fillStyle = 'rgba(255,255,255,0.55)';
          roundRect(g, x0 + 2, y - h / 2, x1 - x0 - 4, Math.max(1, h * 0.3), h / 4); g.fill();
          continue;
        }
        const li = laneIndex[nt.lane];
        if (li == null) continue;
        const lane = this.lanes[li];
        const x = this.xAt(z, this.laneX(li));
        const ghost = nt.ghost, accent = nt.accent;
        const w = lw * s * (ghost ? 0.5 : 0.72);
        this._gem(lane, nt.style, x, y, w, s, accent);
      }
      g.globalAlpha = 1;

      this._drawKit(chart, t, laneIndex, ci);

      this._countIn(ci);
    }

    draw(chart, t, state) {
      if (this.mode === 'map') this.drawMap(chart, t, state);
      else this.drawLanes(chart, t, state);
    }

    _countIn(ci) {
      if (!ci) return;
      const g = this.g;
      if (ci.wait != null) {   // a song's intro before bar 1
        g.fillStyle = 'rgba(11,10,14,0.25)'; g.fillRect(0, 0, this.W, this.H);
        g.fillStyle = '#ffd84d';
        g.font = `700 ${Math.min(this.W, this.H) * 0.09}px "Barlow Condensed", system-ui, sans-serif`;
        g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(`Drums in ${ci.wait.toFixed(1)} s`, this.W / 2, this.H * 0.42);
        return;
      }
      if (ci.remaining <= 0) return;
      g.fillStyle = 'rgba(11,10,14,0.35)'; g.fillRect(0, 0, this.W, this.H);
      g.fillStyle = '#fff';
      g.font = `700 ${Math.min(this.W, this.H) * 0.22}px "Barlow Condensed", system-ui, sans-serif`;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(String(ci.remaining), this.W / 2, this.H * 0.42);
    }

    // ---------- Kit map view ----------
    // Each piece sits where the player puts it; notes fly straight at it from the top of the screen.
    pieces() {
      const list = this.lanes.slice();
      list.push(KICK);
      return list;
    }
    padPos(id) {
      const p = (this.layout && this.layout[id]) || DEFAULT_LAYOUT[id] || [0.5, 0.5];
      const u = this.mirror ? 1 - p[0] : p[0];
      const m = this.mapMargin();
      return { x: m.x + u * m.w, y: m.y + p[1] * m.h };
    }
    mapMargin() {
      const W = this.W, H = this.H;
      const w = Math.min(W - 40, H * 1.6), h = H * 0.56;
      return { x: (W - w) / 2, y: H * 0.40, w, h };
    }
    padSize(ln) {
      const base = Math.max(22, Math.min(this.W, this.H) * 0.065);
      if (ln.kind === 'kick') return { rx: base * 1.5, ry: base * 0.55 };
      if (ln.kind === 'cymbal') return { rx: base * 1.15, ry: base * 0.5 };
      return { rx: base, ry: base * 0.72 };
    }
    // Unit vector from a pad back toward the note source above the kit.
    padDir(pos) {
      const fx = this.W / 2, fy = -this.H * 1.4;
      const dx = fx - pos.x, dy = fy - pos.y, d = Math.hypot(dx, dy) || 1;
      return { x: dx / d, y: dy / d };
    }

    drawMap(chart, t, state) {
      const g = this.g, W = this.W, H = this.H;
      g.clearRect(0, 0, W, H);
      const bg = g.createRadialGradient(W / 2, H * 0.7, 10, W / 2, H * 0.7, Math.max(W, H));
      bg.addColorStop(0, '#2a1d2e'); bg.addColorStop(0.45, '#151219'); bg.addColorStop(1, '#0b0a0e');
      g.fillStyle = bg; g.fillRect(0, 0, W, H);

      const travel = H * 0.95; // pixels a note covers over the lookahead window
      const pieces = this.pieces();
      const info = {};
      for (const ln of pieces) {
        const pos = this.padPos(ln.id);
        info[ln.id] = { ln, pos, dir: this.padDir(pos), size: this.padSize(ln) };
      }

      // Arrange-mode grid
      if (this.arranging) {
        const m = this.mapMargin();
        g.fillStyle = 'rgba(140,210,255,0.25)';
        for (let u = 0; u <= 1.0001; u += SNAP * 2) for (let v = 0; v <= 1.0001; v += SNAP * 2) {
          g.fillRect(m.x + u * m.w - 1, m.y + v * m.h - 1, 2, 2);
        }
        g.strokeStyle = 'rgba(140,210,255,0.35)'; g.setLineDash([6, 6]);
        g.strokeRect(m.x, m.y, m.w, m.h); g.setLineDash([]);
      }

      // Tracks: a tapered ribbon from the top of the screen into each pad
      for (const id in info) {
        const { ln, pos, dir, size } = info[id];
        const far = { x: pos.x + dir.x * travel, y: pos.y + dir.y * travel };
        const nx = -dir.y, ny = dir.x, w0 = size.rx * 0.55, w1 = size.rx * 0.12;
        const grad = g.createLinearGradient(far.x, far.y, pos.x, pos.y);
        grad.addColorStop(0, hexA(ln.color, 0)); grad.addColorStop(1, hexA(ln.color, 0.16));
        g.fillStyle = grad;
        g.beginPath();
        g.moveTo(pos.x + nx * w0, pos.y + ny * w0); g.lineTo(far.x + nx * w1, far.y + ny * w1);
        g.lineTo(far.x - nx * w1, far.y - ny * w1); g.lineTo(pos.x - nx * w0, pos.y - ny * w0);
        g.closePath(); g.fill();
      }

      if (chart) {
        const zOf = (nt) => (nt - t) / this.lookahead;
        const ease = (z) => z * (0.55 + 0.45 * z); // far notes move faster, near ones slower: a sense of depth
        // Beat ticks along every track
        if (this.showBeats) {
          for (const b of rangeOf(chart.beats, t, t + this.lookahead)) {
            const z = zOf(b.t), d = ease(z) * travel;
            for (const id in info) {
              const { ln, pos, dir, size } = info[id];
              const x = pos.x + dir.x * d, y = pos.y + dir.y * d, r = size.rx * 0.5 * (1 - 0.6 * z);
              g.strokeStyle = b.down ? hexA(ln.color, 0.35) : 'rgba(200,190,220,0.10)';
              g.lineWidth = b.down ? 2 : 1;
              g.beginPath(); g.moveTo(x - dir.y * r, y + dir.x * r); g.lineTo(x + dir.y * r, y - dir.x * r); g.stroke();
            }
          }
        }

        // Approach rings: the next note for each pad closes in on it right at the hit
        const ci = state.countIn;
        const nextFor = {};
        for (const nt of rangeOf(chart.notes, t, t + this.lookahead * 0.45)) {
          if ((ci && nt.t < ci.until) || nt.optional || nextFor[nt.lane]) continue;
          nextFor[nt.lane] = nt;
        }
        for (const id in nextFor) {
          const I = info[id]; if (!I) continue;
          const k = (nextFor[id].t - t) / (this.lookahead * 0.45); // 1 -> 0
          g.strokeStyle = hexA(I.ln.color, 0.25 + 0.6 * (1 - k)); g.lineWidth = 3;
          g.beginPath(); g.ellipse(I.pos.x, I.pos.y, I.size.rx * (1 + 1.2 * k), I.size.ry * (1 + 1.2 * k), 0, 0, Math.PI * 2); g.stroke();
        }

        // Pads (drawn before notes so arriving gems sit on top)
        this._drawPads(chart, t, info, ci);

        // Notes, far to near
        const vis = [];
        for (const nt of rangeOf(chart.notes, t - PAST, t + this.lookahead)) {
          if (ci && nt.t < ci.until) continue;
          if (info[nt.lane]) vis.push(nt);
        }
        for (let k = vis.length - 1; k >= 0; k--) {
          const nt = vis[k], I = info[nt.lane];
          const z = zOf(nt.t);
          if (z < 0) continue; // the pad flash shows the hit
          const d = ease(z) * travel;
          const x = I.pos.x + I.dir.x * d, y = I.pos.y + I.dir.y * d;
          const s = 1 - 0.65 * z;
          g.globalAlpha = Math.min(1, (1 - z) * 5) * (nt.ghost ? 0.6 : 1);
          if (nt.lane === 'kick') {
            const w = I.size.rx * 1.6 * s, h = Math.max(4, 10 * s);
            if (nt.optional) {
              g.strokeStyle = hexA(KICK.color, 0.6); g.lineWidth = 1.5; g.setLineDash([5, 4]);
              roundRect(g, x - w / 2, y - h / 2, w, h, h / 2); g.stroke(); g.setLineDash([]);
            } else {
              g.fillStyle = hexA(KICK.color, 0.9); roundRect(g, x - w / 2, y - h / 2, w, h, h / 2); g.fill();
            }
            continue;
          }
          this._gem(I.ln, nt.style, x, y, I.size.rx * 1.5 * s * (nt.ghost ? 0.65 : 1), s, nt.accent);
        }
        g.globalAlpha = 1;
        this._countIn(ci);
      } else {
        this._drawPads(null, t, info, null);
      }
    }

    _drawPads(chart, t, info, ci) {
      const g = this.g;
      const lit = {};
      if (chart) {
        for (const nt of rangeOf(chart.notes, t - FLASH, t + 0.001)) {
          if ((ci && nt.t < ci.until) || nt.optional) continue;
          const k = 1 - (t - nt.t) / FLASH;
          if (k > (lit[nt.lane] || 0)) lit[nt.lane] = k;
        }
      }
      for (const id in info) {
        const { ln, pos, size } = info[id];
        const k = lit[id] || 0, drag = this.dragging === id;
        g.save();
        g.shadowColor = ln.color; g.shadowBlur = 30 * k + (drag ? 20 : 0);
        g.fillStyle = k ? hexA(ln.color, 0.3 + 0.6 * k) : hexA(ln.color, 0.10);
        g.strokeStyle = hexA(ln.color, 0.7 + 0.3 * k); g.lineWidth = ln.kind === 'cymbal' ? 2.5 : 3.5;
        const sc = 1 + 0.1 * k;
        if (ln.kind === 'kick') { roundRect(g, pos.x - size.rx, pos.y - size.ry, size.rx * 2, size.ry * 2, size.ry); }
        else { g.beginPath(); g.ellipse(pos.x, pos.y, size.rx * sc, size.ry * sc, 0, 0, Math.PI * 2); }
        g.fill(); g.stroke();
        if (ln.kind === 'cymbal') {
          g.strokeStyle = hexA(ln.color, 0.35); g.lineWidth = 1;
          g.beginPath(); g.ellipse(pos.x, pos.y, size.rx * 0.55, size.ry * 0.55, 0, 0, Math.PI * 2); g.stroke();
          g.fillStyle = hexA(ln.color, 0.9); g.beginPath(); g.ellipse(pos.x, pos.y, 4, 2.5, 0, 0, Math.PI * 2); g.fill();
        }
        g.restore();
        g.fillStyle = '#fff';
        g.font = `700 ${Math.max(12, size.ry * 0.62)}px "Barlow Condensed", system-ui, sans-serif`;
        g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(size.rx < 46 ? ln.short : ln.name.toUpperCase(), pos.x, pos.y + (ln.kind === 'cymbal' ? size.ry + 12 : 0));
        if (this.arranging) {
          g.strokeStyle = 'rgba(140,210,255,0.8)'; g.lineWidth = 1.5; g.setLineDash([4, 4]);
          g.beginPath(); g.ellipse(pos.x, pos.y, size.rx + 8, size.ry + 8, 0, 0, Math.PI * 2); g.stroke(); g.setLineDash([]);
        }
      }
    }

    // Arrange mode: drag pads around; positions snap to a grid. onMove(id, [u, v]) saves them.
    enableArrange(onMove) {
      const cv = this.cv;
      const toUV = (e) => {
        const m = this.mapMargin();
        let u = (e.offsetX - m.x) / m.w, v = (e.offsetY - m.y) / m.h;
        u = Math.round(clamp01(u) / SNAP) * SNAP; v = Math.round(clamp01(v) / SNAP) * SNAP;
        return [this.mirror ? 1 - u : u, v];
      };
      cv.addEventListener('pointerdown', (e) => {
        if (!this.arranging || this.mode !== 'map') return;
        let best = null, bd = Infinity;
        for (const ln of this.pieces()) {
          const p = this.padPos(ln.id), s = this.padSize(ln);
          const d = Math.hypot((e.offsetX - p.x) / (s.rx + 12), (e.offsetY - p.y) / (s.ry + 12));
          if (d < 1 && d < bd) { bd = d; best = ln.id; }
        }
        if (!best) return;
        this.dragging = best; cv.setPointerCapture(e.pointerId); e.preventDefault();
      });
      cv.addEventListener('pointermove', (e) => {
        if (this.arranging && this.mode === 'map') {
          if (!this.dragging) {
            const over = this.pieces().some(ln => { const p = this.padPos(ln.id), s = this.padSize(ln); return Math.hypot((e.offsetX - p.x) / (s.rx + 12), (e.offsetY - p.y) / (s.ry + 12)) < 1; });
            cv.style.cursor = over ? 'grab' : '';
          } else cv.style.cursor = 'grabbing';
        } else cv.style.cursor = '';
        if (!this.dragging) return;
        const uv = toUV(e);
        this.layout = Object.assign({}, this.layout, { [this.dragging]: uv });
      });
      const end = () => {
        if (!this.dragging) return;
        onMove(this.dragging, this.layout[this.dragging]);
        this.dragging = null;
      };
      cv.addEventListener('pointerup', end);
      cv.addEventListener('pointercancel', end);
    }

    _gem(lane, style, x, y, w, s, accent) {
      const g = this.g, c = lane.color;
      g.save();
      g.shadowColor = c; g.shadowBlur = accent ? 18 * s : 8 * s;
      if (lane.kind === 'cymbal') {
        const rx = w / 2, ry = Math.max(3, w * 0.2);
        if (style === 'pedal') {
          g.fillStyle = c; roundRect(g, x - rx * 0.8, y - 2.5 * s, rx * 1.6, 5 * s, 2.5 * s); g.fill();
        } else if (style === 'open') {
          g.lineWidth = Math.max(2, 5 * s); g.strokeStyle = c;
          g.beginPath(); g.ellipse(x, y, rx * 0.85, ry, 0, 0, Math.PI * 2); g.stroke();
        } else if (style === 'bell' || style === 'cowbell') {
          g.fillStyle = c; g.beginPath();
          g.moveTo(x, y - ry * 1.6); g.lineTo(x + rx * 0.5, y); g.lineTo(x, y + ry * 1.6); g.lineTo(x - rx * 0.5, y); g.closePath(); g.fill();
        } else {
          const cg = g.createLinearGradient(0, y - ry, 0, y + ry);
          cg.addColorStop(0, '#ffffff'); cg.addColorStop(0.35, c); cg.addColorStop(1, hexA(c, 0.7));
          g.fillStyle = cg; g.beginPath(); g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); g.fill();
          g.shadowBlur = 0; g.fillStyle = 'rgba(20,16,24,0.55)';
          g.beginPath(); g.ellipse(x, y, rx * 0.16, ry * 0.4, 0, 0, Math.PI * 2); g.fill();
          if (style === 'china' || style === 'splash') {
            g.strokeStyle = 'rgba(20,16,24,0.6)'; g.lineWidth = 1.5;
            g.beginPath(); g.ellipse(x, y, rx * 0.6, ry * 0.6, 0, 0, Math.PI * 2); g.stroke();
          }
        }
      } else {
        const h = Math.max(5, w * 0.34);
        const dg = g.createLinearGradient(0, y - h / 2, 0, y + h / 2);
        dg.addColorStop(0, '#ffffff'); dg.addColorStop(0.3, c); dg.addColorStop(1, hexA(c, 0.75));
        g.fillStyle = dg;
        if (style === 'rim') { roundRect(g, x - w * 0.35, y - h * 0.3, w * 0.7, h * 0.6, h * 0.3); g.fill(); }
        else { roundRect(g, x - w / 2, y - h / 2, w, h, h * 0.45); g.fill(); }
      }
      if (accent) {
        g.shadowBlur = 0; g.strokeStyle = '#fff'; g.lineWidth = 2;
        g.beginPath(); g.ellipse(x, y, w * 0.58, Math.max(5, w * 0.26), 0, 0, Math.PI * 2); g.stroke();
      }
      g.restore();
    }

    _drawKit(chart, t, laneIndex, ci) {
      const g = this.g, n = this.lanes.length, lw = this.hw / n;
      // Hit strip
      g.fillStyle = 'rgba(255,255,255,0.05)';
      g.fillRect(this.cx - this.hw / 2, this.hitY - 3, this.hw, 6);
      g.strokeStyle = 'rgba(255,255,255,0.7)'; g.lineWidth = 2;
      g.beginPath(); g.moveTo(this.cx - this.hw / 2, this.hitY); g.lineTo(this.cx + this.hw / 2, this.hitY); g.stroke();

      // Which pads are lit right now
      const lit = {};
      if (chart) {
        for (const nt of rangeOf(chart.notes, t - FLASH, t + 0.001)) {
          if ((ci && nt.t < ci.until) || nt.optional) continue;
          const k = 1 - (t - nt.t) / FLASH;
          if (k > (lit[nt.lane] || 0)) lit[nt.lane] = k;
        }
      }

      // Kick pedal pad under the kit
      const kickLit = lit.kick || 0;
      const ky = this.hitY + (this.H - this.hitY) * 0.72;
      const kw = Math.min(this.hw * 0.5, 260);
      g.save();
      g.shadowColor = KICK.color; g.shadowBlur = 24 * kickLit;
      g.fillStyle = kickLit ? hexA(KICK.color, 0.25 + 0.6 * kickLit) : 'rgba(233,228,255,0.08)';
      g.strokeStyle = hexA(KICK.color, 0.5 + 0.5 * kickLit); g.lineWidth = 2;
      roundRect(g, this.cx - kw / 2, ky - 9, kw, 18, 9); g.fill(); g.stroke();
      g.restore();
      g.fillStyle = 'rgba(255,255,255,0.6)'; g.font = '600 12px "Barlow Condensed", system-ui, sans-serif';
      g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('KICK', this.cx, ky);

      // Drum and cymbal pads on the hit line
      for (let i = 0; i < n; i++) {
        const ln = this.lanes[i], x = this.laneX(i), y = this.hitY, k = lit[ln.id] || 0;
        const rx = lw * 0.4, ry = ln.kind === 'cymbal' ? lw * 0.13 : lw * 0.2;
        g.save();
        g.shadowColor = ln.color; g.shadowBlur = 28 * k;
        g.fillStyle = k ? hexA(ln.color, 0.3 + 0.6 * k) : 'rgba(255,255,255,0.04)';
        g.strokeStyle = hexA(ln.color, 0.55 + 0.45 * k); g.lineWidth = ln.kind === 'cymbal' ? 2 : 3;
        g.beginPath(); g.ellipse(x, y, rx * (1 + 0.08 * k), ry * (1 + 0.08 * k), 0, 0, Math.PI * 2); g.fill(); g.stroke();
        if (ln.kind === 'cymbal') {
          g.fillStyle = hexA(ln.color, 0.8); g.beginPath(); g.ellipse(x, y, 3, 2, 0, 0, Math.PI * 2); g.fill();
        }
        g.restore();
        if (k > 0) { // expanding ring
          g.strokeStyle = hexA(ln.color, k * 0.8); g.lineWidth = 2;
          g.beginPath(); g.ellipse(x, y, rx * (1.5 - 0.5 * k), ry * (1.5 - 0.5 * k), 0, 0, Math.PI * 2); g.stroke();
        }
        g.fillStyle = hexA(ln.color, 0.9);
        g.font = `600 ${lw < 70 ? 11 : 13}px "Barlow Condensed", system-ui, sans-serif`;
        g.textAlign = 'center'; g.textBaseline = 'top';
        g.fillText(lw < 80 ? ln.short : ln.name.toUpperCase(), x, y + ry + 8);
      }
    }
  }

  function roundRect(g, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    g.beginPath();
    g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  function hexA(hex, a) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`;
  }

  window.PocketHighway = { Highway, DEFAULT_LAYOUT };
})();
