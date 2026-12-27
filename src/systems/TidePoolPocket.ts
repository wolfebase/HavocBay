import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

/**
 * Tide Pool Pocket - west-coast sand at (-945, 310). The fun is a pocket that refills
 * on its own clock: scoop crabs out faster than the tide refills the pool, but a deep
 * scoop drains the pool and strands the crabs you still want, so you scoop shallow
 * and often, not deep and once. Four pockets in five minutes pays PAY.gig.
 */
const CX = -945, CZ = 310;
const STALL_X = -933, STALL_Z = 310; // 12 m off the waterline from the pool centre
const NEAR = 300;
const OPEN_H = 9, CLOSE_H = 18;
const SHIFT_S = 300, NEED = 4, CRABS_PER = 6, PENALTY_S = 10;
const DEEP_AT = 2.2, MAX_DEPTH = 3.2;
const SPOTS: { x: number; z: number }[] = [
  { x: -958, z: 302 }, { x: -932, z: 318 }, { x: -949, z: 327 }, { x: -963, z: 319 },
];
const _m = new THREE.Matrix4();
const _col = new THREE.Color();

function tinted(geo: THREE.BufferGeometry, x: number, y: number, z: number, ry: number, color: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  g.rotateY(ry); g.translate(x, y, z);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3); _col.setHex(color);
  for (let i = 0; i < n; i++) { arr[i * 3] = _col.r; arr[i * 3 + 1] = _col.g; arr[i * 3 + 2] = _col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class TidePoolPocket implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private pool!: THREE.Mesh;
  private poolGeo = new THREE.CircleGeometry(2.2, 28).rotateX(-Math.PI / 2);
  private poolMat = mats.uniqueBasic({ color: 0x35d0e8, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide });
  private crabs!: InstBatch;
  private ring: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private myGeos: THREE.BufferGeometry[] = [];
  private running = false;
  private cleared = 0;
  private timeLeft = SHIFT_S;
  private depth = 1;
  private spotIdx = -1;
  private spotX = CX; private spotZ = CZ; private spotY = 0;
  private stallY = 0;
  private crabsAlive: boolean[] = [];
  private crabOff: { x: number; z: number }[] = [];
  private crabsDirty = true;
  private acc = 0;
  private wiggle = 0;

  constructor(private game: Game) {
    (game as any).tidePoolPocket = this;
    this.group.name = 'tide-pool-pocket';
    game.gfx.scene.add(this.group);
    this.buildStatic();
    this.pool = new THREE.Mesh(this.poolGeo, this.poolMat);
    this.pool.castShadow = false; this.pool.receiveShadow = true; this.pool.renderOrder = 2;
    this.group.add(this.pool);
    this.crabs = inst.batch('sphere', CRABS_PER, { owner: this.group, base: new THREE.Matrix4().makeScale(0.22, 0.12, 0.22), color: 0xff7a2a });
    this.crabs.visible = false;
    this.ring = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 2.6, color: 0x35e0ff, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud?.region('bc').appendChild(this.hud); } catch { /* hud missing */ }
    game.bus?.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'tidepool', name: 'TIDE POOL', glyph: 'P', bg: '#0e6e8a',
        rows: () => [
          { t: 'Tide Pool Pocket', s: this.running ? `${this.cleared}/${NEED} pockets - ${Math.ceil(this.timeLeft)}s left` : `${OPEN_H}:00-${CLOSE_H}:00, ${NEED} pockets pays ${PAY.gig} dollars`, c: '#9fe8ff' },
          { t: this.running ? 'Scoop at the pool' : 'Start a round', s: this.running ? 'Shallow scoops beat the tide' : 'Scoop shallow and often', act: () => { if (!this.running) this.start(); } },
        ],
      });
    } catch { /* no phone */ }
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }

  private buildStatic() {
    this.stallY = this.ground(STALL_X, STALL_Z);
    props.add(this.group, 'stall', { x: STALL_X, z: STALL_Z, rotY: -Math.PI / 2, text: 'TIDE POCKETS', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: STALL_X + 2.5, z: STALL_Z + 2, rotY: 0.4 });
    props.add(this.group, 'neon', { x: STALL_X - 1, y: this.stallY + 4.2, z: STALL_Z - 2.2, rotY: Math.PI / 2, text: 'POCKET', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: STALL_X + 3, z: STALL_Z - 2.5, rotY: 0.5 });
    props.add(this.group, 'barrels', { x: STALL_X - 3.5, z: STALL_Z + 2.5, rotY: 0.2 });
    // One merged mesh: rock rings around every pocket spot plus the scoop bucket by the stall.
    const parts: THREE.BufferGeometry[] = [];
    for (const s of SPOTS) {
      const y = this.ground(s.x, s.z);
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2 + 0.3;
        const r = 2.9 + (i % 3) * 0.25;
        parts.push(tinted(new THREE.DodecahedronGeometry(0.42 + (i % 3) * 0.12), s.x + Math.cos(a) * r, y + 0.18, s.z + Math.sin(a) * r, a, i % 2 ? 0x7d7f82 : 0x9a9ca0));
      }
      parts.push(tinted(new THREE.CylinderGeometry(1.1, 1.3, 0.22, 10), s.x, y + 0.05, s.z, 0, 0xd9c48f));
    }
    const by = this.ground(STALL_X - 1.5, STALL_Z + 1.5);
    parts.push(tinted(new THREE.CylinderGeometry(0.3, 0.24, 0.45, 10, 1, true), STALL_X - 1.5, by + 0.23, STALL_Z + 1.5, 0, 0xd8322a));
    parts.push(tinted(new THREE.CylinderGeometry(0.32, 0.32, 0.05, 10), STALL_X - 1.5, by + 0.47, STALL_Z + 1.5, 0, 0xa02418));
    parts.push(tinted(new THREE.BoxGeometry(0.08, 0.6, 0.08), STALL_X - 1.9, by + 0.3, STALL_Z + 1.5, 0, 0x8a5a3a));
    parts.push(tinted(new THREE.BoxGeometry(0.08, 0.6, 0.08), STALL_X - 1.1, by + 0.3, STALL_Z + 1.5, 0, 0x8a5a3a));
    parts.push(tinted(new THREE.BoxGeometry(0.9, 0.06, 0.12), STALL_X - 1.5, by + 0.62, STALL_Z + 1.5, 0, 0x6a4426));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) { this.myGeos.push(geo); const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 })); mesh.castShadow = false; mesh.receiveShadow = true; this.group.add(mesh); }
  }

  start() {
    if (this.running || this.disposed) return;
    this.running = true; this.cleared = 0; this.timeLeft = SHIFT_S;
    this.nextPocket();
    this.game.hud?.toast('TIDE POCKETS', `Clear ${NEED} pockets - scoop shallow and often`);
    this.game.bus?.emit('mission', { kind: 'start', id: 'tide-pool-pocket', text: 'Clear tide pockets' });
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.crabs.visible = false; this.ring.setVisible(false); this.pool.visible = false;
    this.setHud('');
  }

  busy(): boolean { return this.running; }

  private nextPocket() {
    let idx = this.spotIdx;
    while (idx === this.spotIdx) idx = (idx + 1 + Math.floor(Math.random() * (SPOTS.length - 1))) % SPOTS.length;
    this.spotIdx = idx;
    this.spotX = SPOTS[idx].x; this.spotZ = SPOTS[idx].z; this.spotY = this.ground(this.spotX, this.spotZ);
    this.depth = 1;
    this.crabsAlive = []; this.crabOff = [];
    for (let i = 0; i < CRABS_PER; i++) {
      const a = (i / CRABS_PER) * Math.PI * 2 + 0.5;
      this.crabsAlive.push(true);
      this.crabOff.push({ x: Math.cos(a) * 1.15, z: Math.sin(a) * 1.15 });
    }
    this.crabsDirty = true;
    this.crabs.visible = true;
    this.ring.set(this.spotX, this.spotY + 0.08, this.spotZ, 2.6);
    this.ring.setVisible(true);
    this.blip.x = this.spotX; this.blip.z = this.spotZ;
  }

  private refreshCrabs() {
    if (!this.crabsDirty) return;
    this.crabsDirty = false;
    for (let i = 0; i < CRABS_PER; i++) {
      if (!this.crabsAlive[i]) { _m.makeScale(0.001, 0.001, 0.001); this.crabs.setMatrixAt(i, _m); continue; }
      const w = Math.sin(this.wiggle + i * 1.7) * 0.12;
      _m.makeTranslation(this.spotX + this.crabOff[i].x + w, this.spotY + 0.09 + this.depth * 0.015, this.spotZ + this.crabOff[i].z + w * 0.5);
      this.crabs.setMatrixAt(i, _m);
    }
  }

  private scoop() {
    if (!this.running) return;
    if (this.depth >= DEEP_AT) { // deep drain: pool empties, remaining crabs strand and flee
      this.depth = 0.4;
      for (let i = 0; i < CRABS_PER; i++) this.crabsAlive[i] = false;
      this.crabsDirty = true;
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY_S);
      this.game.hud?.toast('DEEP DRAIN!', `Crabs stranded - ${PENALTY_S} seconds lost`);
      this.sound('/assets/audio/kenney-impact-sounds/splash_001.ogg');
      if (this.timeLeft <= 0) { this.stop(); this.game.hud?.toast('TIME UP', 'The tide took the round'); return; }
      this.nextPocket();
      return;
    }
    for (let i = 0; i < CRABS_PER; i++) {
      if (!this.crabsAlive[i]) continue;
      this.crabsAlive[i] = false; this.crabsDirty = true; break;
    }
    this.depth = Math.max(0.3, this.depth - 0.5);
    this.sound('/assets/audio/kenney-impact-sounds/splash_001.ogg');
    if (this.crabsAlive.every((a) => !a)) {
      this.cleared++;
      this.game.hud?.toast('POCKET CLEAR!', `${this.cleared}/${NEED}`);
      if (this.cleared >= NEED) {
        this.game.bus?.emit('cash', { amount: PAY.gig, reason: 'tide pool pockets' });
        this.game.bus?.emit('mission', { kind: 'pass', id: 'tide-pool-pocket' });
        this.game.hud?.toast('ALL POCKETS CLEAR!', `+${PAY.gig} dollars`);
        this.stop(); return;
      }
      this.nextPocket();
    }
  }

  private sound(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: { x: this.spotX, y: 1, z: this.spotZ } }); } catch { /* no audio */ }
  }

  private openNow(): boolean {
    const h = this.game.gfx?.timeOfDay ?? 12;
    return h >= OPEN_H && h < CLOSE_H;
  }

  update(dt: number) {
    const cam = this.game.gfx?.camera.position;
    if (!cam) return;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { if (this.running) this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player?.position;
    const onFoot = !this.game.player?.vehicle && !this.game.dead;
    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) {
        this.timeLeft = 0; this.stop();
        this.game.bus?.emit('mission', { kind: 'fail', id: 'tide-pool-pocket' });
        this.game.hud?.toast('TIME UP', `Only ${this.cleared}/${NEED} pockets cleared`);
      } else {
        this.frameBlipsSafe();
        // 1 Hz refill, only while a pocket is live.
        this.acc += d;
        if (this.acc >= 1) {
          this.acc = 0; this.wiggle += 0.7;
          const w = (this.game as any).weather;
          const rain = w?.raining === true || w?.name === 'rain' || w?.name === 'storm' || (typeof w?.cur?.rain === 'number' && w.cur.rain > 0.3);
          this.depth = Math.min(MAX_DEPTH, this.depth + (rain ? 0.48 : 0.32));
          this.crabsDirty = true;
        }
        this.pool.visible = true;
        this.pool.position.set(this.spotX, this.spotY + 0.06 + this.depth * 0.04, this.spotZ);
        const s = 0.7 + this.depth * 0.16;
        this.pool.scale.set(s, 1, s);
        this.poolMat.opacity = 0.35 + this.depth * 0.15;
        this.refreshCrabs();
        const deep = this.depth >= DEEP_AT;
        this.setHud(`POCKETS ${this.cleared}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${deep ? 'DEEP - scoop now!' : 'SHALLOW'}`);
        if (onFoot && p && (p.x - this.spotX) ** 2 + (p.z - this.spotZ) ** 2 < 25) {
          (this.game as any).interact?.offer({
            id: 'tide-pocket-scoop', x: this.spotX, y: this.spotY + 1, z: this.spotZ, r: 5, priority: 4,
            label: deep ? 'Deep scoop - strands the crabs!' : 'Shallow scoop - take a crab',
            act: () => this.scoop(),
          });
        }
      }
    } else {
      this.pool.visible = false;
      this.crabs.visible = false;
      this.ring.setVisible(false);
      if (onFoot && p && this.openNow() && (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: 'tide-pocket-start', x: STALL_X, y: this.stallY + 1, z: STALL_Z, r: 4, priority: 3,
          label: `Start tide pockets - ${NEED} pockets pays ${PAY.gig} dollars`,
          act: () => this.start(),
        });
        this.setHud(`TIDE POCKETS - ${NEED} pockets pays ${PAY.gig} dollars`);
      } else this.setHud('');
    }
  }

  private frameBlipsSafe() {
    try { this.game.frameBlips.push(this.blip); } catch { /* frame list missing */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, cleared: this.cleared,
      crabs: this.crabsAlive.filter(Boolean).length, depth: Number(this.depth.toFixed(2)),
      timeLeft: Math.ceil(this.timeLeft), spot: this.spotIdx,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx?.scene.remove(this.group);
    this.poolGeo.dispose();
    this.poolMat.dispose();
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    try { this.crabs?.dispose(); } catch { /* already gone */ }
    try { this.ring.remove(); } catch { /* already gone */ }
    this.hud?.remove();
    delete (this.game as any).tidePoolPocket;
  }
}
