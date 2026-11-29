// The case folder: evidence board, alibi timeline and documents.
// The game holds each page as data. For every page there are two drawings:
//   - an F13 drawing, requested with the full current data after each change, and
//   - a plain drawing made here by code, shown at once and whenever F13 is slow.
import type { Bar } from "../shared/types.ts";
import { assetPng } from "./assets.ts";
import type { Engine } from "./engine.ts";
import { toMin } from "./truth.ts";

const IVORY = "#F3EBD8", BRASS = "#C8A24A", NAVY = "#0E1A2B", RED = "#C8372D", PAPER = "#FBF6E9";
const FONT = `font-family="'Courier New', Courier, monospace"`;

export const FOLDER_STYLE =
  "Style: a clean printed document on ivory paper #F3EBD8, brass #C8A24A lines, dark navy #0E1A2B typewriter text, alarm red #C8372D only where stated. Thin even lines, no gradients, no shadows.";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function wrap(text: string, max: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    if ((line + " " + word).trim().length > max && line) {
      out.push(line);
      line = word;
    } else line = (line + " " + word).trim();
  }
  if (line) out.push(line);
  return out;
}

// ---------- evidence board ----------

export function boardPrompt(engine: Engine): string {
  const st = engine.state;
  const suspects = engine.truth.suspects.map((s) => `${s.name} (${s.role})`).join("; ");
  const cards = st.board.cards.map((id) => engine.clue(id)!);
  const name = (id: string) => engine.suspect(id)?.name ?? engine.clue(id)?.name ?? id;
  const strings = st.board.strings
    .filter((s) => st.board.cards.includes(s.from))
    .map((s) => `${name(s.from)} to ${name(s.to)} in ${s.colour === "red" ? "red" : "brass"}`);
  return [
    `Create a diagram of a detective's investigation board titled "Evidence board - Four Minutes Dark".`,
    `Top row, five suspect cards in this order: ${suspects}.`,
    cards.length ? `Below, clue cards in this order: ${cards.map((c) => `"${c.name}: ${c.shows}"`).join("; ")}.` : "No clue cards yet.",
    strings.length ? `Strings connect: ${strings.join("; ")}. Red strings mean a contradiction.` : "",
    st.board.newest ? `The newest card is "${name(st.board.newest)}": draw it slightly larger.` : "",
    FOLDER_STYLE,
  ].filter(Boolean).join(" ");
}

