import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -517, CZ = 431; // east strip (anchor)
const STALL_X = -517, STALL_Z = 431;
const NEAR = 300;
const ROUND_S = 300;
const NEED = 4; // crates needed before a tower can be knocked; 5 is the max
const PENALTY_S = 10;
const LEVELS = 5;
const CRATE = 1.1;
const TOWERS = [
  { x: -508, z: 427 },
  { x: -508, z: 433 },
  { x: -502, z: 427 },
  { x: -502, z: 433 },
];
const WIND_X = 1; // wind blows east (+x): flags stream east, towers lean east
const HOLD_STACK = 1.2;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(CRATE, CRATE, CRATE);
const _zero = new THREE.Vector3(0, 0, 0);
const _zAxis = new THREE.Vector3(0, 0, 1);
const _c = new THREE.Color();
const WOODS = [0x9a743d, 0x8a5f30, 0xb0884d, 0x7d5227, 0xa87f45, 0x8d9299, 0x6f767e, 0x9aa3ad];

interface Crate { x: number; y: number; z: number; vx: number; vy: number; vz: number; rot: number; rotV: number; landed: boolean }
type TowerState = 'empty' | 'build' | 'ready' | 'wobble' | 'fall' | 'down';
interface Tower { x: number; z: number; state: TowerState; built: number; lean: number; leanV: number; wobbleT: number; fallT: number; pushes: number; earlyFall: boolean; crates: Crate[] }

