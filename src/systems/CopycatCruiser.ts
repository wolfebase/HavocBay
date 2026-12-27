/**
 * S1709 - Copycat Cruiser: it copies your last three moves.
 * Evenings (16:00-20:00) at (590, 315). The fun is a rival that mirrors you: it
 * replays your steering and braking from 1.2 s ago, so you feint - swerve, then
 * straighten - and the copycat, still turning, runs into the tyre walls.
 * One offer starts a 4-minute chase over a 100 m lane dressed with cones,
 * tyres and a COPYCAT neon. A feint pays PAY.job; three feints pay PAY.gig.
 * Crashing yourself costs 10 s and adds 10 heat. Two cars, one tyre batch,
 * one blip, input ring buffer only, camera > 300 m returns early.
 * Show spot: 590,2,326,17,590,2,315.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import RAPIER from '@dimforge/rapier3d-compat';

const CX = 590, START_Z = 315, END_Z = 215; // 100 m lane, north (-z)
const NEAR = 300, OPEN_H = 16, CLOSE_H = 20, DURATION = 240;
const DELAY = 1.2, WALL_HALF = 8, FEINT_NEED = 3, RING_N = 180;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Sample { t: number; steer: number; throttle: number; hb: boolean }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class CopycatCruiser implements System {
  static anchor = { x: CX, z: START_Z, r: 140 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private tyres!: InstBatch;
  private cones!: InstBatch;
  private blip: Blip = { x: CX, z: START_Z, color: '#ff2fd6', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private feints = 0;
  private runs = 0;
  private cooldown = 0;
  private feintCd = 0;
  private crashCd = 0;
  private rival: Vehicle | null = null;
  private fb: THREE.Mesh | null = null;
  private fbGeo: THREE.BufferGeometry | null = null;
  private fbX = CX; private fbZ = START_Z + 6; private fbYaw = Math.PI; private fbSpeed = 0;
  private cols: RAPIER.Collider[] = [];
  private ring: Sample[] = [];
  private ringHead = 0;

  constructor(private game: Game) {
    (game as any).copycatCruiser = this;
    this.group.name = 'copycat-cruiser';
    this.build();
    this.game.gfx.scene.add(this.group);
    this.rings = inst.batch('ring', 2, { owner: this.group, base: new THREE.Matrix4().makeScale(3, 3, 3) });
    _m.makeTranslation(CX, 0.07, START_Z); this.rings.setMatrixAt(0, _m); this.rings.setColorAt(0, _c.set(0xff2fd6));
    _m.makeTranslation(CX, 0.07, END_Z); this.rings.setMatrixAt(1, _m); this.rings.setColorAt(1, _c.set(0x3cdc5a));
    // Tyre walls: one batch, two rows 16 m apart, every 4 m down the lane.
    this.tyres = inst.batch('box', 48, { owner: this.group, base: new THREE.Matrix4().makeScale(1.3, 0.6, 1.3) });
    let ti = 0;
    for (let k = 0; k < 24; k++) {
      _m.makeTranslation(CX - WALL_HALF, 0.3, START_Z - 4 - k * 4); this.tyres.setMatrixAt(ti, _m); this.tyres.setColorAt(ti, _c.set(k % 2 ? 0xd8322a : 0x22262e)); ti++;
      _m.makeTranslation(CX + WALL_HALF, 0.3, START_Z - 4 - k * 4); this.tyres.setMatrixAt(ti, _m); this.tyres.setColorAt(ti, _c.set(k % 2 ? 0x22262e : 0xd8322a)); ti++;
    }
    // Cone slalom inside the walls.
    this.cones = inst.batch(prop('coneUnit'), 14, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35) });
    for (let k = 0; k < 14; k++) {
      _m.makeTranslation(CX + (k % 2 === 0 ? -5.5 : 5.5), 0, START_Z - 8 - k * 7); this.cones.setMatrixAt(k, _m); this.cones.setColorAt(k, _c.set(0xff7722));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3ec;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'copycat-cruiser', name: 'COPYCAT CRUISER', glyph: 'C', bg: '#a21caf',
        rows: () => [
          { t: 'Copycat Cruiser', s: this.active ? `FEINTS ${this.feints}/${FEINT_NEED} - ${Math.ceil(Math.max(0, this.timeLeft))}s left - feint, do not race` : `${OPEN_H}:00-${CLOSE_H}:00 - it replays you 1.2 s late`, c: '#ff2fd6' },
          { t: 'Start a chase', s: this.active ? 'Chase live' : `3 feints pay ${PAY.gig} dollars`, act: () => { if (!this.active) this.start(); } },
          { t: 'Feints', s: `${this.runs} chases won`, c: '#ffd98a' },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy(): boolean { return this.active; }

  private build() {
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: START_Z + 2, text: 'COPYCAT', color: 0xff2fd6 });
    props.add(this.group, 'gantry', { x: CX, z: END_Z, text: 'COPYCAT', color: 0xff2fd6 });
    props.add(this.group, 'stall', { x: CX - 12, z: START_Z + 7, rotY: 0.3, text: 'FEINT BAR', color: 0xff2fd6 });
    props.add(this.group, 'crates', { x: CX + 12, z: START_Z + 7, rotY: -0.25 });
    props.add(this.group, 'lamp', { x: CX - 11, z: START_Z + 4 });
    props.add(this.group, 'floodlight', { x: CX + 11, z: END_Z + 3, rotY: -0.4 });
    props.add(this.group, 'tyres', { x: CX - 11, z: END_Z + 6, rotY: 0.2, color: 0xff2fd6 });
    props.add(this.group, 'cones', { x: CX + 11, z: START_Z + 6, rotY: 0.2, color: 0xff7722 });
    // Merged start frame with a magenta trim strip, one mesh.
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => { g.translate(x, y, z); parts.push(tint(g.toNonIndexed(), hex)); };
    push(new THREE.BoxGeometry(0.35, 4.4, 0.35), 0x3a3f46, CX - 3.4, 2.2, START_Z + 5);
    push(new THREE.BoxGeometry(0.35, 4.4, 0.35), 0x3a3f46, CX + 3.4, 2.2, START_Z + 5);
    push(new THREE.BoxGeometry(7.2, 0.35, 0.35), 0x22262e, CX, 4.35, START_Z + 5);
    push(new THREE.BoxGeometry(7.2, 0.12, 0.12), 0xff2fd6, CX, 4.05, START_Z + 4.7);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.4 }));
      mesh.name = 'copycat-frame'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private spawnRival() {
    this.clearRival();
    const spawn = (this.game as any).spawnVehicle as ((k: string, p: THREE.Vector3, y: number, c: number) => Vehicle) | undefined;
    if (typeof spawn === 'function') {
      try {
        const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
        const v = spawn.call(this.game, kind, new THREE.Vector3(CX, 0.9, START_Z + 6), Math.PI, 0xff2fd6);
        v.driver = 'ai';
        v.input.handbrake = true;
        (v as any)._noSleep = true;
        this.rival = v;
        return;
      } catch { /* fall through to local fallback car */ }
    }
    if (!this.fbGeo) {
      const parts: THREE.BufferGeometry[] = [];
      const push = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => { g.translate(x, y, z); parts.push(tint(g.toNonIndexed(), hex)); };
      push(new THREE.BoxGeometry(1.9, 0.55, 4.4), 0xff2fd6, 0, 0.55, 0);
      push(new THREE.BoxGeometry(1.7, 0.5, 2.2), 0x181c22, 0, 1.05, -0.2);
      push(new THREE.BoxGeometry(0.5, 0.35, 0.3), 0xffe6fa, 0.6, 0.85, 2.15);
      push(new THREE.BoxGeometry(0.5, 0.35, 0.3), 0xffe6fa, -0.6, 0.85, 2.15);
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (geo) this.fbGeo = geo;
    }
    if (this.fbGeo) {
      this.fb = new THREE.Mesh(this.fbGeo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.3 }));
      this.fb.castShadow = false;
      this.fb.position.set(CX, 0, START_Z + 6); this.fb.rotation.y = Math.PI;
      this.game.gfx.scene.add(this.fb);
    }
    this.fbX = CX; this.fbZ = START_Z + 6; this.fbYaw = Math.PI; this.fbSpeed = 0;
  }

  private clearRival() {
    if (this.rival && !this.rival.destroyed && this.game.player.vehicle !== this.rival) {
      try { this.game.removeVehicle(this.rival); } catch { /* already gone */ }
    }
    this.rival = null;
    if (this.fb) { this.game.gfx.scene.remove(this.fb); this.fb = null; }
  }

  private makeWalls() {
    this.clearWalls();
    try {
      for (const sx of [-1, 1]) {
        const col = this.game.world.createCollider(
          RAPIER.ColliderDesc.cuboid(0.7, 0.6, 50).setTranslation(CX + sx * WALL_HALF, 0.6, START_Z - 52));
        this.cols.push(col);
      }
    } catch { /* walls are visual only if physics is unavailable */ }
  }

  private clearWalls() {
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.cols.length = 0;
  }

  start() { this.startRun(true); }

  private startRun(force: boolean) {
    if (this.disposed || this.active || this.cooldown > 0 || this.game.dead) return;
    if (!this.open() && !force) { this.game.hud.toast('COPYCAT CLOSED', `Copycat Cruiser runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!force) {
      const p = this.game.player.position;
      if (Math.hypot(p.x - CX, p.z - START_Z) > 9) { this.game.hud.toast('COPYCAT CRUISER', 'Go to the COPYCAT neon at the blip first'); return; }
    }
    this.active = true;
    this.timeLeft = DURATION; this.feints = 0; this.feintCd = 0; this.crashCd = 0;
    this.ring.length = 0; this.ringHead = 0;
    this.spawnRival();
    this.makeWalls();
    this.blip.x = CX; this.blip.z = START_Z + 6; this.blip.color = '#ff2fd6'; this.blip.size = 10;
    this.game.bus.emit('mission', { kind: 'start', id: 'copycat-cruiser', text: 'Feint the copycat into the tyres - 3 feints pay the gig' });
    this.game.hud.toast('COPYCAT CRUISER!', `It replays you ${DELAY} s late - swerve, straighten, watch it wall itself`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private record() {
    const v = this.game.player.vehicle;
    const s: Sample = {
      t: this.game.time,
      steer: v ? v.input.steer : 0,
      throttle: v ? v.input.throttle : 0,
      hb: !!v?.input.handbrake,
    };
    this.ring[this.ringHead] = s;
    this.ringHead = (this.ringHead + 1) % RING_N;
  }

  private delayed(): Sample {
    if (this.ring.length === 0) return { t: 0, steer: 0, throttle: 0, hb: false };
    const target = this.game.time - DELAY;
    let best: Sample | null = null;
    for (let i = 0; i < this.ring.length; i++) {
      const s = this.ring[(this.ringHead - 1 - i + RING_N) % RING_N];
      if (!s) continue;
      if (s.t <= target) { best = s; break; }
    }
    return best ?? this.ring[(this.ringHead - 1 + RING_N) % RING_N] ?? { t: 0, steer: 0, throttle: 0, hb: false };
  }

  private rivalPos(): { x: number; z: number } | null {
    if (this.rival && !this.rival.destroyed) { const p = this.rival.position; return { x: p.x, z: p.z }; }
    if (this.fb) return { x: this.fbX, z: this.fbZ };
    return null;
  }

  private scoreFeint() {
    this.feints++;
    this.feintCd = 3;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'copycat feint' });
    this.game.hud.toast(`FEINT ${this.feints}/${FEINT_NEED}!`, `+${PAY.job} dollars - the copycat hit the tyres`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.55 }); } catch { /* optional */ }
    if (this.feints >= FEINT_NEED) this.finish(true);
  }

  private finish(won: boolean) {
    if (!this.active) return;
    if (won) {
      this.runs++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'copycat gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'copycat-cruiser', text: `Three feints - the copycat is done. +${PAY.gig} dollars` });
      this.game.hud.toast('COPYCAT BEATEN!', `+${PAY.gig} dollars - three feints, zero racing`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'copycat-cruiser', text: 'Out of time - the copycat keeps copying' });
      this.game.hud.toast('CHASE OVER', `Only ${this.feints} feint${this.feints === 1 ? '' : 's'} - feint harder next time`);
    }
    this.stop();
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.clearRival();
    this.clearWalls();
    this.setHud('');
    this.cooldown = 10;
  }

  debug() {
    const rp = this.rivalPos();
    return {
      active: this.active, visible: this.group.visible,
      open: this.open(), timeLeft: this.active ? Math.max(0, Math.round(this.timeLeft * 10) / 10) : 0,
      feints: this.feints, runs: this.runs, hasRival: !!this.rival, fallback: !!this.fb,
      rivalX: rp ? Math.round(rp.x * 10) / 10 : null, rivalZ: rp ? Math.round(rp.z * 10) / 10 : null,
      x: CX, z: START_Z,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.feintCd > 0) this.feintCd -= dt;
    if (this.crashCd > 0) this.crashCd -= dt;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - (START_Z + END_Z) / 2) < NEAR;
    this.group.visible = camNear;
    if (!camNear) { if (!this.active) this.setHud(''); return; }
    const p = this.game.player.position;
    if (!this.active) {
      this.blip.x = CX; this.blip.z = START_Z; this.blip.color = this.open() ? '#ff2fd6' : '#888888'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && Math.hypot(p.x - CX, p.z - START_Z) < 9 && this.open() && this.cooldown <= 0) {
        (this.game as any).interact?.offer({
          id: 'copycat-start', x: CX, y: 1, z: START_Z, r: 9, priority: 4, vehicleOk: true,
          label: `Start copycat chase - 3 feints pay ${PAY.gig} dollars`,
          act: () => this.startRun(false),
        });
        this.setHud(`COPYCAT CRUISER - ${OPEN_H}:00-${CLOSE_H}:00 - it replays you ${DELAY} s late`);
      } else {
        this.setHud(`COPYCAT CRUISER - ${OPEN_H}:00-${CLOSE_H}:00 - ${this.runs} chases won`);
      }
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    // Record what the player does, then drive the rival with the sample from DELAY seconds ago.
    this.record();
    const d = this.delayed();
    if (this.rival && !this.rival.destroyed) {
      this.rival.input.steer = d.steer;
      this.rival.input.throttle = d.throttle;
      this.rival.input.handbrake = d.hb;
      const rp = this.rival.position;
      this.blip.x = rp.x; this.blip.z = rp.z;
      // Feint: the copy is turning into a tyre wall (hard impact near the wall line).
      if (this.feintCd <= 0 && Math.abs(rp.x - CX) > WALL_HALF - 1.6 && this.rival.impact > 2 && rp.z < START_Z + 2 && rp.z > END_Z - 4) {
        this.scoreFeint();
        if (!this.active) return;
      }
      // Rival drove the full lane without walling itself: keep the chase alive, reset its line.
      if (rp.z <= END_Z && Math.abs(rp.x - CX) < WALL_HALF - 2) {
        try { this.rival.body.setTranslation({ x: CX, y: 0.9, z: START_Z + 6 }, true); this.rival.body.setLinvel({ x: 0, y: 0, z: 0 }, true); this.rival.body.setAngvel({ x: 0, y: 0, z: 0 }, true); } catch { /* body gone */ }
      }
    } else if (this.fb) {
      // Local fallback car: kinematic replay, same feint rule.
      this.fbYaw += d.steer * 1.4 * dt;
      this.fbSpeed += ((d.throttle * 12) - this.fbSpeed) * Math.min(1, dt * 2);
      if (d.hb) this.fbSpeed *= Math.max(0, 1 - dt * 3);
      this.fbX += Math.sin(this.fbYaw) * this.fbSpeed * dt;
      this.fbZ += Math.cos(this.fbYaw) * this.fbSpeed * dt;
      this.fb.position.set(this.fbX, 0, this.fbZ);
      this.fb.rotation.y = this.fbYaw;
      this.blip.x = this.fbX; this.blip.z = this.fbZ;
      if (this.feintCd <= 0 && Math.abs(this.fbX - CX) > WALL_HALF - 1 && this.fbZ < START_Z + 2 && this.fbZ > END_Z - 4) {
        this.fbX = CX; this.fbZ = START_Z + 6; this.fbYaw = Math.PI; this.fbSpeed = 0;
        this.scoreFeint();
        if (!this.active) return;
      }
    }
    // The player crashing while mirrored costs time and heat.
    const pv = this.game.player.vehicle;
    if (pv && !pv.destroyed && this.crashCd <= 0 && pv.impact > 3.5 && pv.speedKmh > 20) {
      this.crashCd = 3;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      try { this.game.wanted?.addHeat?.(10); } catch { /* wanted optional */ }
      this.game.hud.toast('YOU CRASHED!', '-10 s, +10 heat - feint, do not fight the copy');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      if (this.timeLeft <= 0) { this.finish(false); return; }
    }
    this.game.frameBlips.push(this.blip);
    const left = Math.max(0, Math.ceil(this.timeLeft));
    const mins = Math.floor(left / 60), secs = left % 60;
    this.setHud(`COPYCAT ${this.feints}/${FEINT_NEED} FEINTS - ${mins}:${String(secs).padStart(2, '0')} - swerve, straighten, let it wall itself`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearRival();
    this.clearWalls();
    try { this.rings.dispose(); this.tyres.dispose(); this.cones.dispose(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    if (this.fbGeo) { this.fbGeo.dispose(); this.fbGeo = null; }
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).copycatCruiser;
  }
}
