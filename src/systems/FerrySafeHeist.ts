/**
 * S1379 - Ferry Safe Heist. A safe on a night ferry deck that only opens at
 * sea: the dial turns (hold offer) only while the ferry is sailing, and
 * three crew peds sweep the deck, so you work the dial between sweeps and
 * stash the loot before docking. FerryFleet is consulted with ?. only - it
 * publishes moving boats via debug() with no deck API - so this runs on a
 * local deck at (-517, 320) with its own sailing cycle. Hours 19:00-02:00,
 * on foot. Three digits pay PAY.petty each; a crew spot within 3 m adds
 * 50 heat; stashing before docking pays PAY.heist.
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

const CX = -517, CZ = 320;
const NEAR = 280;
const HEIST_TIME = 240; // 4-minute crossing
const DOCK_MARGIN = 10; // last seconds of docking: dial stops turning
const SPOT_R = 3;
const WAYPOINTS: { lx: number; lz: number }[] = [
  { lx: 0, lz: -8.2 }, { lx: 2.4, lz: -3.5 }, { lx: -2.4, lz: -3.5 },
  { lx: 0, lz: 0 }, { lx: 2.4, lz: 3.5 }, { lx: -2.4, lz: 3.5 }, { lx: 0, lz: 8.2 },
];
const SAFE: { lx: number; lz: number } = { lx: 0, lz: -3.5 };
const GANGWAY: { lx: number; lz: number } = { lx: 0, lz: 8.5 };

interface Crew {
  model: CharacterModel;
  lx: number; lz: number; wp: number; pauseT: number; speed: number;
}

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class FerrySafeHeist implements System {
  static anchor = { x: CX, z: CZ, r: 130 };

  private group = new THREE.Group();
  private deck = new THREE.Group();
  private ring!: InstHandle;
  private lootRing!: InstHandle;
  private dial: THREE.Mesh | null = null;
  private door: THREE.Group | null = null;
  private lampMat: THREE.MeshStandardMaterial;
  private hud: HTMLDivElement;
  private lastHud = '';
  private disposed = false;
  private visible = false;

  private active = false;
  private voyageT = 0;
  private digits = 0;
  private opened = false;
  private spotGrace = 0;
  private acc = 0;
  private deckX = CX; private deckZ = CZ; private deckYaw = 0;
  private prevX = CX; private prevZ = CZ;
  private crew: Crew[] = [];
  private blip: { x: number; z: number; color: string; size?: number } = { x: CX, z: CZ, color: '#ffd23f', size: 10 };

  constructor(private game: Game) {
    (game as any).ferrySafeHeist = this;
    this.lampMat = mats.unique({ color: 0x2a1a08, emissive: 0xffb03a, emissiveIntensity: 1.2 });
    this.group.name = 'ferry-safe-heist';
    this.deck.name = 'ferry-safe-heist-deck';
    this.group.add(this.deck);
    this.game.gfx.scene.add(this.group);
    this.buildDeck();
    this.buildSafe();
    this.deck.visible = false; // deck, safe and crew appear only while a heist is live
    props.add(this.group, 'sign', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'SAFE', color: 0xffd23f });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.lootRing = inst.add('ring', { x: CX, y: 0.15, z: CZ + 8.5, scale: 2.4, color: 0x3fe07a, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down on deck'); });
  }

  busy() { return this.active; }

  debug() {
    let fleet = false;
    try { fleet = !!this.game.feature('FerryFleet') || !!(this.game as any).ferries; } catch { fleet = false; }
    return { active: this.active, visible: this.visible, digits: this.digits, opened: this.opened,
      voyageT: Math.max(0, Math.round(this.voyageT)), sailing: this.sailing(),
      fleet, crew: this.crew.length, x: CX, z: CZ };
  }

  private sailing() { return this.active && this.voyageT > DOCK_MARGIN; }
  private openHour() { const h = this.game.gfx.timeOfDay; return h >= 19 || h < 2; }
  private waterY(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (y !== null && Number.isFinite(y)) return y; } catch { /* */ }
    return -0.6;
  }
  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* */ }
    return 0.2;
  }
  private toWorld(lx: number, lz: number) {
    const s = Math.sin(this.deckYaw), c = Math.cos(this.deckYaw);
    return { x: this.deckX + s * lz + c * lx, z: this.deckZ + c * lz - s * lx };
  }
  private toLocal(wx: number, wz: number) {
    const dx = wx - this.deckX, dz = wz - this.deckZ, s = Math.sin(this.deckYaw), c = Math.cos(this.deckYaw);
    return { lx: c * dx - s * dz, lz: s * dx + c * dz };
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private sound() {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* */ }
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
    box(0, 0.15, 0, 6.4, 0.3, 19, 0x8a8f94); // deck plate
    box(0, 0.32, 0, 6.6, 0.06, 19.2, 0xd8262c); // painted stripe
    for (const s of [-1, 1]) {
      box(s * 3.05, 0.6, 0, 0.15, 1.1, 19, 0x3a3c40); // rails
      box(s * 3.05, 1.2, -9.4, 0.15, 0.12, 0.15, 0xffd23f);
      box(s * 3.05, 1.2, 9.4, 0.15, 0.12, 0.15, 0xffd23f);
    }
    box(0, 1.35, -8, 3.2, 2.2, 2.4, 0xe8eef2); // wheelhouse
    box(0, 2.55, -8, 3.5, 0.22, 2.7, 0x1a7a8a);
    box(0, 1.5, -9.25, 2.2, 0.9, 0.12, 0xffe9a8);
    box(0, 0.45, 9.3, 2.2, 0.2, 1.2, 0x6a4630); // gangway
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.name = 'ferry-safe-heist-deck-mesh'; mesh.castShadow = false;
      this.deck.add(mesh);
    }
    // Crates: real prop crates on the deck (foot 0.15 = old centres 0.7 minus half height).
    this.addDeckCrate(-2.1, 0.15, 5.8, 1.4, 1.1, 1.4);
    this.addDeckCrate(2.1, 0.15, 6.2, 1.4, 1.1, 1.4);
    this.addDeckCrate(-2.1, 1.075, 5.8, 1.1, 0.55, 1.1);
  }

  private buildSafe() {
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.6, 1.1), mats.std({ color: 0x3a4a55, roughness: 0.45, metalness: 0.7 }));
    body.position.set(SAFE.lx, 0.85, SAFE.lz);
    body.castShadow = false;
    this.deck.add(body);
    const door = new THREE.Group();
    door.position.set(SAFE.lx - 0.75, 0.8, SAFE.lz + 0.56);
    const slab = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.6, 0.12), mats.std({ color: 0x222c33, roughness: 0.4, metalness: 0.7 }));
    slab.position.set(0.75, 0, 0.06);
    const dial = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.14, 16).rotateX(Math.PI / 2), mats.std({ color: 0xd8dde2, roughness: 0.3, metalness: 0.8 }));
    dial.position.set(0.75, 0.1, 0.16);
    door.add(slab, dial);
    this.dial = dial; this.door = door;
    this.deck.add(door);
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.12, 0.4), this.lampMat);
    lamp.position.set(SAFE.lx, 2.1, SAFE.lz);
    this.deck.add(lamp);
  }

  private spawnCrew() {
    if (this.crew.length) return;
    for (let i = 0; i < 3; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.3 + i * 0.11));
      m.object.visible = false;
      m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
      this.deck.add(m.object);
      this.crew.push({ model: m, lx: WAYPOINTS[i].lx, lz: WAYPOINTS[i].lz, wp: (i + 1) % WAYPOINTS.length, pauseT: 0, speed: 1.7 + i * 0.15 });
    }
  }

  start() {
    if (this.active || this.game.player.vehicle || this.game.dead) return;
    this.spawnCrew();
    this.deck.visible = true;
    this.active = true; this.voyageT = HEIST_TIME; this.digits = 0; this.opened = false;
    this.spotGrace = 0; this.acc = 0;
    this.deckX = CX; this.deckZ = CZ; this.prevX = CX; this.prevZ = CZ;
    for (let i = 0; i < this.crew.length; i++) {
      this.crew[i].lx = WAYPOINTS[i].lx; this.crew[i].lz = WAYPOINTS[i].lz;
      this.crew[i].wp = (i + 1) % WAYPOINTS.length; this.crew[i].pauseT = 0;
      this.crew[i].model.object.visible = true;
    }
    if (this.door) this.door.rotation.y = 0;
    if (this.dial) this.dial.rotation.z = 0;
    this.lootRing.setVisible(false);
    const w = this.toWorld(0, 4.5);
    this.game.player.teleport(new THREE.Vector3(w.x, this.waterY(CX, CZ) + 1.7, w.z));
    this.game.player.facing = 0; this.game.player.frozen = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'ferry-safe-heist', text: 'Crack the ferry safe at sea - 3 digits, then stash before docking' });
    this.game.bus.emit('toast', { big: 'AT SEA', small: `Hold the dial through 3 digits - dock in ${HEIST_TIME}s - crew sweep the deck` });
    this.sound();
  }

  private turnDial() {
    if (!this.active || !this.sailing() || this.digits >= 3) return;
    this.digits++;
    if (this.dial) this.dial.rotation.z = -this.digits * 1.1;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'ferry safe digit' });
    this.game.bus.emit('toast', { big: `DIGIT ${this.digits} LOCKED`, small: `+${PAY.petty} dollars - ${3 - this.digits} to go` });
    this.sound();
    if (this.digits >= 3) {
      this.opened = true;
      if (this.door) this.door.rotation.y = -1.9;
      const w = this.toWorld(GANGWAY.lx, GANGWAY.lz);
      this.lootRing.set(w.x, this.deck.position.y + 0.15, w.z, 2.2);
      this.lootRing.setVisible(true);
      this.game.bus.emit('toast', { big: 'SAFE OPEN', small: 'Stash the loot at the gangway before docking' });
    }
  }

  private stash() {
    if (!this.active || !this.opened) return;
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'ferry safe heist' });
    this.sound();
    this.end(true, `+${PAY.heist} dollars stashed before docking`);
  }

  private end(ok: boolean, msg: string) {
    if (!this.active) return;
    this.active = false;
    this.deck.visible = false;
    for (const c of this.crew) { c.model.object.visible = false; if (c.model.ready) c.model.play('idle', 0.1); }
    if (this.door) this.door.rotation.y = 0;
    if (this.dial) this.dial.rotation.z = 0;
    this.lootRing.setVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'ferry-safe-heist' });
    this.game.bus.emit('toast', { big: ok ? 'LOOT STASHED' : 'HEIST OVER', small: msg });
    this.deckX = CX; this.deckZ = CZ; this.deckYaw = 0; this.prevX = CX; this.prevZ = CZ;
    const w = this.toWorld(0, 4.5);
    this.game.player.teleport(new THREE.Vector3(w.x, this.ground(w.x, w.z) + 0.35, w.z));
  }

  private updateCrew(dt: number, nearCam: boolean) {
    for (const c of this.crew) {
      if (c.pauseT > 0) { c.pauseT -= dt; c.model.object.position.set(c.lx, 0, c.lz); continue; }
      const t = WAYPOINTS[c.wp];
      const dx = t.lx - c.lx, dz = t.lz - c.lz, dist = Math.hypot(dx, dz);
      if (dist < 0.4) {
        c.wp = (c.wp + 1) % WAYPOINTS.length;
        if (Math.random() < 0.3) c.pauseT = 1.2 + Math.random() * 1.6;
        continue;
      }
      const step = Math.min(dist, c.speed * dt);
      c.lx += (dx / dist) * step; c.lz += (dz / dist) * step;
      c.model.object.position.set(c.lx, 0, c.lz);
      c.model.object.rotation.y = Math.atan2(dx, dz);
      if (nearCam) c.model.update(dt);
    }
  }

  private tick1Hz() {
    const local = this.toLocal(this.game.player.position.x, this.game.player.position.z);
    if (this.spotGrace > 0) this.spotGrace--;
    for (const c of this.crew) {
      if (Math.hypot(c.lx - local.lx, c.lz - local.lz) < SPOT_R && this.spotGrace <= 0) {
        this.spotGrace = 3;
        try { this.game.wanted.addHeat(50); } catch { /* wanted not ready */ }
        this.game.bus.emit('toast', { big: 'SPOTTED!', small: '+50 heat - break line of sight and keep working' });
        break;
      }
    }
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camD = Math.hypot(cam.x - CX, cam.z - CZ);
    this.visible = this.active || camD < NEAR;
    this.group.visible = this.visible;
    if (!this.visible) return;
    const p = this.game.player.position;
    const open = this.openHour();
    if (!this.active) {
      // At rest: only the SAFE sign and the ring at CX, CZ (set once at build).
      if (open && !this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - CX, p.z - CZ) < 7) {
        this.blip.x = CX; this.blip.z = CZ;
        this.game.frameBlips.push(this.blip);
        (this.game as any).interact?.offer({
          id: 'ferry-safe-start', x: CX, y: 1, z: CZ, r: 7, priority: 5, hold: 1,
          label: `Start ferry safe heist - ${PAY.heist} dollars at sea`,
          act: () => this.start(),
        });
      } else this.setHud('');
      return;
    }
    // Active: the crossing. Deck sails out and back in over the voyage.
    const progress = 1 - Math.max(0, this.voyageT) / HEIST_TIME;
    this.deckX = CX + Math.sin(progress * Math.PI * 2) * 3;
    this.deckZ = CZ - Math.sin(progress * Math.PI) * 20;
    this.deckYaw = Math.sin(progress * Math.PI) * 0.12;
    const dy = this.waterY(this.deckX, this.deckZ) + 1.55 + Math.sin(this.game.time * 0.9) * 0.12;
    this.deck.position.set(this.deckX, dy, this.deckZ);
    this.deck.rotation.set(Math.sin(this.game.time * 0.7) * 0.02, this.deckYaw, Math.sin(this.game.time * 0.8) * 0.025);
    if (!this.game.player.vehicle) { p.x += this.deckX - this.prevX; p.z += this.deckZ - this.prevZ; }
    this.prevX = this.deckX; this.prevZ = this.deckZ;
    const local = this.toLocal(p.x, p.z);
    if (Math.abs(local.lx) > 3.2 || Math.abs(local.lz) > 9.5) {
      const w = this.toWorld(0, 4.5);
      this.game.player.teleport(new THREE.Vector3(w.x, dy + 0.15, w.z));
      this.game.bus.emit('toast', { big: 'BACK ABOARD', small: 'You drifted off the deck' });
    }
    const sw = this.toWorld(SAFE.lx, SAFE.lz);
    this.blip.x = sw.x; this.blip.z = sw.z;
    this.game.frameBlips.push(this.blip);
    this.ring.set(sw.x, dy + 0.15, sw.z, 2.1 + Math.sin(this.game.time * 4) * 0.3);
    if (this.opened) {
      const gw = this.toWorld(GANGWAY.lx, GANGWAY.lz);
      this.lootRing.set(gw.x, dy + 0.15, gw.z, 2.2 + Math.sin(this.game.time * 4) * 0.3);
    }
    this.voyageT -= dt;
    if (this.voyageT <= 0) { this.end(false, 'The ferry docked before the loot was stashed'); return; }
    this.updateCrew(dt, Math.hypot(cam.x - this.deckX, cam.z - this.deckZ) < 200);
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.tick1Hz(); }
    const nearSafe = Math.hypot(local.lx - SAFE.lx, local.lz - SAFE.lz) < 4;
    const nearGang = Math.hypot(local.lx - GANGWAY.lx, local.lz - GANGWAY.lz) < 4;
    if (!this.game.player.vehicle && !this.game.dead) {
      if (this.opened && nearGang) {
        const gw2 = this.toWorld(GANGWAY.lx, GANGWAY.lz);
        (this.game as any).interact?.offer({
          id: 'ferry-safe-stash', x: gw2.x, y: 1, z: gw2.z, r: 4, priority: 7, hold: 1.5,
          label: `Stash the loot - +${PAY.heist} dollars before docking`,
          act: () => this.stash(),
        });
      } else if (!this.opened && nearSafe && this.sailing()) {
        (this.game as any).interact?.offer({
          id: 'ferry-safe-dial', x: sw.x, y: 1, z: sw.z, r: 4, priority: 6, hold: 2.2,
          label: `Turn dial ${this.digits + 1}/3 at sea - +${PAY.petty} dollars`,
          act: () => this.turnDial(),
        });
      }
    }
    const phase = this.opened ? 'STASH AT THE GANGWAY' : this.sailing() ? 'WORK THE DIAL BETWEEN SWEEPS' : 'DOCKING - DIAL LOCKED';
    this.setHud(`FERRY SAFE  digit ${this.digits}/3  dock in ${Math.max(0, Math.ceil(this.voyageT))}s  ${phase}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const c of this.crew) this.deck.remove(c.model.object);
    this.crew.length = 0;
    this.ring?.remove();
    this.lootRing?.remove();
    this.hud?.remove();
    this.lampMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).ferrySafeHeist;
  }
}
