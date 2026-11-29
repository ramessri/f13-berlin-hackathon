// The accusation (three questions, answered out loud) and the case file that closes the night.
import type { Dispatch, SetStateAction } from "react";
import type { PublicState, Result } from "../../shared/types";

export interface AccusationDraft {
  step: 0 | 1 | 2;
  who: string | null;
  theory: string;
  evidence: string[];
}

interface AccusationProps {
  state: PublicState;
  draft: AccusationDraft;
  setDraft: Dispatch<SetStateAction<AccusationDraft>>;
  listening: boolean;
  busy: boolean;
  micOk: boolean;
  onSubmit: () => void;
  onCancel: () => void;
}

export function Accusation({ state, draft, setDraft, listening, busy, micOk, onSubmit, onCancel }: AccusationProps) {
  const questions = ["Who did it?", "When and how was the stone swapped?", "Which three pieces of evidence prove it?"];
  const canNext = draft.step === 0 ? !!draft.who : draft.step === 1 ? draft.theory.trim().length > 8 : draft.evidence.length > 0;
  const toggle = (id: string) =>
    setDraft((d) => {
      const has = d.evidence.includes(id);
      if (!has && d.evidence.length >= 3) return d;
      return { ...d, evidence: has ? d.evidence.filter((e) => e !== id) : [...d.evidence, id] };
    });
  return (
    <div className="accuse">
      <div className="accuse-box">
        <div className="accuse-steps">
          {questions.map((q, i) => (
            <span key={q} className={i === draft.step ? "on" : i < draft.step ? "done" : ""}>{i + 1}</span>
          ))}
        </div>
        <h2>{questions[draft.step]}</h2>

        {draft.step === 0 && (
          <>
            <p className="accuse-help">{micOk ? "Hold Space and say a name, or pick one." : "Pick one."} Everyone is listening.</p>
            <div className="accuse-people">
              {state.suspects.map((s) => (
                <button key={s.id} className={draft.who === s.id ? "on" : ""} onClick={() => setDraft({ ...draft, who: s.id })}>
                  <img className="pixel" src={`/assets/face_${s.id}.png`} alt="" />
                  <b>{s.name}</b>
                  <small>{s.role}</small>
                </button>
              ))}
            </div>
          </>
        )}

        {draft.step === 1 && (
          <>
            <p className="accuse-help">{micOk ? "Hold Space and explain it in your own words, or type." : "Explain it in your own words."}</p>
            <textarea
              autoFocus
              value={draft.theory}
              placeholder="She swapped it at…"
              onChange={(e) => setDraft({ ...draft, theory: e.target.value })}
            />
          </>
        )}

        {draft.step === 2 && (
          <>
            <p className="accuse-help">Pick up to three from what you hold. Only evidence that proves the theory counts.</p>
            <div className="accuse-evidence">
              {state.tray.length === 0 && <p className="muted">You hold no evidence.</p>}
              {state.tray.map((c) => (
                <button key={c.id} className={draft.evidence.includes(c.id) ? "on" : ""} onClick={() => toggle(c.id)}>
                  <span className={`chip ${c.type}`}>{c.n}</span>
                  <span><b>{c.name}</b><small>{c.shows}</small></span>
                </button>
              ))}
            </div>
          </>
        )}

        <div className="accuse-foot">
          <span className={`mic ${listening ? "on" : ""}`}>{listening ? "● Listening…" : busy ? "…" : ""}</span>
          <button className="ghost" onClick={onCancel} disabled={busy}>Not yet <kbd>Esc</kbd></button>
          {draft.step > 0 && <button className="ghost" onClick={() => setDraft({ ...draft, step: (draft.step - 1) as 0 | 1 })} disabled={busy}>Back</button>}
          {draft.step < 2 ? (
            <button disabled={!canNext || busy} onClick={() => setDraft({ ...draft, step: (draft.step + 1) as 1 | 2 })}>Next <kbd>Enter</kbd></button>
          ) : (
            <button className="danger" disabled={busy || !draft.who} onClick={onSubmit}>{busy ? "The room holds its breath…" : "Make the accusation"}</button>
          )}
        </div>
      </div>
    </div>
  );
}

interface CaseFileProps {
  result: Result;
  state: PublicState;
  onAgain: () => void;
  onReplay: () => void;
}

export function CaseFile({ result, state, onAgain, onReplay }: CaseFileProps) {
  const max = result.parts.reduce((n, p) => n + p.max, 0);
  const good = result.ending === "case_closed" || result.ending === "proven";
  return (
    <div className="casefile-wrap">
      <div className="casefile">
        <header>
          <div>
            <div className="cf-kicker">Case file · Maison Verreaux · Lot 41, the Halcyon</div>
            <h1>{result.endingTitle}</h1>
            <div className="cf-accused">{result.accusedName ? `Accused: ${result.accusedName}` : "No accusation was made"} · closed at {state.clock}</div>
          </div>
          <div className={`cf-stamp ${good ? "good" : "bad"}`}>
            <small>Rank</small>
            <b>{result.rank}</b>
            {max > 0 && <span>{result.score} / {max}</span>}
          </div>
        </header>

        <div className="cf-cols">
          <section>
            <h3>What really happened</h3>
            <p className="cf-truth">{result.truth}</p>
            <ol className="cf-timeline">
              {result.replay.map((s, i) => (
                <li key={i} className={s.got ? "got" : "missed"}>
                  <span className="cf-dot" />
                  <span>{s.text}</span>
                </li>
              ))}
            </ol>
            <p className="cf-legend"><i className="got" /> you had this <i className="missed" /> you missed this</p>
          </section>
          <section>
            {result.parts.length > 0 && (
              <>
                <h3>Score</h3>
                <table className="cf-score">
                  <tbody>
                    {result.parts.map((p) => (
                      <tr key={p.label}>
                        <td>{p.label}</td>
                        <td className="cf-bar"><span style={{ width: `${(p.points / p.max) * 100}%` }} /></td>
                        <td className="num">{p.points} / {p.max}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
            <h3>Noor</h3>
            <p className="cf-quote">“{result.epilogue}”</p>
            {result.accusedLine && (
              <>
                <h3>{result.accusedName}</h3>
                <p className="cf-quote">“{result.accusedLine}”</p>
              </>
            )}
            <h3>The question that would have cracked it sooner</h3>
            <p className="cf-missed">{result.missedQuestion}</p>
            {state.f13?.caseFile && (
              <a className="cf-f13" href="/api/casefile.svg" target="_blank" rel="noreferrer">
                <img src="/api/casefile.svg" alt="The case file, drawn by F13" />
                <small>Drawn by F13 from this case file. Click to open.</small>
              </a>
            )}
          </section>
        </div>
        <footer>
          <button className="ghost" onClick={onReplay}>Watch the night again</button>
          <button onClick={onAgain}>Play again</button>
        </footer>
      </div>
    </div>
  );
}
