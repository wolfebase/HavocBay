/**
 * S759 - Night Ferry Patrol. 21:00-23:00 rent a patrol boat at the night
 * ferry (pavement -94,-217, 12 m off street x=-82) for PAY.petty, then work 5 blipped crossings in order:
 * hold to check fares 1 s for PAY.petty each. A fare dodger (35%) needs a
 * hold to collect or the crossing pays nothing; a smuggler (20%) adds 50
 * heat unless checked. Finish all 5 for PAY.job. Reuses FerryFare's fare
 * board (nearest ferry nudges the first crossing) and game.wanted; the
 * patrol boat is a real Boat (speed-h) driven like JetSkiRental, with a
 * VEHICLE_SPECS spawnVehicle fallback if no boat def loads.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { Boat, BOAT_DEFS, SEA_Y, waterLevelAt, bindWaterCity, bestYaw } from '../entities/Boat';
import { terrainHeight } from '../world/Layout';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const BASE = { x: -94, z: -217 }; // pavement, 12 m west of street x=-82
const OPEN_H = 21, CLOSE_H = 23;
const CROSSINGS = 5;
const CHECK_R = 8, MISS_R = 20;
const PATROL_S = 360;
const FAR = 420;

interface Crossing { x: number; z: number; dodger: boolean; smuggler: boolean; }

export class NightFerryPatrol implements System {
  static anchor = { x: BASE.x, z: BASE.z, r: 90 };

  private group = new THREE.Group();
  private ring!: InstHandle;
  private hud: HTMLDivElement;
  private lastHud = '';
  private disposed = false;
  private visible = false;

  private live = false;
  private boat: Boat | null = null;
  private fallbackCar: Vehicle | null = null;
  private targets: Crossing[] = [];
  private idx = 0;
  private checking = false;
  private left = 0;
  private paid = 0;
  private prevCamDist = 6.5;
  private blip: { x: number; z: number; color: string; size?: number } = { x: BASE.x, z: BASE.z, color: '#ffd23f', size: 9 };

  constructor(private game: Game) {
    (game as any).nightFerryPatrol = this;
    this.group.name = 'night-ferry-patrol';
    this.game.gfx.scene.add(this.group);
    this.buildDock();
    this.ring = inst.add('ring', { x: BASE.x, y: 0.15, z: BASE.z, scale: 5, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;white-space:pre-line';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.live) this.endPatrol(false, 'Patrol over - you went down'); });
  }

  debug() {
    return { active: this.live, visible: this.visible, live: this.live, crossing: this.idx,
      done: this.live ? this.idx : CROSSINGS, paid: this.paid, checking: this.checking,
      boat: !!this.boat, open: this.isOpen() };
  }

  busy() { return this.live; }

  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private buildDock() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); parts.push(g);
    };
    const gy = 0.2;
    box(BASE.x, gy + 1.1, BASE.z, 3.2, 2.2, 2.6, 0x2b4a5e);            // patrol hut
    box(BASE.x, gy + 2.35, BASE.z, 3.8, 0.3, 3.2, 0xffd23f);          // roof
    box(BASE.x, gy + 1.3, BASE.z + 1.35, 2.6, 0.9, 0.12, 0xffe9a8);    // lit window
    box(BASE.x, gy + 3.1, BASE.z, 6, 0.6, 0.3, 0x1a7a8a);              // sign board (east edge x -91, 9 m off street)
    box(BASE.x - 3, gy + 0.1, BASE.z + 2, 0.5, 0.2, 6, 0x6b4a2a);       // pier planks (east pier x -91)
    box(BASE.x + 3, gy + 0.1, BASE.z + 2, 0.5, 0.2, 6, 0x6b4a2a);
    for (let i = 0; i < 3; i++) box(BASE.x - 3 + i * 3, gy + 1.2, BASE.z + 5, 0.35, 2.4, 0.35, 0x3a3c40);
    const geo = mergeGeometries(parts.map((g) => g.toNonIndexed()), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0xffffff, roughness: 0.85 }));
    mesh.name = 'night-ferry-patrol-dock'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // One unique pulsing lamp material on a small mast lamp.
    const lampMat = mats.unique({ color: 0x221100, emissive: 0xffc23f, emissiveIntensity: 1.4 });
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.35, 12, 8), lampMat);
    lamp.position.set(BASE.x, gy + 2.7, BASE.z + 5);
    lamp.castShadow = false; lamp.userData.noBatch = true;
    this.group.add(lamp);
    this.lampMat = lampMat;
  }
  private lampMat: THREE.MeshStandardMaterial | null = null;

  private waterSpot(): THREE.Vector3 | null {
    const c = this.game.city;
    for (let r = 8; r <= 120; r += 4) for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2, x = BASE.x + Math.cos(a) * r, z = BASE.z + Math.sin(a) * r;
      try { if (c.isWater(x, z) && SEA_Y - terrainHeight(x, z) >= 1.6) return new THREE.Vector3(x, SEA_Y, z); } catch { /* */ }
    }
    return null;
  }

  private landSpot(): THREE.Vector3 {
    const c = this.game.city;
    for (let r = 4; r <= 80; r += 4) for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2, x = BASE.x + Math.cos(a) * r, z = BASE.z + Math.sin(a) * r;
      try { if (!c.isWater(x, z)) return new THREE.Vector3(x, 0.5, z); } catch { return new THREE.Vector3(BASE.x, 0.5, BASE.z); }
    }
    return new THREE.Vector3(BASE.x, 0.5, BASE.z);
  }

  /** 5 crossings stepping out from base. First one nudges toward a FerryFare ferry if one is near. */
  private makeTargets(boatMode: boolean): Crossing[] {
    const out: Crossing[] = [];
    let px = BASE.x, pz = BASE.z;
    const ferry = this.game.feature<{ debug?: () => unknown }>('FerryFare');
    let ferryX: number | null = null, ferryZ: number | null = null;
    try {
      const ff = (this.game as any).ferries;
      const list = ff?.ferries as { x: number; z: number; state: string }[] | undefined;
      if (list?.length && ferry) {
        let best = Infinity; for (const f of list) { const d = Math.hypot(f.x - px, f.z - pz); if (d < best) { best = d; ferryX = f.x; ferryZ = f.z; } }
        if (best > 140) { ferryX = null; ferryZ = null; }
      }
    } catch { /* no ferry data */ }
    const c = this.game.city;
    for (let i = 0; i < CROSSINGS; i++) {
      const wantX = i === 0 && ferryX !== null ? ferryX : px + (i % 2 ? -38 : 34) + (i * 7 % 13);
      const wantZ = pz + 38 + i * 6;
      let found: { x: number; z: number } | null = null;
      for (let r = 0; r <= 60 && !found; r += 6) for (let k = 0; k < 8 && !found; k++) {
        const a = (k / 8) * Math.PI * 2, x = wantX + Math.cos(a) * r, z = wantZ + Math.sin(a) * r;
        try {
          if (boatMode) { if (c.isWater(x, z) && SEA_Y - terrainHeight(x, z) >= 1.4) found = { x, z }; }
          else if (!c.isWater(x, z)) found = { x, z };
        } catch { found = { x, z }; }
      }
      if (!found) found = { x: wantX, z: wantZ };
      out.push({ x: found.x, z: found.z, dodger: Math.random() < 0.35, smuggler: Math.random() < 0.2 });
      px = found.x; pz = found.z;
    }
    return out;
  }

  private startPatrol() {
    const p = this.game.player;
    if (this.live || p.vehicle || this.game.dead) return;
    if (!this.isOpen()) { this.game.hud.toast('NIGHT FERRY CLOSED', 'Patrol boats rent 21:00-23:00'); return; }
    if (p.cash < PAY.petty) { this.game.hud.toast('PATROL RENTAL', `${PAY.petty} dollars needed for the boat`); return; }
    let boatMode = false;
    const def = BOAT_DEFS.find((d) => d.id === 'speed-h') ?? BOAT_DEFS[0];
    if (def) {
      try {
        bindWaterCity(this.game.city);
        const home = this.waterSpot();
        if (home) { this.boat = new Boat(this.game, def, home, bestYaw(home.x, home.z)); this.boat.moored = false; boatMode = true; }
      } catch { this.boat = null; }
    }
    if (!boatMode) {
      const kind = Object.keys(VEHICLE_SPECS).find((k) => /boat|ferry|ship/i.test(k)) ?? 'van';
      const s = this.landSpot();
      try { this.fallbackCar = this.game.spawnVehicle(kind, new THREE.Vector3(s.x, 0.9, s.z), 0, 0x1a7a8a); } catch { this.fallbackCar = null; }
      if (!this.fallbackCar) { this.game.hud.toast('NO PATROL BOAT', 'Try again in a moment'); return; }
    }
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'night ferry patrol rental' });
    this.targets = this.makeTargets(boatMode);
    this.idx = 0; this.checking = false; this.paid = 0; this.left = PATROL_S; this.live = true;
    this.prevCamDist = this.game.camDist;
    this.game.camDist = 7;
    this.ring.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'night-ferry-patrol', text: 'Patrol 5 night crossings - check every fare' });
    this.game.bus.emit('toast', { big: 'NIGHT FERRY PATROL', small: `5 crossings - ${PAY.petty} dollars each, ${PAY.job} dollars on completion` });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* */ }
  }

  private resolveChecking(ok: boolean) {
    const t = this.targets[this.idx];
    if (!t) return;
    this.checking = false;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'ferry fare checked' });
      this.paid += PAY.petty;
      this.game.bus.emit('toast', { big: `FARE CHECKED ${this.idx + 1} / ${CROSSINGS}`, small: `+${PAY.petty} dollars${t.dodger ? ' - dodger collected' : ''}${t.smuggler ? ' - smuggler waved through, no heat' : ''}` });
    } else {
      this.game.bus.emit('toast', { big: 'CROSSING FORFEIT', small: t.smuggler ? 'Smuggler slipped away - heat rising' : 'Fare dodger got away - no pay for this crossing' });
      if (t.smuggler) { try { this.game.wanted.addHeat(50); } catch { /* wanted not ready */ } }
    }
    this.idx++;
    if (this.idx >= this.targets.length) this.finishPatrol();
  }

  private finishPatrol() {
    if (!this.live) return;
    this.live = false;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'night ferry patrol complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'night-ferry-patrol' });
    this.game.bus.emit('toast', { big: 'PATROL COMPLETE', small: `All ${CROSSINGS} crossings worked - +${PAY.job} dollars` });
    this.releaseCraft();
    this.setHud('');
  }

  private endPatrol(ok: boolean, msg: string) {
    if (!this.live) return;
    this.live = false;
    if (ok) this.game.bus.emit('mission', { kind: 'pass', id: 'night-ferry-patrol' });
    else this.game.bus.emit('mission', { kind: 'fail', id: 'night-ferry-patrol' });
    this.game.bus.emit('toast', { big: ok ? 'PATROL DONE' : 'PATROL OVER', small: msg });
    this.releaseCraft();
    this.setHud('');
  }

  private releaseCraft() {
    const p = this.game.player;
    if (this.boat) {
      this.boat.input.throttle = 0; this.boat.input.steer = 0; this.boat.input.brake = true;
      this.boat.moored = true; this.boat.driver = null;
      const spot = this.landSpot();
      p.body.setEnabled(true);
      try { p.body.setTranslation({ x: spot.x, y: 1, z: spot.z }, true); } catch { p.position.set(spot.x, 1, spot.z); }
      p.velocity.set(0, 0, 0); p.mesh.visible = true;
      this.boat.dispose(); this.boat = null;
    }
    if (this.fallbackCar && !this.fallbackCar.destroyed && this.game.player.vehicle !== this.fallbackCar) {
      try { this.game.removeVehicle(this.fallbackCar); } catch { /* */ }
    }
    this.fallbackCar = null;
    this.game.camDist = this.prevCamDist;
    this.ring?.setVisible(false);
  }

  fixedUpdate(dt: number) {
    if (!this.live || !this.boat) return;
    const b = this.boat;
    if (this.game.dead) { b.input.throttle = 0; b.input.steer = 0; b.input.brake = true; }
    else {
      b.input.throttle = this.game.input.axis('KeyS', 'KeyW');
      b.input.steer = this.game.input.axis('KeyA', 'KeyD');
      b.input.brake = this.game.input.down('Space');
      b.input.boost = this.game.input.down('ShiftLeft');
    }
    b.fixedUpdate(dt, this.game.time);
  }

  private rideBoat() {
    const b = this.boat; if (!b) return;
    const p = this.game.player;
    const def = BOAT_DEFS.find((d) => d.id === 'speed-h') ?? BOAT_DEFS[0];
    const seat = b.local(0, (def?.seatY ?? 0.88), -b.hl * 0.1);
    try { p.body.setTranslation({ x: seat.x, y: seat.y + 0.9, z: seat.z }, false); } catch { /* */ }
    p.position.copy(seat); p.velocity.set(0, 0, 0);
    p.moveSpeed = 0; p.grounded = true; p.facing = b.yaw;
    p.mesh.visible = true; p.mesh.position.copy(seat); p.mesh.rotation.y = b.yaw;
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    this.visible = this.live || Math.hypot(cam.x - BASE.x, cam.z - BASE.z) < FAR;
    this.group.visible = this.visible;
    if (this.lampMat) this.lampMat.emissiveIntensity = 1.1 + Math.sin(this.game.time * 2.2) * 0.5;
    if (!this.visible) return;

    const p = this.game.player;
    if (!this.live) {
      if (!p.vehicle && !this.game.dead && Math.hypot(p.position.x - BASE.x, p.position.z - BASE.z) < 8) {
        this.game.frameBlips.push(this.blip);
        this.ring.set(BASE.x, 0.15, BASE.z, 5 + Math.sin(this.game.time * 3) * 0.5);
        this.ring.setVisible(true);
        if (this.isOpen()) {
          (this.game as any).interact?.offer({
            id: 'night-ferry-patrol-rent', x: BASE.x, y: 1, z: BASE.z, r: 8, priority: 4,
            label: `Rent patrol boat - ${PAY.petty} dollars, ${CROSSINGS} crossings`,
            act: () => this.startPatrol(),
          });
        } else {
          this.setHud(`NIGHT FERRY PATROL - opens 21:00 (${PAY.petty} dollars, ${CROSSINGS} crossings)`);
        }
      } else { this.ring.setVisible(false); this.setHud(''); }
      return;
    }

    // Live patrol.
    this.left -= dt;
    if (this.left <= 0) { this.endPatrol(false, 'Shift ended - patrol time ran out'); return; }
    if (this.game.dead) { this.endPatrol(false, 'Patrol over - you went down'); return; }
    if (this.boat) { this.boat.syncMesh(dt); this.rideBoat(); if (this.game.input.pressed('KeyF')) { this.game.input.consume?.('KeyF'); this.endPatrol(false, 'You left the patrol boat'); return; } }
    const t = this.targets[this.idx];
    if (!t) { this.finishPatrol(); return; }
    const px = this.boat ? this.boat.position.x : p.position.x;
    const pz = this.boat ? this.boat.position.z : p.position.z;
    const d = Math.hypot(px - t.x, pz - t.z);
    this.blip.x = t.x; this.blip.z = t.z;
    this.game.frameBlips.push(this.blip);
    this.ring.set(t.x, this.boat ? waterLevelAt(t.x, t.z) + 0.15 : 0.15, t.z, 6 + Math.sin(this.game.time * 3) * 0.6);
    this.ring.setColor(t.dodger ? 0xff6a4a : t.smuggler ? 0xffd23f : 0x3fe07a);
    this.ring.setVisible(true);

    if (!this.checking && d < CHECK_R) {
      this.checking = true;
      const label = t.dodger && t.smuggler ? 'Collect fare AND search smuggler' : t.dodger ? 'Collect from fare dodger' : t.smuggler ? 'Search for smuggler' : 'Check fares';
      (this.game as any).interact?.offer({
        id: `night-ferry-patrol-${this.idx}`, x: t.x, y: 1, z: t.z, r: 8, priority: 6, hold: 1, vehicleOk: true,
        label: `${label} - ${this.idx + 1}/${CROSSINGS}`,
        act: () => { if (this.live && this.checking) this.resolveChecking(true); },
      });
    }
    if (this.checking && d > MISS_R) this.resolveChecking(false);

    const kind = t.dodger && t.smuggler ? 'DODGER + SMUGGLER' : t.dodger ? 'FARE DODGER' : t.smuggler ? 'POSSIBLE SMUGGLER' : 'CHECK FARES';
    this.setHud(`NIGHT FERRY PATROL  ${Math.min(this.idx + 1, CROSSINGS)}/${CROSSINGS}  ${Math.ceil(this.left)}s\n${this.checking ? `HOLD TO WORK - ${kind}` : `GO TO THE MARKER - ${kind}`}  ·  paid ${this.paid}`);
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.boat) { this.boat.dispose(); this.boat = null; }
    if (this.fallbackCar && !this.fallbackCar.destroyed && this.game.player.vehicle !== this.fallbackCar) {
      try { this.game.removeVehicle(this.fallbackCar); } catch { /* */ }
    }
    this.fallbackCar = null;
    this.ring?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.geometry.dispose(); const mt = m.material as THREE.Material; if (mt && mt !== this.lampMat) { /* shared mats stay */ } } });
    if (this.lampMat) { this.lampMat.dispose(); this.lampMat = null; }
    delete (this.game as any).nightFerryPatrol;
  }
}
