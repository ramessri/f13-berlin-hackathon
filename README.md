# Pocket Mysteries

Every run is a new mystery, written by Gemini before you start and drawn by F13 while you play. Each one is a different kind of case, a different world and a different puzzle. One run is a whodunit on a 1934 Alpine express; the next is confirming a discovery on an orbital observatory. You explore connected rooms in a 2000s-style adventure game, question people out loud, search things, use items on other things, enter codes and walk back and forth to piece it together.

The original game, **Four Minutes Dark**, is still here at `/?classic`, unchanged (see below).

## Story mode

```sh
npm install
npm start          # http://localhost:4400
```

Keys in `.env` (git-ignored): `ESPRESSO_API_KEY` (F13), `GEMINI_API_KEY`, `GRADIUM`.

### Hosting (free, on Render)

`render.yaml` describes one free Render web service.

1. In Render, choose **New > Blueprint**, then pick this repository.
2. Enter the three keys when asked. They live only in Render, never in the repo.
3. Render builds with `npm ci && npm run build` and starts `node server/index.ts` on Node 24, then gives you an HTTPS address. The microphone works there.

Things to know:

- **It sleeps.** The free service sleeps after 15 minutes idle; the first visit after that takes 30–50 s to wake it.
- **Nothing on disk survives a restart.** Saved stories and drawn art go with it, so F13 redraws as people play.
- **One game for everyone.** The server holds one game at a time, so everyone with the link shares it.
- **Your keys pay for every visitor.** Anyone with the link uses your Gemini, F13 and Gradium quota.

On the title screen, press **New Adventure** to get a fresh kind of case and setting, or choose one (Whodunit, Discovery, Document hunt, Find them), or type your own setting or premise.

| Do this | With |
| --- | --- |
| Walk, go through a door | Arrow keys or WASD; walk into an open door |
| Talk | Walk up to someone, hold Space and speak, release to send |
| Type instead | E next to someone, type, Enter |
| Examine or search something | E next to it |
| Use an item on something | Pick it in the inventory (click or 1–9), then E next to the thing |
| Show an item or a statement | Pick it while talking and press "Show to…", or just mention it |
| Enter a code | E at the keypad or lock, then type it or hold Space and say it |
| Go back to a room | Walk there, or click it on the map |
| Accuse (whodunit) | "Make your accusation" once the evidence is in; click or say a name |
| Hint, mute, menu | H, M, Q |

### Kinds of case

| Kind | You win by |
| --- | --- |
| **Whodunit** | Naming the culprit once the key clues are found. Suspects have alibis and motives, and statements you collect can be shown to others to catch a lie. Two wrong accusations and the case goes cold. |
| **Discovery** | Gathering parts, readings or samples across the station or camp and using them at the main instrument |
| **Document hunt** | Tracking down clearances, ciphers and keys to unlock and recover a specific file |
| **Find them** | Following trails, witnesses and tools to a missing pet, person or object |

### How a run is built

1. **Code picks the frame, away from recent runs.** It chooses the kind of case, a setting, the room count (3 to 5) and how the rooms connect: a line, a hub, a corridor with a side room, or a loop. It also picks the puzzle pattern: fetching something from one room to use in another, catching a lie with evidence from elsewhere, combining clues from several rooms, or carrying a code from one room to another. None of these repeat the last run, and recent setting types are skipped. Code lays the rooms out on a grid, so every passage has a real wall and the map has real positions.
2. **Gemini writes everything in that frame** (`server/story/generate.ts`). This covers the places, their materials, 2 to 4 setting-specific props per room, 0 to 2 people per room, the passages and their locks, and a puzzle graph spanning the rooms. It also writes a HUD colour theme. Gemini is given the names, rooms, items and props of recent runs and told not to reuse them.
3. **The game checks the story can be finished** (`server/story/graph.ts`). A simulator plays it from the start room. It rejects circular requirements, rooms or steps that can never be reached, items nobody gives, codes the player is never shown, and dangling ids. It also rejects stories where nothing depends on another room. Small slips are fixed in code. Otherwise the reasons go back to Gemini for another try. After three tries, a hand-written story is used (`case/stories/`).

### How it stays fair

The rules are plain code (`server/story/engine.ts`). A puzzle step can be done only when its requirements are done, you hold any item it needs, and you are in its room doing the matching action. A fast Gemini call only classifies what you said: which of the person's open topics you asked about, and what you showed. What a person reveals goes into the actor's prompt only once the rules have opened it. A culprit's guilt is never in it at all, so no wording can get either out early. The browser never receives an untold secret, the culprit's motive or their confession.

The objectives list shows what can be done now, things in this room first, and says which room the rest are in. H gives a spoken hint that names the room to head back to.

### Art: the 2000s adventure look, drawn while you play

F13 draws every floor, wall, prop, person, item and passage. The prompts ask for an early-to-mid 2000s PC adventure style: shaded, pre-rendered 2.5D, realistic materials. Each prompt carries the run's own setting and art direction, so no two runs share pictures. The pictures are served smooth and high-resolution (`smoothSprite`, `smoothTile`, `smoothHead` in `server/raster.ts`). Tiles are cross-faded so they repeat without a seam. Classic mode keeps its pixel-art path unchanged.

