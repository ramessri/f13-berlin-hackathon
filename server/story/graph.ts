// The shape of a story's world and the checks that keep it fair.
//   skeleton(): rooms on a grid and the passages between them, for a given topology.
//     Code lays this out (so every passage has a real wall side and the map has real
//     positions); Gemini fills it with places, people and puzzles.
//   validate(): plays the story from the start room by simulation and lists everything that
//     would make it unfair or impossible: dangling ids, cycles, nodes that can never be done,
//     rooms that can never be reached, a win that can never happen.
import type { Passage, PuzzleNode, Side, Story, Topology } from "../../shared/story.ts";
import { OPPOSITE } from "../../shared/story.ts";

export interface Skeleton {
  rooms: { id: string; pos: { x: number; y: number } }[];
  passages: { id: string; a: string; b: string; side: Side }[];
  start: string;
}

const STEP: Record<Side, { x: number; y: number }> = { north: { x: 0, y: -1 }, south: { x: 0, y: 1 }, east: { x: 1, y: 0 }, west: { x: -1, y: 0 } };
const SIDES: Side[] = ["north", "south", "east", "west"];

type Rand = () => number;
const shuffle = <T,>(list: T[], rand: Rand) => {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

function sideBetween(a: { x: number; y: number }, b: { x: number; y: number }): Side {
  if (b.x > a.x) return "east";
  if (b.x < a.x) return "west";
  return b.y > a.y ? "south" : "north";
}

// Rooms on a grid, joined by passages between neighbours, in the shape of the topology.
export function skeleton(topology: Topology, count: number, rand: Rand = Math.random): Skeleton {
  const n = Math.max(3, Math.min(5, count));
  const pos: { x: number; y: number }[] = [];
  const links: [number, number][] = [];
  const taken = (p: { x: number; y: number }) => pos.some((q) => q.x === p.x && q.y === p.y);
  // A free neighbour of room i, or null.
  const grow = (i: number): { x: number; y: number } | null => {
    for (const side of shuffle(SIDES, rand)) {
      const p = { x: pos[i].x + STEP[side].x, y: pos[i].y + STEP[side].y };
      if (!taken(p)) return p;
    }
    return null;
  };
  const add = (from: number) => {
    const p = grow(from);
    if (!p) return false;
    pos.push(p);
    links.push([from, pos.length - 1]);
    return true;
  };
  pos.push({ x: 0, y: 0 });
  if (topology === "hub") {
    // A central room with spokes; the player starts in the middle.
    for (let i = 1; i < n; i++) if (!add(0)) add(i - 1);
  } else if (topology === "loop") {
    // A ring of four, with a fifth room hanging off it if there is one.
    const ring = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
    pos.length = 0;
    pos.push(...ring.slice(0, Math.max(3, Math.min(4, n))));
    if (pos.length === 3) pos[2] = { x: 1, y: 1 }; // three rooms cannot loop on a grid: an L
    for (let i = 1; i < pos.length; i++) links.push([i - 1, i]);
    if (pos.length === 4) links.push([3, 0]);
    for (let i = pos.length; i < n; i++) add(Math.floor(rand() * pos.length));
  } else if (topology === "branch") {
    // A corridor of rooms with a side room off the second one.
    add(0);
    for (let i = 2; i < n; i++) add(i === n - 1 && n >= 4 ? 1 : i - 1) || add(0);
  } else {
    for (let i = 1; i < n; i++) if (!add(i - 1)) add(0);
  }
  // Grid positions start at 0,0 for the map.
  const minX = Math.min(...pos.map((p) => p.x)), minY = Math.min(...pos.map((p) => p.y));
  const rooms = pos.map((p, i) => ({ id: `r${i + 1}`, pos: { x: p.x - minX, y: p.y - minY } }));
  const passages = links.map(([a, b], i) => ({ id: `p${i + 1}`, a: rooms[a].id, b: rooms[b].id, side: sideBetween(pos[a], pos[b]) }));
  return { rooms, passages, start: rooms[0].id };
}

// ---------- shared rules ----------

export const doorSide = (p: Passage, room: string): Side => (p.a === room ? p.side : OPPOSITE[p.side]);
export const otherEnd = (p: Passage, room: string): string => (p.a === room ? p.b : p.a);
export const passageOpen = (p: Passage, done: Set<string> | string[]) => !p.lock || (Array.isArray(done) ? done.includes(p.lock) : done.has(p.lock));

// Rooms the player can walk to from a room through open passages.
export function reachable(story: Story, from: string, done: Set<string> | string[]): Set<string> {
  const seen = new Set([from]);
  const queue = [from];
  while (queue.length) {
    const room = queue.shift()!;
    for (const p of story.passages) {
      if ((p.a !== room && p.b !== room) || !passageOpen(p, done)) continue;
      const next = otherEnd(p, room);
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen;
}

// Steps between rooms, ignoring locks: how far ahead a room is, for drawing order.
export function distances(story: Story, from: string): Map<string, number> {
  const dist = new Map([[from, 0]]);
  const queue = [from];
  while (queue.length) {
    const room = queue.shift()!;
    for (const p of story.passages) {
      if (p.a !== room && p.b !== room) continue;
      const next = otherEnd(p, room);
      if (!dist.has(next)) {
        dist.set(next, dist.get(room)! + 1);
        queue.push(next);
      }
    }
  }
  return dist;
}

// The item an action needs in the bag, if any.
export const needsItem = (n: PuzzleNode): string | null => (n.action.type === "use" || n.action.type === "show" ? n.action.item : null);

// Everything a node depends on, all the way back.
export function prerequisites(story: Story, id: string, seen = new Set<string>()): Set<string> {
  for (const r of story.puzzle.find((x) => x.id === id)?.requires ?? []) {
    if (seen.has(r)) continue;
    seen.add(r);
    prerequisites(story, r, seen);
  }
  return seen;
}

// A code must be seen before it is needed: in what an earlier step reveals, or in an item it gives.
export function codeShown(story: Story, n: PuzzleNode): boolean {
  if (n.action.type !== "code") return true;
  const want = n.action.code.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!want) return false;
  const earlier = [...prerequisites(story, n.id)].map((id) => story.puzzle.find((x) => x.id === id)!).filter(Boolean);
  const texts = [
    ...earlier.map((x) => x.reveals),
    ...earlier.flatMap((x) => x.gives).map((g) => story.items.find((i) => i.id === g)?.description ?? ""),
  ];
  return texts.some((t) => t.toLowerCase().replace(/[^a-z0-9]/g, "").includes(want));
}

// ---------- validation ----------

export function validate(story: Story): string[] {
  const errors: string[] = [];
  const ids = new Map<string, string>();
  const claim = (id: string, what: string) => {
    if (!id) errors.push(`a ${what} has no id`);
    else if (ids.has(id)) errors.push(`id "${id}" is used by both a ${ids.get(id)} and a ${what}`);
    else ids.set(id, what);
  };
  story.rooms.forEach((r) => claim(r.id, "room"));
  story.passages.forEach((p) => claim(p.id, "passage"));
  story.characters.forEach((c) => claim(c.id, "character"));
  story.props.forEach((p) => claim(p.id, "prop"));
  story.items.forEach((i) => claim(i.id, "item"));
  story.puzzle.forEach((n) => claim(n.id, "puzzle node"));
  const room = new Set(story.rooms.map((r) => r.id));
  const prop = new Map(story.props.map((p) => [p.id, p]));
  const char = new Map(story.characters.map((c) => [c.id, c]));
  const item = new Set(story.items.map((i) => i.id));
  const node = new Map(story.puzzle.map((n) => [n.id, n]));

  if (story.rooms.length < 3 || story.rooms.length > 5) errors.push(`there are ${story.rooms.length} rooms; there must be 3 to 5`);
  if (!room.has(story.start)) errors.push(`the start room "${story.start}" does not exist`);
  for (const p of story.passages) {
    if (!room.has(p.a) || !room.has(p.b)) errors.push(`passage ${p.id} joins a room that does not exist`);
    if (p.lock && !node.has(p.lock)) errors.push(`passage ${p.id} is locked by "${p.lock}", which is not a puzzle node`);
  }
  for (const r of story.rooms) {
    const props = story.props.filter((p) => p.room === r.id).length;
    const chars = story.characters.filter((c) => c.room === r.id).length;
    if (props < 2 || props > 4) errors.push(`room ${r.id} has ${props} props; it needs 2 to 4`);
    if (chars > 2) errors.push(`room ${r.id} has ${chars} characters; at most 2`);
    for (const side of ["north", "south", "east", "west"] as Side[]) {
      const doors = story.passages.filter((p) => (p.a === r.id || p.b === r.id) && doorSide(p, r.id) === side).length;
      if (doors > 2) errors.push(`room ${r.id} has ${doors} doors on its ${side} wall`);
    }
  }
  for (const p of story.props) if (!room.has(p.room)) errors.push(`prop ${p.id} is in a room that does not exist`);
  for (const c of story.characters) if (!room.has(c.room)) errors.push(`character ${c.id} is in a room that does not exist`);

  const givers = new Map<string, string[]>();
  for (const n of story.puzzle) {
    const a = n.action;
    if (!room.has(n.room)) errors.push(`node ${n.id} happens in a room that does not exist`);
    if ((a.type === "search" || a.type === "use" || a.type === "code") && !prop.has(a.prop)) errors.push(`node ${n.id} needs prop "${a.prop}", which does not exist`);
    if ((a.type === "ask" || a.type === "show") && !char.has(a.character)) errors.push(`node ${n.id} needs character "${a.character}", who does not exist`);
    if ((a.type === "use" || a.type === "show") && !item.has(a.item)) errors.push(`node ${n.id} needs item "${a.item}", which does not exist`);
    if (a.type === "code" && !a.code.replace(/[^a-z0-9]/gi, "")) errors.push(`node ${n.id} has an empty code`);
    if (a.type === "ask" && !a.topic.trim()) errors.push(`node ${n.id} has no topic to ask about`);
    for (const r of n.requires) if (!node.has(r)) errors.push(`node ${n.id} requires "${r}", which is not a node`);
    for (const g of n.gives) {
      if (!item.has(g)) errors.push(`node ${n.id} gives "${g}", which is not an item`);
      givers.set(g, [...(givers.get(g) ?? []), n.id]);
    }
    if (!n.reveals.trim()) errors.push(`node ${n.id} reveals nothing`);
  }
  for (const n of story.puzzle) {
    const need = needsItem(n);
    if (need && !givers.has(need)) errors.push(`node ${n.id} needs "${need}", but no node gives it`);
    if (n.action.type === "code" && !codeShown(story, n)) errors.push(`the code "${n.action.code}" for node ${n.id} is never shown to the player before it is needed: put it in the reveals of a node that ${n.id} requires`);
  }

  const win = story.win;
  if (win.type === "node") {
    if (!node.has(win.node)) errors.push(`the winning node "${win.node}" does not exist`);
  } else {
    if (!char.has(win.culprit)) errors.push(`the culprit "${win.culprit}" is not a character`);
    else if (!char.get(win.culprit)!.suspect) errors.push(`the culprit "${win.culprit}" is not a suspect`);
    if (story.characters.filter((c) => c.suspect).length < 2) errors.push("a murder mystery needs at least two suspects");
    if (win.requires.length === 0) errors.push("the accusation must require some evidence nodes");
    for (const r of win.requires) if (!node.has(r)) errors.push(`the accusation requires "${r}", which is not a node`);
    for (const e of win.evidence) if (!item.has(e)) errors.push(`the evidence "${e}" is not an item`);
  }

  // Cycles, reported plainly (the simulation below would also catch them).
  const state = new Map<string, 1 | 2>();
  const visit = (id: string, path: string[]): void => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) {
      errors.push(`the puzzle goes round in a circle: ${[...path.slice(path.indexOf(id)), id].join(" -> ")}`);
      return;
    }
    state.set(id, 1);
    for (const r of node.get(id)?.requires ?? []) visit(r, [...path, id]);
    state.set(id, 2);
  };
  for (const n of story.puzzle) visit(n.id, []);

  // At least one thing in one room must depend on something done in another.
  const crossRoom = story.puzzle.some((n) => n.requires.some((r) => node.get(r) && node.get(r)!.room !== n.room) || (needsItem(n) && (givers.get(needsItem(n)!) ?? []).some((g) => node.get(g)?.room !== n.room)));
  if (!crossRoom) errors.push("no puzzle step depends on another room; at least one must");

  if (errors.length) return errors;

  const { done, bag, rooms } = simulate(story);
  for (const r of story.rooms) if (!rooms.has(r.id)) errors.push(`room ${r.id} can never be reached`);
  for (const n of story.puzzle) if (!done.has(n.id)) errors.push(`node ${n.id} can never be done`);
  if (win.type === "node" && !done.has(win.node)) errors.push("the story can never be won");
  if (win.type === "accuse") {
    if (!win.requires.every((r) => done.has(r))) errors.push("the accusation can never be unlocked");
    for (const e of win.evidence) if (!bag.has(e)) errors.push(`the evidence "${e}" can never be found`);
  }
  return errors;
}

