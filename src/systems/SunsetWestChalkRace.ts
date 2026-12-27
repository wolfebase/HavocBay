import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -372, CZ = 480;
const NEAR = 300;
const SAND = 0xe8d0a8, CORAL = 0xff6a5a, TURQ = 0x2fd8c8;
const KERB_Z = 483; // road centre z = 492, kerb 9 m south of it
const NEED = 6, DUR = 150, DRAW_T = 5, REST_T = 4;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = geo.attributes.position.count;
  const r = ((hex >> 16) & 255) / 255, g = ((hex >> 8) & 255) / 255, b = (hex & 255) / 255;
  const cols = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { cols[i * 3] = r; cols[i * 3 + 1] = g; cols[i * 3 + 2] = b; }
  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  return geo;
}

export class SunsetWestChalkRace implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: TURQ, owner: this.group }); // 3 m across
  private playerLines: InstBatch;
  private rivalLines: InstBatch;
  private frontGeo: THREE.BufferGeometry | null = null;
  private lampMat = mats.unique({ color: 0x331111, emissive: CORAL, emissiveIntensity: 1 });
  private lampGeo = new THREE.BoxGeometry(0.5, 0.3, 1.1);
  private rival: CharacterModel;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private left = DUR;
  private player = 0;
  private rivalCount = 0;
  private cycle = 0;
  private phaseT = 0;
  private drawing = false;
  private lastLayCycle = -1;
  private blip = { x: CX, z: CZ, color: '#2fd8c8', size: 8, job: true };

  constructor(private game: Game) {
    (game as any).sunsetWestChalkRace = this;
    this.group.name = 'sunset-west-chalk-race';
    this.liveGroup.name = 'sunset-west-chalk-live';
    this.group.add(this.liveGroup);
    this.game.gfx.scene.add(this.group);
    this.buildFront();
    this.playerLines = inst.batch('box', NEED, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(3.2, 0.06, 0.35) });
    this.rivalLines = inst.batch('box', NEED, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(5, 0.06, 0.35) });
    this.playerLines.count = 0;
    this.rivalLines.count = 0;
    const lamp = new THREE.Mesh(this.lampGeo, this.lampMat);
    lamp.position.set(CX, 2.85, 476);
    lamp.castShadow = false;
    this.liveGroup.add(lamp);
    // At rest: one lettered CHALK sign and one 3 m ring only (sign 6 m east of the
    // ring, leaving over 2 m of free pavement between them). Neon, front, props,
    // rival and car are run-only (liveGroup, hidden until start()).
    props.add(this.group, 'sign', { x: CX + 6, z: CZ, rotY: Math.PI / 2, text: 'CHALK', color: TURQ });
    props.add(this.liveGroup, 'neon', { x: CX + 2.5, y: 3.4, z: CZ + 1.5, rotY: -Math.PI / 2, text: 'CHALK', color: TURQ });
    props.add(this.liveGroup, 'lamp', { x: CX + 3, z: 474, color: CORAL });
    props.add(this.liveGroup, 'floodlight', { x: CX + 3.5, z: 479, rotY: -Math.PI / 2, color: TURQ });
    props.add(this.liveGroup, 'stall', { x: CX + 5.5, z: 474.5, rotY: -Math.PI / 2, text: 'CHALK', color: CORAL });
    props.add(this.liveGroup, 'desk', { x: CX + 4.5, z: 478.5, rotY: -Math.PI / 2, text: 'LINES' });
    props.add(this.liveGroup, 'cones', { x: CX + 3, z: 476, rotY: Math.PI / 2, color: CORAL });
    this.rival = new CharacterModel(MODELS.woman);
    this.rival.applyLook(randomLook('beach', true, () => 0.37));
    this.rival.object.position.set(CX + 1.5, 0, 476);
    this.rival.object.rotation.y = -Math.PI / 2;
    this.rival.whenReady.then(() => this.rival.play('idle', 0)).catch(() => {});
    this.liveGroup.add(this.rival.object);
    this.liveGroup.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (hex: number, w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z);
      parts.push(tint(g, hex));
    };
    add(CORAL, 0.3, 2.6, 8, CX, 1.3, 476); // coral chalk front
    add(SAND, 0.36, 0.16, 8, CX, 2.68, 476);
    add(SAND, 0.36, 0.16, 8, CX, 0.08, 476);
    add(TURQ, 0.14, 1.3, 6.6, CX + 0.17, 1.55, 476); // line board on its face
    add(CORAL, 0.18, 0.14, 7, CX + 0.18, 2.28, 476);
    add(CORAL, 0.18, 0.14, 7, CX + 0.18, 0.82, 476);
    for (let i = 0; i < 6; i++) add(i % 2 ? TURQ : SAND, 0.06, 0.12, 0.7, CX + 0.2, 1.55, 474.6 + i * 1.35);
    for (let i = 0; i < 5; i++) add(SAND, 0.18, 0.9, 0.18, CX + 2.2, 0.45, 473.5 + i * 1.6); // start rail posts
    add(TURQ, 0.14, 0.12, 7, CX + 2.2, 0.92, 476); // start rail top
    add(CORAL, 0.5, 0.12, 0.5, CX + 2.2, 0.06, 473.5);
    add(CORAL, 0.5, 0.12, 0.5, CX + 2.2, 0.06, 478.5);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.frontGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.liveGroup.add(mesh);
  }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'chalk race entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to enter the chalk race`);
      return;
    }
    this.live = true;
    this.left = DUR; this.player = 0; this.rivalCount = 0;
    this.cycle = 0; this.phaseT = 0; this.drawing = true; this.lastLayCycle = -1;
    this.playerLines.count = 0;
    this.rivalLines.count = 0;
    this.liveGroup.visible = true;
    this.ring.setVisible(false);
    if (!this.car) {
      try {
        this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 12, 0.9, 479.5), Math.PI / 2, TURQ);
        this.car.input.handbrake = true;
      } catch { this.car = null; }
    }
    this.game.hud.toast('RIVAL LINE', `Lay a line while the rival draws - 6 pays ${PAY.job} dollars`);
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-west-chalk', text: 'Out-draw the rival' });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.liveGroup.visible = false;
    this.ring.setVisible(true);
    this.removeCar();
    this.setHud('');
  }

  busy(): boolean { return this.live; }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  private layLine() {
    if (!this.live) return;
    const p = this.game.player.position;
    if (!this.drawing) {
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('DEAD HAND', 'Rival is resting - minus 10 seconds');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      return;
    }
    if (this.cycle === this.lastLayCycle) {
      this.game.hud.toast('ONE LINE PER DRAW', 'Wait for his next stroke');
      return;
    }
    this.lastLayCycle = this.cycle;
    const idx = this.player;
    const z = Math.max(474, Math.min(482, p.z)); // never draw past the kerb (z = 483)
    const x = Math.max(CX - 2, Math.min(CX + 10, p.x));
    _m.makeTranslation(x, 0.06, z);
    this.playerLines.setMatrixAt(idx, _m);
    this.playerLines.setColorAt(idx, _c.setHex(CORAL));
    this.playerLines.count = idx + 1;
    this.player++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'chalk line laid' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    if (p.z > KERB_Z) {
      this.game.wanted.addHeat(25);
      this.game.hud.toast('OVER THE KERB', 'Line in the road - +25 heat');
    } else {
      this.game.hud.toast('LINE LAID', `${this.player} of ${NEED} - +${PAY.petty} dollars`);
    }
    if (this.player >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'rival line won' });
      this.game.hud.toast('RIVAL BEATEN', `${PAY.job} dollars - 6 lines before his`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-west-chalk' });
      this.stop();
    }
  }

  private placeRivalLine(idx: number, progress: number) {
    const startX = CX - 1.5;
    _p.set(startX + 2.5 * progress, 0.06, 474.5 + idx * 1.35);
    _s.set(progress, 1, 1);
    _m.compose(_p, _q.identity(), _s);
    this.rivalLines.setMatrixAt(idx, _m);
    this.rivalLines.setColorAt(idx, _c.setHex(TURQ));
    this.rivalLines.count = Math.max(this.rivalLines.count, idx + 1);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const p = this.game.player.position;
    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 900;
    if (!this.live) {
      this.liveGroup.visible = false;
      this.ring.set(CX, 0.05, CZ, 1.5);
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'sunset-chalk-start', x: CX + 1.5, y: 1, z: CZ, r: 6, priority: 3,
          label: `Start chalk race - ${PAY.petty} dollars, 6 lines pays ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.left -= dt;
    this.game.frameBlips.push(this.blip);
    if (this.left <= 0) {
      this.game.hud.toast('TIME UP', `${this.player} lines laid - rival drew ${this.rivalCount}`);
      this.game.bus.emit('mission', { kind: this.player > this.rivalCount ? 'pass' : 'fail', id: 'sunset-west-chalk' });
      this.stop();
      return;
    }
    this.phaseT += dt;
    if (this.drawing && this.phaseT >= DRAW_T) {
      this.phaseT = 0; this.drawing = false;
      this.placeRivalLine(this.rivalCount, 1);
      this.rivalCount++;
      if (this.rivalCount >= NEED) {
        this.game.hud.toast('RIVAL FINISHED', 'He drew all 6 lines first');
        this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-west-chalk' });
        this.stop();
        return;
      }
    } else if (!this.drawing && this.phaseT >= REST_T) {
      this.phaseT = 0; this.drawing = true; this.cycle++;
    }
    const progress = this.drawing ? Math.min(1, this.phaseT / DRAW_T) : 1;
    if (this.drawing) this.placeRivalLine(this.rivalCount, progress);
    this.lampMat.emissiveIntensity = this.drawing ? 1.6 + Math.sin(this.game.time * 10) * 0.8 : 0.35;
    if (dx * dx + dz * dz < 120 * 120) {
      const tipX = CX - 1.5 + 5 * progress;
      this.rival.object.position.set(tipX, 0, 474.5 + this.rivalCount * 1.35);
      this.rival.object.rotation.y = -Math.PI / 2;
      if (this.drawing) this.rival.locomote(1.4); else this.rival.play('idle', 0);
      this.rival.update(dt);
    }
    if (nearPlayer) {
      this.setHud(`RIVAL LINE ${this.player}/${NEED} - HIS ${this.rivalCount} - ${this.drawing ? 'LAY NOW' : 'HAND DEAD'} - ${Math.ceil(this.left)}s`);
      if (!this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'sunset-chalk-lay', x: CX + 1.5, y: 1, z: CZ, r: 9, priority: 3,
          label: this.drawing ? `Lay a chalk line - ${this.player}/${NEED}` : 'Rival hand dead - wait for his stroke',
          act: () => this.layLine(),
        });
      }
    } else this.setHud('');
  }

  debug() {
    return { active: this.live, visible: this.group.visible, player: this.player, rival: this.rivalCount, drawing: this.drawing, left: Math.max(0, Math.ceil(this.left)) };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.removeCar();
    this.playerLines.dispose();
    this.rivalLines.dispose();
    this.ring.remove();
    this.frontGeo?.dispose();
    this.lampGeo.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).sunsetWestChalkRace;
  }
}