export function boardSvg(engine: Engine): string {
  const st = engine.state;
  const W = 1200, H = 780;
  const suspects = engine.truth.suspects;
  const sx = (i: number) => 60 + i * 228;
  const SW = 168, SH = 150, SY = 70;
  let out = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`;
  out += `<rect width="${W}" height="${H}" fill="${IVORY}"/><rect x="14" y="14" width="${W - 28}" height="${H - 28}" fill="none" stroke="${BRASS}" stroke-width="2"/>`;
  out += `<text x="40" y="48" ${FONT} font-size="20" font-weight="bold" fill="${NAVY}" letter-spacing="2">EVIDENCE BOARD</text>`;
  out += `<text x="${W - 40}" y="48" ${FONT} font-size="14" fill="${NAVY}" text-anchor="end">${esc(engine.clock)} · ${st.board.cards.length} clue${st.board.cards.length === 1 ? "" : "s"} pinned</text>`;

  // Clue cards, up to five per row.
  const cards = st.board.cards.map((id) => engine.clue(id)!);
  const CW = 204, CH = 118, PER = 5;
  const pos = new Map<string, { x: number; y: number; w: number; h: number }>();
  cards.forEach((c, i) => {
    const row = Math.floor(i / PER), col = i % PER;
    const inRow = Math.min(PER, cards.length - row * PER);
    const x0 = (W - (inRow * (CW + 20) - 20)) / 2;
    pos.set(c.id, { x: x0 + col * (CW + 20), y: 330 + row * (CH + 26), w: CW, h: CH });
  });

  // Strings first, so the cards sit on top of them.
  for (const s of st.board.strings) {
    const from = pos.get(s.from);
    const to = suspects.findIndex((x) => x.id === s.to);
    if (!from || to < 0) continue;
    const x1 = from.x + from.w / 2, y1 = from.y + 6, x2 = sx(to) + SW / 2, y2 = SY + SH - 2;
    const mid = (y1 + y2) / 2 + 26;
    out += `<path d="M${x1} ${y1} C ${x1} ${mid}, ${x2} ${mid}, ${x2} ${y2}" fill="none" stroke="${s.colour === "red" ? RED : BRASS}" stroke-width="${s.colour === "red" ? 3 : 2.2}" stroke-linecap="round" opacity="0.92"/>`;
  }

  suspects.forEach((s, i) => {
    const x = sx(i);
    const reds = st.board.strings.filter((b) => b.to === s.id && b.colour === "red" && pos.has(b.from)).length;
    const face = assetPng(`face_${s.id}`);
    out += `<rect x="${x}" y="${SY}" width="${SW}" height="${SH}" fill="${PAPER}" stroke="${reds ? RED : NAVY}" stroke-width="${reds ? 2.5 : 1.5}"/>`;
    if (face) out += `<image x="${x + SW / 2 - 40}" y="${SY + 10}" width="80" height="80" href="data:image/png;base64,${face.png.toString("base64")}" style="image-rendering:pixelated"/>`;
    out += `<text x="${x + SW / 2}" y="${SY + 112}" ${FONT} font-size="15" font-weight="bold" fill="${NAVY}" text-anchor="middle">${esc(s.name)}</text>`;
    out += `<text x="${x + SW / 2}" y="${SY + 132}" ${FONT} font-size="11.5" fill="${NAVY}" text-anchor="middle">${esc(s.role)}</text>`;
    out += `<circle cx="${x + SW / 2}" cy="${SY}" r="6" fill="${BRASS}" stroke="${NAVY}" stroke-width="1"/>`;
    if (reds) out += `<text x="${x + SW - 8}" y="${SY + 18}" ${FONT} font-size="13" font-weight="bold" fill="${RED}" text-anchor="end">${reds} ✕</text>`;
  });

  if (cards.length === 0) {
    out += `<text x="${W / 2}" y="440" ${FONT} font-size="16" fill="${NAVY}" opacity="0.55" text-anchor="middle">Nothing pinned yet. Ask a precise question.</text>`;
  }
  for (const c of cards) {
    const p = pos.get(c.id)!;
    const newest = st.board.newest === c.id;
    const red = st.board.strings.some((s) => s.from === c.id && s.colour === "red");
    const g = newest ? `transform="translate(${p.x + p.w / 2} ${p.y + p.h / 2}) scale(1.06) translate(${-(p.x + p.w / 2)} ${-(p.y + p.h / 2)})"` : "";
    out += `<g ${g}><rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" fill="${PAPER}" stroke="${newest ? BRASS : NAVY}" stroke-width="${newest ? 3 : 1.2}"/>`;
    out += `<circle cx="${p.x + p.w / 2}" cy="${p.y + 6}" r="5" fill="${red ? RED : BRASS}" stroke="${NAVY}" stroke-width="1"/>`;
    out += `<text x="${p.x + 10}" y="${p.y + 28}" ${FONT} font-size="12.5" font-weight="bold" fill="${NAVY}">${c.n}. ${esc(c.name)}</text>`;
    wrap(c.shows, 30).slice(0, 5).forEach((line, i) => {
      out += `<text x="${p.x + 10}" y="${p.y + 46 + i * 14}" ${FONT} font-size="10.5" fill="${NAVY}">${esc(line)}</text>`;
    });
    out += `<text x="${p.x + p.w - 8}" y="${p.y + p.h - 8}" ${FONT} font-size="9.5" fill="${NAVY}" opacity="0.6" text-anchor="end">${c.type}</text></g>`;
  }
  out += `<g transform="translate(40 ${H - 40})"><line x1="0" y1="0" x2="34" y2="0" stroke="${BRASS}" stroke-width="2.2"/><text x="42" y="4" ${FONT} font-size="11.5" fill="${NAVY}">touches</text><line x1="130" y1="0" x2="164" y2="0" stroke="${RED}" stroke-width="3"/><text x="172" y="4" ${FONT} font-size="11.5" fill="${NAVY}">contradicts their story</text></g>`;
  return out + "</svg>";
}

// ---------- alibi timeline ----------

const T0 = 19 * 60, T1 = 24 * 60;
const minOf = (t: string) => {
  const m = toMin(t);
  return m < T0 ? m + 24 * 60 : m; // "00:00" is the end of the night
};

function rows(engine: Engine) {
  return [...engine.truth.suspects.map((s) => ({ id: s.id as string, label: s.name })), { id: "case", label: "Display case" }];
}

// Verified bars that overlap for the same person are one fact told twice: keep the first.
function tidy(bars: Bar[]): Bar[] {
  const out: Bar[] = [];
  for (const b of bars) {
    const twin = out.find(
      (x) => x.who === b.who && x.status === b.status && b.status !== "claimed" && minOf(x.start) < minOf(b.end) && minOf(b.start) < minOf(x.end),
    );
    if (!twin) out.push({ ...b });
    else if (b.status === "disproved") {
      if (minOf(b.start) < minOf(twin.start)) twin.start = b.start;
      if (minOf(b.end) > minOf(twin.end)) twin.end = b.end;
    }
  }
  return out;
}

