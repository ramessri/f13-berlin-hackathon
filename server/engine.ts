// The rules. No model is called here: this code decides which locks open, moves the
// guard, advances the clock, fires scheduled events and scores the accusation.
// If the gatekeeper model and these rules disagree, the rules win.
import { randomBytes } from "node:crypto";
import type {
  Bar, BoardString, GoalView, Line, Marker, NotebookEntry, Phase, PublicClue, PublicState, ReplayStep, Result, SuspectId, Topic,
} from "../shared/types.ts";
import { SUSPECT_IDS } from "../shared/types.ts";
import type { Cond, Fact, Lock, Suspect, Truth } from "./truth.ts";
import { toClock, toMin } from "./truth.ts";

export interface Gate {
  intent: "ask" | "present" | "accuse" | "rapport" | "bluff" | "off_topic" | "hostile" | "unintelligible";
  topic: string;
  presented: string[];
  hits: string[];
  near: string[];
  repeat: boolean;
  triggers: string[];
  search_place: string | null;
  addressed_to: string | null;
}

export interface Exchange {
  q: string;
  a: string;
}

export interface State {
  session: string;
  phase: Phase;
  minute: number;
  guard: Record<SuspectId, number>;
  trust: Record<SuspectId, boolean>;
  revealed: string[];
  tray: string[];
  flags: string[];
  searched: string[];
  flagged: string[];
  met: SuspectId[];
  offTopicUsed: SuspectId[];
  board: { cards: string[]; strings: BoardString[]; newest: string | null };
  timeline: Bar[];
  notebook: NotebookEntry[];
  markers: Record<SuspectId, Marker>;
  eventsFired: string[];
  dry: number;
  hintOffer: boolean;
  hintTier: Record<string, number>;
  history: Record<SuspectId, Exchange[]>;
  transcript: Record<SuspectId, { q: string; a: string; clock: string }[]>;
  folder: { board: number; timeline: number };
  result: Result | null;
}

// What the actor model is allowed to see for one reply.
export interface ActorBrief {
  suspect: Suspect;
  revealed: Fact[];
  opened: Fact[];
  tell: string | null;
  guard: number;
  stance: string;
  history: Exchange[];
}

export interface TurnOutcome {
  kind: "reply" | "sorry" | "lawyered" | "redirect" | "search";
  cost: number;
  intent: Gate["intent"];
  opened: Fact[];
  tell: string | null;
  brief: ActorBrief | null;
  fixedLine: Line | null; // a line that needs no model: "Sorry?", the lawyer line
  noor: string[]; // partner lines to play after the reply
  searchPlace: string | null;
}

const clamp = (n: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, n));

export class Engine {
  truth: Truth;
  state: State;
  startMin: number;
  endMin: number;

  constructor(truth: Truth, state?: State) {
    this.truth = truth;
    this.startMin = toMin(truth.clock.start);
    this.endMin = toMin(truth.clock.end);
    this.state = state ?? this.fresh();
    // Saved states from before conversations were kept in full.
    this.state.transcript ??= Object.fromEntries(truth.suspects.map((s) => [s.id, []])) as unknown as State["transcript"];
  }

  fresh(): State {
    const each = <T>(value: (s: Suspect) => T) =>
      Object.fromEntries(this.truth.suspects.map((s) => [s.id, value(s)])) as Record<SuspectId, T>;
    return {
      session: randomBytes(4).toString("hex"),
      phase: "briefing",
      minute: this.startMin,
      guard: each((s) => s.guard_start),
      trust: each(() => false),
      revealed: [],
      tray: [],
      flags: [],
      searched: [],
      flagged: [],
      met: [],
      offTopicUsed: [],
      board: { cards: [], strings: [], newest: null },
      // Everyone saw Ingrid on stage in the dark. That is public from the start.
      timeline: this.truth.suspects.flatMap((s) => s.cover_timeline.filter((b) => b.status === "verified")),
      notebook: [],
      markers: each(() => null),
      eventsFired: [],
      dry: 0,
      hintOffer: false,
      hintTier: {},
      history: each(() => []),
      transcript: each(() => []),
      folder: { board: 1, timeline: 1 },
      result: null,
    };
  }

