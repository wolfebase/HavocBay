import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 676, CZ = -1182, FALLBACK_Y = 61.5;
const NEAR = 300;
const DURATION = 240;
const GRAV = 9.8;
const ELEV = 0.68;
const CHAIN_R = 7.6;

const STACKS: ReadonlyArray<{ x: number; z: number }> = [
  { x: 679, z: -1187 }, { x: 686, z: -1183 }, { x: 679, z: -1179 },
  { x: 686, z: -1175 }, { x: 693, z: -1181 }, { x: 686, z: -1171 },
];
const RING_FOR: ReadonlyArray<number> = [0, 1, 3, 5]; // stacks that have a score ring east of them

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);

interface BarrelState {
  stack: number; x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  falling: boolean; settled: boolean; roll: number; rollAxis: number;
}
interface StackState { x: number; z: number; y: number; down: boolean; delay: number; shot: number }

export class OrchardCannonSiege implements System {
  static anchor = { x: CX, z: CZ, r: 100 };
  private group = new THREE.Group();
  private turret = new THREE.Group();
  private barrels!: InstBatch;
  private rings!: InstBatch;
  private aimRing: InstHandle | null = null;
  private apple: InstHandle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ff5533', size: 9 };
  private stacks: StackState[] = [];
  private barrelStates: BarrelState[] = [];
  private ringX: number[] = []; private ringZ: number[] = []; private ringY: number[] = [];
  private ringBanked: boolean[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private aim = 0;
  private charging = false;
  private chargeV = 0;
  private cool = 0;
  private flying = false;
  private fx = 0; private fy = 0; private fz = 0;
  private fvx = 0; private fvy = 0; private fvz = 0;
  private flyT = 0;
  private shotId = 0;
  private shotChain = 0;
  private scorePaid = false;
  private jobPaid = false;
  private downCount = 0;
  private ringsBanked = 0;
  private gy = FALLBACK_Y;

  constructor(private game: Game) {
    (game as any).orchardCannonSiege = this;
    this.group.name = 'orchard-cannon-siege';
    this.game.gfx.scene.add(this.group);
    this.gy = this.ground(CX, CZ);
    this.build();
    this.resetStacks();
    this.aimRing = inst.add('ring', { x: CX, y: this.gy + 0.12, z: CZ, scale: 2, color: 0x7ee06a, owner: this.group });
    this.apple = inst.add('sphere', { x: CX, y: this.gy + 2, z: CZ, scale: 0.32, color: 0xd83a2a, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return FALLBACK_Y;
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const addBox = (w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      parts.push(g);
    };
    addBox(3.2, 0.5, 2.4, 0, 0.25, 0);
    addBox(2.2, 0.8, 1.6, 0, 0.9, 0);
    addBox(0.5, 0.9, 0.5, -1.2, 0.45, 0.9);
    addBox(0.5, 0.9, 0.5, -1.2, 0.45, -0.9);
    addBox(0.5, 0.9, 0.5, 1.2, 0.45, 0.9);
    addBox(0.5, 0.9, 0.5, 1.2, 0.45, -0.9);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x7a5230, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.turret.add(mesh);
    }
    const tubeGeo = new THREE.CylinderGeometry(0.28, 0.34, 2.6, 14);
    tubeGeo.rotateZ(-Math.PI / 2);
    this.geos.push(tubeGeo);
    const tube = new THREE.Mesh(tubeGeo, mats.std({ color: 0x3c4148, roughness: 0.4, metalness: 0.7 }));
    tube.position.set(1.5, 1.35, 0); tube.rotation.z = -ELEV;
    tube.castShadow = false; tube.receiveShadow = true; tube.matrixAutoUpdate = false; tube.updateMatrix();
    this.turret.add(tube);
    const capGeo = new THREE.SphereGeometry(0.3, 12, 10);
    this.geos.push(capGeo);
    const cap = new THREE.Mesh(capGeo, mats.basic({ color: 0xff5533 }));
    cap.position.set(2.65, 1.35 + Math.sin(ELEV) * 1.3, 0);
    cap.castShadow = false; cap.matrixAutoUpdate = false; cap.updateMatrix();
    this.turret.add(cap);
    this.turret.position.set(664, this.gy, -1174);
    this.group.add(this.turret);

    this.stacks = STACKS.map((s) => ({ x: s.x, z: s.z, y: this.ground(s.x, s.z), down: false, delay: 0, shot: 0 }));
    this.barrels = inst.batch('pole', 18, { owner: this.group });
    const tones = [0x9a6b3f, 0xb98a52, 0x7d552f];
    this.barrelStates = [];
    for (let si = 0; si < 6; si++) {
      const st = this.stacks[si];
      const offs: ReadonlyArray<readonly [number, number, number]> = [[-0.55, 0, 0], [0.55, 0, 0], [0, 0.95, 0]];
      offs.forEach((o, k) => {
        const idx = si * 3 + k;
        this.barrels.setColorAt(idx, new THREE.Color(tones[(si + k) % 3]));
        this.barrelStates.push({ stack: si, x: st.x + o[0], y: st.y + o[1], z: st.z + o[2], vx: 0, vy: 0, vz: 0, falling: false, settled: true, roll: 0, rollAxis: 0 });
      });
    }
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(3.5, 3.5, 3.5) });
    this.ringBanked = [];
    RING_FOR.forEach((si) => {
      const st = this.stacks[si];
      const rx = st.x + 4.2, rz = st.z;
      this.ringX.push(rx); this.ringZ.push(rz); this.ringY.push(this.ground(rx, rz));
      this.ringBanked.push(false);
      _m.makeTranslation(rx, this.ground(rx, rz) + 0.1, rz);
      this.rings.setMatrixAt(this.ringX.length - 1, _m);
      this.rings.setColorAt(this.ringX.length - 1, new THREE.Color(0xffd23f));
    });

    const stallY = this.ground(660, -1168);
    props.add(this.group, 'stall', { x: 660, y: stallY, z: -1168, rotY: Math.PI / 2, text: 'APPLE SIEGE', color: 0xd83a2a });
    props.add(this.group, 'lamp', { x: 668, y: this.ground(668, -1166), z: -1166 });
    props.add(this.group, 'floodlight', { x: 660, y: this.ground(660, -1186), z: -1186, rotY: Math.PI / 2 });
    props.add(this.group, 'gantry', { x: 670, y: this.ground(670, -1168), z: -1168, rotY: Math.PI / 2, text: 'ORCHARD SIEGE', color: 0xff5533 });
    props.add(this.group, 'crates', { x: 668, y: this.ground(668, -1170), z: -1170, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: 660, y: this.ground(660, -1178), z: -1178, rotY: -0.2 });
  }

