// Plays the shortest solving path against the real services (Gemini for the gatekeeper,
// actor and judge) and fails if any lock does not open. Run before every demo:
//   npm run test:path
// No server needs to be running: this drives the rules engine and the models directly.
import "../server/config.ts";
import { Engine } from "../server/engine.ts";
import { actor, gatekeeper, judge } from "../server/roles.ts";
import { loadTruth } from "../server/truth.ts";
import type { SuspectId } from "../shared/types.ts";

const engine = new Engine(loadTruth());
engine.state.phase = "investigation";
let failures = 0;

function check(label: string, ok: boolean) {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${label}`);
  if (!ok) failures++;
}

async function ask(id: SuspectId, question: string, expect: { clue?: string; flag?: string; fact?: string }) {
  const t = Date.now();
  const gate = await gatekeeper(engine, id, question, []);
  const gateMs = Date.now() - t;
  const outcome = engine.resolveTurn(id, question, gate);
  let reply = "", firstMs = 0;
  if (outcome.brief) {
    for await (const s of actor(outcome.brief, question)) {
      if (!reply) firstMs = Date.now() - t;
      reply += (reply ? " " : "") + s.text;
    }
    engine.remember(id, question, reply);
  }
  console.log(`\n${engine.clock}  You to ${id}: ${question}`);
  console.log(`       ${id}: ${reply || outcome.fixedLine?.text || "(no reply)"}`);
  console.log(`       gate ${gateMs} ms, first sentence ${firstMs} ms, intent ${outcome.intent}, opened [${outcome.opened.map((f) => f.id).join(", ")}], guard ${engine.state.guard[id]}`);
  if (expect.clue) check(`holds ${expect.clue}`, engine.holds(expect.clue));
  if (expect.flag) check(`flag ${expect.flag}`, engine.has(expect.flag));
  if (expect.fact) check(`revealed ${expect.fact}`, engine.state.revealed.includes(expect.fact));
}

function search(place: string, clue: string) {
  const r = engine.search(place);
  console.log(`\n${engine.clock}  Search ${place}: ${r.line}`);
  check(`holds ${clue}`, engine.holds(clue));
}

await ask("dieter", "Where were you during the blackout?", {});
check("Dieter's cover story is on the timeline as a claim", engine.state.timeline.some((b) => b.who === "dieter" && b.status === "claimed"));
check("no fact given away on a vague question", !engine.holds("c1_sensor_log"));
await ask("dieter", "Show me the display case sensor log.", { clue: "c1_sensor_log" });
await ask("margaux", "Can I see the intake paperwork and the weighing records?", { clue: "c2_scale_log" });
await ask("margaux", "Who was ever alone with the diamond tonight?", { clue: "c4_alone", flag: "ingrid_alone_known" });
await ask("ingrid", "Did you swap the diamond?", {});
check("Ingrid gives nothing away without evidence put to her", !engine.state.revealed.some((f) => f.startsWith("f_ingrid")));
await ask("tomas", "Did anyone ask you for anything odd tonight?", { clue: "c5_ice_order", flag: "ice_bucket_known" });
search("bar3", "c12_ice_bucket");
check("all four questions are answered", engine.goals().filter((g) => g.done).length === 4);

const evidence = ["c1_sensor_log", "c2_scale_log", "c12_ice_bucket"];
engine.state.phase = "accusation";
const theory = "Ingrid Solberg did it. She swapped the diamond for the replica at a quarter past nine, while she was alone with it for the final authentication, and hid the real one in her ice bucket. The blackout was staged with a timer to give her an alibi.";
const verdict = await judge(engine, "ingrid", theory, evidence);
const result = engine.conclude("ingrid", evidence, verdict);
console.log(`\nAccusation: ${result.endingTitle}, ${result.rank}, ${result.score} points`);
console.log(`Noor: ${result.epilogue}\nIngrid: ${result.accusedLine}`);
check("ending is Case closed", result.ending === "case_closed");

console.log(failures ? `\n${failures} check(s) failed.` : "\nThe shortest path solves the case.");
process.exit(failures ? 1 : 0);
