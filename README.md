# Pocket: drum chart practice

A browser app for practicing drum parts. Open a drum chart, watch the notes travel down a highway onto a drum kit row, and slow down, loop and play along with the real song.

## Run it

Double-click `index.html`. It runs straight from the folder in Chrome, Edge or Firefox, with no install or build step. A built-in demo groove loads so there is something to play right away.

## Charts it opens

- **MIDI** (`.mid`, `.midi`): drums are read from channel 10 using the General MIDI drum map. If a file has no channel 10, the busiest channel is used and you can switch channels under View, Drum part. Marker events become sections.
- **Guitar Pro** (`.gp`, `.gp3`, `.gp4`, `.gp5`, `.gpx`) and **MusicXML**: read with alphaTab. Repeats are played out, section markers become loop chips, and if a file has several drum tracks you can pick one.

A Songsterr download in either Guitar Pro or MIDI format should open.

## Practice tools

- Speed from 25% to 150%, with an optional speed trainer that adds a few percent on each loop pass.
- Bar looping: drag across the timeline, type bar numbers, or tap a section chip.
- Metronome (beats, 8ths or 16ths) and a 1 or 2 bar count-in, optionally before every loop.
- Synthesized drum sounds for the chart, so you can hear the part.
- Song audio: load an MP3, WAV or similar, then set the sync offset in milliseconds. The offset is remembered per chart. Slowing down keeps the song's pitch.
- Note speed, beat and bar lines, and a left-handed (mirrored) kit.

## Kit map view

By default the screen shows your kit as pads, and each note flies straight down its own coloured track into the piece you hit. A ring closes in on a pad just as its next note arrives. Press **Arrange pads** (top right of the stage) and drag each pad to where that piece sits on your real kit. Pads snap to a grid, and the layout is saved. **Reset pad positions** under View puts them back. The older straight-lane highway is still under View, Display.

## Fitting charts to your kit

Under **My kit**, pick a preset or tick the pieces you own (hi-hat, crash, snare, up to four toms, ride, a second crash or china). The highway shows only those pieces. Notes for pieces you don't have move to the closest one you do: an extra tom goes to its neighbour, a second crash, china or splash goes to your crash, and so on.

With a single kick pedal (the default), kicks that come faster than the gap you set (110 ms to start with) are drawn as dashed outlines. They're optional, so you can skip them and still follow the part.

**Note mapping for this chart** lists every drum sound in the open chart, with how many hits each has. You can send any sound to a different piece or turn it off. Your kit and mappings are saved in the browser.

Keys: Space play or pause, ← → bar back or forward, Home loop start, L loop, [ ] speed, M metronome.

## Code layout

| File | What it does |
| --- | --- |
| `js/midi.js` | Reads standard MIDI files |
| `js/kit.js` | Kit lanes, colours, the GM drum map, kit presets and fallback rules for missing pieces |
| `js/chart.js` | Builds the timed chart (notes, bars, beats, sections), Guitar Pro import, demo groove |
| `js/audio.js` | Playback clock, look-ahead scheduler, metronome, drum synth, song sync |
| `js/highway.js` | Canvas drawing: kit map view with draggable pads, and the straight-lane highway |
| `js/timeline.js` | Overview strip with sections, density, loop and playhead |
| `js/app.js` | UI wiring and saved settings |
| `vendor/alphaTab.min.js` | alphaTab 1.9.0 (MPL-2.0), used only to read Guitar Pro and MusicXML files |

## Ideas for next steps

- Connect an electronic kit over Web MIDI and score your timing against the chart.
- Notation view under the highway.
