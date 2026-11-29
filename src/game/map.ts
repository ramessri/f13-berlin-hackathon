// The map layout, written by hand: which tile and which prop sits in each cell, and which
// cells block walking. F13 supplies the art for each tile and prop type; this file places them.
// One continuous map of 48 by 36 tiles at 32 pixels each.

export const TILE = 32;
export const COLS = 48;
export const ROWS = 36;

export interface Prop {
  key: string;
  x: number; // left tile of the footprint
  y: number; // bottom tile of the footprint
  w: number; // footprint in tiles (0 = does not block)
  h: number;
  id?: string;
  flat?: boolean; // lies on the ground, drawn under characters
}

export interface Light {
  x: number; // in tiles
  y: number;
  r: number; // radius in pixels
  order: number; // the order lanterns come on during the briefing
}

export interface Spot {
  x: number;
  y: number;
}

const ground: string[][] = Array.from({ length: ROWS }, () => Array.from({ length: COLS }, () => "grass"));
const blocked: boolean[][] = Array.from({ length: ROWS }, () => Array.from({ length: COLS }, () => false));
const props: Prop[] = [];
const lights: Light[] = [];

function fill(tile: string, x0: number, y0: number, x1: number, y1: number, block = false) {
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (x < 0 || y < 0 || x >= COLS || y >= ROWS) continue;
      ground[y][x] = tile;
      blocked[y][x] = block;
    }
  }
}
const wall = (x0: number, y0: number, x1: number, y1: number) => fill("wall", x0, y0, x1, y1, true);
const open = (tile: string, x0: number, y0: number, x1: number, y1: number) => fill(tile, x0, y0, x1, y1, false);

function put(key: string, x: number, y: number, w = 1, h = 1, extra: Partial<Prop> = {}) {
  props.push({ key, x, y, w, h, ...extra });
  for (let yy = y - h + 1; yy <= y; yy++) for (let xx = x; xx < x + w; xx++) if (blocked[yy]?.[xx] !== undefined) blocked[yy][xx] = true;
}
const deco = (key: string, x: number, y: number, extra: Partial<Prop> = {}) => props.push({ key, x, y, w: 0, h: 0, ...extra });
let lanternOrder = 0;
function lantern(x: number, y: number) {
  put("lantern", x, y);
  lights.push({ x: x + 0.5, y: y - 0.2, r: 92, order: lanternOrder++ });
}
const glow = (x: number, y: number, r: number) => lights.push({ x, y, r, order: -1 });

// ---------- the house ----------

wall(1, 0, 46, 17); // the whole block, then rooms are carved out of it

open("wood", 2, 2, 20, 16); // sale room
open("carpet", 6, 2, 16, 5); // the stage
open("carpet", 11, 6, 11, 16); // the aisle
open("wood", 22, 2, 29, 7); // appraisal room
open("carpet", 24, 4, 27, 6);
open("marble", 22, 9, 29, 16); // entrance hall
open("stone", 31, 9, 37, 16); // security office
open("stone", 31, 5, 45, 7); // vault corridor
open("brick", 39, 10, 45, 16); // basement

// Doorways.
open("wood", 21, 12, 21, 13); // sale room <-> hall
open("marble", 24, 8, 24, 8); // hall <-> appraisal room
open("marble", 25, 17, 26, 17); // hall <-> terrace (the front door)
open("stone", 30, 12, 30, 13); // hall <-> security office
open("stone", 32, 8, 32, 8); // security office <-> vault corridor
open("brick", 42, 17, 42, 17); // the cellar steps, from the garden

// Sale room.
put("pedestal", 11, 3, 1, 1, { id: "pedestal" });
put("lectern", 8, 3);
put("bell", 14, 4, 1, 1, { id: "bell" });
put("painting", 3, 1, 0, 0);
put("painting", 18, 1, 0, 0);
put("plant", 2, 2);
put("plant", 20, 2);
for (const row of [8, 10, 12, 14]) for (const col of [4, 6, 8, 14, 16, 18]) put("chair", col, row);
glow(11, 3.5, 150);
glow(11, 10, 130);
glow(5, 11, 100);
glow(17, 11, 100);

