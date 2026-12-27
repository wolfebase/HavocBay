/**
 * S4103 - Palm West Lantern Procession: the wave IS the join.
 * Eight lantern poles run the x = 315 pavement west of street x = 328,
 * in a 16 m span (z -428 to -412) around the LANTERNS front at (315, -420).
 * A procession wave travels pole to pole; a lantern only lights while the
 * wave is on it. Start for PAY.petty (150 s). Tap a lit lantern to join it
 * (+PAY.petty, distinct lanterns count); a dark lantern costs 10 s. Six
 * distinct wave-joins pay PAY.job and clear 25 heat. At rest: only the
 * LANTERNS neon and one ring.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 315, CZ = -420;
const NEAR = 300;
const POLES = 8, Z0 = -428, Z1 = -412, STEP = (Z1 - Z0) / (POLES - 1);
const WAVE_SPEED = 0.5; // poles per second, ping-pong
const LIT_SPAN = 0.55; // wave distance (in poles) that counts as "on" a lantern
const JOIN_R = 3.5, JOIN_CD = 1.5, DURATION = 150, NEED_JOINS = 6;
const CORAL = 0xff6b57, TURQ = 0x2fd8ff, BRIGHT = 0xffe08a, DIM = 0xff8a3c, DARK = 0x3a2a20, SAND = 0xc9a86a;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const r = ((hex >> 16) & 255) / 255, gg = ((hex >> 8) & 255) / 255, b = (hex & 255) / 255;
  for (let i = 0; i < n; i++) { arr[i * 3] = r; arr[i * 3 + 1] = gg; arr[i * 3 + 2] = b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class PalmWestLanternProcession implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle;
  private waveRing: InstHandle;
  private orbs: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ffe08a', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private mergedGeo: THREE.BufferGeometry | null = null;
  private lampMat = mats.unique({ color: 0x553311, emissive: BRIGHT, emissiveIntensity: 1.4 });
  private lampGeo = new THREE.SphereGeometry(0.34, 12, 10);
  private lamp = new THREE.Mesh(this.lampGeo, this.lampMat);

  private car: Vehicle | null = null;
  private live = false;
  private left = 0;
  private wave = 0; // fractional pole position, 0..POLES-1
  private waveDir = 1;
  private litIdx = -1;
  private joins = 0;
  private joined: boolean[] = new Array(POLES).fill(false);
  private joinCd = 0;
  private banked = false;

  constructor(private game: Game) {
    (game as any).palmWestLanternProcession = this;
    this.group.name = 'palm-west-lantern-procession';
    this.liveGroup.name = 'palm-west-lantern-procession-live';
    this.liveGroup.visible = false;
    game.gfx.scene.add(this.group, this.liveGroup);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: CORAL, owner: this.group });
    this.waveRing = inst.add('ring', { x: CX, y: 0.06, z: Z0, scale: 1.6, color: TURQ, owner: this.liveGroup, visible: false });
    this.orbs = inst.batch('orb', POLES, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(0.28, 0.28, 0.28) });
    this.orbs.visible = false;
    for (let i = 0; i < POLES; i++) { _m.makeTranslation(CX, 2.75, Z0 + i * STEP); this.orbs.setMatrixAt(i, _m); this.orbs.setColorAt(i, _c.setHex(DIM)); }
    this.lamp.castShadow = false;
    this.lamp.visible = false;
    this.liveGroup.add(this.lamp);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ, rotY: -Math.PI / 2, text: 'LANTERNS', color: TURQ });
    props.add(this.liveGroup, 'lamp', { x: 316, z: -424, color: TURQ });
    props.add(this.liveGroup, 'floodlight', { x: 317.5, z: -423, rotY: -Math.PI / 2, color: CORAL });
    props.add(this.liveGroup, 'stall', { x: 312.5, z: -427, rotY: Math.PI / 2, text: 'LANTERNS', color: CORAL });
    props.add(this.liveGroup, 'desk', { x: 312.5, z: -423, rotY: Math.PI / 2, text: 'JOIN' });
    props.add(this.liveGroup, 'cones', { x: 313, z: -420, rotY: Math.PI / 2, color: CORAL });
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number) => { parts.push(tint(g.toNonIndexed(), hex)); };
    for (let i = 0; i < POLES; i++) {
      const z = Z0 + i * STEP;
      push(new THREE.BoxGeometry(0.55, 0.22, 0.55).translate(CX, 0.11, z), SAND);
      push(new THREE.CylinderGeometry(0.09, 0.11, 3.1, 8).translate(CX, 1.55, z), CORAL);
      push(new THREE.BoxGeometry(1.15, 0.12, 0.12).translate(CX, 3.18, z), TURQ);
      push(new THREE.BoxGeometry(0.44, 0.5, 0.44).translate(CX, 2.75, z), DARK);
      push(new THREE.ConeGeometry(0.36, 0.3, 8).translate(CX, 3.12, z), CORAL);
    }
    push(new THREE.BoxGeometry(0.16, 0.16, Z1 - Z0 + 1.2).translate(CX, 3.55, (Z0 + Z1) / 2), TURQ);
    push(new THREE.BoxGeometry(2.7, 1.15, 0.18).translate(CX, 3.7, Z0), CORAL);
    push(new THREE.BoxGeometry(2.9, 0.16, 0.24).translate(CX, 3.05, Z0), TURQ);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.mergedGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.liveGroup.add(mesh); // poles show only while a run is live
  }

  start() { if (!this.disposed && !this.live) this.begin(); }
  stop() { this.end(); }
  busy(): boolean { return this.live; }

  private poleZ(i: number) { return Z0 + i * STEP; }
  private isLit(i: number) { return Math.abs(this.wave - i) < LIT_SPAN; }

  private begin() {
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports' in VEHICLE_SPECS ? 'sports' : 'van';
    try {
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(321.5, 0.9, -424), Math.PI / 2, CORAL);
      this.car.input.handbrake = true;
      this.car.input.throttle = 0;
    } catch { this.car = null; }
    this.live = true;
    this.left = DURATION;
    this.wave = 0; this.waveDir = 1; this.litIdx = -1;
    this.joins = 0; this.joined.fill(false);
    this.joinCd = 0; this.banked = false;
    this.liveGroup.visible = true;
    this.orbs.visible = true;
    this.waveRing.setVisible(true);
    this.lamp.visible = true;
    this.game.hud.toast('LANTERN PROCESSION!', 'Join a lantern only while the wave is on it');
  }

  private end() {
    if (!this.live && !this.car) return;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.car.input.throttle = 0; this.car.input.handbrake = true; this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
    this.liveGroup.visible = false;
    this.orbs.visible = false;
    this.waveRing.setVisible(false);
    this.lamp.visible = false;
    if (this.live) { this.live = false; this.setHud(''); }
  }

  private tryStart() {
    if (!charge(this.game, PAY.petty, 'lantern procession start')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.begin();
  }

  private joinPole(i: number) {
    if (!this.live || this.joinCd > 0) return;
    this.joinCd = JOIN_CD;
    const z = this.poleZ(i);
    if (!this.isLit(i)) {
      this.left = Math.max(0, this.left - 10);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, z) });
      this.game.hud.toast('DARK LANTERN', 'The wave is not on it - 10 s off the procession');
      if (this.left <= 0) this.end();
      return;
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, z) });
    if (this.joined[i]) {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'palm west wave join repeat' });
      this.game.hud.toast('ALREADY JOINED', `+${PAY.petty} dollars - that lantern already counts`);
      return;
    }
    this.joined[i] = true;
    this.joins++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'palm west wave join' });
    if (this.joins >= NEED_JOINS) {
      this.banked = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'palm west procession banked' });
      this.game.wanted.addHeat(-25);
      this.game.hud.toast('PROCESSION BANKED!', `+${PAY.job} dollars and 25 heat cleared`);
      this.end();
      return;
    }
    this.game.hud.toast('WAVE JOIN!', `+${PAY.petty} dollars - ${this.joins}/${NEED_JOINS} lanterns`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 <= NEAR * NEAR;
    this.group.visible = near;
    this.liveGroup.visible = near && this.live;
    if (!near) return;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!this.live) {
      this.setHud('');
      if (onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'palm-west-lantern-start', x: CX, y: 1, z: CZ, r: 5, priority: 3,
          label: `Start the lantern procession - ${PAY.petty} dollars`,
          act: () => this.tryStart(),
        });
      }
      return;
    }
    this.left -= d;
    this.joinCd = Math.max(0, this.joinCd - d);
    if (this.left <= 0) { this.end(); return; }
    this.game.frameBlips.push(this.blip);
    this.wave += this.waveDir * WAVE_SPEED * d;
    if (this.wave >= POLES - 1) { this.wave = POLES - 1; this.waveDir = -1; }
    else if (this.wave <= 0) { this.wave = 0; this.waveDir = 1; }
    const lit = Math.round(this.wave);
    if (lit !== this.litIdx) {
      this.litIdx = lit;
      for (let i = 0; i < POLES; i++) this.orbs.setColorAt(i, _c.setHex(i === lit ? BRIGHT : DIM));
    }
    this.lamp.position.set(CX, 2.75, this.poleZ(lit));
    this.lampMat.emissiveIntensity = 1.5 + Math.sin(this.game.time * 6) * 0.7;
    this.waveRing.set(CX, 0.06, Z0 + this.wave * STEP, 1.6);
    if (onFoot && this.joinCd <= 0) {
      let best = -1, bestD = JOIN_R * JOIN_R;
      for (let i = 0; i < POLES; i++) {
        const dz = p.z - this.poleZ(i), dx = p.x - CX;
        const dd = dx * dx + dz * dz;
        if (dd < bestD) { bestD = dd; best = i; }
      }
      if (best >= 0) {
        const idx = best;
        (this.game as any).interact?.offer({
          id: `palm-west-lantern-${idx}`, x: CX, y: 1, z: this.poleZ(idx), r: JOIN_R, priority: 6,
          label: this.isLit(idx)
            ? `Join the wave here - +${PAY.petty} dollars (${this.joins}/${NEED_JOINS})`
            : 'Join this lantern - dark, costs 10 s',
          act: () => this.joinPole(idx),
        });
      }
    }
    this.setHud(`LANTERNS ${this.joins}/${NEED_JOINS} - ${Math.ceil(this.left)} s left`);
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible,
      joins: this.joins, banked: this.banked, left: Math.max(0, Math.round(this.left)),
      wave: Math.round(this.wave * 100) / 100, lit: this.litIdx,
      car: !!this.car,
    };
  }

  dispose() {
    this.disposed = true;
    this.end();
    this.mergedGeo?.dispose();
    this.lampGeo.dispose();
    this.lampMat.dispose();
    this.ring.remove();
    this.waveRing.remove();
    this.orbs.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group, this.liveGroup);
    delete (this.game as any).palmWestLanternProcession;
  }
}
