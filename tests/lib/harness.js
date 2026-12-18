// Loads the app's plain browser scripts into a Node VM with a fake window and a fake Web Audio clock,
// so the parsing, chart, kit and playback logic can be tested without a browser.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..');
const SCRIPTS = ['js/kit.js', 'js/soundfont.js', 'js/midi.js', 'js/chart.js', 'js/audio.js', 'js/external.js', 'js/store.js'];

// ---------- fake Web Audio ----------
class FakeParam {
  constructor(v = 0) { this.value = v; }
  setValueAtTime() {} linearRampToValueAtTime() {} exponentialRampToValueAtTime() {} cancelScheduledValues() {} setTargetAtTime() {}
}
class FakeNode {
  constructor(ctx) { this.ctx = ctx; this.gain = new FakeParam(1); this.frequency = new FakeParam(440); this.Q = new FakeParam(1);
    this.playbackRate = new FakeParam(1); this.pan = new FakeParam(0);
    this.threshold = new FakeParam(-24); this.ratio = new FakeParam(12); this.attack = new FakeParam(0.003); this.release = new FakeParam(0.25); this.knee = new FakeParam(30); }
  connect(n) { this.dest = n; return n; }
  disconnect() {}
  start(when) { this.startedAt = when; this.ctx.started.push(this); }
  stop(when) { this.stoppedAt = when; }
}
class FakeAudioContext {
  constructor() {
    this.currentTime = 0; this.sampleRate = 8000; this.state = 'running';
    this.outputLatency = 0; this.baseLatency = 0;
    this.destination = new FakeNode(this); this.started = [];
  }
  resume() { this.state = 'running'; return Promise.resolve(); }
  createGain() { return new FakeNode(this); }
  createOscillator() { return new FakeNode(this); }
  createBiquadFilter() { return new FakeNode(this); }
  createBufferSource() { return new FakeNode(this); }
  createBuffer(ch, len, rate) { const d = new Float32Array(len); return { length: len, sampleRate: rate || this.sampleRate, getChannelData: () => d }; }
  createDynamicsCompressor() { return new FakeNode(this); }
  createWaveShaper() { return new FakeNode(this); }
  createStereoPanner() { return new FakeNode(this); }
  createMediaElementSource() { return new FakeNode(this); }
}

// ---------- load app scripts ----------
function load({ alphaTab = false } = {}) {
  let perfNow = 0;
  const win = {
    console,
    AudioContext: FakeAudioContext,
    TextDecoder,
    performance: { now: () => perfNow },
    setInterval: () => 0, clearInterval: () => {}, // the tests drive the scheduler by hand
    setTimeout, clearTimeout,
    location: { protocol: 'http:', origin: 'http://localhost' },
  };
  win.window = win;
  const ctx = vm.createContext(win);
  for (const f of SCRIPTS) vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
  if (alphaTab) win.alphaTab = require(path.join(ROOT, 'vendor/alphaTab.min.js'));
  win.setPerfNow = (v) => { perfNow = v; };
  return win;
}

// Drive an Engine through simulated time, recording every click and drum hit it schedules.
// `start` runs after recording is hooked up (e.g. () => engine.play(0)), so the first scheduled batch is caught.
function record(engine, { until, step = 0.025, onStep, start } = {}) {
  const clicks = [], drums = [];
  engine.ensure();
  const origClick = engine._click.bind(engine), origDrum = engine._drum.bind(engine);
  engine._click = (when, accent, countIn, sub) => { clicks.push({ when, accent: !!accent, countIn: !!countIn, sub: !!sub }); origClick(when, accent, countIn, sub); };
  engine._drum = (when, n) => { drums.push({ when, n }); origDrum(when, n); };
  const ctx = engine.ctx;
  if (start) start();
  while (ctx.currentTime < until) {
    ctx.currentTime += step;
    if (onStep) onStep(ctx.currentTime);
    engine._schedule();
  }
  engine._click = origClick; engine._drum = origDrum;
  // Drop anything scheduled past the window we simulated.
  return { clicks: clicks.filter(c => c.when <= until), drums: drums.filter(d => d.when <= until) };
}

// ---------- tiny test runner ----------
const results = [];
let current = null;
function test(name, fn) {
  current = { name, ok: true, notes: [] };
  try { fn(); } catch (e) { current.ok = false; current.notes.push(e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : String(e)); }
  results.push(current);
}
function check(cond, msg) { if (!cond) { current.ok = false; current.notes.push(msg); } }
function near(a, b, tol, msg) { check(Math.abs(a - b) <= tol, `${msg}: got ${a}, expected ${b} ±${tol}`); }
function note(msg) { current.notes.push('info: ' + msg); }

function fixture(...p) { return fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', ...p)); }

module.exports = { ROOT, load, record, test, check, near, note, results, fixture, FakeAudioContext };
