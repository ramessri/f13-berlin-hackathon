// Writes a new mystery with Gemini before the game starts.
//
// Code decides the frame of each run so runs differ: the scenario archetype, the setting,
// the room graph (topology and walls), the puzzle pattern and how many rooms, all chosen
// away from what recent runs used. Gemini writes everything inside that frame. Its output
// is repaired (ids, references, rooms) and then played through by the validator; a story
// that cannot be finished is sent back with the reasons, and after three tries a
// hand-written story is used instead.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Ambience, Passage, PuzzleAction, PuzzleNode, ScenarioArchetype, StagePattern, Story, StoryCharacter, StoryItem, StoryProp, StoryRoom, Surface, Topology, UiTheme, WinCondition } from "../../shared/story.ts";
import { STORY_SCHEMA } from "../../shared/story.ts";
import { config } from "../config.ts";
import { geminiJson } from "../gemini.ts";
import { ROOT } from "../truth.ts";
import { heal, skeleton, validate } from "./graph.ts";
import type { Skeleton } from "./graph.ts";

// ---------- what a run can be ----------

const SETTINGS: Record<ScenarioArchetype, { setting: string; category: string }[]> = {
  murder_mystery: [
    { setting: "a 1920s ocean liner's captain's gala", category: "ship" },
    { setting: "a snowbound alpine observatory hotel", category: "mountain" },
    { setting: "a jazz-age theatre on premiere night", category: "theatre" },
    { setting: "a vineyard estate's harvest dinner", category: "estate" },
    { setting: "a luxury sleeper train crossing the mountains", category: "train" },
    { setting: "a natural history museum's after-hours fundraiser", category: "museum" },
    { setting: "a lighthouse keeper's island retreat in a storm", category: "island" },
    { setting: "a neon-lit penthouse at a tech launch party", category: "futuristic city" },
  ],
  discovery: [
    { setting: "a deep-space survey vessel charting an unknown star system", category: "space" },
    { setting: "an orbital observatory above a gas giant", category: "space station" },
    { setting: "a deep-sea research station on a trench wall", category: "underwater" },
    { setting: "a polar expedition camp tracking an aurora anomaly", category: "polar" },
    { setting: "a jungle expedition base beside a lost temple", category: "jungle" },
    { setting: "a desert radio-telescope array", category: "desert" },
    { setting: "a volcanic island geology outpost", category: "volcano" },
  ],
  document_hunt: [
    { setting: "an embassy archive during a diplomatic crisis", category: "embassy" },
    { setting: "a corporate tower the night before a merger", category: "corporate" },
    { setting: "a cold-war bunker under a quiet town", category: "bunker" },
    { setting: "a historic university library", category: "library" },
    { setting: "a mountain monastery's scriptorium", category: "monastery" },
    { setting: "a research vault inside a hydroelectric dam", category: "industrial" },
    { setting: "a 1960s spy agency safehouse", category: "spy" },
  ],
  find_target: [
    { setting: "a sprawling botanical garden estate", category: "garden" },
    { setting: "a grand overnight express train", category: "train" },
    { setting: "a harbour district at dawn", category: "harbour" },
    { setting: "a mountain ski lodge", category: "mountain" },
    { setting: "a natural history museum", category: "museum" },
    { setting: "a travelling circus between shows", category: "circus" },
    { setting: "a busy airport terminal", category: "airport" },
    { setting: "a city zoo after closing time", category: "zoo" },
  ],
};

