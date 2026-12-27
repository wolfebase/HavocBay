/**
 * S2155 - Foghorn Relay Heist: sound the horn, run the fog.
 * A horn is also a signal: sounding it masks your boat on the radar, but it
 * draws the patrol boat to the sound you left behind. So you sound, move, and
 * let the patrol chase the old position while you shift a crate. Four crates
 * in 5 minutes pays PAY.heist. A patrol chase costs 10 s; a silent (unmasked)
 * move costs 10 s. 18:00-23:00, east shore at (1020, 820), water to the
 * south (+z). One patrol boat, one crate batch (R3), one blip, patrol check
 * 1 Hz only during a heist, camera > 300 m returns early.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { waterLevelAt, bestYaw } from '../entities/Boat';

const CX = 1020, CZ = 820;
const NEAR = 300;
const OPEN_H = 18, CLOSE_H = 23;
const TOTAL_S = 300, CRATES_N = 4, PENALTY = 10;
const MASK_S = 6, CHASE_R = 12, CHASE_CD = 6;

const _v = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class FoghornRelayHeist implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private boat = new THREE.Group();
  private boatPos = new THREE.Vector3(CX, -0.6, CZ + 80);
  private boatYaw = 0;
  private patrolTarget = new THREE.Vector3(CX, -0.6, CZ + 80);
  private ring!: InstHandle;
  private beam!: InstHandle;
  private crates!: InstBatch;
  private hornRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#7fd4ff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = 0;
  private moved = 0;
  private maskLeft = 0;
  private pollT = 0;
  private chaseCd = 0;
  private heists = 0;
  private hornPulse = 0;
  private groundY = 4.4;
  private waterZ = CZ + 80;
  private drops: { x: number; z: number }[] = [];
  private hornPos = new THREE.Vector3(1030, 0, CZ);
  private stallPos = new THREE.Vector3(CX, 0, CZ);

  constructor(private game: Game) {
    (game as any).foghornRelayHeist = this;
    this.group.name = 'foghorn-relay-heist';
    this.boat.name = 'foghorn-patrol-boat';
    this.group.add(this.boat);
    game.gfx.scene.add(this.group);
    try {
      this.groundY = game.city.heightAt(CX, CZ);
      this.waterZ = this.findWaterZ();
      this.hornPos.y = game.city.heightAt(this.hornPos.x, this.hornPos.z);
      this.stallPos.y = this.groundY;
    } catch { /* fall back to (1020, 820) / 4.4 */ }
    this.buildShore();
    this.buildBoat();
    this.resetCrates();
    this.ring = inst.add('ring', { x: this.stallPos.x, y: this.groundY + 0.1, z: this.stallPos.z, scale: 4, color: 0x7fd4ff, owner: this.group });
    this.beam = inst.add('beam', { x: this.hornPos.x, y: this.hornPos.y, z: this.hornPos.z, sx: 1.1, sy: 20, sz: 1.1, color: 0x7fd4ff, owner: this.group });
    this.hornRing = inst.add('ring', { x: this.hornPos.x, y: this.hornPos.y + 0.15, z: this.hornPos.z, scale: 2, color: 0xffd23f, owner: this.group });
    this.hornRing.setVisible(false);
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfe9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down in the fog'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'foghorn-relay', name: 'FOGHORN', glyph: 'F', bg: '#155e75',
        rows: () => [
          { t: 'Foghorn Relay Heist', s: this.active ? `Crate ${this.moved + 1}/4 - ${Math.ceil(this.left)}s left` : `18:00-23:00 at the FOG stall - 4 crates, finish pays ${PAY.heist} dollars`, c: '#7fd4ff' },
          { t: 'Start a heist', s: this.active ? 'Heist live' : 'Sound the horn, run the fog', act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, moved: this.moved, timeLeft: Math.max(0, Math.ceil(this.left)), masked: this.maskLeft > 0, foggy: this.foggy(), open: this.open(), heists: this.heists, x: this.boatPos.x, z: this.boatPos.z };
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private foggy(): boolean {
    const w = (this.game as any).weather;
    if (!w) return false;
    const n = typeof w.name === 'string' ? w.name.toLowerCase() : '';
    return n.includes('fog') || n.includes('mist') || (typeof w.cur?.fog === 'number' && w.cur.fog > 0.3);
  }

  private raining(): boolean {
    const w = (this.game as any).weather;
    if (!w) return false;
    return w.raining === true || w.name === 'rain' || w.name === 'storm' || (typeof w.cur?.rain === 'number' && w.cur.rain > 0.3);
  }

  private ground(x: number, z: number): number { try { return this.game.city.heightAt(x, z); } catch { return this.groundY; } }

  private findWaterZ(): number {
    try {
      for (let z = CZ + 10; z < CZ + 200; z += 3)
        if (this.game.city.isWater(CX, z) && this.game.city.waterLevel(CX, z) !== null) return z;
    } catch { /* fall back */ }
    return CZ + 80;
  }

  private dry(x: number, z: number): boolean { try { return !this.game.city.isWater(x, z); } catch { return true; } }

  private buildShore() {
    try {
      props.add(this.group, 'stall', { x: CX - 4, y: this.ground(CX - 4, CZ), z: CZ, rotY: 0.12, text: 'FOGHORN RELAY', color: 0x35e0ff });
      props.add(this.group, 'lamp', { x: CX + 5, y: this.ground(CX + 5, CZ), z: CZ + 3, color: 0xffd23f });
      props.add(this.group, 'neon', { x: CX + 10, y: this.ground(CX + 10, CZ) + 3.4, z: CZ, rotY: -0.15, text: 'FOG', color: 0x35e0ff });
      props.add(this.group, 'crates', { x: CX - 9, y: this.ground(CX - 9, CZ), z: CZ + 2, rotY: 0.3, color: 0x8a6a40 });
      props.add(this.group, 'barrels', { x: CX + 2, y: this.ground(CX + 2, CZ + 6), z: CZ + 6, rotY: 0.5, color: 0xd8642a });
    } catch { /* props optional - the merged horn post below still shows */ }
    // Foghorn post: mast + horn bell + light, merged, at the show-spot look target.
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number) => {
      const g = coloured(geo.toNonIndexed(), color); g.translate(x, y, z); parts.push(g);
    };
    const hy = this.hornPos.y;
    put(new THREE.BoxGeometry(0.4, 3.6, 0.4), 0x6a3a22, this.hornPos.x, hy + 1.8, this.hornPos.z);
    put(new THREE.CylinderGeometry(0.55, 0.3, 1.1, 8), 0xd8642a, this.hornPos.x, hy + 3.9, this.hornPos.z);
    put(new THREE.BoxGeometry(1.6, 0.18, 0.18), 0xffd23f, this.hornPos.x, hy + 4.6, this.hornPos.z);
    put(new THREE.BoxGeometry(0.9, 0.9, 0.9), 0x27313d, this.hornPos.x + 1.1, hy + 0.45, this.hornPos.z);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    // Four drop points stepping south toward the waterline, kept on dry ground.
    this.drops.length = 0;
    for (let i = 0; i < CRATES_N; i++) {
      let z = CZ + 8 + i * 8;
      while (!this.dry(CX + (i % 2 ? 6 : -6), z) && z > CZ) z -= 6;
      this.drops.push({ x: CX + (i % 2 ? 6 : -6), z });
    }
  }

  private buildBoat() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number) => {
      const g = coloured(geo.toNonIndexed(), color); g.translate(x, y, z); parts.push(g);
    };
    put(new THREE.BoxGeometry(3.4, 1.6, 10.2), 0x1d2733, 0, 0.5, 0);
    put(new THREE.BoxGeometry(3.7, 0.4, 10.6), 0x6a3a22, 0, 1.55, 0);
    put(new THREE.BoxGeometry(2.4, 0.35, 8.0), 0x9aa2ab, 0, 1.85, 0.3);
    put(new THREE.BoxGeometry(2.4, 2.0, 3.2), 0x27313d, 0, 2.85, 3.2);
    put(new THREE.BoxGeometry(2.6, 0.3, 3.5), 0x11161c, 0, 4.0, 3.2);
    put(new THREE.BoxGeometry(0.2, 0.2, 1.5), 0xff4444, 0, 3.1, 4.95);
    put(new THREE.CylinderGeometry(0.13, 0.13, 6.6, 6), 0x15181c, -1.0, 4.7, 2.6);
    put(new THREE.BoxGeometry(3.2, 0.14, 0.14), 0xff4444, 0, 6.7, 2.6);
    put(new THREE.CylinderGeometry(0.32, 0.45, 1.1, 6), 0xff4444, 1.0, 2.4, -4.4);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.25 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.boat.add(mesh);
    }
    this.boatPos.set(CX, waterLevelAt(CX, this.waterZ), this.waterZ);
    this.patrolTarget.copy(this.boatPos);
    this.boatYaw = bestYaw(this.boatPos.x, this.boatPos.z);
  }

  private cratePos(i: number): { x: number; y: number; z: number } {
    if (i < this.moved && this.drops[i]) return { x: this.drops[i].x, y: this.ground(this.drops[i].x, this.drops[i].z) + 0.6, z: this.drops[i].z };
    const sx = this.stallPos.x - 6 + i * 2.4;
    return { x: sx, y: this.ground(sx, this.stallPos.z + 2) + 0.6, z: this.stallPos.z + 2 };
  }

  private resetCrates() {
    if (this.crates) { this.crates.dispose(); }
    this.crates = inst.batch(prop('crateUnit'), CRATES_N, { owner: this.group, base: new THREE.Matrix4().makeScale(1.6, 1.1, 1.2), color: 0x8a6a40 });
    for (let i = 0; i < CRATES_N; i++) this.placeCrate(i);
  }

  private placeCrate(i: number) {
    const p = this.cratePos(i);
    _m.makeRotationY(i * 0.18);
    _m.setPosition(p.x, p.y, p.z);
    this.crates.setMatrixAt(i, _m);
    this.crates.setColorAt(i, _c.setHex(i < this.moved ? 0x3cdc5a : 0x8a6a40));
  }

  private effPos(out: THREE.Vector3): THREE.Vector3 {
    const b = (this.game as any).boating ?? (this.game as any).boats?.active;
    if (b && typeof b.position?.x === 'number' && !this.game.player.vehicle) out.set(b.position.x, b.position.y, b.position.z);
    else out.copy(this.game.player.position);
    return out;
  }

  private start() {
    if (this.active || this.disposed || this.game.dead || !this.open()) return;
    this.active = true; this.left = TOTAL_S; this.moved = 0; this.maskLeft = 0;
    this.pollT = 0; this.chaseCd = 0; this.hornPulse = 0;
    this.resetCrates();
    this.boatPos.set(CX, waterLevelAt(CX, this.waterZ), this.waterZ);
    this.patrolTarget.copy(this.boatPos);
    this.game.bus.emit('mission', { kind: 'start', id: 'foghorn-relay-heist', text: 'Sound the horn, move while the patrol chases the sound' });
    this.game.bus.emit('crime', { kind: 'foghorn-relay', heat: 20, position: this.game.player.position.clone() });
    this.game.hud.toast('FOGHORN RELAY', `Sound the horn, then shift 4 crates - finish pays ${PAY.heist} dollars`);
    this.tryAudio('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  private tryAudio(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(this.hornPos.x, this.hornPos.y + 3, this.hornPos.z) }); } catch { /* optional */ }
  }

  private soundHorn() {
    if (!this.active) return;
    this.maskLeft = MASK_S + (this.foggy() || this.raining() ? 2 : 0);
    // The patrol chases the sound you left behind, not you.
    this.patrolTarget.set(this.hornPos.x, waterLevelAt(this.hornPos.x, this.waterZ), this.waterZ + 8);
    this.hornPulse = 1;
    this.hornRing.setVisible(true);
    this.game.hud.toast('FOGHORN!', `Patrol drawn to the horn - you are masked for ${Math.round(this.maskLeft)} s`);
    this.tryAudio('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
  }

  private moveCrate() {
    if (!this.active || this.moved >= CRATES_N) return;
    const masked = this.maskLeft > 0;
    if (!masked) {
      this.left = Math.max(0, this.left - PENALTY);
      try { this.game.wanted?.addHeat?.(15); } catch { /* optional */ }
      this.game.hud.toast(`CRATE ${this.moved + 1}/4 MOVED SILENTLY`, `Wheels heard - -${PENALTY} s. Sound the horn first next time`);
    } else {
      this.game.hud.toast(`CRATE ${this.moved + 1}/4 MOVED`, 'Masked - the patrol is chasing the old horn');
    }
    this.moved++;
    this.placeCrate(this.moved - 1);
    this.tryAudio('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.5);
    if (this.moved >= CRATES_N) this.end(true, 'All 4 crates shifted - the fog did the rest');
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (won) {
      this.heists++;
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'foghorn relay heist' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'foghorn-relay-heist', text: why });
      this.game.hud.toast('HEIST BANKED!', `${why} - +${PAY.heist} dollars`);
      try { this.game.wanted?.addHeat?.(-20); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'foghorn-relay-heist', text: why });
      this.game.hud.toast('FOGHORN HEIST OVER', why);
    }
    this.setHud('');
    this.resetCrates();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  /** 1 Hz only during a heist: patrol catch check. */
  private poll() {
    if (this.chaseCd > 0) this.chaseCd--;
    if (this.chaseCd <= 0 && this.effPos(_v).distanceTo(this.boatPos) < CHASE_R) {
      this.chaseCd = CHASE_CD;
      this.left = Math.max(0, this.left - PENALTY);
      try { this.game.wanted?.addHeat?.(30); } catch { /* optional */ }
      this.game.hud.toast('PATROL ON YOU!', `Caught near the boat - -${PENALTY} s. Sound the horn to decoy it`);
      this.tryAudio('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const g = this.game, cam = g.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = near;
    if (!near) { if (!this.active) this.setHud(''); return; }

    const bob = Math.sin(g.time * 0.9) * 0.1;
    // Patrol boat: chases the last horn (or drifts on the waterline when idle).
    const speed = this.active ? (this.foggy() || this.raining() ? 2.2 : 3.4) : 1.4;
    const dx = this.patrolTarget.x - this.boatPos.x, dz = this.patrolTarget.z - this.boatPos.z;
    const d = Math.hypot(dx, dz);
    if (d > 3) {
      this.boatPos.x += (dx / d) * speed * dt;
      this.boatPos.z += (dz / d) * speed * dt;
      this.boatYaw = Math.atan2(dx, dz);
    } else if (!this.active) {
      this.boatPos.x = CX + Math.sin(g.time * 0.05) * 14;
    }
    this.boatPos.y = waterLevelAt(this.boatPos.x, this.boatPos.z) + bob;
    this.boat.position.set(this.boatPos.x, this.boatPos.y, this.boatPos.z);
    this.boat.rotation.set(Math.sin(g.time * 0.8) * 0.01, this.boatYaw, Math.sin(g.time * 0.6 + 1) * 0.008);

    if (this.hornPulse > 0) {
      this.hornPulse -= dt * 0.8;
      this.hornRing.set(this.hornPos.x, this.hornPos.y + 0.15, this.hornPos.z, 2 + (1 - Math.max(0, this.hornPulse)) * 9);
      if (this.hornPulse <= 0) this.hornRing.setVisible(false);
    }

    if (!this.active) {
      this.blip.x = this.stallPos.x; this.blip.z = this.stallPos.z;
      this.blip.color = this.open() ? '#7fd4ff' : '#8a8f96'; this.blip.size = 10;
      g.frameBlips.push(this.blip);
      if (!this.open()) { this.setHud(`FOGHORN RELAY ${OPEN_H}:00-${CLOSE_H}:00 - sound the horn, run the fog`); return; }
      this.setHud(`FOGHORN RELAY - 4 crates, finish pays ${PAY.heist} dollars`);
      if (!g.dead && this.effPos(_v).distanceTo(this.stallPos) < 7) {
        (g as any).interact?.offer({
          id: 'foghorn-relay-start', x: this.stallPos.x, y: 1.2, z: this.stallPos.z, r: 7, priority: 6, vehicleOk: true,
          label: `Start the foghorn heist - 4 crates, finish pays ${PAY.heist} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }

    this.left -= dt;
    if (this.maskLeft > 0) this.maskLeft -= dt;
    if (this.left <= 0) { this.end(false, 'The patrol swept the shore - out of time'); return; }
    if (g.dead) { this.end(false, 'You went down in the fog'); return; }
    this.pollT += dt;
    if (this.pollT >= 1) { this.pollT = 0; this.poll(); }
    if (this.left <= 0) { this.end(false, 'The patrol swept the shore - out of time'); return; }

    const cp = this.cratePos(this.moved);
    this.blip.x = cp.x; this.blip.z = cp.z;
    this.blip.color = this.maskLeft > 0 ? '#ffd23f' : '#ff8a3a'; this.blip.size = 11;
    g.frameBlips.push(this.blip);
    const you = this.effPos(_v);
    const atHorn = Math.hypot(you.x - this.hornPos.x, you.z - this.hornPos.z) < 6;
    const atCrate = Math.hypot(you.x - cp.x, you.z - cp.z) < 5;
    if (atHorn && this.maskLeft <= 0) {
      (g as any).interact?.offer({
        id: 'foghorn-relay-horn', x: this.hornPos.x, y: 1.2, z: this.hornPos.z, r: 6, priority: 8, vehicleOk: true,
        label: 'Sound the foghorn - mask you, draw the patrol', act: () => this.soundHorn(),
      });
    }
    if (atCrate) {
      (g as any).interact?.offer({
        id: 'foghorn-relay-move', x: cp.x, y: 1.2, z: cp.z, r: 5, priority: 9, hold: 1.5, vehicleOk: true,
        label: `Move crate ${this.moved + 1}/4${this.maskLeft > 0 ? ' (masked - clean)' : ' (silent: -10 s)'}`, act: () => this.moveCrate(),
      });
    }
    const secs = Math.ceil(this.left);
    this.setHud(`FOGHORN ${this.moved}/4 crates - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left${this.maskLeft > 0 ? ` - masked ${Math.ceil(this.maskLeft)}s` : ' - sound the horn!'}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    const seen = new Set<THREE.BufferGeometry>();
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !seen.has(m.geometry)) { seen.add(m.geometry); m.geometry.dispose(); }
    });
    if (this.crates) this.crates.dispose();
    this.ring?.remove(); this.beam?.remove(); this.hornRing?.remove();
    this.hud?.remove();
    delete (this.game as any).foghornRelayHeist;
  }
}