  // ---------- lookups ----------

  suspect(id: string): Suspect | undefined {
    return this.truth.suspects.find((s) => s.id === id);
  }
  clue(id: string) {
    return this.truth.clues.find((c) => c.id === id);
  }
  fact(id: string): Fact | undefined {
    for (const s of this.truth.suspects) {
      const f = s.facts.find((x) => x.id === id);
      if (f) return f;
    }
    return undefined;
  }
  has(flag: string) {
    return this.state.flags.includes(flag);
  }
  holds(clue: string) {
    return this.state.tray.includes(clue);
  }
  get clock() {
    return toClock(this.state.minute);
  }
  get minutesLeft() {
    return Math.max(0, this.endMin - this.state.minute);
  }
  get actionsLeft() {
    return Math.ceil(this.minutesLeft / this.truth.clock.minutes_per_action_dot);
  }
  get proofsHeld() {
    return this.state.tray.filter((id) => this.clue(id)?.proof).length;
  }
  lawyered(id: SuspectId) {
    return this.state.guard[id] >= 100;
  }

  cond(c: Cond | null, parts: Record<string, boolean> = {}): boolean {
    if (!c) return true;
    if ("any" in c) return c.any.some((x) => this.cond(x, parts));
    if ("clue" in c) return this.holds(c.clue);
    if ("flag" in c) return this.has(c.flag);
    if ("part" in c) return !!parts[c.part];
    return false;
  }

  visiblePlaces(): string[] {
    return this.truth.places
      .filter((p) => this.cond(p.visible_after))
      .filter((p) => !p.finds.every((c) => this.holds(c)))
      .filter((p) => !(p.id === "bar3" && (this.has("ice_gone") || this.has("stone_moved_seen"))))
      .map((p) => p.id);
  }

  // ---------- small mutations ----------

  private note(who: string, kind: NotebookEntry["kind"], text: string) {
    this.state.notebook.push({ who, kind, text, clock: this.clock });
  }
  private flag(name: string) {
    if (!this.has(name)) this.state.flags.push(name);
  }
  private setGuard(id: SuspectId, value: number) {
    this.state.guard[id] = clamp(Math.round(value));
    if (this.state.guard[id] >= 100) this.state.markers[id] = "lawyer";
  }
  private addBars(bars: Bar[]) {
    let changed = false;
    for (const b of bars) {
      const same = this.state.timeline.some(
        (x) => x.who === b.who && x.start === b.start && x.end === b.end && x.status === b.status,
      );
      if (!same) {
        this.state.timeline.push({ ...b });
        changed = true;
      }
    }
    if (changed) this.state.folder.timeline++;
  }
  private addStrings(strings: BoardString[]) {
    for (const s of strings) {
      const same = this.state.board.strings.some((x) => x.from === s.from && x.to === s.to);
      if (!same) this.state.board.strings.push({ ...s });
    }
    this.state.folder.board++;
  }

  addClue(id: string, where?: string): boolean {
    const clue = this.clue(id);
    if (!clue || this.holds(id)) return false;
    this.state.tray.push(id);
    this.state.board.cards.push(id);
    this.state.board.newest = id;
    this.addStrings(clue.strings.map((s) => ({ from: id, to: s.to, colour: s.colour })));
    this.note("you", "found", `${clue.name}: ${clue.shows}`);
    if (where && !this.state.flagged.includes(where)) this.state.flagged.push(where);
    if (id === "c12_ice_bucket") this.flag("stone_recovered");
    return true;
  }

  private reveal(fact: Fact, by: SuspectId) {
    if (this.state.revealed.includes(fact.id)) return;
    this.state.revealed.push(fact.id);
    const a = fact.adds;
    if (a.clue) this.addClue(a.clue);
    for (const f of a.flags ?? []) this.flag(f);
    if (a.board) this.addStrings(a.board);
    if (a.timeline) this.addBars(a.timeline);
    if (a.note) this.note(by, fact.kind === "claim" ? "claim" : "note", a.note);
  }

  // ---------- one question ----------