const ARCHETYPE_BRIEF: Record<ScenarioArchetype, string> = {
  murder_mystery: `MURDER MYSTERY (a whodunit). Someone has been killed, poisoned, or a crime of similar weight was committed (a heist or sabotage is fine too); noir or golden-age detective tone, no gore. 3 or 4 suspects spread over the rooms, each with an alibi and a motive ("suspect" filled in). Exactly one is the culprit. Clues (documents, objects, testimonies) rule the innocent out and expose the culprit, ideally by catching a lie in someone's alibi. The story is won by an accusation ("win.type" = "accuse"): list in "win.requires" the puzzle nodes whose clues are needed before an accusation is allowed, and in "win.evidence" the items that prove it. The culprit never confesses during the puzzle; their "confession" is only spoken when they are named.`,
  discovery: `SCIENTIFIC DISCOVERY. An expedition or research crew is on the edge of a real discovery (a new planet, a new species, a signal, a lost structure). Gather calibration parts, readings, samples or charts across the rooms and bring them to a main instrument (telescope, astrometrics console, sonar array, scanner) to confirm and name the discovery. The story is won by the final node ("win.type" = "node") where the discovery is confirmed.`,
  document_hunt: `DOCUMENT HUNT (intel retrieval). A specific document must be found, unlocked and authenticated: a treaty, a patent, a will, a cipher book, a dossier. Track down clearances, keys, ciphers, informants and hidden files across the rooms. The story is won by the final node ("win.type" = "node") where the document is retrieved.`,
  find_target: `FIND THE MISSING ONE. A pet, a person or a precious object is missing. Follow physical trails, eyewitness accounts and cross-room tools or treats to track them down. The story is won by the final node ("win.type" = "node") where they are found.`,
};

const PATTERN_BRIEF: Record<StagePattern, string> = {
  cross_room_fetch: `CROSS-ROOM FETCH AND USE: a person or a broken system in a later room needs something that is in an earlier room. The player must go back for it, then return and use it ("use") or give it ("show") there to unlock the next breakthrough.`,
  testimony_contradiction: `TESTIMONY AND CONTRADICTION: the player hears a claim or alibi in one room (an "ask" node that gives a testimony item), finds physical evidence that contradicts it in another room, then confronts someone in a third room by showing that evidence ("show").`,
  multi_clue_synthesis: `MULTI-CLUE SYNTHESIS: two or three clues or components are collected in different rooms; one later node (a device, a locked chamber, a deduction) requires all of them at once.`,
  code_relay: `CODE RELAY: a number, word or symbol found in one room (written in a "reveals" text) must be entered at a device or lock in another room (a "code" action whose "prompt" tells the player where the answer came from).`,
};

const TOPOLOGY_BRIEF: Record<Topology, string> = {
  linear: "a line of rooms; later puzzles still send the player back to earlier rooms",
  hub: "a central hub room with rooms off it; the player keeps returning to the hub",
  branch: "a corridor with a side room off it",
  loop: "a ring of rooms the player can walk round",
};

const PATTERNS_FOR: Record<ScenarioArchetype, StagePattern[]> = {
  murder_mystery: ["testimony_contradiction", "multi_clue_synthesis", "cross_room_fetch", "code_relay"],
  discovery: ["multi_clue_synthesis", "cross_room_fetch", "code_relay"],
  document_hunt: ["code_relay", "cross_room_fetch", "multi_clue_synthesis", "testimony_contradiction"],
  find_target: ["cross_room_fetch", "testimony_contradiction", "multi_clue_synthesis", "code_relay"],
};

const TOPOLOGIES: Topology[] = ["linear", "hub", "branch", "loop"];
const ARCHETYPE_IDS: ScenarioArchetype[] = ["murder_mystery", "discovery", "document_hunt", "find_target"];

export interface Plan {
  archetype: ScenarioArchetype;
  setting: string;
  category: string;
  topology: Topology;
  pattern: StagePattern;
  rooms: number;
  skeleton: Skeleton;
  custom: boolean;
}

const pick = <T,>(list: T[], rand: () => number = Math.random) => list[Math.floor(rand() * list.length)];

