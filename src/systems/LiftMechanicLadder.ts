import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

// S2932: 13 m west of street x=-82, so posts (CX +/- 3.1) and the pad
// (half-width 3.2) all stay clear of the driving lanes.
const CX = -95;
const Z0 = -225;
const SPACING = 11;
const COUNT = 5;
const PIVOT_Y = 3.4;
const RAISED = -1.55;
const SHIFT_S = 180;
const OPEN_H = 9;
const CLOSE_H = 17;
const NEAR = 300;
const CALM_DEG = 10;
const DROP_DEG = 25;
const COLORS = [0x2a6fd8, 0xd84a2a, 0x3fbf5a, 0xd8b42a, 0x8a4bd8];

interface Slot {
  z: number;
  pivot: THREE.Group;
  hang: THREE.Group;
  ax: number; az: number; vx: number; vz: number;
  phase: number; freq: number;
  done: boolean; lower: number; dropped: number;
}

const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

export class LiftMechanicLadder implements System {
  static anchor = { x: CX, z: -203, r: 140 };

  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private slots: Slot[] = [];
  private rings: InstBatch | null = null;
  private startRing: InstHandle | null = null;
  private signMat: THREE.MeshStandardMaterial | null = null;
  private carGeo: THREE.BufferGeometry | null = null;
  private armGeo: THREE.BufferGeometry | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: -203, color: '#ffd23f', size: 9 };
  private active = false;
  private timeLeft = 0;
  private worked = 0;
  private drops = 0;
  private acc = 0;
  private disposed = false;
  private modShopSeen = false;

  constructor(private game: Game) {
    (game as any).liftMechanicLadder = this;
    this.group.name = 'lift-mechanic-ladder';
    this.runGroup.name = 'lift-mechanic-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.buildBay();
    this.buildSlots();
    this.rings = inst.batch('ring', COUNT, { owner: this.group, color: 0xffd23f });
    this.refreshRings();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: -203, scale: 3.2, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      this.modShopSeen = !!(this.game.feature?.('ModShop') ?? (game as any).modShop);
      if (!Array.isArray((game as any).vehicles)) (game as any).vehicles = [];
    } catch { /* ModShop optional: local lift cars always work */ }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'lift', name: 'LIFT TECH', glyph: 'L', bg: '#8a6a1f',
        rows: () => [
          { t: 'Lift Mechanic Ladder', s: this.active ? `${this.worked}/5 worked - ${Math.max(0, Math.ceil(this.timeLeft))}s left` : `Open ${OPEN_H}:00-${CLOSE_H}:00`, c: '#ffd23f' },
          { t: 'Start a shift', s: `${PAY.petty} dollars per calm car, ${PAY.gig} dollars for all 5`, act: () => this.start() },
        ],
      });
    }
  }

  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private buildBay() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z);
      parts.push(g);
    };
    for (let i = 0; i <= COUNT; i++) {
      const z = Z0 - 4.5 + i * SPACING;
      box(0.4, 4.1, 0.4, CX - 2.4, 2.05, z);
      box(0.4, 4.1, 0.4, CX + 2.4, 2.05, z);
    }
    box(5.4, 0.35, 0.35, CX, 4.05, Z0 - 4.5);
    box(5.4, 0.35, 0.35, CX, 4.05, Z0 + COUNT * SPACING + 4.5);
    box(5.4, 0.3, 0.3, CX, 3.75, -203);
    box(6.2, 0.15, 0.15, CX, 0.6, -181);
    for (let i = 0; i < COUNT; i++) {
      const z = Z0 + i * SPACING;
      box(1.1, 0.5, 1.1, CX, PIVOT_Y + 0.25, z);
      box(0.5, 0.9, 0.5, CX - 3.1, 0.45, z + 2.6);
      box(0.5, 0.9, 0.5, CX + 3.1, 0.45, z - 2.6);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x4a5a66, roughness: 0.45, metalness: 0.65 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    // Stays on the pavement (no slab): two posts carrying the sign, and a
    // toolbox. The frame and hanging cars above are run only.
    const postParts: THREE.BufferGeometry[] = [];
    for (const px of [CX - 2.4, CX + 2.4]) {
      const g = new THREE.BoxGeometry(0.14, 1.6, 0.14).toNonIndexed();
      g.translate(px, 0.8, -203); postParts.push(g);
    }
    const postGeo = mergeGeometries(postParts, false);
    postParts.forEach((g) => g.dispose());
    if (postGeo) {
      const postMesh = new THREE.Mesh(postGeo, mats.std({ color: 0x4a5a66, roughness: 0.45, metalness: 0.65 }));
      postMesh.castShadow = false; postMesh.receiveShadow = true;
      postMesh.matrixAutoUpdate = false; postMesh.updateMatrix();
      this.group.add(postMesh);
    }
    const stayParts: THREE.BufferGeometry[] = [];
    const tb = new THREE.BoxGeometry(0.9, 0.45, 0.45).toNonIndexed();
    tb.translate(CX - 4.5, 0.23, -197); stayParts.push(tb);
    const tbTop = new THREE.BoxGeometry(0.95, 0.08, 0.5).toNonIndexed();
    tbTop.translate(CX - 4.5, 0.49, -197); stayParts.push(tbTop);
    const stayGeo = mergeGeometries(stayParts, false);
    stayParts.forEach((g) => g.dispose());
    if (stayGeo) {
      const stayMesh = new THREE.Mesh(stayGeo, mats.std({ color: 0xb03a2e, roughness: 0.6 }));
      stayMesh.castShadow = false; stayMesh.receiveShadow = true;
      stayMesh.matrixAutoUpdate = false; stayMesh.updateMatrix();
      this.group.add(stayMesh);
    }
    const signGeo = new THREE.BoxGeometry(5.2, 1.1, 0.25);
    this.signMat = mats.unique({ color: 0x1a1408, emissive: 0xffd23f, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(signGeo, this.signMat);
    sign.position.set(CX, 2.2, -203);
    sign.castShadow = false;
    sign.userData.hero = true;
    this.group.add(sign);
  }

  private makeCarGeo(): THREE.BufferGeometry | null {
    if (this.carGeo) return this.carGeo;
    const body = new THREE.BoxGeometry(1.8, 0.55, 4.1).toNonIndexed();
    body.translate(0, 0.55, 0);
    const cabin = new THREE.BoxGeometry(1.55, 0.55, 2.0).toNonIndexed();
    cabin.translate(0, 1.05, -0.25);
    const wheel = new THREE.CylinderGeometry(0.34, 0.34, 0.22, 10).toNonIndexed();
    wheel.rotateZ(Math.PI / 2);
    const wheels: THREE.BufferGeometry[] = [];
    for (const [wx, wz] of [[-0.85, 1.35], [0.85, 1.35], [-0.85, -1.35], [0.85, -1.35]] as const) {
      const w = wheel.clone();
      w.translate(wx, 0.34, wz);
      wheels.push(w);
    }
    const g = mergeGeometries([body, cabin, ...wheels], false);
    wheels.forEach((w) => w.dispose());
    if (g) this.carGeo = g;
    return g;
  }

  private makeArmGeo(): THREE.BufferGeometry | null {
    if (this.armGeo) return this.armGeo;
    const parts: THREE.BufferGeometry[] = [];
    for (const sx of [-0.95, 0.95]) {
      const g = new THREE.BoxGeometry(0.14, 3.7, 0.14).toNonIndexed();
      g.translate(sx, -1.85, 0);
      parts.push(g);
    }
    const cross = new THREE.BoxGeometry(2.05, 0.14, 0.14).toNonIndexed();
    cross.translate(0, -3.4, 0);
    parts.push(cross);
    const g = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (g) this.armGeo = g;
    return g;
  }

  private buildSlots() {
    const carGeo = this.makeCarGeo();
    const armGeo = this.makeArmGeo();
    if (!carGeo || !armGeo) return;
    for (let i = 0; i < COUNT; i++) {
      const z = Z0 + i * SPACING;
      const pivot = new THREE.Group();
      pivot.position.set(CX, PIVOT_Y, z);
      pivot.userData.noBatch = true;
      const arms = new THREE.Mesh(armGeo, mats.std({ color: 0xd8a020, roughness: 0.35, metalness: 0.7 }));
      arms.castShadow = false;
      pivot.add(arms);
      const hang = new THREE.Group();
      hang.position.y = RAISED;
      const car = new THREE.Mesh(carGeo, mats.std({ color: COLORS[i % COLORS.length], roughness: 0.3, metalness: 0.55 }));
      car.castShadow = false;
      car.userData.hero = true;
      hang.add(car);
      pivot.add(hang);
      this.runGroup.add(pivot);
      this.slots.push({
        z, pivot, hang,
        ax: 0.1 * (i % 2 ? 1 : -1), az: 0.08 * (i % 3 - 1), vx: 0, vz: 0,
        phase: i * 1.37, freq: 1.15 + i * 0.11,
        done: false, lower: 0, dropped: 0,
      });
    }
  }

  start() {
    if (this.active || this.disposed) return;
    if (!this.openHours()) {
      this.game.hud.toast('LIFT SHOP CLOSED', `Opens ${OPEN_H}:00 - closes ${CLOSE_H}:00`);
      return;
    }
    this.active = true;
    this.runGroup.visible = true;
    this.resetSlots();
    this.timeLeft = SHIFT_S;
    this.worked = 0;
    this.drops = 0;
    this.acc = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'lift-mechanic-ladder', text: 'Work 5 swinging lift cars - only while each is under 10 degrees' });
    this.game.hud.toast('LIFT SHIFT', `5 cars in ${SHIFT_S}s - stand by a car to calm its swing, then tap Work`);
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    this.resetSlots();
    this.setHud('');
  }

  busy(): boolean { return this.active; }

  private resetSlots() {
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      s.done = false; s.lower = 0; s.dropped = 0;
      s.ax = 0.12 * (i % 2 ? 1 : -1); s.az = 0.08 * (i % 3 - 1); s.vx = 0; s.vz = 0;
      s.hang.position.y = RAISED;
    }
    this.refreshRings();
  }

  private current(): Slot | null {
    for (const s of this.slots) if (!s.done) return s;
    return null;
  }

  private swayDeg(s: Slot): number {
    return Math.max(Math.abs(s.ax), Math.abs(s.az)) * 180 / Math.PI;
  }

  private work(s: Slot) {
    if (!this.active || s.done) return;
    const deg = this.swayDeg(s);
    if (deg >= CALM_DEG) {
      this.game.hud.toast('TOO SWINGY', `Car ${this.worked + 1} is at ${Math.round(deg)} degrees - wait for under ${CALM_DEG}`);
      return;
    }
    s.done = true;
    s.vx = 0; s.vz = 0; s.ax *= 0.2; s.az *= 0.2;
    this.worked++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'lift mechanic - calm car worked' });
    this.game.hud.toast(`CAR ${this.worked}/5 WORKED`, `+${PAY.petty} dollars - calm at ${Math.round(deg)} degrees`);
    this.playCue();
    this.refreshRings();
    if (this.worked >= COUNT) this.endShift(true);
  }

  private endShift(success: boolean) {
    if (!this.active) return;
    this.active = false;
    if (success) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'lift mechanic - all five calm' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'lift-mechanic-ladder' });
      this.game.hud.toast('ALL FIVE CALM!', `Gig bonus +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'lift-mechanic-ladder' });
      this.game.hud.toast('SHIFT OVER', `Worked ${this.worked}/5 before the clock ran out`);
    }
    this.playCue();
    this.runGroup.visible = false;
    this.resetSlots();
    this.setHud('');
  }

  private playCue() {
    try {
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: _v.set(CX, 1, -203) });
    } catch { /* audio optional */ }
  }

  private refreshRings() {
    if (!this.rings) return;
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      const cur = this.active && this.current() === s;
      this.rings.setMatrixAt(i, _m.makeTranslation(CX, 0.07, s.z));
      this.rings.setColorAt(i, _c.setHex(s.done ? 0x3cdc5a : cur ? 0xffd23f : 0x8899aa));
      this.rings.handles[i]?.setVisible(this.active);
    }
  }

  private tick() {
    if (!this.active) return;
    this.timeLeft -= 1;
    if (this.timeLeft <= 0) { this.endShift(false); return; }
    for (const s of this.slots) {
      if (s.done) continue;
      if (this.swayDeg(s) > DROP_DEG) {
        s.dropped++;
        this.drops++;
        this.timeLeft = Math.max(1, this.timeLeft - 10);
        s.ax = 0.12 * (s.ax >= 0 ? 1 : -1); s.az = 0.06; s.vx = 0; s.vz = 0;
        this.game.hud.toast('CAR DROPPED!', `Over ${DROP_DEG} degrees - cost 10 seconds`);
        this.playCue();
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z + 203;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const open = this.openHours();
    if (this.signMat) this.signMat.emissiveIntensity = open || this.active ? 1.3 : 0.3;
    if (this.startRing) this.startRing.setVisible(!this.active && open);
    const p = this.game.player.position;
    const steer = this.game.input?.axis?.('KeyA', 'KeyD') ?? 0;
    for (const s of this.slots) {
      if (!this.active) break; // hidden: no sway work until a shift starts
      if (s.done) {
        if (s.lower < 1) {
          s.lower = Math.min(1, s.lower + d * 0.5);
          s.hang.position.y = RAISED - s.lower * 1.55;
        }
        continue;
      }
      const nearSlot = (p.x - CX) ** 2 + (p.z - s.z) ** 2 < 36;
      const damp = nearSlot ? 1.5 : 0.35;
      const exc = this.active ? (nearSlot ? 0.7 : 1.7) : 0.5;
      const drive = exc * Math.sin(this.game.time * s.freq * 2 + s.phase);
      s.vx += (-9 * Math.sin(s.ax) - damp * s.vx + drive + steer * (nearSlot ? 1.1 : 0)) * d;
      s.vz += (-9 * Math.sin(s.az) - damp * s.vz + drive * 0.6) * d;
      s.ax = Math.max(-0.6, Math.min(0.6, s.ax + s.vx * d));
      s.az = Math.max(-0.6, Math.min(0.6, s.az + s.vz * d));
      s.pivot.rotation.x = s.ax;
      s.pivot.rotation.z = s.az;
    }
    const cur = this.current();
    if (this.active && cur) {
      this.blip.x = CX; this.blip.z = cur.z;
      this.game.frameBlips.push(this.blip);
      this.setHud(`LIFT ${this.worked}/5 - ${Math.max(0, Math.ceil(this.timeLeft))}s - next car ${Math.round(this.swayDeg(cur))} degrees (work under ${CALM_DEG})`);
      this.acc += d;
      if (this.acc >= 1) { this.acc -= 1; this.tick(); }
    } else if (open) {
      this.blip.x = CX; this.blip.z = -203;
      this.game.frameBlips.push(this.blip);
      this.setHud('');
    } else {
      this.setHud('');
    }
    const interact = (this.game as any).interact;
    if (!interact || typeof interact.offer !== 'function' || this.game.dead || this.game.player.vehicle) return;
    if (!this.active) {
      if (open && (p.x - CX) ** 2 + (p.z + 203) ** 2 < 36) {
        interact.offer({
          id: 'lift-start', x: CX, y: 1, z: -203, r: 5, priority: 3,
          label: `Start lift shift - 5 cars, ${PAY.petty} dollars each`,
          act: () => this.start(),
        });
      }
      return;
    }
    if (cur && (p.x - CX) ** 2 + (p.z - cur.z) ** 2 < 25) {
      const deg = this.swayDeg(cur);
      interact.offer({
        id: 'lift-work', x: CX, y: 1, z: cur.z, r: 4.5, priority: 4,
        label: deg < CALM_DEG ? `Work car ${this.worked + 1} - calm ${Math.round(deg)} degrees, ${PAY.petty} dollars` : `Car ${this.worked + 1} swinging ${Math.round(deg)} degrees - wait under ${CALM_DEG}`,
        act: () => this.work(cur),
      });
    }
  }

  debug() {
    const cur = this.current();
    return {
      active: this.active,
      visible: this.group.visible,
      worked: this.worked,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      drops: this.drops,
      cars: this.slots.length,
      open: this.openHours(),
      modShopSeen: this.modShopSeen,
      currentSway: cur ? Math.round(this.swayDeg(cur)) : 0,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.rings?.dispose();
    this.rings = null;
    this.startRing?.remove();
    this.startRing = null;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry !== this.carGeo && m.geometry !== this.armGeo) m.geometry.dispose();
    });
    this.carGeo?.dispose();
    this.armGeo?.dispose();
    this.carGeo = null; this.armGeo = null;
    this.signMat?.dispose();
    this.signMat = null;
    delete (this.game as any).liftMechanicLadder;
  }
}
