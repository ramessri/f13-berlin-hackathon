// Story-mode art: every picture a story needs, a queue that draws them with F13 nearest
// room first, and the smooth high-resolution PNGs served to the game.
//
// The look is an early-to-mid 2000s PC adventure game: detailed, shaded, setting-specific.
// Prompts carry the run's own setting and art direction, so no two runs share pictures.
// Until F13 has drawn something, a themed stand-in is served (steel plating with rivets,
// flagstones, planks, lawn...), and the browser swaps F13's picture in when it arrives.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ArtItem, ArtProgress, ArtStatus, Story, StoryProp } from "../../shared/story.ts";
import { artKey } from "../../shared/story.ts";
import { config } from "../config.ts";
import { f13, f13Cached, f13Hash } from "../f13.ts";
import { encodePng, renderSvg, smoothHead, smoothSprite, smoothTile, trimmedBox } from "../raster.ts";
import type { Pixels } from "../raster.ts";
import { distances } from "./graph.ts";

export type ArtKind = "floor" | "wall" | "prop" | "char" | "item" | "door" | "portrait";

export interface ArtSpec {
  key: string;
  kind: ArtKind;
  w: number; // largest size of the picture served, in pixels
  h: number;
  prompt: string;
  label: string; // what the mini map calls it: generic, so it gives nothing away
  rooms: string[]; // the rooms that need it; empty: every room (the player, the sidekick)
  order: number; // within a room, slowest and most visible first
  hint: string; // words the stand-in is themed from
  colour: string; // the stand-in's main colour
}

// ---------- prompts ----------

const DIRECTION = (s: Story) =>
  `Art direction: an early-to-mid 2000s PC adventure game, detailed hand-painted, pre-rendered 2.5D look with soft global lighting, realistic materials, bevels, highlights and shadows. ${s.style} The world is ${s.setting}.`;

const FLOOR = (s: Story, material: string) =>
  `A seamless square floor texture for a 2D adventure game, seen from directly above: ${material}. It fills the whole canvas edge to edge, evenly lit, with rich surface detail and subtle wear. No objects, no people, no border, no text. ${DIRECTION(s)}`;
const WALL = (s: Story, material: string) =>
  `A seamless square wall texture for a 2D adventure game, seen straight from the front: ${material}. It fills the whole canvas edge to edge, with trim, panel and material detail. No floor, no sky, no objects, no text. ${DIRECTION(s)}`;
const PROP = (s: Story, look: string, size: StoryProp["size"]) =>
  `A single ${size} object for a 2D adventure game: ${look}. Three-quarter view from slightly above, detailed shading, realistic materials with highlights. Isolated on a transparent background: no floor, no cast shadow, no text, nothing else. ${DIRECTION(s)}`;
const ITEM = (s: Story, look: string) =>
  `A small handheld item for a 2D adventure game inventory: ${look}. Three-quarter view, detailed shading and crisp highlights, centred. Isolated on a transparent background, nothing else, no text. ${DIRECTION(s)}`;
const DOOR = (s: Story, look: string) =>
  `A passage between rooms for a 2D adventure game, seen straight from the front: ${look}, set in its frame. Detailed shading and materials. Isolated on a transparent background, no surrounding wall, no text. ${DIRECTION(s)}`;
const CHAR = (s: Story, look: string) =>
  `A full-body character for a 2D adventure game: ${look}. Standing, facing the viewer in a slight three-quarter pose, realistic adult proportions (not chibi, not a cartoon), detailed shading and clothing folds. The whole body from head to feet, isolated on a transparent background, nothing else, no text. ${DIRECTION(s)}`;
const PORTRAIT = (s: Story, look: string) =>
  `A head-and-shoulders portrait for a 2D adventure game dialogue window: ${look}. Facing the viewer, friendly and alert, realistic proportions, detailed shading and lighting. Isolated on a transparent background, nothing else, no text. ${DIRECTION(s)}`;

