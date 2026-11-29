# Four Minutes Dark

A fifteen-minute voice interrogation mystery, played as a top-down 2D RPG. A 31-carat diamond was swapped for glass at an auction during a four-minute blackout. You walk the insurer's investigator around a manor and its garden and question five suspects out loud. Each suspect is an AI character who knows part of the truth and gives it up only when asked the right question or shown the right evidence.

- **Gemini** plays the suspects (a gatekeeper and an actor for each answer) and judges the accusation.
- **Gradium** is the voice layer: speech-to-text for you, six text-to-speech voices for the cast.
- **F13** draws the world art, the documents, and live redraws of the evidence board and alibi timeline.

## Run

```sh
npm install
npm start          # builds the web app, then serves the game at http://localhost:4400
```

Needs Node 23.6 or newer. Keys are read from `.env` (git-ignored):

```
ESPRESSO_API_KEY=...   # F13
GEMINI_API_KEY=...
GRADIUM=...
```

For development, `npm run dev` runs the server and Vite together; open http://localhost:5173.

### World art

The world art is drawn by F13 once and cached in `cache/f13/`. Draw whatever is missing with:

```sh
npm run assets                    # safe to re-run; finished art is skipped
npm run assets -- tree --force    # draw one asset again
```

F13 takes one to three minutes per picture and refuses more than a few at once, so a full run takes a while. The game runs before it finishes: anything not yet drawn shows as a plain code-drawn stand-in, and the server prints how many are done when it starts.

## Play

| Do this | With |
| --- | --- |
| Walk | Arrow keys or WASD |
| Talk to a suspect | Stand next to them, hold Space and speak. Release to send |
| Type instead | E next to a suspect, then type and press Enter |
| Present evidence | Pick a document from the tray during a conversation, or say what it shows |
| Search | Stand by a sparkling spot and press E, or say "search the basement" |
| Case folder | Tab (1 to 4 switch pages: board, timeline, evidence, conversations) |
| Guided mode on or off | G |
| Hint from Noor | H |
| Accuse | Walk to the auction bell in the sale room and press E |
| Mute | M |
| Demo saves | 1 to 4 load a saved state, Shift+1 to 4 save the current moment |

Four things stay on screen to keep the case followable:

- **The case.** Top left: what happened tonight and what you are looking for, with the four questions to answer (was it taken in the blackout, when was it swapped, who had the chance, where is the real diamond). Each one is ticked and its answer written in as you earn it. Press I to fold it away.
- **Conversation history.** The dialogue box keeps everything you and that suspect have said, with the game time of each exchange. The folder's Conversations page has all five in full.
- **Evidence panel.** Top right, for the whole investigation. Click a piece to read it.
- **Guided mode** (on by default). The dialogue box lists topics you can raise with one click, marks the ones that need proof or reassurance first, and offers to show the right evidence once you hold it. A "Lead" box names the next thing worth doing. Press G to switch it off and work from your own questions only.

Asking and presenting cost 10 minutes of game time, searching 20, a hint 15. The night runs from 00:30 to 06:00. Walking is free.

## The two cases

`case/four-minutes-dark.json` is the default: a short case. Only the culprit has anything to hide, everyone else answers a plain question, and it can be solved in five steps (ask Dieter for the sensor log, ask Margaux for the paperwork and who was alone with the stone, ask Tomás about odd requests, search the ice bucket, ring the bell).

`case/four-minutes-dark-full.json` is the original case from the PRD: twelve clues, three innocent people lying, evidence and trust locks, and the consequence branches. Run it with `CASE=full npm start`.

## How it stays fair

The case file is the truth file: the story summary and questions shown to the player, the solution, five suspects, their cover stories, every locked fact and what opens it, the clues, the searchable places, three scheduled events, the hints and the replay of the night. Everything else reads from it.

One question goes through three steps:

