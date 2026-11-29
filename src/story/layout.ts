// Floor plans, shared by the room (Phaser) and the map thumbnails.
// A room is 24 by 15 tiles: a two-tile wall along the top, one-tile walls on the other sides.
// Doors sit in the middle of a wall (or at a third and two thirds when a wall has two), and
// every preset keeps its props and people out of the lanes in front of the doors.
import type { PublicDoor, Side, StoryProp } from "../../shared/story";

export const TILE = 48;
export const COLS = 24;
export const ROWS = 15;
export const WORLD_W = COLS * TILE; // 1152
export const WORLD_H = ROWS * TILE; // 720
export const TOP = 2; // rows of wall along the top

export interface Spot {
  x: number; // tiles, bottom centre
  y: number;
}

// Eight floor plans: up to four props and two people each.
const PRESETS: { props: Spot[]; people: Spot[] }[] = [
  { props: [{ x: 6, y: 6 }, { x: 18, y: 6 }, { x: 6.5, y: 11.8 }, { x: 17.5, y: 11.8 }], people: [{ x: 10, y: 9 }, { x: 14.5, y: 9.5 }] },
  { props: [{ x: 12, y: 7.4 }, { x: 5.5, y: 11.5 }, { x: 18.5, y: 11.5 }, { x: 5.5, y: 6 }], people: [{ x: 17, y: 6.6 }, { x: 9, y: 10.2 }] },
  { props: [{ x: 5.5, y: 6.4 }, { x: 9.6, y: 6 }, { x: 14.4, y: 6 }, { x: 18.5, y: 6.4 }], people: [{ x: 8, y: 10.6 }, { x: 16, y: 10.6 }] },
  { props: [{ x: 5.5, y: 6 }, { x: 10, y: 9.2 }, { x: 15, y: 6.4 }, { x: 19, y: 11.6 }], people: [{ x: 7, y: 11.6 }, { x: 17, y: 8.6 }] },
  { props: [{ x: 6, y: 11.6 }, { x: 10, y: 11.8 }, { x: 14, y: 11.8 }, { x: 18, y: 11.6 }], people: [{ x: 9, y: 7 }, { x: 15, y: 7.4 }] },
  { props: [{ x: 5.6, y: 8.6 }, { x: 18.4, y: 8.6 }, { x: 12, y: 6 }, { x: 12, y: 11 }], people: [{ x: 8.6, y: 6.6 }, { x: 15.6, y: 10.6 }] },
  { props: [{ x: 5, y: 6 }, { x: 5, y: 11.6 }, { x: 19, y: 6 }, { x: 12, y: 9 }], people: [{ x: 9, y: 11.2 }, { x: 15.6, y: 7 }] },
  { props: [{ x: 7, y: 8 }, { x: 17, y: 8 }, { x: 12, y: 5.8 }, { x: 12, y: 11.2 }], people: [{ x: 9.6, y: 11 }, { x: 14.6, y: 6.6 }] },
];

export const plan = (layout: number) => PRESETS[((layout % PRESETS.length) + PRESETS.length) % PRESETS.length];

// How wide a prop or a person is drawn, in world pixels.
export const PROP_W: Record<StoryProp["size"], number> = { small: 78, medium: 116, large: 156 };
export const PERSON_H = 116;

// Where a door is: its spot in the wall, the spot just inside it that walks you through,
// and where you appear when you arrive through it.
export function doorSpots(d: Pick<PublicDoor, "side" | "slot" | "count">): { wall: Spot; trigger: Spot; arrive: Spot } {
  const along = (n: number, a: number, b: number, mid: number) => (n === 1 ? mid : d.slot === 0 ? a : b);
  const side: Side = d.side;
  if (side === "north") {
    const x = along(d.count, 8, 16, 12);
    return { wall: { x, y: TOP }, trigger: { x, y: TOP + 0.55 }, arrive: { x, y: TOP + 1.7 } };
  }
  if (side === "south") {
    const x = along(d.count, 8, 16, 12);
    return { wall: { x, y: ROWS - 0.05 }, trigger: { x, y: ROWS - 1.1 }, arrive: { x, y: ROWS - 2.2 } };
  }
  const y = along(d.count, 6, 11.4, 8.8);
  if (side === "west") return { wall: { x: 0.5, y }, trigger: { x: 1.45, y }, arrive: { x: 2.8, y } };
  return { wall: { x: COLS - 0.5, y }, trigger: { x: COLS - 1.45, y }, arrive: { x: COLS - 2.8, y } };
}

export const START: Spot = { x: 12, y: 12.6 };
