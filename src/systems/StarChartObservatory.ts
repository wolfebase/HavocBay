import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

/**
 * S2421 - Star Chart Observatory: the sky itself drifts, so the scope must be
 * tracked, not parked on a chart. A/D and W/S slew the tube, holding the lock
 * prompt on a star of the target constellation banks PAY.petty and grows the
 * chain; five in a chain pays PAY.job (PAY.score with no wrong star), and a
 * wrong star resets the chain and costs PAY.petty. Open 21:00-04:00.
 */
const CX = -1256, CZ = -1246, NEAR = 300, RUN_S = 240, DRIFT = 0.015;
const CONSTS: { name: string; az: number; pitch: number; off: [number, number][] }[] = [
  { name: 'Harbor Lyre', az: -1.1, pitch: 0.72, off: [[-0.28, 0.10], [-0.12, -0.08], [0.02, 0.14], [0.18, -0.10], [0.30, 0.08]] },
  { name: 'Twin Pines', az: 0.35, pitch: 0.95, off: [[-0.26, 0.12], [-0.10, -0.12], [0.06, 0.16], [0.20, -0.08], [0.32, 0.12]] },
  { name: 'Copper Fox', az: 1.75, pitch: 0.58, off: [[-0.30, -0.06], [-0.12, 0.14], [0.04, -0.12], [0.18, 0.14], [0.32, -0.04]] },
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const wrapPi = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

interface Star { az: number; pitch: number; kind: 'target' | 'decoy'; ci: number; idx: number; size: number }

export class StarChartObservatory implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private gy = 80.9;
  private yawG = new THREE.Group();
  private pitchG = new THREE.Group();
  private stars: Star[] = [];
  private starBatch: InstBatch | null = null;
  private reticle: ReturnType<typeof inst.add> | null = null;
  private peds: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#8ad8ff', size: 8 };
  private disposed = false;
  private running = false;
  private runT = 0;
  private az = 0.6;
  private pitch = 0.7;
  private skyAz = 0;
  private chain = 0;
  private segWrong = 0;
  private constIdx = 0;
  private starIdx = 0;
  private best = 0;
  private starVisible = false;

  constructor(private game: Game) {
    (game as any).starChartObservatory = this;
    this.group.name = 'star-chart-observatory';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* keep 80.9 */ }
    game.gfx.scene.add(this.group);
    this.buildStars();
    this.build();
    this.buildPeds();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try { this.best = Math.max(0, Number(localStorage.getItem('havocbay-star-chart-best')) || 0); } catch { /* first run */ }
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return this.gy;
  }

  private buildStars() {
    for (let ci = 0; ci < CONSTS.length; ci++)
      for (let i = 0; i < CONSTS[ci].off.length; i++)
        this.stars.push({ az: CONSTS[ci].az + CONSTS[ci].off[i][0], pitch: CONSTS[ci].pitch + CONSTS[ci].off[i][1], kind: 'target', ci, idx: i, size: 1.35 });
    let seed = 2421;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (let i = 0; i < 36; i++) this.stars.push({ az: -Math.PI + rnd() * Math.PI * 2, pitch: 0.18 + rnd() * 1.15, kind: 'decoy', ci: -1, idx: -1, size: 0.6 + rnd() * 0.7 });
  }

  private coloured(geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number): THREE.BufferGeometry {
    const g = geo.toNonIndexed();
    const c = new THREE.Color(color), n = g.attributes.position.count, arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    g.translate(x, y, z);
    return g;
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const gy = this.gy;
    // concrete pad + mount feet
    parts.push(this.coloured(new THREE.BoxGeometry(10, 0.35, 10), 0x6b7076, CX, gy + 0.17, CZ));
    parts.push(this.coloured(new THREE.CylinderGeometry(0.55, 0.7, 1.1, 10), 0x3a424a, CX, gy + 0.9, CZ));
    for (let i = 0; i < 3; i++) {
      const a = i * Math.PI * 2 / 3 + 0.4;
      parts.push(this.coloured(new THREE.BoxGeometry(0.28, 1.3, 0.28), 0x4a545e, CX + Math.cos(a) * 0.9, gy + 1.0, CZ + Math.sin(a) * 0.9));
    }
    // chart board post + tilted board (own mesh, lit by the floodlight)
    parts.push(this.coloured(new THREE.BoxGeometry(0.18, 1.3, 0.18), 0x5a4632, CX + 3.4, this.groundY(CX + 3.4, CZ + 3.2) + 0.65, CZ + 3.2));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.25 }));
      mesh.receiveShadow = true; mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // telescope: one merged tube in the pitch group, yaw group turns it
    this.yawG.position.set(CX, this.groundY(CX, CZ) + 1.45, CZ);
    const tube: THREE.BufferGeometry[] = [];
    const barrel = new THREE.CylinderGeometry(0.22, 0.26, 2.3, 12).rotateX(Math.PI / 2);
    tube.push(this.coloured(barrel, 0x24455e, 0, 0, 0.15));
    tube.push(this.coloured(new THREE.CylinderGeometry(0.30, 0.30, 0.22, 12).rotateX(Math.PI / 2), 0xd8b45a, 0, 0, 1.32));
    tube.push(this.coloured(new THREE.CylinderGeometry(0.10, 0.10, 0.7, 8).rotateX(Math.PI / 2), 0x1c1c20, 0, 0, -1.25));
    tube.push(this.coloured(new THREE.BoxGeometry(0.5, 0.3, 0.7), 0x39424a, 0, -0.35, -0.5));
    tube.push(this.coloured(new THREE.SphereGeometry(0.13, 10, 8), 0x8ad8ff, 0, 0, 1.45));
    const tGeo = mergeGeometries(tube, false);
    tube.forEach((g) => g.dispose());
    if (tGeo) {
      const scope = new THREE.Mesh(tGeo, mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.7, emissive: 0x113355, emissiveIntensity: 0.3 }));
      scope.castShadow = false; scope.matrixAutoUpdate = false; scope.updateMatrix();
      this.pitchG.add(scope);
    }
    this.yawG.add(this.pitchG);
    this.group.add(this.yawG);
    // chart board face
    const board = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.4, 0.08),
      mats.unique({ color: 0x10202e, roughness: 0.5, emissive: 0x2fa8ff, emissiveIntensity: 0.55 }));
    board.position.set(CX + 3.4, this.groundY(CX + 3.4, CZ + 3.2) + 1.75, CZ + 3.2); board.rotation.set(-0.35, -0.6, 0);
    this.group.add(board);
    props.add(this.group, 'stall', { x: CX + 8, y: this.groundY(CX + 8, CZ - 4), z: CZ - 4, rotY: -0.4, text: 'STAR CHART', color: 0x2fa8ff });
    props.add(this.group, 'lamp', { x: CX - 6, y: this.groundY(CX - 6, CZ + 2), z: CZ + 2, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX - 9, y: this.groundY(CX - 9, CZ - 6), z: CZ - 6, rotY: 0.7, color: 0xbfe8ff });
    props.add(this.group, 'crates', { x: CX + 6.5, y: this.groundY(CX + 6.5, CZ + 4.5), z: CZ + 4.5, rotY: 0.3, color: 0x2fa8ff });
    props.add(this.group, 'bench', { x: CX - 4, y: this.groundY(CX - 4, CZ + 6), z: CZ + 6, rotY: 0.2, color: 0x8a5a3a });
    this.starBatch = inst.batch('orb', this.stars.length, { owner: this.group });
    this.starBatch.visible = false;
    this.reticle = inst.add('ringThin', { x: CX, y: this.groundY(CX, CZ) + 0.06, z: CZ, scale: 2.2, color: 0x8ad8ff, owner: this.group });
    this.reticle.setVisible(false);
  }

  private buildPeds() {
    const spots: [number, number, number][] = [
      [CX - 2.2, CZ + 2.4, 2.6], [CX + 2.4, CZ + 2.0, -2.4], [CX + 5.2, CZ - 1.5, 1.2], [CX - 5.0, CZ - 3.0, 0.8],
    ];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(spots[i][0], this.groundY(spots[i][0], spots[i][1]), spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    }
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 21 || h < 4; }

  start() { this.startRun(true); }
  private startRun(free: boolean) {
    if (this.running || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('OBSERVATORY CLOSED', 'Open 21:00 to 04:00 - the chart board is lit all night'); return; }
    if (!free && !charge(this.game, PAY.petty, 'star chart entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return; }
    this.running = true; this.runT = RUN_S; this.chain = 0; this.segWrong = 0;
    this.constIdx = Math.floor(Math.random() * CONSTS.length); this.starIdx = 0;
    this.az = CONSTS[this.constIdx].az; this.pitch = CONSTS[this.constIdx].pitch;
    this.game.bus.emit('mission', { kind: 'start', id: 'star-chart', text: `Find ${CONSTS[this.constIdx].name}` });
    this.game.hud.toast('SCOPE LIVE', `Find ${CONSTS[this.constIdx].name} - ${RUN_S / 60} minutes`);
  }
  stop() { if (!this.running) return; this.running = false; this.setHud(''); }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private nearestStar(): { star: Star; dAz: number; dPitch: number; err: number } | null {
    let best: Star | null = null, bd = 1e9, ba = 0, bp = 0;
    for (const s of this.stars) {
      const da = wrapPi(s.az + this.skyAz - this.az), dp = s.pitch - this.pitch;
      const err = da * da + dp * dp;
      if (err < bd) { bd = err; best = s; ba = da; bp = dp; }
    }
    return best ? { star: best, dAz: ba, dPitch: bp, err: Math.sqrt(bd) } : null;
  }

  private tryLock() {
    if (!this.running) return;
    const n = this.nearestStar();
    if (!n || n.err > 0.075) { this.game.hud.toast('NO STAR', 'Slew the scope onto a bright star first'); return; }
    const s = n.star;
    if (s.kind === 'target' && s.ci === this.constIdx && s.idx === this.starIdx) {
      this.chain++; this.starIdx++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'star chart lock' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 2, CZ) });
      if (this.chain >= 5) {
        const clean = this.segWrong === 0;
        this.game.bus.emit('cash', { amount: clean ? PAY.score : PAY.job, reason: clean ? 'perfect star chart' : 'star chart chain of five' });
        this.game.hud.toast(clean ? 'PERFECT NIGHT' : 'CHAIN OF FIVE', `+${clean ? PAY.score : PAY.job} dollars - next constellation`);
        this.chain = 0; this.segWrong = 0; this.constIdx = (this.constIdx + 1) % CONSTS.length; this.starIdx = 0;
        this.game.bus.emit('mission', { kind: 'checkpoint', id: 'star-chart', text: CONSTS[this.constIdx].name });
      } else {
        this.game.hud.toast(`${CONSTS[this.constIdx].name} ${this.starIdx}/5`, `+${PAY.petty} dollars - chain ${this.chain}`);
      }
      if (this.chain > this.best) { this.best = this.chain; try { localStorage.setItem('havocbay-star-chart-best', String(this.best)); } catch { /* private mode */ } }
    } else {
      this.chain = 0; this.segWrong++;
      this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'wrong star' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/back_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 2, CZ) });
      this.game.hud.toast('WRONG STAR', `Chain reset - -${PAY.petty} dollars`);
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.running) this.setHud(''); return; }
    this.skyAz += d * DRIFT;
    // stars only at night (gfx.night 0..1); drift keeps them moving all the time
    const night = this.starBatch !== null && (this.game.gfx.night ?? 0) > 0.25;
    if (night !== this.starVisible) { this.starVisible = night; this.starBatch!.visible = night; }
    if (night && this.starBatch) {
      for (let i = 0; i < this.stars.length; i++) {
        const s = this.stars[i];
        const a = s.az + this.skyAz, r = Math.cos(s.pitch), R = 110;
        _m.makeScale(s.size, s.size, s.size);
        _m.setPosition(CX + Math.sin(a) * r * R, this.gy + Math.sin(s.pitch) * R, CZ + Math.cos(a) * r * R);
        this.starBatch.setMatrixAt(i, _m);
        this.starBatch.setColorAt(i, _c.setHex(s.kind === 'target' && s.ci === this.constIdx && s.idx === this.starIdx ? 0xffd23f : s.kind === 'target' ? 0x9fe8ff : 0xcfe4ff));
      }
    }
    if (near) {
      const p = this.game.player.position;
      const atScope = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 25;
      if (!this.running) {
        if (atScope) {
          if (this.open()) (this.game as any).interact?.offer({ id: 'star-chart-entry', x: CX, y: this.gy + 1, z: CZ, r: 5, priority: 4, label: `Use the scope - ${PAY.petty} dollars entry, 4 minutes`, act: () => this.startRun(false) });
          else (this.game as any).interact?.offer({ id: 'star-chart-closed', x: CX, y: this.gy + 1, z: CZ, r: 5, priority: 2, label: 'Star chart board - open 21:00 to 04:00', act: () => this.game.hud.toast('OBSERVATORY CLOSED', 'Open 21:00 to 04:00') });
        }
        if (this.reticle) this.reticle.setVisible(false);
        this.setHud('');
      } else {
        this.runT -= d;
        if (this.runT <= 0) { this.stop(); this.game.bus.emit('mission', { kind: 'fail', id: 'star-chart', text: 'The night ended' }); this.game.hud.toast('NIGHT OVER', `Best chain ${this.best}`); return; }
        if (this.game.input) {
          this.az = wrapPi(this.az + this.game.input.axis('KeyA', 'KeyD') * 0.55 * d);
          this.pitch = Math.max(0.12, Math.min(1.45, this.pitch + this.game.input.axis('KeyS', 'KeyW') * 0.45 * d));
        }
        if (atScope) (this.game as any).interact?.offer({ id: 'star-chart-lock', x: CX, y: this.gy + 1, z: CZ, r: 5, priority: 5, hold: 0.8, label: `Hold to lock star - ${CONSTS[this.constIdx].name} ${this.starIdx + 1}/5`, act: () => this.tryLock() });
        const n = this.nearestStar();
        const aligned = !!n && n.err < 0.075;
        if (this.reticle) { this.reticle.setVisible(true); this.reticle.setColor(aligned ? 0x3cdc5a : 0x8ad8ff); }
        const secs = Math.ceil(this.runT);
        this.setHud(`${CONSTS[this.constIdx].name} ${this.starIdx + 1}/5 - chain ${this.chain} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} - ${aligned ? 'LOCK READY' : 'slew A/D W/S'}`);
      }
      if (this.open()) this.game.frameBlips.push(this.blip);
    }
    this.yawG.rotation.y = this.az;
    this.pitchG.rotation.x = -(this.pitch - 0.55);
    const camDist2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    if (camDist2 < 120 * 120) for (const p of this.peds) p.update(d);
  }

  busy() { return this.running; }
  debug() { return { active: this.running, visible: this.group.visible, chain: this.chain, constellation: CONSTS[this.constIdx].name, open: this.open(), best: this.best }; }

  dispose() {
    this.disposed = true; this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.starBatch?.dispose();
    this.reticle?.remove();
    this.hud?.remove();
    delete (this.game as any).starChartObservatory;
  }
}
