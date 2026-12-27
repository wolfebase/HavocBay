import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -300, CZ = -688;
const SX = CX + 12, SZ = CZ; // start stall, 12 m off the ridge track
const NEAR = 300;
const RUN_S = 360;
const OPEN_H = 18, CLOSE_H = 23;
const NEED = 6;
const PENALTY = 10;

interface Lamp { x: number; z: number; y: number; period: number; phase: number; offExtra: number; tagged: boolean; head: THREE.Mesh; mat: THREE.MeshBasicMaterial; lastOn: boolean }
interface Rival { model: CharacterModel; x: number; z: number; target: number; yaw: number }

const LAMPS: ReadonlyArray<readonly [number, number]> = [
  [-38, -20], [-20, 18], [0, -28], [18, 10], [36, -14], [10, 32],
];

const _col = new THREE.Color();
const _m = new THREE.Matrix4();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0, rz = 0, rx = 0) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z); parts.push(tint(flat(g), hex));
}
function merged(parts: THREE.BufferGeometry[]): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!geo) return null;
  const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
  m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
  return m;
}

/** Streetlamp Tag - lamps on their own clocks. Each lamp burns for a few
 *  seconds, then dies on its own cycle, so you tag lamps only while they
 *  burn; a tag on a dead lamp costs 10 s. Rival peds roam the slope and
 *  reset the nearest untagged lamp, pushing it dark and costing 10 s.
 *  Tag 6 live lamps in 6 minutes pays PAY.gig. */
