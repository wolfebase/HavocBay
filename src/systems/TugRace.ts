/**
 * S668 - Tug Race: rent the Bulldog tug at the kiosk in the west row of the
 * carnival deck (234, 633), y 2, for PAY.petty; the tug starts in the water
 * at x 244:
 * tow the barge through 3 channel gates in 180 s. Each gate pays PAY.job,
 * finishing pays PAY.gig. No land 'tug' kind exists in VEHICLE_SPECS, so the
 * rental is the real 'tug-a' Boat (src/entities/Boat.ts, driven like
 * JetSkiRental); if that spawn fails the race falls back to the player's
 * current boat via game.boats?.active. Barge is one merged mesh, gates are
 * SharedInst hoops, one frame blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { Boat, BOAT_DEFS, SEA_Y, waterLevelAt } from '../entities/Boat';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { terrainHeight } from '../world/Layout';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { landSpot } from './Boats';

const DOCK_X = 262, DOCK_Z = 620;
const KIOSK_X = 234, KIOSK_Z = 633, KIOSK_Y = 2;
const RACE_S = 180, TOW_GAP = 12, GATE_R = 10, BREAK_DIST = 26, MAX_TOW_SPEED = 6;

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class TugRace implements System {
  static anchor = { x: KIOSK_X, z: KIOSK_Z, r: 60 };
  private group = new THREE.Group();
  private def: (typeof BOAT_DEFS)[number];
  private tug: Boat | null = null;
  private tugHome = new THREE.Vector3(DOCK_X, SEA_Y, DOCK_Z + 30);
  private gates: { x: number; z: number }[] = [];
  private gateHandles: InstHandle[] = [];
  private gateRings: InstHandle[] = [];
  private barge: THREE.Mesh | null = null;
  private bx = 0; private bz = 0; private byaw = 0;
  private racing = false;
  private ownTug = false; // false = riding the player's own boat (fallback)
  private gate = 0;
  private left = 0;
  private breakT = 0;
  private prevCamDist = 6.5;
  private blip: Blip = { x: KIOSK_X, z: KIOSK_Z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  constructor(private game: Game) {
    (game as any).tugRace = this;
    this.def = BOAT_DEFS.find((d) => d.id === 'tug-a') ?? BOAT_DEFS[0];
    this.group.name = 'tug-race';
    this.group.visible = false;
    this.buildGates();
    this.buildKiosk();
    this.buildBarge();
    game.gfx.scene.add(this.group);
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.racing) this.endRace('Session over', 0); });
  }

  busy() { return this.racing; }

  debug() {
    return { active: this.racing, visible: this.group.visible, gate: this.gate, timeLeft: Math.max(0, Math.ceil(this.left)), ownTug: this.ownTug, gates: this.gates.length };
  }

  private waterSpot(x: number, z0: number): THREE.Vector3 {
    const c = this.game.city;
    for (let z = z0; z < z0 + 400; z += 3)
      if (c.isWater(x, z) && SEA_Y - terrainHeight(x, z) >= 1.8) return new THREE.Vector3(x, SEA_Y, z);
    return new THREE.Vector3(x, SEA_Y, z0 + 30);
  }

  private buildGates() {
    const c = this.game.city;
    let z = DOCK_Z + 60;
    for (let i = 0; i < 3; i++) {
      let x = i % 2 === 0 ? DOCK_X - 30 : DOCK_X + 30;
      while (Math.abs(x - DOCK_X) > 2 && (!c.isWater(x, z) || SEA_Y - terrainHeight(x, z) < 1.5)) x += Math.sign(DOCK_X - x) * 8;
      this.gates.push({ x, z });
      z += 55;
    }
  }

  private buildKiosk() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number) => { geo.translate(x, y, z); parts.push(geo); };
    // kiosk in the west row, facing the walkway (east); sign on its east face
    add(coloured(new THREE.BoxGeometry(3.4, 2.2, 3.0), 0xc8372b), KIOSK_X, KIOSK_Y + 1.1, KIOSK_Z);
    add(coloured(new THREE.BoxGeometry(3.8, 0.25, 3.4), 0x24405a), KIOSK_X, KIOSK_Y + 2.35, KIOSK_Z);
    add(coloured(new THREE.BoxGeometry(0.12, 1.0, 1.6), 0xffd23a), KIOSK_X + 1.78, KIOSK_Y + 1.6, KIOSK_Z);
    add(coloured(new THREE.CylinderGeometry(0.09, 0.09, 4.2, 6), 0x39434e), KIOSK_X + 2.6, KIOSK_Y + 2.1, KIOSK_Z);
    add(coloured(new THREE.BoxGeometry(0.12, 0.5, 1.8), 0x59d8ff), KIOSK_X + 2.6, KIOSK_Y + 4.3, KIOSK_Z);
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.2 }));
    mesh.name = 'tug-race-kiosk';
    mesh.castShadow = false;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildBarge() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number) => { geo.translate(x, y, z); parts.push(geo); };
    add(coloured(new THREE.BoxGeometry(7, 1.4, 12), 0x4a5058), 0, 0.2, 0);
    add(coloured(new THREE.BoxGeometry(6.2, 0.5, 10.6), 0x9aa2ad), 0, 1.15, 0);
    add(coloured(new THREE.BoxGeometry(5.6, 1.6, 6), 0xd84a3a), 0, 2.1, -1);
    add(coloured(new THREE.BoxGeometry(5.6, 1.1, 3), 0x3a7ad8), 0, 1.85, 4.2);
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    if (!merged) return;
    this.barge = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.25 }));
    this.barge.name = 'tug-race-barge';
    this.barge.castShadow = false;
    this.barge.visible = false;
    this.group.add(this.barge);
    this.gates.forEach((g) => {
      const h = inst.add('hoop', { x: g.x, y: SEA_Y + 2, z: g.z, scale: 9, color: 0x8899aa, owner: this.group });
      const r = inst.add('ring', { x: g.x, y: SEA_Y + 0.2, z: g.z, scale: 9, color: 0x8899aa, owner: this.group });
      this.gateHandles.push(h); this.gateRings.push(r);
      h.setVisible(false); r.setVisible(false); // gates stand in the bay only during a race
    });
  }

  private ensureTug(): Boat | null {
    if (this.tug) return this.tug;
    void VEHICLE_SPECS; // verified: no land 'tug' kind, so the rental is the real 'tug-a' Boat below
    try {
      this.tugHome = this.waterSpot(DOCK_X - 18, DOCK_Z + 8);
      this.tug = new Boat(this.game, this.def, this.tugHome, 0);
      this.tug.moored = true;
    } catch (e) { console.warn('tug-race tug spawn failed', e); this.tug = null; }
    return this.tug;
  }

  private vessel(): Boat | null {
    if (this.ownTug) return this.tug;
    return (this.game as any).boats?.active as Boat | null;
  }

  private rent() {
    const g = this.game, p = g.player;
    if (this.racing || p.vehicle || (g as any).flying || g.dead) return;
    if (p.cash < PAY.petty) { g.hud.toast('TUG RENTAL', `${PAY.petty} dollars needed`); return; }
    const fallback = (g as any).boats?.active as Boat | null;
    const tug = this.ensureTug();
    if (!tug && !fallback) { g.hud.toast('TUG RENTAL', 'No tug available right now'); return; }
    g.bus.emit('cash', { amount: -PAY.petty, reason: 'Tug rental' });
    this.ownTug = !!tug;
    this.racing = true;
    this.gate = 0;
    this.left = RACE_S;
    this.breakT = 0;
    const v = tug ?? fallback!;
    if (tug) v.reset();
    v.driver = 'player';
    v.moored = false;
    v.input.throttle = 0; v.input.steer = 0; v.input.brake = true; v.input.boost = false;
    if (this.ownTug) {
      p.body.setEnabled(false);
      this.prevCamDist = g.camDist;
      g.camDist = 5.5;
    }
    this.bx = v.position.x - Math.sin(v.yaw) * (v.hl + TOW_GAP);
    this.bz = v.position.z - Math.cos(v.yaw) * (v.hl + TOW_GAP);
    this.byaw = v.yaw;
    if (this.barge) this.barge.visible = true;
    g.bus.emit('mission', { kind: 'start', id: 'tug-race', text: 'Tow the barge through 3 gates' });
    g.hud.toast('TUG OUT', `Tow the barge through 3 gates in ${RACE_S} s - keep the tow under ${MAX_TOW_SPEED} m/s`);
    this.setHud('');
  }

  private endRace(why: string, pay: number) {
    if (!this.racing) return;
    const g = this.game, p = g.player;
    this.racing = false;
    for (const h of this.gateHandles) h.setVisible(false);
    for (const r of this.gateRings) r.setVisible(false);
    if (this.barge) this.barge.visible = false;
    if (this.ownTug && this.tug) {
      const t = this.tug;
      t.driver = null;
      t.input.throttle = 0; t.input.steer = 0; t.input.brake = true; t.input.boost = false;
      t.reset();
      t.moored = true;
      let spot = landSpot(g, t.position.x + 6, t.position.z);
      if (!spot) spot = new THREE.Vector3(DOCK_X, waterLevelAt(DOCK_X, DOCK_Z) + 0.9, DOCK_Z);
      p.body.setEnabled(true);
      p.body.setTranslation({ x: spot.x, y: spot.y + 0.9, z: spot.z }, true);
      p.velocity.set(0, 0, 0);
      p.position.copy(spot);
      p.mesh.visible = true;
      g.camDist = this.prevCamDist;
    }
    this.setHud('');
    if (pay > 0) g.bus.emit('cash', { amount: pay, reason: 'Tug race' });
    g.bus.emit('mission', { kind: pay > 0 ? 'pass' : 'fail', id: 'tug-race' });
    g.hud.toast(pay > 0 ? 'TUG RACE DONE' : 'TUG RACE OVER', why + (pay > 0 ? ` +${pay} dollars` : ''), 4);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  fixedUpdate(dt: number) {
    if (!this.racing || !this.ownTug || !this.tug || this.game.dead) return;
    const inp = this.game.input;
    this.tug.input.throttle = inp.axis('KeyS', 'KeyW');
    this.tug.input.steer = inp.axis('KeyA', 'KeyD');
    this.tug.input.brake = inp.down('Space');
    this.tug.input.boost = inp.down('ShiftLeft');
    this.tug.fixedUpdate(dt, this.game.time);
  }

  update(dt: number) {
    const g = this.game, p = g.player;
    const cam = g.gfx.camera.position;
    const near = this.racing || Math.hypot(cam.x - DOCK_X, cam.z - DOCK_Z) < 350 || Math.hypot(p.position.x - DOCK_X, p.position.z - DOCK_Z) < 350;
    if (this.group.visible !== near) this.group.visible = near;
    if (!near) return;
    if (!this.racing && !p.vehicle && !(g as any).flying && !g.dead && Math.hypot(p.position.x - KIOSK_X, p.position.z - KIOSK_Z) < 7) {
      (g as any).interact?.offer({
        id: 'tug-race-rent', x: KIOSK_X, y: KIOSK_Y + 1.2, z: KIOSK_Z, r: 7, priority: 4,
        label: `Rent a tug - ${PAY.petty} dollars (3 gates, ${RACE_S} s)`,
        act: () => this.rent(),
      });
    }
    if (!this.racing) return;
    const v = this.vessel();
    if (!v) { this.endRace('Tug lost', 0); return; }
    if (!this.ownTug && v !== (g as any).boats?.active) { this.endRace('Left your boat', 0); return; }
    if (this.ownTug) v.syncMesh(dt);
    this.left -= dt;
    if (this.left <= 0) { this.endRace('Time ran out', 0); return; }
    if (g.input.pressed('KeyF') && this.ownTug) { this.endRace('You got off', 0); return; }
    if (this.ownTug) {
      const seat = v.local(0, v.def.seatY, -v.hl * 0.1);
      p.body.setTranslation({ x: seat.x, y: seat.y + 0.9, z: seat.z }, false);
      p.position.copy(seat);
      p.velocity.set(0, 0, 0);
      p.moveSpeed = 0;
      p.grounded = true;
      p.facing = v.yaw;
      p.mesh.visible = true;
      p.mesh.position.copy(seat);
      p.mesh.rotation.y = v.yaw;
    }
    // tow: barge trails the stern, sluggish when rushed
    const tx = v.position.x - Math.sin(v.yaw) * (v.hl + TOW_GAP);
    const tz = v.position.z - Math.cos(v.yaw) * (v.hl + TOW_GAP);
    const sep = Math.hypot(tx - this.bx, tz - this.bz);
    const rate = Math.abs(v.speed) > MAX_TOW_SPEED ? 0.3 : 0.85;
    this.bx += (tx - this.bx) * Math.min(1, rate * dt);
    this.bz += (tz - this.bz) * Math.min(1, rate * dt);
    let dy = v.yaw - this.byaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.byaw += dy * Math.min(1, dt * 0.8);
    if (this.barge) {
      this.barge.position.set(this.bx, SEA_Y + Math.sin(g.time * 1.1) * 0.1, this.bz);
      this.barge.rotation.y = this.byaw;
    }
    if (sep > BREAK_DIST) this.breakT += dt; else this.breakT = Math.max(0, this.breakT - dt * 2);
    if (this.breakT > 3) { this.endRace('Tow broke free - go slower', 0); return; }
    // gates
    const gate = this.gates[this.gate];
    if (gate && Math.hypot(gate.x - this.bx, gate.z - this.bz) < GATE_R) {
      this.gate++;
      if (this.gate >= this.gates.length) {
        const pay = PAY.gig;
        this.endRace(`All 3 gates with ${Math.ceil(this.left)} s to spare`, pay);
        return;
      }
      g.bus.emit('cash', { amount: PAY.job, reason: 'Tug race gate' });
      g.hud.toast(`GATE ${this.gate}/3`, `+${PAY.job} dollars - next gate is gold`);
    }
    // blip + gate colours
    if (this.gate < this.gates.length) {
      this.blip.x = this.gates[this.gate].x; this.blip.z = this.gates[this.gate].z;
      this.blip.color = '#ffd23f';
      g.frameBlips.push(this.blip);
      this.gateHandles.forEach((h, i) => {
        h.setVisible(true); this.gateRings[i]?.setVisible(true);
        h.setColor(i < this.gate ? 0x3cdc5a : i === this.gate ? 0xffd23a : 0x8899aa);
        this.gateRings[i]?.setColor(i < this.gate ? 0x3cdc5a : i === this.gate ? 0xffd23a : 0x8899aa);
      });
      const h = this.gateHandles[this.gate];
      if (h) h.set(this.gates[this.gate].x, SEA_Y + 2, this.gates[this.gate].z, 9 * (1 + Math.sin(g.time * 4) * 0.05));
    }
    this.setHud(`TUG RACE  GATE ${Math.min(this.gate + 1, 3)}/3  ·  ${Math.ceil(this.left)} s LEFT  ·  TOW ${Math.abs(v.speed).toFixed(1)} m/s${Math.abs(v.speed) > MAX_TOW_SPEED ? ' - SLOW DOWN' : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.racing = false;
    if (this.tug) { try { this.tug.dispose(); } catch { /* already gone */ } this.tug = null; }
    for (const h of this.gateHandles) h.remove();
    for (const h of this.gateRings) h.remove();
    this.gateHandles.length = 0; this.gateRings.length = 0;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).tugRace;
  }
}