// Everything about the frame of the run, chosen away from the last few runs.
export function plan(opts: { theme?: string; archetype?: ScenarioArchetype; recent?: Story[] }, rand: () => number = Math.random): Plan {
  const recent = opts.recent ?? [];
  const last = recent[0];
  const archetype = opts.archetype ?? pick(ARCHETYPE_IDS.filter((a) => a !== last?.archetype), rand);
  const usedCategories = new Set(recent.slice(0, 4).map((s) => s.setting_category));
  const pool = SETTINGS[archetype].filter((s) => !usedCategories.has(s.category));
  const chosen = pick(pool.length ? pool : SETTINGS[archetype], rand);
  const topology = pick(TOPOLOGIES.filter((t) => t !== last?.topology), rand);
  const patterns = PATTERNS_FOR[archetype].filter((p) => p !== last?.pattern);
  const pattern = pick(patterns.length ? patterns : PATTERNS_FOR[archetype], rand);
  const rooms = topology === "loop" ? pick([4, 5], rand) : pick([3, 4, 4, 5], rand);
  const custom = !!opts.theme?.trim();
  return {
    archetype,
    setting: custom ? opts.theme!.trim() : chosen.setting,
    category: custom ? "custom" : chosen.category,
    topology,
    pattern,
    rooms,
    skeleton: skeleton(topology, rooms, rand),
    custom,
  };
}

// The names, items and props of recent runs, so Gemini is told not to reuse them.
function avoidBlock(recent: Story[]): string {
  if (recent.length === 0) return "";
  const r = recent.slice(0, 6);
  const list = (xs: string[]) => [...new Set(xs.filter(Boolean))].slice(0, 40).join("; ");
  return [
    "FRESHNESS. Recent runs used the following. Do NOT reuse any of these names, rooms, items or props, and do not echo their plots:",
    `- titles: ${list(r.map((s) => s.title))}`,
    `- settings: ${list(r.map((s) => s.setting))}`,
    `- character and sidekick names: ${list(r.flatMap((s) => [...s.characters.map((c) => c.name), s.sidekick.name]))}`,
    `- room names: ${list(r.flatMap((s) => s.rooms.map((x) => x.name)))}`,
    `- items: ${list(r.flatMap((s) => s.items.map((x) => x.name)))}`,
    `- props: ${list(r.flatMap((s) => s.props.map((x) => x.name)))}`,
  ].join("\n");
}

// ---------- the prompt ----------

