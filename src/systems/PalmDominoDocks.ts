import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = 504.5, CZ = 436, NEAR = 300;
const N = 10, SPACING = 1.3, RUN_TIME = 150, FALL_MAX = 1.42;
const COLS = [0x2fd8ff, 0xffd23f, 0xff6a4d, 0x3cdc5a];
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _col = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, arr = new Float32Array(n * 3), c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, sx = 1, sy = 1, sz = 1, rx = 0, ry = 0, rz = 0): void {
  g.deleteAttribute('uv'); // PropKit uses vertex colours alone.
  const gg = g.toNonIndexed();
  if (rx) gg.rotateX(rx); if (ry) gg.rotateY(ry); if (rz) gg.rotateZ(rz);
  gg.scale(sx, sy, sz); gg.translate(x, y, z);
  list.push(tint(gg, hex));
}

/** Palm Flats Domino Docks: topple the first domino and the chain races down the quay. */
export class PalmDominoDocks implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private doms!: InstBatch;
  private ring!: InstHandle;
  private mainMesh: THREE.Mesh | null = null;
  private glowMesh: THREE.Mesh | null = null;
  private signMesh: THREE.Mesh | null = null;
  private glowMat: THREE.MeshBasicMaterial | null = null;
  private signMat: THREE.MeshStandardMaterial | null = null;
  private signTex: THREE.CanvasTexture | null = null;
  private signPanels: { w: number; h: number; x: number; y: number; z: number; ry: number; slot: number; text: string; m: THREE.Matrix4 }[] = [];
  private lastPose = new Array(N).fill(NaN);
  private lastGlow = 1;
  private car: Vehicle | null = null;
  private ped: CharacterModel | null = null;
  private disposed = false;
  private running = false;
  private phase: 'idle' | 'armed' | 'falling' | 'settling' = 'idle';
  private angles: number[] = new Array(N).fill(0);
  private fallen = 0;
  private current = -1;
  private timeLeft = 0;
  private chainAcc = 0;
  private penalized = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8ff', size: 9 };

  constructor(private game: Game) {
    (game as any).palmDominoDocks = this;
    this.group.name = 'palm-domino-docks';
    this.liveGroup.name = 'palm-domino-docks-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    this.game.gfx.scene.add(this.group);
    // At rest: only the DOMINO sign and one 2.5 m ring at 504.5, 436.
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'DOMINO', color: 0x2fd8ff });
    this.build();
    this.doms = inst.batch('box', N, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(0.72, 0.92, 0.18) });
    for (let i = 0; i < N; i++) this.doms.setColorAt(i, _col.setHex(COLS[i % COLS.length]));
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.showLine();
    this.setKitVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'domino-docks', name: 'DOMINO DOCKS', glyph: 'D', bg: '#1177aa',
        rows: () => [{ t: 'Palm Flats Domino Docks', s: this.running ? `${this.fallen}/10 down - ${Math.ceil(Math.max(0, this.timeLeft))}s` : `Entry ${PAY.petty} dollars - 6+ down pays ${PAY.job} dollars`, c: '#2fd8ff' },
          { t: 'Start the cascade', s: 'Topple only the first domino', act: () => this.start() }],
      });
    } catch { /* phone optional */ }
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private domZ(i: number) { return CZ - (N - 1) * SPACING / 2 + i * SPACING; }

  private spawnCar() {
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(508.5, 0.9, CZ + 10.5), 0, 0xff6a4d);
      v.input.handbrake = true;
      this.car = v;
    } catch { /* parked car is dressing only */ }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
  }

  private setKitVisible(v: boolean) {
    this.liveGroup.visible = v;
    if (this.doms) this.doms.visible = v;
  }

  private addProp(main: THREE.BufferGeometry[], glow: THREE.BufferGeometry[], kind: Parameters<typeof props.geometry>[0], x: number, y: number, z: number, ry: number, color: number, text: string, slot: number) {
    const b = props.geometry(kind, color);
    const propM = new THREE.Matrix4().compose(_p.set(x, y, z), _q.setFromEuler(_e.set(0, ry, 0)), _s);
    for (const src of [b.lit, b.metal]) if (src) { const g = src.clone(); g.applyMatrix4(propM); main.push(g); }
    if (b.glow) { const g = b.glow.clone(); g.applyMatrix4(propM); glow.push(g); }
    if (text && b.panels.length) { const pn = b.panels[0]; this.signPanels.push({ w: pn.w, h: pn.h, x: pn.x, y: pn.y, z: pn.z, ry: pn.ry, slot, text, m: propM.clone() }); }
  }

  private makeMesh(geo: THREE.BufferGeometry | null, mat: THREE.Material): THREE.Mesh | null {
    if (!geo) return null;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.liveGroup.add(mesh);
    return mesh;
  }

  private buildSign() {
    if (!this.signPanels.length) return;
    const W = 1024, H = 256;
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d'); if (!ctx) return;
    ctx.fillStyle = '#0a1220'; ctx.fillRect(0, 0, W, H);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const cols = ['#ff8a6a', '#5fe8ff', '#2fd8ff'];
    for (const p of this.signPanels) {
      let size = 110;
      ctx.font = `700 ${size}px Rajdhani, sans-serif`;
      while (size > 24 && ctx.measureText(p.text).width > W / 3 - 36) { size -= 6; ctx.font = `700 ${size}px Rajdhani, sans-serif`; }
      ctx.fillStyle = cols[p.slot % cols.length]; ctx.fillText(p.text, (p.slot + 0.5) * W / 3, H / 2);
    }
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    this.signTex = tex;
    this.signMat = mats.unique({ color: 0xffffff, map: tex, emissive: 0xffffff, emissiveIntensity: 0.85, roughness: 0.6 });
    this.signMat.emissiveMap = tex;
    const planes: THREE.BufferGeometry[] = [];
    for (const p of this.signPanels) {
      const g = new THREE.PlaneGeometry(p.w, p.h).toNonIndexed();
      const uv = g.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setX(i, (p.slot + uv.getX(i)) / 3);
      const local = new THREE.Matrix4().compose(new THREE.Vector3(p.x, p.y, p.z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, p.ry, 0)), new THREE.Vector3(1, 1, 1));
      g.applyMatrix4(p.m.clone().multiply(local));
      planes.push(g);
    }
    this.signMesh = this.makeMesh(mergeGeometries(planes, false), this.signMat);
    planes.forEach((g) => g.dispose());
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(2.4, 0.14, 15.4), 0xd9b98a, CX, 0.07, CZ);
    for (let i = 0; i < 9; i++) part(parts, new THREE.BoxGeometry(2.4, 0.05, 0.14), 0xb9976a, CX, 0.15, CZ - 7.2 + i * 1.8);
    part(parts, new THREE.BoxGeometry(0.2, 0.55, 15.4), 0xff6a4d, CX - 1.25, 0.27, CZ);
    part(parts, new THREE.BoxGeometry(0.24, 0.12, 15.4), 0x2fd8ff, CX - 1.25, 0.6, CZ);
    part(parts, new THREE.BoxGeometry(0.3, 0.18, 15.4), 0x2fd8ff, CX + 1.32, 0.09, CZ);
    part(parts, new THREE.BoxGeometry(0.5, 1.1, 0.5), 0xff6a4d, CX - 1.1, 0.55, CZ - 7.5);
    part(parts, new THREE.BoxGeometry(0.5, 1.1, 0.5), 0xff6a4d, CX - 1.1, 0.55, CZ + 7.5);
    part(parts, new THREE.BoxGeometry(0.56, 0.12, 0.56), 0x2fd8ff, CX - 1.1, 1.16, CZ - 7.5);
    part(parts, new THREE.BoxGeometry(0.56, 0.12, 0.56), 0x2fd8ff, CX - 1.1, 1.16, CZ + 7.5);
    part(parts, new THREE.BoxGeometry(0.12, 3.2, 0.12), 0x3a4a52, 501.6, 1.6, CZ - 5.2);
    part(glow, new THREE.BoxGeometry(0.5, 0.34, 0.5), 0x2fd8ff, 501.6, 3.35, CZ - 5.2);
    this.addProp(parts, glow, 'neon', 502.2, 4.2, CZ - 6.8, -Math.PI / 2, 0x2fd8ff, 'DOMINO', 2);
    this.addProp(parts, glow, 'lamp', 501.2, 0, CZ + 6.5, 0, 0x24332f, '', -1);
    this.addProp(parts, glow, 'floodlight', 508.2, 0, CZ + 6.5, -0.7, 0xf0b01c, '', -1);
    this.addProp(parts, glow, 'stall', 507.6, 0, CZ - 5.5, -0.2, 0xff6a4d, 'DOMINO DOCK', 0);
    this.addProp(parts, glow, 'desk', 507.2, 0, CZ + 5.5, 0.3, 0x1f5f6d, 'TICKETS', 1);
    this.addProp(parts, glow, 'cones', 501.4, 0, CZ + 6.8, 0.3, 0xf0621c, '', -1);
    this.mainMesh = this.makeMesh(mergeGeometries(parts, false), mats.std({ vertexColors: true, roughness: 0.85 }));
    parts.forEach((p) => p.dispose());
    this.glowMat = mats.uniqueBasic({ vertexColors: true });
    this.glowMesh = this.makeMesh(mergeGeometries(glow, false), this.glowMat);
    glow.forEach((p) => p.dispose());
    this.buildSign();
    try {
      const ped = new CharacterModel(MODELS.man);
      ped.applyLook(randomLook('worker', false, () => 0.4));
      ped.object.position.set(CX + 1.9, 0, CZ + 3.4);
      ped.object.rotation.y = -0.6;
      ped.whenReady.then(() => ped.play('idle', 0)).catch(() => {});
      this.liveGroup.add(ped.object);
      this.ped = ped;
    } catch { /* ped is dressing only */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private pose(i: number) {
    const a = this.angles[i];
    if (this.lastPose[i] === a) return;
    this.lastPose[i] = a;
    _e.set(a, 0, 0); _q.setFromEuler(_e);
    _p.set(CX, 0.14 + 0.46 * Math.cos(a), this.domZ(i) + 0.46 * Math.sin(a));
    _m.compose(_p, _q, _s);
    this.doms.setMatrixAt(i, _m);
    if (!this.doms.handles[i].visible) this.doms.handles[i].setVisible(true);
  }

  private showLine() {
    this.angles.fill(0); this.fallen = 0; this.current = -1; this.penalized = false;
    for (let i = 0; i < N; i++) this.pose(i);
  }

  busy(): boolean { return this.running; }

  start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'domino docks entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return;
    }
    this.running = true; this.phase = 'armed'; this.timeLeft = RUN_TIME; this.chainAcc = 0;
    this.showLine();
    this.setKitVisible(true);
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-domino-docks', text: 'Topple the first domino' });
    this.game.hud.toast('DOMINO DOCKS', 'Topple the first domino - the chain does the rest');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.running) return;
    this.running = false; this.phase = 'idle'; this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'palm-domino-docks' });
    this.showLine();
    this.setKitVisible(false);
    this.removeCar();
  }

  private topple(i: number, midRow: boolean) {
    if (!this.running || this.phase !== 'falling' || i <= this.current || i >= N) return;
    for (let k = this.current + 1; k < i; k++) { this.angles[k] = FALL_MAX; this.pose(k); }
    this.current = i; this.fallen = i + 1; this.angles[i] = 0.001; this.chainAcc = 0;
    this.pose(i);
    if (midRow) {
      this.penalized = true;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      try { this.game.wanted.addHeat(30); } catch { /* wanted optional */ }
      this.game.hud.toast('MID-ROW TOPPLE', '10 seconds lost - the quay noticed');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, this.domZ(i)) });
    }
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, this.domZ(i)) });
  }

  private pushFirst() {
    if (!this.running || this.phase !== 'armed') return;
    this.phase = 'falling'; this.current = 0; this.fallen = 1; this.angles[0] = 0.001; this.chainAcc = 0;
    this.pose(0);
    this.game.hud.toast('FIRST DOMINO DOWN', 'Watch it race down the quay');
  }

  private finish(ok: boolean) {
    this.running = false;
    if (ok && this.fallen >= 6 && !this.penalized) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'domino docks cascade' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'palm-domino-docks' });
      this.game.hud.toast('QUAY DOWN!', `${this.fallen}/10 down - +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: ok ? 'fail' : 'fail', id: 'palm-domino-docks' });
      this.game.hud.toast(ok ? 'NO PAYOUT' : 'CASCADE STOPPED', ok ? 'A mid-row topple cost the pay' : `${this.fallen}/10 down - 6+ pays`);
    }
    this.phase = 'idle'; this.setHud('');
    this.showLine();
    this.setKitVisible(false);
    this.removeCar();
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    const p0 = this.game.player.position;
    const ride = (this.game as any).flying?.position ?? this.game.player.vehicle?.position ?? p0;
    if (camD2 > NEAR * NEAR && (ride.x - CX) ** 2 + (ride.z - CZ) ** 2 > 60 * 60 && (p0.x - CX) ** 2 + (p0.z - CZ) ** 2 > 60 * 60) {
      if (this.group.visible) this.group.visible = false;
      return;
    }
    if (!this.group.visible) this.group.visible = true;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const d = Math.min(dt, 0.05);
    if (this.liveGroup.visible && this.glowMat) {
      const q = Math.round((0.9 + Math.sin(this.game.time * 2.4) * 0.25) * 20) / 20;
      if (q !== this.lastGlow) { this.lastGlow = q; this.glowMat.color.setScalar(q); }
    }
    if (this.running && this.ped && dx * dx + dz * dz < 120 * 120) this.ped.update(d);
    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) {
        this.game.hud.toast('TIME UP', `${this.fallen}/10 down`);
        this.finish(false);
      } else if (this.phase === 'falling' && this.current >= 0) {
        if (this.angles[this.current] < FALL_MAX) {
          this.angles[this.current] = Math.min(FALL_MAX, this.angles[this.current] + d * 4.6);
          this.pose(this.current);
        }
        this.chainAcc += d;
        if (this.chainAcc >= 0.18 && this.angles[this.current] >= 1.3) {
          this.chainAcc = 0;
          const next = this.current + 1;
          if (next >= N) { this.fallen = N; this.finish(true); return; }
          this.fallen = next + 1;
          this.current = next; this.angles[next] = 0.001; this.pose(next);
          (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.35, position: new THREE.Vector3(CX, 1, this.domZ(next)) });
        }
        this.setHud(`CASCADE ${Math.min(this.fallen, N)}/10 - ${Math.ceil(this.timeLeft)}s left`);
      } else if (this.phase === 'armed') {
        this.setHud(`READY - topple domino 1 - ${Math.ceil(this.timeLeft)}s left`);
      }
    }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (onFoot && !this.running && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 81) {
      (this.game as any).interact?.offer({
        id: 'palm-domino-start', x: CX, y: 1, z: this.domZ(0), r: 5, priority: 3,
        label: `Domino Docks - entry ${PAY.petty} dollars`, act: () => this.start(),
      });
    } else if (onFoot && this.running && this.phase === 'armed' && (p.x - CX) ** 2 + (p.z - this.domZ(0)) ** 2 < 25) {
      (this.game as any).interact?.offer({
        id: 'palm-domino-push', x: CX, y: 1, z: this.domZ(0), r: 4.5, priority: 4,
        label: 'Topple the first domino', act: () => this.pushFirst(),
      });
    } else if (onFoot && this.running && this.phase === 'falling' && this.current >= 0) {
      let best = -1, bestD = 12.25;
      for (let i = this.current + 2; i < N; i++) {
        const dd = (p.x - CX) ** 2 + (p.z - this.domZ(i)) ** 2;
        if (dd < bestD) { bestD = dd; best = i; }
      }
      if (best >= 0) {
        const bi = best;
        (this.game as any).interact?.offer({
          id: 'palm-domino-midrow', x: CX, y: 1, z: this.domZ(bi), r: 4, priority: 5,
          label: 'Topple a mid-row domino - 10s and heat', act: () => this.topple(bi, true),
        });
      }
    }
    if (!this.running) this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, phase: this.phase, fallen: this.fallen, timeLeft: Math.ceil(Math.max(0, this.timeLeft)) };
  }

  dispose() {
    this.disposed = true; this.running = false; this.setHud('');
    this.removeCar();
    this.game.gfx.scene.remove(this.group);
    this.mainMesh?.geometry.dispose();
    this.glowMesh?.geometry.dispose();
    this.signMesh?.geometry.dispose();
    this.glowMat?.dispose();
    this.signMat?.dispose();
    this.signTex?.dispose();
    try { this.doms.dispose(); this.ring.remove(); } catch { /* already gone */ }
    this.hud?.remove();
    delete (this.game as any).palmDominoDocks;
  }
}
