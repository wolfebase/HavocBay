/**
 * S95 — The Kelp Cellar: an underwater restaurant, nobody expected this.
 * A 16 x 10 m glass-domed dining room on the seabed at (320, -12, 820),
 * 300 m off the beach. Entered by swimming through the surface hatch (the
 * on-foot swimmer hovers at the surface, so E at the hatch ring drops you
 * through the dome roof hatch; the submersible's dive controls are left
 * alone — surface first, then dive in). Inside: 4 tables under a 5 m glass
 * dome, a kelp curtain, a chef, 2 serving divers and 6 diners, instanced
 * coral / kelp outside the glass and a pearl oyster.
 * DO: E at a table for a 25 dollar tasting menu (+30 HP, 5 min air bonus
 * on the next dive); hold E for 4 s at the oyster for a 500 dollar pearl
 * (once per day); E at the chef's pass for a 3-minute dish shift plating
 * 6 dishes in order for 150-300 dollars. Daytime, clear water only
 * (08:00-20:00). Draws: dome kit, glass dome, coral/kelp, fish, diners,
 * hatch ring, one light. No CC0 assets: fully procedural (fallback-free).
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { Player } from '../entities/Player';
import { DressKit, sharedDressMaterial } from './DressKit';
import { mergeGeos, tint } from './Materials';

const CX = 320, CZ = 820, SEA = -0.6;
const HW = 8, HD = 5, OPEN_FROM = 8, OPEN_TO = 20;
const TASTE = 25, PEARL = 500, SHIFT_TIME = 180, SHIFT_DISHES = 6;
const TABLES: [number, number][] = [[-4, -2.5], [4, -2.5], [-4, 2.5], [4, 2.5]];
const PASS = { x: CX, z: CZ - 4.2 };
const OYSTER = { x: CX + 6.8, z: CZ };
const HATCH = { x: CX, z: CZ };
const TASTE_CD = 30;
const DINER_COLS = [0xff4a5a, 0x22a8ff, 0xffd23f, 0x3ee06a, 0xff7a1a, 0xb478ff, 0xf2f0e8, 0x26c6d9, 0xff3aa8];
const COL_KELP = 0x2fa84f, COL_CORAL = 0xff7a4a, COL_SAND = 0x8a7a5c, COL_WOOD = 0x8a6238, COL_WOOD_D = 0x5a4020;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class RoomUnderwaterRestaurant implements System {
  private group = new THREE.Group();
  private dome!: THREE.Mesh;
  private hatchRing!: THREE.Mesh;
  private light!: THREE.PointLight;
  private coral!: THREE.InstancedMesh;
  private kelp!: THREE.InstancedMesh;
  private fish!: THREE.InstancedMesh;
  private people!: THREE.InstancedMesh;
  private hint: HTMLDivElement;
  private fy = -12;
  private t = 0;
  private inside = false;
  private ix = CX; private iz = CZ; private facing = Math.PI;
  private tasteCd = 0;
  private airBonusUntil = 0;
  private oysterProg = 0;
  private shifting = false;
  private shiftLeft = 0; private shiftDish = 0; private dishProg = 0;
  private kelpX = new Float32Array(60); private kelpZ = new Float32Array(60);
  private kelpY = new Float32Array(60); private kelpH = new Float32Array(60); private kelpPh = new Float32Array(60);
  private fishR = new Float32Array(18); private fishA = new Float32Array(18); private fishY = new Float32Array(18); private fishSp = new Float32Array(18);
  private pSpots: { x: number; z: number; yaw: number; phase: number; kind: number }[] = [];
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();
  private visible = false;
  private lastHint = '';

  constructor(private game: Game) {
    (game as any).kelpcellar = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.fy = THREE.MathUtils.clamp(y + 0.4, -13, -11); } catch { /* seabed fallback */ }
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#bff3ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.buildKit();
    this.buildLife();
    this.game.gfx.scene.add(this.group);
  }

  debug() {
    return {
      active: this.inside || this.shifting, visible: this.visible, diners: this.pSpots.length,
      seated: this.inside ? 1 : 0, inside: this.inside, shifting: this.shifting,
      dish: this.shiftDish, fy: +this.fy.toFixed(1), open: this.open(),
      airBonus: Math.max(0, Math.ceil(this.airBonusUntil - this.game.time)),
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private open() {
    const tod = this.game.gfx.timeOfDay;
    const wx = (this.game as any).weather?.name as string | undefined;
    return tod >= OPEN_FROM && tod < OPEN_TO && wx !== 'rain' && wx !== 'storm';
  }

  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.9));
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }

  private buildKit() {
    const k = new DressKit(256);
    const fy = this.fy;
    // seabed apron + checker floor
    k.box(CX, fy - 0.5, CZ, 22, 0.5, 16, COL_SAND);
    for (let i = 0; i < 16; i++) for (let j = 0; j < 10; j++)
      k.box(this.X(-HW + 0.5 + i), fy, this.Z(-HD + 0.5 + j), 1, 0.06, 1, (i + j) % 2 ? 0x3a5a52 : 0x456a5e, 0, 0.25);
    this.solid(CX, fy - 0.4, CZ, HW, 0.4, HD);
    // perimeter walls (low, the glass dome is the roof) + hatch shaft
    for (const [u, v, w, d] of [[0, -HD, 16, 0.3], [0, HD, 16, 0.3], [-HW, 0, 0.3, 10], [HW, 0, 0.3, 10]] as [number, number, number, number][]) {
      k.box(this.X(u), fy, this.Z(v), w, 2.4, d, 0x2e4a44);
      k.box(this.X(u), fy + 2.4, this.Z(v), w, 0.15, d + 0.1, 0xc99a3f, 0, 0.6);
      this.solid(this.X(u), fy, this.Z(v), Math.max(w, 0.2) / 2, 1.2, Math.max(d, 0.2) / 2);
    }
    // chef's pass (north wall): counter, dishes, hanging lamps
    k.box(this.X(0), fy, this.Z(-4.1), 7, 1.0, 0.8, COL_WOOD);
    k.box(this.X(0), fy + 1.0, this.Z(-4.1), 7.4, 0.07, 1.0, 0xe8ddc8, 0, 0.3);
    for (let i = 0; i < 6; i++) k.lump(this.X(-2.8 + i * 1.12), fy + 1.06, this.Z(-4.1), 0.28, 0.05, 0.28, [0xffd23f, 0x3ee06a, 0xff7a1a, 0x9fe8ff][i % 4], i * 0.4, 0.4);
    this.solid(PASS.x, fy, PASS.z, 3.5, 0.5, 0.45);
    for (const u of [-2.4, 0, 2.4]) { k.prism(this.X(u), fy + 2.4, this.Z(-4.1), 0.14, 0.6, 0x14181e, 6); k.lump(this.X(u), fy + 3.0, this.Z(-4.1), 0.12, 0.12, 0.12, 0xffe9a0, 0, 1.8); }
    // oyster tank (east wall): glass box, sand, glowing shell
    k.box(this.X(6.8), fy, this.Z(0), 1.8, 0.8, 2.2, 0x6a7a84);
    k.box(this.X(6.8), fy + 0.8, this.Z(0), 1.9, 0.06, 2.3, 0x9fd8ff, 0, 0.9);
    k.lump(this.X(6.8), fy + 0.86, this.Z(0), 0.45, 0.22, 0.4, 0xf2e8d8, 0, 1.4);
    this.solid(OYSTER.x, fy, OYSTER.z, 0.9, 0.4, 1.1);
    // 4 tables: round top, leg, plate, 2 stools
    for (const [u, v] of TABLES) {
      k.prism(this.X(u), fy, this.Z(v), 0.55, 0.75, COL_WOOD_D, 10);
      k.prism(this.X(u), fy + 0.75, this.Z(v), 0.75, 0.06, 0xfff2d8, 10);
      k.lump(this.X(u), fy + 0.82, this.Z(v), 0.22, 0.04, 0.22, 0xffd23f, 0, 0.5);
      this.solid(this.X(u), fy, this.Z(v), 0.55, 0.38, 0.55);
      for (const s of [-1, 1]) { k.prism(this.X(u + s * 1.15), fy, this.Z(v), 0.2, 0.5, 0xc99a3f, 8); k.lump(this.X(u + s * 1.15), fy + 0.5, this.Z(v), 0.3, 0.07, 0.3, 0x2a3a34); }
    }
    // kelp curtain along the west wall: hanging green strands
    for (let i = 0; i < 8; i++) {
      k.box(this.X(-7.7), fy + 2.35, this.Z(-4.2 + i * 1.2), 0.12, 2.3, 0.12, COL_KELP);
      k.lump(this.X(-7.7), fy + 1.1, this.Z(-4.2 + i * 1.2), 0.16, 0.7, 0.16, 0x35b84f, i * 0.5);
    }
    // hatch shaft from the dome roof down to the floor centre
    k.prism(CX, fy, CZ, 0.9, 5.0, 0x39434e, 12);
    k.prism(CX, fy + 5.0, CZ, 1.15, 0.35, 0xc9d2da, 12);
    // dome rim + string of warm bulbs around it
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * Math.PI * 2;
      k.lump(CX + Math.cos(a) * 8.15, fy + 0.25, CZ + Math.sin(a) * 8.15, 0.1, 0.1, 0.1, 0xffe9a0, 0, 1.7);
    }
    k.flush(this.group, 'kelp-cellar', sharedDressMaterial(), 600, false);
    // glass dome
    this.dome = new THREE.Mesh(
      new THREE.SphereGeometry(8.2, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2),
      mats.std({ color: 0x9fd8e8, transparent: true, opacity: 0.16, roughness: 0.08, metalness: 0.4, side: THREE.DoubleSide, depthWrite: false }),
    );
    this.dome.position.set(CX, fy, CZ); this.dome.name = 'kelp-cellar-dome'; this.dome.renderOrder = 3;
    this.group.add(this.dome);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(8.2, 0.18, 8, 32).rotateX(Math.PI / 2),
      mats.std({ color: 0xc99a3f, emissive: 0x664400, emissiveIntensity: 0.6, roughness: 0.4, metalness: 0.6 }));
    rim.position.set(CX, fy + 0.15, CZ); rim.name = 'kelp-cellar-rim';
    this.group.add(rim);
    // warm dome light (one pooled light, adopted by LightBudget)
    this.light = new THREE.PointLight(0xffd9a0, 1.1, 20, 1.6);
    this.light.position.set(CX, fy + 3.2, CZ);
    this.group.add(this.light);
    // surface hatch ring: pulsing beacon you dive in through
    this.hatchRing = new THREE.Mesh(new THREE.RingGeometry(2.6, 3.1, 36).rotateX(-Math.PI / 2),
      mats.basic({ color: 0x57e6ff, transparent: true, opacity: 0.7, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.hatchRing.position.set(CX, SEA + 0.15, CZ); this.hatchRing.name = 'kelp-cellar-hatch';
    this.group.add(this.hatchRing);
    // people: chef, 2 divers, 6 diners
    const spots: [number, number, number, number][] = [
      [0, -3.4, Math.PI, 0], [-1.2, 1.8, 2.4, 1], [1.2, -1.8, -2.4, 1],
      [-5.15, -2.5, Math.PI / 2, 2], [-2.85, -2.5, -Math.PI / 2, 2], [-5.15, 2.5, Math.PI / 2, 2],
      [-2.85, 2.5, -Math.PI / 2, 2], [5.15, -2.5, Math.PI / 2, 2], [2.85, -2.5, -Math.PI / 2, 2],
    ];
    for (const [u, v, yaw, kind] of spots) this.pSpots.push({ x: this.X(u), z: this.Z(v), yaw, phase: this.pSpots.length * 1.37, kind });
    const body = new THREE.CylinderGeometry(0.22, 0.3, 1.35, 8);
    const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 0.9, 0);
    this.people = new THREE.InstancedMesh(mergeGeos([tint(body, 0xffffff), tint(head, 0xf0c8a0)], true),
      mats.std({ vertexColors: true, roughness: 0.75 }), spots.length);
    this.people.name = 'kelp-cellar-people'; this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    spots.forEach((_, i) => this.people.setColorAt(i, this.col.setHex(DINER_COLS[i % DINER_COLS.length])));
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    this.group.add(this.people);
  }

  private buildLife() {
    const rng = mulberry32(95);
    // kelp: swaying cones around the dome; coral: bright lumps mixed in by colour
    const geo = new THREE.ConeGeometry(0.42, 2.6, 6).translate(0, 1.3, 0);
    this.kelp = new THREE.InstancedMesh(geo, mats.std({ roughness: 0.8 }), 60);
    this.kelp.name = 'kelp-coral'; this.kelp.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 60; i++) {
      const a = rng() * Math.PI * 2, r = 10.5 + rng() * 13;
      this.kelpX[i] = CX + Math.cos(a) * r; this.kelpZ[i] = CZ + Math.sin(a) * r;
      try { const y = this.game.city.heightAt(this.kelpX[i], this.kelpZ[i]); this.kelpY[i] = Number.isFinite(y) ? y + 0.1 : this.fy - 0.4; } catch { this.kelpY[i] = this.fy - 0.4; }
      this.kelpH[i] = 0.7 + rng() * 1.5; this.kelpPh[i] = rng() * 6.28;
      this.kelp.setColorAt(i, rng() < 0.35 ? this.col.setHex(COL_CORAL) : this.col.setHSL(0.32 + rng() * 0.08, 0.65, 0.3));
    }
    if (this.kelp.instanceColor) this.kelp.instanceColor.needsUpdate = true;
    this.group.add(this.kelp);
    // coral clusters: low-poly lumps on the seabed
    this.coral = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.7, 0), mats.std({ roughness: 0.9 }), 40);
    this.coral.name = 'kelp-coral-lumps';
    for (let i = 0; i < 40; i++) {
      const a = rng() * Math.PI * 2, r = 11 + rng() * 12;
      let y = this.fy - 0.3;
      try { const gy = this.game.city.heightAt(CX + Math.cos(a) * r, CZ + Math.sin(a) * r); if (Number.isFinite(gy)) y = gy + 0.35; } catch { /* keep fallback */ }
      this.dummy.position.set(CX + Math.cos(a) * r, y, CZ + Math.sin(a) * r);
      this.dummy.rotation.set(rng(), rng() * 6.28, rng());
      this.dummy.scale.setScalar(0.6 + rng() * 1.1); this.dummy.updateMatrix();
      this.coral.setMatrixAt(i, this.dummy.matrix);
      this.coral.setColorAt(i, this.col.setHSL(rng() < 0.5 ? 0.02 + rng() * 0.1 : 0.5 + rng() * 0.15, 0.8, 0.55));
    }
    if (this.coral.instanceColor) this.coral.instanceColor.needsUpdate = true;
    this.group.add(this.coral);
    // fish schooling in rings around the dome
    this.fish = new THREE.InstancedMesh(new THREE.ConeGeometry(0.22, 0.9, 6).rotateX(Math.PI / 2),
      mats.std({ color: 0xffb84a, emissive: 0x664400, emissiveIntensity: 0.5, roughness: 0.5 }), 18);
    this.fish.name = 'kelp-fish'; this.fish.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 18; i++) {
      this.fishR[i] = 10 + rng() * 5; this.fishA[i] = rng() * Math.PI * 2;
      this.fishY[i] = this.fy + 1.2 + rng() * 3.2; this.fishSp[i] = (0.25 + rng() * 0.3) * (i % 2 ? -1 : 1);
    }
    this.group.add(this.fish);
  }

  private enter() {
    this.inside = true;
    this.ix = CX; this.iz = CZ; this.facing = Math.PI;
    this.game.player.frozen = true;
    this.game.player.velocity.set(0, 0, 0);
    (this.game as any).swimming && ((this.game as any).swimming.swimming = false);
    this.game.bus.emit('toast', { big: 'THE KELP CELLAR', small: 'Down through the hatch - dinner below the waves' });
  }

  private exit() {
    this.inside = false; this.shifting = false; this.oysterProg = 0;
    this.game.player.frozen = false;
    this.game.player.velocity.set(0, 0, 0);
    this.game.player.teleport(new THREE.Vector3(CX, SEA + 0.2, CZ + 8));
    this.game.bus.emit('toast', { big: 'BACK ABOVE WATER', small: 'The tide keeps the table set' });
  }

  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }
  private heal(n: number) { this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + n); }

  private tickLife() {
    for (let i = 0; i < 60; i++) {
      this.dummy.position.set(this.kelpX[i], this.kelpY[i], this.kelpZ[i]);
      this.dummy.rotation.set(0, this.kelpPh[i], Math.sin(this.t * 0.9 + this.kelpPh[i]) * 0.12);
      this.dummy.scale.set(1, this.kelpH[i], 1); this.dummy.updateMatrix();
      this.kelp.setMatrixAt(i, this.dummy.matrix);
    }
    this.kelp.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < 18; i++) {
      this.fishA[i] += this.fishSp[i] * 0.016;
      this.dummy.position.set(CX + Math.cos(this.fishA[i]) * this.fishR[i], this.fishY[i] + Math.sin(this.t * 1.3 + i) * 0.3, CZ + Math.sin(this.fishA[i]) * this.fishR[i]);
      this.dummy.rotation.set(0, -this.fishA[i] + (this.fishSp[i] > 0 ? Math.PI / 2 : -Math.PI / 2), 0);
      this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.fish.setMatrixAt(i, this.dummy.matrix);
    }
    this.fish.instanceMatrix.needsUpdate = true;
    if (this.open()) {
      this.people.visible = true;
      for (let i = 0; i < this.pSpots.length; i++) {
        const s = this.pSpots[i];
        this.dummy.position.set(s.x, this.fy + (s.kind === 2 ? 0.5 + Math.sin(this.t * 1.4 + s.phase) * 0.03 : Math.abs(Math.sin(this.t * 1.1 + s.phase)) * 0.05), s.z);
        this.dummy.rotation.set(0, s.yaw + Math.sin(this.t * 0.5 + s.phase) * 0.12, 0);
        this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
        this.people.setMatrixAt(i, this.dummy.matrix);
      }
      this.people.instanceMatrix.needsUpdate = true;
    } else this.people.visible = false;
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  update(dt: number) {
    if (dt <= 0) return;
    this.t += dt;
    const p = this.game.player.position;
    const nearSite = Math.hypot(p.x - CX, p.z - CZ) < 600;
    this.visible = nearSite || this.inside;
    this.group.visible = this.visible;
    if (this.visible) {
      const pulse = 1 + Math.sin(this.t * 2.4) * 0.12;
      this.hatchRing.scale.set(pulse, 1, pulse);
      this.light.intensity = this.open() ? 1.1 + Math.sin(this.t * 2.1) * 0.12 : 0.25;
      if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#57e6ff' });
      if (nearSite || this.inside) this.tickLife();
    }
    this.tasteCd -= dt;
    if (this.inside && (this.game as any).dead) { this.inside = false; this.shifting = false; this.game.player.frozen = false; }
    if (this.inside) {
      // manual movement: Swimming hovers at the surface, so walk the player
      // ourselves while frozen (same contract as the submersible)
      const inp = this.game.input;
      if (inp.down('KeyA')) this.facing += 2.2 * dt;
      if (inp.down('KeyD')) this.facing -= 2.2 * dt;
      const fwd = (inp.down('KeyW') ? 1 : 0) - (inp.down('KeyS') ? 1 : 0);
      if (fwd) {
        this.ix += Math.sin(this.facing) * fwd * 2.4 * dt;
        this.iz += Math.cos(this.facing) * fwd * 2.4 * dt;
        this.ix = THREE.MathUtils.clamp(this.ix, CX - 7.2, CX + 7.2);
        this.iz = THREE.MathUtils.clamp(this.iz, CZ - 4.2, CZ + 4.2);
      }
      this.game.player.body.setTranslation({ x: this.ix, y: this.fy + Player.HALF_H + Player.RADIUS, z: this.iz }, true);
      this.game.player.position.set(this.ix, this.fy, this.iz);
      this.game.player.velocity.set(0, 0, 0);
      this.game.player.facing = this.facing;
      this.updateInside(dt);
      return;
    }
    if (!nearSite) { this.setHint(''); return; }
    // surface entry: swimming (or wading) at the hatch ring
    if (!this.game.player.vehicle && p.y > SEA - 2.5 && Math.hypot(p.x - CX, p.z - CZ) < 4.5) {
      if (!this.open()) this.setHint(this.game.gfx.timeOfDay < OPEN_FROM || this.game.gfx.timeOfDay >= OPEN_TO ? 'KELP CELLAR — OPEN 08:00-20:00' : 'KELP CELLAR — BAD WEATHER, CLEAR WATER ONLY');
      else {
        this.setHint('E — Dive through the hatch (The Kelp Cellar)');
        if (this.game.input.pressed('KeyE')) this.enter();
      }
      return;
    }
    this.setHint('');
  }

  private d(x: number, z: number) { return Math.hypot(this.ix - x, this.iz - z); }

  private updateInside(dt: number) {
    if (this.shifting) {
      this.shiftLeft -= dt;
      const away = this.d(PASS.x, PASS.z) > 3.2;
      if (away || this.shiftLeft <= 0 || !this.open()) {
        this.shifting = false; this.dishProg = 0;
        this.game.bus.emit('toast', { big: 'SHIFT OVER', small: `${this.shiftDish}/${SHIFT_DISHES} dishes plated - no pay` });
        this.setHint('');
        return;
      }
      if (this.game.input.down('KeyE')) {
        this.dishProg += dt;
        if (this.dishProg >= 1.2) {
          this.dishProg = 0; this.shiftDish++;
          this.game.bus.emit('toast', { big: `DISH ${this.shiftDish}/${SHIFT_DISHES}`, small: this.shiftDish >= SHIFT_DISHES ? 'Service complete!' : 'Plate the next one - hold E' });
          if (this.shiftDish >= SHIFT_DISHES) {
            this.shifting = false;
            const amount = 150 + Math.floor(Math.random() * 151);
            this.pay(amount, 'kelp cellar dish shift');
            this.game.bus.emit('toast', { big: 'SERVICE DONE', small: `${amount} dollars - the divers applaud` });
          }
        }
      } else this.dishProg = Math.max(0, this.dishProg - dt * 2);
      this.setHint(`DISH SHIFT  ${Math.ceil(this.shiftLeft)} s  ·  dish ${Math.min(this.shiftDish + 1, SHIFT_DISHES)}/${SHIFT_DISHES} — hold E to plate (${Math.floor(this.dishProg * 100)}%)`);
      return;
    }
    if (!this.open()) { this.setHint('KELP CELLAR — CLOSED (08:00-20:00)'); return; }
    // hatch exit
    if (this.d(HATCH.x, HATCH.z) < 2.2) {
      this.setHint('E — Surface through the hatch');
      if (this.game.input.pressed('KeyE')) this.exit();
      return;
    }
    // chef's pass: dish shift
    if (this.d(PASS.x, PASS.z) < 2.6) {
      this.setHint('E — Dish shift (3 min, plate 6 dishes, 150-300 dollars)');
      if (this.game.input.pressed('KeyE')) {
        this.shifting = true; this.shiftLeft = SHIFT_TIME; this.shiftDish = 0; this.dishProg = 0;
        this.game.bus.emit('toast', { big: 'DISH SHIFT STARTED', small: 'Hold E at the pass to plate 6 dishes in order' });
      }
      return;
    }
    // pearl oyster: hold E for 4 s
    if (this.d(OYSTER.x, OYSTER.z) < 2.4) {
      if (this.game.input.down('KeyE')) this.oysterProg += dt; else this.oysterProg = Math.max(0, this.oysterProg - dt * 2);
      if (this.oysterProg >= 4) {
        this.oysterProg = 0;
        const today = new Date().toISOString().slice(0, 10);
        if (localStorage.getItem('havocbay-kelp-pearl') === today) this.game.bus.emit('toast', { big: 'ALREADY PEARLED', small: 'The oyster rests - one pearl a day' });
        else {
          localStorage.setItem('havocbay-kelp-pearl', today);
          this.pay(PEARL, 'kelp cellar pearl');
          this.game.bus.emit('toast', { big: 'PEARL FOUND!', small: `${PEARL} dollars - pried from the east tank` });
        }
      } else this.setHint(`HOLD E to pry the oyster — ${Math.min(100, Math.floor((this.oysterProg / 4) * 100))}% (stepping away resets)`);
      return;
    }
    // tasting menu at a table
    for (const [u, v] of TABLES) {
      if (this.d(this.X(u), this.Z(v)) < 2.2) {
        if (this.tasteCd > 0) this.setHint('TASTING — ON COOLDOWN');
        else {
          this.setHint(`E — Tasting menu · ${TASTE} dollars · +30 HP, air bonus`);
          if (this.game.input.pressed('KeyE')) {
            if (this.game.player.cash < TASTE) this.game.bus.emit('toast', { big: 'THE KELP CELLAR', small: `The tasting menu is ${TASTE} dollars` });
            else {
              this.pay(-TASTE, 'kelp cellar tasting');
              this.heal(30);
              this.airBonusUntil = this.game.time + 300;
              this.tasteCd = TASTE_CD;
              this.game.bus.emit('toast', { big: 'TASTING SERVED', small: '+30 HP - next dive carries 5 min extra air' });
            }
          }
        }
        return;
      }
    }
    this.setHint('');
  }
}