const SYSTEM = `You design short point-and-click adventure mysteries for a 2D game in the style of early-to-mid 2000s PC adventure games: detailed, atmospheric, a little cinematic. The player walks between connected rooms, talks out loud to characters, searches things, uses items on things and enters codes. A partner (the sidekick) talks to them on a radio.

You receive a fixed frame: the scenario type, the setting, the rooms and the passages between them (ids and walls are fixed; you name and describe them), and the puzzle pattern. You return the whole story as JSON.

THE WORLD
- Every room is a distinct place inside the setting, with its own floor and wall materials and 2 to 4 props that only make sense there. Be setting-authentic and specific, never generic: on a spaceship use things like brushed titanium deck plating with caution stripes, riveted bulkhead walls with recessed panels, navigation consoles, holographic star tables, cryo-pods, airlock hatches; in a botanical estate use manicured lawn, flagstone paths, boxwood hedges, glass greenhouse frames, stone fountains, rose trellises, gazebos. No plain wooden crates, plain doors or potted plants unless the setting truly calls for them.
- "look" fields are for an illustrator: shape, materials, colours, wear, light. Characters: one person, full body, clothing, hair, age, build; realistic proportions.
- Props: single solid objects (furniture, machines, containers, fixtures); never people or animals. "size": small (a lamp, a safe), medium (a desk, a console), large (a telescope, a carriage, a fountain).
- Rooms hold 0, 1 or 2 characters. Vary it: an empty archive or engine bay with only devices and clues is good; two people who contradict each other in one room is good.
- Passages are setting-specific (an airlock hatch, a greenhouse door, a bulkhead, a garden arch, a service hatch). A locked passage names its lock in "locked_text" ("The hatch needs engineering clearance.").
- "ambience" is the room's floating particles or light: dust, pollen, stars, glow, rain, snow, embers, bubbles, leaves or none. "light" is a hex colour for the room's light.

THE PUZZLE (a dependency graph over the rooms)
- 5 to 9 puzzle nodes. Each is ONE action in ONE place:
  "search" a prop (it gives items or reveals writing); "ask" a character about a "topic" (it gives a testimony item or reveals a fact); "show" an item to a character; "use" an item on a prop; "code": enter a "code" at a prop.
- "requires" lists nodes that must be done first. "gives" lists items it adds to the bag. Passages may be locked by a node ("lock").
- Every item that is used or shown must be given by some earlier node. No circles. Everything must be reachable from the start room. Things in one room must depend on things in other rooms, so the player walks back and forth.
- "reveals" is what the player learns: for ask/show, the character's words (one or two sentences, in their voice); for search/use/code, what is found or read. When a node gives a clue for later, the reveals text must make the next step clear (a code must appear in some reveals text before it is needed).
- "objective" is a short goal ("Restore power to the lab"). "done_line" is the sidekick's short reaction.
- Item "kind": object, document, or testimony (a statement someone made, which can be shown to others later).

WHILE THE PLAYER WAITS
Pictures take a little while to draw, so the sidekick tells stories in the gaps. Write them to be worth listening to, and never give away a clue, a code or the answer:
- "background": 3 or 4 short paragraphs (two or three sentences each) of backstory: the history of the place, the people involved and what is at stake. Read while the first room is drawn.
- each room's "lore": 2 or 3 sentences about that room: its history, a rumour, a detail of atmosphere. Read while the player waits at its door.

TONE
- Smart, warm, a little wry. Sidekick lines are spoken on a radio: one or two short sentences.
- Characters have distinct, easy-to-say names that fit the setting and are not the usual stock names.
- The sidekick is a woman (she is voiced by a woman): her name and her "look" must describe a woman.
- No gore and nothing explicit.

THE HUD THEME
- "theme" sets the game interface colours for this run: "accent" and "accent2" are bright hex colours, "panel" a very dark hex tint, "ink" a light text colour, "surface" one of steel, stone, wood, glass, paper, fabric, foliage, and "mood" a few words (e.g. "engineered steel and cyan", "natural emerald and warm stone", "moody amber and mahogany").
- "style" is one sentence of art direction for every picture: palette, lighting, era, mood.`;

const STR = { type: "STRING" };
const ARR = (items: unknown) => ({ type: "ARRAY", items });
const OBJ = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({ type: "OBJECT", properties, required });

const SCHEMA = OBJ({
  title: STR,
  premise: STR,
  goal: STR,
  setting: STR,
  style: STR,
  ending_title: STR,
  finale: STR,
  theme: OBJ({ accent: STR, accent2: STR, panel: STR, ink: STR, surface: { type: "STRING", enum: ["steel", "stone", "wood", "glass", "paper", "fabric", "foliage"] }, mood: STR }),
  player: OBJ({ title: STR, look: STR }),
  sidekick: OBJ({ name: STR, look: STR }),
  intro: ARR(STR),
  background: ARR(STR),
  rooms: ARR(OBJ({
    id: STR, name: STR, blurb: STR, intro: STR, outdoor: { type: "BOOLEAN" }, floor: STR, wall: STR,
    ambience: { type: "STRING", enum: ["dust", "pollen", "stars", "glow", "rain", "snow", "embers", "bubbles", "leaves", "none"] }, light: STR,
    lore: ARR(STR),
  })),
  passages: ARR(OBJ({ id: STR, name: STR, look: STR, lock: STR, locked_text: STR })),
  characters: ARR(OBJ({
    id: STR, room: STR, name: STR, role: STR, gender: { type: "STRING", enum: ["female", "male"] }, look: STR, persona: STR, voice: STR,
    knows: ARR(STR), alibi: STR, motive: STR,
  })),
  props: ARR(OBJ({ id: STR, room: STR, name: STR, look: STR, size: { type: "STRING", enum: ["small", "medium", "large"] } })),
  items: ARR(OBJ({ id: STR, name: STR, look: STR, description: STR, kind: { type: "STRING", enum: ["object", "document", "testimony"] } })),
  puzzle: ARR(OBJ({
    id: STR, objective: STR,
    action: OBJ({
      type: { type: "STRING", enum: ["search", "ask", "show", "use", "code"] },
      prop: STR, character: STR, item: STR, topic: STR, ask_example: STR, code: STR, prompt: STR,
    }),
    requires: ARR(STR), gives: ARR(STR), reveals: STR, done_line: STR,
  })),
  win: OBJ({
    type: { type: "STRING", enum: ["node", "accuse"] }, node: STR, culprit: STR, requires: ARR(STR), evidence: ARR(STR),
    motive: STR, confession: STR, wrong_line: STR,
  }),
});

