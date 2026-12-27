import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 575, CZ = -1158;
const SX = 587, SZ = -1158;
const NEAR = 300;
const OPEN_H = 10, CLOSE_H = 16;
const RUN_TIME = 300;
const GOAL = 4;
const HIT_TOL = 0.12;
const WINDOW_HALF = 0.28;
const WINDOW_OFFS = [-0.22, -0.08, 0.06, 0.2];
const FLASH_RANGE = 7;

interface Target {
  x: number; z: number; y: number; bearing: number; dist: number;
  idealSun: number; hit: boolean; ring: InstHandle; orb: InstHandle; idx: number;
}

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  if (n.hasAttribute('uv')) n.deleteAttribute('uv');
  return n;
}
function put(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z); return g;
}
function angDiff(a: number, b: number): number {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}
function sunAzimuth(h: number): number {
  return (Math.PI * (h - 6) / 12 + Math.PI * 3) % (Math.PI * 2);
}

export class SignalMirrorFlash implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private targets: Target[] = [];
  private pivot = new THREE.Group();
  private plateMat = mats.unique({ color: 0xdfe9f2, metalness: 0.9, roughness: 0.12, emissive: 0x6688aa, emissiveIntensity: 0.25 });
  private mirrorYaw = 0;
  private running = false;
  private left = RUN_TIME;
  private hits = 0;
  private checkAcc = 0;
  private flashT = 0;
  private flashOrb: InstHandle | null = null;
  private startRing: InstHandle | null = null;
  private bestIdx = -1;
  private bestAlign = 0;
  private geo: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: SX, z: SZ, color: '#ffd23f', size: 9 };

  constructor(private game: Game) {
    (game as any).signalMirrorFlash = this;
    this.group.name = 'signal-mirror-flash';
    this.game.gfx.scene.add(this.group);
    this.buildStation();
    this.buildMirror();
    this.flashOrb = inst.add('orb', { x: SX, y: 2, z: SZ, scale: 2.4, color: 0xffffff, owner: this.group });
    this.flashOrb.setVisible(false);
    this.startRing = inst.add('ring', { x: SX, y: this.ground(SX, SZ) + 0.08, z: SZ, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { /* hud optional */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 93;
  }

  private buildStation() {
    const gy = this.ground(SX, SZ);
    props.add(this.group, 'gantry', { x: SX - 2, z: SZ, rotY: Math.PI / 2, text: 'FLASH', color: 0xffd23f });
    props.add(this.group, 'crates', { x: SX + 3.2, z: SZ + 2.6, rotY: -0.35, color: 0xb98a4a });
    props.add(this.group, 'crates', { x: SX - 3.4, z: SZ + 2.2, rotY: 0.3, color: 0x8a6a3a });
    props.add(this.group, 'barrels', { x: SX + 4.4, z: SZ - 1.6, rotY: 0.2, color: 0x2f7a6a });
    props.add(this.group, 'lamp', { x: SX - 3.8, z: SZ - 2.4, rotY: 0.4 });
    props.add(this.group, 'neon', { x: SX, y: gy + 4.2, z: SZ - 2.2, rotY: Math.PI / 2, text: 'FLASH', color: 0xffd23f });
    props.add(this.group, 'floodlight', { x: SX + 5.4, z: SZ + 3.2, rotY: Math.PI });
    props.add(this.group, 'bench', { x: SX - 1.6, z: SZ + 3.6, rotY: Math.PI / 2 });
  }

  private buildMirror() {
    const gy = this.ground(SX, SZ);
    const parts: THREE.BufferGeometry[] = [];
    const legL = new THREE.CylinderGeometry(0.06, 0.08, 1.5, 8);
    parts.push(tint(flat(put(legL, -0.32, 0.75, 0, 0, 0, 0.22)), 0x3a4149));
    const legR = new THREE.CylinderGeometry(0.06, 0.08, 1.5, 8);
    parts.push(tint(flat(put(legR, 0.32, 0.75, 0, 0, 0, -0.22)), 0x3a4149));
    const cross = new THREE.BoxGeometry(0.9, 0.1, 0.14);
    parts.push(tint(flat(put(cross, 0, 1.28, 0)), 0x22262c));
    const frame = new THREE.BoxGeometry(1.15, 1.15, 0.08);
    parts.push(tint(flat(put(frame, 0, 1.95, 0, 0, 0, 0)), 0x232a33));
    const trim = new THREE.BoxGeometry(1.24, 0.08, 0.12);
    parts.push(tint(flat(put(trim, 0, 2.55, 0)), 0xffd23f));
    const trim2 = new THREE.BoxGeometry(1.24, 0.08, 0.12);
    parts.push(tint(flat(put(trim2, 0, 1.35, 0)), 0xffd23f));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geo.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.5 }));
      mesh.position.set(SX, gy, SZ);
      mesh.castShadow = false;
      this.group.add(mesh);
    }
    const plateGeo = new THREE.CircleGeometry(0.46, 20);
    this.geo.push(plateGeo);
    const plate = new THREE.Mesh(plateGeo, this.plateMat);
    plate.position.set(0, 1.95, 0.06);
    plate.castShadow = false;
    this.pivot.add(plate);
    this.pivot.position.set(SX, gy, SZ);
    this.group.add(this.pivot);
  }

  private buildTargets(startSun: number) {
    for (const t of this.targets) { t.ring.remove(); t.orb.remove(); }
    this.targets.length = 0;
    for (let i = 0; i < GOAL; i++) {
      const dist = 55 + i * 12;
      const idealSun = startSun + WINDOW_OFFS[i];
      const bearing = idealSun - Math.PI;
      const x = SX + Math.sin(bearing) * dist;
      const z = SZ + Math.cos(bearing) * dist;
      const y = this.ground(x, z);
      const ring = inst.add('ring', { x, y: y + 0.12, z, scale: 2.2, color: 0xffd23f, owner: this.group });
      const orb = inst.add('orb', { x, y: y + 2.2, z, scale: 0.9, color: 0xffd23f, owner: this.group });
      this.targets.push({ x, z, y, bearing, dist, idealSun, hit: false, ring, orb, idx: i });
    }
  }

  private idealYaw(t: Target, sun: number): number {
    return (sun + t.bearing) / 2;
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private nearStation(): boolean {
    const p = this.game.player.position;
    return (p.x - SX) ** 2 + (p.z - SZ) ** 2 < FLASH_RANGE * FLASH_RANGE;
  }

  start() {
    if (this.running || this.disposed) return;
    if (!this.inHours()) { this.game.hud.toast('MIRROR CLOSED', `Flash runs ${OPEN_H}:00-${CLOSE_H}:00, when the sun is high`); return; }
    if (this.game.player.vehicle || this.game.dead) return;
    this.running = true;
    this.left = RUN_TIME; this.hits = 0; this.checkAcc = 0; this.bestIdx = -1;
    this.mirrorYaw = 0;
    this.buildTargets(sunAzimuth(this.game.gfx.timeOfDay));
    this.game.bus.emit('mission', { kind: 'start', id: 'signal-mirror-flash', text: `Flash ${GOAL} targets - angle the mirror to the sun` });
    this.game.hud.toast('SIGNAL MIRROR', `Angle the mirror, flash ${GOAL} targets in ${RUN_TIME / 60} min`);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
  }

  busy(): boolean { return this.running; }

  private endRun(ok: boolean) {
    this.running = false;
    this.setHud('');
    for (const t of this.targets) { t.ring.setColor(0x888888); t.orb.setColor(0x888888); }
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'signal mirror flash' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'signal-mirror-flash' });
      this.game.hud.toast('ALL TARGETS FLASHED', `${GOAL} clean hits - +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'signal-mirror-flash' });
      this.game.hud.toast('MIRROR RUN OVER', `${this.hits}/${GOAL} targets flashed`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private alignmentCheck() {
    const sun = sunAzimuth(this.game.gfx.timeOfDay);
    let bestDiff = 1e9;
    this.bestIdx = -1; this.bestAlign = 0;
    for (const t of this.targets) {
      if (t.hit) { t.ring.setColor(0x3cdc5a); t.orb.setColor(0x3cdc5a); continue; }
      const d = Math.abs(angDiff(this.mirrorYaw, this.idealYaw(t, sun)));
      const inWindow = Math.abs(angDiff(sun, t.idealSun)) <= WINDOW_HALF;
      if (d < bestDiff) { bestDiff = d; this.bestIdx = t.idx; this.bestAlign = Math.max(0, Math.min(1, 1 - d / 0.5)); }
      t.ring.setColor(d <= HIT_TOL && inWindow ? 0x3cdc5a : inWindow ? 0xffd23f : 0xff7a3c);
      t.orb.setColor(d <= HIT_TOL && inWindow ? 0x3cdc5a : inWindow ? 0xffd23f : 0xff7a3c);
    }
  }

  private flash() {
    if (!this.running || this.disposed) return;
    const p = this.game.player.position;
    this.flashT = 0.25;
    if (this.flashOrb) {
      this.flashOrb.set(SX, this.ground(SX, SZ) + 2.2, SZ, 3);
      this.flashOrb.setVisible(true);
    }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(SX, 2, SZ) }); } catch { /* sound optional */ }
    const sun = sunAzimuth(this.game.gfx.timeOfDay);
    let best: Target | null = null; let bestDiff = 1e9;
    for (const t of this.targets) {
      if (t.hit) continue;
      const d = Math.abs(angDiff(this.mirrorYaw, this.idealYaw(t, sun)));
      if (d < bestDiff) { bestDiff = d; best = t; }
    }
    if (!best) return;
    if (Math.abs(angDiff(sun, best.idealSun)) > WINDOW_HALF) {
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('WINDOW MISSED', 'Sun moved off that target -10 s. Pick another target');
      return;
    }
    if (bestDiff <= HIT_TOL) {
      best.hit = true; this.hits++;
      best.ring.setColor(0x3cdc5a); best.orb.setColor(0x3cdc5a);
      this.game.hud.toast(`TARGET ${this.hits}/${GOAL}`, 'Clean flash - the mirror lined up');
      if (this.hits >= GOAL) this.endRun(true);
    } else {
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('GLARE MISS', 'Mirror was off line - blinded for nothing, -10 s');
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.running) this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const inH = this.inHours();
    if (!this.running && inH && !this.game.player.vehicle && !this.game.dead &&
      (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'signal-mirror-flash-start', x: SX, y: 1, z: SZ, r: 5, priority: 3,
        label: `Flash ${GOAL} targets - ${PAY.big} dollars`,
        act: () => this.start(),
      });
      this.setHud(`MIRROR FLASH - ${GOAL} targets, ${OPEN_H}:00-${CLOSE_H}:00`);
      this.game.frameBlips.push(this.blip);
    } else if (!this.running) this.setHud('');
    if (this.running) {
      this.left -= dt;
      if (this.left <= 0) { this.endRun(false); return; }
      this.checkAcc += dt;
      if (this.checkAcc >= 1) { this.checkAcc = 0; this.alignmentCheck(); }
      if (!this.game.player.vehicle && !this.game.dead && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 100) {
        const ax = this.game.input.axis('KeyA', 'KeyD');
        if (ax !== 0) this.mirrorYaw += ax * 1.2 * d;
      }
      if (!this.game.player.vehicle && !this.game.dead && this.nearStation()) {
        (this.game as any).interact?.offer({
          id: 'signal-mirror-flash-flash', x: SX, y: 1, z: SZ, r: FLASH_RANGE, priority: 4,
          label: this.bestIdx >= 0 ? `Flash mirror - align ${Math.round(this.bestAlign * 100)}%` : 'Flash mirror',
          act: () => this.flash(),
        });
      }
      const secs = Math.max(0, Math.ceil(this.left));
      const next = this.bestIdx >= 0 ? ` - target ${this.bestIdx + 1} align ${Math.round(this.bestAlign * 100)}%` : '';
      this.setHud(`FLASH ${this.hits}/${GOAL} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left${next}`);
      this.game.frameBlips.push(this.blip);
    }
    this.pivot.rotation.y = this.mirrorYaw;
    if (this.flashT > 0) {
      this.flashT -= dt;
      if (this.flashT <= 0 && this.flashOrb) this.flashOrb.setVisible(false);
    }
    if (this.startRing) this.startRing.setVisible(!this.running && inH);
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, hits: this.hits, goal: GOAL,
      left: Math.ceil(this.left), hour: this.game.gfx.timeOfDay, inHours: this.inHours(),
      mirrorYaw: Math.round(this.mirrorYaw * 100) / 100, bestIdx: this.bestIdx,
      bestAlign: Math.round(this.bestAlign * 100) / 100,
      targets: this.targets.map((t) => ({ idx: t.idx, hit: t.hit, x: Math.round(t.x), z: Math.round(t.z) })),
      station: { x: SX, z: SZ, y: Math.round(this.ground(SX, SZ) * 10) / 10 },
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.flashOrb?.remove();
    this.startRing?.remove();
    for (const t of this.targets) { t.ring.remove(); t.orb.remove(); }
    this.targets.length = 0;
    for (const g of this.geo) g.dispose();
    this.geo.length = 0;
    this.plateMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).signalMirrorFlash;
  }
}
