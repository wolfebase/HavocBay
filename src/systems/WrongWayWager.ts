import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { props } from '../render/PropKit';

/**
 * S1345/S1677 - Wrong-Way Wager. A one-way street (z = -246, legal flow east) becomes
 * a pot you can fold: five westbound checkpoints build a shared pot (plus a trickle
 * for staying wrong-way, near-misses double it). Each checkpoint draws heat, so a
 * cop sighting is your cue to FOLD and bank half while clearing 10 heat. Hit all
 * five and the full run pays double; crash or get towed and the pot is lost.
 * At most 4 traffic cars + 1 tow car.
 */
const CX = 41, CZ = -246, NEAR = 300;
const WAGER_S = 180, TOW_S = 90, RATE = 5, NEAR_M = 2.2;
const CP_COUNT = 8, CP_SPACING = 35, CP_RADIUS = 7;
const KINDS = ['sedan', 'hatchback-sports', 'suv', 'taxi', 'sedan-sports'];
const COLORS = [0xc8ccd2, 0x2a6fd8, 0xd8b02a, 0x3a3f47, 0x7a2a3a];
const _lv = { x: 0, y: 0, z: 0 };

interface TrafficEntry { car: Vehicle; owned: boolean; cd: number; }

export class WrongWayWager implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private pot = 0;
  private streak = 0;
  private timeLeft = 0;
  private nearMisses = 0;
  private best = 0;
  private wrong = false;
  private acc = 0;
  private hornCd = 0;
  private tow: Vehicle | null = null;
  private towRetry = 0;
  private towCd = 0;
  private traffic: TrafficEntry[] = [];
  private spawned = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ring!: InstHandle;
  private beam!: InstHandle;
  private arrowMesh: THREE.Mesh | null = null;
  private arrowGeo: THREE.BufferGeometry | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ff5a3a', size: 10 };
  private hit: boolean[] = [];
  private cpIndex = 0;
  private copSeen = false;
  private cpRings: InstHandle[] = [];
  private cpBeams: InstHandle[] = [];
  private potMesh: THREE.Mesh | null = null;
  private potGeo: THREE.BufferGeometry | null = null;
  private shownPot = -1;

  constructor(private game: Game) {
    (game as any).wrongWayWager = this;
    this.group.name = 'wrong-way-wager';
    this.game.gfx.scene.add(this.group);
    this.load();
    this.buildArrows();
    this.buildCheckpoints();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3.4, color: 0xff5a3a, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 3, sy: 26, sz: 3, color: 0xff5a3a, owner: this.group });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ + 10.5, rotY: Math.PI, text: 'WRONG WAY', color: 0xff5a3a });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb08a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.setHud('');
    this.game.bus.on('impact', (e) => {
      if (this.disposed || !this.active || !e.vehicle || e.vehicle !== this.game.player.vehicle) return;
      if (e.force > e.vehicle.spec.mass * 50) this.endRun('crash');
    });
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endRun('stop'); });
  }

  private load() {
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-wrong-way-wager') ?? '{}').best) || 0; } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-wrong-way-wager', JSON.stringify({ best: this.best })); } catch { /* private mode */ }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }
  private sound(path: string, x: number, z: number) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(x, 1, z) }); } catch { /* no audio */ }
  }
  private addHeat(h: number) {
    try { this.game.wanted?.addHeat(h); } catch { /* wanted optional */ }
  }

  private buildArrows() {
    // Green legal-flow arrows pointing east along the one-way, like the gauntlet.
    const shaft = new THREE.BoxGeometry(1.3, 0.09, 2.4).toNonIndexed();
    const head = new THREE.BoxGeometry(3.2, 0.09, 1.5).toNonIndexed();
    head.translate(0, 0, 1.6);
    const arrow = mergeGeometries([shaft, head], false);
    shaft.dispose(); head.dispose();
    if (!arrow) return;
    const parts: THREE.BufferGeometry[] = [];
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    q.setFromAxisAngle(up, Math.PI / 2); // +x flow
    for (let a = -3; a <= 3; a++) {
      const g = arrow.clone().applyMatrix4(m.compose(new THREE.Vector3(CX + a * 28, 0.07, CZ + 3.5), q, new THREE.Vector3(1, 1, 1))).toNonIndexed();
      parts.push(g);
    }
    arrow.dispose();
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.arrowGeo = geo;
    this.arrowMesh = new THREE.Mesh(geo, mats.std({ color: 0x2fd66a, emissive: 0x0d7a34, emissiveIntensity: 0.9, roughness: 0.6 }));
    this.arrowMesh.castShadow = false;
    this.arrowMesh.matrixAutoUpdate = false;
    this.arrowMesh.updateMatrix();
    this.group.add(this.arrowMesh);
  }

  private cpX(i: number) { return CX - CP_SPACING * (i + 1); }
  private buildCheckpoints() {
    for (let i = 0; i < CP_COUNT; i++) {
      this.cpRings.push(inst.add('ring', { x: this.cpX(i), y: 0.06, z: CZ, scale: 2.8, color: 0xff5a3a, owner: this.group }));
      this.cpBeams.push(inst.add('beam', { x: this.cpX(i), y: 0, z: CZ, sx: 2.4, sy: 22, sz: 2.4, color: 0xffd23f, owner: this.group }));
    }
    this.potGeo = new THREE.CylinderGeometry(0.7, 0.9, 1, 12);
    this.potMesh = new THREE.Mesh(this.potGeo, mats.basic({ color: 0xffd23f }));
    this.potMesh.position.set(CX, 0.18, CZ + 11.5);
    this.potMesh.castShadow = false;
    this.group.add(this.potMesh);
    this.refreshCpMarkers();
  }
  private refreshCpMarkers() {
    for (let i = 0; i < CP_COUNT; i++) {
      const done = this.hit[i];
      this.cpRings[i].setColor(done ? 0x2fd66a : i === this.cpIndex ? 0xffd23f : 0xff5a3a);
      this.cpRings[i].setVisible(true);
      this.cpBeams[i].setVisible(!done && i === this.cpIndex);
    }
    this.updatePotMesh();
  }
  private updatePotMesh() {
    if (!this.potMesh || this.pot === this.shownPot) return;
    this.shownPot = this.pot;
    const h = this.pot <= 0 ? 0.35 : Math.min(4, 0.35 + this.pot / 120);
    this.potMesh.scale.set(1, h, 1);
    this.potMesh.position.y = h / 2;
  }

  start() { this.startRun(); }
  stop() { if (this.active) this.endRun('stop'); }

  private startRun() {
    if (this.active || this.game.dead) return;
    if (!this.game.player.vehicle) {
      this.game.hud.toast('WRONG-WAY WAGER', 'Get in a car first, then start the wager');
      return;
    }
    this.active = true;
    this.pot = 0; this.streak = 0; this.timeLeft = WAGER_S; this.nearMisses = 0;
    this.wrong = false; this.acc = 0; this.hornCd = 0; this.tow = null; this.towRetry = 0;
    this.hit = []; this.cpIndex = 0; this.copSeen = false;
    this.clearTraffic();
    this.adoptAmbient();
    this.topUpTraffic();
    this.refreshCpMarkers();
    this.game.bus.emit('mission', { kind: 'start', id: 'wrong-way-wager', text: `Wrong-way wager: ${CP_COUNT} checkpoints west - fold for half, finish for double` });
    this.game.hud.toast('WRONG-WAY WAGER', `Hit ${CP_COUNT} checkpoints WEST - fold banks half, finish pays double`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', CX, CZ);
  }

  private adoptAmbient() {
    // Reuse live traffic on the street first; only spawn local cars if it is thin.
    const list = this.game.vehicles as Vehicle[] | undefined;
    if (!list) return;
    const p = this.game.player.position;
    let n = 0;
    for (const v of list) {
      if (n >= 4 || this.traffic.length >= 4) break;
      if (!v || v.destroyed || v === this.game.player.vehicle || v.driver !== 'ai') continue;
      const vp = v.position;
      if (Math.abs(vp.z - CZ) < 10 && Math.abs(vp.x - p.x) < 90) { this.traffic.push({ car: v, owned: false, cd: 0 }); n++; }
    }
  }

  private spawnTrafficCar(x: number): Vehicle | null {
    const kind = KINDS[this.spawned % KINDS.length];
    if (!(kind in VEHICLE_SPECS)) return null;
    try {
      const car = this.game.spawnVehicle(kind, new THREE.Vector3(x, 0.9, CZ - 2.5), Math.PI / 2, COLORS[this.spawned % COLORS.length]);
      this.spawned++;
      try {
        const d = (this.game as any).traffic?.adopt?.(car, 0.35);
        if (d) { d.cruise = 14; d.obeySignals = false; d.civilian = false; }
      } catch { /* stays parked: near-miss check still uses it */ }
      this.traffic.push({ car, owned: true, cd: 0 });
      return car;
    } catch { return null; }
  }

  private topUpTraffic() {
    const p = this.game.player.position;
    while (this.traffic.length < 4) {
      const x = Math.min(490, p.x + 35 + (4 - this.traffic.length) * 26);
      if (!this.spawnTrafficCar(x)) break;
    }
  }

  private spawnTow() {
    const p = this.game.player.position;
    try {
      const car = this.game.spawnVehicle('truck' in VEHICLE_SPECS ? 'truck' : 'van', new THREE.Vector3(Math.min(490, p.x + 38), 0.9, CZ - 2.5), -Math.PI / 2, 0xd8621f);
      let driver: any = null;
      try {
        driver = (this.game as any).traffic?.adopt?.(car, 0.8);
        if (driver) { driver.cruise = 26; driver.obeySignals = false; driver.civilian = false; driver.goal = new THREE.Vector3(p.x, 0, p.z); }
      } catch { /* chase falls back to tow-proximity check only */ }
      this.tow = car;
      this.game.hud.toast('TOW CREW INBOUND', 'Bail now and bank it - or lose half to the tow');
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', p.x, p.z);
      this.addHeat(40);
    } catch { this.towRetry = 5; }
  }

  private clearTraffic() {
    for (const t of this.traffic) {
      if (!t.owned || t.car.destroyed || this.game.player.vehicle === t.car) continue;
      try { (this.game as any).traffic?.release?.(t.car); } catch { /* traffic gone */ }
      try { this.game.removeVehicle(t.car); } catch { /* already gone */ }
    }
    this.traffic.length = 0;
  }

  private endRun(why: 'fold' | 'finish' | 'crash' | 'tow' | 'timeout' | 'stop') {
    if (!this.active) return;
    this.active = false;
    const amount = Math.round(this.pot);
    const pay = why === 'finish' ? amount * 2 : why === 'fold' || why === 'timeout' ? Math.floor(amount / 2) : 0;
    this.clearTraffic();
    if (this.tow && !this.tow.destroyed && this.game.player.vehicle !== this.tow) {
      try { (this.game as any).traffic?.release?.(this.tow); } catch { /* ignore */ }
      try { this.game.removeVehicle(this.tow); } catch { /* ignore */ }
    }
    this.tow = null;
    this.setHud('');
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'wrong-way wager' });
    if (pay > this.best) { this.best = pay; this.save(); }
    const ok = pay > 0;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'wrong-way-wager', text: `Wrong-way wager ended: ${why}` });
    if (why === 'fold') { try { this.game.wanted.addHeat(-10); } catch { /* wanted optional */ } this.game.hud.toast('FOLDED', `Banked half: +${pay} dollars, 10 heat cleared`); this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', CX, CZ); }
    else if (why === 'finish') { this.addHeat(20); this.game.hud.toast('FULL RUN - POT DOUBLED', `+${pay} dollars - best ${this.best}`); this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', CX, CZ); }
    else if (why === 'timeout') { this.game.hud.toast('TIME UP', `Half pot paid: +${pay} dollars`); }
    else if (why === 'tow') { this.game.hud.toast('TOWED AWAY', 'Pot lost - fold next time'); this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', CX, CZ); }
    else if (why === 'crash') { this.addHeat(30); this.game.hud.toast('CRASHED', 'Pot lost - fold next time'); }
    else this.game.hud.toast('WAGER STOPPED', `${amount} dollars left on the street`);
    this.pot = 0; this.streak = 0; this.copSeen = false;
    this.refreshCpMarkers();
  }

  private checkNearMiss() {
    const pv = this.game.player.vehicle;
    if (!pv || pv.destroyed || Math.abs(pv.speed) < 3) return;
    const p = pv.position;
    const scan = (car: Vehicle | null, entry: TrafficEntry | null) => {
      if (!car || car.destroyed || car === pv) return;
      if (entry && entry.cd > 0) return;
      if (!entry && this.towCd > 0) return;
      const cp = car.position;
      if (Math.hypot(cp.x - p.x, cp.z - p.z) < NEAR_M) {
        if (this.pot >= RATE) {
          this.pot *= 2;
          this.updatePotMesh();
          this.nearMisses++;
          if (entry) entry.cd = 4;
          this.game.hud.toast('NEAR MISS!', `Pot doubled to ${this.pot} dollars`);
          try { this.game.bus.emit('horn', { position: new THREE.Vector3(p.x, 1, p.z) }); } catch { /* no horn listener */ }
          this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', p.x, p.z);
          if (!entry) this.towCd = 4;
        } else {
          this.game.hud.toast('CLOSE!', 'Build the pot first - then near-miss to double it');
          if (entry) entry.cd = 4; else this.towCd = 4;
        }
      }
    };
    for (const t of this.traffic) scan(t.car, t);
    scan(this.tow, null);
  }

  private checkCheckpoint() {
    if (this.cpIndex >= CP_COUNT || !this.wrong) return;
    const p = this.game.player.vehicle?.position ?? this.game.player.position;
    if (Math.abs(p.x - this.cpX(this.cpIndex)) > CP_RADIUS || Math.abs(p.z - CZ) > CP_RADIUS) return;
    const idx = this.cpIndex;
    this.hit[idx] = true;
    this.cpIndex++;
    this.pot += 30 + idx * 8;
    this.addHeat(6 + idx * 2);
    this.updatePotMesh();
    this.refreshCpMarkers();
    if (this.cpIndex >= CP_COUNT) { this.endRun('finish'); return; }
    this.game.hud.toast(`CHECKPOINT ${this.cpIndex}/${CP_COUNT}`, `Pot ${Math.round(this.pot)} dollars - keep going, or fold for half`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', p.x, p.z);
  }

  private updateWrongWay() {
    const pv = this.game.player.vehicle;
    if (!pv || pv.destroyed) { this.wrong = false; return; }
    const p = pv.position;
    if (Math.abs(p.z - CZ) > 11) { this.wrong = false; return; }
    try {
      const lv = pv.body.linvel(); _lv.x = lv.x; _lv.y = lv.y; _lv.z = lv.z;
    } catch { this.wrong = false; return; }
    // Westbound (-x) and roughly along the street, not just drifting sideways.
    this.wrong = _lv.x < -3.5 && Math.abs(_lv.x) > Math.abs(_lv.z) * 0.7;
  }

  busy() { return this.active; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.ring.setVisible(near && !this.active);
    this.beam.setVisible(near && !this.active);
    if (!near) { if (this.active) this.setHud(''); return; }
    const pulse = 1 + Math.sin(this.game.time * 4) * 0.12;
    this.ring.set(CX, 0.06, CZ, 3.4 * pulse);

    const p = this.game.player.position;
    const atStart = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144;

    if (!this.active) {
      this.setHud('');
      if (!this.game.dead && this.game.player.vehicle && atStart) {
        (this.game as any).interact?.offer({
          id: 'wrong-way-wager-start', x: CX, y: 1, z: CZ, r: 5, priority: 3, vehicleOk: true,
          label: `Start wrong-way wager - ${CP_COUNT} checkpoints west, fold half / finish double`,
          act: () => this.startRun(),
        });
      }
      if (atStart || (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 140 * 140) this.game.frameBlips.push(this.blip);
      return;
    }

    // Fold offer: follows the player so phones get a tap button while driving.
    if (!this.game.dead && this.pot >= 1) {
      (this.game as any).interact?.offer({
        id: 'wrong-way-wager-fold', x: p.x, y: 1, z: p.z, r: 4, priority: 10, vehicleOk: true,
        label: this.copSeen ? `COP SPOTTED - FOLD: bank half (${Math.floor(this.pot / 2)} dollars), clear 10 heat` : `FOLD - bank half (${Math.floor(this.pot / 2)} dollars), clear 10 heat`,
        act: () => this.endRun('fold'),
      });
    }
    this.blip.x = this.cpX(Math.min(this.cpIndex, CP_COUNT - 1)); this.blip.z = CZ; this.blip.color = this.tow ? '#ff3344' : '#ff5a3a';
    this.game.frameBlips.push(this.blip);

    const pv = this.game.player.vehicle;
    if (!pv || this.game.dead) { this.endRun('stop'); return; }

    this.updateWrongWay();
    this.checkCheckpoint();
    if (!this.active) return;
    this.checkNearMiss();
    for (const t of this.traffic) if (t.cd > 0) t.cd -= dt;
    if (this.hornCd > 0) this.hornCd -= dt;
    if (this.towCd > 0) this.towCd -= dt;

    // Oncoming traffic honks as the player bears down on it.
    if (this.wrong && this.hornCd <= 0) {
      for (const t of this.traffic) {
        if (t.car.destroyed) continue;
        const cp = t.car.position;
        if (Math.abs(cp.x - p.x) < 14 && Math.abs(cp.z - CZ) < 10) {
          this.hornCd = 3;
          try { this.game.bus.emit('horn', { position: new THREE.Vector3(cp.x, 1, cp.z) }); } catch { /* no horn listener */ }
          break;
        }
      }
    }

    // 1 Hz: pot, streak, clock, tow dispatch, tow chase.
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      this.timeLeft--;
      if (this.wrong) { this.pot += RATE; this.streak++; } else this.streak = 0;
      this.updatePotMesh();
      if (!this.copSeen && (this.tow || (this.game.wanted?.level ?? 0) > 0)) {
        this.copSeen = true;
        this.game.hud.toast('COP SIGHTING', 'Fold to bank half and clear 10 heat - or push for double');
      }
      if (this.timeLeft <= 0) { this.endRun('timeout'); return; }
      if (this.streak >= TOW_S && !this.tow) this.spawnTow();
      if (this.tow && !this.tow.destroyed) {
        try {
          const d = (this.game as any).traffic?.drivers?.get(this.tow);
          if (d) d.goal = new THREE.Vector3(p.x, 0, p.z);
        } catch { /* driver gone */ }
        if (Math.hypot(this.tow.position.x - p.x, this.tow.position.z - p.z) < 7) { this.endRun('tow'); return; }
      } else if (this.tow && this.tow.destroyed) {
        this.tow = null;
        this.towRetry = 5;
      }
      if (this.towRetry > 0) { this.towRetry--; if (this.towRetry === 0 && this.streak >= TOW_S) this.spawnTow(); }
      if (this.traffic.length < 3) this.topUpTraffic();
      this.setHud(this.tow || this.copSeen
        ? `COP SIGHTING - POT ${Math.round(this.pot)} dollars - FOLD FOR HALF + CLEAR HEAT`
        : `CP ${this.cpIndex}/${CP_COUNT} - POT ${Math.round(this.pot)} dollars - ${Math.max(0, this.timeLeft)}s left`);
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, pot: this.pot, streak: this.streak,
      timeLeft: this.timeLeft, nearMisses: this.nearMisses, tow: !!this.tow,
      traffic: this.traffic.length, wrong: this.wrong, best: this.best,
      checkpoints: this.cpIndex, copSeen: this.copSeen, foldPayout: Math.floor(this.pot / 2), finishPayout: Math.round(this.pot) * 2,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.active) this.endRun('stop');
    this.clearTraffic();
    if (this.tow && !this.tow.destroyed && this.game.player.vehicle !== this.tow) {
      try { (this.game as any).traffic?.release?.(this.tow); } catch { /* ignore */ }
      try { this.game.removeVehicle(this.tow); } catch { /* ignore */ }
    }
    this.tow = null;
    this.hud?.remove();
    this.ring.remove(); this.beam.remove();
    for (const h of this.cpRings) h.remove();
    for (const h of this.cpBeams) h.remove();
    if (this.potGeo) this.potGeo.dispose();
    this.potGeo = null; this.potMesh = null;
    if (this.arrowGeo) this.arrowGeo.dispose();
    this.arrowGeo = null;
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).wrongWayWager;
  }
}
