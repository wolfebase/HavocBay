/**
 * S4021 The Neon Strip Lightning Sign Run - signs only light in the order the lightning falls.
 * Pavement west of street x = 246 at 234, 12 (ground y 0, flat). The storm is the sequence:
 * a lightning strike reveals the next sign; tap it before the next strike. Wrong-order
 * lights cost 10 s. 6 clean lights pay PAY.gig and clear 25 heat.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = 234, CZ = 12;
const NEAR = 300, PED_NEAR = 120;
const N = 6, DUR = 180, PENALTY_S = 10, STRIKE_S = 3.2, HOLD_S = 8;
const PINK = 0xff2d9a, CYAN = 0x22d8ff, WARM = 0xffe6b8, DARK = 0x15151c;
const SIGN_COLS = [PINK, CYAN, WARM, PINK, CYAN, WARM];
const _c = new THREE.Color();
const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _m = new THREE.Matrix4();

function tinted(g: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const geo = g.toNonIndexed();
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _c.setHex(color);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class NeonLightningSignRun implements System {
  static anchor = { x: CX, z: CZ, r: 50 };

  private group = new THREE.Group();
  private ring!: InstHandle;
  private panels!: InstBatch;
  private beams: InstHandle[] = [];
  private panelCols: THREE.Color[] = [];
  private lampMat = mats.unique({ color: 0x222222, emissive: WARM, emissiveIntensity: 0.6 });
  private boltMat = mats.uniqueBasic({ color: 0xbdf3ff, transparent: true, opacity: 0.9, depthWrite: false });
  private bolt = new THREE.Mesh(new THREE.BoxGeometry(0.14, 42, 0.14), this.boltMat);
  private boltT = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff2d9a', size: 9 };
  private marshal: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private active = false;
  private timeLeft = 0;
  private order: number[] = [];
  private nextIdx = 0; // position in order[] currently revealed
  private expected = -1; // sign index awaiting a tap (-1 = between strikes)
  private holdLeft = 0;
  private strikeIn = 1;
  private litCount = 0;
  private clean = true;
  private tickAcc = 0;
  private flick = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).neonLightningSignRun = this;
    this.group.name = 'neon-lightning-sign-run';
    this.bolt.visible = false;
    this.bolt.renderOrder = 5;
    this.group.add(this.bolt);
    game.gfx.scene.add(this.group);
    this.buildPosts();
    this.buildLamp();
    this.buildPanels();
    props.add(this.group, 'neon', { x: CX - 1, y: 4.2, z: CZ - 4, rotY: Math.PI / 2, text: 'STORM', color: PINK });
    props.add(this.group, 'floodlight', { x: CX - 3, z: CZ + 8, rotY: Math.PI / 2 });
    props.add(this.group, 'lamp', { x: CX - 3, z: CZ + 6 });
    props.add(this.group, 'cones', { x: CX - 1.5, z: CZ + 12 });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 6, color: PINK, owner: this.group });
    this.buildPed();
    this.buildCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private signZ(i: number) { return CZ + (i - (N - 1) / 2) * 7.2; }

  private buildPosts() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < N; i++) {
      const z = this.signZ(i);
      const pole = new THREE.CylinderGeometry(0.09, 0.12, 3.4, 8); pole.translate(CX - 0.4, 1.7, z);
      parts.push(tinted(pole, 0x3a3f47));
      const back = new THREE.BoxGeometry(0.16, 1.35, 2.4); back.translate(CX - 0.28, 2.35, z);
      parts.push(tinted(back, DARK));
      const trim = new THREE.BoxGeometry(0.2, 0.12, 2.44); trim.translate(CX - 0.26, 2.98, z);
      parts.push(tinted(trim, SIGN_COLS[i]));
      const foot = new THREE.BoxGeometry(0.7, 0.14, 0.7); foot.translate(CX - 0.4, 0.07, z);
      parts.push(tinted(foot, 0x2a2e35));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildLamp() {
    const parts: THREE.BufferGeometry[] = [];
    const pole = new THREE.CylinderGeometry(0.07, 0.1, 3.8, 8); pole.translate(CX - 2.5, 1.9, CZ + 2);
    parts.push(pole);
    const arm = new THREE.BoxGeometry(1.1, 0.09, 0.09); arm.translate(CX - 2, 3.75, CZ + 2);
    parts.push(arm);
    const geo = mergeGeometries(parts.map((g) => g.toNonIndexed()), false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x2e333c, roughness: 0.6, metalness: 0.4 }));
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const headGeo = new THREE.BoxGeometry(0.7, 0.22, 0.35);
    this.myGeos.push(headGeo);
    const head = new THREE.Mesh(headGeo, this.lampMat);
    head.position.set(CX - 1.5, 3.7, CZ + 2);
    head.matrixAutoUpdate = false; head.updateMatrix();
    this.group.add(head);
  }

  private buildPanels() {
    this.panels = inst.batch('box', N, { owner: this.group });
    for (let i = 0; i < N; i++) {
      _p.set(CX - 0.18, 2.35, this.signZ(i)); _q.identity(); _s.set(0.18, 1.15, 2.2);
      _m.compose(_p, _q, _s);
      this.panels.setMatrixAt(i, _m);
      this.panelCols.push(new THREE.Color(0x232330));
      this.beams.push(inst.add('beam', { x: CX - 0.18, y: 3.1, z: this.signZ(i), sx: 0.5, sy: 5, sz: 0.5, color: SIGN_COLS[i], visible: false, owner: this.group }));
    }
  }

  private buildPed() {
    const m = new CharacterModel(MODELS.woman);
    m.applyLook(randomLook('worker', true, () => 0.31));
    m.object.position.set(CX - 2, 0, CZ);
    m.object.rotation.y = Math.PI / 2;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.marshal = m;
  }

  private buildCar() {
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 6.5, 0.9, CZ - 6), Math.PI / 2, PINK);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.timeLeft = DUR;
    this.order = [0, 1, 2, 3, 4, 5];
    for (let i = this.order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = this.order[i]; this.order[i] = this.order[j]; this.order[j] = t;
    }
    this.nextIdx = 0; this.expected = -1; this.strikeIn = 1.2; this.litCount = 0; this.clean = true;
    this.resetPanels();
    (this.game as any).weather?.setWeather?.('storm', false);
    this.game.hud.toast('NEON LIGHTNING STORM', `Light signs in strike order - ${PAY.petty} dollars entry`);
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-lightning-sign-run', text: 'Light signs in strike order' });
  }

  private resetPanels() {
    for (let i = 0; i < N; i++) {
      this.panelCols[i].setHex(0x232330);
      this.panels.setColorAt(i, this.panelCols[i]);
      this.beams[i].setVisible(false);
    }
  }

  private strike() {
    if (this.nextIdx >= N) return;
    this.expected = this.order[this.nextIdx++];
    this.holdLeft = HOLD_S;
    this.bolt.position.set(CX - 0.18, 21, this.signZ(this.expected));
    this.bolt.visible = true;
    this.boltT = 0.18;
    this.ring.set(CX - 0.18, 0.06, this.signZ(this.expected), 2.4);
    this.ring.setColor(SIGN_COLS[this.expected]);
    (this.game as any).audio?.play?.('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.4 });
  }

  private tapSign(i: number) {
    if (!this.active) return;
    if (i === this.expected) {
      this.expected = -1;
      this.panelCols[i].setHex(SIGN_COLS[i]);
      this.panels.setColorAt(i, this.panelCols[i]);
      this.beams[i].setVisible(true);
      this.litCount++;
      this.game.bus.emit('cash', { amount: 25, reason: 'neon lightning sign' });
      this.game.hud.toast('SIGN LIT', `${this.litCount}/${N} - next strike picks the next sign`);
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, this.signZ(i)) });
      if (this.litCount >= N) this.finish(true);
    } else {
      this.clean = false;
      this.timeLeft -= PENALTY_S;
      this.game.hud.toast('WRONG ORDER', `That sign was not struck next - ${PENALTY_S} seconds lost`);
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      if (this.timeLeft <= 0) this.finish(false);
    }
  }

  private finish(won: boolean) {
    const clean = won && this.clean;
    this.active = false;
    this.expected = -1;
    this.resetPanels();
    this.ring.set(CX, 0.06, CZ, 6); this.ring.setColor(PINK);
    (this.game as any).weather?.setWeather?.('clear', false);
    if (clean) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'clean neon lightning storm' });
      try { this.game.wanted.addHeat(-25); } catch { /* wanted optional */ }
      this.game.hud.toast('CLEAN STORM', `${PAY.gig} dollars and 25 heat cleared`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'neon-lightning-sign-run' });
    } else if (won) {
      this.game.hud.toast('STORM DONE', `${this.litCount} signs lit - a clean run pays ${PAY.gig} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'neon-lightning-sign-run' });
    } else {
      this.game.hud.toast('STORM FADED', 'The lightning moved on');
      this.game.bus.emit('mission', { kind: 'fail', id: 'neon-lightning-sign-run' });
    }
    this.setHud('');
  }

  stop() { if (this.active) this.finish(false); }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    this.game.frameBlips.push(this.blip);
    if (this.marshal && dx * dx + dz * dz < PED_NEAR * PED_NEAR) this.marshal.update(dt);

    if (this.boltT > 0) {
      this.boltT -= dt;
      if (this.boltT <= 0) this.bolt.visible = false;
    }
    // storm lamp flicker only while live
    this.flick -= dt;
    if (this.active && this.flick <= 0) {
      this.flick = 0.08 + Math.random() * 0.12;
      this.lampMat.emissiveIntensity = Math.random() < 0.25 ? 0.4 : 1.6 + Math.random();
    } else if (!this.active && this.lampMat.emissiveIntensity !== 0.6) {
      this.lampMat.emissiveIntensity = 0.6;
    }

    const p = this.game.player.position;
    const nearStart = !this.game.player.vehicle && !this.game.dead &&
      (p.x - (CX - 2)) ** 2 + (p.z - CZ) ** 2 < 36;
    if (!this.active && nearStart) {
      (this.game as any).interact?.offer({
        id: 'neon-lightning-start', x: CX - 2, y: 1, z: CZ, r: 4, priority: 3,
        label: `Start lightning sign storm - ${PAY.petty} dollars`,
        act: () => {
          if (!charge(this.game, PAY.petty, 'neon lightning storm')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
          this.start();
        },
      });
      this.setHud('STORM SIGN RUN - tap to start, signs light in strike order');
    } else if (!this.active) this.setHud('');

    if (!this.active) return;
    // 10 Hz storm logic only while live
    this.tickAcc += dt;
    if (this.tickAcc >= 0.1) {
      this.tickAcc = 0;
      this.timeLeft -= 0.1;
      if (this.timeLeft <= 0) { this.finish(false); return; }
      if (this.expected >= 0) {
        this.holdLeft -= 0.1;
        if (this.holdLeft <= 0) { // missed: that sign stays dark, next strike moves on
          this.expected = -1;
          this.clean = false;
          this.game.hud.toast('MISSED STRIKE', 'The sign went dark - next strike picks another');
        }
      } else if (this.nextIdx < N) {
        this.strikeIn -= 0.1;
        if (this.strikeIn <= 0) { this.strike(); this.strikeIn = STRIKE_S; }
      } else if (this.litCount < N) {
        // all struck, waiting on taps
      }
      const mins = Math.floor(Math.max(0, this.timeLeft) / 60);
      const secs = Math.floor(Math.max(0, this.timeLeft) % 60);
      this.setHud(`LIGHTNING ${this.litCount}/${N} - ${mins}:${String(secs).padStart(2, '0')} left${this.expected >= 0 ? ' - tap the struck sign' : ''}`);
    }
    if (!this.game.player.vehicle && !this.game.dead) {
      for (let i = 0; i < N; i++) {
        if ((p.x - (CX - 0.18)) ** 2 + (p.z - this.signZ(i)) ** 2 < 14) {
          (this.game as any).interact?.offer({
            id: `neon-lightning-sign-${i}`, x: CX - 0.18, y: 2.3, z: this.signZ(i), r: 3.6,
            priority: i === this.expected ? 5 : 2,
            label: i === this.expected ? `Light sign ${i + 1} - struck next` : `Light sign ${i + 1}`,
            act: () => this.tapSign(i),
          });
        }
      }
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, lit: this.litCount, expected: this.expected, timeLeft: Math.max(0, Math.round(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.bolt.geometry.dispose();
    this.lampMat.dispose(); this.boltMat.dispose();
    this.panels.dispose();
    for (const b of this.beams) b.remove();
    this.ring.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.hud?.remove();
    delete (this.game as any).neonLightningSignRun;
  }
}
