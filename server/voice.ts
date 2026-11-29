// The voice layer (Gradium): speech-to-text for the player, text-to-speech for six voices.
import { createHash } from "node:crypto";
import { closeSync, createReadStream, createWriteStream, existsSync, mkdirSync, openSync, readSync, renameSync, statSync, writeSync } from "node:fs";
import type { ServerResponse } from "node:http";
import path from "node:path";
import { config } from "./config.ts";

const DIR = path.join(config.cacheDir, "tts");
mkdirSync(DIR, { recursive: true });

// Names the recogniser should prefer. Matching is per token, case and accent sensitive.
const KEYWORDS = [
  "Margaux", "Vidal", "Dieter", "Hahn", "Celeste", "Okafor", "Tomás", "Tomas", "Reyes", "Ingrid", "Solberg",
  "Halcyon", "Verreaux", "Noor", "blackout", "carat", "carats", "appraisal", "authentication", "gemologist",
];

// Story mode swaps in the names of the story being played.
let activeKeywords = KEYWORDS;
export function setKeywords(words: string[] | null) {
  activeKeywords = words?.length ? [...new Set(words)].slice(0, 60) : KEYWORDS;
}

export async function transcribe(wav: Buffer): Promise<string> {
  if (!config.gradiumKey) throw new Error("No Gradium key in .env (GRADIUM).");
  const cfg = { language: "en", keywords: { words: activeKeywords, boost: 3 } };
  const url = `${config.gradiumBase}/speech/asr?json_config=${encodeURIComponent(JSON.stringify(cfg))}`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "x-api-key": config.gradiumKey, "Content-Type": "audio/wav" },
    body: new Uint8Array(wav),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`Gradium speech-to-text ${response.status}: ${text.slice(0, 200)}`);
  const words: string[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const msg = JSON.parse(line);
      if (msg.type === "text" && msg.text) words.push(msg.text);
      if (msg.type === "error") throw new Error(`Gradium speech-to-text: ${msg.message ?? line.slice(0, 200)}`);
    } catch (error) {
      if (error instanceof SyntaxError) continue;
      throw error;
    }
  }
  return words.join(" ").replace(/\s+([.,!?])/g, "$1").trim();
}

// ---------- streaming speech-to-text ----------
// The REST endpoint takes about as long as the recording itself. For push-to-talk the audio
// is streamed to Gradium while the key is held, so the words are ready when it is released.

interface Live {
  ws: WebSocket;
  words: string[];
  ready: Promise<void>;
  ended: Promise<void>;
  error: string | null;
  timer: NodeJS.Timeout;
}
const live = new Map<string, Live>();

export function sttOpen(): string {
  if (!config.gradiumKey) throw new Error("No Gradium key in .env (GRADIUM).");
  const id = createHash("sha1").update(`${Date.now()}-${Math.random()}`).digest("hex").slice(0, 12);
  const url = `${config.gradiumBase.replace(/^http/, "ws")}/speech/asr`;
  // Node's WebSocket takes request headers as a second argument (not part of the browser API).
  const ws = new (WebSocket as unknown as new (url: string, init: { headers: Record<string, string> }) => WebSocket)(url, {
    headers: { "x-api-key": config.gradiumKey },
  });
  let onReady: () => void = () => {};
  let onEnd: () => void = () => {};
  const session: Live = {
    ws,
    words: [],
    error: null,
    ready: new Promise<void>((r) => (onReady = r)),
    ended: new Promise<void>((r) => (onEnd = r)),
    // Nobody holds a key for a minute: tidy up sessions that were never closed.
    timer: setTimeout(() => sttDrop(id), 60_000),
  };
  ws.onopen = () => {
    ws.send(JSON.stringify({
      type: "setup", model_name: "default", input_format: "pcm_16000",
      json_config: { language: "en", keywords: { words: activeKeywords, boost: 3 } },
    }));
  };
  ws.onmessage = (event) => {
    let msg: any;
    try {
      msg = JSON.parse(String(event.data));
    } catch {
      return;
    }
    if (msg.type === "ready") onReady();
    else if (msg.type === "text" && msg.text) session.words.push(msg.text);
    else if (msg.type === "end_of_stream") onEnd();
    else if (msg.type === "error") {
      session.error = msg.message ?? "speech-to-text failed";
      onReady();
      onEnd();
    }
  };
  ws.onerror = () => {
    session.error ??= "could not reach Gradium";
    onReady();
    onEnd();
  };
  ws.onclose = () => {
    onReady();
    onEnd();
  };
  live.set(id, session);
  return id;
}

