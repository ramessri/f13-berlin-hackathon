// The world art list: every tile, prop, character and portrait, with the F13 prompt that
// draws it. F13 output is cached as SVG; the game is served grid-snapped PNGs made from it.
// Anything F13 has not drawn yet is replaced by a plain code-drawn stand-in, so the game always runs.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { AssetInfo } from "../shared/types.ts";
import { config } from "./config.ts";
import { f13, f13Cached, f13Hash } from "./f13.ts";
import type { F13Image } from "./f13.ts";
import { encodePng, spritePixels, stepFrame, svgToPng, tilePixels, trimmedBox } from "./raster.ts";
import type { Pixels } from "./raster.ts";

export interface AssetSpec {
  key: string;
  kind: "tile" | "prop" | "char" | "portrait";
  w: number;
  h: number;
  prompt: string;
  colour: string; // for the code-drawn stand-in
  ref?: string; // key of another asset sent to F13 as a reference image
}

const TILE = (material: string) =>
  `Seamless square ground texture for a top-down RPG video game: ${material}, seen from directly above. The texture fills the entire canvas from edge to edge. Flat colours. No objects, no border.`;
const PROP = (thing: string) =>
  `${thing} for a top-down RPG video game, seen from a three-quarter view. Flat colours, bold dark outline, transparent background, one object only.`;
const CHAR = (who: string) =>
  `A full-length cartoon character for a top-down RPG video game, whole body visible from the top of the head down to the shoes, standing and facing the viewer, chibi proportions with a big head and a short body: ${who}. Flat colours, bold dark outline, transparent background, nothing else in the picture.`;
const PORTRAIT = (who: string, mood: string) =>
  `A cartoon character portrait for an RPG dialogue box, head and shoulders only, facing the viewer, chibi cartoon style with a big head: ${who}. Expression: ${mood}. Flat colours, bold dark outline, transparent background, nothing else in the picture.`;
const CAUGHT = `Redraw this same character in exactly the same style, clothes and colours, head and shoulders only, but with a shocked, caught-out expression: wide eyes, raised eyebrows, mouth open, one bead of sweat on the forehead. Flat colours, bold dark outline, transparent background.`;

export const PEOPLE: Record<string, { look: string; colour: string; sprite?: string; face?: string }> = {
  investigator: { look: "an insurance investigator in a tan trench coat and a brown fedora hat, holding a small notebook", colour: "#c9a46a" },
  margaux: {
    look: "an elegant woman in her fifties with a sharp silver bob haircut, wearing a burgundy velvet evening jacket and a pearl necklace", colour: "#8e2a44",
    sprite: "an elegant older woman with a silver bob haircut, wearing a long burgundy velvet coat that reaches her ankles, and black shoes",
  },
  dieter: {
    look: "a stern security chief in his fifties with a moustache, wearing a grey uniform and a peaked cap", colour: "#8a8f98",
    sprite: "a stern older man with a grey moustache, wearing a grey jacket, grey trousers, black shoes and a grey flat cap",
  },
  celeste: { look: "a glamorous Black woman in her forties with her hair pinned up, wearing an emerald green evening gown and gold earrings", colour: "#1f9d6b" },
  tomas: {
    look: "a nervous young caterer with dark curly hair, wearing a white chef's jacket and a black apron", colour: "#f1efe6",
    sprite: "a young man with dark curly hair, wearing a white chef's jacket, a long black apron, black trousers and white shoes",
  },
  ingrid: {
    look: "a calm Scandinavian woman in her forties with blonde hair in a tight bun and round glasses, wearing a navy blue trouser suit and white cotton gloves", colour: "#2d4a8a",
    face: "a calm woman in her forties with blonde hair in a tight bun and round glasses, wearing a navy blue jacket",
  },
  lawyer: { look: "a lawyer in a black suit with a red tie, carrying a brown leather briefcase", colour: "#33333b" },
  noor: { look: "a young woman with short dark hair wearing a headset with a microphone and an orange jacket", colour: "#e07a2f" },
};

const tiles: [string, string, string][] = [
  ["grass", "bright green lawn grass with a few small lighter tufts", "#5fa04a"],
  ["grass_flowers", "a green meadow with tiny white daisies", "#5fa04a"],
  ["dirt", "a warm brown dirt path with a few small pebbles", "#b08a5a"],
  ["paving", "pale grey stone terrace paving slabs with thin dark joints", "#a9adb3"],
  ["wood", "warm brown wooden floorboards with dark seams", "#a8692c"],
  ["carpet", "a deep red carpet with a subtle woven pattern", "#8c2630"],
  ["marble", "a black and cream checkerboard marble floor", "#d9d2c0"],
  ["stone", "cool grey flagstones with dark joints", "#7d828c"],
  ["brick", "old red bricks laid in rows", "#7a4a3c"],
  ["water", "calm blue water with small white wave marks", "#3f8fd0"],
  ["wall", "cream-coloured wallpaper with thin vertical stripes", "#d8cdb4"],
  ["garden_wall", "a mossy grey fieldstone garden wall, seen from the front", "#6f7468"],
  ["roof", "dark slate grey roof tiles", "#3a3f4d"],
];

