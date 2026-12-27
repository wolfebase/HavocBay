/**
 * S3762 - Palm Flats Concert Arena at block centre (451, 205), ground y 0.
 * One strong shape: a coral stage front with a turquoise CONCERT neon,
 * brass light towers and one real parked car at the kerb. The fun is the
 * crowd is the beat - a wave only counts while the front row is leaning
 * toward you, so you ride the crowd, not a seat.
 * Lean Wave: pay PAY.petty at the gate for a 120 s set. Hold 1 s at the
 * front row while it leans your way for PAY.petty; a flat-row call costs
 * 10 s off the set clock. 6 waves bank PAY.job early (2+ banks at the
 * end of the set). Hours 12:00-02:00. At rest: stage front, one ring,
 * parked car - crowd and beam only show during a set.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = 451, CZ = 205;
const NEAR = 300;
const STAGE_Y = 1.1;
const GATE = { x: 451, z: 201 };
const FRONT = { x: CX, z: 207.2 }; // front-row work spot, south of the stage front
const HEAD = new THREE.Vector3(451, 7.2, 201);
const SET_LEN = 120, WAVE_GOAL = 6, FLAT_COST = 10;
const LEAN_LEN = 2.6, CYCLE = 4; // lean window, then flat - one beat
const OPEN_H = 12, CLOSE_H = 2;
const CORAL = 0xff6a4d, TURQ = 0x26c6d9, STUCCO = 0xe8dcc4, BRASS = 0xc99a3a, DARK = 0x2b3040;
const FRONT_N = 12, BACK_N = 8;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z); parts.push(tint(flat(g), hex));
}

const _dir = new THREE.Vector3(), _mid = new THREE.Vector3(), _up = new THREE.Vector3(0, -1, 0);
const _q = new THREE.Quaternion(), _qt = new THREE.Quaternion();
const _axisX = new THREE.Vector3(1, 0, 0);

export class ConcertArena implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private disposed = false;
  private beamMat: THREE.MeshStandardMaterial;
  private beam: THREE.Mesh;
  private pool: THREE.Mesh;
  private kit!: THREE.Mesh;
  private ring: InstHandle;
  private folk: Crowd;
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private setOn = false;
  private setT = 0;
  private waves = 0;
  private waveCd = 0;
  private flatCd = 0;
  private lastLeaning = false;
  private crowdShown = false;

  constructor(private game: Game) {
    (game as any).concert = this;
    this.group.name = 'concert-arena';
    // One unique emissive material drives both moving things: the beam and
    // the light pool where it lands. It pulses up while the front row leans.
    this.beamMat = mats.unique({ color: 0x0d3a44, emissive: TURQ, emissiveIntensity: 0.4, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide, roughness: 0.6 });
    const beamGeo = new THREE.ConeGeometry(2.2, 1, 14, 1, true);
    beamGeo.translate(0, -0.5, 0);
    this.beam = new THREE.Mesh(beamGeo, this.beamMat);
    this.beam.frustumCulled = false;
    this.beam.castShadow = false;
    this.beam.visible = false;
    this.group.add(this.beam);
    const poolGeo = new THREE.CircleGeometry(2.4, 18).rotateX(-Math.PI / 2);
    this.pool = new THREE.Mesh(poolGeo, this.beamMat);
    this.pool.castShadow = false;
    this.pool.visible = false;
    this.group.add(this.pool);
    this.buildFront();
    this.buildProps();
    this.folk = crowd('casual', FRONT_N + BACK_N, { owner: this.group });
    for (let i = 0; i < FRONT_N + BACK_N; i++) this.folk.setVisible(i, false);
    this.ring = inst.add('ring', { x: GATE.x, y: 0.06, z: GATE.z, scale: 2.5, color: 0xffd23e, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.gfx.scene.add(this.group);
    try {
      this.car = game.spawnVehicle('sedan', new THREE.Vector3(CX, 0.9, 239.5), Math.PI, 0x2a6fd8);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
    game.bus.on('playerDied', () => { if (!this.disposed && this.setOn) this.endSet(false, 'You went down mid-set'); });
  }

  private buildFront() {
    const p: THREE.BufferGeometry[] = [];
    // stage deck + back wall (turquoise trim, sand deck)
    part(p, new THREE.BoxGeometry(24, STAGE_Y, 9), CX, STAGE_Y / 2, 214, 0, 0, 0, 0xe6d3a3);
    part(p, new THREE.BoxGeometry(24, 0.25, 9.4), CX, STAGE_Y + 0.1, 214, 0, 0, 0, TURQ);
    part(p, new THREE.BoxGeometry(24, 6.5, 0.4), CX, 3.25, 218.4, 0, 0, 0, STUCCO);
    part(p, new THREE.BoxGeometry(24, 0.5, 0.5), CX, 6.8, 218.4, 0, 0, 0, CORAL);
    // coral front: two towers + lintel, central opening so the beam shows
    for (const s of [-1, 1]) {
      part(p, new THREE.BoxGeometry(5.5, 6.2, 0.7), CX + s * 9.25, 3.1, 209.5, 0, 0, 0, STUCCO);
      part(p, new THREE.BoxGeometry(5.5, 0.7, 0.9), CX + s * 9.25, 6.5, 209.5, 0, 0, 0, CORAL);
      part(p, new THREE.BoxGeometry(0.7, 6.2, 1.1), CX + s * 6.5, 3.1, 209.5, 0, 0, 0, 0xd8c9a8);
    }
    part(p, new THREE.BoxGeometry(13, 1.6, 0.7), CX, 5.4, 209.5, 0, 0, 0, STUCCO);
    part(p, new THREE.BoxGeometry(13.6, 0.55, 0.9), CX, 6.5, 209.5, 0, 0, 0, CORAL);
    // coral roof beams across the front
    for (let i = -3; i <= 3; i++) part(p, new THREE.BoxGeometry(0.5, 0.5, 4.2), CX + i * 3.2, 7.2, 210.5, 0, 0, 0, CORAL);
    part(p, new THREE.BoxGeometry(22, 0.45, 0.45), CX, 7.2, 208.4, 0, 0, 0, CORAL);
    part(p, new THREE.BoxGeometry(22, 0.45, 0.45), CX, 7.2, 212.6, 0, 0, 0, CORAL);
    // brass light towers either side of the gate, beam head on the bar
    for (const s of [-1, 1]) {
      part(p, new THREE.CylinderGeometry(0.22, 0.3, 7.2, 10), GATE.x + s * 5.5, 3.6, GATE.z, 0, 0, 0, BRASS);
      part(p, new THREE.BoxGeometry(1.1, 0.35, 1.1), GATE.x + s * 5.5, 0.18, GATE.z, 0, 0, 0, DARK);
    }
    part(p, new THREE.BoxGeometry(12.4, 0.4, 0.5), GATE.x, 7.2, GATE.z, 0, 0, 0, BRASS);
    part(p, new THREE.BoxGeometry(12.4, 0.2, 0.2), GATE.x, 6.9, GATE.z, 0, 0, 0, TURQ);
    part(p, new THREE.CylinderGeometry(0.55, 0.35, 0.8, 12), HEAD.x, HEAD.y - 0.3, HEAD.z, 0.9, 0, 0, BRASS);
    // speaker stacks flanking the opening
    for (const s of [-1, 1]) {
      part(p, new THREE.BoxGeometry(1.5, 4.2, 1.1), CX + s * 13.2, 2.1, 209.5, 0, 0, 0, DARK);
      part(p, new THREE.BoxGeometry(1.3, 0.3, 0.9), CX + s * 13.2, 3.9, 209.5, 0, 0, 0, CORAL);
    }
    // sand apron in front of the gate
    part(p, new THREE.BoxGeometry(30, 0.12, 8), CX, 0.06, 197, 0, 0, 0, 0xe8d8b0);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    this.kit = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }));
    this.kit.name = 'concert-kit';
    this.kit.castShadow = false;
    this.kit.receiveShadow = true;
    this.kit.matrixAutoUpdate = false;
    this.kit.updateMatrix();
    this.group.add(this.kit);
  }

  private buildProps() {
    props.add(this.group, 'neon', { x: CX, y: 4.6, z: 208.9, rotY: Math.PI, text: 'CONCERT', color: TURQ });
    props.add(this.group, 'lamp', { x: CX - 9, z: 196 });
    props.add(this.group, 'stage', { x: CX + 16, z: 207.5, rotY: Math.PI, text: 'DJ', color: TURQ });
    props.add(this.group, 'stall', { x: CX + 8, z: 198.5, rotY: -0.2, text: 'MERCH', color: TURQ });
    props.add(this.group, 'floodlight', { x: CX - 12, z: 210 });
    props.add(this.group, 'cones', { x: CX + 9, z: 195.5, rotY: Math.PI / 2 });
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H || h < CLOSE_H;
  }

  private leaning(t: number): boolean { return (t % CYCLE) < LEAN_LEN; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private startSet() {
    if (this.setOn) return;
    if (!this.open()) {
      this.game.hud.toast('CONCERT ARENA CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`);
      return;
    }
    if (!charge(this.game, PAY.petty, 'concert set')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the set`);
      return;
    }
    this.setOn = true;
    this.setT = 0;
    this.waves = 0;
    this.waveCd = 0;
    this.flatCd = 0;
    this.lastLeaning = false;
    this.showCrowd(true);
    this.beam.visible = true;
    this.pool.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'concert-lean', text: 'Lean Wave - ride the front row while it leans your way' });
    this.game.hud.toast('LEAN WAVE', `Ride ${WAVE_GOAL} waves - 120 seconds, hold while the row leans`);
  }

  private showCrowd(on: boolean) {
    if (on === this.crowdShown) return;
    this.crowdShown = on;
    for (let i = 0; i < FRONT_N + BACK_N; i++) {
      this.folk.setVisible(i, on);
      if (!on) { this.folk.tilt(i, null); continue; }
      // front row on the apron edge, back row a step south; all face the stage (+z)
      const front = i < FRONT_N;
      const x = CX + (i % FRONT_N) * (24 / (FRONT_N - 1)) - 12;
      const z = front ? 207.2 : 204.6;
      this.folk.setAt(i, x, 0, z, 0);
    }
  }

  private endSet(banked: boolean, reason: string) {
    if (!this.setOn) return;
    this.setOn = false;
    this.beam.visible = false;
    this.pool.visible = false;
    this.showCrowd(false);
    this.setHud('');
    if (banked) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'lean wave set' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'concert-lean' });
      this.game.hud.toast('SET BANKED!', `+${PAY.job} dollars - ${this.waves} waves ridden`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'concert-lean' });
      this.game.hud.toast('SET OVER', reason);
    }
  }

  private rideWave() {
    if (!this.setOn || this.waveCd > 0 || this.flatCd > 0) return;
    if (this.leaning(this.setT)) {
      this.waves++;
      this.waveCd = 1.8; // next wave needs a fresh lean
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'lean wave' });
      this.game.hud.toast(`WAVE ${this.waves}/${WAVE_GOAL}`, `+${PAY.petty} dollars - the row leaned your way`);
      if (this.waves >= WAVE_GOAL) this.endSet(true, '');
    } else {
      this.flatCd = 3;
      this.setT = Math.min(SET_LEN, this.setT + FLAT_COST);
      this.game.hud.toast('FLAT ROW', `The row is not leaning - 10 seconds lost`);
    }
  }

  busy() { return this.setOn; }

  debug() {
    return { active: this.setOn, visible: this.group.visible, waves: this.waves, setT: +this.setT.toFixed(1), leaning: this.setOn && this.leaning(this.setT), crowd: FRONT_N + BACK_N, open: this.open() };
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (this.setOn) {
      this.setT += d;
      this.waveCd = Math.max(0, this.waveCd - d);
      this.flatCd = Math.max(0, this.flatCd - d);
      const lean = this.leaning(this.setT);
      // beam sweeps the stage front; glow tracks the lean
      const tx = CX + Math.sin(this.setT * 0.9) * 9;
      _dir.set(tx - HEAD.x, STAGE_Y + 1 - HEAD.y, 214 - HEAD.z);
      const len = _dir.length();
      _mid.copy(HEAD).addScaledVector(_dir, 0.5);
      this.beam.position.copy(_mid);
      this.beam.scale.set(1, len, 1);
      _q.setFromUnitVectors(_up, _dir.normalize());
      this.beam.quaternion.copy(_q);
      this.pool.position.set(tx, STAGE_Y + 0.15, 214);
      const glow = lean ? 1.7 : 0.45;
      if (Math.abs(this.beamMat.emissiveIntensity - glow) > 0.05) {
        this.beamMat.emissiveIntensity = glow;
        this.beamMat.opacity = lean ? 0.38 : 0.16;
      }
      if (lean !== this.lastLeaning) {
        this.lastLeaning = lean;
        this.folk.act(-1, lean ? 'cheer' : 'stand');
      }
      if (dx * dx + dz * dz < 150 * 150) {
        // front row leans toward the player (south, -z); back row follows softer
        const env = lean ? Math.sin(Math.PI * ((this.setT % CYCLE) / LEAN_LEN)) : 0;
        for (let i = 0; i < FRONT_N; i++) {
          _qt.setFromAxisAngle(_axisX, -0.38 * env);
          this.folk.tilt(i, _qt);
        }
        for (let i = FRONT_N; i < FRONT_N + BACK_N; i++) {
          _qt.setFromAxisAngle(_axisX, -0.16 * env);
          this.folk.tilt(i, _qt);
        }
      }
      this.setHud(`LEAN WAVE ${this.waves}/${WAVE_GOAL} - ${Math.max(0, Math.ceil(SET_LEN - this.setT))}s left${lean ? ' - ROW LEANING!' : ' - wait for the lean'}`);
      if (onFoot && (p.x - FRONT.x) ** 2 + (p.z - FRONT.z) ** 2 < 20.25) {
        (this.game as any).interact?.offer({
          id: 'concert-lean-wave', x: FRONT.x, y: 1, z: FRONT.z, r: 4.5, priority: 6, hold: 1,
          label: lean ? `Ride the wave - hold, +${PAY.petty} dollars` : `Front row flat - hold costs 10s`,
          act: () => this.rideWave(),
        });
      }
      if (this.setT >= SET_LEN) this.endSet(this.waves >= 2, this.waves >= 2 ? '' : `Only ${this.waves} waves - 2 banks the set`);
      return;
    }
    this.setHud('');
    if (onFoot && (p.x - GATE.x) ** 2 + (p.z - GATE.z) ** 2 < 16) {
      (this.game as any).interact?.offer({
        id: 'concert-lean-start', x: GATE.x, y: 1, z: GATE.z, r: 4, priority: 5,
        label: this.open() ? `Start the Lean Wave set - ${PAY.petty} dollars, 6 waves pays ${PAY.job} dollars` : `Concert Arena closed - open ${OPEN_H}:00-${CLOSE_H}:00`,
        act: () => this.startSet(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.setOn = false;
    this.setHud('');
    this.hud?.remove();
    try { this.ring.remove(); } catch { /* already gone */ }
    this.folk.dispose();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.kit?.geometry.dispose();
    this.beam.geometry.dispose();
    this.pool.geometry.dispose();
    this.beamMat.dispose();
    delete (this.game as any).concert;
  }
}
