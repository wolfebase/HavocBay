import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

// The fun is: the jet is the aim - the sweep passes over each marker on its own rhythm, so you dry a marker
// only in the gap between sweeps. Drying while the jet is on the marker costs 10 seconds.
// Front at 152, -176, pavement north of street z = -164, ground y 0. Markers sit on an arc west of the
// nozzle, all north of z = -173 so no lane is blocked. Show spot 152,2,-149 -> 152,2,-176.
const CX = 152, CZ = -176;
const NEAR = 300;
const JET_LEN = 9;
const SWEEP_HALF = 0.38; // jet within this angle of a marker = on it (danger)
const SHIFT_SECS = 150;
const TARGET = 6;
const NOZZLE_X = CX - 0.9;
// Marker offsets on a 6.2 m arc west of the nozzle, angles PI+1.15 down to PI-0.30.
const MARKERS: ReadonlyArray<readonly [number, number]> = [
  [-2.53, -5.66], [-4.10, -4.66], [-5.29, -3.24], [-6.01, -1.53], [-6.19, 0.31], [-5.92, 1.83],
];
const COL_WET = 0x2a7fff, COL_GAP = 0x6ec8ff, COL_ON = 0xffa020, COL_DRY = 0x3cdc5a;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);
const _dir = new THREE.Vector3();
const _c = new THREE.Color();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.getAttribute('position').count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
function angDiff(a: number, b: number): number {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}

