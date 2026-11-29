// F13 (Espresso) client: words or a reference image in, one SVG out.
// Every result is cached on disk under a hash of the request, so replays are free
// and the demo path can be warmed in advance.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "./config.ts";

const DIR = path.join(config.cacheDir, "f13");
mkdirSync(DIR, { recursive: true });

export interface F13Image {
  mime: string;
  b64: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function f13Hash(prompt: string, image?: F13Image): string {
  const h = createHash("sha1").update(prompt);
  if (image) h.update(image.b64);
  return h.digest("hex").slice(0, 20);
}

export function f13Cached(prompt: string, image?: F13Image): string | null {
  const file = path.join(DIR, `${f13Hash(prompt, image)}.svg`);
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

// F13 refuses more than a few requests in the same second, so starts are spaced out.
const GAP_MS = Number(process.env.F13_GAP_MS) || 2500;
const MAX_ACTIVE = Number(process.env.F13_CONCURRENCY) || 3;
let nextStart = 0;
let active = 0;
const waiting: (() => void)[] = [];

async function slot(): Promise<void> {
  if (active >= MAX_ACTIVE) await new Promise<void>((r) => waiting.push(r));
  active++;
  const now = Date.now();
  const at = Math.max(now, nextStart);
  nextStart = at + GAP_MS;
  if (at > now) await sleep(at - now);
}
function release() {
  active--;
  waiting.shift()?.();
}

const inflight = new Map<string, Promise<string>>();

export class F13Error extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function f13(prompt: string, opts: { image?: F13Image; timeoutMs?: number; label?: string } = {}): Promise<string> {
  const cached = f13Cached(prompt, opts.image);
  if (cached) return Promise.resolve(cached);
  const hash = f13Hash(prompt, opts.image);
  const running = inflight.get(hash);
  if (running) return running;
  const job = request(prompt, hash, opts).finally(() => inflight.delete(hash));
  inflight.set(hash, job);
  return job;
}

async function request(prompt: string, hash: string, opts: { image?: F13Image; timeoutMs?: number; label?: string }): Promise<string> {
  if (!config.f13Key) throw new F13Error(0, "No F13 key in .env (ESPRESSO_API_KEY).");
  const content = opts.image
    ? [{ type: "text", text: prompt }, { type: "image_url", image_url: { url: `data:${opts.image.mime};base64,${opts.image.b64}` } }]
    : prompt;
  const body = JSON.stringify({ model: "espresso", messages: [{ role: "user", content }] });
  for (let attempt = 0; ; attempt++) {
    await slot();
    let response: Response;
    let text: string;
    try {
      response = await fetch(`${config.f13Base}/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${config.f13Key}`, "Content-Type": "application/json" },
        body,
        signal: AbortSignal.timeout(opts.timeoutMs ?? 300_000),
      });
      text = await response.text();
    } catch (error) {
      release();
      if (attempt < 3 && (error as Error)?.name !== "TimeoutError") {
        await sleep(3000 + attempt * 4000);
        continue;
      }
      throw new F13Error(0, `F13 did not answer: ${(error as Error)?.message ?? error}`);
    }
    release();
    // F13 answers 429 when starts are too close together and 5xx when it is overloaded.
    // Both pass: wait longer each time and try again.
    if ((response.status === 429 || response.status >= 500) && attempt < 7) {
      const base = response.status === 429 ? 3 + attempt * 3 : 8 + attempt * 8;
      const wait = Math.min(60, Math.max(base, Number(response.headers.get("retry-after")) || 0));
      await sleep(wait * 1000 + Math.random() * 3000);
      continue;
    }
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      // handled below
    }
    if (!response.ok) throw new F13Error(response.status, json?.error?.message || text.slice(0, 300) || response.statusText);
    const svg = json?.choices?.[0]?.message?.content;
    if (typeof svg !== "string" || !svg.includes("<svg")) throw new F13Error(response.status, "F13 answered without an SVG.");
    await writeFile(path.join(DIR, `${hash}.svg`), svg);
    await writeFile(path.join(DIR, `${hash}.txt`), `${opts.label ?? ""}\n${prompt}\n`);
    return svg;
  }
}
