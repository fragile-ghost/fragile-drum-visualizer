# Pocket: drum chart practice

A browser app for practicing drum parts. Open a drum chart, watch the notes travel down a highway onto a drum kit row, and slow down, loop and play along with the real song.

## Run it

Double-click `index.html`. It runs straight from the folder in Chrome, Edge or Firefox, with no install or build step. A built-in demo groove loads so there is something to play right away.

To play along with YouTube videos, double-click `start.bat` instead. It serves the folder at http://localhost:8765 and opens your browser there, because YouTube usually refuses to play inside a page opened straight from a file. It uses Python (`serve.py`) if you have it, otherwise a small PowerShell server (`serve.ps1`). Both tell the browser not to cache, so after an update you never get a mix of old and new files. Close its window to stop it. Use the address it opens (http://localhost:8765). YouTube blocks most music videos on a page at a bare IP address such as http://127.0.0.1:8765, so Pocket switches that address to localhost by itself.

Pocket remembers your session across a refresh: the last chart (and which drum part), each chart's song audio file (up to 50 MB), its YouTube link or external-player setup, the loop, the bar you were on, the speed, your kit and pad layout, and every other setting. Charts and songs are kept in the browser's IndexedDB, settings in localStorage. **Load demo** in the header goes back to the built-in groove.

## Charts it opens

- **MIDI** (`.mid`, `.midi`): drums are read from channel 10 using the General MIDI drum map. If a file has no channel 10, the busiest channel is used and you can switch channels under View, Drum part. Marker events become sections.
- **Guitar Pro** (`.gp`, `.gp3`, `.gp4`, `.gp5`, `.gpx`) and **MusicXML**: read with alphaTab. Repeats are played out, section markers become loop chips, and if a file has several drum tracks you can pick one.

A Songsterr download in either Guitar Pro or MIDI format should open.

## Practice tools

- Speed from 25% to 150%, with an optional speed trainer that adds a few percent on each loop pass.
- Bar looping: drag across the timeline, type bar numbers, or tap a section chip.
- Metronome (beats, 8ths or 16ths) and a 1 or 2 bar count-in, optionally before every loop.
- Synthesized drum sounds for the chart, so you can hear the part.
- Song sync, with three song sources (Sound, Song source). Each chart remembers its source and its own sync offset for each source. Press `,` or `.` while playing to nudge the offset by 10 ms (Shift for 50).
- Note speed, beat and bar lines, and a left-handed (mirrored) kit.

## Playing along with a song

