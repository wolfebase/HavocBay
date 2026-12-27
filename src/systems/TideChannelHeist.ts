import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 437, CZ = 93; // 11 m south of the z=82 road; gates sit 31 m south, clear of every lane
const NEAR = 300;
const HEIST_TIME = 300;
const TIDE_OPEN = 40;
const TIDE_CYCLE = 80;
const OPEN_HOUR = 18, CLOSE_HOUR = 23;
const GATE_DX = [-14, 4, 22, 40];
const GATE_Z = CZ + 31; // gates at x 423..477, z 124: >=11 m from the x=410 and x=492 lanes

interface Gate {
  x: number; z: number;
  ring: InstHandle;
  beam: InstHandle;
  water: THREE.Mesh;
  mat: THREE.MeshStandardMaterial;
  done: boolean;
  failed: number; // seconds of red flash remaining
}

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class TideChannelHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private gates: Gate[] = [];
  private boat!: THREE.Group;
  private boatX = CX;
  private boatTargetX = CX;
  private cones!: InstBatch;
  private startRing!: InstHandle;
  private tideMat = mats.unique({ color: 0x0e3a52, roughness: 0.15, metalness: 0.1, emissive: 0x1a7fa8, emissiveIntensity: 0.6 });
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private active = false;
  private timeLeft = 0;
  private crossed = 0;
  private tidePhase = 0; // seconds into the cycle; < TIDE_OPEN means water is up
  private tideAcc = 0;
  private tideOpen = true;
  private lastTideOpen = true;
  private lastTideLeft = -1;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private disposed = false;

  constructor(private game: Game) {
    (game as any).tideChannelHeist = this;
    this.group.name = 'tide-channel-heist';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3.2, color: 0x35e0ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9be8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private weatherName(): string {
    try { return String((this.game as any).weather?.name ?? 'clear'); } catch { return 'clear'; }
  }

  private build() {
    // Hero dressing: gantry over the start road, neon, crates/barrels/lamp on the sidewalk.
    props.add(this.group, 'gantry', { x: CX, z: CZ + 3, rotY: Math.PI / 2, text: 'TIDE CHANNEL', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ + 5, text: 'TIDE', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX - 8, z: CZ + 6, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: CX + 8, z: CZ + 6, rotY: -0.2 });
    props.add(this.group, 'lamp', { x: CX - 5, z: CZ + 4 });

    // One cone batch for all four gates (two flanks each).
    this.cones = inst.batch(prop('coneUnit'), 16, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35), color: 0xff7722 });
    let ci = 0;
    for (const dx of GATE_DX) {
      for (const s of [-1, 1]) {
        _m.makeTranslation(CX + dx + s * 4.5, 0, GATE_Z + (s > 0 ? 2.5 : -2.5));
        this.cones.setMatrixAt(ci++, _m);
      }
    }
    // Dock planks + canal banks, merged into one mesh.
    const parts: THREE.BufferGeometry[] = [];
    for (const dx of GATE_DX) {
      const dock = new THREE.BoxGeometry(7, 0.3, 3).toNonIndexed();
      dock.translate(CX + dx, 0.15, GATE_Z - 4.5); parts.push(dock);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const dock = new THREE.Mesh(geo, mats.look('wood'));
      dock.receiveShadow = true; dock.matrixAutoUpdate = false; dock.updateMatrix();
      this.group.add(dock);
    }

    // Four gates: water sheet + ring + beam. Colour follows the tide (unique mats).
    for (const dx of GATE_DX) {
      const mat = mats.unique({ color: 0x0e3a52, roughness: 0.15, metalness: 0.1, emissive: 0x1a7fa8, emissiveIntensity: 0.7 });
      this.myMats.push(mat);
      const wg = new THREE.PlaneGeometry(7, 4).toNonIndexed(); wg.rotateX(-Math.PI / 2);
      this.myGeos.push(wg);
      const water = new THREE.Mesh(wg, mat);
      water.position.set(CX + dx, 0.12, GATE_Z); water.receiveShadow = true;
      this.group.add(water);
      const ring = inst.add('ring', { x: CX + dx, y: 0.07, z: GATE_Z, scale: 2.6, color: 0x35e0ff, owner: this.group });
      const beam = inst.add('beam', { x: CX + dx, y: 0, z: GATE_Z, sx: 0.35, sy: 9, sz: 0.35, color: 0x35e0ff, owner: this.group });
      this.gates.push({ x: CX + dx, z: GATE_Z, ring, beam, water, mat, done: false, failed: 0 });
    }
    this.buildBoat();
  }

  private buildBoat() {
    // One smuggling boat: hull, cabin, mast, lantern — merged hull, few parts, unique lantern.
    const parts: THREE.BufferGeometry[] = [];
    const hull = new THREE.BoxGeometry(6.4, 1.1, 2.4).toNonIndexed(); hull.translate(0, 0.55, 0); parts.push(hull);
    const bow = new THREE.BoxGeometry(2.2, 1.0, 2.0).toNonIndexed(); bow.rotateY(0.5); bow.translate(4.2, 0.5, 0); parts.push(bow);
    const cabin = new THREE.BoxGeometry(2.6, 1.4, 2.0).toNonIndexed(); cabin.translate(-1.2, 1.8, 0); parts.push(cabin);
    const mast = new THREE.CylinderGeometry(0.09, 0.11, 4.4, 6).toNonIndexed(); mast.translate(1.4, 3.2, 0); parts.push(mast);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    this.boat = new THREE.Group();
    this.boat.name = 'tide-boat';
    if (geo) {
      this.myGeos.push(geo);
      const body = new THREE.Mesh(geo, mats.std({ color: 0x2f6f8f, roughness: 0.5, metalness: 0.35 }));
      body.castShadow = false;
      this.boat.add(body);
    }
    const lantern = mats.uniqueBasic({ color: 0x9be8ff });
    this.myMats.push(lantern);
    const lg = new THREE.SphereGeometry(0.22, 8, 6);
    this.myGeos.push(lg);
    const lampMesh = new THREE.Mesh(lg, lantern);
    lampMesh.position.set(1.4, 5.5, 0);
    this.boat.add(lampMesh);
    const crateGeo = new THREE.BoxGeometry(1.2, 1.0, 1.2);
    this.myGeos.push(crateGeo);
    const cargo = new THREE.Mesh(crateGeo, mats.look('wood'));
    cargo.position.set(-3.4, 1.6, 0);
    this.boat.add(cargo);
    this.boat.position.set(CX, 0.25, GATE_Z);
    this.group.add(this.boat);
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_HOUR && h < CLOSE_HOUR;
  }

  private start() {
    if (this.active) return;
    this.active = true;
    this.timeLeft = HEIST_TIME;
    this.crossed = 0;
    for (const g of this.gates) { g.done = false; g.failed = 0; }
    this.boatTargetX = this.gates[0].x;
    this.game.bus.emit('mission', { kind: 'start', id: 'tide-channel-heist', text: 'Tide Channel Heist - cross 4 channels on the tide' });
    this.game.hud.toast('TIDE CHANNEL HEIST', 'Cross 4 channels while the tide is up');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
  }

  stop() { this.end(false); }

  private end(paid: boolean) {
    if (!this.active) return;
    this.active = false;
    this.boatTargetX = CX;
    this.setHud('');
    if (paid) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'tide-channel-heist' });
      this.game.hud.toast('HEIST BANKED', `+${PAY.heist} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tide-channel-heist' });
    }
  }

  private cross(gate: Gate) {
    if (!this.active || gate.done) return;
    if (this.tideOpen) {
      gate.done = true;
      this.crossed++;
      this.boatTargetX = this.crossed < this.gates.length ? this.gates[this.crossed].x : CX;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'tide channel crossing' });
      this.game.hud.toast(`CHANNEL ${this.crossed}/4`, `On the tide - +${PAY.job} dollars`);
      if (this.crossed >= this.gates.length) {
        this.game.bus.emit('cash', { amount: PAY.heist, reason: 'tide channel heist' });
        this.end(true);
      }
    } else {
      // Dry channel: lose the load's time and draw heat.
      gate.failed = 3;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      try { this.game.wanted.addHeat(15); } catch { /* wanted optional */ }
      this.game.bus.emit('crime', { kind: 'tide-dry-crossing', heat: 0, position: this.game.player.position.clone() });
      this.game.hud.toast('DRY CHANNEL!', 'Load lost - 10s gone, heat rising');
    }
  }

  private tickTide() {
    this.tidePhase = (this.tidePhase + 1) % TIDE_CYCLE;
    // Rain swells the tide a little: the open window stretches 5 s.
    const wx = this.weatherName();
    const openLen = wx === 'rain' || wx === 'storm' ? TIDE_OPEN + 5 : TIDE_OPEN;
    this.tideOpen = this.tidePhase < openLen;
    if (this.tideOpen !== this.lastTideOpen) {
      this.lastTideOpen = this.tideOpen;
      if (this.active) this.game.hud.toast(this.tideOpen ? 'TIDE RISING' : 'TIDE FALLING', this.tideOpen ? 'Channels are open - go!' : 'Water dropping - wait for the next tide');
    }
    const left = this.tideOpen ? openLen - this.tidePhase : TIDE_CYCLE - this.tidePhase;
    if (left !== this.lastTideLeft) {
      this.lastTideLeft = left;
      for (const g of this.gates) {
        const col = g.failed > 0 ? 0xff4433 : g.done ? 0x44ff88 : this.tideOpen ? 0x35e0ff : 0x7a4a2a;
        g.ring.setColor(col);
        g.beam.setColor(col);
        if (!g.done && g.failed <= 0) {
          g.mat.emissive.setHex(this.tideOpen ? 0x1a7fa8 : 0x3a2410);
          g.mat.emissiveIntensity = this.tideOpen ? 0.7 + Math.sin(this.game.time * 3) * 0.25 : 0.25;
        }
      }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }

    // 1 Hz tide logic only.
    this.tideAcc += dt;
    if (this.tideAcc >= 1) {
      const n = Math.floor(this.tideAcc);
      this.tideAcc -= n;
      for (let i = 0; i < n; i++) this.tickTide();
    }

    // Boat drifts toward its target and bobs; water rises with the tide.
    const step = Math.min(1, dt * 0.45);
    this.boatX += (this.boatTargetX - this.boatX) * step;
    this.boat.position.set(this.boatX, 0.25 + Math.sin(this.game.time * 1.6 + this.boatX * 0.3) * 0.12, GATE_Z);
    this.boat.rotation.y = THREE.MathUtils.clamp((this.boatTargetX - this.boatX) * 0.02, -0.25, 0.25);
    const rise = this.tideOpen ? 0.12 + Math.min(1, this.tidePhase / TIDE_OPEN) * 0.25 : 0.02;
    for (const g of this.gates) {
      if (g.failed > 0) g.failed = Math.max(0, g.failed - dt);
      g.water.position.y = rise;
    }

    const p = this.game.player.position;
    const dead = this.game.dead === true;

    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.end(false); this.game.hud.toast('TIDE DROPPED', 'The heist window closed'); return; }
      const g = this.gates[this.crossed];
      if (g && !dead) {
        this.blip.x = g.x; this.blip.z = g.z;
        this.game.frameBlips.push(this.blip);
        const d2 = (p.x - g.x) ** 2 + (p.z - g.z) ** 2;
        if (d2 < 36) {
          (this.game as any).interact?.offer({
            id: 'tide-channel-cross', x: g.x, y: 1, z: g.z, r: 6, priority: 4, vehicleOk: true,
            label: this.tideOpen ? `Cross channel ${this.crossed + 1}/4 - on the tide` : `Cross channel ${this.crossed + 1}/4 - DRY!`,
            act: () => this.cross(g),
          });
        }
      }
      const left = this.tideOpen ? TIDE_OPEN - this.tidePhase : TIDE_CYCLE - this.tidePhase;
      this.setHud(`TIDE ${this.crossed}/4 - ${Math.ceil(this.timeLeft)}s - ${this.tideOpen ? `tide up ${Math.max(0, left)}s` : `dry ${Math.max(0, left)}s to tide`}`);
    } else {
      // Idle: start offer in hours, boat stays home, blip stays at the dock.
      if (!dead && this.inHours() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'tide-channel-start', x: CX, y: 1, z: CZ, r: 7, priority: 3, vehicleOk: true,
          label: 'Start Tide Channel Heist',
          act: () => this.start(),
        });
      }
      this.game.frameBlips.push(this.blip);
      this.setHud('');
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, crossed: this.crossed, tideOpen: this.tideOpen, timeLeft: Math.round(this.timeLeft) };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.group.visible = false;
    this.game.gfx.scene.remove(this.group);
    this.cones.dispose();
    this.startRing.remove();
    for (const g of this.gates) { g.ring.remove(); g.beam.remove(); }
    for (const m of this.myMats) m.dispose();
    for (const g of this.myGeos) g.dispose();
    this.tideMat.dispose();
    this.hud?.remove();
    delete (this.game as any).tideChannelHeist;
  }
}
