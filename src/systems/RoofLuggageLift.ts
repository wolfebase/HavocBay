/**
 * S1052 - Roof Luggage Lift: grab the rack, dodge the owner.
 * 08:00-20:00 at (-185, -70) - start ring on the pavement 12 m off the
 * z = -82 street; all four rack spots sit 12 m off that centre line.
 * A hold offer starts a 4-minute lift: 4 cars
 * with roof racks in order, hold 2 s at each to unstrap a suitcase
 * (PAY.petty each, +25% if the lift started while wanted, which adds
 * addHeat(25)). Finishing all 4 pays PAY.gig. An owner ped returns 45 s
 * after the first lift and hunts the player: caught within 3 m costs
 * 10 s and the current case. Prefers real parked cars from
 * game.vehicles / nearestVehicle-style checks, else spawns its own.
 * At most 4 suitcase meshes, one owner ped, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -185, CZ = -70;
const SIGN_Z = -94; // sign board on the pavement, 12 m off the z = -82 centre line
const NEAR = 350;
const ROUND_SECONDS = 240;
const COUNT = 4;
const WORK_HOLD = 2;
const OWNER_DELAY = 45;
const OWNER_SPEED = 4.3;
const CATCH_DIST = 3;
const KINDS = ['sedan', 'suv', 'hatchback-sports', 'sedan-sports'];
const COLORS = [0x2a6fd8, 0xc23b2e, 0x3fae5a, 0xd8a02a];
const SPOTS: { x: number; z: number; yaw: number }[] = [
  { x: -225, z: -94, yaw: Math.PI / 2 },
  { x: -215, z: -94, yaw: -Math.PI / 2 },
  { x: -185, z: -70, yaw: Math.PI / 2 },
  { x: -175, z: -70, yaw: 0 },
];
const CASE_COLORS = [0xb83a2e, 0x2e6fb8, 0x2ea85e, 0xd8a02a];

interface Target {
  vehicle: Vehicle | null;
  x: number; z: number; yaw: number;
  owned: boolean;
  mesh: THREE.Mesh;
  done: boolean; lost: boolean;
}

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  g.rotateY(ry); g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}

export class RoofLuggageLift implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private beam!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private targets: Target[] = [];
  private index = 0;
  private taken = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private wantedStart = false;
  private owner: CharacterModel | null = null;
  private ownerState: 'none' | 'waiting' | 'hunting' | 'cooldown' = 'none';
  private ownerTimer = 0;
  private ownerCaught = false;
  private wins = 0;
  private signMat = mats.unique({ color: 0x1a1208, emissive: 0xffd23f, emissiveIntensity: 0.9, roughness: 0.4 });

  constructor(private game: Game) {
    (game as any).roofLuggageLift = this;
    this.group.name = 'roof-luggage-lift';
    game.gfx.scene.add(this.group);
    this.buildShells();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.4, color: 0xffd23f, owner: this.group, visible: false });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.2, sy: 16, sz: 1.2, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.load();
    game.bus.on('playerDied', () => { if (!this.disposed) this.endLift(false, 'You went down mid-lift'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'roof-lift', name: 'ROOF LIFT', glyph: 'R', bg: '#8a6d1f',
        rows: () => [
          { t: 'Roof Luggage Lift', s: this.active ? `Case ${this.index + 1}/${COUNT} - ${Math.ceil(this.timeLeft)}s left` : '08:00-20:00, 4 racks, finish pays gig', c: '#ffd23f' },
          { t: 'Start a lift', s: this.active ? 'Lift live' : `Finish pays ${PAY.gig} dollars`, act: () => this.startLift() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildShells() {
    // Idle set dressing: four parked car silhouettes with roof racks, merged once.
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < COUNT; i++) {
      const s = SPOTS[i], body = 0x6b7a8a, dark = 0x22262c;
      part(parts, new THREE.BoxGeometry(4.4, 0.55, 1.8), body, s.x, 0.45, s.z, s.yaw);
      part(parts, new THREE.BoxGeometry(2.3, 0.5, 1.6), dark, s.x, 0.95, s.z, s.yaw);
      part(parts, new THREE.BoxGeometry(0.9, 0.08, 1.5), 0x3a3f46, s.x, 1.28, s.z, s.yaw);
      for (const d of [-0.7, 0.7]) part(parts, new THREE.BoxGeometry(1.6, 0.06, 0.1), 0x9aa2ac, s.x, 1.34, s.z + d * Math.cos(s.yaw), s.yaw);
      part(parts, new THREE.BoxGeometry(1.4, 0.45, 1.0), CASE_COLORS[i], s.x, 1.55, s.z, s.yaw);
      part(parts, new THREE.BoxGeometry(1.5, 0.08, 0.12), 0x222222, s.x, 1.55, s.z, s.yaw);
    }
    part(parts, new THREE.BoxGeometry(5.4, 0.14, 1.4), 0x8a6d3a, CX, 0.07, SIGN_Z);
    part(parts, new THREE.BoxGeometry(0.2, 3.2, 0.2), 0x8a939c, CX - 2.5, 1.6, SIGN_Z);
    part(parts, new THREE.BoxGeometry(0.2, 3.2, 0.2), 0x8a939c, CX + 2.5, 1.6, SIGN_Z);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.2 }));
      mesh.name = 'roof-rack-shells'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sign = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.9, 5.2), this.signMat);
    sign.position.set(CX, 3.6, SIGN_Z); sign.castShadow = false;
    sign.name = 'roof-lift-sign';
    this.group.add(sign);
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 20; }
  private wantedLevel(): number { try { return this.game.wanted?.level ?? 0; } catch { return 0; } }
  private current(): Target | null { return this.targets[this.index] ?? null; }

  private pickExisting(): Vehicle[] {
    const out: Vehicle[] = [];
    try {
      const vs: Vehicle[] = (this.game as any).vehicles ?? [];
      for (const v of vs) {
        if (out.length >= COUNT) break;
        if (!v || v.destroyed || v.driver || this.game.player.vehicle === v) continue;
        if (Math.abs((v as any).speed ?? 0) > 0.6) continue;
        if (Math.hypot(v.position.x - CX, v.position.z - CZ) < 55) out.push(v);
      }
    } catch { /* fall through to spawning */ }
    return out;
  }

  private makeCaseMesh(i: number): THREE.Mesh {
    const parts: THREE.BufferGeometry[] = [];
    // Roof rack rails + crossbars, then the suitcase on top (one merged mesh).
    part(parts, new THREE.BoxGeometry(1.9, 0.07, 0.12), 0x9aa2ac, 0, 0, -0.65);
    part(parts, new THREE.BoxGeometry(1.9, 0.07, 0.12), 0x9aa2ac, 0, 0, 0.65);
    part(parts, new THREE.BoxGeometry(0.12, 0.07, 1.6), 0x6b7280, -0.8, 0, 0);
    part(parts, new THREE.BoxGeometry(0.12, 0.07, 1.6), 0x6b7280, 0.8, 0, 0);
    part(parts, new THREE.BoxGeometry(1.45, 0.5, 1.05), CASE_COLORS[i % CASE_COLORS.length], 0, 0.3, 0);
    part(parts, new THREE.BoxGeometry(1.5, 0.09, 0.14), 0x222222, 0, 0.3, 0);
    part(parts, new THREE.BoxGeometry(0.14, 0.09, 1.1), 0x222222, 0, 0.3, 0);
    part(parts, new THREE.BoxGeometry(0.5, 0.1, 0.12), 0x3a3f46, 0, 0.6, 0);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    const mesh = new THREE.Mesh(geo ?? new THREE.BoxGeometry(1.4, 0.5, 1), mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.15 }));
    mesh.castShadow = false;
    mesh.userData.noBatch = true;
    return mesh;
  }

  private startLift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 8) { this.game.hud.toast('ROOF LIFT', 'Go to the rack row first'); return; }
    if (!this.openHours()) { this.game.hud.toast('RACK ROW CLOSED', 'Open 08:00-20:00'); return; }
    this.wantedStart = this.wantedLevel() > 0;
    if (this.wantedStart) { try { this.game.wanted?.addHeat?.(25); } catch { /* optional */ } }
    const existing = this.pickExisting();
    const useExisting = existing.length >= COUNT;
    this.targets = [];
    for (let i = 0; i < COUNT; i++) {
      const spot = SPOTS[i];
      const mesh = this.makeCaseMesh(i);
      this.group.add(mesh);
      if (useExisting) {
        const v = existing[i];
        this.targets.push({ vehicle: v, x: v.position.x, z: v.position.z, yaw: v.yaw, owned: false, mesh, done: false, lost: false });
      } else {
        const kind = KINDS[i] in VEHICLE_SPECS ? KINDS[i] : 'sedan';
        let v: Vehicle | null = null;
        try {
          v = this.game.spawnVehicle(kind, new THREE.Vector3(spot.x, 0.9, spot.z), spot.yaw, COLORS[i]);
          if (v) v.input.handbrake = true;
        } catch { /* shells stay as fallback targets */ }
        this.targets.push({ vehicle: v, x: spot.x, z: spot.z, yaw: spot.yaw, owned: !!v, mesh, done: false, lost: false });
      }
    }
    const shells = this.group.getObjectByName('roof-rack-shells');
    if (shells) shells.visible = false;
    this.index = 0; this.taken = 0; this.timeLeft = ROUND_SECONDS; this.elapsed = 0;
    this.ownerState = 'waiting'; this.ownerTimer = OWNER_DELAY; this.ownerCaught = false;
    this.active = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'roof-luggage-lift', text: 'Unstrap 4 roof cases before the owners return' });
    this.game.hud.toast('ROOF LIFT LIVE', `4 cases in 4 minutes - finish pays ${PAY.gig} dollars${this.wantedStart ? ' (wanted +25%, heat +25)' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private advance() {
    this.index++;
    if (this.index >= COUNT) this.finishLift();
  }

  private unstrap() {
    const t = this.current(); if (!t || t.done || t.lost) return;
    t.done = true; this.taken++;
    t.mesh.visible = false;
    const pay = this.wantedStart ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `roof case ${this.taken} unstrapped` });
    this.game.hud.toast(this.wantedStart ? `CASE ${this.taken}/4 - WANTED +25%` : `CASE ${this.taken}/4`, `+${pay} dollars - suitcase gone`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.taken >= COUNT) this.finishLift(); else this.advance();
  }

  private finishLift() {
    if (this.taken >= COUNT) {
      this.wins++; this.save();
      const pay = this.wantedStart ? Math.round(PAY.gig * 1.25) : PAY.gig;
      this.game.bus.emit('cash', { amount: pay, reason: 'roof luggage lift complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'roof-luggage-lift', text: `4 roof cases lifted - +${pay} dollars` });
      this.game.hud.toast('ROOF LIFT BANKED!', `All 4 cases - +${pay} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'roof-luggage-lift', text: `${this.taken}/4 cases lifted` });
      this.game.hud.toast('LIFT OVER', `${this.taken}/4 cases - no gig payout`);
    }
    this.endLift(true);
  }

  private endLift(_ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    this.ring.setVisible(false); this.beam.setVisible(false);
    this.removeOwner();
    for (const t of this.targets) {
      this.group.remove(t.mesh);
      if (t.owned && t.vehicle && !t.vehicle.destroyed && this.game.player.vehicle !== t.vehicle) {
        try { this.game.removeVehicle(t.vehicle); } catch { /* already gone */ }
      }
    }
    this.targets = [];
    const shells = this.group.getObjectByName('roof-rack-shells');
    if (shells) shells.visible = true;
    this.setHud('');
    if (!_ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'roof-luggage-lift', text: why }); this.game.hud.toast('LIFT OVER', why); }
  }

  private spawnOwner() {
    if (this.owner || this.disposed) return;
    const t = this.current();
    if (!t) return;
    const m = new CharacterModel(this.index % 2 ? MODELS.woman : MODELS.man);
    try { m.applyLook(randomLook('casual', this.index % 2 === 1, () => 0.23 + this.index * 0.11)); } catch { /* default look */ }
    m.object.position.set(t.x + 14, 0, t.z + 10);
    m.object.rotation.y = Math.atan2(t.x - m.object.position.x, t.z - m.object.position.z);
    m.whenReady.then(() => { try { m.play('run', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.group.add(m.object);
    this.owner = m; this.ownerState = 'hunting';
    this.game.hud.toast('OWNER RETURNING!', 'The owner is running to the rack - keep your distance');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private removeOwner() {
    if (this.owner) { try { this.group.remove(this.owner.object); } catch { /* gone */ } this.owner = null; }
  }

  private updateOwner(dt: number) {
    if (!this.owner) return;
    try { this.owner.update(dt); } catch { /* not ready */ }
    const o = this.owner.object;
    const p = this.game.player.position;
    const dx = p.x - o.position.x, dz = p.z - o.position.z;
    const d = Math.hypot(dx, dz) || 1;
    o.position.x += (dx / d) * OWNER_SPEED * dt;
    o.position.z += (dz / d) * OWNER_SPEED * dt;
    o.rotation.y = Math.atan2(dx, dz);
    if (d < CATCH_DIST && !this.ownerCaught) {
      this.ownerCaught = true;
      this.timeLeft -= 10;
      const t = this.current();
      if (t && !t.done && !t.lost) { t.lost = true; t.mesh.visible = false; }
      this.game.hud.toast('CAUGHT BY THE OWNER!', '-10 seconds and the case is gone');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
      this.removeOwner();
      this.ownerState = 'cooldown'; this.ownerTimer = 25;
      if (t) this.advance();
    }
  }

  private syncTargets() {
    for (const t of this.targets) {
      if (t.vehicle && !t.vehicle.destroyed) {
        try { t.x = t.vehicle.position.x; t.z = t.vehicle.position.z; t.yaw = t.vehicle.yaw; } catch { /* stale body */ }
      }
      if (!t.done && !t.lost) { t.mesh.position.set(t.x, 1.55, t.z); t.mesh.rotation.y = t.yaw; }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) return;
    const p = this.game.player.position;
    this.signMat.emissiveIntensity = 0.7 + Math.sin(this.game.time * 3) * 0.3;

    if (!this.active) {
      this.ring.set(CX, 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setVisible(camNear);
      if (camNear) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.openHours() ? '#ffd23f' : '#888888'; this.blip.size = 8; this.game.frameBlips.push(this.blip); }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'roof-lift-start', x: CX, y: 1, z: CZ, r: 8, priority: 4, hold: 2,
          label: this.openHours() ? `Start roof lift - 4 racks, finish pays ${PAY.gig} dollars` : 'Rack row closed - open 08:00-20:00',
          act: () => this.startLift(),
        });
      }
      this.setHud(camNear ? `ROOF LUGGAGE LIFT - 4 racks, each ${PAY.petty} dollars${this.wantedLevel() > 0 ? ' (+25% while wanted)' : ''}, finish ${PAY.gig} dollars - lifts won ${this.wins}` : '');
      return;
    }

    this.timeLeft -= dt; this.elapsed += dt;
    if (this.timeLeft <= 0) { this.endLift(false, 'Out of time - the owners came home'); return; }
    if (this.ownerState === 'waiting') {
      this.ownerTimer -= dt;
      if (this.ownerTimer <= 0) this.spawnOwner();
    } else if (this.ownerState === 'cooldown') {
      this.ownerTimer -= dt;
      if (this.ownerTimer <= 0) { this.ownerState = 'waiting'; this.ownerTimer = OWNER_DELAY * 0.5; }
    }
    this.syncTargets();
    this.updateOwner(dt);
    const t = this.current();
    if (!t) return;
    this.blip.x = t.x; this.blip.z = t.z;
    this.blip.color = this.ownerState === 'hunting' ? '#ff5a3c' : '#ffd23f'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    this.ring.set(t.x, 0.06, t.z, 2.2 + Math.sin(this.game.time * 5) * 0.25);
    this.ring.setColor(this.ownerState === 'hunting' ? 0xff5a3c : 0xffd23f);
    this.beam.setTRS(t.x, 0, t.z, 1.2, 16, 1.2);
    this.beam.setVisible(true);
    const dist = Math.hypot(p.x - t.x, p.z - t.z);
    const pay = this.wantedStart ? Math.round(PAY.petty * 1.25) : PAY.petty;
    if (!this.game.dead && !this.game.player.vehicle && dist < 4) {
      (this.game as any).interact?.offer({
        id: 'roof-lift-unstrap', x: t.x, y: 1.5, z: t.z, r: 4, priority: 6, hold: WORK_HOLD,
        label: `Unstrap roof case ${this.index + 1}/${COUNT} - hold to work, +${pay} dollars${this.wantedStart ? ' (wanted +25%)' : ''}`,
        act: () => this.unstrap(),
      });
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`ROOF CASE ${this.index + 1}/${COUNT} - ${this.taken} taken - ${Math.round(dist)}m away - ${mins}:${String(secs).padStart(2, '0')} left${this.ownerState === 'hunting' ? ' - OWNER HUNTING YOU' : this.ownerState === 'waiting' ? ` - owner in ${Math.max(0, Math.ceil(this.ownerTimer))}s` : ''}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, taken: this.taken, index: this.index,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), elapsed: Math.round(this.elapsed * 10) / 10,
      wins: this.wins, open: this.openHours(), wantedStart: this.wantedStart,
      owner: this.ownerState, targets: this.targets.length, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private load() { try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-roof-lift') ?? '{}').wins) || 0; } catch { this.wins = 0; } }
  private save() { try { localStorage.setItem('havocbay-roof-lift', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); this.beam.remove(); } catch { /* already gone */ }
    this.removeOwner();
    for (const t of this.targets) {
      this.group.remove(t.mesh);
      if (t.owned && t.vehicle && !t.vehicle.destroyed && this.game.player.vehicle !== t.vehicle) {
        try { this.game.removeVehicle(t.vehicle); } catch { /* already gone */ }
      }
    }
    this.targets = [];
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).roofLuggageLift;
  }
}
