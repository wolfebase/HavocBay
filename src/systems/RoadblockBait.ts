import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -304, CZ = 60; // docks yard (55 x 55 around -287,41), Show spot -293, 2, 71
const NEAR = 360;
const RUN_SECS = 240;
const HOURS_MIN = 17, HOURS_MAX = 23;
const DECOY_DIST = 20;
const HOLD_SECS = 1;

interface BlockDef { x: number; z: number; name: string; approach: number }
const BLOCKS: BlockDef[] = [
  { x: -310, z: 52, name: 'Harbor Gate', approach: Math.PI * 0.75 },
  { x: -274, z: 28, name: 'Neon Corner', approach: -Math.PI * 0.25 },
  { x: -298, z: 66, name: 'Tidewater Cut', approach: -Math.PI * 0.25 },
  { x: -304, z: 28, name: 'Salt Dock', approach: -Math.PI * 0.75 },
];

function decoyPoint(b: BlockDef): { x: number; z: number } {
  return { x: b.x + Math.sin(b.approach) * DECOY_DIST, z: b.z + Math.cos(b.approach) * DECOY_DIST };
}
function angDiff(a: number, b: number): number { return Math.atan2(Math.sin(a - b), Math.cos(a - b)); }
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, c ? 3 : 3));
  return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  p.push(tint(flat(g), hex));
}

