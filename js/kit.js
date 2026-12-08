// Drum kit layout, General MIDI percussion mapping, and the player's own kit setup.
(function () {
  'use strict';

  // Lanes, left to right as seen from the drum throne (right-handed kit).
  const LANES = [
    { id: 'hh',     name: 'Hi-hat',          short: 'HH', kind: 'cymbal', color: '#3dd6c6' },
    { id: 'crash',  name: 'Crash',           short: 'CR', kind: 'cymbal', color: '#ffd84d' },
    { id: 'snare',  name: 'Snare',           short: 'SN', kind: 'drum',   color: '#ff5468' },
    { id: 'tom1',   name: 'High tom',        short: 'T1', kind: 'drum',   color: '#4f9dff' },
    { id: 'tom2',   name: 'Mid tom',         short: 'T2', kind: 'drum',   color: '#8a6bff' },
    { id: 'floor',  name: 'Floor tom',       short: 'FT', kind: 'drum',   color: '#c65bff' },
    { id: 'floor2', name: 'Low floor tom',   short: 'F2', kind: 'drum',   color: '#ff6bd0' },
    { id: 'ride',   name: 'Ride',            short: 'RD', kind: 'cymbal', color: '#ff9f3a' },
    { id: 'crash2', name: 'Crash 2 / China', short: 'C2', kind: 'cymbal', color: '#fff0a8' },
  ];
  const KICK = { id: 'kick', name: 'Kick', short: 'BD', kind: 'kick', color: '#b6f36b' };
  const ALWAYS = ['snare']; // a kit always has a snare (and a kick)

  // GM key -> [default lane, style]. Styles change how a gem is drawn and how it sounds.
  const GM = {
    35: ['kick', 'kick'], 36: ['kick', 'kick'],
    37: ['snare', 'rim'], 38: ['snare', 'hit'], 39: ['snare', 'clap'], 40: ['snare', 'hit'],
    42: ['hh', 'closed'], 44: ['hh', 'pedal'], 46: ['hh', 'open'],
    41: ['floor2', 'hit'], 43: ['floor', 'hit'],
    45: ['tom2', 'hit'], 47: ['tom2', 'hit'],
    48: ['tom1', 'hit'], 50: ['tom1', 'hit'],
    49: ['crash', 'crash'], 55: ['crash', 'splash'],
    57: ['crash2', 'crash'], 52: ['crash2', 'china'],
    51: ['ride', 'ride'], 59: ['ride', 'ride'], 53: ['ride', 'bell'],
    56: ['ride', 'cowbell'], 54: ['hh', 'tambourine'],
  };

  const GM_NAMES = {
    35: 'Acoustic kick', 36: 'Kick', 37: 'Side stick', 38: 'Snare', 39: 'Hand clap', 40: 'Electric snare',
    41: 'Low floor tom', 42: 'Closed hi-hat', 43: 'High floor tom', 44: 'Pedal hi-hat', 45: 'Low tom',
    46: 'Open hi-hat', 47: 'Low-mid tom', 48: 'High-mid tom', 49: 'Crash 1', 50: 'High tom', 51: 'Ride',
    52: 'China', 53: 'Ride bell', 54: 'Tambourine', 55: 'Splash', 56: 'Cowbell', 57: 'Crash 2', 59: 'Ride 2',
  };

  // Where a note goes when the player's kit lacks its piece (first one present wins).
  const FALLBACK = {
    tom1: ['tom2', 'floor', 'floor2'],
    tom2: ['tom1', 'floor', 'floor2'],
    floor: ['floor2', 'tom2', 'tom1'],
    floor2: ['floor', 'tom2', 'tom1'],
    crash: ['crash2', 'ride', 'hh'],
    crash2: ['crash', 'ride', 'hh'],
    ride: ['crash', 'crash2', 'hh'],
    hh: ['ride', 'crash', 'crash2'],
  };

  const PRESETS = {
    five: { name: '5-piece: 3 toms, 1 crash, ride', pieces: ['hh', 'crash', 'snare', 'tom1', 'tom2', 'floor', 'ride'] },
    four: { name: '4-piece: 2 toms, 1 crash, ride', pieces: ['hh', 'crash', 'snare', 'tom1', 'floor', 'ride'] },
    two:  { name: '3 toms, 2 crashes, ride',        pieces: ['hh', 'crash', 'snare', 'tom1', 'tom2', 'floor', 'ride', 'crash2'] },
    full: { name: 'Everything',                     pieces: LANES.map(l => l.id) },
  };

  function defaultKit() {
    return { preset: 'five', pieces: PRESETS.five.pieces.slice(), doublePedal: false, kickGapMs: 110, map: {} };
  }

  function gmDefault(key) {
    const m = GM[key];
    return m ? { lane: m[0], style: m[1] } : { lane: null, style: 'hit' };
  }

  // Resolve the lane for a GM key on this kit. Returns null when the note is turned off or unknown.
  function resolve(key, kit) {
    const d = gmDefault(key);
    const lane = kit.map[key] != null ? kit.map[key] : d.lane;
    if (!lane || lane === 'off') return null;
    if (lane === 'kick' || ALWAYS.includes(lane) || kit.pieces.includes(lane)) return { lane, style: d.style };
    for (const f of FALLBACK[lane] || []) if (kit.pieces.includes(f)) return { lane: f, style: d.style, moved: true };
    return null;
  }

  window.PocketKit = { LANES, KICK, GM, GM_NAMES, PRESETS, FALLBACK, ALWAYS, defaultKit, gmDefault, resolve };
})();
