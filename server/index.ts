// Four Minutes Dark: the game server. Holds the keys and the game state, talks to
// Gemini, Gradium and F13, and serves the built web app. One laptop, one session, no database.
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { networkInterfaces } from "node:os";
import path from "node:path";
import type { Line, PublicState, SuspectId, TurnMessage } from "../shared/types.ts";
import { assetList, assetPng } from "./assets.ts";
import { config, missingKeys } from "./config.ts";
import { Engine } from "./engine.ts";
import type { Gate, State } from "./engine.ts";
import { f13, f13Cached } from "./f13.ts";
import { boardPrompt, boardSvg, caseFilePrompt, docPrompt, docSvg, timelinePrompt, timelineSvg } from "./folder.ts";
import { actor, gatekeeper, judge } from "./roles.ts";
import { ROOT, loadTruth } from "./truth.ts";
import { preloadStory, storyRoute } from "./story/routes.ts";
import { speak, sttChunk, sttClose, sttOpen, transcribe } from "./voice.ts";

const truth = loadTruth();
mkdirSync(config.savesDir, { recursive: true });
const AUTOSAVE = path.join(config.savesDir, "autosave.json");

let engine = new Engine(truth);

// ---------- saving ----------

const slotFile = (slot: string) => path.join(config.savesDir, `${slot.replace(/[^a-z0-9_-]/gi, "") || "slot"}.json`);

function save(file = AUTOSAVE) {
  try {
    writeFileSync(file, JSON.stringify(engine.state, null, 2));
  } catch (error) {
    console.error("Could not save:", (error as Error).message);
  }
}

function load(file: string): boolean {
  if (!existsSync(file)) return false;
  engine = new Engine(truth, JSON.parse(readFileSync(file, "utf8")) as State);
  redraw();
  return true;
}

// ---------- live updates (server-sent events) ----------

const streams = new Set<ServerResponse>();
function broadcast(event: string, data: unknown) {
  const text = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of streams) res.write(text);
}

// ---------- F13 pages of the case folder ----------

// The newest F13 drawing of each page, and the data version it was drawn from.
const f13Pages: Record<"board" | "timeline", { version: number; svg: string } | null> = { board: null, timeline: null };
const requested = { board: "", timeline: "" };

function redraw() {
  if (!config.f13Live) return;
  for (const page of ["board", "timeline"] as const) {
    const version = engine.state.folder[page];
    const session = engine.state.session;
    const prompt = page === "board" ? boardPrompt(engine) : timelinePrompt(engine);
    if (requested[page] === prompt) continue;
    requested[page] = prompt;
    const empty = page === "board" ? engine.state.board.cards.length === 0 : engine.state.timeline.length <= 1;
    if (empty) {
      f13Pages[page] = null;
      continue;
    }
    f13(prompt, { label: `${page} v${version}`, timeoutMs: 120_000 })
      .then((svg) => {
        if (engine.state.session !== session) return;
        if (f13Pages[page] && f13Pages[page]!.version > version) return;
        f13Pages[page] = { version, svg };
        broadcast("folder", folderInfo());
      })
      .catch((error) => console.error(`F13 ${page} v${version}:`, error.message));
  }
}

function folderInfo() {
  return {
    live: config.f13Live,
    board: f13Pages.board?.version ?? 0,
    timeline: f13Pages.timeline?.version ?? 0,
    docs: Object.keys(truth.documents).filter((id) => f13Cached(docPrompt(engine, id)!)),
    caseFile: !!(engine.state.result && f13Cached(caseFilePrompt(engine)!)),
  };
}

// Documents are known up front, so they are drawn during the briefing and cached.
function warmDocuments() {
  for (const id of Object.keys(truth.documents)) {
    const prompt = docPrompt(engine, id)!;
    if (f13Cached(prompt)) continue;
    f13(prompt, { label: `document ${id}`, timeoutMs: 240_000 })
      .then(() => broadcast("folder", folderInfo()))
      .catch((error) => console.error(`F13 document ${id}:`, error.message));
  }
}

function view(): PublicState & { f13: ReturnType<typeof folderInfo> } {
  return { ...engine.public(), f13: folderInfo() };
}

function changed() {
  save();
  redraw();
  broadcast("state", view());
}

// ---------- http helpers ----------

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  const isBuffer = Buffer.isBuffer(body);
  const text = isBuffer ? body : typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": isBuffer ? "application/octet-stream" : typeof body === "string" ? "text/plain; charset=utf-8" : "application/json",
    "Cache-Control": "no-store",
    ...headers,
  });
  res.end(text);
}

