/**
 * S824 Seagull Courier Union - strike pay for a flying post.
 * Pavement hub on street x = -164 (-152, 276), 09:00-15:00. A hold-free offer
 * starts a 4-minute union round: 5 blipped delivery perches in order, hold
 * 1 s to load a gull at each (PAY.petty each, champion gulls pay double),
 * finishing pays PAY.gig. A 40% squabble per perch needs a 1 s break-up hold
 * or the delivery stalls. Loaded gulls fly back to the hub.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { terrainHeight } from './Layout';
import { props } from '../render/PropKit';

const CX = -152, CZ = 276; // pavement of street x = -164
const ROUND_TIME = 240, GOAL = 5, OPEN_H = 9, CLOSE_H = 15, NEAR = 600;
const CANDIDATES: { x: number; z: number }[] = [
  { x: -176, z: 262 }, { x: -176, z: 270 }, { x: -176, z: 282 }, { x: -176, z: 288 },
  { x: -152, z: 288 }, { x: -152, z: 296 }, { x: -152, z: 304 }, { x: -152, z: 312 },
];

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z); return tint(flat(g), hex);
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  return part(new THREE.BoxGeometry(w, h, d), x, y, z, 0, ry, 0, hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10) {
  return part(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, 0, 0, 0, hex);
}
function sph(r: number, x: number, y: number, z: number, hex: number, sx = 1, sy = 1, sz = 1) {
  const g = new THREE.SphereGeometry(r, 10, 8); g.scale(sx, sy, sz);
  return part(g, x, y, z, 0, 0, 0, hex);
}
function cone(r: number, h: number, x: number, y: number, z: number, hex: number, rx = 0) {
  return part(new THREE.ConeGeometry(r, h, 10), x, y, z, rx, 0, 0, hex);
}

interface Perch { x: number; z: number; y: number; champion: boolean; squabble: boolean; broken: boolean; loaded: boolean; }
interface Flight { idx: number; fx: number; fy: number; fz: number; tx: number; ty: number; tz: number; t: number; dur: number; }
interface GullState { x: number; y: number; z: number; yaw: number; }

export class SeagullCourierUnion implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private perches: Perch[] = [];
  private idx = 0;
  private delivered = 0;
  private flights: Flight[] = [];
  private gulls: GullState[] = [];
  private bodies: InstBatch | null = null;
  private wings: InstBatch | null = null;
  private _m = new THREE.Matrix4();
  private _gull = new THREE.Matrix4();
  private _wingLocal = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _p = new THREE.Vector3();
  private _s = new THREE.Vector3();
  private _up = new THREE.Vector3(0, 1, 0);
  private _zAxis = new THREE.Vector3(0, 0, 1);
  private ring!: InstHandle;
  private hubRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private rounds = 0;

  constructor(private game: Game) {
    (game as any).seagullCourierUnion = this;
    this.group.name = 'seagull-courier-union';
    game.gfx.scene.add(this.group);
    this.buildHub();
    this.buildGulls();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group, visible: false });
    this.hubRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 7, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'gull-union', name: 'GULL UNION', glyph: 'G', bg: '#2f6f6a',
        rows: () => [
          { t: 'Seagull Courier Union', s: this.active ? `Round running - ${this.delivered}/${GOAL} loaded` : `Open ${OPEN_H}:00-${CLOSE_H}:00`, c: '#ffd23f' },
          { t: 'Start a union round', s: `${GOAL} deliveries, finish pays ${PAY.gig} dollars`, act: () => this.startRound() },
        ],
      });
    }
  }

  busy(): boolean { return this.active; }
  private inHours() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private buildHub() {
    const hy = terrainHeight(CX, CZ);
    const parts: THREE.BufferGeometry[] = [];
    // canopy on poles + packing table + crates + banner poles
    for (const [px, pz] of [[-2.4, -1.8], [2.4, -1.8], [-2.4, 1.8], [2.4, 1.8]] as const)
      parts.push(cyl(0.07, 0.09, 3, CX + px, hy + 1.5, CZ + pz, 0x6a4a2e));
    parts.push(box(6, 0.12, 4.4, CX, hy + 3.05, CZ, 0xe8403a));
    parts.push(box(6.4, 0.08, 4.8, CX, hy + 3.2, CZ, 0xf4f0e6));
    parts.push(box(3.4, 0.85, 1.4, CX, hy + 0.43, CZ, 0x7a5a38));
    // delivery perch posts at every candidate (one round uses 5 of them)
    for (const c of CANDIDATES) {
      const y = terrainHeight(c.x, c.z);
      parts.push(cyl(0.08, 0.1, 2.4, c.x, y + 1.2, c.z, 0x6a4a2e));
      parts.push(box(1.4, 0.09, 0.09, c.x, y + 2.4, c.z, 0x6a4a2e));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    props.add(this.group, 'crates', { x: CX - 2.6, z: CZ + 2.6, rotY: 0.4, color: 0xf2c230 });
    props.add(this.group, 'crates', { x: CX + 2.6, z: CZ + 2.6, rotY: -0.3, color: 0x2a6ad8 });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 4, text: 'GULL UNION', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX - 1, z: CZ + 5 });
    for (const c of CANDIDATES) props.add(this.group, 'crates', { x: c.x + 1.1, z: c.z, rotY: 0.3, color: 0xf2c230 });
  }

  private buildGulls() {
    const parts: THREE.BufferGeometry[] = [
      sph(0.42, 0, 0, 0, 0xf4f0e6, 1, 0.8, 1.35),
      sph(0.24, 0, 0.22, 0.5, 0xf4f0e6),
      cone(0.09, 0.4, 0, 0.2, 0.85, 0xe8a020, Math.PI / 2),
      sph(0.05, 0.14, 0.3, 0.52, 0x222222), sph(0.05, -0.14, 0.3, 0.52, 0x222222),
    ];
    const merged = mergeGeometries(parts, false) ?? new THREE.BoxGeometry(0.5, 0.4, 1);
    parts.forEach((g) => g.dispose());
    if (!inst.hasKind('union-gull-body')) inst.defineKind('union-gull-body', merged, mats.std({ vertexColors: true, roughness: 0.8 }));
    else merged.dispose();
    if (!inst.hasKind('union-gull-wing')) inst.defineKind('union-gull-wing', new THREE.BoxGeometry(1.05, 0.05, 0.42), mats.std({ color: 0xe8e2d2, roughness: 0.8, side: THREE.DoubleSide }));
    this.bodies = inst.batch('union-gull-body', GOAL, { owner: this.group });
    this.wings = inst.batch('union-gull-wing', GOAL * 2, { owner: this.group });
    this.bodies.visible = false; this.wings.visible = false;
    for (let i = 0; i < GOAL; i++) this.gulls.push({ x: CX, y: 2, z: CZ, yaw: 0 });
  }

  private placeGull(i: number, flap: number) {
    const g = this.gulls[i]; if (!g) return;
    this._gull.compose(this._p.set(g.x, g.y, g.z), this._q.setFromAxisAngle(this._up, g.yaw), this._s.set(1, 1, 1));
    this.bodies?.setMatrixAt(i, this._gull);
    this._wingLocal.compose(this._p.set(0.6, 0.12, -0.05), this._q.setFromAxisAngle(this._zAxis, flap), this._s.set(1, 1, 1));
    this._m.copy(this._gull).multiply(this._wingLocal);
    this.wings?.setMatrixAt(i * 2, this._m);
    this._wingLocal.compose(this._p.set(-0.6, 0.12, -0.05), this._q.setFromAxisAngle(this._zAxis, -flap), this._s.set(1, 1, 1));
    this._m.copy(this._gull).multiply(this._wingLocal);
    this.wings?.setMatrixAt(i * 2 + 1, this._m);
  }

  private startRound() {
    if (this.active || this.game.dead || this.game.player.vehicle || !this.inHours()) return;
    // other gull features may be busy - do not double-book the flock
    for (const name of ['SeagullShift', 'SeagullGoldRush', 'PigeonPost']) {
      const f = this.game.feature<{ debug?: () => { active?: boolean } }>(name);
      if (f?.debug?.().active) { this.game.hud.toast('GULLS BUSY', `${name} is already flying`); return; }
    }
    const pool = [...CANDIDATES].sort(() => Math.random() - 0.5).slice(0, GOAL);
    this.perches = pool.map((c) => ({
      x: c.x, z: c.z, y: terrainHeight(c.x, c.z),
      champion: Math.random() < 0.2, squabble: Math.random() < 0.4, broken: false, loaded: false,
    }));
    this.idx = 0; this.delivered = 0; this.flights = []; this.active = true;
    this.timeLeft = ROUND_TIME; this.rounds++;
    this.perches.forEach((p, i) => {
      const g = this.gulls[i]; if (!g) return;
      g.x = p.x; g.y = p.y + 2.55; g.z = p.z; g.yaw = Math.atan2(CX - p.x, CZ - p.z);
      this.placeGull(i, 0);
    });
    this.bodies!.visible = true; this.wings!.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'seagull-courier-union', text: 'Union round: load 5 gull deliveries' });
    this.game.hud.toast('UNION ROUND', `Load ${GOAL} gulls in ${ROUND_TIME / 60} minutes - finish pays ${PAY.gig} dollars`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
  }

  private endRound(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.ring.setVisible(false);
    if (this.bodies) this.bodies.visible = false;
    if (this.wings) this.wings.visible = false;
    this.flights = [];
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'seagull-courier-union' });
    this.game.hud.toast(ok ? 'UNION ROUND DONE' : 'ROUND OVER', ok ? `All ${GOAL} loaded - bonus banked` : `${this.delivered}/${GOAL} loaded before time ran out`);
    this.setHud('');
  }

  private loadGull() {
    const p = this.perches[this.idx]; if (!p || p.loaded) return;
    p.loaded = true; this.delivered++;
    const pay = p.champion ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: p.champion ? 'champion gull delivery' : 'gull courier delivery' });
    this.game.hud.toast(p.champion ? 'CHAMPION GULL!' : 'DELIVERY LOADED', `${this.delivered}/${GOAL} - +${pay} dollars`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4 });
    // loaded gull flies back to the hub, then the next perch is current
    const hy = terrainHeight(CX, CZ);
    const sx = CX - 2 + (this.delivered - 1) * 1.1, sz = CZ + 2.2;
    this.flights.push({ idx: this.delivered - 1, fx: p.x, fy: p.y + 2.55, fz: p.z, tx: sx, ty: hy + 2.6, tz: sz, t: 0, dur: 4 + Math.hypot(sx - p.x, sz - p.z) / 14 });
    this.idx++;
    if (this.delivered >= GOAL) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'union round bonus' });
      this.game.hud.toast('STRIKE PAY', `Round complete - +${PAY.gig} dollars`);
      this.endRound(true);
    }
  }

  private breakSquabble() {
    const p = this.perches[this.idx]; if (!p || !p.squabble || p.broken) return;
    p.broken = true;
    this.game.hud.toast('SQUABBLE BROKEN UP', 'The gulls settle down - load when ready');
    (this.game as any).audio?.play?.('/assets/audio/kenney-impact-sounds/jump_001.ogg', { volume: 0.35 });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const d2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    this.group.visible = d2 < NEAR * NEAR;
    if (d2 > NEAR * NEAR) { this.setHud(''); this.ring.setVisible(false); return; }
    this.hubRing.setColor(this.inHours() ? 0xffd23f : 0x888888);

    if (!this.active) {
      const p = this.game.player.position;
      if (this.inHours() && !this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'seagull-union-start', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: `Start union round - ${GOAL} gull deliveries, finish pays ${PAY.gig} dollars`,
          act: () => this.startRound(),
        });
      } else if (!this.inHours() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 60 * 60) {
        this.setHud(`Seagull Courier Union - open ${OPEN_H}:00-${CLOSE_H}:00`);
      } else this.setHud('');
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.inHours() ? '#ffd23f' : '#888888';
      this.game.frameBlips.push(this.blip);
      return;
    }

    if (this.game.dead) { this.endRound(false); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRound(false); return; }

    const cur = this.perches[this.idx];
    if (cur) {
      this.blip.x = cur.x; this.blip.z = cur.z; this.blip.color = cur.champion ? '#ff9d2e' : '#ffd23f';
      this.game.frameBlips.push(this.blip);
      this.ring.set(cur.x, cur.y + 0.06, cur.z, 3); this.ring.setColor(cur.squabble && !cur.broken ? 0xff5544 : 0xffd23f); this.ring.setVisible(true);
      const p = this.game.player.position;
      if (!this.game.player.vehicle && (p.x - cur.x) ** 2 + (p.z - cur.z) ** 2 < 36) {
        if (cur.squabble && !cur.broken) {
          (this.game as any).interact?.offer({
            id: 'seagull-union-squabble', x: cur.x, y: 1, z: cur.z, r: 6, priority: 5, hold: 1,
            label: 'Break up the squabble - delivery stalled', act: () => this.breakSquabble(),
          });
        } else {
          (this.game as any).interact?.offer({
            id: 'seagull-union-load', x: cur.x, y: 1, z: cur.z, r: 6, priority: 5, hold: 1,
            label: cur.champion ? `Load champion gull - pays ${PAY.petty * 2} dollars` : `Load gull - pays ${PAY.petty} dollars`,
            act: () => this.loadGull(),
          });
        }
      }
      // staged gulls bob and flap; a squabble shakes both birds at the perch
      const gi = this.gulls[this.idx];
      if (gi && !cur.loaded) {
        const fighting = cur.squabble && !cur.broken;
        gi.y = cur.y + 2.55 + Math.sin(this.game.time * (fighting ? 18 : 2)) * (fighting ? 0.12 : 0.05);
        if (fighting) gi.yaw += Math.sin(this.game.time * 20) * 0.04;
        this.placeGull(this.idx, Math.sin(this.game.time * (fighting ? 22 : 3)) * (fighting ? 0.7 : 0.12));
      }
    } else this.ring.setVisible(false);

    // flying gulls: straight line to the hub with a flap
    for (let i = this.flights.length - 1; i >= 0; i--) {
      const f = this.flights[i]; f.t += dt;
      const k = Math.min(1, f.t / f.dur);
      const g = this.gulls[f.idx]; if (!g) { this.flights.splice(i, 1); continue; }
      g.x = f.fx + (f.tx - f.fx) * k; g.y = f.fy + (f.ty - f.fy) * k + Math.sin(k * Math.PI) * 3.5; g.z = f.fz + (f.tz - f.fz) * k;
      g.yaw = Math.atan2(f.tx - f.fx, f.tz - f.fz);
      this.placeGull(f.idx, Math.sin(this.game.time * 13) * 0.55);
      if (k >= 1) this.flights.splice(i, 1);
    }

    this.setHud(`UNION ROUND  ${Math.ceil(this.timeLeft)}s   loaded ${this.delivered}/${GOAL}${cur ? (cur.squabble && !cur.broken ? '   SQUABBLE!' : cur.champion ? '   CHAMPION GULL' : '') : ''}`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, delivered: this.delivered, timeLeft: Math.max(0, Math.round(this.timeLeft)), inHours: this.inHours(), squabble: !!this.perches[this.idx]?.squabble && !this.perches[this.idx]?.broken, rounds: this.rounds };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.hud?.remove();
    this.ring.remove();
    this.hubRing.remove();
    this.bodies?.dispose(); this.bodies = null;
    this.wings?.dispose(); this.wings = null;
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).seagullCourierUnion;
  }
}
