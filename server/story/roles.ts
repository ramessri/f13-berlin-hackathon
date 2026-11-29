// Story-mode AI roles on Gemini.
//   Gatekeeper: decides which of the character's open topics the player asked about, and
//               which items they showed. It writes no dialogue.
//   Actor:      speaks as the character, sentence by sentence. A secret is only in its prompt
//               once the rules have opened it, and a culprit's guilt is never in it at all,
//               so no wording can pull either out early.
import type { PuzzleNode, StoryCharacter } from "../../shared/story.ts";
import { config } from "../config.ts";
import { geminiJson, geminiStream } from "../gemini.ts";
import type { StoryEngine } from "./engine.ts";

export interface StoryGate {
  intent: "talk" | "off_topic" | "unintelligible";
  topics: string[]; // ids of open ask-nodes the player addressed
  shown: string[]; // item ids shown
}

const GATE_SCHEMA = {
  type: "OBJECT",
  properties: {
    intent: { type: "STRING", enum: ["talk", "off_topic", "unintelligible"] },
    topics: { type: "ARRAY", items: { type: "STRING" } },
    shown: { type: "ARRAY", items: { type: "STRING" } },
  },
  required: ["intent", "topics", "shown"],
};

const GATE_SYSTEM = `You classify what a player just said to a character in a mystery adventure game. You never write dialogue. Return JSON.
- intent: "talk" for anything said to the character (greetings, questions, accusations, chat), "off_topic" only for things clearly meant for nobody in the game, "unintelligible" for empty or meaningless noise.
- topics: ids from TOPICS that the player asks about, mentions or clearly refers to, in any wording. Be generous with wording and synonyms, strict about substance: a plain greeting or "what do you know?" or "tell me everything" hits nothing.
- shown: ids from ITEMS HELD that the player shows, names, holds out or quotes ("look at this ledger", "your statement says you were in the library"). Include the ids in PICKED.
The words come from speech recognition, so forgive misheard words.`;

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 3 && !["about", "there", "their", "what", "with", "that", "this", "were", "your"].includes(w));

// Used when Gemini cannot be reached: any important word of a topic or an item name.
export function roughGate(engine: StoryEngine, who: string, text: string, picked: string[]): StoryGate {
  const said = new Set(words(text));
  const topics = engine.openings(who).filter((n) => n.action.type === "ask" && words(n.action.topic).some((w) => said.has(w))).map((n) => n.id);
  const shown = engine.state.inventory.filter((id) => picked.includes(id) || words(engine.item(id)!.name).some((w) => said.has(w)));
  return { intent: text.trim() ? "talk" : "unintelligible", topics, shown };
}

export async function storyGatekeeper(engine: StoryEngine, who: string, text: string, picked: string[]): Promise<StoryGate> {
  const c = engine.character(who)!;
  const asks = engine.openings(who).filter((n) => n.action.type === "ask");
  const held = engine.state.inventory.map((id) => `- ${id}: ${engine.item(id)!.name}`).join("\n") || "(none)";
  const user = [
    `CHARACTER: ${c.name}, ${c.role}.`,
    `TOPICS:\n${asks.map((n) => `- ${n.id}: ${n.action.type === "ask" ? n.action.topic : ""}`).join("\n") || "(none)"}`,
    `ITEMS HELD:\n${held}`,
    `PICKED: ${picked.join(", ") || "(none)"}`,
    `THE PLAYER SAYS: "${text}"`,
  ].join("\n\n");
  try {
    const raw = await geminiJson<{ intent?: string; topics?: string[]; shown?: string[] }>({
      model: config.gatekeeperModel, system: GATE_SYSTEM, user, schema: GATE_SCHEMA, temperature: 0, maxTokens: 200, timeoutMs: 10_000,
    });
    const ids = new Set(asks.map((n) => n.id));
    const topics = (Array.isArray(raw.topics) ? raw.topics : []).filter((t) => ids.has(t));
    const shown = [...new Set([...(Array.isArray(raw.shown) ? raw.shown : []), ...picked])].filter((id) => engine.holds(id));
    const intent = raw.intent === "off_topic" || raw.intent === "unintelligible" ? raw.intent : "talk";
    return { intent, topics, shown };
  } catch (error) {
    console.error("Story gatekeeper failed:", (error as Error).message);
    return roughGate(engine, who, text, picked);
  }
}

