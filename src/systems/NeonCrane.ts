// Neon Crane - a street-side claw crane in the alley courtyard at (228, -32).
// The fun is timing, not grinding: steer the carriage along the rail with A/D
// (phone stick works too), then drop the claw when a prize sits under it.
// Each drop costs 10 dollars. Hits raise a streak and speed the claw up, so
// staying in longer is greedier and riskier. Five drops per round; gold pays
// 250 but adds heat. Prizes respawn, the crowd cheers, and the best streak
// is remembered.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 228, CZ = -32, PIT_Z = -33, NEAR = 280;
const DROP_COST = 10, DROPS_PER_ROUND = 5, RAIL_Y = 6.8;
const PRIZE_VALUES = [25, 40, 60, 40, 25, 60, 40, 25];
const PRIZE_COLORS = [0xff4d6d, 0x35e0ff, 0xffd23f, 0x7dff5a, 0xff8c42, 0xb46bff, 0x35e0ff, 0xff4d6d];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _up = new THREE.Vector3(0, 1, 0);
const _dir = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _q = new THREE.Quaternion();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const geo = g.toNonIndexed();
  const n = geo.attributes.position.count;
  const r = ((hex >> 16) & 255) / 255, gg = ((hex >> 8) & 255) / 255, b = (hex & 255) / 255;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = r; arr[i * 3 + 1] = gg; arr[i * 3 + 2] = b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

interface Prize { x: number; value: number; gold: boolean; taken: number; }