const PROP_SIZE: Record<StoryProp["size"], number> = { small: 176, medium: 240, large: 300 };

// F13 sometimes draws a character from the waist up. A figure that is not clearly taller than
// it is wide is drawn once more with this added, and that drawing is used from then on.
const FULL_FIGURE = " The whole figure must be visible and standing, from the top of the head down to the shoes.";
// Measuring means rendering the drawing, so each drawing is measured once.
const bustMemo = new Map<string, boolean>();
const isBust = (svg: string | null) => {
  if (!svg) return false;
  const key = f13Hash(svg);
  const known = bustMemo.get(key);
  if (known !== undefined) return known;
  let bust = false;
  try {
    const b = trimmedBox(svg);
    bust = b.h / b.w < 1.35;
  } catch {
    bust = false;
  }
  bustMemo.set(key, bust);
  return bust;
};
function charPrompt(s: Story, look: string): string {
  const base = CHAR(s, look);
  return isBust(f13Cached(base)) ? base + FULL_FIGURE : base;
}

export function storyArt(story: Story): ArtSpec[] {
  const out: ArtSpec[] = [
    { key: "player", kind: "char", w: 150, h: 280, prompt: charPrompt(story, story.player.look), label: "you", rooms: [], order: 1, hint: story.player.look, colour: story.theme.accent },
    // The partner briefs you before room 1, so their portrait is the very first picture drawn.
    { key: "sidekick", kind: "portrait", w: 256, h: 256, prompt: PORTRAIT(story, story.sidekick.look), label: "sidekick", rooms: [], order: -1, hint: story.sidekick.look, colour: story.theme.accent2 },
  ];
  for (const r of story.rooms) {
    // F13 is slowest on textures, so the floor starts first.
    out.push({ key: artKey.floor(r.id), kind: "floor", w: 128, h: 128, prompt: FLOOR(story, r.floor), label: "floor", rooms: [r.id], order: 0, hint: r.floor, colour: r.light });
    out.push({ key: artKey.wall(r.id), kind: "wall", w: 128, h: 128, prompt: WALL(story, r.wall), label: "walls", rooms: [r.id], order: 3, hint: r.wall, colour: r.light });
  }
  for (const c of story.characters) {
    out.push({ key: artKey.char(c.id), kind: "char", w: 150, h: 280, prompt: charPrompt(story, c.look), label: c.suspect ? "suspect" : "character", rooms: [c.room], order: 2, hint: c.look, colour: story.theme.accent2 });
  }
  story.props.forEach((p, i) => {
    const s = PROP_SIZE[p.size];
    out.push({ key: artKey.prop(p.id), kind: "prop", w: s, h: s, prompt: PROP(story, p.look, p.size), label: "object", rooms: [p.room], order: 4 + (i % 3) * 0.1, hint: `${p.name} ${p.look}`, colour: story.theme.accent });
  });
  for (const it of story.items) {
    if (it.kind === "testimony") continue; // a statement has no picture
    const giver = story.puzzle.find((n) => n.gives.includes(it.id));
    out.push({ key: artKey.item(it.id), kind: "item", w: 128, h: 128, prompt: ITEM(story, it.look), label: it.kind === "document" ? "document" : "item", rooms: giver ? [giver.room] : [], order: 6, hint: `${it.name} ${it.look}`, colour: story.theme.accent2 });
  }
  for (const p of story.passages) {
    out.push({ key: artKey.door(p.id), kind: "door", w: 200, h: 220, prompt: DOOR(story, p.look), label: "passage", rooms: [p.a, p.b], order: 5, hint: p.look, colour: story.theme.accent });
  }
  return out;
}

// ---------- the queue ----------