export class DowntownJetSweep implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private kitMat = mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.55 });
  private jetMat = mats.uniqueBasic({ color: 0x6ec8ff, transparent: true, opacity: 0.7, depthWrite: false });
  private lampMat = mats.unique({ color: 0x3a2400, emissive: 0xffa020, emissiveIntensity: 1.4 });
  private kitGeo: THREE.BufferGeometry | null = null;
  private jet: THREE.Mesh;
  private frontLamp: THREE.Mesh;
  private kit: THREE.Mesh | null = null;
  private markers!: InstBatch;
  private ring!: InstHandle;
  private hud: HTMLDivElement;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd98a', size: 9, job: true };
  private disposed = false;
  private active = false;
  private remain = 0;
  private elapsed = 0;
  private dried = 0;
  private done: boolean[] = MARKERS.map(() => false);
  private onJet: boolean[] = MARKERS.map(() => false);
  private jetAngle = Math.PI + 0.42;
  private checkAcc = 0;
  private lastGlow = -1;
  private lastSpeed = 0.9;

  constructor(private game: Game) {
    (game as any).downtownJetSweep = this;
    this.group.name = 'downtown-jet-sweep';
    this.game.gfx.scene.add(this.group);
    this.liveGroup.name = 'downtown-jet-sweep-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9b0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);

    this.buildKit();
    // At rest only the warm-white JET neon and the ring show. The other 5 props join the shift.
    props.add(this.group, 'neon', { x: 152, y: 4.2, z: CZ - 7.5, text: 'JET', color: 0xfff2d0 });
    props.add(this.liveGroup, 'lamp', { x: 154, z: CZ - 6 });
    props.add(this.liveGroup, 'floodlight', { x: 154.2, z: CZ - 10, rotY: -Math.PI / 2, color: 0xffd98a });
    props.add(this.liveGroup, 'sign', { x: 148.5, z: CZ - 8.5, rotY: 0.1, text: 'JET\nSWEEP', color: 0xffd98a });
    props.add(this.liveGroup, 'cones', { x: 149, z: CZ - 10.5, rotY: 0.2, color: 0xff7a1a });
    props.add(this.liveGroup, 'stall', { x: 146.5, z: CZ - 6, rotY: 0.25, text: 'JET DRY', color: 0xffd98a });

    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0xffd98a, owner: this.group });

    this.markers = inst.batch('disc', MARKERS.length, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(1.5, 1.5, 1.5) });
    for (let i = 0; i < MARKERS.length; i++) {
      _m.makeTranslation(CX + MARKERS[i][0], 0.06, CZ + MARKERS[i][1]);
      this.markers.setMatrixAt(i, _m);
      this.markers.setColorAt(i, _c.set(COL_WET));
    }
    this.markers.visible = false;

    this.jet = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.55, 1, 10, 1, true), this.jetMat);
    this.jet.visible = false;
    this.jet.castShadow = false;
    this.liveGroup.add(this.jet);
    this.frontLamp = new THREE.Mesh(new THREE.SphereGeometry(0.28, 12, 10), this.lampMat);
    this.frontLamp.visible = false;
    this.frontLamp.castShadow = false;
    this.liveGroup.add(this.frontLamp);
  }

  private buildKit() {
    // One merged mesh: steel jet frame, sweep rail, pivot column, nozzle and amber trim.
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(3.4, 0.35, 4.4), 0x454b52, CX, 0.18, CZ));
    parts.push(part(new THREE.BoxGeometry(3.55, 0.1, 4.55), 0xd98a1a, CX, 0.4, CZ));
    parts.push(part(new THREE.BoxGeometry(0.25, 2.4, 3.4), 0x22303a, CX + 0.9, 1.35, CZ));
    parts.push(part(new THREE.BoxGeometry(0.3, 0.18, 3.5), 0xd98a1a, CX + 0.9, 2.62, CZ));
    parts.push(part(new THREE.BoxGeometry(0.06, 1.2, 2.6), 0xfff2d0, CX - 0.55, 1.5, CZ));
    for (const s of [-1, 1]) {
      parts.push(part(new THREE.CylinderGeometry(0.14, 0.14, 2.6, 10), 0x7a8a94, CX - 1.2, 1.45, CZ + s * 1.6));
      parts.push(part(new THREE.BoxGeometry(0.34, 0.34, 0.34), 0x54626c, CX - 1.2, 0.2, CZ + s * 1.6));
    }
    parts.push(part(new THREE.BoxGeometry(0.3, 0.3, 3.6), 0x8fa4ae, CX - 1.2, 2.75, CZ));
    parts.push(part(new THREE.CylinderGeometry(0.09, 0.09, 4.2, 8), 0xd98a1a, CX - 1.2, 1.85, CZ, Math.PI / 2));
    parts.push(part(new THREE.CylinderGeometry(0.32, 0.32, 3.6, 10), 0x7a8a94, CX + 0.6, 0.55, CZ, Math.PI / 2));
    parts.push(part(new THREE.CylinderGeometry(0.46, 0.46, 0.22, 10), 0x54626c, CX + 0.6, 0.55, CZ - 1.7, Math.PI / 2));
    parts.push(part(new THREE.CylinderGeometry(0.46, 0.46, 0.22, 10), 0x54626c, CX + 0.6, 0.55, CZ + 1.7, Math.PI / 2));
    parts.push(part(new THREE.CylinderGeometry(0.24, 0.34, 1.6, 10), 0x8fa4ae, CX - 1.4, 1.05, CZ, 0, 0, Math.PI / 2));
    parts.push(part(new THREE.TorusGeometry(0.32, 0.07, 8, 16), 0xd98a1a, CX - 2.2, 1.05, CZ, 0, Math.PI / 2));
    parts.push(part(new THREE.CylinderGeometry(0.26, 0.3, 1.3, 10), 0xa83a2e, CX + 0.2, 1.15, CZ + 0.3, 0, 0, 0.9));
    parts.push(part(new THREE.TorusGeometry(0.34, 0.06, 8, 14), 0xc23a2a, CX + 0.55, 1.35, CZ, Math.PI / 2));
    parts.push(part(new THREE.TorusGeometry(0.35, 0.06, 8, 16), 0xd98a1a, CX + 0.6, 1.35, CZ - 1.2));
    parts.push(part(new THREE.BoxGeometry(0.5, 0.5, 0.5), 0x54626c, CX + 0.55, 1.0, CZ));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.kitGeo = geo;
    this.kit = new THREE.Mesh(geo, this.kitMat);
    this.kit.name = 'jet-sweep-frame';
    this.kit.castShadow = false;
    this.kit.receiveShadow = true;
    this.kit.visible = false;
    this.liveGroup.add(this.kit);
  }

  busy() { return this.active; }

  private setLive(v: boolean) {
    this.liveGroup.visible = v;
    if (this.kit) this.kit.visible = v;
    this.jet.visible = v;
    this.frontLamp.visible = v;
    this.markers.visible = v;
  }

  start() {
    if (this.disposed || this.active) return;
    if (!charge(this.game, PAY.petty, 'Downtown Jet Sweep')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed for the Sweep Gap shift`);
      return;
    }
    this.active = true;
    this.remain = SHIFT_SECS;
    this.elapsed = 0;
    this.dried = 0;
    this.done = MARKERS.map(() => false);
    this.onJet = MARKERS.map(() => false);
    this.checkAcc = 0;
    this.lastSpeed = (this.game as any).weather?.raining === true ? 1.15 : 0.9;
    for (let i = 0; i < MARKERS.length; i++) this.markers.setColorAt(i, _c.set(COL_WET));
    this.setLive(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-jet-sweep', text: 'Sweep Gap - dry markers only while the jet is off them' });
    this.game.hud.toast('SWEEP GAP!', `${TARGET} dried markers in ${SHIFT_SECS}s pays ${PAY.job} dollars - dry in the gaps`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.end(false); }

  private end(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.setLive(false);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'downtown-jet-sweep' });
    if (!ok) this.game.hud.toast('TIME UP', `Sweep Gap - ${this.dried}/${TARGET} dried`);
    this.setHud('');
  }

  private isOnJet(i: number): boolean {
    if (this.done[i]) return false;
    const dx = CX + MARKERS[i][0] - NOZZLE_X, dz = MARKERS[i][1];
    return Math.hypot(dx, dz) < JET_LEN + 1 && Math.abs(angDiff(Math.atan2(dz, dx), this.jetAngle)) < SWEEP_HALF;
  }

  private dryMarker(i: number) {
    if (!this.active || this.done[i]) return;
    if (this.isOnJet(i)) {
      this.remain = Math.max(0, this.remain - 10);
      this.game.hud.toast('JET HIT!', '-10 seconds - wait for the jet to sweep past this marker');
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX + MARKERS[i][0], 1, CZ + MARKERS[i][1]) });
      if (this.remain <= 0) this.end(false);
      return;
    }
    this.done[i] = true;
    this.dried++;
    this.markers.setColorAt(i, _c.set(COL_DRY));
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'downtown jet sweep marker dried' });
    this.game.hud.toast(`MARKER DRIED ${this.dried}/${TARGET}`, `+${PAY.petty} dollars - in the gap`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX + MARKERS[i][0], 1, CZ + MARKERS[i][1]) });
    if (this.dried >= TARGET) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'downtown jet sweep shift banked' });
      this.game.hud.toast('SHIFT BANKED!', `${TARGET} dried markers - +${PAY.job} dollars`);
      this.end(true);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    if (!this.active) {
      this.setHud('');
      const p = this.game.player.position;
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 20.25) {
        (this.game as any).interact?.offer({
          id: 'downtown-jet-sweep-start', x: CX, y: 1, z: CZ, r: 4.5, priority: 4,
          label: `Sweep Gap - ${PAY.petty} dollars, dry ${TARGET} markers in ${SHIFT_SECS}s`,
          act: () => this.start(),
        });
      }
      return;
    }

    this.elapsed += d;
    this.remain -= d;
    if (this.remain <= 0) { this.end(false); return; }
    const speed = (this.game as any).weather?.raining === true ? 1.15 : 0.9;
    this.lastSpeed = speed;
    this.jetAngle = Math.PI + 0.48 + Math.sin(this.elapsed * speed) * 0.88;

    const elev = 0.25;
    _dir.set(Math.cos(this.jetAngle) * Math.cos(elev), Math.sin(elev), Math.sin(this.jetAngle) * Math.cos(elev)).normalize();
    const len = JET_LEN + Math.sin(this.elapsed * 7) * 0.5;
    _q.setFromUnitVectors(_up, _dir);
    this.jet.position.set(NOZZLE_X + _dir.x * len * 0.5, 1.05 + _dir.y * len * 0.5, CZ + _dir.z * len * 0.5);
    this.jet.quaternion.copy(_q);
    this.jet.scale.set(1, len, 1);
    this.frontLamp.position.set(NOZZLE_X + _dir.x * (len + 0.2), 1.05 + _dir.y * (len + 0.2), CZ + _dir.z * (len + 0.2));
    const glow = 1.4 + Math.sin(this.elapsed * 6) * 0.8;
    if (Math.abs(glow - this.lastGlow) > 0.01) { this.lastGlow = glow; this.lampMat.emissiveIntensity = glow; }

    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      for (let i = 0; i < MARKERS.length; i++) {
        const on = this.isOnJet(i);
        if (on !== this.onJet[i]) {
          this.onJet[i] = on;
          if (!this.done[i]) this.markers.setColorAt(i, _c.set(on ? COL_ON : COL_GAP));
        }
      }
    }

    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 3600) this.setHud(`DRIED ${this.dried}/${TARGET} - ${Math.ceil(this.remain)}s left - dry in the gap`);
    else this.setHud('');

    if (!this.game.dead && !this.game.player.vehicle) {
      let best = -1, bestD = 3.2 * 3.2;
      for (let i = 0; i < MARKERS.length; i++) {
        if (this.done[i]) continue;
        const dd = (p.x - (CX + MARKERS[i][0])) ** 2 + (p.z - (CZ + MARKERS[i][1])) ** 2;
        if (dd < bestD) { bestD = dd; best = i; }
      }
      if (best >= 0) {
        const i = best;
        const on = this.onJet[i];
        (this.game as any).interact?.offer({
          id: `downtown-jet-sweep-${i}`, x: CX + MARKERS[i][0], y: 1, z: CZ + MARKERS[i][1], r: 3.2, priority: 5, hold: 1,
          label: on ? `Hold to dry marker ${this.dried + 1}/${TARGET} - JET IS ON IT, hit costs 10 seconds` : `Hold to dry marker ${this.dried + 1}/${TARGET} - in the gap! +${PAY.petty} dollars`,
          act: () => this.dryMarker(i),
        });
      }
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, dried: this.dried, remain: Math.max(0, Math.ceil(this.remain)), jetAngle: Number(this.jetAngle.toFixed(2)), jetSpeed: this.lastSpeed };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.kitGeo?.dispose();
    this.jet.geometry.dispose();
    this.frontLamp.geometry.dispose();
    this.jetMat.dispose();
    this.lampMat.dispose();
    this.markers?.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).downtownJetSweep;
  }
}
