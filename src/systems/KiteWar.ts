/**
 * Kite War - cut the lines, own the sky. SkyKites festival kites live at
 * (262, 590) with their own lines, so this beach war at (276, 444) builds its
 * own merged kite kit (one merged geometry per kite: sail + sticks + tail).
 * On foot, in hours 10:00-18:00, hold at each rival stake in order to cut its
 * line. Gusts every 25 s lift a kite; a cut mid-gust costs 10 s, and the
 * rival flyer ped re-spooling the lines costs 10 s if he catches you within
 * 3 m. 4 cuts banks the gig payout.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 276, CZ = 444;
const START_H = 10, END_H = 18;
const WAR_TIME = 240, GUST_EVERY = 25, GUST_DUR = 6, CUT_HOLD = 1;
const NEAR = 350;
const COLOURS = [0xe23b2e, 0x2456d6, 0x2fa84f, 0xf2b705];
const OFFS: readonly (readonly [number, number])[] = [[-14, -10], [14, -12], [-16, 13], [16, 15]];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  if (g.index) { const n = g.toNonIndexed(); g.dispose(); if (n.hasAttribute('uv')) n.deleteAttribute('uv'); return n; }
  if (g.hasAttribute('uv')) g.deleteAttribute('uv');
  return g;
}
/** Diamond sail + wooden cross + tail bows, one merged geometry, +Y up facing +Z. */
function kiteGeometry(hex: number): THREE.BufferGeometry {
  const pos = [0, 1.5, 0, -1.35, 0.25, 0, 0, -1.7, 0, 0, 1.5, 0, 0, -1.7, 0, 1.35, 0.25, 0];
  const sail = new THREE.BufferGeometry();
  sail.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  sail.setAttribute('color', new THREE.Float32BufferAttribute(new Array(pos.length / 3).fill(1).flatMap(() => [1, 1, 1]), 3));
  sail.computeVertexNormals();
  tint(sail, hex);
  const parts: THREE.BufferGeometry[] = [sail];
  const h = tint(flat(new THREE.BoxGeometry(2.7, 0.09, 0.05)), 0x8a5a34); h.translate(0, 0.25, 0.03); parts.push(h);
  const v = tint(flat(new THREE.BoxGeometry(0.09, 3.2, 0.05)), 0x8a5a34); v.translate(0, -0.1, 0.03); parts.push(v);
  for (let i = 0; i < 3; i++) {
    const bow = tint(flat(new THREE.BoxGeometry(0.55, 0.45, 0.04)), i % 2 ? 0xffffff : hex);
    bow.translate(0, -2.1 - i * 0.65, -0.15 * i); parts.push(bow);
  }
  const out = mergeGeometries(parts, false);
  parts.forEach((p) => { if (p !== sail || out) p.dispose(); });
  if (!out) throw new Error('kite geometry merge failed');
  return out;
}

