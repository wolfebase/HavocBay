import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

/**
 * Sonar Ping Hunt (1065, 910) - the ping finds the wreck, not you.
 * One ping rings out and every hidden buoy cluster answers at once: read the
 * crossing rings, sail to where the answers come from, and mark all four
 * clusters before the echoes fade. Ping too soon and the water goes silent
 * (-10 s); ping from dry land and it is blind (-10 s).
 */
const CX = 1065, CZ = 910;
const NEAR = 320;
const OPEN_H = 10, CLOSE_H = 20;
const HUNT_S = 300;
const COOLDOWN = 9;
const FADE = 12, FADE_RAIN = 9;
const RING_SPEED = 18;
const FIND_R = 9;
const NEED = 4;
const PER_CLUSTER = 3;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _col = new THREE.Color();

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Cluster { x: number; z: number; y: number; found: boolean; }

export class SonarPingHunt implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private shoreX = CX - 14;
  private groundY = 0;
  private waterY = -0.6;
  private clusters: Cluster[] = [];
  private buoys!: InstBatch;
  private answerRings: InstHandle[] = [];
  private foundRings: InstHandle[] = [];
  private ownRing!: InstHandle;
  private boatMesh: THREE.Group | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private geos: THREE.BufferGeometry[] = [];
  private matsOwned: THREE.Material[] = [];

  private active = false;
  private timeLeft = 0;
  private foundCount = 0;
  private pingCd = 0;
  private answerAge = -1; // -1 = no live answers
  private pingAge = -1;
  private pingX = 0;
  private pingZ = 0;

  constructor(private game: Game) {
    (game as any).sonarPingHunt = this;
    this.group.name = 'sonar-ping-hunt';
    this.game.gfx.scene.add(this.group);
    this.sampleGround();
    this.buildShore();
    this.buildBoat();
    this.buildClusters();
    try {
      if (this.game.hud) {
        this.hud = document.createElement('div');
        this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#8fe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
        this.game.hud.region('bc').appendChild(this.hud);
      }
    } catch { this.hud = null; }
  }

  private groundYAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }
  private waterYAt(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* sea fallback */ }
    return -0.6;
  }
  private isWater(x: number, z: number): boolean {
    try { return this.game.city.isWater(x, z); } catch { return false; }
  }
  private raining(): boolean {
    try { return (this.game as any).weather?.raining === true; } catch { return false; }
  }
  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private sampleGround() {
    // Shore is the first dry ground west of the anchor (sea lies to the east).
    for (let x = CX - 6; x >= CX - 90; x -= 2) {
      if (!this.isWater(x, CZ) && this.groundYAt(x, CZ) > this.waterYAt(x, CZ) + 0.3) { this.shoreX = x; break; }
    }
    this.groundY = this.groundYAt(this.shoreX, CZ);
    this.waterY = this.waterYAt(CX, CZ);
  }

  private buildShore() {
    const gy = this.groundY;
    props.add(this.group, 'stall', { x: this.shoreX, y: gy, z: CZ, rotY: Math.PI / 2, text: 'SONAR PING', color: 0x2fd8ff });
    props.add(this.group, 'lamp', { x: this.shoreX + 3.2, y: gy, z: CZ + 2.4, rotY: -0.4, color: 0xffd98a });
    props.add(this.group, 'neon', { x: this.shoreX + 1.2, y: gy + 3.1, z: CZ, rotY: Math.PI / 2, text: 'PING', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: this.shoreX + 1.6, y: gy, z: CZ - 3.4, rotY: 0.3, color: 0x8a6a40 });
    props.add(this.group, 'barrier', { x: this.shoreX - 2.6, y: gy, z: CZ + 3.6, rotY: 0.2, color: 0xd8322a });
  }

  private buildBoat() {
    // Local moored survey boat: ONE merged mesh, painted with vertex colours
    // (white tapered hull, dark waterline, wooden deck, cabin with a window
    // band and red roof, mast + radar bar, orange fenders). Bow is the +X
    // end; hull bottom sits 0.3 m below the waterline (group y = water - 0.3,
    // water surface is local y = 0.3). No separate bow cone - the hull's
    // front vertices are pulled together so hull and bow are one piece.
    const bx = this.isWater(this.shoreX + 10, CZ) ? this.shoreX + 10 : CX + 2;
    const by = this.waterYAt(bx, CZ);
    const paint = (geo: THREE.BufferGeometry, fn: (x: number, y: number, z: number, nx: number, ny: number, nz: number) => number) => {
      const pos = geo.attributes.position as THREE.BufferAttribute;
      const nor = geo.attributes.normal as THREE.BufferAttribute | undefined;
      const colors = new Float32Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) {
        _col.setHex(fn(pos.getX(i), pos.getY(i), pos.getZ(i), nor ? nor.getX(i) : 0, nor ? nor.getY(i) : 0, nor ? nor.getZ(i) : 0));
        colors[i * 3] = _col.r; colors[i * 3 + 1] = _col.g; colors[i * 3 + 2] = _col.b;
      }
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      return geo;
    };
    // Narrow a box toward the bow: from x = 0.9 the half-width shrinks to
    // ~12% at the tip, so the front closes into a point instead of a flat face.
    const taperBow = (geo: THREE.BufferGeometry) => {
      const pos = geo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        if (x > 0.9) pos.setZ(i, pos.getZ(i) * (1 - ((x - 0.9) / 1.4) * 0.88));
      }
      pos.needsUpdate = true;
      geo.computeVertexNormals();
      return geo;
    };
    const parts: THREE.BufferGeometry[] = [];
    // Hull in three stacked bands (box corners alone would only gradient):
    // dark below the water, dark waterline stripe, white topsides.
    for (const [h, cy, color] of [[0.295, 0.0725, 0x1d2f42], [0.16, 0.3, 0x0e1c29], [0.395, 0.5775, 0xf2f4f1]] as const) {
      const band = new THREE.BoxGeometry(4.6, h, 1.9).toNonIndexed();
      band.translate(0, cy, 0);
      taperBow(band);
      paint(band, () => color);
      parts.push(band);
    }
    // Deck: wood, inset and tapered with the hull so it never overhangs the bow.
    const deck = new THREE.BoxGeometry(3.7, 0.08, 1.55).toNonIndexed();
    deck.translate(-0.35, 0.81, 0);
    taperBow(deck);
    paint(deck, () => 0xa67c46);
    parts.push(deck);
    // Cabin: white, with a dark window band slightly proud of its walls.
    const cabin = new THREE.BoxGeometry(1.7, 0.9, 1.35).toNonIndexed();
    cabin.translate(-0.7, 1.23, 0);
    paint(cabin, () => 0xf0f2ef);
    parts.push(cabin);
    const winBand = new THREE.BoxGeometry(1.74, 0.46, 1.39).toNonIndexed();
    winBand.translate(-0.7, 1.35, 0);
    paint(winBand, () => 0x16242e);
    parts.push(winBand);
    // Roof: red, overhanging the cabin.
    const roof = new THREE.BoxGeometry(1.95, 0.09, 1.55).toNonIndexed();
    roof.translate(-0.7, 1.72, 0);
    paint(roof, () => 0xb83a2e);
    parts.push(roof);
    // Mast + small radar bar on top.
    const mast = new THREE.CylinderGeometry(0.06, 0.06, 2.2, 6).toNonIndexed();
    mast.translate(-0.7, 2.85, 0);
    paint(mast, () => 0x9aa4a8);
    parts.push(mast);
    const radar = new THREE.BoxGeometry(0.72, 0.07, 0.12).toNonIndexed();
    radar.translate(-0.7, 3.82, 0);
    paint(radar, () => 0xd8dee0);
    parts.push(radar);
    // Aft bench, wooden.
    const bench = new THREE.BoxGeometry(0.7, 0.35, 1.0).toNonIndexed();
    bench.translate(-1.7, 0.99, 0);
    paint(bench, () => 0x7a5a34);
    parts.push(bench);
    // Two orange fenders hanging on the hull sides.
    for (const side of [-1, 1]) {
      const fender = new THREE.CylinderGeometry(0.16, 0.16, 0.52, 10).toNonIndexed();
      fender.translate(0.6, 0.45, side * 0.98);
      paint(fender, () => 0xff7a1a);
      parts.push(fender);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.25 }));
    mesh.castShadow = false;
    const g = new THREE.Group();
    g.name = 'sonar-deco-boat';
    g.position.set(bx, by - 0.3, CZ);
    g.rotation.y = Math.PI / 2;
    g.add(mesh);
    this.boatMesh = g;
    this.group.add(g);
  }

  private buildClusters() {
    const rnd = mulberry(2073);
    const placed: { x: number; z: number }[] = [];
    for (let ci = 0; ci < NEED; ci++) {
      let x = CX + 60, z = CZ;
      for (let tries = 0; tries < 60; tries++) {
        const a = rnd() * Math.PI * 2;
        const d = 45 + rnd() * 85;
        const tx = CX + Math.sin(a) * d, tz = CZ + Math.cos(a) * d;
        if (!this.isWater(tx, tz)) continue;
        if (placed.some((p) => (p.x - tx) ** 2 + (p.z - tz) ** 2 < 35 * 35)) continue;
        x = tx; z = tz; break;
      }
      placed.push({ x, z });
      this.clusters.push({ x, z, y: this.waterYAt(x, z), found: false });
    }
    this.buoys = inst.batch('sphere', NEED * PER_CLUSTER, {
      owner: this.group,
      base: new THREE.Matrix4().makeScale(0.55, 0.55, 0.55),
      color: 0xff8c2a,
    });
    for (let ci = 0; ci < NEED; ci++) {
      const c = this.clusters[ci];
      for (let k = 0; k < PER_CLUSTER; k++) {
        const a = (k / PER_CLUSTER) * Math.PI * 2 + ci * 0.7;
        const bx = c.x + Math.cos(a) * 2.2, bz = c.z + Math.sin(a) * 2.2;
        _m.makeTranslation(bx, c.y + 0.35, bz);
        this.buoys.setMatrixAt(ci * PER_CLUSTER + k, _m);
        this.buoys.setColorAt(ci * PER_CLUSTER + k, _col.setHex(k === 0 ? 0xff3b30 : 0xff8c2a));
        this.buoys.handles[ci * PER_CLUSTER + k].setVisible(false);
      }
      const ring = inst.add('ring', { x: c.x, y: c.y + 0.15, z: c.z, scale: 4, color: 0xff8c2a, owner: this.group, visible: false });
      this.answerRings.push(ring);
      const fr = inst.add('ring', { x: c.x, y: c.y + 0.15, z: c.z, scale: 5, color: 0x3cdc5a, owner: this.group, visible: false });
      this.foundRings.push(fr);
    }
    this.ownRing = inst.add('ring', { x: CX, y: this.waterY + 0.15, z: CZ, scale: 1, color: 0x8fe8ff, owner: this.group, visible: false });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  start() { this.startHunt(); }

  private startHunt() {
    if (this.disposed || this.active) return;
    if (!this.open()) {
      this.game.hud?.toast('SONAR PING CLOSED', `The ping station runs ${OPEN_H}:00-${CLOSE_H}:00`);
      return;
    }
    this.active = true;
    this.timeLeft = HUNT_S;
    this.foundCount = 0;
    this.pingCd = 0;
    this.answerAge = -1;
    this.pingAge = -1;
    for (const c of this.clusters) c.found = false;
    for (const r of this.answerRings) r.setVisible(false);
    for (const r of this.foundRings) r.setVisible(false);
    for (const h of this.buoys.handles) h.setVisible(false);
    this.game.bus.emit('mission', { kind: 'start', id: 'sonar-ping-hunt', text: 'Find 4 buoy clusters' });
    this.game.hud?.toast('SONAR PING HUNT', `Find 4 clusters in 5 minutes - finish pays ${PAY.big} dollars`);
  }

  stop() { this.endHunt(false, 'Hunt called off'); }

  private endHunt(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.answerAge = -1;
    this.pingAge = -1;
    this.ownRing.setVisible(false);
    for (const r of this.answerRings) r.setVisible(false);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'sonar-ping-hunt' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'sonar ping hunt' });
      this.game.hud?.toast('ALL FOUR FOUND', `+${PAY.big} dollars - the wreck is yours`);
    } else {
      this.game.hud?.toast('HUNT OVER', `${why} - ${this.foundCount} of ${NEED} clusters`);
    }
  }

  private ping() {
    if (!this.active || this.disposed) return;
    const p = this.game.player?.position;
    if (!p) return;
    if (this.pingCd > 0) {
      this.timeLeft -= 10;
      this.game.hud?.toast('TOO SOON', 'Pinging again silences the water - 10 s off');
      if (this.timeLeft <= 0) this.endHunt(false, 'Time up');
      return;
    }
    const inBoat = !!(this.game as any).boating || !!(this.game as any).flying;
    if (!inBoat && !this.isWater(p.x, p.z)) {
      this.timeLeft -= 10;
      this.game.hud?.toast('BLIND PING', 'No water under the ping - 10 s off');
      if (this.timeLeft <= 0) this.endHunt(false, 'Time up');
      return;
    }
    this.pingCd = COOLDOWN;
    this.pingAge = 0;
    this.pingX = p.x; this.pingZ = p.z;
    this.answerAge = 0;
    this.ownRing.set(p.x, this.waterYAt(p.x, p.z) + 0.15, p.z, 1);
    this.ownRing.setVisible(true);
    for (let i = 0; i < NEED; i++) {
      const ring = this.answerRings[i];
      ring.set(this.clusters[i].x, this.clusters[i].y + 0.15, this.clusters[i].z, 1);
      ring.setVisible(!this.clusters[i].found);
    }
    try {
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: p });
    } catch { /* audio optional */ }
    this.game.hud?.toast('PING', 'Every buoy answers - follow the crossing rings');
  }

  update(dt: number) {
    if (this.disposed || !this.game.player) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const dShore2 = (p.x - this.shoreX) ** 2 + (p.z - CZ) ** 2;
    this.blip.x = this.shoreX; this.blip.z = CZ;
    this.blip.color = this.active ? '#3cdc5a' : '#35e0ff';
    this.game.frameBlips.push(this.blip);

    // Offers: start at the shore, ping wherever the player is while hunting.
    if (!this.active && dShore2 < 30 * 30) {
      (this.game as any).interact?.offer({
        id: 'sonar-ping-start', x: this.shoreX, y: this.groundY + 1, z: CZ, r: 5, priority: 3, vehicleOk: true,
        label: this.open() ? `Start sonar hunt - find 4 buoys, ${PAY.big} dollars` : 'Sonar ping - closed',
        act: () => this.startHunt(),
      });
    }
    if (this.active) {
      const label = this.pingCd > 0 ? `Sonar ping - ready in ${Math.ceil(this.pingCd)}s` : 'Sonar ping';
      (this.game as any).interact?.offer({
        id: 'sonar-ping', x: p.x, y: p.y + 1, z: p.z, r: 4, priority: 4, vehicleOk: true,
        label, act: () => this.ping(),
      });
    }

    // Moored deco boat bobbing (cheap: only the moving part moves).
    if (this.boatMesh) {
      this.boatMesh.position.y = this.waterY - 0.3 + Math.sin(this.game.time * 1.1) * 0.08;
      this.boatMesh.rotation.z = Math.sin(this.game.time * 0.9) * 0.02;
    }

    if (!this.active) {
      this.setHud(dShore2 < 40 * 40 ? (this.open() ? 'SONAR PING HUNT - find 4 buoys, 5 minutes' : `Sonar ping - opens ${OPEN_H}:00`) : '');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endHunt(false, 'Time up'); return; }
    if (this.pingCd > 0) this.pingCd = Math.max(0, this.pingCd - dt);

    const fade = this.raining() ? FADE_RAIN : FADE;
    if (this.pingAge >= 0) {
      this.pingAge += dt;
      this.ownRing.set(this.pingX, this.waterYAt(this.pingX, this.pingZ) + 0.15, this.pingZ, Math.max(1, 1 + this.pingAge * RING_SPEED));
      if (this.pingAge > fade) { this.pingAge = -1; this.ownRing.setVisible(false); }
    }
    if (this.answerAge >= 0) {
      this.answerAge += dt;
      for (let i = 0; i < NEED; i++) {
        if (this.clusters[i].found) continue;
        this.answerRings[i].set(this.clusters[i].x, this.clusters[i].y + 0.15, this.clusters[i].z, Math.max(1, 1 + this.answerAge * RING_SPEED));
      }
      if (this.answerAge > fade) {
        this.answerAge = -1;
        for (const r of this.answerRings) r.setVisible(false);
      }
    }

    // Mark a cluster only while its answer ring is still alive.
    if (this.answerAge >= 0) {
      for (let i = 0; i < NEED; i++) {
        const c = this.clusters[i];
        if (c.found) continue;
        if ((p.x - c.x) ** 2 + (p.z - c.z) ** 2 < FIND_R * FIND_R) {
          c.found = true;
          this.foundCount++;
          this.answerRings[i].setVisible(false);
          this.foundRings[i].setVisible(true);
          for (let k = 0; k < PER_CLUSTER; k++) this.buoys.handles[i * PER_CLUSTER + k].setVisible(true);
          this.game.hud?.toast(`CLUSTER ${this.foundCount}/${NEED}`, this.foundCount >= NEED ? 'All four - wreck found' : 'Buoy cluster marked - ping for the next');
          if (this.foundCount >= NEED) { this.endHunt(true, ''); return; }
        }
      }
    }

    const secs = Math.ceil(this.timeLeft);
    const echo = this.answerAge >= 0 ? ` - echoes ${Math.max(0, Math.ceil(fade - this.answerAge))}s` : '';
    this.setHud(`SONAR ${this.foundCount}/${NEED} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left${echo}`);
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      found: this.foundCount,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      pingReady: this.pingCd <= 0,
      clusters: NEED,
      open: this.open(),
      shoreX: this.shoreX,
      x: CX, z: CZ,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    for (const r of this.answerRings) r.remove();
    for (const r of this.foundRings) r.remove();
    this.ownRing?.remove();
    this.buoys?.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    for (const m of this.matsOwned) m.dispose();
    delete (this.game as any).sonarPingHunt;
  }
}
