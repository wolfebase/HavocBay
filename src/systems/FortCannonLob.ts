import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// Fort Esperanza: three stone batteries on a worn earth rampart, gentle slope north (y 16 at the cannon).
// The ball is the pendulum: a hanging ball swings on its own arc beside the gun, and a shot fired
// while it is swinging pays double. A shot fired flat (pendulum held still) costs 10 s.
const CX = -430, CZ = 1858;
const NEAR = 300;
const OPEN_H = 9, CLOSE_H = 20;
const ROUND_TIME = 240, NEED = 4, PENALTY = 10;
const WALL_Z = CZ - 24, TARGET_Z = CZ - 38, WALL_TOP = 3.6;
const TARGET_X = [-439, -433, -427, -421];
const MUZZLE_Y = 1.35;
const PIVOT_X = CX + 4.4, PIVOT_Z = CZ - 1.5, PEND_LEN = 3.2;
const PEND_PERIOD = 3.4, PEND_SWING = 0.72; // first 72% of the cycle swings, the rest the ball hangs flat
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3(1, 1, 1);
const _p = new THREE.Vector3();

interface Arc { name: string; elev: number; speed: number; }
const ARCS: Arc[] = [
  { name: 'LOW', elev: 0.21, speed: 30.3 },
  { name: 'MID', elev: 0.524, speed: 20.7 },
  { name: 'HIGH', elev: 0.84, speed: 19.3 },
];