// Appraisal room.
put("bookshelf", 22, 2, 2, 1);
put("desk", 25, 3, 2, 1);
put("scale", 27, 3, 1, 1, { id: "scale" });
put("microscope", 28, 3);
put("bin", 29, 6, 1, 1, { id: "bin" });
put("plant", 22, 7);
glow(26, 4.5, 140);

// Entrance hall and coat check.
put("coat_rail", 27, 9, 2, 1, { id: "coats" });
put("counter", 27, 11, 2, 1);
put("plant", 22, 9);
put("painting", 23, 8, 0, 0);
glow(25.5, 12.5, 150);
glow(25.5, 16.5, 90);

// Security office.
put("monitors", 33, 9, 2, 1);
put("key_cabinet", 36, 9);
put("crate", 37, 16);
glow(34, 11, 130);

// Vault corridor.
put("vault_door", 44, 5, 2, 1);
put("crate", 38, 5);
glow(33, 6, 80);
glow(40, 6, 80);

// Basement.
put("fuse_cabinet", 44, 10, 1, 1, { id: "fuse" });
put("pipes", 40, 10, 2, 1);
put("crate", 39, 16);
put("crate", 39, 15);
put("barrel", 45, 16);
put("barrel", 45, 15);
glow(43.5, 12, 110);
deco("cellar_door", 42, 18, { flat: true });

// ---------- the garden ----------

open("paving", 1, 18, 38, 20); // terrace along the house wall
fill("garden_wall", 0, 18, 0, 35, true);
fill("garden_wall", 47, 18, 47, 35, true);
fill("garden_wall", 0, 35, 47, 35, true);
fill("garden_wall", 0, 0, 0, 17, true);
fill("garden_wall", 47, 0, 47, 17, true);

// Dirt paths: gate to the front door, a branch to the cellar door, a branch to the pond.
open("dirt", 23, 21, 24, 34);
open("dirt", 23, 21, 26, 21);
open("dirt", 25, 23, 42, 24);
open("dirt", 41, 21, 42, 22);
open("dirt", 41, 18, 43, 20);
open("dirt", 12, 26, 22, 27);

// The pond.
fill("water", 33, 27, 40, 31, true);
fill("water", 34, 26, 39, 26, true);
fill("water", 34, 32, 39, 32, true);

// Flowered grass patches.
for (const [x0, y0, x1, y1] of [[3, 22, 6, 23], [15, 30, 18, 31], [28, 31, 31, 32], [43, 26, 45, 28], [8, 32, 10, 33], [28, 26, 30, 26]]) {
  open("grass_flowers", x0, y0, x1, y1);
}

// The gate the investigator came in by. It is sealed behind them.
put("gate", 22, 35, 4, 1);

// Bar stations on the terrace.
put("bar", 5, 19, 2, 1);
put("bar", 14, 19, 2, 1);
put("bar", 33, 19, 2, 1, { id: "bar3" });
deco("ice_bucket", 6.9, 19, { id: "ice1" });
deco("ice_bucket", 15.9, 19, { id: "ice2" });
deco("ice_bucket", 34.9, 19, { id: "ice3" });

// Lanterns, in the order they come on during the briefing.
for (const [x, y] of [[22, 33], [25, 33], [22, 28], [25, 25], [21, 22], [28, 20], [19, 20], [10, 20], [2, 20], [37, 20], [40, 22], [31, 25], [41, 25], [16, 25], [8, 28], [30, 30]]) lantern(x, y);

for (const [x, y] of [[4, 26], [9, 24], [14, 23], [18, 33], [5, 31], [12, 31], [27, 30], [44, 31], [43, 23], [27, 33], [36, 34], [2, 34], [45, 20], [20, 30]]) put("tree", x, y, 2, 1);
for (const [x, y] of [[2, 28], [10, 34], [44, 34], [33, 34], [15, 28]]) put("pine", x, y);
for (const [x, y] of [[7, 22], [19, 23], [27, 28], [42, 30], [13, 33], [30, 22], [38, 34]]) put("bush", x, y);
for (const [x, y] of [[11, 29], [32, 33], [46, 24]]) put("rock", x, y);
put("rock_big", 41, 33, 2, 1);
put("stump", 7, 29);
put("log", 16, 22, 2, 1);
put("signpost", 26, 31);
put("bench", 13, 25, 2, 1);
put("bench", 30, 27, 1, 1);
for (const [x, y] of [[4, 22], [16, 30], [29, 31], [44, 27], [9, 32], [29, 26], [21, 31], [35, 22]]) deco("flowers", x, y, { flat: true });

