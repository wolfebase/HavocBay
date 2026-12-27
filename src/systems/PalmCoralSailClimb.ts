/**
 * S4096 - Palm Coral Sail Climb: push your luck up the sail.
 * A coral sail front on the pavement north of street z = -328 bellies with
 * the wind. One offer starts a 150-second Gust Bank climb for PAY.petty.
 * Tap to climb a rung only while the sail bellies - a dead-sail tap costs
 * 10 s. Each rung grows the pot (25, 35, 45, 55, 65, 75 = PAY.gig at the
 * top). Bank any time for the pot, or hold out for the top: a gust drops
 * an unbanked pot and adds 15 heat. First gust 32 s in, then every 28 s,
 * with a 4 s warning. Lanes stay free; the parked car sits at the kerb.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 464, CZ = -312;
const SAIL_X = 458;
const NEAR = 300;
const RUN_S = 150, MISS_COST = 10;
const FIRST_GUST = 32, GUST_EVERY = 28, GUST_WARN = 4;
const GAINS = [25, 35, 45, 55, 65, 75];
const RUNG_Y = [1.3, 2.35, 3.4, 4.45, 5.5, 6.55];
const BELLY_S = 6.5, DEAD_S = 5;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _one = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();

interface SailPart { x: number; y: number; z: number; sx: number; sy: number; sz: number; hex: number; bulge: number }

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class PalmCoralSailClimb implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private standingGeo: THREE.BufferGeometry | null = null;
  private glowGeo: THREE.BufferGeometry | null = null;
  private sailBatch!: InstBatch;
  private sailParts: SailPart[] = [];
  private lastBulge = -1;
  private lampGeo = new THREE.SphereGeometry(0.22, 10, 8);
  private lampMat = mats.unique({ color: 0x113333, emissive: 0x35e0ff, emissiveIntensity: 1.2, roughness: 0.4 });
  private lampMesh: THREE.Mesh;
  private signGeo: THREE.PlaneGeometry | null = null;
  private signTex: THREE.CanvasTexture | null = null;
  private signMat: THREE.MeshBasicMaterial | null = null;
  private restRing: InstHandle;
  private rungMarks: InstBatch;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ff7a5c', size: 9 };
  private live = false;
  private deadline = 0;
  private startT = 0;
  private nextGust = 0;
  private gustWarned = false;
  private rung = 0;
  private pot = 0;
  private belly = 0.4;
  private bellyTarget = 1;
  private phaseT = 0;
  private climbCool = 0;
  private lampRed = false;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).palmCoralSailClimb = this;
    this.group.name = 'palm-coral-sail-climb';
    this.buildMerged();
    this.buildSailBatch();
    this.lampMesh = new THREE.Mesh(this.lampGeo, this.lampMat);
    this.lampMesh.position.set(SAIL_X - 1.9, 8.9, CZ);
    this.lampMesh.castShadow = false;
    this.group.add(this.lampMesh);
    this.restRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0xff7a5c, owner: this.group });
    this.rungMarks = inst.batch('ring', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(1.1, 1.1, 1.1) });
    this.rungMarks.visible = false;
    for (let i = 0; i < 6; i++) {
      _m.makeTranslation(SAIL_X - 2.1, RUNG_Y[i], CZ);
      this.rungMarks.setMatrixAt(i, _m);
      this.rungMarks.setColorAt(i, _c.setHex(0x35e0ff));
    }
    game.gfx.scene.add(this.group);
    this.spawnKerbCar();
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb09a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.live) this.end(false, 'dead'); });
  }

  private spawnKerbCar() {
    this.clearCar();
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports';
    this.car = this.game.spawnVehicle(kind, new THREE.Vector3(476, 0.9, -321.5), Math.PI / 2, 0x2fd8c8);
    this.car.input.handbrake = true;
  }

  private clearCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  private buildMerged() {
    const standing: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) => {
      const t = g.toNonIndexed(); t.deleteAttribute('uv');
      if (rx) t.rotateX(rx); if (ry) t.rotateY(ry); if (rz) t.rotateZ(rz);
      t.translate(x, y, z); standing.push(tint(t, hex));
    };
    add(new THREE.BoxGeometry(3, 0.4, 10.4), SAIL_X, 0.2, CZ, 0x8a9098);
    add(new THREE.CylinderGeometry(0.22, 0.3, 10.5, 8), SAIL_X, 5.25, CZ, 0x6b4a33);
    add(new THREE.BoxGeometry(0.55, 0.55, 0.55), SAIL_X, 10.65, CZ, 0xffd23f);
    add(new THREE.CylinderGeometry(0.13, 0.13, 10.4, 6), SAIL_X + 0.9, 5.2, CZ, 0x5a6068);
    add(new THREE.CylinderGeometry(0.13, 0.13, 10.4, 6), SAIL_X - 0.9, 5.2, CZ, 0x5a6068);
    add(new THREE.BoxGeometry(0.2, 7.4, 0.2), SAIL_X - 1.25, 3.7, CZ - 4.2, 0x2a6fd8);
    add(new THREE.BoxGeometry(0.2, 7.4, 0.2), SAIL_X - 1.25, 3.7, CZ + 4.2, 0x2a6fd8);
    for (let i = 0; i < 6; i++) add(new THREE.BoxGeometry(0.16, 0.16, 8.6), SAIL_X - 1.25, RUNG_Y[i], CZ, 0xffd23f);
    add(new THREE.BoxGeometry(2.2, 0.35, 9.4), SAIL_X - 0.7, 7.15, CZ, 0x8a9098);
    add(new THREE.BoxGeometry(0.2, 1.1, 0.2), SAIL_X - 1.7, 7.7, CZ - 4.4, 0x2a6fd8);
    add(new THREE.BoxGeometry(0.2, 1.1, 0.2), SAIL_X - 1.7, 7.7, CZ + 4.4, 0x2a6fd8);
    let signPanel: { w: number; h: number; lx: number; ly: number; lz: number; ry: number; ox: number; oy: number; oz: number } | null = null;
    const addProp = (kind: 'neon' | 'lamp' | 'floodlight' | 'stall' | 'desk' | 'cones', x: number, y: number, z: number, rotY: number, color: number) => {
      const b = props.geometry(kind, color);
      _m.compose(_p.set(x, y, z), _q.setFromAxisAngle(_up, rotY), _one);
      const norm = (g: THREE.BufferGeometry) => { let cl = g.clone(); if (cl.index) { const ni = cl.toNonIndexed(); cl.dispose(); cl = ni; } for (const k of Object.keys(cl.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'color') cl.deleteAttribute(k); cl.applyMatrix4(_m); return cl; };
      for (const g of [b.lit, b.metal]) if (g) standing.push(norm(g));
      if (b.glow) glow.push(norm(b.glow));
      if (kind === 'neon' && b.panels.length) { const p = b.panels[0]; signPanel = { w: p.w, h: p.h, lx: p.x, ly: p.y, lz: p.z, ry: p.ry, ox: x, oy: y, oz: z }; }
    };
    addProp('neon', 456, 4.6, CZ - 3.4, Math.PI / 2, 0x35e0ff);
    addProp('lamp', 470, 0, CZ + 4.5, 0, 0xffe0b0);
    addProp('floodlight', 472, 0, CZ - 4.5, Math.PI, 0xffffff);
    addProp('stall', 470, 0, CZ + 3, -Math.PI / 2, 0xff7a5c);
    addProp('desk', 467, 0, CZ + 4.6, -Math.PI / 2, 0xff7a5c);
    addProp('cones', 456, 0, CZ + 5.5, Math.PI / 2, 0xff7a2a);
    const standingGeo = mergeGeometries(standing, false);
    standing.forEach((p) => p.dispose());
    if (standingGeo) {
      this.standingGeo = standingGeo;
      const mesh = new THREE.Mesh(standingGeo, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.1 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.name = 'coral-sail-merged';
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const glowGeo = mergeGeometries(glow, false);
    glow.forEach((p) => p.dispose());
    if (glowGeo) {
      this.glowGeo = glowGeo;
      const mesh = new THREE.Mesh(glowGeo, mats.basic({ vertexColors: true }));
      mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    if (signPanel) this.buildSign(signPanel);
  }

  private buildSign(p: { w: number; h: number; lx: number; ly: number; lz: number; ry: number; ox: number; oy: number; oz: number }) {
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 128;
    const ctx = cv.getContext('2d'); if (!ctx) return;
    ctx.fillStyle = '#0a0b10'; ctx.fillRect(0, 0, 512, 128);
    ctx.font = '700 84px "Bebas Neue", Rajdhani, "Arial Narrow", sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.shadowColor = '#35e0ff'; ctx.shadowBlur = 18; ctx.strokeStyle = '#35e0ff'; ctx.lineWidth = 5;
    ctx.strokeText('SAIL', 256, 68);
    ctx.shadowBlur = 0; ctx.strokeStyle = '#ffeef6'; ctx.lineWidth = 2;
    ctx.strokeText('SAIL', 256, 68);
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
    this.signTex = tex;
    this.signMat = mats.uniqueBasic({ map: tex, side: THREE.DoubleSide });
    this.signGeo = new THREE.PlaneGeometry(p.w, p.h);
    const mesh = new THREE.Mesh(this.signGeo, this.signMat);
    const rotY = Math.PI / 2;
    const cos = Math.cos(rotY), sin = Math.sin(rotY);
    mesh.position.set(p.ox + p.lx * cos + p.lz * sin, p.oy + p.ly, p.oz - p.lx * sin + p.lz * cos);
    mesh.rotation.y = rotY + p.ry;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildSailBatch() {
    const parts: SailPart[] = [];
    for (let i = 0; i < 8; i++) {
      const z = CZ - 4.1175 + i * 1.1775;
      parts.push({ x: SAIL_X, y: 5.6, z, sx: 0.22, sy: 6.4, sz: 1.1775, hex: 0xff7a5c, bulge: Math.sin(Math.PI * (i + 0.5) / 8) });
    }
    for (const z of [CZ - 3.3, CZ - 1.1, CZ + 1.1, CZ + 3.3]) {
      parts.push({ x: SAIL_X, y: 5.6, z, sx: 0.26, sy: 6.4, sz: 0.22, hex: 0xffb09a, bulge: Math.sin(Math.PI * (z - (CZ - 4.7)) / 9.4) });
    }
    for (const y of [3.6, 5.1, 6.6]) parts.push({ x: SAIL_X, y, z: CZ, sx: 0.26, sy: 0.18, sz: 9.4, hex: 0x35e0ff, bulge: 0.5 });
    parts.push({ x: SAIL_X, y: 8.9, z: CZ, sx: 0.32, sy: 0.5, sz: 9.4, hex: 0xffe0d0, bulge: 0.5 });
    parts.push({ x: SAIL_X, y: 2.3, z: CZ, sx: 0.32, sy: 0.5, sz: 9.4, hex: 0xc94a3c, bulge: 0.5 });
    this.sailParts = parts;
    this.sailBatch = inst.batch('box', parts.length, { owner: this.group });
    for (let i = 0; i < parts.length; i++) {
      _m.compose(_p.set(parts[i].x, parts[i].y, parts[i].z), _q.identity(), _s.set(parts[i].sx, parts[i].sy, parts[i].sz));
      this.sailBatch.setMatrixAt(i, _m);
      this.sailBatch.setColorAt(i, _c.setHex(parts[i].hex));
    }
  }

  private stepSail() {
    const q = Math.round(this.belly * 40) / 40;
    if (q === this.lastBulge) return;
    this.lastBulge = q;
    for (let i = 0; i < this.sailParts.length; i++) {
      const p = this.sailParts[i];
      _m.compose(_p.set(p.x - q * 0.9 * p.bulge, p.y, p.z), _q.identity(), _s.set(p.sx, p.sy, p.sz));
      this.sailBatch.setMatrixAt(i, _m);
    }
  }

  start() { this.begin(false); }
  stop() { if (this.live) this.end(false, 'quit'); }
  busy() { return this.live; }

  private windBoost(): number {
    const w = (this.game as any).weather?.wind;
    if (w && typeof w.length === 'function') return Math.max(0.7, Math.min(1.3, w.length() / 5));
    return 1;
  }

  private begin(chargeIt: boolean) {
    if (this.live || this.disposed) return;
    if (chargeIt && !charge(this.game, PAY.petty, 'gust bank climb')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.live = true;
    this.deadline = this.game.time + RUN_S;
    this.startT = this.game.time;
    this.nextGust = this.startT + FIRST_GUST;
    this.gustWarned = false;
    this.rung = 0; this.pot = 0; this.climbCool = 0;
    this.belly = 0.6; this.bellyTarget = 1; this.phaseT = 0;
    this.rungMarks.visible = true;
    for (let i = 0; i < 6; i++) this.rungMarks.setColorAt(i, _c.setHex(0x35e0ff));
    this.game.hud.toast('GUST BANK OPEN', 'Climb while the sail bellies - bank before the gust');
    this.game.bus.emit('mission', { kind: 'start', id: 'coral-sail-climb', text: 'Gust Bank: climb the sail, bank before the gust' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.5 });
  }

  private climbRung() {
    if (!this.live || this.climbCool > 0) return;
    this.climbCool = 0.7;
    if (this.belly >= 0.55) {
      this.rung++;
      this.pot += GAINS[this.rung - 1];
      this.rungMarks.setColorAt(this.rung - 1, _c.setHex(0x33cc66));
      this.game.hud.toast(`RUNG ${this.rung}/6`, this.rung >= 6 ? `TOP - bank ${this.pot} dollars now` : `Pot ${this.pot} dollars - higher pays more`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.45 });
    } else {
      this.deadline -= MISS_COST;
      this.game.hud.toast('DEAD SAIL', `No belly - ${MISS_COST} seconds off the climb`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
    }
  }

  private bank() {
    if (!this.live || this.rung <= 0) return;
    const payOut = this.pot;
    this.end(true, 'banked');
    this.game.bus.emit('cash', { amount: payOut, reason: 'gust bank sail climb' });
    this.game.hud.toast('CLIMB BANKED', `+${payOut} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
  }

  private end(clean: boolean, why: string) {
    if (!this.live) return;
    this.live = false;
    this.rungMarks.visible = false;
    this.setHud('');
    if (clean) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'coral-sail-climb' });
    } else if (why === 'gust') {
      const lost = this.pot;
      this.pot = 0;
      try { this.game.wanted.addHeat(15); } catch { /* wanted optional */ }
      this.game.bus.emit('mission', { kind: 'fail', id: 'coral-sail-climb' });
      this.game.hud.toast('GUST BLOW-OFF', `Pot of ${lost} dollars lost - 15 heat`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
    } else if (why === 'time') {
      this.game.bus.emit('mission', { kind: 'fail', id: 'coral-sail-climb' });
      this.game.hud.toast('CLIMB OVER', 'Time ran out - the pot goes with the wind');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'coral-sail-climb' });
      this.game.hud.toast('CLIMB OVER', 'The sail comes down');
    }
    this.rung = 0; this.pot = 0;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private nearPlayer(r: number): boolean {
    const p = this.game.player.position;
    return (p.x - CX) ** 2 + (p.z - CZ) ** 2 < r * r;
  }

  private offer() {
    const inter = (this.game as any).interact;
    if (!inter || typeof inter.offer !== 'function') return;
    if (!this.live) {
      inter.offer({
        id: 'coral-sail-climb', x: CX, y: 1, z: CZ, r: 6, priority: 4,
        label: `Start the Gust Bank climb - ${PAY.petty} dollars`,
        act: () => this.begin(true),
      });
      return;
    }
    inter.offer({
      id: 'coral-sail-rung', x: SAIL_X, y: 1, z: CZ, r: 6, priority: 5,
      label: this.belly >= 0.55 ? `Climb a rung - pot ${this.pot} dollars` : 'Climb a rung (dead sail - 10 seconds)',
      act: () => this.climbRung(),
    });
    if (this.rung > 0) {
      inter.offer({
        id: 'coral-sail-bank', x: CX, y: 1, z: CZ, r: 6, priority: this.rung >= 6 ? 6 : 4,
        label: this.rung >= 6 ? `BANK THE TOP - ${this.pot} dollars` : `Bank the pot - ${this.pot} dollars`,
        act: () => this.bank(),
      });
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) return;
    if (this.disposed) return;
    if (!this.group.visible) this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.phaseT += d;
    const bellyDur = BELLY_S / this.windBoost(), deadDur = DEAD_S / this.windBoost();
    this.bellyTarget = this.phaseT < bellyDur ? 1 : 0.15;
    if (this.phaseT >= bellyDur + deadDur) this.phaseT = 0;
    const want = this.bellyTarget * (0.75 + 0.25 * this.windBoost());
    this.belly += (Math.min(1.15, want) - this.belly) * Math.min(1, d * 2.2);
    this.stepSail();
    const warn = this.live && this.gustWarned;
    if (warn !== this.lampRed) {
      this.lampRed = warn;
      this.lampMat.emissive.setHex(warn ? 0xff4433 : 0x35e0ff);
    }
    this.lampMat.emissiveIntensity = warn ? 1.4 + Math.sin(this.game.time * 10) * 1.1 : 1.1 + Math.sin(this.game.time * 4) * 0.55;
    if (!this.live) {
      this.setHud('');
      if (!this.game.player.vehicle && !this.game.dead && this.nearPlayer(6)) this.offer();
      this.game.frameBlips.push(this.blip);
      return;
    }
    if (this.climbCool > 0) this.climbCool -= d;
    if (this.game.time >= this.deadline) { this.end(false, 'time'); return; }
    const elapsed = this.game.time - this.startT;
    if (!this.gustWarned && elapsed >= this.nextGust - GUST_WARN) {
      this.gustWarned = true;
      this.game.hud.toast('GUST INCOMING', 'Bank the pot before the wind turns');
    }
    if (elapsed >= this.nextGust) {
      if (this.rung > 0) { this.end(false, 'gust'); return; }
      this.nextGust += GUST_EVERY;
      this.gustWarned = false;
      this.game.hud.toast('GUST PASSED', 'No rungs yet - climb next time');
    }
    const left = Math.max(0, Math.ceil(this.deadline - this.game.time));
    if (this.nearPlayer(30) && !this.game.dead) {
      const gustLeft = Math.max(0, Math.ceil(this.nextGust - this.game.time));
      this.setHud(this.gustWarned
        ? `GUST IN ${gustLeft}s - BANK ${this.pot} dollars - ${left}s left`
        : `${this.belly >= 0.55 ? 'SAIL BELLYS - CLIMB' : 'DEAD SAIL'} - Rung ${this.rung}/6 - Pot ${this.pot} dollars - ${left}s`);
    } else this.setHud('');
    if (!this.game.player.vehicle && !this.game.dead && this.nearPlayer(6)) this.offer();
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return {
      active: this.live,
      visible: this.group.visible,
      rung: this.rung,
      pot: this.pot,
      belly: Math.round(this.belly * 100) / 100,
      left: this.live ? Math.max(0, Math.ceil(this.deadline - this.game.time)) : 0,
      hasCar: !!this.car && !this.car.destroyed,
    };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.clearCar();
    this.restRing.remove();
    this.rungMarks.dispose();
    this.sailBatch.dispose();
    this.standingGeo?.dispose();
    this.glowGeo?.dispose();
    this.signGeo?.dispose();
    this.signTex?.dispose();
    this.signMat?.dispose();
    this.lampGeo.dispose();
    this.lampMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).palmCoralSailClimb;
  }
}
