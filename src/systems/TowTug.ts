/**
 * S1808 - Tow Tug. Pull a cop car off the road: your car and a police car
 * haul on one rope along the z=0 road east from (738, 11). Driving away
 * tightens the rope and the cop fights back; slack lets the cop reel you
 * in. Five blipped drag posts pay PAY.job each while the rope is tight,
 * all five bank PAY.gig. A snapped rope costs 10 s and 15 heat.
 * Hours 12:00-19:00. Perf: 2 cars, 1 rope line, 1 cone batch, 1 blip,
 * tension in fixedUpdate only, camera > 300 m returns early.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 738, CZ = 0;
const START = { x: 738, z: 11 };
const FAR_M = 300;
const RUN_S = 240, PENALTY_S = 10;
const ROPE = 10;              // metres of slack before the rope pulls
const TIGHT_LEN = 10;         // post pays only at this distance or more
const SNAP_LEN = 32;          // beyond this the rope snaps
const REEL_LEN = 7.5;         // below this the cop reels you in
const POSTS: { x: number; z: number }[] = [
  { x: 782, z: 0 }, { x: 824, z: 0 }, { x: 866, z: 0 }, { x: 908, z: 0 }, { x: 950, z: 0 },
];
const POST_R = 9;
const _pull = { x: 0, y: 0, z: 0 };

export class TowTug implements System {
  static anchor = { x: CX, z: 11, r: 140 };

  private group = new THREE.Group();
  private startRing: InstHandle | null = null;
  private postRings: InstHandle[] = [];
  private coneBatch: InstBatch | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: START.x, z: START.z, color: '#ffcc33', size: 9 };
  private phase: 'idle' | 'active' = 'idle';
  private timeLeft = 0;
  private postIdx = 0;
  private tension = 0;        // 0 slack .. 1 fully taut
  private hooked = true;
  private rehookT = 0;
  private slackMsgT = 0;
  private cop: Vehicle | null = null;
  private loanCar: Vehicle | null = null;
  private displayCar: Vehicle | null = null;
  private fallbackCop: THREE.Group | null = null;
  private fallbackGeos: THREE.BufferGeometry[] = [];
  private fallbackMat: THREE.Material | null = null;
  private copX = 726; private copZ = 0; // fallback cop position
  private ropeGeo: THREE.BufferGeometry;
  private ropePos = new Float32Array(6);
  private ropeLine: THREE.Line;
  private ropeMat: THREE.LineBasicMaterial;
  private visible = false;
  private disposed = false;
  private onDied = () => { if (!this.disposed && this.phase === 'active') this.endRun(false, 'You went down on the street'); };

  constructor(private game: Game) {
    (game as any).towTug = this;
    this.group.name = 'tow-tug';
    this.game.gfx.scene.add(this.group);
    props.add(this.group, 'gantrywide', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'TOW TUG', color: 0xffcc33 });
    props.add(this.group, 'neon', { x: START.x, y: 4.2, z: START.z, rotY: -Math.PI / 2, text: 'TUG', color: 0xffcc33 });
    props.add(this.group, 'cones', { x: CX - 8, z: START.z + 6, rotY: Math.PI / 2, color: 0xff7722 });
    props.add(this.group, 'lamp', { x: START.x, z: START.z + 14 });
    props.add(this.group, 'floodlight', { x: START.x - 10, z: CZ - 8, rotY: Math.PI / 4 });
    props.add(this.group, 'crates', { x: START.x + 9, z: START.z + 8, rotY: 0.4 });
    props.add(this.group, 'barrier', { x: START.x - 12, z: START.z + 5, rotY: 0.2, color: 0xffcc33 });
    this.startRing = inst.add('ring', { x: START.x, y: 0.06, z: START.z, scale: 2.6, color: 0xffcc33, owner: this.group });
    for (let i = 0; i < POSTS.length; i++) {
      const h = inst.add('ring', { x: POSTS[i].x, y: 0.07, z: POSTS[i].z, scale: POST_R, color: i === 0 ? 0xffcc33 : 0x8a93a0, owner: this.group });
      h.setVisible(false);
      this.postRings.push(h);
    }
    this.coneBatch = inst.batch(prop('coneUnit'), POSTS.length * 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.45, 0.9, 0.45), color: 0xff7722 });
    this.coneBatch.visible = false;
    const m = new THREE.Matrix4();
    let k = 0;
    for (const p of POSTS) for (const dz of [-8, 8]) for (const dx of [-3, 3]) {
      m.makeTranslation(p.x + dx, 0, p.z + dz);
      this.coneBatch.setMatrixAt(k++, m);
    }
    this.coneBatch!.instanceMatrix.needsUpdate = true;
    // Rope: one 2-point line, updated in place (no per-frame allocation).
    this.ropeGeo = new THREE.BufferGeometry();
    this.ropeGeo.setAttribute('position', new THREE.BufferAttribute(this.ropePos, 3));
    this.ropeMat = new THREE.LineBasicMaterial({ color: 0xcccccc });
    this.ropeLine = new THREE.Line(this.ropeGeo, this.ropeMat);
    this.ropeLine.frustumCulled = false;
    this.ropeLine.visible = false;
    this.group.add(this.ropeLine);
    try {
      if (typeof (game as any).spawnVehicle === 'function') {
        this.displayCar = (game as any).spawnVehicle('police', new THREE.Vector3(CX, 0.9, 6.4), Math.PI / 2);
        this.displayCar?.input && (this.displayCar.input.handbrake = true);
      }
    } catch { this.displayCar = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffe08a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', this.onDied);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'towtug', name: 'TOW TUG', glyph: 'T', bg: '#4a3a12',
        rows: () => [
          { t: 'Tow Tug', s: this.phase === 'active' ? `Post ${this.postIdx + 1} of 5 - ${Math.max(0, Math.ceil(this.timeLeft))}s - tension ${Math.round(this.tension * 100)}%` : this.openHours() ? '12:00-19:00 - pull the cop car' : 'Closed - 12:00-19:00', c: '#ffcc33' },
          { t: 'Start the tug', s: `${PAY.job} per post, ${PAY.gig} for all 5`, act: () => this.startRun() },
        ],
      });
    }
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 12 && h < 19; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private spawnCop(): boolean {
    try {
      if (typeof (this.game as any).spawnVehicle !== 'function') { this.buildFallbackCop(); return false; }
      const kind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
      this.cop = (this.game as any).spawnVehicle(kind, new THREE.Vector3(726, 0.9, 0), -Math.PI / 2);
      this.cop?.input && (this.cop.input.throttle = 0); this.cop?.input && (this.cop.input.steer = 0); this.cop?.input && (this.cop.input.handbrake = false);
      return true;
    } catch { this.buildFallbackCop(); return false; }
  }

  private buildFallbackCop() {
    if (this.fallbackCop) return;
    const mat = mats.uniqueBasic({ color: 0x1a2f6b });
    this.fallbackMat = mat;
    const g = new THREE.Group(); g.name = 'tow-tug-cop';
    const body = new THREE.BoxGeometry(1.8, 0.55, 4.2);
    const cabin = new THREE.BoxGeometry(1.5, 0.5, 2.1);
    const wheel = new THREE.CylinderGeometry(0.36, 0.36, 0.3, 10).rotateZ(Math.PI / 2);
    this.fallbackGeos.push(body, cabin, wheel);
    const b = new THREE.Mesh(body, mat); b.position.y = 0.55; g.add(b);
    const c = new THREE.Mesh(cabin, mat); c.position.set(0, 1.05, -0.2); g.add(c);
    for (const [wx, wz] of [[-0.95, 1.35], [0.95, 1.35], [-0.95, -1.35], [0.95, -1.35]] as const) {
      const w = new THREE.Mesh(wheel, mat); w.position.set(wx, 0.36, wz); g.add(w);
    }
    g.visible = false;
    this.fallbackCop = g;
    this.group.add(g);
  }

  private startRun() {
    if (this.phase !== 'idle' || !this.openHours() || this.game.dead) return;
    if (!this.game.player.vehicle) {
      try {
        if (typeof (this.game as any).spawnVehicle === 'function') {
          const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
          this.loanCar = (this.game as any).spawnVehicle(kind, new THREE.Vector3(START.x, 0.9, 0), Math.PI / 2, 0xffcc33);
          this.loanCar?.input && (this.loanCar.input.handbrake = true);
          this.game.hud.toast('LOAN CAR', 'Grab the gold car on the start line, then drive east');
        }
      } catch { this.loanCar = null; }
    }
    this.spawnCop();
    this.phase = 'active';
    this.timeLeft = RUN_S;
    this.postIdx = 0;
    this.tension = 0;
    this.hooked = true;
    this.rehookT = 0;
    this.slackMsgT = 0;
    this.copX = 726; this.copZ = 0;
    if (this.fallbackCop) { this.fallbackCop.visible = true; this.fallbackCop.position.set(this.copX, 0.9, this.copZ); }
    if (this.coneBatch) this.coneBatch.visible = true;
    this.refreshPosts();
    this.game.bus.emit('mission', { kind: 'start', id: 'tow-tug', text: 'Keep the rope tight, drag 5 posts' });
    this.game.hud.toast('TOW TUG', 'Drive east to tighten the rope - slack lets the cop reel you in');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(START.x, 1, START.z) });
  }

  private refreshPosts() {
    for (let i = 0; i < this.postRings.length; i++) {
      const h = this.postRings[i];
      if (this.phase !== 'active' || i < this.postIdx) h.setVisible(false);
      else { h.set(POSTS[i].x, 0.07, POSTS[i].z, POST_R); h.setColor(i === this.postIdx ? 0xffcc33 : 0x8a93a0); h.setVisible(true); }
    }
  }

  private snapRope() {
    if (!this.hooked) return;
    this.hooked = false;
    this.rehookT = 3;
    this.tension = 0;
    this.timeLeft -= PENALTY_S;
    try { this.game.wanted?.addHeat(15); } catch { /* wanted optional */ }
    this.game.hud.toast('ROPE SNAPPED!', '-10 seconds, +15 heat - get back near the cop car to re-hook');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.copX, 1, this.copZ) });
    if (this.timeLeft <= 0) this.endRun(false, 'Rope snapped with time to spare? No - out of time');
  }

  private endRun(win: boolean, why = '') {
    if (this.phase !== 'active') return;
    this.phase = 'idle';
    this.ropeLine.visible = false;
    if (this.fallbackCop) this.fallbackCop.visible = false;
    if (this.coneBatch) this.coneBatch.visible = false;
    this.refreshPosts();
    this.setHud('');
    if (this.cop && !this.cop.destroyed && this.game.player.vehicle !== this.cop) {
      try { this.game.removeVehicle(this.cop); } catch { /* already gone */ }
      this.cop = null;
    }
    if (this.loanCar && !this.loanCar.destroyed && this.game.player.vehicle !== this.loanCar) {
      try { this.game.removeVehicle(this.loanCar); } catch { /* already gone */ }
      this.loanCar = null;
    }
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'tow tug banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'tow-tug' });
      this.game.hud.toast('TOW TUG BANKED', `+${PAY.gig} dollars - cop car dragged all five posts`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tow-tug' });
      this.game.hud.toast('TOW TUG OVER', why || 'Out of time - the cop car stayed put');
    }
  }

  private reachPost() {
    const post = POSTS[this.postIdx];
    if (this.tension >= 0.5) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'tow tug post' });
      this.game.hud.toast(`POST ${this.postIdx + 1} DRAGGED!`, `+${PAY.job} dollars - rope tight`);
      this.postIdx++;
      if (this.postIdx >= POSTS.length) { this.endRun(true); return; }
      this.refreshPosts();
    } else if (this.slackMsgT <= 0) {
      this.slackMsgT = 2;
      this.game.hud.toast('SLACK ROPE!', 'Drive away from the cop car to tighten the rope');
    }
  }

  fixedUpdate(dt: number) {
    if (this.phase !== 'active' || !this.hooked) return;
    const pv = this.game.player.vehicle;
    if (!pv || pv.destroyed) { this.tension = 0; return; }
    let cx: number, cz: number, cy = 0.9;
    if (this.cop && !this.cop.destroyed) {
      const cp = this.cop.position; cx = cp.x; cz = cp.z; cy = cp.y;
    } else if (this.fallbackCop) {
      cx = this.copX; cz = this.copZ;
    } else return;
    const tp = pv.position;
    const dx = tp.x - cx, dz = tp.z - cz, len = Math.hypot(dx, dz);
    this.tension = Math.max(0, Math.min(1, (len - 6) / 8));
    if (len > SNAP_LEN) { this.snapRope(); return; }
    if (!this.cop || this.cop.destroyed) {
      // Fallback cop: drift toward the player when slack, fight back when taut.
      const sp = len < REEL_LEN ? 4 : len > ROPE ? -2.5 : 0;
      if (len > 0.01) { this.copX += (dx / len) * sp * dt; this.copZ += (dz / len) * sp * dt; }
      return;
    }
    const cop = this.cop;
    cop.input.throttle = 0; cop.input.steer = 0; cop.input.handbrake = false;
    if (len <= 0.01) return;
    const cv = cop.body.linvel(), vv = pv.body.linvel();
    const apart = ((vv.x - cv.x) * dx + (vv.z - cv.z) * dz) / len;
    if (len > ROPE) {
      // Rope pull: cop dragged toward player, player feels the weight.
      const j = Math.max(0, (len - ROPE) * 8000 + apart * 1500) * dt / len;
      _pull.x = dx * j; _pull.y = 0; _pull.z = dz * j;
      cop.body.applyImpulse(_pull, true);
      _pull.x = -dx * j; _pull.z = -dz * j;
      pv.body.applyImpulse(_pull, true);
      // Cop fights the rope: engine impulse away from the player.
      const f = 1500 * 1.2 * dt;
      _pull.x = -(dx / len) * f; _pull.y = 0; _pull.z = -(dz / len) * f;
      cop.body.applyImpulse(_pull, true);
    } else if (len < REEL_LEN) {
      // Slack: cop reels the player in.
      const f = 1500 * 1.5 * dt;
      _pull.x = (dx / len) * f; _pull.y = 0; _pull.z = (dz / len) * f;
      cop.body.applyImpulse(_pull, true);
    }
    void cy;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    this.visible = camDist <= FAR_M;
    this.group.visible = this.visible;
    if (!this.visible) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const open = this.openHours();
    const p = this.game.player.position;
    this.startRing?.setVisible(this.phase === 'idle' && open && camDist < 90);
    if (this.phase === 'idle') {
      if (open && !this.game.dead && Math.hypot(p.x - START.x, p.z - START.z) < 6) {
        (this.game as any).interact?.offer({
          id: 'tow-tug-start', x: START.x, y: 1, z: START.z, r: 6, priority: 5, vehicleOk: true,
          label: `Start Tow Tug - 5 posts, ${PAY.gig} dollars`,
          act: () => this.startRun(),
        });
      }
      this.setHud(camDist < 90 ? (open ? 'TOW TUG - 12:00-19:00, keep the rope tight' : 'TOW TUG - closed until 12:00') : '');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endRun(false); return; }
    this.slackMsgT = Math.max(0, this.slackMsgT - d);
    if (!this.hooked) {
      // Re-hook once near the cop car again.
      this.rehookT -= d;
      const pv0 = this.game.player.vehicle;
      const pp = pv0 && !pv0.destroyed ? pv0.position : p;
      let cx = this.copX, cz = this.copZ;
      if (this.cop && !this.cop.destroyed) { const cp = this.cop.position; cx = cp.x; cz = cp.z; }
      if (this.rehookT <= 0 && Math.hypot(pp.x - cx, pp.z - cz) < 12) {
        this.hooked = true;
        this.game.hud.toast('ROPE RE-HOOKED', 'Drive east to tighten it again');
      }
    }
    const post = POSTS[this.postIdx];
    if (post) {
      this.blip.x = post.x; this.blip.z = post.z;
      this.game.frameBlips.push(this.blip);
      const pv = this.game.player.vehicle;
      let px = p.x, pz = p.z;
      if (pv && !pv.destroyed) { px = pv.position.x; pz = pv.position.z; }
      if ((px - post.x) ** 2 + (pz - post.z) ** 2 < POST_R * POST_R && this.hooked) this.reachPost();
      if (this.phase !== 'active') return;
    }
    // Rope line + fallback cop mesh.
    const pv = this.game.player.vehicle;
    let cx = this.copX, cz = this.copZ, cy = 0.9;
    if (this.cop && !this.cop.destroyed) { const cp = this.cop.position; cx = cp.x; cz = cp.z; cy = cp.y; }
    else if (this.fallbackCop && this.fallbackCop.visible) {
      this.fallbackCop.position.set(this.copX, 0.9, this.copZ);
      this.fallbackCop.rotation.y = Math.PI / 2;
    }
    if (pv && !pv.destroyed) {
      const tp = pv.position;
      this.ropePos[0] = tp.x; this.ropePos[1] = tp.y + 0.6; this.ropePos[2] = tp.z;
      this.ropePos[3] = cx; this.ropePos[4] = cy + 0.6; this.ropePos[5] = cz;
      this.ropeGeo.attributes.position!.needsUpdate = true;
      this.ropeLine.visible = this.hooked;
      this.ropeMat.color.setHex(this.tension >= 0.5 ? 0xff4444 : 0xbbbbbb);
    } else this.ropeLine.visible = false;
    this.setHud(`TOW TUG ${this.postIdx}/5  ${Math.ceil(this.timeLeft)}s  TENSION ${Math.round(this.tension * 100)}%${this.hooked ? '' : ' - ROPE BROKEN'}`);
  }

  busy(): boolean { return this.phase === 'active'; }

  debug() {
    return { active: this.phase === 'active', phase: this.phase, visible: this.visible, post: this.postIdx, tension: Math.round(this.tension * 100), hooked: this.hooked, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), open: this.openHours(), cop: !!this.cop };
  }

  stop() { if (this.phase === 'active') this.endRun(false, 'Tug stopped'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  dispose() {
    this.disposed = true;
    if (this.phase === 'active') this.phase = 'idle';
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.startRing?.remove(); this.startRing = null;
    for (const h of this.postRings) h.remove();
    this.postRings.length = 0;
    this.coneBatch?.dispose(); this.coneBatch = null;
    this.ropeLine.visible = false;
    for (const c of [this.cop, this.loanCar, this.displayCar]) {
      if (c && !c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* already gone */ } }
    }
    this.cop = null; this.loanCar = null; this.displayCar = null;
    if (this.fallbackCop) this.group.remove(this.fallbackCop);
    this.fallbackCop = null;
    for (const g of this.fallbackGeos) g.dispose();
    this.fallbackGeos.length = 0;
    this.fallbackMat?.dispose(); this.fallbackMat = null;
    this.ropeGeo.dispose();
    this.ropeMat.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).towTug;
  }
}
