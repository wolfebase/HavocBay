import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

// Fortuna Bell Choir - the rope is the bell: a bell only rings while its rope
// is being pulled. Four ropes take turns pulling (at least one always pulls);
// tap the pulling rope to ring it. A slack-rope ring costs 10 s.
// Coral bell-frame front, turquoise BELLS sign, sand at (-249, 2001), ground y 4.0.
// clearing: 60
const CX = -249, CZ = 2001;
const GY = 4.0;
const NEAR = 300;
const ROUND = 120;
const NEED = 6;
const CYCLE = 3.2; // seconds per rope cycle
const PULL = 1.2; // seconds a rope stays taut
const BELL_X = [-6, -2, 2, 6];
const BELL_S = [1.0, 0.85, 0.7, 0.55];
const BELL_NAME = ['DO', 'RE', 'MI', 'FA'];
const BELL_RATE = [1.0, 1.12, 1.26, 1.42];
const HANG_Y = 4.35; // bell hanging point above the ground

export class FortunaBellChoir implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private live = new THREE.Group();
  private restRing!: InstHandle;
  private gy = GY;
  private ropes: THREE.Mesh[] = [];
  private ropeGeo!: THREE.BufferGeometry;
  private lamp: THREE.Mesh | null = null;
  private glowMat: THREE.MeshStandardMaterial;
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private blip: Blip = { x: CX, z: CZ, color: '#2fe8ff', size: 9 };
  private running = false;
  private hits = 0;
  private wrong = 0;
  private timeLeft = 0;
  private runT = 0;
  private ringT = 0;
  private flashT = 0;
  private flashColor = 0x2fe8ff;
  private shownEmissive = -1;

  constructor(private game: Game) {
    (game as any).fortunaBellChoir = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* keep 4.0 */ }
    this.group.name = 'fortuna-bell-choir';
    game.gfx.scene.add(this.group);
    this.live.name = 'fortuna-bell-choir-live';
    this.live.visible = false;
    game.gfx.scene.add(this.live);
    // One unique emissive material: the ropes and the frame lamp.
    this.glowMat = mats.unique({ color: 0x1a2b33, roughness: 0.5, emissive: 0x2fe8ff, emissiveIntensity: 1.1 });
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private box(w: number, h: number, d: number, x: number, y: number, z: number, rz = 0): THREE.BufferGeometry {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    if (rz) g.rotateZ(rz);
    g.translate(x, y, z);
    return g;
  }

  private merged(parts: THREE.BufferGeometry[], mat: THREE.MeshStandardMaterial, parent: THREE.Object3D) {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    parent.add(mesh);
  }

  private build() {
    const gy = this.gy;
    // Turquoise posts + feet, one merged mesh.
    const posts: THREE.BufferGeometry[] = [];
    for (const sx of [-7.2, 7.2]) for (const sz of [-1.2, 1.2]) {
      posts.push(this.box(0.36, 5.1, 0.36, CX + sx, gy + 2.55, CZ + sz));
      posts.push(this.box(0.72, 0.22, 0.72, CX + sx, gy + 0.11, CZ + sz));
    }
    this.merged(posts, mats.std({ color: 0x17c3c0, roughness: 0.35, metalness: 0.5 }), this.live);
    // Coral frame front: header beams, braces and a low front rail, one merged mesh.
    const coral: THREE.BufferGeometry[] = [];
    for (const sz of [-1.2, 1.2]) {
      coral.push(this.box(15.2, 0.5, 0.45, CX, gy + HANG_Y + 0.2, CZ + sz));
      coral.push(this.box(0.34, 0.34, 2.74, CX - 7.2, gy + 3.6, CZ));
      coral.push(this.box(0.34, 0.34, 2.74, CX + 7.2, gy + 3.6, CZ));
    }
    coral.push(this.box(15.2, 0.24, 0.24, CX, gy + 4.05, CZ));
    coral.push(this.box(14.8, 0.3, 0.3, CX, gy + 1.0, CZ - 1.2));
    coral.push(this.box(0.3, 4.3, 0.3, CX - 7.2, gy + 2.5, CZ - 1.2, 0.55));
    coral.push(this.box(0.3, 4.3, 0.3, CX + 7.2, gy + 2.5, CZ - 1.2, -0.55));
    this.merged(coral, mats.std({ color: 0xff7a66, roughness: 0.55, metalness: 0.15 }), this.live);
    // 4 bells, one merged mesh (static - only the ropes move).
    const bells: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const s = BELL_S[i];
      const body = new THREE.CylinderGeometry(0.34 * s, 0.95 * s, 1.15 * s, 12).toNonIndexed();
      body.translate(CX + BELL_X[i], gy + HANG_Y - 0.58 * s, CZ);
      const crown = new THREE.CylinderGeometry(0.2 * s, 0.42 * s, 0.3 * s, 12).toNonIndexed();
      crown.translate(CX + BELL_X[i], gy + HANG_Y - 0.12 * s, CZ);
      const loop = new THREE.TorusGeometry(0.17 * s, 0.05 * s, 8, 14).toNonIndexed();
      loop.rotateY(Math.PI / 2);
      loop.translate(CX + BELL_X[i], gy + HANG_Y + 0.12 * s, CZ);
      bells.push(body, crown, loop);
    }
    this.merged(bells, mats.std({ color: 0xc78a2e, roughness: 0.35, metalness: 0.85 }), this.live);
    // Ropes: thin cylinder + handle, pivoting at the front beam.
    const rope = new THREE.CylinderGeometry(0.045, 0.06, 3.2, 6).toNonIndexed();
    rope.translate(0, -1.6, 0);
    const handle = new THREE.BoxGeometry(0.16, 0.34, 0.16).toNonIndexed();
    handle.translate(0, -3.3, 0);
    const ropeGeo = mergeGeometries([rope, handle], false);
    rope.dispose(); handle.dispose();
    if (ropeGeo) {
      this.ropeGeo = ropeGeo;
      this.myGeos.push(ropeGeo);
      for (let i = 0; i < 4; i++) {
        const m = new THREE.Mesh(ropeGeo, this.glowMat);
        m.castShadow = false;
        m.position.set(CX + BELL_X[i], gy + HANG_Y + 0.2, CZ - 1.2);
        this.live.add(m);
        this.ropes.push(m);
      }
    }
    // Frame lamp on the same unique material.
    const lampGeo = new THREE.SphereGeometry(0.22, 12, 10);
    this.myGeos.push(lampGeo);
    this.lamp = new THREE.Mesh(lampGeo, this.glowMat);
    this.lamp.castShadow = false;
    this.lamp.position.set(CX, gy + HANG_Y + 0.55, CZ - 1.2);
    this.live.add(this.lamp);
    // At rest: only the turquoise BELLS sign and a 3 m ring on the sand.
    props.add(this.group, 'sign', { x: CX, y: gy, z: CZ - 2.2, rotY: Math.PI, text: 'BELLS', color: 0x2fe8ff });
    this.restRing = inst.add('ring', { x: CX, y: gy + 0.06, z: CZ - 1.5, scale: 3, color: 0x2fe8ff, owner: this.group });
    // Run-only dressing, front (south) side: at most 6 props.
    props.add(this.live, 'neon', { x: CX, y: gy + 6.2, z: CZ - 2.4, rotY: Math.PI, text: 'BELLS', color: 0x2fe8ff });
    props.add(this.live, 'stall', { x: CX - 9.5, y: gy, z: CZ + 5, rotY: 0.3, text: 'BELL\nCHOIR', color: 0xff7a66 });
    props.add(this.live, 'desk', { x: CX - 5, y: gy, z: CZ + 6.5, rotY: 0.1, text: 'RING' });
    props.add(this.live, 'lamp', { x: CX + 9.5, y: gy, z: CZ + 4.5 });
    props.add(this.live, 'floodlight', { x: CX + 11, y: gy, z: CZ + 6, rotY: -0.6, color: 0xffd23f });
    props.add(this.live, 'cones', { x: CX + 5, y: gy, z: CZ + 7 });
  }

  private pulling(i: number): boolean {
    return ((this.runT + i * 0.8) % CYCLE) < PULL;
  }

  start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'bell choir')) {
      this.game.hud.toast('SHORT ON CASH', `${PAY.petty} dollars to join the choir`);
      return;
    }
    this.running = true; this.live.visible = true;
    this.hits = 0; this.wrong = 0;
    this.timeLeft = ROUND; this.runT = 0; this.ringT = 0; this.flashT = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'fortuna-bell-choir', text: 'Rope Ring' });
    this.game.hud.toast('ROPE RING', 'Ring a bell only while its rope pulls');
  }

  stop() {
    if (!this.running) return;
    this.running = false; this.live.visible = false;
    this.setHud('');
  }

  cancel() { this.stop(); }
  abort() { this.stop(); }

  busy(): boolean { return this.running; }

  private ringBell(i: number) {
    this.flashT = 0.5;
    this.flashColor = this.pulling(i) ? 0xffd23f : 0xff5544;
    const hit = this.pulling(i);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', {
      volume: hit ? 0.65 : 0.3, rate: hit ? BELL_RATE[i] : 0.45,
      position: new THREE.Vector3(CX + BELL_X[i], this.gy + HANG_Y, CZ),
    });
    if (hit) {
      this.hits++;
      this.game.hud.toast(`RANG ${this.hits}/${NEED}`, `${BELL_NAME[i]} - the rope was taut`);
      if (this.hits >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'rope ring choir' });
        this.game.hud.toast('CHOIR BANKED', `+${PAY.job} dollars`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'fortuna-bell-choir' });
        this.stop();
      }
    } else {
      this.wrong++;
      this.timeLeft -= 10;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: this.game.player.position });
      this.game.hud.toast('SLACK ROPE -10s', `${BELL_NAME[i]} was not pulling`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    this.live.visible = near && this.running;
    if (!near) return;
    this.game.frameBlips.push(this.blip);
    if (!this.running) {
      if (!this.game.player.vehicle && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
          (this.game as any).interact?.offer({
            id: 'fortuna-bell-choir', x: CX, y: this.gy + 1, z: CZ, r: 7, priority: 3,
            label: `Rope Ring - ${PAY.petty} dollars`,
            act: () => this.start(),
          });
          this.setHud('BELLS - ring a bell while its rope pulls');
        } else this.setHud('');
      } else this.setHud('');
      return;
    }
    const d = Math.min(dt, 0.05);
    this.runT += d;
    this.timeLeft -= d;
    if (this.timeLeft <= 0) {
      this.game.hud.toast('TIME UP', 'The ropes go slack');
      this.game.bus.emit('mission', { kind: 'fail', id: 'fortuna-bell-choir' });
      this.stop();
      return;
    }
    // Ropes swing toward the front while pulling; lamp pulses with the pull.
    let wind = 1;
    try { const w = (this.game as any).weather?.wind; if (w) wind = Math.min(2, 1 + Math.hypot(w.x, w.z) * 0.12); } catch { /* calm */ }
    let pullingCount = 0;
    for (let i = 0; i < 4; i++) {
      const phase = (this.runT + i * 0.8) % CYCLE;
      const rope = this.ropes[i];
      if (!rope) continue;
      if (phase < PULL) {
        pullingCount++;
        const pullAmt = Math.min(1, phase / 0.22, (PULL - phase) / 0.2);
        rope.rotation.x = 0.38 * pullAmt + Math.sin(this.runT * 1.3 + i) * 0.02 * wind;
      } else {
        rope.rotation.x = Math.sin(this.runT * 1.1 + i * 1.7) * 0.03 * wind;
      }
    }
    if (this.flashT > 0) {
      this.flashT -= d;
      if (this.shownEmissive !== this.flashColor) { this.shownEmissive = this.flashColor; this.glowMat.emissive.setHex(this.flashColor); }
      this.glowMat.emissiveIntensity = 1.6;
    } else {
      if (this.shownEmissive !== 0x2fe8ff) { this.shownEmissive = 0x2fe8ff; this.glowMat.emissive.setHex(0x2fe8ff); }
      this.glowMat.emissiveIntensity = 0.9 + 0.45 * Math.sin(this.runT * 3.2) + (pullingCount > 1 ? 0.35 : 0);
    }
    if (this.lamp) this.lamp.position.y = this.gy + HANG_Y + 0.55 + Math.sin(this.runT * 2.4) * 0.04;
    // Keyboard: E rings the first pulling rope (nearest if none is pulling).
    this.ringT -= d;
    if (this.game.input.down('KeyE') && this.ringT <= 0) {
      this.ringT = 0.45;
      let pick = -1;
      for (let i = 0; i < 4; i++) if (this.pulling(i)) { pick = i; break; }
      if (pick < 0) pick = 0;
      this.ringBell(pick);
    }
    // Phone taps: one offer per rope, front of the frame.
    if (!this.game.player.vehicle && !this.game.dead) {
      for (let i = 0; i < 4; i++) {
        (this.game as any).interact?.offer({
          id: `fortuna-bell-ring-${i}`, x: CX + BELL_X[i], y: this.gy + 1, z: CZ - 1.5, r: 3.5, priority: 4,
          label: this.pulling(i) ? `Ring ${BELL_NAME[i]} - rope pulling` : `Ring ${BELL_NAME[i]} - slack`,
          act: () => { if (this.ringT <= 0) { this.ringT = 0.45; this.ringBell(i); } },
        });
      }
    }
    let pullingName = 'none';
    for (let i = 0; i < 4; i++) if (this.pulling(i)) { pullingName = BELL_NAME[i]; break; }
    this.setHud(`BELLS ${this.hits}/${NEED} - ${Math.ceil(this.timeLeft)}s - rope: ${pullingName}`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, hits: this.hits, wrong: this.wrong, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), pulling: [0, 1, 2, 3].map((i) => this.pulling(i)) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.live);
    for (const g of this.myGeos) g.dispose();
    this.glowMat.dispose();
    this.restRing?.remove();
    this.hud?.remove();
    delete (this.game as any).fortunaBellChoir;
  }
}