  // The subjects the gatekeeper is asked to match for this suspect: one per locked fact,
  // plus any alternative topic that has a subject of its own.
  subjects(id: SuspectId): { id: string; about: string }[] {
    const s = this.suspect(id)!;
    const out: { id: string; about: string }[] = [];
    for (const f of s.facts) {
      if (this.state.revealed.includes(f.id)) continue;
      out.push({ id: f.id, about: f.about });
      for (const group of f.alt_locks ?? []) {
        for (const lock of group) {
          if (lock.type === "topic" && lock.about && lock.key) out.push({ id: lock.key, about: lock.about });
        }
      }
    }
    return out;
  }

  private lockOpen(lock: Lock, s: SuspectId, hits: Set<string>, presented: Set<string>): boolean {
    switch (lock.type) {
      case "topic":
        return hits.has(lock.key!);
      case "evidence":
        return lock.needs.every((c) => presented.has(c));
      case "holds":
        return lock.needs.every((c) => this.holds(c));
      case "trust":
        return this.state.trust[s];
      case "flag":
        return this.has(lock.flag);
    }
  }

  resolveTurn(id: SuspectId, question: string, gate: Gate): TurnOutcome {
    const st = this.state;
    const s = this.suspect(id)!;
    const costs = this.truth.clock.costs;
    const base: TurnOutcome = {
      kind: "reply", cost: 0, intent: gate.intent, opened: [], tell: null, brief: null, fixedLine: null, noor: [], searchPlace: null,
    };

    if (this.lawyered(id)) {
      return { ...base, kind: "lawyered", fixedLine: { who: id, text: "I would like my lawyer present. I have nothing more to say tonight.", emotion: "cold" } };
    }
    if (gate.intent === "unintelligible" || !question.trim()) {
      return { ...base, kind: "sorry", fixedLine: { who: id, text: "Sorry?", emotion: "calm" } };
    }
    if (gate.search_place && this.truth.places.some((p) => p.id === gate.search_place)) {
      return { ...base, kind: "search", searchPlace: gate.search_place };
    }
    if (gate.addressed_to && gate.addressed_to !== id && this.suspect(gate.addressed_to)) {
      const other = this.suspect(gate.addressed_to)!;
      return { ...base, kind: "redirect", noor: [`That's ${s.name} you're talking to, boss. Walk over to ${other.name.split(" ")[0]} if you want to ask them.`] };
    }

    // First words with a suspect put their cover story on the timeline as a claim.
    if (!st.met.includes(id)) {
      st.met.push(id);
      this.addBars(s.cover_timeline);
      this.note(id, "said", `Cover story: "${s.cover_story}"`);
    }

    // Evidence is checked against the tray by code, never by the model.
    const cited = [...new Set(gate.presented)].filter((c) => this.clue(c));
    const presented = new Set(cited.filter((c) => this.holds(c)));
    const bluffed = cited.some((c) => !this.holds(c)) || gate.intent === "bluff";
    let intent: Gate["intent"] = gate.intent;
    if (presented.size > 0 && (intent === "ask" || intent === "bluff")) intent = "present";
    if (bluffed && presented.size === 0) intent = "bluff";

    const triggers = new Set(gate.triggers);
    if (intent === "rapport" || (id === "tomas" && triggers.has("promise_discretion"))) {
      st.trust[id] = true;
      if (id === "tomas") this.flag("promised_tomas_discretion");
    }

    // Consequences the player has set off by what they said.
    if (id === "celeste" && triggers.has("bankruptcy_to_celeste") && this.has("bankruptcy_known") && !this.has("celeste_talkative")) {
      this.flag("celeste_talkative");
      this.setGuard("celeste", st.guard.celeste - 20);
    }

    const hits = new Set(gate.hits);
    const near = new Set([...gate.near, ...gate.hits]);
    const highGuard = st.guard[id] >= 80;
    const opened: Fact[] = [];
    let openedByEvidence = false;
    let tell: string | null = null;
    let tellFact: Fact | null = null;

    for (const f of s.facts) {
      if (st.revealed.includes(f.id)) continue;
      const groups = [f.locks, ...(f.alt_locks ?? [])];
      let open = false;
      for (const group of groups) {
        const usesEvidence = group.some((l) => l.type === "evidence");
        // At high guard a suspect volunteers nothing: only evidence still moves them.
        if (highGuard && !usesEvidence) continue;
        if (group.every((l) => this.lockOpen(l, id, hits, presented))) {
          open = true;
          if (usesEvidence) openedByEvidence = true;
          break;
        }
      }
      // A talkative Celeste volunteers what she saw at the preview.
      if (!open && f.id === "f_celeste_dull" && this.has("celeste_talkative") && triggers.has("bankruptcy_to_celeste")) open = true;
      if (open) opened.push(f);
      else if (!tell && (near.has(f.id) || groups.flat().some((l) => l.type === "topic" && near.has(l.key!)))) {
        tell = f.tell;
        tellFact = f;
      }
    }
    for (const f of [...opened]) {
      for (const extra of f.also_opens ?? []) {
        const x = this.fact(extra);
        if (x && !st.revealed.includes(x.id) && !opened.includes(x)) opened.push(x);
      }
    }
    if (opened.length > 0) tell = null;

    // Guard.
    let delta = 0;
    let stance = "";
    if (intent === "bluff") {
      delta += 30;
      stance = "The investigator is bluffing about evidence they do not have. You know it. Call it out coldly and give nothing.";
    } else if (intent === "accuse" && !openedByEvidence) {
      delta += 25;
      stance = "The investigator has just accused you with nothing to back it up. Deny it flatly. Your guard goes up.";
    } else if (intent === "hostile") {
      delta += 15;
      stance = "The investigator is being rude or threatening. Respond coldly and in character. Give nothing new.";
    } else if (openedByEvidence) {
      delta -= 25;
      stance = "The evidence in front of you makes your earlier story impossible. Concede, reluctantly.";
    } else if (opened.length > 0 || hits.size > 0 || near.size > 0) {
      delta -= 5;
    }
    if (intent === "rapport") {
      if (s.responds_to_sympathy) {
        delta -= 10;
        stance ||= "The investigator is being kind and offering discretion. You feel safer. Thank them, briefly.";
      } else {
        stance ||= "The investigator is being friendly. You are unmoved but polite.";
      }
    }
    if (gate.repeat && opened.length === 0 && intent !== "present") {
      delta += 5;
      stance ||= "You have already answered this. Repeat your earlier answer in almost the same words, with a touch of impatience.";
    }
    if (intent === "off_topic") stance ||= "This has nothing to do with the case. Give a short, in-character answer.";
    this.setGuard(id, st.guard[id] + delta);

    if (intent === "accuse" && id === "ingrid" && this.proofsHeld < 2 && !this.has("ingrid_alarmed")) {
      this.flag("ingrid_alarmed");
    }

    // Presenting the door log to Celeste before Dieter has been confronted: she warns him.
    if (id === "celeste" && presented.has("c6_door_log") && !st.revealed.includes("f_dieter_absent") && !this.has("celeste_warned_dieter")) {
      this.flag("celeste_warned_dieter");
      this.setGuard("dieter", Math.max(st.guard.dieter, 80));
      base.noor.push("Heads up, boss. Celeste just sent a message to the security office. Dieter knows about the door log now.");
    }
    if (id === "margaux" && triggers.has("smoking_to_margaux") && this.has("promised_tomas_discretion") && !this.has("tomas_betrayed")) {
      this.flag("tomas_betrayed");
      this.setGuard("tomas", 100);
      base.noor.push("Boss, word has got back to Tomás that you told Margaux about the smoking. He's stopped talking.");
    }

    // Record what was learned. The brief for the actor is taken before the reveal,
    // so "already revealed" and "newly opened" stay separate.
    const revealedBefore = s.facts.filter((f) => st.revealed.includes(f.id));
    for (const f of opened) this.reveal(f, id);
    // Caught in a lie: a fact that breaks this suspect's own story (not one that breaks someone else's).
    const broken = opened.find((f) => f.adds.timeline?.some((b) => b.status === "disproved" && b.who === id));
    if (broken) {
      st.markers[id] = "lie";
      this.note(id, "lie", `Caught out: ${broken.text}`);
    } else if (tell && tellFact) {
      if (!this.lawyered(id)) st.markers[id] = "press";
      this.note(id, "press", `Worth pressing: ${tellFact.about}.`);
    } else if (opened.length > 0 && st.markers[id] !== "lawyer") {
      st.markers[id] = null;
    }

    // The clock.
    let cost = intent === "present" ? costs.present : costs.ask;
    if (intent === "off_topic") {
      if (st.offTopicUsed.includes(id)) cost = costs.ask;
      else {
        st.offTopicUsed.push(id);
        cost = 0;
      }
    }
    const progressed = opened.length > 0;
    if (cost > 0) {
      st.dry = progressed ? 0 : st.dry + 1;
      if (st.dry >= 4) st.hintOffer = true;
    }
    if (progressed) st.hintOffer = false;

    if (this.lawyered(id)) {
      this.note(id, "said", "Asked for a lawyer and stopped answering.");
      stance = "You have had enough. Say that you want your lawyer and that you will answer nothing further tonight.";
    } else if (st.guard[id] >= 80) {
      stance += " Your guard is very high: answer in one short sentence and volunteer nothing.";
    }

    const brief: ActorBrief = {
      suspect: s,
      revealed: revealedBefore,
      opened,
      tell,
      guard: st.guard[id],
      stance: stance.trim(),
      history: st.history[id].slice(-3),
    };
    const noorAfter = this.advance(cost);
    return { ...base, kind: "reply", cost, intent, opened, tell, brief, noor: [...base.noor, ...noorAfter] };
  }

