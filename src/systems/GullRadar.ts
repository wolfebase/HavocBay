import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// The fun is a living radar: gulls scatter away from any cop within 30 m, so the
// direction and speed of the scatter IS the warning. Grab loot only in the calm gaps.
const CX = -424, CZ = 176; // sidewalk, 12 m off the z=164 road centre
const NEAR = 300, OPEN_H = 9, CLOSE_H = 17;
const RUN_T = 240, SCATTER_R = 30, GULL_N = 12, COP_N = 4;
const CRATES: { x: number; z: number }[] = [
  { x: CX - 18, z: CZ }, { x: CX - 12, z: CZ + 6 }, { x: CX - 6, z: CZ },
  { x: CX, z: CZ + 4 }, { x: CX + 4, z: CZ }, { x: CX - 24, z: CZ + 6 },
];
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

interface Gull { mesh: THREE.Mesh; a: number; r: number; h: number; x: number; y: number; z: number; vx: number; vz: number; flap: number; seed: number }
interface Cop { model: CharacterModel; x: number; z: number; seg: number; t: number; active: boolean }
// Patrol rectangle: sides pass within 30 m of the flock, corners stay clear - those are the calm gaps.
const PATROL: { x: number; z: number }[] = [
  { x: CX - 32, z: CZ - 22 }, { x: CX + 32, z: CZ - 22 }, { x: CX + 32, z: CZ + 22 }, { x: CX - 32, z: CZ + 22 },
];

