import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 386, CZ = 26;
const FY = 0.18;
const WALL_Z = CZ - 6 + 0.35;
const PED_Z = WALL_Z + 1.4;
const DESK = { x: CX + 8.2, z: CZ - 3.2 };
const NEAR = 260;
const SHIFT_TIME = 180;
const COUNT = 5;

const ROUTES: { name: string; x: number; color: number }[] = [
  { name: 'RED', x: CX - 6.3, color: 0xff5544 },
  { name: 'GREEN', x: CX - 2.1, color: 0x33cc88 },
  { name: 'BLUE', x: CX + 2.1, color: 0x3399ff },
  { name: 'GOLD', x: CX + 6.3, color: 0xffcc33 },
  { name: 'CENTRE', x: CX, color: 0xffffff },
];

type ClimberState = 'wait' | 'climb' | 'slip' | 'done';
interface Climber { model: CharacterModel | null; state: ClimberState; progress: number; slipT: number; slipped: boolean; female: boolean; }

function tinted(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(hex);
  const n = g.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class ClimbingWallCoach implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private rings: InstHandle[] = [];
  private deskRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffcc33', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private index = 0;
  private timeLeft = 0;
  private slipsCaught = 0;
  private shifts = 0;
  private bestLeft = 0;
  private climbers: Climber[] = [];
  private pedsBuilt = false;

  constructor(private game: Game) {
    (game as any).climbingWallCoach = this;
    this.group.name = 'climbing-wall-coach';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.load();
    this.build();
    for (let i = 0; i < COUNT; i++) this.rings.push(inst.add('ring', { x: ROUTES[i].x, y: FY + 0.06, z: PED_Z, scale: 1.4, color: ROUTES[i].color, owner: this.group, visible: false }));
    this.deskRing = inst.add('ring', { x: DESK.x, y: FY + 0.06, z: DESK.z, scale: 2.2, color: 0xffcc33, owner: this.group, visible: false });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD is a nicety */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.live) this.endShift(false, 'you went down'); });
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d);
      g.translate(x, y, z);
      parts.push(tinted(g, hex));
    };
    box(CX - 4, FY + 0.45, CZ - 2.6, 3.2, 0.08, 1.2, 0x7a5a38);
    for (const dx of [-1.4, 1.4]) for (const dz of [-0.45, 0.45]) box(CX - 4 + dx, FY + 0.22, CZ - 2.6 + dz, 0.09, 0.85, 0.09, 0x46331e);
    box(CX - 4.9, FY + 0.55, CZ - 2.6, 0.3, 0.3, 0.3, 0xf4f2e8);
    box(CX - 3.1, FY + 0.55, CZ - 2.6, 0.3, 0.3, 0.3, 0xffffff);
    box(CX + 1.2, FY + 0.5, CZ - 2.4, 1.6, 0.06, 0.5, 0x2a2e34);
    box(CX + 1.2, FY + 0.55, CZ - 2.4, 0.5, 0.1, 0.4, 0xffcc33);
    box(CX - 4, FY + 1.7, CZ - 3.4, 4.4, 1.0, 0.1, 0x22262c);
    box(CX - 4, FY + 1.25, CZ - 3.4, 4.4, 0.08, 0.12, 0xffcc33);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private buildPeds() {
    if (this.pedsBuilt) return;
    this.pedsBuilt = true;
    for (let i = 0; i < COUNT; i++) {
      const female = i % 2 === 1;
      const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', female, () => 0.2 + i * 0.13));
      m.object.position.set(ROUTES[i].x, FY, PED_Z);
      m.object.rotation.y = Math.PI;
      m.object.visible = false;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.climbers.push({ model: m, state: 'wait', progress: 0, slipT: 0, slipped: false, female });
    }
  }

  private wallBusy(): boolean {
    try {
      const d = (this.game as any).climbingWall?.debug?.();
      return d?.climbing === true || d?.belaying === true;
    } catch { return false; }
  }

  private startShift() {
    if (this.live || this.game.dead || this.game.player.vehicle) return;
    if (this.wallBusy()) { this.game.hud.toast('WALL BUSY', 'A climb or belay shift is already running'); return; }
    this.buildPeds();
    this.live = true; this.index = 0; this.timeLeft = SHIFT_TIME; this.slipsCaught = 0;
    for (const c of this.climbers) { c.state = 'wait'; c.progress = 0; c.slipT = 0; c.slipped = false; if (c.model) c.model.object.visible = true; }
    this.game.bus.emit('mission', { kind: 'start', id: 'climbing-wall-coach', text: 'Coach shift: belay 5 climbers up 5 routes' });
    this.game.hud.toast('COACH SHIFT', `Belay 5 climbers in 3 minutes - finish pays ${PAY.gig} dollars`);
    this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.45);
  }

  private completeBelay() {
    const c = this.climbers[this.index];
    if (!this.live || !c || c.state !== 'wait') return;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'coach belay' });
    this.raiseStamina(this.index + 1);
    this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.55);
    const anySlip = this.climbers.some((k) => k.slipped);
    const slip = !c.slipped && (Math.random() < 0.3 || (this.index === 2 && !anySlip));
    c.progress = 0;
    if (slip) {
      c.state = 'slip'; c.slipT = 10; c.slipped = true;
      this.game.hud.toast('SLIP!', 'Climber is falling - catch them now');
    } else {
      c.state = 'climb';
    }
  }

  private catchSlip() {
    const c = this.climbers[this.index];
    if (!this.live || !c || c.state !== 'slip') return;
    this.slipsCaught++;
    this.game.hud.toast('CAUGHT!', 'Rope saved the climber - carry on');
    this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    c.state = 'climb'; c.progress = 0;
  }

  private advance() {
    const c = this.climbers[this.index];
    if (c) c.state = 'done';
    this.index++;
    if (this.index >= COUNT) this.endShift(true, 'all five topped out');
  }

  private endShift(win: boolean, why: string) {
    if (!this.live) return;
    this.live = false;
    for (const c of this.climbers) if (c.model) c.model.object.visible = false;
    for (const r of this.rings) r.setVisible(false);
    this.deskRing.setVisible(false);
    if (win) {
      this.shifts++;
      if (this.timeLeft > this.bestLeft) this.bestLeft = Math.round(this.timeLeft);
      this.save();
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'coach shift complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'climbing-wall-coach', text: `Coach shift - ${this.slipsCaught} slip${this.slipsCaught === 1 ? '' : 's'} caught` });
      this.game.hud.toast('SHIFT COMPLETE', `5/5 belayed, ${this.slipsCaught} catch${this.slipsCaught === 1 ? '' : 'es'} - +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'climbing-wall-coach', text: why });
      this.game.hud.toast('SHIFT OVER', `${why} - ${this.index}/5 belayed`);
    }
    this.setHud('');
  }

  private raiseStamina(n: number) {
    const s = (this.game as any).skills;
    const before = typeof s?.stamina === 'number' ? s.stamina : -1;
    let raised = false;
    try {
      if (typeof s?.gain === 'function') { s.gain('stamina', 1); raised = true; }
      else if (typeof s?.addSkill === 'function') { s.addSkill('stamina', 1); raised = true; }
      else if (typeof s?.add === 'function') { s.add('stamina', 1); raised = true; }
    } catch { raised = false; }
    if (raised && typeof s?.stamina === 'number' && s.stamina !== before) this.game.hud.toast('STAMINA UP', `Climber ${n}/5 - stamina ${before} to ${s.stamina}`);
    else this.game.hud.toast('STAMINA UP', `Climber ${n}/5 belayed - +${PAY.petty} dollars, stamina rising`);
  }

  busy(): boolean { return this.live; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = near || this.live;
    if (!near && !this.live) return;
    const p = this.game.player.position;
    if (this.live) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.endShift(false, 'time up'); return; }
      if (this.game.dead || this.game.player.vehicle || Math.hypot(p.x - CX, p.z - CZ) > 90) {
        this.endShift(false, this.game.player.vehicle ? 'you got in a car' : 'you left the wall'); return;
      }
      const c = this.climbers[this.index];
      const r = ROUTES[this.index];
      if (c) {
        if (c.state === 'climb') {
          c.progress += dt / 1.4;
          if (c.progress >= 1) { c.progress = 1; this.advance(); }
        } else if (c.state === 'slip') {
          c.slipT -= dt;
          if (c.slipT <= 0) {
            this.timeLeft = Math.max(1, this.timeLeft - 10);
            c.state = 'wait'; c.progress = 0;
            this.game.hud.toast('SLIP MISSED', '10 seconds lost - belay them again');
          }
        }
      }
      if (!this.live) return;
      if (Math.hypot(cam.x - CX, cam.z - CZ) < 150) this.updatePeds(dt);
      if (c) {
        this.blip.x = r.x; this.blip.z = PED_Z; this.blip.color = '#ffcc33'; this.blip.size = 10;
        this.game.frameBlips.push(this.blip);
        const pulse = 1.4 + Math.sin(this.game.time * 5) * 0.15;
        for (let i = 0; i < this.rings.length; i++) {
          this.rings[i].set(ROUTES[i].x, FY + 0.06, PED_Z, i === this.index ? pulse : 1.1);
          this.rings[i].setColor(i < this.index ? 0x3cdc5a : i === this.index ? 0xffcc33 : ROUTES[i].color);
          this.rings[i].setVisible(true);
        }
        const d2 = (p.x - r.x) ** 2 + (p.z - PED_Z) ** 2;
        if (!this.game.dead && !this.game.player.vehicle && d2 < 20.25) {
          if (c.state === 'wait') {
            (this.game as any).interact?.offer({
              id: 'climbing-coach-belay', x: r.x, y: 1.2, z: PED_Z, r: 4.5, priority: 6, hold: 2,
              label: `Belay climber ${this.index + 1}/5 up ${r.name} - hold to work, +${PAY.petty} dollars`,
              act: () => this.completeBelay(),
            });
          } else if (c.state === 'slip') {
            (this.game as any).interact?.offer({
              id: 'climbing-coach-catch', x: r.x, y: 1.2, z: PED_Z, r: 4.5, priority: 7, hold: 1,
              label: `Catch climber ${this.index + 1} - slip! hold now, ${Math.ceil(c.slipT)} s left`,
              act: () => this.catchSlip(),
            });
          }
        }
        const m = Math.floor(Math.max(0, this.timeLeft) / 60), s = Math.floor(Math.max(0, this.timeLeft) % 60);
        const slipTxt = c.state === 'slip' ? ` - SLIP! ${Math.ceil(c.slipT)} s` : '';
        this.setHud(`COACH SHIFT ${Math.min(COUNT, this.index + 1)}/5 ${r.name}${slipTxt} - ${m}:${String(s).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - r.x, p.z - PED_Z))} m to climber`);
        return;
      }
    }
    for (const ring of this.rings) ring.setVisible(false);
    const pulse = 2.2 + Math.sin(this.game.time * 3) * 0.3;
    this.deskRing.set(DESK.x, FY + 0.06, DESK.z, pulse);
    this.deskRing.setVisible(near && Math.hypot(p.x - CX, p.z - CZ) < 40);
    if (!this.game.dead && !this.game.player.vehicle && (p.x - DESK.x) ** 2 + (p.z - DESK.z) ** 2 < 16) {
      (this.game as any).interact?.offer({
        id: 'climbing-coach-start', x: DESK.x, y: 1, z: DESK.z, r: 4, priority: 5,
        label: `Start coach shift - belay 5 climbers, 3 minutes, finish pays ${PAY.gig} dollars`,
        act: () => this.startShift(),
      });
    }
    this.setHud('');
  }

  private updatePeds(dt: number) {
    for (let i = 0; i < this.climbers.length; i++) {
      const c = this.climbers[i];
      if (!c.model) continue;
      const m = c.model;
      if (c.state === 'done') m.object.position.set(ROUTES[i].x, FY + 5.2, PED_Z);
      else if (c.state === 'climb') m.object.position.set(ROUTES[i].x, FY + c.progress * 5.2, PED_Z);
      else if (c.state === 'slip') m.object.position.set(ROUTES[i].x, FY + 1.2 + Math.sin(this.game.time * 7 + i) * 0.15, PED_Z);
      else m.object.position.set(ROUTES[i].x, FY, PED_Z);
      try { m.update(dt); } catch { /* model not ready yet */ }
    }
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible, live: this.live, index: this.index,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), slipsCaught: this.slipsCaught,
      shifts: this.shifts, bestLeft: this.bestLeft, climbers: this.climbers.length, x: CX, z: CZ,
    };
  }

  private play(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* no audio */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private load() {
    try { const s = JSON.parse(localStorage.getItem('havocbay-climbing-wall-coach') ?? '{}'); this.shifts = Number(s.shifts) || 0; this.bestLeft = Number(s.bestLeft) || 0; } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-climbing-wall-coach', JSON.stringify({ shifts: this.shifts, bestLeft: this.bestLeft })); } catch { /* private mode */ }
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    for (const c of this.climbers) if (c.model) this.group.remove(c.model.object);
    this.climbers = [];
    for (const r of this.rings) r.remove();
    this.rings = [];
    this.deskRing?.remove();
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const mm = o as THREE.Mesh; if (mm.isMesh) mm.geometry.dispose(); });
    delete (this.game as any).climbingWallCoach;
  }
}
