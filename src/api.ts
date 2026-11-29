// Talking to the game server.
import type { AssetInfo, PublicState, TurnMessage } from "../shared/types";

export interface Boot {
  state: PublicState;
  missingKeys: string[];
  assets: AssetInfo[];
  briefing: string[];
}

async function json<T>(url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, body === undefined ? undefined : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `The server answered ${response.status}.`);
  return data as T;
}

export const api = {
  boot: () => json<Boot>("/api/state"),
  fresh: () => json<{ state: PublicState }>("/api/new", {}),
  briefing: () => json("/api/briefing", {}),
  start: () => json<{ state: PublicState }>("/api/start", {}),
  search: (place: string) => json<{ cost: number; line: string; found: string[]; state: PublicState }>("/api/search", { place }),
  hint: () => json<{ cost: number; line: string; state: PublicState }>("/api/hint", {}),
  accuseBegin: () => json<{ state: PublicState }>("/api/accuse/begin", {}),
  accuseCancel: () => json<{ state: PublicState }>("/api/accuse/cancel", {}),
  accuse: (who: string, theory: string, evidence: string[]) => json<{ state: PublicState }>("/api/accuse", { who, theory, evidence }),
  finish: () => json<{ state: PublicState }>("/api/finish", {}),
  save: (slot: string) => json("/api/save", { slot }),
  load: (slot: string) => json<{ state: PublicState }>("/api/load", { slot }),

  async transcribe(wav: Blob): Promise<string> {
    const response = await fetch("/api/stt", { method: "POST", headers: { "Content-Type": "audio/wav" }, body: wav });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Could not transcribe that.");
    return data.text ?? "";
  },

  // Sends one question and calls back for each message as it streams in.
  // topic is the id of a guided-mode topic, when the question came from one.
  async ask(suspect: string, text: string, picked: string[], topic: string | null, on: (m: TurnMessage) => void): Promise<void> {
    const response = await fetch("/api/ask", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ suspect, text, picked, topic }) });
    if (!response.ok || !response.body) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || `The server answered ${response.status}.`);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) on(JSON.parse(line) as TurnMessage);
      }
    }
  },
};

// Push-to-talk, streamed: audio goes to the server while the key is held, so the words are
// ready a moment after it is released. finish() gives null if the stream failed.
export function speechStream() {
  let pending: Int16Array[] = [];
  let failed = false;
  const opened: Promise<string | null> = fetch("/api/stt/open", { method: "POST" })
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => d?.id ?? null)
    .catch(() => null);
  let chain: Promise<void> = Promise.resolve();
  const flush = () => {
    if (pending.length === 0) return;
    const total = pending.reduce((n, c) => n + c.length, 0);
    const all = new Int16Array(total);
    let o = 0;
    for (const c of pending) {
      all.set(c, o);
      o += c.length;
    }
    pending = [];
    chain = chain.then(async () => {
      const id = await opened;
      if (!id || failed) {
        failed = true;
        return;
      }
      try {
        const r = await fetch(`/api/stt/chunk?id=${id}`, { method: "POST", body: all.buffer });
        const d = await r.json();
        if (!d.ok) failed = true;
      } catch {
        failed = true;
      }
    });
  };
  const timer = window.setInterval(flush, 180);
  return {
    push(pcm: Int16Array) {
      pending.push(pcm);
    },
    async finish(): Promise<string | null> {
      clearInterval(timer);
      flush();
      await chain;
      const id = await opened;
      if (!id) return null;
      try {
        const r = await fetch(`/api/stt/close?id=${id}`, { method: "POST" });
        const d = await r.json();
        return d.ok && !failed ? String(d.text ?? "") : null;
      } catch {
        return null;
      }
    },
  };
}

export function listen(onState: (s: PublicState) => void, onFolder: (f: NonNullable<PublicState["f13"]>) => void): () => void {
  const source = new EventSource("/api/events");
  source.addEventListener("state", (e) => onState(JSON.parse((e as MessageEvent).data)));
  source.addEventListener("folder", (e) => onFolder(JSON.parse((e as MessageEvent).data)));
  return () => source.close();
}
