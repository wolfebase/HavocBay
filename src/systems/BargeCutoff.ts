/**
 * S1167 - Barge Cutoff: cut off the barge, steal its tow.
 * No 'boat' kind exists in VEHICLE_SPECS (verified: game.spawnVehicle is land-only),
 * and Boats (game.boats) has no spawn API, so the barge is one merged kit built
 * from mats (R1) and the two coast-guard boats are real Boat entities (R10-style,
 * driven by fixedUpdate like DocksideDragRace's rivals). The player uses their
 * own boat from Boats: game.boating / game.boats.active.
 * In a boat, 10:00-19:00, an offer starts a 4-minute cutoff: chase the blipped
 * slow barge, hold within 8 m for 2 s to hook its tow line, then stay hooked
 * and outrun the guards for 60 s (PAY.petty per 15 s hooked). Unhooking or a
 * guard ram costs 10 s of hooked progress and +50 heat. Finish pays PAY.big.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { Boat, BOAT_DEFS, SEA_Y, waterLevelAt, bestYaw } from '../entities/Boat';
import { terrainHeight } from '../world/Layout';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 262, CZ = 640;
const NEAR = 320;
const OPEN_H = 10, CLOSE_H = 19;
const TOTAL_S = 240, HOOK_S = 60, HOOK_R = 8, TOW_BREAK_R = 30;
const BARGE_SPEED = 3.4, GUARD_SPEED = 0.62;

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class BargeCutoff implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private barge = new THREE.Group();
  private cable: THREE.Mesh;
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: 'idle' | 'chase' | 'hooked' | 'done' = 'idle';
  private left = 0;           // overall 4-minute cutoff clock
  private hooked = 0;         // seconds hooked (progress toward HOOK_S)
  private nextPayAt = 15;
  private bargePos = new THREE.Vector3(CX, SEA_Y, CZ);
  private bargeYaw = 0;
  private guards: Boat[] = [];
  private guardCd = 0;
  private acc = 0;            // 1 Hz hook / ram check accumulator
  private hookCount = 0;
  private cutoffs = 0;

  constructor(private game: Game) {
    (game as any).bargeCutoff = this;
    this.group.name = 'barge-cutoff';
    this.barge.name = 'barge-cutoff-barge';
    this.group.add(this.barge);
    game.gfx.scene.add(this.group);
    this.bargePos = this.waterSpot(CX - 48, CZ + 50); // clear of the ferry berth
    this.bargeYaw = bestYaw(this.bargePos.x, this.bargePos.z);
    this.buildBarge();
    this.cable = this.buildCable();
    this.barge.add(this.cable);
    this.ring = inst.add('ring', { x: this.bargePos.x, y: SEA_Y + 0.15, z: this.bargePos.z, scale: 6, color: 0xff8a2e, owner: this.group });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down mid-cutoff'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'barge-cutoff', name: 'BARGE CUTOFF', glyph: 'B', bg: '#8a4a12',
        rows: () => [
          { t: 'Barge Cutoff', s: this.active ? `Hooked ${Math.floor(this.hooked)}/${HOOK_S}s - ${Math.ceil(this.left)}s left` : `In a boat, ${OPEN_H}:00-${CLOSE_H}:00 - hook the tow, outrun the guards, finish pays ${PAY.big} dollars`, c: '#ff8a2e' },
          { t: 'Start a cutoff', s: this.active ? 'Cutoff live' : 'Chase the blipped barge', act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, phase: this.phase, hooked: Math.floor(this.hooked), timeLeft: Math.max(0, Math.ceil(this.left)), guards: this.guards.length, cutoffs: this.cutoffs, x: this.bargePos.x, z: this.bargePos.z };
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private waterSpot(x: number, z0: number): THREE.Vector3 {
    const c = this.game.city;
    for (let z = z0; z < z0 + 500; z += 3)
      if (c.isWater(x, z) && SEA_Y - terrainHeight(x, z) >= 2.2) return new THREE.Vector3(x, SEA_Y, z);
    return new THREE.Vector3(x, SEA_Y, z0 + 60);
  }

  /** One merged barge kit (hull, deck, containers, crane, tug) in local space, +Z = bow. */
  private buildBarge() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number) => {
      const g = coloured(geo.toNonIndexed(), color); g.translate(x, y, z); parts.push(g);
    };
    put(new THREE.BoxGeometry(5.2, 2.2, 15), 0x39434e, 0, 0.6, 0);            // hull
    put(new THREE.BoxGeometry(5.6, 0.5, 15.4), 0x6a3a22, 0, 1.95, 0);           // hull cap
    put(new THREE.BoxGeometry(4.6, 0.35, 12.5), 0x9aa2ab, 0, 2.3, 0.4);         // deck
    put(new THREE.BoxGeometry(3.2, 2.6, 4.6), 0x2a6fa8, -0.6, 3.6, -3.4);       // container A
    put(new THREE.BoxGeometry(3.2, 2.6, 3.4), 0xd8642a, 0.6, 3.6, 1.2);         // container B
    put(new THREE.BoxGeometry(2.2, 2.2, 3.2), 0x3f7d4e, 0, 3.4, 5.4);           // container C
    put(new THREE.BoxGeometry(2.4, 0.3, 2.4), 0x22262b, -0.6, 5.05, -3.4);      // container lids
    put(new THREE.BoxGeometry(2.4, 0.3, 1.8), 0x22262b, 0.6, 5.05, 1.2);
    put(new THREE.CylinderGeometry(0.35, 0.45, 5.2, 6), 0x15181c, 0, 4.8, -6.4); // crane mast
    put(new THREE.BoxGeometry(4.6, 0.35, 0.35), 0x15181c, 0, 7.2, -6.4);        // crane jib
    put(new THREE.BoxGeometry(0.25, 1.6, 0.25), 0x15181c, 1.9, 6.3, -6.4);      // hook drop
    put(new THREE.CylinderGeometry(0.3, 0.3, 1.8, 6), 0xd8a020, 0, 3.2, -6.4);  // winch
    put(new THREE.BoxGeometry(2.6, 1.4, 2.2), 0xc8372b, 0, 3.1, 6.6);            // tug cabin
    put(new THREE.BoxGeometry(2.8, 0.5, 2.6), 0x15181c, 0, 4.05, 6.6);          // tug roof
    put(new THREE.BoxGeometry(0.5, 0.9, 0.5), 0x15181c, -0.8, 3.6, 6.6);         // exhausts
    put(new THREE.BoxGeometry(0.5, 0.9, 0.5), 0x15181c, 0.8, 3.6, 6.6);
    put(new THREE.BoxGeometry(4.4, 0.35, 0.35), 0xffd23f, 0, 1.1, 7.6);         // bow stripe
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.25 }));
    mesh.name = 'barge-kit'; mesh.castShadow = false; mesh.receiveShadow = true;
    this.barge.add(mesh);
  }

  private buildCable(): THREE.Mesh {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 1, 6), mats.basic({ color: 0x111111 }));
    m.visible = false; m.castShadow = false; m.frustumCulled = false;
    m.userData.noBatch = true;
    return m;
  }

  private playerBoat(): { x: number; y: number; z: number } | null {
    const b = (this.game as any).boating ?? (this.game as any).boats?.active;
    if (b && typeof b.position?.x === 'number') return b.position;
    return null;
  }

  private inBoat(): boolean {
    if (this.game.player.vehicle) return false;
    return this.playerBoat() != null;
  }

  private start() {
    if (this.active || this.disposed || this.game.dead || !this.open()) return;
    if (!this.inBoat()) { this.game.hud.toast('BARGE CUTOFF', 'Get in a boat first'); return; }
    this.active = true; this.phase = 'chase'; this.left = TOTAL_S; this.hooked = 0; this.nextPayAt = 15;
    this.acc = 0; this.guardCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'barge-cutoff', text: 'Hook the barge tow, then outrun the coast guard for 60 s' });
    this.game.hud.toast('BARGE CUTOFF', 'Chase the blipped barge - hook its tow line');
    try { this.game.wanted?.addHeat(20); } catch { /* optional */ }
  }

  private hook() {
    if (!this.active || this.phase !== 'chase') return;
    this.phase = 'hooked'; this.hooked = 0; this.nextPayAt = 15; this.hookCount++;
    this.spawnGuards();
    this.game.hud.toast('TOW HOOKED!', 'Outrun the coast guard for 60 s - stay in your boat');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnGuards() {
    const def = BOAT_DEFS.find((d) => d.id === 'speed-h') ?? BOAT_DEFS[0];
    for (let i = 0; i < 2; i++) {
      try {
        const side = i === 0 ? 1 : -1;
        const pos = new THREE.Vector3(this.bargePos.x + side * 22, SEA_Y, this.bargePos.z - 16);
        const b = new Boat(this.game, def, pos, this.bargeYaw);
        b.moored = false; b.driver = 'ai'; b.reset();
        this.guards.push(b);
      } catch (e) { console.warn('barge guard spawn failed', e); }
    }
  }

  /** Lose the tow: 10 s of hooked progress (and overall time) and +50 heat. */
  private unhook(why: string) {
    if (this.phase !== 'hooked') return;
    this.phase = 'chase';
    this.hooked = Math.max(0, this.hooked - 10);
    this.nextPayAt = Math.max(15, this.hooked + 15);
    this.game.hud.toast('TOW LOST', `${why} -10 s, heat rising`);
    try { this.game.wanted?.addHeat(50); } catch { /* optional */ }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.45 }); } catch { /* optional */ }
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.phase = 'done';
    for (const g of this.guards) { try { g.driver = null; g.input.throttle = 0; g.input.steer = 0; g.input.brake = true; g.dispose(); } catch { /* gone */ } }
    this.guards = [];
    this.cable.visible = false;
    if (won) {
      this.cutoffs++;
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'barge cutoff' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'barge-cutoff', text: 'Barge tow stolen' });
      this.game.hud.toast('TOW STOLEN!', `${why} - +${PAY.big} dollars`);
      try { this.game.wanted?.addHeat(-50); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'barge-cutoff', text: why });
      this.game.hud.toast('CUTOFF OVER', why);
    }
    this.setHud('');
    this.phase = 'idle';
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  fixedUpdate(dt: number) {
    if (!this.active || this.phase !== 'hooked' || this.disposed) return;
    const target = this.playerBoat() ?? this.game.player.position;
    for (const b of this.guards) {
      if (!b || b.wreck) continue;
      const dx = target.x - b.position.x, dz = target.z - b.position.z;
      const err = Math.atan2(Math.sin(Math.atan2(dx, dz) - b.yaw), Math.cos(Math.atan2(dx, dz) - b.yaw));
      const ax = b.position.x + Math.sin(b.yaw) * 45, az = b.position.z + Math.cos(b.yaw) * 45;
      let steer = THREE.MathUtils.clamp(-err * 1.6, -1, 1);
      let thr = Math.abs(err) > 1 ? 0.3 : GUARD_SPEED + 0.25;
      if (!this.game.city.isWater(ax, az) || SEA_Y - terrainHeight(ax, az) < 1.5) { steer = 1; thr = Math.min(thr, 0.3); }
      b.input.steer = steer; b.input.throttle = thr; b.input.brake = false; b.input.boost = false;
      b.fixedUpdate(dt, this.game.time);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const g = this.game, cam = g.gfx.camera.position;
    const near = Math.hypot(cam.x - this.bargePos.x, cam.z - this.bargePos.z) < NEAR;
    this.group.visible = near || this.active;
    if (!near && !this.active) { this.setHud(''); return; }

    // Barge ploughs slowly on, turning away from land.
    const fx = this.bargePos.x + Math.sin(this.bargeYaw) * 34, fz = this.bargePos.z + Math.cos(this.bargeYaw) * 34;
    if (!g.city.isWater(fx, fz) || SEA_Y - terrainHeight(fx, fz) < 1.2) this.bargeYaw += Math.PI / 2;
    this.bargePos.x += Math.sin(this.bargeYaw) * BARGE_SPEED * dt;
    this.bargePos.z += Math.cos(this.bargeYaw) * BARGE_SPEED * dt;
    this.bargePos.y = waterLevelAt(this.bargePos.x, this.bargePos.z);
    this.barge.position.set(this.bargePos.x, this.bargePos.y, this.bargePos.z);
    this.barge.rotation.set(Math.sin(g.time * 0.8) * 0.012, this.bargeYaw, Math.sin(g.time * 0.6 + 1) * 0.01);
    this.ring.set(this.bargePos.x, this.bargePos.y + 0.15, this.bargePos.z, 6 + Math.sin(g.time * 2.5) * 0.6);
    this.ring.setVisible(near);

    if (!this.active) {
      this.blip.x = this.bargePos.x; this.blip.z = this.bargePos.z;
      this.blip.color = this.open() ? '#ff8a2e' : '#8a8f96'; this.blip.size = 9;
      g.frameBlips.push(this.blip);
      const pb = this.playerBoat();
      if (this.open() && !g.dead && pb && !g.player.vehicle && Math.hypot(pb.x - CX, pb.z - CZ) < 120) {
        (g as any).interact?.offer({
          id: 'barge-cutoff-start', x: pb.x, y: 1.2, z: pb.z, r: 8, priority: 5,
          label: `Start barge cutoff - hook the tow, outrun the guard, finish pays ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud(this.open()
        ? `BARGE CUTOFF - chase the orange blip, hook the tow, outrun the guard 60 s - finish ${PAY.big} dollars${this.cutoffs ? ` - ${this.cutoffs} tow${this.cutoffs > 1 ? 's' : ''} stolen` : ''}`
        : `BARGE CUTOFF CLOSED - back ${OPEN_H}:00-${CLOSE_H}:00`);
      return;
    }

    this.left -= dt;
    if (this.left <= 0) { this.end(false, 'The cutoff window closed'); return; }
    if (g.dead) { this.end(false, 'You went down mid-cutoff'); return; }
    const pb = this.playerBoat();
    this.blip.x = this.bargePos.x; this.blip.z = this.bargePos.z;
    this.blip.color = this.phase === 'hooked' ? '#3cdc5a' : '#ff8a2e'; this.blip.size = 10;
    g.frameBlips.push(this.blip);

    if (this.phase === 'chase') {
      if (!pb) { this.end(false, 'You left your boat'); return; }
      const d = Math.hypot(pb.x - this.bargePos.x, pb.z - this.bargePos.z);
      if (d < HOOK_R) {
        (g as any).interact?.offer({
          id: 'barge-cutoff-hook', x: this.bargePos.x, y: 1.2, z: this.bargePos.z, r: HOOK_R + 1, priority: 8, hold: 2,
          label: 'Hold to hook the tow line', act: () => this.hook(),
        });
      }
      this.setHud(`CUTOFF - ${Math.ceil(this.left)}s left - get within ${HOOK_R} m of the barge and hold to hook`);
      return;
    }

    // Hooked: tow line, 1 Hz ram / tow-break check, 15 s trickle, 60 s win.
    for (const b of this.guards) if (b && !b.wreck) b.syncMesh(dt);
    this.drawCable(pb);
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      if (!pb || g.player.vehicle) { this.unhook('You left your boat'); return; }
      if (Math.hypot(pb.x - this.bargePos.x, pb.z - this.bargePos.z) > TOW_BREAK_R) { this.unhook('The tow snapped'); return; }
      if (this.game.time > this.guardCd) {
        for (const b of this.guards) {
          if (b && !b.wreck && Math.hypot(b.position.x - pb.x, b.position.z - pb.z) < 6.5) {
            this.guardCd = this.game.time + 4; this.unhook('A guard boat rammed you'); return;
          }
        }
      }
    }
    this.hooked += dt;
    if (this.hooked >= this.nextPayAt) {
      this.nextPayAt += 15;
      g.bus.emit('cash', { amount: PAY.petty, reason: 'barge tow held' });
      g.hud.toast('TOW HOLDING', `+${PAY.petty} dollars - ${Math.ceil(HOOK_S - this.hooked)}s to steal the tow`);
    }
    if (this.hooked >= HOOK_S) { this.end(true, 'Sixty seconds hooked - the tow is yours'); return; }
    this.setHud(`TOW HOOKED ${Math.floor(this.hooked)}/${HOOK_S}s - ${Math.ceil(this.left)}s left - stay hooked, dodge the guard boats`);
    if (!pb) this.cable.visible = false;
  }

  private drawCable(pb: { x: number; y: number; z: number } | null) {
    if (!pb) { this.cable.visible = false; return; }
    // Stern world pos from barge yaw (matrixWorld may be stale mid-frame).
    const sy = Math.sin(this.bargeYaw), cy = Math.cos(this.bargeYaw);
    _a.set(this.bargePos.x + sy * -7.6, this.bargePos.y + 1.4, this.bargePos.z + cy * -7.6);
    _b.set(pb.x, pb.y + 0.8, pb.z);
    const len = _a.distanceTo(_b);
    if (len < 1) { this.cable.visible = false; return; }
    // World direction -> barge-local direction (inverse Y rotation).
    _d.copy(_b).sub(_a).normalize();
    const lx = cy * _d.x - sy * _d.z, lz = sy * _d.x + cy * _d.z;
    _d.set(lx, _d.y, lz);
    this.cable.visible = true;
    this.cable.position.set(0, 1.4, -7.6).addScaledVector(_d, len / 2);
    this.cable.scale.set(1, len, 1);
    this.cable.quaternion.setFromUnitVectors(UP, _d);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const b of this.guards) { try { b.dispose(); } catch { /* gone */ } }
    this.guards = [];
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).bargeCutoff;
  }
}

const UP = new THREE.Vector3(0, 1, 0);
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3();
