/**
 * S948 - Hearse Midnight Joyride: hearse, flowers, no mourners.
 * 22:00-04:00 at the Bayline parlour (-287, -287). No hearse kind exists in
 * VEHICLE_SPECS, so a black van plays the hearse (checked at runtime, van
 * fallback via VEHICLE_SPECS). Steal it for a 4-minute joyride: 4 blipped
 * flower wreaths in order, hold 1.5 s at each to load one (+PAY.petty each),
 * finishing pays PAY.gig, double on a clean run. A mourner ped chases the
 * player on foot at each wreath; caught within 3 m costs 10 s. One hearse,
 * one ped, one blip. Parlour is consulted with ?. only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -287, CZ = -287;
const NEAR = 340;
const RUN_SECONDS = 240;
const HOLD_S = 1.5;
const ARRIVE_R = 9;
const CATCH_R = 3;
const CATCH_COST = 10;
const CATCH_COOLDOWN = 4;
const MOURNER_SPEED = 4.6;
const HEARSE_X = -287, HEARSE_Z = -300;
const HEARSE_KINDS = ['hearse', 'van', 'delivery', 'sedan'];

const WREATHS: { name: string; x: number; z: number }[] = [
  { name: 'NEON STRIP WREATHS', x: -347, z: -287 },
  { name: 'WEST GATE FLOWERS', x: -287, z: -347 },
  { name: 'HARBOUR LILIES', x: -227, z: -287 },
  { name: 'SUNSET ROSES', x: -287, z: -227 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  g.rotateY(ry); g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}

export class HearseJoyride implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private beam!: InstHandle;
  private wreathRings: InstHandle[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#c8f0c8', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private hearse: Vehicle | null = null;
  private ownedHearse = false;
  private index = 0;
  private stage: 'drive' | 'load' = 'drive';
  private timeLeft = 0;
  private earned = 0;
  private loaded = 0;
  private caught = 0;
  private runs = 0;
  private catchCd = 0;
  private mourner: CharacterModel | null = null;
  private mournerActive = false;
  private parlourLive = false;
  private signMat = mats.unique({ color: 0x1a2a1a, emissive: 0x9be29b, emissiveIntensity: 0.7, roughness: 0.4 });

  constructor(private game: Game) {
    (game as any).hearseJoyride = this;
    this.group.name = 'hearse-joyride';
    game.gfx.scene.add(this.group);
    this.buildSetDressing();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0x9be29b, owner: this.group, visible: false });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.4, sy: 14, sz: 1.4, color: 0x9be29b, owner: this.group, visible: false });
    for (const w of WREATHS) this.wreathRings.push(inst.add('ring', { x: w.x, y: 0.06, z: w.z, scale: 1.4, color: 0x7fc96a, owner: this.group, visible: false }));
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#d8ffd0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down mid-joyride'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'hearse-joyride', name: 'HEARSE JOYRIDE', glyph: 'H', bg: '#142614',
        rows: () => [
          { t: 'Hearse Midnight Joyride', s: this.active ? `Wreath ${this.index + 1}/${WREATHS.length} - ${Math.ceil(this.timeLeft)}s left` : '22:00-04:00, steal the hearse, 4 wreaths', c: '#9be29b' },
          { t: 'Steal the hearse', s: this.active ? 'Joyride live' : `Finish pays ${PAY.gig} dollars, clean run double`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
    try {
      this.mourner = new CharacterModel(MODELS.man);
      this.mourner.applyLook(randomLook('casual', false, () => 0.31));
      this.mourner.object.visible = false;
      this.mourner.whenReady.then(() => { try { this.mourner?.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.group.add(this.mourner.object);
    } catch { this.mourner = null; }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 22 || h < 4; }

  private buildSetDressing() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(12, 0.16, 4), 0x2a3430, HEARSE_X, 0.08, HEARSE_Z);
    part(parts, new THREE.BoxGeometry(0.2, 3, 0.2), 0x101410, HEARSE_X - 5, 1.5, HEARSE_Z - 1.6);
    part(parts, new THREE.BoxGeometry(0.2, 3, 0.2), 0x101410, HEARSE_X + 5, 1.5, HEARSE_Z - 1.6);
    part(parts, new THREE.BoxGeometry(10.4, 0.14, 0.14), 0x9be29b, HEARSE_X, 3, HEARSE_Z - 1.6);
    part(parts, new THREE.TorusGeometry(0.9, 0.14, 8, 20).rotateX(Math.PI / 2), 0x4a7a3a, HEARSE_X - 3, 0.25, HEARSE_Z + 1);
    part(parts, new THREE.TorusGeometry(0.9, 0.14, 8, 20).rotateX(Math.PI / 2), 0x4a7a3a, HEARSE_X + 3, 0.25, HEARSE_Z + 1);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.name = 'hearse-joyride-pad'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sign = new THREE.Mesh(new THREE.BoxGeometry(8, 0.9, 0.1), this.signMat);
    sign.position.set(HEARSE_X, 3.1, HEARSE_Z - 1.7); sign.castShadow = false;
    this.group.add(sign);
  }

  private parlourCheck() {
    try {
      const f = this.game.feature<{ debug?: () => unknown }>('RoomFuneralHome');
      this.parlourLive = !!f;
      if (f && typeof f.debug === 'function') { try { f.debug(); } catch { /* debug optional */ } }
    } catch { this.parlourLive = false; }
  }

  private ensureHearse() {
    if (this.hearse && !this.hearse.destroyed) return;
    const kind = HEARSE_KINDS.find((k) => k in VEHICLE_SPECS) ?? 'sedan';
    try {
      this.hearse = this.game.spawnVehicle(kind, new THREE.Vector3(HEARSE_X, 0.9, HEARSE_Z), 0, 0x14161a);
      this.hearse.input.handbrake = true;
      this.ownedHearse = true;
    } catch { this.hearse = null; this.ownedHearse = false; }
  }

  private dropHearse() {
    if (!this.hearse || !this.ownedHearse) { this.hearse = null; return; }
    if (this.game.player.vehicle === this.hearse) { try { this.game.player.exit(); } catch { /* already out */ } }
    if (!this.hearse.destroyed) { try { this.game.removeVehicle(this.hearse); } catch { /* already gone */ } }
    this.hearse = null; this.ownedHearse = false;
  }

  private start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.open()) { this.game.hud.toast('HEARSE JOYRIDE', 'The hearse only comes out 22:00-04:00'); return; }
    this.parlourCheck();
    this.ensureHearse();
    if (!this.hearse || this.hearse.destroyed) { this.game.hud.toast('HEARSE JOYRIDE', 'No hearse at the parlour tonight'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - this.hearse.position.x, p.z - this.hearse.position.z) > 14 && this.game.player.vehicle !== this.hearse) {
      this.game.hud.toast('HEARSE JOYRIDE', 'Go to the hearse at the parlour first'); return;
    }
    if (this.game.player.vehicle && this.game.player.vehicle !== this.hearse) { try { this.game.player.exit(); } catch { /* already out */ } }
    try { this.game.player.enter(this.hearse); } catch { /* already seated */ }
    this.index = 0; this.stage = 'drive'; this.timeLeft = RUN_SECONDS; this.earned = 0; this.loaded = 0; this.caught = 0; this.catchCd = 0;
    this.active = true; this.hideMourner();
    this.wreathRings.forEach((r, i) => r.setVisible(i === 0));
    try { this.game.wanted?.addHeat(50); } catch { /* wanted optional */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'hearse-joyride', text: 'Load 4 flower wreaths - outrun the mourners' });
    this.game.hud.toast('HEARSE STOLEN!', `4 wreaths in 4 minutes - each +${PAY.petty} dollars, finish ${PAY.gig} dollars, clean run double`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private current() { return WREATHS[this.index] ?? null; }

  private arrive(w: { name: string; x: number; z: number }) {
    this.stage = 'load';
    this.mournerActive = true;
    if (this.mourner) {
      this.mourner.object.position.set(w.x + 9, 0, w.z + 7);
      this.mourner.object.rotation.y = Math.atan2(-9, -7);
      this.mourner.object.visible = true;
      try { this.mourner.play('run', 0.1); } catch { /* clip optional */ }
    }
    this.game.hud.toast(`WREATH ${this.index + 1}/${WREATHS.length} - ${w.name}`, 'Hold to load the wreath - a mourner is on foot, do not let him catch you');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.45 }); } catch { /* optional */ }
  }

  private hideMourner() {
    this.mournerActive = false;
    if (this.mourner) { this.mourner.object.visible = false; try { this.mourner.play('idle', 0); } catch { /* clip optional */ } }
  }

  private loadWreath() {
    const w = this.current(); if (!w || this.stage !== 'load') return;
    this.loaded++;
    this.earned += PAY.petty;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: `hearse wreath ${this.index + 1}` });
    this.game.hud.toast(`WREATH ${this.index + 1} LOADED`, `+${PAY.petty} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.wreathRings[this.index]?.setVisible(false);
    this.hideMourner();
    this.index++;
    if (this.index >= WREATHS.length) { this.finish(); return; }
    this.stage = 'drive';
    this.wreathRings[this.index]?.setVisible(true);
  }

  private finish() {
    this.runs++;
    const clean = this.caught === 0;
    const bonus = clean ? PAY.gig * 2 : PAY.gig;
    this.game.bus.emit('cash', { amount: bonus, reason: 'hearse midnight joyride complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'hearse-joyride', text: `4 wreaths loaded - +${bonus} dollars${clean ? ' (clean run, double)' : ''}` });
    this.game.hud.toast('JOYRIDE DONE!', `All 4 wreaths loaded - +${bonus} dollars${clean ? ' - CLEAN RUN, DOUBLE PAY!' : ` - caught ${this.caught}x`}`);
    this.end(true);
  }

  private end(ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    this.hideMourner();
    this.ring.setVisible(false); this.beam.setVisible(false);
    this.wreathRings.forEach((r) => r.setVisible(false));
    if (!ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'hearse-joyride', text: why });
      this.game.hud.toast('JOYRIDE OVER', why);
    }
    this.dropHearse();
    this.index = 0; this.setHud('');
  }

  private updateMourner(dt: number) {
    if (!this.mourner || !this.mournerActive || !this.mourner.object.visible) return;
    const p = this.game.player.position;
    const m = this.mourner.object.position;
    const dx = p.x - m.x, dz = p.z - m.z;
    const d = Math.hypot(dx, dz);
    if (d > 0.01) {
      m.x += (dx / d) * MOURNER_SPEED * dt;
      m.z += (dz / d) * MOURNER_SPEED * dt;
      this.mourner.object.rotation.y = Math.atan2(dx, dz);
    }
    try { this.mourner.update(dt); } catch { /* not ready */ }
    if (this.catchCd > 0) { this.catchCd -= dt; return; }
    if (d < CATCH_R) {
      this.caught++;
      this.timeLeft = Math.max(0, this.timeLeft - CATCH_COST);
      this.catchCd = CATCH_COOLDOWN;
      const w = this.current();
      if (w) { m.set(w.x + 12, 0, w.z + 9); this.mourner.object.rotation.y = Math.atan2(p.x - m.x, p.z - m.z); }
      this.game.hud.toast('CAUGHT BY A MOURNER!', `-${CATCH_COST} seconds - ${this.caught} catch${this.caught === 1 ? '' : 'es'} - clean-run double is lost`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) { this.setHud(''); return; }
    this.signMat.emissiveIntensity = this.open() ? 0.7 + Math.sin(this.game.time * 3) * 0.35 : 0.2;

    if (!this.active) {
      if (camNear && this.open()) this.ensureHearse();
      else if (camNear && !this.open() && this.hearse && !this.ownedHearse) this.hearse = null;
      const hx = this.hearse?.position.x ?? HEARSE_X;
      const hz = this.hearse?.position.z ?? HEARSE_Z;
      if (camNear) {
        this.blip.x = hx; this.blip.z = hz; this.blip.color = this.open() ? '#9be29b' : '#5a6a72'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
        this.ring.set(hx, 0.06, hz, 2.4 + Math.sin(this.game.time * 3) * 0.3);
        this.ring.setColor(this.open() ? 0x9be29b : 0x5a6a72);
        this.ring.setVisible(true);
        this.beam.setVisible(false);
      } else this.ring.setVisible(false);
      const p = this.game.player.position;
      const nearHearse = this.hearse ? Math.hypot(p.x - this.hearse.position.x, p.z - this.hearse.position.z) < 10 : Math.hypot(p.x - HEARSE_X, p.z - HEARSE_Z) < 10;
      if (camNear && !this.game.dead && nearHearse && this.open() && this.hearse && !this.hearse.destroyed) {
        (this.game as any).interact?.offer({
          id: 'hearse-joyride-steal', x: hx, y: 1, z: hz, r: 10, priority: 4, vehicleOk: true,
          label: `Steal the hearse - 4 wreaths, finish pays ${PAY.gig} dollars, clean run double`,
          act: () => this.start(),
        });
        this.setHud(`HEARSE JOYRIDE - 4 wreaths, each ${PAY.petty} dollars, finish ${PAY.gig} dollars (double if never caught)${this.parlourLive ? ' - parlour on site' : ''} - joyrides ${this.runs}`);
      } else this.setHud(this.open() ? 'HEARSE JOYRIDE - steal the black hearse outside the parlour' : 'HEARSE JOYRIDE - 22:00-04:00 - the mourners rest by day');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'Out of time - the wreaths were never loaded'); return; }
    if (!this.hearse || this.hearse.destroyed || this.game.player.vehicle !== this.hearse) {
      this.end(false, this.hearse?.destroyed ? 'The hearse broke down' : 'You left the hearse - joyride abandoned');
      return;
    }
    const w = this.current();
    if (!w) { this.finish(); return; }
    this.blip.x = w.x; this.blip.z = w.z; this.blip.color = this.stage === 'load' ? '#ffd23f' : '#9be29b'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    const pos = this.hearse.position;
    const dist = Math.hypot(pos.x - w.x, pos.z - w.z);
    this.ring.set(w.x, 0.06, w.z, 2.6 + Math.sin(this.game.time * 5) * 0.25);
    this.ring.setColor(this.stage === 'drive' ? 0x9be29b : 0xffd23f);
    this.ring.setVisible(true);
    this.beam.set(w.x, 0, w.z, 1.4); this.beam.setColor(this.stage === 'drive' ? 0x9be29b : 0xffd23f); this.beam.setVisible(true);
    if (this.stage === 'drive') {
      if (dist < ARRIVE_R && Math.abs(this.hearse.speed) < 5) this.arrive(w);
    } else if (!this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'hearse-joyride-load', x: pos.x, y: 1.2, z: pos.z, r: 10, priority: 6, hold: HOLD_S, vehicleOk: true,
        label: `Load the wreath - ${w.name} ${this.index + 1}/${WREATHS.length} - hold to work - +${PAY.petty} dollars`,
        act: () => this.loadWreath(),
      });
      this.updateMourner(dt);
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.stage === 'drive'
      ? `WREATH ${this.index + 1}/${WREATHS.length} - ${w.name} - ${Math.round(dist)}m - ${mins}:${String(secs).padStart(2, '0')} left - earned ${this.earned} dollars - caught ${this.caught}`
      : `WREATH ${this.index + 1}/${WREATHS.length} - LOAD ${w.name} - ${mins}:${String(secs).padStart(2, '0')} left - mourner chasing${this.caught ? ` - caught ${this.caught}x (no double)` : ' - stay clean for double'}`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.open(), parlourLive: this.parlourLive,
      wreath: this.index + 1, wreaths: WREATHS.length, stage: this.stage, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      earned: this.earned, loaded: this.loaded, caught: this.caught, runs: this.runs,
      hasHearse: !!this.hearse && !this.hearse.destroyed, mournerActive: this.mournerActive, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); this.beam.remove(); this.wreathRings.forEach((r) => r.remove()); } catch { /* already gone */ }
    this.dropHearse();
    this.hideMourner();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).hearseJoyride;
  }
}
