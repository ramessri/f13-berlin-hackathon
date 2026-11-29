// Story mode: a mystery written by Gemini before the game starts.
//
// A story is a small world of connected rooms (a graph the player can walk back and forth
// through) and a puzzle graph laid over it: each PuzzleNode is one thing to do in one room
// (search, ask, show, use an item on something, enter a code), it can depend on nodes in
// other rooms, and it can give items or clues and unlock passages. The run is won by
// completing a final node, or, in a murder mystery, by accusing the right suspect.
//
// The full Story (with secrets) stays on the server. The browser gets a StoryView.

export const STORY_SCHEMA = 2;

export type ScenarioArchetype = "murder_mystery" | "discovery" | "document_hunt" | "find_target";

export const ARCHETYPES: { id: ScenarioArchetype; label: string; blurb: string }[] = [
  { id: "murder_mystery", label: "Whodunit", blurb: "Suspects, alibis and one culprit to accuse" },
  { id: "discovery", label: "Discovery", blurb: "Gather readings and confirm a discovery" },
  { id: "document_hunt", label: "Document hunt", blurb: "Track down and unlock a hidden file" },
  { id: "find_target", label: "Find them", blurb: "Follow the trail to someone or something lost" },
];

// How the rooms connect.
export type Topology = "linear" | "hub" | "branch" | "loop";
// How the puzzle is shaped across rooms.
export type StagePattern = "cross_room_fetch" | "testimony_contradiction" | "multi_clue_synthesis" | "code_relay";

export type Side = "north" | "south" | "east" | "west";
export const OPPOSITE: Record<Side, Side> = { north: "south", south: "north", east: "west", west: "east" };

export type Ambience = "dust" | "pollen" | "stars" | "glow" | "rain" | "snow" | "embers" | "bubbles" | "leaves" | "none";
export type Surface = "steel" | "stone" | "wood" | "glass" | "paper" | "fabric" | "foliage";

// The HUD's colours for this run: dark panels, a readable ink and two accents.
export interface UiTheme {
  accent: string; // "#4fd1e8"
  accent2: string;
  panel: string; // a dark panel tint
  ink: string; // body text on panels
  surface: Surface; // the feel of the panels
  mood: string; // a few words, e.g. "engineered steel and cyan"
}

export interface StoryRoom {
  id: string;
  name: string;
  blurb: string;
  intro: string; // the sidekick, on first entering
  outdoor: boolean;
  floor: string; // ground material, for F13
  wall: string; // wall material, for F13
  ambience: Ambience;
  light: string; // a hex tint for the room's light
  layout: number; // floor-plan preset, set in code
  pos: { x: number; y: number }; // grid position, set in code (the mini map uses it)
  lore?: string[]; // its history and atmosphere, read while it is being drawn (no clues)
}

// A connection between two rooms. side is the wall of room a; room b has the opposite wall.
export interface Passage {
  id: string;
  a: string;
  b: string;
  side: Side;
  name: string; // "the airlock hatch"
  look: string;
  lock: string | null; // a puzzle node that opens it
  locked_text: string; // what the player is told while it is locked
}

export interface StoryCharacter {
  id: string;
  room: string;
  name: string;
  role: string;
  gender: "female" | "male";
  look: string;
  persona: string;
  voice: string;
  knows: string[]; // said freely
  suspect: { alibi: string; motive: string } | null; // murder mysteries
}

export interface StoryProp {
  id: string;
  room: string;
  name: string;
  look: string;
  size: "small" | "medium" | "large";
}

export type ItemKind = "object" | "document" | "testimony";

export interface StoryItem {
  id: string;
  name: string;
  look: string;
  description: string;
  kind: ItemKind; // testimony is a statement someone made: no picture, but it can be shown
}

export type PuzzleAction =
  | { type: "search"; prop: string }
  | { type: "ask"; character: string; topic: string; ask_example: string }
  | { type: "show"; character: string; item: string }
  | { type: "use"; item: string; prop: string }
  | { type: "code"; prop: string; code: string; prompt: string };

export interface PuzzleNode {
  id: string;
  room: string; // where it happens (set in code from the prop or character)
  objective: string; // the goal in a few words: "Restore the power"
  action: PuzzleAction;
  requires: string[]; // nodes that must be done first
  gives: string[]; // items and clues added to the bag
  reveals: string; // what the character says, or what the player reads or sees
  done_line: string; // the sidekick, afterwards
}

export type WinCondition =
  | { type: "node"; node: string } // discovery, document hunt, find the target
  | {
      type: "accuse"; // murder mystery
      culprit: string;
      requires: string[]; // nodes needed before an accusation is allowed
      evidence: string[]; // the items that prove it
      motive: string;
      confession: string; // the culprit, when named
      wrong_line: string; // the sidekick, after a wrong accusation
    };

