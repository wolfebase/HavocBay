/**
 * S529/S1357 - Jet-ski rental and the looping harbour slalom. The hut stands
 * in the west row of the carnival deck at (234, 611), y 2; a real `Boat`
 * of the existing `wavejet` def moors off the pier at (262, 640):
 * rent it for PAY.petty (08:00-19:00) and thread 8 buoys in order - then
 * keep looping. Every buoy adds to a pot that grows with speed and lap,
 * a rival wave-maker crosses the slalom and can shove you with its wake,
 * and bailing (F / tap prompt) banks the pot. Beaching, lap timeout or
 * rental expiry forfeits it. Buoys are one InstancedMesh, the kiosk /
 * wake are one merged mesh, and all work sleeps when the camera is
 * > 600 m from the pier and no rental is live.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Boat, BOAT_DEFS, SEA_Y, waterLevelAt, bindWaterCity } from '../entities/Boat';
import { terrainHeight } from '../world/Layout';
import { landSpot } from './Boats';
import { PAY } from './Bank';
import { mats } from '../render/Mats';

const PIER_X = 262;
const PIER_Z = 640;
const HUT_X = 234;
const HUT_Z = 611;
const HUT_Y = 2;
const RENT_S = 600;
const COURSE_S = 90;
const BUOY_R = 5;
const JUMP_CD = 8;
const JUMP_MIN_SPEED = 10;

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class JetSkiRental implements System {
  static anchor = { x: HUT_X, z: HUT_Z, r: 90 };
  private group = new THREE.Group();
  private buoys!: THREE.InstancedMesh;
  private ridge!: THREE.Mesh;
  private dummy = new THREE.Object3D();
  private boat: Boat | null = null;
  private rival: Boat | null = null;
  private def: (typeof BOAT_DEFS)[number];
  private spots: { x: number; z: number }[] = [];
  private riding = false;
  private disposed = false;
  private rentalLeft = 0;
  private lapLeft = 0;
  private cleared = 0; // total buoys threaded, across laps
  private nextIdx = 0;
  private lap = 1;
  private pot = 0;
  private bestPot = 0;
  private jumps = 0;
  private airT = 0;
  private jumpCd = 0;
  private wakeCd = 0;
  private rivalNext = 4;
  private rivalLaps = 0;
  private wakePushCd = 0;
  private beachedWarned = false;
  private hudT = 0;
  private status!: HTMLDivElement;
  private statusText = '';
  private prevCamDist = 6.5;
  private blip = { x: HUT_X, z: HUT_Z, color: '#ffd23f', size: 8 };

  busy() { return this.riding; }

  constructor(private game: Game) {
    (game as any).jetSki = this;
    this.def = BOAT_DEFS.find((d) => d.id === 'wavejet') ?? BOAT_DEFS[0];
    this.group.name = 'jet-ski-rental';
    this.group.visible = false;
    this.buildSpots();
    this.buildKiosk();
    this.buildBuoys();
    this.game.gfx.scene.add(this.group);
    if (this.game.hud?.region) {
      this.status = document.createElement('div');
      this.status.style.cssText = 'font-family:Rajdhani,system-ui,sans-serif;font-size:19px;font-weight:700;letter-spacing:1px;color:#ffd98a;text-shadow:0 0 8px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;text-align:center;white-space:pre-line;display:none';
      this.game.hud.region('bc').appendChild(this.status);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.riding) this.endRental('Session over', 0); });
    try { this.bestPot = Number(JSON.parse(localStorage.getItem('havocbay-jetski-best') ?? '{}').best) || 0; } catch { /* first run */ }
  }

  debug() {
    return {
      active: this.riding || (this.game.gfx.timeOfDay >= 8 && this.game.gfx.timeOfDay < 19),
      visible: this.group.visible,
      rented: this.riding,
      buoys: this.cleared,
      next: this.nextIdx,
      lap: this.lap,
      pot: this.pot,
      bestPot: this.bestPot,
      rivalLaps: this.rivalLaps,
      jumps: this.jumps,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.riding) this.endRental('Session over', 0);
    if (this.boat) { try { this.boat.dispose(); } catch { /* already gone */ } this.boat = null; }
    if (this.rival) { try { this.rival.dispose(); } catch { /* already gone */ } this.rival = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.status?.remove();
    this.riding = false;
    delete (this.game as any).jetSki;
  }

  private waterSpot(): THREE.Vector3 {
    // beside the pier, never under its deck: open sky over the mooring
    const c = this.game.city, up = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 });
    for (let z = PIER_Z + 8; z < PIER_Z + 320; z += 6) for (const off of [16, -16, 24, -24, 32, -32]) {
      const x = PIER_X + off;
      if (!c.isWater(x, z) || SEA_Y - terrainHeight(x, z) < 1.8) continue;
      up.origin = { x, y: SEA_Y + 0.4, z };
      if (!this.game.world.castRay(up, 25, true)) return new THREE.Vector3(x, SEA_Y, z);
    }
    return new THREE.Vector3(PIER_X, SEA_Y, PIER_Z + 40);
  }

  private buildSpots() {
    // Serpentine: alternate sides of the channel, nudging toward the
    // centreline until every buoy sits on deep enough water.
    const c = this.game.city;
    let z = PIER_Z + 30;
    for (let i = 0; i < 8; i++) {
      let x = i % 2 === 0 ? PIER_X - 34 : PIER_X + 34;
      while (Math.abs(x - PIER_X) > 2 && (!c.isWater(x, z) || SEA_Y - terrainHeight(x, z) < 1.5)) x += Math.sign(PIER_X - x) * 8;
      this.spots.push({ x, z });
      z += 42;
    }
  }

  private buildKiosk() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number) => { geo.translate(x, y, z); parts.push(geo); };
    // hut in the west row, facing the walkway (east); sign on its east face
    add(coloured(new THREE.BoxGeometry(3.4, 2.2, 3.0), 0xd8562c), HUT_X, HUT_Y + 1.1, HUT_Z);
    add(coloured(new THREE.BoxGeometry(3.8, 0.25, 3.4), 0x24405a), HUT_X, HUT_Y + 2.35, HUT_Z);
    add(coloured(new THREE.BoxGeometry(0.12, 1.0, 1.6), 0xffd23a), HUT_X + 1.78, HUT_Y + 1.6, HUT_Z);
    add(coloured(new THREE.CylinderGeometry(0.09, 0.09, 4.2, 6), 0x39434e), HUT_X + 2.6, HUT_Y + 2.1, HUT_Z);
    add(coloured(new THREE.BoxGeometry(0.12, 0.5, 1.8), 0x0fd8e6), HUT_X + 2.6, HUT_Y + 4.3, HUT_Z);
    add(coloured(new THREE.BoxGeometry(0.14, 0.14, 0.14), 0xffe9a0), HUT_X - 1.2, HUT_Y + 0.12, HUT_Z + 1.2);
    add(coloured(new THREE.BoxGeometry(0.14, 0.14, 0.14), 0xffe9a0), HUT_X + 1.2, HUT_Y + 0.12, HUT_Z + 1.2);
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.2, emissive: 0xffd23a, emissiveIntensity: 0.06 }));
    mesh.name = 'jet-ski-kiosk';
    mesh.castShadow = false;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildBuoys() {
    const barrel = coloured(new THREE.CylinderGeometry(0.85, 1.05, 1.1, 10), 0xff5a1f);
    barrel.translate(0, 0.55, 0);
    const cone = coloured(new THREE.ConeGeometry(0.55, 0.9, 10), 0xffd23a);
    cone.translate(0, 1.55, 0);
    const merged = mergeGeometries([barrel.toNonIndexed(), cone.toNonIndexed()], false);
    if (!merged) return;
    this.buoys = new THREE.InstancedMesh(merged, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.1, emissive: 0xff8a3a, emissiveIntensity: 0.25 }), this.spots.length);
    this.buoys.name = 'jet-ski-buoys';
    this.buoys.castShadow = false;
    this.buoys.receiveShadow = false;
    this.buoys.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.buoys.frustumCulled = false;
    for (let i = 0; i < this.spots.length; i++) {
      this.dummy.position.set(this.spots[i].x, SEA_Y + 0.1, this.spots[i].z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      this.buoys.setMatrixAt(i, this.dummy.matrix);
      this.buoys.setColorAt(i, new THREE.Color(0x8899aa));
    }
    if (this.buoys.instanceColor) this.buoys.instanceColor.needsUpdate = true;
    this.buoys.visible = false;
    this.group.add(this.buoys);
    // Foam wake ridge mid-course: ride it fast for air.
    this.ridge = new THREE.Mesh(new THREE.BoxGeometry(16, 0.5, 3.2), mats.std({ color: 0xeaf6ff, roughness: 0.65 }));
    this.ridge.name = 'jet-ski-ridge'; this.ridge.position.set(PIER_X, -0.35, this.spots[3]?.z ?? PIER_Z + 180); this.ridge.visible = false;
    this.group.add(this.ridge);
  }

  private ensureBoat() {
    if (this.boat) return this.boat;
    try {
      bindWaterCity(this.game.city);
      const home = this.waterSpot();
      this.boat = new Boat(this.game, this.def, home, 0);
      this.boat.moored = true;
    } catch (e) { console.warn('jet-ski boat failed', e); this.boat = null; }
    return this.boat;
  }

  private ensureRival() {
    if (this.rival) return this.rival;
    const s = this.spots[3];
    if (!s) return null;
    try {
      bindWaterCity(this.game.city);
      this.rival = new Boat(this.game, this.def, new THREE.Vector3(s.x, SEA_Y, s.z), 0);
      this.rival.moored = false;
      this.rival.driver = 'ai';
    } catch (e) { console.warn('jet-ski rival failed', e); this.rival = null; }
    return this.rival;
  }

  private stopRival() {
    const r = this.rival;
    if (!r) return;
    r.driver = null;
    r.input.throttle = 0; r.input.steer = 0; r.input.brake = false; r.input.boost = false;
    r.reset();
    r.moored = true;
  }

  private rent() {
    const g = this.game, p = g.player;
    if (this.riding || p.vehicle || (g as any).flying || p.health <= 0 || g.dead) return;
    const hour = g.gfx.timeOfDay;
    if (hour < 8 || hour >= 19) { g.hud.toast('JET-SKI RENTAL CLOSED', 'Open 08:00-19:00'); return; }
    if (p.cash < PAY.petty) { g.hud.toast('JET-SKI RENTAL', `You need ${PAY.petty} dollars`); return; }
    const b = this.ensureBoat();
    if (!b) { g.hud.toast('JET-SKI RENTAL', 'No ski available right now'); return; }
    g.bus.emit('cash', { amount: -PAY.petty, reason: 'Jet-ski rental' });
    b.reset();
    b.driver = 'player';
    b.moored = false;
    b.body.wakeUp(); // a moored ski sleeps, and a sleeping body ignores the throttle
    b.input.throttle = 0; b.input.steer = 0; b.input.brake = true; b.input.boost = false;
    p.body.setEnabled(false);
    (g as any).flying = b; (g as any).boating = b; // a ride like any other boat: riding camera, RideGuard, no on-foot prompts
    g.camYaw = b.yaw + Math.PI;
    this.prevCamDist = g.camDist;
    g.camDist = 5.5;
    this.riding = true;
    this.rentalLeft = RENT_S;
    this.lapLeft = COURSE_S;
    this.cleared = 0;
    this.nextIdx = 0;
    this.lap = 1;
    this.pot = 0;
    this.jumps = 0;
    this.airT = 0;
    this.jumpCd = 0;
    this.wakeCd = 0;
    this.rivalNext = 4;
    this.rivalLaps = 0;
    this.wakePushCd = 0;
    this.beachedWarned = false;
    this.ensureRival();
    if (this.rival) { this.rival.reset(); this.rival.moored = false; this.rival.driver = 'ai'; }
    g.bus.emit('mission', { kind: 'start', id: 'jet-ski-loops', text: 'Loop the buoys - bail to bank the pot' });
    g.hud.toast('JET-SKI OUT', `Loop ${this.spots.length} buoys - pot grows with speed, bail (F) to bank it`);
  }

  private bail() {
    if (!this.riding || !this.boat) return;
    const kept = this.pot;
    this.endRental(kept > 0 ? 'BAILED - pot banked' : 'Bailed off the ski', kept);
  }

  private endRental(why: string, pay: number) {
    if (!this.riding) return;
    const g = this.game, p = g.player, b = this.boat;
    this.riding = false;
    if ((g as any).flying === b) (g as any).flying = null;
    if ((g as any).boating === b) (g as any).boating = null;
    if (b) {
      b.driver = null;
      b.input.throttle = 0; b.input.steer = 0; b.input.brake = true; b.input.boost = false;
      b.reset();
      b.moored = true;
    }
    let spot: THREE.Vector3 | null = null;
    if (b) {
      for (const a of [Math.PI / 2, -Math.PI / 2, 0, Math.PI, 0.8, -0.8]) {
        const s = landSpot(g, b.position.x + Math.sin(a) * 6, b.position.z + Math.cos(a) * 6);
        if (s) { spot = s; break; }
      }
    }
    if (!spot) spot = new THREE.Vector3(PIER_X, waterLevelAt(PIER_X, PIER_Z + 10) + 0.9, PIER_Z + 10);
    p.body.setEnabled(true);
    p.body.setTranslation({ x: spot.x, y: spot.y + 0.9, z: spot.z }, true);
    p.velocity.set(0, 0, 0);
    p.position.copy(spot);
    p.mesh.visible = true;
    g.camDist = this.prevCamDist;
    this.stopRival();
    this.setStatus('');
    if (pay > 0) {
      g.bus.emit('cash', { amount: pay, reason: 'Jet-ski buoy pot' });
      if (pay > this.bestPot) {
        this.bestPot = pay;
        try { localStorage.setItem('havocbay-jetski-best', JSON.stringify({ best: pay })); } catch { /* private mode */ }
      }
      g.bus.emit('mission', { kind: 'pass', id: 'jet-ski-loops' });
    } else {
      g.bus.emit('mission', { kind: 'fail', id: 'jet-ski-loops' });
      if (this.pot > 0) g.hud.toast('POT LOST', `${this.pot} dollars gone - bail before you beach`);
    }
    this.pot = 0;
    g.hud.toast('JET-SKI IN', why + (pay > 0 ? ` +${pay} dollars` : ''));
  }

  private setStatus(s: string) {
    if (!this.status || this.statusText === s) return;
    this.statusText = s;
    this.status.textContent = s;
    this.status.style.display = s ? 'block' : 'none';
  }

  fixedUpdate(dt: number) {
    if (this.disposed) return;
    const b = this.boat;
    if (b) {
      if (this.riding) {
        const inp = this.game.input;
        if (this.game.dead) { b.input.throttle = 0; b.input.steer = 0; b.input.brake = true; }
        else {
          b.input.throttle = inp.axis('KeyS', 'KeyW');
          b.input.steer = inp.axis('KeyA', 'KeyD');
          b.input.brake = inp.down('Space');
          b.input.boost = inp.down('ShiftLeft');
        }
      } else { b.input.throttle = 0; b.input.steer = 0; b.input.brake = false; b.input.boost = false; }
      b.fixedUpdate(dt, this.game.time);
    }
    const r = this.rival;
    if (!r) return;
    if (!this.riding || !r.driver) { r.input.throttle = 0; r.input.steer = 0; r.fixedUpdate(dt, this.game.time); return; }
    // Rival wake-maker: loop the same buoys, offset a few places ahead.
    const s = this.spots[this.rivalNext];
    if (s) {
      let dx = s.x - r.position.x, dz = s.z - r.position.z;
      if (Math.hypot(dx, dz) < BUOY_R) {
        this.rivalNext = (this.rivalNext + 1) % this.spots.length;
        if (this.rivalNext === 0) { this.rivalLaps++; this.game.hud.toast('RIVAL LAP', `Wake-maker is on lap ${this.rivalLaps + 1} - keep looping`); }
        const ns = this.spots[this.rivalNext];
        if (ns) { dx = ns.x - r.position.x; dz = ns.z - r.position.z; }
      }
      let err = Math.atan2(dx, dz) - r.yaw;
      err = Math.atan2(Math.sin(err), Math.cos(err));
      const aheadX = r.position.x + Math.sin(r.yaw) * 45, aheadZ = r.position.z + Math.cos(r.yaw) * 45;
      if (!this.game.city.isWater(aheadX, aheadZ) || SEA_Y - terrainHeight(aheadX, aheadZ) < 1.5) { r.input.steer = 1; r.input.throttle = 0.25; }
      else { r.input.steer = Math.max(-1, Math.min(1, -err * 1.6)); r.input.throttle = Math.abs(err) > 1 ? 0.3 : 0.65; }
      r.input.brake = false; r.input.boost = false;
    }
    r.fixedUpdate(dt, this.game.time);
  }

  update(dt: number) {
    if (this.disposed) return;
    const g = this.game, p = g.player;
    if (!p) return;
    const cam = g.gfx.camera.position;
    const near = this.riding || Math.hypot(cam.x - PIER_X, cam.z - PIER_Z) < 600 || Math.hypot(p.position.x - PIER_X, p.position.z - PIER_Z) < 600;
    if (this.group.visible !== near) this.group.visible = near;
    if (!near && !this.boat) return;
    if (near && !this.boat) this.ensureBoat();
    const b = this.boat;
    if (!b) return;
    b.syncMesh(dt);
    if (this.rival) this.rival.syncMesh(dt);
    if (this.riding) {
      const s = this.spots[this.nextIdx];
      if (s) { this.blip.x = s.x; this.blip.z = s.z; this.blip.color = this.beachedWarned ? '#ff4444' : '#ffd23f'; this.game.frameBlips.push(this.blip); }
    } else if (near && g.gfx.timeOfDay >= 8 && g.gfx.timeOfDay < 19) this.game.frameBlips.push(this.blip);

    // Rental offer at the hut in the west row (only when the window is open).
    if (!this.riding && !p.vehicle && !(g as any).flying && !g.dead) {
      const hour = g.gfx.timeOfDay;
      if (hour >= 8 && hour < 19 && Math.hypot(p.position.x - HUT_X, p.position.z - HUT_Z) < 7) {
        const interact = (g as any).interact;
        if (interact && typeof interact.offer === 'function') {
          interact.offer({ id: 'jet-ski-rental', x: HUT_X, y: HUT_Y + 1.2, z: HUT_Z, r: 7, priority: 4, label: `Rent a jet-ski - ${PAY.petty} dollars (harbour slalom)`, act: () => this.rent() });
        }
      }
    }
    this.buoys.visible = this.ridge.visible = this.riding; // the slalom lies in the water during a ride only
    if (this.riding) this.updateBuoys(dt);
    if (!this.riding) return;

    // Bail banks the pot - the phone tap prompt and F both work while riding.
    const interact = (g as any).interact;
    if (interact && typeof interact.offer === 'function') {
      interact.offer({ id: 'jet-ski-bail', x: p.position.x, y: 1.2, z: p.position.z, r: 3, priority: 5, vehicleOk: true, label: `Bail & bank pot - ${this.pot} dollars`, act: () => this.bail() });
    }

    this.rentalLeft -= dt;
    this.lapLeft -= dt;
    this.jumpCd = Math.max(0, this.jumpCd - dt);
    this.wakeCd = Math.max(0, this.wakeCd - dt);
    this.wakePushCd = Math.max(0, this.wakePushCd - dt);
    if (this.rentalLeft <= 0) { this.endRental('Rental time is up - pot lost', 0); return; }
    if (this.lapLeft <= 0) { this.endRental('Lap time ran out - pot lost', 0); return; }
    if (p.vehicle || p.health <= 0 || g.dead) { this.endRental('Session over', 0); return; }
    if (g.input.pressed('KeyF')) { g.input.consume?.('KeyF'); this.bail(); return; }

    // Keep the player riding at the helm, like Boats.updateRide.
    const seat = b.local(0, this.def.seatY, -b.hl * 0.1);
    p.body.setTranslation({ x: seat.x, y: seat.y + 0.9, z: seat.z }, false);
    p.position.copy(seat);
    p.velocity.set(0, 0, 0);
    p.moveSpeed = 0;
    p.grounded = true;
    p.facing = b.yaw;
    p.mesh.visible = true;
    p.mesh.position.copy(seat);
    p.mesh.rotation.y = b.yaw;
    if (g.time - ((g as any).lastMouseLook ?? 0) > 1.5 && Math.abs(b.speed) > 3) { const d = b.yaw + Math.PI - g.camYaw; g.camYaw += Math.atan2(Math.sin(d), Math.cos(d)) * Math.min(1, 2.5 * dt); } // camera swings in behind the ski

    // Wake ridge: a fast pass throws the ski into the air once per cooldown.
    const wz = this.spots[3]?.z ?? PIER_Z + 180;
    if (this.wakeCd <= 0 && Math.abs(b.speed) > JUMP_MIN_SPEED && Math.hypot(b.position.x - PIER_X, b.position.z - wz) < 7) {
      const lv = b.body.linvel();
      b.body.setLinvel({ x: lv.x, y: Math.max(lv.y, 6), z: lv.z }, true);
      this.wakeCd = JUMP_CD;
      this.game.shake = Math.max(this.game.shake, 0.02);
    }
    // Air time bonus: hold the air for half a second at speed.
    if (b.sub < 0.5 && Math.abs(b.speed) > JUMP_MIN_SPEED) {
      this.airT += dt;
      if (this.airT >= 0.5 && this.jumpCd <= 0) {
        this.airT = 0;
        this.jumpCd = JUMP_CD;
        this.jumps++;
        g.bus.emit('cash', { amount: PAY.petty, reason: 'Jet-ski air jump' });
        g.hud.toast('AIR JUMP', `+${PAY.petty} dollars - big air off the wake`);
      }
    } else this.airT = Math.max(0, this.airT - dt * 2);

    // Beached: warn while there is still time to bail and keep the pot.
    if (b.aground && b.strandedT > 0.8 && !this.beachedWarned) {
      this.beachedWarned = true;
      g.hud.toast('BEACHING!', `Bail now - F or tap to keep ${this.pot} dollars`);
    }
    if (!b.aground) this.beachedWarned = false;
    if (b.aground && b.strandedT > 3) { this.endRental('You beached the ski - pot lost', 0); return; }

    // Rival wake: riding close behind the wake-maker gets shoved forward.
    const r = this.rival;
    if (r && r.driver === 'ai' && this.wakePushCd <= 0 && Math.hypot(b.position.x - r.position.x, b.position.z - r.position.z) < 12 && Math.abs(r.speed) > 8) {
      const lv = b.body.linvel();
      const dx = b.position.x - r.position.x, dz = b.position.z - r.position.z;
      const len = Math.hypot(dx, dz) || 1;
      b.body.setLinvel({ x: lv.x + (dx / len) * 4, y: lv.y, z: lv.z + (dz / len) * 4 }, true);
      this.wakePushCd = 3;
      g.shake = Math.max(g.shake, 0.03);
      g.hud.toast('WAKE PUSH', 'The rival shoved you - ride it out');
    }

    // Next buoy in order, looping forever. Faster = fatter, later laps fatter still.
    {
      const s = this.spots[this.nextIdx];
      if (s && Math.hypot(b.position.x - s.x, b.position.z - s.z) < BUOY_R) {
        const gain = Math.round(12 + Math.abs(b.speed) * 4 + (this.lap - 1) * 10);
        this.pot += gain;
        this.cleared++;
        this.nextIdx++;
        if (this.nextIdx >= this.spots.length) {
          this.nextIdx = 0;
          this.lap++;
          this.lapLeft = COURSE_S;
          const lapBonus = 30 + this.lap * 10;
          this.pot += lapBonus;
          g.hud.toast(`LAP ${this.lap - 1} DONE`, `Loop bonus +${lapBonus} - pot ${this.pot} dollars, bail to bank it`);
        } else {
          g.hud.toast(`BUOY ${this.nextIdx}/${this.spots.length} LAP ${this.lap}`, `+${gain} dollars - pot ${this.pot} (speed ${Math.round(Math.abs(b.speed) * 3.6)} km/h)`);
        }
      }
    }
    // Wake spray, gated to near cameras.
    if (Math.abs(b.speed) > 8 && b.position.distanceToSquared(cam) < 150 * 150) {
      const fx = (g as any).fx;
      if (fx?.emit && Math.random() < dt * 12) fx.emit('waterSplash', b.local(0, 0.2, -b.hl - 0.3), { intensity: 0.4 });
      g.shake = Math.max(g.shake, Math.min(0.01, Math.abs(b.speed) * 0.0002));
    }
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const warn = b.aground && b.strandedT > 0.8 ? 'BAIL NOW - F / tap to keep the pot!\n' : '';
      this.setStatus(`${warn}LAP ${this.lap}  ·  BUOY ${this.nextIdx + 1}/${this.spots.length}  ·  POT ${this.pot}  ·  LAP ${Math.ceil(this.lapLeft)}s  ·  RENTAL ${Math.ceil(this.rentalLeft / 60)}m  ·  AIR ${this.jumps}\nW/S throttle · A/D steer · F bail & bank pot`);
    }
    if (this.lapLeft < 0) this.setStatus('');
  }

  private updateBuoys(_dt: number) {
    if (!this.buoys) return;
    const t = this.game.time;
    for (let i = 0; i < this.spots.length; i++) {
      const s = this.spots[i];
      this.dummy.position.set(s.x, waterLevelAt(s.x, s.z) + 0.1 + Math.sin(t * 1.6 + i * 1.3) * 0.08, s.z);
      this.dummy.rotation.set(Math.sin(t * 1.1 + i) * 0.08, 0, Math.cos(t * 0.9 + i * 2.1) * 0.08);
      this.dummy.scale.setScalar(i === this.nextIdx && this.riding ? 1.25 : 1);
      this.dummy.updateMatrix();
      this.buoys.setMatrixAt(i, this.dummy.matrix);
      this.buoys.setColorAt(i, this.riding && i < this.nextIdx ? new THREE.Color(0x3fe07a) : i === this.nextIdx ? new THREE.Color(0xffd23a) : new THREE.Color(0x8899aa));
    }
    this.buoys.instanceMatrix.needsUpdate = true;
    if (this.buoys.instanceColor) this.buoys.instanceColor.needsUpdate = true;
  }
}
