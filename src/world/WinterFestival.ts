/**
 * S87 — Snow in the bay: the unexpected winter festival. Once every 7 in-game
 * days at noon the whole city gets a snowfall (one Points pool, 4000 flakes),
 * patchy snow on the avenue and the sled hill, 8 market stalls on its pavements,
 * a cocoa cart, an ice-sculpture timing contest and a sled run down the north
 * hill near (968, -893). Sled: hold W for speed, A/D to steer, dodge 6 flagged
 * trees, finish under 45 s for 100-250 dollars. Cocoa heals +20 HP for 8 dollars.
 * Snow melts over 60 s when the festival ends. start() forces a festival.
 */
import { softDot } from '../fx/softDot';
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { streetSnow } from '../fx/StreetSnow';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { charge } from '../core/Wallet';

const HILL = { x: 968, z: -893 };
const TOP = { x: 990, z: -945 };
const FINISH = { x: 947, z: -842 };
/** unit vector to the left of the run (seen downhill) */
const RUN = Math.hypot(FINISH.x - TOP.x, FINISH.z - TOP.z), LX = (FINISH.z - TOP.z) / RUN, LZ = -(FINISH.x - TOP.x) / RUN;
// all on free stretches of the pavement (kerb at 9 m, house fronts at 13.5 m), clear of trees, lamps and the lanes
const COCOA = { x: -24, z: -11.8 };
const SCULPT = { x: 104, z: 11.8 };
const STALLS: [number, number][] = [[-135, -11.8], [-114, 11.8], [-60, -11.8], [-31, 11.8], [25, -11.8], [57, 11.8], [107, -11.8], [139, 11.8]];
const FESTIVAL_REAL = 360;
const MELT_TIME = 60;
const TREE_OFF: [number, number][] = [[-2.6, 0.16], [2.8, 0.3], [-3.2, 0.44], [2.4, 0.58], [-2, 0.72], [3, 0.86]]; // metres to the left of the run, share of the way down

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class WinterFestival implements System {
  private group = new THREE.Group();
  private snow!: THREE.Points;
  private snowPos = new Float32Array(4000 * 3);
  private snowVel = new Float32Array(4000);
  private flakes = new Float32Array(4000);
  private trees!: THREE.InstancedMesh;
  private treePos: { x: number; z: number; y: number }[] = [];
  private sled!: THREE.Mesh;
  private overlay!: THREE.Mesh;
  private hint: HTMLDivElement;
  private hud: HTMLDivElement;
  private lastHint = '';
  private lastHud = '';
  private phase: 'off' | 'fest' | 'melt' = 'off';
  private festT = 0;
  private meltT = 0;
  private totalHours = 0;
  private lastFestDay = -1;
  private announced = false;
  private cocoaCd = 0;
  private riding = false;
  private rideT = 0;
  private rideProg = 0;
  private rideLat = 0;
  private rideSpeed = 0;
  private hits = new Set<number>();
  private contest = 0;
  private contestT = 0;
  private contestHits = 0;
  private mat = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private pos = new THREE.Vector3();
  private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).winterFest = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#dff1ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,14,26,.75);border:2px solid #9fd8ff;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.buildKit();
    this.buildTrees();
    this.buildSnow();
    this.buildSled();
    this.group.visible = false;
    this.sled.visible = false;
    game.gfx.scene.add(this.group);
    this.resetFlakes();
  }

  debug() {
    return {
      active: this.phase !== 'off' || this.riding || this.contest > 0,
      visible: this.group.visible,
      snow: this.phase === 'fest' ? 4000 : 0,
      riders: this.riding ? 1 : 0,
      phase: this.phase, riding: this.riding, contest: this.contestHits,
      x: this.riding ? +this.rideX().toFixed(1) : 0, z: this.riding ? +this.rideZ().toFixed(1) : 0,
    };
  }

  /** Force a festival (cheat / on-air demo). */
  start() { if (this.phase === 'off') { this.phase = 'fest'; this.festT = FESTIVAL_REAL; this.game.bus.emit('toast', { big: 'WINTER FESTIVAL!', small: 'Snow in the bay — sled hill, market stalls and hot cocoa' }); } }

  private heightAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const stripe = [0xc8322a, 0xffffff, 0x1a6ac8, 0xffffff, 0xf2b705, 0xffffff, 0x2fa84f, 0xffffff];
    STALLS.forEach(([sx, sz], i) => {
      const roof = stripe[i % stripe.length], q = Math.sign(sz), Y = 0.18; // q: the open side faces the road, Y: the pavement is a slab
      parts.push(part(new THREE.BoxGeometry(8, 1.0, 1.8), sx, Y + 0.5, sz, 0, 0, 0, 0x7a5230));
      parts.push(part(new THREE.BoxGeometry(8.6, 0.18, 2.3), sx, Y + 2.45, sz, 0, 0, 0, roof));
      parts.push(part(new THREE.BoxGeometry(8.6, 0.35, 0.2), sx, Y + 2.25, sz - q * 1.08, 0, 0, 0, 0xffffff));
      for (const px of [-3.8, 3.8]) parts.push(part(new THREE.BoxGeometry(0.18, 2.4, 0.18), sx + px, Y + 1.2, sz - q * 0.98, 0, 0, 0, 0x4a3420));
      for (let j = 0; j < 4; j++) {
        parts.push(part(new THREE.BoxGeometry(0.7, 0.45, 0.7), sx - 3 + j * 2, Y + 1.22, sz - q * (0.4 - (j % 2) * 0.6), 0, 0, 0, [0xe23b2e, 0xf2b705, 0x2fa84f, 0x9b30ff][j]));
        parts.push(part(new THREE.CylinderGeometry(0.14, 0.14, 0.5, 7), sx - 2.2 + j * 2, Y + 1.25, sz - q * 0.55, 0, 0, 0, 0xffffff));
      }
      parts.push(part(new THREE.BoxGeometry(1.6, 0.7, 0.2), sx, Y + 2.9, sz - q * 0.9, 0, 0, 0, 0xffd76a));
    });
    // Cocoa cart: cart body, boiler, steam pot, awning, sign.
    parts.push(part(new THREE.BoxGeometry(3.4, 1.1, 1.8), COCOA.x, 0.95, COCOA.z, 0, 0, 0, 0x8a3b2a));
    parts.push(part(new THREE.CylinderGeometry(0.45, 0.45, 0.7, 10), COCOA.x - 0.6, 1.7, COCOA.z, 0, 0, 0, 0xb8bcc4));
    parts.push(part(new THREE.BoxGeometry(3.8, 0.12, 2.2), COCOA.x, 2.3, COCOA.z, 0, 0, 0, 0xc8322a));
    parts.push(part(new THREE.BoxGeometry(2.4, 0.7, 0.2), COCOA.x, 2.9, COCOA.z, 0, 0, 0, 0xffd76a));
    // Ice-sculpture contest: frozen swan-ish sculpture on a plinth + judges table.
    parts.push(part(new THREE.BoxGeometry(2.4, 0.6, 2.4), SCULPT.x, 0.45, SCULPT.z, 0, 0, 0, 0x6a6f7a));
    parts.push(part(new THREE.SphereGeometry(0.7, 12, 9), SCULPT.x, 1.3, SCULPT.z, 0, 0, 0, 0xbfe8ff));
    parts.push(part(new THREE.SphereGeometry(0.32, 10, 8), SCULPT.x, 2.15, SCULPT.z, 0, 0, 0, 0xd8f4ff));
    parts.push(part(new THREE.ConeGeometry(0.22, 0.7, 8), SCULPT.x, 2.1, SCULPT.z - 0.5, 0.9, 0, 0, 0xe23b2e));
    parts.push(part(new THREE.BoxGeometry(3.2, 1.0, 1.2), SCULPT.x + 3.4, 0.68, SCULPT.z, 0, 0, 0, 0x7a5230));
    // Sled hill: snow ribbon following the ground from top to finish, plus start banner.
    // A draped sheet: every grid point lies 12 cm above the real ground, the edges dip into the grass.
    const ribbon = new THREE.PlaneGeometry(1, 1, 8, 48), rp = ribbon.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < rp.count; i++) {
      const u = rp.getX(i), t = 0.5 - rp.getY(i), lat = u * 11, edge = Math.abs(u) > 0.49 ? -0.15 : 0.12;
      const x = TOP.x + (FINISH.x - TOP.x) * t + LX * lat, z = TOP.z + (FINISH.z - TOP.z) * t + LZ * lat;
      rp.setXYZ(i, x, this.heightAt(x, z) + edge, z);
    }
    ribbon.computeVertexNormals();
    if (ribbon.getAttribute('normal').getY(0) < 0) { const ix = ribbon.index!; for (let i = 0; i < ix.count; i += 3) { const q = ix.getX(i); ix.setX(i, ix.getX(i + 2)); ix.setX(i + 2, q); } ribbon.computeVertexNormals(); }
    parts.push(tint(flat(ribbon), 0xeef6ff));
    parts.push(part(new THREE.BoxGeometry(0.14, 3.2, 0.14), TOP.x - 5, this.heightAt(TOP.x, TOP.z) + 1.6, TOP.z, 0, 0, 0, 0x333845));
    parts.push(part(new THREE.BoxGeometry(0.14, 3.2, 0.14), TOP.x + 5, this.heightAt(TOP.x, TOP.z) + 1.6, TOP.z, 0, 0, 0, 0x333845));
    parts.push(part(new THREE.BoxGeometry(10.4, 0.8, 0.2), TOP.x, this.heightAt(TOP.x, TOP.z) + 3.0, TOP.z, 0, 0, 0, 0xffd76a));
    this.group.add(new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({vertexColors: true, roughness: 0.85, emissive: 0x221a08, emissiveIntensity: 0.35 })));
    // White avenue overlay (fades during melt).
    this.overlay = streetSnow(-190, 190, 0, 0.75, 'winter-avenue-snow');
    this.group.add(this.overlay);
  }

  private treeGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.CylinderGeometry(0.18, 0.28, 1.6, 7), 0, 0.8, 0, 0, 0, 0, 0x5a4028));
    parts.push(part(new THREE.ConeGeometry(2.0, 3.2, 9), 0, 3.0, 0, 0, 0, 0, 0x1f6a3a));
    parts.push(part(new THREE.ConeGeometry(1.5, 2.6, 9), 0, 4.6, 0, 0, 0, 0, 0x2a8a4c));
    parts.push(part(new THREE.BoxGeometry(0.9, 0.45, 0.06), 0, 3.4, 1.9, 0, 0, 0, 0xff2a2a));
    return mergeGeometries(parts, false)!;
  }

  private buildTrees() {
    this.trees = new THREE.InstancedMesh(this.treeGeometry(), mats.std({vertexColors: true, roughness: 0.9 }), TREE_OFF.length);
    this.trees.name = 'winter-flag-trees';
    this.trees.frustumCulled = false;
    this.trees.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (const [lat, t] of TREE_OFF) {
      const x = TOP.x + (FINISH.x - TOP.x) * t + LX * lat, z = TOP.z + (FINISH.z - TOP.z) * t + LZ * lat;
      this.treePos.push({ x, z, y: this.heightAt(x, z) });
    }
    this.group.add(this.trees);
  }

  private buildSnow() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.snowPos, 3));
    this.snow = new THREE.Points(geo, new THREE.PointsMaterial({ map: softDot(), color: 0xffffff, size: 0.12, sizeAttenuation: true, transparent: true, opacity: 0.9, depthWrite: false }));
    this.snow.name = 'winter-snow';
    this.snow.frustumCulled = false;
    this.group.add(this.snow);
  }

  private buildSled() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(0.7, 0.1, 1.7), 0, 0.25, 0, 0, 0, 0, 0xc8322a));
    for (const s of [-1, 1]) {
      parts.push(part(new THREE.CylinderGeometry(0.05, 0.05, 1.6, 7), s * 0.32, 0.1, 0, 0, 0, Math.PI / 2, 0xd8d8dc));
      parts.push(part(new THREE.BoxGeometry(0.08, 0.3, 0.08), s * 0.32, 0.4, -0.7, 0, 0, 0, 0x8a3b2a));
    }
    this.sled = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({vertexColors: true, roughness: 0.5 }));
    this.sled.name = 'winter-sled';
  }

  private resetFlakes() {
    for (let i = 0; i < 4000; i++) {
      this.snowPos[i * 3] = (Math.random() - 0.5) * 130;
      this.snowPos[i * 3 + 1] = Math.random() * 26;
      this.snowPos[i * 3 + 2] = (Math.random() - 0.5) * 130;
      this.snowVel[i] = 2.2 + Math.random() * 2.6;
      this.flakes[i] = Math.random() * 6.28;
    }
  }

  private rideX(): number {
    const px = TOP.x + (FINISH.x - TOP.x) * this.rideProg + Math.sin(this.rideProg * 3.1) * 2;
    return px + LX * this.rideLat;
  }
  private rideZ(): number {
    const pz = TOP.z + (FINISH.z - TOP.z) * this.rideProg + Math.cos(this.rideProg * 2.7) * 2;
    return pz + LZ * this.rideLat;
  }

  private startRide() {
    const p = this.game.player;
    this.riding = true; this.rideT = 0; this.rideProg = 0; this.rideLat = 0; this.rideSpeed = 0; this.hits.clear();
    p.frozen = true;
    this.sled.visible = true;
    this.game.bus.emit('toast', { big: 'SLED RUN!', small: 'Hold W for speed · A/D steer · dodge the flagged trees · finish under 45 s' });
  }

  private endRide(pay: number, msg: string) {
    const p = this.game.player;
    this.riding = false;
    p.frozen = false;
    p.velocity.set(0, 0, 0);
    this.sled.visible = false;
    this.hud.style.opacity = '0';
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'Winter sled run' });
    this.game.bus.emit('toast', { big: 'OFF THE SLED', small: msg + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private updateRide(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.endRide(0, 'Ride over'); return; }
    this.rideT += dt;
    if (this.rideT > 90) { this.endRide(0, 'Out of time'); return; }
    const steer = inp.axis('KeyA', 'KeyD');
    this.rideLat = THREE.MathUtils.clamp(this.rideLat - steer * 9 * dt, -4.2, 4.2);
    const target = inp.down('KeyW') ? 19 : 6;
    this.rideSpeed += (target - this.rideSpeed) * Math.min(1, 1.8 * dt);
    this.rideProg += (this.rideSpeed * dt) / Math.hypot(FINISH.x - TOP.x, FINISH.z - TOP.z);
    const x = this.rideX(), z = this.rideZ();
    let y = this.heightAt(x, z) + 0.35;
    for (let i = 0; i < this.treePos.length; i++) {
      if (this.hits.has(i)) continue;
      const tp = this.treePos[i];
      if (Math.hypot(x - tp.x, z - tp.z) < 1.8) {
        this.hits.add(i);
        this.rideSpeed = Math.max(3, this.rideSpeed - 7);
        g.shake += 0.03;
        g.bus.emit('toast', { big: 'TREE!', small: `Flagged pine — ${this.hits.size}/6 hit` });
      }
    }
    p.teleport(new THREE.Vector3(x, y, z));
    p.facing = Math.atan2(FINISH.x - TOP.x, FINISH.z - TOP.z);
    this.sled.position.set(x, y + 0.1, z);
    this.sled.rotation.y = p.facing;
    if (this.rideProg >= 1) {
      const pay = this.rideT < 45 ? (this.hits.size === 0 ? 250 : 200 - this.hits.size * 15) : this.rideT < 70 ? 120 : 100;
      this.endRide(Math.max(50, pay), `Finished in ${this.rideT.toFixed(1)} s`);
      return;
    }
    this.hudT = 0.1;
    this.hudT -= dt;
    const line = `SLED ${Math.round(this.rideProg * 100)}%  ·  ${this.rideSpeed.toFixed(1)} m/s  ·  ${this.rideT.toFixed(1)} s${this.hits.size ? `  ·  trees hit ${this.hits.size}` : ''}\nHold W · A/D steer`;
    if (line !== this.lastHud) { this.lastHud = line; this.hud.textContent = line; }
    this.hud.style.opacity = '1';
  }

  private hudT = 0;

  private updateContest(dt: number) {
    const inp = this.game.input;
    this.contestT += dt;
    const marker = (Math.sin(this.contestT * 3.2) * 0.5 + 0.5);
    const inZone = marker > 0.72 && marker < 0.92;
    if (inp.pressed('KeyE') && inZone && this.contestHits < 3) {
      this.contestHits++;
      this.game.bus.emit('toast', { big: `ICE HIT ${this.contestHits}/3`, small: this.contestHits === 3 ? 'Sculpture judged: flawless' : 'In the green zone — again!' });
      if (this.contestHits >= 3) {
        this.contest = 0;
        this.game.bus.emit('cash', { amount: 50, reason: 'Ice sculpture contest' });
      }
    }
    const line = `ICE SCULPTURE  ${this.contestHits}/3\nMarker ${Math.round(marker * 100)}%${inZone ? '  —  PRESS E!' : ''}`;
    if (line !== this.lastHud) { this.lastHud = line; this.hud.textContent = line; }
    this.hud.style.opacity = '1';
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    this.totalHours += dt * Math.max(g.gfx.timeScale, 1 / 3600);
    const day = Math.floor(this.totalHours / 24);
    const tod = g.gfx.timeOfDay;
    // Festival schedule: noon on every 7th day, plus a once-a-day demo trigger near the sites.
    if (this.phase === 'off') {
      const scheduled = day % 7 === 0 && tod >= 12 && tod < 18;
      const nearSite = Math.hypot(p.x - HILL.x, p.z - HILL.z) < 260 || Math.hypot(p.x, p.z) < 260;
      if ((scheduled || (nearSite && tod >= 8 && tod < 20)) && this.lastFestDay !== day) {
        this.lastFestDay = day;
        this.phase = 'fest'; this.festT = FESTIVAL_REAL;
        this.announced = false;
        g.bus.emit('toast', { big: 'WINTER FESTIVAL!', small: 'Snow in the bay — sled hill, market stalls and hot cocoa' });
      }
    }
    if (this.phase === 'fest') {
      this.festT -= dt;
      if (this.festT <= 0) { this.phase = 'melt'; this.meltT = MELT_TIME; }
    } else if (this.phase === 'melt') {
      this.meltT -= dt;
      if (this.meltT <= 0) { this.phase = 'off'; this.group.visible = false; this.setHint(''); }
    }
    const near = Math.hypot(p.x - HILL.x, p.z - HILL.z) <= 600 || Math.hypot(p.x, p.z) <= 600;
    const showGroup = this.phase !== 'off' && near;
    if (this.group.visible !== showGroup) {
      this.group.visible = showGroup;
      if (!showGroup) this.setHint('');
    }
    this.cocoaCd = Math.max(0, this.cocoaCd - dt);
    if (!showGroup && !this.riding && this.contest <= 0) return;
    if (!this.announced && showGroup) {
      this.announced = true;
      g.bus.emit('toast', { big: 'WINTER FESTIVAL', small: 'Cocoa at the cart, sled at the hill, ice contest at the plinth' });
    }
    // Snow fall around the player.
    if (this.phase === 'fest') {
      const fade = this.phase === 'fest' ? 1 : 0;
      (this.snow.material as THREE.PointsMaterial).opacity = 0.9 * fade;
      (this.overlay.material as THREE.MeshStandardMaterial).opacity = 1;
      const pp = g.player.position;
      this.snow.position.set(pp.x, 0, pp.z);
      for (let i = 0; i < 4000; i++) {
        this.snowPos[i * 3 + 1] -= this.snowVel[i] * dt;
        this.snowPos[i * 3] += Math.sin(this.flakes[i] + g.time * 1.3) * dt * 1.2;
        this.snowPos[i * 3 + 2] += dt * 1.6;
        if (this.snowPos[i * 3 + 1] < 0) { this.snowPos[i * 3 + 1] = 24 + Math.random() * 4; this.snowPos[i * 3] = (Math.random() - 0.5) * 130; this.snowPos[i * 3 + 2] = (Math.random() - 0.5) * 130; }
        if (this.snowPos[i * 3] > 65) this.snowPos[i * 3] -= 130;
        if (this.snowPos[i * 3 + 2] > 65) this.snowPos[i * 3 + 2] -= 130;
      }
      (this.snow.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    } else if (this.phase === 'melt') {
      (this.snow.material as THREE.PointsMaterial).opacity = 0.9 * Math.max(0, this.meltT / MELT_TIME);
      (this.overlay.material as THREE.MeshStandardMaterial).opacity = Math.max(0, this.meltT / MELT_TIME);
    } else {
      (this.snow.material as THREE.PointsMaterial).opacity = 0;
    }
    // Flag trees, pulse the contest plinth flag by recolouring instance 0 subtly (cheap, per frame ok).
    for (let i = 0; i < this.treePos.length; i++) {
      const tp = this.treePos[i];
      this.euler.set(0, Math.atan2(tp.x - HILL.x, tp.z - HILL.z), 0);
      this.quat.setFromEuler(this.euler);
      this.pos.set(tp.x, tp.y, tp.z);
      this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.trees.setMatrixAt(i, this.mat);
    }
    this.trees.instanceMatrix.needsUpdate = true;
    if (this.riding) { this.updateRide(dt); if (this.riding) return; }
    if (this.contest > 0) {
      if (Math.hypot(p.x - SCULPT.x, p.z - SCULPT.z) > 12) { this.contest = 0; this.hud.style.opacity = '0'; return; }
      this.updateContest(dt);
      if (this.contest > 0 && (this.contestHits >= 3)) { this.contest = 0; this.hud.style.opacity = '0'; }
      if (g.player.vehicle || g.dead) { this.contest = 0; this.hud.style.opacity = '0'; }
      return;
    }
    if (g.player.vehicle || g.dead) { this.setHint(''); return; }
    const dCocoa = Math.hypot(p.x - COCOA.x, p.z - COCOA.z);
    const dSculpt = Math.hypot(p.x - SCULPT.x, p.z - SCULPT.z);
    const dTop = Math.hypot(p.x - TOP.x, p.z - TOP.z);
    if (dTop < 7) { this.setHint('E — Sled the hill (45 s for the top prize)'); if (g.input.pressed('KeyE')) this.startRide(); }
    else if (dCocoa < 3.5) { this.setHint(this.cocoaCd > 0 ? `Cocoa cart — cooling off (${Math.ceil(this.cocoaCd)} s)` : 'E — Cocoa, 8 dollars (+20 HP)'); if (this.cocoaCd <= 0 && g.input.pressed('KeyE') && g.player.cash >= 8) { charge(g, 8, 'hot cocoa'); g.player.health = Math.min(100, g.player.health + 20); this.cocoaCd = 30; g.bus.emit('toast', { big: 'HOT COCOA', small: 'Warm, sweet, +20 HP' }); } }
    else if (dSculpt < 3.5) { this.setHint('E — Ice sculpture contest (3 hits in the green zone)'); if (g.input.pressed('KeyE')) { this.contest = 1; this.contestT = 0; this.contestHits = 0; this.game.bus.emit('toast', { big: 'ICE SCULPTURE', small: 'Press E when the marker is in the green zone' }); } }
    else this.setHint('');
    if (this.phase === 'fest') g.frameBlips.push({ x: TOP.x, z: TOP.z, color: '#9fd8ff', size: 1.6 }, { x: COCOA.x, z: COCOA.z, color: '#ff9a3d', size: 1.2 });
  }
}