- **A queue draws nearest first.** F13 starts on the start room the moment the story is written, while the intro plays, then works outward by distance through the room graph. It follows you as you move.
- **Stand-ins are themed until F13 finishes.** They are drawn in code from each room's own words: steel plating with rivets, flagstones, planks, lawn, carpet. F13's picture is swapped in live when it arrives.
- **Rooms have atmosphere** from their own light colour, a vignette, and particles chosen by Gemini: dust, pollen, starlight, glow, rain, snow, embers, bubbles or leaves.
- **Waits are short.** Entering a room for the first time while its art is still coming shows the progress and lets you in after `DOOR_WAIT_MS` (20 s) at most.
- **Cut-off characters are redrawn.** If F13 draws a character from the waist up, it is drawn once more as a full figure.
- **The map** in the sidebar shows every room on its grid, with passages dashed and padlocked while locked. Visited rooms show a live thumbnail made from their art, with a dot where you stand, and can be clicked to travel back. Unvisited rooms stay fogged and show only their progress. Every picture is listed as drawn, being drawn (with a timer) or waiting, under generic names.

### The interface

The interface is styled like a casual game: a bright blue backdrop, navy cards with thick dark outlines and a 3D drop edge, glossy two-tone buttons (yellow, green, red, blue), and Lilita One and Fredoka for type. Each run's theme adds a touch of its own colour.

The left sidebar has:

- a profile header (your character in a hexagon badge, the kind of case, rooms visited);
- counters for F13's pictures and the clues you hold. The green "+" asks for a hint;
- the goal, and three tabs:
  - **Goals:** what you can do now, each card saying whether it's in this room or which room to go to. In a whodunit, the Accuse button is here too.
  - **Notes, the case notebook:** a pinned **Keep in mind** card with every code you've been shown (and where it goes, or where you used it) and every locked door you've tried (and what it needs). Below that, a log of everything, newest first, filtered by Clues, Talk or Hints: what people told you, what you found or read, doors that opened, each hint and every conversation in short. A red count shows notes you haven't read.
  - **Map:** the room graph, filling in as F13 draws.
- buttons for a hint, sound, the map and the menu.

**No idle waits.**

- **While Gemini writes:** the writing screen shows how-to-play tips.
- **While the first room is drawn:** after the opening lines, the sidekick reads the story's backstory.
- **At the door of a room that isn't drawn yet:** a "Meanwhile…" scene tells that room's history and atmosphere line by line and shows who you'll meet. You go in once the room is ready and the current line has finished.

Gemini writes the backstory and room lore with each story, and any line that would give away a code is dropped.

| Path | What it is |
| --- | --- |
| `shared/story.ts` | The story schema: rooms, passages, characters, props, items, puzzle nodes, win conditions, theme |
| `server/story/generate.ts` | Archetypes, settings, patterns, anti-repetition, the Gemini prompt and schema, repair |
| `server/story/graph.ts` | Room-graph skeletons, the solvability simulator, validation, healing |
| `server/story/engine.ts` | The rules: moving, puzzle nodes, items, codes, accusations, objectives, the public view |
| `server/story/roles.ts` | Gatekeeper and actor for story characters |
| `server/story/art.ts` | Pictures per story, prompts, the F13 queue, themed stand-ins, PNGs |
| `server/story/routes.ts` | `/api/story/*`, voices, saved stories |
| `src/story/Room.ts`, `layout.ts` | The room (Phaser): floor plans, doors on any wall, lighting and particles |
| `src/story/StoryApp.tsx`, `MiniMap.tsx`, `story.css` | The interface |

Every story written is saved in `saves/stories/` and listed under "Play again" on the title screen. Stories saved before this version are ignored.

```sh
npm run story:write              # write one story with Gemini and print it
npm run story:draw               # draw every picture of the newest saved story ahead of time
npm run story:draw -- <id>       # ...or of a given one
STORY=<id> npm start             # start the server with that story loaded (for demos)
STORY_DEBUG=<folder> npm start   # keep Gemini's raw answers, to see why a story was rejected
```

| Variable | Default | |
| --- | --- | --- |
| `STORY_MODEL` | `gemini-3.5-flash` | Writes the story, about 20–40 s including checks |
| `DOOR_WAIT_MS` | `20000` | How long a first visit waits for the room's art |
| `F13_CONCURRENCY` | `3` | Parallel F13 requests (story mode and classic) |

---

# Four Minutes Dark (classic, `/?classic`)

A fifteen-minute voice interrogation mystery, played as a top-down 2D RPG. A 31-carat diamond was swapped for glass at an auction during a four-minute blackout. You walk the insurer's investigator around a manor and its garden and question five suspects out loud. Each suspect is an AI character who knows part of the truth and gives it up only when asked the right question or shown the right evidence.

- **Gemini** plays the suspects (a gatekeeper and an actor for each answer) and judges the accusation.
- **Gradium** is the voice layer: speech-to-text for you, six text-to-speech voices for the cast.
- **F13** draws the world art, the documents, and live redraws of the evidence board and alibi timeline.

## Run

```sh
npm install
npm start          # builds the web app, then serves the game: http://localhost:4400/?classic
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
- **Case generator:** built as story mode (above). It writes shorter, room-by-room mysteries rather than full interrogation cases like this one.
