/**
 * S50 — The Bayshore Marathon. 07:00-09:00 every day, 120 instanced runners
 * in 6 pacer groups stream along the Sunset Shore beachfront (x -164..369
 * on the z=369 road) past a start/finish arch, 3 water tables, balloon lines
 * and 30 cheering peds. Press E at the start arch to join the 5K: hold W to
 * run, A/D to change lanes, stamina drains at speed (cramp past 85% used),
 * finish in 6 real minutes for 200 dollars and respect. Water tables
 * restore stamina. Runners + cheerers are one InstancedMesh each, the
 * scenery is one merged mesh: 3 draws total. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const X0 = -164, X1 = 369, Z = 369, COURSE = X1 - X0;
const START_H = 7, END_H = 9, MAX_DIST = 600;
const RUNNERS = 120, GROUPS = 6, PER_GROUP = RUNNERS / GROUPS;
const CHEERS = 30, LIMIT = 360, PRIZE = 200;
const LANES = [-3.6, -1.2, 1.2, 3.6]; // z offsets from the road centre
const TABLES = [-82, 41, 164]; // water-table x positions
const SHIRTS = [0xd81f2b, 0x2ec4ff, 0xffd23e, 0x35e08a, 0xb45cff, 0xff8c1a, 0xf2f2f4, 0x3f8cff];

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number,
  x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}
function hash(i: number, salt: number): number { // deterministic 0..1
  let h = (i * 2654435761 + salt * 40503) >>> 0;
  h ^= h >>> 13; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
/** Low-poly runner facing +X: legs, shorts, torso (white = shirt tint), arms, head. */
function runnerGeo(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) {
    part(p, new THREE.BoxGeometry(0.16, 0.72, 0.16), 0x8a5a3c, s * 0.14, 0.36, 0);
    part(p, new THREE.BoxGeometry(0.18, 0.34, 0.18), 0xffffff, s * 0.14, 1.02, 0);
    part(p, new THREE.BoxGeometry(0.13, 0.6, 0.13), 0x8a5a3c, s * 0.42, 1.25, 0, 0, 0, s * 0.35);
  }
  part(p, new THREE.BoxGeometry(0.52, 0.62, 0.32), 0xffffff, 0, 1.55, 0);
  part(p, new THREE.SphereGeometry(0.17, 10, 8), 0xe8b88a, 0, 2.08, 0);
  part(p, new THREE.SphereGeometry(0.18, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.55), 0x3a2a1a, 0, 2.1, 0);
  return mergeGeometries(p, false)!;
}

export class Marathon implements System {
  private folk: Crowd | null = null; private fans: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  readonly position = new THREE.Vector3(X0, 2, Z);
  private kit!: THREE.Mesh;
  private runners!: THREE.InstancedMesh;
  private cheerers!: THREE.InstancedMesh;
  private group = new THREE.Group();
  private hint: HTMLDivElement;
  private hud: HTMLDivElement;
  private rX = new Float32Array(RUNNERS);
  private rLane = new Float32Array(RUNNERS);
  private rPhase = new Float32Array(RUNNERS);
  private rGroup = new Uint8Array(RUNNERS);
  private cX = new Float32Array(CHEERS);
  private cZ = new Float32Array(CHEERS);
  private cPhase = new Float32Array(CHEERS);
  private cSide = new Float32Array(CHEERS);
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3();
  private scl = new THREE.Vector3(1, 1, 1); private tmpCol = new THREE.Color();
  private visible = false; private announced = false;
  private racing = false; private dist = 0; private lane = 1; private zPos = LANES[1];
  private speed = 0; private stamina = 100; private elapsed = 0;
  private cramp = 0; private hudT = 0; private lastHint = '';
  private tableUsed = new Uint8Array(TABLES.length);
  private lastSpeedTxt = ''; private lastStamTxt = '';

