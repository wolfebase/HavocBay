import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = -205, CZ = 164, NEAR = 300;
const RUN_S = 240, HOLD_S = 1, BAY_R = 7, START_R = 14;
const SCAN_R = 45, SCAN_S = 5, UNSEEN_S = 20, FLAG_COST = 10, VAN_SPEED = 7;
const BAYS: { x: number; z: number }[] = [
  { x: -262, z: 118 }, { x: -148, z: 118 }, { x: -262, z: 210 }, { x: -148, z: 210 },
];
const LOOPS: { x: number; z: number }[][] = [
  [{ x: -268, z: 164 }, { x: -142, z: 164 }, { x: -142, z: 118 }, { x: -268, z: 118 }],
  [{ x: -268, z: 210 }, { x: -142, z: 210 }, { x: -142, z: 164 }, { x: -268, z: 164 }],
];

const tint = (g: THREE.BufferGeometry, hex: number) => {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
};
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) => {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (ry) g.applyMatrix4(new THREE.Matrix4().makeRotationY(ry));
  g.translate(x, y, z);
  return tint(g, hex);
};

interface Van {
  group: THREE.Group;
  beacon: THREE.MeshStandardMaterial;
  x: number; z: number; yaw: number; wp: number;
  scan: number; unseen: number;
}

