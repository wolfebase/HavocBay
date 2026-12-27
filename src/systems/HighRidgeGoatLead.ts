import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { dress, type Herd } from '../render/AnimalKit';

// The fun is: a flock that follows one animal. Every goat copies the lead
// goat, so you never chase the flock - you cut the lead goat off at the pen
// (stand ahead of it and it veers away from you) and the whole herd walks
// itself in. Chasing a follower or crowding the lead scatters the herd.
// Pen 4 herds in 5 minutes pays PAY.gig; a follower chase or a lead
// scatter costs 10 seconds. On foot, 09:00-17:00, gentle east slope.
const CX = 1400, CZ = 300; // stall, 12 m off the country road
const PEN_X = 1416, PEN_Z = 300; // pen, east of the stall
const PEN_R = 4.2;
const HOME_X = CX + 8, HOME_Z = CZ + 4; // idle grazing ground, in front of the stall
const NEAR = 300;
const RUN_S = 300;
const NEED = 4;
const N_GOATS = 12;
const PENALTY_S = 10;
const FLEE_R = 16;
const OPEN_H = 9, CLOSE_H = 17;
const CHECK_S = 0.1; // lead checks 10 Hz, only during a run

interface Goat { x: number; z: number; heading: number; fleeT: number; fx: number; fz: number; }

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();

