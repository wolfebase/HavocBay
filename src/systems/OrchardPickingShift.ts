/**
 * S733 - Orchard Picking Shift: crates, ladders, lunch.
 * At the orchard gate (-348, -56) an interact.offer starts a 3-minute pick:
 * 5 blipped trees in order, hold 1 s to pick each (+PAY.petty). A falling
 * crate (40% per tree, guaranteed once) must be stacked (hold 1 s) or that
 * tree is lost. A bird ped steals a crate once per shift unless shooed.
 * Finishing all 5 pays PAY.job. One blip, one ped, idle when no shift runs.
 * The Orchard feature's tree list is private, so this builds local rows at
 * the gate and only reads game.feature('Orchard')?.debug() for presence.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -348, CZ = -56;
const NEAR = 280;
const SHIFT_SECONDS = 180;
const TREES_TO_PICK = 5;
const CRATE_WINDOW = 12;
const BIRD_WINDOW = 12;
const LUNCH = { x: CX + 7, z: CZ + 5 };
const STACK = { x: CX - 4, z: CZ - 3 };

const POOL: { x: number; z: number }[] = [];
for (const dz of [-11, -2, 7]) for (const dx of [-19, -9, 1, 7]) POOL.push({ x: CX + dx, z: CZ + dz });

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}

export class OrchardPickingShift implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private crateMark!: InstHandle;
  private stackMarks: InstHandle[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: 'pick' | 'crate' = 'pick';
  private targets: { x: number; z: number }[] = [];
  private index = 0;
  private picked = 0;
  private timeLeft = 0;
  private crateT = 0;
  private crateLeft = 0;
  private crateFromY = 0;
  private crateToY = 0;
  private cratePos = { x: CX, z: CZ };
  private anyCrate = false;
  private stacked = 0;
  private shifts = 0;
  private lunchCd = 0;
  private bird: CharacterModel | null = null;
  private birdLive = false;
  private birdDone = false;
  private birdLeft = 0;
  private stolen = false;
  private crateMesh: THREE.Mesh | null = null;
  private crateGeo = new THREE.BoxGeometry(0.9, 0.6, 0.9);
  private gyCache = new Map<string, number>();

  constructor(private game: Game) {
    (game as any).orchardPickingShift = this;
    this.group.name = 'orchard-picking-shift';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0xffd23f, owner: this.group });
    this.crateMark = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.2, color: 0xff9a3a, owner: this.group, visible: false });
    for (let i = 0; i < TREES_TO_PICK; i++) this.stackMarks.push(inst.add('box', { x: STACK.x, y: 0.35, z: STACK.z, scale: 0.9, color: 0xb08a4a, owner: this.group, visible: false }));
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9c8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false, 'You went down mid-shift'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'orchard-pick', name: 'ORCHARD', glyph: 'O', bg: '#3f7a2e',
        rows: () => [
          { t: 'Picking shift', s: this.active ? `Tree ${this.index + 1}/${TREES_TO_PICK} - ${Math.ceil(this.timeLeft)}s left` : `5 trees, finish pays ${PAY.job} dollars`, c: '#ffd23f' },
          { t: 'Start at the gate', s: this.active ? 'Shift live' : `Hold to pick, +${PAY.petty} dollars a tree`, act: () => this.startShift() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private gy(x: number, z: number): number {
    const k = `${Math.round(x)},${Math.round(z)}`;
    const hit = this.gyCache.get(k);
    if (hit !== undefined) return hit;
    let y = 0;
    try { const v = this.game.city.heightAt(x, z); if (Number.isFinite(v)) y = v; } catch { /* flat fallback */ }
    this.gyCache.set(k, y);
    return y;
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // 12 local apple trees with leaning ladders.
    for (const t of POOL) {
      const y = this.gy(t.x, t.z);
      part(parts, new THREE.CylinderGeometry(0.18, 0.3, 2.6, 7), 0x6b4a2a, t.x, y + 1.3, t.z);
      for (const [x, yy, z, r] of [[0, 3.7, 0, 1.7], [-0.9, 3.2, 0.3, 1.1], [0.9, 3.3, -0.3, 1.1], [0.2, 4.5, 0.2, 1.0]] as const)
        part(parts, new THREE.SphereGeometry(r, 9, 6), 0x3f7a2e, t.x + x, y + yy, t.z + z);
      for (const [x, yy, z] of [[-1.2, 2.9, 0.9], [1.1, 3.0, 0.8], [0, 3.9, 1.3], [-0.6, 4.2, -0.9]] as const)
        part(parts, new THREE.SphereGeometry(0.11, 6, 5), 0xd92b1e, t.x + x, y + yy, t.z + z);
      // ladder leaning on the trunk, facing the gate.
      const lx = t.x + 1.1, lz = t.z + 1.1;
      part(parts, new THREE.BoxGeometry(0.08, 3.6, 0.08), 0x8a6a3a, lx - 0.25, y + 1.7, lz, 0, 0, 0.18);
      part(parts, new THREE.BoxGeometry(0.08, 3.6, 0.08), 0x8a6a3a, lx + 0.25, y + 1.7, lz, 0, 0, -0.18);
      for (let i = 0; i < 5; i++) part(parts, new THREE.BoxGeometry(0.55, 0.07, 0.07), 0x9c7a44, lx, y + 0.5 + i * 0.6, lz);
    }
    // Gate posts + sign, stack platform, lunch table with blanket and stools.
    const gy0 = this.gy(CX, CZ);
    part(parts, new THREE.BoxGeometry(0.25, 3, 0.25), 0x8a6a3a, CX - 2.2, gy0 + 1.5, CZ);
    part(parts, new THREE.BoxGeometry(0.25, 3, 0.25), 0x8a6a3a, CX + 2.2, gy0 + 1.5, CZ);
    part(parts, new THREE.BoxGeometry(5.2, 1.0, 0.15), 0xe25822, CX, gy0 + 2.7, CZ);
    part(parts, new THREE.BoxGeometry(1.6, 0.12, 1.6), 0x9a8a6a, STACK.x, this.gy(STACK.x, STACK.z) + 0.06, STACK.z);
    const ly = this.gy(LUNCH.x, LUNCH.z);
    part(parts, new THREE.BoxGeometry(1.8, 0.08, 1.2), 0x8a6a3a, LUNCH.x, ly + 0.75, LUNCH.z);
    for (const [dx, dz] of [[-0.8, -0.5], [0.8, -0.5], [-0.8, 0.5], [0.8, 0.5]] as const)
      part(parts, new THREE.BoxGeometry(0.09, 0.75, 0.09), 0x6b4a2a, LUNCH.x + dx, ly + 0.37, LUNCH.z + dz);
    part(parts, new THREE.BoxGeometry(1.6, 0.05, 1.0), 0xc94a6a, LUNCH.x, ly + 0.82, LUNCH.z);
    part(parts, new THREE.BoxGeometry(0.4, 0.45, 0.4), 0x9c7a44, LUNCH.x - 1.4, ly + 0.22, LUNCH.z + 0.6);
    part(parts, new THREE.BoxGeometry(0.4, 0.45, 0.4), 0x9c7a44, LUNCH.x + 1.4, ly + 0.22, LUNCH.z + 0.6);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.name = 'orchard-picking-shift-kit'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.crateMesh = new THREE.Mesh(this.crateGeo, mats.std({ color: 0xb08a4a, roughness: 0.8 }));
    this.crateMesh.name = 'orchard-falling-crate'; this.crateMesh.castShadow = false; this.crateMesh.visible = false;
    this.group.add(this.crateMesh);
  }

  private orchardPresent(): boolean {
    try { const d = this.game.feature('Orchard')?.debug?.(); return !!d && typeof d === 'object'; } catch { return false; }
  }

  private startShift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 8) { this.game.hud.toast('ORCHARD GATE', 'Go to the gate first'); return; }
    const pool = [...POOL].sort(() => Math.random() - 0.5).slice(0, TREES_TO_PICK);
    this.targets = pool; this.index = 0; this.picked = 0; this.timeLeft = SHIFT_SECONDS;
    this.phase = 'pick'; this.anyCrate = false; this.stacked = 0;
    this.birdDone = false; this.birdLive = false; this.stolen = false;
    this.active = true;
    this.showStack();
    this.game.bus.emit('mission', { kind: 'start', id: 'orchard-picking-shift', text: 'Pick 5 trees - stack falling crates' });
    this.game.hud.toast('PICKING SHIFT', this.orchardPresent() ? `5 trees in 3 minutes - finish pays ${PAY.job} dollars` : `5 trees in 3 minutes - finish pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private showStack() {
    for (let i = 0; i < this.stackMarks.length; i++) {
      const m = this.stackMarks[i];
      const row = Math.floor(i / 3), col = i % 3;
      m.set(STACK.x - 0.7 + col * 0.7, this.gy(STACK.x, STACK.z) + 0.35 + row * 0.65, STACK.z, 0.9);
      m.setVisible(i < this.stacked);
    }
  }

  private current(): { x: number; z: number } | null { return this.targets[this.index] ?? null; }

  private onPicked() {
    const t = this.current(); if (!t || this.phase !== 'pick') return;
    const force = !this.anyCrate && this.index >= 2;
    if (force || Math.random() < 0.4) {
      this.anyCrate = true; this.phase = 'crate'; this.crateT = 0; this.crateLeft = CRATE_WINDOW;
      this.cratePos = { x: t.x + 1.6, z: t.z + 1.6 };
      this.crateFromY = this.gy(t.x, t.z) + 3.6; this.crateToY = this.gy(this.cratePos.x, this.cratePos.z) + 0.35;
      if (this.crateMesh) { this.crateMesh.position.set(this.cratePos.x, this.crateFromY, this.cratePos.z); this.crateMesh.visible = true; }
      this.crateMark.set(this.cratePos.x, this.gy(this.cratePos.x, this.cratePos.z) + 0.06, this.cratePos.z, 1.2);
      this.crateMark.setVisible(true);
      this.ring.setVisible(false);
      this.game.hud.toast('CRATE FALLING!', 'Hold to stack it before it bursts');
    } else this.payTree();
  }

  private payTree() {
    this.picked++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'orchard picking: tree picked' });
    this.game.hud.toast(`TREE ${this.picked}/${TREES_TO_PICK} PICKED`, `+${PAY.petty} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.advance();
  }

  private stackCrate() {
    if (this.phase !== 'crate' || !this.crateMesh || this.crateMesh.position.y > this.crateToY + 0.2) return;
    this.stacked++; this.phase = 'pick';
    this.crateMesh.visible = false; this.crateMark.setVisible(false);
    this.showStack();
    this.game.hud.toast('CRATE STACKED', 'Nice catch - tree counted');
    this.payTree();
  }

  private loseTree() {
    this.phase = 'pick';
    if (this.crateMesh) this.crateMesh.visible = false;
    this.crateMark.setVisible(false);
    this.game.hud.toast('CRATE LOST', 'That tree pays nothing - next tree');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
    this.advance();
  }

  private advance() {
    this.index++;
    if (this.index < TREES_TO_PICK && this.picked === 2 && !this.birdDone && !this.birdLive) this.spawnBird();
    if (this.index >= TREES_TO_PICK) this.finishShift();
  }

  private finishShift() {
    if (this.picked >= TREES_TO_PICK && !this.stolen) {
      this.shifts++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'orchard picking shift complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'orchard-picking-shift', text: `5 trees picked - +${PAY.job} dollars` });
      this.game.hud.toast('SHIFT BANKED!', `5 trees - +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'orchard-picking-shift', text: `${this.picked}/${TREES_TO_PICK} trees paid${this.stolen ? ' - bird stole a crate' : ''}` });
      this.game.hud.toast('SHIFT OVER', `${this.picked}/${TREES_TO_PICK} trees paid - no job payout`);
    }
    this.endShift(true);
  }

  private endShift(_ok = false, why = '') {
    if (!this.active) return;
    this.active = false; this.phase = 'pick';
    if (this.crateMesh) this.crateMesh.visible = false;
    this.crateMark.setVisible(false);
    this.ring.setVisible(false);
    if (this.bird) this.bird.object.visible = false;
    this.birdLive = false;
    this.targets = []; this.index = 0;
    this.setHud('');
    if (!_ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'orchard-picking-shift', text: why }); this.game.hud.toast('SHIFT OVER', why); }
  }

  private spawnBird() {
    this.birdDone = true; this.birdLive = true; this.birdLeft = BIRD_WINDOW;
    const t = this.current() ?? { x: CX, z: CZ };
    const m = new CharacterModel(MODELS.woman);
    try { m.applyLook(randomLook('casual', true, () => 0.41)); } catch { /* default look */ }
    m.object.position.set(t.x + 5, this.gy(t.x, t.z), t.z - 3);
    m.object.rotation.y = Math.PI * 0.75;
    m.whenReady.then(() => { try { m.play('walk', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.group.add(m.object);
    this.bird = m;
    this.game.hud.toast('BIRD SCOUT!', 'A bird ped is after your crates - shoo it');
  }

  private shooBird() {
    if (!this.birdLive) return;
    this.birdLive = false;
    if (this.bird) this.bird.object.visible = false;
    this.game.hud.toast('BIRD SHOOED', 'Crates safe');
  }

  private birdSteals() {
    this.birdLive = false; this.stolen = true;
    if (this.bird) this.bird.object.visible = false;
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'bird stole a crate' });
    this.game.hud.toast('BIRD STOLE A CRATE', `-${PAY.petty} dollars - no job payout`);
  }

  private eatLunch() {
    if (this.lunchCd > 0) return;
    this.lunchCd = 60;
    try {
      const p = this.game.player as any;
      if (typeof p.health === 'number') p.health = Math.min(p.maxHealth ?? 100, p.health + 10);
    } catch { /* health optional */ }
    this.game.hud.toast('LUNCH', '+10 HP - apple, cheese, rest');
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, picked: this.picked, index: this.index, phase: this.phase,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), shifts: this.shifts, stacked: this.stacked,
      crateLive: this.phase === 'crate', birdLive: this.birdLive, stolen: this.stolen, x: CX, z: CZ };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    this.lunchCd = Math.max(0, this.lunchCd - dt);
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) return;
    const p = this.game.player.position;
    const canAct = !this.game.dead && !this.game.player.vehicle;

    if (!this.active) {
      this.ring.set(CX, this.gy(CX, CZ) + 0.06, CZ, 2 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setVisible(camNear);
      if (camNear) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.blip.size = 8; this.game.frameBlips.push(this.blip); }
      if (canAct && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({ id: 'orchard-pick-start', x: CX, y: 1, z: CZ, r: 8, priority: 4,
          label: `Start picking shift - 5 trees, finish pays ${PAY.job} dollars`, act: () => this.startShift() });
      }
      if (canAct && (p.x - LUNCH.x) ** 2 + (p.z - LUNCH.z) ** 2 < 9) {
        (this.game as any).interact?.offer({ id: 'orchard-lunch', x: LUNCH.x, y: 1, z: LUNCH.z, r: 3, priority: 3, hold: 1,
          label: this.lunchCd > 0 ? `Lunch - cooling off ${Math.ceil(this.lunchCd)}s` : 'Eat lunch - hold to work, +10 HP', act: () => this.eatLunch() });
      }
      this.setHud('');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endShift(false, 'Out of time - the orchard closed the rows'); return; }

    // Bird ped: one steal attempt per shift.
    if (this.birdLive && this.bird) {
      this.birdLeft -= dt;
      const dx = STACK.x - this.bird.object.position.x, dz = STACK.z - this.bird.object.position.z;
      const d = Math.hypot(dx, dz);
      if (d > 1) {
        this.bird.object.position.x += (dx / d) * Math.min(d, 1.3 * dt);
        this.bird.object.position.z += (dz / d) * Math.min(d, 1.3 * dt);
        this.bird.object.position.y = this.gy(this.bird.object.position.x, this.bird.object.position.z);
        this.bird.object.rotation.y = Math.atan2(dx, dz);
      }
      if (Math.hypot(cam.x - CX, cam.z - CZ) < 120) { try { this.bird.update(dt); } catch { /* not ready */ } }
      if (this.birdLeft <= 0) this.birdSteals();
      else if (canAct && (p.x - this.bird.object.position.x) ** 2 + (p.z - this.bird.object.position.z) ** 2 < 12.25) {
        (this.game as any).interact?.offer({ id: 'orchard-shoo-bird', x: this.bird.object.position.x, y: 1.2, z: this.bird.object.position.z, r: 3.5, priority: 9, hold: 1,
          label: `Shoo the bird ped - hold to work - ${Math.ceil(this.birdLeft)}s`, act: () => this.shooBird() });
      }
    }

    if (this.phase === 'crate') {
      this.crateT += dt; this.crateLeft -= dt;
      if (this.crateMesh && this.crateT < 1) {
        this.crateMesh.position.y = this.crateFromY + (this.crateToY - this.crateFromY) * Math.min(1, this.crateT);
        this.crateMesh.rotation.z = Math.sin(this.crateT * 9) * 0.25;
      } else if (this.crateMesh) this.crateMesh.position.y = this.crateToY;
      this.blip.x = this.cratePos.x; this.blip.z = this.cratePos.z; this.blip.color = '#ff9a3a'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
      this.crateMark.set(this.cratePos.x, this.gy(this.cratePos.x, this.cratePos.z) + 0.06, this.cratePos.z, 1.2 + Math.sin(this.game.time * 6) * 0.15);
      if (this.crateLeft <= 0) { this.loseTree(); return; }
      if (canAct && this.crateT >= 1 && (p.x - this.cratePos.x) ** 2 + (p.z - this.cratePos.z) ** 2 < 12.25) {
        (this.game as any).interact?.offer({ id: 'orchard-stack-crate', x: this.cratePos.x, y: 1, z: this.cratePos.z, r: 3.5, priority: 7, hold: 1,
          label: `Stack the falling crate - hold to work - ${Math.ceil(this.crateLeft)}s or lose tree ${this.index + 1}`, act: () => this.stackCrate() });
      }
      const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
      this.setHud(`STACK CRATE - TREE ${this.index + 1}/${TREES_TO_PICK} - ${Math.ceil(this.crateLeft)}s - ${mins}:${String(secs).padStart(2, '0')} left`);
      return;
    }

    const t = this.current();
    if (!t) return;
    this.blip.x = t.x; this.blip.z = t.z; this.blip.color = '#ffd23f'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    this.ring.set(t.x, this.gy(t.x, t.z) + 0.06, t.z, 2.2 + Math.sin(this.game.time * 5) * 0.25);
    this.ring.setColor(0xffd23f); this.ring.setVisible(true);
    if (canAct && (p.x - t.x) ** 2 + (p.z - t.z) ** 2 < 12.25) {
      (this.game as any).interact?.offer({ id: 'orchard-pick-tree', x: t.x, y: 1.2, z: t.z, r: 3.5, priority: 6, hold: 1,
        label: `Pick tree ${this.index + 1}/${TREES_TO_PICK} - hold to work, +${PAY.petty} dollars`, act: () => this.onPicked() });
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`PICK TREE ${this.index + 1}/${TREES_TO_PICK} - ${this.picked} paid - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - t.x, p.z - t.z))}m`);
  }

  dispose() {
    this.disposed = true; this.active = false;
    try { this.ring.remove(); this.crateMark.remove(); for (const m of this.stackMarks) m.remove(); } catch { /* gone */ }
    if (this.bird) { try { this.group.remove(this.bird.object); } catch { /* gone */ } this.bird = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.crateGeo) m.geometry.dispose(); });
    this.crateGeo.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).orchardPickingShift;
  }
}
