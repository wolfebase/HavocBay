/**
 * Kite Line Duel - the Taut Pull. Pavement east of street x = 328 at (340, 60),
 * ground y 0, flat. The fun is: the line is the rope - a kite only climbs while
 * the line is taut, so you ease it, not haul it.
 * One strong shape: a wooden launch stake, a coiled line and a diamond kite
 * with a bow tail. One moving thing: the kite climbs, the tail streams and
 * the stake lamp pulses. One offer starts a 120-second run; hold 1 s to pull
 * only while the line is taut for PAY.petty - a slack pull costs 10 s.
 * Six taut pulls pay PAY.job. Show spot: 325,2,60,21,340,2,60.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

const CX = 340, CZ = 60;
const NEAR = 300;
const RUN_TIME = 120, NEED = 6, PULL_HOLD = 1, SLACK_PENALTY = 10;
const TAUT_EVERY = 6, TAUT_FOR = 3.6; // taut 3.6 s, then slack 2.4 s
const ANCHOR = { x: CX + 0.25, y: 2.05, z: CZ };
const PINK = 0xff2e88, CYAN = 0x22d8ff, WARM = 0xffe9c8, WOOD = 0x8a5a34, DARK = 0x22242c;

const _up = new THREE.Vector3(0, 1, 0);
const _from = new THREE.Vector3(), _to = new THREE.Vector3(), _mid = new THREE.Vector3(), _dir = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  if (g.index) { const n = g.toNonIndexed(); g.dispose(); if (n.hasAttribute('uv')) n.deleteAttribute('uv'); return n; }
  if (g.hasAttribute('uv')) g.deleteAttribute('uv');
  return g;
}
function put(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); parts.push(tint(flat(g), hex).translate(x, y, z));
}
/** Diamond sail + wooden cross, one merged geometry, +Y up facing +Z. */
function kiteGeometry(): THREE.BufferGeometry {
  const pos = [0, 1.6, 0, -1.4, 0.25, 0, 0, -1.8, 0, 1.4, 0.25, 0, 0, -1.8, 0];
  const sail = new THREE.BufferGeometry();
  sail.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  sail.setAttribute('color', new THREE.Float32BufferAttribute(new Array(pos.length / 3).fill(1).flatMap(() => [1, 1, 1]), 3));
  sail.computeVertexNormals();
  const parts: THREE.BufferGeometry[] = [tint(sail, PINK)];
  const h = tint(flat(new THREE.BoxGeometry(2.8, 0.09, 0.05)), WOOD); h.translate(0, 0.25, 0.04); parts.push(h);
  const v = tint(flat(new THREE.BoxGeometry(0.09, 3.4, 0.05)), WOOD); v.translate(0, -0.1, 0.04); parts.push(v);
  const trim = tint(flat(new THREE.BoxGeometry(0.16, 0.16, 0.06)), CYAN); trim.translate(0, 1.55, 0.04); parts.push(trim);
  const out = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  if (!out) throw new Error('kite geometry merge failed');
  return out;
}
function tailGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 4; i++) {
    const bow = tint(flat(new THREE.BoxGeometry(0.6, 0.5, 0.05)), i % 2 ? WARM : CYAN);
    bow.translate(0, -0.35 - i * 0.62, -0.08 * i); parts.push(bow);
    const strand = tint(flat(new THREE.CylinderGeometry(0.02, 0.02, 0.62, 4)), WARM);
    strand.translate(0, -0.62 - i * 0.62, -0.08 * i); parts.push(strand);
  }
  const out = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  if (!out) throw new Error('tail geometry merge failed');
  return out;
}

