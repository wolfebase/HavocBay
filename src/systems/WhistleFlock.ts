// clearing: 24
/**
 * S2458 Whistle Flock - call the turn before it happens.
 * A flock that answers early: whistle now and it turns one second later,
 * so you whistle the turn before you need it and the flock is already there.
 * Forest clearing at (-376, -1142), ground y 90.1, open 09:00-18:00.
 * Entry PAY.petty, 4 minutes. A/D aims, hold E whistles (phone: hold the prompt).
 * A feed ring touched after a whistle banks PAY.petty; 4 rings pays PAY.job,
 * all 4 with no un-whistled touch also pays PAY.score. An un-whistled touch
 * costs PAY.petty. Perf: 12 birds in one inst batch, 4 birders, camera > 300 m returns early.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { keyHint } from '../ui/KeyHint';

const CX = -376, CZ = -1142;
const NEAR = 300;
const DURATION = 240;
const OPEN_H = 9, CLOSE_H = 18;
const RING_R = 14; // feed rings sit this far from the centre
const TOUCH_R = 3.1; // flock centroid inside this of a ring centre counts
const CLEAR_R = 4.6; // flock must leave this before a ring can trigger again
const DELAY = 1.0; // whistle -> turn delay, seconds
const ARMED = 4.5; // seconds after a turn in which touches count as whistled

const RING_ANGLES = [Math.PI / 4, (3 * Math.PI) / 4, (5 * Math.PI) / 4, (7 * Math.PI) / 4];

const _m = new THREE.Matrix4();
const _e = new THREE.Euler();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const _up = new THREE.Vector3(0, 1, 0);

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function pad(w: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  const g = flat(new THREE.BoxGeometry(w, 0.35, d));
  if (ry) g.rotateY(ry);
  g.translate(x, y + 0.17, z);
  return tint(g, hex);
}

interface Ring { x: number; z: number; y: number; banked: boolean; inside: boolean; h: InstHandle; }
interface Pending { at: number; angle: number; }

export class WhistleFlock implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private birds: InstBatch;
  private rings: Ring[] = [];
  private piles: InstHandle[] = [];
  private aimArrow!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private disposed = false;
  private baseY = 90.1;
  private padGeo: THREE.BufferGeometry | null = null;
  private birders: CharacterModel[] = [];
  private arrowShown = false;

  private running = false;
  private timeLeft = DURATION;
  private banked = 0;
  private fault = false;
  private aim = Math.PI / 4;
  private whistleCd = 0;
  private pending: Pending[] = [];
  private armedUntil = -1e9;
  private heading = 0;
  private headingTarget = 0;
  private lx = CX; private ly = 97.5; private lz = CZ;
  private boostT = 0;
  private t = 0;
  private lastAimMark = '';

  constructor(private game: Game) {
    (game as any).whistleFlock = this;
    this.group.name = 'whistle-flock';
    try { const y = game.city?.heightAt(CX, CZ); if (typeof y === 'number' && Number.isFinite(y)) this.baseY = y; } catch { /* fallback */ }
    game.gfx.scene.add(this.group);
    this.build();
    this.birds = inst.batch('whistle-bird', 12, { owner: this.group });
    for (let i = 0; i < 12; i++) this.refreshBird(i, true);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private yAt(x: number, z: number): number {
    try { const y = this.game.city?.heightAt(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat */ }
    return this.baseY;
  }

  private build() {
    if (!inst.hasKind('whistle-bird')) {
      const parts: THREE.BufferGeometry[] = [];
      const body = flat(new THREE.SphereGeometry(0.28, 10, 8)); body.scale(1, 0.8, 1.6); body.translate(0, 0.05, 0);
      parts.push(tint(body, 0x3a6ea5));
      const head = flat(new THREE.SphereGeometry(0.18, 10, 8)); head.translate(0, 0.18, 0.42);
      parts.push(tint(head, 0x4f8ac2));
      const beak = flat(new THREE.ConeGeometry(0.08, 0.3, 6)); beak.rotateX(Math.PI / 2); beak.translate(0, 0.16, 0.68);
      parts.push(tint(beak, 0xff9f2a));
      for (const s of [-1, 1]) {
        const wing = flat(new THREE.BoxGeometry(0.95, 0.05, 0.34)); wing.translate(s * 0.55, 0.12, -0.05);
        parts.push(tint(wing, 0x2a4f7a));
      }
      const tail = flat(new THREE.BoxGeometry(0.32, 0.04, 0.42)); tail.translate(0, 0.06, -0.58);
      parts.push(tint(tail, 0x274b73));
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (geo) inst.defineKind('whistle-bird', geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    }
    // Dirt pads under the stall and each feed ring: one merged mesh.
    const parts: THREE.BufferGeometry[] = [];
    parts.push(pad(9, 8, CX - 6, this.yAt(CX - 6, CZ + 6), CZ + 6, 0x9a8060, 0.4));
    for (const a of RING_ANGLES) {
      const x = CX + Math.sin(a) * RING_R, z = CZ + Math.cos(a) * RING_R;
      parts.push(pad(6, 6, x, this.yAt(x, z), z, 0x8a7355, a));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.padGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const gy = this.baseY;
    props.add(this.group, 'stall', { x: CX - 6, y: gy, z: CZ + 6, rotY: 0.4, text: 'WHISTLE\nFLOCK', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX + 7, y: gy, z: CZ + 7, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX - 8, y: gy, z: CZ - 8, rotY: 0.6, color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX + 8, y: gy, z: CZ - 5, rotY: -0.3, color: 0xd8a24a });
    props.add(this.group, 'bench', { x: CX - 10, y: gy, z: CZ - 3, rotY: 0.5 });
    for (const a of RING_ANGLES) {
      const x = CX + Math.sin(a) * RING_R, z = CZ + Math.cos(a) * RING_R, y = this.yAt(x, z);
      this.rings.push({ x, z, y, banked: false, inside: false, h: inst.add('ring', { x, y: y + 0.12, z, scale: 2.2, color: 0xffd23f, owner: this.group }) });
      this.piles.push(inst.add('box', { x, y: y + 0.25, z, sx: 1.3, sy: 0.5, sz: 1.3, color: 0xd8a24a, owner: this.group }));
    }
    this.aimArrow = inst.add('arrow', { x: CX, y: gy + 6, z: CZ, sx: 1.2, sy: 2.2, sz: 1.2, color: 0xffd23f, owner: this.group });
    this.aimArrow.setVisible(false);
    // Birders watching from the stall.
    const spots: readonly (readonly [number, number, number])[] = [
      [CX - 8.5, CZ + 3.5, 2.4], [CX - 3.5, CZ + 8.5, -2.6], [CX + 3, CZ + 4, -2.2], [CX - 11, CZ + 8, 1.4],
    ];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(spots[i][0], this.yAt(spots[i][0], spots[i][1]), spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.birders.push(m);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private compass(a: number): string {
    const d = ((a % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    const names = ['S', 'SW', 'W', 'NW', 'N', 'NE', 'E', 'SE'];
    return names[Math.round(d / (Math.PI / 4)) % 8];
  }

  start() {
    if (this.running || !this.open()) return;
    if (!charge(this.game, PAY.petty, 'whistle flock entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`);
      return;
    }
    this.running = true;
    this.timeLeft = DURATION;
    this.banked = 0;
    this.fault = false;
    this.pending.length = 0;
    this.armedUntil = -1e9;
    this.whistleCd = 0;
    this.aim = Math.PI / 4;
    this.headingTarget = Math.PI / 4;
    this.lx = CX; this.lz = CZ; this.ly = this.baseY + 7.5;
    for (const r of this.rings) { r.banked = false; r.inside = false; r.h.setColor(0xffd23f); }
    this.game.bus.emit('mission', { kind: 'start', id: 'whistle-flock', text: 'Whistle Flock: whistle the turn one second early' });
    this.game.hud.toast('WHISTLE FLOCK', `A/D aims - ${keyHint('E', true)} to whistle - the flock turns 1 second later`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.pending.length = 0;
    this.aimArrow.setVisible(false);
    this.arrowShown = false;
    this.setHud('');
    for (const r of this.rings) { r.banked = false; r.inside = false; r.h.setColor(0xffd23f); }
    this.game.bus.emit('mission', { kind: 'fail', id: 'whistle-flock' });
  }

  private finish() {
    this.running = false;
    this.pending.length = 0;
    this.aimArrow.setVisible(false);
    this.arrowShown = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'pass', id: 'whistle-flock' });
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'whistle flock - all 4 rings' });
    if (!this.fault) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'whistle flock - clean, every touch whistled' });
      this.game.hud.toast('PERFECT FLOCKWORK', `+${PAY.job + PAY.score} dollars - every ring whistled!`);
    } else {
      this.game.hud.toast('ALL 4 RINGS BANKED', `+${PAY.job} dollars - a missed whistle cost the clean bonus`);
    }
    for (const r of this.rings) r.h.setColor(0xffd23f);
  }

  private onTouch(r: Ring) {
    if (this.game.time <= this.armedUntil) {
      r.banked = true; r.inside = true; this.banked++;
      r.h.setColor(0x3cdc5a);
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'whistled feed ring' });
      this.game.hud.toast(`RING ${this.banked}/4 BANKED`, `+${PAY.petty} dollars - whistled turn paid off`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6 });
      if (this.banked >= this.rings.length) this.finish();
      return;
    }
    r.inside = true;
    this.fault = true;
    const lost = takeUpTo(this.game, PAY.petty, 'un-whistled ring touch');
    r.h.setColor(0xff5040);
    this.game.hud.toast('NO WHISTLE!', `-${lost} dollars - whistle first, it turns in 1 second`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 });
  }

  private whistle() {
    this.pending.push({ at: this.game.time + DELAY, angle: this.aim });
    this.game.hud.toast('WHISTLED', `${this.compass(this.aim)} - flock turns in 1 second`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45 });
  }

  private refreshBird(i: number, force = false) {
    // V-formation offsets, rotated into the leader's heading.
    const row = Math.floor(i / 2), side = i % 2 ? 1 : -1;
    const off = row === 0 ? 0 : row * 2.4 * side;
    const fwd = -row * 1.8;
    const bx = this.lx + Math.sin(this.heading) * fwd + Math.cos(this.heading) * off;
    const bz = this.lz + Math.cos(this.heading) * fwd - Math.sin(this.heading) * off;
    const by = this.ly + Math.sin(this.t * 3 + i * 1.7) * 0.25 - row * 0.15;
    const turn = this.heading - this.headingTarget;
    _e.set(Math.sin(this.t * 9 + i * 2.3) * 0.35 - Math.max(-1, Math.min(1, turn)) * 0.2, this.heading, Math.max(-1, Math.min(1, turn)) * 0.5, 'YXZ');
    _q.setFromEuler(_e);
    _m.compose(_p.set(bx, by, bz), _q, _s.set(1, 1, 1));
    this.birds.setMatrixAt(i, _m);
    if (force) this.birds.setColorAt(i, _c.setHex(i % 3 === 0 ? 0xffd23f : 0x3a6ea5));
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.t += d;
    const p = this.game.player?.position;

    // Idle invite at the stall, open hours only.
    if (p && !this.running && this.open() && !this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
      (this.game as any).interact?.offer({
        id: 'whistle-flock-start', x: CX - 6, y: this.baseY + 1, z: CZ + 6, r: 6, priority: 3,
        label: `Start Whistle Flock - ${PAY.petty} dollars entry`,
        act: () => this.start(),
      });
      this.setHud(`WHISTLE FLOCK - ${keyHint('E')} at the stall - the flock turns 1 second after your whistle`);
    } else if (!this.running) {
      this.setHud('');
    }

    // Flock: desired heading, turn-rate limit, boundary steer.
    let desired: number;
    if (this.running) {
      desired = this.headingTarget;
      const rr = Math.hypot(this.lx - CX, this.lz - CZ);
      if (rr > 18) desired = Math.atan2(CX - this.lx, CZ - this.lz);
    } else {
      const rr = Math.hypot(this.lx - CX, this.lz - CZ);
      desired = rr > 18 ? Math.atan2(CX - this.lx, CZ - this.lz) : Math.atan2(this.lz - CZ, this.lx - CX) + Math.PI / 2;
    }
    const off = Math.atan2(Math.sin(desired - this.heading), Math.cos(desired - this.heading));
    const turnRate = Math.max(-2.4, Math.min(2.4, off / Math.max(d, 0.001)));
    this.heading += Math.max(-2.4 * d, Math.min(2.4 * d, off));
    void turnRate;
    const speed = this.boostT > 0 ? 13.5 : 8.5;
    this.boostT -= d;
    this.lx += Math.sin(this.heading) * speed * d;
    this.lz += Math.cos(this.heading) * speed * d;
    const targetY = this.baseY + 7.5 + Math.sin(this.t * 0.6) * 1.1;
    this.ly += (targetY - this.ly) * Math.min(1, d * 1.5);
    for (let i = 0; i < 12; i++) this.refreshBird(i);

    if (!this.running) {
      if (dx * dx + dz * dz < 120 * 120) for (const b of this.birders) b.update(d);
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) {
      this.stop();
      this.game.hud.toast('TIME UP', `Banked ${this.banked}/4 rings - the flock rests`);
      return;
    }

    // A/D aims (axis includes the phone stick). Hold E whistles.
    if (p && !this.game.player.vehicle && !this.game.dead) {
      this.aim += this.game.input.axis('KeyA', 'KeyD') * 2.4 * d;
      this.whistleCd -= d;
      const holding = this.game.input.down('KeyE');
      if (holding && this.whistleCd <= 0) { this.whistle(); this.whistleCd = 0.35; }
      // Phone: a hold prompt at the player, polled from input.down above.
      (this.game as any).interact?.offer({
        id: 'whistle-flock-whistle', x: p.x, y: this.baseY + 1, z: p.z, r: 4, priority: 9, hold: 60,
        label: `Aim ${this.compass(this.aim)} - hold to whistle`,
        act: () => { /* polled from input.down('KeyE') */ },
      });
      const ax = p.x + Math.sin(this.aim) * 9, az = p.z + Math.cos(this.aim) * 9;
      if (!this.arrowShown) { this.aimArrow.setVisible(true); this.arrowShown = true; }
      this.aimArrow.set(ax, this.baseY + 6, az, 1.2, 0);
    } else if (this.arrowShown) {
      this.aimArrow.setVisible(false); this.arrowShown = false;
    }

    // Whistles take effect 1 s after they are blown.
    for (let i = this.pending.length - 1; i >= 0; i--) {
      if (this.game.time >= this.pending[i].at) {
        this.headingTarget = this.pending[i].angle;
        this.armedUntil = this.game.time + ARMED;
        this.boostT = 2.5;
        this.pending.splice(i, 1);
      }
    }

    // Ring touches.
    for (const r of this.rings) {
      const dist2 = (this.lx - r.x) ** 2 + (this.lz - r.z) ** 2;
      if (r.banked) {
        if (dist2 > CLEAR_R * CLEAR_R) r.inside = false;
        continue;
      }
      if (dist2 > CLEAR_R * CLEAR_R) r.inside = false;
      else if (!r.inside && dist2 < TOUCH_R * TOUCH_R) this.onTouch(r);
    }

    this.blip.x = CX; this.blip.z = CZ;
    this.game.frameBlips.push(this.blip);
    const mm = Math.floor(this.timeLeft / 60), ss = Math.floor(this.timeLeft % 60);
    const mark = this.pending.length ? ' - TURN IN 1s' : '';
    const line = `WHISTLE FLOCK ${this.banked}/4 - ${mm}:${String(ss).padStart(2, '0')} - aim ${this.compass(this.aim)}${mark} - hold E to whistle`;
    if (line !== this.lastAimMark) { this.lastAimMark = line; this.setHud(line); }
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      banked: this.banked,
      fault: this.fault,
      timeLeft: Math.round(this.timeLeft),
      pending: this.pending.length,
      aim: Math.round(this.aim * 100) / 100,
      flock: [Math.round(this.lx), Math.round(this.ly), Math.round(this.lz)],
      rings: this.rings.length,
      birds: 12,
      open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    for (const b of this.birders) if (b.object.parent) b.object.parent.remove(b.object);
    this.birders.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.padGeo?.dispose(); this.padGeo = null;
    this.birds.dispose();
    for (const r of this.rings) r.h.remove();
    this.rings.length = 0;
    for (const h of this.piles) h.remove();
    this.piles.length = 0;
    this.aimArrow.remove();
    this.hud?.remove();
    delete (this.game as any).whistleFlock;
  }
}