export class KiteWar implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private kites: THREE.Mesh[] = [];
  private lines: THREE.Mesh[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private ring: InstHandle;
  private ped: CharacterModel | null = null;
  private pedPos = new THREE.Vector3();
  private pedTarget = 0;
  private spoolT = 0;
  private fleeT = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff5533', size: 10 };
  private disposed = false;
  private active = false;
  private target = 0;
  private cuts = 0;
  private timeLeft = 0;
  private gustTimer = GUST_EVERY;
  private gustT = 0;
  private gustKite = -1;
  private catchCd = 0;
  private cut = [false, false, false, false];
  private fallT = [0, 0, 0, 0];
  private fallY = [0, 0, 0, 0];
  private kitePos = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  private phase = [0.4, 1.9, 3.4, 4.9];
  private tmpV = new THREE.Vector3();
  private tmpV2 = new THREE.Vector3();
  private tmpQ = new THREE.Quaternion();
  private up = new THREE.Vector3(0, 1, 0);

  constructor(private game: Game) {
    (game as any).kiteWar = this;
    this.group.name = 'kite-war';
    game.gfx.scene.add(this.group);
    this.buildKit();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9c8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'kitewar', name: 'KITE WAR', glyph: 'K', bg: '#c0392b',
        rows: () => [
          { t: 'Kite War', s: this.active ? `${this.cuts}/4 cut - ${Math.ceil(this.timeLeft)}s left` : '10:00-18:00, on foot at the beach', c: '#ffd23f' },
          { t: 'Start a war', s: `Cut 4 lines for ${PAY.gig} dollars`, act: () => this.startWar() },
        ],
      });
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endWar(false, 'You went down mid-war'); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.18;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => {
      parts.push(tint(flat(g), hex).translate(x, y, z));
    };
    for (let i = 0; i < 4; i++) {
      const [ox, oz] = OFFS[i], x = CX + ox, z = CZ + oz, gy = this.ground(x, z);
      put(new THREE.CylinderGeometry(0.09, 0.11, 1.6, 6), 0x8a5a34, x, gy + 0.8, z);          // stake
      put(new THREE.BoxGeometry(0.7, 0.35, 0.7), COLOURS[i], x + 0.7, gy + 0.18, z + 0.4);   // spool crate
      put(new THREE.BoxGeometry(0.5, 0.5, 0.5), 0xe8ddc8, x - 0.8, gy + 0.25, z + 0.2);     // sand weight
    }
    const gy = this.ground(CX, CZ);
    put(new THREE.CylinderGeometry(0.09, 0.11, 5, 6), 0x6b4a30, CX - 2.5, gy + 2.5, CZ - 3);
    put(new THREE.CylinderGeometry(0.09, 0.11, 5, 6), 0x6b4a30, CX + 2.5, gy + 2.5, CZ - 3);
    put(new THREE.BoxGeometry(5.4, 0.12, 0.12), 0x6b4a30, CX, gy + 5, CZ - 3);
    put(new THREE.BoxGeometry(5, 0.9, 0.05), 0xc23b2e, CX, gy + 4.4, CZ - 3.1);
    put(new THREE.BoxGeometry(4.6, 0.5, 0.05), 0xffd23f, CX, gy + 4.4, CZ - 3.06);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) { this.myGeos.push(geo); const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 })); m.receiveShadow = true; m.castShadow = false; this.group.add(m); }
    const lineGeo = new THREE.CylinderGeometry(0.03, 0.03, 1, 5);
    this.myGeos.push(lineGeo);
    const lineMat = mats.std({ color: 0x1c1c22, roughness: 0.7 });
    for (let i = 0; i < 4; i++) {
      const kg = kiteGeometry(COLOURS[i]); this.myGeos.push(kg);
      const kite = new THREE.Mesh(kg, mats.std({ vertexColors: true, roughness: 0.7, side: THREE.DoubleSide }));
      kite.castShadow = false; kite.visible = false; this.group.add(kite); this.kites.push(kite);
      const line = new THREE.Mesh(lineGeo, lineMat);
      line.castShadow = false; line.visible = false; this.group.add(line); this.lines.push(line);
    }
  }

  private snd() {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
  }

  private startWar() {
    if (this.active || this.disposed) return;
    const tod = this.game.gfx.timeOfDay;
    if (tod < START_H || tod >= END_H) { this.game.hud.toast('KITE WAR', `Hours are ${START_H}:00-${END_H}:00`); return; }
    this.active = true; this.target = 0; this.cuts = 0; this.timeLeft = WAR_TIME;
    this.gustTimer = GUST_EVERY; this.gustT = 0; this.gustKite = -1; this.catchCd = 0;
    this.cut.fill(false); this.fallT.fill(0);
    this.spawnPed();
    this.game.bus.emit('mission', { kind: 'start', id: 'kite-war', text: 'Cut 4 rival kite lines' });
    this.game.bus.emit('toast', { big: 'KITE WAR!', small: 'Cut all 4 lines in 4 minutes - hold at each stake' });
    this.snd();
  }

  private spawnPed() {
    this.removePed();
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('casual', false, () => 0.35));
    this.ped = m;
    this.pedPos.set(CX + 6, this.ground(CX + 6, CZ + 6), CZ + 6);
    this.pedTarget = 0; this.spoolT = 0;
    m.object.position.copy(this.pedPos);
    m.whenReady.then(() => { if (!this.disposed && this.ped === m) m.play('idle', 0); }).catch(() => {});
    this.group.add(m.object);
  }

  private removePed() {
    if (this.ped) { this.group.remove(this.ped.object); this.ped = null; }
  }

  private nextUncut(from: number): number {
    for (let k = 0; k < 4; k++) { const i = (from + k) % 4; if (!this.cut[i]) return i; }
    return -1;
  }

  private cutKite(i: number) {
    if (!this.active || this.cut[i] || i !== this.target) return;
    this.cut[i] = true; this.cuts++;
    this.fallT[i] = 1.1; this.fallY[i] = this.kitePos[i].y;
    const wanted = (this.game as any).wanted?.level ?? 0;
    const pay = wanted > 0 ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'kite line cut' });
    if (this.gustT > 0) {
      this.timeLeft -= 10;
      this.game.bus.emit('toast', { big: 'GUST CUT', small: `-${10}s - +${pay} dollars` });
    } else {
      this.game.bus.emit('toast', { big: wanted > 0 ? 'LINE CUT - WANTED BONUS' : 'LINE CUT', small: `+${pay} dollars` });
    }
    this.snd();
    if (this.cuts >= 4) { this.game.bus.emit('cash', { amount: PAY.gig, reason: 'kite war won' }); this.endWar(true, 'All 4 lines cut'); return; }
    this.target = this.nextUncut(i + 1);
  }

  private endWar(win: boolean, reason: string) {
    if (!this.active) return;
    this.active = false;
    this.removePed();
    for (const k of this.kites) k.visible = false;
    for (const l of this.lines) l.visible = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'kite-war' });
    if (win) this.game.bus.emit('toast', { big: 'SKY OWNED', small: `${reason} - +${PAY.gig} dollars` });
    else this.game.bus.emit('toast', { big: 'KITE WAR LOST', small: reason });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, cuts: this.cuts, target: this.target, timeLeft: Math.ceil(this.timeLeft), gust: this.gustT > 0, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private updateKites(dt: number) {
    const t = this.game.time;
    const wind = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    const wx = wind ? wind.x : 1.5, wz = wind ? wind.z : 0.8;
    for (let i = 0; i < 4; i++) {
      const [ox, oz] = OFFS[i], gx = CX + ox, gz = CZ + oz, gy = this.ground(gx, gz);
      if (this.cut[i] && this.fallT[i] > 0) {
        this.fallT[i] -= dt;
        const k = Math.max(0, this.fallT[i] / 1.1);
        this.kitePos[i].set(gx + (1 - k) * 2, gy + 1 + k * (this.fallY[i] - gy - 1), gz);
        this.kites[i].visible = this.fallT[i] > 0;
        this.lines[i].visible = this.fallT[i] > 0;
        if (this.fallT[i] <= 0) { this.kites[i].visible = false; this.lines[i].visible = false; }
      } else if (!this.cut[i]) {
        const gust = this.gustT > 0 && this.gustKite === i;
        const a = this.phase[i] + t * (gust ? 0.35 : 0.1);
        this.kitePos[i].set(
          gx + Math.cos(a) * (gust ? 13 : 9) + wx * 2.5,
          gy + (gust ? 24 : 15) + Math.sin(t * (gust ? 2.2 : 0.9) + this.phase[i]) * (gust ? 2.5 : 1.4),
          gz + Math.sin(a) * (gust ? 13 : 9) + wz * 2.5);
        this.kites[i].visible = true; this.lines[i].visible = true;
      } else { this.kites[i].visible = false; this.lines[i].visible = false; }
      if (!this.kites[i].visible) continue;
      const kp = this.kitePos[i];
      this.kites[i].position.set(kp.x, kp.y, kp.z);
      this.kites[i].rotation.set(Math.sin(t * 1.6 + this.phase[i]) * 0.12, Math.atan2(wx, wz), Math.cos(t * 1.3 + this.phase[i]) * 0.14);
      const from = this.tmpV.set(gx, gy + 1.4, gz), to = this.tmpV2.copy(kp);
      const d = from.distanceTo(to);
      this.lines[i].position.copy(from).lerp(to, 0.5);
      this.lines[i].scale.set(1, d, 1);
      this.lines[i].quaternion.setFromUnitVectors(this.up, to.sub(from).normalize());
    }
  }

  private updatePed(dt: number) {
    if (!this.ped || !this.active) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - this.pedPos.x, p.z - this.pedPos.z) < 3 && this.catchCd <= 0) {
      this.catchCd = 12; this.timeLeft -= 10; this.fleeT = 3;
      this.pedTarget = this.nextUncut(this.pedTarget + 1);
      if (this.pedTarget < 0) this.pedTarget = 0;
      this.game.bus.emit('toast', { big: 'CAUGHT BY THE FLYER', small: '-10s - he re-spooled a line' });
      this.snd();
    }
    const tgt = this.pedTarget;
    const [ox, oz] = OFFS[tgt] ?? [0, 0];
    const tx = CX + ox, tz = CZ + oz;
    const dx = tx - this.pedPos.x, dz = tz - this.pedPos.z, dist = Math.hypot(dx, dz);
    if (this.spoolT > 0) {
      this.spoolT -= dt;
      this.ped.object.rotation.y = Math.atan2(p.x - this.pedPos.x, p.z - this.pedPos.z);
    } else if (dist < 1.2) {
      this.spoolT = 3; this.ped.play('idle', 0.2);
      this.pedTarget = this.nextUncut(tgt + 1); if (this.pedTarget < 0) this.pedTarget = 0;
    } else {
      const speed = this.fleeT > 0 ? 5.2 : 3.4;
      if (this.fleeT > 0) this.fleeT -= dt;
      this.pedPos.x += (dx / dist) * speed * dt;
      this.pedPos.z += (dz / dist) * speed * dt;
      this.pedPos.y = this.ground(this.pedPos.x, this.pedPos.z);
      this.ped.object.rotation.y = Math.atan2(dx, dz);
      this.ped.play('walk', 0.15);
    }
    this.ped.object.position.copy(this.pedPos);
    this.ped.update(dt);
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    if (far) { this.group.visible = false; this.setHud(''); return; }
    const tod = this.game.gfx.timeOfDay;
    if (tod < START_H || tod >= END_H) {
      if (this.active) this.endWar(false, 'The beach went quiet for the day');
      this.group.visible = false; this.setHud(''); return;
    }
    this.group.visible = true;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!this.active) {
      this.ring.set(CX, 0.05, CZ, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setColor(0xffd23f); this.ring.setVisible(true);
      if (onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 30) {
        (this.game as any).interact?.offer({ id: 'kite-war-start', x: CX, y: 1, z: CZ, r: 5.5, priority: 4, label: 'Start Kite War - 4 lines, 4 minutes', act: () => this.startWar() });
      }
      this.setHud('KITE WAR 10:00-18:00 - hold at the banner');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endWar(false, 'Time ran out with lines still flying'); return; }
    this.catchCd = Math.max(0, this.catchCd - dt);
    this.gustTimer -= dt;
    if (this.gustTimer <= 0) {
      this.gustTimer = GUST_EVERY;
      const nxt = this.nextUncut(0);
      if (nxt >= 0) { this.gustKite = nxt; this.gustT = GUST_DUR; this.game.bus.emit('toast', { big: 'GUST!', small: 'A rival kite lifts - a cut now costs 10s' }); }
    }
    this.gustT = Math.max(0, this.gustT - dt);
    if (this.gustT <= 0) this.gustKite = -1;
    this.updateKites(dt);
    this.updatePed(dt);
    if (this.target >= 0 && !this.cut[this.target]) {
      const [ox, oz] = OFFS[this.target];
      const gx = CX + ox, gz = CZ + oz;
      this.ring.set(gx, 0.05, gz, 2.4 + Math.sin(this.game.time * 5) * 0.25);
      this.ring.setColor(this.gustT > 0 && this.gustKite === this.target ? 0xff4444 : 0xff5533);
      this.ring.setVisible(true);
      this.blip.x = gx; this.blip.z = gz;
      this.game.frameBlips.push(this.blip);
      if (onFoot && (p.x - gx) ** 2 + (p.z - gz) ** 2 < 12) {
        (this.game as any).interact?.offer({ id: `kite-war-cut-${this.target}`, x: gx, y: 1, z: gz, r: 3.2, priority: 6, hold: CUT_HOLD, label: `Cut kite line ${this.target + 1} of 4 - ${PAY.petty} dollars`, act: () => this.cutKite(this.target) });
      }
      const mm = Math.floor(Math.max(0, this.timeLeft) / 60), ss = Math.floor(Math.max(0, this.timeLeft) % 60);
      this.setHud(`KITE WAR ${mm}:${String(ss).padStart(2, '0')} - ${this.cuts}/4 cut - NEXT line ${this.target + 1}${this.gustT > 0 ? ' - GUST!' : ''}`);
    } else this.setHud(`KITE WAR - ${this.cuts}/4 cut`);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.active = false;
    this.removePed();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).kiteWar;
  }
}
