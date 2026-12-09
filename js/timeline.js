// Song overview strip: sections, note density, loop region and playhead. Click to jump, drag to loop.
(function () {
  'use strict';

  class Timeline {
    constructor(canvas, { onSeek, onLoop }) {
      this.cv = canvas; this.g = canvas.getContext('2d');
      this.onSeek = onSeek; this.onLoop = onLoop;
      this.chart = null; this.density = [];
      let down = null;
      canvas.addEventListener('pointerdown', (e) => {
        if (!this.chart) return;
        canvas.setPointerCapture(e.pointerId);
        down = { x: e.offsetX, bar: this.barAtX(e.offsetX), drag: false };
      });
      canvas.addEventListener('pointermove', (e) => {
        if (!down) return;
        if (Math.abs(e.offsetX - down.x) > 6) down.drag = true;
        if (down.drag) {
          const b = this.barAtX(e.offsetX);
          this.preview = [Math.min(down.bar, b), Math.max(down.bar, b)];
        }
      });
      const up = (e) => {
        if (!down) return;
        if (down.drag && this.preview) this.onLoop(this.preview[0], this.preview[1]);
        else this.onSeek(this.chart.bars[down.bar].t);
        down = null; this.preview = null;
      };
      canvas.addEventListener('pointerup', up);
      canvas.addEventListener('pointercancel', () => { down = null; this.preview = null; });
    }

    setChart(chart) {
      this.chart = chart;
      const d = new Array(chart.bars.length).fill(0);
      let bi = 0;
      for (const n of chart.notes) {
        while (bi + 1 < chart.bars.length && chart.bars[bi + 1].t <= n.t) bi++;
        d[bi]++;
      }
      const mx = Math.max(1, ...d);
      this.density = d.map(v => v / mx);
    }

    xOf(t) { return Math.max(0, t) / this.chart.duration * this.W; }
    barAtX(x) {
      const t = Math.max(0, Math.min(1, x / this.W)) * this.chart.duration;
      return this.chart.barAt(t).i;
    }

    draw(t, st) {
      const cv = this.cv, g = this.g;
      const r = cv.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
      if (cv.width !== Math.round(r.width * dpr) || cv.height !== Math.round(r.height * dpr)) {
        cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const W = this.W = r.width, H = r.height;
      g.clearRect(0, 0, W, H);
      const c = this.chart;
      if (!c) return;

      // Sections as alternating bands with labels
      const secs = c.sections.length ? c.sections : [{ name: '', bar: 0, endBar: c.bars.length - 1, t: 0 }];
      secs.forEach((s, i) => {
        const x0 = this.xOf(c.bars[s.bar].t), x1 = this.xOf(c.bars[s.endBar].end);
        g.fillStyle = i % 2 ? 'rgba(255,255,255,0.035)' : 'rgba(255,255,255,0.07)';
        g.fillRect(x0, 0, x1 - x0, H);
        if (s.name && x1 - x0 > 26) {
          g.save(); g.beginPath(); g.rect(x0, 0, x1 - x0 - 2, H); g.clip();
          g.fillStyle = '#ffd84d'; g.font = '600 12px "Barlow Condensed", system-ui, sans-serif';
          g.textBaseline = 'top'; g.textAlign = 'left'; g.fillText(s.name, x0 + 5, 4);
          g.restore();
        }
      });

      // Density bars per measure
      const top = 20;
      c.bars.forEach((b, i) => {
        const x0 = this.xOf(b.t), x1 = this.xOf(b.end), h = (H - top - 4) * this.density[i];
        g.fillStyle = 'rgba(255,84,104,0.55)';
        g.fillRect(x0 + 0.5, H - 4 - h, Math.max(1, x1 - x0 - 1), h);
      });

      // Loop region
      const loop = this.preview ? { a: this.preview[0], b: this.preview[1], on: true } : { a: st.loopA, b: st.loopB, on: st.loop };
      if (loop.a != null && c.bars[loop.a] && c.bars[loop.b]) {
        const x0 = this.xOf(c.bars[loop.a].t), x1 = this.xOf(c.bars[loop.b].end);
        g.fillStyle = loop.on ? 'rgba(140,210,255,0.18)' : 'rgba(140,210,255,0.06)';
        g.fillRect(x0, 0, x1 - x0, H);
        g.strokeStyle = loop.on ? 'rgba(140,210,255,0.9)' : 'rgba(140,210,255,0.3)'; g.lineWidth = 2;
        g.strokeRect(x0 + 1, 1, x1 - x0 - 2, H - 2);
      }

      // Playhead
      const px = this.xOf(Math.max(0, t));
      g.fillStyle = '#fff'; g.fillRect(px - 1, 0, 2, H);
      g.beginPath(); g.moveTo(px - 6, 0); g.lineTo(px + 6, 0); g.lineTo(px, 7); g.closePath(); g.fill();
    }
  }

  window.PocketTimeline = { Timeline };
})();