export interface Story {
  schema: typeof STORY_SCHEMA;
  id: string;
  archetype: ScenarioArchetype;
  title: string;
  premise: string;
  goal: string;
  setting: string; // "a deep-space survey vessel"
  setting_category: string; // "space", for anti-repetition
  style: string; // art direction shared by every picture
  theme: UiTheme;
  topology: Topology;
  pattern: StagePattern;
  player: { title: string; look: string };
  sidekick: { name: string; look: string };
  intro: string[];
  background?: string[]; // the backstory, read while the first room is drawn (no clues)
  start: string;
  rooms: StoryRoom[];
  passages: Passage[];
  characters: StoryCharacter[];
  props: StoryProp[];
  items: StoryItem[];
  puzzle: PuzzleNode[];
  win: WinCondition;
  finale: string;
  ending_title: string;
}

// Names of pictures, shared by the server and the browser. Prefixes keep ids from colliding.
export const artKey = {
  floor: (room: string) => `${room}_floor`,
  wall: (room: string) => `${room}_wall`,
  prop: (id: string) => `prop_${id}`,
  char: (id: string) => `char_${id}`,
  face: (id: string) => `face_${id}`,
  item: (id: string) => `item_${id}`,
  door: (passage: string) => `door_${passage}`,
};

// ---------- what the browser sees ----------

export interface PublicDoor {
  passage: string;
  to: string;
  toName: string;
  side: Side;
  slot: number; // which of the doors on this wall (0 or 1)
  count: number; // how many doors are on this wall
  name: string;
  open: boolean;
  lockedText: string | null;
}

export interface PublicRoom {
  id: string;
  name: string;
  blurb: string;
  intro: string;
  outdoor: boolean;
  ambience: Ambience;
  light: string;
  layout: number;
  pos: { x: number; y: number };
  props: { id: string; name: string; size: StoryProp["size"] }[];
  characters: { id: string; name: string; role: string; suspect: boolean }[];
  doors: PublicDoor[];
  lore: string[];
}

// The case notebook: everything worth remembering, as it happened.
export interface JournalEntry {
  n: number;
  kind: "clue" | "found" | "talk" | "hint" | "unlock" | "code";
  text: string;
  who?: string; // a character's name, for clues and talk
  room: string;
  roomName: string;
}

// Kept in view at the top of the notebook: codes the player has been shown, and locked ways.
export interface PinnedNote {
  kind: "code" | "locked";
  text: string;
  detail: string;
}

export interface Objective {
  id: string; // node id, or "accuse"
  kind: PuzzleAction["type"] | "accuse";
  goal: string; // "Restore the power"
  text: string; // "Use the spare fuse on the junction box"
  room: string;
  roomName: string;
  here: boolean;
  who?: string;
  prop?: string;
  item?: string;
  suggestion?: string;
  prompt?: string; // for codes: where the answer comes from
}

export type ArtStatus = "pending" | "running" | "done" | "failed";

// One picture of the story, as the mini map shows it.
export interface ArtItem {
  key: string;
  rooms: string[]; // the rooms that need it; empty for the player and the sidekick
  label: string; // generic: "floor", "character", "hidden item"...
  status: ArtStatus;
  elapsed?: number; // ms so far, while F13 is drawing it
  ms?: number; // how long F13 took
}

export interface ArtProgress {
  done: number;
  total: number;
  ready: boolean;
}

export interface StoryView {
  phase: "none" | "writing" | "intro" | "play" | "won" | "lost";
  error?: string;
  story?: {
    id: string;
    title: string;
    premise: string;
    goal: string;
    archetype: ScenarioArchetype;
    archetypeLabel: string;
    player: string;
    sidekick: string;
    intro: string[];
    background: string[];
    theme: UiTheme;
    start: string;
    rooms: PublicRoom[];
    suspects: { id: string; name: string; role: string; room: string }[] | null; // murder mysteries
    canAccuse: boolean;
    accusationsLeft: number;
    finale: string | null;
    endingTitle: string | null;
    endingText: string | null;
  };
  room: string; // where the player is
  visited: string[];
  objectives: Objective[];
  journal: JournalEntry[]; // newest last
  pinned: PinnedNote[];
  inventory: { id: string; name: string; description: string; kind: ItemKind; used: boolean }[];
  revealed: Record<string, string[]>; // character id -> what they have admitted
  transcript: Record<string, { q: string; a: string }[]>;
  art: {
    rooms: Record<string, ArtProgress>;
    common: ArtProgress;
    versions: Record<string, string>; // art key -> version ("code" until F13 has drawn it)
    items: ArtItem[];
  };
}

export type StoryTurn =
  | { type: "heard"; text: string }
  | { type: "sentence"; who: string; text: string; i: number }
  | { type: "sidekick"; text: string }
  | { type: "found"; items: string[] }
  | { type: "state"; view: StoryView }
  | { type: "done"; ms: number }
  | { type: "error"; message: string };

// What the player gets back from touching a prop, using an item or entering a code.
export interface ActResult {
  ok: boolean;
  needsCode?: { prop: string; prompt: string };
  found: string[];
  reveals: string | null; // what the player reads or sees
  lines: string[]; // the sidekick
  view: StoryView;
}

export interface SavedStory {
  id: string;
  title: string;
  archetype: ScenarioArchetype;
  setting: string;
  drawn: boolean;
}
