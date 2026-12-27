import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { takeUpTo } from '../core/Wallet';
import RAPIER from '@dimforge/rapier3d-compat';

const CX = -18, CZ = -52;
const NEAR = 300;
const HUNT_TIME = 45;
const WALL_X = CX - 8;
const WALL_HALF = 6;
const HIDE_TIME = 3;
const TRAIL_N = 6;
const LAY_EVERY = 1.4;
const DOG_SPEED = 5.4;
const CATCH_DIST = 1.7;
const DOG_HOME = { x: CX + 10, z: CZ + 8 };

const _col = new THREE.Color();
const _v = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, arr = new Float32Array(n * 3);
  _col.set(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _col.r; arr[i * 3 + 1] = _col.g; arr[i * 3 + 2] = _col.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
}
function part(g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  tint(g, hex); g.translate(x, y, z); return g;
}
function box(w: number, h: number, d: number): THREE.BufferGeometry { return new THREE.BoxGeometry(w, h, d).toNonIndexed(); }
function sph(r: number, w = 10, h = 8): THREE.BufferGeometry { return new THREE.SphereGeometry(r, w, h).toNonIndexed(); }

export class K9Pursuit implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private dogGroup = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private dogX = DOG_HOME.x; private dogZ = DOG_HOME.z; private dogYaw = Math.PI;
  private dogMode: 'home' | 'trail' | 'player' | 'sniff' = 'home';
  private trail: { x: number; z: number; age: number }[] = [];
  private dots: InstHandle[] = [];
  private layT = 0;
  private hideT = 0;
  private broken = false;
  private lastPX = 0; private lastPZ = 0;
  private trailIdx = 0;
  private startRing: InstHandle;
  private hideRing: InstHandle;
  private dogOrb: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff5a3c', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private wallCol: RAPIER.Collider | null = null;
  private wallMesh: THREE.Mesh | null = null;

  constructor(private game: Game) {
    (game as any).k9Pursuit = this;
    this.group.name = 'k9-pursuit';
    this.game.gfx.scene.add(this.group);
    // At rest: only the K9 sign (facing the street) and one 3 m gold ring at (-18, -52).
    // The hide wall and the dog are built / shown only while a hunt is live.
    this.buildSign();
    this.buildDog();
    this.dogGroup.visible = false;
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: 0xffd23f, owner: this.group });
    this.hideRing = inst.add('ring', { x: CX - 12, y: 0.06, z: CZ, scale: 1.5, color: 0x3cdc5a, owner: this.group, visible: false });
    this.dogOrb = inst.add('orb', { x: DOG_HOME.x, y: 0.8, z: DOG_HOME.z, scale: 0.35, color: 0xff5a3c, owner: this.group, visible: false });
    for (let i = 0; i < TRAIL_N; i++) {
      this.dots.push(inst.add('disc', { x: CX, y: 0.05, z: CZ, scale: 0.8, color: 0xffc83d, owner: this.group, visible: false }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb08a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'k9', name: 'K9 UNIT', glyph: 'K', bg: '#8a6d00',
        rows: () => [
          { t: 'K9 Scent Hunt', s: this.active ? `Lose the dog - ${Math.ceil(this.timeLeft)}s left` : `45 seconds, break the scent behind the wall`, c: '#ffd23f' },
          { t: 'Start the hunt', s: `${PAY.job} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy() { return this.active; }

  private buildWall() {
    if (this.wallMesh) return; // run-only: built on start, removed on end
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(box(0.4, 2.6, WALL_HALF * 2 + 0.8), 0x9aa0a8, WALL_X, 1.3, CZ));
    parts.push(part(box(0.6, 0.18, WALL_HALF * 2 + 1.2), 0x6d7278, WALL_X, 2.68, CZ));
    parts.push(part(box(0.6, 0.18, WALL_HALF * 2 + 1.2), 0x6d7278, WALL_X, 0.09, CZ));
    for (let i = -WALL_HALF; i <= WALL_HALF; i += 2) parts.push(part(box(0.46, 2.6, 0.12), 0x7d838b, WALL_X, 1.3, CZ + i));
    parts.push(part(box(0.3, 1.2, 0.3), 0xd8262c, WALL_X + 0.5, 0.6, CZ - WALL_HALF - 0.4));
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
      this.wallMesh = m;
    }
    try {
      this.wallCol = this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(0.2, 1.3, WALL_HALF + 0.4).setTranslation(WALL_X, 1.3, CZ));
    } catch { this.wallCol = null; }
  }

  private removeWall() {
    if (this.wallCol) { try { this.game.world.removeCollider(this.wallCol, false); } catch {} this.wallCol = null; }
    if (this.wallMesh) { this.group.remove(this.wallMesh); this.wallMesh.geometry.dispose(); this.wallMesh = null; }
  }

  /** Hide every run-only visual (dog, hide ring, trail, hide wall). */
  private endRunVisuals() {
    this.dogGroup.visible = false;
    this.hideRing.setVisible(false);
    this.dogOrb.setVisible(false);
    this.trail.length = 0;
    this.refreshDots();
    this.removeWall();
  }

  private buildSign() {
    // One sign only, facing the street (east); ring stays at (-18, -52).
    props.add(this.group, 'sign', { x: CX - 2.5, z: CZ, rotY: Math.PI / 2, text: 'K9', color: 0x2f8f5b });
  }

  private buildDog() {
    // One merged dog: body, head, snout, ears, tail, four legs, red collar.
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(box(0.42, 0.42, 0.95), 0x3a3a42, 0, 0.55, 0));
    parts.push(part(sph(0.24, 10, 8), 0x3a3a42, 0, 0.68, 0.55));
    parts.push(part(box(0.2, 0.16, 0.3), 0x2a2a30, 0, 0.62, 0.82));
    parts.push(part(box(0.1, 0.22, 0.08), 0x1c1c20, -0.14, 0.9, 0.48));
    parts.push(part(box(0.1, 0.22, 0.08), 0x1c1c20, 0.14, 0.9, 0.48));
    parts.push(part(sph(0.08, 8, 6), 0x111111, -0.09, 0.7, 0.78));
    parts.push(part(sph(0.08, 8, 6), 0x111111, 0.09, 0.7, 0.78));
    parts.push(part(box(0.08, 0.08, 0.45), 0x3a3a42, 0, 0.72, -0.65, 0.5));
    for (const [lx, lz] of [[-0.15, 0.32], [0.15, 0.32], [-0.15, -0.32], [0.15, -0.32]] as const) {
      parts.push(part(box(0.11, 0.5, 0.11), 0x2e2e35, lx, 0.25, lz));
    }
    parts.push(part(new THREE.TorusGeometry(0.22, 0.045, 6, 12).rotateX(Math.PI / 2).toNonIndexed(), 0xd8262c, 0, 0.55, 0.42));
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix();
      this.dogGroup.add(m);
    }
    this.dogGroup.name = 'k9-dog';
    this.dogGroup.position.set(DOG_HOME.x, 0, DOG_HOME.z);
    this.group.add(this.dogGroup);
  }

  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }
  private say(big: string, small: string) {
    this.game.hud.toast(big, small);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: _v.set(this.game.player.position.x, 1, this.game.player.position.z) }); } catch {}
  }
  private hidden(p: { x: number; z: number }) { return p.x < WALL_X - 1.2 && Math.abs(p.z - CZ) < WALL_HALF + 1; }

  private start() {
    if (this.active || this.game.player.vehicle || this.game.dead || this.disposed) return;
    this.active = true; this.timeLeft = HUNT_TIME; this.trail.length = 0; this.trailIdx = 0;
    this.hideT = 0; this.broken = false; this.layT = 0;
    this.dogX = DOG_HOME.x; this.dogZ = DOG_HOME.z; this.dogMode = 'home';
    const p = this.game.player.position; this.lastPX = p.x; this.lastPZ = p.z;
    this.buildWall();
    this.dogGroup.visible = true;
    this.hideRing.setVisible(true);
    this.dogOrb.setVisible(true); this.refreshDots();
    this.game.bus.emit('mission', { kind: 'start', id: 'k9-scent-hunt', text: 'Lose the K9 for 45 seconds - hide behind the wall to break its scent' });
    try { this.game.wanted?.addHeat(30); } catch {}
    this.say('K9 HUNT!', `Lose the dog for 45 seconds - +${PAY.job} dollars`);
  }

  private refreshDots() {
    for (let i = 0; i < this.dots.length; i++) {
      const d = this.trail[i];
      if (d) { this.dots[i].set(d.x, 0.05, d.z, Math.max(0.3, 0.85 - d.age * 0.1)); this.dots[i].setVisible(true); }
      else this.dots[i].setVisible(false);
    }
  }

  private breakScent() {
    this.trail.length = 0; this.trailIdx = 0; this.hideT = 0; this.broken = true;
    this.dogMode = 'home';
    this.refreshDots();
    this.say('SCENT BROKEN!', 'The dog is back at its handler - run and lay a new trail');
  }

  private caught() {
    const fine = takeUpTo(this.game, PAY.petty, 'K9 caught');
    this.say('CAUGHT!', fine > 0 ? `The dog got you - ${fine} dollars fine. Hunt restarts` : 'The dog got you - hunt restarts');
    try { this.game.wanted?.addHeat(40); } catch {}
    this.active = false;
    this.start();
  }

  private finish() {
    if (!this.active) return;
    this.active = false;
    this.endRunVisuals();
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'K9 scent hunt lost' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'k9-scent-hunt' });
    try { this.game.wanted?.addHeat(-30); } catch {}
    this.say('DOG LOST!', `45 seconds clean - +${PAY.job} dollars`);
    this.setHud('');
  }

  private moveDog(d: number, tx: number, tz: number) {
    const dx = tx - this.dogX, dz = tz - this.dogZ, dist = Math.hypot(dx, dz);
    if (dist < 0.15) return;
    this.dogYaw = Math.atan2(dx, dz);
    const step = Math.min(DOG_SPEED * d, dist);
    this.dogX += (dx / dist) * step; this.dogZ += (dz / dist) * step;
  }

  update(dt: number) {
    const g = this.game;
    if (this.disposed || !g.player) return;
    const d = Math.min(dt, 0.05);
    const cam = g.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR && !this.active) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const p = g.player.position;

    if (!this.active) {
      const near = Math.hypot(p.x - CX, p.z - CZ) < 6 && !g.player.vehicle && !g.dead;
      if (near) {
        this.setHud(`K9 SCENT HUNT - hide behind the wall, 45 seconds, ${PAY.job} dollars`);
        (g as any).interact?.offer({
          id: 'k9-scent-start', x: CX, y: 1, z: CZ, r: 4, priority: 4,
          label: `Start K9 scent hunt - ${PAY.job} dollars`, act: () => this.start(),
        });
      } else this.setHud('');
      return;
    }
    if (g.dead || g.player.vehicle) { this.active = false; this.endRunVisuals(); this.setHud(''); return; }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.finish(); return; }

    const isHidden = this.hidden(p);
    const moved = Math.hypot(p.x - this.lastPX, p.z - this.lastPZ);
    this.lastPX = p.x; this.lastPZ = p.z;

    if (isHidden) {
      this.hideT += d;
      this.dogMode = 'sniff';
      this.moveDog(d, WALL_X + 1.2, CZ);
      if (this.hideT >= HIDE_TIME && !this.broken) this.breakScent();
    } else {
      this.hideT = 0;
      if (moved > 0.05) {
        this.layT += d;
        if (this.layT >= LAY_EVERY) {
          this.layT = 0;
          this.trail.push({ x: p.x, z: p.z, age: 0 });
          if (this.trail.length > TRAIL_N) this.trail.shift();
          this.trailIdx = 0; this.broken = false;
          this.refreshDots();
        }
      }
      if (this.trail.length > 0) {
        this.dogMode = 'trail';
        const target = this.trail[Math.min(this.trailIdx, this.trail.length - 1)];
        this.moveDog(d, target.x, target.z);
        if (Math.hypot(this.dogX - target.x, this.dogZ - target.z) < 1.2) {
          this.trailIdx++;
          if (this.trailIdx >= this.trail.length) { this.dogMode = 'player'; this.trail.length = 0; this.refreshDots(); }
        }
      } else if (this.dogMode !== 'home') {
        this.dogMode = 'player';
        this.moveDog(d, p.x, p.z);
      } else {
        this.moveDog(d, DOG_HOME.x, DOG_HOME.z);
      }
    }
    for (const t of this.trail) t.age += d;
    this.dogGroup.position.set(this.dogX, this.dogMode === 'sniff' ? Math.abs(Math.sin(g.time * 6)) * 0.05 : 0, this.dogZ);
    this.dogGroup.rotation.y = this.dogYaw;
    this.dogOrb.set(this.dogX, 0.8, this.dogZ, 0.35);
    if (this.timeLeft < 10) this.blip.x = this.dogX, this.blip.z = this.dogZ, g.frameBlips.push(this.blip);
    this.setHud(isHidden
      ? `HIDDEN - scent breaks in ${Math.max(0, Math.ceil(HIDE_TIME - this.hideT))}s - ${Math.ceil(this.timeLeft)}s left`
      : `K9 HUNT - ${Math.ceil(this.timeLeft)}s left${this.trail.length ? ` - scent trail ${this.trail.length}/${TRAIL_N}` : ' - run to lay scent, hide behind the wall'}`);
    if (Math.hypot(this.dogX - p.x, this.dogZ - p.z) < CATCH_DIST && !isHidden) this.caught();
  }

  debug() {
    return { active: this.active, visible: this.group.visible, timeLeft: Math.round(this.timeLeft), trail: this.trail.length, dogMode: this.dogMode, hidden: this.hideT > 0, broken: this.broken };
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.removeWall();
    this.game.gfx.scene.remove(this.group);
    for (const geo of this.myGeos) geo.dispose();
    this.myGeos.length = 0;
    this.startRing.remove(); this.hideRing.remove(); this.dogOrb.remove();
    for (const dot of this.dots) dot.remove();
    this.dots.length = 0;
    this.hud?.remove();
    delete (this.game as any).k9Pursuit;
  }
}
