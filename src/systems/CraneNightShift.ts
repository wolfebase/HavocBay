/**
 * Crane Night Shift - the sweep is the bay.
 * Yard around CX -444, CZ -136, ground y 0. A yard lamp sweeps bay to bay
 * across the load row; a load only lands while the sweep covers its bay.
 * Start costs PAY.petty, 150 s, 6 clean lands pay PAY.job. A dark-bay
 * tap costs 10 s and the load stays. At rest: only the SHIFT sign and
 * one ring (<= 3 m); the yard, crane, loads and car appear only live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -444, CZ = -136;
const NEAR = 300;
const SHIFT = 150, TOTAL = 6, CARRY = 1.3, DARK_COST = 10;
const BAY_Z = CZ + 6, JIB_H = 14, SWEEP_PERIOD = 16, SWEEP_R = 4.4;
const bayX = (i: number) => CX - 15 + i * 6;
const stackX = (i: number) => CX - 7.5 + i * 3;

export class CraneNightShift implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group(); // yard, crane, loads, work props: only while a shift is live
  private work = new THREE.Group();
  private top = new THREE.Group();
  private cable!: THREE.Mesh;
  private hook!: THREE.Mesh;
  private patch!: THREE.Mesh;
  private lampHead!: THREE.Mesh;
  private loads: THREE.Mesh[] = [];
  private lifted: boolean[] = [];
  private mergedMat = mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.4 });
  private loadMat = mats.std({ color: 0xd86a2a, roughness: 0.55, metalness: 0.3 });
  private glowMat = mats.unique({ color: 0x9db8d8, emissive: 0xffb13f, emissiveIntensity: 1, transparent: true, opacity: 0.9, depthWrite: false });
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8ff', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private visible = false;
  private carrying = false;
  private carryT = 0;
  private carryIdx = -1;
  private clean = 0;
  private dark = 0;
  private timeLeft = 0;
  private shifts = 0;
  private car: Vehicle | null = null;

  constructor(private game: Game) {
    (game as any).craneNightShift = this;
    this.group.name = 'crane-night-shift';
    this.group.userData.noBatch = true;
    this.work.name = 'crane-night-work';
    this.liveGroup.name = 'crane-night-live';
    this.liveGroup.visible = false;
    game.gfx.scene.add(this.group);
    this.group.add(this.liveGroup);
    this.liveGroup.add(this.work);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.4, color: 0x2fd8ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endShift('You went down mid-shift'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'crane-night', name: 'CRANE NIGHT', glyph: 'C', bg: '#14404d',
        rows: () => [
          { t: 'Sweep Land - yard lamp shift', s: this.active ? `${this.clean}/${TOTAL} clean lands - ${Math.ceil(this.timeLeft)}s left` : 'Land 6 loads on the lamp sweep', c: '#2fd8ff' },
          { t: 'Start the Sweep Land', s: this.active ? 'Shift live' : `Costs ${PAY.petty} dollars, 6 clean lands pay ${PAY.job} dollars`, act: () => this.startShift() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private sweepX(): number {
    const t = (this.game.time % SWEEP_PERIOD) / (SWEEP_PERIOD / 2);
    return CX - 15 + 30 * (t < 1 ? t : 2 - t);
  }
  private sweepR(): number {
    const rain = (this.game as any).weather?.cur?.rain;
    return typeof rain === 'number' && rain > 0.1 ? 3.6 : SWEEP_R;
  }
  private inSweep(i: number): boolean { return Math.abs(bayX(i) - this.sweepX()) < this.sweepR(); }
  private activeIdx(): number { for (let i = 0; i < TOTAL; i++) if (!this.lifted[i]) return i; return -1; }
  private play(path: string, vol = 0.5) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, 2, CZ) }); } catch { /* optional */ }
  }

  private build() {
    const tint = (parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => {
      const n = g.attributes.position.count, a = new Float32Array(n * 3), c = new THREE.Color(hex);
      for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      g.translate(x, y, z); parts.push(g.toNonIndexed());
    };
    const parts: THREE.BufferGeometry[] = [];
    // yard slab + painted edges
    tint(parts, new THREE.BoxGeometry(38, 0.25, 34), 0x6d716e, CX, 0.12, CZ);
    for (const s of [-15, 15]) tint(parts, new THREE.BoxGeometry(38, 0.04, 0.35), 0xffb13f, CX, 0.28, CZ + s);
    // rust shift front on the east edge, facing the yard mouth / show spot
    tint(parts, new THREE.BoxGeometry(0.6, 3.4, 24), 0x8a4a2a, CX + 16.5, 1.7, CZ);
    tint(parts, new THREE.BoxGeometry(0.7, 0.35, 24), 0xffb13f, CX + 16.5, 3.55, CZ);
    tint(parts, new THREE.BoxGeometry(0.7, 0.25, 24), 0x39424a, CX + 16.5, 0.25, CZ);
    tint(parts, new THREE.BoxGeometry(0.5, 1.1, 3.2), 0x2a7a8a, CX + 16.5, 1.9, CZ - 7); // teal service hatch
    // crane tower
    for (const [dx, dz] of [[-1.4, -1.4], [1.4, -1.4], [-1.4, 1.4], [1.4, 1.4]] as const)
      tint(parts, new THREE.BoxGeometry(0.55, JIB_H, 0.55), 0x8a4a2a, CX + dx, JIB_H / 2, CZ + dz);
    for (let y = 2.6; y < JIB_H; y += 2.8) {
      tint(parts, new THREE.BoxGeometry(3.3, 0.3, 0.3), 0x6d3a20, CX, y, CZ - 1.4);
      tint(parts, new THREE.BoxGeometry(3.3, 0.3, 0.3), 0x6d3a20, CX, y, CZ + 1.4);
      tint(parts, new THREE.BoxGeometry(0.3, 0.3, 3.3), 0x6d3a20, CX - 1.4, y, CZ);
      tint(parts, new THREE.BoxGeometry(0.3, 0.3, 3.3), 0x6d3a20, CX + 1.4, y, CZ);
    }
    tint(parts, new THREE.BoxGeometry(4.2, 0.5, 4.2), 0x39424a, CX, 0.45, CZ);
    tint(parts, new THREE.BoxGeometry(2.4, 1.6, 2.4), 0x2a7a8a, CX + 3, 1.0, CZ + 3);
    // lamp mast (north-east corner) - pole merged, head pulses on the glow material
    tint(parts, new THREE.BoxGeometry(0.35, 6, 0.35), 0x39424a, CX + 10, 3, CZ - 11);
    tint(parts, new THREE.BoxGeometry(1.4, 0.3, 0.3), 0x39424a, CX + 10, 5.9, CZ - 11);
    tint(parts, new THREE.BoxGeometry(1.0, 0.25, 0.25), 0xffb13f, CX + 10, 5.55, CZ - 11);
    // bay rail along the load row + stack platform (north side)
    tint(parts, new THREE.BoxGeometry(32, 0.18, 0.18), 0x2a7a8a, CX - 1.5, 1.0, BAY_Z + 2.4);
    for (let x = CX - 17; x <= CX + 14; x += 3.8) tint(parts, new THREE.BoxGeometry(0.18, 1.0, 0.18), 0x39424a, x, 0.5, BAY_Z + 2.4);
    tint(parts, new THREE.BoxGeometry(20, 0.3, 3), 0x4a4f52, CX, 0.3, CZ - 11);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, this.mergedMat);
      mesh.name = 'crane-night-yard'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.liveGroup.add(mesh);
    }
    // lamp head: sweeps its gaze toward the patch
    this.lampHead = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.35, 0.7), this.glowMat);
    this.lampHead.name = 'crane-night-lamp-head'; this.lampHead.castShadow = false;
    this.lampHead.position.set(CX + 10, 5.35, CZ - 11); this.liveGroup.add(this.lampHead);
    // one crane arm (jib) on the tower top
    this.top.position.set(CX, JIB_H, CZ);
    this.liveGroup.add(this.top);
    const p: THREE.BufferGeometry[] = [];
    for (const dx of [-0.7, 0.7]) tint(p, new THREE.BoxGeometry(0.35, 0.35, 19), 0xffc23f, dx, 0.6, 9.5);
    for (let z = 1; z <= 16; z += 2.6) {
      tint(p, new THREE.BoxGeometry(1.75, 0.25, 0.25), 0x2a7a8a, 0, 0, z);
      tint(p, new THREE.BoxGeometry(0.25, 1.45, 0.25), 0x2a7a8a, -0.7, 0, z + 1.3);
      tint(p, new THREE.BoxGeometry(0.25, 1.45, 0.25), 0x2a7a8a, 0.7, 0, z + 1.3);
    }
    tint(p, new THREE.BoxGeometry(1.2, 0.5, 2.2), 0x39424a, 0, 1.4, 17);
    tint(p, new THREE.BoxGeometry(1.6, 1.4, 7), 0x2a7a8a, 0, -0.3, -3.5);
    const tgeo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (tgeo) {
      const mesh = new THREE.Mesh(tgeo, this.mergedMat);
      mesh.name = 'crane-night-jib'; mesh.castShadow = false; mesh.receiveShadow = true;
      this.top.add(mesh);
    }
    this.cable = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1, 0.12), mats.std({ color: 0x222222, roughness: 0.5, metalness: 0.7 }));
    this.cable.name = 'crane-night-cable'; this.cable.castShadow = false; this.top.add(this.cable);
    this.hook = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.1, 0.9), this.glowMat);
    this.hook.name = 'crane-night-hook'; this.hook.castShadow = false; this.top.add(this.hook);
    // the lamp sweep: a sodium disc that slides the whole load row
    this.patch = new THREE.Mesh(new THREE.CircleGeometry(SWEEP_R, 24).rotateX(-Math.PI / 2), this.glowMat);
    this.patch.name = 'crane-night-sweep'; this.patch.castShadow = false;
    this.patch.position.set(CX - 15, 0.32, BAY_Z); this.patch.visible = false; this.liveGroup.add(this.patch);
    // 6 loads, hidden until a shift starts
    const boxGeo = new THREE.BoxGeometry(2.4, 2.4, 2.4);
    for (let i = 0; i < TOTAL; i++) {
      const m = new THREE.Mesh(boxGeo, this.loadMat);
      m.name = `crane-night-load-${i}`; m.castShadow = false; m.receiveShadow = true;
      m.visible = false; this.liveGroup.add(m); this.loads.push(m); this.lifted.push(false);
    }
    // At rest: only the SHIFT sign and the ring. The other five props are live-only.
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ + 1, text: 'SHIFT', color: 0x2fd8ff });
    props.add(this.work, 'lamp', { x: CX - 13, z: CZ - 11, color: 0xffb13f });
    props.add(this.work, 'floodlight', { x: CX + 13, z: CZ - 11, rotY: Math.PI, color: 0xffb13f });
    props.add(this.work, 'crates', { x: CX - 13, z: CZ + 10, rotY: 0.3, color: 0x8a5a3a });
    props.add(this.work, 'cones', { x: CX, z: CZ + 13, rotY: Math.PI / 2, color: 0xff5a2a });
    props.add(this.work, 'barrier', { x: CX + 13, z: CZ + 10, rotY: Math.PI / 2, color: 0xff6a1a });
    this.work.visible = false;
  }

  private spawnCar() {
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 13.5, 0.9, CZ + 12), -0.4, 0xb03a2a);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }
  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
  }

  private resetLoads() {
    for (let i = 0; i < TOTAL; i++) {
      this.lifted[i] = false;
      this.loads[i].position.set(bayX(i), 1.2, BAY_Z);
      this.loads[i].rotation.set(0, 0.2 * i, 0);
      this.loads[i].visible = false;
    }
  }

  private startShift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 10) { this.game.hud.toast('SWEEP LAND', 'Go to the shift front first'); return; }
    if (!charge(this.game, PAY.petty, 'crane night shift')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to start`); return; }
    this.resetLoads();
    for (const m of this.loads) m.visible = true;
    this.liveGroup.visible = true; this.spawnCar();
    this.work.visible = true; this.patch.visible = true;
    this.clean = 0; this.dark = 0; this.timeLeft = SHIFT; this.carrying = false;
    this.active = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'crane-night-shift', text: `Sweep Land - 6 clean lands on the lamp sweep, finish pays ${PAY.job}` });
    this.game.hud.toast('SWEEP LAND', `6 clean lands in ${SHIFT / 60} minutes - land only while the lamp sweeps the bay, finish pays ${PAY.job} dollars`);
    this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private landAttempt(i: number) {
    if (!this.active || this.carrying || this.lifted[i] || i < 0 || i >= TOTAL) return;
    if (!this.inSweep(i)) {
      this.dark++; this.timeLeft -= DARK_COST;
      this.game.hud.toast('DARK BAY!', `Outside the lamp sweep - -${DARK_COST} seconds, wait for the sweep`);
      this.play('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.5);
      if (this.timeLeft <= 0) this.endShift('Out of time - the tide came in');
      return;
    }
    this.carrying = true; this.carryT = 0; this.carryIdx = i;
    this.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_000.ogg', 0.4);
  }

  private finishLand() {
    const i = this.carryIdx;
    this.loads[i].position.set(stackX(i), 1.2, CZ - 11);
    this.loads[i].rotation.set(0, 0, 0);
    this.lifted[i] = true; this.clean++; this.carrying = false; this.carryIdx = -1;
    this.game.hud.toast(`SWEEP LAND ${this.clean}/${TOTAL}`, 'Clean - landed on the sweep');
    this.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.4);
    if (this.clean >= TOTAL) this.finishShift();
  }

  private finishShift() {
    this.active = false; this.carrying = false; this.shifts++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'crane night sweep land complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'crane-night-shift', text: `6 clean lands - +${PAY.job} dollars` });
    this.game.hud.toast('SHIFT BANKED!', `All 6 clean - +${PAY.job} dollars`, 5);
    this.setHud(''); this.ring.setVisible(false);
    this.liveGroup.visible = false; this.removeCar();
    this.work.visible = false; this.patch.visible = false; this.resetLoads();
  }

  private endShift(why = '') {
    if (!this.active) return;
    this.active = false; this.carrying = false; this.carryIdx = -1;
    this.liveGroup.visible = false; this.removeCar();
    this.work.visible = false; this.patch.visible = false; this.resetLoads();
    this.ring.setVisible(false); this.setHud('');
    if (why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crane-night-shift', text: why });
      this.game.hud.toast('SHIFT OVER', why, 4);
    }
  }

  private animateHook(angle: number, cableLen: number) {
    this.top.rotation.y = angle;
    this.cable.scale.y = cableLen;
    this.cable.position.set(0, 0.6 - cableLen / 2, 17);
    this.hook.position.set(0, 0.6 - cableLen - 0.5, 17);
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.visible = near || this.active;
    this.group.visible = this.visible;
    if (!near && !this.active) { this.setHud(''); this.ring.setVisible(false); this.patch.visible = false; return; }
    const night = this.game.gfx.night;
    this.glowMat.emissiveIntensity = 0.6 + night * 1.1 + (this.active ? Math.sin(this.game.time * 5) * 0.25 : Math.sin(this.game.time * 2) * 0.1);
    const p = this.game.player.position;
    if (!this.active) {
      this.animateHook(Math.sin(this.game.time * 0.4) * 0.15, 9);
      this.ring.set(CX, 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.2);
      this.ring.setColor(0x2fd8ff); this.ring.setVisible(near);
      if (near) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#2fd8ff'; this.blip.size = 8; this.game.frameBlips.push(this.blip); }
      if (near && !this.game.dead && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 8) {
        (this.game as any).interact?.offer({
          id: 'crane-night-start', x: CX, y: 1, z: CZ, r: 8, priority: 4,
          label: `Start Sweep Land - ${PAY.petty} dollars, 6 clean lands pay ${PAY.job} dollars`,
          act: () => this.startShift(),
        });
      }
      this.setHud(near && Math.hypot(p.x - CX, p.z - CZ) < 12 ? `SWEEP LAND - 6 clean lands pay ${PAY.job} dollars` : '');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endShift('Out of time - the tide came in'); return; }
    const sx = this.sweepX();
    this.patch.position.x = sx;
    const pr = this.sweepR() / SWEEP_R;
    if (this.patch.scale.x !== pr) this.patch.scale.set(pr, 1, pr);
    this.lampHead.rotation.y = Math.atan2(sx - (CX + 10), BAY_Z - (CZ - 11));
    const idx = this.activeIdx();
    if (this.carrying && this.carryIdx >= 0) {
      this.carryT += dt;
      const k = Math.min(1, this.carryT / CARRY);
      const i = this.carryIdx;
      const x = bayX(i) + (stackX(i) - bayX(i)) * k;
      const z = BAY_Z + (CZ - 11 - BAY_Z) * k;
      const y = 1.2 + Math.sin(k * Math.PI) * 5;
      this.loads[i].position.set(x, y, z);
      this.loads[i].rotation.z = Math.sin(k * Math.PI) * 0.12;
      this.animateHook(Math.atan2(x - CX, z - CZ), Math.max(4, JIB_H - y));
      this.ring.set(stackX(i), 0.06, CZ - 11, 2.4);
      this.ring.setColor(0x3cdc5a); this.ring.setVisible(true);
      this.setHud(`LANDING LOAD ${i + 1} - ${this.clean}/${TOTAL} clean - ${Math.ceil(this.timeLeft)}s left`);
      if (k >= 1) this.finishLand();
      return;
    }
    if (idx < 0) return;
    this.animateHook(Math.atan2(bayX(idx) - CX, BAY_Z - CZ), 9);
    this.ring.set(bayX(idx), 0.06, BAY_Z, 2.4);
    this.ring.setColor(this.inSweep(idx) ? 0x3cdc5a : 0xffb13f);
    this.ring.setVisible(true);
    this.blip.x = bayX(idx); this.blip.z = BAY_Z; this.blip.color = this.inSweep(idx) ? '#3cdc5a' : '#ffb13f'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    if (!this.game.dead && !this.game.player.vehicle && Math.hypot(p.x - bayX(idx), p.z - BAY_Z) < 3.5) {
      (this.game as any).interact?.offer({
        id: 'crane-night-land', x: bayX(idx), y: 1, z: BAY_Z, r: 3.5, priority: 6,
        label: this.inSweep(idx) ? `Land load ${idx + 1}/${TOTAL} on the sweep` : `Land load ${idx + 1}/${TOTAL} - dark bay! -${DARK_COST} seconds`,
        act: () => this.landAttempt(idx),
      });
    }
    const m = Math.floor(Math.max(0, this.timeLeft) / 60), s = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`${this.inSweep(idx) ? 'SWEEP ON BAY - ' : ''}LAND ${idx + 1}/${TOTAL} - ${this.clean}/${TOTAL} clean - ${m}:${String(s).padStart(2, '0')} left`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.visible, clean: this.clean, dark: this.dark,
      timeLeft: Math.max(0, Math.round(this.timeLeft)), shifts: this.shifts, x: CX, z: CZ };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); } catch { /* already gone */ }
    this.hud?.remove(); this.hud = null;
    this.removeCar();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.glowMat.dispose();
    delete (this.game as any).craneNightShift;
  }
}
