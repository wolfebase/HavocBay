/**
 * S2110 - Magnet Scrapyard Heist. Lift it, but not the marked scrap.
 * North-ridge scrap flat at (620, -1028), 19:00-02:00, on foot. A magnet
 * cannot tell value from evidence: ordinary scrap lifted clean pays, a marked
 * police pile lifts your heat instead, and a swinging load that clips the
 * fence drops everything. Sort by eye: marked piles glow blue with a beam.
 * 4 clean lifts in 5 minutes pays PAY.heist. Lifts are tap offers; the
 * swing runs hands-free and steadies itself when you stand still.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 620, CZ = -1028;
const NEAR = 300, RUN_S = 300, NEED = 4, PILE_N = 12, MARKED_N = 4;
const FENCE_X = 32, FENCE_Z = 22, DROP_X = CX + 20, DROP_Z = CZ;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

interface Pile { x: number; z: number; marked: boolean; taken: boolean; beam: InstHandle | null }

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry { return g.index ? g.toNonIndexed() : g; }
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const p = g.attributes.position as THREE.BufferAttribute, c = new THREE.Color(hex), a = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function boxAt(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, rotY = 0) {
  const g = flat(new THREE.BoxGeometry(w, h, d));
  if (rotY) g.applyQuaternion(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotY));
  g.translate(x, y, z); parts.push(tint(g, hex));
}

export class MagnetScrapyardHeist implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private disposed = false;
  private active = false;
  private piles: Pile[] = [];
  private scrap: InstBatch | null = null;
  private startRing: InstHandle | null = null;
  private dropRing: InstHandle | null = null;
  private cable: THREE.Mesh | null = null;
  private magnet: THREE.Mesh | null = null;
  private loadMesh: THREE.Mesh | null = null;
  private craneGeo: THREE.BufferGeometry | null = null;
  private cableGeo: THREE.BufferGeometry | null = null;
  private loadGeo: THREE.BufferGeometry | null = null;
  private loadMat: THREE.MeshStandardMaterial | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ff9f2e', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private clean = 0; private timeLeft = RUN_S; private runT = 0;
  private lift: { pile: Pile; t: number; dur: number; fromX: number; fromZ: number } | null = null;
  private swing = 0; private swingV = 0; private swingAcc = 0;
  private loadX = CX; private loadZ = CZ; private loadY = 0;
  private sway = 0; private steadyCd = 0;
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).magnetScrapyardHeist = this;
    this.group.name = 'magnet-scrapyard-heist';
    this.dyn.name = 'magnet-scrapyard-dyn';
    this.group.add(this.dyn);
    this.buildCrane();
    this.buildFence();
    this.buildDressing();
    this.buildPiles();
    this.scrap = inst.batch('box', PILE_N, { owner: this.group, base: new THREE.Matrix4().makeScale(2.4, 1.1, 2.4) });
    this.refreshPiles();
    this.startRing = inst.add('ring', { x: CX, y: this.gy(CX, CZ) + 0.08, z: CZ, scale: 4, color: 0xff9f2e, owner: this.group });
    this.dropRing = inst.add('ring', { x: DROP_X, y: this.gy(DROP_X, DROP_Z) + 0.08, z: DROP_Z, scale: 3, color: 0x3cdc5a, owner: this.group });
    this.game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.finish(false, 'You went down'); });
    this.registerPhone();
  }

  private gy(x: number, z: number): number { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ } return 0; }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 19 || h < 2; }
  busy(): boolean { return this.active; }
  debug() {
    return { active: this.active, visible: this.group.visible, clean: this.clean, need: NEED, timeLeft: Math.max(0, Math.round(this.timeLeft)), lifting: !!this.lift, swing: +this.swing.toFixed(2), open: this.open() };
  }

  private buildCrane() {
    const gy = this.gy(CX, CZ);
    const parts: THREE.BufferGeometry[] = [];
    boxAt(parts, 7, 0.8, 7, CX, gy + 0.4, CZ, 0x3a4149);
    boxAt(parts, 1.2, 13, 1.2, CX, gy + 7.3, CZ, 0xc2571f);
    boxAt(parts, 1.4, 1.4, 1.4, CX, gy + 13.6, CZ, 0x8a3c14);
    boxAt(parts, 16, 0.9, 1.1, CX + 2, gy + 13.2, CZ, 0xd8d2c4);
    boxAt(parts, 3, 1.6, 2, CX - 6.5, gy + 12.9, CZ, 0x2f4f7a);
    boxAt(parts, 0.8, 0.8, 0.8, CX + 9.5, gy + 12.8, CZ, 0x8a3c14);
    boxAt(parts, 2.2, 0.5, 2.2, CX - 2, gy + 12.9, CZ, 0xffd23f);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.craneGeo = geo; this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.45 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.userData.hero = true;
    this.group.add(mesh);
    this.cableGeo = new THREE.CylinderGeometry(0.05, 0.05, 1, 5);
    this.myGeos.push(this.cableGeo);
    this.cable = new THREE.Mesh(this.cableGeo, mats.std({ color: 0x222222, roughness: 0.6, metalness: 0.6 }));
    this.cable.castShadow = false;
    this.dyn.add(this.cable);
    const magParts: THREE.BufferGeometry[] = [];
    const disc = flat(new THREE.CylinderGeometry(0.9, 1.05, 0.5, 12)); disc.translate(0, 0, 0); magParts.push(tint(disc, 0xffd23f));
    const eye = flat(new THREE.BoxGeometry(0.4, 0.6, 0.4)); eye.translate(0, 0.5, 0); magParts.push(tint(eye, 0x8a3c14));
    const mgeo = mergeGeometries(magParts, false); magParts.forEach((p) => p.dispose());
    if (mgeo) { this.myGeos.push(mgeo); this.magnet = new THREE.Mesh(mgeo, mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.7 })); this.dyn.add(this.magnet); }
    this.loadGeo = flat(new THREE.BoxGeometry(2.2, 1.1, 2.2));
    this.myGeos.push(this.loadGeo);
    this.loadMat = mats.unique({ color: 0xb5651d, roughness: 0.8, metalness: 0.3 });
    this.loadMesh = new THREE.Mesh(this.loadGeo, this.loadMat);
    this.loadMesh.visible = false; this.loadMesh.castShadow = false;
    this.dyn.add(this.loadMesh);
  }

  private buildFence() {
    const parts: THREE.BufferGeometry[] = [];
    for (let x = -FENCE_X; x <= FENCE_X; x += 4) {
      boxAt(parts, 0.18, 2.2, 0.18, CX + x, this.gy(CX + x, CZ - FENCE_Z) + 1.1, CZ - FENCE_Z, 0x9aa3ad);
      boxAt(parts, 0.18, 2.2, 0.18, CX + x, this.gy(CX + x, CZ + FENCE_Z) + 1.1, CZ + FENCE_Z, 0x9aa3ad);
    }
    for (let z = -FENCE_Z + 4; z <= FENCE_Z; z += 4) {
      boxAt(parts, 0.18, 2.2, 0.18, CX - FENCE_X, this.gy(CX - FENCE_X, CZ + z) + 1.1, CZ + z, 0x9aa3ad);
      boxAt(parts, 0.18, 2.2, 0.18, CX + FENCE_X, this.gy(CX + FENCE_X, CZ + z) + 1.1, CZ + z, 0x9aa3ad);
    }
    for (const zz of [-FENCE_Z, FENCE_Z]) for (let x = -FENCE_X; x < FENCE_X; x += 8) boxAt(parts, 8, 0.12, 0.12, CX + x + 4, this.gy(CX + x + 4, CZ + zz) + 2, CZ + zz, 0x6b7681);
    for (const xx of [-FENCE_X, FENCE_X]) for (let z = -FENCE_Z; z < FENCE_Z; z += 8) boxAt(parts, 0.12, 0.12, 8, CX + xx, this.gy(CX + xx, CZ + z + 4) + 2, CZ + z + 4, 0x6b7681);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.6 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private buildDressing() {
    props.add(this.group, 'gantry', { x: CX - 12, y: this.gy(CX - 12, CZ - 10), z: CZ - 10, rotY: 0.2, text: 'SCRAPYARD', color: 0xff9f2e });
    props.add(this.group, 'crates', { x: CX - 10, y: this.gy(CX - 10, CZ + 12), z: CZ + 12, rotY: -0.3, color: 0xc9a86a });
    props.add(this.group, 'crates', { x: CX + 26, y: this.gy(CX + 26, CZ + 10), z: CZ + 10, rotY: 0.4, color: 0xb5651d });
    props.add(this.group, 'neon', { x: CX + 2, y: this.gy(CX + 2, CZ + 6) + 4.2, z: CZ + 6, rotY: Math.PI, text: 'LIFT', color: 0xff9f2e });
    props.add(this.group, 'floodlight', { x: CX - 14, y: this.gy(CX - 14, CZ + 6), z: CZ + 6, rotY: 0.6, color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX + 8, y: this.gy(CX + 8, CZ - 14), z: CZ - 14, rotY: 0.2 });
    props.add(this.group, 'barrels', { x: CX - 8, y: this.gy(CX - 8, CZ - 14), z: CZ - 14, rotY: 0.3, color: 0x2f6dff });
    props.add(this.group, 'cones', { x: CX - 4, y: this.gy(CX - 4, CZ + 8), z: CZ + 8, rotY: Math.PI / 2, color: 0xf0621c });
    props.add(this.group, 'barrier', { x: CX - 4, y: this.gy(CX - 4, CZ - 8), z: CZ - 8, rotY: 0.1, color: 0xff9f2e });
  }

  private buildPiles() {
    const spots: { x: number; z: number }[] = [];
    let guard = 0;
    while (spots.length < PILE_N && guard++ < 200) {
      const x = CX - 26 + Math.random() * 52, z = CZ - 16 + Math.random() * 32;
      if (Math.hypot(x - CX, z - CZ) < 8 || Math.hypot(x - DROP_X, z - DROP_Z) < 6) continue;
      if (spots.some((s) => Math.hypot(s.x - x, s.z - z) < 9)) continue;
      spots.push({ x, z });
    }
    const markedIdx = new Set<number>();
    while (markedIdx.size < MARKED_N) markedIdx.add(Math.floor(Math.random() * spots.length));
    this.piles = spots.map((s, i) => {
      const marked = markedIdx.has(i);
      const beam = marked ? inst.add('beam', { x: s.x, y: this.gy(s.x, s.z), z: s.z, sx: 1.2, sy: 14, sz: 1.2, color: 0x2f6dff, owner: this.group }) : null;
      return { x: s.x, z: s.z, marked, taken: false, beam };
    });
  }

  private refreshPiles() {
    if (!this.scrap) return;
    this.scrap.count = PILE_N;
    for (let i = 0; i < this.piles.length; i++) {
      const p = this.piles[i];
      _m.compose(_p.set(p.x, this.gy(p.x, p.z) + 0.55, p.z), _q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), i * 0.7), _s.set(1, 1, 1));
      this.scrap.setMatrixAt(i, _m);
      this.scrap.setColorAt(i, _c.setHex(p.taken ? 0x222222 : p.marked ? 0x2f6dff : [0xb5651d, 0x8a5a3a, 0x9c7a4e, 0x6f6f6f][i % 4]));
      if (p.beam) p.beam.setVisible(!p.taken);
    }
    if (this.scrap.instanceMatrix) this.scrap.instanceMatrix.needsUpdate = true;
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    phone.registerApp({
      key: 'magnet-scrapyard', name: 'SCRAPYARD', glyph: 'M', bg: '#c2571f',
      rows: () => [
        { t: 'Magnet Scrapyard Heist', s: this.active ? `Clean lifts ${this.clean}/${NEED} - ${Math.ceil(Math.max(0, this.timeLeft))}s left` : this.open() ? `19:00-02:00 - 4 clean lifts pays ${PAY.heist} dollars` : 'Closed - opens 19:00', c: '#ffd23f' },
        { t: 'Start the heist', s: this.active ? 'Heist live' : `${PAY.heist} dollars`, act: () => this.start() },
      ],
    });
  }

  start() {
    if (this.disposed || this.active || !this.open() || this.game.dead || this.game.player?.vehicle) return;
    for (const p of this.piles) p.taken = false;
    this.refreshPiles();
    this.active = true; this.clean = 0; this.timeLeft = RUN_S; this.runT = 0; this.lift = null; this.swing = 0; this.swingV = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'magnet-scrapyard-heist', text: 'Land 4 clean lifts - leave the marked pile alone' });
    this.game.hud.toast('MAGNET HEIST LIVE', 'Blue piles are police evidence - lift rust, not blue');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  stop() { if (this.active) this.finish(false, 'Heist called off'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private finish(win: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.lift = null; this.loadMesh && (this.loadMesh.visible = false);
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'magnet scrapyard heist' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'magnet-scrapyard-heist' });
      this.game.hud.toast('SCRAPYARD BANKED', `4 clean lifts - +${PAY.heist} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    } else {
      const pay = this.clean * 250;
      if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'clean scrap lifts' });
      this.game.bus.emit('mission', { kind: 'fail', id: 'magnet-scrapyard-heist' });
      this.game.hud.toast('HEIST OVER', `${why} - ${this.clean}/4 clean${pay ? `, +${pay} dollars` : ''}`);
    }
    this.setHud('');
  }

  private beginLift(pile: Pile) {
    if (this.lift || !this.active) return;
    this.lift = { pile, t: 0, dur: 4.2, fromX: pile.x, fromZ: pile.z };
    this.swing = 0.15; this.swingV = 0;
    this.game.hud.toast(pile.marked ? 'THAT ONE IS MARKED' : 'MAGNET ON', pile.marked ? 'Blue evidence - let it go or take the heat' : 'Steady - stand still to calm the swing');
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.4);
  }

  private steady() {
    if (!this.lift || this.steadyCd > 0) return;
    this.steadyCd = 1.2;
    this.swingV -= Math.sign(this.swing) * 0.35;
    this.swing *= 0.55;
  }

  private landLift() {
    const l = this.lift; if (!l) return;
    this.lift = null;
    if (this.loadMesh) this.loadMesh.visible = false;
    l.pile.taken = true;
    if (l.pile.marked) {
      try { this.game.wanted?.addHeat?.(10); } catch { /* heat optional */ }
      this.game.hud.toast('MARKED EVIDENCE LIFTED', '+10 heat - the blue pile was police evidence');
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
    } else if (Math.abs(this.swing) < 0.4) {
      this.clean++;
      this.game.hud.toast(`CLEAN LIFT ${this.clean}/${NEED}`, this.clean < NEED ? 'Scrap banked - next pile' : 'All four - hauling home');
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.55);
      if (this.clean >= NEED) this.finish(true, 'All four clean');
    } else {
      this.timeLeft -= 10;
      this.game.hud.toast('LOAD SWUNG OUT', '-10 s - steady it before it lands');
      l.pile.taken = false;
    }
    this.refreshPiles();
  }

  private dropLift(why: string) {
    const l = this.lift; if (!l) return;
    this.lift = null;
    if (this.loadMesh) this.loadMesh.visible = false;
    this.timeLeft -= 10;
    this.game.hud.toast('LOAD DROPPED', `${why} -10 s`);
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, this.gy(CX, CZ) + 4, CZ) }); } catch { /* no audio */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private nearestPile(): Pile | null {
    const p = this.game.player?.position; if (!p) return null;
    let best: Pile | null = null, bd = 36;
    for (const q of this.piles) {
      if (q.taken) continue;
      const d = (p.x - q.x) ** 2 + (p.z - q.z) ** 2;
      if (d < bd) { bd = d; best = q; }
    }
    return best;
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) {
      if (!this.active) { this.group.visible = false; this.setHud(''); return; }
    }
    this.group.visible = true;
    this.sway += d;
    this.steadyCd = Math.max(0, this.steadyCd - d);
    const p = this.game.player;
    const inter = (this.game as any).interact;

    if (this.active) {
      this.runT += d; this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); }
      else {
        if (this.lift) this.stepLift(d);
        else if (inter && p && !p.vehicle && !this.game.dead) {
          const near = this.nearestPile();
          if (near) inter.offer({ id: 'magnet-scrapyard-lift', x: near.x, y: 1, z: near.z, r: 6, priority: 6, label: near.marked ? 'Lift MARKED blue scrap - takes heat' : 'Lift scrap - magnet on', act: () => this.beginLift(near) });
        }
        if (this.lift && inter && p && !p.vehicle && !this.game.dead) {
          inter.offer({ id: 'magnet-scrapyard-steady', x: p.position.x, y: 1, z: p.position.z, r: 6, priority: 7, label: 'Steady the load', act: () => this.steady() });
        }
        this.setHud(`SCRAP ${this.clean}/${NEED} - ${Math.ceil(this.timeLeft)}s left${this.lift ? ' - steady it, keep it off the fence' : ' - lift rust, leave the blue'}`);
        this.game.frameBlips.push(this.blip);
      }
    } else {
      if (inter && p && !p.vehicle && !this.game.dead && (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 36) {
        inter.offer({ id: 'magnet-scrapyard-start', x: CX, y: 1, z: CZ, r: 6, priority: 5, label: this.open() ? `Start scrapyard heist - 4 clean lifts, ${PAY.heist} dollars` : 'Scrapyard heist runs 19:00-02:00', act: () => this.start() });
      }
      this.setHud(!p?.vehicle && p && (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 100 ? (this.open() ? `SCRAPYARD - lift 4 rust piles, ${PAY.heist} dollars` : 'SCRAPYARD - opens 19:00') : '');
      this.idleLoad(d);
    }
    // Crane cable + magnet follow the load.
    const jibY = this.gy(CX, CZ) + 13.2;
    const cableLen = Math.max(0.5, jibY - this.loadY);
    if (this.cable) {
      this.cable.scale.set(1, cableLen, 1);
      this.cable.position.set(this.loadX, this.loadY + cableLen / 2 + 0.4, this.loadZ);
    }
    if (this.magnet) this.magnet.position.set(this.loadX, this.loadY + 0.4, this.loadZ);
    if (this.loadMesh && this.lift) this.loadMesh.position.set(this.loadX, this.loadY, this.loadZ);
  }

  private idleLoad(d: number) {
    const t = this.sway;
    this.loadX = CX + Math.sin(t * 0.25) * 4;
    this.loadZ = CZ + Math.cos(t * 0.19) * 3;
    this.loadY = this.gy(this.loadX, this.loadZ) + 2.2 + Math.sin(t * 0.7) * 0.3;
  }

  private stepLift(d: number) {
    const l = this.lift; if (!l) return;
    l.t += d;
    const k = Math.min(1, l.t / l.dur);
    // Swing: pendulum driven by player motion, damped when still. 10 Hz fence check.
    const p = this.game.player;
    const moving = p ? Math.abs(this.game.input?.axis?.('KeyA', 'KeyD') ?? 0) + Math.abs(this.game.input?.axis?.('KeyS', 'KeyW') ?? 0) > 0.1 : false;
    this.swingV += (-this.swing * 6 - this.swingV * (moving ? 0.4 : 1.6) + (moving ? 1.4 : 0)) * d;
    this.swing += this.swingV * d;
    this.swing = Math.max(-1.15, Math.min(1.15, this.swing));
    const liftH = Math.sin(Math.min(1, k * 1.15) * Math.PI * 0.5) * 9;
    this.loadX = l.fromX + (DROP_X - l.fromX) * k;
    this.loadZ = l.fromZ + (DROP_Z - l.fromZ) * k + Math.sin(this.swing * 4.4) * 7.5;
    this.loadY = this.gy(l.fromX, l.fromZ) + 1 + liftH;
    this.loadMesh && (this.loadMesh.visible = true);
    this.loadMat && this.loadMat.color.setHex(l.pile.marked ? 0x2f6dff : 0xb5651d);
    this.swingAcc += d;
    if (this.swingAcc >= 0.1) {
      this.swingAcc = 0;
      if (Math.abs(this.loadX - CX) > FENCE_X || Math.abs(this.loadZ - CZ) > FENCE_Z) { this.dropLift('Load clipped the fence'); return; }
    }
    if (k >= 1) this.landLift();
  }

  dispose() {
    this.disposed = true; this.active = false; this.lift = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.loadMat?.dispose();
    for (const q of this.piles) q.beam?.remove();
    this.scrap?.dispose();
    this.startRing?.remove(); this.dropRing?.remove();
    this.setHud(''); this.hud?.remove(); this.hud = null;
    delete (this.game as any).magnetScrapyardHeist;
  }
}
