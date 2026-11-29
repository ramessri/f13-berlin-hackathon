// The rules, tested without any model or network: the gatekeeper's answers are written by hand here.
//   npm test
import assert from "node:assert/strict";
import { test } from "node:test";
import { Engine } from "../server/engine.ts";
import type { Gate } from "../server/engine.ts";
import { FULL_CASE, loadTruth } from "../server/truth.ts";

// These tests exercise every rule, so they run on the full case, which uses all of them.
const truth = loadTruth(FULL_CASE);

function night() {
  const e = new Engine(truth);
  e.state.phase = "investigation";
  return e;
}
const gate = (g: Partial<Gate> = {}): Gate => ({
  intent: "ask", topic: "", presented: [], hits: [], near: [], repeat: false, triggers: [], search_place: null, addressed_to: null, ...g,
});

test("every clue can be reached, and every lock names things that exist", () => {
  const clues = new Set(truth.clues.map((c) => c.id));
  const given = new Set<string>();
  for (const s of truth.suspects) {
    for (const f of s.facts) {
      if (f.adds.clue) given.add(f.adds.clue);
      for (const lock of [f.locks, ...(f.alt_locks ?? [])].flat()) {
        if (lock.type === "evidence" || lock.type === "holds") for (const c of lock.needs) assert.ok(clues.has(c), `${f.id} needs unknown ${c}`);
      }
    }
  }
  for (const p of truth.places) for (const c of p.finds) given.add(c);
  given.add("c12_ice_bucket");
  for (const c of clues) assert.ok(given.has(c), `nothing gives ${c}`);
  assert.equal(truth.clues.filter((c) => c.proof).length, 7, "seven clues count as proof");
});

test("a vague question opens nothing and puts the cover story on the timeline", () => {
  const e = night();
  const out = e.resolveTurn("dieter", "Where were you during the blackout?", gate({ near: ["f_dieter_absent"] }));
  assert.equal(out.opened.length, 0);
  assert.ok(out.tell, "a near miss is rewarded with a tell");
  assert.ok(e.state.timeline.some((b) => b.who === "dieter" && b.status === "claimed"));
  assert.equal(e.state.markers.dieter, "press");
  assert.equal(e.clock, "00:40");
});

test("an evidence lock opens only if the evidence is in the tray, whatever the model says", () => {
  const e = night();
  const lie = e.resolveTurn("dieter", "Your badge was at the vault corridor.", gate({ intent: "present", presented: ["c6_door_log"], hits: ["f_dieter_absent"] }));
  assert.equal(lie.opened.length, 0, "the player does not hold the door log");
  assert.equal(lie.intent, "bluff");
  assert.equal(e.state.guard.dieter, 70, "a bluff raises the guard by 30");

  const f = night();
  f.addClue("c6_door_log");
  const out = f.resolveTurn("dieter", "Your badge opened the vault corridor at 23:31.", gate({ intent: "present", presented: ["c6_door_log"] }));
  assert.deepEqual(out.opened.map((x) => x.id), ["f_dieter_absent"]);
  assert.ok(f.holds("c7_dieter_absence"));
  assert.equal(f.state.guard.dieter, 15, "contradicting evidence lowers the guard by 25");
  assert.equal(f.state.markers.dieter, "lie");
  assert.ok(f.state.timeline.some((b) => b.who === "dieter" && b.status === "disproved"));
});

test("handing over a document that breaks someone else's story does not mark the giver as a liar", () => {
  const e = night();
  e.resolveTurn("margaux", "I need the badge records.", gate({ hits: ["f_margaux_badge"] }));
  assert.ok(e.holds("c6_door_log"));
  assert.equal(e.state.markers.margaux, null);
});

test("Tomás needs the right time and reassurance together", () => {
  const e = night();
  let out = e.resolveTurn("tomas", "Where were you at ten to nine?", gate({ hits: ["f_tomas_sighting"] }));
  assert.equal(out.opened.length, 0);
  out = e.resolveTurn("tomas", "I don't care about the smoking.", gate({ intent: "rapport", triggers: ["promise_discretion"] }));
  assert.equal(out.opened.length, 0);
  out = e.resolveTurn("tomas", "Where were you at ten to nine?", gate({ hits: ["f_tomas_sighting"] }));
  assert.deepEqual(out.opened.map((x) => x.id), ["f_tomas_sighting", "f_tomas_ice"]);
  assert.ok(e.holds("c5_tomas_sighting"));
  assert.ok(e.visiblePlaces().includes("bar3"));
});

test("a suspect at 100 asks for a lawyer and stops answering", () => {
  const e = night();
  e.state.guard.dieter = 80;
  e.resolveTurn("dieter", "You stole it!", gate({ intent: "accuse" }));
  assert.equal(e.state.guard.dieter, 100);
  const out = e.resolveTurn("dieter", "Show me the sensor log.", gate({ hits: ["f_dieter_sensor"] }));
  assert.equal(out.kind, "lawyered");
  assert.equal(out.cost, 0);
});

