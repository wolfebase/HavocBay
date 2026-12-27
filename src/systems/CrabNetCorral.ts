import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 1060, CZ = 580; // flat beach, ground about -0.3; sea is south (+z, water from z ~594)
const NEAR = 300;
const RUN_TIME = 300;
const CRABS = 12;
const GOAL = 4;
const OPEN_H = 9, CLOSE_H = 18;
const NET_R = 4.5;

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
const _c = new THREE.Color();

interface Crab { x: number; z: number; yaw: number; phase: number; wander: number; insideT: number; caught: boolean; burstT: number; bx: number; bz: number }

export class CrabNetCorral implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private crabs: Crab[] = [];
  private bodies!: InstBatch;
  private claws!: InstBatch;
  private netRing: ReturnType<typeof inst.add> | null = null;
  private shadow: ReturnType<typeof inst.add> | null = null;
  private startRing: ReturnType<typeof inst.add> | null = null;
  private netGeo: THREE.BufferGeometry | null = null;
  private running = false;
  private left = RUN_TIME;
  private caught = 0;
  private checkAcc = 0;
  private scatterCd = 0;
  private surfCd = 0;
  private waterZ = 592;
  private stallX = CX - 2;
  private stallZ = 572;
  private netX = CX + 4;
  private netZ = CZ;
  private northZ = 566;
  private shadowX = CX;
  private shadowZ = CZ;
  private shadowOn = false;
  private shadowStrength = 1;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff7a3a', size: 9 };

  constructor(private game: Game) {
    (game as any).crabNetCorral = this;
    this.group.name = 'crab-net-corral';
    this.game.gfx.scene.add(this.group);
    this.findShore();
    this.buildNet();
    this.buildDressing();
    this.resetCrabs();
    this.bodies = inst.batch('box', CRABS, { owner: this.group, color: 0xe86a2e });
    this.claws = inst.batch('box', CRABS * 2, { owner: this.group, color: 0xc44a1e });
    this.netRing = inst.add('ring', { x: this.netX, y: this.ground(this.netX, this.netZ) + 0.08, z: this.netZ, scale: NET_R, color: 0xffd23f, owner: this.group });
    this.shadow = inst.add('shadow', { x: CX, y: this.ground(CX, CZ) + 0.06, z: CZ, scale: 1.4, color: 0x000000, owner: this.group });
    this.shadow.setVisible(false);
    this.startRing = inst.add('ring', { x: this.stallX, y: this.ground(this.stallX, this.stallZ) + 0.08, z: this.stallZ, scale: 2.2, color: 0xff7a3a, owner: this.group });
    this.blip.x = this.stallX; this.blip.z = this.stallZ;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { /* hud optional */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return -0.3;
  }

  private isWater(x: number, z: number): boolean {
    try { return this.game.city.isWater(x, z); } catch { return false; }
  }

  private findShore() {
    // Fixed dry band probed with tools/near.mjs: ground -0.1..-0.5 at z 560-592,
    // water from z ~594. Keep stall, net (radius 4.5) and every prop at z 560-590.
    this.waterZ = 592; // last dry row; crabs clamp to waterZ - 0.4
    this.stallX = CX - 2; // 1058
    this.stallZ = 572;
    this.netX = CX + 4; // 1064
    this.netZ = 580;
    this.northZ = 566;
    // Safety only: if the landscape ever reports water here, step north to dry sand.
    while (this.netZ > 561 && (this.isWater(this.netX, this.netZ) || this.isWater(this.netX, this.netZ + NET_R))) this.netZ -= 1;
    while (this.stallZ > 560 && this.isWater(this.stallX, this.stallZ)) this.stallZ -= 1;
    this.northZ = Math.max(560, Math.min(this.northZ, this.netZ - 12, this.stallZ - 4));
  }

  private buildNet() {
    const parts: THREE.BufferGeometry[] = [];
    const N = 12;
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2;
      const x = this.netX + Math.cos(a) * NET_R, z = this.netZ + Math.sin(a) * NET_R;
      const gy = this.ground(x, z);
      const post = new THREE.BoxGeometry(0.14, 0.95, 0.14).toNonIndexed();
      post.translate(x, gy + 0.47, z);
      parts.push(post);
      const a2 = ((i + 1) / N) * Math.PI * 2;
      const x2 = this.netX + Math.cos(a2) * NET_R, z2 = this.netZ + Math.sin(a2) * NET_R;
      for (const h of [0.45, 0.88]) {
        const len = Math.hypot(x2 - x, z2 - z);
        const rope = new THREE.BoxGeometry(len, 0.05, 0.05).toNonIndexed();
        rope.rotateY(-Math.atan2(z2 - z, x2 - x));
        rope.translate((x + x2) / 2, this.ground((x + x2) / 2, (z + z2) / 2) + h, (z + z2) / 2);
        parts.push(rope);
      }
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.netGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0xd8cfb8, roughness: 0.9 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildDressing() {
    const sy = this.ground(this.stallX, this.stallZ);
    props.add(this.group, 'stall', { x: this.stallX, z: this.stallZ, rotY: 0.12, text: 'CRAB CORRAL', color: 0xff7a3a });
    props.add(this.group, 'lamp', { x: this.stallX + 3.4, z: this.stallZ - 1.4, rotY: 0.4 });
    props.add(this.group, 'neon', { x: this.stallX + 1.2, y: sy + 4.2, z: this.stallZ - 1.8, text: 'CRABS', color: 0xff7a3a });
    props.add(this.group, 'crates', { x: this.stallX - 3.8, z: this.stallZ + 1.6, rotY: -0.3, color: 0xb98a4a });
    props.add(this.group, 'barrels', { x: this.stallX + 3.9, z: this.stallZ + 1.9, rotY: 0.2, color: 0x3f7a4a });
    props.add(this.group, 'cart', { x: this.netX - 6.5, z: this.netZ - 1.5, rotY: 0.5, color: 0xff7a3a });
  }

  private resetCrabs() {
    this.crabs.length = 0;
    for (let i = 0; i < CRABS; i++) {
      this.crabs.push({
        x: CX - 12 + ((i * 5.3) % 24), z: this.northZ + 4 + ((i * 3.1) % 12),
        yaw: (i % 6) - 2.5, phase: i * 0.9, wander: i * 1.7,
        insideT: 0, caught: false, burstT: 0, bx: 0, bz: 0,
      });
    }
    this.caught = 0;
  }

  start() {
    if (this.running || this.disposed) return;
    const h = this.game.gfx.timeOfDay;
    if (h < OPEN_H || h >= CLOSE_H) { this.game.hud.toast('CRABS CLOSED', `Corral runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (this.game.player.vehicle || this.game.dead) return;
    this.running = true;
    this.left = RUN_TIME;
    this.checkAcc = 0; this.scatterCd = 0; this.surfCd = 0;
    this.resetCrabs();
    this.game.bus.emit('mission', { kind: 'start', id: 'crab-net-corral', text: 'Herd 4 crabs into the net ring with your shadow' });
    this.game.hud.toast('CRAB CORRAL', 'Walk your shadow at the crabs - they bolt sideways. Keep your feet out of the bunch.');
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
  }

  busy(): boolean { return this.running; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private endRun(ok: boolean) {
    this.running = false;
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'crab corral' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'crab-net-corral' });
      this.game.hud.toast('NET FULL', `4 crabs corralled - +${PAY.gig} dollars`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position }); } catch { /* sound optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crab-net-corral' });
      this.game.hud.toast('CORRAL OVER', 'The tide keeps the rest');
    }
  }

  private weatherShadow(): number {
    try {
      const w = (this.game as any).weather as { cur?: { overcast?: number; rain?: number; storm?: number } } | undefined;
      if (!w?.cur) return 1;
      return Math.max(0.15, 1 - (w.cur.overcast ?? 0) * 0.75 - (w.cur.rain ?? 0) * 0.45 - (w.cur.storm ?? 0) * 0.3);
    } catch { return 1; }
  }

  private updateShadow() {
    const sd = this.game.gfx.sunDir;
    const elev = sd.y;
    this.shadowOn = elev > 0.08;
    this.shadowStrength = this.weatherShadow() * (this.shadowOn ? 1 : 0);
    if (!this.shadowOn || !this.shadow) return;
    const p = this.game.player.position;
    let ox = (-sd.x / elev) * 1.7, oz = (-sd.z / elev) * 1.7;
    const len = Math.hypot(ox, oz);
    if (len > 7) { ox = (ox / len) * 7; oz = (oz / len) * 7; }
    this.shadowX = p.x + ox; this.shadowZ = p.z + oz;
    this.shadow.set(this.shadowX, this.ground(this.shadowX, this.shadowZ) + 0.06, this.shadowZ, 1.3 + len * 0.06);
    this.shadow.setVisible(true);
  }

  private stepCrabs(dt: number) {
    for (const c of this.crabs) {
      if (c.caught) continue;
      let vx = 0, vz = 0;
      if (c.burstT > 0) {
        c.burstT -= dt;
        vx = c.bx * 5.5; vz = c.bz * 5.5;
      } else {
        c.wander += dt * 0.9;
        vx += Math.sin(c.wander * 1.9 + c.phase) * 0.5;
        vz += Math.cos(c.wander * 1.5 + c.phase) * 0.5 + 0.25; // gentle drift toward the surf
        if (this.shadowOn && this.shadowStrength > 0.25) {
          const dx = c.x - this.shadowX, dz = c.z - this.shadowZ;
          const d2 = dx * dx + dz * dz;
          if (d2 < 3.4 * 3.4 && d2 > 0.01) {
            const d = Math.sqrt(d2);
            const flee = (3.4 - d) / 3.4 * this.shadowStrength;
            vx += (dx / d) * 3.4 * flee;
            vz += (dz / d) * 3.4 * flee;
            // sideways bolt: crabs skid perpendicular to the shadow's approach
            const px = -dz / d, pz = dx / d;
            const side = Math.sin(c.phase * 3.1 + c.wander) >= 0 ? 1 : -1;
            vx += px * 2.6 * flee * side;
            vz += pz * 2.6 * flee * side;
          }
        }
      }
      const len = Math.hypot(vx, vz) || 1;
      const speed = Math.min(len, c.burstT > 0 ? 5.5 : 3.4);
      c.x += (vx / len) * speed * dt;
      c.z += (vz / len) * speed * dt;
      if (speed > 0.1) {
        const target = Math.atan2(vx / len, vz / len);
        let off = target - c.yaw;
        off = Math.atan2(Math.sin(off), Math.cos(off));
        c.yaw += off * Math.min(1, dt * 8);
      }
      if (c.x < CX - 15) c.x = CX - 15;
      if (c.x > CX + 15) c.x = CX + 15;
      if (c.z < this.northZ) c.z = this.northZ;
      if (c.z >= this.waterZ - 0.4) {
        if (this.running && this.surfCd <= 0) {
          this.surfCd = 4;
          this.left -= 10;
          this.game.hud.toast('SURF ESCAPE', 'A crab reached the water -10s');
        }
        // send it back onto the dry sand to keep the batch playing
        c.z = this.northZ + 3 + (c.phase % 3);
        c.x = CX - 10 + (c.phase * 3.7) % 20;
      }
    }
  }

  private checkCorral() {
    if (!this.running) return;
    const p = this.game.player.position;
    let nearBunch = 0;
    for (const c of this.crabs) {
      if (c.caught) continue;
      const dxp = c.x - p.x, dzp = c.z - p.z;
      if (dxp * dxp + dzp * dzp < 2.5 * 2.5) nearBunch++;
      const dxn = c.x - this.netX, dzn = c.z - this.netZ;
      if (dxn * dxn + dzn * dzn < (NET_R - 0.3) * (NET_R - 0.3)) {
        c.insideT += 0.1;
        if (c.insideT > 1.2) {
          c.caught = true;
          const k = this.caught % 4;
          c.x = this.netX + Math.cos(k * 1.7 + 0.6) * 1.6;
          c.z = this.netZ + Math.sin(k * 1.7 + 0.6) * 1.6;
          this.caught++;
          this.game.hud.toast(`CRAB ${this.caught}/${GOAL}`, this.caught >= GOAL ? 'Net full!' : 'In the net - keep pushing the rest');
        }
      } else c.insideT = Math.max(0, c.insideT - 0.2);
    }
    if (nearBunch >= 2 && this.scatterCd <= 0) {
      this.scatterCd = 6;
      this.left -= 10;
      this.game.hud.toast('SCATTERED', 'Feet in the bunch - they bolt back to the surf -10s');
      for (const c of this.crabs) {
        if (c.caught) continue;
        const dx = c.x - p.x, dz = c.z - p.z;
        const d = Math.hypot(dx, dz) || 1;
        c.burstT = 0.9; c.bx = dx / d; c.bz = dz / d + 0.4;
      }
    }
  }

  private drawCrabs(t: number) {
    for (let i = 0; i < CRABS; i++) {
      const c = this.crabs[i];
      const y = this.ground(c.x, c.z);
      const bob = c.caught ? 0 : Math.sin(t * 7 + c.phase) * 0.03;
      _q.setFromAxisAngle(_up, c.yaw);
      _p.set(c.x, y + 0.12 + bob, c.z);
      _s.set(0.6, 0.2, 0.44);
      _m.compose(_p, _q, _s);
      this.bodies.setMatrixAt(i, _m);
      for (let k = 0; k < 2; k++) {
        const side = k === 0 ? -1 : 1;
        const lx = c.x + Math.sin(c.yaw) * 0.28 + Math.cos(c.yaw) * 0.28 * side;
        const lz = c.z + Math.cos(c.yaw) * 0.28 - Math.sin(c.yaw) * 0.28 * side;
        _p.set(lx, y + 0.1 + bob, lz);
        _s.set(0.22, 0.12, 0.22);
        _m.compose(_p, _q, _s);
        this.claws.setMatrixAt(i * 2 + k, _m);
      }
      _c.setHex(i % 3 === 0 ? 0xd94f1e : i % 3 === 1 ? 0xe86a2e : 0xc43d22);
      this.bodies.setColorAt(i, _c);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.running) this.setHud(''); return; }
    const p = this.game.player.position;
    const inHours = this.game.gfx.timeOfDay >= OPEN_H && this.game.gfx.timeOfDay < CLOSE_H;
    if (!this.running && inHours && !this.game.player.vehicle && !this.game.dead && (p.x - this.stallX) ** 2 + (p.z - this.stallZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'crab-net-corral-start', x: this.stallX, y: 1, z: this.stallZ, r: 5, priority: 3,
        label: `Corral ${GOAL} crabs - ${RUN_TIME / 60} minutes, ${PAY.gig} dollars`,
        act: () => this.start(),
      });
    }
    if (this.shadow) this.shadow.setVisible(false);
    this.updateShadow();
    if (this.running) {
      this.left -= dt;
      this.scatterCd -= dt; this.surfCd -= dt;
      if (this.left <= 0) { this.endRun(false); }
      else {
        this.stepCrabs(Math.min(dt, 0.05));
        this.checkAcc += dt;
        if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.checkCorral(); }
        if (this.caught >= GOAL) this.endRun(true);
        else {
          const secs = Math.max(0, Math.ceil(this.left));
          const cloudy = this.shadowStrength < 0.5 ? ' - shadow weak' : '';
          this.setHud(`CRABS ${this.caught}/${GOAL} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left${cloudy}`);
          this.game.frameBlips.push(this.blip);
        }
      }
    } else {
      this.stepCrabs(Math.min(dt, 0.05));
      if (inHours && !this.game.player.vehicle) this.game.frameBlips.push(this.blip);
    }
    if (this.netRing) this.netRing.setVisible(true);
    if (this.startRing) this.startRing.setVisible(!this.running);
    this.drawCrabs(this.game.time);
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, caught: this.caught, goal: GOAL,
      crabs: CRABS, left: Math.ceil(this.left), waterZ: this.waterZ, netZ: this.netZ,
      stall: { x: this.stallX, z: this.stallZ }, shadowOn: this.shadowOn,
      shadowStrength: Math.round(this.shadowStrength * 100) / 100, x: CX, z: CZ,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    if (this.netGeo) this.netGeo.dispose();
    this.bodies?.dispose();
    this.claws?.dispose();
    this.netRing?.remove();
    this.shadow?.remove();
    this.startRing?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).crabNetCorral;
  }
}
