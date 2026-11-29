// Sound: the microphone (push-to-talk), spoken lines (queued, sentence by sentence),
// and small synthesised effects (footsteps, chime, thud, crickets, the clock).

let ctx: AudioContext | null = null;
export function audio(): AudioContext {
  if (!ctx) ctx = new AudioContext();
  if (ctx.state === "suspended") void ctx.resume();
  return ctx;
}

// ---------- microphone ----------

let micStream: MediaStream | null = null;
let micNode: ScriptProcessorNode | null = null;
let micSource: MediaStreamAudioSourceNode | null = null;
let chunks: Float32Array[] = [];
let recording = false;
let onChunk: ((pcm: Int16Array) => void) | null = null;
let resamplePos = 0; // fractional read position carried between buffers
export let micLevel = 0;

// 16 kHz, 16-bit mono from one microphone buffer, for streaming to the recogniser.
function to16k(data: Float32Array, rate: number): Int16Array {
  const ratio = rate / 16000;
  const out: number[] = [];
  let pos = resamplePos;
  while (pos + ratio <= data.length) {
    const a = Math.floor(pos), b = Math.floor(pos + ratio);
    let sum = 0;
    for (let j = a; j < b; j++) sum += data[j];
    out.push(Math.max(-1, Math.min(1, sum / Math.max(1, b - a))) * 32767);
    pos += ratio;
  }
  resamplePos = pos - data.length;
  return Int16Array.from(out);
}

export async function openMic(): Promise<boolean> {
  if (micStream) return true;
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
    const ac = audio();
    micSource = ac.createMediaStreamSource(micStream);
    micNode = ac.createScriptProcessor(4096, 1, 1);
    micNode.onaudioprocess = (e) => {
      const data = e.inputBuffer.getChannelData(0);
      if (!recording) return;
      chunks.push(new Float32Array(data));
      onChunk?.(to16k(data, ac.sampleRate));
      let peak = 0;
      for (let i = 0; i < data.length; i += 16) peak = Math.max(peak, Math.abs(data[i]));
      micLevel = peak;
    };
    const mute = ac.createGain();
    mute.gain.value = 0;
    micSource.connect(micNode);
    micNode.connect(mute);
    mute.connect(ac.destination);
    return true;
  } catch {
    micStream = null;
    return false;
  }
}

export const micReady = () => !!micStream;

// While recording, each buffer is also handed to onPcm as 16 kHz PCM so it can be streamed.
export function startRecording(onPcm?: (pcm: Int16Array) => void) {
  chunks = [];
  micLevel = 0;
  resamplePos = 0;
  onChunk = onPcm ?? null;
  recording = true;
}

// Returns a 16 kHz mono WAV, or null if nothing worth sending was recorded.
export function stopRecording(): Blob | null {
  recording = false;
  onChunk = null;
  micLevel = 0;
  const rate = audio().sampleRate;
  const total = chunks.reduce((n, c) => n + c.length, 0);
  if (total < rate * 0.35) return null;
  const all = new Float32Array(total);
  let o = 0;
  for (const c of chunks) {
    all.set(c, o);
    o += c.length;
  }
  chunks = [];
  const target = 16000, ratio = rate / target, n = Math.floor(all.length / ratio);
  const view = new DataView(new ArrayBuffer(44 + n * 2));
  const text = (at: number, s: string) => [...s].forEach((ch, i) => view.setUint8(at + i, ch.charCodeAt(0)));
  text(0, "RIFF"); view.setUint32(4, 36 + n * 2, true); text(8, "WAVE"); text(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, target, true); view.setUint32(28, target * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, "data"); view.setUint32(40, n * 2, true);
  let peak = 0;
  for (let i = 0; i < n; i++) {
    // Average the source samples that fall into this output sample.
    const a = Math.floor(i * ratio), b = Math.min(all.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = a; j < b; j++) sum += all[j];
    const v = Math.max(-1, Math.min(1, sum / Math.max(1, b - a)));
    peak = Math.max(peak, Math.abs(v));
    view.setInt16(44 + i * 2, v * 32767, true);
  }
  if (peak < 0.01) return null;
  return new Blob([view], { type: "audio/wav" });
}

// ---------- spoken lines ----------

// Speech arrives from the server as a WAV that is still being generated, so it has no
// length yet and an <audio> element will not play it. A Clip reads the PCM as it streams
// and schedules it on the audio context, which also means playback starts on the first bytes.
let speechGain: GainNode | null = null;
function speechOut(): GainNode {
  const ac = audio();
  if (!speechGain) {
    speechGain = ac.createGain();
    speechGain.connect(ac.destination);
  }
  return speechGain;
}

class Clip {
  private chunks: Float32Array[] = [];
  private sources: AudioBufferSourceNode[] = [];
  private ctrl = new AbortController();
  private rate = 48000;
  private loaded = false;
  private playing = false;
  private stopped = false;
  private nextT = 0;
  private onEnd: (() => void) | null = null;
  private timer = 0;
  private fallbackMs: number;
  private volume: number;