export class CameraVanChase implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff5533', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private acc = 0;
  private flagT = 0;
  private lastRingColor = -1;
  private vans: Van[] = [];
  private escapes = 0;
  private load() { try { this.escapes = Number(JSON.parse(localStorage.getItem('havocbay-camera-van') ?? '{}').escapes) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-camera-van', JSON.stringify({ escapes: this.escapes })); } catch { /* private */ } }

  constructor(private game: Game) {
    (game as any).cameraVanChase = this;
    this.load();
    this.group.name = 'camera-van-chase';
    this.game.gfx.scene.add(this.group);
    this.buildBays();
    this.buildVans();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0xff5533, owner: this.group });
    this.ring.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'camvan', name: 'CAMERA VANS', glyph: 'C', bg: '#7d3c98',
          rows: () => [
            { t: 'Camera Van Chase', s: this.active ? `Bay ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : this.hoursOpen() ? 'Open 08:00-22:00 - duck the ANPR vans' : 'Closed - opens 08:00', c: '#ffd23f' },
            { t: 'Start a chase', s: `${PAY.big} dollars for all 4 bays`, act: () => this.start() },
            { t: 'Clean escapes', s: `${this.escapes}`, c: '#8dff9a' },
          ],
        });
      } catch { /* phone optional */ }
    }
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 22; }

  private buildBays() {
    const parts: THREE.BufferGeometry[] = [];
    for (const b of BAYS) {
      parts.push(box(0.3, 3.2, 0.3, b.x - 3, 1.6, b.z - 3, 0x3a4048));
      parts.push(box(0.3, 3.2, 0.3, b.x + 3, 1.6, b.z - 3, 0x3a4048));
      parts.push(box(0.3, 3.2, 0.3, b.x - 3, 1.6, b.z + 3, 0x3a4048));
      parts.push(box(0.3, 3.2, 0.3, b.x + 3, 1.6, b.z + 3, 0x3a4048));
      parts.push(box(7, 0.25, 7, b.x, 3.3, b.z, 0x55606c));
      parts.push(box(1.6, 0.6, 0.3, b.x, 2.9, b.z - 3.3, 0x111418));
      parts.push(box(0.5, 0.5, 0.5, b.x, 3.1, b.z - 3.1, 0xff5533));
      parts.push(box(1.2, 0.5, 1.2, b.x - 3.6, 0.25, b.z, 0xffd23f));
      parts.push(box(1.2, 0.5, 1.2, b.x + 3.6, 0.25, b.z, 0xffd23f));
      parts.push(box(0.15, 0.9, 0.15, b.x - 3.6, 0.45, b.z + 1, 0xff5533));
      parts.push(box(0.15, 0.9, 0.15, b.x + 3.6, 0.45, b.z + 1, 0xff5533));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.userData.hero = true;
    this.group.add(mesh);
  }

  private buildVans() {
    for (let vi = 0; vi < 2; vi++) {
      const parts: THREE.BufferGeometry[] = [];
      parts.push(box(2, 1.7, 4.6, 0, 1.1, 0, 0x2a6fd8));
      parts.push(box(1.9, 0.7, 1.2, 0, 2.1, 1.9, 0x2a6fd8));
      parts.push(box(1.7, 0.6, 0.3, 0, 1.9, 2.55, 0x111418));
      parts.push(box(1.8, 0.3, 0.3, 0, 2.55, 0.8, 0x111418));
      parts.push(box(0.15, 2.2, 0.15, 0, 3.1, -1.6, 0x8a8f96));
      parts.push(box(0.7, 0.4, 0.5, 0, 4.3, -1.6, 0x111418));
      parts.push(box(0.9, 0.25, 0.25, 0, 1.9, 2.35, 0xffd23f));
      parts.push(box(0.6, 0.6, 0.3, 0.8, 0.6, 1.6, 0x111418));
      parts.push(box(0.6, 0.6, 0.3, -0.8, 0.6, 1.6, 0x111418));
      parts.push(box(0.6, 0.6, 0.3, 0.8, 0.6, -1.6, 0x111418));
      parts.push(box(0.6, 0.6, 0.3, -0.8, 0.6, -1.6, 0x111418));
      const geo = mergeGeometries(parts, false);
      parts.forEach((p) => p.dispose());
      const g = new THREE.Group();
      g.name = `camera-van-${vi}`;
      if (geo) {
        const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 }));
        mesh.castShadow = false;
        g.add(mesh);
      }
      const beacon = mats.unique({ color: 0xffd23f, emissive: 0xffd23f, emissiveIntensity: 0.8, roughness: 0.4 });
      const bmesh = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.22, 0.3), beacon);
      bmesh.position.set(0, 2.05, 1.3);
      bmesh.castShadow = false;
      g.add(bmesh);
      g.visible = false;
      this.group.add(g);
      const start = LOOPS[vi][0];
      this.vans.push({ group: g, beacon, x: start.x, z: start.z, yaw: 0, wp: 1, scan: 0, unseen: 0 });
    }
  }

  private start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!this.hoursOpen()) { this.game.hud.toast('CAMERA VANS OFFLINE', 'Camera Van Chase runs 08:00-22:00'); return; }
    if (!this.game.player.vehicle) { this.game.hud.toast('NO CAR', 'Start the chase in your own car'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > START_R) { this.game.hud.toast('GET TO THE STAGING BAY', `Stage at ${CX}, ${CZ} in your car`); return; }
    this.active = true; this.idx = 0; this.timeLeft = RUN_S; this.acc = 0; this.flagT = 0;
    for (let i = 0; i < this.vans.length; i++) {
      const v = this.vans[i];
      v.x = LOOPS[i][0].x; v.z = LOOPS[i][0].z; v.wp = 1; v.scan = 0; v.unseen = 0;
      v.group.visible = true;
    }
    try { this.game.wanted?.addHeat(150); } catch { /* wanted optional */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'camera-van-chase', text: 'Duck the camera vans - hold in each blind-spot bay to break line of sight' });
    this.game.hud.toast('CAMERA VAN CHASE', `4 bays - ${RUN_S / 60} minutes - +150 heat - finish pays ${PAY.big} dollars`);
  }

  private breakBay() {
    if (!this.active || this.idx >= BAYS.length) return;
    this.idx++;
    for (const v of this.vans) { v.scan = 0; v.unseen = 0; }
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'line of sight broken' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
    if (this.idx >= BAYS.length) { this.finish(true, `All 4 bays worked - plate clean - banked ${PAY.big} dollars`); return; }
    this.game.hud.toast(`BAY ${this.idx}/4 CLEARED`, `Line of sight broken - +${PAY.petty} dollars - next bay blipped`);
  }

  private flag(v: Van) {
    v.scan = 0; v.unseen = 0;
    this.timeLeft -= FLAG_COST;
    try { this.game.wanted?.addHeat(50); } catch { /* wanted optional */ }
    this.flagT = 1.2;
    this.game.hud.toast('PLATE FLAGGED', `A camera van scanned you for ${SCAN_S} seconds -10 seconds, +50 heat`);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactGeneric_light_000.ogg', { volume: 0.5 });
  }

  private scanTick() {
    const veh = this.game.player.vehicle;
    if (!veh || veh.destroyed) return;
    const vp = veh.position;
    const bay = BAYS[this.idx];
    const sheltered = bay !== undefined && Math.hypot(vp.x - bay.x, vp.z - bay.z) < BAY_R;
    for (const v of this.vans) {
      const d = Math.hypot(vp.x - v.x, vp.z - v.z);
      if (d < SCAN_R && !sheltered) {
        v.unseen = 0;
        v.scan++;
        if (v.scan >= SCAN_S) this.flag(v);
      } else {
        v.unseen++;
        if (v.unseen >= UNSEEN_S) v.scan = 0;
      }
    }
  }

  private finish(ok: boolean, why: string) {
    this.active = false; this.cooldown = 5; this.setHud('');
    this.ring.setVisible(false);
    for (const v of this.vans) v.group.visible = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'camera-van-chase' });
    if (ok) {
      this.escapes++; this.save();
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'camera van chase complete' });
      this.game.hud.toast('PLATE STAYS CLEAN', why);
    } else this.game.hud.toast('CHASE LOST', why);
  }

  private moveVans(dt: number) {
    for (let i = 0; i < this.vans.length; i++) {
      const v = this.vans[i];
      const target = LOOPS[i][v.wp];
      const dx = target.x - v.x, dz = target.z - v.z;
      const d = Math.hypot(dx, dz);
      if (d < 2) { v.wp = (v.wp + 1) % LOOPS[i].length; continue; }
      const step = Math.min(d, VAN_SPEED * dt);
      v.x += (dx / d) * step;
      v.z += (dz / d) * step;
      const wantYaw = Math.atan2(dx, dz);
      let diff = wantYaw - v.yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      v.yaw += diff * Math.min(1, dt * 3);
      v.group.position.set(v.x, 0, v.z);
      v.group.rotation.y = v.yaw;
      const scanning = v.scan > 0;
      v.beacon.emissive.setHex(scanning ? 0xff3030 : 0xffd23f);
      v.beacon.emissiveIntensity = scanning ? 1.6 + Math.sin(this.game.time * 10) * 0.7 : 0.8;
    }
  }

  busy() { return this.active; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar || this.active;
    if (camFar && !this.active) { this.setHud(''); return; }
    const p = this.game.player.position;
    const inCar = !!this.game.player.vehicle;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.flagT > 0) this.flagT -= dt;

    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the vans logged your plate'); return; }
      if (this.game.dead) { this.finish(false, 'Run ended - you went down'); return; }
      this.moveVans(dt);
      this.acc += dt;
      if (this.acc >= 1) { this.acc = 0; if (inCar) this.scanTick(); }
      const bay = BAYS[this.idx];
      this.blip.x = bay.x; this.blip.z = bay.z;
      this.game.frameBlips.push(this.blip);
      this.ring.set(bay.x, 0.05, bay.z, 3.2 + Math.sin(this.game.time * 4) * 0.25);
      const anyScan = this.vans.some((v) => v.scan > 0);
      const wantColor = this.flagT > 0 ? 0xff4040 : anyScan ? 0xff8040 : 0xffd23f;
      if (wantColor !== this.lastRingColor) { this.lastRingColor = wantColor; this.ring.setColor(wantColor); }
      this.ring.setVisible(true);
      let topScan = 0;
      for (const v of this.vans) if (v.scan > topScan) topScan = v.scan;
      const scanMsg = anyScan ? ` - VAN SCANNING ${topScan}/${SCAN_S}s` : '';
      if (!inCar) this.setHud(`CAMERA VANS ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s - get back in the car`);
      else {
        const vp = this.game.player.vehicle!.position;
        this.setHud(`CAMERA VANS ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s - hold in the bay${scanMsg} - break sight x${this.idx} +${PAY.petty} each, finish ${PAY.big}`);
        if (Math.hypot(vp.x - bay.x, vp.z - bay.z) < BAY_R) {
          const inter = (this.game as any).interact;
          if (inter) inter.offer({
            id: `camvan-bay-${this.idx}`, x: bay.x, y: 1, z: bay.z, r: BAY_R, priority: 8, vehicleOk: true, hold: HOLD_S,
            label: `Hold to break line of sight - bay ${this.idx + 1}/4 - +${PAY.petty} dollars`,
            act: () => this.breakBay(),
          });
        }
      }
      return;
    }

    this.ring.setVisible(false);
    this.lastRingColor = -1;
    if (!this.hoursOpen()) {
      if (Math.hypot(p.x - CX, p.z - CZ) < 40) this.setHud(`CAMERA VAN CHASE - 08:00-22:00 - clean escapes: ${this.escapes}`);
      else this.setHud('');
      return;
    }
    const near = Math.hypot(p.x - CX, p.z - CZ) < START_R;
    if (near && inCar && this.cooldown <= 0) {
      const inter = (this.game as any).interact;
      if (inter) inter.offer({
        id: 'camvan-start', x: CX, y: 1, z: CZ, r: START_R, priority: 5, vehicleOk: true,
        label: `Start Camera Van Chase - 4 bays - +150 heat - bank ${PAY.big} dollars`,
        act: () => this.start(),
      });
      this.setHud(`CAMERA VAN CHASE - 4 blind-spot bays, each ${PAY.petty} dollars - finish ${PAY.big} dollars - escapes: ${this.escapes}`);
    } else if (near && !inCar) this.setHud('CAMERA VAN CHASE - get in your own car to start');
    else if (near) this.setHud('CAMERA VAN CHASE - reloading...');
    else this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() { return { active: this.active, visible: this.group.visible, idx: this.idx, timeLeft: Math.round(this.timeLeft), vans: this.vans.length, escapes: this.escapes }; }

  dispose() {
    this.disposed = true; this.active = false;
    this.ring.remove();
    for (const v of this.vans) v.beacon.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).cameraVanChase;
  }
}