async function readBody(req: IncomingMessage, limit = 12_000_000): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, "That is too large.");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage): Promise<any> {
  const raw = (await readBody(req, 200_000)).toString("utf8");
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, "Send JSON.");
  }
}

const isSuspect = (id: unknown): id is SuspectId => typeof id === "string" && !!engine.suspect(id);

// ---------- one question ----------

const FALLBACK_GATE: Gate = { intent: "ask", topic: "", presented: [], hits: [], near: [], repeat: false, triggers: [], search_place: null, addressed_to: null };

// Clock times written as digits that the suspect has no business knowing are dropped.
function allowedTimes(texts: string[]): Set<string> {
  const out = new Set<string>();
  for (const t of texts) for (const m of t.matchAll(/\b\d{1,2}[:.]\d{2}\b/g)) out.add(m[0].replace(".", ":"));
  return out;
}

async function ask(res: ServerResponse, id: SuspectId, question: string, picked: string[], topic: string | null) {
  const t0 = Date.now();
  const timings: Record<string, number> = {};
  const write = (m: TurnMessage) => res.write(JSON.stringify(m) + "\n");
  res.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });

  let gate: Gate;
  // A topic clicked in guided mode is already understood: no gatekeeper call is needed.
  const clicked = topic && !engine.lawyered(id) ? engine.topicGate(id, topic) : null;
  if (clicked) {
    gate = clicked.gate;
    question = clicked.question;
    write({ type: "heard", text: question });
  } else {
    try {
      gate = engine.lawyered(id) ? FALLBACK_GATE : await gatekeeper(engine, id, question, picked);
    } catch (error) {
      console.error("Gatekeeper failed:", (error as Error).message);
      gate = { ...FALLBACK_GATE, presented: picked };
    }
  }
  timings.gatekeeper = Date.now() - t0;

  const outcome = engine.resolveTurn(id, question, gate);
  write({
    type: "gate", intent: outcome.intent, opened: outcome.opened.length > 0, tell: !!outcome.tell,
    lawyered: outcome.kind === "lawyered" || engine.lawyered(id), cost: outcome.cost, ms: timings.gatekeeper,
  });

  if (outcome.kind === "search") {
    const found = engine.search(outcome.searchPlace!);
    write({ type: "noor", text: found.line });
  } else if (outcome.fixedLine) {
    const line: Line = outcome.fixedLine;
    write({ type: "sentence", who: line.who, text: line.text, emotion: line.emotion ?? "calm", i: 0, ms: Date.now() - t0 });
  } else if (outcome.brief) {
    const brief = outcome.brief;
    const allowed = allowedTimes([
      question, brief.suspect.cover_story, ...brief.suspect.open_knowledge, ...brief.revealed.map((f) => f.text), ...brief.opened.map((f) => f.text),
    ]);
    const said: string[] = [];
    try {
      let i = 0;
      for await (const s of actor(brief, question)) {
        const times = [...s.text.matchAll(/\b\d{1,2}[:.]\d{2}\b/g)].map((m) => m[0].replace(".", ":"));
        if (times.some((t) => !allowed.has(t))) continue;
        if (i === 0) timings.firstSentence = Date.now() - t0;
        said.push(s.text);
        write({ type: "sentence", who: id, text: s.text, emotion: outcome.opened.length ? "caught" : s.emotion, i: i++, ms: Date.now() - t0 });
      }
    } catch (error) {
      console.error("Actor failed:", (error as Error).message);
    }
    if (said.length === 0) {
      // The actor said nothing usable: fall back to what is always safe to say.
      const text = outcome.opened.length ? outcome.opened.map((f) => f.text).join(" ") : brief.suspect.cover_story;
      said.push(text);
      write({ type: "sentence", who: id, text, emotion: "guarded", i: 0, ms: Date.now() - t0 });
    }
    engine.remember(id, question, said.join(" "));
  }
  for (const text of outcome.noor) write({ type: "noor", text });
  if (engine.state.hintOffer && outcome.kind === "reply" && outcome.noor.length === 0 && engine.state.dry === 4) {
    write({ type: "noor", text: "Want a nudge, boss? Press H and I'll give you one." });
  }
  timings.total = Date.now() - t0;
  changed();
  write({ type: "state", state: view() });
  write({ type: "done", timings });
  res.end();
}

// ---------- routes ----------

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".ico": "image/x-icon", ".woff2": "font/woff2",
  ".wav": "audio/wav", ".mp3": "audio/mpeg",
};
const DIST = path.join(ROOT, "dist");
const SVG = { "Content-Type": "image/svg+xml; charset=utf-8" };

