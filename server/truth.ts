// Loads the truth file. One JSON file defines the case; everything else reads from it.
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Bar, BoardString, SuspectId } from "../shared/types.ts";

export type Lock =
  | { type: "topic"; about?: string; key?: string }
  | { type: "evidence"; needs: string[] }
  | { type: "holds"; needs: string[] }
  | { type: "trust" }
  | { type: "flag"; flag: string };

export interface Adds {
  clue?: string;
  flags?: string[];
  note?: string;
  board?: BoardString[];
  timeline?: Bar[];
}

export interface Fact {
  id: string;
  kind?: "claim";
  about: string;
  text: string;
  // Guided mode: a short topic label and a ready-made question for it.
  label?: string;
  ask?: string;
  ask_with?: string; // the question to use when the evidence is shown with it
  hide_when_locked?: boolean;
  locks: Lock[];
  alt_locks?: Lock[][];
  also_opens?: string[];
  tell: string;
  adds: Adds;
}

export interface Suspect {
  id: SuspectId;
  name: string;
  role: string;
  persona: string;
  voice: string;
  voice_id: string;
  guard_start: number;
  responds_to_sympathy: boolean;
  cover_story: string;
  cover_timeline: Bar[];
  open_knowledge: string[];
  openers?: { label: string; ask: string }[];
  rapport?: { label: string; ask: string };
  facts: Fact[];
}

export interface Clue {
  id: string;
  n: number;
  name: string;
  type: "document" | "object" | "statement";
  chart?: boolean;
  proof: boolean;
  shows: string;
  strings: { to: string; colour: "brass" | "red" }[];
}

export type Cond = { clue: string } | { flag: string } | { part: string } | { any: Cond[] };

export interface Place {
  id: string;
  name: string;
  aliases: string[];
  visible_after: Cond | null;
  finds: string[];
  report: string;
  locked_report?: string;
  moved_report?: string;
  gone_report?: string;
}

export interface Goal {
  id: string;
  question: string;
  answer: string;
  answer_alt?: string;
  how: string;
  done: Cond;
}

export interface Truth {
  case: string;
  title: string;
  about: string; // what the story is and what the player is looking for
  goals: Goal[];
  solution: { who: SuspectId; when: string; how: string; wrong_theory: string };
  clock: { start: string; end: string; costs: { ask: number; present: number; search: number; hint: number }; minutes_per_action_dot: number };
  briefing: string[];
  clues: Clue[];
  documents: Record<string, { prompt: string; lines: string[] }>;
  suspects: Suspect[];
  places: Place[];
  events: { at: string; id: string; lines: Record<string, string> }[];
  triggers: { id: string; suspect: SuspectId; detect: string }[];
  hints: { id: string; done: Cond; tiers: string[] }[];
  replay: { t: string; who: string; at: string; text: string; credit: Cond }[];
  noor: { voice_id: string };
}

export const ROOT = path.resolve(import.meta.dirname, "..");

// The default case is the short one. CASE=full loads the original, harder case.
export const FULL_CASE = path.join(ROOT, "case", "four-minutes-dark-full.json");
const DEFAULT_CASE = process.env.CASE === "full" ? FULL_CASE : path.join(ROOT, "case", "four-minutes-dark.json");

export function loadTruth(file = DEFAULT_CASE): Truth {
  const truth = JSON.parse(readFileSync(file, "utf8")) as Truth;
  // Topic locks that carry their own subject get a key of their own, so the
  // gatekeeper can say which subject a question met.
  for (const s of truth.suspects) {
    for (const f of s.facts) {
      const groups = [f.locks, ...(f.alt_locks ?? [])];
      groups.forEach((group, g) => {
        for (const lock of group) {
          if (lock.type === "topic") lock.key = lock.about ? `${f.id}@${g}` : f.id;
        }
      });
    }
  }
  return truth;
}

export const toMin = (hhmm: string): number => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

export const toClock = (min: number): string =>
  `${String(Math.floor(min / 60) % 24).padStart(2, "0")}:${String(Math.floor(min % 60)).padStart(2, "0")}`;
