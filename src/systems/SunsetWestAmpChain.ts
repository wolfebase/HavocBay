import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

// Sunset Shore west, pavement south of street z=328: the cord is the fuse.
// Only the amp on the hot end of the rail bites; work it before its heat
// cools, or the cord burns through and heat rises. Cold amps cost 10 s.
const CX = -392, CZ = 340;
const NEAR = 300;
const AMP_Z = 340, NEED = 6, DURATION = 150, BURN_AFTER = 12;

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _s = new THREE.Vector3(1, 1, 1);
const _col = new THREE.Color();

interface Amp { x: number; z: number; state: number; } // 0 idle, 1 worked, 2 burned

export class SunsetWestAmpChain implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.8, color: 0x2fd8e8, owner: this.group });
  private ampsBatch!: InstBatch;
  private amps: Amp[] = [];
  private busker: CharacterModel;
  private cars: Vehicle[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private glowMat = mats.unique({ color: 0x2a1008, emissive: 0xff6a2a, emissiveIntensity: 0.3, roughness: 0.4 });
  private blip: Blip = { x: CX, z: CZ, color: '#ff6a5a', size: 9, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private worked = 0;
  private duration = 0;
  private hotIdx = 0;   // first unworked amp: the only one whose cord is hot
  private hotTimer = 0; // seconds the hot cord has been cooling
  private shownHot = -1;

  constructor(private game: Game) {
    (game as any).sunsetWestAmpChain = this;
    this.group.name = 'sunset-west-amp-chain';
    this.liveGroup.name = 'sunset-west-amp-chain-live';
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    props.add(this.group, 'neon', { x: CX - 6.5, y: 3.2, z: CZ, rotY: Math.PI, text: 'AMP', color: 0x2fd8e8 });
    this.buildFront();
    this.buildAmps();
    props.add(this.liveGroup, 'lamp', { x: CX - 6, z: CZ + 2.5, color: 0xff6a5a });
    props.add(this.liveGroup, 'floodlight', { x: CX + 6, z: CZ + 2.5, color: 0x2fd8e8 });
    props.add(this.liveGroup, 'crates', { x: CX + 6.5, z: CZ - 1.2, color: 0xd9b98a });
    props.add(this.liveGroup, 'barrier', { x: CX - 6, z: CZ - 1.2, rotY: Math.PI / 2, color: 0xff6a5a });
    props.add(this.liveGroup, 'cones', { x: CX, z: CZ - 0.5, rotY: Math.PI / 2, color: 0xff6a5a });
    this.liveGroup.visible = false;
    this.busker = this.makePed();
    this.spawnKerbCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd9a0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private paint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const g = geo.toNonIndexed();
    const n = g.attributes.position.count;
    const c = new Float32Array(n * 3);
    _col.setHex(hex);
    for (let i = 0; i < n; i++) { c[i * 3] = _col.r; c[i * 3 + 1] = _col.g; c[i * 3 + 2] = _col.b; }
    g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    return g;
  }

  // One merged mesh: coral amp front, cord rail and kerb crate stack.
  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => {
      const g = this.paint(geo, hex); g.translate(x, y, z); parts.push(g);
    };
    add(new THREE.BoxGeometry(11.4, 2.3, 0.35), 0xff6a5a, CX, 1.15, CZ + 0.55); // coral front
    add(new THREE.BoxGeometry(11.4, 0.22, 0.45), 0x2fd8e8, CX, 2.42, CZ + 0.55); // turquoise trim
    add(new THREE.BoxGeometry(11.4, 0.18, 0.45), 0x7a2d24, CX, 0.09, CZ + 0.55); // dark foot
    for (let i = 0; i < 6; i++) add(new THREE.BoxGeometry(0.9, 1.7, 0.08), 0x3a2020, CX - 5 + i * 2, 1.15, CZ + 0.38); // grille slots
    add(new THREE.BoxGeometry(11.4, 0.12, 0.18), 0x555a60, CX, 1.08, CZ - 0.35); // cord rail
    for (let i = 0; i < 7; i++) add(new THREE.BoxGeometry(0.1, 0.1, 0.5), 0x22262a, CX - 5.5 + i * 1.83, 1.08, CZ - 0.1); // rail posts
    add(new THREE.BoxGeometry(1.0, 0.8, 0.8), 0xd9b98a, CX + 6.8, 0.4, CZ - 1.4); // kerb crate stack
    add(new THREE.BoxGeometry(0.8, 0.6, 0.7), 0xb08d5e, CX + 6.8, 1.1, CZ - 1.4);
    add(new THREE.BoxGeometry(0.9, 0.7, 0.7), 0x8a6a40, CX + 7.9, 0.35, CZ - 1.4);
    add(new THREE.BoxGeometry(0.35, 0.35, 0.2), 0x2a2e33, CX - 5.2, 1.95, CZ + 0.4); // front lamp housing
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.65 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
    // Hot cord: one thin runner along the rail, glowing on the shared unique material.
    const cord = new THREE.Mesh(new THREE.BoxGeometry(10.6, 0.07, 0.12), this.glowMat);
    cord.position.set(CX, 1.18, CZ - 0.35);
    this.myGeos.push(cord.geometry);
    this.group.add(cord);
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.24, 0.1), this.glowMat);
    lamp.position.set(CX - 5.2, 1.95, CZ + 0.32);
    this.myGeos.push(lamp.geometry);
    this.group.add(lamp);
  }

  private buildAmps() {
    if (!inst.hasKind('sunset-west-amp')) {
      const parts: THREE.BufferGeometry[] = [];
      const cab = this.paint(new THREE.BoxGeometry(0.72, 1.0, 0.46), 0x2a2e33); cab.translate(0, 0.5, 0); parts.push(cab);
      const face = this.paint(new THREE.BoxGeometry(0.6, 0.78, 0.06), 0xff6a5a); face.translate(0, 0.44, 0.25); parts.push(face);
      const grille = this.paint(new THREE.BoxGeometry(0.5, 0.6, 0.03), 0xd9b98a); grille.translate(0, 0.44, 0.29); parts.push(grille);
      const horn = this.paint(new THREE.CylinderGeometry(0.16, 0.22, 0.18, 12), 0x2fd8e8); horn.translate(0, 1.08, 0); parts.push(horn);
      const handle = this.paint(new THREE.BoxGeometry(0.5, 0.07, 0.1), 0x555a60); handle.translate(0, 0.92, -0.28); parts.push(handle);
      const geo = mergeGeometries(parts, false);
      parts.forEach((p) => p.dispose());
      if (geo) inst.defineKind('sunset-west-amp', geo, mats.std({ vertexColors: true, roughness: 0.55 }));
    }
    this.ampsBatch = inst.batch('sunset-west-amp', NEED, { owner: this.group });
    for (let i = 0; i < NEED; i++) {
      this.amps.push({ x: CX - 5 + i * 2, z: AMP_Z, state: 0 });
      _p.set(this.amps[i].x, 0, AMP_Z); _q.identity(); _m.compose(_p, _q, _s);
      this.ampsBatch.setMatrixAt(i, _m);
    }
    this.paintAmps();
  }

  private paintAmps() {
    if (this.shownHot === this.hotIdx && this.live) return;
    this.shownHot = this.hotIdx;
    for (let i = 0; i < NEED; i++) {
      const a = this.amps[i];
      if (!this.live || a.state !== 0) _col.setHex(a.state === 1 ? 0x66ff88 : 0x8a8f96);
      else _col.setHex(i === this.hotIdx ? 0xffd23f : 0x8a8f96);
      this.ampsBatch.setColorAt(i, _col);
    }
  }

  private makePed(): CharacterModel {
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('beach', false, () => 0.41)); } catch { /* default look */ }
    m.object.position.set(CX - 3.4, 0, CZ + 1.6);
    m.object.rotation.y = Math.PI;
    m.whenReady.then(() => { if (!this.disposed) { try { m.play('idle', 0); } catch { /* clip optional */ } } }).catch(() => {});
    this.group.add(m.object);
    return m;
  }

  private spawnKerbCar() {
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 7.5, 0.9, 336.8), Math.PI / 2, 0xff6a5a);
      v.input.handbrake = true;
      this.cars.push(v);
    } catch { /* kerb car is dressing only */ }
  }

  private advanceHot() {
    while (this.hotIdx < NEED && this.amps[this.hotIdx].state !== 0) this.hotIdx++;
    this.hotTimer = 0;
    this.paintAmps();
  }

  private resetAmps() {
    for (const a of this.amps) a.state = 0;
    this.hotIdx = 0; this.hotTimer = 0; this.shownHot = -1;
    this.paintAmps();
  }

  start() {
    if (this.disposed || this.live) return;
    if (!charge(this.game, PAY.petty, 'hot-cord chain entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`);
      return;
    }
    this.live = true;
    this.worked = 0;
    this.duration = DURATION;
    this.resetAmps();
    this.liveGroup.visible = true;
    this.ring.setColor(0xffd23f);
    this.game.hud.toast('HOT CORD!', `${NEED} hot amps pay ${PAY.job} dollars - work the glowing amp`);
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-west-amp-chain', text: 'Work the hot-cord amps' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.liveGroup.visible = false;
    this.ring.setColor(0x2fd8e8);
    this.resetAmps();
    this.setHud('');
  }

  busy(): boolean { return this.live; }

  private workAmp(i: number) {
    if (!this.live) return;
    const a = this.amps[i];
    if (!a || a.state !== 0) return;
    const hot = i === this.hotIdx && this.hotTimer < BURN_AFTER * 0.7; // heat above ~0.3
    if (!hot) {
      this.duration = Math.max(0, this.duration - 10);
      this.game.hud.toast('COLD CORD!', 'That amp cooled down - 10 seconds gone');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.45, position: new THREE.Vector3(a.x, 1, a.z) });
      if (this.duration <= 0) this.endRun(false);
      return;
    }
    a.state = 1;
    this.worked++;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.45, position: new THREE.Vector3(a.x, 1, a.z) });
    if (this.worked >= NEED) { this.endRun(true); return; }
    this.game.hud.toast('HOT AMP WORKED!', `${this.worked}/${NEED} - next cord is heating`);
    this.advanceHot();
  }

  private burnHot() {
    const a = this.amps[this.hotIdx];
    if (!a) return;
    a.state = 2;
    this.game.wanted.addHeat(25);
    this.game.hud.toast('CORD BURNED THROUGH!', 'Heat rises - the next amp is heating');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.5, position: new THREE.Vector3(a.x, 1, a.z) });
    this.advanceHot();
    if (this.hotIdx >= NEED) this.endRun(false);
  }

  private endRun(ok: boolean) {
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'hot-cord chain' });
      this.game.hud.toast('HOT CORD BANKED!', `${NEED} hot amps - +${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-west-amp-chain' });
    } else {
      this.game.hud.toast('CORD OUT', `${this.worked}/${NEED} hot amps worked`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-west-amp-chain' });
    }
    this.stop();
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const atSpot = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 81;

    // Front lamp + hot cord pulse on the one unique emissive material.
    const heat = this.live && this.hotIdx < NEED ? Math.max(0, 1 - this.hotTimer / BURN_AFTER) : 0;
    this.glowMat.emissiveIntensity = this.live ? 0.6 + heat * 1.4 + Math.sin(this.game.time * 6) * 0.35 : 0.25 + Math.sin(this.game.time * 2) * 0.08;

    if (!this.live) {
      this.setHud('');
      if (!this.game.player.vehicle && !this.game.dead && atSpot) {
        (this.game as any).interact?.offer({
          id: 'sunset-west-amp-chain-start', x: CX, y: 1, z: CZ, r: 6, priority: 6,
          label: `Start the hot-cord chain - ${PAY.petty} dollars entry, ${NEED} hot amps pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
    } else {
      this.game.frameBlips.push(this.blip);
      this.duration -= d;
      if (this.duration <= 0) { this.endRun(false); return; }
      if (this.hotIdx < NEED) {
        this.hotTimer += d;
        if (this.hotTimer >= BURN_AFTER) this.burnHot();
      }
      this.setHud(`HOT CORD ${this.worked}/${NEED} - ${Math.ceil(this.duration)}s - work the glowing amp`);
      if (!this.game.player.vehicle && !this.game.dead) {
        let best = -1, bestD = 4.5 * 4.5;
        for (let i = 0; i < NEED; i++) {
          const a = this.amps[i];
          if (a.state !== 0) continue;
          const dd = (p.x - a.x) ** 2 + (p.z - a.z) ** 2;
          if (dd < bestD) { bestD = dd; best = i; }
        }
        if (best >= 0) {
          const hot = best === this.hotIdx && this.hotTimer < BURN_AFTER * 0.7;
          (this.game as any).interact?.offer({
            id: 'sunset-west-amp-chain-work', x: this.amps[best].x, y: 1, z: this.amps[best].z, r: 4.5, priority: 8,
            label: hot ? `Work the HOT amp (${this.worked}/${NEED})` : `Work this amp - cold cord costs 10 seconds`,
            act: () => this.workAmp(best),
          });
        }
      }
    }
    if (this.busker) { try { this.busker.update(d); } catch { /* ped optional */ } }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.live, visible: this.group.visible, worked: this.worked, need: NEED, hot: this.hotIdx, duration: Math.max(0, Math.ceil(this.duration)) };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) this.game.removeVehicle(c);
    this.cars.length = 0;
    this.ampsBatch.dispose();
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.glowMat.dispose();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).sunsetWestAmpChain;
  }
}
