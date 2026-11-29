// Talking to the story-mode routes on the game server.
import type { ActResult, ArtProgress, SavedStory, ScenarioArchetype, StoryTurn, StoryView } from "../../shared/story";

export interface StoryBoot {
  view: StoryView;
  saved: SavedStory[];
  missingKeys: string[];
  doorWaitMs: number;
  archetypes: { id: ScenarioArchetype; label: string; blurb: string }[];
}

export interface MoveResult {
  ok: boolean;
  text?: string;
  waiting?: boolean;
  to?: string;
  progress?: ArtProgress;
  view: StoryView;
}

async function json<T>(url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, body === undefined ? undefined : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `The server answered ${response.status}.`);
  return data as T;
}

export const artUrl = (key: string, version: string | undefined) => `/api/story/art/${key}.png?v=${version ?? "code"}`;

export const storyApi = {
  boot: () => json<StoryBoot>("/api/story/state"),
  create: (theme: string, archetype: ScenarioArchetype | null) => json<{ view: StoryView }>("/api/story/new", { theme, archetype }),
  replay: (id: string) => json<{ view: StoryView }>("/api/story/new", { id }),
  begin: () => json<{ view: StoryView }>("/api/story/begin", {}),
  interact: (prop: string) => json<ActResult>("/api/story/interact", { prop }),
  use: (item: string, prop: string) => json<ActResult>("/api/story/use", { item, prop }),
  code: (prop: string, code: string) => json<ActResult>("/api/story/code", { prop, code }),
  move: (passage: string, force: boolean) => json<MoveResult>("/api/story/move", { passage, force }),
  travel: (room: string, force: boolean) => json<MoveResult>("/api/story/travel", { room, force }),
  accuse: (who: string, evidence: string[]) => json<{ ok: boolean; correct: boolean; text: string; view: StoryView }>("/api/story/accuse", { who, evidence }),
  hint: () => json<{ line: string }>("/api/story/hint", {}),

  async ask(who: string, text: string, picked: string[], on: (m: StoryTurn) => void): Promise<void> {
    const response = await fetch("/api/story/ask", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ who, text, picked }) });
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
        if (line) on(JSON.parse(line) as StoryTurn);
      }
    }
  },
};

export function listenStory(onView: (v: StoryView) => void): () => void {
  const source = new EventSource("/api/story/events");
  source.addEventListener("view", (e) => onView(JSON.parse((e as MessageEvent).data)));
  return () => source.close();
}
