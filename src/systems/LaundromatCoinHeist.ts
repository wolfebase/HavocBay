import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 300, CZ = -180;  // park (suburbs), 55 x 55 m around 287,-205 - was inside a car park at 205,-123
const RUN_S = 240;
const HOLD_S = 1.5;
const BUZZ_EVERY = 25;
const BUZZ_LEN = 3;
const HOLD_COST = 10;
const CATCH_COST = 10;
const NEAR = 350;
const ROW_DX = [-5.25, -1.75, 1.75, 5.25]; // 4 rows under a 14 m shop front

interface Row { x: number; z: number; coinX: number; coinZ: number }

export class LaundromatCoinHeist implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private rows: Row[] = [];
  private coinBoxes: THREE.Mesh[] = [];
  private coinMats: THREE.MeshStandardMaterial[] = [];
  private bodyGeo: THREE.BufferGeometry | null = null;
  private detailGeo: THREE.BufferGeometry | null = null;
  private wallGeo: THREE.BufferGeometry | null = null;
  private blip: Blip = { x: CX, z: CZ + 6, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ped: CharacterModel | null = null;
  private pedRow = 0;
  private pedPause = 0;
  private pedMoving = false;
  private pedAnim = '';
  private running = false;
  private idx = 0;
  private timeLeft = 0;
  private buzzTimer = BUZZ_EVERY;
  private buzzing = 0;
  private catchCd = 0;
  private rowTimer = 60;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).laundromatCoinHeist = this;
    this.group.name = 'laundromat-coin-heist';
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ + 6, scale: 2.4, color: 0xffd23f, owner: this.group });
    for (let i = 0; i < 4; i++) this.rows.push({ x: CX + ROW_DX[i], z: CZ - 2, coinX: CX + ROW_DX[i], coinZ: CZ + 0.8 });
    this.buildKit();
    props.add(this.group, 'sign', { x: CX, y: 2.1, z: CZ - 4.4, text: 'TIDE & SPIN', color: 0x2f7a8a }); // painted sign, no neon
    props.add(this.group, 'lamp', { x: CX - 9, z: CZ + 2, color: 0x2f7a8a });
    props.add(this.group, 'bench', { x: CX + 9, z: CZ + 2, rotY: Math.PI, color: 0x2f8f5b });
    this.buildPed();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.end(false, 'You went down mid-heist'); });
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 8 && h < 20;
  }

  private buildKit(): void {
    const bodies: THREE.BufferGeometry[] = [];
    const details: THREE.BufferGeometry[] = [];
    const wallParts: THREE.BufferGeometry[] = [];
    const put = (arr: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (yaw) g.rotateY(yaw);
      g.translate(x, y, z);
      arr.push(g);
    };
    // Shop front 14 m long in pale plaster, with an awning over the washer rows.
    put(wallParts, 14, 3.0, 0.2, CX, 1.5, CZ - 4.6);
    put(wallParts, 14, 0.9, 0.25, CX, 2.35, CZ - 4.5);
    put(wallParts, 14.4, 0.16, 3.2, CX, 2.7, CZ - 3.1); // awning
    for (const dx of [-6.5, 0, 6.5]) put(details, 0.18, 2.7, 0.18, CX + dx, 1.35, CZ + 1.1);
    // Two washers per row + a folding table between rows.
    for (const r of this.rows) {
      for (const k of [-0.75, 0.75]) {
        const wx = r.x + k;
        put(bodies, 1.3, 1.5, 0.95, wx, 0.75, r.z);
        put(details, 0.85, 0.85, 0.08, wx, 0.95, r.z + 0.5);
        put(details, 0.5, 0.3, 0.1, wx, 1.55, r.z + 0.5);
        put(details, 0.9, 0.06, 0.9, wx, 1.53, r.z);
      }
    }
    for (let i = 0; i < 2; i++) {
      const tx = CX - 3.5 + i * 7;
      put(details, 2.4, 0.07, 0.9, tx, 0.85, CZ + 2.4);
      put(details, 0.07, 0.85, 0.07, tx - 1.1, 0.43, CZ + 2.0);
      put(details, 0.07, 0.85, 0.07, tx + 1.1, 0.43, CZ + 2.0);
      put(details, 0.07, 0.85, 0.07, tx - 1.1, 0.43, CZ + 2.8);
      put(details, 0.07, 0.85, 0.07, tx + 1.1, 0.43, CZ + 2.8);
    }
    const mergeInto = (parts: THREE.BufferGeometry[], mat: THREE.Material): void => {
      const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
      parts.forEach((p) => p.dispose());
      if (!merged) return;
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
      if (mat === (this.bodyMat)) this.bodyGeo = merged; else this.detailGeo = merged;
    };
    this.bodyMat = mats.std({ color: 0xdfe8ea, roughness: 0.4, metalness: 0.45 });
    mergeInto(bodies, this.bodyMat);
    mergeInto(details, mats.std({ color: 0x2e6a75, roughness: 0.55, metalness: 0.5 }));
    const wallMerged = mergeGeometries(wallParts.map((p) => p.toNonIndexed()), false);
    wallParts.forEach((p) => p.dispose());
    if (wallMerged) {
      const mesh = new THREE.Mesh(wallMerged, mats.std({ color: 0xe8ddc8, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
      this.wallGeo = wallMerged;
    }
    // One coin-box mesh per row; unique materials so the active one can glow.
    for (const r of this.rows) {
      const mat = mats.unique({ color: 0xc9a227, roughness: 0.35, metalness: 0.8, emissive: 0x442200, emissiveIntensity: 0.3 });
      this.coinMats.push(mat);
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.55, 0.45), mat);
      box.position.set(r.coinX, 0.95, r.coinZ);
      box.castShadow = false;
      this.group.add(box);
      this.coinBoxes.push(box);
    }
  }
  private bodyMat: THREE.Material | null = null;

  private buildPed(): void {
    const m = new CharacterModel(MODELS.woman);
    m.applyLook(randomLook('casual', true, () => 0.31));
    m.object.position.set(this.rows[0].coinX, 0, this.rows[0].coinZ + 1.2);
    m.object.visible = false;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.ped = m;
  }

  private start(): void {
    if (this.running) return;
    if (!this.inHours()) { this.game.hud.toast('TIDE & SPIN', 'Coin heist only 08:00-20:00'); return; }
    this.running = true;
    this.idx = 0;
    this.timeLeft = RUN_S;
    this.buzzTimer = BUZZ_EVERY;
    this.buzzing = 0;
    this.catchCd = 0;
    this.rowTimer = 60;
    this.pedRow = 0;
    this.pedPause = 0;
    this.pedMoving = false;
    if (this.ped) {
      this.ped.object.visible = true;
      this.ped.object.position.set(this.rows[0].coinX, 0, this.rows[0].coinZ + 1.2);
      this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
    }
    this.coinBoxes.forEach((b, i) => { b.visible = true; this.coinMats[i].emissiveIntensity = i === 0 ? 1.6 : 0.3; });
    this.game.bus.emit('mission', { kind: 'start', id: 'laundromat-coin-heist', text: 'Strip 4 coin boxes in 4 minutes' });
    this.game.bus.emit('crime', { kind: 'laundromat-coin-heist', heat: 60, position: this.game.player.position.clone() });
    this.game.hud.toast('COIN HEIST', '4 coin boxes, 4 minutes - beat the washer buzz');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private strip(): void {
    if (!this.running || this.disposed) return;
    const r = this.rows[this.idx];
    if (!r) return;
    const p = this.game.player.position;
    if (this.game.player.vehicle || (p.x - r.coinX) ** 2 + (p.z - r.coinZ) ** 2 > 16) return;
    if (this.buzzing > 0) {
      this.timeLeft = Math.max(0, this.timeLeft - HOLD_COST);
      this.game.hud.toast('STRIPPED MID-BUZZ', `-10 s - the cycle gave you away`);
    }
    const wanted = this.game.wanted?.level ?? 0;
    const pay = wanted > 0 ? Math.floor(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'laundromat coin box' });
    this.game.hud.toast(`COIN BOX ${this.idx + 1}/4`, `+${pay} dollars${wanted > 0 ? ' - wanted bonus +25%' : ''}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45 });
    this.coinBoxes[this.idx].visible = false;
    this.idx++;
    this.coinMats.forEach((m, i) => { m.emissiveIntensity = i === this.idx ? 1.6 : 0.3; });
    if (this.idx >= this.rows.length) { this.end(true, ''); return; }
    if (this.timeLeft <= 0) this.end(false, 'Time up - the till stays empty');
  }

  private caught(): void {
    if (this.catchCd > 0) return;
    this.catchCd = 8;
    this.timeLeft = Math.max(0, this.timeLeft - CATCH_COST);
    this.game.wanted?.addHeat?.(40);
    this.game.hud.toast('ATTENDANT SPOTTED YOU', '-10 s and +0.4 star heat - move!');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    if (this.timeLeft <= 0) this.end(false, 'Caught by the attendant - time up');
  }

  private end(ok: boolean, why: string): void {
    if (!this.running) return;
    this.running = false;
    this.buzzing = 0;
    if (this.ped) this.ped.object.visible = false;
    this.coinBoxes.forEach((b) => { b.visible = true; });
    this.coinMats.forEach((m) => { m.emissiveIntensity = 0.3; });
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'laundromat-coin-heist' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'laundromat coin heist' });
      this.game.hud.toast('COIN HEIST DONE', `All 4 boxes - +${PAY.gig} dollars gig payout`);
    } else {
      this.game.hud.toast('COIN HEIST FAILED', why || 'Run over');
    }
    this.setHud('');
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.running; }

  update(dt: number): void {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!this.running) {
      if (this.ped) this.ped.object.visible = false;
      this.ring.set(CX, 0.06, CZ + 6, 2.4 + Math.sin(this.game.time * 2) * 0.2);
      this.ring.setColor(this.inHours() ? 0xffd23f : 0x888888);
      this.ring.setVisible(true);
      if (onFoot && this.inHours()) {
        (this.game as any).interact?.offer({
          id: 'laundromat-coin-heist-start', x: CX, y: 1, z: CZ + 6, r: 5, priority: 8,
          label: 'Start coin-box heist - 4 boxes in 4 minutes',
          act: () => this.start(),
        });
        this.setHud('COIN HEIST - 08:00-20:00 - start at the washer rows');
      } else {
        this.setHud(this.inHours() ? '' : 'COIN HEIST - 08:00-20:00 only');
      }
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.end(false, 'Time up - 4 boxes in 4 minutes'); return; }
    if (this.catchCd > 0) this.catchCd -= dt;
    // Washer cycle buzz every 25 s.
    this.buzzTimer -= dt;
    if (this.buzzTimer <= 0) {
      this.buzzTimer = BUZZ_EVERY;
      this.buzzing = BUZZ_LEN;
      this.game.hud.toast('WASHER CYCLE BUZZ', 'Machines just cycled - a strip now costs 10 s');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
    }
    if (this.buzzing > 0) this.buzzing -= dt;
    // Attendant folds one row per minute, drifting between rows.
    this.rowTimer -= dt;
    if (this.rowTimer <= 0) { this.rowTimer = 60; this.pedRow = (this.pedRow + 1) % this.rows.length; this.pedPause = 0; }
    const ped = this.ped;
    if (ped) {
      const target = this.rows[this.pedRow];
      const dx = target.coinX - ped.object.position.x;
      const dz = (target.coinZ + 1.2) - ped.object.position.z;
      const d2 = dx * dx + dz * dz;
      ped.object.visible = true;
      if (d2 < 0.09) {
        this.pedMoving = false;
        if (this.pedPause < 4) {
          this.pedPause += dt;
          if (this.pedAnim !== 'idle') { this.pedAnim = 'idle'; ped.whenReady.then(() => ped.play('idle', 0.1)).catch(() => {}); }
        } else {
          this.rowTimer = Math.min(this.rowTimer, 1);
        }
      } else if (!this.pedMoving) {
        this.pedMoving = true;
        if (this.pedAnim !== 'walk') { this.pedAnim = 'walk'; ped.whenReady.then(() => ped.play('walk', 0.1)).catch(() => {}); }
      }
      if (this.pedMoving) {
        const d = Math.sqrt(d2);
        const sp = Math.min(1.6 * dt, d);
        ped.object.position.x += (dx / d) * sp;
        ped.object.position.z += (dz / d) * sp;
        ped.object.rotation.y = Math.atan2(dx, dz);
      }
      ped.update(dt);
      const pp = this.game.player.position;
      if (pp.x - ped.object.position.x < 3 && pp.x - ped.object.position.x > -3 &&
          pp.z - ped.object.position.z < 3 && pp.z - ped.object.position.z > -3 &&
          Math.hypot(pp.x - ped.object.position.x, pp.z - ped.object.position.z) < 3) this.caught();
    }
    const cur = this.rows[this.idx];
    if (!cur) return;
    this.blip.x = cur.coinX; this.blip.z = cur.coinZ;
    this.game.frameBlips.push(this.blip);
    this.ring.set(cur.coinX, 0.06, cur.coinZ, 2.2 + (this.buzzing > 0 ? 0.35 : 0));
    this.ring.setColor(this.buzzing > 0 ? 0xff4444 : 0xffd23f);
    this.ring.setVisible(true);
    const left = Math.max(0, Math.ceil(this.timeLeft));
    this.setHud(`COIN HEIST ${this.idx + 1}/4 - ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left${this.buzzing > 0 ? ' - BUZZING!' : ''}`);
    if (onFoot) {
      (this.game as any).interact?.offer({
        id: 'laundromat-coin-heist-strip', x: cur.coinX, y: 1, z: cur.coinZ, r: 4, priority: 9, hold: HOLD_S,
        label: `Strip coin box ${this.idx + 1} - +${PAY.petty} dollars`,
        act: () => this.strip(),
      });
    }
  }

  debug(): Record<string, unknown> {
    return {
      active: this.running,
      visible: this.group.visible,
      idx: this.idx,
      timeLeft: Math.round(this.timeLeft),
      inHours: this.inHours(),
      buzzing: this.buzzing > 0,
      pedRow: this.pedRow,
      rows: this.rows.length,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.bodyGeo?.dispose();
    this.detailGeo?.dispose();
    this.wallGeo?.dispose();
    this.coinBoxes.forEach((b) => b.geometry.dispose());
    this.coinMats.forEach((m) => m.dispose());
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).laundromatCoinHeist;
  }
}
