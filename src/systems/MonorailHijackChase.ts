/**
 * S1055 - Monorail Hijack Chase. The Bayline (src/systems/Monorail.ts) runs
 * a public loop, so this hijack uses its own freight shuttle: one merged
 * 3-car train on a rectangular cargo loop centred on the anchor, carrying
 * 4 cargo crates. On foot at the depot (12:00-20:00) start a 4-minute
 * hijack: chase the train, board hands-free when close, hold to unbolt the
 * crate at each of 4 stations in order. The train gains 1 m/s per station;
 * a crate left behind costs 10 s but can still be grabbed at the station.
 * Crates pay PAY.petty (+25% while wanted), finishing pays PAY.heist.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { PAY } from './Bank';
import { Getaway } from './Getaway';

const TRAIN_Y = 5.8;
// Loop corners on pavements (was centred on 185,-60, inside a building).
// Show spot: 287,2,-152,14,272,1,-152
const LOOP = [
  { x: 272, z: -152, name: 'DEPOT DOCK' },
  { x: 302, z: -152, name: 'EAST GATE' },
  { x: 302, z: -92, name: 'NORTH LOOP' },
  { x: 270, z: -92, name: 'WEST LOOP' },
];
const SEGS: { x1: number; z1: number; x2: number; z2: number; len: number; cum: number }[] = [];
let TOTAL = 0;
for (let i = 0; i < LOOP.length; i++) {
  const a = LOOP[i], b = LOOP[(i + 1) % LOOP.length];
  const len = Math.hypot(b.x - a.x, b.z - a.z);
  SEGS.push({ x1: a.x, z1: a.z, x2: b.x, z2: b.z, len, cum: TOTAL });
  TOTAL += len;
}
const CAR_OFF = [-2, -11.5, -21, -5.5]; // crate x-offsets along the train

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function boxAt(x: number, y: number, z: number, w: number, h: number, d: number, hex: number, yaw = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (yaw) g.rotateY(yaw);
  g.translate(x, y, z);
  return paint(g, hex);
}
function segBox(x1: number, z1: number, x2: number, z2: number, y: number, h: number, w: number, hex: number): THREE.BufferGeometry {
  return boxAt((x1 + x2) / 2, y, (z1 + z2) / 2, Math.hypot(x2 - x1, z2 - z1), h, w, hex, Math.atan2(-(z2 - z1), x2 - x1));
}
function posAt(s: number, out: { x: number; z: number; yaw: number }) {
  let w = s % TOTAL; if (w < 0) w += TOTAL;
  let i = SEGS.length - 1;
  while (i > 0 && w < SEGS[i].cum) i--;
  const seg = SEGS[i];
  const t = (w - seg.cum) / seg.len;
  out.x = seg.x1 + (seg.x2 - seg.x1) * t;
  out.z = seg.z1 + (seg.z2 - seg.z1) * t;
  out.yaw = Math.atan2(-(seg.z2 - seg.z1), seg.x2 - seg.x1);
}
function onRoad(x: number, z: number): boolean {
  const nearLine = (v: number) => Math.abs(v - Math.round(v / 82) * 82) < 10;
  return nearLine(x) || nearLine(z);
}
function trainGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let car = 0; car < 3; car++) {
    const cx = -car * 9.5;
    parts.push(boxAt(cx, 0.35, 0, 8.8, 0.5, 1.2, 0x2b333b));
    parts.push(boxAt(cx, 1.7, 0, 8.4, 2.2, 2.4, car === 0 ? 0xc0392b : 0x17809a));
    parts.push(boxAt(cx, 2.95, 0, 8.6, 0.35, 2.5, 0x123b46));
    parts.push(boxAt(cx, 2.35, 0, 8.45, 0.7, 2.45, 0x9fd8e6));
    parts.push(boxAt(cx + 4.2, 1.7, 0, 0.3, 2.2, 2.4, 0xffe9a0));
    parts.push(boxAt(cx - 4.2, 1.7, 0, 0.3, 2.2, 2.4, 0xff4444));
    parts.push(boxAt(cx + 4.4, 1.1, -0.8, 0.2, 0.35, 0.4, 0xfff6c8));
    parts.push(boxAt(cx + 4.4, 1.1, 0.8, 0.2, 0.35, 0.4, 0xfff6c8));
  }
  return mergeGeometries(parts, false)!;
}
function crateGeometry(): THREE.BufferGeometry {
  return mergeGeometries([
    paint(new THREE.BoxGeometry(1.7, 1.15, 1.25).translate(0, 0, 0), 0x8a5a3a),
    paint(new THREE.BoxGeometry(1.8, 0.22, 1.35).translate(0, 0.68, 0), 0xffc93c),
    paint(new THREE.BoxGeometry(0.18, 0.9, 1.3).translate(0.55, 0, 0), 0x5a3a22),
    paint(new THREE.BoxGeometry(0.18, 0.9, 1.3).translate(-0.55, 0, 0), 0x5a3a22),
  ], false)!;
}

type CrateState = 'train' | 'dropped' | 'taken';

export class MonorailHijackChase implements System {
  static anchor = { x: 272, z: -152, r: 100 };
  private group = new THREE.Group();
  private trainMesh!: THREE.Mesh;
  private crates: THREE.Mesh[] = [];
  private crateState: CrateState[] = ['train', 'train', 'train', 'train'];
  private cratePos: { x: number; z: number }[] = LOOP.map((s) => ({ x: s.x, z: s.z }));
  private blip: Blip = { x: 272, z: -152, color: '#ff4444', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private boarded = false;
  private s = 0;
  private dwell = 0;
  private nextStation = 0;
  private visited = 0;
  private taken = 0;
  private timer = 240;
  private justResolved = false;
  private _pos = { x: 272, z: -152, yaw: 0 };
  private _v = new THREE.Vector3();

  private getaway: Getaway;
  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[317, -93, 'the news stand'], [356, -175, 'the laundry door'], [274, -175, 'the ice cellar']], 110, 'cargo');
    (game as any).monorailHijackChase = this;
    this.group.name = 'monorail-hijack-chase';
    this.buildTrack();
    const tmat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.25 });
    this.trainMesh = new THREE.Mesh(trainGeometry(), tmat);
    this.trainMesh.castShadow = false;
    this.trainMesh.name = 'hijack-train';
    this.group.add(this.trainMesh);
    const cmat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0.05 });
    const cgeo = crateGeometry();
    for (let i = 0; i < 4; i++) {
      const m = new THREE.Mesh(cgeo, cmat);
      m.castShadow = false;
      m.name = `hijack-crate-${i}`;
      this.group.add(m);
      this.crates.push(m);
    }
    this.game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  busy() { return this.active; }

  private buildTrack() {
    const parts: THREE.BufferGeometry[] = [];
    for (const seg of SEGS) {
      parts.push(segBox(seg.x1, seg.z1, seg.x2, seg.z2, TRAIN_Y - 0.3, 0.6, 1.7, 0x4a5560));
      parts.push(segBox(seg.x1, seg.z1, seg.x2, seg.z2, TRAIN_Y + 0.1, 0.16, 0.5, 0x9aa4ad));
      parts.push(segBox(seg.x1, seg.z1, seg.x2, seg.z2, TRAIN_Y - 1.0, 0.5, 2.2, 0x39434c));
      for (let d = 12; d < seg.len - 5; d += 24) {
        const t = d / seg.len;
        parts.push(boxAt(seg.x1 + (seg.x2 - seg.x1) * t, TRAIN_Y / 2, seg.z1 + (seg.z2 - seg.z1) * t, 1.3, TRAIN_Y, 1.3, 0x8d8f94));
      }
    }
    for (const s of LOOP) {
      parts.push(boxAt(s.x, TRAIN_Y - 0.25, s.z, 12, 0.5, 4, 0x4e5a63));
      parts.push(boxAt(s.x, TRAIN_Y + 2.3, s.z, 10, 0.15, 3.6, 0x17809a));
      parts.push(boxAt(s.x, 1.1, s.z, 1.6, 2.2, 1.6, 0x2c333a));
      parts.push(boxAt(s.x, 2.55, s.z, 1.6, 0.6, 1.6, 0xffc93c));
    }
    const geo = mergeGeometries(parts, false);
    if (!geo) return;
    parts.forEach((g) => g.dispose());
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.15 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private inHours() {
    const h = this.game.gfx.timeOfDay;
    return h >= 12 && h < 20;
  }

  private startHijack() {
    if (this.active || this.game.player.vehicle || this.game.dead) return;
    if (!this.inHours()) { this.game.hud.toast('HIJACK CLOSED', 'Freight shuttle runs 12:00 to 20:00.'); return; }
    this.active = true; this.boarded = false;
    this.s = 0; this.dwell = 14; this.nextStation = 0; this.visited = 0; this.taken = 0; this.timer = 240;
    this.crateState = ['train', 'train', 'train', 'train'];
    this.crates.forEach((m) => { m.visible = true; });
    this.game.bus.emit('crime', { kind: 'monorail-hijack', heat: 120, position: this.game.player.position.clone() });
    this.game.bus.emit('mission', { kind: 'start', id: 'monorail-hijack', text: 'Hijack the freight shuttle: unbolt 4 cargo crates' });
    (this.game as any).music?.setMood?.('chase');
    this.game.hud.toast('HIJACK!', 'Board the shuttle and unbolt all 4 crates before it outruns you.');
  }

  private endHijack(win: boolean) {
    this.getaway.stop();
    this.active = false; this.boarded = false; this.dwell = 0;
    this.game.player.frozen = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'monorail-hijack' });
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'monorail hijack heist' });
      this.game.hud.toast('HEIST COMPLETE!', `All 4 crates secured. +${PAY.heist} dollars.`);
      (this.game as any).music?.setMood?.('drive');
    } else {
      this.game.hud.toast('OUTRUN', `The shuttle slipped away. ${this.taken}/4 crates taken.`);
    }
  }

  private takeCrate(i: number) {
    if (!this.active || this.crateState[i] !== 'train' && this.crateState[i] !== 'dropped') return;
    this.crateState[i] = 'taken';
    this.crates[i].visible = false;
    this.taken++;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'monorail cargo crate' });
    this.game.bus.emit('toast', { big: `CRATE ${this.taken}/4 UNBOLTED`, small: wanted ? `+${pay} dollars (wanted bonus)` : `+${pay} dollars` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    if (this.boarded) this.alight();
    if (i === this.nextStation && this.dwell > 0) { this.dwell = 0; this.justResolved = true; }
    if (this.taken >= 4) { this.boarded = false; this.game.player.frozen = false; this.setHud(''); this.getaway.start(() => this.endHijack(true), () => this.endHijack(false)); }
  }

  private alight() {
    this.boarded = false;
    this.game.player.frozen = false;
    posAt(this.s, this._pos);
    const perp = 6;
    let ax = this._pos.x - Math.sin(this._pos.yaw) * perp;
    let az = this._pos.z + Math.cos(this._pos.yaw) * perp;
    if (onRoad(ax, az)) { ax = this._pos.x + Math.sin(this._pos.yaw) * perp; az = this._pos.z - Math.cos(this._pos.yaw) * perp; }
    this.game.player.teleport(this._v.set(ax, 0.2, az));
  }

  private board() {
    this.boarded = true;
    this.game.player.frozen = true;
    this.game.hud.toast('ABOARD', 'Hold the prompt to unbolt the cargo crate.');
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - 272) ** 2 + (cam.z + 152) ** 2;
    this.group.visible = camD2 < 400 * 400;
    if (camD2 >= 400 * 400) { this.setHud(''); return; }
    if (!this.active) {
      this.setHud(this.inHours() ? '' : 'MONORAIL HIJACK 12:00-20:00');
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - 272) ** 2 + (p.z + 152) ** 2 < 25) {
        (this.game as any).interact?.offer({
          id: 'monorail-hijack-start', x: 272, y: 1, z: -152, r: 5, priority: 4,
          label: 'Hijack the freight shuttle',
          act: () => this.startHijack(),
        });
      }
      posAt(0, this._pos);
      this.trainMesh.position.set(this._pos.x, TRAIN_Y, this._pos.z);
      this.trainMesh.rotation.y = this._pos.yaw;
      for (let i = 0; i < 4; i++) this.placeCrateOnTrain(i);
      return;
    }
    this.timer -= dt;
    if (this.timer <= 0) { this.endHijack(false); return; }
    const speed = 8 + this.visited;
    if (this.dwell > 0) {
      this.dwell -= dt;
      if (this.dwell <= 0 && this.crateState[this.nextStation] === 'train') {
        this.crateState[this.nextStation] = 'dropped';
        this.cratePos[this.nextStation] = { x: LOOP[this.nextStation].x + 5, z: LOOP[this.nextStation].z + (LOOP[this.nextStation].z < -120 ? 5 : -5) };
        this.timer = Math.max(0, this.timer - 10);
        this.game.hud.toast('CRATE LEFT BEHIND', '10 seconds lost. Grab it at the station!');
        if (this.boarded) this.alight();
        this.nextStation = this.nextStation < 3 ? this.nextStation + 1 : 0;
      }
    } else {
      const prevS = this.s;
      this.s += speed * dt;
      const targetCum = SEGS[this.nextStation].cum;
      if (prevS < targetCum && this.s >= targetCum) {
        this.s = targetCum;
        this.dwell = 14;
        this.visited++;
      }
    }
    if (this.justResolved) {
      this.nextStation = this.nextStation < 3 ? this.nextStation + 1 : 0;
      this.justResolved = false;
    }
    posAt(this.s, this._pos);
    this.trainMesh.position.set(this._pos.x, TRAIN_Y, this._pos.z);
    this.trainMesh.rotation.y = this._pos.yaw;
    for (let i = 0; i < 4; i++) {
      if (this.crateState[i] === 'train') this.placeCrateOnTrain(i);
      else if (this.crateState[i] === 'dropped') {
        this.crates[i].visible = true;
        this.crates[i].position.set(this.cratePos[i].x, 0.7, this.cratePos[i].z);
        this.crates[i].rotation.y = 0;
      }
    }
    const p = this.game.player.position;
    if (!this.boarded && !this.game.player.vehicle && !this.game.dead) {
      if (this.crateState[this.nextStation] === 'train' && (p.x - this._pos.x) ** 2 + (p.z - this._pos.z) ** 2 < 49) this.board();
    }
    if (this.boarded && this.crateState[this.nextStation] !== 'train') this.alight(); // nothing left to unbolt: nobody rides round for ever
    if (this.boarded) {
      this.game.player.teleport(this._v.set(this._pos.x, TRAIN_Y + 1.1, this._pos.z));
      this.game.player.facing = this._pos.yaw + Math.PI / 2;
      if (this.dwell > 0 && this.crateState[this.nextStation] === 'train') {
        (this.game as any).interact?.offer({
          id: 'monorail-hijack-unbolt', x: this._pos.x, y: TRAIN_Y + 1, z: this._pos.z, r: 4, priority: 5,
          hold: 1.5, label: `Unbolt crate - ${LOOP[this.nextStation].name}`,
          act: () => this.takeCrate(this.nextStation),
        });
      }
    }
    for (let i = 0; i < 4; i++) {
      if (this.crateState[i] === 'dropped' && !this.game.player.vehicle && !this.boarded) {
        if ((p.x - this.cratePos[i].x) ** 2 + (p.z - this.cratePos[i].z) ** 2 < 16) {
          (this.game as any).interact?.offer({
            id: `monorail-hijack-grab-${i}`, x: this.cratePos[i].x, y: 1, z: this.cratePos[i].z, r: 4, priority: 4,
            hold: 1.5, label: 'Grab the dropped crate',
            act: () => this.takeCrate(i),
          });
        }
      }
    }
    const left = this.crateState.indexOf('dropped'), target = this.crateState[this.nextStation] === 'train' || left < 0 ? LOOP[this.nextStation] : this.cratePos[left];
    this.blip.x = target.x; this.blip.z = target.z;
    this.game.frameBlips.push(this.blip);
    const secs = Math.max(0, Math.ceil(this.timer));
    this.setHud(`HIJACK ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} - CRATES ${this.taken}/4 - NEXT ${LOOP[this.nextStation].name} - ${speed.toFixed(0)} m/s`);
  }

  private placeCrateOnTrain(i: number) {
    const off = CAR_OFF[i];
    this.crates[i].visible = true;
    this.crates[i].position.set(
      this._pos.x + off * Math.cos(this._pos.yaw), TRAIN_Y + 2.45,
      this._pos.z - off * Math.sin(this._pos.yaw));
    this.crates[i].rotation.y = this._pos.yaw;
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, boarded: this.boarded,
      taken: this.taken, timer: Math.round(this.timer), station: this.nextStation,
      speed: this.active ? 8 + this.visited : 0,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.active = false; this.boarded = false;
    this.game.player.frozen = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).monorailHijackChase;
  }
}