// ---------- people and places ----------

export const START: Spot = { x: 23.5, y: 34.2 };
export const BRIEFING_WALK: Spot[] = [{ x: 23.5, y: 34.2 }, { x: 23.5, y: 30 }];

export const SUSPECT_SPOTS: Record<string, Spot> = {
  margaux: { x: 9.5, y: 5.6 },
  dieter: { x: 34.5, y: 11.6 },
  celeste: { x: 31.5, y: 28.6 },
  tomas: { x: 36.5, y: 19.6 },
  ingrid: { x: 26.5, y: 5.6 },
};
export const INGRID_ON_TERRACE: Spot = { x: 31.5, y: 20.6 };
export const LAWYER_SPOT: Spot = { x: 30.3, y: 29.4 };
export const ACCUSATION_ROW: Record<string, Spot> = {
  margaux: { x: 7.5, y: 6.6 }, dieter: { x: 9.5, y: 6.6 }, celeste: { x: 11.5, y: 6.6 }, tomas: { x: 13.5, y: 6.6 }, ingrid: { x: 15.5, y: 6.6 },
};
export const ACCUSATION_PLAYER: Spot = { x: 11.5, y: 9.4 };

// Where the sparkle for each searchable place sits. Ids match the truth file.
export const PLACE_SPOTS: Record<string, Spot> = {
  pedestal: { x: 11.5, y: 4.5 },
  appraisal_room: { x: 27.5, y: 4.4 },
  basement: { x: 44.5, y: 11.4 },
  coat_check: { x: 27.5, y: 10.3 },
  bar3: { x: 34.5, y: 20.3 },
  appraisal_bin: { x: 28.6, y: 6.6 },
};
export const BELL_SPOT: Spot = { x: 14.5, y: 5.5 };

// Named points for the replay of the night.
export const REPLAY_SPOTS: Record<string, Spot> = {
  appraisal: { x: 26.5, y: 4.6 },
  fuse: { x: 44, y: 11.6 },
  basement_corridor: { x: 40.5, y: 14.5 },
  bar3: { x: 34, y: 20.6 },
  pedestal: { x: 12.4, y: 4.6 },
  pedestal_front: { x: 11.5, y: 6.6 },
  vault: { x: 40.5, y: 6.5 },
  stage: { x: 10.5, y: 4.6 },
};

export const AREAS: { name: string; x0: number; y0: number; x1: number; y1: number }[] = [
  { name: "Sale room", x0: 2, y0: 2, x1: 21, y1: 16 },
  { name: "Appraisal room", x0: 22, y0: 2, x1: 29, y1: 8 },
  { name: "Entrance hall", x0: 22, y0: 9, x1: 29, y1: 17 },
  { name: "Security office", x0: 30, y0: 9, x1: 37, y1: 16 },
  { name: "Vault corridor", x0: 31, y0: 5, x1: 45, y1: 8 },
  { name: "Basement", x0: 39, y0: 10, x1: 45, y1: 17 },
  { name: "Terrace", x0: 1, y0: 18, x1: 38, y1: 20 },
  { name: "Garden", x0: 0, y0: 18, x1: 47, y1: 35 },
];

export function areaAt(tx: number, ty: number): string {
  return AREAS.find((a) => tx >= a.x0 && tx <= a.x1 && ty >= a.y0 && ty <= a.y1)?.name ?? "Garden";
}

// Inside the house the night tint is lighter: the rooms are lit.
export function indoors(tx: number, ty: number): boolean {
  return ty <= 17 && tx >= 1 && tx <= 46;
}

export const MAP = { ground, blocked, props, lights };

export function isBlocked(tx: number, ty: number): boolean {
  if (tx < 0 || ty < 0 || tx >= COLS || ty >= ROWS) return true;
  return blocked[ty][tx];
}

// Which footstep sound a tile makes.
export function surface(tile: string): "grass" | "gravel" | "stone" | "wood" {
  if (tile === "dirt") return "gravel";
  if (tile === "wood" || tile === "carpet") return "wood";
  if (tile === "paving" || tile === "stone" || tile === "marble" || tile === "brick") return "stone";
  return "grass";
}
