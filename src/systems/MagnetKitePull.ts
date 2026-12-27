// clearing: 60
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 1453, CZ = 410, GY = 8.8;
const NEAR = 300;
const RUN_S = 240;
const POLE_X = [-20, -20, 20, 20], POLE_Z = [-22, 22, -22, 22];
// 8 rings: zigzag course the kite is steered through, x -36 .. +36
const RING_X = [-36, -27, -18, -9, 0, 9, 18, 27];
const RING_Z = [-14, 12, -12, 13, -13, 12, -11, 13];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();

interface Pole { x: number; z: number; north: boolean; crashCd: number }

export class MagnetKitePull implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private poles: Pole[] = [];
  private poleBatch!: InstBatch;
  private tipBatch!: InstBatch;
  private ringBatch!: InstBatch;
  private selRing: ReturnType<typeof inst.add> | null = null;
  private clearRing: ReturnType<typeof inst.add> | null = null;
  private kite = new THREE.Group();
  private kiteMat = mats.unique({ color: 0x22d3ee, emissive: 0x0e7490, emissiveIntensity: 0.7, side: THREE.DoubleSide, roughness: 0.5 });
  private myGeos: THREE.BufferGeometry[] = [];
  private propGroups: THREE.Object3D[] = [];
  private stringGeo = new THREE.BufferGeometry();
  private stringPos = new Float32Array(6);
  private peds: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#22d3ee', size: 8 };

  private running = false;
  private timeLeft = 0;
  private ringsHit = 0;
  private ringIdx = 0;
  private noCrash = true;
  private sel = 0;
  private selCd = 0;
  private kx = CX - 36; private ky = GY + 9; private kz = CZ;
  private vx = 0; private vz = 0;
  private lap = 0;
  private paidJob = false;

  constructor(private game: Game) {
    (game as any).magnetKitePull = this;
    this.group.name = 'magnet-kite-pull';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a5f3fc;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private p(kind: Parameters<typeof props.add>[1], o: Parameters<typeof props.add>[2]) {
    this.propGroups.push(props.add(this.group, kind, o));
  }
  private freePropGeos() {
    const seen = new Set<THREE.BufferGeometry>();
    for (const g of this.propGroups) g.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry && !seen.has(m.geometry)) { seen.add(m.geometry); m.geometry.dispose(); }
    });
    this.propGroups.length = 0;
  }
  private build() {
    this.p('stall', { x: CX - 16, z: CZ - 10, rotY: 0.5, text: 'MAGNET KITE', color: 0x22d3ee });
    this.p('lamp', { x: CX - 22, z: CZ - 4 });
    this.p('floodlight', { x: CX + 26, z: CZ - 18, rotY: -0.6 });
    this.p('crates', { x: CX - 20, z: CZ + 2, rotY: 0.3 });
    this.p('barrels', { x: CX + 24, z: CZ + 14, rotY: -0.4 });
    this.p('cones', { x: CX - 8, z: CZ - 16, rotY: 0.2 });
    // ground ring marking the clearing
    this.clearRing = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ, scale: 34, color: 0x22d3ee, owner: this.group });
    // 4 pole stations in ONE inst batch (pole body) + orb tips tinted by polarity
    this.poleBatch = inst.batch('pole', 4, { owner: this.group, base: _m.makeScale(0.55, 3.2, 0.55) });
    this.tipBatch = inst.batch('orb', 4, { owner: this.group, base: _m.makeScale(0.55, 0.55, 0.55) });
    for (let i = 0; i < 4; i++) {
      const x = CX + POLE_X[i], z = CZ + POLE_Z[i];
      this.poles.push({ x, z, north: i % 2 === 0, crashCd: 0 });
      _m.makeTranslation(x, GY + 1.6, z);
      this.poleBatch.setMatrixAt(i, _m);
      _m.makeTranslation(x, GY + 3.5, z);
      this.tipBatch.setMatrixAt(i, _m);
      this.tipBatch.setColorAt(i, _c.setHex(this.poles[i].north ? 0x38bdf8 : 0xff4444));
    }
    // rings as one hoop batch, always visible so the course reads on stream
    this.ringBatch = inst.batch('hoop', 8, { owner: this.group, base: _m.makeScale(2.2, 2.2, 2.2) });
    for (let i = 0; i < 8; i++) {
      _m.makeRotationX(Math.PI / 2);
      _m.setPosition(CX + RING_X[i], GY + 9, CZ + RING_Z[i]);
      this.ringBatch.setMatrixAt(i, _m);
      this.ringBatch.setColorAt(i, _c.setHex(0x22d3ee));
    }
    this.selRing = inst.add('ring', { x: this.poles[0].x, y: GY + 0.08, z: this.poles[0].z, scale: 3, color: 0xffd23f, owner: this.group });
    this.buildKite();
    // 4 kite flyers watching / helping at the stall
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(CX - 19 + i * 2.4, GY, CZ - 7 + (i % 2) * 1.6);
      m.object.rotation.y = 0.6 + i * 0.25;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.peds.push(m);
      this.group.add(m.object);
    }
  }

  private buildKite() {
    // diamond sail (two triangles), DoubleSide
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
      0, 0, 1.4, -1.1, 0, 0, 0.9, 0, -1.3, 0.9, 0, 0, -1.1, 0, 0,
    ]), 3));
    g.setIndex([0, 1, 2, 3, 4, 2]);
    g.computeVertexNormals();
    this.myGeos.push(g);
    const sail = new THREE.Mesh(g, this.kiteMat);
    sail.castShadow = false;
    this.kite.add(sail);
    // tail: merged small boxes on a string below the sail
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) {
      const p = new THREE.BoxGeometry(0.28, 0.28, 0.08).toNonIndexed();
      p.translate(0.15 * i, -0.55 * (i + 1), -0.1 * i);
      parts.push(p);
    }
    const tg = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (tg) {
      this.myGeos.push(tg);
      const tail = new THREE.Mesh(tg, mats.std({ color: 0xff5a7a, roughness: 0.6 }));
      tail.castShadow = false;
      this.kite.add(tail);
    }
    // string to the anchor post at the stall
    this.myGeos.push(this.stringGeo);
    this.stringGeo.setAttribute('position', new THREE.BufferAttribute(this.stringPos, 3));
    const line = new THREE.Line(this.stringGeo, mats.basic({ color: 0xdddddd }));
    line.frustumCulled = false;
    this.group.add(line);
    this.kite.position.set(this.kx, this.ky, this.kz);
    this.group.add(this.kite);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 17; }

  private start() {
    if (this.running || this.disposed || !this.open()) return;
    if (!charge(this.game, PAY.petty, 'magnet kite entry')) this.game.hud.toast('ENTRY WAIVED', 'No cash - fly it anyway');
    this.running = true; this.timeLeft = RUN_S; this.ringsHit = 0; this.ringIdx = 0;
    this.noCrash = true; this.paidJob = false; this.sel = 0; this.lap = 0;
    this.kx = CX - 36; this.kz = CZ; this.ky = GY + 9; this.vx = 0; this.vz = 0;
    this.poles.forEach((p) => { p.north = true; p.crashCd = 0; });
    this.refreshPoles();
    this.game.bus.emit('mission', { kind: 'start', id: 'magnet-kite-pull', text: 'Steer the kite through the rings' });
    this.game.hud.toast('MAGNET KITE', 'A/D picks a pole - hold E to flip it');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: _v.set(CX, GY + 2, CZ) });
  }

  private flipPole(i: number) {
    const p = this.poles[i]; if (!p) return;
    p.north = !p.north;
    this.tipBatch.setColorAt(i, _c.setHex(p.north ? 0x38bdf8 : 0xff4444));
    this.game.hud.toast(p.north ? 'POLE NORTH' : 'POLE SOUTH', p.north ? 'Kite is pulled toward it' : 'Kite is pushed away');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5, position: _v.set(p.x, GY + 3, p.z) });
  }

  private refreshPoles() {
    for (let i = 0; i < 4; i++) this.tipBatch.setColorAt(i, _c.setHex(this.poles[i].north ? 0x38bdf8 : 0xff4444));
    if (this.selRing) this.selRing.set(this.poles[this.sel].x, GY + 0.08, this.poles[this.sel].z, 3);
  }

  private end(ok: boolean) {
    const rings = this.ringsHit;
    if (rings >= 4 && !this.paidJob) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'four magnet kite rings' });
      this.game.hud.toast('FOUR RINGS', `+${PAY.job} dollars`);
    }
    if (rings >= 8 && this.noCrash) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'clean magnet kite run' });
      this.game.hud.toast('CLEAN RUN', `+${PAY.score} dollars - no pole crashes`);
    }
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'magnet-kite-pull' });
    this.running = false; this.setHud('');
  }

  private stepKite(d: number) {
    // forward wind + gentle centre pull keeps the kite in the clearing
    this.vx += (7.2 - this.vx) * Math.min(1, d * 0.8);
    this.vz += Math.sin(this.game.time * 0.7) * 0.7 * d;
    this.vz += (CZ - this.kz) * 0.05 * d;
    // polarity forces from all 4 poles (north attracts, south repels)
    for (const p of this.poles) {
      const dx = p.x - this.kx, dz = p.z - this.kz;
      const dist = Math.hypot(dx, dz);
      if (dist < 30 && dist > 0.01) {
        const f = (p.north ? 1 : -1) * 260 / (dist * 0.5 + 1.2);
        this.vx += (dx / dist) * f * d;
        this.vz += (dz / dist) * f * d;
      }
      // pole crash: only when low over the pole
      p.crashCd -= d;
      if (p.crashCd <= 0 && (dx * dx + dz * dz) < 2.6 * 2.6) {
        p.crashCd = 3; this.noCrash = false;
        const taken = takeUpTo(this.game, PAY.petty, 'kite hit a pole');
        this.game.hud.toast('POLE HIT', taken > 0 ? `-${taken} dollars` : 'Kite tangled on a pole');
        this.vz += (this.kz < p.z ? -1 : 1) * 9; this.vx += 4;
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_001.ogg', { volume: 0.5, position: _v.set(p.x, GY + 3, p.z) });
      }
    }
    this.vx = THREE.MathUtils.clamp(this.vx, 1.5, 11);
    this.vz = THREE.MathUtils.clamp(this.vz, -11, 11);
    this.kx += this.vx * d; this.kz += this.vz * d;
    this.ky = GY + 9 + Math.sin(this.game.time * 1.6) * 0.5;
    // next ring: thread it?
    const rx = CX + RING_X[this.ringIdx], rz = CZ + RING_Z[this.ringIdx];
    if ((this.kx - rx) ** 2 + (this.kz - rz) ** 2 < 2.1 * 2.1 && Math.abs(this.ky - (GY + 9)) < 2.4) {
      this.ringsHit++; this.ringIdx = (this.ringIdx + 1) % 8;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'magnet kite ring' });
      this.ringBatch.setColorAt(this.ringIdx === 0 ? 7 : this.ringIdx - 1, _c.setHex(0x7CFC9A));
      this.game.hud.toast(`RING ${this.ringsHit}`, `+${PAY.petty} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55, position: _v.set(rx, GY + 9, rz) });
    }
    // loop the course: respawn at the west end, keep the count
    if (this.kx > CX + 40) { this.kx = CX - 36; this.kz = CZ; this.vx = 0; this.vz = 0; this.lap++; }
    if (this.kz < CZ - 32 || this.kz > CZ + 32) this.vz = (this.kz < CZ ? 6 : -6);
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.game.frameBlips.push(this.blip);
    // idle kite drifts gently so the place is alive before a run
    if (!this.running) {
      this.kx = CX - 12 + Math.sin(this.game.time * 0.35) * 6;
      this.kz = CZ - 2 + Math.cos(this.game.time * 0.28) * 4;
      this.ky = GY + 8.5 + Math.sin(this.game.time * 1.4) * 0.4;
    } else {
      this.timeLeft -= dt;
      this.selCd -= dt;
      const ax = this.game.input.axis('KeyA', 'KeyD');
      if (ax !== 0 && this.selCd <= 0) { this.selCd = 0.25; this.sel = (this.sel + (ax > 0 ? 1 : 3)) % 4; this.refreshPoles(); }
      if (this.game.input.pressed('KeyA') || this.game.input.pressed('KeyD')) { /* axis handled above */ }
      // phone + desktop: the flip offer below is the hold-to-flip control
      this.stepKite(Math.min(dt, 0.05));
      // highlight only the next ring
      for (let i = 0; i < 8; i++) this.ringBatch.setColorAt(i, _c.setHex(i === this.ringIdx ? 0xffd23f : i < this.ringIdx ? 0x7CFC9A : 0x22d3ee));
      const secs = Math.max(0, Math.ceil(this.timeLeft));
      this.setHud(`RINGS ${this.ringsHit} - ${secs}s left - pole ${this.sel + 1} ${this.poles[this.sel].north ? 'NORTH' : 'SOUTH'}`);
      if (this.timeLeft <= 0) this.end(this.ringsHit >= 4);
    }
    this.kite.position.set(this.kx, this.ky, this.kz);
    this.kite.rotation.y = -Math.atan2(this.vz, this.vx) * 0.4 + Math.PI / 2;
    // string: kite -> anchor post at the stall
    this.stringPos[0] = this.kx; this.stringPos[1] = this.ky; this.stringPos[2] = this.kz;
    this.stringPos[3] = CX - 16; this.stringPos[4] = GY + 2.4; this.stringPos[5] = CZ - 10;
    this.stringGeo.attributes.position.needsUpdate = true;
    // peds only when close
    if (dx * dx + dz * dz < 120 * 120) for (const m of this.peds) m.update(dt);
    const p = this.game.player.position;
    const pd = (p.x - CX + 16) ** 2 + (p.z - CZ + 10) ** 2; // from the stall
    if (!this.running && !this.game.player.vehicle && !this.game.dead && pd < 49 && this.open()) {
      (this.game as any).interact?.offer({
        id: 'magnet-kite-stall', x: CX - 16, y: GY + 1, z: CZ - 10, r: 7, priority: 3,
        label: `Fly the magnet kite - ${PAY.petty} dollars`,
        act: () => this.start(),
      });
    }
    if (this.running && pd < 2600) {
      const sel = this.poles[this.sel];
      (this.game as any).interact?.offer({
        id: 'magnet-kite-flip', x: p.x, y: p.y + 1, z: p.z, r: 3, priority: 6, hold: 0.45,
        label: `Hold to flip pole ${this.sel + 1} (${sel.north ? 'NORTH' : 'SOUTH'})`,
        act: () => this.flipPole(this.sel),
      });
    }
    if (!this.running && !this.open()) this.setHud('');
  }

  stop() { if (this.running) this.end(false); }

  busy() { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, rings: this.ringsHit, sel: this.sel, kite: { x: Math.round(this.kx), y: Math.round(this.ky), z: Math.round(this.kz) }, open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.kiteMat.dispose();
    try { this.poleBatch?.dispose(); } catch { /* already disposed */ }
    try { this.tipBatch?.dispose(); } catch { /* already disposed */ }
    try { this.ringBatch?.dispose(); } catch { /* already disposed */ }
    this.selRing?.remove();
    this.selRing = null;
    this.clearRing?.remove();
    this.clearRing = null;
    this.hud?.remove();
    this.hud = null;
    this.freePropGeos();
    this.group.clear();
    this.game.gfx.scene.remove(this.group);
    this.peds.length = 0;
    delete (this.game as any).magnetKitePull;
  }
}