  constructor(url: string, text: string, volume = 1) {
    this.volume = volume;
    this.fallbackMs = 600 + text.length * 55;
    void this.load(url);
  }

  private async load(url: string) {
    let got = false;
    try {
      const response = await fetch(url, { signal: this.ctrl.signal });
      if (!response.ok || !response.body) throw new Error("no audio");
      const reader = response.body.getReader();
      let head: Uint8Array | null = new Uint8Array(0);
      let carry: number | null = null;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        let bytes: Uint8Array = value;
        if (head) {
          // Collect the WAV header first, then find where the samples begin.
          const joined: Uint8Array = new Uint8Array(head.length + bytes.length);
          joined.set(head);
          joined.set(bytes, head.length);
          if (joined.length < 44) {
            head = joined;
            continue;
          }
          const view = new DataView(joined.buffer);
          this.rate = view.getUint32(24, true) || 48000;
          let at = 44;
          for (let i = 12; i + 8 <= Math.min(joined.length, 512); i++) {
            if (joined[i] === 0x64 && joined[i + 1] === 0x61 && joined[i + 2] === 0x74 && joined[i + 3] === 0x61) {
              at = i + 8;
              break;
            }
          }
          bytes = joined.subarray(at);
          head = null;
        }
        if (carry !== null) {
          const joined: Uint8Array = new Uint8Array(bytes.length + 1);
          joined[0] = carry;
          joined.set(bytes, 1);
          bytes = joined;
          carry = null;
        }
        if (bytes.length % 2) {
          carry = bytes[bytes.length - 1];
          bytes = bytes.subarray(0, bytes.length - 1);
        }
        if (!bytes.length) continue;
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const samples = new Float32Array(bytes.length / 2);
        for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
        got = true;
        this.chunks.push(samples);
        if (this.playing) this.schedule(samples);
      }
    } catch {
      // Stopped, or the voice service failed: the caption still shows.
    }
    this.loaded = true;
    if (this.playing) this.finish(got);
  }

  private schedule(samples: Float32Array) {
    if (this.stopped) return;
    const ac = audio();
    const buffer = ac.createBuffer(1, samples.length, this.rate);
    buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
    const src = ac.createBufferSource();
    src.buffer = buffer;
    const g = ac.createGain();
    g.gain.value = this.volume;
    src.connect(g).connect(speechOut());
    const at = Math.max(ac.currentTime + 0.03, this.nextT);
    src.start(at);
    this.nextT = at + buffer.duration;
    this.sources.push(src);
  }

  private finish(hadAudio: boolean) {
    const ac = audio();
    const wait = hadAudio ? Math.max(0, this.nextT - ac.currentTime) * 1000 + 120 : this.fallbackMs;
    this.timer = window.setTimeout(() => this.end(), wait);
  }

  private end() {
    const done = this.onEnd;
    this.onEnd = null;
    done?.();
  }

  play(onEnd: () => void) {
    this.onEnd = onEnd;
    this.playing = true;
    this.nextT = 0;
    for (const c of this.chunks) this.schedule(c);
    if (this.loaded) this.finish(this.chunks.length > 0);
  }

  stop() {
    this.stopped = true;
    this.ctrl.abort();
    clearTimeout(this.timer);
    for (const s of this.sources) {
      try {
        s.stop();
      } catch {
        // already finished
      }
    }
    this.end();
  }
}

interface Spoken {
  clip: Clip;
  onStart?: () => void;
  onEnd?: () => void;
}
let queue: Spoken[] = [];
let current: Spoken | null = null;
export const isSpeaking = () => current !== null;

// Story mode speaks through its own endpoint, with its own cast.
let ttsBase = "/api/tts";
export const setTtsBase = (base: string) => {
  ttsBase = base;
};
export const ttsUrl = (who: string, text: string) => `${ttsBase}?who=${encodeURIComponent(who)}&t=${encodeURIComponent(text)}`;

// Fetches a line ahead of time so the server has it cached when it is needed.
export function preload(who: string, text: string) {
  void fetch(ttsUrl(who, text)).then((r) => r.arrayBuffer()).catch(() => {});
}

// A short sound outside the queue: the "Hmm" before an answer. Returns a function that stops it.
export function murmur(who: string, text: string): () => void {
  const clip = new Clip(ttsUrl(who, text), text, 0.8);
  clip.play(() => {});
  return () => clip.stop();
}

function next() {
  current = queue.shift() ?? null;
  if (!current) return;
  const item = current;
  item.onStart?.();
  item.clip.play(() => {
    item.onEnd?.();
    if (current === item) next();
  });
}

// Queues a line. Its audio starts loading at once, so it is usually ready when its turn comes.
export function say(who: string, text: string, opts: { onStart?: () => void; onEnd?: () => void } = {}): Promise<void> {
  return new Promise((resolve) => {
    const clip = new Clip(ttsUrl(who, text), text);
    queue.push({ clip, onStart: opts.onStart, onEnd: () => { opts.onEnd?.(); resolve(); } });
    if (!current) next();
  });
}

// Stops whoever is talking, mid-sentence, and drops everything still waiting to be said.
export function hush() {
  const pending = queue;
  queue = [];
  const item = current;
  current = null;
  item?.clip.stop();
  for (const q of pending) q.clip.stop(), q.onEnd?.();
}

