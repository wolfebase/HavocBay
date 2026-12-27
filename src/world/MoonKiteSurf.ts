/**
 * S700 Moon Kite Surf - ride the evening wind on a wing.
 * The fun is timing the gust, not arriving: a kite only takes a gate while
 * the wind phase is in a gust, so you wait for the sky to breathe and then
 * hold to catch it. A lull gate (35%) needs a board-dip instead, and a
 * seagull steals the line once - trade a chip to get it back. 4 gates pay
 * PAY.petty each, finishing in 4 minutes pays PAY.gig. Hours 17:00-21:00.
 * Kite is a merged moon-diamond mesh with a glowing crescent; the DragonKite
 * dragon has no wind API, so this feature carries its own wind phase.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 41, CZ = 560, NEAR = 320;
const OPEN_H = 17, CLOSE_H = 21, ROUND = 240, HOLD = 1;
const GATES = [
  { name: 'FIRST LIGHT', x: 41, z: 575 },
  { name: 'BREAKER', x: 41, z: 595 },
  { name: 'MOONRISE', x: 41, z: 615 },
  { name: 'LAST GUST', x: 41, z: 635 },
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class MoonKiteSurf implements System {
  static anchor = { x: CX, z: CZ, r: 60 };

  private group = new THREE.Group();
  private kite: THREE.Group | null = null;
  private board: THREE.Mesh | null = null;
  private gull: THREE.Mesh | null = null;
  private rings: InstBatch | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private moonMat = mats.unique({ color: 0xfff3b0, emissive: 0xffd23e, emissiveIntensity: 1.6, roughness: 0.5 });
  private instructor: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: GATES[0].x, z: GATES[0].z, color: '#ffd23f', size: 10 };
  private disposed = false;
  private base = 0;

  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private caught = 0;
  private lull: boolean[] = [];
  private windT = 0;
  private kiteX = CX; private kiteZ = CZ; private kiteY = 16;
  private seagull = false; private seagullDone = false;
  private gustWas = false;
  private rounds = 0; private wins = 0;

  constructor(private game: Game) {
    (game as any).moonKiteSurf = this;
    this.group.name = 'moon-kite-surf';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat */ }
    this.buildKit();
    this.game.gfx.scene.add(this.group);
    this.rings = inst.batch('ring', GATES.length, { owner: this.group, base: new THREE.Matrix4().makeScale(2.6, 2.6, 2.6) });
    this.paintGates(false);
    try {
      this.instructor = new CharacterModel(MODELS.man);
      this.instructor.applyLook(randomLook('beach', true, () => 0.61));
      this.instructor.object.position.set(CX + 2.5, this.base, CZ + 2);
      this.instructor.object.rotation.y = -Math.PI / 2;
      this.instructor.whenReady.then(() => this.instructor?.play('idle', 0)).catch(() => {});
      this.group.add(this.instructor.object);
    } catch { this.instructor = null; }
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffe9c8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'moon-kite', name: 'MOON KITE', glyph: 'M', bg: '#b8860b',
        rows: () => [
          { t: 'Moon Kite Surf', s: this.active ? `${GATES[this.idx]?.name ?? 'Done'} - ${this.caught}/4 caught, ${Math.ceil(this.timeLeft)}s left` : `${OPEN_H}:00-${CLOSE_H}:00, 4 gusts pay ${PAY.gig} dollars`, c: '#ffd23f' },
          { t: this.active ? 'Run live' : 'Start a run', s: this.active ? 'Catch a gust at each gate' : `4 gates pay ${PAY.gig} dollars`, act: () => { if (!this.disposed) this.start(); } },
        ],
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false, 'You went down'); });
  }

  busy(): boolean { return this.active; }
  start() { this.begin(true); }
  cancel() { this.stop(false, 'Run called off'); }
  abort() { this.stop(false, 'Run called off'); }
  stop(force?: boolean, why?: string) { if (this.active) this.end(false, why ?? 'Run over'); }

  debug() {
    return {
      active: this.active, visible: this.group.visible, idx: this.idx, caught: this.caught,
      gust: this.gust(), lull: this.lull[this.idx] ?? false, seagull: this.seagull,
      timeLeft: this.active ? Math.ceil(this.timeLeft) : 0, hoursOpen: this.hoursOpen(),
      rounds: this.rounds, wins: this.wins, kite: [Math.round(this.kiteX), Math.round(this.kiteY), Math.round(this.kiteZ)],
    };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private gust() { return Math.sin(this.windT * 0.7) > 0.35; }

  private buildKit() {
    const b = this.base, parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(9, 0.12, 4), CX, b + 0.06, CZ, 0, 0, 0, 0xc9b183));
    parts.push(part(new THREE.BoxGeometry(9.4, 0.1, 4.4), CX, b + 0.02, CZ, 0, 0, 0, 0x8a6a46));
    for (const s of [-1, 1]) {
      parts.push(part(new THREE.CylinderGeometry(0.09, 0.11, 4.6, 7), CX + s * 4, b + 2.3, CZ - 1.4, 0, 0, 0, 0x5a4632));
      parts.push(part(new THREE.SphereGeometry(0.2, 8, 6), CX + s * 4, b + 4.7, CZ - 1.4, 0, 0, 0, 0xffd23e));
    }
    parts.push(part(new THREE.BoxGeometry(8.6, 0.7, 0.1), CX, b + 3.9, CZ - 1.4, 0, 0, 0, 0x1e3a5f));
    parts.push(part(new THREE.CylinderGeometry(0.18, 0.22, 1.0, 8), CX, b + 0.5, CZ + 1.2, 0, 0, 0, 0x35e0ff));
    parts.push(part(new THREE.BoxGeometry(1.5, 0.5, 0.6), CX - 3, b + 0.25, CZ + 1.2, 0, 0.3, 0, 0x8a5a3a));
    parts.push(part(new THREE.BoxGeometry(1.5, 0.5, 0.6), CX + 3, b + 0.25, CZ + 1.2, 0, -0.3, 0, 0x8a5a3a));
    for (const g of GATES) {
      parts.push(part(new THREE.CylinderGeometry(0.07, 0.09, 3.2, 6), g.x + 3.4, b + 1.6, g.z, 0, 0, 0, 0x9c7a44));
      parts.push(part(new THREE.BoxGeometry(1.6, 0.4, 0.06), g.x + 3.4, b + 3.1, g.z, 0, 0, 0, 0xffd23f));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Kite: crescent diamond + moon disc + tail bows, one merged mesh.
    const kp: THREE.BufferGeometry[] = [];
    kp.push(part(new THREE.OctahedronGeometry(1.7, 0), 0, 0, 0, 0, 0, 0, 0x2e6fd8));
    kp.push(part(new THREE.BoxGeometry(3.4, 0.12, 0.5), 0, 0.9, 0, 0, 0, 0, 0x9fd8ff));
    kp.push(part(new THREE.BoxGeometry(3.4, 0.12, 0.5), 0, -0.9, 0, 0, 0, 0, 0x9fd8ff));
    for (let i = 0; i < 4; i++) kp.push(part(new THREE.BoxGeometry(0.55, 0.55, 0.12), 0, -2.4 - i * 1.1, 0, 0, 0, 0.35 * i, i % 2 ? 0xffd23f : 0xff6a3d));
    const kGeo = mergeGeometries(kp, false);
    kp.forEach((g) => g.dispose());
    if (kGeo) {
      this.geos.push(kGeo);
      const sail = new THREE.Mesh(kGeo, mats.std({ vertexColors: true, roughness: 0.6, emissive: 0x113355, emissiveIntensity: 0.7, side: THREE.DoubleSide }));
      sail.castShadow = false;
      const moon = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 0.85, 0.14, 16).rotateX(Math.PI / 2), this.moonMat);
      moon.position.set(0, 0, 0.6); moon.castShadow = false;
      this.kite = new THREE.Group();
      this.kite.add(sail, moon);
      this.kite.position.set(CX, b + 16, CZ);
      this.group.add(this.kite);
    }
    // Surfboard lying at the pad.
    const bg = new THREE.BoxGeometry(2.2, 0.14, 0.6);
    this.geos.push(bg);
    this.board = new THREE.Mesh(bg, mats.std({ color: 0xffd23f, roughness: 0.5 }));
    this.board.position.set(CX - 2, b + 0.15, CZ + 0.8); this.board.rotation.y = 0.4; this.board.castShadow = false;
    this.group.add(this.board);
    // Seagull: white body + wings, only shown while it holds the line.
    const gg = new THREE.ConeGeometry(0.35, 1.1, 7).rotateX(Math.PI / 2);
    this.geos.push(gg);
    this.gull = new THREE.Mesh(gg, mats.std({ color: 0xf2f4f8, roughness: 0.7 }));
    this.gull.visible = false; this.gull.castShadow = false;
    this.group.add(this.gull);
    props.add(this.group, 'neon', { x: CX, y: b + 4.0, z: CZ - 1.4, rotY: 0, text: 'MOON KITE', color: 0x8ec8ff });
    props.add(this.group, 'lamp', { x: CX + 5.2, y: b, z: CZ + 1, color: 0x8ec8ff });
    props.add(this.group, 'floodlight', { x: CX - 5.2, y: b, z: CZ + 1, color: 0xffd23f });
    props.add(this.group, 'cones', { x: CX - 5, y: b, z: CZ - 3, color: 0xff8a2a });
  }

  private paintGates(live: boolean) {
    if (!this.rings) return;
    for (let i = 0; i < GATES.length; i++) {
      _m.makeTranslation(GATES[i].x, this.base + 0.08, GATES[i].z);
      this.rings.setMatrixAt(i, _m);
      const done = live && i < this.idx;
      const cur = live && i === this.idx;
      this.rings.setColorAt(i, _c.setHex(done ? 0x3cdc5a : cur ? 0xffd23f : 0x888888));
    }
    this.rings.instanceMatrix.needsUpdate = true;
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
  }

  private begin(force: boolean) {
    if (this.active || this.disposed || this.game.dead || this.game.player.vehicle) return;
    if (!force && !this.hoursOpen()) { this.game.hud.toast('KITE CLOSED', `Moon Kite Surf runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.active = true; this.idx = 0; this.timeLeft = ROUND; this.caught = 0;
    this.lull = GATES.map(() => Math.random() < 0.35);
    this.seagull = false; this.seagullDone = false;
    this.blip.x = GATES[0].x; this.blip.z = GATES[0].z;
    this.paintGates(true);
    this.rounds++;
    this.game.bus.emit('mission', { kind: 'start', id: 'moon-kite-surf', text: `Catch 4 gusts down the shore in ${ROUND / 60} minutes` });
    this.game.hud.toast('MOON KITE!', `4 gusts pay ${PAY.gig} dollars - watch for the gust`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.seagull = false; if (this.gull) this.gull.visible = false;
    this.game.bus.emit('mission', { kind: won ? 'pass' : 'fail', id: 'moon-kite-surf' });
    if (won) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'moon kite surf' });
      this.game.hud.toast('RIDE COMPLETE!', `All 4 gusts caught - +${PAY.gig} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
    } else {
      this.game.hud.toast('RUN OVER', `${why} - ${this.caught}/4 caught`);
    }
    this.setHud('');
    this.paintGates(false);
  }

  private catchGate() {
    if (!this.active || this.seagull) return;
    const g = GATES[this.idx];
    if (this.lull[this.idx]) {
      // Lull gate: a board-dip still counts, but the kite drops first.
      this.caught++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: `dip at ${g.name.toLowerCase()}` });
      this.game.hud.toast(`DIPPED ${g.name}`, `+${PAY.petty} dollars - kite steady`);
      this.sound('/assets/audio/kenney-interface-sounds/drop_002.ogg', 0.5);
      this.advance();
      return;
    }
    if (!this.gust()) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('NO GUST', 'Caught a flat - 10 seconds gone');
      this.sound('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.5);
      return;
    }
    this.caught++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: `gust at ${g.name.toLowerCase()}` });
    this.game.hud.toast(`GUST CAUGHT!`, `${g.name} - +${PAY.petty} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/drop_002.ogg', 0.5);
    this.advance();
  }

  private advance() {
    this.idx++;
    if (this.idx >= GATES.length) { this.end(true, 'All caught'); return; }
    this.blip.x = GATES[this.idx].x; this.blip.z = GATES[this.idx].z;
    if (this.idx === 1 && !this.seagullDone) {
      this.seagull = true; this.seagullDone = true;
      this.game.hud.toast('SEAGULL!', 'It stole the line - trade a chip to get it back');
      this.sound('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.5);
    }
    this.paintGates(true);
  }

  private tradeChip() {
    if (!this.active || !this.seagull) return;
    if (!charge(this.game, PAY.petty, 'seagull chip')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars for the chip`);
      return;
    }
    this.seagull = false;
    if (this.gull) this.gull.visible = false;
    this.game.hud.toast('LINE BACK', 'The seagull takes the chip and goes');
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private sound(path: string, vol = 0.5) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: { x: CX, y: 1, z: CZ } }); } catch { /* optional */ }
  }

  private offerAt(x: number, z: number, id: string, label: string, hold: number, act: () => void) {
    const inter = (this.game as any).interact;
    if (!inter || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if ((p.x - x) ** 2 + (p.z - z) ** 2 > 196) return;
    inter.offer({ id, x, y: this.base + 1, z, r: 14, priority: 3, hold, label, act });
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const nearCam = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = nearCam;
    if (!nearCam && !this.active) return;
    this.windT += d;
    // Kite drifts between pad and the live gate; in a gust it rides higher.
    const target = this.active && this.idx < GATES.length ? GATES[this.idx] : { x: CX, z: CZ };
    const gust = this.gust();
    const wantY = this.base + (gust ? 19 : 14) + Math.sin(this.windT * 1.7) * 1.2;
    this.kiteX += (target.x - this.kiteX) * Math.min(1, d * 1.2);
    this.kiteZ += (target.z - this.kiteZ) * Math.min(1, d * 1.2);
    this.kiteY += (wantY - this.kiteY) * Math.min(1, d * 1.5);
    if (this.kite) {
      this.kite.position.set(this.kiteX, this.kiteY, this.kiteZ);
      this.kite.rotation.z = Math.sin(this.windT * 1.7) * 0.14;
      this.kite.rotation.y = Math.sin(this.windT * 0.5) * 0.3;
    }
    if (this.moonMat.emissiveIntensity !== (gust ? 2.4 : 1.0)) this.moonMat.emissiveIntensity = gust ? 2.4 : 1.0;
    if (this.gull) {
      this.gull.visible = this.seagull;
      if (this.seagull) {
        this.gull.position.set(this.kiteX + Math.sin(this.windT * 3) * 2, this.kiteY + 1.2, this.kiteZ + Math.cos(this.windT * 3) * 2);
        this.gull.rotation.y = this.windT * 3;
      }
    }
    const p = this.game.player.position;
    if (!this.active) {
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36 && !this.game.player.vehicle && !this.game.dead) {
        this.setHud(this.hoursOpen() ? `MOON KITE - 4 gusts for ${PAY.gig} dollars` : `MOON KITE ${OPEN_H}:00-${CLOSE_H}:00`);
        if (this.hoursOpen()) this.offerAt(CX, CZ, 'moon-kite-start', `Ride the evening wind - ${PAY.gig} dollars`, 0, () => this.begin(false));
      } else this.setHud('');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(false, 'The wind died'); return; }
    this.game.frameBlips.push(this.blip);
    const g = GATES[this.idx];
    const gLabel = this.seagull ? 'Trade a chip for the line' : this.lull[this.idx] ? 'Dip the board in the lull' : gust ? 'Catch the gust!' : 'Wait for a gust...';
    this.setHud(`${g.name} ${this.caught}/4 - ${Math.ceil(this.timeLeft)}s - ${gLabel}`);
    if (this.seagull) this.offerAt(g.x, g.z, 'moon-kite-chip', `Trade a chip (${PAY.petty} dollars) for the line`, HOLD, () => this.tradeChip());
    else if (this.lull[this.idx]) this.offerAt(g.x, g.z, 'moon-kite-dip', 'Dip the board in the lull', HOLD, () => this.catchGate());
    else this.offerAt(g.x, g.z, 'moon-kite-gust', gust ? 'Catch the gust!' : 'Catch a gust (wait for one)', HOLD, () => this.catchGate());
    if (this.instructor) {
      this.instructor.object.position.set(CX + 2.5 + Math.sin(this.windT * 0.4) * 1.2, this.base, CZ + 2);
      this.instructor.object.rotation.y = -Math.PI / 2 + Math.sin(this.windT * 0.4) * 0.2;
    }
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.moonMat.dispose();
    this.hud?.remove();
    delete (this.game as any).moonKiteSurf;
  }
}