export async function sttChunk(id: string, pcm: Buffer): Promise<boolean> {
  const session = live.get(id);
  if (!session || session.error) return false;
  await session.ready;
  if (session.error || session.ws.readyState !== WebSocket.OPEN) return false;
  session.ws.send(JSON.stringify({ type: "audio", audio: pcm.toString("base64") }));
  return true;
}

export async function sttClose(id: string): Promise<{ text: string; ok: boolean }> {
  const session = live.get(id);
  if (!session) return { text: "", ok: false };
  await session.ready;
  if (!session.error && session.ws.readyState === WebSocket.OPEN) {
    session.ws.send(JSON.stringify({ type: "end_of_stream" }));
    await Promise.race([session.ended, new Promise((r) => setTimeout(r, 4000))]);
  }
  const text = session.words.join(" ").replace(/\s+([.,!?])/g, "$1").trim();
  const ok = !session.error;
  sttDrop(id);
  return { text, ok };
}

function sttDrop(id: string) {
  const session = live.get(id);
  if (!session) return;
  clearTimeout(session.timer);
  try {
    session.ws.close();
  } catch {
    // already closed
  }
  live.delete(id);
}

// A streamed WAV does not know its own length. Once it is complete, write the real sizes in.
function fixWavSizes(file: string) {
  const size = statSync(file).size;
  if (size < 44) return;
  const fd = openSync(file, "r+");
  try {
    const head = Buffer.alloc(Math.min(size, 512));
    readSync(fd, head, 0, head.length, 0);
    const data = head.indexOf("data", 12, "ascii");
    if (head.toString("ascii", 0, 4) !== "RIFF" || data < 0) return;
    const u32 = Buffer.alloc(4);
    u32.writeUInt32LE(size - 8);
    writeSync(fd, u32, 0, 4, 4);
    u32.writeUInt32LE(size - data - 8);
    writeSync(fd, u32, 0, 4, data + 4);
  } finally {
    closeSync(fd);
  }
}

// Streams speech to the browser as it is produced, and keeps a copy on disk so that
// repeated lines (the briefing, hints, cover stories) play instantly next time.
export async function speak(voiceId: string, text: string, res: ServerResponse): Promise<void> {
  const hash = createHash("sha1").update(`${voiceId}\n${text}`).digest("hex").slice(0, 24);
  const file = path.join(DIR, `${hash}.wav`);
  if (existsSync(file)) {
    res.writeHead(200, { "Content-Type": "audio/wav", "Content-Length": statSync(file).size, "Cache-Control": "public, max-age=86400" });
    createReadStream(file).pipe(res);
    return;
  }
  if (!config.gradiumKey) throw new Error("No Gradium key in .env (GRADIUM).");
  const response = await fetch(`${config.gradiumBase}/speech/tts`, {
    method: "POST",
    headers: { "x-api-key": config.gradiumKey, "Content-Type": "application/json" },
    body: JSON.stringify({ text, voice_id: voiceId, output_format: "wav", only_audio: true }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok || !response.body) {
    const detail = await response.text().catch(() => "");
    throw new Error(`Gradium text-to-speech ${response.status}: ${detail.slice(0, 200)}`);
  }
  res.writeHead(200, { "Content-Type": "audio/wav", "Cache-Control": "no-store" });
  const tmp = `${file}.${process.pid}.${Date.now()}.part`;
  const out = createWriteStream(tmp);
  try {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      out.write(chunk);
      if (!res.destroyed) res.write(chunk);
    }
    await new Promise<void>((resolve) => out.end(resolve));
    fixWavSizes(tmp);
    renameSync(tmp, file);
  } catch {
    out.destroy();
  }
  res.end();
}