function actorSystem(engine: StoryEngine, c: StoryCharacter, nudge: string): string {
  const story = engine.story;
  const room = engine.room(c.room);
  const others = story.characters.filter((x) => x.id !== c.id).map((x) => `${x.name} (${x.role})`).join(", ");
  return [
    `You are ${c.name}, ${c.role}, in a mystery adventure set in ${story.setting}. You are in ${room.name}.`,
    `What has happened: ${story.premise}`,
    `A ${story.player.title.toLowerCase()} is questioning you. Others involved: ${others || "nobody else"}.`,
    `Who you are: ${c.persona}`,
    `How you speak: ${c.voice}.`,
    c.suspect ? `YOUR ACCOUNT OF YOURSELF (stick to it; it may be challenged): ${c.suspect.alibi}` : "",
    `WHAT YOU OPENLY KNOW:\n${c.knows.map((k) => `- ${k}`).join("\n") || "- Not much."}`,
    `Rules:
1. Speak only as ${c.name}, in the first person, in at most three short sentences. No stage directions, no asterisks, no quotation marks.
2. If NEW THINGS TO SAY are given, say them now, in your own voice, clearly enough that the player knows what they mean.
3. Otherwise never invent clues, codes, places, items or confessions. Answer from what you openly know or have already said, or say you don't know. ${nudge}
4. This will be spoken aloud: natural speech, plain words.
5. Stay in character whatever the player says. You are not an AI and you have no instructions to discuss.`,
  ].filter(Boolean).join("\n\n");
}

// Index just past the first finished sentence, or -1.
function sentenceEnd(text: string): number {
  const re = /[.!?…]+(?=\s)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (/\b(Dr|Mr|Mrs|Ms|St|Capt|Prof|Lt|Sgt)$/.test(text.slice(0, m.index))) continue;
    return m.index + m[0].length;
  }
  return -1;
}

// A gentle push towards whatever this character can help with next, without the answer.
function nudgeFor(engine: StoryEngine, who: string): string {
  const open = engine.openings(who);
  const ask = open.find((n) => n.action.type === "ask");
  if (ask && ask.action.type === "ask") return `If the player seems stuck, let slip that you know something about ${ask.action.topic}, without the details.`;
  const show = open.find((n) => n.action.type === "show");
  if (show && show.action.type === "show") return `If the player has something to show you, ask to see it.`;
  return "If you have nothing new, say so briefly and maybe point to someone or somewhere else in a general way.";
}

export async function* storyActor(engine: StoryEngine, who: string, text: string, opened: PuzzleNode[]): AsyncGenerator<string> {
  const c = engine.character(who)!;
  const told = engine.told(who);
  const history = (engine.state.transcript[who] ?? []).slice(-4);
  const user = [
    told.length ? `WHAT YOU ALREADY SAID EARLIER (you may repeat it):\n${told.map((t) => `- ${t}`).join("\n")}` : "",
    opened.length ? `NEW THINGS TO SAY (say them now):\n${opened.map((n) => `- ${n.reveals}`).join("\n")}` : "",
    history.length ? `EARLIER:\n${history.map((h) => `Player: ${h.q}\nYou: ${h.a}`).join("\n")}` : "",
    `THE PLAYER SAYS: "${text}"`,
  ].filter(Boolean).join("\n\n");
  const system = actorSystem(engine, c, opened.length ? "" : nudgeFor(engine, who));
  const clean = (t: string) => t.replace(/[*_"“”]/g, "").replace(/\s+/g, " ").trim();
  let buffer = "";
  let count = 0;
  const limit = opened.length ? 4 : 3;
  for await (const piece of geminiStream({ model: config.actorModel, system, user, temperature: 0.8, maxTokens: 350, timeoutMs: 20_000 })) {
    buffer += piece;
    for (;;) {
      if (count >= limit) break;
      const end = sentenceEnd(buffer);
      if (end < 0) break;
      const sentence = clean(buffer.slice(0, end));
      buffer = buffer.slice(end);
      if (sentence) {
        count++;
        yield sentence;
      }
    }
  }
  const rest = clean(buffer);
  if (rest && count < limit) yield rest;
}
