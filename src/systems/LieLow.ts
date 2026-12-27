/**
 * W4 - Lie Low: alleys, garages and the lawyer on speed dial.
 * Standing still unseen in a hiding place (alley, under the Fortuna Bridge
 * deck, a walk-in venue, or the car park decks) makes the PursuitTiers
 * search timer run twice as fast. Plate-swap kiosks drop a star for cash,
 * and the lawyer at (0, -95) buys a star back for 1,500 dollars.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { alleys } from '../world/Alleys';
import { PAY } from './Bank';

const PLATE_COST = PAY.job * 2; // 240
const LAWYER_COST = 1500;
const LAWYER_CD_S = 600; // 10 real minutes
const CHECK_DT = 0.25;
const OFFER_RANGE = 40;
const UNIT_CLEAR_M = 120;

// Roadside spots (12.6 m off a road centre, on the sidewalk slab): Rust Docks / Midline.
const KIOSKS: readonly (readonly [number, number])[] = [
  [-315.4, -41], [-233.4, 55], [-151.4, -41], [-69.4, 41],
];
const LAWYER_POS = { x: 0, y: 0.18, z: -95 };

interface WantedUnitLike { car: { position: THREE.Vector3 }; sees: boolean }

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class LieLow implements System {
  /** 2 while lying low unseen, else 1. Mirrored onto pursuit.timerScale. */
  factor = 1;
  private game: Game;
  private group = new THREE.Group();
  private chip: HTMLElement | null = null;
  private chipShown = false;
  private checkT = 0;
  private stillT = 0;
  private hidden = false;
  private lawyerReadyAt = 0; // performance.now() ms
  private tmpM = new THREE.Matrix4();
  private tmpQ = new THREE.Quaternion();
  private tmpE = new THREE.Euler();
  private tmpV = new THREE.Vector3();
  private tmpS = new THREE.Vector3(1, 1, 1);

  constructor(game: Game) {
    this.game = game;
    (game as any).lieLow = this;
    this.buildKiosks();
    this.buildLawyerBooth();
    this.group.name = 'lie-low';
    this.game.gfx.scene.add(this.group);
    try {
      const d = document.createElement('div');
      d.id = 'lie-low-chip';
      d.style.cssText = 'position:fixed;left:50%;top:96px;transform:translateX(-50%);z-index:30;display:none;' +
        'font:700 13px/1.4 system-ui,sans-serif;letter-spacing:2px;color:#8ef2ff;text-shadow:0 1px 4px #000;' +
        'background:rgba(6,24,32,.65);border:1px solid rgba(57,230,255,.55);border-radius:999px;padding:5px 14px;pointer-events:none;';
      d.textContent = 'LYING LOW x2';
      document.body.appendChild(d);
      this.chip = d;
    } catch { this.chip = null; }
  }

  private buildKiosks(): void {
    const body = coloured(new THREE.BoxGeometry(0.8, 1.7, 0.55), 0x2b3a42);
    body.translate(0, 0.85, 0);
    const hood = coloured(new THREE.BoxGeometry(0.9, 0.24, 0.66), 0x1c262d);
    hood.translate(0, 1.82, 0);
    const screen = coloured(new THREE.BoxGeometry(0.5, 0.62, 0.06), 0x39e6ff);
    screen.translate(0, 1.15, 0.29);
    const strip = coloured(new THREE.BoxGeometry(0.9, 0.08, 0.66), 0xffd166);
    strip.translate(0, 1.68, 0);
    const merged = mergeGeometries([body, hood, screen, strip].map((p) => p.toNonIndexed()), false);
    if (!merged) return;
    const mesh = new THREE.InstancedMesh(merged, new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.5, metalness: 0.4, emissive: new THREE.Color(0x2a5560), emissiveIntensity: 0.35,
    }), KIOSKS.length);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.matrixAutoUpdate = false;
    mesh.name = 'lie-low-kiosks';
    for (let i = 0; i < KIOSKS.length; i++) {
      const [x, z] = KIOSKS[i];
      this.tmpE.set(0, Math.atan2(-x, -z), 0);
      this.tmpQ.setFromEuler(this.tmpE);
      this.tmpV.set(x, 0.18, z);
      this.tmpM.compose(this.tmpV, this.tmpQ, this.tmpS);
      mesh.setMatrixAt(i, this.tmpM);
    }
    mesh.instanceMatrix.needsUpdate = true;
    this.group.add(mesh);
  }

  private buildLawyerBooth(): void {
    const parts: THREE.BufferGeometry[] = [];
    const box = coloured(new THREE.BoxGeometry(1.1, 2.3, 1.1), 0x37424e);
    box.translate(0, 1.15, 0);
    parts.push(box);
    const glass = coloured(new THREE.BoxGeometry(0.8, 1.5, 0.06), 0xffd166);
    glass.translate(0, 1.3, 0.56);
    parts.push(glass);
    const roof = coloured(new THREE.BoxGeometry(1.3, 0.12, 1.3), 0x1c262d);
    roof.translate(0, 2.36, 0);
    parts.push(roof);
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.45, metalness: 0.4, emissive: new THREE.Color(0x554411), emissiveIntensity: 0.4,
    }));
    mesh.position.set(LAWYER_POS.x, LAWYER_POS.y, LAWYER_POS.z);
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.castShadow = false;
    mesh.name = 'lie-low-lawyer';
    this.group.add(mesh);
  }

  private wanted(): { level: number; units: WantedUnitLike[]; addHeat(h: number): void } | undefined {
    return (this.game as any).wanted;
  }

  private anySees(): boolean {
    const w = this.wanted();
    if (!w) return false;
    for (const u of w.units) if (u.sees) return true;
    return false;
  }

  private unitNear(m: number): boolean {
    const w = this.wanted();
    if (!w) return false;
    const pp = this.game.player.position;
    for (const u of w.units) {
      const dx = u.car.position.x - pp.x, dz = u.car.position.z - pp.z;
      if (dx * dx + dz * dz < m * m) return true;
    }
    return false;
  }

  private inAlley(x: number, z: number): boolean {
    const packed = alleys();
    let examined = 0;
    for (let i = 0; i + 4 < packed.length; i += 5) {
      const x0 = packed[i], z0 = packed[i + 1], x1 = packed[i + 2], z1 = packed[i + 3], w = packed[i + 4];
      const half = w / 2 + 0.5;
      if (x < Math.min(x0, x1) - half || x > Math.max(x0, x1) + half || z < Math.min(z0, z1) - half || z > Math.max(z0, z1) + half) continue;
      if (++examined > 40) break;
      const dx = x1 - x0, dz = z1 - z0;
      const len2 = dx * dx + dz * dz;
      let t = len2 > 0 ? ((x - x0) * dx + (z - z0) * dz) / len2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = x0 + dx * t, pz = z0 + dz * t;
      if ((x - px) * (x - px) + (z - pz) * (z - pz) <= half * half) return true;
    }
    return false;
  }

  private hidingPlace(x: number, y: number, z: number): boolean {
    // Under the Fortuna Bridge deck (x = -410, z 642..1718, deck ~15-18 m up).
    if (Math.abs(x + 410) <= 10 && z >= 642 && z <= 1718 && y < 12) return true;
    // Multi-storey car park: block (2, -2) centre (205, -123), half-extent 26 m, 4 decks to ~13.8 m.
    if (Math.abs(x - 205) <= 26 && Math.abs(z + 123) <= 26 && y <= 14) return true;
    const venues = (this.game as any).venues;
    if (venues) {
      if (venues.current) return true;
      if (typeof venues.venueAt === 'function' && venues.venueAt(x, y, z)) return true;
    }
    return this.inAlley(x, z);
  }

  private recalc(): void {
    const w = this.wanted();
    const p = this.game.player;
    if (!w || w.level <= 0 || this.anySees()) {
      this.hidden = false;
      this.factor = 1;
      return;
    }
    // Stillness: on foot moveSpeed < 0.5; in a car, |speed| < 0.5 with throttle 0 for 3 s.
    const v = p.vehicle;
    if (v) {
      if (Math.abs(v.speed) < 0.5 && v.input.throttle === 0) this.stillT += CHECK_DT;
      else this.stillT = 0;
    } else {
      this.stillT = p.moveSpeed < 0.5 ? 99 : 0;
    }
    const still = v ? this.stillT >= 3 : p.moveSpeed < 0.5;
    this.hidden = still && this.hidingPlace(p.position.x, p.position.y, p.position.z);
    this.factor = this.hidden ? 2 : 1;
  }

  private swapPlates(): void {
    const g = this.game, p = g.player, w = this.wanted();
    if (!p.vehicle) { g.hud.toast('PLATES', 'You need a car to swap plates'); return; }
    if (!w || w.level <= 0) { g.hud.toast('PLATES', 'No heat to shed'); return; }
    if (this.unitNear(UNIT_CLEAR_M)) { g.hud.toast('TOO HOT', 'A unit is within 120 m - wait'); return; }
    if (Math.floor(p.cash) < PLATE_COST) { g.hud.toast('PLATES', 'Needs $' + PLATE_COST); return; }
    g.bus.emit('cash', { amount: -PLATE_COST, reason: 'plate swap' });
    w.addHeat(-100);
    g.hud.toast('PLATES SWAPPED', 'One star gone - stay unseen');
  }

  private callLawyer(): void {
    const g = this.game, w = this.wanted();
    if (performance.now() < this.lawyerReadyAt) {
      g.hud.toast('LAWYER', 'Cooling off - ' + Math.ceil((this.lawyerReadyAt - performance.now()) / 1000) + ' s left');
      return;
    }
    if (!w || w.level <= 0) { g.hud.toast('LAWYER', 'No heat to talk away'); return; }
    if (Math.floor(g.player.cash) < LAWYER_COST) { g.hud.toast('LAWYER', 'Needs $' + LAWYER_COST); return; }
    g.bus.emit('cash', { amount: -LAWYER_COST, reason: 'lawyer' });
    w.addHeat(-100);
    this.lawyerReadyAt = performance.now() + LAWYER_CD_S * 1000;
    g.hud.toast('LAWYER CALLED', 'One star gone - 10 min cooldown');
  }

  update(dt: number): void {
    const pursuit = (this.game as any).pursuit;
    if (pursuit) pursuit.timerScale = this.factor;
    this.checkT -= dt;
    if (this.checkT <= 0) {
      this.checkT = CHECK_DT;
      this.recalc();
    }
    const show = this.factor === 2;
    if (show !== this.chipShown) {
      this.chipShown = show;
      if (this.chip) this.chip.style.display = show ? 'block' : 'none';
    }
    const interact = (this.game as any).interact;
    if (!interact || typeof interact.offer !== 'function') return;
    const pp = this.game.player.position;
    const w = this.wanted();
    if (w && w.level > 0) {
      for (let i = 0; i < KIOSKS.length; i++) {
        const [x, z] = KIOSKS[i];
        const dx = pp.x - x, dz = pp.z - z;
        if (dx * dx + dz * dz <= OFFER_RANGE * OFFER_RANGE) {
          interact.offer({ id: 'lie-low-plate' + i, x, y: 0.18, z, r: 2.2, vehicleOk: true,
            label: 'Swap plates - $' + PLATE_COST, priority: 2, act: () => this.swapPlates() });
        }
      }
    }
    const ldx = pp.x - LAWYER_POS.x, ldz = pp.z - LAWYER_POS.z;
    if (ldx * ldx + ldz * ldz <= OFFER_RANGE * OFFER_RANGE && (!w || w.level > 0)) {
      const ready = performance.now() >= this.lawyerReadyAt;
      interact.offer({ id: 'lie-low-lawyer', x: LAWYER_POS.x, y: LAWYER_POS.y, z: LAWYER_POS.z, r: 2.2,
        label: ready ? 'Call the lawyer - $' + LAWYER_COST + ' -1 star' : 'Lawyer cooling off',
        priority: 2, act: () => this.callLawyer() });
    }
  }

  debug(): { active: boolean; visible: boolean; factor: number; kiosks: number; cooldown: number } {
    const left = Math.max(0, Math.ceil((this.lawyerReadyAt - performance.now()) / 1000));
    return {
      active: this.factor === 2,
      visible: this.factor === 2,
      factor: this.factor,
      kiosks: KIOSKS.length,
      cooldown: left,
    };
  }
}
