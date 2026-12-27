import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { BeltGround } from '../world/BeltGround';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 604, CZ = 84;
const NEAR = 400;
const JOB_SECS = 240;
const HOLD_SECS = 1.5;
const SPOT_R = 4;
const GOLD = 0xffc93c;
const GOLD_CSS = '#ffc93c';
const RED_CSS = '#ff4444';

const MOORINGS: { x: number; z: number; yaw: number; tag: string }[] = [
  { x: 586, z: 70, yaw: 0.5, tag: 'HB-014' },
  { x: 604, z: 98, yaw: -0.4, tag: 'HB-207' },
  { x: 622, z: 76, yaw: 1.1, tag: 'HB-331' },
];
const GUARD_PATH: { x: number; z: number }[] = [
  { x: 592, z: 76 }, { x: 616, z: 76 }, { x: 616, z: 94 }, { x: 592, z: 94 },
];

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
function box(x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number): THREE.BufferGeometry {
  return paint(new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z), hex);
}
function cyl(x: number, y: number, z: number, r: number, h: number, hex: number, seg = 8): THREE.BufferGeometry {
  return paint(new THREE.CylinderGeometry(r, r, h, seg).translate(x, y, z), hex);
}
function torus(x: number, y: number, z: number, r: number, hex: number): THREE.BufferGeometry {
  return paint(new THREE.TorusGeometry(r, r * 0.22, 8, 18).translate(x, y, z), hex);
}

