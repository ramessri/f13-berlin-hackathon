// One room of the story on one screen, drawn like a 2000s adventure game: smooth textures,
// trimmed walls, soft shadows, the room's own light and floating particles (dust, pollen,
// starlight, embers...). Doors can be on any wall; locked ones are dark with a padlock.
// Every picture comes from the server. Until F13 has drawn it the server sends a themed
// stand-in, and when F13's drawing arrives the texture is swapped in place.
import Phaser from "phaser";
import type { Objective, PublicDoor, PublicRoom } from "../../shared/story";
import { artKey } from "../../shared/story";
import { bus, controls } from "../bus";
import { PERSON_H, PROP_W, START, TILE, TOP, WORLD_H, WORLD_W, doorSpots, plan } from "./layout";
import type { Spot } from "./layout";
import { artUrl } from "./storyApi";

const SPEED = 190; // world pixels a second
const REACH = 1.7; // tiles

export type RoomNear = { type: "character" | "prop" | "door"; id: string } | null;

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const px = (t: number) => t * TILE;
const wait = (scene: Phaser.Scene, ms: number) => new Promise<void>((r) => scene.time.delayedCall(ms, () => r()));
const colour = (hex: string) => Number.parseInt(hex.replace("#", ""), 16) || 0xffffff;

export class Room extends Phaser.Scene {
  room: PublicRoom | null = null;
  versions: Record<string, string> = {};
  accent = 0x6fd3e0;
  private loading: Promise<void> = Promise.resolve();
  private built: Phaser.GameObjects.GameObject[] = [];
  private byKey = new Map<string, Phaser.GameObjects.Image[]>();
  private tiles: { key: string; obj: Phaser.GameObjects.TileSprite }[] = [];
  private sizes = new Map<Phaser.GameObjects.Image, (img: Phaser.GameObjects.Image) => void>();
  private blocks: Box[] = [];
  private spots = new Map<string, { at: Spot; reach: number; type: "character" | "prop" }>();
  private doorObjs = new Map<string, { door: PublicDoor; img: Phaser.GameObjects.Image | null; glow: Phaser.GameObjects.Ellipse; lock: Phaser.GameObjects.Graphics }>();
  private arrows: Phaser.GameObjects.Text[] = [];
  private arrowAt: { x: number; y: number }[] = [];
  player!: Phaser.GameObjects.Image;
  private playerShadow!: Phaser.GameObjects.Ellipse;
  near: RoomNear = null;
  private stepT = 0;
  private bob = 0;
  private sentAt = 0;
  private enteredAt = 0;
  frozen = false;

  constructor() {
    super("room");
  }

  create() {
    this.makeTextures();
    this.playerShadow = this.add.ellipse(0, 0, 46, 14, 0x000000, 0.3).setDepth(3).setVisible(false);
    this.player = this.add.image(px(START.x), px(START.y), "blank").setOrigin(0.5, 1).setVisible(false);
    for (let i = 0; i < 3; i++) {
      const a = this.add.text(0, 0, "▼", { fontFamily: "Arial, sans-serif", fontSize: i ? "22px" : "30px", fontStyle: "bold", color: "#ffffff", stroke: "#0b0f14", strokeThickness: 6 })
        .setOrigin(0.5, 1).setDepth(9000).setVisible(false);
      this.arrows.push(a);
      this.arrowAt.push({ x: 0, y: 0 });
    }
    bus.emit("room-ready", this);
  }

  private makeTextures() {
    const g = this.make.graphics({}, false);
    g.fillStyle(0xffffff, 0).fillRect(0, 0, 2, 2);
    g.generateTexture("blank", 2, 2);
    g.clear();
    g.fillStyle(0xffffff, 1).fillRect(0, 0, 2, 18);
    g.generateTexture("streak", 2, 18);
    g.clear();
    g.fillStyle(0xffffff, 1).fillEllipse(6, 4, 12, 7);
    g.generateTexture("leaf", 12, 8);
    g.destroy();
    // A soft round mote, and the room's vignette.
    const mote = this.textures.createCanvas("mote", 32, 32)!;
    const mc = mote.getContext();
    const mg = mc.createRadialGradient(16, 16, 0, 16, 16, 16);
    mg.addColorStop(0, "rgba(255,255,255,1)");
    mg.addColorStop(0.35, "rgba(255,255,255,0.55)");
    mg.addColorStop(1, "rgba(255,255,255,0)");
    mc.fillStyle = mg;
    mc.fillRect(0, 0, 32, 32);
    mote.refresh();
    const vig = this.textures.createCanvas("vignette", 576, 360)!;
    const vc = vig.getContext();
    const vg = vc.createRadialGradient(288, 190, 90, 288, 180, 360);
    vg.addColorStop(0, "rgba(0,0,0,0)");
    vg.addColorStop(0.6, "rgba(0,0,0,0.18)");
    vg.addColorStop(1, "rgba(0,0,0,0.62)");
    vc.fillStyle = vg;
    vc.fillRect(0, 0, 576, 360);
    vig.refresh();
  }

