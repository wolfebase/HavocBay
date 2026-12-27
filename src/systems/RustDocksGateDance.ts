import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -480, CZ = 100; // front on the pavement east of street x = -492, ground y 0, flat
const NEAR = 300;
const TEAL = 0x2fd8c8;
const RUST = 0x9a4a2a;
const RUN_T = 150; // seconds in a set
const CYCLE = 2.4; // bell cycle: ring, then silence
const RING = 1.15; // seconds the bell rings per cycle
const NEED = 6; // clean spins bank the set
const SPIN_R = 4.5;
const SPOTS: Array<[number, number]> = [
  [-478.4, 101.6], [-481.6, 101.6], [-481.6, 98.4], [-478.4, 98.4],
];

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(hex);
  const n = g.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class RustDocksGateDance implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private dancers: CharacterModel[] = [];
  private ring: InstHandle;
  private frontGeo: THREE.BufferGeometry | null = null;
  private bellGeo: THREE.BufferGeometry | null = null;
  private bell: THREE.Mesh | null = null;
  private lampMat = mats.unique({ color: 0x1a2a2a, emissive: TEAL, emissiveIntensity: 1, roughness: 0.4 });
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8c8', size: 10 };
  private live = false;
  private runLeft = 0;
  private spins = 0;
  private cycleStart = 0;
  private ringing = false;
  private spinCd = 0;
  private runT = 0;

  constructor(private game: Game) {
    (game as any).rustDocksGateDance = this;
    this.group.name = 'rust-docks-gate-dance';
    this.runGroup.name = 'rust-docks-gate-dance-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: TEAL, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  busy(): boolean { return this.live; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private build() {
    props.add(this.group, 'neon', { x: -482.5, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'BELL', color: TEAL });
    props.add(this.runGroup, 'lamp', { x: -482.4, z: CZ - 6, color: 0xffd98a });
    props.add(this.runGroup, 'floodlight', { x: -482.4, z: CZ + 6.5, rotY: Math.PI / 2, color: TEAL });
    props.add(this.runGroup, 'stall', { x: -477.5, z: CZ + 7, rotY: -Math.PI / 2, text: 'RING\nSPIN', color: TEAL });
    props.add(this.runGroup, 'crates', { x: -477.5, z: CZ - 7, rotY: 0.3, color: 0x8a6a4a });
    props.add(this.runGroup, 'cones', { x: -477.5, z: CZ - 3.5, rotY: Math.PI / 2, color: 0xff7722 });
    this.buildFront();
    this.buildCrew();
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) =>
      parts.push(tint(new THREE.BoxGeometry(w, h, d), hex).translate(x, y, z));
    // Teal gate front on the pavement edge, facing the street.
    box(0.35, 4.4, 0.45, -482.5, 2.2, CZ - 4.2, RUST);
    box(0.35, 4.4, 0.45, -482.5, 2.2, CZ + 4.2, RUST);
    box(0.45, 0.5, 9.1, -482.5, 4.35, CZ, 0x1f6f66);
    box(0.5, 0.22, 9.1, -482.5, 3.95, CZ, TEAL);
    box(0.3, 2.6, 0.3, -482.5, 1.4, CZ - 4.2, 0x1f6f66);
    box(0.3, 2.6, 0.3, -482.5, 1.4, CZ + 4.2, 0x1f6f66);
    box(0.25, 0.18, 8.6, -482.5, 2.75, CZ, 0xffd98a);
    // Ring rail: one low loop the dancers circle, merged into the front.
    const rail = tint(new THREE.TorusGeometry(1.55, 0.06, 6, 28).rotateX(Math.PI / 2), TEAL).translate(CX, 0.85, CZ);
    parts.push(rail);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      box(0.12, 0.85, 0.12, CX + Math.sin(a) * 1.55, 0.43, CZ + Math.cos(a) * 1.55, RUST);
    }
    this.frontGeo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (this.frontGeo) {
      const mesh = new THREE.Mesh(this.frontGeo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.6 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    // The bell and its lamp bar share the one pulsing material.
    this.bellGeo = new THREE.SphereGeometry(0.32, 10, 8);
    this.bell = new THREE.Mesh(this.bellGeo, this.lampMat);
    this.bell.position.set(-482.5, 4.85, CZ);
    this.bell.castShadow = false;
    this.runGroup.add(this.bell);
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.18, 7.6), this.lampMat);
    bar.position.set(-482.5, 3.55, CZ);
    bar.castShadow = false;
    this.runGroup.add(bar);
  }

  private buildCrew() {
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.13 + i * 0.11));
      const [x, z] = SPOTS[i];
      m.object.position.set(x, 0, z);
      m.object.rotation.y = Math.atan2(CX - x, CZ - z);
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.runGroup.add(m.object);
      this.dancers.push(m);
    }
  }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'rust docks ring set')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the set`);
      return;
    }
    this.live = true;
    this.runLeft = RUN_T;
    this.spins = 0;
    this.runT = 0;
    this.spinCd = 0;
    this.cycleStart = this.game.time;
    this.ringing = false;
    this.runGroup.visible = true;
    for (const d of this.dancers) { try { d.play('dance', 0.1); } catch { /* clip optional */ } }
    this.game.bus.emit('mission', { kind: 'start', id: 'rust-docks-gate-dance', text: 'Spin on the ring while the bell rings' });
    this.game.hud.toast('RING SPIN', `Set started - spin while the bell rings, ${NEED} clean spins bank it`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.endRun();
    this.game.bus.emit('mission', { kind: 'abandon', id: 'rust-docks-gate-dance' });
  }

  private endRun() {
    this.runGroup.visible = false;
    this.ringing = false;
    this.lampMat.emissiveIntensity = 0.4;
    this.ring.setColor(TEAL);
    for (const d of this.dancers) { try { d.play('idle', 0.15); } catch { /* clip optional */ } }
    this.setHud('');
  }

  private spin() {
    if (!this.live || this.spinCd > 0) return;
    this.spinCd = 0.6;
    if (this.ringing) {
      this.spins++;
      this.game.hud.toast('CLEAN SPIN', `${this.spins}/${NEED} - spin while the bell rings`);
      this.ring.setColor(0x3cdc5a);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.spins >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'rust docks six clean spins' });
        this.game.hud.toast('SET BANKED', `${NEED} clean spins +${PAY.job} dollars`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'rust-docks-gate-dance' });
        this.live = false;
        this.endRun();
      }
    } else {
      this.runLeft = Math.max(0, this.runLeft - 10);
      this.game.hud.toast('SILENT SPIN', 'The bell is not ringing - 10 s off the set');
      this.ring.setColor(0xff4433);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.runLeft <= 0) this.stop();
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    this.group.visible = camD2 <= NEAR * NEAR;
    if (camD2 > NEAR * NEAR) return;
    const p = this.game.player.position;
    const nearSpot = !this.game.dead && !this.game.player.vehicle &&
      (p.x - CX) ** 2 + (p.z - CZ) ** 2 < SPIN_R * SPIN_R;
    if (!this.live) {
      if (nearSpot) {
        (this.game as any).interact?.offer({
          id: 'rust-docks-gate-dance-start', x: CX, y: 1, z: CZ, r: SPIN_R, priority: 5,
          label: `Start the ring set - ${PAY.petty} dollars, ${RUN_T} s`,
          act: () => this.start(),
        });
        this.setHud('RING SPIN - start a 150 s set, spin while the bell rings');
      } else this.setHud('');
      return;
    }
    this.runT += d;
    this.runLeft -= d;
    this.spinCd = Math.max(0, this.spinCd - d);
    this.game.frameBlips.push(this.blip);
    if (this.runLeft <= 0) { this.stop(); return; }
    const now = this.game.time;
    const ringNow = ((now - this.cycleStart) % CYCLE) < RING;
    if (ringNow && !this.ringing) {
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.7, position: new THREE.Vector3(CX, 1, CZ) });
    }
    if (ringNow !== this.ringing) {
      this.ringing = ringNow;
      this.ring.setColor(ringNow ? 0x3cdc5a : 0x2a6a66);
    }
    this.lampMat.emissiveIntensity = this.ringing ? 2.2 + Math.sin(this.runT * 10) * 1.2 : 0.4 + Math.sin(this.runT * 2) * 0.1;
    if (this.bell) this.bell.rotation.z = this.ringing ? Math.sin(this.runT * 12) * 0.28 : 0;
    if (camD2 < 14400) for (const dancer of this.dancers) dancer.update(d);
    if (nearSpot && this.spinCd <= 0) {
      (this.game as any).interact?.offer({
        id: 'rust-docks-gate-dance-spin', x: CX, y: 1, z: CZ, r: SPIN_R, priority: 5,
        label: this.ringing ? `Spin on the ring - bell ringing (${this.spins}/${NEED})` : `Spin on the ring - silent, -10 s`,
        act: () => this.spin(),
      });
    }
    this.setHud(this.ringing
      ? `BELL RINGING - spin! ${this.spins}/${NEED} - ${Math.ceil(this.runLeft)} s`
      : `WAIT FOR THE BELL - ${this.spins}/${NEED} - ${Math.ceil(this.runLeft)} s`);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, spins: this.spins, ringing: this.ringing, timeLeft: Math.max(0, Math.ceil(this.runLeft)) };
  }

  dispose() {
    this.disposed = true;
    if (this.live) { this.live = false; this.endRun(); }
    for (const dancer of this.dancers) this.runGroup.remove(dancer.object);
    this.dancers.length = 0;
    this.frontGeo?.dispose(); this.frontGeo = null;
    this.bellGeo?.dispose(); this.bellGeo = null;
    this.lampMat.dispose();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).rustDocksGateDance;
  }
}