// Plays a story: does everything that can be done, in any order, until nothing more can.
export function simulate(story: Story): { done: Set<string>; bag: Set<string>; rooms: Set<string> } {
  const done = new Set<string>();
  const bag = new Set<string>();
  for (let progress = true; progress; ) {
    progress = false;
    const rooms = reachable(story, story.start, done);
    for (const n of story.puzzle) {
      if (done.has(n.id) || !rooms.has(n.room) || !n.requires.every((r) => done.has(r))) continue;
      const need = needsItem(n);
      if (need && !bag.has(need)) continue;
      done.add(n.id);
      n.gives.forEach((g) => bag.add(g));
      progress = true;
    }
  }
  return { done, bag, rooms: reachable(story, story.start, done) };
}

// ---------- healing ----------
// Small, safe fixes for the mistakes a model makes most, applied before asking it again:
// dangling references, an action aimed at a passage instead of a prop, a use or show with no
// item, a code with no code, a circle in the requirements, and locks that shut a room for
// good. A healed story still has to pass validate() to be used.

export function heal(story: Story): { story: Story; changes: string[] } {
  const s: Story = structuredClone(story);
  const changes: string[] = [];
  const nodeIds = new Set(s.puzzle.map((n) => n.id));
  const itemIds = new Set(s.items.map((i) => i.id));
  const props = new Map(s.props.map((p) => [p.id, p]));
  const chars = new Map(s.characters.map((c) => [c.id, c]));

  for (const n of s.puzzle) {
    const req = n.requires.filter((r) => r !== n.id && nodeIds.has(r));
    if (req.length !== n.requires.length) changes.push(`dropped unknown requirements of ${n.id}`);
    n.requires = [...new Set(req)];
    n.gives = n.gives.filter((g) => itemIds.has(g));
  }
  for (const p of s.passages) {
    if (p.lock && !nodeIds.has(p.lock)) {
      changes.push(`unlocked ${p.id}: its lock "${p.lock}" is not a node`);
      p.lock = null;
    }
  }

  // An action aimed at a passage: use a prop in the room on the start side of it.
  const startRooms = reachable(s, s.start, new Set(s.puzzle.map((n) => n.id)));
  for (const n of s.puzzle) {
    const a = n.action;
    if (!("prop" in a) || props.has(a.prop)) continue;
    const passage = s.passages.find((p) => p.id === a.prop);
    const rooms = passage ? [passage.a, passage.b] : [n.room];
    const room = rooms.find((r) => startRooms.has(r)) ?? rooms[0];
    const prop = s.props.find((p) => p.room === room);
    if (prop) {
      changes.push(`${n.id} now acts on ${prop.id} instead of "${a.prop}"`);
      a.prop = prop.id;
    }
  }

  // Requirements, followed all the way back.
  const before = (id: string, seen = new Set<string>()): Set<string> => {
    for (const r of s.puzzle.find((x) => x.id === id)?.requires ?? []) {
      if (seen.has(r)) continue;
      seen.add(r);
      before(r, seen);
    }
    return seen;
  };
  const giverOf = (item: string) => s.puzzle.find((x) => x.gives.includes(item));

  for (const n of s.puzzle) {
    const a = n.action;
    if (a.type === "use" || a.type === "show") {
      if (!itemIds.has(a.item) || !giverOf(a.item)) {
        // The item it must mean: one given by something it already depends on.
        const earlier = [...before(n.id)].flatMap((r) => s.puzzle.find((x) => x.id === r)?.gives ?? []);
        const pick = earlier.find((i) => !s.puzzle.some((x) => x !== n && needsItem(x) === i)) ?? earlier[0];
        if (pick) {
          changes.push(`${n.id} now uses ${pick}`);
          a.item = pick;
        } else if (a.type === "use") {
          changes.push(`${n.id} became a search: it had no item`);
          n.action = { type: "search", prop: a.prop };
        } else {
          changes.push(`${n.id} became a question: it had no item`);
          n.action = { type: "ask", character: a.character, topic: n.objective, ask_example: `What can you tell me about ${n.objective.toLowerCase()}?` };
        }
      }
    }
    const b = n.action;
    if (b.type === "code" && !b.code.replace(/[^a-z0-9]/gi, "")) {
      changes.push(`${n.id} became a search: it had no code`);
      n.action = { type: "search", prop: b.prop };
    }
    if (b.type === "ask" && !b.topic.trim()) b.topic = n.objective;
    // A code nobody is shown: write it into what the step before it reveals.
    if (n.action.type === "code" && !codeShown(s, n)) {
      const last = n.requires.map((r) => s.puzzle.find((x) => x.id === r)!).filter(Boolean).at(-1);
      if (last) {
        changes.push(`the code for ${n.id} is now shown in ${last.id}`);
        last.reveals = `${last.reveals.trim()} Scrawled beside it: ${n.action.code}.`;
      } else {
        changes.push(`${n.id} became a search: its code was never shown`);
        n.action = { type: "search", prop: n.action.prop };
      }
    }
    // A node happens where its prop or character is.
    const c = n.action;
    const at = "prop" in c ? props.get(c.prop)?.room : "character" in c ? chars.get(c.character)?.room : undefined;
    if (at) n.room = at;
  }

  // Break circles: drop any requirement that leads back to the node itself.
  for (const n of s.puzzle) {
    const keep = n.requires.filter((r) => !before(r).has(n.id) && r !== n.id);
    if (keep.length !== n.requires.length) {
      changes.push(`broke a circle at ${n.id}`);
      n.requires = keep;
    }
  }

  // Locks that keep a room shut for good are taken off, one at a time, until all is reachable.
  for (let i = 0; i < s.passages.length; i++) {
    const { done, rooms } = simulate(s);
    const stuck = s.passages.find((p) => p.lock && !done.has(p.lock) && (rooms.has(p.a) !== rooms.has(p.b)));
    if (!stuck) break;
    changes.push(`unlocked ${stuck.id}: its lock could never be opened`);
    stuck.lock = null;
  }

  if (s.win.type === "node" && !nodeIds.has(s.win.node) && s.puzzle.length) {
    changes.push("the last node is now the finish");
    s.win.node = s.puzzle.at(-1)!.id;
  }
  if (s.win.type === "accuse") {
    s.win.requires = s.win.requires.filter((r) => nodeIds.has(r));
    s.win.evidence = s.win.evidence.filter((e) => itemIds.has(e));
  }
  return { story: s, changes };
}
