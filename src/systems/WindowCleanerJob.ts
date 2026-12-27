/**
 * S1440 Window Cleaner Job - lean, wipe, watch the drop.
 * Bucket lift on the pavement south of the z=328 road at (-123, 317), 09:00-18:00, on foot: a 3-minute
 * shift over 5 blipped windows. The platform is a G2 balance pendulum: every
 * wipe kicks the sway, a wipe at |sway| >= 0.45 drops the squeegee (-10 s), and
 * a steady offer calms it. Short strokes, steady between windows. Each window
 * pays PAY.job, all five pay PAY.gig. Watchers come from game.pedestrians
 * (spawnAt/goTo) when it exists, else 3 local CharacterModels.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -123, CZ = 328;
const NEAR = 300;
const DURATION = 180;
const OPEN_H = 9, CLOSE_H = 18;
const COOLDOWN = 15;
const STROKES = 3;
const DROP_S = 10;
const DROP_SWAY = 0.45;
const STEADY_SWAY = 0.6;
const LIFT_R = 6;
const LIFT_Z = CZ - 11; // platform / offer point, on the pavement south of the road
const FACE_Z = CZ - 13; // facade face, 13 m from the road centre line

const WINDOWS: readonly (readonly [number, number])[] = [
  [CX - 18, 5], [CX - 9, 7], [CX, 9], [CX + 9, 11], [CX + 18, 13],
];
const WATCH_SPOTS: readonly (readonly [number, number])[] = [
  [CX - 6, LIFT_Z + 1], [CX + 5, LIFT_Z + 1], [CX + 12, LIFT_Z + 1],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class WindowCleanerJob implements System {
  static anchor = { x: CX, z: LIFT_Z, r: 130 };

  private group = new THREE.Group();
  private head = new THREE.Group(); // mast-top pivot: arm + platform, sways
  private geos: THREE.BufferGeometry[] = [];
  private paneMats: THREE.MeshStandardMaterial[] = [];
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: LIFT_Z, color: '#ffd23f', size: 9 };
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private strokes = 0;
  private timeLeft = 0;
  private sway = 0;
  private swayV = 0;
  private swayMid = false;
  private pollT = 0;
  private cooldown = 0;
  private wipeAnim = 0;
  private squeegee: THREE.Mesh | null = null;
  private sqY = 0;
  private sqFall = 0; // >0 falling, -1 held on platform, 0 on ground
  private sqGeo: THREE.BufferGeometry | null = null;
  private localPeds: CharacterModel[] = [];
  private sharedPeds: any[] = [];
  private disposed = false;

  constructor(private game: Game) {
    (game as any).windowCleanerJob = this;
    this.group.name = 'window-cleaner-job';
    this.group.position.set(CX, 0, CZ);
    this.head.position.set(0, 2.4, LIFT_Z - CZ);
    this.buildFacade();
    this.buildLiftBase();
    this.buildHead();
    this.buildSqueegee();
    this.group.add(this.head);
    game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: LIFT_Z, scale: 3, color: 0xffd23f, owner: this.group, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    this.spawnWatchers();
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible,
      window: this.state === 'active' ? this.idx + 1 : 0,
      strokes: this.strokes,
      sway: Math.round(this.sway * 100) / 100,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(),
      dropped: this.sqFall === 0,
      watchers: this.sharedPeds.length + this.localPeds.length,
      pedSystem: Array.isArray((this.game as any).pedestrians?.peds) ? (this.game as any).pedestrians.peds.length : -1,
    };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private merge(parts: THREE.BufferGeometry[], parent: THREE.Object3D) {
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.3 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    parent.add(mesh);
  }

  private buildFacade() {
    const parts: THREE.BufferGeometry[] = [];
    const lz = FACE_Z - CZ;
    parts.push(part(new THREE.BoxGeometry(46, 20, 6), 0, 10, lz - 3, 0x8a5a3a)); // tower
    parts.push(part(new THREE.BoxGeometry(47, 0.6, 7), 0, 20.3, lz - 3, 0x5a6068)); // roof slab
    parts.push(part(new THREE.BoxGeometry(46, 1.2, 0.3), 0, 19.2, lz, 0xd8cdb4)); // cornice
    parts.push(part(new THREE.BoxGeometry(46, 0.8, 0.3), 0, 2.2, lz, 0x39434e)); // base trim
    for (const [wx, wy] of WINDOWS) {
      parts.push(part(new THREE.BoxGeometry(3.4, 3.6, 0.18), wx - CX, wy, lz + 0.05, 0x39434e)); // frame
      parts.push(part(new THREE.BoxGeometry(0.12, 3.2, 0.2), wx - CX, wy, lz + 0.16, 0x5a6068)); // mullion
    }
    // extra decorative windows so the face reads as a building at distance
    for (let r = 0; r < 3; r++) for (let c = 0; c < 6; c++) {
      if (c === 2 && r === 1) continue;
      parts.push(part(new THREE.BoxGeometry(2, 2.2, 0.12), -20 + c * 8, 4 + r * 5.5, lz + 0.06, 0x4a5a66));
    }
    parts.push(part(new THREE.BoxGeometry(3.2, 2.6, 0.2), -12, 1.3, lz + 0.1, 0x6b737c)); // door
    parts.push(part(new THREE.BoxGeometry(6, 1, 0.3), -3, 3.2, lz + 0.2, 0xffd23f)); // sign panel
    this.merge(parts, this.group);
    for (const [wx, wy] of WINDOWS) {
      const mat = mats.unique({ color: 0x6b5a33, roughness: 0.9, emissive: 0x000000 });
      this.paneMats.push(mat);
      const geo = new THREE.BoxGeometry(2.9, 3.1, 0.1);
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(wx - CX, wy, lz + 0.12);
      mesh.castShadow = false;
      this.group.add(mesh);
    }
  }

  private buildLiftBase() {
    const parts: THREE.BufferGeometry[] = [];
    const lz = LIFT_Z - CZ;
    parts.push(part(new THREE.BoxGeometry(5.6, 0.9, 2.6), 0, 0.45, lz, 0x2b6fd6)); // chassis
    parts.push(part(new THREE.BoxGeometry(2.6, 1.5, 2.4), -1.2, 1.65, lz, 0xd8cdb4)); // cab
    parts.push(part(new THREE.BoxGeometry(2.2, 0.7, 2.2), -1.2, 2.8, lz, 0x39434e)); // cab roof
    for (const dx of [-2.2, 2.2]) for (const dz of [-1.1, 1.1]) {
      parts.push(part(new THREE.CylinderGeometry(0.55, 0.55, 0.4, 10), dx, 0.55, lz + dz, 0x22262b));
    }
    parts.push(part(new THREE.BoxGeometry(0.7, 2.2, 0.7), 1.6, 1.1, lz, 0x9aa2ad)); // mast
    parts.push(part(new THREE.BoxGeometry(0.5, 0.5, 0.5), 1.6, 2.4, lz, 0xffd23f)); // beacon block
    parts.push(part(new THREE.BoxGeometry(4.4, 0.5, 3.4), 0, 0.35, lz + 0.4, 0x3a3d42)); // outrigger pad
    this.merge(parts, this.group);
  }

  private buildHead() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(4.6, 0.18, 0.18), -0.7, 0, 0, 0x9aa2ad)); // boom
    parts.push(part(new THREE.BoxGeometry(0.14, 0.14, 3.4), -3.2, -0.1, 0, 0x7d858f)); // platform rails
    parts.push(part(new THREE.BoxGeometry(3.4, 0.16, 2.6), -3.2, -0.55, 0, 0xa8793f)); // deck
    parts.push(part(new THREE.BoxGeometry(3.4, 0.5, 0.1), -3.2, -0.15, 1.28, 0xe8c860)); // toe board
    parts.push(part(new THREE.BoxGeometry(0.1, 1.0, 2.6), -4.85, -0.05, 0, 0x39434e)); // end rail
    parts.push(part(new THREE.BoxGeometry(0.7, 0.5, 0.7), -4.4, -0.2, -1, 0x3ec6ff)); // bucket
    parts.push(part(new THREE.CylinderGeometry(0.05, 0.05, 3.6, 6), -4.6, -0.9, 0.8, 0x2b6fd6, 0, 0, 0.5)); // hose
    this.merge(parts, this.head);
  }

  private buildSqueegee() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.CylinderGeometry(0.035, 0.035, 1.1, 6), 0, 0.55, 0, 0xd8cdb4));
    parts.push(part(new THREE.BoxGeometry(0.5, 0.08, 0.08), 0, 0.08, 0, 0x2b6fd6));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.sqGeo = geo;
    this.squeegee = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 }));
    this.squeegee.castShadow = false;
    this.group.add(this.squeegee);
    this.sqFall = -1;
  }

  private spawnWatchers() {
    const peds: any = (this.game as any).pedestrians;
    if (peds?.spawnAt) {
      try {
        for (const [x, z] of WATCH_SPOTS) {
          const yaw = Math.atan2(CX - x, LIFT_Z - z);
          const p = peds.spawnAt(x, z, yaw, 'casual', (q: any) => { q.speed = 1; });
          if (p) {
            this.sharedPeds.push(p);
            if (peds.goTo) peds.goTo(p, x, z, (q: any) => peds.beh?.setAct?.(q, 'watch', 30, yaw), 1.2);
          }
        }
      } catch { /* fall through to locals below */ }
    }
    if (this.sharedPeds.length > 0) return;
    for (let i = 0; i < WATCH_SPOTS.length; i++) {
      try {
        const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
        m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.11));
        m.object.position.set(WATCH_SPOTS[i][0], 0, WATCH_SPOTS[i][1]);
        m.object.rotation.y = Math.atan2(CX - WATCH_SPOTS[i][0], LIFT_Z - WATCH_SPOTS[i][1]);
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.group.add(m.object);
        this.localPeds.push(m);
      } catch { /* watchers are decorative */ }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private setPaneClean(i: number, clean: boolean) {
    const m = this.paneMats[i];
    if (!m) return;
    if (clean) { m.color.set(0x9fdcff); m.roughness = 0.15; m.emissive.set(0x1a5a7a); m.emissiveIntensity = 0.6; }
    else { m.color.set(0x6b5a33); m.roughness = 0.9; m.emissive.set(0x000000); m.emissiveIntensity = 0; }
  }

  private markWindow() {
    if (this.idx >= WINDOWS.length) { this.ring.setVisible(false); return; }
    this.ring.set(WINDOWS[this.idx][0], 0.06, LIFT_Z, 3);
    this.ring.setVisible(true);
    this.blip.x = WINDOWS[this.idx][0];
    this.blip.z = LIFT_Z;
  }

  private start() {
    if (this.state === 'active' || this.cooldown > 0 || this.game.player.vehicle) return;
    if (!this.hoursOpen()) { this.game.hud.toast('CREW PARKED', `Window cleaner runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.state = 'active';
    this.idx = 0; this.strokes = 0; this.timeLeft = DURATION;
    this.sway = 0; this.swayV = 0; this.swayMid = false; this.pollT = 0;
    this.wipeAnim = 0; this.sqFall = -1; this.sqY = 0;
    for (let i = 0; i < WINDOWS.length; i++) this.setPaneClean(i, false);
    this.markWindow();
    this.game.bus.emit('mission', { kind: 'start', id: 'window-cleaner-job', text: 'Clean 5 windows on the bucket lift' });
    this.game.hud.toast('WINDOW CLEANER SHIFT', 'Wipe in short strokes - steady the platform when it sways');
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'window cleaner shift' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'window-cleaner-job' });
      this.game.hud.toast('SHIFT DONE', `All 5 windows clean - bonus +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'window-cleaner-job' });
      this.game.hud.toast('SHIFT OVER', why || 'Out of time - the panes stay dirty');
      for (let i = this.idx; i < WINDOWS.length; i++) this.setPaneClean(i, false);
    }
    this.ring.setVisible(false);
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private dropSqueegee() {
    this.sqFall = 0;
    this.sqY = Math.max(1, this.head.position.y - 0.2);
    this.timeLeft = Math.max(0, this.timeLeft - DROP_S);
    this.swayV *= 0.4;
    this.game.hud.toast('SQUEEGEE DROPPED', `-${DROP_S} seconds - pick it up`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.timeLeft <= 0) this.finish(false, 'Dropped the squeegee with no time left');
  }

  private wipe() {
    if (this.state !== 'active' || this.sqFall !== -1) return;
    if (Math.abs(this.sway) >= DROP_SWAY) { this.dropSqueegee(); return; }
    this.strokes++;
    this.wipeAnim = 0.35;
    this.swayV += (this.sway >= 0 ? 1 : -1) * (0.45 + Math.random() * 0.25) + (Math.random() < 0.5 ? 0.12 : -0.12);
    this.sway += 0.06;
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
    if (this.strokes >= STROKES) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'window cleaned' });
      this.game.hud.toast(`WINDOW ${this.idx + 1}/5 CLEAN`, `+${PAY.job} dollars`);
      this.setPaneClean(this.idx, true);
      this.strokes = 0;
      this.idx++;
      if (this.idx >= WINDOWS.length) this.finish(true);
      else this.markWindow();
    }
  }

  private steady() {
    if (this.state !== 'active') return;
    this.sway *= 0.5;
    this.swayV *= 0.3;
    this.swayMid = false;
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
  }

  private pickup() {
    if (this.sqFall !== 0) return;
    this.sqFall = -1;
    this.game.hud.toast('SQUEEGEE BACK', 'Short strokes now');
  }

  private updateWatchers(dt: number) {
    for (const m of this.localPeds) { try { m.update(dt); } catch { /* not ready */ } }
    if (!this.sharedPeds.length) return;
    const peds: any = (this.game as any).pedestrians;
    if (!peds?.goTo) return;
    for (let i = 0; i < this.sharedPeds.length && i < WATCH_SPOTS.length; i++) {
      const p = this.sharedPeds[i];
      if (!p?.position) continue;
      const dx = p.position.x - WATCH_SPOTS[i][0], dz = p.position.z - WATCH_SPOTS[i][1];
      if (dx * dx + dz * dz > 16) {
        try { peds.goTo(p, WATCH_SPOTS[i][0], WATCH_SPOTS[i][1], (q: any) => peds.beh?.setAct?.(q, 'watch', 30, Math.atan2(CX - WATCH_SPOTS[i][0], LIFT_Z - WATCH_SPOTS[i][1])), 1.2); } catch { /* decorative */ }
      }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Shift over');
      this.setHud('');
      return;
    }
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = near || this.state === 'active';
    if (!this.group.visible) return;
    if (this.state === 'active') {
      const d = Math.min(dt, 0.05);
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
      // G2 pendulum: kicks from wipes push it, wind nudges, damping settles it.
      this.swayV += (-this.sway * 2.1 - this.swayV * 0.28 + Math.sin(this.game.time * 0.9) * 0.24 + Math.sin(this.game.time * 2.7) * 0.06) * d;
      this.sway += this.swayV * d;
      if (Math.abs(this.sway) > 1) this.sway = Math.sign(this.sway);
      this.pollT -= dt;
      if (this.pollT <= 0) { this.pollT = 1; this.swayMid = Math.abs(this.sway) >= DROP_SWAY; }
      const targetY = WINDOWS[this.idx][1] - 1.4;
      this.head.position.y += (targetY - this.head.position.y) * Math.min(1, dt * 1.2);
      this.head.rotation.z = -this.sway * 0.3;
      this.head.rotation.x = this.sway * 0.06 + Math.sin(this.game.time * 1.1) * 0.02;
      if (this.wipeAnim > 0) this.wipeAnim -= dt;
      if (this.sqFall === -1 && this.squeegee) {
        this.squeegee.position.set(this.head.position.x - 4.9, this.head.position.y - 0.2 + (this.wipeAnim > 0 ? Math.sin(this.game.time * 30) * 0.08 : 0), this.head.position.z - 1.4);
        this.squeegee.rotation.z = 0;
      } else if (this.squeegee) {
        if (this.sqFall === 0) {
          this.sqY -= dt * 9;
          if (this.sqY <= 0.2) { this.sqY = 0.2; this.squeegee.position.set(2.5, this.sqY, LIFT_Z - CZ + 1.5); this.squeegee.rotation.z = Math.PI / 2; }
          else this.squeegee.position.set(2.5, this.sqY, LIFT_Z - CZ + 1.5);
        }
      }
      this.updateWatchers(dt);
      this.game.frameBlips.push(this.blip);
      const secs = Math.ceil(this.timeLeft);
      this.setHud(`WINDOW ${Math.min(this.idx + 1, WINDOWS.length)}/5 - stroke ${this.strokes + 1}/${STROKES} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left${this.sqFall === 0 ? ' - SQUEEGEE ON THE GROUND' : Math.abs(this.sway) >= STEADY_SWAY ? ' - SWAYING! STEADY IT' : Math.abs(this.sway) >= DROP_SWAY ? ' - RISKY SWAY: WIPE MAY DROP' : ''}`);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - LIFT_Z) < LIFT_R) {
        if (this.sqFall === 0) {
          inter.offer({ id: 'window-cleaner-pickup', x: CX + 2.5, y: 1, z: LIFT_Z + 1.5, r: 4, priority: 9, label: 'Pick up the squeegee', act: () => this.pickup() });
        } else if (Math.abs(this.sway) >= STEADY_SWAY) {
          inter.offer({ id: 'window-cleaner-steady', x: CX, y: 1, z: LIFT_Z, r: LIFT_R, priority: 9, label: 'Steady the platform', act: () => this.steady() });
        } else {
          inter.offer({ id: 'window-cleaner-wipe', x: CX, y: 1, z: LIFT_Z, r: LIFT_R, priority: 8, label: `Wipe window ${this.idx + 1}/5 - stroke ${this.strokes + 1}/${STROKES}${Math.abs(this.sway) >= DROP_SWAY ? ' (risky sway - may drop!)' : ''}`, act: () => this.wipe() });
        }
      }
      return;
    }

    // idle
    this.head.position.y += (2.4 - this.head.position.y) * Math.min(1, dt * 1.2);
    this.head.rotation.z *= 0.9;
    if (this.squeegee && this.sqFall === -1) this.squeegee.position.set(this.head.position.x - 4.9, this.head.position.y - 0.2, this.head.position.z - 1.4);
    this.updateWatchers(dt);
    const inter = (this.game as any).interact;
    if (!this.hoursOpen()) {
      if (Math.hypot(p.x - CX, p.z - CZ) < 8) this.setHud(`WINDOW CLEANER ${OPEN_H}:00-${CLOSE_H}:00 - lift parked`);
      else this.setHud('');
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - LIFT_Z) < 5) {
        inter.offer({ id: 'window-cleaner-closed', x: CX, y: 1, z: LIFT_Z, r: 5, priority: 3, label: `Window cleaner ${OPEN_H}:00-${CLOSE_H}:00`, act: () => this.game.hud.toast('CREW PARKED', `Window cleaner runs ${OPEN_H}:00-${CLOSE_H}:00`) });
      }
      return;
    }
    this.setHud(this.cooldown > 0 ? `WINDOW CLEANER - next shift in ${Math.ceil(this.cooldown)}s` : `WINDOW CLEANER - 5 windows, each ${PAY.job} dollars, finish pays ${PAY.gig} dollars`);
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - LIFT_Z) < 5) {
      inter.offer({ id: 'window-cleaner-start', x: CX, y: 1, z: LIFT_Z, r: 5, priority: 8, label: `Start the window shift - 5 windows, ${PAY.gig} dollars`, act: () => this.start() });
    }
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.group.visible = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    for (const m of this.paneMats) m.dispose();
    if (this.sqGeo) this.sqGeo.dispose();
    this.localPeds.length = 0;
    this.sharedPeds.length = 0;
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).windowCleanerJob;
  }
}
