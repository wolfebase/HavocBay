/**
 * S816 - Hovercraft Patrol Shift: skimming, not sailing.
 * At the dock hut (-192, 316) on the pavement of street z=328 (hours
 * 07:00-17:00) an interact.offer
 * starts a 4-minute patrol in a fast skim craft: 5 blipped checkpoint buoys
 * in order, hold 1 s at each, each pays PAY.petty, finishing pays PAY.job.
 * A chop (35% per buoy, guaranteed on buoy 2) throws the craft: hold 1 s to
 * settle or lose that buoy. A skim pass (fast, or 20% roll) pays double.
 * Hovercraft (verified) is an AI tour fleet with no player-drive API - only
 * debug() - so the patrol craft is the real 'speed-h' Boat from
 * src/entities/Boat.ts (top 36 m/s, skims), falling back to the player's
 * current boat via game.boats?.active. No land 'boat' kind exists in
 * VEHICLE_SPECS (verified), so no vehicle is spawned. One craft, one blip,
 * idle outside hours or when no patrol is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { Boat, BOAT_DEFS, SEA_Y, waterLevelAt } from '../entities/Boat';
import { terrainHeight } from '../world/Layout';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

const DOCK_X = -192, DOCK_Z = 316;
const OPEN_H = 7, CLOSE_H = 17;
const PATROL_S = 240, BUOYS = 5, PASS_R = 8, SETTLE_S = 12, HOLD_S = 1;
const NEAR = 340;
const SKIM_SPEED = 15;

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class HovercraftPatrolShift implements System {
  static anchor = { x: DOCK_X, z: DOCK_Z, r: 70 };
  private group = new THREE.Group();
  private def: (typeof BOAT_DEFS)[number];
  private boat: Boat | null = null;
  private ownBoat = false;
  private active = false;
  private buoyIdx = 0;
  private left = 0;
  private passed = 0;
  private thrown = false;
  private thrownLeft = 0;
  private patrols = 0;
  private pts: { x: number; z: number }[] = [];
  private ring!: InstHandle;
  private buoys: ReturnType<typeof inst.batch> | null = null;
  private buoyCols = [new THREE.Color(0x3cdc5a), new THREE.Color(0xffd23f), new THREE.Color(0xff5a3a)];
  private blip: Blip = { x: DOCK_X, z: DOCK_Z, color: '#2fb8e6', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private prevCamDist = 6.5;

  constructor(private game: Game) {
    (game as any).hovercraftPatrolShift = this;
    this.def = BOAT_DEFS.find((d) => d.id === 'speed-h') ?? BOAT_DEFS[0];
    this.group.name = 'hovercraft-patrol-shift';
    this.group.visible = false;
    this.buildDock();
    this.findBuoys();
    game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: DOCK_X, y: 0.06, z: DOCK_Z, scale: 2.6, color: 0x2fb8e6, owner: this.group, visible: false });
    this.buoys = inst.batch('cone', BUOYS, { owner: this.group, base: new THREE.Matrix4().makeScale(1.6, 3.2, 1.6) });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef0ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endPatrol('You went down on patrol', 0); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'hovercraft-patrol', name: 'PATROL SHIFT', glyph: 'H', bg: '#1d5f7a',
        rows: () => [
          { t: 'Hovercraft Patrol', s: this.active ? `Buoy ${this.buoyIdx + 1}/${BUOYS} - ${Math.ceil(this.left)}s left` : `Dock ${DOCK_X}, ${DOCK_Z} - 07:00-17:00, finish pays ${PAY.job} dollars`, c: '#aef0ff' },
          { t: 'Start patrol', s: this.active ? 'Patrol live' : `${BUOYS} buoys, ${PAY.petty} dollars each`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, buoy: this.buoyIdx, passed: this.passed, thrown: this.thrown, timeLeft: Math.max(0, Math.ceil(this.left)), patrols: this.patrols, x: DOCK_X, z: DOCK_Z };
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private waterSpot(x: number, z0: number): THREE.Vector3 {
    const c = this.game.city;
    for (let z = z0; z < z0 + 600; z += 3)
      if (c.isWater(x, z) && SEA_Y - terrainHeight(x, z) >= 1.8) return new THREE.Vector3(x, SEA_Y, z);
    return new THREE.Vector3(x, SEA_Y, z0 + 41);
  }

  private findBuoys() {
    const base = this.waterSpot(DOCK_X, DOCK_Z);
    this.pts = [];
    const want: [number, number][] = [[-40, 30], [55, -18], [-70, 46], [20, 70], [-35, 104]];
    for (const [dx, dz] of want) {
      let x = base.x + dx, z = base.z + dz, ok = false;
      try {
        ok = this.game.city.isWater(x, z) && SEA_Y - terrainHeight(x, z) >= 1.5;
      } catch { ok = false; }
      if (!ok) { x = base.x + dx * 0.4; z = base.z + 24 + this.pts.length * 26; }
      this.pts.push({ x, z });
    }
  }

  private buildDock() {
    // Hut and signs are PropKit props (R23); only the north-side dock plank
    // stays merged geometry. Everything stays north of z=318, out of the
    // z=328 lanes, and east of x=-201, out of the x=-205 lanes.
    props.add(this.group, 'stall', { x: DOCK_X + 3, z: DOCK_Z, text: 'PATROL', color: 0x2fb8e6 });
    props.add(this.group, 'sign', { x: DOCK_X + 3, z: DOCK_Z + 2.2, text: 'SKIM\nPATROL', color: 0x2fb8e6 });
    props.add(this.group, 'neon', { x: DOCK_X + 3, y: 4.2, z: DOCK_Z + 1.8, text: 'PATROL', color: 0x2fb8e6 });
    props.add(this.group, 'lamp', { x: DOCK_X - 2, z: DOCK_Z - 3, color: 0x2fb8e6 });
    props.add(this.group, 'crates', { x: DOCK_X + 6, z: DOCK_Z - 3, rotY: 0.3 });
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number) => { geo.translate(x, y, z); parts.push(geo); };
    add(coloured(new THREE.BoxGeometry(6, 0.16, 1.2), 0x9a6d3f), DOCK_X, 0.08, DOCK_Z - 4);
    for (const dx of [-2.6, 2.6]) add(coloured(new THREE.CylinderGeometry(0.07, 0.07, 1.2, 6), 0x4a3a26), DOCK_X + dx, 0.6, DOCK_Z - 4.5);
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.75 }));
    mesh.name = 'patrol-dock'; mesh.castShadow = false;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private vessel(): Boat | null {
    return this.ownBoat ? this.boat : ((this.game as any).boats?.active as Boat | null);
  }

  private start() {
    const g = this.game, p = g.player;
    if (this.active || this.disposed || g.dead || p.vehicle || (g as any).flying) return;
    if (Math.hypot(p.position.x - DOCK_X, p.position.z - DOCK_Z) > 8) { g.hud.toast('PATROL DOCK', 'Go to the dock hut first'); return; }
    if (!this.open()) { g.hud.toast('PATROL DOCK', `Patrols run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const fallback = (g as any).boats?.active as Boat | null;
    if (!this.boat) {
      try { this.boat = new Boat(g, this.def, this.waterSpot(DOCK_X, DOCK_Z), 0); this.boat.moored = true; }
      catch (e) { console.warn('patrol craft spawn failed', e); this.boat = null; }
    }
    if (!this.boat && !fallback) { g.hud.toast('PATROL DOCK', 'No patrol craft available right now'); return; }
    // Hovercraft fleet has no player-drive API (debug() only) - skim craft above is the patrol vehicle.
    try { const hc = g.feature<{ debug?: () => unknown }>('Hovercraft'); if (hc?.debug) hc.debug(); } catch { /* optional */ }
    this.ownBoat = !!this.boat;
    this.active = true; this.buoyIdx = 0; this.passed = 0; this.thrown = false; this.thrownLeft = 0; this.left = PATROL_S;
    const v = this.boat ?? fallback!;
    if (this.ownBoat) v.reset();
    v.driver = 'player'; v.moored = false;
    v.input.throttle = 0; v.input.steer = 0; v.input.brake = true; v.input.boost = false;
    if (this.ownBoat) { p.body.setEnabled(false); this.prevCamDist = g.camDist; g.camDist = 5.5; }
    this.setHud('');
    g.bus.emit('mission', { kind: 'start', id: 'hovercraft-patrol-shift', text: `Patrol 5 buoys in ${PATROL_S / 60} minutes` });
    g.hud.toast('PATROL SHIFT!', `5 buoys, ${PAY.petty} dollars each, finish pays ${PAY.job} dollars. Skim fast for double.`);
    try { (g as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private passBuoy() {
    if (!this.active || this.thrown) return;
    const v = this.vessel(); if (!v) return;
    const speed = Math.abs(v.speed);
    const skim = speed >= SKIM_SPEED || Math.random() < 0.2;
    const pay = skim ? PAY.petty * 2 : PAY.petty;
    if (this.buoyIdx === 1 || Math.random() < 0.35) {
      this.thrown = true; this.thrownLeft = SETTLE_S;
      if (v) { v.input.throttle = 0; v.input.steer = 0; v.input.brake = true; v.input.boost = false; }
      this.game.shake = Math.max(this.game.shake, 0.06);
      this.game.hud.toast('CHOP HIT!', `Craft thrown - hold to settle in ${SETTLE_S}s or lose buoy ${this.buoyIdx + 1}`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
      return;
    }
    this.bankBuoy(pay, skim);
  }

  private settle() {
    if (!this.active || !this.thrown) return;
    const v = this.vessel(); const speed = v ? Math.abs(v.speed) : 0;
    const skim = speed >= SKIM_SPEED || Math.random() < 0.2;
    this.game.hud.toast('SETTLED!', `Chop ridden out - buoy ${this.buoyIdx + 1} banked`);
    this.bankBuoy(skim ? PAY.petty * 2 : PAY.petty, skim);
  }

  private bankBuoy(pay: number, skim: boolean) {
    this.thrown = false;
    this.passed++;
    this.game.bus.emit('cash', { amount: pay, reason: 'hovercraft patrol buoy' });
    this.game.hud.toast(skim ? `SKIM PASS ${this.passed}/${BUOYS}!` : `BUOY ${this.passed}/${BUOYS}`, `+${pay} dollars${skim ? ' - double for the skim' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.buoyIdx++;
    if (this.buoyIdx >= BUOYS) this.endPatrol(`All ${BUOYS} buoys banked`, PAY.job);
  }

  private endPatrol(why: string, pay: number) {
    if (!this.active) return;
    this.active = false; this.thrown = false;
    const g = this.game, p = g.player;
    if (this.ownBoat && this.boat) {
      const b = this.boat;
      b.driver = null; b.input.throttle = 0; b.input.steer = 0; b.input.brake = true; b.input.boost = false;
      try { b.reset(); b.moored = true; } catch { /* boat gone */ }
      p.body.setEnabled(true);
      try { p.body.setTranslation({ x: DOCK_X, y: Math.max(1.2, this.game.city.heightAt(DOCK_X, DOCK_Z) + 0.9), z: DOCK_Z }, true); }
      catch { p.position.set(DOCK_X, 1.2, DOCK_Z); }
      p.velocity.set(0, 0, 0); p.position.set(DOCK_X, 1.2, DOCK_Z); p.mesh.visible = true;
      g.camDist = this.prevCamDist;
    }
    if (pay > 0) { this.patrols++; g.bus.emit('cash', { amount: pay, reason: 'hovercraft patrol complete' }); }
    g.bus.emit('mission', { kind: pay > 0 ? 'pass' : 'fail', id: 'hovercraft-patrol-shift', text: `${why} - ${this.passed} buoys` });
    g.hud.toast(pay > 0 ? 'PATROL BANKED!' : 'PATROL OVER', why + (pay > 0 ? ` +${pay} dollars` : ''));
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  fixedUpdate(dt: number) {
    if (!this.active || !this.ownBoat || !this.boat || this.game.dead) return;
    if (this.thrown) { this.boat.input.throttle = 0; this.boat.input.steer = 0; this.boat.input.brake = true; this.boat.input.boost = false; }
    else {
      const inp = this.game.input;
      this.boat.input.throttle = inp.axis('KeyS', 'KeyW');
      this.boat.input.steer = inp.axis('KeyA', 'KeyD');
      this.boat.input.brake = inp.down('Space');
      this.boat.input.boost = inp.down('ShiftLeft');
    }
    this.boat.fixedUpdate(dt, this.game.time);
  }

  update(dt: number) {
    if (this.disposed) return;
    const g = this.game, p = g.player, cam = g.gfx.camera.position;
    const camNear = Math.hypot(cam.x - DOCK_X, cam.z - DOCK_Z) < NEAR;
    this.group.visible = camNear || this.active;
    if (!this.active) {
      if (this.buoys) this.buoys.visible = false;
      this.ring.setVisible(camNear);
      if (camNear) {
        this.ring.set(DOCK_X, 0.06, DOCK_Z, 2.6 + Math.sin(g.time * 3) * 0.3);
        this.blip.x = DOCK_X; this.blip.z = DOCK_Z; this.blip.color = '#2fb8e6'; this.blip.size = 8; g.frameBlips.push(this.blip);
      }
      if (camNear && !g.dead && !p.vehicle && !(g as any).flying && Math.hypot(p.position.x - DOCK_X, p.position.z - DOCK_Z) < 7) {
        (g as any).interact?.offer({
          id: 'hovercraft-patrol-start', x: DOCK_X, y: 1.2, z: DOCK_Z, r: 7, priority: 4,
          label: this.open() ? `Start patrol shift - ${BUOYS} buoys, ${PAY.petty} dollars each, finish ${PAY.job} dollars` : `Patrol shift - runs ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => this.start(),
        });
      }
      this.setHud(camNear ? (this.open() ? `PATROL SHIFT - ${BUOYS} buoys, ${PAY.petty} dollars each, finish ${PAY.job} dollars - skim fast for double` : `PATROL SHIFT - closed, runs ${OPEN_H}:00-${CLOSE_H}:00`) : '');
      return;
    }
    this.left -= dt;
    if (this.left <= 0) { this.endPatrol(`Out of time on buoy ${this.buoyIdx + 1} of ${BUOYS}`, 0); return; }
    if (g.input.pressed('KeyF') && this.ownBoat) { this.endPatrol('You got off the patrol craft', 0); return; }
    const v = this.vessel();
    if (!v) { this.endPatrol('Patrol craft lost', 0); return; }
    if (!this.ownBoat && v !== (g as any).boats?.active) { this.endPatrol('Left your boat', 0); return; }
    if (this.ownBoat) {
      v.syncMesh(dt);
      const seat = v.local(0, v.def.seatY, -v.hl * 0.1);
      p.body.setTranslation({ x: seat.x, y: seat.y + 0.9, z: seat.z }, false);
      p.position.copy(seat); p.velocity.set(0, 0, 0); p.moveSpeed = 0; p.grounded = true;
      p.facing = v.yaw; p.mesh.visible = true; p.mesh.position.copy(seat); p.mesh.rotation.y = v.yaw;
    }
    if (this.thrown) {
      this.thrownLeft -= dt;
      if (this.thrownLeft <= 0) {
        this.thrown = false;
        this.game.hud.toast('BUOY LOST', `The chop took buoy ${this.buoyIdx + 1} - next buoy`);
        this.buoyIdx++;
        if (this.buoyIdx >= BUOYS) { this.endPatrol(`Chop took the last buoy - ${this.passed} banked`, 0); return; }
      }
    }
    const s = this.pts[this.buoyIdx];
    if (!s) { this.endPatrol('No buoys left', PAY.job); return; }
    this.blip.x = s.x; this.blip.z = s.z; this.blip.color = this.thrown ? '#ff5a3a' : '#2fb8e6'; this.blip.size = 9;
    g.frameBlips.push(this.blip);
    const wy = waterLevelAt(s.x, s.z);
    this.ring.set(s.x, wy + 0.15, s.z, 3.2 + Math.sin(g.time * 4) * 0.4);
    this.ring.setVisible(true);
    if (this.buoys) {
      const m = new THREE.Matrix4();
      for (let i = 0; i < BUOYS; i++) {
        const q = this.pts[i]; if (!q) continue;
        const done = i < this.buoyIdx;
        m.makeTranslation(q.x, waterLevelAt(q.x, q.z) + 1.6, q.z);
        this.buoys.setMatrixAt(i, m);
        this.buoys.setColorAt(i, done ? this.buoyCols[0] : i === this.buoyIdx ? this.buoyCols[1] : this.buoyCols[2]);
      }
      this.buoys.visible = true;
    }
    const near = Math.hypot(v.position.x - s.x, v.position.z - s.z) < PASS_R;
    if (near && this.thrown) {
      (g as any).interact?.offer({
        id: 'hovercraft-patrol-settle', x: s.x, y: wy + 1, z: s.z, r: PASS_R + 2, priority: 6, hold: HOLD_S, vehicleOk: true,
        label: `Settle the craft - hold to work - ${Math.ceil(this.thrownLeft)}s left`,
        act: () => this.settle(),
      });
    } else if (near) {
      (g as any).interact?.offer({
        id: 'hovercraft-patrol-buoy', x: s.x, y: wy + 1, z: s.z, r: PASS_R, priority: 6, hold: HOLD_S, vehicleOk: true,
        label: `Pass buoy ${this.buoyIdx + 1}/${BUOYS} - hold to work - +${PAY.petty} dollars, skim for double`,
        act: () => this.passBuoy(),
      });
    }
    const dist = Math.round(Math.hypot(v.position.x - s.x, v.position.z - s.z));
    this.setHud(this.thrown
      ? `CHOP! SETTLE THE CRAFT - ${Math.ceil(this.thrownLeft)}s left - buoy ${this.buoyIdx + 1}/${BUOYS}`
      : `BUOY ${this.buoyIdx + 1}/${BUOYS} - ${Math.ceil(this.left)}s - ${dist}m - speed ${Math.round(Math.abs(v.speed))} m/s${Math.abs(v.speed) >= SKIM_SPEED ? ' - SKIM!' : ''} - banked ${this.passed}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.boat) { try { this.boat.dispose(); } catch { /* already gone */ } this.boat = null; }
    try { this.ring.remove(); } catch { /* already gone */ }
    try { this.buoys?.dispose(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    // Only the merged dock plank is ours; PropKit props share cached geometry.
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.name === 'patrol-dock') m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).hovercraftPatrolShift;
  }
}
