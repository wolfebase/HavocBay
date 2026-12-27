/**
 * S854/S2758 - Brewery Tap Ladder, now a real barrel room.
 * Stone taproom front in the docks yard, facing street x = -410 (+x), copper taps
 * along z, barrel yard and a parked delivery van set back off the lanes.
 * The fun is: the foam is the timer - a pour only counts while the foam
 * head is rising, so you pulse the tap and stop before it spills.
 * 5 taps in order, +PAY.petty each, finishing a tap with a high (but not
 * spilling) foam head pays double. All 5 pay PAY.job and bank brewery
 * front income. Foam physics step at 10 Hz, only while a pour is live.
 * Hours 11:00-21:00. One blip, 4 peds, 1 Hz hour poll, no new lights.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -431, CZ = 141; // docks yard west of street x -410 (was across street z 82)
const NEAR = 300;
const LADDER_SECONDS = 120;
const COUNT = 5;
const FOAM_SECONDS = 10;
const FRONT_INCOME = 400;
const STASH_DAYS = 3;
const HANDLE_COLOURS = [0xd84a6a, 0x3a8ad8, 0xffd76a, 0x3ad88a, 0xff7a3a];
const TAP_Z = (i: number) => CZ - 4 + i * 2;
const TAP_X = CX + 3; // player side of the counter, east of the stone front

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}

export class BreweryTapLadder implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  static spot = [-420, 2, 145, -431, 2, 141]; // pavement in front of the taps
  private group = new THREE.Group();
  private ring!: InstHandle;
  private foamBlob!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb03a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private order: number[] = [0, 1, 2, 3, 4];
  private done = 0;
  private poured = 0;
  private lost = 0;
  private timeLeft = 0;
  private foam = 0; // 0..1 head height; >=1 spills
  private pourProgress = 0; // 0..1, only grows while the head is rising
  private risingUntil = -1;
  private foamOver = false;
  private foamLeft = 0;
  private foamAcc = 0;
  private pulses = 0;
  private ladders = 0;
  private frontDays = 0;
  private peds: CharacterModel[] = [];
  private van: Vehicle | null = null;
  private drips: InstHandle[] = [];
  private pollAcc = 1;
  private openCached = false;
  private lastFoamShown = -1;
  private pint!: THREE.Mesh;
  private pintMat = mats.unique({ color: 0xffb03a, roughness: 0.25, emissive: 0xff8a1a, emissiveIntensity: 0.35 });
  private signMat = mats.unique({ color: 0x4a2c14, emissive: 0xffb03a, emissiveIntensity: 0.5, roughness: 0.6 });
  private windowMat = mats.unique({ color: 0x2a1c0e, emissive: 0xffb85a, emissiveIntensity: 0.9, roughness: 0.4 });

  constructor(private game: Game) {
    (game as any).breweryTapLadder = this;
    this.group.name = 'brewery-tap-ladder';
    this.game.gfx.scene.add(this.group);
    this.buildBar();
    this.pint = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.11, 0.34, 10), this.pintMat);
    this.pint.name = 'tap-ladder-pint'; this.pint.castShadow = false; this.pint.visible = false;
    this.group.add(this.pint);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0xffb03a, owner: this.group, visible: false });
    this.foamBlob = inst.add('sphere', { x: CX, y: 1.5, z: CZ, scale: 0.2, color: 0xfff2c0, owner: this.group, visible: false });
    for (let i = 0; i < COUNT; i++) {
      const d = inst.add('sphere', { x: TAP_X - 0.6, y: 1.15, z: TAP_Z(i), scale: 0.05, color: 0xffd98a, owner: this.group, visible: false });
      this.drips.push(d);
    }
    try {
      const kind = 'delivery' in VEHICLE_SPECS ? 'delivery' : 'van';
      this.van = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 8, 0.9, CZ - 13), 0, 0x8a5a2a);
      this.van.input.handbrake = true;
    } catch { /* van optional */ }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.openCached = this.openHours();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endLadder(false, 'You went down mid-ladder'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'tap-ladder', name: 'TAP LADDER', glyph: 'L', bg: '#6e4522',
        rows: () => [
          { t: 'Brewery Tap Ladder', s: this.active ? `Tap ${this.done + 1}/${COUNT} - foam ${Math.round(this.foam * 100)}% - ${Math.ceil(this.timeLeft)}s` : '11:00-21:00, 5 taps, pulse the foam', c: '#ffb03a' },
          { t: 'Start the ladder', s: this.active ? 'Ladder live' : `Finish pays ${PAY.job} dollars`, act: () => this.startLadder() },
        ],
      });
    } catch { /* phone optional */ }
    this.spawnPeds();
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 21; }

  private tapShiftInfo(): any {
    try { return this.game.feature<{ debug(): any }>('BreweryTapShift')?.debug?.() ?? null; } catch { return null; }
  }
  private businessInfo(): any {
    try { return (this.game as any).businesses?.debug?.() ?? null; } catch { return null; }
  }

  private buildBar() {
    const parts: THREE.BufferGeometry[] = [];
    const W = CX - 1.2; // stone front face (east, toward the road / camera)
    // stone front: wall, quoins, timber beam, roof slab, counter, taps
    part(parts, new THREE.BoxGeometry(0.6, 5.0, 17), 0x8d8578, W - 0.3, 2.5, CZ);
    for (let k = 0; k < 5; k++) {
      part(parts, new THREE.BoxGeometry(0.7, 5.0, 0.9), k % 2 ? 0x7d7466 : 0x9a9284, W - 0.3, 2.5, CZ - 7.6 + k * 3.8);
      part(parts, new THREE.BoxGeometry(0.7, 0.35, 17.4), 0x6b5f4c, W - 0.3, 0.18, CZ);
    }
    part(parts, new THREE.BoxGeometry(1.0, 0.35, 17.6), 0x5a3a1e, W - 0.3, 5.18, CZ); // beam
    part(parts, new THREE.BoxGeometry(2.6, 0.18, 18.2), 0x7a4a2e, W - 0.5, 5.45, CZ); // roof overhang
    part(parts, new THREE.BoxGeometry(1.2, 1.05, 10.8), 0x7a4e28, CX + 2.2, 0.53, CZ); // counter
    part(parts, new THREE.BoxGeometry(1.5, 0.08, 11.2), 0x4e3018, CX + 2.2, 1.09, CZ);
    part(parts, new THREE.BoxGeometry(0.14, 0.16, 10.8), 0x5a3a1e, CX + 1.7, 2.0, CZ); // tap beam on three posts (open: the barrels behind stay in view)
    for (const k of [-5.3, 0, 5.3]) part(parts, new THREE.BoxGeometry(0.14, 1.9, 0.14), 0x5a3a1e, CX + 1.7, 1.05, CZ + k);
    // the house behind the front: walls, flat roof with a rim, brick chimney, two copper brewing kettles beside it
    part(parts, new THREE.BoxGeometry(6.4, 4.7, 16.4), 0x7a5a48, W - 3.8, 2.35, CZ);
    part(parts, new THREE.BoxGeometry(6.9, 0.3, 16.9), 0x4e4238, W - 3.8, 4.85, CZ);
    part(parts, new THREE.BoxGeometry(1.1, 3.4, 1.1), 0x8a4632, W - 5.4, 6.4, CZ - 5);
    part(parts, new THREE.BoxGeometry(1.4, 0.25, 1.4), 0x5a3a2e, W - 5.4, 8.1, CZ - 5);
    for (const k of [1.2, 4.6]) {
      part(parts, new THREE.CylinderGeometry(1.25, 1.25, 1.6, 20), 0xb8703a, W - 3.6, 5.8, CZ + k);
      part(parts, new THREE.ConeGeometry(1.25, 0.9, 20), 0xc98248, W - 3.6, 7.05, CZ + k);
      part(parts, new THREE.CylinderGeometry(0.16, 0.16, 1.1, 10), 0xc98248, W - 3.6, 7.8, CZ + k);
    }
    for (let i = 0; i < COUNT; i++) {
      const z = TAP_Z(i), tx = CX + 1.9; // copper tap body on the counter
      part(parts, new THREE.CylinderGeometry(0.05, 0.05, 0.5, 8), 0xb87333, tx, 1.34, z);
      part(parts, new THREE.BoxGeometry(0.18, 0.15, 0.18), HANDLE_COLOURS[i], tx, 1.62, z);
      part(parts, new THREE.BoxGeometry(0.4, 0.05, 0.06), 0xb87333, tx + 0.2, 1.22, z); // spout east
      part(parts, new THREE.BoxGeometry(0.55, 0.05, 0.55), 0x8a5426, TAP_X, 0.03, z); // foot pad
    }
    // barrels tucked against the front, behind the counter
    for (let i = 0; i < 4; i++) {
      part(parts, new THREE.CylinderGeometry(0.42, 0.42, 0.95, 12), i % 2 ? 0x8a5a30 : 0x6e4522, CX - 0.6, 0.48, CZ - 6 + i * 4);
      part(parts, new THREE.CylinderGeometry(0.14, 0.14, 0.18, 8), 0x9aa2aa, CX - 0.6, 1.05, CZ - 6 + i * 4);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.name = 'tap-ladder-taproom'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // warm windows on the east face (unique emissive material, no new lights)
    for (const z of [CZ - 5.6, CZ + 5.6]) {
      const win = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 1.6), this.windowMat);
      win.position.set(W + 0.02, 3.1, z); win.rotation.y = Math.PI / 2; win.name = 'tap-ladder-window';
      this.group.add(win);
    }
    // gold BREW neon + warm lamps, barrel yard and crates at both ends of the front
    try {
      props.add(this.group, 'neon', { x: W + 0.15, y: 4.0, z: CZ, rotY: Math.PI / 2, text: 'BREW', color: 0xffc832 });
      props.add(this.group, 'lamp', { x: CX + 4.5, z: CZ + 9.5, color: 0xffc07a });
      props.add(this.group, 'lamp', { x: CX + 4.5, z: CZ - 9.5, color: 0xffc07a });
      props.add(this.group, 'barrels', { x: CX + 5.5, z: CZ + 10.5, rotY: 0.3, color: 0x8a5a30 });
      props.add(this.group, 'barrels', { x: CX + 5.5, z: CZ - 10.5, rotY: -0.2, color: 0x8a5a30 });
      props.add(this.group, 'crates', { x: CX + 3, z: CZ + 10.5, rotY: 0.15, color: 0x9a7a4a });
      props.add(this.group, 'crates', { x: CX + 3, z: CZ - 10.5, rotY: -0.1, color: 0x9a7a4a });
    } catch { /* props optional */ }
  }

  private spawnPeds() {
    for (let i = 0; i < 4; i++) {
      try {
        const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
        m.applyLook(randomLook(i === 3 ? 'worker' : 'casual', i % 2 === 1, () => 0.31 + i * 0.13));
        // brewer (3) behind the counter; customers east of the taps, facing west (-x)
        m.object.position.set(i === 3 ? CX + 1.2 : TAP_X, 0, i === 3 ? CZ : TAP_Z(i));
        m.object.rotation.y = i === 3 ? Math.PI / 2 : -Math.PI / 2; // the brewer faces the guests
        m.object.visible = false;
        m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
        this.group.add(m.object);
        this.peds.push(m);
      } catch { /* ped optional */ }
    }
  }

  private startLadder() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 9) { this.game.hud.toast('TAP LADDER', 'Go to the brewery tap bar first'); return; }
    if (!this.openCached) { this.game.hud.toast('BREWERY CLOSED', 'Tap ladder runs 11:00-21:00'); return; }
    this.active = true; this.foam = 0; this.pourProgress = 0; this.foamOver = false; this.risingUntil = -1;
    this.done = 0; this.poured = 0; this.lost = 0; this.pulses = 0; this.timeLeft = LADDER_SECONDS;
    this.order = [0, 1, 2, 3, 4];
    for (let i = this.order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = this.order[i]; this.order[i] = this.order[j]; this.order[j] = tmp;
    }
    this.showCurrent();
    this.game.bus.emit('mission', { kind: 'start', id: 'brewery-tap-ladder', text: 'Pulse 5 taps - pour only counts while the foam is rising' });
    const shift = this.tapShiftInfo();
    this.game.hud.toast('TAP LADDER!', `Pulse the taps - watch the foam, don't spill - finish pays ${PAY.job} dollars${shift?.active ? ' (tap shift busy too)' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
  }

  private showCurrent() {
    const tap = this.order[this.done] ?? 0;
    this.blip.x = TAP_X; this.blip.z = TAP_Z(tap);
    this.blip.color = this.foamOver ? '#ff5a3a' : '#ffb03a';
    this.blip.size = 9;
    this.ring.set(this.blip.x, 0.06, this.blip.z, 1.8);
    this.ring.setColor(this.foamOver ? 0xff5a3a : 0xffb03a);
    this.ring.setVisible(true);
    this.pint.position.set(CX + 2.3, 1.28, TAP_Z(tap)); this.pint.visible = !this.foamOver;
    this.updateFoamVisual();
    for (let k = 0; k < this.peds.length; k++) {
      if (k === 3) { this.peds[k].object.position.set(CX + 1.2, 0, CZ); this.peds[k].object.rotation.y = Math.PI / 2; this.peds[k].object.visible = true; continue; }
      const idx = this.order[this.done + k];
      if (idx === undefined) { this.peds[k].object.visible = false; continue; }
      this.peds[k].object.position.set(TAP_X, 0, TAP_Z(idx));
      this.peds[k].object.rotation.y = -Math.PI / 2;
      this.peds[k].object.visible = true;
    }
  }

  private updateFoamVisual() {
    const tap = this.order[this.done] ?? 0;
    if (Math.abs(this.foam - this.lastFoamShown) < 0.01 && this.foam > 0) return;
    this.lastFoamShown = this.foam;
    if (this.foam > 0.02) {
      this.foamBlob.set(CX + 2.3, 1.3 + this.foam * 0.16, TAP_Z(tap), 0.16 + this.foam * 0.38);
      this.foamBlob.setColor(0xfff2c0); this.foamBlob.setVisible(true);
    } else {
      try { this.foamBlob.setVisible(false); } catch { /* gone */ }
    }
  }

  /** One tap of the tap: foam jumps and rises for 0.35 s; the pour only
   *  counts in that window (10 Hz step), so holding a bar does nothing. */
  private pour() {
    if (!this.active || this.foamOver) return;
    this.pulses++;
    this.foam = Math.min(1, this.foam + 0.28);
    this.risingUntil = this.game.time + 0.35;
    this.updateFoamVisual();
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.35, position: new THREE.Vector3(this.blip.x, 1, this.blip.z) }); } catch { /* optional */ }
    if (this.foam >= 1) this.triggerSpill();
  }

  /** 10 Hz foam physics, only while a pour is live. */
  private stepFoam(dt: number) {
    if (!this.active || this.foamOver || (this.foam <= 0 && this.pourProgress <= 0 && this.game.time >= this.risingUntil)) return;
    this.foamAcc += dt;
    while (this.foamAcc >= 0.1) {
      this.foamAcc -= 0.1;
      if (this.game.time < this.risingUntil) { this.pourProgress += 0.09; this.foam = Math.min(1, this.foam + 0.01); }
      else this.foam = Math.max(0, this.foam - 0.05);
      if (this.foam >= 1) { this.triggerSpill(); return; }
      if (this.pourProgress >= 1) { this.completePour(); return; }
    }
    this.updateFoamVisual();
  }

  private completePour() {
    const perfect = this.foam >= 0.55 && this.foam < 0.95;
    const pay = perfect ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'brewery tap ladder pour' });
    this.game.hud.toast(`TAP ${this.done + 1}/${COUNT}`, `+${pay} dollars${perfect ? ' - high foam head, double!' : ' - poured, foam settled'}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.blip.x, 1, this.blip.z) }); } catch { /* optional */ }
    this.poured++; this.foam = 0; this.pourProgress = 0; this.risingUntil = -1;
    this.advance();
  }

  private triggerSpill() {
    this.foam = 1; this.foamOver = true; this.foamLeft = FOAM_SECONDS; this.risingUntil = -1;
    this.showCurrent();
    this.game.hud.toast('FOAM SPILLED!', `Head hit 100% - tap to wipe it, or lose the tap in ${FOAM_SECONDS}s`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.45, position: new THREE.Vector3(this.blip.x, 1, this.blip.z) }); } catch { /* optional */ }
  }

  private wipe() {
    if (!this.active || !this.foamOver) return;
    this.foamOver = false; this.foam = 0.3; this.pourProgress = Math.max(0, this.pourProgress - 0.2);
    this.game.hud.toast('TAP WIPED', 'Spill cleared - pulse the tap again, gently');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.blip.x, 1, this.blip.z) }); } catch { /* optional */ }
    this.showCurrent();
  }

  private loseTap() {
    this.lost++; this.foamOver = false; this.foam = 0; this.pourProgress = 0;
    try { this.foamBlob.setVisible(false); } catch { /* gone */ }
    this.game.hud.toast('TAP LOST', 'The foam ran over - no pay for this tap');
    this.advance();
  }

  private advance() {
    this.done++;
    if (this.done >= COUNT) { this.finishLadder(); return; }
    this.showCurrent();
  }

  private finishLadder() {
    this.ladders++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'brewery tap ladder complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'brewery-tap-ladder', text: `${this.poured} taps poured, ${this.lost} lost - +${PAY.job} dollars` });
    this.game.hud.toast('LADDER BANKED!', `${this.poured}/${COUNT} poured, ${this.lost} lost - +${PAY.job} dollars`);
    this.creditFront();
    this.endLadder(true);
  }

  /** One day of brewery front income: Businesses stash if a brewery front is owned, else local ledger. */
  private creditFront() {
    this.frontDays++;
    try {
      const biz = (this.game as any).businesses as any;
      if (biz) {
        if (typeof biz.addIncome === 'function') { biz.addIncome('brewery', FRONT_INCOME); return; }
        if (typeof biz.creditFront === 'function') { biz.creditFront('brewery', FRONT_INCOME); return; }
        const owned = biz.owned as Map<string, { stash: number }> | undefined;
        if (owned instanceof Map && owned.has('brewery')) {
          const st = owned.get('brewery')!;
          st.stash = Math.min(FRONT_INCOME * STASH_DAYS, (st.stash || 0) + FRONT_INCOME);
          if (typeof biz.save === 'function') biz.save();
          this.game.hud.toast('FRONT INCOME', `+${FRONT_INCOME} dollars added to the brewery stash`);
          return;
        }
      }
    } catch { /* businesses optional */ }
    this.game.hud.toast('FRONT INCOME', `+${FRONT_INCOME} dollars a day banked for the brewery front`);
  }

  private endLadder(ok = false, why = '') {
    if (!this.active) return;
    this.active = false; this.foam = 0; this.pourProgress = 0; this.foamOver = false; this.risingUntil = -1;
    try { this.ring.setVisible(false); this.foamBlob.setVisible(false); } catch { /* gone */ }
    this.pint.visible = false;
    for (const m of this.peds) m.object.visible = false;
    this.setHud('');
    if (!ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'brewery-tap-ladder', text: why }); this.game.hud.toast('LADDER OVER', why); }
  }


  private waitBase: ({ x: number; y: number; z: number; yaw: number } | null)[] = [];
  private breathePeople(items: readonly (CharacterModel | { model: CharacterModel })[], dt: number) {
    const cam = this.game.gfx.camera.position;
    const t = this.game.time;
    for (let i = 0; i < items.length; i++) {
      const item = items[i]; if (!item) continue;
      const m = 'model' in item ? item.model : item;
      const o = m.object;
      if (!o.visible) continue;
      const dx = cam.x - o.position.x, dz = cam.z - o.position.z;
      let b = this.waitBase[i];
      if (!b || Math.abs(o.position.x - b.x) > 0.5 || Math.abs(o.position.z - b.z) > 0.5) {
        b = { x: o.position.x, y: o.position.y, z: o.position.z, yaw: o.rotation.y };
        this.waitBase[i] = b;
      }
      if (dx * dx + dz * dz > 3600) {
        if (o.rotation.x !== 0 || o.rotation.y !== b.yaw || o.position.y !== b.y) { o.rotation.x = 0; o.rotation.y = b.yaw; o.position.y = b.y; }
        continue;
      }
      try { if (m.current !== 'idle') m.play('idle', 0.15); } catch { /* clip optional */ }
      const ph = i * 1.37;
      if (i % 4 === 2) { o.rotation.y = b.yaw + Math.sin(t * 0.7 + ph) * 0.03; o.rotation.x = 0.09 + Math.sin(t * 0.9 + ph) * 0.02; o.position.y = b.y + Math.sin(t * 1.2 + ph) * 0.006; }
      else if (i % 4 === 3) { o.rotation.y = b.yaw + Math.sin(t * 1.1 + ph) * 0.06; o.rotation.x = 0; o.position.y = b.y + Math.abs(Math.sin(t * 5.5 + ph)) * 0.045; }
      else { o.rotation.y = b.yaw + Math.sin(t * 1.3 + ph) * 0.11; o.rotation.x = 0; o.position.y = b.y + Math.sin(t * 1.05 + ph) * 0.009; }
      try { m.update(dt); } catch { /* not ready */ }
    }
  }

  private animateDrips() {
    for (let i = 0; i < this.drips.length; i++) {
      const ph = (this.game.time * 1.6 + i * 0.37) % 1;
      this.drips[i].set(CX + 2.3, 1.18 - ph * 0.16, TAP_Z(i), 0.04 + ph * 0.02);
      this.drips[i].setVisible(true);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    // 1 Hz poll: cache opening hours (cheap, and honours the phone budget).
    this.pollAcc += dt;
    if (this.pollAcc >= 1) { this.pollAcc = 0; this.openCached = this.openHours(); }
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) return;
    this.signMat.emissiveIntensity = this.openCached ? 0.6 + Math.sin(this.game.time * 3) * 0.3 : 0.2;
    const p = this.game.player.position;

    if (!this.active) {
      if (camNear) {
        this.ring.set(CX, 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
        this.ring.setColor(0xffb03a); this.ring.setVisible(true);
        this.animateDrips();
        if (this.openCached) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffb03a'; this.blip.size = 8; this.game.frameBlips.push(this.blip); }
      }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'brewery-tap-ladder-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: this.openCached ? `Start tap ladder - 5 taps, finish pays ${PAY.job} dollars` : 'Brewery closed - tap ladder 11:00-21:00',
          act: () => this.startLadder(),
        });
      }
      this.setHud(camNear ? `TAP LADDER - pulse the foam, don't spill - 5 taps, all 5 pay ${PAY.job} dollars - 11:00-21:00` : '');
      const near60 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 3600;
      for (const m of this.peds) m.object.visible = near60;
      this.breathePeople(this.peds, dt);
      return;
    }

    this.timeLeft -= dt;
    if (this.foamOver) {
      this.foamLeft -= dt;
      this.pintMat.emissiveIntensity = 0.4 + Math.sin(this.game.time * 10) * 0.3;
      if (this.foamLeft <= 0) { this.loseTap(); return; }
    }
    this.stepFoam(dt);
    if (!this.active) return; // stepFoam may have completed the last tap
    if (this.timeLeft <= 0) { this.endLadder(false, `Out of time on tap ${this.done + 1} of ${COUNT}`); return; }
    this.game.frameBlips.push(this.blip);
    this.ring.set(this.blip.x, 0.06, this.blip.z, 1.8 + Math.sin(this.game.time * 5) * 0.25);
    this.animateDrips();
    this.breathePeople(this.peds, dt);
    const near = (p.x - this.blip.x) ** 2 + (p.z - this.blip.z) ** 2 < 12.25;
    if (near && !this.game.dead && !this.game.player.vehicle) {
      if (this.foamOver) {
        (this.game as any).interact?.offer({
          id: 'brewery-tap-ladder-wipe', x: this.blip.x, y: 1.3, z: this.blip.z, r: 3.5, priority: 7,
          label: `Wipe the spill - tap to clear it - ${Math.ceil(this.foamLeft)}s or lose the tap`,
          act: () => this.wipe(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'brewery-tap-ladder-pour', x: this.blip.x, y: 1.3, z: this.blip.z, r: 3.5, priority: 6,
          label: `Pulse tap ${this.done + 1}/${COUNT} - foam ${Math.round(this.foam * 100)}%, pour ${Math.round(this.pourProgress * 100)}% - stop before 100%`,
          act: () => this.pour(),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.foamOver
      ? `FOAM SPILLED - WIPE THE TAP - ${Math.ceil(this.foamLeft)}s or lose the tap - ${this.done}/${COUNT} done`
      : `TAP ${this.done + 1}/${COUNT} - FOAM ${Math.round(this.foam * 100)}% - POUR ${Math.round(this.pourProgress * 100)}% - ${mins}:${String(secs).padStart(2, '0')} - pulse, don't spill`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, done: this.done, poured: this.poured, lost: this.lost,
      foam: Math.round(this.foam * 100) / 100, pour: Math.round(this.pourProgress * 100) / 100, rising: this.game.time < this.risingUntil, foamOver: this.foamOver, pulses: this.pulses,
      foamLeft: Math.max(0, Math.round(this.foamLeft * 10) / 10),
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), ladders: this.ladders, frontDays: this.frontDays,
      peds: this.peds.length, open: this.openCached, tapShift: !!this.tapShiftInfo(), businesses: this.businessInfo()?.owned ?? 0,
      x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); this.foamBlob.remove(); for (const d of this.drips) d.remove(); } catch { /* already gone */ }
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) { try { this.game.removeVehicle(this.van); } catch { /* gone */ } this.van = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.pintMat.dispose(); this.signMat.dispose(); this.windowMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).breweryTapLadder;
  }
}