function frame(p: Plan, recent: Story[]): string {
  const sk = p.skeleton;
  const walls = sk.passages.map((x) => `- ${x.id}: joins ${x.a} (its ${x.side} wall) and ${x.b} (its opposite wall)`).join("\n");
  return [
    `SCENARIO: ${ARCHETYPE_BRIEF[p.archetype]}`,
    p.custom ? `SETTING (the player asked for this): ${p.setting}` : `SETTING: ${p.setting}. Make it your own: give it a specific place, era and name.`,
    `ROOMS (fixed ids, ${TOPOLOGY_BRIEF[p.topology]}): ${sk.rooms.map((r) => r.id).join(", ")}. The player starts in ${sk.start}. Return exactly these room ids.`,
    `PASSAGES (fixed ids and walls; return each with a name, a look, and lock = the id of the puzzle node that opens it, or "" if it is open from the start):\n${walls}`,
    `PUZZLE PATTERN: ${PATTERN_BRIEF[p.pattern]}`,
    `Use short lowercase ids of your own for characters, props, items and nodes (e.g. "c_vera", "p_console", "i_fuse", "n3"). An action's "prop" is always a prop id, never a passage id: to open a locked passage, put a prop (a keypad, a lock, a panel) in a room the player can already reach, and lock the passage with the node done at that prop.`,
    `Every field must be present. In an action fill only the fields its type uses and set the others to "": search needs prop; ask needs character, topic and ask_example; show needs character and item; use needs item and prop; code needs prop, code and prompt. In win, fill node (for "node") or culprit, requires, evidence, motive, confession and wrong_line (for "accuse"). Characters who are not suspects have alibi and motive "".`,
    `PROPS AND PEOPLE: every room needs 2 to 4 entries in "props" (the puzzle objects plus setting-specific scenery). The cast is 2 to 5 characters in all (a whodunit: 3 or 4 suspects), at most 2 per room, and at most one room is empty of people.`,
    `CODES: a code must be written out in the "reveals" of a node that the code node requires (directly or further back), so the player has seen it before they need it.`,
    `Check before answering: starting in ${sk.start} and only walking through open passages, every node can be done in order, every locked passage's lock node is in a room reachable before that passage opens, and every item used or shown is given by an earlier node.`,
    avoidBlock(recent),
  ].filter(Boolean).join("\n\n");
}

// ---------- repair ----------

const slug = (s: unknown) => String(s ?? "").toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 32);
const text = (v: unknown, fallback = "") => (typeof v === "string" && v.trim() ? v.trim() : fallback);
const list = (v: unknown) => (Array.isArray(v) ? v : []);
const AMBIENCE: Ambience[] = ["dust", "pollen", "stars", "glow", "rain", "snow", "embers", "bubbles", "leaves", "none"];
const SURFACES: Surface[] = ["steel", "stone", "wood", "glass", "paper", "fabric", "foliage"];

// ---------- colours ----------

