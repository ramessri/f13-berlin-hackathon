// Writes the saved states used in the demo, without calling any model.
//   npm run saves
// In the game, press 1 to 4 to load a slot (Shift+1 to 4 saves the current moment into one).
//   1  the investigation has just begun, nothing found
//   2  two of the four questions answered
//   3  near the end: everything is answered, walk to the bell and accuse
//   4  a careless night: Ingrid was accused too early and has taken the stone back
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { config } from "../server/config.ts";
import { Engine } from "../server/engine.ts";
import type { Gate } from "../server/engine.ts";
import { loadTruth } from "../server/truth.ts";
import type { SuspectId } from "../shared/types.ts";

const truth = loadTruth();
mkdirSync(config.savesDir, { recursive: true });

const gate = (g: Partial<Gate> = {}): Gate => ({
  intent: "ask", topic: "", presented: [], hits: [], near: [], repeat: false, triggers: [], search_place: null, addressed_to: null, ...g,
});

function night() {
  const e = new Engine(truth);
  e.state.phase = "investigation";
  return e;
}

// One exchange, with the reply written here instead of by the actor model.
function say(e: Engine, id: SuspectId, q: string, a: string, g: Partial<Gate>) {
  e.resolveTurn(id, q, gate(g));
  e.remember(id, q, a);
}

function write(slot: string, e: Engine, what: string) {
  writeFileSync(path.join(config.savesDir, `${slot}.json`), JSON.stringify(e.state, null, 2));
  console.log(`slot ${slot}: ${e.clock}, ${e.state.tray.length} clues. ${what}`);
}

// 1
write("1", night(), "A fresh investigation.");

// 2
let e = night();
say(e, "dieter", "Show me the display case sensor log.", "Here is the printout. The case stayed closed from twenty past nine until thirteen minutes to midnight. Nobody opened it during the blackout.", { hits: ["f_dieter_sensor"] });
say(e, "margaux", "Can I see the intake paperwork?", "Of course. The scale log records every weighing automatically.", { hits: ["f_margaux_intake"] });
write("2", e, "Two questions answered. Ask Margaux who was alone with the stone, or put the scale log to Ingrid.");

// 3
e = night();
say(e, "dieter", "Show me the display case sensor log.", "Here is the printout. The case stayed closed from twenty past nine until thirteen minutes to midnight.", { hits: ["f_dieter_sensor"] });
say(e, "dieter", "What caused the blackout?", "It was not the grid. The main breaker in the basement dropped and came back after exactly four minutes. Breakers do not do that.", { hits: ["f_dieter_grid"] });
say(e, "margaux", "Can I see the intake paperwork?", "Of course. The scale log records every weighing automatically.", { hits: ["f_margaux_intake"] });
say(e, "margaux", "Who was ever alone with the stone?", "Only Dr Solberg, for final authentication, from ten past nine to twenty past.", { hits: ["f_margaux_solo"] });
say(e, "celeste", "How did the stone look at the preview?", "Dull, darling. Flat, no fire in it. I assumed it was the lighting.", { hits: ["f_celeste_dull"] });
say(e, "tomas", "Did anyone ask for anything odd tonight?", "Dr Solberg wanted her own ice bucket at station three, and said nobody was to touch it. She does not even drink.", { hits: ["f_tomas_ice"] });
e.search("basement");
e.search("bar3");
write("3", e, "Everything is answered. Ring the bell in the sale room and accuse.");

// 4
e = night();
say(e, "dieter", "Show me the display case sensor log.", "Here is the printout.", { hits: ["f_dieter_sensor"] });
say(e, "ingrid", "You swapped the diamond.", "That is a remarkable thing to say with nothing in your hand.", { intent: "accuse" });
say(e, "tomas", "Did anyone ask for anything odd tonight?", "Dr Solberg wanted her own ice bucket at station three.", { hits: ["f_tomas_ice"] });
e.state.minute = 145;
e.advance(10);
write("4", e, "Ingrid was accused too early: she is on the terrace, the ice is gone, and a wet glove is in the appraisal room bin.");