test("at high guard only evidence still moves a suspect", () => {
  const e = night();
  e.state.guard.dieter = 85;
  const out = e.resolveTurn("dieter", "Show me the sensor log.", gate({ hits: ["f_dieter_sensor"] }));
  assert.equal(out.opened.length, 0);
});

test("the first off-topic question to each suspect is free", () => {
  const e = night();
  assert.equal(e.resolveTurn("celeste", "Nice weather?", gate({ intent: "off_topic" })).cost, 0);
  assert.equal(e.resolveTurn("celeste", "Seen any good films?", gate({ intent: "off_topic" })).cost, 10);
});

test("searching: places appear when learned of, and cost twenty minutes", () => {
  const e = night();
  assert.deepEqual(e.visiblePlaces().sort(), ["appraisal_room", "pedestal"]);
  assert.equal(e.search("basement").cost, 0, "the basement means nothing yet");
  e.resolveTurn("dieter", "What caused the blackout?", gate({ hits: ["f_dieter_grid"] }));
  assert.ok(e.visiblePlaces().includes("basement"));
  const before = e.state.minute;
  const found = e.search("basement");
  assert.deepEqual(found.found, ["c3_fuse_timer"]);
  assert.equal(e.state.minute - before, 20);
  assert.ok(e.visiblePlaces().includes("coat_check"));
  assert.ok(e.state.flagged.includes("basement"));
});

test("consequence: accusing Ingrid too early loses the stone and leaves a wet glove", () => {
  const e = night();
  e.resolveTurn("tomas", "kind", gate({ intent: "rapport" }));
  e.resolveTurn("tomas", "ten to nine", gate({ hits: ["f_tomas_sighting"] }));
  e.resolveTurn("ingrid", "You did it.", gate({ intent: "accuse" }));
  assert.ok(e.has("ingrid_alarmed"));
  assert.ok(e.public().world.ingridOnTerrace);
  e.state.minute = 149;
  const lines = e.advance(10);
  assert.ok(e.has("stone_moved"), "she takes it back at the next scheduled event");
  assert.ok(!e.holds("c12_ice_bucket"));
  assert.match(lines.join(" "), /cleared/);
  assert.ok(e.visiblePlaces().includes("appraisal_bin"));
  assert.deepEqual(e.search("appraisal_bin").found, ["c13_wet_glove"]);
});

test("consequence: showing Celeste the door log first warns Dieter", () => {
  const e = night();
  e.addClue("c6_door_log");
  const out = e.resolveTurn("celeste", "Look at this.", gate({ intent: "present", presented: ["c6_door_log"] }));
  assert.equal(e.state.guard.dieter, 80);
  assert.ok(out.noor.length > 0);
  assert.ok(e.holds("c8_celeste_viewing"), "Celeste herself can still be turned");
  // And Dieter's secret can then be confirmed through her statement.
  const d = e.resolveTurn("dieter", "Celeste told me.", gate({ intent: "present", presented: ["c8_celeste_viewing"] }));
  assert.deepEqual(d.opened.map((f) => f.id), ["f_dieter_absent"]);
});

test("consequence: telling Margaux about the smoking after promising discretion silences Tomás", () => {
  const e = night();
  e.resolveTurn("tomas", "Your secret is safe.", gate({ intent: "rapport", triggers: ["promise_discretion"] }));
  e.resolveTurn("margaux", "Your caterer smokes in the basement.", gate({ triggers: ["smoking_to_margaux"] }));
  assert.equal(e.state.guard.tomas, 100);
});

test("consequence: sharing the bankruptcy with Celeste makes her talkative", () => {
  const e = night();
  e.state.flags.push("bankruptcy_known");
  const out = e.resolveTurn("celeste", "The house is nearly bankrupt.", gate({ triggers: ["bankruptcy_to_celeste"] }));
  assert.ok(out.opened.some((f) => f.id === "f_celeste_dull"));
  assert.equal(e.state.guard.celeste, 5);
});

test("scheduled events: catering finds the stone at 02:30, the lawyer arrives at 04:00, the night ends at 06:00", () => {
  const e = night();
  e.state.minute = 145;
  e.advance(10);
  assert.ok(e.holds("c12_ice_bucket"), "the stone is found only if Ingrid has not taken it");
  assert.ok(e.public().world.iceGone);
  e.state.minute = 235;
  e.advance(10);
  assert.ok(e.public().world.lawyerHere);
  assert.equal(e.state.guard.celeste, 50);
  e.state.minute = 355;
  e.advance(10);
  assert.equal(e.state.phase, "ended");
  assert.equal(e.state.result?.ending, "out_of_time");
});

test("hints escalate and never run out of path", () => {
  const e = night();
  const a = e.hint(), b = e.hint(), c = e.hint();
  assert.notEqual(a.line, b.line);
  assert.match(c.line, /sensor log/);
  assert.equal(e.clock, "01:15", "three hints cost fifteen minutes each");
  assert.ok(!/Ingrid|Solberg/.test(a.line + b.line), "a hint never names the culprit early");
});