  private resetStacks() {
    for (const s of this.stacks) { s.down = false; s.delay = 0; }
    for (const b of this.barrelStates) { b.falling = false; b.settled = true; b.vx = b.vy = b.vz = 0; b.roll = 0; }
    for (let i = 0; i < this.ringBanked.length; i++) {
      this.ringBanked[i] = false;
      this.rings.setColorAt(i, new THREE.Color(0xffd23f));
    }
    this.ringsBanked = 0;
    this.downCount = 0;
    this.jobPaid = false;
    this.placeBarrels();
  }

  private placeBarrels() {
    for (let i = 0; i < this.barrelStates.length; i++) {
      const b = this.barrelStates[i];
      const st = this.stacks[b.stack];
      const offs: ReadonlyArray<readonly [number, number, number]> = [[-0.55, 0, 0], [0.55, 0, 0], [0, 0.95, 0]];
      const o = offs[i % 3];
      b.x = st.x + o[0]; b.y = st.y + o[1]; b.z = st.z + o[2];
      _q.identity();
      _m.compose(_v.set(b.x, b.y + 0.45, b.z), _q, _s.set(0.48, 0.95, 0.48));
      this.barrels.setMatrixAt(i, _m);
    }
  }

  private start() {
    if (this.running) return;
    if (!charge(this.game, PAY.petty, 'orchard cannon siege entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.running = true;
    this.timeLeft = DURATION;
    this.resetStacks();
    this.scorePaid = false;
    this.shotChain = 0;
    this.game.hud.toast('ORCHARD SIEGE', 'A/D aim - hold E, release to lob an apple');
    this.game.bus.emit('mission', { kind: 'start', id: 'orchard-cannon-siege', text: 'Knock the barrel stacks' });
  }

  private end(ok: boolean) {
    this.running = false;
    this.charging = false;
    this.flying = false;
    this.apple?.setVisible(false);
    this.aimRing?.setVisible(false);
    this.resetStacks();
    this.setHud('');
    this.game.hud.toast(ok ? 'SIEGE OVER' : 'TIME UP', `Stacks down ${this.downCount}/6 - rings banked ${this.ringsBanked}/4`);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'orchard-cannon-siege' });
  }

