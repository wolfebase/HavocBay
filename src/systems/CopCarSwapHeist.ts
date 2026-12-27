/**
 * Cop Car Swap Heist - the swap bay at (-187, 152), on the pavement north of
 * the z = 164 street. The siren is the cover: one offer starts a 120-second
 * heist, hold for 1 s to swap, but only a swap under the siren sweep pays
 * (PAY.petty). A quiet swap costs 10 seconds. Six sweep swaps bank PAY.job;
 * from the fourth swap a second siren answers and heat climbs. One merged
 * bay mesh (vertex colours), one real police car at the kerb, one spare
 * shell, six PropKit props, one breathing lamp material, one siren material.
 * Far (> 300 m) update() does nothing.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props, chamferBox } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -187, CZ = 152;
const NEAR = 300;
const DURATION = 120, GOAL = 6, HOLD_S = 1, PENALTY_S = 10, COOLDOWN = 20;
const START_R = 7, WORK_R = 4.5;
const SWEEP_S = 5, QUIET_S = 3.5;          // normal siren cycle
const SWEEP_S_2 = 3.5, QUIET_S_2 = 1.8;    // second siren answers: faster cycle
const CAR_X = -190.5, CAR_Z = 153;         // police car at the kerb
const CAR2_X = -183.5, CAR2_Z = 153;       // second siren car

const STEEL = 0x5d666e, STEEL_DK = 0x33393f, AMBER = 0xe8a21c, WHITE = 0xeef2f5,
  BLUE = 0x2456c8, BLUE_DK = 0x162c66, GLASS = 0x9fd8e8, RED = 0xd8262c, PLATE = 0x4b545c;

export class CopCarSwapHeist implements System {
  static anchor = { x: CX, z: CZ, r: 30 };

  private group = new THREE.Group();
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#3b82ff', size: 9 };
  private bayGeo: THREE.BufferGeometry | null = null;
  private barGeo: THREE.BufferGeometry | null = null;
  private glowGeo: THREE.BufferGeometry | null = null;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private sirenMat: THREE.MeshStandardMaterial | null = null;
  private bar: THREE.Mesh | null = null;
  private car: Vehicle | null = null;
  private car2: Vehicle | null = null;
  private state: 'idle' | 'active' = 'idle';
  private swaps = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private sweepTimer = SWEEP_S;   // time left in current phase
  private sweeping = true;
  private secondSiren = false;
  private t = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).copCarSwapHeist = this;
    this.group.name = 'cop-car-swap-bay';
    this.group.userData.noBatch = true;
    this.buildBay();
    this.buildProps();
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.8, color: 0x3b82ff, owner: this.group });
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#9ec1ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active') this.finish(false, 'Knocked out'); });
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return { active: this.state === 'active', visible: this.group.visible, state: this.state, swaps: this.swaps, sweeping: this.sweeping, secondSiren: this.secondSiren, car: this.carAlive(), timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0 };
  }

  private paint(g0: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const g = g0.index ? g0.toNonIndexed() : g0;
    g.deleteAttribute('uv');
    const c = new THREE.Color(hex);
    const n = g.attributes.position.count;
    const a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    return g;
  }

  private box(x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number): THREE.BufferGeometry {
    return this.paint(new THREE.BoxGeometry(sx, sy, sz).toNonIndexed().translate(x, y, z), hex);
  }

  private shellParts(x: number, z: number, parts: THREE.BufferGeometry[]) {
    // spare car shell: steel body, cabin, glass, wheels - no roof light bar
    parts.push(this.paint(chamferBox(1.7, 0.55, 4.3, 0.08).translate(x, 0.55, z), STEEL));
    parts.push(this.box(x, 1.12, z - 0.15, 1.55, 0.5, 2.1, STEEL_DK));
    parts.push(this.box(x, 1.14, z - 0.15, 1.35, 0.38, 1.5, GLASS));
    parts.push(this.box(x, 0.55, z - 2.18, 1.7, 0.3, 0.06, 0x11181d)); // grille
    parts.push(this.box(x, 0.55, z + 2.18, 1.7, 0.3, 0.06, 0x11181d)); // tail
    for (const dx of [-0.82, 0.82]) for (const dz of [-1.35, 1.35])
      parts.push(this.box(x + dx, 0.34, z + dz, 0.22, 0.68, 0.68, 0x18191b));
    parts.push(this.box(x, 0.95, z + 2.22, 0.9, 0.12, 0.05, RED)); // tail light strip
  }

  private buildBay() {
    const parts: THREE.BufferGeometry[] = [];
    // swap plate + amber kerb edge, facing the z = 164 street
    parts.push(this.box(CX, 0.04, CZ, 12, 0.08, 10, PLATE));
    parts.push(this.box(CX, 0.06, CZ, 10.6, 0.04, 8.6, STEEL_DK));
    parts.push(this.box(CX, 0.1, 156.9, 12, 0.12, 0.24, AMBER));
    // canopy posts + roof on the north edge
    for (const dx of [-5.6, 5.6]) {
      parts.push(this.box(CX + dx, 1.5, 147.6, 0.24, 3, 0.24, STEEL_DK));
      parts.push(this.box(CX + dx, 3.1, 147.6, 0.34, 0.18, 0.34, AMBER));
    }
    parts.push(this.box(CX, 3.2, 147.9, 12, 0.16, 1.4, STEEL));
    parts.push(this.box(CX, 3.36, 147.9, 12, 0.08, 1.4, BLUE));
    // siren pole in the middle of the bay
    parts.push(this.box(CX, 1.2, CZ - 2.4, 0.14, 2.4, 0.14, STEEL_DK));
    // loose parts: light bar and plates on the plate
    parts.push(this.box(CX - 3.2, 0.2, CZ + 2.2, 1.5, 0.22, 0.34, RED));
    parts.push(this.box(CX - 3.2, 0.34, CZ + 2.2, 0.5, 0.14, 0.34, BLUE));
    parts.push(this.box(CX + 3.2, 0.14, CZ + 2.2, 0.7, 0.07, 0.5, WHITE));
    parts.push(this.box(CX + 4.2, 0.14, CZ + 2.2, 0.7, 0.07, 0.5, WHITE));
    this.shellParts(-183.5, 150.5, parts);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.bayGeo = merged;
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // bay lamp head: the one unique emissive material, breathing in update()
    this.lampMat = mats.unique({ color: 0x332211, emissive: 0xffb32a, emissiveIntensity: 1.2 });
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.18, 0.3), this.lampMat);
    lamp.position.set(CX - 5.6, 3.0, 147.6); lamp.castShadow = false; lamp.userData.noBatch = true;
    this.group.add(lamp);
    // siren bar: rotates to sweep the bay; one unique emissive material
    this.sirenMat = mats.unique({ color: 0x1a1a22, emissive: 0xff3040, emissiveIntensity: 1.4 });
    const barParts: THREE.BufferGeometry[] = [];
    const seg = (x: number, hex: number) => {
      const g = new THREE.BoxGeometry(1.1, 0.22, 0.3).toNonIndexed().translate(x, 0, 0);
      const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      barParts.push(g);
    };
    seg(-1.15, 0xff3040); seg(0, 0xeef2f5); seg(1.15, 0x3b82ff);
    const barGeo = mergeGeometries(barParts, false);
    barParts.forEach((g) => g.dispose());
    if (barGeo) {
      this.barGeo = barGeo;
      this.bar = new THREE.Mesh(barGeo, mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.4 }));
      this.bar.position.set(CX, 2.5, CZ - 2.4); this.bar.castShadow = false; this.bar.userData.noBatch = true;
      this.group.add(this.bar);
      this.glowGeo = new THREE.BoxGeometry(2.7, 0.1, 0.34);
      const glow = new THREE.Mesh(this.glowGeo, this.sirenMat);
      glow.position.set(0, -0.16, 0); glow.castShadow = false; glow.userData.noBatch = true;
      this.bar.add(glow);
    }
  }

  private buildProps() {
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: 147.2, text: 'SWAP', color: 0x3b82ff });
    props.add(this.group, 'lamp', { x: -192.5, z: 149 });
    props.add(this.group, 'floodlight', { x: -181.5, z: 149, rotY: Math.PI, color: 0xffd23f });
    props.add(this.group, 'sign', { x: -192, z: 154.8, rotY: Math.PI / 2, text: 'SWEEP\nPAYS', color: 0x3b82ff });
    props.add(this.group, 'cones', { x: -182.5, z: 155.2, rotY: Math.PI / 2, color: 0xff7a1a });
    props.add(this.group, 'crates', { x: -192.2, z: 155.6, rotY: 0.3, color: 0xe8a21c });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private snd(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5 }); } catch { /* optional */ }
  }

  private carAlive(): boolean {
    return !!this.car && !this.car.destroyed && this.game.vehicles.includes(this.car);
  }

  private spawnCar(kind: 'police' | 'second') {
    if (kind === 'police' && this.carAlive()) return;
    if (kind === 'second' && this.car2 && !this.car2.destroyed) return;
    const key = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
    try {
      const v = this.game.spawnVehicle(key, new THREE.Vector3(kind === 'police' ? CAR_X : CAR2_X, 0.9, kind === 'police' ? CAR_Z : CAR2_Z), 0);
      v.input.handbrake = true;
      if (kind === 'police') this.car = v; else this.car2 = v;
    } catch { /* spawn optional */ }
  }

  private dropCar(v: Vehicle | null) {
    if (v && !v.destroyed && this.game.player.vehicle !== v) {
      try { this.game.removeVehicle(v); } catch { /* gone */ }
    }
  }

  private startHeist() {
    if (this.state === 'active' || this.cooldown > 0 || this.game.dead) return;
    this.state = 'active';
    this.swaps = 0;
    this.timeLeft = DURATION;
    this.secondSiren = false;
    this.sweepTimer = SWEEP_S; this.sweeping = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'cop-car-swap-heist', text: 'Six sweep swaps in 120 seconds' });
    this.game.bus.emit('crime', { kind: 'cop-car-swap', heat: 30, position: this.game.player.position.clone() });
    try { this.game.wanted.addHeat(30); } catch { /* wanted optional */ }
    this.game.hud.toast('SWAP HEIST', `Six sweep swaps - finish pays ${PAY.job} dollars`);
    this.snd('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private doSwap() {
    if (this.state !== 'active') return;
    if (this.sweeping) {
      this.swaps++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'sweep swap' });
      this.game.hud.toast(`SWAPPED ${this.swaps}/${GOAL} - SIREN SWEEP`, `+${PAY.petty} dollars`);
      this.snd('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
      if (this.swaps === 4 && !this.secondSiren) {
        this.secondSiren = true;
        this.spawnCar('second');
        try { this.game.wanted.addHeat(60); } catch { /* wanted optional */ }
        this.game.hud.toast('SECOND SIREN ANSWERING', 'Heat up - the sweep speeds up');
        this.snd('/assets/audio/kenney-interface-sounds/error_004.ogg');
      }
      if (this.swaps >= GOAL) this.finish(true);
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY_S);
      this.game.hud.toast('QUIET SWAP', `No siren sweep - -${PENALTY_S} seconds`);
      this.snd('/assets/audio/kenney-interface-sounds/error_004.ogg');
      if (this.timeLeft <= 0) this.finish(false, 'Out of time - the sweep never came');
    }
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.dropCar(this.car2); this.car2 = null;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'cop car swap heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'cop-car-swap-heist' });
      this.game.hud.toast('HEIST BANKED', `Six sweep swaps - bonus +${PAY.job} dollars`);
      this.snd('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'cop-car-swap-heist' });
      this.game.hud.toast('HEIST FAILED', why || 'Out of time - the sweep never came');
    }
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private stepSiren(d: number) {
    this.sweepTimer -= d;
    if (this.sweepTimer <= 0) {
      this.sweeping = !this.sweeping;
      this.sweepTimer = this.sweeping ? (this.secondSiren ? SWEEP_S_2 : SWEEP_S) : (this.secondSiren ? QUIET_S_2 : QUIET_S);
    }
    if (this.bar) {
      // sweep back and forth while sweeping; hold still in the quiet
      this.bar.rotation.y = this.sweeping ? Math.sin(this.t * 2.1) * 1.1 : Math.sin(this.t * 0.6) * 0.15;
    }
    if (this.sirenMat) this.sirenMat.emissiveIntensity = this.sweeping ? 1.6 + Math.sin(this.t * 9) * 1.1 : 0.15;
    if (this.sirenMat) this.sirenMat.emissive.setHex(this.sweeping && Math.sin(this.t * 9) > 0 ? 0xff3040 : 0x3b82ff);
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    if (this.cooldown > 0) this.cooldown -= d;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    this.t += d;
    this.stepSiren(d);
    if (this.lampMat) this.lampMat.emissiveIntensity = 1.15 + Math.sin(this.t * 2.2) * 0.55;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Knocked out');
      this.setHud('');
      return;
    }
    if (this.state !== 'active') {
      this.spawnCar('police');
      const near = Math.hypot(p.x - CX, p.z - CZ) < START_R;
      this.ring.set(CX, 0.05, CZ, 2.8);
      this.ring.setColor(this.sweeping ? 0x3b82ff : 0x8a94a6);
      this.ring.setVisible(true);
      if (this.cooldown > 0) {
        this.setHud(near ? `SWAP BAY - back in ${Math.ceil(this.cooldown)}s` : '');
        return;
      }
      this.setHud(near ? `SWAP BAY - six sweep swaps pay ${PAY.job} dollars` : '');
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && near) {
        inter.offer({
          id: 'cop-car-swap-start', x: CX, y: 1, z: CZ, r: START_R, priority: 4,
          label: `Start swap heist - six sweep swaps, finish pays ${PAY.job} dollars`,
          act: () => this.startHeist(),
        });
      }
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the sweep never came'); return; }
    this.game.frameBlips.push(this.blip);
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60);
    const secs = String(Math.floor(Math.max(0, this.timeLeft) % 60)).padStart(2, '0');
    this.setHud(`SWAP BAY ${this.swaps}/${GOAL} - ${this.sweeping ? 'SIREN SWEEPING - SWAP!' : 'QUIET - WAIT'} - ${mins}:${secs} left`);
    this.ring.set(CX, 0.05, CZ, 2.8 + Math.sin(this.t * 4) * 0.15);
    this.ring.setColor(this.sweeping ? 0xffd23f : 0x8a94a6);
    this.ring.setVisible(true);
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < WORK_R) {
      inter.offer({
        id: 'cop-car-swap-swap', x: CX, y: 1, z: CZ, r: WORK_R, priority: 8, hold: HOLD_S,
        label: this.sweeping ? `Hold to swap under the sweep - +${PAY.petty} dollars` : 'Hold to swap - QUIET! Costs 10 seconds',
        act: () => this.doSwap(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.dropCar(this.car); this.car = null;
    this.dropCar(this.car2); this.car2 = null;
    this.game.gfx.scene.remove(this.group);
    if (this.bayGeo) this.bayGeo.dispose();
    if (this.barGeo) this.barGeo.dispose();
    if (this.glowGeo) this.glowGeo.dispose();
    if (this.lampMat) this.lampMat.dispose();
    if (this.sirenMat) this.sirenMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).copCarSwapHeist;
  }
}