  remember(id: SuspectId, q: string, a: string) {
    const h = this.state.history[id];
    h.push({ q, a });
    if (h.length > 6) h.shift();
    this.state.transcript[id].push({ q, a, clock: this.clock });
    if (a) this.note(id, "said", a);
  }

  // ---------- guided mode ----------

  // Whether a fact could open right now if its subject were raised, and with which evidence.
  private chipPlan(id: SuspectId, f: Fact): { ready: boolean; present: string[]; why: string } {
    const high = this.state.guard[id] >= 80;
    let why = "";
    for (const group of [f.locks, ...(f.alt_locks ?? [])]) {
      const usesEvidence = group.some((l) => l.type === "evidence");
      if (high && !usesEvidence) {
        why ||= "too guarded to volunteer anything";
        continue;
      }
      let missing = "";
      for (const l of group) {
        if ((l.type === "evidence" || l.type === "holds") && !l.needs.every((c) => this.holds(c))) missing = "needs proof";
        else if (l.type === "trust" && !this.state.trust[id]) missing = "frightened: reassure first";
        else if (l.type === "flag" && !this.has(l.flag)) missing = "not yet";
        if (missing) break;
      }
      if (!missing) return { ready: true, present: group.flatMap((l) => (l.type === "evidence" ? l.needs : [])), why: "" };
      why ||= missing;
    }
    return { ready: false, present: [], why };
  }

