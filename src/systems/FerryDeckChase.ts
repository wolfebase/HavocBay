/**
 * S1097 - Ferry Deck Chase. Board at the pier (262, 600) in daylight
 * (12:00-20:00) and tail a blipped courier ped across the ferry deck.
 * Stay 6-15 m behind him for 60 s of kept shadow: PAY.petty every 15 s
 * kept, PAY.big on completion (+25% if you started wanted and were never
 * spotted). Within 4 m spots you (-10 s, +50 heat); losing him for 10 s
 * costs 10 s. Uses a real FerryFleet boat when one is docked, else a
 * merged static deck at the pier. One ped, one deck mesh, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { artSingle } from '../render/PropKitArt';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 262, CZ = 600;
const OPEN = 12, CLOSE = 20;
const CHASE_TIME = 240, GOAL = 60, MILESTONE = 15;
const BAND_MIN = 6, BAND_MAX = 15, SPOT_R = 4, LOST_AFTER = 10, PENALTY = 10;
const FAR = 350;

interface FerryLike { x: number; z: number; yaw: number; state: string; seg: number; dir: number }
const WAYPOINTS: { lx: number; lz: number }[] = [
  { lx: 0, lz: -8.2 }, { lx: 2.4, lz: -3.5 }, { lx: -2.4, lz: -3.5 },
  { lx: 0, lz: 0 }, { lx: 2.4, lz: 3.5 }, { lx: -2.4, lz: 3.5 }, { lx: 0, lz: 8.2 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class FerryDeckChase implements System {
  static anchor = { x: 262, z: 600, r: 90 };

  private group = new THREE.Group();
  private pierRun = new THREE.Group();
  private deck = new THREE.Group();
  private ring!: InstHandle;
  private hud: HTMLDivElement;
  private lastHud = '';
  private disposed = false;
  private visible = false;

  private active = false;
  private staticMode = false;
  private ferryIdx = -1;
  private prevFx = 0; private prevFz = 0;
  private courier: CharacterModel | null = null;
  private clx = 0; private clz = -8;
  private cwp = 1; private cspeed = 1.55; private pauseT = 0;
  private kept = 0; private nextMile = MILESTONE;
  private timeLeft = CHASE_TIME;
  private lostT = 0; private spotGrace = 0;
  private clean = true; private wantedAtStart = false;
  private acc = 0;
  private blip: { x: number; z: number; color: string; size?: number } = { x: CX, z: CZ, color: '#ff4fd8', size: 10 };

  constructor(private game: Game) {
    (game as any).ferryDeckChase = this;
    this.group.name = 'ferry-deck-chase';
    this.pierRun.name = 'ferry-deck-chase-pier-run';
    this.pierRun.visible = false;
    this.group.add(this.pierRun);
    this.deck.name = 'ferry-deck-chase-deck';
    this.deck.visible = false;
    this.group.add(this.deck);
    this.game.gfx.scene.add(this.group);
    this.buildPier();
    this.buildDeck();
    this.ring = inst.add('ring', { x: CX, y: 0.1, z: CZ, scale: 2, color: 0xff4fd8, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3ec;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endChase(false, 'You went down on deck'); });
  }

  busy() { return this.active; }

  debug() {
    return { active: this.active, visible: this.visible, kept: this.kept, goal: GOAL,
      timeLeft: Math.max(0, Math.round(this.timeLeft)), staticMode: this.staticMode,
      courier: !!this.courier, fleet: !!this.game.feature('FerryFleet') };
  }

  private ferries(): FerryLike[] {
    try { const f = (this.game as any).ferries?.ferries as FerryLike[] | undefined; return f ?? []; } catch { return []; }
  }
  private ferry(): FerryLike | null { const l = this.ferries(); return this.ferryIdx >= 0 ? l[this.ferryIdx] ?? null : null; }
  private waterY(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (y !== null && Number.isFinite(y)) return y; } catch { /* */ }
    return -0.6;
  }
  private ground(x: number, z: number): number {
    if (Math.abs(x - 262) < 30 && Math.abs(z - 640) < 50) return 2; // on the carnival deck, not the sea bed under it
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* */ }
    return 0.2;
  }
  private toWorld(x: number, z: number, yaw: number, lx: number, lz: number) {
    const s = Math.sin(yaw), c = Math.cos(yaw);
    return { x: x + s * lz + c * lx, z: z + c * lz - s * lx };
  }
  private toLocal(x: number, z: number, yaw: number, wx: number, wz: number) {
    const dx = wx - x, dz = wz - z, s = Math.sin(yaw), c = Math.cos(yaw);
    return { lx: c * dx - s * dz, lz: s * dx + c * dz };
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private scanLand(x: number, z: number) {
    for (let ring = 4; ring <= 90; ring += 6) for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2, lx = x + Math.cos(a) * ring, lz = z + Math.sin(a) * ring;
      let water = true; try { water = this.game.city.isWater(lx, lz); } catch { /* assume land */ }
      if (!water) return { x: lx, z: lz };
    }
    return { x: CX, z: CZ };
  }

  private buildPier() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); parts.push(tint(g.toNonIndexed(), hex));
    };
    const gy = 2; // floor of the carnival deck; the sea bed is far below
    box(CX, gy + 1.1, CZ, 3.2, 2.2, 2.6, 0x7a3aa8);
    box(CX, gy + 2.35, CZ, 3.7, 0.3, 3.1, 0xffd23f);
    box(CX, gy + 1.3, CZ + 1.35, 2.6, 0.9, 0.12, 0xffb3ec);
    box(CX - 4, gy + 1.4, CZ, 0.4, 2.8, 0.4, 0x3a3c40);
    box(CX + 4, gy + 1.4, CZ, 0.4, 2.8, 0.4, 0x3a3c40);
    box(CX, gy + 3.0, CZ, 8.4, 0.7, 0.3, 0x4a1a66);
    box(CX, gy + 0.15, CZ + 3, 5, 0.3, 0.4, 0xd8262c);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.name = 'ferry-deck-chase-pier'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.pierRun.add(mesh);
    }
    // One sign stays on the deck entrance; posts / kiosk above are run only.
    props.add(this.group, 'sign', { x: 246, y: gy, z: 593, text: 'FERRY CHASE', color: 0x7a3aa8 });
  }

  private deckCrateGeo: THREE.BufferGeometry | null = null;
  private addDeckCrate(lx: number, y: number, lz: number, w: number, h: number, d: number) {
    if (!this.deckCrateGeo) {
      const built = artSingle('crate');
      const parts = [built.lit, built.metal, built.glow].filter((g): g is THREE.BufferGeometry => !!g);
      this.deckCrateGeo = parts.length > 1 ? mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false) : parts[0] ?? null;
    }
    if (!this.deckCrateGeo) return;
    const mesh = new THREE.Mesh(this.deckCrateGeo, props.material);
    mesh.position.set(lx, y, lz); mesh.scale.set(w, h, d); // foot at y (old boxes were centred)
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.deck.add(mesh);
  }

  private buildDeck() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (lx: number, y: number, lz: number, w: number, h: number, d: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(lx, y, lz); parts.push(tint(g.toNonIndexed(), hex));
    };
    box(0, 0.15, 0, 6.4, 0.3, 19, 0x8a8f94);                       // deck plate
    box(0, 0.45, 0, 6.6, 0.15, 19.2, 0xff4fd8);                    // painted stripe
    for (const s of [-1, 1]) {
      box(s * 3.05, 0.6, 0, 0.15, 1.1, 19, 0x3a3c40);             // rails
      box(s * 3.05, 1.2, -9.4, 0.15, 0.12, 0.15, 0xffd23f);
      box(s * 3.05, 1.2, 9.4, 0.15, 0.12, 0.15, 0xffd23f);
    }
    box(0, 1.35, -5.6, 3.2, 2.2, 2.4, 0xe8eef2);                    // wheelhouse
    box(0, 2.55, -5.6, 3.5, 0.22, 2.7, 0x7a3aa8);
    box(0, 1.5, -6.85, 2.2, 0.9, 0.12, 0xffe9a8);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.name = 'ferry-deck-chase-deck-mesh'; mesh.castShadow = false;
      this.deck.add(mesh);
    }
    // Cargo crates: real prop crates on the deck (foot 0.15 = old centres 0.7 minus half height).
    this.addDeckCrate(-2.1, 0.15, 5.8, 1.4, 1.1, 1.4);
    this.addDeckCrate(2.1, 0.15, 6.2, 1.4, 1.1, 1.4);
    this.addDeckCrate(-2.1, 1.075, 5.8, 1.1, 0.55, 1.1);
  }

  private spawnCourier() {
    if (this.courier) return;
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('gang', true, () => 0.42));
    m.object.visible = false;
    m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
    this.deck.add(m.object);
    this.courier = m;
  }

  private startChase() {
    const list = this.ferries();
    let idx = -1, bestD = Infinity;
    for (let i = 0; i < list.length; i++) if (list[i].state === 'dwell') {
      const d = Math.hypot(list[i].x - CX, list[i].z - CZ);
      if (d < bestD) { bestD = d; idx = i; }
    }
    if (idx < 0) { // No docked boat: run on the static deck at the pier.
      this.staticMode = true; this.ferryIdx = -1; this.prevFx = CX; this.prevFz = CZ;
      this.game.bus.emit('toast', { big: 'STATIC DECK', small: 'No ferry at berth - chase runs on the pier deck' });
    } else {
      this.staticMode = false; this.ferryIdx = idx;
      const ff = (this.game as any).ferries; if (ff?.riding) { ff.riding = null; ff.rideDeparted = false; }
      this.prevFx = list[idx].x; this.prevFz = list[idx].z;
    }
    this.spawnCourier();
    this.clx = 0; this.clz = -8; this.cwp = 1; this.pauseT = 0;
    this.kept = 0; this.nextMile = MILESTONE; this.timeLeft = CHASE_TIME;
    this.lostT = 0; this.spotGrace = 0; this.clean = true; this.acc = 0;
    try { this.wantedAtStart = this.game.wanted.level > 0; } catch { this.wantedAtStart = false; }
    this.active = true;
    const fx = this.staticMode ? CX : list[idx].x;
    const fz = this.staticMode ? CZ : list[idx].z;
    const yaw = this.staticMode ? 0 : list[idx].yaw;
    const w = this.toWorld(fx, fz, yaw, 0, 4.5);
    this.game.player.teleport(new THREE.Vector3(w.x, this.staticMode ? this.ground(w.x, w.z) : this.waterY(fx, fz) + 1.6, w.z));
    this.game.player.facing = yaw; this.game.player.frozen = false;
    this.courier!.object.visible = true;
    this.deck.visible = true; this.pierRun.visible = true; this.ring.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'ferry-deck-chase', text: 'Tail the courier 6-15 m behind for 60 s' });
    this.game.bus.emit('toast', { big: 'COURIER ON DECK', small: 'Stay 6-15 m behind him - get close and you are spotted' });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* no audio */ }
  }

  private endChase(ok: boolean, msg: string) {
    if (!this.active) return;
    this.active = false;
    this.deck.visible = false; this.pierRun.visible = false; this.ring.setVisible(false);
    if (this.courier) { this.courier.object.visible = false; if (this.courier.ready) this.courier.play('idle', 0.1); }
    this.setHud('');
    if (ok) {
      let pay: number = PAY.big;
      if (this.clean && this.wantedAtStart) pay = Math.round(PAY.big * 1.25);
      this.game.bus.emit('cash', { amount: pay, reason: 'ferry deck chase' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'ferry-deck-chase' });
      this.game.bus.emit('toast', { big: 'COURIER TAGGED', small: `+${pay} dollars - 60 s shadow${pay > PAY.big ? ' (wanted bonus)' : ''}` });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ferry-deck-chase' });
      this.game.bus.emit('toast', { big: 'CHASE OVER', small: msg });
    }
    const spot = this.scanLand(this.game.player.position.x, this.game.player.position.z);
    this.game.player.teleport(new THREE.Vector3(spot.x, this.ground(spot.x, spot.z), spot.z));
  }

  private updateCourier(dt: number, fx: number, fz: number, yaw: number) {
    if (!this.courier) return;
    if (this.pauseT > 0) { this.pauseT -= dt; this.courier.object.position.set(this.clx, 0, this.clz); return; }
    const target = WAYPOINTS[this.cwp];
    const dx = target.lx - this.clx, dz = target.lz - this.clz, dist = Math.hypot(dx, dz);
    if (dist < 0.4) {
      this.cwp = (this.cwp + 1) % WAYPOINTS.length;
      if (this.cwp === 0 && Math.random() < 0.35) this.pauseT = 1.6 + Math.random() * 1.4;
      return;
    }
    const step = Math.min(dist, this.cspeed * dt);
    this.clx += (dx / dist) * step; this.clz += (dz / dist) * step;
    this.courier.object.rotation.y = Math.atan2(dx, dz);
    this.courier.object.position.set(this.clx, 0, this.clz);
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - fx, cam.z - fz) < 200) this.courier.update(dt);
  }

  private tick1Hz(fx: number, fz: number, yaw: number) {
    const p = this.game.player.position;
    const local = this.toLocal(fx, fz, yaw, p.x, p.z);
    const d = Math.hypot(this.clx - local.lx, this.clz - local.lz);
    this.blip.x = this.toWorld(fx, fz, yaw, this.clx, this.clz).x;
    this.blip.z = this.toWorld(fx, fz, yaw, this.clx, this.clz).z;
    const relX = local.lx - this.clx, relZ = local.lz - this.clz;
    const target = WAYPOINTS[this.cwp];
    const hx = target.lx - this.clx, hz = target.lz - this.clz, hl = Math.hypot(hx, hz) || 1;
    const inFront = (relX * hx + relZ * hz) / hl; // > 3 = clearly ahead of the courier
    let status = '';
    if (d < SPOT_R && this.spotGrace <= 0) {
      this.clean = false; this.spotGrace = 3; this.timeLeft -= PENALTY;
      try { this.game.wanted.addHeat(50); } catch { /* wanted not ready */ }
      this.game.bus.emit('toast', { big: 'SPOTTED!', small: `-10 s and +50 heat - back off to 6 m or more` });
      status = 'SPOTTED - BACK OFF';
    } else if (d >= BAND_MIN && d <= BAND_MAX && inFront < 3) {
      this.kept++; this.lostT = 0;
      if (this.kept >= this.nextMile) {
        this.nextMile += MILESTONE;
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'ferry deck shadow' });
        this.game.bus.emit('toast', { big: `${this.nextMile - MILESTONE} s KEPT`, small: `+${PAY.petty} dollars - keep shadowing` });
      }
      status = 'SHADOWING';
    } else if (d > BAND_MAX) {
      this.lostT++;
      if (this.lostT >= LOST_AFTER) { this.lostT = 0; this.timeLeft -= PENALTY; status = 'LOST HIM -10 s'; }
      else status = `TOO FAR - ${LOST_AFTER - this.lostT}s`;
    } else if (d < BAND_MIN) {
      this.lostT = 0; status = 'TOO CLOSE';
    } else {
      this.lostT = 0; status = 'HE IS AHEAD OF YOU - FALL BACK';
    }
    if (this.spotGrace > 0) this.spotGrace--;
    this.setHud(`DECK CHASE  kept ${Math.min(this.kept, GOAL)}/${GOAL}  ${Math.max(0, Math.ceil(this.timeLeft))}s  ${Math.round(d)} m  ${status}`);
    if (this.kept >= GOAL) { this.endChase(true, ''); return; }
    if (this.timeLeft <= 0) this.endChase(false, 'The crossing ended before 60 s kept');
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camD = Math.hypot(cam.x - CX, cam.z - CZ);
    this.visible = this.active || camD < FAR;
    this.group.visible = this.visible;
    if (!this.visible && !this.active) return;
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= OPEN && hour < CLOSE;
    if (!this.active) {
      const p = this.game.player.position;
      if (open && !this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - CX, p.z - CZ) < 7) {
        this.blip.x = CX; this.blip.z = CZ;
        this.game.frameBlips.push(this.blip);
        (this.game as any).interact?.offer({
          id: 'ferry-deck-chase', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: `Chase the courier - ${PAY.big} dollars for 60 s shadow`,
          act: () => this.startChase(),
        });
      } else if (!open) this.setHud('');
      return;
    }
    // Active: resolve the deck frame (live boat or static pier deck).
    const f = this.staticMode ? null : this.ferry();
    if (!this.staticMode && !f) { this.endChase(false, 'Ferry data lost - chase over'); return; }
    const fx = this.staticMode ? CX : f!.x;
    const fz = this.staticMode ? CZ : f!.z;
    const yaw = this.staticMode ? 0 : f!.yaw;
    if (!this.staticMode) {
      const dx = fx - this.prevFx, dz = fz - this.prevFz;
      this.prevFx = fx; this.prevFz = fz;
      const p = this.game.player.position;
      if (!this.game.player.vehicle) { p.x += dx; p.z += dz; }
    }
    const local = this.toLocal(fx, fz, yaw, this.game.player.position.x, this.game.player.position.z);
    if (Math.abs(local.lx) > 3.2 || Math.abs(local.lz) > 9.5) {
      const w = this.toWorld(fx, fz, yaw, 0, 4.5);
      this.game.player.teleport(new THREE.Vector3(w.x, this.staticMode ? this.ground(w.x, w.z) : this.waterY(fx, fz) + 1.6, w.z));
      this.game.bus.emit('toast', { big: 'BACK ABOARD', small: 'You drifted off the deck' });
    }
    this.deck.position.set(fx, this.staticMode ? this.ground(fx, fz) : this.waterY(fx, fz) + 1.55, fz);
    this.deck.rotation.set(Math.sin(this.game.time * 0.7) * 0.02, yaw, Math.sin(this.game.time * 0.8) * 0.025);
    this.updateCourier(dt, fx, fz, yaw);
    const cw = this.toWorld(fx, fz, yaw, this.clx, this.clz);
    this.blip.x = cw.x; this.blip.z = cw.z;
    this.game.frameBlips.push(this.blip);
    this.ring.set(cw.x, this.deck.position.y + 0.15, cw.z, 2.1 + Math.sin(this.game.time * 4) * 0.35);
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endChase(false, 'The crossing ended before 60 s kept'); return; }
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.tick1Hz(fx, fz, yaw); }
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.courier) { this.deck.remove(this.courier.object); this.courier = null; }
    this.ring?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).ferryDeckChase;
  }
}