// How a picture is drawn. Tests pass their own, so the queue can be checked without F13.
export interface ArtDeps {
  draw: (spec: ArtSpec) => Promise<unknown>;
  cached: (spec: ArtSpec) => boolean;
  redo?: (spec: ArtSpec) => string | null; // a better prompt, when the drawing came out wrong
}
const F13_DEPS: ArtDeps = {
  draw: (spec) => f13(spec.prompt, { label: `story ${spec.key}`, timeoutMs: 240_000 }),
  cached: (spec) => !!f13Cached(spec.prompt),
  redo: (spec) => (spec.kind === "char" && !spec.prompt.endsWith(FULL_FIGURE) && isBust(f13Cached(spec.prompt)) ? spec.prompt + FULL_FIGURE : null),
};

const MAX_ACTIVE = Number(process.env.F13_CONCURRENCY) || 3;

export class ArtQueue {
  readonly specs: ArtSpec[];
  readonly story: Story;
  private status = new Map<string, ArtStatus>();
  private running = 0;
  private distance: Map<string, number>;
  private stopped = false;
  private onChange: (key: string, event: "start" | "end") => void;
  private deps: ArtDeps;
  private startedAt = new Map<string, number>();
  private took = new Map<string, number>();

  constructor(story: Story, onChange: (key: string, event: "start" | "end") => void, deps: ArtDeps = F13_DEPS) {
    this.story = story;
    this.onChange = onChange;
    this.deps = deps;
    this.specs = storyArt(story);
    this.distance = distances(story, story.start);
    for (const s of this.specs) this.status.set(s.key, deps.cached(s) ? "done" : "pending");
  }

  start() {
    this.pump();
  }

  stop() {
    this.stopped = true;
  }

  // The player is in a new room: it and its neighbours go to the front of the queue.
  focus(room: string) {
    this.distance = distances(this.story, room);
    this.pump();
  }

  private rank(s: ArtSpec): number {
    const d = s.rooms.length ? Math.min(...s.rooms.map((r) => this.distance.get(r) ?? 9)) : 0;
    return d * 10 + s.order;
  }

  private pump() {
    while (!this.stopped && this.running < MAX_ACTIVE) {
      const next = this.waitingSpecs()[0];
      if (!next) return;
      this.status.set(next.key, "running");
      this.running++;
      const t = Date.now();
      this.startedAt.set(next.key, t);
      // Tell the browser at once, so the map shows what F13 is drawing right now.
      this.onChange(next.key, "start");
      this.deps.draw(next)
        .then(() => {
          const better = this.deps.redo?.(next);
          if (!better) return;
          console.log(`F13 drew ${next.key} cut off; drawing it again as a full figure`);
          next.prompt = better;
          return this.deps.draw(next);
        })
        .then(() => {
          this.status.set(next.key, "done");
          this.took.set(next.key, Date.now() - t);
          console.log(`F13 drew ${next.key} in ${((Date.now() - t) / 1000).toFixed(0)} s`);
        })
        .catch((error) => {
          this.status.set(next.key, "failed");
          console.error(`F13 could not draw ${next.key}:`, error.message);
        })
        .finally(() => {
          this.running--;
          if (!this.stopped) this.onChange(next.key, "end");
          this.pump();
        });
    }
  }

  private waitingSpecs(): ArtSpec[] {
    return this.specs.filter((s) => this.status.get(s.key) === "pending").sort((a, b) => this.rank(a) - this.rank(b));
  }

  // The order F13 will take the waiting pictures in.
  waiting(): string[] {
    return this.waitingSpecs().map((s) => s.key);
  }

  private progress(list: ArtSpec[]): ArtProgress {
    // A picture F13 gave up on counts as finished: its stand-in is final.
    const done = list.filter((s) => ["done", "failed"].includes(this.status.get(s.key)!)).length;
    return { done, total: list.length, ready: done === list.length };
  }

  roomProgress(room: string): ArtProgress {
    return this.progress(this.specs.filter((s) => s.rooms.includes(room)));
  }

  commonProgress(): ArtProgress {
    return this.progress(this.specs.filter((s) => s.rooms.length === 0));
  }

