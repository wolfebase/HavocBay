/**
 * S4295 - Sunset Sand Yacht Start, the flag rebuild. The flag is the start:
 * it whips in the breeze for 2.5 s, then hangs slack for 3.5 s. Tap the
 * offer to start only while the flag whips for a clean start; a slack-flag
 * start costs 10 s. Pay PAY.petty to open a 150 s start; six clean starts
 * bank PAY.job. Yachts run east on the sand, no lanes. One offer at the ring
 * does both jobs, so phones tap it.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = 580, CZ = 560, GY = -0.2;
const NEAR = 300;
const GATE_Z = 554;
const START_TIME = 150, JOIN_CD = 1.2;
const NEED = 6;
const WHIP_LEN = 2.5, SLACK_LEN = 3.5; // flag cycle: whip, then hang slack
const SAIL_DIST = 7, SAIL_TIME = 1.3, TOW_BACK = 5;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(hex);
  const n = g.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

interface Yacht { group: THREE.Group; x: number; z: number; state: number; t: number; }

export class SunsetSandYachtStart implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private run = new THREE.Group(); // front, gate, flag, lamp and yachts: only while a start runs
  private yachts: Yacht[] = [];
  private flagPivot = new THREE.Group();
  private flagGeo: THREE.PlaneGeometry | null = null;
  private flagBase: Float32Array | null = null;
  private flagPhase = 0;
  private whipLevel = 0;
  private lampMat = mats.unique({ color: 0x141414, roughness: 0.35, metalness: 0.8, emissive: 0xff5a3d, emissiveIntensity: 0.6 });
  private ring: ReturnType<typeof inst.add> | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private left = 0;
  private joinCd = 0;
  private clean = 0;
  private early = 0;
  private whipping = false;
  private wasWhipping = false;
  private flagTime = 0;
  private blip = { x: CX, z: GATE_Z, color: '#ff5a3d', size: 10 };

  constructor(private game: Game) {
    (game as any).sunsetSandYachtStart = this;
    this.group.name = 'sunset-sand-yacht-start';
    this.run.name = 'sunset-sand-yacht-start-live';
    this.run.visible = false;
    game.gfx.scene.add(this.group);
    this.group.add(this.run);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    // Six PropKit props only: the turquoise YACHT sign on the coral front,
    // plus a start stall, lamp, floodlight, cones and barrier while live.
    // At rest: only the YACHT sign and one ring of at most 3 m at CX, CZ.
    props.add(this.group, 'neon', { x: CX, y: GY + 2.2, z: 562.2, rotY: Math.PI, text: 'YACHT', color: 0x2fd8ff });
    props.add(this.run, 'stall', { x: 590, y: GY, z: 566, rotY: -0.4, text: 'START', color: 0xff7a63 });
    props.add(this.run, 'lamp', { x: 568, y: GY, z: 564, color: 0xffd98a });
    props.add(this.run, 'floodlight', { x: 592, y: GY, z: 561, color: 0x2fd8ff });
    props.add(this.run, 'cones', { x: 572, y: GY, z: 546, color: 0xff7a2a });
    props.add(this.run, 'barrier', { x: 594, y: GY, z: 566, rotY: -0.4, color: 0xff7a63 });

    // One merged mesh: coral start front, gate rail across the start line,
    // turquoise trim and the flat start line itself on the dry sand.
    const parts: THREE.BufferGeometry[] = [];
    const base = new THREE.BoxGeometry(28, 0.6, 4.5); parts.push(tint(base, 0xd8c9a8).translate(CX, GY + 0.3, 567.2));
    const wall = new THREE.BoxGeometry(28, 3.2, 0.8); parts.push(tint(wall, 0xff7a63).translate(CX, GY + 2.2, 568.6));
    const trim = new THREE.BoxGeometry(28, 0.35, 0.9); parts.push(tint(trim, 0x2fd8c8).translate(CX, GY + 4.0, 568.6));
    const step = new THREE.BoxGeometry(10, 0.3, 1.6); parts.push(tint(step, 0xe8dcc0).translate(CX, GY + 0.15, 564.6));
    for (const dx of [-13, 13]) {
      const pil = new THREE.BoxGeometry(1.2, 4.2, 1.1); parts.push(tint(pil, 0xd94f3d).translate(CX + dx, GY + 2.1, 568.6));
    }
    for (const dx of [-12, 12]) {
      const post = new THREE.BoxGeometry(0.8, 6.2, 0.8); parts.push(tint(post, 0x2a2f38).translate(CX + dx, GY + 3.1, GATE_Z));
      const foot = new THREE.BoxGeometry(1.6, 0.4, 1.6); parts.push(tint(foot, 0xff7a63).translate(CX + dx, GY + 0.2, GATE_Z));
    }
    const beam = new THREE.BoxGeometry(25.6, 0.9, 0.8); parts.push(tint(beam, 0x2a2f38).translate(CX, GY + 6.1, GATE_Z));
    const stripe = new THREE.BoxGeometry(25.6, 0.3, 0.85); parts.push(tint(stripe, 0x2fd8c8).translate(CX, GY + 5.55, GATE_Z));
    const line = new THREE.BoxGeometry(28, 0.06, 1.0); parts.push(tint(line, 0x2fd8c8).translate(CX, GY + 0.03, GATE_Z));
    const gateGeo = mergeGeometries(parts, false);
    if (gateGeo) {
      const gate = new THREE.Mesh(gateGeo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 }));
      gate.receiveShadow = true; gate.castShadow = false; gate.matrixAutoUpdate = false; gate.updateMatrix();
      this.run.add(gate);
    }

    // Gate lamp under the rail, pulsing on the one unique emissive material.
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.4, 0.3), this.lampMat);
    lamp.position.set(CX, GY + 5.15, GATE_Z);
    lamp.castShadow = false;
    this.run.add(lamp);

    // Whipping gate flag on the left gate post: a segmented plane whose
    // vertices ripple while it whips and sag when it hangs slack.
    this.flagGeo = new THREE.PlaneGeometry(2.6, 1.3, 12, 6);
    this.flagGeo.translate(1.3, -0.65, 0);
    const flagPos = this.flagGeo.getAttribute('position');
    this.flagBase = new Float32Array(flagPos.array);
    const flag = new THREE.Mesh(this.flagGeo, mats.std({ color: 0xff7a63, roughness: 0.7, side: THREE.DoubleSide }));
    flag.castShadow = false;
    this.flagPivot.add(flag);
    this.flagPivot.position.set(CX - 12, GY + 6.1, GATE_Z);
    this.run.add(this.flagPivot);

    // Three sand yachts, one merged vertex-coloured mesh each.
    const cols = [0xff4a3d, 0x35c8ff, 0xffd23f];
    for (let i = 0; i < 3; i++) {
      const x = 572 + i * 8, z = 554;
      const p: THREE.BufferGeometry[] = [];
      const hull = new THREE.BoxGeometry(2.6, 0.35, 1.1); p.push(tint(hull, 0x2a2f38).translate(x, GY + 0.35, z));
      const deck = new THREE.BoxGeometry(1.6, 0.14, 0.9); p.push(tint(deck, 0xd8d0c0).translate(x - 0.2, GY + 0.6, z));
      const mast = new THREE.CylinderGeometry(0.05, 0.07, 3.2, 8); p.push(tint(mast, 0x9aa0a8).translate(x - 0.7, GY + 2.2, z));
      const sail = new THREE.PlaneGeometry(1.9, 2.6); p.push(tint(sail, cols[i]).translate(x + 0.25, GY + 2.3, z));
      const tail = new THREE.BoxGeometry(0.9, 0.12, 0.5); p.push(tint(tail, 0x3d3d44).translate(x - 1.7, GY + 0.3, z));
      const wheel = new THREE.CylinderGeometry(0.32, 0.32, 0.18, 10).rotateZ(Math.PI / 2);
      p.push(tint(wheel, 0x111111).translate(x - 0.2, GY + 0.32, z + 0.55));
      const geo = mergeGeometries(p, false);
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.4, side: THREE.DoubleSide }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      const grp = new THREE.Group();
      grp.add(mesh);
      this.run.add(grp);
      this.yachts.push({ group: grp, x, z, state: 0, t: 0 });
    }

    this.ring = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ, scale: 3, color: 0x2fd8ff, owner: this.group });

  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      const car = this.game.spawnVehicle('sedan', new THREE.Vector3(594, 0.9, 545), Math.PI / 2, 0x2fd8c8);
      car.input.handbrake = true; car.input.throttle = 0; car.input.steer = 0;
      this.car = car;
    } catch { this.car = null; }
  }

  private dropCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  start() { /* the flag start opens only from the ring offer, for PAY.petty */ }
  stop() { this.end(); }
  busy(): boolean { return this.live; }

  private begin() {
    if (!charge(this.game, PAY.petty, 'sunset sand yacht flag start')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to open the flag start`);
      return;
    }
    this.live = true;
    this.left = START_TIME;
    this.joinCd = 0;
    this.clean = 0;
    this.early = 0;
    this.flagTime = 0;
    this.whipping = false;
    this.wasWhipping = false;
    this.whipLevel = 0;
    for (const y of this.yachts) { y.state = 0; y.t = 0; y.group.position.set(0, 0, 0); }
    this.run.visible = true;
    this.spawnCar();
    this.game.hud.toast('FLAG START OPEN!', `Start only while the flag whips - 6 clean starts bank ${PAY.job} dollars`);
  }

  private end() {
    if (!this.live) return;
    this.live = false;
    this.run.visible = false;
    this.dropCar();
    for (const y of this.yachts) { y.state = 0; y.t = 0; y.group.position.set(0, 0, 0); }
    this.setHud('');
  }

  private launch() {
    if (!this.live || this.joinCd > 0) return;
    this.joinCd = JOIN_CD;
    if (!this.whipping) {
      this.early++;
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('SLACK FLAG!', 'The flag is hanging - start on the whip. 10 s off the start');
      if (this.left <= 0) { this.end(); return; }
      return;
    }
    const y = this.yachts.find((v) => v.state === 0);
    if (!y) { this.game.hud.toast('YACHTS OUT', 'A yacht is still running - wait for one to tow back'); return; }
    y.state = 1; y.t = 0;
    this.clean++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'sunset sand yacht flag launch' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.5, position: new THREE.Vector3(y.x, 1, y.z) });
    if (this.clean >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'sunset sand yacht six flag starts' });
      this.game.hud.toast('START BANKED!', `Six clean flag starts - +${PAY.job} dollars`);
      this.end();
      return;
    }
    this.game.hud.toast('CLEAN START!', `On the whip - +${PAY.petty} dollars, ${this.clean}/${NEED}`);
  }

  private animateFlag(d: number) {
    const geo = this.flagGeo, base = this.flagBase;
    if (!geo || !base) return;
    this.whipLevel += ((this.whipping ? 1 : 0) - this.whipLevel) * Math.min(1, d * 3);
    this.flagPhase += d * (2 + 13 * this.whipLevel);
    let wind = 1;
    const w = (this.game as any).weather?.wind;
    if (w && typeof w.x === 'number') wind = Math.min(1.4, Math.max(0.8, 0.85 + Math.hypot(w.x, w.z || 0) * 0.05));
    const amp = (0.03 + 0.34 * this.whipLevel) * wind;
    const pos = geo.getAttribute('position');
    const arr = pos.array as Float32Array;
    const sag = (1 - this.whipLevel) * 0.28;
    for (let i = 0; i < pos.count; i++) {
      const u = base[i * 3] / 2.6;
      arr[i * 3 + 1] = base[i * 3 + 1] - sag * u * u;
      arr[i * 3 + 2] = Math.sin(this.flagPhase - u * 3.6) * amp * u + Math.sin(this.flagPhase * 0.5 + u * 2) * 0.05 * this.whipLevel * u;
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    this.flagPivot.rotation.z = -0.55 * (1 - this.whipLevel);
    this.lampMat.emissive.setHex(this.whipping ? 0x2fd8ff : 0xff5a3d);
    this.lampMat.emissiveIntensity = this.whipping ? 1.4 + Math.sin(this.flagPhase * 2) * 0.7 : 0.45 + Math.sin(this.flagPhase) * 0.12;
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
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    this.group.visible = camD2 <= NEAR * NEAR;
    if (camD2 > NEAR * NEAR) return;

    if (this.live) {
      // The flag cycles only while a start runs: whip for WHIP_LEN, then hang slack.
      this.flagTime += d;
      this.whipping = (this.flagTime % (WHIP_LEN + SLACK_LEN)) < WHIP_LEN;
      if (this.whipping && !this.wasWhipping) {
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX - 12, GY + 6, GATE_Z) });
      }
      this.wasWhipping = this.whipping;
      this.animateFlag(d);
    }

    if (!this.live) {
      const p = this.game.player.position;
      const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
      if (near && !this.game.player.vehicle && !this.game.dead && this.joinCd <= 0) {
        (this.game as any).interact?.offer({
          id: 'sunset-sand-yacht-flag-start', x: CX, y: GY + 1, z: CZ,
          r: 6, priority: 6,
          label: `Open the flag start - ${PAY.petty} dollars`,
          act: () => this.begin(),
        });
      }
      this.setHud(near ? 'FLAG START - tap at the ring to open' : '');
      return;
    }

    this.left -= d;
    this.joinCd = Math.max(0, this.joinCd - d);
    if (this.left <= 0) { this.end(); return; }
    this.blip.color = this.whipping ? '#2fd8ff' : '#ff5a3d';
    this.game.frameBlips.push(this.blip);

    for (const y of this.yachts) {
      if (y.state === 1) {
        y.t += d;
        const k = Math.min(1, y.t / SAIL_TIME);
        y.group.position.x = SAIL_DIST * (k * k * (3 - 2 * k));
        if (k >= 1) { y.state = 2; y.t = 0; }
      } else if (y.state === 2) {
        y.t += d;
        if (y.t >= TOW_BACK) { y.state = 0; y.group.position.set(0, 0, 0); }
      }
    }

    const p = this.game.player.position;
    const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    if (near && !this.game.player.vehicle && !this.game.dead && this.joinCd <= 0) {
      (this.game as any).interact?.offer({
        id: 'sunset-sand-yacht-flag-start', x: CX, y: GY + 1, z: CZ,
        r: 6, priority: 6,
        label: this.whipping
          ? `START - flag whipping! (${this.clean}/${NEED})`
          : `Wait for the whip - slack flag, ${this.clean}/${NEED}`,
        act: () => this.launch(),
      });
    }
    this.setHud(this.whipping
      ? `FLAG WHIPPING - START! ${this.clean}/${NEED}, ${Math.ceil(this.left)} s`
      : `WAIT FOR THE WHIP - ${this.clean}/${NEED}, ${Math.ceil(this.left)} s`);
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible,
      whipping: this.whipping, clean: this.clean, early: this.early,
      left: Math.max(0, Math.round(this.left)),
      yachts: this.yachts.length,
    };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.hud?.remove();
    this.ring?.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.lampMat.dispose();
    delete (this.game as any).sunsetSandYachtStart;
  }
}