  // The topics the player can raise with this suspect in one click.
  topics(id: SuspectId): Topic[] {
    const s = this.suspect(id)!;
    const out: Topic[] = [];
    if (this.lawyered(id)) return out;
    (s.openers ?? []).forEach((o, i) => out.push({ id: `opener:${i}`, label: o.label, question: o.ask, state: "ask" }));
    if (s.rapport && !this.state.trust[id]) out.push({ id: "rapport", label: s.rapport.label, question: s.rapport.ask, state: "ask" });
    for (const f of s.facts) {
      if (!f.label || !f.ask || this.state.revealed.includes(f.id)) continue;
      const plan = this.chipPlan(id, f);
      if (plan.ready) {
        const shows = plan.present.map((c) => this.clue(c)!.name);
        out.push({ id: f.id, label: f.label, question: shows.length ? f.ask_with ?? f.ask : f.ask, state: shows.length ? "present" : "ask", shows });
      } else if (!f.hide_when_locked) {
        out.push({ id: f.id, label: f.label, question: f.ask, state: "locked", note: plan.why });
      }
    }
    return out;
  }

  // A clicked topic needs no gatekeeper: the rules know exactly what it means.
  // Returns null for an opener, which is an ordinary question.
  topicGate(id: SuspectId, topicId: string): { gate: Gate; question: string } | null {
    const s = this.suspect(id)!;
    const blank: Gate = { intent: "ask", topic: "", presented: [], hits: [], near: [], repeat: false, triggers: [], search_place: null, addressed_to: null };
    if (topicId === "rapport" && s.rapport) {
      return { gate: { ...blank, intent: "rapport", triggers: ["promise_discretion"] }, question: s.rapport.ask };
    }
    const f = s.facts.find((x) => x.id === topicId);
    if (!f || !f.ask || this.state.revealed.includes(f.id)) return null;
    const plan = this.chipPlan(id, f);
    if (!plan.ready) return { gate: { ...blank, near: [f.id], topic: f.label ?? "" }, question: f.ask };
    const keys = [f.locks, ...(f.alt_locks ?? [])].flat().flatMap((l) => (l.type === "topic" && l.key ? [l.key] : []));
    return {
      gate: { ...blank, intent: plan.present.length ? "present" : "ask", hits: [...new Set([f.id, ...keys])], presented: plan.present, topic: f.label ?? "" },
      question: plan.present.length ? f.ask_with ?? f.ask : f.ask,
    };
  }

