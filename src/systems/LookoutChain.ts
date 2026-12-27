/**
 * S1005 Lookout Chain - eyes on every roof, heat on a string.
 * Night hours (19:00-02:00) a lookout boss pays for roof spotting around
 * (-220,-204). Start on foot, then work 4 blipped roofs in order: hold to spot
 * the cop car parked on the street below each roof for 1.5 s. Every spot
 * clears 0.5 star (wanted.addHeat(-50)) and pays PAY.petty (+25% while
 * wanted); finishing all 4 in 4 minutes pays PAY.gig. A rival lookout ped
 * climbs one roof per minute - get within 3 m of him and you lose 10 s.
 * Perf: 4 shared rings + 1 beam, at most 1 cop car, 1 ped, 1 blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';

const CX = -220, CZ = -204;
const NEAR = 400;
const CHAIN_S = 240;
const HOLD_S = 1.5;
const RIVAL_EVERY_S = 60;
const RIVAL_CATCH_M = 3;
const RIVAL_COST_S = 10;
const START_RANGE = 30;

interface Spot { x: number; z: number; y: number; roofY: number; label: string }
interface WantedLike { level: number; addHeat(h: number): void }

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class LookoutChain implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private rings: InstHandle[] = [];
  private beam!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private spots: Spot[] = [];
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private rivalT = 0;
  private rivalIdx = -1;
  private rival: CharacterModel | null = null;
  private cop: Vehicle | null = null;
  private pollAcc = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).lookoutChain = this;
    this.group.name = 'lookout-chain';
    this.game.gfx.scene.add(this.group);
    this.buildSpots();
    this.buildRoofs();
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.4, sy: 12, sz: 1.4, color: 0xffd23f, owner: this.group, visible: false });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 15px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.hud.style.display = 'none';
      game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endChain(false); });
  }

  private wanted(): WantedLike | undefined {
    try { return this.game.wanted as unknown as WantedLike | undefined; } catch { return undefined; }
  }

  private groundY(x: number, z: number): number {
    try { const y = (this.game as any).city?.heightAt?.(x, z); if (Number.isFinite(y)) return Math.max(0, y); } catch { /* flat fallback */ }
    return 0;
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 19 || h < 2;
  }

  private buildSpots(): void {
    const defs: [number, number, number, string][] = [
      [-220, -204, 10, 'Canal roof'],
      [-195, -215, 12, 'Dock roof'],
      [-229, -181, 9, 'Market roof'],
      [-207, -179, 11, 'Wharf roof'],
    ];
    this.spots = defs.map(([x, z, lift, label]) => {
      const y = this.groundY(x, z);
      return { x, z, y, roofY: y + lift, label };
    });
    this.rings = this.spots.map((s) => inst.add('ring', {
      x: s.x, y: s.y + 0.06, z: s.z, scale: 3, color: 0x39e6ff, owner: this.group,
    }));
  }

  private buildRoofs(): void {
    // One merged mesh: roof slabs, parapets, lookout huts and antenna poles.
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, color: number) => {
      const g = coloured(new THREE.BoxGeometry(w, h, d).toNonIndexed(), color);
      g.translate(x, y, z);
      parts.push(g);
    };
    for (const s of this.spots) {
      const ry = s.roofY;
      add(11, 0.8, 11, s.x, ry - 0.4, s.z, 0x3a424c);              // slab
      add(11, 0.9, 0.5, s.x, ry + 0.45, s.z - 5.25, 0x59636d);      // parapets
      add(11, 0.9, 0.5, s.x, ry + 0.45, s.z + 5.25, 0x59636d);
      add(0.5, 0.9, 11, s.x - 5.25, ry + 0.45, s.z, 0x59636d);
      add(0.5, 0.9, 11, s.x + 5.25, ry + 0.45, s.z, 0x59636d);
      add(2.4, 2.1, 2.0, s.x - 3, ry + 1.05, s.z - 3, 0x274b38);    // lookout hut
      add(0.25, 4.2, 0.25, s.x + 3.5, ry + 2.1, s.z + 3.5, 0x8a929c); // antenna
      add(1.6, 0.15, 1.6, s.x, ry + 0.08, s.z, 0xffd23f);          // roof mark
    }
    // Street-level spotting pads under each roof (where the cop car parks).
    // Centred on the roof itself: every spot is >= 16 m from a street centre
    // line, so the pad never stands in a driving lane.
    for (const s of this.spots) {
      add(4.5, 0.12, 2.4, s.x, s.y + 0.06, s.z, 0x2c343c);
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.name = 'lookout-chain-roofs';
    this.group.add(mesh);
  }

  private startChain(): void {
    if (this.active || this.game.dead || this.game.player.vehicle || !this.inHours()) return;
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > START_RANGE * START_RANGE) return;
    this.active = true;
    this.idx = 0;
    this.timeLeft = CHAIN_S;
    this.rivalT = RIVAL_EVERY_S;
    this.rivalIdx = -1;
    this.game.bus.emit('mission', { kind: 'start', id: 'lookout-chain', text: `Lookout chain - 4 roofs, ${CHAIN_S} seconds` });
    this.game.hud.toast('LOOKOUT CHAIN', 'Spot the cop car below each roof - hold the prompt');
    this.syncMarkers();
    this.spawnCop();
    this.sound(0.5);
  }

  private spawnCop(): void {
    this.removeCop();
    const s = this.spots[this.idx];
    if (!s) return;
    const kind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
    const v = this.game.spawnVehicle(kind, new THREE.Vector3(s.x, s.y + 0.9, s.z), Math.PI / 2);
    v.input.handbrake = true;
    this.cop = v;
  }

  private removeCop(): void {
    if (this.cop && !this.cop.destroyed && this.game.player.vehicle !== this.cop) {
      try { this.game.removeVehicle(this.cop); } catch { /* already gone */ }
    }
    this.cop = null;
  }

  private spotRoof(): void {
    if (!this.active) return;
    const s = this.spots[this.idx];
    const wasWanted = (this.wanted()?.level ?? 0) > 0;
    const w = this.wanted();
    if (w) { try { w.addHeat(-50); } catch { /* wanted optional */ } }
    const pay = wasWanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'lookout spot' });
    this.game.hud.toast('SPOTTED', `${s.label} - heat down 0.5 star, +${pay} dollars${wasWanted ? ' (wanted bonus)' : ''}`);
    this.removeCop();
    this.rings[this.idx]?.setColor(0x3cdc5a);
    this.sound(0.55);
    this.idx++;
    if (this.idx >= this.spots.length) { this.finishChain(); return; }
    this.syncMarkers();
    this.spawnCop();
  }

  private finishChain(): void {
    this.active = false;
    this.removeRival();
    this.removeCop();
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'lookout chain complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'lookout-chain' });
    this.game.hud.toast('CHAIN COMPLETE', `All 4 roofs spotted - ${PAY.gig} dollars`);
    this.resetRings();
    this.setHud('');
  }

  private endChain(ok: boolean): void {
    if (!this.active) return;
    this.active = false;
    this.removeRival();
    this.removeCop();
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'lookout-chain' });
      this.game.hud.toast('CHAIN BROKEN', 'Out of time - the lookouts went dark');
    }
    this.resetRings();
    this.setHud('');
  }

  private resetRings(): void {
    for (const r of this.rings) { r.setColor(0x39e6ff); r.setVisible(true); }
    this.beam.setVisible(false);
  }

  private syncMarkers(): void {
    const s = this.spots[this.idx];
    if (!s) { this.resetRings(); return; }
    this.rings.forEach((r, i) => {
      r.setVisible(i === this.idx);
      if (i === this.idx) { r.set(s.x, s.y + 0.06, s.z, 3); r.setColor(0xffd23f); }
    });
    this.beam.setTRS(s.x, s.y, s.z, 1.4, s.roofY - s.y, 1.4);
    this.beam.setColor(0xffd23f);
    this.beam.setVisible(true);
    this.blip.x = s.x; this.blip.z = s.z;
  }

  private spawnRival(): void {
    this.removeRival();
    this.rivalIdx = (this.rivalIdx + 1) % this.spots.length;
    const s = this.spots[this.rivalIdx];
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('gang', false, () => 0.3));
    m.object.position.set(s.x + 2, s.roofY, s.z + 2);
    m.object.rotation.y = Math.atan2(s.x - (s.x + 2), s.z - (s.z + 2));
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* model busy */ } }).catch(() => {});
    this.group.add(m.object);
    this.rival = m;
    this.game.hud.toast('RIVAL ON THE ROOF', `${s.label} - keep him at bay`);
    this.sound(0.4);
  }

  private removeRival(): void {
    if (this.rival) { this.group.remove(this.rival.object); this.rival = null; }
  }

  private sound(vol: number): void {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: vol });
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      spot: this.idx + 1,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      rival: this.rivalIdx,
      hours: this.inHours(),
    };
  }

  update(dt: number): void {
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    if (far && !this.active) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const p = this.game.player.position;
    if (this.active && (this.game.player.vehicle || this.game.dead)) { this.endChain(false); return; }

    // 1 Hz clocks: chain countdown and the rival climbing one roof a minute.
    this.pollAcc += dt;
    if (this.pollAcc >= 1) {
      this.pollAcc = 0;
      if (this.active) {
        this.timeLeft -= 1;
        if (this.timeLeft <= 0) { this.endChain(false); return; }
        this.rivalT -= 1;
        if (this.rivalT <= 0) { this.rivalT = RIVAL_EVERY_S; this.spawnRival(); }
      }
    }

    if (this.active) {
      const s = this.spots[this.idx];
      if (s) {
        this.blip.x = s.x; this.blip.z = s.z;
        this.game.frameBlips.push(this.blip);
        const pulse = 3 + Math.sin(this.game.time * 4) * 0.4;
        this.rings[this.idx]?.set(s.x, s.y + 0.06, s.z, pulse);
        const interact = (this.game as any).interact;
        if (interact && typeof interact.offer === 'function' && !this.game.player.vehicle && !this.game.dead) {
          interact.offer({
            id: 'lookout-chain-spot', x: s.x, y: s.y + 1, z: s.z, r: 5, priority: 6, hold: HOLD_S,
            label: `Spot the cop car - ${s.label} (${this.idx + 1}/4)`,
            act: () => this.spotRoof(),
          });
        }
      }
      // Rival catch: within 3 m of his roof (XZ, same as the offers) costs 10 s.
      if (this.rival && this.rivalIdx >= 0) {
        const rs = this.spots[this.rivalIdx];
        if (rs && Math.hypot(p.x - rs.x, p.z - rs.z) < RIVAL_CATCH_M) {
          this.timeLeft = Math.max(1, this.timeLeft - RIVAL_COST_S);
          this.game.hud.toast('RIVAL CAUGHT YOU', `10 seconds lost - ${Math.ceil(this.timeLeft)}s left`);
          this.sound(0.7);
          this.spawnRival(); // he flees to the next roof
        } else if ((cam.x - rs.x) ** 2 + (cam.z - rs.z) ** 2 < 120 * 120) {
          this.rival.update(dt);
        }
      }
      const left = Math.max(0, Math.ceil(this.timeLeft));
      this.setHud(`LOOKOUT ${this.idx + 1}/4 - ${s?.label ?? ''} - spot the cop car below - ${left}s left`);
      return;
    }

    // Idle: invite when near, on foot and in hours; otherwise just say hours.
    const nearStart = (p.x - CX) ** 2 + (p.z - CZ) ** 2 <= START_RANGE * START_RANGE;
    if (nearStart && !this.game.player.vehicle && !this.game.dead) {
      if (this.inHours()) {
        const interact = (this.game as any).interact;
        if (interact && typeof interact.offer === 'function') {
          interact.offer({
            id: 'lookout-chain-start', x: CX, y: this.groundY(CX, CZ) + 1, z: CZ, r: 5, priority: 5,
            label: `Lookout chain - 4 roofs, ${CHAIN_S} s, ${PAY.gig} dollars`,
            act: () => this.startChain(),
          });
        }
        this.setHud('LOOKOUT CHAIN - 4 roofs, 4 minutes, heat down with every spot');
      } else {
        this.setHud('LOOKOUT CHAIN - on at 19:00 to 02:00');
      }
    } else {
      this.setHud('');
    }
  }

  dispose(): void {
    this.disposed = true;
    this.active = false;
    this.removeRival();
    this.removeCop();
    this.rings.forEach((r) => r.remove());
    this.rings.length = 0;
    this.beam?.remove();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).lookoutChain;
  }
}