export class FortCannonLob implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group(); // cannons, batteries, targets, pendulum: visible only while a run is live
  private frontRing: InstHandle | null = null;
  private disposed = false;
  private running = false;
  private flying = false;
  private reloadT = 0;
  private hits = 0;
  private pendulumHits = 0;
  private shotDouble = false;
  private timeLeft = ROUND_TIME;
  private gy = 16;
  private targetY = 20;
  private alive = [true, true, true, true];
  private ball: THREE.Mesh | null = null;
  private pendBall: THREE.Mesh | null = null;
  private pendRope: THREE.Mesh | null = null;
  private pendAngle = 0;
  private pendT = 0;
  private barrel: THREE.Mesh | null = null;
  private barrelPivot = new THREE.Group();
  private sock: THREE.Mesh | null = null;
  private glow: THREE.MeshStandardMaterial | null = null;
  private targetBatch: InstBatch | null = null;
  private aimRing: InstHandle | null = null;
  private marks: InstHandle[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ff9a3d', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private bx = 0; private by = 0; private bz = 0;
  private vx = 0; private vy = 0; private vz = 0;
  private prevZ = 0;
  private windX = 1.5; private windZ = 0.8;
  private windAcc = 0;

  constructor(private game: Game) {
    (game as any).fortCannonLob = this;
    this.group.name = 'fort-cannon-lob';
    this.game.gfx.scene.add(this.group);
    this.liveGroup.name = 'fort-cannon-lob-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    try { const y = this.game.city?.heightAt?.(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback 16 */ }
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.registerPhoneApp();
  }

  private gyAt(z: number): number { return this.gy + (CZ - z) * 0.07; } // gentle slope up to the north
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy(): boolean { return this.running; }
  start() { this.startRound(); }
  stop() { this.endRound(false); }
  private swinging(): boolean { return (this.pendT % PEND_PERIOD) / PEND_PERIOD < PEND_SWING; }

  private registerPhoneApp() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    phone.registerApp({
      key: 'fort-cannon', name: 'CANNON LOB', glyph: 'C', bg: '#b3541e',
      rows: () => [
        { t: 'Fort Cannon Lob', s: this.running ? `Targets ${this.hits}/${NEED} - ${Math.ceil(this.timeLeft)}s left - ${this.swinging() ? 'pendulum swinging x2' : 'flat -10s'}` : this.open() ? `09:00-20:00 - 4 targets, +${PAY.big} dollars` : `Opens ${OPEN_H}:00`, c: '#ffd23f' },
        { t: this.running ? 'End lob' : 'Start lob', s: this.running ? 'Hands-free ball' : 'Fire while the ball swings for double', act: () => { if (this.running) this.endRound(false); else this.startRound(); } },
      ],
    });
  }

  // One shared vertex-colour material for every merged stone / wood / iron part (incl. the tilting barrel).
  private matAll = mats.std({ vertexColors: true, roughness: 0.85 });

  private paint(g: THREE.BufferGeometry, hex: number) {
    const r = ((hex >> 16) & 255) / 255, gg = ((hex >> 8) & 255) / 255, b = (hex & 255) / 255;
    const col = new Float32Array(g.attributes.position.count * 3);
    for (let i = 0; i < col.length; i += 3) { col[i] = r; col[i + 1] = gg; col[i + 2] = b; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return g;
  }
  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
    const g = this.paint(new THREE.BoxGeometry(w, h, d).toNonIndexed(), hex); g.translate(x, y, z); parts.push(g);
  }
  private cyl(parts: THREE.BufferGeometry[], rt: number, rb: number, len: number, x: number, y: number, z: number, rx: number, hex: number) {
    const g = this.paint(new THREE.CylinderGeometry(rt, rb, len, 12).toNonIndexed(), hex);
    if (rx) g.rotateX(rx); g.translate(x, y, z); parts.push(g);
  }
  private finish(parts: THREE.BufferGeometry[]) {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, this.matAll);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.liveGroup.add(mesh);
  }

  private build() {
    const gy = this.gy;
    // At rest: only a CANNON sign and a 2.5 m ring at the cannon (CX, CZ). Everything below
    // goes into liveGroup, shown only while a run is live and hidden again when it ends.
    props.add(this.group, 'sign', { x: CX + 7, y: gy, z: CZ + 6.5, text: 'CANNON', color: 0xff9a3d }); // east front: sign clear of the cannon ring
    this.frontRing = inst.add('ring', { x: CX, y: gy + 0.06, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    // PropKit dressing (6): gantry, cones, crates, neon CANNON, lamp, floodlight.
    props.add(this.liveGroup, 'gantry', { x: CX, y: gy, z: CZ + 9, rotY: Math.PI, text: 'CANNON', color: 0xff9a3d });
    props.add(this.liveGroup, 'cones', { x: CX + 8, y: gy, z: CZ + 3, rotY: -Math.PI / 2, color: 0xff5a1e });
    props.add(this.liveGroup, 'crates', { x: CX - 6, y: gy, z: CZ + 3, rotY: 0.3, color: 0xff9a3d });
    props.add(this.liveGroup, 'neon', { x: CX + 10, y: this.gyAt(WALL_Z) + 3.1, z: WALL_Z + 0.95, text: 'CANNON', color: 0xff9a3d });
    props.add(this.liveGroup, 'lamp', { x: CX + 6.5, y: gy, z: CZ - 4.5, color: 0xffd23f });
    props.add(this.liveGroup, 'floodlight', { x: CX - 6.5, y: gy, z: CZ - 6, rotY: 0.5, color: 0xffd23f });
    for (let i = 0; i < 3; i++) this.marks.push(inst.add('ringThin', { x: CX - 3 + i * 3, y: gy + 0.06, z: CZ + 3.2, scale: 1.4, color: i === 1 ? 0x3cdc5a : 0xffd23f, owner: this.liveGroup }));
    this.buildStone(gy);
    this.buildIron(gy);
    this.buildPendulum(gy);
    this.buildWindsockAndLamp(gy);
    this.buildTargets(gy);
    const ballGeo = new THREE.SphereGeometry(0.42, 14, 10);
    this.myGeos.push(ballGeo);
    this.ball = new THREE.Mesh(ballGeo, mats.std({ color: 0x2b2b2e, roughness: 0.35, metalness: 0.7 }));
    this.ball.castShadow = false; this.ball.visible = false;
    this.liveGroup.add(this.ball);
  }

  private buildStone(gy: number) {
    const p: THREE.BufferGeometry[] = [];
    const STONE = 0x9a8d78, DARK = 0x6f6250, EARTH = 0x7a5f42, GOLD = 0xc9a24a;
    // Worn earth rampart behind the gun, stepped up the slope.
    for (let i = 0; i < 5; i++) this.box(p, 5.6, 0.9, 2.2, CX - 12 + i * 6, gy + 0.45 + i * 0.06, CZ + 2.2 + (i % 2) * 0.3, i % 2 ? EARTH : DARK);
    // Three stone batteries on platforms, one per gun position.
    const bx = [CX - 18, CX, CX + 18];
    for (let b = 0; b < 3; b++) {
      const x = bx[b], z = CZ - 8, y = this.gyAt(z);
      this.box(p, 6.4, 1.1, 4.2, x, y + 0.55, z, b === 1 ? STONE : DARK);          // stone plinth
      this.box(p, 6.8, 0.5, 4.6, x, y + 1.15, z, EARTH);                         // worn earth mound
      this.box(p, 6.8, 1.0, 0.8, x, y + 1.4, z - 2.1, STONE);                    // front parapet
      this.box(p, 0.8, 1.0, 4.6, x - 3.3, y + 1.4, z, DARK);                     // side cheeks
      this.box(p, 0.8, 1.0, 4.6, x + 3.3, y + 1.4, z, DARK);
      this.box(p, 0.5, 0.5, 0.5, x - 2.4, y + 2.1, z - 2.1, GOLD);               // gold corner stones
      this.box(p, 0.5, 0.5, 0.5, x + 2.4, y + 2.1, z - 2.1, GOLD);
    }
    // Parapet wall and target ledge, rising with the slope.
    const wy = this.gyAt(WALL_Z);
    this.box(p, 30, WALL_TOP, 1.6, CX, wy + WALL_TOP / 2, WALL_Z, STONE);
    this.box(p, 30, 0.5, 2.4, CX, wy + WALL_TOP + 0.25, WALL_Z, DARK);
    this.box(p, 1.4, WALL_TOP + 1.2, 1.4, CX - 13, wy + (WALL_TOP + 1.2) / 2, WALL_Z, DARK);
    this.box(p, 1.4, WALL_TOP + 1.2, 1.4, CX + 13, wy + (WALL_TOP + 1.2) / 2, WALL_Z, DARK);
    this.box(p, 3, 0.4, 1.8, CX, this.gyAt(TARGET_Z + 3) + 0.2, TARGET_Z + 3, DARK);
    this.finish(p);
  }

  private buildIron(gy: number) {
    const p: THREE.BufferGeometry[] = [];
    const WOOD = 0x5a4128, WOOD2 = 0x6e5230, IRON = 0x2e3238, RUST = 0x8a4a28;
    // Hero cannon: wooden trail and carriage, iron breech.
    this.box(p, 2.6, 0.5, 2.2, CX, gy + 0.25, CZ, WOOD);
    this.box(p, 1.8, 0.7, 1.6, CX, gy + 0.8, CZ + 0.4, WOOD2);
    this.box(p, 0.5, 1.1, 0.5, CX - 1.1, gy + 1.2, CZ + 0.9, WOOD);
    this.box(p, 0.5, 1.1, 0.5, CX + 1.1, gy + 1.2, CZ + 0.9, WOOD);
    this.box(p, 0.9, 0.4, 1.1, CX, gy + 1.5, CZ, IRON);
    // Two smaller guns on the side batteries (merged, static).
    for (const x of [CX - 18, CX + 18]) {
      const y = this.gyAt(CZ - 8);
      this.box(p, 1.4, 0.5, 1.6, x, y + 1.65, CZ - 8, WOOD2);
      this.cyl(p, 0.2, 0.3, 2.6, x, y + 1.95, CZ - 8.6, Math.PI / 2, IRON);
    }
    // Pendulum frame: two posts and a top bar over the hanging ball.
    const py = this.gyAt(PIVOT_Z);
    this.box(p, 0.3, 4.6, 0.3, PIVOT_X - 1.1, py + 2.3, PIVOT_Z, IRON);
    this.box(p, 0.3, 4.6, 0.3, PIVOT_X + 1.1, py + 2.3, PIVOT_Z, IRON);
    this.box(p, 2.5, 0.3, 0.3, PIVOT_X, py + 4.6, PIVOT_Z, WOOD2);
    this.finish(p);
    // Main barrel tilts with the chosen arc: own geometry, shared vertex-colour material.
    const barrelGeo = this.paint(new THREE.CylinderGeometry(0.28, 0.38, 3.4, 12).toNonIndexed(), IRON);
    barrelGeo.rotateX(Math.PI / 2);
    this.myGeos.push(barrelGeo);
    this.barrel = new THREE.Mesh(barrelGeo, this.matAll);
    this.barrel.position.set(0, 0, -1.4); this.barrel.castShadow = false;
    this.barrelPivot.position.set(CX, gy + MUZZLE_Y, CZ - 0.6);
    this.barrelPivot.rotation.x = -0.52;
    this.barrelPivot.add(this.barrel);
    this.liveGroup.add(this.barrelPivot);
    // Rope hint from the trail: a low iron ring marker on the ground.
    this.marks.push(inst.add('ring', { x: CX, y: gy + 0.06, z: CZ - 4, scale: 1.6, color: 0xff9a3d, owner: this.liveGroup }));
    void RUST;
  }

  private buildPendulum(gy: number) {
    const py = this.gyAt(PIVOT_Z) + 4.6;
    const ropeGeo = new THREE.CylinderGeometry(0.035, 0.035, PEND_LEN, 6);
    this.myGeos.push(ropeGeo);
    this.pendRope = new THREE.Mesh(ropeGeo, this.matAll);
    this.pendRope.geometry = this.paint(ropeGeo, 0x8a6a40);
    this.pendRope.position.set(PIVOT_X, py - PEND_LEN / 2, PIVOT_Z);
    this.pendRope.castShadow = false;
    this.liveGroup.add(this.pendRope);
    const ballGeo = new THREE.SphereGeometry(0.45, 14, 10);
    this.myGeos.push(ballGeo);
    this.pendBall = new THREE.Mesh(ballGeo, mats.std({ color: 0x2b2b2e, roughness: 0.35, metalness: 0.7 }));
    this.pendBall.castShadow = false;
    this.liveGroup.add(this.pendBall);
  }

  private buildWindsockAndLamp(gy: number) {
    // Windsock pole and battery lamp pole in the iron merge is overkill; poles here share matAll via a tiny merge.
    const p: THREE.BufferGeometry[] = [];
    this.cyl(p, 0.06, 0.08, 5, CX - 7, gy + 2.5, CZ - 5, 0, 0x9aa0a6);
    this.cyl(p, 0.07, 0.09, 3.6, CX + 6.5, gy + 1.8, CZ - 4.5, 0, 0x6f6250);
    this.finish(p);
    // One unique emissive material pulses both the windsock and the battery lamp.
    this.glow = mats.unique({ color: 0xffd23f, roughness: 0.6, emissive: 0xff9a3d, emissiveIntensity: 0.4 });
    this.myMats.push(this.glow);
    const sockGeo = new THREE.ConeGeometry(0.42, 2.2, 10); sockGeo.rotateZ(Math.PI / 2);
    this.myGeos.push(sockGeo);
    this.sock = new THREE.Mesh(sockGeo, this.glow);
    this.sock.position.set(CX - 7, gy + 4.8, CZ - 5); this.sock.castShadow = false;
    this.liveGroup.add(this.sock);
    const lampGeo = new THREE.SphereGeometry(0.28, 10, 8);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.glow);
    lamp.position.set(CX + 6.5, gy + 3.75, CZ - 4.5); lamp.castShadow = false;
    this.liveGroup.add(lamp);
  }

  private buildTargets(gy: number) {
    this.targetY = this.gyAt(TARGET_Z) + 2.0;
    void gy;
    this.targetBatch = inst.batch('sphere', NEED, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(0.95, 1.25, 0.95) });
    for (let i = 0; i < NEED; i++) {
      _m.compose(_p.set(TARGET_X[i], this.targetY, TARGET_Z), _q.identity(), _s);
      this.targetBatch.setMatrixAt(i, _m);
      this.targetBatch.setColorAt(i, _c.setHex(0xffd23f));
    }
    this.aimRing = inst.add('ring', { x: TARGET_X[0], y: this.targetY + 0.1, z: TARGET_Z, scale: 2.1, color: 0x3cdc5a, owner: this.liveGroup });
    this.marks.push(this.aimRing);
  }

  private refreshTargets() {
    if (!this.targetBatch) return;
    const next = this.alive.findIndex((a) => a);
    for (let i = 0; i < NEED; i++) {
      if (!this.alive[i]) { this.targetBatch.handles[i]?.setVisible(false); continue; }
      this.targetBatch.handles[i]?.setVisible(true);
      this.targetBatch.setColorAt(i, _c.setHex(i === next ? 0x3cdc5a : 0xffd23f));
    }
    if (this.aimRing) {
      if (next >= 0) { this.aimRing.set(TARGET_X[next], this.targetY + 0.1, TARGET_Z, 2.1); this.aimRing.setVisible(this.running); }
      else this.aimRing.setVisible(false);
    }
  }

  private startRound() {
    if (this.running || !this.open() || this.game.player.vehicle || this.game.dead) return;
    this.liveGroup.visible = true;
    this.running = true; this.flying = false; this.hits = 0; this.pendulumHits = 0; this.timeLeft = ROUND_TIME; this.reloadT = 0; this.pendT = 0;
    this.alive = [true, true, true, true];
    this.refreshTargets();
    this.game.bus.emit('mission', { kind: 'start', id: 'fort-cannon-lob', text: 'Knock 4 targets off the parapet' });
    this.game.hud.toast('CANNON LOB', 'Fire while the ball swings for double - flat shots cost 10s');
    this.sampleWind(true);
  }

  private endRound(win: boolean) {
    if (!this.running) return;
    this.liveGroup.visible = false;
    this.running = false; this.flying = false;
    if (this.ball) this.ball.visible = false;
    this.refreshTargets();
    if (win) {
      const pay = PAY.big + this.pendulumHits * PAY.job;
      this.game.bus.emit('cash', { amount: pay, reason: 'cannon lob' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'fort-cannon-lob' });
      this.game.hud.toast('PARAPET CLEARED', `+${pay} dollars (${this.pendulumHits} pendulum x2)`);
    } else this.game.bus.emit('mission', { kind: 'fail', id: 'fort-cannon-lob' });
    this.setHud('');
  }

  private fire(arcIdx: number) {
    if (!this.running || this.flying || this.reloadT > 0) return;
    const arc = ARCS[arcIdx];
    const next = this.alive.findIndex((a) => a);
    if (next < 0) return;
    this.shotDouble = this.swinging();
    if (!this.shotDouble) this.penalise('FLAT SHOT'); // fired with the pendulum held still
    const dx = TARGET_X[next] - CX, dz = TARGET_Z - (CZ - 0.6);
    const len = Math.hypot(dx, dz) || 1;
    const horiz = arc.speed * Math.cos(arc.elev);
    this.bx = CX; this.by = this.gy + MUZZLE_Y; this.bz = CZ - 0.6;
    this.vx = (dx / len) * horiz; this.vz = (dz / len) * horiz;
    this.vy = arc.speed * Math.sin(arc.elev);
    this.prevZ = this.bz;
    this.flying = true;
    this.barrelPivot.rotation.x = -arc.elev;
    if (this.ball) { this.ball.visible = true; this.ball.position.set(this.bx, this.by, this.bz); }
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_heavy_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, this.gy + 1.5, CZ) });
    this.game.wanted.addHeat(6);
  }

  private penalise(kind: string) {
    this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
    this.game.hud.toast(kind, `-${PENALTY}s`);
  }

  private stepBall(d: number) {
    if (!this.flying) return;
    this.prevZ = this.bz;
    this.vy -= 9.8 * d;
    this.vx += this.windX * 0.35 * d;
    this.vz += this.windZ * 0.35 * d;
    this.bx += this.vx * d; this.by += this.vy * d; this.bz += this.vz * d;
    if (this.ball) this.ball.position.set(this.bx, this.by, this.bz);
    if (this.prevZ > WALL_Z && this.bz <= WALL_Z && this.by < this.gyAt(WALL_Z) + WALL_TOP && Math.abs(this.bx - CX) < 14.5) {
      this.flying = false; if (this.ball) this.ball.visible = false;
      this.reloadT = 0.8; this.penalise('WALL HIT'); return;
    }
    for (let i = 0; i < NEED; i++) {
      if (!this.alive[i]) continue;
      const dx = this.bx - TARGET_X[i], dy = this.by - this.targetY, dz = this.bz - TARGET_Z;
      if (dx * dx + dy * dy + dz * dz < 4.4) {
        this.alive[i] = false; this.hits++;
        if (this.shotDouble) this.pendulumHits++;
        this.flying = false; if (this.ball) this.ball.visible = false;
        this.reloadT = 0.8;
        this.refreshTargets();
        this.game.hud.toast(this.shotDouble ? 'PENDULUM x2 - TARGET DOWN' : 'TARGET DOWN', `${this.hits}/${NEED}`);
        if (this.hits >= NEED) this.endRound(true);
        return;
      }
    }
    if (this.by <= this.gy + 0.35 && this.vy < 0) {
      this.flying = false; if (this.ball) this.ball.visible = false;
      this.reloadT = 0.8; this.penalise('WIND MISS');
    }
  }

  private stepPendulum(d: number) {
    this.pendT += d;
    const phase = (this.pendT % PEND_PERIOD) / PEND_PERIOD;
    this.pendAngle = phase < PEND_SWING ? 0.62 * Math.sin((phase / PEND_SWING) * Math.PI * 2) : 0; // flat: hangs still
    const py = this.gyAt(PIVOT_Z) + 4.6;
    if (this.pendBall) this.pendBall.position.set(PIVOT_X, py - PEND_LEN * Math.cos(this.pendAngle), PIVOT_Z - PEND_LEN * Math.sin(this.pendAngle));
    if (this.pendRope) {
      this.pendRope.rotation.x = this.pendAngle;
      this.pendRope.position.set(PIVOT_X, py - PEND_LEN / 2 * Math.cos(this.pendAngle), PIVOT_Z - PEND_LEN / 2 * Math.sin(this.pendAngle));
    }
    if (this.glow) this.glow.emissiveIntensity = 0.55 + 0.45 * Math.sin(this.pendT * 3.2) * (this.swinging() ? 1 : 0.25);
  }

  private sampleWind(force: boolean) {
    const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    if (w) { this.windX = w.x; this.windZ = w.z; }
    else if (force || this.windAcc > 30) { this.windX = -1.5 + Math.random() * 3; this.windZ = -1 + Math.random() * 2; }
    if (this.sock) {
      this.sock.rotation.y = Math.atan2(this.windZ, -this.windX);
      this.sock.rotation.z = Math.max(-0.35, Math.min(0.35, 0.55 - Math.hypot(this.windX, this.windZ) * 0.05));
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private windLabel(): string {
    const speed = Math.hypot(this.windX, this.windZ);
    const dirs = ['E', 'NE', 'N', 'NW', 'W', 'SW', 'S', 'SE'];
    return `${speed.toFixed(1)} m/s ${dirs[Math.round(((Math.atan2(this.windZ, this.windX) * 180 / Math.PI + 360) % 360) / 45) % 8]}`;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.windAcc += d;
    if (this.windAcc >= 1) { this.windAcc = 0; this.sampleWind(false); }
    if (this.running) this.stepPendulum(d); // pendulum only while a run is live; hidden at rest
    if (this.reloadT > 0) this.reloadT -= d;
    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.endRound(false); this.game.hud.toast('TIME UP', `${this.hits}/${NEED} targets down`); }
      else {
        this.setHud(`CANNON ${this.hits}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${this.swinging() ? 'SWING x2' : 'FLAT -10s'}`);
        if (this.flying) this.stepBall(d);
      }
    }
    const p = this.game.player.position;
    const nearCannon = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36 && !this.game.player.vehicle && !this.game.dead;
    const inter = (this.game as any).interact;
    if (!inter) { if (!this.running && nearCannon) this.setHud(`CANNON LOB - ${this.open() ? '4 targets, fire on the swing' : `opens ${OPEN_H}:00`}`); else if (!this.running) this.setHud(''); return; }
    if (!this.running) {
      if (nearCannon) {
        this.setHud(`CANNON LOB - ${this.open() ? '4 targets, fire on the swing' : `opens ${OPEN_H}:00`}`);
        if (this.open()) inter.offer({ id: 'fort-cannon-start', x: CX, y: 1, z: CZ, r: 6, priority: 4, label: `Start Cannon Lob - 4 targets, +${PAY.big} dollars`, act: () => this.startRound() });
        else inter.offer({ id: 'fort-cannon-closed', x: CX, y: 1, z: CZ, r: 6, priority: 3, label: `CANNON LOB - opens ${OPEN_H}:00`, act: () => this.game.hud.toast('CANNON LOB', `Opens ${OPEN_H}:00, closes ${CLOSE_H}:00`) });
      } else this.setHud('');
      return;
    }
    if (nearCannon && !this.flying && this.reloadT <= 0) {
      for (let i = 0; i < 3; i++) {
        const arc = ARCS[i];
        inter.offer({
          id: `fort-cannon-${arc.name.toLowerCase()}`, x: CX - 3 + i * 3, y: 1, z: CZ + 3.2, r: 2.6, priority: 5,
          label: `${arc.name} arc ${this.swinging() ? '- PENDULUM x2' : '- FLAT -10s'} - wind ${this.windLabel()}`, act: () => this.fire(i),
        });
      }
    }
    if (nearCannon) inter.offer({ id: 'fort-cannon-stop', x: CX, y: 1, z: CZ - 4, r: 3, priority: 2, label: 'Stop lob', act: () => this.endRound(false) });
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, hits: this.hits, pendulumHits: this.pendulumHits, swinging: this.swinging(), flying: this.flying, timeLeft: Math.round(Math.max(0, this.timeLeft)), wind: this.windLabel(), open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.targetBatch?.dispose();
    for (const h of this.marks) h.remove();
    this.frontRing?.remove();
    this.hud?.remove();
    delete (this.game as any).fortCannonLob;
  }
}
