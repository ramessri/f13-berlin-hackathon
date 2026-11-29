// Types shared by the server and the browser. Nothing here holds the solution.

export type SuspectId = "margaux" | "dieter" | "celeste" | "tomas" | "ingrid";
export const SUSPECT_IDS: SuspectId[] = ["margaux", "dieter", "celeste", "tomas", "ingrid"];

export type BarStatus = "claimed" | "verified" | "disproved";
export interface Bar {
  id?: string;
  who: string; // a suspect id, or "case" for the display case row
  place: string;
  start: string; // "HH:MM"
  end: string;
  status: BarStatus;
}

export interface BoardString {
  from: string; // clue id
  to: string; // suspect id
  colour: "brass" | "red";
}

export interface PublicClue {
  id: string;
  n: number;
  name: string;
  type: "document" | "object" | "statement";
  shows: string;
  hasDoc: boolean;
  chart: boolean; // a data chart: F13's drawing is shown first
  lines?: string[];
}

export interface NotebookEntry {
  who: string; // suspect id, "noor" or "you"
  kind: "said" | "lie" | "press" | "note" | "claim" | "found";
  text: string;
  clock: string;
}

// Guided mode: a topic the player can raise with one click.
export interface Topic {
  id: string;
  label: string;
  question: string;
  state: "ask" | "present" | "locked";
  note?: string; // why it will not open yet
  shows?: string[]; // names of the evidence that will be shown with it
}

// One of the questions the player is trying to answer. The answer appears once it is earned.
export interface GoalView {
  id: string;
  question: string;
  answer: string | null;
  how: string | null; // shown only for the question currently being worked on
  done: boolean;
  current: boolean;
}

export interface Exchange {
  q: string;
  a: string;
  clock: string;
}

export type Marker = "lie" | "press" | "lawyer" | null;
export type Phase = "briefing" | "investigation" | "accusation" | "reveal" | "ended";

export interface ReplayStep {
  t: string;
  who: string;
  at: string;
  text: string;
  got: boolean;
}

export interface Result {
  ending: "case_closed" | "proven" | "wrong_story" | "wrong_accusation" | "out_of_time";
  endingTitle: string;
  rank: string;
  score: number;
  parts: { label: string; points: number; max: number }[];
  accused: string | null;
  accusedName: string | null;
  epilogue: string;
  accusedLine: string;
  missedQuestion: string;
  replay: ReplayStep[];
  truth: string;
}

export interface PublicSuspect {
  id: SuspectId;
  name: string;
  role: string;
}

export interface PublicState {
  session: string;
  phase: Phase;
  clock: string;
  minutesLeft: number;
  actionsLeft: number;
  actionsTotal: number;
  suspects: PublicSuspect[];
  guard: Record<SuspectId, number>;
  markers: Record<SuspectId, Marker>;
  met: SuspectId[];
  tray: PublicClue[];
  places: string[]; // searchable spots that sparkle
  flagged: string[]; // places where a clue was found: brass flag
  board: { cards: string[]; strings: BoardString[]; newest: string | null };
  timeline: Bar[];
  notebook: NotebookEntry[];
  transcripts: Record<SuspectId, Exchange[]>; // every conversation so far, in full
  topics: Record<SuspectId, Topic[]>;
  lead: string | null; // the next thing worth doing, free of charge
  about: string; // the story in a paragraph, always on screen
  goals: GoalView[];
  world: { iceGone: boolean; lawyerHere: boolean; ingridOnTerrace: boolean };
  folder: { board: number; timeline: number };
  hintOffer: boolean;
  eventsFired: string[];
  result: Result | null;
  // Which F13 drawings are ready: page data versions, document ids, and the case file.
  f13?: { live: boolean; board: number; timeline: number; docs: string[]; caseFile: boolean };
}

// One spoken line for the browser to caption and play.
export interface Line {
  who: string; // suspect id or "noor"
  text: string;
  emotion?: string;
}

// Messages streamed back while a question is answered (newline-delimited JSON).
export type TurnMessage =
  | { type: "heard"; text: string }
  | { type: "gate"; intent: string; opened: boolean; tell: boolean; lawyered: boolean; cost: number; ms: number }
  | { type: "sentence"; who: string; text: string; emotion: string; i: number; ms: number }
  | { type: "noor"; text: string }
  | { type: "state"; state: PublicState }
  | { type: "done"; timings: Record<string, number> }
  | { type: "error"; message: string };

export interface AssetInfo {
  key: string;
  kind: "tile" | "prop" | "char" | "portrait";
  w: number;
  h: number;
  source: "f13" | "code";
}
