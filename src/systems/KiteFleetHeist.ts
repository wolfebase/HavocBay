/**
 * Kite Fleet Heist - steal the wind, keep the kites.
 * Verified first: game.feature('KiteWar') (beach war at (287, 369)) exposes
 * no public kite or gust API - its kites, gust state and timer are private
 * fields with no accessors - so this heist at (312, 396), in the beach park
 * east of street x=328, builds its own
 * local fleet: one inst.batch('orb', 8) marker batch plus at most 4 kite
 * meshes, falling back to (312, 396) on foot, hours 11:00-17:00.
 * Start a 4-minute heist and reel in 4 blipped fleet kites in order: hold
 * 2 s at each to cut the string and pack the kite (PAY.petty each, +25%
 * while wanted). A gust every 25 s drags the current kite away - packing
 * mid-gust costs 10 s. A kite seller ped patrols the beach; caught within
 * 3 m costs 10 s and 50 heat. Pack all 4 to bank PAY.heist.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 312, CZ = 396;
const START_H = 11, END_H = 17;
const HEIST_TIME = 240, GUST_EVERY = 25, GUST_DUR = 6, PACK_HOLD = 2, GUST_DRAG = 16;
const NEAR = 350;
const COLOURS = [0x2456d6, 0xf2f0e6, 0xff7f2e, 0x2fa84f];
const OFFS: readonly (readonly [number, number])[] = [[-2, -12], [6, -14], [-4, 2], [6, -4]];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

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
  const parts: THREE.BufferGeometry[] = [tint(sail, hex)];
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

export class KiteFleetHeist implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private kites: THREE.Mesh[] = [];
  private lines: THREE.Mesh[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private ring: InstHandle;
  private orbs: InstBatch;
  private hangKites: THREE.Mesh[] = [];
  private ped: CharacterModel | null = null;
  private pedPos = new THREE.Vector3();
  private pedTarget = 0;
  private fleeT = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2fb7ff', size: 10 };
  private disposed = false;
  private active = false;
  private target = 0;
  private packed = 0;
  private timeLeft = 0;
  private gustTimer = GUST_EVERY;
  private gustT = 0;
  private gustKite = -1;
  private gustFromX = 0; private gustFromZ = 0;
  private gustDx = 1; private gustDz = 0.6;
  private catchCd = 0;
  private packFallT = [0, 0, 0, 0];
  private packFallY = [0, 0, 0, 0];
  private done = [false, false, false, false];
  private stakeX = [0, 0, 0, 0]; private stakeZ = [0, 0, 0, 0];
  private kitePos = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  private phase = [0.4, 1.9, 3.4, 4.9];
  private hz = -1;
  private kiteWarSeen = false;
  private tmpV = new THREE.Vector3();
  private tmpV2 = new THREE.Vector3();
  private up = new THREE.Vector3(0, 1, 0);

  constructor(private game: Game) {
    (game as any).kiteFleetHeist = this;
    try { this.kiteWarSeen = !!game.feature('KiteWar'); } catch { /* streamed out */ }
    this.group.name = 'kite-fleet-heist';
    game.gfx.scene.add(this.group);
    this.buildKit();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0x2fb7ff, owner: this.group });
    this.orbs = inst.batch('orb', 8, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.35, 0.35) });
    this.placeOrbs();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#cfeeff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'kitefleet', name: 'KITE FLEET', glyph: 'K', bg: '#1f6fb2',
        rows: () => [
          { t: 'Kite Fleet Heist', s: this.active ? `${this.packed}/4 packed - ${Math.ceil(this.timeLeft)}s left` : `11:00-17:00 at (${CX}, ${CZ})${this.kiteWarSeen ? ' - Kite War sky live' : ''}`, c: '#2fb7ff' },
          { t: 'Start the heist', s: `Pack 4 kites for ${PAY.heist} dollars`, act: () => this.startHeist() },
        ],
      });
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endHeist(false, 'You went down mid-heist'); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.18;
  }

  private buildKit() {
    for (let i = 0; i < 4; i++) { this.stakeX[i] = CX + OFFS[i][0]; this.stakeZ[i] = CZ + OFFS[i][1]; }
    const parts: THREE.BufferGeometry[] = [];
    const put = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => {
      parts.push(tint(flat(g), hex).translate(x, y, z));
    };
    // Small wooden kite stakes only - the fleet kites fly from these, the
    // coloured pack boxes are gone.
    for (let i = 0; i < 4; i++) {
      const x = this.stakeX[i], z = this.stakeZ[i], gy = this.ground(x, z);
      put(new THREE.CylinderGeometry(0.09, 0.11, 1.6, 6), 0x8a5a34, x, gy + 0.8, z);
      put(new THREE.BoxGeometry(0.28, 0.06, 0.28), 0x6b4a30, x, gy + 1.62, z);
    }
    const gy = this.ground(CX, CZ);
    // Kite workshop under a tree: one long table with sail cloth, a sewing
    // machine and spools of thread, two poles with a line between them.
    const tx = CX - 1, tz = CZ + 1;
    put(new THREE.BoxGeometry(3.4, 0.08, 1.15), 0x9a7b58, tx, gy + 0.75, tz);
    for (const [lx, lz] of [[-1.5, -0.45], [1.5, -0.45], [-1.5, 0.45], [1.5, 0.45]] as const) {
      put(new THREE.BoxGeometry(0.09, 0.75, 0.09), 0x6b4a30, tx + lx, gy + 0.38, tz + lz);
    }
    // folded sail cloth in shore colours, laid on the table
    put(new THREE.BoxGeometry(1.1, 0.05, 0.8), 0xd9705a, tx - 1.05, gy + 0.82, tz);
    put(new THREE.BoxGeometry(1.0, 0.05, 0.75), 0x5f9a94, tx - 0.15, gy + 0.83, tz + 0.05);
    put(new THREE.BoxGeometry(0.9, 0.05, 0.7), 0xf2ece0, tx + 0.75, gy + 0.82, tz - 0.05);
    // rolled sail cloth standing in a crate at the end of the table
    put(new THREE.BoxGeometry(0.7, 0.4, 0.7), 0x8a6a40, tx + 2.15, gy + 0.2, tz + 0.4);
    for (let i = 0; i < 3; i++) {
      const roll = flat(new THREE.CylinderGeometry(0.11, 0.11, 0.75, 8));
      roll.rotateZ(Math.PI / 2);
      parts.push(tint(roll, [0xd9705a, 0x5f9a94, 0x24384e][i]).translate(tx + 2.15, gy + 0.62, tz + 0.4 - i * 0.06));
    }
    // sewing machine: base, upright arm and needle head
    put(new THREE.BoxGeometry(0.55, 0.1, 0.35), 0x2e3136, tx - 0.7, gy + 0.84, tz - 0.25);
    put(new THREE.BoxGeometry(0.1, 0.42, 0.3), 0x3a3f45, tx - 0.88, gy + 1.06, tz - 0.25);
    put(new THREE.BoxGeometry(0.4, 0.12, 0.3), 0x3a3f45, tx - 0.7, gy + 1.28, tz - 0.25);
    put(new THREE.BoxGeometry(0.06, 0.22, 0.06), 0xdfe4e8, tx - 0.52, gy + 1.12, tz - 0.25);
    // thread spools
    for (let i = 0; i < 4; i++) {
      put(new THREE.CylinderGeometry(0.06, 0.06, 0.16, 8), [0xd9705a, 0x5f9a94, 0xdcb878, 0x24384e][i], tx + 0.35 + i * 0.22, gy + 0.87, tz + 0.32);
    }
    // tree: trunk and leafy crown shading the table
    const treeG = tint(flat(new THREE.CylinderGeometry(0.22, 0.32, 3.4, 7)), 0x6b4a30);
    treeG.translate(CX + 2.6, gy + 1.7, CZ + 2.2); parts.push(treeG);
    for (const [ox, oy, oz, r] of [[0, 4.3, 0, 1.5], [-1, 3.7, 0.4, 1.0], [1.1, 3.8, -0.3, 1.1], [0.2, 5.1, 0.2, 1.0]] as const) {
      parts.push(tint(flat(new THREE.IcosahedronGeometry(r, 1)), 0x4a7a34).translate(CX + 2.6 + ox, gy + oy, CZ + 2.2 + oz));
    }
    // two poles, a line between them, and a 2.5 m navy board (half the old
    // 5 m board) in cream letters, hanging from the line.
    put(new THREE.CylinderGeometry(0.09, 0.11, 5, 6), 0x6b4a30, CX - 2.5, gy + 2.5, CZ - 3);
    put(new THREE.CylinderGeometry(0.09, 0.11, 5, 6), 0x6b4a30, CX + 2.5, gy + 2.5, CZ - 3);
    put(new THREE.BoxGeometry(5.1, 0.03, 0.03), 0x2e3136, CX, gy + 5, CZ - 3);
    props.add(this.group, 'sign', { x: CX, y: gy + 4.25, z: CZ - 3.1, color: 0x24384e, text: 'KITE WORKSHOP' });
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) { this.myGeos.push(geo); const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 })); m.receiveShadow = true; m.castShadow = false; this.group.add(m); }
    // Two finished kites hanging from the line, swaying in the wind.
    for (let i = 0; i < 2; i++) {
      const kg = kiteGeometry(i === 0 ? 0xd9705a : 0x5f9a94); this.myGeos.push(kg);
      const kite = new THREE.Mesh(kg, mats.std({ vertexColors: true, roughness: 0.7, side: THREE.DoubleSide }));
      kite.castShadow = false;
      kite.position.set(CX - 1.3 + i * 2.6, gy + 3.35, CZ - 3);
      this.group.add(kite); this.hangKites.push(kite);
    }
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

  /** 8 orbs set once: 4 stake beacons + 4 fixed windsock dots around the beach. */
  private placeOrbs() {
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(this.stakeX[i], this.ground(this.stakeX[i], this.stakeZ[i]) + 3.2, this.stakeZ[i]);
      this.orbs.setMatrixAt(i, _m);
      this.orbs.setColorAt(i, _c.set(COLOURS[i]));
    }
    const WIND: readonly (readonly [number, number])[] = [[4, -12], [-8, 0], [4, -2], [-2, -12]];
    for (let i = 0; i < 4; i++) {
      const x = CX + WIND[i][0], z = CZ + WIND[i][1];
      _m.makeTranslation(x, this.ground(x, z) + 4.5, z);
      this.orbs.setMatrixAt(4 + i, _m);
      this.orbs.setColorAt(4 + i, _c.set(0x2fb7ff));
    }
  }

  private snd() {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
  }

  private startHeist() {
    if (this.active || this.disposed) return;
    const tod = this.game.gfx.timeOfDay;
    if (tod < START_H || tod >= END_H) { this.game.hud.toast('KITE FLEET HEIST', `Hours are ${START_H}:00-${END_H}:00`); return; }
    this.active = true; this.target = 0; this.packed = 0; this.timeLeft = HEIST_TIME;
    this.gustTimer = GUST_EVERY; this.gustT = 0; this.gustKite = -1; this.catchCd = 0; this.hz = -1;
    this.done.fill(false); this.packFallT.fill(0);
    for (let i = 0; i < 4; i++) { this.stakeX[i] = CX + OFFS[i][0]; this.stakeZ[i] = CZ + OFFS[i][1]; }
    this.spawnPed();
    this.game.bus.emit('mission', { kind: 'start', id: 'kite-fleet-heist', text: 'Pack 4 fleet kites in order' });
    this.game.bus.emit('toast', { big: 'KITE FLEET HEIST!', small: 'Pack all 4 kites in 4 minutes - hold at each stake' });
    this.snd();
  }

  private spawnPed() {
    this.removePed();
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('business', false, () => 0.45));
    this.ped = m;
    this.pedPos.set(CX + 8, this.ground(CX + 8, CZ + 8), CZ + 8);
    this.pedTarget = 0; this.fleeT = 0;
    m.object.position.copy(this.pedPos);
    m.whenReady.then(() => { if (!this.disposed && this.ped === m) m.play('idle', 0); }).catch(() => {});
    this.group.add(m.object);
  }

  private removePed() {
    if (this.ped) { this.group.remove(this.ped.object); this.ped = null; }
  }

  private packKite(i: number) {
    if (!this.active || this.done[i] || i !== this.target) return;
    this.done[i] = true; this.packed++;
    this.packFallT[i] = 1.1; this.packFallY[i] = this.kitePos[i].y;
    const wanted = (this.game as any).wanted?.level ?? 0;
    const pay = wanted > 0 ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'fleet kite packed' });
    if (this.gustT > 0 && this.gustKite === i) {
      this.timeLeft -= 10;
      this.game.bus.emit('toast', { big: 'PACKED MID-GUST', small: `-10s - +${pay} dollars (the gust was pulling it)` });
    } else {
      this.game.bus.emit('toast', { big: wanted > 0 ? 'KITE PACKED - WANTED BONUS' : 'KITE PACKED', small: `+${pay} dollars - ${this.packed}/4` });
    }
    this.snd();
    if (this.packed >= 4) { this.game.bus.emit('cash', { amount: PAY.heist, reason: 'kite fleet heist complete' }); this.endHeist(true, 'Fleet stolen - all 4 kites packed'); return; }
    this.target = i + 1;
  }

  private endHeist(win: boolean, reason: string) {
    if (!this.active) return;
    this.active = false;
    this.removePed();
    for (const k of this.kites) k.visible = false;
    for (const l of this.lines) l.visible = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'kite-fleet-heist' });
    if (win) this.game.bus.emit('toast', { big: 'FLEET STOLEN!', small: `${reason} - +${PAY.heist} dollars` });
    else this.game.bus.emit('toast', { big: 'HEIST LOST', small: reason });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, packed: this.packed, target: this.target, timeLeft: Math.ceil(this.timeLeft), gust: this.gustT > 0, gustKite: this.gustKite, kiteWar: this.kiteWarSeen, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  /** 1 Hz gust clock: only here is a gust decided, and a gust drags the current kite away. */
  private checkGust(hz: number) {
    if (hz === this.hz) return;
    this.hz = hz;
    if (!this.active) return;
    this.gustTimer -= 1;
    if (this.gustT > 0) {
      this.gustT -= 1;
      if (this.gustT <= 0) this.gustKite = -1;
      else {
        const k = 1 - this.gustT / GUST_DUR;
        this.stakeX[this.gustKite] = this.gustFromX + this.gustDx * GUST_DRAG * k;
        this.stakeZ[this.gustKite] = this.gustFromZ + this.gustDz * GUST_DRAG * k;
      }
      return;
    }
    if (this.gustTimer <= 0) {
      this.gustTimer = GUST_EVERY;
      if (this.target >= 0 && !this.done[this.target]) {
        const wind = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
        let dx = 1, dz = 0.6;
        if (wind && (wind.x !== 0 || wind.z !== 0)) { const l = Math.hypot(wind.x, wind.z); dx = wind.x / l; dz = wind.z / l; }
        else { const a = this.game.time * 0.7; dx = Math.cos(a); dz = Math.sin(a); }
        this.gustKite = this.target; this.gustT = GUST_DUR;
        this.gustFromX = this.stakeX[this.gustKite]; this.gustFromZ = this.stakeZ[this.gustKite];
        this.gustDx = dx; this.gustDz = dz;
        this.game.bus.emit('toast', { big: 'GUST!', small: `A gust drags kite ${this.target + 1} away - chase the blip, a pack now costs 10s` });
      }
    }
  }

  private updateKites(dt: number) {
    const t = this.game.time;
    for (let i = 0; i < 4; i++) {
      const gx = this.stakeX[i], gz = this.stakeZ[i], gy = this.ground(gx, gz);
      if (this.done[i] && this.packFallT[i] > 0) {
        this.packFallT[i] -= dt;
        const k = Math.max(0, this.packFallT[i] / 1.1);
        this.kitePos[i].set(gx + (1 - k) * 2, gy + 1 + k * (this.packFallY[i] - gy - 1), gz);
        this.kites[i].visible = this.packFallT[i] > 0;
        this.lines[i].visible = this.packFallT[i] > 0;
        if (this.packFallT[i] <= 0) { this.kites[i].visible = false; this.lines[i].visible = false; }
      } else if (!this.done[i]) {
        const gust = this.gustT > 0 && this.gustKite === i;
        const a = this.phase[i] + t * (gust ? 0.35 : 0.1);
        this.kitePos[i].set(gx + Math.cos(a) * (gust ? 13 : 9), gy + (gust ? 24 : 15) + Math.sin(t * (gust ? 2.2 : 0.9) + this.phase[i]) * (gust ? 2.5 : 1.4), gz + Math.sin(a) * (gust ? 13 : 9));
        this.kites[i].visible = true; this.lines[i].visible = true;
      } else { this.kites[i].visible = false; this.lines[i].visible = false; }
      if (!this.kites[i].visible) continue;
      const kp = this.kitePos[i];
      this.kites[i].position.set(kp.x, kp.y, kp.z);
      this.kites[i].rotation.set(Math.sin(t * 1.6 + this.phase[i]) * 0.12, Math.atan2(this.gustDx, this.gustDz), Math.cos(t * 1.3 + this.phase[i]) * 0.14);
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
      this.catchCd = 12; this.timeLeft -= 10; this.fleeT = 4;
      this.pedTarget = (this.pedTarget + 2) % 4;
      this.game.wanted?.addHeat(50);
      this.game.bus.emit('toast', { big: 'CAUGHT BY THE KITE SELLER', small: '-10s and +50 heat - he sells you out' });
      this.snd();
    }
    const tx = this.stakeX[this.pedTarget], tz = this.stakeZ[this.pedTarget];
    const dx = tx - this.pedPos.x, dz = tz - this.pedPos.z, dist = Math.hypot(dx, dz);
    if (dist < 1.4) {
      this.ped.object.rotation.y = Math.atan2(p.x - this.pedPos.x, p.z - this.pedPos.z);
      this.ped.play('idle', 0.2);
      this.pedTarget = (this.pedTarget + 1) % 4;
    } else {
      const speed = this.fleeT > 0 ? 5.2 : 2.8;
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
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    // The workshop and its hanging kites stay on show all day; only the
    // run kites, ped and stake orbs are run-only.
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) {
      const t = this.game.time;
      for (let i = 0; i < this.hangKites.length; i++) {
        const k = this.hangKites[i];
        k.rotation.set(Math.sin(t * 1.1 + i * 2.1) * 0.14, Math.sin(t * 0.6 + i) * 0.35, Math.sin(t * 1.5 + i * 1.7) * 0.18);
        k.position.y = this.ground(CX, CZ) + 3.35 + Math.sin(t * 1.3 + i * 2.1) * 0.08;
      }
    }
    this.orbs.visible = this.active;
    const tod = this.game.gfx.timeOfDay;
    if (tod < START_H || tod >= END_H) {
      if (this.active) this.endHeist(false, 'The beach went quiet for the day');
      this.setHud(''); return;
    }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!this.active) {
      this.ring.set(CX, 0.05, CZ, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setColor(0x2fb7ff); this.ring.setVisible(true);
      if (onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 30) {
        (this.game as any).interact?.offer({ id: 'kite-fleet-start', x: CX, y: 1, z: CZ, r: 5.5, priority: 4, label: `Start Kite Fleet Heist - 4 kites, 4 minutes, ${PAY.heist} dollars`, act: () => this.startHeist() });
      }
      this.setHud('KITE FLEET HEIST 11:00-17:00 - hold at the banner');
      return;
    }
    if (!onFoot) { this.endHeist(false, 'You hopped in a vehicle - the strings tangled'); return; }
    this.timeLeft -= dt;
    this.catchCd = Math.max(0, this.catchCd - dt);
    this.checkGust(Math.floor(this.game.time));
    if (this.timeLeft <= 0) { this.endHeist(false, 'Time ran out with kites still flying'); return; }
    this.updateKites(dt);
    this.updatePed(dt);
    const gx = this.stakeX[this.target], gz = this.stakeZ[this.target];
    this.ring.set(gx, 0.05, gz, 2.4 + Math.sin(this.game.time * 5) * 0.25);
    this.ring.setColor(this.gustT > 0 && this.gustKite === this.target ? 0xff4444 : 0x2fb7ff);
    this.ring.setVisible(true);
    this.blip.x = gx; this.blip.z = gz;
    this.game.frameBlips.push(this.blip);
    const wanted = (this.game as any).wanted?.level ?? 0;
    const pay = wanted > 0 ? Math.round(PAY.petty * 1.25) : PAY.petty;
    if (onFoot && (p.x - gx) ** 2 + (p.z - gz) ** 2 < 12) {
      (this.game as any).interact?.offer({ id: `kite-fleet-pack-${this.target}`, x: gx, y: 1, z: gz, r: 3.2, priority: 6, hold: PACK_HOLD, label: `Cut string and pack kite ${this.target + 1} of 4 - ${pay} dollars${this.gustT > 0 && this.gustKite === this.target ? ' - GUST, -10s' : ''}`, act: () => this.packKite(this.target) });
    }
    const mm = Math.floor(Math.max(0, this.timeLeft) / 60), ss = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`KITE FLEET HEIST ${mm}:${String(ss).padStart(2, '0')} - ${this.packed}/4 packed - NEXT kite ${this.target + 1}${this.gustT > 0 ? ' - GUST!' : ''}`);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.active = false;
    this.removePed();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.ring.remove();
    this.orbs.dispose();
    this.hud?.remove();
    delete (this.game as any).kiteFleetHeist;
  }
}
