/**
 * S806 [wild] - Paper Plane Postal: fold, fly, deliver the odd.
 * On the pavement south of the Office (41, 56), hours 10:00-16:00 an interact.offer
 * starts a 4-minute postal run: 5 blipped drop points in order. Hold to work
 * 1 s to fold and launch a paper plane (one inst disc batch, at most 5 planes);
 * each delivery pays PAY.petty and a perfect fold (20%) pays double. A gust
 * (40% per drop) blows a plane astray - hold to work 1 s near it to guide it
 * back or it lands in the harbour and the drop is lost. All 5 delivered in
 * time pays PAY.gig. Live wind from game.weather; FerryFleet checked with ?.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const HX = 41, HZ = 56; // pavement south of the Office hub
const NEAR = 600;
const RUN_SECONDS = 240;
const COUNT = 5;
const GUST_SECONDS = 12;
const HARBOUR = { x: 41, z: -38 };

interface Drop {
  x: number; z: number; name: string;
  tx: number; tz: number; // landing pad offset from the launch ring
  gust: boolean; perfect: boolean; done: boolean; lost: boolean; guided: boolean; gustHit: boolean;
}

const DROPS: Array<Omit<Drop, 'gust' | 'perfect' | 'done' | 'lost' | 'guided' | 'gustHit'>> = [
  { x: 63, z: 31, name: 'Post Box', tx: 8, tz: -10 },
  { x: 19, z: 34, name: 'Bakery Door', tx: -9, tz: -8 },
  { x: 60, z: 63, name: 'Market Stall', tx: 10, tz: 9 },
  { x: 23, z: 60, name: 'Library Steps', tx: -10, tz: 8 },
  { x: 41, z: 16, name: 'Square Fountain', tx: 0, tz: -13 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}

export class PaperPlanePostal implements System {
  static anchor = { x: HX, z: HZ, r: 90 };
  private group = new THREE.Group();
  private hubRing!: InstHandle;
  private dropRing!: InstHandle;
  private planes!: InstBatch;
  private blip: Blip = { x: HX, z: HZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: 'fold' | 'fly' | 'gust' = 'fold';
  private index = 0;
  private timeLeft = 0;
  private runs = 0;
  private delivered = 0;
  private drops: Drop[] = [];
  private flyT = 0;
  private flyDur = 7;
  private gustLeft = 0;
  private px = HX; private py = 2; private pz = HZ; // flying plane position
  private sx = 0; private sz = 0; // launch point for the current flight
  private ferryLive = false;
  private signMat = mats.unique({ color: 0x20140a, emissive: 0xffd23f, emissiveIntensity: 1 });
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _e = new THREE.Euler();
  private _p = new THREE.Vector3();
  private _s = new THREE.Vector3(0.8, 0.8, 0.8);
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).paperPlanePostal = this;
    this.group.name = 'paper-plane-postal';
    game.gfx.scene.add(this.group);
    this.build();
    this.hubRing = inst.add('ring', { x: HX, y: 0.06, z: HZ, scale: 3, color: 0xffd23f, owner: this.group, visible: false });
    this.dropRing = inst.add('ring', { x: HX, y: 0.06, z: HZ, scale: 2.4, color: 0x3cdc5a, owner: this.group, visible: false });
    this.planes = inst.batch('disc', COUNT, { owner: this.group });
    this.planes.count = COUNT;
    for (let i = 0; i < COUNT; i++) this.placePlane(i, HX, -5, HZ, 0);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe2a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'You went down mid-run'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'paper-planes', name: 'PAPER POSTAL', glyph: 'P', bg: '#c0392b',
        rows: () => [
          { t: 'Paper Plane Postal', s: this.active ? `Drop ${this.index + 1}/${COUNT} - ${Math.ceil(this.timeLeft)}s left` : '10:00-16:00, 5 drops, finish pays gig', c: '#ffd23f' },
          { t: 'Start a postal run', s: this.active ? 'Run live' : `Each drop ${PAY.petty} dollars, perfect double, finish ${PAY.gig} dollars`, act: () => this.startRun() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // Folding table, post box, paper stacks, canopy and rope posts at the hub.
    part(parts, new THREE.BoxGeometry(4.2, 0.12, 1.6), 0x8a5a34, HX - 2, 0.95, HZ);
    for (const dx of [-1.8, 1.8]) for (const dz of [-0.6, 0.6]) part(parts, new THREE.BoxGeometry(0.14, 0.95, 0.14), 0x5a3a1e, HX - 2 + dx, 0.48, HZ + dz);
    part(parts, new THREE.BoxGeometry(3.6, 0.06, 1.3), 0xf2ecd8, HX - 2, 1.03, HZ);
    part(parts, new THREE.BoxGeometry(1.1, 1.5, 0.7), 0x2a6fd8, HX + 2.4, 0.75, HZ);
    part(parts, new THREE.BoxGeometry(1.3, 0.12, 0.9), 0x1c4a96, HX + 2.4, 1.55, HZ);
    part(parts, new THREE.BoxGeometry(0.9, 0.22, 0.6), 0xffffff, HX - 2, 1.12, HZ - 0.3, 0.4);
    part(parts, new THREE.BoxGeometry(0.8, 0.22, 0.55), 0xffe9a8, HX - 2.3, 1.12, HZ + 0.25, -0.3);
    part(parts, new THREE.BoxGeometry(0.7, 0.22, 0.5), 0xa8d8ff, HX - 1.6, 1.12, HZ + 0.3, 0.2);
    part(parts, new THREE.BoxGeometry(3.2, 0.3, 1.1), 0x6b4a2e, HX - 2, 2.5, HZ);
    part(parts, new THREE.BoxGeometry(3.4, 0.06, 1.3), 0xffd23f, HX - 2, 2.68, HZ);
    for (const dx of [-1.6, 1.6]) for (const dz of [-0.6, 0.6]) part(parts, new THREE.CylinderGeometry(0.07, 0.07, 2.5, 6), 0x6b4a2e, HX - 2 + dx, 1.25, HZ + dz);
    for (const [dx, dz] of [[5, -3], [-5, 3], [5, 3], [-5, -3]] as const) part(parts, new THREE.CylinderGeometry(0.06, 0.06, 1, 6), 0x8a939c, HX + dx, 0.5, HZ + dz);
    part(parts, new THREE.BoxGeometry(7, 0.04, 7), 0xd9cfa8, HX, 0.03, HZ);
    // Drop pads: small paper stacks ringing each landing target.
    for (const d of DROPS) part(parts, new THREE.BoxGeometry(1.2, 0.18, 0.9), 0xf2ecd8, d.x + d.tx, 0.1, d.z + d.tz, 0.3);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.name = 'paper-postal-hub'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sign = new THREE.Mesh(new THREE.BoxGeometry(3.6, 1, 0.15), this.signMat);
    sign.position.set(HX - 2, 3.4, HZ); sign.castShadow = false;
    this.group.add(sign);
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 16; }

  private windSpeed(): number {
    const w: THREE.Vector3 | undefined = (this.game as any).weather?.wind;
    return w ? Math.hypot(w.x, w.z) : 1.5;
  }

  private startRun() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - HX, p.z - HZ) > 8) { this.game.hud.toast('PAPER POSTAL', 'Go to the pavement post south of the Office first'); return; }
    if (!this.openHours()) { this.game.hud.toast('PAPER POSTAL CLOSED', 'Open 10:00-16:00'); return; }
    try {
      const ferry = this.game.feature<{ debug?: () => { active?: boolean } }>('FerryFleet');
      this.ferryLive = typeof ferry?.debug === 'function' ? ferry.debug().active === true : false;
    } catch { this.ferryLive = false; }
    this.drops = DROPS.map((d) => ({ ...d, gust: Math.random() < 0.4, perfect: Math.random() < 0.2, done: false, lost: false, guided: false, gustHit: false }));
    if (!this.drops.some((d) => d.gust)) this.drops[Math.floor(Math.random() * COUNT)].gust = true;
    if (!this.drops.some((d) => d.perfect)) this.drops[Math.floor(Math.random() * COUNT)].perfect = true;
    this.index = 0; this.phase = 'fold'; this.timeLeft = RUN_SECONDS; this.delivered = 0; this.active = true; this.runs++;
    this.game.bus.emit('mission', { kind: 'start', id: 'paper-plane-postal', text: 'Deliver 5 paper planes' });
    this.game.hud.toast('POSTAL RUN!', `5 drops in 4 minutes - ${PAY.petty} dollars each, perfect fold double, finish ${PAY.gig} dollars${this.ferryLive ? ' - ferry out: harbour breeze' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showDrop();
  }

  private showDrop() {
    const d = this.drops[this.index];
    if (!d) return;
    this.blip.x = d.x; this.blip.z = d.z;
    this.blip.color = d.perfect ? '#ffd23f' : '#3cdc5a'; this.blip.size = 10;
    this.dropRing.set(d.x, 0.06, d.z, 2.4); this.dropRing.setColor(d.perfect ? 0xffd23f : 0x3cdc5a); this.dropRing.setVisible(true);
  }

  private launch() {
    const d = this.drops[this.index];
    if (!this.active || !d || this.phase !== 'fold') return;
    this.sx = d.x; this.sz = d.z; this.px = d.x; this.py = 2.2; this.pz = d.z;
    this.flyT = 0;
    const rain = ((this.game as any).weather?.cur?.rain ?? 0) as number;
    this.flyDur = 7 * (rain > 0.4 ? 1.15 : 1) + Math.min(1.5, this.windSpeed() * 0.15);
    this.phase = 'fly';
    this.game.hud.toast(`PLANE ${this.index + 1}/${COUNT} LAUNCHED!`, d.perfect ? 'PERFECT FOLD - this delivery pays double' : `${d.name} - watch for gusts`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private guideBack() {
    const d = this.drops[this.index];
    if (!this.active || !d || this.phase !== 'gust') return;
    d.guided = true; d.gustHit = true;
    this.sx = this.px; this.sz = this.pz;
    this.phase = 'fly'; this.flyT = 0.45; this.flyDur = 4.5;
    this.game.hud.toast('GUIDED BACK!', `Plane ${this.index + 1} is back on course for ${d.name}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private deliver() {
    const d = this.drops[this.index];
    if (!d) return;
    d.done = true; this.delivered++;
    const pay = d.perfect ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'paper plane delivery' });
    this.game.hud.toast(d.perfect ? `PERFECT FOLD PAYS DOUBLE - ${this.delivered}/${COUNT}` : `DELIVERED - ${this.delivered}/${COUNT}`, `+${pay} dollars - ${d.name}${d.guided ? ' after a gust rescue' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.advance();
  }

  private loseToHarbour() {
    const d = this.drops[this.index];
    if (!d) return;
    d.lost = true;
    this.game.hud.toast('LOST TO THE HARBOUR!', `${d.name} - the gust won, plane ${this.index + 1}/${COUNT} forfeited`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
    this.advance();
  }

  private advance() {
    this.index++;
    if (this.index >= COUNT) { this.finishRun(); return; }
    this.phase = 'fold';
    this.showDrop();
  }

  private finishRun() {
    if (this.delivered >= COUNT) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'paper postal run complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'paper-plane-postal', text: `All ${COUNT} planes delivered - +${PAY.gig} dollars` });
      this.game.hud.toast('RUN BANKED!', `All ${COUNT} drops delivered - +${PAY.gig} dollars. Fold again tomorrow`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'paper-plane-postal', text: `${this.delivered}/${COUNT} delivered` });
      this.game.hud.toast('RUN OVER', `${this.delivered}/${COUNT} delivered - no gig payout`);
    }
    this.endRun(true, '');
  }

  private endRun(_ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    this.dropRing.setVisible(false); this.hubRing.setVisible(false);
    for (let i = 0; i < COUNT; i++) this.placePlane(i, HX, -5, HZ, 0);
    this.setHud('');
    if (!_ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'paper-plane-postal', text: why }); this.game.hud.toast('RUN OVER', why); }
  }

  private placePlane(i: number, x: number, y: number, z: number, heading: number) {
    this._e.set(-0.55, heading, 0.25);
    this._q.setFromEuler(this._e);
    this._m.compose(this._p.set(x, y, z), this._q, this._s);
    this.planes.setMatrixAt(i, this._m);
    this.planes.setColorAt(i, this._c.set(i % 2 ? 0xffe9a8 : 0xffffff));
  }

  private updateFlight(dt: number) {
    const d = this.drops[this.index];
    if (!d) return;
    const w: THREE.Vector3 | undefined = (this.game as any).weather?.wind;
    if (this.phase === 'fly') {
      this.flyT += dt / this.flyDur;
      const t = Math.min(1, this.flyT);
      const wx = w ? w.x * 0.25 : 0, wz = w ? w.z * 0.25 : 0;
      this.px = this.sx + (d.x + d.tx - this.sx) * t + wx * t * 3;
      this.pz = this.sz + (d.z + d.tz - this.sz) * t + wz * t * 3;
      this.py = 2.2 + Math.sin(Math.min(1, t) * Math.PI) * 3.5;
      const heading = Math.atan2(d.x + d.tx - this.sx, d.z + d.tz - this.sz);
      this.placePlane(this.index, this.px, this.py, this.pz, heading + Math.sin(this.game.time * 9) * 0.12);
      this.blip.x = this.px; this.blip.z = this.pz; this.blip.color = d.perfect ? '#ffd23f' : '#ffffff'; this.blip.size = 9;
      this.game.frameBlips.push(this.blip);
      if (d.gust && !d.gustHit && t >= 0.35) {
        this.phase = 'gust'; this.gustLeft = GUST_SECONDS;
        this.game.hud.toast('GUST!', `Plane ${this.index + 1} is blown astray - guide it back in ${GUST_SECONDS}s or it hits the harbour`);
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
      } else if (t >= 1) {
        this.placePlane(this.index, d.x + d.tx, 0.2, d.z + d.tz, Math.atan2(d.tx, d.tz));
        this.deliver();
      }
      return;
    }
    // gust: plane drifts with the live wind toward the harbour
    this.gustLeft -= dt;
    const drift = 5 + (w ? Math.hypot(w.x, w.z) * 0.8 : 1.5);
    const hx = HARBOUR.x - this.px, hz = HARBOUR.z - this.pz;
    const len = Math.hypot(hx, hz) || 1;
    this.px += ((w ? w.x : 0) * 0.6 + (hx / len) * drift * 0.5) * dt;
    this.pz += ((w ? w.z : 0) * 0.6 + (hz / len) * drift * 0.5) * dt;
    this.py = Math.max(0.6, this.py - dt * 1.2);
    this.placePlane(this.index, this.px, this.py, this.pz, Math.atan2(hx, hz) + Math.sin(this.game.time * 7) * 0.3);
    this.blip.x = this.px; this.blip.z = this.pz; this.blip.color = '#ff5a3a'; this.blip.size = 11;
    this.game.frameBlips.push(this.blip);
    this.dropRing.set(this.px, 0.06, this.pz, 2.2 + Math.sin(this.game.time * 7) * 0.3); this.dropRing.setColor(0xff5a3a); this.dropRing.setVisible(true);
    const p = this.game.player.position;
    if (!this.game.dead && !this.game.player.vehicle && (p.x - this.px) ** 2 + (p.z - this.pz) ** 2 < 16) {
      (this.game as any).interact?.offer({
        id: 'paper-plane-guide', x: this.px, y: 1, z: this.pz, r: 4, priority: 7, hold: 1,
        label: `Guide plane ${this.index + 1} back - hold to work - ${Math.ceil(this.gustLeft)}s or it hits the harbour`,
        act: () => this.guideBack(),
      });
    }
    if (this.gustLeft <= 0) {
      this.placePlane(this.index, HARBOUR.x, 0.2, HARBOUR.z, 0);
      this.loseToHarbour();
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - HX, cam.z - HZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) { this.setHud(''); return; }
    this.signMat.emissiveIntensity = 0.7 + Math.sin(this.game.time * 3) * 0.3;
    if (!this.active) {
      this.hubRing.set(HX, 0.06, HZ, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.hubRing.setVisible(camNear && this.openHours());
      const p = this.game.player.position;
      if (camNear && this.openHours()) { this.blip.x = HX; this.blip.z = HZ; this.blip.color = '#ffd23f'; this.blip.size = 8; this.game.frameBlips.push(this.blip); }
      if (camNear && !this.game.dead && !this.game.player.vehicle && (p.x - HX) ** 2 + (p.z - HZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'paper-plane-start', x: HX, y: 1, z: HZ, r: 8, priority: 4,
          label: this.openHours() ? `Start postal run - 5 drops, finish pays ${PAY.gig} dollars` : 'Paper postal closed - open 10:00-16:00',
          act: () => this.startRun(),
        });
      }
      this.setHud(camNear ? `PAPER PLANE POSTAL - 5 drops, ${PAY.petty} dollars each (perfect fold double), finish ${PAY.gig} dollars - open 10:00-16:00 - runs ${this.runs}${this.ferryLive ? ' - ferry out' : ''}` : '');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRun(false, 'Out of time - the post van left'); return; }
    const d = this.drops[this.index];
    const p = this.game.player.position;
    if (this.phase === 'fold') {
      if (d) {
        this.game.frameBlips.push(this.blip);
        this.dropRing.set(d.x, 0.06, d.z, 2.4 + Math.sin(this.game.time * 5) * 0.25);
        this.dropRing.setColor(d.perfect ? 0xffd23f : 0x3cdc5a);
        if (!this.game.dead && !this.game.player.vehicle && (p.x - d.x) ** 2 + (p.z - d.z) ** 2 < 16) {
          (this.game as any).interact?.offer({
            id: 'paper-plane-launch', x: d.x, y: 1, z: d.z, r: 4, priority: 6, hold: 1,
            label: `Fold and launch plane ${this.index + 1}/${COUNT} - ${d.name} - hold to work${d.perfect ? ' - PERFECT FOLD: pays double' : ''}`,
            act: () => this.launch(),
          });
        }
      }
    } else {
      this.updateFlight(dt);
    }
    // Delivered planes rest on their pads; future ones stay parked underground.
    for (let i = 0; i < this.index; i++) {
      const past = this.drops[i];
      if (past && !past.lost) this.placePlane(i, past.x + past.tx, 0.2, past.z + past.tz, Math.atan2(past.tx, past.tz));
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    const clock = `${mins}:${String(secs).padStart(2, '0')} left`;
    this.setHud(this.phase === 'gust' && d
      ? `GUST - PLANE ${this.index + 1}/${COUNT} ASTRAY - GUIDE IT BACK - ${Math.ceil(this.gustLeft)}s - ${clock}`
      : this.phase === 'fly' && d
        ? `FLYING - PLANE ${this.index + 1}/${COUNT} TO ${d.name.toUpperCase()}${d.perfect ? ' - PERFECT FOLD: DOUBLE PAY' : ''} - wind ${Math.round(this.windSpeed() * 10) / 10} m/s - ${clock}`
        : d ? `FOLD PLANE ${this.index + 1}/${COUNT} AT ${d.name.toUpperCase()} - hold to launch${d.perfect ? ' - PERFECT FOLD: DOUBLE PAY' : ''} - ${this.delivered} delivered - ${clock}` : '');
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, phase: this.phase,
      drop: this.index + 1, drops: this.drops.length, delivered: this.delivered,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      runs: this.runs, open: this.openHours(), ferryLive: this.ferryLive,
      wind: Math.round(this.windSpeed() * 10) / 10, x: HX, z: HZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.planes.dispose(); } catch { /* already gone */ }
    try { this.hubRing.remove(); this.dropRing.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).paperPlanePostal;
  }
}