export class StreetlampTag implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private lamps: Lamp[] = [];
  private rivals: Rival[] = [];
  private rings: InstBatch | null = null;
  private myMats: THREE.Material[] = [];
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: SX, z: SZ, color: '#ffd27a', size: 9 };

  private running = false;
  private left = RUN_S;
  private tagged = 0;
  private checkAcc = 0;
  private lastSig = -1;
  private idleT = 0;

  constructor(private game: Game) {
    (game as any).streetlampTag = this;
    this.group.name = 'streetlamp-tag';
    this.game.gfx.scene.add(this.group);
    this.buildSlope();
    this.buildLamps();
    this.buildRivals();
    this.rings = inst.batch('ring', LAMPS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2), color: 0xffd27a });
    this.syncRings(true);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private yAt(x: number, z: number): number {
    try { const y = this.game.city?.heightAt(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* fall back */ }
    return 1.4;
  }

  private buildSlope() {
    const y = this.yAt(CX, CZ);
    const parts: THREE.BufferGeometry[] = [];
    // scrub, rocks and stone slabs on the gentle west slope (kept off the lamp line)
    for (let i = 0; i < 16; i++) {
      const bx = CX - 48 + ((i * 41) % 96), bz = CZ - 36 + ((i * 29) % 72);
      if (Math.hypot(bx - CX, bz - CZ) < 13) continue;
      const by = this.yAt(bx, bz);
      part(parts, new THREE.SphereGeometry(0.9 + (i % 3) * 0.3, 7, 5), i % 2 ? 0x3d6b3a : 0x5a6e35, bx, by + 0.45, bz, 0, 0, Math.PI / 2);
      part(parts, new THREE.DodecahedronGeometry(0.45 + (i % 3) * 0.18), 0x8a8f96, bx + 1.6, by + 0.3, bz + 1.1, (i % 5) * 0.7);
      part(parts, new THREE.BoxGeometry(1.6, 0.22, 1.1), 0x9aa0a8, bx - 2, by + 0.11, bz - 1.4, (i % 4) * 0.35);
    }
    const m = merged(parts); if (m) this.group.add(m);
    props.add(this.group, 'stall', { x: SX, z: SZ, text: 'TAG CREW', color: 0xffc93c });
    props.add(this.group, 'neon', { x: SX, y: y + 4.2, z: SZ - 3.5, text: 'TAG', color: 0xffd27a });
    props.add(this.group, 'crates', { x: SX - 5.5, z: SZ - 4.5, color: 0xffc93c });
    props.add(this.group, 'crates', { x: SX + 5.5, z: SZ + 4, color: 0x35c8e8 });
    props.add(this.group, 'lamp', { x: SX - 4, z: SZ + 5 });
    props.add(this.group, 'cones', { x: SX + 4, z: SZ - 6, color: 0xff8a3c });
  }

  private buildLamps() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < LAMPS.length; i++) {
      const [ox, oz] = LAMPS[i];
      const x = CX + ox, z = CZ + oz, y = this.yAt(x, z);
      part(parts, new THREE.CylinderGeometry(0.09, 0.13, 4.6, 7), 0x2e3238, x, y + 2.3, z);
      part(parts, new THREE.CylinderGeometry(0.05, 0.05, 1.4, 6), 0x2e3238, x + 0.7, y + 4.9, z, 0, 0, Math.PI / 2);
      part(parts, new THREE.BoxGeometry(0.5, 0.12, 0.4), 0x1c1f24, x + 1.3, y + 5.45, z);
      const mat = mats.uniqueBasic({ color: 0x334455 }) as THREE.MeshBasicMaterial;
      this.myMats.push(mat);
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 8), mat);
      head.position.set(x + 1.3, y + 5.15, z);
      head.castShadow = false;
      this.group.add(head);
      this.lamps.push({ x, z, y, period: 9 + (i % 3) * 1.7, phase: i * 2.3 + 0.7, offExtra: 0, tagged: false, head, mat, lastOn: false });
    }
    const m = merged(parts); if (m) this.group.add(m);
  }

  private buildRivals() {
    for (let i = 0; i < 3; i++) {
      const model = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      model.applyLook(randomLook('gang', i % 2 === 1, () => 0.31 + i * 0.13));
      model.object.visible = false;
      model.whenReady.then(() => { if (!this.disposed && this.running) model.play('walk', 0); }).catch(() => {});
      this.group.add(model.object);
      this.rivals.push({ model, x: CX - 10 + i * 9, z: CZ - 8 + i * 7, target: i, yaw: 0 });
    }
    // Fall back to local rivals even if the city pedestrian system is absent.
    void (this.game as any).pedestrians?.peds;
  }

  /** Burning now? Each lamp cycles on its own period/phase; a rival reset
   *  pushes it into a longer dark stretch via offExtra. */
  private isOn(l: Lamp, t: number): boolean {
    if (l.offExtra > 0) return false;
    const onDur = l.period * 0.45;
    return ((t + l.phase) % l.period) < onDur;
  }

  private start() {
    if (this.running || this.disposed) return;
    const h = this.game.gfx?.timeOfDay ?? 20;
    if (!(h >= OPEN_H && h < CLOSE_H)) { this.game.hud.toast('TAG CLOSED', 'Open 18:00-23:00 - lamps burn after dark'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('STREETLAMP TAG', 'Get out of the car first'); return; }
    this.running = true; this.left = RUN_S; this.tagged = 0; this.checkAcc = 0; this.lastSig = -1;
    for (const l of this.lamps) { l.tagged = false; l.offExtra = 0; }
    for (let i = 0; i < this.rivals.length; i++) {
      const r = this.rivals[i]; r.x = CX - 12 + i * 10; r.z = CZ - 10 + i * 8; r.target = (i * 2) % LAMPS.length;
      r.model.object.visible = true; r.model.object.position.set(r.x, this.yAt(r.x, r.z), r.z);
      try { r.model.play('walk', 0); } catch { /* not ready yet */ }
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'streetlamp-tag', text: 'Tag 6 live lamps before they cycle off' });
    this.game.hud.toast('STREETLAMP TAG', 'Tag lamps while they burn - 6 lamps, 6 minutes');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
    this.syncRings(true);
  }

  stop() { this.endRun(false, 'Tag over'); }

  private endRun(ok: boolean, why: string) {
    if (!this.running) return;
    this.running = false; this.setHud('');
    for (const r of this.rivals) { r.model.object.visible = false; try { r.model.play('idle', 0); } catch { /* ignore */ } }
    this.syncRings(true);
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'streetlamp tag' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'streetlamp-tag' });
      this.game.hud.toast('ALL LAMPS TAGGED', `${PAY.gig} dollars - bright work`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'streetlamp-tag' });
      this.game.hud.toast('STREETLAMP TAG', why);
    }
  }

  private tagLamp(l: Lamp) {
    if (!this.running || l.tagged) return;
    if (!this.isOn(l, this.game.time)) {
      this.left -= PENALTY;
      this.game.hud.toast('DEAD LAMP', 'It already cycled off. -10 seconds');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.45 });
      if (this.left <= 0) this.endRun(false, 'Out of time');
      return;
    }
    l.tagged = true; this.tagged++;
    this.game.hud.toast(`LAMP TAGGED ${this.tagged}/${NEED}`, 'Burning bright - keep moving');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45 });
    if (this.tagged >= NEED) { this.endRun(true, ''); return; }
    this.syncRings(true);
  }

  /** 1 Hz: rivals reset the nearest untagged lamp they have reached. */
  private tick() {
    const t = this.game.time;
    for (const r of this.rivals) {
      // retarget if current target is tagged or done
      let target = this.lamps[r.target];
      if (!target || target.tagged) {
        let best = -1, bd = 1e12;
        for (let i = 0; i < this.lamps.length; i++) {
          if (this.lamps[i].tagged) continue;
          const d = (this.lamps[i].x - r.x) ** 2 + (this.lamps[i].z - r.z) ** 2;
          if (d < bd) { bd = d; best = i; }
        }
        if (best < 0) continue;
        r.target = best; target = this.lamps[best];
      }
      if ((target.x - r.x) ** 2 + (target.z - r.z) ** 2 < 4) {
        target.offExtra = 6; // dark for 6 s after the reset
        for (let k = 1; k < this.lamps.length; k++) { const nxt = this.lamps[(r.target + k) % this.lamps.length]; if (!nxt.tagged) { r.target = (r.target + k) % this.lamps.length; break; } }
        this.left -= PENALTY;
        this.game.hud.toast('LAMP RESET', 'A rival wiped that lamp. -10 seconds');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.35, position: new THREE.Vector3(target.x, target.y + 2, target.z) });
        if (this.left <= 0) { this.endRun(false, 'Out of time'); return; }
      }
    }
    for (const l of this.lamps) if (l.offExtra > 0) l.offExtra = Math.max(0, l.offExtra - 1);
  }

  private stepRivals(d: number) {
    for (const r of this.rivals) {
      const target = this.lamps[r.target];
      if (!target || target.tagged) continue;
      const dx = target.x - r.x, dz = target.z - r.z, dist = Math.hypot(dx, dz);
      if (dist < 0.5) continue;
      const speed = 2.6 + (r.target % 3) * 0.3;
      r.yaw = Math.atan2(dx, dz);
      r.x += Math.sin(r.yaw) * speed * d; r.z += Math.cos(r.yaw) * speed * d;
      const obj = r.model.object;
      obj.position.set(r.x, this.yAt(r.x, r.z), r.z);
      obj.rotation.y = r.yaw;
      try { r.model.locomote(speed); } catch { /* not ready */ }
    }
  }

  private refreshHeads() {
    const t = this.game.time;
    let sig = this.running ? 1 : 0;
    for (let i = 0; i < this.lamps.length; i++) {
      const l = this.lamps[i];
      const on = this.isOn(l, t);
      if (on !== l.lastOn) {
        l.lastOn = on;
        l.mat.color.setHex(l.tagged ? 0x3cdc5a : on ? 0xffd27a : 0x334455);
      }
      sig = sig * 2 + (l.tagged ? 2 : on ? 1 : 0);
    }
    if (sig !== this.lastSig) { this.lastSig = sig; this.syncRings(); }
  }

  private syncRings(force = false) {
    if (!this.rings) return;
    for (let i = 0; i < this.lamps.length; i++) {
      const l = this.lamps[i];
      _m.makeTranslation(l.x, l.y + 0.15, l.z);
      this.rings.setMatrixAt(i, _m);
      const on = this.isOn(l, this.game.time);
      this.rings.setColorAt(i, _col.setHex(l.tagged ? 0x3cdc5a : on ? 0xffd27a : 0x445566));
    }
    void force;
  }

  busy(): boolean { return this.running; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.refreshHeads();
    const p = this.game.player.position;
    const h = this.game.gfx?.timeOfDay ?? 20;
    if (this.running) {
      this.left -= d;
      if (this.game.player.vehicle || this.game.dead) { this.endRun(false, 'You left the tag'); return; }
      this.checkAcc += dt;
      if (this.checkAcc >= 1) { this.checkAcc = 0; this.tick(); }
      this.stepRivals(d);
      // blip on the nearest untagged lamp
      let bi = -1, bd = 1e12;
      for (let i = 0; i < this.lamps.length; i++) {
        if (this.lamps[i].tagged) continue;
        const dd = (this.lamps[i].x - p.x) ** 2 + (this.lamps[i].z - p.z) ** 2;
        if (dd < bd) { bd = dd; bi = i; }
      }
      if (bi >= 0) { this.blip.x = this.lamps[bi].x; this.blip.z = this.lamps[bi].z; this.game.frameBlips.push(this.blip); }
      this.setHud(`TAG ${this.tagged}/${NEED} - ${Math.ceil(Math.max(0, this.left))}s`);
      for (const l of this.lamps) {
        if (!l.tagged && (p.x - l.x) ** 2 + (p.z - l.z) ** 2 < 16) {
          (this.game as any).interact?.offer({
            id: 'streetlamp-tag-lamp', x: l.x, y: l.y + 1, z: l.z, r: 4, priority: 5,
            label: this.isOn(l, this.game.time) ? 'Tag the burning lamp' : 'Tag the dead lamp',
            act: () => this.tagLamp(l),
          });
          break;
        }
      }
      if ((p.x - SX) ** 2 + (p.z - SZ) ** 2 < 100) {
        (this.game as any).interact?.offer({ id: 'streetlamp-tag-stop', x: SX, y: this.yAt(SX, SZ) + 1, z: SZ, r: 10, priority: 3, label: 'Give up the tag', act: () => this.stop() });
      }
      if (this.left <= 0) this.endRun(false, 'Out of time');
      return;
    }
    this.setHud('');
    this.idleT += d;
    if (this.idleT > 0.5) { this.idleT = 0; this.syncRings(); } // slow idle pulse refresh, cheap
    if (h >= OPEN_H && h < CLOSE_H && !this.game.dead && !this.game.player.vehicle
      && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 100) {
      (this.game as any).interact?.offer({
        id: 'streetlamp-tag', x: SX, y: this.yAt(SX, SZ) + 1, z: SZ, r: 10, priority: 3,
        label: `Streetlamp Tag - ${PAY.gig} dollars, 6 lamps`,
        act: () => this.start(),
      });
      this.game.frameBlips.push(this.blip);
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, tagged: this.tagged, left: Math.ceil(this.left), lamps: this.lamps.length, burning: this.lamps.filter((l) => this.isOn(l, this.game.time)).length, rivals: this.rivals.length, pedestrians: (this.game as any).pedestrians ? true : false };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.rings?.dispose(); this.rings = null;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    for (const m of this.myMats) m.dispose();
    this.group.traverse((o) => { const mm = o as THREE.Mesh; if (mm.isMesh) mm.geometry.dispose(); });
    delete (this.game as any).streetlampTag;
  }
}
