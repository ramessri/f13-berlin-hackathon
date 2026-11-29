// Story mode, with no network: room graphs and backtracking, cross-room puzzles, rooms with
// 0, 1 and 2 people, items used on things, codes, accusations, the solvability checks, the
// anti-repetition plan, the art queue, and the smooth story-mode rasteriser (with classic
// mode's pixel art left as it was).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Story } from "../shared/story.ts";
import { OPPOSITE } from "../shared/story.ts";
import { smoothSprite, smoothTile, spritePixels } from "../server/raster.ts";
import { ArtQueue, materialOf, storyArt } from "../server/story/art.ts";
import { MAX_STRIKES, StoryEngine } from "../server/story/engine.ts";
import { fallbackStories, luminance, plan, repair, sanitizeTheme } from "../server/story/generate.ts";
import type { Plan } from "../server/story/generate.ts";
import { heal, reachable, skeleton, validate } from "../server/story/graph.ts";

const stories = fallbackStories();
const biscuit = () => structuredClone(stories.find((s) => s.archetype === "find_target")!);
const murder = () => structuredClone(stories.find((s) => s.archetype === "murder_mystery")!);

// A repeatable random sequence.
const seeded = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

// ---------- the hand-written stories ----------

test("every hand-written story can be finished", () => {
  assert.ok(stories.length >= 2);
  for (const s of stories) assert.deepEqual(validate(s), [], s.title);
});

test("rooms hold 0, 1 or 2 people and 2 to 4 props, never a copied prop", () => {
  const s = biscuit();
  const people = s.rooms.map((r) => s.characters.filter((c) => c.room === r.id).length).sort();
  assert.deepEqual(people, [0, 1, 1, 2]);
  for (const r of s.rooms) {
    const props = s.props.filter((p) => p.room === r.id);
    assert.ok(props.length >= 2 && props.length <= 4);
    assert.equal(new Set(props.map((p) => p.name)).size, props.length);
  }
});

// ---------- playing ----------

test("find the dog: walk back and forth, fetch a key from one room to open a passage in another", () => {
  const e = new StoryEngine(biscuit());
  const ask = (who: string, topics: string[] = [], shown: string[] = []) => e.talked(who, "?", "!", e.opens(who, { topics, shown }));
  assert.equal(e.state.room, "r1");
  // The boathouse is locked from the start.
  assert.equal(e.move("p2").ok, false);
  assert.match(e.doors().find((d) => d.passage === "p2")!.lockedText!, /padlocked/);
  // Rosa (one of two people at the gates) sends us to the pond.
  ask("c_dunmore", ["n1"]);
  assert.ok(!e.isDone("n1"), "the constable cannot open Rosa's topic");
  ask("c_rosa", ["n1"]);
  assert.ok(e.holds("t_rosa"), "her account is noted as testimony");
  assert.ok(e.objectives().some((o) => o.id === "n2" && !o.here && o.roomName === "The Duck Pond"), "the next step names the room it is in");
  assert.ok(e.move("p1").ok);
  assert.equal(e.interact("p_duckhouse").ok, false, "a prop with nothing to give");
  const found = e.interact("p_wheelbarrow");
  assert.deepEqual(found.found, ["i_duck"]);
  ask("c_okoye", [], ["i_duck"]);
  assert.ok(e.isDone("n3"));
  // Back through the gates to the glasshouse for the key.
  assert.match(e.hint(), /Head back to The Palm Glasshouse/);
  assert.ok(e.move("p1").ok);
  assert.match(e.interact("p_padlock").lines[0], /needs something/);
  assert.ok(e.move("p3").ok);
  ask("c_marguerite", ["n4"]);
  assert.ok(e.holds("i_key"));
  // The key does nothing on the wrong thing, and only works back at the gates.
  assert.equal(e.use("i_key", "p_potting").ok, false);
  assert.ok(e.move("p3").ok);
  const opened = e.use("i_key", "p_padlock");
  assert.ok(opened.ok);
  assert.ok(opened.lines.some((l) => /open/i.test(l)), "the sidekick says the gate opened");
  assert.ok(e.state.used.includes("i_key"));
  // The empty boathouse: no people, just the life jackets.
  assert.ok(e.move("p2").ok);
  assert.equal(e.story.characters.filter((c) => c.room === "r3").length, 0);
  e.interact("p_lifejackets");
  assert.equal(e.state.won, true);
  assert.deepEqual(e.objectives(), []);
});

