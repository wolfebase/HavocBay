/**
 * S3809 - Isla Inland Dance Crew on the clearing at x -520, z 1900
 * (ground y 5.4, gentle slope). The speaker stack is the metronome: it
 * sways on a 4.4 s cycle and a drop only lands while the stack leans
 * toward the crowd. Hold the drop offer for 1 s and finish the hold while
 * the stack is leaning in; call it while the stack is still or leaning
 * back and you are off the floor for 10 s. A set runs 120 s, each landed
 * drop pays PAY.petty, and 6 drops bank PAY.job. At rest only the
 * turquoise DANCE sign and one 2.5 m ring show; the coral dance front,
 * the swaying stack, the dancers and the parked car appear for a set.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';

const CX = -520, CZ = 1900, GY = 5.4; // fallback ground; live heights come from city.heightAt
const STACK_X = CX + 3.4, STACK_Z = CZ - 3.6; // speaker stack, north of the dancers
const SWAY_PERIOD = 4.4; // seconds per full sway cycle
const SWAY_AMP = 0.24; // radians of stack lean
const SWAY_IN = 0.04; // lean past this counts as "toward the crowd"
const SET_DUR = 120;
const HOLD_S = 1;
const NEAR = 300;
const CORAL = 0xff6a5e;
const TEAL = 0x2ee6d6;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class IslaInlandDanceCrew implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: ReturnType<typeof inst.add> | null = null;
  private dancers: CharacterModel[] = [];
  private stackPivot = new THREE.Group();
  private stackGeo: THREE.BufferGeometry | null = null;
  private staticGeo: THREE.BufferGeometry | null = null;
  private lampHead!: THREE.Mesh;
  private lampGeo: THREE.BufferGeometry | null = null;
  private lampMat = mats.unique({ color: 0x20302e, emissive: TEAL, emissiveIntensity: 1.2, roughness: 0.4 });
  private lampWasIn = false;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#2ee6d6', size: 9 };
  private live = false;
  private setStart = 0;
  private drops = 0;
  private lockoutUntil = 0;
  private cooldownUntil = 0;
  private hudAcc = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).islaInlandDanceCrew = this;
    this.group.name = 'isla-inland-dance-crew';
    this.group.add(this.liveGroup);
    this.liveGroup.visible = false;
    this.buildStatic();
    this.buildStack();
    this.buildLampHead();
    this.buildLiveProps();
    this.buildDancers();
    this.ring = inst.add('ring', { x: CX, y: this.ground(CX, CZ) + 0.05, z: CZ, scale: 2.5, color: 0x8a8fa0, owner: this.group });
    props.add(this.group, 'neon', { x: CX, y: this.ground(CX, CZ) + 3.7, z: CZ, text: 'DANCE', color: TEAL });
    game.gfx.scene.add(this.group);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8fff2;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less: the drops still work */ }
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* slope fallback */ }
    return GY;
  }

  private merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    return geo;
  }

  // Coral dance front, floor slab and beat-lamp pole: one shared vertex-colour material.
  private buildStatic() {
    const gy = this.ground(CX, CZ);
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
      const t = g.toNonIndexed(); t.translate(x, y, z); parts.push(tint(t, hex));
    };
    add(new THREE.BoxGeometry(11, 0.12, 8.5), CX, gy + 0.06, CZ + 0.5, 0x8a3a33); // dance floor
    add(new THREE.BoxGeometry(11, 0.9, 0.45), CX, gy + 0.55, CZ + 4.8, CORAL); // coral front
    add(new THREE.BoxGeometry(11, 0.13, 0.52), CX, gy + 1.06, CZ + 4.8, 0x1fb8a8); // teal trim
    add(new THREE.BoxGeometry(0.4, 1.15, 0.5), CX - 5.3, gy + 0.58, CZ + 4.8, 0xc94f45);
    add(new THREE.BoxGeometry(0.4, 1.15, 0.5), CX + 5.3, gy + 0.58, CZ + 4.8, 0xc94f45);
    const pole = new THREE.CylinderGeometry(0.09, 0.11, 3.8, 8);
    const pt = pole.toNonIndexed(); pt.translate(CX + 6.4, gy + 1.9, STACK_Z + 0.4); parts.push(tint(pt, 0x2a2e36));
    const geo = this.merge(parts);
    if (!geo) return;
    this.staticGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.15 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.liveGroup.add(mesh);
  }

  // Two speaker boxes on a stand, built in pivot space so rotation.x sways the whole stack.
  private buildStack() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
      const t = g.toNonIndexed(); t.translate(x, y, z); parts.push(tint(t, hex));
    };
    add(new THREE.BoxGeometry(1.35, 0.14, 1.05), 0, 0.07, 0, 0x17191f);
    add(new THREE.BoxGeometry(1.15, 1.5, 0.85), 0, 0.82, 0, 0x23262e);
    add(new THREE.BoxGeometry(1.15, 1.5, 0.85), 0, 2.32, 0, 0x2e333d);
    add(new THREE.BoxGeometry(1.3, 0.1, 0.95), 0, 1.6, 0, 0x17191f);
    add(new THREE.BoxGeometry(0.9, 1.1, 0.06), 0, 0.82, 0.44, 0x3a4150);
    add(new THREE.BoxGeometry(0.9, 1.1, 0.06), 0, 2.32, 0.44, 0x3a4150);
    const disc = (y: number, r: number, hex: number) => {
      const c = new THREE.CylinderGeometry(r, r, 0.08, 18);
      c.rotateX(Math.PI / 2); // axis along z, facing the crowd
      const t = c.toNonIndexed(); t.translate(0, y, 0.48); parts.push(tint(t, hex));
    };
    disc(0.97, 0.34, 0x0d0f14); disc(2.42, 0.22, 0x0d0f14); disc(2.92, 0.14, TEAL);
    const geo = this.merge(parts);
    if (!geo) return;
    this.stackGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.stackPivot.position.set(STACK_X, this.ground(STACK_X, STACK_Z), STACK_Z);
    this.stackPivot.add(mesh);
    this.liveGroup.add(this.stackPivot);
  }

  // The beat lamp head: the only animated material in the feature.
  private buildLampHead() {
    const gy = this.ground(CX + 6.4, STACK_Z + 0.4);
    this.lampGeo = new THREE.BoxGeometry(0.55, 0.35, 0.55);
    this.lampHead = new THREE.Mesh(this.lampGeo, this.lampMat);
    this.lampHead.position.set(CX + 6.4, gy + 3.95, STACK_Z + 0.4);
    this.lampHead.castShadow = false;
    this.liveGroup.add(this.lampHead);
  }

  private buildLiveProps() {
    props.add(this.liveGroup, 'stall', { x: CX - 6.5, y: this.ground(CX - 6.5, CZ - 2.5), z: CZ - 2.5, rotY: Math.PI / 2, text: 'DANCE CREW', color: CORAL });
    props.add(this.liveGroup, 'lamp', { x: CX - 7.2, y: this.ground(CX - 7.2, CZ + 3.5), z: CZ + 3.5 });
    props.add(this.liveGroup, 'floodlight', { x: CX + 7.8, y: this.ground(CX + 7.8, CZ + 2.2), z: CZ + 2.2, rotY: -Math.PI / 2 });
    props.add(this.liveGroup, 'cones', { x: CX - 4, y: this.ground(CX - 4, CZ + 6.8), z: CZ + 6.8, rotY: Math.PI / 2 });
  }

  private buildDancers() {
    for (let i = 0; i < 6; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      try { m.applyLook(randomLook('casual', i % 2 === 1, () => 0.21 + i * 0.19)); } catch { /* queued until ready */ }
      const a = Math.PI / 6 + i * (Math.PI / 3);
      const x = CX + Math.sin(a) * 2.3, z = CZ + Math.cos(a) * 2.3;
      m.object.position.set(x, this.ground(x, z), z);
      m.object.rotation.y = Math.atan2(-Math.sin(a), -Math.cos(a));
      m.object.visible = false;
      this.group.add(m.object);
      this.dancers.push(m);
    }
  }

  start() { if (!this.live && !this.disposed) this.startSet(); }
  stop() { if (this.live) this.endSet(); }
  busy() { return this.live; }

  private swayAngle(): number {
    const elapsed = this.game.time - this.setStart;
    return SWAY_AMP * Math.sin((elapsed / SWAY_PERIOD) * Math.PI * 2);
  }

  private swayIn(): boolean { return this.swayAngle() > SWAY_IN; }

  private startSet() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.setStart = this.game.time;
    this.drops = 0;
    this.lockoutUntil = 0;
    this.cooldownUntil = 0;
    this.liveGroup.visible = true;
    for (const d of this.dancers) {
      d.object.visible = true;
      try { d.dance((this.dancers.indexOf(d) % 3) + 2, 120); } catch { /* loading */ }
    }
    this.ring?.setColor(TEAL);
    this.spawnCar();
    this.game.hud.toast('DANCE SET', 'Ride the sway - drop only while the stack leans in');
  }

  private endSet() {
    if (!this.live) return;
    this.live = false;
    this.liveGroup.visible = false;
    for (const d of this.dancers) { try { d.dance(0); } catch { /* recycled */ } d.object.visible = false; }
    this.ring?.setColor(0x8a8fa0);
    this.removeCar();
    this.setHud('');
    this.game.hud.toast('SET OVER', this.drops > 0 ? `${this.drops} drops banked this set` : 'No drops landed');
  }

  private spawnCar() {
    this.removeCar();
    const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    const x = CX - 9, z = CZ + 7.5;
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, this.ground(x, z) + 0.9, z), Math.PI / 2, CORAL);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (!this.car) return;
    const v = this.car; this.car = null;
    if (!v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* already gone */ } }
  }

  private callDrop() {
    if (!this.live || this.disposed) return;
    const now = this.game.time;
    if (now < this.lockoutUntil || now < this.cooldownUntil) return;
    if (this.swayIn()) {
      this.drops++;
      this.cooldownUntil = now + 1.6;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'isla inland dance drop' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      if (this.drops >= 6) {
        this.drops = 0;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'isla inland dance six drops' });
        this.game.hud.toast('SET BANKED', `6 drops - +${PAY.job} dollars`);
      } else {
        this.game.hud.toast('DROP LANDED', `${this.drops}/6 drops - +${PAY.petty} dollars`);
      }
    } else {
      this.lockoutUntil = now + 10;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.game.hud.toast('STILL STACK', 'Off the floor for 10 seconds');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.live && this.game.time - this.setStart >= SET_DUR) { this.endSet(); return; }
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 625;
    const canAct = nearPlayer && !this.game.player.vehicle && !this.game.dead;
    if (this.live) {
      const angle = this.swayAngle();
      this.stackPivot.rotation.x = angle;
      const inSway = angle > SWAY_IN;
      if (inSway !== this.lampWasIn) {
        this.lampWasIn = inSway;
        this.lampMat.emissive.setHex(inSway ? TEAL : CORAL);
      }
      this.lampMat.emissiveIntensity = 0.7 + ((angle / SWAY_AMP + 1) / 2) * 1.8;
      for (const d of this.dancers) d.update(dt);
      this.game.frameBlips.push(this.blip);
      this.hudAcc += dt;
      if (this.hudAcc >= 0.25) {
        this.hudAcc = 0;
        if (!canAct) this.setHud('');
        else if (this.game.time < this.lockoutUntil) this.setHud(`STACK STILL - ${Math.ceil(this.lockoutUntil - this.game.time)}s off the floor`);
        else if (inSway) this.setHud(`STACK LEANING IN - hold to drop! ${this.drops}/6`);
        else this.setHud(`STACK LEANING BACK - wait for the sway - ${this.drops}/6`);
      }
      if (canAct && this.game.time >= this.lockoutUntil) {
        const inter = (this.game as any).interact;
        if (inter && typeof inter.offer === 'function') {
          inter.offer({
            id: 'isla-inland-dance-crew-drop', x: CX, y: this.ground(CX, CZ) + 1, z: CZ, r: 7, priority: 4, hold: HOLD_S,
            label: `Call the drop - ${this.drops}/6, +${PAY.petty} dollars`,
            act: () => this.callDrop(),
          });
        }
      }
    } else {
      this.setHud('');
      if (canAct) {
        const inter = (this.game as any).interact;
        if (inter && typeof inter.offer === 'function') {
          inter.offer({
            id: 'isla-inland-dance-crew-start', x: STACK_X, y: this.ground(STACK_X, STACK_Z) + 1, z: STACK_Z, r: 7, priority: 4,
            label: `Start the dance set - drops pay ${PAY.petty} dollars`,
            act: () => this.startSet(),
          });
        }
      }
    }
  }

  dispose() {
    this.disposed = true;
    if (this.live) this.live = false;
    this.removeCar();
    for (const d of this.dancers) { try { d.dance(0); } catch { /* gone */ } }
    this.ring?.remove();
    this.game.gfx.scene.remove(this.group);
    this.stackGeo?.dispose();
    this.staticGeo?.dispose();
    this.lampGeo?.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).islaInlandDanceCrew;
  }
}
