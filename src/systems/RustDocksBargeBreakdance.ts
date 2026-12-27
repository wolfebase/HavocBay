import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

/**
 * Rust Docks barge breakdance - the breath is the beat.
 * The crowd inhales, leans in, and holds its breath: only on the hold does
 * the barge spin. A 120-second set costs PAY.petty; 6 clean spins on the hold
 * pay PAY.job, a spin while the crowd breathes costs 10 seconds.
 */
const CX = -630, CZ = -520;
const BARGE_X = -642, BARGE_Z = -520;
const NEAR = 300;
const SET_LEN = 120;
const NEED = 6;
const BREATH = 5.0; // inhale 2.2s, hold 1.6s, exhale 1.2s
const HOLD_END = 3.8;
const _c = new THREE.Color();
const _up = new THREE.Vector3(0, 1, 0);
const _zAxis = new THREE.Vector3(0, 0, 1);
const _qy = new THREE.Quaternion(), _ql = new THREE.Quaternion(), _q = new THREE.Quaternion();

export class RustDocksBargeBreakdance implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private disposed = false;
  private ring!: InstHandle;
  private barge!: THREE.Group;
  private bargeGeo: THREE.BufferGeometry | null = null;
  private lampGeo: THREE.BufferGeometry | null = null;
  private lampHead: THREE.Mesh | null = null;
  private lampMat = mats.unique({ color: 0x222222, emissive: 0x2fd8ff, emissiveIntensity: 0.8, roughness: 0.4 });
  private folk: Crowd;
  private car: Vehicle | null = null;
  private crowdSpots: { x: number; z: number }[] = [];

  private running = false;
  private left = 0;
  private breathT = 0;
  private holding = false;
  private spins = 0;
  private spinT = 0;
  private wobbleT = 0;
  private spinYaw = 0;
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).rustDocksBargeBreakdance = this;
    this.group.name = 'rust-docks-barge-breakdance';
    this.game.gfx.scene.add(this.group);
    this.liveGroup.name = 'rust-docks-barge-breakdance-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);

    this.build();
    this.folk = crowd('casual', 8, { owner: this.group, act: 'stand' });
    for (let i = 0; i < 8; i++) {
      const col = i % 4, row = Math.floor(i / 4);
      this.crowdSpots.push({ x: -633 + row * 2.2, z: -527 + col * 4.6 });
    }
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffb347, owner: this.group });

    try {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(-649.5, 0.9, -528), Math.PI / 2, 0x2fd8ff);
      this.car.input.handbrake = true;
    } catch { /* kerb car is dressing only */ }

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* HUD not ready */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private tint(g: THREE.BufferGeometry, hex: number) {
    _c.setHex(hex);
    const n = g.getAttribute('position').count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  }

  private build() {
    // One merged mesh: hull, teal front, deck, cabin, stack and crowd rail.
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z);
      this.tint(g, hex);
      parts.push(g);
    };
    add(7, 1.2, 11, 0, 0.6, 0, 0x7a4a2e);          // hull (rust)
    add(7.4, 0.3, 11.4, 0, 1.3, 0, 0x4a3423);       // gunwale trim
    add(6.6, 0.25, 10.4, 0, 1.55, 0, 0x9a7a4a);      // deck plate
    add(0.3, 2.3, 9, 3.55, 1.8, 0, 0x14b8a6);        // teal front facing the quay
    add(3.0, 1.1, 4.2, 0, 2.2, -2.6, 0x8a6a40);      // cargo hold
    add(1.6, 1.5, 1.6, -2.4, 2.2, 3.6, 0x3a3f45);    // cabin
    add(0.9, 1.3, 0.9, -2.4, 3.6, 3.6, 0xd8322a);     // stack
    add(0.12, 2.9, 0.12, 3.8, 1.45, -4.5, 0x3a3f45); // front lamp pole
    for (let i = 0; i <= 5; i++) add(0.12, 1.1, 0.12, 3.2, 2.05, -5 + i * 2, 0x2fd8ff); // rail posts
    add(0.12, 0.12, 10.4, 3.2, 2.65, 0, 0x2fd8ff);   // rail top
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    this.bargeGeo = geo;
    this.barge = new THREE.Group();
    this.barge.name = 'spin-barge';
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.2 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.barge.add(mesh);
    }
    this.lampGeo = new THREE.BoxGeometry(0.7, 0.45, 0.35).toNonIndexed();
    this.lampHead = new THREE.Mesh(this.lampGeo, this.lampMat);
    this.lampHead.position.set(3.8, 3.0, -4.5);
    this.lampHead.castShadow = false;
    this.barge.add(this.lampHead);
    this.barge.position.set(BARGE_X, 0, BARGE_Z);
    this.group.add(this.barge);

    // At rest only the SPIN sign and the ring: the rest lives in liveGroup.
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 6, text: 'SPIN', color: 0x2fd8ff });
    props.add(this.liveGroup, 'lamp', { x: CX - 6, z: CZ + 5 });
    props.add(this.liveGroup, 'floodlight', { x: CX + 6, z: CZ + 5, rotY: -0.6 });
    props.add(this.liveGroup, 'stall', { x: -624, z: -527, rotY: -Math.PI / 2, text: 'SPIN CREW', color: 0x2fd8ff });
    props.add(this.liveGroup, 'sign', { x: -624, z: -513, rotY: -Math.PI / 2, text: 'HOLD YOUR BREATH', color: 0xffb347 });
    props.add(this.liveGroup, 'cones', { x: -636, z: -512, color: 0xff8844 });
  }

  start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'barge breakdance set')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.running = true;
    this.left = SET_LEN;
    this.breathT = 0;
    this.holding = false;
    this.spins = 0;
    this.spinT = 0; this.wobbleT = 0; this.spinYaw = 0;
    this.liveGroup.visible = true;
    this.folk.act(-1, 'dance');
    this.game.bus.emit('mission', { kind: 'start', id: 'rust-docks-barge-breakdance', text: 'Spin only while the crowd holds its breath' });
    this.game.hud.toast('SPIN SET!', `Hold your breath - ${NEED} clean spins pay ${PAY.job} dollars`);
  }

  stop(award = false) {
    if (!this.running) return;
    this.running = false;
    this.holding = false;
    this.spinT = 0; this.wobbleT = 0; this.spinYaw = 0;
    this.barge.rotation.set(0, 0, 0);
    this.liveGroup.visible = false;
    this.setHud('');
    this.folk.act(-1, 'stand');
    if (!this.disposed) {
      if (award) this.game.bus.emit('mission', { kind: 'pass', id: 'rust-docks-barge-breakdance' });
      else this.game.bus.emit('mission', { kind: 'abandon', id: 'rust-docks-barge-breakdance' });
    }
  }

  busy() { return this.running; }

  private trySpin() {
    if (!this.running || this.spinT > 0 || this.wobbleT > 0) return;
    if (this.holding) {
      this.spins++;
      this.spinT = 0.9;
      this.spinYaw = 0;
      try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* no audio */ }
      if (this.spins >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'barge breakdance - clean spins' });
        this.game.hud.toast('SET BANKED', `${PAY.job} dollars - six spins on the hold`);
        this.stop(true);
      } else {
        this.game.hud.toast(`SPUN ON THE HOLD ${this.spins}/${NEED}`, 'The crowd held - again');
      }
    } else {
      this.wobbleT = 0.35;
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('BREATHING SPIN', 'The crowd was breathing - 10 seconds lost');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* no audio */ }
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
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const t = this.game.time;

    // Breath cycle while a set runs; at rest the crowd stands still.
    let lean = 0;
    if (this.running) {
      this.left -= d;
      if (this.left <= 0) {
        this.game.hud.toast('SET OVER', `You spun ${this.spins} of ${NEED}`);
        this.stop(false);
        return;
      }
      this.breathT += d;
      if (this.breathT >= BREATH) this.breathT -= BREATH;
      this.holding = this.breathT >= 2.2 && this.breathT < HOLD_END;
      if (this.breathT < 2.2) lean = this.breathT / 2.2;
      else if (this.holding) lean = 1;
      else lean = Math.max(0, 1 - (this.breathT - HOLD_END) / 1.2);
      this.game.frameBlips.push(this.blip);
    }

    // Clean spin: the barge turns; a breathing spin only wobbles.
    if (this.spinT > 0) {
      this.spinT -= d;
      this.spinYaw += d * (Math.PI * 4 / 0.9);
      this.barge.rotation.y = this.spinYaw;
      this.barge.rotation.z = Math.sin(this.spinYaw * 2) * 0.06;
      if (this.spinT <= 0) { this.barge.rotation.y = 0; this.barge.rotation.z = 0; }
    } else if (this.wobbleT > 0) {
      this.wobbleT -= d;
      this.barge.rotation.z = Math.sin(this.wobbleT * 20) * 0.05;
      if (this.wobbleT <= 0) this.barge.rotation.z = 0;
    }

    // Front lamp: teal pulse on the hold, sodium glow while breathing.
    if (this.holding) {
      this.lampMat.emissive.setHex(0x2fd8ff);
      this.lampMat.emissiveIntensity = 1.4 + Math.sin(t * 12) * 0.8;
    } else {
      this.lampMat.emissive.setHex(0xffb347);
      this.lampMat.emissiveIntensity = 0.6 + lean * 0.5;
    }
    this.ring.setColor(this.holding ? 0x2fd8ff : 0xffb347);

    // Crowd leans in as the breath builds, upright when exhaling.
    _ql.setFromAxisAngle(_zAxis, lean * 0.26);
    for (let i = 0; i < this.crowdSpots.length; i++) {
      const s = this.crowdSpots[i];
      this.folk.setAt(i, s.x, 0, s.z, -Math.PI / 2);
      _qy.setFromAxisAngle(_up, -Math.PI / 2);
      _q.copy(_qy).multiply(_ql);
      this.folk.tilt(i, _q);
    }

    if (!this.running) { this.setHud(''); return; }
    this.setHud(`SPIN ${this.spins}/${NEED} - ${Math.ceil(this.left)}s - ${this.holding ? 'HOLD! Spin now' : 'breathing...'}`);

    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'rust-docks-barge-breakdance-spin', x: CX, y: 1, z: CZ, r: 6, priority: 4,
        label: this.holding ? 'SPIN! The crowd is holding' : 'Spin - wait for the hold',
        act: () => this.trySpin(),
      });
    }
  }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      holding: this.holding,
      spins: this.spins,
      timeLeft: Math.max(0, Math.round(this.left)),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.liveGroup.visible = false;
    this.folk.dispose();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.ring?.remove();
    this.bargeGeo?.dispose();
    this.lampGeo?.dispose();
    this.lampMat.dispose();
    delete (this.game as any).rustDocksBargeBreakdance;
  }
}