test("travel from the map: only to rooms visited and reachable", () => {
  const e = new StoryEngine(biscuit());
  assert.equal(e.travel("r2").ok, false, "not visited yet");
  e.move("p1");
  e.move("p1");
  assert.ok(e.travel("r2").ok);
  assert.equal(e.state.room, "r2");
  assert.equal(e.travel("r3").ok, false);
});

test("whodunit: testimony contradiction, a code, then the accusation", () => {
  const e = new StoryEngine(murder());
  const ask = (who: string, topics: string[] = [], shown: string[] = []) => e.talked(who, "?", "!", e.opens(who, { topics, shown }));
  assert.equal(e.canAccuse(), false);
  assert.equal(e.accuse("c_ilse", []).ok, false, "no accusation before the evidence");
  ask("c_bruno", ["n1"]);
  e.move("p1");
  ask("c_ilse", ["n2"]);
  // Showing Dr Varga the chef's statement before we have it does nothing.
  assert.equal(e.opens("c_ilse", { topics: [], shown: ["t_chef"] }).length, 0);
  e.move("p1");
  e.move("p4");
  ask("c_okafor", ["n3"]);
  assert.ok(e.holds("t_chef"));
  e.move("p4");
  e.move("p1");
  ask("c_ilse", [], ["t_chef"]);
  assert.ok(e.isDone("n4"));
  // The lift code: wrong, then right (spacing and case do not matter).
  assert.ok(e.interact("p_liftpanel").needsCode);
  assert.equal(e.enterCode("p_liftpanel", "1234").ok, false);
  assert.ok(e.enterCode("p_liftpanel", " 19 87 ").ok);
  assert.ok(e.move("p2").ok);
  e.interact("p_telescope");
  assert.ok(e.holds("i_vial"));
  // The service stair opened with the search: a loop back to the kitchen.
  assert.ok(e.doors().find((d) => d.passage === "p3")!.open);
  assert.equal(e.canAccuse(), true);
  assert.equal(e.objectives()[0].kind, "accuse");
  const right = e.accuse("c_ilse", ["i_vial"]);
  assert.ok(right.correct);
  assert.equal(e.state.won, true);
  assert.match(right.text, /I did it/);
});

test("whodunit: wrong accusations cost a strike, and too many lose the case", () => {
  const e = new StoryEngine(murder());
  e.state.done = ["n1", "n2", "n3", "n4", "n5", "n6"];
  e.state.inventory = ["t_bruno", "t_ilse", "t_chef", "i_vial"];
  assert.equal(e.accuse("c_nobody", []).ok, false);
  const first = e.accuse("c_bruno", []);
  assert.equal(first.correct, false);
  assert.equal(e.state.lost, false);
  for (let i = 1; i < MAX_STRIKES; i++) e.accuse("c_okafor", []);
  assert.equal(e.state.lost, true);
  assert.equal(e.view(null, "lost").story!.endingTitle, "The case goes cold");
});

test("the browser never sees a secret before it is told, or who did it", () => {
  for (const s of [biscuit(), murder()]) {
    const e = new StoryEngine(s);
    const text = JSON.stringify(e.view(null, "play"));
    for (const n of s.puzzle) assert.ok(!text.includes(n.reveals), `${s.title}: "${n.id}" leaked`);
    if (s.win.type === "accuse") {
      assert.ok(!text.includes(s.win.confession));
      assert.ok(!text.includes(s.win.motive));
    }
  }
});

// ---------- discovery and document wins, from model output ----------

function discoveryPlan(): Plan {
  const sk = skeleton("linear", 3, seeded(7));
  return { archetype: "discovery", setting: "an orbital observatory", category: "space station", topology: "linear", pattern: "multi_clue_synthesis", rooms: 3, skeleton: sk, custom: false };
}

