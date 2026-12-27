/**
 * S191 — The Rooftop Dash. A timed roof-to-roof sprint across the city using the
 * walkable fire-escape / plank / stair routes from src/world/RoofRoutes.ts
 * (roofRoutes(), never hardcoded roof heights) plus the hero roofs in
 * city.baseJumpRoofs only as a fallback when no route exists. 12 checkpoint
 * rings in order: press E at the start ring for a 25 dollar entry and a
 * 5-minute run, sprint (W) / steer (A/D) along the routes, hit each ring in
 * order; finish all 12 for 200-450 dollars scaled by time left (double under
 * 3 minutes). Falling to the street teleports you back to the last ring.
 * Open 10:00-22:00, rings floodlit by emissive gold at night.
 * One InstancedMesh for the rings, one for the start crowd, one merged kit
 * for the arches: 3 draw calls. Work is skipped when no run is active and
 * the player is > 600 m from every checkpoint.
 */
import * as THREE from 'three';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Player } from '../entities/Player';
import { roofRoutes } from '../world/RoofRoutes';
import { inst, type InstBatch } from '../render/SharedInst';

const OPEN = 10, CLOSE = 22, ENTRY = 25, RUN_TIME = 300;
const MAX_DIST = 600, HIT_R = 4.5, START_R = 4.2;
const START_X = -58, START_Z = 68 /* south pavement of the bank's block; the bank stands in its middle */, FINISH_X = 41, FINISH_Z = -41;

interface Cp { x: number; y: number; z: number; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0, hex = 0xffffff) {
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return tint(flat(g), hex);
}
function crowdGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const torso = new THREE.CapsuleGeometry(0.24, 0.55, 4, 8); torso.translate(0, 1.05, 0);
  parts.push(tint(flat(torso), 0xffffff));
  const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 1.62, 0);
  parts.push(tint(flat(head), 0xf0c8a0));
  for (const s of [-1, 1]) {
    const leg = new THREE.CylinderGeometry(0.09, 0.09, 0.55, 6); leg.translate(s * 0.11, 0.28, 0);
    parts.push(tint(flat(leg), 0x3a3f4a));
    const arm = new THREE.CylinderGeometry(0.07, 0.07, 0.5, 6); arm.translate(s * 0.32, 1.1, 0);
    parts.push(tint(flat(arm), 0xffffff));
  }
  return mergeGeometries(parts, false)!;
}

export class RooftopDash implements System {
  private group = new THREE.Group();
  private rings!: InstBatch;
  private crowd!: THREE.InstancedMesh;
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private hint: HTMLDivElement;
  private hud: HTMLDivElement;
  private cps: Cp[] = [];
  private racing = false;
  private idx = 0; // next checkpoint to hit (0 = start ring)
  private timeLeft = RUN_TIME;
  private elapsed = 0;
  private fallGrace = 0;
  private lastColorKey = '';
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();
  private crowdYaw = new Float32Array(10);
  private crowdPhase = new Float32Array(10);

