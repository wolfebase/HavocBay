/**
 * S1243 Blackout Convoy - move the lights, move the money.
 * Night depot at (20, -444), 21:00-03:00: start a 4-minute convoy and
 * escort 4 blacked-out vans through 4 checkpoints in order. When the lead
 * van arrives, hold 1 s at the checkpoint to swap the lead van - PAY.petty
 * each, double for a swap under 40 s. A headlight flare every 25 s punishes
 * a swap made mid-flare (-10 s, +50 heat) and a tail ped shadows the last
 * van (caught within 3 m costs 10 s). Finishing pays PAY.score.
 * Perf: 4 vans, one ped, one blip, one ring, 1 Hz flare check.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import type { Driver } from '../ai/Driver';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 20, CZ = -444;
const NEAR = 320;
const DURATION = 240;
const HOLD_S = 1;
const ARRIVE_D = 14;
const SWAP_R = 6;
const START_R = 7;
const FLARE_PERIOD = 25;
const FLARE_WINDOW = 6;
const FAST_PAY_S = 40;
const PENALTY_S = 10;
const FLARE_HEAT = 50;
const OPEN_H = 21, CLOSE_H = 3;
const COOLDOWN = 30;

// Junction lane points (2.2 m right-hand lane for the incoming leg):
// (0,-410) -> (82,-410) -> (82,-328) -> (0,-328).
const CHECKPOINTS: readonly (readonly [number, number])[] = [
  [-2.2, -410], [82, -407.8], [79.8, -328], [0, -330.2],
];
const PAINTS = [0x0a0c10, 0x111418, 0x0d1114, 0x14181d];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) {
  g.translate(x, y, z); return tint(flat(g), hex);
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  return part(new THREE.BoxGeometry(w, h, d), x, y, z, hex);
}

interface VanRec { v: Vehicle; driver: Driver; }

export class BlackoutConvoy implements System {
  static anchor = { x: CX, z: CZ, r: 120 };

  private group = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#5ee6ff', size: 9 };
  private geos: THREE.BufferGeometry[] = [];
  private vans: VanRec[] = [];
  private tail: CharacterModel | null = null;
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private cpT = 0;
  private armed = false;
  private flareT = FLARE_PERIOD;
  private flareActive = 0;
  private flareAcc = 0;
  private cooldown = 0;
  private spotCd = 0;
  private wins = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).blackoutConvoy = this;
    this.group.name = 'blackout-convoy';
    this.buildDepot();
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0x5ee6ff, owner: this.group });
    this.ring.setVisible(false);
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#9be8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active', visible: this.group.visible,
      checkpoint: this.state === 'active' ? this.idx : -1,
      armed: this.armed, flare: this.flareActive > 0, flareIn: Math.ceil(this.flareT),
      vans: this.vans.length, timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(), wins: this.wins,
    };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H || h < CLOSE_H; }

  private buildDepot() {
    const parts: THREE.BufferGeometry[] = [];
    // Two posts framing the canopy, cyan beacon bar, staging pad.
    parts.push(box(0.5, 4.2, 0.5, CX - 2.6, 2.1, CZ, 0x2c333a));
    parts.push(box(0.5, 4.2, 0.5, CX + 2.6, 2.1, CZ, 0x2c333a));
    parts.push(box(7.4, 0.35, 1.6, CX, 4.3, CZ, 0x39434e));
    parts.push(box(7.0, 0.22, 1.2, CX, 4.05, CZ, 0x5ee6ff));
    parts.push(box(1.2, 1.2, 0.3, CX, 2.6, CZ + 0.85, 0x111418));
    parts.push(box(9, 0.12, 9, CX, 0.06, CZ + 4, 0x4a5058));
    parts.push(box(0.6, 0.5, 0.6, CX - 3.4, 0.25, CZ + 8, 0x6a7683));
    parts.push(box(0.6, 0.5, 0.6, CX + 3.4, 0.25, CZ + 8, 0x6a7683));
    // Blacked-out cargo stacks beside the pad.
    for (let i = 0; i < 3; i++) parts.push(box(2.2, 1.4, 1.4, CX + 8, 0.7 + i * 0, CZ + 2 + i * 2.4, 0x14181d));
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5 }); } catch { /* optional */ }
  }

  private startConvoy() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('DEPOT DARK', `Blackout convoys run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const kind = 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
    this.vans = [];
    for (let i = 0; i < 4; i++) {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(-2.2, 0.9, -440 - i * 10), 0, PAINTS[i]);
      const strip = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.5, 4.4), mats.std({ color: 0x05070a, roughness: 0.4, metalness: 0.6 }));
      strip.position.set(0, 2.05, 0); strip.castShadow = false;
      v.mesh.add(strip);
      const d = this.game.traffic.adopt(v, 0);
      d.civilian = false; d.cruise = 9; d.obeySignals = true; d.hold = false;
      d.goal = new THREE.Vector3(CHECKPOINTS[0][0], 0, CHECKPOINTS[0][1]);
      this.vans.push({ v, driver: d });
    }
    this.idx = 0; this.timeLeft = DURATION; this.cpT = 0; this.armed = false;
    this.flareT = FLARE_PERIOD; this.flareAcc = 0; this.flareActive = 0; this.spotCd = 0;
    this.state = 'active';
    this.ensureTail();
    this.markCheckpoint();
    this.game.bus.emit('mission', { kind: 'start', id: 'blackout-convoy', text: 'Escort 4 blacked-out vans - swap the lead at each checkpoint' });
    this.game.hud.toast('BLACKOUT CONVOY', '4 vans, 4 checkpoints, 4 minutes - hold to swap the lead');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private ensureTail() {
    if (this.tail) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('gang', false, () => 0.31));
      m.object.position.set(CX + 6, 0, CZ - 6);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.tail = m;
    } catch { this.tail = null; }
  }

  private markCheckpoint() {
    if (this.idx >= CHECKPOINTS.length) { this.ring.setVisible(false); return; }
    const [x, z] = CHECKPOINTS[this.idx];
    this.ring.set(x, 0.06, z, 3, 0);
    this.ring.setColor(this.flareActive > 0 ? 0xff4444 : 0x5ee6ff);
    this.ring.setVisible(true);
    this.blip.x = x; this.blip.z = z;
  }

  private swapLead() {
    if (this.state !== 'active' || !this.armed || this.vans.length < 2) return;
    const fast = this.cpT < FAST_PAY_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    const midFlare = this.flareActive > 0;
    this.vans.push(this.vans.shift()!); // old lead goes to the back, next van leads
    if (midFlare) {
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY_S);
      this.game.wanted.addHeat(FLARE_HEAT);
    }
    this.game.bus.emit('cash', { amount: pay, reason: 'blackout convoy lead swap' });
    this.game.hud.toast(`LEAD SWAPPED ${this.idx + 1}/4`, `+${pay} dollars${fast ? ' (fast double)' : ''}${midFlare ? ` - FLARE! -${PENALTY_S}s, +${FLARE_HEAT} heat` : ''}`);
    this.sound(midFlare ? '/assets/audio/kenney-interface-sounds/error_001.ogg' : '/assets/audio/kenney-interface-sounds/success_001.ogg');
    this.idx++;
    if (this.idx >= CHECKPOINTS.length) { this.finish(true); return; }
    this.cpT = 0; this.armed = false;
    const [x, z] = CHECKPOINTS[this.idx];
    for (const vn of this.vans) {
      vn.driver.hold = false;
      vn.driver.goal = new THREE.Vector3(x, 0, z);
    }
    this.markCheckpoint();
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'blackout convoy complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'blackout-convoy' });
      this.game.hud.toast('CONVOY MOVED', `All 4 checkpoints - bonus +${PAY.score} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'blackout-convoy' });
      this.game.hud.toast('CONVOY LOST', why || 'Out of time');
    }
    this.clearConvoy();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearConvoy() {
    for (const vn of this.vans) {
      try { if (vn.driver) this.game.traffic.release(vn.v); } catch { /* already released */ }
      if (!vn.v.destroyed && this.game.player?.vehicle !== vn.v && this.game.vehicles.includes(vn.v)) {
        try { this.game.removeVehicle(vn.v); } catch { /* gone */ }
      }
    }
    this.vans = [];
    this.armed = false; this.flareActive = 0;
    this.ring.setVisible(false);
  }

  private updateTail(dt: number) {
    const t = this.tail, last = this.vans[this.vans.length - 1];
    if (!t || !last || last.v.destroyed) return;
    const o = t.object;
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(o.position.x - cam.x, o.position.z - cam.z) > 160) return;
    const tx = last.v.position.x + 7, tz = last.v.position.z - 7;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 0.5) {
      const speed = 3.4;
      o.position.x += (dx / dist) * speed * dt;
      o.position.z += (dz / dist) * speed * dt;
      o.rotation.y = Math.atan2(dx, dz);
      try { t.play('walk', 0); } catch { /* clip loading */ }
    }
    t.update(dt);
    if (this.spotCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < 3) {
      this.spotCd = 4;
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY_S);
      this.game.hud.toast('TAIL SPOTTED YOU', `-${PENALTY_S} seconds - he is on the vans`);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.spotCd > 0) this.spotCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Run over');
      this.setHud('');
      return;
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar;
    if (this.state === 'active') {
      this.timeLeft -= dt;
      this.cpT += dt;
      if (this.timeLeft <= 0) { this.finish(false, 'The vans pulled over'); return; }
      // 1 Hz flare check.
      this.flareAcc += dt;
      if (this.flareAcc >= 1) {
        this.flareAcc -= 1;
        if (this.flareActive <= 0) {
          this.flareT -= 1;
          if (this.flareT <= 0) {
            this.flareT = FLARE_PERIOD;
            this.flareActive = FLARE_WINDOW;
            this.game.hud.toast('HEADLIGHT FLARE!', 'A van ahead flicked its lights - do not swap now');
            this.game.shake = Math.max(this.game.shake, 0.2);
            this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
            this.markCheckpoint();
          }
        }
      }
      if (this.flareActive > 0) this.flareActive -= dt;
      const lead = this.vans[0];
      if (lead && !lead.v.destroyed && !this.armed && this.idx < CHECKPOINTS.length) {
        const [x, z] = CHECKPOINTS[this.idx];
        if (Math.hypot(lead.v.position.x - x, lead.v.position.z - z) < ARRIVE_D) {
          this.armed = true;
          for (const vn of this.vans) vn.driver.hold = true;
          this.game.hud.toast(`CHECKPOINT ${this.idx + 1}/4`, 'Lead van in - hold to swap the lead');
        }
      }
      // Brake when the player falls behind so the swap stays reachable.
      const behind = lead ? Math.hypot(p.x - lead.v.position.x, p.z - lead.v.position.z) > 40 : false;
      for (const vn of this.vans) if (!vn.v.destroyed) vn.driver.cruise = behind ? 3.5 : 9;
      this.blip.x = CHECKPOINTS[this.idx][0]; this.blip.z = CHECKPOINTS[this.idx][1];
      this.game.frameBlips.push(this.blip);
      const fast = this.cpT < FAST_PAY_S;
      this.setHud(`BLACKOUT ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s - flare in ${this.flareActive > 0 ? 'NOW' : Math.max(0, Math.ceil(this.flareT))}s${this.armed ? ' - SWAP THE LEAD' : ''}${fast ? ` - fast double ${Math.ceil(FAST_PAY_S - this.cpT)}s` : ''}`);
      if (camFar) return;
      this.updateTail(dt);
      if (this.armed) {
        const [x, z] = CHECKPOINTS[this.idx];
        (this.game as any).interact?.offer({
          id: 'blackout-convoy-swap', x, y: 1, z, r: SWAP_R, priority: 8, hold: HOLD_S, vehicleOk: true,
          label: `Hold to swap lead ${this.idx + 1}/4 - ${fast ? PAY.petty * 2 : PAY.petty} dollars${this.flareActive > 0 ? ' (FLARE!)' : ''}`,
          act: () => this.swapLead(),
        });
      }
      return;
    }
    if (camFar) { this.setHud(''); return; }
    const open = this.hoursOpen();
    if (!open) {
      this.setHud(`BLACKOUT CONVOY ${OPEN_H}:00-${CLOSE_H}:00`);
      this.ring.set(CX, 0.06, CZ, 3, 0);
      this.ring.setColor(0x5ee6ff);
      this.ring.setVisible(true);
      return;
    }
    this.ring.set(CX, 0.06, CZ, 3, 0);
    this.ring.setColor(0x5ee6ff);
    this.ring.setVisible(true);
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push(this.blip);
    if (this.cooldown > 0) { this.setHud(`BLACKOUT CONVOY - vans restocking (${Math.ceil(this.cooldown)}s)`); return; }
    this.setHud(`BLACKOUT CONVOY - 4 vans, each swap ${PAY.petty} dollars, finish ${PAY.score} dollars`);
    (this.game as any).interact?.offer({
      id: 'blackout-convoy-start', x: CX, y: 1, z: CZ, r: START_R, priority: 7, vehicleOk: true,
      label: `Start blackout convoy - 4 minutes, finish ${PAY.score} dollars`,
      act: () => this.startConvoy(),
    });
  }

  dispose() {
    this.disposed = true;
    this.clearConvoy();
    if (this.tail) { this.group.remove(this.tail.object); this.tail = null; }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).blackoutConvoy;
  }
}
