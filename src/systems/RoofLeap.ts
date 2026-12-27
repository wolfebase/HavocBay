import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import RAPIER from '@dimforge/rapier3d-compat';
import { PAY } from './Bank';

const CX = 315, CZ = 180; // 18 m west and 16 m south of the old (333, 164): x 13 m off the x = 328 road, z 16 m off the z = 164 road
const NEAR = 300;
const RUN_S = 240;
const OPEN_H = 12, CLOSE_H = 19;
const GUST_MIN = 0.45;

interface Pad { x: number; y: number; z: number; }

export class RoofLeap implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private pads: Pad[] = [];
  private rings: InstHandle[] = [];
  private startRing: InstHandle | null = null;
  private gustArrow: InstHandle | null = null;
  private colliders: { remove: () => void }[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ff9d2e', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private landed = 0;
  private gust = 0.3;
  private prevGust = 0.3;
  private gustRising = false;
  private acc = 0;
  private leap: { fx: number; fy: number; fz: number; tx: number; ty: number; tz: number; t: number; dur: number; ok: boolean; fromPad: number } | null = null;
  private climbPad = -1;
  private best = 0;

  constructor(private game: Game) {
    (game as any).roofLeap = this;
    this.group.name = 'roof-leap';
    this.game.gfx.scene.add(this.group);
    this.pickPads();
    this.build();
    this.tryLoadBest();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private tryLoadBest() {
    try { this.best = Number(localStorage.getItem('havocbay-roofleap-best')) || 0; } catch { /* first run */ }
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private pickPads() {
    const city: any = (this.game as any).city;
    const src: any[] = Array.isArray(city?.buildings) ? city.buildings : [];
    const cands: Pad[] = [];
    for (const b of src) {
      if (!b || typeof b.x !== 'number' || typeof b.z !== 'number' || typeof b.h !== 'number') continue;
      const dx = b.x - CX, dz = b.z - CZ;
      if (dx * dx + dz * dz > 70 * 70) continue;
      if ((b.w ?? 0) < 8 || (b.d ?? 0) < 8 || b.h < 6 || b.h > 28) continue;
      cands.push({ x: b.x, y: b.h + 0.18, z: b.z });
    }
    cands.sort((a, b) => (a.x - CX) ** 2 + (a.z - CZ) ** 2 - ((b.x - CX) ** 2 + (b.z - CZ) ** 2));
    for (const c of cands) {
      if (this.pads.length >= 4) break;
      if (this.pads.some((p) => (p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 15 * 15)) continue;
      this.pads.push(c);
    }
    if (this.pads.length < 4) {
      this.pads = [
        { x: CX - 6, y: 10, z: CZ - 24 },
        { x: CX + 18, y: 12, z: CZ - 38 },
        { x: CX + 42, y: 14, z: CZ - 22 },
        { x: CX + 38, y: 11, z: CZ + 22 },
      ];
    }
  }

  private build() {
    const slabParts: THREE.BufferGeometry[] = [];
    const trimParts: THREE.BufferGeometry[] = [];
    for (const p of this.pads) {
      const slab = new THREE.BoxGeometry(6, 0.4, 6).toNonIndexed();
      slab.translate(p.x, p.y + 0.2, p.z);
      slabParts.push(slab);
      for (const [sx, sz] of [[-2.9, -2.9], [2.9, -2.9], [-2.9, 2.9], [2.9, 2.9]] as const) {
        const post = new THREE.BoxGeometry(0.35, 1.1, 0.35).toNonIndexed();
        post.translate(p.x + sx, p.y + 0.95, p.z + sz);
        trimParts.push(post);
      }
      this.rings.push(inst.add('ring', { x: p.x, y: p.y + 0.45, z: p.z, scale: 2.6, color: 0xff9d2e, owner: this.group }));
      try {
        const col = this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(3, 0.2, 3).setTranslation(p.x, p.y + 0.4, p.z));
        this.colliders.push({ remove: () => this.game.world.removeCollider(col, false) });
      } catch { /* physics optional: landing still teleports */ }
    }
    const slabGeo = mergeGeometries(slabParts, false);
    slabParts.forEach((g) => g.dispose());
    if (slabGeo) {
      const mesh = new THREE.Mesh(slabGeo, mats.std({ color: 0x6b7280, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const trimGeo = mergeGeometries(trimParts, false);
    trimParts.forEach((g) => g.dispose());
    if (trimGeo) {
      const mesh = new THREE.Mesh(trimGeo, mats.basic({ color: 0xff9d2e }));
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.startRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.gustArrow = inst.add('arrow', { x: CX, y: 5, z: CZ, scale: 1.4, color: 0xff9d2e, owner: this.group });
    props.add(this.group, 'lamp', { x: CX + 4.5, z: CZ + 1.5 });
    props.add(this.group, 'crates', { x: CX - 5, z: CZ + 2.5, rotY: 0.3 });
    props.add(this.group, 'crates', { x: CX - 4.5, z: CZ - 4.5, rotY: -0.2 });
    props.add(this.group, 'neon', { x: CX - 1, y: 4.2, z: CZ + 5.5, rotY: Math.PI, text: 'LEAP', color: 0xff9d2e });
    if (this.pads[0]) props.add(this.group, 'crates', { x: this.pads[0].x - 2.2, y: this.pads[0].y + 0.4, z: this.pads[0].z + 2.2, rotY: 0.4 });
  }

  private start() {
    if (this.running || this.disposed || this.game.dead || this.game.player.vehicle) return;
    if (!this.inHours()) { this.game.hud.toast('ROOF LEAP CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.running = true;
    this.timeLeft = RUN_S;
    this.landed = 0;
    this.climbPad = -1;
    this.game.bus.emit('mission', { kind: 'start', id: 'roof-leap', text: 'Leap 4 roofs on rising gusts' });
    this.game.hud.toast('ROOF LEAP', 'Leap on a RISING gust only - lulls drop you');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  private stop(pass: boolean) {
    if (!this.running) return;
    this.running = false;
    this.leap = null;
    this.climbPad = -1;
    if (pass) this.game.bus.emit('mission', { kind: 'pass', id: 'roof-leap' });
    else this.game.bus.emit('mission', { kind: 'fail', id: 'roof-leap' });
    this.setHud('');
  }

  busy(): boolean { return this.running; }

  private doLeap() {
    if (!this.running || this.leap || this.disposed) return;
    const target = this.pads[this.landed];
    if (!target) return;
    const p = this.game.player.position;
    const fromPad = this.landed > 0 ? this.landed - 1 : -1;
    const ok = this.gustRising && this.gust >= GUST_MIN;
    if (ok) {
      this.leap = { fx: p.x, fy: p.y, fz: p.z, tx: target.x, ty: target.y + 0.4, tz: target.z, t: 0, dur: 1.4, ok: true, fromPad };
    } else {
      const gy = fromPad >= 0 ? 0 : 0;
      this.leap = { fx: p.x, fy: p.y, fz: p.z, tx: fromPad >= 0 ? this.pads[fromPad].x + 7 : CX, ty: gy, tz: fromPad >= 0 ? this.pads[fromPad].z + 7 : CZ, t: 0, dur: 0.9, ok: false, fromPad };
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('LULL!', 'The gust died - 10 seconds gone');
    }
    this.sound(ok ? '/assets/audio/kenney-digital-audio/whoosh_001.ogg' : '/assets/audio/kenney-impact-sounds/impactMetal_001.ogg', 0.45);
  }

  private finishLeap() {
    const l = this.leap; if (!l) return;
    this.leap = null;
    const pl = this.game.player;
    if (l.ok) {
      pl.position.set(l.tx, l.ty, l.tz);
      this.landed++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'roof leap gust' });
      this.game.hud.toast('GUST LEAP!', `+${PAY.job} dollars - roof ${this.landed} of 4`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
      if (this.landed >= this.pads.length) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'all four roof leaps' });
        this.game.hud.toast('ALL FOUR ROOFS', `+${PAY.gig} dollars bonus`);
        if (this.landed > this.best) { this.best = this.landed; try { localStorage.setItem('havocbay-roofleap-best', String(this.best)); } catch { /* private mode */ } }
        this.stop(true);
        return;
      }
    } else {
      pl.position.set(l.tx, 0, l.tz);
      if (l.fromPad >= 0) this.climbPad = l.fromPad;
    }
    try { pl.body.setTranslation({ x: pl.position.x, y: pl.position.y + 0.9, z: pl.position.z }, true); } catch { /* re-enable below */ }
    try { pl.body.setEnabled(true); } catch { /* ignore */ }
    pl.velocity.set(0, 0, 0);
  }

  private climbBack() {
    if (this.climbPad < 0 || this.disposed) return;
    const p = this.pads[this.climbPad];
    this.climbPad = -1;
    const pl = this.game.player;
    pl.position.set(p.x, p.y + 0.4, p.z);
    try { pl.body.setTranslation({ x: p.x, y: p.y + 1.3, z: p.z }, true); } catch { /* ignore */ }
    try { pl.body.setEnabled(true); } catch { /* ignore */ }
    pl.velocity.set(0, 0, 0);
    this.game.hud.toast('BACK ON THE ROOF', 'Wait for the next rising gust');
  }

  private sound(path: string, volume: number) {
    (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, 2, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);

    this.acc += d;
    if (this.acc >= 1) {
      this.acc = 0;
      this.prevGust = this.gust;
      const t = this.game.time;
      let g = 0.5 + 0.5 * Math.sin(t * 0.31) * Math.sin(t * 0.83 + 1.7);
      const wx: any = (this.game as any).weather;
      const wlen = wx?.wind ? Math.hypot(wx.wind.x, wx.wind.z) : 0;
      if (wlen > 0) g = Math.max(g * 0.6, Math.min(1, wlen / 12));
      this.gust = g;
      this.gustRising = this.gust > this.prevGust + 0.02;
      if (this.gustArrow) {
        this.gustArrow.set(CX, 5, CZ, 0.8 + this.gust * 1.2);
        this.gustArrow.setColor(this.gustRising && this.gust >= GUST_MIN ? 0x3cdc5a : this.gustRising ? 0xffd23f : 0xff5533);
      }
    }

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const near = (x: number, z: number, r: number) => (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;

    if (this.leap) {
      const l = this.leap;
      l.t += d / l.dur;
      const u = Math.min(1, l.t);
      const arc = l.ok ? Math.sin(u * Math.PI) * (3 + this.gust * 2.5) : Math.sin(u * Math.PI) * 1.2;
      const x = l.fx + (l.tx - l.fx) * u;
      const y = Math.max(0.4, l.fy + (l.ty - l.fy) * u + arc);
      const z = l.fz + (l.tz - l.fz) * u;
      this.game.player.position.set(x, y, z);
      this.game.player.facing = Math.atan2(l.tx - l.fx, l.tz - l.fz);
      try { this.game.player.body.setTranslation({ x, y: y + 0.9, z }, true); } catch { /* ignore */ }
      this.setHud(l.ok ? 'GUST LEAP!' : 'LULL - FALLING...');
      if (u >= 1) this.finishLeap();
      return;
    }

    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) {
        this.game.hud.toast('TIME UP', `You landed ${this.landed} of 4 roofs`);
        this.stop(false);
        return;
      }
      const target = this.pads[this.landed];
      if (target) {
        this.blip.x = target.x; this.blip.z = target.z;
        this.game.frameBlips.push(this.blip);
        const fromX = this.landed === 0 ? CX : this.pads[this.landed - 1].x;
        const fromZ = this.landed === 0 ? CZ : this.pads[this.landed - 1].z;
        if (onFoot && this.climbPad < 0 && near(fromX, fromZ, 6)) {
          (this.game as any).interact?.offer({
            id: 'roof-leap-go', x: fromX, y: 1, z: fromZ, r: 6, priority: 4,
            label: this.gustRising && this.gust >= GUST_MIN ? `LEAP NOW - rising gust ${Math.round(this.gust * 100)}%` : `Leap roof ${this.landed + 1} - wait for a rising gust (${Math.round(this.gust * 100)}%)`,
            act: () => this.doLeap(),
          });
        } else if (onFoot && this.climbPad >= 0 && near(this.pads[this.climbPad].x + 7, this.pads[this.climbPad].z + 7, 6)) {
          (this.game as any).interact?.offer({
            id: 'roof-leap-climb', x: this.pads[this.climbPad].x + 7, y: 1, z: this.pads[this.climbPad].z + 7, r: 6, priority: 4,
            label: 'Climb back to the roof', act: () => this.climbBack(),
          });
        }
      }
      const state = this.gustRising ? (this.gust >= GUST_MIN ? 'RISING - LEAP!' : 'rising...') : 'LULL - wait';
      this.setHud(`ROOF LEAP ${this.landed}/4 - ${Math.ceil(this.timeLeft)}s - gust ${Math.round(this.gust * 100)}% ${state}`);
    } else {
      this.setHud('');
      if (onFoot && this.inHours() && near(CX, CZ, 6)) {
        (this.game as any).interact?.offer({
          id: 'roof-leap-start', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: `Start Roof Leap - 4 roofs, ${Math.round(RUN_S / 60)} minutes`,
          act: () => this.start(),
        });
      }
      if (this.inHours()) { this.blip.x = CX; this.blip.z = CZ; this.game.frameBlips.push(this.blip); }
    }
  }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      gust: Math.round(this.gust * 100),
      rising: this.gustRising,
      landed: this.landed,
      pads: this.pads.length,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      best: this.best,
      hours: this.inHours(),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.leap = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    for (const r of this.rings) r.remove();
    this.startRing?.remove();
    this.gustArrow?.remove();
    for (const c of this.colliders) { try { c.remove(); } catch { /* already gone */ } }
    this.colliders.length = 0;
    this.hud?.remove();
    delete (this.game as any).roofLeap;
  }
}
