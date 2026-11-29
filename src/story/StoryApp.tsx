// Story mode: a mystery written by Gemini before the game starts, played across connected
// rooms like a 2000s adventure game. The overlay owns the keyboard and the microphone and
// shows the case file and objectives, the map, the inventory, the dialogue window, the
// sidekick on the radio, and (in a whodunit) the accusation. Voice is the main input: hold
// Space next to someone and speak. Typing is the fallback.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ActResult, SavedStory, ScenarioArchetype, StoryView } from "../../shared/story";
import { artKey } from "../../shared/story";
import { api, speechStream } from "../api";
import { hush, micLevel, micReady, murmur, openMic, say, setMuted, setTtsBase, sfx, startRecording, stopRecording } from "../audio";
import { bus, controls } from "../bus";
import { MiniMap } from "./MiniMap";
import { Notebook } from "./Notebook";
import { Icon, OBJECTIVE_ICON } from "./icons";
import { Room, startRoom } from "./Room";
import type { RoomNear } from "./Room";
import { artUrl, listenStory, storyApi } from "./storyApi";
import type { StoryBoot } from "./storyApi";
import "./story.css";

type Screen = "loading" | "title" | "writing" | "intro" | "play" | "end";

// Shown while Gemini writes the story, one at a time.
const TIPS = [
  "Hold Space next to someone and just talk. Ask about anything that looks odd.",
  "Everything people tell you, every code and every hint goes into the case notebook on the left.",
  "Doors can be locked. The notebook remembers what each one needs.",
  "Pick an item in your inventory, then press E next to something to use it there.",
  "Show people what you've found, or quote what someone else told you. Lies come apart that way.",
  "Click a room you've visited on the map to go straight back there.",
  "Stuck? Press H and your partner will point you somewhere useful.",
  "In a whodunit you only get two accusations. Be sure.",
];

interface Turn {
  id: number;
  q: string;
  a: string;
}

const typing = () => {
  const el = document.activeElement;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA");
};

function Bar({ done, total }: { done: number; total: number }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className="sm-bar" aria-label={`${done} of ${total}`}>
      <div className="sm-bar-fill" style={{ width: `${pct}%` }} />
      <span>{done} / {total}</span>
    </div>
  );
}

// An item's picture, or a speech mark for a statement someone made.
function ItemIcon({ id, kind, versions }: { id: string; kind: string; versions: Record<string, string> }) {
  if (kind === "testimony") return <span className="sm-testimony" aria-hidden>❝</span>;
  return <img src={artUrl(artKey.item(id), versions[artKey.item(id)])} alt="" />;
}

