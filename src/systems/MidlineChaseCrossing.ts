/**
 * S4366 Midline Chase Crossing - the level is the crossing.
 * Steel frame on the west pavement of street x = -82 (front at -94,-153,
 * ground y 0). A run starts for PAY.petty and lasts 150 s: a cop car and a
 * stolen car run the straight in opposite lanes and only draw level
 * briefly. Tap to cross only while they are level - 6 level crossings
 * bank PAY.job, a leading-car crossing costs 10 s and raises heat.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -94, CZ = -153;
const COP_X = -85.2, STOLEN_X = -78.8; // lanes of street x = -82
const Z_MIN = -190, Z_MAX = -116; // the straight
const NEAR = 300;
const RUN_S = 150, NEED = 6, LEVEL = 4.0, BAD_COST = 10, COOL_S = 1.0;
const _fwd = new THREE.Vector3();

export class MidlineChaseCrossing implements System {
  static anchor = { x: CX, z: CZ, r: 60 };

  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb020', size: 8 };
  private frameMat = mats.unique({ vertexColors: true, roughness: 0.55, metalness: 0.6 });
  private lampMat = mats.unique({ color: 0x332b18, emissive: 0xfff2cc, emissiveIntensity: 1.0, roughness: 0.4 });
  private marker!: THREE.Mesh;
  private geos: THREE.BufferGeometry[] = [];
  private active = false;
  private disposed = false;
  private timeLeft = 0;
  private runT = 0;
  private crossings = 0;
  private coolT = 0;
  private level = false;
  private lastLevel = false;
  private lastGlow = -1;
  private lastMarkerZ = CZ;
  private cop: Vehicle | null = null;
  private stolen: Vehicle | null = null;
  private onDeath = () => { if (!this.disposed && this.active) this.end(false, ''); };

  constructor(private game: Game) {
    (game as any).midlineChaseCrossing = this;
    this.group.name = 'midline-chase-crossing';
    this.liveGroup.name = 'midline-chase-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    this.buildFrame();
    // At rest: the steel frame, the warm-white CHASE neon and one 3 m ring.
    props.add(this.group, 'neon', { x: CX + 0.7, y: 4.15, z: CZ, rotY: Math.PI / 2, text: 'CHASE', color: 0xfff2cc });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: 0xffb020, owner: this.group });
    // Live-only dressing, all on the pavement west of the road.
    props.add(this.liveGroup, 'lamp', { x: -96.5, z: -150.5 });
    props.add(this.liveGroup, 'floodlight', { x: -91.8, z: -155.5, rotY: Math.PI / 2, color: 0xffb020 });
    props.add(this.liveGroup, 'sign', { x: -96.5, z: -155.5, rotY: Math.PI / 2, text: 'LEVEL', color: 0xffb020 });
    props.add(this.liveGroup, 'stall', { x: -97.5, z: -150.5, rotY: Math.PI, text: 'CHASE', color: 0xffb020 });
    props.add(this.liveGroup, 'crates', { x: -91.8, z: -150.5, rotY: 0.3 });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    this.registerPhone();
    this.game.bus.on('playerDied', this.onDeath);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      crossings: this.crossings,
      level: this.level,
      timeLeft: Math.round(this.timeLeft),
      busy: this.busy(),
    };
  }

  private buildFrame() {
    const parts: THREE.BufferGeometry[] = [];
    const part = (hex: number, w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      const n = g.attributes.position.count;
      const col = new Float32Array(n * 3);
      const c = new THREE.Color(hex);
      for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.translate(x, y, z);
      parts.push(g);
    };
    // Two steel posts, feet, plinth, top beam and amber trim.
    part(0x39434f, 0.35, 3.8, 0.35, CX, 1.9, CZ - 3);
    part(0x39434f, 0.35, 3.8, 0.35, CX, 1.9, CZ + 3);
    part(0x2b333d, 1.2, 0.2, 1.2, CX, 0.1, CZ - 3);
    part(0x2b333d, 1.2, 0.2, 1.2, CX, 0.1, CZ + 3);
    part(0x2b333d, 2.6, 0.18, 7.2, CX, 0.09, CZ);
    part(0x46525f, 0.4, 0.35, 6.6, CX, 3.75, CZ);
    part(0xb97a12, 0.46, 0.14, 6.6, CX, 3.98, CZ);
    // Diagonal braces.
    part(0x39434f, 0.18, 0.18, 3.4, CX, 1.3, CZ - 1.5);
    part(0x39434f, 0.18, 0.18, 3.4, CX, 1.3, CZ + 1.5);
    // The level rail the marker slides on (east face, under the beam).
    part(0xb97a12, 0.18, 0.18, 6.0, CX + 0.45, 2.55, CZ);
    part(0x39434f, 0.14, 0.5, 0.14, CX + 0.45, 2.25, CZ - 2.85);
    part(0x39434f, 0.14, 0.5, 0.14, CX + 0.45, 2.25, CZ + 2.85);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, this.frameMat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Lamp head on the beam: shares the one unique emissive material.
    const headGeo = new THREE.BoxGeometry(0.6, 0.22, 1.4);
    this.geos.push(headGeo);
    const head = new THREE.Mesh(headGeo, this.lampMat);
    head.position.set(CX, 4.18, CZ); head.castShadow = false;
    this.group.add(head);
    // Sliding level marker on the rail.
    const markerGeo = new THREE.BoxGeometry(0.5, 0.5, 0.5);
    this.geos.push(markerGeo);
    this.marker = new THREE.Mesh(markerGeo, this.lampMat);
    this.marker.position.set(CX + 0.45, 2.55, CZ);
    this.marker.castShadow = false;
    this.group.add(this.marker);
  }

  private registerPhone() {
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'midline-chase', name: 'CHASE', glyph: 'C', bg: '#8f5a10',
        rows: () => [
          { t: this.active ? `Level crossing - ${this.crossings}/${NEED}` : 'Midline Chase Crossing', s: this.active ? `${Math.ceil(this.timeLeft)}s left, cross only when level` : `Entry ${PAY.petty} dollars, 6 level crossings pay ${PAY.job} dollars`, c: '#ffb020' },
          { t: this.active ? 'Cross now' : 'Start a run', s: this.active ? (this.level ? 'LEVEL - cross now' : 'Wait for level') : `${RUN_S} s run`, act: () => this.active ? this.cross() : this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private sound(url: string, volume: number) {
    try { (this.game as any).audio?.play(url, { volume, position: new THREE.Vector3(CX, 1.2, CZ) }); } catch { /* audio optional */ }
  }

  private spawn(kind: string, x: number, z: number, color: number): Vehicle | null {
    if (!(kind in VEHICLE_SPECS)) return null;
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, 0.9, z), 0, color);
      if (!v) return null;
      v.driver = 'ai'; v.input.handbrake = false; v.input.throttle = 0; v.input.steer = 0;
      return v;
    } catch { return null; }
  }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'midline chase entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the run`);
      return;
    }
    this.cop = this.spawn('police', COP_X, Z_MIN + 8, 0x1a2a4a);
    this.stolen = this.spawn('sports', STOLEN_X, Z_MIN + 20, 0xb5651d);
    if (!this.cop || !this.stolen) { this.clearCars(); return; }
    if (this.cop) this.cop.siren = true;
    this.active = true; this.timeLeft = RUN_S; this.runT = 0; this.crossings = 0; this.coolT = 0;
    this.level = false; this.lastLevel = false;
    this.liveGroup.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'midline-chase-crossing', text: 'Cross only while the cop and the stolen car are level' });
    this.game.hud.toast('LEVEL CROSSING LIVE', `Cross on the level ${NEED} times - leading cars cost 10 s`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
    try { (this.game as any).music?.setMood?.('chase'); } catch { /* optional */ }
  }

  stop() { this.end(false, 'Run called off'); }

  private drive(v: Vehicle, laneX: number, targetSpeed: number) {
    v.forward(_fwd);
    const dx = laneX - v.position.x, dz = (v.position.z + 30) - v.position.z;
    const cross = _fwd.z * dx - _fwd.x * dz;
    v.input.steer = THREE.MathUtils.clamp(-cross * 0.12, -1, 1);
    v.input.throttle = Math.abs(cross) > 30 * 0.85 ? 0.25 : v.speed < targetSpeed ? 1 : v.speed > targetSpeed + 2 ? -0.3 : 0.35;
    v.input.handbrake = false;
    if (v.position.z > Z_MAX) {
      try {
        v.body.setTranslation({ x: laneX, y: v.position.y, z: Z_MIN }, true);
        v.body.setLinvel({ x: 0, y: 0, z: Math.max(4, targetSpeed) }, true);
      } catch { /* gone */ }
    }
  }

  private tickCars(d: number) {
    this.runT += d;
    if (this.cop && !this.cop.destroyed) this.drive(this.cop, COP_X, 13 + 3 * Math.sin(this.runT * 0.45));
    if (this.stolen && !this.stolen.destroyed) this.drive(this.stolen, STOLEN_X, 13 - 3 * Math.sin(this.runT * 0.45));
    if (this.cop && this.stolen && !this.cop.destroyed && !this.stolen.destroyed) {
      const offset = this.cop.position.z - this.stolen.position.z;
      this.level = Math.abs(offset) < LEVEL;
      if (this.level !== this.lastLevel) {
        this.lastLevel = this.level;
        this.ring.setColor(this.level ? 0xffb020 : 0x8a8f96);
      }
      const mz = CZ + THREE.MathUtils.clamp(offset * 0.35, -2.7, 2.7);
      if (Math.abs(mz - this.lastMarkerZ) > 0.01) {
        this.lastMarkerZ = mz;
        this.marker.position.z = mz;
      }
    } else {
      this.level = false;
    }
    const glow = this.level ? 2.2 + 0.6 * Math.sin(this.runT * 10) : 1.0 + 0.25 * Math.sin(this.runT * 2);
    if (Math.abs(glow - this.lastGlow) > 0.02) { this.lastGlow = glow; this.lampMat.emissiveIntensity = glow; }
  }

  private cross() {
    if (!this.active || this.disposed || this.coolT > 0) return;
    if (this.game.player.vehicle || this.game.dead) return;
    this.coolT = COOL_S;
    if (this.level) {
      this.crossings++;
      this.game.hud.toast(`LEVEL CROSS ${this.crossings}/${NEED}`, 'On the level - clean cross');
      this.sound('/assets/audio/kenney-interface-sounds/drop_002.ogg', 0.5);
      if (this.crossings >= NEED) this.end(true, '');
    } else {
      this.timeLeft -= BAD_COST;
      try { this.game.wanted.addHeat(25); } catch { /* wanted optional */ }
      this.game.hud.toast('LEADING CAR!', `Not level - ${BAD_COST} s gone, heat rising`);
      this.sound('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.5);
      if (this.timeLeft <= 0) this.end(false, 'Caught out by a leading car');
    }
  }

  private end(done: boolean, why: string) {
    if (!this.active) { this.clearCars(); return; }
    this.active = false;
    this.level = false;
    this.clearCars();
    this.liveGroup.visible = false;
    this.marker.position.z = CZ; this.lastMarkerZ = CZ;
    this.ring.setColor(0xffb020);
    this.setHud('');
    if (done) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'six level crossings on Midline' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'midline-chase-crossing', text: 'Six level crossings' });
      this.game.hud.toast('CHASE BANKED', `6 level crossings - +${PAY.job} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'midline-chase-crossing', text: why || 'Run over' });
      if (why) this.game.hud.toast('RUN OVER', why);
    }
  }

  private clearCars() {
    for (const v of [this.cop, this.stolen]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        try { v.driver = null; v.siren = false; v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
      }
    }
    this.cop = null; this.stolen = null;
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) {
      this.group.visible = false; this.setHud('');
      if (this.active) {
        this.timeLeft -= d; this.tickCars(d);
        if (this.coolT > 0) this.coolT -= d;
        if (this.timeLeft <= 0) this.end(false, 'The run ran out');
      }
      return;
    }
    this.group.visible = true;
    if (!this.active) {
      const glow = 1.0 + 0.25 * Math.sin(this.game.time * 2);
      if (Math.abs(glow - this.lastGlow) > 0.02) { this.lastGlow = glow; this.lampMat.emissiveIntensity = glow; }
      const p = this.game.player?.position;
      const near = !p || (this.game.player.vehicle || this.game.dead || Math.hypot(p.x - CX, p.z - CZ) >= 6.5) ? false : true;
      if (near) {
        (this.game as any).interact?.offer({
          id: 'midline-chase-start', x: CX, y: 1, z: CZ, r: 6.5, priority: 8,
          label: `Start the level run - ${PAY.petty} dollars, ${NEED} level crossings pay ${PAY.job}`,
          act: () => this.start(),
        });
        this.setHud('CHASE - cross only while the cars are level');
      } else this.setHud('');
      return;
    }
    this.timeLeft -= d;
    if (this.coolT > 0) this.coolT -= d;
    this.tickCars(d);
    this.game.frameBlips.push(this.blip);
    if (this.cop && !this.cop.destroyed) this.cop.siren = true;
    if (this.timeLeft <= 0) { this.end(false, 'The run ran out'); return; }
    const p = this.game.player?.position;
    if (p && !this.game.dead && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 6.5) {
      (this.game as any).interact?.offer({
        id: 'midline-chase-cross', x: CX, y: 1, z: CZ, r: 6.5, priority: 9,
        label: this.level ? `Cross now - LEVEL (${this.crossings}/${NEED})` : `Cross - leading car, costs 10 s (${this.crossings}/${NEED})`,
        act: () => this.cross(),
      });
    }
    this.setHud(this.level
      ? `LEVEL ${this.crossings}/${NEED} - CROSS NOW - ${Math.ceil(this.timeLeft)}s left`
      : `LEVEL ${this.crossings}/${NEED} - wait for level - ${Math.ceil(this.timeLeft)}s left`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearCars();
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.frameMat.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).midlineChaseCrossing;
  }
}
