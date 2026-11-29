// The case notebook in the sidebar: what to keep in mind (codes you have been shown, locked
// ways and what they need), then everything that happened, newest first: what people told
// you, what you found and read, doors that opened, hints, and every conversation in short.
import { useEffect, useRef, useState } from "react";
import type { JournalEntry, PinnedNote } from "../../shared/story";

type Filter = "all" | "clues" | "talk" | "hints";

const TAG: Record<JournalEntry["kind"], string> = {
  clue: "Clue", found: "Found", code: "Code", talk: "Talk", hint: "Hint", unlock: "Open",
};

const inFilter = (e: JournalEntry, f: Filter) =>
  f === "all" || (f === "clues" && ["clue", "found", "code", "unlock"].includes(e.kind)) || (f === "talk" && e.kind === "talk") || (f === "hints" && e.kind === "hint");

export function Notebook({ journal, pinned }: { journal: JournalEntry[]; pinned: PinnedNote[] }) {
  const [filter, setFilter] = useState<Filter>("all");
  // Entries that arrived since the last look glow for a moment.
  const seen = useRef(journal.length);
  const [fresh, setFresh] = useState(0);
  useEffect(() => {
    if (journal.length > seen.current) {
      setFresh(seen.current);
      seen.current = journal.length;
      const timer = window.setTimeout(() => setFresh(journal.length), 2500);
      return () => clearTimeout(timer);
    }
    seen.current = journal.length;
  }, [journal.length]);

  const shown = journal.filter((e) => inFilter(e, filter)).reverse();
  const count = (f: Filter) => journal.filter((e) => inFilter(e, f)).length;

  return (
    <div className="nb">
      <p className="sm-label">Case notebook</p>

      {pinned.length > 0 && (
        <div className="nb-pinned">
          <p className="nb-pinned-title">Keep in mind</p>
          {pinned.map((p, i) => (
            <div key={i} className={`nb-pin nb-pin-${p.kind}`}>
              {p.kind === "code" ? <span className="nb-code">{p.text}</span> : <span className="nb-lock">🔒 {p.text}</span>}
              <span className="nb-pin-detail">{p.detail}</span>
            </div>
          ))}
        </div>
      )}

      <div className="nb-filters">
        {(["all", "clues", "talk", "hints"] as Filter[]).map((f) => (
          <button key={f} className={`nb-filter ${filter === f ? "on" : ""}`} onClick={() => setFilter(f)}>
            {f === "all" ? "All" : f === "clues" ? "Clues" : f === "talk" ? "Talk" : "Hints"} <small>{count(f)}</small>
          </button>
        ))}
      </div>

      <ol className="nb-log">
        {shown.length === 0 && <li className="nb-empty">Nothing yet. What people tell you, what you find, codes and hints all land here.</li>}
        {shown.map((e) => (
          <li key={e.n} className={`nb-entry nb-k-${e.kind} ${e.n > fresh ? "nb-new" : ""}`}>
            <div className="nb-meta">
              <span className="nb-tag">{TAG[e.kind]}</span>
              {e.who && <b>{e.who}</b>}
              <span className="nb-room">{e.roomName}</span>
            </div>
            <p>{e.text}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}
