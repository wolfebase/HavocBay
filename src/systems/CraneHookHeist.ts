import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 1290, CZ = -330; // dry flat dock yard plateau (ground y ~11.3); old shore centre (-123, 581) was in the sea
const NEAR = 300;
const RUN_SECS = 300;
const DROP_PENALTY = 10;
const DROP_HEAT = 15;
const PIVOT_Y = 12;
const PIVOT_Z = CZ + 4; // beam line across the yard, clear of the gate arch at CZ - 7
const HOOK_LEN = 9;
const LIFT_LEN = 4.5;
const TROLLEY_HALF = 16.5;
const TROLLEY_SPEED = 2.3;
const CONTAINER_X = [-16, -5, 5, 16];
const CONTAINER_COLORS = [0xc23b2a, 0x2a6ab0, 0x3a9a4a, 0xd8a02a];
const _m = new THREE.Matrix4();
const _col = new THREE.Color();
const _v = new THREE.Vector3();

function flatTint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const a = new Float32Array(n.getAttribute('position').count * 3);
  for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}

interface Container {
  x: number; z: number; mesh: THREE.Mesh; mat: THREE.MeshStandardMaterial; taken: boolean;
}

export class CraneHookHeist implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private gy = 11.3; // ground height at CX, CZ: the whole group is lifted by this, props stay relative
  private hookGroup = new THREE.Group();
  private cable!: THREE.Mesh;
  private hookBlock!: THREE.Mesh;
  private hookMat!: THREE.MeshStandardMaterial;
  private trolley!: THREE.Mesh;
  private containers: Container[] = [];
  private cones!: InstBatch;
  private startRing!: InstHandle;
  private targetRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff8a2a', size: 11 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private lifting = false;
  private liftT = 0;
  private lifted = 0;
  private idx = 0;
  private timeLeft = 0;
  private wins = 0;
  private truck: Vehicle | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  // pendulum state, integrated in fixedUpdate only
  private trolleyX = CX;
  private trolleyDir = 1;
  private trolleyVel = 0;
  private thetaX = 0.28;
  private omegaX = 0;
  private thetaZ = 0.1;
  private omegaZ = 0;
  private hookLen = HOOK_LEN;
  private lastLen = -1;
  private lastAlign = false;
  private lastHookGlow = -1;

  constructor(private game: Game) {
    (game as any).craneHookHeist = this;
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    this.group.name = 'crane-hook-heist';
    this.group.position.y = this.gy;
    game.gfx.scene.add(this.group);
    this.build();
    this.hookGroup.name = 'crane-hook';
    this.group.add(this.hookGroup);
    this.startRing = inst.add('ring', { x: CX, y: this.gy + 0.09, z: CZ + 8, scale: 3, color: 0xff8a2a, owner: this.group });
    this.targetRing = inst.add('ring', { x: CX + CONTAINER_X[0], y: this.gy + 0.09, z: PIVOT_Z, scale: 4, color: 0xffc833, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try { const s = JSON.parse(localStorage.getItem('havocbay-crane-hook') ?? '{}'); this.wins = Number(s.wins) || 0; } catch { /* first run */ }
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false, 'You went down mid-heist'); });
    this.spawnTruck();
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 17 && h < 23; }

  private build() {
    // Crane frame: two legs, cross-braces, top beam, cab and counterweight, merged into one vertex-coloured mesh.
    const parts: THREE.BufferGeometry[] = [];
    const part = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (yaw) g.rotateY(yaw);
      flatTint(g, hex); g.translate(x, y, z); parts.push(g);
    };
    for (const sx of [-1, 1]) {
      part(1.1, PIVOT_Y, 1.1, CX + sx * 20, PIVOT_Y / 2, PIVOT_Z, 0xd8a02a);
      part(2.4, 0.5, 2.4, CX + sx * 20, 0.25, PIVOT_Z, 0x8a6a2a);
      part(0.3, 0.3, 0.3, CX + sx * 20, 4, PIVOT_Z - 0.6, 0x6a4f1a, 0.5);
    }
    part(41, 1.1, 1.4, CX, PIVOT_Y + 0.55, PIVOT_Z, 0xe8b020);
    part(41, 0.35, 0.35, CX, PIVOT_Y - 1.2, PIVOT_Z, 0xb8860b);
    for (let i = -3; i <= 3; i++) part(0.3, 1.6, 0.3, CX + i * 5.5, PIVOT_Y - 0.6, PIVOT_Z, 0x8a6a2a);
    part(2.6, 2.4, 2.4, CX + 22.5, 1.2, PIVOT_Z, 0x39424a); // counterweight block at the east end
    part(3.2, 2.2, 2.6, CX - 22.5, 1.1, PIVOT_Z, 0x2a6ab0); // cab at the west end
    part(2.6, 1.2, 0.2, CX - 22.5, 1.4, PIVOT_Z + 1.35, 0x9adfff);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.45 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.userData.hero = true;
      this.group.add(mesh);
    }
    // Trolley that rides the beam.
    const trolGeo = new THREE.BoxGeometry(2.2, 1.1, 2); this.myGeos.push(trolGeo);
    this.trolley = new THREE.Mesh(trolGeo, mats.std({ color: 0x39424a, roughness: 0.4, metalness: 0.7 }));
    this.trolley.castShadow = false; this.trolley.userData.noBatch = true;
    this.group.add(this.trolley);
    // Hook: cable (scaled) + block, hanging from the pivot inside hookGroup.
    const cableGeo = new THREE.CylinderGeometry(0.06, 0.06, 1, 6); this.myGeos.push(cableGeo);
    this.cable = new THREE.Mesh(cableGeo, mats.std({ color: 0x222222, roughness: 0.5, metalness: 0.8 }));
    this.cable.castShadow = false; this.cable.userData.noBatch = true;
    this.hookGroup.add(this.cable);
    const hookGeo = new THREE.BoxGeometry(0.55, 0.8, 0.55); this.myGeos.push(hookGeo);
    this.hookMat = mats.unique({ color: 0x4a4a52, roughness: 0.35, metalness: 0.8, emissive: 0xff8a2a, emissiveIntensity: 0.6 });
    this.myMats.push(this.hookMat);
    this.hookBlock = new THREE.Mesh(hookGeo, this.hookMat);
    this.hookBlock.castShadow = false; this.hookBlock.userData.noBatch = true; this.hookBlock.userData.hero = true;
    this.hookGroup.add(this.hookBlock);
    // Four containers under the beam line.
    for (let i = 0; i < 4; i++) {
      const cparts: THREE.BufferGeometry[] = [];
      const body = new THREE.BoxGeometry(4.2, 2.6, 2.4); flatTint(body, CONTAINER_COLORS[i]); body.translate(0, 1.3, 0); cparts.push(body);
      for (const sx of [-1.9, 1.9]) { const rib = new THREE.BoxGeometry(0.28, 2.6, 2.5); flatTint(rib, 0x222222); rib.translate(sx, 1.3, 0); cparts.push(rib); }
      const roof = new THREE.BoxGeometry(4.5, 0.25, 2.7); flatTint(roof, 0x333333); roof.translate(0, 2.72, 0); cparts.push(roof);
      const cgeo = mergeGeometries(cparts, false);
      cparts.forEach((g) => g.dispose());
      if (!cgeo) continue;
      this.myGeos.push(cgeo);
      const mat = mats.unique({ vertexColors: true, roughness: 0.55, metalness: 0.35, emissive: 0x000000, emissiveIntensity: 0.4 });
      this.myMats.push(mat);
      const mesh = new THREE.Mesh(cgeo, mat);
      mesh.position.set(CX + CONTAINER_X[i], 0, PIVOT_Z);
      mesh.castShadow = false; mesh.userData.noBatch = true; mesh.userData.hero = true;
      this.group.add(mesh);
      this.containers.push({ x: CX + CONTAINER_X[i], z: PIVOT_Z, mesh, mat, taken: false });
    }
    // Dressing: gate arch at the yard's north edge, neon, lamps, crates, and one cone batch by the beam line.
    props.add(this.group, 'gantrywide', { x: CX, z: CZ - 7, rotY: 0, text: 'HOOK HEIST', color: 0xff8a2a });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ + 8.5, rotY: Math.PI, text: 'HOOK', color: 0xff8a2a });
    props.add(this.group, 'lamp', { x: CX - 8, z: CZ + 9 });
    props.add(this.group, 'lamp', { x: CX + 8, z: CZ + 9 });
    props.add(this.group, 'crates', { x: CX + 24, z: CZ + 9, rotY: -0.2 });
    props.add(this.group, 'barrier', { x: CX - 26, z: CZ + 6, rotY: 0.05, color: 0xff8a2a });
    this.cones = inst.batch(prop('coneUnit'), 10, { owner: this.group, base: new THREE.Matrix4().makeScale(0.5, 1.1, 0.5) });
    for (let i = 0; i < 10; i++) {
      const x = CX - 24 + i * 5.4, z = CZ + 10.5 + (i % 2) * 1.2;
      _m.makeTranslation(x, 0, z);
      this.cones.setMatrixAt(i, _m);
      this.cones.setColorAt(i, _col.setHex(0xff5533));
    }
  }

  private spawnTruck() {
    if (this.truck || typeof this.game.spawnVehicle !== 'function') return;
    try {
      const kind = 'truck-flat' in VEHICLE_SPECS ? 'truck-flat' : 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
      const v = this.game.spawnVehicle(kind, _v.set(CX + 24, this.gy + 0.9, CZ + 12), Math.PI / 2, 0xd8a02a);
      if (v) { v.input.handbrake = true; this.truck = v; }
    } catch { /* local crane and containers carry the feature */ }
  }

  private hookPos(): { x: number; y: number; z: number } {
    const sx = Math.sin(this.thetaX), sz = Math.sin(this.thetaZ);
    const cy = Math.cos(this.thetaX) * Math.cos(this.thetaZ);
    return { x: this.trolleyX + sx * this.hookLen, y: PIVOT_Y - cy * this.hookLen, z: PIVOT_Z + sz * this.hookLen };
  }

  private aligned(c: Container): boolean {
    const hp = this.hookPos();
    const dx = hp.x - c.x, dz = hp.z - c.z;
    return dx * dx + dz * dz < 16 && Math.abs(this.omegaX) < 0.4 && Math.abs(this.omegaZ) < 0.4;
  }

  private startHeist() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.openHours()) { this.game.hud.toast('HOOK HEIST CLOSED', 'Heists run 17:00-23:00'); return; }
    this.active = true; this.lifting = false; this.lifted = 0; this.idx = 0; this.timeLeft = RUN_SECS;
    for (const c of this.containers) {
      c.taken = false;
      c.mesh.position.set(c.x, 0, c.z);
      c.mat.emissive.setHex(0x000000); c.mat.emissiveIntensity = 0.4;
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'crane-hook-heist', text: 'Catch the hook at the swing peak - lift 4 containers' });
    this.game.hud.toast('HOOK HEIST!', 'Catch the hook at the swing peak on each container');
    this.playSound('bong_001.ogg', 0.5);
  }

  private tryCatch() {
    if (!this.active || this.lifting || this.idx >= this.containers.length) return;
    const c = this.containers[this.idx];
    if (this.aligned(c)) {
      this.lifting = true; this.liftT = 0;
      this.game.hud.toast(`CAUGHT! CONTAINER ${this.idx + 1}`, 'Hooked at the peak - lifting');
      this.playSound('confirmation_001.ogg', 0.55);
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - DROP_PENALTY);
      try { this.game.wanted?.addHeat?.(DROP_HEAT); } catch { /* heat optional */ }
      this.game.hud.toast('DROPPED LOAD!', 'The swing was not aligned - 10 seconds off, +15 heat');
      this.playSound('error_001.ogg', 0.5);
    }
  }

  private completeLift() {
    const c = this.containers[this.idx];
    c.taken = true; this.lifted++;
    const slotX = CX - 25, slotZ = CZ + 6 + this.lifted * 4.2;
    c.mesh.position.set(slotX, 0, slotZ);
    c.mat.emissive.setHex(0x3cdc5a); c.mat.emissiveIntensity = 0.7;
    this.hookLen = HOOK_LEN; this.lifting = false;
    this.game.bus.emit('cash', { amount: PAY.job, reason: `crane hook container ${this.idx + 1}` });
    this.game.hud.toast(`CONTAINER ${this.idx + 1} LIFTED!`, `+${PAY.job} dollars - ${this.lifted}/4 banked`);
    this.playSound('confirmation_002.ogg', 0.55);
    if (this.lifted >= 4) { this.finish(true); return; }
    this.idx++;
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false; this.lifting = false;
    if (ok) {
      this.wins++; try { localStorage.setItem('havocbay-crane-hook', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'crane hook heist - all four containers' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'crane-hook-heist', text: 'All four containers lifted on the swing' });
      this.game.hud.toast('HEIST BANKED!', `All four containers - +${PAY.heist} dollars heist bonus`);
      this.playSound('confirmation_002.ogg', 0.6);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crane-hook-heist', text: `Heist over - ${this.lifted}/4 containers lifted` });
      this.game.hud.toast('HEIST OVER', `${this.lifted}/4 containers - banked lifts keep their pay`);
    }
    this.setHud('');
  }

  stop(ok = false, why = '') { if (this.active) { if (why) this.game.hud.toast('HOOK HEIST', why); this.finish(ok); } }
  start() { this.startHeist(); }
  busy(): boolean { return this.active; }

  private playSound(file: string, volume: number) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume, position: _v.set(CX, this.gy + 1.5, CZ) }); } catch { /* audio optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  fixedUpdate(dt: number) {
    if (this.disposed || dt <= 0 || dt > 0.1) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) return;
    // Trolley ping-pongs along the beam; its acceleration pumps the pendulum.
    this.trolleyX += this.trolleyDir * TROLLEY_SPEED * dt;
    if (this.trolleyX > CX + TROLLEY_HALF) { this.trolleyX = CX + TROLLEY_HALF; this.trolleyDir = -1; this.omegaX -= 0.55; } // end-stop kick pumps the swing
    if (this.trolleyX < CX - TROLLEY_HALF) { this.trolleyX = CX - TROLLEY_HALF; this.trolleyDir = 1; this.omegaX += 0.55; }
    this.trolleyVel = this.trolleyDir * TROLLEY_SPEED;
    // Pendulum: gravity + damping + a gentle drive (G2 balance core, as a crane hook).
    this.omegaX += (-Math.sin(this.thetaX) * 1.15 - this.omegaX * 0.12 + Math.sin(this.game.time * 0.55) * 0.12) * dt;
    this.thetaX += this.omegaX * dt;
    this.omegaZ += (-Math.sin(this.thetaZ) * 1.15 - this.omegaZ * 0.12 - Math.sin(this.game.time * 0.7) * 0.08) * dt;
    this.thetaZ += this.omegaZ * dt;
    if (Math.abs(this.thetaX) > 0.55) { this.thetaX = Math.sign(this.thetaX) * 0.55; this.omegaX *= 0.5; }
    if (Math.abs(this.thetaZ) > 0.3) { this.thetaZ = Math.sign(this.thetaZ) * 0.3; this.omegaZ *= 0.5; }
    // Lift: shorten the cable, carry the container on the hook tip.
    if (this.lifting && this.idx < this.containers.length) {
      this.hookLen = Math.max(LIFT_LEN, HOOK_LEN - this.liftT * 2.2);
      const hp = this.hookPos();
      const c = this.containers[this.idx];
      c.mesh.position.set(hp.x, Math.max(0, hp.y - 2.72), hp.z);
    }
    this.trolley.position.set(this.trolleyX, PIVOT_Y + 0.55, PIVOT_Z);
    this.hookGroup.position.set(this.trolleyX, PIVOT_Y, PIVOT_Z);
    this.hookGroup.rotation.set(this.thetaZ, 0, -this.thetaX);
    if (this.hookLen !== this.lastLen) {
      this.lastLen = this.hookLen;
      this.cable.scale.y = this.hookLen;
      this.cable.position.y = -this.hookLen / 2;
      this.hookBlock.position.y = -this.hookLen;
    }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const open = this.openHours();

    if (!this.active) {
      this.startRing.set(CX, this.gy + 0.09, CZ + 8, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.startRing.setVisible(near);
      this.targetRing.setVisible(false);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = open ? '#ff8a2a' : '#888888'; this.blip.size = 9;
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && open && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
        (this.game as any).interact?.offer({
          id: 'crane-hook-start', x: CX, y: this.gy + 1, z: CZ + 8, r: 10, priority: 4, vehicleOk: true,
          label: `Crane Hook Heist - 4 containers, all 4 pays ${PAY.heist} dollars`,
          act: () => this.startHeist(),
        });
      }
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 1600) {
        this.setHud(open ? `HOOK HEIST - ride the pendulum, catch at the peak - wins ${this.wins}` : `HOOK HEIST - closed, heists 17:00-23:00 (now ${Math.floor(this.game.gfx.timeOfDay)}:00)`);
      } else this.setHud('');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    if (this.game.dead) { this.finish(false); return; }

    if (this.lifting) {
      this.liftT += dt;
      if (this.liftT >= 2.2) this.completeLift();
      this.setHud(`LIFTING CONTAINER ${this.idx + 1} - ${this.lifted}/4 - ${Math.ceil(this.timeLeft)}s left`);
      return;
    }

    const c = this.containers[this.idx];
    const hp = this.hookPos();
    const align = this.aligned(c);
    if (align !== this.lastAlign) {
      this.lastAlign = align;
      this.targetRing.setColor(align ? 0x3cdc5a : 0xffc833);
    }
    this.targetRing.set(c.x, this.gy + 0.09, c.z, align ? 4.4 + Math.sin(this.game.time * 12) * 0.3 : 3.6);
    this.targetRing.setVisible(true);
    const glow = align ? 1.6 : 0.6;
    if (glow !== this.lastHookGlow) { this.lastHookGlow = glow; this.hookMat.emissiveIntensity = glow; }
    this.blip.x = c.x; this.blip.z = c.z; this.blip.color = align ? '#3cdc5a' : '#ff8a2a'; this.blip.size = 11;
    this.game.frameBlips.push(this.blip);
    if (!this.game.dead && (p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 144) {
      (this.game as any).interact?.offer({
        id: 'crane-hook-catch', x: c.x, y: this.gy + 1.2, z: c.z, r: 12, priority: 6, vehicleOk: true,
        label: align ? `CATCH THE HOOK - AT THE PEAK! container ${this.idx + 1}` : `Catch the hook - wait for the swing over container ${this.idx + 1}`,
        act: () => this.tryCatch(),
      });
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`HOOK ${this.lifted}/4 - ${mins}:${String(secs).padStart(2, '0')} LEFT - ${align ? 'AT THE PEAK - CATCH NOW' : `hook ${Math.max(0, Math.round(Math.hypot(hp.x - c.x, hp.z - c.z)))}m away`}`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, lifting: this.lifting, lifted: this.lifted,
      container: this.idx + 1, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      trolleyX: Math.round(this.trolleyX * 10) / 10, thetaX: Math.round(this.thetaX * 100) / 100,
      omegaX: Math.round(this.omegaX * 100) / 100, hookLen: Math.round(this.hookLen * 10) / 10,
      open: this.openHours(), wins: this.wins, hasTruck: !!this.truck, x: CX, z: CZ, gy: Math.round(this.gy * 10) / 10,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.lifting = false;
    if (this.truck && !this.truck.destroyed && this.game.player.vehicle !== this.truck) {
      try { this.game.removeVehicle(this.truck); } catch { /* already gone */ }
    }
    this.truck = null;
    try { this.cones?.dispose(); this.startRing?.remove(); this.targetRing?.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).craneHookHeist;
  }
}