test("endings and scores", () => {
  const right = { timing_right: true, method_right: true, says_blackout: false, epilogue: "", accused_line: "" };
  let e = night();
  for (const c of ["c1_sensor_log", "c2_scale_log", "c12_ice_bucket"]) e.addClue(c);
  let r = e.conclude("ingrid", ["c1_sensor_log", "c2_scale_log", "c12_ice_bucket"], right);
  assert.equal(r.ending, "case_closed");
  assert.equal(r.rank, "Chief Investigator");
  assert.equal(r.score, 40 + 30 + 15 + 15 + 5);

  e = night();
  for (const c of ["c1_sensor_log", "c2_scale_log"]) e.addClue(c);
  r = e.conclude("ingrid", ["c1_sensor_log", "c2_scale_log"], right);
  assert.equal(r.ending, "proven");

  e = night();
  r = e.conclude("ingrid", [], { ...right, timing_right: false, says_blackout: true });
  assert.equal(r.ending, "wrong_story");
  assert.equal(r.rank, "Lucky Guess");

  e = night();
  r = e.conclude("margaux", [], right);
  assert.equal(r.ending, "wrong_accusation");
  assert.equal(r.score, 0);
});

test("guided topics: what can be asked changes as evidence and trust are gained", () => {
  const e = night();
  const labels = (id: "dieter" | "tomas" | "ingrid") => e.topics(id).map((t) => `${t.label}:${t.state}`);
  assert.ok(labels("dieter").includes("Where he was during the blackout:locked"));
  assert.ok(labels("dieter").includes("The display case sensor log:ask"));
  assert.ok(!labels("ingrid").some((l) => l.startsWith("Her ice bucket")), "Ingrid's topics stay hidden until you hold the evidence");
  e.addClue("c6_door_log");
  assert.ok(labels("dieter").includes("Where he was during the blackout:present"));
  assert.ok(labels("ingrid").includes("The basement at ten to nine:present"));
  assert.ok(labels("tomas").includes("Reassure him:ask"));
  assert.ok(labels("tomas").includes("Where he was at ten to nine:locked"));
});

test("guided topics: a clicked topic opens exactly what the rules allow, with no model", () => {
  const e = night();
  // Locked: clicking it asks the plain question and earns a tell, nothing more.
  let t = e.topicGate("dieter", "f_dieter_absent")!;
  let out = e.resolveTurn("dieter", t.question, t.gate);
  assert.equal(out.opened.length, 0);
  assert.ok(out.tell);
  // A topic lock opens when clicked.
  t = e.topicGate("margaux", "f_margaux_badge")!;
  e.resolveTurn("margaux", t.question, t.gate);
  assert.ok(e.holds("c6_door_log"));
  // With the evidence in hand the same topic presents it and breaks him.
  t = e.topicGate("dieter", "f_dieter_absent")!;
  assert.deepEqual(t.gate.presented, ["c6_door_log"]);
  out = e.resolveTurn("dieter", t.question, t.gate);
  assert.deepEqual(out.opened.map((f) => f.id), ["f_dieter_absent"]);
  assert.ok(!e.topics("dieter").some((x) => x.id === "f_dieter_absent"), "an answered topic disappears");
  // Tomás: reassure, then ask.
  t = e.topicGate("tomas", "rapport")!;
  e.resolveTurn("tomas", t.question, t.gate);
  t = e.topicGate("tomas", "f_tomas_sighting")!;
  e.resolveTurn("tomas", t.question, t.gate);
  assert.ok(e.holds("c5_tomas_sighting"));
});

test("the whole case can be solved from guided topics and searches alone", () => {
  const e = night();
  const click = (id: Parameters<typeof e.topicGate>[0], topic: string) => {
    const t = e.topicGate(id, topic)!;
    e.resolveTurn(id, t.question, t.gate);
    e.remember(id, t.question, "(reply)");
  };
  click("dieter", "f_dieter_sensor");
  click("dieter", "f_dieter_grid");
  click("margaux", "f_margaux_intake");
  click("margaux", "f_margaux_solo");
  click("tomas", "rapport");
  click("tomas", "f_tomas_sighting");
  e.search("basement");
  e.search("coat_check");
  e.search("bar3");
  e.search("pedestal");
  assert.equal(e.proofsHeld, 7, "all seven proofs are in hand");
  assert.ok(e.has("stone_recovered"));
  assert.ok(e.minutesLeft > 120, "with plenty of the night left");
  assert.equal(e.public().transcripts.dieter.length, 2, "every exchange is kept");
  assert.equal(e.lead(), "You have enough, boss. Who was alone with the stone when the weight changed?");
});

test("what the browser is sent never contains a locked fact or the solution", () => {
  const e = night();
  e.resolveTurn("dieter", "hello", gate());
  const sent = JSON.stringify(e.public());
  for (const s of truth.suspects) for (const f of s.facts) assert.ok(!sent.includes(f.text), `${f.id} leaked to the browser`);
  assert.ok(!sent.includes(truth.solution.how));
});
