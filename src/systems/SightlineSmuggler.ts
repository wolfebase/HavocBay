/**
 * S1337 - Sightline Smuggler: move only when the guards blink.
 * At stash (-138, 70) to van (-94, 94) off street z=82, hours 19:00-02:00, on foot. The fun is stealth by sight cone:
 * three guards sweep cones across the alley on different clocks and you slip
 * through the blind gaps, freezing in shadow between sweeps instead of racing
 * a timer. An offer arms a 4-minute smuggle: grab one crate at the stash,
 * carry it (its glow gives you away) to the blipped van. A full detection
 * meter ends the run with 50 heat; ducking hides you for 3 s but freezes you.
 * Clean delivery (meter under 50%) pays PAY.big; every 30 s fully unseen
 * adds a PAY.petty bonus. Guard patrols run in the park block north of
 * street z=82, so no cone or prop ever stands in a driving lane.
 * Perf: 3 guard peds, 3 cone meshes, one crate mesh, one blip, 1 Hz cone
 * check, skipped in a vehicle. game.sightlineSmuggler.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -138, CZ = 70;
const STASH: [number, number] = [-138, 70];
const VAN: [number, number] = [-94, 94];
const ROUND_T = 240, DUCK_T = 3, UNSEEN_BONUS_S = 30;
const VIEW = 14, HALF = 0.6, NEAR = 320, GUARD_NEAR = 150;
const OPEN_H = 19, CLOSE_H = 2;

interface GuardDef { ax: number; az: number; bx: number; bz: number; speed: number; period: number; phase: number; base: number; }
interface Guard { def: GuardDef; x: number; z: number; yaw: number; model: CharacterModel | null; cone: THREE.Mesh; mat: THREE.MeshBasicMaterial; }

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class SightlineSmuggler implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private guards: Guard[] = [];
  private crate: THREE.Mesh | null = null;
  private crateMat: THREE.MeshStandardMaterial | null = null;
  private stashRing!: InstHandle;
  private vanBeam!: InstHandle;
  private shadowDiscs: InstHandle[] = [];
  private blip: Blip = { x: STASH[0], z: STASH[1], color: '#ffb02e', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private active = false;
  private phase: 'stash' | 'carry' | 'done' = 'stash';
  private left = 0;
  private meter = 0;
  private seen = false;
  private checkAcc = 0;
  private unseenAcc = 0;
  private duckT = 0;
  private duckWasFrozen = false;
  private wins = 0;
  private seenTicks = 0;
  private shadowSpots: [number, number][] = [[-176, 70], [-176, 94], [-136, 70]];

  constructor(private game: Game) {
    (game as any).sightlineSmuggler = this;
    this.group.name = 'sightline-smuggler';
    game.gfx.scene.add(this.group);
    this.buildKit();
    this.buildGuards();
    this.buildCrate();
    this.stashRing = inst.add('ring', { x: STASH[0], y: 0.08, z: STASH[1], scale: 3, color: 0xffb02e, owner: this.group });
    this.vanBeam = inst.add('beam', { x: VAN[0], y: 0, z: VAN[1], sx: 2, sy: 12, sz: 2, color: 0xffb02e, owner: this.group });
    this.vanBeam.setVisible(false);
    for (const [x, z] of this.shadowSpots) {
      const d = inst.add('shadow', { x, y: 0.06, z, scale: 2.2, color: 0x10142c, owner: this.group });
      this.shadowDiscs.push(d);
    }
    this.crate!.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe6a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'sightline', name: 'SIGHTLINE', glyph: 'S', bg: '#7a1f2b',
        rows: () => [
          { t: 'Sightline Smuggler', s: this.active ? `${this.phase === 'stash' ? 'Grab the crate' : 'Carry it to the van'} - ${Math.ceil(this.left)}s - seen ${Math.round(this.meter)}%` : this.open() ? `4-minute smuggle, clean pays ${PAY.big} dollars` : `Open ${OPEN_H}:00-${CLOSE_H}:00`, c: '#ffb02e' },
          { t: 'Start a smuggle', s: this.active ? 'Smuggle live' : `Clean pays ${PAY.big} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private heightAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 0;
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H || h < CLOSE_H; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) => {
      const g = new THREE.BoxGeometry(sx, sy, sz);
      if (ry) g.rotateY(ry);
      parts.push(paint(g.translate(x, y, z), hex));
    };
    const sy = this.heightAt(STASH[0], STASH[1]), vy = this.heightAt(VAN[0], VAN[1]);
    box(STASH[0], sy + 1.2, STASH[1], 4.4, 2.4, 3.4, 0x4a3a2a); // stash shack
    box(STASH[0], sy + 2.55, STASH[1], 5, 0.25, 4, 0xffb02e);
    box(STASH[0], sy + 1.2, STASH[1] + 1.75, 3.6, 1.2, 0.08, 0x8a2f2f); // stash sign
    box(VAN[0], vy + 0.9, VAN[1], 2.2, 1.8, 4.6, 0x2a6f8a, 0.5); // van body
    box(VAN[0], vy + 0.45, VAN[1] + 2.2, 2, 0.9, 1.6, 0x1c2a36, 0.5); // van cab
    box(VAN[0], vy + 1.95, VAN[1], 2.4, 0.2, 4.8, 0xffb02e, 0.5); // van stripe
    for (const [x, z] of [[-173, 70], [-173, 94], [-133, 73]] as const) { // dumpsters / crate stacks = shadow cover
      box(x, this.heightAt(x, z) + 0.9, z, 1.8, 1.8, 1.1, 0x2f4a3a);
      box(x, this.heightAt(x, z) + 2, z, 1.4, 1.2, 0.9, 0x5a4a2a, 0.3);
    }
    for (let i = 0; i < 5; i++) { // alley barrels, on the pavements either side of street z=82
      const x = -132 + i * 6, z = i % 2 ? 94 : 70;
      parts.push(paint(new THREE.CylinderGeometry(0.45, 0.45, 1.1, 8).translate(x, this.heightAt(x, z) + 0.55, z), i % 2 ? 0x3a6a4a : 0x6a4a2a));
    }
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.15 }));
    mesh.name = 'sightline-kit';
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private guardCentres(): [number, number][] {
    return [[-140, 112], [-123, 120], [-106, 112]];
  }

  private buildGuards() {
    const centres = this.guardCentres();
    const defs: GuardDef[] = centres.map((c, i) => ({
      ax: c[0] - 7, az: c[1] - 3, bx: c[0] + 7, bz: c[1] + 3,
      speed: 1.5 + i * 0.35, period: 7 + i * 2.6, phase: i * 2.1, base: i * Math.PI * 2 / 3,
    }));
    for (let i = 0; i < defs.length; i++) {
      const mat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide });
      const geo = new THREE.CircleGeometry(VIEW, 16, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
      const cone = new THREE.Mesh(geo, mat);
      cone.name = `sightline-cone-${i}`;
      cone.renderOrder = 2;
      this.group.add(cone);
      let model: CharacterModel | null = null;
      try {
        model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
        model.applyLook(randomLook('police', i % 2 === 1, () => 0.23 + i * 0.17));
        this.group.add(model.object);
      } catch { model = null; }
      this.guards.push({ def: defs[i], x: defs[i].ax, z: defs[i].az, yaw: defs[i].base, model, cone, mat });
    }
  }

  private buildCrate() {
    this.crateMat = mats.unique({ color: 0x8a6a2a, roughness: 0.6, emissive: 0xffb02e, emissiveIntensity: 0.7 });
    this.crate = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.7, 0.9), this.crateMat);
    this.crate.name = 'sightline-crate';
    this.crate.castShadow = false;
    this.crate.position.set(STASH[0], this.heightAt(STASH[0], STASH[1]) + 0.4, STASH[1]);
    this.group.add(this.crate);
  }

  start() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    if (!this.open()) { this.game.hud.toast('SIGHTLINE SMUGGLER', `Closed - open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.active = true; this.phase = 'stash'; this.left = ROUND_T;
    this.meter = 0; this.seen = false; this.checkAcc = 0; this.unseenAcc = 0; this.duckT = 0; this.seenTicks = 0;
    this.crate!.visible = true;
    this.crate!.position.set(STASH[0], this.heightAt(STASH[0], STASH[1]) + 0.4, STASH[1]);
    this.game.bus.emit('mission', { kind: 'start', id: 'sightline-smuggler', text: 'Grab the crate, then slip past the cones to the van' });
    this.game.hud.toast('SMUGGLE ARMED!', `Grab the crate at the stash - 4 minutes - clean pays ${PAY.big} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.phase = 'stash'; this.duckT = 0;
    if (this.crate) this.crate.visible = false;
    this.unduck();
    this.game.bus.emit('mission', { kind: 'abandon', id: 'sightline-smuggler', text: 'Smuggle called off' });
    this.setHud('');
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.duckT = 0; this.unduck();
    if (this.crate) this.crate.visible = false;
    if (ok) {
      const clean = this.meter < 50;
      const pay = clean ? PAY.big : PAY.job;
      this.wins++;
      this.game.bus.emit('cash', { amount: pay, reason: 'sightline smuggle delivered' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'sightline-smuggler', text: `Crate delivered - +${pay} dollars` });
      this.game.hud.toast(clean ? 'CLEAN DELIVERY!' : 'DELIVERED - SPOTTED', `+${pay} dollars${clean ? ' - under 50% seen' : ' - seen too often'}`);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
    } else if (why === 'SPOTTED') {
      try { this.game.wanted.addHeat(50); } catch { /* wanted optional */ }
      this.game.bus.emit('mission', { kind: 'fail', id: 'sightline-smuggler', text: 'Meter full - guards made the crate' });
      this.game.hud.toast('BURNED!', 'Meter full - +50 heat');
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.6);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'sightline-smuggler', text: why });
      this.game.hud.toast('SMUGGLE FAILED', why);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
    }
    this.setHud('');
  }

  private duck() {
    if (!this.active || this.duckT > 0 || this.game.player.vehicle || this.game.dead) return;
    this.duckT = DUCK_T;
    this.duckWasFrozen = this.game.player.frozen;
    this.game.player.frozen = true;
    this.game.player.crouch = true;
    this.game.hud.toast('DUCKED IN SHADOW', 'Frozen 3 s - unseen while hidden');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.4);
  }

  private unduck() {
    if (this.duckT <= 0 && !this.duckWasFrozen) return;
    if (!this.duckWasFrozen) this.game.player.frozen = false;
    this.duckWasFrozen = false;
  }

  private grab() {
    if (!this.active || this.phase !== 'stash') return;
    this.phase = 'carry';
    this.game.hud.toast('CRATE GRABBED', 'Its glow gives you away - slip between the cones');
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
  }

  private deliver() {
    if (this.active && this.phase === 'carry') this.end(true, 'delivered');
  }

  private inShadow(px: number, pz: number): boolean {
    for (const [x, z] of this.shadowSpots) if ((px - x) ** 2 + (pz - z) ** 2 < 6.25) return true;
    return false;
  }

  private coneCheck() {
    const p = this.game.player.position;
    this.seen = false;
    if (this.duckT > 0 || this.game.player.vehicle) return;
    for (const g of this.guards) {
      const dx = p.x - g.x, dz = p.z - g.z;
      const dist = Math.hypot(dx, dz);
      if (dist >= VIEW) continue;
      const off = Math.atan2(Math.sin(Math.atan2(dx, dz) - g.yaw), Math.cos(Math.atan2(dx, dz) - g.yaw));
      if (Math.abs(off) < HALF) { this.seen = true; break; }
    }
  }

  private meterTick() {
    if (this.seen) {
      this.seenTicks++;
      let rate = this.phase === 'carry' ? 24 : 17;
      if (this.game.player.crouch) rate *= 0.6;
      if (this.inShadow(this.game.player.position.x, this.game.player.position.z)) rate *= 0.35;
      this.meter = Math.min(100, this.meter + rate);
      this.unseenAcc = 0;
      if (this.meter >= 100) { this.end(false, 'SPOTTED'); return; }
    } else {
      this.meter = Math.max(0, this.meter - 10);
      this.unseenAcc += 1;
      if (this.unseenAcc >= UNSEEN_BONUS_S) {
        this.unseenAcc = 0;
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'sightline unseen bonus' });
        this.game.hud.toast('UNSEEN 30s', `+${PAY.petty} dollars bonus`);
      }
    }
  }

  private stepGuards(dt: number) {
    const t = this.game.time;
    for (const g of this.guards) {
      const d = g.def;
      const len = Math.hypot(d.bx - d.ax, d.bz - d.az) || 1;
      const period = (2 * len) / d.speed;
      const cyc = ((t * d.speed / len) + d.phase) % 2;
      const u = cyc < 1 ? cyc : 2 - cyc;
      const prevX = g.x, prevZ = g.z;
      g.x = d.ax + (d.bx - d.ax) * u;
      g.z = d.az + (d.bz - d.az) * u;
      const mx = g.x - prevX, mz = g.z - prevZ;
      const moveYaw = Math.hypot(mx, mz) > 1e-6 ? Math.atan2(mx, mz) : g.yaw;
      g.yaw = moveYaw + Math.sin(t * (Math.PI * 2 / d.period) + d.phase) * 0.9;
      g.cone.position.set(g.x, this.heightAt(g.x, g.z) + 0.08, g.z);
      g.cone.rotation.y = g.yaw;
      const hot = this.seen && this.active;
      g.mat.color.setHex(hot ? 0xff4433 : this.active ? 0xffc833 : 0x66ff99);
      g.mat.opacity = this.active ? 0.26 : 0.16;
      if (g.model) {
        g.model.object.position.set(g.x, this.heightAt(g.x, g.z), g.z);
        g.model.object.rotation.y = g.yaw;
        try { if (g.model.ready) g.model.locomote(1.6); } catch { /* anim optional */ }
        g.model.update(dt);
      }
    }
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* optional */ }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.visible = near;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (this.duckT > 0) {
      this.duckT -= d;
      if (this.duckT <= 0) { this.duckT = 0; this.unduck(); }
    }
    const guardNear = Math.hypot(cam.x - CX, cam.z - CZ) < GUARD_NEAR;
    if (guardNear) this.stepGuards(d);

    if (!this.active) {
      this.stashRing.set(STASH[0], this.heightAt(STASH[0], STASH[1]) + 0.1, STASH[1], 3.2 + Math.sin(this.game.time * 3) * 0.3);
      this.stashRing.setColor(this.open() ? 0xffb02e : 0x5a6a72);
      this.vanBeam.setVisible(false);
      this.blip.x = STASH[0]; this.blip.z = STASH[1]; this.blip.color = '#ffb02e'; this.blip.size = 8;
      if (Math.hypot(p.x - CX, p.z - CZ) < 45) this.game.frameBlips.push(this.blip);
      if (onFoot && (p.x - STASH[0]) ** 2 + (p.z - STASH[1]) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'sightline-start', x: STASH[0], y: 1, z: STASH[1], r: 5, priority: 4,
          label: this.open() ? `Start smuggle - 4 min, clean pays ${PAY.big} dollars` : `Sightline Smuggler (open ${OPEN_H}:00-${CLOSE_H}:00)`,
          act: () => this.start(),
        });
      }
      this.setHud(this.open()
        ? `SIGHTLINE SMUGGLER - slip 3 cones, grab the crate, reach the van (clean ${PAY.big} dollars)`
        : `SIGHTLINE SMUGGLER - open ${OPEN_H}:00-${CLOSE_H}:00 - hour ${Math.floor(this.game.gfx.timeOfDay)}:00`);
      return;
    }

    if (this.game.player.vehicle) { this.setHud('SMUGGLE PAUSED - get out on foot'); return; }
    this.left -= d;
    if (this.left <= 0) { this.end(false, 'Out of time'); return; }

    this.checkAcc += d;
    if (this.checkAcc >= 1) { this.checkAcc = 0; this.coneCheck(); this.meterTick(); if (!this.active) return; }

    const target = this.phase === 'stash' ? STASH : VAN;
    this.stashRing.set(target[0], this.heightAt(target[0], target[1]) + 0.1, target[1], 2.6 + Math.sin(this.game.time * 4) * 0.35);
    this.stashRing.setColor(this.seen ? 0xff4433 : 0xffb02e);
    this.vanBeam.setTRS(VAN[0], this.heightAt(VAN[0], VAN[1]), VAN[1], 2, 12, 2, 0);
    this.vanBeam.setColor(this.phase === 'carry' ? 0x3cdc5a : 0x8a6a3a);
    this.vanBeam.setVisible(this.phase === 'carry');
    this.blip.x = target[0]; this.blip.z = target[1]; this.blip.color = this.phase === 'carry' ? '#3cdc5a' : '#ffb02e'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);

    if (this.crate) {
      if (this.phase === 'stash') {
        this.crate.position.set(STASH[0], this.heightAt(STASH[0], STASH[1]) + 0.4 + Math.sin(this.game.time * 2.5) * 0.06, STASH[1]);
      } else {
        this.crate.position.set(p.x + Math.sin(this.game.player.facing) * 1.2, this.heightAt(p.x, p.z) + 0.8, p.z + Math.cos(this.game.player.facing) * 1.2);
        this.crate.rotation.y = this.game.player.facing;
      }
      if (this.crateMat) this.crateMat.emissiveIntensity = this.seen ? 1.6 : 0.7 + Math.sin(this.game.time * 3) * 0.25;
    }

    if (onFoot && this.phase === 'stash' && (p.x - STASH[0]) ** 2 + (p.z - STASH[1]) ** 2 < 16) {
      (this.game as any).interact?.offer({
        id: 'sightline-grab', x: STASH[0], y: 1.2, z: STASH[1], r: 4, priority: 6, hold: 1,
        label: 'Grab the crate - then slip past the cones', act: () => this.grab(),
      });
    }
    if (onFoot && this.phase === 'carry' && (p.x - VAN[0]) ** 2 + (p.z - VAN[1]) ** 2 < 16) {
      (this.game as any).interact?.offer({
        id: 'sightline-deliver', x: VAN[0], y: 1.2, z: VAN[1], r: 4, priority: 6, hold: 1.5,
        label: `Load crate in the van - ${this.meter < 50 ? `clean +${PAY.big}` : `spotted +${PAY.job}`} dollars`, act: () => this.deliver(),
      });
    }
    if (onFoot && this.duckT <= 0) {
      (this.game as any).interact?.offer({
        id: 'sightline-duck', x: p.x, y: 1, z: p.z, r: 3, priority: 3,
        label: this.seen ? 'Duck into shadow (3 s, frozen)' : 'Duck into shadow (3 s)', act: () => this.duck(),
      });
    }

    const mins = Math.floor(Math.max(0, this.left) / 60), secs = Math.floor(Math.max(0, this.left) % 60);
    this.setHud(`${this.phase === 'stash' ? 'GRAB THE CRATE' : 'TO THE VAN'} - ${mins}:${String(secs).padStart(2, '0')} - SEEN ${Math.round(this.meter)}%${this.seen ? ' - IN A CONE!' : ''}${this.duckT > 0 ? ' - HIDDEN' : ''} - ${Math.round(Math.hypot(p.x - target[0], p.z - target[1]))}m`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.visible, phase: this.active ? this.phase : 'idle',
      meter: Math.round(this.meter), seen: this.seen, duckT: +this.duckT.toFixed(1),
      timeLeft: Math.max(0, Math.round(this.left * 10) / 10), unseenAcc: Math.round(this.unseenAcc),
      guards: this.guards.length, open: this.open(), wins: this.wins, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.unduck();
    try { this.stashRing.remove(); this.vanBeam.remove(); } catch { /* already gone */ }
    for (const d of this.shadowDiscs) { try { d.remove(); } catch { /* already gone */ } }
    this.shadowDiscs.length = 0;
    for (const g of this.guards) { g.cone.geometry.dispose(); g.mat.dispose(); }
    this.guards.length = 0;
    if (this.crate) { this.crate.geometry.dispose(); this.crateMat?.dispose(); this.crate = null; this.crateMat = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m !== this.crate) m.geometry.dispose(); });
    delete (this.game as any).sightlineSmuggler;
  }
}