export class KiteLineDuel implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private myGeos: THREE.BufferGeometry[] = [];
  private ring: InstHandle;
  private kite = new THREE.Group();
  private tail = new THREE.Group();
  private lineSegs: THREE.Mesh[] = [];
  private lampMat = mats.unique({ color: 0x223344, emissive: CYAN, emissiveIntensity: 1 });
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#22d8ff', size: 8 };
  private disposed = false;
  private active = false;
  private pulls = 0;
  private timeLeft = 0;
  private alt = 6.5;
  private slack = 0; // 0 taut, 1 fully slack (drives line sag)
  private windAng = 1.0;
  private windMag = 1.6;
  private lastRingColor = -1;

  constructor(private game: Game) {
    (game as any).kiteLineDuel = this;
    this.group.name = 'kite-line-duel';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: PINK, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9c8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'kiteduel', name: 'KITE', glyph: 'K', bg: '#ff2e88',
        rows: () => [
          { t: 'Taut Pull', s: this.active ? `${this.pulls}/${NEED} pulls - ${Math.ceil(this.timeLeft)}s left` : `Stake at (${CX}, ${CZ}) - pull on the taut` , c: '#22d8ff' },
          { t: 'Start a run', s: `${NEED} taut pulls pay ${PAY.job} dollars`, act: () => this.startRun() },
        ],
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endRun(false, 'You went down - the line went slack'); });
  }

  private build() {
    // One merged static shape: launch stake, coiled line, base board, lamp post.
    const parts: THREE.BufferGeometry[] = [];
    put(parts, new THREE.BoxGeometry(2.4, 0.14, 1.6), DARK, CX, 0.07, CZ, 0, 0.2);
    put(parts, new THREE.BoxGeometry(2.0, 0.1, 1.2), WOOD, CX, 0.16, CZ, 0, 0.2);
    put(parts, new THREE.CylinderGeometry(0.11, 0.14, 2.4, 7), WOOD, ANCHOR.x - 0.25, 1.15, CZ, 0, 0, -0.18);
    put(parts, new THREE.BoxGeometry(0.34, 0.34, 0.34), PINK, ANCHOR.x - 0.22, 2.15, CZ, 0, 0.4);
    put(parts, new THREE.CylinderGeometry(0.3, 0.3, 0.22, 10), WOOD, CX + 1.1, 0.28, CZ + 0.6);
    for (let i = 0; i < 3; i++) put(parts, new THREE.TorusGeometry(0.42 - i * 0.07, 0.045, 5, 16), WARM, CX + 1.1, 0.42 + i * 0.14, CZ + 0.6, Math.PI / 2);
    put(parts, new THREE.CylinderGeometry(0.06, 0.06, 1.5, 6), DARK, CX - 1.3, 0.75, CZ - 0.6, 0, 0, 0.5);
    put(parts, new THREE.ConeGeometry(0.18, 0.5, 6), CYAN, CX - 1.55, 1.35, CZ - 0.6, 0, 0, -0.4);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      m.receiveShadow = true; m.castShadow = false; this.group.add(m);
    }
    // Stake lamp: the one pulsing unique emissive material.
    const lampGeo = new THREE.SphereGeometry(0.22, 10, 8);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(ANCHOR.x - 0.22, 2.5, CZ); this.group.add(lamp);
    // Kite + streaming bow tail (shared kite material, no extra material).
    const kg = kiteGeometry(); this.myGeos.push(kg);
    const sailMat = mats.std({ vertexColors: true, roughness: 0.7, side: THREE.DoubleSide });
    const sail = new THREE.Mesh(kg, sailMat); sail.castShadow = false; this.kite.add(sail);
    const tg = tailGeometry(); this.myGeos.push(tg);
    const tailMesh = new THREE.Mesh(tg, sailMat); tailMesh.castShadow = false;
    this.tail.position.set(0, -1.85, -0.05); this.tail.add(tailMesh); this.kite.add(this.tail);
    this.group.add(this.kite);
    // Two-segment line so slack visibly sags (one shared unit cylinder).
    const lineGeo = new THREE.CylinderGeometry(0.03, 0.03, 1, 5); this.myGeos.push(lineGeo);
    const lineMat = mats.std({ color: 0x1c1c22, roughness: 0.7 });
    for (let i = 0; i < 2; i++) { const s = new THREE.Mesh(lineGeo, lineMat); s.castShadow = false; this.group.add(s); this.lineSegs.push(s); }
    // PropKit dressing: exactly 6, all on the pavement, none in the lanes.
    props.add(this.group, 'neon', { x: CX, y: 3.2, z: CZ - 6.5, text: 'KITE', color: CYAN });
    props.add(this.group, 'sign', { x: CX + 2.5, z: CZ - 6, rotY: 0.3, text: 'KITE\nTAUT PULL', color: PINK });
    props.add(this.group, 'lamp', { x: CX - 2.4, z: CZ + 6 });
    props.add(this.group, 'floodlight', { x: CX + 3, z: CZ + 6, rotY: -0.6, color: WARM });
    props.add(this.group, 'stall', { x: CX + 4, z: CZ - 8.5, rotY: 0.2, text: 'KITE LINE', color: PINK });
    props.add(this.group, 'cones', { x: CX - 1.5, z: CZ + 2, rotY: Math.PI / 2 });
  }

  private snd(path: string) {
    (this.game as any).audio?.play(path, { volume: 0.5, position: _to.set(CX, 2, CZ) });
  }

  private startRun() {
    if (this.active || this.disposed) return;
    this.active = true; this.pulls = 0; this.timeLeft = RUN_TIME; this.alt = 6.5; this.slack = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'kite-line-duel', text: `Pull ${NEED} times while the line is taut` });
    this.game.bus.emit('toast', { big: 'TAUT PULL!', small: `Hold at the stake only while the line is taut - ${NEED} pulls in ${RUN_TIME}s` });
    this.snd('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private pull() {
    if (!this.active) return;
    if (this.isTaut()) {
      this.pulls++; this.alt = Math.min(22, this.alt + 1.2);
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'taut kite pull' });
      this.game.bus.emit('toast', { big: 'TAUT PULL!', small: `+${PAY.petty} dollars - ${this.pulls}/${NEED} - kite climbs` });
      this.snd('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
      if (this.pulls >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'taut pull run complete' });
        this.endRun(true, `${NEED} taut pulls - +${PAY.job} dollars`);
      }
    } else {
      this.timeLeft -= SLACK_PENALTY;
      this.game.bus.emit('toast', { big: 'SLACK PULL!', small: `-${SLACK_PENALTY}s - ease the line, wait for the wind` });
      this.snd('/assets/audio/kenney-interface-sounds/error_004.ogg');
      if (this.timeLeft <= 0) this.endRun(false, 'Slack pulls sank the run');
    }
  }

  private endRun(win: boolean, reason: string) {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'kite-line-duel' });
    if (win) this.game.bus.emit('toast', { big: 'SKY WON!', small: reason });
    else this.game.bus.emit('toast', { big: 'LINE SLOPED', small: reason });
  }

  private isTaut(): boolean { return (this.game.time % TAUT_EVERY) < TAUT_FOR; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.active; }
  debug() { return { active: this.active, visible: this.group.visible, pulls: this.pulls, timeLeft: Math.ceil(this.timeLeft), taut: this.isTaut(), alt: +this.alt.toFixed(1) }; }

  private setSeg(mesh: THREE.Mesh, ax: number, ay: number, az: number, bx: number, by: number, bz: number) {
    _from.set(ax, ay, az); _to.set(bx, by, bz);
    _dir.subVectors(_to, _from); const d = _dir.length() || 1;
    mesh.position.set((_from.x + _to.x) / 2, (_from.y + _to.y) / 2, (_from.z + _to.z) / 2);
    mesh.scale.set(1, d, 1);
    mesh.quaternion.setFromUnitVectors(_up, _dir.normalize());
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05), t = this.game.time;
    const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    if (w && (w.x !== 0 || w.z !== 0)) { this.windAng = Math.atan2(w.x, w.z); this.windMag = Math.min(4, Math.max(0.5, Math.hypot(w.x, w.z))); }
    const taut = this.isTaut();
    this.slack += ((taut ? 0 : 1) - this.slack) * Math.min(1, d * 2.2);
    if (this.active) {
      this.timeLeft -= d;
      this.alt = Math.max(6, Math.min(22, this.alt + (taut ? 0.7 : -0.35) * d));
      if (this.timeLeft <= 0) { this.endRun(false, 'Time ran out with the kite still low'); }
    } else {
      this.alt = 6.5 + Math.sin(t * 0.8) * 0.4; // parked, gently breathing
    }
    // Kite rides downwind of the stake; line sags while slack.
    const dist = Math.min(18, 9 + this.alt * 0.45);
    const kx = CX + Math.sin(this.windAng) * dist, kz = CZ + Math.cos(this.windAng) * dist;
    this.kite.position.set(kx, this.alt + Math.sin(t * 1.3) * 0.35, kz);
    this.kite.rotation.set(Math.sin(t * 1.4) * 0.12, this.windAng, Math.cos(t * 1.1) * 0.14);
    this.tail.rotation.x = -0.25 - this.slack * 0.35 + Math.sin(t * 2.1) * 0.18;
    this.tail.rotation.z = Math.sin(t * 1.7) * 0.3;
    const sag = 1.3 * this.slack;
    this.setSeg(this.lineSegs[0], ANCHOR.x, ANCHOR.y, ANCHOR.z, (ANCHOR.x + kx) / 2, (ANCHOR.y + this.alt) / 2 - sag, (ANCHOR.z + kz) / 2);
    this.setSeg(this.lineSegs[1], (ANCHOR.x + kx) / 2, (ANCHOR.y + this.alt) / 2 - sag, (ANCHOR.z + kz) / 2, kx, this.alt, kz);
    this.lampMat.emissiveIntensity = taut ? 1.7 + Math.sin(t * 6) * 0.5 : 0.3 + Math.sin(t * 2) * 0.1;
    const ringCol = taut ? CYAN : PINK;
    if (ringCol !== this.lastRingColor) { this.lastRingColor = ringCol; this.ring.setColor(ringCol); }
    this.ring.set(CX, 0.05, CZ, this.active ? 2.6 : 3);
    this.ring.setVisible(true);
    const p = this.game.player.position;
    const nearStake = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    if (this.active) {
      this.game.frameBlips.push(this.blip);
      const mm = Math.floor(Math.max(0, this.timeLeft) / 60), ss = Math.floor(Math.max(0, this.timeLeft) % 60);
      this.setHud(`TAUT PULL ${this.pulls}/${NEED} - ${mm}:${String(ss).padStart(2, '0')} - ${taut ? 'TAUT - PULL!' : 'SLACK - WAIT'}`);
      if (nearStake && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({ id: 'kite-taut-pull', x: CX, y: 1, z: CZ, r: 5.5, priority: 6, hold: PULL_HOLD, label: taut ? `Pull the taut line - +${PAY.petty} dollars` : `Line is slack - wait (${SLACK_PENALTY}s if you pull)`, act: () => this.pull() });
      }
    } else {
      if (nearStake && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({ id: 'kite-taut-pull-start', x: CX, y: 1, z: CZ, r: 5.5, priority: 4, label: `Start the Taut Pull - ${NEED} pulls, ${PAY.job} dollars`, act: () => this.startRun() });
        this.setHud(`KITE - pull only while the line is taut (${taut ? 'TAUT NOW' : 'slack'})`);
      } else this.setHud('');
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).kiteLineDuel;
  }
}