  // The next thing worth doing. Free: it is the gentlest tier of the hint the player has reached.
  lead(): string | null {
    const h = this.nextHint();
    if (!h) return null;
    return h.tiers[Math.max(0, Math.min((this.state.hintTier[h.id] ?? 0) - 1, h.tiers.length - 1))];
  }

  // What the player is looking for: each question, and its answer once earned.
  goals(): GoalView[] {
    let currentFound = false;
    return (this.truth.goals ?? []).map((g) => {
      const done = this.cond(g.done);
      const current = !done && !currentFound;
      if (current) currentFound = true;
      const answer = !done ? null : g.id === "g_where" && !this.holds("c12_ice_bucket") && g.answer_alt ? g.answer_alt : g.answer;
      return { id: g.id, question: g.question, answer, how: current ? g.how : null, done, current };
    });
  }

  // ---------- searching ----------

  search(placeId: string): { cost: number; line: string; found: string[] } {
    const place = this.truth.places.find((p) => p.id === placeId);
    if (!place) return { cost: 0, line: "I don't know where that is, boss.", found: [] };
    if (!this.cond(place.visible_after)) {
      return { cost: 0, line: place.locked_report ?? "Nothing there speaks to me yet, boss.", found: [] };
    }
    if (place.id === "bar3" && !this.holds("c12_ice_bucket")) {
      if (this.has("stone_moved")) {
        if (this.has("stone_moved_seen")) return { cost: 0, line: "Only ice and water, boss. We've been here.", found: [] };
        this.flag("stone_moved_seen");
        this.note("noor", "found", "The ice bucket at station 3 is empty, and the napkin beside it is soaked.");
        const noor = this.advance(this.truth.clock.costs.search);
        return { cost: this.truth.clock.costs.search, line: [place.moved_report!, ...noor].join(" "), found: [] };
      }
      if (this.has("ice_gone")) return { cost: 0, line: place.gone_report!, found: [] };
    }
    const fresh = place.finds.filter((c) => !this.holds(c));
    if (fresh.length === 0) return { cost: 0, line: "Nothing more here, boss. We've been over it.", found: [] };
    for (const c of fresh) this.addClue(c, place.id);
    this.state.searched.push(place.id);
    this.state.dry = 0;
    this.state.hintOffer = false;
    const noor = this.advance(this.truth.clock.costs.search);
    return { cost: this.truth.clock.costs.search, line: [place.report, ...noor].join(" "), found: fresh };
  }

  // ---------- hints ----------

