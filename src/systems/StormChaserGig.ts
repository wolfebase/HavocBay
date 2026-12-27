/**
 * S669 - Storm Chaser Gig: chase the edge, not the eye.
 * The Storm Lab (src/world/RoomStormLab.ts, at 451, 41, door 451, 33) runs
 * the gig when it is raining, with a staging mast at (340, -28), on the
 * pavement of street x = 328 (Show spot 340, 2, -13), for when the lab is
 * out of range. Start a 3-minute gig and
 * work 4 storm-edge points in order - hold 1 s at each blipped point for
 * PAY.job, finish all 4 for PAY.score. A 90 s wind clock runs while you
 * travel between points and pauses while you measure: linger and rising
 * wind ends the gig early. Points bias to the edge of the StormChasers
 * funnel when one is near (70-110 m out, never the debris core).
 * One blip, one ring, one beam, one sensor box. Idle and dry: no work.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const STAGE_X = 340, STAGE_Z = -28;           // staging mast, pavement of x = 328 (Show spot 340, 2, -13)
const LAB_X = 451, LAB_Z = 33;               // storm lab door (RoomStormLab CX, CZ-8)
const GIG_TIME = 180, WIND_TIME = 90, POINTS = 4, WORK_HOLD = 1;
const NEAR = 420;                             // camera range for the static kit

export class StormChaserGig implements System {
  static anchor = { x: STAGE_X, z: STAGE_Z, r: 400 }; // covers both the mast and the lab
  private group = new THREE.Group();
  private ring!: InstHandle;
  private beam!: InstHandle;
  private sensor!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: STAGE_X, z: STAGE_Z, color: '#27d8e8', size: 9 };
  private disposed = false;
  private visible = false;
  private active = false;
  private gigLeft = 0;
  private windLeft = WIND_TIME;
  private points: { x: number; z: number }[] = [];
  private idx = 0;
  private originX = STAGE_X;
  private originZ = STAGE_Z;
  private done = 0;
  private best = 0;

  constructor(private game: Game) {
    (game as any).stormChaserGig = this;
    this.group.name = 'storm-chaser-gig';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: STAGE_X, y: 0.08, z: STAGE_Z, scale: 3, color: 0x27d8e8, owner: this.group });
    this.beam = inst.add('beam', { x: STAGE_X, y: 0, z: STAGE_Z, scale: 1, color: 0x27d8e8, owner: this.group });
    this.sensor = inst.add('box', { x: STAGE_X, y: 0.6, z: STAGE_Z, scale: 1.2, color: 0xffd23f, owner: this.group });
    this.ring.setVisible(false); this.beam.setVisible(false); this.sensor.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8f0ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-storm-chaser-gig') ?? '{}').best) || 0; } catch { /* first run */ }
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'Chaser down - gig aborted'); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'storm-chaser', name: 'STORM CHASER', glyph: 'S', bg: '#0e4a5a',
      rows: () => [
        { t: 'Storm Chaser Gig', s: this.active ? `Point ${this.idx + 1}/${POINTS} - wind ${Math.ceil(this.windLeft)}s` : this.raining() ? 'Rain - gig available at the staging mast' : 'Dry - wait for rain', c: '#27d8e8' },
        { t: 'Start gig', s: `${PAY.job} dollars a point, ${PAY.score} dollars to finish`, act: () => { if (this.raining() && !this.active) this.start(STAGE_X, STAGE_Z); } },
      ],
    });
  }

  debug() {
    return {
      active: this.active, visible: this.visible, raining: this.raining(),
      point: this.active ? this.idx + 1 : 0, points: POINTS, done: this.done,
      gigLeft: Math.max(0, Math.ceil(this.gigLeft)), windLeft: Math.max(0, Math.ceil(this.windLeft)),
      origin: { x: this.originX, z: this.originZ }, best: this.best,
      target: this.active && this.points[this.idx] ? { x: Math.round(this.points[this.idx].x), z: Math.round(this.points[this.idx].z) } : null,
    };
  }

  busy(): boolean { return this.active; }

  private raining(): boolean {
    const w: any = (this.game as any).weather;
    if (w?.raining === true) return true;
    if (w?.cur) return w.cur.rain > 0.3 || w.cur.storm > 0.15;
    return w?.name === 'rain' || w?.name === 'storm';
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, yaw: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (yaw) g.rotateY(yaw);
      g.translate(x, y, z);
      const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      parts.push(g.toNonIndexed());
    };
    const mast = (x: number, z: number, sign: number) => {
      box(0.35, 9, 0.35, x, 4.5, z, 0, 0x5a646e);                       // pole
      box(2.4, 1.1, 0.18, x, 8.4, z, 0, sign);                         // sign board
      box(2.4, 0.25, 0.25, x, 9.0, z, 0, 0x27d8e8);
      box(2.4, 0.25, 0.25, x, 7.8, z, 0, 0x27d8e8);
      box(0.5, 0.5, 0.5, x + 1.4, 1.2, z, 0, 0x8a98a4);                // sensor crate
      box(1.8, 0.25, 1.2, x, 0.12, z + 2, 0, 0x39434c);                // pad
    };
    mast(STAGE_X, STAGE_Z, 0xffd23f);
    mast(LAB_X, LAB_Z, 0x27d8e8);
    // PropKit sensor head in place of the old plain radar plate, at each mast.
    props.add(this.group, 'floodlight', { x: STAGE_X + 1.4, z: STAGE_Z, color: 0x27d8e8 });
    props.add(this.group, 'floodlight', { x: LAB_X + 1.4, z: LAB_Z, color: 0x27d8e8 });
    props.add(this.group, 'lamp', { x: STAGE_X - 2, z: STAGE_Z + 2 });
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.3 }));
    mesh.name = 'storm-chaser-kits'; mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private funnelNear(originX: number, originZ: number): { x: number; z: number } | null {
    try {
      const d: any = (this.game as any).stormChasers?.debug?.();
      if (!d?.active || typeof d.funnel?.x !== 'number') return null;
      if (Math.hypot(d.funnel.x - originX, d.funnel.z - originZ) > 650) return null;
      return d.funnel;
    } catch { return null; }
  }

  private start(originX: number, originZ: number) {
    if (this.active || !this.raining()) return;
    this.originX = originX; this.originZ = originZ;
    this.points = [];
    const funnel = this.funnelNear(originX, originZ);
    if (funnel) {
      const a = Math.random() * Math.PI * 2, r = 75 + Math.random() * 35; // edge, not the eye
      this.points.push({ x: funnel.x + Math.cos(a) * r, z: funnel.z + Math.sin(a) * r });
    }
    let ang = Math.random() * Math.PI * 2;
    let cx = originX, cz = originZ;
    while (this.points.length < POINTS) {
      ang += (Math.random() - 0.5) * 2.4;
      const step = 55 + Math.random() * 30;
      const nx = cx + Math.cos(ang) * step, nz = cz + Math.sin(ang) * step;
      if (this.points.every((p) => Math.hypot(p.x - nx, p.z - nz) > 32)) this.points.push({ x: nx, z: nz });
      cx = nx; cz = nz;
    }
    this.idx = 0; this.done = 0; this.gigLeft = GIG_TIME; this.windLeft = WIND_TIME; this.active = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'storm-chaser-gig', text: 'Chase the storm edge - 4 points' });
    this.game.bus.emit('toast', { big: 'STORM GIG ON', small: `4 edge points - ${PAY.job} dollars each, ${PAY.score} dollars to finish` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private completePoint() {
    if (!this.active) return;
    this.done++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'storm edge measurement' });
    this.game.bus.emit('toast', { big: `EDGE POINT ${this.done}/${POINTS}`, small: `+${PAY.job} dollars - wind clock paused while you worked` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45 });
    this.idx++;
    if (this.idx >= POINTS) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'storm chaser gig complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'storm-chaser-gig' });
      this.game.bus.emit('toast', { big: 'GIG COMPLETE', small: `All 4 points banked - +${PAY.score} dollars` });
      if (this.done > this.best) { this.best = this.done; try { localStorage.setItem('havocbay-storm-chaser-gig', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
      this.active = false; this.idx = 0;
    }
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'storm-chaser-gig' });
      this.game.bus.emit('toast', { big: 'GIG OVER', small: `${why} - ${this.done}/${POINTS} points banked` });
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private nearOrigin(x: number, z: number, r: number): boolean {
    const p = this.game.player.position;
    return !this.game.dead && Math.hypot(p.x - x, p.z - z) < r;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camStage = Math.hypot(cam.x - STAGE_X, cam.z - STAGE_Z);
    const camLab = Math.hypot(cam.x - LAB_X, cam.z - LAB_Z);
    this.visible = this.active || camStage < NEAR || camLab < NEAR;
    this.group.visible = this.visible;
    if (!this.active && camStage > NEAR && camLab > NEAR) { this.setHud(''); return; }
    const p = this.game.player.position;

    if (!this.active) {
      this.ring.setVisible(false); this.beam.setVisible(false); this.sensor.setVisible(false);
      if (this.raining()) {
        if (this.nearOrigin(STAGE_X, STAGE_Z, 6)) (this.game as any).interact?.offer({
          id: 'storm-chaser-start', x: STAGE_X, y: 1, z: STAGE_Z, r: 4.5, priority: 4,
          label: `Storm chaser gig - 4 points, ${PAY.score} dollars`, act: () => this.start(STAGE_X, STAGE_Z),
        });
        if (this.nearOrigin(LAB_X, LAB_Z, 6)) (this.game as any).interact?.offer({
          id: 'storm-chaser-lab-start', x: LAB_X, y: 1, z: LAB_Z, r: 4.5, priority: 4,
          label: `Storm chaser gig - 4 points, ${PAY.score} dollars`, act: () => this.start(LAB_X, LAB_Z),
        });
        this.setHud(this.nearOrigin(STAGE_X, STAGE_Z, 30) || this.nearOrigin(LAB_X, LAB_Z, 30) ? 'STORM GIG: rain is on - take the gig at the mast' : '');
      } else {
        this.setHud(this.nearOrigin(STAGE_X, STAGE_Z, 30) || this.nearOrigin(LAB_X, LAB_Z, 30) ? 'STORM CHASER STAGING - dry, wait for rain' : '');
      }
      return;
    }

    // ---- live gig ----
    this.gigLeft -= dt;
    const cur: any = (this.game as any).interact?.current?.();
    const working = cur?.id === 'storm-chaser-work' && cur.progress > 0;
    if (!working) this.windLeft -= dt;
    const windKmh = Math.round(25 + (1 - Math.max(0, this.windLeft) / WIND_TIME) * 65);
    if (this.gigLeft <= 0) { this.end(false, 'Gig clock ran out'); return; }
    if (this.windLeft <= 0) { this.end(false, `Wind hit ${windKmh} km/h and ripped the rig`); return; }

    const pt = this.points[this.idx];
    if (!pt) { this.end(false, 'No points left'); return; }
    const dist = Math.hypot(p.x - pt.x, p.z - pt.z);
    const pulse = 3 + Math.sin(this.game.time * 4) * 0.35;
    this.ring.set(pt.x, 0.08, pt.z, pulse);
    this.ring.setColor(this.windLeft < 30 ? 0xff5040 : 0x27d8e8);
    this.ring.setVisible(true);
    this.beam.setTRS(pt.x, 0, pt.z, 1.6, 18, 1.6, 0);
    this.beam.setVisible(true);
    this.sensor.set(pt.x, 0.6, pt.z, 1.2);
    this.sensor.setColor(working ? 0x3ae07a : 0xffd23f);
    this.sensor.setVisible(true);
    this.blip.x = pt.x; this.blip.z = pt.z;
    this.blip.color = this.windLeft < 30 ? '#ff5040' : '#27d8e8';
    this.game.frameBlips.push(this.blip);

    if (dist < 4.5 && !this.game.player.vehicle) (this.game as any).interact?.offer({
      id: 'storm-chaser-work', x: pt.x, y: 1, z: pt.z, r: 4.5, priority: 5, hold: WORK_HOLD,
      label: `Measure storm edge ${this.idx + 1}/${POINTS} - ${PAY.job} dollars`, act: () => this.completePoint(),
    });
    this.setHud(`STORM GIG ${this.idx + 1}/${POINTS} - ${Math.max(0, Math.ceil(this.gigLeft))}s - wind ${Math.ceil(this.windLeft)}s (${windKmh} km/h${working ? ', paused' : ''}) - ${Math.round(dist)}m`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.ring.remove(); this.beam.remove(); this.sensor.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).stormChaserGig;
  }
}
