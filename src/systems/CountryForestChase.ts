import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';

// clearing: 60
const CX = -464, CZ = -983;
const NEAR = 300;
const GY = 91.4;
// Forest track: a loop around the clearing. Corners are where the tree line
// closes behind the quarry - the only moments a cutback call pays.
const WPS: readonly (readonly [number, number])[] = [
  [-492, -1005], [-436, -1005], [-436, -961], [-492, -961],
];

export class CountryForestChase implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private live = new THREE.Group();
  private ring!: ReturnType<typeof inst.add>;
  private disposed = false;
  private active = false;
  private chaseT = 0;          // seconds left
  private calls = 0;
  private windowT = 0;         // >0: a cutback window is open
  private callCd = 0;          // wide-open call lockout
  private nextAuto = 0;        // game.time of next auto-start
  private hzAcc = 0;           // 1 Hz auto-start tick
  private tickAcc = 0;         // 10 Hz chase tick
  private quarry: Vehicle | null = null;
  private cop: Vehicle | null = null;
  private wp = 0;
  private prevWp = 3;
  private marshal: CharacterModel | null = null;
  private lampMat = mats.unique({ color: 0x332211, emissive: 0xffb72e, emissiveIntensity: 0.25 });
  private lampOrb: THREE.Mesh | null = null;
  private lampRing: ReturnType<typeof inst.add> | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb72e', size: 9, job: true };
  private lampPulse = 0;

  constructor(private game: Game) {
    (game as any).countryForestChase = this;
    this.nextAuto = this.game.time + 360;
    this.group.name = 'country-forest-chase';
    this.live.name = 'country-forest-chase-live';
    this.live.visible = false;
    this.group.add(this.live);
    this.game.gfx.scene.add(this.group);
    // At rest: only the CHASE sign (2 m clear of the ring) and this ring (scale 2, at the anchor).
    props.add(this.group, 'sign', { x: CX + 5, z: CZ + 4, rotY: 0.5, text: 'CHASE', color: 0xc8a030 });
    this.ring = inst.add('ring', { x: CX, y: this.gy(CX, CZ) + 0.1, z: CZ, scale: 2, color: 0xffb72e, owner: this.group });
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private gy(x: number, z: number): number {
    const h = this.game.city.heightAt(x, z);
    return Number.isFinite(h) ? h : GY;
  }

  private build() {
    // Dressing lives on the west edge, outside the track - never in a lane.
    props.add(this.live, 'lamp', { x: -503, z: -970, rotY: Math.PI / 2, color: 0xd8a020 });
    props.add(this.live, 'floodlight', { x: -503, z: -996, rotY: Math.PI / 2, color: 0xffd98a });
    props.add(this.live, 'cones', { x: -501, z: -983, rotY: Math.PI / 2, color: 0xb8501e });
    // Cutback lamp in the middle of the loop: one unique emissive material.
    const poleGeo = new THREE.CylinderGeometry(0.09, 0.12, 3.2, 6);
    const pole = new THREE.Mesh(poleGeo, mats.std({ color: 0x6b4a2a, roughness: 0.8 }));
    pole.position.set(CX, this.gy(CX, CZ) + 1.6, CZ);
    pole.castShadow = false;
    this.live.add(pole);
    const orbGeo = new THREE.SphereGeometry(0.42, 12, 9);
    this.lampOrb = new THREE.Mesh(orbGeo, this.lampMat);
    this.lampOrb.position.set(CX, this.gy(CX, CZ) + 3.4, CZ);
    this.live.add(this.lampOrb);
    this.lampRing = inst.add('ring', { x: CX, y: this.gy(CX, CZ) + 0.1, z: CZ, scale: 2, color: 0xffb72e, owner: this.live });
    this.lampRing.setVisible(false);
    // Marshal ped watching the track from the west edge.
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.37));
    m.object.position.set(-499.5, this.gy(-499.5, -983), -983);
    m.object.rotation.y = Math.PI / 2;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.marshal = m;
    this.live.add(m.object);
  }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.live.visible = true;
    this.chaseT = 60 + Math.floor(Math.random() * 31);
    this.calls = 0;
    this.windowT = 0;
    this.callCd = 0;
    this.wp = 0;
    this.prevWp = 3;
    const qk = 'sports' in VEHICLE_SPECS ? 'sports' : 'muscle' in VEHICLE_SPECS ? 'muscle' : 'sedan';
    const pk = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
    this.quarry = this.game.spawnVehicle(qk, new THREE.Vector3(WPS[3][0], this.gy(WPS[3][0], WPS[3][1]) + 1.1, WPS[3][1]), Math.PI / 2, 0xd8a020);
    this.cop = this.game.spawnVehicle(pk, new THREE.Vector3(WPS[3][0] - 10, this.gy(WPS[3][0] - 10, WPS[3][1]) + 1.1, WPS[3][1]), Math.PI / 2, 0x1a2a4a);
    for (const v of [this.quarry, this.cop]) {
      if (!v) continue;
      v.driver = 'ai';
      v.input.handbrake = false;
    }
    if (this.cop) (this.cop as Vehicle & { siren?: boolean }).siren = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'country-forest-chase', text: 'Join on the cutback' });
    this.game.hud.toast('FOREST CHASE', 'Call only when a tree line closes behind the quarry');
    this.setHud(`FOREST CHASE 0/6 - ${Math.ceil(this.chaseT)}s`);
  }

  stop() {
    this.active = false;
    this.windowT = 0;
    this.callCd = 0;
    this.live.visible = false;
    this.removeCars();
    this.setHud('');
    if (this.lampRing) this.lampRing.setVisible(false);
    this.lampMat.emissiveIntensity = 0.25;
  }

  private removeCars() {
    for (const v of [this.quarry, this.cop]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        try { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
      }
    }
    this.quarry = null;
    this.cop = null;
  }

  private steerTo(v: Vehicle, tx: number, tz: number, target: number) {
    const dx = tx - v.position.x, dz = tz - v.position.z;
    const off = Math.atan2(dx, dz) - v.yaw;
    v.input.steer = Math.max(-1, Math.min(1, -Math.atan2(Math.sin(off), Math.cos(off)) * 1.6));
    v.input.handbrake = false;
    v.input.throttle = Math.abs(off) > 1.9 ? -0.4 : v.speed < target ? 0.85 : v.speed > target + 2 ? -0.35 : 0.25;
    return Math.hypot(dx, dz);
  }

  private callCutback() {
    if (!this.active || this.callCd > 0) return;
    if (this.windowT > 0) {
      this.windowT = 0;
      this.calls++;
      this.game.wanted.addHeat(12);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      this.game.hud.toast('CUTBACK CALLED', `${this.calls}/6 - heat rising`);
      this.lampPulse = 1;
      if (this.calls >= 6) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'forest cutbacks' });
        this.game.hud.toast('CHASE BANKED', `+${PAY.job} dollars`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'country-forest-chase' });
        this.stop();
      }
    } else {
      // Wide open: no tree line behind the quarry. The call costs 10 s.
      this.chaseT = Math.max(0, this.chaseT - 10);
      this.callCd = 10;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.game.hud.toast('WIDE OPEN', 'No tree line - 10 seconds gone');
      if (this.chaseT <= 0) this.endChase(false);
    }
  }

  private endChase(banked: boolean) {
    if (!banked && this.calls >= 2) {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'partial forest chase' });
      this.game.hud.toast('PARTIAL BANK', `+${PAY.petty} dollars`);
    } else if (!banked) {
      this.game.hud.toast('CHASE LOST', 'The quarry slipped into the trees');
    }
    this.game.bus.emit('mission', { kind: banked ? 'pass' : 'fail', id: 'country-forest-chase' });
    this.stop();
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (this.marshal && this.active && near && cam.distanceToSquared(this.marshal.object.position) < 120 * 120) this.marshal.update(dt);
    if (!near) return;
    const d = Math.min(dt, 0.05);
    this.hzAcc += d;
    // 1 Hz: auto-start, every 6 real minutes, 15:00-21:00 only.
    if (this.hzAcc >= 1) {
      this.hzAcc = 0;
      if (!this.active && this.game.time >= this.nextAuto) {
        const h = this.game.gfx.timeOfDay;
        if (h >= 15 && h < 21) this.start();
        else this.nextAuto = this.game.time + 60;
      }
    }
    if (!this.active) {
      // At rest: only the CHASE sign and the anchor ring (plus a start offer).
      const p0 = this.game.player.position;
      if (!this.game.dead && (p0.x - CX) ** 2 + (p0.z - CZ) ** 2 < 144) {
        (this.game as any).interact?.offer({
          id: 'country-forest-start', x: CX, y: this.gy(CX, CZ) + 1, z: CZ, r: 12, priority: 3,
          label: `Start a forest chase - ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    // 10 Hz: chase clock, cutback window and call lockout.
    this.tickAcc += d;
    if (this.tickAcc >= 0.1) {
      this.tickAcc = 0;
      this.chaseT -= 0.1;
      if (this.windowT > 0) this.windowT -= 0.1;
      if (this.callCd > 0) this.callCd -= 0.1;
      if (this.chaseT <= 0) { this.endChase(false); return; }
      if (this.lampRing) this.lampRing.setVisible(this.windowT > 0);
      this.lampMat.emissiveIntensity = this.windowT > 0 ? 1.6 + Math.sin(this.game.time * 10) * 0.5 : 0.25;
      this.setHud(this.windowT > 0 ? `CUTBACK NOW - ${this.calls}/6 - ${Math.ceil(this.chaseT)}s` : `FOREST CHASE ${this.calls}/6 - ${Math.ceil(this.chaseT)}s`);
    }
    // Drive the cars every frame: quarry works the loop, cop trails it.
    const q = this.quarry;
    if (q && !q.destroyed) {
      const wp = WPS[this.wp];
      const dist = this.steerTo(q, wp[0], wp[1], distToWp(q, wp) < 14 ? 7 : 13);
      if (dist < 6) {
        const next = (this.wp + 1) % WPS.length;
        const inYaw = Math.atan2(wp[0] - WPS[this.prevWp][0], wp[1] - WPS[this.prevWp][1]);
        const outYaw = Math.atan2(WPS[next][0] - wp[0], WPS[next][1] - wp[1]);
        const turn = Math.abs(Math.atan2(Math.sin(outYaw - inYaw), Math.cos(outYaw - inYaw)));
        this.prevWp = this.wp;
        this.wp = next;
        // A sharp corner: the tree line closes behind the quarry.
        if (turn > 0.9 && this.windowT <= 0) {
          this.windowT = 3.5;
          this.lampPulse = 1;
        }
      }
    }
    const c = this.cop;
    if (c && !c.destroyed && q && !q.destroyed) {
      const back = 16;
      const tx = q.position.x - Math.sin(q.yaw) * back;
      const tz = q.position.z - Math.cos(q.yaw) * back;
      this.steerTo(c, tx, tz, 12);
    }
    // One offer: the tap call. Only near the clearing, only while live.
    const p = this.game.player.position;
    if (!this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 55 * 55 && this.callCd <= 0) {
      (this.game as any).interact?.offer({
        id: 'forest-cutback', x: CX, y: this.gy(CX, CZ) + 1, z: CZ, r: 55, priority: 3,
        label: this.windowT > 0 ? `Call the cutback - ${this.calls}/6` : 'Call the chase (wide open: costs 10s)',
        act: () => this.callCutback(),
      });
    }
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, calls: this.calls, windowOpen: this.windowT > 0, chaseLeft: Math.max(0, Math.round(this.chaseT)) };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.removeCars();
    this.ring.remove();
    this.lampRing?.remove();
    this.lampMat.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).countryForestChase;
  }
}

function distToWp(v: Vehicle, wp: readonly [number, number]): number {
  return Math.hypot(wp[0] - v.position.x, wp[1] - v.position.z);
}