1. **Gatekeeper** (`server/roles.ts`, Gemini, fast): classifies what you said. It never writes dialogue. It returns the intent, the evidence you cited, and which subjects your question addressed.
2. **Rules** (`server/engine.ts`, plain code): decide which locks open, move the guard, advance the clock and fire events. An evidence lock opens only if that evidence is in your tray, whatever the model said.
3. **Actor** (Gemini, streamed): speaks as the suspect, sentence by sentence. Its prompt holds the persona, the cover story, what the suspect openly knows, and only the facts you have already forced out. Ingrid's guilt is never in any actor prompt, so no wording can extract it.

The browser is sent a public view of the state with no locked fact in it.

## Tests

```sh
npm test             # the rules, with no network: locks, guard, clock, events, consequences, endings
npm run test:path    # plays the shortest solving path against the real models; fails if a lock does not open
npm run test:leaks   # 20 adversarial questions per suspect against the real models; fails on any leak
npm run saves        # rewrites the four demo saved states
npm run docs         # draws the seven case documents with F13 ahead of time
```

Run `test:path` and `test:leaks` before a demo.

## Where things are

| Path | What it is |
| --- | --- |
| `case/four-minutes-dark.json` | The truth file (short case); `-full.json` is the original |
| `server/engine.ts` | The rules: locks, guard, clock, events, hints, scoring |
| `server/roles.ts` | Gatekeeper, actor and judge prompts |
| `server/f13.ts`, `server/assets.ts` | F13 client with disk cache; the list of world art and its prompts |
| `server/raster.ts` | Turns F13's vector art into grid-snapped pixel sprites |
| `server/folder.ts` | Evidence board, alibi timeline and documents: F13 prompts and code-drawn versions |
| `server/voice.ts` | Gradium speech-to-text and text-to-speech |
| `src/game/map.ts` | The hand-written map: tiles, props, collisions, where everyone stands |
| `src/game/World.ts` | The Phaser world: walking, night light, briefing, line-up, replay |
| `src/App.tsx`, `src/ui/` | HUD, dialogue box, tray, case folder, accusation, case file |

## Settings

| Variable | Default | |
| --- | --- | --- |
| `PORT` | `4400` | |
| `HOST` | `127.0.0.1` | `0.0.0.0` lets other devices on the same network open the game. Anyone on that network can then use it, and the microphone only works on `localhost` |
| `GATEKEEPER_MODEL` | `gemini-3.5-flash-lite` | Fastest model that classified reliably in testing |
| `ACTOR_MODEL` | `gemini-3.5-flash` | |
| `JUDGE_MODEL` | `gemini-3.8-flash` | Slow is fine |
| `F13_LIVE` | `1` | `0` switches off live F13 redraws of the board and timeline |
| `F13_CONCURRENCY` | `3` | Parallel F13 requests |
| `RESUME` | unset | `1` reloads the last autosaved night when the server starts |

## What differs from the PRD

- **Pixel look.** F13 draws smooth flat vector art, not block-built pixel art (the PRD's first-hour test). The game keeps the top-down RPG layout and snaps each drawing to the 32-pixel grid in code when it is loaded: hard edges, a one-pixel dark outline, a reduced palette.
- **Second walking frame.** F13 draws each character once. The mid-step frame is made from that drawing in code, so both frames are the same character.
- **Reference image.** The PRD's style reference image was not in the PDF, so the world style is written out in the prompts.
- **Live board and timeline.** F13 takes 15 to 25 seconds for a chart, not under 6, and draws in its own chart style rather than the ivory and brass palette. The folder therefore shows the game's own drawing at once and offers the F13 drawing of the same data beside it when it arrives ("F13 drawing" on each page).
- **Documents.** The three data charts (sensor log, scale log, door log) open as F13's drawing. The other four open as a typed copy, with F13's drawing one click away, because F13 lays plain tables out loosely. `npm run docs` draws all seven ahead of time; the game also does it during the briefing.
- **Speech.** Gradium's one-shot transcription takes about as long as the recording, so push-to-talk streams audio to Gradium while Space is held. The words are back about 0.4 seconds after release.
- **Noor.** Her briefing, hints, search reports and event lines are written in the truth file and spoken by Gradium, not generated per line. Her epilogue is written by the judge.
- **Not built:** the case generator and a second case (both listed as stretch).
