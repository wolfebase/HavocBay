/**
 * S2044 - Cape Lens Heist. The alarm is light: taking the lens dims the
 * lighthouse beam, and every keeper who spots you relights it. Steal in the
 * dark the lens itself creates, slip past the keepers, carry the lens to the
 * jetty in 4 minutes for PAY.heist. Hours 22:00-03:00, on foot. A relit beam
 * costs 10 s, a keeper spot adds 20 heat.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 1290, CZ = 780;
const TOWER_X = 1302, TOWER_Z = 780;
const LENS_X = 1296, LENS_Z = 780;
const JETTY_X = 1290, JETTY_Z = 852;
const ROUND_T = 240, PENALTY = 10, HEAT_SPOT = 20, RELIGHT_T = 10;
const NEAR2 = 300 * 300;
const OPEN_H = 22, CLOSE_H = 3;
const BEAM_LEN = 55, BEAM_HALF = 0.13;
const KEEP_VIEW = 14, KEEP_HALF = 0.55;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, ry: number, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  n.rotateY(ry); n.translate(x, y, z);
  return tint(n, hex);
}

interface Keeper {
  model: CharacterModel | null;
  ax: number; az: number; bx: number; bz: number;
  t: number; speed: number; x: number; z: number; yaw: number;
  cd: number; alert: number;
}

export class CapeLensHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private beam!: InstBatch;
  private lensRing!: InstHandle;
  private jettyRing!: InstHandle;
  private lensMesh!: THREE.Mesh;
  private lensMat = mats.unique({ color: 0xfff2a0, emissive: 0xffe27a, emissiveIntensity: 1.6 });
  private keepers: Keeper[] = [];
  private disposed = false;
  private gy = 0;
  private phase: 'idle' | 'carrying' = 'idle';
  private timeLeft = 0;
  private beamYaw = 0;
  private relitUntil = -1;          // game.time when a relit beam goes dark again
  private sweepCd = 0;
  private checkAcc = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: LENS_X, z: LENS_Z, color: '#ffd23f', size: 9 };
  private heists = 0;

  constructor(private game: Game) {
    (game as any).capeLensHeist = this;
    this.gy = this.ground(CX, CZ);
    this.group.name = 'cape-lens-heist';
    this.group.userData.hero = true;
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try { this.heists = Number(JSON.parse(localStorage.getItem('havocbay-cape-lens-heist') ?? '{}').heists) || 0; } catch { /* first run */ }
    game.bus.on('playerDied', () => { if (!this.disposed && this.phase === 'carrying') this.end(false); });
  }

  private ground(x: number, z: number): number {
    try { const y = (this.game as any).city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }

  private build() {
    const gy = this.gy;
    props.add(this.group, 'stall', { x: 1282, y: gy, z: 772, rotY: 0.35, text: 'LENS KEEPER', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: 1294, y: gy, z: 774, color: 0xffd27a });
    props.add(this.group, 'neon', { x: TOWER_X, y: gy + 5.2, z: 773.5, rotY: -Math.PI / 2, text: 'LENS', color: 0xffd23f });
    props.add(this.group, 'crates', { x: 1298, y: gy, z: 788, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: 1286, y: gy, z: 788, rotY: -0.2 });
    props.add(this.group, 'cones', { x: 1290, y: gy, z: 766, rotY: 0.2 });

    // Lighthouse tower, gallery, lamp room and jetty - one merged mesh.
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      parts.push(part(new THREE.CylinderGeometry(1.55, 2.3, 4.5, 12), TOWER_X, gy + 2.25 + i * 4.5, TOWER_Z, 0, i % 2 ? 0xd8322a : 0xf2ead8));
    }
    parts.push(part(new THREE.CylinderGeometry(2.4, 2.4, 0.6, 14), TOWER_X, gy + 18.3, TOWER_Z, 0, 0x3a3f46));
    parts.push(part(new THREE.CylinderGeometry(1.35, 1.35, 2.6, 10), TOWER_X, gy + 19.9, TOWER_Z, 0, 0x2b3036));
    parts.push(part(new THREE.ConeGeometry(1.9, 1.8, 10), TOWER_X, gy + 22.1, TOWER_Z, 0, 0xd8322a));
    parts.push(part(new THREE.BoxGeometry(2.6, 1.2, 2.6), LENS_X, gy + 0.6, LENS_Z, 0, 0x4a4238)); // lens post plinth
    parts.push(part(new THREE.BoxGeometry(0.5, 1.4, 0.5), LENS_X, gy + 1.9, LENS_Z, 0, 0x6b6257));
    for (let i = 0; i < 7; i++) { // jetty planks, south from the headland
      parts.push(part(new THREE.BoxGeometry(4.4, 0.35, 2.2), JETTY_X, gy + 0.35, 826 + i * 4.4, 0, 0x8a6a40));
    }
    parts.push(part(new THREE.BoxGeometry(0.4, 1.1, 0.4), JETTY_X - 2, gy + 0.9, JETTY_Z - 2, 0, 0x5b4a38));
    parts.push(part(new THREE.BoxGeometry(0.4, 1.1, 0.4), JETTY_X + 2, gy + 0.9, JETTY_Z - 2, 0, 0x5b4a38));
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.25 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }

    // The lens itself: a glowing orb on the post, hidden once carried.
    this.lensMesh = new THREE.Mesh(new THREE.SphereGeometry(0.55, 14, 10), this.lensMat);
    this.lensMesh.position.set(LENS_X, gy + 2.9, LENS_Z);
    this.lensMesh.castShadow = false;
    this.group.add(this.lensMesh);

    // One beam batch: a single sweep cone from the lamp room.
    this.beam = inst.batch('beam', 1, { owner: this.group, color: 0xfff2a0 });
    this.lensRing = inst.add('ring', { x: LENS_X, y: gy + 0.12, z: LENS_Z, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.jettyRing = inst.add('ring', { x: JETTY_X, y: gy + 0.12, z: JETTY_Z, scale: 2.6, color: 0x35e0ff, owner: this.group });
    this.jettyRing.setVisible(false);

    // Six local keepers on back-and-forth patrols (game.pedestrians is for
    // city traffic; these are this headland's own staff).
    const routes: [number, number, number, number][] = [
      [1278, 768, 1308, 768], [1278, 792, 1308, 792],
      [1280, 764, 1280, 796], [1306, 764, 1306, 796],
      [1292, 762, 1292, 798], [1276, 780, 1310, 780],
    ];
    for (let i = 0; i < routes.length; i++) {
      const [ax, az, bx, bz] = routes[i];
      const k: Keeper = { model: null, ax, az, bx, bz, t: (i % 3) * 0.33, speed: 1.5 + (i % 3) * 0.35, x: ax, z: az, yaw: 0, cd: 0, alert: 0 };
      try {
        const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
        m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.07));
        m.object.position.set(ax, this.ground(ax, az), az);
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.group.add(m.object);
        k.model = m;
      } catch { /* patrols alone still play */ }
      this.keepers.push(k);
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H || h < CLOSE_H; }
  private beamDark(): boolean { return this.phase === 'carrying' && this.game.time >= this.relitUntil; }
  busy(): boolean { return this.phase === 'carrying'; }

  start() { if (this.phase === 'idle') this.startHeist(true); }
  stop() { this.end(false); }
  cancel() { this.end(false); }

  private startHeist(force = false) {
    if (this.phase !== 'idle' || this.game.dead || this.game.player.vehicle) return;
    if (!force && !this.open()) { this.game.hud.toast('CAPE LIGHT', `Lens heists run ${OPEN_H}:00 - ${CLOSE_H}:00`); return; }
    this.phase = 'carrying';
    this.timeLeft = ROUND_T;
    this.relitUntil = -1;
    this.sweepCd = 0;
    this.lensMesh.visible = false;
    this.jettyRing.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'cape-lens-heist', text: 'Take the lens - reach the jetty in 4 minutes, keep the beam dark' });
    this.game.hud.toast('LENS TAKEN', 'The beam is dark - reach the jetty, stay out of keeper sight');
    this.say('/assets/audio/kenney-interface-sounds/bong_001.ogg');
    try { const ms = (this.game as any).missions; if (ms && typeof ms.bark === 'function') ms.bark('vex', 'Lens is dark. Jetty, now - keep it dark.'); } catch { /* no missions system */ }
  }

  private end(ok: boolean) {
    if (this.phase !== 'carrying') return;
    this.phase = 'idle';
    this.relitUntil = -1;
    this.lensMesh.visible = true;
    this.jettyRing.setVisible(false);
    this.setHud('');
    if (ok) {
      this.heists++;
      try { localStorage.setItem('havocbay-cape-lens-heist', JSON.stringify({ heists: this.heists })); } catch { /* private */ }
      this.game.bus.emit('mission', { kind: 'pass', id: 'cape-lens-heist' });
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'cape lens heist' });
      this.game.hud.toast('LENS DELIVERED', `+${PAY.heist} dollars - the light stays dark for you`);
      this.say('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'cape-lens-heist' });
      this.game.hud.toast('LENS LOST', 'The keepers reset the lamp - the beam burns bright again');
    }
  }

  private relight(k: Keeper) {
    if (this.game.time < this.relitUntil - RELIGHT_T + 0.5) { /* already relit */ }
    this.relitUntil = this.game.time + RELIGHT_T;
    k.cd = 5;
    try { const w = (this.game as any).wanted ?? this.game.wanted; if (w && typeof w.addHeat === 'function') w.addHeat(HEAT_SPOT); } catch { /* heat optional */ }
    this.game.hud.toast('SPOTTED BY A KEEPER', `Beam relit for ${RELIGHT_T} s - +${HEAT_SPOT} heat`);
    this.say('/assets/audio/kenney-interface-sounds/error_001.ogg');
  }

  private penalty(big: string, small: string) {
    this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
    this.game.hud.toast(big, small);
    this.say('/assets/audio/kenney-interface-sounds/error_001.ogg');
  }

  private say(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5 }); } catch { /* no audio */ }
  }

  /** 10 Hz: keeper sight cones and the lit sweep - only near the headland. */
  private check10Hz() {
    if (this.phase !== 'carrying') return;
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 110 * 110) return;
    // Keeper cones: in range, in front of the keeper, no wall test needed
    // (the headland is open ground, and the beam itself is the alarm).
    for (const k of this.keepers) {
      if (k.cd > 0) continue;
      const dx = p.x - k.x, dz = p.z - k.z;
      if (dx * dx + dz * dz > KEEP_VIEW * KEEP_VIEW) continue;
      const off = Math.atan2(dx, dz) - k.yaw;
      if (Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < KEEP_HALF) this.relight(k);
    }
    // Lit sweep: only while the beam is relit, never in the dark the lens makes.
    if (!this.beamDark() && this.sweepCd <= 0) {
      const dx = p.x - TOWER_X, dz = p.z - TOWER_Z;
      const dist = Math.hypot(dx, dz);
      if (dist > 8 && dist < BEAM_LEN) {
        const off = Math.atan2(dx, dz) - this.beamYaw;
        if (Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < BEAM_HALF) {
          this.sweepCd = 3;
          this.penalty('IN THE LIT SWEEP', `Caught in the beam - ${PENALTY} s lost`);
        }
      }
    }
  }

  private stepKeepers(d: number) {
    for (const k of this.keepers) {
      if (k.cd > 0) k.cd -= d;
      if (k.alert > 0) k.alert -= d;
      k.t += (d * k.speed) / Math.hypot(k.bx - k.ax, k.bz - k.az);
      if (k.t > 1) { k.t = 1; }
      if (k.t >= 1 && k.speed > 0) { // flip at the end of the route
        const ax = k.ax; k.ax = k.bx; k.bx = ax;
        const az = k.az; k.az = k.bz; k.bz = az;
        k.t = 0;
      }
      const nx = k.ax + (k.bx - k.ax) * k.t;
      const nz = k.az + (k.bz - k.az) * k.t;
      const dx = nx - k.x, dz = nz - k.z;
      const moving = dx * dx + dz * dz > 0.0001;
      if (moving) k.yaw = Math.atan2(dx, dz);
      k.x = nx; k.z = nz;
      if (k.model) {
        const mo = k.model.object;
        mo.position.set(k.x, this.ground(k.x, k.z), k.z);
        mo.rotation.y = k.yaw;
        if (moving) k.model.locomote(k.speed);
        k.model.update(d);
      }
    }
  }

  private setBeam() {
    if (this.beamDark()) {
      this.beam.visible = false;
      this.lensMat.emissiveIntensity = 0.15;
      return;
    }
    this.beam.visible = true;
    this.lensMat.emissiveIntensity = 1.6;
    const bright = this.phase === 'carrying'; // relit alarm sweep runs hot
    this.beamYaw += (bright ? 0.55 : 0.35) * (1 / 60);
    _e.set(Math.PI / 2 - 0.16, this.beamYaw, 0, 'YXZ');
    _q.setFromEuler(_e);
    _v.set(TOWER_X, this.gy + 20.6, TOWER_Z);
    _s.set(bright ? 7 : 5, BEAM_LEN, bright ? 7 : 5);
    _m.compose(_v, _q, _s);
    this.beam.setMatrixAt(0, _m);
    this.beam.setColorAt(0, _c.setHex(bright ? 0xffe9a0 : 0xfff2a0));
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR2;
    if (!this.group.visible) return;

    // Beam sweeps whether or not a heist is live (show spot needs light).
    this.setBeam();
    if (dx * dx + dz * dz < 120 * 120) this.stepKeepers(d);

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const nearLens = onFoot && (p.x - LENS_X) ** 2 + (p.z - LENS_Z) ** 2 < 36;
    const nearJetty = onFoot && (p.x - JETTY_X) ** 2 + (p.z - JETTY_Z) ** 2 < 16;

    if (this.phase === 'carrying') {
      this.timeLeft -= d;
      if (this.sweepCd > 0) this.sweepCd -= d;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.end(false); return; }
      if (nearJetty) { this.end(true); return; }
      this.checkAcc += d;
      if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.check10Hz(); }
      const dark = this.beamDark();
      const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
      this.setHud(dark
        ? `LENS ${mins}:${String(secs).padStart(2, '0')} - BEAM DARK - jetty south`
        : `LENS ${mins}:${String(secs).padStart(2, '0')} - BEAM RELIT ${Math.ceil(this.relitUntil - this.game.time)}s - hide`);
      this.blip.x = JETTY_X; this.blip.z = JETTY_Z;
      this.game.frameBlips.push(this.blip);
    } else {
      this.setHud(nearLens ? (this.open() ? `LENS - take it, reach the jetty, ${PAY.heist} dollars` : `Opens ${OPEN_H}:00 - ${CLOSE_H}:00`) : '');
      if (nearLens && this.open()) this.game.frameBlips.push(this.blip);
    }

    const it = (this.game as any).interact;
    if (!it || typeof it.offer !== 'function' || !onFoot) return;
    if (this.phase === 'idle' && nearLens) {
      it.offer({
        id: 'cape-lens-heist-take', x: LENS_X, y: this.gy + 1, z: LENS_Z, r: 6, priority: 3, hold: 1.5,
        label: this.open() ? `Take the lens - ${ROUND_T / 60} min, ${PAY.heist} dollars` : `Opens ${OPEN_H}:00 - ${CLOSE_H}:00`,
        act: () => this.startHeist(),
      });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.phase === 'carrying', visible: this.group.visible,
      phase: this.phase, beamDark: this.beamDark(), timeLeft: Math.round(this.timeLeft),
      keepers: this.keepers.length,
      pedCount: (() => { try { return (this.game as any).pedestrians?.peds?.length ?? 0; } catch { return 0; } })(),
      wantedLevel: (() => { try { return (this.game as any).wanted?.level ?? this.game.wanted?.level ?? 0; } catch { return 0; } })(),
      open: this.open(), gy: this.gy, heists: this.heists,
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.phase = 'idle';
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.beam?.dispose();
    this.lensRing?.remove();
    this.jettyRing?.remove();
    this.lensMat.dispose();
    this.hud?.remove();
    delete (this.game as any).capeLensHeist;
  }
}
