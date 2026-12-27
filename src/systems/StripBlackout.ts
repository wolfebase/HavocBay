import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, pay } from '../core/Wallet';

const CX = 152, CZ = -41;
const FRONT_X = 152;
const FUSE_X = FRONT_X + 1.6;
const ROUND_LEN = 120;
const NEED = 6;
const HUSH_NEEDED = 0.6;
const CROWD_R = 18;
const NEAR = 300;
const _c = new THREE.Color();

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

/** Stone blackout front west of street x=164: DARK neon, fuse board, hush rail in one merged mesh.
 *  The fuse is stillness: the front lamp only flickers then dies while the crowd holds still,
 *  and a cut only counts on the hush. A moving-crowd cut costs 10 seconds. */
export class StripBlackout implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private glowMat: THREE.MeshStandardMaterial;
  private ring: InstHandle | null = null;
  private runProps: THREE.Object3D[] = [];
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#2fbf71', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private running = false;
  private t = 0;
  private timeLeft = ROUND_LEN;
  private cuts = 0;
  private hush = 0;
  private lampDead = false;
  private sampleAcc = 0;
  private hushAcc = 0;
  private crowdSeen = 0;
  private stillSeen = 0;

  constructor(private game: Game) {
    (game as any).stripBlackout = this;
    this.group.name = 'strip-blackout';
    this.game.gfx.scene.add(this.group);
    this.glowMat = mats.unique({ color: 0x201a10, emissive: 0xffd98a, emissiveIntensity: 0.05, roughness: 0.5 });
    this.buildFront();
    this.buildGlow();
    this.ring = inst.add('ring', { x: CX + 1, y: 0.05, z: CZ, scale: 3, color: 0x2fbf71, owner: this.group });
    props.add(this.group, 'neon', { x: FRONT_X + 0.3, y: 4.7, z: CZ, rotY: Math.PI / 2, text: 'DARK', color: 0x2fbf71 });
    this.runProps.push(
      props.add(this.group, 'lamp', { x: FRONT_X + 1.2, z: -48.7, rotY: Math.PI / 2, color: 0xffd98a }),
      props.add(this.group, 'floodlight', { x: FRONT_X + 1.2, z: -34.3, rotY: Math.PI / 2, color: 0xffd23f }),
      props.add(this.group, 'cones', { x: FRONT_X + 1.2, z: -53, rotY: Math.PI / 2, color: 0xff6a2a }),
      props.add(this.group, 'barrier', { x: FRONT_X + 2.6, z: -29.5, rotY: Math.PI / 2, color: 0xffd23f }),
      props.add(this.group, 'stall', { x: FRONT_X + 1.2, z: CZ, rotY: Math.PI / 2, text: 'HUSH CUT', color: 0x2fbf71 }),
    );
    for (const p of this.runProps) p.visible = false;
    this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(157.5, 0.9, -32), 0, 0x1e6b4a);
    this.car.input.handbrake = true;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(x, y, z);
    parts.push(paint(g, hex));
  }

  /** One merged stone front: wall, shutters, fuse board, hush rail, steps. One vertex-colour material. */
  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const stone = 0x6b6f72, stoneDark = 0x4a4d50, green = 0x1f7a4d, greenDark = 0x145233, gold = 0xd9a72e;
    this.box(parts, 1.2, 5.2, 34, FRONT_X - 0.6, 2.6, CZ, stone); // stone wall
    this.box(parts, 1.5, 0.6, 34.4, FRONT_X - 0.6, 5.35, CZ, greenDark); // green fascia
    this.box(parts, 1.5, 0.5, 34.4, FRONT_X - 0.6, 0.25, CZ, stoneDark); // plinth
    this.box(parts, 0.14, 0.22, 34, FRONT_X + 0.06, 4.9, CZ, gold); // gold trim line
    const shutterZ = [-53.5, -48.7, -43.9, -39.1, -34.3, -29.5];
    for (let i = 0; i < shutterZ.length; i++) {
      const z = shutterZ[i];
      this.box(parts, 0.18, 2.9, 3.6, FRONT_X + 0.15, 1.55, z, i % 2 ? green : greenDark); // shutter
      for (let s = 0; s < 6; s++) this.box(parts, 0.08, 0.07, 3.6, FRONT_X + 0.28, 0.55 + s * 0.45, z, 0x9aa08a); // slats
      this.box(parts, 0.1, 3.1, 0.12, FRONT_X + 0.18, 1.55, z - 1.86, stoneDark);
      this.box(parts, 0.1, 3.1, 0.12, FRONT_X + 0.18, 1.55, z + 1.86, stoneDark);
      this.box(parts, 0.1, 0.12, 3.84, FRONT_X + 0.18, 3.08, z, gold);
      this.box(parts, 1.4, 0.12, 3.8, FRONT_X + 0.7, 0.06, z, stoneDark); // step
    }
    // Fuse board: gold frame, dark face, six fuse nubs, at the offer spot.
    this.box(parts, 0.3, 1.5, 3.2, FRONT_X + 0.35, 1.45, CZ, gold);
    this.box(parts, 0.18, 1.28, 2.96, FRONT_X + 0.5, 1.45, CZ, 0x14161c);
    for (let i = 0; i < 6; i++) this.box(parts, 0.12, 0.34, 0.34, FRONT_X + 0.62, 1.45, CZ - 1.25 + i * 0.5, gold);
    this.box(parts, 0.3, 0.14, 3.2, FRONT_X + 0.35, 0.65, CZ, stoneDark); // board foot
    // Hush rail: low rail on the pavement, posts with gold caps.
    for (let z = -52; z <= -30; z += 3.8) {
      this.box(parts, 0.14, 1.0, 0.14, FRONT_X + 2.6, 0.5, z, stoneDark);
      this.box(parts, 0.2, 0.1, 0.2, FRONT_X + 2.6, 1.02, z, gold);
    }
    this.box(parts, 0.14, 0.1, 23, FRONT_X + 2.6, 0.94, CZ, green);
    this.box(parts, 0.12, 0.12, 23, FRONT_X + 2.6, 0.45, CZ, stoneDark);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.2 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  /** Front lamp bar + fuse-board lamps: one unique emissive material, flickers then dies on the hush. */
  private buildGlow() {
    const parts: THREE.BufferGeometry[] = [];
    const shutterZ = [-53.5, -48.7, -43.9, -39.1, -34.3, -29.5];
    for (const z of shutterZ) this.box(parts, 0.16, 0.12, 3.1, FRONT_X + 0.35, 2.95, z, 0xffffff);
    this.box(parts, 0.14, 0.4, 2.7, FRONT_X + 0.62, 1.95, CZ, 0xffffff); // lamp over the fuse board
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, this.glowMat);
    mesh.castShadow = false;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  start() { this.startRound(); }
  stop() { if (this.running) this.endRound(false); }

  private startRound() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'hush cut')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.running = true; this.timeLeft = ROUND_LEN; this.cuts = 0;
    this.hush = 0; this.lampDead = false; this.sampleAcc = 0; this.hushAcc = 0;
    this.crowdSeen = 0; this.stillSeen = 0;
    for (const p of this.runProps) p.visible = true;
    this.game.hud.toast('HUSH CUT', `Cut ${NEED} fuses on the hush - ${ROUND_LEN} seconds`);
    this.game.bus.emit('mission', { kind: 'start', id: 'strip-blackout', text: 'Hush Cut' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.55 });
  }

  private endRound(won: boolean) {
    if (!this.running) return;
    this.running = false;
    for (const p of this.runProps) p.visible = false;
    this.glowMat.emissiveIntensity = 0.05;
    this.setHud('');
    if (won) {
      pay(this.game, PAY.job, 'hush cut');
      this.game.bus.emit('mission', { kind: 'pass', id: 'strip-blackout' });
      this.game.hud.toast('HUSH CUT BANKED', `+${PAY.job} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.55 });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'strip-blackout' });
      this.game.hud.toast('HUSH CUT FAILED', 'The crowd would not hold still');
    }
  }

  /** Freeze nearby walkers into a hush, once every few seconds while the round runs. */
  private hushCrowd() {
    const ps = (this.game as any).pedestrians;
    if (!ps?.peds || typeof ps.beh?.setAct !== 'function') return;
    const r2 = CROWD_R * CROWD_R;
    for (const p of ps.peds) {
      if (!p.alive || p.room >= 0 || p.state === 'dead' || p.state === 'down' || p.state === 'tumble') continue;
      const dx = p.position.x - CX, dz = p.position.z - CZ;
      if (dx * dx + dz * dz > r2) continue;
      try { ps.beh.setAct(p, 'stand', 6, Math.atan2(CX - p.position.x, CZ - p.position.z)); } catch { /* ped recycled */ }
    }
  }

  /** Sample stillness 4x a second from real peds: still = idle, or cur speed under 0.3 m/s. */
  private sampleCrowd(dt: number) {
    this.sampleAcc += dt;
    if (this.sampleAcc < 0.25) return;
    this.sampleAcc = 0;
    const peds: { position: THREE.Vector3; alive: boolean; state: string; cur: number }[] =
      (this.game as any).pedestrians?.peds ?? [];
    let seen = 0, still = 0;
    const r2 = CROWD_R * CROWD_R;
    for (let i = 0; i < peds.length; i++) {
      const p = peds[i];
      if (!p.alive) continue;
      const dx = p.position.x - CX, dz = p.position.z - CZ;
      if (dx * dx + dz * dz > r2) continue;
      seen++; if (p.state === 'idle' || p.cur < 0.3) still++;
    }
    this.crowdSeen = seen; this.stillSeen = still;
    const frac = seen ? still / seen : 0;
    this.hush = Math.max(0, Math.min(1, this.hush + (frac >= 0.6 ? 0.18 : -0.22)));
    if (this.hush >= 0.85 && !this.lampDead) {
      this.lampDead = true;
      this.game.hud.toast('THE LIGHTS DIE', 'The crowd holds still - cut now');
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.5 });
    }
  }

  private cutFuse() {
    if (!this.running) return;
    if (this.hush >= HUSH_NEEDED) {
      this.cuts++;
      this.hush = Math.max(0, this.hush - 0.55); // the crowd stirs after a cut: hush again
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.55 });
      this.game.hud.toast(`FUSE ${this.cuts}/${NEED} CUT`, 'Clean cut on the hush');
      if (this.cuts >= NEED) this.endRound(true);
    } else {
      this.timeLeft -= 10;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.55 });
      this.game.hud.toast('CROWD IS MOVING', '-10 seconds');
      if (this.timeLeft <= 0) this.endRound(false);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.running; }

  update(dt: number) {
    this.t += dt;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!this.running) {
      if (onFoot && (p.x - (CX + 1)) ** 2 + (p.z - CZ) ** 2 < 20.25) {
        this.setHud(`Hush Cut - ${NEED} cuts, ${PAY.petty} dollars`);
        (this.game as any).interact?.offer({
          id: 'strip-blackout-start', x: CX + 1, y: 1, z: CZ, r: 4.5, priority: 5,
          label: `Start Hush Cut - ${NEED} cuts - ${PAY.petty} dollars`, act: () => this.startRound(),
        });
      } else this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRound(false); return; }
    this.hushAcc += dt;
    if (this.hushAcc >= 2.5) { this.hushAcc = 0; this.hushCrowd(); }
    this.sampleCrowd(dt);
    // The lamp: bright at first, flickers as the hush builds, dead once the hush holds.
    if (this.lampDead) this.glowMat.emissiveIntensity = 0.03;
    else if (this.hush >= 0.5) this.glowMat.emissiveIntensity = Math.sin(this.t * 27) > 0.3 ? 1.3 : 0.12;
    else this.glowMat.emissiveIntensity = 1.15 + Math.sin(this.t * 2.2) * 0.25 - this.cuts * 0.12;
    this.game.frameBlips.push(this.blip);
    this.setHud(`HUSH CUT ${this.cuts}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${this.hush >= HUSH_NEEDED ? 'HUSH - CUT NOW' : 'crowd moving'}`);
    if (!onFoot) return;
    if ((p.x - FUSE_X) ** 2 + (p.z - CZ) ** 2 < 20.25) {
      (this.game as any).interact?.offer({
        id: 'strip-blackout-cut', x: FUSE_X, y: 1.2, z: CZ, r: 4.5, priority: 6,
        label: this.hush >= HUSH_NEEDED ? `Cut fuse ${this.cuts + 1} - HUSH` : `Cut fuse - crowd moving (-10s)`,
        act: () => this.cutFuse(),
      });
    }
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, cuts: this.cuts,
      hush: Math.round(this.hush * 100) / 100, lampDead: this.lampDead,
      crowd: this.crowdSeen, still: this.stillSeen, timeLeft: Math.ceil(this.timeLeft),
    };
  }

  dispose() {
    this.disposed = true;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.glowMat.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).stripBlackout;
  }
}
