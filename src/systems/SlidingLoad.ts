import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props, type PropKind } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 176, CZ = -190; // pavement 12 m off the x=164 street
const BAY_X = CX, BAY_Z = CZ; // flatbed parked on the pavement, clear of the lanes
const NEAR = 300;
const RUN_S = 240;
const LAT_LIM = 0.55, LONG_LIM = 1.9, CENTRE = 0.5;
const DROPS: { x: number; z: number }[] = [
  { x: 175, z: -164 }, { x: 175, z: -123 }, { x: 175, z: -82 }, { x: 175, z: -41 }, // all ahead of the truck, no turn back
];

export class SlidingLoad implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // gantry + drop dressing + flatbed: run only
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: BAY_X, z: BAY_Z, color: '#ffd23f', size: 9 };
  private ring!: InstHandle;
  private crate!: THREE.Group;
  private truck: Vehicle | null = null;
  private fallbackBed: THREE.Group | null = null;
  private crateGeos: THREE.BufferGeometry[] = [];
  private staticGeos: THREE.BufferGeometry[] = [];
  private staticParts: Record<'lit' | 'metal' | 'glow', THREE.BufferGeometry[]> = { lit: [], metal: [], glow: [] };
  private runParts: Record<'lit' | 'metal' | 'glow', THREE.BufferGeometry[]> = { lit: [], metal: [], glow: [] };
  private myGeos: THREE.BufferGeometry[] = [];

  private running = false;
  private timeLeft = 0;
  private dropIdx = 0;
  private perfect = 0;
  private offs = 0;
  private centreAcc = 0;
  private fallT = 0;
  private fallX = 0; private fallZ = 0; private fallSide = 1;
  private ox = 0; private oz = 0;
  private vox = 0; private voz = 0;
  private prevYaw = 0; private prevSpeed = 0;
  private hasPrev = false;
  private dropChecked = false;

  private _fwd = new THREE.Vector3();
  private _pos = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).slidingLoad = this;
    this.group.name = 'sliding-load';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  // Static props are baked into one merged mesh per material bucket (lit / metal / glow);
  // text signs keep only their sign plane (distinct texture material each).
  private addStatic(kind: PropKind, x: number, z: number, rotY: number, color?: number, run = false) {
    const b = props.geometry(kind, color);
    const m = new THREE.Matrix4().compose(new THREE.Vector3(x, 0, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotY), new THREE.Vector3(1, 1, 1));
    const dest = run ? this.runParts : this.staticParts;
    for (const k of ['lit', 'metal', 'glow'] as const) {
      const src = b[k]; if (!src) continue;
      const c = src.clone(); c.applyMatrix4(m); dest[k].push(c);
    }
  }
  private addTextProp(kind: PropKind, o: { x: number; y: number; z: number; rotY: number; text: string; color: number }, run = false) {
    const g = props.add(run ? this.runGroup : this.group, kind, o);
    for (const child of [...g.children]) {
      const mesh = child as THREE.Mesh;
      if (!(mesh.isMesh && (mesh.material as THREE.Material).name === 'props:sign')) g.remove(child);
    }
  }
  private buildMerged(src: Record<'lit' | 'metal' | 'glow', THREE.BufferGeometry[]>, parent: THREE.Object3D) {
    const matsByBucket = {
      lit: mats.std({ vertexColors: true, roughness: 0.75 }),
      metal: mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.6 }),
      glow: mats.basic({ vertexColors: true }),
    } as const;
    for (const k of ['lit', 'metal', 'glow'] as const) {
      const parts = src[k]; if (!parts.length) continue;
      const geo = mergeGeometries(parts, false);
      if (geo) {
        parts.forEach((p) => p.dispose());
        this.staticGeos.push(geo);
        const mesh = new THREE.Mesh(geo, matsByBucket[k]);
        mesh.castShadow = k === 'lit'; mesh.receiveShadow = k === 'lit';
        mesh.matrixAutoUpdate = false; mesh.updateMatrix();
        parent.add(mesh);
      } else {
        for (const p of parts) {
          this.staticGeos.push(p);
          const mesh = new THREE.Mesh(p, matsByBucket[k]);
          mesh.castShadow = k === 'lit'; mesh.receiveShadow = k === 'lit';
          mesh.matrixAutoUpdate = false; mesh.updateMatrix();
          parent.add(mesh);
        }
      }
    }
  }
  private vpart(src: THREE.BufferGeometry[], geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
    const g = geo.toNonIndexed();
    const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(1, 1, 1));
    g.applyMatrix4(m);
    const c = new THREE.Color(hex), n = g.attributes.position.count, arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    src.push(g);
  }
  private buildCart() {
    const lit: THREE.BufferGeometry[] = [], glow: THREE.BufferGeometry[] = [];
    // hand-cart bed on two big spoked wheels, load tilted a little too far
    this.vpart(lit, new THREE.BoxGeometry(2.0, 0.14, 2.7), 0x6b4a33, CX, 0.68, CZ, 0, 0, 0.07);
    this.vpart(lit, new THREE.BoxGeometry(2.0, 0.1, 2.7), 0x8a6a44, CX, 0.78, CZ, 0, 0, 0.07);
    for (const sx of [-1.05, 1.05]) {
      this.vpart(lit, new THREE.TorusGeometry(0.55, 0.055, 8, 20), 0x4a3524, CX + sx, 0.55, CZ + 1.05, 0, Math.PI / 2, 0);
      this.vpart(lit, new THREE.TorusGeometry(0.55, 0.055, 8, 20), 0x4a3524, CX + sx, 0.55, CZ - 1.05, 0, Math.PI / 2, 0);
      for (const zz of [1.05, -1.05]) for (let s = 0; s < 6; s++) {
        this.vpart(lit, new THREE.BoxGeometry(0.045, 1.02, 0.045), 0x9a7a52, CX + sx, 0.55, CZ + zz, 0, 0, s * Math.PI / 3);
      }
      this.vpart(lit, new THREE.CylinderGeometry(0.12, 0.12, 0.16, 10).rotateZ(Math.PI / 2), 0xb8924e, CX + sx, 0.55, CZ + 1.05);
      this.vpart(lit, new THREE.CylinderGeometry(0.12, 0.12, 0.16, 10).rotateZ(Math.PI / 2), 0xb8924e, CX + sx, 0.55, CZ - 1.05);
    }
    // roped trunks + rolled carpet + grandfather clock, leaning into the tilt
    this.vpart(lit, new THREE.BoxGeometry(0.95, 0.5, 1.3), 0x5d3a26, CX - 0.35, 1.12, CZ - 0.55, 0, 0.12, 0.1);
    this.vpart(lit, new THREE.BoxGeometry(0.85, 0.45, 1.1), 0x7a5236, CX + 0.3, 1.15, CZ + 0.45, 0, -0.1, 0.1);
    this.vpart(lit, new THREE.BoxGeometry(0.1, 0.52, 1.32), 0x2e2a26, CX - 0.35, 1.12, CZ - 0.55, 0, 0.12, 0.1);
    this.vpart(lit, new THREE.CylinderGeometry(0.27, 0.27, 1.9, 12).rotateX(Math.PI / 2), 0x8d4f3f, CX - 0.55, 1.15, CZ + 0.1, 0.08, 0, 0.1);
    this.vpart(lit, new THREE.BoxGeometry(0.72, 1.6, 0.38), 0x3f2d20, CX + 0.45, 1.55, CZ - 0.7, 0, -0.06, 0.08);
    this.vpart(lit, new THREE.BoxGeometry(0.6, 0.5, 0.06), 0xefe4cc, CX + 0.45, 1.85, CZ - 0.7, 0, -0.06, 0.08);
    this.vpart(glow, new THREE.BoxGeometry(0.5, 0.4, 0.05), 0xffd98a, CX + 0.45, 1.85, CZ - 0.5, 0, -0.06, 0.08);
    this.vpart(lit, new THREE.BoxGeometry(0.08, 0.08, 2.8), 0xd8c9a0, CX - 0.1, 1.45, CZ, 0, 0, 0.1);
    this.vpart(lit, new THREE.BoxGeometry(2.1, 0.08, 0.08), 0xd8c9a0, CX, 1.5, CZ + 0.85, 0, 0, 0.07);
    const parts: Record<'lit' | 'metal' | 'glow', THREE.BufferGeometry[]> = { lit, metal: [], glow };
    const matsByBucket = { lit: mats.std({ vertexColors: true, roughness: 0.8 }), metal: mats.std({ vertexColors: true }), glow: mats.basic({ vertexColors: true }) } as const;
    for (const k of ['lit', 'glow'] as const) {
      const geo = mergeGeometries(parts[k], false); if (!geo) continue;
      parts[k].forEach((p) => p.dispose()); this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, matsByBucket[k]); mesh.castShadow = k === 'lit'; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sign = props.add(this.group, 'sign', { x: CX + 1.35, y: 0.15, z: CZ - 1.1, rotY: -Math.PI / 2, text: 'OKAFOR\nCARRIERS', color: 0x6b4a33 });
    sign.scale.setScalar(0.6);
  }
  private build() {
    this.group.add(this.runGroup);
    this.runGroup.visible = false;
    this.addStatic('lamp', 152, CZ - 6, 0);
    this.addStatic('lamp', 176, CZ - 6, 0);
    props.add(this.runGroup, 'gantrywide', { x: 164, z: CZ, rotY: 0, text: 'SLIDING LOAD', color: 0xffb020 }); // arch over the road, run only
    this.addStatic('cones', 152, CZ + 11, 0, undefined, true);
    DROPS.forEach((d, i) => { // drop dressing on the west pavement, run only
      this.addStatic('crates', 152, d.z + 12, 0.35, 0xffb020, true);
      this.addStatic('pallets', 152, d.z - 12, -0.25, undefined, true);
      this.addStatic('lamp', 152, d.z - 12, 0, undefined, true);
      this.addTextProp('neon', { x: 152, y: 3.4, z: d.z + 12, rotY: Math.PI / 2, text: `DROP ${i + 1}`, color: 0xffb020 }, true);
    });
    this.buildMerged(this.staticParts, this.group);
    this.buildMerged(this.runParts, this.runGroup);
    this.buildCart();
    this.ring = inst.add('ring', { x: BAY_X, y: 0.06, z: BAY_Z, scale: 3, color: 0xffd23f, owner: this.group });
    this.buildCrate();
    this.crate.visible = false;
  }

  private buildCrate() {
    const g = new THREE.Group();
    g.name = 'sliding-load-crate';
    const mk = (geo: THREE.BufferGeometry) => { this.crateGeos.push(geo); return geo; };
    const body = new THREE.Mesh(mk(new THREE.BoxGeometry(1.1, 0.9, 1.1)), mats.look('wood'));
    body.position.y = 0.45; body.castShadow = false;
    const top = new THREE.Mesh(mk(new THREE.BoxGeometry(1.16, 0.08, 1.16)), mats.std({ color: 0xb5651d, roughness: 0.7 }));
    top.position.y = 0.94;
    const trim = new THREE.Mesh(mk(new THREE.BoxGeometry(1.13, 0.12, 1.13)), mats.std({ color: 0x8a4a12, roughness: 0.8 }));
    trim.position.y = 0.12;
    const strapMat = mats.std({ color: 0x333333, roughness: 0.6, metalness: 0.4 });
    const s1 = new THREE.Mesh(mk(new THREE.BoxGeometry(0.09, 0.92, 1.14)), strapMat); s1.position.set(-0.3, 0.46, 0);
    const s2 = s1.clone(); s2.position.x = 0.3;
    const lamp = new THREE.Mesh(mk(new THREE.BoxGeometry(0.2, 0.14, 0.2)), mats.basic({ color: 0xffd23f }));
    lamp.position.set(0, 1.05, 0);
    g.add(body, top, trim, s1, s2, lamp);
    g.userData.noBatch = true;
    this.group.add(g);
    this.crate = g;
  }

  private spawnFlatbed() {
    const kind = 'truck-flat' in VEHICLE_SPECS ? 'truck-flat' : 'delivery-flat' in VEHICLE_SPECS ? 'delivery-flat' : 'truck';
    try {
      if (typeof (this.game as any).spawnVehicle === 'function') {
        this.truck = this.game.spawnVehicle(kind, new THREE.Vector3(BAY_X, 0.9, BAY_Z), 0, 0xff8c1a);
        this.truck.input.handbrake = true;
        return;
      }
    } catch { this.truck = null; }
    this.fallbackBed = new THREE.Group();
    const bed = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.25, 5.2), mats.std({ color: 0x555c66, roughness: 0.5, metalness: 0.6 }));
    bed.position.y = 0.85;
    const cab = new THREE.Mesh(new THREE.BoxGeometry(2.1, 1.3, 1.6), mats.std({ color: 0xff8c1a, roughness: 0.4, metalness: 0.4 }));
    cab.position.set(0, 1.45, 2.6);
    const wheelGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.3, 12).rotateZ(Math.PI / 2);
    this.crateGeos.push(wheelGeo);
    for (const [x, z] of [[-1.05, 1.7], [1.05, 1.7], [-1.05, -1.7], [1.05, -1.7]] as const) {
      const w = new THREE.Mesh(wheelGeo, mats.std({ color: 0x1a1a1a, roughness: 0.9 }));
      w.position.set(x, 0.42, z); this.fallbackBed.add(w);
    }
    this.fallbackBed.add(bed, cab);
    this.fallbackBed.position.set(BAY_X, 0, BAY_Z);
    this.fallbackBed.rotation.y = Math.PI / 2;
    this.fallbackBed.userData.noBatch = true;
    this.group.add(this.fallbackBed);
  }

  private sourceVehicle(): Vehicle | null {
    if (this.truck && !this.truck.destroyed) return this.game.player.vehicle === this.truck ? this.truck : this.truck;
    return this.game.player.vehicle ?? null;
  }

  start() { this.startRun(); }
  busy() { return this.running; }

  private startRun() {
    if (this.running) return;
    if (!this.truck) this.spawnFlatbed();
    this.running = true;
    this.runGroup.visible = true;
    this.crate.visible = true;
    this.timeLeft = RUN_S;
    this.dropIdx = 0; this.perfect = 0; this.offs = 0;
    this.ox = 0; this.oz = 0; this.vox = 0; this.voz = 0;
    this.fallT = 0; this.hasPrev = false; this.dropChecked = false;
    this.ring.setVisible(true);
    this.blip.x = DROPS[0].x; this.blip.z = DROPS[0].z;
    this.updateRing();
    this.game.bus.emit('mission', { kind: 'start', id: 'sliding-load', text: 'Keep the crate centred through 4 drops' });
    this.game.hud.toast('SLIDING LOAD', 'Gentle S-curves only - sharp turns toss the crate');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  stop(pass: boolean) {
    if (!this.running) return;
    this.running = false;
    this.runGroup.visible = false;
    this.crate.visible = false;
    this.despawnFlatbed();
    this.ring.setVisible(true);
    this.setHud('');
    this.game.bus.emit('mission', { kind: pass ? 'pass' : 'fail', id: 'sliding-load' });
  }
  private despawnFlatbed() {
    if (this.truck && !this.truck.destroyed && this.game.player.vehicle !== this.truck) {
      try { this.game.removeVehicle(this.truck); } catch { /* already gone */ }
    }
    this.truck = null;
    if (this.fallbackBed) { this.group.remove(this.fallbackBed); this.fallbackBed = null; }
  }

  private finish() {
    const gig = this.perfect >= 4;
    if (gig) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'sliding load gig' });
      this.game.hud.toast('GIG COMPLETE', `All 4 centred - +${PAY.gig} dollars`);
    } else if (this.perfect > 0) {
      this.game.hud.toast('RUN DONE', `${this.perfect} of 4 drops centred`);
    } else {
      this.game.hud.toast('RUN FAILED', 'No centred drops');
    }
    this.stop(this.perfect > 0);
  }

  private updateRing() {
    const d = DROPS[this.dropIdx];
    if (d) this.ring.set(d.x, 0.06, d.z, 3);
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
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const aboard = !this.truck || this.game.player.vehicle === this.truck, at = DROPS[this.dropIdx];
    if (this.running) { this.blip.x = aboard && at ? at.x : BAY_X; this.blip.z = aboard && at ? at.z : BAY_Z; this.game.frameBlips.push(this.blip); }
    this.offer();
    if (!this.running) { if (!this.nearStart()) this.setHud(''); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.game.hud.toast('TIME UP', `Crate held ${this.perfect} of 4 drops`); this.stop(false); return; }
    this.centreAcc += dt;
    if (this.centreAcc >= 1) {
      this.centreAcc = 0;
      this.checkDrop();
    }
    const off = Math.hypot(this.ox, this.oz);
    const warn = this.fallT > 0 ? 'CRATE OFF THE BED!' : off > 0.45 ? 'CRATE SLIDING - EASE OFF THE STEER' : Math.abs(this.ox) < 0.5 ? 'CENTRED' : 'RE-CENTRE';
    if (!aboard) this.setHud(`SLIDING LOAD  get in the orange truck  ${Math.ceil(this.timeLeft)}s`);
    else this.setHud(`SLIDING LOAD  Drop ${this.dropIdx + 1}/4  ${Math.ceil(this.timeLeft)}s  Crate ${this.fallT > 0 ? 'OFF BED' : warn}  stop in the ring`);
  }

  private nearStart(): boolean {
    const p = this.game.player.position;
    return (p.x - BAY_X) ** 2 + (p.z - BAY_Z) ** 2 < 100;
  }

  private offer() {
    const p = this.game.player.position;
    if (this.game.dead || !this.nearStart()) return;
    if (this.running) return;
    const h = this.game.gfx.timeOfDay;
    if (h < 10 || h >= 18) {
      this.setHud('SLIDING LOAD  10:00-18:00');
      (this.game as any).interact?.offer({
        id: 'sliding-load-closed', x: BAY_X, y: 1, z: BAY_Z, r: 8, priority: 3, vehicleOk: true,
        label: 'Sliding Load - closed, opens 10:00',
        act: () => this.game.hud.toast('CLOSED', 'Sliding Load runs 10:00-18:00'),
      });
      return;
    }
    this.setHud('');
    (this.game as any).interact?.offer({
      id: 'sliding-load-start', x: BAY_X, y: 1, z: BAY_Z, r: 8, priority: 5, vehicleOk: true,
      label: `Sliding Load - 4 drops, up to ${PAY.job + PAY.gig} dollars`,
      act: () => this.startRun(),
    });
  }

  private checkDrop() {
    if (this.fallT > 0 || this.dropIdx >= DROPS.length || this.dropChecked) return;
    const v = this.sourceVehicle();
    const p = v ? v.position : this.game.player.position;
    const d = DROPS[this.dropIdx];
    if ((p.x - d.x) ** 2 + (p.z - d.z) ** 2 > 36) return;
    if (v && Math.abs(v.speedKmh) > 14) return;
    this.dropChecked = true;
    const centred = Math.abs(this.ox) < CENTRE && Math.abs(this.oz) < CENTRE;
    if (centred) {
      this.perfect++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'sliding load drop' });
      this.game.hud.toast(`DROP ${this.dropIdx + 1} CENTRED`, `+${PAY.job} dollars`);
    } else {
      this.game.hud.toast(`DROP ${this.dropIdx + 1} OFF CENTRE`, `Crate ${Math.hypot(this.ox, this.oz).toFixed(2)}m from centre - no pay`);
    }
    this.dropIdx++;
    if (this.dropIdx >= DROPS.length) this.finish();
    else { this.dropChecked = false; this.updateRing(); this.blip.x = DROPS[this.dropIdx].x; this.blip.z = DROPS[this.dropIdx].z; }
  }

  fixedUpdate(dt: number) {
    const v = this.sourceVehicle();
    if (this.fallT > 0) {
      this.fallT -= dt;
      this.placeCrate(true);
      if (this.fallT <= 0) { this.ox = 0; this.oz = 0; this.vox = 0; this.voz = 0; }
      return;
    }
    if (!this.running) { this.placeCrate(false); return; }
    if (!v || this.game.player.vehicle !== v) { this.placeCrate(false); return; }
    const yaw = v.yaw;
    const yawRate = this.hasPrev ? (yaw - this.prevYaw) / dt : 0;
    const accel = this.hasPrev ? (v.speed - this.prevSpeed) / dt : 0;
    this.prevYaw = yaw; this.prevSpeed = v.speed; this.hasPrev = true;
    const speed = Math.abs(v.speed);
    // the crate stands by friction and slides only in a hard bend or a hard stop; the straps draw it slowly back to the middle
    const past = (a: number, grip: number) => Math.sign(a) * Math.max(0, Math.abs(a) - grip);
    this.vox += (past(yawRate * speed, 3) * 0.8 - this.ox * 1.2) * dt;
    this.voz += (past(-accel, 4) * 0.5 - this.oz * 1.2) * dt;
    const damp = Math.exp(-2.2 * dt);
    this.vox *= damp; this.voz *= damp;
    this.ox += this.vox * dt; this.oz += this.voz * dt;
    if (Math.abs(this.ox) > LAT_LIM || Math.abs(this.oz) > LONG_LIM) this.crateOff();
    this.placeCrate(false);
  }

  private crateOff() {
    if (this.fallT > 0) return;
    this.fallT = 1.2; this.offs++;
    this.fallSide = this.ox >= 0 ? 1 : -1;
    this.fallX = this.ox; this.fallZ = this.oz;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    try { this.game.wanted?.addHeat?.(25); } catch { /* wanted optional */ }
    this.game.hud.toast('CRATE OFF THE BED', '+25 heat and -10 seconds');
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'sliding-load', text: 'Crate off the bed' });
  }

  private placeCrate(fallen: boolean) {
    const v = this.sourceVehicle();
    if (this.fallbackBed && !this.truck) {
      this.crate.position.set(BAY_X, 1.05, BAY_Z);
      this.crate.rotation.set(0, Math.PI / 2, 0);
      return;
    }
    if (!v) { this.crate.position.set(BAY_X, 1.05, BAY_Z); this.crate.rotation.set(0, Math.PI / 2, 0); return; }
    v.forward(this._fwd);
    this._pos.copy(v.position);
    const rx = this._fwd.z, rz = -this._fwd.x;
    const ox = fallen ? this.fallX : this.ox;
    const oz = fallen ? this.fallZ : this.oz;
    const drop = fallen ? Math.max(0, 1.2 - this.fallT) * 0.7 : 0;
    this.crate.position.set(
      this._pos.x + rx * ox + this._fwd.x * oz,
      this._pos.y + 1.12 - drop,
      this._pos.z + rz * oz + this._fwd.z * oz,
    );
    this.crate.rotation.set(0, v.yaw, fallen ? this.fallSide * 0.35 : -this.vox * 0.06);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, drop: this.dropIdx, perfect: this.perfect, offs: this.offs, ox: this.ox, oz: this.oz, timeLeft: this.timeLeft, truck: !!this.truck };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.stop(false);
    this.despawnFlatbed();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.staticGeos) g.dispose();
    for (const g of this.myGeos) g.dispose();
    for (const g of this.crateGeos) g.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).slidingLoad;
  }
}
