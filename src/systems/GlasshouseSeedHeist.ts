/**
 * S1229 - Glasshouse Seed Heist: the rare seeds wilt by morning.
 * 21:00-03:00 at The Glasshouse (224,316), a freestanding kit on the
 * pavement of street z=328 and the open ground north of it - benches at
 * (219,315)/(229,315), beds at z 310/315, koi pond (233,314).
 * An offer at the south door (224,318) starts a 4-minute heist: pry 4
 * seed vaults in order from the benches and beds, hold 1.5 s at each for
 * PAY.petty (x1.25 while wanted). The house lights cycle every 25 s - a
 * lift while they are on costs 10 s and +50 heat. A gardener ped patrols
 * the beds; caught within 3 m costs 10 s. Finishing pays PAY.heist.
 * One merged glasshouse kit, at most 4 vault meshes, one ped, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 224, CZ = 316;
const NEAR = 400;
const TIME_LIMIT = 240, HOLD_S = 1.5, CATCH_R = 3, CATCH_COST = 10;
const LIGHT_EVERY = 25, LIGHT_WINDOW = 6;
const START = { x: 224, z: 318 }; // south door on the pavement of street z=328
const VAULTS = [
  { x: 218, z: 314, name: 'west seedling bench' },
  { x: 230, z: 314, name: 'east seedling bench' },
  { x: 217, z: 310, name: 'south-west bed' },
  { x: 231, z: 310, name: 'north-east bed' },
];
const PATROL = [
  { x: 217, z: 310 }, { x: 231, z: 310 },
  { x: 231, z: 314 }, { x: 217, z: 314 },
];
const LIGHT_POS = { x: CX, z: CZ };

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
function cyl(parts: THREE.BufferGeometry[], x: number, y: number, z: number, r: number, h: number, hex: number, seg = 10) {
  const g = new THREE.CylinderGeometry(r, r, h, seg);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}

export class GlasshouseSeedHeist implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private homeRing: InstHandle;
  private vaultRing: InstHandle;
  private lightRing: InstHandle;
  private blip: Blip = { x: START.x, z: START.z, color: '#7dff9a', size: 10 };
  private vaultMeshes: THREE.Mesh[] = [];
  private lightMat: THREE.MeshStandardMaterial;
  private ped: CharacterModel | null = null;
  private pedX = PATROL[0].x; private pedZ = PATROL[0].z; private pedWp = 1; private pedYaw = 0;
  private active = false;
  private idx = 0;
  private left = 0;
  private lightT = LIGHT_EVERY;
  private lightsOn = 0;
  private catchCd = 0;
  private cooldown = 0;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private seenGlasshouse = false;

  constructor(private game: Game) {
    (game as any).glasshouseSeedHeist = this;
    this.group.name = 'glasshouse-seed-heist';
    this.game.gfx.scene.add(this.group);
    // Freestanding kit (pads, benches, beds, pond, light strip) on open
    // ground north of street z=328; no room feature is required.
    this.seenGlasshouse = !!(game as any).glasshouse;
    this.lightMat = mats.unique({ color: 0x1a2a1c, emissive: 0xa8d07a, emissiveIntensity: 0.15, roughness: 0.6 });
    this.buildKit();
    this.buildPalmHouse();
    this.buildVaults();
    this.homeRing = inst.add('ring', { x: START.x, y: 0.06, z: START.z, scale: 3, color: 0x8fb98a, owner: this.group });
    this.vaultRing = inst.add('ring', { x: VAULTS[0].x, y: 0.06, z: VAULTS[0].z, scale: 2.4, color: 0xff3b30, owner: this.group });
    this.vaultRing.setVisible(false);
    this.lightRing = inst.add('ring', { x: LIGHT_POS.x, y: 0.06, z: LIGHT_POS.z, scale: 6, color: 0xffe9a0, owner: this.group });
    this.lightRing.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#b8ffbf;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.finish(false); });
  }

  private hoursOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 21 || h < 3; }

  /** One merged static dressing kit: benches, beds, pond rim, pads, lanterns. */
  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    for (const v of VAULTS) box(parts, v.x, 0.04, v.z, 3, 0.08, 3, 0x1f4a2a); // vault pads
    // seedling benches on the pavement
    for (const bx of [219, 229]) {
      box(parts, bx, 0.45, 315, 3.6, 0.9, 0.7, 0x7a5a38);
      box(parts, bx, 0.93, 315, 3.8, 0.06, 0.8, 0x543e24);
      for (let i = 0; i < 5; i++) {
        cyl(parts, bx - 1.5 + i * 0.75, 1.07, 315, 0.13, 0.22, 0xb85a3a, 6);
        cyl(parts, bx - 1.5 + i * 0.75, 1.24, 315, 0.12, 0.14, 0x4aa84e, 6);
      }
    }
    // raised beds, north z 310 and south z 315
    for (const [x0, x1, z] of [[217, 223, 310], [223, 229, 310], [217, 223, 315], [223, 229, 315]] as const) {
      box(parts, (x0 + x1) / 2, 0.22, z, x1 - x0 + 0.3, 0.44, 2.1, 0xb85a3a);
      box(parts, (x0 + x1) / 2, 0.46, z, x1 - x0, 0.1, 1.8, 0x3a2c1e);
      for (let i = 0; i < 4; i++) cyl(parts, x0 + 1 + i * 1.4, 0.72, z + (i % 2 ? 0.45 : -0.45), 0.09, 0.5, 0x2e7a3a, 6);
    }
    // koi pond rim on the pavement of street x=246
    box(parts, 233, 0.14, 314, 6.4, 0.28, 3.6, 0x9aa0a4);
    box(parts, 233, 0.3, 314, 6, 0.08, 3.2, 0x2a6ab8);
    // Lily leaves and one pink-white flower floating on the pond.
    for (const [lx, lz, lr] of [[231.8, 313.4, 0.55], [233.4, 314.6, 0.65], [234.5, 313.2, 0.5], [232.2, 314.9, 0.45]] as const) {
      const leaf = new THREE.CircleGeometry(lr, 12); leaf.rotateX(-Math.PI / 2); leaf.translate(lx, 0.36, lz);
      parts.push(tint(flat(leaf), 0x2e7a3a));
    }
    for (let p = 0; p < 6; p++) {
      const petal = new THREE.PlaneGeometry(0.16, 0.22); petal.rotateX(-Math.PI / 2);
      petal.rotateY((p / 6) * Math.PI * 2);
      petal.translate(233.4, 0.38, 314.6); parts.push(tint(flat(petal), p % 2 ? 0xefe4cc : 0xd9709a));
    }
    const centre = new THREE.CylinderGeometry(0.05, 0.05, 0.05, 8); centre.translate(233.4, 0.4, 314.6);
    parts.push(tint(flat(centre), 0xffc27a));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.userData.noBatch = true;
    this.group.add(mesh);
  }

  /** Palm house: white iron ribs to a round roof (4.6 m), one shared
   *  see-through pane mesh (two roof panes left out as open windows), palms,
   *  a banana plant and hanging baskets. Interior glow is lightMat. */
  private buildPalmHouse() {
    const parts: THREE.BufferGeometry[] = [];
    const archY = (z: number) => 0.2 + 3.1 * 1.42 * Math.sqrt(Math.max(0, 1 - ((z - 313.2) / 3.1) ** 2));
    for (const x of [218, 221, 224, 227, 230]) {
      const rib = new THREE.TorusGeometry(3.1, 0.05, 6, 20, Math.PI);
      rib.rotateY(Math.PI / 2); rib.scale(1, 1.42, 1); rib.translate(x, 0.2, 313.2);
      parts.push(tint(flat(rib), 0xe6e2d4));
      box(parts, x, 1.4, 310.2, 0.09, 2.8, 0.09, 0xe6e2d4);
      box(parts, x, 1.4, 316.2, 0.09, 2.8, 0.09, 0xe6e2d4);
    }
    for (const z of [311, 313.2, 315.4]) box(parts, 224, archY(z) - 0.08, z, 14.2, 0.06, 0.06, 0xe6e2d4);
    box(parts, 224, 2.85, 310.2, 14.2, 0.07, 0.07, 0xe6e2d4);
    box(parts, 224, 2.85, 316.2, 14.2, 0.07, 0.07, 0xe6e2d4);
    // Palms: straight trunks with radiating fronds.
    for (const [px, pz] of [[221, 313], [227, 313.5]] as const) {
      cyl(parts, px, 1.3, pz, 0.12, 2.6, 0x8a6a40, 8);
      for (let f = 0; f < 6; f++) {
        const fr = new THREE.BoxGeometry(1.5, 0.04, 0.14);
        fr.rotateY((f / 6) * Math.PI * 2); fr.translate(px, 2.75, pz);
        parts.push(tint(flat(fr), 0x2e7a3a));
      }
    }
    // Banana plant with broad leaves.
    cyl(parts, 224, 0.6, 311.5, 0.1, 1.2, 0x6f8a4a, 8);
    for (let f = 0; f < 4; f++) {
      const leaf = new THREE.BoxGeometry(1.4, 0.05, 0.5);
      leaf.rotateY(f * 1.7); leaf.rotateZ(0.5); leaf.translate(224, 1.35, 311.5);
      parts.push(tint(flat(leaf), 0x3f9a4a));
    }
    // Hanging baskets from the ribs.
    for (const [hx, hz] of [[219.5, 312], [228.5, 314.4]] as const) {
      cyl(parts, hx, 2.9, hz, 0.28, 0.3, 0x8a5a3a, 8);
      const fol = new THREE.IcosahedronGeometry(0.38, 1); fol.translate(hx, 3.2, hz);
      parts.push(tint(flat(fol), 0x2e7a3a));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.userData.noBatch = true;
      this.group.add(mesh);
    }
    // One shared see-through pane mesh: side walls + roof segments.
    const panes: THREE.BufferGeometry[] = [];
    for (const z of [310.2, 316.2]) {
      const p = new THREE.PlaneGeometry(14.2, 2.8); p.translate(224, 1.4, z);
      panes.push(flat(p));
    }
    for (let i = 0; i < 5; i++) {
      if (i === 1 || i === 4) continue; // open windows
      const mid = 310.2 + i * 1.2 + 0.6;
      const seg = new THREE.PlaneGeometry(14.2, 1.25);
      const slope = Math.atan2(archY(mid + 0.6) - archY(mid - 0.6), 1.2);
      seg.rotateX(-Math.PI / 2 + slope); seg.translate(224, (archY(mid - 0.6) + archY(mid + 0.6)) / 2 - 0.05, mid);
      panes.push(flat(seg));
    }
    const pgeo = mergeGeometries(panes, false);
    panes.forEach((g) => g.dispose());
    if (pgeo) {
      const pm = new THREE.Mesh(pgeo, mats.std({ color: 0xdfeccf, transparent: true, opacity: 0.22, roughness: 0.15, side: THREE.DoubleSide, depthWrite: false }));
      pm.castShadow = false;
      pm.userData.noBatch = true;
      this.group.add(pm);
    }
    // Interior glow volume: warm green at dusk and while the heist lights cycle.
    const glow = new THREE.Mesh(new THREE.BoxGeometry(13, 3.5, 5.2), this.lightMat);
    glow.position.set(224, 1.75, 313.2);
    glow.castShadow = false;
    glow.userData.noBatch = true;
    this.group.add(glow);
  }

  /** Four seed vaults sharing one geometry: steel canister + lid + seed glow. */
  private buildVaults() {
    const parts: THREE.BufferGeometry[] = [];
    cyl(parts, 0, 0.4, 0, 0.42, 0.8, 0x3a7a4a, 12); // canister
    box(parts, 0, 0.88, 0, 0.95, 0.14, 0.95, 0xd8c26a); // brass lid
    cyl(parts, 0, 0.22, 0, 0.5, 0.12, 0x7dff9a, 12); // seed glow disc
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    for (const v of VAULTS) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 }));
      mesh.position.set(v.x, 0.05, v.z);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
      this.vaultMeshes.push(mesh);
    }
  }

  private spawnPed() {
    this.clearPed();
    const m = new CharacterModel(MODELS.man ?? MODELS[Object.keys(MODELS)[0]]);
    m.applyLook(randomLook('worker', false, () => 0.41));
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
    this.lightT = LIGHT_EVERY; this.lightsOn = 0; this.catchCd = 0;
    for (const m of this.vaultMeshes) m.visible = true;
    this.spawnPed();
    this.game.bus.emit('mission', { kind: 'start', id: 'glasshouse-seed-heist', text: 'Pry 4 seed vaults in 4 minutes - stay in the dark' });
    this.game.hud.toast('SEED HEIST', `4 vaults in ${TIME_LIMIT / 60} minutes - finish pays ${PAY.heist} dollars`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position });
  }

  private pry() {
    if (!this.active || this.idx >= VAULTS.length) return;
    const wanted = (this.game.wanted?.level ?? 0) > 0;
    const pay = Math.round(PAY.petty * (wanted ? 1.25 : 1));
    this.game.bus.emit('cash', { amount: pay, reason: 'seed vault pried' });
    this.game.hud.toast(`VAULT PRIZED ${this.idx + 1}/4`, `+${pay} dollars${wanted ? ' (wanted +25%)' : ''}${this.lightsOn > 0 ? ' - IN THE LIGHT: -10 s, +50 heat' : ''}`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45 });
    if (this.vaultMeshes[this.idx]) this.vaultMeshes[this.idx].visible = false;
    if (this.lightsOn > 0) {
      this.left -= CATCH_COST;
      try { this.game.wanted?.addHeat?.(50); } catch { /* wanted optional */ }
    }
    this.idx++;
    if (this.idx >= VAULTS.length) this.finish(true);
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'glasshouse-seed-heist' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'glasshouse seed heist' });
      this.game.hud.toast('HEIST BANKED', `+${PAY.heist} dollars - the rare seeds are yours`);
    } else {
      this.game.hud.toast('HEIST FAILED', 'Out of time - the seeds wilted back into the dark');
    }
    this.clearPed();
    this.lightsOn = 0;
    this.lightMat.emissiveIntensity = 0.15;
    this.vaultRing.setVisible(false);
    this.lightRing.setVisible(false);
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
    const h = this.game.gfx.timeOfDay;
    const dusk = h >= 17 && h < 21.5;
    const glowTarget = this.active && this.lightsOn > 0 ? 2.4 : dusk ? 1.4 : 0.15;
    if (Math.abs(this.lightMat.emissiveIntensity - glowTarget) > 0.01) this.lightMat.emissiveIntensity = glowTarget;
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.catchCd = Math.max(0, this.catchCd - dt);
    const p = this.game.player.position;
    const inter = (this.game as any).interact;

    if (!this.active) {
      this.homeRing.setVisible(this.hoursOpen() && this.cooldown <= 0);
      if (this.hoursOpen() && this.cooldown <= 0 && !this.game.player.vehicle && !this.game.dead &&
          Math.hypot(p.x - START.x, p.z - START.z) < 5) {
        this.setHud('GLASSHOUSE SEED HEIST - 4 vaults, 4 minutes, finish pays ' + PAY.heist + ' dollars');
        if (inter) inter.offer({
          id: 'glasshouse-seed-start', x: START.x, y: 1, z: START.z, r: 5, priority: 6,
          label: `Start seed heist - 4 vaults, ${TIME_LIMIT / 60} min, ${PAY.heist} dollars`,
          act: () => this.start(),
        });
      } else {
        this.setHud(this.hoursOpen() && this.cooldown <= 0
          ? `Seed heist at the glasshouse door - ${PAY.heist} dollars, stay in the dark`
          : this.hoursOpen() ? `Seed heist re-opens in ${Math.ceil(this.cooldown)} s`
          : 'Glasshouse seed heists run 21:00-03:00');
      }
      return;
    }

    // ---- active heist ----
    this.left -= dt;
    if (this.left <= 0) { this.finish(false); return; }

    // house lights cycle every 25 s: 6 s bright, then dark
    this.lightsOn = Math.max(0, this.lightsOn - dt);
    this.lightT -= dt;
    if (this.lightT <= 0) {
      this.lightT = LIGHT_EVERY; this.lightsOn = LIGHT_WINDOW;
      this.game.hud.toast('HOUSE LIGHTS ON', 'The glasshouse lights up - a lift now costs 10 s and +50 heat');
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(LIGHT_POS.x, 1, LIGHT_POS.z) });
    }
    const lit = this.lightsOn > 0;
    this.lightRing.setVisible(lit);

    const v = VAULTS[this.idx];
    this.blip.x = v.x; this.blip.z = v.z;
    this.game.frameBlips.push(this.blip);
    this.vaultRing.set(v.x, 0.06, v.z, lit ? 3 : 2.4);
    this.vaultRing.setVisible(true);
    const distV = Math.hypot(p.x - v.x, p.z - v.z);
    const wanted = (this.game.wanted?.level ?? 0) > 0;
    if (!this.game.player.vehicle) {
      this.setHud(`VAULT ${this.idx + 1}/4 ${v.name} - ${Math.ceil(this.left)} s - ${Math.round(distV)} m${lit ? ' - LIGHTS ON!' : ''}${wanted ? ' - wanted +25%' : ''}`);
      if (inter && distV < 4) {
        inter.offer({
          id: 'glasshouse-seed-vault', x: v.x, y: 1, z: v.z, r: 4, priority: 8, hold: HOLD_S,
          label: `Hold to pry vault ${this.idx + 1}/4 - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars${lit ? ' (lights on: -10 s, +50 heat)' : ''}`,
          act: () => this.pry(),
        });
      }
    } else {
      this.setHud(`VAULT ${this.idx + 1}/4 - ${Math.ceil(this.left)} s - get on foot to pry`);
    }

    // gardener ped patrols the beds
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
        this.game.hud.toast('GARDENER SPOTTED YOU', `-${CATCH_COST} s - hide in the dark`);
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
      idx: this.idx, left: Math.max(0, Math.ceil(this.left)), lights: this.lightsOn > 0,
      ped: !!this.ped, open: this.hoursOpen(), vaults: this.vaultMeshes.length,
      glasshouseSeen: this.seenGlasshouse,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearPed();
    this.homeRing.remove();
    this.vaultRing.remove();
    this.lightRing.remove();
    this.game.gfx.scene.remove(this.group);
    const seen = new Set<THREE.BufferGeometry>();
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !seen.has(m.geometry)) { seen.add(m.geometry); m.geometry.dispose(); }
    });
    this.lightMat.dispose();
    this.hud?.remove();
    delete (this.game as any).glasshouseSeedHeist;
  }
}
