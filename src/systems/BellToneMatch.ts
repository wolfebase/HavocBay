import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -300, CZ = 1828;
const GY = 4.1;
const NEAR = 300;
const MATCH_TIME = 120;
const GOAL = 6;
const GONG_X = [-3.3, -1.1, 1.1, 3.3];
const GONG_R = [0.78, 0.64, 0.5, 0.38];
const RATES = [0.55, 0.7, 0.86, 1.05];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class BellToneMatch implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private gongs: THREE.Mesh | null = null;
  private gongMat = mats.unique({ color: 0xd8a83a, roughness: 0.35, metalness: 0.85, emissive: 0xffaa33, emissiveIntensity: 0 });
  private orbs!: InstBatch;
  private ringH!: InstHandle;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8ff', size: 9 };
  private timeLeft = 0;
  private matches = 0;
  private target = -1;
  private tremble = 0;
  private nextStrike = 0;
  private shownTarget = -99;
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).bellToneMatch = this;
    this.group.name = 'bell-tone-match';
    this.runGroup.name = 'bell-tone-match-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.build();
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 9.5, GY + 0.9, CZ + 6.5), -0.45, 0x20c8c0);
      this.car.input.handbrake = true;
    } catch { /* car is dressing only */ }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private box(w: number, h: number, d: number, x: number, y: number, z: number): THREE.BufferGeometry {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    g.translate(x, y, z);
    return g;
  }

  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return null;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    return mesh;
  }

  private build() {
    // Rest: only the turquoise BELL sign and one ring (diameter 3 m).
    props.add(this.group, 'neon', { x: CX, y: GY + 3.4, z: CZ - 2.4, rotY: Math.PI, text: 'BELL', color: 0x2fd8ff });
    this.ringH = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ - 1, scale: 1.5, color: 0x2fd8ff, owner: this.group });

    // Run only: coral bell front (wood frame + coral panel + turquoise trim).
    const frame: THREE.BufferGeometry[] = [];
    for (const sx of [-5.2, 5.2]) for (const sz of [-1.1, 1.1]) frame.push(this.box(0.32, 4.4, 0.32, CX + sx, GY + 2.2, CZ + sz));
    frame.push(this.box(11.2, 0.35, 0.35, CX, GY + 4.4, CZ - 1.1));
    frame.push(this.box(11.2, 0.35, 0.35, CX, GY + 4.4, CZ + 1.1));
    const frameMesh = this.merged(frame, mats.look('wood'));
    if (frameMesh) this.runGroup.add(frameMesh);

    const coral: THREE.BufferGeometry[] = [
      this.box(10.4, 2.3, 0.3, CX, GY + 2.7, CZ - 1.15),
      this.box(11.4, 0.3, 3.4, CX, GY + 4.55, CZ),
    ];
    const coralMesh = this.merged(coral, mats.std({ color: 0xff6b5e, roughness: 0.7 }));
    if (coralMesh) this.runGroup.add(coralMesh);

    const trim: THREE.BufferGeometry[] = [
      this.box(10.6, 0.24, 0.12, CX, GY + 3.95, CZ - 1.35),
      this.box(10.6, 0.24, 0.12, CX, GY + 1.5, CZ - 1.35),
      this.box(0.24, 2.7, 0.12, CX - 5.05, GY + 2.7, CZ - 1.35),
      this.box(0.24, 2.7, 0.12, CX + 5.05, GY + 2.7, CZ - 1.35),
    ];
    const trimMesh = this.merged(trim, mats.std({ color: 0x20c8c0, roughness: 0.5, metalness: 0.3 }));
    if (trimMesh) this.runGroup.add(trimMesh);

    // Four gongs merged into one mesh, hung on the coral front.
    const gongs: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const disc = new THREE.CylinderGeometry(GONG_R[i], GONG_R[i], 0.13, 20).toNonIndexed();
      disc.rotateX(Math.PI / 2);
      disc.translate(CX + GONG_X[i], GY + 2.7, CZ - 1.45);
      gongs.push(disc);
      const boss = new THREE.CylinderGeometry(GONG_R[i] * 0.32, GONG_R[i] * 0.32, 0.2, 12).toNonIndexed();
      boss.rotateX(Math.PI / 2);
      boss.translate(CX + GONG_X[i], GY + 2.7, CZ - 1.52);
      gongs.push(boss);
      const hanger = this.box(0.1, 0.7, 0.1, CX + GONG_X[i], GY + 4.05, CZ - 1.3);
      gongs.push(hanger);
    }
    const gongGeo = mergeGeometries(gongs, false);
    gongs.forEach((g) => g.dispose());
    if (gongGeo) {
      this.myGeos.push(gongGeo);
      this.gongs = new THREE.Mesh(gongGeo, this.gongMat);
      this.gongs.castShadow = false;
      this.gongs.matrixAutoUpdate = true;
      this.runGroup.add(this.gongs);
    }
    // Match lamp: one mesh sharing the gong material, so the tremble pulses both.
    const lampGeo = new THREE.SphereGeometry(0.18, 10, 8);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.gongMat);
    lamp.position.set(CX, GY + 4.95, CZ - 1.1);
    this.runGroup.add(lamp);

    this.orbs = inst.batch('orb', 4, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(0.2, 0.2, 0.2) });
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(CX + GONG_X[i], GY + 3.85, CZ - 1.45);
      this.orbs.setMatrixAt(i, _m);
      this.orbs.setColorAt(i, _c.setHex(0x333333));
    }
    this.orbs.instanceMatrix.needsUpdate = true;

    // Five more PropKit props (six total with the rest sign), all on free ground south of the front.
    props.add(this.runGroup, 'stall', { x: CX - 8, y: GY, z: CZ - 5.5, rotY: 0.3, text: 'GONG\nTEA', color: 0xff6b5e });
    props.add(this.runGroup, 'lamp', { x: CX + 8, y: GY, z: CZ - 5.5 });
    props.add(this.runGroup, 'floodlight', { x: CX + 9.5, y: GY, z: CZ - 2, rotY: -0.6, color: 0x2fd8ff });
    props.add(this.runGroup, 'desk', { x: CX - 4.5, y: GY, z: CZ - 4.6, rotY: 0.4, text: 'MATCH' });
    props.add(this.runGroup, 'cones', { x: CX + 6, y: GY, z: CZ - 4.6, rotY: 0.2 });
  }

  private raining(): boolean { return (this.game as any).weather?.raining === true; }

  start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'bell tone match')) {
      this.game.hud.toast('SHORT ON CASH', `${PAY.petty} dollars to play`);
      return;
    }
    this.running = true;
    this.runGroup.visible = true;
    this.matches = 0;
    this.timeLeft = MATCH_TIME;
    this.target = -1;
    this.tremble = 0;
    this.nextStrike = 0;
    this.shownTarget = -99;
    this.game.bus.emit('mission', { kind: 'start', id: 'bell-tone-match', text: 'Tremble Match' });
    this.game.hud.toast('TREMBLE MATCH', 'Tap only while a gong trembles');
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.runGroup.visible = false;
    this.target = -1;
    this.tremble = 0;
    this.gongMat.emissiveIntensity = 0;
    if (this.gongs) { this.gongs.position.y = 0; this.gongs.rotation.z = 0; }
    this.setHud('');
  }

  busy(): boolean { return this.running; }

  private strike() {
    let i = (Math.random() * 4) | 0;
    if (i === this.target) i = (i + 1) % 4;
    this.target = i;
    this.tremble = 2.4 + (this.raining() ? 0.8 : 0);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', {
      volume: 0.6, rate: RATES[i], position: this.game.player.position,
    });
    this.refreshOrbs();
  }

  private refreshOrbs() {
    if (this.shownTarget === this.target) return;
    this.shownTarget = this.target;
    for (let i = 0; i < 4; i++) this.orbs.setColorAt(i, _c.setHex(i === this.target ? 0x2fd8ff : 0x333333));
    this.orbs.instanceColor!.needsUpdate = true;
  }

  private onMatch() {
    if (!this.running) return;
    if (this.target >= 0 && this.tremble > 0) {
      this.matches++;
      this.game.hud.toast('MATCH', `${this.matches} of ${GOAL} - gong ${this.target + 1}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      this.target = -1;
      this.tremble = 0;
      this.nextStrike = 0.6;
      this.refreshOrbs();
      if (this.matches >= GOAL) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'tremble match' });
        this.game.hud.toast('MATCH BANKED', `+${PAY.job} dollars`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'bell-tone-match' });
        this.stop();
      }
      return;
    }
    this.timeLeft -= 10;
    this.game.hud.toast('STILL GONG', 'That one had stopped - 10 seconds lost');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
    if (this.timeLeft <= 0) {
      this.game.hud.toast('TIME UP', 'The gongs fall silent');
      this.game.bus.emit('mission', { kind: 'fail', id: 'bell-tone-match' });
      this.stop();
    }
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
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.runGroup.visible = this.running;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const pNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64 && !this.game.player.vehicle && !this.game.dead;

    if (!this.running) {
      if (pNear) {
        (this.game as any).interact?.offer({
          id: 'bell-tone-match', x: CX, y: GY + 1, z: CZ - 2, r: 8, priority: 3,
          label: `Match the tremble - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
        this.setHud('BELL - tap to match the tremble');
      } else this.setHud('');
      this.game.frameBlips.push(this.blip);
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) {
      this.game.hud.toast('TIME UP', 'The gongs fall silent');
      this.game.bus.emit('mission', { kind: 'fail', id: 'bell-tone-match' });
      this.stop();
      return;
    }
    if (this.tremble > 0) {
      this.tremble -= d;
      if (this.tremble <= 0) {
        this.tremble = 0;
        this.target = -1;
        this.nextStrike = 1 + Math.random() * 1.5;
        this.refreshOrbs();
      }
    } else {
      this.nextStrike -= d;
      if (this.nextStrike <= 0) this.strike();
    }
    const trembling = this.tremble > 0;
    const strength = trembling ? Math.min(1, this.tremble) : 0;
    this.gongMat.emissiveIntensity = trembling ? 0.5 + 1.1 * Math.abs(Math.sin(this.game.time * 18)) * strength : 0;
    if (this.gongs) {
      this.gongs.position.y = trembling ? Math.sin(this.game.time * 42) * 0.02 * strength : 0;
      this.gongs.rotation.z = trembling ? Math.sin(this.game.time * 37) * 0.008 * strength : 0;
    }
    if (pNear) {
      (this.game as any).interact?.offer({
        id: 'bell-tone-match-hit', x: CX, y: GY + 1, z: CZ - 2, r: 8, priority: 4,
        label: trembling ? `Match gong ${this.target + 1} - trembling!` : 'Match a gong - wait for a tremble',
        act: () => this.onMatch(),
      });
    }
    this.setHud(trembling
      ? `GONG ${this.target + 1} TREMBLES - match now!  ${this.matches}/${GOAL} - ${Math.ceil(this.timeLeft)}s`
      : `Wait for a tremble  ${this.matches}/${GOAL} - ${Math.ceil(this.timeLeft)}s`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, matches: this.matches, target: this.target, tremble: +this.tremble.toFixed(2), timeLeft: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      this.game.removeVehicle(this.car);
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.gongMat.dispose();
    for (const g of this.myGeos) g.dispose();
    this.orbs.dispose();
    this.ringH.remove();
    this.hud?.remove();
    delete (this.game as any).bellToneMatch;
  }
}
