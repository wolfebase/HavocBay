/**
 * S1019 - Wreck Flip Market: buy the wreck, fix it, flip it loud.
 * 09:00-19:00 at (-372, -524), next to the JunkyardChopRun yard. Buy a wreck
 * for 50 dollars, then fit 4 blipped stops in order (panel, wheel, engine,
 * battery; hold 1.5 s each, PAY.petty a stop) inside 4 minutes. Finishing
 * unlocks the loud flip at the wreck: PAY.big, or +25% and +25 heat when
 * wanted. A rival buyer ped circles the yard; catching the player within
 * 3 m costs 10 s off the clock.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { DressKit, sharedDressMaterial } from '../world/DressKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { inst, type InstHandle } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { BeltGround } from '../world/BeltGround';

const CX = -372, CZ = -524;
const NEAR = 400;
const OPEN_HOUR = 9, CLOSE_HOUR = 19;
const PRICE = 50;
const HOLD_S = 1.5;
const TIME_LIMIT = 240;
const KINDS = ['sedan', 'hatchback-sports', 'muscle', 'suv', 'van'].filter((k) => k in VEHICLE_SPECS);
const STOPS: { name: string; x: number; z: number; color: number }[] = [
  { name: 'panel', x: CX - 18, z: CZ - 10, color: 0xffd23f },
  { name: 'wheel', x: CX + 18, z: CZ - 12, color: 0x3cdc5a },
  { name: 'engine', x: CX + 12, z: CZ + 18, color: 0xff8a1e },
  { name: 'battery', x: CX - 14, z: CZ + 16, color: 0x3aa8ff },
];
const SALE = { x: CX, z: CZ - 2, yaw: Math.PI / 2, color: 0x8a3a2a };

export class WreckFlipMarket implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  static spot = [-387, 2, -503.5, -372, 2, -529];

  private group = new THREE.Group();
  private phase: 'idle' | 'fitting' | 'ready' = 'idle';
  private wreck: Vehicle | null = null;
  private stopIdx = 0;
  private deadline = 0;
  private flips = 0;
  private fitted = 0;
  private visible = false;
  private disposed = false;
  private rival: CharacterModel | null = null;
  private rivalAngle = 0;
  private rivalCooldown = 0;
  private caught = 0;
  private stopRing: InstHandle;
  private saleRing: InstHandle;
  private blip: Blip = { x: SALE.x, z: SALE.z, color: '#ffd23f', size: 11 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private beaconMat = mats.unique({ color: 0x222222, emissive: 0xffd23f, emissiveIntensity: 1.4 });
  private belt: BeltGround | null = null;
  private eyeMat = mats.unique({ color: 0x333333, emissive: 0xffd75e, emissiveIntensity: 0.3 });
  private eyeOn = false;

  constructor(private game: Game) {
    (game as any).wreckFlipMarket = this;
    this.group.name = 'wreck-flip-market';
    this.buildYard();
    this.buildRival();
    this.stopRing = inst.add('ring', { x: STOPS[0].x, y: 0.06, z: STOPS[0].z, scale: 3.5, color: 0xffd23f, owner: this.group, visible: false });
    this.saleRing = inst.add('ring', { x: SALE.x, y: 0.06, z: SALE.z, scale: 4.5, color: 0xffd23f, owner: this.group, visible: false });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    game.gfx.scene.add(this.group);
    game.bus.on('playerDied', () => { if (!this.disposed) this.resetRun('YOU WENT DOWN', 'The flip is blown - the yard keeps your deposit'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') {
        phone.registerApp({
          key: 'wreck-flip', name: 'WRECK FLIP', glyph: 'W', bg: '#8a5a1a',
          rows: () => [
            { t: 'Wreck yard', s: this.open() ? (this.phase === 'idle' ? `Open 09:00-19:00 - wreck ${PRICE} dollars, flip ${PAY.big} dollars` : `${this.phase} - ${this.stopIdx}/4 fitted`) : 'Closed 09:00-19:00', c: '#ffd23f' },
            { t: 'Flips done', s: `${this.flips} flips - ${this.fitted} parts fitted - ${this.caught} rival catches`, c: '#3cdc5a' },
          ],
        });
      }
    } catch { /* phone not ready */ }
    this.belt = new BeltGround(game.gfx.scene, { name: 'SCRAPYARD', x0: -403, x1: -341, z0: -551, z1: -507, hole: [-398, -346, -546, -507], gate: ['s', -372], path: [[-372, -505.6]], floor: 'gravel', edge: 'fence', trees: [[-407, -549], [-407, -529], [-381, -555], [-363, -555]], tree: 'round' });
    this.buildRobot();
  }

  private buildRobot() {
    const x = -400, z = -510;
    let gy = 0;
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) gy = y; } catch { /* flat */ }
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, px: number, py: number, pz: number, hex: number) => {
      const n = g.toNonIndexed(); n.deleteAttribute('uv');
      const c = new THREE.Color(hex); const a = new Float32Array(n.getAttribute('position').count * 3);
      for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
      n.setAttribute('color', new THREE.BufferAttribute(a, 3));
      n.translate(px, py, pz); parts.push(n);
    };
    const chest = new THREE.BoxGeometry(1.3, 0.55, 1.5); chest.rotateX(-0.18);
    add(chest, x, gy + 1.35, z, 0x8a3a2a);
    add(new THREE.BoxGeometry(1.35, 0.14, 1.55), x, gy + 1.08, z, 0x5a2a1e);
    add(new THREE.BoxGeometry(1.1, 0.5, 0.9), x, gy + 1.95, z, 0x9aa0a6);
    add(new THREE.BoxGeometry(0.9, 0.08, 0.8), x, gy + 2.22, z, 0x6a6e72);
    const cyl = (r: number, h: number, px: number, py: number, pz: number, hex: number, rz = 0, rx = 0) => {
      const g = new THREE.CylinderGeometry(r, r, h, 10); if (rz) g.rotateZ(rz); if (rx) g.rotateX(rx);
      add(g, px, py, pz, hex);
    };
    cyl(0.22, 0.85, x - 0.75, gy + 0.45, z, 0x2c3134);
    cyl(0.22, 0.85, x + 0.75, gy + 0.45, z, 0x2c3134);
    cyl(0.16, 0.9, x - 0.85, gy + 1.55, z, 0x7a828c);
    cyl(0.16, 0.9, x + 0.85, gy + 1.55, z, 0x7a828c);
    cyl(0.09, 0.5, x - 0.85, gy + 2.1, z, 0x4b5563);
    cyl(0.09, 0.5, x + 0.85, gy + 2.1, z, 0x4b5563);
    cyl(0.14, 0.5, x - 0.3, gy + 0.25, z, 0x3a4048, Math.PI / 2);
    cyl(0.14, 0.5, x + 0.3, gy + 0.25, z, 0x3a4048, Math.PI / 2);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.45 }));
      m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      m.name = 'scrapyard-robot'; m.userData.noBatch = true;
      this.group.add(m);
    }
    const eyes: THREE.BufferGeometry[] = [];
    for (const dx of [-0.28, 0.28]) {
      const e = new THREE.CylinderGeometry(0.13, 0.13, 0.06, 12); e.rotateX(Math.PI / 2);
      e.translate(x + dx, gy + 2.02, z + 0.48); eyes.push(e);
    }
    const eyeGeo = mergeGeometries(eyes, false); eyes.forEach((g) => g.dispose());
    if (eyeGeo) {
      const m = new THREE.Mesh(eyeGeo, this.eyeMat);
      m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix();
      m.name = 'scrapyard-robot-eyes'; m.userData.noBatch = true;
      this.group.add(m);
    }
  }

  debug() {
    return {
      active: this.phase !== 'idle', visible: this.visible, phase: this.phase,
      stop: this.stopIdx, of: STOPS.length, flips: this.flips, fitted: this.fitted,
      caught: this.caught, open: this.open(), hasWreck: !!this.alive(this.wreck),
      junkyard: !!this.game.feature('JunkyardChopRun'), wanted: this.game.wanted.level,
      secondsLeft: this.phase === 'fitting' ? Math.max(0, Math.ceil(this.deadline - this.game.time)) : -1,
    };
  }

  busy(): boolean { return this.phase !== 'idle'; }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_HOUR && h < CLOSE_HOUR;
  }

  private buildYard() {
    const k = new DressKit(256);
    k.box(CX, 0.18, CZ, 52, 0.12, 44, 0x6f6a5e);
    k.box(CX, 0.2, CZ + 10, 40, 0.06, 2.4, 0xffc93a, 0, 0.15);
    // Sales canopy over the wreck bay.
    k.prism(CX - 6, 0.2, CZ - 7, 0.16, 4.2, 0x3a4048, 6);
    k.prism(CX + 6, 0.2, CZ - 7, 0.16, 4.2, 0x3a4048, 6);
    k.prism(CX - 6, 0.2, CZ + 3, 0.16, 4.2, 0x3a4048, 6);
    k.prism(CX + 6, 0.2, CZ + 3, 0.16, 4.2, 0x3a4048, 6);
    k.box(CX, 4.5, CZ - 2, 14, 0.18, 12, 0xc0392b);
    // Workbenches + parts crates at each fit stop.
    for (const s of STOPS) {
      k.box(s.x, 0.2, s.z, 3.4, 1, 1.6, 0x5a6068);
      k.box(s.x, 1.25, s.z, 3.6, 0.12, 1.8, 0x9aa0a6);
      k.box(s.x + 2.6, 0.2, s.z + 1.2, 1.2, 0.8, 1.2, 0x6a4a2e);
    }
    // Fence line, scrap lumps, flip podium.
    for (const ox of [-24, -16, -8, 8, 16, 24]) k.prism(CX + ox, 0.2, CZ - 21, 0.12, 3.2, 0x5a6068, 6);
    for (let i = 0; i < 6; i++) k.prism(CX - 20 + i * 8, 0.2, CZ + 20, 0.3, 0.7, 0xd8b020, 8);
    k.box(CX + 2, 0.2, CZ + 6, 4, 0.35, 3, 0x8a8d90);
    k.flush(this.group, 'wreck-flip-yard', sharedDressMaterial(), 450, false);
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.32, 10, 8), this.beaconMat);
    beacon.position.set(SALE.x, 5.2, SALE.z);
    beacon.castShadow = false;
    this.group.add(beacon);
  }

  private buildRival() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('gang', false, () => 0.61));
      m.object.position.set(CX + 22, 0, CZ);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
      this.group.add(m.object);
      this.rival = m;
    } catch { this.rival = null; }
  }

  private alive(v: Vehicle | null): v is Vehicle {
    return !!v && !v.destroyed && this.game.vehicles.includes(v);
  }

  private offer(o: Record<string, unknown>) {
    const it = (this.game as any).interact;
    if (it && typeof it.offer === 'function') it.offer(o);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private buy() {
    if (this.phase !== 'idle' || !this.open()) return;
    if (this.game.player.cash < PRICE) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PRICE} dollars needed for the wreck`);
      return;
    }
    // Prefer a kind already verified in VEHICLE_SPECS; fall back to sedan.
    const kind = KINDS.length ? KINDS[Math.floor(Math.random() * KINDS.length)] : 'sedan';
    let v: Vehicle | null = null;
    try {
      v = this.game.spawnVehicle(kind, new THREE.Vector3(SALE.x, 0.9, SALE.z), SALE.yaw, SALE.color);
    } catch { v = null; }
    if (!v) {
      this.game.hud.toast('NO WRECKS TODAY', 'The yard is out of wrecks - try again shortly');
      return;
    }
    v.input.handbrake = true;
    this.wreck = v;
    this.game.bus.emit('cash', { amount: -PRICE, reason: 'wreck flip - bought a wreck' });
    this.phase = 'fitting';
    this.stopIdx = 0;
    this.deadline = this.game.time + TIME_LIMIT;
    this.rivalCooldown = 0;
    this.stopRing.set(STOPS[0].x, 0.06, STOPS[0].z, 3.5);
    this.stopRing.setColor(STOPS[0].color);
    this.stopRing.setVisible(true);
    this.saleRing.setVisible(false);
    this.game.bus.emit('mission', { kind: 'start', id: 'wreck-flip-market', text: `Fit 4 stops - start with the ${STOPS[0].name}` });
    this.game.bus.emit('toast', { big: 'WRECK BOUGHT!', small: `Fit 4 stops in 4 minutes - first: ${STOPS[0].name} at the blip` });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* no audio */ }
  }

  private fitStop() {
    if (this.phase !== 'fitting' || !this.alive(this.wreck)) return;
    const s = STOPS[this.stopIdx];
    this.game.bus.emit('cash', { amount: PAY.petty, reason: `wreck flip - ${s.name} fitted` });
    this.fitted++;
    this.game.bus.emit('toast', { big: `${s.name.toUpperCase()} FITTED`, small: `+${PAY.petty} dollars - ${this.stopIdx + 1}/4` });
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_light_001.ogg', { volume: 0.5 }); } catch { /* no audio */ }
    this.stopIdx++;
    if (this.stopIdx >= STOPS.length) {
      this.phase = 'ready';
      this.stopRing.setVisible(false);
      this.saleRing.set(SALE.x, 0.06, SALE.z, 4.5);
      this.saleRing.setColor(0x3cdc5a);
      this.saleRing.setVisible(true);
      this.game.bus.emit('toast', { big: 'WRECK READY!', small: 'Flip it loud at the wreck for the big payout' });
    } else {
      const next = STOPS[this.stopIdx];
      this.stopRing.set(next.x, 0.06, next.z, 3.5);
      this.stopRing.setColor(next.color);
      this.stopRing.setVisible(true);
      this.blip.x = next.x; this.blip.z = next.z; this.blip.color = '#3cdc5a';
    }
  }

  private flip() {
    if (this.phase !== 'ready' || !this.alive(this.wreck)) return;
    const hot = this.game.wanted.level > 0;
    const pay = hot ? Math.round(PAY.big * 1.25) : PAY.big;
    const wreck = this.wreck;
    this.game.bus.emit('cash', { amount: pay, reason: 'wreck flip - flipped loud' });
    this.flips++;
    if (hot) {
      this.game.wanted.addHeat(25);
      this.game.bus.emit('crime', { kind: 'wreck-flip', heat: 0, position: new THREE.Vector3(SALE.x, 1, SALE.z) });
    }
    this.phase = 'idle';
    this.wreck = null;
    this.stopIdx = 0;
    this.saleRing.setVisible(false);
    this.stopRing.setVisible(false);
    if (!wreck.destroyed && this.game.player.vehicle !== wreck) {
      try { this.game.removeVehicle(wreck); } catch { /* already gone */ }
    }
    this.game.bus.emit('mission', { kind: 'pass', id: 'wreck-flip-market' });
    this.game.bus.emit('toast', { big: 'FLIPPED LOUD!', small: `+${pay} dollars${hot ? ' (wanted +25%, heat up)' : ''} - buy the next wreck` });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6 }); } catch { /* no audio */ }
  }

  private resetRun(big: string, small: string) {
    if (this.phase === 'idle') return;
    const wreck = this.wreck;
    this.phase = 'idle';
    this.wreck = null;
    this.stopIdx = 0;
    this.stopRing.setVisible(false);
    this.saleRing.setVisible(false);
    if (wreck && !wreck.destroyed && this.game.player.vehicle !== wreck) {
      try { this.game.removeVehicle(wreck); } catch { /* already gone */ }
    }
    this.game.bus.emit('mission', { kind: 'fail', id: 'wreck-flip-market' });
    this.game.bus.emit('toast', { big, small });
  }

  update(dt: number) {
    this.belt?.tick(this.game);
    const h = this.game.gfx.timeOfDay;
    const night = h >= 18.5 || h < 6.5;
    if (night !== this.eyeOn) { this.eyeOn = night; this.eyeMat.emissiveIntensity = night ? 2.2 : 0.3; }
    const cam = this.game.gfx.camera.position;
    const p = this.game.player.position;
    const near = Math.hypot(p.x - CX, p.z - CZ) < NEAR;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.visible = near || camNear || this.phase !== 'idle';
    this.group.visible = this.visible;
    if (!this.visible) { this.setHud(''); return; }
    if (this.rivalCooldown > 0) this.rivalCooldown -= dt;

    if (!this.open()) {
      if (this.phase !== 'idle') this.resetRun('YARD CLOSED', 'The 09:00-19:00 window has ended');
      this.setHud(Math.hypot(p.x - CX, p.z - CZ) < 16 ? 'WRECK FLIP CLOSED · OPENS 09:00' : '');
      this.saleRing.setVisible(false);
      this.stopRing.setVisible(false);
      return;
    }

    let text = '';
    if (this.phase === 'idle') {
      if (this.alive(this.wreck)) { this.phase = 'idle'; this.wreck = null; }
      this.saleRing.set(SALE.x, 0.06, SALE.z, 4.5 + Math.sin(this.game.time * 3) * 0.4);
      this.saleRing.setColor(0xffd23f);
      this.saleRing.setVisible(true);
      if (Math.hypot(p.x - SALE.x, p.z - SALE.z) < 7) {
        this.offer({
          id: 'wreck-flip-buy', x: SALE.x, y: 1.2, z: SALE.z, r: 7, priority: 4, vehicleOk: true,
          label: `Buy a wreck - ${PRICE} dollars - then fit 4 stops, flip for ${PAY.big} dollars`,
          act: () => this.buy(),
        });
      }
      if (Math.hypot(p.x - CX, p.z - CZ) < 16) text = `WRECK FLIP OPEN · WRECK ${PRICE} DOLLARS · FLIP = ${PAY.big} DOLLARS`;
    } else if (this.phase === 'fitting') {
      if (!this.alive(this.wreck)) { this.resetRun('WRECK GONE', 'The wreck vanished - run over'); return; }
      const left = this.deadline - this.game.time;
      if (left <= 0) { this.resetRun('TOO SLOW', '4 minutes gone - the rival buyer took the market'); return; }
      const s = STOPS[this.stopIdx];
      this.blip.x = s.x; this.blip.z = s.z; this.blip.color = '#3cdc5a';
      this.game.frameBlips.push(this.blip);
      this.stopRing.set(s.x, 0.06, s.z, 3.5 + Math.sin(this.game.time * 4) * 0.3);
      this.stopRing.setColor(s.color);
      this.stopRing.setVisible(true);
      if (Math.hypot(p.x - s.x, p.z - s.z) < 6) {
        this.offer({
          id: `wreck-flip-fit-${this.stopIdx}`, x: s.x, y: 1.2, z: s.z, r: 6, priority: 5, hold: HOLD_S, vehicleOk: true,
          label: `Fit ${s.name} - hold ${HOLD_S} s - +${PAY.petty} dollars (${this.stopIdx + 1}/4)`,
          act: () => this.fitStop(),
        });
      }
      text = `FITTING · ${s.name.toUpperCase()} ${this.stopIdx + 1}/4 · ${Math.ceil(left)}s LEFT`;
    } else if (this.phase === 'ready') {
      if (!this.alive(this.wreck)) { this.resetRun('WRECK GONE', 'The wreck vanished before the flip'); return; }
      this.blip.x = SALE.x; this.blip.z = SALE.z; this.blip.color = '#3cdc5a';
      this.game.frameBlips.push(this.blip);
      this.saleRing.set(SALE.x, 0.06, SALE.z, 4.5 + Math.sin(this.game.time * 4) * 0.4);
      this.saleRing.setColor(0x3cdc5a);
      this.saleRing.setVisible(true);
      const hot = this.game.wanted.level > 0;
      if (Math.hypot(p.x - SALE.x, p.z - SALE.z) < 7) {
        this.offer({
          id: 'wreck-flip-flip', x: SALE.x, y: 1.2, z: SALE.z, r: 7, priority: 5, vehicleOk: true,
          label: hot ? `Flip it loud - +${Math.round(PAY.big * 1.25)} dollars wanted bonus, +heat` : `Flip it loud - +${PAY.big} dollars`,
          act: () => this.flip(),
        });
      }
      text = `READY TO FLIP · ${hot ? 'WANTED BONUS +25%' : 'BIG PAYOUT AT THE WRECK'}`;
    }

    // Rival buyer circles the yard; a catch within 3 m costs 10 s.
    if (this.rival && Math.hypot(cam.x - CX, cam.z - CZ) < 120) {
      this.rivalAngle += dt * (this.phase === 'fitting' ? 0.32 : 0.18);
      const r = 22;
      const tx = CX + Math.cos(this.rivalAngle) * r;
      const tz = CZ + Math.sin(this.rivalAngle) * r;
      const o = this.rival.object;
      o.position.x = tx;
      o.position.z = tz;
      o.rotation.y = -this.rivalAngle + Math.PI / 2;
      try { this.rival.update(dt); } catch { /* not ready yet */ }
      if (this.phase === 'fitting' && this.rivalCooldown <= 0 && Math.hypot(p.x - o.position.x, p.z - o.position.z) < 3) {
        this.rivalCooldown = 5;
        this.deadline -= 10;
        this.caught++;
        this.game.bus.emit('toast', { big: 'RIVAL SPOTTED YOU!', small: 'He undercuts your deal - 10 seconds off the clock' });
      }
    }
    this.beaconMat.emissiveIntensity = this.phase !== 'idle' ? 1.6 + Math.sin(this.game.time * 6) * 1.1 : 0.8;
    this.setHud(text);
  }

  dispose() {
    this.belt?.dispose(); this.belt = null;
    this.eyeMat.dispose();
    this.disposed = true;
    if (this.wreck && !this.wreck.destroyed && this.game.player.vehicle !== this.wreck) {
      try { this.game.removeVehicle(this.wreck); } catch { /* already gone */ }
    }
    this.wreck = null;
    this.stopRing.remove();
    this.saleRing.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.beaconMat.dispose();
    delete (this.game as any).wreckFlipMarket;
  }
}