async function route(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", "http://localhost");
  const p = url.pathname;
  const post = req.method === "POST";

  // Story mode: generated mysteries, one room at a time.
  if (await storyRoute(req, res, url, send, readJson)) return;

  if (p === "/api/state") return send(res, 200, { state: view(), missingKeys: missingKeys(), assets: assetList(), briefing: truth.briefing });

  if (p === "/api/events") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
    res.write(`event: state\ndata: ${JSON.stringify(view())}\n\n`);
    streams.add(res);
    req.on("close", () => streams.delete(res));
    return;
  }

  if (p === "/api/new" && post) {
    engine = new Engine(truth);
    f13Pages.board = f13Pages.timeline = null;
    requested.board = requested.timeline = "";
    changed();
    return send(res, 200, { state: view() });
  }

  // Briefing: the documents are drawn in the background while Noor talks.
  if (p === "/api/briefing" && post) {
    warmDocuments();
    return send(res, 200, { ok: true });
  }
  if (p === "/api/start" && post) {
    if (engine.state.phase === "briefing") engine.state.phase = "investigation";
    warmDocuments();
    changed();
    return send(res, 200, { state: view() });
  }

  // Push-to-talk, streamed: open when the key goes down, send audio while it is held, close on release.
  if (p === "/api/stt/open" && post) return send(res, 200, { id: sttOpen() });
  if (p === "/api/stt/chunk" && post) {
    const pcm = await readBody(req, 2_000_000);
    return send(res, 200, { ok: await sttChunk(url.searchParams.get("id") ?? "", pcm) });
  }
  if (p === "/api/stt/close" && post) {
    const t = Date.now();
    const result = await sttClose(url.searchParams.get("id") ?? "");
    return send(res, 200, { ...result, ms: Date.now() - t });
  }

  if (p === "/api/stt" && post) {
    const wav = await readBody(req);
    if (wav.length < 2000) return send(res, 200, { text: "" });
    const t = Date.now();
    const text = await transcribe(wav);
    return send(res, 200, { text, ms: Date.now() - t });
  }

  if (p === "/api/tts") {
    const who = url.searchParams.get("who") ?? "noor";
    const text = (url.searchParams.get("t") ?? "").slice(0, 600).trim();
    if (!text) throw new HttpError(400, "Nothing to say.");
    const voice = who === "noor" ? truth.noor.voice_id : engine.suspect(who)?.voice_id;
    if (!voice) throw new HttpError(404, "Nobody by that name.");
    return speak(voice, text, res);
  }

  if (p === "/api/ask" && post) {
    const body = await readJson(req);
    if (engine.state.phase !== "investigation") throw new HttpError(409, "The investigation is not running.");
    if (!isSuspect(body.suspect)) throw new HttpError(400, "Unknown suspect.");
    const picked = Array.isArray(body.picked) ? body.picked.filter((c: unknown) => typeof c === "string" && engine.holds(c)) : [];
    let question = String(body.text ?? "").slice(0, 500).trim();
    if (!question && picked.length) question = "Look at this.";
    return ask(res, body.suspect, question, picked, typeof body.topic === "string" ? body.topic : null);
  }

  if (p === "/api/search" && post) {
    const body = await readJson(req);
    if (engine.state.phase !== "investigation") throw new HttpError(409, "The investigation is not running.");
    const result = engine.search(String(body.place ?? ""));
    changed();
    return send(res, 200, { ...result, state: view() });
  }

  if (p === "/api/hint" && post) {
    if (engine.state.phase !== "investigation") throw new HttpError(409, "The investigation is not running.");
    const result = engine.hint();
    changed();
    return send(res, 200, { ...result, state: view() });
  }

  if (p === "/api/accuse/begin" && post) {
    if (engine.state.phase === "investigation") engine.state.phase = "accusation";
    changed();
    return send(res, 200, { state: view() });
  }
  if (p === "/api/accuse/cancel" && post) {
    if (engine.state.phase === "accusation") engine.state.phase = "investigation";
    changed();
    return send(res, 200, { state: view() });
  }
  if (p === "/api/accuse" && post) {
    const body = await readJson(req);
    if (engine.state.phase !== "accusation") throw new HttpError(409, "Ring the bell first.");
    if (!isSuspect(body.who)) throw new HttpError(400, "Name one of the five.");
    const evidence = (Array.isArray(body.evidence) ? body.evidence : []).filter((c: unknown) => typeof c === "string" && engine.holds(c)).slice(0, 3);
    const theory = String(body.theory ?? "").slice(0, 1500);
    const verdict = await judge(engine, body.who, theory, evidence);
    engine.conclude(body.who, evidence, verdict);
    changed();
    const prompt = caseFilePrompt(engine);
    if (prompt && config.f13Live) {
      f13(prompt, { label: "case file", timeoutMs: 180_000 }).then(() => broadcast("folder", folderInfo())).catch(() => {});
    }
    return send(res, 200, { state: view() });
  }
  if (p === "/api/finish" && post) {
    if (engine.state.phase === "reveal") engine.state.phase = "ended";
    changed();
    return send(res, 200, { state: view() });
  }

  // Saved states, loaded with a key press during the demo.
  if (p === "/api/save" && post) {
    const body = await readJson(req);
    save(slotFile(String(body.slot ?? "1")));
    return send(res, 200, { ok: true });
  }
  if (p === "/api/load" && post) {
    const body = await readJson(req);
    if (!load(slotFile(String(body.slot ?? "1")))) throw new HttpError(404, "Nothing saved in that slot.");
    changed();
    return send(res, 200, { state: view() });
  }

  // World art.
  if (p === "/api/assets") return send(res, 200, assetList());
  let m = /^\/assets\/([a-z0-9_]+)\.png$/.exec(p);
  if (m) {
    const asset = assetPng(m[1]);
    if (!asset) throw new HttpError(404, "No such asset.");
    return send(res, 200, asset.png, { "Content-Type": "image/png", "X-Source": asset.source });
  }

  // Case folder pages. mode=f13 gives the F13 drawing if there is one, otherwise the code-drawn page.
  m = /^\/api\/folder\/(board|timeline)\.svg$/.exec(p);
  if (m) {
    const page = m[1] as "board" | "timeline";
    const wantF13 = url.searchParams.get("mode") === "f13";
    if (wantF13 && f13Pages[page]) return send(res, 200, f13Pages[page]!.svg, SVG);
    return send(res, 200, page === "board" ? boardSvg(engine) : timelineSvg(engine), SVG);
  }
  m = /^\/api\/doc\/([a-z0-9_]+)\.svg$/.exec(p);
  if (m) {
    if (!engine.holds(m[1])) throw new HttpError(404, "You do not hold that.");
    const prompt = docPrompt(engine, m[1]);
    const drawn = prompt && url.searchParams.get("mode") !== "code" ? f13Cached(prompt) : null;
    const svg = drawn ?? docSvg(engine, m[1]);
    if (!svg) throw new HttpError(404, "No such document.");
    return send(res, 200, svg, { ...SVG, "X-Source": drawn ? "f13" : "code" });
  }
  if (p === "/api/casefile.svg") {
    const prompt = caseFilePrompt(engine);
    const svg = prompt ? f13Cached(prompt) : null;
    if (!svg) throw new HttpError(404, "Not drawn yet.");
    return send(res, 200, svg, SVG);
  }

  if (p.startsWith("/api/")) throw new HttpError(404, "Not found.");

  // The built web app.
  const file = path.join(DIST, p === "/" ? "index.html" : p);
  if (!file.startsWith(DIST)) throw new HttpError(403, "No.");
  const target = existsSync(file) && statSync(file).isFile() ? file : path.join(DIST, "index.html");
  if (!existsSync(target)) return send(res, 200, "The web app is not built yet. Run: npm run build (or use npm run dev and open http://localhost:5173).");
  res.writeHead(200, { "Content-Type": MIME[path.extname(target)] ?? "application/octet-stream" });
  createReadStream(target).pipe(res);
}

const server = createServer((req, res) => {
  route(req, res).catch((error) => {
    const status = error instanceof HttpError ? error.status : 500;
    if (status === 500) console.error(error);
    if (!res.headersSent) send(res, status, { error: error.message || "Something went wrong." });
    else res.end();
  });
});

if (existsSync(AUTOSAVE) && process.env.RESUME === "1") load(AUTOSAVE);
preloadStory(process.env.STORY);

server.listen(config.port, config.host, () => {
  console.log(`Four Minutes Dark server: http://localhost:${config.port}`);
  if (config.host !== "127.0.0.1" && config.host !== "localhost") {
    const addresses = Object.values(networkInterfaces()).flat().filter((a) => a && a.family === "IPv4" && !a.internal).map((a) => a!.address);
    for (const a of addresses) console.log(`On this network: http://${a}:${config.port}  (anyone on the same network can open it; the microphone only works on localhost)`);
  }
  const missing = missingKeys();
  if (missing.length) console.log(`Missing keys in .env: ${missing.join(", ")}`);
  const list = assetList();
  console.log(`World art: ${list.filter((a) => a.source === "f13").length} of ${list.length} drawn by F13 (run "npm run assets" for the rest).`);
});
