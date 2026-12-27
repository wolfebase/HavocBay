// clearing: 24
/**
 * S2619 Kite Line Rescue - untangle before the line snaps.
 * Flat forest plot at (2280, 510), ground y 54.2, open 10:00-18:00. A
 * festival kite is tangled on its mast: four knots each need a direction.
 * Reel with A/D against the knot arrow (the stick on phones); reeling the
 * wrong way tightens the knot, costs cash and buys 10 s on the snap timer.
 * Loosen a knot, then hold E at the mast to free it. Four knots pays
 * PAY.job, four with no tighten pays PAY.score on top.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { keyHintCap } from '../ui/KeyHint';

const CX = 2280, CZ = 510;
const NEAR = 300;
const OPEN_H = 10, CLOSE_H = 18;
const RUN_S = 240;
const N_KNOTS = 4;
const REEL_DT = 0.1;
const FREE_LOOSEN = 0.7;
const MAST_X = CX + 2, MAST_Z = CZ - 4;
const STALL_X = CX - 9, STALL_Z = CZ + 5;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number) { const g = flat(new THREE.BoxGeometry(w, h, d)); g.translate(x, y, z); return tint(g, hex); }
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 9) { const g = flat(new THREE.CylinderGeometry(rt, rb, h, seg)); g.translate(x, y, z); return tint(g, hex); }
function cone(r: number, h: number, x: number, y: number, z: number, hex: number, seg = 8) { const g = flat(new THREE.ConeGeometry(r, h, seg)); g.translate(x, y, z); return tint(g, hex); }

export class KiteLineRescue implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private knots!: InstBatch;
  private kite = new THREE.Group();
  private kiteSailMat = mats.unique({ color: 0xff4d6d, roughness: 0.6, emissive: 0xff4d6d, emissiveIntensity: 0.25 });
  private arrow: THREE.Mesh;
  private lineGeo: THREE.BufferGeometry;
  private lineMat = new THREE.LineBasicMaterial({ color: 0xffe9a8 });
  private line: THREE.Line;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private disposed = false;
  private state: 'idle' | 'active' = 'idle';
  private snapLeft = RUN_S;
  private freed = 0;
  private tightens = 0;
  private loosen = 0;
  private dir = 1;
  private reelAcc = 0;
  private tightenCd = 0;
  private pulseT = 0;
  private kiteX = 0; private kiteY = 0; private kiteZ = 0;
  private linePos = new Float32Array(27);
  private wasNear = false;

  constructor(private game: Game) {
    (game as any).kiteLineRescue = this;
    this.group.name = 'kite-line-rescue';
    this.buildStatic();
    this.buildKite();
    this.arrow = new THREE.Mesh(new THREE.ConeGeometry(0.42, 1.1, 8), mats.uniqueBasic({ color: 0xffffff }));
    this.arrow.geometry.rotateX(0); this.geos.push(this.arrow.geometry);
    this.group.add(this.arrow);
    this.lineGeo = new THREE.BufferGeometry();
    this.lineGeo.setAttribute('position', new THREE.BufferAttribute(this.linePos, 3));
    this.line = new THREE.Line(this.lineGeo, this.lineMat);
    this.line.frustumCulled = false;
    this.group.add(this.line);
    this.knots = inst.batch('orb', N_KNOTS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 0.55, 0.55), color: 0xff4444 });
    game.gfx.scene.add(this.group);
    this.resetKnots();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return { active: this.state === 'active', visible: this.group.visible, freed: this.freed, tightens: this.tightens, snapLeft: Math.ceil(this.snapLeft), open: this.hoursOpen(), dir: this.dir };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 54.2;
  }
  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private windMag(): number {
    try { const w = (this.game as any).weather?.wind; if (w && typeof w.x === 'number') return Math.hypot(w.x, w.z); } catch { /* no weather */ }
    return 2;
  }

  private buildStatic() {
    const gy = this.ground(CX, CZ);
    const parts: THREE.BufferGeometry[] = [];
    parts.push(box(40, 0.08, 30, CX, gy + 0.03, CZ, 0x7a9a4a));
    parts.push(box(5, 0.25, 5, STALL_X, this.ground(STALL_X, STALL_Z) + 0.12, STALL_Z, 0xc9b98a));
    // Mast: tapered pole, cross brace, reel drum and a windsock pole.
    parts.push(cyl(0.16, 0.3, 13, MAST_X, gy + 6.5, MAST_Z, 0x8a5a2a));
    parts.push(cyl(0.09, 0.09, 3.4, MAST_X, gy + 11.6, MAST_Z, 0x5a3d1e));
    parts.push(box(2.2, 0.14, 0.14, MAST_X, gy + 11.8, MAST_Z, 0xd9a441));
    parts.push(cyl(0.55, 0.55, 0.5, MAST_X, gy + 1.1, MAST_Z, 0xd8322a, 12));
    parts.push(box(0.9, 0.9, 0.9, MAST_X + 0.9, gy + 1.1, MAST_Z, 0x2a6fd8));
    parts.push(cyl(0.08, 0.08, 5.4, CX + 11, this.ground(CX + 11, CZ - 7) + 2.7, CZ - 7, 0x9aa0a8));
    parts.push(cone(0.7, 2.2, CX + 11, this.ground(CX + 11, CZ - 7) + 5.6, CZ - 7, 0xffd23f));
    // Edge trees framing the clearing (the 24 m clearing itself stays open).
    for (let i = 0; i < 8; i++) {
      const x = CX - 28 + i * 8, z = CZ - 19 + (i % 2) * 38, y = this.ground(x, z);
      parts.push(cyl(0.24, 0.36, 3.6, x, y + 1.8, z, 0x6b4a2c));
      parts.push(cone(2.4, 5, x, y + 5.4, z, 0x2f6b2e));
      parts.push(cone(1.6, 3.4, x, y + 7.6, z, 0x3a7d36));
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.geos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'stall', { x: STALL_X, y: this.ground(STALL_X, STALL_Z), z: STALL_Z, rotY: 0.35, text: 'KITE\nRESCUE', color: 0xff4d6d });
    props.add(this.group, 'lamp', { x: CX + 9, y: this.ground(CX + 9, CZ + 6), z: CZ + 6 });
    props.add(this.group, 'floodlight', { x: CX - 8, y: this.ground(CX - 8, CZ - 10), z: CZ - 10, rotY: 0.7, color: 0xffd23f });
    props.add(this.group, 'gantry', { x: CX + 10, y: this.ground(CX + 10, CZ - 9), z: CZ - 9, rotY: -0.4, text: 'UNTANGLE IT', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX + 13, y: this.ground(CX + 13, CZ + 8), z: CZ + 8, rotY: -0.3, color: 0xff4d6d });
    props.add(this.group, 'barrels', { x: CX - 14, y: this.ground(CX - 14, CZ - 11), z: CZ - 11, rotY: 0.2, color: 0x8a5a2a });
  }

  private buildKite() {
    const sail = new THREE.Mesh(new THREE.OctahedronGeometry(1, 0), this.kiteSailMat);
    sail.scale.set(1.5, 1.9, 0.18); sail.castShadow = false;
    this.geos.push(sail.geometry);
    const tail: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) tail.push(box(0.28, 0.28, 0.06, 0, -2.4 - i * 0.9, 0.15, i % 2 ? 0xffd23f : 0x35e0ff));
    const tg = mergeGeometries(tail, false); tail.forEach((g) => g.dispose());
    if (tg) { this.geos.push(tg); this.kite.add(new THREE.Mesh(tg, mats.std({ vertexColors: true, roughness: 0.7 }))); }
    this.kite.add(sail);
    this.kite.name = 'kite';
    this.group.add(this.kite);
  }

  private resetKnots() {
    this.freed = 0; this.loosen = 0; this.tightens = 0;
    this.dir = Math.random() < 0.5 ? -1 : 1;
    this.updateKnotVisuals();
  }

  private updateKnotVisuals() {
    const topY = this.ground(MAST_X, MAST_Z) + 12.4;
    const lean = this.kiteX - MAST_X, leanZ = this.kiteZ - MAST_Z;
    for (let i = 0; i < N_KNOTS; i++) {
      const f = 0.22 + i * 0.22;
      const x = MAST_X + lean * f, y = topY + (this.kiteY - topY) * f, z = MAST_Z + leanZ * f;
      const freed = i < this.freed;
      const cur = i === this.freed;
      const s = cur ? 1.35 : freed ? 0.8 : 1;
      _m.makeScale(s, s, s); _m.setPosition(x, y, z);
      this.knots.setMatrixAt(i, _m);
      this.knots.setColorAt(i, _c.setHex(freed ? 0x3cdc5a : cur ? (this.dir < 0 ? 0x35e0ff : 0xff9f1a) : 0xff5544));
    }
    // Direction arrow floats over the current knot, pointing the reel way.
    const f = 0.22 + this.freed * 0.22;
    this.arrow.position.set(MAST_X + lean * f, topY + (this.kiteY - topY) * f + 1.4 + Math.sin(this.game.time * 3) * 0.15, MAST_Z + leanZ * f);
    this.arrow.rotation.z = this.dir < 0 ? Math.PI / 2 : -Math.PI / 2;
    (this.arrow.material as THREE.MeshBasicMaterial).color.setHex(this.dir < 0 ? 0x35e0ff : 0xff9f1a);
    this.arrow.visible = this.state === 'active' && this.freed < N_KNOTS;
    this.knots.visible = true;
  }

  private startAtStall() {
    if (this.state === 'active') return;
    if (!this.hoursOpen()) { this.game.hud.toast('KITE RESCUE CLOSED', `Runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!charge(this.game, PAY.petty, 'kite line rescue entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return;
    }
    this.beginRun();
  }

  /** On-air test entry: no charge, no hours gate. */
  start() { if (this.state !== 'active') this.beginRun(); }

  private beginRun() {
    if (this.state === 'active') return;
    this.state = 'active';
    this.snapLeft = RUN_S; this.reelAcc = 0; this.tightenCd = 0;
    this.resetKnots();
    this.game.bus.emit('mission', { kind: 'start', id: 'kite-line-rescue', text: 'Untangle 4 knots before the line snaps' });
    this.game.hud.toast('KITE LINE RESCUE', `Reel ${this.dir < 0 ? 'LEFT' : 'RIGHT'} against the arrow - ${RUN_S} s to the snap`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private freeKnot() {
    if (this.state !== 'active' || this.loosen < FREE_LOOSEN) return;
    this.freed++; this.loosen = 0;
    this.dir = Math.random() < 0.5 ? -1 : 1;
    this.game.hud.toast(`KNOT FREED ${this.freed}/4`, this.freed >= N_KNOTS ? 'The line is free!' : `Next knot: reel ${this.dir < 0 ? 'LEFT' : 'RIGHT'}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.updateKnotVisuals();
    if (this.freed >= N_KNOTS) this.finish(true);
  }

  private tighten() {
    this.tightens++;
    const lost = takeUpTo(this.game, PAY.petty, 'knot tightened');
    this.snapLeft = Math.min(RUN_S + 20, this.snapLeft + 10);
    this.loosen = Math.max(0, this.loosen - 0.2);
    this.tightenCd = 1;
    this.pulseT = 0.35;
    this.game.hud.toast('KNOT TIGHTENED!', `-${lost} dollars, +10 s - reel ${this.dir < 0 ? 'LEFT' : 'RIGHT'}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/hit_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
  }

  private finish(ok: boolean) {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'kite line rescue' });
      this.game.hud.toast('LINE RESCUED', `+${PAY.job} dollars`);
      if (this.tightens === 0) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'clean untangle, no tighten' });
        this.game.hud.toast('CLEAN UNTANGLE', `No tighten - +${PAY.score} dollars bonus`);
      }
    } else {
      this.game.hud.toast('THE LINE SNAPPED', `${this.freed} of 4 knots freed`);
    }
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'kite-line-rescue' });
    this.updateKnotVisuals();
  }

  stop() { this.finish(false); }

  private stepKite(d: number) {
    const gy = this.ground(MAST_X, MAST_Z);
    const wind = this.windMag();
    const t = this.game.time;
    const amp = 1.2 + Math.min(2.5, wind * 0.18);
    this.kiteX = MAST_X + Math.sin(t * 0.7) * amp + Math.sin(t * 1.7) * 0.4;
    this.kiteZ = MAST_Z - 3.5 - Math.cos(t * 0.55) * amp * 0.7;
    this.kiteY = gy + 13.2 + Math.sin(t * 1.1) * 0.5;
    const axis = this.state === 'active' ? this.game.input.axis('KeyA', 'KeyD') : 0;
    this.kite.position.set(this.kiteX, this.kiteY, this.kiteZ);
    this.kite.rotation.z = Math.sin(t * 0.8) * 0.14 - axis * 0.3;
    this.kite.rotation.x = Math.cos(t * 0.6) * 0.1;
    this.kiteSailMat.emissiveIntensity = 0.25 + (this.state === 'active' ? 0.25 : 0);
    // Sagging line: mast top -> kite, sag grows with each remaining knot.
    const topY = gy + 12.4;
    const sag = 0.7 + (N_KNOTS - this.freed) * 0.25 - (this.state === 'active' ? this.loosen * 0.3 : 0);
    for (let i = 0; i < 9; i++) {
      const f = i / 8;
      this.linePos[i * 3] = MAST_X + (this.kiteX - MAST_X) * f;
      this.linePos[i * 3 + 1] = topY + (this.kiteY - topY) * f - Math.sin(f * Math.PI) * sag;
      this.linePos[i * 3 + 2] = MAST_Z + (this.kiteZ - MAST_Z) * f;
    }
    this.lineGeo.attributes.position.needsUpdate = true;
    if (this.pulseT > 0) this.pulseT -= d;
    this.updateKnotVisuals();
  }

  private stepReel(d: number) {
    if (this.state !== 'active') return;
    this.reelAcc += d;
    if (this.reelAcc < REEL_DT) return;
    this.reelAcc = 0;
    if (this.tightenCd > 0) { this.tightenCd -= REEL_DT; return; }
    const p = this.game.player.position;
    if (this.game.player.vehicle || (p.x - MAST_X) ** 2 + (p.z - MAST_Z) ** 2 > 15 * 15) return;
    const axis = this.game.input.axis('KeyA', 'KeyD');
    if (axis === 0) { this.loosen = Math.max(0, this.loosen - 0.02); return; }
    if (axis === this.dir) {
      this.loosen = Math.min(1, this.loosen + 0.13 * (1 + Math.min(0.4, this.windMag() / 25)));
    } else {
      this.tighten();
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.wasNear) this.setHud(''); this.wasNear = false; return; }
    this.wasNear = true;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const open = this.hoursOpen();
    const interact = (this.game as any).interact;

    if (this.state === 'idle' && onFoot && open && (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 36) {
      interact?.offer({ id: 'kite-line-rescue-start', x: STALL_X, y: this.ground(STALL_X, STALL_Z) + 1, z: STALL_Z, r: 4, priority: 4, hold: 1, label: `Kite Rescue - ${PAY.petty} dollars entry`, act: () => this.startAtStall() });
      this.setHud(`Kite Rescue: ${keyHintCap()} at the stall - untangle 4 knots`);
    } else if (this.state === 'idle') {
      this.setHud(onFoot && !open && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144 ? `Kite Rescue opens ${OPEN_H}:00 - ${CLOSE_H}:00` : '');
    }

    if (this.state === 'active') {
      this.snapLeft -= d;
      if (this.snapLeft <= 0) { this.finish(false); }
      else {
        this.stepReel(d);
        this.game.frameBlips.push(this.blip);
        if (this.loosen >= FREE_LOOSEN && onFoot && (p.x - MAST_X) ** 2 + (p.z - MAST_Z) ** 2 < 20.25) {
          interact?.offer({ id: 'kite-line-rescue-free', x: MAST_X, y: this.ground(MAST_X, MAST_Z) + 1.2, z: MAST_Z, r: 4.5, priority: 7, hold: 1.2, label: `Hold to free knot ${this.freed + 1}/4`, act: () => this.freeKnot() });
        }
        const pct = Math.round(this.loosen * 100);
        this.setHud(`Knot ${this.freed + 1}/4 - reel ${this.dir < 0 ? 'LEFT' : 'RIGHT'} ${pct}% - ${Math.ceil(this.snapLeft)}s to snap`);
      }
    }
    this.stepKite(d);
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.lineGeo.dispose();
    this.lineMat.dispose();
    this.kiteSailMat.dispose();
    (this.arrow.material as THREE.Material).dispose();
    this.knots?.dispose();
    this.hud?.remove();
    delete (this.game as any).kiteLineRescue;
  }
}
