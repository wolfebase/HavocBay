/**
 * S999 - Fog Chase: headlights only, nobody sees the chase.
 * Night hours 22:00-04:00 at (-13, 205), on the pavement west of the x=0
 * street (the home board, lamps and ring sit 9-17 m off the carriageway).
 * In a car, take the offer and a rival
 * car (muscle, else sedan) pulls away into the fog. Follow it through 4
 * blipped road turns: be within 20 m of the rival when it takes a turn for
 * PAY.petty (+25% while wanted), finish all 4 in 4 minutes for PAY.heist.
 * The rival speeds up 2 m/s per turn; losing it by over 30 m for 5 s ends
 * the chase. Real fog via game.weather when present, merged headlight cones
 * on the rival always (the fog fallback, and the show spot).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const HOME_X = -13, HOME_Z = 205;
const NEAR = 320;
const RUN_SECONDS = 240;
const TURNS = 4;
const TURN_R = 14; // rival within this of a turn point = taken
const KEEP_R = 20; // player must be within this of the rival at a turn
const LOSE_R = 30; // player further than this from the rival...
const LOSE_S = 5; // ...for this many seconds ends the chase
const BASE_SPEED = 13; // rival target m/s; +2 per turn
const RIVAL_KINDS = ['muscle', 'sports', 'sedan-sports', 'sedan'];

interface Turn { x: number; z: number; }

export class FogChase implements System {
  static anchor = { x: HOME_X, z: HOME_Z, r: 100 };
  private group = new THREE.Group();
  private homeRing!: InstHandle;
  private turnRing!: InstHandle;
  private turnBeam!: InstHandle;
  private blip: Blip = { x: HOME_X, z: HOME_Z, color: '#9fd8ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private rival: Vehicle | null = null;
  private turns: Turn[] = [];
  private turnIdx = 0;
  private timeLeft = 0;
  private loseT = 0;
  private earned = 0;
  private chases = 0;
  private prevWeather: string | null = null;
  private coneMesh: THREE.Mesh | null = null;
  private coneMat: THREE.MeshBasicMaterial | null = null;
  private coneGeo: THREE.BufferGeometry | null = null;

  constructor(private game: Game) {
    (game as any).fogChase = this;
    this.group.name = 'fog-chase';
    game.gfx.scene.add(this.group);
    this.buildHome();
    this.homeRing = inst.add('ring', { x: HOME_X, y: 0.06, z: HOME_Z, scale: 3, color: 0x9fd8ff, owner: this.group });
    this.turnRing = inst.add('ring', { x: HOME_X, y: 0.06, z: HOME_Z, scale: 4, color: 0xffd23f, owner: this.group, visible: false });
    this.turnBeam = inst.add('beam', { x: HOME_X, y: 0, z: HOME_Z, sx: 0.6, sy: 12, sz: 0.6, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfe3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endChase(false, 'Busted - chase over'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'fog-chase', name: 'FOG CHASE', glyph: 'F', bg: '#14304a',
        rows: () => [
          { t: 'Fog Chase', s: this.running ? `Turn ${this.turnIdx + 1}/${TURNS} - ${Math.ceil(this.timeLeft)}s left` : this.isOpen() ? 'Open 22:00-04:00 - drive to the ring in a car' : 'Closed - opens 22:00', c: '#9fd8ff' },
          { t: 'Start a chase', s: this.running ? 'Chase live' : `4 foggy turns - finish pays ${PAY.heist} dollars`, act: () => { if (!this.running && this.isOpen()) this.startChase(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 22 || h < 4;
  }

  private fogOn(): boolean {
    const w = (this.game as any).weather;
    if (!w) return false;
    if (typeof w.cur?.fog === 'number') return w.cur.fog > 0.5;
    return w.name === 'fog';
  }

  private rivalKind(): string {
    for (const k of RIVAL_KINDS) if (k in VEHICLE_SPECS) return k;
    return 'sedan';
  }

  private buildHome() {
    // Two lamp posts + a fog board, merged into one mesh, one shared material.
    const parts: THREE.BufferGeometry[] = [];
    const add = (x: number, y: number, z: number, w: number, h: number, d: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(g);
    };
    add(HOME_X - 4, 1.6, HOME_Z, 0.25, 3.2, 0.25); add(HOME_X + 4, 1.6, HOME_Z, 0.25, 3.2, 0.25);
    add(HOME_X - 4, 3.35, HOME_Z, 0.6, 0.3, 0.6); add(HOME_X + 4, 3.35, HOME_Z, 0.6, 0.3, 0.6);
    add(HOME_X, 1.5, HOME_Z, 4.4, 1, 0.15); add(HOME_X - 2.2, 0.75, HOME_Z, 0.15, 1.5, 0.15); add(HOME_X + 2.2, 0.75, HOME_Z, 0.15, 1.5, 0.15);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x8fb4c9, roughness: 0.6, metalness: 0.4 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private startChase() {
    if (this.disposed || this.running || this.game.dead || !this.isOpen()) return;
    if (!this.game.player.vehicle || this.game.player.vehicle.destroyed) return;
    // Real fog when weather exists; headlight cones are the fallback either way.
    const w = (this.game as any).weather;
    if (w) {
      this.prevWeather = typeof w.name === 'string' ? w.name : null;
      try { if (!this.fogOn() && typeof w.setWeather === 'function') w.setWeather('fog', true); } catch { /* fog is dressing */ }
    }
    // 4 turns along the road grid: +z, then east, then back west - a loop back past home.
    this.turns = [
      { x: 0, z: 246 }, { x: 82, z: 246 }, { x: 82, z: 164 }, { x: 0, z: 164 },
    ];
    try {
      const v = this.game.spawnVehicle(this.rivalKind(), new THREE.Vector3(0, 0.9, 228), 0, 0xd8121f);
      v.driver = 'ai'; v.input.handbrake = false; v.headlightsOn = true;
      this.rival = v;
      this.attachCones(v);
    } catch { this.rival = null; }
    if (!this.rival) { this.game.hud.toast('FOG CHASE', 'No rival car available - try again'); return; }
    this.running = true; this.turnIdx = 0; this.timeLeft = RUN_SECONDS;
    this.loseT = 0; this.earned = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'fog-chase', text: 'Follow the rival through 4 foggy turns - finish pays a heist' });
    this.game.hud.toast('FOG CHASE', 'Stay within 20 m at each turn - 4 turns, 4 minutes');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  /** Merged headlight cones (one mesh, one uniqueBasic material) riding on the rival. */
  private attachCones(v: Vehicle) {
    this.detachCones();
    const parts: THREE.BufferGeometry[] = [];
    for (const sx of [-0.75, 0.75]) {
      const g = new THREE.CylinderGeometry(2.4, 0.16, 15, 10, 1, true);
      g.rotateX(Math.PI / 2); // axis along +z, wide end forward
      g.translate(sx, 0.55, 9.5);
      parts.push(g);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.coneGeo = geo;
    this.coneMat = mats.uniqueBasic({ color: 0xfff2cc, transparent: true, opacity: 0.22, depthWrite: false, fog: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(geo, this.coneMat);
    mesh.castShadow = false; mesh.renderOrder = 2;
    v.mesh.add(mesh);
    this.coneMesh = mesh;
  }

  private detachCones() {
    if (this.coneMesh) { this.coneMesh.parent?.remove(this.coneMesh); this.coneMesh = null; }
    this.coneGeo?.dispose(); this.coneGeo = null;
    this.coneMat?.dispose(); this.coneMat = null;
  }

  /** Steer the rival toward the current turn, capped at BASE_SPEED + 2 per turn taken. */
  private steerRival(dt: number) {
    const v = this.rival; if (!v || v.destroyed) return;
    const t = this.turns[this.turnIdx]; if (!t) return;
    const dx = t.x - v.position.x, dz = t.z - v.position.z;
    const dist = Math.hypot(dx, dz);
    const f = v.forward();
    const crossY = f.z * dx - f.x * dz;
    const target = BASE_SPEED + this.turnIdx * 2;
    const speed = Math.abs(v.speed);
    v.input.steer = THREE.MathUtils.clamp(-crossY * 0.12, -1, 1);
    v.input.handbrake = false;
    if (speed > target + 1.5) v.input.throttle = -0.45;
    else if (Math.abs(crossY) > dist * 0.85) v.input.throttle = 0.3;
    else if (dist < 12) v.input.throttle = 0.6;
    else v.input.throttle = 1;
    // If it has somehow stopped (crash / jam), nudge it forward.
    if (speed < 0.5 && dt > 0) v.input.throttle = 1;
  }

  private takeTurn() {
    const v = this.rival; if (!v || v.destroyed) return;
    const p = this.game.player.position;
    const gap = Math.hypot(p.x - v.position.x, p.z - v.position.z);
    const wanted = (this.game.wanted?.level ?? 0) > 0;
    if (gap <= KEEP_R) {
      const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
      this.earned += pay;
      this.game.bus.emit('cash', { amount: pay, reason: 'fog chase turn' });
      this.game.hud.toast(`TURN ${this.turnIdx + 1}/${TURNS} - STUCK TO IT`, `+${pay} dollars${wanted ? ' (wanted bonus)' : ''} - rival speeds up`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    } else {
      this.game.hud.toast(`TURN ${this.turnIdx + 1}/${TURNS} - LOST IT`, `You were ${Math.round(gap)} m back - no turn pay`);
    }
    this.turnIdx++;
    if (this.turnIdx >= TURNS) this.finishChase();
  }

  private finishChase() {
    this.chases++;
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'fog chase complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'fog-chase', text: `All 4 foggy turns - +${PAY.heist} dollars` });
    this.game.hud.toast('CHASE COMPLETE!', `All 4 turns - +${PAY.heist} dollars heist payout`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
    this.endChase(true);
  }

  private endChase(ok = false, why = '') {
    if (!this.running && !this.rival) return;
    this.running = false;
    const v = this.rival; this.rival = null;
    if (v && !v.destroyed && this.game.player.vehicle !== v) {
      try { this.detachCones(); v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
    } else this.detachCones();
    this.turnRing.setVisible(false); this.turnBeam.setVisible(false);
    this.setHud('');
    if (!ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'fog-chase', text: why });
      this.game.hud.toast('CHASE OVER', why);
    }
    if (this.prevWeather && this.prevWeather !== 'fog') {
      try { const w = (this.game as any).weather; if (w && typeof w.setWeather === 'function') w.setWeather(this.prevWeather, true); } catch { /* leave fog */ }
    }
    this.prevWeather = null;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - HOME_X, cam.z - HOME_Z) < NEAR || this.running;
    this.group.visible = camNear;
    this.homeRing.setVisible(camNear && !this.running);
    if (!camNear && !this.running) return;
    if (!this.running) {
      if (this.isOpen()) {
        this.blip.x = HOME_X; this.blip.z = HOME_Z; this.blip.color = '#9fd8ff'; this.blip.size = 9;
        this.game.frameBlips.push(this.blip);
        const p = this.game.player.position;
        if (this.game.player.vehicle && !this.game.dead && (p.x - HOME_X) ** 2 + (p.z - HOME_Z) ** 2 < 36) {
          (this.game as any).interact?.offer({
            id: 'fog-chase-start', x: HOME_X, y: 1, z: HOME_Z, r: 6, priority: 4, vehicleOk: true,
            label: `Fog Chase - follow the rival, finish pays ${PAY.heist} dollars`,
            act: () => this.startChase(),
          });
        }
        this.setHud('');
      } else if (this.game.player.vehicle) {
        this.setHud('FOG CHASE - opens 22:00-04:00 (in fog, in a car, at the ring)');
      } else this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endChase(false, 'Time up - the rival vanished into the fog'); return; }
    if (!this.game.player.vehicle) { this.endChase(false, 'Left the car - chase over'); return; }
    const v = this.rival;
    if (!v || v.destroyed) { this.endChase(false, 'The rival wrecked out'); return; }
    const t = this.turns[this.turnIdx];
    if (!t) { this.endChase(false, 'Route lost'); return; }
    this.steerRival(dt);
    this.blip.x = t.x; this.blip.z = t.z; this.blip.color = '#ffd23f'; this.blip.size = 9;
    this.game.frameBlips.push(this.blip);
    this.turnRing.set(t.x, 0.06, t.z, 4 + Math.sin(this.game.time * 5) * 0.4);
    this.turnBeam.set(t.x, 0, t.z, 1);
    this.turnRing.setVisible(true); this.turnBeam.setVisible(true);
    const p = this.game.player.position;
    const gap = Math.hypot(p.x - v.position.x, p.z - v.position.z);
    if (Math.hypot(t.x - v.position.x, t.z - v.position.z) < TURN_R) { this.takeTurn(); return; }
    if (gap > LOSE_R) this.loseT += dt; else this.loseT = Math.max(0, this.loseT - dt * 2);
    if (this.loseT > LOSE_S) { this.endChase(false, `Lost the rival - over ${LOSE_R} m back for ${LOSE_S} s`); return; }
    const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
    const wanted = (this.game.wanted?.level ?? 0) > 0;
    this.setHud(`FOG CHASE - TURN ${this.turnIdx + 1}/${TURNS} - ${mins}:${String(secs).padStart(2, '0')} left - gap ${Math.round(gap)} m (keep under ${KEEP_R})${this.loseT > 0 ? ` - CLOSING IN ${Math.ceil(LOSE_S - this.loseT)}s` : ''}${wanted ? ' - wanted bonus on' : ''} - earned ${this.earned} dollars`);
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running, visible: this.group.visible, running: this.running,
      turn: this.turnIdx, turns: this.turns.length, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      earned: this.earned, chases: this.chases, open: this.isOpen(), fog: this.fogOn(),
      rival: !!this.rival, rivalKind: this.rival?.kind ?? null, loseT: Math.round(this.loseT * 10) / 10,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.endChase(false);
    try { this.homeRing.remove(); this.turnRing.remove(); this.turnBeam.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).fogChase;
  }
}
