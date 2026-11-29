// The default (short) case: it says what you are looking for, and it can be solved in a handful of steps.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Engine } from "../server/engine.ts";
import { loadTruth } from "../server/truth.ts";
import type { SuspectId } from "../shared/types.ts";

const truth = loadTruth();

function night() {
  const e = new Engine(truth);
  e.state.phase = "investigation";
  return e;
}
function click(e: Engine, id: SuspectId, topic: string) {
  const t = e.topicGate(id, topic);
  assert.ok(t, `${id} has no topic ${topic}`);
  const out = e.resolveTurn(id, t.question, t.gate);
  e.remember(id, t.question, "(reply)");
  return out;
}

test("the case says what the story is and what you are looking for", () => {
  const view = night().public();
  assert.match(view.about, /swapped/);
  assert.match(view.about, /ring the bell/i);
  assert.equal(view.goals.length, 5);
  assert.equal(view.goals.filter((g) => g.current).length, 1);
  assert.equal(view.goals[0].current, true);
  assert.ok(view.goals[0].how, "the current question says how to go about it");
  assert.ok(view.goals.every((g) => g.answer === null), "no answer is shown before it is earned");
});

test("every clue in the short case can be reached", () => {
  const given = new Set<string>(["c12_ice_bucket"]);
  for (const s of truth.suspects) for (const f of s.facts) if (f.adds.clue) given.add(f.adds.clue);
  for (const p of truth.places) for (const c of p.finds) given.add(c);
  for (const c of truth.clues) assert.ok(given.has(c.id), `nothing gives ${c.id}`);
  const clues = new Set(truth.clues.map((c) => c.id));
  for (const s of truth.suspects) {
    for (const f of s.facts) {
      for (const lock of [f.locks, ...(f.alt_locks ?? [])].flat()) {
        if (lock.type === "evidence" || lock.type === "holds") for (const c of lock.needs) assert.ok(clues.has(c), `${f.id} needs unknown ${c}`);
      }
    }
  }
});

test("only Ingrid has anything to hide: nobody else needs proof or reassurance", () => {
  for (const s of truth.suspects.filter((x) => x.id !== "ingrid")) {
    for (const f of s.facts) assert.ok(f.locks.every((l) => l.type === "topic"), `${f.id} should open on a plain question`);
  }
});

test("the short case is solved in five steps, and the checklist fills in as you go", () => {
  const e = night();
  const answered = () => e.goals().filter((g) => g.done).map((g) => g.id);
  click(e, "dieter", "f_dieter_sensor");
  assert.deepEqual(answered(), ["g_blackout"]);
  click(e, "margaux", "f_margaux_intake");
  click(e, "margaux", "f_margaux_solo");
  assert.deepEqual(answered(), ["g_blackout", "g_when", "g_who"]);
  assert.equal(e.goals().find((g) => g.current)?.id, "g_where");
  click(e, "tomas", "f_tomas_ice");
  assert.ok(e.visiblePlaces().includes("bar3"));
  assert.deepEqual(e.search("bar3").found, ["c12_ice_bucket"]);
  assert.deepEqual(answered(), ["g_blackout", "g_when", "g_who", "g_where"]);
  assert.equal(e.goals().find((g) => g.current)?.id, "g_accuse");
  assert.equal(e.clock, "01:30", "five steps take one hour of the night");
  const r = e.conclude("ingrid", ["c1_sensor_log", "c2_scale_log", "c12_ice_bucket"], { timing_right: true, method_right: true, says_blackout: false, epilogue: "", accused_line: "" });
  assert.equal(r.ending, "case_closed");
});

test("the questions can be answered in any order", () => {
  const e = night();
  click(e, "tomas", "f_tomas_ice");
  e.search("bar3");
  assert.deepEqual(e.goals().filter((g) => g.done).map((g) => g.id), ["g_where"]);
  assert.equal(e.goals().find((g) => g.current)?.id, "g_blackout");
});

test("Ingrid's topics appear only once you hold something to put to her", () => {
  const e = night();
  assert.ok(!e.topics("ingrid").some((t) => t.state !== "ask"));
  click(e, "margaux", "f_margaux_intake");
  const t = e.topics("ingrid").find((x) => x.id === "f_ingrid_calibration");
  assert.equal(t?.state, "present");
  const out = click(e, "ingrid", "f_ingrid_calibration");
  assert.equal(out.opened[0].kind, "claim", "she explains it away: it is recorded as a claim, not a confession");
});

test("what the browser is sent never contains a locked fact or the solution", () => {
  const e = night();
  click(e, "dieter", "f_dieter_sensor");
  const sent = JSON.stringify(e.public());
  for (const s of truth.suspects) for (const f of s.facts) if (!e.state.revealed.includes(f.id)) assert.ok(!sent.includes(f.text), `${f.id} leaked`);
  assert.ok(!sent.includes(truth.solution.how));
  assert.ok(!sent.includes("In the ice bucket Ingrid ordered"), "an unearned answer leaked");
});
