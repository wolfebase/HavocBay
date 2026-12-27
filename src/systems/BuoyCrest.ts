import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

// Moved from (2020, 886), on land outside the map, to open sea at (1470, 886):
// 85 m west of the shoreline (x ~1555 at z 886), buoys float at SEA_Y (-0.6).
// near.mjs 1470 886 25: WATER, free: nothing within 25 m. Jetty on the land at
// (1582, 886), ground y 2.0; boat home (1525, 886) in the water.
const CX = 1470, CZ = 886;
const JETTY_X = 1582, JETTY_Z = 886;
const HOME_X = 1525, HOME_Z = 886;
const SEA_Y = -0.6;
const RUN_LEN = 240;
const CREST_MIN = 0.6; // crestiness above this counts as on the crest
const WAVE_LAMBDA = 26; // metres between wave crests, along the current
const WAVE_SPEED = 7; // metres per second the wave travels
const CUR_X = 0.8, CUR_Z = 0.6; // the shown current, unit vector

interface Buoy {
  hx: number; hz: number; x: number; z: number;
  ax: number; az: number; range: number; s: number; drift: number;
  phase: number; amp: number; hit: boolean; cd: number; flash: number;
}

const _m = new THREE.Matrix4();
const _e = new THREE.Euler();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _col = new THREE.Color();
const _pos = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);

