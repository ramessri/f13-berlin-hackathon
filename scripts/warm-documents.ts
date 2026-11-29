// Draws the seven case documents with F13 ahead of time, so the demo never waits for them.
//   npm run docs
// (The game also does this by itself during the briefing.)
import "../server/config.ts";
import { Engine } from "../server/engine.ts";
import { f13 } from "../server/f13.ts";
import { docPrompt } from "../server/folder.ts";
import { loadTruth } from "../server/truth.ts";

const engine = new Engine(loadTruth());
let failed = 0;
await Promise.all(
  Object.keys(engine.truth.documents).map(async (id) => {
    const t = Date.now();
    try {
      await f13(docPrompt(engine, id)!, { label: `document ${id}`, timeoutMs: 240_000 });
      console.log(`ok   ${id.padEnd(22)} ${((Date.now() - t) / 1000).toFixed(0)}s`);
    } catch (error) {
      failed++;
      console.log(`FAIL ${id.padEnd(22)} ${(error as Error).message}`);
    }
  }),
);
process.exit(failed ? 1 : 0);