  // ---------- textures that change while you play ----------

  private tex(key: string): string {
    return `${key}@${this.versions[key] ?? "code"}`;
  }

  // Loads every listed picture at its current version. Loads run one batch at a time.
  private load_(keys: string[]): Promise<void> {
    this.loading = this.loading.then(
      () =>
        new Promise<void>((resolve) => {
          const todo = [...new Set(keys)].filter((k) => !this.textures.exists(this.tex(k)));
          if (todo.length === 0) return resolve();
          for (const k of todo) this.load.image(this.tex(k), artUrl(k, this.versions[k]));
          this.load.once(Phaser.Loader.Events.COMPLETE, () => resolve());
          this.load.start();
        }),
    );
    return this.loading;
  }

  private roomKeys(room: PublicRoom): string[] {
    return [
      artKey.floor(room.id), artKey.wall(room.id), "player",
      ...room.props.map((p) => artKey.prop(p.id)),
      ...room.characters.map((c) => artKey.char(c.id)),
      ...room.doors.filter((d) => d.side !== "south").map((d) => artKey.door(d.passage)),
    ];
  }

  // New versions from the server: load what changed and swap it in.
  async setArt(versions: Record<string, string>) {
    const changed = Object.keys(versions).filter((k) => versions[k] !== this.versions[k]);
    this.versions = versions;
    if (!this.room || changed.length === 0) return;
    const keys = this.roomKeys(this.room).filter((k) => changed.includes(k));
    if (keys.length === 0) return;
    await this.load_(keys);
    for (const k of keys) {
      for (const img of this.byKey.get(k) ?? []) {
        img.setTexture(this.tex(k));
        this.sizes.get(img)?.(img);
      }
      for (const t of this.tiles) if (t.key === k) t.obj.setTexture(this.tex(k));
    }
    if (keys.includes("player")) this.fitPerson(this.player.setTexture(this.tex("player")));
  }

  // ---------- building a room ----------

  async enterRoom(room: PublicRoom, versions: Record<string, string>, objectives: Objective[], from: string | null, accent: string) {
    this.frozen = true;
    this.accent = colour(accent);
    const cam = this.cameras.main;
    if (this.room) {
      cam.fadeOut(240, 0, 0, 0);
      await wait(this, 260);
    }
    this.versions = versions;
    this.room = room;
    await this.load_(this.roomKeys(room));
    this.clear();
    this.build(room);
    // Arrive at the door you came through, or at the start.
    const door = from ? room.doors.find((d) => d.passage === from) : null;
    const at = door ? doorSpots(door).arrive : START;
    this.player.setPosition(px(at.x), px(at.y)).setTexture(this.tex("player")).setVisible(true).setFlipX(false);
    this.fitPerson(this.player);
    this.playerShadow.setVisible(true);
    this.setObjectives(objectives);
    this.enteredAt = this.time.now;
    cam.fadeIn(420, 0, 0, 0);
    this.frozen = false;
  }

  private clear() {
    for (const o of this.built) o.destroy();
    this.built = [];
    this.byKey.clear();
    this.tiles = [];
    this.sizes.clear();
    this.blocks = [];
    this.spots.clear();
    this.doorObjs.clear();
  }

  private keep<T extends Phaser.GameObjects.GameObject>(o: T): T {
    this.built.push(o);
    return o;
  }

  private tile(key: string, x: number, y: number, w: number, h: number, tint = 0xffffff) {
    const t = this.keep(this.add.tileSprite(x, y, w, h, this.tex(key)).setOrigin(0).setTileScale(0.75).setDepth(0).setTint(tint));
    this.tiles.push({ key, obj: t });
    return t;
  }

  private fitPerson(img: Phaser.GameObjects.Image) {
    const f = img.frame;
    const h = PERSON_H;
    img.setDisplaySize((f.width / Math.max(1, f.height)) * h, h);
  }

