// Keys and settings, read once from .env.
import { existsSync } from "node:fs";
import path from "node:path";
import { ROOT } from "./truth.ts";

const envFile = path.join(ROOT, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const env = (name: string, fallback = "") => (process.env[name] ?? fallback).trim();

export const config = {
  port: Number(env("PORT", "4400")),
  // 127.0.0.1 keeps the game on this laptop. HOST=0.0.0.0 lets other devices on the same network open it.
  host: env("HOST", "127.0.0.1"),
  f13Key: env("ESPRESSO_API_KEY") || env("F13_API_KEY"),
  f13Base: env("ESPRESSO_BASE_URL", "https://ls-espresso-openai-yezmxbhcwq-ew.a.run.app/v1").replace(/\/+$/, ""),
  geminiKey: env("GEMINI_API_KEY"),
  gradiumKey: env("GRADIUM") || env("GRADIUM_API_KEY"),
  gradiumBase: env("GRADIUM_BASE_URL", "https://api.gradium.ai/api").replace(/\/+$/, ""),
  gatekeeperModel: env("GATEKEEPER_MODEL", "gemini-3.5-flash-lite"),
  actorModel: env("ACTOR_MODEL", "gemini-3.5-flash"),
  judgeModel: env("JUDGE_MODEL", "gemini-3.8-flash"),
  // Story mode: the model that writes a whole mystery before the game starts.
  storyModel: env("STORY_MODEL", "gemini-3.5-flash"),
  // Story mode: how long the door waits for the next room's art before letting the player in.
  doorWaitMs: Number(env("DOOR_WAIT_MS", "20000")),
  // Live F13 redraws of the board and timeline. Set F13_LIVE=0 to use only the code-drawn pages.
  f13Live: env("F13_LIVE", "1") !== "0",
  cacheDir: path.join(ROOT, "cache"),
  savesDir: path.join(ROOT, "saves"),
};

export function missingKeys(): string[] {
  const out: string[] = [];
  if (!config.f13Key) out.push("ESPRESSO_API_KEY (F13)");
  if (!config.geminiKey) out.push("GEMINI_API_KEY");
  if (!config.gradiumKey) out.push("GRADIUM");
  return out;
}