export function timelinePrompt(engine: Engine): string {
  const all = tidy(engine.state.timeline);
  const name = (id: string) => (id === "case" ? "Display case" : engine.suspect(id)?.name.split(" ")[0] ?? id);
  const bars = all.map((b) => `${name(b.who)} ${b.start} to ${b.end} "${b.status === "disproved" ? "story broken" : b.place}" (${b.status})`);
  return [
    `Create a Gantt chart titled "Alibi timeline - the night of the sale".`,
    `X axis: clock time from 19:00 to 00:00 with a tick every hour, labelled as clock times.`,
    `Six rows in this order: ${rows(engine).map((r) => name(r.id)).join(", ")}.`,
    bars.length ? `Bars: ${bars.join("; ")}.` : "No bars yet.",
    `Colour claimed bars pale yellow, verified bars dark gold and disproved bars red.`,
    `Add a shaded vertical band from 23:40 to 23:44 labelled "blackout".`,
    FOLDER_STYLE,
  ].join(" ");
}

export function timelineSvg(engine: Engine): string {
  const W = 1200, LEFT = 170, RIGHT = 40, TOP = 96, ROW = 104;
  const list = rows(engine);
  const H = TOP + list.length * ROW + 70;
  const x = (min: number) => LEFT + ((Math.max(T0, Math.min(T1, min)) - T0) / (T1 - T0)) * (W - LEFT - RIGHT);
  const bars = tidy(engine.state.timeline);
  let out = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`;
  out += `<defs><pattern id="hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="7" height="7" fill="${PAPER}"/><line x1="0" y1="0" x2="0" y2="7" stroke="${BRASS}" stroke-width="3.2"/></pattern></defs>`;
  out += `<rect width="${W}" height="${H}" fill="${IVORY}"/><rect x="14" y="14" width="${W - 28}" height="${H - 28}" fill="none" stroke="${BRASS}" stroke-width="2"/>`;
  out += `<text x="40" y="48" ${FONT} font-size="20" font-weight="bold" fill="${NAVY}" letter-spacing="2">ALIBI TIMELINE</text>`;
  out += `<text x="${W - 40}" y="48" ${FONT} font-size="14" fill="${NAVY}" text-anchor="end">the night of the sale, 19:00 to midnight</text>`;
  for (let m = T0; m <= T1; m += 30) {
    const hour = m % 60 === 0;
    out += `<line x1="${x(m)}" y1="${TOP - 8}" x2="${x(m)}" y2="${TOP + list.length * ROW}" stroke="${NAVY}" stroke-width="${hour ? 0.8 : 0.4}" opacity="${hour ? 0.35 : 0.18}"/>`;
    if (hour) out += `<text x="${x(m)}" y="${TOP - 14}" ${FONT} font-size="12" fill="${NAVY}" text-anchor="middle">${String(Math.floor(m / 60) % 24).padStart(2, "0")}:00</text>`;
  }
  // The blackout band.
  const bx = x(23 * 60 + 40), bw = Math.max(5, x(23 * 60 + 44) - bx);
  out += `<rect x="${bx}" y="${TOP - 8}" width="${bw}" height="${list.length * ROW + 8}" fill="${NAVY}" opacity="0.85"/>`;
  out += `<text x="${bx + bw / 2}" y="${TOP + list.length * ROW + 18}" ${FONT} font-size="11.5" font-weight="bold" fill="${NAVY}" text-anchor="middle">blackout 23:40-23:44</text>`;

  list.forEach((r, i) => {
    const y = TOP + i * ROW;
    out += `<line x1="30" y1="${y + ROW}" x2="${W - 30}" y2="${y + ROW}" stroke="${BRASS}" stroke-width="0.8" opacity="0.7"/>`;
    out += `<text x="40" y="${y + 30}" ${FONT} font-size="14" font-weight="bold" fill="${NAVY}">${esc(r.label)}</text>`;
    if (r.id !== "case") out += `<text x="40" y="${y + 47}" ${FONT} font-size="10" fill="${NAVY}" opacity="0.6">says / is shown</text>`;
    const mine = bars.filter((b) => b.who === r.id);
    // Lane 1: what they say (hatched), and where that has been broken (red).
    for (const b of mine.filter((b) => b.status === "claimed")) {
      const x0 = x(minOf(b.start)), w = Math.max(4, x(minOf(b.end)) - x0);
      out += `<rect x="${x0}" y="${y + 12}" width="${w}" height="20" fill="url(#hatch)" stroke="${BRASS}" stroke-width="1"/>`;
      out += `<text x="${x0 + 8}" y="${y + 26}" ${FONT} font-size="11" fill="${NAVY}" font-weight="bold" paint-order="stroke" stroke="${PAPER}" stroke-width="3">${esc(b.place)}</text>`;
    }
    for (const b of mine.filter((b) => b.status === "disproved")) {
      const x0 = x(minOf(b.start)), w = Math.max(6, x(minOf(b.end)) - x0);
      out += `<rect x="${x0}" y="${y + 10}" width="${w}" height="24" fill="${RED}"/>`;
    }
    // Lane 2: what is verified (solid), with labels staggered underneath.
    const solid = mine.filter((b) => b.status === "verified").sort((a, b) => minOf(a.start) - minOf(b.start));
    const lineEnd = [0, 0, 0]; // where the last label on each line ends
    for (const b of solid) {
      const x0 = x(minOf(b.start)), w = Math.max(6, x(minOf(b.end)) - x0);
      out += `<rect x="${x0}" y="${y + 40}" width="${w}" height="16" fill="${BRASS}" stroke="${NAVY}" stroke-width="0.8"/>`;
      const label = `${b.start} ${b.place}`;
      const width = label.length * 6.4;
      const right = x0 + width > W - RIGHT;
      const from = right ? x0 + w - width : x0;
      let line = lineEnd.findIndex((end) => from > end + 8);
      if (line < 0) line = lineEnd.indexOf(Math.min(...lineEnd));
      lineEnd[line] = from + width;
      const ly = y + 70 + line * 13;
      out += `<line x1="${x0 + 1}" y1="${y + 56}" x2="${x0 + 1}" y2="${ly - 9}" stroke="${NAVY}" stroke-width="0.6" opacity="0.6"/>`;
      out += `<text x="${right ? x0 + w : x0}" y="${ly}" ${FONT} font-size="10.5" fill="${NAVY}" text-anchor="${right ? "end" : "start"}" paint-order="stroke" stroke="${IVORY}" stroke-width="3">${esc(label)}</text>`;
    }
  });
  const ly = H - 34;
  out += `<g transform="translate(40 ${ly})"><rect x="0" y="-11" width="34" height="14" fill="url(#hatch)" stroke="${BRASS}"/><text x="42" y="1" ${FONT} font-size="11.5" fill="${NAVY}">claimed</text>`;
  out += `<rect x="130" y="-11" width="34" height="14" fill="${BRASS}" stroke="${NAVY}" stroke-width="0.8"/><text x="172" y="1" ${FONT} font-size="11.5" fill="${NAVY}">verified</text>`;
  out += `<rect x="262" y="-11" width="34" height="14" fill="${RED}"/><text x="304" y="1" ${FONT} font-size="11.5" fill="${NAVY}">claim broken</text></g>`;
  return out + "</svg>";
}

