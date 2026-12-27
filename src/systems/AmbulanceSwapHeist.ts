/**
 * S983 - Ambulance Swap Heist: right patient, wrong ambulance.
 * 17:00-23:00 at the (260,-176) bay on the pavement of street z = -164,
 * steal the parked Lifeline (ambulance kind, van fallback) and swap 4 patients
 * at 4 blipped bays in 4 minutes: hold 1.5 s
 * at each bay for PAY.petty (x1.25 while wanted), PAY.gig on completion.
 * One paramedic ped chases the player to each bay; caught within 3 m costs 10 s.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 260, CZ = -176;
const OPEN = 17, CLOSE = 23;
const TIME_LIMIT = 240, HOLD_S = 1.5, CATCH_R = 3, CATCH_COST = 10;
const BAYS = [
  { x: 224, z: -176 }, { x: 296, z: -176 }, { x: 224, z: -152 }, { x: 296, z: -152 },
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
function box(parts: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}

export class AmbulanceSwapHeist implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private homeRing: InstHandle;
  private bayRing: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff3b30', size: 12 };
  private amb: Vehicle | null = null;
  private ped: CharacterModel | null = null;
  private pedX = CX; private pedZ = CZ; private pedYaw = 0;
  private active = false;
  private idx = 0;
  private left = 0;
  private catchCd = 0;
  private cooldown = 0;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).ambulanceSwapHeist = this;
    this.group.name = 'ambulance-swap-heist';
    this.buildDepot();
    this.homeRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0xff3b30, owner: this.group });
    this.bayRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.bayRing.setVisible(false);
    this.game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private buildDepot() {
    const parts: THREE.BufferGeometry[] = [];
    box(parts, CX, 3.4, CZ - 2.5, 8, 0.24, 1.4, 0xf2f4f6);            // canopy slab, 8 m long
    box(parts, CX, 2.7, CZ - 2.5, 1.6, 0.8, 0.3, 0xff3b30);           // red-cross sign under the canopy
    box(parts, CX, 2.7, CZ - 2.5, 0.5, 0.5, 0.32, 0xffffff);
    for (const ox of [-3.5, 3.5]) box(parts, CX + ox, 1.7, CZ - 2.5, 0.35, 3.4, 0.35, 0x2c333a);
    box(parts, CX, 0.06, CZ + 2, 7, 0.12, 5, 0x2f7fd0);               // bay pad
    box(parts, CX - 4.5, 0.5, CZ + 2, 1.2, 1.0, 4, 0x2f6f4f);         // gurney stack
    box(parts, CX + 4.5, 0.5, CZ + 2, 1.2, 1.0, 4, 0x8a5a3a);
    for (const b of BAYS) box(parts, b.x, 0.06, b.z, 5, 0.1, 5, 0x2f7fd0);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private hoursOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }
  private ambAlive(): boolean { return !!this.amb && !this.amb.destroyed && this.game.vehicles.includes(this.amb); }

  private ensureAmbulance() {
    if (this.ambAlive() || this.active) return;
    const kind = 'ambulance' in VEHICLE_SPECS ? 'ambulance' : ('van' in VEHICLE_SPECS ? 'van' : 'delivery');
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX, 0.9, CZ + 1), 0);
      v.input.handbrake = true;
      this.amb = v;
    } catch { this.amb = null; }
  }

  private spawnPed() {
    this.clearPed();
    const m = new CharacterModel(MODELS.man ?? MODELS[Object.keys(MODELS)[0]]);
    m.applyLook(randomLook('worker', false, () => 0.3));
    m.whenReady.then(() => { if (!this.disposed && this.ped === m) m.play('run', 0); }).catch(() => {});
    this.pedX = CX; this.pedZ = CZ - 3;
    m.object.position.set(this.pedX, 0, this.pedZ);
    this.group.add(m.object);
    this.ped = m;
  }

  private clearPed() {
    if (this.ped) { this.group.remove(this.ped.object); this.ped = null; }
  }

  private clearAmbulance() {
    if (this.amb && !this.amb.destroyed && this.game.player.vehicle !== this.amb) {
      try { this.game.removeVehicle(this.amb); } catch { /* gone */ }
    }
    this.amb = null;
  }

  private start() {
    if (this.active || !this.ambAlive()) return;
    this.active = true; this.idx = 0; this.left = TIME_LIMIT; this.catchCd = 0;
    this.spawnPed();
    this.game.wanted.addHeat(60);
    this.game.bus.emit('crime', { kind: 'ambulance-swap', heat: 60, position: this.game.player.position.clone() });
    this.game.bus.emit('mission', { kind: 'start', id: 'ambulance-swap-heist', text: 'Swap 4 patients - right patient, wrong ambulance' });
    this.game.hud.toast('SWAP HEIST', `4 patients in ${TIME_LIMIT / 60} minutes - outrun the paramedic`);
  }

  private swapPatient() {
    if (!this.active || this.idx >= BAYS.length) return;
    const wanted = this.game.wanted.level > 0;
    const pay = Math.round(PAY.petty * (wanted ? 1.25 : 1));
    this.game.bus.emit('cash', { amount: pay, reason: 'patient swap' });
    this.game.hud.toast(`PATIENT SWAPPED ${this.idx + 1}/4`, `+${pay} dollars${wanted ? ' (wanted +25%)' : ''}`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    this.idx++;
    if (this.idx >= BAYS.length) this.finish(true);
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'ambulance-swap-heist' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'ambulance swap heist' });
      this.game.hud.toast('HEIST BANKED', `+${PAY.gig} dollars - all 4 patients swapped`);
    } else {
      this.game.hud.toast('HEIST FAILED', 'Out of time - the crew reclaimed the ambulance');
    }
    this.clearPed();
    this.bayRing.setVisible(false);
    this.cooldown = 45;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > 400;
    if (camFar && !this.active) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.catchCd = Math.max(0, this.catchCd - dt);

    if (!this.active) {
      if (this.hoursOpen() && this.cooldown <= 0 && !camFar) {
        this.ensureAmbulance();
        this.setHud('SWAP HEIST - steal the Lifeline, swap 4 patients for ' + PAY.gig + ' dollars');
        const inter = (this.game as any).interact;
        if (inter && this.ambAlive() && Math.hypot(this.game.player.position.x - this.amb!.position.x, this.game.player.position.z - this.amb!.position.z) < 7) {
          inter.offer({
            id: 'ambulance-swap-steal', x: this.amb!.position.x, y: 1, z: this.amb!.position.z, r: 7,
            priority: 7, vehicleOk: true, hold: 1,
            label: `Steal the ambulance - swap 4 patients, ${PAY.gig} dollars`,
            act: () => this.start(),
          });
        }
      } else {
        if (this.cooldown <= 0) this.setHud(this.hoursOpen() ? '' : `Ambulance swap heists ${OPEN}:00-${CLOSE}:00`);
        if (!this.hoursOpen() && !camFar) this.clearAmbulance();
      }
      return;
    }

    // ---- active heist ----
    this.left -= dt;
    if (this.left <= 0) { this.finish(false); return; }
    const bay = BAYS[this.idx];
    this.blip.x = bay.x; this.blip.z = bay.z;
    this.game.frameBlips.push(this.blip);
    this.bayRing.set(bay.x, 0.06, bay.z, 3);
    this.bayRing.setVisible(true);
    const p = this.game.player.position;
    const wanted = this.game.wanted.level > 0;
    this.setHud(`SWAP ${this.idx + 1}/4 - ${Math.ceil(this.left)}s LEFT - ${Math.round(Math.hypot(p.x - bay.x, p.z - bay.z))}m${wanted ? ' - wanted +25%' : ''}`);

    // paramedic chases the player (and therefore each bay)
    if (this.ped && !camFar) {
      const dx = p.x - this.pedX, dz = p.z - this.pedZ, d = Math.hypot(dx, dz);
      if (d > 0.1) {
        const sp = 6.8;
        this.pedX += (dx / d) * sp * dt; this.pedZ += (dz / d) * sp * dt;
        this.pedYaw = Math.atan2(dx, dz);
      }
      this.ped.object.position.set(this.pedX, 0, this.pedZ);
      this.ped.object.rotation.y = this.pedYaw;
      this.ped.update(dt);
      if (d <= CATCH_R && this.catchCd <= 0) {
        this.catchCd = 3; this.left -= CATCH_COST;
        this.game.hud.toast('PARAMEDIC CAUGHT YOU', `-${CATCH_COST}s - break away`);
        this.pedX += (this.pedX - p.x) * 0.6 + 4; this.pedZ += (this.pedZ - p.z) * 0.6 + 4;
        this.game.wanted.addHeat(20);
      }
    }

    const inter = (this.game as any).interact;
    if (inter && Math.hypot(p.x - bay.x, p.z - bay.z) < 5) {
      inter.offer({
        id: 'ambulance-swap-patient', x: bay.x, y: 1, z: bay.z, r: 5,
        priority: 8, vehicleOk: true, hold: HOLD_S,
        label: `Hold to swap patient ${this.idx + 1}/4 - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`,
        act: () => this.swapPatient(),
      });
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    const cam = this.game.gfx.camera.position;
    return {
      active: this.active, visible: this.group.visible && Math.hypot(cam.x - CX, cam.z - CZ) < 400,
      idx: this.idx, left: Math.max(0, Math.ceil(this.left)), ambulance: this.ambAlive(), ped: !!this.ped,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearPed();
    this.clearAmbulance();
    this.homeRing.remove();
    this.bayRing.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).ambulanceSwapHeist;
  }
}