  allDone(): boolean {
    return this.specs.every((s) => ["done", "failed"].includes(this.status.get(s.key)!));
  }

  // Every picture with its state, for the map. elapsed is how long a running one has taken so far.
  items(): ArtItem[] {
    const now = Date.now();
    return this.specs.map((s) => {
      const status = this.status.get(s.key)!;
      const item: ArtItem = { key: s.key, rooms: s.rooms, label: s.label, status };
      if (status === "running") item.elapsed = now - (this.startedAt.get(s.key) ?? now);
      const ms = this.took.get(s.key);
      if (ms !== undefined) item.ms = ms;
      return item;
    });
  }

  // Version of each picture as the browser should load it: changes when F13's drawing arrives.
  versions(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const s of this.specs) {
      const svg = this.deps.cached(s) ? f13Cached(s.prompt) : null;
      out[s.key] = svg ? f13Hash(svg) : "code";
    }
    // Portraits are cut from the full-length drawing.
    for (const c of this.story.characters) out[artKey.face(c.id)] = out[artKey.char(c.id)];
    return out;
  }

  spec(key: string): ArtSpec | undefined {
    return this.specs.find((s) => s.key === key);
  }
}

// ---------- stand-ins ----------
// Drawn in code from the room's own words, so even before F13 a steel corridor looks like
// steel and a lawn like a lawn.

type Material = "metal" | "grass" | "stone" | "wood" | "carpet" | "tile" | "sand" | "water" | "snow" | "paper";

export function materialOf(words: string): Material {
  const w = words.toLowerCase();
  const has = (re: RegExp) => re.test(w);
  if (has(/snow|ice\b|frost/)) return "snow";
  if (has(/water|pool|pond|aquarium/)) return "water";
  if (has(/steel|titanium|metal|plating|bulkhead|alumin|chrome|iron|grate|grating|rivet|hull|duralloy/)) return "metal";
  if (has(/grass|lawn|moss|meadow|hedge|leaf|leaves|foliage|turf|ivy|boxwood/)) return "grass";
  if (has(/carpet|rug|velvet|fabric|felt|tapestry/)) return "carpet";
  if (has(/tile|checker|linoleum|mosaic/)) return "tile";
  if (has(/wood|plank|board|parquet|oak|deck|mahogany|walnut|timber|panel/)) return "wood";
  if (has(/sand|dirt|earth|gravel|soil|mud|ash/)) return "sand";
  if (has(/paper|book|shelf|shelves|archive|file/)) return "paper";
  return "stone";
}

const BASE: Record<Material, string> = {
  metal: "#5d6773", grass: "#4c7a3a", stone: "#7d776d", wood: "#7a5434", carpet: "#6b2c34",
  tile: "#b9b4a8", sand: "#a68a62", water: "#2f6d8f", snow: "#dfe7ee", paper: "#8a6a44",
};

function seeded(key: string) {
  let h = createHash("sha1").update(key).digest().readUInt32LE(0);
  return () => {
    h = (h * 1664525 + 1013904223) >>> 0;
    return h / 2 ** 32;
  };
}

