import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';
import type { Vehicle } from '../entities/Vehicle';

const CX = 0, CZ = -1400;
const GY = 40.7;
const NEAR = 300;
const RUN_SECS = 240;
const VIEW = 12, HALF = 0.55;
const GATE_X = 0, GATE_Z = -1394.2;
const CAR_X = -16, CAR_Z = -1390;

const _eye = new THREE.Vector3();
const _you = new THREE.Vector3();
const _m = new THREE.Matrix4();

interface Guard { model: CharacterModel; x: number; z: number; yaw: number; wp: number; pause: number; alert: number; seeT: number; sees: boolean; cone: THREE.Mesh; coneMat: THREE.MeshBasicMaterial; }
interface Crate { x: number; z: number; mesh: THREE.Mesh; mat: THREE.MeshStandardMaterial; ring: InstHandle; taken: boolean; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const a = new Float32Array(n.getAttribute('position').count * 3);
  for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}

const GUARD_PATHS: Array<Array<[number, number]>> = [
  [[-11, -1397], [-3, -1397]],
  [[3, -1404], [11, -1404]],
];
const CRATE_DEFS: Array<[number, number]> = [[-2.5, -1402.5], [2.5, -1402.5], [0, -1404.2]];

export class SeedVaultStealth implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private guards: Guard[] = [];
  private crates: Crate[] = [];
  private cols: RAPIER.Collider[] = [];
  private coneGeo = new THREE.CircleGeometry(VIEW, 16, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
  private hutGeo: THREE.BufferGeometry | null = null;
  private gateRing!: InstHandle;
  private carRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#7ddb4a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private runT = 0;
  private grabbed = 0;
  private spots = 0;
  private seen = false;
  private seenFlag = false;
  private unseenT = 0;
  private completions = 0;
  private car: Vehicle | null = null;

  constructor(private game: Game) {
    (game as any).seedVaultStealth = this;
    this.group.name = 'seed-vault-stealth';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.spawnGuards();
    this.gateRing = inst.add('ring', { x: GATE_X, y: GY + 0.06, z: GATE_Z, scale: 3, color: 0x7ddb4a, owner: this.group });
    this.carRing = inst.add('ring', { x: CAR_X, y: GY + 0.06, z: CAR_Z, scale: 4, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'seedvault', name: 'SEED VAULT', glyph: 'S', bg: '#2e5d1e',
        rows: () => [
          { t: 'Seed Vault', s: this.active ? `Stealing seeds - ${this.grabbed}/3, ${Math.ceil(this.runT)}s left` : this.inHours() ? `Open 19:00-02:00 - entry ${PAY.petty} dollars` : 'Opens 19:00', c: '#7ddb4a' },
          { t: this.active ? 'Grab all 3, then reach the car' : 'Slip in at the gate', s: this.active ? 'Stay out of the cones - seen twice ends the run' : `3 crates, 4 minutes, +${PAY.gig} dollars clean`, act: () => { if (!this.active) this.tryStart(); } },
          { t: 'Vault runs', s: `${this.completions} clean escapes`, c: '#ffd98a' },
        ],
      });
    } catch { /* phone optional */ }
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 19 || h < 2; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0, rx = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (ry) g.rotateY(ry); if (rx) g.rotateX(rx);
      g.translate(x, GY + y, z);
      parts.push(tint(g, hex));
    };
    // stone hut: floor, walls (door gap on south side), slanted roof, chimney, trim
    push(9, 0.3, 7, CX, 0.15, CZ - 2, 0x6b6558);
    push(9, 3.2, 0.4, CX, 1.6, CZ - 5.5, 0x8d8578);
    push(9, 3.2, 0.4, CX, 1.6, CZ + 1.5, 0x8d8578); // north wall
    push(0.4, 3.2, 7, CX - 4.3, 1.6, CZ - 2, 0x877f70);
    push(0.4, 3.2, 7, CX + 4.3, 1.6, CZ - 2, 0x877f70);
    push(3.6, 3.2, 0.4, CX - 2.7, 1.6, CZ + 1.5, 0x877f70); // south wall, left of door
    push(3.6, 3.2, 0.4, CX + 2.7, 1.6, CZ + 1.5, 0x877f70); // south wall, right of door
    push(1.8, 1.0, 0.5, CX, 2.7, CZ + 1.5, 0x877f70);        // lintel over door
    push(10.4, 0.25, 4.6, CX - 2.2, 3.85, CZ - 3.1, 0x4a3520, 0, 0.42);
    push(10.4, 0.25, 4.6, CX + 2.2, 3.85, CZ - 3.1, 0x4a3520, 0, -0.42);
    push(0.9, 1.6, 0.9, CX + 3.2, 4.2, CZ - 4.5, 0x7a7264);
    push(9.4, 0.3, 0.3, CX, 3.3, CZ - 5.3, 0x5e564a);
    push(9.4, 0.3, 0.3, CX, 3.3, CZ + 1.3, 0x5e564a);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.hutGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // wall colliders so guard cones are blocked by the hut (real cover, not just looks)
    const wall = (hx: number, hz: number, sx: number, sz: number) => {
      this.cols.push(this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(sx, 1.6, sz).setTranslation(hx, GY + 1.6, hz)));
    };
    wall(CX, CZ - 5.5, 4.5, 0.2); wall(CX, CZ + 1.5, 4.5, 0.2);
    wall(CX - 4.3, CZ - 2, 0.2, 3.5); wall(CX + 4.3, CZ - 2, 0.2, 3.5);
    wall(CX - 2.7, CZ + 1.5, 1.8, 0.2); wall(CX + 2.7, CZ + 1.5, 1.8, 0.2);
    // cover + dressing (props carry the look, solid() gives real LOS cover)
    const cover = (kind: 'crates' | 'barrels', x: number, z: number, ry: number) => {
      const p = props.add(this.group, kind, { x, z, rotY: ry });
      try { this.cols.push(props.solid(this.game, p)); } catch { /* prop without bounds */ }
    };
    cover('crates', -7, -1396.5, 0.3); cover('barrels', 7, -1396.5, -0.25);
    cover('crates', -7, -1404, -0.2); cover('barrels', 7, -1404, 0.35);
    props.add(this.group, 'tent', { x: -13, z: -1407, rotY: 0.4, color: 0x3f7a34 });
    props.add(this.group, 'lamp', { x: -3.5, z: -1392, color: 0xffd23f });
    props.add(this.group, 'lamp', { x: 4, z: -1392.5, color: 0xffd23f });
    props.add(this.group, 'neon', { x: CX, y: GY + 2.2, z: CZ + 1.75, text: 'SEED VAULT', color: 0x7ddb4a });
    // 3 seed crates inside the hut
    for (const [x, z] of CRATE_DEFS) {
      const mat = mats.unique({ color: 0x5d7a2e, roughness: 0.8, emissive: 0x2e8b2e, emissiveIntensity: 0.35 });
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.9, 1.1), mat);
      mesh.position.set(x, GY + 0.45, z); mesh.rotation.y = (x * 0.13) % 0.5;
      mesh.castShadow = false;
      this.group.add(mesh);
      const ring = inst.add('ring', { x, y: GY + 0.06, z, scale: 2, color: 0x7ddb4a, owner: this.group, visible: false });
      this.crates.push({ x, z, mesh, mat, ring, taken: false });
    }
  }

  private spawnGuards() {
    for (let i = 0; i < 2; i++) {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.31 + i * 0.17));
      m.object.position.set(GUARD_PATHS[i][0][0], GY, GUARD_PATHS[i][0][1]);
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      const coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false });
      const cone = new THREE.Mesh(this.coneGeo, coneMat);
      cone.position.set(GUARD_PATHS[i][0][0], GY + 0.08, GUARD_PATHS[i][0][1]);
      cone.castShadow = false; cone.userData.noBatch = true;
      this.group.add(cone);
      this.guards.push({ model: m, x: GUARD_PATHS[i][0][0], z: GUARD_PATHS[i][0][1], yaw: 0, wp: 1, pause: 0, alert: 0, seeT: 0, sees: false, cone, coneMat });
    }
  }

  private tryStart() {
    if (this.active || this.disposed) return;
    if (!this.inHours()) { this.game.hud.toast('SEED VAULT CLOSED', 'Opens 19:00 - 02:00'); return; }
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return;
    if ((p.x - GATE_X) ** 2 + (p.z - GATE_Z) ** 2 > 20.25) { this.game.hud.toast('THE GATE', 'Stand at the hut gate'); return; }
    if (!charge(this.game, PAY.petty, 'seed vault entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.active = true; this.runT = RUN_SECS; this.grabbed = 0; this.spots = 0;
    this.seen = false; this.seenFlag = false; this.unseenT = 0;
    for (const c of this.crates) { c.taken = false; c.mesh.visible = true; c.ring.setVisible(true); }
    this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CAR_X, GY + 0.9, CAR_Z), Math.PI / 2, 0x2e5d1e);
    if (this.car) this.car.input.handbrake = true;
    this.carRing.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'seed-vault-stealth', text: 'Grab 3 seed crates, reach the car' });
    this.game.hud.toast('SEED VAULT OPEN', 'Grab 3 crates - stay out of the cones');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', GATE_X, GATE_Z);
  }

  private grab(i: number) {
    const c = this.crates[i];
    if (!this.active || c.taken || this.seen) return;
    c.taken = true; c.mesh.visible = false; c.ring.setVisible(false);
    this.grabbed++;
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', c.x, c.z);
    this.game.hud.toast(`SEED CRATE ${this.grabbed}/3`, this.grabbed === 3 ? 'All crates - reach the car' : 'Unseen. Keep moving');
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.carRing.setVisible(false);
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    for (const c of this.crates) c.ring.setVisible(false);
    this.setHud('');
    if (ok && this.grabbed >= 3) {
      this.completions++;
      this.game.bus.emit('mission', { kind: 'pass', id: 'seed-vault-stealth' });
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'seed vault heist' });
      this.game.hud.toast('CLEAN VAULT RUN', `+${PAY.gig} dollars - nobody saw you`);
    } else if (ok && this.grabbed === 2) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'seed-vault-stealth' });
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'seed vault partial' });
      this.game.wanted.addHeat(100);
      this.game.hud.toast('ONE CRATE LEFT', `+${PAY.job} dollars - but a star for the missing crate`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'seed-vault-stealth' });
      this.game.hud.toast('VAULT RUN FAILED', this.spots >= 2 ? 'Seen twice - guards called it in' : 'Out of time');
    }
  }

  private stop(ok: boolean) { this.finish(ok); }

  private sound(path: string, x: number, z: number) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: _eye.set(x, GY + 1, z) }); } catch { /* audio optional */ }
  }

  private stepGuard(g: Guard, d: number) {
    const path = GUARD_PATHS[this.guards.indexOf(g)] ?? GUARD_PATHS[0];
    if (!path || path.length < 2) return;
    g.wp = ((g.wp % path.length) + path.length) % path.length;
    let moving = false;
    if (g.pause > 0) { g.pause -= d; }
    else {
      const t = path[g.wp]; if (!t) return;
      const dx = t[0] - g.x, dz = t[1] - g.z, dist = Math.hypot(dx, dz);
      if (dist > 1.2) {
        const step = Math.min(dist, 1.7 * d);
        g.x += (dx / dist) * step; g.z += (dz / dist) * step;
        moving = true;
      } else { g.wp = g.wp === 0 ? 1 : 0; g.pause = 1.4; }
    }
    // 8 s sweep: swing the cone either side of the walk direction / pause facing
    const tgt = path[g.wp] ?? path[0];
    const base = moving && tgt ? Math.atan2(tgt[0] - g.x, tgt[1] - g.z) : g.yaw;
    g.yaw = base + Math.sin(this.game.time * (Math.PI * 2 / 8) + (g === this.guards[0] ? 0 : Math.PI)) * 0.85;
    g.model.object.position.set(g.x, GY, g.z);
    g.model.object.rotation.y = g.yaw;
    g.model.locomote(moving ? 1.7 : 0);
    g.model.update(d);
    g.cone.position.set(g.x, GY + 0.08, g.z);
    g.cone.rotation.y = g.yaw;
    g.seeT -= d;
    const p = this.game.player.position;
    const dx = p.x - g.x, dz = p.z - g.z, dist = Math.hypot(dx, dz);
    if (!this.game.player.vehicle && dist < VIEW && dist > 0.5 && g.seeT <= 0) {
      g.seeT = 0.2;
      const off = Math.atan2(dx, dz) - g.yaw;
      g.sees = Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF && los(this.game, _eye.set(g.x, GY + 1.6, g.z), _you.set(p.x, GY + 0.6, p.z));
    } else if (g.seeT <= 0 && (dist >= VIEW || this.game.player.vehicle)) g.sees = false;
    if (g.sees && this.active) g.alert = Math.min(1, g.alert + 0.35);
    else g.alert = Math.max(0, g.alert - d * 0.5);
    g.coneMat.color.setHex(g.alert > 0.6 ? 0xff4433 : g.alert > 0.05 ? 0xffc833 : 0x66ff99);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    for (const g of this.guards) this.stepGuard(g, d);
    this.seen = this.active && this.guards.some((g) => g.sees);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    if (this.active) {
      this.runT -= d;
      if (this.runT <= 0) { this.finish(false); return; }
      // seen twice ends the run; a fresh spot needs 1.5 s unseen first
      if (this.seen && !this.seenFlag) {
        this.seenFlag = true; this.spots++;
        this.game.wanted.addHeat(25);
        this.sound('/assets/audio/kenney-impact-sounds/thud_002.ogg', p.x, p.z);
        this.game.hud.toast(`SPOTTED ${this.spots}/2`, '+25 heat - break the cone');
        if (this.spots >= 2) { this.finish(false); return; }
      }
      if (!this.seen) { this.unseenT += d; if (this.unseenT > 1.5) this.seenFlag = false; } else this.unseenT = 0;
      const mm = Math.floor(Math.max(0, this.runT) / 60), ss = Math.floor(Math.max(0, this.runT) % 60);
      this.setHud(`SEEDS ${this.grabbed}/3 - ${mm}:${String(ss).padStart(2, '0')} left${this.seen ? ' - SEEN!' : ''}`);
      // grab offers: hold only while unseen (inside a cone the offer vanishes, so the hold freezes)
      if (onFoot && !this.seen) {
        for (let i = 0; i < this.crates.length; i++) {
          const c = this.crates[i];
          if (c.taken) continue;
          if ((p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 16) {
            interact?.offer({ id: `seed-vault-crate-${i}`, x: c.x, y: GY + 1, z: c.z, r: 4, priority: 7, hold: 1.5, label: `Grab seed crate ${this.grabbed + 1}/3 - hold`, act: () => this.grab(i) });
          }
        }
      }
      // next target blip
      const next = this.crates.find((c) => !c.taken);
      if (next) { this.blip.x = next.x; this.blip.z = next.z; }
      else if (this.car && !this.car.destroyed) { this.blip.x = this.car.position.x; this.blip.z = this.car.position.z; }
      this.game.frameBlips.push(this.blip);
      // reach the getaway car
      if (this.car && !this.car.destroyed && (p.x - this.car.position.x) ** 2 + (p.z - this.car.position.z) ** 2 < 25) {
        if (this.grabbed >= 2) this.finish(true);
        else if (!this.seen) this.game.hud.toast('NEED MORE SEEDS', `${this.grabbed}/3 crates - grab at least 2`);
      }
    } else {
      this.seen = false; this.seenFlag = false;
      this.carRing.setVisible(false);
      if (onFoot && this.inHours() && (p.x - GATE_X) ** 2 + (p.z - GATE_Z) ** 2 < 20.25) {
        this.setHud(`Seed Vault - entry ${PAY.petty} dollars, 19:00-02:00`);
        interact?.offer({ id: 'seed-vault-gate', x: GATE_X, y: GY + 1, z: GATE_Z, r: 4.5, priority: 4, label: `Enter the Seed Vault - ${PAY.petty} dollars`, act: () => this.tryStart() });
      } else this.setHud('');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, grabbed: this.grabbed, spots: this.spots, seen: this.seen, guards: this.guards.length, open: this.inHours(), timeLeft: this.active ? Math.max(0, Math.round(this.runT)) : 0, completions: this.completions };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    for (const g of this.guards) { this.group.remove(g.model.object); this.group.remove(g.cone); g.coneMat.dispose(); }
    this.guards.length = 0;
    for (const c of this.crates) { c.ring.remove(); c.mesh.geometry.dispose(); c.mat.dispose(); }
    this.crates.length = 0;
    this.gateRing.remove(); this.carRing.remove();
    for (const c of this.cols) this.game.world.removeCollider(c, false);
    this.cols.length = 0;
    this.coneGeo.dispose();
    this.hutGeo?.dispose();
    this.hutGeo = null;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).seedVaultStealth;
  }
}
