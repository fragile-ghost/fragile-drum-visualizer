// Songs that play outside the app's own audio: a YouTube video driven through the IFrame Player API,
// plus small time helpers used by the external-player (tap to start) mode.
(function () {
  'use strict';

  // ---------- time helpers ----------
  // "1:23.456", "83.4", "1:02:03" -> seconds, or null when empty or unreadable.
  function parseTime(s) {
    s = String(s == null ? '' : s).trim();
    if (!s) return null;
    if (!/^\d+(:\d{1,2}){0,2}(\.\d*)?$/.test(s)) return null;
    return s.split(':').reduce((acc, p) => acc * 60 + parseFloat(p || 0), 0);
  }
  // seconds -> "m:ss" or, with ms, "m:ss.mmm"
  function fmtTime(sec, ms) {
    const neg = sec < 0; sec = Math.abs(sec);
    let m = Math.floor(sec / 60), s = sec - m * 60;
    let str;
    if (ms) {
      let r = Math.round(s * 1000) / 1000;
      if (r >= 60) { m++; r -= 60; }
      str = `${m}:${r.toFixed(3).padStart(6, '0')}`;
    } else str = `${m}:${String(Math.floor(s)).padStart(2, '0')}`;
    return (neg ? '-' : '') + str;
  }

  // ---------- YouTube ----------
  function parseYouTube(url) {
    url = String(url || '').trim();
    if (/^[\w-]{11}$/.test(url)) return url;
    const m = url.match(/(?:youtube(?:-nocookie)?\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/|v\/)|youtu\.be\/)([\w-]{11})/i);
    return m ? m[1] : null;
  }

  let apiPromise = null;
  function loadApi() {
    if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
    if (apiPromise) return apiPromise;
    apiPromise = new Promise((res, rej) => {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => { if (prev) prev(); res(window.YT); };
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      s.onerror = () => { apiPromise = null; rej(new Error('Could not reach YouTube. Check your internet connection.')); };
      document.head.appendChild(s);
    });
    return apiPromise;
  }

  const DRIFT = 0.15;      // seconds of drift before we correct
  const SEEK_GAP = 1000;   // ms between corrective seeks

  class YouTubeSource {
    constructor(mount) {
      this.mount = mount;   // element the player iframe replaces
      this.player = null;
      this.ready = false;
      this.videoId = null;
      this.rates = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
      this.volume = 90;
      this.onReady = null;  // callback(source)
      this.onError = null;  // callback(message)
      this._hold = 0;
      this._drifts = [];
      this._lastCt = -1;
      this._lead = 0.05;    // seconds a seek or start lags; learned as it plays
      this._check = false;
      this._muted = false;
    }

    async load(videoId) {
      this.videoId = videoId;
      this.ready = false;
      const YT = await loadApi();
      if (this.player) {
        this.player.cueVideoById(videoId);
        this.ready = true;
        this._afterReady();
        return;
      }
      const vars = { playsinline: 1, rel: 0, modestbranding: 1, controls: 1, disablekb: 1 };
      if (/^https?:/.test(location.protocol)) vars.origin = location.origin;
      this.player = new YT.Player(this.mount, {
        width: '100%', height: '100%', videoId, playerVars: vars,
        events: {
          onReady: () => { this.ready = true; this._afterReady(); },
          onError: (e) => { if (this.onError) this.onError(errorText(e.data)); },
        },
      });
    }
    _afterReady() {
      try {
        const r = this.player.getAvailablePlaybackRates();
        if (r && r.length) this.rates = r.slice().sort((a, b) => a - b);
      } catch (e) { /* keep defaults */ }
      this.setVolume(this.volume);
      if (this.onReady) this.onReady(this);
    }
    duration() { return this.ready ? (this.player.getDuration() || 0) : 0; }
    setVolume(v) {
      this.volume = Math.max(0, Math.min(100, Math.round(v)));
      if (this.ready) { this.player.setVolume(this.volume); if (this.volume > 0) this.player.unMute(); }
    }
    snapRate(r) {
      let best = this.rates[0];
      for (const x of this.rates) if (Math.abs(x - r) < Math.abs(best - r)) best = x;
      return best;
    }
    // Next available rate strictly above (dir > 0) or below (dir < 0) r, or r itself at the end.
    stepRate(r, dir) {
      const list = dir > 0 ? this.rates : this.rates.slice().reverse();
      for (const x of list) if (dir > 0 ? x > r + 1e-6 : x < r - 1e-6) return x;
      return r;
    }
    _reset() { this._drifts = []; this._lastCt = -1; }

    // Start the video now (call from a click or key press so the browser allows sound).
    // During a count-in the song isn't due yet: cue it up silently inside the click so it is
    // buffered and allowed to play, and sync() starts it just ahead of its first beat.
    start(want, rate) {
      if (!this.ready) return;
      const p = this.player;
      p.setPlaybackRate(this.snapRate(rate));
      this._hold = performance.now() + SEEK_GAP; this._reset();
      if (want < 0) {
        p.mute(); p.seekTo(0, true); p.pauseVideo(); this._muted = true; this._hold = 0;
        return;
      }
      p.seekTo(want + this._lead * rate, true); p.playVideo(); this._check = true;
    }
    stop() { if (this.ready) { const s = this.player.getPlayerState(); if (s === 1 || s === 3) this.player.pauseVideo(); } this._reset(); }
    _unmute() { if (this._muted) { this._muted = false; this.setVolume(this.volume); } }

    // Call every animation frame. Keeps the video on the chart's clock.
    sync(engine) {
      if (!this.ready) return;
      const p = this.player;
      const state = p.getPlayerState();   // -1 unstarted, 0 ended, 1 playing, 2 paused, 3 buffering, 5 cued
      if (!engine.playing) { if (state === 1 || state === 3) p.pauseVideo(); this._reset(); return; }
      const want = engine.chartTimeAtCtx(engine.ctx.currentTime) + engine.opts.songOffset;
      const dur = p.getDuration() || Infinity;
      const rate = this.snapRate(engine.currentRate());
      // Start a little early, by the time a start usually takes, so the video is on time when the song begins.
      if (want < -this._lead * rate || want >= dur) { if (state === 1 || state === 3) p.pauseVideo(); this._reset(); return; }
      if (p.getPlaybackRate() !== rate) p.setPlaybackRate(rate);
      const now = performance.now();
      if (state !== 1 && state !== 3) {
        if (now < this._hold) return;
        p.seekTo(Math.max(0, want + this._lead * rate), true); p.playVideo(); this._unmute();
        this._hold = now + SEEK_GAP; this._reset(); this._check = true;
        return;
      }
      if (state === 3 || now < this._hold) return;   // buffering, or a seek still settling: wait
      this._unmute();
      // The API reports the video's time in steps, so only measure drift when a fresh value arrives.
      const ct = p.getCurrentTime();
      if (ct !== this._lastCt) {
        this._lastCt = ct;
        this._drifts.push(ct - want);
        if (this._drifts.length > 3) this._drifts.shift();
      }
      if (!this._drifts.length) return;
      const last = this._drifts[this._drifts.length - 1];
      const med = this._drifts.slice().sort((a, b) => a - b)[this._drifts.length >> 1];
      if (this._check && this._drifts.length === 3) {
        // Learn how late a seek lands, so the next one aims that far ahead.
        this._check = false;
        if (Math.abs(med) < 1) this._lead = Math.max(0, Math.min(1, this._lead - med / rate));
      }
      // A big jump (loop wrap, seek) fixes at once; small drift needs three readings in agreement.
      if (Math.abs(last) > 1 || (this._drifts.length === 3 && Math.abs(med) > DRIFT)) {
        p.seekTo(Math.max(0, want + this._lead * rate), true);
        this._hold = now + SEEK_GAP; this._reset(); this._check = true;
      }
    }
  }

  function errorText(code) {
    if (code === 2) return "That doesn't look like a valid YouTube video.";
    if (code === 5) return "This video can't play in an embedded player.";
    if (code === 100) return 'That video was removed or is private.';
    if (code === 101 || code === 150) return "The video's owner doesn't allow it to play outside YouTube. Try another upload of the song, or use External player.";
    if (code === 152 || code === 153) return 'YouTube refused to play here. Open Pocket with start.bat instead of the HTML file.';
    return `YouTube error ${code}.`;
  }

  window.PocketExternal = { parseTime, fmtTime, parseYouTube, YouTubeSource };
})();
