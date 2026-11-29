// The case folder: evidence board, alibi timeline, documents and notebook.
import { useEffect, useState } from "react";
import type { PublicClue, PublicState } from "../../shared/types";

export type FolderPage = "board" | "timeline" | "documents" | "talks";

interface Props {
  state: PublicState;
  page: FolderPage;
  setPage: (p: FolderPage) => void;
  docId: string | null;
  setDocId: (id: string) => void;
  onClose: () => void;
}

// One page drawn two ways: by F13 from the current data, and plainly by our own code.
function Drawing({ page, state }: { page: "board" | "timeline"; state: PublicState }) {
  const version = state.folder[page];
  const f13Version = state.f13?.[page] ?? 0;
  const current = f13Version === version;
  const [mode, setMode] = useState<"f13" | "plain">("plain");
  const showF13 = mode === "f13" && f13Version > 0;
  const src = showF13 ? `/api/folder/${page}.svg?mode=f13&v=${f13Version}&s=${state.session}` : `/api/folder/${page}.svg?v=${version}&s=${state.session}`;
  return (
    <div className="drawing">
      <div className="drawing-bar">
        <div className="seg">
          <button className={mode === "plain" ? "on" : ""} onClick={() => setMode("plain")}>Game drawing</button>
          <button className={mode === "f13" ? "on" : ""} onClick={() => setMode("f13")} disabled={f13Version === 0}>
            F13 drawing{f13Version > 0 && !current ? " (one step behind)" : ""}
          </button>
        </div>
        <span className="drawing-note">
          {!state.f13?.live ? "Live F13 redraws are switched off (F13_LIVE=0)." : f13Version === 0 ? "F13 is drawing this page from the current data…" : current ? "F13 has redrawn this page from the current data." : "F13 is redrawing this page…"}
        </span>
      </div>
      <img key={src} className={`page-img ${showF13 ? "f13" : ""}`} src={src} alt={page === "board" ? "Evidence board" : "Alibi timeline"} />
    </div>
  );
}

function Doc({ clue, state }: { clue: PublicClue; state: PublicState }) {
  const drawn = state.f13?.docs.includes(clue.id) ?? false;
  // The three data charts are what F13 draws best, so its drawing is shown first for those.
  const [mode, setMode] = useState<"f13" | "plain">(clue.chart ? "f13" : "plain");
  useEffect(() => setMode(clue.chart ? "f13" : "plain"), [clue.id, clue.chart]);
  if (!clue.hasDoc) {
    return (
      <div className="statement-card">
        <div className="statement-kind">{clue.type === "statement" ? "Statement" : "Object"}</div>
        <h3>{clue.name}</h3>
        <p>{clue.shows}</p>
      </div>
    );
  }
  const showF13 = mode === "f13" && drawn;
  return (
    <div className="drawing">
      <div className="drawing-bar">
        <div className="seg">
          <button className={mode === "plain" ? "on" : ""} onClick={() => setMode("plain")}>Typed copy</button>
          <button className={mode === "f13" ? "on" : ""} onClick={() => setMode("f13")} disabled={!drawn}>F13 drawing</button>
        </div>
        <span className="drawing-note">{drawn ? clue.shows : `${clue.shows} (F13 is still drawing this one.)`}</span>
      </div>
      <img key={`${clue.id}-${showF13}`} className={`page-img doc ${showF13 ? "f13" : ""}`} src={`/api/doc/${clue.id}.svg?mode=${showF13 ? "f13" : "code"}&s=${state.session}`} alt={clue.name} />
    </div>
  );
}

export function Folder({ state, page, setPage, docId, setDocId, onClose }: Props) {
  const [who, setWho] = useState<string>("all");
  const [speaker, setSpeaker] = useState<string>(() => state.suspects.find((s) => state.transcripts[s.id]?.length)?.id ?? state.suspects[0].id);
  const tray = state.tray;
  const doc = tray.find((c) => c.id === docId) ?? tray[tray.length - 1] ?? null;
  const names: Record<string, string> = { noor: "Noor", you: "You", ...Object.fromEntries(state.suspects.map((s) => [s.id, s.name])) };
  const notes = state.notebook.filter((n) => who === "all" || n.who === who);

  return (
    <div className="folder-wrap" onClick={onClose}>
      <div className="folder" onClick={(e) => e.stopPropagation()}>
        <div className="folder-tabs">
          {(["board", "timeline", "documents", "talks"] as FolderPage[]).map((p, i) => (
            <button key={p} className={page === p ? "on" : ""} onClick={() => setPage(p)}>
              <kbd>{i + 1}</kbd> {p === "board" ? "Evidence board" : p === "timeline" ? "Alibi timeline" : p === "documents" ? `Evidence (${tray.length})` : "Conversations"}
            </button>
          ))}
          <span className="folder-clock">{state.clock} · {state.actionsLeft} actions left</span>
          <button className="folder-close" onClick={onClose}>Close <kbd>Tab</kbd></button>
        </div>
        <div className="folder-body">
          {page === "board" && <Drawing page="board" state={state} />}
          {page === "timeline" && <Drawing page="timeline" state={state} />}
          {page === "talks" && (
            <div className="talks">
              <div className="docs-list">
                <h4>Who said what</h4>
                {state.suspects.map((s) => (
                  <button key={s.id} className={speaker === s.id ? "on" : ""} onClick={() => setSpeaker(s.id)}>
                    <img className="pixel" src={`/assets/face_${s.id}.png`} alt="" />
                    <span>{s.name}<small>{state.transcripts[s.id]?.length ?? 0} exchange{state.transcripts[s.id]?.length === 1 ? "" : "s"}</small></span>
                  </button>
                ))}
              </div>
              <div className="talk-log">
                {(state.transcripts[speaker as keyof typeof state.transcripts] ?? []).length === 0 && <p className="muted pad">You have not spoken to {names[speaker]} yet.</p>}
                {(state.transcripts[speaker as keyof typeof state.transcripts] ?? []).map((e, i) => (
                  <div className="talk-turn" key={i}>
                    <p className="q"><span>{e.clock}</span> You: {e.q}</p>
                    <p className="a"><b>{names[speaker]}:</b> {e.a}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
          {page === "documents" && (
            <div className="docs">
              <div className="docs-list">
                <h4>Evidence</h4>
                {tray.length === 0 && <p className="muted">Nothing found yet.</p>}
                {tray.map((c) => (
                  <button key={c.id} className={doc?.id === c.id ? "on" : ""} onClick={() => setDocId(c.id)}>
                    <span className={`chip ${c.type}`}>{c.n}</span> {c.name}
                  </button>
                ))}
              </div>
              <div className="docs-view">{doc ? <Doc clue={doc} state={state} /> : <p className="muted pad">Documents you find appear here, full size.</p>}</div>
              <div className="notebook">
                <h4>Notebook</h4>
                <select value={who} onChange={(e) => setWho(e.target.value)}>
                  <option value="all">Everyone</option>
                  {state.suspects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  <option value="noor">Noor</option>
                </select>
                <div className="notes">
                  {notes.length === 0 && <p className="muted">What each suspect says is written down here.</p>}
                  {[...notes].reverse().map((n, i) => (
                    <div key={i} className={`note ${n.kind}`}>
                      <span className="note-head">{n.clock} · {names[n.who] ?? n.who}{n.kind === "press" ? " · worth pressing" : n.kind === "lie" ? " · lie broken" : n.kind === "claim" ? " · claim" : ""}</span>
                      {n.text}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
