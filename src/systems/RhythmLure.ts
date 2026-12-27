// clearing: 24
// Rhythm Lure - the fish follow the beat. A 96 BPM pulse rings the pond; tapping (E / the prompt)
// on the beat hops the lure and the fish dart after it. Perfect-beat casts catch fish for PAY.petty;
// 4 fish pay PAY.job, 4 fish with no off-beat cast pays PAY.score. An off-beat cast costs PAY.petty
// and scares the pond. Fish by ear and timing, not by casting further.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 853, CZ = -910;
const NEAR = 300;
const BPM = 96;
const INTERVAL = 60 / BPM;
const SESSION = 240;
const POND_R = 6.6;
const FISH_COL = [0xff8a3c, 0x5fb8ff, 0x7ddb6a, 0xff6ba5];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Fish { x: number; z: number; ph: number; caught: boolean; flee: number; burst: number; mesh: THREE.Mesh; }

export class RhythmLure implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private gy = 20.9;
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private beatClock = 0;
  private pulse = 0;
  private beatFlash = 0;
  private caught = 0;
  private hadOffBeat = false;
  private lureA = 0.6;
  private lureX = CX + 4; private lureZ = CZ;
  private tx = this.lureX; private tz = this.lureZ;
  private lureGrp = new THREE.Group();
  private rings!: InstBatch;
  private beatRing!: InstHandle;
  private pond!: InstHandle;
  private fish: Fish[] = [];
  private anglers: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#4fd6ff', size: 9 };
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];

  constructor(private game: Game) {
    (game as any).rhythmLure = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* keep 20.9 */ }
    this.group.name = 'rhythm-lure';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'rhythm-lure', name: 'RHYTHM LURE', glyph: '♪', bg: '#1b6f8a',
      rows: () => [{ t: 'Beat fishing', s: this.running ? `${this.caught}/4 fish` : `Entry ${PAY.petty} dollars, 4 minutes`, act: () => this.start() }],
    });
  }

  private fishGeo(): THREE.BufferGeometry {
    const body = new THREE.SphereGeometry(0.42, 10, 8).toNonIndexed();
    body.scale(1.5, 0.55, 0.4);
    const tail = new THREE.ConeGeometry(0.28, 0.55, 8).toNonIndexed();
    tail.rotateX(Math.PI / 2); tail.translate(-0.85, 0, 0);
    const fin = new THREE.ConeGeometry(0.16, 0.35, 6).toNonIndexed();
    fin.translate(0, 0.32, 0);
    const g = mergeGeometries([body, tail, fin], false);
    body.dispose(); tail.dispose(); fin.dispose();
    if (g) this.myGeos.push(g);
    return g ?? new THREE.SphereGeometry(0.4, 8, 6);
  }

  private build() {
    const gy = this.gy;
    props.add(this.group, 'stall', { x: CX - 8, y: gy, z: CZ + 7, rotY: 2.3, text: 'RHYTHM\nLURE', color: 0x2fa8c9 });
    props.add(this.group, 'sign', { x: CX + 8.5, y: gy, z: CZ + 6.5, rotY: -0.7, text: 'BEAT\nFISHING', color: 0x2fa8c9 });
    props.add(this.group, 'lamp', { x: CX - 9, y: gy, z: CZ - 7 });
    props.add(this.group, 'floodlight', { x: CX + 9, y: gy, z: CZ - 7, rotY: -0.6, color: 0x4fd6ff });
    props.add(this.group, 'bench', { x: CX - 6, y: gy, z: CZ - 10, rotY: 0.4 });
    props.add(this.group, 'crates', { x: CX - 11, y: gy, z: CZ + 2, rotY: 0.2, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: CX + 11, y: gy, z: CZ + 2, rotY: -0.3, color: 0x2f8f5b });
    // Pond surface (shared marker disc) + a merged stone rim.
    this.pond = inst.add('disc', { x: CX, y: gy + 0.06, z: CZ, scale: POND_R + 0.4, color: 0x1e7f9e, owner: this.group });
    const stones: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const g = new THREE.BoxGeometry(1.5, 0.5, 0.9).toNonIndexed();
      g.translate(CX + Math.cos(a) * (POND_R + 0.45), gy + 0.2, CZ + Math.sin(a) * (POND_R + 0.45));
      g.rotateY(-a); stones.push(g);
    }
    const rim = mergeGeometries(stones, false);
    stones.forEach((g) => g.dispose());
    if (rim) {
      this.myGeos.push(rim);
      const rimMesh = new THREE.Mesh(rim, mats.std({ color: 0x8d8d94, roughness: 0.9 }));
      rimMesh.castShadow = false; rimMesh.receiveShadow = true;
      rimMesh.matrixAutoUpdate = false; rimMesh.updateMatrix();
      this.group.add(rimMesh);
    }
    // Lure: bobber + cap + line.
    const bobMat = mats.unique({ color: 0xff3b30, roughness: 0.35 });
    const capMat = mats.unique({ color: 0xf5f5f5, roughness: 0.35 });
    this.myMats.push(bobMat, capMat);
    const bobGeo = new THREE.SphereGeometry(0.2, 12, 10);
    const capGeo = new THREE.SphereGeometry(0.13, 10, 8);
    const lineGeo = new THREE.CylinderGeometry(0.015, 0.015, 1.4, 5);
    this.myGeos.push(bobGeo, capGeo, lineGeo);
    const bob = new THREE.Mesh(bobGeo, bobMat); bob.castShadow = false;
    const cap = new THREE.Mesh(capGeo, capMat); cap.position.y = 0.12; cap.castShadow = false;
    const line = new THREE.Mesh(lineGeo, capMat); line.position.y = 0.85; line.castShadow = false;
    this.lureGrp.add(bob, cap, line);
    this.lureGrp.position.set(this.lureX, gy + 0.3, this.lureZ);
    this.group.add(this.lureGrp);
    // 4 fish + their rings (one inst batch).
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1, 1, 1) });
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + 0.4;
      const mat = mats.unique({ color: FISH_COL[i], roughness: 0.4, metalness: 0.5, emissive: FISH_COL[i], emissiveIntensity: 0.15 });
      this.myMats.push(mat);
      const mesh = new THREE.Mesh(this.fishGeo(), mat);
      mesh.castShadow = false;
      mesh.position.set(CX + Math.cos(a) * 3.4, gy + 0.22, CZ + Math.sin(a) * 3.4);
      this.group.add(mesh);
      this.fish.push({ x: mesh.position.x, z: mesh.position.z, ph: a, caught: false, flee: 0, burst: 0, mesh });
    }
    this.beatRing = inst.add('ring', { x: CX, y: gy + 0.08, z: CZ, scale: 2.2, color: 0xffd23f, owner: this.group });
    // 4 anglers watching the pond.
    const spots: Array<[number, number, number]> = [[-9.5, -3.5, 1.2], [-9.5, 4.5, -1.0], [9.5, -3.5, -1.2], [9.5, 4.5, 1.0]];
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.11));
      const [dx, dz, ry] = spots[i];
      m.object.position.set(CX + dx, gy, CZ + dz);
      m.object.rotation.y = Math.atan2(-dx, -dz) + ry * 0.15;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.anglers.push(m);
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 17; }
  busy(): boolean { return this.running; }

  start() {
    if (this.running || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('RHYTHM LURE', 'Open 09:00-17:00'); return; }
    if (!charge(this.game, PAY.petty, 'rhythm lure entry')) this.game.hud.toast('SHORT ON CASH', `${PAY.petty} dollars entry - lure free today`);
    this.running = true;
    this.timeLeft = SESSION; this.caught = 0; this.hadOffBeat = false;
    this.beatClock = 0; this.pulse = 0; this.beatFlash = 0;
    for (const f of this.fish) { f.caught = false; f.flee = 0; f.burst = 0; f.mesh.visible = true; }
    this.game.bus.emit('mission', { kind: 'start', id: 'rhythm-lure', text: 'Fish on the beat' });
    this.game.hud.toast('RHYTHM LURE', `Tap on the beat - ${SESSION / 60} minutes`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: this.game.player.position });
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
  }

  private cast() {
    if (!this.running || this.disposed) return;
    const ax = this.game.input.axis('KeyA', 'KeyD');
    const hop = 1.15 + ax * 0.55;
    this.lureA += hop;
    const R = 4.2;
    this.tx = CX + Math.cos(this.lureA) * R;
    this.tz = CZ + Math.sin(this.lureA) * R;
    const since = this.beatClock;
    const until = INTERVAL - since;
    const err = Math.min(since, until);
    const perfect = err <= 0.09, good = err <= 0.18;
    if (perfect) {
      this.pulse = 1;
      for (const f of this.fish) if (!f.caught) f.burst = 1;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, rate: 1.2, position: this.game.player.position });
      let best: Fish | null = null, bd = 2.4;
      for (const f of this.fish) {
        if (f.caught) continue;
        const d = (f.x - this.lureX) ** 2 + (f.z - this.lureZ) ** 2;
        if (d < bd * bd) { bd = Math.sqrt(d); best = f; }
      }
      if (best) {
        best.caught = true; best.mesh.visible = false;
        this.caught++;
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'rhythm lure catch' });
        this.game.hud.toast('PERFECT BEAT!', `+${PAY.petty} dollars - fish ${this.caught}/4`);
        if (this.caught >= 4) {
          const clean = !this.hadOffBeat;
          const bonus = clean ? PAY.score : PAY.job;
          this.game.bus.emit('cash', { amount: bonus, reason: clean ? 'clean rhythm lure' : 'rhythm lure full pond' });
          this.game.hud.toast(clean ? 'CLEAN POND!' : 'FULL POND!', `+${bonus} dollars - all 4 fish`);
          this.game.bus.emit('mission', { kind: 'pass', id: 'rhythm-lure' });
          this.stop();
        }
      } else {
        this.game.hud.toast('PERFECT BEAT', 'The fish are circling - wait for one near the lure');
      }
    } else if (good) {
      this.pulse = 0.7;
      for (const f of this.fish) if (!f.caught) f.burst = 0.6;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_002.ogg', { volume: 0.45, position: this.game.player.position });
    } else {
      this.hadOffBeat = true;
      this.pulse = 0.35;
      for (const f of this.fish) if (!f.caught) f.flee = 1.2;
      const lost = takeUpTo(this.game, PAY.petty, 'rhythm lure off-beat cast');
      this.game.hud.toast('OFF BEAT!', lost > 0 ? `-${lost} dollars - the pond scatters` : 'Off beat - the pond scatters');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5, position: this.game.player.position });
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
    if (!near) return;
    const d = Math.min(dt, 0.05);
    if (dx * dx + dz * dz < 14400) for (const a of this.anglers) a.update(d);
    // Beat clock (always, so the pond shows its pulse from the Show spot).
    this.beatClock += d;
    if (this.beatClock >= INTERVAL) { this.beatClock -= INTERVAL; this.pulse = 1; this.beatFlash = 1; }
    this.pulse = Math.max(0, this.pulse - d * 3.2);
    this.beatFlash = Math.max(0, this.beatFlash - d * 4);
    const phase = this.beatClock / INTERVAL;
    const beatScale = 2.4 - phase * 1.3 + this.pulse * 0.25;
    this.beatRing.set(CX, this.gy + 0.08, CZ, beatScale);
    this.beatRing.setColor(this.beatFlash > 0.4 ? 0xffffff : this.running ? 0x4fd6ff : 0xffd23f);
    // Lure glides to its target, bobbing on the beat.
    this.lureX += (this.tx - this.lureX) * Math.min(1, d * 5.5);
    this.lureZ += (this.tz - this.lureZ) * Math.min(1, d * 5.5);
    this.lureGrp.position.set(this.lureX, this.gy + 0.28 + Math.sin(phase * Math.PI * 2) * 0.06 + this.pulse * 0.12, this.lureZ);
    this.lureGrp.rotation.z = Math.sin(phase * Math.PI * 2) * 0.15;
    // Fish follow the lure with a lag; they dart on the beat and flee off-beat.
    for (let i = 0; i < this.fish.length; i++) {
      const f = this.fish[i];
      if (f.caught) { this.rings.setMatrixAt(i, _m.makeTranslation(f.x, this.gy + 0.1, f.z)); this.rings.handles[i].setVisible(false); continue; }
      f.ph += d * 0.9;
      f.burst = Math.max(0, f.burst - d * 1.6);
      f.flee = Math.max(0, f.flee - d);
      let gx: number, gz: number, speed: number;
      if (f.flee > 0) {
        const vx = f.x - this.lureX, vz = f.z - this.lureZ, len = Math.hypot(vx, vz) || 1;
        gx = f.x + (vx / len) * 3; gz = f.z + (vz / len) * 3; speed = 4.5;
      } else {
        gx = this.lureX + Math.cos(f.ph) * 1.5;
        gz = this.lureZ + Math.sin(f.ph) * 1.5;
        // Keep the school inside the pond.
        const ox = gx - CX, oz = gz - CZ, ol = Math.hypot(ox, oz);
        if (ol > POND_R - 0.4) { gx = CX + (ox / ol) * (POND_R - 0.4); gz = CZ + (oz / ol) * (POND_R - 0.4); }
        speed = 2.1 + f.burst * 3.4 + this.pulse * 1.2;
      }
      const vx = gx - f.x, vz = gz - f.z, dist = Math.hypot(vx, vz);
      if (dist > 0.05) {
        const step = Math.min(dist, speed * d);
        f.x += (vx / dist) * step; f.z += (vz / dist) * step;
        f.mesh.rotation.y = Math.atan2(vx, vz);
      }
      f.mesh.position.set(f.x, this.gy + 0.22 + Math.sin(this.beatClock * 6 + i * 1.7) * 0.04, f.z);
      _m.makeTranslation(f.x, this.gy + 0.1, f.z);
      this.rings.setMatrixAt(i, _m);
      this.rings.handles[i].setVisible(true);
      const nearLure = dist < 2.4;
      this.rings.setColorAt(i, _c.setHex(f.flee > 0 ? 0xff5544 : nearLure ? 0x7dff8a : 0xffd23f));
    }
    if (!this.running) {
      if (this.open() && !this.game.player.vehicle && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - (CX - 8)) ** 2 + (p.z - (CZ + 7)) ** 2 < 49) {
          (this.game as any).interact?.offer({
            id: 'rhythm-lure-start', x: CX - 8, y: this.gy + 1, z: CZ + 7, r: 6, priority: 3,
            label: `Fish on the beat - ${PAY.petty} dollars entry, 4 minutes`,
            act: () => this.start(),
          });
          this.setHud('RHYTHM LURE - tap on the beat, fish follow the lure');
        } else this.setHud('');
      } else this.setHud('');
      if (this.open()) this.game.frameBlips.push(this.blip);
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) {
      this.game.hud.toast('TIME UP', `${this.caught}/4 fish - the beat fades`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'rhythm-lure' });
      this.stop();
      return;
    }
    // Desktop tap: E edge. Phone: the cast offer below.
    if (this.game.input.pressed('KeyE') && !this.game.player.vehicle && !this.game.dead) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 196) this.cast();
    }
    if (!this.game.player.vehicle && !this.game.dead) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 196) {
        (this.game as any).interact?.offer({
          id: 'rhythm-lure-cast', x: CX, y: this.gy + 1, z: CZ, r: 12, priority: 4,
          label: this.beatFlash > 0.4 ? 'CAST - on the beat!' : 'Cast on the beat',
          act: () => this.cast(),
        });
      }
    }
    const secs = Math.ceil(this.timeLeft);
    this.setHud(`RHYTHM LURE ${this.caught}/4 fish - ${secs}s${this.hadOffBeat ? ' - off-beat cast!' : ''}`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, caught: this.caught, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), open: this.open(), hadOffBeat: this.hadOffBeat, bpm: BPM };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    this.rings?.dispose();
    this.beatRing?.remove();
    this.pond?.remove();
    for (const m of this.myMats) m.dispose();
    for (const g of this.myGeos) g.dispose();
    this.hud?.remove();
    delete (this.game as any).rhythmLure;
  }
}
