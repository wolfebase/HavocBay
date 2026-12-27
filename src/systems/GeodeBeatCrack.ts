// clearing: 24
/**
 * S2522 Geode Beat Crack - tap the rhythm, crack without shattering.
 * The fun is: a crack that listens - tapping a geode on the beat shown
 * by its ring cracks it clean, off-beat taps shatter it, so you listen
 * to the rock, not the hammer. Entry PAY.petty, 4 minutes, 4 geodes:
 * each clean crack banks PAY.petty, 4 cracks pays PAY.job, 4 cracks
 * with no shatter pays PAY.score; a shattered geode costs PAY.petty.
 * Perf: 4 inst geodes (one batch), 1 hammer, skip when camera > 300 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { keyHint } from '../ui/KeyHint';

const CX = 922, CZ = -1362;
const NEAR = 300;
const DURATION = 240;
const OPEN_H = 9, CLOSE_H = 18;
const WINDOW = 0.15; // seconds either side of a beat counts as on-beat
const TICK_FILE = '/assets/audio/kenney-digital-audio/pepSound2.ogg';
const CRACK_FILE = '/assets/audio/kenney-impact-sounds/impactGlass_light_001.ogg';
const SHATTER_FILE = '/assets/audio/kenney-impact-sounds/impactGlass_heavy_002.ogg';

const STALL: readonly [number, number] = [922, -1350];
// Diamond of geodes, each a faster beat than the last.
const GEODES: readonly (readonly [number, number])[] = [
  [913, -1362], [922, -1371], [931, -1362], [922, -1354],
];
const BPM = [72, 84, 96, 110];
const ROCK_COLOURS = [0x8a7a9a, 0x6f8a7a, 0x9a8a6a, 0x7a8a9e];
const RING_IDLE = 0x5a4a6a, RING_BEAT = 0xffd23f, RING_DONE = 0x3fdc7a, RING_SHAT = 0xff5040;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _pos = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, col = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = col.r; a[i * 3 + 1] = col.g; a[i * 3 + 2] = col.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0): THREE.BufferGeometry {
  const g = flat(geo);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return tint(g, hex);
}

export class GeodeBeatCrack implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private geodes!: InstBatch;
  private rings!: InstBatch;
  private crystals: InstHandle[] = [];
  private stallRing!: InstHandle;
  private hammer = new THREE.Group();
  private mergedGeo: THREE.BufferGeometry | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private disposed = false;
  private baseY = 87.3;

  private running = false;
  private timeLeft = DURATION;
  private order: number[] = [];
  private resolved = 0;
  private cracked = 0;
  private shattered = 0;
  private beatT = 0; // seconds since the last beat of the active geode
  private pulse = 0;
  private inWindow = false;
  private swingT = 0;

  constructor(private game: Game) {
    (game as any).geodeBeatCrack = this;
    this.group.name = 'geode-beat-crack';
    try { const y = game.city?.heightAt(CX, CZ); if (typeof y === 'number' && Number.isFinite(y)) this.baseY = y; } catch { /* fallback */ }
    game.gfx.scene.add(this.group);
    this.build();
    if (!inst.hasKind('geode-gbc')) {
      const geo = new THREE.IcosahedronGeometry(0.62, 1);
      const p = geo.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const s = 0.85 + 0.3 * ((Math.sin(i * 12.9898) * 43758.5453) % 1 + 1) % 1;
        p.setXYZ(i, p.getX(i) * s, p.getY(i) * s * 0.9, p.getZ(i) * s);
      }
      geo.computeVertexNormals();
      inst.defineKind('geode-gbc', geo, mats.std({ color: 0xffffff, roughness: 0.55, metalness: 0.05 }));
    }
    this.geodes = inst.batch('geode-gbc', GEODES.length, { owner: this.group });
    this.rings = inst.batch('ring', GEODES.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.7, 1.7, 1.7), color: RING_IDLE });
    for (let i = 0; i < GEODES.length; i++) {
      _m.makeTranslation(GEODES[i][0], this.yAt(GEODES[i][0], GEODES[i][1]) + 0.62, GEODES[i][1]);
      this.geodes.setMatrixAt(i, _m);
      this.geodes.setColorAt(i, _c.setHex(ROCK_COLOURS[i]));
      _m.makeTranslation(GEODES[i][0], this.yAt(GEODES[i][0], GEODES[i][1]) + 0.15, GEODES[i][1]);
      this.rings.setMatrixAt(i, _m);
    }
    for (let i = 0; i < GEODES.length; i++) {
      this.crystals.push(inst.add('orb', { x: GEODES[i][0], y: this.yAt(GEODES[i][0], GEODES[i][1]) + 1.3, z: GEODES[i][1], scale: 0.22, color: 0x6ef2ff, owner: this.group, visible: false }));
    }
    this.stallRing = inst.add('ring', { x: STALL[0], y: this.yAt(STALL[0], STALL[1]) + 0.15, z: STALL[1], scale: 2.4, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'geode', name: 'GEODE CRACK', glyph: 'G', bg: '#5a4a6a',
      rows: () => [
        { t: 'Geode Beat Crack', s: this.running ? `${this.cracked}/4 cracked - ${Math.ceil(this.timeLeft)}s left` : `Open ${OPEN_H}:00-${CLOSE_H}:00, entry ${PAY.petty} dollars`, c: '#ffd23f' },
        { t: 'Start a run', s: this.running ? 'Run live' : `Tap on the beat, finish pays ${PAY.job} dollars`, act: () => this.start() },
      ],
    });
  }

  private yAt(x: number, z: number): number {
    try { const y = this.game.city?.heightAt(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat */ }
    return this.baseY;
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // Pines ringing the clearing (trees cleared 24 m by the feature itself).
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 + 0.3;
      const x = CX + Math.cos(a) * (27 + (i % 3) * 2), z = CZ + Math.sin(a) * (27 + (i % 3) * 2);
      const y = this.yAt(x, z), h = 7 + (i % 3);
      parts.push(part(new THREE.CylinderGeometry(0.35, 0.5, 2.2, 7), 0x5a3d22, x, y + 1.1, z));
      parts.push(part(new THREE.ConeGeometry(2.6, h, 8), 0x2a4d26, x, y + 2 + h / 2, z));
      parts.push(part(new THREE.ConeGeometry(1.8, h * 0.7, 8), 0x35602f, x, y + 2 + h * 0.85, z));
    }
    // Stump under the hammer and a flat clearing pad of rock dust.
    parts.push(part(new THREE.CylinderGeometry(0.55, 0.7, 0.8, 9), 0x6b4a26, CX + 4, this.yAt(CX + 4, CZ - 3) + 0.4, CZ - 3));
    parts.push(part(new THREE.CylinderGeometry(2.2, 2.2, 0.12, 18), 0x8a7a5e, CX, this.yAt(CX, CZ) + 0.06, CZ));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.mergedGeo = geo;
      this.group.add(mesh);
    }
    // Hammer: handle + head, pivoting at the stump top.
    const hParts = [
      part(new THREE.CylinderGeometry(0.07, 0.09, 1.1, 8), 0x8a5a30, 0, 0.55, 0),
      part(new THREE.BoxGeometry(0.55, 0.22, 0.22), 0x9aa2ad, 0, 1.12, 0),
      part(new THREE.BoxGeometry(0.12, 0.3, 0.26), 0x5a626c, -0.32, 1.12, 0),
      part(new THREE.BoxGeometry(0.12, 0.3, 0.26), 0x5a626c, 0.32, 1.12, 0),
    ];
    const hGeo = mergeGeometries(hParts, false);
    hParts.forEach((g) => g.dispose());
    if (hGeo) {
      const hMesh = new THREE.Mesh(hGeo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.4 }));
      hMesh.castShadow = false;
      this.hammer.add(hMesh);
      this.hammer.position.set(CX + 4, this.yAt(CX + 4, CZ - 3) + 0.8, CZ - 3);
      this.hammer.rotation.y = 0.6;
      this.group.add(this.hammer);
    }
    const sy = this.yAt(STALL[0], STALL[1]);
    props.add(this.group, 'stall', { x: STALL[0], y: sy, z: STALL[1], rotY: Math.PI, text: 'GEODE BEAT', color: 0x8a6a9a });
    props.add(this.group, 'lamp', { x: STALL[0] - 6, y: this.yAt(STALL[0] - 6, STALL[1] + 1), z: STALL[1] + 1, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: STALL[0] + 6, y: this.yAt(STALL[0] + 6, STALL[1] + 1), z: STALL[1] + 1, rotY: Math.PI, color: 0x9feaff });
    props.add(this.group, 'neon', { x: STALL[0], y: sy + 4.2, z: STALL[1] - 2.2, text: 'CRACK', color: 0xffc93c });
    props.add(this.group, 'crates', { x: STALL[0] - 5, y: this.yAt(STALL[0] - 5, STALL[1] - 1), z: STALL[1] - 1, rotY: 0.4, color: 0x8a6a3a });
    props.add(this.group, 'bench', { x: CX - 5, y: this.yAt(CX - 5, CZ - 8), z: CZ - 8, rotY: 0.5, color: 0x8a5a30 });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private activeGeode(): number { return this.order[this.resolved] ?? -1; }
  private interval(): number { const g = this.activeGeode(); return 60 / BPM[g < 0 ? 0 : g]; }

  start() {
    if (this.running) return;
    if (!charge(this.game, PAY.petty, 'geode beat crack entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.order = [0, 1, 2, 3];
    for (let i = this.order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = this.order[i]; this.order[i] = this.order[j]; this.order[j] = t;
    }
    this.resolved = 0; this.cracked = 0; this.shattered = 0;
    this.timeLeft = DURATION; this.beatT = 0; this.pulse = 0; this.inWindow = false;
    for (let i = 0; i < GEODES.length; i++) {
      this.geodes.handles[i].setVisible(true);
      this.rings.setColorAt(i, _c.setHex(RING_IDLE));
      this.crystals[i].setVisible(false);
    }
    this.running = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'geode-beat-crack', text: 'Geode Beat Crack: tap on the ring flash' });
    this.game.hud.toast('GEODE BEAT CRACK', `${keyHint('E', true)} when the ring flashes gold`);
    this.setHud('LISTEN - TAP WHEN THE RING FLASHES GOLD');
  }

  stop(ok = false) {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    if (ok && this.cracked >= GEODES.length) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'geode-beat-crack' });
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'geode beat crack complete' });
      this.game.hud.toast('ALL 4 CRACKED CLEAN', `+${PAY.job} dollars`);
      if (this.shattered === 0) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'geode beat crack flawless' });
        this.game.hud.toast('FLAWLESS EARS', `+${PAY.score} dollars - not one shatter`);
      }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'geode-beat-crack' });
    }
  }

  private tap() {
    if (!this.running) return;
    const g = this.activeGeode();
    if (g < 0) return;
    this.swingT = 0.35;
    const iv = this.interval();
    const dist = Math.min(this.beatT, iv - this.beatT);
    _pos.set(GEODES[g][0], this.yAt(GEODES[g][0], GEODES[g][1]) + 1, GEODES[g][1]);
    if (dist <= WINDOW) {
      this.cracked++;
      this.geodes.handles[g].setVisible(false);
      this.rings.setColorAt(g, _c.setHex(RING_DONE));
      this.crystals[g].setVisible(true);
      (this.game as any).audio?.play(CRACK_FILE, { volume: 0.6, position: _pos });
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'geode cracked clean' });
      this.game.hud.toast(`CLEAN CRACK ${this.cracked}/4`, `+${PAY.petty} dollars - crystal banked`);
    } else {
      this.shattered++;
      this.geodes.handles[g].setVisible(false);
      this.rings.setColorAt(g, _c.setHex(RING_SHAT));
      const lost = takeUpTo(this.game, PAY.petty, 'geode shattered');
      this.game.wanted.addHeat(10);
      (this.game as any).audio?.play(SHATTER_FILE, { volume: 0.6, position: _pos });
      this.game.hud.toast('SHATTERED!', lost > 0 ? `-${lost} dollars - off the beat` : 'Off the beat - the rock breaks');
    }
    this.resolved++;
    if (this.resolved >= GEODES.length) { this.stop(this.cracked >= GEODES.length); return; }
    this.beatT = 0; this.pulse = 0; this.inWindow = false;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    if (this.swingT > 0) {
      this.swingT -= d;
      const k = Math.max(0, this.swingT / 0.35);
      this.hammer.rotation.x = -Math.sin(k * Math.PI) * 0.9;
      if (this.swingT <= 0) this.hammer.rotation.x = 0;
    }
    const p = this.game.player?.position;
    if (!p || this.game.dead) { if (!this.running) this.setHud(''); return; }
    if (!this.running) {
      if (this.open() && !this.game.player.vehicle && (p.x - STALL[0]) ** 2 + (p.z - STALL[1]) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'geode-beat-start', x: STALL[0], y: this.yAt(STALL[0], STALL[1]) + 1, z: STALL[1], r: 6, priority: 3,
          label: `Geode Beat Crack - ${PAY.petty} dollars entry, 4 minutes`,
          act: () => this.start(),
        });
        this.setHud(`GEODE BEAT ${OPEN_H}:00-${CLOSE_H}:00 - TAP ON THE BEAT, 4 GEODES`);
      } else this.setHud('');
      return;
    }
    this.game.frameBlips.push(this.blip);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(false); return; }
    if (this.game.player.vehicle) { this.setHud(`GEODE BEAT - ON FOOT ONLY  ${this.cracked}/4`); return; }
    const g = this.activeGeode();
    if (g < 0) return;
    // Beat clock for the active geode only; the ring is the scoreboard.
    const iv = this.interval();
    this.beatT += d;
    if (this.beatT >= iv) {
      this.beatT -= iv;
      this.pulse = 1;
      _pos.set(GEODES[g][0], this.yAt(GEODES[g][0], GEODES[g][1]) + 1, GEODES[g][1]);
      (this.game as any).audio?.play(TICK_FILE, { volume: 0.45, rate: 0.9 + BPM[g] / 220, position: _pos });
    }
    this.pulse = Math.max(0, this.pulse - d * 3);
    const inWin = Math.min(this.beatT, iv - this.beatT) <= WINDOW;
    if (inWin !== this.inWindow) {
      this.inWindow = inWin;
      this.rings.setColorAt(g, _c.setHex(inWin ? RING_BEAT : RING_IDLE));
    }
    const scale = 1 + this.pulse * 0.35;
    _m.makeScale(scale, scale, scale);
    this.rings.setMatrixAt(g, _m);
    const gd = (p.x - GEODES[g][0]) ** 2 + (p.z - GEODES[g][1]) ** 2;
    if (gd < 36) {
      (this.game as any).interact?.offer({
        id: 'geode-beat-tap', x: GEODES[g][0], y: this.yAt(GEODES[g][0], GEODES[g][1]) + 1, z: GEODES[g][1], r: 6, priority: 5,
        label: inWin ? 'TAP NOW - ON THE BEAT!' : `Tap the geode - ${BPM[g]} beats a minute`,
        act: () => this.tap(),
      });
    }
    const mm = Math.floor(this.timeLeft / 60), ss = Math.floor(this.timeLeft % 60);
    this.setHud(`GEODE BEAT ${mm}:${String(ss).padStart(2, '0')} - ${this.cracked}/4 CRACKED, ${this.shattered} SHATTERED - TAP ON THE FLASH`);
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      cracked: this.cracked,
      shattered: this.shattered,
      timeLeft: Math.round(this.timeLeft),
      inWindow: this.inWindow,
      open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.mergedGeo?.dispose();
    this.geodes.dispose();
    this.rings.dispose();
    for (const c of this.crystals) c.remove();
    this.stallRing.remove();
    this.hud?.remove();
    delete (this.game as any).geodeBeatCrack;
  }
}
