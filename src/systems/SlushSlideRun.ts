/**
 * S3551 - Slush Slide Run: the slush is the grip.
 * Stall at (-517, -122) on the east strip (x -529..-505), chute along the free
 * cross lane z -103, ground y 0, Rust Docks rust / teal / sodium. One strong
 * shape: a grey-blue slush chute with side rails and a canvas stall, cold
 * slush vapour, and a finish board. The fun is riding the wet: a lap only
 * counts while the slush sheen is travelling the chute. Hold 1 s at the
 * finish to take a wet lap for PAY.petty; a dry lap costs 10 s. 6 wet laps
 * in 120 s bank PAY.job. Show spot: -502,2,-122,19,-517,2,-122.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -517, CZ = -122;          // stall
const CH_X = -517, CH_Z = -103;      // chute centre, cross lane
const CH_MIN = -527, CH_MAX = -507;  // chute ends
const NEAR = 300;
const RUN_T = 120, DRY_COST = 10, GOAL = 6, SHEEN_T = 4, CYCLE = 7; // 4s wet travel, 3s dry return

const _c = new THREE.Color();
const _v = new THREE.Vector3();

function part(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  const g = geo.toNonIndexed();
  if (sx !== 1 || sy !== 1 || sz !== 1) g.scale(sx, sy, sz);
  if (rx || ry || rz) g.rotateX(rx), g.rotateY(ry), g.rotateZ(rz);
  g.translate(x, y, z);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  _c.set(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

export class SlushSlideRun implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#7fe8ff', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private laps = 0;
  private timeLeft = 0;
  private best = 0;
  private runs = 0;
  private sheenT = 0;          // position in the 7 s cycle
  private wet = false;
  private sheen!: THREE.Mesh;
  private sheenMat!: THREE.MeshBasicMaterial;
  private lampMat!: THREE.MeshStandardMaterial;
  private vapourMat!: THREE.MeshBasicMaterial;
  private puffs: THREE.Mesh[] = [];
  private chuteGeo: THREE.BufferGeometry | null = null;
  private sheenGeo: THREE.BufferGeometry | null = null;
  private puffGeo: THREE.BufferGeometry | null = null;
  private lampGeo: THREE.BufferGeometry | null = null;

  constructor(private game: Game) {
    (game as any).slushSlideRun = this;
    this.group.name = 'slush-slide-run';
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-slush-best') ?? '{}').best) || 0; } catch { /* first run */ }
    this.build();
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0x35e0ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aee9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  busy(): boolean { return this.active; }

  private build() {
    // Chute + rails + finish board + feet, one vertex-coloured merged mesh (1 material).
    const box = new THREE.BoxGeometry(1, 1, 1);
    const parts: THREE.BufferGeometry[] = [];
    const slope = -0.045;
    // deck: 20 m long, gently falling east
    parts.push(part(box, 0x5e7f99, CH_X, 0.22, CH_Z, 0, 0, slope, 20, 0.34, 3.4));
    // wet centre strip, slightly proud of the deck
    parts.push(part(box, 0x9fdcff, CH_X, 0.42, CH_Z, 0, 0, slope, 18.5, 0.08, 2.3));
    // side rails, rust-red top, steel foot
    for (const dz of [-1.75, 1.75]) {
      parts.push(part(box, 0xb0562f, CH_X, 0.72, CH_Z + dz, 0, 0, slope, 20, 0.14, 0.28));
      parts.push(part(box, 0x3d4a55, CH_X, 0.42, CH_Z + dz, 0, 0, slope, 20, 0.5, 0.18));
      for (let i = 0; i < 5; i++) parts.push(part(box, 0x2f3a44, CH_MIN + 2 + i * 4, 0.14, CH_Z + dz, 0, 0, 0, 0.3, 0.28, 0.3));
    }
    // start pad (west) and finish board (east)
    parts.push(part(box, 0x2f8f8f, CH_MIN - 1.4, 0.18, CH_Z, 0, 0, 0, 1.6, 0.36, 4.2));
    parts.push(part(box, 0xd89a3a, CH_MAX + 1.2, 1.2, CH_Z, 0, 0, 0, 0.35, 2.4, 3.6)); // finish board
    parts.push(part(box, 0x111111, CH_MAX + 1.2, 1.2, CH_Z + 1.85, 0, 0, 0, 0.3, 2.4, 0.14));
    parts.push(part(box, 0x35e0ff, CH_MAX + 1.2, 1.85, CH_Z + 1.85, 0, 0, 0, 0.24, 0.5, 0.1));
    parts.push(part(box, 0x2f3a44, CH_MAX + 1.2, 0.3, CH_Z - 1.4, 0, 0, 0, 0.3, 0.6, 0.3));
    parts.push(part(box, 0x2f3a44, CH_MAX + 1.2, 0.3, CH_Z + 1.4, 0, 0, 0, 0.3, 0.6, 0.3));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.chuteGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.25 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Sheen: bright wet band that travels the chute.
    this.sheenGeo = new THREE.BoxGeometry(3.2, 0.1, 2.5);
    this.sheenMat = mats.uniqueBasic({ color: 0xbff2ff, transparent: true, opacity: 0.9 });
    this.sheen = new THREE.Mesh(this.sheenGeo, this.sheenMat);
    this.sheen.position.set(CH_MIN, 0.5, CH_Z); this.sheen.rotation.z = slope;
    this.sheen.renderOrder = 2;
    this.group.add(this.sheen);
    // Stall lamp: one unique emissive material that breathes.
    this.lampGeo = new THREE.SphereGeometry(0.22, 10, 8);
    this.lampMat = mats.unique({ color: 0x442200, emissive: 0xffb347, emissiveIntensity: 1.2, roughness: 0.4 });
    const lamp = new THREE.Mesh(this.lampGeo, this.lampMat);
    lamp.position.set(CX + 1.4, 3.1, CZ + 1.6);
    this.group.add(lamp);
    // Cold vapour puffs rising off the chute.
    this.puffGeo = new THREE.SphereGeometry(0.45, 8, 6);
    this.vapourMat = mats.uniqueBasic({ color: 0xcfeaff, transparent: true, opacity: 0.35, depthWrite: false });
    for (let i = 0; i < 8; i++) {
      const p = new THREE.Mesh(this.puffGeo, this.vapourMat);
      p.position.set(CH_MIN + 2 + i * 2.2, 0.4, CH_Z - 1 + (i % 2) * 2);
      p.renderOrder = 1;
      this.puffs.push(p); this.group.add(p);
    }
    // PropKit dressing: at most 6 props.
    props.add(this.group, 'stall', { x: CX, z: CZ, rotY: -Math.PI / 2, text: 'SLUSH BAR', color: 0x2f8f8f });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 2.2, rotY: Math.PI, text: 'SLUSH', color: 0x35e0ff });
    props.add(this.group, 'sign', { x: CX + 3.4, z: CZ + 2.4, rotY: -0.5, text: 'WET LAP\n6 = JOB', color: 0xd89a3a });
    props.add(this.group, 'cones', { x: CH_MIN - 2.4, z: CH_Z + 2.6, rotY: 0.4, color: 0xff7722 });
    props.add(this.group, 'lamp', { x: CX - 3, z: CZ + 3 });
    props.add(this.group, 'floodlight', { x: CH_MAX + 3.4, z: CH_Z - 3, rotY: -2.4 });
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true; this.laps = 0; this.timeLeft = RUN_T;
    this.game.hud.toast('SLUSH RUN', `6 wet laps in ${RUN_T}s - ride the sheen`);
    this.game.bus.emit('mission', { kind: 'start', id: 'slush-slide-run', text: '6 wet laps in 120s' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: _v.set(CX, 1, CZ) });
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'slush-slide-run' });
  }

  private takeLap() {
    if (!this.active) return;
    if (this.wet) {
      this.laps++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'wet lap' });
      this.game.hud.toast(`WET LAP ${this.laps}/${GOAL}`, `+${PAY.petty} dollars - sheen was on the chute`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: _v.set(CH_X, 1, CH_Z) });
      if (this.laps >= GOAL) this.finish();
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - DRY_COST);
      this.game.hud.toast('DRY LAP', `Sheen is off the chute - -${DRY_COST} seconds`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _v.set(CH_X, 1, CH_Z) });
      if (this.timeLeft <= 0) this.fail('Ran dry and out of time');
    }
  }

  private finish() {
    this.runs++;
    this.best = Math.max(this.best, GOAL);
    try { localStorage.setItem('havocbay-slush-best', JSON.stringify({ best: this.best })); } catch { /* private mode */ }
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'slush slide run' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'slush-slide-run', text: `6 wet laps - +${PAY.job} dollars` });
    this.game.hud.toast('SLUSH RUN BANKED', `+${PAY.job} dollars - six laps, all on the wet`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _v.set(CH_X, 1, CH_Z) });
    this.active = false; this.setHud('');
  }

  private fail(reason: string) {
    this.game.bus.emit('mission', { kind: 'fail', id: 'slush-slide-run', text: reason });
    this.game.hud.toast('SLUSH RUN FAILED', reason);
    this.active = false; this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    // Sheen: travel east 4 s (wet), slide back 3 s (dry).
    this.sheenT = (this.sheenT + d) % CYCLE;
    this.wet = this.sheenT < SHEEN_T;
    const frac = this.wet ? this.sheenT / SHEEN_T : 1 - (this.sheenT - SHEEN_T) / (CYCLE - SHEEN_T);
    this.sheen.position.x = CH_MIN + frac * (CH_MAX - CH_MIN);
    this.sheen.position.y = 0.5 - (frac - 0.5) * 0.9; // follow the deck slope
    this.sheenMat.opacity = this.wet ? 0.9 : 0.35;
    this.lampMat.emissiveIntensity = 1.1 + Math.sin(this.game.time * 2.2) * 0.55;
    for (let i = 0; i < this.puffs.length; i++) {
      const p = this.puffs[i];
      p.position.y += d * 0.55;
      if (p.position.y > 2.1) p.position.y = 0.4;
      const s = 0.7 + (p.position.y - 0.4) * 0.5;
      p.scale.set(s, s * 1.15, s);
    }
    const p = this.game.player.position;
    const atStall = !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    const atChute = !this.game.dead && (p.x - CH_X) ** 2 + (p.z - CH_Z) ** 2 < 64;
    this.ring.setVisible(!this.active && atStall);
    if (!this.active) {
      if (atStall) {
        (this.game as any).interact?.offer({
          id: 'slush-slide-run-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
          label: `Slush Slide Run - 6 wet laps, finish +${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.setHud(`SLUSH RUN - start at the stall, finish +${PAY.job} dollars`);
      } else this.setHud('');
      this.blip.x = CX; this.blip.z = CZ;
      this.game.frameBlips.push(this.blip);
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.fail('Out of time'); return; }
    if (atChute) {
      (this.game as any).interact?.offer({
        id: 'slush-slide-run-lap', x: CH_X, y: 1, z: CH_Z, r: 8, priority: 5, hold: 1,
        label: this.wet ? `Take a wet lap - hold to work - +${PAY.petty} dollars` : `Take a lap - DRY, costs ${DRY_COST}s - hold to work`,
        act: () => this.takeLap(),
      });
    }
    this.blip.x = CH_X; this.blip.z = CH_Z;
    this.game.frameBlips.push(this.blip);
    this.setHud(`SLUSH ${this.laps}/${GOAL} - ${Math.ceil(this.timeLeft)}s left - ${this.wet ? 'WET - sheen on the chute' : 'DRY - wait for the sheen'}`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, laps: this.laps, timeLeft: Math.round(Math.max(0, this.timeLeft)), wet: this.wet, best: this.best, runs: this.runs };
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.setHud('');
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    this.chuteGeo?.dispose(); this.sheenGeo?.dispose(); this.puffGeo?.dispose(); this.lampGeo?.dispose();
    this.sheenMat?.dispose(); this.lampMat?.dispose(); this.vapourMat?.dispose();
    this.hud?.remove();
    delete (this.game as any).slushSlideRun;
  }
}
