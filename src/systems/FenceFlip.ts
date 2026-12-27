import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { dress, type Herd } from '../render/AnimalKit';

const CX = 143, CZ = -266; // NEW PLACE stays: sign at (143, -262); fences z -274..-314 run only, x 21 m off the 164 road
const NEAR = 300;
const RUN_TIME = 180; // 3-minute run
const OPEN_HOUR = 9, CLOSE_HOUR = 18;
const N_FENCES = 5;
const TOTAL_FLIPS = 10; // there (0..4) and back (4..0): the last fence flips twice
const FENCE_STEP = 10; // fences run north from the start road
const GAP_OFF = [-3.4, 0, 3.4]; // left / middle / right slot along a fence (x offset)
const GAP_NAMES = ['LEFT', 'MIDDLE', 'RIGHT'];
const MEMORY = 2; // dog remembers the last 2 gap slots used
const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const C_FRESH = 0x2fe06a, C_KNOWN = 0xff3333, C_CURRENT = 0xffd23f, C_DONE = 0x35a0ff, C_IDLE = 0x8a8f96;

/** Fence Flip: a guard dog patrols a fence line and remembers the last gaps you used. Reuse one and it rushes you. */
export class FenceFlip implements System {
  private realHerd: Herd | null = null; // real animals, see docs/COOKBOOK.md R24
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // fences, dog, gap rings and dressing: run only
  private cols: RAPIER.Collider[] = [];
  private dog = new THREE.Group();
  private tail = new THREE.Group();
  private legs: THREE.Mesh[] = [];
  private dogMat = mats.unique({ color: 0x8a5a34, roughness: 0.85 });
  private darkMat = mats.unique({ color: 0x2b1c12, roughness: 0.9 });
  private disposed = false;
  private rings: InstBatch | null = null;
  private startRing: InstHandle | null = null;
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private running = false;
  private timeLeft = 0;
  private fenceIdx = 0;
  private cleared = 0;
  private flips = 0;
  private busts = 0;
  private memory: number[] = []; // last gap slots used, oldest first
  private dogX = CX; private dogZ = CZ - 4;
  private dogYaw = Math.PI;
  private dogSpeed = 1.6;
  private dogTargetX = CX; private dogTargetZ = CZ - 4;
  private dogMode: 'patrol' | 'chase' | 'sniff' = 'patrol';
  private dogModeT = 0;
  private patrolDir = 1;
  private memAcc = 0;
  private dogCatchCd = 0;
  private best = 0;
  private fenceZ: number[] = [];

