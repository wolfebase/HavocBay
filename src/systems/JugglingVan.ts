import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 340, CZ = -130;          // pavement east of street x = 328, ground y 0
const SX = CX, SZ = CZ;             // VAN sign / ring front, 12 m from the road centre
const NEAR = 220;
const GOAL = 300, TIME_LIMIT = 150, TIP_COST = 10;
const OPEN_H = 12, CLOSE_H = 20;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _up = new THREE.Vector3(0, 1, 0);
const _zAxis = new THREE.Vector3(0, 0, 1);
const _q2 = new THREE.Quaternion();

interface Crate { lean: number; leanV: number; slide: number; tip: number; lost: boolean; righted: number }

export class JugglingVan implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private disposed = false;
  private van: Vehicle | null = null;
  private deck: THREE.Group | null = null;
  private cratesBatch: ReturnType<typeof inst.batch> | null = null;
  private ring: ReturnType<typeof inst.add> | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private running = false;
  private dist = 0;
  private left = TIME_LIMIT;
  private lastX = 0; private lastZ = 0;
  private lastSpeed = 0;
  private crates: Crate[] = [];
  private tipAcc = 0;
  private deckLean = 0; private deckPitch = 0;
  private blip: Blip = { x: SX, z: SZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).jugglingVan = this;
    this.group.name = 'juggling-van';
    this.game.gfx.scene.add(this.group);
    for (let i = 0; i < 3; i++) this.crates.push({ lean: 0, leanV: 0, slide: 0, tip: 0, lost: false, righted: 0 });
    this.buildDressing();   // at rest: one VAN sign + one ring only; the van appears on a run
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.stop(false, 'WIPED OUT', 'The load was left behind'); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private buildDressing() {
    // Rest front only: one lettered VAN sign facing the street + one ring at (340, -130).
    props.add(this.group, 'sign', { x: CX + 1.3, z: SZ, rotY: -Math.PI / 2, text: 'VAN', color: 0xffb020 });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffb020, owner: this.group });
    this.ring.setVisible(true);
  }

  private spawnVan(): boolean {
    const kind = 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
    const sv = (this.game as any).spawnVehicle as ((k: string, p: THREE.Vector3, y: number, c?: number) => Vehicle) | undefined;
    if (typeof sv !== 'function') return false;
    try {
      this.van = sv.call(this.game, kind, new THREE.Vector3(CX, 0.9, CZ), 0, 0xffb020); // on the pavement, clear of the x = 328 lanes
    } catch { this.van = null; }
    if (!this.van) return false;
    this.van.input.handbrake = true;
    this.buildDeck(this.van);
    return true;
  }

  private despawnVan() {
    if (this.deck && (this.deck as any).userData?.trimMat) { try { (this.deck as any).userData.trimMat.dispose(); } catch { /* once */ } }
    if (this.cratesBatch) { this.cratesBatch.dispose(); this.cratesBatch = null; }
    if (this.van && !this.van.destroyed) {
      try { this.game.removeVehicle(this.van); } catch { /* already gone */ }
    }
    this.van = null; this.deck = null;
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
  }

  private buildDeck(v: Vehicle) {
    const deck = new THREE.Group();
    deck.name = 'juggling-deck';
    deck.position.set(0, 1.55, -1.15);
    v.mesh.add(deck);
    this.deck = deck;
    const parts: THREE.BufferGeometry[] = [];
    const push = (w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, rz = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (rx) g.rotateX(rx); if (rz) g.rotateZ(rz);
      g.translate(x, y, z); parts.push(g);
    };
    push(1.7, 0.1, 2.3, 0, 0, 0);                       // platform
    push(0.08, 0.55, 2.3, -0.85, 0.28, 0);               // side rails
    push(0.08, 0.55, 2.3, 0.85, 0.28, 0);
    push(1.7, 0.5, 0.08, 0, 0.25, -1.12);                // rear rail
    push(1.7, 0.5, 0.08, 0, 0.25, 1.12);                 // front rail
    push(0.12, 0.5, 0.12, -0.7, 0.25, -1.0);             // corner posts
    push(0.12, 0.5, 0.12, 0.7, 0.25, -1.0);
    push(0.12, 0.5, 0.12, -0.7, 0.25, 1.0);
    push(0.12, 0.5, 0.12, 0.7, 0.25, 1.0);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x8a5a2a, roughness: 0.7, metalness: 0.25 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      deck.add(mesh);
    }
    const glowMat = mats.uniqueBasic({ color: 0xffb020 });
    const trim = new THREE.Mesh(new THREE.BoxGeometry(1.74, 0.06, 2.34), glowMat);
    trim.position.y = -0.07; trim.castShadow = false;
    deck.add(trim);
    this.geos.push(trim.geometry as THREE.BufferGeometry);
    (deck as any).userData.trimMat = glowMat;
    this.cratesBatch = inst.batch('box', 3, { owner: deck, base: new THREE.Matrix4().makeScale(0.68, 0.68, 0.68), color: 0xc98a3a });
    this.cratesBatch.setColorAt(0, new THREE.Color(0xc98a3a));
    this.cratesBatch.setColorAt(1, new THREE.Color(0x3f8fbf));
    this.cratesBatch.setColorAt(2, new THREE.Color(0x3fbf6a));
    this.layoutCrates(true);
  }

  private layoutCrates(force: boolean) {
    if (!this.cratesBatch) return;
    const slots = [-0.52, 0, 0.52];
    for (let i = 0; i < 3; i++) {
      const c = this.crates[i];
      if (c.lost) { this.cratesBatch.handles[i].setVisible(false); continue; }
      this.cratesBatch.handles[i].setVisible(true);
      const tilt = c.tip > 0 ? 1.35 : c.lean * 0.55;
      _q.identity();
      _q.multiply(_q2.setFromAxisAngle(_zAxis, tilt));
      _m.compose(_v.set(slots[i] + c.slide, 0.38, 0), _q, _s);
      this.cratesBatch.setMatrixAt(i, _m);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string, vol = 0.5) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: this.van ? this.van.position : undefined }); } catch { /* optional */ }
  }

  private start() {
    if (this.running) return;
    if (!this.open()) { this.game.hud.toast('CLOSED', 'The Juggling Van runs 12:00-20:00'); return; }
    if (!this.spawnVan()) { this.game.hud.toast('NO VAN', 'The juggling van did not arrive'); return; }
    this.crates.forEach((c) => { c.lean = 0; c.leanV = 0; c.slide = 0; c.tip = 0; c.lost = false; });
    this.running = true; this.dist = 0; this.left = TIME_LIMIT; this.tipAcc = 0;
    const p = this.van!.position; this.lastX = p.x; this.lastZ = p.z; this.lastSpeed = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'juggling-van', text: 'Drive 300 m with 3 crates upright' });
    this.game.hud.toast('JUGGLING VAN', 'Get in the van - drive gently, right tipped crates');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  private stop(ok: boolean, big: string, small: string) {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'juggling van' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'juggling-van' });
      this.game.hud.toast(big, small);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'juggling-van' });
      this.game.hud.toast(big, small);
    }
    this.crates.forEach((c) => { c.lean = 0; c.leanV = 0; c.slide = 0; c.tip = 0; c.lost = false; });
    this.layoutCrates(true);
    this.despawnVan();   // run over: van, deck and crates vanish, sign + ring remain
  }

  busy(): boolean { return this.running; }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    if (this.ring) this.ring.setVisible(true);
    this.game.frameBlips.push(this.blip);
    if (this.running && this.van) { this.blip.x = this.van.position.x; this.blip.z = this.van.position.z; }
    else { this.blip.x = SX; this.blip.z = SZ; }

    const p = this.game.player.position;
    const inVan = !!this.van && this.game.player.vehicle === this.van;
    const nearDepot = (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 64;

    if (!this.running) {
      if (this.open() && nearDepot && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'juggling-van-start', x: SX, y: 1, z: SZ, r: 6, priority: 3,
          label: `Load the Juggling Van - ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud(nearDepot && this.open() ? 'JUGGLING VAN - load up and drive 300 m gently' : '');
      return;
    }

    if (!this.van || this.van.destroyed) { this.stop(false, 'VAN LOST', 'The juggling van is gone'); return; }

    // right a tipped crate while driving it (or standing by it)
    const tippedIdx = this.crates.findIndex((c) => c.tip > 0 && !c.lost);
    if (tippedIdx >= 0 && (inVan || (p.x - this.van.position.x) ** 2 + (p.z - this.van.position.z) ** 2 < 64)) {
      const idx = tippedIdx;
      (this.game as any).interact?.offer({
        id: 'juggling-van-right', x: this.van.position.x, y: 1.5, z: this.van.position.z, r: 8, priority: 6, vehicleOk: true,
        label: `Right crate ${idx + 1}`,
        act: () => this.rightCrate(idx),
      });
    }

    this.left -= d;
    if (this.left <= 0) { this.stop(false, 'TIME UP', 'The load spoiled - try again'); return; }
    if (!inVan) {
      this.setHud('JUGGLING VAN - get in the van');
      return;
    }

    // distance + clock (paused off the van, above)
    const vp = this.van.position;
    const moved = Math.hypot(vp.x - this.lastX, vp.z - this.lastZ);
    if (moved > 0.01 && moved < 30) this.dist += moved;
    this.lastX = vp.x; this.lastZ = vp.z;
    if (this.dist >= GOAL) { this.stop(true, 'LOAD DELIVERED', `+${PAY.gig} dollars`); return; }

    this.stepCrates(d);
    const upright = this.crates.filter((c) => !c.lost && c.tip <= 0).length;
    this.setHud(`JUGGLING ${Math.floor(this.dist)}/${GOAL} m - ${upright}/3 upright - ${Math.ceil(this.left)}s`);
  }

  private rightCrate(i: number) {
    const c = this.crates[i]; if (!c || c.tip <= 0) return;
    c.tip = 0; c.lean = 0; c.leanV = 0; c.slide = 0; c.righted++;
    this.layoutCrates(true);
    this.game.hud.toast(`CRATE ${i + 1} RIGHTED`, 'Keep it gentle');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.45);
  }

  private stepCrates(d: number) {
    const v = this.van!; if (!v) return;
    const driving = this.game.player.vehicle === v;
    if (!driving) return;
    const speed = Math.abs(v.speed);
    const accel = d > 0 ? (speed - this.lastSpeed) / d : 0;
    this.lastSpeed = speed;
    const sf = Math.min(1, speed / 14);
    const drive = v.input.steer * sf * 1.15 + v.slip * Math.sign(v.input.steer || 1) * sf * 0.7 + Math.sin(this.game.time * 1.3) * 0.12 * sf;
    const pitchDrive = THREE.MathUtils.clamp(-accel * 0.09, -0.5, 0.5);
    this.deckLean += (drive - this.deckLean) * Math.min(1, d * 5);
    this.deckPitch += (pitchDrive - this.deckPitch) * Math.min(1, d * 5);
    if (this.deck) { this.deck.rotation.z = -this.deckLean * 0.35; this.deck.rotation.x = this.deckPitch * 0.3; }

    for (let i = 0; i < 3; i++) {
      const c = this.crates[i]; if (c.lost || c.tip > 0) continue;
      c.leanV += (drive * 0.9 + Math.sin(this.game.time * 1.7 + i * 2.1) * 0.35 * sf - c.lean * 7 - c.leanV * 1.15) * d;
      c.lean += c.leanV * d;
      c.slide += (this.deckLean * 0.55 + c.lean * 0.25 - c.slide * 0.6) * d;
      if (v.impact > 4) c.leanV += (Math.random() - 0.5) * 0.5;
    }
    // 10 Hz tip check, only in a car
    this.tipAcc += d;
    if (this.tipAcc >= 0.1) {
      this.tipAcc = 0;
      for (let i = 0; i < 3; i++) {
        const c = this.crates[i]; if (c.lost || c.tip > 0) continue;
        if (Math.abs(c.lean) > 0.95 || Math.abs(c.slide) > 0.72) {
          c.tip = 0.001;
          this.left = Math.max(0, this.left - TIP_COST);
          this.game.hud.toast(`CRATE ${i + 1} TIPPED`, `-${TIP_COST}s - right it before it rolls`);
          this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.4);
        }
      }
    }
    // tipped crates roll away when driven fast
    for (let i = 0; i < 3; i++) {
      const c = this.crates[i]; if (c.lost || c.tip <= 0) continue;
      c.tip += d;
      if (speed > 8 && c.tip > 2.5) {
        c.lost = true; c.tip = 0;
        try { this.game.wanted?.addHeat(10); } catch { /* heat is a bonus */ }
        this.layoutCrates(true);
        this.stop(false, `CRATE ${i + 1} LOST`, 'It rolled off over 8 m/s - +10 heat');
        return;
      }
    }
    this.layoutCrates(false);
  }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      dist: Math.floor(this.dist),
      goal: GOAL,
      upright: this.crates.filter((c) => !c.lost && c.tip <= 0).length,
      van: !!this.van && !this.van.destroyed,
      open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.despawnVan();
    this.ring?.remove(); this.ring = null;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).jugglingVan;
  }
}