const discoveryRaw = {
  title: "The Twelfth World",
  premise: "A faint wobble in a distant star might be a planet.",
  goal: "Confirm and name the planet",
  style: "Cool cyan screens and warm amber lamps.",
  theme: { accent: "#123456", accent2: "#ffcc00", panel: "#f0f0f0", ink: "#202020", surface: "steel", mood: "steel and cyan" },
  player: { title: "Astronomer", look: "an astronomer in a flight jacket" },
  sidekick: { name: "Juno", look: "a pilot with a headset" },
  intro: ["Morning."],
  rooms: [
    { id: "R1", name: "Bridge", blurb: "", intro: "", outdoor: false, floor: "titanium plating", wall: "riveted bulkhead", ambience: "stars", light: "#9fc4ff" },
    { id: "r2", name: "Lab", blurb: "", intro: "", outdoor: false, floor: "white composite", wall: "glass panels", ambience: "glow", light: "#d0ffe0" },
    { id: "r3", name: "Dome", blurb: "", intro: "", outdoor: false, floor: "steel grating", wall: "dome glass", ambience: "stars", light: "#b0c8ff" },
  ],
  passages: [{ id: "p1", name: "hatch", look: "a hatch", lock: null, locked_text: "" }, { id: "p2", name: "lift", look: "a lift", lock: "N2", locked_text: "Needs power." }],
  characters: [{ id: "C Mara", room: "r1", name: "Mara", role: "captain", gender: "female", look: "a captain", persona: "calm", voice: "low", knows: ["Hello."] }],
  props: [
    { id: "P_console", room: "R1", name: "nav console", look: "a console", size: "medium" },
    { id: "p_chair", room: "r1", name: "captain's chair", look: "a chair", size: "medium" },
    { id: "p_freezer", room: "r2", name: "sample freezer", look: "a freezer", size: "medium" },
    { id: "p_breaker", room: "r2", name: "breaker panel", look: "a panel", size: "small" },
    { id: "p_scope", room: "r3", name: "telescope", look: "a telescope", size: "large" },
    { id: "p_desk", room: "r3", name: "desk", look: "a desk", size: "medium" },
  ],
  items: [
    { id: "i_lens", name: "calibration lens", look: "a lens", description: "Fits the telescope.", kind: "object" },
    { id: "i_chart", name: "star chart", look: "a chart", description: "Marks the star.", kind: "document" },
  ],
  puzzle: [
    { id: "n1", objective: "Get the chart", action: { type: "ask", character: "c_mara", topic: "the star chart", ask_example: "Have you got the chart?" }, requires: [], gives: ["i_chart"], reveals: "Here's the chart.", done_line: "Good." },
    { id: "n2", objective: "Restore power", action: { type: "search", prop: "p_breaker" }, requires: [], gives: ["i_lens"], reveals: "Power on, and a lens taped inside.", done_line: "The lift has power." },
    { id: "n3", objective: "Confirm the planet", action: { type: "use", item: "i_lens", prop: "p_scope" }, requires: ["n1", "n2"], gives: [], reveals: "There it is: a twelfth world.", done_line: "We found it!" },
  ],
  win: { type: "node", node: "n3" },
  finale: "A new world.",
  ending_title: "Discovery",
};

function hexToRgb(h: string) {
  return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
}

test("repair turns model output into a playable story, and a discovery is won at its final node", () => {
  const story = repair(structuredClone(discoveryRaw), discoveryPlan(), seeded(1));
  // Ids are normalised and references matched, whatever case and spacing the model used.
  assert.equal(story.rooms[0].id, "r1");
  assert.equal(story.props[0].id, "p_console");
  assert.equal(story.props[0].room, "r1");
  assert.equal(story.characters[0].id, "c_mara");
  assert.equal(story.passages[1].lock, "n2");
  assert.equal(story.puzzle[2].room, "r3", "a node happens where its prop is");
  // The colours are pushed until they read: a dark panel, a bright accent, light ink.
  assert.ok(luminance(hexToRgb(story.theme.panel)) < 0.05);
  assert.ok(luminance(hexToRgb(story.theme.accent)) >= 0.28);
  assert.ok(luminance(hexToRgb(story.theme.ink)) >= 0.7);
  // Rooms get different floor plans.
  assert.equal(new Set(story.rooms.map((r) => r.layout)).size, story.rooms.length);
  assert.deepEqual(validate(story), []);
  const e = new StoryEngine(story);
  e.talked("c_mara", "chart?", "here", e.opens("c_mara", { topics: ["n1"], shown: [] }));
  assert.ok(e.move("p1").ok);
  e.interact("p_breaker");
  assert.ok(e.move("p2").ok, "the lift has power now");
  e.use("i_lens", "p_scope");
  assert.equal(e.state.won, true);
  assert.match(e.state.ending!, /twelfth world/);
});

