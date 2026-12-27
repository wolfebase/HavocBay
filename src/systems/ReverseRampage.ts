import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const OPEN_H = 10, CLOSE_H = 22;
const NEAR = 400;
const SESSION = 240;
const HOLD_S = 1.5;
const SABOTEUR_PERIOD = 60;
const CATCH_R = 3;
const CATCH_COST_S = 10;
const SABOTEUR_SPEED = 3.4;

type SpotKind = 'car' | 'barrier' | 'stall';
interface Spot { kind: SpotKind; x: number; z: number; yaw: number; repaired: boolean; mesh: THREE.Mesh | null; }
interface SpotDef { kind: SpotKind; x: number; z: number; yaw: number; }

const SPOTS: SpotDef[] = [
  { kind: 'car', x: -34, z: -30, yaw: 0.5 },
  { kind: 'barrier', x: 36, z: -14, yaw: -0.4 },
  { kind: 'stall', x: -28, z: 38, yaw: 1.1 },
  { kind: 'car', x: 32, z: 42, yaw: -1.2 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  const ng = g.toNonIndexed();
  const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz));
  m.setPosition(x, y, z);
  ng.applyMatrix4(m);
  list.push(tint(ng, hex));
}

export class ReverseRampage implements System {
  static anchor = { x: 0, z: 0, r: 200 };
  private group = new THREE.Group();
  private hubRing: InstHandle | null = null;
  private spotRings: InstHandle[] = [];
  private blip: Blip = { x: 0, z: 0, color: '#3cdc5a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private spots: Spot[] = [];
  private saboteur: CharacterModel | null = null;
  private sabX = 10; private sabZ = 8; private sabYaw = 0;
  private sabTarget = -1;
  private sabTimer = SABOTEUR_PERIOD;
  private catchCd = 0;
  private patrolT = 0;
  private completions = 0;
  private hasRampage = false;
  private hasDestructibles = false;

  constructor(private game: Game) {
    (game as any).reverseRampage = this;
    this.group.name = 'reverse-rampage';
    this.game.gfx.scene.add(this.group);
    try {
      this.hasRampage = !!this.game.feature('Rampage');
      this.hasDestructibles = !!this.game.feature('Destructibles');
    } catch { /* features optional */ }
    try { this.hubRing = inst.add('ring', { x: 0, y: 0.06, z: 0, scale: 4, color: 0x3cdc5a, owner: this.group }); } catch { this.hubRing = null; }
    for (const s of SPOTS) {
      try { this.spotRings.push(inst.add('ring', { x: s.x, y: 0.06, z: s.z, scale: 3, color: 0xffd23f, owner: this.group, visible: false })); } catch { /* marker optional */ }
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#b8ffcf;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endSession(false, 'You went down mid-rebuild'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'rebuild', name: 'REBUILD', glyph: 'R', bg: '#1d7a4a',
        rows: () => [
          { t: 'Reverse Rampage', s: this.active ? `${this.repairedCount()}/4 repaired - ${Math.ceil(this.timeLeft)}s left` : `10:00-22:00 - repair 4 wrecks for ${PAY.big} dollars`, c: '#b8ffcf' },
          { t: 'Start rebuild', s: this.active ? 'Rebuild running' : 'Hold to repair each wreck', act: () => this.startSession() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private wantedLevel(): number { try { return this.game.wanted?.level ?? 0; } catch { return 0; } }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private sound(path: string, volume = 0.45) {
    try { (this.game as any).audio?.play?.(path, { volume }); } catch { /* audio optional */ }
  }
  private repairedCount(): number { let n = 0; for (const s of this.spots) if (s.repaired) n++; return n; }
  private currentSpot(): Spot | null { for (const s of this.spots) if (!s.repaired) return s; return null; }

  private buildWreck(def: SpotDef): THREE.Mesh {
    const parts: THREE.BufferGeometry[] = [];
    if (def.kind === 'car') {
      part(parts, new THREE.BoxGeometry(4.2, 0.55, 1.9), 0xb03a28, 0, 0.55, 0, 0, 0, 0.07);
      part(parts, new THREE.BoxGeometry(2.2, 0.55, 1.7), 0x6e1f16, -0.2, 1.1, 0, 0.03, 0, -0.08);
      part(parts, new THREE.BoxGeometry(0.5, 0.55, 1.95), 0x222222, 1.55, 0.55, 0);
      part(parts, new THREE.BoxGeometry(0.5, 0.55, 1.95), 0x222222, -1.55, 0.55, 0);
      part(parts, new THREE.BoxGeometry(1.2, 0.12, 1.5), 0xd9d9d9, 0.4, 0.86, 0, 0, 0, 0.12);
      part(parts, new THREE.BoxGeometry(1.4, 0.1, 1.6), 0xffd23f, 0, 0.3, 0, 0, 0, 0.1);
    } else if (def.kind === 'barrier') {
      part(parts, new THREE.BoxGeometry(0.25, 1.0, 0.25), 0x777777, -1.4, 0.5, 0);
      part(parts, new THREE.BoxGeometry(0.25, 1.0, 0.25), 0x777777, 1.4, 0.5, 0);
      part(parts, new THREE.BoxGeometry(3.2, 0.45, 0.16), 0xff7a1a, 0, 0.95, 0, 0, 0, 0.12);
      part(parts, new THREE.BoxGeometry(1.0, 0.45, 0.17), 0xf2f2f2, -1.0, 0.95, 0, 0, 0, 0.12);
      part(parts, new THREE.BoxGeometry(1.0, 0.45, 0.17), 0xf2f2f2, 1.0, 0.95, 0, 0, 0, 0.12);
      part(parts, new THREE.BoxGeometry(0.8, 0.35, 0.5), 0x555555, 0.3, 0.18, 0.4, 0.2, 0, 0);
    } else {
      part(parts, new THREE.BoxGeometry(0.18, 2.4, 0.18), 0x8a5a3a, -1.6, 1.2, -1.1);
      part(parts, new THREE.BoxGeometry(0.18, 2.4, 0.18), 0x8a5a3a, 1.6, 1.2, -1.1);
      part(parts, new THREE.BoxGeometry(0.18, 2.4, 0.18), 0x8a5a3a, -1.6, 1.2, 1.1);
      part(parts, new THREE.BoxGeometry(0.18, 2.4, 0.18), 0x8a5a3a, 1.6, 1.2, 1.1);
      part(parts, new THREE.BoxGeometry(4.2, 0.14, 2.8), 0x2e7a4a, 0, 2.5, 0, 0.12, 0, 0.06);
      part(parts, new THREE.BoxGeometry(3.6, 0.9, 2.2), 0x9a6a3c, 0, 0.45, 0);
      part(parts, new THREE.BoxGeometry(0.7, 0.5, 0.7), 0xd9a441, -1.1, 1.15, 0.5, 0.15, 0, 0);
      part(parts, new THREE.BoxGeometry(0.7, 0.5, 0.7), 0xc0392b, 1.1, 1.15, -0.4, -0.1, 0, 0.1);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mats.std({ color: 0x888888 }));
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
    mesh.position.set(def.x, 0, def.z);
    mesh.rotation.y = def.yaw;
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
    return mesh;
  }

  private startSession() {
    if (this.active || !this.open() || this.game.dead || this.game.player.vehicle) return;
    this.spots = SPOTS.map((d) => ({ ...d, repaired: false, mesh: null }));
    for (const s of this.spots) s.mesh = this.buildWreck(s);
    this.active = true; this.timeLeft = SESSION;
    this.sabTimer = SABOTEUR_PERIOD; this.sabTarget = -1; this.catchCd = 0; this.patrolT = 0;
    this.sabX = 10; this.sabZ = 8;
    this.spawnSaboteur();
    this.game.bus.emit('mission', { kind: 'start', id: 'reverse-rampage', text: 'Repair 4 wrecks' });
    const src = this.hasRampage && this.hasDestructibles ? 'Rampage and Destructibles left this mess' : 'The street needs rebuilding';
    this.game.hud.toast('REVERSE RAMPAGE', `${src} - 4 wrecks, ${SESSION / 60} minutes`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  private spawnSaboteur() {
    if (this.saboteur) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('gang', false, () => 0.43));
      m.object.position.set(this.sabX, 0, this.sabZ);
      m.object.rotation.y = this.sabYaw;
      m.whenReady.then(() => { if (!this.disposed && this.active) m.play('walk', 0); }).catch(() => {});
      this.group.add(m.object);
      this.saboteur = m;
    } catch { this.saboteur = null; }
  }

  private removeSaboteur() {
    if (this.saboteur) { try { this.group.remove(this.saboteur.object); } catch { /* gone */ } this.saboteur = null; }
  }

  private repairCurrent() {
    const spot = this.currentSpot();
    if (!spot || this.disposed) return;
    spot.repaired = true;
    if (spot.mesh) spot.mesh.visible = false;
    const wanted = this.wantedLevel() > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'reverse rampage repair' });
    this.game.hud.toast('REPAIRED', `+${pay} dollars${wanted ? ' (wanted bonus +25%)' : ''} - ${this.repairedCount()}/4`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
    if (this.repairedCount() === this.spots.length) this.finish(true);
  }

  private finish(win: boolean) {
    if (!this.active) return;
    if (win) {
      this.completions++;
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'reverse rampage complete' });
      try { this.game.wanted?.addHeat(-100); } catch { /* wanted optional */ }
      this.game.bus.emit('mission', { kind: 'pass', id: 'reverse-rampage' });
      this.game.hud.toast('STREET REBUILT', `+${PAY.big} dollars - one star cleared`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'reverse-rampage' });
      this.game.hud.toast('REBUILD FAILED', 'The street stays wrecked');
    }
    this.endSession(win, '');
  }

  private endSession(_win: boolean, _reason: string) {
    if (!this.active && this.spots.length === 0) return;
    this.active = false;
    for (const s of this.spots) if (s.mesh) { this.group.remove(s.mesh); s.mesh.geometry.dispose(); s.mesh = null; }
    this.spots = [];
    this.removeSaboteur();
    this.sabTarget = -1;
    this.setHud('');
  }

  private updateSaboteur(dt: number) {
    if (!this.saboteur || !this.active) return;
    this.catchCd = Math.max(0, this.catchCd - dt);
    const p = this.game.player.position;
    const pd = Math.hypot(p.x - this.sabX, p.z - this.sabZ);
    if (pd < CATCH_R && this.catchCd <= 0 && !this.game.player.vehicle && !this.game.dead) {
      this.catchCd = 15;
      this.timeLeft = Math.max(0, this.timeLeft - CATCH_COST_S);
      this.sabTarget = -1;
      this.patrolT = Math.random() * 6.28;
      this.game.hud.toast('SABOTEUR CAUGHT', `He bolted - ${CATCH_COST_S} seconds lost`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.4);
    }
    let tx = Math.cos(this.patrolT) * 14, tz = Math.sin(this.patrolT) * 14;
    if (this.sabTarget >= 0 && this.spots[this.sabTarget]?.repaired) {
      tx = this.spots[this.sabTarget].x; tz = this.spots[this.sabTarget].z;
    } else if (this.sabTarget >= 0) this.sabTarget = -1;
    const dx = tx - this.sabX, dz = tz - this.sabZ;
    const d = Math.hypot(dx, dz);
    if (d > 0.01) {
      const step = Math.min(d, SABOTEUR_SPEED * dt);
      this.sabX += (dx / d) * step; this.sabZ += (dz / d) * step;
      this.sabYaw = Math.atan2(dx, dz);
    } else if (this.sabTarget >= 0) {
      const spot = this.spots[this.sabTarget];
      spot.repaired = false;
      if (spot.mesh) spot.mesh.visible = true;
      this.game.hud.toast('SABOTAGED', `${spot.kind} wrecked again - go repair it`);
      this.sound('/assets/audio/kenney-impact-sounds/impactMetal_light_001.ogg', 0.5);
      this.sabTarget = -1;
    } else {
      this.patrolT += dt * 0.35;
    }
    this.saboteur.object.position.set(this.sabX, 0, this.sabZ);
    this.saboteur.object.rotation.y = this.sabYaw;
    this.saboteur.update(dt);
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camD2 = cam.x * cam.x + cam.z * cam.z;
    const inRange = camD2 < NEAR * NEAR;
    this.group.visible = inRange;
    if (this.hubRing) this.hubRing.setVisible(inRange && this.open() && !this.active);
    if (!inRange) { if (!this.active) this.setHud(''); return; }
    if (!this.open()) {
      if (this.active) this.endSession(false, 'Closed');
      this.setHud(`REVERSE RAMPAGE - open ${OPEN_H}:00-${CLOSE_H}:00`);
      return;
    }
    if (!this.active) {
      this.setHud('');
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && p.x * p.x + p.z * p.z < 49) {
        (this.game as any).interact?.offer({
          id: 'reverse-rampage-start', x: 0, y: 1, z: 0, r: 6, priority: 4,
          label: `Start rebuild - 4 wrecks, ${SESSION / 60} min, finish pays ${PAY.big} dollars`,
          act: () => this.startSession(),
        });
      }
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.finish(false); return; }
    this.sabTimer -= dt;
    if (this.sabTimer <= 0) {
      this.sabTimer = SABOTEUR_PERIOD;
      const idx = this.spots.findIndex((s) => s.repaired);
      if (idx >= 0) { this.sabTarget = idx; this.game.hud.toast('SABOTEUR SPOTTED', 'He is heading for a repaired wreck'); }
    }
    const spot = this.currentSpot();
    for (let i = 0; i < this.spotRings.length; i++) {
      const h = this.spotRings[i];
      if (!h) continue;
      h.setVisible(!!spot && i === this.spots.indexOf(spot));
      if (spot && i === this.spots.indexOf(spot)) h.setColor(spot.repaired ? 0x3cdc5a : 0xffd23f);
    }
    if (spot) {
      this.blip.x = spot.x; this.blip.z = spot.z;
      this.blip.color = this.wantedLevel() > 0 ? '#ffd23f' : '#3cdc5a';
      this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - spot.x) ** 2 + (p.z - spot.z) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: `reverse-rampage-repair-${spot.kind}`, x: spot.x, y: 1, z: spot.z, r: 4, priority: 6, hold: HOLD_S,
          label: `Hold to repair the ${spot.kind} - +${this.wantedLevel() > 0 ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`,
          act: () => this.repairCurrent(),
        });
      }
      this.setHud(`REBUILD ${this.repairedCount()}/4 - next: ${spot.kind} - ${Math.ceil(this.timeLeft)}s${this.sabTarget >= 0 ? ' - SABOTEUR MOVING' : ''}`);
    } else {
      this.setHud('');
    }
    this.updateSaboteur(dt);
  }

  busy(): boolean { return this.active; }

  debug() {
    const spot = this.active ? this.currentSpot() : null;
    return {
      active: this.active,
      visible: this.group.visible,
      open: this.open(),
      timeLeft: Math.ceil(this.timeLeft),
      repaired: this.repairedCount(),
      next: spot ? spot.kind : 'none',
      saboteur: !!this.saboteur,
      sabTarget: this.sabTarget,
      completions: this.completions,
      rampage: this.hasRampage,
      destructibles: this.hasDestructibles,
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.active || this.spots.length) this.endSession(false, '');
    this.setHud('');
    this.hubRing?.remove(); this.hubRing = null;
    for (const h of this.spotRings) h?.remove();
    this.spotRings = [];
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).reverseRampage;
  }
}