function tinted(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  _c.setHex(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

function goatGeometry(): THREE.BufferGeometry | null {
  const parts: THREE.BufferGeometry[] = [];
  const body = tinted(new THREE.BoxGeometry(0.55, 0.6, 1.1), 0xf2ede2); body.translate(0, 0.78, 0); parts.push(body);
  const head = tinted(new THREE.BoxGeometry(0.34, 0.34, 0.4), 0xd9b98a); head.translate(0, 0.98, 0.68); parts.push(head);
  const beard = tinted(new THREE.BoxGeometry(0.14, 0.22, 0.1), 0x8a7a62); beard.translate(0, 0.78, 0.88); parts.push(beard);
  for (const s of [-1, 1]) {
    const horn = tinted(new THREE.ConeGeometry(0.055, 0.38, 6), 0x4a4038);
    horn.rotateZ(s * 0.45); horn.translate(s * 0.13, 1.2, 0.62); parts.push(horn);
    for (const zz of [-0.36, 0.36]) {
      const leg = tinted(new THREE.CylinderGeometry(0.05, 0.045, 0.52, 6), 0x6b5d4d);
      leg.translate(s * 0.19, 0.26, zz); parts.push(leg);
    }
  }
  const tail = tinted(new THREE.ConeGeometry(0.07, 0.28, 6), 0xe8e2d4);
  tail.rotateX(Math.PI); tail.translate(0, 0.9, -0.6); parts.push(tail);
  const merged = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  return merged;
}

export class HighRidgeGoatLead implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private herd: Herd | null = null; // real animals (AnimalKit) in place of the boxes; ?animals=0 = boxes
  private disposed = false;
  private groundY = 104.4;
  private penY = 104.4;
  private myGeos: THREE.BufferGeometry[] = [];
  private goats!: InstBatch;
  private leadMark!: InstHandle;
  private penRing!: InstHandle;
  private startRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb02e', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private goatsArr: Goat[] = [];
  private penSlots: { x: number; z: number }[] = [];
  private car: unknown = null;

  private running = false;
  private penning = false;
  private left = RUN_S;
  private done = 0;
  private checkAcc = 0;
  private leadScatterT = 0;
  private leadCd = 0;
  private followCd = 0;
  private idleT = 0;

  constructor(private game: Game) {
    (game as any).highRidgeGoatLead = this;
    this.group.name = 'high-ridge-goat-lead';
    this.game.gfx.scene.add(this.group);
    this.groundY = this.heightAt(CX, CZ);
    this.penY = this.heightAt(PEN_X, PEN_Z);
    for (let i = 0; i < N_GOATS; i++) {
      const a = (i / N_GOATS) * Math.PI * 2;
      this.penSlots.push({ x: PEN_X + Math.cos(a) * 2.4, z: PEN_Z + Math.sin(a) * 2.4 });
    }
    this.build();
    this.spawnIdle();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private heightAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 104.4;
  }

  private build() {
    const gy = this.groundY;
    props.add(this.group, 'stall', { x: CX, y: gy, z: CZ, rotY: -Math.PI / 2, text: 'GOAT LEAD', color: 0xd8a53a });
    props.add(this.group, 'crates', { x: CX - 3.4, y: gy, z: CZ - 2.4, rotY: 0.4, color: 0x8a6a40 });
    props.add(this.group, 'neon', { x: CX + 0.5, y: gy + 3.6, z: CZ + 2.4, text: 'GOATS', color: 0xffb02e });
    props.add(this.group, 'lamp', { x: CX + 3.6, y: gy, z: CZ + 2.2, color: 0xffd98a });
    props.add(this.group, 'barrels', { x: CX + 4.8, y: gy, z: CZ - 2.0, color: 0xb0502e });
    // pen fence: one merged mesh of 10 posts around the ring
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 + 0.3;
      const g = new THREE.CylinderGeometry(0.08, 0.08, 1.2, 5).toNonIndexed();
      g.translate(PEN_X + Math.cos(a) * PEN_R, this.penY + 0.6, PEN_Z + Math.sin(a) * PEN_R);
      parts.push(g);
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.myGeos.push(merged);
      const fence = new THREE.Mesh(merged, mats.std({ color: 0x7a5a34, roughness: 0.85 }));
      fence.castShadow = false;
      this.group.add(fence);
    }
    if (!inst.hasKind('hrgoat')) {
      const geo = goatGeometry();
      if (geo) inst.defineKind('hrgoat', geo, mats.std({ vertexColors: true, roughness: 0.9 }));
    }
    this.goats = inst.batch('hrgoat', N_GOATS, { owner: this.group });
    this.goats.setColorAt(0, _c.setHex(0xff9a3c)); // lead goat reads orange, followers stay pale
    this.herd = dress(this.goats, 'goat', { trial: true, owner: this.group, colors: [0xb0703a, 0xf2ede2, 0xd8cdbb, 0x8a7a68] });
    this.leadMark = inst.add('orb', { x: HOME_X, y: this.groundY + 1.6, z: HOME_Z, scale: 0.35, color: 0xff8a2a, owner: this.group });
    this.penRing = inst.add('ring', { x: PEN_X, y: this.penY + 0.06, z: PEN_Z, scale: PEN_R, color: 0xffb02e, owner: this.group });
    this.startRing = inst.add('ring', { x: CX, y: gy + 0.06, z: CZ, scale: 1.6, color: 0xffb02e, owner: this.group });
    try {
      if (typeof (this.game as any).spawnVehicle === 'function') {
        this.car = this.game.spawnVehicle('van', new THREE.Vector3(CX + 9, gy + 0.9, CZ - 4), -Math.PI / 2, 0xc98a2e);
      }
    } catch { this.car = null; }
  }

  private slotBehind(i: number, lx: number, lz: number, lh: number): { x: number; z: number } {
    const row = Math.floor((i - 1) / 3), col = (i - 1) % 3 - 1;
    const back = 2.4 + row * 2.1, side = col * 1.5;
    const fx = Math.sin(lh), fz = Math.cos(lh);
    return { x: lx - fx * back + fz * side, z: lz - fz * back - fx * side };
  }

  private spawnIdle() {
    this.goatsArr.length = 0;
    this.goatsArr.push({ x: HOME_X, z: HOME_Z, heading: 0.4, fleeT: 0, fx: 0, fz: 0 });
    for (let i = 1; i < N_GOATS; i++) {
      const s = this.slotBehind(i, HOME_X, HOME_Z, 0.4);
      this.goatsArr.push({ x: s.x, z: s.z, heading: 0.4, fleeT: 0, fx: 0, fz: 0 });
    }
  }

  private spawnHerd() {
    const lx = CX - 34 + (this.done % 2 === 1 ? -8 : 0);
    const lz = CZ + (this.done % 2 === 1 ? 10 : -10);
    const lh = -1.1 + this.done * 0.3;
    this.goatsArr.length = 0;
    this.goatsArr.push({ x: lx, z: lz, heading: lh, fleeT: 0, fx: 0, fz: 0 });
    for (let i = 1; i < N_GOATS; i++) {
      const s = this.slotBehind(i, lx, lz, lh);
      this.goatsArr.push({ x: s.x, z: s.z, heading: lh, fleeT: 0, fx: 0, fz: 0 });
    }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.running; }
  start() { this.begin(); }
  stop() { this.end(false); }

  private begin() {
    if (this.running) return;
    this.running = true; this.penning = false;
    this.left = RUN_S; this.done = 0;
    this.checkAcc = 0; this.leadScatterT = 0; this.leadCd = 0; this.followCd = 0;
    this.penRing.setColor(0xffb02e);
    this.spawnHerd();
    this.game.bus.emit('mission', { kind: 'start', id: 'high-ridge-goat-lead', text: 'Pen 4 herds - cut off the lead goat' });
    this.game.hud.toast('HIGH RIDGE GOAT LEAD', `Pen ${NEED} herds in ${RUN_S / 60} minutes - pays ${PAY.gig} dollars`);
  }

  private end(ok: boolean) {
    if (!this.running) return;
    this.running = false; this.penning = false;
    this.setHud('');
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'high-ridge-goat-lead', text: `All ${NEED} herds penned - +${PAY.gig} dollars` });
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'high ridge goat lead' });
      this.game.hud.toast('ALL FOUR PENNED', `+${PAY.gig} dollars - the herd walked itself in`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'high-ridge-goat-lead' });
    }
    this.spawnIdle();
  }

  private penalize(label: string, detail: string) {
    this.left = Math.max(0, this.left - PENALTY_S);
    this.game.hud.toast(label, detail);
    if (this.left <= 0) { this.end(false); this.game.hud.toast('OUT OF TIME', 'The herds drifted home'); }
  }

  private scarePeds(x: number, z: number) {
    try { (this.game as any).pedestrians?.scare?.(_v.set(x, this.heightAt(x, z) + 1, z), 12); } catch { /* optional */ }
  }

  // 10 Hz only in a run: pen entry, follower chase, lead scatter
  private check() {
    if (!this.running || !this.goatsArr.length) return;
    const p = this.game.player.position;
    const lead = this.goatsArr[0];
    const dLead = Math.hypot(p.x - lead.x, p.z - lead.z);
    const dPen = Math.hypot(lead.x - PEN_X, lead.z - PEN_Z);
    if (dLead < 3.2 && this.leadCd <= 0) {
      this.leadCd = 5; this.leadScatterT = 3;
      this.penning = false;
      lead.heading = Math.atan2(lead.x - p.x, lead.z - p.z);
      this.scarePeds(lead.x, lead.z);
      this.penalize('LEAD SCATTERED!', `Too close to the lead goat - minus ${PENALTY_S} seconds`);
      return;
    }
    if (!this.penning && this.followCd <= 0) {
      for (let i = 1; i < this.goatsArr.length; i++) {
        const g = this.goatsArr[i];
        if (Math.hypot(p.x - g.x, p.z - g.z) < 4.0) {
          this.followCd = 5; g.fleeT = 2;
          g.fx = g.x - p.x; g.fz = g.z - p.z;
          const l = Math.hypot(g.fx, g.fz) || 1; g.fx /= l; g.fz /= l;
          this.leadScatterT = Math.max(this.leadScatterT, 1.2); // the panic runs up the line
          this.penalize('FOLLOWER CHASED!', `Chase the lead, not the flock - minus ${PENALTY_S} seconds`);
          return;
        }
      }
    }
    if (!this.penning && dPen < PEN_R) {
      this.penning = true;
      this.penRing.setColor(0x6dff7a);
      this.game.hud.toast('LEAD IN THE PEN', 'The herd is following - hold back and let them walk in');
      return;
    }
    if (this.penning) {
      if (dPen > PEN_R + 2.5) { this.penning = false; this.penRing.setColor(0xffb02e); return; }
      let inside = 0;
      for (const g of this.goatsArr) if (Math.hypot(g.x - PEN_X, g.z - PEN_Z) < PEN_R) inside++;
      if (inside >= N_GOATS) {
        this.penning = false; this.penRing.setColor(0xffb02e);
        this.done++;
        this.game.hud.toast(`HERD PENNED ${this.done} OF ${NEED}`, this.done >= NEED ? 'Pen full' : 'Next herd is up the slope');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: { x: PEN_X, y: this.penY + 2, z: PEN_Z } });
        if (this.done >= NEED) { this.end(true); return; }
        this.spawnHerd();
      }
    }
  }

  private turnToward(g: Goat, want: number, rate: number, d: number) {
    const off = Math.atan2(Math.sin(want - g.heading), Math.cos(want - g.heading));
    g.heading += off * Math.min(1, d * rate);
  }

  private stepLead(d: number) {
    const lead = this.goatsArr[0];
    let speed = this.running ? 2.0 : 1.1;
    if (this.penning) {
      const want = Math.atan2(PEN_X - lead.x, PEN_Z - lead.z);
      this.turnToward(lead, want, 2.4, d);
      speed = Math.hypot(PEN_X - lead.x, PEN_Z - lead.z) < 1 ? 0 : 1.4;
    } else if (this.leadScatterT > 0) {
      const p = this.game.player.position;
      this.turnToward(lead, Math.atan2(lead.x - p.x, lead.z - p.z), 4.5, d);
      speed = 8;
    } else if (!this.running) {
      this.idleT += d;
      this.turnToward(lead, Math.sin(this.idleT * 0.45) * 1.2 + 0.6, 1.2, d);
      const ox = lead.x - HOME_X, oz = lead.z - HOME_Z;
      if (ox * ox + oz * oz > 20 * 20) this.turnToward(lead, Math.atan2(-ox, -oz), 2, d);
    } else {
      const p = this.game.player.position;
      let want = Math.sin(this.game.time * 0.3) * 0.9 - 0.5; // lazy graze heading
      const dp = Math.hypot(lead.x - p.x, lead.z - p.z);
      if (dp < FLEE_R) {
        const ahead = Math.sin(lead.heading) * (p.x - lead.x) + Math.cos(lead.heading) * (p.z - lead.z);
        let w = 1 - dp / FLEE_R;
        if (ahead > 0) w = Math.min(1, w * 1.5); // player in front: the lead turns away hardest
        const flee = Math.atan2(lead.x - p.x, lead.z - p.z);
        want = flee * w + want * (1 - w);
        if (dp < 8) speed = 4.6;
      }
      const ox = lead.x - (CX - 12), oz = lead.z - CZ;
      if (ox * ox + oz * oz > 48 * 48) want = Math.atan2(-ox, -oz);
      this.turnToward(lead, want, 2.2, d);
    }
    lead.x += Math.sin(lead.heading) * speed * d;
    lead.z += Math.cos(lead.heading) * speed * d;
  }

  private stepFollowers(d: number) {
    const lead = this.goatsArr[0];
    for (let i = 1; i < this.goatsArr.length; i++) {
      const g = this.goatsArr[i];
      if (g.fleeT > 0) {
        g.x += g.fx * 5.5 * d; g.z += g.fz * 5.5 * d;
        this.turnToward(g, Math.atan2(g.fx, g.fz), 4, d);
        continue;
      }
      const t = this.penning ? this.penSlots[i] : this.slotBehind(i, lead.x, lead.z, lead.heading);
      const dx = t.x - g.x, dz = t.z - g.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.35) continue;
      this.turnToward(g, Math.atan2(dx, dz), 3.5, d);
      const speed = Math.max(0.5, Math.min(4.4, dist * 1.3));
      g.x += Math.sin(g.heading) * speed * d;
      g.z += Math.cos(g.heading) * speed * d;
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const cdx = cam.x - CX, cdz = cam.z - CZ;
    if (cdx * cdx + cdz * cdz > NEAR * NEAR) { this.setHud(''); this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const p = this.game.player?.position;
    const onFoot = !!p && !this.game.player.vehicle && !this.game.dead;
    if (onFoot && this.open()) this.game.frameBlips.push(this.blip);

    if (!this.goatsArr.length) this.spawnIdle();
    if (this.running) {
      this.left -= d;
      if (this.left <= 0) { this.end(false); this.game.hud.toast('OUT OF TIME', 'The herds drifted home'); return; }
      this.leadScatterT = Math.max(0, this.leadScatterT - d);
      this.leadCd = Math.max(0, this.leadCd - d);
      this.followCd = Math.max(0, this.followCd - d);
      this.checkAcc += d;
      if (this.checkAcc >= CHECK_S) { this.checkAcc = 0; this.check(); if (!this.running) return; }
      this.stepLead(d);
      this.stepFollowers(d);
      const mins = Math.floor(this.left / 60), secs = Math.floor(this.left % 60);
      this.setHud(this.penning
        ? `LEAD IN THE PEN - let the herd follow - ${mins}:${secs < 10 ? '0' : ''}${secs}`
        : `HERDS ${this.done}/${NEED} - cut off the lead goat - ${mins}:${secs < 10 ? '0' : ''}${secs}`);
    } else {
      this.stepLead(d);
      this.stepFollowers(d);
      if (onFoot && this.open() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'high-ridge-goat-lead', x: CX, y: this.groundY + 1, z: CZ, r: 4, priority: 3,
          label: `Lead the goats - pen ${NEED} herds, ${PAY.gig} dollars`,
          act: () => this.begin(),
        });
        this.setHud(`GOATS ${OPEN_H}:00-${CLOSE_H}:00 - cut off the lead goat, not the flock`);
      } else this.setHud('');
    }

    for (let i = 0; i < this.goatsArr.length && i < N_GOATS; i++) {
      const g = this.goatsArr[i];
      _m.makeRotationY(g.heading);
      _m.setPosition(g.x, this.heightAt(g.x, g.z), g.z);
      this.goats.setMatrixAt(i, _m);
    }
    const lead = this.goatsArr[0];
    if (lead) this.leadMark.set(lead.x, this.heightAt(lead.x, lead.z) + 1.55, lead.z, 0.35);
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      running: this.running, penning: this.penning, done: this.done,
      left: Math.round(this.left), open: this.open(),
      leadX: this.goatsArr[0]?.x ?? 0, leadZ: this.goatsArr[0]?.z ?? 0,
      penX: PEN_X, penZ: PEN_Z, goats: this.goatsArr.length,
    };
  }

  dispose() {
    this.disposed = true;
    this.herd?.dispose();
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.goats?.dispose();
    this.leadMark?.remove();
    this.penRing?.remove();
    this.startRing?.remove();
    if (this.car && typeof (this.game as any).removeVehicle === 'function' && (this.car as any).destroyed !== true) {
      try { this.game.removeVehicle(this.car as any); } catch { /* already gone */ }
    }
    this.car = null;
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).highRidgeGoatLead;
  }
}