const props: [string, number, number, string, string][] = [
  ["tree", 64, 80, "A cartoon oak tree with a big round bright green canopy drawn in three shades of green, light green highlights on top, and a short thick brown trunk", "#3f8a3a"],
  ["pine", 48, 80, "A tall dark green pine tree with a short trunk", "#2f6b3a"],
  ["bush", 32, 30, "A small round green bush", "#4c9a45"],
  ["rock", 32, 28, "A grey boulder", "#8b8f96"],
  ["rock_big", 48, 40, "A large mossy grey rock", "#7f858c"],
  ["stump", 32, 28, "A tree stump with growth rings on top", "#9a6b3c"],
  ["log", 48, 28, "A fallen wooden log lying on its side", "#8a5a30"],
  ["flowers", 32, 24, "A small cluster of bright red tulips with green leaves", "#d8553f"],
  ["signpost", 32, 40, "A wooden signpost with one arrow-shaped board", "#a37040"],
  ["lantern", 32, 48, "A garden lantern on a short iron post, glowing warm yellow", "#f1c04a"],
  ["gate", 96, 64, "A tall black wrought-iron garden gate with two stone pillars, seen from the front", "#2e2e36"],
  ["bench", 48, 30, "A wooden garden bench", "#9a6b3c"],
  ["bar", 64, 48, "An outdoor bar counter with a white tablecloth, bottles and champagne glasses on top", "#e9e4d6"],
  ["ice_bucket", 24, 28, "A silver ice bucket full of ice cubes", "#c9d3dc"],
  ["chair", 28, 32, "A wooden dining chair with a red cushion", "#b33a3a"],
  ["pedestal", 32, 52, "A museum display pedestal with a glass case on top holding one large blue diamond", "#5aa6e0"],
  ["bell", 28, 36, "A golden hand bell with a wooden handle", "#d8a93a"],
  ["lectern", 36, 46, "A dark wooden auctioneer's lectern with a gavel on top", "#6b4226"],
  ["desk", 64, 44, "A dark wooden writing desk with papers and a green desk lamp", "#6b4226"],
  ["scale", 28, 28, "A precision laboratory balance scale with a small digital display", "#cfd4da"],
  ["microscope", 28, 34, "A black and silver laboratory microscope", "#3a3d45"],
  ["bookshelf", 48, 56, "A tall wooden bookshelf full of colourful books, seen from the front", "#7a4a26"],
  ["monitors", 64, 48, "An office desk with three computer screens", "#3fd0c0"],
  ["key_cabinet", 32, 40, "A grey metal filing cabinet with four drawers", "#8a8f98"],
  ["coat_rail", 64, 50, "A cloakroom coat rail on wheels hung with several winter coats in different colours, seen from the front", "#5a4a6a"],
  ["counter", 64, 34, "A polished wooden reception counter with a small brass bell on it", "#7a4a26"],
  ["fuse_cabinet", 40, 54, "An open grey electrical fuse cabinet with rows of switches and a red warning sign, seen from the front", "#8a8f98"],
  ["pipes", 64, 36, "A cluster of rusty copper water pipes with a red valve wheel, seen from the front", "#b0683a"],
  ["crate", 32, 32, "A wooden storage crate", "#a37040"],
  ["barrel", 28, 36, "A wooden barrel with iron hoops", "#8a5a30"],
  ["vault_door", 48, 58, "A heavy round steel bank vault door with a spoked wheel handle, seen from the front", "#9aa3ad"],
  ["cellar_door", 44, 40, "An open wooden cellar hatch in the ground with stone steps going down into darkness", "#5a4030"],
  ["bin", 24, 28, "A small wire wastepaper bin with crumpled paper inside", "#6a6f78"],
  ["plant", 28, 40, "A potted palm in a terracotta pot", "#3f8a3a"],
  ["painting", 40, 32, "A gold-framed oil painting of a landscape, seen from the front", "#c8a24a"],
  ["flag", 20, 28, "A small triangular brass-yellow marker flag on a thin pole", "#c8a24a"],
  ["sparkle", 24, 24, "A bright yellow four-pointed sparkle star", "#ffe37a"],
  ["door", 32, 44, "A panelled dark wooden door, seen from the front", "#6b4226"],
];

export const ASSETS: AssetSpec[] = [
  ...tiles.map(([key, material, colour]): AssetSpec => ({ key, kind: "tile", w: 32, h: 32, prompt: TILE(material), colour })),
  ...props.map(([key, w, h, thing, colour]): AssetSpec => ({ key, kind: "prop", w, h, prompt: PROP(thing), colour })),
  ...["investigator", "margaux", "dieter", "celeste", "tomas", "ingrid", "lawyer"].map(
    (key): AssetSpec => ({ key, kind: "char", w: 32, h: 48, prompt: CHAR(PEOPLE[key].sprite ?? PEOPLE[key].look), colour: PEOPLE[key].colour }),
  ),
  ...["margaux", "dieter", "celeste", "tomas", "ingrid", "noor"].map(
    (key): AssetSpec => ({ key: `face_${key}`, kind: "portrait", w: 96, h: 96, prompt: PORTRAIT(PEOPLE[key].face ?? PEOPLE[key].look, "calm and composed"), colour: PEOPLE[key].colour }),
  ),
  ...["margaux", "dieter", "celeste", "tomas", "ingrid"].map(
    (key): AssetSpec => ({ key: `face_${key}_caught`, kind: "portrait", w: 96, h: 96, prompt: CAUGHT, colour: PEOPLE[key].colour, ref: `face_${key}` }),
  ),
];