test("a whodunit from the model always ends in an accusation", () => {
  const p: Plan = { ...discoveryPlan(), archetype: "murder_mystery" };
  const story = repair({ ...structuredClone(discoveryRaw), win: { type: "node", node: "n3", culprit: "C Mara", requires: ["n1"], evidence: [] } }, p);
  assert.equal(story.win.type, "accuse");
  if (story.win.type === "accuse") assert.equal(story.win.culprit, "c_mara");
});

// ---------- the validator ----------

const broken = (change: (s: Story) => void) => {
  const s = biscuit();
  change(s);
  return validate(s);
};

test("the validator rejects a puzzle that goes round in a circle", () => {
  const errors = broken((s) => {
    s.puzzle.find((n) => n.id === "n1")!.requires = ["n6"];
  });
  assert.ok(errors.some((e) => /circle/.test(e)), errors.join("\n"));
});

test("the validator rejects rooms and nodes that can never be reached", () => {
  const errors = broken((s) => {
    // The boathouse key is now behind the boathouse gate.
    s.puzzle.find((n) => n.id === "n4")!.requires = ["n6"];
  });
  assert.ok(errors.some((e) => /can never|circle/.test(e)), errors.join("\n"));
  const unreachable = broken((s) => {
    // The glasshouse doors are locked by something only found beyond them.
    s.passages.find((p) => p.id === "p3")!.lock = "n4";
  });
  assert.ok(unreachable.some((e) => /can never/.test(e)), unreachable.join("\n"));
});

test("the validator rejects dangling ids and items nobody gives", () => {
  assert.ok(broken((s) => void (s.passages[0].lock = "n99")).some((e) => /not a puzzle node/.test(e)));
  assert.ok(broken((s) => void (s.puzzle[1].action = { type: "search", prop: "p_ghost" })).some((e) => /does not exist/.test(e)));
  assert.ok(broken((s) => void (s.puzzle.find((n) => n.id === "n4")!.gives = [])).some((e) => /no node gives it/.test(e)));
  assert.ok(broken((s) => void (s.win = { type: "node", node: "n42" })).some((e) => /winning node/.test(e)));
});

test("the validator insists that some step depends on another room", () => {
  const s = biscuit();
  s.puzzle = s.puzzle.filter((n) => n.id === "n1" || n.id === "n2").map((n) => ({ ...n, requires: [], gives: [] }));
  s.passages.forEach((p) => (p.lock = null));
  s.win = { type: "node", node: "n2" };
  assert.ok(validate(s).some((e) => /another room/.test(e)));
});

test("the validator rejects a whodunit with a single suspect or a culprit who is no suspect", () => {
  const errors = broken((s) => {
    s.archetype = "murder_mystery";
    s.win = { type: "accuse", culprit: "c_rosa", requires: ["n1"], evidence: [], motive: "", confession: "", wrong_line: "" };
  });
  assert.ok(errors.some((e) => /not a suspect/.test(e)));
  assert.ok(errors.some((e) => /two suspects/.test(e)));
});

// ---------- room graphs ----------

test("every topology gives a connected grid of rooms whose doors face each other", () => {
  for (const topology of ["linear", "hub", "branch", "loop"] as const) {
    for (const n of [3, 4, 5]) {
      for (let seed = 1; seed <= 20; seed++) {
        const sk = skeleton(topology, n, seeded(seed));
        assert.ok(sk.rooms.length >= 3 && sk.rooms.length <= 5, `${topology} ${n}`);
        const at = new Map(sk.rooms.map((r) => [r.id, r.pos]));
        assert.equal(new Set(sk.rooms.map((r) => `${r.pos.x},${r.pos.y}`)).size, sk.rooms.length, "one room per cell");
        for (const p of sk.passages) {
          const a = at.get(p.a)!, b = at.get(p.b)!;
          assert.equal(Math.abs(a.x - b.x) + Math.abs(a.y - b.y), 1, "passages join neighbours");
          const step = { east: [1, 0], west: [-1, 0], south: [0, 1], north: [0, -1] }[p.side];
          assert.deepEqual([b.x - a.x, b.y - a.y], step);
          assert.equal(OPPOSITE[OPPOSITE[p.side]], p.side);
        }
        const fake = { passages: sk.passages.map((p) => ({ ...p, name: "", look: "", lock: null, locked_text: "" })) } as unknown as Story;
        assert.equal(reachable(fake, sk.start, []).size, sk.rooms.length, `${topology} ${n} is connected`);
        if (topology === "loop" && sk.rooms.length >= 4) assert.ok(sk.passages.length >= sk.rooms.length, "a loop has a cycle");
      }
    }
  }
});

