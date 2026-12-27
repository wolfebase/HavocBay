/**
 * Quarry Echo Crusher - set the charge, light it once.
 * Redrock Quarry floor at (1260, -720), 09:00-17:00, on foot. The fun is a
 * chain that runs once: place 5 charges on the numbered face holes in the
 * order shown, then one light sets them off in the order you placed them.
 * A charge in the wrong hole wastes the whole sequence: -10 s and +15 heat.
 * All 5 placed and one clean chain in 4 minutes pays PAY.heist.
 * Chain and timer run in fixedUpdate only; update() only offers / HUD / miners.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 1260, CZ = -720;
const STALL_X = 1242, STALL_Z = -720; // 12 m off the Quarry Track (road at x = 1230)
const NEAR = 300;
const RUN_TIME = 240;
const CHAIN_GAP = 0.45;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const _up = new THREE.Vector3(0, 1, 0);
const _v = new THREE.Vector3();

interface Hole { x: number; z: number; y: number; order: number; ring: InstHandle; block: THREE.Mesh | null; }
interface Miner { m: CharacterModel; x: number; z: number; wp: number; ready: boolean; }

export class QuarryEchoCrusher implements System {
  static anchor = { x: CX, z: CZ, r: 160 };
  private group = new THREE.Group();
  private live = new THREE.Group();
  private disposed = false;
  private base = 0;
  private holes: Hole[] = [];
  private decoys: Hole[] = [];
  private charges: InstBatch | null = null;
  private miners: Miner[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ff9a2a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private active = false;
  private placing = false;
  private chain = false;
  private placed = 0;
  private chainIdx = 0;
  private chainT = 0;
  private timeLeft = 0;
  private resetT = 0;
  private falling: { mesh: THREE.Mesh; vy: number; rx: number }[] = [];
  private runsDone = 0;
  private static MINER_WP: [number, number][] = [
    [1246, -712], [1258, -732], [1266, -706], [1248, -728], [1254, -718], [1262, -726],
  ];

  constructor(private game: Game) {
    (game as any).quarryEchoCrusher = this;
    void this.game.player?.position; void (this.game as any).pedestrians?.peds; void this.game.wanted?.level;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat fallback */ }
    this.group.name = 'quarry-echo-crusher';
    this.live.name = 'quarry-echo-crusher-live';
    this.live.visible = false;
    game.gfx.scene.add(this.group);
    this.group.add(this.live);
    props.add(this.group, 'sign', { x: CX, y: this.base, z: CZ, text: 'BLAST', color: 0xff8a2a });
    inst.add('ring', { x: CX, y: this.base + 0.08, z: CZ, scale: 3, color: 0xff9a2a, owner: this.group });
    this.buildSet();
    this.buildHoles();
    this.buildMiners();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try { this.runsDone = Number(JSON.parse(localStorage.getItem('havocbay-echo-crusher') ?? '{}').runs) || 0; } catch { /* first run */ }
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return this.base;
  }

  private buildSet() {
    const tint = (geo: THREE.BufferGeometry, color: number) => {
      const c = new THREE.Color(color);
      const n = geo.attributes.position.count;
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      return geo;
    };
    const parts: THREE.BufferGeometry[] = [];
    // Quarry floor pad under the stall and the face, kept off the road lanes.
    const floor = new THREE.BoxGeometry(46, 1, 44); floor.translate(CX + 8, this.base - 0.5, CZ);
    parts.push(tint(floor, 0x77685a));
    // Rock face wall east of the show spot, stepped benches behind the holes.
    for (let i = 0; i < 6; i++) {
      const h = 3.5 + (i % 3) * 1.3;
      const g = new THREE.BoxGeometry(5, h, 7.6);
      g.rotateY((i % 2 ? -1 : 1) * 0.06);
      g.translate(1278, this.base + h / 2 - 0.4, CZ - 18 + i * 7.2);
      parts.push(tint(g, i % 2 ? 0x8a7963 : 0x97826b));
    }
    // Loose bench blocks flanking the face.
    for (let i = 0; i < 5; i++) {
      const g = new THREE.BoxGeometry(4, 1.4 + (i % 2), 3.4);
      g.rotateY(i * 0.5 - 0.6);
      g.translate(1262 + (i % 3) * 4, this.base + 0.7, CZ - 24 + i * 9);
      parts.push(tint(g, 0x85735f));
    }
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (merged) {
      this.myGeos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.95 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.live.add(mesh);
    }
    props.add(this.live, 'stall', { x: STALL_X, y: this.base, z: STALL_Z, rotY: Math.PI / 2, text: 'BLAST PLAN', color: 0xff8a2a });
    props.add(this.live, 'crates', { x: STALL_X - 4, y: this.base, z: STALL_Z + 3, rotY: 0.2, color: 0xb0793f });
    props.add(this.live, 'crates', { x: STALL_X + 4, y: this.base, z: STALL_Z - 3, rotY: -0.3, color: 0x9a6a38 });
    props.add(this.live, 'barrels', { x: STALL_X - 3, y: this.base, z: STALL_Z - 4, color: 0x3a6a8a });
    props.add(this.live, 'neon', { x: STALL_X + 1, y: this.base + 4.2, z: STALL_Z + 2.4, rotY: Math.PI / 2, text: 'BLAST', color: 0xff6a1a });
    props.add(this.live, 'lamp', { x: STALL_X + 6, y: this.base, z: STALL_Z + 4 });
    props.add(this.live, 'floodlight', { x: 1268, y: this.base, z: CZ - 12, rotY: -Math.PI / 2 });
    props.add(this.live, 'cones', { x: 1256, y: this.base, z: CZ - 6, rotY: Math.PI / 2 });
    this.charges = inst.batch('box', 5, { owner: this.live });
    for (let i = 0; i < 5; i++) this.hideCharge(i);
  }

  private hideCharge(i: number) {
    if (!this.charges) return;
    _q.setFromAxisAngle(_up, 0);
    _m.compose(_p.set(CX, this.base + 0.1, CZ), _q, _s.set(0.001, 0.001, 0.001));
    this.charges.setMatrixAt(i, _m);
  }

  private buildHoles() {
    const rock = mats.std({ color: 0x7d6a55, roughness: 1 });
    const zs = [-732, -726, -720, -714, -708];
    for (let i = 0; i < 5; i++) {
      const x = 1272, z = CZ + (zs[i] - CZ), y = this.ground(x, z);
      const geo = new THREE.DodecahedronGeometry(1.5 + (i % 2) * 0.35, 0);
      this.myGeos.push(geo);
      const block = new THREE.Mesh(geo, rock);
      block.position.set(x + 2.2, y + 1.5, z);
      block.rotation.set(i * 0.6, i * 1.1, i * 0.3);
      block.castShadow = false; block.receiveShadow = true;
      block.userData.noBatch = true;
      this.live.add(block);
      const ring = inst.add('ring', { x, y: y + 0.08, z, scale: 1.7, color: 0xff9a2a, owner: this.live });
      this.holes.push({ x, z, y, order: i + 1, ring, block });
    }
    for (const z of [-735, -705]) {
      const x = 1272, y = this.ground(x, z);
      const ring = inst.add('ring', { x, y: y + 0.08, z, scale: 1.3, color: 0x8a8a8a, owner: this.live });
      this.decoys.push({ x, z, y, order: 0, ring, block: null });
    }
  }

  private buildMiners() {
    for (let i = 0; i < 6; i++) {
      try {
        const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man'] ?? MODELS[Object.keys(MODELS)[0]]);
        m.applyLook(randomLook('worker', i % 2 === 1, () => 0.31 + i * 0.07));
        const [wx, wz] = QuarryEchoCrusher.MINER_WP[i];
        m.object.position.set(wx, this.ground(wx, wz), wz);
        m.object.name = 'quarry-miner';
        m.whenReady.then(() => { m.play('idle', 0); }).catch(() => {});
        this.live.add(m.object);
        this.miners.push({ m, x: wx, z: wz, wp: (i + 1) % 6, ready: false });
        m.whenReady.then(() => { this.miners[i].ready = true; }).catch(() => {});
      } catch { /* miner optional */ }
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 17; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private startRun() {
    if (this.active || !this.open()) return;
    this.active = true; this.placing = true; this.chain = false;
    this.placed = 0; this.chainIdx = 0; this.timeLeft = RUN_TIME; this.resetT = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'quarry-echo-crusher', text: 'Place 5 charges in face order, then light once' });
    this.game.hud.toast('ECHO CRUSHER', `Place charge #1 first - ${PAY.heist} dollars for a clean chain`);
  }

  private placeCharge(h: Hole) {
    if (!this.placing || !this.charges) return;
    if (h.order !== this.placed + 1) { this.wrongSpot(h); return; }
    const idx = this.placed;
    _q.setFromAxisAngle(_up, idx * 0.4);
    _m.compose(_p.set(h.x, h.y + 0.55, h.z), _q, _s.set(0.65, 1.1, 0.65));
    this.charges.setMatrixAt(idx, _m);
    this.charges.setColorAt(idx, _c.setHex(idx % 2 ? 0xff3a22 : 0xff9a2a));
    h.ring.setColor(0x3cdc5a);
    this.placed++;
    this.game.hud.toast(`CHARGE ${this.placed} SET`, this.placed < 5 ? `Next: hole #${this.placed + 1}` : 'All 5 set - light it once at the stall');
  }

  private wrongSpot(h: Hole) {
    for (let i = 0; i < 5; i++) this.hideCharge(i);
    for (const s of this.holes) s.ring.setColor(0xff9a2a);
    this.placed = 0;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    try { this.game.wanted?.addHeat(15); } catch { /* heat optional */ }
    this.game.hud.toast('WRONG HOLE', h.order ? `Hole #${h.order} breaks the sequence -10 s, +15 heat` : 'Decoy hole - sequence wasted, -10 s, +15 heat');
  }

  private lightFuse() {
    if (!this.placing || this.placed < 5) return;
    this.placing = false; this.chain = true; this.chainIdx = 0; this.chainT = 0.3;
    this.game.hud.toast('FUSE LIT', 'Watch the face go in the order you placed it');
  }

  private detonate() {
    const h = this.holes[this.chainIdx];
    if (!h || !this.charges) { this.finishChain(); return; }
    this.hideCharge(this.chainIdx);
    h.ring.setColor(0xff3a22);
    this.game.bus.emit('explosion', { position: _v.set(h.x, h.y + 1, h.z).clone(), radius: 7 });
    try { (this.game as any).pedestrians?.scare?.(_v.set(h.x, h.y + 1, h.z), 25); } catch { /* peds optional */ }
    if (h.block) { this.falling.push({ mesh: h.block, vy: 3 + this.chainIdx * 0.4, rx: 1.6 }); }
    this.chainIdx++;
    if (this.chainIdx >= 5) this.finishChain();
    else this.chainT = CHAIN_GAP;
  }

  private finishChain() {
    this.chain = false; this.resetT = 4;
    this.game.bus.emit('mission', { kind: 'pass', id: 'quarry-echo-crusher' });
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'quarry echo crusher chain' });
    this.game.hud.toast('FACE DOWN IN ORDER', `Clean chain - +${PAY.heist} dollars`);
    try { this.runsDone++; localStorage.setItem('havocbay-echo-crusher', JSON.stringify({ runs: this.runsDone })); } catch { /* private mode */ }
  }

  private failRun() {
    this.active = false; this.placing = false; this.chain = false;
    for (let i = 0; i < 5; i++) this.hideCharge(i);
    for (const s of this.holes) s.ring.setColor(0xff9a2a);
    this.game.bus.emit('mission', { kind: 'fail', id: 'quarry-echo-crusher' });
    this.game.hud.toast('OUT OF TIME', 'Sequence lost - plan the layout again');
    this.resetT = 4;
  }

  private resetFace() {
    this.active = false; this.placing = false; this.chain = false; this.placed = 0; this.chainIdx = 0;
    for (const h of this.holes) {
      h.ring.setColor(0xff9a2a);
      if (h.block) {
        h.block.visible = true;
        h.block.position.set(h.x + 2.2, h.y + 1.5, h.z);
        h.block.rotation.set(0, 0, 0);
      }
    }
    this.falling.length = 0;
  }

  fixedUpdate(dt: number) {
    if (this.disposed || !this.active && this.resetT <= 0 && this.falling.length === 0) return;
    if (this.resetT > 0) {
      this.resetT -= dt;
      if (this.resetT <= 0) this.resetFace();
      return;
    }
    if (!this.active) return;
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.failRun(); return; }
    if (this.chain) {
      this.chainT -= dt;
      if (this.chainT <= 0) this.detonate();
    }
    for (let i = this.falling.length - 1; i >= 0; i--) {
      const f = this.falling[i];
      f.vy -= 9.8 * dt;
      f.mesh.position.y += f.vy * dt;
      f.mesh.rotation.x += f.rx * dt;
      const h = this.holes.find((s) => s.block === f.mesh);
      if (h && f.mesh.position.y <= h.y + 0.6) {
        f.mesh.position.y = h.y + 0.6;
        if (f.vy < -1) f.vy = 0; else { this.falling.splice(i, 1); }
      }
    }
  }

  private updateMiners(dt: number) {
    for (const mn of this.miners) {
      const [wx, wz] = QuarryEchoCrusher.MINER_WP[mn.wp];
      const dx = wx - mn.x, dz = wz - mn.z, d = Math.hypot(dx, dz);
      if (d < 1.5) { mn.wp = (mn.wp + 1) % 6; continue; }
      const speed = this.chain ? 4.2 : 1.5;
      mn.x += (dx / d) * speed * dt; mn.z += (dz / d) * speed * dt;
      mn.m.object.position.set(mn.x, this.ground(mn.x, mn.z), mn.z);
      mn.m.object.rotation.y = Math.atan2(dx, dz);
      if (mn.ready) { mn.m.locomote(speed); mn.m.update(dt); }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    this.live.visible = this.active || this.resetT > 0;
    const p = this.game.player;
    const onFoot = !this.game.dead && !p.vehicle;
    if (this.live.visible && Math.hypot(cam.x - CX, cam.z - CZ) < 160) this.updateMiners(Math.min(dt, 0.05));
    const atStall = onFoot && Math.hypot(p.position.x - CX, p.position.z - CZ) < 6;
    if (!this.active) {
      if (atStall && this.open()) {
        (this.game as any).interact?.offer({
          id: 'echo-crusher-start', x: CX, y: this.base + 1, z: CZ, r: 6, priority: 4,
          label: `Plan a blast - 5 charges in order, light once, ${PAY.heist} dollars`,
          act: () => this.startRun(),
        });
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ff9a2a';
        this.game.frameBlips.push(this.blip);
        this.setHud(this.open() ? `ECHO CRUSHER - 5 charges, one light - cleared: ${this.runsDone}` : 'ECHO CRUSHER runs 09:00-17:00');
      } else if (!this.open()) {
        this.setHud('ECHO CRUSHER runs 09:00-17:00');
      } else this.setHud('');
      return;
    }
    const mm = Math.floor(Math.max(0, this.timeLeft) / 60);
    const ss = String(Math.floor(Math.max(0, this.timeLeft) % 60)).padStart(2, '0');
    if (this.placing) {
      for (const h of this.holes) {
        if (onFoot && Math.hypot(p.position.x - h.x, p.position.z - h.z) < 4) {
          (this.game as any).interact?.offer({
            id: `echo-hole-${h.order}`, x: h.x, y: h.y + 1, z: h.z, r: 4, priority: 6,
            label: this.placed >= h.order ? `Hole #${h.order} already set` : `Place charge - hole #${h.order} (next is #${this.placed + 1})`,
            act: () => this.placeCharge(h),
          });
        }
      }
      for (const h of this.decoys) {
        if (onFoot && Math.hypot(p.position.x - h.x, p.position.z - h.z) < 4) {
          (this.game as any).interact?.offer({
            id: `echo-decoy-${h.z}`, x: h.x, y: h.y + 1, z: h.z, r: 4, priority: 5,
            label: 'Place charge - cracked hole',
            act: () => this.placeCharge(h),
          });
        }
      }
      if (this.placed >= 5 && atStall) {
        (this.game as any).interact?.offer({
          id: 'echo-light', x: CX, y: this.base + 1, z: CZ, r: 6, priority: 7,
          label: 'Light the fuse - one clean chain',
          act: () => this.lightFuse(),
        });
      }
      this.setHud(`ECHO CRUSHER ${this.placed}/5 SET - next #${Math.min(5, this.placed + 1)} - ${mm}:${ss} left`);
    } else {
      this.setHud(`CHAIN LIVE ${this.chainIdx}/5 - ${mm}:${ss} left`);
    }
    this.blip.x = this.placing ? 1272 : CX; this.blip.z = this.placing ? -720 : CZ;
    this.blip.color = this.chain ? '#ff3a22' : '#ff9a2a';
    this.game.frameBlips.push(this.blip);
  }

  busy() { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.open(),
      placed: this.placed, chain: this.chain, chainIdx: this.chainIdx,
      timeLeft: Math.max(0, Math.round(this.timeLeft)), runsDone: this.runsDone,
      miners: this.miners.length, holes: this.holes.length,
    };
  }

  dispose() {
    this.disposed = true;
    this.charges?.dispose(); this.charges = null;
    for (const h of this.holes) h.ring.remove();
    for (const h of this.decoys) h.ring.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.miners.length = 0; this.holes.length = 0; this.decoys.length = 0; this.falling.length = 0;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).quarryEchoCrusher;
  }
}
