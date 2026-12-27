/**
 * S1663 Blind Spot Bribe - pay the cop to look the other way.
 * 17:00-23:00 at the desk (800, 262). One offer opens a 180 s window and
 * parks up to two police cars on the road (z = 255). Paying PAY.job gambles
 * on the badge: 70% clean - the cop turns his head for 30 s, heat drops 20
 * at once and keeps draining while you hide in his rear blind spot; 30% a
 * sting - the money is taken, 10 s are lost and heat rises 20. The blind
 * spot is the cone behind the target car; the cop's head (a scanning cone)
 * sweeps it while he is blind. game.wanted is probed with ?. first.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 800, CZ = 262, ROAD_Z = 255;
const NEAR = 300;
const OPEN_H = 17, CLOSE_H = 23;
const WINDOW = 180, BLIND = 30, STING_P = 0.3;
const BLIND_RANGE = 16, BLIND_HALF = 0.62;
const COP_X = 789, COP2_X = 813;

export class BlindSpotBribe implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private ring: InstHandle | null = null;
  private copRing: InstHandle | null = null;
  private coneMat = mats.uniqueBasic({ color: 0xffd23f, transparent: true, opacity: 0.22, depthWrite: false });
  private coneGeo = new THREE.CircleGeometry(BLIND_RANGE, 16, -Math.PI / 2 - BLIND_HALF, BLIND_HALF * 2).rotateX(-Math.PI / 2);
  private cone: THREE.Mesh;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };

  private state: 'idle' | 'window' | 'blind' = 'idle';
  private windowLeft = 0;
  private blindLeft = 0;
  private stingCd = 0;
  private pollT = 0;
  private scanYaw = 0;
  private cars: Vehicle[] = [];
  private fallbackCars: THREE.Group[] = [];
  private bribes = 0;
  private stings = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).blindSpotBribe = this;
    this.group.name = 'blind-spot-bribe';
    this.dyn.name = 'blind-spot-bribe-dyn';
    this.cone = new THREE.Mesh(this.coneGeo, this.coneMat);
    this.cone.position.set(COP_X, 0.09, ROAD_Z);
    this.cone.renderOrder = 2;
    this.cone.visible = false;
    this.dyn.add(this.cone);
    this.build();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dyn);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3.2, color: 0xffd23f, owner: this.group });
    this.copRing = inst.add('ring', { x: COP_X, y: 0.06, z: ROAD_Z, scale: 4.5, color: 0x3377ff, owner: this.group });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'blind-spot-bribe', name: 'BRIBE', glyph: 'B', bg: '#1d3f7a',
        rows: () => [
          { t: 'Blind Spot Bribe', s: this.state === 'idle' ? `${OPEN_H}:00-${CLOSE_H}:00 at the desk - 70% clean, 30% sting` : this.state === 'window' ? `Window ${Math.ceil(this.windowLeft)} s - pay ${PAY.job} dollars` : `Cop blind ${Math.ceil(this.blindLeft)} s - hide in his blind spot`, c: '#ffd23f' },
          { t: this.state === 'idle' ? 'Open a bribe window' : 'Pay the bribe', s: this.state === 'idle' ? '180 s window, two cop cars' : `Costs ${PAY.job} dollars, clean drains 20 heat`, act: () => { if (!this.disposed) { if (this.state === 'idle') this.openWindow(); else this.payBribe(); } } },
        ],
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  busy(): boolean { return this.state !== 'idle'; }

  debug() {
    return {
      active: this.state !== 'idle',
      visible: this.group.visible,
      state: this.state,
      windowLeft: Math.ceil(this.windowLeft),
      blindLeft: Math.ceil(this.blindLeft),
      bribes: this.bribes, stings: this.stings,
      cars: this.cars.length, open: this.hoursOpen(),
      wanted: (this.game as any).wanted?.level ?? 0,
      inBlind: this.inBlindSpot(),
    };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private build() {
    props.add(this.group, 'desk', { x: CX, z: CZ, rotY: 0.25, text: 'BRIBES' });
    props.add(this.group, 'crates', { x: CX + 4.5, z: CZ - 1.5, rotY: -0.4, color: 0x8a5a3a });
    props.add(this.group, 'crates', { x: CX - 4.5, z: CZ + 1, rotY: 0.35, color: 0x6b4a2e });
    props.add(this.group, 'lamp', { x: CX - 3, z: CZ - 4.5 });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 5.2, text: 'BRIBE', color: 0xffd23f });
    props.add(this.group, 'barrier', { x: CX + 5.5, z: CZ + 3.5, rotY: -0.3 });
    props.add(this.group, 'cones', { x: CX - 5, z: CZ + 3.5, rotY: 0.2, color: 0xff7a2a });
    props.add(this.group, 'bench', { x: CX + 2, z: CZ + 4.5, rotY: Math.PI });
    props.add(this.group, 'stall', { x: CX - 6.5, z: CZ - 3, rotY: 0.5, text: 'NO QUESTIONS', color: 0x3377ff });
    props.add(this.group, 'pallets', { x: CX + 6.5, z: CZ - 4, rotY: 0.2, color: 0x8a5a3a });
    // low pad under the desk so the spot reads as a pitch, not bare street
    const pad = new THREE.Mesh(new THREE.BoxGeometry(15, 0.1, 11), mats.std({ color: 0x3a3f45, roughness: 0.95 }));
    pad.position.set(CX, 0.05, CZ); pad.receiveShadow = true; pad.castShadow = false;
    this.group.add(pad);
  }

  private addHeat(h: number) {
    try { (this.game as any).wanted?.addHeat?.(h); } catch { /* wanted optional */ }
  }

  private sound(path: string, vol = 0.5) {
    try { (this.game as any).audio?.play(path, { volume: vol }); } catch { /* optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private clearCars() {
    for (const c of this.cars) {
      if (!c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* already gone */ } }
    }
    this.cars.length = 0;
    for (const g of this.fallbackCars) this.dyn.remove(g);
    this.fallbackCars.length = 0;
  }

  private spawnCopCar(x: number, yaw: number) {
    if (this.cars.length + this.fallbackCars.length >= 2) return;
    const kind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, 0.9, ROAD_Z), yaw, 0x2244cc);
      v.input.handbrake = true;
      this.cars.push(v);
      return;
    } catch { /* fall through to the mats car */ }
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, px: number, py: number, pz: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(px, py, pz);
      const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      parts.push(g);
    };
    box(1.8, 0.6, 4.4, 0, 0.55, 0, 0x2244cc);
    box(1.6, 0.55, 2.2, 0, 1.1, -0.2, 0xdfe9ee);
    box(1.7, 0.22, 4.5, 0, 0.95, 0, 0x111111);
    box(0.5, 0.16, 0.3, 0, 1.45, -0.2, 0xff3344);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    const g = new THREE.Group();
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.3 }));
      mesh.castShadow = false; g.add(mesh);
    }
    g.position.set(x, 0, ROAD_Z); g.rotation.y = yaw;
    this.dyn.add(g);
    this.fallbackCars.push(g);
  }

  private openWindow() {
    if (this.state !== 'idle' || this.disposed || this.game.dead) return;
    if (!this.hoursOpen()) { this.game.hud.toast('DESK CLOSED', `Bribes run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.clearCars();
    this.spawnCopCar(COP_X, Math.PI / 2);
    this.spawnCopCar(COP2_X, Math.PI / 2);
    this.state = 'window';
    this.windowLeft = WINDOW;
    this.blindLeft = 0;
    this.pollT = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'blind-spot-bribe', text: 'Pay the cop - 70% clean, 30% sting' });
    this.game.hud.toast('BRIBE WINDOW OPEN', `180 s - pay ${PAY.job} dollars at the cop car`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  private payBribe() {
    if (this.state !== 'window' || this.disposed) return;
    if (this.game.time < this.stingCd) { this.game.hud.toast('COP COOLING OFF', `${Math.ceil(this.stingCd - this.game.time)} s`); return; }
    if (this.game.player.cash < PAY.job) { this.game.hud.toast('SHORT ON CASH', `${PAY.job} dollars needed for the envelope`); this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg'); return; }
    this.game.bus.emit('cash', { amount: -PAY.job, reason: 'blind spot bribe' });
    if (Math.random() < STING_P) {
      this.stings++;
      this.windowLeft = Math.max(0, this.windowLeft - 10);
      this.addHeat(20);
      this.state = 'idle';
      this.game.bus.emit('mission', { kind: 'fail', id: 'blind-spot-bribe' });
      this.game.hud.toast('STING!', 'The envelope was bait - +20 heat and 10 s lost');
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.6);
      this.clearCars();
      this.setHud('');
    } else {
      this.bribes++;
      this.addHeat(-20);
      this.state = 'blind';
      this.blindLeft = BLIND;
      this.pollT = 0;
      this.coneMat.color.setHex(0x3cdc5a);
      this.game.bus.emit('mission', { kind: 'pass', id: 'blind-spot-bribe' });
      this.game.hud.toast('COP LOOKS AWAY', '30 s blind - heat -20 and draining in his blind spot');
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.55);
    }
  }

  private stop() {
    if (this.state === 'idle') return;
    this.state = 'idle';
    this.windowLeft = 0; this.blindLeft = 0;
    this.clearCars();
    this.setHud('');
  }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private inBlindSpot(): boolean {
    if (this.state !== 'blind') return false;
    const p = this.game.player.position;
    const dx = p.x - COP_X, dz = p.z - ROAD_Z;
    if (dx * dx + dz * dz > BLIND_RANGE * BLIND_RANGE) return false;
    // cop faces +x (yaw PI/2): blind cone is behind him, toward -x
    const dist = Math.hypot(dx, dz);
    return dist > 0.1 && -dx / dist > Math.cos(BLIND_HALF + 0.2);
  }

  private offerStart() {
    const inter = (this.game as any).interact;
    if (!inter || this.game.dead) return;
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 36) return;
    inter.offer({
      id: 'blind-spot-bribe-start', x: CX, y: 1, z: CZ, r: 6, priority: 8,
      label: this.hoursOpen() ? `Open a bribe window - ${WINDOW} s, pay ${PAY.job} dollars (70% clean)` : `Bribe desk ${OPEN_H}:00-${CLOSE_H}:00`,
      act: () => this.openWindow(),
    });
  }

  private offerPay() {
    const inter = (this.game as any).interact;
    if (!inter || this.game.dead || this.state !== 'window') return;
    const p = this.game.player.position;
    if ((p.x - COP_X) ** 2 + (p.z - ROAD_Z) ** 2 > 81) return;
    inter.offer({
      id: 'blind-spot-bribe-pay', x: COP_X, y: 1, z: ROAD_Z, r: 9, priority: 9,
      label: `Slip the envelope - ${PAY.job} dollars (70% clean, 30% sting)`,
      act: () => this.payBribe(),
    });
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const nearCam = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = nearCam;
    this.dyn.visible = nearCam;
    if (!nearCam) { this.setHud(''); return; }

    if (this.state === 'idle') {
      this.cone.visible = false;
      this.ring?.setVisible(this.hoursOpen());
      this.copRing?.setVisible(false);
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 196 && !this.game.dead)
        this.setHud(this.hoursOpen() ? `BRIBE DESK - open a ${WINDOW} s window, ${PAY.job} dollars, 70% clean` : `BRIBE DESK ${OPEN_H}:00-${CLOSE_H}:00`);
      else this.setHud('');
      this.offerStart();
      return;
    }

    if (this.game.dead) { this.stop(); return; }
    const p = this.game.player.position;
    this.ring?.setVisible(true);
    this.copRing?.setVisible(this.state === 'window');

    if (this.state === 'window') {
      this.windowLeft -= d;
      this.cone.visible = true;
      this.coneMat.color.setHex(0xffd23f);
      this.scanYaw = Math.sin(this.game.time * 1.1) * 0.3;
      this.cone.rotation.y = Math.PI / 2 + this.scanYaw;
      if (this.windowLeft <= 0) {
        this.game.hud.toast('WINDOW SHUT', 'The cop walks back on his beat');
        this.stop();
        return;
      }
      this.offerStart();
      this.offerPay();
      this.blip.x = COP_X; this.blip.z = ROAD_Z;
      this.game.frameBlips.push(this.blip);
      const pd = Math.hypot(p.x - COP_X, p.z - ROAD_Z);
      this.setHud(`BRIBE WINDOW ${Math.ceil(this.windowLeft)} s - ${Math.round(pd)} m to the cop car - pay ${PAY.job} dollars`);
      return;
    }

    // blind
    this.blindLeft -= d;
    this.cone.visible = true;
    this.scanYaw = Math.sin(this.game.time * 2.4) * 0.5;
    this.cone.rotation.y = Math.PI / 2 + this.scanYaw;
    this.pollT -= d;
    if (this.pollT <= 0) {
      this.pollT = 1;
      if (this.state === 'blind' && this.inBlindSpot()) this.addHeat(-3);
    }
    if (this.blindLeft <= 0) {
      this.state = 'idle';
      this.cone.visible = false;
      this.game.hud.toast('COP SEES AGAIN', 'Blind spot closed - stay out of sight');
      this.clearCars();
      this.setHud('');
      return;
    }
    this.blip.x = COP_X; this.blip.z = ROAD_Z;
    this.game.frameBlips.push(this.blip);
    this.setHud(this.inBlindSpot()
      ? `IN THE BLIND SPOT - heat draining - ${Math.ceil(this.blindLeft)} s of blindness left`
      : `COP BLIND ${Math.ceil(this.blindLeft)} s - get behind his car, 16 m, in the green cone`);
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.clearCars();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    this.dyn.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.coneGeo) m.geometry.dispose(); });
    this.coneGeo.dispose();
    this.coneMat.dispose();
    this.ring?.remove();
    this.copRing?.remove();
    this.hud?.remove();
    delete (this.game as any).blindSpotBribe;
  }
}
