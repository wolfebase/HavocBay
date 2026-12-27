/**
 * S796 [E3] Mod Shop Tyres and Armour - grip, health, proof.
 * A tyre & armour bay on the z=0 pavement at (280, -14), 14 m off the street. It extends
 * Bayside Customs (game.feature('ModShop'), read with ?. only): ModShop owns
 * the engine/brakes price tables and the persisted 'garage' mod state, so
 * this file never duplicates them - it reads the same userData.mods /
 * profile 'garage' state and applies the same x1.05 grip / x1.15 health
 * formulas through the same cloned-spec path.
 * Drive in, buy the next tier (tyres: PAY.petty then PAY.job; armour:
 * PAY.gig then PAY.score), then drive to 4 blipped corner stops in order
 * and hold 1 s to fit each. Nothing is paid until all 4 fit - finishing
 * pays PAY.job (double on a 20% show fit). A stop rolls faulty 30%: swap
 * it with a hold 1 s before the 12 s window ends or the tier fails and
 * the price is refunded.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 280, CZ = -14;
const NEAR = 300;
const MAX_TIER = 2;
const FAULTY_P = 0.30;
const SHOW_P = 0.20;
const FAULT_WINDOW = 12;
const JOB_RANGE = 45;

const STOPS = [
  { name: 'Front-left', x: CX - 4.5, z: CZ - 4.5 },
  { name: 'Front-right', x: CX + 4.5, z: CZ - 4.5 },
  { name: 'Rear-left', x: CX - 4.5, z: CZ + 4.5 },
  { name: 'Rear-right', x: CX + 4.5, z: CZ + 4.5 },
];

type Kind = 'tyres' | 'armour';
interface ModState { engine: number; brakes: number; tyres: number; armour: number; glow: number; tint: number; plate: string; }
interface Job {
  vehicle: Vehicle; kind: Kind; level: number; price: number;
  stop: number; faulty: boolean[]; show: boolean; faultT: number;
}

function emptyMods(): ModState { return { engine: 0, brakes: 0, tyres: 0, armour: 0, glow: -1, tint: 0, plate: '' }; }

export class ModShopTyresArmour implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private blip = { x: CX, z: CZ, color: '#22d3ee', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private job: Job | null = null;
  private disposed = false;
  private modShopSeen = false;

  constructor(private game: Game) {
    (game as any).modShopTyresArmour = this;
    this.group.name = 'modshop-tyres-armour';
    this.game.gfx.scene.add(this.group);
    try { this.modShopSeen = !!this.game.feature('ModShop'); } catch { /* streamed out */ }
    this.buildBay();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0x22d3ee, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#7ff3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private buildBay(): void {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, color: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d);
      const c = new THREE.Color(color), n = g.attributes.position.count;
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      g.translate(x, y, z); parts.push(g);
    };
    add(11.4, 0.18, 11.4, 0x3a4046, CX, 0.09, CZ); // slab
    add(9.6, 0.1, 9.6, 0xd8b13a, CX, 0.22, CZ); // lift pad
    for (const [dx, dz] of [[-4.5, -4.5], [4.5, -4.5], [-4.5, 4.5], [4.5, 4.5]]) {
      add(0.5, 0.5, 0.5, 0x22d3ee, CX + dx, 0.45, CZ + dz); // corner jack pads
      add(0.22, 1.4, 0.22, 0x8a929a, CX + dx + 1.1, 0.7, CZ + dz); // post
    }
    add(10.6, 0.25, 0.25, 0x22d3ee, CX, 3.9, CZ - 5.5); // neon header
    add(10.6, 0.25, 0.25, 0x22d3ee, CX, 3.9, CZ + 5.5);
    add(0.25, 3.9, 0.25, 0x22d3ee, CX - 5.3, 1.95, CZ - 5.5);
    add(0.25, 3.9, 0.25, 0x22d3ee, CX + 5.3, 1.95, CZ - 5.5);
    add(2.2, 1.1, 1.4, 0x7a4a28, CX - 4, 0.55, CZ - 5.2); // tool cabinets
    add(2.2, 1.1, 1.4, 0x7a4a28, CX + 4, 0.55, CZ - 5.2);
    add(1.7, 0.55, 1.7, 0x151515, CX - 4, 0.28, CZ + 5.2); // tyre stacks
    add(1.7, 0.55, 1.7, 0x2a2a2a, CX - 4, 0.8, CZ + 5.2);
    add(1.7, 0.55, 1.7, 0x1a1a1a, CX + 4, 0.28, CZ + 5.2); // armour plates
    add(1.7, 0.55, 1.7, 0x3d4a52, CX + 4, 0.8, CZ + 5.2);
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  /** Same source ModShop.stateOf() uses: profile 'garage' first, then live userData. */
  private stateOf(v: Vehicle): ModState {
    const saved = (this.game as any).profile?.get('garage', v.kind, null) as ModState | null;
    if (saved && typeof saved.tyres === 'number') return { ...emptyMods(), ...saved };
    const live = v.userData.mods as ModState | undefined;
    return live ? { ...emptyMods(), ...live } : emptyMods();
  }

  private nextTier(v: Vehicle): { kind: Kind; level: number; price: number } | null {
    const s = this.stateOf(v);
    if (s.tyres < MAX_TIER) return { kind: 'tyres', level: s.tyres + 1, price: s.tyres === 0 ? PAY.petty : PAY.job };
    if (s.armour < MAX_TIER) return { kind: 'armour', level: s.armour + 1, price: s.armour === 0 ? PAY.gig : PAY.score };
    return null;
  }

  /** Apply a fitted tier with ModShop's formulas, preserving every other mod. */
  private applyTier(v: Vehicle, kind: Kind, level: number): void {
    const s = this.stateOf(v);
    if (kind === 'tyres') {
      s.tyres = level;
      if (!v.userData.modSpec) { v.userData.modSpec = { ...v.spec }; v.userData.baseGrip = v.spec.grip; v.spec = v.userData.modSpec; }
      v.spec.grip = v.userData.baseGrip * Math.pow(1.05, level);
    } else {
      const prev = s.armour; s.armour = level;
      const maxHp = 100 * Math.pow(1.15, level);
      (v as any).armourMax = maxHp;
      if (level > prev) v.health = Math.min(maxHp, Math.max(v.health, 0) * Math.pow(1.15, level - prev));
    }
    v.userData.mods = { ...s };
    (this.game as any).profile?.set('garage', v.kind, { ...s });
  }

  private startJob(v: Vehicle, kind: Kind, level: number, price: number): void {
    if (this.game.player.cash < price) { this.game.hud.toast('SHORT ON CASH', `need ${price} dollars`); return; }
    this.game.bus.emit('cash', { amount: -price, reason: 'modshop tyres/armour' });
    this.job = {
      vehicle: v, kind, level, price, stop: 0, show: Math.random() < SHOW_P,
      faulty: STOPS.map(() => Math.random() < FAULTY_P), faultT: 0,
    };
    this.game.bus.emit('mission', { kind: 'start', id: 'modshop-tyres-armour', text: `${kind === 'tyres' ? 'Tyres' : 'Armour'} L${level}: fit 4 stops` });
    this.game.hud.toast('FIT STARTED', `${kind === 'tyres' ? 'Tyres' : 'Armour'} L${level} - drive to the blip${this.job.show ? ' - SHOW FIT: double pay' : ''}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: v.position });
  }

  private failJob(reason: string): void {
    const j = this.job; if (!j) return;
    this.job = null;
    this.game.bus.emit('cash', { amount: j.price, reason: 'modshop fit refund' });
    this.game.bus.emit('mission', { kind: 'fail', id: 'modshop-tyres-armour' });
    this.game.hud.toast('FIT FAILED', `${reason} - ${j.price} dollars refunded`);
    this.setHud('');
  }

  private completeJob(): void {
    const j = this.job; if (!j) return;
    this.job = null;
    this.applyTier(j.vehicle, j.kind, j.level);
    const pay = j.show ? PAY.job * 2 : PAY.job;
    this.game.bus.emit('cash', { amount: pay, reason: 'modshop fit complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'modshop-tyres-armour' });
    const what = j.kind === 'tyres' ? `grip x${Math.pow(1.05, j.level).toFixed(3)}` : `health cap ${Math.round(100 * Math.pow(1.15, j.level))}`;
    this.game.hud.toast('FITTED', `${j.kind === 'tyres' ? 'Tyres' : 'Armour'} L${j.level} - ${what} - +${pay} dollars${j.show ? ' (SHOW FIT, double)' : ''}`);
    this.game.shake = Math.max(this.game.shake, 0.03);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: j.vehicle.position });
    this.setHud('');
  }

  private advanceStop(): void {
    const j = this.job; if (!j) return;
    j.stop++;
    if (j.stop >= STOPS.length) this.completeJob();
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number): void {
    const cam = this.game.gfx.camera.position;
    const nearCam = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = nearCam;
    if (!nearCam && !this.job) { this.setHud(''); return; }
    const p = this.game.player;
    const v = p.vehicle;
    if (this.job) {
      const j = this.job;
      if (!v || v !== j.vehicle || v.destroyed || !v.body.isValid()) { this.failJob('Vehicle lost'); return; }
      if ((v.position.x - CX) ** 2 + (v.position.z - CZ) ** 2 > JOB_RANGE * JOB_RANGE) { this.failJob('Left the bay'); return; }
      if (j.faulty[j.stop]) {
        j.faultT += dt;
        if (j.faultT > FAULT_WINDOW) { this.failJob('Faulty tyre left too long'); return; }
      }
      const s = STOPS[j.stop];
      this.blip.x = s.x; this.blip.z = s.z;
      this.blip.color = j.faulty[j.stop] ? '#ff4444' : '#22d3ee';
      this.game.frameBlips.push(this.blip);
      this.ring.set(s.x, 0.06, s.z, 3 + Math.sin(this.game.time * 4) * 0.3);
      this.ring.setColor(j.faulty[j.stop] ? 0xff4444 : 0x22d3ee);
      this.ring.setVisible(true);
      this.setHud(j.faulty[j.stop]
        ? `FAULTY TYRE - ${s.name} - swap it, ${Math.ceil(FAULT_WINDOW - j.faultT)}s left`
        : `Fit ${j.stop + 1}/4 - ${s.name} - hold to fit (${j.kind} L${j.level}${j.show ? ', SHOW FIT' : ''})`);
      const interact = (this.game as any).interact;
      if (interact && !(this.game as any).dead) interact.offer({
        id: 'modshop-ta-stop', x: s.x, y: 1, z: s.z, r: 6.5, priority: 7, hold: 1, vehicleOk: true,
        label: j.faulty[j.stop] ? `Swap faulty tyre - ${s.name}` : `Fit ${j.kind} - ${s.name} (${j.stop + 1}/4)`,
        act: () => { j.faultT = 0; this.advanceStop(); },
      });
      return;
    }
    this.ring.setVisible(false);
    if (!v || (this.game as any).dead) { this.setHud(''); return; }
    const d2 = (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2;
    if (d2 < 100 * 100) this.game.frameBlips.push(this.blip);
    const next = this.nextTier(v);
    const s = this.stateOf(v);
    this.setHud(next
      ? `Tyre & Armour Bay - tyres L${s.tyres}/${MAX_TIER} grip x${Math.pow(1.05, s.tyres).toFixed(2)} - armour L${s.armour}/${MAX_TIER} health x${Math.pow(1.15, s.armour).toFixed(2)} - next: ${next.kind} L${next.level} ${next.price} dollars`
      : `Tyre & Armour Bay - tyres and armour maxed for this bay`);
    if (!next || Math.abs(v.speed) * 3.6 >= 8) return;
    const interact = (this.game as any).interact;
    if (!interact) return;
    interact.offer({
      id: 'modshop-ta-buy', x: CX, y: 1, z: CZ, r: 12, priority: 5, vehicleOk: true,
      label: `Fit ${next.kind} L${next.level} - ${next.price} dollars, 4 stops`,
      act: () => this.startJob(v, next.kind, next.level, next.price),
    });
  }

  busy(): boolean { return this.job !== null; }

  debug() {
    const v = this.game.player?.vehicle;
    const s = v ? this.stateOf(v) : emptyMods();
    return {
      active: this.job !== null || this.group.visible, visible: this.group.visible,
      job: this.job ? { kind: this.job.kind, level: this.job.level, stop: this.job.stop, faulty: this.job.faulty[this.job.stop] ?? false, show: this.job.show } : null,
      tyres: s.tyres, armour: s.armour, modShop: this.modShopSeen, x: CX, z: CZ,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.job = null;
    this.ring.remove();
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).modShopTyresArmour;
  }
}
