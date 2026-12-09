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
    url = String(url || '').trim().replace(/&amp;/g, '&');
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

  const LOAD_TIMEOUT = 8000; // ms to wait for the YouTube player before saying it didn't load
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
      this.onError = null;  // callback(message, code): the video can't play
      this.error = null;    // { code, message } while the current video can't play
      this._watch = 0;
      this._hold = 0;
      this._drifts = [];
      this._lastCt = -1;
      this._lead = 0.05;    // seconds a seek or start lags; learned as it plays
      this._raw = -1; this._rawAt = 0;
      this._lastC = null;
      this._check = false;
      this._muted = false;
    }

    async load(videoId) {
      this.videoId = videoId;
      this.ready = false;
      this.error = null;
      this._started = false;
      // If neither the API nor the player turns up, something (a blocker, no network) stopped it: say so.
      clearTimeout(this._watch);
      this._watch = setTimeout(() => { if (!this.ready && this.videoId === videoId && !this.error) this._fail('timeout'); }, LOAD_TIMEOUT);
      let YT;
      try { YT = await loadApi(); } catch (e) { this._fail('network'); return; }
      if (this.videoId !== videoId) return;
      if (this.player && this._playerReady) {
        this.player.cueVideoById(videoId);
        this.ready = true;
        this._afterReady();
        return;
      }
      if (this.player) return;   // the first player is still starting; it opens this.videoId when ready
      const vars = { playsinline: 1, rel: 0, modestbranding: 1, controls: 1, disablekb: 1 };
      if (/^https?:/.test(location.protocol)) vars.origin = location.origin;
      this.player = new YT.Player(this.mount, {
        width: '100%', height: '100%', videoId, playerVars: vars,
        events: {
          onReady: () => {
            this._playerReady = true;
            const vd = this.player.getVideoData ? (this.player.getVideoData() || {}).video_id : null;
            if (vd && vd !== this.videoId) this.player.cueVideoById(this.videoId);
            this.ready = true; this._afterReady();
          },
          onError: (e) => this._fail(e.data),
          onStateChange: (e) => this._probed(e.data),
        },
      });
    }
    _fail(code) {
      clearTimeout(this._watch);
      this._probing = false; clearTimeout(this._probeT);
      this.error = { code, message: errorText(code) };
      if (this.onError) this.onError(this.error.message, code);
    }
    _afterReady() {
      clearTimeout(this._watch);
      try {
        const r = this.player.getAvailablePlaybackRates();
        if (r && r.length) this.rates = r.slice().sort((a, b) => a - b);
      } catch (e) { /* keep defaults */ }
      this.setVolume(this.volume);
      if (this.onReady) this.onReady(this);
      this._probe();
    }
    // YouTube only reports a blocked video (owner disallows embedding) once it tries to play.
    // So play it silently for a moment right after loading: a blocked video fails now, with a
    // message, instead of sitting as a black box until you press play. It also buffers the start.
    _probe() {
      if (!this.ready || this.error || this._started) return;
      const p = this.player;
      this._probing = true;
      try { p.mute(); p.playVideo(); } catch (e) { this._probing = false; }
      clearTimeout(this._probeT);
      this._probeT = setTimeout(() => this._endProbe(), 4000);
    }
    _probed(state) {
      if (this._probing && state === 1) this._endProbe();
    }
    _endProbe() {
      if (!this._probing) return;
      this._probing = false;
      clearTimeout(this._probeT);
      if (this._started) return;   // you pressed play meanwhile: leave it to sync()
      try { this.player.pauseVideo(); this.player.seekTo(0, true); } catch (e) { /* player gone */ }
      if (!this._muted) this.setVolume(this.volume);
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
      this._started = true;
      if (this._probing) { this._probing = false; clearTimeout(this._probeT); if (want >= 0) this.setVolume(this.volume); }
      const p = this.player;
      p.setPlaybackRate(this.snapRate(rate));
      this._hold = performance.now() + SEEK_GAP; this._reset();
      if (want < 0) {
        p.mute(); p.seekTo(0, true); p.pauseVideo(); this._muted = true; this._hold = 0;
        return;
      }
      p.seekTo(want + this._lead * rate, true); p.playVideo(); this._check = true;
    }
    stop() { this._started = false; if (this.ready) { const s = this.player.getPlayerState(); if (s === 1 || s === 3) this.player.pauseVideo(); } this._reset(); }
    _unmute() { if (this._muted) { this._muted = false; this.setVolume(this.volume); } }

    // The video's current time, smoothed: the API reports it in steps (about 17 a second here), so
    // between reports it is carried forward with the playback rate. Null unless the video is playing.
    videoTime() {
      if (!this.ready || this.error) return null;
      const p = this.player;
      if (p.getPlayerState() !== 1) return null;
      const now = performance.now(), raw = p.getCurrentTime();
      if (raw !== this._raw) { this._raw = raw; this._rawAt = now; }
      return this._raw + (now - this._rawAt) / 1000 * p.getPlaybackRate();
    }

    // Call every animation frame. While the video plays, the video is the clock: the chart follows it
    // through the sync map (warp), so the video never has to seek to keep up (seeks stutter and land late).
    // When the chart jumps by itself (play, seek, loop), the video is sent to the matching place.
    sync(engine, warp) {
      if (!this.ready || this.error) return;
      warp = warp || engine.songWarp();
      const p = this.player;
      const state = p.getPlayerState();   // -1 unstarted, 0 ended, 1 playing, 2 paused, 3 buffering, 5 cued
      if (!engine.playing) { this._started = false; this._lastC = null; if (this._probing) return; if (state === 1 || state === 3) p.pauseVideo(); this._reset(); return; }
      const now = performance.now(), ct = engine.ctx.currentTime;
      const c = engine.chartTimeAtCtx(ct);
      // Did the chart jump on its own since the last frame?
      const jumped = this._lastC != null && Math.abs(c - (this._lastC + (ct - this._lastCtx) * this._lastR)) > 0.3;
      this._lastC = c; this._lastCtx = ct; this._lastR = engine.currentRate();
      const want = warp.toSong(c);
      const dur = p.getDuration() || Infinity;
      const rate = this.snapRate(engine.rate);
      // Start a little early, by the time a start usually takes, so the video is on time when the song begins.
      if (want < -this._lead * rate || want >= dur) { if (state === 1 || state === 3) p.pauseVideo(); this._reset(); this._playing = false; return; }
      if (p.getPlaybackRate() !== rate) p.setPlaybackRate(rate);
      const seek = () => {
        p.seekTo(Math.max(0, want + this._lead * rate), true); p.playVideo(); this._unmute();
        this._hold = now + SEEK_GAP; this._reset(); this._check = true; this.seeks = (this.seeks || 0) + 1;
      };
      if (jumped) { seek(); return; }
      if (state !== 1 && state !== 3) { if (now >= this._hold) seek(); return; }
      if (state === 3) {
        // Buffering mid-song: hold the chart where it is until the video plays again.
        if (this._playing && now >= this._hold) { engine.follow(c, 0, 1e9); this._lastR = 0; }
        return;
      }
      this._unmute();
      const vt = this.videoTime();
      if (vt == null) return;
      if (now < this._hold) {
        // Just started or seeked: measure how late it landed, to aim the next seek better, then take over.
        if (this._check && now > this._hold - SEEK_GAP / 2) {
          this._check = false;
          const late = want - vt;
          if (Math.abs(late) < 1) this._lead = Math.max(0, Math.min(1, this._lead + late / rate));
        }
        return;
      }
      this._playing = true;
      const target = warp.toChart(vt);
      // Very far apart and not because of the chart: someone scrubbed the video. The chart follows.
      engine.follow(target, rate / warp.slopeAt(target));
      this._lastC = engine.chartTimeAtCtx(ct); this._lastR = engine.currentRate();
    }
  }

  // What went wrong, and what to try, in words. Codes are the IFrame API's, plus our own.
  function errorText(code) {
    if (code === 2) return "YouTube says that link isn't a valid video. Copy the link again from the video's page.";
    if (code === 5) return "The video can't play in this browser's embedded player (YouTube error 5). Try another upload of the song, or use External player.";
    if (code === 100) return 'That video was removed or is private (YouTube error 100). Try another upload of the song.';
    if (code === 101 || code === 150) return `The video's owner doesn't allow it to play outside YouTube (error ${code}). Most official music videos block this. Search YouTube for another upload of the song (a lyric video, a live version or an "audio" upload often works), or switch to External player and play it in a YouTube tab.`;
    if (code === 152 || code === 153) return `YouTube refused to play here (error ${code}). Open Pocket with start.bat, not by double-clicking index.html.`;
    const brave = !!(window.navigator && window.navigator.brave);
    const shields = 'Brave Shields may be blocking it: click the lion icon in the address bar, turn Shields off for this page, then press Load again.';
    if (code === 'network') return brave ? `Couldn't load YouTube's player. ${shields}` : "Couldn't reach YouTube. Check your internet connection, then press Load again.";
    if (code === 'timeout') return brave ? `The YouTube player didn't load. ${shields}` : "The YouTube player didn't load. An ad or tracker blocker may be stopping it: allow youtube.com for this page, or open Pocket with start.bat, then press Load again.";
    return `YouTube couldn't play this video (error ${code}). Try another upload of the song, or use External player.`;
  }

  window.PocketExternal = { parseTime, fmtTime, parseYouTube, YouTubeSource, errorText, makeWarp: window.PocketAudio && window.PocketAudio.makeWarp };
})();