  private image(key: string, at: Spot, fit: (img: Phaser.GameObjects.Image) => void): Phaser.GameObjects.Image {
    const img = this.keep(this.add.image(px(at.x), px(at.y), this.tex(key)).setOrigin(0.5, 1));
    fit(img);
    img.setDepth(10 + img.y);
    if (!this.byKey.has(key)) this.byKey.set(key, []);
    this.byKey.get(key)!.push(img);
    this.sizes.set(img, fit);
    return img;
  }

  private shadow(at: Spot, w: number, alpha = 0.28) {
    this.keep(this.add.ellipse(px(at.x), px(at.y) - 3, w, Math.max(10, w * 0.26), 0x000000, alpha).setDepth(3));
  }

  // Blocks walking over the base of an object: w and h in pixels, centred on its bottom.
  private block(at: Spot, w: number, h: number) {
    this.blocks.push({ x: px(at.x) - w / 2, y: px(at.y) - h, w, h });
  }

  private build(room: PublicRoom) {
    const floorKey = artKey.floor(room.id), wallKey = artKey.wall(room.id);
    const light = colour(room.light);
    // Floor, then walls: the top wall full height, the sides and bottom darker, as if in shadow.
    this.tile(floorKey, TILE, px(TOP), WORLD_W - TILE * 2, WORLD_H - px(TOP) - TILE);
    this.tile(wallKey, 0, 0, WORLD_W, px(TOP));
    this.tile(wallKey, 0, px(TOP), TILE, WORLD_H - px(TOP), 0x9a9aa4);
    this.tile(wallKey, WORLD_W - TILE, px(TOP), TILE, WORLD_H - px(TOP), 0x9a9aa4);
    this.tile(wallKey, 0, WORLD_H - TILE, WORLD_W, TILE, 0x80808a);
    const g = this.keep(this.add.graphics().setDepth(1));
    // Cornice, baseboard trim and the shadow the wall throws on the floor.
    g.fillGradientStyle(0x000000, 0x000000, 0x000000, 0x000000, 0.55, 0.55, 0, 0).fillRect(0, 0, WORLD_W, 14);
    g.fillStyle(0x0b0d12, 0.9).fillRect(0, px(TOP) - 9, WORLD_W, 9);
    g.fillStyle(this.accent, 0.55).fillRect(0, px(TOP) - 9, WORLD_W, 2);
    g.fillGradientStyle(0x000000, 0x000000, 0x000000, 0x000000, 0.45, 0.45, 0, 0).fillRect(TILE, px(TOP), WORLD_W - TILE * 2, 26);
    g.fillGradientStyle(0x000000, 0x000000, 0x000000, 0x000000, 0.35, 0, 0.35, 0).fillRect(TILE, px(TOP), 22, WORLD_H - px(TOP) - TILE);
    g.fillGradientStyle(0x000000, 0x000000, 0x000000, 0x000000, 0, 0.35, 0, 0.35).fillRect(WORLD_W - TILE - 22, px(TOP), 22, WORLD_H - px(TOP) - TILE);
    g.lineStyle(2, 0x000000, 0.55).strokeRect(TILE, px(TOP), WORLD_W - TILE * 2, WORLD_H - px(TOP) - TILE);
    g.lineStyle(1, 0xffffff, 0.08).strokeRect(TILE + 2, px(TOP) + 2, WORLD_W - TILE * 2 - 4, WORLD_H - px(TOP) - TILE - 4);

    // Props in this room's floor plan.
    const fp = plan(room.layout);
    room.props.forEach((p, i) => {
      const at = fp.props[i % fp.props.length];
      const w = PROP_W[p.size];
      const fit = (img: Phaser.GameObjects.Image) => {
        const f = img.frame;
        const h = Math.min(w * 1.5, (f.height / Math.max(1, f.width)) * w);
        img.setDisplaySize((f.width / Math.max(1, f.height)) * h, h);
      };
      this.image(artKey.prop(p.id), at, fit);
      this.shadow(at, w * 0.9);
      this.block(at, w * 0.8, Math.min(30, w * 0.28));
      this.spots.set(p.id, { at, reach: Math.max(REACH, w / TILE / 2 + 1), type: "prop" });
    });
    // People.
    room.characters.forEach((c, i) => {
      const at = fp.people[i % fp.people.length];
      this.image(artKey.char(c.id), at, (im) => this.fitPerson(im));
      this.shadow(at, 46, 0.32);
      this.block(at, 28, 14);
      this.spots.set(c.id, { at, reach: REACH, type: "character" });
    });
    // Doors.
    for (const d of room.doors) this.door(d);

    // Light: the room's own tint, soft pools where it falls, and a vignette.
    this.keep(this.add.rectangle(0, 0, WORLD_W, WORLD_H, light, 0.07).setOrigin(0).setDepth(8500).setBlendMode(Phaser.BlendModes.ADD));
    for (const at of [...fp.people.slice(0, room.characters.length), ...fp.props.slice(0, Math.min(2, room.props.length))]) {
      this.keep(this.add.image(px(at.x), px(at.y) - 40, "mote").setScale(9, 6).setAlpha(0.1).setTint(light).setDepth(8501).setBlendMode(Phaser.BlendModes.ADD));
    }
    this.keep(this.add.image(0, 0, "vignette").setOrigin(0).setDisplaySize(WORLD_W, WORLD_H).setDepth(8600));
    this.ambience(room);
  }