  constructor(private game: Game) {
    (game as any).roofDash = this;
    for (let i = 0; i < 10; i++) { this.crowdYaw[i] = (i / 10) * Math.PI * 2; this.crowdPhase[i] = i * 0.7; }
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #ffd23f;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.buildCheckpoints();
    this.buildKit();
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  debug() {
    return { active: this.racing, visible: this.group.visible, checkpoints: this.idx, racing: this.racing,
      total: this.cps.length, timeLeft: +Math.max(0, this.timeLeft).toFixed(1),
      next: this.cps[this.idx] ? { x: +this.cps[this.idx].x.toFixed(1), y: +this.cps[this.idx].y.toFixed(1), z: +this.cps[this.idx].z.toFixed(1) } : null };
  }

  /** Cheat / harness entry: start a run if the player is near the start ring. */
  start() { if (this.nearStart()) this.enterRace(); }

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); return Number.isFinite(y) ? y : 0; } catch { return 0; }
  }

  /** 12 rings: start ring + sampled nodes from each roof route (order preserved), last ring = final route node. */
  private buildCheckpoints() {
    const routes = roofRoutes();
    const sy = this.gy(START_X, START_Z);
    this.cps = [{ x: START_X, y: sy + 1.2, z: START_Z }];
    if (routes.length) {
      const counts = routes.length >= 3 ? [4, 4, 3] : routes.length === 2 ? [6, 5] : [11];
      routes.forEach((r, ri) => {
        const n = Math.floor(r.nodes.length / 3);
        if (n < 2) return;
        const want = counts[Math.min(ri, counts.length - 1)];
        const picked = new Set<number>();
        for (let k = 0; k < want; k++) {
          const t = want === 1 ? n - 1 : Math.round((k * (n - 1)) / (want - 1));
          if (picked.has(t)) continue; picked.add(t);
          const i = Math.min(n - 1, Math.max(0, t));
          this.cps.push({ x: r.nodes[i * 3], y: r.nodes[i * 3 + 1] + 1.2, z: r.nodes[i * 3 + 2] });
        }
      });
    }
    if (this.cps.length < 12) {
      // Fallback: hero roofs (runtime heights) then a ground ring at the finish block.
      const roofs = [...(this.game.city.baseJumpRoofs ?? [])]
        .sort((a, b) => Math.hypot(a.x - FINISH_X, a.z - FINISH_Z) - Math.hypot(b.x - FINISH_X, b.z - FINISH_Z));
      for (const r of roofs) {
        if (this.cps.length >= 12) break;
        if (this.cps.some((c) => Math.hypot(c.x - r.x, c.z - r.z) < 6)) continue;
        this.cps.push({ x: r.x, y: r.roofY + 1.2, z: r.z });
      }
    }
    while (this.cps.length > 12) this.cps.pop();
    while (this.cps.length < 12) this.cps.push({ x: FINISH_X, y: this.gy(FINISH_X, FINISH_Z) + 1.2, z: FINISH_Z });
    if (this.cps.length) this.cps[this.cps.length - 1] = { x: this.cps[this.cps.length - 1].x, y: this.cps[this.cps.length - 1].y, z: this.cps[this.cps.length - 1].z };
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const start = this.cps[0], fin = this.cps[this.cps.length - 1];
    const arch = (cp: Cp, hex: number) => {
      for (const s of [-1, 1]) parts.push(part(new THREE.BoxGeometry(0.22, 3.4, 0.22), cp.x + s * 2.6, cp.y + 0.4, cp.z, 0, 0x6b4a2a));
      parts.push(part(new THREE.BoxGeometry(5.6, 0.7, 0.14), cp.x, cp.y + 3.2, cp.z, 0, hex));
      parts.push(part(new THREE.OctahedronGeometry(0.3), cp.x, cp.y + 3.9, cp.z, 0, hex));
    };
    if (start) arch(start, 0xffd23f);
    if (fin && fin !== start) arch(fin, 0x3aff7a);
    // shared glowing hoops lying flat (one draw for every checkpoint hoop in the city): radius 2.2
    this.rings = inst.batch('hoopEmber', this.cps.length, { owner: this.group, base: new THREE.Matrix4().makeRotationX(Math.PI / 2).scale(new THREE.Vector3(2.2, 2.2, 2.2)) });
    this.rings.name = 'rooftop-dash-rings';
    this.rings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < this.cps.length; i++) {
      const cp = this.cps[i];
      this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(cp.x, cp.y, cp.z); this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.rings.setMatrixAt(i, this.mat);
      this.tmp.setHex(0x335577); this.rings.setColorAt(i, this.tmp);
    }
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
    this.crowd = new THREE.InstancedMesh(crowdGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }), 10);
    this.crowd.name = 'rooftop-dash-crowd'; this.crowd.frustumCulled = false;
    this.crowd.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const sp = [0x2456d6, 0xe25822, 0x2fa84f, 0xf2b705, 0x8a4a6a, 0xd92b1e, 0x3aa0b8, 0xc94a8a, 0x555b66, 0x9c7a44];
    for (let i = 0; i < 10; i++) { this.tmp.setHex(sp[i]); this.crowd.setColorAt(i, this.tmp); }
    if (this.crowd.instanceColor) this.crowd.instanceColor.needsUpdate = true;
    this.group.add(this.crowd);
    this.folk = dressPeople(this.crowd, 'casual', { trial: true, owner: this.crowd, still: () => true, act: (i) => (['cheer', 'clap', 'stand'] as const)[i % 3], look: () => ({ bag: null }) });
    const kit = new THREE.Mesh(mergeGeometries(parts, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }));
    kit.name = 'rooftop-dash-arches'; kit.frustumCulled = false;
    this.group.add(kit);
  }

  private nearStart(): boolean {
    if (!this.cps.length || this.game.player.vehicle) return false;
    const p = this.game.player.position, s = this.cps[0];
    return Math.abs(p.x - s.x) < START_R && Math.abs(p.z - s.z) < START_R && Math.abs(p.y - s.y) < 4;
  }

  private enterRace() {
    const tod = this.game.gfx.timeOfDay;
    if (tod < OPEN || tod >= CLOSE) { this.game.bus.emit('toast', { big: 'DASH CLOSED', small: `Rooftop Dash runs ${OPEN}:00-${CLOSE}:00` }); return; }
    if (this.game.player.cash < ENTRY) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `Entry is ${ENTRY} dollars` }); return; }
    this.game.bus.emit('cash', { amount: -ENTRY, reason: 'Rooftop Dash entry' });
    this.racing = true; this.idx = 1; this.timeLeft = RUN_TIME; this.elapsed = 0; this.fallGrace = 0;
    this.lastColorKey = '';
    this.game.bus.emit('toast', { big: 'ROOFTOP DASH!', small: `${this.cps.length} rings - follow the gold ring, 5 minutes on the clock` });
    this.game.shake += 0.08;
  }

  private finishRace() {
    const pay = Math.min(450, 200 + Math.round(this.timeLeft * 2.5));
    const bonus = this.elapsed < 180 ? pay : 0;
    this.racing = false;
    this.game.bus.emit('cash', { amount: pay + bonus, reason: 'Rooftop Dash' });
    this.game.bus.emit('toast', { big: bonus ? 'SUB-3-MINUTE DASH!' : 'DASH COMPLETE!', small: `+${pay + bonus} dollars in ${this.elapsed.toFixed(0)}s` });
    this.setHud(''); this.setHint('');
  }

  private endRace(reason: string) {
    this.racing = false;
    this.game.bus.emit('toast', { big: reason, small: 'Entry lost - the rings reset at the start' });
    this.setHud(''); this.setHint('');
  }

  private teleportTo(cp: Cp) {
    const p = this.game.player;
    p.body.setTranslation({ x: cp.x, y: cp.y + Player.HALF_H + Player.RADIUS, z: cp.z }, true);
    p.position.set(cp.x, cp.y, cp.z);
    p.velocity.set(0, 0, 0);
  }

  private refreshColors(t: number) {
    const key = `${this.racing}|${this.idx}`;
    if (key !== this.lastColorKey) {
      this.lastColorKey = key;
      for (let i = 0; i < this.cps.length; i++) {
        this.tmp.setHex(!this.racing ? 0x335577 : i < this.idx ? 0x2fa84f : i === this.idx ? 0xffd23f : 0x335577);
        this.rings.setColorAt(i, this.tmp);
      }
      if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
    }
    if (this.racing && this.idx < this.cps.length) {
      const cp = this.cps[this.idx];
      const s = 1 + Math.sin(t * 5) * 0.14;
      this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(cp.x, cp.y + Math.sin(t * 3) * 0.15, cp.z); this.scl.set(s, 1, s);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.rings.setMatrixAt(this.idx, this.mat);
      this.rings.instanceMatrix.needsUpdate = true;
    }
  }

  private animateCrowd(t: number) {
    if (!this.cps.length) return;
    const s = this.cps[0];
    for (let i = 0; i < 10; i++) {
      const a = this.crowdYaw[i];
      const bob = Math.abs(Math.sin(t * 6 + this.crowdPhase[i])) * 0.12;
      this.euler.set(0, Math.atan2(-Math.cos(a), -Math.sin(a)), 0); this.quat.setFromEuler(this.euler); // a ring that looks at the start
      this.pos.set(s.x + Math.cos(a) * 4.6, this.gy(s.x, s.z) + bob, s.z + Math.sin(a) * 4.6);
      this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.crowd.setMatrixAt(i, this.mat);
    }
    this.crowd.instanceMatrix.needsUpdate = true;
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text; this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0';
  }
  private setHud(text: string) {
    this.hudT -= 1 / 60;
    if (text !== this.lastHud || this.hudT <= 0) {
      this.lastHud = text; this.hudT = 0.12;
      this.hud.textContent = text; this.hud.style.opacity = text ? '1' : '0';
    }
  }

  update(dt: number) {
    if (dt <= 0 || !this.cps.length) return;
    const g = this.game, p = g.player.position, tod = g.gfx.timeOfDay;
    const open = tod >= OPEN && tod < CLOSE;
    const nearAny = this.cps.some((c) => Math.hypot(p.x - c.x, p.z - c.z) <= MAX_DIST);
    this.group.visible = open && (nearAny || this.racing);
    if (!open && !this.racing) { this.setHint(''); this.setHud(''); return; }
    const t = g.time;
    this.refreshColors(t);
    if (nearAny || this.racing) this.animateCrowd(t);
    if (!this.racing) {
      if (open && !g.dead && this.nearStart()) {
        this.setHint(`E - Rooftop Dash entry (${ENTRY} dollars, ${this.cps.length} rings, 5 min)`);
        if (g.input.pressed('KeyE')) this.enterRace();
      } else this.setHint('');
      return;
    }
    // Racing.
    this.timeLeft -= dt; this.elapsed += dt; this.fallGrace = Math.max(0, this.fallGrace - dt);
    if (this.timeLeft <= 0) { this.endRace('OUT OF TIME!'); return; }
    if (g.player.vehicle || g.dead) { this.endRace('RUN CANCELLED'); return; }
    const next = this.cps[this.idx];
    if (next) {
      const d = Math.hypot(p.x - next.x, p.y - next.y, p.z - next.z);
      if (d < HIT_R) {
        if (this.idx === this.cps.length - 1) { this.finishRace(); return; }
        this.idx++; this.fallGrace = 2; g.shake += 0.04;
        g.bus.emit('toast', { big: `RING ${this.idx}/${this.cps.length - 1}`, small: 'Next ring - stay on the roofs' });
        this.lastColorKey = '';
      } else {
        g.frameBlips.push({ x: next.x, z: next.z, color: '#ffd23f', size: 2.2 });
        this.setHint(`Ring ${Math.min(this.idx, this.cps.length - 1)}/${this.cps.length - 1} - follow the gold ring`);
      }
    }
    // Fallen to the street after being on a roof: back to the last ring.
    const last = this.cps[Math.max(0, this.idx - 1)];
    if (this.fallGrace <= 0 && this.idx > 1 && last.y > 6 && p.y < 2.2) {
      this.teleportTo(last);
      this.fallGrace = 3;
      g.bus.emit('toast', { big: 'FELL TO THE STREET!', small: 'Back on the last ring - keep moving' });
    }
    const mm = Math.floor(Math.max(0, this.timeLeft) / 60), ss = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`ROOFTOP DASH  ${this.idx}/${this.cps.length - 1} rings  ${mm}:${String(ss).padStart(2, '0')}`);
  }
}
