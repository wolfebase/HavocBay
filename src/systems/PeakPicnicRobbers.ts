import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { keyHint, keyHintCap } from '../ui/KeyHint';

const CX = 2000, CZ = -60;
const NEAR = 300;
const SESSION = 240;
const GOAL_T = 180;
const BASKETS = 8;
const RAVENS = 8;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const _up = new THREE.Vector3(0, 1, 0);

interface Raven { x: number; y: number; z: number; ang: number; radius: number; speed: number; phase: number; mode: 'circle' | 'dive' | 'scared'; t: number; target: number; }

export class PeakPicnicRobbers implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private gy = 93.9;
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private elapsed = 0;
  private awarded = false;
  private baskets: number[] = new Array(BASKETS).fill(0); // 0 present, 1 stolen, respawn countdown in stolenT
  private stolenT: number[] = new Array(BASKETS).fill(0);
  private covered = 0;
  private steals = 0;
  private shooCd = 0;
  private lastShoo = -10;
  private holding = false;
  private chargeT = 0;
  private aimYaw = Math.PI;
  private prevW = false;
  private prevS = false;
  private diveTimer = 3;
  private basketDirty = true;
  private lid!: THREE.Mesh;
  private lidGeo!: THREE.BufferGeometry;
  private basketBatch: ReturnType<typeof inst.batch> | null = null;
  private ravenBatch: ReturnType<typeof inst.batch> | null = null;
  private ravens: Raven[] = [];
  private arrow: InstHandle | null = null;
  private ringH: InstHandle | null = null;
  private peds: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).peakPicnicRobbers = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* keep default */ }
    this.group.name = 'peak-picnic-robbers';
    game.gfx.scene.add(this.group);
    for (let i = 0; i < RAVENS; i++) this.ravens.push({ x: CX, y: this.gy + 13, z: CZ, ang: (i / RAVENS) * Math.PI * 2, radius: 11 + (i % 3) * 2.5, speed: 0.55 + (i % 3) * 0.14, phase: i * 1.3, mode: 'circle', t: 0, target: -1 });
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private part(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0) {
    const g = geo.toNonIndexed();
    if (ry) g.applyMatrix4(new THREE.Matrix4().makeRotationY(ry));
    g.translate(x, y, z);
    parts.push(g);
  }

  private build() {
    const gy = this.gy;
    const wood: THREE.BufferGeometry[] = [];
    // Picnic table: top, two bench seats, legs, blanket folds.
    this.part(wood, new THREE.BoxGeometry(3.4, 0.14, 1.7), CX, gy + 0.78, CZ);
    this.part(wood, new THREE.BoxGeometry(3.4, 0.1, 0.55), CX, gy + 0.45, CZ - 1.15);
    this.part(wood, new THREE.BoxGeometry(3.4, 0.1, 0.55), CX, gy + 0.45, CZ + 1.15);
    for (const dx of [-1.4, 1.4]) {
      this.part(wood, new THREE.BoxGeometry(0.14, 0.78, 1.7), CX + dx, gy + 0.39, CZ);
      this.part(wood, new THREE.BoxGeometry(0.14, 0.45, 0.55), CX + dx, gy + 0.22, CZ - 1.15);
      this.part(wood, new THREE.BoxGeometry(0.14, 0.45, 0.55), CX + dx, gy + 0.22, CZ + 1.15);
    }
    const woodGeo = mergeGeometries(wood, false); wood.forEach((g) => g.dispose());
    if (woodGeo) { this.myGeos.push(woodGeo); const m = new THREE.Mesh(woodGeo, mats.look('wood')); m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    // Blanket on the ground, two tones merged.
    const cloth: THREE.BufferGeometry[] = [];
    this.part(cloth, new THREE.BoxGeometry(4.6, 0.06, 3.4), CX, gy + 0.04, CZ);
    this.part(cloth, new THREE.BoxGeometry(1.1, 0.07, 3.4), CX - 1.7, gy + 0.045, CZ);
    this.part(cloth, new THREE.BoxGeometry(1.1, 0.07, 3.4), CX + 1.7, gy + 0.045, CZ);
    const clothGeo = mergeGeometries(cloth, false); cloth.forEach((g) => g.dispose());
    if (clothGeo) { this.myGeos.push(clothGeo); const m = new THREE.Mesh(clothGeo, mats.std({ color: 0xc23b2e, roughness: 0.9 })); m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    // Covering lid for the guarded basket.
    this.lidGeo = new THREE.BoxGeometry(0.85, 0.14, 0.75).toNonIndexed();
    this.myGeos.push(this.lidGeo);
    this.lid = new THREE.Mesh(this.lidGeo, mats.std({ color: 0xf2e3b0, roughness: 0.85 }));
    this.lid.castShadow = false;
    this.group.add(this.lid);
    this.updateLid();
    // Baskets in one inst batch, two rows on the table.
    this.basketBatch = inst.batch('box', BASKETS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.58, 0.42, 0.48), color: 0xb07a3a });
    this.updateBaskets();
    this.defineRaven();
    this.ravenBatch = inst.batch('peak-raven', RAVENS, { owner: this.group, color: 0xffffff });
    this.updateRavens();
    this.arrow = inst.add('arrow', { x: CX, y: gy + 1, z: CZ - 5, scale: 1.2, color: 0xffd23f, owner: this.group });
    this.ringH = inst.add('ring', { x: CX, y: gy + 0.12, z: CZ, scale: 4.2, color: 0xffd23f, owner: this.group });
    props.add(this.group, 'stall', { x: CX + 7.5, y: gy, z: CZ + 6, rotY: -0.4, text: 'PICNIC\nPEAK', color: 0x2f8f5b });
    props.add(this.group, 'lamp', { x: CX - 6, y: gy, z: CZ + 6.5 });
    props.add(this.group, 'floodlight', { x: CX + 6, y: gy, z: CZ - 6.5, rotY: -0.7, color: 0xffd23f });
    props.add(this.group, 'bench', { x: CX - 7, y: gy, z: CZ - 5, rotY: 0.5 });
    const spots: Array<[number, number]> = [[-2.4, -1.7], [2.4, -1.7], [-2.4, 1.7], [2.4, 1.7]];
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.3 + i * 0.11));
      m.object.position.set(CX + spots[i][0], gy, CZ + spots[i][1]);
      m.object.rotation.y = Math.atan2(-spots[i][0], -spots[i][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    }
  }

  private defineRaven() {
    if (inst.hasKind('peak-raven')) return;
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.SphereGeometry(0.32, 10, 8).toNonIndexed();
    body.scale(1.15, 0.8, 1.5); parts.push(body);
    const head = new THREE.SphereGeometry(0.18, 8, 6).toNonIndexed(); head.translate(0, 0.12, 0.42); parts.push(head);
    const beak = new THREE.ConeGeometry(0.07, 0.22, 6).toNonIndexed(); beak.rotateX(Math.PI / 2); beak.translate(0, 0.12, 0.62); parts.push(beak);
    for (const s of [-1, 1]) {
      const wing = new THREE.BoxGeometry(0.95, 0.05, 0.42).toNonIndexed();
      wing.translate(s * 0.62, 0.12, -0.05); parts.push(wing);
      const tail = new THREE.BoxGeometry(0.3, 0.04, 0.4).toNonIndexed(); tail.translate(0, 0.05, -0.55); parts.push(tail);
    }
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) inst.defineKind('peak-raven', geo, mats.std({ color: 0x181820, roughness: 0.75 }));
  }

  private basketPos(i: number): [number, number] {
    return [CX - 1.35 + (i % 4) * 0.9, CZ + (i < 4 ? -0.42 : 0.42)];
  }

  private updateBaskets() {
    if (!this.basketBatch) return;
    for (let i = 0; i < BASKETS; i++) {
      const [x, z] = this.basketPos(i);
      const vis = this.baskets[i] === 0;
      _m.makeTranslation(x, vis ? this.gy + 0.98 : this.gy + 2.2, z);
      this.basketBatch.setMatrixAt(i, _m);
      this.basketBatch.handles[i].setVisible(vis);
      this.basketBatch.setColorAt(i, _c.setHex(i === this.covered ? 0xffe9a0 : 0xb07a3a));
    }
    this.basketDirty = false;
  }

  private updateLid() {
    const [x, z] = this.basketPos(this.covered);
    this.lid.position.set(x, this.gy + 1.24, z);
    this.lid.rotation.y = 0.15;
  }

  private updateRavens() {
    if (!this.ravenBatch) return;
    for (let i = 0; i < RAVENS; i++) {
      const r = this.ravens[i];
      _q.setFromAxisAngle(_up, Math.atan2(r.x - CX, r.z - CZ) + Math.PI / 2);
      _s.set(1.15, 1.15, 1.15);
      _m.compose(_v.set(r.x, r.y, r.z), _q, _s);
      this.ravenBatch.setMatrixAt(i, _m);
      this.ravenBatch.setColorAt(i, _c.setHex(r.mode === 'dive' ? 0xffc833 : 0xffffff));
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 17; }
  private presentCount(): number { let n = 0; for (let i = 0; i < BASKETS; i++) if (this.baskets[i] === 0) n++; return n; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private playSfx(file: string, vol = 0.5) {
    (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: vol, position: this.game.player.position });
  }

  start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'picnic defence')) {
      this.game.hud.toast('SHORT ON CASH', `${PAY.petty} dollars to guard the picnic`);
      return;
    }
    this.running = true;
    this.timeLeft = SESSION; this.elapsed = 0; this.awarded = false;
    this.baskets.fill(0); this.stolenT.fill(0);
    this.covered = 0; this.steals = 0; this.shooCd = 0; this.diveTimer = 2.5; this.holding = false;
    this.basketDirty = true; this.updateLid();
    for (const r of this.ravens) { r.mode = 'circle'; r.t = 0; r.target = -1; }
    this.game.bus.emit('mission', { kind: 'start', id: 'peak-picnic-robbers', text: 'Peak Picnic Robbers' });
    this.game.hud.toast('PICNIC GUARD', `Aim with A and D - ${keyHintCap()} at the table, hold to shoo`);
    this.playSfx('confirmation_001.ogg', 0.5);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
  }

  private endRun(ok: boolean, amount = 0) {
    this.running = false;
    if (amount > 0) this.game.bus.emit('cash', { amount, reason: 'picnic guard' });
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'peak-picnic-robbers' });
    this.setHud('');
  }

  private steal(i: number) {
    this.baskets[i] = 1; this.stolenT[i] = 10; this.steals++;
    this.basketDirty = true;
    const lost = takeUpTo(this.game, PAY.petty, 'raven stole a basket');
    this.playSfx('error_001.ogg', 0.6);
    this.game.hud.toast('BASKET STOLEN', lost > 0 ? `-${lost} dollars - it returns in 10 seconds` : 'A raven grabbed a basket');
  }

  private doShoo() {
    if (!this.running || this.disposed || this.game.time - this.lastShoo < 0.3) return;
    this.lastShoo = this.game.time;
    this.shooCd = 1.4;
    const p = this.game.player.position;
    const ax = p.x + Math.sin(this.aimYaw) * 5, az = p.z + Math.cos(this.aimYaw) * 5;
    let hitDive = false, hitAny = false;
    for (const r of this.ravens) {
      const dx = r.x - ax, dz = r.z - az;
      if (dx * dx + dz * dz < 36) {
        hitAny = true;
        if (r.mode === 'dive') { hitDive = true; r.mode = 'scared'; r.t = 1.6; r.target = -1; }
      }
    }
    if (hitDive) { this.playSfx('confirmation_001.ogg', 0.6); this.game.hud.toast('SHOOED', 'The diving raven scattered'); }
    else if (hitAny) { this.playSfx('error_001.ogg', 0.45); this.game.hud.toast('WASTED SHOO', 'They were only circling - wait for the dive'); }
    else this.game.hud.toast('NO RAVEN THERE', 'Aim at a diving raven');
  }

  private step(d: number) {
    this.timeLeft -= d; this.elapsed += d;
    if (this.shooCd > 0) this.shooCd = Math.max(0, this.shooCd - d);
    const aim = this.game.input.axis('KeyA', 'KeyD');
    if (aim !== 0) this.aimYaw += aim * 2.4 * d;
    const w = this.game.input.down('KeyW'), s = this.game.input.down('KeyS');
    if (w && !this.prevW) { this.covered = (this.covered + 1) % BASKETS; this.updateLid(); this.basketDirty = true; }
    if (s && !this.prevS) { this.covered = (this.covered + BASKETS - 1) % BASKETS; this.updateLid(); this.basketDirty = true; }
    this.prevW = w; this.prevS = s;
    const eDown = this.game.input.down('KeyE');
    if (eDown && !this.holding) this.holding = true;
    if (this.holding && !eDown) { this.holding = false; if (this.shooCd <= 0) this.doShoo(); else this.shooCd = Math.max(this.shooCd, 0.6); }
    if (this.holding) this.chargeT = Math.min(1, this.chargeT + d / 0.6); else this.chargeT = 0;
    // Refill stolen baskets.
    for (let i = 0; i < BASKETS; i++) {
      if (this.baskets[i] === 1) {
        this.stolenT[i] -= d;
        if (this.stolenT[i] <= 0) { this.baskets[i] = 0; this.basketDirty = true; this.game.hud.toast('BASKET BACK', 'A basket returned to the table'); }
      }
    }
    // Schedule the next dive: only at a basket left uncovered.
    this.diveTimer -= d;
    if (this.diveTimer <= 0) {
      this.diveTimer = 2.2 + Math.random() * 2.2;
      const open: number[] = [];
      for (let i = 0; i < BASKETS; i++) if (this.baskets[i] === 0 && i !== this.covered) open.push(i);
      if (open.length) {
        const diving: Raven[] = [];
        for (const r of this.ravens) if (r.mode === 'circle') diving.push(r);
        if (diving.length) {
          const r = diving[(Math.random() * diving.length) | 0];
          r.mode = 'dive'; r.target = open[(Math.random() * open.length) | 0]; r.t = 0;
        }
      }
    }
    // Goal at 3 minutes.
    if (!this.awarded && this.elapsed >= GOAL_T) {
      this.awarded = true;
      if (this.presentCount() >= 4) {
        const amount = this.steals === 0 ? PAY.score : PAY.job;
        this.game.hud.toast(this.steals === 0 ? 'FLAWLESS PICNIC' : 'PICNIC SAVED', `+${amount} dollars - ${this.presentCount()} baskets left`);
        this.endRun(true, amount);
        return;
      }
      this.game.hud.toast('TOO MANY STOLEN', 'Fewer than 4 baskets left - hold on to the end');
    }
    if (this.timeLeft <= 0) {
      this.game.hud.toast('PICNIC OVER', `${this.presentCount()} baskets left, ${this.steals} stolen`);
      this.endRun(false);
      return;
    }
    const diving = this.ravens.some((r) => r.mode === 'dive');
    const ready = this.shooCd <= 0 ? 'Shoo ready' : `Shoo ${this.shooCd.toFixed(1)}s`;
    this.setHud(`${this.presentCount()}/8 baskets - cover ${this.covered + 1} - ${diving ? 'RAVEN DIVING!' : ready} - ${Math.ceil(this.timeLeft)}s`);
    // Aim marker follows the player and the aim direction.
    const p = this.game.player.position;
    this.arrow?.set(p.x + Math.sin(this.aimYaw) * 5, this.gy + 1.1, p.z + Math.cos(this.aimYaw) * 5, this.holding ? 1.4 + this.chargeT * 0.8 : 1.1);
    const p2 = this.game.player.position;
    if ((p2.x - CX) ** 2 + (p2.z - CZ) ** 2 < 196 && !this.game.player.vehicle && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'picnic-shoo', x: CX, y: this.gy + 1, z: CZ, r: 8, priority: 4,
        label: this.shooCd > 0 ? 'Shoo recharging' : 'Shoo the ravens', act: () => this.doShoo(),
      });
    }
  }

  private stepRavens(d: number, t: number) {
    for (const r of this.ravens) {
      if (r.mode === 'circle') {
        r.ang += r.speed * d;
        r.x = CX + Math.cos(r.ang) * r.radius;
        r.z = CZ + Math.sin(r.ang) * r.radius;
        r.y = this.gy + 12 + Math.sin(t * 1.7 + r.phase) * 1.6;
      } else if (r.mode === 'dive') {
        const [tx, tz] = this.basketPos(r.target < 0 ? 0 : r.target);
        const dx = tx - r.x, dz = tz - r.z, dy = (this.gy + 1.1) - r.y;
        const len = Math.max(0.001, Math.hypot(dx, dy, dz));
        const sp = 9.5;
        r.x += (dx / len) * sp * d; r.y += (dy / len) * sp * d; r.z += (dz / len) * sp * d;
        if (len < 1.2) {
          const idx = r.target;
          r.mode = 'scared'; r.t = 1.8; r.target = -1;
          if (idx >= 0 && this.running && this.baskets[idx] === 0 && idx !== this.covered) this.steal(idx);
        }
      } else {
        r.t -= d;
        const dx = r.x - CX, dz = r.z - CZ, len = Math.max(0.001, Math.hypot(dx, dz));
        r.x += (dx / len) * 13 * d; r.z += (dz / len) * 13 * d; r.y += 3.5 * d;
        if (r.t <= 0) { r.mode = 'circle'; r.ang = Math.atan2(r.z - CZ, r.x - CX); r.radius = Math.max(10, Math.min(19, Math.hypot(dx, dz))); }
      }
    }
    this.updateRavens();
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    this.stepRavens(d, this.game.time);
    if (this.basketDirty) this.updateBaskets();
    if (dx * dx + dz * dz < 14400) for (const c of this.peds) c.update(d);
    const p = this.game.player.position;
    const playerNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 121;
    if (!this.running) {
      if (this.open() && !this.game.player.vehicle && !this.game.dead && playerNear) {
        (this.game as any).interact?.offer({
          id: 'peak-picnic-robbers', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 3,
          label: `Guard the picnic - ${PAY.petty} dollars`, act: () => this.start(),
        });
        this.setHud(`${keyHintCap()} at the table - ravens 11:00-17:00`);
      } else this.setHud('');
      if (this.open()) this.game.frameBlips.push(this.blip);
      return;
    }
    this.step(d);
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, baskets: this.presentCount(), covered: this.covered, steals: this.steals, shooCd: +this.shooCd.toFixed(2), diving: this.ravens.filter((r) => r.mode === 'dive').length, open: this.open(), timeLeft: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.arrow?.remove();
    this.ringH?.remove();
    this.basketBatch?.dispose();
    this.ravenBatch?.dispose();
    this.hud?.remove();
    delete (this.game as any).peakPicnicRobbers;
  }
}
