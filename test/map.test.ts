// The hand-written map: everything the player must reach can be walked to from the gate.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Resvg } from "@resvg/resvg-js";
import { ASSETS } from "../server/assets.ts";
import { Engine } from "../server/engine.ts";
import { boardSvg, docSvg, timelineSvg } from "../server/folder.ts";
import { loadTruth } from "../server/truth.ts";
import { BELL_SPOT, COLS, INGRID_ON_TERRACE, MAP, PLACE_SPOTS, REPLAY_SPOTS, ROWS, START, SUSPECT_SPOTS, isBlocked } from "../src/game/map.ts";

const truth = loadTruth();

// Flood fill over walkable tiles from where the investigator starts.
const seen = new Set<string>();
const queue: [number, number][] = [[Math.floor(START.x), Math.floor(START.y - 0.2)]];
while (queue.length) {
  const [x, y] = queue.pop()!;
  const key = `${x},${y}`;
  if (seen.has(key) || isBlocked(x, y)) continue;
  seen.add(key);
  queue.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
}
const reachableNear = (sx: number, sy: number, reach = 1.4) => {
  for (let y = Math.floor(sy - 2); y <= sy + 2; y++) {
    for (let x = Math.floor(sx - 2); x <= sx + 2; x++) {
      if (seen.has(`${x},${y}`) && Math.hypot(x + 0.5 - sx, y + 0.5 - sy) <= reach) return true;
    }
  }
  return false;
};

test("the map is 48 by 36 and the start is walkable", () => {
  assert.equal(MAP.ground.length, ROWS);
  assert.equal(MAP.ground[0].length, COLS);
  assert.ok(seen.size > 300, "the investigator can walk around");
});

test("every suspect can be walked up to", () => {
  for (const [id, spot] of Object.entries({ ...SUSPECT_SPOTS, ingrid_on_terrace: INGRID_ON_TERRACE })) {
    assert.ok(reachableNear(spot.x, spot.y - 0.2), `cannot reach ${id}`);
  }
});

test("every searchable place in the truth file has a reachable spot on the map", () => {
  for (const place of truth.places) {
    const spot = PLACE_SPOTS[place.id];
    assert.ok(spot, `no spot on the map for ${place.id}`);
    assert.ok(reachableNear(spot.x, spot.y), `cannot reach ${place.id}`);
  }
  assert.ok(reachableNear(BELL_SPOT.x, BELL_SPOT.y, 1.3), "cannot reach the bell");
});

test("every replay step points at a place on the map", () => {
  for (const step of truth.replay) assert.ok(REPLAY_SPOTS[step.at], `no replay spot ${step.at}`);
});

test("every tile and prop on the map has art in the asset list", () => {
  const keys = new Set(ASSETS.map((a) => a.key));
  for (const row of MAP.ground) for (const tile of row) assert.ok(keys.has(tile), `no art for tile ${tile}`);
  for (const p of MAP.props) assert.ok(keys.has(p.key), `no art for prop ${p.key}`);
  for (const id of ["investigator", "lawyer", "roof", "sparkle", "flag", ...truth.suspects.map((s) => s.id)]) assert.ok(keys.has(id), `no art for ${id}`);
  for (const s of truth.suspects) for (const face of [`face_${s.id}`, `face_${s.id}_caught`]) assert.ok(keys.has(face), `no art for ${face}`);
});

test("the code-drawn folder pages are valid drawings at every stage of a night", () => {
  const e = new Engine(truth);
  e.state.phase = "investigation";
  const draw = () => {
    for (const svg of [boardSvg(e), timelineSvg(e)]) assert.ok(new Resvg(svg).render().width > 0);
  };
  draw();
  for (const s of truth.suspects) for (const f of s.facts) (e as unknown as { reveal(f: unknown, by: string): void }).reveal(f, s.id);
  for (const c of truth.clues) e.addClue(c.id);
  draw();
  for (const c of truth.clues) assert.ok(new Resvg(docSvg(e, c.id)!).render().width > 0, `document ${c.id}`);
});
