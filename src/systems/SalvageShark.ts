import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 432, CZ = -136;            // shark on the lawn of the park (451, -123)
const NEAR = 300;
const OPEN_H = 9, CLOSE_H = 17;
const RUN_TIME = 240;                // 4 minutes
const HOT_COST = 10;                 // seconds lost for pulling a hot part
const HOOK_HEAT = 10;
const PART_NAMES = ['ENGINE BLOCK', 'RADIATOR', 'ALTERNATOR', 'GEARBOX', 'HEADLIGHT', 'WHEELS', 'TURBO', 'ECU', 'BRAKE DISC', 'BUMPER'];
const WRECK_X = CX + 2.5;
const WRECK_Z = [-56, -41, -26];

interface Part { name: string; car: number; x: number; z: number; coolAt: number; cool: boolean; taken: boolean; }

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class SalvageShark implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private cars: Vehicle[] = [];
  private fallbackGeos: THREE.BufferGeometry[] = [];
  private fallback: THREE.Group | null = null;
  private partBatch!: InstBatch;
  private parts: Part[] = [];
  private rings: ReturnType<typeof inst.add>[] = [];
  private hooks: ReturnType<typeof inst.add>[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb020', size: 8 };
  private spawned = false;
  private open = false;
  private running = false;
  private timeLeft = 0;
  private runClock = 0;
  private tickAcc = 0;
  private disposed = false;
  private phoneDone = false;

  constructor(private game: Game) {
    (game as any).salvageShark = this;
    this.group.name = 'salvage-shark';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.partBatch = inst.batch('box', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.75, 0.55, 0.75) });
    this.partBatch.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stopRun(false); });
    this.registerPhone();
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function' || this.phoneDone) return;
    this.phoneDone = true;
    phone.registerApp({
      key: 'salvage', name: 'SALVAGE', glyph: 'S', bg: '#8a5a1e',
      rows: () => [
        { t: 'Salvage Shark', s: this.running ? `Stripping - ${this.parts.filter((p) => p.taken).length}/4 parts` : this.open ? 'Open 09:00-17:00' : 'Closed 09:00-17:00', c: '#ffb020' },
        { t: 'Start a strip', s: `${PAY.gig} dollars for 4 parts`, act: () => this.startRun() },
      ],
    });
  }

  private build() {
    props.add(this.group, 'lamp', { x: CX - 3.5, z: CZ + 6.5, color: 0xffd98a });
    props.add(this.group, 'barrier', { x: CX + 1.5, z: CZ - 7.5, rotY: 0.15, color: 0xffb020 });
    this.buildShark();
    // tow hooks: one post per wreck, front of the car, 2 m towards the road
    for (const z of WRECK_Z) {
      this.hooks.push(inst.add('pole', { x: WRECK_X - 2.2, y: 0, z: z + 3.2, sx: 0.12, sy: 1.5, sz: 0.12, color: 0xd8322c, owner: this.group }));
      this.hooks.push(inst.add('cone', { x: WRECK_X - 2.2, y: 1.5, z: z + 3.2, scale: 0.45, color: 0xd8322c, owner: this.group }));
    }
  }

  /** Shark from car parts, 5 m long on two posts over the lawn, bench below. */
  private buildShark() {
    const tint = (g: THREE.BufferGeometry, hex: number) => {
      const geo = g.toNonIndexed(); const col = new THREE.Color(hex);
      const arr = new Float32Array(geo.attributes.position.count * 3);
      for (let i = 0; i < geo.attributes.position.count; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(arr, 3)); return geo;
    };
    const parts: THREE.BufferGeometry[] = [];
    const Y = 2.1; // shark body centre height
    const nose = new THREE.SphereGeometry(0.55, 14, 10); nose.scale(1.6, 0.7, 0.75); nose.translate(CX - 2.0, Y, CZ); parts.push(tint(nose, 0x3d5a80));
    const body = new THREE.BoxGeometry(2.2, 0.7, 0.9); body.translate(CX - 0.4, Y, CZ); parts.push(tint(body, 0x4a6a8a));
    const tail = new THREE.BoxGeometry(1.2, 0.6, 0.5); tail.translate(CX + 1.6, Y, CZ); parts.push(tint(tail, 0x8a4a2a));
    const fin = new THREE.BoxGeometry(0.08, 1.1, 0.55); fin.rotateZ(-0.35); fin.translate(CX + 1.95, Y + 0.6, CZ); parts.push(tint(fin, 0x3d5a80));
    const dorsal = new THREE.BoxGeometry(0.55, 0.8, 0.08); dorsal.rotateZ(-0.3); dorsal.translate(CX - 0.6, Y + 0.65, CZ); parts.push(tint(dorsal, 0x2a3f5a));
    for (const dz of [-0.48, 0.48]) {
      const doorFin = new THREE.BoxGeometry(0.7, 0.55, 0.06); doorFin.rotateZ(0.4); doorFin.translate(CX + 0.6, Y - 0.45, CZ + dz); parts.push(tint(doorFin, 0x8a3324));
    }
    for (let i = 0; i < 4; i++) {
      const pipe = new THREE.CylinderGeometry(0.07, 0.07, 1.1, 8); pipe.rotateX(Math.PI / 2); pipe.translate(CX - 1.3 + i * 0.55, Y - 0.35, CZ + 0.52); parts.push(tint(pipe, 0x9a9a9a));
    }
    for (const dx of [-1.2, 1.2]) {
      const post = new THREE.BoxGeometry(0.3, Y - 0.3, 0.3); post.translate(CX + dx, (Y - 0.3) / 2, CZ); parts.push(tint(post, 0x3f5a47));
      const cross = new THREE.BoxGeometry(0.12, 1.1, 0.12); cross.rotateZ(0.7); cross.translate(CX + dx, 0.55, CZ); parts.push(tint(cross, 0x3f5a47));
    }
    // Children's bench below, between the posts.
    parts.push(tint(new THREE.BoxGeometry(1.8, 0.08, 0.45).translate(CX, 0.45, CZ + 1.2), 0x6b4a33));
    parts.push(tint(new THREE.BoxGeometry(1.8, 0.35, 0.08).translate(CX, 0.85, CZ + 1.42), 0x6b4a33));
    for (const dx of [-0.8, 0.8]) parts.push(tint(new THREE.BoxGeometry(0.08, 0.45, 0.45).translate(CX + dx, 0.22, CZ + 1.2), 0x3f5a47));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Hub-cap eyes, facing the street (-x).
    for (const dz of [-0.28, 0.28]) {
      const eye = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.08, 14), mats.std({ color: 0xd8dde2, roughness: 0.25, metalness: 0.8 }));
      eye.rotation.z = Math.PI / 2; eye.position.set(CX - 2.75, Y + 0.12, CZ + dz); eye.castShadow = false; this.group.add(eye);
    }
  }

  private buildFallback() {
    if (this.fallback) return;
    this.fallback = new THREE.Group(); this.fallback.name = 'salvage-fallback-wrecks';
    for (const z of WRECK_Z) {
      const body = new THREE.BoxGeometry(1.9, 0.7, 4.4).toNonIndexed(); body.translate(WRECK_X, 0.75, z);
      const cabin = new THREE.BoxGeometry(1.6, 0.6, 2.2).toNonIndexed(); cabin.translate(WRECK_X, 1.35, z - 0.3);
      const geo = mergeGeometries([body, cabin], false);
      if (!geo) continue;
      this.fallbackGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x7a3b2a, roughness: 0.8 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.fallback.add(mesh);
    }
    this.group.add(this.fallback);
  }

  private spawnWrecks() {
    if (this.spawned) return;
    this.spawned = true;
    const kinds = ['sedan', 'hatchback-sports', 'van'];
    for (let i = 0; i < 3; i++) {
      const v = (this.game as any).spawnVehicle?.(kinds[i] in VEHICLE_SPECS ? kinds[i] : 'sedan', new THREE.Vector3(WRECK_X, 0.9, WRECK_Z[i]), 0, [0x8a3324, 0x3d5a80, 0x6b6b3a][i]);
      if (v) { v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0; this.cars.push(v); }
    }
    if (this.cars.length === 0) this.buildFallback();
  }

  private despawnWrecks() {
    for (const c of this.cars) {
      if (!c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* already gone */ } }
    }
    this.cars.length = 0;
    if (this.fallback) { this.fallback.removeFromParent(); this.fallback = null; }
    for (const g of this.fallbackGeos) g.dispose();
    this.fallbackGeos.length = 0;
    this.spawned = false;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private startRun() {
    if (this.running || !this.open || this.disposed) return;
    if (this.game.player.vehicle || this.game.dead) return;
    const order = [...PART_NAMES].sort(() => Math.random() - 0.5).slice(0, 4);
    this.parts = order.map((name, i) => ({
      name, car: i % 3, x: WRECK_X - 2.2, z: WRECK_Z[i % 3] + ((i % 2 === 0) ? -1.4 : 1.4),
      coolAt: 12 + i * 18, cool: false, taken: false,
    }));
    this.running = true; this.runClock = 0; this.timeLeft = RUN_TIME; this.tickAcc = 0;
    this.spawnWrecks();
    this.partBatch.visible = true;
    this.refreshParts();
    this.game.bus.emit('mission', { kind: 'start', id: 'salvage-shark', text: 'Strip 4 ordered parts before the tow' });
    this.game.hud.toast('STRIP ORDER', `${this.parts[0].name} first - wait for it to cool`);
    this.setHud(`SALVAGE 0/4 - ${RUN_TIME}s`);
  }

  private refreshParts() {
    for (let i = 0; i < this.parts.length; i++) {
      const p = this.parts[i];
      _m.makeTranslation(p.x, 0.9, p.z);
      this.partBatch.setMatrixAt(i, _m);
      this.partBatch.setColorAt(i, p.taken ? new THREE.Color(0x111111) : p.cool ? new THREE.Color(0x3cdc5a) : new THREE.Color(0xff4433));
    }
    if (this.parts.length < 4) this.partBatch.count = this.parts.length; else this.partBatch.count = 4;
  }

  private pullPart(p: Part) {
    const player = this.game.player.position;
    const hot = !p.cool;
    p.taken = true;
    if (hot) {
      this.timeLeft -= HOT_COST;
      this.game.hud.toast('HOT PART', `${HOT_COST} s lost - let the next one cool`);
    }
    // tow hook within 5 m of the player: the wrecker is watching
    for (const z of WRECK_Z) {
      const dx = player.x - (WRECK_X - 2.2), dz = player.z - (z + 3.2);
      if (dx * dx + dz * dz < 25) { this.game.wanted?.addHeat?.(HOOK_HEAT); this.game.hud.toast('TOW HOOK', `+${HOOK_HEAT} heat - strip from the side`); break; }
    }
    const done = this.parts.filter((q) => q.taken).length;
    this.game.hud.toast('PART OFF', `${p.name} - ${done}/4`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(p.x, 1, p.z) });
    this.refreshParts();
    if (done >= 4) this.finishRun(true);
  }

  private finishRun(ok: boolean) {
    this.running = false;
    this.despawnWrecks();
    this.partBatch.visible = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'salvage-shark' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'salvage strip' });
      this.game.hud.toast('SALVAGE BANKED', `+${PAY.gig} dollars`);
    } else {
      this.game.hud.toast('TOWED AWAY', 'The wrecks are gone - come back 09:00-17:00');
    }
    this.setHud('');
  }

  private stopRun(ok: boolean) { if (this.running) this.finishRun(ok); }

  private nextPart(): Part | null {
    let best: Part | null = null; let bestD = Infinity;
    const p = this.game.player.position;
    for (const q of this.parts) {
      if (q.taken) continue;
      const d = (p.x - q.x) ** 2 + (p.z - q.z) ** 2;
      if (d < bestD) { bestD = d; best = q; }
    }
    return best;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const h = this.game.gfx.timeOfDay;
    const nowOpen = h >= OPEN_H && h < CLOSE_H;
    if (nowOpen && !this.open) this.open = true;
    if (!nowOpen && this.open) { this.open = false; if (this.running) this.finishRun(false); this.despawnWrecks(); }
    const p = this.game.player.position;
    const playerNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 90 * 90;
    if (this.running) {
      this.game.frameBlips.push(this.blip);
      this.runClock += Math.min(dt, 0.05);
      this.timeLeft -= Math.min(dt, 0.05);
      if (this.timeLeft <= 0) { this.finishRun(false); return; }
      const next = this.nextPart();
      if (next) { this.blip.x = next.x; this.blip.z = next.z; }
      // cool-downs: 1 Hz, only when the player is near a wreck
      this.tickAcc += dt;
      if (this.tickAcc >= 1 && playerNear) {
        this.tickAcc = 0;
        let changed = false;
        for (const q of this.parts) if (!q.taken && !q.cool && this.runClock >= q.coolAt) { q.cool = true; changed = true; }
        if (changed) this.refreshParts();
        const done = this.parts.filter((q) => q.taken).length;
        const wait = next ? Math.max(0, Math.ceil(next.coolAt - this.runClock)) : 0;
        this.setHud(`SALVAGE ${done}/4 - ${Math.ceil(this.timeLeft)}s - ${next ? (next.cool ? `${next.name} COOL` : `${next.name} HOT ${wait}s`) : ''}`);
      }
      if (!this.game.player.vehicle && !this.game.dead && next && (p.x - next.x) ** 2 + (p.z - next.z) ** 2 < 9) {
        (this.game as any).interact?.offer({
          id: 'salvage-shark-strip', x: next.x, y: 1, z: next.z, r: 3, priority: 3,
          label: next.cool ? `Strip ${next.name} (cool)` : `Strip ${next.name} (hot - ${HOT_COST} s)`,
          act: () => this.pullPart(next),
        });
      }
    } else {
      if (this.open && playerNear && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'salvage-shark-start', x: CX, y: 1, z: CZ, r: 4, priority: 3,
          label: `Take a strip order - ${PAY.gig} dollars`,
          act: () => this.startRun(),
        });
        this.setHud('SALVAGE SHARK - strip 4 parts, mind the cool-downs');
      } else if (this.open && playerNear) {
        this.setHud('');
      }
      if (this.open) this.game.frameBlips.push(this.blip);
    }
  }

  busy() { return this.running; }

  debug() {
    return {
      active: this.running, visible: this.group.visible, open: this.open,
      parts: this.parts.filter((q) => q.taken).length, timeLeft: Math.ceil(this.timeLeft),
      cars: this.cars.length, fallback: !!this.fallback,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.despawnWrecks();
    this.partBatch.dispose();
    for (const r of this.rings) r.remove();
    for (const hk of this.hooks) hk.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).salvageShark;
  }
}
