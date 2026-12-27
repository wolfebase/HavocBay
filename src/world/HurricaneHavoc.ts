/**
 * S357/S1453 - Hurricane Havoc: a rare real-time event, not the weather
 * forever. At most one storm per ~45 real minutes (never sooner after a
 * page reload), 5 real minutes long, dark sky and heavy rain through
 * game.weather while it lasts, then the flood drains fully over 60 s.
 * Wind-blown rain around the player, tumbling debris, flood planes on
 * avenue z=0 and canal z=-287 rising to 0.9 m, and lamp glows flickering
 * in gusts. Rescue 12 stranded peds (hold E for 3 s, escort them to the
 * nearest shelter), run 5-minute sandbag shifts at shelter desks, and
 * avoid flood driving. Everything is pooled / instanced and hidden when
 * the storm is idle; the status line shows only near flooded water or a
 * stranded person. game.hurricane.start() still forces a full storm.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';

const STORM_T = 300, CLEAR_T = 60, RISE_T = 45;
const MIN_GAP = 2700; // at most one storm in about 45 real minutes (from its start)
const FIRST_MIN = 1500; // first auto storm 25-35 min after any (re)load, so a reload never storms right away
const SAVE_KEY = 'havocbay-hurricane';
const N_RAIN = 1800, N_DEBRIS = 60, N_GLOW = 48;
const SHELTERS: { x: number; z: number; name: string }[] = [
  { x: -246, z: 41, name: 'Rust Docks Shelter' },
  { x: 164, z: -82, name: 'Neon Strip Shelter' },
  { x: 41, z: 369, name: 'Sunset Shore Shelter' },
  { x: 262, z: 640, name: 'Pier Shelter' },
];
const STRANDED_SPOTS: [number, number][] = [
  [-164, 6], [-82, -8], [82, 8], [164, -6], [246, 6], [41, -272],
  [-123, -302], [82, -272], [205, -302], [-369, 41], [287, 369], [262, 700],
];
const easeIO = (t: number) => t * t * (3 - 2 * t);
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function box(parts: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(paint(flat(g), hex));
}

interface Stranded { x: number; z: number; state: 0 | 1 | 2; hold: number; pay: number; }
interface Debris { x: number; y: number; z: number; rx: number; rz: number; sp: number; sc: number; }

export class HurricaneHavoc implements System {
  private group = new THREE.Group();
  private rain!: THREE.Points;
  private rainPos = new Float32Array(N_RAIN * 3);
  private flood!: THREE.Mesh;
  private floodMat!: THREE.MeshStandardMaterial;
  private debris!: THREE.InstancedMesh;
  private deb: Debris[] = [];
  private kit!: THREE.Mesh;
  private people!: THREE.InstancedMesh;
  private glows!: THREE.Points;
  private glowPos = new Float32Array(N_GLOW * 3);
  private marker!: THREE.Mesh;
  private phase: 'idle' | 'storm' | 'clearing' = 'idle';
  private elapsed = 0;
  private level = 0;
  private nextAuto = Infinity;
  private weatherHeld = false;
  private prevWeather: string | null = null;
  private disposed = false;
  private lastStatus = '';
  private lastHint = '';
  private stranded: Stranded[] = [];
  private shiftsDone = 0;
  private shift: { shelter: number; idx: number; hold: number; left: number } | null = null;
  private soak = new WeakMap<object, number>();
  private damaged = new WeakSet<object>();
  private status!: HTMLDivElement;
  private hint!: HTMLDivElement;
  private tmpMat = new THREE.Matrix4();
  private tmpEuler = new THREE.Euler();
  private tmpQuat = new THREE.Quaternion();
  private tmpPos = new THREE.Vector3();
  private tmpScale = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).hurricane = this;
    this.group.name = 'hurricane-havoc';
    this.group.visible = false;
    this.nextAuto = this.loadNextAuto();
    game.gfx.scene.add(this.group);
    this.buildRain();
    this.buildFlood();
    this.buildKit();
    this.buildPeople();
    this.buildDebris();
    this.buildGlows();
    this.marker = new THREE.Mesh(
      new THREE.RingGeometry(1.2, 1.6, 24).rotateX(-Math.PI / 2),
      mats.basic({ color: 0xffd25a, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false }),
    );
    this.marker.name = 'hurricane-target-ring';
    this.marker.visible = false;
    this.group.add(this.marker);
    const host: HTMLElement | null = (() => {
      try { return this.game.hud.region('bc'); } catch { return document.getElementById('ui'); }
    })();
    if (host) {
      this.status = document.createElement('div');
      this.status.style.cssText = 'font-size:18px;font-weight:700;letter-spacing:1px;color:#bfe0ff;background:rgba(0,25,50,.55);padding:6px 12px;border-radius:8px;display:none;pointer-events:none;';
      host.appendChild(this.status);
      this.hint = document.createElement('div');
      this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#ffd25a;text-shadow:0 0 10px #000,0 2px 4px #000;pointer-events:none;display:none;text-align:center;white-space:nowrap;';
      host.appendChild(this.hint);
    }
  }

  private loadNextAuto(): number {
    let remaining = 0;
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}') as { lastStart?: number };
      if (Number.isFinite(s.lastStart)) remaining = Math.max(0, MIN_GAP - (Date.now() - (s.lastStart as number)) / 1000);
    } catch { /* first run / private mode */ }
    // Never sooner than FIRST_MIN after a load, and never inside the 45-minute gap from the last storm.
    return this.game.time + Math.max(FIRST_MIN + Math.random() * 600, remaining);
  }

  private saveLastStart() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ lastStart: Date.now() })); } catch { /* private mode */ }
  }

  private setStormWeather() {
    const w = (this.game as any).weather as { name?: string; auto?: boolean; setWeather?: (n: string, i?: boolean) => void } | undefined;
    if (!w?.setWeather) return;
    this.prevWeather = typeof w.name === 'string' && w.name !== 'storm' ? w.name : 'clear';
    w.auto = false;
    this.weatherHeld = true;
    w.setWeather('storm', true); // immediate: dark sky + heavy rain for the whole storm
  }

  private restoreWeather() {
    if (!this.weatherHeld) return;
    this.weatherHeld = false;
    const w = (this.game as any).weather as { name?: string; auto?: boolean; setWeather?: (n: string, i?: boolean) => void } | undefined;
    if (w?.setWeather) {
      if (!w.name || w.name === 'storm') w.setWeather(this.prevWeather ?? 'clear');
      w.auto = true;
    }
    this.prevWeather = null;
  }

  private setStatus(s: string) {
    if (s === this.lastStatus || !this.status) return;
    this.lastStatus = s;
    this.status.textContent = s;
    this.status.style.display = s ? '' : 'none';
  }

  private setHint(s: string) {
    if (s === this.lastHint || !this.hint) return;
    this.lastHint = s;
    this.hint.textContent = s;
    this.hint.style.display = s ? '' : 'none';
  }

  private nearFloodOrStranded(): boolean {
    if (this.level <= 0.02) return false;
    const p = this.game.player.position;
    if (this.depthAt(p.x, p.z) > 0.02) return true;
    for (const s of this.stranded) {
      if (s.state === 0 || s.state === 1) {
        const dx = p.x - s.x, dz = p.z - s.z;
        if (dx * dx + dz * dz < 1225) return true; // 35 m
      }
    }
    return false;
  }

  dispose() {
    this.disposed = true;
    this.restoreWeather();
    this.phase = 'idle'; this.level = 0;
    this.setStatus(''); this.setHint('');
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.floodMat?.dispose();
    this.status?.remove(); this.hint?.remove();
    delete (this.game as any).hurricane;
  }

  debug() {
    return {
      active: this.phase !== 'idle', visible: this.group.visible, phase: this.phase,
      stranded: this.stranded.filter((s) => s.state === 0).length,
      rescued: this.stranded.filter((s) => s.state === 2).length,
      shelters: this.shiftsDone, level: +this.level.toFixed(2),
      shift: this.shift ? this.shift.idx + 1 : 0,
    };
  }

  start(): boolean {
    if (this.phase !== 'idle') return true;
    this.phase = 'storm'; this.elapsed = 0; this.level = 0;
    this.shiftsDone = 0; this.shift = null;
    this.soak = new WeakMap(); this.damaged = new WeakSet();
    this.nextAuto = this.game.time + MIN_GAP + Math.random() * 300; // manual starts also buy the next storm a ~45 min wait
    this.saveLastStart();
    this.setStormWeather();
    const rng = mulberry32(357);
    this.stranded = STRANDED_SPOTS.map(([x, z]) => ({ x, z, state: 0 as const, hold: 0, pay: 150 + Math.round(rng() * 10) * 15 }));
    this.group.visible = true;
    if (this.flood) this.flood.visible = false; // no blue sheet until water actually rises
    this.game.shake += 0.15;
    this.game.bus.emit('toast', { big: 'HURRICANE HAVOC!', small: 'Storm landing - rescue the stranded on the gold blips' });
    this.game.bus.emit('thunder', { distance: 400, position: new THREE.Vector3(0, 0, 0) });
    return true;
  }

  /** End the storm at once, paying nothing and restoring weather. Safe when idle. */
  stop() {
    this.setStatus(''); this.setHint('');
    if (this.phase === 'idle') return;
    this.phase = 'idle'; this.elapsed = 0; this.level = 0; this.shift = null;
    this.marker.visible = false;
    this.group.visible = false;
    if (this.flood) this.flood.visible = false;
    for (let i = 0; i < this.stranded.length; i++) this.hidePerson(i);
    if (this.people) this.people.instanceMatrix.needsUpdate = true;
    this.restoreWeather();
    if (this.nextAuto <= this.game.time) this.nextAuto = this.game.time + MIN_GAP;
    this.setStatus(''); this.setHint('');
  }

  depthAt(x: number, z: number): number {
    if (this.phase === 'idle' || this.level <= 0) return 0;
    if ((z > -9 && z < 9 && x > -492 && x < 492) || (z > -302 && z < -272 && x > -478 && x < 478)) return this.level * 0.9;
    return 0;
  }

  private buildRain() {
    const rng = mulberry32(71);
    for (let i = 0; i < N_RAIN; i++) {
      this.rainPos[i * 3] = (rng() - 0.5) * 150;
      this.rainPos[i * 3 + 1] = rng() * 32;
      this.rainPos[i * 3 + 2] = (rng() - 0.5) * 150;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.rainPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.rain = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xbfe0ff, size: 0.32, transparent: true, opacity: 0.75, depthWrite: false, sizeAttenuation: true }));
    this.rain.name = 'hurricane-rain';
    this.rain.frustumCulled = false;
    this.group.add(this.rain);
  }

  private buildFlood() {
    const parts: THREE.BufferGeometry[] = [];
    const quad = (x0: number, x1: number, z0: number, z1: number) => {
      const g = new THREE.PlaneGeometry(x1 - x0, z1 - z0).rotateX(-Math.PI / 2);
      g.translate((x0 + x1) / 2, 0, (z0 + z1) / 2);
      return g;
    };
    parts.push(quad(-492, 492, -9, 9));
    parts.push(quad(-478, 478, -302, -272));
    this.floodMat = mats.unique({ color: 0x2e7fa8, roughness: 0.2, metalness: 0.05, transparent: true, opacity: 0.85, depthWrite: false });
    this.flood = new THREE.Mesh(mergeGeometries(parts, false)!, this.floodMat);
    this.flood.name = 'hurricane-flood';
    this.flood.frustumCulled = false;
    this.group.add(this.flood);
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    for (const s of SHELTERS) {
      box(parts, s.x, 0.08, s.z, 16, 0.16, 12, 0x5a6068);
      box(parts, s.x, 2.2, s.z - 4.5, 16, 4.4, 0.4, 0xb04030); // back wall
      box(parts, s.x - 7.8, 2.2, s.z, 0.4, 4.4, 12, 0xb04030);
      box(parts, s.x + 7.8, 2.2, s.z, 0.4, 4.4, 12, 0xb04030);
      box(parts, s.x, 4.6, s.z, 17, 0.3, 13, 0x8a2e22); // roof
      box(parts, s.x, 0.55, s.z + 4.5, 4, 1.1, 0.8, 0xd8a020); // desk
      box(parts, s.x, 1.7, s.z + 4.5, 4.4, 0.15, 1.0, 0x8a6a10);
      for (let k = 0; k < 6; k++) { // sandbag piles around the shelter
        const a = (k / 6) * Math.PI * 2 + 0.4;
        const bx = s.x + Math.cos(a) * 6, bz = s.z + Math.sin(a) * 5.2;
        box(parts, bx, 0.18, bz, 1.6, 0.36, 0.5, 0xa88a55, a);
        box(parts, bx, 0.55, bz, 1.4, 0.34, 0.5, 0x9a7c48, a + 0.2);
      }
      const ring = new THREE.RingGeometry(2.2, 2.7, 24).rotateX(-Math.PI / 2).translate(s.x, 0.22, s.z);
      parts.push(paint(flat(ring), 0xffd25a));
    }
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.8 }));
    this.kit.name = 'hurricane-shelters';
    this.kit.frustumCulled = false;
    this.group.add(this.kit);
  }

  private buildPeople() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(paint(flat(new THREE.BoxGeometry(0.44, 0.85, 0.28).translate(0, 0.43, 0)), 0x2b4a6a));
    parts.push(paint(flat(new THREE.BoxGeometry(0.56, 0.72, 0.32).translate(0, 1.2, 0)), 0xd94f30));
    parts.push(paint(flat(new THREE.SphereGeometry(0.19, 9, 7).translate(0, 1.82, 0)), 0xe8b88a));
    parts.push(paint(flat(new THREE.BoxGeometry(0.12, 0.7, 0.12).translate(0.38, 1.25, 0)), 0xd94f30));
    parts.push(paint(flat(new THREE.BoxGeometry(0.12, 0.7, 0.12).translate(-0.38, 1.25, 0)), 0xd94f30));
    this.people = new THREE.InstancedMesh(
      mergeGeometries(parts, false)!,
      mats.std({ vertexColors: true, roughness: 0.85 }),
      STRANDED_SPOTS.length,
    );
    this.people.name = 'hurricane-stranded';
    this.people.frustumCulled = false;
    this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < STRANDED_SPOTS.length; i++) {
      this.tmpMat.makeScale(0.001, 0.001, 0.001).setPosition(0, -50, 0);
      this.people.setMatrixAt(i, this.tmpMat);
    }
    this.group.add(this.people);
  }

  private buildDebris() {
    const rng = mulberry32(99);
    this.deb = [];
    for (let i = 0; i < N_DEBRIS; i++) {
      this.deb.push({
        x: (rng() - 0.5) * 260, y: 0.4 + rng() * 2.5, z: (rng() - 0.5) * 260,
        rx: rng() * 6, rz: rng() * 6, sp: 7 + rng() * 8, sc: 0.5 + rng() * 1.1,
      });
    }
    this.debris = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 0.35, 0.7),
      mats.std({ roughness: 0.9 }),
      N_DEBRIS,
    );
    this.debris.name = 'hurricane-debris';
    this.debris.frustumCulled = false;
    this.debris.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N_DEBRIS; i++) {
      this.debris.setColorAt(i, new THREE.Color().setHSL(rng(), 0.45, 0.35 + rng() * 0.25));
    }
    if (this.debris.instanceColor) this.debris.instanceColor.needsUpdate = true;
    this.group.add(this.debris);
  }

  private buildGlows() {
    const lamps = (this.game.city.lamps ?? []).filter((l) => Math.hypot(l.x, l.z) < 500 && l.y > 4 && l.y < 15);
    for (let i = 0; i < N_GLOW; i++) {
      const l = lamps.length ? lamps[i % lamps.length] : new THREE.Vector3(Math.cos(i * 2.4) * 200, 8, Math.sin(i * 2.4) * 200);
      this.glowPos[i * 3] = l.x; this.glowPos[i * 3 + 1] = l.y; this.glowPos[i * 3 + 2] = l.z;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.glowPos, 3));
    this.glows = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xffe9a0, size: 3.2, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true }));
    this.glows.name = 'hurricane-lamp-glows';
    this.glows.frustumCulled = false;
    this.group.add(this.glows);
  }

  private setPerson(i: number, x: number, y: number, z: number, yaw: number) {
    this.tmpEuler.set(0, yaw, Math.sin(this.game.time * 6 + i * 1.7) * 0.04);
    this.tmpQuat.setFromEuler(this.tmpEuler);
    this.tmpPos.set(x, y, z);
    this.tmpScale.set(1, 1, 1);
    this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
    this.people.setMatrixAt(i, this.tmpMat);
  }

  private hidePerson(i: number) {
    this.tmpMat.makeScale(0.001, 0.001, 0.001).setPosition(0, -50, 0);
    this.people.setMatrixAt(i, this.tmpMat);
  }

  private nearestShelter(x: number, z: number) {
    let bi = 0, bd = Infinity;
    for (let i = 0; i < SHELTERS.length; i++) {
      const d = Math.hypot(SHELTERS[i].x - x, SHELTERS[i].z - z);
      if (d < bd) { bd = d; bi = i; }
    }
    return bi;
  }

  private updateRain(dt: number, gust: number) {
    const p = this.game.player.position;
    const vx = -13 * gust, vz = 4.5 * gust;
    for (let i = 0; i < N_RAIN; i++) {
      this.rainPos[i * 3] += vx * dt;
      this.rainPos[i * 3 + 1] -= 26 * dt;
      this.rainPos[i * 3 + 2] += vz * dt;
      if (this.rainPos[i * 3 + 1] < 0) this.rainPos[i * 3 + 1] = 30 + Math.random() * 4;
      if (this.rainPos[i * 3] < -78 || this.rainPos[i * 3] > 78) this.rainPos[i * 3] = (Math.random() - 0.5) * 150;
      if (this.rainPos[i * 3 + 2] < -78 || this.rainPos[i * 3 + 2] > 78) this.rainPos[i * 3 + 2] = (Math.random() - 0.5) * 150;
    }
    (this.rain.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    // positions are offsets around the player; the mesh follows them
    this.rain.position.set(p.x, 0, p.z);
  }

  private updateDebris(dt: number, gust: number) {
    const p = this.game.player.position;
    for (let i = 0; i < N_DEBRIS; i++) {
      const d = this.deb[i];
      d.x -= d.sp * gust * dt; d.z += d.sp * 0.35 * gust * dt;
      d.rx += dt * 4; d.rz -= dt * 3;
      if (Math.hypot(d.x - p.x, d.z - p.z) > 110) {
        d.x = p.x + 90 + Math.random() * 30; d.z = p.z + (Math.random() - 0.5) * 160; d.y = 0.4 + Math.random() * 2.5;
      }
      this.tmpEuler.set(d.rx, 0, d.rz);
      this.tmpQuat.setFromEuler(this.tmpEuler);
      this.tmpPos.set(d.x, d.y + Math.sin(this.game.time * 3 + i) * 0.15, d.z);
      this.tmpScale.set(d.sc, d.sc, d.sc);
      this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      this.debris.setMatrixAt(i, this.tmpMat);
    }
    this.debris.instanceMatrix.needsUpdate = true;
  }

  private updateStranded(dt: number) {
    const p = this.game.player.position;
    let changed = false;
    for (let i = 0; i < this.stranded.length; i++) {
      const s = this.stranded[i];
      if (s.state === 2) continue;
      if (s.state === 0) {
        this.setPerson(i, s.x, 0.18 + Math.sin(this.game.time * 2 + i) * 0.03, s.z, this.game.time * 0.5 + i);
        changed = true;
        this.game.frameBlips.push({ x: s.x, z: s.z, color: '#ffd25a', size: 2 });
        if (!this.game.player.vehicle && Math.hypot(p.x - s.x, p.z - s.z) < 3.6) {
          (this.game as any).interact?.line?.('Help them to the shelter', 3);
          if (this.game.input.down('KeyE')) {
            s.hold += dt;
            if (s.hold >= 3) {
              s.state = 1; s.hold = 0;
              this.game.bus.emit('toast', { big: 'ESCORTING!', small: 'Stay close - lead them to the nearest shelter' });
            }
          } else s.hold = Math.max(0, s.hold - dt * 2);
        } else s.hold = Math.max(0, s.hold - dt * 2);
      } else {
        // escorting: follow the player, deliver at the nearest shelter
        const sh = SHELTERS[this.nearestShelter(s.x, s.z)];
        if (Math.hypot(p.x - s.x, p.z - s.z) < 25 && Math.hypot(sh.x - p.x, sh.z - p.z) < 7) {
          s.state = 2; this.hidePerson(i); changed = true;
          this.game.bus.emit('cash', { amount: s.pay, reason: 'Hurricane rescue' });
          this.game.bus.emit('toast', { big: 'SAFE!', small: `Stranded person sheltered +${s.pay} dollars` });
          continue;
        }
        const tx = s.x + (p.x - s.x) * 0.3, tz = s.z + (p.z - s.z) * 0.3;
        const dx = tx - s.x, dz = tz - s.z, dist = Math.hypot(dx, dz);
        if (dist > 0.2) {
          s.x += (dx / dist) * Math.min(4.2, dist * 2) * dt;
          s.z += (dz / dist) * Math.min(4.2, dist * 2) * dt;
        }
        this.setPerson(i, s.x, 0.18, s.z, Math.atan2(dx, dz));
        changed = true;
        this.game.frameBlips.push({ x: sh.x, z: sh.z, color: '#30ff50', size: 2 });
      }
    }
    if (changed) this.people.instanceMatrix.needsUpdate = true;
  }

  private updateShift(dt: number): string {
    const p = this.game.player.position;
    if (!this.shift) {
      for (let s = 0; s < SHELTERS.length; s++) {
        if (!this.game.player.vehicle && Math.hypot(p.x - SHELTERS[s].x, p.z - SHELTERS[s].z) < 4.5) (this.game as any).interact?.line?.('Start a sandbag shift');
        if (!this.game.player.vehicle && Math.hypot(p.x - SHELTERS[s].x, p.z - SHELTERS[s].z) < 4.5 && this.game.input.down('KeyE')) {
          this.shift = { shelter: s, idx: 0, hold: 0, left: 300 };
          return `SANDBAG SHIFT - ${SHELTERS[s].name} - spot 1 of 6`;
        }
      }
      return '';
    }
    this.shift.left -= dt;
    if (this.shift.left <= 0) { this.shift = null; this.marker.visible = false; return 'SHIFT ENDED - no pay'; }
    const sh = SHELTERS[this.shift.shelter];
    const a = (this.shift.idx / 6) * Math.PI * 2 + 0.4;
    const tx = sh.x + Math.cos(a) * 6, tz = sh.z + Math.sin(a) * 5.2;
    this.marker.position.set(tx, 0.25, tz);
    this.marker.visible = true;
    this.marker.scale.setScalar(1 + Math.sin(this.game.time * 4) * 0.12);
    if (!this.game.player.vehicle && Math.hypot(p.x - tx, p.z - tz) < 3) {
      (this.game as any).interact?.line?.('Lay the sandbags', 2);
      if (this.game.input.down('KeyE')) {
        this.shift.hold += dt;
        if (this.shift.hold >= 2) {
          this.shift.idx++; this.shift.hold = 0;
          if (this.shift.idx >= 6) {
            const pay = 200 + Math.round(Math.random() * 8) * 25;
            this.shiftsDone++;
            this.shift = null; this.marker.visible = false;
            this.game.bus.emit('cash', { amount: pay, reason: 'Sandbag shift' });
            this.game.bus.emit('toast', { big: 'SANDBAGS DONE!', small: `${sh.name} barricaded - +${pay} dollars` });
            return '';
          }
        }
      } else this.shift.hold = Math.max(0, this.shift.hold - dt * 2);
    } else this.shift.hold = Math.max(0, this.shift.hold - dt * 2);
    return `SANDBAG ${this.shift.idx + 1}/6 - HOLD E ${Math.floor(this.shift.hold * 50) / 50}s - ${Math.ceil(this.shift.left)}s LEFT`;
  }

  private updateVehicles(dt: number) {
    for (const v of this.game.vehicles) {
      if (v.destroyed) continue;
      if (this.depthAt(v.position.x, v.position.z) <= 0.8) { this.soak.delete(v); continue; }
      const t = (this.soak.get(v) ?? 0) + dt;
      this.soak.set(v, t);
      if (t >= 5 && !this.damaged.has(v)) {
        this.damaged.add(v);
        v.health = Math.max(1, v.health - 20);
        this.game.bus.emit('toast', { big: 'FLOODED!', small: 'Deep flood water - engine damaged, health -20' });
      }
    }
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    if (this.phase === 'idle') {
      // Real-time schedule only: the showreel jumps the clock backwards, so
      // timeOfDay must never count days or trigger a storm.
      if (this.game.time >= this.nextAuto) this.start();
      if (this.phase === 'idle') {
        this.level = 0; this.group.visible = false;
        if (this.flood) this.flood.visible = false;
        this.setStatus(''); this.setHint('');
        return;
      }
    }
    this.elapsed += dt;
    const gust = 0.75 + 0.25 * Math.sin(this.game.time * 0.7) + 0.15 * Math.sin(this.game.time * 1.9);
    if (this.phase === 'storm') {
      this.level = Math.min(1, this.elapsed / RISE_T);
      if (this.elapsed >= STORM_T) {
        this.phase = 'clearing'; this.elapsed = 0; this.shift = null; this.marker.visible = false;
        this.game.bus.emit('toast', { big: 'STORM CLEARING', small: 'Havoc is passing - floodwater draining' });
      }
    } else {
      this.level = 1 - easeIO(Math.min(1, this.elapsed / CLEAR_T));
      if (this.elapsed >= CLEAR_T) {
        this.phase = 'idle'; this.level = 0; this.group.visible = false;
        if (this.flood) this.flood.visible = false;
        this.restoreWeather();
        if (this.nextAuto <= this.game.time) this.nextAuto = this.game.time + MIN_GAP;
        for (let i = 0; i < this.stranded.length; i++) this.hidePerson(i);
        this.people.instanceMatrix.needsUpdate = true;
        this.setStatus(''); this.setHint('');
        return;
      }
    }
    // flood surface rises from street level to +0.9 m as level goes 0..1
    this.flood.position.y = this.level * 0.9;
    this.flood.visible = this.level > 0.02;
    this.floodMat.opacity = 0.45 + this.level * 0.4;
    (this.glows.material as THREE.PointsMaterial).opacity = 0.55 + 0.35 * Math.sin(this.game.time * 9) * (1 - Math.abs(gust - 1));
    (this.rain.material as THREE.PointsMaterial).opacity = 0.35 + this.level * 0.45;
    const p = this.game.player.position;
    // skip heavy ambient work only when far from every shelter and ped (city-wide storm still reads via flood)
    const nearAction = Math.hypot(p.x, p.z) < 700 || this.shift !== null;
    this.updateRain(dt, Math.max(0.4, gust));
    this.updateStranded(dt);
    if (nearAction) {
      this.updateDebris(dt, Math.max(0.4, gust));
      this.updateVehicles(dt);
    }
    let hintText = '';
    if (this.phase === 'storm') hintText = this.updateShift(dt);
    this.setHint(hintText);
    // Status only while the player can actually see the problem: standing in
    // flooded water or near a stranded person. Everywhere else: empty.
    if (this.nearFloodOrStranded()) {
      const depth = Math.round(this.level * 0.9 * 10) / 10;
      const left = this.phase === 'storm' ? ` - ${Math.max(0, Math.ceil(STORM_T - this.elapsed))}s` : ' - DRAINING';
      let stranded = 0;
      for (const s of this.stranded) if (s.state === 0) stranded++;
      this.setStatus(`HURRICANE HAVOC ${depth} m FLOOD${left} - STRANDED ${stranded}`);
    } else this.setStatus('');
  }
}
