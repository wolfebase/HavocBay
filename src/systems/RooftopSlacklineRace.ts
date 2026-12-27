/**
 * S1477 - Rooftop Slackline Race becomes a balance walk. 08:00-19:00,
 * anchor (82, 82), on foot. Each slackline is a live pendulum: it sags,
 * swings with your lean and with the wind, so you correct with small
 * A/D steps instead of holding anything. Walking near the edge tips the
 * lean away from you and past the edge you fall. The pot grows fastest
 * while the line is calm; threading a ring banks the pot - a calm
 * crossing banks at least PAY.job, a wobbling one banks less - and a
 * fall respawns you at the line start with the pot lost. A rival walker
 * paces the lines on her own visible line. No timer, no 25 s reset.
 * Lines chain the high nodes of roofRoutes() (game.feature('RoofRoutes')
 * is a build function, not a system) and fall back to 4 rooftop points
 * around (82, 82) with merged roof slabs.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { roofRoutes } from '../world/RoofRoutes';

const _t = { x: 0, y: 0, z: 0 };
const CX = 82, CZ = 82;
const KX = 94, KZ = 94; // ground kiosk: 12 m off both street lines (pavement, not the lane)
const GUST_CHANCE = 0.22;
const FALLBACK_PTS: { x: number; y: number; z: number }[] = [
  { x: 60, y: 12, z: 60 }, { x: 104, y: 12, z: 64 }, { x: 102, y: 14, z: 102 }, { x: 62, y: 13, z: 100 },
];
interface Pt { x: number; y: number; z: number }
interface Line { a: Pt; b: Pt; len: number; ring: Pt }

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; }
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry); g.translate(x, y, z); p.push(tint(flat(g), hex));
}

export class RooftopSlacklineRace implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private lineMeshes: THREE.Mesh[] = [];
  private rings: InstHandle[] = [];
  private startRing: InstHandle | null = null;
  private rival: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private balanceHud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastBalanceHud = '';
  private pole = new THREE.Group();
  private blip: Blip = { x: KX, z: KZ, color: '#ffb02e', size: 9 };
  private disposed = false;
  private active = false;
  private lines: Line[] = [];
  private pts: Pt[] = FALLBACK_PTS;
  private idx = 0;
  private hzAcc = 0;
  private fallCd = 0;
  private wasOnLine = false;
  private wins = 0;
  private rivalLine = 0;
  private rivalT = 0;
  private rivalPause = 0;
  private hudT = 0;
  private lean = 0; private leanV = 0; private balancing = false;
  private prevProg = 0; private wobbles = 0; private wobbleArmed = true;
  private balanceGrace = 0;
  private pot = 0;
  private maxLean = 0; private gustTime = 0;
  private wind = 0.15; private windTarget = 0.15; private wasGust = false;

  constructor(private game: Game) {
    (game as any).rooftopSlacklineRace = this;
    this.group.name = 'rooftop-slackline-race';
    game.gfx.scene.add(this.group);
    this.pts = this.resolvePoints();
    this.buildLines();
    this.build();
    this.makeRival();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.balanceHud = document.createElement('div');
    this.balanceHud.style.cssText = 'font:700 20px Rajdhani,sans-serif;color:#fff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.balanceHud);
    this.pole.name = 'slackline-balance-pole';
    const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 2.0, 6), mats.std({ color: 0xdddddd, roughness: 0.4, metalness: 0.6 }));
    stick.position.y = 1.0; stick.castShadow = false; stick.userData.noBatch = true;
    const top = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), mats.std({ color: 0xffb02e, roughness: 0.4, metalness: 0.4, emissive: 0x664400, emissiveIntensity: 0.8 }));
    top.position.y = 2.02; top.castShadow = false; top.userData.noBatch = true;
    this.pole.add(stick, top); this.pole.visible = false;
    game.gfx.scene.add(this.pole);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'slackline', name: 'SLACKLINE', glyph: 'S', bg: '#8a5a1e',
          rows: () => [{ t: 'Rooftop Slackline Race', s: this.active ? `Line ${this.idx + 1}/4 - pot ${Math.round(this.pot)} dollars` : this.open() ? `4 lines, calm ring +${PAY.job} dollars` : 'Open 08:00-19:00', c: '#ffb02e', act: () => this.start() }],
        });
      } catch { /* phone app optional */ }
    }
  }

  busy(): boolean { return this.active; }
  debug() {
    return { active: this.active, visible: this.group.visible, line: this.idx, lines: this.lines.length, pot: Math.round(this.pot), wind: +this.wind.toFixed(2), gust: this.wind > 0.6, rivalLine: this.rivalLine, wins: this.wins, hours: this.open() ? 'open' : 'closed' };
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 19; }
  private ground(x: number, z: number): number { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ } return 0; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private say(big: string, small: string) {
    this.game.bus.emit('toast', { big, small });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(this.game.player.position.x, 1, this.game.player.position.z) });
  }

  /** High roof-route nodes nearest the anchor, else the fallback loop. */
  private resolvePoints(): Pt[] {
    try {
      this.game.feature('Rooftops'); this.game.feature('RoofRoutes'); // build functions, not systems - checked only
      const routes = roofRoutes();
      if (routes.length) {
        const best = [...routes].sort((a, b) => Math.hypot(a.start[0] - CX, a.start[2] - CZ) - Math.hypot(b.start[0] - CX, b.start[2] - CZ))[0];
        const pts: Pt[] = [];
        for (let i = 0; i + 2 < best.nodes.length; i += 3) {
          const x = best.nodes[i], y = best.nodes[i + 1], z = best.nodes[i + 2];
          if (y > 4 && Math.hypot(x - CX, z - CZ) < 140 && Math.abs(x - Math.round(x / 82) * 82) >= 16 && Math.abs(z - Math.round(z / 82) * 82) >= 16 && !pts.some((n) => Math.hypot(n.x - x, n.z - z) < 9)) pts.push({ x, y, z });
        }
        if (pts.length >= 4) return pts.slice(0, 4);
      }
    } catch { /* fallback below */ }
    return FALLBACK_PTS.map((p) => ({ ...p }));
  }

  private buildLines() {
    this.lines = [];
    for (let i = 0; i < this.pts.length; i++) {
      const a = this.pts[i], b = this.pts[(i + 1) % this.pts.length];
      const len = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
      if (len < 12) continue;
      const ring: Pt = { x: a.x + (b.x - a.x) * 0.78, y: a.y + (b.y - a.y) * 0.78 + 1.1, z: a.z + (b.z - a.z) * 0.78 };
      this.lines.push({ a, b, len, ring });
    }
    if (this.lines.length < 4) this.lines = this.lines.slice(0, 4);
  }

  private build() {
    const p: THREE.BufferGeometry[] = [];
    // One merged kit: ground kiosk + roof slab under every line end + anchor posts.
    part(p, new THREE.BoxGeometry(2.6, 2.4, 2.6), 0x4a3a1e, KX, 1.2, KZ);
    part(p, new THREE.BoxGeometry(3.4, 0.2, 3.4), 0xffb02e, KX, 2.5, KZ);
    part(p, new THREE.CylinderGeometry(0.12, 0.16, 3.8, 6), 0x3a3f4a, KX + 3, 1.9, KZ + 2);
    part(p, new THREE.SphereGeometry(0.35, 10, 8), 0xffb02e, KX + 3, 3.9, KZ + 2);
    const seen = new Set<string>();
    for (const pt of this.pts) {
      const key = `${Math.round(pt.x)},${Math.round(pt.z)}`;
      if (seen.has(key)) continue; seen.add(key);
      const gy = this.ground(pt.x, pt.z);
      part(p, new THREE.BoxGeometry(14, Math.max(1, pt.y - gy), 14), 0x4a5058, pt.x, gy + (pt.y - gy) / 2, pt.z);
      part(p, new THREE.BoxGeometry(15, 0.5, 15), 0x6a7078, pt.x, pt.y + 0.25, pt.z);
      part(p, new THREE.BoxGeometry(15.4, 0.8, 0.35), 0x3a3f46, pt.x, pt.y + 0.7, pt.z - 7.5);
      part(p, new THREE.BoxGeometry(15.4, 0.8, 0.35), 0x3a3f46, pt.x, pt.y + 0.7, pt.z + 7.5);
      part(p, new THREE.BoxGeometry(0.35, 0.8, 15.4), 0x3a3f46, pt.x - 7.5, pt.y + 0.7, pt.z);
      part(p, new THREE.BoxGeometry(0.35, 0.8, 15.4), 0x3a3f46, pt.x + 7.5, pt.y + 0.7, pt.z);
    }
    for (const l of this.lines) {
      for (const e of [l.a, l.b]) {
        part(p, new THREE.CylinderGeometry(0.14, 0.18, 1.6, 6), 0x22252c, e.x, e.y + 0.8, e.z);
        part(p, new THREE.SphereGeometry(0.22, 8, 6), 0xffb02e, e.x, e.y + 1.7, e.z);
      }
    }
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.15 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // At most 4 line meshes, one per slackline: a sagging tube pivoted at
    // its start anchor, so rotating it swings the whole line as a pendulum.
    const lineMat = mats.std({ color: 0xffe680, roughness: 0.5, metalness: 0.3, emissive: 0x554400, emissiveIntensity: 0.7 });
    for (const l of this.lines) {
      const curve = new THREE.QuadraticBezierCurve3(
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(0, -0.35 - l.len * 0.012, l.len / 2),
        new THREE.Vector3(0, l.b.y - l.a.y, l.len),
      );
      const mesh = new THREE.Mesh(new THREE.TubeGeometry(curve, 12, 0.07, 5), lineMat);
      mesh.position.set(l.a.x, l.a.y, l.a.z);
      mesh.rotation.order = 'YXZ';
      mesh.rotation.y = Math.atan2(l.b.x - l.a.x, l.b.z - l.a.z);
      mesh.castShadow = false; mesh.userData.noBatch = true;
      this.group.add(mesh); this.lineMeshes.push(mesh);
      this.rings.push(inst.add('hoopThick', { x: l.ring.x, y: l.ring.y, z: l.ring.z, scale: 1.1, color: 0xffb02e, owner: this.group, visible: false, rotY: mesh.rotation.y }));
    }
    this.startRing = inst.add('ring', { x: KX, y: 0.1, z: KZ, scale: 3, color: 0xffb02e, owner: this.group, visible: false });
  }

  private makeRival() {
    try {
      const r = new CharacterModel(MODELS.woman);
      r.applyLook(randomLook('casual', true, () => 0.3));
      r.whenReady.then(() => r.play('idle', 0)).catch(() => {});
      r.object.visible = true;
      this.game.gfx.scene.add(r.object);
      this.rival = r;
    } catch { /* race still runs without the rival mesh */ }
  }

  private resetBalance() {
    this.lean = 0; this.leanV = 0; this.balancing = false; this.prevProg = 0;
    this.wobbles = 0; this.wobbleArmed = true; this.balanceGrace = 0;
    this.maxLean = 0; this.gustTime = 0;
    this.pole.visible = false; this.setBalanceHud('');
  }
  private setBalanceHud(s: string) {
    if (s === this.lastBalanceHud || !this.balanceHud) return;
    this.lastBalanceHud = s; this.balanceHud.textContent = s; this.balanceHud.style.display = s ? '' : 'none';
  }
  private start() {
    const g = this.game;
    if (this.active || g.player.vehicle || g.dead || !this.lines.length) return;
    if (!this.open()) { g.hud.toast('SLACKLINE RACE CLOSED', 'Open 08:00-19:00'); return; }
    this.active = true; this.idx = 0; this.fallCd = 0; this.wasOnLine = false; this.pot = 0;
    this.wind = 0.15; this.windTarget = 0.15; this.wasGust = false;
    this.resetBalance();
    this.rivalLine = 0; this.rivalT = 0; this.rivalPause = 0;
    this.rings.forEach((r, i) => r.setVisible(i === 0));
    if (this.startRing) this.startRing.setVisible(false);
    if (this.rival) this.rival.object.visible = true;
    const s = this.lines[0].a;
    try { g.player.teleport(new THREE.Vector3(s.x, s.y + 0.2, s.z)); } catch { /* gone */ }
    g.player.facing = Math.atan2(this.lines[0].b.x - s.x, this.lines[0].b.z - s.z);
    g.bus.emit('mission', { kind: 'start', id: 'rooftop-slackline-race', text: 'Walk 4 sagging lines - keep it calm, thread the rings' });
    this.say('SLACKLINE WALK!', `4 lines, no timer - calm crossings bank ${PAY.job} dollars`);
  }

  private thread() {
    const g = this.game;
    if (!this.active || this.idx >= this.lines.length) return;
    // Calm crossing (low peak lean, no wobbles, no gust time) banks at
    // least PAY.job; a wobbling or gusty crossing banks only the pot it built.
    const calm = this.maxLean <= 0.4 && this.wobbles === 0 && this.gustTime < 0.5;
    const pay = calm ? Math.max(Math.round(this.pot), PAY.job) : Math.max(Math.round(this.pot), PAY.petty);
    g.bus.emit('cash', { amount: pay, reason: 'Slackline ring threaded' });
    this.say(calm ? `CALM RING ${this.idx + 1} OF 4!` : `RING ${this.idx + 1} OF 4!`, `${this.wobbles} wobble${this.wobbles === 1 ? '' : 's'}${calm ? ' - line was calm' : ''} - +${pay} dollars`);
    this.idx++; this.pot = 0; this.wasOnLine = false;
    this.resetBalance();
    this.rings.forEach((r, i) => r.setVisible(i === this.idx));
    if (this.idx >= this.lines.length) { this.finish(true); return; }
    // Next line starts where this one ended - drop the player on its start.
    const s = this.lines[this.idx].a;
    try { g.player.teleport(new THREE.Vector3(s.x, s.y + 0.2, s.z)); } catch { /* gone */ }
    g.player.facing = Math.atan2(this.lines[this.idx].b.x - s.x, this.lines[this.idx].b.z - s.z);
  }

  private fall(why = 'FELL OFF THE LINE!') {
    const l = this.lines[this.idx];
    if (!l) return;
    const lost = Math.round(this.pot);
    this.pot = 0; this.fallCd = 3; this.wasOnLine = false; this.resetBalance();
    try { this.game.player.teleport(new THREE.Vector3(l.a.x, l.a.y + 0.2, l.a.z)); } catch { /* gone */ }
    this.game.player.facing = Math.atan2(l.b.x - l.a.x, l.b.z - l.a.z);
    this.say(why, lost > 0 ? `Pot lost - ${lost} dollars gone, back at the line start` : 'Back at the start of the line');
  }

  private finish(ok: boolean) {
    const g = this.game;
    this.active = false;
    this.setHud(''); this.resetBalance();
    this.rings.forEach((r) => r.setVisible(false));
    if (this.startRing) this.startRing.setVisible(false);
    if (this.rival) this.rival.object.visible = false;
    if (ok) {
      this.wins++;
      const beatRival = this.rivalLine < this.lines.length;
      g.bus.emit('cash', { amount: PAY.big, reason: 'Slackline race finished' });
      g.bus.emit('mission', { kind: 'pass', id: 'rooftop-slackline-race' });
      this.say('LINE KING!', beatRival ? `All 4 rings +${PAY.big} dollars - you beat the rival walker` : `All 4 rings +${PAY.big} dollars`);
    } else {
      g.bus.emit('mission', { kind: 'fail', id: 'rooftop-slackline-race' });
      this.say('RACE OVER', `${this.idx}/4 rings - no finish payout`);
    }
  }

  /** 1 Hz wind check only: sample whether the next second is a gust. */
  private tickHz() {
    const gust = Math.random() < GUST_CHANCE;
    this.windTarget = gust ? 1 : 0.15;
    if (gust && !this.wasGust) this.say('GUST!', 'Wind is shoving your lean - small corrections');
    this.wasGust = gust;
  }

  private updateRival(dt: number) {
    const l = this.lines[this.rivalLine];
    if (!l || !this.rival) return;
    if (this.rivalPause > 0) { this.rivalPause -= dt; this.rival.locomote(0); }
    else {
      this.rivalT += dt * 2.4 / l.len;
      if (this.rivalT >= 1) {
        this.rivalT = 0; this.rivalPause = 1;
        this.rivalLine = (this.rivalLine + 1) % this.lines.length;
      }
      this.rival.locomote(2.4);
    }
    const cur = this.lines[this.rivalLine];
    if (cur) {
      const x = cur.a.x + (cur.b.x - cur.a.x) * this.rivalT;
      const z = cur.a.z + (cur.b.z - cur.a.z) * this.rivalT;
      const y = cur.a.y + (cur.b.y - cur.a.y) * this.rivalT - Math.sin(this.rivalT * Math.PI) * 0.35;
      this.rival.object.position.set(x, y, z);
      this.rival.object.rotation.y = Math.atan2(cur.b.x - cur.a.x, cur.b.z - cur.a.z);
      this.rival.update(dt);
    }
  }

  private lineProgress(p: { x: number; y: number; z: number }, l: Line): number {
    const dx = l.b.x - l.a.x, dz = l.b.z - l.a.z;
    return ((p.x - l.a.x) * dx + (p.z - l.a.z) * dz) / (l.len * l.len || 1);
  }

  private updateActive(dt: number) {
    const g = this.game, p = g.player;
    if (g.dead || p.health <= 0 || p.vehicle) { this.finish(false); return; }
    this.hzAcc += dt;
    if (this.hzAcc >= 1) { this.hzAcc = 0; this.tickHz(); }
    this.wind += (this.windTarget - this.wind) * Math.min(1, dt * 3);
    if (this.fallCd > 0) this.fallCd -= dt;
    const l = this.lines[this.idx];
    if (!l) { this.finish(false); return; }
    const dx = l.b.x - l.a.x, dz = l.b.z - l.a.z, yaw = Math.atan2(dx, dz);
    const px = -dz, pz = dx;
    // Live pendulum: the line swings with your lean and with the sampled wind.
    const sway = this.lean * 0.07 + this.wind * 0.06 * Math.sin(g.time * 2.4 + this.idx * 1.9);
    const mesh = this.lineMeshes[this.idx];
    if (mesh) { mesh.rotation.y = yaw; mesh.rotation.x = sway; mesh.rotation.z = this.lean * 0.05; }
    // Ring rides the swinging line at 78% along it (sag included).
    const ring = this.rings[this.idx];
    if (ring) {
      const pl = Math.hypot(px, pz) || 1;
      ring.set(l.a.x + dx * 0.78 + (px / pl) * Math.sin(sway) * l.len * 0.78, l.a.y + (l.b.y - l.a.y) * 0.78 - Math.sin(0.78 * Math.PI) * 0.35 + 1.1, l.a.z + dz * 0.78 + (pz / pl) * Math.sin(sway) * l.len * 0.78, 1.1);
    }
    this.blip.x = l.ring.x; this.blip.z = l.ring.z; g.frameBlips.push(this.blip);
    const prog = this.lineProgress(p.position, l);
    const onLine = prog > 0 && prog < 1.05 && p.position.y > l.a.y - 3.5 && p.position.y < l.a.y + 4;
    const cl = Math.min(1, Math.max(0, prog));
    const cxp = l.a.x + dx * cl, czp = l.a.z + dz * cl;
    const side = Math.hypot(px, pz) > 0 ? ((p.position.x - l.a.x) * dz - (p.position.z - l.a.z) * dx) / (Math.hypot(dx, dz) || 1) : 0;
    // Glue feet to the line while close (roof slabs are visual only).
    let glued = false;
    if (prog > -0.05 && prog < 1.05 && Math.hypot(p.position.x - cxp, p.position.z - czp) < 3.2) {
      glued = true;
      const t = p.body.translation();
      _t.x = t.x; _t.y = l.a.y + (l.b.y - l.a.y) * cl + 0.89; _t.z = t.z;
      p.body.setTranslation(_t, true); p.velocity.y = 0;
    }
    if (glued && prog > 0.03 && prog < 1.02 && this.fallCd <= 0) {
      if (!this.balancing) { this.balancing = true; this.lean = Math.sin(g.time * 2.1 + this.idx * 1.7) * 0.12; this.leanV = 0; this.balanceGrace = 0.7; }
      if (this.balanceGrace > 0) this.balanceGrace -= dt;
      else {
        const spd = Math.hypot(p.velocity.x, p.velocity.z);
        const windPush = this.wind * 2.2 * Math.sin(g.time * 2.6 + this.idx * 2.3) + this.wind * 0.6 * Math.sin(g.time * 5.1);
        this.leanV += (this.lean * 1.9 + Math.sin(g.time * 1.9 + this.idx * 1.3) * 0.45 + windPush + g.input.axis('KeyA', 'KeyD') * 5.2 + Math.sin(g.time * 3.9) * 0.12 * spd) * dt;
        // Near the edge the lean runs away from you; past it, you fall.
        if (Math.abs(side) > 0.8) this.leanV += side * 2.0 * dt;
        this.leanV -= this.leanV * 0.85 * dt;
        this.lean += this.leanV * dt;
        if (Math.abs(this.lean) > 0.55 && this.wobbleArmed) { this.wobbles++; this.wobbleArmed = false; }
        if (Math.abs(this.lean) < 0.3) this.wobbleArmed = true;
        this.maxLean = Math.max(this.maxLean, Math.abs(this.lean));
        if (this.wind > 0.6) this.gustTime += dt;
        // Pot grows fastest while the line is calm; gusts and big lean starve it.
        this.pot += dt * (this.wind > 0.6 ? 5 : 24 * (1 - Math.min(1, Math.abs(this.lean))) ** 2);
      }
      this.pole.visible = true;
      this.pole.position.set(p.position.x, p.position.y, p.position.z);
      this.pole.rotation.set(sway * 0.4, yaw, -this.lean * 0.65);
      const mi = Math.min(10, Math.max(0, Math.round(((this.lean + 1) / 2) * 10)));
      this.setBalanceHud(`LEAN ${'-'.repeat(mi)}|${'-'.repeat(10 - mi)}${this.wind > 0.6 ? ' GUST!' : ''}${Math.abs(side) > 1.2 ? ' EDGE!' : ''} pot ${Math.round(this.pot)} - small A/D steps`);
      if (Math.abs(this.lean) >= 1) { this.fall('LEANED TOO FAR!'); this.updateRival(dt); return; }
      if (Math.abs(side) > 2.3) { this.fall('OFF THE EDGE!'); this.updateRival(dt); return; }
      if (this.prevProg < 0.78 && prog >= 0.78) { this.thread(); return; }
    } else if (this.balancing) {
      this.balancing = false; this.lean = 0; this.leanV = 0; this.pole.visible = false; this.setBalanceHud('');
    }
    this.prevProg = prog;
    if (onLine && prog > 0.25) this.wasOnLine = true;
    if (this.fallCd <= 0 && ((this.wasOnLine && !onLine && p.position.y < l.a.y - 3) || p.position.y < 2)) this.fall();
    this.updateRival(dt);
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.15;
      this.setHud(`SLACKLINE · LINE ${this.idx + 1}/4 - ${Math.max(0, Math.round(l.len - prog * l.len))} m to ring · POT ${Math.round(this.pot)} dollars${this.wind > 0.6 ? ' · GUST!' : ''} · RIVAL LINE ${this.rivalLine + 1}`);
    }
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if (!this.active && Math.hypot(cam.x - CX, cam.z - CZ) > 300) {
      this.group.visible = false; this.setHud('');
      if (this.rival) this.rival.object.visible = false;
      return;
    }
    this.group.visible = true;
    if (this.active) { this.updateActive(dt); return; }
    // Rival paces the first line on her own so the walk reads even idle.
    if (this.rival && this.lines.length && Math.hypot(cam.x - CX, cam.z - CZ) < 300) {
      this.rival.object.visible = true;
      const l = this.lines[0], t = (this.game.time * 0.04) % 1;
      this.rival.object.position.set(l.a.x + (l.b.x - l.a.x) * t, l.a.y + (l.b.y - l.a.y) * t - Math.sin(t * Math.PI) * 0.35, l.a.z + (l.b.z - l.a.z) * t);
      this.rival.object.rotation.y = Math.atan2(l.b.x - l.a.x, l.b.z - l.a.z);
      if (Math.hypot(cam.x - CX, cam.z - CZ) < 120) { this.rival.locomote(2.4); this.rival.update(dt); }
    }
    const p = this.game.player;
    this.rings.forEach((r) => r.setVisible(false));
    if (!this.open()) {
      if (this.startRing) this.startRing.setVisible(false);
      this.setHud(Math.hypot(p.position.x - KX, p.position.z - KZ) < 40 ? 'SLACKLINE RACE · open 08:00-19:00' : '');
      return;
    }
    if (p.vehicle || this.game.dead) { this.setHud(''); return; }
    const d = Math.hypot(p.position.x - KX, p.position.z - KZ);
    if (d < 6) {
      if (this.startRing) this.startRing.setVisible(true);
      (this.game as any).interact?.offer({
        id: 'slackline-start', x: KX, y: 1, z: KZ, r: 6, priority: 4,
        label: `Rooftop Slackline Race - 4 lines, calm ring +${PAY.job} dollars`,
        act: () => this.start(),
      });
      this.setHud(`SLACKLINE RACE · 4 lines, calm ring ${PAY.job} dollars, wobbling banks less`);
    } else {
      this.setHud('');
      if (this.startRing) this.startRing.setVisible(false);
      if (Math.hypot(cam.x - KX, cam.z - KZ) < 260) { this.blip.x = KX; this.blip.z = KZ; this.game.frameBlips.push(this.blip); }
    }
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.hud?.remove(); this.balanceHud?.remove();
    this.rings.forEach((r) => r.remove());
    this.startRing?.remove();
    if (this.rival) { this.game.gfx.scene.remove(this.rival.object); this.rival = null; }
    this.pole.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.pole);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).rooftopSlacklineRace;
  }
}
