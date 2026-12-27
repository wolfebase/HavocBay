/**
 * S1001 Supply-Drop Parachute Race - first crate down, first crate yours.
 * At (164, -287), 11:00-17:00, on foot: start a 4-minute race. A circling
 * plane drops 4 crates in sequence under parachutes; each drifts with the
 * wind, so the landing spot only firms up as it falls. Hold 1.5 s at a
 * landed crate to grab it (PAY.petty, +25% while wanted) before the rival
 * ped reaches it - a rival grab pays half. Grab all 4 to bank PAY.big.
 * Parachute visuals mirror Parachute.ts canopies; if CargoPlaneDropHeist
 * is running, the race waits its turn instead of stacking drops.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

const CX = 164, CZ = -287;
const START_X = 151, START_Z = -230;
const NEAR = 400;
const OPEN_H = 11, CLOSE_H = 17;
const DURATION = 240;
const DROP_EVERY = 22;
const FALL_H = 48;
const HOLD_S = 1.5;
const GRAB_R = 4.5;
const RIVAL_SPEED = 6.4;
const RIVAL_GRAB_DELAY = 3.2; // the player needs 0.4 s to react and 1.5 s of holding
const NEED = 3;
const COOLDOWN = 20;

interface Crate {
  idx: number;
  group: THREE.Group;
  fromX: number; fromZ: number;
  tx: number; tz: number;
  fallT: number; landed: boolean; resolved: boolean;
  rivalWait: number;
}

export class SupplyDropRace implements System {
  static anchor = { x: START_X, z: START_Z, r: 90 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private dyn = new THREE.Group();
  private planeGroup = new THREE.Group();
  private disposed = false;
  private state: 'idle' | 'active' = 'idle';
  private t = 0;
  private nextDrop = 0;
  private drops = 0;
  private got = 0;
  private rivalTaken = 0;
  private cooldown = 0;
  private gy = 0;
  private planeAng = 0;
  private windX = 2.5;
  private windZ = -1.5;
  private crates: Crate[] = [];
  private crateGeos: THREE.BufferGeometry[] = [];
  private rival: CharacterModel | null = null;
  private ring: InstHandle;
  private targetRing: InstHandle;
  private blip: Blip = { x: START_X, z: START_Z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];

  constructor(private game: Game) {
    (game as any).supplyDropRace = this;
    this.group.name = 'supply-drop-race';
    this.runGroup.name = 'supply-drop-race-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.dyn.name = 'supply-drop-race-dyn';
    this.dyn.visible = false;
    this.planeGroup.name = 'supply-drop-plane';
    this.planeGroup.visible = false;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = Math.max(0, y); } catch { /* flat fallback */ }
    this.buildStatic();
    props.add(this.group, 'sign', { x: START_X, z: START_Z, rotY: Math.PI / 2, text: 'SUPPLY-DROP\nRACE', color: 0x8a7a4a });
    props.add(this.group, 'lamp', { x: START_X + 2, z: START_Z, color: 0xffd98a });
    this.buildPlane();
    this.buildCrates();
    this.group.add(this.planeGroup);
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dyn);
    this.ring = inst.add('ring', { x: START_X, y: this.gy + 0.06, z: START_Z, scale: 5, color: 0xffd23f, owner: this.runGroup });
    this.targetRing = inst.add('ringThin', { x: CX, y: this.gy + 0.06, z: CZ, scale: 3, color: 0xff4455, owner: this.dyn });
    this.targetRing.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down'); });
  }

  private tint(g: THREE.BufferGeometry, hex: number) {
    const c = new THREE.Color(hex);
    const arr = new Float32Array((g.attributes.position.count ?? 0) * 3);
    for (let i = 0; i < arr.length; i += 3) { arr[i] = c.r; arr[i + 1] = c.g; arr[i + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return g;
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (yaw) g.rotateY(yaw);
      g.translate(x, y, z);
      parts.push(this.tint(g, hex));
    };
    add(3.2, 1.9, 2.6, CX - 12, this.gy + 0.95, CZ - 6, 0xb5893c, 0.3);
    add(3.2, 1.9, 2.6, CX - 8.6, this.gy + 0.95, CZ - 5.2, 0x8a6a35, 0.5);
    add(3.2, 1.9, 2.6, CX - 10.3, this.gy + 2.85, CZ - 5.6, 0xb5893c, 0.4);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      add(0.35, 7, 0.35, CX + Math.cos(a) * 26, this.gy + 3.5, CZ + Math.sin(a) * 26, 0x8a8f96);
      add(1.2, 0.25, 1.2, CX + Math.cos(a) * 26, this.gy + 7.1, CZ + Math.sin(a) * 26, 0xffd23f);
    }
    add(0.4, 2.4, 0.4, CX + 9, this.gy + 1.2, CZ + 9, 0x6d7680);
    add(0.4, 2.4, 0.4, CX + 13, this.gy + 1.2, CZ + 9, 0x6d7680);
    add(4.4, 0.3, 0.3, CX + 11, this.gy + 2.5, CZ + 9, 0xffd23f);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.runGroup.add(mesh);
  }

  private buildPlane() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z);
      parts.push(this.tint(g, hex));
    };
    add(3.4, 3.4, 20, 0, 0, 0, 0x9aa2ab);
    add(2.6, 2.4, 3.2, 0, 0.4, 11.4, 0xd8dee6);
    add(24, 0.5, 3.6, 0, 0.8, 1, 0x6d7680);
    add(10, 0.45, 2.6, 0, 1.1, -9, 0x6d7680);
    add(0.45, 3.2, 3, 0, 1.8, -9.4, 0xd8453c);
    add(1.5, 1.5, 4.4, -13, 0.8, 1, 0x4a525c);
    add(1.5, 1.5, 4.4, 13, 0.8, 1, 0x4a525c);
    add(2.6, 2.6, 0.3, 0, -0.4, 2, 0xffd23f);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.25 }));
    mesh.castShadow = false;
    this.planeGroup.add(mesh);
    const lamp = mats.unique({ color: 0xff4040, emissive: 0xff2222, emissiveIntensity: 2 });
    this.myMats.push(lamp);
    const lampGeo = new THREE.SphereGeometry(0.45, 10, 8);
    this.myGeos.push(lampGeo);
    const beacon = new THREE.Mesh(lampGeo, lamp);
    beacon.position.set(0, 2.6, -1);
    this.planeGroup.add(beacon);
    (this.planeGroup as any)._lamp = lamp;
  }

  private buildCrates() {
    const boxGeo = new THREE.BoxGeometry(2.1, 2.1, 2.1).toNonIndexed();
    const canopyGeo = new THREE.SphereGeometry(2.6, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2);
    this.crateGeos.push(boxGeo, canopyGeo);
    const boxMat = mats.std({ color: 0xb5893c, roughness: 0.8 });
    const canopyMat = mats.basic({ color: 0xff8c3a });
    for (let i = 0; i < 4; i++) {
      const g = new THREE.Group();
      const box = new THREE.Mesh(boxGeo, boxMat); box.castShadow = false;
      const canopy = new THREE.Mesh(canopyGeo, canopyMat);
      canopy.position.y = 3.4; canopy.scale.y = 0.55; canopy.castShadow = false;
      g.add(box, canopy);
      g.visible = false;
      this.dyn.add(g);
      this.crates.push({ idx: i, group: g, fromX: 0, fromZ: 0, tx: 0, tz: 0, fallT: 0, landed: false, resolved: false, rivalWait: 0 });
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private heistBusy(): boolean {
    try {
      const d = (this.game.feature('CargoPlaneDropHeist') as any)?.debug?.();
      return !!(d && d.active === true);
    } catch { return false; }
  }

  private audio(path: string, x: number, z: number) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(x, 1, z) }); } catch { /* no audio */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private start() {
    if (this.state !== 'idle' || this.game.dead || this.cooldown > 0 || !this.open()) return;
    if (this.heistBusy()) { this.game.hud.toast('CARGO HEIST IN PROGRESS', 'Wait for the night drop to finish first'); return; }
    this.state = 'active';
    this.t = 0; this.nextDrop = 3; this.drops = 0; this.got = 0; this.rivalTaken = 0;
    this.windX = (Math.random() * 2 - 1) * 2.6;
    this.windZ = (Math.random() * 2 - 1) * 2.6;
    this.planeAng = Math.random() * Math.PI * 2;
    this.runGroup.visible = true;
    this.dyn.visible = true;
    this.planeGroup.visible = true;
    for (const c of this.crates) { c.group.visible = false; c.landed = false; c.resolved = false; c.fallT = 0; c.rivalWait = 0; }
    this.spawnRival();
    this.game.bus.emit('mission', { kind: 'start', id: 'supply-drop-race', text: 'Supply-drop race: grab 3 of the 4 parachute crates' });
    this.game.wanted?.addHeat(25);
    this.game.hud.toast('SUPPLY-DROP RACE!', 'Stand where the crate comes down - 3 of 4 win');
    this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg', CX, CZ);
  }

  private spawnRival() {
    if (this.rival) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('gang', false, () => 0.37));
      m.object.position.set(CX - 30, this.gy, CZ - 30);
      m.whenReady.then(() => m.play('run', 0)).catch(() => {});
      this.dyn.add(m.object);
      this.rival = m;
    } catch { this.rival = null; }
  }

  private dropCrate() {
    const c = this.crates[this.drops];
    if (!c) return;
    const a = (this.drops * 1.7 + Math.random() * 0.6) % (Math.PI * 2);
    const r = 14 + Math.random() * 10;
    const fromX = CX + Math.cos(a) * r;
    const fromZ = CZ + Math.sin(a) * r;
    // Wind pushes the crate past its release point; landing stays in the zone.
    const drift = 6 + Math.random() * 8;
    const wa = Math.random() * Math.PI * 2;
    let tx = fromX + Math.cos(wa) * drift;
    let tz = fromZ + Math.sin(wa) * drift;
    const dx = tx - CX, dz = tz - CZ, d = Math.hypot(dx, dz);
    if (d > 38) { tx = CX + (dx / d) * 38; tz = CZ + (dz / d) * 38; }
    c.fromX = fromX; c.fromZ = fromZ; c.tx = tx; c.tz = tz;
    c.fallT = 0; c.landed = false; c.resolved = false; c.rivalWait = 0;
    c.group.visible = true;
    c.group.position.set(fromX, this.gy + FALL_H, fromZ);
    c.group.rotation.set(0, Math.random() * Math.PI, 0);
    this.drops++;
    this.nextDrop = DROP_EVERY;
    this.audio('/assets/audio/kenney-interface-sounds/drop_002.ogg', fromX, fromZ);
  }

  private updatePlane(dt: number) {
    this.planeAng += 0.18 * dt;
    const r = 72;
    this.planeGroup.position.set(CX + Math.cos(this.planeAng) * r, this.gy + FALL_H, CZ + Math.sin(this.planeAng) * r);
    this.planeGroup.rotation.set(0, -this.planeAng + Math.PI / 2 + Math.PI, -0.25);
    const lamp = (this.planeGroup as any)._lamp as THREE.MeshStandardMaterial | undefined;
    if (lamp) lamp.emissiveIntensity = 1.2 + Math.sin(this.t * 6) * 1.2;
  }

  private activeCrate(): Crate | null {
    for (const c of this.crates) if (!c.resolved) return c;
    return null;
  }

  private updateCrates(dt: number) {
    let target: Crate | null = null;
    for (const c of this.crates) {
      if (c.resolved) continue;
      if (!target) target = c;
      if (!c.landed) {
        c.fallT += dt / 8;
        const k = Math.min(1, c.fallT);
        // Ease-out fall under canopy, drifting with wind + sway.
        const e = 1 - (1 - k) * (1 - k);
        const sway = Math.sin(k * 9 + c.idx * 2.1) * 1.2 * (1 - k);
        c.group.position.set(
          c.fromX + (c.tx - c.fromX) * e + sway,
          this.gy + FALL_H * (1 - e) + 1.1 * k,
          c.fromZ + (c.tz - c.fromZ) * e + Math.cos(k * 8 + c.idx) * 1.2 * (1 - k),
        );
        c.group.rotation.y += dt * 0.5;
        if (k >= 1) {
          c.landed = true;
          c.group.position.set(c.tx, this.gy + 1.1, c.tz);
          c.group.rotation.set(0, 0, 0);
          this.audio('/assets/audio/kenney-impact-sounds/impactGeneric_light_000.ogg', c.tx, c.tz);
          this.game.hud.toast('CRATE DOWN', `Hold to grab crate ${c.idx + 1} of 4`);
        }
      }
    }
    // one blip + target ring on the earliest unresolved crate
    if (target) {
      const px = target.landed ? target.tx : target.group.position.x;
      const pz = target.landed ? target.tz : target.group.position.z;
      this.blip.x = px; this.blip.z = pz;
      this.blip.color = target.landed ? '#ffd23f' : '#9ad1ff';
      this.game.frameBlips.push(this.blip);
      this.targetRing.set(px, this.gy + 0.06, pz, target.landed ? 4 : 3);
      this.targetRing.setColor(target.landed ? 0xffd23f : 0x9ad1ff);
      this.targetRing.setVisible(true);
    } else this.targetRing.setVisible(false);
    return target;
  }

  private updateRival(dt: number, target: Crate | null) {
    const r = this.rival;
    if (!r || !target) return;
    const o = r.object;
    const tx = target.landed ? target.tx : target.group.position.x;
    const tz = target.landed ? target.tz : target.group.position.z;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const d = Math.hypot(dx, dz);
    if (d > 2.2) {
      const step = Math.min(d - 2.2, RIVAL_SPEED * dt);
      o.position.x += (dx / d) * step;
      o.position.z += (dz / d) * step;
      o.rotation.y = Math.atan2(dx, dz);
      try { if (r.ready) r.play('run', 0); } catch { /* clip loading */ }
      target.rivalWait = 0;
      return;
    }
    // Rival arrived: it needs a beat to work the crate open.
    if (!target.landed) { try { if (r.ready) r.play('run', 0); } catch { /* */ } return; }
    target.rivalWait += dt;
    try { if (r.ready) r.play('idle', 0); } catch { /* */ }
    if (target.rivalWait >= RIVAL_GRAB_DELAY) this.rivalGrab(target);
  }

  private rivalGrab(c: Crate) {
    if (c.resolved) return;
    c.resolved = true;
    this.rivalTaken++;
    c.group.visible = false;
    const half = Math.floor(PAY.petty / 2);
    this.game.bus.emit('cash', { amount: half, reason: 'rival grabbed supply crate' });
    this.game.wanted?.addHeat(15);
    this.game.hud.toast(`RIVAL GRABBED CRATE ${c.idx + 1}`, `Half share only - +${half} dollars`);
    this.audio('/assets/audio/kenney-interface-sounds/error_001.ogg', c.tx, c.tz);
    this.checkDone();
  }

  private grab(c: Crate) {
    if (this.state !== 'active' || c.resolved || !c.landed) return;
    c.resolved = true;
    this.got++;
    c.group.visible = false;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'supply-drop crate' });
    this.game.wanted?.addHeat(10);
    this.game.hud.toast(`CRATE ${this.got}/4 YOURS`, wanted ? `Wanted bonus - +${pay} dollars` : `+${pay} dollars`);
    this.audio('/assets/audio/kenney-interface-sounds/success_001.ogg', c.tx, c.tz);
    this.checkDone();
  }

  private checkDone() {
    if (this.state !== 'active') return;
    if (this.got + this.rivalTaken >= 4) {
      if (this.got >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.big, reason: 'supply-drop race won' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'supply-drop-race' });
        this.game.hud.toast('RACE WON!', `${this.got} of 4 crates - bonus +${PAY.big} dollars`);
      } else {
        this.game.bus.emit('mission', { kind: 'fail', id: 'supply-drop-race' });
        this.game.hud.toast('RACE OVER', `Rival took ${this.rivalTaken} of 4 - no bonus`);
      }
      this.end(true);
    }
  }

  private end(_ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.runGroup.visible = false;
    this.planeGroup.visible = false;
    this.dyn.visible = false;
    this.targetRing.setVisible(false);
    for (const c of this.crates) c.group.visible = false;
    if (this.rival) { this.dyn.remove(this.rival.object); this.rival = null; }
    this.cooldown = COOLDOWN;
    this.setHud('');
    if (why) this.game.hud.toast('RACE OVER', why);
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return { active: this.state === 'active', visible: this.group.visible || this.dyn.visible, state: this.state, got: this.got, rivalTaken: this.rivalTaken, drops: this.drops, hoursOpen: this.open() };
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar;
    if (this.state === 'active') {
      this.t += dt;
      if (this.game.dead) { this.end(false, 'You went down'); return; }
      if (this.t >= DURATION) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'supply-drop-race' });
        this.game.hud.toast('TIME UP', 'The plane left without you');
        this.end(false);
        return;
      }
      if (this.drops < 4) {
        this.nextDrop -= dt;
        if (this.nextDrop <= 0) this.dropCrate();
      }
      this.updatePlane(dt);
      const target = this.updateCrates(dt);
      if (!camFar) {
        this.updateRival(dt, target);
        if (this.rival && Math.hypot(cam.x - this.rival.object.position.x, cam.z - this.rival.object.position.z) < 120) {
          try { this.rival.update(dt); } catch { /* model loading */ }
        }
        if (target && target.landed && !this.game.player.vehicle && !this.game.dead) {
          const p = this.game.player.position;
          if ((p.x - target.tx) ** 2 + (p.z - target.tz) ** 2 < GRAB_R * GRAB_R) {
            const wanted = this.game.wanted.level > 0;
            (this.game as any).interact?.offer({
              id: `supply-drop-grab-${target.idx}`, x: target.tx, y: 1, z: target.tz, r: GRAB_R, priority: 8, hold: HOLD_S,
              label: `Hold to grab crate ${target.idx + 1}/4 - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`,
              act: () => this.grab(target!),
            });
          }
        }
      }
      const left = Math.max(0, Math.ceil(DURATION - this.t));
      this.setHud(`SUPPLY-DROP ${this.got}/4 YOURS - RIVAL ${this.rivalTaken} - ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left${this.game.wanted.level > 0 ? ' - wanted +25%' : ''}`);
      return;
    }
    this.dyn.visible = false;
    if (camFar) { this.setHud(''); return; }
    const p = this.game.player.position;
    if ((p.x - START_X) ** 2 + (p.z - START_Z) ** 2 < 36) {
      if (this.open() && this.cooldown <= 0) {
        (this.game as any).interact?.offer({
          id: 'supply-drop-start', x: START_X, y: 1, z: START_Z, r: 6, priority: 5,
          label: `Start supply-drop race - 4 crates, ${PAY.big} dollars`,
          act: () => this.start(),
        });
        this.setHud(`SUPPLY-DROP RACE - 4 parachute crates, each ${PAY.petty} dollars, finish ${PAY.big} dollars`);
      } else {
        this.setHud(this.open() ? `SUPPLY-DROP RESTING (${Math.ceil(this.cooldown)}s)` : `SUPPLY-DROPS ${OPEN_H}:00-${CLOSE_H}:00 - come back in daylight`);
        if (this.open() && this.cooldown > 0) {
          (this.game as any).interact?.offer({
            id: 'supply-drop-rest', x: START_X, y: 1, z: START_Z, r: 6, priority: 3,
            label: `Race resting - ${Math.ceil(this.cooldown)}s`, act: () => this.game.hud.toast('RACE RESTING', 'Next drop in a moment'),
          });
        }
      }
    } else this.setHud('');
    if ((p.x - START_X) ** 2 + (p.z - START_Z) ** 2 < 4900) {
      this.blip.x = START_X; this.blip.z = START_Z; this.blip.color = this.open() ? '#ffd23f' : '#888888';
      this.game.frameBlips.push(this.blip);
    }
  }

  dispose() {
    this.disposed = true;
    if (this.rival) { this.dyn.remove(this.rival.object); this.rival = null; }
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.myGeos) g.dispose();
    for (const g of this.crateGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.ring.remove(); this.targetRing.remove();
    this.hud?.remove();
    delete (this.game as any).supplyDropRace;
  }
}
