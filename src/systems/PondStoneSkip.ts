// clearing: 24
/**
 * Pond Stone Skip - skip the stone, bank the bounce.
 * Forest clearing at (196, -1222), ground y 44.0, open 10:00-17:00.
 * The fun is: bounces that count - a stone thrown flat skips across the pond,
 * each skip banks, and the angle you throw decides how many skips you get
 * before it sinks, so one flat throw can pay for the whole run.
 * A/D (or the stick) sets the throw angle, hold E at the stone rack throws.
 * Each ring hit banks PAY.petty; all 4 rings in one throw pays PAY.job,
 * and all 4 with at least 4 skips pays PAY.score too. A sunk stone costs PAY.petty.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 196, CZ = -1222;
const GY = 44.0;
const NEAR = 300;
const OPEN_H = 10, CLOSE_H = 17;
const RUN_S = 240;
const STONES = 12;
const STALL_X = 184, STALL_Z = CZ;
const LAUNCH_X = 189, LAUNCH_Z = CZ;
const POND_X = 206, POND_Z = CZ;
const POND_RX = 18, POND_RZ = 13;
const WATER_Y = GY + 0.18;
const THROW_SPEED = 18;
const THROW_ELEV = 3 * Math.PI / 180;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

export class PondStoneSkip implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private rings!: InstBatch;
  private lilies!: InstBatch;
  private splash: InstHandle | null = null;
  private aimOrb: InstHandle | null = null;
  private stone: THREE.Mesh;
  private disposed = false;
  private running = false;
  private left = 0;
  private stonesLeft = STONES;
  private angle = 0;
  private flying = false;
  private sx = 0; private sy = 0; private sz = 0;
  private svx = 0; private svy = 0; private svz = 0;
  private skips = 0;
  private hitMask = 0;
  private ringsHitTotal = 0;
  private throwRings = 0;
  private splashT = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private ringX = [196, 202, 209, 216];
  private ringR = [1.8, 2.0, 2.2, 2.4];

  constructor(private game: Game) {
    (game as any).pondStoneSkip = this;
    this.group.name = 'pond-stone-skip';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.stone = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 8), mats.std({ color: 0x8d8f94, roughness: 0.6 }));
    this.stone.scale.set(1.5, 0.55, 1.1);
    this.stone.castShadow = false;
    this.stone.visible = false;
    this.group.add(this.stone);
    this.geos.push(this.stone.geometry);
    this.splash = inst.add('ring', { x: LAUNCH_X, y: WATER_Y + 0.05, z: LAUNCH_Z, scale: 0.5, color: 0x9fe8ff, owner: this.group, visible: false });
    this.aimOrb = inst.add('orb', { x: LAUNCH_X, y: WATER_Y + 0.4, z: LAUNCH_Z, scale: 0.35, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    this.placeRings();
    this.placeLilies();
    this.updateAimOrb();
  }

  private build() {
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) { /* GY is the surveyed 44.0 */ } } catch { /* keep GY */ }
    const parts: THREE.BufferGeometry[] = [];
    const sand = new THREE.CylinderGeometry(POND_RX + 2.2, POND_RX + 2.8, 0.35, 28);
    sand.scale(1, 1, (POND_RZ + 2.2) / (POND_RX + 2.2));
    sand.translate(POND_X, GY + 0.12, POND_Z);
    parts.push(sand.toNonIndexed());
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 + 0.3;
      const rock = new THREE.DodecahedronGeometry(0.35 + (i % 3) * 0.16, 0);
      rock.translate(POND_X + Math.cos(a) * (POND_RX + 1.2), GY + 0.3, POND_Z + Math.sin(a) * (POND_RZ + 0.9));
      parts.push(rock.toNonIndexed());
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const rim = new THREE.Mesh(merged, mats.std({ color: 0xb99a68, roughness: 0.95 }));
      rim.receiveShadow = true; rim.castShadow = false; rim.matrixAutoUpdate = false; rim.updateMatrix();
      this.group.add(rim); this.geos.push(merged);
    }
    const waterGeo = new THREE.CircleGeometry(1, 36);
    waterGeo.rotateX(-Math.PI / 2);
    const water = new THREE.Mesh(waterGeo, mats.std({ color: 0x2e7f9e, roughness: 0.15, metalness: 0.15 }));
    water.scale.set(POND_RX, 1, POND_RZ);
    water.position.set(POND_X, WATER_Y, POND_Z);
    water.receiveShadow = true; water.castShadow = false;
    this.group.add(water); this.geos.push(waterGeo);
    props.add(this.group, 'stall', { x: STALL_X, y: GY, z: STALL_Z, rotY: Math.PI / 2, text: 'STONE SKIP', color: 0x2fa8a0 });
    props.add(this.group, 'lamp', { x: 190, y: GY, z: -1214, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: 182, y: GY, z: -1230, rotY: 0.9, color: 0x9fe8ff });
    props.add(this.group, 'crates', { x: 181, y: GY, z: -1216, rotY: 0.4, color: 0xc98a3a });
    props.add(this.group, 'bench', { x: 192, y: GY, z: -1211, rotY: Math.PI / 2 });
    props.add(this.group, 'cart', { x: 188, y: GY, z: -1209, rotY: -0.3, color: 0x2fa8a0 });
  }

  private placeRings() {
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1, 1, 1) });
    for (let i = 0; i < 4; i++) {
      _m.compose(_p.set(this.ringX[i], WATER_Y + 0.06, POND_Z), _q.identity(), _s.set(this.ringR[i], this.ringR[i], this.ringR[i]));
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(0xffd23f));
    }
  }

  private placeLilies() {
    this.lilies = inst.batch('disc', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(1, 1, 1) });
    const spots: [number, number][] = [[200, -1226], [212, -1218], [210, -1227], [198, -1218], [215, -1224], [203, -1216]];
    for (let i = 0; i < 6; i++) {
      _m.compose(_p.set(spots[i][0], WATER_Y + 0.05, spots[i][1]), _q.identity(), _s.set(0.9, 0.9, 0.9));
      this.lilies.setMatrixAt(i, _m);
      this.lilies.setColorAt(i, _c.setHex(0x4caf50));
    }
  }

  private updateAimOrb() {
    if (!this.aimOrb) return;
    const dx = Math.cos(this.angle), dz = Math.sin(this.angle);
    this.aimOrb.set(LAUNCH_X + dx * 6.1, WATER_Y + 0.4, LAUNCH_Z + dz * 6.1, 0.35);
  }

  private openNow() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'pond stone skip entry')) {
      this.game.hud.toast('POND SKIP', 'Entry is free this round - no cash');
    }
    this.running = true;
    this.left = RUN_S;
    this.stonesLeft = STONES;
    this.ringsHitTotal = 0;
    this.flying = false;
    this.stone.visible = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'pond-stone-skip', text: 'Stone skip: flat throws, bank the rings' });
    this.game.hud.toast('STONE SKIP', `4 minutes - hold the prompt at the rack to throw, ${PAY.petty} dollars a ring`);
    this.setHud('');
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.flying = false;
    this.stone.visible = false;
    this.setHud('');
  }

  busy() { return this.running; }

  private throwStone() {
    if (!this.running || this.flying || this.stonesLeft <= 0) return;
    this.stonesLeft--;
    const dx = Math.cos(this.angle), dz = Math.sin(this.angle);
    this.sx = LAUNCH_X + dx * 1.2; this.sy = GY + 0.55; this.sz = LAUNCH_Z + dz * 1.2;
    this.svx = dx * Math.cos(THROW_ELEV) * THROW_SPEED;
    this.svz = dz * Math.cos(THROW_ELEV) * THROW_SPEED;
    this.svy = Math.sin(THROW_ELEV) * THROW_SPEED;
    this.skips = 0; this.hitMask = 0; this.throwRings = 0;
    this.flying = true;
    this.stone.visible = true;
    this.stone.position.set(this.sx, this.sy, this.sz);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.4, position: new THREE.Vector3(this.sx, this.sy, this.sz) });
  }

  private endThrow(sunk: boolean) {
    this.flying = false;
    this.stone.visible = false;
    if (sunk) {
      takeUpTo(this.game, PAY.petty, 'sunk stone');
      this.game.hud.toast('SUNK', `Stone down - ${PAY.petty} dollars lost`);
      if (this.skips > 0) this.game.hud.toast('SKIPS', `${this.skips} skip${this.skips === 1 ? '' : 's'} before it sank`);
    } else if (this.throwRings > 0) {
      this.game.hud.toast('THROW DONE', `${this.skips} skips, ${this.throwRings} ring${this.throwRings === 1 ? '' : 's'} banked`);
    }
    if (this.skips >= 4 && this.throwRings === 4) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'perfect skip throw' });
      this.game.hud.toast('PERFECT THROW', `4 rings on ${this.skips} skips - +${PAY.score} dollars`);
    } else if (this.throwRings === 4) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'all four skip rings' });
      this.game.hud.toast('ALL FOUR RINGS', `+${PAY.job} dollars`);
    }
    if (this.stonesLeft <= 0) {
      this.game.hud.toast('OUT OF STONES', 'Run over - come back for another round');
      this.game.bus.emit('mission', { kind: this.ringsHitTotal > 0 ? 'pass' : 'fail', id: 'pond-stone-skip' });
      this.stop();
    }
  }

  private stepStone(d: number) {
    const sub = 2, h = d / sub;
    for (let k = 0; k < sub && this.flying; k++) {
      this.svy -= 9.8 * h;
      this.sx += this.svx * h; this.sy += this.svy * h; this.sz += this.svz * h;
      const overPond = ((this.sx - POND_X) / POND_RX) ** 2 + ((this.sz - POND_Z) / POND_RZ) ** 2 < 1;
      if (this.sy <= WATER_Y && this.svy < 0 && overPond) {
        const hSpeed = Math.hypot(this.svx, this.svz);
        if (Math.abs(this.svy) < 3.6 && hSpeed > 5) {
          this.sy = WATER_Y + 0.05;
          this.svy = -this.svy * 0.42 + 0.35;
          this.svx *= 0.84; this.svz *= 0.84;
          this.skips++;
          this.splashT = 0.4;
          if (this.splash) { this.splash.set(this.sx, WATER_Y + 0.06, this.sz, 1.2, 0); this.splash.setVisible(true); }
          (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.35, position: new THREE.Vector3(this.sx, WATER_Y, this.sz) });
          for (let i = 0; i < 4; i++) {
            if (!(this.hitMask & (1 << i)) && (this.sx - this.ringX[i]) ** 2 + (this.sz - POND_Z) ** 2 < (this.ringR[i] + 0.4) ** 2) {
              this.hitMask |= 1 << i; this.throwRings++; this.ringsHitTotal++;
              this.game.bus.emit('cash', { amount: PAY.petty, reason: 'skip ring' });
              this.rings.setColorAt(i, _c.setHex(0x3cdc5a));
              this.game.hud.toast(`RING ${this.throwRings}/4`, `+${PAY.petty} dollars - ${this.skips} skips`);
            }
          }
        } else {
          this.endThrow(true);
          return;
        }
      } else if (this.sy < WATER_Y - 0.1 && overPond) {
        this.endThrow(true);
        return;
      } else if (this.sy < GY + 0.3 || Math.hypot(this.sx - CX, this.sz - CZ) > 60) {
        this.endThrow(true);
        return;
      }
      this.stone.position.set(this.sx, this.sy, this.sz);
      this.stone.rotation.x += d * 9; this.stone.rotation.z += d * 5;
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    if (this.splashT > 0) {
      this.splashT -= d;
      if (this.splashT <= 0 && this.splash) this.splash.setVisible(false);
    }
    if (this.running) {
      this.left -= d;
      if (this.left <= 0) {
        this.game.bus.emit('mission', { kind: this.ringsHitTotal > 0 ? 'pass' : 'fail', id: 'pond-stone-skip' });
        this.game.hud.toast('TIME UP', `${this.ringsHitTotal} ring hits banked`);
        this.stop();
      }
    }
    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    if (interact && typeof interact.offer === 'function' && !this.game.player.vehicle && !this.game.dead) {
      if (!this.running && this.openNow() && (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 36) {
        interact.offer({ id: 'pond-stone-skip-start', x: STALL_X, y: GY + 1, z: STALL_Z, r: 4, priority: 3, label: `Start stone skip - ${PAY.petty} dollars entry`, act: () => this.start() });
      }
      if (this.running && !this.flying && this.stonesLeft > 0 && (p.x - LAUNCH_X) ** 2 + (p.z - LAUNCH_Z) ** 2 < 30) {
        interact.offer({ id: 'pond-stone-skip-throw', x: LAUNCH_X, y: GY + 1, z: LAUNCH_Z, r: 4, priority: 5, hold: 0.6, label: 'Hold to throw the stone', act: () => this.throwStone() });
      }
    }
    if (this.running) {
      const axis = this.game.input.axis('KeyA', 'KeyD');
      if (axis !== 0) {
        this.angle = Math.max(-0.45, Math.min(0.45, this.angle + axis * 1.1 * d));
        this.updateAimOrb();
      }
      if (this.flying) this.stepStone(d);
      const secs = Math.max(0, Math.ceil(this.left));
      this.setHud(`STONE SKIP ${this.ringsHitTotal} rings - ${this.stonesLeft} stones - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left - aim ${Math.round(this.angle * 57)} deg`);
    } else {
      this.setHud('');
      if (this.aimOrb) this.aimOrb.setVisible(false);
      if (this.running) { /* unreachable */ }
    }
    if (this.running && this.aimOrb) this.aimOrb.setVisible(!this.flying);
    this.game.frameBlips.push(this.blip);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.running, visible: this.group.visible, skips: this.skips, rings: this.ringsHitTotal, stones: this.stonesLeft, left: Math.max(0, Math.round(this.left)), angle: Math.round(this.angle * 100) / 100, open: this.openNow() };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.rings?.dispose();
    this.lilies?.dispose();
    this.splash?.remove();
    this.aimOrb?.remove();
    this.hud?.remove();
    delete (this.game as any).pondStoneSkip;
  }
}