// ---------- documents ----------

export function docPrompt(engine: Engine, clueId: string): string | null {
  const doc = engine.truth.documents[clueId];
  return doc ? `${doc.prompt} ${FOLDER_STYLE}` : null;
}

export function docSvg(engine: Engine, clueId: string): string | null {
  const clue = engine.clue(clueId);
  if (!clue) return null;
  const lines = engine.truth.documents[clueId]?.lines ?? [clue.name.toUpperCase(), ...wrap(clue.shows, 52)];
  const W = 640, H = Math.max(300, 120 + lines.length * 26);
  let out = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`;
  out += `<rect width="${W}" height="${H}" fill="${PAPER}"/><rect x="10" y="10" width="${W - 20}" height="${H - 20}" fill="none" stroke="${BRASS}" stroke-width="1.5"/>`;
  lines.forEach((line, i) => {
    const head = i === 0;
    const hot = /BASEMENT|VAULT CORRIDOR|30\.71|-0\.31|FINAL DEMAND|14,500,000|timer/i.test(line) && !head;
    out += `<text x="34" y="${54 + i * 26 + (i > 0 ? 14 : 0)}" ${FONT} font-size="${head ? 16 : 13.5}" font-weight="${head || hot ? "bold" : "normal"}" fill="${hot ? RED : NAVY}" xml:space="preserve">${esc(line)}</text>`;
    if (head) out += `<line x1="34" y1="66" x2="${W - 34}" y2="66" stroke="${BRASS}" stroke-width="1.5"/>`;
  });
  out += `<text x="${W - 34}" y="${H - 24}" ${FONT} font-size="10" fill="${NAVY}" opacity="0.55" text-anchor="end">Exhibit ${clue.n} · ${esc(clue.name)}</text>`;
  return out + "</svg>";
}

// ---------- case file ----------

export function caseFilePrompt(engine: Engine): string | null {
  const r = engine.state.result;
  if (!r) return null;
  return [
    `Create an infographic titled "Case file: Four Minutes Dark".`,
    `Verdict: ${r.endingTitle}. Rank: ${r.rank}. Score: ${r.score} out of 105.`,
    `Score breakdown as a bar chart: ${r.parts.map((p) => `${p.label} ${p.points} of ${p.max}`).join("; ") || "none"}.`,
    `Timeline of what really happened: ${r.replay.map((s) => s.text.replace(/\s+/g, " ")).join(" | ")}.`,
    FOLDER_STYLE,
  ].join(" ");
}
