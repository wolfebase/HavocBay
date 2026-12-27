import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

/**
 * Magnet Tow - stick, drag, snap.
 * The hook sticks to a rival car and pulls it toward you, but the link snaps if
 * either car jerks. Match the rival's speed, ride the link, then release.
 * Drag 3 rivals 100 m each in 3 minutes to bank PAY.gig. A snap costs a 10 s
 * re-stick cooldown; a jerk over 8 m/s^2 adds 10 heat.
 */
const CX = 372, CZ = 176;          // pavement of street z = 164, 12 m off the road centre
const PAD_X = 383, PAD_Z = 176;    // sidewalk, 12 m off the road centre
const LANE_Z = CZ - 6.4;           // eastbound lane (z = 169.6, on street z = 164)
const NEAR = 300;
const OPEN_H = 12, CLOSE_H = 20;
const RUN_S = 180, NEED = 3, DRAG_M = 100;
const STICK_R = 18, SLACK = 6, MAX_LINK = 30, COOLDOWN_S = 10, JERK = 9;

const _m = new THREE.Matrix4();
const _pull = { x: 0, y: 0, z: 0 };

export class MagnetTow implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ring: InstHandle | null = null;
  private cones: InstBatch | null = null;
  private linkGeo = new THREE.BufferGeometry();
  private linkMat = new THREE.LineBasicMaterial({ color: 0x22d8ff, transparent: true, opacity: 0.95 });
  private link: THREE.Line;
  private linkPos = new Float32Array(6);
  private blip: Blip = { x: PAD_X, z: PAD_Z, color: '#22d8ff', size: 9 };
  private myGeos: THREE.BufferGeometry[] = [];
  private propGroups: THREE.Object3D[] = [];

  private active = false;
  private linked = false;
  private linkAge = 0;
  private done = 0;
  private dragAcc = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private rival: Vehicle | null = null;
  private rivalOwned = false; // false when borrowed from ambient traffic - never removeVehicle that one
  private rig: Vehicle | null = null; // tow car we spawned for a foot player
  private rivalIdx = 0;
  private checkAcc = 0;
  private prevPv = 0;
  private prevRv = 0;
  private prevRx = 0;
  private prevRz = 0;

  constructor(private game: Game) {
    (game as any).magnetTow = this;
    this.group.name = 'magnet-tow';
    this.game.gfx.scene.add(this.group);
    this.linkGeo.setAttribute('position', new THREE.BufferAttribute(this.linkPos, 3));
    this.link = new THREE.Line(this.linkGeo, this.linkMat);
    this.link.visible = false;
    this.link.frustumCulled = false;
    this.group.add(this.link);
    this.build();
    this.ring = inst.add('ring', { x: PAD_X, y: 0.06, z: PAD_Z, scale: 2.4, color: 0x22d8ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9be8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false); });
  }

  private p(kind: Parameters<typeof props.add>[1], o: Parameters<typeof props.add>[2]) {
    this.propGroups.push(props.add(this.group, kind, o));
  }
  private freePropGeos() {
    const seen = new Set<THREE.BufferGeometry>();
    for (const g of this.propGroups) g.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry && !seen.has(m.geometry)) { seen.add(m.geometry); m.geometry.dispose(); }
    });
    this.propGroups.length = 0;
  }
  private build() {
    this.p('gantrywide', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'MAGNET TOW', color: 0x22d8ff });
    this.p('neon', { x: PAD_X, y: 4.2, z: PAD_Z, rotY: -Math.PI / 2, text: 'MAG', color: 0x22d8ff });
    this.p('stall', { x: PAD_X, z: PAD_Z + 7, rotY: -Math.PI / 2, text: 'MAGNET TOW', color: 0x22d8ff });
    this.p('crates', { x: PAD_X - 11, z: PAD_Z + 3, rotY: 0.3, color: 0xffd23f });
    this.p('lamp', { x: PAD_X - 4, z: PAD_Z + 4 });
    // magnet rig on the sidewalk: heavy base, glowing eye (own geometry, shared mats)
    const base = new THREE.CylinderGeometry(1.1, 1.3, 0.5, 12);
    const post = new THREE.CylinderGeometry(0.14, 0.18, 2.2, 8);
    const eye = new THREE.SphereGeometry(0.34, 12, 10);
    this.myGeos.push(base, post, eye);
    const b = new THREE.Mesh(base, mats.std({ color: 0x2a2f36, roughness: 0.6, metalness: 0.6 }));
    b.position.set(PAD_X, 0.25, PAD_Z);
    const p = new THREE.Mesh(post, mats.std({ color: 0x8a929c, roughness: 0.4, metalness: 0.8 }));
    p.position.set(PAD_X, 1.6, PAD_Z);
    const e = new THREE.Mesh(eye, mats.basic({ color: 0x22d8ff }));
    e.position.set(PAD_X - 0.9, 2.7, PAD_Z);
    b.castShadow = false; p.castShadow = false; e.castShadow = false;
    this.group.add(b, p, e);
    // one cone batch on the sidewalk north of the pad, clear of the lanes
    this.cones = inst.batch(prop('coneUnit'), 9, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35), color: 0xff7a2a });
    for (let i = 0; i < 9; i++) {
      _m.makeTranslation(PAD_X - 12 + i * 3, 0, PAD_Z + 3);
      this.cones.setMatrixAt(i, _m);
    }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private addHeat(h: number) {
    try { this.game.wanted?.addHeat(h); } catch { /* heat optional */ }
  }

  private sound() {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* silent */ }
  }

  start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('MAGNET TOW CLOSED', 'Open 12:00-20:00'); return; }
    this.active = true; this.linked = false; this.done = 0; this.dragAcc = 0;
    this.timeLeft = RUN_S; this.cooldown = 0; this.rivalIdx = 0; this.checkAcc = 0;
    if (!this.game.player.vehicle && typeof (this.game as any).spawnVehicle === 'function') {
      try {
        const kind = 'muscle' in VEHICLE_SPECS ? 'muscle' : 'sedan';
        this.rig = this.game.spawnVehicle(kind, new THREE.Vector3(CX, 0.9, LANE_Z), Math.PI / 2, 0x22d8ff);
        this.rig.input.handbrake = true;
        this.game.hud.toast('TOW RIG READY', 'Get in and chase the rival east');
      } catch { this.rig = null; }
    }
    this.spawnRival();
    this.game.bus.emit('mission', { kind: 'start', id: 'magnet-tow', text: `Drag ${NEED} rivals ${DRAG_M} m each - bank ${PAY.gig} dollars` });
    this.game.hud.toast('MAGNET TOW LIVE', `3 drags of ${DRAG_M} m - ${RUN_S / 60} minutes - ${PAY.gig} dollars`);
    this.sound();
  }

  private spawnRival() {
    this.clearRival();
    this.linked = false; this.link.visible = false; this.dragAcc = 0;
    const pv = this.game.player.vehicle;
    let x = pv ? pv.position.x + 45 : CX + 45;
    if (x > 470) x = CX + 45;
    const kind = (this.rivalIdx % 2 === 0 && 'sports' in VEHICLE_SPECS) ? 'sports' : 'sedan';
    this.rivalOwned = false;
    try {
      if (typeof this.game.spawnVehicle === 'function') {
        this.rival = this.game.spawnVehicle(kind, new THREE.Vector3(x, 0.9, LANE_Z), Math.PI / 2, 0xffd23f);
        if (this.rival) this.rivalOwned = true;
      }
    } catch { this.rival = null; }
    if (!this.rival) {
      // fallback: borrow an ambient car that is not the player's
      for (const v of this.game.vehicles ?? []) {
        if (v && v !== pv && !v.destroyed) { this.rival = v; break; }
      }
    }
    if (this.rival) {
      this.rival.driver = 'ai';
      this.rival.input.handbrake = false;
      this.rival.input.steer = 0;
      this.prevRv = this.rival.speed;
      this.prevRx = this.rival.position.x;
      this.prevRz = this.rival.position.z;
    }
  }

  private clearRival() {
    const r = this.rival; const owned = this.rivalOwned; this.rival = null; this.rivalOwned = false;
    if (!r) return;
    if (r !== this.game.player.vehicle && !r.destroyed) {
      try {
        r.driver = null; r.input.throttle = 0; r.input.steer = 0; r.input.handbrake = true;
        if (owned) this.game.removeVehicle(r);
      } catch { /* gone */ }
    }
  }

  private stick() {
    if (!this.active || this.linked || this.cooldown > 0 || !this.rival || this.rival.destroyed) return;
    const pv = this.game.player.vehicle;
    if (!pv) return;
    const d = Math.hypot(pv.position.x - this.rival.position.x, pv.position.z - this.rival.position.z);
    if (d > STICK_R) { this.game.hud.toast('TOO FAR', `Get within ${STICK_R} m of the rival`); return; }
    this.linked = true; this.linkAge = 0; this.dragAcc = 0;
    this.prevPv = pv.speed; this.prevRv = this.rival.speed;
    this.prevRx = this.rival.position.x; this.prevRz = this.rival.position.z;
    this.game.hud.toast('STUCK!', 'Ride the link - match speed, do not jerk');
    this.sound();
  }

  private release(snap: boolean, jerk: boolean) {
    if (!this.linked) return;
    this.linked = false; this.link.visible = false;
    if (snap) {
      this.cooldown = COOLDOWN_S;
      if (jerk) { this.addHeat(10); this.game.hud.toast('LINK SNAPPED', 'Jerk over 8 m/s - +10 heat, 10 s cooldown'); }
      else this.game.hud.toast('LINK SNAPPED', '10 s cooldown - ease back in');
    }
  }

  stop() { this.end(false); }
  cancel() { this.end(false); }

  private end(ok: boolean) {
    if (!this.active) return;
    this.active = false; this.linked = false; this.link.visible = false;
    this.clearRival();
    if (this.rig && this.rig !== this.game.player.vehicle && !this.rig.destroyed) {
      try { this.rig.input.handbrake = true; this.game.removeVehicle(this.rig); } catch { /* gone */ }
    }
    this.rig = null;
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'magnet tow gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'magnet-tow', text: `3 drags banked - +${PAY.gig} dollars` });
      this.game.hud.toast('GIG BANKED', `+${PAY.gig} dollars - three clean drags`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'magnet-tow', text: 'Magnet tow run over' });
    }
  }

  busy(): boolean { return this.active; }

  fixedUpdate(dt: number) {
    if (!this.active || !this.linked || this.disposed) return;
    const pv = this.game.player.vehicle;
    const r = this.rival;
    if (!pv || !r || r.destroyed || pv.destroyed) { this.release(true, false); return; }
    const dx = pv.position.x - r.position.x, dz = pv.position.z - r.position.z;
    const len = Math.hypot(dx, dz);
    if (len > MAX_LINK) { this.release(true, false); return; }
    if (len <= SLACK) return;
    try {
      r.body.wakeUp(); pv.body.wakeUp();
      const j = r.spec.mass * (6 + (len - SLACK) * 4) * dt / len;
      _pull.x = dx * j; _pull.y = 0; _pull.z = dz * j;
      r.body.applyImpulse(_pull, true);
      _pull.x = -dx * j * 0.35; _pull.z = -dz * j * 0.35;
      pv.body.applyImpulse(_pull, true);
    } catch { /* body gone */ }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }

    if (this.active) this.stepRun(dt);
    this.offer();
    if (this.active && this.rival) {
      this.blip.x = this.rival.position.x; this.blip.z = this.rival.position.z;
      this.game.frameBlips.push(this.blip);
    } else if (!this.active && this.open()) {
      this.blip.x = PAD_X; this.blip.z = PAD_Z;
      this.game.frameBlips.push(this.blip);
    }
    if (this.linked && this.rival && this.game.player.vehicle) {
      const a = this.game.player.vehicle.position, b = this.rival.position;
      this.linkPos[0] = a.x; this.linkPos[1] = a.y + 1.2; this.linkPos[2] = a.z;
      this.linkPos[3] = b.x; this.linkPos[4] = b.y + 1.2; this.linkPos[5] = b.z;
      this.linkGeo.attributes.position.needsUpdate = true;
      this.link.visible = true;
    } else this.link.visible = false;
  }

  private stepRun(dt: number) {
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false); return; }
    if (this.cooldown > 0) this.cooldown -= dt;
    const pv = this.game.player.vehicle;
    const r = this.rival;
    if (!pv) { if (this.linked) this.release(false, false); }
    if (!r || r.destroyed) { this.spawnRival(); return; }
    // rival AI: cruise east, hold a steady speed so a matched link is rideable
    try {
      r.input.steer = 0;
      r.input.handbrake = false;
      r.input.throttle = r.speed < 11 ? 0.7 : r.speed > 14 ? -0.4 : 0.25;
      if (r.position.x > 540 || r.position.x < -30) this.spawnRival();
    } catch { this.spawnRival(); return; }
    if (this.linked) {
      this.linkAge += dt;
      this.dragAcc += Math.hypot(r.position.x - this.prevRx, r.position.z - this.prevRz);
      this.prevRx = r.position.x; this.prevRz = r.position.z;
      if (this.dragAcc >= DRAG_M) {
        this.done++; this.rivalIdx++;
        this.linked = false; this.link.visible = false;
        this.game.hud.toast(`DRAG ${this.done}/${NEED}`, `Rival towed ${DRAG_M} m - ${this.done >= NEED ? 'gig complete' : 'next rival ahead'}`);
        if (this.done >= NEED) { this.end(true); return; }
        this.spawnRival();
        return;
      }
    }
    // 10 Hz jerk check, only while in a car
    if (pv) {
      this.checkAcc += dt;
      if (this.checkAcc >= 0.1) {
        const span = this.checkAcc; this.checkAcc = 0;
        const jerkP = Math.abs(pv.speed - this.prevPv) / span;
        const jerkR = Math.abs(r.speed - this.prevRv) / span;
        this.prevPv = pv.speed; this.prevRv = r.speed;
        if (this.linked && this.linkAge > 0.5 && (jerkP > JERK || jerkR > JERK)) this.release(true, true);
      }
    }
    if (this.linked && pv) {
      const d = Math.abs(pv.speed - r.speed);
      this.setHud(`MAGNET ${this.done + 1}/${NEED} - LINKED ${Math.round(this.dragAcc)} m - ${Math.ceil(this.timeLeft)}s - speed gap ${d.toFixed(1)} m/s`);
    } else if (this.cooldown > 0) {
      this.setHud(`MAGNET ${this.done}/${NEED} - SNAP ${Math.ceil(this.cooldown)}s - ${Math.ceil(this.timeLeft)}s`);
    } else {
      this.setHud(`MAGNET ${this.done}/${NEED} - chase the rival - ${Math.ceil(this.timeLeft)}s - bank ${PAY.gig} dollars`);
    }
  }

  private offer() {
    const interact = (this.game as any).interact;
    if (!interact || this.game.dead) return;
    const p = this.game.player.position;
    if (this.active) {
      const pv = this.game.player.vehicle;
      if (this.linked && pv) {
        interact.offer({ id: 'magnet-tow-release', x: pv.position.x, y: 1.2, z: pv.position.z, r: 4, priority: 6, vehicleOk: true, label: 'Release the link', act: () => this.release(false, false) });
        return;
      }
      if (pv && this.rival && !this.rival.destroyed && this.cooldown <= 0) {
        const d = Math.hypot(pv.position.x - this.rival.position.x, pv.position.z - this.rival.position.z);
        if (d <= STICK_R) {
          interact.offer({ id: 'magnet-tow-stick', x: this.rival.position.x, y: 1.2, z: this.rival.position.z, r: 4, priority: 6, vehicleOk: true, label: 'Stick magnet to rival', act: () => this.stick() });
        }
      }
      return;
    }
    if (!this.open()) return;
    const d = Math.hypot(p.x - PAD_X, p.z - PAD_Z);
    if (d < 6) {
      interact.offer({ id: 'magnet-tow-start', x: PAD_X, y: 1, z: PAD_Z, r: 6, priority: 4, vehicleOk: true, label: `Magnet tow - drag 3 rivals, bank ${PAY.gig} dollars`, act: () => this.start() });
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, linked: this.linked, done: this.done, dragAcc: Math.round(this.dragAcc), timeLeft: Math.round(this.timeLeft), cooldown: Math.round(this.cooldown), open: this.open(), hasRival: !!this.rival };
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.linked = false;
    if (this.game.player?.vehicle && (this.game.player.vehicle === this.rig || this.game.player.vehicle === this.rival)) {
      try { this.game.player.exit(); } catch { /* already out */ }
    }
    this.clearRival();
    if (this.rig && this.rig !== this.game.player.vehicle && !this.rig.destroyed) {
      try { this.game.removeVehicle(this.rig); } catch { /* gone */ }
    }
    this.rig = null;
    this.hud?.remove(); this.hud = null;
    this.ring?.remove(); this.ring = null;
    this.cones?.dispose(); this.cones = null;
    this.game.gfx.scene.remove(this.group);
    this.freePropGeos();
    for (const g of this.myGeos) g.dispose();
    this.linkGeo.dispose();
    this.linkMat.dispose();
    delete (this.game as any).magnetTow;
  }
}
