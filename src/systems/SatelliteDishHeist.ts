/**
 * S1295 - Satellite Dish Heist. game.feature('Skyline') exposes only hero
 * tower roofs via buildSkyline() - no dish / signal API - so this is a
 * self-contained fallback: one merged dish kit on a low rooftop at
 * (464, 440), 22:00-04:00, on foot. A 4-minute heist in 3 phases:
 * climb to the dish, hold 2 s to cut the feed, hold 2 s to swap the
 * decoder for a blipped spare. The feed re-locks every 25 s and a
 * technician ped patrols the roof. Escape with the decoder pays
 * PAY.heist. Perf: one merged kit mesh + one dish mesh, one ped, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 464, CZ = 440;
const DECK_HALF = 9;
const ROOF_H = 12;
const HEIST_TIME = 240;
const HOLD_S = 2;
const RELOCK_S = 25;
const FAR = 300;
const BASE = { x: CX + 14, z: CZ + 14 }; // ground start point, clear of the shaft
const DISH = { x: CX + 5, z: CZ - 5 }; // dish on the roof
const DECODE = { x: CX - 5, z: CZ + 5 }; // decoder / spare crate on the roof
const DROP = { x: CX - 7, z: CZ - 7 }; // roof-edge climb-down point
const WAYPOINTS: { x: number; z: number }[] = [
  { x: CX - 7, z: CZ - 7 }, { x: CX + 7, z: CZ - 7 }, { x: CX + 7, z: CZ + 7 }, { x: CX - 7, z: CZ + 7 },
];

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  p.push(tint(flat(g), hex));
}

type Phase = 'idle' | 'climb' | 'cut' | 'swap' | 'escape';

export class SatelliteDishHeist implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle;
  private restRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private gy = 1;
  private roofY = ROOF_H + 1;
  private phase: Phase = 'idle';
  private timeLeft = HEIST_TIME;
  private cutLeft = 0;
  private signalCut = false;
  private hasDecoder = false;
  private catchCd = 0;
  private hzAcc = 0;
  private pollT = 0;
  private skylineSeen = false;
  private wins = 0;
  private tech: CharacterModel | null = null;
  private techIdx = 0;
  private techX = WAYPOINTS[0].x;
  private techZ = WAYPOINTS[0].z;
  private dishMesh: THREE.Mesh | null = null;
  private dishMat: THREE.MeshStandardMaterial | null = null;
  private glassMat: THREE.MeshStandardMaterial | null = null;
  private cols: RAPIER.Collider[] = [];
  private colSpecs: { hx: number; hy: number; hz: number; x: number; y: number; z: number }[] = [];
  private _v = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).satelliteDishHeist = this;
    this.group.name = 'satellite-dish-heist';
    this.liveGroup.name = 'satellite-dish-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = Math.max(0.4, y); } catch { /* fallback */ }
    this.roofY = this.gy + ROOF_H;
    this.buildKit();
    this.buildDish();
    this.buildTech();
    this.clearCols(); // tower colliders only while a heist runs
    // At rest: only the DISH sign and this 2.5 m ring on the ground.
    props.add(this.group, 'sign', { x: CX, y: 0, z: CZ, text: 'DISH', color: 0x234a8a });
    this.restRing = inst.add('ring', { x: CX, y: 0.07, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.ring = inst.add('ring', { x: CX, y: 0.1, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.liveGroup });
    this.ring.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.phase !== 'idle') this.finish(false, 'Busted - the heist is over'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'dish', name: 'DISH', glyph: 'D', bg: '#234a8a',
        rows: () => [
          { t: 'Satellite Dish Heist', s: this.phase !== 'idle' ? `Phase ${this.phase} - ${Math.ceil(this.timeLeft)} s left` : (this.open() ? 'Open - start at the tower base' : 'Runs 22:00-04:00'), c: '#ffd23f' },
          { t: 'Cut & swap the decoder', s: `Cut +${PAY.petty} dollars, swap +${PAY.petty} dollars, escape +${PAY.heist} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.phase !== 'idle'; }

  debug() {
    return { active: this.phase !== 'idle', visible: this.visible, phase: this.phase, signalCut: this.signalCut,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)), cutLeft: this.cutLeft, wins: this.wins, skylineSeen: this.skylineSeen, x: CX, z: CZ };
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 22 || h < 4; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private play(path: string, vol = 0.5) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, this.roofY, CZ) }); } catch { /* optional */ }
  }
  private addCol(g: THREE.BufferGeometry, hx: number, hy: number, hz: number, x: number, y: number, z: number) {
    void g;
    this.colSpecs.push({ hx, hy, hz, x, y, z });
    try {
      const c = this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setFriction(0.9));
      if (c) this.cols.push(c);
    } catch { /* no collider - roof still stands visually */ }
  }
  private clearCols() {
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.cols.length = 0;
  }
  private applyCols() {
    if (this.cols.length) return;
    for (const sp of this.colSpecs) {
      try {
        const c = this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(sp.hx, sp.hy, sp.hz).setTranslation(sp.x, sp.y, sp.z).setFriction(0.9));
        if (c) this.cols.push(c);
      } catch { /* no collider - roof still stands visually */ }
    }
  }

  private buildKit() {
    const p: THREE.BufferGeometry[] = [];
    const gy = this.gy, ry = this.roofY;
    // Old telephone exchange: pale stucco in two tones, string course between.
    part(p, new THREE.BoxGeometry(18, 6, 18), 0xe6dcc4, CX, gy + 3, CZ); // lower stucco
    part(p, new THREE.BoxGeometry(18.2, 0.5, 18.2), 0xd8c9a8, CX, gy + 6.1, CZ); // string course
    part(p, new THREE.BoxGeometry(18, ROOF_H - 6, 18), 0xf0e8d6, CX, gy + 6 + (ROOF_H - 6) / 2, CZ); // upper stucco
    for (let i = -2; i <= 2; i++) { // pilasters
      part(p, new THREE.BoxGeometry(0.7, ROOF_H, 0.7), 0xdccfae, CX + i * 3.6, gy + ROOF_H / 2, CZ - 9.15);
      part(p, new THREE.BoxGeometry(0.7, ROOF_H, 0.7), 0xdccfae, CX + i * 3.6, gy + ROOF_H / 2, CZ + 9.15);
    }
    // Cornice: two stacked slabs crowning the tower.
    part(p, new THREE.BoxGeometry(19.2, 0.55, 19.2), 0xdccfae, CX, ry + 0.28, CZ);
    part(p, new THREE.BoxGeometry(20, 0.4, 20), 0xcbbd97, CX, ry + 0.65, CZ);
    part(p, new THREE.BoxGeometry(19, 0.6, 19), 0xb8a888, CX, ry + 0.15, CZ); // deck slab
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) { // parapet
      part(p, new THREE.BoxGeometry(19, 1.1, 0.4), 0xdccfae, CX, ry + 1.1, CZ + sz * 9.1);
      part(p, new THREE.BoxGeometry(0.4, 1.1, 19), 0xdccfae, CX + sx * 9.1, ry + 1.1, CZ);
    }
    // South entrance (faces the ground start): dark recess, canopy on two posts, steps.
    part(p, new THREE.BoxGeometry(2.4, 2.6, 0.3), 0x3a2e20, CX, gy + 1.3, CZ + 9.05);
    part(p, new THREE.BoxGeometry(1.6, 2.2, 0.15), 0x5a3f24, CX, gy + 1.1, CZ + 9.22);
    part(p, new THREE.BoxGeometry(4.4, 0.18, 2.2), 0x9a7b58, CX, gy + 2.95, CZ + 10.1);
    part(p, new THREE.BoxGeometry(0.18, 2.9, 0.18), 0x8a6a42, CX - 1.9, gy + 1.45, CZ + 10.9);
    part(p, new THREE.BoxGeometry(0.18, 2.9, 0.18), 0x8a6a42, CX + 1.9, gy + 1.45, CZ + 10.9);
    part(p, new THREE.BoxGeometry(4.2, 0.22, 1.4), 0xc4b493, CX, gy + 0.11, CZ + 10.1);
    // Vertical glass-brick rows on the east and west faces, glowing warm at night.
    const glass: THREE.BufferGeometry[] = [];
    for (const sx of [-1, 1]) for (let r = 0; r < 4; r++) for (let c = 0; c < 3; c++) {
      const g = new THREE.BoxGeometry(0.22, 0.85, 0.85);
      g.translate(CX + sx * 9.12, gy + 2.2 + r * 2.35, CZ - 4.4 + c * 4.4);
      glass.push(tint(flat(g), 0xf5d9a0));
    }
    const gGeo = mergeGeometries(glass, false);
    glass.forEach((g) => g.dispose());
    if (gGeo) {
      this.glassMat = mats.unique({ vertexColors: true, roughness: 0.35, metalness: 0.1, emissive: 0xffa83c, emissiveIntensity: 0.15 });
      const gm = new THREE.Mesh(gGeo, this.glassMat);
      gm.castShadow = false; gm.name = 'glass-bricks'; this.liveGroup.add(gm);
    }
    part(p, new THREE.BoxGeometry(2.2, 2.2, 2.2), 0x39424a, DISH.x - 1.2, ry + 1.1, DISH.z - 1.2); // dish mount cabinet
    part(p, new THREE.CylinderGeometry(0.35, 0.5, 1.6, 8), 0x8a9098, DISH.x, ry + 0.8, DISH.z); // dish pedestal
    part(p, new THREE.BoxGeometry(1.6, 1.1, 1.6), 0xd8641e, DECODE.x, ry + 0.55, DECODE.z); // decoder crate (current)
    part(p, new THREE.BoxGeometry(1.3, 0.9, 1.3), 0x3dff7a, DECODE.x + 1.8, ry + 0.45, DECODE.z + 0.6); // blipped spare
    part(p, new THREE.BoxGeometry(2.4, 1.2, 1.6), 0x55606a, CX + 7, ry + 0.6, CZ + 7); // vent box
    part(p, new THREE.CylinderGeometry(0.5, 0.5, 1.6, 10), 0x39424a, CX + 7, ry + 1.6, CZ + 7); // vent stack
    part(p, new THREE.BoxGeometry(0.8, 3.2, 0.8), 0x8a9098, DROP.x - 1, ry + 1.6, DROP.z - 1); // ladder post
    part(p, new THREE.BoxGeometry(0.9, 1.1, 1.4), 0xffb648, BASE.x - 1, gy + 0.55, BASE.z - 1); // ground locker
    part(p, new THREE.CylinderGeometry(0.45, 0.55, 2.6, 8), 0x6a7078, BASE.x + 1.5, gy + 1.3, BASE.z + 1.5); // marker bollard
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.45 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.name = 'dish-kit';
      this.liveGroup.add(mesh);
    }
    this.addCol(geo ?? new THREE.BoxGeometry(1, 1, 1), DECK_HALF, 0.25, DECK_HALF, CX, ry - 0.25, CZ); // deck
    this.addCol(geo ?? new THREE.BoxGeometry(1, 1, 1), DECK_HALF, ROOF_H / 2, DECK_HALF, CX, gy + ROOF_H / 2, CZ); // shaft
  }

  private buildDish() {
    const parts: THREE.BufferGeometry[] = [];
    const bowl = new THREE.SphereGeometry(2.2, 16, 9, 0, Math.PI * 2, 0, Math.PI / 2);
    bowl.rotateX(Math.PI / 2); bowl.scale(1, 1, 0.55); bowl.translate(0, 0, 1.1);
    parts.push(tint(flat(bowl), 0xf2ece0));
    const feed = new THREE.CylinderGeometry(0.1, 0.1, 2.4, 6); feed.rotateX(Math.PI / 2); feed.translate(0, 0, 1.7);
    parts.push(tint(flat(feed), 0x39424a));
    const tip = new THREE.SphereGeometry(0.28, 8, 6); tip.translate(0, 0, 2.8);
    parts.push(tint(flat(tip), 0xd23c2e));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.dishMat = mats.unique({ vertexColors: true, roughness: 0.35, metalness: 0.7, emissive: 0x22ff66, emissiveIntensity: 1.2 });
    const dish = new THREE.Mesh(geo, this.dishMat);
    dish.position.set(DISH.x, this.roofY + 1.6, DISH.z);
    dish.rotation.y = Math.PI / 4;
    dish.castShadow = false; dish.name = 'satellite-dish';
    this.liveGroup.add(dish);
    this.dishMesh = dish;
  }

  private buildTech() {
    try {
      const ped = new CharacterModel(MODELS.man);
      ped.applyLook(randomLook('worker', false, () => 0.37));
      ped.object.position.set(this.techX, this.roofY, this.techZ);
      ped.object.visible = false;
      ped.whenReady.then(() => { if (!this.disposed && this.tech === ped) ped.play('idle', 0); }).catch(() => {});
      this.liveGroup.add(ped.object);
      this.tech = ped;
    } catch { /* tech optional */ }
  }

  private start() {
    const g = this.game;
    if (this.phase !== 'idle' || g.player.vehicle || g.dead) return;
    if (!this.open()) { g.hud.toast('DISH CLOSED', 'The heist runs 22:00-04:00'); return; }
    this.phase = 'climb'; this.liveGroup.visible = true; this.applyCols();
    this.timeLeft = HEIST_TIME; this.signalCut = false; this.hasDecoder = false;
    this.cutLeft = 0; this.catchCd = 0; this.techIdx = 0; this.techX = WAYPOINTS[0].x; this.techZ = WAYPOINTS[0].z;
    if (this.dishMat) this.dishMat.emissiveIntensity = 1.2;
    if (this.tech) { this.tech.object.position.set(this.techX, this.roofY, this.techZ); this.tech.object.visible = true; }
    this._v.set(DROP.x + 1, this.roofY, DROP.z + 1);
    g.player.teleport(this._v);
    g.bus.emit('mission', { kind: 'start', id: 'satellite-dish-heist', text: 'Climb to the dish, cut the feed, swap the decoder' });
    g.hud.toast('DISH HEIST STARTED', 'Reach the dish - cut the feed, then swap the decoder');
    this.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  private cutFeed() {
    if (this.phase !== 'climb' && this.phase !== 'cut') return;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'dish feed cut' });
    this.game.wanted.addHeat(20);
    this.signalCut = true; this.cutLeft = RELOCK_S; this.phase = 'swap';
    if (this.dishMat) this.dishMat.emissiveIntensity = 0.05;
    this.game.hud.toast('FEED CUT!', `+${PAY.petty} dollars - swap the decoder before it re-locks (${RELOCK_S} s)`);
    this.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_000.ogg', 0.45);
  }

  private swapDecoder() {
    if (this.phase !== 'swap' || !this.signalCut) return;
    const bonus = this.game.wanted.level > 0;
    const pay = bonus ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'decoder swap' });
    this.game.wanted.addHeat(30);
    this.hasDecoder = true; this.phase = 'escape';
    this.game.hud.toast('DECODER SWAPPED!', `+${pay} dollars${bonus ? ' (wanted bonus)' : ''} - get off the roof and clear 45 m`);
    this.play('/assets/audio/kenney-interface-sounds/success_001.ogg');
  }

  private climbDown() {
    if (this.phase !== 'escape') return;
    this._v.set(BASE.x, this.gy, BASE.z);
    this.game.player.teleport(this._v);
    this.game.hud.toast('OFF THE ROOF', 'Get 45 m clear with the decoder');
  }

  private finish(ok: boolean, reason: string) {
    if (this.phase === 'idle' && !ok) return;
    this.phase = 'idle'; this.signalCut = false; this.hasDecoder = false;
    this.liveGroup.visible = false; this.clearCols();
    if (this.tech) this.tech.object.visible = false;
    this.ring.setVisible(false);
    this.setHud('');
    if (ok) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'satellite dish heist' });
      this.game.wanted.addHeat(100);
      this.game.bus.emit('mission', { kind: 'pass', id: 'satellite-dish-heist' });
      this.game.hud.toast('DISH HEIST COMPLETE', `Decoder in hand - +${PAY.heist} dollars`);
      this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    } else {
      if (this.dishMat) this.dishMat.emissiveIntensity = 1.2;
      this.game.bus.emit('mission', { kind: 'fail', id: 'satellite-dish-heist' });
      if (reason) this.game.hud.toast('HEIST FAILED', reason);
      this.play('/assets/audio/kenney-interface-sounds/error_001.ogg');
    }
  }

  private catchCheck() {
    if (this.catchCd > 0 || !this.tech) return;
    const p = this.game.player.position, t = this.tech.object.position;
    if (Math.abs(p.y - this.roofY) < 2 && Math.hypot(p.x - t.x, p.z - t.z) < 3) {
      this.catchCd = 8;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.wanted.addHeat(50);
      this.game.shake += 0.05;
      this.game.hud.toast('TECHNICIAN SPOTTED YOU', '10 seconds lost - 50 heat');
      this.play('/assets/audio/kenney-impact-sounds/impactGeneric_light_001.ogg', 0.5);
      if (this.timeLeft <= 0) this.finish(false, 'Spotted with the clock gone');
    }
  }

  private target() {
    if (this.phase === 'escape') return { x: DROP.x, y: this.roofY, z: DROP.z, r: 3.2, color: '#3dff7a', label: `Climb down with the decoder - +${PAY.heist} dollars` };
    if (this.phase === 'swap') return { x: DECODE.x, y: this.roofY, z: DECODE.z, r: 4, color: '#ff8c1a', label: `Hold to swap the decoder - +${PAY.petty} dollars${this.game.wanted.level > 0 ? ' (+25% wanted)' : ''} - re-locks in ${Math.max(0, Math.ceil(this.cutLeft))} s` };
    return { x: DISH.x, y: this.roofY, z: DISH.z, r: 4, color: '#ff8c1a', label: `Hold to cut the feed - +${PAY.petty} dollars` };
  }

  update(dt: number) {
    if (dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camDistSq = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    if (!this.busy() && camDistSq > FAR * FAR) {
      this.visible = false; this.group.visible = false; this.liveGroup.visible = false; this.setHud('');
      return;
    }
    this.visible = true; this.group.visible = true;
    if (this.busy() && this.dishMat && !this.signalCut) this.dishMat.emissiveIntensity = 1.0 + Math.sin(this.game.time * 4) * 0.4;
    if (this.glassMat) { const h = this.game.gfx.timeOfDay; this.glassMat.emissiveIntensity = (h >= 19 || h < 7) ? 1.15 : 0.15; }

    this.pollT -= dt;
    if (this.pollT <= 0) {
      this.pollT = 1;
      try { this.skylineSeen = this.game.feature('Skyline') !== undefined; } catch { /* optional */ }
    }

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const inter = (this.game as any).interact;

    if (this.phase === 'idle') {
      const nearBase = Math.hypot(p.x - CX, p.z - CZ) < 8;
      this.ring.setVisible(false);
      if (this.open() && onFoot && nearBase) {
        inter?.offer({
          id: 'satellite-dish-start', x: CX, y: 1, z: CZ, r: 6, priority: 6, hold: 1.5,
          label: `Start the dish heist - cut, swap, escape - +${PAY.heist} dollars`,
          act: () => this.start(),
        });
      }
      if (camDistSq < 260 * 260) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.game.frameBlips.push(this.blip); }
      this.setHud(nearBase ? (this.open() ? 'DISH HEIST - hold the prompt to climb the tower' : `DISH HEIST - open 22:00-04:00${this.skylineSeen ? ' (Skyline has no dish API - using this tower)' : ''}`) : '');
      return;
    }

    // ---- active heist ----
    if (this.game.dead || this.game.player.vehicle) { this.finish(false, 'The heist is over'); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the signal held'); return; }
    if (this.catchCd > 0) this.catchCd -= dt;

    // 1 Hz: re-lock check (and nothing else heavy).
    this.hzAcc += dt;
    if (this.hzAcc >= 1) {
      this.hzAcc = 0;
      if (this.phase === 'swap' && this.signalCut) {
        this.cutLeft -= 1;
        if (this.cutLeft <= 0) {
          this.signalCut = false; this.phase = 'cut';
          if (this.dishMat) this.dishMat.emissiveIntensity = 1.2;
          this.game.hud.toast('SIGNAL RE-LOCKED', 'Cut the feed again before swapping');
          this.play('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.4);
        }
      }
    }

    // technician patrols the roof rectangle
    if (this.tech) {
      const wp = WAYPOINTS[this.techIdx];
      const dx = wp.x - this.techX, dz = wp.z - this.techZ, d = Math.hypot(dx, dz);
      if (d < 0.6) this.techIdx = (this.techIdx + 1) % WAYPOINTS.length;
      else {
        this.techX += (dx / d) * 2.2 * dt;
        this.techZ += (dz / d) * 2.2 * dt;
        this.tech.object.rotation.y = Math.atan2(dx, dz);
      }
      this.tech.object.position.set(this.techX, this.roofY, this.techZ);
      if (camDistSq < 150 * 150) this.tech.update(dt);
    }
    this.catchCheck();

    // slipped off the roof before escaping
    if (this.phase !== 'escape' && p.y < this.roofY - 4) { this.finish(false, 'You slipped off the roof'); return; }

    const t = this.target();
    this.blip.x = t.x; this.blip.z = t.z; this.blip.color = t.color;
    this.game.frameBlips.push(this.blip);
    this.ring.set(t.x, t.y + 0.15, t.z, 2.6);
    this.ring.setColor(t.color === '#3dff7a' ? 0x3dff7a : 0xff8c1a);
    this.ring.setVisible(true);

    if (this.phase === 'escape' && p.y < this.roofY - 4) {
      // down on the street: pay once the player gets clear
      if (Math.hypot(p.x - CX, p.z - CZ) > 45) { this.finish(true, ''); return; }
      this.setHud(`ESCAPING - ${Math.ceil(this.timeLeft)} s - get 45 m clear`);
      return;
    }
    if (onFoot && Math.hypot(p.x - t.x, p.z - t.z) < t.r + 1 && Math.abs(p.y - t.y) < 2.5) {
      inter?.offer({
        id: `satellite-dish-${this.phase}`, x: t.x, y: t.y + 1, z: t.z, r: t.r, priority: 8, hold: HOLD_S,
        label: t.label,
        act: () => { if (this.phase === 'climb' || this.phase === 'cut') this.cutFeed(); else if (this.phase === 'swap') this.swapDecoder(); else if (this.phase === 'escape') this.climbDown(); },
      });
    }
    const secs = Math.ceil(Math.max(0, this.timeLeft));
    const phaseName = this.phase === 'climb' ? 'CLIMB TO DISH' : this.phase === 'cut' ? 'CUT THE FEED' : this.phase === 'swap' ? `SWAP DECODER - RE-LOCKS IN ${Math.max(0, Math.ceil(this.cutLeft))} s` : 'ESCAPE WITH THE DECODER';
    this.setHud(`DISH HEIST ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} - ${phaseName}${this.tech ? ' - TECHNICIAN ON THE ROOF' : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.phase = 'idle';
    if (this.tech?.object.parent) this.tech.object.parent.remove(this.tech.object);
    this.tech = null;
    this.ring.remove();
    this.restRing?.remove();
    this.hud?.remove();
    this.clearCols();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    if (this.dishMat) this.dishMat.dispose();
    if (this.glassMat) this.glassMat.dispose();
    this.glassMat = null;
    this.dishMat = null; this.dishMesh = null;
    delete (this.game as any).satelliteDishHeist;
  }
}
