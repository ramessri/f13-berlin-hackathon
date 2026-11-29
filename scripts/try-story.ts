// Writes one story with Gemini and prints it, with how long it took.
import { writeStory } from "../server/story/generate.ts";
const t = Date.now();
const story = await writeStory({ theme: process.argv[2] });
console.log(JSON.stringify(story, null, 2));
console.error(`written in ${((Date.now() - t) / 1000).toFixed(1)} s`);