- **Audio file**: load an MP3, WAV or similar and it plays in step with the chart. Slowing down keeps the song's pitch, and loops jump the song back too.
- **YouTube video**: paste a link and press Load. The video sits in a small box on the stage (drag its corner to resize, or hide it), and Pocket starts, pauses, loops and slows it with the chart. YouTube only offers certain speeds (usually 25%, 50%, 75%, 100%, 125%, 150%), so the speed control snaps to those. Pocket test-plays a video silently right after loading it, so if YouTube refuses it (many official music videos don't allow other sites to play them), a message in the video box says why and what to try: another upload of the song, or External player. Use `start.bat` for this mode.
- **External player** (Spotify, Apple Music, a YouTube tab, a CD, anything): Pocket can't control another app, so you start the chart by tapping. Enter the song length and, if you like, where the first chart note falls in the song. If the length is more than 2 seconds off the chart's, Pocket warns you it may be a different edit. Press **Arm** (or T), start the song, and tap Space, Enter or the screen on the first hit. If you paused partway, arm again and Pocket tells you which bar to tap on and roughly where it is in the song. Tap latency (30 ms to start with) makes up for tapping a touch after you hear the hit. While it plays, nudge with `,` `.` or the − + buttons on the stage. Speed stays at 100%, and looping and seeking are off, because Pocket can't slow down or rewind the other app.

**Why no direct Spotify control?** Spotify's Web Playback SDK only works with a Spotify Premium account, a developer app registered with Spotify, and a sign-in each time, so External player mode is the way to use Spotify.

### Lining the song up with the chart

Many MIDI exports start with empty bars (a count-in, or other instruments playing before the drums). Pocket skips them by default, so bar 1 is the first bar with a drum note, which is where a recording's drums line up; the chart info says how many were skipped. Untick **Skip empty bars at the start** (View card) for songs where you want those bars kept. Saved loops, positions and sync points move with the change.

A recording rarely matches a chart file exactly: a music video may have an intro before bar 1, and a band never holds the chart's exact tempo. Under Sound, **Sync points** fix both:

- **Quick setup (2 taps)** plays from the top. Press **P** (or tap the yellow prompt) on the first drum hit you hear: that pins the start. Keep playing, and press P again on the first beat of the bar it names, about three quarters through: that pins the tempo. Pocket then shows something like "The recording is 1.6% slower than the chart" and stretches the chart to match.
- **Add point (P)** pins any bar's first beat while the song plays, for songs that speed up or slow down: each stretch between points gets its own tempo. ◀ ▶ move a point to the previous or next bar, ✕ deletes it.
- **Tap the beat (B)**: tap B on every beat you hear (8 taps or more). Pocket shows the song's tempo next to the chart's (for example "Song 116.4 BPM · chart 117"), how steady your taps were, and how early or late the song's beat is. **Align beats** moves the sync so the beats line up, without changing the tempo (at most half a beat). **Also match tempo** pins the bars you tapped through to your taps, so the chart follows the song's tempo there.
- **Song intro:** when the song starts before bar 1, ⏮ / Home go to the song's 0:00. Nothing plays until bar 1: the screen shows "Drums in 6.2 s", then counts the last bar 4 3 2 1 on the beat (with clicks if the metronome is on). Seeking the video back into the intro works the same way. The count-in setting still applies when you start at bar 1 or later.
- The offset (and `,` `.`) still nudge everything by a few milliseconds on top.

Sync points are kept per chart and per song source. With YouTube, the video is the clock while it plays: the chart follows it, so it never has to jump the video around to keep up (in Brave the chart stays within about 6 ms of the video). Dragging the video's own progress bar moves the chart with it.

## Kit map view

By default the screen shows your kit as pads, and each note flies straight down its own coloured track into the piece you hit. A ring closes in on a pad just as its next note arrives. Press **Arrange pads** (top right of the stage) and drag each pad to where that piece sits on your real kit. Pads snap to a grid, and the layout is saved. **Reset pad positions** under View puts them back. The older straight-lane highway is still under View, Display.

## Fitting charts to your kit

Under **My kit**, pick a preset or tick the pieces you own (hi-hat, crash, snare, up to four toms, ride, a second crash or china). The highway shows only those pieces. Notes for pieces you don't have move to the closest one you do: an extra tom goes to its neighbour, a second crash, china or splash goes to your crash, and so on.

With a single kick pedal (the default), kicks that come faster than the gap you set (110 ms to start with) are drawn as dashed outlines. They're optional, so you can skip them and still follow the part.

**Note mapping for this chart** lists every drum sound in the open chart, with how many hits each has. You can send any sound to a different piece or turn it off. Your kit and mappings are saved in the browser.

Keys: Space play or pause, ← → bar back or forward, Home loop start, L loop, [ ] speed, M metronome, `,` `.` nudge sync, T arm (External player), Esc cancel arm.

## Code layout

| File | What it does |
| --- | --- |
| `js/midi.js` | Reads standard MIDI files |
| `js/kit.js` | Kit lanes, colours, the GM drum map, kit presets and fallback rules for missing pieces |
| `js/chart.js` | Builds the timed chart (notes, bars, beats, sections), Guitar Pro import, demo groove |
| `js/audio.js` | Playback clock, look-ahead scheduler, metronome, drum synth, song sync |
| `js/highway.js` | Canvas drawing: kit map view with draggable pads, and the straight-lane highway |
| `js/timeline.js` | Overview strip with sections, density, loop and playhead |
| `js/store.js` | Keeps the last chart and each chart's song in IndexedDB across refreshes |
| `js/external.js` | YouTube player sync (IFrame Player API) and time helpers for External player mode |
| `start.bat`, `serve.py`, `serve.ps1` | Serve the folder on localhost so YouTube embeds play |
| `js/app.js` | UI wiring and saved settings |
| `vendor/alphaTab.min.js` | alphaTab 1.9.0 (MPL-2.0), used only to read Guitar Pro and MusicXML files |

## Ideas for next steps

- Connect an electronic kit over Web MIDI and score your timing against the chart.
- Notation view under the highway.

## If something goes wrong

If Pocket's own code hits an error, a red bar at the bottom shows the error text (send that along when you report it) and offers **Clear saved data and reload**, in case saved settings are what trips it. A failure in one part, such as the YouTube player, no longer stops the notes from moving.
