/**
 * S1185 - Paper Plane Strike: fly the post, beat the wind.
 * 11:00-19:00 at the (82, 41) fallback post. Start a 4-minute strike, then
 * fold-and-throw (hold 1 s) 4 paper planes in order from blipped launch
 * points to waiting peds. Each delivery pays PAY.petty, double under 40 s;
 * finishing all four pays PAY.gig. Wind shifts every 25 s (launching
 * mid-shift costs 10 s of strike time) and, after the first delivery, a
 * rival flyer throws planes back - be caught within 3 m and lose 10 s.
 * Reuses PaperPlanes / PaperPlanePost only via ?. (they may be streamed
 * out); the plane kit, launch rings and peds here are self-contained.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const HOME_X = 82, HOME_Z = 41;
const NEAR = 350;
const STRIKE_S = 240;
const WIND_PERIOD = 25;
const SHIFT_S = 5;
const HOLD_S = 1;
const DOUBLE_S = 40;
const PENALTY_S = 10;
const OPEN_H = 11, CLOSE_H = 19;

interface Leg { lx: number; lz: number; tx: number; tz: number; name: string; }
const LEGS: Leg[] = [
  { lx: 70, lz: 30, tx: 94, tz: 30, name: 'North Yard' },
  { lx: 95, lz: 55, tx: 68, tz: 58, name: 'West Steps' },
  { lx: 66, lz: 54, tx: 96, tz: 38, name: 'East Gate' },
  { lx: 84, lz: 24, tx: 82, tz: 62, name: 'South Porch' },
];
const WIND_NAMES = ['north', 'east', 'south', 'west', 'north-east', 'south-west'];

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry); g.translate(x, y, z); parts.push(tint(flat(g), hex));
}

export class PaperPlaneStrike implements System {
  static anchor = { x: HOME_X, z: HOME_Z, r: 100 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: HOME_X, z: HOME_Z, color: '#ffd23e', size: 9 };
  private ring: InstHandle | null = null;
  private homeRing: InstHandle | null = null;
  private planes: THREE.Mesh[] = [];
  private planeGeo: THREE.BufferGeometry | null = null;
  private peds: (CharacterModel | null)[] = [];
  private rival: CharacterModel | null = null;
  private rivalX = 0; private rivalZ = 0; private rivalYaw = 0;
  private disposed = false;
  private active = false;
  private leg = 0;
  private timeLeft = 0;
  private legStart = 0;
  private windIdx = 0;
  private windAcc = 0;
  private shiftUntil = -1;
  private hzAcc = 0;
  private flying = false;
  private flyT = 0; private flyDur = 1;
  private fx = 0; private fy = 0; private fz = 0; private tx = 0; private ty = 0; private tz = 0;
  private windDrift = 0;
  private rivalThrowAt = 0;
  private rivalFly = false;
  private rivalT = 0; private rivalDur = 2.5;
  private rfx = 0; private rfz = 0; private rtx = 0; private rtz = 0;
  private earnings = 0;
  private finished = 0;

  constructor(private game: Game) {
    (game as any).paperPlaneStrike = this;
    this.group.name = 'paper-plane-strike';
    this.game.gfx.scene.add(this.group);
    this.buildKit();
    this.buildPlanes();
    this.homeRing = inst.add('ring', { x: HOME_X, y: 0.08, z: HOME_Z, scale: 3, color: 0xffd23e, owner: this.group });
    this.ring = inst.add('ring', { x: LEGS[0].lx, y: 0.08, z: LEGS[0].lz, scale: 2.4, color: 0x3cdc5a, owner: this.group });
    if (this.ring) this.ring.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9b8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endStrike(false); });
  }

  busy(): boolean { return this.active; }
  debug() {
    return { active: this.active, visible: this.group.visible, leg: this.leg, delivered: this.finished,
      timeLeft: Math.ceil(this.timeLeft), flying: this.flying, wind: WIND_NAMES[this.windIdx], earnings: this.earnings };
  }

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const y = this.gy(HOME_X, HOME_Z);
    part(parts, new THREE.BoxGeometry(1, 2, 0.65), 0x2a6fd8, HOME_X, y + 1, HOME_Z);
    part(parts, new THREE.BoxGeometry(1.12, 0.14, 0.78), 0xd93a2b, HOME_X, y + 2.05, HOME_Z);
    part(parts, new THREE.BoxGeometry(0.72, 0.5, 0.08), 0xf2e8c8, HOME_X, y + 1.3, HOME_Z + 0.34);
    part(parts, new THREE.BoxGeometry(0.5, 0.06, 0.04), 0xd93a2b, HOME_X, y + 1.3, HOME_Z + 0.4);
    part(parts, new THREE.BoxGeometry(3.2, 0.18, 2.2), 0xd9c98a, HOME_X + 2.6, y + 0.09, HOME_Z);
    part(parts, new THREE.BoxGeometry(3.4, 0.08, 2.4), 0xf2e8c8, HOME_X + 2.6, y + 0.2, HOME_Z);
    part(parts, new THREE.CylinderGeometry(0.05, 0.05, 4.4, 8), 0x8a8a90, HOME_X - 2.2, y + 2.2, HOME_Z - 1.6);
    part(parts, new THREE.BoxGeometry(1.2, 0.5, 0.05), 0xffb400, HOME_X - 2.2, y + 4.5, HOME_Z - 1.6);
    part(parts, new THREE.BoxGeometry(1.05, 0.4, 0.04), 0xffe9b0, HOME_X - 2.2, y + 4.5, HOME_Z - 1.55);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
    mesh.name = 'paper-plane-strike-kit'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildPlanes() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(1.7, 0.03, 0.42), 0xffffff, 0, 0, 0);
    part(parts, new THREE.BoxGeometry(0.16, 0.1, 0.95), 0xf2e8d5, 0, 0, 0);
    part(parts, new THREE.BoxGeometry(0.55, 0.03, 0.28), 0xffffff, 0, 0.06, -0.55);
    part(parts, new THREE.BoxGeometry(0.03, 0.22, 0.3), 0xffffff, 0, 0.1, -0.55);
    part(parts, new THREE.BoxGeometry(0.02, 0.18, 0.3), 0xd9c98a, 0, -0.05, 0.4);
    part(parts, new THREE.BoxGeometry(0.34, 0.035, 0.2), 0xd93a2b, 0, 0.02, -0.42);
    const geo = mergeGeometries(parts, false);
    if (!geo) return;
    this.planeGeo = geo;
    const mat = mats.std({ vertexColors: true, roughness: 0.6, side: THREE.DoubleSide });
    for (let i = 0; i < 4; i++) {
      const m = new THREE.Mesh(geo, mat);
      m.name = `paper-plane-strike-plane-${i}`; m.visible = false; m.castShadow = false;
      this.group.add(m); this.planes.push(m);
    }
  }

  private spawnPeds() {
    for (let i = 0; i < 4; i++) {
      const leg = LEGS[i];
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook(i % 2 ? 'casual' : 'worker', i % 2 === 1, () => 0.2 + i * 0.11));
      m.object.position.set(leg.tx, this.gy(leg.tx, leg.tz), leg.tz);
      m.object.rotation.y = Math.atan2(leg.lx - leg.tx, leg.lz - leg.tz);
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.peds[i] = m;
    }
  }

  private spawnRival() {
    if (this.rival) return;
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('gang', false, () => 0.63));
    this.rivalX = HOME_X + 6; this.rivalZ = HOME_Z - 6;
    m.object.position.set(this.rivalX, this.gy(this.rivalX, this.rivalZ), this.rivalZ);
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.group.add(m.object);
    this.rival = m;
    this.rivalThrowAt = this.game.time + 8;
  }

  private startStrike() {
    if (this.active || this.disposed) return;
    try {
      const pp = (this.game as any).paperPlanePost;
      if (pp?.debug?.().flying) { this.game.hud.toast('POST PLANE AWAY', 'Paper Plane Post is mid-flight - wait for it to land'); return; }
      const pr = (this.game as any).paperPlanes;
      if (pr?.debug?.().flying) { this.game.hud.toast('RING FLIGHT FIRST', 'Paper Planes is mid-flight - wait for it to land'); return; }
    } catch { /* optional neighbours */ }
    this.active = true; this.leg = 0; this.timeLeft = STRIKE_S; this.windAcc = 0;
    this.shiftUntil = -1; this.windIdx = Math.floor(Math.random() * WIND_NAMES.length);
    this.earnings = 0; this.finished = 0; this.flying = false; this.rivalFly = false;
    this.peds = []; this.spawnPeds();
    this.showRing(LEGS[0].lx, LEGS[0].lz);
    this.game.bus.emit('mission', { kind: 'start', id: 'paper-plane-strike', text: 'Paper Plane Strike - 4 planes, beat the wind' });
    this.game.bus.emit('toast', { big: 'STRIKE ON!', small: `4 planes in ${STRIKE_S} s - wind from the ${WIND_NAMES[this.windIdx]}` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(HOME_X, 2, HOME_Z) });
  }

  private showRing(x: number, z: number) {
    if (!this.ring) return;
    this.ring.set(x, 0.08, z, 2.4); this.ring.setColor(0x3cdc5a); this.ring.setVisible(true);
  }

  private launch() {
    if (!this.active || this.flying || this.leg >= LEGS.length) return;
    const leg = LEGS[this.leg];
    const p = this.game.player.position;
    if ((p.x - leg.lx) ** 2 + (p.z - leg.lz) ** 2 > 36) return;
    if (this.game.time < this.shiftUntil) {
      this.timeLeft -= PENALTY_S;
      this.game.bus.emit('toast', { big: 'LAUNCHED MID-SHIFT!', small: `Wind shift -10 s. Wind now from the ${WIND_NAMES[this.windIdx]}` });
    }
    this.legStart = this.game.time;
    this.fx = leg.lx; this.fy = this.gy(leg.lx, leg.lz) + 2; this.fz = leg.lz;
    this.tx = leg.tx; this.ty = this.gy(leg.tx, leg.tz) + 1.6; this.tz = leg.tz;
    const dist = Math.hypot(this.tx - this.fx, this.tz - this.fz);
    this.flyDur = THREE.MathUtils.clamp(dist / 11, 9, 16);
    this.flyT = 0; this.flying = true;
    this.windDrift = (this.windIdx * 1.5708) % (Math.PI * 2);
    if (this.ring) this.ring.setVisible(false);
    const mesh = this.planes[0];
    if (mesh) mesh.visible = true;
    this.game.bus.emit('toast', { big: `PLANE ${this.leg + 1}/4 AWAY!`, small: `To ${leg.name} - wind from the ${WIND_NAMES[this.windIdx]}` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(this.fx, 2, this.fz) });
  }

  private arrive() {
    this.flying = false;
    if (this.planes[0]) this.planes[0].visible = false;
    const leg = LEGS[this.leg];
    const took = this.game.time - this.legStart;
    const pay = took < DOUBLE_S ? PAY.petty * 2 : PAY.petty;
    this.earnings += pay; this.finished++;
    this.game.bus.emit('cash', { amount: pay, reason: 'paper plane strike delivery' });
    this.game.bus.emit('toast', { big: `DELIVERED ${this.finished}/4!`, small: `+${pay} dollars${took < DOUBLE_S ? ' - under 40 s, double!' : ''} (${Math.round(took)} s)` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
    const ped = this.peds[this.leg];
    if (ped) { this.group.remove(ped.object); this.peds[this.leg] = null; }
    this.leg++;
    if (this.leg >= LEGS.length) { this.endStrike(true); return; }
    if (this.finished === 1) this.spawnRival();
    this.showRing(LEGS[this.leg].lx, LEGS[this.leg].lz);
  }

  private rivalThrow() {
    if (!this.rival || this.rivalFly || !this.active) return;
    const p = this.game.player.position;
    this.rfx = this.rivalX; this.rfz = this.rivalZ; this.rtx = p.x; this.rtz = p.z;
    this.rivalT = 0; this.rivalDur = 2.5; this.rivalFly = true;
    if (this.planes[1]) this.planes[1].visible = true;
    this.game.bus.emit('toast', { big: 'RIVAL THROW!', small: 'Get clear - caught within 3 m costs 10 s' });
  }

  private rivalLand() {
    this.rivalFly = false;
    if (this.planes[1]) this.planes[1].visible = false;
    const p = this.game.player.position;
    if ((p.x - this.rtx) ** 2 + (p.z - this.rtz) ** 2 < 9) {
      this.timeLeft -= PENALTY_S;
      this.game.bus.emit('toast', { big: 'CAUGHT!', small: 'Rival plane nailed you -10 s' });
    } else {
      this.game.bus.emit('toast', { big: 'DODGED!', small: 'Rival plane landed clear' });
    }
  }

  private endStrike(ok: boolean) {
    if (!this.active) return;
    this.active = false; this.flying = false; this.rivalFly = false;
    for (const m of this.planes) if (m) m.visible = false;
    for (const ped of this.peds) if (ped) this.group.remove(ped.object);
    this.peds = [];
    if (this.rival) { this.group.remove(this.rival.object); this.rival = null; }
    if (this.ring) this.ring.setVisible(false);
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'paper plane strike' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'paper-plane-strike' });
      this.game.bus.emit('toast', { big: 'STRIKE COMPLETE!', small: `+${PAY.gig} dollars gig payout - ${this.earnings} dollars in deliveries` });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'paper-plane-strike' });
      this.game.bus.emit('toast', { big: 'STRIKE OVER', small: `${this.finished}/4 planes delivered` });
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private windTick() {
    this.windAcc += 1;
    if (this.windAcc >= WIND_PERIOD) {
      this.windAcc = 0;
      this.windIdx = (this.windIdx + 1 + Math.floor(Math.random() * (WIND_NAMES.length - 1))) % WIND_NAMES.length;
      this.shiftUntil = this.game.time + SHIFT_S;
      this.windDrift = (this.windIdx * 1.5708) % (Math.PI * 2);
      if (this.active) this.game.bus.emit('toast', { big: 'WIND SHIFT!', small: `Wind now from the ${WIND_NAMES[this.windIdx]} - launches in the next ${SHIFT_S} s cost 10 s` });
    }
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = (cam.x - HOME_X) ** 2 + (cam.z - HOME_Z) ** 2 < NEAR * NEAR;
    this.group.visible = camNear;
    if (!camNear && !this.active) return;
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= OPEN_H && hour < CLOSE_H;
    const p = this.game.player.position;
    const idle = !this.active && !this.game.player.vehicle && !this.game.dead && open &&
      (p.x - HOME_X) ** 2 + (p.z - HOME_Z) ** 2 < 25;

    this.hzAcc += dt;
    if (this.hzAcc >= 1) { this.hzAcc = 0; if (this.active) this.windTick(); }

    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.endStrike(false); return; }
      if (this.flying) {
        this.flyT += dt;
        const f = Math.min(1, this.flyT / this.flyDur);
        const apex = 10 + Math.sin(f * Math.PI) * 9;
        const mesh = this.planes[0];
        if (mesh) {
          mesh.position.set(
            this.fx + (this.tx - this.fx) * f + Math.sin(this.windDrift) * apex * 0.12,
            Math.max(this.fy, this.ty) + Math.sin(f * Math.PI) * apex * 0.6 + Math.sin(this.flyT * 2.4) * 0.3,
            this.fz + (this.tz - this.fz) * f + Math.cos(this.windDrift) * apex * 0.12);
          mesh.rotation.set(-0.25 + Math.sin(this.flyT * 2.4) * 0.12, Math.atan2(this.tx - this.fx, this.tz - this.fz), Math.sin(this.flyT * 2.2) * 0.2);
        }
        this.blip.x = this.tx; this.blip.z = this.tz; this.blip.color = '#ff5544';
        this.game.frameBlips.push(this.blip);
        if (this.flyT >= this.flyDur) this.arrive();
      } else if (this.leg < LEGS.length) {
        const leg = LEGS[this.leg];
        this.blip.x = leg.lx; this.blip.z = leg.lz; this.blip.color = '#ffd23e';
        this.game.frameBlips.push(this.blip);
        if (!this.game.player.vehicle && !this.game.dead &&
            (p.x - leg.lx) ** 2 + (p.z - leg.lz) ** 2 < 16) {
          (this.game as any).interact?.offer({
            id: 'paper-plane-strike-launch', x: leg.lx, y: 1, z: leg.lz, r: 4, priority: 6, hold: HOLD_S,
            label: `Fold & throw plane ${this.leg + 1}/4 to ${leg.name} - ${PAY.petty} dollars, double under 40 s`,
            act: () => this.launch(),
          });
        }
        this.setHud(`STRIKE ${this.finished}/4  ·  ${Math.ceil(this.timeLeft)} s  ·  wind from the ${WIND_NAMES[this.windIdx]}${this.game.time < this.shiftUntil ? ' - SHIFTING!' : ''}`);
      }
      if (this.rival) {
        this.rivalYaw += Math.sin(this.game.time * 0.4) * 0.01;
        this.rivalX += Math.sin(this.rivalYaw) * 1.2 * dt;
        this.rivalZ += Math.cos(this.rivalYaw) * 1.2 * dt;
        if ((this.rivalX - HOME_X) ** 2 + (this.rivalZ - HOME_Z) ** 2 > 40 * 40) this.rivalYaw += Math.PI;
        this.rival.object.position.set(this.rivalX, this.gy(this.rivalX, this.rivalZ), this.rivalZ);
        this.rival.object.rotation.y = this.rivalYaw;
        this.rival.update(dt);
        if (!this.rivalFly && this.game.time >= this.rivalThrowAt) { this.rivalThrow(); this.rivalThrowAt = this.game.time + 12; }
      }
      if (this.rivalFly) {
        this.rivalT += dt;
        const f = Math.min(1, this.rivalT / this.rivalDur);
        const mesh = this.planes[1];
        if (mesh) {
          mesh.position.set(this.rfx + (this.rtx - this.rfx) * f, 1.8 + Math.sin(f * Math.PI) * 3.5, this.rfz + (this.rtz - this.rfz) * f);
          mesh.rotation.set(-0.2, Math.atan2(this.rtx - this.rfx, this.rtz - this.rfz), Math.sin(this.rivalT * 5) * 0.25);
        }
        if (this.rivalT >= this.rivalDur) this.rivalLand();
      }
      for (const ped of this.peds) if (ped) ped.update(dt);
    } else {
      if (idle) {
        (this.game as any).interact?.offer({
          id: 'paper-plane-strike-start', x: HOME_X, y: 1, z: HOME_Z, r: 5, priority: 5,
          label: `Start Paper Plane Strike - 4 planes, ${PAY.gig} dollars to finish`,
          act: () => this.startStrike(),
        });
      } else if (!this.game.player.vehicle && !this.game.dead && (p.x - HOME_X) ** 2 + (p.z - HOME_Z) ** 2 < 100) {
        this.setHud(open ? '' : `Paper Plane Strike - open ${OPEN_H}:00-${CLOSE_H}:00`);
      } else this.setHud('');
    }
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.flying = false; this.rivalFly = false;
    for (const ped of this.peds) if (ped) this.group.remove(ped.object);
    this.peds = [];
    if (this.rival) this.group.remove(this.rival.object);
    this.ring?.remove(); this.homeRing?.remove(); this.ring = null; this.homeRing = null;
    this.game.gfx.scene.remove(this.group);
    if (this.planeGeo) this.planeGeo.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.planeGeo) m.geometry.dispose(); });
    this.setHud(''); this.hud?.remove();
    delete (this.game as any).paperPlaneStrike;
  }
}