  stop() { if (this.running) this.end(false); }
  busy(): boolean { return this.running; }

  private fire() {
    const power = Math.max(0.15, Math.min(1, this.chargeV));
    const speed = 10 + power * 6;
    const dx = Math.cos(this.aim), dz = -Math.sin(this.aim);
    this.fx = this.turret.position.x + dx * 2.6;
    this.fy = this.turret.position.y + 1.9;
    this.fz = this.turret.position.z + dz * 2.6;
    this.fvx = dx * speed * Math.cos(ELEV);
    this.fvy = speed * Math.sin(ELEV);
    this.fvz = dz * speed * Math.cos(ELEV);
    this.flying = true;
    this.flyT = 0;
    this.shotId++;
    this.shotChain = 0;
    this.scorePaid = false;
    this.cool = 0.4;
    this.game.hud.toast('APPLE LOBBED', `Power ${Math.round(power * 100)}%`);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.5, position: { x: this.fx, y: this.fy, z: this.fz } });
  }

  private predictedLanding(): { x: number; z: number } {
    const power = this.charging ? Math.max(0.15, Math.min(1, this.chargeV)) : 0.5;
    const speed = 10 + power * 6;
    const vh = speed * Math.cos(ELEV), vy = speed * Math.sin(ELEV);
    const y0 = this.turret.position.y + 1.9;
    const disc = Math.max(0, vy * vy + 2 * GRAV * (y0 - (this.gy + 0.3)));
    const flight = (vy + Math.sqrt(disc)) / GRAV;
    const dx = Math.cos(this.aim), dz = -Math.sin(this.aim);
    return { x: this.turret.position.x + dx * 2.6 + dx * vh * flight, z: this.turret.position.z + dz * 2.6 + dz * vh * flight };
  }

  private topple(si: number, shot: number, dirX: number, dirZ: number) {
    const st = this.stacks[si];
    if (!st || st.down) return;
    st.down = true;
    st.shot = shot;
    this.downCount++;
    if (shot === this.shotId) this.shotChain++;
    for (let k = 0; k < 3; k++) {
      const b = this.barrelStates[si * 3 + k];
      b.falling = true; b.settled = false;
      const perp = k === 1 ? 0.9 : -0.9;
      b.vx = dirX * (3.5 + k * 0.7) + -dirZ * perp * 1.1;
      b.vz = dirZ * (3.5 + k * 0.7) + dirX * perp * 1.1;
      b.vy = 1.6 + k * 0.8;
      b.roll = 0;
      b.rollAxis = Math.random() < 0.5 ? 1 : -1;
    }
    for (let oi = 0; oi < this.stacks.length; oi++) {
      if (oi === si || this.stacks[oi].down || this.stacks[oi].delay > 0) continue;
      const o = this.stacks[oi];
      if ((o.x - st.x) ** 2 + (o.z - st.z) ** 2 < CHAIN_R * CHAIN_R) {
        o.delay = 0.35 + Math.random() * 0.3;
        o.shot = shot;
      }
    }
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.6, position: { x: st.x, y: st.y + 1, z: st.z } });
    if (shot === this.shotId && this.shotChain >= 4 && !this.scorePaid) {
      this.scorePaid = true;
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'orchard chain of 4' });
      this.game.hud.toast('CHAIN OF 4!', `+${PAY.score} dollars`);
    }
    if (this.downCount >= 4 && !this.jobPaid) {
      this.jobPaid = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'four stacks down' });
      this.game.hud.toast('FOUR STACKS DOWN', `+${PAY.job} dollars`);
    }
    if (this.downCount >= 6) this.end(true);
  }

  private resolveApple() {
    this.flying = false;
    this.apple?.setVisible(false);
    let best = -1, bestD = 1e9;
    for (let i = 0; i < this.stacks.length; i++) {
      const s = this.stacks[i];
      if (s.down) continue;
      const d = (s.x - this.fx) ** 2 + (s.z - this.fz) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best >= 0 && bestD < 2.4 * 2.4) {
      const s = this.stacks[best];
      const len = Math.max(0.001, Math.hypot(s.x - this.turret.position.x, s.z - this.turret.position.z));
      this.topple(best, this.shotId, (s.x - this.turret.position.x) / len, (s.z - this.turret.position.z) / len);
      this.game.hud.toast('DIRECT HIT!', `Stack ${best + 1} toppling`);
    } else {
      const lost = takeUpTo(this.game, PAY.petty, 'orchard cannon miss');
      this.game.hud.toast('MISSED', lost > 0 ? `-${lost} dollars` : 'No stack hit');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dxc = cam.x - CX, dzc = cam.z - CZ;
    const near = dxc * dxc + dzc * dzc < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const h = this.game.gfx.timeOfDay;
    const open = h >= 10 && h < 17;
    const p = this.game.player.position;
    const atCannon = !this.game.player.vehicle && !this.game.dead
      && (p.x - this.turret.position.x) ** 2 + (p.z - this.turret.position.z) ** 2 < 36;
    if (open) this.game.frameBlips.push(this.blip);

    if (!this.running) {
      if (open && atCannon) {
        (this.game as any).interact?.offer({
          id: 'orchard-cannon-entry', x: this.turret.position.x, y: 1, z: this.turret.position.z, r: 6, priority: 3,
          label: `Orchard Cannon Siege - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
      }
      this.aimRing?.setVisible(false);
      this.setHud(open && atCannon ? 'Hold the prompt at the cannon to start the siege' : '');
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(false); return; }
    if (this.cool > 0) this.cool -= d;
    this.turret.rotation.y = this.aim;

    if (atCannon && !this.flying) {
      this.aim += this.game.input.axis('KeyA', 'KeyD') * 0.9 * d;
      this.aim = Math.max(-0.65, Math.min(0.65, this.aim));
      if (this.game.input.down('KeyE') && this.cool <= 0) {
        if (!this.charging) { this.charging = true; this.chargeV = 0; }
        this.chargeV = Math.min(1, this.chargeV + d / 1.1);
      } else if (this.charging) {
        this.charging = false;
        const cv = this.chargeV;
        this.chargeV = cv;
        this.fire();
        this.chargeV = 0;
      }
      (this.game as any).interact?.offer({
        id: 'orchard-cannon-fire', x: this.turret.position.x, y: 1, z: this.turret.position.z, r: 6, priority: 9, hold: 60,
        label: this.charging ? 'Hold to charge - release to lob' : 'Hold to charge - A/D aim',
        act: () => { /* charge is polled from input.down('KeyE') */ },
      });
      const land = this.predictedLanding();
      this.aimRing?.setVisible(true);
      this.aimRing?.set(land.x, this.ground(land.x, land.z) + 0.12, land.z, this.charging ? 1.6 : 1.2);
      this.aimRing?.setColor(this.charging && this.chargeV > 0.85 ? 0xff5040 : 0x7ee06a);
    } else {
      if (this.charging) { this.charging = false; this.chargeV = 0; }
      this.aimRing?.setVisible(false);
    }

    if (this.flying) {
      this.flyT += d;
      this.fvy -= GRAV * d;
      this.fx += this.fvx * d; this.fy += this.fvy * d; this.fz += this.fvz * d;
      this.apple?.setVisible(true);
      this.apple?.setTRS(this.fx, this.fy, this.fz, 0.32, 0.32, 0.32, this.flyT * 7);
      let hit = false;
      for (let i = 0; i < this.stacks.length; i++) {
        const s = this.stacks[i];
        if (s.down) continue;
        if ((s.x - this.fx) ** 2 + (s.z - this.fz) ** 2 < 1.4 * 1.4 && this.fy > s.y && this.fy < s.y + 2.2) { hit = true; break; }
      }
      if (hit || this.fy <= this.ground(this.fx, this.fz) + 0.3) this.resolveApple();
    }

    for (let i = 0; i < this.stacks.length; i++) {
      const s = this.stacks[i];
      if (s.delay > 0 && !s.down) {
        s.delay -= d;
        if (s.delay <= 0) {
          const len = Math.max(0.001, Math.hypot(s.x - this.turret.position.x, s.z - this.turret.position.z));
          this.topple(i, s.shot || this.shotId, (s.x - this.turret.position.x) / len, (s.z - this.turret.position.z) / len);
        }
      }
    }

    for (let i = 0; i < this.barrelStates.length; i++) {
      const b = this.barrelStates[i];
      if (!b.falling || b.settled) continue;
      b.vy -= GRAV * d;
      b.x += b.vx * d; b.y += b.vy * d; b.z += b.vz * d;
      b.roll += d * 5 * b.rollAxis;
      const gy = this.ground(b.x, b.z) + 0.45;
      if (b.y <= gy && b.vy < 0) {
        b.y = gy; b.vy = 0;
        b.vx *= 0.82; b.vz *= 0.82;
        if (Math.hypot(b.vx, b.vz) < 0.6) {
          b.settled = true; b.falling = false;
          for (let r = 0; r < this.ringX.length; r++) {
            if (this.ringBanked[r]) continue;
            if ((b.x - this.ringX[r]) ** 2 + (b.z - this.ringZ[r]) ** 2 < 3.6 * 3.6) {
              this.ringBanked[r] = true;
              this.ringsBanked++;
              this.rings.setColorAt(r, new THREE.Color(0x3cdc5a));
              this.game.bus.emit('cash', { amount: PAY.petty, reason: 'barrel in score ring' });
              this.game.hud.toast('IN THE RING!', `+${PAY.petty} dollars`);
              break;
            }
          }
        }
      }
      _e.set(b.roll * 0.6, b.roll * 0.3, b.roll);
      _q.setFromEuler(_e);
      _m.compose(_v.set(b.x, b.y, b.z), _q, _s.set(0.48, 0.95, 0.48));
      this.barrels.setMatrixAt(i, _m);
    }

    const secs = Math.ceil(this.timeLeft);
    this.setHud(`Stacks ${this.downCount}/6  Rings ${this.ringsBanked}/4  ${Math.floor(secs / 60)}:${secs % 60 < 10 ? '0' : ''}${secs % 60} left${this.charging ? `  charge ${Math.round(this.chargeV * 100)}%` : ''}`);
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      down: this.downCount, rings: this.ringsBanked, timeLeft: Math.max(0, Math.round(this.timeLeft)),
      aim: Math.round(this.aim * 100) / 100, charging: this.charging, flying: this.flying,
      shotChain: this.shotChain, open: this.game.gfx.timeOfDay >= 10 && this.game.gfx.timeOfDay < 17,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.aimRing?.remove(); this.apple?.remove();
    this.barrels?.dispose(); this.rings?.dispose();
    for (const g of this.geos) g.dispose();
    this.hud?.remove();
    delete (this.game as any).orchardCannonSiege;
  }
}
