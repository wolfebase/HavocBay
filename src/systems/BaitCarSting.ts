/**
 * S3857 - Bait Car Sting, idle rebuild: the idle is the trap.
 * A steel bait-car front with an amber BAIT neon stands on the pavement
 * west of street x = -164 at (-176, -204). Starting a sting costs
 * PAY.petty and runs 120 seconds: one real decoy car idles in cycles
 * (9 s idling, 4 s cold engine) with a breathing idle lamp and a
 * lookout ped. A hold-to-work sting lands only while the engine idles;
 * stinging a cold engine costs 10 s. Six idle stings bank PAY.heist
 * and clear 25 heat. At rest only the BAIT sign, the front and one
 * small ring show.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -176, CZ = -204;
const NEAR = 300;
const DURATION = 120;
const NEED = 6;
const IDLE_S = 9, COLD_S = 4;
const COLD_COST = 10;
const COOLDOWN = 20;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}

export class BaitCarSting implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb52e', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private stings = 0;
  private cycleT = 0;
  private cooldown = 0;
  private geos: THREE.BufferGeometry[] = [];
  private decoy: Vehicle | null = null;
  private lookout: CharacterModel | null = null;
  private idleMat = mats.unique({ color: 0x2a1c08, emissive: 0xffb52e, emissiveIntensity: 1.4, roughness: 0.4 });
  private stingMat = mats.unique({ color: 0x330c06, emissive: 0xff3b1a, emissiveIntensity: 0.3, roughness: 0.4 });
  private idleLamp: THREE.Mesh;
  private stingLamp!: THREE.Mesh;

  constructor(private game: Game) {
    (game as any).baitCarSting = this;
    this.group.name = 'bait-car-sting';
    this.buildFront();
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.6, color: 0xffb52e, owner: this.group });
    const lampGeo = new THREE.SphereGeometry(0.18, 10, 8);
    this.geos.push(lampGeo);
    this.idleLamp = new THREE.Mesh(lampGeo, this.idleMat);
    this.idleLamp.castShadow = false; this.idleLamp.visible = false;
    this.group.add(this.idleLamp);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9ad;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endSting(false, 'You went down mid-sting'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'bait-car', name: 'BAIT CAR', glyph: 'B', bg: '#8a5a1a',
        rows: () => [
          { t: 'Bait Car Sting', s: this.active ? `${this.stings}/${NEED} stings - ${Math.ceil(Math.max(0, this.timeLeft))}s - ${this.idling() ? 'ENGINE IDLING' : 'COLD ENGINE'}` : `Start a sting - ${PAY.petty} dollars, ${NEED} idle stings pay ${PAY.heist} dollars`, c: '#ffb52e' },
          { t: 'Start the sting', s: this.active ? 'Sting live' : `Cost ${PAY.petty} dollars`, act: () => this.startSting() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    // Steel bait-car front, nose to the east (+x), on a dark foot.
    part(parts, new THREE.BoxGeometry(3.9, 0.35, 3.0), 0x22262c, CX, 0.18, CZ);
    part(parts, new THREE.BoxGeometry(3.2, 0.7, 2.3), 0x8a939c, CX, 0.85, CZ);
    part(parts, new THREE.BoxGeometry(0.5, 0.5, 2.6), 0x5a626b, CX + 1.55, 0.55, CZ);
    part(parts, new THREE.BoxGeometry(0.15, 0.42, 1.4), 0x14171b, CX + 1.66, 0.62, CZ);
    part(parts, new THREE.BoxGeometry(3.3, 0.12, 2.35), 0xffb52e, CX, 1.24, CZ);
    part(parts, new THREE.BoxGeometry(1.8, 0.85, 2.0), 0x9aa3ad, CX - 0.3, 1.58, CZ);
    part(parts, new THREE.BoxGeometry(0.14, 0.82, 1.9), 0x16323c, CX + 0.62, 1.58, CZ, 0, 0, -0.28);
    part(parts, new THREE.BoxGeometry(1.7, 0.12, 2.1), 0x7d8790, CX - 0.3, 2.04, CZ);
    part(parts, new THREE.BoxGeometry(0.12, 0.26, 0.45), 0xffc23a, CX + 1.66, 0.98, CZ - 0.8);
    part(parts, new THREE.BoxGeometry(0.12, 0.26, 0.45), 0xffc23a, CX + 1.66, 0.98, CZ + 0.8);
    for (const sx of [-1.1, 1.1]) for (const sz of [-1.15, 1.15])
      part(parts, new THREE.CylinderGeometry(0.36, 0.36, 0.3, 10), 0x15181c, CX + sx, 0.36, CZ + sz, Math.PI / 2);
    part(parts, new THREE.CylinderGeometry(0.09, 0.09, 3.4, 6), 0x3a3f46, CX - 1.9, 1.7, CZ - 1.6);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.55 }));
      mesh.name = 'bait-car-front'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Sting lamp on a pole behind the front; pulses only while a sting runs.
    const poleGeo = new THREE.BoxGeometry(0.5, 0.5, 0.15);
    this.geos.push(poleGeo);
    this.stingLamp = new THREE.Mesh(poleGeo, this.stingMat);
    this.stingLamp.position.set(CX - 1.9, 3.4, CZ - 1.6); this.stingLamp.castShadow = false;
    this.group.add(this.stingLamp);
    // Six PropKit props, all on the pavement west of the street.
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ, rotY: Math.PI / 2, text: 'BAIT', color: 0xffb52e });
    props.add(this.group, 'floodlight', { x: CX - 3.2, z: CZ - 3.2, rotY: Math.PI / 4, color: 0xffb52e });
    props.add(this.group, 'lamp', { x: CX + 1.2, z: CZ - 5, color: 0xffd9a0 });
    props.add(this.group, 'stall', { x: CX - 4.2, z: CZ + 5.0, rotY: Math.PI / 2, text: 'BAIT CAR', color: 0xffb52e });
    props.add(this.group, 'sign', { x: CX + 2, z: CZ - 3.4, rotY: Math.PI / 2, text: 'IDLE = STING', color: 0xffb52e });
    props.add(this.group, 'cones', { x: CX - 2, z: CZ - 4.6, rotY: Math.PI / 2, color: 0xff6a2a });
  }

  private idling(): boolean { return this.active && this.cycleT < IDLE_S; }

  private startSting() {
    if (this.disposed || this.active || this.cooldown > 0 || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 8) { this.game.hud.toast('BAIT CAR STING', 'Go to the BAIT sign first'); return; }
    if (!charge(this.game, PAY.petty, 'bait car sting')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start`); return; }
    try {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : Object.keys(VEHICLE_SPECS)[0];
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 0.5, 0.9, CZ + 3.4), Math.PI / 2, 0xd8a02a);
      v.driver = null; v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true;
      this.decoy = v;
    } catch { this.decoy = null; }
    if (!this.decoy) { this.game.bus.emit('cash', { amount: PAY.petty, reason: 'bait car sting refund' }); this.game.hud.toast('NO DECOY CAR', 'Try again in a moment'); return; }
    try {
      const m = new CharacterModel(MODELS.woman ?? MODELS.man);
      m.applyLook(randomLook('worker', true, () => 0.31));
      m.object.position.set(CX - 2.6, 0, CZ + 4.4); m.object.rotation.y = Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.lookout = m;
      this.group.add(m.object);
    } catch { this.lookout = null; }
    this.active = true; this.timeLeft = DURATION; this.stings = 0; this.cycleT = 0;
    this.idleLamp.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'bait-car-sting', text: `${NEED} idle stings - only bite while the engine idles` });
    this.game.hud.toast('BAIT CAR STING LIVE', `Engine idling - ${NEED} stings pay ${PAY.heist} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private sting() {
    if (!this.active || !this.decoy || this.decoy.destroyed) return;
    if (!this.idling()) {
      this.timeLeft = Math.max(0, this.timeLeft - COLD_COST);
      this.stingMat.emissiveIntensity = 2.5;
      this.game.hud.toast('COLD ENGINE', `No bite - -${COLD_COST} s. Wait for the idle glow`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 }); } catch { /* optional */ }
      if (this.timeLeft <= 0) this.endSting(false, 'Out of time on a cold engine');
      return;
    }
    this.stings++;
    this.cycleT = 0;
    if (this.stings >= NEED) { this.finishSting(); return; }
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'bait car idle sting' });
    this.game.hud.toast(`IDLE STING ${this.stings}/${NEED}!`, `+${PAY.petty} dollars - the engine restarts, idle again`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
  }

  private finishSting() {
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'bait car sting complete' });
    this.game.wanted.heat = Math.max(0, this.game.wanted.heat - 25);
    this.game.wanted.addHeat(0);
    this.game.bus.emit('mission', { kind: 'pass', id: 'bait-car-sting', text: `${NEED} idle stings - +${PAY.heist} dollars, 25 heat cleared` });
    this.game.hud.toast('STING BANKED!', `+${PAY.heist} dollars - 25 heat cleared`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.7 }); } catch { /* optional */ }
    this.endSting(true);
  }

  private endSting(ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    if (this.decoy && !this.decoy.destroyed && this.game.player.vehicle !== this.decoy) {
      try { this.game.removeVehicle(this.decoy); } catch { /* already gone */ }
    }
    this.decoy = null;
    if (this.lookout) { this.group.remove(this.lookout.object); this.lookout = null; }
    this.idleLamp.visible = false;
    this.stingMat.emissiveIntensity = 0.3;
    this.setHud('');
    if (!ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'bait-car-sting', text: why }); this.game.hud.toast('STING OVER', why); }
    this.cooldown = COOLDOWN;
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      idling: this.idling(), stings: this.stings, need: NEED,
      timeLeft: this.active ? Math.max(0, Math.round(this.timeLeft * 10) / 10) : 0,
      decoy: !!this.decoy, lookout: !!this.lookout, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear;
    this.stingMat.emissiveIntensity = this.active ? 0.8 + Math.sin(this.game.time * 7) * 0.6 : 0.3;
    if (!camNear) { if (this.active) this.stepSting(dt); this.setHud(''); return; }
    const p = this.game.player.position;
    if (!this.active) {
      this.ring.set(CX, 0.06, CZ, 2.6 + Math.sin(this.game.time * 3) * 0.2);
      this.ring.setColor(0xffb52e); this.ring.setVisible(true);
      this.blip.x = CX; this.blip.z = CZ; this.game.frameBlips.push(this.blip);
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        if (this.cooldown <= 0) {
          (this.game as any).interact?.offer({
            id: 'bait-car-sting-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
            label: `Start the bait car sting - ${PAY.petty} dollars, ${NEED} idle stings pay ${PAY.heist} dollars`,
            act: () => this.startSting(),
          });
          this.setHud('');
        } else this.setHud(`BAIT CAR STING - restocking (${Math.ceil(Math.max(0, this.cooldown))}s)`);
      } else this.setHud('');
      return;
    }
    this.stepSting(dt);
    this.ring.set(CX - 0.5, 0.06, CZ + 3.4, 2.6);
    this.ring.setColor(this.idling() ? 0xffb52e : 0xff3b1a); this.ring.setVisible(true);
    this.blip.x = CX - 0.5; this.blip.z = CZ + 3.4; this.game.frameBlips.push(this.blip);
    const d = this.decoy;
    if (d && !d.destroyed) {
      d.input.throttle = 0; d.input.steer = 0; d.input.handbrake = true;
      this.idleLamp.position.set(d.position.x, d.position.y + 1.9, d.position.z);
      this.idleMat.emissiveIntensity = this.idling() ? 1.2 + Math.sin(this.game.time * 6) * 0.5 : 0.15;
      if (this.lookout) {
        this.lookout.object.position.set(d.position.x - 1.6, 0, d.position.z + 1.2);
        this.lookout.object.rotation.y = Math.atan2(d.position.x - this.lookout.object.position.x, d.position.z - this.lookout.object.position.z);
        if (Math.hypot(cam.x - d.position.x, cam.z - d.position.z) < 120) this.lookout.update(dt);
      }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - d.position.x) ** 2 + (p.z - d.position.z) ** 2 < 30.25) {
        (this.game as any).interact?.offer({
          id: 'bait-car-sting-sting', x: d.position.x, y: 1.2, z: d.position.z, r: 5.5, priority: 6, hold: 1,
          label: this.idling()
            ? `STING ${this.stings + 1}/${NEED} - engine idling! hold to sting`
            : `STING ${this.stings + 1}/${NEED} - cold engine -${COLD_COST}s, hold anyway?`,
          act: () => this.sting(),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.idling()
      ? `BAIT STING ${this.stings}/${NEED} - ${mins}:${String(secs).padStart(2, '0')} - ENGINE IDLING - hold the prompt to sting!`
      : `BAIT STING ${this.stings}/${NEED} - ${mins}:${String(secs).padStart(2, '0')} - cold engine - wait for the idle glow`);
  }

  private stepSting(dt: number) {
    if (!this.active) return;
    this.timeLeft -= dt;
    this.cycleT += dt;
    if (this.cycleT >= IDLE_S + COLD_S) this.cycleT = 0;
    if (this.timeLeft <= 0) this.endSting(false, `Out of time - ${this.stings}/${NEED} stings`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.decoy && !this.decoy.destroyed && this.game.player.vehicle !== this.decoy) {
      try { this.game.removeVehicle(this.decoy); } catch { /* already gone */ }
    }
    this.decoy = null;
    if (this.lookout) { this.group.remove(this.lookout.object); this.lookout = null; }
    try { this.ring.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.idleMat.dispose(); this.stingMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).baitCarSting;
  }
}