// ---------- freshness ----------

test("a new run never repeats the last run's archetype, topology or puzzle pattern", () => {
  const last = { ...murder(), archetype: "discovery", topology: "hub", pattern: "code_relay", setting_category: "space" } as Story;
  const older = { ...biscuit(), setting_category: "space station" } as Story;
  for (let seed = 1; seed <= 60; seed++) {
    const p = plan({ recent: [last, older] }, seeded(seed));
    assert.notEqual(p.archetype, "discovery");
    assert.notEqual(p.topology, "hub");
    assert.notEqual(p.pattern, "code_relay");
    assert.ok(!["space", "space station"].includes(p.category));
  }
  // Asked for a kind of story, you get it, even straight after one.
  assert.equal(plan({ archetype: "discovery", recent: [last] }, seeded(3)).archetype, "discovery");
  assert.equal(plan({ theme: "a haunted lighthouse", recent: [last] }, seeded(3)).setting, "a haunted lighthouse");
});

test("the HUD theme always reads on a dark panel", () => {
  const t = sanitizeTheme({ accent: "#000010", accent2: "#111111", panel: "#ffffff", ink: "#333333", surface: "nonsense" });
  assert.ok(luminance(hexToRgb(t.panel)) <= 0.035);
  assert.ok(luminance(hexToRgb(t.accent)) >= 0.28);
  assert.ok(luminance(hexToRgb(t.ink)) >= 0.7);
  assert.equal(t.surface, "steel");
});

// ---------- art ----------

test("art: generic labels, one picture per passage shared by both rooms, no picture for testimony", () => {
  const s = murder();
  const art = storyArt(s);
  assert.equal(new Set(art.map((a) => a.key)).size, art.length);
  const labels = [...new Set(art.map((a) => a.label))];
  for (const name of s.characters.map((c) => c.name)) assert.ok(!labels.some((l) => l.includes(name)));
  for (const p of s.passages) assert.deepEqual(art.find((a) => a.key === `door_${p.id}`)!.rooms, [p.a, p.b]);
  assert.ok(!art.some((a) => a.key === "item_t_chef"));
  // Prompts carry this run's own setting, so different runs never share pictures.
  assert.ok(art.every((a) => a.prompt.includes(s.setting)));
  assert.ok(art.every((a) => !/chibi proportions|retro RPG|bold dark outline/.test(a.prompt)));
});

test("art queue: the start room first, then rooms by distance; it follows the player", async () => {
  const s = biscuit();
  const finish: (() => void)[] = [];
  const events: string[] = [];
  const queue = new ArtQueue(s, (key, event) => events.push(`${event}:${key}`), { draw: () => new Promise<void>((r) => finish.push(r)), cached: () => false });
  queue.start();
  const running = queue.items().filter((i) => i.status === "running");
  assert.equal(running.length, 3);
  assert.ok(running.every((i) => i.rooms.length === 0 || i.rooms.includes("r1")));
  assert.equal(events[0], "start:sidekick", "the partner, who briefs you first, is drawn first");
  assert.equal(events[1], "start:r1_floor", "then the slowest picture, the floor");
  // The player heads for the boathouse: its pictures jump the queue.
  queue.focus("r3");
  const next = queue.waiting()[0];
  assert.ok(queue.spec(next)!.rooms.includes("r3"), next);
  finish.shift()!();
  await new Promise((r) => setTimeout(r, 0));
  const done = queue.items().find((i) => i.status === "done")!;
  assert.equal(typeof done.ms, "number");
  assert.ok(events.includes(`end:${done.key}`));
  assert.equal(queue.items().filter((i) => i.status === "running").length, 3, "a free slot is filled at once");
  queue.stop();
});

