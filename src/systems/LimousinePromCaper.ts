/**
 * S956 - Limousine Prom Caper. 18:00-23:00 a luxury limo waits at the
 * chapel stand on the pavement of street z = 164 at (376, 152), 12 m off
 * the road so the canopy stands clear of the lanes. Hiring it starts a 4-minute prom run: 4 blipped
 * guest houses in order, hold 1.5 s at each to pick up a guest (+PAY.petty,
 * half when the limo is rolling under 10 m/s - roll through for full pay).
 * A rival limo cuts the current house once a minute (costs 10 s). Pick up
 * all 4 to beat the rival and bank PAY.gig. No limo kind exists in
 * VEHICLE_SPECS, so the closest 'suv-luxury' kind is dressed as a limo,
 * falling back to 'sedan'.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import type { Driver } from '../ai/Driver';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

const CX = 376, CZ = 152;
const OPEN_H = 18, CLOSE_H = 23;
const RUN_S = 240;
const HOLD_S = 1.5;
const NEAR = 400;
const HOUSES: readonly (readonly [number, number])[] = [
  [344, 152], [388, 152], [400, 152], [376, 135],
];
const NAMES = ['Marigold House', 'Palm Court', 'The Gilded Gate', 'Sunset Terrace'];

export class LimousinePromCaper implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private limoRing: InstHandle;
  private houseRing: InstHandle;
  private houseBeam: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private phase: 'idle' | 'running' = 'idle';
  private limo: Vehicle | null = null;
  private rival: Vehicle | null = null;
  private rivalDriver: Driver | null = null;
  private guests: CharacterModel[] = [];
  private idx = 0;
  private picked = 0;
  private stolen = 0;
  private timeLeft = 0;
  private rivalCutT = 60;
  private cooldown = 0;
  private respawnCd = 0;
  private chapelFound = false;
  private myGeos: THREE.BufferGeometry[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ff7ad9', size: 10 };
  private disposed = false;

  constructor(private game: Game) {
    (game as any).limousinePromCaper = this;
    this.group.name = 'limousine-prom-caper';
    game.gfx.scene.add(this.group);
    try { this.chapelFound = !!this.game.feature?.('RoomWeddingChapel'); } catch { this.chapelFound = false; }
    this.buildDressing();
    this.limoRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0xffd23f, owner: this.group });
    this.houseRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0xff7ad9, owner: this.group });
    this.houseBeam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.6, sy: 26, sz: 1.6, color: 0xff7ad9, owner: this.group });
    this.houseRing.setVisible(false);
    this.houseBeam.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffc4ec;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false); });
    this.spawnGuests();
  }

  debug() {
    return {
      active: this.phase === 'running', visible: this.group.visible,
      phase: this.phase, house: this.idx, picked: this.picked, stolen: this.stolen,
      limo: !!this.limo, rival: !!this.rival, chapelFound: this.chapelFound,
      timeLeft: Math.round(this.timeLeft),
      limoDist: this.limo ? Math.round(Math.hypot(this.limo.position.x - CX, this.limo.position.z - CZ)) : -1,
    };
  }

  busy() { return this.phase === 'running'; }

  private open() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private limoKind(): string {
    if ('limo' in VEHICLE_SPECS) return 'limo';
    if ('luxury' in VEHICLE_SPECS) return 'luxury';
    return 'suv-luxury' in VEHICLE_SPECS ? 'suv-luxury' : 'sedan';
  }

  private buildDressing() {
    const parts: THREE.BufferGeometry[] = [];
    const mk = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(g);
    };
    // Chapel stand on the pavement, north of the road (negative z offsets
    // only: CZ + anything past +1 would stand in the z = 164 lanes).
    for (let i = 0; i < 4; i++) mk(0.3, 3.2, 0.3, CX - 7 + i * 4.6, 1.6, CZ - 1);
    mk(16, 0.25, 2.2, CX + 2, 3.3, CZ - 1);
    mk(16, 0.7, 0.2, CX + 2, 2.9, CZ - 2.1);
    for (let i = 0; i < 5; i++) mk(0.35, 2.6, 0.35, CX - 9 + i * 4.5, 1.3, CZ - 8);
    mk(18.5, 0.25, 0.25, CX - 9, 2.65, CZ - 8);
    mk(0.9, 1.2, 0.9, CX - 4.5, 0.6, CZ - 5);
    mk(0.9, 1.2, 0.9, CX - 3.4, 0.6, CZ - 5);
    mk(0.9, 1.2, 0.9, CX + 4.5, 0.6, CZ - 5);
    props.add(this.group, 'stall', { x: CX - 11, z: CZ - 3, rotY: Math.PI, text: 'PROM LIMO', color: 0xff7ad9 });
    props.add(this.group, 'neon', { x: CX + 11, y: 4.2, z: CZ - 2, rotY: Math.PI, text: 'PROM', color: 0xff7ad9 });
    props.add(this.group, 'lamp', { x: CX - 11, z: CZ - 8 });
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x3a2440, roughness: 0.6, metalness: 0.5, emissive: 0x2a0f2a, emissiveIntensity: 0.4 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    const arch = new THREE.Mesh(new THREE.BoxGeometry(6, 0.4, 0.4), mats.std({ color: 0xd4af37, roughness: 0.3, metalness: 0.9, emissive: 0x554400, emissiveIntensity: 0.6 }));
    arch.position.set(CX + 2, 3.6, CZ - 1); arch.castShadow = false;
    this.group.add(arch);
    this.myGeos.push(arch.geometry);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private dressLimo(v: Vehicle) {
    const bottle = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.55, 8), mats.std({ color: 0xd4af37, roughness: 0.2, metalness: 0.9, emissive: 0x665500, emissiveIntensity: 0.7 }));
    bottle.position.set(0.7, 1.55, 0.8); bottle.castShadow = false;
    v.mesh.add(bottle); this.myGeos.push(bottle.geometry);
    const bouquet = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 6), mats.std({ color: 0xff5da2, roughness: 0.7, emissive: 0x661133, emissiveIntensity: 0.5 }));
    bouquet.position.set(-0.7, 1.55, 0.8); bouquet.castShadow = false;
    v.mesh.add(bouquet); this.myGeos.push(bouquet.geometry);
  }

  private spawnLimo() {
    if (this.limo && !this.limo.destroyed && this.game.vehicles.includes(this.limo)) return;
    this.clearLimoOnly();
    try {
      const v = this.game.spawnVehicle(this.limoKind(), new THREE.Vector3(CX, 0.9, CZ), Math.PI / 2, 0x101018);
      v.input.handbrake = true;
      this.dressLimo(v);
      this.limo = v;
    } catch { this.limo = null; }
  }

  private clearLimoOnly() {
    if (this.limo && !this.limo.destroyed && this.game.player.vehicle !== this.limo && this.game.vehicles.includes(this.limo)) {
      try { this.game.removeVehicle(this.limo); } catch { /* gone */ }
    }
    this.limo = null;
  }

  private spawnGuests() {
    this.clearGuests();
    for (let i = 0; i < HOUSES.length; i++) {
      const [x, z] = HOUSES[i];
      const female = i % 2 === 1;
      const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      m.applyLook(randomLook('business', female, () => 0.23 + i * 0.11));
      m.object.position.set(x, 0, z);
      m.object.rotation.y = Math.PI * 0.5;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.guests.push(m);
    }
  }

  private clearGuests() {
    for (const g of this.guests) this.group.remove(g.object);
    this.guests.length = 0;
  }

  private spawnRival() {
    try {
      this.rival = this.game.spawnVehicle(this.limoKind(), new THREE.Vector3(CX + 18, 0.9, CZ + 12), Math.PI / 4, 0x7a1020);
      const d = this.game.traffic.adopt(this.rival, 0.6);
      d.civilian = false; d.obeySignals = false; d.cruise = 22;
      const [x, z] = HOUSES[0];
      d.goal = new THREE.Vector3(x, 0, z);
      this.rivalDriver = d;
    } catch { this.rival = null; this.rivalDriver = null; }
  }

  private startRun() {
    if (this.phase !== 'idle' || !this.limo || this.limo.destroyed) return;
    this.limo.input.handbrake = false;
    this.phase = 'running'; this.idx = 0; this.picked = 0; this.stolen = 0;
    this.timeLeft = RUN_S; this.rivalCutT = 60;
    this.spawnGuests();
    this.spawnRival();
    try { this.game.wanted?.addHeat(40); } catch { /* wanted not ready */ }
    this.game.hud.toast('PROM RUN', `4 guests in 4 minutes - roll through each house at 10+ m/s for full pay - finish pays ${PAY.gig} dollars`);
    this.game.bus.emit('mission', { kind: 'start', id: 'limousine-prom-caper', text: 'Pick up 4 prom guests in 4 minutes' });
    this.game.bus.emit('mission', { kind: 'objective', id: 'limousine-prom-caper', text: `Head to ${NAMES[0]} - hold to pick up the guest` });
  }

  private pickup() {
    if (this.phase !== 'running' || this.idx >= HOUSES.length) return;
    const [x, z] = HOUSES[this.idx];
    const p = this.game.player.position;
    if (Math.hypot(p.x - x, p.z - z) > 9) return;
    const sp = this.game.player.vehicle ? Math.abs(this.game.player.vehicle.speed) : 99;
    const slow = sp < 10;
    const pay = slow ? Math.floor(PAY.petty / 2) : PAY.petty;
    const guest = this.guests[this.idx];
    if (guest) guest.object.visible = false;
    this.picked++; this.idx++;
    this.game.bus.emit('cash', { amount: pay, reason: 'prom-guest-pickup' });
    try {
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(x, 1, z) });
    } catch { /* no audio */ }
    this.game.hud.toast(`GUEST ${this.picked}/4 PICKED UP`, slow ? `Too slow - half pay, +${pay} dollars` : `Champagne and bouquet - +${pay} dollars`);
    if (this.idx >= HOUSES.length) { this.endRun(true); return; }
    const [nx, nz] = HOUSES[this.idx];
    if (this.rivalDriver) this.rivalDriver.goal = new THREE.Vector3(nx, 0, nz);
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'limousine-prom-caper', text: `Guest ${this.picked}/4 aboard - next: ${NAMES[this.idx]}` });
  }

  private cutHouse() {
    if (this.idx >= HOUSES.length) return;
    const [x, z] = HOUSES[this.idx];
    const guest = this.guests[this.idx];
    if (guest) guest.object.visible = false;
    this.stolen++; this.idx++;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast('RIVAL CUT THE HOUSE', `Rival chauffeur got to ${NAMES[this.idx - 1]} first -10 seconds`);
    if (this.idx >= HOUSES.length) { this.endRun(this.picked >= 3); return; }
    const [nx, nz] = HOUSES[this.idx];
    if (this.rivalDriver) this.rivalDriver.goal = new THREE.Vector3(nx, 0, nz);
  }

  private endRun(win: boolean) {
    if (this.phase === 'idle') return;
    this.phase = 'idle'; this.cooldown = 20; this.idx = 0;
    this.houseRing.setVisible(false); this.houseBeam.setVisible(false);
    if (win) {
      const full = this.picked >= 4;
      const pay = full ? PAY.gig : PAY.job;
      this.game.bus.emit('cash', { amount: pay, reason: 'limousine-prom-caper' });
      try { this.game.wanted?.addHeat(-40); } catch { /* wanted not ready */ }
      this.game.bus.emit('mission', { kind: 'pass', id: 'limousine-prom-caper', text: full ? `All 4 guests aboard - +${pay} dollars, rival beaten` : `${this.picked}/4 guests - +${pay} dollars` });
      this.game.hud.toast(full ? 'PROM RUN WON' : 'PROM RUN DONE', full ? `+${pay} dollars - all 4 guests, rival beaten` : `${this.picked}/4 guests - +${pay} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'limousine-prom-caper', text: `Prom run failed - ${this.picked}/4 guests aboard` });
      this.game.hud.toast('PROM RUN FAILED', `${this.picked}/4 guests aboard - the rival took the night`);
    }
    if (this.rivalDriver && this.rival) { try { this.game.traffic.release(this.rival); } catch { /* gone */ } }
    if (this.rival && !this.rival.destroyed && this.game.player.vehicle !== this.rival && this.game.vehicles.includes(this.rival)) {
      try { this.game.removeVehicle(this.rival); } catch { /* gone */ }
    }
    this.rival = null; this.rivalDriver = null;
    this.clearGuests();
    if (this.limo && !this.limo.destroyed && this.game.player.vehicle !== this.limo && this.game.vehicles.includes(this.limo)) {
      try { this.game.removeVehicle(this.limo); } catch { /* gone */ }
    }
    this.limo = null;
    this.respawnCd = 5;
    this.setHud('');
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

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const far = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    if (this.phase === 'idle' && far) {
      this.group.visible = false; this.limoRing.setVisible(false);
      this.houseRing.setVisible(false); this.houseBeam.setVisible(false);
      this.setHud(''); return;
    }
    this.group.visible = true;
    const isOpen = this.open();
    const p = this.game.player?.position;
    const interact = (this.game as any).interact;

    if (this.phase === 'idle') {
      if (this.cooldown > 0) this.cooldown -= dt;
      if (this.respawnCd > 0) this.respawnCd -= dt;
      if (isOpen && this.cooldown <= 0 && this.respawnCd <= 0) this.spawnLimo();
      const limoAlive = !!this.limo && !this.limo.destroyed && this.game.vehicles.includes(this.limo);
      if (!limoAlive && isOpen && this.respawnCd <= 0 && this.cooldown <= 0) this.respawnCd = 8;
      this.limoRing.setVisible(isOpen && limoAlive && !!p && Math.hypot(p.x - CX, p.z - CZ) < 40);
      if (this.limo && this.limoRing.visible) this.limoRing.set(this.limo.position.x, 0.06, this.limo.position.z, 4 + Math.sin(this.game.time * 3) * 0.4);
      if (p && isOpen && limoAlive && !this.game.dead && Math.hypot(p.x - this.limo!.position.x, p.z - this.limo!.position.z) < 8) {
        interact?.offer({
          id: 'limousine-prom-caper-hire', x: this.limo!.position.x, y: 1, z: this.limo!.position.z, r: 8, priority: 5, vehicleOk: true,
          label: `Hire the limo - 4 prom guests, 4 minutes, finish pays ${PAY.gig} dollars`,
          act: () => this.startRun(),
        });
      }
      this.setHud(isOpen
        ? (limoAlive ? 'PROM LIMO - hire it at the chapel stand' : 'PROM LIMO - limo rolling in')
        : `PROM LIMO 18:00-23:00 - now ${Math.floor(this.game.gfx.timeOfDay)}:00`);
      this.breathePeople(this.guests, dt);
      return;
    }

    // running: one blip, one ring, one beam - all on the current guest house
    this.timeLeft -= dt;
    const limo = this.limo;
    if (!limo || limo.destroyed || !this.game.vehicles.includes(limo)) { this.endRun(false); return; }
    if (this.timeLeft <= 0) { this.endRun(false); return; }
    if (this.idx >= HOUSES.length) { this.endRun(this.picked >= 3); return; }
    const [x, z] = HOUSES[this.idx];
    this.blip.x = x; this.blip.z = z;
    this.game.frameBlips.push(this.blip);
    this.houseRing.set(x, 0.06, z, 4 + Math.sin(this.game.time * 4) * 0.5);
    this.houseRing.setVisible(true);
    this.houseBeam.setTRS(x, 0, z, 1.6, 26, 1.6);
    this.houseBeam.setVisible(true);
    if (p && !this.game.dead && Math.hypot(p.x - x, p.z - z) < 9) {
      interact?.offer({
        id: `limousine-prom-caper-guest-${this.idx}`, x, y: 1, z, r: 9, priority: 7, hold: HOLD_S, vehicleOk: true,
        label: `Pick up ${NAMES[this.idx]} guest ${this.idx + 1}/4 - hold 1.5s - roll at 10+ m/s for full ${PAY.petty} dollars`,
        act: () => this.pickup(),
      });
    }
    this.rivalCutT -= dt;
    if (this.rivalCutT <= 0) { this.rivalCutT = 60; this.cutHouse(); }
    for (const g of this.guests) if (g.object.visible && Math.hypot(cam.x - g.object.position.x, cam.z - g.object.position.z) < 150) g.update(dt);
    const rivalTxt = this.rival && !this.rival.destroyed ? ` - rival ${Math.round(Math.hypot(this.rival.position.x - x, this.rival.position.z - z))}m away` : '';
    this.setHud(`PROM RUN ${Math.ceil(this.timeLeft)}s - guests ${this.picked}/4${this.stolen ? ` - cut ${this.stolen}` : ''} - next: ${NAMES[this.idx]} (${Math.round(Math.hypot((p?.x ?? 0) - x, (p?.z ?? 0) - z))}m) - rival cuts in ${Math.ceil(this.rivalCutT)}s${rivalTxt}`);
  }

  dispose() {
    this.disposed = true;
    if (this.phase === 'running') this.phase = 'idle';
    if (this.rivalDriver && this.rival) { try { this.game.traffic.release(this.rival); } catch { /* gone */ } }
    for (const v of [this.rival, this.limo]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v && this.game.vehicles.includes(v)) {
        try { this.game.removeVehicle(v); } catch { /* gone */ }
      }
    }
    this.rival = null; this.limo = null;
    this.clearGuests();
    this.limoRing.remove();
    this.houseRing.remove();
    this.houseBeam.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry && !this.myGeos.includes(m.geometry)) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).limousinePromCaper;
  }
}
