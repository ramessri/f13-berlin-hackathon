// Draws every world asset with F13 and caches it. Safe to re-run: finished assets are skipped.
//   npm run assets            draw whatever is missing
//   npm run assets -- tree    draw only the named assets (again, if --force is given)
import { ASSETS, assetSvg, forgetAsset, generateAsset, looksWrong } from "../server/assets.ts";

const args = process.argv.slice(2);
const force = args.includes("--force");
const only = args.filter((a) => !a.startsWith("--"));
const wanted = ASSETS.filter((a) => only.length === 0 || only.includes(a.key));

if (force) for (const a of wanted) forgetAsset(a);
// Anything already drawn that fails its check is drawn again.
for (const a of wanted) {
  const svg = assetSvg(a);
  if (svg && looksWrong(a, svg)) forgetAsset(a);
}

let done = 0, failed = 0;
const started = Date.now();
async function run(list: typeof ASSETS) {
  await Promise.all(
    list.map(async (a) => {
      if (assetSvg(a)) {
        done++;
        return;
      }
      const t = Date.now();
      try {
        for (let attempt = 1; ; attempt++) {
          const svg = await generateAsset(a);
          const wrong = looksWrong(a, svg);
          if (!wrong || attempt >= 3) break;
          console.log(`again ${a.key.padEnd(19)} ${wrong}`);
          forgetAsset(a);
        }
        done++;
        console.log(`ok   ${a.key.padEnd(20)} ${((Date.now() - t) / 1000).toFixed(0)}s  (${done}/${wanted.length})`);
      } catch (error) {
        failed++;
        console.log(`FAIL ${a.key.padEnd(20)} ${(error as Error).message}`);
      }
    }),
  );
}

// Assets that need a reference image wait for the first pass.
await run(wanted.filter((a) => !a.ref));
await run(wanted.filter((a) => a.ref));
console.log(`\n${done} drawn, ${failed} failed, ${((Date.now() - started) / 1000).toFixed(0)}s`);
process.exit(failed ? 1 : 0);
