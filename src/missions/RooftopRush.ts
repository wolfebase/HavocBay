/**
 * S279 - Rooftop Rush. A timed parkour course across the hero towers only:
 * every roof position and height is read at runtime from
 * city.baseJumpRoofs (Meridian Spire first, then a greedy nearest-roof
 * chain, never a hardcoded height), falling back to tall city.buildings
 * if the skyline is not ready yet. 8 checkpoint rings in order - start
 * gantry on the first roof, parapet / helipad offset rings on the way,
 * finish beacon on the last roof - plus 12 instanced rooftop runners
 * looping the course and cheering at the finish. Press E at the gantry
 * for a 15 dollar entry and a 5-minute run; hitting all 8 pays 250-500
 * dollars scaled by elapsed time, a ring hit within 2 s of the last
 * one pays a 50 dollar flow bonus, falling to street level ends the
 * run but keeps one free retry blip. One run per in-game hour.
 * 08:00-22:00. Rings + runners + merged gantry kit = 3 draw calls.
 * Work is skipped when no run is active or the player is > 600 m away.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Player } from '../entities/Player';
import { inst, type InstBatch } from '../render/SharedInst';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const OPEN = 8, CLOSE = 22, ENTRY = 15, RUN_TIME = 300, FLOW_BONUS = 50;
const MAX_DIST = 600, HIT_R = 4.5, START_R = 5;

interface Roof { name: string; x: number; z: number; roofY: number }
interface Cp { x: number; y: number; z: number; name: string }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) {
  g.translate(x, y, z);
  return tint(flat(g), hex);
}
function personGeometry(): THREE.BufferGeometry {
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

export class RooftopRush implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private group = new THREE.Group();
  private rings!: InstBatch;
  private runners!: THREE.InstancedMesh;
  private hint: HTMLDivElement;
  private hud: HTMLDivElement;
  private built = false;
  private cps: Cp[] = [];
  private running = false;
  private idx = 0; // next checkpoint to hit (0 = start gantry)
  private timeLeft = RUN_TIME;
  private elapsed = 0;
  private lastHitAt = -10;
  private fallGrace = 0;
  private lastRunHour = -1;
  private retryFree = false;
  private retryUntil = 0;
  private lastColorKey = '';
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();
  private runnerU = new Float32Array(12);
  private runnerSpeed = new Float32Array(12);
  private runnerPhase = new Float32Array(12);

  constructor(private game: Game) {
    (game as any).rooftopRush = this;
    for (let i = 0; i < 12; i++) {
      this.runnerU[i] = i / 12; this.runnerSpeed[i] = 0.045 + (i % 5) * 0.006; this.runnerPhase[i] = i * 0.83;
    }
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #ffd23f;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, checkpoints: this.idx, running: this.running,
      total: this.cps.length, built: this.built, timeLeft: +Math.max(0, this.timeLeft).toFixed(1),
      retryFree: this.retryFree, next: this.cps[this.idx] ? { x: +this.cps[this.idx].x.toFixed(1), y: +this.cps[this.idx].y.toFixed(1), z: +this.cps[this.idx].z.toFixed(1), name: this.cps[this.idx].name } : null };
  }

  /** Cheat / harness entry: lift the player onto the start gantry and start if open. */
  start() {
    if (!this.built || !this.cps.length) return;
    this.teleportTo(this.cps[0]);
    this.fallGrace = 3;
    this.enterRun();
  }

  private collectRoofs(): Roof[] {
    const hero = (this.game.city.baseJumpRoofs ?? []).filter((r) => Number.isFinite(r.roofY) && r.roofY > 10);
    if (hero.length >= 3) return hero;
    // Fallback: tallest buildings near the Meridian lot, runtime heights only.
    const tall = (this.game.city.buildings ?? [])
      .filter((b) => b.h > 40)
      .sort((a, b) => Math.hypot(a.x + 41, a.z + 123) - Math.hypot(b.x + 41, b.z + 123))
      .slice(0, 7)
      .map((b) => ({ name: 'Tall Tower', x: b.x, z: b.z, roofY: b.h + 0.18 }));
    return hero.length ? hero.concat(tall.filter((t) => !hero.some((h) => Math.hypot(h.x - t.x, h.z - t.z) < 10))) : tall;
  }

  private tryBuild() {
    if (this.built) return;
    const roofs = this.collectRoofs();
    if (roofs.length < 3) return; // skyline still building; poll again next frame
    // Start on Meridian Spire if present, else the tallest roof.
    let start = roofs.find((r) => /meridian/i.test(r.name));
    if (!start) start = [...roofs].sort((a, b) => b.roofY - a.roofY)[0];
    // Greedy nearest chain visits every roof once.
    const chain: Roof[] = [start], rest = roofs.filter((r) => r !== start);
    while (rest.length) {
      const last = chain[chain.length - 1];
      let bi = 0, bd = Infinity;
      rest.forEach((r, i) => { const d = Math.hypot(r.x - last.x, r.z - last.z); if (d < bd) { bd = d; bi = i; } });
      chain.push(rest.splice(bi, 1)[0]);
    }
    // 8 rings: one per roof (parapet / helipad offsets), plus a second finish ring.
    const offsets: [number, number][] = [[0, 0], [6, 0], [-6, 0], [0, 6], [0, -6], [6, 6], [-6, -6], [9, 0]];
    this.cps = chain.slice(0, 8).map((r, i) => {
      const o = offsets[i % offsets.length];
      return { x: r.x + o[0], y: r.roofY + 1.2, z: r.z + o[1], name: r.name };
    });
    if (this.cps.length < 8) {
      const last = this.cps[this.cps.length - 1];
      while (this.cps.length < 8) this.cps.push({ x: last.x + 9, y: last.y, z: last.z, name: last.name });
    }
    this.buildKit();
    this.built = true;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const start = this.cps[0], fin = this.cps[this.cps.length - 1];
    const arch = (cp: Cp, hex: number, banner: string) => {
      for (const s of [-1, 1]) {
        parts.push(part(new THREE.BoxGeometry(0.28, 4.2, 0.28), cp.x + s * 3, cp.y + 0.6, cp.z, 0x6b4a2a));
        parts.push(part(new THREE.BoxGeometry(0.6, 0.6, 0.6), cp.x + s * 3, cp.y + 3.9, cp.z, hex));
      }
      parts.push(part(new THREE.BoxGeometry(6.6, 0.8, 0.16), cp.x, cp.y + 4.0, cp.z, hex));
      parts.push(part(new THREE.BoxGeometry(6.6, 0.35, 0.18), cp.x, cp.y + 3.4, cp.z, 0x222831));
      void banner;
    };
    if (start) arch(start, 0xffd23f, 'START');
    if (fin && fin !== start) {
      arch(fin, 0x3aff7a, 'FINISH');
      // Finish beacon: tall pole + big glowing beacon above the last ring.
      parts.push(part(new THREE.CylinderGeometry(0.14, 0.18, 9, 8), fin.x, fin.y + 4.5, fin.z, 0x8899aa));
      parts.push(part(new THREE.OctahedronGeometry(0.7), fin.x, fin.y + 9.6, fin.z, 0x3aff7a));
    }
    // Helipad discs on the two middle roofs (flat, readable from the street).
    for (const i of [2, 4]) {
      const cp = this.cps[i];
      if (!cp) continue;
      const disc = new THREE.CylinderGeometry(3.2, 3.2, 0.12, 24); disc.translate(cp.x, cp.y - 0.9, cp.z);
      parts.push(tint(flat(disc), 0x2c3e50));
    }
    // shared glowing hoops lying flat (one draw for every checkpoint hoop in the city): radius 2.2
    this.rings = inst.batch('hoopEmber', this.cps.length, { owner: this.group, base: new THREE.Matrix4().makeRotationX(Math.PI / 2).scale(new THREE.Vector3(2.2, 2.2, 2.2)) });
    this.rings.name = 'rooftop-rush-rings';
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
    this.runners = new THREE.InstancedMesh(personGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }), 12);
    this.runners.name = 'rooftop-rush-runners'; this.runners.frustumCulled = false;
    this.runners.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const shirts = [0x2456d6, 0xe25822, 0x2fa84f, 0xf2b705, 0x8a4a6a, 0xd92b1e, 0x3aa0b8, 0xc94a8a, 0x555b66, 0x9c7a44, 0x1f7a6d, 0x7030a0];
    for (let i = 0; i < 12; i++) { this.tmp.setHex(shirts[i]); this.runners.setColorAt(i, this.tmp); }
    if (this.runners.instanceColor) this.runners.instanceColor.needsUpdate = true;
    this.group.add(this.runners);
    this.folk = dressPeople(this.runners, 'casual', { trial: true, owner: this.runners });
    const kit = new THREE.Mesh(mergeGeometries(parts, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }));
    kit.name = 'rooftop-rush-gantry'; kit.frustumCulled = false;
    this.group.add(kit);
  }

  private nearStart(): boolean {
    if (!this.cps.length || this.game.player.vehicle) return false;
    const p = this.game.player.position, s = this.cps[0];
    return Math.hypot(p.x - s.x, p.z - s.z) < START_R && Math.abs(p.y - s.y) < 4;
  }

  private enterRun() {
    const tod = this.game.gfx.timeOfDay;
    if (tod < OPEN || tod >= CLOSE) { this.game.bus.emit('toast', { big: 'RUSH CLOSED', small: `Rooftop Rush runs ${OPEN}:00-${CLOSE}:00` }); return; }
    const hour = Math.floor(tod);
    if (this.retryFree) { this.retryFree = false; }
    else {
      if (hour === this.lastRunHour) { this.game.bus.emit('toast', { big: 'ONE RUN PER HOUR', small: 'Come back on the next hour' }); return; }
      if (this.game.player.cash < ENTRY) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `Entry is ${ENTRY} dollars` }); return; }
      this.game.bus.emit('cash', { amount: -ENTRY, reason: 'Rooftop Rush entry' });
    }
    this.lastRunHour = hour;
    this.running = true; this.idx = 1; this.timeLeft = RUN_TIME; this.elapsed = 0; this.lastHitAt = -10; this.fallGrace = 2;
    this.lastColorKey = '';
    this.game.bus.emit('toast', { big: 'ROOFTOP RUSH!', small: `${this.cps.length} rings - hit them in order, stay on the roofs` });
    this.game.shake += 0.08;
  }

  private finishRun() {
    const pay = 250 + Math.round(Math.max(0, Math.min(1, (RUN_TIME - this.elapsed) / RUN_TIME)) * 250);
    this.running = false;
    this.game.bus.emit('cash', { amount: pay, reason: 'Rooftop Rush' });
    this.game.bus.emit('toast', { big: 'RUSH COMPLETE!', small: `+${pay} dollars in ${this.elapsed.toFixed(0)}s - all ${this.cps.length} rings` });
    this.setHud(''); this.setHint('');
  }

  private endRun(reason: string, retry: boolean) {
    this.running = false;
    if (retry) {
      this.retryFree = true; this.retryUntil = this.game.time + 60;
      if (this.cps[0]) this.game.frameBlips.push({ x: this.cps[0].x, z: this.cps[0].z, color: '#ffd23f', size: 2.4 });
      this.game.bus.emit('toast', { big: reason, small: 'Free retry blip at the start gantry for 60s' });
    } else {
      this.game.bus.emit('toast', { big: reason, small: 'Entry lost - rings reset at the start' });
    }
    this.setHud(''); this.setHint('');
  }

  private teleportTo(cp: Cp) {
    const p = this.game.player;
    p.body.setTranslation({ x: cp.x, y: cp.y + Player.HALF_H + Player.RADIUS, z: cp.z }, true);
    p.position.set(cp.x, cp.y, cp.z);
    p.velocity.set(0, 0, 0);
  }

  private refreshColors(t: number) {
    const key = `${this.running}|${this.idx}`;
    if (key !== this.lastColorKey) {
      this.lastColorKey = key;
      for (let i = 0; i < this.cps.length; i++) {
        this.tmp.setHex(!this.running ? 0x335577 : i < this.idx ? 0x2fa84f : i === this.idx ? 0xffd23f : 0x335577);
        this.rings.setColorAt(i, this.tmp);
      }
      if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
    }
    if (this.running && this.idx < this.cps.length) {
      const cp = this.cps[this.idx];
      const s = 1 + Math.sin(t * 5) * 0.14;
      this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(cp.x, cp.y + Math.sin(t * 3) * 0.15, cp.z); this.scl.set(s, 1, s);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.rings.setMatrixAt(this.idx, this.mat);
      this.rings.instanceMatrix.needsUpdate = true;
    }
  }

  /** Runners loop the ring polyline; gaps between roofs are flown as arcs. */
  private animateRunners(t: number) {
    if (this.cps.length < 2) return;
    const n = this.cps.length;
    let total = 0;
    for (let i = 0; i < n; i++) {
      const a = this.cps[i], b = this.cps[(i + 1) % n];
      total += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    }
    for (let i = 0; i < 12; i++) {
      this.runnerU[i] = (this.runnerU[i] + this.runnerSpeed[i] * (1 / 60)) % 1;
      let d = this.runnerU[i] * total, a = this.cps[0], b = this.cps[1], seg = 0;
      for (; seg < n - 1; seg++) {
        const len = Math.hypot(this.cps[seg + 1].x - this.cps[seg].x, this.cps[seg + 1].y - this.cps[seg].y, this.cps[seg + 1].z - this.cps[seg].z);
        if (d <= len) { a = this.cps[seg]; b = this.cps[seg + 1]; break; }
        d -= len;
      }
      if (seg >= n - 1) { a = this.cps[n - 1]; b = this.cps[0]; }
      const len = Math.max(0.001, Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z));
      const u = Math.min(1, d / len);
      const gap = Math.abs(a.y - b.y) > 1 || Math.hypot(b.x - a.x, b.z - a.z) > 30;
      const arc = gap ? Math.sin(u * Math.PI) * 5 : 0;
      // Cheer (bigger bob) near the finish ring.
      const nearFinish = Math.hypot(this.pos.set(a.x, 0, a.z).x - this.cps[n - 1].x, a.z - this.cps[n - 1].z) < 12;
      const bob = Math.abs(Math.sin(t * (nearFinish ? 9 : 6) + this.runnerPhase[i])) * (nearFinish ? 0.35 : 0.12);
      const yaw = Math.atan2(b.x - a.x, b.z - a.z);
      this.euler.set(0, yaw, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(a.x + (b.x - a.x) * u, a.y + (b.y - a.y) * u + arc + bob, a.z + (b.z - a.z) * u);
      this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.runners.setMatrixAt(i, this.mat);
    }
    this.runners.instanceMatrix.needsUpdate = true;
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
    if (dt <= 0) return;
    this.tryBuild();
    if (!this.built || !this.cps.length) return;
    const g = this.game, p = g.player.position, tod = g.gfx.timeOfDay;
    const open = tod >= OPEN && tod < CLOSE;
    const nearAny = this.cps.some((c) => Math.hypot(p.x - c.x, p.z - c.z) <= MAX_DIST);
    this.group.visible = (open && nearAny) || this.running;
    if (!open && !this.running) { this.setHint(''); this.setHud(''); return; }
    const t = g.time;
    this.refreshColors(t);
    if (nearAny || this.running) this.animateRunners(t);
    if (!this.running) {
      if (this.retryFree && t > this.retryUntil) this.retryFree = false;
      if (open && !g.dead && this.nearStart()) {
        this.setHint(this.retryFree ? 'E - Rooftop Rush retry (free)' : `E - Rooftop Rush entry (${ENTRY} dollars, ${this.cps.length} rings, 5 min)`);
        if (g.input.pressed('KeyE')) this.enterRun();
      } else this.setHint('');
      return;
    }
    this.timeLeft -= dt; this.elapsed += dt; this.fallGrace = Math.max(0, this.fallGrace - dt);
    if (this.timeLeft <= 0) { this.endRun('OUT OF TIME!', false); return; }
    if (g.player.vehicle || g.dead) { this.endRun('RUN CANCELLED', false); return; }
    const next = this.cps[this.idx];
    if (next) {
      const d = Math.hypot(p.x - next.x, p.y - next.y, p.z - next.z);
      if (d < HIT_R) {
        const gap = this.elapsed - this.lastHitAt;
        this.lastHitAt = this.elapsed;
        if (this.idx === this.cps.length - 1) { this.finishRun(); return; }
        this.idx++; this.fallGrace = 2; g.shake += 0.04;
        if (gap < 2 && gap > 0) {
          this.game.bus.emit('cash', { amount: FLOW_BONUS, reason: 'Rooftop Rush flow bonus' });
          this.game.bus.emit('toast', { big: `RING ${this.idx}/${this.cps.length - 1}`, small: `Flow bonus +${FLOW_BONUS} dollars - keep the chain` });
        } else {
          this.game.bus.emit('toast', { big: `RING ${this.idx}/${this.cps.length - 1}`, small: next.name });
        }
        this.lastColorKey = '';
      } else {
        g.frameBlips.push({ x: next.x, z: next.z, color: '#ffd23f', size: 2.2 });
        this.setHint(`Ring ${Math.min(this.idx, this.cps.length - 1)}/${this.cps.length - 1} - ${next.name}`);
      }
    }
    // Fell to street level (not just between roofs): end, one free retry.
    if (this.fallGrace <= 0 && this.idx > 1 && p.y < 3) this.endRun('FELL TO THE STREET!', true);
    const mm = Math.floor(Math.max(0, this.timeLeft) / 60), ss = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`ROOFTOP RUSH  ${this.idx}/${this.cps.length - 1} rings  ${mm}:${String(ss).padStart(2, '0')}`);
  }
}
