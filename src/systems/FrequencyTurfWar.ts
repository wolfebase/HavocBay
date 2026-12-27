// clearing: 24
/**
 * Frequency Turf War - jam the rival frequency.
 * Forest clearing at (-284, -902), ground y 37.0, open 16:00-23:00.
 * The fun is: turf you hold by signal - your jammer only silences a rival tower
 * while you stand in its range, so you move the jammer, watch the rival crew
 * shift, and hold all towers at once to win the turf.
 * Walk (W/S, A/D) to a tower, hold the prompt to jam it. Jammed towers stay
 * dark until a rival reaches them and relights them - a relight costs
 * PAY.petty and adds 20 heat. All 4 jammed once pays PAY.gig; all 4 held
 * at once pays PAY.score. 4 minutes.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = -284, CZ = -902;
const GY = 37.0;
const NEAR = 300;
const OPEN_H = 16, CLOSE_H = 23;
const RUN_S = 240;
const JAM_RANGE = 11;
const REPAIR_S = 3.2;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const _qId = new THREE.Quaternion();

interface Tower { x: number; z: number; gy: number; jammed: boolean; repair: number; ring: InstHandle | null; shownColor: number }
interface Rival { model: CharacterModel; x: number; z: number; yaw: number; home: number; target: number; wanderT: number; wx: number; wz: number; speed: number }

export class FrequencyTurfWar implements System {
  static anchor = { x: CX, z: -902, r: 110 };
  private group = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private disposed = false;
  private towers: Tower[] = [];
  private rivals: Rival[] = [];
  private poles!: InstBatch;
  private beacons!: InstBatch;
  private jammer: THREE.Group = new THREE.Group();
  private jamOrb: InstHandle | null = null;
  private jammerMat!: THREE.MeshStandardMaterial;
  private running = false;
  private left = 0;
  private distinctMask = 0;
  private gigPaid = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#22e6ff', size: 8 };
  private claimed = new Float32Array(4);

  constructor(private game: Game) {
    (game as any).frequencyTurfWar = this;
    this.group.name = 'frequency-turf-war';
    this.game.gfx.scene.add(this.group);
    const offs: [number, number][] = [[-14, 0], [14, 0], [0, -14], [0, 14]];
    for (const [ox, oz] of offs) {
      let gy = GY;
      try { const h = this.game.city.heightAt(CX + ox, CZ + oz); if (Number.isFinite(h)) gy = h; } catch { /* surveyed GY */ }
      this.towers.push({ x: CX + ox, z: CZ + oz, gy, jammed: false, repair: 0, ring: null, shownColor: -1 });
    }
    this.build();
    this.placeTowers();
    this.buildJammer();
    this.spawnRivals();
    this.jamOrb = inst.add('orb', { x: CX, y: GY + 1.2, z: CZ, scale: 0.4, color: 0x22e6ff, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#7deeff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private ground(x: number, z: number): number {
    try { const h = this.game.city.heightAt(x, z); if (Number.isFinite(h)) return h; } catch { /* surveyed */ }
    return GY;
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    for (const t of this.towers) {
      const pad = new THREE.CylinderGeometry(2.4, 2.7, 0.35, 20);
      pad.translate(t.x, t.gy + 0.1, t.z);
      parts.push(pad.toNonIndexed());
    }
    const mid = new THREE.CylinderGeometry(5.5, 6, 0.3, 24);
    mid.translate(CX, this.ground(CX, CZ) + 0.08, CZ);
    parts.push(mid.toNonIndexed());
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ color: 0x4a4f45, roughness: 0.95 }));
      mesh.receiveShadow = true; mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh); this.geos.push(merged);
    }
    const gy = this.ground(CX, CZ);
    props.add(this.group, 'stall', { x: CX, y: gy, z: CZ + 1, rotY: Math.PI, text: 'JAMMER\nSQUAD', color: 0x22a8c8 });
    props.add(this.group, 'neon', { x: CX, y: gy + 4.4, z: CZ - 0.6, text: 'FREQ WAR', color: 0x22e6ff });
    props.add(this.group, 'lamp', { x: CX - 5, y: this.ground(CX - 5, CZ - 5), z: CZ - 5, color: 0x7deeff });
    props.add(this.group, 'floodlight', { x: CX + 6, y: this.ground(CX + 6, CZ + 6), z: CZ + 6, rotY: 2.4, color: 0x22e6ff });
    props.add(this.group, 'crates', { x: CX + 5.5, y: gy, z: CZ - 3.5, rotY: 0.4, color: 0x22a8c8 });
    props.add(this.group, 'barrels', { x: CX - 5.5, y: gy, z: CZ + 3.5, rotY: -0.3, color: 0x2f8f5b });
  }

  private placeTowers() {
    this.poles = inst.batch('pole', 4, { owner: this.group, color: 0x5a6a72 });
    this.beacons = inst.batch('orb', 4, { owner: this.group, color: 0xff3355 });
    for (let i = 0; i < 4; i++) {
      const t = this.towers[i];
      _m.compose(_p.set(t.x, t.gy + 0.2, t.z), _qId, _s.set(0.9, 9, 0.9));
      this.poles.setMatrixAt(i, _m);
      this.poles.setColorAt(i, _c.setHex(0x5a6a72));
      _m.compose(_p.set(t.x, t.gy + 9.9, t.z), _qId, _s.set(0.55, 0.55, 0.55));
      this.beacons.setMatrixAt(i, _m);
      this.beacons.setColorAt(i, _c.setHex(0xff3355));
      t.ring = inst.add('ring', { x: t.x, y: t.gy + 0.06, z: t.z, scale: JAM_RANGE, color: 0xff3355, owner: this.group });
    }
  }

  private buildJammer() {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(0.55, 0.9, 0.4);
    body.translate(0, 0.95, 0);
    parts.push(body.toNonIndexed());
    for (const [lx, lz] of [[-0.3, 0], [0.3, 0], [0, -0.3]] as [number, number][]) {
      const leg = new THREE.BoxGeometry(0.09, 0.7, 0.09);
      leg.translate(lx, 0.35, lz);
      parts.push(leg.toNonIndexed());
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    this.jammer.name = 'freq-jammer';
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ color: 0x2c343c, roughness: 0.5, metalness: 0.6 }));
      mesh.castShadow = false; mesh.receiveShadow = false;
      this.jammer.add(mesh); this.geos.push(merged);
    }
    this.jammerMat = mats.unique({ color: 0x22e6ff, emissive: 0x22e6ff, emissiveIntensity: 1.4, roughness: 0.3 });
    this.myMats.push(this.jammerMat);
    const dishGeo = new THREE.CylinderGeometry(0.55, 0.55, 0.08, 16);
    const dish = new THREE.Mesh(dishGeo, this.jammerMat);
    dish.position.set(0, 1.65, 0); dish.rotation.x = Math.PI / 3.2;
    dish.castShadow = false;
    this.jammer.add(dish); this.geos.push(dishGeo);
    this.jammer.visible = false;
    this.group.add(this.jammer);
  }

  private spawnRivals() {
    for (let i = 0; i < 4; i++) {
      const t = this.towers[i];
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('gang', i % 2 === 1, () => 0.2 + i * 0.17));
      m.object.position.set(t.x + 2, t.gy, t.z + 2);
      m.object.rotation.y = Math.atan2(t.x - (t.x + 2), t.z - (t.z + 2));
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.rivals.push({ model: m, x: t.x + 2, z: t.z + 2, yaw: 0, home: i, target: -1, wanderT: 1 + i, wx: t.x + 2, wz: t.z + 2, speed: 0 });
    }
  }

  private openNow(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'frequency turf entry')) {
      this.game.hud.toast('FREQUENCY WAR', `Entry costs ${PAY.petty} dollars - starting anyway`);
    }
    this.running = true;
    this.left = RUN_S;
    this.distinctMask = 0;
    this.gigPaid = false;
    for (const t of this.towers) { t.jammed = false; t.repair = 0; }
    this.refreshTowerVisuals(true);
    for (let i = 0; i < this.rivals.length; i++) {
      const r = this.rivals[i], t = this.towers[r.home];
      r.x = t.x + 2; r.z = t.z + 2; r.target = -1; r.wx = r.x; r.wz = r.z;
    }
    this.jammer.visible = true;
    if (this.jamOrb) this.jamOrb.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'frequency-turf-war', text: 'Jam all 4 rival towers' });
    this.game.hud.toast('FREQUENCY WAR', `4 minutes - jam a tower, then the next before rivals relight it`);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.jammer.visible = false;
    if (this.jamOrb) this.jamOrb.setVisible(false);
    for (const t of this.towers) { t.jammed = false; t.repair = 0; }
    this.refreshTowerVisuals(true);
    this.setHud('');
  }

  busy() { return this.running; }

  private jamTower(i: number) {
    if (!this.running || this.disposed) return;
    const t = this.towers[i];
    if (t.jammed) return;
    t.jammed = true; t.repair = 0;
    this.distinctMask |= 1 << i;
    this.refreshTowerVisuals(false);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(t.x, t.gy + 2, t.z) });
    if ((this.distinctMask & 0b1111) === 0b1111 && !this.gigPaid) {
      this.gigPaid = true;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'all four towers jammed' });
      this.game.hud.toast('ALL FOUR JAMMED', `+${PAY.gig} dollars - now hold them all at once`);
    }
    if (this.towers.every((v) => v.jammed)) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'all four towers held at once' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'frequency-turf-war' });
      this.game.hud.toast('TURF TAKEN', `All 4 held at once - +${PAY.score} dollars`);
      this.stop();
      return;
    }
    const n = this.towers.filter((v) => v.jammed).length;
    this.game.hud.toast(`TOWER ${i + 1} JAMMED`, `${n} of 4 dark - move to the next one`);
  }

  private relight(t: Tower) {
    t.jammed = false; t.repair = 0;
    this.refreshTowerVisuals(false);
    const lost = takeUpTo(this.game, PAY.petty, 'tower relit by rival');
    try { this.game.wanted.addHeat(20); } catch { /* wanted optional */ }
    this.game.hud.toast('TOWER RELIT', lost > 0 ? `Rivals restored it - ${lost} dollars lost, heat up` : 'Rivals restored it - heat up');
  }

  private refreshTowerVisuals(force: boolean) {
    for (let i = 0; i < 4; i++) {
      const t = this.towers[i];
      const col = t.jammed ? 0x22e6ff : 0xff3355;
      if (force || col !== t.shownColor) {
        t.shownColor = col;
        this.beacons.setColorAt(i, _c.setHex(col));
        t.ring?.setColor(col);
      }
    }
  }

  private stepRivals(d: number) {
    this.claimed.fill(0);
    for (const r of this.rivals) {
      const t = this.towers[r.home];
      // Claim the nearest jammed tower nobody else is already fixing.
      if (r.target < 0) {
        let best = -1, bestD = Infinity;
        for (let i = 0; i < 4; i++) {
          if (!this.towers[i].jammed || this.claimed[i]) continue;
          const dx = this.towers[i].x - r.x, dz = this.towers[i].z - r.z, d2 = dx * dx + dz * dz;
          if (d2 < bestD) { bestD = d2; best = i; }
        }
        if (best >= 0) { r.target = best; this.claimed[best] = 1; }
      }
      let gx = r.wx, gz = r.wz, speed = 0;
      if (r.target >= 0) {
        const tt = this.towers[r.target];
        if (!tt.jammed) { r.target = -1; }
        else {
          gx = tt.x; gz = tt.z; speed = 3.4;
          if ((tt.x - r.x) ** 2 + (tt.z - r.z) ** 2 < 2.4 * 2.4) {
            tt.repair += d;
            if (tt.repair >= REPAIR_S) { this.relight(tt); r.target = -1; }
            speed = 0;
          } else tt.repair = Math.max(0, tt.repair - d * 0.5);
        }
      }
      if (r.target < 0) {
        // Idle: drift around the home tower, always facing it.
        r.wanderT -= d;
        if (r.wanderT <= 0) {
          r.wanderT = 2.5 + Math.random() * 2.5;
          const a = Math.random() * Math.PI * 2;
          r.wx = t.x + Math.cos(a) * 3; r.wz = t.z + Math.sin(a) * 3;
        }
        speed = 1.2;
        gx = r.wx; gz = r.wz;
      }
      const dx = gx - r.x, dz = gz - r.z, dist = Math.hypot(dx, dz);
      if (dist > 0.15) {
        const step = Math.min(dist, speed * d);
        r.x += (dx / dist) * step; r.z += (dz / dist) * step;
        r.yaw = Math.atan2(dx, dz);
      } else if (r.target < 0) {
        r.yaw = Math.atan2(t.x - r.x, t.z - r.z);
      }
      r.speed = dist > 0.15 ? speed : 0;
      r.model.object.position.set(r.x, this.ground(r.x, r.z), r.z);
      r.model.object.rotation.y = r.yaw;
      if (r.target < 0 && dist <= 0.15) r.model.locomote(0);
      else r.model.locomote(r.speed);
      r.model.update(d);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    if (interact && typeof interact.offer === 'function' && !this.game.player.vehicle && !this.game.dead) {
      if (!this.running && this.openNow() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        interact.offer({ id: 'frequency-turf-war-start', x: CX, y: GY + 1, z: CZ + 1, r: 4, priority: 3, label: `Start frequency war - ${PAY.petty} dollars entry`, act: () => this.start() });
      }
      if (this.running) {
        let best = -1, bestD = Infinity;
        for (let i = 0; i < 4; i++) {
          const t = this.towers[i];
          if (t.jammed) continue;
          const dd = (p.x - t.x) ** 2 + (p.z - t.z) ** 2;
          if (dd < JAM_RANGE * JAM_RANGE && dd < bestD) { bestD = dd; best = i; }
        }
        if (best >= 0) {
          const t = this.towers[best];
          interact.offer({ id: `frequency-turf-war-jam-${best}`, x: t.x, y: t.gy + 1, z: t.z, r: JAM_RANGE, priority: 7, hold: 1.2, label: `Hold to jam tower ${best + 1}`, act: () => this.jamTower(best) });
        }
      }
    }
    if (this.running) {
      this.left -= d;
      if (this.left <= 0) {
        const ok = this.distinctMask !== 0;
        this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'frequency-turf-war' });
        this.game.hud.toast('TIME UP', ok ? 'War over - come back for another round' : 'No towers jammed - try again');
        this.stop();
      } else {
        this.stepRivals(d);
        this.jammer.position.set(p.x + Math.sin(this.game.player.facing) * 0.8, this.ground(p.x, p.z), p.z + Math.cos(this.game.player.facing) * 0.8);
        this.jammer.rotation.y = this.game.player.facing;
        this.jammerMat.emissiveIntensity = 1.2 + Math.sin(this.game.time * 6) * 0.5;
        if (this.jamOrb) {
          const secs = Math.max(0, Math.ceil(this.left));
          const n = this.towers.filter((v) => v.jammed).length;
          this.setHud(`FREQUENCY WAR - ${n} of 4 jammed - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left - hold the prompt at a tower`);
        }
      }
    } else {
      this.setHud(!this.running && this.openNow() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36 ? 'Frequency war open - 16:00 to 23:00' : '');
    }
    this.game.frameBlips.push(this.blip);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      jammed: this.towers.filter((t) => t.jammed).length, distinct: this.distinctMask,
      left: Math.max(0, Math.round(this.left)), open: this.openNow(), rivals: this.rivals.length,
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.running = false;
    this.poles?.dispose(); this.poles = undefined as unknown as InstBatch;
    this.beacons?.dispose(); this.beacons = undefined as unknown as InstBatch;
    for (const t of this.towers) t.ring?.remove();
    this.towers.length = 0;
    this.jamOrb?.remove(); this.jamOrb = null;
    for (const r of this.rivals) this.group.remove(r.model.object);
    this.rivals.length = 0;
    while (this.group.children.length) this.group.remove(this.group.children[0]);
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    for (const m of this.myMats) m.dispose();
    this.myMats.length = 0;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).frequencyTurfWar;
  }
}