export class MarinaSlipSwap implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  static spot = [623, 2, 115, 605, 2, 82];
  private belt: BeltGround | null = null;
  private idea: THREE.Mesh | null = null;
  private group = new THREE.Group();
  private disposed = false;
  private boat: THREE.Mesh | null = null;
  private guard: CharacterModel | null = null;
  private guardPos = new THREE.Vector3(GUARD_PATH[0].x, 0, GUARD_PATH[0].z);
  private guardWp = 1;
  private guardAlert = 0;
  private guardCool = 0;
  private jobT = 0;
  private idx = 0;
  private done = [false, false, false];
  private wins = 0;
  private blip: Blip = { x: CX, z: CZ, color: GOLD_CSS, size: 10 };
  private startRing!: InstHandle;
  private targetRing!: InstHandle;
  private beacon!: InstHandle;
  private guardDisc!: InstHandle;
  private plates: InstHandle[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).marinaSlipSwap = this;
    this.group.name = 'marina-slip-swap';
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    this.buildBoat();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: GOLD, owner: this.group });
    this.targetRing = inst.add('ring', { x: MOORINGS[0].x, y: 0.06, z: MOORINGS[0].z, scale: 2.6, color: GOLD, owner: this.group, visible: false });
    this.beacon = inst.add('beam', { x: MOORINGS[0].x, y: 0, z: MOORINGS[0].z, sx: 1.1, sy: 24, sz: 1.1, color: GOLD, owner: this.group, visible: false });
    this.guardDisc = inst.add('disc', { x: this.guardPos.x, y: 0.05, z: this.guardPos.z, scale: SPOT_R, color: 0xff4444, owner: this.group });
    for (let i = 0; i < MOORINGS.length; i++) {
      const m = MOORINGS[i];
      const h = inst.add('box', { x: m.x, y: 1.15, z: m.z, sx: 1.1, sy: 0.55, sz: 0.25, color: 0xffe9a8, owner: this.group });
      this.plates.push(h);
    }
    try {
      this.guard = new CharacterModel(MODELS.man);
      this.guard.applyLook(randomLook('police', false, () => 0.31));
      this.guard.object.position.copy(this.guardPos);
      this.guard.whenReady.then(() => this.guard?.play('idle', 0)).catch(() => {});
      this.group.add(this.guard.object);
    } catch { this.guard = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.jobT > 0) this.endJob(false, 'You were taken down at the marina'); });
    this.load();
    this.buildAnchor();
    this.belt = new BeltGround(game.gfx.scene, { name: 'BOAT YARD', x0: 571, x1: 638, z0: 60, z1: 104, hole: [575.5, 632.5, 65, 103], gate: ['s', 620], path: [[620, 134], [505.6, 134]], floor: 'boards', edge: 'rope', trees: [[642, 62], [642, 102], [642, 82], [596, 56]], tree: 'round', people: [[618, 103, -2.6], [619, 102, -0.8], [620, 96, -2.3], [612, 103, 2.3]] });
  }

  /** White anchor 1.6 m high in a ring of round stones at (620, 63). */
  private buildAnchor() {
    let gy = 0;
    try { const y = this.game.city.heightAt(620, 63); if (Number.isFinite(y)) gy = y; } catch { /* flat fallback */ }
    const parts: THREE.BufferGeometry[] = [];
    const W = 0xf2ede0, S = 0x8a8d92;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      parts.push(paint(new THREE.SphereGeometry(0.3 + (i % 3) * 0.04, 10, 7).scale(1, 0.65, 1).translate(620 + Math.cos(a) * 1.25, gy + 0.1, 63 + Math.sin(a) * 1.25), S));
    }
    parts.push(torus(620, gy + 1.5, 63, 0.18, W));
    parts.push(paint(new THREE.CylinderGeometry(0.075, 0.095, 1.3, 10).translate(620, gy + 0.75, 63), W));                  // shank
    parts.push(paint(new THREE.CylinderGeometry(0.055, 0.055, 0.95, 10).rotateZ(Math.PI / 2).translate(620, gy + 1.2, 63), W)); // stock
    for (const s of [-1, 1]) parts.push(paint(new THREE.SphereGeometry(0.09, 10, 8).translate(620 + s * 0.48, gy + 1.2, 63), W));
    parts.push(paint(new THREE.TorusGeometry(0.55, 0.08, 8, 20, Math.PI).rotateZ(Math.PI).translate(620, gy + 0.68, 63), W));   // arms, curved up
    for (const s of [-1, 1]) parts.push(paint(new THREE.ConeGeometry(0.17, 0.32, 10).translate(620 + s * 0.55, gy + 0.78, 63), W)); // flukes
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (!merged) return;
    this.idea = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 }));
    this.idea.name = 'boat-yard-anchor'; this.idea.castShadow = false;
    this.game.gfx.scene.add(this.idea);
  }

  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-marina-slip-swap') ?? '{}'); this.wins = Number(s.wins) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-marina-slip-swap', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }
  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 12 && h < 20; }

  private buildDressing() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) {
      const z = CZ - 16 + i * 8;
      parts.push(box(CX - 24, 0.18, z, 9, 0.36, 6, 0x7a5a34));
      parts.push(box(CX + 24, 0.18, z, 9, 0.36, 6, 0x7a5a34));
      parts.push(cyl(CX - 27, 0.8, z - 2.5, 0.16, 1.6, 0x3a3a42));
      parts.push(cyl(CX - 27, 0.8, z + 2.5, 0.16, 1.6, 0x3a3a42));
      parts.push(cyl(CX + 27, 0.8, z - 2.5, 0.16, 1.6, 0x3a3a42));
      parts.push(cyl(CX + 27, 0.8, z + 2.5, 0.16, 1.6, 0x3a3a42));
    }
    parts.push(box(CX - 12, 1.1, CZ - 14, 3, 2.2, 3, 0x4a6e8a));
    parts.push(box(CX - 12, 2.35, CZ - 14, 3.4, 0.25, 3.4, 0xd8552e));
    parts.push(box(CX + 12, 0.9, CZ + 14, 2.4, 1.8, 2.4, 0x36554a));
    parts.push(box(CX, 0.5, CZ - 8, 2.2, 1, 2.2, 0x8a5a2a));
    for (const dx of [-14, 14]) for (const dz of [-10, 10]) {
      parts.push(box(CX + dx, 0.55, CZ + dz, 2.4, 1.1, 0.3, 0xc8502e));
      parts.push(cyl(CX + dx, 2.4, CZ + dz, 0.07, 4.8, 0x3a3a42, 6));
      parts.push(box(CX + dx, 5.0, CZ + dz, 0.7, 0.25, 0.7, 0xffd98a));
    }
    parts.push(cyl(CX, 0.15, CZ, 1.1, 0.3, 0x2c2f33, 12));
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.12 }));
    mesh.receiveShadow = true; mesh.castShadow = false;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildBoat() {
    const parts: THREE.BufferGeometry[] = [
      box(0, 0.35, 0, 2.3, 0.7, 6.2, 0x2a6fd8),
      box(0, 0.85, 0.6, 1.9, 0.55, 3.4, 0xe8e4d8),
      box(0, 1.25, 1.2, 1.5, 0.5, 1.2, 0x9fc8e8),
      box(0, 0.2, 3.4, 1.6, 0.3, 0.5, 0xd8552e),
      cyl(0, 2.1, 1.9, 0.07, 1.7, 0x3a3a42, 6),
      box(0, 2.55, 1.9, 0.9, 0.1, 0.9, 0xffd98a),
    ];
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    this.boat = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.25 }));
    this.boat.castShadow = false;
    this.boat.userData.noBatch = true;
    this.boat.position.set(MOORINGS[0].x, 1.0, MOORINGS[0].z);
    this.boat.rotation.y = MOORINGS[0].yaw;
    this.group.add(this.boat);
  }

  private nearestBoatName(): string | null {
    try {
      const boats = (this.game.feature<{ boats?: { position: THREE.Vector3; def: { name: string } }[] }>('Boats')?.boats ?? []);
      let best: string | null = null, bd = 120 * 120;
      for (const b of boats) {
        const d = (b.position.x - CX) ** 2 + (b.position.z - CZ) ** 2;
        if (d < bd) { bd = d; best = b.def.name; }
      }
      return best;
    } catch { return null; }
  }

  private startJob() {
    if (this.jobT > 0 || this.disposed || !this.isOpen()) return;
    this.jobT = JOB_SECS; this.idx = 0; this.done = [false, false, false]; this.guardCool = 0;
    this.plates.forEach((h) => h.setColor(0xffe9a8));
    this.game.bus.emit('mission', { kind: 'start', id: 'marina-slip-swap', text: 'Swap 3 boat plates at the marina' });
    const name = this.nearestBoatName();
    this.game.bus.emit('toast', { big: 'SLIP SWAP STARTED', small: `${JOB_SECS}s - 3 moorings in order${name ? ` - real ${name} on the water` : ''} - dodge the guard` });
    this.game.wanted.addHeat(15);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private swapPlate() {
    if (this.jobT <= 0 || this.idx >= MOORINGS.length || this.done[this.idx]) return;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.done[this.idx] = true;
    this.plates[this.idx]?.setColor(0x3cdc5a);
    this.game.bus.emit('cash', { amount: pay, reason: 'plate tag swapped' });
    this.game.hud.toast(`PLATE SWAPPED ${this.idx + 1}/3`, `+${pay} dollars${wanted ? ' (wanted +25%)' : ''} - ${MOORINGS[this.idx].tag} gone`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.45, position: new THREE.Vector3(MOORINGS[this.idx].x, 1, MOORINGS[this.idx].z) });
    this.idx++;
    if (this.idx >= MOORINGS.length) this.finishJob();
  }

  private finishJob() {
    if (this.jobT <= 0) return;
    this.jobT = 0;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.gig * 1.25) : PAY.gig;
    this.wins++; this.save();
    this.game.bus.emit('cash', { amount: pay, reason: wanted ? 'slip swap paid hot' : 'slip swap complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'marina-slip-swap' });
    this.game.hud.toast('SLIP SWAP DONE - CASH OUT', `+${pay} dollars${wanted ? ' (wanted bonus +25%)' : ''}`);
    this.setHud('');
  }

  private endJob(ok: boolean, why: string) {
    if (this.jobT <= 0) return;
    this.jobT = 0;
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'marina-slip-swap', text: why });
      this.game.hud.toast('SLIP SWAP BUSTED', why);
      this.game.wanted.addHeat(40);
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private updateGuard(dt: number) {
    if (!this.guard) return;
    const wp = GUARD_PATH[this.guardWp];
    const dx = wp.x - this.guardPos.x, dz = wp.z - this.guardPos.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.6) { this.guardWp = (this.guardWp + 1) % GUARD_PATH.length; return; }
    const sp = this.guardAlert > 0 ? 1.4 : 2.3;
    this.guardPos.x += (dx / d) * sp * dt;
    this.guardPos.z += (dz / d) * sp * dt;
    this.guard.object.position.copy(this.guardPos);
    this.guard.object.rotation.y = Math.atan2(dx, dz);
    if (this.guardAlert > 0) this.guardAlert -= dt;
    try { this.guard.play(this.guardAlert > 0 ? 'idle' : 'walk', 0.15); } catch { /* clip missing */ }
    if (this.camNearEnough()) this.guard.update(dt);
    this.guardDisc.set(this.guardPos.x, 0.05, this.guardPos.z, SPOT_R);
    this.guardDisc.setColor(this.guardAlert > 0 || this.guardCool > 0 ? 0xff4444 : 0xffe9a8);
  }

  private camNearEnough(): boolean {
    const cam = this.game.gfx.camera.position;
    return (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120;
  }

  update(dt: number) {
    this.belt?.tick(this.game);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !(this.game as any).boating && !this.game.dead;
    const open = this.isOpen();
    this.startRing.setVisible(!this.jobT && onFoot && open);
    if (this.boat) {
      const m = MOORINGS[this.jobT > 0 ? Math.min(this.idx, MOORINGS.length - 1) : 0];
      this.boat.position.set(m.x, 1.0 + Math.sin(this.game.time * 1.2 + m.x) * 0.14, m.z);
      this.boat.rotation.y = m.yaw;
    }
    this.updateGuard(dt);
    if (this.guardCool > 0) this.guardCool -= dt;
    if (this.jobT > 0) {
      this.jobT -= dt;
      if (this.jobT <= 0) { this.endJob(false, 'The broker left - out of time'); return; }
      if (onFoot && p.x > 555 && p.x < 653 && p.z > 53 && p.z < 115) {
        const pd = Math.hypot(p.x - this.guardPos.x, p.z - this.guardPos.z);
        if (pd < SPOT_R && this.guardCool <= 0) {
          this.guardCool = 8; this.guardAlert = 2;
          this.jobT = Math.max(1, this.jobT - 10);
          this.game.bus.emit('toast', { big: 'SPOTTED BY THE GUARD', small: '-10 seconds' });
          this.game.hud.toast('GUARD SPOTTED YOU', '-10 seconds - break line of sight');
          (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.guardPos.x, 1, this.guardPos.z) });
        }
      }
      const cur = MOORINGS[Math.min(this.idx, MOORINGS.length - 1)];
      this.targetRing.setVisible(this.idx < MOORINGS.length);
      this.beacon.setVisible(this.idx < MOORINGS.length);
      if (this.idx < MOORINGS.length) {
        this.targetRing.set(cur.x, 0.06, cur.z, 2.6 + Math.sin(this.game.time * 4) * 0.25);
        this.beacon.setTRS(cur.x, 0, cur.z, 1.1, 24, 1.1);
        this.blip.x = cur.x; this.blip.z = cur.z;
        this.blip.color = this.guardCool > 0 ? RED_CSS : GOLD_CSS;
        this.game.frameBlips.push(this.blip);
        if (onFoot && (p.x - cur.x) ** 2 + (p.z - cur.z) ** 2 < 20.25) {
          (this.game as any).interact?.offer({
            id: 'marina-slip-swap-plate', x: cur.x, y: 1, z: cur.z, r: 4.5, priority: 6, hold: HOLD_SECS,
            label: `Swap plate ${this.idx + 1}/3 - hold - +${PAY.petty} dollars${this.game.wanted.level > 0 ? ' (+25% wanted)' : ''}`,
            act: () => this.swapPlate(),
          });
        }
      }
      const mm = Math.floor(Math.max(0, this.jobT) / 60), ss = Math.floor(Math.max(0, this.jobT) % 60);
      this.setHud(`SLIP SWAP ${Math.min(this.idx, 3)}/3 plates - ${mm}:${String(ss).padStart(2, '0')} left - guard patrol${this.guardCool > 0 ? ' - SPOTTED!' : ''}`);
      return;
    }
    this.targetRing.setVisible(false);
    this.beacon.setVisible(false);
    if (!open) {
      const nearDock = onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
      this.setHud(nearDock ? 'Slip swap runs 12:00-20:00 - the brokers are not at the marina yet' : '');
      return;
    }
    this.setHud('');
    if (onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 25) {
      (this.game as any).interact?.offer({
        id: 'marina-slip-swap-start', x: CX, y: 1, z: CZ, r: 5, priority: 5,
        label: `Slip swap - 3 plates in ${JOB_SECS}s - ${PAY.gig} dollars${this.wins ? ` (done ${this.wins}x)` : ''}`,
        act: () => this.startJob(),
      });
    }
  }

  busy(): boolean { return this.jobT > 0; }

  debug() {
    return { active: this.jobT > 0, visible: this.group.visible, plates: this.idx, timeLeft: Math.max(0, Math.ceil(this.jobT)), open: this.isOpen(), wins: this.wins, guardCool: this.guardCool };
  }

  dispose() {
    this.belt?.dispose(); this.belt = null;
    this.idea?.removeFromParent(); this.idea?.geometry.dispose(); this.idea = null;
    this.disposed = true;
    this.guard?.object.removeFromParent();
    this.guard = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.startRing.remove(); this.targetRing.remove(); this.beacon.remove(); this.guardDisc.remove();
    this.plates.forEach((h) => h.remove());
    this.plates.length = 0;
    this.hud?.remove();
    delete (this.game as any).marinaSlipSwap;
  }
}
