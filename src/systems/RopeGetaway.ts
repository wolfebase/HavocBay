import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 1076, CZ = -782;
const NEAR = 300;
const ROPE = 10;          // metres of slack before the rope pulls
const SNAP = 22;          // past this the rope parts
const TIME_LIMIT = 240;   // 4 minutes
const OPEN = 9, CLOSE = 18;
const RINGS: ReadonlyArray<readonly [number, number]> = [
  [CX + 30, CZ - 25], [CX + 58, CZ + 2], [CX + 38, CZ + 30], [CX - 2, CZ + 28],
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _pull = { x: 0, y: 0, z: 0 };
const _mid = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();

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

export class RopeGetaway implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private rings: InstBatch;
  private rope: THREE.Mesh;
  private ropeMat: THREE.MeshBasicMaterial;
  private ropeGeo = new THREE.CylinderGeometry(0.05, 0.05, 1, 6);
  private myGeos: THREE.BufferGeometry[] = [];
  private propGroups: THREE.Object3D[] = [];
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private active = false;
  private tow: Vehicle | null = null;
  private stolen: Vehicle | null = null;
  private hooked = false;
  private ringIdx = 0;
  private timeLeft = 0;
  private tension = 0;      // 0 slack .. 1 about to snap
  private overT = 0;
  private checkAcc = 0;
  private copAcc = 0;
  private snapped = false;
  private ropeShown = false;
  private ringKey = '';

  constructor(private game: Game) {
    (game as any).ropeGetaway = this;
    this.group.name = 'rope-getaway';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.build();
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(3.2, 3.2, 3.2), color: 0xffd23f });
    this.ropeMat = mats.uniqueBasic({ color: 0xd8c9a0 });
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
  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 15;
  }

  private build() {
    const base = this.gy(CX, CZ);
    const parts: THREE.BufferGeometry[] = [];
    addBox(parts, 0x6e5a40, CX - 8, base + 0.12, CZ, 26, 0.24, 16);          // dirt pad
    addBox(parts, 0x3a3d42, CX - 22, base + 0.7, CZ + 6, 0.6, 1.4, 0.6);     // winch post
    addBox(parts, 0x8c9096, CX - 22, base + 1.55, CZ + 6, 1.2, 0.3, 1.2);     // drum
    addBox(parts, 0xd8322a, CX - 22, base + 1.75, CZ + 6, 0.5, 0.15, 0.5);
    addBox(parts, 0x2f8f5b, CX + 12, base + 0.7, CZ + 6, 0.6, 1.4, 0.6);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.p('gantry', { x: CX, y: base, z: CZ - 14, text: 'ROPE GETAWAY', color: 0xffd23f });
    this.p('neon', { x: CX + 6, y: base + 4.2, z: CZ - 8, text: 'GETAWAY', color: 0xffd23f });
    this.p('stall', { x: CX - 14, y: base, z: CZ + 8, rotY: 0.3, text: 'TOW CREW', color: 0xff7722 });
    this.p('cones', { x: CX - 18, y: base, z: CZ - 6, rotY: 0.4, color: 0xff7722 });
    this.p('crates', { x: CX + 16, y: base, z: CZ + 6, rotY: -0.2, color: 0x8a6a40 });
    this.p('barrels', { x: CX - 20, y: base, z: CZ - 4, color: 0x2a6fd8 });
    this.p('lamp', { x: CX + 8, y: base, z: CZ - 6 });
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    const h = this.game.gfx.timeOfDay;
    if (h < OPEN || h >= CLOSE) { this.game.hud.toast('ROPE YARD CLOSED', `Opens ${OPEN}:00 - closes ${CLOSE}:00`); return; }
    if (!charge(this.game, PAY.petty, 'rope getaway entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return;
    }
    this.clearFleet();
    this.active = true;
    this.ringIdx = 0; this.timeLeft = TIME_LIMIT;
    this.tension = 0; this.overT = 0; this.checkAcc = 0; this.copAcc = 0; this.snapped = false;
    const towKind = 'truck' in VEHICLE_SPECS ? 'truck' : 'van';
    const stolenKind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'hatchback-sports';
    try {
      this.tow = this.game.spawnVehicle(towKind, new THREE.Vector3(CX - 14, this.gy(CX - 14, CZ) + 0.9, CZ), Math.PI / 2, 0xffd23f);
      this.tow.input.handbrake = true;
      this.stolen = this.game.spawnVehicle(stolenKind, new THREE.Vector3(CX, this.gy(CX, CZ) + 0.9, CZ), Math.PI / 2, 0xd8322a);
      this.stolen.input.handbrake = true;
      this.hooked = true;
    } catch { this.clearFleet(); this.active = false; return; }
    this.game.bus.emit('mission', { kind: 'start', id: 'rope-getaway', text: 'Tow the stolen car through 4 rings' });
    this.game.hud.toast('ROPE HOOKED', 'Drive away to tighten - ease back before it snaps');
    this.refreshRings(true);
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.hooked = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'rope-getaway' });
    this.clearFleet();
    this.refreshRings(true);
    this.rope.visible = false; this.ropeShown = false;
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    const pay = ok ? (this.snapped ? PAY.gig : PAY.score) : 0;
    if (ok) {
      this.game.bus.emit('cash', { amount: pay, reason: 'rope getaway' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'rope-getaway' });
      this.game.hud.toast(this.snapped ? 'GETAWAY DONE' : 'CLEAN GETAWAY', `4 rings - +${pay} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'rope-getaway' });
      this.game.hud.toast('OUT OF TIME', `${this.ringIdx} of 4 rings towed`);
    }
    this.stop();
  }

  private clearFleet(force = false) {
    if (force && this.game.player?.vehicle && (this.game.player.vehicle === this.tow || this.game.player.vehicle === this.stolen)) {
      try { this.game.player.exit(); } catch { /* already out */ }
    }
    for (const v of [this.tow, this.stolen]) {
      if (v && !v.destroyed && this.game.player?.vehicle !== v) {
        try { this.game.removeVehicle(v); } catch { /* already gone */ }
      }
    }
    this.tow = null; this.stolen = null; this.hooked = false;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private refreshRings(force = false) {
    const key = `${this.active ? 'a' : 'i'}:${this.ringIdx}:${this.snapped ? 1 : 0}`;
    if (!force && key === this.ringKey) return;
    this.ringKey = key;
    for (let i = 0; i < 4; i++) {
      const [x, z] = RINGS[i];
      _m.makeTranslation(x, this.gy(x, z) + 0.15, z);
      this.rings.setMatrixAt(i, _m);
      const col = !this.active ? 0x8a8f96 : i < this.ringIdx ? 0x3cdc5a : i === this.ringIdx ? 0xffd23f : 0x35e0ff;
      this.rings.setColorAt(i, _c.setHex(col));
    }
    this.rings.count = 4;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    if (!this.active) {
      const p = this.game.player?.position;
      if (p && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
        (this.game as any).interact?.offer({
          id: 'rope-getaway-start', x: CX, y: 1, z: CZ, r: 12, priority: 4, vehicleOk: true,
          label: `Tow the stolen car - ${PAY.petty} dollars in, 4 rings pays ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.timeLeft -= Math.min(dt, 0.05);
    if (this.timeLeft <= 0) { this.finish(false); return; }
    if (!this.tow || !this.stolen || this.tow.destroyed || this.stolen.destroyed) { this.stop(); return; }

    const target = RINGS[this.ringIdx];
    if (target) {
      this.blip.x = target[0]; this.blip.z = target[1];
      this.game.frameBlips.push(this.blip);
    }
    // re-hook offer after a snap
    if (!this.hooked) {
      const pv = this.game.player?.vehicle;
      if (pv && (pv.position.x - this.stolen.position.x) ** 2 + (pv.position.z - this.stolen.position.z) ** 2 < 81) {
        (this.game as any).interact?.offer({
          id: 'rope-getaway-hook', x: this.stolen.position.x, y: 1, z: this.stolen.position.z, r: 9, priority: 5, vehicleOk: true,
          label: 'Re-hook the rope - drive away to tighten',
          act: () => this.hook(),
        });
      }
    }
    // 10 Hz tension + cop sighting only in a run
    this.checkAcc += dt;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      if (this.hooked) this.checkTension();
      else { this.tension = 0; this.overT = 0; }
      this.checkCops();
    }
    // stolen car through the next ring
    if (this.hooked && this.ringIdx < 4) {
      const s = this.stolen.position, t = RINGS[this.ringIdx];
      if ((s.x - t[0]) ** 2 + (s.z - t[1]) ** 2 < 16) {
        this.ringIdx++;
        this.game.hud.toast(`RING ${this.ringIdx}/4`, this.ringIdx >= 4 ? 'All rings towed' : 'Next ring ahead');
        if (this.ringIdx >= 4) { this.finish(true); return; }
        this.refreshRings();
      }
    }
    const state = !this.hooked ? 'Rope snapped - re-hook it'
      : this.tension > 0.8 ? 'STRAIN - ease back' : this.tension > 0.15 ? 'TAUT - pulling' : 'SLACK - drive away';
    this.setHud(`TOW ${this.ringIdx}/4 - ${Math.floor(Math.max(0, this.timeLeft) / 60)}:${String(Math.floor(Math.max(0, this.timeLeft) % 60)).padStart(2, '0')} left - ${state}`);
    this.updateRope();
  }

  private hook() {
    if (!this.stolen || this.hooked || !this.active) return;
    this.hooked = true; this.overT = 0; this.tension = 0;
    this.stolen.input.handbrake = false;
    this.game.hud.toast('ROPE RE-HOOKED', 'Drive away to tighten - ease back before it snaps');
  }

  private checkTension() {
    const t = this.tow, s = this.stolen;
    if (!t || !s || t.destroyed || s.destroyed) return;
    const dist = Math.hypot(t.position.x - s.position.x, t.position.z - s.position.z);
    this.tension = Math.max(0, Math.min(1, (dist - ROPE) / (SNAP - ROPE)));
    if (dist > ROPE * 1.45) {
      this.overT += 0.1;
      if (this.overT >= 1.2) { this.snap(); return; }
    } else this.overT = 0;
    if (dist > SNAP) this.snap();
  }

  private snap() {
    if (!this.hooked) return;
    this.hooked = false; this.overT = 0; this.tension = 0; this.snapped = true;
    if (this.stolen) this.stolen.input.handbrake = true;
    const lost = takeUpTo(this.game, PAY.petty, 'rope snapped');
    this.game.hud.toast('ROPE SNAPPED', lost > 0 ? `${lost} dollars lost - re-hook it` : 'Re-hook the rope');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/snap_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private checkCops() {
    if (!this.hooked || !this.stolen) return;
    this.copAcc -= 0.1;
    if (this.copAcc > 0) return;
    const units = (this.game as any).wanted?.units;
    if (!Array.isArray(units)) return;
    const s = this.stolen.position;
    for (const u of units) {
      const c = u?.car;
      if (!c || c.destroyed) continue;
      const dx = c.position.x - s.x, dz = c.position.z - s.z;
      if (dx * dx + dz * dz < 35 * 35) {
        this.copAcc = 5;
        try { this.game.wanted.addHeat(20); } catch { /* wanted optional */ }
        this.game.hud.toast('COP SPOTTED THE TOW', '+20 heat - keep the rope moving');
        return;
      }
    }
  }

  fixedUpdate(dt: number) {
    if (this.disposed) return;
    const t = this.tow, s = this.stolen;
    if (!this.active || !this.hooked || !t || !s || t.destroyed || s.destroyed) return;
    const c = s.position, p = t.position;
    const dx = p.x - c.x, dy = p.y - c.y, dz = p.z - c.z;
    const len = Math.hypot(dx, dy, dz);
    if (len <= ROPE || len > SNAP) return; // slack pulls nothing; snapped handled at 10 Hz
    const cv = s.body.linvel(), vv = t.body.linvel();
    const apart = ((vv.x - cv.x) * dx + (vv.y - cv.y) * dy + (vv.z - cv.z) * dz) / len;
    const j = Math.max(0, (len - ROPE) * 2600 + apart * 900) * dt / len;
    _pull.x = dx * j; _pull.y = dy * j; _pull.z = dz * j;
    s.body.applyImpulse(_pull, true);
    _pull.x = -dx * j; _pull.y = 0; _pull.z = -dz * j;
    t.body.applyImpulse(_pull, true);
  }

  private updateRope() {
    const t = this.tow, s = this.stolen;
    if (!this.hooked || !t || !s || t.destroyed || s.destroyed) {
      if (this.ropeShown) { this.ropeShown = false; this.rope.visible = false; }
      return;
    }
    const a = s.position, b = t.position;
    _mid.set((a.x + b.x) / 2, Math.max(a.y, b.y) + 0.6, (a.z + b.z) / 2);
    _dir.set(b.x - a.x, 0, b.z - a.z);
    const len = _dir.length();
    if (len < 0.5) { this.rope.visible = false; this.ropeShown = false; return; }
    _dir.divideScalar(len);
    _q.setFromUnitVectors(_up, _dir);
    _m.compose(_mid, _q, _s.set(1, len, 1));
    this.rope.matrixAutoUpdate = false;
    this.rope.matrix.copy(_m);
    this.rope.visible = true;
    this.ropeShown = true;
    const band = this.tension > 0.8 ? 0xff4433 : this.tension > 0.15 ? 0x3cdc5a : 0xd8c9a0;
    if (this.ropeMat.color.getHex() !== band) this.ropeMat.color.setHex(band);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, busy: this.active,
      rings: this.ringIdx, hooked: this.hooked, snapped: this.snapped,
      tension: Math.round(this.tension * 100) / 100, timeLeft: Math.max(0, Math.round(this.timeLeft)),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearFleet(true);
    try { this.rings?.dispose(); } catch { /* already disposed */ }
    this.hud?.remove();
    this.hud = null;
    this.rope.visible = false;
    this.game.gfx.scene.remove(this.group);
    this.freePropGeos();
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.ropeMat.dispose();
    delete (this.game as any).ropeGetaway;
  }
}