const shade = (hexc: string, amt: number) => {
  const n = parseInt(hexc.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => Math.max(0, Math.min(255, Math.round(amt < 0 ? c * (1 + amt) : c + (255 - c) * amt))));
  return `#${ch.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
};

// A seamless texture: every shape that crosses an edge is drawn again on the other side.
function textureSvg(spec: ArtSpec, wall: boolean): string {
  const S = 128;
  const m = materialOf(spec.hint);
  const base = BASE[m];
  const r = seeded(spec.key);
  let body = "";
  const wrap = (draw: (dx: number, dy: number) => string) => {
    for (const dx of [-S, 0, S]) for (const dy of [-S, 0, S]) body += draw(dx, dy);
  };
  if (m === "metal") {
    body += `<rect width="${S}" height="${S}" fill="url(#g)"/>`;
    for (const o of [0, 64]) body += `<rect x="${o + 1}" y="1" width="62" height="${wall ? 126 : 62}" fill="none" stroke="${shade(base, 0.25)}" stroke-width="1.5"/><rect x="${o}" y="0" width="64" height="${wall ? 128 : 64}" fill="none" stroke="${shade(base, -0.45)}" stroke-width="1"/>`;
    if (!wall) body += `<rect x="0" y="64" width="${S}" height="1" fill="${shade(base, -0.45)}"/>`;
    for (const x of [6, 58, 70, 122]) for (const y of wall ? [6, 122] : [6, 58, 70, 122]) body += `<circle cx="${x}" cy="${y}" r="2.2" fill="${shade(base, 0.35)}"/><circle cx="${x + 0.6}" cy="${y + 0.6}" r="2.2" fill="${shade(base, -0.4)}" opacity="0.5"/>`;
    if (wall) body += `<rect x="0" y="54" width="${S}" height="10" fill="${shade(base, -0.3)}"/><rect x="0" y="54" width="${S}" height="2" fill="${shade(base, 0.3)}"/>`;
  } else if (m === "grass") {
    body += `<rect width="${S}" height="${S}" fill="${base}"/>`;
    for (let i = 0; i < 160; i++) {
      const x = r() * S, y = r() * S, h = 4 + r() * 7, c = shade(base, (r() - 0.4) * 0.6), bx = (r() - 0.5) * 3, ex = (r() - 0.5) * 4;
      wrap((dx, dy) => `<path d="M${x + dx} ${y + dy} q${bx} ${-h / 2} ${ex} ${-h}" stroke="${c}" stroke-width="1.6" fill="none" stroke-linecap="round"/>`);
    }
  } else if (m === "wood") {
    if (wall) {
      for (let i = 0; i < 4; i++) {
        const x = i * 32;
        body += `<rect x="${x}" y="0" width="32" height="${S}" fill="${shade(base, (r() - 0.5) * 0.25)}"/><rect x="${x}" y="0" width="1.5" height="${S}" fill="${shade(base, -0.5)}"/><rect x="${x + 1.5}" y="0" width="1" height="${S}" fill="${shade(base, 0.25)}"/>`;
      }
    } else {
      const ph = S / 4;
      for (let i = 0; i < 4; i++) {
        body += `<rect x="0" y="${i * ph}" width="${S}" height="${ph}" fill="${shade(base, (r() - 0.5) * 0.25)}"/><rect x="0" y="${i * ph}" width="${S}" height="1.5" fill="${shade(base, -0.5)}"/>`;
        body += `<rect x="${r() * S}" y="${i * ph}" width="1.5" height="${ph}" fill="${shade(base, -0.5)}"/>`;
      }
    }
    for (let i = 0; i < 26; i++) {
      const p = r() * S;
      body += wall ? `<path d="M${p} 0 q4 64 0 128" stroke="${shade(base, -0.2)}" stroke-width="0.8" fill="none" opacity="0.6"/>` : `<path d="M0 ${p} q64 ${(r() - 0.5) * 6} 128 0" stroke="${shade(base, -0.2)}" stroke-width="0.8" fill="none" opacity="0.6"/>`;
    }
  } else if (m === "carpet") {
    body += `<rect width="${S}" height="${S}" fill="${base}"/>`;
    body += `<path d="M64 8 L120 64 L64 120 L8 64 Z" fill="none" stroke="${shade(base, 0.3)}" stroke-width="3"/><path d="M64 28 L100 64 L64 100 L28 64 Z" fill="${shade(base, -0.2)}"/><circle cx="64" cy="64" r="6" fill="${shade(base, 0.4)}"/>`;
    for (const [x, y] of [[0, 0], [128, 0], [0, 128], [128, 128]]) body += `<circle cx="${x}" cy="${y}" r="10" fill="${shade(base, 0.3)}"/>`;
  } else if (m === "tile") {
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) body += `<rect x="${x * 32}" y="${y * 32}" width="32" height="32" fill="${(x + y) % 2 ? base : shade(base, -0.35)}"/>`;
    for (let i = 0; i <= 4; i++) body += `<rect x="${i * 32 - 0.5}" y="0" width="1" height="${S}" fill="${shade(base, -0.6)}"/><rect x="0" y="${i * 32 - 0.5}" width="${S}" height="1" fill="${shade(base, -0.6)}"/>`;
  } else if (m === "water" || m === "snow" || m === "sand") {
    body += `<rect width="${S}" height="${S}" fill="${base}"/>`;
    for (let i = 0; i < 120; i++) {
      const x = r() * S, y = r() * S, c = shade(base, (r() - 0.5) * (m === "snow" ? 0.15 : 0.4)), rad = 0.8 + r() * 1.6;
      wrap((dx, dy) => (m === "water" ? `<path d="M${x + dx} ${y + dy} q4 -3 8 0" stroke="${shade(base, 0.35)}" stroke-width="1.2" fill="none" opacity="0.7"/>` : `<circle cx="${x + dx}" cy="${y + dy}" r="${rad}" fill="${c}"/>`));
    }
  } else {
    // Stone and paper: flagstones (or, on a wall, coursed blocks).
    body += `<rect width="${S}" height="${S}" fill="${shade(base, -0.45)}"/>`;
    const rows = wall ? 4 : 3;
    const h = S / rows;
    const cols = wall ? 2 : 3;
    const w = S / cols;
    for (let y = 0; y < rows; y++) {
      const off = y % 2 ? w / 2 : 0;
      for (let x = -1; x < cols; x++) {
        const c = shade(base, (r() - 0.5) * 0.3);
        body += `<rect x="${x * w + off + 2}" y="${y * h + 2}" width="${w - 4}" height="${h - 4}" rx="3" fill="${c}"/><rect x="${x * w + off + 2}" y="${y * h + 2}" width="${w - 4}" height="2" fill="${shade(c, 0.25)}"/>`;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${shade(base, 0.12)}"/><stop offset="1" stop-color="${shade(base, -0.12)}"/></linearGradient></defs>${body}<rect width="${S}" height="${S}" fill="${spec.colour}" opacity="0.08"/></svg>`;
}

