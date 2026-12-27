import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 1940, CZ = -696;
const NEAR = 300;
const ROPE = 10;          // slack length in metres
const SNAP = 22;          // rope parts past this
const TIME_LIMIT = 360;   // 6 minutes
const OPEN = 9, CLOSE = 18;
const STUCK_SPOTS: ReadonlyArray<readonly [number, number, number]> = [
  [1968, -722, 0.6], [1990, -684, -0.5], [2012, -718, 1.1], [2032, -668, 2.4],
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _pull = { x: 0, y: 0, z: 0 };
const _mid = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion();
const _qInv = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _sag = new THREE.Vector3();
const _colA = new THREE.Color();
const _colB = new THREE.Color();

interface Stuck { v: Vehicle; x: number; z: number; done: boolean }

function addBox(parts: THREE.BufferGeometry[], hex: number, x: number, y: number, z: number, w: number, h: number, d: number) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  _c.set(hex);
  const n = g.attributes.position.count;
  const cols = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { cols[i * 3] = _c.r; cols[i * 3 + 1] = _c.g; cols[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  parts.push(g);
}

export class AnchorTowBuggy implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private rings: InstBatch;
  private rope: THREE.Mesh;
  private ropeMat: THREE.MeshBasicMaterial;
  private ropeGeo = new THREE.CylinderGeometry(0.055, 0.055, 1, 6, 8);
  private ropeBase: Float32Array | null = null;
  private ropeSag = 0;      // metres of droop at the middle (slack only)
  private ropeThick = 0.75; // radius scale: thin slack, fat taut
  private ropeStretch = 1;  // length scale: >1 as tension rises
  private ropeWarn = false;
  private warnTick = 0;
  private wasWarn = false;
  private bendPending = true;
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private active = false;
  private tow: Vehicle | null = null;
  private stuck: Stuck[] = [];
  private hooked: Stuck | null = null;
  private delivered = 0;
  private timeLeft = 0;
  private tension = 0;          // 0 slack .. 1 about to snap
  private slackT = 0;
  private overT = 0;
  private checkAcc = 0;
  private ringKey = '';
  private ropeShown = false;

  constructor(private game: Game) {
    (game as any).anchorTowBuggy = this;
    this.group.name = 'anchor-tow-buggy';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.build();
    this.rings = inst.batch('ring', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(2, 2, 2), color: 0xffd23f });
    this.ropeBase = Float32Array.from(this.ropeGeo.attributes.position.array);
    this.ropeMat = mats.uniqueBasic({ color: 0x8f8f8f });
    this.rope = new THREE.Mesh(this.ropeGeo, this.ropeMat);
    this.rope.visible = false;
    this.rope.castShadow = false;
    this.rope.frustumCulled = false;
    this.group.add(this.rope);
    this.myGeos.push(this.ropeGeo);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.refreshRings(true);
  }

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }

  private build() {
    const base = this.gy(CX, CZ);
    const parts: THREE.BufferGeometry[] = [];
    addBox(parts, 0x6e5a40, CX, base + 0.12, CZ, 14, 0.24, 12);          // dirt pad
    addBox(parts, 0x3a3d42, CX - 5, base + 0.7, CZ + 4.5, 0.6, 1.4, 0.6);  // anchor post
    addBox(parts, 0x8c9096, CX - 5, base + 1.55, CZ + 4.5, 1.2, 0.3, 1.2);  // winch drum
    addBox(parts, 0xd8322a, CX - 5, base + 1.75, CZ + 4.5, 0.5, 0.15, 0.5);
    addBox(parts, 0x5a5e64, CX + 5, base + 0.7, CZ - 4.5, 0.6, 1.4, 0.6);
    addBox(parts, 0x2f8f5b, CX + 5, base + 1.55, CZ - 4.5, 1.2, 0.3, 1.2);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'gantry', { x: CX, y: base, z: CZ - 12, text: 'ANCHOR TOW', color: 0xffd23f });
    props.add(this.group, 'neon', { x: CX + 6, y: base + 4.2, z: CZ - 5.8, text: 'TOW', color: 0xffd23f });
    props.add(this.group, 'cones', { x: CX - 8, y: base, z: CZ + 6, rotY: 0.4, color: 0xff7722 });
    props.add(this.group, 'crates', { x: CX + 8, y: base, z: CZ + 5, rotY: -0.2, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: CX - 9, y: base, z: CZ - 5, color: 0x2a6fd8 });
    props.add(this.group, 'lamp', { x: CX + 8, y: base, z: CZ - 6 });
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    const h = this.game.gfx.timeOfDay;
    if (h < OPEN || h >= CLOSE) { this.game.hud.toast('TOW YARD CLOSED', `Opens ${OPEN}:00 - closes ${CLOSE}:00`); return; }
    this.clearFleet();
    this.active = true;
    this.delivered = 0;
    this.timeLeft = TIME_LIMIT;
    this.hooked = null;
    this.tension = 0; this.slackT = 0; this.overT = 0;
    const towKind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    const stuckKind = 'hatchback-sports' in VEHICLE_SPECS ? 'hatchback-sports' : 'sedan';
    try {
      const t = this.game.spawnVehicle(towKind, new THREE.Vector3(CX - 3, this.gy(CX - 3, CZ) + 0.9, CZ + 1), Math.PI / 2, 0xffd23f);
      t.input.handbrake = true;
      this.tow = t;
      for (const [x, z, yaw] of STUCK_SPOTS) {
        const v = this.game.spawnVehicle(stuckKind, new THREE.Vector3(x, this.gy(x, z) + 0.9, z), yaw, 0x2a6fd8);
        v.input.handbrake = true;
        this.stuck.push({ v, x, z, done: false });
      }
    } catch { this.tow = null; this.stuck.length = 0; this.active = false; return; }
    this.game.bus.emit('mission', { kind: 'start', id: 'anchor-tow-buggy', text: 'Tow 4 buggies to the yard' });
    this.game.hud.toast('ANCHOR TOW', 'Hook a stuck buggy, then drag it home');
    this.refreshRings(true);
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.hooked = null;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'anchor-tow-buggy' });
    this.clearFleet();
    this.refreshRings(true);
  }

  private clearFleet() {
    if (this.tow && !this.tow.destroyed && this.game.player?.vehicle !== this.tow) {
      try { this.game.removeVehicle(this.tow); } catch { /* already gone */ }
    }
    this.tow = null;
    for (const s of this.stuck) {
      if (!s.v.destroyed && this.game.player?.vehicle !== s.v) {
        try { this.game.removeVehicle(s.v); } catch { /* already gone */ }
      }
    }
    this.stuck.length = 0;
    this.hooked = null;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private refreshRings(force = false) {
    if (!this.rings) return;
    let key = this.active ? 'a' : 'i';
    for (const s of this.stuck) key += s.done ? 'x' : (s.v ? `${Math.round(s.v.position.x)},${Math.round(s.v.position.z)}` : '?');
    if (this.hooked) key += `h${Math.round(this.hooked.v.position.x)},${Math.round(this.hooked.v.position.z)}`;
    if (!force && key === this.ringKey) return;
    this.ringKey = key;
    _m.makeTranslation(CX, this.gy(CX, CZ) + 0.15, CZ);
    this.rings.setMatrixAt(0, _m);
    this.rings.setColorAt(0, _c.setHex(this.active ? 0xffd23f : 0x8a8f96));
    for (let i = 0; i < 4; i++) {
      const s = this.stuck[i];
      if (s && !s.done) {
        _m.makeTranslation(s.v.position.x, s.v.position.y - 0.5, s.v.position.z);
        this.rings.setMatrixAt(i + 1, _m);
        this.rings.setColorAt(i + 1, _c.setHex(this.hooked === s ? 0xff4433 : 0x35e0ff));
      } else {
        _m.makeTranslation(CX, -100, CZ);
        this.rings.setMatrixAt(i + 1, _m);
      }
    }
    _m.makeTranslation(CX, -100, CZ);
    this.rings.setMatrixAt(5, _m);
    this.rings.count = 6;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    if (!this.active) {
      const p = this.game.player?.position;
      if (p && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
        (this.game as any).interact?.offer({
          id: 'anchor-tow-start', x: CX, y: 1, z: CZ, r: 12, priority: 4, vehicleOk: true,
          label: `Tow 4 buggies home - ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.timeLeft -= Math.min(dt, 0.05);
    if (this.timeLeft <= 0) {
      this.game.hud.toast('OUT OF TIME', `${this.delivered} of 4 buggies towed`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'anchor-tow-buggy' });
      this.stop();
      return;
    }
    // blip: hooked yard target, else nearest stuck buggy
    const target = this.hooked ? { x: CX, z: CZ } : this.nearestStuck();
    if (target) { this.blip.x = target.x; this.blip.z = target.z; this.game.frameBlips.push(this.blip); }
    // hook / unhook offer at the nearest stuck buggy (vehicleOk: drive the tow buggy up)
    const pv = this.game.player?.vehicle;
    if (pv && !this.hooked) {
      const s = this.nearestStuck();
      if (s && (pv.position.x - s.v.position.x) ** 2 + (pv.position.z - s.v.position.z) ** 2 < 81) {
        (this.game as any).interact?.offer({
          id: 'anchor-tow-hook', x: s.v.position.x, y: 1, z: s.v.position.z, r: 9, priority: 5, vehicleOk: true,
          label: `Hook buggy ${this.delivered + 1}/4 - drive away to tighten the rope`,
          act: () => this.hook(s),
        });
      }
    } else if (this.hooked && pv) {
      (this.game as any).interact?.offer({
        id: 'anchor-tow-unhook', x: this.hooked.v.position.x, y: 1, z: this.hooked.v.position.z, r: 9, priority: 5, vehicleOk: true,
        label: 'Unhook rope',
        act: () => this.unhook('Unhooked'),
      });
    }
    // 10 Hz tension check only in a tow
    this.checkAcc += dt;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      if (this.hooked) this.checkTension();
      else { this.tension = 0; this.slackT = 0; this.overT = 0; this.ropeWarn = false; this.wasWarn = false; }
    }
    // deliver: hooked buggy and tow vehicle both at the yard
    if (this.hooked && pv) {
      const b = this.hooked.v.position, t = pv.position;
      if ((b.x - CX) ** 2 + (b.z - CZ) ** 2 < 49 && (t.x - CX) ** 2 + (t.z - CZ) ** 2 < 144) {
        const s = this.hooked;
        s.done = true;
        this.hooked = null;
        this.delivered++;
        this.game.hud.toast(`BUGGY HOME ${this.delivered}/4`, this.delivered >= 4 ? 'Yard cleared' : 'Hook the next buggy');
        if (!s.v.destroyed && this.game.player?.vehicle !== s.v) { try { this.game.removeVehicle(s.v); } catch { /* gone */ } }
        if (this.delivered >= 4) {
          this.game.bus.emit('cash', { amount: PAY.big, reason: 'anchor tow' });
          this.game.bus.emit('mission', { kind: 'pass', id: 'anchor-tow-buggy' });
          this.game.hud.toast('TOW COMPLETE', `+${PAY.big} dollars`);
          this.stop();
          return;
        }
      }
    }
    const state = this.hooked ? (this.ropeWarn ? 'WARNING - ease back' : this.tension > 0.8 ? 'STRAIN - ease back' : this.tension > 0.15 ? 'TAUT - pulling' : 'SLACK - drive away') : 'Find a stuck buggy';
    this.setHud(`TOW ${this.delivered}/4 - ${Math.floor(Math.max(0, this.timeLeft) / 60)}:${String(Math.floor(Math.max(0, this.timeLeft) % 60)).padStart(2, '0')} left - ${state}`);
    this.refreshRings();
    this.updateRope();
  }

  private nearestStuck(): Stuck | null {
    const p = this.game.player?.position;
    if (!p) return null;
    let best: Stuck | null = null, bd = Infinity;
    for (const s of this.stuck) {
      if (s.done) continue;
      const d = (s.v.position.x - p.x) ** 2 + (s.v.position.z - p.z) ** 2;
      if (d < bd) { bd = d; best = s; }
    }
    return best;
  }

  private hook(s: Stuck) {
    if (this.hooked || s.done) return;
    this.hooked = s;
    this.slackT = 0; this.overT = 0; this.tension = 0; this.ropeWarn = false; this.wasWarn = false; this.bendPending = true;
    s.v.input.handbrake = false;
    this.game.hud.toast('ROPE HOOKED', 'Drive away to tighten - ease back before it snaps');
  }

  private unhook(reason: string) {
    if (!this.hooked) return;
    this.hooked.v.input.handbrake = true;
    this.hooked = null;
    this.slackT = 0; this.overT = 0;
    if (reason) this.game.hud.toast(reason, 'Hook it again when ready');
  }

  private checkTension() {
    const s = this.hooked;
    const pv = this.game.player?.vehicle;
    if (!s || !pv) return;
    const b = s.v.position, t = pv.position;
    const dist = Math.hypot(t.x - b.x, t.z - b.z);
    this.tension = Math.max(0, Math.min(1, (dist - ROPE) / (SNAP - ROPE)));
    // Rope face (10 Hz only): grey + drooped + thin when slack, bright orange-red + fat + stretched when taut.
    this.ropeWarn = this.overT >= 1.0 || dist >= SNAP - 2.5 || this.tension >= 0.93;
    if (this.ropeWarn) {
      this.warnTick++;
      this.ropeMat.color.setHex(this.warnTick % 2 === 0 ? 0xffffff : 0xff1100);
      if (!this.wasWarn) { this.wasWarn = true; (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5, position: b }); }
    } else {
      this.wasWarn = false;
      if (dist < ROPE) this.ropeMat.color.setHex(0x8f8f8f);
      else if (this.tension < 0.5) this.ropeMat.color.lerpColors(_colA.setHex(0xd8c9a0), _colB.setHex(0xffaa33), this.tension * 2);
      else this.ropeMat.color.lerpColors(_colA.setHex(0xffaa33), _colB.setHex(0xff2211), (this.tension - 0.5) * 2);
    }
    this.ropeSag = dist < ROPE ? Math.min(1.5, (1 - dist / ROPE) * 1.5) : Math.max(0, (0.25 - this.tension) * 2.4);
    this.ropeThick = 0.75 + this.tension * 1.1;
    this.ropeStretch = 1 + this.tension * 0.03;
    this.bendPending = true;
    if (dist < ROPE * 0.85) {
      this.slackT += 0.1;
      if (this.slackT >= 4) {
        this.slackT = 0;
        this.timeLeft = Math.max(1, this.timeLeft - 10);
        this.game.hud.toast('SLACK ROPE', '10 seconds lost - keep tension on');
      }
    } else this.slackT = 0;
    if (dist > ROPE * 1.35) {
      this.overT += 0.1;
      if (this.overT >= 1.5) {
        this.overT = 0;
        this.timeLeft = Math.max(1, this.timeLeft - 10);
        this.game.hud.toast('ROPE SNAPPED', '10 seconds lost - hook it again');
        this.unhook('');
      }
    } else this.overT = 0;
    if (dist > SNAP) {
      this.timeLeft = Math.max(1, this.timeLeft - 10);
      this.game.hud.toast('ROPE SNAPPED', '10 seconds lost - hook it again');
      this.unhook('');
    }
  }

  fixedUpdate(dt: number) {
    const s = this.hooked;
    const pv = this.game.player?.vehicle;
    if (!this.active || !s || !pv || s.v.destroyed || pv.destroyed) return;
    const c = s.v.position, t = pv.position;
    const dx = t.x - c.x, dy = t.y - c.y, dz = t.z - c.z;
    const len = Math.hypot(dx, dy, dz);
    if (len <= ROPE || len > SNAP) return; // slack rope pulls nothing; snapped handled at 10 Hz
    const cv = s.v.body.linvel(), vv = pv.body.linvel();
    const apart = ((vv.x - cv.x) * dx + (vv.y - cv.y) * dy + (vv.z - cv.z) * dz) / len;
    const j = Math.max(0, (len - ROPE) * 2600 + apart * 900) * dt / len;
    _pull.x = dx * j; _pull.y = dy * j; _pull.z = dz * j;
    s.v.body.applyImpulse(_pull, true);
    _pull.x = -dx * j; _pull.y = 0; _pull.z = -dz * j;
    pv.body.applyImpulse(_pull, true);
  }

  private updateRope() {
    const s = this.hooked;
    const pv = this.game.player?.vehicle;
    if (!s || !pv) {
      if (this.ropeShown) { this.ropeShown = false; this.rope.visible = false; }
      return;
    }
    const a = s.v.position, b = pv.position;
    _dir.set(b.x - a.x, 0, b.z - a.z);
    const len = _dir.length();
    if (len < 0.5) { this.rope.visible = false; this.ropeShown = false; return; }
    _dir.divideScalar(len);
    _q.setFromUnitVectors(_up, _dir.normalize());
    if (this.bendPending && this.ropeBase) {
      this.bendPending = false;
      _qInv.copy(_q).invert();
      _sag.set(0, -1, 0).applyQuaternion(_qInv);
      const pos = this.ropeGeo.attributes.position as THREE.BufferAttribute;
      const arr = pos.array, base = this.ropeBase, sag = this.ropeSag, th = this.ropeThick;
      for (let i = 0; i < arr.length; i += 3) {
        const t = base[i + 1] + 0.5, prof = 4 * t * (1 - t);
        arr[i] = base[i] * th + _sag.x * sag * prof;
        arr[i + 1] = base[i + 1] + _sag.y * sag * prof;
        arr[i + 2] = base[i + 2] * th + _sag.z * sag * prof;
      }
      pos.needsUpdate = true;
    }
    _mid.set((a.x + b.x) / 2, (a.y + b.y) / 2 + 0.55, (a.z + b.z) / 2);
    _m.compose(_mid, _q, _s.set(1, len * this.ropeStretch, 1));
    this.rope.matrixAutoUpdate = false;
    this.rope.matrix.copy(_m);
    this.rope.visible = true;
    this.ropeShown = true;
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, busy: this.active,
      delivered: this.delivered, hooked: !!this.hooked, tension: Math.round(this.tension * 100) / 100, warn: this.ropeWarn,
      timeLeft: Math.max(0, Math.round(this.timeLeft)), stuck: this.stuck.length,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearFleet();
    this.rings?.dispose();
    this.hud?.remove();
    this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.ropeMat?.dispose();
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    delete (this.game as any).anchorTowBuggy;
  }
}
