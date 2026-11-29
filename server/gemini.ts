// Minimal Gemini client: one JSON call and one streaming text call.
import { config } from "./config.ts";

const BASE = "https://generativelanguage.googleapis.com/v1beta/models";

interface Options {
  model: string;
  system: string;
  user: string;
  temperature?: number;
  schema?: unknown;
  think?: boolean;
  timeoutMs?: number;
  maxTokens?: number;
}

function thinkingOff(model: string): Record<string, unknown> | null {
  if (/flash-lite/.test(model) && !/3\.1/.test(model)) return null; // already does not think
  if (/gemini-3\.[15]-/.test(model)) return { thinkingLevel: "minimal" };
  return { thinkingBudget: 0 };
}

function body(o: Options, json: boolean) {
  const generationConfig: Record<string, unknown> = {
    temperature: o.temperature ?? 0.2,
    maxOutputTokens: o.maxTokens ?? 800,
  };
  if (json) {
    generationConfig.responseMimeType = "application/json";
    if (o.schema) generationConfig.responseSchema = o.schema;
  }
  // The fast roles must not spend time thinking. Each model family switches it off differently.
  if (!o.think) {
    const off = thinkingOff(o.model);
    if (off) generationConfig.thinkingConfig = off;
  }
  return JSON.stringify({
    systemInstruction: { parts: [{ text: o.system }] },
    contents: [{ role: "user", parts: [{ text: o.user }] }],
    generationConfig,
    safetySettings: ["HARASSMENT", "HATE_SPEECH", "SEXUALLY_EXPLICIT", "DANGEROUS_CONTENT"].map((c) => ({
      category: `HARM_CATEGORY_${c}`,
      threshold: "BLOCK_ONLY_HIGH",
    })),
  });
}

async function post(o: Options, method: string, json: boolean): Promise<Response> {
  if (!config.geminiKey) throw new Error("No Gemini key in .env (GEMINI_API_KEY).");
  let last: Response | null = null;
  let failure: Error | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    let response: Response;
    try {
      response = await fetch(`${BASE}/${o.model}:${method}`, {
        method: "POST",
        headers: { "x-goog-api-key": config.geminiKey, "Content-Type": "application/json" },
        body: body(o, json),
        signal: AbortSignal.timeout(o.timeoutMs ?? 20_000),
      });
    } catch (error) {
      // The network dropped the request: try again rather than lose the turn.
      failure = error as Error;
      await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
      continue;
    }
    if (response.ok) return response;
    last = response;
    if (response.status !== 429 && response.status < 500) break;
    await response.arrayBuffer().catch(() => {});
    await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
  }
  if (!last) throw new Error(`Gemini could not be reached: ${failure?.message ?? "no answer"}`);
  const text = await last!.text().catch(() => "");
  throw new Error(`Gemini ${last!.status}: ${text.slice(0, 300)}`);
}

export async function geminiJson<T>(o: Options): Promise<T> {
  const response = await post(o, "generateContent", true);
  const data: any = await response.json();
  const text = data?.candidates?.[0]?.content?.parts?.map((p: any) => p.text ?? "").join("") ?? "";
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`Gemini returned something that is not JSON: ${text.slice(0, 200)}`);
  }
}

export async function* geminiStream(o: Options): AsyncGenerator<string> {
  const response = await post(o, "streamGenerateContent?alt=sse", false);
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const part of response.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(part, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      try {
        const data = JSON.parse(line.slice(5));
        const text = data?.candidates?.[0]?.content?.parts?.map((p: any) => (p.thought ? "" : p.text ?? "")).join("") ?? "";
        if (text) yield text;
        const finish = data?.candidates?.[0]?.finishReason;
        if (finish && finish !== "STOP") console.error(`Gemini stream ended early: ${finish}`);
      } catch {
        // a partial line: ignore
      }
    }
  }
}