function tinted(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(color);
  const arr = new Float32Array(g.attributes.position.count * 3);
  for (let i = 0; i < arr.length; i += 3) { arr[i] = c.r; arr[i + 1] = c.g; arr[i + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class GullRadar implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private geos: THREE.BufferGeometry[] = [];
  private crates!: InstBatch;
  private gulls: Gull[] = [];
  private cops: Cop[] = [];
  private run = false;
  private left = 0;
  private grabbed = 0;
  private taken: boolean[] = [false, false, false, false, false, false];
  private scatter = false;
  private scatterT = 0;
  private nearestCop = 999;
  private tickAcc = 0;
  private useLocalCops = true;
  private realCopSeen = false;

  constructor(private game: Game) {
    (game as any).gullRadar = this;
    this.group.name = 'gull-radar';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.build();
    this.spawnGulls();
    this.spawnCops();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false); });
  }

  private build() {
    // Stall, lamp and GULLS neon on the sidewalk, 14 m off the road centre.
    props.add(this.group, 'stall', { x: CX, z: CZ + 1, rotY: Math.PI, text: 'GULLS', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: CX + 3.4, y: 4.2, z: CZ + 1, rotY: Math.PI, text: 'GULLS', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX - 4, z: CZ - 2, color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX + 4, z: CZ + 3, color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX - 9, z: CZ + 5, rotY: 0.2, color: 0x35e0ff });
    props.add(this.group, 'barrels', { x: CX - 12, z: CZ + 6, color: 0x35e0ff });
    props.add(this.group, 'bench', { x: CX + 2, z: CZ + 8, rotY: 0, color: 0x8a5a3a });
    // One gull geometry, shared by all 12 meshes: body + head + two wings, vertex colours.
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.SphereGeometry(0.28, 8, 6); body.scale(1.15, 0.7, 1.5); parts.push(tinted(body, 0xf2f2ee));
    const head = new THREE.SphereGeometry(0.14, 7, 5); head.translate(0, 0.08, 0.42); parts.push(tinted(head, 0xffffff));
    const beak = new THREE.ConeGeometry(0.06, 0.22, 6); beak.rotateX(Math.PI / 2); beak.translate(0, 0.08, 0.62); parts.push(tinted(beak, 0xffb020));
    for (const side of [-1, 1]) {
      const wing = new THREE.BoxGeometry(1.05, 0.05, 0.34);
      wing.translate(side * 0.62, 0.08, -0.05); wing.rotateZ(side * -0.12); parts.push(tinted(wing, 0xd8dcd8));
      const tip = new THREE.BoxGeometry(0.3, 0.04, 0.28); tip.translate(side * 1.25, 0.16, -0.08); parts.push(tinted(tip, 0x3a3f45));
    }
    const tail = new THREE.BoxGeometry(0.22, 0.04, 0.3); tail.translate(0, 0.03, -0.48); parts.push(tinted(tail, 0x9aa0a6));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) this.geos.push(geo);
    // Loot crates: one batch of 6 boxes.
    this.crates = inst.batch(prop('crateUnit'), CRATES.length, { owner: this.group, color: 0xd8a03a });
    for (let i = 0; i < CRATES.length; i++) {
      this.crates.setColorAt(i, new THREE.Color(i % 2 ? 0xd8a03a : 0x35b06a));
      this.setCrate(i, true);
    }
  }

  private setCrate(i: number, show: boolean) {
    const c = CRATES[i];
    _m.compose(_p.set(c.x, 0.55, c.z), _q.setFromAxisAngle(_up, i * 0.35), _s.set(1.1, 1.1, 1.1));
    this.crates.setMatrixAt(i, _m);
    this.crates.handles[i]?.setVisible(show);
  }

  private spawnGulls() {
    const geo = this.geos[0];
    if (!geo) return;
    const mat = mats.std({ vertexColors: true, roughness: 0.7 });
    for (let i = 0; i < GULL_N; i++) {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false;
      const a = (i / GULL_N) * Math.PI * 2;
      const r = 11 + (i % 3) * 4.5;
      this.gulls.push({
        mesh, a, r, h: 6 + (i % 4) * 1.4,
        x: CX + Math.sin(a) * r, y: 6 + (i % 4) * 1.4, z: CZ + Math.cos(a) * r,
        vx: 0, vz: 0, flap: 6 + (i % 3), seed: i * 1.37,
      });
      this.group.add(mesh);
    }
  }

  private spawnCops() {
    for (let i = 0; i < COP_N; i++) {
      try {
        const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
        model.applyLook(randomLook('police', i % 2 === 1, () => 0.3 + i * 0.12));
        const start = PATROL[i];
        model.object.position.set(start.x, 0, start.z);
        model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
        this.group.add(model.object);
        this.cops.push({ model, x: start.x, z: start.z, seg: i, t: 0.15 + i * 0.07, active: true });
      } catch { /* fallback: gulls still read wanted heat / real police peds */ }
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy() { return this.run; }
  private calm(): boolean { return !this.scatter; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private sound(path: string, x: number, z: number) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(x, 1, z) }); } catch { /* optional */ }
  }
  private addHeat(h: number) {
    const w = (this.game as any).wanted;
    if (w && typeof w.addHeat === 'function') { try { w.addHeat(h); } catch { /* wanted optional */ } }
  }

  private start() {
    if (this.run || !this.open() || this.game.player.vehicle || this.game.dead) return;
    this.run = true; this.left = RUN_T; this.grabbed = 0;
    for (let i = 0; i < CRATES.length; i++) { this.taken[i] = false; this.setCrate(i, true); }
    this.game.bus.emit('mission', { kind: 'start', id: 'gull-radar', text: 'Grab 6 crates in the calm gaps' });
    this.game.hud.toast('GULL RADAR', 'Read the flock - grab in the calm gaps');
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', CX, CZ);
  }

  private endRun(pass: boolean) {
    if (!this.run) return;
    this.run = false;
    this.game.bus.emit('mission', { kind: pass ? 'pass' : 'fail', id: 'gull-radar' });
    this.setHud('');
    if (!pass) this.game.hud.toast('RUN OVER', `${this.grabbed} of 6 crates grabbed`);
  }

  private grab(i: number) {
    if (!this.run || this.taken[i]) return;
    this.taken[i] = true; this.setCrate(i, false); this.grabbed++;
    const c = CRATES[i];
    if (this.calm()) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'gull radar crate' });
      this.game.hud.toast('CALM GRAB', `+${PAY.job} dollars - ${this.grabbed} of 6`);
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', c.x, c.z);
    } else {
      this.left = Math.max(0, this.left - 10);
      this.addHeat(25);
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'gull radar crate (scatter)' });
      this.game.hud.toast('SCATTER GRAB!', `-10 seconds, +25 heat - ${this.grabbed} of 6`);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', c.x, c.z);
    }
    if (this.grabbed >= CRATES.length) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'gull radar gig' });
      this.game.hud.toast('ALL SIX!', `Gig paid: +${PAY.gig} dollars`);
      this.run = false; this.setHud('');
      this.game.bus.emit('mission', { kind: 'pass', id: 'gull-radar' });
    }
  }

  private scanCops() {
    // 1 Hz: real police peds win when present near the flock; otherwise the local patrol runs.
    let nearest = 999; this.realCopSeen = false;
    const peds = (this.game as any).pedestrians?.peds as { position: THREE.Vector3; kind?: string; alive?: boolean }[] | undefined;
    if (peds) for (const p of peds) {
      if (!p || p.alive === false || p.kind !== 'police' || !p.position) continue;
      const d = Math.hypot(p.position.x - CX, p.position.z - CZ);
      if (d < 45) this.realCopSeen = true;
      if (d < nearest) nearest = d;
    }
    this.useLocalCops = !this.realCopSeen;
    if (this.useLocalCops) for (const c of this.cops) {
      const d = Math.hypot(c.x - CX, c.z - CZ);
      if (d < nearest) nearest = d;
    }
    this.nearestCop = nearest;
    const was = this.scatter;
    this.scatter = nearest < SCATTER_R;
    if (this.scatter && !was) this.scatterT = 0;
    if (this.scatter) this.scatterT += 1;
  }

  private updateGulls(dt: number) {
    for (const g of this.gulls) {
      if (this.scatter) {
        // Flee away from the flock centre (cop is inside 30 m) and climb - fast, steep scatter.
        const dx = g.x - CX, dz = g.z - CZ;
        const len = Math.max(1, Math.hypot(dx, dz));
        g.vx = (g.vx + (dx / len) * 22 * dt) * 0.92;
        g.vz = (g.vz + (dz / len) * 22 * dt) * 0.92;
        g.x += g.vx * dt; g.z += g.vz * dt;
        g.y = Math.min(16, g.y + dt * 2.2);
      } else {
        g.a += dt * (0.22 + (g.seed % 1) * 0.1);
        const tx = CX + Math.sin(g.a) * g.r, tz = CZ + Math.cos(g.a) * g.r;
        const ty = g.h + Math.sin(this.game.time * 0.9 + g.seed * 3) * 0.7;
        g.x += (tx - g.x) * Math.min(1, dt * 1.4);
        g.z += (tz - g.z) * Math.min(1, dt * 1.4);
        g.y += (ty - g.y) * Math.min(1, dt * 1.4);
        g.vx *= 0.9; g.vz *= 0.9;
      }
      const flap = Math.sin(this.game.time * g.flap + g.seed * 4) * (this.scatter ? 0.55 : 0.22);
      g.mesh.position.set(g.x, g.y, g.z);
      g.mesh.rotation.set(0, Math.atan2(g.vx || Math.sin(g.a), g.vz || Math.cos(g.a)) + (this.scatter ? 0 : Math.PI / 2), flap);
    }
  }

  private updateCops(dt: number) {
    for (const c of this.cops) {
      c.active = this.useLocalCops;
      c.model.object.visible = c.active && this.group.visible;
      if (!c.active) continue;
      const from = PATROL[c.seg], to = PATROL[(c.seg + 1) % PATROL.length];
      const dx = to.x - from.x, dz = to.z - from.z;
      const len = Math.max(1, Math.hypot(dx, dz));
      c.t += (dt * 1.7) / len;
      if (c.t >= 1) { c.t = 0; c.seg = (c.seg + 1) % PATROL.length; }
      c.x = from.x + dx * c.t; c.z = from.z + dz * c.t;
      c.model.object.position.set(c.x, 0, c.z);
      c.model.object.rotation.y = Math.atan2(dx, dz);
      if (this.group.visible) c.model.update(dt);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const playerNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 121;

    this.tickAcc += d;
    if (this.tickAcc >= 1) { this.tickAcc = 0; this.scanCops(); }

    if (playerNear) {
      let bx = CX, bz = CZ;
      if (this.run) {
        let best = 1e9;
        for (let i = 0; i < CRATES.length; i++) {
          if (this.taken[i]) continue;
          const dd = (p.x - CRATES[i].x) ** 2 + (p.z - CRATES[i].z) ** 2;
          if (dd < best) { best = dd; bx = CRATES[i].x; bz = CRATES[i].z; }
        }
      }
      this.blip.x = bx; this.blip.z = bz;
      this.game.frameBlips.push(this.blip);
    }

    const interact = (this.game as any).interact;
    if (interact && typeof interact.offer === 'function' && onFoot) {
      if (!this.run && this.open() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        interact.offer({ id: 'gull-radar-start', x: CX, y: 1, z: CZ, r: 5, priority: 3, label: `Start Gull Radar - 4 minutes`, act: () => this.start() });
      }
      if (this.run) for (let i = 0; i < CRATES.length; i++) {
        if (this.taken[i]) continue;
        const c = CRATES[i];
        if ((p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 9) {
          interact.offer({
            id: `gull-radar-grab-${i}`, x: c.x, y: 1, z: c.z, r: 3, priority: 4,
            label: this.calm() ? `Grab crate - calm flock, +${PAY.job} dollars` : 'Grab crate - SCATTER! -10s, +25 heat',
            act: () => this.grab(i),
          });
        }
      }
    }

    if (dx * dx + dz * dz < 120 * 120) { this.updateGulls(d); this.updateCops(d); }

    if (!this.run) {
      if (onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
        this.setHud(this.open() ? `GULLS ${this.scatter ? 'SCATTERING - cop nearby!' : 'calm'} - grab the crates in the gaps` : 'GULLS - opens 09:00');
      } else this.setHud('');
      return;
    }
    this.left -= d;
    if (this.left <= 0) { this.endRun(false); return; }
    const secs = Math.ceil(this.left);
    this.setHud(`GULLS ${this.grabbed}/6 - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left - ${this.calm() ? 'CALM' : 'SCATTER!'}`);
  }

  debug() {
    return { active: this.run, visible: this.group.visible, scatter: this.scatter, nearestCop: Math.round(this.nearestCop), grabbed: this.grabbed, left: Math.ceil(this.left), open: this.open(), gulls: this.gulls.length, cops: this.cops.length, useLocalCops: this.useLocalCops };
  }

  stop() { this.endRun(false); }

  dispose() {
    this.disposed = true;
    this.run = false;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.crates.dispose();
    delete (this.game as any).gullRadar;
  }
}
