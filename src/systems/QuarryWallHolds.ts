/**
 * S4321 - Quarry Wall Holds, the ring rebuild: the ring is the grip.
 * A hold only grips while the rock face still rings after a blast, so you
 * climb on the ring, not on a route list. Start for PAY.petty (150 s), then
 * tap the one grip offer while the face rings: 6 clean grips pay PAY.job,
 * a grip on a silent face costs 10 s. One merged quarry front (face + hold
 * rail), one parked real car, six PropKit props, one ground ring (<= 3 m)
 * and one unique emissive material shared by the face ring and the front
 * lamp. (1260, -720, ground y ~4.0, rust and gold.)
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 1260, CZ = -720;
const WALL_Z = CZ + 7;              // quarry front, south face toward the show spot
const BASE_X = CX, BASE_Z = CZ;     // grip / start point, 7 m in front of the face
const NEAR = 300, TOTAL_S = 150, NEED = 6;
const RING_S = 4.5, SILENT_S = 3.5, AFTER_GRIP_S = 2.6; // blast ring, quiet, quiet after a clean grip
const GOLD = 0xffc933, RUST = 0xc25a24, STONE = 0x8a7a68, DARK = 0x6e5f52, TOP_C = 0x3cdc5a;
const STEPS = [           // hold rail: height above ground, lateral offset from CX
  { y: 2, dx: 0 }, { y: 4, dx: -4 }, { y: 6, dx: 4 }, { y: 8, dx: -4 }, { y: 10, dx: 4 }, { y: 12, dx: 0 },
];

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class QuarryWallHolds implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private ring: InstHandle | null = null;
  private climber: InstHandle | null = null;
  private faceRing: THREE.Mesh | null = null;
  private lampHead: THREE.Mesh | null = null;
  private glowMat: THREE.MeshStandardMaterial | null = null;
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private blip: Blip = { x: BASE_X, z: BASE_Z, color: '#ffc933', size: 9 };
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private gy = 4;
  private left = TOTAL_S;
  private clean = 0; private silentGrips = 0; private wins = 0;
  private ringing = false;
  private ringT = 0;
  private gripCd = 0;
  private climberShown = -1;
  private lastRingingHud = '';

  constructor(private game: Game) {
    (game as any).quarryWallHolds = this;
    this.group.name = 'quarry-wall-holds';
    game.gfx.scene.add(this.group);
    try { this.gy = game.city?.heightAt(CX, CZ) ?? 4; } catch { this.gy = 4; }
    if (!Number.isFinite(this.gy)) this.gy = 4;
    this.buildFront();
    this.buildGlow();
    this.buildDressing();
    this.spawnCar();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down mid-climb'); });
  }

  busy(): boolean { return this.active; }
  stop() { if (this.active) this.end(false, 'Climb called off'); }

  debug() {
    return { active: this.active, visible: this.group.visible, clean: this.clean, silentGrips: this.silentGrips, wins: this.wins, ringing: this.ringing, timeLeft: Math.max(0, Math.ceil(this.left)), gy: Math.round(this.gy * 10) / 10 };
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number) => {
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    put(new THREE.BoxGeometry(26, 14.5, 1.4), STONE, CX, this.gy + 7.25, WALL_Z + 0.7); // main face
    put(new THREE.BoxGeometry(28, 1, 2.2), DARK, CX, this.gy + 0.5, WALL_Z + 0.6);       // foot bench
    put(new THREE.BoxGeometry(27, 0.8, 1.6), 0x9c8d7c, CX, this.gy + 14.6, WALL_Z + 0.6); // top lip
    for (let i = 0; i < 9; i++) { // strata slabs jutting toward the player
      put(new THREE.BoxGeometry(3.4, 1.5, 1.1), i % 3 ? STONE : RUST, CX - 11 + (i % 5) * 5.5, this.gy + 1.6 + i * 1.5, WALL_Z - 0.35);
    }
    for (let i = 0; i < 6; i++) { // rubble at the foot
      put(new THREE.BoxGeometry(1.2, 0.7, 1.4), DARK, CX - 9 + i * 3.6, this.gy + 0.35, WALL_Z - 1.6 - (i % 2) * 0.7);
    }
    for (let s = 0; s < STEPS.length; s++) { // the hold rail: one bar + three nubs per step
      const x = CX + STEPS[s].dx;
      put(new THREE.BoxGeometry(6.4, 0.28, 0.28), GOLD, x, this.gy + STEPS[s].y, WALL_Z - 0.55);
      for (const ox of [-2.4, 0, 2.4]) put(new THREE.BoxGeometry(0.55, 0.55, 0.6), s === STEPS.length - 1 ? TOP_C : GOLD, x + ox, this.gy + STEPS[s].y, WALL_Z - 0.75);
    }
    // lamp pole (head uses the shared glow material, added separately)
    put(new THREE.BoxGeometry(0.22, 3.9, 0.22), DARK, CX - 9, this.gy + 1.95, BASE_Z - 4);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const wall = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }));
    wall.name = 'quarry-face'; wall.castShadow = false; wall.receiveShadow = true;
    wall.matrixAutoUpdate = false; wall.updateMatrix(); wall.userData.hero = true;
    this.group.add(wall);
  }

  private buildGlow() {
    this.glowMat = mats.unique({ color: 0x1a1206, emissive: GOLD, emissiveIntensity: 0.15 });
    const ringGeo = new THREE.TorusGeometry(2.2, 0.12, 8, 28);
    this.myGeos.push(ringGeo);
    this.faceRing = new THREE.Mesh(ringGeo, this.glowMat);
    this.faceRing.position.set(CX, this.gy + 7.5, WALL_Z - 0.25);
    this.faceRing.castShadow = false;
    this.group.add(this.faceRing);
    const headGeo = new THREE.BoxGeometry(0.7, 0.4, 0.45);
    this.myGeos.push(headGeo);
    this.lampHead = new THREE.Mesh(headGeo, this.glowMat);
    this.lampHead.position.set(CX - 9, this.gy + 3.95, BASE_Z - 4);
    this.lampHead.castShadow = false;
    this.group.add(this.lampHead);
    this.climber = inst.add('sphere', { x: CX, y: this.gy + 1, z: WALL_Z - 1.1, scale: 0.45, color: 0xff7a1a, owner: this.group });
    this.climber.setVisible(false);
  }

  private buildDressing() {
    props.add(this.group, 'neon', { x: CX, y: this.gy + 4.4, z: WALL_Z - 0.95, rotY: Math.PI, text: 'HOLDS', color: GOLD });
    props.add(this.group, 'lamp', { x: CX + 10, z: BASE_Z - 4 });
    props.add(this.group, 'floodlight', { x: CX + 10, z: BASE_Z - 6, rotY: Math.PI });
    props.add(this.group, 'crates', { x: CX + 6, z: BASE_Z - 5, rotY: 0.2 });
    props.add(this.group, 'cones', { x: CX + 2, z: BASE_Z - 4, rotY: Math.PI / 2, color: GOLD });
    props.add(this.group, 'stall', { x: CX - 6, z: BASE_Z - 5, rotY: 0.3, text: 'HOLDS SHOP', color: RUST });
    this.ring = inst.add('ring', { x: BASE_X, y: this.gy + 0.06, z: BASE_Z, scale: 2.5, color: GOLD, owner: this.group });
  }

  private spawnCar() {
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX - 13, this.gy + 0.9, BASE_Z - 8), Math.PI / 2, 0xb8571f);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private start() {
    if (this.active || this.disposed || this.game.dead || this.game.player?.vehicle) return;
    if (!charge(this.game, PAY.petty, 'quarry wall climb')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to climb`); return; }
    this.active = true; this.left = TOTAL_S; this.clean = 0; this.silentGrips = 0; this.gripCd = 0;
    this.ringing = true; this.ringT = RING_S; // first blast: the face rings at once
    this.drawClimber();
    this.game.bus.emit('mission', { kind: 'start', id: 'quarry-wall-holds', text: 'Grip only while the face rings - 6 clean grips' });
    this.game.hud.toast('THE FACE RINGS', `Grip now - 6 clean grips pay ${PAY.job} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 2, BASE_Z) });
  }

  private grip() {
    if (!this.active || this.disposed || this.gripCd > 0) return;
    this.gripCd = 1.0;
    if (this.ringing) {
      this.clean++;
      this.ringing = false; this.ringT = AFTER_GRIP_S; // the grip takes the ring with it
      this.drawClimber();
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 2, BASE_Z) });
      if (this.clean >= NEED) { this.end(true, `6 clean grips with ${Math.ceil(this.left)} s to spare`); return; }
      this.game.hud.toast(`GRIP ${this.clean}/${NEED}`, 'Clean - the face went quiet, wait for the next ring');
    } else {
      this.silentGrips++;
      this.left = Math.max(0, this.left - 10);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 2, BASE_Z) });
      this.game.hud.toast('SILENT FACE!', 'No ring - that grip cost you 10 s');
    }
  }

  private drawClimber() {
    if (!this.climber) return;
    const idx = this.clean - 1;
    if (idx === this.climberShown) return;
    this.climberShown = idx;
    if (idx < 0) { this.climber.setVisible(false); return; }
    this.climber.setVisible(true);
    this.climber.set(CX + STEPS[idx].dx, this.gy + STEPS[idx].y, WALL_Z - 1.1, 0.45);
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.ringing = false;
    this.climberShown = -1; this.climber?.setVisible(false);
    this.setHud('');
    if (won) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'quarry wall ring climb' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'quarry-wall-holds', text: 'Six clean grips on the ring' });
      this.game.hud.toast('CLIMB BANKED!', `${why} - +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'quarry-wall-holds', text: why });
      this.game.hud.toast('CLIMB OVER', why);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR && !this.active) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const t = this.game.time;
    const pulse = this.ringing ? 1 + Math.sin(t * 12) * 0.05 : 1;
    if (this.faceRing) this.faceRing.scale.set(pulse, pulse, 1);
    if (this.glowMat) this.glowMat.emissiveIntensity = this.ringing ? 2.4 + Math.sin(t * 12) * 0.7 : 0.15;
    this.ring?.set(BASE_X, this.gy + 0.06, BASE_Z, this.ringing ? 2.7 + Math.sin(t * 6) * 0.15 : 2.5);
    this.ring?.setColor(this.ringing ? GOLD : 0x6b6f66);

    if (!this.active) {
      if (!this.game.dead && !this.game.player?.vehicle && this.game.player) {
        const p = this.game.player.position;
        if (Math.hypot(p.x - BASE_X, p.z - BASE_Z) < 7) {
          (this.game as any).interact?.offer({
            id: 'quarry-wall-holds-start', x: BASE_X, y: this.gy + 1, z: BASE_Z, r: 7, priority: 4,
            label: `Climb the quarry wall - ${PAY.petty} dollars, 6 grips pay ${PAY.job}`,
            act: () => this.start(),
          });
          this.setHud(`HOLDS - grip only while the face rings; ${PAY.petty} dollars to climb`);
          return;
        }
      }
      this.setHud('');
      return;
    }

    this.left -= d;
    if (this.left <= 0) { this.end(false, 'Out of time on the face'); return; }
    if (this.game.dead) { this.end(false, 'You went down mid-climb'); return; }
    const p = this.game.player.position;
    if (this.game.player.vehicle || Math.hypot(p.x - CX, p.z - CZ) > 35) { this.end(false, 'You left the quarry floor'); return; }
    if (this.gripCd > 0) this.gripCd -= d;
    this.ringT -= d;
    if (this.ringT <= 0) {
      if (this.ringing) { this.ringing = false; this.ringT = SILENT_S; }
      else {
        this.ringing = true; this.ringT = RING_S;
        (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.45, position: new THREE.Vector3(CX, this.gy + 2, BASE_Z) });
      }
    }
    this.game.frameBlips.push(this.blip);
    (this.game as any).interact?.offer({
      id: 'quarry-wall-holds-grip', x: BASE_X, y: this.gy + 1, z: BASE_Z, r: 7, priority: 4,
      label: this.ringing ? `GRIP - the face is ringing! ${this.clean}/${NEED}` : `Grip - face silent, wait for the ring ${this.clean}/${NEED}`,
      act: () => this.grip(),
    });
    const state = this.ringing ? 'RINGING - GRIP NOW' : 'FACE SILENT - WAIT';
    const hud = `${state} - ${this.clean}/${NEED} grips - ${Math.ceil(this.left)}s`;
    if (hud !== this.lastRingingHud) { this.lastRingingHud = hud; this.setHud(hud); }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true; this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car && this.game.vehicles?.includes(this.car)) {
      try { this.game.removeVehicle(this.car); } catch { /* streamer may own it now */ }
    }
    this.car = null;
    this.ring?.remove(); this.ring = null;
    this.climber?.remove(); this.climber = null;
    this.glowMat?.dispose(); this.glowMat = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).quarryWallHolds;
  }
}