function paint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function merge(parts: THREE.BufferGeometry[]): THREE.Mesh | null {
  const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
  parts.forEach((p) => p.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
  mesh.castShadow = false; mesh.receiveShadow = true;
  return mesh;
}

export class BuoyCrest implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private boat = new THREE.Group();
  private ride: { mesh: THREE.Group; root: THREE.Group } | null = null;
  private buoys: Buoy[] = [];
  private batch: InstBatch | null = null;
  private rings: InstHandle[] = [];
  private lanes: InstHandle[] = [];
  private flows: InstHandle[] = [];
  private waveFront: InstHandle | null = null;
  private watchers: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: JETTY_X, z: JETTY_Z, color: '#ff8a2a', size: 8 };
  private running = false;
  private hits = 0;
  private timeLeft = RUN_LEN;
  private boatX = HOME_X; private boatZ = HOME_Z; private boatYaw = Math.PI / 2;
  private boatSpeed = 0;
  private disposed = false;
  private myGeos: THREE.BufferGeometry[] = [];
  private jettyY = 2.0;

  constructor(private game: Game) {
    (game as any).buoyCrest = this;
    this.group.name = 'buoy-crest';
    this.game.gfx.scene.add(this.group);
    try { this.jettyY = game.city.heightAt(JETTY_X, JETTY_Z); } catch { /* flat fallback */ }
    if (!Number.isFinite(this.jettyY)) this.jettyY = 2.0;

    const homes: [number, number][] = [[1446, 872], [1454, 886], [1462, 900], [1474, 878], [1486, 894]];
    homes.forEach(([hx, hz], i) => {
      const a = Math.atan2(CUR_Z, CUR_X) + (i - 2) * 0.16;
      const range = 10 + i * 0.8;
      this.buoys.push({ hx, hz, x: hx, z: hz, ax: Math.cos(a), az: Math.sin(a), range, s: -range + i * 2.5, drift: 0.7 + i * 0.12, phase: i * 1.31, amp: 0.85, hit: false, cd: 0, flash: 0 });
    });
    this.buildJetty();
    this.buildBoat();
    this.buildBuoys();
    this.buildWatchers();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.stopRun(false); });
  }

  private buildJetty() {
    const parts: THREE.BufferGeometry[] = [];
    // Planks run west from the shore (x ~1568) out into the sea; JETTY_X stays on land.
    for (let i = 0; i < 7; i++) {
      const g = new THREE.BoxGeometry(1.15, 0.18, 2.3);
      g.translate(1568 - i * 1.3, 1.05, JETTY_Z + i * 0.35);
      parts.push(paint(g, i % 2 ? 0x8a5f38 : 0x9c6f42));
    }
    for (const dx of [0, 3.5, 7, 10.5]) for (const dz of [-1, 1]) {
      const g = new THREE.CylinderGeometry(0.13, 0.13, 2.6, 8);
      g.translate(1568 - dx, -0.2, JETTY_Z - dx * 0.35 + dz);
      parts.push(paint(g, 0x5a4a36));
    }
    const rail = new THREE.BoxGeometry(9.6, 0.12, 0.12);
    rail.translate(1563, 2.05, JETTY_Z - 1.7);
    parts.push(paint(rail, 0x3d4450));
    const mesh = merge(parts);
    if (mesh) { this.group.add(mesh); this.myGeos.push(mesh.geometry); }
    props.add(this.group, 'stall', { x: 1588, z: 878, rotY: 0.5, text: 'BUOY CREST', color: 0x14b8a6 });
    props.add(this.group, 'lamp', { x: 1584, z: 880, rotY: 0.3 });
    props.add(this.group, 'floodlight', { x: 1590, z: 886, rotY: 1.1, color: 0xffe9a8 });
    props.add(this.group, 'crates', { x: 1586, z: 892, rotY: 0.4 });
    props.add(this.group, 'barrels', { x: 1592, z: 881, rotY: -0.3, color: 0xd8483a });
    props.add(this.group, 'bench', { x: 1588, z: 890, rotY: 0.2 });
  }

  private buildBoat() {
    this.boat.name = 'buoy-crest-boat';
    this.boat.userData.ride = true;
    const parts: THREE.BufferGeometry[] = [];
    const hull = new THREE.BoxGeometry(2.4, 0.7, 4.6); hull.translate(0, 0.35, -0.4);
    parts.push(paint(hull, 0x0e7a8a));
    const bow = new THREE.ConeGeometry(1.7, 1.7, 4); bow.rotateX(Math.PI / 2); bow.scale(0.72, 1, 1); bow.translate(0, 0.35, 2.6);
    parts.push(paint(bow, 0x0e7a8a));
    const deck = new THREE.BoxGeometry(2.1, 0.14, 4.8); deck.translate(0, 0.76, -0.4);
    parts.push(paint(deck, 0xf2f4f6));
    const stripe = new THREE.BoxGeometry(2.44, 0.16, 0.5); stripe.translate(0, 0.5, 0.6);
    parts.push(paint(stripe, 0xffd23f));
    const cabin = new THREE.BoxGeometry(1.7, 0.8, 1.6); cabin.translate(0, 1.2, -1.2);
    parts.push(paint(cabin, 0xffffff));
    const glass = new THREE.BoxGeometry(1.72, 0.45, 0.1); glass.translate(0, 1.3, -0.38);
    parts.push(paint(glass, 0x224455));
    const motor = new THREE.BoxGeometry(0.9, 1.0, 0.5); motor.translate(0, 0.9, -2.9);
    parts.push(paint(motor, 0x2a2f36));
    for (const sx of [-0.55, 0.55]) {
      const seat = new THREE.BoxGeometry(0.9, 0.35, 0.9); seat.translate(sx, 0.95, 0.3);
      parts.push(paint(seat, 0xd8483a));
    }
    const mesh = merge(parts);
    if (mesh) { this.boat.add(mesh); this.myGeos.push(mesh.geometry); }
    const lampGeo = new THREE.BoxGeometry(0.4, 0.12, 0.12);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, mats.basic({ color: 0xffe9a8 }));
    lamp.position.set(0, 1.68, -1.2);
    this.boat.add(lamp);
    this.boat.position.set(this.boatX, -0.35, this.boatZ);
    this.boat.rotation.y = this.boatYaw;
    this.group.add(this.boat);
    this.ride = { mesh: this.boat, root: this.boat };
  }

  private buildBuoys() {
    if (!inst.hasKind('buoycrest-buoy')) {
      const parts: THREE.BufferGeometry[] = [];
      const base = new THREE.CylinderGeometry(0.48, 0.55, 0.7, 10); base.translate(0, 0.1, 0);
      parts.push(paint(base, 0xff6a1f));
      const cone = new THREE.ConeGeometry(0.5, 0.95, 10); cone.translate(0, 0.85, 0);
      parts.push(paint(cone, 0xe62e2e));
      const cap = new THREE.CylinderGeometry(0.14, 0.14, 0.3, 8); cap.translate(0, 1.45, 0);
      parts.push(paint(cap, 0xf2f4f6));
      const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
      parts.forEach((p) => p.dispose());
      if (geo) inst.defineKind('buoycrest-buoy', geo, mats.std({ vertexColors: true, roughness: 0.6 }));
    }
    this.batch = inst.batch('buoycrest-buoy', 5, { owner: this.group });
    this.buoys.forEach((b, i) => {
      const h = inst.add('ring', { x: b.x, y: SEA_Y + 0.2, z: b.z, scale: 1.7, color: 0xff8a2a, owner: this.group });
      this.rings.push(h);
      // shown current: a flat lane along the buoy's drift axis, plus a flow dot that runs ahead of it
      this.lanes.push(inst.add('box', { x: b.hx, y: SEA_Y + 0.08, z: b.hz, sx: b.range * 2 + 3, sy: 0.06, sz: 0.55, rotY: Math.atan2(-b.az, b.ax), color: 0x2fd8ff, owner: this.group }));
      this.flows.push(inst.add('orb', { x: b.x, y: SEA_Y + 0.3, z: b.z, scale: 0.35, color: 0x7ff2ff, owner: this.group }));
      _m.makeTranslation(b.x, -0.25, b.z);
      this.batch!.setMatrixAt(i, _m);
    });
    // one wave-front line sweeping across the field along the current (perpendicular strip)
    this.waveFront = inst.add('box', { x: CX, y: SEA_Y + 0.12, z: CZ, sx: 52, sy: 0.08, sz: 0.7, rotY: Math.atan2(-CUR_X, -CUR_Z), color: 0xbfffff, owner: this.group });
  }

  private buildWatchers() {
    const spots: [number, number][] = [[1584, 881], [1587, 879], [1585, 891], [1589, 889]];
    spots.forEach(([x, z], i) => {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('beach', i % 2 === 1, () => 0.2 + i * 0.17));
      let y = 1;
      try { const h = this.game.city.heightAt(x, z); if (Number.isFinite(h)) y = h; } catch { /* fallback */ }
      m.object.position.set(x, y, z);
      m.object.rotation.y = 1.2 + i * 0.5;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.watchers.push(m);
    });
  }

  private crestiness(b: Buoy, t: number) {
    const proj = (b.x - CX) * CUR_X + (b.z - CZ) * CUR_Z;
    const w = Math.sin((Math.PI * 2 / WAVE_LAMBDA) * (proj - WAVE_SPEED * t));
    const c = 0.5 + 0.5 * w;
    return c * c;
  }

  private buoyY(b: Buoy, t: number) {
    return SEA_Y + 0.35 + b.amp * this.crestiness(b, t) + 0.08 * Math.sin(t * 1.3 + b.phase);
  }

  private crestReady(b: Buoy, t: number) {
    return this.crestiness(b, t) > CREST_MIN;
  }

  private driftBuoy(b: Buoy, d: number, t: number) {
    b.s += b.drift * d;
    if (b.s > b.range) { b.s = b.range; b.drift = -Math.abs(b.drift); }
    else if (b.s < -b.range) { b.s = -b.range; b.drift = Math.abs(b.drift); }
    const wob = Math.sin(t * 0.7 + b.phase) * 1.2;
    b.x = b.hx + b.ax * b.s - b.az * wob;
    b.z = b.hz + b.az * b.s + b.ax * wob;
  }

  private sound(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: _pos.set(this.boatX, 1, this.boatZ) }); } catch { /* no audio */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private open() {
    const h = this.game.gfx.timeOfDay;
    return h >= 8 && h < 19;
  }

  private startRun() {
    if (this.running || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('BUOY CREST CLOSED', 'Open 08:00 to 19:00'); return; }
    if (!charge(this.game, PAY.petty, 'buoy crest entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.buoys.forEach((b, i) => { b.s = -b.range + i * 2.5; b.drift = Math.abs(b.drift); b.hit = false; b.cd = 0; b.flash = 0; this.driftBuoy(b, 0, this.game.time); });
    this.boatX = HOME_X; this.boatZ = HOME_Z; this.boatYaw = Math.PI / 2; this.boatSpeed = 0;
    this.hits = 0; this.timeLeft = RUN_LEN; this.running = true;
    const p = this.game.player;
    try { p.body.setEnabled(false); } catch { /* body already off */ }
    if (this.ride) (this.game as any).flying = this.ride;
    this.game.bus.emit('mission', { kind: 'start', id: 'buoy-crest', text: 'Bump 5 buoys on their crest' });
    this.game.hud.toast('BUOY CREST', 'Ride the boat. Bump a buoy only at the crest');
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  private stopRun(pay: boolean) {
    if (!this.running) return;
    this.running = false;
    const p = this.game.player;
    if ((this.game as any).flying === this.ride) (this.game as any).flying = null;
    (this.game as any).craftExitT = this.game.time;
    try { p.body.setEnabled(true); } catch { /* ignore */ }
    try { p.teleport(_v.set(JETTY_X, this.jettyY, JETTY_Z)); } catch { p.position.set(JETTY_X, this.jettyY, JETTY_Z); }
    p.velocity.set(0, 0, 0);
    this.boatSpeed = 0;
    if (!pay) { this.setHud(''); return; }
    if (this.hits >= 5) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'buoy crest - all five' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'buoy-crest' });
      this.game.hud.toast('PERFECT CREST RUN', `+${PAY.score} dollars`);
    } else if (this.hits >= 4) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'buoy crest - four' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'buoy-crest' });
      this.game.hud.toast('BUOY CREST', `+${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'buoy-crest' });
      this.game.hud.toast('BUOY CREST', `Only ${this.hits} of 5 - wait for the crest`);
    }
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
    this.setHud('');
  }

  private bump(i: number) {
    const b = this.buoys[i];
    if (!b || b.hit || b.cd > 0 || !this.running) return;
    const t = this.game.time;
    if (this.crestReady(b, t)) {
      b.hit = true; b.flash = 1; this.hits++;
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
      if (this.hits >= 5) { this.stopRun(true); return; }
      this.game.hud.toast('ON THE CREST', `${this.hits} of 5 buoys`);
    } else {
      const taken = takeUpTo(this.game, PAY.petty, 'buoy crest - off the crest');
      b.cd = 2; b.flash = 1;
      this.sound('/assets/audio/kenney-interface-sounds/back_001.ogg');
      this.game.hud.toast('OFF THE CREST', taken > 0 ? `${taken} dollars lost - wait for the wave` : 'Wait for the wave to crest');
    }
  }

  busy() { return this.running; }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < 300 * 300 || this.running;
    this.group.visible = near;
    if (!near) return;
    const t = this.game.time;
    const p = this.game.player.position;

    // wave front sweeping along the current, then buoys drifting and riding it
    if (this.waveFront) {
      const front = 13 + ((WAVE_SPEED * t + WAVE_LAMBDA * 0.25) % WAVE_LAMBDA);
      this.waveFront.setTRS(CX + CUR_X * front, SEA_Y + 0.12, CZ + CUR_Z * front, 52, 0.08, 0.7, Math.atan2(-CUR_X, -CUR_Z));
    }
    if (this.batch) {
      for (let i = 0; i < this.buoys.length; i++) {
        const b = this.buoys[i];
        this.driftBuoy(b, d, t);
        b.cd = Math.max(0, b.cd - d);
        b.flash = Math.max(0, b.flash - d * 2);
        const y = this.buoyY(b, t);
        const ready = !b.hit && this.crestReady(b, t);
        _e.set(Math.cos(t * 1.4 + b.phase) * 0.14, 0, Math.sin(t * 1.1 + b.phase) * 0.14);
        _q.setFromEuler(_e);
        _m.compose(_v.set(b.x, y, b.z), _q, _s);
        this.batch!.setMatrixAt(i, _m);
        this.batch.setColorAt(i, _col.setHex(b.hit ? 0x3cdc5a : b.flash > 0 ? 0xff4444 : ready ? 0x2fd8ff : 0xff8a2a));
        const r = this.rings[i];
        if (r) {
          r.set(b.x, y + 0.12, b.z, b.hit ? 2.1 : ready ? 2.0 : 1.6);
          r.setColor(b.hit ? 0x3cdc5a : ready ? 0x2fd8ff : 0xff8a2a);
          r.setVisible(true);
        }
        const f = this.flows[i];
        if (f) {
          const lead = 3 + Math.sin(t * 2 + b.phase) * 1.5;
          f.set(b.x + b.ax * lead, SEA_Y + 0.3, b.z + b.az * lead, 0.35);
          f.setColor(ready ? 0xbfffff : 0x2fd8ff);
          f.setVisible(!b.hit);
        }
      }
    }

    // boat
    if (this.running) this.driveBoat(d);
    else {
      this.boat.position.set(this.boatX, -0.35 + Math.sin(t * 1.4) * 0.12, this.boatZ);
      this.boat.rotation.set(Math.sin(t * 1.1) * 0.03, this.boatYaw, Math.cos(t * 1.3) * 0.04);
    }

    // watchers
    if (dx * dx + dz * dz < 120 * 120) for (const w of this.watchers) w.update(d);

    // offers + HUD
    if (!this.game.dead) {
      const inter = (this.game as any).interact;
      if (inter && !this.running && this.open() && (p.x - JETTY_X) ** 2 + (p.z - JETTY_Z) ** 2 < 49) {
        inter.offer({ id: 'buoy-crest-start', x: JETTY_X, y: this.jettyY + 1, z: JETTY_Z, r: 6, priority: 3, vehicleOk: true, label: `Launch the boat - ${PAY.petty} dollars`, act: () => this.startRun() });
      }
      if (inter && this.running) {
        let best = -1, bestD = 4.2 * 4.2;
        for (let i = 0; i < this.buoys.length; i++) {
          const b = this.buoys[i];
          if (b.hit || b.cd > 0) continue;
          const d2 = (b.x - this.boatX) ** 2 + (b.z - this.boatZ) ** 2;
          if (d2 < bestD) { bestD = d2; best = i; }
        }
        if (best >= 0) {
          const b = this.buoys[best];
          inter.offer({ id: 'buoy-crest-bump', x: b.x, y: this.buoyY(b, t), z: b.z, r: 4.5, priority: 6, vehicleOk: true, label: this.crestReady(b, t) ? 'Bump the buoy - ON THE CREST' : 'Bump the buoy - wait for the crest', act: () => this.bump(best) });
        }
        inter.offer({ id: 'buoy-crest-end', x: this.boatX, y: 1, z: this.boatZ, r: 3, priority: 1, vehicleOk: true, label: 'End the run', act: () => this.stopRun(true) });
      }
    }
    if (this.running) {
      this.setHud(`BUOY CREST ${this.hits}/5 - ${Math.max(0, Math.ceil(this.timeLeft))}s left`);
    } else if (this.open() && (p.x - JETTY_X) ** 2 + (p.z - JETTY_Z) ** 2 < 64) {
      this.setHud('BUOY CREST - launch at the jetty');
    } else this.setHud('');

    if (this.running && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 22500) this.game.frameBlips.push(this.blip);
    else if (!this.running && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 22500) this.game.frameBlips.push(this.blip);
  }

  private driveBoat(d: number) {
    const inp = this.game.input;
    const thr = inp.axis('KeyS', 'KeyW');
    const steer = inp.axis('KeyA', 'KeyD');
    this.boatSpeed += thr * 9 * d;
    this.boatSpeed -= this.boatSpeed * 0.35 * d;
    if (thr === 0) this.boatSpeed -= this.boatSpeed * 0.5 * d;
    this.boatSpeed = Math.max(-5, Math.min(12, this.boatSpeed));
    this.boatYaw -= steer * d * 0.85 * Math.max(-1, Math.min(1, this.boatSpeed / 6));
    const nx = this.boatX + Math.sin(this.boatYaw) * this.boatSpeed * d;
    const nz = this.boatZ + Math.cos(this.boatYaw) * this.boatSpeed * d;
    let ok = nx > 1420 && nx < 1548 && nz > 830 && nz < 942;
    if (ok) { try { ok = this.game.city.isWater(nx, nz); } catch { ok = true; } }
    if (ok) { this.boatX = nx; this.boatZ = nz; } else this.boatSpeed *= 0.5;
    this.boat.position.set(this.boatX, -0.35 + Math.sin(this.game.time * 1.4) * 0.12, this.boatZ);
    this.boat.rotation.set(Math.sin(this.game.time * 1.1) * 0.03, this.boatYaw, Math.cos(this.game.time * 1.3) * 0.04);
    const pl = this.game.player;
    pl.position.set(this.boatX, 0.9, this.boatZ);
    pl.velocity.set(0, 0, 0);
    pl.facing = this.boatYaw;
    if (pl.mesh) { pl.mesh.position.set(this.boatX, 0.9, this.boatZ); pl.mesh.rotation.y = this.boatYaw; }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.stopRun(true); }
  }

  debug() {
    const t = this.game.time;
    return { active: this.running, visible: this.group.visible, hits: this.hits, timeLeft: Math.round(this.timeLeft), buoys: this.buoys.length, open: this.open(), drifting: this.buoys.filter((b) => !b.hit).length, onCrest: this.buoys.filter((b) => !b.hit && this.crestReady(b, t)).length };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.running) this.stopRun(false);
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.batch?.dispose();
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    for (const h of this.lanes) h.remove();
    this.lanes.length = 0;
    for (const h of this.flows) h.remove();
    this.flows.length = 0;
    this.waveFront?.remove(); this.waveFront = null;
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).buoyCrest;
  }
}
