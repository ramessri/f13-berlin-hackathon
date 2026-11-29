// The walkable world: tiles, props, people, the night tint and its lantern light,
// plus the three scripted sequences (briefing, accusation line-up, replay of the night).
import Phaser from "phaser";
import type { AssetInfo, PublicState, ReplayStep, SuspectId } from "../../shared/types";
import { bus, controls } from "../bus";
import {
  ACCUSATION_PLAYER, ACCUSATION_ROW, BELL_SPOT, BRIEFING_WALK, COLS, INGRID_ON_TERRACE, LAWYER_SPOT, MAP, PLACE_SPOTS,
  REPLAY_SPOTS, ROWS, START, SUSPECT_SPOTS, TILE, areaAt, isBlocked, surface,
} from "./map";
import type { Spot } from "./map";

export const VIEW_W = 768;
export const VIEW_H = 480;
const SPEED = 118;
const REACH = 1.55; // tiles: how close counts as "next to"
const SUSPECTS: SuspectId[] = ["margaux", "dieter", "celeste", "tomas", "ingrid"];

export type Near = { type: "suspect" | "place" | "bell"; id: string } | null;

interface Person {
  id: string;
  sprite: Phaser.GameObjects.Image;
  marker: Phaser.GameObjects.Text;
  home: Spot;
}

const px = (t: number) => t * TILE;
const sleep = (scene: Phaser.Scene, ms: number) => new Promise<void>((r) => scene.time.delayedCall(ms, () => r()));

export class World extends Phaser.Scene {
  assets: AssetInfo[] = [];
  player!: Phaser.GameObjects.Image;
  people = new Map<string, Person>();
  lawyer!: Phaser.GameObjects.Image;
  sparkles = new Map<string, Phaser.GameObjects.Image>();
  flags = new Map<string, Phaser.GameObjects.Image>();
  propsById = new Map<string, Phaser.GameObjects.Image>();
  night!: Phaser.GameObjects.RenderTexture;
  stamp!: Phaser.GameObjects.Image;
  warm: Phaser.GameObjects.Image[] = [];
  state: PublicState | null = null;
  near: Near = null;
  area = "";
  walkT = 0;
  stepT = 0;
  lightsOn = 999;
  flicker = 0;
  darkness = 0.7;
  scripted = false; // a sequence is playing: the player cannot walk
  skip = false;
  ghosts: Phaser.GameObjects.GameObject[] = [];
  briefLine = -1; // which of Noor's briefing lines is being spoken

  constructor() {
    super("world");
  }

  init(data: { assets: AssetInfo[] }) {
    this.assets = data.assets;
  }

  preload() {
    for (const a of this.assets) {
      this.load.image(a.key, `/assets/${a.key}.png`);
      if (a.kind === "char") this.load.image(`${a.key}_b`, `/assets/${a.key}_b.png`);
    }
  }