test("stand-ins are themed from the room's own words", () => {
  assert.equal(materialOf("brushed titanium deck plating with caution stripes"), "metal");
  assert.equal(materialOf("lush manicured lawn grass"), "grass");
  assert.equal(materialOf("polished black and gold Art Deco marble"), "stone");
  assert.equal(materialOf("old weathered oak planks"), "wood");
  assert.equal(materialOf("deep green patterned carpet"), "carpet");
});

// ---------- rasterising ----------

const CIRCLE = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><circle cx="60" cy="50" r="40" fill="#c03030"/></svg>`;
const GRADIENT = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><defs><linearGradient id="g"><stop offset="0" stop-color="#000"/><stop offset="1" stop-color="#fff"/></linearGradient></defs><rect width="256" height="256" fill="url(#g)"/></svg>`;

test("story art is smooth and high-resolution: soft edges, trimmed, true to shape", () => {
  const p = smoothSprite(CIRCLE, 160, 160);
  assert.equal(p.w, 160, "fitted to the box");
  assert.ok(Math.abs(p.h - 160) <= 1, "a circle stays round");
  const alphas = new Set<number>();
  for (let i = 3; i < p.data.length; i += 4) alphas.add(p.data[i]);
  assert.ok([...alphas].some((a) => a > 0 && a < 255), "anti-aliased edges");
});

test("story tiles repeat without a seam", () => {
  const size = 64;
  const t = smoothTile(GRADIENT, size);
  let diff = 0;
  for (let y = 0; y < size; y++) diff += Math.abs(t.data[(y * size) * 4] - t.data[(y * size + size - 1) * 4]);
  assert.ok(diff / size < 30, `left and right edges differ by ${diff / size} on average`);
});

test("classic mode's pixel art is unchanged: hard edges only", () => {
  const p = spritePixels(CIRCLE, 32, 32);
  for (let i = 3; i < p.data.length; i += 4) assert.ok(p.data[i] === 0 || p.data[i] === 255);
});

// ---------- healing the model's slips ----------

test("a code that is never shown before it is needed is rejected", () => {
  const errors = broken((s) => {
    const n = s.puzzle.find((x) => x.id === "n5")!;
    n.action = { type: "code", prop: "p_padlock", code: "4471", prompt: "The padlock has a dial." };
  });
  assert.ok(errors.some((e) => /never shown/.test(e)), errors.join("\n"));
});

test("healing fixes the usual slips, and the result passes every check", () => {
  const s = biscuit();
  // An action aimed at a passage instead of a prop, a use with no item, a code nobody shows,
  // and a lock that can never open.
  s.puzzle.find((x) => x.id === "n5")!.action = { type: "use", item: "", prop: "p2" };
  s.puzzle.find((x) => x.id === "n2")!.action = { type: "code", prop: "p_wheelbarrow", code: "818", prompt: "A combination." };
  s.passages.find((p) => p.id === "p3")!.lock = "n6";
  assert.ok(validate(s).length > 0);
  const { story, changes } = heal(s);
  assert.deepEqual(validate(story), [], changes.join("\n"));
  const n5 = story.puzzle.find((x) => x.id === "n5")!;
  assert.equal(n5.action.type, "use");
  if (n5.action.type === "use") {
    assert.equal(n5.action.item, "i_key", "the item the step must mean");
    assert.equal(story.props.find((p) => n5.action.type === "use" && p.id === n5.action.prop)!.room, "r1", "a prop on the reachable side of the passage");
  }
  assert.match(story.puzzle.find((x) => x.id === "n1")!.reveals, /818/);
  assert.equal(story.passages.find((p) => p.id === "p3")!.lock, null);
  assert.ok(changes.length >= 3);
});

test("art queue: a character drawn cut off is drawn once more as a full figure", async () => {
  const s = biscuit();
  const drawn: string[] = [];
  let resolveAll: () => void = () => {};
  const finished = new Promise<void>((r) => (resolveAll = r));
  const queue = new ArtQueue(s, () => queue.allDone() && resolveAll(), {
    draw: async (spec) => void drawn.push(`${spec.key}${spec.prompt.endsWith("[full]") ? "+full" : ""}`),
    cached: () => false,
    redo: (spec) => (spec.key === "player" && !spec.prompt.endsWith("[full]") ? `${spec.prompt} [full]` : null),
  });
  queue.start();
  await finished;
  assert.deepEqual(drawn.filter((d) => d.startsWith("player")), ["player", "player+full"]);
  assert.ok(queue.spec("player")!.prompt.endsWith("[full]"));
});

