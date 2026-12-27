// clearing: 24
/**
 * S2625 Cloud Shadow Catch - the sky moves the target.
 * The fun is: a target that only exists in shade - the ring only counts
 * clean while a cloud shadow covers it, so you wait for the shadow, not
 * for a timer. One cloud drifts over a forest clearing at 65 m; its
 * ground shadow is projected with the real sun direction, so the shade
 * sweeps the field on its own. Entry PAY.petty, 4 minutes, 4 rings:
 * hold at a ring in shade for a clean catch, hold in sun and the catch
 * still lands but costs PAY.petty and spoils the flawless bonus.
 * 4 catches pays PAY.job, 4 with no sunny catch pays PAY.score.
 * Perf: 4 inst rings (one batch), 1 cloud puff set, shade check 1 Hz,
 * skip when camera > 300 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CloudPuffs } from '../render/CloudPuffs';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { keyHint } from '../ui/KeyHint';

const CX = -300, CZ = -2250;
const NEAR = 300;
const DURATION = 240;
const OPEN_H = 10, CLOSE_H = 16;
const CLOUD_H = 65;
const CLOUD_R = 16; // puff radius; shadow radius is close to this
const HOLD_S = 1.2;
const CATCH_FILE = '/assets/audio/kenney-digital-audio/confirm_001.ogg';
const SUNNY_FILE = '/assets/audio/kenney-impact-sounds/bonk_001.ogg';

const STALL: readonly [number, number] = [CX + 2, CZ - 16];
const RINGS: readonly (readonly [number, number])[] = [
  [CX - 11, CZ], [CX + 11, CZ], [CX, CZ - 11], [CX, CZ + 11],
];
const RING_IDLE = 0xffb35c, RING_SHADED = 0x35e8ff, RING_DONE = 0x3fdc7a, RING_SUNNY = 0xff5040;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _pos = new THREE.Vector3();

const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, col = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = col.r; a[i * 3 + 1] = col.g; a[i * 3 + 2] = col.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
function part(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0): THREE.BufferGeometry {
  const g = flat(geo);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return tint(g, hex);
}

export class CloudShadowCatch implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private rings!: InstBatch;
  private shadow!: InstHandle;
  private stallRing!: InstHandle;
  private arrow!: InstHandle;
  private clouds: CloudPuffs;
  private mergedGeo: THREE.BufferGeometry | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e8ff', size: 8 };
  private disposed = false;
  private baseY = 104.3;

  private running = false;
  private timeLeft = DURATION;
  private resolved = [false, false, false, false];
  private shaded = [false, false, false, false];
  private caught = 0;
  private flawed = false;
  private cloudA = 0.6; // angle of the cloud around the clearing
  private cloudX = CX;
  private cloudZ = CZ - 20;
  private shadowX = CX;
  private shadowZ = CZ;
  private lastShadowX = NaN;
  private lastShadowZ = NaN;
  private shadeAcc = 0;

  constructor(private game: Game) {
    (game as any).cloudShadowCatch = this;
    this.group.name = 'cloud-shadow-catch';
    try { const y = game.city?.heightAt(CX, CZ); if (typeof y === 'number' && Number.isFinite(y)) this.baseY = y; } catch { /* fallback */ }
    game.gfx.scene.add(this.group);
    this.build();
    this.rings = inst.batch('ring', RINGS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.9, 1.9, 1.9), color: RING_IDLE });
    for (let i = 0; i < RINGS.length; i++) {
      _m.makeTranslation(RINGS[i][0], this.yAt(RINGS[i][0], RINGS[i][1]) + 0.15, RINGS[i][1]);
      this.rings.setMatrixAt(i, _m);
    }
    this.shadow = inst.add('shadow', { x: CX, y: this.baseY + 0.08, z: CZ, scale: CLOUD_R, color: 0x000000, owner: this.group });
    this.stallRing = inst.add('ring', { x: STALL[0], y: this.yAt(STALL[0], STALL[1]) + 0.15, z: STALL[1], scale: 2.4, color: 0x35e8ff, owner: this.group });
    this.arrow = inst.add('arrow', { x: CX, y: this.baseY + 3.4, z: CZ, scale: 1.4, color: 0x35e8ff, owner: this.group, visible: false });
    this.clouds = new CloudPuffs(this.group, 1, 11);
    this.clouds.mesh.userData.hero = true;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'cloudshadow', name: 'CLOUD SHADOW', glyph: 'C', bg: '#1a6a8a',
      rows: () => [
        { t: 'Cloud Shadow Catch', s: this.running ? `${this.caught}/4 caught - ${Math.ceil(this.timeLeft)}s left` : `Open ${OPEN_H}:00-${CLOSE_H}:00, entry ${PAY.petty} dollars`, c: '#35e8ff' },
        { t: 'Start a run', s: this.running ? 'Catch live' : `Catch rings only in cloud shade - finish pays ${PAY.job} dollars`, act: () => this.start() },
      ],
    });
  }

  private yAt(x: number, z: number): number {
    try { const y = this.game.city?.heightAt(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat */ }
    return this.baseY;
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // Flat clearing pad; pines ring it outside 24 m (the clearing itself stays open).
    parts.push(part(new THREE.CylinderGeometry(22, 22, 0.12, 28), 0x7a8a55, CX, this.yAt(CX, CZ) + 0.06, CZ));
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 + 0.3;
      const x = CX + Math.cos(a) * (27 + (i % 3) * 2), z = CZ + Math.sin(a) * (27 + (i % 3) * 2);
      const y = this.yAt(x, z), h = 7 + (i % 3);
      parts.push(part(new THREE.CylinderGeometry(0.35, 0.5, 2.2, 7), 0x5a3d22, x, y + 1.1, z));
      parts.push(part(new THREE.ConeGeometry(2.6, h, 8), 0x2a4d26, x, y + 2 + h / 2, z));
      parts.push(part(new THREE.ConeGeometry(1.8, h * 0.7, 8), 0x35602f, x, y + 2 + h * 0.85, z));
    }
    // Low bushes and stones inside the tree line, well clear of the ring spots.
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + 0.9;
      const x = CX + Math.cos(a) * 19.5, z = CZ + Math.sin(a) * 19.5;
      parts.push(part(new THREE.ConeGeometry(1.1, 1.6, 7), 0x3f6b34, x, this.yAt(x, z) + 0.8, z));
      parts.push(part(new THREE.DodecahedronGeometry(0.55, 0), 0x8a8a82, x + 1.4, this.yAt(x, z) + 0.3, z - 1.1));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.mergedGeo = geo;
      this.group.add(mesh);
    }
    props.add(this.group, 'stall', { x: STALL[0], y: this.yAt(STALL[0], STALL[1]), z: STALL[1], rotY: Math.PI, text: 'CLOUD SHADOW', color: 0x35e8ff });
    props.add(this.group, 'lamp', { x: STALL[0] - 6, y: this.yAt(STALL[0] - 6, STALL[1] + 1), z: STALL[1] + 1, color: 0x9feaff });
    props.add(this.group, 'floodlight', { x: STALL[0] + 6, y: this.yAt(STALL[0] + 6, STALL[1] + 1), z: STALL[1] + 1, rotY: Math.PI, color: 0x35e8ff });
    props.add(this.group, 'tent', { x: CX - 19, y: this.yAt(CX - 19, CZ + 13), z: CZ + 13, rotY: 0.5, color: 0x35e8ff });
    props.add(this.group, 'crates', { x: STALL[0] - 5, y: this.yAt(STALL[0] - 5, STALL[1] - 1), z: STALL[1] - 1, rotY: 0.4, color: 0x8a6a3a });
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

  /** Ground shadow of the cloud, projected along the real sun direction. */
  private projectShadow() {
    const gfx = this.game.gfx;
    if (gfx.elev < 0.12 || gfx.sunDir.y < 0.12) { this.shadowX = this.cloudX + 9999; this.shadowZ = this.cloudZ; return; }
    const k = CLOUD_H / gfx.sunDir.y;
    this.shadowX = this.cloudX - gfx.sunDir.x * k;
    this.shadowZ = this.cloudZ - gfx.sunDir.z * k;
  }

  private shadowRadius(): number {
    const wx = (this.game as any).weather;
    return (wx?.cur?.cloud ?? 0.3) > 0.7 ? CLOUD_R + 3 : CLOUD_R;
  }

  private isShaded(i: number): boolean {
    const r = this.shadowRadius();
    const dx = RINGS[i][0] - this.shadowX, dz = RINGS[i][1] - this.shadowZ;
    return dx * dx + dz * dz <= r * r;
  }

  start() {
    if (this.running) return;
    if (!charge(this.game, PAY.petty, 'cloud shadow catch entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.resolved = [false, false, false, false];
    this.caught = 0; this.flawed = false; this.timeLeft = DURATION;
    for (let i = 0; i < RINGS.length; i++) this.rings.setColorAt(i, _c.setHex(this.shaded[i] ? RING_SHADED : RING_IDLE));
    this.running = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'cloud-shadow-catch', text: 'Cloud Shadow Catch: catch rings only in the cloud shadow' });
    this.game.hud.toast('CLOUD SHADOW CATCH', `${keyHint('E', true)} at a ring only while it is shaded - watch the shadow`);
    this.setHud('WATCH THE SHADOW - IT MOVES ON ITS OWN');
  }

  stop(ok = false) {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'cloud-shadow-catch' });
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'cloud shadow catch complete' });
      this.game.hud.toast('ALL 4 CAUGHT!', `+${PAY.job} dollars`);
      if (!this.flawed) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'cloud shadow catch flawless' });
        this.game.hud.toast('FLAWLESS SHADE', `+${PAY.score} dollars - not one sunny catch`);
      }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'cloud-shadow-catch' });
    }
  }

  private resolve(i: number) {
    if (!this.running || this.resolved[i]) return;
    this.projectShadow();
    this.resolved[i] = true;
    _pos.set(RINGS[i][0], this.yAt(RINGS[i][0], RINGS[i][1]) + 1, RINGS[i][1]);
    if (this.isShaded(i)) {
      this.caught++;
      this.rings.setColorAt(i, _c.setHex(RING_DONE));
      (this.game as any).audio?.play(CATCH_FILE, { volume: 0.6, position: _pos });
      this.game.hud.toast(`SHADED CATCH ${this.caught}/4`, 'Caught in the shadow - wait for the next one');
    } else {
      this.flawed = true;
      this.rings.setColorAt(i, _c.setHex(RING_SUNNY));
      const lost = takeUpTo(this.game, PAY.petty, 'sunny catch');
      this.game.wanted.addHeat(10);
      (this.game as any).audio?.play(SUNNY_FILE, { volume: 0.6, position: _pos });
      this.game.hud.toast('SUNNY CATCH!', lost > 0 ? `-${lost} dollars - wait for shade next time` : 'No cash to take - wait for shade next time');
    }
    if (this.resolved.every((r) => r)) this.stop(true);
  }

  private refreshShade() {
    this.projectShadow();
    for (let i = 0; i < RINGS.length; i++) {
      const s = this.isShaded(i);
      if (s !== this.shaded[i]) {
        this.shaded[i] = s;
        if (!this.resolved[i]) this.rings.setColorAt(i, _c.setHex(s ? RING_SHADED : RING_IDLE));
      }
    }
    // Arrow over the first unresolved shaded ring, so the shade is readable at a glance.
    let target = -1;
    for (let i = 0; i < RINGS.length; i++) if (!this.resolved[i] && this.shaded[i]) { target = i; break; }
    if (target >= 0) {
      this.arrow.set(RINGS[target][0], this.yAt(RINGS[target][0], RINGS[target][1]) + 3.4, RINGS[target][1], 1.4);
      this.arrow.setVisible(true);
    } else this.arrow.setVisible(false);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    // The cloud always drifts (even when idle), so the shadow arrives on its own.
    const wx = (this.game as any).weather;
    const wind = typeof wx?.cur?.wind === 'number' ? wx.cur.wind : 0.15;
    this.cloudA += d * (0.11 + wind * 0.03);
    this.cloudX = CX + Math.cos(this.cloudA) * 21;
    this.cloudZ = CZ + Math.sin(this.cloudA) * 17;
    this.clouds.set(0, this.cloudX, this.baseY + CLOUD_H, this.cloudZ, CLOUD_R, 1);
    this.clouds.update(this.game.gfx);
    this.projectShadow();
    if (Math.abs(this.shadowX - this.lastShadowX) > 0.3 || Math.abs(this.shadowZ - this.lastShadowZ) > 0.3) {
      this.shadow.set(this.shadowX, this.yAt(this.shadowX, this.shadowZ) + 0.08, this.shadowZ, this.shadowRadius());
      this.lastShadowX = this.shadowX; this.lastShadowZ = this.shadowZ;
    }
    // 1 Hz shade check drives ring colours and the arrow.
    this.shadeAcc += d;
    if (this.shadeAcc >= 1) { this.shadeAcc = 0; this.refreshShade(); }

    const p = this.game.player?.position;
    if (!p || this.game.dead) { if (!this.running) this.setHud(''); return; }
    if (!this.running) {
      if (this.open() && !this.game.player.vehicle && (p.x - STALL[0]) ** 2 + (p.z - STALL[1]) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'cloud-shadow-start', x: STALL[0], y: this.yAt(STALL[0], STALL[1]) + 1, z: STALL[1], r: 6, priority: 3,
          label: `Cloud Shadow Catch - ${PAY.petty} dollars entry, 4 minutes`,
          act: () => this.start(),
        });
        this.setHud(`CLOUD SHADOW ${OPEN_H}:00-${CLOSE_H}:00 - CATCH RINGS ONLY IN SHADE`);
      } else this.setHud('');
      return;
    }
    this.game.frameBlips.push(this.blip);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(false); return; }
    if (this.game.player.vehicle) { this.setHud(`CLOUD SHADOW - ON FOOT ONLY  ${this.caught}/4`); return; }
    // Offer the nearest unresolved ring in reach; hold only lands while shaded (checked again in resolve()).
    let best = -1, bestD = 4.5 * 4.5;
    for (let i = 0; i < RINGS.length; i++) {
      if (this.resolved[i]) continue;
      const dd = (p.x - RINGS[i][0]) ** 2 + (p.z - RINGS[i][1]) ** 2;
      if (dd < bestD) { bestD = dd; best = i; }
    }
    if (best >= 0) {
      (this.game as any).interact?.offer({
        id: `cloud-shadow-ring-${best}`, x: RINGS[best][0], y: this.yAt(RINGS[best][0], RINGS[best][1]) + 1, z: RINGS[best][1], r: 4.5, priority: 6, hold: HOLD_S,
        label: this.shaded[best] ? 'HOLD - SHADED! Catch the ring!' : `HOLD - sunny catch costs ${PAY.petty} dollars`,
        act: () => this.resolve(best),
      });
    }
    const mm = Math.floor(this.timeLeft / 60), ss = Math.floor(this.timeLeft % 60);
    this.setHud(`CLOUD SHADOW ${mm}:${String(ss).padStart(2, '0')} - ${this.caught}/4 CAUGHT${this.flawed ? ' - SUNNY ON RECORD' : ''} - WAIT FOR SHADE`);
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      caught: this.caught,
      flawed: this.flawed,
      shaded: [...this.shaded],
      timeLeft: Math.round(this.timeLeft),
      cloudX: Math.round(this.cloudX),
      cloudZ: Math.round(this.cloudZ),
      shadowX: Math.round(this.shadowX),
      shadowZ: Math.round(this.shadowZ),
      open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.clouds.dispose();
    this.mergedGeo?.dispose();
    this.rings.dispose();
    this.shadow.remove();
    this.stallRing.remove();
    this.arrow.remove();
    this.hud?.remove();
    delete (this.game as any).cloudShadowCatch;
  }
}
