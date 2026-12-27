import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 289, CZ = 384; // park (beach) north of the fountain, open ground
const NEAR = 300;
const VIEW = 13, HALF = 0.55;
const RUN_TIME = 240;
const START = { x: 313, z: 384 };
const WINDOWS = [
  { x: 271, z: 384 }, { x: 283, z: 384 }, { x: 295, z: 384 }, { x: 307, z: 384 },
];
const GUARDS = [
  { x: 271, z: 389, phase: 0.0, speed: 0.85 },
  { x: 283, z: 389, phase: 1.7, speed: 0.72 },
  { x: 295, z: 389, phase: 3.1, speed: 0.95 },
  { x: 307, z: 389, phase: 4.6, speed: 0.8 },
];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _up = new THREE.Vector3(0, 1, 0);
const _eye = new THREE.Vector3();
const _you = new THREE.Vector3();
const _c = new THREE.Color();

function sectorGeo(radius: number, half: number, segs = 14): THREE.BufferGeometry {
  const pos: number[] = [0, 0, 0];
  for (let i = 0; i <= segs; i++) {
    const a = -half + (i / segs) * half * 2;
    pos.push(Math.sin(a) * radius, 0, Math.cos(a) * radius);
  }
  const idx: number[] = [];
  for (let i = 0; i < segs; i++) idx.push(0, i + 1, i + 2);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

interface Guard {
  x: number; z: number; phase: number; speed: number;
  yaw: number; seeing: boolean; lastColor: number;
  model: CharacterModel;
}

export class ShadowWindow implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private guards: Guard[] = [];
  private coneBatch: InstBatch | null = null;
  private windowRings: InstHandle[] = [];
  private startRing: InstHandle;
  private blip: Blip = { x: START.x, z: START.z, color: '#35e0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private hasPeds = false;
  private running = false;
  private timeLeft = 0;
  private next = 0;
  private spottedCd = 0;
  private acc = 0;
  private sweepT = 0;
  private lastColorSeen = -1;

  constructor(private game: Game) {
    (game as any).shadowWindow = this;
    this.group.name = 'shadow-window';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.hasPeds = Array.isArray((game as any).pedestrians?.peds);
    this.build();
    this.startRing = inst.add('ring', { x: START.x, y: 0.05, z: START.z, scale: 2.2, color: 0x35e0ff, owner: this.group });
    for (const w of WINDOWS) {
      this.windowRings.push(inst.add('ring', { x: w.x, y: 0.05, z: w.z, scale: 1.8, color: 0xffd23f, owner: this.group }));
    }
    if (!inst.hasKind('shadow-cone')) {
      inst.defineKind('shadow-cone', sectorGeo(VIEW, HALF), mats.basic({ color: 0x66ff99, transparent: true, opacity: 0.26, depthWrite: false, side: THREE.DoubleSide }), 5);
    }
    this.coneBatch = inst.batch('shadow-cone', GUARDS.length, { owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#7ff2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    props.add(this.group, 'tent', { x: 313, z: 378, rotY: 0.3, color: 0x35e0ff });
    props.add(this.group, 'tent', { x: 285, z: 396, rotY: -0.25, color: 0x2fd8ff });
    props.add(this.group, 'lamp', { x: 283, z: 392, color: 0xffe9a0 });
    props.add(this.group, 'lamp', { x: 307, z: 392, color: 0xffe9a0 });
    props.add(this.group, 'neon', { x: 307, y: 4.2, z: 390, rotY: Math.PI / 2, text: 'SHADOW', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: 289, y: 4.2, z: 392, text: 'SHADOW', color: 0xb030ff });
    props.add(this.group, 'crates', { x: 283, z: 390, rotY: 0.2, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: 299, z: 390, rotY: -0.3, color: 0x2a6fd8 });
    props.add(this.group, 'bench', { x: 289, z: 395, rotY: Math.PI, color: 0x8a5a3a });
    for (let i = 0; i < GUARDS.length; i++) {
      const g = GUARDS[i];
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('police', i % 2 === 1, () => 0.15 + i * 0.13));
      m.object.position.set(g.x, 0, g.z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.guards.push({ x: g.x, z: g.z, phase: g.phase, speed: g.speed, yaw: 0, seeing: false, lastColor: -1, model: m });
    }
  }

  private open() {
    const h = this.game.gfx.timeOfDay;
    return h >= 19 || h < 2;
  }

  busy() { return this.running; }

  start() {
    if (this.running || this.disposed || !this.open() || this.game.player.vehicle || this.game.dead) return;
    this.running = true;
    this.timeLeft = RUN_TIME;
    this.next = 0;
    this.spottedCd = 0;
    this.refreshRings();
    this.game.bus.emit('mission', { kind: 'start', id: 'shadow-window', text: 'Cross 4 windows unseen' });
    this.game.hud.toast('SHADOW WINDOW', 'Cross in the blind spot - cones sweep every few seconds');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.end(false, true); }

  private end(pass: boolean, quiet = false) {
    if (!this.running) return;
    this.running = false;
    this.refreshRings();
    if (pass) this.game.bus.emit('mission', { kind: 'pass', id: 'shadow-window' });
    else if (!quiet) this.game.bus.emit('mission', { kind: 'fail', id: 'shadow-window' });
  }

  private refreshRings() {
    for (let i = 0; i < this.windowRings.length; i++) {
      this.windowRings[i].setColor(i < this.next ? 0x3cdc5a : i === this.next && this.running ? 0x35e0ff : 0xffd23f);
    }
    this.startRing.setVisible(!this.running);
  }

  private inCone(g: Guard, px: number, pz: number, useLos: boolean): boolean {
    const dx = px - g.x, dz = pz - g.z;
    if (dx * dx + dz * dz > VIEW * VIEW) return false;
    const off = Math.atan2(dx, dz) - g.yaw;
    if (Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) >= HALF) return false;
    if (!useLos) return true;
    return los(this.game, _eye.set(g.x, 1.6, g.z), _you.set(px, this.game.player.position.y + 0.6, pz));
  }

  private spotted() {
    if (!this.running || this.spottedCd > 0) return;
    this.spottedCd = 2;
    this.timeLeft -= 10;
    this.game.hud.toast('SPOTTED', 'A guard saw you - 10 seconds lost');
    this.game.wanted.addHeat(8);
    if (this.hasPeds) (this.game as any).pedestrians?.scare?.(this.game.player.position, 20);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
    if (this.timeLeft <= 0) { this.game.hud.toast('OUT OF TIME', 'The courtyard sealed again'); this.end(false); }
  }

  private cross() {
    if (!this.running) return;
    const w = WINDOWS[this.next];
    for (const g of this.guards) if (this.inCone(g, w.x, w.z, false)) { this.spotted(); return; }
    const px = this.game.player.position.x, pz = this.game.player.position.z;
    for (const g of this.guards) if (this.inCone(g, px, pz, false)) { this.spotted(); return; }
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'shadow window crossing' });
    this.game.hud.toast(`WINDOW ${this.next + 1} CLEAN`, `+${PAY.job} dollars - unseen`);
    this.next++;
    this.refreshRings();
    if (this.next >= WINDOWS.length) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'shadow window gig' });
      this.game.hud.toast('ALL FOUR UNSEEN', `+${PAY.gig} dollars gig banked`);
      this.end(true);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.sweepT += d;
    if (this.spottedCd > 0) this.spottedCd -= d;
    const veryNear = dx * dx + dz * dz < 140 * 140;

    for (let i = 0; i < this.guards.length; i++) {
      const g = this.guards[i];
      g.yaw = Math.sin(this.sweepT * g.speed + g.phase) * 1.15;
      g.model.object.rotation.y = g.yaw;
      if (veryNear) g.model.update(d);
      if (this.coneBatch) {
        _q.setFromAxisAngle(_up, g.yaw);
        _m.compose(_p.set(g.x, 0.08, g.z), _q, _s);
        this.coneBatch.setMatrixAt(i, _m);
        const col = g.seeing ? 0xff4433 : 0x66ff99;
        if (col !== g.lastColor) { g.lastColor = col; this.coneBatch.handles[i].setColor(col); }
      }
    }

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (this.running) {
      if (!onFoot) { this.game.hud.toast('ABORTED', 'Stay on foot in the courtyard'); this.end(false); }
      else {
        this.timeLeft -= d;
        this.acc += d;
        if (this.acc >= 1) {
          this.acc = 0;
          for (const g of this.guards) {
            const seen = this.inCone(g, p.x, p.z, true);
            if (seen !== g.seeing) { g.seeing = seen; g.lastColor = -1; }
            if (seen) this.spotted();
          }
        }
        if (this.running) {
          const w = WINDOWS[this.next];
          this.blip.x = w.x; this.blip.z = w.z; this.blip.color = '#35e0ff';
          this.game.frameBlips.push(this.blip);
          if (onFoot && (p.x - w.x) ** 2 + (p.z - w.z) ** 2 < 20.25) {
            (this.game as any).interact?.offer({
              id: 'shadow-window-cross', x: w.x, y: 1, z: w.z, r: 4.5, priority: 3,
              label: `Cross window ${this.next + 1} unseen - ${PAY.job} dollars`,
              act: () => this.cross(),
            });
          }
          this.setHud(`SHADOW ${this.next}/4 - ${Math.max(0, Math.ceil(this.timeLeft))}s left - wait for the blind spot`);
          if (this.timeLeft <= 0) { this.game.hud.toast('OUT OF TIME', 'The courtyard sealed again'); this.end(false); }
        }
      }
    } else {
      for (const g of this.guards) if (g.seeing) { g.seeing = false; g.lastColor = -1; }
      this.blip.x = START.x; this.blip.z = START.z; this.blip.color = '#35e0ff';
      this.game.frameBlips.push(this.blip);
      if (onFoot && (p.x - START.x) ** 2 + (p.z - START.z) ** 2 < 25) {
        if (this.open()) {
          (this.game as any).interact?.offer({
            id: 'shadow-window-start', x: START.x, y: 1, z: START.z, r: 5, priority: 3,
            label: `Start shadow run - ${PAY.job} per window`,
            act: () => this.start(),
          });
          this.setHud('SHADOW WINDOW - 4 windows, 4 minutes, stay out of the cones');
        } else {
          this.setHud('SHADOW WINDOW opens 19:00 - 02:00');
        }
      } else this.setHud('');
    }
  }

  debug() {
    // S1964: this is a stealth-window game, not a shadow diet - verified it
    // has no castShadow lever at all. Shadow state is reported read-only
    // from the one owner, ShadowConsolidated; nothing here toggles shadows.
    let shadow: { dieted?: number; offDist?: number; onDist?: number; nearDist?: number } | null = null;
    try { shadow = this.game.feature<any>('ShadowConsolidated')?.debug?.() ?? null; } catch { /* optional */ }
    return { active: this.running, visible: this.group.visible, windows: this.next, timeLeft: Math.ceil(this.timeLeft), open: this.open(), guards: this.guards.length, hasPedestrians: this.hasPeds, busy: this.running, shadowDelegate: 'ShadowConsolidated', shadowDieted: shadow?.dieted ?? 0, shadowOffDist: shadow?.offDist ?? 350, shadowOnDist: shadow?.onDist ?? 300, shadowNearDist: shadow?.nearDist ?? 60 };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.coneBatch?.dispose();
    this.coneBatch = null;
    for (const h of this.windowRings) h.remove();
    this.windowRings.length = 0;
    this.startRing.remove();
    this.hud?.remove();
    this.hud = null;
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).shadowWindow;
  }
}
