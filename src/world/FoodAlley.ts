/**
 * S3600 - Palm Flats Food Alley, the grill row is one long steam.
 * A stucco alley front (CX 369, CZ 267, ground y 0) with coral stall roofs,
 * a brass steam pipe and a neon FOOD sign facing the z 246 kerb. The steam
 * is the menu: it rolls stall to stall every 5 seconds on one unique
 * emissive material, and a grill only serves while its steam rises.
 * Steam Serve: hold at the pipe for PAY.petty to start a 120-second service;
 * hold 1 s at a steaming stall for PAY.petty, a dry stall costs 10 s of the
 * service, 6 steaming serves pay PAY.job. At rest only the front and one
 * ring show. Skip all work beyond 300 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = 369, CZ = 267, NEAR = 300;
const STALLS = 6, STEAM_EVERY = 5, SERVICE_TIME = 120, NEED = 6;
const STALL_X = (i: number) => CX - 15 + i * 6;
const STALL_Z = CZ - 3.5; // 263.5, fronts face -z toward the kerb
const PIPE_Z = CZ - 4.2; // 262.8, in front of the stall fronts

const _m = new THREE.Matrix4();

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number,
  x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  if (sx !== 1 || sy !== 1 || sz !== 1) g.scale(sx, sy, sz);
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z); parts.push(tint(flat(g), hex));
}

export class FoodAlley implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  readonly position = new THREE.Vector3(CX, 2, CZ);
  private group = new THREE.Group();
  private ring!: InstHandle;
  private steam!: THREE.InstancedMesh;
  private steamMat!: THREE.MeshStandardMaterial;
  private vendor!: CharacterModel;
  private cars: { destroyed?: boolean }[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private serving = false;
  private serves = 0;
  private timeLeft = 0;

  constructor(private game: Game) {
    (game as any).foodAlley = this;
    this.group.name = 'food-alley';
    game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.buildFront();
    this.buildSteam();
    this.buildVendor();
    this.buildCar();
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    // Sand pad in front of the stalls, stucco back wall, coral trim and turquoise band.
    part(parts, new THREE.BoxGeometry(36, 0.08, 12), 0xe8cfa0, CX, 0.04, CZ - 3);
    part(parts, new THREE.BoxGeometry(34, 3.4, 0.5), 0xf2e2c4, CX, 1.7, CZ - 0.5);
    part(parts, new THREE.BoxGeometry(34.6, 0.35, 0.7), 0xff6a5a, CX, 3.55, CZ - 0.5);
    part(parts, new THREE.BoxGeometry(34.6, 0.22, 0.6), 0x2ec4b6, CX, 2.85, CZ - 0.4);
    // Six coral stall roofs on turquoise posts, one per PropKit stall.
    for (let i = 0; i < STALLS; i++) {
      const x = STALL_X(i);
      part(parts, new THREE.BoxGeometry(4.6, 0.18, 2.8), 0xff6a5a, x, 3.05, STALL_Z, 0.06);
      part(parts, new THREE.BoxGeometry(4.6, 0.12, 2.8), 0xff9a7a, x, 2.92, STALL_Z, 0.06);
      for (const dx of [-2.1, 2.1]) part(parts, new THREE.BoxGeometry(0.14, 3.0, 0.14), 0x2ec4b6, x + dx, 1.5, STALL_Z + 1.15);
      part(parts, new THREE.BoxGeometry(3.6, 0.12, 1.5), 0x1f1f22, x, 1.15, STALL_Z); // grill top
      for (let s = 0; s < 4; s++) part(parts, new THREE.BoxGeometry(0.1, 0.1, 1.4), 0x8a3b1a, x - 1.5 + s * 1, 1.28, STALL_Z);
    }
    // Brass steam pipe along the fronts, risers up to each grill, vent stack at the end.
    part(parts, new THREE.CylinderGeometry(0.11, 0.11, 33, 10), 0xc9973f, CX, 1.5, PIPE_Z, 0, 0, Math.PI / 2);
    for (let i = 0; i < STALLS; i++) {
      part(parts, new THREE.CylinderGeometry(0.06, 0.06, 1.6, 8), 0xd8a94e, STALL_X(i), 2.2, PIPE_Z);
      part(parts, new THREE.SphereGeometry(0.11, 8, 6), 0xe8c46a, STALL_X(i), 3.02, PIPE_Z);
    }
    part(parts, new THREE.CylinderGeometry(0.22, 0.26, 3.4, 10), 0xb8862e, CX + 17.4, 1.7, PIPE_Z);
    part(parts, new THREE.CylinderGeometry(0.3, 0.3, 0.18, 10), 0xd8a94e, CX + 17.4, 3.45, PIPE_Z);
    // Stucco piers between the stall roofs so the front reads as one building.
    for (let i = 0; i <= STALLS; i++) part(parts, new THREE.BoxGeometry(0.5, 3.4, 0.5), 0xe8d3ae, CX - 18 + i * 6, 1.7, CZ - 1.2);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.name = 'foodalley-front'; mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    // PropKit dressing: 6 kinds only - neon, lamp, desk, stall, floodlight, cones.
    props.add(this.group, 'neon', { x: CX, y: 4.5, z: CZ - 0.7, rotY: Math.PI, text: 'FOOD', color: 0xff5a7a });
    props.add(this.group, 'lamp', { x: CX + 19, z: CZ - 3 });
    props.add(this.group, 'desk', { x: CX - 19, z: CZ - 3, rotY: Math.PI, text: 'STEAM MENU', color: 0x2ec4b6 });
    props.add(this.group, 'floodlight', { x: CX - 19, z: CZ - 0.5, rotY: Math.PI });
    props.add(this.group, 'cones', { x: CX - 20, z: CZ - 9, rotY: Math.PI / 2 });
    for (let i = 0; i < STALLS; i++)
      props.add(this.group, 'stall', { x: STALL_X(i), z: STALL_Z, rotY: Math.PI, text: `GRILL ${i + 1}`, color: 0xff6a5a });
    this.ring = inst.add('ring', { x: CX, y: 0.07, z: PIPE_Z, scale: 2.5, color: 0xffd23e, owner: this.group });
  }

  private buildSteam() {
    // One unique emissive material for every puff; only the steaming stall puffs.
    this.steamMat = mats.unique({ color: 0xffffff, emissive: 0xdff6ff, emissiveIntensity: 1.6, transparent: true, opacity: 0.75, depthWrite: false });
    this.steam = new THREE.InstancedMesh(new THREE.SphereGeometry(0.55, 10, 8), this.steamMat, STALLS);
    this.steam.name = 'foodalley-steam'; this.steam.frustumCulled = false;
    this.steam.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < STALLS; i++) _m.makeScale(0.001, 0.001, 0.001), this.steam.setMatrixAt(i, _m);
    this.group.add(this.steam);
  }

  private buildVendor() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.37));
    m.object.position.set(CX - 19, 0, CZ - 4.4); m.object.rotation.y = Math.PI;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.vendor = m;
  }

  private buildCar() {
    const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 14, 0.9, 252.6), Math.PI / 2, 0xff6a5a);
    if (v) { v.input.handbrake = true; this.cars.push(v); }
  }

  private steamingIndex() { return Math.floor(this.game.time / STEAM_EVERY) % STALLS; }

  private startService() {
    if (this.serving || !charge(this.game, PAY.petty, 'food-alley steam service')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.serving = true; this.serves = 0; this.timeLeft = SERVICE_TIME;
    this.game.bus.emit('toast', { big: 'STEAM SERVE', small: `Serve ${NEED} steaming grills - dry ones cost 10 seconds` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1.5, PIPE_Z) });
  }

  private serveStall(i: number) {
    if (!this.serving) return;
    if (i === this.steamingIndex()) {
      this.serves++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'food-alley steam serve' });
      if (this.serves >= NEED) {
        this.serving = false;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'food-alley steam service banked' });
        this.game.hud.toast('SERVICE BANKED!', `+${PAY.job} dollars - ${NEED} steaming grills served`);
      } else this.game.hud.toast(`GRILL ${i + 1} STEAMING`, `+${PAY.petty} dollars - ${this.serves}/${NEED}`);
    } else {
      this.timeLeft -= 10;
      this.game.hud.toast(`GRILL ${i + 1} DRY`, 'No steam, no serve - 10 seconds lost');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.serving; }

  debug() {
    return { active: this.serving, visible: this.group.visible, serves: this.serves,
      steaming: this.steamingIndex() + 1, timeLeft: Math.max(0, Math.round(this.timeLeft)) };
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    // Steam rolls stall to stall, always - it is the menu.
    const active = this.steamingIndex();
    const phase = (this.game.time % STEAM_EVERY) / STEAM_EVERY; // 0..1 through this stall's turn
    const pulse = 0.55 + Math.sin(this.game.time * 3.2) * 0.12;
    for (let i = 0; i < STALLS; i++) {
      if (i === active) {
        const s = (0.35 + phase * 0.85) * pulse;
        _m.makeScale(s, s * (1.3 + phase * 0.5), s);
        _m.setPosition(STALL_X(i), 3.6 + phase * 1.1, STALL_Z);
      } else _m.makeScale(0.001, 0.001, 0.001);
      this.steam.setMatrixAt(i, _m);
    }
    this.steam.instanceMatrix.needsUpdate = true;
    this.steamMat.emissiveIntensity = 1.3 + Math.sin(this.game.time * 2.4) * 0.35;
    if (dx * dx + dz * dz < 14400) { this.vendor.locomote(0); this.vendor.update(dt); }

    if (this.serving) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) {
        this.serving = false;
        this.game.hud.toast('SERVICE OVER', `${this.serves}/${NEED} steaming grills served`);
      }
    }
    const p = this.game.player.position;
    const atPipe = (p.x - CX) ** 2 + (p.z - PIPE_Z) ** 2 < 12.25;
    const interact = (this.game as any).interact;
    if (!this.game.player.vehicle && !this.game.dead) {
      if (!this.serving && atPipe) {
        interact?.offer({ id: 'food-alley-steam-service', x: CX, y: 1, z: PIPE_Z, r: 3.5, priority: 4,
          label: `Start Steam Serve - ${PAY.petty} dollars - ${SERVICE_TIME}s`, act: () => this.startService() });
      } else if (this.serving) {
        for (let i = 0; i < STALLS; i++) {
          if ((p.x - STALL_X(i)) ** 2 + (p.z - STALL_Z) ** 2 < 10.24) {
            const steams = i === this.steamingIndex();
            interact?.offer({ id: `food-alley-serve-${i}`, x: STALL_X(i), y: 1, z: STALL_Z, r: 3.2, priority: 4, hold: 1,
              label: steams ? `Serve Grill ${i + 1} - steaming! Hold to work - +${PAY.petty}` : `Serve Grill ${i + 1} - dry - hold to work - costs 10s`,
              act: () => this.serveStall(i) });
            break;
          }
        }
      }
    }
    this.setHud(this.serving
      ? `STEAM SERVE ${this.serves}/${NEED} - ${Math.max(0, Math.ceil(this.timeLeft))}s - Grill ${active + 1} steaming`
      : '');
  }

  dispose() {
    this.disposed = true; this.serving = false;
    this.game.gfx.scene.remove(this.group);
    try { this.ring.remove(); } catch { /* already gone */ }
    try { this.steam?.geometry.dispose(); this.steamMat?.dispose(); } catch { /* already gone */ }
    for (const c of this.cars) {
      const v = c as any;
      if (v && !v.destroyed && this.game.player.vehicle !== v) this.game.removeVehicle(v);
    }
    this.cars.length = 0;
    this.hud?.remove();
    delete (this.game as any).foodAlley;
  }
}
