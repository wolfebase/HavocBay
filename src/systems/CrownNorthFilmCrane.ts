/**
 * S3579 - Crown Heights north row: a film crane lights the z = -492 kerb.
 * The light is the take: an extra only counts while the crane light is on them,
 * so you hold on the light, not on the clapper. Pavement at (-24, -480),
 * ground y 0. A shoot auto-starts every 5 real minutes and lasts 60-90 s.
 * Hold 1 s while lit for PAY.petty; a dark hold costs 10 s; 6 lit holds
 * pay PAY.job. Crane, extras and parked car stay on the pavement / kerb bay.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -24, CZ = -480;
const NEAR = 300, NEED = 6, HOLD_S = 1, LIGHT_R = 2.4;
const BASE_X = -24, BASE_Z = -476.5;
const ARM_LEN = 6.2, PIVOT_Y = 3.1;
const CAR_X = -38, CAR_Z = -485.5;
const EXTRA_SPOTS: [number, number][] = [[-29, -481.5], [-24.5, -482.5], [-20, -481.5], [-24, -479.5]];

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class CrownNorthFilmCrane implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private armPivot = new THREE.Group();
  private ownGeos: THREE.BufferGeometry[] = [];
  private hullMat = mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.45 });
  private lampMat = mats.unique({ color: 0xfff2c4, emissive: 0xffd98a, emissiveIntensity: 0.4, roughness: 0.4 });
  private ring!: ReturnType<typeof inst.add>;
  private disc!: ReturnType<typeof inst.add>;
  private extras: CharacterModel[] = [];
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = 75;
  private elapsed = 0;
  private litCount = 0;
  private nextAuto = 300;
  private lightAcc = 0;
  private yaw = 0;
  private lit = false;
  private lightX = BASE_X;
  private lightZ = BASE_Z + ARM_LEN;
  private lastVisible: boolean | null = null;
  private lastEmissive = NaN;
  private lastDiscKey = '';

  constructor(private game: Game) {
    (game as any).crownNorthFilmCrane = this;
    this.group.name = 'crown-north-film-crane';
    this.liveGroup.name = 'crown-north-film-crane-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    this.buildCrane();
    this.liveGroup.add(this.armPivot);
    this.buildArm();
    this.buildDressing();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.disc = inst.add('disc', { x: CX, y: 0.07, z: CZ, scale: LIGHT_R, color: 0xffd98a, owner: this.liveGroup, visible: false });
    this.spawnExtras();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down mid-shoot'); });
  }

  busy(): boolean { return this.active; }
  stop() { if (this.active) this.end(false, 'Shoot called off'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  start() {
    if (this.active || this.disposed || this.game.dead) return;
    this.active = true;
    this.liveGroup.visible = true;
    this.spawnCar();
    this.left = 60 + Math.random() * 30;
    this.elapsed = 0; this.litCount = 0; this.lightAcc = 0; this.lit = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-north-film-crane', text: `Hold ${NEED} takes in the light` });
    this.game.hud.toast('FILM CRANE LIVE!', `Join as an extra - hold ${NEED} times in the light - ${Math.ceil(this.left)} s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private buildCrane() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz);
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    // Stone foot, green mast and gold trim, gold counterweight behind the pivot.
    put(new THREE.BoxGeometry(2.2, 0.35, 2.2), 0x8d8578, BASE_X, 0.18, BASE_Z);
    put(new THREE.BoxGeometry(1.5, 0.3, 1.5), 0x6f675c, BASE_X, 0.5, BASE_Z);
    put(new THREE.BoxGeometry(0.5, PIVOT_Y, 0.5), 0x2f8f5b, BASE_X, PIVOT_Y / 2 + 0.4, BASE_Z);
    put(new THREE.BoxGeometry(0.7, 0.25, 0.7), 0xd4a017, BASE_X, 0.85, BASE_Z);
    put(new THREE.BoxGeometry(0.7, 0.25, 0.7), 0xd4a017, BASE_X, 1.8, BASE_Z);
    put(new THREE.BoxGeometry(1.2, 0.9, 0.5), 0xd4a017, BASE_X, 1.6, BASE_Z - 1.4);
    put(new THREE.BoxGeometry(0.12, 0.9, 0.12), 0x2f8f5b, BASE_X - 0.6, 1.2, BASE_Z - 1.15, 0.5);
    put(new THREE.BoxGeometry(0.12, 0.9, 0.12), 0x2f8f5b, BASE_X + 0.6, 1.2, BASE_Z - 1.15, 0.5);
    put(new THREE.CylinderGeometry(0.28, 0.28, 0.2, 12), 0x3a3f44, BASE_X, PIVOT_Y + 0.35, BASE_Z);
    // Outriggers and a small operator cab, all on the pavement.
    for (const s of [-1, 1]) {
      put(new THREE.BoxGeometry(1.4, 0.18, 0.3), 0x2f8f5b, BASE_X + s * 1.5, 0.5, BASE_Z);
      put(new THREE.BoxGeometry(0.3, 0.18, 1.4), 0x2f8f5b, BASE_X, 0.5, BASE_Z + s * 1.5);
    }
    put(new THREE.BoxGeometry(1.0, 0.9, 1.0), 0xc8ccd2, BASE_X - 1.0, 1.2, BASE_Z + 1.2);
    put(new THREE.BoxGeometry(0.85, 0.4, 0.85), 0x2a6fd8, BASE_X - 1.0, 1.85, BASE_Z + 1.2);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.ownGeos.push(merged);
    const mesh = new THREE.Mesh(merged, this.hullMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.userData.noBatch = true;
    this.liveGroup.add(mesh);
  }

  private buildArm() {
    this.armPivot.position.set(BASE_X, PIVOT_Y, BASE_Z);
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz);
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    // Boom reaching +z, green with a gold spine, brace struts back to the mast.
    put(new THREE.BoxGeometry(0.35, 0.35, ARM_LEN), 0x2f8f5b, 0, 0, ARM_LEN / 2);
    put(new THREE.BoxGeometry(0.12, 0.12, ARM_LEN - 0.4), 0xd4a017, 0, 0.28, ARM_LEN / 2);
    for (const s of [-1, 1]) {
      put(new THREE.BoxGeometry(0.1, 0.1, ARM_LEN * 0.75), 0xd4a017, s * 0.32, -0.12, ARM_LEN * 0.42, 0.25, 0, s * 0.12);
      put(new THREE.BoxGeometry(0.18, 0.18, 0.18), 0x3a3f44, s * 0.32, 0, ARM_LEN * 0.75);
    }
    // Light head: dark housing and a gold yoke at the boom tip.
    put(new THREE.BoxGeometry(1.1, 0.8, 0.6), 0x2b2f33, 0, 0, ARM_LEN);
    put(new THREE.BoxGeometry(1.3, 0.14, 0.8), 0xd4a017, 0, 0.47, ARM_LEN);
    put(new THREE.BoxGeometry(1.3, 0.14, 0.8), 0xd4a017, 0, -0.47, ARM_LEN);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.ownGeos.push(merged);
    const boom = new THREE.Mesh(merged, this.hullMat);
    boom.castShadow = false; boom.receiveShadow = true;
    boom.userData.noBatch = true;
    this.armPivot.add(boom);
    // The lens itself: one unique emissive material, bright only on a take.
    const lensGeo = new THREE.PlaneGeometry(0.9, 0.6);
    this.ownGeos.push(lensGeo);
    const lens = new THREE.Mesh(lensGeo, this.lampMat);
    lens.position.set(0, 0, ARM_LEN + 0.32);
    lens.rotation.x = 0.35;
    lens.castShadow = false;
    lens.userData.noBatch = true;
    this.armPivot.add(lens);
  }

  private buildDressing() {
    props.add(this.group, 'neon', { x: CX, y: 3.0, z: -481, rotY: Math.PI, text: 'FILM', color: 0xffd23f });
    props.add(this.liveGroup, 'lamp', { x: CX + 5, z: CZ + 4 });
    props.add(this.liveGroup, 'floodlight', { x: CX + 5.4, z: CZ - 1.5, rotY: -Math.PI / 2 });
  }

  private spawnExtras() {
    for (let i = 0; i < EXTRA_SPOTS.length; i++) {
      try {
        const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
        m.applyLook(randomLook('casual', i % 2 === 1, () => 0.19 + i * 0.13));
        m.object.position.set(EXTRA_SPOTS[i][0], 0, EXTRA_SPOTS[i][1]);
        m.object.rotation.y = Math.atan2(BASE_X - EXTRA_SPOTS[i][0], BASE_Z - EXTRA_SPOTS[i][1]);
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.liveGroup.add(m.object);
        this.extras.push(m);
      } catch { /* extras are dressing; the shoot runs without one */ }
    }
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CAR_X, 0.9, CAR_Z), Math.PI / 2, 0x2f8f5b);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
  }

  private holdWork() {
    if (!this.active || this.disposed) return;
    if (this.lit) {
      this.litCount++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'film crane lit hold' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.litCount >= NEED) { this.end(true, `${NEED} lit holds - the director called it`); return; }
      this.game.hud.toast(`IN THE LIGHT ${this.litCount}/${NEED}`, `+${PAY.petty} dollars - stay with the light`);
    } else {
      this.left = Math.max(0, this.left - 10);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      this.game.hud.toast('OUT OF THE LIGHT!', 'The crane light is elsewhere -10 s. Move into the bright pool.');
    }
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.liveGroup.visible = false;
    this.disc.setVisible(false);
    this.yaw = 0; this.armPivot.rotation.y = 0;
    this.removeCar();
    this.nextAuto = this.game.time + 300;
    this.lit = false;
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'film crane six lit holds' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-north-film-crane', text: `${NEED} lit holds` });
      this.game.hud.toast('SHOOT BANKED!', `${why} - +${PAY.job} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-north-film-crane', text: why });
      this.game.hud.toast('SHOOT OVER', why);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const distSq = dx * dx + dz * dz;
    if (!this.active && distSq < NEAR * NEAR && this.game.time >= this.nextAuto) this.start();
    if (distSq > NEAR * NEAR) {
      if (this.lastVisible !== false) { this.lastVisible = false; this.group.visible = false; }
      return;
    }
    if (this.lastVisible !== true) { this.lastVisible = true; this.group.visible = true; }
    this.liveGroup.visible = this.active;
    const d = Math.min(dt, 0.05);
    // The crane swings its light across the extras; at rest the arm parks.
    const wantYaw = this.active ? Math.sin(this.elapsed * 0.45) * 0.75 : 0;
    this.yaw += (wantYaw - this.yaw) * Math.min(1, d * 2.5);
    if (Math.abs(this.armPivot.rotation.y - this.yaw) > 1e-4) this.armPivot.rotation.y = this.yaw;
    const wantGlow = this.active ? 2.2 : 0.4;
    if (this.lastEmissive !== wantGlow) { this.lastEmissive = wantGlow; this.lampMat.emissiveIntensity = wantGlow; }
    if (this.active) {
      this.left -= d; this.elapsed += d;
      this.lightAcc += d;
      while (this.lightAcc >= 0.1) { // light check: 10 Hz only while a shoot is live
        this.lightAcc -= 0.1;
        this.lightX = BASE_X + Math.sin(this.yaw) * ARM_LEN;
        this.lightZ = BASE_Z + Math.cos(this.yaw) * ARM_LEN;
        const p = this.game.player.position;
        this.lit = !this.game.player.vehicle && !this.game.dead && (p.x - this.lightX) ** 2 + (p.z - this.lightZ) ** 2 < LIGHT_R * LIGHT_R;
        const key = `${Math.round(this.lightX * 2)}:${Math.round(this.lightZ * 2)}`;
        if (this.lastDiscKey !== key) {
          this.lastDiscKey = key;
          this.disc.set(this.lightX, 0.07, this.lightZ, LIGHT_R);
          this.disc.setVisible(true);
          this.disc.setColor(this.lit ? 0xfff2c4 : 0xffd98a);
        }
      }
      if (this.left <= 0) { this.end(false, 'The shoot window closed'); this.disc.setVisible(false); return; }
    } else if (this.disc.visible) {
      this.disc.setVisible(false);
    }
    if (this.active && distSq < 120 * 120) for (const e of this.extras) e.update(dt);
    const p = this.game.player.position;
    const nearSet = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 81;
    if (!this.active) {
      if (nearSet) {
        (this.game as any).interact?.offer({
          id: 'crown-north-film-crane-start', x: CX, y: 1.2, z: CZ, r: 6, priority: 4,
          label: `Join the shoot as an extra - ${NEED} lit holds for ${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.setHud('FILM CRANE - tap the prompt to join the shoot');
      } else this.setHud('');
      this.ring.set(CX, 0.06, CZ, 3);
      return;
    }
    this.game.frameBlips.push(this.blip);
    if (nearSet) {
      (this.game as any).interact?.offer({
        id: 'crown-north-film-crane-hold', x: CX, y: 1.2, z: CZ, r: 6, priority: 5, hold: HOLD_S,
        label: this.lit ? `Hold in the light - ${this.litCount + 1}/${NEED}, +${PAY.petty} dollars` : `Move into the light - ${this.litCount}/${NEED} done`,
        act: () => this.holdWork(),
      });
    }
    this.setHud(`FILM SHOOT ${this.litCount}/${NEED} lit holds - ${this.lit ? 'LIGHT ON YOU - hold!' : 'get into the bright pool'} - ${Math.ceil(this.left)}s`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, lit: this.lit, litCount: this.litCount, left: Math.ceil(this.left), yaw: Math.round(this.yaw * 100) / 100 };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const e of this.extras) this.liveGroup.remove(e.object);
    this.extras.length = 0;
    this.removeCar();
    this.ring?.remove();
    this.disc?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.ownGeos) g.dispose();
    this.lampMat.dispose(); // hullMat is shared via mats.std - never disposed
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).crownNorthFilmCrane;
  }
}
