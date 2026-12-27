/**
 * S1273 - Dino Fossil Heist. At the fossil pit (-288, -600, 08:00-18:00, on
 * foot) an interact.offer starts a 4-minute heist: crack 4 blipped fossil
 * beds in order with a 2 s hold each (PAY.petty each, +25% while wanted).
 * A dig alarm every 25 s re-seals a cracked bed and a crack mid-alarm costs
 * 10 s and +50 heat; an excavator ped patrols the pit and catching the
 * player within 3 m costs 10 s. Crack all 4, then carry the bones out at
 * the south gate (-288, -559) for PAY.heist.
 * DigSite (1300, -380) exposes no bed/brush API, so this builds its own
 * merged fossil kit at the fallback pit. One static kit mesh, 4 bed
 * meshes, one ped, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { BeltGround } from '../world/BeltGround';

const CX = -288, CZ = -600;
const EXIT = { x: -288, z: -559 };
const NEAR = 260;
const RUN_S = 240, HOLD_S = 2, EXIT_HOLD = 1.5, ALARM_S = 25, ALARM_WINDOW = 8;
const BEDS: { x: number; z: number; name: string }[] = [
  { x: CX - 16, z: CZ - 11, name: 'ribcage bed' },
  { x: CX + 15, z: CZ - 12, name: 'skull bed' },
  { x: CX - 14, z: CZ + 12, name: 'spine bed' },
  { x: CX + 16, z: CZ + 11, name: 'claw bed' },
];
const PATROL: { x: number; z: number }[] = [
  { x: CX - 22, z: CZ - 18 }, { x: CX + 22, z: CZ - 18 },
  { x: CX + 22, z: CZ + 18 }, { x: CX - 22, z: CZ + 18 },
];
const NAMES = ['ribcage', 'skull', 'spine', 'claw'];
const SAND = 0xc2a878, DIRT = 0x8a6d4a, DARK = 0x6b5236, BONE = 0xe8ddc0,
  WOOD = 0xa07a48, STEEL = 0x7a828c, YELLOW = 0xf2b705, ORANGE = 0xff7a1a, RED = 0xc0392b;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  return part(new THREE.BoxGeometry(w, h, d), x, y, z, 0, ry, 0, hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 8, rz = 0) {
  return part(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, 0, 0, rz, hex);
}

export class DinoFossilHeist implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  static spot = [-247, 2, -590, -287, 2, -593];
  private group = new THREE.Group();
  private ring: InstHandle;
  private covers: InstHandle[] = [];
  private bedMeshes: THREE.Mesh[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private ped: CharacterModel | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffcf3f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private order: number[] = [];
  private idx = 0;
  private timeLeft = 0;
  private alarmCd = ALARM_S;
  private alarmLeft = 0;
  private catchCd = 0;
  private wp = 0;
  private pedX = PATROL[0].x;
  private pedZ = PATROL[0].z;
  private hz = 1;
  private visible = false;
  private belt: BeltGround | null = null;

  constructor(private game: Game) {
    (game as any).dinoFossilHeist = this;
    this.group.name = 'dino-fossil-heist';
    game.gfx.scene.add(this.group);
    this.buildKit();
    this.buildBeds();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'Caught - the heist is over'); });
    this.belt = new BeltGround(game.gfx.scene, { name: 'DINO DIG', x0: -317, x1: -258, z0: -630, z1: -556, hole: [-312.5, -263.5, -624.5, -575.5], gate: ['e', -593], path: [[-248, -593], [-248, -505.6]], floor: 'gravel', edge: 'fence', trees: [[-254, -628], [-254, -558], [-296, -634], [-278, -634]], tree: 'pine', people: [[-260, -594, -1.5], [-260, -592, 3.1], [-259, -600, -1.3], [-259, -586, 3.1]] });
    this.buildEgg();
  }

  private buildEgg() {
    const x = -261, z = -570;
    let gy = 0;
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) gy = y; } catch { /* flat */ }
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, px: number, py: number, pz: number, hex: number) => {
      const n = g.toNonIndexed(); n.deleteAttribute('uv');
      const c = new THREE.Color(hex); const a = new Float32Array(n.getAttribute('position').count * 3);
      for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
      n.setAttribute('color', new THREE.BufferAttribute(a, 3));
      n.translate(px, py, pz); parts.push(n);
    };
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2;
      const ring = new THREE.TorusGeometry(0.62, 0.035, 6, 16); ring.rotateX(Math.PI / 2);
      add(ring, x + Math.cos(a) * 0.18, gy + 0.14 + (i % 2) * 0.05, z + Math.sin(a) * 0.18, i % 2 ? 0x8a6d4a : 0x6b5236);
    }
    const egg = new THREE.SphereGeometry(0.55, 16, 12); egg.scale(1, 1.2, 1);
    add(egg, x, gy + 0.72, z, 0xe8ddc0);
    const crack = new THREE.BoxGeometry(0.06, 0.5, 0.08); crack.rotateZ(0.4);
    add(crack, x + 0.38, gy + 0.85, z + 0.42, 0x8a7a5a);
    add(new THREE.SphereGeometry(0.07, 8, 6), x + 0.4, gy + 0.98, z + 0.46, 0x1c1f24);
    add(new THREE.SphereGeometry(0.025, 6, 5), x + 0.42, gy + 1.0, z + 0.52, 0xf4f8fb);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
      m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      m.name = 'dino-egg'; m.userData.noBatch = true;
      this.group.add(m);
    }
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }
  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 18; }
  private wanted(): number { try { return this.game.wanted?.level ?? 0; } catch { return 0; } }
  private addHeat(n: number) { try { this.game.wanted?.addHeat(n); } catch { /* wanted optional */ } }
  private sound(path: string, x: number, z: number) {
    try { (this.game as any).audio?.play?.(path, { volume: 0.5, position: new THREE.Vector3(x, 1, z) }); } catch { /* no audio */ }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    for (let ix = -1; ix <= 1; ix++) for (let iz = -1; iz <= 1; iz++) {
      const x = CX + ix * 16, z = CZ + iz * 16;
      parts.push(box(17, 0.3, 17, x, this.ground(x, z) + 0.12, z, SAND));
    }
    // fence ring with a south gate gap at the exit
    for (let s = -24; s <= 24; s += 4) {
      parts.push(box(0.22, 1.7, 0.22, CX + s, this.ground(CX + s, CZ - 22) + 0.85, CZ - 22, WOOD));
      parts.push(box(0.22, 1.7, 0.22, CX - 24, this.ground(CX - 24, CZ + s) + 0.85, CZ + s, WOOD));
      parts.push(box(0.22, 1.7, 0.22, CX + 24, this.ground(CX + 24, CZ + s) + 0.85, CZ + s, WOOD));
      if (Math.abs(s) > 4) parts.push(box(0.22, 1.7, 0.22, CX + s, this.ground(CX + s, CZ + 22) + 0.85, CZ + 22, WOOD));
    }
    for (let s = -22; s < 24; s += 4) {
      parts.push(box(4, 0.12, 0.12, CX + s + 2, this.ground(CX + s + 2, CZ - 22) + 1.35, CZ - 22, WOOD));
      parts.push(box(0.12, 0.12, 4, CX - 24, this.ground(CX - 24, CZ + s + 2) + 1.35, CZ + s + 2, WOOD));
      parts.push(box(0.12, 0.12, 4, CX + 24, this.ground(CX + 24, CZ + s + 2) + 1.35, CZ + s + 2, WOOD));
    }
    // spoil heaps, crates and a brush table by the hub
    for (let i = 0; i < 4; i++) {
      const x = CX - 20 + i * 13, z = CZ - 20, gy = this.ground(x, z);
      parts.push(cyl(0.4, 1.8, 1.4, x, gy + 0.7, z, DIRT, 10));
      parts.push(cyl(0.2, 1.0, 0.9, x + 0.6, gy + 0.45, z - 0.5, DARK, 9));
    }
    parts.push(box(2.4, 1.0, 1.4, CX - 3, this.ground(CX - 3, CZ) + 0.5, CZ + 3, WOOD));
    parts.push(box(1.8, 0.8, 1.2, CX + 2, this.ground(CX + 2, CZ) + 0.4, CZ - 4, STEEL));
    parts.push(box(3.2, 0.12, 1.2, CX, this.ground(CX, CZ) + 0.9, CZ - 2, WOOD));
    // static excavator silhouette in the north-east corner
    const ex = CX + 19, ez = CZ - 19, gy = this.ground(ex, ez);
    parts.push(box(2.2, 1.0, 4.2, ex, gy + 0.5, ez, YELLOW));
    parts.push(box(2.0, 1.4, 2.2, ex, gy + 1.7, ez - 0.6, ORANGE));
    parts.push(box(1.2, 1.0, 1.0, ex + 0.3, gy + 1.8, ez - 0.7, 0x2a343c));
    parts.push(box(0.35, 3.4, 0.35, ex - 1.2, gy + 2.4, ez + 0.9, YELLOW, 0.5));
    parts.push(box(0.35, 2.4, 0.35, ex - 2.4, gy + 1.6, ez + 1.9, YELLOW, 0.6));
    parts.push(box(1.4, 0.5, 1.6, ex - 3.2, gy + 0.35, ez + 2.6, STEEL));
    // exit banner poles at the south gate
    parts.push(cyl(0.1, 0.1, 3.4, EXIT.x - 3, this.ground(EXIT.x - 3, EXIT.z) + 1.7, EXIT.z, STEEL, 6));
    parts.push(cyl(0.1, 0.1, 3.4, EXIT.x + 3, this.ground(EXIT.x + 3, EXIT.z) + 1.7, EXIT.z, STEEL, 6));
    parts.push(box(6.4, 0.8, 0.1, EXIT.x, this.ground(EXIT.x, EXIT.z) + 3.2, EXIT.z, RED));
    const geo = mergeGeometries(parts.map((p) => { const g = p; return g; }), false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.15 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.name = 'fossil-kit';
      this.group.add(mesh);
    }
  }

  private buildBeds() {
    BEDS.forEach((b, i) => {
      const gy = this.ground(b.x, b.z);
      const parts: THREE.BufferGeometry[] = [
        box(5.4, 0.35, 4.2, b.x, gy + 0.18, b.z, DIRT),
        box(5.8, 0.16, 0.4, b.x, gy + 0.28, b.z - 2.2, DARK),
        box(5.8, 0.16, 0.4, b.x, gy + 0.28, b.z + 2.2, DARK),
        box(0.4, 0.16, 4.4, b.x - 2.8, gy + 0.28, b.z, DARK),
        box(0.4, 0.16, 4.4, b.x + 2.8, gy + 0.28, b.z, DARK),
      ];
      // bone: spine + ribs + skull lump, visible once the bed is cracked
      for (let k = 0; k < 4; k++) parts.push(cyl(0.16, 0.16, 1.6, b.x - 1.5 + k * 1.0, gy + 0.5, b.z, BONE, 7, Math.PI / 2));
      for (let k = 0; k < 3; k++) parts.push(box(0.22, 1.0, 0.22, b.x - 1.2 + k * 1.2, gy + 0.9, b.z + (k % 2 ? 0.7 : -0.7), BONE, 0.4));
      parts.push(cyl(0.42, 0.42, 1.0, b.x + 1.8, gy + 0.55, b.z, BONE, 9, Math.PI / 2));
      parts.push(cyl(0.12, 0.12, 1.4, b.x - 2.1, gy + 0.45, b.z, BONE, 6, Math.PI / 2));
      const geo = mergeGeometries(parts, false);
      parts.forEach((p) => p.dispose());
      if (geo) {
        this.myGeos.push(geo);
        const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
        m.castShadow = false; m.receiveShadow = true; m.name = `fossil-bed-${i}`;
        this.group.add(m); this.bedMeshes.push(m);
      }
      this.covers.push(inst.add('box', {
        x: b.x, y: gy + 0.65, z: b.z, sx: 2.6, sy: 0.5, sz: 1.8, color: 0x8a7a5a, owner: this.group,
      }));
    });
  }

  private spawnPed() {
    if (this.ped || this.disposed) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.37));
      m.object.position.set(this.pedX, this.ground(this.pedX, this.pedZ), this.pedZ);
      m.whenReady.then(() => { if (!this.disposed && this.active) m.play('walk', 0); }).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { this.ped = null; }
  }
  private dropPed() {
    if (!this.ped) return;
    this.group.remove(this.ped.object);
    this.ped = null;
  }

  private startHeist() {
    if (this.active || this.disposed) return;
    if (!this.inHours()) { this.game.hud.toast('FOSSIL PIT LOCKED', 'Heists run 08:00-18:00'); return; }
    if (this.game.player.vehicle || this.game.dead) return;
    this.order = [0, 1, 2, 3];
    for (let i = this.order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = this.order[i]; this.order[i] = this.order[j]; this.order[j] = t;
    }
    this.idx = 0; this.timeLeft = RUN_S; this.alarmCd = ALARM_S; this.alarmLeft = 0; this.catchCd = 0;
    this.wp = 1; this.pedX = PATROL[0].x; this.pedZ = PATROL[0].z;
    for (const c of this.covers) c.setVisible(true);
    this.active = true;
    this.spawnPed();
    this.game.bus.emit('mission', { kind: 'start', id: 'dino-fossil-heist', text: 'Crack 4 fossil beds, then carry the bones out' });
    this.game.hud.toast('FOSSIL HEIST', `4 beds, 4 minutes - hold to chip each bone free`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', CX, CZ);
  }

  private crack() {
    if (!this.active || this.disposed || this.idx >= this.order.length) return;
    const bedIdx = this.order[this.idx];
    const bed = BEDS[bedIdx];
    if (!bed) return;
    const p = this.game.player.position;
    if (this.game.player.vehicle || (p.x - bed.x) ** 2 + (p.z - bed.z) ** 2 > 16) return;
    if (this.alarmLeft > 0) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.addHeat(50);
      this.game.hud.toast('CRACKED MID-ALARM', '-10 seconds and +0.5 star heat');
    }
    const w = this.wanted() > 0;
    const pay = w ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'fossil bed cracked' });
    this.covers[bedIdx]?.setVisible(false);
    this.game.shake = Math.max(this.game.shake, 0.012);
    this.sound('/assets/audio/kenney-interface-sounds/click_002.ogg', bed.x, bed.z);
    this.game.hud.toast(`${bed.name.toUpperCase()} ${this.idx + 1}/4`, `+${pay} dollars${w ? ' (wanted bonus)' : ''} - bone free`);
    this.idx++;
    if (this.idx >= this.order.length) {
      this.game.hud.toast('ALL 4 CRACKED', 'Carry the bones out at the south gate');
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', bed.x, bed.z);
    }
    if (this.timeLeft <= 0) this.end(false, 'Time up mid-crack');
  }

  private carryOut() {
    if (!this.active || this.idx < this.order.length) return;
    const p = this.game.player.position;
    if (this.game.player.vehicle || (p.x - EXIT.x) ** 2 + (p.z - EXIT.z) ** 2 > 16) return;
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'dino fossil heist' });
    this.end(true, '');
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.dropPed();
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'dino-fossil-heist' });
    if (ok) this.game.hud.toast('BONES CARRIED OUT', `Heist complete - +${PAY.heist} dollars`);
    else this.game.hud.toast('FOSSIL HEIST FAILED', why || 'Run over');
  }

  private alarmTick() {
    this.alarmCd -= 1;
    if (this.alarmCd > 0) return;
    this.alarmCd = ALARM_S;
    this.alarmLeft = ALARM_WINDOW;
    // re-seal the most recently cracked bed: it must be cracked again
    if (this.idx > 0) {
      const resealed = this.order[this.idx - 1];
      this.covers[resealed]?.setVisible(true);
      this.idx--;
      this.game.hud.toast('DIG ALARM', `${NAMES[resealed] ?? 'A bed'} re-sealed - crack it again`);
    } else {
      this.game.hud.toast('DIG ALARM', 'Alarm ringing - cracking now costs 10 seconds and heat');
    }
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', CX, CZ);
  }

  private updatePed(dt: number) {
    if (!this.ped || this.disposed) return;
    const target = PATROL[this.wp % PATROL.length];
    const dx = target.x - this.pedX, dz = target.z - this.pedZ;
    const d = Math.hypot(dx, dz);
    if (d > 0.5) {
      const step = Math.min(d, 2.3 * dt);
      this.pedX += dx / d * step; this.pedZ += dz / d * step;
      this.ped.object.position.set(this.pedX, this.ground(this.pedX, this.pedZ), this.pedZ);
      this.ped.object.rotation.y = Math.atan2(dx, dz);
    } else this.wp++;
    const p = this.game.player.position;
    if (this.catchCd > 0) { this.catchCd -= dt; return; }
    if ((p.x - this.pedX) ** 2 + (p.z - this.pedZ) ** 2 < 9) {
      this.catchCd = 5;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('EXCAVATOR CAUGHT YOU', '-10 seconds - keep away from the operator');
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', this.pedX, this.pedZ);
      if (this.timeLeft <= 0) this.end(false, 'Caught by the excavator - time up');
    }
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    this.belt?.tick(this.game);
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    const p = this.game.player.position;
    this.visible = camD2 < NEAR * NEAR || (this.active && ((p.x - CX) ** 2 + (p.z - CZ) ** 2) < NEAR * NEAR);
    this.group.visible = this.visible;
    if (!this.visible) { this.setHud(''); return; }

    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const open = this.inHours();

    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.end(false, 'Time up - 4 beds in 4 minutes'); return; }
      if (this.alarmLeft > 0) this.alarmLeft -= dt;
      this.hz += dt;
      if (this.hz >= 1) { this.hz -= 1; this.alarmTick(); }
      if (camD2 < 180 * 180 || (p.x - this.pedX) ** 2 + (p.z - this.pedZ) ** 2 < 36) this.updatePed(dt);
      if (this.idx < this.order.length) {
        const bed = BEDS[this.order[this.idx]];
        if (bed) {
          this.blip.x = bed.x; this.blip.z = bed.z; this.blip.color = this.alarmLeft > 0 ? '#ff4444' : '#ffcf3f';
          this.game.frameBlips.push(this.blip);
          this.ring.set(bed.x, this.ground(bed.x, bed.z) + 0.06, bed.z, 2.6);
          this.ring.setColor(this.alarmLeft > 0 ? 0xff4444 : 0xffd23f);
          this.ring.setVisible(true);
          const left = Math.max(0, Math.ceil(this.timeLeft));
          this.setHud(`FOSSIL HEIST ${this.idx + 1}/4 - ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left${this.alarmLeft > 0 ? ' - ALARM!' : ''}`);
          if (onFoot) {
            (this.game as any).interact?.offer({
              id: 'dino-fossil-crack', x: bed.x, y: 1, z: bed.z, r: 4, priority: 9, hold: HOLD_S,
              label: `Chip the ${bed.name} - hold, +${this.wanted() > 0 ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`,
              act: () => this.crack(),
            });
          }
        }
      } else {
        this.blip.x = EXIT.x; this.blip.z = EXIT.z; this.blip.color = '#3cdc5a';
        this.game.frameBlips.push(this.blip);
        this.ring.set(EXIT.x, this.ground(EXIT.x, EXIT.z) + 0.06, EXIT.z, 3);
        this.ring.setColor(0x3cdc5a); this.ring.setVisible(true);
        const left = Math.max(0, Math.ceil(this.timeLeft));
        this.setHud(`CARRY THE BONES OUT - ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left`);
        if (onFoot) {
          (this.game as any).interact?.offer({
            id: 'dino-fossil-carry', x: EXIT.x, y: 1, z: EXIT.z, r: 4, priority: 9, hold: EXIT_HOLD,
            label: `Carry the bones out - +${PAY.heist} dollars`,
            act: () => this.carryOut(),
          });
        }
      }
      return;
    }

    // idle
    this.ring.set(CX, this.ground(CX, CZ) + 0.06, CZ, 2.4 + Math.sin(this.game.time * 2) * 0.2);
    this.ring.setColor(open ? 0xffd23f : 0x888888);
    this.ring.setVisible(true);
    if (onFoot && open && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 21) {
      (this.game as any).interact?.offer({
        id: 'dino-fossil-start', x: CX, y: 1, z: CZ, r: 4.5, priority: 8,
        label: `Start fossil heist - 4 beds, bank ${PAY.heist} dollars`,
        act: () => this.startHeist(),
      });
      this.setHud('DINO FOSSIL HEIST - 08:00-18:00 - 4 beds, finish ' + PAY.heist + ' dollars');
    } else {
      this.setHud(open ? '' : 'DINO FOSSIL HEIST - 08:00-18:00 only');
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, cracked: this.idx, beds: BEDS.length,
      timeLeft: Math.round(this.timeLeft), inHours: this.inHours(), alarm: this.alarmLeft > 0,
      ped: !!this.ped, order: this.order.slice(),
    };
  }

  dispose() {
    this.belt?.dispose(); this.belt = null;
    this.disposed = true;
    this.active = false;
    this.dropPed();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    for (const c of this.covers) c.remove();
    this.covers.length = 0;
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).dinoFossilHeist;
  }
}