export const assetSpec = (key: string) => ASSETS.find((a) => a.key === key);

// ---------- F13 ----------

function refImage(spec: AssetSpec): F13Image | undefined | null {
  if (!spec.ref) return undefined;
  const ref = assetSpec(spec.ref)!;
  const svg = f13Cached(ref.prompt);
  if (!svg) return null; // the reference has not been drawn yet
  const framed = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" fill="#ffffff"/><image width="512" height="512" href="data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}"/></svg>`;
  return { mime: "image/png", b64: svgToPng(framed, 512).toString("base64") };
}

export function assetSvg(spec: AssetSpec): string | null {
  const image = refImage(spec);
  if (image === null) return null;
  return f13Cached(spec.prompt, image);
}

export async function generateAsset(spec: AssetSpec): Promise<string> {
  const image = refImage(spec);
  if (image === null) throw new Error(`reference ${spec.ref} is not drawn yet`);
  return f13(spec.prompt, { image, label: `asset ${spec.key}` });
}

// F13 sometimes draws a character from the waist up. A walking sprite must be a whole figure,
// clearly taller than it is wide.
export function looksWrong(spec: AssetSpec, svg: string): string | null {
  if (spec.kind !== "char") return null;
  const box = trimmedBox(svg);
  return box.h / box.w < 1.45 ? `not a full figure (${box.w} by ${box.h})` : null;
}

export function forgetAsset(spec: AssetSpec) {
  const image = refImage(spec);
  if (image === null) return;
  rmSync(path.join(config.cacheDir, "f13", `${f13Hash(spec.prompt, image)}.svg`), { force: true });
}

// ---------- PNGs for the game ----------

const PNG_DIR = path.join(config.cacheDir, "png");
mkdirSync(PNG_DIR, { recursive: true });

function standIn(spec: AssetSpec): string {
  const { w, h, colour } = spec;
  if (spec.kind === "tile") {
    let dots = "";
    for (let i = 0; i < 10; i++) {
      const x = (i * 37 + spec.key.length * 11) % 30, y = (i * 53 + spec.key.charCodeAt(0)) % 30;
      dots += `<rect x="${x}" y="${y}" width="2" height="2" fill="#000" opacity="${i % 2 ? 0.12 : 0.06}"/>`;
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="${colour}"/>${dots}</svg>`;
  }
  if (spec.kind === "char" || spec.kind === "portrait") {
    const s = w / 32;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 32 ${h / s}"><circle cx="16" cy="12" r="9" fill="#e8b98f"/><rect x="7" y="20" width="18" height="${h / s - 22}" rx="4" fill="${colour}"/></svg>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect x="2" y="2" width="${w - 4}" height="${h - 4}" rx="5" fill="${colour}"/></svg>`;
}

function pixelsFor(spec: AssetSpec, svg: string): Pixels {
  if (spec.kind === "tile") return tilePixels(svg, spec.w);
  if (spec.kind === "portrait") return spritePixels(svg, spec.w, spec.h, { cover: true });
  return spritePixels(svg, spec.w, spec.h);
}

const memo = new Map<string, Buffer>();

// name is "<key>" or "<key>_b" (the mid-step frame of a character).
export function assetPng(name: string): { png: Buffer; source: "f13" | "code" } | null {
  const step = name.endsWith("_b") && !assetSpec(name);
  const spec = assetSpec(step ? name.slice(0, -2) : name);
  if (!spec) return null;
  const svg = assetSvg(spec);
  const source = svg ? "f13" : "code";
  const id = `${name}-${svg ? f13Hash(svg) : "code"}-v3`;
  const hit = memo.get(id);
  if (hit) return { png: hit, source };
  const file = path.join(PNG_DIR, `${id}.png`);
  let png: Buffer;
  if (existsSync(file)) png = readFileSync(file);
  else {
    let pixels: Pixels;
    try {
      pixels = pixelsFor(spec, svg ?? standIn(spec));
    } catch {
      pixels = pixelsFor(spec, standIn(spec));
    }
    if (step) pixels = stepFrame(pixels);
    png = encodePng(pixels);
    writeFileSync(file, png);
  }
  memo.set(id, png);
  return { png, source };
}

export function assetList(): AssetInfo[] {
  return ASSETS.map((a) => ({ key: a.key, kind: a.kind, w: a.w, h: a.h, source: assetSvg(a) ? "f13" : "code" }));
}
