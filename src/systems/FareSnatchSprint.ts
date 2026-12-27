/**
 * S1274 - Fare Snatch Sprint: beat the rival cab to every fare.
 * 07:00-19:00 at the snatch rank (231, 146), in a plaza. An interact offer
 * starts a 4-minute sprint: scoop 4 blipped fares in order, holding 1 s at
 * each (PAY.petty each, double under 40 s). A rival cab cuts in every 25 s -
 * scooping mid-cut costs 10 s - and a rival driver ped follows on foot:
 * caught within 3 m costs 10 s. Scoop all 4 to finish for PAY.big.
 * Probes game.taxiDispatch with ?. but keeps its own local fares (R9/R10);
 * one rival cab, at most 4 fare peds, one blip, 1 Hz cut-in check.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = 231, CZ = 146;
// Rank in the neon plaza around (205, 123). Show spot: 246,2,146,15,231,2,146.
const NEAR = 320;
const SPRINT_S = 240, HOLD_S = 1, FAST_S = 40, PENALTY = 10;
const CUT_EVERY = 25, CUT_WINDOW = 9;
const CAB_SPEED = 13, RIVAL_SPEED = 6.5, CATCH_R = 3;

const FARES: { name: string; x: number; z: number }[] = [
  { name: 'East Cross', x: 82, z: -41 },
  { name: 'Harbour Steps', x: 164, z: 41 },
  { name: 'West Market', x: 246, z: -41 },
  { name: 'North Gate', x: 164, z: -123 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
  const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return tint(flat(g), hex);
};

interface PedSlot { model: CharacterModel; done: boolean }

export class FareSnatchSprint implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // posts with boxes + fare pads: sprint only
  private rings: InstHandle[] = [];
  private sprint: { idx: number; left: number; fareStart: number; earned: number; fast: number } | null = null;
  private farePeds: PedSlot[] = [];
  private rivalPed: CharacterModel | null = null;
  private rivalX = CX; private rivalZ = CZ + 10; private rivalTargetX = CX; private rivalTargetZ = CZ + 10;
  private rivalCar: Vehicle | null = null;
  private carX = CX; private carZ = CZ + 10; private carTx = CX; private carTz = CZ + 10;
  private carViaX = CX; private carViaZ = CZ + 10; private carMoving = false;
  private cutTimer = CUT_EVERY;
  private cutWindow = 0;
  private catchCd = 0;
  private doneAt = -10;
  private acc = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private blip: Blip = { x: CX, z: CZ, color: '#ff9f1c', size: 9 };
  private _v = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).fareSnatchSprint = this;
    this.group.name = 'fare-snatch-sprint';
    this.runGroup.name = 'fare-snatch-run';
    this.runGroup.visible = false;
    game.gfx.scene.add(this.group);
    this.group.add(this.runGroup);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'fare-snatch', name: 'FARE SNATCH', glyph: 'F', bg: '#ff9f1c',
          rows: () => this.sprint
            ? [{ t: `Fare ${this.sprint.idx + 1}/4 - ${FARES[this.sprint.idx]?.name ?? ''}`, s: `${Math.ceil(this.sprint.left)}s left - follow the blip`, c: '#ff9f1c' },
               { t: this.cutWindow > 0 ? 'RIVAL CAB CUTTING IN!' : 'Rival driver is tailing you', s: this.cutWindow > 0 ? `${this.cutWindow}s - scoop costs 10s` : 'Keep moving - caught costs 10s' }]
            : [{ t: 'Fare Snatch Sprint', s: !this.inHours() ? 'Closed - opens 07:00, closes 19:00' : !this.game.player.vehicle ? 'Drive to the rank at 231, 146 to start' : `4 fares - finish pays ${PAY.big} dollars`,
                act: () => { if (!this.inHours()) this.game.hud.toast('FARE SNATCH', 'Closed - opens 07:00'); else if (!this.game.player.vehicle) this.game.hud.toast('FARE SNATCH', 'Get in a vehicle to start a sprint'); else this.startSprint(); } }],
        });
      } catch { /* phone app optional */ }
    }
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 19; }
  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.18;
  }
  private sound(path: string, x: number, z: number) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: this._v.set(x, 1, z) }); } catch { /* no audio yet */ }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private addMerged(parent: THREE.Group, parts: THREE.BufferGeometry[]) {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      parent.add(mesh);
    }
  }

  private build() {
    // Small rank that stays: desk, 4 m dark-grey roof with one amber line, one sign.
    const parts: THREE.BufferGeometry[] = [];
    parts.push(box(4.6, 1.1, 1.4, CX, 0.55, CZ - 1.4, 0x37414d));
    parts.push(box(4.8, 0.18, 2.1, CX, 1.2, CZ - 1.4, 0xff9f1c));
    parts.push(box(0.25, 4, 0.25, CX - 2.4, 2, CZ - 2.6, 0x555f6a));
    parts.push(box(0.25, 4, 0.25, CX + 2.4, 2, CZ - 2.6, 0x555f6a));
    parts.push(box(5, 0.18, 3, CX, 4, CZ - 2, 0x3a4149));
    parts.push(box(5, 0.07, 0.14, CX, 4.12, CZ - 0.6, 0xff9f1c)); // one amber line along the roof edge
    parts.push(box(0.25, 2.6, 2.6, CX + 3.2, 2.2, CZ, 0xff9f1c)); // rank sign, facing the Show spot to the east
    this.addMerged(this.group, parts);
    // Run only: posts with coloured boxes and the fare pads.
    const run: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const x = CX - 14 + i * 9.3;
      run.push(box(0.22, 2.8, 0.22, x, 1.4, CZ + 3.6, 0x555f6a));
      run.push(box(1, 1, 0.15, x, 2.7, CZ + 3.6, i % 2 ? 0xff9f1c : 0x2a6fd8));
    }
    for (const f of FARES) {
      run.push(box(1.2, 0.12, 1.2, f.x, 0.24, f.z, 0x2a2a30));
      run.push(box(0.09, 2.6, 0.09, f.x + 1.5, 1.3, f.z + 1, 0x555f6a));
      run.push(box(0.55, 0.55, 0.12, f.x + 1.5, 2.7, f.z + 1, 0xff9f1c));
    }
    this.addMerged(this.runGroup, run);
    for (const f of FARES) { const r = inst.add('ring', { x: f.x, y: 0.07, z: f.z, scale: 2.4, color: 0x8a8f96, owner: this.group }); r.setVisible(false); this.rings.push(r); } // fare rings stand only while a sprint is on
  }

  private spawnPeds() {
    this.clearPeds();
    for (let i = 0; i < FARES.length; i++) {
      const f = FARES[i];
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(f.x, this.ground(f.x, f.z), f.z);
      m.object.rotation.y = Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.farePeds.push({ model: m, done: false });
    }
    const rival = new CharacterModel(MODELS.man);
    rival.applyLook(randomLook('gang', false, () => 0.77));
    this.rivalX = CX; this.rivalZ = CZ + 16;
    rival.object.position.set(this.rivalX, this.ground(this.rivalX, this.rivalZ), this.rivalZ);
    rival.whenReady.then(() => rival.play('run', 0)).catch(() => {});
    this.group.add(rival.object);
    this.rivalPed = rival;
  }

  private clearPeds() {
    for (const s of this.farePeds) this.group.remove(s.model.object);
    this.farePeds.length = 0;
    if (this.rivalPed) { this.group.remove(this.rivalPed.object); this.rivalPed = null; }
  }

  private spawnRivalCar() {
    this.clearRivalCar();
    try {
      const v = this.game.spawnVehicle('taxi', new THREE.Vector3(CX + 6, 0.9, CZ + 6), Math.PI, 0x111418);
      v.input.handbrake = true;
      this.rivalCar = v;
      this.carX = CX + 6; this.carZ = CZ + 6; this.carTx = this.carX; this.carTz = this.carZ;
      this.carViaX = this.carX; this.carViaZ = this.carZ; this.carMoving = false;
    } catch { /* rival car unavailable: peds and cut-ins still run */ }
  }

  private clearRivalCar() {
    if (this.rivalCar && !this.rivalCar.destroyed && this.game.player.vehicle !== this.rivalCar) {
      try { this.game.removeVehicle(this.rivalCar); } catch { /* already gone */ }
    }
    this.rivalCar = null;
  }

  private startSprint() {
    if (this.sprint || !this.inHours() || !this.game.player.vehicle || this.disposed) return;
    this.sprint = { idx: 0, left: SPRINT_S, fareStart: this.game.time, earned: 0, fast: 0 };
    this.cutTimer = CUT_EVERY; this.cutWindow = 0; this.catchCd = 0;
    this.spawnPeds(); this.spawnRivalCar();
    this.rings.forEach((r, i) => { r.setVisible(true); r.setColor(i === 0 ? 0xff9f1c : 0x8a8f96); });
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', CX, CZ);
    this.game.bus.emit('mission', { kind: 'start', id: 'fare-snatch', text: 'Fare snatch: scoop 4 fares before the rival cab' });
    this.game.hud.toast('FARE SNATCH', `4 fares - hold at each - finish pays ${PAY.big} dollars`);
  }

  private scoop() {
    const s = this.sprint; if (!s || this.disposed) return;
    if (this.game.time - this.doneAt < 1.5) return;
    this.doneAt = this.game.time;
    const fare = FARES[s.idx];
    const fast = this.game.time - s.fareStart < FAST_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    s.earned += pay; if (fast) s.fast++;
    if (this.cutWindow > 0) {
      s.left = Math.max(0.5, s.left - PENALTY);
      this.game.hud.toast('RIVAL CUT IN', `Scooped mid-cut -10 seconds, +${pay} dollars`);
    } else {
      this.game.hud.toast(fast ? 'FAST SCOOP' : 'FARE SNATCHED', `+${pay} dollars${fast ? ' - under 40 seconds, double pay' : ''}`);
    }
    this.game.bus.emit('cash', { amount: pay, reason: 'fare snatch' });
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', fare.x, fare.z);
    const slot = this.farePeds[s.idx];
    if (slot) { slot.done = true; slot.model.object.visible = false; }
    if (this.rings[s.idx]) this.rings[s.idx].setColor(0x3cdc5a);
    s.idx++;
    if (s.idx >= FARES.length) { this.finishSprint(true); return; }
    s.fareStart = this.game.time;
    if (this.rings[s.idx]) this.rings[s.idx].setColor(0xff9f1c);
    this.game.hud.toast(`FARE ${s.idx + 1}/4`, `${FARES[s.idx].name} - follow the blip`);
  }

  private finishSprint(ok: boolean) {
    const s = this.sprint; this.sprint = null;
    this.cutWindow = 0; this.catchCd = 0;
    this.clearPeds(); this.clearRivalCar();
    this.rings.forEach((r) => { r.setVisible(false); r.setColor(0x8a8f96); });
    this.setHud('');
    if (!s) return;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'fare-snatch' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'fare snatch sprint' });
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', CX, CZ);
      this.game.hud.toast('SPRINT WON', `+${PAY.big} dollars - scoops earned ${s.earned} dollars, ${s.fast} fast`);
    } else {
      this.game.hud.toast('SPRINT LOST', `Time up - scoops earned ${s.earned} dollars stay yours`);
    }
  }

  private startCut() {
    if (!this.sprint) return;
    this.cutWindow = CUT_WINDOW; this.cutTimer = CUT_EVERY;
    const fare = FARES[this.sprint.idx];
    this.carViaX = fare.x; this.carViaZ = this.carZ;
    this.carTx = fare.x; this.carTz = fare.z; this.carMoving = true;
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', fare.x, fare.z);
    this.game.hud.toast('RIVAL CAB CUTTING IN', `Rival cab is racing to ${fare.name} - scoop now costs 10 seconds`);
  }

  private endCut() {
    this.cutWindow = 0;
    this.carViaX = CX; this.carViaZ = this.carZ;
    this.carTx = CX; this.carTz = CZ + 10; this.carMoving = true;
  }

  private tick1Hz() {
    const s = this.sprint; if (!s) return;
    if (this.catchCd > 0) this.catchCd -= 1;
    if (this.cutWindow > 0) {
      this.cutWindow -= 1;
      if (this.cutWindow <= 0) this.endCut();
      return;
    }
    this.cutTimer -= 1;
    if (this.cutTimer <= 0) this.startCut();
  }

  private moveRivalCar(dt: number) {
    const v = this.rivalCar; if (!v || v.destroyed || !this.carMoving) return;
    let gx = this.carViaX, gz = this.carViaZ;
    if (Math.abs(this.carX - gx) > 0.4) gz = this.carZ;
    else if (Math.abs(this.carZ - this.carTz) > 0.4) { gx = this.carTx; gz = this.carTz; }
    const dx = gx - this.carX, dz = gz - this.carZ, d = Math.hypot(dx, dz);
    if (d < 0.4) {
      if (Math.abs(this.carX - this.carTx) < 0.6 && Math.abs(this.carZ - this.carTz) < 0.6) this.carMoving = false;
      return;
    }
    const step = Math.min(d, CAB_SPEED * dt);
    this.carX += (dx / d) * step; this.carZ += (dz / d) * step;
    v.position.set(this.carX, Math.max(this.ground(this.carX, this.carZ) + 0.9, 0.9), this.carZ);
    v.input.handbrake = false;
  }

  private moveRivalPed(dt: number) {
    const m = this.rivalPed; if (!m) return;
    const p = this.game.player.position;
    const dx = p.x - this.rivalX, dz = p.z - this.rivalZ, d = Math.hypot(dx, dz);
    if (d > 0.2) {
      const step = Math.min(d, RIVAL_SPEED * dt);
      this.rivalX += (dx / d) * step; this.rivalZ += (dz / d) * step;
      m.object.rotation.y = Math.atan2(dx, dz);
    }
    m.object.position.set(this.rivalX, this.ground(this.rivalX, this.rivalZ), this.rivalZ);
    if (d < CATCH_R && this.catchCd <= 0 && this.sprint) {
      this.catchCd = 6;
      this.sprint.left = Math.max(0.5, this.sprint.left - PENALTY);
      this.sound('/assets/audio/kenney-interface-sounds/back_001.ogg', p.x, p.z);
      this.game.hud.toast('CAUGHT BY THE RIVAL', 'Rival driver grabbed your fare -10 seconds');
      // Back the rival off so one catch cannot drain the whole clock.
      this.rivalX = p.x + 14; this.rivalZ = p.z + 14;
    }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.runGroup.visible = !!this.sprint;
    const p = this.game.player.position;
    const driving = !!this.game.player.vehicle && !this.game.dead;

    if (!this.sprint) {
      if (!near) return;
      if (this.inHours() && driving && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'fare-snatch-start', x: CX, y: 1, z: CZ, r: 5, priority: 4, vehicleOk: true,
          label: `Start a fare snatch - 4 fares - finish pays ${PAY.big} dollars`,
          act: () => this.startSprint(),
        });
        this.blip.x = CX; this.blip.z = CZ; this.game.frameBlips.push(this.blip);
      } else if (!this.inHours() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 900) {
        this.setHud('FARE SNATCH - opens 07:00, closes 19:00 - get in a vehicle');
      } else if (this.inHours() && !driving && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 900) {
        this.setHud('FARE SNATCH - get in a vehicle and drive to the rank');
      } else this.setHud('');
      return;
    }

    // Sprint live: keep running even if the camera wanders (busy() keeps us loaded).
    this.sprint.left -= dt;
    if (this.sprint.left <= 0) { this.finishSprint(false); return; }
    const fare = FARES[this.sprint.idx];
    this.blip.x = fare.x; this.blip.z = fare.z; this.game.frameBlips.push(this.blip);
    if ((p.x - fare.x) ** 2 + (p.z - fare.z) ** 2 < 49) {
      (this.game as any).interact?.offer({
        id: `fare-snatch-${this.sprint.idx}`, x: fare.x, y: 1, z: fare.z, r: 5.5, priority: 8, hold: HOLD_S, vehicleOk: true,
        label: `Hold to scoop ${fare.name} - pays ${PAY.petty} dollars${this.cutWindow > 0 ? ' - RIVAL CUTTING IN!' : ''}`,
        act: () => this.scoop(),
      });
    }
    this.setHud(`FARE SNATCH ${this.sprint.idx + 1}/4 - ${fare.name} - ${Math.ceil(this.sprint.left)}s${this.cutWindow > 0 ? ` - RIVAL CUT ${this.cutWindow}s` : ''}`);
    this.moveRivalCar(dt);
    this.moveRivalPed(dt);
    for (let i = 0; i < this.farePeds.length; i++) {
      const slot = this.farePeds[i];
      if (!slot.done && near) slot.model.update(dt);
    }
    if (this.rivalPed && near) this.rivalPed.update(dt);
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.tick1Hz(); }
  }

  busy(): boolean { return !!this.sprint; }

  debug() {
    return {
      active: !!this.sprint,
      visible: this.group.visible,
      sprint: !!this.sprint,
      fare: this.sprint?.idx ?? -1,
      left: this.sprint ? Math.ceil(this.sprint.left) : 0,
      cutWindow: this.cutWindow,
      farePeds: this.farePeds.length,
      rivalCar: !!this.rivalCar,
      taxiDispatch: !!(this.game as any).taxiDispatch,
      inHours: this.inHours(),
      hour: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  dispose() {
    this.disposed = true;
    this.sprint = null;
    this.clearPeds();
    this.clearRivalCar();
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.setHud(''); this.hud?.remove(); this.hud = null;
    delete (this.game as any).fareSnatchSprint;
  }
}
