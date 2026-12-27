/**
 * S914 - Fuel Truck Jackpot. At the fuel depot (280, -184, in the suburbs
 * park around 287,-205, so the pumps stand clear of the streets)
 * during 22:00-04:00, steal a
 * tanker (VEHICLE_SPECS has no 'tanker', so the 'truck' is dressed with a
 * tank barrel) and drive it through 3 blipped siphon points in order. Hold
 * the prompt 1.5 s at each to siphon a tank (PAY.petty each); all 3 pays
 * PAY.big within 4 minutes. Ramming the tanker over 18 m/s (speed lost in a
 * hit) triggers a jackpot burst: PAY.gig bonus but +100 heat.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

const CX = 280, CZ = -184;
const STOPS: readonly (readonly [number, number])[] = [[292, -176], [232, -176], [280, -230]]; // pavement of street z=-164, then the park south
const RUN_S = 240;
const HOLD_S = 1.5;
const SIPHON_R = 12;
const RAM_SPEED = 18;
const OPEN_H = 22, CLOSE_H = 4;
const NEAR = 320;
const COOLDOWN_S = 25;

export class FuelTruckJackpot implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private depotRing: InstHandle;
  private siphonRing: InstHandle;
  private flame: THREE.Mesh | null = null;
  private flameMat = mats.unique({ color: 0xff7722, emissive: 0xff6600, emissiveIntensity: 2.2 });
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private phase: 'idle' | 'running' = 'idle';
  private tanker: Vehicle | null = null;
  private parkedTruck: Vehicle | null = null;
  private orphan: Vehicle | null = null;
  private tankMeshes: THREE.Object3D[] = [];
  private stopIdx = 0;
  private siphoned = 0;
  private bursts = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private ramCd = 0;
  private burstT = 0;
  private blip: Blip = { x: STOPS[0][0], z: STOPS[0][1], color: '#ff7722', size: 10 };
  private disposed = false;

  constructor(private game: Game) {
    (game as any).fuelTruckJackpot = this;
    this.group.name = 'fuel-truck-jackpot';
    this.game.gfx.scene.add(this.group);
    this.buildDepot();
    this.spawnParkedTruck();
    this.depotRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0xff7722, owner: this.group });
    this.siphonRing = inst.add('ring', { x: STOPS[0][0], y: 0.06, z: STOPS[0][1], scale: 5, color: 0xffd23f, owner: this.group });
    this.siphonRing.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb27a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false); });
  }

  debug() {
    return {
      active: this.phase === 'running', visible: this.group.visible,
      phase: this.phase, stop: this.stopIdx, siphoned: this.siphoned, bursts: this.bursts,
      tanker: !!this.tanker, timeLeft: Math.round(this.timeLeft),
      tankerSpeed: this.tanker && !this.tanker.destroyed ? Math.round(Math.abs(this.tanker.speed)) : -1,
    };
  }

  busy() { return this.phase === 'running'; }

  private depotAnchor(): { x: number; z: number } {
    try {
      const d = this.game.feature<{ debug?: () => unknown }>('RoomBusDepot');
      if (d) return { x: CX, z: CZ };
    } catch { /* fallback spot */ }
    return { x: CX, z: CZ };
  }

  private buildDepot() {
    const parts: THREE.BufferGeometry[] = [];
    const mk = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(g);
    };
    for (const dx of [-5, -2.5, 0, 2.5, 5]) {
      mk(1.1, 1.3, 0.7, CX + dx, 0.65, CZ - 3.5);
      mk(0.9, 0.35, 0.9, CX + dx, 1.5, CZ - 3.5);
    }
    mk(3, 2.2, 2.4, CX - 9, 1.1, CZ + 4);
    mk(2.4, 1.6, 2, CX + 9, 0.8, CZ + 4);
    mk(0.3, 3, 0.3, CX - 9, 1.5, CZ + 5.2);
    mk(0.3, 3, 0.3, CX + 9, 1.5, CZ + 5.2);
    mk(2, 0.4, 0.4, CX - 9, 3.1, CZ + 5.2);
    mk(2, 0.4, 0.4, CX + 9, 3.1, CZ + 5.2);
    for (let i = 0; i < 5; i++) {
      const g = new THREE.CylinderGeometry(0.55, 0.55, 1.15, 10).toNonIndexed();
      g.translate(CX - 6 + i * 1.4, 0.58, CZ + 6); parts.push(g);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x4a3b30, roughness: 0.8, metalness: 0.35, emissive: 0x33200a, emissiveIntensity: 0.5 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    props.add(this.group, 'sign', { x: CX - 11, z: CZ + 2, text: 'FUEL', color: 0xff7722 });
  }

  private spawnParkedTruck() {
    const kind = 'truck' in VEHICLE_SPECS ? 'truck' : 'van';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 8, 0.9, CZ + 3), Math.PI / 2, 0xd84a12);
      if (!v) return;
      v.input.handbrake = true;
      const tank = new THREE.Mesh(new THREE.CylinderGeometry(1.05, 1.05, 4.4, 14).rotateX(Math.PI / 2), mats.std({ color: 0xb8bcc2, roughness: 0.35, metalness: 0.85 }));
      tank.position.set(0, 1.85, -0.4); tank.castShadow = false; v.mesh.add(tank);
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.45, 4.6), mats.std({ color: 0xff7722, roughness: 0.5, emissive: 0xcc4400, emissiveIntensity: 0.7 }));
      stripe.position.set(0, 1.1, -0.4); v.mesh.add(stripe);
      this.parkedTruck = v;
    } catch { /* parked truck is flavour only */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private startRun() {
    if (this.phase !== 'idle' || this.cooldown > 0) return;
    const kind = 'truck' in VEHICLE_SPECS ? 'truck' : 'van';
    try {
      const a = this.depotAnchor();
      this.tanker = this.game.spawnVehicle(kind, new THREE.Vector3(a.x + 4, 0.9, a.z + 2), Math.PI / 2, 0xd84a12);
      const tank = new THREE.Mesh(new THREE.CylinderGeometry(1.05, 1.05, 4.4, 14).rotateX(Math.PI / 2), mats.std({ color: 0xb8bcc2, roughness: 0.35, metalness: 0.85 }));
      tank.position.set(0, 1.85, -0.4); tank.castShadow = false; this.tanker.mesh.add(tank);
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.5, 10), mats.std({ color: 0x222222, roughness: 0.5, metalness: 0.6 }));
      cap.position.set(0.7, 2.85, -1.6); this.tanker.mesh.add(cap);
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.45, 4.6), mats.std({ color: 0xff7722, roughness: 0.5, emissive: 0xcc4400, emissiveIntensity: 0.7 }));
      stripe.position.set(0, 1.1, -0.4); this.tanker.mesh.add(stripe);
      this.tankMeshes = [tank, cap, stripe];
    } catch { this.tanker = null; return; }
    this.phase = 'running'; this.stopIdx = 0; this.siphoned = 0; this.bursts = 0;
    this.timeLeft = RUN_S; this.ramCd = 0; this.burstT = 0;
    this.game.hud.toast('TANKER STOLEN', 'Drive the tanker to the orange blips - hold 1.5s at each siphon point');
    this.game.bus.emit('mission', { kind: 'start', id: 'fuel-truck-jackpot', text: 'Siphon 3 tanks from the stolen tanker' });
    this.game.bus.emit('mission', { kind: 'objective', id: 'fuel-truck-jackpot', text: 'Drive the tanker to siphon point 1' });
    this.game.bus.emit('crime', { kind: 'fuel-tanker-theft', heat: 60, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private siphon() {
    if (this.phase !== 'running' || this.stopIdx >= STOPS.length) return;
    this.siphoned++;
    const [x, z] = STOPS[this.stopIdx];
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'fuel-siphon' });
    this.game.hud.toast(`TANK SIPHONED ${this.siphoned}/3`, `+${PAY.petty} dollars - ${this.siphoned === 3 ? 'jackpot complete' : 'next blip is lit'}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(x, 1, z) }); } catch { /* optional */ }
    this.stopIdx++;
    if (this.stopIdx >= STOPS.length) { this.endRun(true); return; }
    const [nx, nz] = STOPS[this.stopIdx];
    this.game.bus.emit('mission', { kind: 'objective', id: 'fuel-truck-jackpot', text: `Drive the tanker to siphon point ${this.stopIdx + 1}` });
  }

  private burst() {
    if (!this.tanker) return;
    this.bursts++;
    this.burstT = 0.9;
    const p = this.tanker.position;
    this.flameMat.emissiveIntensity = 3.2;
    this.game.shake = Math.max(this.game.shake, 0.35);
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'fuel-jackpot-burst' });
    this.game.bus.emit('crime', { kind: 'fuel-tanker-ram', heat: 100, position: p.clone() });
    try { this.game.wanted.addHeat(100); } catch { /* wanted not ready */ }
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_heavy_000.ogg', { volume: 0.7, position: new THREE.Vector3(p.x, 1, p.z) }); } catch { /* optional */ }
    this.game.hud.toast('JACKPOT BURST!', `+${PAY.gig} dollars - but the whole bay saw that, +1 star`);
  }

  private cleanupTanker() {
    const v = this.tanker;
    this.tanker = null;
    if (v && !v.destroyed && this.game.player.vehicle !== v && this.game.vehicles.includes(v)) {
      try { this.game.removeVehicle(v); } catch { /* gone */ }
    } else if (v) this.orphan = v;
    this.tankMeshes = [];
  }

  private endRun(win: boolean) {
    if (this.phase === 'idle') return;
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'fuel-truck-jackpot' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'fuel-truck-jackpot', text: `All 3 tanks siphoned - +${PAY.big} dollars` });
      this.game.hud.toast('FUEL JACKPOT BANKED', `+${PAY.big} dollars - 3 tanks siphoned${this.bursts ? `, ${this.bursts} burst${this.bursts === 1 ? '' : 's'}` : ''}`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'fuel-truck-jackpot', text: `Run ended with ${this.siphoned}/3 tanks siphoned` });
      this.game.hud.toast('JACKPOT LOST', `${this.siphoned} of 3 tanks siphoned before the tanker slipped away`);
    }
    this.cleanupTanker();
    this.phase = 'idle'; this.cooldown = COOLDOWN_S;
    this.siphonRing.setVisible(false);
    this.setHud('');
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const nearAnchor = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    if (this.phase === 'idle' && !nearAnchor) {
      this.group.visible = false; this.depotRing.setVisible(false); this.siphonRing.setVisible(false); this.setHud(''); return;
    }
    this.group.visible = true;
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= OPEN_H || hour < CLOSE_H;
    const p = this.game.player?.position;
    const interact = (this.game as any).interact;

    if (this.phase === 'idle') {
      if (this.cooldown > 0) this.cooldown -= dt;
      if (this.orphan && this.game.player.vehicle !== this.orphan && !this.orphan.destroyed && this.game.vehicles.includes(this.orphan)) {
        const o = this.orphan; this.orphan = null;
        try { this.game.removeVehicle(o); } catch { /* gone */ }
      }
      this.depotRing.setVisible(open && this.cooldown <= 0 && !!p && Math.hypot(p.x - CX, p.z - CZ) < 40);
      this.siphonRing.setVisible(false);
      if (p && open && this.cooldown <= 0 && Math.hypot(p.x - CX, p.z - CZ) < 7 && !this.game.dead) {
        interact?.offer({
          id: 'fuel-jackpot-start', x: CX, y: 1, z: CZ, r: 7, priority: 7, vehicleOk: true,
          label: 'Steal the fuel tanker - 3 siphon points, 4 minutes',
          act: () => this.startRun(),
        });
      }
      this.setHud(!open ? `FUEL DEPOT CLOSED - opens 22:00 - now ${Math.floor(hour)}:00` : this.cooldown > 0 ? `Next tanker in ${Math.ceil(this.cooldown)}s` : 'FUEL DEPOT - steal the tanker at night');
      return;
    }

    // running
    this.timeLeft -= dt;
    const t = this.tanker;
    if (!t || t.destroyed || !this.game.vehicles.includes(t)) { this.endRun(false); return; }
    if (this.timeLeft <= 0) { this.endRun(false); return; }
    if (this.ramCd > 0) this.ramCd -= dt;
    if (this.burstT > 0) {
      this.burstT -= dt;
      if (!this.flame) {
        this.flame = new THREE.Mesh(new THREE.SphereGeometry(1.4, 12, 8), this.flameMat);
        this.flame.castShadow = false; this.game.gfx.scene.add(this.flame);
      }
      this.flame.visible = true;
      this.flame.position.set(t.position.x, 2.6, t.position.z);
      const s = 1 + Math.sin(this.game.time * 30) * 0.25;
      this.flame.scale.set(s, 1.6 * s, s);
    } else if (this.flame) this.flame.visible = false;
    if (Math.abs(t.speed) > RAM_SPEED && t.impact > 2.5 && this.ramCd <= 0) {
      this.ramCd = 3;
      this.burst();
    }

    const [sx, sz] = STOPS[this.stopIdx];
    this.blip.x = sx; this.blip.z = sz;
    this.game.frameBlips.push(this.blip);
    this.siphonRing.set(sx, 0.06, sz, 5 + Math.sin(this.game.time * 4) * 0.6);
    this.siphonRing.setVisible(true);
    this.depotRing.setVisible(false);
    const tankerD = Math.hypot(t.position.x - sx, t.position.z - sz);
    const playerD = p ? Math.hypot(p.x - sx, p.z - sz) : 999;
    if (tankerD < SIPHON_R && playerD < SIPHON_R + 2 && !this.game.dead) {
      interact?.offer({
        id: 'fuel-jackpot-siphon', x: sx, y: 1, z: sz, r: SIPHON_R + 2, priority: 9, hold: HOLD_S, vehicleOk: true,
        label: `Siphon tank ${this.siphoned + 1}/3 - hold 1.5s`,
        act: () => this.siphon(),
      });
    }
    this.setHud(`FUEL JACKPOT ${Math.ceil(this.timeLeft)}s - tank ${this.siphoned + 1}/3 - ${tankerD < SIPHON_R ? 'HOLD TO SIPHON' : `tanker ${Math.round(tankerD)}m from blip`} - speed ${Math.round(Math.abs(t.speed))} m/s`);
  }

  dispose() {
    this.disposed = true;
    if (this.phase === 'running') { this.phase = 'idle'; this.cleanupTanker(); }
    if (this.orphan && this.game.player.vehicle !== this.orphan && !this.orphan.destroyed) {
      try { this.game.removeVehicle(this.orphan); } catch { /* gone */ }
    }
    this.orphan = null;
    if (this.parkedTruck && !this.parkedTruck.destroyed && this.game.player.vehicle !== this.parkedTruck) {
      try { this.game.removeVehicle(this.parkedTruck); } catch { /* gone */ }
    }
    this.parkedTruck = null;
    if (this.flame) { this.game.gfx.scene.remove(this.flame); this.flame.geometry.dispose(); this.flame = null; }
    this.flameMat.dispose();
    this.depotRing.remove();
    this.siphonRing.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).fuelTruckJackpot;
  }
}
