import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';

// Skydiving Mailman (S1419): the fun is falling with steering - the wind pushes
// the canopy sideways, you lean to correct, and each mailbox is a moving target
// (in wind space) you must line up before the parachute floor. Start on foot at
// the post kiosk on the pavement at (95, 259), 13 m from both roads, 09:00-17:00: a 3-minute run, 5 drops
// from 80 m over 5 blipped mailboxes. Landing in a mailbox pays PAY.petty, a
// street landing costs 10 s, all five pays PAY.gig. Keyboard A/D + W/S lean;
// phones tap the "lean into the wind" offer and the fall plays itself.
// Wind comes from game.weather?.wind (1 Hz sample); without it a local wind
// timer takes over. One canopy mesh, one mailbox InstBatch, one blip.
const CX = 95, CZ = 259;
const NEAR = 280;
const OPEN_H = 9, CLOSE_H = 17;
const RUN_S = 180, START_Y = 80, FLOOR_Y = 18;
const HIT_R = 1.8, STREET_R = 5;
const MAIL: { x: number; z: number }[] = [
  { x: 69, z: 259 }, { x: 69, z: 233 }, { x: 95, z: 233 }, { x: 82, z: 259 }, { x: 82, z: 233 },
];

const _col = new THREE.Color();
const _m = new THREE.Matrix4();

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _col.setHex(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _col.r; arr[i * 3 + 1] = _col.g; arr[i * 3 + 2] = _col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

function merged(parts: THREE.BufferGeometry[]): THREE.Mesh | null {
  const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
  parts.forEach((p) => p.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.15 }));
  mesh.castShadow = false;
  mesh.userData.noBatch = true;
  return mesh;
}

