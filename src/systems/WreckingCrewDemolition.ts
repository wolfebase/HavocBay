import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -28, CZ = -549;
const NEAR = 300;
const RUN_SECS = 240;
const MIN_SPEED = 12;
const HIT_R = 4.6;
const OPEN_H = 16, CLOSE_H = 22;

// Destructibles (src/systems/Destructibles.ts) exposes no public smash API - its
// fixedUpdate sweep only hides city props internally - so this feature builds
// its own fairground prop stacks and only consults the feature with ?. below.
const OFFSETS: readonly (readonly [number, number])[] = [
  [-15, -12], [-6, -15], [6, -14], [14, -6], [10, 9], [-3, 13],
];
const CRATE = 0x9a6a3c, BARREL = 0xb0402e, TIN = 0xd8d4c8, PLANK = 0x7a5230;

interface Stack {
  x: number; z: number; mesh: THREE.Mesh;
  state: 'up' | 'falling' | 'down'; fallT: number; ax: number; az: number;
}

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, ry: number, hex: number): THREE.BufferGeometry {
  g.rotateY(ry); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class WreckingCrewDemolition implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private group = new THREE.Group();
  private stacks: Stack[] = [];
  private startRing: InstHandle;
  private targetRing: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff7a2e', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private base = 0;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private smashed = 0;
  private paid = 0;
  private guardAlerted = false;
  private guard: CharacterModel | null = null;
  private guardWp = 0;
  private guardSpeed = 1.6;
  private destructiblesPresent = false;
  private elapsed = 0;

  constructor(private game: Game) {
    (game as any).wreckingCrewDemolition = this;
    this.group.name = 'wrecking-crew-demolition';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat fallback */ }
    try { this.destructiblesPresent = this.game.feature<any>('Destructibles') !== undefined; } catch { /* optional */ }
    this.buildDressing();
    for (let i = 0; i < OFFSETS.length; i++) this.stacks.push(this.buildStack(i));
    this.startRing = inst.add('ring', { x: CX, y: this.base + 0.06, z: CZ, scale: 3, color: 0xff7a2e, owner: this.group });
    this.targetRing = inst.add('ring', { x: CX, y: this.base + 0.06, z: CZ, scale: 4.4, color: 0xffd23f, owner: this.group });
    this.targetRing.setVisible(false);
    this.game.gfx.scene.add(this.group);
    this.spawnGuard();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffb36a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'wrecking', name: 'WRECKING CREW', glyph: 'W', bg: '#8a3b12',
      rows: () => [
        { t: 'Fairground yard', s: this.active ? `Stack ${this.idx + 1}/6, round ${this.roundNum()} of 3 - ${Math.ceil(this.timeLeft)}s left` : `Open ${OPEN_H}:00-${CLOSE_H}:00 - 18 stacks`, c: '#ffb36a' },
        { t: 'Start demolition', s: `18 stacks, 3 rounds - ${PAY.big} dollars`, act: () => this.start() },
      ],
    });
    game.bus.on('playerDied', () => { if (!this.disposed) this.finish(false); });
  }

  private buildDressing() {
    const parts: THREE.BufferGeometry[] = [];
    // Bare earth, 40 x 34 m, with a ragged edge: a few low patches
    // protruding past the main patch at varied heights.
    parts.push(part(new THREE.BoxGeometry(40, 0.12, 34), CX, this.base + 0.06, CZ, 0, 0x6b5d4a));
    for (const [ex, ez, w, d, h] of [[-21.5, -8, 5, 3, 0.1], [20.5, 5, 4, 4, 0.08], [-7, -18.5, 6, 3, 0.11], [9, 18.5, 5, 3, 0.09], [-19, 15, 3, 4, 0.1]] as const) {
      parts.push(part(new THREE.BoxGeometry(w, h, d), CX + ex, this.base + h / 2, CZ + ez, 0, 0x6b5d4a));
    }
    parts.push(part(new THREE.BoxGeometry(10, 3.2, 10), CX + 16, this.base + 1.6, CZ - 14, 0.3, 0xc04a6a));
    parts.push(part(new THREE.BoxGeometry(11, 0.3, 11), CX + 16, this.base + 3.4, CZ - 14, 0.3, 0x8a2f4a));
    parts.push(part(new THREE.BoxGeometry(2.2, 1.1, 0.9), CX + 16, this.base + 0.55, CZ - 9.4, 0.3, 0xffd23f));
    for (let i = 0; i < 9; i++) {
      const x = CX - 20 + i * 5;
      parts.push(part(new THREE.BoxGeometry(0.25, 2.4, 0.25), x, this.base + 1.2, CZ - 17, 0, 0x555a60));
      parts.push(part(new THREE.BoxGeometry(0.25, 2.4, 0.25), x, this.base + 1.2, CZ + 17, 0, 0x555a60));
    }
    parts.push(part(new THREE.BoxGeometry(40, 0.14, 0.14), CX, this.base + 2.4, CZ - 17, 0, 0x8a8f96));
    parts.push(part(new THREE.BoxGeometry(40, 0.14, 0.14), CX, this.base + 2.4, CZ + 17, 0, 0x8a8f96));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildStack(i: number): Stack {
    const [ox, oz] = OFFSETS[i];
    const x = CX + ox, z = CZ + oz;
    const parts: THREE.BufferGeometry[] = [];
    const cols = [CRATE, TIN, BARREL, CRATE, PLANK, TIN];
    // pyramid of crates
    parts.push(part(new THREE.BoxGeometry(1.3, 1.3, 1.3), -0.75, 0.65, 0, 0.1, cols[i % 6]));
    parts.push(part(new THREE.BoxGeometry(1.3, 1.3, 1.3), 0.75, 0.65, 0, -0.08, cols[(i + 2) % 6]));
    parts.push(part(new THREE.BoxGeometry(1.3, 1.3, 1.3), 0, 0.65, 0.75, 0.2, cols[(i + 4) % 6]));
    parts.push(part(new THREE.BoxGeometry(1.3, 1.3, 1.3), 0, 1.95, 0, -0.15, cols[(i + 1) % 6]));
    parts.push(part(new THREE.BoxGeometry(1.1, 1.1, 1.1), 0, 3.1, 0, 0.3, cols[(i + 3) % 6]));
    // barrels + plank lean, local coords, base at y = 0
    const bar = new THREE.CylinderGeometry(0.42, 0.42, 1.2, 12);
    bar.translate(1.9, 0.6, 0.5); parts.push(tint(flat(bar), BARREL));
    const bar2 = new THREE.CylinderGeometry(0.42, 0.42, 1.2, 12);
    bar2.translate(1.9, 1.8, 0.5); parts.push(tint(flat(bar2), 0x3a6a8a));
    parts.push(part(new THREE.BoxGeometry(2.2, 0.12, 0.3), -1.6, 1.1, -0.7, 0.5, PLANK));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    const mesh = new THREE.Mesh(geo ?? new THREE.BoxGeometry(1, 1, 1), mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.position.set(x, this.base, z);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.userData.noBatch = true;
    this.group.add(mesh);
    return { x, z, mesh, state: 'up', fallT: 0, ax: 0, az: 0 };
  }

  private spawnGuard() {
    if (this.guard) return;
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.41));
    m.object.position.set(CX - 18, this.base, CZ + 15);
    m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
    this.group.add(m.object);
    this.guard = m;
  }

  private removeGuard() {
    if (!this.guard) return;
    this.group.remove(this.guard.object);
    this.guard = null;
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private roundNum(): number { return Math.min(3, Math.floor(this.smashed / 6) + 1); }

  private resetStacks() {
    for (const s of this.stacks) {
      s.state = 'up'; s.fallT = 0;
      s.mesh.rotation.set(0, 0, 0); s.mesh.scale.setScalar(1); s.mesh.visible = true;
    }
  }

  private start() {
    if (this.active || this.disposed || !this.isOpen()) return;
    if (!this.game.player.vehicle || this.game.dead) { this.game.hud.toast('NEED A CAR', 'Wreck the stacks in your own car'); return; }
    this.active = true; this.idx = 0; this.timeLeft = RUN_SECS;
    this.smashed = 0; this.paid = 0; this.guardAlerted = false; this.guardSpeed = 1.6;
    this.resetStacks();
    this.game.bus.emit('mission', { kind: 'start', id: 'wrecking-crew-demolition', text: 'Flatten 18 fairground stacks in 3 rounds at over 12 m/s' });
    this.game.hud.toast('WRECKING CREW', `18 stacks, 3 rounds, in ${RUN_SECS / 60} minutes - smash over 12 m/s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.base + 1, CZ) });
  }

  private smashStack(s: Stack, speed: number, vx: number, vz: number) {
    if (s.state !== 'up') return;
    const d = Math.hypot(vx, vz) || 1;
    s.state = 'falling'; s.fallT = 0; s.ax = vx / d; s.az = vz / d;
    this.smashed++;
    const fast = speed >= MIN_SPEED;
    if (fast) {
      this.paid += PAY.petty;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'wrecking crew stack' });
      this.game.hud.toast('STACK FLATTENED', `+${PAY.petty} dollars - ${this.smashed}/18, round ${this.roundNum()} of 3`);
    } else {
      this.game.hud.toast('TOO SLOW', `Under ${MIN_SPEED} m/s - no pay for this one`);
    }
    (this.game as any).fx?.emit?.('debris', new THREE.Vector3(s.x, this.base + 1, s.z), { count: 16, color: 0x9a6a3c, dir: new THREE.Vector3(s.ax, 0.3, s.az) });
    (this.game as any).fx?.emit?.('dust', new THREE.Vector3(s.x, this.base + 0.4, s.z), { count: 5 });
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactTin_medium_000.ogg', { volume: 0.6, position: new THREE.Vector3(s.x, this.base + 1, s.z) });
    this.game.shake += 0.08;
    if (this.smashed === 4 && !this.guardAlerted) {
      this.guardAlerted = true; this.guardSpeed = 3.1;
      try { this.game.wanted?.addHeat?.(50); } catch { /* wanted optional */ }
      this.game.bus.emit('crime', { kind: 'fairground-demolition', heat: 0, position: new THREE.Vector3(s.x, this.base + 1, s.z) });
      this.game.hud.toast('GUARD CALLED IT IN', 'Cops are on the way - finish the job');
    }
    this.targetRing.setVisible(false);
    if (this.smashed >= 18) { this.idx = 0; this.finish(true); return; }
    if (this.smashed % 6 === 0) {
      this.resetStacks();
      this.idx = 0;
      this.game.hud.toast(`ROUND ${this.roundNum()} OF 3`, 'they stacked them up again');
      return;
    }
    this.idx = this.smashed % 6;
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.targetRing.setVisible(false);
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'wrecking crew demolition complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'wrecking-crew-demolition' });
      this.game.hud.toast('YARD FLATTENED', `+${PAY.big} dollars banked`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55, position: new THREE.Vector3(CX, this.base + 1, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'wrecking-crew-demolition' });
      this.game.hud.toast('TIME UP', 'The fairground is still standing');
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, smashed: this.smashed, paid: this.paid, idx: this.idx, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), open: this.isOpen(), guard: !!this.guard, guardAlerted: this.guardAlerted, destructibles: this.destructiblesPresent };
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.elapsed += dt;

    // falling stacks tip over and squash flat
    for (const s of this.stacks) {
      if (s.state !== 'falling') continue;
      s.fallT += dt * 2.4;
      const a = Math.min(1, s.fallT) * Math.PI * 0.5;
      s.mesh.rotation.x = s.az * a;
      s.mesh.rotation.z = -s.ax * a;
      if (s.fallT >= 1) { s.state = 'down'; s.mesh.scale.y = 0.55; }
    }

    if (!this.active) {
      this.targetRing.setVisible(false);
      this.startRing.set(CX, this.base + 0.06, CZ, this.isOpen() ? 3 + Math.sin(this.elapsed * 3) * 0.4 : 2.4);
      this.startRing.setColor(this.isOpen() ? 0xff7a2e : 0x666666);
      this.startRing.setVisible(true);
      if (this.isOpen() && this.game.player.vehicle && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
          (this.game as any).interact?.offer({
            id: 'wrecking-crew-start', x: CX, y: 1, z: CZ, r: 8, priority: 5, vehicleOk: true,
            label: `Wreck the fairground - 18 stacks, 3 rounds, ${PAY.big} dollars`,
            act: () => this.start(),
          });
        }
        this.blip.x = CX; this.blip.z = CZ;
        this.game.frameBlips.push(this.blip);
        this.setHud(`WRECKING CREW - 18 stacks, 3 rounds, ${PAY.big} dollars - smash over ${MIN_SPEED} m/s`);
      } else {
        this.setHud(this.isOpen() ? 'Wrecking Crew needs a car - drive to the orange ring' : `Wrecking Crew opens ${OPEN_H}:00-${CLOSE_H}:00`);
      }
      this.updateGuard(dt, true);
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    const v = this.game.player.vehicle;
    if (!v || this.game.dead) { this.finish(false); return; }
    const cur = this.stacks[this.idx];
    if (cur) {
      this.blip.x = cur.x; this.blip.z = cur.z;
      this.game.frameBlips.push(this.blip);
      this.targetRing.set(cur.x, this.base + 0.06, cur.z, 4.4 + Math.sin(this.elapsed * 5) * 0.5);
      this.targetRing.setColor(0xffd23f);
      this.targetRing.setVisible(true);
      const tp = v.body ? v.body.translation() : null;
      const px = tp ? tp.x : this.game.player.position.x;
      const pz = tp ? tp.z : this.game.player.position.z;
      const lv = v.body ? v.body.linvel() : null;
      const speed = Number.isFinite(v.speed) ? Math.abs(v.speed) : (lv ? Math.hypot(lv.x, lv.z) : 0);
      if ((px - cur.x) ** 2 + (pz - cur.z) ** 2 < HIT_R * HIT_R) {
        this.smashStack(cur, speed, lv ? lv.x : 0, lv ? lv.z : 0);
        if (!this.active) return;
      }
    }
    this.setHud(`WRECKING ${this.smashed}/18  ·  round ${this.roundNum()} of 3  ·  ${Math.ceil(this.timeLeft)}s left  ·  smash over ${MIN_SPEED} m/s${this.guardAlerted ? '  ·  GUARD ALERTED' : ''}`);
    this.updateGuard(dt, false);
  }

  private updateGuard(dt: number, idle: boolean) {
    const g = this.guard;
    if (!g) return;
    const wps: readonly (readonly [number, number])[] = [
      [CX - 18, CZ - 15], [CX - 18, CZ + 15], [CX + 18, CZ + 15], [CX + 18, CZ - 2],
    ];
    const target = wps[this.guardWp % wps.length];
    const dx = target[0] - g.object.position.x, dz = target[1] - g.object.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) {
      this.guardWp++;
      if (idle) g.whenReady.then(() => g.play('idle', 0)).catch(() => {});
    } else {
      const sp = idle ? 1.1 : this.guardSpeed;
      const step = Math.min(dist, sp * dt);
      g.object.position.x += (dx / dist) * step;
      g.object.position.z += (dz / dist) * step;
      g.object.position.y = this.base;
      g.object.rotation.y = Math.atan2(dx, dz);
    }
    g.update(dt);
  }

  dispose() {
    this.disposed = true;
    this.removeGuard();
    this.startRing.remove();
    this.targetRing.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    delete (this.game as any).wreckingCrewDemolition;
  }
}
