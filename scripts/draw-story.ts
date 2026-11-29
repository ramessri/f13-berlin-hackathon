// Draws every picture of a saved story with F13 ahead of time, so a demo never waits on art.
//   npm run story:draw                 the newest saved story
//   npm run story:draw -- <story id>   a given one (ids are the file names in saves/stories)
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { Story } from "../shared/story.ts";
import { config } from "../server/config.ts";
import { ArtQueue } from "../server/story/art.ts";

const dir = path.join(config.savesDir, "stories");
const files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort((a, b) => statSync(path.join(dir, b)).mtimeMs - statSync(path.join(dir, a)).mtimeMs);
const id = process.argv[2] ?? files[0]?.replace(/\.json$/, "");
if (!id) {
  console.error("No saved stories yet. Play one, or run: npm run story:write");
  process.exit(1);
}
const story = JSON.parse(readFileSync(path.join(dir, `${id}.json`), "utf8")) as Story;
console.log(`Drawing "${story.title}" (${id})`);
const t0 = Date.now();
await new Promise<void>((resolve) => {
  const queue = new ArtQueue(story, (key, event) => {
    if (event === "start") return;
    const rooms = story.rooms.map((r) => {
      const p = queue.roomProgress(r.id);
      return `${p.done}/${p.total}`;
    });
    console.log(`  ${key} done · rooms ${rooms.join(" ")} · ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    if (queue.allDone()) resolve();
  });
  if (queue.allDone()) resolve();
  queue.start();
});
console.log(`All drawn in ${((Date.now() - t0) / 1000).toFixed(0)} s. Play it with: STORY=${id} npm start`);
