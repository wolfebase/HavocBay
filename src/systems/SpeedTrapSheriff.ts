import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 287, CZ = -164, NEAR = 300;
const RUN_S = 180, CLEAN_MAX = 8, SPRINT_MIN = 16, HIT_MIN = 18, TRIG_R = 6.5, START_R = 14, GAP_M = 60;
const CAMS: { x: number; z: number }[] = [
  { x: 287, z: -164 }, { x: 287, z: -104 }, { x: 287, z: -44 }, { x: 287, z: 16 },
];

const tint = (g: THREE.BufferGeometry, hex: number) => {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
};
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  return tint(g, hex);
};

export class SpeedTrapSheriff implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private heads!: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private clean = 0;
  private hits = 0;
  private doubles = 0;
  private gapMax = 0;
  private flashT = 0;
  private flashGood = false;
  private cooldown = 0;
  private loanCar: Vehicle | null = null;
  private bestClean = 0;
  private load() { try { this.bestClean = Number(JSON.parse(localStorage.getItem('havocbay-speed-trap') ?? '{}').bestClean) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-speed-trap', JSON.stringify({ bestClean: this.bestClean })); } catch { /* private */ } }

  constructor(private game: Game) {
    (game as any).speedTrapSheriff = this;
    this.load();
    this.group.name = 'speed-trap-sheriff';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3.2, color: 0xffd23f, owner: this.group });
    this.ring.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'speedtrap', name: 'SPEED TRAP', glyph: 'S', bg: '#b03a2e',
          rows: () => [
            { t: 'Speed Trap Sheriff', s: this.active ? `Camera ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : this.hoursOpen() ? 'Open 09:00-19:00 - crawl, then sprint' : 'Closed - opens 09:00', c: '#ffd23f' },
            { t: 'Start a run', s: `${PAY.score} dollars for all 4`, act: () => this.start() },
            { t: 'Best clean cameras', s: `${this.bestClean} / 4`, c: '#8dff9a' },
          ],
        });
      } catch { /* phone optional */ }
    }
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 19; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    for (const c of CAMS) {
      parts.push(box(0.35, 5.4, 0.35, c.x - 3.2, 2.7, c.z, 0x3a4048));
      parts.push(box(0.35, 5.4, 0.35, c.x + 3.2, 2.7, c.z, 0x3a4048));
      parts.push(box(7.4, 0.4, 0.4, c.x, 5.4, c.z, 0x55606c));
      parts.push(box(1.5, 0.7, 0.25, c.x, 4.7, c.z + 0.25, 0x111418));
      parts.push(box(0.5, 0.5, 0.5, c.x, 5.05, c.z + 0.4, 0xffd23f));
      parts.push(box(0.12, 0.9, 0.12, c.x - 3.2, 0.45, c.z + 1.2, 0xff5533));
      parts.push(box(0.12, 0.9, 0.12, c.x + 3.2, 0.45, c.z + 1.2, 0xff5533));
      parts.push(box(0.9, 0.12, 0.9, c.x - 3.2, 0.06, c.z + 1.2, 0xff5533));
      parts.push(box(0.9, 0.12, 0.9, c.x + 3.2, 0.06, c.z + 1.2, 0xff5533));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.userData.hero = true;
    this.group.add(mesh);
    this.heads = inst.batch('box', CAMS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.6, 0.7, 0.3), color: 0x888888 });
    const m = new THREE.Matrix4();
    for (let i = 0; i < CAMS.length; i++) {
      m.makeTranslation(CAMS[i].x, 4.7, CAMS[i].z + 0.35);
      this.heads.setMatrixAt(i, m);
      this.heads.setColorAt(i, new THREE.Color(0xff5533));
    }
  }

  private refreshHeads() {
    for (let i = 0; i < CAMS.length; i++) {
      this.heads.setColorAt(i, new THREE.Color(i < this.idx ? 0x3cdc5a : i === this.idx ? 0xffd23f : 0xff5533));
    }
  }

  private start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!this.hoursOpen()) { this.game.hud.toast('CAMERAS OFFLINE', 'Speed Trap Sheriff runs 09:00-19:00'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > START_R) { this.game.hud.toast('GET TO THE FIRST CAMERA', `Stand by camera 1 at ${CX}, ${CZ}`); return; }
    if (!this.game.player.vehicle) {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports' in VEHICLE_SPECS ? 'sports' : 'van' in VEHICLE_SPECS ? 'van' : Object.keys(VEHICLE_SPECS)[0];
      try {
        const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 4, 0.9, CZ + 6), Math.PI / 2, 0xffd23f);
        this.loanCar = v; v.input.handbrake = true;
        this.game.hud.toast('LOAN SEDAN', 'Yellow sedan waiting - get in and crawl');
      } catch { /* fall through to refusal */ }
    }
    if (!this.game.player.vehicle && !this.loanCar) { this.game.hud.toast('NO CAR', 'Get in a car to run the speed traps'); return; }
    this.active = true; this.idx = 0; this.timeLeft = RUN_S;
    this.clean = 0; this.hits = 0; this.doubles = 0; this.gapMax = 0; this.flashT = 0;
    this.refreshHeads();
    this.game.bus.emit('mission', { kind: 'start', id: 'speed-trap-sheriff', text: 'Crawl each camera under 8 m/s, sprint the gaps over 16 m/s' });
    this.game.hud.toast('SPEED TRAP SHERIFF', `4 cameras - ${RUN_S / 60} minutes - finish pays ${PAY.score} dollars`);
  }

  private passCamera(speed: number) {
    const c = CAMS[this.idx];
    if (speed <= CLEAN_MAX) {
      this.clean++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'clean speed camera' });
      this.game.hud.toast('CAMERA CLEAN', `Under ${CLEAN_MAX} m/s - +${PAY.petty} dollars`);
      this.flashT = 0.5; this.flashGood = true;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(c.x, 1, c.z) });
    } else if (speed > HIT_MIN) {
      this.hits++; this.timeLeft -= 10;
      try { this.game.wanted?.addHeat(50); } catch { /* wanted optional */ }
      this.game.hud.toast('CAMERA HIT', `Over ${HIT_MIN} m/s -10 seconds, +50 heat`);
      this.flashT = 0.5; this.flashGood = false;
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactGeneric_light_000.ogg', { volume: 0.5, position: new THREE.Vector3(c.x, 1, c.z) });
    } else {
      this.game.hud.toast('TOO FAST', `Between ${CLEAN_MAX} and ${HIT_MIN} m/s - no clean bonus`);
      this.flashT = 0.35; this.flashGood = false;
    }
    if (this.idx > 0 && this.gapMax >= SPRINT_MIN) {
      this.doubles++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'sprint gap double' });
      this.game.hud.toast('SPRINT DOUBLE', `Gap peaked ${Math.round(this.gapMax)} m/s - bonus +${PAY.petty} dollars`);
    }
    this.idx++; this.gapMax = 0;
    if (this.idx >= CAMS.length) { this.finish(true); return; }
    this.refreshHeads();
  }

  private finish(ok: boolean, why?: string) {
    this.active = false; this.cooldown = 4; this.setHud('');
    this.ring.setVisible(false);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'speed-trap-sheriff' });
    if (ok) {
      if (this.clean > this.bestClean) { this.bestClean = this.clean; this.save(); }
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'speed trap sheriff finish' });
      this.game.hud.toast('ALL CAMERAS DONE', why ?? `Clean ${this.clean}/4, doubles ${this.doubles} - banked ${PAY.score} dollars`);
    } else {
      this.game.hud.toast('RUN FAILED', why ?? 'Out of time');
    }
    if (this.loanCar && this.game.player.vehicle !== this.loanCar && !this.loanCar.destroyed) {
      try { this.game.removeVehicle(this.loanCar); } catch { /* already gone */ }
      this.loanCar = null;
    }
  }

  busy() { return this.active; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar || this.active;
    if (camFar && !this.active) { this.setHud(''); return; }
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.flashT > 0) {
      this.flashT -= dt;
      if (this.flashT <= 0) this.ring.setColor(0xffd23f);
    }
    const p = this.game.player.position;
    const inCar = !!this.game.player.vehicle;

    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the sheriff logged your plate'); return; }
      if (this.game.dead) { this.finish(false, 'Run ended - you went down'); return; }
      const c = CAMS[this.idx];
      this.blip.x = c.x; this.blip.z = c.z;
      this.game.frameBlips.push(this.blip);
      this.ring.set(c.x, 0.05, c.z, 3.2 + Math.sin(this.game.time * 4) * 0.25);
      this.ring.setColor(this.flashT > 0 ? (this.flashGood ? 0x3cdc5a : 0xff4040) : 0xffd23f);
      this.ring.setVisible(true);
      if (!inCar) {
        this.setHud(`SPEED TRAP ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s - get back in the car`);
        return;
      }
      const v = this.game.player.vehicle!;
      const speed = Math.abs(v.speed);
      if (this.idx > 0 && speed > this.gapMax) this.gapMax = speed;
      const vp = v.position;
      this.setHud(`SPEED TRAP ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s - ${Math.round(speed)} m/s - crawl <=${CLEAN_MAX}, sprint >${SPRINT_MIN} - clean ${this.clean} hits ${this.hits}`);
      if (Math.hypot(vp.x - c.x, vp.z - c.z) < TRIG_R) this.passCamera(speed);
      return;
    }

    this.ring.setVisible(false);
    if (!this.hoursOpen()) {
      if (Math.hypot(p.x - CX, p.z - CZ) < 40) this.setHud(`SPEED TRAP SHERIFF - 09:00-19:00 - best clean ${this.bestClean}/4`);
      else this.setHud('');
      return;
    }
    const near = Math.hypot(p.x - CX, p.z - CZ) < START_R;
    if (near && this.cooldown <= 0) {
      const inter = (this.game as any).interact;
      if (inter) inter.offer({
        id: 'speed-trap-start', x: CX, y: 1, z: CZ, r: START_R, priority: 5, vehicleOk: true,
        label: inCar
          ? `Start Speed Trap Sheriff - 4 cameras - bank ${PAY.score} dollars`
          : 'Start Speed Trap Sheriff - we will loan you a sedan',
        act: () => this.start(),
      });
      this.setHud(`SPEED TRAP SHERIFF - crawl under ${CLEAN_MAX} m/s, sprint gaps over ${SPRINT_MIN} m/s - bank ${PAY.score} dollars - best clean ${this.bestClean}/4`);
    } else if (near) this.setHud('SPEED TRAP SHERIFF - reloading...');
    else this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() { return { active: this.active, visible: this.group.visible, idx: this.idx, timeLeft: Math.round(this.timeLeft), clean: this.clean, hits: this.hits, doubles: this.doubles, bestClean: this.bestClean }; }

  dispose() {
    this.disposed = true; this.active = false;
    if (this.loanCar && this.game.player.vehicle !== this.loanCar && !this.loanCar.destroyed) {
      try { this.game.removeVehicle(this.loanCar); } catch { /* already gone */ }
    }
    this.loanCar = null;
    this.ring.remove();
    this.heads?.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).speedTrapSheriff;
  }
}
