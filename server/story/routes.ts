// Story mode over HTTP: write a story, walk its rooms, stream replies, serve its art.
// One story at a time, held in memory; every story written is also saved so it can be replayed,
// and the saved stories are what the next run is told not to repeat.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { ActResult, SavedStory, ScenarioArchetype, Story, StoryTurn, StoryView } from "../../shared/story.ts";
import { ARCHETYPES, STORY_SCHEMA } from "../../shared/story.ts";
import { config, missingKeys } from "../config.ts";
import { f13Cached } from "../f13.ts";
import { speak, setKeywords } from "../voice.ts";
import { ArtQueue, artPng, storyArt } from "./art.ts";
import { StoryEngine } from "./engine.ts";
import type { InteractResult } from "./engine.ts";
import { fallbackStory, writeStory } from "./generate.ts";
import { storyActor, storyGatekeeper } from "./roles.ts";

const DIR = path.join(config.savesDir, "stories");
mkdirSync(DIR, { recursive: true });

// Gradium voices from the classic cast, reused by gender. The sidekick keeps Noor's voice.
const VOICES = {
  sidekick: "7Qu2QSs0IjinH2yU",
  female: ["RrBVfXatVwccQ1SY", "hwprodc10s19s100", "MsHBgVs7A2gIyIaY"],
  male: ["yk2FCQroF3f6O5Zg", "dME3IWyZBvmh1n1q"],
};

interface Session {
  story: Story;
  engine: StoryEngine;
  art: ArtQueue;
  phase: StoryView["phase"];
}

let session: Session | null = null;
let writing = false;

// ---------- events ----------

const streams = new Set<ServerResponse>();
function view(): StoryView {
  if (session) return session.engine.view(session.art, session.phase);
  return {
    phase: writing ? "writing" : "none", room: "", visited: [], objectives: [], journal: [], pinned: [], inventory: [], revealed: {}, transcript: {},
    art: { rooms: {}, common: { done: 0, total: 0, ready: false }, versions: {}, items: [] },
  };
}
let pending: NodeJS.Timeout | null = null;
function broadcast() {
  // Art often finishes in bursts: send one update for the burst.
  if (pending) return;
  pending = setTimeout(() => {
    pending = null;
    const text = `event: view\ndata: ${JSON.stringify(view())}\n\n`;
    for (const res of streams) res.write(text);
  }, 150);
}

// ---------- stories on disk ----------

function saveStory(story: Story) {
  writeFileSync(path.join(DIR, `${story.id}.json`), JSON.stringify(story, null, 2));
}

