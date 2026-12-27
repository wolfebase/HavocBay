/**
 * S1228 - Chandlery Rigging Heist: steal the fleet's sails before dawn.
 * 22:00-04:00 at the open-air chandlery stall on the pavement of street
 * x = 328 (316, 352). A hold-free offer at the parts counter (316, 352)
 * starts a 4-minute heist: strip 4 rigging kits in order along the street,
 * holding 1.5 s at each for PAY.petty (x1.25 while wanted). The tide bell
 * rings every 25 s - a strip mid-bell costs 10 s. A chandler ped patrols
 * the pavement; caught within 3 m costs 10 s and +50 heat. Finishing pays
 * PAY.heist. One merged chandlery kit, at most 4 kit meshes, one ped, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 316, CZ = 352;   // pavement of street x = 328 (4.5 m wide, 313.5-319)
const NEAR = 300;
const TIME_LIMIT = 240, HOLD_S = 1.5, CATCH_R = 3, CATCH_COST = 10, BELL_EVERY = 25, BELL_WINDOW = 4;
// Layout runs ALONG the street: every prop at x = CX (west edge of the
// pavement), spaced >= 8 m in z, leaving the east strip (x >= 317.5) free to walk.
const START = { x: CX, z: CZ }; // parts counter
const BELL_POS = { x: CX, z: CZ + 20 }; // tide bell at the north end
const KITS = [
  { x: CX, z: CZ - 12, name: 'south slipway boat' },
  { x: CX, z: CZ - 4, name: 'south rack boat' },
  { x: CX, z: CZ + 4, name: 'north rack boat' },
  { x: CX, z: CZ + 12, name: 'north slipway boat' },
];
// All z >= CZ - 12 (= 340): the z = 328 cross-street keeps its 9 m lanes clear.
const PATROL = [
  { x: CX, z: CZ - 12 }, { x: CX, z: CZ - 4 },
  { x: CX, z: CZ + 12 }, { x: CX, z: CZ + 20 },
];

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(parts: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}
function cyl(parts: THREE.BufferGeometry[], x: number, y: number, z: number, r: number, h: number, hex: number, ry = 0) {
  const g = new THREE.CylinderGeometry(r, r, h, 10);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}

export class ChandleryRiggingHeist implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private group = new THREE.Group();
  private homeRing: InstHandle;
  private kitRing: InstHandle;
  private bellRing: InstHandle;
  private blip: Blip = { x: START.x, z: START.z, color: '#ffd23f', size: 10 };
  private kitMeshes: THREE.Mesh[] = [];
  private kitCrates: InstHandle[] = [];
  private ped: CharacterModel | null = null;
  private pedX = CX; private pedZ = CZ - 12; private pedWp = 1; private pedYaw = 0;
  private active = false;
  private idx = 0;
  private left = 0;
  private bellT = BELL_EVERY;
  private bellActive = 0;
  private catchCd = 0;
  private cooldown = 0;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).chandleryRiggingHeist = this;
    this.group.name = 'chandlery-rigging-heist';
    this.game.gfx.scene.add(this.group);
    this.buildKit();
    this.buildKits();
    this.homeRing = inst.add('ring', { x: START.x, y: 0.06, z: START.z, scale: 3, color: 0xffd23f, owner: this.group });
    this.kitRing = inst.add('ring', { x: KITS[0].x, y: 0.06, z: KITS[0].z, scale: 2.4, color: 0xff3b30, owner: this.group });
    this.kitRing.setVisible(false);
    this.bellRing = inst.add('ring', { x: BELL_POS.x, y: 0.06, z: BELL_POS.z, scale: 5, color: 0xffd23f, owner: this.group });
    this.bellRing.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.finish(false); });
  }

  private hoursOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 22 || h < 4; }

  /** One merged static dressing kit along the pavement: small pads, a slim
   *  bell tower at the north end, two rope coils, lantern posts at the
   *  counter and the end kits. Everything at x = CX, >= 4 m apart in z, so
   *  the east strip of the 4.5 m pavement stays free to walk. */
  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    for (const k of KITS) box(parts, k.x, 0.04, k.z, 2.6, 0.08, 2.6, 0x2a4a5a); // target pads
    // slim bell tower at the north end (2.4 m footprint)
    for (const dx of [-1, 1]) for (const dz of [-1, 1]) box(parts, BELL_POS.x + dx, 2.4, BELL_POS.z + dz, 0.28, 4.8, 0.28, 0x5e4426);
    box(parts, BELL_POS.x, 4.9, BELL_POS.z, 2.6, 0.25, 2.6, 0x8a6238);
    box(parts, BELL_POS.x, 5.6, BELL_POS.z, 0.9, 1.1, 0.9, 0xd8a83a); // bell
    box(parts, BELL_POS.x, 5.4, BELL_POS.z - 1.3, 2.6, 0.5, 0.25, 0x5e4426);
    box(parts, BELL_POS.x, 5.4, BELL_POS.z + 1.3, 2.6, 0.5, 0.25, 0x5e4426);
    // rope coils midway between the counter and the end kits
    cyl(parts, CX, 0.15, CZ - 8, 0.5, 0.3, 0xc8a86a);
    cyl(parts, CX, 0.15, CZ + 8, 0.5, 0.3, 0xc8a86a);
    // lantern posts at the parts counter and the two end kits
    for (const pz of [START.z, CZ - 12, CZ + 12]) {
      box(parts, CX, 1.4, pz + 1.8, 0.14, 2.8, 0.14, 0x2c333a);
      box(parts, CX, 2.95, pz + 1.8, 0.4, 0.35, 0.4, 0xffd76a);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.userData.noBatch = true;
    this.group.add(mesh);
  }

  /** Four strippable rigging kits sharing one geometry: rolled sail + mast + rope coil. */
  private buildKits() {
    const parts: THREE.BufferGeometry[] = [];
    box(parts, 0, 0.35, 0, 0.55, 0.55, 2.2, 0xf2e8d0); // rolled sail
    box(parts, 0, 1.15, 0, 0.12, 2.3, 0.12, 0x5e4426); // mast
    cyl(parts, 0.55, 0.15, 0.6, 0.32, 0.3, 0xc8a86a); // rope coil
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    for (const k of KITS) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.position.set(k.x, 0.1, k.z);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
      this.kitMeshes.push(mesh);
      // shackle crate: real prop('crate'), foot at the kit's ground (mesh y 0.1), local (-0.55, -0.5)
      this.kitCrates.push(inst.add(prop('crate'), { x: k.x - 0.55, y: 0.1, z: k.z - 0.5, sx: 0.5, sy: 0.6, sz: 0.5, owner: this.group }));
    }
  }

  private spawnPed() {
    this.clearPed();
    const m = new CharacterModel(MODELS.man ?? MODELS[Object.keys(MODELS)[0]]);
    m.applyLook(randomLook('worker', false, () => 0.35));
    m.whenReady.then(() => { if (!this.disposed && this.ped === m) m.play('walk', 0); }).catch(() => {});
    this.pedX = PATROL[0].x; this.pedZ = PATROL[0].z; this.pedWp = 1;
    m.object.position.set(this.pedX, 0, this.pedZ);
    this.group.add(m.object);
    this.ped = m;
  }

  private clearPed() {
    if (this.ped) { this.group.remove(this.ped.object); this.ped = null; }
  }

  private start() {
    if (this.active || !this.hoursOpen() || this.game.player.vehicle || this.game.dead) return;
    this.active = true; this.idx = 0; this.left = TIME_LIMIT;
    this.bellT = BELL_EVERY; this.bellActive = 0; this.catchCd = 0;
    for (const m of this.kitMeshes) m.visible = true;
    for (const c of this.kitCrates) c.setVisible(true);
    this.spawnPed();
    this.game.bus.emit('mission', { kind: 'start', id: 'chandlery-rigging-heist', text: 'Strip 4 rigging kits in 4 minutes - mind the tide bell' });
    this.game.hud.toast('RIGGING HEIST', `4 kits in ${TIME_LIMIT / 60} minutes - finish pays ${PAY.heist} dollars`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position });
  }

  private strip() {
    if (!this.active || this.idx >= KITS.length) return;
    const wanted = (this.game.wanted?.level ?? 0) > 0;
    const pay = Math.round(PAY.petty * (wanted ? 1.25 : 1));
    this.game.bus.emit('cash', { amount: pay, reason: 'rigging kit stripped' });
    this.game.hud.toast(`KIT STRIPPED ${this.idx + 1}/4`, `+${pay} dollars${wanted ? ' (wanted +25%)' : ''}${this.bellActive > 0 ? ' - MID-BELL: -10 s' : ''}`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45 });
    if (this.kitMeshes[this.idx]) this.kitMeshes[this.idx].visible = false;
    this.kitCrates[this.idx]?.setVisible(false);
    if (this.bellActive > 0) this.left -= CATCH_COST;
    this.idx++;
    if (this.idx >= KITS.length) this.finish(true);
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'chandlery-rigging-heist' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'chandlery rigging heist' });
      this.game.hud.toast('HEIST BANKED', `+${PAY.heist} dollars - the fleet sails bare`);
    } else {
      this.game.hud.toast('HEIST FAILED', 'Out of time - the kits were re-shackled');
    }
    this.clearPed();
    this.kitRing.setVisible(false);
    this.bellRing.setVisible(false);
    this.cooldown = 30;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    if (camFar && !this.active) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.catchCd = Math.max(0, this.catchCd - dt);
    const p = this.game.player.position;
    const inter = (this.game as any).interact;

    if (!this.active) {
      this.homeRing.setVisible(this.hoursOpen() && this.cooldown <= 0);
      if (this.hoursOpen() && this.cooldown <= 0 && !this.game.player.vehicle && !this.game.dead &&
          Math.hypot(p.x - START.x, p.z - START.z) < 5) {
        this.setHud('CHANDLERY RIGGING HEIST - 4 kits, 4 minutes, finish pays ' + PAY.heist + ' dollars');
        if (inter) inter.offer({
          id: 'chandlery-rigging-start', x: START.x, y: 1, z: START.z, r: 5, priority: 6,
          label: `Start rigging heist - 4 kits, ${TIME_LIMIT / 60} min, ${PAY.heist} dollars`,
          act: () => this.start(),
        });
      } else {
        this.setHud(this.hoursOpen() && this.cooldown <= 0
          ? `Rigging heist at the parts counter - ${PAY.heist} dollars, mind the tide bell`
          : this.hoursOpen() ? `Rigging heist re-opens in ${Math.ceil(this.cooldown)} s`
          : 'Chandlery rigging heists run 22:00-04:00');
      }
      return;
    }

    // ---- active heist ----
    this.left -= dt;
    if (this.left <= 0) { this.finish(false); return; }
    if (this.game.player.vehicle) this.setHud(`KIT ${this.idx + 1}/4 - ${Math.ceil(this.left)} s - get on foot to unshackle`);

    // tide bell every 25 s
    this.bellActive = Math.max(0, this.bellActive - dt);
    this.bellT -= dt;
    if (this.bellT <= 0) {
      this.bellT = BELL_EVERY; this.bellActive = BELL_WINDOW;
      this.game.hud.toast('TIDE BELL', 'The bell rings - a strip now costs 10 s');
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.7, position: new THREE.Vector3(BELL_POS.x, 1, BELL_POS.z) });
    }
    this.bellRing.setVisible(this.bellActive > 0);

    const kit = KITS[this.idx];
    this.blip.x = kit.x; this.blip.z = kit.z;
    this.game.frameBlips.push(this.blip);
    this.kitRing.set(kit.x, 0.06, kit.z, 2.4 + (this.bellActive > 0 ? 0.5 : 0));
    this.kitRing.setVisible(true);
    const distKit = Math.hypot(p.x - kit.x, p.z - kit.z);
    const wanted = (this.game.wanted?.level ?? 0) > 0;
    if (!this.game.player.vehicle) {
      this.setHud(`KIT ${this.idx + 1}/4 ${kit.name} - ${Math.ceil(this.left)} s - ${Math.round(distKit)} m${this.bellActive > 0 ? ' - BELL!' : ''}${wanted ? ' - wanted +25%' : ''}`);
      if (inter && distKit < 4) {
        inter.offer({
          id: 'chandlery-rigging-kit', x: kit.x, y: 1, z: kit.z, r: 4, priority: 8, hold: HOLD_S,
          label: `Hold to unshackle kit ${this.idx + 1}/4 - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars${this.bellActive > 0 ? ' (mid-bell: -10 s)' : ''}`,
          act: () => this.strip(),
        });
      }
    }

    // chandler ped patrols the slipways
    if (this.ped && !camFar) {
      const wp = PATROL[this.pedWp];
      const dx = wp.x - this.pedX, dz = wp.z - this.pedZ, d = Math.hypot(dx, dz);
      if (d < 0.6) this.pedWp = (this.pedWp + 1) % PATROL.length;
      else {
        const sp = 3.2;
        this.pedX += (dx / d) * sp * dt; this.pedZ += (dz / d) * sp * dt;
        this.pedYaw = Math.atan2(dx, dz);
      }
      this.ped.object.position.set(this.pedX, 0, this.pedZ);
      this.ped.object.rotation.y = this.pedYaw;
      this.ped.update(dt);
      if (!this.game.player.vehicle && Math.hypot(p.x - this.pedX, p.z - this.pedZ) <= CATCH_R && this.catchCd <= 0) {
        this.catchCd = 3; this.left -= CATCH_COST;
        try { this.game.wanted?.addHeat?.(50); } catch { /* wanted optional */ }
        this.game.hud.toast('CHANDLER SPOTTED YOU', `-${CATCH_COST} s and +50 heat`);
        this.pedX = PATROL[this.pedWp].x; this.pedZ = PATROL[this.pedWp].z;
      }
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    const cam = this.game.gfx.camera.position;
    return {
      active: this.active,
      visible: this.group.visible && Math.hypot(cam.x - CX, cam.z - CZ) < NEAR,
      idx: this.idx, left: Math.max(0, Math.ceil(this.left)), bell: this.bellActive > 0, ped: !!this.ped,
      open: this.hoursOpen(), kits: this.kitMeshes.length,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearPed();
    for (const c of this.kitCrates) c.remove();
    this.kitCrates.length = 0;
    this.homeRing.remove();
    this.kitRing.remove();
    this.bellRing.remove();
    this.game.gfx.scene.remove(this.group);
    const seen = new Set<THREE.BufferGeometry>();
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !seen.has(m.geometry)) { seen.add(m.geometry); m.geometry.dispose(); }
    });
    this.hud?.remove();
    delete (this.game as any).chandleryRiggingHeist;
  }
}
