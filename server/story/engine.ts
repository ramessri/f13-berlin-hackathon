// Story-mode rules, in plain code.
//   Where the player is and which passages are open.
//   Which puzzle nodes can be done now: all their requirements done, and the item in the bag
//     for use/show. A node is done only by the matching action in the right room.
//   What the player is told to do next (objectives across rooms) and what the sidekick says.
//   The win: the final node, or the right accusation once the evidence is in.
// Gemini never decides any of this; it only classifies what was said and plays the characters.
import type { ActResult, JournalEntry, Objective, PinnedNote, PublicDoor, PuzzleNode, Story, StoryView } from "../../shared/story.ts";
import { ARCHETYPES } from "../../shared/story.ts";
import type { ArtQueue } from "./art.ts";
import { doorSide, needsItem, otherEnd, passageOpen, reachable } from "./graph.ts";

export interface StoryState {
  storyId: string;
  room: string;
  visited: string[];
  done: string[]; // puzzle nodes
  inventory: string[];
  used: string[]; // items used up on something
  transcript: Record<string, { q: string; a: string }[]>;
  won: boolean;
  lost: boolean;
  strikes: number; // wrong accusations
  journal: JournalEntry[]; // the case notebook, oldest first
  blocked: string[]; // locked passages the player has tried
  ending: string | null; // what the culprit or sidekick said at the end
}

export const MAX_STRIKES = 2;

// "brass key" -> "the brass key"; "a red lead" stays as it is.
export const the = (name: string) => (/^(the|a|an|his|her|their|my|your|some)\s/i.test(name) ? name : `the ${name}`);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export type InteractResult = Omit<ActResult, "view">;

export class StoryEngine {
  state: StoryState;
  readonly story: Story;

  constructor(story: Story, state?: StoryState) {
    this.story = story;
    this.state = state ?? {
      storyId: story.id, room: story.start, visited: [story.start], done: [], inventory: [], used: [], transcript: {},
      won: false, lost: false, strikes: 0, ending: null, journal: [], blocked: [],
    };
  }

  // ---------- lookups ----------

  room(id = this.state.room) {
    return this.story.rooms.find((r) => r.id === id)!;
  }
  character(id: string) {
    return this.story.characters.find((c) => c.id === id);
  }
  prop(id: string) {
    return this.story.props.find((p) => p.id === id);
  }
  item(id: string) {
    return this.story.items.find((i) => i.id === id);
  }
  node(id: string) {
    return this.story.puzzle.find((n) => n.id === id);
  }
  holds(id: string) {
    return this.state.inventory.includes(id);
  }
  inRoom(who: string) {
    return this.character(who)?.room === this.state.room;
  }
  isDone(id: string) {
    return this.state.done.includes(id);
  }
  get over() {
    return this.state.won || this.state.lost;
  }

  // ---------- the world ----------

  doors(room = this.state.room): PublicDoor[] {
    const mine = this.story.passages.filter((p) => p.a === room || p.b === room);
    return mine.map((p) => {
      const side = doorSide(p, room);
      const same = mine.filter((q) => doorSide(q, room) === side);
      const to = otherEnd(p, room);
      const open = passageOpen(p, this.state.done);
      return { passage: p.id, to, toName: this.room(to).name, side, slot: same.indexOf(p), count: same.length, name: p.name, open, lockedText: open ? null : p.locked_text };
    });
  }

  reachableRooms(): Set<string> {
    return reachable(this.story, this.state.room, this.state.done);
  }

  // Walk through a passage of the room you are in.
  move(passage: string): { ok: boolean; text: string } {
    const p = this.story.passages.find((x) => x.id === passage);
    if (!p || (p.a !== this.state.room && p.b !== this.state.room)) return { ok: false, text: "There's no way through there." };
    if (!passageOpen(p, this.state.done)) {
      if (!this.blocked().includes(p.id)) this.blocked().push(p.id);
      return { ok: false, text: p.locked_text };
    }
    this.enter(otherEnd(p, this.state.room));
    return { ok: true, text: "" };
  }

