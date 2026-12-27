/**
 * S3686 - The East Headland of the Strip: the beacon sweeps the dark avenue.
 * The beacon is the road: a lane marker only lights while the rotating head
 * sweeps it, so you follow the sweep, not the blip. Start a 3-minute sweep
 * for PAY.petty at the keeper on the pavement east of street x = 328, then
 * hold 1 s at a marker while it is lit for PAY.petty. A dark mark costs a
 * 10 s hold and spoils the clean sweep. Six swept marks bank PAY.job and a
 * clean sweep clears 25 heat.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 340, CZ = -340; // beacon tower, pavement east of street x = 328
const STREET_X = 328;
const MARKERS = 8, NEED = 6, RUN_S = 180, FAR = 300;
const SWEEP_PERIOD = 14; // seconds per full turn of the head
const LIT_HALF = 0.38; // half-angle (rad) in which a marker counts as swept

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo.toNonIndexed();
}

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, color: number, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(coloured(g, color));
}

export class NeonBeaconAvenue implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private restRing: InstHandle | null = null;
  private head: THREE.Group | null = null;
  private beamMat: THREE.MeshBasicMaterial | null = null;
  private markers: InstHandle[] = [];
  private markerLit: boolean[] = [];
  private markerDone: number[] = []; // 0 open, 1 swept, 2 dark
  private keeper: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9, job: true };
  private disposed = false;
  private active = false;
  private runT = 0;
  private sweepAcc = 0;
  private sweepAngle = 0;
  private swept = 0;
  private dark = 0;
  private night = 0;

  constructor(private game: Game) {
    (game as any).neonBeaconAvenue = this;
    this.group.name = 'neon-beacon-avenue';
    game.gfx.scene.add(this.group);
    this.liveGroup.name = 'neon-beacon-avenue-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#7ee9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'beaconavenue', name: 'BEACON', glyph: 'B', bg: '#0b3d4d',
      rows: () => [
        { t: 'Neon Beacon Avenue', s: this.active ? `${this.swept}/${NEED} swept - ${Math.ceil(this.runT)}s left` : 'Pavement at 340, -340', c: '#7ee9ff' },
        { t: this.active ? 'Mark a lit lane' : 'Start a night sweep', s: this.active ? 'Hold 1 s while the beacon sweeps it' : `${PAY.petty} dollars entry, ${NEED} swept pays ${PAY.job} dollars`, act: () => { if (!this.active) this.start(); } },
      ],
    });
  }

  private build() {
    // Tower: one merged mesh. Legs, cross braces, platform, cabling and trim.
    const parts: THREE.BufferGeometry[] = [];
    box(parts, 3.4, 0.5, 3.4, CX, 0.25, CZ, 0x565f66);
    for (const [ox, oz] of [[-1.2, -1.2], [1.2, -1.2], [-1.2, 1.2], [1.2, 1.2]] as const)
      box(parts, 0.35, 12, 0.35, CX + ox, 6, CZ + oz, 0x3a454e);
    for (let i = 0; i < 4; i++) {
      const y = 2 + i * 3;
      box(parts, 2.8, 0.25, 0.25, CX, y, CZ - 1.2, 0x2a343c);
      box(parts, 2.8, 0.25, 0.25, CX, y, CZ + 1.2, 0x2a343c);
      box(parts, 0.25, 0.25, 2.8, CX - 1.2, y, CZ, 0x2a343c);
      box(parts, 0.25, 0.25, 2.8, CX + 1.2, y, CZ, 0x2a343c);
    }
    box(parts, 3.6, 0.5, 3.6, CX, 12.25, CZ, 0x222a31);
    box(parts, 0.3, 0.3, 3.4, CX, 10.4, CZ, 0xff2266, 0.6);
    box(parts, 0.3, 0.3, 3.4, CX, 10.4, CZ, 0xff2266, -0.6);
    box(parts, 0.25, 0.25, 3.2, CX, 8.6, CZ, 0x35e0ff, 0.6);
    box(parts, 0.25, 0.25, 3.2, CX, 8.6, CZ, 0x35e0ff, -0.6);
    const towerGeo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (towerGeo) {
      const mesh = new THREE.Mesh(towerGeo, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.liveGroup.add(mesh);
    }
    // Rotating head: one merged mesh on a pivot, plus the sweep beam.
    this.head = new THREE.Group();
    this.head.position.set(CX, 13.1, CZ);
    const hp: THREE.BufferGeometry[] = [];
    box(hp, 2.4, 0.6, 2.4, 0, 0, 0, 0x222a31);
    box(hp, 1.6, 1.0, 1.6, 0, 1.0, 0, 0x8a2be2);
    box(hp, 1.8, 0.35, 1.8, 0, 1.65, 0, 0xff2266);
    box(hp, 1.2, 0.7, 0.3, 0, 1.0, 1.0, 0x9fe8ff);
    box(hp, 0.7, 0.7, 0.7, 0, 1.0, 1.35, 0xffd23f);
    box(hp, 0.25, 0.9, 0.25, -0.9, 1.0, 0, 0x2a343c);
    box(hp, 0.25, 0.9, 0.25, 0.9, 1.0, 0, 0x2a343c);
    const headGeo = mergeGeometries(hp, false);
    hp.forEach((g) => g.dispose());
    if (headGeo) {
      const hm = new THREE.Mesh(headGeo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.3 }));
      hm.castShadow = false;
      this.head.add(hm);
    }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(34, 0.22, 12), this.beamMat = mats.uniqueBasic({ color: 0x35e0ff, transparent: true, opacity: 0.14, depthWrite: false }));
    beam.position.set(-17, 0.9, 0);
    beam.castShadow = false;
    this.head.add(beam);
    this.liveGroup.add(this.head);
    // Eight lane markers down the avenue (flat paint on the road, run only).
    for (let i = 0; i < MARKERS; i++) {
      const z = CZ - 28 + i * 8;
      this.markers.push(inst.add('disc', { x: STREET_X, y: 0.06, z, scale: 1.6, color: 0x2a4a55, owner: this.liveGroup }));
      this.markerLit.push(false);
      this.markerDone.push(0);
    }
    props.add(this.group, 'neon', { x: CX + 0.6, y: 4.4, z: CZ + 2.6, rotY: Math.PI, text: 'BEACON', color: 0x35e0ff });
    this.restRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: 0x35e0ff, owner: this.group });
    props.add(this.liveGroup, 'lamp', { x: CX - 2.4, z: CZ - 3.6 });
    props.add(this.liveGroup, 'floodlight', { x: CX + 3.2, z: CZ + 3.4, rotY: Math.PI });
    this.keeper = new CharacterModel(MODELS.man);
    this.keeper.applyLook(randomLook('worker', false, () => 0.41));
    this.keeper.object.position.set(CX + 1.2, 0, CZ + 1.4);
    this.keeper.object.rotation.y = Math.PI;
    this.keeper.whenReady.then(() => this.keeper?.play('idle', 0)).catch(() => {});
    this.liveGroup.add(this.keeper.object);
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'beacon avenue sweep')) this.game.hud.toast('BEACON', 'Sweep started on credit - the beacon is free');
    this.active = true; this.liveGroup.visible = true; this.runT = RUN_S; this.swept = 0; this.dark = 0; this.sweepAcc = 0;
    for (let i = 0; i < MARKERS; i++) { this.markerDone[i] = 0; this.markerLit[i] = false; this.markers[i].setColor(0x2a4a55); }
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-beacon-avenue', text: 'Follow the sweep' });
    this.game.hud.toast('BEACON SWEEP', `Mark ${NEED} lanes while lit - ${PAY.job} dollars for a clean sweep`);
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.liveGroup.visible = false; this.setHud('');
    for (let i = 0; i < MARKERS; i++) { this.markerDone[i] = 0; this.markerLit[i] = false; this.markers[i].setColor(0x2a4a55); }
    this.game.bus.emit('mission', { kind: 'abandon', id: 'neon-beacon-avenue' });
  }

  private markLane(i: number) {
    if (!this.active || this.markerDone[i] !== 0) return;
    const lit = this.markerLit[i];
    this.markerDone[i] = lit ? 1 : 2;
    if (lit) {
      this.swept++;
      this.markers[i].setColor(0x3cdc5a);
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'beacon avenue swept lane' });
      this.game.hud.toast(`LANE ${this.swept}/${NEED} SWEPT`, `+${PAY.petty} dollars - follow the sweep`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(STREET_X, 1, CZ - 28 + i * 8) });
      if (this.swept >= NEED) this.finish();
    } else {
      this.dark++;
      this.markers[i].setColor(0xff5544);
      this.game.hud.toast('DARK MARK', 'The sweep missed it - clean sweep spoiled');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(STREET_X, 1, CZ - 28 + i * 8) });
    }
  }

  private finish() {
    if (!this.active) return;
    this.active = false; this.liveGroup.visible = false;
    const clean = this.dark === 0;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'beacon avenue clean sweep' });
    if (clean) {
      this.game.wanted.heat = Math.max(0, this.game.wanted.heat - 25);
      this.game.hud.toast('AVENUE BANKED', `+${PAY.job} dollars - 25 heat cleared`);
    } else {
      this.game.hud.toast('AVENUE BANKED', `+${PAY.job} dollars - ${this.dark} dark mark${this.dark > 1 ? 's' : ''} spoiled the clean sweep`);
    }
    this.game.bus.emit('mission', { kind: clean ? 'pass' : 'fail', id: 'neon-beacon-avenue' });
    this.setHud('');
  }

  private checkSweep() {
    // 10 Hz only while a run is live: which markers sit inside the sweep fan.
    for (let i = 0; i < MARKERS; i++) {
      const dz = (CZ - 28 + i * 8) - CZ;
      const bearing = Math.atan2(STREET_X - CX, dz);
      let diff = bearing - this.sweepAngle;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      const lit = Math.abs(diff) < LIT_HALF;
      if (lit !== this.markerLit[i]) {
        this.markerLit[i] = lit;
        if (this.markerDone[i] === 0) this.markers[i].setColor(lit ? 0x35e0ff : 0x2a4a55);
      }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > FAR * FAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!this.active) {
      if (onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'neon-beacon-avenue-start', x: CX, y: 1, z: CZ, r: 6, priority: 5,
          label: `Start a night sweep - ${PAY.petty} dollars, ${NEED} swept pays ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud(onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49 ? 'Follow the sweep - mark lit lanes' : '');
      return;
    }
    this.night = this.game.gfx.night;
    // Head turns every frame; the lit check is throttled to 10 Hz while live.
    this.sweepAngle = (this.game.time / SWEEP_PERIOD) * Math.PI * 2;
    if (this.head) this.head.rotation.y = Math.PI / 2 - this.sweepAngle; // beam runs along local -x
    if (this.beamMat) this.beamMat.opacity = 0.28 + this.night * 0.3;
    if (this.keeper && dx * dx + dz * dz < 120 * 120) this.keeper.update(d);
    this.sweepAcc += d;
    if (this.sweepAcc >= 0.1) { this.sweepAcc = 0; this.checkSweep(); }
    this.runT -= d;
    if (this.runT <= 0) {
      if (this.swept >= NEED) this.finish();
      else { this.game.hud.toast('SWEEP OVER', `${this.swept} of ${NEED} lanes swept`); this.stop(); }
      return;
    }
    this.game.frameBlips.push(this.blip);
    for (let i = 0; i < MARKERS; i++) {
      if (this.markerDone[i] !== 0) continue;
      const z = CZ - 28 + i * 8;
      if (!onFoot || (p.x - STREET_X) ** 2 + (p.z - z) ** 2 > 16) continue;
      const lit = this.markerLit[i];
      (this.game as any).interact?.offer({
        id: `neon-beacon-avenue-lane-${i}`, x: STREET_X, y: 1, z, r: 4, priority: 6,
        hold: lit ? 1 : 10,
        label: lit ? `Mark lane ${i + 1} on the sweep - +${PAY.petty} dollars` : `Mark lane ${i + 1} in the dark - hold 10 s`,
        act: () => this.markLane(i),
      });
    }
    this.setHud(`BEACON ${this.swept}/${NEED} swept - ${Math.ceil(this.runT)}s left`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, swept: this.swept, dark: this.dark, runT: Math.ceil(this.runT), lit: this.markerLit.filter(Boolean).length };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    for (const h of this.markers) h.remove();
    this.markers.length = 0;
    this.restRing?.remove(); this.restRing = null;
    this.beamMat?.dispose(); this.beamMat = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).neonBeaconAvenue;
  }
}
