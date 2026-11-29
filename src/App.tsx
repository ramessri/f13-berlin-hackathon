// The overlay on top of the world: title, HUD, dialogue box, evidence tray, Noor's earpiece,
// case folder, accusation and case file. It also owns the keyboard and the microphone.
import { useCallback, useEffect, useRef, useState } from "react";
import type { PublicState, SuspectId, Topic, TurnMessage } from "../shared/types";
import { api, listen, speechStream } from "./api";
import type { Boot } from "./api";
import { hush, micLevel, micReady, murmur, openMic, preload, say, setAmbience, setMuted, sfx, startAmbience, startRecording, stopRecording } from "./audio";
import { bus, controls } from "./bus";
import { World, startWorld } from "./game/World";
import type { Near } from "./game/World";
import { Accusation, CaseFile } from "./ui/Endings";
import type { AccusationDraft } from "./ui/Endings";
import { Folder } from "./ui/Folder";
import type { FolderPage } from "./ui/Folder";

type Screen = "loading" | "title" | "briefing" | "play" | "accuse" | "reveal" | "casefile";

interface Caption {
  who: string;
  text: string;
  emotion: string;
}

const PLACE_NAMES: Record<string, string> = {
  pedestal: "examine the fake stone", appraisal_room: "search the appraisal room", basement: "search the fuse cabinet",
  coat_check: "search Ingrid's coat", bar3: "search the ice bucket at station 3", appraisal_bin: "look in the bin",
};

const typing = () => {
  const el = document.activeElement;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT");
};

