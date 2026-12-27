/**
 * S2730 Harbour Beacon Heist - the lighthouse that lies.
 * A rust-teal beacon house with a real rotating lamp head on the quay.
 * The beam sweeps the forecourt and the lamp is a liar: it shines on the
 * lens you want, so the safe window is only the dark gap BEHIND the beam.
 * Start on foot (or from the phone), then grab 4 lenses in order. The grab
 * offer only appears in the dark; standing in the beam while a run is live
 * builds exposure and costs heat and time. Each lens pays PAY.petty
 * (+25% while wanted); finishing pays PAY.score. Beam check runs at
 * 10 Hz, and only while a run is live. No new lights.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = -369, CZ = 205;
const NEAR = 400;
const DURATION = 90;
const HOLD_S = 1.2;
const WORK_R = 5;
const START_R = 7;
const COOLDOWN = 30;
const BEAM_HALF = 0.42; // radians each side of the beam axis
const BEAM_LEN = 38;
const LENSES: readonly (readonly [number, number])[] = [
  [-369, 211], [-360, 200], [-378, 210], [-363, 216],
];
const TEAL = 0x1f7a6d, RUST = 0xa8502e, DARK = 0x2b3436;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, arr = new Float32Array(n * 3), c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry);
  list.push(tint(g.toNonIndexed().translate(x, y, z), hex));
}

export class HarbourBeaconHeist implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private head = new THREE.Group();
  private ring: InstHandle;
  private pools: InstHandle[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffe24a', size: 10 };
  private lensMeshes: THREE.Mesh[] = [];
  private lensMats: THREE.MeshStandardMaterial[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private workers: CharacterModel[] = [];
  private truck: Vehicle | null = null;
  private beamAngle = 0.6;
  private lit = false;
  private exposure = 0;
  private sweepAcc = 0;
  private pulseT = 0;
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).harbourBeaconHeist = this;
    this.group.name = 'harbour-beacon-heist';
    this.buildLighthouse();
    this.buildLenses();
    this.buildHead();
    game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffe24a, owner: this.group, visible: false });
    for (let i = 0; i < 2; i++) this.pools.push(inst.add('disc', { x: CX, y: 0.07, z: CZ, scale: 3, color: 0xffe9a0, owner: this.group }));
    this.spawnWorkers();
    this.spawnTruck();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'beacon-heist', name: 'BEACON', glyph: 'B', bg: '#1f7a6d',
        rows: () => [
          { t: 'Lying Lighthouse', s: this.state === 'active' ? `Lens ${this.idx + 1}/4 - grab in the dark, ${Math.ceil(this.timeLeft)}s` : `4 lenses - finish pays ${PAY.score} dollars`, c: '#ffe24a' },
          { t: 'Start beacon heist', s: this.state === 'active' ? 'Heist live' : this.cooldown > 0 ? `Cooling down ${Math.ceil(this.cooldown)}s` : 'Watch the beam, grab behind it', act: () => this.startHeist() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active', visible: this.group.visible, state: this.state,
      stolen: this.idx, timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      beamAngle: Math.round(this.beamAngle * 100) / 100, lit: this.lit,
      workers: this.workers.length, truck: !!this.truck,
    };
  }

  private buildLighthouse() {
    const parts: THREE.BufferGeometry[] = [];
    // forecourt slab and quay edge (south side, open ground)
    part(parts, new THREE.BoxGeometry(26, 0.16, 26), 0x8d9296, CX, 0.08, CZ);
    part(parts, new THREE.BoxGeometry(26, 0.9, 0.6), DARK, CX, 0.45, CZ + 13.2);
    part(parts, new THREE.BoxGeometry(26, 0.35, 0.8), RUST, CX, 0.95, CZ + 13.2);
    // rust-teal tower: plinth, tapered shaft, rust bands, gallery, roof
    part(parts, new THREE.BoxGeometry(4.4, 0.6, 4.4), 0x6d7378, CX, 0.3, CZ);
    part(parts, new THREE.CylinderGeometry(1.35, 2.1, 7, 14), TEAL, CX, 4.1, CZ);
    part(parts, new THREE.CylinderGeometry(1.72, 1.95, 0.5, 14), RUST, CX, 1.6, CZ);
    part(parts, new THREE.CylinderGeometry(1.52, 1.62, 0.45, 14), RUST, CX, 6.4, CZ);
    part(parts, new THREE.CylinderGeometry(2.3, 2.3, 0.35, 14), DARK, CX, 7.85, CZ); // gallery
    for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4; part(parts, new THREE.BoxGeometry(0.22, 0.5, 0.22), DARK, CX + Math.sin(a) * 2.25, 7.6, CZ + Math.cos(a) * 2.25); }
    part(parts, new THREE.CylinderGeometry(1.5, 1.9, 0.4, 12), RUST, CX, 9.35, CZ); // static cap above head
    part(parts, new THREE.ConeGeometry(2.1, 1.4, 12), RUST, CX, 10.25, CZ);
    // beacon house (annex): teal walls, rust roof, door, lit window
    part(parts, new THREE.BoxGeometry(5, 3.2, 4), TEAL, CX + 5.2, 1.6, CZ + 1);
    part(parts, new THREE.BoxGeometry(5.6, 0.35, 4.6), RUST, CX + 5.2, 3.4, CZ + 1);
    part(parts, new THREE.ConeGeometry(3.6, 1.2, 4), RUST, CX + 5.2, 4.2, CZ + 1, Math.PI / 4);
    part(parts, new THREE.BoxGeometry(1, 2.1, 0.15), DARK, CX + 7.72, 1.05, CZ + 1);
    part(parts, new THREE.BoxGeometry(1.2, 1, 0.12), 0xffe9a0, CX + 7.72, 1.9, CZ + 2.6);
    // lens pedestals
    for (const [x, z] of LENSES) part(parts, new THREE.BoxGeometry(0.55, 1.25, 0.55), DARK, x, 0.62, z);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.25 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // sodium floodlight + lamp, neon BEACON facing east (show spot side)
    props.add(this.group, 'floodlight', { x: CX - 8, z: CZ - 9, rotY: 0.7, color: 0xf0b01c });
    props.add(this.group, 'lamp', { x: CX - 9, z: CZ + 6 });
    props.add(this.group, 'lamp', { x: CX + 9, z: CZ - 7 });
    props.add(this.group, 'neon', { x: CX + 7.8, y: 3.1, z: CZ + 1, rotY: Math.PI / 2, text: 'BEACON', color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX - 9.5, z: CZ - 3, rotY: 0.3 });
    props.add(this.group, 'crates', { x: CX + 3, z: CZ + 9.5, rotY: -0.2 });
    props.add(this.group, 'barrels', { x: CX - 11, z: CZ + 8.5, rotY: 0.4, color: 0x1f7a6d });
    props.add(this.group, 'cones', { x: CX - 4, z: CZ + 12.2, rotY: Math.PI / 2, color: 0xf0621c });
    props.add(this.group, 'bench', { x: CX - 6, z: CZ + 11.5, rotY: 0.2 });
  }

  private buildHead() {
    this.head.position.set(CX, 8.35, CZ);
    const drumGeo = new THREE.CylinderGeometry(1.05, 1.05, 1.5, 14);
    this.geos.push(drumGeo);
    this.head.add(new THREE.Mesh(drumGeo, mats.std({ color: 0x2e3136, roughness: 0.45, metalness: 0.7 })));
    const lensMat = mats.unique({ color: 0xfff3c0, emissive: 0xffd23f, emissiveIntensity: 2 });
    this.myMats.push(lensMat);
    const lensGeo = new THREE.SphereGeometry(0.55, 12, 9);
    this.geos.push(lensGeo);
    const lens = new THREE.Mesh(lensGeo, lensMat);
    lens.position.y = 0.15;
    this.head.add(lens);
    const beamMat = mats.uniqueBasic({ color: 0xffe9a0, transparent: true, opacity: 0.32, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending });
    this.myMats.push(beamMat);
    const beamGeo = new THREE.ConeGeometry(2.4, BEAM_LEN, 12, 1, true).rotateX(Math.PI / 2).translate(0, 0, BEAM_LEN / 2);
    this.geos.push(beamGeo);
    for (let i = 0; i < 2; i++) {
      const beam = new THREE.Mesh(beamGeo, beamMat);
      beam.rotation.x = 0.12; // tips down to the quay
      beam.rotation.y = i * Math.PI;
      beam.position.y = 0.15;
      this.head.add(beam);
    }
    this.group.add(this.head);
  }

  private buildLenses() {
    for (const [x, z] of LENSES) {
      const geo = new THREE.SphereGeometry(0.45, 12, 9);
      this.geos.push(geo);
      const m = mats.unique({ color: 0xffe24a, emissive: 0xffc400, emissiveIntensity: 1.6, roughness: 0.25 });
      this.lensMats.push(m);
      const mesh = new THREE.Mesh(geo, m);
      mesh.position.set(x, 1.55, z);
      mesh.visible = false;
      this.group.add(mesh);
      this.lensMeshes.push(mesh);
    }
  }

  private spawnWorkers() {
    const spots: [number, number, number, 'worker'][] = [
      [CX - 6, CZ + 8, 0.6, 'worker'], [CX + 7, CZ - 6, -2.4, 'worker'],
    ];
    for (let i = 0; i < spots.length; i++) {
      try {
        const m = new CharacterModel(i ? MODELS.woman : MODELS.man);
        m.applyLook(randomLook(spots[i][3], i === 1, () => 0.31 + i * 0.17));
        m.object.position.set(spots[i][0], 0, spots[i][1]);
        m.object.rotation.y = spots[i][2];
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.group.add(m.object);
        this.workers.push(m);
      } catch { /* workers are decoration */ }
    }
  }

  private spawnTruck() {
    try {
      const v = this.game.spawnVehicle('truck', new THREE.Vector3(CX + 13, 0.9, CZ + 11), -0.4, 0xa8502e);
      v.input.handbrake = true;
      this.truck = v;
    } catch { this.truck = null; }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private startHeist() {
    if (this.state === 'active' || this.cooldown > 0 || this.disposed) return;
    this.state = 'active';
    this.idx = 0;
    this.timeLeft = DURATION;
    this.exposure = 0;
    this.sweepAcc = 0;
    this.lit = false;
    this.lensMeshes.forEach((m) => { m.visible = true; });
    this.lensMats.forEach((m) => { m.emissiveIntensity = 1.6; });
    this.markTarget();
    this.game.bus.emit('crime', { kind: 'harbour-beacon-heist', heat: 60, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(40);
    this.game.bus.emit('mission', { kind: 'start', id: 'harbour-beacon-heist', text: 'Grab 4 lenses in the dark gap behind the beam' });
    this.game.hud.toast('THE BEACON LIES', 'The beam shows you the lens - grab it behind the beam');
  }

  private markTarget() {
    const [x, z] = LENSES[this.idx];
    this.ring.set(x, 0.06, z, 3);
    this.ring.setVisible(true);
    this.blip.x = x; this.blip.z = z;
  }

  private angDiff(a: number, b: number) { return Math.atan2(Math.sin(a - b), Math.cos(a - b)); }

  private playerLit() {
    const p = this.game.player.position;
    const dx = p.x - CX, dz = p.z - CZ;
    const d = Math.hypot(dx, dz);
    if (d < 2 || d > BEAM_LEN + 4) return false;
    const bearing = Math.atan2(dx, dz);
    return Math.abs(this.angDiff(bearing, this.beamAngle)) < BEAM_HALF || Math.abs(this.angDiff(bearing, this.beamAngle + Math.PI)) < BEAM_HALF;
  }

  private grabLens() {
    if (this.state !== 'active') return;
    if (this.playerLit()) { // beam caught the hold - the lie works
      this.game.wanted.addHeat(20);
      this.game.hud.toast('CAUGHT IN THE BEAM', 'Ships saw you - wait for the dark');
      return;
    }
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.lensMeshes[this.idx].visible = false;
    this.lensMats[this.idx].emissiveIntensity = 0;
    this.idx++;
    this.game.bus.emit('cash', { amount: pay, reason: 'harbour beacon lens' });
    this.game.bus.emit('crime', { kind: 'harbour-beacon-heist', heat: 15, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(10);
    this.game.hud.toast(`LENS ${this.idx}/4 - IN THE DARK`, `+${pay} dollars`);
    if (this.idx >= LENSES.length) this.finish(true);
    else this.markTarget();
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'harbour beacon heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'harbour-beacon-heist' });
      this.game.hud.toast('SHIPS ARE GUESSING', `All 4 lenses - bonus +${PAY.score} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'harbour-beacon-heist' });
      this.game.hud.toast('HEIST FAILED', why || 'Out of time');
    }
    this.ring.setVisible(false);
    this.lensMeshes.forEach((m) => { m.visible = false; });
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Run over');
      this.setHud('');
      return;
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    if (camFar) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    // beam always sweeps (idle slow, live faster); sweep CHECK only live
    this.beamAngle += dt * (this.state === 'active' ? 0.75 : 0.3);
    this.head.rotation.y = this.beamAngle;
    for (let i = 0; i < 2; i++) {
      const a = this.beamAngle + i * Math.PI;
      this.pools[i].set(CX + Math.sin(a) * BEAM_LEN, 0.07, CZ + Math.cos(a) * BEAM_LEN, 3.2);
    }
    if (camFar === false && Math.hypot(cam.x - CX, cam.z - CZ) < 120) {
      for (const w of this.workers) { try { w.update(dt); } catch { /* clip */ } }
    }
    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the beam never blinked'); return; }
      // 10 Hz sweep check: only while a run is live
      this.sweepAcc += dt;
      if (this.sweepAcc >= 0.1) {
        this.sweepAcc = 0;
        this.lit = this.playerLit();
        if (this.lit) {
          this.exposure += 0.1;
          if (this.exposure >= 1) {
            this.exposure = 0;
            this.timeLeft = Math.max(0, this.timeLeft - 5);
            this.game.wanted.addHeat(30);
            this.game.hud.toast('LIT UP BY THE BEAM', '-5 seconds, the ships noticed');
          }
        } else this.exposure = Math.max(0, this.exposure - 0.2);
      }
      const [lx, lz] = LENSES[this.idx];
      const near = Math.hypot(p.x - lx, p.z - lz) < WORK_R;
      const secs = Math.ceil(this.timeLeft);
      this.setHud(`BEACON ${this.idx + 1}/4 - ${secs}s - ${this.lit ? 'IN THE BEAM - get dark!' : near ? 'DARK - grab now!' : 'wait for the dark gap behind the beam'} - finish pays ${PAY.score} dollars`);
      this.blip.x = lx; this.blip.z = lz;
      this.game.frameBlips.push(this.blip);
      this.pulseT += dt;
      const pulse = 1.3 + Math.sin(this.pulseT * 4) * 0.5;
      for (let i = this.idx; i < this.lensMats.length; i++) this.lensMats[i].emissiveIntensity = pulse;
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && near && !this.lit) {
        const wanted = this.game.wanted.level > 0;
        inter.offer({
          id: 'harbour-beacon-grab', x: lx, y: 1, z: lz, r: WORK_R, priority: 8, hold: HOLD_S,
          label: `Grab lens ${this.idx + 1}/4 in the dark - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`,
          act: () => this.grabLens(),
        });
      }
      return;
    }
    this.setHud(Math.hypot(p.x - CX, p.z - CZ) < 14 && this.cooldown <= 0
      ? `BEACON HEIST - 4 lenses in the dark gap, finish pays ${PAY.score} dollars`
      : this.cooldown > 0 && Math.hypot(p.x - CX, p.z - CZ) < 14 ? `BEACON HEIST - cooling down (${Math.ceil(this.cooldown)}s)` : '');
    if (Math.hypot(p.x - CX, p.z - CZ) < 60) this.game.frameBlips.push(this.blip);
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      inter.offer({
        id: 'harbour-beacon-start', x: CX, y: 1, z: CZ, r: START_R, priority: 4,
        label: this.cooldown > 0 ? 'Heist is cooling down' : `Start beacon heist - grab 4 lenses in the dark, finish pays ${PAY.score} dollars`,
        act: () => this.startHeist(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    if (this.truck && !this.truck.destroyed && this.game.player.vehicle !== this.truck) this.game.removeVehicle(this.truck);
    this.truck = null;
    this.workers.length = 0;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    for (const m of this.myMats) m.dispose();
    for (const m of this.lensMats) m.dispose();
    this.ring.remove();
    for (const h of this.pools) h.remove();
    this.hud?.remove();
    delete (this.game as any).harbourBeaconHeist;
  }
}