  constructor(private game: Game) {
    (game as any).marathon = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;top:64px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;color:#fff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    this.hud.innerHTML = '<div id="hb-mar-title" style="font-size:24px;font-weight:800;letter-spacing:3px;color:#ffd23e">BAYSHORE 5K</div>' +
      '<div id="hb-mar-line" style="font-size:18px;font-weight:700;letter-spacing:1px">0 m &middot; 6:00</div>' +
      '<div style="width:260px;height:9px;margin:6px auto 0;background:rgba(0,0,0,.55);border:1px solid #ffd23e;border-radius:5px"><div id="hb-mar-stam" style="height:100%;width:100%;background:#35e08a;border-radius:5px"></div></div>';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.buildKit();
    this.buildRunners();
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  debug() {
    return {
      active: this.isOpen(), visible: this.visible, runners: RUNNERS,
      racing: this.racing, distance: Math.round(this.dist), stamina: Math.round(this.stamina),
      cramped: this.cramp > 0, elapsed: +this.elapsed.toFixed(1),
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= START_H && h < END_H; }
  private groundY(x: number, z: number) { return this.game.city.heightAt(x, z); }

  private buildKit() {
    const p: THREE.BufferGeometry[] = [];
    for (const ax of [X0, X1]) { // start + finish arches
      for (const s of [-1, 1]) part(p, new THREE.BoxGeometry(0.5, 5.2, 0.5), 0x2b6fd8, ax, 2.6, Z + s * 5.4);
      part(p, new THREE.BoxGeometry(0.6, 0.7, 11.4), 0x2b6fd8, ax, 5.3, Z);
      part(p, new THREE.BoxGeometry(0.62, 0.9, 11.0), ax === X0 ? 0x35e08a : 0xffd23e, ax, 5.3, Z);
      part(p, new THREE.BoxGeometry(0.3, 0.3, 11.2), 0xffd23e, ax, 4.8, Z);
      for (let i = -2; i <= 2; i++) part(p, new THREE.BoxGeometry(0.12, 5.1, 0.12), 0x8a8f99, ax + 0.3, 2.55, Z + i * 2.6);
      part(p, new THREE.BoxGeometry(2.4, 0.06, 11), ax === X0 ? 0x35e08a : 0xffd23e, ax, 0.03, Z); // start/finish mat
    }
    for (const tx of TABLES) { // water tables + canopy + bottles
      part(p, new THREE.BoxGeometry(3.4, 0.9, 1.1), 0xd8d8e0, tx, 0.45, Z - 7.2);
      part(p, new THREE.BoxGeometry(3.6, 0.08, 1.3), 0x2ec4ff, tx, 0.94, Z - 7.2);
      part(p, new THREE.BoxGeometry(4.2, 0.1, 2.2), 0xff8c1a, tx, 2.9, Z - 7.2);
      for (const s of [-1, 1]) part(p, new THREE.BoxGeometry(0.09, 2.9, 0.09), 0x6a4a2a, tx + s * 2.0, 1.45, Z - 7.2);
      for (let i = 0; i < 8; i++) part(p, new THREE.CylinderGeometry(0.07, 0.07, 0.32, 6), i % 2 ? 0x2ec4ff : 0x35e08a, tx - 1.5 + i * 0.43, 1.14, Z - 7.2);
    }
    for (let i = 0; i <= 9; i++) { // balloon-line poles + merged balloons on both sides
      const x = X0 + (i * COURSE) / 9;
      for (const s of [-1, 1]) {
        part(p, new THREE.CylinderGeometry(0.09, 0.11, 5.6, 6), 0x9aa0aa, x, 2.8, Z + s * 10.5);
        part(p, new THREE.SphereGeometry(0.55, 10, 8), SHIRTS[i % SHIRTS.length], x + 1.4, 5.2, Z + s * 10.5);
        part(p, new THREE.SphereGeometry(0.45, 10, 8), SHIRTS[(i + 3) % SHIRTS.length], x + 2.4, 4.9, Z + s * 10.5);
      }
    }
    for (let d = 100; d < COURSE; d += 100) { // distance markers + lane cones
      part(p, new THREE.BoxGeometry(1.1, 0.8, 0.12), 0xf2f2f4, X0 + d, 0.4, Z - 10.6);
      for (const lx of [-3.6, 1.2]) part(p, new THREE.ConeGeometry(0.22, 0.55, 8), 0xff8c1a, X0 + d, 0.28, Z + lx);
    }
    for (let i = 0; i < 12; i++) { // crowd barriers near the start
      const x = X0 - 14 + i * 3.2;
      part(p, new THREE.BoxGeometry(3.0, 0.7, 0.1), 0xd8d8e0, x, 0.35, Z - 7.2);
      part(p, new THREE.BoxGeometry(3.0, 0.08, 0.1), 0x2b6fd8, x, 0.7, Z - 7.2);
    }
    const merged = mergeGeometries(p, false)!;
    this.kit = new THREE.Mesh(merged, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0.1 }));
    this.kit.name = 'marathon-kit';
    this.kit.castShadow = true; this.kit.receiveShadow = true;
    this.group.add(this.kit);
  }

