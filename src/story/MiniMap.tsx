// The map: the story's rooms where they stand on the grid, joined by their passages, showing
// what F13 has drawn and what it is drawing right now.
//   Rooms you have visited show a live thumbnail built from their real art (it fills in as
//   F13 finishes each picture) and can be clicked to go straight back there.
//   Rooms you have not reached stay fogged: only their name and how far F13 has got.
//   Locked passages are dashed with a padlock until something opens them.
import { useEffect, useRef, useState } from "react";
import type { ArtItem, PublicRoom, StoryView } from "../../shared/story";
import { artKey } from "../../shared/story";
import { PERSON_H, PROP_W, WORLD_H, WORLD_W, plan } from "./layout";
import { artUrl } from "./storyApi";

const secs = (ms: number) => `${Math.max(0, Math.round(ms / 1000))}s`;

function Mark({ item, now, receivedAt }: { item: ArtItem; now: number; receivedAt: number }) {
  const running = item.status === "running";
  const time = running ? secs((item.elapsed ?? 0) + (now - receivedAt)) : item.ms !== undefined ? secs(item.ms) : "";
  const icon = item.status === "done" ? "✓" : running ? "◌" : item.status === "failed" ? "✗" : "·";
  return (
    <li className={`mm-mark mm-${item.status}`} title={item.status === "failed" ? "F13 could not draw this; a stand-in is used" : undefined}>
      <span className="mm-icon">{icon}</span>
      <span className="mm-label">{item.label}</span>
      {time && <span className="mm-time">{time}</span>}
    </li>
  );
}

// A picture placed in the thumbnail the way it stands in the room.
function Sprite({ k, v, x, y, w, flash }: { k: string; v: string | undefined; x: number; y: number; w: number; flash: boolean }) {
  return (
    <img
      className={`mm-sprite ${flash ? "mm-flash" : ""}`}
      src={artUrl(k, v)}
      alt=""
      style={{ left: `${(x / 24) * 100}%`, top: `${(y / 15) * 100}%`, width: `${(w / WORLD_W) * 100}%` }}
    />
  );
}

function Thumb({ room, versions, flashing, player, here }: { room: PublicRoom; versions: Record<string, string>; flashing: Set<string>; player: { x: number; y: number } | null; here: boolean }) {
  const fp = plan(room.layout);
  const floor = artKey.floor(room.id), wall = artKey.wall(room.id);
  return (
    <div className="mm-thumb" style={{ backgroundImage: `url(${artUrl(wall, versions[wall])})` }}>
      <div className={`mm-floor ${flashing.has(floor) ? "mm-flash" : ""}`} style={{ backgroundImage: `url(${artUrl(floor, versions[floor])})` }} />
      {room.props.map((p, i) => {
        const at = fp.props[i % fp.props.length];
        const k = artKey.prop(p.id);
        return <Sprite key={p.id} k={k} v={versions[k]} x={at.x} y={at.y} w={PROP_W[p.size]} flash={flashing.has(k)} />;
      })}
      {room.characters.map((c, i) => {
        const at = fp.people[i % fp.people.length];
        const k = artKey.char(c.id);
        return <Sprite key={c.id} k={k} v={versions[k]} x={at.x} y={at.y} w={PERSON_H * 0.45} flash={flashing.has(k)} />;
      })}
      {here && player && <span className="mm-dot" style={{ left: `${player.x * 100}%`, top: `${player.y * 100}%` }} />}
      <span className="mm-light" style={{ background: `radial-gradient(circle at 50% 45%, ${room.light}22, transparent 70%)` }} />
    </div>
  );
}

