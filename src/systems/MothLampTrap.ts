// clearing: 24
/**
 * Moth Lamp Trap - more light, more moths, more risk.
 * A UV lamp trap in a forest clearing at (1500, -2170), ground y 70.3, open 19:00-23:00.
 * Push your luck with light: W/S (or the side offers, or the wheel) sets brightness.
 * Brighter draws more moths - and the rare ones cook. Net a moth by holding E at the
 * trap; catch a rare then drop the light before it burns. 4-minute session, petty entry.
 * 6 moths with 1 rare pays PAY.job, 8 with 2 rares pays PAY.score; a burned rare costs PAY.petty.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 1500, CZ = -2170;
const NEAR = 300;
const RUN_TIME = 240;
const OPEN_H = 19, CLOSE_H = 23;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Moth { ang: number; speed: number; rare: boolean; alive: boolean; respawn: number; lastCol: number }

function part(geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return g;
}

export class MothLampTrap implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private moths!: InstBatch;
  private trapRing: InstHandle | null = null;
  private bulbMat = mats.unique({ color: 0x332200, emissive: 0xffc83a, emissiveIntensity: 0.4 });
  private bulb: THREE.Mesh | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private gy = 70.3;
  private active = false;
  private timeLeft = RUN_TIME;
  private brightness = 20;          // 0..100
  private caught = 0;
  private rares = 0;
  private burned = 0;
  private paidJob = false;
  private paidScore = false;
  private heat = 0;                 // rare cooking meter, 1 Hz ticks
  private rareOn = false;           // rare moth currently out
  private checkT = 0;
  private ringBand = -1;
  private mothList: Moth[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };

  constructor(private game: Game) {
    (game as any).mothLampTrap = this;
    this.group.name = 'moth-lamp-trap';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* keep 70.3 */ }
    game.gfx.scene.add(this.group);
    this.build();
    this.moths = inst.batch('orb', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.18, 0.18, 0.18) });
    for (let i = 0; i < 4; i++) this.mothList.push({ ang: i * 1.7, speed: 0.7 + i * 0.18, rare: i === 3, alive: true, respawn: 0, lastCol: -1 });
    this.poseMoths(0);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'mothlamp', name: 'MOTH LAMP', glyph: 'M', bg: '#3a2a5a',
      rows: () => [
        { t: 'Moth Lamp Trap', s: this.active ? `${Math.ceil(this.timeLeft)}s left - ${this.caught} caught, ${this.rares} rare` : this.open() ? `Open ${OPEN_H}:00-${CLOSE_H}:00 - entry ${PAY.petty} dollars` : 'Closed - opens 19:00', c: '#ffd23f' },
        { t: 'Work the lamp', s: `${PAY.petty} dollars entry`, act: () => this.start() },
      ],
    });
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy(): boolean { return this.active; }

  private build() {
    // Ground pad + trap frame, one merged mesh each material tone.
    const pad = [
      part(new THREE.BoxGeometry(18, 0.22, 18), CX, this.gy + 0.11, CZ),
      part(new THREE.BoxGeometry(3.4, 0.14, 5), CX, this.gy + 0.24, CZ + 8.6),
      part(new THREE.BoxGeometry(3.4, 0.14, 5), CX, this.gy + 0.24, CZ - 8.6),
    ];
    const padGeo = mergeGeometries(pad, false); pad.forEach((p) => p.dispose());
    if (padGeo) {
      const m = new THREE.Mesh(padGeo, mats.std({ color: 0x6a5a3a, roughness: 0.95 }));
      m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m);
    }
    const frame = [
      part(new THREE.BoxGeometry(0.28, 3.2, 0.28), CX, this.gy + 1.6, CZ),
      part(new THREE.BoxGeometry(2.6, 0.16, 0.16), CX, this.gy + 3.1, CZ),
      part(new THREE.BoxGeometry(0.16, 0.16, 2.6), CX, this.gy + 3.1, CZ),
      part(new THREE.BoxGeometry(1.8, 0.5, 1.8), CX, this.gy + 0.25, CZ),
      part(new THREE.BoxGeometry(0.5, 0.5, 0.5), CX - 1.4, this.gy + 0.25, CZ + 1.4),
      part(new THREE.BoxGeometry(0.5, 0.5, 0.5), CX + 1.4, this.gy + 0.25, CZ + 1.4),
      part(new THREE.BoxGeometry(0.5, 0.5, 0.5), CX - 1.4, this.gy + 0.25, CZ - 1.4),
      part(new THREE.BoxGeometry(0.5, 0.5, 0.5), CX + 1.4, this.gy + 0.25, CZ - 1.4),
    ];
    const frameGeo = mergeGeometries(frame, false); frame.forEach((p) => p.dispose());
    if (frameGeo) {
      const m = new THREE.Mesh(frameGeo, mats.std({ color: 0x3a4148, roughness: 0.55, metalness: 0.6 }));
      m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m);
    }
    // The bulb itself: one unique material so brightness can drive its glow.
    const bulbGeo = new THREE.SphereGeometry(0.42, 14, 10);
    this.bulb = new THREE.Mesh(bulbGeo, this.bulbMat);
    this.bulb.position.set(CX, this.gy + 2.85, CZ);
    this.bulb.castShadow = false;
    this.group.add(this.bulb);
    this.trapRing = inst.add('ring', { x: CX, y: this.gy + 0.08, z: CZ, scale: 4, color: 0xffd23f, owner: this.group });
    props.add(this.group, 'stall', { x: CX - 7.5, y: this.gy, z: CZ + 4, rotY: 0.35, text: 'MOTHS', color: 0xb5651d });
    props.add(this.group, 'lamp', { x: CX + 7.5, y: this.gy, z: CZ - 4.5 });
    props.add(this.group, 'floodlight', { x: CX - 7.5, y: this.gy, z: CZ - 5.5, rotY: 0.6 });
    props.add(this.group, 'neon', { x: CX, y: this.gy + 4.2, z: CZ - 6, text: 'MOTHS', color: 0xffc83a });
    props.add(this.group, 'crates', { x: CX + 10, y: this.gy, z: CZ + 7, rotY: 0.4, color: 0xb5651d });
    props.add(this.group, 'barrier', { x: CX + 7, y: this.gy, z: CZ + 7.5, rotY: -0.3 });
  }

  private setBrightness(v: number) {
    const b = Math.max(0, Math.min(100, Math.round(v)));
    if (b === this.brightness) return;
    this.brightness = b;
    this.bulbMat.emissiveIntensity = 0.15 + (b / 100) * 2.4;
    this.paintRing();
  }

  private paintRing() {
    const band = this.brightness >= 85 ? 2 : this.brightness >= 55 ? 1 : 0;
    if (band === this.ringBand || !this.trapRing) return;
    this.ringBand = band;
    this.trapRing.setColor(band === 2 ? 0xff5533 : band === 1 ? 0xffc833 : 0xffd23f);
  }

  private poseMoths(t: number) {
    const draw = this.active ? this.brightness : 35;
    const radius = 6 - (draw / 100) * 3.5;            // brighter pulls moths in closer
    const show = this.active ? (draw >= 55 ? 4 : draw >= 25 ? 3 : 2) : 3;
    for (let i = 0; i < 4; i++) {
      const mo = this.mothList[i];
      const alive = mo.alive && i < show;
      if (!alive) { this.moths.handles[i].setVisible(false); continue; }
      const a = mo.ang + t * 0.15 * (i % 2 ? -1 : 1);
      const h = 1.25 + Math.sin(t * 2.2 + i * 1.9) * 0.3 + (mo.rare ? 0.25 : 0);
      _m.makeTranslation(CX + Math.cos(a) * radius, this.gy + h, CZ + Math.sin(a) * radius);
      this.moths.setMatrixAt(i, _m);
      this.moths.handles[i].setVisible(true);
      const col = mo.rare ? 0xffd23f : 0xfff2cc;
      if (mo.lastCol !== col) { mo.lastCol = col; _c.setHex(col); this.moths.setColorAt(i, _c); }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('MOTH LAMP CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'moth lamp entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.active = true;
    this.timeLeft = RUN_TIME; this.caught = 0; this.rares = 0; this.burned = 0;
    this.paidJob = false; this.paidScore = false; this.heat = 0; this.rareOn = false;
    this.brightness = 20; this.bulbMat.emissiveIntensity = 0.63;
    for (const mo of this.mothList) { mo.alive = true; mo.respawn = 0; }
    this.ringBand = -1; this.paintRing();
    this.game.bus.emit('mission', { kind: 'start', id: 'moth-lamp-trap', text: 'Work the lamp - catch rare moths, drop the light' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 2, CZ) });
    this.setHud('LIGHT 20 - raise it for moths, hold E to net');
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
  }

  private net() {
    if (!this.active) return;
    // Nearest live moth to the player wins; the rare one is the prize.
    let best = -1, bestD = 25; // 5 m squared
    const p = this.game.player.position;
    const shown = this.brightness >= 55 ? 4 : this.brightness >= 25 ? 3 : 2;
    for (let i = 0; i < shown; i++) {
      const mo = this.mothList[i];
      if (!mo.alive) continue;
      const a = mo.ang, x = CX + Math.cos(a) * (6 - (this.brightness / 100) * 3.5), z = CZ + Math.sin(a) * (6 - (this.brightness / 100) * 3.5);
      const d = (p.x - x) ** 2 + (p.z - z) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best < 0) { this.game.hud.toast('NO MOTH IN REACH', 'Raise the light - moths come closer'); return; }
    const mo = this.mothList[best];
    if (mo.rare && this.brightness >= 85) { this.burn(best); return; }
    mo.alive = false; mo.respawn = mo.rare ? 8 : 4;
    this.caught++;
    if (mo.rare) { this.rares++; this.heat = 0; }
    if (mo.rare) this.game.hud.toast('RARE MOTH!', `Drop the light - ${this.rares} rare, ${this.caught} caught`);
    else (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.35, position: new THREE.Vector3(CX, this.gy + 2, CZ) });
    this.payCheck();
  }

  private burn(i: number) {
    const mo = this.mothList[i];
    if (!mo.alive) return;
    mo.alive = false; mo.respawn = 8; this.heat = 0; this.burned++;
    if (mo.rare) { const lost = takeUpTo(this.game, PAY.petty, 'rare moth burned'); this.game.hud.toast('RARE BURNED!', lost > 0 ? `-${lost} dollars - drop the light first` : 'The rare one cooked'); }
    else this.game.hud.toast('MOTH BURNED', 'Too much light');
  }

  private payCheck() {
    if (!this.paidJob && this.caught >= 6 && this.rares >= 1) {
      this.paidJob = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'moth lamp - 6 moths with a rare' });
      this.game.hud.toast('LAMP PAYOUT', `+${PAY.job} dollars`);
    }
    if (!this.paidScore && this.caught >= 8 && this.rares >= 2) {
      this.paidScore = true;
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'moth lamp - 8 moths with 2 rares' });
      this.game.hud.toast('RARE HUNT COMPLETE', `+${PAY.score} dollars`);
    }
  }

  private endSession(ok: boolean) {
    this.active = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'moth-lamp-trap' });
    this.game.hud.toast(ok ? 'LAMP SESSION DONE' : 'LIGHTS OUT', ok ? `${this.caught} moths, ${this.rares} rare` : `Only ${this.caught} caught - brighten the lamp`);
    this.setHud('');
  }

  private tick1Hz() {
    // Brightness check: the rare only comes out bright, and cooks at full power.
    const showRare = this.brightness >= 55;
    if (showRare && !this.rareOn && this.mothList[3].alive) { this.rareOn = true; if (this.heat > 0.4) this.game.hud.toast('RARE IN', 'Net it, then drop the light'); }
    if (!showRare) this.rareOn = false;
    if (this.rareOn && this.mothList[3].alive) {
      if (this.brightness >= 85) this.heat += 0.36;
      else if (this.brightness >= 70) this.heat += 0.1;
      else this.heat = Math.max(0, this.heat - 0.2);
      if (this.heat >= 1) { this.burn(3); return; }
    }
    for (const mo of this.mothList) {
      if (!mo.alive) { mo.respawn -= 1; if (mo.respawn <= 0) mo.alive = true; }
    }
    this.setHud(`LIGHT ${this.brightness}${this.heat > 0.3 ? ' - RARE COOKING' : ''} - ${this.caught} caught, ${this.rares} rare, ${Math.ceil(this.timeLeft)}s`);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.active) this.stop(); return; }
    const d = Math.min(dt, 0.05);
    this.poseMoths(this.game.time);
    const p = this.game.player.position;
    const inReach = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    if (!this.active) {
      this.setHud('');
      if (!this.game.player.vehicle && !this.game.dead && this.open() && inReach) {
        (this.game as any).interact?.offer({
          id: 'moth-lamp-start', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 3,
          label: `Work the moth lamp - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
      }
      this.game.frameBlips.push(this.blip);
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endSession(this.paidJob || this.paidScore); return; }
    // Brightness: W up, S down, wheel, and the side offers for thumbs.
    this.setBrightness(this.brightness + this.game.input.axis('KeyS', 'KeyW') * 45 * d);
    if (this.game.input.wheel) { this.setBrightness(this.brightness + Math.sign(this.game.input.wheel) * 12); this.game.input.wheel = 0; }
    if (!this.game.player.vehicle && !this.game.dead && inReach) {
      const inter = (this.game as any).interact;
      inter?.offer({ id: 'moth-lamp-net', x: CX, y: this.gy + 1, z: CZ, r: 3.5, priority: 5, hold: 1, label: 'Hold to net a moth', act: () => this.net() });
      inter?.offer({ id: 'moth-lamp-up', x: CX - 3, y: this.gy + 1, z: CZ, r: 3, priority: 5, label: `Raise light (${this.brightness})`, act: () => this.setBrightness(this.brightness + 20) });
      inter?.offer({ id: 'moth-lamp-down', x: CX + 3, y: this.gy + 1, z: CZ, r: 3, priority: 5, label: `Drop light (${this.brightness})`, act: () => this.setBrightness(this.brightness - 20) });
    }
    this.checkT += d;
    if (this.checkT >= 1) { this.checkT = 0; this.tick1Hz(); }
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, brightness: this.brightness, caught: this.caught, rares: this.rares, burned: this.burned, heat: +this.heat.toFixed(2), timeLeft: Math.max(0, Math.ceil(this.timeLeft)), open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.moths.dispose();
    this.trapRing?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry && !m.geometry.userData.shared) m.geometry.dispose();
    });
    this.bulbMat.dispose();
    this.hud?.remove();
    delete (this.game as any).mothLampTrap;
  }
}