// ---------- the case notebook ----------

test("notebook: a code is pinned once it has been shown, and marked used after", () => {
  const e = new StoryEngine(murder());
  const ask = (who: string, topics: string[] = [], shown: string[] = []) => e.talked(who, "?", "!", e.opens(who, { topics, shown }));
  assert.deepEqual(e.pinned(), [], "nothing to keep in mind yet");
  ask("c_bruno", ["n1"]);
  e.move("p1");
  ask("c_ilse", ["n2"]);
  e.move("p1");
  e.move("p4");
  ask("c_okafor", ["n3"]);
  e.move("p4");
  e.move("p1");
  assert.ok(!e.pinned().some((p) => p.kind === "code"), "the code is not known before Dr Varga gives it");
  ask("c_ilse", [], ["t_chef"]);
  const code = e.pinned().find((p) => p.kind === "code")!;
  assert.equal(code.text, "1987");
  assert.match(code.detail, /^For the lift keypad in The Star Library/);
  assert.ok(e.state.journal.some((j) => j.kind === "code" && j.text.includes("1987")));
  e.enterCode("p_liftpanel", "1987");
  assert.match(e.pinned().find((p) => p.kind === "code")!.detail, /^Used at/);
});

test("notebook: locked doors you try are remembered until they open", () => {
  const e = new StoryEngine(biscuit());
  e.move("p2");
  const lock = e.pinned().find((p) => p.kind === "locked")!;
  assert.match(lock.text, /boathouse gate/i);
  assert.match(lock.detail, /padlocked/);
  e.state.done = ["n1", "n2", "n3", "n4", "n5"];
  assert.equal(e.pinned().filter((p) => p.kind === "locked").length, 0);
});

test("notebook: conversations, clues, finds, opened doors and hints are all logged in order", () => {
  const e = new StoryEngine(biscuit());
  e.talked("c_rosa", "What was that squeaking sound?", "A toy duck!", e.opens("c_rosa", { topics: ["n1"], shown: [] }));
  e.hint();
  e.move("p1");
  e.interact("p_wheelbarrow");
  const kinds = e.state.journal.map((j) => j.kind);
  assert.deepEqual(kinds, ["talk", "clue", "found", "hint", "clue", "found"]);
  const talk = e.state.journal.find((j) => j.kind === "talk")!;
  assert.equal(talk.who, "Rosa");
  assert.match(talk.text, /squeaking/);
  assert.equal(e.state.journal.at(-1)!.roomName, "The Duck Pond");
  assert.deepEqual(e.state.journal.map((j) => j.n), [1, 2, 3, 4, 5, 6]);
  const view = e.view(null, "play");
  assert.equal(view.journal.length, 6);
});

test("every hand-written story has a backstory and lore for each room to tell while art is drawn", () => {
  for (const s of stories) {
    assert.ok((s.background ?? []).length >= 3, s.title);
    for (const r of s.rooms) assert.ok((r.lore ?? []).length >= 1, `${s.title}: ${r.name}`);
    const view = new StoryEngine(s).view(null, "intro");
    assert.ok(view.story!.background.length >= 3);
    assert.ok(view.story!.rooms.every((r) => r.lore.length >= 1));
    // The stories told while waiting never give away what a step reveals.
    const told = [...(s.background ?? []), ...s.rooms.flatMap((r) => r.lore ?? [])].join(" ");
    for (const n of s.puzzle) assert.ok(!told.includes(n.reveals));
    for (const n of s.puzzle) if (n.action.type === "code") assert.ok(!told.includes(n.action.code), "no code is given away while waiting");
  }
});

test("repair drops any backstory or lore line that would give a code away", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const raw: any = structuredClone(discoveryRaw);
  raw.puzzle[1].action = { type: "code", prop: "p_breaker", code: "4471", prompt: "The breaker wants a code." };
  raw.background = ["The station was launched in 2091.", "Its old access code was 4471, they say."];
  raw.rooms[0].lore = ["Someone scratched 4471 into the bulkhead.", "The bridge smells of coffee."];
  const story = repair(raw, discoveryPlan(), seeded(2));
  assert.deepEqual(story.background, ["The station was launched in 2091."]);
  assert.deepEqual(story.rooms[0].lore, ["The bridge smells of coffee."]);
});
