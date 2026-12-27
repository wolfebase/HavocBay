import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Getaway } from './Getaway';

const CX = -205;
const START_X = -176;
const START_Z = -264; // entrance ring / start offer on the pavement of street x = -164, by the tunnel mouth (Z1); the tunnel itself stays
const Z0 = -287;
const Z1 = -262; // tunnel ends 16 m off street z=-246
const NEAR = 280;
const DURATION = 240;
const TRAIN_EVERY = 25;
const TRAIN_PASS = 6;
const CUT_HOLD = 2;
const RUN_Z = [-283, -278, -273, -268];
const COPPER = 0xc97b3d;
const CUT_COL = 0x4a4a4f;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class SubwayCableHeist implements System {
  static anchor = { x: START_X, z: START_Z, r: 120 };
  private getaway: Getaway;
  private group = new THREE.Group();
  private cables!: InstBatch;
  private ring = inst.add('ring', { x: CX, y: 0.06, z: Z0, scale: 3, color: 0xffd23f, owner: this.group });
  private entranceRing = inst.add('ring', { x: START_X, y: 0.06, z: START_Z, scale: 4, color: 0xff9a3d, owner: this.group });
  private lampMat = mats.uniqueBasic({ color: 0x223344 });
  private lamp: THREE.Mesh | null = null;
  private geo: THREE.BufferGeometry | null = null;
  private guard: CharacterModel | null = null;
  private guardZ = Z1;
  private guardDir = 1;
  private guardCaughtCd = 0;
  private guardT = 0;
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private trainT = TRAIN_EVERY;
  private passLeft = 0;
  private trainPassing = false;
  private tickAcc = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastLamp = false;
  private blip: Blip = { x: CX, z: RUN_Z[0], color: '#ff9a3d', size: 10 };
  private cutCount = 0;
  private earned = 0;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[-175, -218, 'the scrap dealer'], [-205, -312, 'the coal hatch'], [-175, -399, 'the ice cellar']], 130, 'copper');
    (game as any).subwayCableHeist = this;
    this.group.name = 'subway-cable-heist';
    this.group.userData.hero = true;
    this.game.gfx.scene.add(this.group);
    this.buildTunnel();
    this.buildCables();
    this.buildGuard();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
  }

  busy() { return this.active; }

  private buildTunnel() {
    const parts: THREE.BufferGeometry[] = [];
    const mid = (Z0 + Z1) / 2;
    const len = Z1 - Z0;
    const push = (geo: THREE.BufferGeometry, x: number, y: number, z: number, col: number) => {
      const g = geo.toNonIndexed();
      g.translate(x, y, z);
      parts.push(tint(g, col));
    };
    push(new THREE.BoxGeometry(11, 0.4, len + 2), CX, -0.2, mid, 0x2b2f36);
    push(new THREE.BoxGeometry(0.6, 4.2, len + 2), CX - 5.4, 2.1, mid, 0x3a3f47);
    push(new THREE.BoxGeometry(0.6, 4.2, len + 2), CX + 5.4, 2.1, mid, 0x3a3f47);
    push(new THREE.BoxGeometry(11.4, 0.4, len + 2), CX, 4.4, mid, 0x333842);
    for (let i = 0; i < 3; i++) push(new THREE.BoxGeometry(10.6, 0.35, 0.7), CX, 4.1, Z0 + 3 + i * 8, 0x4a3b2a);
    push(new THREE.BoxGeometry(0.35, 0.25, len), CX - 1.4, 0.15, mid, 0x8a9099);
    push(new THREE.BoxGeometry(0.35, 0.25, len), CX + 1.4, 0.15, mid, 0x8a9099);
    push(new THREE.BoxGeometry(0.5, 0.5, len), CX - 3.4, 0.25, mid, 0x5a3a22);
    push(new THREE.BoxGeometry(0.5, 0.5, len), CX + 3.4, 0.25, mid, 0x5a3a22);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
    this.lamp = new THREE.Mesh(new THREE.BoxGeometry(9, 0.18, len), this.lampMat);
    this.lamp.position.set(CX, 4.15, mid);
    this.lamp.matrixAutoUpdate = false;
    this.lamp.updateMatrix();
    this.group.add(this.lamp);
  }

  private buildCables() {
    this.cables = inst.batch('pole', 8, { owner: this.group, base: new THREE.Matrix4().makeScale(0.18, 3.4, 0.18), color: COPPER });
    for (let i = 0; i < 4; i++) {
      for (let s = 0; s < 2; s++) {
        const k = i * 2 + s;
        _m.makeTranslation(CX - 3.4 + s * 6.8, 0, RUN_Z[i]);
        this.cables.setMatrixAt(k, _m);
        this.cables.setColorAt(k, _c.set(COPPER));
      }
    }
  }

  private buildGuard() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('police', false, () => 0.42));
      m.object.position.set(CX + 2.6, 0, this.guardZ);
      m.object.visible = false;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.guard = m;
    } catch { this.guard = null; }
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= 0 && h < 5;
  }

  private start() {
    if (this.active || this.disposed || !this.hoursOpen()) return;
    this.active = true;
    this.idx = 0;
    this.timeLeft = DURATION;
    this.cutCount = 0;
    this.earned = 0;
    this.trainT = TRAIN_EVERY;
    this.passLeft = 0;
    this.trainPassing = false;
    this.lastLamp = false;
    this.lampMat.color.set(0x223344);
    this.guardCaughtCd = 0;
    this.guardZ = Z1;
    this.guardDir = 1;
    this.game.bus.emit('mission', { kind: 'start', id: 'subway-cable-heist', text: 'Strip 4 cable runs before the next train, then get away' });
    this.game.hud.toast('CABLE HEIST', 'Strip 4 runs. Beat the trains. Then get away. 4 minutes.');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private cutCurrent() {
    if (!this.active) return;
    if (this.trainPassing) {
      this.timeLeft -= 10;
      try { this.game.wanted.addHeat(50); } catch { /* wanted may be absent */ }
      this.game.hud.toast('TRAIN SPOTTED YOU', '-10 seconds, +50 heat');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 });
    }
    const pay = this.game.wanted.level > 0 ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.earned += pay;
    this.cutCount++;
    for (let s = 0; s < 2; s++) this.cables.setColorAt(this.idx * 2 + s, _c.set(CUT_COL));
    this.game.bus.emit('cash', { amount: pay, reason: 'copper cable' });
    this.game.hud.toast(`CABLE ${this.cutCount}/4 COILED`, `+${pay} dollars`);
    this.idx++;
    if (this.idx >= 4 && !this.getaway.on) {
      this.ring.setVisible(false);
      this.entranceRing.setVisible(false);
      if (this.guard) this.guard.object.visible = false;
      this.setHud('');
      this.getaway.start(() => this.finish(true), () => this.finish(false));
    }
  }

  private finish(ok: boolean) {
    const was = this.active;
    this.active = false;
    if (this.guard) this.guard.object.visible = false;
    this.setHud('');
    if (!was) return;
    this.getaway.stop();
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'subway cable heist' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'subway-cable-heist' });
      this.game.hud.toast('HEIST COMPLETE', `+${PAY.heist} dollars bonus`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'subway-cable-heist' });
      this.game.hud.toast('HEIST FAILED', 'The copper stayed in the tunnel');
    }
    for (let k = 0; k < 8; k++) this.cables.setColorAt(k, _c.set(COPPER));
    this.idx = 0;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - Z0;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    this.entranceRing.setVisible(near && this.hoursOpen() && !this.active && !this.game.player.vehicle);
    if (!near) return;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (!this.active) {
      if (onFoot && this.hoursOpen() && (p.x - START_X) ** 2 + (p.z - START_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'subway-cable-heist-start', x: START_X, y: 1, z: START_Z, r: 4, priority: 4,
          label: `Start cable heist - 4 runs, then get away - ${PAY.heist} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud(this.hoursOpen() ? '' : 'Cable heist runs 00:00-05:00');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.finish(false); return; }

    this.tickAcc += dt;
    if (this.tickAcc >= 1) {
      this.tickAcc = 0;
      if (this.trainPassing) {
        this.passLeft -= 1;
        if (this.passLeft <= 0) { this.trainPassing = false; this.trainT = TRAIN_EVERY; }
      } else {
        this.trainT -= 1;
        if (this.trainT <= 0) { this.trainPassing = true; this.passLeft = TRAIN_PASS; }
      }
      this.guardCaughtCd = Math.max(0, this.guardCaughtCd - 1);
    }
    const wantLamp = this.trainPassing;
    if (wantLamp !== this.lastLamp) {
      this.lastLamp = wantLamp;
      this.lampMat.color.set(wantLamp ? 0xffe9b0 : 0x223344);
    }

    const rz = RUN_Z[this.idx];
    this.blip.x = CX; this.blip.z = rz;
    this.game.frameBlips.push(this.blip);
    this.ring.set(CX, 0.06, rz, 3.4);
    this.ring.setVisible(true);

    if (onFoot && (p.x - CX) ** 2 + (p.z - rz) ** 2 < 12.25) {
      (this.game as any).interact?.offer({
        id: 'subway-cable-cut', x: CX, y: 1, z: rz, r: 3.5, priority: 5, hold: CUT_HOLD,
        label: `Hold to cut cable ${this.idx + 1}/4`,
        act: () => this.cutCurrent(),
      });
    }

    if (this.guard) {
      this.guard.object.visible = true;
      this.guardZ += this.guardDir * 2.4 * dt;
      if (this.guardZ <= Z0 + 2) { this.guardZ = Z0 + 2; this.guardDir = 1; }
      if (this.guardZ >= Z1 - 1) { this.guardZ = Z1 - 1; this.guardDir = -1; }
      this.guard.object.position.set(CX + 2.6, 0, this.guardZ);
      this.guard.object.rotation.y = this.guardDir > 0 ? 0 : Math.PI;
      this.guardT += dt;
      if (this.guardT > 0.5) { this.guardT = 0; this.guard.play('walk', 0.15); }
      this.guard.update(dt);
      if (this.guardCaughtCd <= 0 && onFoot && (p.x - (CX + 2.6)) ** 2 + (p.z - this.guardZ) ** 2 < 9) {
        this.guardCaughtCd = 5;
        this.timeLeft -= 10;
        this.game.hud.toast('GUARD SPOTTED YOU', '-10 seconds');
        try { this.game.wanted.addHeat(25); } catch { /* wanted may be absent */ }
      }
    }
    const secs = Math.ceil(this.timeLeft);
    this.setHud(`${this.trainPassing ? 'TRAIN IN THE TUNNEL - HIDE! ' : ''}Cables ${this.cutCount}/4  Time ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, idx: this.idx, timeLeft: Math.max(0, Math.round(this.timeLeft)), trainPassing: this.trainPassing, hoursOpen: this.hoursOpen(), earned: this.earned };
  }

  dispose() {
    this.getaway.dispose();
    if (this.disposed) return;
    this.disposed = true;
    this.active = false;
    this.hud?.remove();
    this.ring.remove();
    this.entranceRing.remove();
    try { this.cables.dispose(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.geo?.dispose();
    this.lamp?.geometry.dispose();
    this.lampMat.dispose();
    delete (this.game as any).subwayCableHeist;
  }
}