export class RoadblockBait implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private startRing: InstHandle;
  private decoyRing: InstHandle;
  private targetRing: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff5533', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: 'approach' | 'run' = 'approach';
  private idx = 0;
  private gaps = 0;
  private runT = 0;
  private elapsed = 0;
  private patrol: Vehicle | null = null;
  private fallbackPatrol: THREE.Group | null = null;
  private patrolYaw = 0;
  private patrolTargetYaw = 0;
  private decoyX = 0; private decoyZ = 0;
  private faceT = 0;
  private faceCd = 0;
  private lostT = 0;
  private acc1Hz = 0;
  private spotWarned = false;

  constructor(private game: Game) {
    (game as any).roadblockBait = this;
    this.group.name = 'roadblock-bait';
    this.game.gfx.scene.add(this.group);
    this.buildKit();
    props.add(this.group, 'sign', { x: CX, z: CZ, rotY: 0.3, text: 'BAIT', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX + 4, z: CZ + 3 });
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.4, color: 0x39e6ff, owner: this.group, visible: false });
    this.decoyRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.2, color: 0xffd23f, owner: this.group, visible: false });
    this.targetRing = inst.add('ringThin', { x: CX, y: 0.06, z: CZ, scale: 3.2, color: 0xff5533, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false); });
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    for (const b of BLOCKS) {
      const fx = Math.sin(b.approach), fz = Math.cos(b.approach);
      const rx = -fz, rz = fx;
      const bar = new THREE.BoxGeometry(9, 1, 0.4);
      part(parts, bar, 0x23262b, b.x, 0.9, b.z, b.approach);
      for (let i = -4; i <= 4; i += 2) {
        const stripe = new THREE.BoxGeometry(1.1, 1.02, 0.46);
        part(parts, stripe, 0xffd23f, b.x + rx * i, 0.9, b.z + rz * i, b.approach);
      }
      for (const s of [-4.6, 4.6]) {
        const leg = new THREE.BoxGeometry(0.3, 0.9, 0.3);
        part(parts, leg, 0x555a60, b.x + rx * s, 0.45, b.z + rz * s, b.approach);
      }
      for (let i = 0; i < 4; i++) {
        const cone = new THREE.ConeGeometry(0.3, 0.8, 8);
        part(parts, cone, 0xff6a1a, b.x - fx * (4 + i * 1.4) + rx * (-2.5 + i * 1.7), 0.4, b.z - fz * (4 + i * 1.4) + rz * (-2.5 + i * 1.7));
      }
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.1 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.name = 'roadblock-kit';
    this.group.add(mesh);
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= HOURS_MIN && h < HOURS_MAX;
  }
  private wanted(): { addHeat(h: number): void; level: number } | undefined {
    try { return (this.game as any).wanted ?? this.game.wanted; } catch { return undefined; }
  }
  private addHeat(h: number) {
    const w = this.wanted();
    if (w && typeof w.addHeat === 'function') { try { w.addHeat(h); } catch { /* heat is a bonus */ } }
  }
  private level(): number {
    const w = this.wanted();
    return w && typeof w.level === 'number' ? w.level : 0;
  }
  private sound(path: string, x: number, z: number) {
    try { (this.game as any).audio?.play(path, { volume: 0.55, position: new THREE.Vector3(x, 1.5, z) }); } catch { /* no audio */ }
  }

  private spawnPatrol(b: BlockDef) {
    this.dropPatrol();
    const yaw = b.approach + Math.PI;
    this.patrolYaw = yaw; this.patrolTargetYaw = yaw;
    if (typeof this.game.spawnVehicle === 'function' && 'police' in VEHICLE_SPECS) {
      try {
        const v = this.game.spawnVehicle('police', new THREE.Vector3(b.x, 0.9, b.z), yaw);
        v.driver = 'ai'; v.siren = true; v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
        this.patrol = v;
        return;
      } catch { /* fall through to procedural patrol */ }
    }
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(2, 0.9, 4.4), mats.std({ color: 0xe8ecf2, roughness: 0.4, metalness: 0.3 }));
    body.position.y = 0.75; g.add(body);
    const cab = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.7, 2), mats.std({ color: 0x1a4fa0, roughness: 0.3, metalness: 0.4 }));
    cab.position.set(0, 1.45, -0.2); g.add(cab);
    const bar = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.18, 0.4), mats.unique({ color: 0x111111, emissive: 0xff2266, emissiveIntensity: 2 }));
    bar.position.set(0, 1.95, -0.2); g.add(bar);
    g.position.set(b.x, 0, b.z); g.rotation.y = yaw;
    this.group.add(g);
    this.fallbackPatrol = g;
  }

  private dropPatrol() {
    if (this.patrol && !this.patrol.destroyed && this.game.player.vehicle !== this.patrol) {
      try { this.game.removeVehicle(this.patrol); } catch { /* already gone */ }
    }
    this.patrol = null;
    if (this.fallbackPatrol) {
      this.group.remove(this.fallbackPatrol);
      this.fallbackPatrol.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
      this.fallbackPatrol = null;
    }
  }

  private startRun() {
    if (this.active || this.disposed) return;
    if (!this.game.player.vehicle) { this.game.hud.toast('NEED A CAR', 'Roadblock bait needs your own car as the decoy'); return; }
    if (!this.inHours()) { this.game.hud.toast('PATROLS CLOSED', 'Roadblocks run 17:00 to 23:00'); return; }
    this.active = true; this.phase = 'approach'; this.idx = 0; this.gaps = 0;
    this.runT = RUN_SECS; this.elapsed = 0; this.faceT = 0; this.faceCd = 0; this.lostT = 0; this.spotWarned = false;
    this.spawnPatrol(BLOCKS[0]);
    this.addHeat(150);
    this.game.bus.emit('mission', { kind: 'start', id: 'roadblock-bait', text: 'Park your car as the decoy and slip past 4 roadblocks' });
    this.game.hud.toast('BAIT RUN', 'Heat loaded - park 15-25 m before the blipped roadblock, then set the gap');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', CX, CZ);
  }

  private setGap() {
    if (!this.active || this.phase !== 'approach') return;
    const p = this.game.player.position;
    this.decoyX = p.x; this.decoyZ = p.z;
    this.phase = 'run'; this.faceT = 0;
    const b = BLOCKS[this.idx];
    if (this.patrol) this.patrolTargetYaw = Math.atan2(this.decoyX - b.x, this.decoyZ - b.z);
    this.game.hud.toast('GAP SET', 'The patrol is turning to your decoy - run the gap now');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', b.x, b.z);
  }

  private slipGap() {
    const b = BLOCKS[this.idx];
    const pay = this.level() > 0 ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.gaps++;
    this.game.bus.emit('cash', { amount: pay, reason: 'roadblock gap run' });
    this.game.hud.toast('GAP RUN!', `${b.name}: +${pay} dollars${this.level() > 0 ? ' (wanted bonus)' : ''} - ${this.gaps}/4`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', b.x, b.z);
    this.idx++;
    if (this.idx >= BLOCKS.length) { this.endRun(true); return; }
    this.phase = 'approach'; this.faceT = 0; this.lostT = 0; this.spotWarned = false;
    this.spawnPatrol(BLOCKS[this.idx]);
  }

  private endRun(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.dropPatrol();
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'roadblock-bait' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'roadblock bait complete' });
      this.game.hud.toast('ALL GAPS RUN', `+${PAY.big} dollars - every patrol chased a parked car`);
    } else {
      this.game.hud.toast('BAIT RUN FAILED', 'The patrols kept their roadblocks');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private facingCheck() {
    if (!this.active || !this.patrol || this.patrol.destroyed) return;
    if (this.faceCd > 0) { this.faceCd -= 1; return; }
    const p = this.game.player.position;
    const pp = this.patrol.position;
    const dist = Math.hypot(p.x - pp.x, p.z - pp.z);
    if (dist > 50) { this.faceT = Math.max(0, this.faceT - 1); return; }
    const toPlayer = Math.atan2(p.x - pp.x, p.z - pp.z);
    const facingPlayer = Math.abs(angDiff(this.patrolYaw, toPlayer)) < 0.6;
    if (facingPlayer) {
      this.faceT += 1;
      if (!this.spotWarned && this.faceT >= 4) { this.spotWarned = true; this.game.hud.toast('PATROL ON YOU', 'It is facing your car - break line of sight'); }
      if (this.faceT > 6) {
        this.faceT = 0; this.faceCd = 3; this.spotWarned = false;
        this.runT -= 10; this.addHeat(50);
        this.game.hud.toast('SPOTTED!', '-10 seconds, +0.5 star - the patrol locked onto you');
      }
    } else {
      this.faceT = Math.max(0, this.faceT - 1);
      if (this.faceT === 0) this.spotWarned = false;
    }
  }

  private lostCheck() {
    if (!this.active || !this.patrol || this.patrol.destroyed) return;
    const p = this.game.player.position;
    const pp = this.patrol.position;
    if (Math.hypot(p.x - pp.x, p.z - pp.z) > 120) {
      this.lostT += 1;
      if (this.lostT >= 10) {
        this.lostT = 0; this.runT -= 10;
        this.game.hud.toast('LOST THE PATROL', '-10 seconds - too far from the roadblock');
      }
    } else this.lostT = 0;
  }

  private turnPatrol(dt: number) {
    if (!this.patrol && !this.fallbackPatrol) return;
    const d = angDiff(this.patrolTargetYaw, this.patrolYaw);
    if (Math.abs(d) < 0.02) return;
    const step = Math.max(-1.2 * dt, Math.min(1.2 * dt, d));
    this.patrolYaw += step;
    if (this.patrol && !this.patrol.destroyed) {
      try { this.patrol.body.setRotation({ x: 0, y: Math.sin(this.patrolYaw / 2), z: 0, w: Math.cos(this.patrolYaw / 2) }, true); } catch { /* body gone */ }
    } else if (this.fallbackPatrol) {
      this.fallbackPatrol.rotation.y = this.patrolYaw;
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); this.decoyRing.setVisible(false); this.targetRing.setVisible(false); this.startRing.setVisible(false); return; }

    const p = this.game.player.position;
    const car = this.game.player.vehicle;
    const onFoot = !car || this.game.dead;
    const interact = (this.game as any).interact;
    const open = this.inHours();
    const nearStart = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64;

    if (!this.active) {
      this.startRing.setVisible(open && !!car && !this.game.dead && nearStart);
      this.decoyRing.setVisible(false); this.targetRing.setVisible(false);
      if (open && car && !this.game.dead && nearStart && interact?.offer) {
        interact.offer({
          id: 'roadblock-bait-start', x: CX, y: 1, z: CZ, r: 8, priority: 5, vehicleOk: true,
          label: `Start roadblock bait - 4 gaps, heat +150, finish +${PAY.big} dollars`,
          act: () => this.startRun(),
        });
      }
      this.setHud(open || !nearStart ? '' : 'Roadblocks closed - back 17:00 to 23:00');
      return;
    }

    this.startRing.setVisible(false);
    this.elapsed += dt;
    this.runT -= dt;
    if (this.runT <= 0) { this.runT = 0; this.endRun(false); return; }
    if (onFoot) this.setHud('GET BACK IN YOUR CAR - the decoy is your vehicle');
    this.turnPatrol(dt);

    this.acc1Hz += dt;
    if (this.acc1Hz >= 1) { this.acc1Hz -= 1; this.facingCheck(); this.lostCheck(); }

    const b = BLOCKS[this.idx];
    if (!b) { this.endRun(false); return; }
    this.targetRing.set(b.x, 0.06, b.z, 3.2 + Math.sin(this.elapsed * 6) * 0.35);
    this.targetRing.setVisible(true);
    this.blip.x = b.x; this.blip.z = b.z;
    this.blip.color = this.phase === 'run' ? '#3cdc5a' : '#ff5533';
    this.game.frameBlips.push(this.blip);

    const dp = decoyPoint(b);
    const decoyDist = Math.hypot(p.x - dp.x, p.z - dp.z);
    if (this.phase === 'approach') {
      this.decoyRing.set(dp.x, 0.06, dp.z, 2.2 + Math.sin(this.elapsed * 6) * 0.3);
      this.decoyRing.setVisible(true);
      this.decoyRing.setColor(0xffd23f);
      const parked = car && decoyDist < 7 && Math.abs(car.speed) < 4;
      if (parked && interact?.offer) {
        interact.offer({
          id: `roadblock-bait-gap-${this.idx}`, x: dp.x, y: 1, z: dp.z, r: 7, priority: 7, hold: HOLD_SECS, vehicleOk: true,
          label: `Set the gap at ${b.name} - hold 1 second, patrol turns to the decoy`,
          act: () => this.setGap(),
        });
      }
      if (!onFoot) this.setHud(`ROADBLOCK BAIT ${this.gaps}/4 - ${Math.floor(this.runT / 60)}:${String(Math.floor(this.runT % 60)).padStart(2, '0')} - park 15-25 m before ${b.name} (decoy zone ${Math.round(decoyDist)} m)`);
    } else {
      this.decoyRing.set(this.decoyX, 0.06, this.decoyZ, 2.4 + Math.sin(this.elapsed * 6) * 0.3);
      this.decoyRing.setVisible(true);
      this.decoyRing.setColor(0x3cdc5a);
      const gapDist = Math.hypot(p.x - b.x, p.z - b.z);
      if (car && gapDist < 7 && Math.abs(car.speed) > 3) this.slipGap();
      else if (!onFoot) this.setHud(`ROADBLOCK BAIT ${this.gaps}/4 - ${Math.floor(this.runT / 60)}:${String(Math.floor(this.runT % 60)).padStart(2, '0')} - GAP OPEN at ${b.name} - drive through (${Math.round(gapDist)} m)`);
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      phase: this.phase,
      current: this.idx,
      gaps: this.gaps,
      timeLeft: Math.max(0, Math.round(this.runT)),
      patrol: !!this.patrol || !!this.fallbackPatrol,
      wantedLevel: this.level(),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.dropPatrol();
    this.startRing.remove(); this.decoyRing.remove(); this.targetRing.remove();
    this.setHud('');
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const child of [...this.group.children]) {
      const m = child as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    }
    delete (this.game as any).roadblockBait;
  }
}