export function App() {
  const [boot, setBoot] = useState<Boot | null>(null);
  const [state, setState] = useState<PublicState | null>(null);
  const [screen, setScreen] = useState<Screen>("loading");
  const [error, setError] = useState("");
  const [near, setNear] = useState<Near>(null);
  const [area, setArea] = useState("Garden");
  const [talk, setTalk] = useState<SuspectId | null>(null);
  const [caption, setCaption] = useState<Caption | null>(null);
  const [typed, setTyped] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [noor, setNoor] = useState("");
  const [toast, setToast] = useState("");
  const [folder, setFolder] = useState(false);
  const [page, setPage] = useState<FolderPage>("board");
  const [seen, setSeen] = useState({ board: 1, timeline: 1, docs: 0 });
  const [micOk, setMicOk] = useState(false);
  const [muted, setMute] = useState(false);
  const [level, setLevel] = useState(0);
  const [briefSuspect, setBriefSuspect] = useState<string | null>(null);
  const [draft, setDraft] = useState<AccusationDraft>({ step: 0, who: null, theory: "", evidence: [] });
  const [revealStep, setRevealStep] = useState(-1);
  const [timing, setTiming] = useState("");
  // The exchange in progress: your words, and the reply as it is spoken.
  const [turn, setTurn] = useState<{ id: number; q: string; a: string; settled: boolean } | null>(null);
  const [docId, setDocId] = useState<string | null>(null);
  const [guided, setGuided] = useState(() => localStorage.getItem("fmd-guided") !== "off");
  const [caseOpen, setCaseOpen] = useState(true);
  const turnId = useRef(0);
  const logRef = useRef<HTMLDivElement>(null);

  const world = useRef<World | null>(null);
  const holder = useRef<HTMLDivElement>(null);
  const thinking = useRef<(() => void) | null>(null);
  const streaming = useRef<ReturnType<typeof speechStream> | null>(null);
  // The keyboard handler is installed once, so it reads the latest values through this ref.
  const live = useRef({ state, screen, near, talk, folder, busy, listening, picked, draft, typed, micOk });
  live.current = { state, screen, near, talk, folder, busy, listening, picked, draft, typed, micOk };

  const flash = useCallback((text: string) => {
    setToast(text);
    window.setTimeout(() => setToast((t) => (t === text ? "" : t)), 3600);
  }, []);

  // Applies a new state from the server, with a thud for every newly pinned clue.
  const apply = useCallback((next: PublicState) => {
    setState((prev) => {
      if (prev && prev.session === next.session && next.tray.length > prev.tray.length) {
        const fresh = next.tray.filter((c) => !prev.tray.some((p) => p.id === c.id));
        sfx.thud();
        flash(`Pinned to the board: ${fresh.map((c) => c.name).join(", ")}`);
      }
      return next;
    });
    world.current?.setState(next);
  }, [flash]);

  const noorSays = useCallback((text: string) => {
    return say("noor", text, { onStart: () => setNoor(text), onEnd: () => setNoor((t) => (t === text ? "" : t)) });
  }, []);

  // ---------- boot ----------

  useEffect(() => {
    let game: { destroy: (removeCanvas: boolean) => void } | null = null;
    let stop = () => {};
    const offs = [
      bus.on("world-ready", (w: World) => {
        world.current = w;
        // A handle for the console and for automated checks: __fmd.world.teleport({x, y}).
        (window as unknown as { __fmd: unknown }).__fmd = { world: w, controls };
        setScreen((s) => (s === "loading" ? "title" : s));
        setState((s) => {
          if (s) w.setState(s);
          return s;
        });
      }),
      bus.on("near", (n: Near) => setNear(n)),
      bus.on("area", (a: string) => {
        setArea(a);
        setAmbience({ outdoors: a === "Garden" || a === "Terrace" });
      }),
      bus.on("footstep", (s: string) => sfx.footstep(s)),
      bus.on("lantern", () => sfx.lantern()),
      bus.on("reveal-ping", (good: boolean) => sfx.ping(good)),
      bus.on("briefing-suspect", (id: string | null) => setBriefSuspect(id)),
    ];
    api.boot().then((b) => {
      setBoot(b);
      setState(b.state);
      game = startWorld(holder.current!, b.assets);
      stop = listen(
        (s) => apply(s),
        (f) => setState((s) => (s ? { ...s, f13: f } : s)),
      );
    }).catch((e) => setError(`Could not reach the game server: ${e.message}. Start it with "npm run dev".`));
    const meter = window.setInterval(() => setLevel(micLevel), 80);
    return () => {
      offs.forEach((off) => off());
      stop();
      clearInterval(meter);
      game?.destroy(true);
    };
  }, [apply]);

  // The world stands still whenever something is open on top of it.
  useEffect(() => {
    controls.frozen = screen !== "play" || folder;
    if (controls.frozen) controls.dx = controls.dy = 0;
  }, [screen, folder]);

  // Walking away ends a conversation.
  useEffect(() => {
    if (talk && !(near?.type === "suspect" && near.id === talk) && !busy) {
      setTalk(null);
      setCaption(null);
      setTurn(null);
      setPicked([]);
      hush();
    }
  }, [near, talk, busy]);

  // Keep the newest line of the conversation in view.
  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [turn, talk, state?.transcripts]);

  useEffect(() => {
    localStorage.setItem("fmd-guided", guided ? "on" : "off");
  }, [guided]);

  useEffect(() => {
    if (state) setAmbience({ fastClock: state.minutesLeft <= 60 && state.phase === "investigation" });
  }, [state]);

  // The server can end the night on its own: the clock ran out.
  useEffect(() => {
    if (state?.phase === "ended" && state.result && (screen === "play" || screen === "accuse")) void runReveal(state);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.phase]);

  // ---------- the flow of a night ----------

  async function begin() {
    if (!boot || !state) return;
    // The microphone prompt must never hold the game up: typing works until it is granted.
    void openMic().then(setMicOk);
    startAmbience();
    for (const s of state.suspects) preload(s.id, "Hmm.");
    if (state.phase === "briefing") void runBriefing();
    else if (state.phase === "investigation") setScreen("play");
    else if (state.phase === "accusation") void api.accuseCancel().then((r) => { apply(r.state); setScreen("play"); });
    else if (state.result) setScreen("casefile");
  }

  async function runBriefing() {
    if (!boot) return;
    setScreen("briefing");
    void api.briefing().catch(() => {});
    const w = world.current!;
    let skipped = false;
    const offSkip = bus.on("skip", () => {
      skipped = true;
      w.skipSequence();
      hush();
    });
    const talking = (async () => {
      for (const [i, line] of boot.briefing.entries()) {
        if (skipped) break;
        w.briefLine = i;
        await noorSays(line);
      }
    })();
    await Promise.all([w.playBriefing(() => {}), talking]);
    offSkip();
    setBriefSuspect(null);
    setNoor("");
    const r = await api.start();
    apply(r.state);
    setScreen("play");
  }

  async function ask(text: string, withPicked: string[], topic: Topic | null = null) {
    const id = live.current.talk;
    if (!id || live.current.busy) return;
    const mine = ++turnId.current;
    setBusy(true);
    const shown = topic?.question ?? (text || "(you hold out the evidence)");
    setTurn({ id: mine, q: shown, a: "", settled: false });
    setCaption(null);
    setTyped("");
    hush();
    // A thinking sound within half a second, so the wait is never silent.
    sfx.breath();
    thinking.current = murmur(id, "Hmm.");
    const t0 = performance.now();
    let first = 0;
    let said = "";
    let opened = false;
    const spoken: Promise<void>[] = [];
    try {
      await api.ask(id, topic?.question ?? text, withPicked, topic?.id ?? null, (m: TurnMessage) => {
        if (m.type === "gate") opened = m.opened;
        else if (m.type === "sentence") {
          const line = m;
          spoken.push(say(line.who, line.text, {
            onStart: () => {
              thinking.current?.();
              if (!first) {
                first = performance.now() - t0;
                setTiming(`${(first / 1000).toFixed(1)} s to first word`);
              }
              said = said ? `${said} ${line.text}` : line.text;
              setCaption({ who: line.who, text: said, emotion: line.emotion });
              setTurn((t) => (t?.id === mine ? { ...t, a: said } : t));
            },
          }));
        } else if (m.type === "noor") void noorSays(m.text);
        else if (m.type === "state") {
          apply(m.state);
          setTurn((t) => (t?.id === mine ? { ...t, settled: true } : t));
          if (opened) sfx.chime();
        } else if (m.type === "error") flash(m.message);
      });
    } catch (e) {
      flash((e as Error).message);
    }
    setPicked([]);
    setBusy(false);
    // Once the reply has been spoken (or cut off), the exchange lives in the history.
    void Promise.all(spoken).then(() => setTurn((t) => (t?.id === mine ? null : t)));
  }

  async function search(place: string) {
    if (live.current.busy) return;
    setBusy(true);
    try {
      const r = await api.search(place);
      apply(r.state);
      void noorSays(r.line);
    } catch (e) {
      flash((e as Error).message);
    }
    setBusy(false);
  }

  async function hint() {
    if (live.current.busy) return;
    setBusy(true);
    try {
      const r = await api.hint();
      apply(r.state);
      void noorSays(r.line);
    } catch (e) {
      flash((e as Error).message);
    }
    setBusy(false);
  }

  async function ringBell() {
    sfx.bell();
    hush();
    setTalk(null);
    setFolder(false);
    setDraft({ step: 0, who: null, theory: "", evidence: [] });
    const r = await api.accuseBegin();
    apply(r.state);
    setScreen("accuse");
    await world.current?.gather();
  }

  async function cancelAccusation() {
    const r = await api.accuseCancel();
    world.current?.disperse();
    apply(r.state);
    setScreen("play");
  }

  async function submitAccusation() {
    const d = live.current.draft;
    if (!d.who) return;
    setBusy(true);
    try {
      const r = await api.accuse(d.who, d.theory, d.evidence);
      apply(r.state);
      setBusy(false);
      await runReveal(r.state);
    } catch (e) {
      flash((e as Error).message);
      setBusy(false);
    }
  }

  async function runReveal(s: PublicState) {
    const result = s.result;
    if (!result) return;
    setScreen("reveal");
    setTalk(null);
    setFolder(false);
    hush();
    const w = world.current!;
    const offSkip = bus.on("skip", () => {
      w.skipSequence();
      hush();
    });
    // The accused reacts in character, then Noor sums up while the night replays.
    if (result.accused && result.accusedLine) {
      void say(result.accused, result.accusedLine, {
        onStart: () => setCaption({ who: result.accused!, text: result.accusedLine, emotion: result.ending === "case_closed" || result.ending === "proven" ? "caught" : "irritated" }),
        onEnd: () => setCaption(null),
      });
    }
    void noorSays(result.epilogue);
    await w.playReveal(result.replay, (i) => setRevealStep(i));
    offSkip();
    setRevealStep(-1);
    setCaption(null);
    if (s.phase === "reveal") void api.finish().then((r) => apply(r.state)).catch(() => {});
    setScreen("casefile");
  }

  async function again() {
    hush();
    const r = await api.fresh();
    world.current?.resetPositions();
    world.current?.teleport({ x: 23.5, y: 34.2 });
    apply(r.state);
    setSeen({ board: 1, timeline: 1, docs: 0 });
    setCaption(null);
    setNoor("");
    void runBriefing();
  }

  async function loadSlot(slot: string) {
    try {
      hush();
      const r = await api.load(slot);
      world.current?.resetPositions();
      apply(r.state);
      setTalk(null);
      setCaption(null);
      setFolder(false);
      if (r.state.phase === "investigation") setScreen("play");
      else if (r.state.phase === "accusation") void cancelAccusation();
      else if (r.state.result) setScreen("casefile");
      flash(`Loaded saved state ${slot}.`);
    } catch (e) {
      flash((e as Error).message);
    }
  }

  // Nothing was recognised: the suspect says "Sorry?" and no action is spent.
  function sorry(who: SuspectId, aloud: boolean) {
    const mine = ++turnId.current;
    setTurn({ id: mine, q: "(nothing they could make out)", a: "Sorry?", settled: false });
    if (aloud) void say(who, "Sorry?");
    window.setTimeout(() => setTurn((t) => (t?.id === mine ? null : t)), 2600);
  }

  function openEvidence(id: string) {
    setDocId(id);
    setPage("documents");
    setFolder(true);
  }

  // ---------- push-to-talk ----------

  function talkDown() {
    const c = live.current;
    if (c.listening || c.busy) {
      // Pressing talk while someone is answering cuts them off.
      if (!c.listening) hush();
      return;
    }
    if (c.screen === "play") {
      if (!c.talk) {
        if (c.near?.type !== "suspect") return;
        setTalk(c.near.id as SuspectId);
        live.current.talk = c.near.id as SuspectId;
        setCaption(null);
        setTurn(null);
      }
    } else if (c.screen !== "accuse" || c.draft.step === 2) return;
    hush();
    if (!micReady()) {
      flash("No microphone. Type your question instead.");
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
      // Too short or silent to be a question.
      void stream?.finish();
      if (c.screen === "play" && c.talk) sorry(c.talk, false);
      return;
    }
    setBusy(true);
    let text = "";
    try {
      // The streamed transcript is ready almost at once. If the stream failed, send the recording whole.
      const streamed = stream ? await stream.finish() : null;
      text = streamed ?? (await api.transcribe(wav));
    } catch (e) {
      flash((e as Error).message);
    }
    setBusy(false);
    live.current.busy = false;
    if (c.screen === "accuse") {
      if (c.draft.step === 0) {
        const lower = text.toLowerCase();
        const match = c.state?.suspects.find((s) => s.name.toLowerCase().split(" ").some((part) => lower.includes(part.normalize("NFD").replace(/[̀-ͯ]/g, ""))) || lower.includes(s.id));
        if (match) setDraft({ ...c.draft, who: match.id });
        else flash(text ? `Heard "${text}". Say one of the five names.` : "Didn't catch a name.");
      } else if (text) setDraft({ ...c.draft, theory: `${c.draft.theory} ${text}`.trim() });
      return;
    }
    // Nothing recognised: the suspect says "Sorry?" and no action is spent.
    if (!text.trim()) {
      if (c.talk) sorry(c.talk, true);
      return;
    }
    void ask(text, c.picked);
  }

  // ---------- keyboard ----------

  // The handler below is installed once; it reaches the current functions through this ref.
  const act = useRef({ begin, talkDown, talkUp, search, hint, ringBell, cancelAccusation, loadSlot });
  act.current = { begin, talkDown, talkUp, search, hint, ringBell, cancelAccusation, loadSlot };

  useEffect(() => {
    const held = new Set<string>();
    const steer = () => {
      controls.dx = (held.has("right") ? 1 : 0) - (held.has("left") ? 1 : 0);
      controls.dy = (held.has("down") ? 1 : 0) - (held.has("up") ? 1 : 0);
    };
    const dir = (e: KeyboardEvent) =>
      ({ ArrowLeft: "left", KeyA: "left", ArrowRight: "right", KeyD: "right", ArrowUp: "up", KeyW: "up", ArrowDown: "down", KeyS: "down" } as Record<string, string>)[e.code];

    const down = (e: KeyboardEvent) => {
      const c = live.current;
      if (e.code === "Tab") {
        e.preventDefault();
        if (c.screen === "play" && !e.repeat) {
          setFolder((f) => !f);
          (document.activeElement as HTMLElement | null)?.blur?.();
        }
        return;
      }
      if (e.code === "Escape") {
        if (c.folder) setFolder(false);
        else if (c.screen === "accuse") void act.current.cancelAccusation();
        else if (c.screen === "briefing" || c.screen === "reveal") bus.emit("skip");
        else if (c.talk) {
          hush();
          setTalk(null);
          setCaption(null);
        }
        (document.activeElement as HTMLElement | null)?.blur?.();
        return;
      }
      if (typing()) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const d = dir(e);
      if (d) {
        held.add(d);
        steer();
        e.preventDefault();
        return;
      }
      if (e.repeat) {
        if (e.code === "Space") e.preventDefault();
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        if (c.screen === "title") void act.current.begin();
        else act.current.talkDown();
      } else if (e.code === "Enter") {
        if (c.screen === "title") void act.current.begin();
        else if (c.screen === "briefing" || c.screen === "reveal") bus.emit("skip");
        else if (c.screen === "accuse" && c.draft.step < 2) {
          const ok = c.draft.step === 0 ? !!c.draft.who : c.draft.theory.trim().length > 8;
          if (ok) setDraft({ ...c.draft, step: (c.draft.step + 1) as 1 | 2 });
        }
      } else if (c.screen === "play" && !c.folder) {
        if (e.code === "KeyE") {
          if (c.near?.type === "place") void act.current.search(c.near.id);
          else if (c.near?.type === "bell") void act.current.ringBell();
          else if (c.near?.type === "suspect") {
            setTalk(c.near.id as SuspectId);
            window.setTimeout(() => document.querySelector<HTMLInputElement>(".say input")?.focus(), 30);
          }
        } else if (e.code === "KeyH") void act.current.hint();
        else if (e.code === "KeyG") setGuided((g) => !g);
        else if (e.code === "KeyI") setCaseOpen((o) => !o);
        else if (e.code === "KeyM") setMute((m) => { setMuted(!m); return !m; });
        else if (/^Digit[1-4]$/.test(e.code)) {
          const slot = e.code.slice(5);
          if (e.shiftKey) void api.save(slot).then(() => flash(`Saved this moment in slot ${slot}.`));
          else void act.current.loadSlot(slot);
        }
      } else if (c.folder && /^Digit[1-4]$/.test(e.code)) {
        setPage((["board", "timeline", "documents", "talks"] as FolderPage[])[Number(e.code.slice(5)) - 1]);
      }
    };
    const up = (e: KeyboardEvent) => {
      const d = dir(e);
      if (d) {
        held.delete(d);
        steer();
      }
      if (e.code === "Space") void act.current.talkUp();
    };
    const blur = () => {
      held.clear();
      steer();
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
  }, []);

  // Opening the folder marks its pages as seen.
  useEffect(() => {
    if (folder && state) setSeen({ board: state.folder.board, timeline: state.folder.timeline, docs: state.tray.length });
  }, [folder, state]);

  // ---------- drawing ----------

  if (error) return <div className="fatal">{error}</div>;

  const suspect = state?.suspects.find((s) => s.id === talk) ?? null;
  const changed = state ? state.folder.board > seen.board || state.folder.timeline > seen.timeline || state.tray.length > seen.docs : false;
  const guard = talk && state ? state.guard[talk] : 0;
  const lawyered = guard >= 100;
  const all = talk && state ? state.transcripts[talk] ?? [] : [];
  // While a reply is still being spoken, its finished copy is held back from the history.
  const past = turn?.settled ? all.slice(0, -1) : all;
  const topics = talk && state ? state.topics[talk] ?? [] : [];
  const speakerFace = caption && caption.who === talk && caption.emotion === "caught" ? `face_${talk}_caught` : `face_${talk}`;
  const step = state?.result && revealStep >= 0 ? state.result.replay[revealStep] : null;
  let prompt = "";
  if (screen === "play" && !folder && !talk) {
    if (near?.type === "suspect") prompt = `Hold Space to talk to ${state?.suspects.find((s) => s.id === near.id)?.name ?? "them"}`;
    else if (near?.type === "place") prompt = `E: ${PLACE_NAMES[near.id] ?? "search"} (20 min)`;
    else if (near?.type === "bell") prompt = "E: ring the auction bell and accuse";
  }

  return (
    <div className="stage">
      <div className="world" ref={holder} />

      {state && screen !== "loading" && screen !== "title" && (
        <div className="hud">
          <div className="clock">
            <div className="clock-time">{state.clock}</div>
            <div className="clock-sub">{state.actionsLeft} actions left · {area}</div>
            <div className="dots">
              {Array.from({ length: state.actionsTotal }, (_, i) => <i key={i} className={i < state.actionsLeft ? "on" : ""} />)}
            </div>
          </div>
          {screen === "play" && (
            <div className="hud-right">
              <button className={`tabkey ${changed ? "changed" : ""}`} onClick={() => setFolder(true)}>
                <kbd>Tab</kbd> case folder{changed && <b className="badge">new</b>}
              </button>
              <div className="keys">
                <span><kbd>H</kbd> hint{state.hintOffer ? " ·" : ""}{state.hintOffer && <b className="offer"> Noor has one</b>}</span>
                <span><kbd>G</kbd> guided {guided ? "on" : "off"}</span>
                <span><kbd>M</kbd> {muted ? "unmute" : "mute"}</span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Evidence stays on screen for the whole investigation. Click a piece to read it. */}
      {state && screen === "play" && !folder && (
        <div className="evidence">
          <b>Evidence <span>{state.tray.length}</span></b>
          {state.tray.length === 0 && <p>Nothing yet. Ask for records, or search a sparkling spot.</p>}
          {state.tray.map((c) => (
            <button key={c.id} className={c.id === state.board.newest ? "new" : ""} title={c.shows} onClick={() => openEvidence(c.id)}>
              <span className={`chip ${c.type}`}>{c.n}</span>
              <span>{c.name}</span>
            </button>
          ))}
        </div>
      )}

      {/* What the story is and what you are looking for: on screen for the whole night. */}
      {state && (screen === "play" || screen === "accuse") && !folder && (
        <div className={`case ${caseOpen ? "" : "shut"} ${talk || screen === "accuse" ? "compact" : ""}`}>
          <button className="case-head" onClick={() => setCaseOpen((o) => !o)}>
            <b>The case</b>
            <span>{state.goals.filter((g) => g.done).length} of {state.goals.length - 1} answered · <kbd>I</kbd> {caseOpen ? "hide" : "show"}</span>
          </button>
          {caseOpen && (
            <>
              {/* During a conversation only the checklist is shown, so it stays clear of the dialogue box. */}
              {!talk && screen !== "accuse" && <p className="case-about">{state.about}</p>}
              <ol className="goals">
                {state.goals.map((g) => (
                  <li key={g.id} className={g.done ? "done" : g.current ? "current" : ""}>
                    <span className="tick">{g.done ? "✓" : g.current ? "➤" : ""}</span>
                    <div>
                      <span className="goal-q">{g.question}</span>
                      {g.answer && <span className="goal-a">{g.answer}</span>}
                      {g.current && guided && g.how && <span className="goal-how">{g.how}</span>}
                    </div>
                  </li>
                ))}
              </ol>
            </>
          )}
        </div>
      )}

      {noor && (
        <div className={`noor ${screen === "reveal" ? "low" : ""}`}>
          <img className="pixel" src="/assets/face_noor.png" alt="" />
          <div><b>Noor · earpiece</b><p>{noor}</p></div>
        </div>
      )}

      {briefSuspect && state && (
        <div className="nameplate">
          <b>{state.suspects.find((s) => s.id === briefSuspect)?.name}</b>
          <span>{state.suspects.find((s) => s.id === briefSuspect)?.role}</span>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
      {prompt && <div className="prompt">{prompt}</div>}
      {(screen === "briefing" || screen === "reveal") && <div className="skip"><kbd>Enter</kbd> skip</div>}

      {screen === "reveal" && step && (
        <div className={`replay ${step.got ? "got" : "missed"}`}>
          <b>{step.got ? "You had this" : "You missed this"}</b>
          <p>{step.text}</p>
        </div>
      )}

      {/* The accused answers during the reveal, outside any conversation. */}
      {screen === "reveal" && caption && state && (
        <div className="dialogue reveal-line">
          <img className="portrait pixel" src={`/assets/face_${caption.who}${caption.emotion === "caught" ? "_caught" : ""}.png`} alt="" />
          <div className="dialogue-main">
            <div className="who"><b>{state.suspects.find((s) => s.id === caption.who)?.name}</b></div>
            <p className="line">{caption.text}</p>
          </div>
        </div>
      )}

      {screen === "play" && talk && suspect && state && !folder && (
        <div className="talk">
          <div className="tray">
            <span className="tray-label">{state.tray.length ? "Evidence: pick to present" : "No evidence yet"}</span>
            {state.tray.map((c) => (
              <button
                key={c.id}
                className={`doc ${c.type} ${picked.includes(c.id) ? "on" : ""}`}
                title={c.shows}
                disabled={busy || lawyered}
                onClick={() => setPicked((p) => (p.includes(c.id) ? p.filter((x) => x !== c.id) : [...p, c.id]))}
              >
                <span className="doc-n">{c.n}</span>
                <span className="doc-name">{c.name}</span>
              </button>
            ))}
            {picked.length > 0 && (
              <button className="present" disabled={busy} onClick={() => void ask(typed.trim(), picked)}>Show {picked.length === 1 ? "it" : "them"} (10 min)</button>
            )}
          </div>
          <div className="dialogue">
            <img className="portrait pixel" src={`/assets/${speakerFace}.png`} alt="" />
            <div className="dialogue-main">
              <div className="who">
                <b>{suspect.name}</b><span>{suspect.role}</span>
                <span className="guard" title="Guard: how closed they are to you">
                  guard
                  <span className="meter"><i style={{ width: `${guard}%` }} className={guard >= 80 ? "high" : guard >= 50 ? "mid" : ""} /></span>
                </span>
              </div>
              <div className="log" ref={logRef}>
                {past.length === 0 && !turn && (
                  <p className="log-empty">{lawyered ? "(They have asked for a lawyer and turned away.)" : "(They wait for your question. Everything said here is kept.)"}</p>
                )}
                {past.map((e, i) => (
                  <div className="turn" key={i}>
                    <p className="q"><span>{e.clock}</span> You: {e.q}</p>
                    <p className="a">{e.a}</p>
                  </div>
                ))}
                {turn && (
                  <div className="turn now">
                    <p className="q">You: {turn.q}</p>
                    <p className="a">{turn.a || "…"}</p>
                  </div>
                )}
              </div>
              {guided && topics.length > 0 && (
                <div className="topics">
                  <span className="topics-label">Ask about</span>
                  {topics.map((t) => (
                    <button
                      key={t.id}
                      className={`topic ${t.state}`}
                      disabled={busy}
                      title={t.question}
                      onClick={() => void ask(t.question, [], t)}
                    >
                      {t.label}
                      {t.state === "present" && <small> · show {t.shows?.join(", ")}</small>}
                      {t.state === "locked" && <small> · {t.note}</small>}
                    </button>
                  ))}
                </div>
              )}
              <form
                className="say"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (typed.trim() || picked.length) void ask(typed.trim(), picked);
                }}
              >
                <span className={`mic ${listening ? "on" : ""}`} style={{ ["--level" as string]: Math.min(1, level * 3) }}>
                  {listening ? "● Listening, release to send" : busy ? "…" : micOk ? "Hold Space to talk" : "No microphone"}
                </span>
                <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="or type a question and press Enter" disabled={busy || lawyered} maxLength={400} />
                <span className="cost">{timing}</span>
              </form>
            </div>
          </div>
        </div>
      )}

      {folder && state && <Folder state={state} page={page} setPage={setPage} docId={docId} setDocId={setDocId} onClose={() => setFolder(false)} />}

      {screen === "accuse" && state && (
        <Accusation state={state} draft={draft} setDraft={setDraft} listening={listening} busy={busy} micOk={micOk} onSubmit={() => void submitAccusation()} onCancel={() => void cancelAccusation()} />
      )}

      {screen === "casefile" && state?.result && (
        <CaseFile result={state.result} state={state} onAgain={() => void again()} onReplay={() => void runReveal(state)} />
      )}

      {(screen === "loading" || screen === "title") && (
        <div className="title">
          <div className="title-box">
            <div className="title-kicker">Maison Verreaux · the winter sale · lot 41</div>
            <h1>Four Minutes Dark</h1>
            <p>{state?.about ?? "A 31-carat diamond was swapped for a glass copy at tonight's auction."}</p>
            <ul>
              <li><kbd>WASD</kbd> or arrows to walk</li>
              <li>Hold <kbd>Space</kbd> next to someone and ask out loud</li>
              <li><kbd>E</kbd> to search a sparkling spot · <kbd>Tab</kbd> for the case folder · <kbd>H</kbd> for a hint</li>
              <li>Guided mode (<kbd>G</kbd>) suggests what to ask and where to look next</li>
            </ul>
            {boot && boot.missingKeys.length > 0 && <p className="warn">Missing in .env: {boot.missingKeys.join(", ")}</p>}
            <button disabled={screen === "loading"} onClick={() => void begin()}>
              {screen === "loading" ? "Loading the manor…" : state?.phase === "briefing" ? "Begin" : "Continue the night"}
            </button>
            {screen === "title" && state?.phase !== "briefing" && <button className="ghost" onClick={() => void api.fresh().then((r) => { apply(r.state); })}>Start over</button>}
            <small>The microphone is used only while Space is held. Everything you see is drawn by F13; every voice is Gradium; every suspect is Gemini.</small>
          </div>
        </div>
      )}
    </div>
  );
}