  private door(d: PublicDoor) {
    const s = doorSpots(d);
    const key = artKey.door(d.passage);
    let img: Phaser.GameObjects.Image | null = null;
    const across = d.side === "north" || d.side === "south";
    const glow = this.keep(this.add.ellipse(px(s.trigger.x), px(s.trigger.y), across ? 110 : 56, across ? 34 : 90, this.accent, 0.3).setDepth(2).setBlendMode(Phaser.BlendModes.ADD));
    this.tweens.add({ targets: glow, alpha: { from: 0.12, to: 0.42 }, yoyo: true, repeat: -1, duration: 900 });
    if (d.side === "north") {
      img = this.image(key, s.wall, (im) => {
        const f = im.frame;
        const h = px(TOP) + 6;
        im.setDisplaySize(Math.min(130, (f.width / Math.max(1, f.height)) * h), h);
      });
      img.setDepth(2);
    } else if (d.side === "east" || d.side === "west") {
      // Seen side-on: narrow and set into the wall.
      img = this.image(key, { x: s.wall.x, y: s.wall.y + 0.9 }, (im) => im.setDisplaySize(TILE * 0.95, TILE * 2.4));
      img.setDepth(2);
    } else {
      // The bottom wall faces away from us: a lit threshold with an arrow instead of a door.
      const t = this.keep(this.add.graphics().setDepth(2));
      t.fillStyle(0x000000, 0.55).fillRect(px(s.wall.x) - 52, WORLD_H - TILE, 104, TILE);
      t.fillStyle(this.accent, 0.25).fillRect(px(s.wall.x) - 52, WORLD_H - TILE, 104, 4);
      this.keep(this.add.text(px(s.wall.x), WORLD_H - TILE / 2, "▼", { fontFamily: "Arial", fontSize: "22px", color: "#ffffff" }).setOrigin(0.5).setAlpha(0.6).setDepth(2));
    }
    const lock = this.keep(this.add.graphics().setDepth(9001));
    const lx = px(s.trigger.x), ly = px(d.side === "north" ? TOP - 1 : s.trigger.y - 0.6);
    lock.fillStyle(0x0b0d12, 0.85).fillRoundedRect(lx - 16, ly - 18, 32, 36, 6);
    lock.lineStyle(4, 0xe8c27a, 1).beginPath().arc(lx, ly - 4, 8, Math.PI, 0).strokePath();
    lock.fillStyle(0xe8c27a, 1).fillRoundedRect(lx - 10, ly - 4, 20, 16, 3);
    lock.fillStyle(0x0b0d12, 1).fillCircle(lx, ly + 3, 2.5);
    this.doorObjs.set(d.passage, { door: d, img, glow, lock });
    this.paintDoor(d.passage, d.open);
  }

  private paintDoor(passage: string, open: boolean) {
    const o = this.doorObjs.get(passage);
    if (!o) return;
    o.img?.setTint(open ? 0xffffff : 0x5a5a66);
    o.glow.setVisible(open);
    o.lock.setVisible(!open);
  }

  // Doors can open while you are in the room.
  setDoors(doors: PublicDoor[]) {
    for (const d of doors) {
      const o = this.doorObjs.get(d.passage);
      if (!o) continue;
      o.door = d;
      this.paintDoor(d.passage, d.open);
    }
  }