  // Go straight to a room you have already been to, if the way there is open (from the map).
  travel(room: string): { ok: boolean; text: string } {
    if (!this.state.visited.includes(room)) return { ok: false, text: "We haven't been there yet." };
    if (!this.reachableRooms().has(room)) return { ok: false, text: "The way there is shut." };
    this.enter(room);
    return { ok: true, text: "" };
  }

  private enter(room: string) {
    this.state.room = room;
    if (!this.state.visited.includes(room)) this.state.visited.push(room);
  }

  // ---------- the puzzle ----------

  // Nodes whose requirements are met (wherever they are), not yet done.
  available(): PuzzleNode[] {
    return this.story.puzzle.filter((n) => {
      if (this.isDone(n.id) || !n.requires.every((r) => this.isDone(r))) return false;
      const need = needsItem(n);
      return !need || this.holds(need);
    });
  }

  // Available nodes in rooms the player can actually get to now.
  reachableNodes(): PuzzleNode[] {
    const rooms = this.reachableRooms();
    return this.available().filter((n) => rooms.has(n.room));
  }

  private complete(n: PuzzleNode): string[] {
    const codesBefore = this.visibleCodes().map((c) => c.id);
    this.state.done.push(n.id);
    const found = n.gives.filter((g) => !this.holds(g));
    this.state.inventory.push(...found);
    const a = n.action;
    const who = a.type === "ask" || a.type === "show" ? this.character(a.character)?.name : undefined;
    const where = "prop" in a ? cap(the(this.prop(a.prop)?.name ?? "")) : undefined;
    this.note("clue", who ? n.reveals : `${where}: ${n.reveals}`, who, n.room);
    for (const g of found) {
      const it = this.item(g)!;
      this.note("found", it.kind === "testimony" ? `Noted ${it.name}: ${it.description}` : `Found ${it.name}: ${it.description}`, undefined, n.room);
    }
    for (const p of this.story.passages.filter((x) => x.lock === n.id)) {
      this.note("unlock", `${cap(the(p.name))} is open: ${this.room(p.a).name} to ${this.room(p.b).name}.`, undefined, n.room);
    }
    for (const c of this.visibleCodes()) {
      if (!codesBefore.includes(c.id)) this.note("code", `Code ${c.code}, for ${c.where}.`, undefined, n.room);
    }
    if (n.action.type === "use" && !this.state.used.includes(n.action.item)) this.state.used.push(n.action.item);
    if (this.story.win.type === "node" && this.story.win.node === n.id) {
      this.state.won = true;
      this.state.ending = n.reveals;
    }
    return found;
  }

  // Lines after a node is done: its own line, then news of anything it opened.
  private after(n: PuzzleNode): string[] {
    const lines = [n.done_line];
    const opened = this.story.passages.filter((p) => p.lock === n.id);
    for (const p of opened) {
      const here = p.a === this.state.room || p.b === this.state.room;
      lines.push(here ? `${cap(the(p.name))} is open now.` : `That opened ${the(p.name)} between ${this.room(p.a).name} and ${this.room(p.b).name}.`);
    }
    const w = this.story.win;
    if (w.type === "accuse" && w.requires.includes(n.id) && this.canAccuse()) {
      lines.push("I think we have enough. When you're ready, make the accusation.");
    }
    return lines;
  }

  // ---------- talking ----------

  // The ask and show nodes a conversation with this character could open right now.
  openings(who: string): PuzzleNode[] {
    if (!this.inRoom(who)) return [];
    return this.available().filter((n) => (n.action.type === "ask" || n.action.type === "show") && n.action.character === who);
  }

  // Which of them this exchange opens, given the topics it addressed and the items shown.
  opens(who: string, gate: { topics: string[]; shown: string[] }): PuzzleNode[] {
    return this.openings(who).filter((n) => {
      const a = n.action;
      if (a.type === "ask") return gate.topics.includes(n.id);
      return a.type === "show" && gate.shown.includes(a.item);
    });
  }

