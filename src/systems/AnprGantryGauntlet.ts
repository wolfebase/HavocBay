import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS } from '../entities/Vehicle';

const CX = -164, CZ = 41, NEAR = 300;
const RUN_S = 240, HOLD_S = 1, FLASH_R = 6, FLIP_R = 9, SECOND_S = 20;
const GANT: { x: number; z: number }[] = [
  { x: -164, z: 22 }, { x: -164, z: 41 }, { x: -164, z: 60 }, { x: -164, z: 79 },
];
const PLATES = [
  { name: 'Crimson', hex: 0xd81f3a },
  { name: 'Cobalt', hex: 0x2470d8 },
  { name: 'Solar', hex: 0xffc81a },
  { name: 'Jade', hex: 0x22c55e },
  { name: 'Ghost', hex: 0xe8e8e8 },
];
const tint = (g: THREE.BufferGeometry, hex: number) => {
  const c = new THREE.Color(hex); const n = (g as THREE.BufferGeometry).attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3)); return g;
};
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) => {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (ry) { const m = new THREE.Matrix4().makeRotationY(ry); g.applyMatrix4(m); }
  g.translate(x, y, z); return tint(g, hex);
};

export class AnprGantryGauntlet implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private plateMat = mats.unique({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.35, roughness: 0.4 });
  private plate!: THREE.Mesh;
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private plateIdx = 0;
  private required: number[] = [];
  private flashed = new Set<number>();
  private secondFlashAt: number[] = [];
  private secondDone = new Set<number>();
  private flashT = 0;
  private loanCar: unknown = null;
  private cooldown = 0;
  private cleanRuns = 0;
  private load() { try { this.cleanRuns = Number(JSON.parse(localStorage.getItem('havocbay-anpr') ?? '{}').cleanRuns) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-anpr', JSON.stringify({ cleanRuns: this.cleanRuns })); } catch { /* private */ } }

  constructor(private game: Game) {
    (game as any).anprGantryGauntlet = this;
    this.load();
    this.group.name = 'anpr-gantry-gauntlet';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.syncPlate(0);
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= 18 || h < 2; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    for (const g of GANT) {
      parts.push(box(0.35, 8.6, 0.35, g.x - 10.6, 4.3, g.z, 0x3a4048));
      parts.push(box(0.35, 8.6, 0.35, g.x + 10.6, 4.3, g.z, 0x3a4048));
      parts.push(box(21.6, 0.4, 0.4, g.x, 8.6, g.z, 0x55606c));
      parts.push(box(1.4, 0.7, 0.25, g.x - 1.6, 8.05, g.z + 0.25, 0x111418));
      parts.push(box(1.4, 0.7, 0.25, g.x + 1.6, 8.05, g.z + 0.25, 0x111418));
      parts.push(box(0.5, 0.5, 0.5, g.x, 8.35, g.z + 0.4, 0xffd23f));
      parts.push(box(0.12, 0.9, 0.12, g.x - 10.6, 0.45, g.z + 1.2, 0xff5533));
      parts.push(box(0.12, 0.9, 0.12, g.x + 10.6, 0.45, g.z + 1.2, 0xff5533));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    this.plate = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.55, 0.08), this.plateMat);
    this.plate.position.set(GANT[0].x, 8.05, GANT[0].z + 0.45);
    this.plate.castShadow = false;
    this.plate.userData.hero = true;
    this.group.add(this.plate);
  }

  private syncPlate(i: number) {
    this.plateMat.color.setHex(PLATES[i].hex);
    this.plateMat.emissive.setHex(PLATES[i].hex);
  }

  private pickRequired() {
    this.required = [];
    for (let i = 0; i < GANT.length; i++) {
      let c = Math.floor(Math.random() * PLATES.length);
      if (i > 0 && c === this.required[i - 1]) c = (c + 1) % PLATES.length;
      this.required.push(c);
    }
    this.plateIdx = Math.floor(Math.random() * PLATES.length);
    if (this.plateIdx === this.required[0]) this.plateIdx = (this.plateIdx + 1) % PLATES.length;
  }

  private start() {
    if (this.active || !this.hoursOpen() || this.game.dead) return;
    if (!this.game.player.vehicle) {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports' in VEHICLE_SPECS ? 'sports' : 'van';
      try {
        const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX, 0.9, CZ), 0, 0xffd23f);
        this.loanCar = v; (v as any).input && ((v as any).input.handbrake = true);
        this.game.hud.toast('LOAN SEDAN', 'Grab the yellow sedan and line up under gantry 1');
      } catch { /* no car: still let a vehicle-less start be refused below */ }
    }
    if (!this.game.player.vehicle && !this.loanCar) { this.game.hud.toast('NO CAR', 'Get in a car to run the gantries'); return; }
    this.active = true; this.idx = 0; this.timeLeft = RUN_S;
    this.flashed.clear(); this.secondDone.clear(); this.secondFlashAt = [];
    this.pickRequired();
    this.placePlate(0);
    this.game.bus.emit('mission', { kind: 'start', id: 'anpr-gantry-gauntlet', text: 'Match the plate colour at each ANPR gantry' });
    this.game.hud.toast('ANPR GAUNTLET', `4 gantries - ${RUN_S / 60} minutes - bank ${PAY.heist} dollars`);
  }

  private placePlate(i: number) {
    const g = GANT[i];
    this.plate.position.set(g.x, 8.05, g.z + 0.45);
    this.syncPlate(this.required[i]);
  }

  private finish(ok: boolean, why: string) {
    this.active = false; this.setHud(''); this.ring.setVisible(false);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'anpr-gantry-gauntlet' });
    this.game.hud.toast(ok ? 'GAUNTLET CLEARED' : 'GAUNTLET FAILED', why);
    if (ok) {
      this.cleanRuns++; this.save();
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'ANPR gauntlet' });
    }
    if (this.loanCar && !this.game.player.vehicle && (this.loanCar as any).destroyed !== true) {
      try { this.game.removeVehicle(this.loanCar as any); } catch { /* already gone */ }
      this.loanCar = null;
    }
  }

  private flip() {
    if (!this.active) return;
    const need = this.required[this.idx];
    if (this.plateIdx === need) { this.game.hud.toast('PLATE ALREADY SET', `${PLATES[need].name} is on the car`); return; }
    this.plateIdx = need;
    this.syncPlate(need);
    const w = this.game.wanted?.level > 0;
    this.game.hud.toast('PLATE FLIPPED', `${PLATES[need].name} - camera flash next${w ? ' - wanted bonus armed' : ''}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
  }

  private flash(gi: number, second: boolean) {
    const need = this.required[gi];
    const wanted = this.game.wanted?.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    if (this.plateIdx === need) {
      this.game.bus.emit('cash', { amount: pay, reason: 'ANPR plate match' });
      this.game.hud.toast('CAMERA PASS', `+${pay} dollars${wanted ? ' - wanted bonus' : ''} - gantry ${gi + 1}`);
    } else {
      this.game.wanted?.addHeat(50);
      this.game.hud.toast('CAMERA FLAG', `Wrong plate - needed ${PLATES[need].name} - +50 heat`);
    }
    this.flashT = 0.35;
    this.plateMat.emissiveIntensity = 2.2;
  }

  busy() { return this.active; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar || this.active;
    if (camFar && !this.active) { this.setHud(''); return; }
    const p = this.game.player.position;
    const inCar = !!this.game.player.vehicle;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.flashT > 0) {
      this.flashT -= dt;
      if (this.flashT <= 0) this.plateMat.emissiveIntensity = 0.35;
    }
    const t = this.game.time ?? 0;

    if (this.active) {
      this.timeLeft -= dt;
      const g = GANT[this.idx];
      this.blip.x = g.x; this.blip.z = g.z;
      this.game.frameBlips.push(this.blip);
      this.ring.set(g.x, 0.05, g.z, 3.2); this.ring.setColor(0xffd23f); this.ring.setVisible(true);
      this.setHud(`ANPR ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s - plate ${PLATES[this.plateIdx].name} - need ${PLATES[this.required[this.idx]].name}${this.game.wanted?.level > 0 ? ' - wanted +25%' : ''}`);
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - cameras logged your plate'); return; }
      if (!inCar) { this.setHud(`ANPR ${this.idx + 1}/4 - get back in the car`); }
      else {
        const vp = this.game.player.vehicle!.position;
        if (!this.flashed.has(this.idx) && Math.hypot(vp.x - g.x, vp.z - g.z) < FLASH_R) {
          this.flashed.add(this.idx);
          this.secondFlashAt[this.idx] = t + SECOND_S;
          this.flash(this.idx, false);
          this.idx++;
          if (this.idx >= GANT.length) { this.finish(true, `All 4 plates matched - banked ${PAY.heist} dollars`); return; }
          this.placePlate(this.idx);
        }
        const inter = (this.game as any).interact;
        if (inter && Math.hypot(vp.x - g.x, vp.z - g.z) < FLIP_R && !this.flashed.has(this.idx)) {
          const w = this.game.wanted?.level > 0;
          inter.offer({
            id: `anpr-flip-${this.idx}`, x: g.x, y: 1, z: g.z, r: FLIP_R, priority: 8, vehicleOk: true, hold: HOLD_S,
            label: `Hold to flip plate to ${PLATES[this.required[this.idx]].name} - gantry ${this.idx + 1}/4${w ? ' - wanted +25%' : ''}`,
            act: () => this.flip(),
          });
        }
      }
      for (let i = 0; i < this.secondFlashAt.length; i++) {
        if (this.secondFlashAt[i] && t >= this.secondFlashAt[i] && !this.secondDone.has(i)) {
          this.secondDone.add(i);
          const og = GANT[i];
          const vp = inCar ? this.game.player.vehicle!.position : p;
          if (Math.hypot(vp.x - og.x, vp.z - og.z) < 20) {
            this.required[i] = Math.floor(Math.random() * PLATES.length);
            this.flash(i, true);
            this.game.hud.toast('SECOND FLASH', `Gantry ${i + 1} re-scanned - colour changed to ${PLATES[this.required[i]].name}`);
          } else this.secondFlashAt[i] = 0;
        }
      }
      return;
    }

    this.ring.setVisible(false);
    if (!this.hoursOpen()) {
      this.setHud(`ANPR GAUNTLET - 18:00-02:00 - clean runs: ${this.cleanRuns}`);
      return;
    }
    if (inCar && Math.hypot(p.x - CX, p.z - CZ) < 12 && this.cooldown <= 0) {
      const inter = (this.game as any).interact;
      if (inter) inter.offer({
        id: 'anpr-start', x: CX, y: 1, z: CZ, r: 12, priority: 5, vehicleOk: true,
        label: `Start ANPR Gauntlet - 4 gantries - bank ${PAY.heist} dollars`,
        act: () => this.start(),
      });
      this.setHud(`ANPR GAUNTLET - 4 gantries - bank ${PAY.heist} dollars - clean runs: ${this.cleanRuns}`);
    } else if (!inCar && Math.hypot(p.x - CX, p.z - CZ) < 12) {
      const inter = (this.game as any).interact;
      if (inter) inter.offer({
        id: 'anpr-start-foot', x: CX, y: 1, z: CZ, r: 12, priority: 5,
        label: 'Start ANPR Gauntlet - we will loan you a sedan',
        act: () => this.start(),
      });
      this.setHud('ANPR GAUNTLET - on foot: start for a loan sedan');
    } else this.setHud(`ANPR GAUNTLET - 18:00-02:00 - clean runs: ${this.cleanRuns}`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() { return { active: this.active, visible: this.group.visible, idx: this.idx, timeLeft: Math.round(this.timeLeft), cleanRuns: this.cleanRuns }; }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.loanCar && !this.game.player.vehicle && (this.loanCar as any).destroyed !== true) {
      try { this.game.removeVehicle(this.loanCar as any); } catch { /* already gone */ }
    }
    this.loanCar = null;
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.plateMat.dispose();
    this.hud?.remove();
    delete (this.game as any).anprGantryGauntlet;
  }
}