  private buildRunners() {
    const geo = runnerGeo();
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75 });
    this.runners = new THREE.InstancedMesh(geo, mat, RUNNERS);
    this.runners.name = 'marathon-runners';
    this.runners.castShadow = true; this.runners.frustumCulled = false;
    this.cheerers = new THREE.InstancedMesh(geo, mat, CHEERS);
    this.cheerers.name = 'marathon-cheerers';
    this.cheerers.frustumCulled = false;
    for (let i = 0; i < RUNNERS; i++) {
      this.rGroup[i] = Math.floor(i / PER_GROUP);
      this.rLane[i] = LANES[Math.floor(hash(i, 1) * LANES.length)];
      this.rPhase[i] = hash(i, 2) * Math.PI * 2;
      this.rX[i] = X0 - 30 + hash(i, 3) * (COURSE + 60);
      this.runners.setColorAt(i, this.tmpCol.setHex(SHIRTS[(i + this.rGroup[i]) % SHIRTS.length]));
    }
    if (this.runners.instanceColor) this.runners.instanceColor.needsUpdate = true;
    for (let i = 0; i < CHEERS; i++) {
      this.cX[i] = X0 - 20 + hash(i, 11) * (COURSE + 40);
      this.cSide[i] = i % 2 ? 1 : -1;
      this.cZ[i] = Z + this.cSide[i] * (10.4 + hash(i, 12) * 1.4);
      this.cPhase[i] = hash(i, 13) * Math.PI * 2;
      this.cheerers.setColorAt(i, this.tmpCol.setHex(SHIRTS[(i * 2) % SHIRTS.length]));
    }
    if (this.cheerers.instanceColor) this.cheerers.instanceColor.needsUpdate = true;
    this.group.add(this.runners, this.cheerers);
    this.folk = dressPeople(this.runners, 'casual', { trial: true, owner: this.runners, look: (i) => ({ legs: 'shorts', jacket: null, dress: false, skirt: undefined, coat: false, hat: null, bag: null, kit: true, top: SHIRTS[(i + this.rGroup[i]) % SHIRTS.length] }) });
    this.fans = dressPeople(this.cheerers, 'casual', { trial: true, owner: this.cheerers, yaw: -Math.PI / 2, act: (i) => (i % 3 ? 'clap' : 'cheer') }); // the boxes looked along the road
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  private startRace() {
    this.racing = true; this.dist = 0; this.lane = 1; this.zPos = LANES[1];
    this.speed = 0; this.stamina = 100; this.elapsed = 0; this.cramp = 0;
    this.tableUsed.fill(0); this.hudT = 0;
    const g = this.game;
    g.player.frozen = true;
    g.player.teleport(new THREE.Vector3(X0, this.groundY(X0, Z + LANES[1]), Z + LANES[1]));
    g.player.facing = Math.PI / 2;
    g.bus.emit('toast', { big: 'BAYSHORE 5K — GO!', small: 'Hold W to run, A/D for lanes, water tables restore stamina' });
    this.hud.style.opacity = '1';
    this.setHint('');
  }

  private endRace(win: boolean, reason: string) {
    const g = this.game;
    this.racing = false;
    this.hud.style.opacity = '0';
    g.player.frozen = false; g.player.velocity.set(0, 0, 0);
    if (win) {
      g.bus.emit('cash', { amount: PRIZE, reason: 'Bayshore Marathon finish' });
      const pr = (g as any).missions?.progress;
      if (pr) { try { pr.addRespect(1); } catch { /* respect is a nicety, not the prize */ } }
      g.bus.emit('toast', { big: 'FINISH!', small: `200 dollars and +1 respect in ${Math.floor(this.elapsed / 60)}:${String(Math.floor(this.elapsed % 60)).padStart(2, '0')}` });
    } else {
      g.bus.emit('toast', { big: 'RACE OVER', small: reason });
    }
  }

  private updateRace(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    if (g.player.vehicle || p.health <= 0 || !this.isOpen()) { this.endRace(false, 'The race is over'); return; }
    this.elapsed += dt;
    if (this.elapsed >= LIMIT) { this.endRace(false, `Time — you covered ${Math.round(this.dist)} m`); return; }
    if (inp.pressed('KeyE')) { this.endRace(false, 'You dropped out'); return; }
    if (inp.pressed('KeyA') && this.lane > 0) this.lane--;
    if (inp.pressed('KeyD') && this.lane < LANES.length - 1) this.lane++;
    const targetZ = Z + LANES[this.lane];
    this.zPos += (targetZ - this.zPos) * Math.min(1, 8 * dt);
    const want = inp.down('KeyW') ? (this.cramp > 0 ? 2.4 : 5.4) : 0;
    this.speed += (want - this.speed) * Math.min(1, (inp.down('KeyW') ? 4 : 7) * dt);
    if (inp.down('KeyW') && this.cramp <= 0) this.stamina -= 2.2 * dt;
    else if (this.cramp <= 0) this.stamina += 4.5 * dt;
    if (this.cramp > 0) { this.cramp -= dt; this.stamina = Math.min(100, this.stamina + 3 * dt); }
    if (this.cramp <= 0 && this.stamina <= 15) {
      this.cramp = 10;
      g.bus.emit('toast', { big: 'CRAMP!', small: 'Speed halved for 10 seconds — ease off' });
    }
    this.stamina = Math.max(0, Math.min(100, this.stamina));
    this.dist += this.speed * dt;
    for (let t = 0; t < TABLES.length; t++) {
      if (!this.tableUsed[t] && Math.abs(X0 + this.dist - TABLES[t]) < 4) {
        this.tableUsed[t] = 1; this.stamina = Math.min(100, this.stamina + 25);
        g.bus.emit('toast', { big: 'WATER!', small: '+25 stamina' });
      }
    }
    const x = X0 + this.dist;
    p.teleport(new THREE.Vector3(x, this.groundY(x, this.zPos), this.zPos));
    p.facing = Math.PI / 2;
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const left = Math.max(0, LIMIT - this.elapsed);
      const line = `${Math.round(this.dist)} m · ${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, '0')}${this.cramp > 0 ? ' · CRAMP' : ''}`;
      if (line !== this.lastSpeedTxt) { this.lastSpeedTxt = line; (this.hud.querySelector('#hb-mar-line') as HTMLElement).textContent = line; }
      const bar = this.hud.querySelector('#hb-mar-stam') as HTMLElement;
      const sw = `${Math.round(this.stamina)}%`;
      if (sw !== this.lastStamTxt) { this.lastStamTxt = sw; bar.style.width = sw; bar.style.background = this.stamina > 40 ? '#35e08a' : this.stamina > 15 ? '#ffd23e' : '#ff4040'; }
    }
    if (this.dist >= COURSE) this.endRace(true, '');
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const open = this.isOpen();
    const near = Math.hypot(p.x - X0, p.z - Z) < MAX_DIST || Math.hypot(p.x - X1, p.z - Z) < MAX_DIST ||
      (this.racing && Math.hypot(p.x - (X0 + this.dist), p.z - Z) < MAX_DIST);
    this.visible = open && near;
    this.group.visible = this.visible;
    if (open && !this.announced && near) {
      this.announced = true;
      g.bus.emit('toast', { big: 'BAYSHORE MARATHON', small: `5K beachfront run — join at the start arch (${X0}, ${Z})` });
    }
    if (!open) this.announced = false;
    if (this.racing) this.updateRace(dt);
    else if (open && near && !g.player.vehicle && !g.dead) {
      const dStart = Math.hypot(p.x - X0, p.z - Z);
      if (dStart < 6 && g.input.pressed('KeyE')) this.startRace();
      else this.setHint(dStart < 6 ? 'E — JOIN THE BAYSHORE 5K' : '');
    } else this.setHint('');
    if (!this.visible || !open) return;
    const t = g.time;
    for (let i = 0; i < RUNNERS; i++) {
      const sp = 2.6 + this.rGroup[i] * 0.35;
      this.rX[i] += sp * dt;
      if (this.rX[i] > X1 + 14) this.rX[i] = X0 - 30 - hash(i, 7) * 12;
      const ph = t * (6 + sp) + this.rPhase[i];
      this.pos.set(this.rX[i], this.groundY(this.rX[i], Z + this.rLane[i]) + Math.abs(Math.sin(ph)) * 0.12, Z + this.rLane[i]);
      this.euler.set(0, Math.PI / 2, Math.sin(ph) * 0.06);
      this.quat.setFromEuler(this.euler);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.runners.setMatrixAt(i, this.mat);
    }
    this.runners.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < CHEERS; i++) {
      const hop = Math.max(0, Math.sin(t * 3.4 + this.cPhase[i])) ** 3 * 0.22;
      this.pos.set(this.cX[i], this.groundY(this.cX[i], this.cZ[i]) + hop, this.cZ[i]);
      this.euler.set(0, this.cSide[i] < 0 ? Math.PI / 2 : -Math.PI / 2, Math.sin(t * 3.4 + this.cPhase[i]) * 0.08);
      this.quat.setFromEuler(this.euler);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.cheerers.setMatrixAt(i, this.mat);
    }
    this.cheerers.instanceMatrix.needsUpdate = true;
  }
}
