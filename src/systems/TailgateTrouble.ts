import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 82, CZ = -123;
const SCHOOL = { x: 89.75, z: -98 }; // real small car at the kerb shoulder (x 89.75 is 7.75 m off the road line, outside the 6.4 m lane)
const BOARD = { x: 93, z: -95 }; // sandwich board on the pavement
const START = { x: 82, z: -142 };
const LEAD_START = { x: 82, z: -134 };
const RUN = 240, BAND_SECS = 20, BANDS = 4;
const BAND_LO = 2, BAND_HI = 4;
const NEAR = 300;

const wrapAng = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();

export class TailgateTrouble implements System {
  static anchor = { x: BOARD.x, z: BOARD.z, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private schoolCar: Vehicle | null = null;
  private ring!: InstHandle;
  private orb!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private playerCar: Vehicle | null = null;
  private lead: Vehicle | null = null;
  private leadMesh: THREE.Group | null = null;
  private leadX = LEAD_START.x;
  private leadZ = LEAD_START.z;
  private leadYaw = 0;
  private leadSpeed = 12;
  private anger = 0;
  private bands = 0;
  private bandProg = 0;
  private left = RUN;
  private tickAcc = 0;
  private brakePulse = 0;
  private honkCd = 0;
  private crashCd = 0;
  private lastAngerTier = 0;
  private gap = 99;
  private lat = 99;
  private blip = { x: SCHOOL.x, z: SCHOOL.z, color: '#ffd23f', size: 9 };
  private blipLead = { x: LEAD_START.x, z: LEAD_START.z, color: '#ffd23f', size: 8 };

  constructor(private game: Game) {
    (game as any).tailgateTrouble = this;
    this.group.name = 'tailgate-trouble';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: START.x, y: 0.06, z: START.z, scale: 3, color: 0xff3040, owner: this.group });
    this.orb = inst.add('orb', { x: START.x, y: 3.4, z: START.z, scale: 0.5, color: 0xff3040, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You were taken out'); });
  }

  private build() {
    // Static driving-school front: real small car at the kerb with a red L
    // roof sign, and a wooden sandwich board with three road signs beside it.
    this.spawnSchoolCar();
    const wood: THREE.BufferGeometry[] = [];
    const dark: THREE.BufferGeometry[] = [];
    const cream: THREE.BufferGeometry[] = [];
    const add = (list: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, rotX = 0) => {
      const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
      if (rotX) g.rotateX(rotX);
      g.translate(x, y, z); list.push(g);
    };
    // Sandwich board (A-frame), facing west toward the street.
    add(wood, BOARD.x, 0.55, BOARD.z - 0.22, 0.06, 1.1, 0.9, 0.32);
    add(wood, BOARD.x, 0.55, BOARD.z + 0.22, 0.06, 1.1, 0.9, -0.32);
    // Three road signs on the west panel.
    add(cream, BOARD.x - 0.18, 0.85, BOARD.z - 0.18, 0.04, 0.3, 0.3); // stop sign
    add(dark, BOARD.x - 0.18, 0.85, BOARD.z - 0.18, 0.05, 0.06, 0.24);
    add(cream, BOARD.x - 0.18, 0.6, BOARD.z, 0.04, 0.28, 0.28); // speed limit
    add(cream, BOARD.x - 0.18, 0.85, BOARD.z + 0.18, 0.04, 0.3, 0.3); // give way
    add(dark, BOARD.x - 0.18, 0.62, BOARD.z + 0.18, 0.05, 0.08, 0.2);
    for (const [list, mat] of [[wood, mats.std({ color: 0x6b4a33, roughness: 0.8 })], [dark, mats.std({ color: 0x8d1f26, roughness: 0.6 })], [cream, mats.std({ color: 0xefe4cc, roughness: 0.7 })]] as const) {
      const geo = mergeGeometries(list, false);
      list.forEach((g) => g.dispose());
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Run-only dressing: lamps, cones, barrier, neon, start line. Hidden
    // until a run starts, shown again only while one is active.
    this.runGroup.name = 'tailgate-run-only';
    this.runGroup.visible = false;
    props.add(this.runGroup, 'lamp', { x: CX + 11.5, z: CZ - 8, color: 0xffd23f });
    props.add(this.runGroup, 'lamp', { x: CX + 11.5, z: CZ + 8, color: 0xffd23f });
    props.add(this.runGroup, 'cones', { x: CX + 9.5, z: CZ - 4, rotY: Math.PI / 2 });
    props.add(this.runGroup, 'barrier', { x: CX + 11.5, z: CZ + 12, rotY: Math.PI / 2, color: 0xff3040 });
    props.add(this.runGroup, 'neon', { x: CX + 11.5, y: 4.2, z: CZ - 14, rotY: -Math.PI / 2, text: 'TAILGATE', color: 0xff3040 });
    const startLine = new THREE.Mesh(new THREE.BoxGeometry(6, 0.06, 0.6), mats.std({ color: 0xf2f0e8, roughness: 0.8 }));
    startLine.position.set(START.x, 0.05, START.z);
    startLine.castShadow = false;
    this.runGroup.add(startLine);
    this.group.add(this.runGroup);
  }

  private spawnSchoolCar() {
    try {
      if (typeof this.game.spawnVehicle !== 'function') return;
      const kind = this.pickKind('hatchback-sports');
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(SCHOOL.x, 0.9, SCHOOL.z), Math.PI, 0xefe4cc);
      v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
      this.schoolCar = v;
      // Roof sign: white board with a red L, mounted on the car itself.
      const sign = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.55, 0.08), mats.std({ color: 0xefe4cc, roughness: 0.5 }));
      sign.position.set(0, 1.78, 0);
      const barV = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.36, 0.03), mats.std({ color: 0xd8121f, roughness: 0.5 }));
      barV.position.set(0.08, 0.05, -0.06);
      const barH = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.12, 0.03), mats.std({ color: 0xd8121f, roughness: 0.5 }));
      barH.position.set(-0.02, -0.14, -0.06);
      sign.add(barV, barH);
      v.mesh.add(sign);
    } catch { this.schoolCar = null; }
  }

  busy(): boolean { return this.active; }
  start() { this.startRun(); }
  stop() { if (this.active) this.end(false, 'Run stopped'); }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 19; }

  private pickKind(preferred: string): string {
    if (preferred in VEHICLE_SPECS) return preferred;
    for (const k of ['sedan', 'hatchback-sports', 'sports', 'van']) if (k in VEHICLE_SPECS) return k;
    return 'sedan';
  }

  private makeLeadMesh(): THREE.Group {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(2, 0.65, 4.7), mats.std({ color: 0x2456d6, roughness: 0.35, metalness: 0.5 }));
    body.position.y = 0.85;
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.55, 2.2), mats.std({ color: 0x111418, roughness: 0.2, metalness: 0.4 }));
    cabin.position.set(0, 1.4, -0.3);
    const tail = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.2, 0.1), mats.basic({ color: 0xff3040 }));
    tail.position.set(0, 1.0, -2.36);
    g.add(body, cabin, tail);
    g.position.set(this.leadX, 0, this.leadZ);
    this.group.add(g);
    return g;
  }

  private startRun() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!this.open()) { this.game.hud.toast('TAILGATE TROUBLE', 'Open 11:00 to 19:00'); return; }
    if (typeof this.game.spawnVehicle !== 'function') {
      this.game.hud.toast('TAILGATE TROUBLE', 'No cars available - try again soon');
      return;
    }
    if (this.game.player.vehicle) { try { this.game.player.exit(); } catch { /* already out */ } }
    this.cleanCars();
    try {
      this.lead = this.game.spawnVehicle(this.pickKind('sedan'), new THREE.Vector3(LEAD_START.x, 0.9, LEAD_START.z), 0, 0x2456d6);
      this.lead.driver = 'ai';
      this.playerCar = this.game.spawnVehicle(this.pickKind('hatchback-sports'), new THREE.Vector3(START.x, 0.9, START.z), 0, 0xd8121f);
      this.playerCar.driver = 'player';
      this.game.player.enter(this.playerCar);
      this.game.bus.emit('playerEnterVehicle', { vehicle: this.playerCar });
    } catch {
      this.cleanCars();
      this.game.hud.toast('TAILGATE TROUBLE', 'Could not line up the cars - try again');
      return;
    }
    this.active = true;
    this.anger = 0; this.bands = 0; this.bandProg = 0; this.left = RUN;
    this.tickAcc = 0; this.brakePulse = 0; this.honkCd = 0; this.crashCd = 0; this.lastAngerTier = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'tailgate-trouble', text: 'Tailgate for 20 seconds per band, 4 bands' });
    this.game.hud.toast('TAILGATE TROUBLE!', `Hold 2-4 m behind the blue car - ${BANDS} bands in ${RUN / 60} minutes`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(START.x, 1, START.z) }); } catch { /* silent */ }
  }

  private cleanCars() {
    for (const c of [this.playerCar, this.lead]) {
      if (!c || c.destroyed) continue;
      if (this.game.player.vehicle === c) { try { this.game.player.exit(); } catch { /* out */ } }
      try { if (this.game.vehicles?.includes(c)) this.game.removeVehicle(c); } catch { /* gone */ }
    }
    this.playerCar = null; this.lead = null;
    if (this.leadMesh) { this.group.remove(this.leadMesh); this.leadMesh = null; }
  }

  private end(win: boolean, reason: string) {
    if (!this.active) return;
    this.active = false;
    this.cleanCars();
    this.runGroup.visible = false;
    this.ring?.setVisible(false); this.orb?.setVisible(false);
    this.setHud('');
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'tailgate trouble gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'tailgate-trouble' });
      this.game.hud.toast('TAILGATE KING!', `+${PAY.gig} dollars - four bands, no crash`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tailgate-trouble' });
      this.game.hud.toast('TAILGATE OVER', reason);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private leadPos(out: { x: number; z: number }): void {
    if (this.lead && !this.lead.destroyed) { const p = this.lead.position; out.x = p.x; out.z = p.z; }
    else { out.x = this.leadX; out.z = this.leadZ; }
  }

  private playerPos(): { x: number; z: number } {
    if (this.playerCar && !this.playerCar.destroyed && this.game.player.vehicle === this.playerCar) {
      const p = this.playerCar.position; return { x: p.x, z: p.z };
    }
    const p = this.game.player.position; return { x: p.x, z: p.z };
  }

  private driveLead(dt: number) {
    const sway = this.anger > 60 ? Math.sin(this.game.time * 0.9) * 2.3 * (this.anger / 100) : 0;
    const tx = CX + sway, tz = this.lead ? this.lead.position.z + 42 : this.leadZ + 42;
    if (this.lead && !this.lead.destroyed) {
      const lp = this.lead.position;
      const diff = wrapAng(Math.atan2(tx - lp.x, tz - lp.z) - this.lead.yaw);
      this.lead.input.steer = clamp(-diff * 1.6, -1, 1);
      this.brakePulse = Math.max(0, this.brakePulse - dt);
      if (this.brakePulse > 0) this.lead.input.throttle = -0.7;
      else if (this.anger > 85) this.lead.input.throttle = 0.1;
      else if (this.anger > 30) this.lead.input.throttle = 0.38;
      else this.lead.input.throttle = 0.55 + this.bands * 0.04;
      this.lead.input.handbrake = false;
      this.leadSpeed = this.lead.speed;
    } else if (this.leadMesh) {
      this.leadZ += this.leadSpeed * dt;
      this.leadX += clamp(tx - this.leadX, -2.2 * dt, 2.2 * dt);
      if (this.leadZ > CZ + 60) { this.leadZ = CZ - 60; this.leadX = CX; }
      this.leadMesh.position.set(this.leadX, 0, this.leadZ);
      this.leadMesh.rotation.y = Math.atan2(clamp(tx - this.leadX, -1, 1), 1) * 0.3;
    }
  }

  private checkAnger() {
    const lp = { x: 0, z: 0 }; this.leadPos(lp);
    const pp = this.playerPos();
    const yaw = this.lead && !this.lead.destroyed ? this.lead.yaw : 0;
    _fwd.set(Math.sin(yaw), 0, Math.cos(yaw));
    _right.set(_fwd.z, 0, -_fwd.x);
    const dx = pp.x - lp.x, dz = pp.z - lp.z;
    const along = dx * _fwd.x + dz * _fwd.z;
    this.lat = Math.abs(dx * _right.x + dz * _right.z);
    this.gap = -along - 4.7;
    const inBand = this.gap >= BAND_LO && this.gap <= BAND_HI && this.lat < 2.2;
    if (inBand) {
      this.anger = clamp(this.anger + 8, 0, 100);
      this.bandProg += 1;
      if (this.bandProg >= BAND_SECS) {
        this.bandProg = 0; this.bands++;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'tailgate band' });
        this.game.hud.toast(`BAND ${this.bands}/${BANDS} DONE`, `+${PAY.job} dollars - he is furious now`);
        this.anger = Math.max(this.anger, 55);
        if (this.bands >= BANDS) { this.end(true, 'Four bands'); return; }
      }
    } else if (this.gap < BAND_LO && this.gap > -1 && this.lat < 2.2) {
      this.anger = clamp(this.anger + 18, 0, 100);
      this.bandProg = Math.max(0, this.bandProg - 1);
    } else {
      this.anger = clamp(this.anger - 6, 0, 100);
      this.bandProg = Math.max(0, this.bandProg - 0.5);
    }
    const tier = this.anger > 85 ? 3 : this.anger > 60 ? 2 : this.anger > 30 ? 1 : 0;
    if (tier > this.lastAngerTier) {
      if (tier >= 2) { this.brakePulse = 1.1; }
      if (tier >= 1) {
        this.honkCd = 0;
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.6, position: new THREE.Vector3(lp.x, 1, lp.z) }); } catch { /* silent */ }
        this.game.hud.toast(tier >= 2 ? 'HE IS FURIOUS!' : 'HE IS ANNOYED', tier >= 2 ? 'He is braking and swerving - feather the gap' : 'Back off a touch, then dive in again');
      }
    }
    this.lastAngerTier = tier;
    if (this.honkCd > 0) this.honkCd -= 1;
  }

  private checkCrash() {
    if (this.crashCd > 0) return;
    const lp = { x: 0, z: 0 }; this.leadPos(lp);
    const pp = this.playerPos();
    const d2 = (pp.x - lp.x) * (pp.x - lp.x) + (pp.z - lp.z) * (pp.z - lp.z);
    const hardHit = this.playerCar && !this.playerCar.destroyed && this.playerCar.impact > 4 && d2 < 100;
    if (d2 < 3.4 * 3.4 || (hardHit && d2 < 12 * 12)) {
      this.crashCd = 3;
      this.left = Math.max(0, this.left - 10);
      try { this.game.wanted?.addHeat(25); } catch { /* wanted optional */ }
      this.end(false, 'You rammed him - one crash ends the run');
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const nearSchool = (cam.x - SCHOOL.x) ** 2 + (cam.z - SCHOOL.z) ** 2 < NEAR * NEAR;
    const nearStart = (cam.x - START.x) ** 2 + (cam.z - START.z) ** 2 < NEAR * NEAR;
    this.group.visible = nearSchool || nearStart || this.active;
    if (!this.group.visible) return;
    this.runGroup.visible = this.active;
    if (!this.active) {
      this.game.frameBlips.push(this.blip);
      this.ring.setVisible(false); this.orb.setVisible(false);
      const p = this.game.player.position;
      const near = (p.x - SCHOOL.x) ** 2 + (p.z - SCHOOL.z) ** 2 < 36 || (p.x - BOARD.x) ** 2 + (p.z - BOARD.z) ** 2 < 25;
      const interact = (this.game as any).interact;
      if (interact && typeof interact.offer === 'function' && near && !this.game.dead) {
        interact.offer({
          id: 'tailgate-trouble-start', x: SCHOOL.x, y: 1, z: SCHOOL.z, r: 6, priority: 3, vehicleOk: true,
          label: this.open() ? `Start Tailgate Trouble - ${BANDS} bands for ${PAY.gig} dollars` : 'Tailgate Trouble - open 11:00 to 19:00',
          act: () => this.startRun(),
        });
      }
      this.setHud(near && this.open() ? 'TAILGATE: get in the blue car and sit 2-4 m behind him' : '');
      return;
    }
    const d = Math.min(dt, 0.05);
    this.left -= d;
    this.crashCd = Math.max(0, this.crashCd - d);
    if (this.left <= 0) { this.end(this.bands >= BANDS, `Time - ${this.bands}/${BANDS} bands`); return; }
    if (this.game.dead || (this.playerCar && this.game.player.vehicle !== this.playerCar)) { this.end(false, 'You left your car'); return; }
    if (this.lead && this.lead.destroyed) { this.end(false, 'The lead car was wrecked'); return; }
    if (!this.lead && !this.leadMesh) { this.leadMesh = this.makeLeadMesh(); }
    this.driveLead(d);
    this.checkCrash();
    if (!this.active) return;
    this.tickAcc += d;
    if (this.tickAcc >= 1) { this.tickAcc = 0; this.checkAnger(); if (!this.active) return; }
    const lp = { x: 0, z: 0 }; this.leadPos(lp);
    this.blipLead.x = lp.x; this.blipLead.z = lp.z;
    this.game.frameBlips.push(this.blipLead);
    this.ring.set(lp.x, 0.06, lp.z, 3.2 + Math.sin(this.game.time * 6) * 0.35);
    this.ring.setColor(this.anger > 60 ? 0xff3040 : this.anger > 30 ? 0xffc833 : 0x66ff99);
    this.orb.set(lp.x, 3.4, lp.z, 0.5 + this.anger / 200);
    this.orb.setVisible(true);
    const mm = Math.floor(Math.max(0, this.left) / 60), ss = String(Math.floor(Math.max(0, this.left) % 60)).padStart(2, '0');
    const state = this.gap >= BAND_LO && this.gap <= BAND_HI && this.lat < 2.2 ? 'IN BAND' : this.gap < BAND_LO ? 'TOO CLOSE!' : 'TOO FAR';
    this.setHud(`TAILGATE ${this.bands}/${BANDS} bands - band ${Math.floor(this.bandProg)}/${BAND_SECS}s - anger ${Math.round(this.anger)} - gap ${this.gap.toFixed(1)}m ${state} - ${mm}:${ss}`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, bands: this.bands, bandProg: +this.bandProg.toFixed(1), anger: Math.round(this.anger), gap: +this.gap.toFixed(2), lat: +this.lat.toFixed(2), left: +this.left.toFixed(1), open: this.open(), hasLead: !!this.lead, hasPlayerCar: !!this.playerCar };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.schoolCar && !this.schoolCar.destroyed && this.game.player.vehicle !== this.schoolCar) {
      try { this.game.removeVehicle(this.schoolCar); } catch { /* gone */ }
    }
    this.schoolCar = null;
    this.cleanCars();
    this.ring?.remove(); this.orb?.remove();
    this.hud?.remove();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).tailgateTrouble;
  }
}