  constructor(private game: Game) {
    (game as any).fenceFlip = this;
    this.group.name = 'fence-flip';
    this.runGroup.name = 'fence-flip-run-only';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-fence-flip') ?? '{}').best) || 0; } catch { /* first run */ }
    for (let i = 0; i < N_FENCES; i++) this.fenceZ.push(CZ - 8 - i * FENCE_STEP);
    this.buildFences();
    this.buildDog();
    this.buildDressing();
    this.rings = inst.batch('ring', N_FENCES * 3, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(1.1, 1, 1.1) });
    this.rings.visible = false;
    for (let i = 0; i < N_FENCES * 3; i++) {
      _m.compose(_p.set(CX + GAP_OFF[i % 3], 0.06, this.fenceZ[Math.floor(i / 3)]), _q.identity(), _s.set(1, 1, 1));
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(C_IDLE));
    }
    this.startRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.endRun(false); });
  }

  private paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const n = g.attributes.position.count;
    const arr = new Float32Array(n * 3);
    _c.setHex(hex);
    for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return g;
  }

  private buildFences() {
    const parts: THREE.BufferGeometry[] = [];
    for (const fz of this.fenceZ) {
      // posts every 2 m, rails between the 3 gaps: sections [-6,-4.6], [-2.2,2.2] style bands leave 1.7 m openings
      for (let px = -6; px <= 6; px += 2) {
        const post = new THREE.BoxGeometry(0.22, 2.1, 0.22).toNonIndexed();
        post.translate(CX + px, 1.05, fz);
        parts.push(this.paint(post, 0x6b4a2c));
      }
      const sections: Array<[number, number]> = [[-6, -4.5], [-2.2, 2.2], [4.5, 6]]; // gaps at -3.4, 0, +3.4
      for (const [a, b] of sections) {
        for (const ry of [0.55, 1.1, 1.65, 2.0]) {
          const rail = new THREE.BoxGeometry(b - a, 0.09, 0.09).toNonIndexed();
          rail.translate(CX + (a + b) / 2, ry, fz);
          parts.push(this.paint(rail, 0x9aa2ab));
        }
        const top = new THREE.BoxGeometry(b - a, 0.16, 0.22).toNonIndexed();
        top.translate(CX + (a + b) / 2, 2.12, fz);
        parts.push(this.paint(top, 0xd8322a));
      }
      // warning sign on the left post of each fence
      const sign = new THREE.BoxGeometry(0.7, 0.5, 0.06).toNonIndexed();
      sign.translate(CX - 6, 1.5, fz + 0.18);
      parts.push(this.paint(sign, 0xffd23f));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.userData.noBatch = true;
    this.runGroup.add(mesh);
  }

  private box(w: number, h: number, d: number, x: number, y: number, z: number, mat: THREE.Material): THREE.Mesh {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z); m.castShadow = false;
    return m;
  }

  private buildDog() {
    this.dog.name = 'fence-flip-dog';
    this.dog.add(this.box(0.62, 0.5, 1.15, 0, 0.62, 0, this.dogMat));
    this.dog.add(this.box(0.44, 0.44, 0.42, 0, 0.95, 0.68, this.dogMat));
    this.dog.add(this.box(0.24, 0.2, 0.34, 0, 0.88, 1.02, this.darkMat));
    this.dog.add(this.box(0.1, 0.24, 0.08, -0.14, 1.24, 0.66, this.darkMat));
    this.dog.add(this.box(0.1, 0.24, 0.08, 0.14, 1.24, 0.66, this.darkMat));
    this.tail.position.set(0, 0.78, -0.58);
    const tailMesh = this.box(0.12, 0.12, 0.5, 0, 0.1, -0.22, this.darkMat);
    this.tail.add(tailMesh);
    this.dog.add(this.tail);
    const legGeo = new THREE.BoxGeometry(0.13, 0.42, 0.13);
    for (const [lx, lz] of [[-0.22, 0.42], [0.22, 0.42], [-0.22, -0.42], [0.22, -0.42]] as const) {
      const leg = new THREE.Mesh(legGeo, this.dogMat);
      leg.position.set(lx, 0.21, lz); leg.castShadow = false;
      this.dog.add(leg); this.legs.push(leg);
    }
    this.dog.position.set(this.dogX, 0, this.dogZ);
    this.dog.rotation.y = this.dogYaw;
    this.runGroup.add(this.dog);
    this.realHerd = dress([this.dog], 'dog', { trial: true, owner: this.runGroup });
  }

  private buildDressing() {
    // Run-only dressing: gone with the fences when no run is on.
    props.add(this.runGroup, 'crates', { x: CX - 9, z: CZ - 4, rotY: 0.3 });
    props.add(this.runGroup, 'barrels', { x: CX + 9, z: CZ - 12, rotY: -0.2 });
    props.add(this.runGroup, 'cones', { x: CX + 7.5, z: CZ - 2, rotY: Math.PI / 2 });
    // The one thing that stays: a muted sign with a lamp at (143, -262).
    props.add(this.group, 'sign', { x: CX, z: -262, rotY: Math.PI, text: 'FENCE FLIP', color: 0x6b6f76 });
    props.add(this.group, 'lamp', { x: CX - 3.4, z: -262, color: 0xffd98a });
  }

  private addFenceColliders() {
    this.removeFenceColliders();
    const sections: Array<[number, number]> = [[-6, -4.5], [-2.2, 2.2], [4.5, 6]]; // gaps at -3.4, 0, +3.4 stay open
    for (const fz of this.fenceZ) for (const [a, b] of sections) {
      try {
        this.cols.push(this.game.world.createCollider(
          RAPIER.ColliderDesc.cuboid((b - a) / 2, 1.05, 0.15).setTranslation(CX + (a + b) / 2, 1.05, fz).setFriction(0.9)));
      } catch { /* colliders optional */ }
    }
  }

  private removeFenceColliders() {
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* gone */ } }
    this.cols.length = 0;
  }

  busy() { return this.running; }
  private hourOk() { const h = this.game.gfx.timeOfDay; return h >= OPEN_HOUR && h < CLOSE_HOUR; }
  private remembers(slot: number) { return this.memory.includes(slot); }

  private refreshRings() {
    if (!this.rings) return;
    for (let i = 0; i < N_FENCES; i++) {
      for (let s = 0; s < 3; s++) {
        const idx = i * 3 + s;
        let col = C_IDLE;
        if (this.running && i === this.fenceIdx) col = this.remembers(s) ? C_KNOWN : C_CURRENT;
        else if (this.running && (this.cleared >= 5 || i < this.fenceIdx)) col = C_DONE;
        this.rings.setColorAt(idx, _c.setHex(col));
      }
    }
  }

  private startRun() {
    if (this.running || this.disposed || this.game.dead || this.game.player.vehicle || (this.game as any).flying) return;
    if (!this.hourOk()) { this.game.hud.toast('FENCE FLIP CLOSED', `Open ${OPEN_HOUR}:00-${CLOSE_HOUR}:00`); return; }
    this.running = true; this.timeLeft = RUN_TIME;
    this.fenceIdx = 0; this.cleared = 0; this.flips = 0; this.busts = 0; this.dogCatchCd = 0;
    this.dogMode = 'patrol'; this.dogSpeed = 1.6;
    this.memory.length = 0;
    this.runGroup.visible = true;
    if (this.rings) this.rings.visible = true;
    this.addFenceColliders();
    this.refreshRings();
    this.game.bus.emit('mission', { kind: 'start', id: 'fence-flip', text: 'Flip ten fences there and back - never reuse a gap the dog remembers' });
    this.game.hud.toast('FENCE FLIP', 'Ten flips: north and back home. Pick a gap the dog has not seen - last two count. After flip 5 the dog chases.');
  }

  private endRun(won: boolean) {
    if (!this.running) return;
    this.running = false;
    this.dogMode = 'patrol'; this.dogSpeed = 1.6;
    this.runGroup.visible = false;
    if (this.rings) this.rings.visible = false;
    this.removeFenceColliders();
    this.game.bus.emit('mission', { kind: won ? 'pass' : 'fail', id: 'fence-flip' });
    this.setHud('');
    if (won) this.game.hud.toast('FENCE FLIP DONE', `${this.cleared}/${TOTAL_FLIPS} fences`);
    this.refreshRings();
  }

  private stop() { this.endRun(false); }

  private flip(slot: number) {
    if (!this.running) return;
    this.flips++;
    const fz = this.fenceZ[this.fenceIdx];
    if (this.remembers(slot)) {
      this.busts++;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      try { this.game.wanted?.addHeat?.(25); } catch { /* heat optional */ }
      this.dogMode = 'chase'; this.dogModeT = 3.5;
      this.dogTargetX = this.game.player.position.x; this.dogTargetZ = this.game.player.position.z;
      this.dogSpeed = 7.5;
      this.game.hud.toast('THE DOG KNOWS THAT GAP', `10 seconds off - +25 heat. The dog is coming!`);
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'fence-flip', text: 'Known gap - the dog learned that one' });
      return;
    }
    this.memory.push(slot);
    if (this.memory.length > MEMORY) this.memory.shift();
    this.cleared++;
    const flipPay = PAY.petty;
    this.game.bus.emit('cash', { amount: flipPay, reason: 'fence flip' });
    this.game.hud.toast(`FENCE ${this.cleared}/${TOTAL_FLIPS} FLIPPED`, `${GAP_NAMES[slot]} gap - +${flipPay} dollars, fresh to the dog`);
    if (this.cleared >= TOTAL_FLIPS) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'fence flip - all ten flips' });
      this.game.hud.toast('GIG BANKED', `All ten flips - +${PAY.gig} dollars bonus`);
      if (this.cleared > this.best) { this.best = this.cleared; try { localStorage.setItem('havocbay-fence-flip', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
      this.endRun(true);
      return;
    }
    if (this.cleared >= 5) { this.dogMode = 'chase'; this.dogSpeed = 5.2; this.dogModeT = 999; }
    else { this.dogMode = 'sniff'; this.dogModeT = 2.2; this.dogSpeed = 3.2; }
    this.dogTargetX = CX + GAP_OFF[slot]; this.dogTargetZ = fz;
    if (this.cleared < 5) this.fenceIdx++;
    else if (this.cleared > 5) this.fenceIdx--;
    this.refreshRings();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private stepDog(d: number) {
    if (this.dogMode === 'chase') {
      const p = this.game.player.position;
      this.dogTargetX = p.x; this.dogTargetZ = p.z;
      if (this.running && this.cleared >= 5) { this.dogSpeed = 5.2; this.dogModeT = 999; }
      else { this.dogModeT -= d; if (this.dogModeT <= 0) { this.dogMode = 'patrol'; this.dogSpeed = 1.6; } }
    } else if (this.dogMode === 'sniff') {
      this.dogModeT -= d;
      if (this.dogModeT <= 0) { this.dogMode = 'patrol'; this.dogSpeed = 1.6; }
    } else {
      if (this.dogZ <= this.fenceZ[N_FENCES - 1] - 2) this.patrolDir = 1; // north end: head back south
      if (this.dogZ >= CZ - 2) this.patrolDir = -1; // south end: head north along the line
      this.dogTargetX = CX + (this.patrolDir > 0 ? 1.5 : -1.5);
      this.dogTargetZ = this.dogZ + this.patrolDir * 8;
    }
    const dx = this.dogTargetX - this.dogX, dz = this.dogTargetZ - this.dogZ;
    const dist = Math.hypot(dx, dz);
    const speed = this.dogMode === 'patrol' && dist > 6 ? 2.2 : this.dogSpeed;
    if (dist > 0.15) {
      const step = Math.min(dist, speed * d);
      this.dogX += (dx / dist) * step; this.dogZ += (dz / dist) * step;
      const want = Math.atan2(dx, dz);
      let off = want - this.dogYaw;
      off = Math.atan2(Math.sin(off), Math.cos(off));
      this.dogYaw += off * Math.min(1, d * 8);
    }
    const moving = dist > 0.2;
    const bob = moving ? Math.abs(Math.sin(this.game.time * 11)) * 0.05 : 0;
    this.dog.position.set(this.dogX, bob, this.dogZ);
    this.dog.rotation.y = this.dogYaw;
    this.tail.rotation.y = Math.sin(this.game.time * (this.dogMode === 'chase' ? 16 : 6)) * 0.55;
    this.tail.rotation.x = this.dogMode === 'sniff' ? 0.5 : 0;
    for (let i = 0; i < this.legs.length; i++) this.legs[i].position.y = 0.21 + (moving ? Math.sin(this.game.time * 11 + (i % 2 ? Math.PI : 0)) * 0.04 : 0);
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player;
    const nearStart = !p.vehicle && !(this.game as any).flying && (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 49;
    if (!this.running && !this.game.dead && nearStart) {
      (this.game as any).interact?.offer({
        id: 'fence-flip-start', x: CX, y: 1, z: CZ, r: 7, priority: 3,
        label: this.hourOk() ? `Fence Flip - ten flips there and back, ${PAY.gig} dollars for all ten` : `Fence Flip opens ${OPEN_HOUR}:00`,
        act: () => this.startRun(),
      });
    }
    if (!this.running) {
      this.stepDog(d);
      this.setHud(nearStart && this.hourOk() ? 'FENCE FLIP - the dog learns the last two gaps. Do not repeat one.' : '');
      return;
    }
    if (this.game.dead) { this.endRun(false); return; }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.endRun(false); this.game.hud.toast('OUT OF TIME', `${this.cleared}/${TOTAL_FLIPS} fences flipped`); return; }
    const fz = this.fenceZ[this.fenceIdx];
    this.blip.x = CX; this.blip.z = fz; this.game.frameBlips.push(this.blip);
    for (let s = 0; s < 3; s++) {
      const gx = CX + GAP_OFF[s];
      if ((p.position.x - gx) ** 2 + (p.position.z - fz) ** 2 < 12.25 && !p.vehicle) {
        const known = this.remembers(s);
        (this.game as any).interact?.offer({
          id: `fence-flip-gap-${s}`, x: gx, y: 1, z: fz, r: 3.5, priority: 4,
          label: known ? `Flip ${GAP_NAMES[s]} - THE DOG KNOWS THIS ONE` : `Flip through the ${GAP_NAMES[s].toLowerCase()} gap - ${PAY.petty} dollars`,
          act: () => this.flip(s),
        });
      }
    }
    this.memAcc += d;
    if (this.memAcc >= 1) { this.memAcc = 0; this.refreshRings(); }
    this.stepDog(d);
    this.dogCatchCd = Math.max(0, this.dogCatchCd - d);
    if (this.dogMode === 'chase' && this.cleared >= 5 && this.dogCatchCd <= 0 && Math.hypot(p.position.x - this.dogX, p.position.z - this.dogZ) < 1.6) {
      this.dogCatchCd = 5; this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('THE DOG GOT YOU!', '10 seconds off - keep ahead of the chase');
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'fence-flip', text: 'Caught by the dog on the way home' });
    }
    const memTxt = this.memory.length ? `Dog remembers: ${this.memory.map((m) => GAP_NAMES[m]).join(', ')}` : 'Dog remembers: nothing yet';
    this.setHud(`FENCE ${this.cleared}/${TOTAL_FLIPS}${this.cleared >= 5 ? ' - back home' : ''} - ${Math.ceil(this.timeLeft)}s - ${memTxt}${this.dogMode === 'chase' ? ' - DOG INBOUND!' : ''}`);
  }

  debug() {
    const peds = (this.game as any).pedestrians?.peds?.length ?? 0;
    return { active: this.running, visible: this.group.visible, cleared: this.cleared, fenceIdx: this.fenceIdx, flips: this.flips, busts: this.busts, timeLeft: Math.round(this.timeLeft), memory: [...this.memory], dogMode: this.dogMode, dogX: Math.round(this.dogX), dogZ: Math.round(this.dogZ), peds, best: this.best, hourOk: this.hourOk() };
  }

  dispose() {
    this.disposed = true;
    this.removeFenceColliders();
    this.realHerd?.dispose();
    this.rings?.dispose(); this.rings = null;
    this.startRing?.remove(); this.startRing = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.dogMat.dispose(); this.darkMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).fenceFlip;
  }
}
