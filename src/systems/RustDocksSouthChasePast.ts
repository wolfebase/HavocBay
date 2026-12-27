// Rust Docks south chase past: a siren chase tears past the south pavement.
// The gap is the chase - a cop car and a stolen car only draw level on the
// straight, so you step in only while they are level, not on a fixed stop.
// Cars run on street x = -492 only while a chase is live; the scene stands
// on the pavement east of it at -480, 260. Lanes stay free.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -480, CZ = 260;
const NEAR = 300;
const LANE_X = -489.2; // east driving lane of street x = -492 (kerb at -483)
const SOUTH = 150, NORTH = 385; // chase run: respawn pair when the leader passes NORTH
const NEED = 6;
const LEVEL_GAP = 3.0;
const AUTO_S = 300; // every 5 real minutes

export class RustDocksSouthChasePast implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private left = 0;
  private joins = 0;
  private chaseT = 0;
  private checkT = 0;
  private level = false;
  private gap = 99;
  private nextAuto = 25; // first chase soon after boot, then every 5 minutes
  private boostT = 0; // stolen car waved on: it pulls away for a few seconds
  private cop: Vehicle | null = null;
  private stolen: Vehicle | null = null;
  private watch: CharacterModel | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private lampMat = mats.unique({ color: 0x332211, emissive: 0xffc93d, emissiveIntensity: 0.6 });
  private ring!: ReturnType<typeof inst.add>;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9, job: true };

  constructor(private game: Game) {
    (game as any).rustDocksSouthChasePast = this;
    this.group.name = 'rust-docks-south-chase-past';
    game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: CX, y: 0.1, z: CZ, scale: 3, color: 0x35e0ff, owner: this.group });
    this.build();
    this.makeWatch();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private part(list: THREE.BufferGeometry[], geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
    geo = geo.toNonIndexed();
    geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz);
    geo.translate(x, y, z);
    const n = geo.attributes.position.count;
    const cols = new Float32Array(n * 3);
    const c = new THREE.Color(hex);
    for (let i = 0; i < n; i++) { cols[i * 3] = c.r; cols[i * 3 + 1] = c.g; cols[i * 3 + 2] = c.b; }
    geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    list.push(geo);
  }

  private build() {
    // Facing the street (west): neon over the kerb, lamp and floodlight on the pavement.
    props.add(this.group, 'neon', { x: -478.5, y: 4.2, z: CZ - 5.5, rotY: -Math.PI / 2, text: 'CHASE', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: -477, z: CZ + 3, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: -477.5, z: CZ + 9, rotY: -Math.PI / 2, color: 0xffc93d });

    const parts: THREE.BufferGeometry[] = [];
    // Rust container front east of the pavement: long wall the chase reads against.
    this.part(parts, new THREE.BoxGeometry(0.5, 3.6, 26), 0x8a4a2a, -476.5, 1.8, CZ);
    this.part(parts, new THREE.BoxGeometry(0.56, 0.3, 26.2), 0x5a2e1a, -476.5, 3.7, CZ);
    this.part(parts, new THREE.BoxGeometry(0.56, 0.3, 26.2), 0x5a2e1a, -476.5, 0.15, CZ);
    for (let i = 0; i < 7; i++) this.part(parts, new THREE.BoxGeometry(0.12, 3.6, 0.5), 0x6e3a20, -476.2, 1.8, CZ - 12 + i * 4);
    // Teal trim strip + rust foot, so the front is not one flat colour.
    this.part(parts, new THREE.BoxGeometry(0.14, 0.4, 26), 0x2fd8e0, -476.2, 2.9, CZ);
    this.part(parts, new THREE.BoxGeometry(0.14, 0.5, 26), 0xffc93d, -476.2, 0.6, CZ);
    // Kerb-side watch stand: low rust block with a teal top, off the lane.
    this.part(parts, new THREE.BoxGeometry(1.4, 1.0, 2.2), 0x8a4a2a, -478.5, 0.5, CZ + 5.5, 0, 0.15, 0);
    this.part(parts, new THREE.BoxGeometry(1.5, 0.12, 2.3), 0x2fd8e0, -478.5, 1.06, CZ + 5.5, 0, 0.15, 0);
    // Sodium puddle markers along the kerb (flat paint only, nothing solid in the lane).
    for (let i = 0; i < 5; i++) this.part(parts, new THREE.BoxGeometry(0.5, 0.04, 1.4), 0xffc93d, -483.4, 0.03, CZ - 9 + i * 4.5);
    const geo = mergeGeometries(parts, false);
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.25 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    parts.forEach((g) => g.dispose());

    const barGeo = new THREE.BoxGeometry(0.3, 0.35, 12);
    this.myGeos.push(barGeo);
    const bar = new THREE.Mesh(barGeo, this.lampMat);
    bar.position.set(-476.2, 3.3, CZ);
    bar.castShadow = false;
    this.group.add(bar);
  }

  private makeWatch() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.37));
      m.object.position.set(-479.2, 0, CZ - 1.5);
      m.object.rotation.y = -Math.PI / 2; // face the street
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.watch = m;
    } catch { this.watch = null; }
  }

  private spawnPair() {
    const copKind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
    const stolenKind = 'muscle' in VEHICLE_SPECS ? 'muscle' : 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    this.removeCars();
    try {
      this.stolen = this.game.spawnVehicle(stolenKind, new THREE.Vector3(LANE_X, 0.9, SOUTH + 12), 0, 0xd8322a);
      this.cop = this.game.spawnVehicle(copKind, new THREE.Vector3(LANE_X, 0.9, SOUTH), 0, 0x20303f);
      for (const v of [this.stolen, this.cop]) if (v) { v.driver = 'ai'; v.input.handbrake = false; }
    } catch { this.stolen = null; this.cop = null; }
  }

  private removeCars() {
    for (const v of [this.cop, this.stolen]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        try { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
      }
    }
    this.cop = null; this.stolen = null;
  }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.left = 75; // 60-90 s window
    this.joins = 0;
    this.chaseT = 0;
    this.checkT = 0;
    this.level = false;
    this.gap = 99;
    this.boostT = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'rust-docks-south-chase-past', text: 'Join the chase while the cars are level' });
    this.game.hud.toast('SIREN CHASE', `Join only while the cars are level - ${NEED} joins pay ${PAY.job} dollars`);
    this.spawnPair();
    this.ring.setColor(0xffc93d);
  }

  stop() {
    if (!this.active) { this.lampMat.emissiveIntensity = 0.6; return; }
    this.active = false;
    this.level = false;
    this.removeCars();
    this.lampMat.emissiveIntensity = 0.6;
    this.ring.setColor(0x35e0ff);
    this.setHud('');
  }

  private join() {
    if (!this.active) return;
    if (this.level) {
      this.joins++;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      if (this.joins >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'rust docks south chase past' });
        this.game.hud.toast('CHASE BANKED', `+${PAY.job} dollars`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'rust-docks-south-chase-past' });
        this.stop();
      } else {
        this.game.hud.toast('LEVEL JOIN', `${this.joins}/${NEED} - they drew level`);
      }
    } else {
      this.left = Math.max(0, this.left - 10);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.game.hud.toast('ONE CAR AHEAD', 'Not level - 10 seconds gone');
      if (this.left <= 0) this.endChase(false);
    }
  }

  private waveOn() {
    if (!this.active || this.boostT > 0) return;
    this.boostT = 3.5;
    this.game.wanted.addHeat(25);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.5 });
    this.game.hud.toast('WAVED ON', 'Stolen car pulls away - heat rising');
  }

  private endChase(banked: boolean) {
    if (!banked) {
      if (this.joins >= 2) {
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'partial rust docks south chase past' });
        this.game.hud.toast('PARTIAL BANK', `+${PAY.petty} dollars back`);
      } else {
        this.game.hud.toast('CHASE LOST', 'Too few level joins');
      }
      this.game.bus.emit('mission', { kind: 'fail', id: 'rust-docks-south-chase-past' });
    }
    this.stop();
    this.nextAuto = this.game.time + AUTO_S;
  }

  private drive(d: number) {
    const cop = this.cop, stolen = this.stolen;
    if (!cop || !stolen || cop.destroyed || stolen.destroyed) {
      if (this.active) this.spawnPair();
      return;
    }
    if (this.game.player.vehicle === cop || this.game.player.vehicle === stolen) return;
    this.chaseT += d;
    this.boostT = Math.max(0, this.boostT - d);
    // Stolen car holds a hot, near-constant pace; the cop surges and eases so
    // the gap breathes through level repeatedly. A wave-on boost pulls the gap open.
    stolen.input.throttle = this.boostT > 0 ? 1 : 0.92;
    stolen.input.steer = 0; stolen.input.handbrake = false;
    let copThrottle = 0.78 + 0.3 * (0.5 + 0.5 * Math.sin(this.chaseT * 0.55));
    if (this.boostT > 0) copThrottle = 0.55;
    if (this.gap > 14) copThrottle = 1; // far behind: floor it
    else if (this.gap < -14) copThrottle = 0.5; // ahead of the stolen car: ease off
    cop.input.throttle = Math.max(0, Math.min(1, copThrottle));
    cop.input.steer = 0; cop.input.handbrake = false;
    // Keep both on the lane: nudge back if physics drifted them off it.
    for (const v of [cop, stolen]) {
      if (Math.abs(v.position.x - LANE_X) > 1.2) v.input.steer = v.position.x > LANE_X ? -0.4 : 0.4;
    }
    // Leader past the end of the run: fresh pair at the south end, gap reset.
    if (Math.max(cop.position.z, stolen.position.z) > NORTH) this.spawnPair();
  }

  private checkLevel() {
    const cop = this.cop, stolen = this.stolen;
    if (!cop || !stolen || cop.destroyed || stolen.destroyed) { this.level = false; this.gap = 99; return; }
    this.gap = stolen.position.z - cop.position.z; // positive: stolen ahead
    this.level = Math.abs(this.gap) < LEVEL_GAP && Math.abs(stolen.position.z - CZ) < 90;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    this.lampMat.emissiveIntensity = this.active
      ? (this.level ? 3.2 : 1.1 + Math.sin(this.game.time * 6) * 0.5)
      : 0.6 + Math.sin(this.game.time * 2) * 0.15;
    if (this.watch && near) this.watch.update(d);

    if (!this.active) {
      if (this.game.time >= this.nextAuto) { this.start(); return; }
      this.ring.setVisible(true);
      const p = this.game.player.position;
      const atFront = !this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100;
      this.setHud(atFront ? 'CHASE PAST - tap to call a chase' : '');
      if (atFront) {
        (this.game as any).interact?.offer({
          id: 'rust-docks-south-chase-start', x: CX, y: 1, z: CZ, r: 8, priority: 3,
          label: 'Call the siren chase',
          act: () => this.start(),
        });
        this.game.frameBlips.push(this.blip);
      }
      return;
    }

    this.left -= d;
    if (this.left <= 0) { this.endChase(false); return; }
    this.drive(d);
    // 10 Hz level check only while live: the join is judged on this, not per frame.
    this.checkT -= d;
    if (this.checkT <= 0) { this.checkT = 0.1; this.checkLevel(); }
    this.ring.set(CX, 0.1, CZ, this.level ? 3.4 : 2.4);
    this.ring.setColor(this.level ? 0x7dff5a : 0xffc93d);
    this.ring.setVisible(true);
    const p = this.game.player.position;
    const pNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 3600;
    this.setHud(pNear ? (this.level
      ? `LEVEL! HOLD TO JOIN ${this.joins}/${NEED} - ${Math.ceil(this.left)}s`
      : `CHASE PAST ${this.joins}/${NEED} - wait for level - ${Math.ceil(this.left)}s`) : '');
    (this.game as any).interact?.offer({
      id: 'rust-docks-south-chase-join', x: CX, y: 1, z: CZ, r: 10, priority: 4, hold: 1,
      label: this.level ? `JOIN LEVEL - ${this.joins}/${NEED}` : `Join (one ahead: -10s) - ${this.joins}/${NEED}`,
      act: () => this.join(),
    });
    (this.game as any).interact?.offer({
      id: 'rust-docks-south-chase-wave', x: CX, y: 1, z: CZ, r: 10, priority: 3, hold: 1,
      label: this.boostT > 0 ? 'Stolen car pulling away' : 'Wave the stolen car on (heat)',
      act: () => this.waveOn(),
    });
    if (pNear) this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, level: this.level, joins: this.joins, gap: Math.round(this.gap * 10) / 10, left: Math.max(0, Math.round(this.left)) };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.ring.remove();
    this.lampMat.dispose();
    for (const g of this.myGeos) g.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).rustDocksSouthChasePast;
  }
}