  nextHint(): { id: string; tiers: string[] } | null {
    for (const h of this.truth.hints) {
      if (this.cond(h.done)) continue;
      // A hint is no use if the person it points at has stopped talking.
      if (["h_sighting", "h_ice"].includes(h.id) && this.lawyered("tomas")) continue;
      if (h.id === "h_sensor" && this.lawyered("dieter")) continue;
      if (h.id === "h_bar3" && !this.has("ice_bucket_known")) continue;
      if (h.id === "h_receipt" && !this.holds("c3_fuse_timer")) continue;
      if (h.id === "h_timer" && !this.has("blackout_not_grid")) continue;
      return h;
    }
    return null;
  }

  hint(): { cost: number; line: string } {
    const h = this.nextHint();
    if (!h) return { cost: 0, line: "You have it all, boss. Ring the bell in the sale room." };
    const tier = Math.min(this.state.hintTier[h.id] ?? 0, h.tiers.length - 1);
    this.state.hintTier[h.id] = tier + 1;
    this.state.hintOffer = false;
    this.state.dry = 0;
    this.note("noor", "note", `Hint: ${h.tiers[tier]}`);
    const noor = this.advance(this.truth.clock.costs.hint);
    return { cost: this.truth.clock.costs.hint, line: [h.tiers[tier], ...noor].join(" ") };
  }

  // ---------- the clock and scheduled events ----------

  advance(minutes: number): string[] {
    const st = this.state;
    const lines: string[] = [];
    if (minutes <= 0 || st.phase !== "investigation") return lines;
    st.minute = Math.min(this.endMin, st.minute + minutes);
    for (const ev of this.truth.events) {
      if (st.eventsFired.includes(ev.id) || st.minute < toMin(ev.at)) continue;
      st.eventsFired.push(ev.id);
      // An alarmed Ingrid uses the next scheduled event to take the stone back.
      if (this.has("ingrid_alarmed") && !this.has("stone_recovered") && !this.has("stone_moved") && !this.has("ice_gone")) {
        this.flag("stone_moved");
      }
      if (ev.id === "bars_cleared") {
        if (this.holds("c12_ice_bucket")) lines.push(ev.lines.already_searched);
        else if (this.has("stone_moved")) {
          this.flag("ice_gone");
          lines.push(ev.lines.ice_poured);
        } else {
          this.flag("ice_gone");
          this.flag("ice_bucket_known");
          this.addClue("c12_ice_bucket", "bar3");
          lines.push(ev.lines.found_by_catering);
        }
      } else if (ev.id === "lawyer") {
        this.flag("lawyer_here");
        if (!this.lawyered("celeste")) this.setGuard("celeste", Math.min(99, st.guard.celeste + 20));
        lines.push(ev.lines.default);
      } else {
        lines.push(ev.lines.default);
      }
      this.note("noor", "note", lines[lines.length - 1]);
    }
    if (st.minute >= this.endMin && !st.result) {
      st.phase = "ended";
      st.result = this.outOfTime();
    }
    return lines;
  }

  // ---------- endings ----------

  private replay(parts: Record<string, boolean>): ReplayStep[] {
    return this.truth.replay.map((r) => ({ t: r.t, who: r.who, at: r.at, text: r.text, got: this.cond(r.credit, parts) }));
  }

  private missedQuestion(): string {
    const h = this.nextHint();
    if (!h || h.id === "h_accuse") return "You asked every question that mattered.";
    return h.tiers[h.tiers.length - 1];
  }

  outOfTime(): Result {
    return {
      ending: "out_of_time",
      endingTitle: "Out of time",
      rank: "Still Thinking",
      score: 0,
      parts: [],
      accused: null,
      accusedName: null,
      epilogue: this.has("stone_recovered")
        ? "Six o'clock, boss. The doors are open and they're all walking out. We have the stone, but nobody to hand it to a judge with."
        : "Six o'clock, boss. The doors are open. Ingrid Solberg just walked past me carrying an ice bucket. I'm sure it's nothing.",
      accusedLine: "",
      missedQuestion: this.missedQuestion(),
      replay: this.replay({}),
      truth: this.truth.solution.how,
    };
  }