// A shaded placeholder object, character, item or passage.
function spriteSvg(spec: ArtSpec): string {
  const { w, h } = spec;
  const m = materialOf(spec.hint);
  const base = spec.kind === "char" || spec.kind === "portrait" ? shade(spec.colour, -0.35) : m === "stone" ? shade(spec.colour, -0.3) : BASE[m];
  const defs = `<defs><linearGradient id="b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${shade(base, 0.35)}"/><stop offset="1" stop-color="${shade(base, -0.3)}"/></linearGradient><radialGradient id="f" cx="0.4" cy="0.35" r="0.7"><stop offset="0" stop-color="#f1d2b4"/><stop offset="1" stop-color="#b98663"/></radialGradient></defs>`;
  let body = "";
  if (spec.kind === "char") {
    body = `<ellipse cx="${w / 2}" cy="${h * 0.13}" rx="${w * 0.17}" ry="${h * 0.09}" fill="url(#f)"/><path d="M${w * 0.26} ${h * 0.25} Q${w / 2} ${h * 0.2} ${w * 0.74} ${h * 0.25} L${w * 0.8} ${h * 0.62} L${w * 0.66} ${h * 0.64} L${w * 0.64} ${h * 0.98} L${w * 0.54} ${h * 0.98} L${w / 2} ${h * 0.66} L${w * 0.46} ${h * 0.98} L${w * 0.36} ${h * 0.98} L${w * 0.34} ${h * 0.64} L${w * 0.2} ${h * 0.62} Z" fill="url(#b)" stroke="${shade(base, -0.5)}" stroke-width="2"/>`;
  } else if (spec.kind === "portrait") {
    body = `<path d="M${w * 0.12} ${h} Q${w / 2} ${h * 0.55} ${w * 0.88} ${h} Z" fill="url(#b)"/><ellipse cx="${w / 2}" cy="${h * 0.42}" rx="${w * 0.22}" ry="${h * 0.27}" fill="url(#f)"/>`;
  } else if (spec.kind === "door") {
    body = `<rect x="${w * 0.12}" y="${h * 0.04}" width="${w * 0.76}" height="${h * 0.96}" rx="6" fill="${shade(base, -0.2)}" stroke="${shade(base, -0.55)}" stroke-width="3"/><rect x="${w * 0.22}" y="${h * 0.12}" width="${w * 0.56}" height="${h * 0.88}" rx="4" fill="url(#b)"/><rect x="${w * 0.24}" y="${h * 0.14}" width="${w * 0.52}" height="3" fill="${shade(base, 0.5)}" opacity="0.7"/><circle cx="${w * 0.68}" cy="${h * 0.58}" r="${w * 0.03}" fill="${shade(spec.colour, 0.2)}"/>`;
  } else {
    const tall = spec.kind === "item" ? 0.7 : 0.62;
    const y0 = h * (1 - tall);
    body = `<rect x="${w * 0.1}" y="${y0}" width="${w * 0.8}" height="${h * tall}" rx="${w * 0.07}" fill="url(#b)" stroke="${shade(base, -0.55)}" stroke-width="2.5"/><rect x="${w * 0.14}" y="${y0 + 4}" width="${w * 0.72}" height="${Math.max(3, h * 0.04)}" rx="2" fill="${shade(base, 0.55)}" opacity="0.7"/><rect x="${w * 0.22}" y="${y0 + h * tall * 0.35}" width="${w * 0.56}" height="${h * tall * 0.35}" rx="4" fill="${shade(base, -0.25)}" opacity="0.7"/><circle cx="${w * 0.72}" cy="${y0 + h * tall * 0.2}" r="${Math.max(2, w * 0.03)}" fill="${spec.colour}"/>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${defs}${body}</svg>`;
}

// ---------- PNGs ----------

const PNG_DIR = path.join(config.cacheDir, "png", "story2");
mkdirSync(PNG_DIR, { recursive: true });

function pixelsFor(spec: ArtSpec, svg: string | null, face: boolean): Pixels {
  if (face) return svg ? smoothHead(svg, 256) : smoothSprite(spriteSvg({ ...spec, kind: "portrait", w: 256, h: 256 }), 256, 256);
  if (spec.kind === "floor" || spec.kind === "wall") return svg ? smoothTile(svg, spec.w) : renderSvg(textureSvg(spec, spec.kind === "wall"), spec.w);
  return smoothSprite(svg ?? spriteSvg(spec), spec.w, spec.h);
}

const memo = new Map<string, Buffer>();

// name is an art key, or "face_<character>" for a portrait cut from the character's drawing.
export function artPng(queue: ArtQueue, name: string): { png: Buffer; source: "f13" | "code" } | null {
  const face = name.startsWith("face_");
  const spec = queue.spec(face ? artKey.char(name.slice(5)) : name);
  if (!spec) return null;
  const svg = f13Cached(spec.prompt);
  const source = svg ? "f13" : "code";
  const id = `${name}-${svg ? f13Hash(svg) : `code-${f13Hash(spec.prompt + spec.hint)}`}-v2`;
  const hit = memo.get(id);
  if (hit) return { png: hit, source };
  const file = path.join(PNG_DIR, `${id}.png`);
  let png: Buffer;
  if (existsSync(file)) png = readFileSync(file);
  else {
    let pixels: Pixels;
    try {
      pixels = pixelsFor(spec, svg, face);
    } catch {
      pixels = pixelsFor(spec, null, face);
    }
    png = encodePng(pixels);
    writeFileSync(file, png);
  }
  memo.set(id, png);
  return { png, source };
}
