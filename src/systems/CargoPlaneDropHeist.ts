import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

const CX = 505, CZ = -270; // empty ground east of the x=492 road; old spot has the glass works
const NEAR = 400;
const OPEN_FROM = 21, OPEN_TO = 3;
const RUN_S = 300;
const DROP_EVERY = 13;
const PLANE_H = 55, PLANE_R = 95, PLANE_OMEGA = 0.14;
const RED_TIME = 20;
const RIG_HOLD = 1.5;

interface Crate {
  idx: number; x: number; z: number; y: number;
  fromX: number; fromZ: number; fallT: number; landed: boolean;
  rigged: boolean; lost: boolean; redT: number; group: THREE.Group;
}

const SPOTS: { dx: number; dz: number; red: boolean }[] = [
  { dx: -25, dz: 15, red: true },
  { dx: 28, dz: -12, red: false },
  { dx: 30, dz: 20, red: true },
  { dx: -30, dz: -22, red: false },
];

export class CargoPlaneDropHeist implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // apron slab + poles only while a run is on
  private planeGroup = new THREE.Group();
  private disposed = false;
  private gy = 0;
  private state: 'idle' | 'running' | 'escape' | 'done' = 'idle';
  private t = 0;
  private nextDrop = 0;
  private drops = 0;
  private rigged = 0;
  private lost = 0;
  private crates: Crate[] = [];
  private planeAng = 0;
  private patrol: any = null;
  private patrolWp = 0;
  private van: any = null;
  private vanX = CX + 30;
  private vanZ = CZ + 30;
  private blip: Blip = { x: CX, z: CZ, color: '#38c8ff', size: 9 };
  private ring: InstHandle;
  private redRings: InstHandle[] = [];
  private targetRing: InstHandle;
  private beacon: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];

  constructor(private game: Game) {
    (game as any).cargoPlaneDropHeist = this;
    this.group.name = 'cargo-plane-drop-heist';
    this.planeGroup.name = 'cargo-plane';
    this.planeGroup.visible = false;
    this.runGroup.visible = false;
    this.group.add(this.runGroup, this.planeGroup);
    game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = Math.max(0, y); } catch { /* flat fallback */ }
    this.buildStatic();
    this.buildPlane();
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 9, color: 0x38c8ff, owner: this.group });
    this.beacon = inst.add('beam', { x: CX, y: this.gy, z: CZ, sy: 26, color: 0x38c8ff, owner: this.group });
    this.targetRing = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 4, color: 0xffd23f, owner: this.group });
    this.targetRing.setVisible(false);
    for (const s of SPOTS) if (s.red) { const r = inst.add('ringThin', { x: CX + s.dx, y: this.gy + 0.05, z: CZ + s.dz, scale: 14, color: 0xff3344, owner: this.group }); r.setVisible(false); this.redRings.push(r); }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'cargo-drop', name: 'CARGO DROP', glyph: 'C', bg: '#7a4a1f',
      rows: () => [
        { t: 'Night Cargo Drop', s: this.state === 'idle' ? `Open ${OPEN_FROM}:00-${OPEN_TO}:00 at the airfield` : this.state === 'escape' ? 'Drive the van clear of the field!' : `Rigging crates: ${this.rigged}/4`, c: '#ffd23f' },
        { t: 'Start a drop', s: `${PAY.petty} dollars per crate`, act: () => this.start() },
      ],
    });
  }

  private tint(g: THREE.BufferGeometry, hex: number) {
    const c = new THREE.Color(hex);
    const n = (g.attributes.position.count ?? 0) * 3;
    const arr = new Float32Array(n);
    for (let i = 0; i < arr.length; i += 3) { arr[i] = c.r; arr[i + 1] = c.g; arr[i + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return g;
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (yaw) g.applyQuaternion(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw));
      g.translate(x, y, z);
      parts.push(this.tint(g, hex));
    };
    // Apron slab + poles: run only, so idle ground stays bare grass.
    add(26, 0.25, 20, CX - 8, this.gy + 0.12, CZ + 6, 0x4a4f57);
    add(18, 0.25, 14, CX + 22, this.gy + 0.12, CZ - 18, 0x3d434c);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      add(0.35, 7, 0.35, CX + Math.cos(a) * 26, this.gy + 3.5, CZ + Math.sin(a) * 26, 0x8a8f96);
      add(1.1, 0.25, 1.1, CX + Math.cos(a) * 26, this.gy + 7.1, CZ + Math.sin(a) * 26, 0xffe08a);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    // The one idle thing to see: a tarped crate stack and a sign.
    const stack: THREE.BufferGeometry[] = [];
    const stackBox = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.applyQuaternion(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.4));
      g.translate(x, y, z);
      stack.push(this.tint(g, hex));
    };
    stackBox(4.5, 2.6, 3.4, CX - 28, this.gy + 1.3, CZ + 11, 0x5a6b4a);
    stackBox(4.5, 2.2, 3.4, CX - 27, this.gy + 3.7, CZ + 10, 0x46603c);
    const stackGeo = mergeGeometries(stack, false);
    stack.forEach((g) => g.dispose());
    if (stackGeo) {
      this.myGeos.push(stackGeo);
      const mesh = new THREE.Mesh(stackGeo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'sign', { x: CX - 4, z: CZ + 12, text: 'CARGO DROP', color: 0x8a6a3a });
  }

  private buildPlane() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z);
      parts.push(this.tint(g, hex));
    };
    add(3.4, 3.4, 20, 0, 0, 0, 0x9aa2ab);            // fuselage
    add(2.6, 2.4, 3.2, 0, 0.4, 11.4, 0xd8dee6);       // nose
    add(24, 0.5, 3.6, 0, 0.8, 1, 0x6d7680);           // main wing
    add(10, 0.45, 2.6, 0, 1.1, -9, 0x6d7680);         // tailplane
    add(0.45, 3.2, 3, 0, 1.8, -9.4, 0xd8453c);        // fin
    add(1.5, 1.5, 4.4, -13, 0.8, 1, 0x4a525c);        // engines
    add(1.5, 1.5, 4.4, 13, 0.8, 1, 0x4a525c);
    add(2.6, 2.6, 0.3, 0, -0.4, 2, 0xffd23f);         // cargo door glow
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.25 }));
    mesh.castShadow = false;
    this.planeGroup.add(mesh);
    const lamp = mats.unique({ color: 0xff4040, emissive: 0xff2222, emissiveIntensity: 2 });
    this.myMats.push(lamp);
    const lampGeo = new THREE.SphereGeometry(0.45, 10, 8);
    this.myGeos.push(lampGeo);
    const beaconMesh = new THREE.Mesh(lampGeo, lamp);
    beaconMesh.position.set(0, 2.6, -1);
    this.planeGroup.add(beaconMesh);
    (this.planeGroup as any)._lamp = lamp;
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_FROM || h < OPEN_TO; }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return Math.max(0, y); } catch { /* flat */ }
    return this.gy;
  }

  private start() {
    if (this.state !== 'idle' || this.game.dead || !this.open()) return;
    this.cleanupRun();
    this.state = 'running';
    this.t = 0; this.nextDrop = 4; this.drops = 0; this.rigged = 0; this.lost = 0;
    this.planeGroup.visible = true;
    this.runGroup.visible = true;
    for (const r of this.redRings) r.setVisible(true);
    this.planeAng = Math.random() * Math.PI * 2;
    this.vanX = CX + 30; this.vanZ = CZ + 30;
    this.van = this.spawnCar('van', this.vanX, this.vanZ, -Math.PI / 4, 0xffd23f);
    this.game.bus.emit('mission', { kind: 'start', id: 'cargo-plane-drop', text: 'Cargo drop: rig 4 crates' });
    this.game.wanted?.addHeat(50);
    this.game.hud.toast('CARGO DROP!', 'A plane is circling - rig every crate');
    this.audio('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', CX, CZ);
  }

  private spawnCar(kind: string, x: number, z: number, yaw: number, color: number) {
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, this.groundY(x, z) + 0.9, z), yaw, color);
      v.input.handbrake = true;
      return v;
    } catch { return null; }
  }

  private cleanupRun() {
    for (const c of this.crates) this.group.remove(c.group);
    this.crates = [];
    this.dropVanAndPatrol();
    this.planeGroup.visible = false;
    this.runGroup.visible = false;
    this.targetRing.setVisible(false);
    for (const r of this.redRings) r.setVisible(false);
  }

  private dropVanAndPatrol() {
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) { try { this.game.removeVehicle(this.van); } catch { /* already gone */ } }
    this.van = null;
    if (this.patrol && !this.patrol.destroyed && this.game.player.vehicle !== this.patrol) { try { this.game.removeVehicle(this.patrol); } catch { /* already gone */ } }
    this.patrol = null;
  }

  private end(ok: boolean) {
    if (this.state === 'idle') return;
    this.state = 'done';
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'cargo-plane-drop' });
    this.cleanupRun();
    this.setHud('');
    window.setTimeout(() => { if (!this.disposed && this.state === 'done') this.state = 'idle'; }, 4000);
  }

  private audio(path: string, x: number, z: number) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(x, 1, z) }); } catch { /* no audio */ }
  }

  private dropCrate() {
    const spot = SPOTS[this.drops];
    if (!spot) return;
    const px = CX + Math.cos(this.planeAng) * PLANE_R;
    const pz = CZ + Math.sin(this.planeAng) * PLANE_R;
    const g = new THREE.Group();
    const boxGeo = new THREE.BoxGeometry(2.2, 2.2, 2.2).toNonIndexed();
    this.myGeos.push(boxGeo);
    const box = new THREE.Mesh(boxGeo, mats.std({ color: 0xb5893c, roughness: 0.8 }));
    box.position.y = 0;
    const canopyGeo = new THREE.SphereGeometry(2.6, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2);
    this.myGeos.push(canopyGeo);
    const canopy = new THREE.Mesh(canopyGeo, mats.basic({ color: 0xff8c3a }));
    canopy.position.y = 3.4; canopy.scale.y = 0.55;
    g.add(box, canopy);
    g.position.set(px, PLANE_H + this.gy, pz);
    this.group.add(g);
    this.crates.push({ idx: this.drops, x: CX + spot.dx, z: CZ + spot.dz, y: this.gy, fromX: px, fromZ: pz, fallT: 0, landed: false, rigged: false, lost: false, redT: 0, group: g });
    this.drops++;
    this.nextDrop = DROP_EVERY;
    this.audio('/assets/audio/kenney-interface-sounds/drop_002.ogg', px, pz);
  }

  private updatePlane(dt: number) {
    this.planeAng += PLANE_OMEGA * dt;
    const x = CX + Math.cos(this.planeAng) * PLANE_R;
    const z = CZ + Math.sin(this.planeAng) * PLANE_R;
    this.planeGroup.position.set(x, PLANE_H + this.gy, z);
    this.planeGroup.rotation.y = -this.planeAng + Math.PI / 2 + Math.PI;
    this.planeGroup.rotation.z = -0.35;
    const lamp = (this.planeGroup as any)._lamp as THREE.MeshStandardMaterial | undefined;
    if (lamp) lamp.emissiveIntensity = 1.2 + Math.sin(this.t * 6) * 1.2;
  }

  private updateCrates(dt: number) {
    let next: Crate | null = null;
    for (const c of this.crates) {
      if (c.rigged || c.lost) continue;
      if (!c.landed) {
        c.fallT += dt * 9 / PLANE_H;
        const k = Math.min(1, c.fallT);
        c.group.position.set(c.fromX + (c.x - c.fromX) * k, this.gy + PLANE_H * (1 - k), c.fromZ + (c.z - c.fromZ) * k);
        c.group.rotation.y += dt * 0.4;
        if (k >= 1) {
          c.landed = true;
          c.group.position.set(c.x, this.gy + 1.1, c.z);
          c.group.rotation.set(0, 0, 0);
          this.audio('/assets/audio/kenney-impact-sounds/impactGeneric_light_000.ogg', c.x, c.z);
          this.game.hud.toast('CRATE DOWN', `Rig crate ${c.idx + 1} of 4`);
        }
      } else if (!next) {
        next = c;
        if (SPOTS[c.idx]?.red) {
          c.redT += dt;
          if (c.redT >= RED_TIME) {
            c.lost = true; this.lost++;
            this.group.remove(c.group);
            this.game.hud.toast('CRATE LOST', 'Airport staff recovered it');
            this.audio('/assets/audio/kenney-interface-sounds/error_001.ogg', c.x, c.z);
            if (this.rigged + this.lost >= 4) this.finishRun();
          }
        }
      }
    }
    // offer rigging on the earliest landed unrigged crate
    if (next && !this.game.player.vehicle && !this.game.dead) {
      const p = this.game.player.position;
      if ((p.x - next.x) ** 2 + (p.z - next.z) ** 2 < 16) {
        const red = SPOTS[next.idx]?.red;
        (this.game as any).interact?.offer({
          id: `cargo-drop-rig-${next.idx}`, x: next.x, y: 1, z: next.z, r: 4, priority: 6, hold: RIG_HOLD,
          label: red ? `Rig crate ${next.idx + 1} - red zone ${Math.max(0, Math.ceil(RED_TIME - next.redT))}s` : `Rig crate ${next.idx + 1} of 4`,
          act: () => this.rig(next),
        });
      }
    }
    // single blip: next crate (or falling target), else the van in escape
    if (this.state === 'running') {
      const target = next ?? this.crates.find((c) => !c.landed && !c.rigged && !c.lost);
      if (target) { this.blip.x = target.x; this.blip.z = target.z; this.blip.color = SPOTS[target.idx]?.red && target.landed ? '#ff4455' : '#ffd23f'; this.game.frameBlips.push(this.blip); }
      else if (this.drops < 4) { this.blip.x = CX + Math.cos(this.planeAng) * PLANE_R; this.blip.z = CZ + Math.sin(this.planeAng) * PLANE_R; this.blip.color = '#9ad1ff'; this.game.frameBlips.push(this.blip); }
    }
  }

  private rig(c: Crate) {
    if (c.rigged || c.lost || !c.landed || this.state !== 'running') return;
    c.rigged = true; this.rigged++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'rigged cargo crate' });
    this.game.hud.toast(`CRATE ${this.rigged} RIGGED`, `+${PAY.petty} dollars`);
    this.audio('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', c.x, c.z);
    if (this.rigged === 2 && !this.patrol) this.startPatrol();
    if (this.rigged >= 4) this.finishRun();
    else if (this.rigged + this.lost >= 4) this.finishRun();
  }

  private startPatrol() {
    this.patrol = this.spawnCar('police', CX - 70, CZ - 70, Math.PI / 4, 0xffffff);
    this.patrolWp = 0;
    this.game.wanted?.addHeat(60);
    this.game.hud.toast('PATROL SWEEP!', 'A police car is sweeping the field');
    this.audio('/assets/audio/kenney-interface-sounds/drop_001.ogg', CX, CZ);
  }

  private updatePatrol(dt: number) {
    if (!this.patrol || this.patrol.destroyed || this.game.player.vehicle === this.patrol) return;
    const wps: [number, number][] = [[CX - 70, CZ - 70], [CX + 70, CZ - 70], [CX + 70, CZ + 70], [CX - 70, CZ + 70]];
    const [wx, wz] = wps[this.patrolWp];
    const p = this.patrol.position as THREE.Vector3;
    const dx = wx - p.x, dz = wz - p.z;
    const d = Math.hypot(dx, dz);
    if (d < 6) { this.patrolWp = (this.patrolWp + 1) % wps.length; return; }
    const speed = 13;
    try {
      this.patrol.body.setTranslation({ x: p.x + (dx / d) * speed * dt, y: this.groundY(p.x, p.z) + 0.9, z: p.z + (dz / d) * speed * dt }, true);
      this.patrol.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      this.patrol.body.setRotation({ x: 0, y: Math.sin(Math.atan2(dx, dz) / 2), z: 0, w: Math.cos(Math.atan2(dx, dz) / 2) }, true);
    } catch { /* patrol body gone */ }
  }

  private finishRun() {
    if (this.state !== 'running') return;
    this.state = 'escape';
    this.planeGroup.visible = false;
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'cargo-plane-drop', text: 'All crates resolved - escape in the van' });
    this.game.hud.toast('ESCAPE!', 'Drive the blipped van clear of the field');
    this.audio('/assets/audio/kenney-interface-sounds/drop_001.ogg', CX, CZ);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const p = this.game.player.position;
    const pd2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    this.ring.setColor(this.state === 'running' ? 0xffd23f : this.open() ? 0x38c8ff : 0x666666);
    this.beacon.setVisible(this.state === 'running' || this.state === 'escape');
    this.beacon.setColor(this.state === 'running' ? 0xffd23f : 0x333333);
    if (this.state === 'idle') {
      if (pd2 < 36 && !this.game.player.vehicle && !this.game.dead) {
        if (this.open()) {
          (this.game as any).interact?.offer({
            id: 'cargo-plane-drop-start', x: CX, y: 1, z: CZ, r: 6, priority: 5,
            label: `Start cargo drop - ${PAY.petty} dollars a crate`,
            act: () => this.start(),
          });
        } else {
          this.setHud(`CARGO DROP CLOSED - drops run ${OPEN_FROM}:00-${OPEN_TO}:00`);
        }
      } else this.setHud('');
      if (pd2 < 4900) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.open() ? '#38c8ff' : '#888888'; this.game.frameBlips.push(this.blip); }
      return;
    }
    if (this.state === 'done') { this.setHud(''); return; }
    this.t += dt;
    if (this.state === 'running') {
      if (this.t >= RUN_S) {
        this.game.hud.toast('DROP WINDOW CLOSED', 'The plane left without you');
        this.end(false);
        return;
      }
      if (this.drops < 4) {
        this.nextDrop -= dt;
        if (this.nextDrop <= 0) this.dropCrate();
      }
      this.updatePlane(dt);
      this.updateCrates(dt);
      this.updatePatrol(dt);
      const left = Math.max(0, Math.ceil(RUN_S - this.t));
      this.setHud(`CRATES ${this.rigged}/4 RIGGED${this.lost ? ` - ${this.lost} LOST` : ''} - ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left`);
      return;
    }
    // escape
    this.updatePatrol(dt);
    if (this.van) { this.blip.x = this.vanX; this.blip.z = this.vanZ; this.blip.color = '#3cdc5a'; this.game.frameBlips.push(this.blip); }
    this.setHud('DRIVE THE VAN CLEAR OF THE FIELD');
    if (this.van && this.game.player.vehicle === this.van) {
      const d = Math.hypot(p.x - CX, p.z - CZ);
      if (d > 75) {
        const payout = this.lost ? PAY.gig : PAY.big;
        this.game.bus.emit('cash', { amount: payout, reason: 'cargo plane drop heist' });
        this.game.wanted?.addHeat(30);
        this.game.hud.toast('BANKED!', `+${payout} dollars`);
        this.end(true);
      }
    }
  }

  busy(): boolean { return this.state === 'running' || this.state === 'escape'; }

  debug() { return { active: this.state !== 'idle' && this.state !== 'done', visible: this.group.visible, state: this.state, rigged: this.rigged, lost: this.lost, drops: this.drops }; }

  dispose() {
    this.disposed = true;
    this.cleanupRun();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.ring.remove(); this.targetRing.remove(); this.beacon.remove();
    for (const r of this.redRings) r.remove();
    this.hud?.remove();
    delete (this.game as any).cargoPlaneDropHeist;
  }
}