  private ambience(room: PublicRoom) {
    const light = colour(room.light);
    const add = (config: Phaser.Types.GameObjects.Particles.ParticleEmitterConfig, key = "mote") => {
      this.keep(this.add.particles(0, 0, key, config).setDepth(8550));
    };
    const area = { x: { min: TILE, max: WORLD_W - TILE }, y: { min: px(TOP), max: WORLD_H - TILE } };
    switch (room.ambience) {
      case "dust":
        add({ ...area, lifespan: 7000, speedX: { min: -6, max: 6 }, speedY: { min: -4, max: 4 }, scale: { min: 0.08, max: 0.2 }, alpha: { start: 0.5, end: 0 }, tint: light, frequency: 160, blendMode: "ADD" });
        break;
      case "pollen":
        add({ ...area, lifespan: 6000, speedX: { min: 4, max: 16 }, speedY: { min: -12, max: -3 }, scale: { min: 0.12, max: 0.26 }, alpha: { start: 0.8, end: 0 }, tint: 0xfff0a0, frequency: 140, blendMode: "ADD" });
        break;
      case "stars":
        add({ ...area, lifespan: { min: 900, max: 2400 }, speed: 0, scale: { start: 0.02, end: 0.22 }, alpha: { start: 1, end: 0 }, tint: 0xcfe2ff, frequency: 70, blendMode: "ADD" });
        break;
      case "glow":
        add({ ...area, lifespan: 4000, speedY: { min: -8, max: -2 }, scale: { start: 0.4, end: 1.1 }, alpha: { start: 0.18, end: 0 }, tint: light, frequency: 260, blendMode: "ADD" });
        break;
      case "rain":
        add({ x: { min: 0, max: WORLD_W + 200 }, y: -20, lifespan: 900, speedX: -160, speedY: 900, scaleY: { min: 0.6, max: 1.2 }, alpha: { start: 0.35, end: 0.1 }, tint: 0xbfd4ff, frequency: 12, rotate: 10 }, "streak");
        break;
      case "snow":
        add({ x: { min: 0, max: WORLD_W }, y: -10, lifespan: 9000, speedX: { min: -14, max: 14 }, speedY: { min: 30, max: 60 }, scale: { min: 0.1, max: 0.28 }, alpha: { start: 0.9, end: 0.2 }, frequency: 60 });
        break;
      case "embers":
        add({ x: { min: TILE, max: WORLD_W - TILE }, y: WORLD_H - TILE, lifespan: 4200, speedX: { min: -10, max: 10 }, speedY: { min: -60, max: -25 }, scale: { start: 0.18, end: 0.02 }, alpha: { start: 0.9, end: 0 }, tint: 0xff9a40, frequency: 120, blendMode: "ADD" });
        break;
      case "bubbles":
        add({ x: { min: TILE, max: WORLD_W - TILE }, y: WORLD_H - TILE, lifespan: 6000, speedX: { min: -6, max: 6 }, speedY: { min: -50, max: -20 }, scale: { min: 0.1, max: 0.3 }, alpha: { start: 0.5, end: 0 }, tint: 0xbff4ff, frequency: 160, blendMode: "ADD" });
        break;
      case "leaves":
        add({ x: { min: 0, max: WORLD_W }, y: -10, lifespan: 8000, speedX: { min: 10, max: 40 }, speedY: { min: 25, max: 55 }, rotate: { min: 0, max: 360 }, scale: { min: 0.8, max: 1.3 }, alpha: { start: 0.85, end: 0.3 }, tint: [0xc88a3a, 0x9fb54a, 0xd8a040], frequency: 380 }, "leaf");
        break;
    }
  }

  // ---------- what to do here ----------

  setObjectives(objectives: Objective[]) {
    const here = objectives.filter((o) => o.here && o.kind !== "accuse");
    this.arrows.forEach((a, i) => {
      const o = here[i];
      const spot = o ? this.spots.get(o.who ?? o.prop ?? "") : null;
      if (!spot) return void a.setVisible(false);
      const h = spot.type === "character" ? PERSON_H + 12 : 100;
      this.arrowAt[i] = { x: px(spot.at.x), y: px(spot.at.y) - h };
      a.setVisible(true).setAlpha(i === 0 ? 1 : 0.7).setTint(this.accent);
    });
  }

  // The found item rises into view.
  popItem(key: string, version: string | undefined) {
    const name = `${key}@${version ?? "code"}`;
    const show = () => {
      const img = this.add.image(this.player.x, this.player.y - PERSON_H - 10, name).setDepth(9500);
      const s = 96 / Math.max(img.width, img.height);
      img.setScale(s * 0.4);
      this.tweens.add({ targets: img, scale: s, y: img.y - 40, duration: 600, ease: "Back.out" });
      this.tweens.add({ targets: img, alpha: 0, delay: 1800, duration: 500, onComplete: () => img.destroy() });
    };
    if (this.textures.exists(name)) show();
    else {
      this.load.image(name, artUrl(key, version));
      this.load.once(Phaser.Loader.Events.COMPLETE, show);
      this.load.start();
    }
  }