  create() {
    // Ground: every tile stamped once into one big texture.
    const ground = this.add.renderTexture(0, 0, COLS * TILE, ROWS * TILE).setOrigin(0).setDepth(0);
    ground.beginDraw();
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        let tile = MAP.ground[y][x];
        // A wall cell shows its face only where a floor lies in front of it; otherwise its roof.
        if (tile === "wall" && (y + 1 >= ROWS || MAP.ground[y + 1][x] === "wall")) tile = "roof";
        ground.batchDraw(tile, x * TILE, y * TILE);
      }
    }
    ground.endDraw();

    // Soft edges where two kinds of ground meet, and a shadow under wall faces.
    const edges = this.add.graphics().setDepth(1);
    const soft = new Set(["dirt", "water", "paving", "grass_flowers"]);
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        const t = MAP.ground[y][x];
        if (t === "wall" || t === "roof" || t === "garden_wall") continue;
        const up = MAP.ground[y - 1]?.[x];
        if (up === "wall" || up === "garden_wall") {
          edges.fillStyle(0x000000, 0.28).fillRect(x * TILE, y * TILE, TILE, 5);
        }
        if (t === "water" || t === "dirt") {
          const colour = t === "water" ? 0x1d4f86 : 0x6d5233;
          edges.fillStyle(colour, 0.55);
          if (MAP.ground[y - 1]?.[x] !== t && !soft.has(MAP.ground[y - 1]?.[x] ?? "") ) edges.fillRect(x * TILE, y * TILE, TILE, 3);
          if (MAP.ground[y + 1]?.[x] !== t && MAP.ground[y + 1]?.[x] !== "dirt" && MAP.ground[y + 1]?.[x] !== "water") edges.fillRect(x * TILE, y * TILE + TILE - 3, TILE, 3);
          if (MAP.ground[y][x - 1] !== t && MAP.ground[y][x - 1] !== "dirt" && MAP.ground[y][x - 1] !== "water") edges.fillRect(x * TILE, y * TILE, 3, TILE);
          if (MAP.ground[y][x + 1] !== t && MAP.ground[y][x + 1] !== "dirt" && MAP.ground[y][x + 1] !== "water") edges.fillRect(x * TILE + TILE - 3, y * TILE, 3, TILE);
        }
      }
    }

    // Props, drawn bottom-centred on their footprint and sorted by their base line.
    for (const p of MAP.props) {
      const cx = px(p.x) + px(Math.max(1, p.w)) / 2;
      const by = px(p.y + 1);
      const img = this.add.image(cx, by, p.key).setOrigin(0.5, 1).setDepth(p.flat ? 2 : 10 + by);
      this.shadow(cx, by, img.width * 0.42, p.flat || p.y <= 1 ? 0 : 0.22);
      if (p.id) this.propsById.set(p.id, img);
    }

    // People.
    for (const id of SUSPECTS) this.people.set(id, this.person(id, SUSPECT_SPOTS[id]));
    this.lawyer = this.add.image(px(LAWYER_SPOT.x), px(LAWYER_SPOT.y), "lawyer").setOrigin(0.5, 1).setVisible(false);
    this.lawyer.setDepth(10 + this.lawyer.y);

    this.player = this.add.image(px(START.x), px(START.y), "investigator").setOrigin(0.5, 1);

    // Sparkles on searchable spots, and the bell.
    for (const [id, spot] of Object.entries(PLACE_SPOTS)) {
      const s = this.add.image(px(spot.x), px(spot.y) - 10, "sparkle").setDepth(6000).setVisible(false);
      this.tweens.add({ targets: s, scale: { from: 0.55, to: 1.1 }, alpha: { from: 0.55, to: 1 }, angle: { from: -12, to: 12 }, yoyo: true, repeat: -1, duration: 620, ease: "Sine.inOut" });
      this.sparkles.set(id, s);
      const f = this.add.image(px(spot.x) + 12, px(spot.y) + 2, "flag").setOrigin(0.5, 1).setVisible(false);
      f.setDepth(10 + f.y);
      this.flags.set(id, f);
    }

    // Night: a dark blue layer over the view, with circles of light cut out of it.
    this.makeLightTexture();
    this.stamp = this.make.image({ key: "light", add: false }).setOrigin(0.5);
    for (const l of MAP.lights) {
      const w = this.add.image(px(l.x), px(l.y), "light").setBlendMode(Phaser.BlendModes.ADD).setTint(0xffb347).setAlpha(0).setDepth(8000);
      w.setScale((l.r * 1.5) / 128);
      this.warm.push(w);
    }
    this.night = this.add.renderTexture(0, 0, VIEW_W, VIEW_H).setOrigin(0).setScrollFactor(0).setDepth(9000);

    const cam = this.cameras.main;
    cam.setBounds(0, 0, COLS * TILE, ROWS * TILE);
    cam.setRoundPixels(true);
    cam.startFollow(this.player, true, 0.12, 0.12, 0, 24);

    bus.emit("world-ready", this);
  }

  private shadow(x: number, y: number, r: number, alpha: number) {
    if (alpha <= 0) return;
    this.add.ellipse(x, y - 2, r * 2, Math.max(6, r * 0.6), 0x000000, alpha).setDepth(3);
  }

  private person(id: string, at: Spot): Person {
    const sprite = this.add.image(px(at.x), px(at.y), id).setOrigin(0.5, 1);
    sprite.setDepth(10 + sprite.y);
    const marker = this.add.text(sprite.x, sprite.y - 54, "", { fontFamily: "monospace", fontSize: "20px", fontStyle: "bold", color: "#ffffff", stroke: "#0E1A2B", strokeThickness: 5 }).setOrigin(0.5, 1).setDepth(7000);
    this.tweens.add({ targets: marker, y: "-=4", yoyo: true, repeat: -1, duration: 500, ease: "Sine.inOut" });
    return { id, sprite, marker, home: at };
  }

  private makeLightTexture() {
    const size = 256;
    const tex = this.textures.createCanvas("light", size, size)!;
    const ctx = tex.getContext();
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(0.45, "rgba(255,255,255,0.78)");
    g.addColorStop(0.8, "rgba(255,255,255,0.22)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    tex.refresh();
  }

  // ---------- state from the server ----------

  setState(state: PublicState) {
    const before = this.state;
    this.state = state;
    for (const [id, s] of this.sparkles) s.setVisible(state.places.includes(id) && state.phase === "investigation");
    for (const [id, f] of this.flags) f.setVisible(state.flagged.includes(id));
    for (const id of ["ice1", "ice2", "ice3"]) this.propsById.get(id)?.setVisible(!state.world.iceGone);
    this.lawyer.setVisible(state.world.lawyerHere);
    for (const id of SUSPECTS) {
      const p = this.people.get(id)!;
      const m = state.markers[id];
      p.marker.setText(m === "lie" ? "!" : m === "press" ? "?" : m === "lawyer" ? "…" : "");
      p.marker.setColor(m === "lie" ? "#ff5a4d" : m === "press" ? "#ffd75e" : "#cfd6e4");
      // Someone who has asked for a lawyer turns their back on you.
      p.sprite.setTint(state.guard[id] >= 100 ? 0x6a6f8a : 0xffffff);
    }
    if (!this.scripted && state.phase === "investigation") {
      const ingrid = this.people.get("ingrid")!;
      const at = state.world.ingridOnTerrace ? INGRID_ON_TERRACE : SUSPECT_SPOTS.ingrid;
      if (ingrid.home !== at) {
        ingrid.home = at;
        this.place(ingrid, at);
      }
    }
    // Lanterns flicker at each scheduled event, echoing the blackout.
    if (before && state.eventsFired.length > before.eventsFired.length) this.flicker = 2200;
    // The night tint lifts toward dawn.
    const dawn = 1 - Math.max(0, Math.min(1, state.minutesLeft / 330));
    this.darkness = 0.72 - dawn * 0.42;
  }

  private place(p: Person, at: Spot) {
    p.sprite.setPosition(px(at.x), px(at.y)).setDepth(10 + px(at.y));
    p.marker.setPosition(p.sprite.x, p.sprite.y - 54);
  }

  spotOf(id: string): Spot {
    const p = this.people.get(id);
    return p ? { x: p.sprite.x / TILE, y: p.sprite.y / TILE } : START;
  }

  // ---------- every frame ----------

  update(_time: number, delta: number) {
    const dt = Math.min(50, delta) / 1000;
    if (!this.scripted && !controls.frozen) this.walk(dt);
    else this.player.setTexture("investigator");
    this.player.setDepth(10 + this.player.y);
    this.lookAround();
    this.drawNight(delta);
  }

  private walk(dt: number) {
    let { dx, dy } = controls;
    if (dx === 0 && dy === 0) {
      this.player.setTexture("investigator");
      this.walkT = 0;
      return;
    }
    const len = Math.hypot(dx, dy);
    dx = (dx / len) * SPEED * dt;
    dy = (dy / len) * SPEED * dt;
    const free = (x: number, y: number) => {
      // The investigator's feet: a small box at the base of the sprite.
      for (const [ox, oy] of [[-9, -10], [9, -10], [-9, -1], [9, -1]]) {
        if (isBlocked(Math.floor((x + ox) / TILE), Math.floor((y + oy) / TILE))) return false;
      }
      // People block the way, but never trap you: stepping away from someone is always allowed.
      for (const p of this.people.values()) {
        if (Math.abs(p.sprite.x - x) < 16 && Math.abs(p.sprite.y - y) < 12) {
          const now = Math.hypot(p.sprite.x - this.player.x, p.sprite.y - this.player.y);
          if (Math.hypot(p.sprite.x - x, p.sprite.y - y) < now) return false;
        }
      }
      return true;
    };
    if (free(this.player.x + dx, this.player.y)) this.player.x += dx;
    if (free(this.player.x, this.player.y + dy)) this.player.y += dy;
    if (dx !== 0) this.player.setFlipX(dx < 0);
    this.walkT += dt;
    this.player.setTexture(Math.floor(this.walkT / 0.16) % 2 ? "investigator_b" : "investigator");
    this.stepT -= dt;
    if (this.stepT <= 0) {
      this.stepT = 0.3;
      const tile = MAP.ground[Math.floor((this.player.y - 4) / TILE)]?.[Math.floor(this.player.x / TILE)] ?? "grass";
      bus.emit("footstep", surface(tile));
    }
  }

  private lookAround() {
    const tx = this.player.x / TILE, ty = (this.player.y - 6) / TILE;
    const area = areaAt(Math.floor(tx), Math.floor(ty));
    if (area !== this.area) {
      this.area = area;
      bus.emit("area", area);
    }
    let near: Near = null;
    let best = REACH;
    if (!this.scripted && this.state?.phase === "investigation") {
      for (const p of this.people.values()) {
        const d = Math.hypot(p.sprite.x / TILE - tx, (p.sprite.y - 6) / TILE - ty);
        if (d < best) {
          best = d;
          near = { type: "suspect", id: p.id };
        }
        // People turn to face you when you come close.
        if (d < 4 && (this.state?.guard[p.id as SuspectId] ?? 0) < 100) p.sprite.setFlipX(this.player.x < p.sprite.x);
      }
      // A person within reach always wins over a spot on the ground, so a sparkle that
      // appears mid-conversation cannot pull you out of it.
      if (!near) {
        for (const [id, s] of this.sparkles) {
          if (!s.visible) continue;
          const spot = PLACE_SPOTS[id];
          const d = Math.hypot(spot.x - tx, spot.y - ty);
          if (d < best) {
            best = d;
            near = { type: "place", id };
          }
        }
        const bell = Math.hypot(BELL_SPOT.x - tx, BELL_SPOT.y - ty);
        if (bell < Math.min(best, 1.4)) near = { type: "bell", id: "bell" };
      }
    }
    if (near?.type !== this.near?.type || near?.id !== this.near?.id) {
      this.near = near;
      bus.emit("near", near);
    }
  }

  private drawNight(delta: number) {
    const cam = this.cameras.main;
    this.flicker = Math.max(0, this.flicker - delta);
    const flick = this.flicker > 0 ? (Math.random() < 0.35 ? 0.25 : 0.8 + Math.random() * 0.2) : 1;
    this.night.clear();
    this.night.fill(0x0a1236, this.darkness);
    const cut = (wx: number, wy: number, r: number) => {
      const sx = wx - cam.scrollX, sy = wy - cam.scrollY;
      if (sx < -r || sy < -r || sx > VIEW_W + r || sy > VIEW_H + r) return;
      this.stamp.setScale(r / 128);
      this.night.erase(this.stamp, sx, sy);
    };
    MAP.lights.forEach((l, i) => {
      const on = l.order < 0 || l.order < this.lightsOn;
      const breathe = 1 + Math.sin(this.time.now / 700 + i * 1.7) * 0.03;
      this.warm[i].setAlpha(on ? 0.2 * flick * Math.min(1, this.darkness * 1.6) : 0);
      if (on) cut(px(l.x), px(l.y), l.r * flick * breathe);
    });
    // The investigator carries a small pool of light, so they are never lost in the dark.
    cut(this.player.x, this.player.y - 16, 58);
  }

  // ---------- scripted sequences ----------

  private tweenTo(target: Phaser.GameObjects.Image, to: Spot, ms: number): Promise<void> {
    return new Promise((resolve) => {
      target.setFlipX(px(to.x) < target.x);
      this.tweens.add({
        targets: target, x: px(to.x), y: px(to.y), duration: this.skip ? 1 : ms, ease: "Linear",
        onUpdate: () => target.setDepth(10 + target.y),
        onComplete: () => resolve(),
      });
    });
  }

  private pan(to: Spot, ms: number): Promise<void> {
    const cam = this.cameras.main;
    cam.stopFollow();
    return new Promise((resolve) => {
      cam.pan(px(to.x), px(to.y), this.skip ? 1 : ms, "Sine.easeInOut", true, (_c, progress) => {
        if (progress >= 1) resolve();
      });
    });
  }

  private async wait(ms: number) {
    const end = this.time.now + ms;
    while (this.time.now < end && !this.skip) await sleep(this, 60);
  }

  // Briefing: lanterns come on one by one, the investigator walks in, the camera visits each suspect.
  async playBriefing(onBeat: (beat: string) => void): Promise<void> {
    this.scripted = true;
    this.skip = false;
    this.briefLine = -1;
    this.lightsOn = 0;
    const savedDark = this.darkness;
    this.darkness = 0.93;
    this.player.setPosition(px(BRIEFING_WALK[0].x), px(BRIEFING_WALK[0].y));
    this.cameras.main.centerOn(this.player.x, this.player.y - 60);
    const lanterns = MAP.lights.filter((l) => l.order >= 0).length;
    const lighting = (async () => {
      for (let i = 1; i <= lanterns; i++) {
        this.lightsOn = i;
        bus.emit("lantern");
        await this.wait(520);
      }
    })();
    await this.wait(1400);
    onBeat("walk");
    const walking = (async () => {
      const flip = this.time.addEvent({ delay: 160, loop: true, callback: () => this.player.setTexture(this.player.texture.key === "investigator" ? "investigator_b" : "investigator") });
      await this.tweenTo(this.player, BRIEFING_WALK[1], 3600);
      flip.remove();
      this.player.setTexture("investigator");
    })();
    await Promise.all([lighting, walking]);
    this.tweens.add({ targets: this, darkness: savedDark, duration: 2500 });
    // Hold the camera on the investigator until Noor starts naming the five suspects.
    const hold = this.time.now + 22_000;
    while (this.briefLine < 2 && this.time.now < hold && !this.skip) await sleep(this, 80);
    onBeat("suspects");
    for (const id of SUSPECTS) {
      if (this.skip) break;
      bus.emit("briefing-suspect", id);
      await this.pan({ x: SUSPECT_SPOTS[id].x, y: SUSPECT_SPOTS[id].y - 1 }, 1500);
      await this.wait(1700);
    }
    bus.emit("briefing-suspect", null);
    await this.pan({ x: this.player.x / TILE, y: this.player.y / TILE - 0.8 }, 1400);
    this.endSequence(savedDark);
  }

  private endSequence(darkness = this.darkness) {
    this.lightsOn = 999;
    this.darkness = darkness;
    this.tweens.killTweensOf(this);
    this.cameras.main.startFollow(this.player, true, 0.12, 0.12, 0, 24);
    this.scripted = false;
    this.skip = false;
  }

  skipSequence() {
    this.skip = true;
  }

  // Accusation: everyone gathers in the sale room, five suspects in a row.
  async gather(): Promise<void> {
    this.scripted = true;
    this.skip = false;
    const moves = SUSPECTS.map((id) => {
      const p = this.people.get(id)!;
      p.marker.setVisible(false);
      return this.tweenTo(p.sprite, ACCUSATION_ROW[id], 900).then(() => {
        p.sprite.setFlipX(false);
      });
    });
    moves.push(this.tweenTo(this.player, ACCUSATION_PLAYER, 900));
    await Promise.all([this.pan({ x: 11.5, y: 7.2 }, 900), ...moves]);
  }

  // If the accusation is called off, everyone goes back to where they were.
  disperse() {
    for (const id of SUSPECTS) {
      const p = this.people.get(id)!;
      p.marker.setVisible(true);
      this.place(p, p.home);
    }
    this.endSequence();
  }

  // Reveal: the map replays the night. Each real event lights up, brass if the player had it, red if not.
  async playReveal(steps: ReplayStep[], onStep: (i: number) => void): Promise<void> {
    this.scripted = true;
    this.skip = false;
    const savedDark = this.darkness;
    this.darkness = 0.3;
    for (const id of SUSPECTS) {
      const p = this.people.get(id)!;
      p.marker.setVisible(false);
      this.place(p, p.home === INGRID_ON_TERRACE ? SUSPECT_SPOTS.ingrid : SUSPECT_SPOTS[id]);
    }
    for (let i = 0; i < steps.length; i++) {
      if (this.skip) break;
      const step = steps[i];
      const spot = REPLAY_SPOTS[step.at] ?? SUSPECT_SPOTS[step.who] ?? START;
      const colour = step.got ? 0xc8a24a : 0xc8372d;
      const actor = this.people.get(step.who);
      onStep(i);
      await this.pan({ x: spot.x, y: spot.y - 0.6 }, 900);
      if (actor) await this.tweenTo(actor.sprite, spot, 1100);
      const ring = this.add.circle(px(spot.x), px(spot.y) - 10, 10, colour, 0).setStrokeStyle(4, colour, 1).setDepth(9500);
      const glow = this.add.circle(px(spot.x), px(spot.y) - 10, 34, colour, 0.28).setDepth(9400).setBlendMode(Phaser.BlendModes.ADD);
      this.ghosts.push(ring, glow);
      this.tweens.add({ targets: ring, radius: 46, alpha: { from: 1, to: 0.35 }, duration: 900, ease: "Cubic.out" });
      bus.emit("reveal-ping", step.got);
      await this.wait(Math.min(5200, 2400 + step.text.length * 28));
    }
    onStep(-1);
    this.clearGhosts();
    this.endSequence(savedDark);
  }

  // Jump straight to the start of play (used when a saved state is loaded).
  resetPositions() {
    for (const id of SUSPECTS) {
      const p = this.people.get(id)!;
      p.marker.setVisible(true);
      p.home = id === "ingrid" && this.state?.world.ingridOnTerrace ? INGRID_ON_TERRACE : SUSPECT_SPOTS[id];
      this.place(p, p.home);
    }
    this.clearGhosts();
    this.endSequence();
  }

  private clearGhosts() {
    for (const g of this.ghosts) {
      this.tweens.killTweensOf(g);
      g.destroy();
    }
    this.ghosts = [];
  }

  teleport(to: Spot) {
    this.player.setPosition(px(to.x), px(to.y));
  }
}

export function startWorld(parent: HTMLElement, assets: AssetInfo[]): Phaser.Game {
  const game = new Phaser.Game({
    type: Phaser.AUTO,
    parent,
    width: VIEW_W,
    height: VIEW_H,
    pixelArt: true,
    backgroundColor: "#0a1236",
    input: { keyboard: false },
    scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH },
    audio: { noAudio: true },
    scene: [],
  });
  game.scene.add("world", World, true, { assets });
  return game;
}
