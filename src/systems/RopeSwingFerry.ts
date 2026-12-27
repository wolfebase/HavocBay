/**
 * S1976 - Rope Swing Ferry: momentum is the ticket.
 * Hours 10:00-19:00 on foot at the x=492 road / (503, 205) sidewalk. The fun
 * is a pendulum you must pump: the swing auto-pumps while you ride, but it
 * only counts as a crossing when you step at the swing's peak. A mistimed
 * step kills momentum and costs 10 s; a gust over 30 km/h costs 10 s too.
 * Cross 4 times in 4 minutes to bank PAY.gig. One rope mesh, one crate
 * batch, one blip, wind checked at 10 Hz only near the dock, camera
 * > 300 m returns early. Show spot: 492,2,205,14,503,2,205.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 492, CZ = 205;            // road centre / anchor
const PROP_X = 503;                  // dressing on the sidewalk, 11 m off the road centre
const PIVOT_X = 507, PIVOT_Y = 6.8;  // under the gantry, clear of the road (x > 501)
const ROPE_L = 6.2;
const NEAR = 300, OPEN_H = 10, CLOSE_H = 19, DURATION = 240;
const NEED = 4, PENALTY = 10, GUST_KMH = 30, PEAK_FRACTION = 0.88;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();

function boxPart(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, color: number, rotY = 0) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (rotY) g.rotateY(rotY);
  g.translate(x, y, z);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  _c.set(color);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  parts.push(g);
}

export class RopeSwingFerry implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private swing = new THREE.Group();       // pivot group: rope + seat rotate about x
  private seatMesh: THREE.Mesh | null = null;
  private ropeMesh: THREE.Mesh | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private crates!: InstBatch;
  private startRing!: InstHandle;
  private seatRing!: InstHandle;
  private blip: Blip = { x: PROP_X, z: CZ, color: '#ff9e3d', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private riding = false;
  private crossings = 0;
  private timeLeft = 0;
  private phase = 0;                        // pendulum phase: theta = amp * sin(phase)
  private amp = 0.35;                        // current swing amplitude (rad)
  private gustCool = 0;
  private checkAcc = 0;                      // 10 Hz wind / peak check accumulator
  private peakAnnounced = false;             // true while the current peak window is open
  private lastPeakSide = 0;                   // sin(phase) sign at last peak, so each peak counts once
  private runs = 0;
  private best = 0;

  constructor(private game: Game) {
    (game as any).ropeSwingFerry = this;
    this.group.name = 'rope-swing-ferry';
    this.swing.name = 'rope-swing-ferry-swing';
    this.swing.position.set(PIVOT_X, PIVOT_Y, CZ);
    this.group.add(this.swing);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.crates = inst.batch('box', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(1.15, 1.15, 1.15) });
    const crateSpots: [number, number, number][] = [
      [PROP_X + 2, 0.6, CZ - 6], [PROP_X + 3.4, 0.6, CZ - 5], [PROP_X + 2.7, 1.75, CZ - 5.4],
      [PIVOT_X, 0.6, CZ + 8.6], [PIVOT_X + 1.5, 0.6, CZ + 9.2], [PIVOT_X + 0.7, 1.75, CZ + 8.9],
    ];
    for (let i = 0; i < crateSpots.length; i++) {
      _m.makeTranslation(crateSpots[i][0], crateSpots[i][1], crateSpots[i][2]);
      this.crates.setMatrixAt(i, _m);
      this.crates.setColorAt(i, _c.set(i % 2 ? 0xb07f45 : 0x8a6a40));
    }
    this.startRing = inst.add('ring', { x: PROP_X, y: 0.06, z: CZ, scale: 2.2, color: 0xff9e3d, owner: this.group });
    this.seatRing = inst.add('ring', { x: PIVOT_X, y: 0.06, z: CZ, scale: 1.6, color: 0x3cdc5a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud optional */ }
    game.bus.on('playerDied', () => { if (!this.disposed && this.riding) this.cancel('Wiped out mid-swing'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'rope-ferry', name: 'SWING FERRY', glyph: 'F', bg: '#b45309',
        rows: () => [
          { t: 'Rope Swing Ferry', s: this.riding ? `${this.crossings}/${NEED} crossings - ${Math.ceil(Math.max(0, this.timeLeft))}s left` : `${OPEN_H}:00-${CLOSE_H}:00 - step at the peak, finish +${PAY.gig} dollars`, c: '#ff9e3d' },
          { t: 'Start a swing', s: this.riding ? 'Swing live' : `Cross ${NEED} times in ${DURATION / 60} min - +${PAY.gig} dollars`, act: () => { if (!this.riding && this.open()) this.start(); } },
          { t: 'Best', s: `${this.best}/${NEED} crossings`, c: '#ffd98a' },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy(): boolean { return this.riding; }

  private build() {
    // Gantry frame (PropKit), neon SWING facing the road, lamp and crates.
    props.add(this.group, 'gantry', { x: PIVOT_X, z: CZ, text: 'SWING FERRY', color: 0xff9e3d });
    props.add(this.group, 'neon', { x: PROP_X, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'SWING', color: 0xff9e3d });
    props.add(this.group, 'lamp', { x: PROP_X + 1, z: CZ + 4 });
    props.add(this.group, 'barrier', { x: PROP_X - 1, z: CZ - 5, rotY: 0.2, color: 0xff9e3d });
    // Docks at both swing ends + foot rails, merged into one vertex-coloured mesh.
    const parts: THREE.BufferGeometry[] = [];
    for (const dz of [-8.4, 8.4]) {
      for (let i = 0; i < 5; i++) boxPart(parts, 3.4, 0.18, 0.9, PIVOT_X, 0.09, CZ + dz - 1.8 + i * 0.9, i % 2 ? 0x8a6a40 : 0x9d7a4e);
      boxPart(parts, 3.6, 0.5, 0.18, PIVOT_X - 1.7, 0.45, CZ + dz - 2.2, 0x5a4632);
      boxPart(parts, 3.6, 0.5, 0.18, PIVOT_X + 1.7, 0.45, CZ + dz - 2.2, 0x5a4632);
      boxPart(parts, 0.18, 0.55, 4.6, PIVOT_X - 1.7, 0.28, CZ + dz, 0x6e5638);
      boxPart(parts, 0.18, 0.55, 4.6, PIVOT_X + 1.7, 0.28, CZ + dz, 0x6e5638);
    }
    boxPart(parts, 2.6, 0.16, 2.6, PROP_X, 0.08, CZ, 0x7a6a55); // start pad under the neon
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // The ONE rope mesh: a single cylinder hanging from the pivot.
    const ropeGeo = new THREE.CylinderGeometry(0.06, 0.06, ROPE_L, 7);
    this.myGeos.push(ropeGeo);
    this.ropeMesh = new THREE.Mesh(ropeGeo, mats.std({ color: 0xd8c9a3, roughness: 0.9 }));
    this.ropeMesh.position.set(0, -ROPE_L / 2, 0);
    this.ropeMesh.castShadow = false;
    this.swing.add(this.ropeMesh);
    // Seat: plank platform, backrest and two grab rails, merged into one mesh.
    const sp: THREE.BufferGeometry[] = [];
    boxPart(sp, 2.3, 0.14, 1.1, 0, -ROPE_L, 0, 0x9d7a4e);
    boxPart(sp, 2.3, 0.9, 0.12, 0, -ROPE_L + 0.5, -0.55, 0x8a6a40);
    boxPart(sp, 0.1, 0.85, 0.1, -1.05, -ROPE_L + 0.42, 0.45, 0x5a4632);
    boxPart(sp, 0.1, 0.85, 0.1, 1.05, -ROPE_L + 0.42, 0.45, 0x5a4632);
    boxPart(sp, 2.2, 0.09, 0.09, 0, -ROPE_L + 0.85, 0.45, 0x5a4632);
    const seatGeo = mergeGeometries(sp, false);
    sp.forEach((g) => g.dispose());
    if (seatGeo) {
      this.myGeos.push(seatGeo);
      this.seatMesh = new THREE.Mesh(seatGeo, mats.std({ vertexColors: true, roughness: 0.85 }));
      this.seatMesh.castShadow = false;
      this.swing.add(this.seatMesh);
    }
  }

  private start() {
    if (this.riding || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('SWING FERRY CLOSED', `Runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('SWING IS ON FOOT', 'Hop out first'); return; }
    this.riding = true;
    this.crossings = 0; this.timeLeft = DURATION;
    this.amp = 0.45; this.phase = 0.4; this.peakAnnounced = false; this.lastPeakSide = 0;
    this.gustCool = 0; this.checkAcc = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'rope-swing-ferry', text: `Cross ${NEED} times on the swing` });
    this.game.hud.toast('SWING FERRY', `Step at each peak - ${NEED} crossings, ${DURATION / 60} minutes`);
  }

  private stop() {
    if (!this.riding) return;
    this.riding = false;
    this.setHud('');
    try { this.game.player.position.set(PROP_X, 0, CZ); this.game.player.velocity?.set(0, 0, 0); } catch { /* player gone */ }
    this.seatRing.setVisible(false);
  }

  private cancel(reason: string) {
    this.game.bus.emit('mission', { kind: 'fail', id: 'rope-swing-ferry', text: reason });
    this.game.hud.toast('SWING FERRY', reason);
    this.stop();
  }

  private finish() {
    this.runs++;
    this.best = Math.max(this.best, this.crossings);
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'rope swing ferry' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'rope-swing-ferry', text: `${NEED} peak crossings - +${PAY.gig} dollars` });
    this.game.hud.toast('SWING FERRY BANKED', `+${PAY.gig} dollars - four crossings, all on momentum`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(PIVOT_X, 1, CZ) }); } catch { /* audio optional */ }
    this.stop();
  }

  private penalty(big: string) {
    this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
    this.game.hud.toast(big, `-${PENALTY} seconds`);
  }

  /** Player stepped: only a step at the peak counts as a crossing. */
  private tryStep() {
    if (!this.riding || this.disposed) return;
    const theta = this.amp * Math.sin(this.phase);
    const atPeak = Math.abs(theta) >= this.amp * PEAK_FRACTION;
    if (atPeak) {
      this.crossings++;
      this.amp = Math.min(1.15, this.amp + 0.12); // a good step feeds the pump
      this.peakAnnounced = true;
      this.lastPeakSide = Math.sign(Math.sin(this.phase)) || 1;
      this.game.hud.toast(`CROSSING ${this.crossings}/${NEED}`, this.crossings >= NEED ? 'Banking it!' : 'Peak step - momentum up!');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(PIVOT_X, 1, CZ) }); } catch { /* audio optional */ }
      if (this.crossings >= NEED) this.finish();
    } else {
      this.amp = Math.max(0.3, this.amp * 0.55); // momentum lost
      this.peakAnnounced = false;
      this.penalty('MISTIMED STEP - momentum lost');
    }
  }

  private windKmh(): number {
    const w: any = (this.game as any).weather;
    if (!w || !(w.wind instanceof THREE.Vector3)) return 0;
    return w.wind.length() * 3.6;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    // Pendulum: rides pump toward full amplitude, idle sway settles low.
    const targetAmp = this.riding ? 1.12 : 0.35;
    this.amp += (targetAmp - this.amp) * d * (this.riding ? 0.35 : 0.12);
    this.phase += Math.sqrt(9.81 / ROPE_L) * d;
    const theta = this.amp * Math.sin(this.phase);
    this.swing.rotation.x = theta;
    // A gust leans the whole swing a touch (visual only).
    const windX = (this.game as any).weather?.wind?.x ?? 0;
    this.swing.rotation.z = Math.max(-0.06, Math.min(0.06, windX * 0.006));
    const seatZ = CZ - ROPE_L * Math.sin(theta);
    const seatY = PIVOT_Y - ROPE_L * Math.cos(theta);
    this.seatRing.set(PIVOT_X, 0.06, seatZ, 1.6);
    this.seatRing.setVisible(this.riding);
    if (this.riding) {
      // Kinematic ride: the player stands on the seat, the swing plays itself.
      try {
        const p = this.game.player.position;
        p.set(PIVOT_X, seatY + 0.95, seatZ);
        if (this.game.player.velocity) this.game.player.velocity.set(0, 0, 0);
      } catch { /* player gone */ }
      this.timeLeft -= d;
      this.gustCool = Math.max(0, this.gustCool - d);
      if (this.timeLeft <= 0) { this.cancel('Out of time - the ferry waits for no one'); return; }
      const atPeak = Math.abs(theta) >= this.amp * PEAK_FRACTION;
      const side = Math.sign(Math.sin(this.phase));
      if (atPeak && side !== 0 && side !== this.lastPeakSide) {
        this.lastPeakSide = side;
        if (!this.peakAnnounced) {
          this.game.hud.toast('PEAK!', 'Step now!');
          this.peakAnnounced = true;
        }
      } else if (!atPeak) this.peakAnnounced = false;
      this.setHud(`SWING ${this.crossings}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${atPeak ? 'PEAK - STEP NOW' : 'wait for the peak'}`);
    } else {
      this.setHud('');
      this.seatRing.setVisible(false);
    }
    // Start offer (R4): on foot only, at the prop, while open.
    const p = this.game.player.position;
    const atProp = !this.game.dead && !this.game.player.vehicle && (p.x - PROP_X) ** 2 + (p.z - CZ) ** 2 < 256;
    if (!this.riding && this.open() && atProp) {
      (this.game as any).interact?.offer({
        id: 'rope-swing-ferry-start', x: PROP_X, y: 1, z: CZ, r: 16, priority: 4,
        label: `Ride the swing ferry - ${NEED} crossings, +${PAY.gig} dollars`,
        act: () => this.start(),
      });
    } else if (!this.riding) {
      this.setHud('');
    }
    if (!this.riding) return;
    // While riding the step offer is the only action (tap on phones).
    if (!this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'rope-swing-ferry-step', x: PIVOT_X, y: 1, z: seatZ, r: 8, priority: 5,
        label: Math.abs(theta) >= this.amp * PEAK_FRACTION ? `STEP - PEAK! (${this.crossings}/${NEED})` : `Step at the peak (${this.crossings}/${NEED})`,
        act: () => this.tryStep(),
      });
    }
    // 10 Hz wind check, only near the dock: a gust over 30 km/h costs 10 s.
    this.checkAcc += d;
    if (this.checkAcc < 0.1) return;
    this.checkAcc = 0;
    if (this.gustCool <= 0 && this.windKmh() > GUST_KMH) {
      this.gustCool = 6;
      this.amp = Math.max(0.3, this.amp * 0.85);
      this.penalty(`GUST ${Math.round(this.windKmh())} KM/H - swing knocked`);
    }
  }

  debug() {
    return { active: this.riding, visible: this.group.visible, crossings: this.crossings, timeLeft: Math.round(Math.max(0, this.timeLeft)), amp: Math.round(this.amp * 100) / 100, open: this.open(), windKmh: Math.round(this.windKmh()), runs: this.runs, best: this.best };
  }

  dispose() {
    this.disposed = true;
    if (this.riding) { this.riding = false; this.setHud(''); }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.crates.dispose();
    this.startRing.remove();
    this.seatRing.remove();
    this.hud?.remove();
    delete (this.game as any).ropeSwingFerry;
  }
}