function hex(v: unknown, fallback: string): number[] {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(v ?? "").trim());
  const h = m ? m[1] : fallback.slice(1);
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
const toHex = (c: number[]) => `#${c.map((x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, "0")).join("")}`;
export const luminance = (c: number[]) => {
  const l = c.map((x) => {
    const s = x / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2];
};
const mix = (c: number[], to: number, t: number) => c.map((x) => x + (to - x) * t);

// Colours from the model are pushed until they read well: dark panels, bright accents, light ink.
export function sanitizeTheme(raw: any): UiTheme {
  let panel = hex(raw?.panel, "#151a22");
  while (luminance(panel) > 0.035) panel = mix(panel, 0, 0.2);
  let accent = hex(raw?.accent, "#4fb8e8");
  while (luminance(accent) < 0.28) accent = mix(accent, 255, 0.15);
  let accent2 = hex(raw?.accent2, "#e8b04f");
  while (luminance(accent2) < 0.22) accent2 = mix(accent2, 255, 0.15);
  let ink = hex(raw?.ink, "#e6ecf2");
  while (luminance(ink) < 0.7) ink = mix(ink, 255, 0.2);
  return {
    accent: toHex(accent), accent2: toHex(accent2), panel: toHex(panel), ink: toHex(ink),
    surface: SURFACES.includes(raw?.surface) ? raw.surface : "steel",
    mood: text(raw?.mood, "polished and calm"),
  };
}

// Floor plans: eight presets, spread over the rooms so neighbours differ.
function layouts(n: number, rand: () => number): number[] {
  const order = [0, 1, 2, 3, 4, 5, 6, 7].sort(() => rand() - 0.5);
  return Array.from({ length: n }, (_, i) => order[i % order.length]);
}

// Turns the model's JSON into a Story: ids normalised, references matched, rooms and walls
// taken from the frame, node rooms worked out from their prop or character.
export function repair(raw: any, p: Plan, rand: () => number = Math.random): Story {
  if (!raw || typeof raw !== "object") throw new Error("the answer is not a story");
  const sk = p.skeleton;
  const rawRooms = new Map(list(raw.rooms).map((r: any) => [slug(r?.id), r]));
  const plans = layouts(sk.rooms.length, rand);
  const rooms: StoryRoom[] = sk.rooms.map((s, i) => {
    const r: any = rawRooms.get(s.id) ?? list(raw.rooms)[i] ?? {};
    return {
      id: s.id,
      name: text(r.name, `Room ${i + 1}`),
      blurb: text(r.blurb),
      intro: text(r.intro, "Let's have a look around."),
      outdoor: r.outdoor === true,
      floor: text(r.floor, "worn flagstones"),
      wall: text(r.wall, "plastered stone wall"),
      ambience: AMBIENCE.includes(r.ambience) ? r.ambience : "dust",
      light: toHex(hex(r.light, "#ffe2b0")),
      layout: plans[i],
      pos: s.pos,
      lore: list(r.lore).map((l) => text(l)).filter(Boolean).slice(0, 3),
    };
  });
  const roomIds = new Set(rooms.map((r) => r.id));
  const roomOf = (v: unknown) => {
    const id = slug(v);
    return roomIds.has(id) ? id : "";
  };

  const rawPassages = new Map(list(raw.passages).map((x: any) => [slug(x?.id), x]));
  const passages: Passage[] = sk.passages.map((s) => {
    const x: any = rawPassages.get(s.id) ?? {};
    return {
      ...s,
      name: text(x.name, "the door"),
      look: text(x.look, "a heavy door"),
      lock: x.lock && slug(x.lock) && slug(x.lock) !== "null" ? slug(x.lock) : null,
      locked_text: text(x.locked_text, "It's locked."),
    };
  });

  const murder = p.archetype === "murder_mystery";
  const characters: StoryCharacter[] = list(raw.characters).map((c: any) => ({
    id: slug(c.id) || slug(c.name),
    room: roomOf(c.room),
    name: text(c.name, "Someone"),
    role: text(c.role, "a local"),
    gender: c.gender === "male" ? "male" : "female",
    look: text(c.look, "a person in everyday clothes"),
    persona: text(c.persona, "Polite and guarded."),
    voice: text(c.voice, "even"),
    knows: list(c.knows).map((k) => text(k)).filter(Boolean).slice(0, 4),
    suspect: murder && text(c.alibi) ? { alibi: text(c.alibi), motive: text(c.motive, "unclear") } : null,
  }));
  const props: StoryProp[] = list(raw.props).map((x: any) => ({
    id: slug(x.id) || slug(x.name),
    room: roomOf(x.room),
    name: text(x.name, "a cabinet"),
    look: text(x.look, text(x.name, "a cabinet")),
    size: x.size === "small" || x.size === "large" ? x.size : "medium",
  }));
  const items: StoryItem[] = list(raw.items).map((x: any) => ({
    id: slug(x.id) || slug(x.name),
    name: text(x.name, "a clue"),
    look: text(x.look, text(x.name, "a small object")),
    description: text(x.description, "It must mean something."),
    kind: x.kind === "document" || x.kind === "testimony" ? x.kind : "object",
  }));
  const propRoom = new Map(props.map((x) => [x.id, x.room]));
  const charRoom = new Map(characters.map((x) => [x.id, x.room]));

  const puzzle: PuzzleNode[] = list(raw.puzzle).map((n: any, i: number) => {
    const a = n.action ?? {};
    const type = ["search", "ask", "show", "use", "code"].includes(a.type) ? a.type : "search";
    let action: PuzzleAction;
    if (type === "ask") action = { type, character: slug(a.character), topic: text(a.topic), ask_example: text(a.ask_example, `What can you tell me about ${text(a.topic, "this")}?`) };
    else if (type === "show") action = { type, character: slug(a.character), item: slug(a.item) };
    else if (type === "use") action = { type, item: slug(a.item), prop: slug(a.prop) };
    else if (type === "code") action = { type, prop: slug(a.prop), code: text(a.code), prompt: text(a.prompt, "Enter the code.") };
    else action = { type: "search", prop: slug(a.prop) };
    const at = "prop" in action ? propRoom.get(action.prop) : "character" in action ? charRoom.get(action.character) : undefined;
    return {
      id: slug(n.id) || `n${i + 1}`,
      room: at || roomOf(n.room),
      objective: text(n.objective, "Find out more"),
      action,
      requires: list(n.requires).map(slug).filter(Boolean),
      gives: list(n.gives).map(slug).filter(Boolean),
      reveals: text(n.reveals),
      done_line: text(n.done_line, "Good. Let's keep going."),
    };
  });

  const w = raw.win ?? {};
  let win: WinCondition;
  if (murder) {
    win = {
      type: "accuse",
      culprit: slug(w.culprit),
      requires: list(w.requires).map(slug).filter(Boolean),
      evidence: list(w.evidence).map(slug).filter(Boolean),
      motive: text(w.motive, "money"),
      confession: text(w.confession, "Fine. It was me."),
      wrong_line: text(w.wrong_line, "That didn't land. The evidence points somewhere else."),
    };
  } else {
    // Without a stated final node, the last node in the list is the finish.
    win = { type: "node", node: slug(w.node) || puzzle.at(-1)?.id || "" };
  }

  // The stories told while the player waits must not give a code away.
  const codes = puzzle.flatMap((n) => (n.action.type === "code" && n.action.code.trim() ? [n.action.code.trim().toLowerCase()] : []));
  const safe = (lines: string[]) => lines.filter((l) => !codes.some((c) => l.toLowerCase().includes(c)));
  for (const r of rooms) r.lore = safe(r.lore ?? []);

  const title = text(raw.title, "An Untitled Mystery");
  return {
    schema: STORY_SCHEMA,
    id: `${slug(title).slice(0, 24) || "story"}_${Date.now().toString(36)}`,
    archetype: p.archetype,
    title,
    premise: text(raw.premise),
    goal: text(raw.goal, "Solve the mystery"),
    setting: text(raw.setting, p.setting),
    setting_category: p.category,
    style: text(raw.style, "rich painted colours and soft dramatic lighting"),
    theme: sanitizeTheme(raw.theme),
    topology: p.topology,
    pattern: p.pattern,
    player: { title: text(raw.player?.title, "Investigator"), look: text(raw.player?.look, "an investigator in a long coat") },
    sidekick: { name: text(raw.sidekick?.name, "Wren"), look: text(raw.sidekick?.look, "a woman with a radio headset") },
    intro: list(raw.intro).map((l) => text(l)).filter(Boolean).slice(0, 3),
    background: safe(list(raw.background).map((l) => text(l)).filter(Boolean)).slice(0, 4),
    start: sk.start,
    rooms,
    passages,
    characters,
    props,
    items,
    puzzle,
    win,
    finale: text(raw.finale, "We did it."),
    ending_title: text(raw.ending_title, "Case closed"),
  };
}

// ---------- writing ----------

export async function writeStory(opts: { theme?: string; archetype?: ScenarioArchetype; recent?: Story[] } = {}): Promise<Story> {
  const p = plan(opts);
  const base = frame(p, opts.recent ?? []);
  console.error(`Writing a ${p.archetype} story: ${p.setting} (${p.rooms} rooms, ${p.topology}, ${p.pattern})`);
  let feedback = "";
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const raw = await geminiJson<any>({
        model: config.storyModel, system: SYSTEM, user: base + feedback, schema: SCHEMA, temperature: attempt ? 0.7 : 1, maxTokens: 14000, timeoutMs: 150_000,
      });
      // STORY_DEBUG=<folder> keeps every answer, to see what the model actually wrote.
      if (process.env.STORY_DEBUG) writeFileSync(path.join(process.env.STORY_DEBUG, `story-attempt-${attempt + 1}.json`), JSON.stringify(raw, null, 2));
      const story = repair(raw, p);
      const errors = validate(story);
      if (errors.length === 0) return story;
      console.error(`Story writer, attempt ${attempt + 1}: the story cannot be finished:\n  ${errors.slice(0, 8).join("\n  ")}`);
      // Small slips are fixed in code; the result still has to pass every check.
      const healed = heal(story);
      if (validate(healed.story).length === 0) {
        console.error(`  ...fixed in code: ${healed.changes.join("; ")}`);
        return healed.story;
      }
      feedback = `\n\nYOUR PREVIOUS ANSWER WAS REJECTED because it cannot be finished. Fix every one of these and return the whole story again:\n${errors.slice(0, 12).map((e) => `- ${e}`).join("\n")}\n\nYour previous answer was:\n${JSON.stringify(raw).slice(0, 12000)}`;
      lastError = new Error(errors[0]);
    } catch (error) {
      lastError = error as Error;
      console.error(`Story writer, attempt ${attempt + 1}:`, lastError.message);
    }
  }
  throw lastError ?? new Error("the story could not be written");
}

// ---------- hand-written stories ----------

const FALLBACK_DIR = path.join(ROOT, "case", "stories");

// Hand-written stories are stored in the final shape; they only get a fresh id.
export function loadStoryFile(file: string): Story {
  const raw = JSON.parse(readFileSync(file, "utf8")) as Story;
  return { ...raw, schema: STORY_SCHEMA, id: `${slug(raw.title).slice(0, 24)}_${Date.now().toString(36)}`, theme: sanitizeTheme(raw.theme) };
}

export function fallbackStories(): Story[] {
  return readdirSync(FALLBACK_DIR).filter((f) => f.endsWith(".json")).sort().map((f) => loadStoryFile(path.join(FALLBACK_DIR, f)));
}

// A hand-written story for when Gemini cannot be reached: of the asked-for kind if there is one.
export function fallbackStory(archetype?: ScenarioArchetype, avoid?: string): Story {
  const all = fallbackStories();
  const fits = all.filter((s) => (!archetype || s.archetype === archetype) && s.title !== avoid);
  return pick(fits.length ? fits : all);
}