  // The judge model reads the spoken theory; this code turns its verdict into a score.
  conclude(who: string, evidence: string[], verdict: { timing_right: boolean; method_right: boolean; says_blackout: boolean; epilogue: string; accused_line: string }): Result {
    const right = who === this.truth.solution.who;
    const timing = right && verdict.timing_right && !verdict.says_blackout;
    const method = right && verdict.method_right && !verdict.says_blackout;
    const proofs = [...new Set(evidence)].filter((c) => this.holds(c) && this.clue(c)?.proof).slice(0, 3);
    const stone = this.has("stone_recovered");
    const bonus = right ? Math.min(5, Math.floor(this.actionsLeft / 3)) : 0;
    const parts = [
      { label: "Who", points: right ? 40 : 0, max: 40 },
      { label: "Method and timing", points: (timing ? 15 : 0) + (method ? 15 : 0), max: 30 },
      { label: "Evidence that proves it", points: right ? proofs.length * 5 : 0, max: 15 },
      { label: "Stone recovered", points: stone ? 15 : 0, max: 15 },
      { label: "Time left on the clock", points: bonus, max: 5 },
    ];
    let ending: Result["ending"], endingTitle: string, rank: string;
    if (!right) [ending, endingTitle, rank] = ["wrong_accusation", "Wrong accusation", "Liability"];
    else if (!(timing && method)) [ending, endingTitle, rank] = ["wrong_story", "Right person, wrong story", "Lucky Guess"];
    else if (stone) [ending, endingTitle, rank] = ["case_closed", "Case closed", "Chief Investigator"];
    else [ending, endingTitle, rank] = ["proven", "Proven", "Senior Investigator"];
    const result: Result = {
      ending, endingTitle, rank,
      score: parts.reduce((n, p) => n + p.points, 0),
      parts,
      accused: who,
      accusedName: this.suspect(who)?.name ?? who,
      epilogue: verdict.epilogue,
      accusedLine: verdict.accused_line,
      missedQuestion: this.missedQuestion(),
      replay: this.replay({ who: right, timing: timing && method, stone }),
      truth: this.truth.solution.how,
    };
    this.state.result = result;
    this.state.phase = "reveal";
    return result;
  }

  // ---------- what the browser may see ----------

  publicClue(id: string): PublicClue {
    const c = this.clue(id)!;
    const doc = this.truth.documents[id];
    return { id: c.id, n: c.n, name: c.name, type: c.type, shows: c.shows, hasDoc: !!doc, chart: !!c.chart, lines: doc?.lines };
  }

  public(): PublicState {
    const st = this.state;
    return {
      session: st.session,
      phase: st.phase,
      clock: this.clock,
      minutesLeft: this.minutesLeft,
      actionsLeft: this.actionsLeft,
      actionsTotal: Math.ceil((this.endMin - this.startMin) / this.truth.clock.minutes_per_action_dot),
      suspects: this.truth.suspects.map((s) => ({ id: s.id, name: s.name, role: s.role })),
      guard: { ...st.guard },
      markers: { ...st.markers },
      met: [...st.met],
      tray: st.tray.map((id) => this.publicClue(id)),
      places: this.visiblePlaces(),
      flagged: [...st.flagged],
      board: { cards: [...st.board.cards], strings: st.board.strings.map((s) => ({ ...s })), newest: st.board.newest },
      timeline: st.timeline.map((b) => ({ ...b })),
      notebook: st.notebook.slice(-200),
      transcripts: Object.fromEntries(this.truth.suspects.map((s) => [s.id, st.transcript[s.id] ?? []])) as PublicState["transcripts"],
      topics: Object.fromEntries(this.truth.suspects.map((s) => [s.id, st.phase === "investigation" ? this.topics(s.id) : []])) as PublicState["topics"],
      lead: st.phase === "investigation" ? this.lead() : null,
      about: this.truth.about ?? "",
      goals: this.goals(),
      world: {
        iceGone: this.has("ice_gone"),
        lawyerHere: this.has("lawyer_here"),
        ingridOnTerrace: this.has("ingrid_alarmed"),
      },
      folder: { ...st.folder },
      hintOffer: st.hintOffer,
      eventsFired: [...st.eventsFired],
      result: st.result,
    };
  }
}

export const SUSPECTS = SUSPECT_IDS;