export function StoryApp() {
  const [screen, setScreen] = useState<Screen>("loading");
  const [view, setView] = useState<StoryView | null>(null);
  const [saved, setSaved] = useState<SavedStory[]>([]);
  const [archetypes, setArchetypes] = useState<StoryBoot["archetypes"]>([]);
  const [missing, setMissing] = useState<string[]>([]);
  const [doorWaitMs, setDoorWaitMs] = useState(20000);
  const [theme, setTheme] = useState("");
  const [archetype, setArchetype] = useState<ScenarioArchetype | null>(null);
  const [error, setError] = useState("");
  const [near, setNear] = useState<RoomNear>(null);
  const [talk, setTalk] = useState<string | null>(null);
  const [turn, setTurn] = useState<Turn | null>(null);
  const [typed, setTyped] = useState("");
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [side, setSide] = useState("");
  const [toast, setToast] = useState("");
  const [card, setCard] = useState<{ name: string; blurb: string } | null>(null);
  const [travel, setTravel] = useState<{ kind: "move" | "travel"; id: string; to: string; since: number } | null>(null);
  const [now, setNow] = useState(Date.now());
  const [introDone, setIntroDone] = useState(false);
  const [muted, setMute] = useState(false);
  const [level, setLevel] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [roomReady, setRoomReady] = useState(false);
  const [playerAt, setPlayerAt] = useState<{ x: number; y: number } | null>(null);
  const [receivedAt, setReceivedAt] = useState(Date.now());
  const [selected, setSelected] = useState<string | null>(null);
  const [inspect, setInspect] = useState<string | null>(null);
  const [reading, setReading] = useState<{ title: string; text: string } | null>(null);
  const [codeAsk, setCodeAsk] = useState<{ prop: string; prompt: string; value: string } | null>(null);
  const [interlude, setInterlude] = useState<{ room: string; lines: string[]; i: number; done: boolean } | null>(null);
  const [tip, setTip] = useState(0);
  const [railTab, setRailTab] = useState<"objectives" | "notebook" | "map">("map");
  const [seenJournal, setSeenJournal] = useState(0);
  const [accusing, setAccusing] = useState<{ who: string | null; evidence: string[]; verdict: string | null } | null>(null);

  const room = useRef<Room | null>(null);
  const holder = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const shownRoom = useRef("");
  const seenRooms = useRef(new Set<string>());
  const lastPassage = useRef<string | null>(null);
  const turnId = useRef(0);
  const thinking = useRef<(() => void) | null>(null);
  const streaming = useRef<ReturnType<typeof speechStream> | null>(null);
  const moving = useRef(false);
  const introRun = useRef(0);
  const waitRun = useRef(0);
  const live = useRef({ screen, view, near, talk, busy, listening, travel, typed, selected, codeAsk, accusing, reading, inspect });
  live.current = { screen, view, near, talk, busy, listening, travel, typed, selected, codeAsk, accusing, reading, inspect };

  const flash = useCallback((text: string) => {
    setToast(text);
    window.setTimeout(() => setToast((t) => (t === text ? "" : t)), 4200);
  }, []);

  const sidekick = useCallback((text: string) => {
    return say("sidekick", text, { onStart: () => setSide(text), onEnd: () => setSide((t) => (t === text ? "" : t)) });
  }, []);

  // Every new view from the server: art versions and objectives go straight to the room.
  const apply = useCallback((v: StoryView) => {
    setView(v);
    setReceivedAt(Date.now());
    const r = room.current;
    if (r && r.room && r.room.id === v.room) {
      void r.setArt(v.art.versions);
      r.setObjectives(v.objectives);
      const pr = v.story?.rooms.find((x) => x.id === v.room);
      if (pr) r.setDoors(pr.doors);
    }
    if (v.phase === "won" || v.phase === "lost") setAccusing((a) => (a ? { ...a, verdict: v.story?.endingText ?? null } : a));
  }, []);

  // ---------- boot ----------

  useEffect(() => {
    setTtsBase("/api/story/tts");
    const game = startRoom(holder.current!);
    const offs = [
      bus.on("room-ready", (r: Room) => {
        room.current = r;
        setRoomReady(true);
        (window as unknown as { __story: unknown }).__story = { room: r, controls };
      }),
      bus.on("room-near", (n: RoomNear) => setNear(n)),
      bus.on("room-player", (p: { x: number; y: number }) => setPlayerAt(p)),
      bus.on("room-door", (passage: string) => void goThrough(passage, false)),
      bus.on("footstep", (s: string) => sfx.footstep(s)),
    ];
    let stop = () => {};
    storyApi.boot().then((b) => {
      setSaved(b.saved);
      setArchetypes(b.archetypes);
      setMissing(b.missingKeys);
      setDoorWaitMs(b.doorWaitMs);
      setView(b.view);
      const p = b.view.phase;
      setScreen(p === "play" ? "play" : p === "intro" ? "intro" : p === "writing" ? "writing" : p === "won" || p === "lost" ? "end" : "title");
      stop = listenStory((v) => apply(v));
    }).catch((e) => setError(`Could not reach the game server: ${e.message}. Start it with "npm run dev".`));
    const meter = window.setInterval(() => setLevel(micLevel), 80);
    const clock = window.setInterval(() => setNow(Date.now()), 250);
    return () => {
      offs.forEach((off) => off());
      stop();
      clearInterval(meter);
      clearInterval(clock);
      game.destroy(true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apply]);

  // The server moves the phase on by itself once the story is written.
  useEffect(() => {
    if (!view) return;
    if (screen === "writing" && view.phase === "intro") setScreen("intro");
    if (screen === "title" && view.phase === "writing") setScreen("writing");
  }, [view, screen]);

  useEffect(() => {
    if (screen !== "writing") return;
    const t0 = Date.now();
    setElapsed(0);
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - t0) / 1000)), 500);
    setTip(Math.floor(Math.random() * TIPS.length));
    const tips = window.setInterval(() => setTip((t) => (t + 1) % TIPS.length), 5500);
    return () => {
      clearInterval(timer);
      clearInterval(tips);
    };
  }, [screen]);

  // The intro: the sidekick reads the opening while F13 draws the first room.
  useEffect(() => {
    if (screen !== "intro" || !view?.story) return;
    setIntroDone(false);
    const token = ++introRun.current;
    (async () => {
      const st = view.story!;
      for (const line of st.intro) {
        if (introRun.current !== token) return;
        await sidekick(line);
      }
      if (introRun.current !== token) return;
      setIntroDone(true);
      // While the first room is still being drawn, the backstory fills the time.
      for (const line of st.background) {
        if (introRun.current !== token || live.current.view?.art.rooms[st.start]?.ready) return;
        await sidekick(line);
      }
    })();
    return () => {
      introRun.current++;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen, view?.story?.id]);

  // Entering a room: fade, a title card the first time, and the sidekick's first words.
  useEffect(() => {
    const r = room.current;
    if (screen !== "play" || !view?.story || !r || !roomReady) return;
    if (shownRoom.current === view.room) return;
    shownRoom.current = view.room;
    const pr = view.story.rooms.find((x) => x.id === view.room);
    if (!pr) return;
    setTalk(null);
    setTurn(null);
    hush();
    void r.enterRoom(pr, view.art.versions, view.objectives, lastPassage.current, view.story.theme.accent);
    lastPassage.current = null;
    if (!seenRooms.current.has(pr.id)) {
      seenRooms.current.add(pr.id);
      setCard({ name: pr.name, blurb: pr.blurb });
      window.setTimeout(() => setCard(null), 2400);
      void sidekick(pr.intro);
    } else flash(pr.name);
  }, [screen, view, sidekick, roomReady, flash]);

  // The intro shows the map filling in; play opens on what to do.
  useEffect(() => {
    if (screen === "intro") setRailTab("map");
    if (screen === "play") setRailTab("objectives");
    if (screen === "end") setRailTab("notebook");
  }, [screen]);

  // Reading the notebook clears its count of new entries.
  useEffect(() => {
    if (railTab === "notebook" && view) setSeenJournal(view.journal.length);
  }, [railTab, view]);

  // The world stands still while something is open on top of it.
  useEffect(() => {
    controls.frozen = screen !== "play" || !!travel || !!card || !!codeAsk || !!accusing || !!inspect;
    if (controls.frozen) controls.dx = controls.dy = 0;
  }, [screen, travel, card, codeAsk, accusing, inspect]);

  // Walking away ends a conversation.
  useEffect(() => {
    if (talk && !(near?.type === "character" && near.id === talk) && !busy && !listening) {
      setTalk(null);
      setTurn(null);
      hush();
    }
  }, [near, talk, busy, listening]);

  // Waiting at a door: go through when the room ahead is drawn, or when the wait is up.
  useEffect(() => {
    if (!travel || !view) return;
    if (interlude && !interlude.done) return;
    if (view.art.rooms[travel.to]?.ready || now - travel.since > doorWaitMs) {
      if (travel.kind === "move") void goThrough(travel.id, true);
      else void travelTo(travel.id, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [travel, view, now]);

  // The end: let the last words finish, then the ending screen.
  useEffect(() => {
    if (screen !== "play" || (view?.phase !== "won" && view?.phase !== "lost")) return;
    const since = Date.now();
    const timer = window.setInterval(() => {
      if (!live.current.busy && (!side || Date.now() - since > 9000)) {
        clearInterval(timer);
        setTalk(null);
        setAccusing(null);
        setScreen("end");
        if (view.phase === "won") {
          sfx.bell();
          if (view.story?.finale) void sidekick(view.story.finale);
        }
      }
    }, 400);
    return () => clearInterval(timer);
  }, [screen, view?.phase, side, view?.story?.finale, sidekick]);

  // A document or discovery stays up for a while, then folds away.
  useEffect(() => {
    if (!reading) return;
    const timer = window.setTimeout(() => setReading(null), 9000 + reading.text.length * 30);
    return () => clearTimeout(timer);
  }, [reading]);

  // The theme of the run becomes the HUD's colours.
  const t = view?.story?.theme;
  const themeStyle = t
    ? ({ "--accent": t.accent, "--accent2": t.accent2, "--panel-tint": t.panel, "--ink": t.ink } as React.CSSProperties)
    : undefined;

  // ---------- actions ----------

  async function create() {
    hush();
    setError("");
    void openMic();
    try {
      shownRoom.current = "";
      seenRooms.current.clear();
      const r = await storyApi.create(theme, archetype);
      apply(r.view);
      setScreen("writing");
    } catch (e) {
      flash((e as Error).message);
    }
  }

  async function replay(id: string) {
    hush();
    void openMic();
    shownRoom.current = "";
    seenRooms.current.clear();
    try {
      const r = await storyApi.replay(id);
      apply(r.view);
      setScreen("intro");
    } catch (e) {
      flash((e as Error).message);
    }
  }

  async function begin() {
    introRun.current++;
    hush();
    void openMic();
    const r = await storyApi.begin();
    apply(r.view);
    setScreen("play");
  }

  // While a room is being drawn, the sidekick tells its story: its lore, then who is in there.
  async function narrateWait(to: string) {
    const token = ++waitRun.current;
    // Whatever the sidekick was saying about this room stops: the next room's story starts now.
    hush();
    const st = live.current.view?.story;
    const room = st?.rooms.find((r) => r.id === to);
    if (!st || !room) return;
    const people = room.characters.map((c) => `${c.name}, ${c.role}, will be in there.`);
    const lines = [`While it takes shape, here's what I know about ${room.name}.`, ...(room.lore.length ? room.lore : [room.blurb]), ...people].filter(Boolean);
    setInterlude({ room: to, lines, i: -1, done: false });
    for (let i = 0; i < lines.length; i++) {
      if (waitRun.current !== token) return;
      // Ready already: stop at the end of the line being told.
      if (i > 0 && live.current.view?.art.rooms[to]?.ready) break;
      setInterlude((x) => (x && x.room === to ? { ...x, i } : x));
      await sidekick(lines[i]);
    }
    if (waitRun.current !== token) return;
    setInterlude((x) => (x && x.room === to ? { ...x, done: true } : x));
    // The countdown to going in anyway starts once the stories run out.
    setTravel((t) => (t ? { ...t, since: Date.now() } : t));
  }

  function endWait() {
    waitRun.current++;
    setInterlude(null);
    setTravel(null);
  }

  async function goThrough(passage: string, force: boolean) {
    if (moving.current) return;
    moving.current = true;
    try {
      const r = await storyApi.move(passage, force);
      if (r.waiting && r.to) {
        if (!live.current.travel) {
          setTravel({ kind: "move", id: passage, to: r.to, since: Date.now() });
          void narrateWait(r.to);
        }
      } else if (!r.ok) {
        if (r.text) flash(r.text);
      } else {
        endWait();
        lastPassage.current = passage;
        sfx.chime();
        apply(r.view);
      }
    } catch (e) {
      flash((e as Error).message);
      setTravel(null);
    }
    moving.current = false;
  }

  async function travelTo(roomId: string, force: boolean) {
    if (moving.current || live.current.screen !== "play") return;
    moving.current = true;
    try {
      const r = await storyApi.travel(roomId, force);
      if (r.waiting && r.to) {
        setTravel({ kind: "travel", id: roomId, to: r.to, since: Date.now() });
        void narrateWait(r.to);
      } else if (!r.ok) flash(r.text ?? "Can't get there right now.");
      else {
        endWait();
        apply(r.view);
      }
    } catch (e) {
      flash((e as Error).message);
    }
    moving.current = false;
  }

  // What came back from touching, using or unlocking something.
  function handleAct(r: ActResult, title: string) {
    apply(r.view);
    if (r.needsCode) {
      setCodeAsk({ ...r.needsCode, value: "" });
      return;
    }
    if (r.found.length) {
      sfx.chime();
      const it = r.view.inventory.find((i) => i.id === r.found[0]);
      if (it && it.kind !== "testimony") room.current?.popItem(artKey.item(it.id), r.view.art.versions[artKey.item(it.id)]);
      flash(`Added to your bag: ${r.found.map((f) => r.view.inventory.find((i) => i.id === f)?.name).join(", ")}`);
    } else if (!r.ok) sfx.blip();
    if (r.reveals) setReading({ title, text: r.reveals });
    for (const line of r.lines) void sidekick(line);
  }

  async function interact(prop: string) {
    if (live.current.busy) return;
    const c = live.current;
    const name = c.view?.story?.rooms.find((x) => x.id === c.view!.room)?.props.find((p) => p.id === prop)?.name ?? "";
    setBusy(true);
    try {
      if (c.selected) {
        const r = await storyApi.use(c.selected, prop);
        setSelected(null);
        handleAct(r, name);
      } else handleAct(await storyApi.interact(prop), name);
    } catch (e) {
      flash((e as Error).message);
    }
    setBusy(false);
  }

  async function submitCode() {
    const c = live.current.codeAsk;
    if (!c || !c.value.trim()) return;
    setCodeAsk(null);
    try {
      handleAct(await storyApi.code(c.prop, c.value), "");
    } catch (e) {
      flash((e as Error).message);
    }
  }

  async function accuse() {
    const a = live.current.accusing;
    if (!a?.who) return;
    setBusy(true);
    try {
      const r = await storyApi.accuse(a.who, a.evidence);
      if (!r.ok) {
        flash(r.text);
        setAccusing({ ...a, verdict: null });
      } else if (r.correct) {
        sfx.bell();
        void say(a.who, r.text, {});
        setAccusing({ ...a, verdict: r.text });
      } else {
        sfx.ping(false);
        void sidekick(r.text);
        setAccusing(r.view.phase === "lost" ? { ...a, verdict: r.text } : null);
      }
      apply(r.view);
    } catch (e) {
      flash((e as Error).message);
    }
    setBusy(false);
  }

  async function ask(text: string, picked: string[] = []) {
    const who = live.current.talk;
    if (!who || live.current.busy) return;
    const mine = ++turnId.current;
    setBusy(true);
    live.current.busy = true;
    setTurn({ id: mine, q: text || "(you hold it out)", a: "" });
    setTyped("");
    setSelected(null);
    hush();
    sfx.breath();
    thinking.current = murmur(who, "Hmm.");
    let said = "";
    const spoken: Promise<void>[] = [];
    try {
      await storyApi.ask(who, text, picked, (m) => {
        if (m.type === "heard") setTurn((x) => (x?.id === mine ? { ...x, q: m.text } : x));
        else if (m.type === "sentence") {
          spoken.push(say(m.who, m.text, {
            onStart: () => {
              thinking.current?.();
              said = said ? `${said} ${m.text}` : m.text;
              setTurn((x) => (x?.id === mine ? { ...x, a: said } : x));
            },
          }));
        } else if (m.type === "found") {
          const items = m.items;
          void Promise.all(spoken).then(() => {
            sfx.chime();
            const inv = live.current.view?.inventory ?? [];
            flash(`Noted: ${items.map((f) => inv.find((i) => i.id === f)?.name ?? "a clue").join(", ")}`);
          });
        } else if (m.type === "sidekick") {
          const line = m.text;
          void Promise.all(spoken).then(() => void sidekick(line));
        } else if (m.type === "state") apply(m.view);
        else if (m.type === "error") flash(m.message);
      });
    } catch (e) {
      flash((e as Error).message);
    }
    thinking.current?.();
    setBusy(false);
    live.current.busy = false;
    void Promise.all(spoken).then(() => setTurn((x) => (x?.id === mine ? null : x)));
  }

  async function hint() {
    try {
      void sidekick((await storyApi.hint()).line);
    } catch (e) {
      flash((e as Error).message);
    }
  }

  // ---------- push-to-talk ----------

  function talkDown() {
    const c = live.current;
    if (c.screen !== "play" || c.travel || c.listening) return;
    if (c.busy) {
      hush();
      return;
    }
    if (!c.accusing && !c.codeAsk && !c.talk) {
      if (c.near?.type !== "character") {
        flash("Walk up to someone to talk to them.");
        return;
      }
      setTalk(c.near.id);
      live.current.talk = c.near.id;
      setTurn(null);
    }
    hush();
    if (!micReady()) {
      flash("No microphone yet. Allow it in the browser, or type instead (E).");
      void openMic();
      return;
    }
    const stream = speechStream();
    streaming.current = stream;
    startRecording(stream.push);
    setListening(true);
  }

  async function talkUp() {
    const c = live.current;
    if (!c.listening) return;
    setListening(false);
    const wav = stopRecording();
    const stream = streaming.current;
    streaming.current = null;
    if (!wav) {
      void stream?.finish();
      flash("Didn't hear anything. Hold Space while you speak.");
      return;
    }
    setBusy(true);
    live.current.busy = true;
    let text = "";
    try {
      const streamed = stream ? await stream.finish() : null;
      text = streamed ?? (await api.transcribe(wav));
    } catch (e) {
      flash((e as Error).message);
    }
    setBusy(false);
    live.current.busy = false;
    if (!text.trim()) return void flash("Didn't catch that.");
    // Spoken into the accusation: pick the suspect named.
    if (c.accusing) {
      const lower = text.toLowerCase();
      const hit = c.view?.story?.suspects?.find((s) => s.name.toLowerCase().split(/\s+/).some((part) => part.length > 2 && lower.includes(part)));
      if (hit) setAccusing({ ...c.accusing, who: hit.id });
      else flash(`Heard "${text}". Say one of the suspects' names.`);
      return;
    }
    // Spoken into a code prompt: the words become the code.
    if (c.codeAsk) {
      setCodeAsk({ ...c.codeAsk, value: text.replace(/[.,!?]/g, "") });
      return;
    }
    void ask(text);
  }

  function interactNear() {
    const c = live.current;
    if (c.screen !== "play" || !c.near || c.busy) return;
    if (c.near.type === "prop") void interact(c.near.id);
    else if (c.near.type === "door") {
      const door = c.view?.story?.rooms.find((x) => x.id === c.view!.room)?.doors.find((d) => d.passage === c.near!.id);
      if (door?.open) void goThrough(door.passage, false);
      else if (door) void goThrough(door.passage, false);
    } else {
      setTalk(c.near.id);
      window.setTimeout(() => input.current?.focus(), 30);
    }
  }

  function closeOverlays() {
    setReading(null);
    setInspect(null);
    setCodeAsk(null);
    setAccusing((a) => (a?.verdict ? a : null));
    setSelected(null);
    setTalk(null);
    setTurn(null);
    hush();
  }

  function toTitle() {
    hush();
    setTalk(null);
    setTurn(null);
    setTravel(null);
    setAccusing(null);
    setReading(null);
    setScreen("title");
    void storyApi.boot().then((b) => setSaved(b.saved));
  }

  // ---------- keyboard ----------

  useEffect(() => {
    const held = new Set<string>();
    const move = () => {
      controls.dx = (held.has("right") ? 1 : 0) - (held.has("left") ? 1 : 0);
      controls.dy = (held.has("down") ? 1 : 0) - (held.has("up") ? 1 : 0);
    };
    const dir = (k: string) =>
      ({ arrowleft: "left", a: "left", arrowright: "right", d: "right", arrowup: "up", w: "up", arrowdown: "down", s: "down" })[k];
    const down = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      const c = live.current;
      if (typing()) {
        if (k === "escape") (document.activeElement as HTMLElement).blur();
        return;
      }
      if (c.screen === "title" && k === "enter") return void create();
      if (c.screen === "intro" && k === "enter") return void begin();
      if (c.screen === "end" && k === "enter") return void toTitle();
      if (c.screen !== "play") return;
      const d = dir(k);
      if (d && !c.accusing && !c.codeAsk) {
        held.add(d);
        move();
        e.preventDefault();
        return;
      }
      if (k === " ") {
        e.preventDefault();
        if (!e.repeat) talkDown();
      } else if (k === "e" || k === "enter") {
        if (c.reading) setReading(null);
        else interactNear();
      } else if (k === "h") void hint();
      else if (k === "m") setMute((m) => !m);
      else if (k === "escape") closeOverlays();
      else if (k === "q") toTitle();
      else if (/^[1-9]$/.test(k)) {
        const it = c.view?.inventory[Number(k) - 1];
        if (it) setSelected((s) => (s === it.id ? null : it.id));
      }
    };
    const up = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      const d = dir(k);
      if (d) {
        held.delete(d);
        move();
      }
      if (k === " ") void talkUp();
    };
    const blur = () => {
      held.clear();
      move();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme, archetype]);

  useEffect(() => setMuted(muted), [muted]);

  // ---------- rendering ----------

  const story = view?.story;
  const pr = story?.rooms.find((x) => x.id === view!.room);
  const versions = view?.art.versions ?? {};
  const talkingTo = talk ? pr?.characters.find((c) => c.id === talk) ?? null : null;
  const fullHistory = talk ? view?.transcript[talk] ?? [] : [];
  const history = turn && fullHistory.at(-1)?.q === turn.q ? fullHistory.slice(0, -1) : fullHistory;
  const objectives = view?.objectives ?? [];
  const suggestion = talkingTo ? objectives.find((o) => o.who === talkingTo.id && o.suggestion) : undefined;
  const startArt = view && story ? view.art.rooms[story.start] : undefined;
  const introArt = view && startArt ? { done: startArt.done + view.art.common.done, total: startArt.total + view.art.common.total } : null;
  const railOn = !!story && (screen === "intro" || screen === "play" || screen === "end");
  const selItem = view?.inventory.find((i) => i.id === selected);
  const nearProp = near?.type === "prop" ? pr?.props.find((p) => p.id === near.id) : undefined;
  const nearDoor = near?.type === "door" ? pr?.doors.find((d) => d.passage === near.id) : undefined;
  const inspected = view?.inventory.find((i) => i.id === inspect);
  const travelTarget = travel ? story?.rooms.find((r) => r.id === travel.to) : undefined;

  return (
    <div className={`sm-root ${railOn ? "sm-railed" : ""}`} style={themeStyle} data-surface={t?.surface ?? "steel"}>
      <div className={`sm-stage ${screen === "play" || screen === "end" ? "" : "sm-hidden"}`} ref={holder} />

      {error && <div className="sm-error">{error}</div>}

      {screen === "loading" && !error && <div className="sm-center"><p className="sm-pulse">Loading…</p></div>}

      {screen === "title" && (
        <div className="sm-center sm-title">
          <p className="sm-kicker">A new mystery, written for you every time</p>
          <h1>Pocket Mysteries</h1>
          <div className="sm-panel sm-setup">
            <p className="sm-label">Scenario</p>
            <div className="sm-chips">
              <button className={`sm-chip ${archetype === null ? "on" : ""}`} onClick={() => setArchetype(null)}>Surprise me</button>
              {archetypes.map((a) => (
                <button key={a.id} className={`sm-chip ${archetype === a.id ? "on" : ""}`} onClick={() => setArchetype(a.id)} title={a.blurb}>{a.label}</button>
              ))}
            </div>
            <label className="sm-field">
              <span className="sm-label">Setting or premise (optional)</span>
              <input value={theme} placeholder="e.g. a stolen star chart aboard an orbital observatory" onChange={(e) => setTheme(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void create()} />
            </label>
            <button className="sm-btn sm-primary sm-big" onClick={() => void create()}>New Adventure</button>
          </div>
          {saved.length > 0 && (
            <div className="sm-saved">
              <p className="sm-label">Play again</p>
              {saved.slice(0, 5).map((s) => (
                <button key={s.id} className="sm-link" onClick={() => void replay(s.id)}>
                  {s.title} <small>{archetypes.find((a) => a.id === s.archetype)?.label}{s.drawn ? " · fully drawn" : ""}</small>
                </button>
              ))}
            </div>
          )}
          {missing.length > 0 && <p className="sm-warn">Missing keys in .env: {missing.join(", ")}</p>}
          <a className="sm-classic" href="/?classic">Classic case: Four Minutes Dark →</a>
        </div>
      )}

      {screen === "writing" && (
        <div className="sm-center">
          <div className="sm-panel sm-writing">
            <div className="sm-spinner" />
            <h2>Writing your mystery…</h2>
            <p className="sm-sub">Gemini is building the world, the people and a puzzle that spans the rooms, then the game checks it can be solved. ({elapsed} s)</p>
            <div className="sm-tip" key={tip}>
              <span className="sm-label">Tip</span>
              <p>{TIPS[tip]}</p>
            </div>
          </div>
        </div>
      )}

      {railOn && view && story && (
        <aside className="sm-rail gk">
          <div className="gk-profile">
            <div className="gk-hex"><img src={artUrl("player", versions.player)} alt="" /></div>
            <div className="gk-profile-text">
              <h3 className="gk-title">{story.title}</h3>
              <div className="gk-rank">
                <span className="gk-rank-label">{story.archetypeLabel}</span>
                <span className="gk-rank-num" title="Rooms visited">{view.visited.length}/{story.rooms.length}</span>
              </div>
            </div>
          </div>

          <div className="gk-stats">
            <div className="gk-stat" title="Pictures F13 has drawn">
              <Icon name="bolt" size={26} className="gk-ic-bolt" />
              <span>{view.art.items.filter((i) => i.status === "done" || i.status === "failed").length}/{view.art.items.length}</span>
            </div>
            <div className="gk-stat" title="Items and statements collected">
              <Icon name="gem" size={26} className="gk-ic-gem" />
              <span>{view.inventory.length}</span>
              {screen === "play" && <button className="gk-plus" onClick={() => void hint()} title="Ask for a hint (H)">+</button>}
            </div>
          </div>

          <p className="gk-goal">{story.goal}</p>

          <div className="gk-tabs" role="tablist">
            {(["objectives", "notebook", "map"] as const).map((tab) => {
              const unseen = tab === "notebook" ? view.journal.length - seenJournal : 0;
              return (
                <button key={tab} role="tab" aria-selected={railTab === tab} className={`gk-tab ${railTab === tab ? "on" : ""}`} onClick={() => setRailTab(tab)}>
                  {tab === "objectives" ? "Goals" : tab === "notebook" ? "Notes" : "Map"}
                  {unseen > 0 && railTab !== tab && <span className="gk-count">{unseen}</span>}
                </button>
              );
            })}
          </div>

          <div className="gk-tabbody">
            {railTab === "objectives" && (
              <div className="gk-objectives">
                {screen !== "play" && <p className="gk-empty">{screen === "intro" ? "Your goals appear once you begin." : "The case is closed."}</p>}
                {screen === "play" && objectives.filter((o) => o.kind !== "accuse").slice(0, 5).map((o) => (
                  <div key={o.id} className={`gk-obj ${o.here ? "here" : ""}`}>
                    <div className="gk-obj-ic"><Icon name={OBJECTIVE_ICON[o.kind] ?? "target"} size={22} /></div>
                    <div className="gk-obj-body">
                      <b>{o.text}</b>
                      <small>{o.kind === "code" && o.prompt ? o.prompt : o.goal}</small>
                      <span className={`gk-chip ${o.here ? "gk-chip-green" : "gk-chip-blue"}`}>{o.here ? "In this room" : `Go to ${o.roomName}`}</span>
                    </div>
                  </div>
                ))}
                {screen === "play" && objectives.length === 0 && !story.canAccuse && <p className="gk-empty">Look around: talk to people, examine things.</p>}
                {screen === "play" && story.suspects && (
                  <button className={`gk-btn gk-wide ${story.canAccuse ? "gk-yellow gk-pulse" : "gk-grey"}`} disabled={!story.canAccuse} onClick={() => setAccusing({ who: null, evidence: [], verdict: null })}>
                    <Icon name="gavel" size={20} /> {story.canAccuse ? "Accuse" : "Find more proof"}
                  </button>
                )}
              </div>
            )}
            {railTab === "notebook" && <Notebook journal={view.journal} pinned={view.pinned} />}
            {railTab === "map" && <MiniMap view={view} player={playerAt} receivedAt={receivedAt} now={now} onTravel={(r) => void travelTo(r, false)} />}
          </div>

          <div className="gk-iconrow">
            <button className="gk-sq gk-sq-blue" onClick={() => void hint()} disabled={screen !== "play"} title="Hint (H)"><Icon name="hint" size={24} /></button>
            <button className="gk-sq gk-sq-blue" onClick={() => setMute((m) => !m)} title="Sound (M)"><Icon name={muted ? "mute" : "sound"} size={24} /></button>
            <button className="gk-sq gk-sq-yellow" onClick={() => setRailTab("map")} title="Map"><Icon name="map" size={24} /></button>
            <button className="gk-sq gk-sq-red" onClick={toTitle} title="Menu (Q)"><Icon name="menu" size={24} /></button>
          </div>
        </aside>
      )}

      <div className={`sm-play ${railOn ? "" : "sm-hidden"}`}>
        {screen === "intro" && story && (
          <div className="sm-center">
            <div className="sm-panel sm-intro">
              <div className="sm-intro-head">
                <img className="sm-portrait sm-portrait-big" src={artUrl("sidekick", versions.sidekick)} alt="" />
                <div>
                  <span className="sm-badge">{story.archetypeLabel}</span>
                  <h2>{story.title}</h2>
                  <p className="sm-goal">{story.goal}</p>
                </div>
              </div>
              <p className="sm-premise">{story.premise}</p>
              {side && <p className="sm-radio"><b>{story.sidekick}:</b> {side}</p>}
              {introArt && (
                <div className="sm-art">
                  <p className="sm-label">F13 is drawing the first room{introArt.done >= introArt.total ? " — ready" : "…"}</p>
                  <Bar done={introArt.done} total={introArt.total} />
                </div>
              )}
              <button className={`sm-btn sm-primary sm-big ${introDone || startArt?.ready ? "sm-glow" : ""}`} onClick={() => void begin()}>
                Begin {startArt && !startArt.ready ? "(art still arriving)" : ""}
              </button>
            </div>
          </div>
        )}

        {screen === "play" && story && pr && (
          <>
            <div className="sm-roomplate">
              <b>{pr.name}</b>
              <span>{pr.blurb}</span>
            </div>

            <div className="sm-panel sm-bag">
              <div className="sm-bag-head">
                <span className="sm-label">Inventory</span>
                {selItem && <span className="sm-bag-sel">{selItem.name}</span>}
              </div>
              <div className="sm-bag-items">
                {view!.inventory.length === 0 && <span className="sm-sub">Empty</span>}
                {view!.inventory.map((it, i) => (
                  <button
                    key={it.id}
                    className={`sm-item ${selected === it.id ? "on" : ""} ${it.used ? "used" : ""} ${objectives.some((o) => o.item === it.id && o.here) ? "wanted" : ""}`}
                    title={`${i + 1}. ${it.name}: ${it.description}`}
                    onClick={() => setSelected((s) => (s === it.id ? null : it.id))}
                  >
                    <ItemIcon id={it.id} kind={it.kind} versions={versions} />
                  </button>
                ))}
              </div>
              {selItem && (
                <div className="sm-bag-actions">
                  <button className="sm-btn sm-small" onClick={() => setInspect(selItem.id)}>Inspect</button>
                  {talkingTo && <button className="sm-btn sm-small sm-primary" onClick={() => void ask("", [selItem.id])}>Show to {talkingTo.name}</button>}
                  {nearProp && <button className="sm-btn sm-small sm-primary" onClick={() => void interact(nearProp.id)}>Use on {nearProp.name}</button>}
                </div>
              )}
            </div>

            {!talk && near && !card && !codeAsk && (
              <div className="sm-prompt">
                {near.type === "character" && <><kbd>Space</kbd> hold and speak to {pr.characters.find((c) => c.id === near.id)?.name} · <kbd>E</kbd> type</>}
                {near.type === "prop" && nearProp && (selItem ? <><kbd>E</kbd> use {selItem.name} on {nearProp.name}</> : <><kbd>E</kbd> examine {nearProp.name}</>)}
                {near.type === "door" && nearDoor && (nearDoor.open ? <>{nearDoor.name}: to {nearDoor.toName}</> : <>🔒 {nearDoor.lockedText}</>)}
              </div>
            )}

            {side && (
              <div className="sm-panel sm-side">
                <img className="sm-portrait" src={artUrl("sidekick", versions.sidekick)} alt="" />
                <div><b>{story.sidekick}</b><p>{side}</p></div>
              </div>
            )}

            {talkingTo && (
              <div className="sm-panel sm-dialog">
                <img className="sm-portrait sm-portrait-big" src={artUrl(artKey.face(talkingTo.id), versions[artKey.face(talkingTo.id)])} alt="" />
                <div className="sm-dialog-body">
                  <div className="sm-dialog-name">{talkingTo.name} <small>{talkingTo.role}{talkingTo.suspect ? " · suspect" : ""}</small></div>
                  <div className="sm-log">
                    {history.slice(-2).map((h, i) => (
                      <div key={i} className="sm-ex">
                        <p className="sm-you">You: {h.q}</p>
                        <p>{h.a}</p>
                      </div>
                    ))}
                    {turn && (
                      <div className="sm-ex sm-live">
                        <p className="sm-you">You: {turn.q}</p>
                        <p>{turn.a || <span className="sm-pulse">…</span>}</p>
                      </div>
                    )}
                  </div>
                  {suggestion && !busy && (
                    <button className="sm-suggest" onClick={() => void ask(suggestion.suggestion!, suggestion.kind === "show" && suggestion.item ? [suggestion.item] : [])}>
                      Try: “{suggestion.suggestion}”
                    </button>
                  )}
                  <div className="sm-talkbar">
                    <span className={`sm-mic ${listening ? "on" : ""}`} style={{ ["--lvl" as string]: String(Math.min(1, level * 4)) }}>
                      {listening ? "● Listening — release Space to send" : busy ? "…" : "Hold Space to speak"}
                    </span>
                    <input
                      ref={input}
                      value={typed}
                      placeholder="or type and press Enter"
                      onChange={(e) => setTyped(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && typed.trim()) {
                          void ask(typed.trim());
                          (e.target as HTMLInputElement).blur();
                        }
                      }}
                    />
                  </div>
                </div>
              </div>
            )}

            {reading && (
              <div className="sm-panel sm-reading" onClick={() => setReading(null)}>
                {reading.title && <p className="sm-label">{reading.title}</p>}
                <p>{reading.text}</p>
                <small>Click or press E to close</small>
              </div>
            )}

            {card && (
              <div className="sm-card">
                <h2>{card.name}</h2>
                <p>{card.blurb}</p>
              </div>
            )}

            {travel && travelTarget && (
              <div className="sm-modal">
                <div className="sm-panel sm-door sm-interlude">
                  <p className="sm-label">Meanwhile…</p>
                  <h2>{travelTarget.name}</h2>
                  <div className="sm-interlude-text">
                    {interlude?.lines.slice(0, Math.max(0, interlude.i + 1)).map((line, i) => (
                      <p key={i} className={i === interlude.i ? "now" : ""}>{line}</p>
                    ))}
                    {!interlude && <p className="sm-pulse">…</p>}
                  </div>
                  {travelTarget.characters.length > 0 && (
                    <div className="sm-interlude-cast">
                      {travelTarget.characters.map((c) => (
                        <div key={c.id} className="sm-interlude-person">
                          <img src={artUrl(artKey.face(c.id), versions[artKey.face(c.id)])} alt="" />
                          <span><b>{c.name}</b><small>{c.role}</small></span>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="sm-interlude-foot">
                    <span className="sm-label">F13 is drawing it</span>
                    <Bar done={view!.art.rooms[travel.to]?.done ?? 0} total={view!.art.rooms[travel.to]?.total ?? 0} />
                    <p className="sm-sub">
                      {view!.art.rooms[travel.to]?.ready
                        ? "Ready. Going in…"
                        : interlude && !interlude.done
                          ? "We'll go in as soon as it's ready."
                          : `Going in within ${Math.max(0, Math.ceil((doorWaitMs - (now - travel.since)) / 1000))} s.`}
                    </p>
                  </div>
                  <button className="sm-btn sm-primary" onClick={() => { waitRun.current++; hush(); setInterlude(null); if (travel.kind === "move") void goThrough(travel.id, true); else void travelTo(travel.id, true); }}>Go in now</button>
                </div>
              </div>
            )}

            {codeAsk && (
              <div className="sm-modal">
                <div className="sm-panel sm-code">
                  <p className="sm-label">Enter the code</p>
                  <p className="sm-sub">{codeAsk.prompt}</p>
                  <input
                    autoFocus
                    value={codeAsk.value}
                    placeholder="type it, or hold Space and say it"
                    onChange={(e) => setCodeAsk({ ...codeAsk, value: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void submitCode();
                      if (e.key === "Escape") setCodeAsk(null);
                    }}
                  />
                  <div className="sm-row">
                    <button className="sm-btn" onClick={() => setCodeAsk(null)}>Cancel</button>
                    <button className="sm-btn sm-primary" onClick={() => void submitCode()}>Enter</button>
                  </div>
                </div>
              </div>
            )}

            {inspected && (
              <div className="sm-modal" onClick={() => setInspect(null)}>
                <div className="sm-panel sm-inspect" onClick={(e) => e.stopPropagation()}>
                  <div className="sm-inspect-pic"><ItemIcon id={inspected.id} kind={inspected.kind} versions={versions} /></div>
                  <h2>{inspected.name}</h2>
                  <p>{inspected.description}</p>
                  <button className="sm-btn" onClick={() => setInspect(null)}>Close</button>
                </div>
              </div>
            )}

            {accusing && story.suspects && (
              <div className="sm-modal">
                <div className="sm-panel sm-accuse">
                  {accusing.verdict ? (
                    <>
                      <p className="sm-label">{view!.phase === "won" ? "Case closed" : "The accusation"}</p>
                      <p className="sm-premise">{accusing.verdict}</p>
                    </>
                  ) : (
                    <>
                      <p className="sm-label">Who did it?</p>
                      <div className="sm-suspects">
                        {story.suspects.map((s) => (
                          <button key={s.id} className={`sm-suspect ${accusing.who === s.id ? "on" : ""}`} onClick={() => setAccusing({ ...accusing, who: s.id })}>
                            <img src={artUrl(artKey.face(s.id), versions[artKey.face(s.id)])} alt="" />
                            <b>{s.name}</b>
                            <small>{s.role}</small>
                          </button>
                        ))}
                      </div>
                      <p className="sm-label">Your proof (up to two)</p>
                      <div className="sm-chips">
                        {view!.inventory.map((it) => (
                          <button
                            key={it.id}
                            className={`sm-chip ${accusing.evidence.includes(it.id) ? "on" : ""}`}
                            onClick={() => setAccusing({ ...accusing, evidence: accusing.evidence.includes(it.id) ? accusing.evidence.filter((e) => e !== it.id) : [...accusing.evidence, it.id].slice(-2) })}
                          >
                            {it.name}
                          </button>
                        ))}
                      </div>
                      <p className="sm-sub">{listening ? "● Listening for a name…" : "Click a suspect, or hold Space and say their name."} Accusations left: {story.accusationsLeft}.</p>
                      <div className="sm-row">
                        <button className="sm-btn" onClick={() => setAccusing(null)}>Not yet</button>
                        <button className="sm-btn sm-primary" disabled={!accusing.who || busy} onClick={() => void accuse()}>Accuse</button>
                      </div>
                    </>
                  )}
                </div>
              </div>
            )}

            <div className="sm-keys-bar">Space talk · E examine/use · 1–9 pick item · H hint · M {muted ? "unmute" : "mute"} · Esc close · Q menu</div>
          </>
        )}

        {screen === "end" && story && (
          <div className="sm-center sm-end">
            <div className="sm-panel sm-ending">
              <p className="sm-label">{view!.phase === "won" ? "Mystery solved" : "Case unsolved"}</p>
              <h2>{story.endingTitle ?? "The end"}</h2>
              {story.endingText && <p className="sm-premise">{story.endingText}</p>}
              {story.finale && <p className="sm-radio"><b>{story.sidekick}:</b> {story.finale}</p>}
              <div className="sm-bag-items sm-end-items">
                {view!.inventory.map((it) => (
                  <div key={it.id} className="sm-item" title={it.description}>
                    <ItemIcon id={it.id} kind={it.kind} versions={versions} />
                    <small>{it.name}</small>
                  </div>
                ))}
              </div>
              <button className="sm-btn sm-primary sm-big" onClick={toTitle}>New Adventure</button>
            </div>
          </div>
        )}
      </div>

      {toast && <div className="sm-toast">{toast}</div>}
    </div>
  );
}