export function MiniMap({ view, player, receivedAt, now, onTravel }: {
  view: StoryView; player: { x: number; y: number } | null; receivedAt: number; now: number; onTravel: (room: string) => void;
}) {
  const story = view.story!;
  const versions = view.art.versions;
  const items = view.art.items;
  const [open, setOpen] = useState<string | null>(null);

  // A picture that has just arrived flashes once.
  const seen = useRef<Record<string, string>>({});
  const [flashing, setFlashing] = useState<Set<string>>(new Set());
  useEffect(() => {
    const fresh = Object.keys(versions).filter((k) => seen.current[k] && seen.current[k] !== versions[k]);
    seen.current = { ...versions };
    if (fresh.length === 0) return;
    setFlashing((f) => new Set([...f, ...fresh]));
    const timer = window.setTimeout(() => setFlashing((f) => new Set([...f].filter((k) => !fresh.includes(k)))), 1300);
    return () => clearTimeout(timer);
  }, [versions]);

  const rooms = story.rooms;
  const cols = Math.max(...rooms.map((r) => r.pos.x)) + 1;
  const rows = Math.max(...rooms.map((r) => r.pos.y)) + 1;
  // Each grid cell holds one room card with a gap round it for the passages.
  const cellW = 100 / cols;
  const cardW = cellW * 0.8;
  // Height of the map as a fraction of its width: one card plus a gap per row.
  const aspect = rows * ((cardW / 100) * (WORLD_H / WORLD_W) + 0.07);
  const centre = (r: PublicRoom) => ({ x: (r.pos.x + 0.5) * cellW, y: ((r.pos.y + 0.5) / rows) * 100 });
  const links = new Map<string, { a: PublicRoom; b: PublicRoom; open: boolean }>();
  for (const r of rooms) {
    for (const d of r.doors) {
      if (links.has(d.passage)) continue;
      links.set(d.passage, { a: r, b: rooms.find((x) => x.id === d.to)!, open: d.open });
    }
  }

  const drawn = items.filter((i) => i.status === "done" || i.status === "failed").length;
  const drawing = items.filter((i) => i.status === "running");
  const nameOf = (id: string) => rooms.find((r) => r.id === id)?.name ?? id;

  return (
    <div className="mm" aria-label="Map of the story">
      <div className="mm-head">
        <span>Map</span>
        <span className="mm-total">F13 {drawn}/{items.length}</span>
      </div>

      <div className="mm-graph" style={{ paddingBottom: `${aspect * 100}%` }}>
        <svg className="mm-links" viewBox="0 0 100 100" preserveAspectRatio="none">
          {[...links.entries()].map(([id, l]) => {
            const a = centre(l.a), b = centre(l.b);
            return <line key={id} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className={l.open ? "open" : "shut"} vectorEffect="non-scaling-stroke" />;
          })}
        </svg>
        {[...links.entries()].filter(([, l]) => !l.open).map(([id, l]) => {
          const a = centre(l.a), b = centre(l.b);
          return <span key={id} className="mm-lock" style={{ left: `${(a.x + b.x) / 2}%`, top: `${(a.y + b.y) / 2}%` }} title="Locked">🔒</span>;
        })}
        {rooms.map((r) => {
          const c = centre(r);
          const here = r.id === view.room;
          const visited = view.visited.includes(r.id);
          const progress = view.art.rooms[r.id];
          const busy = items.some((it) => it.rooms.includes(r.id) && it.status === "running");
          return (
            <button
              key={r.id}
              className={`mm-room ${here ? "mm-here" : ""} ${visited ? "mm-visited" : "mm-unknown"}`}
              style={{ left: `${c.x}%`, top: `${c.y}%`, width: `${cardW}%` }}
              title={visited && !here ? `Go to ${r.name}` : r.name}
              onClick={() => (visited && !here ? onTravel(r.id) : setOpen(open === r.id ? null : r.id))}
            >
              {visited ? (
                <Thumb room={r} versions={versions} flashing={flashing} player={player} here={here} />
              ) : (
                <div className={`mm-fog ${busy ? "mm-fog-busy" : ""}`}>
                  <div className="mm-bar"><div style={{ width: `${progress && progress.total ? (progress.done / progress.total) * 100 : 0}%` }} /></div>
                </div>
              )}
              <span className="mm-name">{r.name}</span>
            </button>
          );
        })}
      </div>

      <div className="mm-now">
        {drawing.length ? <>Drawing: {drawing.map((d) => (d.rooms.length ? `${d.label} (${nameOf(d.rooms[0])})` : d.label)).join(", ")}</> : drawn === items.length ? <>Everything is drawn.</> : <>Waiting for F13…</>}
      </div>

      <ul className="mm-progress">
        {rooms.map((r) => {
          const p = view.art.rooms[r.id];
          return (
            <li key={r.id}>
              <button className={`mm-row ${open === r.id ? "on" : ""}`} onClick={() => setOpen(open === r.id ? null : r.id)}>
                <span className="mm-row-name">{r.name}</span>
                <span className="mm-row-bar"><span style={{ width: `${p && p.total ? (p.done / p.total) * 100 : 0}%` }} /></span>
                <span className="mm-row-n">{p ? `${p.done}/${p.total}` : ""}</span>
              </button>
              {open === r.id && (
                <ul className="mm-list">
                  {items.filter((it) => it.rooms.includes(r.id)).map((it) => <Mark key={it.key} item={it} now={now} receivedAt={receivedAt} />)}
                </ul>
              )}
            </li>
          );
        })}
        <li>
          <ul className="mm-list mm-cast">
            {items.filter((it) => it.rooms.length === 0).map((it) => <Mark key={it.key} item={it} now={now} receivedAt={receivedAt} />)}
          </ul>
        </li>
      </ul>
    </div>
  );
}
