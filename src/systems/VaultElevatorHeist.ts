/**
 * S2382 - Vault Elevator Heist. Forest clearing at (2260, 200), 20:00-02:00.
 * Load gold crates onto a counterweighted vault lift (each +PAY.gig, +weight),
 * then hold E to ride down 3 floors. The cab leans with load and sway (G2);
 * past 20 degrees a crate spills (+30 heat). Guards watch with sight cones
 * (G4): spotted twice ends the run. 4+ crates unseen pays PAY.heist; 5+ is
 * overloaded - pays more but jams the shaft for a day (G8, persisted).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';
import { keyHintCap } from '../ui/KeyHint';

const CX = 2260, CZ = 200;
const FAR = 300, NEAR = 120;
const RUN_TIME = 300, FLOORS = 3, FLOOR_H = 6, MAX_DEPTH = FLOORS * FLOOR_H;
const VIEW = 13, HALF = 0.55, SPILL_RAD = 0.35; // 20 degrees

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0, rz = 0) {
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  p.push(tint(flat(g), hex));
}

interface Guard { model: CharacterModel; x: number; z: number; yaw: number; alert: number; seeT: number; sees: boolean; cone: THREE.Mesh; mat: THREE.MeshBasicMaterial; geo: THREE.BufferGeometry; cx: number; cz: number; r: number; speed: number; phase: number }

const _eye = new THREE.Vector3(), _you = new THREE.Vector3();

export class VaultElevatorHeist implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private cab = new THREE.Group();
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private crates: InstHandle[] = [];
  private guards: Guard[] = [];
  private ring: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private disposed = false;
  private visible = false;
  private gy = 72;
  private phase: 'idle' | 'load' | 'ride' = 'idle';
  private timeLeft = RUN_TIME;
  private loaded = 0;
  private depth = 0;
  private lean = 0; private leanV = 0; private spillCd = 0; private loadCd = 0;
  private spotted = 0; private lastFloor = 0;
  private jammedUntil = 0; private wins = 0;
  private coneGeo: THREE.BufferGeometry | null = null;

  constructor(private game: Game) {
    (game as any).vaultElevatorHeist = this;
    this.group.name = 'vault-elevator-heist';
    this.game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback 72 */ }
    this.loadSave();
    this.buildShaft();
    this.buildCab();
    this.buildProps();
    this.buildGuards();
    for (let i = 0; i < 6; i++) this.crates.push(inst.add('box', { x: 0, y: -10, z: 0, color: 0xf2c531, owner: this.group }));
    this.syncCrates(true);
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.1, z: CZ, scale: 5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.phase !== 'idle') this.endRun(false); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'vault', name: 'VAULT', glyph: 'V', bg: '#8a6a1a',
        rows: () => [
          { t: 'Vault Lift', s: this.jammed() ? 'Shaft jammed - repairs in progress' : this.phase !== 'idle' ? `${this.loaded}/6 crates - ${Math.ceil(this.timeLeft)} s left` : (this.open() ? `Open - entry ${PAY.petty} dollars` : 'Open 20:00-02:00'), c: '#ffd23f' },
          { t: 'Start the heist', s: `Load crates, ride down, stay unseen`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.phase !== 'idle'; }
  debug() {
    return { active: this.phase !== 'idle', visible: this.visible, phase: this.phase, loaded: this.loaded, depth: Math.round(this.depth), leanDeg: Math.round(this.lean * 57.3), spotted: this.spotted, timeLeft: Math.max(0, Math.round(this.timeLeft)), jammed: this.jammed(), open: this.open(), wins: this.wins, x: CX, z: CZ };
  }
  start() { if (this.phase === 'idle') this.begin(); }
  stop() { this.endRun(false); }
  cancel() { this.endRun(false); }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 2; }
  private jammed(): boolean { return Date.now() < this.jammedUntil; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private play(path: string, vol = 0.5) {
    (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, this.gy + 4, CZ) });
  }
  private loadSave() {
    try { const s = JSON.parse(localStorage.getItem('havocbay-vault-lift') ?? '{}'); this.jammedUntil = Number(s.jammedUntil) || 0; this.wins = Number(s.wins) || 0; } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-vault-lift', JSON.stringify({ jammedUntil: this.jammedUntil, wins: this.wins })); } catch { /* private mode */ }
  }

  private buildShaft() {
    const p: THREE.BufferGeometry[] = [];
    const steel = 0x4a5158, dark = 0x22262b, gold = 0xd8a928, rail = 0x9aa4ad;
    for (const sx of [-3.4, 3.4]) for (const sz of [-3.4, 3.4]) part(p, new THREE.BoxGeometry(0.5, 13, 0.5), steel, CX + sx, this.gy + 6.5, CZ + sz);
    part(p, new THREE.BoxGeometry(8.2, 0.6, 8.2), dark, CX, this.gy + 13.2, CZ);
    part(p, new THREE.BoxGeometry(8.2, 0.5, 8.2), steel, CX, this.gy + 0.25, CZ);
    for (const sx of [-2.6, 2.6]) part(p, new THREE.BoxGeometry(0.18, 12.6, 0.18), rail, CX + sx, this.gy + 6.5, CZ - 3.4);
    part(p, new THREE.BoxGeometry(1.6, 13, 0.6), dark, CX + 5.6, this.gy + 6.5, CZ); // counterweight tower
    part(p, new THREE.BoxGeometry(1.2, 2.4, 0.5), gold, CX + 5.6, this.gy + 10.5, CZ);
    part(p, new THREE.BoxGeometry(0.12, 12.6, 0.12), rail, CX + 4.6, this.gy + 6.5, CZ - 3.4);
    part(p, new THREE.BoxGeometry(0.12, 12.6, 0.12), rail, CX + 6.6, this.gy + 6.5, CZ - 3.4);
    for (let f = 1; f <= 3; f++) part(p, new THREE.BoxGeometry(7.2, 0.3, 0.3), 0xff4444, CX, this.gy + 13 - f * FLOOR_H, CZ - 3.4); // floor markers
    const geo = mergeGeometries(p, false)!; p.forEach((g) => g.dispose()); this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.5 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildCab() {
    const p: THREE.BufferGeometry[] = [];
    part(p, new THREE.BoxGeometry(4.6, 0.35, 4.2), 0x3a4149, 0, 0.2, 0);
    part(p, new THREE.BoxGeometry(4.6, 1.6, 0.2), 0x2e4a66, 0, 1.1, -2.0);
    part(p, new THREE.BoxGeometry(0.2, 1.6, 4.2), 0x2e4a66, -2.2, 1.1, 0);
    part(p, new THREE.BoxGeometry(0.2, 1.6, 4.2), 0x2e4a66, 2.2, 1.1, 0);
    part(p, new THREE.BoxGeometry(4.6, 0.3, 0.3), 0xd8a928, 0, 1.95, -2.0);
    part(p, new THREE.BoxGeometry(0.3, 0.3, 4.2), 0xd8a928, -2.2, 1.95, 0);
    part(p, new THREE.BoxGeometry(0.3, 0.3, 4.2), 0xd8a928, 2.2, 1.95, 0);
    part(p, new THREE.BoxGeometry(0.4, 0.5, 0.4), 0xffd23f, 0, 2.35, -2.0);
    const geo = mergeGeometries(p, false)!; p.forEach((g) => g.dispose()); this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.45 }));
    mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.cab.add(mesh);
    this.cab.position.set(CX, this.gy + 0.4, CZ);
    this.cab.userData.hero = true;
    this.group.add(this.cab);
  }

  private buildProps() {
    props.add(this.group, 'gantry', { x: CX, y: this.gy, z: CZ - 9, text: 'VAULT LIFT', color: 0xffc53a });
    props.add(this.group, 'neon', { x: CX + 6.2, y: this.gy + 3.4, z: CZ + 4.5, rotY: -0.6, text: 'GOLD', color: 0xffc53a });
    props.add(this.group, 'floodlight', { x: CX - 8, y: this.gy, z: CZ + 6, rotY: 0.7, color: 0xffe9a8 });
    props.add(this.group, 'crates', { x: CX - 7.5, y: this.gy, z: CZ - 5, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: CX + 8.5, y: this.gy, z: CZ - 4.5, rotY: -0.4 });
    props.add(this.group, 'cones', { x: CX - 6, y: this.gy, z: CZ + 8.5, rotY: 0.2 });
  }

  private buildGuards() {
    this.coneGeo = new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
    this.myGeos.push(this.coneGeo);
    const defs: { cx: number; cz: number; r: number; speed: number; phase: number; female: boolean }[] = [
      { cx: CX, cz: CZ, r: 15, speed: 0.32, phase: 0, female: false },
      { cx: CX, cz: CZ, r: 19, speed: -0.24, phase: 2.2, female: true },
    ];
    for (const d of defs) {
      const m = new CharacterModel(MODELS[d.female ? 'woman' : 'man']);
      m.applyLook(randomLook('police', d.female, () => 0.3 + d.phase * 0.05));
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      const mat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false });
      this.myMats.push(mat);
      const cone = new THREE.Mesh(this.coneGeo, mat); cone.position.y = this.gy + 0.08; cone.renderOrder = 1;
      this.group.add(cone);
      this.guards.push({ model: m, x: d.cx, z: d.cz, yaw: 0, alert: 0, seeT: 0, sees: false, cone, mat, geo: this.coneGeo, ...d });
    }
  }

  private cratePos(i: number, loadedSide: boolean): { x: number; y: number; z: number } {
    if (loadedSide) {
      const col = i % 3, row = Math.floor(i / 3);
      return { x: CX - 1.4 + col * 1.4, y: this.gy + 0.4 - this.depth + 0.55 + row * 1.15, z: CZ - 1.1 + (row % 2) * 1.2 };
    }
    return { x: CX - 8.5 + (i % 3) * 1.3, y: this.gy + 0.55, z: CZ - 7.5 + Math.floor(i / 3) * 1.3 };
  }
  private syncCrates(force = false) {
    for (let i = 0; i < 6; i++) {
      const onCab = i < this.loaded;
      const p = this.cratePos(i, onCab);
      this.crates[i].setTRS(p.x, p.y, p.z, 1.1, 1.1, 1.1, onCab ? 0.15 : i * 0.3);
      this.crates[i].setVisible(true);
      if (force) this.crates[i].setColor(0xf2c531);
    }
  }

  private begin() {
    if (this.jammed()) { this.game.hud.toast('SHAFT JAMMED', 'Repairs finish tomorrow'); return; }
    if (!this.open()) { this.game.hud.toast('VAULT LIFT CLOSED', 'Open 20:00-02:00'); return; }
    if (!charge(this.game, PAY.petty, 'vault lift entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.phase = 'load'; this.timeLeft = RUN_TIME; this.loaded = 0; this.depth = 0; this.lean = 0; this.leanV = 0;
    this.spotted = 0; this.lastFloor = 0; this.spillCd = 0; this.loadCd = 0;
    this.syncCrates(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'vault-elevator-heist', text: 'Load the lift, ride down unseen' });
    this.game.hud.toast('VAULT LIFT', `${keyHintCap('A', false)} / D loads crates - then hold E to ride`);
    this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private loadOne() {
    if (this.phase !== 'load' || this.loaded >= 6) return;
    this.loaded++;
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'gold crate loaded' });
    this.game.hud.toast('CRATE LOADED', `+${PAY.gig} dollars - ${this.loaded}/6, the lift sags`);
    this.syncCrates();
    this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.4);
  }

  private startRide() {
    if (this.phase !== 'load') return;
    if (this.loaded === 0) { this.game.hud.toast('EMPTY CAB', 'Load a crate first'); return; }
    this.phase = 'ride';
    this.game.hud.toast('RIDING DOWN', `${keyHintCap('E', true)} to descend - keep the lean under 20 degrees`);
  }

  private spill() {
    if (this.loaded > 0) this.loaded--;
    this.lean = Math.sign(this.lean) * 0.12; this.leanV = 0;
    this.game.wanted.addHeat(30);
    this.game.bus.emit('crime', { kind: 'vault-spill', heat: 30, position: new THREE.Vector3(CX, this.gy + 1, CZ) });
    this.game.hud.toast('CRATE SPILLED', '+30 heat - the lift groans');
    this.syncCrates();
    this.play('/assets/audio/kenney-impact-sounds/impactMetal_001.ogg', 0.5);
  }

  private endRun(ok: boolean) {
    if (this.phase === 'idle') return;
    const wasRide = this.phase === 'ride';
    if (ok && wasRide) {
      this.wins++;
      if (this.loaded >= 4) {
        this.game.bus.emit('cash', { amount: PAY.heist, reason: 'vault lift bottom' });
        this.game.hud.toast('BOTTOM FLOOR', `+${PAY.heist} dollars - clean descent`);
        if (this.loaded >= 5) {
          this.jammedUntil = Date.now() + 86400000;
          this.game.bus.emit('cash', { amount: PAY.big, reason: 'overloaded haul' });
          this.game.hud.toast('OVERLOADED HAUL', `+${PAY.big} dollars - but the shaft is jammed for a day`);
        }
      } else {
        this.game.hud.toast('TOO FEW CRATES', `${this.loaded}/4 needed for the heist payout`);
      }
      this.game.bus.emit('mission', { kind: 'pass', id: 'vault-elevator-heist' });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'vault-elevator-heist' });
      if (this.spotted >= 2) this.game.hud.toast('SPOTTED TWICE', 'The guards shut the lift down');
    }
    this.phase = 'idle'; this.depth = 0; this.loaded = 0; this.lean = 0; this.leanV = 0;
    this.cab.position.set(CX, this.gy + 0.4, CZ); this.cab.rotation.set(0, 0, 0);
    this.syncCrates(true);
    this.save();
  }

  private stepGuards(d: number) {
    const inRun = this.phase !== 'idle';
    const px = this.phase === 'ride' ? CX : this.game.player.position.x;
    const py = this.phase === 'ride' ? this.gy + 1.5 - this.depth : this.game.player.position.y;
    const pz = this.phase === 'ride' ? CZ : this.game.player.position.z;
    for (const g of this.guards) {
      const a = this.game.time * g.speed + g.phase;
      g.x = g.cx + Math.cos(a) * g.r; g.z = g.cz + Math.sin(a) * g.r;
      g.yaw = a + Math.PI / 2 * Math.sign(g.speed);
      g.model.object.position.set(g.x, this.gy, g.z);
      g.model.object.rotation.y = g.yaw;
      g.model.update(d); g.model.locomote(1.2);
      g.cone.position.set(g.x, this.gy + 0.08, g.z); g.cone.rotation.y = g.yaw;
      if (!inRun) { g.alert = Math.max(0, g.alert - d); g.mat.color.setHex(g.alert > 0.05 ? 0xffc833 : 0x66ff99); continue; }
      g.seeT -= d;
      if (g.seeT <= 0) {
        g.seeT = 0.2;
        const dx = px - g.x, dz = pz - g.z, dist = Math.hypot(dx, dz);
        const off = Math.atan2(dx, dz) - g.yaw;
        const inCone = dist < VIEW && Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF;
        g.sees = inCone && los(this.game, _eye.set(g.x, this.gy + 1.6, g.z), _you.set(px, py + 0.6, pz));
      }
      const dx = px - g.x, dz = pz - g.z, dist = Math.hypot(dx, dz) || 1;
      const rate = g.sees ? (this.game.player.crouch ? 0.6 : 1.4) * (1.3 - dist / VIEW) : -0.35;
      g.alert = Math.max(0, Math.min(1, g.alert + rate * d));
      g.mat.color.setHex(g.alert > 0.6 ? 0xff4433 : g.alert > 0.05 ? 0xffc833 : 0x66ff99);
      if (g.alert >= 1) {
        g.alert = 0; this.spotted++;
        this.game.hud.toast('SPOTTED', `${this.spotted}/2 - stay out of the cones`);
        this.play('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
        if (this.spotted >= 2) { this.endRun(false); return; }
      }
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < FAR * FAR;
    this.visible = near && this.group.visible;
    if (!near) { this.setHud(''); this.group.visible = false; return; }
    this.group.visible = true;
    if (this.phase !== 'idle') this.game.frameBlips.push(this.blip);

    if (this.phase === 'load' || this.phase === 'ride') {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.game.hud.toast('TIME UP', 'The crew pulls the plug'); this.endRun(false); }
    }

    if (this.phase === 'load') {
      this.loadCd -= d;
      if ((this.game.input.pressed('KeyA') || this.game.input.pressed('KeyD')) && this.loadCd <= 0) { this.loadCd = 0.45; this.loadOne(); }
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
        (this.game as any).interact?.offer({ id: 'vault-load', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 4, label: `Load a gold crate - +${PAY.gig} dollars (${this.loaded}/6)`, act: () => this.loadOne() });
        (this.game as any).interact?.offer({ id: 'vault-ride', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 5, hold: 1.2, label: `Ride the lift down - ${this.loaded} crates`, act: () => this.startRide() });
        (this.game as any).interact?.offer({ id: 'vault-abandon', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 2, label: 'Abandon the run', act: () => this.endRun(false) });
      }
      this.setHud(`VAULT LIFT - ${this.loaded}/6 crates - ${Math.ceil(Math.max(0, this.timeLeft))} s - load then hold E to ride`);
    } else if (this.phase === 'ride') {
      const p = this.game.player.position;
      if (!this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 120 || this.phase === 'ride') {
        (this.game as any).interact?.offer({ id: 'vault-descend', x: CX, y: this.gy + 1, z: CZ, r: 8, priority: 6, label: `Hold to descend - floor ${Math.min(3, 1 + Math.floor(this.depth / FLOOR_H))}/3 - lean ${Math.round(Math.abs(this.lean) * 57.3)} deg`, act: () => undefined });
      }
      const holding = this.game.input.down('KeyE');
      if (holding && this.depth < MAX_DEPTH) {
        const speed = 2.4 - this.loaded * 0.12;
        this.depth = Math.min(MAX_DEPTH, this.depth + speed * d);
        const floor = Math.floor(this.depth / FLOOR_H);
        if (floor > this.lastFloor) { this.lastFloor = floor; this.game.hud.toast(floor >= 3 ? 'BOTTOM FLOOR' : `FLOOR ${floor + 1}`, floor >= 3 ? 'Climb out with the gold' : 'Keep the lean down'); }
      }
      const loadK = 0.35 + this.loaded * 0.13;
      const sway = Math.sin(this.game.time * 1.7) * loadK + Math.sin(this.game.time * 0.9 + 1) * 0.25;
      const axis = this.game.input.axis('KeyA', 'KeyD');
      this.leanV += (-this.lean * 7 - this.leanV * 1.1 + sway * 0.9 + axis * 2.4) * d;
      this.lean += this.leanV * d;
      this.spillCd -= d;
      if (Math.abs(this.lean) > SPILL_RAD && this.spillCd <= 0) { this.spillCd = 2.5; this.spill(); }
      if (this.depth >= MAX_DEPTH) this.endRun(true);
      if (this.phase === 'ride') this.setHud(`DESCENDING - floor ${Math.min(3, 1 + Math.floor(this.depth / FLOOR_H))}/3 - lean ${Math.round(Math.abs(this.lean) * 57.3)} deg - ${this.loaded} crates`);
    } else {
      this.setHud('');
      const p = this.game.player.position;
      if (this.open() && !this.jammed() && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
        (this.game as any).interact?.offer({ id: 'vault-enter', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 4, label: `Vault lift heist - entry ${PAY.petty} dollars`, act: () => this.begin() });
      } else if (this.jammed() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
        (this.game as any).interact?.offer({ id: 'vault-jammed', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 1, label: 'Shaft jammed - repairs until tomorrow', act: () => undefined });
      }
    }

    if (this.visible && this.phase === 'ride') this.syncCrates();
    else if (this.visible && this.loaded > 0 && this.phase === 'load') { /* crates set on load */ }
    this.cab.position.set(CX, this.gy + 0.4 - this.depth, CZ);
    this.cab.rotation.z = -this.lean * 0.85;
    this.cab.rotation.x = Math.sin(this.game.time * 1.3) * 0.02 * (0.4 + this.loaded * 0.12);
    if (this.visible && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR) this.stepGuards(d);
  }

  dispose() {
    this.disposed = true;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const c of this.crates) c.remove();
    this.ring?.remove();
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.hud?.remove();
    delete (this.game as any).vaultElevatorHeist;
  }
}
