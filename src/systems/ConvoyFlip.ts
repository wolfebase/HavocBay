/**
 * S1029 - Convoy Flip: take the escort car, keep the cargo.
 * 13:00-21:00 at (-260, 20) in the docks yard. In a car, take the flip: 4 minutes, 4 blipped
 * stops in order. Hold 1.5 s at each stop to flip into a fresh escort van and
 * keep the cargo (PAY.petty each, +25% while wanted); the rival driver
 * speeds up 1 m/s per stop and races the same stops. Finish all 4 for
 * PAY.heist. At most 2 spawned cars (escort + rival), one blip.
 * ConvoyEscort (game.feature('ConvoyEscort')) is checked first: while its
 * escort job is active the flip is not offered, else a van is spawned (R10).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import type { Driver } from '../ai/Driver';

const CX = -260, CZ = 20; // docks yard (55 x 55 m around -287, 41)
const TIME_LIMIT = 240, HOLD_S = 1.5, STOP_R = 5, ARRIVE_R = 16;
const STOPS: readonly (readonly [number, number])[] = [
  // Pavement corners, 11 m off both road lines (-246/-164 and 0/82), so the
  // flat stop patches stand on open pavement, not on the carriageway.
  [-235, 11], [-175, 11], [-175, 71], [-235, 71],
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
function box(parts: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}

export class ConvoyFlip implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private homeRing: InstHandle;
  private stopRing: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff9f1c', size: 12 };
  private escort: Vehicle | null = null;
  private rival: Vehicle | null = null;
  private rivalDriver: Driver | null = null;
  private active = false;
  private idx = 0;
  private left = 0;
  private rivalIdx = 0;
  private cooldown = 0;
  private abandonT = 0;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).convoyFlip = this;
    this.group.name = 'convoy-flip';
    this.buildDepot();
    this.homeRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 5, color: 0xff9f1c, owner: this.group });
    this.stopRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0xffd23f, owner: this.group });
    this.stopRing.setVisible(false);
    this.game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb84d;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.finish(false, 'BUSTED', 'you went down mid-flip'); });
  }

  busy(): boolean { return this.active; }

  private hoursOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 13 && h < 21;
  }

  private convoyBusy(): boolean {
    try {
      const d = this.game.feature<{ debug?: () => { active?: boolean } }>('ConvoyEscort')?.debug?.();
      return d?.active === true;
    } catch { return false; }
  }

  private buildDepot() {
    const parts: THREE.BufferGeometry[] = [];
    const DX = CX - 8; // depot shifted west, fully inside the yard
    box(parts, DX, 0.1, CZ - 5, 16, 0.2, 1.2, 0x39434e);
    box(parts, DX, 2.0, CZ - 5.4, 16, 4.0, 0.3, 0x1c2733);
    box(parts, DX, 3.4, CZ - 5.2, 8, 0.8, 0.4, 0xff9f1c);
    box(parts, DX, 0.06, CZ + 3, 8, 0.12, 6, 0x4a5058);
    for (const s of STOPS) box(parts, s[0], 0.06, s[1], 5, 0.1, 5, 0x39434e);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private spawnEscort(x: number, z: number, yaw: number): Vehicle | null {
    const kind = 'van' in VEHICLE_SPECS ? 'van' : ('sedan' in VEHICLE_SPECS ? 'sedan' : 'truck');
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, 0.9, z), yaw, 0x2a6fd8);
      v.input.handbrake = true;
      return v;
    } catch { return null; }
  }

  private spawnRival(): void {
    const kind = 'muscle' in VEHICLE_SPECS ? 'muscle' : ('sports' in VEHICLE_SPECS ? 'sports' : 'sedan');
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 2, 0.9, CZ + 6), Math.PI / 2, 0xd8121f);
      const d = this.game.traffic.adopt(v, 0.4);
      d.civilian = false; d.cruise = 12; d.obeySignals = true; d.hold = false;
      if (STOPS.length) d.goal = new THREE.Vector3(STOPS[0][0], 0, STOPS[0][1]);
      this.rival = v; this.rivalDriver = d;
    } catch { this.rival = null; this.rivalDriver = null; }
  }

  private start() {
    if (this.active || this.game.dead || !this.hoursOpen() || this.convoyBusy()) return;
    const p = this.game.player;
    const van = this.spawnEscort(CX - 8, CZ + 3, Math.PI / 2);
    if (!van) return;
    if (p.vehicle && p.vehicle !== van) p.exit();
    if (p.vehicle !== van) p.enter(van);
    van.input.handbrake = false;
    this.escort = van;
    this.spawnRival();
    this.active = true; this.idx = 0; this.left = TIME_LIMIT; this.rivalIdx = 0; this.abandonT = 0;
    try { this.game.wanted.addHeat(30); } catch { /* wanted optional */ }
    this.game.bus.emit('crime', { kind: 'convoy-flip', heat: 30, position: p.position.clone() });
    this.game.bus.emit('mission', { kind: 'start', id: 'convoy-flip', text: 'Convoy flip - 4 stops, keep the cargo' });
    this.game.hud.toast('CONVOY FLIP', `Take the escort car - 4 stops in ${TIME_LIMIT / 60} minutes`);
  }

  private doFlip() {
    if (!this.active || this.idx >= STOPS.length || !this.escort) return;
    const wanted = this.game.wanted.level > 0;
    const pay = Math.round(PAY.petty * (wanted ? 1.25 : 1));
    const stop = STOPS[this.idx];
    this.game.bus.emit('cash', { amount: pay, reason: 'convoy flip stop' });
    this.game.hud.toast(`FLIPPED ${this.idx + 1}/4`, `+${pay} dollars${wanted ? ' (wanted +25%)' : ''} - cargo kept`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(stop[0], 1, stop[1]) }); } catch { /* audio optional */ }
    this.idx++;
    if (this.rivalDriver) this.rivalDriver.cruise += 1;
    if (this.idx >= STOPS.length) { this.finish(true, 'CARGO KEPT', `+${PAY.heist} dollars banked`); return; }
    const old = this.escort;
    this.game.player.exit();
    if (!old.destroyed) { try { this.game.removeVehicle(old); } catch { /* gone */ } }
    const fresh = this.spawnEscort(stop[0], stop[1], 0);
    if (!fresh) { this.escort = null; this.finish(false, 'NO ESCORT', 'the fresh escort car never arrived'); return; }
    this.escort = fresh;
    if (this.game.player.vehicle !== fresh) this.game.player.enter(fresh);
    fresh.input.handbrake = false;
  }

  private finish(ok: boolean, big: string, small: string) {
    if (!this.active) return;
    this.active = false;
    this.stopRing.setVisible(false);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'convoy-flip' });
    if (ok) this.game.bus.emit('cash', { amount: PAY.heist, reason: 'convoy flip heist' });
    else this.game.hud.toast(big, small);
    if (this.escort && this.game.player.vehicle === this.escort) this.game.player.exit();
    if (this.escort && !this.escort.destroyed) { try { this.game.removeVehicle(this.escort); } catch { /* gone */ } }
    this.escort = null;
    if (this.rival) {
      if (this.rivalDriver) { try { this.game.traffic.release(this.rival); } catch { /* gone */ } }
      this.rivalDriver = null;
      if (!this.rival.destroyed && this.game.player.vehicle !== this.rival) { try { this.game.removeVehicle(this.rival); } catch { /* gone */ } }
      this.rival = null;
    }
    this.setHud('');
    this.cooldown = 45;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > 400;
    this.group.visible = !camFar || this.active;
    this.cooldown = Math.max(0, this.cooldown - dt);
    const p = this.game.player;
    if (!p) return;

    if (!this.active) {
      if (camFar) { this.setHud(''); return; }
      const open = this.hoursOpen();
      this.setHud(open ? (this.convoyBusy() ? 'Escort convoy is out - flip opens when it returns' : `CONVOY FLIP - drive in, take the escort car, 4 stops for ${PAY.heist} dollars`)
        : `Convoy Flip runs 13:00-21:00 - come back in the afternoon`);
      if (!open || this.cooldown > 0 || this.game.dead) return;
      const d = Math.hypot(p.position.x - CX, p.position.z - CZ);
      if (!p.vehicle || d > 8) return;
      const inter = (this.game as any).interact;
      if (inter?.offer) inter.offer({
        id: 'convoy-flip-start', x: CX, y: 1, z: CZ, r: 8, priority: 7, vehicleOk: true,
        label: `Start Convoy Flip - 4 stops, ${PAY.heist} dollars`,
        act: () => this.start(),
      });
      return;
    }

    this.left -= dt;
    if (this.left <= 0) { this.finish(false, 'TIME UP', 'the cargo was driven home without you'); return; }
    if (!this.escort || this.escort.destroyed) { this.finish(false, 'ESCORT LOST', 'the escort car was wrecked'); return; }

    const stop = STOPS[this.idx];
    if (stop) {
      this.blip.x = stop[0]; this.blip.z = stop[1];
      this.game.frameBlips.push(this.blip);
      this.stopRing.set(stop[0], 0.06, stop[1], 3.5 + Math.sin(this.game.time * 4) * 0.4);
      this.stopRing.setColor(0xffd23f);
      this.stopRing.setVisible(true);
    }

    const pp = p.position;
    const wanted = this.game.wanted.level > 0;
    const dist = stop ? Math.hypot(pp.x - stop[0], pp.z - stop[1]) : 0;
    this.setHud(`FLIP ${this.idx + 1}/4 - ${Math.ceil(this.left)}s LEFT - ${Math.round(dist)}m - RIVAL ${this.rivalIdx}/4${wanted ? ' - wanted +25%' : ''}`);

    if (p.vehicle !== this.escort) {
      this.abandonT += dt;
      if (this.abandonT > 2.5) { this.finish(false, 'ESCORT LEFT', 'you left the escort car'); return; }
    } else this.abandonT = 0;

    if (stop && dist < STOP_R && p.vehicle === this.escort) {
      const inter = (this.game as any).interact;
      if (inter?.offer) inter.offer({
        id: 'convoy-flip-stop', x: stop[0], y: 1, z: stop[1], r: STOP_R, priority: 8, vehicleOk: true, hold: HOLD_S,
        label: `Hold to flip into the fresh escort car ${this.idx + 1}/4 - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`,
        act: () => this.doFlip(),
      });
    }

    if (this.rival && this.rivalDriver && !this.rival.destroyed && this.rivalIdx < STOPS.length) {
      const target = STOPS[this.rivalIdx];
      if (Math.hypot(this.rival.position.x - target[0], this.rival.position.z - target[1]) < ARRIVE_R) {
        this.rivalIdx++;
        if (this.rivalIdx < STOPS.length) this.rivalDriver.goal = new THREE.Vector3(STOPS[this.rivalIdx][0], 0, STOPS[this.rivalIdx][1]);
        else this.rivalDriver.hold = true;
        if (this.rivalIdx >= STOPS.length) { this.finish(false, 'OUT-DRIVEN', 'the rival took all 4 stops first'); return; }
      }
    }
  }

  debug() {
    const cam = this.game.gfx.camera.position;
    return {
      active: this.active, visible: this.group.visible && Math.hypot(cam.x - CX, cam.z - CZ) < 400,
      idx: this.idx, left: this.active ? Math.max(0, Math.ceil(this.left)) : 0,
      rivalIdx: this.rivalIdx, escort: !!this.escort && !this.escort.destroyed, open: this.hoursOpen(),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.escort && this.game.player?.vehicle === this.escort) this.game.player.exit();
    if (this.escort && !this.escort.destroyed) { try { this.game.removeVehicle(this.escort); } catch { /* gone */ } }
    this.escort = null;
    if (this.rival) {
      if (this.rivalDriver) { try { this.game.traffic.release(this.rival); } catch { /* gone */ } }
      if (!this.rival.destroyed && this.game.player?.vehicle !== this.rival) { try { this.game.removeVehicle(this.rival); } catch { /* gone */ } }
      this.rival = null; this.rivalDriver = null;
    }
    try { this.homeRing.remove(); this.stopRing.remove(); } catch { /* gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).convoyFlip;
  }
}
