/**
 * S740 - Penguin Parade Escort: waddle, ring, payday.
 * At the penguin beach (-360, 180), 08:00-12:00, a hold offer starts a
 * 4-minute parade: 5 blipped rings in order down the shore, hold 1 s to
 * ring each for PAY.petty, all five attempted pays PAY.gig. 40% per ring a
 * penguin strays - hold 1 s to call it back or lose that ring - and 20% per
 * ring a fish drop doubles the ring pay. Penguins has no parade API (only
 * debug()/position), so the parade uses 5 own low-poly penguin meshes plus
 * one CharacterModel ring-leader: 6 peds max, one blip, one ring batch.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -360, CZ = 180;
const START_H = 8, END_H = 12;
const PARADE_SECS = 240, RINGS = 5, STRAY_CHANCE = 0.4, FISH_CHANCE = 0.2;
const STRAY_SECS = 10, NEAR = 600, PED_NEAR = 120;
const RING_Z: ReadonlyArray<readonly [number, number]> = [
  [-360, 180], [-357, 171], [-363, 162], [-359, 152], [-360, 139],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) =>
  tint(flat(new THREE.BoxGeometry(w, h, d).translate(x, y, z)), hex);
const cyl = (rt: number, rb: number, h: number, seg: number, x: number, y: number, z: number, hex: number) =>
  tint(flat(new THREE.CylinderGeometry(rt, rb, h, seg).translate(x, y, z)), hex);
const ball = (r: number, x: number, y: number, z: number, hex: number, sx = 1, sy = 1, sz = 1) => {
  const g = new THREE.SphereGeometry(r, 12, 9); g.scale(sx, sy, sz);
  return tint(flat(g.translate(x, y, z)), hex);
};

interface Penguin {
  mesh: THREE.Mesh; x: number; z: number; tx: number; tz: number;
  yaw: number; phase: number; scale: number; stray: boolean;
}

export class PenguinParadeEscort implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private stationRing!: InstHandle;
  private leader: CharacterModel | null = null;
  private penguins: Penguin[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = 0;
  private idx = 0;
  private done = 0;
  private lost = 0;
  private strayActive = false;
  private strayLeft = 0;
  private strayIdx = -1;
  private strayRoll = false;
  private fishDrop = false;
  private straySeen = false;
  private fishSeen = false;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private v3 = new THREE.Vector3();
  private mat = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private scl = new THREE.Vector3();
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).penguinParadeEscort = this;
    this.group.name = 'penguin-parade-escort';
    game.gfx.scene.add(this.group);
    this.buildKit();
    const geo = this.penguinGeometry();
    for (let i = 0; i < RINGS; i++) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, flatShading: true }));
      mesh.castShadow = false;
      mesh.position.set(CX - 4 + i * 2, 0, CZ + 3);
      this.group.add(mesh);
      this.penguins.push({ mesh, x: mesh.position.x, z: mesh.position.z, tx: mesh.position.x, tz: mesh.position.z, yaw: 0, phase: i * 1.27, scale: 0.9 + (i % 2) * 0.12, stray: false });
    }
    const leader = new CharacterModel(MODELS.woman);
    leader.applyLook(randomLook('worker', true, () => 0.3));
    leader.object.position.set(CX + 2.5, 0, CZ - 1.5);
    leader.object.rotation.y = Math.PI;
    leader.whenReady.then(() => { if (!this.disposed) leader.play('idle', 0); }).catch(() => {});
    this.group.add(leader.object);
    this.leader = leader;
    this.rings = inst.batch('ring', RINGS, { owner: this.group, base: new THREE.Matrix4().makeScale(2.4, 2.4, 2.4) });
    this.rings.visible = false;
    this.stationRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3.2, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9c8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return THREE.MathUtils.clamp(y, -0.55, 0.6); } catch { /* fallback */ }
    return 0;
  }

  private penguinGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [
      ball(0.32, 0, 0.52, 0, 0x23262e, 0.85, 1.35, 0.9),
      ball(0.27, 0, 0.5, 0.09, 0xf2f4f6, 0.78, 1.2, 0.75),
      ball(0.21, 0, 0.98, 0.02, 0x1d2026),
      tint(flat(new THREE.ConeGeometry(0.06, 0.2, 8).rotateX(Math.PI / 2).translate(0, 0.96, 0.26)), 0xf08a2e),
      tint(flat(new THREE.BoxGeometry(0.07, 0.42, 0.2).rotateZ(-0.35).translate(-0.33, 0.55, 0)), 0x1d2026),
      tint(flat(new THREE.BoxGeometry(0.07, 0.42, 0.2).rotateZ(0.35).translate(0.33, 0.55, 0)), 0x1d2026),
      tint(flat(new THREE.BoxGeometry(0.14, 0.04, 0.22).translate(-0.12, 0.02, 0.08)), 0xf08a2e),
      tint(flat(new THREE.BoxGeometry(0.14, 0.04, 0.22).translate(0.12, 0.02, 0.08)), 0xf08a2e),
      tint(flat(new THREE.ConeGeometry(0.11, 0.3, 6).rotateX(-Math.PI / 2.4).translate(0, 0.68, -0.3)), 0x1d2026),
    ];
    return mergeGeometries(parts, false)!;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [
      box(7, 0.18, 0.18, CX, 3.1, CZ - 2.5, 0x6a4a2e),
      box(0.16, 3.1, 0.16, CX - 3.4, 1.55, CZ - 2.5, 0x6a4a2e),
      box(0.16, 3.1, 0.16, CX + 3.4, 1.55, CZ - 2.5, 0x6a4a2e),
      box(4.6, 0.9, 0.1, CX, 2.55, CZ - 2.5, 0x2a6fa8),
      box(4.2, 0.14, 0.12, CX, 2.55, CZ - 2.56, 0xf2f4f6),
      cyl(0.3, 0.22, 0.14, 10, CX - 2.5, 0.1, CZ + 1.5, 0x3a7ab8),
      cyl(0.3, 0.22, 0.14, 10, CX + 2.5, 0.1, CZ + 1.5, 0x3a7ab8),
      box(0.35, 0.06, 0.1, CX - 2.5, 0.2, CZ + 1.5, 0xd98a3a),
      box(0.35, 0.06, 0.1, CX + 2.5, 0.2, CZ + 1.5, 0xd98a3a),
      box(1.4, 0.7, 0.1, CX, 0.45, CZ - 1.2, 0xf2c14e),
      box(1.0, 0.08, 0.12, CX, 0.45, CZ - 1.26, 0x111111),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private inHours() { const h = this.game.gfx.timeOfDay; return h >= START_H && h < END_H; }
  busy() { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }
  private toast(big: string, small?: string) { this.game.hud.toast(big, small); }
  private audio(path: string, x: number, z: number) {
    (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(x, 1, z) });
  }
  private penguinsPresent() {
    try { const d = this.game.feature('Penguins')?.debug?.(); return !!d && typeof d === 'object'; } catch { return false; }
  }

  private startParade() {
    if (this.active || !this.inHours()) return;
    this.active = true; this.left = PARADE_SECS; this.idx = 0; this.done = 0; this.lost = 0;
    this.strayActive = false; this.straySeen = false; this.fishSeen = false;
    this.rings.visible = true;
    this.activate(0);
    this.game.bus.emit('mission', { kind: 'start', id: 'penguin-parade-escort', text: 'Escort 5 penguin parade rings' });
    this.toast('PENGUIN PARADE!', `5 rings down the shore - ${PAY.petty} dollars each, finish pays ${PAY.gig} dollars`);
    this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg', CX, CZ);
  }

  private activate(i: number) {
    if (i >= RINGS) { this.endParade(true); return; }
    this.idx = i;
    this.strayRoll = Math.random() < STRAY_CHANCE || (i >= 1 && !this.straySeen);
    this.fishDrop = Math.random() < FISH_CHANCE || (i >= 3 && !this.fishSeen);
  }

  private ringWork() {
    if (!this.active || this.strayActive) return;
    if (this.strayRoll) {
      this.strayRoll = false;
      this.strayActive = true; this.straySeen = true; this.strayLeft = STRAY_SECS;
      this.strayIdx = this.idx % this.penguins.length;
      const p = this.penguins[this.strayIdx];
      p.stray = true;
      const a = Math.random() * Math.PI * 2;
      p.tx = p.x + Math.cos(a) * 14; p.tz = p.z + Math.sin(a) * 14;
      const r = RING_Z[this.idx];
      this.toast('STRAY PENGUIN!', 'One waddled off - call it back before the ring is lost');
      this.audio('/assets/audio/kenney-interface-sounds/confirm_001.ogg', r[0], r[1]);
    } else this.payRing();
  }

  private payRing() {
    const r = RING_Z[this.idx];
    const double = this.fishDrop;
    if (double) this.fishSeen = true;
    this.fishDrop = false;
    this.done++;
    const amount = double ? PAY.petty * 2 : PAY.petty;
    this.pay(amount, `penguin parade ring ${this.idx + 1}`);
    this.toast(`RING ${this.done}/${RINGS}`, double ? `Fish drop! Double pay - +${amount} dollars` : `Parade ring worked - +${amount} dollars`);
    this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg', r[0], r[1]);
    this.activate(this.idx + 1);
  }

  private callBack() {
    if (!this.strayActive) return;
    const p = this.penguins[this.strayIdx];
    p.stray = false; this.strayActive = false; this.strayIdx = -1;
    this.toast('STRAY CALLED BACK!', 'The penguin waddles back into the parade');
    this.payRing();
  }

  private loseStray() {
    const p = this.penguins[this.strayIdx];
    if (p) { p.stray = false; p.tx = p.x; p.tz = p.z; }
    this.strayActive = false; this.strayIdx = -1; this.lost++;
    const r = RING_Z[this.idx];
    this.toast('RING LOST', 'The stray got away - next ring');
    this.audio('/assets/audio/kenney-interface-sounds/click_001.ogg', r[0], r[1]);
    this.activate(this.idx + 1);
  }

  private endParade(ok: boolean) {
    if (!this.active) return;
    this.active = false; this.strayActive = false; this.strayIdx = -1;
    for (const p of this.penguins) p.stray = false;
    this.rings.visible = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'penguin-parade-escort' });
    if (ok) {
      this.pay(PAY.gig, 'penguin parade escort complete');
      this.toast('PARADE BANKED!', `All 5 rings attempted (${this.done} worked, ${this.lost} lost) - gig payout +${PAY.gig} dollars`);
    } else {
      this.toast('PARADE OVER', `${this.done} rings worked - no gig payout`);
    }
    this.setHud('');
  }

  private updatePenguins(dt: number) {
    const t = this.game.time;
    for (let i = 0; i < this.penguins.length; i++) {
      const p = this.penguins[i];
      let gx: number, gz: number, speed = 2.2;
      if (this.active && !p.stray) {
        const r = RING_Z[this.idx];
        gx = r[0] - 3 + i * 1.5; gz = r[1] + 2.5;
      } else if (p.stray) { gx = p.tx; gz = p.tz; speed = 3.2; }
      else { gx = CX - 4 + (i % 5) * 2 + Math.sin(t * 0.3 + p.phase) * 1.5; gz = CZ + 3 + Math.cos(t * 0.23 + p.phase) * 1.5; }
      const dx = gx - p.x, dz = gz - p.z, d = Math.hypot(dx, dz);
      if (d > 0.3) {
        const step = Math.min(d, speed * dt);
        p.x += (dx / d) * step; p.z += (dz / d) * step;
        const want = Math.atan2(dx, dz);
        let dy = want - p.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        p.yaw += dy * Math.min(1, 7 * dt);
        p.mesh.position.set(p.x, this.groundY(p.x, p.z) + Math.abs(Math.sin(t * 9 + p.phase)) * 0.07, p.z);
        p.mesh.rotation.set(Math.abs(Math.sin(t * 9 + p.phase)) * 0.08, p.yaw, 0);
      } else {
        p.mesh.position.set(p.x, this.groundY(p.x, p.z) + Math.sin(t * 2 + p.phase) * 0.02, p.z);
        p.mesh.rotation.set(0, p.yaw, Math.sin(t * 0.9 + p.phase) * 0.05);
      }
      p.mesh.scale.setScalar(p.scale);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    this.group.visible = camDist <= NEAR;
    this.stationRing.setVisible(camDist <= NEAR && this.inHours() && !this.active);
    this.rings.visible = this.active && camDist <= NEAR;
    if (camDist > NEAR) { this.setHud(''); return; }
    const p = this.game.player.position;
    const playerNear = Math.hypot(p.x - CX, p.z - CZ);

    if (!this.active) {
      if (camDist <= PED_NEAR) this.updatePenguins(dt);
      if (!this.inHours()) {
        this.setHud(playerNear < 8 ? `Penguin Parade Escort - ${START_H}:00-${END_H}:00 only` : '');
        return;
      }
      if (playerNear < 8) this.setHud(`Penguin Parade - 5 rings, ${PAY.petty} dollars each, finish ${PAY.gig} dollars${this.penguinsPresent() ? ' (colony on the sandbar)' : ''}`);
      else this.setHud('');
      if (!this.game.player.vehicle && !this.game.dead && playerNear < 5) {
        (this.game as any).interact?.offer({
          id: 'penguin-parade-start', x: CX, y: 1, z: CZ, r: 5, priority: 3,
          label: `Start the penguin parade - 5 rings, finish ${PAY.gig} dollars`,
          act: () => this.startParade(),
        });
      }
      return;
    }

    this.left -= dt;
    if (this.left <= 0 || !this.inHours() || this.game.dead) { this.endParade(false); return; }
    if (this.strayActive) {
      this.strayLeft -= dt;
      if (this.strayLeft <= 0) this.loseStray();
    }
    this.updatePenguins(dt);
    if (this.leader && camDist <= PED_NEAR) this.leader.update(dt);

    const r = RING_Z[this.idx];
    const stray = this.strayActive && this.strayIdx >= 0 ? this.penguins[this.strayIdx] : null;
    this.blip.x = stray ? stray.x : r[0];
    this.blip.z = stray ? stray.z : r[1];
    this.blip.color = stray ? '#ff5544' : '#ffd23f';
    this.game.frameBlips.push(this.blip);

    const t = this.game.time;
    for (let i = 0; i < RINGS; i++) {
      const rr = RING_Z[i];
      const done = i < this.idx;
      const scale = i === this.idx ? 1.3 + Math.sin(t * 4) * 0.18 : 1;
      this.scl.set(scale, scale, scale);
      this.v3.set(rr[0], 0.08, rr[1]);
      this.mat.compose(this.v3, this.quat, this.scl);
      this.rings.setMatrixAt(i, this.mat);
      this.rings.setColorAt(i, this.col.setHex(done ? 0x3cdc5a : i === this.idx ? (this.strayActive ? 0xff5544 : 0xffd23f) : 0x2a5a6a));
    }

    this.setHud(this.strayActive
      ? `STRAY PENGUIN - call it back - ${Math.ceil(this.strayLeft)} s left - ring ${this.idx + 1}/5 - ${Math.ceil(this.left)} s left`
      : `Ring ${this.idx + 1}/5 - hold to work - +${PAY.petty} dollars${this.fishDrop ? ' - fish drop: double pay' : ''} - ${this.done} done, ${this.lost} lost - ${Math.ceil(this.left)} s left`);

    if (!this.game.player.vehicle && !this.game.dead) {
      if (this.strayActive && stray && Math.hypot(p.x - stray.x, p.z - stray.z) < 5) {
        (this.game as any).interact?.offer({
          id: 'penguin-parade-callback', x: stray.x, y: 1, z: stray.z, r: 5, priority: 7, hold: 1,
          label: 'Call the stray penguin back', act: () => this.callBack(),
        });
      } else if (!this.strayActive && Math.hypot(p.x - r[0], p.z - r[1]) < 4.5) {
        (this.game as any).interact?.offer({
          id: 'penguin-parade-ring', x: r[0], y: 1, z: r[1], r: 4.5, priority: 5, hold: 1,
          label: `Work parade ring ${this.idx + 1}/5 - +${PAY.petty} dollars${this.fishDrop ? ' (fish drop: double)' : ''}`,
          act: () => this.ringWork(),
        });
      }
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      parade: this.active, idx: this.idx, done: this.done, lost: this.lost,
      left: this.active ? Math.ceil(this.left) : 0,
      strayActive: this.strayActive, strayLeft: this.strayActive ? Math.ceil(this.strayLeft) : 0,
      fishDrop: this.fishDrop, penguins: this.penguins.length, peds: 1,
      colony: this.penguinsPresent(), x: CX, z: CZ, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.strayActive = false;
    this.setHud(''); this.hud?.remove(); this.hud = null;
    this.stationRing.remove(); this.rings.dispose();
    if (this.leader) this.group.remove(this.leader.object);
    const geos = new Set<THREE.BufferGeometry>();
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry && !geos.has(m.geometry)) { geos.add(m.geometry); m.geometry.dispose(); }
    });
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).penguinParadeEscort;
  }
}