export class NeonCrane implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private disposed = false;
  private prizes!: InstBatch;
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ + 6, color: '#ffd23f', size: 9 };
  private carriage = new THREE.Group();
  private claw = new THREE.Group();
  private cable = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 1, 6), mats.std({ color: 0x22262e, roughness: 0.5, metalness: 0.7 }));
  private held = new THREE.Mesh(new THREE.SphereGeometry(0.42, 14, 10), mats.uniqueBasic({ color: 0xffd23f }));
  private heldMat = this.held.material as THREE.MeshBasicMaterial;
  private folk: Crowd;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private phase: 'idle' | 'ready' | 'down' | 'up' | 'back' = 'idle';
  private clawX = 0;
  private clawY = 4.6;
  private targetX = 0;
  private sway = 0;
  private dropsLeft = 0;
  private score = 0;
  private hits = 0;
  private streak = 0;
  private best = 0;
  private grabbed: Prize | null = null;
  private cheerT = 0;
  private prizesList: Prize[] = [];
  private dropCount = 0;

  constructor(private game: Game) {
    (game as any).neonCrane = this;
    this.group.name = 'neon-crane';
    this.game.gfx.scene.add(this.group);
    try { this.best = Math.max(0, Math.floor(Number(localStorage.getItem('havocbay-neon-crane-best')) || 0)); } catch { /* first run */ }
    this.build();
    this.prizesList = PRIZE_VALUES.map((v, i) => ({ x: CX - 3.5 + i, value: i === 3 ? 100 : v, gold: false, taken: 0 }));
    this.prizesList[3].value = 100;
    this.prizes = inst.batch('sphere', 8, { owner: this.group, base: new THREE.Matrix4().makeScale(0.45, 0.45, 0.45) });
    this.placePrizes();
    this.folk = crowd('casual', 6, { owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'neon-crane', name: 'NEON CRANE', glyph: 'C', bg: '#c0392b',
      rows: () => [{ t: 'Neon Crane', s: this.phase === 'idle' ? `Best streak ${this.best} - ${DROP_COST} dollars a drop` : `${this.dropsLeft} drops left - ${this.score} dollars`, c: '#ffd23f' },
        { t: 'Play a round', s: `${DROPS_PER_ROUND} drops`, act: () => { if (this.phase === 'idle') this.startRound(); } }],
    });
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.phase !== 'idle') this.endRound(false); });
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); parts.push(tint(g, hex));
    };
    // pit floor and walls, backboard, tower, rail, chute
    box(10, 0.3, 3.4, CX, 0.15, PIT_Z, 0x2e3a46);
    box(10.6, 0.7, 0.4, CX, 0.35, PIT_Z - 1.9, 0x8a4a2a);
    box(10.6, 0.7, 0.4, CX, 0.35, PIT_Z + 1.9, 0x8a4a2a);
    box(0.4, 0.7, 3.8, CX - 5.1, 0.35, PIT_Z, 0x8a4a2a);
    box(0.4, 0.7, 3.8, CX + 5.1, 0.35, PIT_Z, 0x8a4a2a);
    box(0.5, 0.12, 3.2, CX, 0.32, PIT_Z, 0xffd23f);
    box(9.6, 3.2, 0.4, CX, 2.2, PIT_Z - 2.4, 0x232833);
    box(9.0, 0.3, 0.2, CX, 3.95, PIT_Z - 2.2, 0xff4d6d);
    box(0.35, 6.8, 0.35, CX - 3.4, 3.4, PIT_Z - 2.4, 0xd8dde2);
    box(0.35, 6.8, 0.35, CX + 3.4, 3.4, PIT_Z - 2.4, 0xd8dde2);
    box(0.3, 6.8, 0.3, CX, 3.4, PIT_Z - 2.4, 0xb8302e);
    box(0.3, 0.3, 2.6, CX - 3.4, 6.9, PIT_Z - 1.3, 0x8a8f96);
    box(0.3, 0.3, 2.6, CX + 3.4, 6.9, PIT_Z - 1.3, 0x8a8f96);
    box(9.6, 0.28, 0.28, CX, RAIL_Y + 0.1, PIT_Z, 0x565e68);
    box(9.6, 0.12, 0.12, CX, RAIL_Y + 0.28, PIT_Z, 0x35e0ff);
    box(2.2, 1.1, 1.4, CX, 0.55, CZ + 6, 0x2a6fd8);
    box(2.4, 0.14, 1.6, CX, 1.16, CZ + 6, 0xffd23f);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // moving carriage + claw (built separately so they can move)
    const cg: THREE.BufferGeometry[] = [];
    const cbox = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); cg.push(tint(g, hex));
    };
    cbox(1.1, 0.5, 0.9, 0, 0, 0, 0xffd23f);
    cbox(0.9, 0.3, 0.7, 0, -0.35, 0, 0x232833);
    const cgeo = mergeGeometries(cg, false); cg.forEach((g) => g.dispose());
    if (cgeo) { const m = new THREE.Mesh(cgeo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.5 })); this.carriage.add(m); }
    this.carriage.position.set(CX, RAIL_Y, PIT_Z);
    this.group.add(this.carriage);
    const fg: THREE.BufferGeometry[] = [];
    const fbox = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); fg.push(tint(g, hex));
    };
    fbox(0.55, 0.3, 0.55, 0, 0, 0, 0xd8dde2);
    fbox(0.16, 0.8, 0.16, -0.42, -0.45, 0, 0xff4d6d);
    fbox(0.16, 0.8, 0.16, 0.42, -0.45, 0, 0xff4d6d);
    fbox(0.16, 0.8, 0.16, 0, -0.45, 0.42, 0x35e0ff);
    fbox(0.16, 0.8, 0.16, 0, -0.45, -0.42, 0x35e0ff);
    const fgeo = mergeGeometries(fg, false); fg.forEach((g) => g.dispose());
    if (fgeo) { const m = new THREE.Mesh(fgeo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.5 })); this.claw.add(m); }
    this.claw.position.set(CX, this.clawY, PIT_Z);
    this.group.add(this.claw);
    this.cable.castShadow = false;
    this.group.add(this.cable);
    this.held.visible = false;
    this.group.add(this.held);
    props.add(this.group, 'neon', { x: CX, y: 4.6, z: PIT_Z - 2.55, text: 'NEON\nCRANE', color: 0xff4d6d });
    props.add(this.group, 'stall', { x: CX + 6.2, z: CZ + 5, rotY: -Math.PI / 2, text: 'PRIZES', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX - 6.2, z: CZ + 5 });
    props.add(this.group, 'crates', { x: CX - 6.4, z: CZ + 1, rotY: 0.3, color: 0xc98a3a });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ + 6, scale: 2, color: 0xffd23f, owner: this.group });
  }

  private placePrizes() {
    for (let i = 0; i < this.prizesList.length; i++) {
      const p = this.prizesList[i];
      if (p.taken > 0) { _m.makeScale(0.001, 0.001, 0.001); this.prizes.setMatrixAt(i, _m); continue; }
      _m.makeTranslation(p.x, 0.55, PIT_Z);
      this.prizes.setMatrixAt(i, _m);
      this.prizes.setColorAt(i, _c.setHex(PRIZE_COLORS[i]));
    }
  }

  private startRound() {
    if (this.phase !== 'idle') return;
    this.phase = 'ready'; this.dropsLeft = DROPS_PER_ROUND; this.score = 0; this.hits = 0; this.streak = 0; this.dropCount = 0;
    this.targetX = this.clawX; this.game.bus.emit('mission', { kind: 'start', id: 'neon-crane', text: 'Neon Crane - 5 drops' });
    this.game.hud.toast('NEON CRANE', `Steer with A/D, drop when lined up - ${DROP_COST} dollars`);
  }

  private dropClaw() {
    if (this.phase !== 'ready') return;
    if (!charge(this.game, DROP_COST, 'neon crane')) { this.game.hud.toast('NOT ENOUGH CASH', `${DROP_COST} dollars needed`); return; }
    this.phase = 'down';
  }

  private resolveDrop() {
    let bestI = -1, bestD = 1e9;
    for (let i = 0; i < this.prizesList.length; i++) {
      const p = this.prizesList[i]; if (p.taken > 0) continue;
      const d = Math.abs(p.x - (CX + this.clawX));
      if (d < bestD) { bestD = d; bestI = i; }
    }
    if (bestI >= 0 && bestD < 0.75) {
      const p = this.prizesList[bestI];
      this.grabbed = p; p.taken = 8; this.held.visible = true;
      this.heldMat.color.setHex(PRIZE_COLORS[bestI]);
      this.hits++; this.streak++;
      this.score += p.value;
      if (p.value >= 100) { this.game.wanted.addHeat(40); this.game.hud.toast('GOLD PRIZE', `${p.value} dollars - heat rising`); }
      else this.game.hud.toast('GRABBED', `+${p.value} dollars`);
      this.cheerT = 2.2;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: _a.set(CX, 1.5, PIT_Z) });
      if (this.streak > this.best) { this.best = this.streak; try { localStorage.setItem('havocbay-neon-crane-best', String(this.best)); } catch { /* private mode */ } }
    } else {
      this.streak = 0;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: _a.set(CX, 1.5, PIT_Z) });
    }
    this.placePrizes();
    this.phase = 'up';
  }

  private endRound(paid: boolean) {
    this.phase = 'idle'; this.grabbed = null; this.held.visible = false;
    if (paid && this.score > 0) {
      this.game.bus.emit('cash', { amount: this.score, reason: 'neon crane' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'neon-crane' });
      this.game.hud.toast('ROUND BANKED', `+${this.score} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'neon-crane' });
      this.game.hud.toast('ROUND OVER', 'No payout');
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const playerNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    // crowd ring on the south pavement
    for (let i = 0; i < 6; i++) {
      const ang = Math.PI + (i - 2.5) * 0.22;
      this.folk.setAt(i, CX + Math.sin(ang) * 7.5, 0, CZ + 4.5 - Math.cos(ang) * 1.5, Math.PI);
    }
    this.cheerT -= d;
    this.folk.act(-1, this.cheerT > 0 ? 'cheer' : 'stand');

    if (this.phase !== 'idle') {
      if (this.game.dead || (p.x - CX) ** 2 + (p.z - CZ) ** 2 > 625) this.endRound(false);
      else if (onFoot && playerNear) (this.game as any).interact?.offer({
        id: 'neon-crane-drop', x: CX, y: 1, z: CZ, r: 6, priority: 3,
        label: `Drop the claw - ${DROP_COST} dollars`, act: () => this.dropClaw(),
      });
    } else if (onFoot && playerNear) {
      (this.game as any).interact?.offer({
        id: 'neon-crane-start', x: CX, y: 1, z: CZ + 6, r: 4.5, priority: 3,
        label: `Play the Neon Crane - ${DROP_COST} dollars a drop`, act: () => this.startRound(),
      });
    }

    if (this.phase === 'idle') {
      this.targetX = Math.sin(this.game.time * 0.45) * 2.6;
      this.clawX += (this.targetX - this.clawX) * Math.min(1, d * 2);
      this.clawY += (4.6 - this.clawY) * Math.min(1, d * 3);
    } else if (this.phase === 'ready') {
      if (onFoot) this.targetX = THREE.MathUtils.clamp(this.targetX + this.game.input.axis('KeyA', 'KeyD') * 5.2 * d, -3.5, 3.5);
      this.sway = THREE.MathUtils.clamp(this.sway + (this.targetX - this.clawX) * 0.35 * d - this.sway * 2.2 * d, -0.35, 0.35);
      this.clawX += (this.targetX - this.clawX + this.sway) * Math.min(1, d * 6);
      this.setHud(`CRANE ${this.dropsLeft} drops left - ${this.score} dollars${this.streak > 1 ? ` - streak ${this.streak}` : ''}`);
    } else if (this.phase === 'down') {
      this.clawY -= (3.4 + this.streak * 0.55) * d;
      if (this.clawY <= 1.05) { this.clawY = 1.05; this.resolveDrop(); }
    } else if (this.phase === 'up') {
      this.clawY += 4.2 * d;
      if (this.clawY >= 4.6) {
        this.clawY = 4.6;
        if (this.grabbed) { this.grabbed = null; this.held.visible = false; }
        this.phase = 'back';
      }
    } else if (this.phase === 'back') {
      this.clawX += (0 - this.clawX) * Math.min(1, d * 4);
      if (Math.abs(this.clawX) < 0.08) {
        this.dropsLeft--; this.dropCount++;
        if (this.dropsLeft <= 0) this.endRound(true);
        else { this.phase = 'ready'; this.targetX = this.clawX; }
      }
    }

    // prize respawns
    let changed = false;
    for (const pr of this.prizesList) if (pr.taken > 0) { pr.taken -= d; if (pr.taken <= 0) { pr.taken = 0; changed = true; } }
    if (changed) this.placePrizes();

    // moving parts
    this.carriage.position.x = CX + this.clawX;
    this.claw.position.set(CX + this.clawX, this.clawY, PIT_Z);
    this.claw.rotation.z = this.sway * 0.35;
    this.held.position.set(CX + this.clawX, this.clawY - 0.9, PIT_Z);
    _a.set(CX + this.clawX, RAIL_Y - 0.2, PIT_Z);
    _b.set(CX + this.clawX, this.clawY + 0.2, PIT_Z);
    _dir.subVectors(_b, _a);
    const len = Math.max(0.1, _dir.length());
    this.cable.position.copy(_a).addScaledVector(_dir, 0.5);
    this.cable.scale.set(1, len, 1);
    this.cable.quaternion.setFromUnitVectors(_up, _dir.normalize());
    if (this.phase === 'idle') this.setHud('');
  }

  busy() { return this.phase !== 'idle'; }

  debug() { return { active: this.phase !== 'idle', visible: this.group.visible, phase: this.phase, dropsLeft: this.dropsLeft, score: this.score, streak: this.streak, best: this.best, prizes: this.prizesList.filter((p) => p.taken <= 0).length }; }

  dispose() {
    this.disposed = true;
    this.setHud('');
    this.folk.dispose();
    this.prizes.dispose();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.heldMat.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).neonCrane;
  }
}
