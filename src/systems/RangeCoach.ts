/**
 * S3575 Range Coach - a lit-target bay on the z = -82 kerb (-30, -64).
 * The fun is: the target is the light. A shot only counts while the
 * target glows, so you shoot the glow, not the paper. One offer starts
 * a 120-second session for PAY.petty; hold 1 s to fire at the shooting
 * point. A glowing shot pays PAY.petty, a dark shot costs 10 s, and
 * six glowing shots bank PAY.job. The target travels the brass rail
 * and the bay lamp breathes on one unique emissive material.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { charge } from '../core/Wallet';
import { PAY } from './Bank';

const CX = -30, CZ = -64; // shooting point / desk
const BAY_Z = -71; // stone bay front, on the pavement south of street z = -82
const RAIL_Z = -70;
const RAIL_X0 = -38, RAIL_X1 = -22;
const NEAR = 300;
const SESSION_TIME = 120;
const HOLD = 1;
const NEED = 6;
const GOLD = 0xffd23f, GREEN = 0x2f9e5b, STONE = 0x8a8d84, STONE_D = 0x6d726a, BRASS = 0xc9a227, DARK = 0x2c2f2c;

function tinted(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(hex);
  const n = g.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class RangeCoach implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private timeLeft = 0;
  private hits = 0;
  private drills = 0;
  private bestHits = 0;
  private targetX = RAIL_X0;
  private dir = 1;
  private glowing = false;
  private glowT = 0;
  private coach: CharacterModel | null = null;
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private targetMat = mats.unique({ color: 0x332a12, emissive: 0xffc933, emissiveIntensity: 0.15, roughness: 0.5 });
  private lampMat = mats.unique({ color: 0x1a1c14, emissive: 0xffd98a, emissiveIntensity: 1.4, roughness: 0.4 });
  private staticGeo: THREE.BufferGeometry | null = null;
  private targetGeo = new THREE.CylinderGeometry(0.55, 0.55, 0.09, 20);
  private lampGeo = new THREE.BoxGeometry(0.7, 0.28, 0.7);
  private targetMesh: THREE.Mesh;
  private lampMesh: THREE.Mesh;

  constructor(private game: Game) {
    (game as any).rangeCoach = this;
    this.group.name = 'range-coach';
    this.game.gfx.scene.add(this.group);
    this.load();
    this.build();
    this.targetGeo.rotateX(Math.PI / 2);
    this.targetMesh = new THREE.Mesh(this.targetGeo, this.targetMat);
    this.targetMesh.position.set(this.targetX, 1.55, RAIL_Z);
    this.targetMesh.castShadow = false;
    this.group.add(this.targetMesh);
    this.lampMesh = new THREE.Mesh(this.lampGeo, this.lampMat);
    this.lampMesh.position.set(CX, 4.05, BAY_Z - 0.3);
    this.group.add(this.lampMesh);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.4, color: GOLD, owner: this.group, visible: false });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD is a nicety */ }
    try {
      this.coach = new CharacterModel(MODELS.man);
      this.coach.applyLook(randomLook('worker', false, () => 0.37));
      this.coach.object.position.set(CX - 2.6, 0, CZ - 2.2);
      this.coach.object.rotation.y = Math.PI;
      this.coach.whenReady.then(() => this.coach?.play('idle', 0)).catch(() => {});
      this.group.add(this.coach.object);
    } catch { /* coach is dressing, not gameplay */ }
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(-38, 0.9, -75.8), Math.PI / 2, 0x2f9e5b);
      this.car.input.handbrake = true;
    } catch { /* parked car is dressing */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.live) this.endSession(false, 'coach called it - you went down'); });
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d);
      g.translate(x, y, z);
      parts.push(tinted(g, hex));
    };
    // Stone bay front facing the street (-z), with green recesses and a gold cap.
    box(CX, 1.8, BAY_Z, 24, 3.6, 1.2, STONE);
    box(CX, 0.18, BAY_Z, 24.6, 0.36, 1.7, STONE_D);
    box(CX, 3.75, BAY_Z, 24.6, 0.3, 1.6, GOLD);
    for (let i = 0; i < 6; i++) {
      const x = -41 + i * 4.4;
      box(x, 1.8, BAY_Z - 0.62, 1.1, 3.0, 0.24, STONE_D);
      box(x + 2.2, 1.7, BAY_Z - 0.62, 3.0, 2.2, 0.2, GREEN);
    }
    // Brass target rail on two posts, in front of the bay.
    for (const x of [RAIL_X0 - 1, RAIL_X1 + 1]) {
      box(x, 0.9, RAIL_Z, 0.22, 1.8, 0.22, DARK);
      box(x, 1.85, RAIL_Z, 0.34, 0.12, 0.34, BRASS);
    }
    box((RAIL_X0 + RAIL_X1) / 2, 1.95, RAIL_Z, RAIL_X1 - RAIL_X0 + 3, 0.12, 0.12, BRASS);
    box((RAIL_X0 + RAIL_X1) / 2, 1.15, RAIL_Z, RAIL_X1 - RAIL_X0 + 3, 0.1, 0.1, BRASS);
    // Lamp mast and shooting bench.
    box(CX, 3.4, BAY_Z - 0.3, 0.18, 6.8, 0.18, DARK);
    box(CX, 0.45, CZ + 2.2, 6.4, 0.9, 1.1, STONE_D);
    box(CX, 0.95, CZ + 2.2, 6.8, 0.12, 1.3, BRASS);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.staticGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Six PropKit props: the neon, lamp, floodlight, desk, sign and cones.
    props.add(this.group, 'neon', { x: CX, y: 4.6, z: BAY_Z - 1.0, rotY: Math.PI, text: 'RANGE', color: GOLD });
    props.add(this.group, 'lamp', { x: -36, z: -66.5 });
    props.add(this.group, 'floodlight', { x: -40, z: -68.5, rotY: Math.PI });
    props.add(this.group, 'desk', { x: -34, z: -63.2, rotY: 0.4, text: 'COACH' });
    props.add(this.group, 'sign', { x: -24, z: -66.5, rotY: Math.PI, text: 'LIT TARGET', color: GOLD });
    props.add(this.group, 'cones', { x: -26, z: -61.5, rotY: Math.PI / 2 });
  }

  private rangeBusy(): boolean {
    try { const d = (this.game as any).shootingRange?.debug?.(); return d?.session === true; } catch { return false; }
  }

  private startSession() {
    if (this.live || this.disposed || this.game.dead || this.game.player.vehicle) return;
    if (this.rangeBusy()) { this.game.hud.toast('COACH WAITING', 'A lane session is running at The Backstop'); return; }
    if (!charge(this.game, PAY.petty, 'range coach session')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed for a session`);
      return;
    }
    this.live = true; this.timeLeft = SESSION_TIME; this.hits = 0;
    this.targetX = RAIL_X0; this.dir = 1; this.glowing = true; this.glowT = 2.2;
    this.game.bus.emit('mission', { kind: 'start', id: 'range-coach-lit', text: 'Lit target: shoot the glow, 6 glowing shots bank job money' });
    this.game.hud.toast('LIT TARGET', `Shoot only while it glows - 6 glowing shots bank ${PAY.job} dollars`);
    this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.45);
  }

  private shoot() {
    if (!this.live || this.disposed) return;
    if (this.glowing) {
      this.hits++;
      this.game.bus.emit('shot', {
        from: new THREE.Vector3(this.game.player.position.x, 1.4, this.game.player.position.z),
        to: new THREE.Vector3(this.targetX, 1.55, RAIL_Z), weapon: 'pistol', byPlayer: true, hit: true,
      });
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'lit target hit' });
      this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.55);
      if (this.hits >= NEED) { this.endSession(true, 'six glowing shots'); return; }
    } else {
      this.timeLeft -= 10;
      this.game.hud.toast('DARK SHOT', '-10 seconds - wait for the glow');
      this.play('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.45);
      if (this.timeLeft <= 0) this.endSession(false, 'time up');
    }
  }

  private endSession(win: boolean, why: string) {
    if (!this.live) return;
    this.live = false; this.glowing = false;
    if (win) {
      this.drills++;
      if (this.hits > this.bestHits) this.bestHits = this.hits;
      this.save();
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'lit target session banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'range-coach-lit', text: `Lit target banked - ${Math.ceil(this.timeLeft)}s to spare` });
      this.game.hud.toast('SESSION BANKED', `6 glowing shots - +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'range-coach-lit', text: why });
      this.game.hud.toast('SESSION OVER', `${why} - ${this.hits}/6 glowing shots`);
    }
    this.setHud('');
  }

  busy(): boolean { return this.live; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    // The bay lamp breathes on its one unique emissive material.
    this.lampMat.emissiveIntensity = 1.25 + Math.sin(this.game.time * 2.2) * 0.55;
    if (this.coach && dx * dx + dz * dz < 14400) this.coach.update(d);
    const p = this.game.player.position;
    const pNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    if (this.live) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.endSession(false, 'time up'); }
      else if (this.game.dead || this.game.player.vehicle || pNear > 8100) {
        this.endSession(false, this.game.player.vehicle ? 'you got in a car' : 'you left the bay');
      } else {
        // The target travels the rail; the glow comes and goes on its own clock.
        this.targetX += this.dir * 2.0 * d;
        if (this.targetX >= RAIL_X1) { this.targetX = RAIL_X1; this.dir = -1; }
        if (this.targetX <= RAIL_X0) { this.targetX = RAIL_X0; this.dir = 1; }
        this.glowT -= d;
        if (this.glowT <= 0) { this.glowing = !this.glowing; this.glowT = this.glowing ? 2.2 : 1.6; }
        this.targetMat.emissiveIntensity = this.glowing ? 2.3 + Math.sin(this.game.time * 9) * 0.5 : 0.12;
        this.targetMesh.position.x = this.targetX;
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.blip.size = 10;
        this.game.frameBlips.push(this.blip);
        this.ring.setVisible(false);
        if (!this.game.dead && !this.game.player.vehicle && pNear < 20.25) {
          (this.game as any).interact?.offer({
            id: 'range-coach-shoot', x: CX, y: 1.5, z: CZ, r: 4.5, priority: 5, hold: HOLD,
            label: this.glowing ? `Shoot the glow - hold to fire, +${PAY.petty} dollars` : 'Shoot - target dark - hold to fire, -10 seconds',
            act: () => this.shoot(),
          });
        }
        const m = Math.floor(Math.max(0, this.timeLeft) / 60), s = Math.floor(Math.max(0, this.timeLeft) % 60);
        this.setHud(`LIT TARGET ${this.hits}/${NEED} - ${m}:${String(s).padStart(2, '0')} left - ${this.glowing ? 'GLOW! fire now' : 'dark - wait'}`);
      }
      return;
    }
    // At rest: the target parks dim at the rail end, one small ring, the RANGE sign.
    if (this.targetMesh.position.x !== RAIL_X0) this.targetMesh.position.x = RAIL_X0;
    this.targetMat.emissiveIntensity = 0.15;
    this.ring.set(CX, 0.06, CZ, 2.4);
    this.ring.setVisible(pNear < 1600);
    if (!this.game.dead && !this.game.player.vehicle && pNear < 16) {
      (this.game as any).interact?.offer({
        id: 'range-coach-start', x: CX, y: 1, z: CZ, r: 4, priority: 4,
        label: `Start lit target session - 2 minutes, ${PAY.petty} dollars entry`,
        act: () => this.startSession(),
      });
    }
    this.setHud(pNear < 16 ? 'Range Coach - shoot the glow, not the paper' : '');
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible, live: this.live, hits: this.hits,
      glowing: this.glowing, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      drills: this.drills, bestHits: this.bestHits, x: CX, z: CZ,
    };
  }

  private play(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* no audio */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private load() {
    try { const s = JSON.parse(localStorage.getItem('havocbay-range-coach') ?? '{}'); this.drills = Number(s.drills) || 0; this.bestHits = Number(s.bestHits) || 0; } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-range-coach', JSON.stringify({ drills: this.drills, bestHits: this.bestHits })); } catch { /* private mode */ }
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.ring?.remove();
    this.hud?.remove(); this.hud = null;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    if (this.coach) { this.group.remove(this.coach.object); this.coach = null; }
    this.game.gfx.scene.remove(this.group);
    this.staticGeo?.dispose(); this.staticGeo = null;
    this.targetGeo.dispose(); this.lampGeo.dispose();
    this.targetMat.dispose(); this.lampMat.dispose();
    delete (this.game as any).rangeCoach;
  }
}