  // One exchange has finished. Returns what was found and what the sidekick says.
  talked(who: string, q: string, a: string, opened: PuzzleNode[]): { found: string[]; lines: string[] } {
    (this.state.transcript[who] ??= []).push({ q, a });
    const short = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);
    this.note("talk", `You: ${short(q, 90)} | ${short(a, 180)}`, this.character(who)?.name, this.state.room);
    const found: string[] = [];
    const lines: string[] = [];
    for (const n of opened) {
      if (this.isDone(n.id)) continue;
      found.push(...this.complete(n));
      lines.push(...this.after(n));
    }
    return { found, lines };
  }

  // What a character has already admitted.
  told(who: string): string[] {
    return this.story.puzzle.filter((n) => this.isDone(n.id) && (n.action.type === "ask" || n.action.type === "show") && n.action.character === who).map((n) => n.reveals);
  }

  // ---------- props ----------

  // E on a prop: search it, or be asked for a code, or be told what it needs.
  interact(prop: string): InteractResult {
    const p = this.prop(prop);
    const none: InteractResult = { ok: false, found: [], reveals: null, lines: [] };
    if (!p || p.room !== this.state.room) return { ...none, lines: ["There's nothing like that here."] };
    const here = this.available().filter((n) => "prop" in n.action && n.action.prop === prop);
    const search = here.find((n) => n.action.type === "search");
    if (search) {
      const found = this.complete(search);
      return { ok: true, found, reveals: search.reveals, lines: this.after(search) };
    }
    const code = here.find((n) => n.action.type === "code");
    if (code && code.action.type === "code") return { ...none, ok: true, needsCode: { prop, prompt: code.action.prompt } };
    const use = here.find((n) => n.action.type === "use");
    if (use && use.action.type === "use") return { ...none, lines: [`Something from the bag would work here. Try ${this.item(use.action.item)!.name}.`] };
    // Something will happen here, but not yet.
    const later = this.story.puzzle.find((n) => !this.isDone(n.id) && "prop" in n.action && n.action.prop === prop);
    if (later) {
      if (later.action.type === "use") return { ...none, lines: [`${cap(the(p.name))} needs something we don't have yet.`] };
      if (later.action.type === "code") return { ...none, lines: [`${cap(the(p.name))} wants a code. We'll need to find it first.`] };
      return { ...none, lines: [`Nothing to go on yet at ${the(p.name)}. Let's come back later.`] };
    }
    const spent = this.story.puzzle.some((n) => this.isDone(n.id) && "prop" in n.action && n.action.prop === prop);
    return { ...none, lines: [spent ? `We've already been through ${the(p.name)}.` : `Just ${the(p.name)}. Nothing useful.`] };
  }

  // An item from the bag on a prop.
  use(item: string, prop: string): InteractResult {
    const none: InteractResult = { ok: false, found: [], reveals: null, lines: [] };
    const p = this.prop(prop);
    if (!p || p.room !== this.state.room) return { ...none, lines: ["That isn't here."] };
    if (!this.holds(item)) return { ...none, lines: ["We don't have that."] };
    const n = this.available().find((x) => x.action.type === "use" && x.action.item === item && x.action.prop === prop);
    if (!n) return { ...none, lines: [`${cap(the(this.item(item)!.name))} doesn't do anything with ${the(p.name)}.`] };
    const found = this.complete(n);
    return { ok: true, found, reveals: n.reveals, lines: this.after(n) };
  }

  // A code typed or spoken at a prop. Spaces, case and punctuation do not matter.
  enterCode(prop: string, code: string): InteractResult {
    const none: InteractResult = { ok: false, found: [], reveals: null, lines: [] };
    const n = this.available().find((x) => x.action.type === "code" && x.action.prop === prop && this.prop(prop)?.room === this.state.room);
    if (!n || n.action.type !== "code") return { ...none, lines: ["Nothing here takes a code right now."] };
    if (norm(code) !== norm(n.action.code)) return { ...none, lines: ["Wrong code. Think about where we saw it."] };
    const found = this.complete(n);
    return { ok: true, found, reveals: n.reveals, lines: this.after(n) };
  }

  // ---------- accusing ----------

  canAccuse(): boolean {
    const w = this.story.win;
    return w.type === "accuse" && !this.over && w.requires.every((r) => this.isDone(r));
  }

  accuse(who: string, evidence: string[]): { ok: boolean; correct: boolean; text: string } {
    const w = this.story.win;
    if (w.type !== "accuse") return { ok: false, correct: false, text: "There's no one to accuse here." };
    if (this.over) return { ok: false, correct: false, text: "It's over." };
    if (!this.canAccuse()) return { ok: false, correct: false, text: "We don't have enough yet. Keep digging." };
    const suspect = this.character(who);
    if (!suspect?.suspect) return { ok: false, correct: false, text: "That person isn't a suspect." };
    if (who === w.culprit) {
      this.state.won = true;
      const proved = evidence.some((e) => w.evidence.includes(e));
      this.state.ending = proved ? w.confession : `${w.confession} You were right, even without the proof in your hand.`;
      return { ok: true, correct: true, text: this.state.ending };
    }
    this.state.strikes++;
    if (this.state.strikes >= MAX_STRIKES) {
      this.state.lost = true;
      this.state.ending = `${suspect.name} walks free with a lawyer, and the real culprit is long gone by morning. The case goes cold.`;
      return { ok: true, correct: false, text: this.state.ending };
    }
    return { ok: true, correct: false, text: w.wrong_line };
  }

  // ---------- guidance ----------

  private objective(n: PuzzleNode): Objective {
    const a = n.action;
    const room = this.room(n.room);
    const base = { id: n.id, kind: a.type, goal: n.objective, room: n.room, roomName: room.name, here: n.room === this.state.room };
    switch (a.type) {
      case "search": return { ...base, prop: a.prop, text: `Search ${the(this.prop(a.prop)!.name)}` };
      case "ask": {
        const c = this.character(a.character)!;
        return { ...base, who: c.id, text: `Ask ${c.name} about ${a.topic}`, suggestion: a.ask_example };
      }
      case "show": {
        const c = this.character(a.character)!;
        const it = this.item(a.item)!;
        return { ...base, who: c.id, item: it.id, text: `Show ${it.name} to ${c.name}`, suggestion: `Take a look at this: ${it.name}. What can you tell me?` };
      }
      case "use": return { ...base, prop: a.prop, item: a.item, text: `Use ${this.item(a.item)!.name} on ${the(this.prop(a.prop)!.name)}` };
      case "code": return { ...base, prop: a.prop, text: `Enter the code at ${the(this.prop(a.prop)!.name)}`, prompt: a.prompt };
    }
  }

  // What to do next: things here first, then things elsewhere, then the accusation.
  objectives(): Objective[] {
    if (this.over) return [];
    const list = this.reachableNodes().map((n) => this.objective(n));
    list.sort((a, b) => Number(b.here) - Number(a.here));
    if (this.canAccuse()) {
      list.unshift({ id: "accuse", kind: "accuse", goal: "Name the culprit", text: "Make your accusation", room: this.state.room, roomName: this.room().name, here: true });
    }
    return list;
  }

  hint(): string {
    const line = this.hintLine();
    if (!this.over) this.note("hint", line, undefined, this.state.room);
    return line;
  }

  private hintLine(): string {
    const next = this.objectives()[0];
    if (!next) return this.over ? "We're done here." : "Let's look around; something here must give.";
    if (next.kind === "accuse") return "We've got enough to name someone. Open the accusation when you're sure.";
    const where = next.here ? "" : `Head back to ${next.roomName}. `;
    const how = next.kind === "code" && next.prompt ? ` ${next.prompt}` : next.suggestion ? ` Try: ${next.suggestion}` : "";
    return `${where}${next.text}.${how}`;
  }

  // ---------- the notebook ----------

  private blocked(): string[] {
    return (this.state.blocked ??= []);
  }

  private note(kind: JournalEntry["kind"], text: string, who: string | undefined, room: string) {
    const journal = (this.state.journal ??= []);
    journal.push({ n: journal.length + 1, kind, text, ...(who ? { who } : {}), room, roomName: this.room(room).name });
  }

  // Codes the player has been shown so far, in what a done step revealed or an item they hold,
  // and where each one goes.
  visibleCodes(): { id: string; code: string; where: string; used: boolean }[] {
    const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, "");
    const seen = [
      ...this.story.puzzle.filter((n) => this.isDone(n.id)).map((n) => n.reveals),
      ...this.state.inventory.map((id) => this.item(id)?.description ?? ""),
    ].map(norm).join("|");
    return this.story.puzzle.flatMap((n) => {
      const a = n.action;
      if (a.type !== "code" || !norm(a.code) || !seen.includes(norm(a.code))) return [];
      return [{ id: n.id, code: a.code, where: `${the(this.prop(a.prop)!.name)} in ${this.room(n.room).name}`, used: this.isDone(n.id) }];
    });
  }

  pinned(): PinnedNote[] {
    const codes: PinnedNote[] = this.visibleCodes().map((c) => ({ kind: "code", text: c.code, detail: c.used ? `Used at ${c.where}` : `For ${c.where}` }));
    const locked: PinnedNote[] = this.story.passages
      .filter((p) => this.blocked().includes(p.id) && !passageOpen(p, this.state.done))
      .map((p) => ({ kind: "locked", text: `${cap(the(p.name))} (${this.room(p.a).name} / ${this.room(p.b).name})`, detail: p.locked_text }));
    return [...codes.filter((c) => !c.detail.startsWith("Used")), ...locked, ...codes.filter((c) => c.detail.startsWith("Used"))];
  }

  // ---------- the browser's view ----------

  view(art: ArtQueue | null, phase: StoryView["phase"]): StoryView {
    const st = this.story;
    const s = this.state;
    const revealed: Record<string, string[]> = {};
    for (const c of st.characters) {
      const t = this.told(c.id);
      if (t.length) revealed[c.id] = t;
    }
    const w = st.win;
    return {
      phase,
      story: {
        id: st.id,
        title: st.title,
        premise: st.premise,
        goal: st.goal,
        archetype: st.archetype,
        archetypeLabel: ARCHETYPES.find((a) => a.id === st.archetype)?.label ?? st.archetype,
        player: st.player.title,
        sidekick: st.sidekick.name,
        intro: st.intro,
        background: st.background ?? [],
        theme: st.theme,
        start: st.start,
        rooms: st.rooms.map((r) => ({
          id: r.id, name: r.name, blurb: r.blurb, intro: r.intro, outdoor: r.outdoor, ambience: r.ambience, light: r.light, layout: r.layout, pos: r.pos,
          props: st.props.filter((p) => p.room === r.id).map((p) => ({ id: p.id, name: p.name, size: p.size })),
          characters: st.characters.filter((c) => c.room === r.id).map((c) => ({ id: c.id, name: c.name, role: c.role, suspect: !!c.suspect })),
          doors: this.doors(r.id),
          lore: r.lore ?? [],
        })),
        suspects: w.type === "accuse" ? st.characters.filter((c) => c.suspect).map((c) => ({ id: c.id, name: c.name, role: c.role, room: c.room })) : null,
        canAccuse: this.canAccuse(),
        accusationsLeft: MAX_STRIKES - s.strikes,
        finale: s.won ? st.finale : null,
        endingTitle: s.won ? st.ending_title : s.lost ? "The case goes cold" : null,
        endingText: this.over ? s.ending : null,
      },
      room: s.room,
      visited: s.visited,
      objectives: this.objectives(),
      journal: s.journal ?? [],
      pinned: this.pinned(),
      inventory: s.inventory.map((id) => {
        const it = this.item(id)!;
        return { id, name: it.name, description: it.description, kind: it.kind, used: s.used.includes(id) };
      }),
      revealed,
      transcript: s.transcript,
      art: art
        ? { rooms: Object.fromEntries(st.rooms.map((r) => [r.id, art.roomProgress(r.id)])), common: art.commonProgress(), versions: art.versions(), items: art.items() }
        : { rooms: {}, common: { done: 0, total: 0, ready: false }, versions: {}, items: [] },
    };
  }
}