export class CrateTowerTopple implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private flagsGroup = new THREE.Group();
  private disposed = false;
  private groundY = 0;
  private padY = 0;
  private towers: Tower[] = [];
  private batch: InstBatch;
  private pushRing: InstHandle;
  private blip: Blip = { x: STALL_X, z: STALL_Z, color: '#ffb347', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private running = false;
  private active = 0;
  private left = 0;
  private toppled = 0;
  private wins = 0;
  private windT = 0;
  private wind = 0.4;
  private leanHint = 0; // -1 wrong side, 0 none, 1 knock would land (refreshed 1 Hz)
  private leanAcc = 0;
  private nearest = -1;
  private parked: unknown = null;
  private flags: THREE.Mesh[] = [];
  private flagMat: THREE.MeshBasicMaterial | null = null;
  private poleGeo: THREE.CylinderGeometry | null = null;
  private flagGeo: THREE.BoxGeometry | null = null;

  constructor(private game: Game) {
    (game as any).crateTowerTopple = this;
    this.group.name = 'crate-tower-topple';
    this.game.gfx.scene.add(this.group);
    try { const g = this.game.city.heightAt(CX, CZ); if (Number.isFinite(g)) this.groundY = g; } catch { /* flat fallback */ }
    this.padY = this.groundY;
    this.build();
    this.buildFlags();
    this.batch = inst.batch(prop('crateUnit'), TOWERS.length * LEVELS, { owner: this.group });
    this.pushRing = inst.add('ring', { x: CX, y: this.padY + 0.06, z: CZ, scale: 2.2, color: 0xffd23f, owner: this.group, visible: false });
    this.buildTowers();
    this.writeMatrices();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd9a0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'topple', name: 'TOPPLE', glyph: 'T', bg: '#b3541e',
      rows: () => [{ t: 'Crate Tower Topple', s: this.running ? `${this.toppled}/${TOWERS.length} toppled - ${Math.ceil(this.left)}s left` : `09:00-18:00 - build 4 towers, finish pays ${PAY.gig} dollars`, c: '#ffb347' },
        { t: 'Build and topple', s: 'Stack crates against the wind, then knock the lean', act: () => this.start() }],
    });
    this.spawnTruck();
  }

  private build() {
    const gy = this.groundY;
    props.add(this.group, 'stall', { x: STALL_X, y: gy, z: STALL_Z, rotY: Math.PI / 2, text: 'TOPPLE YARD', color: 0x9a4a28 });
    props.add(this.group, 'crates', { x: STALL_X - 2.6, y: gy, z: STALL_Z + 2.4, rotY: 0.5, color: 0x8a6a40 });
    props.add(this.group, 'pallets', { x: STALL_X - 3.2, y: gy, z: STALL_Z - 2.2, rotY: -0.3, color: 0x9a7a4a });
    props.add(this.group, 'barrels', { x: -506, y: gy, z: 426, rotY: 0.2, color: 0x33506b });
    props.add(this.group, 'lamp', { x: -513, y: gy, z: 437.5, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: -506, y: gy, z: 437.5, color: 0xffe0b0 });
    props.add(this.group, 'cones', { x: -517, y: gy, z: 438, rotY: Math.PI / 2, color: 0xff7a1e });
  }

  private buildFlags() {
    this.flagsGroup.name = 'topple-flags';
    this.group.add(this.flagsGroup);
    this.poleGeo = new THREE.CylinderGeometry(0.05, 0.05, 3.2, 6);
    this.flagGeo = new THREE.BoxGeometry(1.1, 0.55, 0.04);
    this.flagGeo.translate(0.55, 0, 0); // pivot at the pole, flag streams +x (downwind)
    this.flagMat = mats.uniqueBasic({ color: 0xff7a1e });
    const spots: Array<[number, number]> = [[-523, 425.5], [-511, 424.8], [-499, 435.2], [-523, 436.8]];
    for (const [x, z] of spots) {
      const pole = new THREE.Mesh(this.poleGeo, mats.std({ color: 0x6b6257, roughness: 0.8 }));
      pole.position.set(x, this.groundY + 1.6, z);
      pole.castShadow = false;
      this.flagsGroup.add(pole);
      const flag = new THREE.Mesh(this.flagGeo, this.flagMat);
      flag.position.set(x, this.groundY + 2.9, z);
      flag.castShadow = false;
      this.flagsGroup.add(flag);
      this.flags.push(flag);
    }
  }

  private spawnTruck() {
    if (typeof (this.game as any).spawnVehicle !== 'function' || !Array.isArray((this.game as any).vehicles)) return;
    try {
      const v = this.game.spawnVehicle('truck', new THREE.Vector3(-526, this.groundY + 0.9, 436), Math.PI / 2, 0xb3541e);
      if (v) { (v as any).input && ((v as any).input.handbrake = true); this.parked = v; }
    } catch { this.parked = null; }
  }

  private buildTowers() {
    this.towers.length = 0;
    for (let i = 0; i < TOWERS.length; i++) {
      const t: Tower = { x: TOWERS[i].x, z: TOWERS[i].z, state: 'empty', built: 0, lean: 0, leanV: 0, wobbleT: 0, fallT: 0, pushes: 0, earlyFall: false, crates: [] };
      for (let l = 0; l < LEVELS; l++) t.crates.push({ x: t.x, y: this.padY + CRATE * (l + 0.5), z: t.z, vx: 0, vy: 0, vz: 0, rot: 0, rotV: 0, landed: false });
      this.towers.push(t);
    }
    for (let i = 0; i < this.batch.handles.length; i++) this.batch.setColorAt(i, _c.setHex(WOODS[(i * 7 + 3) % WOODS.length]));
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 18; }
  busy(): boolean { return this.running; }

  start() {
    if (this.disposed || this.running) return;
    this.buildTowers();
    this.running = true; this.active = 0; this.left = ROUND_S; this.toppled = 0; this.leanHint = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'crate-tower-topple', text: 'Build 4 towers against the wind, then knock the lean' });
    this.game.hud.toast('TOPPLE YARD', `Build 4 towers in ${ROUND_S / 60} minutes - brace against the gusts`);
  }

  stop(ok = true) {
    if (!this.running) return;
    this.running = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'crate-tower-topple' });
    this.buildTowers(); this.writeMatrices();
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private thud(x: number, z: number, vol: number) {
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: vol, position: { x, y: this.padY + 1, z } });
  }

  private activeTower(): Tower | null { return this.towers[this.active] ?? null; }

  private stackCrate() {
    if (!this.running) return;
    const t = this.activeTower();
    if (!t || (t.state !== 'empty' && t.state !== 'build') || t.built >= LEVELS) return;
    t.built++;
    t.state = t.built >= NEED ? 'ready' : 'build';
    // a crate placed in a gust sits a little further downwind: the lean you see is the lean you built
    this.thud(t.x, t.z, 0.4);
    if (t.state === 'ready') this.game.hud.toast('TOWER LEANS', t.built >= LEVELS ? 'Full height - knock from the upwind side' : '4 high - knock from the upwind side');
    else this.game.hud.toast(`CRATE ${t.built}/${NEED}`, 'Wind is pushing - brace against it');
    this.writeMatrices();
  }

  private knockNearest() {
    if (!this.running) { if (!this.open() || this.game.player.vehicle || this.game.dead) return; this.start(); return; }
    const t = this.activeTower();
    if (!t || t.state !== 'ready') return;
    const p = this.game.player.position;
    const pushDir = Math.atan2(t.x - p.x, t.z - p.z); // direction the knock travels
    const leanAngle = t.lean >= 0 ? 0 : Math.PI; // lean points downwind (+x) unless pushed back
    const weak = Math.cos(pushDir - leanAngle) > 0.35;
    t.pushes++;
    if (weak) {
      this.beginFall(t, false);
      const second = t.pushes > 1;
      if (second) { this.left = Math.max(0, this.left - PENALTY_S); this.game.hud.toast('SECOND KNOCK', `Down, but minus ${PENALTY_S} seconds`); }
      else this.game.hud.toast('CLEAN TOPPLE!', 'Aimed at the lean - the whole stack goes');
      this.thud(t.x, t.z, 0.6);
    } else {
      t.state = 'wobble'; t.wobbleT = 0.9;
      this.left = Math.max(0, this.left - PENALTY_S);
      this.game.hud.toast('WOBBLED - IT STANDS', `Wrong side of the lean - minus ${PENALTY_S} seconds`);
      this.thud(t.x, t.z, 0.45);
    }
  }

  private beginFall(t: Tower, early: boolean) {
    t.state = 'fall'; t.fallT = 0; t.earlyFall = early;
    const dir = t.lean < 0 ? -1 : WIND_X;
    for (let l = 0; l < t.built; l++) {
      const c = t.crates[l];
      c.landed = false; c.vx = dir * (1.2 + l * 1.1); c.vz = (l % 2 ? 0.3 : -0.3); c.vy = 1.2 + l * 0.5; c.rotV = dir * (1.6 + l * 0.7);
    }
  }

  private writeMatrices() {
    let idx = 0;
    for (const t of this.towers) {
      const wob = t.state === 'wobble' ? Math.sin(t.wobbleT * 20) * 0.09 * (t.wobbleT / 0.9) : 0;
      const leanEff = t.lean + wob;
      for (let l = 0; l < LEVELS; l++) {
        const c = t.crates[l];
        if (l >= t.built || t.state === 'empty') {
          _m.compose(_p.set(t.x, this.padY - 1, t.z), _q.identity(), _zero);
        } else if (t.state === 'fall' || t.state === 'down') {
          _e.set(c.rot, l * 0.9, l * 0.4); _q.setFromEuler(_e);
          _m.compose(_p.set(c.x, c.y, c.z), _q, _s);
        } else {
          const shift = leanEff * l * 0.45;
          _q.setFromAxisAngle(_zAxis, -leanEff * l * 0.32);
          _m.compose(_p.set(t.x + shift, this.padY + CRATE * (l + 0.5), t.z), _q, _s);
        }
        this.batch.setMatrixAt(idx++, _m);
      }
    }
  }

  private stepFalls(d: number): boolean {
    let moved = false;
    for (const t of this.towers) {
      if (t.state !== 'fall') continue;
      moved = true;
      t.fallT += d;
      let allDown = true;
      for (let l = 0; l < t.built; l++) {
        const c = t.crates[l];
        if (c.landed) continue;
        allDown = false;
        c.vy -= 9.8 * d; c.x += c.vx * d; c.y += c.vy * d; c.z += c.vz * d; c.rot += c.rotV * d;
        if (c.y <= this.padY + CRATE * 0.5 && c.vy < 0) {
          c.y = this.padY + CRATE * 0.5; c.landed = true; c.vx = c.vy = c.vz = 0; c.rot = Math.PI / 2;
          this.thud(c.x, c.z, 0.3);
        }
      }
      if (allDown || t.fallT > 2.2) {
        for (let l = 0; l < t.built; l++) { const c = t.crates[l]; c.landed = true; if (c.y < this.padY + CRATE * 0.5) c.y = this.padY + CRATE * 0.5; }
        if (t.earlyFall) {
          this.game.hud.toast('THE WIND TOOK IT', `Built ${t.built} high, then gone - minus ${PENALTY_S} seconds`);
          this.left = Math.max(0, this.left - PENALTY_S);
          t.state = 'empty'; t.built = 0; t.lean = 0; t.leanV = 0; t.pushes = 0; t.earlyFall = false;
        } else {
          t.state = 'down'; this.toppled++;
          this.game.hud.toast(`TOWER DOWN ${this.toppled}/${TOWERS.length}`, this.toppled >= TOWERS.length ? 'All four built and toppled' : 'Next lot - build against the wind');
          if (this.toppled >= TOWERS.length) {
            this.running = false; this.wins++;
            try { localStorage.setItem('havocbay-crate-tower-wins', String(this.wins)); } catch { /* private mode */ }
            this.game.bus.emit('mission', { kind: 'pass', id: 'crate-tower-topple' });
            this.game.bus.emit('cash', { amount: PAY.gig, reason: 'crate tower topple' });
            this.game.hud.toast('TOPPLE CHAMPION', `+${PAY.gig} dollars - 4 towers, one knock each`);
            this.leanHint = 0; this.setHud('');
          } else this.active = this.toppled; // next lot in line
        }
      }
    }
    return moved;
  }

  private stepWindAndLean(d: number) {
    this.windT += d;
    const gust = Math.pow(Math.max(0, Math.sin(this.windT * 0.45)), 3);
    this.wind = Math.max(0.15, 0.35 + gust * 1.15 + Math.sin(this.windT * 1.7) * 0.12);
    // flags stream downwind, flutter faster in a gust
    for (let i = 0; i < this.flags.length; i++) {
      const f = this.flags[i];
      f.rotation.y = Math.sin(this.windT * (6 + this.wind * 4) + i * 1.7) * 0.16 * this.wind;
      f.rotation.z = -0.12 - this.wind * 0.12;
    }
    if (!this.running) return;
    const t = this.activeTower();
    if (!t || t.state !== 'build') return; // only a tower still being built can be blown over
    const axis = (this.game.input as any)?.axis ? this.game.input.axis('KeyA', 'KeyD') : 0; // A braces upwind, D gives in
    const push = this.wind * (0.35 + t.built * 0.13);
    t.leanV += (push - t.lean * (1.7 - t.built * 0.08) - t.leanV * 1.15 + axis * 2.6) * d;
    t.lean += t.leanV * d;
    if (Math.abs(t.lean) > 1.05) { t.lean = Math.sign(t.lean) * 1.05; this.beginFall(t, true); this.thud(t.x, t.z, 0.5); }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.pushRing.setVisible(false); this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    this.stepWindAndLean(d);
    // nearest lot: the active tower while a round runs, any lot for the entry offer
    this.nearest = -1; let best = 4.5 * 4.5;
    if (onFoot) {
      const from = this.running ? this.active : 0;
      const count = this.running ? 1 : this.towers.length;
      for (let k = 0; k < count; k++) {
        const i = this.running ? from : k;
        const t = this.towers[i];
        if (t.state === 'fall' || t.state === 'down') continue;
        const d2 = (p.x - t.x) ** 2 + (p.z - t.z) ** 2;
        if (d2 < best) { best = d2; this.nearest = i; }
      }
    }
    if (this.nearest >= 0 && this.open()) {
      const t = this.towers[this.nearest];
      this.pushRing.set(t.x, this.padY + 0.06, t.z, 2.2);
      this.pushRing.setColor(this.running && t.state === 'ready' ? (this.leanHint > 0 ? 0x3cdc5a : this.leanHint < 0 ? 0xff5544 : 0xffd23f) : 0xffd23f);
      this.pushRing.setVisible(true);
      this.game.frameBlips.push(this.blip);
      if (!this.running) {
        (this.game as any).interact?.offer({
          id: 'crate-tower-topple', x: t.x, y: this.padY + 1, z: t.z, r: 4.5, priority: 3,
          label: `Build & topple - 4 towers, ${PAY.gig} dollars, wind is up`,
          act: () => this.knockNearest(),
        });
      } else if (t.state === 'empty' || t.state === 'build') {
        (this.game as any).interact?.offer({
          id: 'crate-tower-topple-stack', x: t.x, y: this.padY + 1, z: t.z, r: 4.5, priority: 3, hold: HOLD_STACK,
          label: `Hold - stack crate ${t.built + 1}/${LEVELS} (need ${NEED}) - brace against the wind`,
          act: () => this.stackCrate(),
        });
      } else if (t.state === 'ready') {
        (this.game as any).interact?.offer({
          id: 'crate-tower-topple-knock', x: t.x, y: this.padY + 1, z: t.z, r: 4.5, priority: 3,
          label: `Knock the lean - ${this.toppled}/${TOWERS.length} down, ${Math.ceil(this.left)}s left`,
          act: () => this.knockNearest(),
        });
      }
    } else this.pushRing.setVisible(false);
    // 1 Hz: is the player on the side a knock would land?
    if (this.running) {
      this.leanAcc += d;
      if (this.leanAcc >= 1) {
        this.leanAcc = 0;
        const t = this.activeTower();
        if (this.nearest >= 0 && t && t.state === 'ready') {
          const pushDir = Math.atan2(t.x - p.x, t.z - p.z);
          const leanAngle = t.lean >= 0 ? 0 : Math.PI;
          this.leanHint = Math.cos(pushDir - leanAngle) > 0.35 ? 1 : Math.cos(pushDir - leanAngle) < -0.35 ? -1 : 0;
        } else this.leanHint = 0;
      }
      const t = this.activeTower();
      this.left -= d;
      if (this.left <= 0) { this.left = 0; if (this.toppled < TOWERS.length) { this.game.hud.toast('TIME UP', `${this.toppled}/${TOWERS.length} towers down`); this.stop(false); } }
      if (t && (t.state === 'empty' || t.state === 'build')) this.setHud(`BUILD ${t.built}/${NEED} crates - LEAN ${Math.round(Math.abs(t.lean) * 100)}% ${t.lean >= 0 ? 'east' : 'west'} - ${Math.ceil(this.left)}s left`);
      else if (t && t.state === 'ready') this.setHud(`KNOCK ${this.toppled}/${TOWERS.length} - leaning ${Math.round(Math.abs(t.lean) * 100)}% ${t.lean >= 0 ? 'east' : 'west'} - ${Math.ceil(this.left)}s left`);
      else this.setHud(`TOPPLE ${this.toppled}/${TOWERS.length} down - ${Math.ceil(this.left)}s left`);
    } else if (this.nearest >= 0 && this.open()) {
      this.setHud(`Topple yard - build 4 towers against the wind, 4 pay ${PAY.gig} dollars`);
    } else this.setHud('');
    let dirty = false;
    for (const t of this.towers) if (t.state === 'wobble') { t.wobbleT -= d; dirty = true; if (t.wobbleT <= 0) t.state = 'ready'; }
    const at = this.activeTower();
    if (at && at.state === 'build') dirty = true; // lean moves every frame while building
    if (dirty || this.stepFalls(d)) this.writeMatrices();
  }

  debug() {
    const t = this.activeTower();
    return {
      active: this.running || this.towers.some((x) => x.state === 'fall' || x.state === 'wobble'),
      visible: this.group.visible, running: this.running, toppled: this.toppled, left: Math.round(this.left),
      open: this.open(), wins: this.wins, nearest: this.nearest, leanHint: this.leanHint,
      wind: Math.round(this.wind * 100) / 100, lean: t ? Math.round(t.lean * 100) / 100 : 0, built: t ? t.built : 0,
      state: t ? t.state : 'none',
      towers: this.towers.map((x) => x.state), vehicles: Array.isArray((this.game as any).vehicles) ? (this.game as any).vehicles.length : -1,
      x: CX, z: CZ,
    };
  }

  dispose() {
    this.disposed = true; this.running = false;
    if (this.parked) { try { if ((this.parked as any) !== (this.game.player as any)?.vehicle && !(this.parked as any)?.destroyed) this.game.removeVehicle(this.parked as never); } catch { /* gone */ } this.parked = null; }
    this.game.gfx.scene.remove(this.group);
    this.poleGeo?.dispose(); this.flagGeo?.dispose(); this.flagMat?.dispose();
    this.batch.dispose();
    this.pushRing.remove();
    this.hud?.remove();
    delete (this.game as any).crateTowerTopple;
  }
}