export class SkydivingMailman implements System {
  static anchor = { x: CX, z: CZ, r: 160 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private leg = 0;
  private delivered = 0;
  private misses = 0;
  private px = CX; private py = 14; private pz = CZ;
  private vx = 0; private vz = 0;
  private leanT = 0; private leanX = 0; private leanZ = 0;
  private windX = 1.5; private windZ = 0.8; private windLocal = false;
  private windAng = 0.6; private windSpd = 3;
  private hzAcc = 0;
  private canopy: THREE.Mesh | null = null;
  private boxes: InstBatch | null = null;
  private ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).skydivingMailman = this;
    this.group.name = 'skydiving-mailman';
    game.gfx.scene.add(this.group);
    this.buildKiosk();
    this.buildCanopy();
    this.buildMailboxes();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'skydivingmailman', name: 'SKYDIVE POST', glyph: 'M', bg: '#c0392b',
        rows: () => [{
          t: 'Skydiving Mailman',
          s: this.active ? `Drop ${this.leg + 1}/5 - ${this.delivered} delivered - ${Math.ceil(this.timeLeft)}s` : (this.isOpen() ? `09:00-17:00 - 5 drops from 80 m, gig ${PAY.gig} dollars` : 'Drops run 09:00-17:00'),
          act: () => this.startDrop(false),
        }],
      });
    } catch { /* phone optional */ }
  }

  private buildKiosk() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); parts.push(paint(g, hex));
    };
    box(4.4, 2.6, 3.2, CX, 1.3, CZ, 0xb03a2e);            // post kiosk
    box(5, 0.35, 3.8, CX, 2.75, CZ, 0x6b4a2e);            // roof slab
    box(3.2, 1.1, 0.2, CX, 1.8, CZ + 1.65, 0xffd23f);     // sign board
    box(3.2, 1.1, 0.2, CX, 1.8, CZ - 1.65, 0xffd23f);
    box(1.6, 0.9, 0.9, CX - 3.6, 0.45, CZ + 1, 0x2a5f9e);  // parcel crates
    box(1.2, 0.7, 0.8, CX + 3.6, 0.35, CZ - 1, 0x2a5f9e);
    box(0.25, 5.4, 0.25, CX + 4.4, 2.7, CZ + 2, 0x8a8f96); // windsock pole
    const sock = new THREE.ConeGeometry(0.45, 1.8, 8); sock.rotateZ(Math.PI / 2); sock.translate(CX + 5.3, 5.1, CZ + 2); parts.push(paint(sock, 0xff8c1a));
    box(0.5, 1, 0.5, CX - 3.4, 0.5, CZ - 2.4, 0x3b2a1c);    // post stand
    const m = merged(parts);
    if (m) { m.receiveShadow = true; this.group.add(m); }
  }

  private buildCanopy() {
    const parts: THREE.BufferGeometry[] = [];
    const dome = new THREE.SphereGeometry(2.6, 12, 7, 0, Math.PI * 2, 0, Math.PI * 0.55);
    dome.scale(1, 0.55, 1); dome.translate(0, 3.4, 0); parts.push(paint(dome, 0xffd23f));
    const bag = new THREE.BoxGeometry(0.9, 1.3, 0.6); bag.translate(0, 0.6, 0); parts.push(paint(bag, 0xb03a2e));
    const body = new THREE.CapsuleGeometry(0.32, 0.9, 4, 8); body.translate(0, -0.5, 0); parts.push(paint(body, 0x2a5f9e));
    for (const s of [-1, 1]) {
      const line = new THREE.CylinderGeometry(0.03, 0.03, 2.6, 5);
      line.translate(0, 1.3, 0); line.rotateZ(s * 0.55); line.translate(s * 1.1, 1.5, 0); parts.push(paint(line, 0xeeeeee));
    }
    const m = merged(parts);
    if (m) { this.canopy = m; this.canopy.position.set(this.px, this.py, this.pz); this.group.add(m); }
  }

  private buildMailboxes() {
    this.boxes = inst.batch('box', MAIL.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.9, 1.1, 0.9) });
    for (let i = 0; i < MAIL.length; i++) {
      _m.makeTranslation(MAIL[i].x, 0.55, MAIL[i].z);
      this.boxes.setMatrixAt(i, _m);
      this.boxes.setColorAt(i, _col.setHex(0x2a5f9e));
    }
    // a flag pole + flag on each mailbox, merged into one static mesh
    const parts: THREE.BufferGeometry[] = [];
    for (const mb of MAIL) {
      const pole = new THREE.CylinderGeometry(0.04, 0.04, 1.5, 6); pole.translate(mb.x + 0.55, 0.75, mb.z); parts.push(paint(pole, 0x8a8f96));
      const flag = new THREE.BoxGeometry(0.5, 0.3, 0.03); flag.translate(mb.x + 0.8, 1.35, mb.z); parts.push(paint(flag, 0xffd23f));
    }
    const m = merged(parts);
    if (m) this.group.add(m);
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private onFoot(): boolean { return !this.game.player.vehicle && !this.game.dead; }

  start() { this.startDrop(true); }
  stop() { if (this.active) this.end(false, 'Called off'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy(): boolean { return this.active; }

  private startDrop(force: boolean) {
    if (this.active || this.disposed) return;
    if (!force && !this.isOpen()) { this.game.hud.toast('POST OFFICE CLOSED', `Drops run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!this.onFoot()) { this.game.hud.toast('ON FOOT FIRST', 'Skydiving mail runs on foot'); return; }
    this.active = true; this.timeLeft = RUN_S; this.leg = 0; this.delivered = 0; this.misses = 0;
    this.hzAcc = 0; this.leanT = 0;
    this.sampleWind();
    if (this.boxes) for (let i = 0; i < MAIL.length; i++) this.boxes.setColorAt(i, _col.setHex(0x2a5f9e));
    this.beginLeg();
    this.game.bus.emit('mission', { kind: 'start', id: 'skydiving-mailman', text: 'Skydiving Mailman: 5 drops, steer the wind' });
    this.game.hud.toast('SKYDIVE POST', `5 mailboxes from 80 m in ${RUN_S}s - lean into the wind`);
    this.playSfx('bong_001.ogg');
  }

  private beginLeg() {
    const t = MAIL[this.leg];
    // Start upwind of the target: the wind carries you in, the lean corrects it.
    this.px = t.x - this.windX * 6; this.pz = t.z - this.windZ * 6;
    this.py = START_Y; this.vx = 0; this.vz = 0; this.leanT = 0;
    this.game.player.position.set(this.px, this.py, this.pz);
  }

  private end(win: boolean, reason: string) {
    if (!this.active) return;
    this.active = false;
    this.py = 14; this.px = CX; this.pz = CZ;
    this.game.player.position.set(CX, 1, CZ);
    this.setHud('');
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'skydiving-mailman' });
    if (win) this.game.hud.toast('ROUTE COMPLETE', `All 5 delivered - +${PAY.gig} dollars`);
    else if (reason) this.game.hud.toast('ROUTE FAILED', reason);
  }

  private resolveLanding() {
    const t = MAIL[this.leg];
    const dx = this.px - t.x, dz = this.pz - t.z;
    if (dx * dx + dz * dz < HIT_R * HIT_R) {
      this.delivered++;
      if (this.boxes) this.boxes.setColorAt(this.leg, _col.setHex(0x3cdc5a));
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'skydiving mailman delivery' });
      this.game.hud.toast(`LETTER ${this.delivered}/5`, `In the box - +${PAY.petty} dollars`);
      this.playSfx('confirmation_001.ogg');
    } else if (this.onStreet()) {
      this.misses++; this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('STREET LANDING', 'Letter lost in the gutter - -10 seconds');
      this.playSfx('error_001.ogg');
    } else {
      this.misses++;
      this.game.hud.toast('LETTER MISSED', 'Off the box - next drop');
    }
    this.leg++;
    if (this.delivered >= MAIL.length) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'skydiving mailman gig' });
      this.end(true, '');
      return;
    }
    if (this.leg >= MAIL.length) { this.end(false, 'Route over - not all five delivered'); return; }
    this.beginLeg();
  }

  private onStreet(): boolean {
    const mod = (v: number) => { const r = ((v % 82) + 82) % 82; return Math.min(r, 82 - r); };
    return mod(this.px) < STREET_R || mod(this.pz) < STREET_R;
  }

  private sampleWind() {
    const w = (this.game as any).weather?.wind;
    if (w && typeof w.x === 'number' && typeof w.z === 'number' && (w.x || w.z)) {
      const sp = Math.hypot(w.x, w.z);
      if (sp > 0.1) { this.windX = Math.max(-7, Math.min(7, w.x)); this.windZ = Math.max(-7, Math.min(7, w.z)); this.windLocal = false; return; }
    }
    // local fallback: wind veers slowly, gusts between 2 and 6.5 m/s
    this.windLocal = true;
    this.windAng += (Math.random() - 0.5) * 0.35;
    this.windSpd = Math.max(2, Math.min(6.5, this.windSpd + (Math.random() - 0.5) * 1.6));
    this.windX = Math.cos(this.windAng) * this.windSpd;
    this.windZ = Math.sin(this.windAng) * this.windSpd;
  }

  private stepFall(d: number) {
    const ax = this.game.input.axis('KeyA', 'KeyD');
    const az = this.game.input.axis('KeyS', 'KeyW');
    this.leanT = Math.max(0, this.leanT - d);
    const lx = ax + (this.leanT > 0 ? this.leanX : 0);
    const lz = az + (this.leanT > 0 ? this.leanZ : 0);
    const tx = this.windX + lx * 9, tz = this.windZ + lz * 9;
    this.vx += (tx - this.vx) * Math.min(1, d * 2.2);
    this.vz += (tz - this.vz) * Math.min(1, d * 2.2);
    this.px += this.vx * d; this.pz += this.vz * d;
    // parachute floor: gentle below 18 m, but the mailbox is the only safe slot
    const sink = this.py > FLOOR_Y ? 6.5 : 4.2;
    this.py -= sink * d;
    const p = this.game.player.position;
    p.set(this.px, Math.max(this.py, 0.6), this.pz);
    if (this.py <= 1.2) { this.py = 1.2; this.resolveLanding(); }
  }

  private playSfx(name: string) {
    try { (this.game as any).audio?.play?.(`/assets/audio/kenney-interface-sounds/${name}`, { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) }); } catch { /* sound optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const nearCam = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = nearCam;
    if (!nearCam) return;

    this.hzAcc += d;
    if (this.hzAcc >= 1) { this.hzAcc = 0; this.sampleWind(); }

    if (!this.active) {
      this.py = 13 + Math.sin(this.game.time * 1.1) * 0.7;
      this.px = CX + Math.sin(this.game.time * 0.3) * 2; this.pz = CZ;
      if (this.canopy) { this.canopy.position.set(this.px, this.py, this.pz); this.canopy.rotation.set(0.08, this.game.time * 0.4, 0.08); }
      this.ring.set(CX, 0.06, CZ, 3 + Math.sin(this.game.time * 2) * 0.4);
      const p = this.game.player.position;
      const nearKiosk = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
      this.setHud(nearKiosk ? (this.isOpen() ? 'Skydiving Mailman - take the drop' : `Drops run ${OPEN_H}:00-${CLOSE_H}:00`) : '');
      const inter = (this.game as any).interact;
      if (inter && typeof inter.offer === 'function' && nearKiosk && this.onFoot()) {
        inter.offer({
          id: 'skydiving-mailman-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
          label: this.isOpen() ? `Take the drop - 5 mailboxes, ${PAY.gig} dollars gig` : `Drops open ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => this.startDrop(false),
        });
      }
      return;
    }

    this.stepFall(d);
    if (!this.active) return;
    if (this.canopy) {
      this.canopy.position.set(this.px, this.py + 2.2, this.pz);
      this.canopy.rotation.set(this.vz * 0.03, Math.atan2(this.vx, this.vz) || 0, -this.vx * 0.03);
    }
    const t = MAIL[this.leg];
    this.ring.set(t.x, 0.06, t.z, 1.8 + Math.sin(this.game.time * 5) * 0.25);
    this.blip.x = t.x; this.blip.z = t.z;
    this.game.frameBlips.push(this.blip);
    const wdir = Math.abs(this.windX) >= Math.abs(this.windZ) ? (this.windX >= 0 ? 'east' : 'west') : (this.windZ >= 0 ? 'south' : 'north');
    this.setHud(`MAILMAN ${this.leg + 1}/5 - delivered ${this.delivered} - ${Math.ceil(this.timeLeft)}s - ${Math.round(this.py)} m - wind ${wdir} ${Math.hypot(this.windX, this.windZ).toFixed(1)} - lean ${Math.abs(this.windX) >= Math.abs(this.windZ) ? (this.windX >= 0 ? 'left' : 'right') : (this.windZ >= 0 ? 'back' : 'forward')}`);
    // lean offer: one tap leans the canopy into the wind for 2.5 s
    const inter = (this.game as any).interact;
    if (inter && typeof inter.offer === 'function' && this.py > 10) {
      const intoX = this.windX >= 0 ? -1 : 1, intoZ = this.windZ >= 0 ? -1 : 1;
      const domX = Math.abs(this.windX) >= Math.abs(this.windZ);
      inter.offer({
        id: 'skydiving-mailman-lean', x: this.px, y: this.py, z: this.pz, r: 30, priority: 5,
        label: `Lean ${domX ? (intoX < 0 ? 'left' : 'right') : (intoZ < 0 ? 'back' : 'forward')} into the wind`,
        act: () => { this.leanX = domX ? intoX : 0; this.leanZ = domX ? 0 : intoZ; this.leanT = 2.5; },
      });
    }
    this.timeLeft -= d;
    if (this.active && this.timeLeft <= 0) this.end(false, 'Out of time - the post ran late');
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, leg: this.leg, delivered: this.delivered,
      misses: this.misses, timeLeft: Math.ceil(this.timeLeft), open: this.isOpen(),
      pos: [Math.round(this.px * 10) / 10, Math.round(this.py * 10) / 10, Math.round(this.pz * 10) / 10],
      wind: [Math.round(this.windX * 100) / 100, Math.round(this.windZ * 100) / 100],
      windLocal: this.windLocal, mailboxes: MAIL.length,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.boxes?.dispose(); this.boxes = null;
    this.ring.remove();
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).skydivingMailman;
  }
}
