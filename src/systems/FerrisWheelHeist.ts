/**
 * S974 / S2658 - Ferris Wheel Gondola Heist. Builds its own merged heist wheel
 * at (300, 660), 18:00-02:00. Board at the ticket booth for a 4-minute ride:
 * 4 target gondolas in order, hold 1.5 s at each to crack its safe (PAY.petty
 * each, +25% per safe while wanted), finish for PAY.big. Each cabin hangs from
 * its rim pivot on a pendulum: the pivot rides the wheel, the cabin swings in
 * the wheel plane under gravity plus the wheel's turn, so it stays roughly
 * upright but lags and sways. A safe only accepts a grab while its cabin is
 * at the top of the wheel, and a grab while the cabin is swinging past
 * 15 degrees costs 10 s - phase, not height: climb to the next cabin and
 * wait for the swing. Swing physics and the top check run at 10 Hz while
 * climbing; visuals reuse the existing instanced cabins, no new meshes.
 * Rim speed starts 2 m/s and rises 1 m/s every minute. One blip, one merged
 * wheel, no work outside hours or beyond 500 m from the camera.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { PAY } from './Bank';

const CX = 300, CZ = 660, HUB = 24, R = 20, DECK_Y = 2;
const BOOTH = { x: 292, z: 648 };
const FAR_M = 500, DURATION = 240, HOLD_S = 1.5, BASE_SPEED = 2;
const TARGETS = [1, 3, 5, 7]; // gondola slots, in heist order
const WINDOW = 0.38; // radians either side of the top of the wheel where a safe accepts a grab
const SWING_LIMIT = 15; // degrees of cabin pendulum swing that costs 10 s
const PEND_L = 2.2; // pendulum length (rim pivot to cabin floor), metres
const PHASES = [0, 1.7, 3.4, 5.1]; // per-cabin forcing phase, so swings do not march in step

export class FerrisWheelHeist implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private wheelGroup = new THREE.Group();
  private pods: THREE.InstancedMesh | null = null;
  private safes: THREE.InstancedMesh | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff5a3c', size: 9 };
  private angle = 0;
  private phase: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private inReach = false; // cached 10 Hz check: target cabin at the top of the wheel
  private entered = false; // player teleported into the current target gondola
  private disposed = false;
  private mat = new THREE.Matrix4();
  private mat2 = new THREE.Matrix4();
  private tmp = new THREE.Color();
  private scratch = new THREE.Vector3();
  private phi = [0, 0, 0, 0]; // cabin pendulum angle from vertical, per target
  private phiVel = [0, 0, 0, 0];
  private swingAcc = 0;
  private swingDegCache = 0; // |phi| of the current target, degrees, refreshed at 10 Hz

  constructor(private game: Game) {
    (game as any).ferrisWheelHeist = this;
    this.group.name = 'ferris-wheel-heist';
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9c8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.gfx.scene.add(this.group);
  }

  private cabinPos(slot: number, out: THREE.Vector3): THREE.Vector3 {
    // Where the player stands: the hanging cabin body, swung by phi.
    const a = this.angle + (slot / 8) * Math.PI * 2;
    const p = this.phi[TARGETS.indexOf(slot)];
    out.set(CX + Math.cos(a) * R + Math.sin(p) * 1.9, HUB + Math.sin(a) * R - Math.cos(p) * 1.9, CZ + 3);
    return out;
  }
  private topDeg(slot: number): number {
    // Angular distance from the top of the wheel (theta = PI/2), degrees.
    let d = this.angle + (slot / 8) * Math.PI * 2 - Math.PI / 2;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    return Math.abs(d * 180 / Math.PI);
  }
  // 10 Hz pendulum + top-of-wheel check. Runs while climbing (and while the
  // wheel idles near the camera); between checks the cached values stand.
  private stepSwing(dt: number) {
    this.swingAcc += dt;
    if (this.swingAcc < 0.1) return;
    const step = Math.min(this.swingAcc, 0.2);
    this.swingAcc = 0;
    const omega = this.phase === 'active' ? (BASE_SPEED + Math.floor(this.elapsed / 60)) / R : 0.03;
    const grav = 9.8 / PEND_L;
    for (let i = 0; i < 4; i++) {
      const theta = this.angle + (TARGETS[i] / 8) * Math.PI * 2;
      // Gravity restores the hang; the turning wheel forces it at twice the
      // rim angle, so each cabin swings out of phase with the others.
      // Capped forcing: swing amplitude stays just over the 15 deg limit at
      // any rim speed, so a clean phase recurs inside every top window.
      const drive = 1.35 * Math.min(1, (omega / 0.1) * 0.85 + 0.15);
      const acc = -grav * Math.sin(this.phi[i]) - 0.25 * this.phiVel[i] + drive * Math.sin(2 * theta + PHASES[i]);
      this.phiVel[i] += acc * step;
      this.phi[i] += this.phiVel[i] * step;
    }
    const slot = TARGETS[this.idx];
    this.inReach = this.topDeg(slot) <= WINDOW * 180 / Math.PI;
    this.swingDegCache = Math.abs(this.phi[this.idx]) * 180 / Math.PI;
  }
  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 18 || h < 2;
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private build() {
    // A-frame supports + base, merged, static.
    const sup: THREE.BufferGeometry[] = [];
    for (const zs of [-3.2, 3.2]) for (const s of [-1, 1]) {
      const footX = s * 11, h = HUB - DECK_Y, len = Math.hypot(footX, h);
      const g = new THREE.BoxGeometry(0.8, len, 0.8);
      g.rotateZ(Math.atan2(footX, h)); g.translate(footX / 2, h / 2, zs);
      sup.push(g);
    }
    const base = new THREE.BoxGeometry(16, 0.6, 10); base.translate(CX, DECK_Y - 0.3, CZ + 3);
    sup.push(base);
    const supGeo = mergeGeometries(sup, false);
    if (supGeo) { this.geos.push(supGeo); const m = new THREE.Mesh(supGeo, mats.std({ color: 0x3a5a8a, roughness: 0.5, metalness: 0.5 })); m.position.set(CX, DECK_Y, CZ + 3); m.castShadow = false; this.group.add(m); }
    // Rotating wheel: rim, inner ring, spokes, hub - one merged mesh.
    const parts: THREE.BufferGeometry[] = [];
    parts.push(new THREE.TorusGeometry(R, 0.35, 8, 56));
    const inner = new THREE.TorusGeometry(R * 0.55, 0.18, 6, 40); parts.push(inner);
    for (let i = 0; i < 8; i++) {
      const g = new THREE.BoxGeometry(0.18, R, 0.18); g.translate(0, R / 2, 0); g.rotateZ((i / 8) * Math.PI * 2); parts.push(g);
    }
    const hub = new THREE.CylinderGeometry(1.1, 1.1, 6, 12); hub.rotateX(Math.PI / 2); parts.push(hub);
    const wheelGeo = mergeGeometries(parts, false);
    if (wheelGeo) {
      this.geos.push(wheelGeo);
      const mesh = new THREE.Mesh(wheelGeo, mats.std({ color: 0xffd23e, roughness: 0.35, metalness: 0.6, emissive: 0x664400, emissiveIntensity: 0.6 }));
      mesh.name = 'heist-wheel'; mesh.frustumCulled = false; mesh.castShadow = false;
      this.wheelGroup.add(mesh);
    }
    this.wheelGroup.position.set(CX, HUB, CZ + 3);
    this.wheelGroup.name = 'heist-wheel-group';
    this.group.add(this.wheelGroup);
    // 4 target gondola pods + safes, instanced, driven by the wheel angle.
    const podParts: THREE.BufferGeometry[] = [];
    const hanger = new THREE.CylinderGeometry(0.07, 0.07, 1.0, 6); hanger.translate(0, -0.5, 0); podParts.push(hanger);
    const cab = new THREE.BoxGeometry(2.2, 1.8, 1.8); cab.translate(0, -1.9, 0); podParts.push(cab);
    const roof = new THREE.BoxGeometry(2.4, 0.18, 2.0); roof.translate(0, -1.02, 0); podParts.push(roof);
    const podGeo = mergeGeometries(podParts, false);
    if (podGeo) {
      this.geos.push(podGeo);
      this.pods = new THREE.InstancedMesh(podGeo, mats.std({ color: 0xffffff, roughness: 0.45, metalness: 0.3 }), 4);
      this.pods.name = 'heist-gondolas'; this.pods.frustumCulled = false; this.pods.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.group.add(this.pods);
    }
    const safeGeo = new THREE.BoxGeometry(0.9, 0.7, 0.5);
    this.geos.push(safeGeo);
    this.safes = new THREE.InstancedMesh(safeGeo, mats.std({ color: 0xffffff, roughness: 0.3, metalness: 0.7, emissive: 0x331100, emissiveIntensity: 0.5 }), 4);
    this.safes.name = 'heist-safes'; this.safes.frustumCulled = false; this.safes.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 4; i++) { this.tmp.setHex([0xff5a3c, 0xffd23e, 0x2ec4ff, 0x9b30ff][i]); this.pods?.setColorAt(i, this.tmp); this.safes.setColorAt(i, this.tmp); }
    if (this.pods?.instanceColor) this.pods.instanceColor.needsUpdate = true;
    if (this.safes.instanceColor) this.safes.instanceColor.needsUpdate = true;
    this.group.add(this.safes);
    this.refreshPods();
  }

  private refreshPods() {
    if (!this.pods || !this.safes) return;
    for (let i = 0; i < 4; i++) {
      const a = this.angle + (TARGETS[i] / 8) * Math.PI * 2;
      const px = CX + Math.cos(a) * R, py = HUB + Math.sin(a) * R;
      const p = this.phi[i];
      // Pivot rides the rim; the whole cabin (hanger + body) swings by phi
      // about that pivot, and the safe swings with it.
      this.mat.makeRotationZ(p); this.mat.setPosition(px, py, CZ + 3);
      this.pods.setMatrixAt(i, this.mat);
      this.mat2.makeRotationZ(p);
      this.mat2.setPosition(px + Math.sin(p) * 1.9, py - Math.cos(p) * 1.9, CZ + 3 + 1.05);
      this.safes.setMatrixAt(i, this.mat2);
    }
    this.pods.instanceMatrix.needsUpdate = true;
    this.safes.instanceMatrix.needsUpdate = true;
  }

  private startHeist() {
    if (this.phase !== 'idle') return;
    // Do not fight the Carnival's own ride: bail if it reports riding.
    const carn = this.game.feature<{ debug(): { riding?: boolean } }>('Carnival');
    if (carn?.debug?.().riding) { this.game.hud.toast('WHEEL BUSY', 'A fairground ride is already up'); return; }
    this.phase = 'active'; this.idx = 0; this.elapsed = 0; this.timeLeft = DURATION; this.entered = false;
    this.angle = Math.PI / 2 - (TARGETS[0] / 8) * Math.PI * 2 - 0.35; // first target just below the top, climbing into it
    for (let i = 0; i < 4; i++) { this.phi[i] = 0.1 * (i % 2 ? -1 : 1); this.phiVel[i] = 0.55 * (i % 2 ? -1 : 1); } // visible swing from the first turn
    this.swingAcc = 0; this.inReach = false; this.swingDegCache = 0;
    const p = this.game.player;
    p.frozen = true; p.velocity.set(0, 0, 0);
    p.teleport(this.cabinPos(TARGETS[0], this.scratch));
    this.game.bus.emit('crime', { kind: 'gondola-heist', heat: 80, position: p.position.clone() });
    this.game.bus.emit('mission', { kind: 'start', id: 'ferris-wheel-heist', text: 'Crack 4 gondola safes' });
    this.game.hud.toast('GONDOLA HEIST', `4 safes, ${DURATION} s - hold the prompt at each gondola`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, HUB, CZ) });
  }

  private crackSafe() {
    if (!this.inReach) { this.game.hud.toast('WAIT FOR THE TOP', 'The cabin only takes a grab at the top of the wheel'); return; }
    const swing = this.swingDegCache; // 10 Hz pendulum check, not a per-frame sample
    const wantedBonus = this.game.wanted.level > 0;
    const pay = wantedBonus ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'gondola safe' });
    this.game.hud.toast(`SAFE CRACKED ${this.idx + 1}/4`, `+${pay} dollars${wantedBonus ? ' (wanted bonus)' : ''}${swing > SWING_LIMIT ? ` - swung ${Math.round(swing)} deg: -10 s` : ' - clean grab'}`);
    if (swing > SWING_LIMIT) this.timeLeft = Math.max(0, this.timeLeft - 10);
    if (this.safes) { this.tmp.setHex(0x2fa84f); this.safes.setColorAt(this.idx, this.tmp); this.safes.instanceColor!.needsUpdate = true; }
    this.idx++; this.entered = false;
    if (this.idx >= TARGETS.length) this.endHeist(true);
    else {
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'ferris-wheel-heist', text: `${this.idx} of 4 safes cracked` });
      this.game.player.teleport(this.cabinPos(TARGETS[this.idx], this.scratch));
    }
  }

  private endHeist(success: boolean) {
    const wasActive = this.phase === 'active';
    this.phase = 'idle'; this.idx = 0; this.inReach = false;
    if (wasActive) {
      const p = this.game.player;
      p.frozen = false; p.velocity.set(0, 0, 0);
      p.teleport(new THREE.Vector3(BOOTH.x, DECK_Y, BOOTH.z + 2));
      if (success) {
        this.game.bus.emit('cash', { amount: PAY.big, reason: 'gondola heist payout' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'ferris-wheel-heist' });
        this.game.hud.toast('HEIST COMPLETE', `All 4 safes - +${PAY.big} dollars`);
      } else {
        this.game.bus.emit('mission', { kind: 'fail', id: 'ferris-wheel-heist' });
        this.game.hud.toast('HEIST FAILED', 'Time ran out - the wheel kept its secrets');
      }
      if (this.safes) for (let i = 0; i < 4; i++) { this.tmp.setHex([0xff5a3c, 0xffd23e, 0x2ec4ff, 0x9b30ff][i]); this.safes.setColorAt(i, this.tmp); }
      if (this.safes?.instanceColor) this.safes.instanceColor.needsUpdate = true;
    }
    this.setHud('');
  }

  busy(): boolean { return this.phase === 'active'; }

  debug() {
    return { active: this.phase === 'active', visible: this.group.visible, cracked: this.idx, timeLeft: Math.ceil(this.timeLeft), open: this.isOpen() };
  }

  update(dt: number) {
    if (dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < FAR_M * FAR_M;
    const open = this.isOpen();
    this.group.visible = near && open && this.phase === 'active'; // else it would be a second wheel inside the one of the Carnival
    if (!near || !open) {
      if (this.phase === 'active') this.endHeist(false);
      this.setHud('');
      return;
    }
    // Wheel turn: idle drift, or heist speed rising 1 m/s every minute.
    if (this.phase === 'active') {
      this.elapsed += dt;
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.endHeist(false); return; }
      const speed = BASE_SPEED + Math.floor(this.elapsed / 60); // m/s at the rim
      this.angle += (speed / R) * dt;
    } else {
      this.angle += 0.03 * dt;
    }
    this.wheelGroup.rotation.z = this.angle;
    this.stepSwing(dt); // 10 Hz pendulum + top check; cached values drive offers/HUD
    this.refreshPods();

    const interact = (this.game as any).interact;
    if (this.phase === 'idle') {
      if (!this.game.player.vehicle && !this.game.dead && interact && typeof interact.offer === 'function') {
        const p = this.game.player.position;
        if ((p.x - BOOTH.x) ** 2 + (p.z - BOOTH.z) ** 2 < 36) {
          interact.offer({ id: 'ferris-wheel-heist-board', x: BOOTH.x, y: 1, z: BOOTH.z, r: 6, priority: 5, hold: 1,
            label: `Gondola heist - 4 safes, ${PAY.big} dollars`, act: () => this.startHeist() });
        }
      }
      this.setHud('');
      return;
    }
    // Active: one blip on the next gondola; crack it only at the top of the
    // wheel, and only clean while its pendulum swing is under the limit.
    const pos = this.cabinPos(TARGETS[this.idx], this.scratch);
    this.blip.x = pos.x; this.blip.z = pos.z;
    this.game.frameBlips.push(this.blip);
    if (this.inReach && !this.entered) { this.entered = true; this.game.hud.toast('CABIN AT THE TOP', this.swingDegCache > SWING_LIMIT ? 'Swinging - wait for it to settle, or crack for -10s' : 'Swing settled - hold the prompt!'); }
    this.game.player.teleport(pos);
    this.game.player.facing = Math.atan2(CX - pos.x, CZ - pos.z);
    if (interact && typeof interact.offer === 'function') {
      if (this.inReach) {
        interact.offer({ id: 'ferris-wheel-heist-crack', x: pos.x, y: pos.y, z: pos.z, r: 4, priority: 8, hold: HOLD_S,
          label: this.swingDegCache > SWING_LIMIT ? `Crack safe ${this.idx + 1}/4 - swinging, -10s` : `Crack safe ${this.idx + 1}/4 - ${PAY.petty} dollars`, act: () => this.crackSafe() });
      } else {
        interact.offer({ id: 'ferris-wheel-heist-bail', x: pos.x, y: pos.y, z: pos.z, r: 4, priority: 3,
          label: 'Get off the wheel', act: () => this.endHeist(false) });
      }
    }
    const speed = BASE_SPEED + Math.floor(this.elapsed / 60);
    this.setHud(`GONDOLA HEIST  ${this.idx}/4 safes  ·  ${Math.ceil(this.timeLeft)}s left  ·  wheel ${speed} m/s${this.inReach ? (this.swingDegCache > SWING_LIMIT ? `  ·  SWING ${Math.round(this.swingDegCache)} deg - wait or -10s` : '  ·  AT THE TOP - hold!') : '  ·  wait for the top'}`);
  }

  dispose() {
    this.disposed = true;
    if (this.phase === 'active') { this.phase = 'idle'; const p = this.game.player; p.frozen = false; p.velocity.set(0, 0, 0); }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.pods = null; this.safes = null;
    this.hud?.remove();
    delete (this.game as any).ferrisWheelHeist;
  }
}
