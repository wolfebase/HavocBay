import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 1030, CZ = 780, NEAR = 300;
const HUB_X = 1042, HUB_Z = 780;
const COUNT = 4, TIME = 300, DROWN_CD = 2.5, SPEED_SOUND = 343;
const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _c = new THREE.Color();
const COMPASS = ['E', 'NE', 'N', 'NW', 'W', 'SW', 'S', 'SE'];

interface Echo { x: number; z: number; d: number; cache: number }
interface CacheSpot { x: number; z: number; found: boolean }

export class EchoCacheHunt implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: HUB_X, z: HUB_Z, color: '#35e0ff', size: 10 };
  private homeRing!: InstHandle;
  private echoRing!: InstHandle;
  private distRing!: InstHandle;
  private crossRing!: InstHandle;
  private caches!: InstBatch;
  private pebble: THREE.Mesh;
  private pebbleGeo = new THREE.SphereGeometry(0.16, 10, 8);
  private active = false;
  private timeLeft = 0;
  private found = 0;
  private spots: CacheSpot[] = [];
  private echoes: Echo[] = [];
  private pred: { x: number; z: number } | null = null;
  private lastThrowAt = -99;
  private echoDueAt = -1;
  private pendingEcho: Echo | null = null;
  private pebbleT = -1;
  private pebbleFrom = _v;
  private pebbleTo = new THREE.Vector3();
  private echoFxT = 0;
  private echoFxX = 0;
  private echoFxZ = 0;
  private lastEchoText = '';
  private rockGeo: THREE.BufferGeometry | null = null;

  constructor(private game: Game) {
    (game as any).echoCacheHunt = this;
    this.group.name = 'echo-cache-hunt';
    game.gfx.scene.add(this.group);
    const gy = this.ground(CX, CZ);
    props.add(this.group, 'stall', { x: HUB_X, y: gy, z: HUB_Z, rotY: -Math.PI / 2, text: 'ECHO\nCACHE', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: HUB_X - 3, y: gy, z: HUB_Z + 2.5, color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: HUB_X + 2.5, y: gy, z: HUB_Z - 3, color: 0xffd23f });
    props.add(this.group, 'neon', { x: HUB_X, y: gy + 4.2, z: HUB_Z, rotY: -Math.PI / 2, text: 'ECHO', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: HUB_X + 3, y: gy, z: HUB_Z + 2, rotY: 0.3, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: HUB_X - 2, y: gy, z: HUB_Z - 3, color: 0x2a6fd8 });
    props.add(this.group, 'bench', { x: CX + 4, y: this.ground(CX + 4, CZ + 3), z: CZ + 3, rotY: 0.5, color: 0x35e0ff });
    this.buildRocks();
    this.homeRing = inst.add('ring', { x: HUB_X, y: gy + 0.06, z: HUB_Z, scale: 4, color: 0x35e0ff, owner: this.group });
    this.echoRing = inst.add('ring', { x: CX, y: gy + 0.06, z: CZ, scale: 1, color: 0xffd23f, owner: this.group });
    this.echoRing.setVisible(false);
    this.distRing = inst.add('ring', { x: CX, y: gy + 0.06, z: CZ, scale: 1, color: 0x35e0ff, owner: this.group });
    this.distRing.setVisible(false);
    this.crossRing = inst.add('ring', { x: CX, y: gy + 0.06, z: CZ, scale: 2.5, color: 0x3cdc5a, owner: this.group });
    this.crossRing.setVisible(false);
    this.caches = inst.batch('sphere', COUNT, { owner: this.group, base: new THREE.Matrix4().makeScale(0.4, 0.4, 0.4), color: 0xffd23f });
    for (let i = 0; i < COUNT; i++) this.caches.handles[i].setVisible(false);
    this.pebble = new THREE.Mesh(this.pebbleGeo, mats.std({ color: 0x9a9aa2, roughness: 0.7 }));
    this.pebble.castShadow = false;
    this.pebble.visible = false;
    this.group.add(this.pebble);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aee9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD not ready */ }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 14.1;
  }

  private buildRocks() {
    const parts: THREE.BufferGeometry[] = [];
    const spots: [number, number, number][] = [
      [CX - 14, CZ - 9, 1.6], [CX + 18, CZ + 12, 2.2], [CX - 24, CZ + 14, 1.3], [CX + 30, CZ - 14, 1.9],
      [CX - 8, CZ + 26, 1.1], [CX + 12, CZ - 22, 1.4], [CX - 38, CZ - 2, 2.0], [CX + 38, CZ + 4, 1.2],
    ];
    for (const [x, z, s] of spots) {
      const g = new THREE.DodecahedronGeometry(s, 0).toNonIndexed();
      g.scale(1, 0.7, 0.9);
      g.rotateY(x * 0.13 + z);
      g.translate(x, this.ground(x, z) + s * 0.25, z);
      parts.push(g);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.rockGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x7d8288, roughness: 0.95, flatShading: true }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 10 && h < 18;
  }

  private fuzzy(): number {
    const w = (this.game as any).weather;
    const rain = w?.cur?.rain ?? 0, fog = w?.cur?.fog ?? 0, wind = Math.hypot(w?.wind?.x ?? 0, w?.wind?.z ?? 0) ?? 0;
    return rain > 0.4 || fog > 0.5 || wind > 6 ? 0.14 : 0.04;
  }

  start() {
    if (this.active || this.disposed) return;
    this.spots = [];
    const tries = new Set<string>();
    while (this.spots.length < COUNT) {
      const a = Math.random() * Math.PI * 2;
      const r = 28 + Math.random() * 55;
      const x = CX + Math.sin(a) * r, z = CZ + Math.cos(a) * r;
      const k = `${Math.round(x / 10)},${Math.round(z / 10)}`;
      if (tries.has(k)) continue;
      tries.add(k);
      this.spots.push({ x, z, found: false });
    }
    for (let i = 0; i < COUNT; i++) {
      _m.makeTranslation(this.spots[i].x, this.ground(this.spots[i].x, this.spots[i].z) + 0.4, this.spots[i].z);
      this.caches.setMatrixAt(i, _m);
      this.caches.handles[i].setColor(0xffd23f);
      this.caches.handles[i].setVisible(false);
    }
    this.active = true; this.timeLeft = TIME; this.found = 0;
    this.echoes = []; this.pred = null; this.lastThrowAt = -99; this.echoDueAt = -1; this.pendingEcho = null;
    this.pebbleT = -1; this.echoFxT = 0; this.lastEchoText = '';
    this.crossRing.setVisible(false); this.distRing.setVisible(false); this.echoRing.setVisible(false);
    this.game.bus.emit('mission', { kind: 'start', id: 'echo-cache-hunt', text: 'Find 4 echo caches in 5 minutes' });
    this.game.hud.toast('ECHO HUNT', 'Throw a pebble - the echo delay is the distance');
    this.setHud('ECHO HUNT 0/4 - throw a pebble');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* no audio */ }
  }

  stop(win = false) {
    if (!this.active) return;
    this.active = false;
    this.pebbleT = -1; this.pebble.visible = false;
    this.echoRing.setVisible(false); this.distRing.setVisible(false); this.crossRing.setVisible(false);
    for (let i = 0; i < COUNT; i++) this.caches.handles[i].setVisible(false);
    this.setHud('');
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'echo cache hunt' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'echo-cache-hunt' });
      this.game.hud.toast('ALL CACHES FOUND', `+${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'echo-cache-hunt' });
      this.game.hud.toast('ECHO HUNT OVER', `${this.found}/${COUNT} caches found`);
    }
    try { (this.game as any).audio?.play(win ? '/assets/audio/kenney-interface-sounds/success_001.ogg' : '/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* no audio */ }
  }

  busy(): boolean { return this.active; }

  private targetIndex(): number { return this.spots.findIndex((s) => !s.found); }

  private throwPebble() {
    if (!this.active) return;
    const p = this.game.player.position;
    if (this.game.time - this.lastThrowAt < DROWN_CD) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('DROWNED ECHO', 'Too soon - the echo was lost, 10 seconds gone');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_002.ogg', { volume: 0.5 }); } catch { /* no audio */ }
      return;
    }
    const ti = this.targetIndex();
    if (ti < 0) return;
    this.lastThrowAt = this.game.time;
    const f = this.game.player.facing ?? 0;
    const dx = Math.sin(f), dz = Math.cos(f);
    this.pebbleFrom.set(p.x, p.y + 1.2, p.z);
    this.pebbleTo.set(p.x + dx * 11, this.ground(p.x + dx * 11, p.z + dz * 11) + 0.1, p.z + dz * 11);
    this.pebbleT = 0;
    this.echoDueAt = -1;
    this.pendingEcho = null;
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.4, position: _v.set(p.x, p.y + 1, p.z) }); } catch { /* no audio */ }
  }

  private resolveEcho() {
    const ti = this.targetIndex();
    if (ti < 0 || !this.pendingEcho) return;
    const s = this.spots[ti];
    const err = this.fuzzy();
    const trueD = Math.hypot(s.x - this.pendingEcho.x, s.z - this.pendingEcho.z);
    const heard = trueD * (1 + (Math.random() * 2 - 1) * err);
    const echo: Echo = { x: this.pendingEcho.x, z: this.pendingEcho.z, d: heard, cache: ti };
    this.echoes.push(echo);
    const bearing = Math.atan2(s.x - echo.x, s.z - echo.z);
    const idx = Math.round(((bearing + Math.PI) / (Math.PI / 4))) % 8;
    const delay = (heard * 2 / SPEED_SOUND).toFixed(2);
    const rel = this.relative(bearing);
    this.lastEchoText = `ECHO ${Math.round(heard)} m - ${delay}s - ${COMPASS[idx]} - ${rel}`;
    this.setHud(`${this.lastEchoText} - ${Math.ceil(this.timeLeft)}s`);
    this.game.hud.toast('ECHO', `${Math.round(heard)} metres, ${COMPASS[idx]} - ${rel}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: _v.set(s.x, this.ground(s.x, s.z) + 1, s.z) }); } catch { /* no audio */ }
    this.distRing.set(echo.x, this.ground(echo.x, echo.z) + 0.07, echo.z, heard);
    this.distRing.setColor(0x35e0ff);
    this.distRing.setVisible(true);
    this.tryCross(ti);
  }

  private relative(bearing: number): string {
    const f = this.game.player.facing ?? 0;
    let off = bearing - f;
    while (off > Math.PI) off -= Math.PI * 2;
    while (off < -Math.PI) off += Math.PI * 2;
    const a = Math.abs(off);
    if (a < 0.5) return 'ahead';
    if (a > Math.PI - 0.5) return 'behind';
    return off > 0 ? 'right' : 'left';
  }

  private tryCross(ti: number) {
    const list = this.echoes.filter((e) => e.cache === ti);
    if (list.length < 2) return;
    const a = list[list.length - 2], b = list[list.length - 1];
    const dx = b.x - a.x, dz = b.z - a.z;
    const d = Math.hypot(dx, dz);
    if (d < 3 || d > a.d + b.d || Math.abs(a.d - b.d) > d) { this.pred = null; return; }
    const along = (a.d * a.d - b.d * b.d + d * d) / (2 * d);
    const h2 = a.d * a.d - along * along;
    if (h2 < 0) { this.pred = null; return; }
    const h = Math.sqrt(h2);
    const mx = a.x + (dx / d) * along, mz = a.z + (dz / d) * along;
    const ox = -dz / d, oz = dx / d;
    const p1x = mx + ox * h, p1z = mz + oz * h;
    this.pred = { x: p1x, z: p1z }; // first crossing only: the other one is the wrong-crossing trap
    this.crossRing.set(this.pred.x, this.ground(this.pred.x, this.pred.z) + 0.07, this.pred.z, 2.5);
    this.crossRing.setColor(0x3cdc5a);
    this.crossRing.setVisible(true);
    this.setHud(`CROSSING MARKED - walk to the green ring, ${Math.ceil(this.timeLeft)}s`);
  }

  private digCache(i: number) {
    const s = this.spots[i];
    if (!s || s.found) return;
    s.found = true;
    this.found++;
    this.caches.handles[i].setVisible(false);
    this.echoes = this.echoes.filter((e) => e.cache !== i);
    this.pred = null;
    this.crossRing.setVisible(false);
    this.game.hud.toast('CACHE FOUND', `${this.found}/${COUNT} - ${PAY.gig} dollars if you finish in time`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.55, position: _v.set(s.x, this.ground(s.x, s.z) + 1, s.z) }); } catch { /* no audio */ }
    if (this.found >= COUNT) this.stop(true);
    else this.setHud(`CACHE ${this.found}/${COUNT} - throw again for the next one`);
  }

  private digWrong() {
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.pred = null;
    this.crossRing.setVisible(false);
    this.game.hud.toast('WRONG CROSSING', 'No cache there - 10 seconds gone');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* no audio */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dxc = cam.x - CX, dzc = cam.z - CZ;
    const near = dxc * dxc + dzc * dzc < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.active) this.setHud(''); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const h = this.game.gfx.timeOfDay;
    if (!this.active) {
      const dHub = Math.hypot(p.x - HUB_X, p.z - HUB_Z);
      if (dHub < 60) {
        this.homeRing.set(HUB_X, this.ground(HUB_X, HUB_Z) + 0.06, HUB_Z, 4 + Math.sin(this.game.time * 3) * 0.3);
        this.homeRing.setColor(this.open() ? 0x35e0ff : 0x666666);
        this.homeRing.setVisible(true);
        this.blip.x = HUB_X; this.blip.z = HUB_Z; this.blip.color = this.open() ? '#35e0ff' : '#888888';
        this.game.frameBlips.push(this.blip);
      } else this.homeRing.setVisible(false);
      if (onFoot && dHub < 7) {
        if (this.open()) (this.game as any).interact?.offer({
          id: 'echo-cache-hunt-start', x: HUB_X, y: 1, z: HUB_Z, r: 7, priority: 4,
          label: `Start echo hunt - 4 caches, 5 minutes, pays ${PAY.gig} dollars`,
          act: () => this.start(),
        });
        else this.setHud('ECHO HUNT - 10:00 to 18:00 on the ridge flat');
      } else this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.stop(false); return; }
    if (onFoot && Math.hypot(p.x - CX, p.z - CZ) < 150) {
      (this.game as any).interact?.offer({
        id: 'echo-cache-hunt-throw', x: p.x, y: 1, z: p.z, r: 3, priority: 5,
        label: this.echoFxT > 0 ? 'Throw pebble (echo still ringing)' : 'Throw pebble - listen for the echo',
        act: () => this.throwPebble(),
      });
    }
    const ti = this.targetIndex();
    if (ti >= 0) {
      const s = this.spots[ti];
      const dNear = Math.hypot(p.x - s.x, p.z - s.z);
      this.caches.handles[ti].setVisible(dNear < 5);
      if (onFoot && dNear < 2.4) {
        (this.game as any).interact?.offer({
          id: 'echo-cache-hunt-dig', x: s.x, y: 1, z: s.z, r: 2.4, priority: 8,
          label: `Dig up cache ${this.found + 1}/${COUNT}`,
          act: () => this.digCache(ti),
        });
      } else if (onFoot && this.pred && Math.hypot(p.x - this.pred.x, p.z - this.pred.z) < 2.4) {
        (this.game as any).interact?.offer({
          id: 'echo-cache-hunt-wrong', x: this.pred.x, y: 1, z: this.pred.z, r: 2.4, priority: 6,
          label: 'Dig at the crossing',
          act: () => this.digWrong(),
        });
      }
    }
    if (this.pebbleT >= 0) {
      this.pebbleT += dt / 0.55;
      const t = Math.min(1, this.pebbleT);
      this.pebble.position.lerpVectors(this.pebbleFrom, this.pebbleTo, t);
      this.pebble.position.y = this.pebbleFrom.y + (this.pebbleTo.y - this.pebbleFrom.y) * t + Math.sin(t * Math.PI) * 2.2;
      this.pebble.visible = true;
      if (t >= 1) {
        this.pebbleT = -1;
        this.pebble.visible = false;
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.4, position: _v.set(this.pebbleTo.x, this.pebbleTo.y + 0.3, this.pebbleTo.z) }); } catch { /* no audio */ }
        const idx = this.targetIndex();
        if (idx >= 0) {
          const s = this.spots[idx];
          const d = Math.hypot(s.x - this.pebbleTo.x, s.z - this.pebbleTo.z);
          this.pendingEcho = { x: this.pebbleTo.x, z: this.pebbleTo.z, d, cache: idx };
          this.echoDueAt = this.game.time + d / SPEED_SOUND + 0.15;
          this.echoRing.set(this.pebbleTo.x, this.ground(this.pebbleTo.x, this.pebbleTo.z) + 0.06, this.pebbleTo.z, 1);
          this.echoRing.setVisible(true);
          this.echoFxX = this.pebbleTo.x; this.echoFxZ = this.pebbleTo.z; this.echoFxT = 0.01;
        }
      }
    }
    if (this.echoDueAt >= 0 && this.game.time >= this.echoDueAt) {
      this.echoDueAt = -1;
      this.resolveEcho();
      const e = this.pendingEcho;
      this.pendingEcho = null;
      if (e) {
        _c.setHex(0x35e0ff);
        this.echoRing.set(e.x, this.ground(e.x, e.z) + 0.06, e.z, 1);
        this.echoRing.setColor(_c);
      }
    }
    if (this.echoFxT > 0) {
      this.echoFxT += dt;
      const age = Math.min(1, this.echoFxT / 1.2);
      this.echoRing.set(this.echoFxX, this.ground(this.echoFxX, this.echoFxZ) + 0.06, this.echoFxZ, 1 + age * 8);
      if (this.echoFxT > 1.2) { this.echoFxT = 0; this.echoRing.setVisible(false); }
    }
    const secs = Math.ceil(this.timeLeft);
    const want = this.pred ? `CROSSING MARKED - green ring - ${secs}s` : this.lastEchoText ? `${this.lastEchoText} - ${secs}s` : `CACHES ${this.found}/${COUNT} - throw a pebble - ${secs}s`;
    if (h < 10 || h >= 18) this.setHud(`${want} - hunt ends at 18:00`);
    else this.setHud(want);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, found: this.found, timeLeft: Math.ceil(this.timeLeft), open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.pebbleT = -1;
    this.game.gfx.scene.remove(this.group);
    if (this.rockGeo) this.rockGeo.dispose();
    this.pebbleGeo.dispose();
    this.homeRing.remove();
    this.echoRing.remove();
    this.distRing.remove();
    this.crossRing.remove();
    this.caches.dispose();
    this.hud?.remove();
    delete (this.game as any).echoCacheHunt;
  }
}
