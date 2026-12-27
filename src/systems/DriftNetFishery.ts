import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

/**
 * Drift Net Fishery - Isla Fortuna west shore. The fun is a net that fishes while you do nothing:
 * drop it, the current carries the school through it, and haul only while the school is inside the
 * ring. The School Haul: haul while the school glints in the centre (dist < GLINT_R) and it pays
 * double; hauling in the dark (outside the ring) costs 10 s. Four full nets in 5 minutes pays PAY.gig.
 * The hero boat sits weathered on a wooden slipway on the shore dock; the net works the water east of it.
 */
const CX = -560, CZ = 1633;
const HOME_X = -548, HOME_Z = 1633;
const BOARD_X = -552, BOARD_Z = 1756; // dry net board south of the working water (ground from city.heightAt), 85 m the other way from (-590, 1712)
const NEAR = 400;
const OPEN_H = 8, CLOSE_H = 18;
const SHIFT_S = 300, NEED = 4, NET_R = 7, GLINT_R = 4, ESCAPE_R = 14, PENALTY_S = 10, DRIFT_MAX = 40;
const SLIP_Y = 0.4;
const _col = new THREE.Color();
const _m = new THREE.Matrix4();

function part(geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3); _col.setHex(color);
  for (let i = 0; i < n; i++) { arr[i * 3] = _col.r; arr[i * 3 + 1] = _col.g; arr[i * 3 + 2] = _col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class DriftNetFishery implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group(); // rest front only: NET sign + one 3 m ring on the dry board
  private run = new THREE.Group(); // dock, boat and net gear: visible only while a shift is live
  private boardRing!: InstHandle;
  private ownGeos: THREE.BufferGeometry[] = [];
  private net!: THREE.Mesh;
  private netMat = mats.uniqueBasic({ color: 0x9fd8ff, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false });
  private school!: THREE.Mesh;
  private lampHead!: THREE.Mesh;
  private glintMat = mats.unique({ color: 0xffd27a, emissive: 0xffb347, emissiveIntensity: 0.4, roughness: 0.4 });
  private netRing!: InstHandle;
  private schoolRing!: InstHandle;
  private floats: InstHandle[] = [];
  private blip: Blip = { x: CX, z: CZ + 12, color: '#35e0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private stallX = BOARD_X;
  private stallZ = BOARD_Z;
  private netX = HOME_X;
  private netZ = HOME_Z;
  private schoolX = HOME_X;
  private schoolZ = HOME_Z;
  private waterY = -0.6;
  private curX = 0.55;
  private curZ = 0.83;
  private curSpeed = 2.0;
  private shift = false;
  private drifting = false;
  private fulls = 0;
  private timeLeft = SHIFT_S;
  private driftT = 0;
  private passed = false;
  private acc = 0;
  private pulse = 0;

  constructor(private game: Game) {
    (game as any).driftNetFishery = this;
    this.group.name = 'drift-net-fishery';
    this.run.name = 'drift-net-fishery-run';
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.run);
    this.run.visible = false;
    this.buildRest();
    this.buildShore();
    this.buildNet();
    this.buildSchool();
    this.netRing = inst.add('ring', { x: HOME_X, y: 0.1, z: HOME_Z, scale: NET_R, color: 0xffd23f, owner: this.run, visible: false });
    this.schoolRing = inst.add('ring', { x: HOME_X, y: 0.1, z: HOME_Z, scale: GLINT_R, color: 0xffb347, owner: this.run, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { /* hud missing */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'driftnet', name: 'DRIFT NET', glyph: 'N', bg: '#0e6e8a',
        rows: () => [
          { t: 'Drift Net Fishery', s: this.drifting ? (this.isGlint() ? 'SCHOOL HAUL - tap to haul, double pay' : 'Net drifting - haul while the ring is green') : this.shift ? `${this.fulls}/${NEED} full nets, ${Math.ceil(this.timeLeft)}s left` : `${OPEN_H}:00-${CLOSE_H}:00, ${NEED} nets pays ${PAY.gig} dollars`, c: '#9fe8ff' },
          { t: this.shift ? 'Drop / haul the net' : 'Start a shift', s: this.shift ? 'Tap at the dock or net' : `${NEED} nets in 5 minutes`, act: () => { if (this.shift) this.toggleNet(); else this.startShift(true); } },
        ],
      });
    } catch { /* no phone */ }
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.6;
  }

  private buildRest() {
    // At rest only: one NET sign and one ring of at most 3 m on the dry board.
    props.add(this.group, 'sign', { x: this.stallX, y: this.ground(this.stallX, this.stallZ), z: this.stallZ, text: 'NET', color: 0x35e0ff });
    this.boardRing = inst.add('ring', { x: this.stallX, y: this.ground(this.stallX, this.stallZ) + 0.1, z: this.stallZ, scale: 1.5, color: 0x35e0ff, owner: this.group }); // 3 m ring
  }

  private waterAt(x: number, z: number): number {
    try { const y = this.game.city?.waterLevel?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* fallback */ }
    return -0.6;
  }

  private addMerged(parts: THREE.BufferGeometry[], rx = 0.85): void {
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.ownGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: rx, metalness: 0.2 }));
    mesh.receiveShadow = true; mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.run.add(mesh);
  }

  /** Dock platform, slipway ramp, hero boat, coiled net, catch crates, lamp post - one merged mesh, 3 tones of teal/rust/wood. */
  private buildShore() {
    this.waterY = this.waterAt(HOME_X, HOME_Z);
    const P: THREE.BufferGeometry[] = [];
    // Dock platform (top y = SLIP_Y) and posts
    P.push(part(new THREE.BoxGeometry(18, 0.5, 28), 0x8a6a40, CX, SLIP_Y - 0.25, CZ + 6));
    P.push(part(new THREE.BoxGeometry(17, 0.18, 27), 0x9a7a4e, CX, SLIP_Y + 0.09, CZ + 6));
    for (let i = 0; i < 4; i++) for (const sx of [-8, 8]) P.push(part(new THREE.BoxGeometry(0.35, 1.6, 0.35), 0x5a4a33, CX + sx, -0.4, CZ - 7 + i * 9));
    // Slipway: two rails sloping down to the water, keel cradle under the boat
    P.push(part(new THREE.BoxGeometry(0.35, 0.3, 14), 0x6b4f30, CX - 1.35, 0.1, CZ - 1, -0.22));
    P.push(part(new THREE.BoxGeometry(0.35, 0.3, 14), 0x6b4f30, CX + 1.35, 0.1, CZ - 1, -0.22));
    for (let i = 0; i < 5; i++) P.push(part(new THREE.BoxGeometry(3.1, 0.16, 0.55), 0x7d5f38, CX, 0.5 - i * 0.16, CZ + 5 - i * 2.6, -0.22));
    P.push(part(new THREE.BoxGeometry(0.5, 0.6, 8.5), 0x5a4630, CX, 0.55, CZ + 3.5));
    P.push(part(new THREE.BoxGeometry(0.5, 0.6, 8.5), 0x5a4630, CX + 2.3, 0.55, CZ + 3.5));
    P.push(part(new THREE.BoxGeometry(0.5, 0.6, 8.5), 0x5a4630, CX - 2.3, 0.55, CZ + 3.5));
    // Weathered teal hull, rusted gunwale, bow angled up, deck, cabin, mast
    P.push(part(new THREE.BoxGeometry(2.6, 0.85, 8.6), 0x1f6f8a, CX, 1.15, CZ + 3.6));
    P.push(part(new THREE.BoxGeometry(2.9, 0.28, 8.9), 0x9a4a26, CX, 1.62, CZ + 3.6)); // rusted gunwale
    P.push(part(new THREE.BoxGeometry(2.0, 0.7, 2.4), 0x1f6f8a, CX, 1.35, CZ - 3.1, 0, 0, -0.28)); // bow, raked
    P.push(part(new THREE.BoxGeometry(2.3, 0.14, 7.6), 0x8a5a3a, CX, 1.7, CZ + 3.6)); // deck
    P.push(part(new THREE.BoxGeometry(1.9, 0.9, 2.2), 0x2e4a55, CX, 2.15, CZ + 5.4)); // cabin
    P.push(part(new THREE.BoxGeometry(2.0, 0.12, 2.3), 0x9a4a26, CX, 2.65, CZ + 5.4)); // cabin roof trim
    P.push(part(new THREE.BoxGeometry(2.1, 0.5, 2.2), 0x6a8a95, CX, 2.0, CZ + 1.2)); // fore hatch
    P.push(part(new THREE.CylinderGeometry(0.07, 0.07, 3.8, 6), 0x6a6f75, CX + 0.7, 3.6, CZ + 2.0));
    P.push(part(new THREE.BoxGeometry(1.6, 0.1, 0.9), 0x35e0ff, CX + 0.7, 5.5, CZ + 2.0)); // flag
    P.push(part(new THREE.CylinderGeometry(0.38, 0.45, 0.7, 8), 0x33373c, CX, 1.0, CZ + 7.8)); // stern exhaust
    // Coiled drift net on the aft deck: three rust-dark rings
    for (let i = 0; i < 3; i++) P.push(part(new THREE.TorusGeometry(0.55 - i * 0.08, 0.09, 6, 14), 0x7a6a4a, CX - 0.6, 1.85 + i * 0.16, CZ + 6.6));
    // Two crates of catch on the shore, beside the stall
    P.push(part(new THREE.BoxGeometry(1.2, 0.8, 0.9), 0x8a5a3a, CX + 4.2, SLIP_Y + 0.4, CZ + 14.6, 0, 0.25));
    P.push(part(new THREE.BoxGeometry(1.2, 0.3, 0.9), 0xb8d8e8, CX + 4.2, SLIP_Y + 0.95, CZ + 14.6, 0, 0.25)); // silver catch
    P.push(part(new THREE.BoxGeometry(1.1, 0.7, 0.85), 0x6b4a2e, CX + 5.6, SLIP_Y + 0.35, CZ + 13.4, 0, -0.35));
    P.push(part(new THREE.BoxGeometry(1.1, 0.25, 0.85), 0x9fd8e8, CX + 5.6, SLIP_Y + 0.82, CZ + 13.4, 0, -0.35));
    // Slipway lamp post (head is the separate glintMat mesh below)
    P.push(part(new THREE.CylinderGeometry(0.09, 0.12, 3.6, 8), 0x3a4046, CX - 7.5, SLIP_Y + 1.8, CZ + 10));
    P.push(part(new THREE.BoxGeometry(0.7, 0.12, 0.7), 0x3a4046, CX - 7.5, SLIP_Y + 3.55, CZ + 10));
    this.addMerged(P);
    const headGeo = new THREE.SphereGeometry(0.28, 10, 8);
    this.ownGeos.push(headGeo);
    this.lampHead = new THREE.Mesh(headGeo, this.glintMat);
    this.lampHead.position.set(CX - 7.5, SLIP_Y + 3.85, CZ + 10);
    this.lampHead.castShadow = false;
    this.run.add(this.lampHead);
    // 6 PropKit props: stall, lamp, floodlight, barrel, neon DRIFT, desk
    props.add(this.run, 'stall', { x: this.stallX, y: SLIP_Y, z: this.stallZ, rotY: Math.PI, text: 'DRIFT NET', color: 0x1f8fb8 });
    props.add(this.run, 'lamp', { x: CX + 5, y: SLIP_Y, z: CZ + 10, rotY: Math.PI, color: 0xffd98a });
    props.add(this.run, 'floodlight', { x: CX - 6.5, y: SLIP_Y, z: CZ + 14, rotY: 0.3, color: 0xffd98a });
    props.add(this.run, 'barrels', { x: CX + 4.5, y: SLIP_Y, z: CZ + 15.5, rotY: 0.2, color: 0xd8542a });
    props.add(this.run, 'neon', { x: CX - 3.5, y: SLIP_Y + 3.6, z: CZ + 11, rotY: Math.PI, text: 'DRIFT', color: 0x35e0ff });
    props.add(this.run, 'desk', { x: CX + 5.5, y: SLIP_Y, z: CZ + 8, rotY: -0.4, text: 'HAUL' });
  }

  private buildNet() {
    const geo = new THREE.PlaneGeometry(NET_R * 2, NET_R * 2, 7, 7);
    geo.rotateX(-Math.PI / 2);
    this.ownGeos.push(geo);
    this.net = new THREE.Mesh(geo, this.netMat);
    this.net.visible = false; this.net.position.set(HOME_X, this.waterY + 0.15, HOME_Z);
    this.run.add(this.net);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      this.floats.push(inst.add('sphere', { x: HOME_X + Math.cos(a) * NET_R, y: this.waterY + 0.3, z: HOME_Z + Math.sin(a) * NET_R, scale: 0.28, color: 0xffd23f, owner: this.run, visible: false }));
    }
  }

  private buildSchool() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 24; i++) {
      const a = i * 2.39996, r = (i % 6) * 0.45;
      parts.push(new THREE.SphereGeometry(0.32, 8, 6).translate(Math.cos(a) * r, Math.sin(i * 1.7) * 0.12, Math.sin(a) * r));
    }
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.ownGeos.push(geo);
    this.school = new THREE.Mesh(geo, this.glintMat);
    this.school.visible = false; this.school.position.set(HOME_X, this.waterY + 0.25, HOME_Z);
    this.run.add(this.school);
  }

  private isGlint(): boolean { return this.drifting && Math.hypot(this.schoolX - this.netX, this.schoolZ - this.netZ) <= GLINT_R; }
  private isInside(): boolean { return this.drifting && Math.hypot(this.schoolX - this.netX, this.schoolZ - this.netZ) <= NET_R; }
  private openHours(): boolean { const h = this.game.gfx?.timeOfDay ?? 12; return h >= OPEN_H && h < CLOSE_H; }

  start() { this.startShift(true); }
  stop() {
    if (!this.shift && !this.drifting) return;
    this.shift = false; this.drifting = false; this.net.visible = false; this.school.visible = false;
    this.run.visible = false; // dock and net gear disappear when the shift ends
    this.netRing.setVisible(false); this.schoolRing.setVisible(false); this.setHud(''); this.updateFloats(false);
  }
  busy(): boolean { return this.shift || this.drifting; }

  private startShift(force = false) {
    if (this.shift) return;
    if (!force && !this.openHours()) { this.game.hud?.toast?.('DRIFT NET CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.shift = true; this.fulls = 0; this.timeLeft = SHIFT_S;
    this.run.visible = true; // dock and net gear appear only while a shift is live
    this.game.bus.emit('mission', { kind: 'start', id: 'drift-net-fishery', text: `Haul ${NEED} full nets in ${SHIFT_S / 60} minutes` });
    this.game.hud?.toast?.('DRIFT SHIFT ON', `${NEED} full nets, ${SHIFT_S / 60} minutes - haul while the school glints`);
  }

  private dropNet() {
    if (!this.shift || this.drifting) return;
    this.refreshCurrent();
    this.netX = HOME_X; this.netZ = HOME_Z;
    const lane = (Math.random() - 0.5) * 6;
    this.schoolX = this.netX - this.curX * 15 - this.curZ * lane;
    this.schoolZ = this.netZ - this.curZ * 15 + this.curX * lane;
    this.drifting = true; this.driftT = 0; this.passed = false;
    this.net.visible = true; this.school.visible = true; this.schoolRing.setVisible(true);
    this.updateFloats(true);
    this.game.hud?.toast?.('NET DRIFTING', 'Hands off - haul while the school glints in the centre');
  }

  private haul() {
    if (!this.drifting) return;
    const end = () => { this.drifting = false; this.net.visible = false; this.school.visible = false; this.netRing.setVisible(false); this.schoolRing.setVisible(false); this.updateFloats(false); };
    if (this.isGlint()) {
      end(); this.fulls++;
      this.game.bus.emit('cash', { amount: PAY.petty * 2, reason: 'school haul - double' });
      this.game.hud?.toast?.('SCHOOL HAUL!', `Glint! Double pay - +${PAY.petty * 2} dollars (${this.fulls}/${NEED})`);
      if (this.fulls >= NEED) this.finishShift(true);
    } else if (this.isInside()) {
      end(); this.fulls++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'full drift net' });
      this.game.hud?.toast?.('FULL NET!', `${this.fulls}/${NEED} hauled - +${PAY.petty} dollars`);
      if (this.fulls >= NEED) this.finishShift(true);
    } else {
      end(); this.timeLeft = Math.max(0, this.timeLeft - PENALTY_S);
      this.game.hud?.toast?.('DARK HAUL', `No glint in the net - -${PENALTY_S}s`);
    }
  }

  private toggleNet() { if (this.drifting) this.haul(); else this.dropNet(); }

  private finishShift(ok: boolean) {
    const was = this.shift; this.shift = false; this.drifting = false;
    this.run.visible = false; // dock and net gear disappear when the shift ends
    this.net.visible = false; this.school.visible = false; this.netRing.setVisible(false); this.schoolRing.setVisible(false); this.updateFloats(false);
    if (!was) return;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'drift net fishery gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'drift-net-fishery', text: `${NEED} full nets - +${PAY.gig} dollars` });
      this.game.hud?.toast?.('GIG BANKED!', `+${PAY.gig} dollars - ${NEED} full nets`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'drift-net-fishery', text: `${this.fulls}/${NEED} full nets - time ran out` });
      this.game.hud?.toast?.('TIME UP', `${this.fulls}/${NEED} full nets - no gig payout`);
    }
    this.setHud('');
  }

  private updateFloats(on: boolean) { for (const f of this.floats) f.setVisible(on); }

  private refreshCurrent() {
    const w = (this.game as any).weather;
    const wind = w?.wind;
    if (wind && typeof wind.x === 'number' && typeof wind.z === 'number') {
      const m = Math.hypot(wind.x, wind.z);
      if (m > 0.1) {
        this.curX = 0.6 * 0.55 + 0.4 * (wind.x / m); this.curZ = 0.6 * 0.83 + 0.4 * (wind.z / m);
        const n = Math.hypot(this.curX, this.curZ); this.curX /= n; this.curZ /= n;
      }
    }
    this.curSpeed = 2.0;
    const rain = w?.raining === true || w?.name === 'rain' || w?.name === 'storm' || (typeof w?.cur?.rain === 'number' && w.cur.rain > 0.3);
    if (rain) this.curSpeed *= 0.9;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx?.camera.position;
    if (!cam) return;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    this.run.visible = (this.shift || this.drifting) && near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    this.pulse += d;
    const glint = this.isGlint();
    this.glintMat.emissiveIntensity = glint ? 2.4 + Math.sin(this.pulse * 10) * 0.6 : 0.35 + Math.sin(this.pulse * 1.5) * 0.15;
    this.acc += d;
    if (this.acc >= 1) { this.acc = 0; this.refreshCurrent(); const wy = this.waterAt(HOME_X, HOME_Z); if (wy !== this.waterY) this.waterY = wy; }
    if (this.shift && !this.drifting && this.timeLeft > 0) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.finishShift(false); }
    }
    if (this.drifting) {
      this.driftT += d;
      this.netX += this.curX * 0.7 * d; this.netZ += this.curZ * 0.7 * d;
      this.schoolX += this.curX * this.curSpeed * d; this.schoolZ += this.curZ * this.curSpeed * d;
      const along = (this.schoolX - this.netX) * this.curX + (this.schoolZ - this.netZ) * this.curZ;
      if (along > 0) this.passed = true;
      const dist = Math.hypot(this.schoolX - this.netX, this.schoolZ - this.netZ);
      if ((dist > ESCAPE_R && this.passed) || this.driftT > DRIFT_MAX) {
        this.drifting = false; this.net.visible = false; this.school.visible = false; this.netRing.setVisible(false); this.schoolRing.setVisible(false); this.updateFloats(false);
        this.game.hud?.toast?.('SCHOOL SLIPPED AWAY', 'Drop the net again when ready');
      } else {
        this.netRing.setVisible(true);
        this.netRing.setColor(glint ? 0x3cdc5a : dist <= NET_R ? 0xffd23f : this.passed ? 0xff5544 : 0xffd23f);
        this.netRing.set(this.netX, this.waterY + 0.15, this.netZ, NET_R + Math.sin(this.pulse * 4) * 0.25);
        this.schoolRing.setColor(glint ? 0x3cdc5a : 0xffb347);
        this.schoolRing.set(this.schoolX, this.waterY + 0.15, this.schoolZ, GLINT_R + (glint ? Math.sin(this.pulse * 8) * 0.3 : 0));
        this.net.position.set(this.netX, this.waterY + 0.15, this.netZ);
        this.school.position.set(this.schoolX, this.waterY + 0.25 + Math.sin(this.pulse * 3) * 0.08, this.schoolZ);
        const s = glint ? 1.25 + Math.sin(this.pulse * 8) * 0.08 : 1;
        this.school.scale.set(s, s, s);
        for (let i = 0; i < this.floats.length; i++) { const a = (i / 8) * Math.PI * 2; this.floats[i].set(this.netX + Math.cos(a) * NET_R, this.waterY + 0.3, this.netZ + Math.sin(a) * NET_R, 0.28); }
      }
    } else {
      this.netRing.setVisible(false); // at rest only the board ring shows, not the 7 m net ring
    }
    this.game.frameBlips.push(this.blip);
    if (this.drifting) { this.blip.x = this.netX; this.blip.z = this.netZ; this.blip.color = glint ? '#3cdc5a' : '#ffd23f'; }
    else { this.blip.x = this.stallX; this.blip.z = this.stallZ; this.blip.color = '#35e0ff'; }
    const p = this.game.player;
    if (p && !this.game.dead) {
      const px = p.position.x, pz = p.position.z;
      const nearDock = (px - this.stallX) ** 2 + (pz - this.stallZ) ** 2 < 81;
      if (this.drifting) {
        if ((px - this.netX) ** 2 + (pz - this.netZ) ** 2 < 144 || nearDock)
          (this.game as any).interact?.offer({ id: 'drift-net-haul', x: this.netX, y: this.waterY + 1, z: this.netZ, r: 12, priority: 4, vehicleOk: true, label: glint ? 'SCHOOL HAUL - haul now, double pay' : 'Haul the net', act: () => this.haul() });
      } else if (this.shift) {
        if (nearDock) (this.game as any).interact?.offer({ id: 'drift-net-drop', x: this.stallX, y: this.ground(this.stallX, this.stallZ) + 1, z: this.stallZ, r: 9, priority: 4, vehicleOk: true, label: 'Drop the drift net', act: () => this.dropNet() });
      } else if (nearDock) {
        (this.game as any).interact?.offer({ id: 'drift-net-start', x: this.stallX, y: this.ground(this.stallX, this.stallZ) + 1, z: this.stallZ, r: 9, priority: 4, vehicleOk: true, label: this.openHours() ? `Start drift shift - ${NEED} nets pays ${PAY.gig} dollars` : `Drift net opens ${OPEN_H}:00`, act: () => this.startShift() });
      }
    }
    if (this.drifting) {
      const dist = Math.hypot(this.schoolX - this.netX, this.schoolZ - this.netZ);
      this.setHud(glint ? `SCHOOL HAUL NOW - double pay ${this.fulls + 1}/${NEED} - ${Math.ceil(this.timeLeft)}s` : dist <= NET_R ? `INSIDE - haul ${this.fulls + 1}/${NEED} - ${Math.ceil(this.timeLeft)}s` : this.passed ? `TOO LATE - ${this.fulls}/${NEED} - ${Math.ceil(this.timeLeft)}s` : `DRIFTING - wait for the glint - ${this.fulls}/${NEED} - ${Math.ceil(this.timeLeft)}s`);
    } else if (this.shift) this.setHud(`DRIFT NET ${this.fulls}/${NEED} - drop the net - ${Math.ceil(this.timeLeft)}s left`);
    else if (p && (p.position.x - this.stallX) ** 2 + (p.position.z - this.stallZ) ** 2 < 900) this.setHud(this.openHours() ? `DRIFT NET - drop, drift, haul the glint - ${NEED} nets pays ${PAY.gig} dollars` : `DRIFT NET opens ${OPEN_H}:00`);
    else this.setHud('');
  }

  debug() {
    return { active: this.shift || this.drifting, visible: this.group.visible, shift: this.shift, drifting: this.drifting, glint: this.isGlint(), fulls: this.fulls, need: NEED, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), netX: this.netX, netZ: this.netZ, schoolDist: this.drifting ? Math.hypot(this.schoolX - this.netX, this.schoolZ - this.netZ) : -1, x: CX, z: CZ };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.run);
    for (const g of this.ownGeos) g.dispose();
    this.ownGeos.length = 0;
    this.netMat.dispose(); this.glintMat.dispose();
    for (const f of this.floats) f.remove();
    this.boardRing?.remove();
    this.netRing.remove(); this.schoolRing.remove();
    this.hud?.remove(); this.setHud('');
    delete (this.game as any).driftNetFishery;
  }
}