// Saved stories in the current format, newest first. Older stories are left on disk but ignored.
export function recentStories(limit = 12): Story[] {
  return readdirSync(DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => ({ f, t: statSync(path.join(DIR, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t)
    .map(({ f }) => {
      try {
        const s = JSON.parse(readFileSync(path.join(DIR, f), "utf8")) as Story;
        return s.schema === STORY_SCHEMA ? s : null;
      } catch {
        return null;
      }
    })
    .filter((s): s is Story => !!s)
    .slice(0, limit);
}

// Whether a saved story is fully drawn means reading all its pictures, so the answer is kept:
// for good once it is yes, for half a minute while it is no.
const drawnMemo = new Map<string, { drawn: boolean; at: number }>();
function isDrawn(s: Story): boolean {
  const hit = drawnMemo.get(s.id);
  if (hit && (hit.drawn || Date.now() - hit.at < 30_000)) return hit.drawn;
  const drawn = storyArt(s).every((a) => f13Cached(a.prompt));
  drawnMemo.set(s.id, { drawn, at: Date.now() });
  return drawn;
}

function savedStories(): SavedStory[] {
  return recentStories().map((s) => ({ id: s.id, title: s.title, archetype: s.archetype, setting: s.setting, drawn: isDrawn(s) }));
}

function play(story: Story) {
  session?.art.stop();
  const art = new ArtQueue(story, () => broadcast());
  session = { story, engine: new StoryEngine(story), art, phase: "intro" };
  writing = false;
  // F13 starts on the first room (and the player and sidekick) at once, while the intro plays.
  art.start();
  setKeywords([
    story.sidekick.name,
    ...story.characters.flatMap((c) => c.name.split(/\s+/)),
    ...story.items.flatMap((i) => i.name.split(/\s+/).filter((w) => w.length > 3)),
  ]);
  broadcast();
}

async function newStory(theme?: string, archetype?: ScenarioArchetype) {
  session?.art.stop();
  session = null;
  writing = true;
  broadcast();
  const recent = recentStories(8);
  let story: Story;
  try {
    story = await writeStory({ theme, archetype, recent });
  } catch (error) {
    console.error("Using a built-in story:", (error as Error).message);
    story = fallbackStory(archetype, recent[0]?.title);
  }
  saveStory(story);
  console.log(`New story: ${story.title} (${story.archetype}, ${story.rooms.length} rooms, ${story.topology}, ${story.pattern})`);
  play(story);
}

function voiceOf(who: string): string | null {
  if (who === "sidekick") return VOICES.sidekick;
  if (!session) return null;
  const cast = session.story.characters;
  const c = cast.find((x) => x.id === who);
  if (!c) return null;
  const pool = VOICES[c.gender];
  const nth = cast.slice(0, cast.indexOf(c)).filter((x) => x.gender === c.gender).length;
  return pool[nth % pool.length];
}

// ---------- one exchange ----------

async function ask(res: ServerResponse, s: Session, who: string, text: string, picked: string[]) {
  const t0 = Date.now();
  const write = (m: StoryTurn) => res.write(JSON.stringify(m) + "\n");
  res.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
  const engine = s.engine;
  if (!text && picked.length) text = `Take a look at this: ${engine.item(picked[0])!.name}.`;
  write({ type: "heard", text });
  const gate = await storyGatekeeper(engine, who, text, picked);
  if (gate.intent === "unintelligible") {
    write({ type: "sentence", who, text: "Sorry, what was that?", i: 0 });
    write({ type: "done", ms: Date.now() - t0 });
    return res.end();
  }
  const opened = engine.opens(who, gate);
  const said: string[] = [];
  try {
    let i = 0;
    for await (const sentence of storyActor(engine, who, text, opened)) {
      said.push(sentence);
      write({ type: "sentence", who, text: sentence, i: i++ });
    }
  } catch (error) {
    console.error("Story actor failed:", (error as Error).message);
  }
  if (said.length === 0) {
    // The actor said nothing usable: say what is always safe.
    const c = engine.character(who)!;
    const line = opened.length ? opened.map((n) => n.reveals).join(" ") : c.knows[0] ?? "I don't know anything about that.";
    said.push(line);
    write({ type: "sentence", who, text: line, i: 0 });
  }
  const result = engine.talked(who, text, said.join(" "), opened);
  if (result.found.length) write({ type: "found", items: result.found });
  for (const line of result.lines) write({ type: "sidekick", text: line });
  if (engine.state.won) s.phase = "won";
  write({ type: "state", view: view() });
  write({ type: "done", ms: Date.now() - t0 });
  res.end();
  broadcast();
}

// ---------- routes ----------

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Send = (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;

function need(): Session {
  if (!session) throw new HttpError(409, "No story is being played.");
  return session;
}
function playing(): Session {
  const s = need();
  if (s.phase !== "play") throw new HttpError(409, "The story is not being played.");
  return s;
}

// After an action: the phase follows the engine, and everyone hears about it.
function settle(s: Session) {
  if (s.engine.state.won) s.phase = "won";
  else if (s.engine.state.lost) s.phase = "lost";
  broadcast();
}

// Handles /api/story/*. Returns false for any other path.
export async function storyRoute(req: IncomingMessage, res: ServerResponse, url: URL, send: Send, readJson: (req: IncomingMessage) => Promise<any>): Promise<boolean> {
  const p = url.pathname;
  if (!p.startsWith("/api/story")) return false;
  const post = req.method === "POST";
  try {
    if (p === "/api/story/state") {
      send(res, 200, { view: view(), saved: savedStories(), missingKeys: missingKeys(), doorWaitMs: config.doorWaitMs, archetypes: ARCHETYPES });
      return true;
    }

    if (p === "/api/story/events") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
      res.write(`event: view\ndata: ${JSON.stringify(view())}\n\n`);
      streams.add(res);
      req.on("close", () => streams.delete(res));
      return true;
    }

    if (p === "/api/story/new" && post) {
      const body = await readJson(req);
      if (typeof body.id === "string") {
        const file = path.join(DIR, `${body.id.replace(/[^a-z0-9_]/gi, "")}.json`);
        if (!existsSync(file)) throw new HttpError(404, "No saved story by that name.");
        const story = JSON.parse(readFileSync(file, "utf8")) as Story;
        if (story.schema !== STORY_SCHEMA) throw new HttpError(409, "That story was written for an older version of the game.");
        play(story);
      } else {
        if (writing) throw new HttpError(409, "A story is already being written.");
        const archetype = ARCHETYPES.some((a) => a.id === body.archetype) ? (body.archetype as ScenarioArchetype) : undefined;
        void newStory(typeof body.theme === "string" ? body.theme.slice(0, 300) : undefined, archetype);
      }
      send(res, 200, { view: view() });
      return true;
    }

    if (p === "/api/story/begin" && post) {
      const s = need();
      if (s.phase === "intro") s.phase = "play";
      s.art.focus(s.engine.state.room);
      send(res, 200, { view: view() });
      broadcast();
      return true;
    }

    if (p === "/api/story/ask" && post) {
      const s = playing();
      const body = await readJson(req);
      const who = String(body.who ?? "");
      if (!s.engine.inRoom(who)) throw new HttpError(400, "Nobody by that name is here.");
      const picked = (Array.isArray(body.picked) ? body.picked : []).filter((id: unknown) => typeof id === "string" && s.engine.holds(id));
      await ask(res, s, who, String(body.text ?? "").slice(0, 400).trim(), picked);
      return true;
    }

    // Touching a prop, using an item on it, or entering a code at it.
    if ((p === "/api/story/interact" || p === "/api/story/use" || p === "/api/story/code") && post) {
      const s = playing();
      const body = await readJson(req);
      const prop = String(body.prop ?? "");
      let result: InteractResult;
      if (p === "/api/story/interact") result = s.engine.interact(prop);
      else if (p === "/api/story/use") result = s.engine.use(String(body.item ?? ""), prop);
      else result = s.engine.enterCode(prop, String(body.code ?? "").slice(0, 80));
      settle(s);
      const out: ActResult = { ...result, view: view() };
      send(res, 200, out);
      return true;
    }

    // Through a door, or straight to a visited room from the map. If the room ahead is still
    // being drawn, the browser is told to wait and asks again with force once its wait is over.
    if ((p === "/api/story/move" || p === "/api/story/travel") && post) {
      const s = playing();
      const body = await readJson(req);
      const engine = s.engine;
      let target: string;
      if (p === "/api/story/move") {
        const door = engine.doors().find((d) => d.passage === body.passage);
        if (!door) throw new HttpError(400, "There's no way through there.");
        if (!door.open) {
          send(res, 200, { ok: false, text: door.lockedText, view: view() });
          return true;
        }
        target = door.to;
      } else target = String(body.room ?? "");
      s.art.focus(target);
      const progress = s.art.roomProgress(target);
      if (!progress.ready && !engine.state.visited.includes(target) && body.force !== true) {
        send(res, 200, { ok: false, waiting: true, to: target, progress, view: view() });
        return true;
      }
      const result = p === "/api/story/move" ? engine.move(String(body.passage)) : engine.travel(target);
      s.art.focus(engine.state.room);
      broadcast();
      send(res, 200, { ...result, waiting: false, view: view() });
      return true;
    }

    if (p === "/api/story/accuse" && post) {
      const s = playing();
      const body = await readJson(req);
      const evidence = (Array.isArray(body.evidence) ? body.evidence : []).filter((id: unknown) => typeof id === "string" && s.engine.holds(id));
      const result = s.engine.accuse(String(body.who ?? ""), evidence);
      settle(s);
      send(res, 200, { ...result, view: view() });
      return true;
    }

    if (p === "/api/story/hint" && post) {
      const s = need();
      const line = s.engine.hint();
      // The hint goes into the notebook, so everyone sees the new view.
      broadcast();
      send(res, 200, { line, view: view() });
      return true;
    }

    if (p === "/api/story/tts") {
      const who = url.searchParams.get("who") ?? "sidekick";
      const text = (url.searchParams.get("t") ?? "").slice(0, 600).trim();
      if (!text) throw new HttpError(400, "Nothing to say.");
      const voice = voiceOf(who);
      if (!voice) throw new HttpError(404, "Nobody by that name.");
      await speak(voice, text, res);
      return true;
    }

    const m = /^\/api\/story\/art\/([a-z0-9_]+)\.png$/.exec(p);
    if (m) {
      const s = need();
      const art = artPng(s.art, m[1]);
      if (!art) throw new HttpError(404, "No such picture.");
      send(res, 200, art.png, { "Content-Type": "image/png", "X-Source": art.source, "Cache-Control": "public, max-age=31536000, immutable" });
      return true;
    }

    throw new HttpError(404, "Not found.");
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    if (!res.headersSent) send(res, error.status, { error: error.message });
    else res.end();
    return true;
  }
}

// Loads a story at start-up (STORY=<saved id>), for rehearsed demos.
export function preloadStory(id: string | undefined) {
  if (!id) return;
  const file = path.join(DIR, `${id}.json`);
  if (!existsSync(file)) return void console.error(`No saved story ${id} in ${DIR}`);
  const story = JSON.parse(readFileSync(file, "utf8")) as Story;
  if (story.schema !== STORY_SCHEMA) return void console.error(`Saved story ${id} is in an older format.`);
  play(story);
}