// ---------- effects ----------

let muted = false;
export const setMuted = (m: boolean) => {
  muted = m;
  if (ambience) ambience.gain.value = m ? 0 : 0.5;
  speechOut().gain.value = m ? 0 : 1;
};

function noise(seconds: number): AudioBuffer {
  const ac = audio();
  const buffer = ac.createBuffer(1, Math.floor(ac.sampleRate * seconds), ac.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return buffer;
}

function burst(freq: number, q: number, seconds: number, gain: number, type: BiquadFilterType = "bandpass") {
  if (muted) return;
  const ac = audio();
  const src = ac.createBufferSource();
  src.buffer = noise(seconds);
  const filter = ac.createBiquadFilter();
  filter.type = type;
  filter.frequency.value = freq;
  filter.Q.value = q;
  const g = ac.createGain();
  g.gain.setValueAtTime(gain, ac.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + seconds);
  src.connect(filter).connect(g).connect(ac.destination);
  src.start();
}

function tone(freq: number, seconds: number, gain: number, type: OscillatorType = "sine", delay = 0) {
  if (muted) return;
  const ac = audio();
  const osc = ac.createOscillator();
  osc.type = type;
  osc.frequency.value = freq;
  const g = ac.createGain();
  const t = ac.currentTime + delay;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.015);
  g.gain.exponentialRampToValueAtTime(0.0001, t + seconds);
  osc.connect(g).connect(ac.destination);
  osc.start(t);
  osc.stop(t + seconds + 0.05);
}

export const sfx = {
  // Footsteps change between grass, gravel, stone and wood.
  footstep(surface: string) {
    const v = 0.9 + Math.random() * 0.2;
    if (surface === "grass") burst(900 * v, 0.7, 0.09, 0.05, "lowpass");
    else if (surface === "gravel") burst(2600 * v, 1.2, 0.07, 0.07);
    else if (surface === "stone") burst(1500 * v, 6, 0.05, 0.1);
    else {
      burst(260 * v, 4, 0.08, 0.2);
      tone(120 * v, 0.06, 0.05, "triangle");
    }
  },
  // A lock opened.
  chime() {
    tone(880, 0.5, 0.08);
    tone(1318.5, 0.7, 0.06, "sine", 0.09);
  },
  // A clue is pinned to the board.
  thud() {
    burst(140, 2, 0.16, 0.5, "lowpass");
    tone(70, 0.14, 0.2, "triangle");
  },
  bell() {
    for (const [f, g] of [[1046, 0.12], [1568, 0.07], [2093, 0.05], [2637, 0.03]]) tone(f, 1.6, g);
  },
  lantern() {
    burst(3200, 3, 0.05, 0.03);
    tone(520 + Math.random() * 80, 0.12, 0.015);
  },
  tick() {
    burst(2400, 9, 0.03, 0.09);
  },
  ping(good: boolean) {
    if (good) {
      tone(660, 0.4, 0.07);
      tone(990, 0.5, 0.05, "sine", 0.08);
    } else {
      tone(196, 0.5, 0.09, "triangle");
    }
  },
  // The half-second "thinking" sound before a suspect answers: a breath.
  breath() {
    burst(700, 0.6, 0.32, 0.035, "bandpass");
  },
  blip() {
    tone(440, 0.07, 0.04, "square");
  },
};

// Crickets and a distant clock in the garden. The tick speeds up after 05:00.
let ambience: GainNode | null = null;
let cricketTimer = 0;
let tickTimer = 0;
let tickEvery = 1000;
let outdoors = true;

export function startAmbience() {
  if (ambience) return;
  const ac = audio();
  ambience = ac.createGain();
  ambience.gain.value = muted ? 0 : 0.5;
  ambience.connect(ac.destination);
  const chirp = () => {
    if (!ambience || muted || !outdoors) return;
    const base = 4200 + Math.random() * 500;
    const pulses = 3 + Math.floor(Math.random() * 3);
    for (let i = 0; i < pulses; i++) {
      const osc = ac.createOscillator();
      osc.frequency.value = base;
      const g = ac.createGain();
      const t = ac.currentTime + i * 0.055;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.012, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.04);
      osc.connect(g).connect(ambience);
      osc.start(t);
      osc.stop(t + 0.06);
    }
  };
  cricketTimer = window.setInterval(() => Math.random() < 0.6 && chirp(), 420);
  const tick = () => {
    if (!muted) sfx.tick();
    tickTimer = window.setTimeout(tick, tickEvery);
  };
  tickTimer = window.setTimeout(tick, tickEvery);
}

export function setAmbience(opts: { outdoors?: boolean; fastClock?: boolean }) {
  if (opts.outdoors !== undefined) outdoors = opts.outdoors;
  if (opts.fastClock !== undefined) tickEvery = opts.fastClock ? 480 : 1000;
}

export function stopAmbience() {
  clearInterval(cricketTimer);
  clearTimeout(tickTimer);
  ambience?.disconnect();
  ambience = null;
}