  // ---------- every frame ----------

  update(_time: number, delta: number) {
    if (!this.room) return;
    const dt = Math.min(50, delta) / 1000;
    if (!this.frozen && !controls.frozen) this.walk(dt);
    this.player.setDepth(10 + this.player.y);
    this.playerShadow.setPosition(this.player.x, this.player.y - 3);
    this.bob += delta;
    this.arrows.forEach((a, i) => a.setPosition(this.arrowAt[i].x, this.arrowAt[i].y + Math.sin(this.bob / 160 + i) * 5));
    if (this.time.now - this.sentAt > 200) {
      this.sentAt = this.time.now;
      bus.emit("room-player", { x: this.player.x / WORLD_W, y: this.player.y / WORLD_H });
    }
    this.lookAround();
  }

  private free(x: number, y: number): boolean {
    const fx0 = x - 13, fx1 = x + 13, fy0 = y - 12, fy1 = y - 1;
    if (fx0 < TILE - 6 || fx1 > WORLD_W - TILE + 6 || fy0 < px(TOP) + 2 || fy1 > WORLD_H - TILE + 4) {
      // Walls block, except in front of a door.
      const inDoor = [...this.doorObjs.values()].some(({ door }) => {
        const t = doorSpots(door).trigger;
        return Math.abs(px(t.x) - x) < 40 && Math.abs(px(t.y) - y) < 40;
      });
      if (!inDoor) return false;
    }
    for (const b of this.blocks) if (fx1 > b.x && fx0 < b.x + b.w && fy1 > b.y && fy0 < b.y + b.h) return false;
    return true;
  }

  private walk(dt: number) {
    let { dx, dy } = controls;
    if (dx === 0 && dy === 0) {
      this.player.setRotation(0);
      return;
    }
    const len = Math.hypot(dx, dy);
    dx = (dx / len) * SPEED * dt;
    dy = (dy / len) * SPEED * dt;
    if (this.free(this.player.x + dx, this.player.y)) this.player.x += dx;
    if (this.free(this.player.x, this.player.y + dy)) this.player.y += dy;
    if (dx !== 0) this.player.setFlipX(dx < 0);
    // A gentle sway in place of a walk cycle.
    this.player.setRotation(Math.sin(this.bob / 90) * 0.035);
    this.stepT -= dt;
    if (this.stepT <= 0) {
      this.stepT = 0.32;
      bus.emit("footstep", this.room!.outdoor ? "grass" : "stone");
    }
  }

  private lookAround() {
    const tx = this.player.x / TILE, ty = this.player.y / TILE;
    let near: RoomNear = null;
    let best = Infinity;
    for (const [id, s] of this.spots) {
      const d = Math.hypot(s.at.x - tx, s.at.y - ty);
      if (d <= s.reach && d < best) {
        best = d;
        near = { type: s.type, id };
      }
    }
    for (const [id, { door }] of this.doorObjs) {
      const t = doorSpots(door).trigger;
      const d = Math.hypot(t.x - tx, t.y - ty);
      if (d < 1.4 && d < best) {
        best = d;
        near = { type: "door", id };
      }
      // Walking into an open door takes you through it (not the moment you arrive).
      if (door.open && d < 0.75 && this.time.now - this.enteredAt > 700 && !this.frozen && !controls.frozen) bus.emit("room-door", id);
    }
    // People turn to face you.
    for (const [id, s] of this.spots) {
      if (s.type !== "character") continue;
      const img = this.byKey.get(artKey.char(id))?.[0];
      if (img && Math.hypot(s.at.x - tx, s.at.y - ty) < 4) img.setFlipX(this.player.x < img.x);
    }
    if (near?.type !== this.near?.type || near?.id !== this.near?.id) {
      this.near = near;
      bus.emit("room-near", near);
    }
  }
}

export function startRoom(parent: HTMLElement): Phaser.Game {
  const game = new Phaser.Game({
    type: Phaser.AUTO,
    parent,
    width: WORLD_W,
    height: WORLD_H,
    antialias: true,
    backgroundColor: "#07090d",
    input: { keyboard: false },
    scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH },
    audio: { noAudio: true },
    scene: [],
  });
  game.scene.add("room", Room, true);
  return game;
}
