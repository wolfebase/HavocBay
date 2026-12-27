/**
 * S282 - The Havoc Bay City Championship. A city-wide tournament tying the
 * already-built venues together: a plaza arch at (-41,-41) plus 8 glowing
 * stamp arches - kart circuit, bowling, gym, surf school, skate park, ice
 * rink, driving range and the beach break. Press E at the plaza arch
 * (10:00-20:00, 25 dollars) for a 24-in-game-hour window, then hold E for
 * 3 s at each venue arch for a stamp (50 dollars each, 5-minute venue
 * challenge flag). All 8 pays 500-1000 dollars scaled by real elapsed
 * time plus +1 respect; one championship per in-game day, persisted.
 * Stepping away resets only that venue's hold. Winning hangs a champion
 * banner over the plaza arch for the rest of the day.
 * Arches one merged mesh, spectators one InstancedMesh = 2 draw calls.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const OPEN = 10, CLOSE = 20, ENTRY = 25, STAMP_PAY = 50, HOLD_TIME = 3;
const HOLD_R = 5.5, MAX_DIST = 600, CHALLENGE_SECS = 300;
const KEY = 'havocbay-championship';

interface Venue { id: string; name: string; x: number; z: number; color: number; hex: string; /** on a pavement: the arch stands at the kerb, the crowd at the house wall on this side of it (+1 / -1 along z), 2.6 m free between them */ side?: number }
/** z offset of the crowd's row r from the arch */
const rowZ = (side: number | undefined, r: number) => (side ? side * (3.1 + r * 0.7) : 3.4 + r * 1.1);

const VENUES: Venue[] = [
  { id: 'kart', name: 'KART CIRCUIT', x: 451, z: -41, color: 0xff5533, hex: '#ff5533' },
  { id: 'bowling', name: 'BOWLING', x: -123, z: 131, color: 0x33ccff, hex: '#33ccff' },
  { id: 'gym', name: 'IRONWORKS GYM', x: -110, z: 9.4, color: 0xffd23f, hex: '#ffd23f', side: 1 },
  { id: 'surf', name: 'SURF SCHOOL', x: 30, z: 400.6, color: 0x2fa84f, hex: '#2fa84f', side: -1 },
  { id: 'skate', name: 'SKATE PARK', x: -41, z: 41, color: 0xc94a8a, hex: '#c94a8a' },
  { id: 'icerink', name: 'ICE RINK', x: 287, z: -33, color: 0x9be7ff, hex: '#9be7ff' },
  { id: 'range', name: 'DRIVING RANGE', x: 435, z: 255.4, color: 0x3aff7a, hex: '#3aff7a', side: 1 },
  { id: 'beach', name: 'BEACH BREAK', x: 41, z: 560, color: 0xff9f43, hex: '#ff9f43' },
];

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
  const torso = new THREE.CapsuleGeometry(0.24, 0.5, 4, 8); torso.translate(0, 1.0, 0);
  parts.push(tint(flat(torso), 0xffffff));
  const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 1.58, 0);
  parts.push(tint(flat(head), 0xf0c8a0));
  const seat = new THREE.BoxGeometry(0.5, 0.08, 0.45); seat.translate(0, 0.45, 0);
  parts.push(tint(flat(seat), 0x6b4a2a));
  return mergeGeometries(parts, false)!;
}

export class CityChampionship implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private group = new THREE.Group();
  private spectators!: THREE.InstancedMesh;
  private banner!: THREE.Mesh;
  private hint: HTMLDivElement;
  private hud: HTMLDivElement;
  private active = false;
  private stamps = new Set<string>();
  private hold = 0;
  private holdId = '';
  private elapsedReal = 0;
  private startedAt = 0;
  private challengeUntil = new Map<string, number>();
  private champion = false;
  private day = 0;
  private playedDay = -1;
  private prevTod = -1;
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private blipT = 0;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();
  private specPhase = new Float32Array(VENUES.length * 20);
  private specBase = new Float32Array(VENUES.length * 20 * 3);

  constructor(private game: Game) {
    (game as any).championship = this;
    try {
      const s = JSON.parse(localStorage.getItem(KEY) ?? '{}') as { day?: number; champion?: boolean };
      if (typeof s.day === 'number') { this.day = s.day; this.playedDay = s.champion === true ? s.day : -1; } // a run cut off by a reload may be entered again
      this.champion = s.champion === true && this.playedDay === this.day;
    } catch { /* storage unavailable */ }
    for (let i = 0; i < this.specPhase.length; i++) this.specPhase[i] = i * 0.71;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #ffd23f;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.buildKit();
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, stamps: this.stamps.size,
      champion: this.champion, total: VENUES.length, day: this.day,
      challenges: [...this.challengeUntil.entries()].filter(([, u]) => this.game.time < u).length,
      hold: +this.hold.toFixed(2), elapsedReal: +this.elapsedReal.toFixed(0),
      venues: VENUES.map((v) => ({ id: v.id, name: v.name, x: v.x, z: v.z, stamped: this.stamps.has(v.id) })),
    };
  }

  private persist() {
    try { localStorage.setItem(KEY, JSON.stringify({ day: this.playedDay, champion: this.champion })); } catch { /* storage unavailable */ }
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); return Number.isFinite(y) ? y : 0; } catch { return 0; }
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const arch = (x: number, z: number, y: number, hex: number, big: boolean, side?: number) => {
      const w = big ? 9 : 6, h = big ? 5.2 : 4.2;
      const fz = z + (side ? 0 : 1.1);
      for (const s of [-1, 1]) {
        parts.push(part(new THREE.BoxGeometry(0.32, h, 0.32), x + s * w / 2, y + h / 2, z, 0x2b2f36));
        parts.push(part(new THREE.BoxGeometry(0.7, 0.7, 0.7), x + s * w / 2, y + h, z, hex));
        // Scoreboard flag on a pole beside each post.
        parts.push(part(new THREE.CylinderGeometry(0.06, 0.06, 3.2, 6), x + s * (w / 2 + 1.1), y + 1.6, fz, 0x8899aa));
        parts.push(part(new THREE.BoxGeometry(1.5, 0.9, 0.06), x + s * (w / 2 + 1.1), y + 3.1, fz, hex));
      }
      parts.push(part(new THREE.BoxGeometry(w + 0.8, 0.85, 0.18), x, y + h + 0.35, z, hex));
      parts.push(part(new THREE.BoxGeometry(w + 0.8, 0.4, 0.2), x, y + h - 0.35, z, 0x222831));
      // Spectator bank: two stepped rows of seats facing the arch.
      for (let r = 0; r < 2; r++) for (let i = 0; i < 10; i++) {
        parts.push(part(new THREE.BoxGeometry(0.55, 0.45, 0.55), x - w / 2 + 0.6 + i * ((w - 1.2) / 9), y + 0.22 + r * 0.4, z + rowZ(side, r), 0x8a4a6a));
      }
    };
    arch(-41, -41, this.ground(-41, -41), 0xffd23f, true);
    for (const v of VENUES) arch(v.x, v.z, this.ground(v.x, v.z), v.color, false, v.side);
    const kit = new THREE.Mesh(mergeGeometries(parts, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }));
    kit.name = 'championship-arches'; kit.frustumCulled = false;
    this.group.add(kit);
    // Champion banner over the plaza arch, hidden until a win this day.
    const bannerParts: THREE.BufferGeometry[] = [];
    bannerParts.push(part(new THREE.BoxGeometry(9.6, 1.5, 0.1), -41, this.ground(-41, -41) + 4.4, -41, 0xffd23f));
    bannerParts.push(part(new THREE.BoxGeometry(9.6, 0.35, 0.12), -41, this.ground(-41, -41) + 5.25, -41, 0x8a2d1e));
    this.banner = new THREE.Mesh(mergeGeometries(bannerParts, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, emissive: 0x664400 }));
    this.banner.name = 'championship-banner'; this.banner.visible = this.champion;
    this.group.add(this.banner);
    // 20 seated spectators per venue, one instanced mesh.
    this.spectators = new THREE.InstancedMesh(personGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }), VENUES.length * 20);
    this.spectators.name = 'championship-spectators'; this.spectators.frustumCulled = false;
    this.spectators.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const shirts = [0x2456d6, 0xe25822, 0x2fa84f, 0xf2b705, 0x8a4a6a, 0xd92b1e, 0x3aa0b8, 0xc94a8a, 0x555b66, 0x9c7a44];
    for (let vi = 0; vi < VENUES.length; vi++) {
      const v = VENUES[vi], y = this.ground(v.x, v.z);
      for (let i = 0; i < 20; i++) {
        const r = Math.floor(i / 10), c = i % 10;
        const x = v.x - 2.4 + c * (4.8 / 9), z = v.z + rowZ(v.side, r), yy = y + 0.45 + r * 0.4;
        this.specBase[(vi * 20 + i) * 3] = x; this.specBase[(vi * 20 + i) * 3 + 1] = yy; this.specBase[(vi * 20 + i) * 3 + 2] = z;
        this.tmp.setHex(shirts[i % shirts.length]); this.spectators.setColorAt(vi * 20 + i, this.tmp);
      }
    }
    if (this.spectators.instanceColor) this.spectators.instanceColor.needsUpdate = true;
    this.group.add(this.spectators);
    this.folk = dressPeople(this.spectators, 'casual', { trial: true, owner: this.spectators, act: (i) => (i % 3 ? 'clap' : 'cheer') });
    this.poseSpectators(0);
  }

  private poseSpectators(t: number) {
    const bounce = this.active;
    for (let i = 0; i < this.specPhase.length; i++) {
      const bob = bounce ? Math.abs(Math.sin(t * 7 + this.specPhase[i])) * 0.18 : 0;
      this.euler.set(0, (VENUES[(i / 20) | 0].side ?? 1) < 0 ? 0 : Math.PI, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(this.specBase[i * 3], this.specBase[i * 3 + 1] + bob, this.specBase[i * 3 + 2]);
      this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.spectators.setMatrixAt(i, this.mat);
    }
    this.spectators.instanceMatrix.needsUpdate = true;
  }

  private near(x: number, z: number, r: number, p: THREE.Vector3): boolean {
    return Math.hypot(p.x - x, p.z - z) < r && Math.abs(p.y - this.ground(x, z)) < 6;
  }

  private enter() {
    const tod = this.game.gfx.timeOfDay;
    if (tod < OPEN || tod >= CLOSE) { this.game.bus.emit('toast', { big: 'CHAMPIONSHIP CLOSED', small: `Entries run ${OPEN}:00-${CLOSE}:00` }); return; }
    if (this.playedDay === this.day) { this.game.bus.emit('toast', { big: 'ALREADY PLAYED TODAY', small: this.champion ? 'You are the champion - come back tomorrow' : 'One championship per in-game day' }); return; }
    if (this.game.player.cash < ENTRY) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `Entry is ${ENTRY} dollars` }); return; }
    this.game.bus.emit('cash', { amount: -ENTRY, reason: 'Championship entry' });
    this.playedDay = this.day; this.champion = false; this.banner.visible = false;
    this.active = true; this.stamps.clear(); this.hold = 0; this.holdId = '';
    this.challengeUntil.clear(); this.startedAt = this.game.time; this.elapsedReal = 0;
    this.persist();
    this.game.bus.emit('toast', { big: 'CITY CHAMPIONSHIP!', small: `Hold E for 3s at all ${VENUES.length} venue arches - 50 dollars per stamp` });
    this.game.shake += 0.1;
  }

  private stamp(v: Venue) {
    this.stamps.add(v.id);
    this.challengeUntil.set(v.id, this.game.time + CHALLENGE_SECS);
    this.hold = 0; this.holdId = '';
    this.game.bus.emit('cash', { amount: STAMP_PAY, reason: `Championship stamp: ${v.name}` });
    this.game.bus.emit('toast', { big: `STAMP ${this.stamps.size}/${VENUES.length} - ${v.name}`, small: `+${STAMP_PAY} dollars - venue challenge unlocked for 5 min` });
    this.game.shake += 0.06;
    if (this.stamps.size === VENUES.length) this.finish();
  }

  private finish() {
    this.active = false; this.champion = true; this.banner.visible = true;
    const frac = Math.min(1, Math.max(0, 1 - this.elapsedReal / 7200));
    const pay = 500 + Math.round(frac * 500);
    this.game.bus.emit('cash', { amount: pay, reason: 'City Championship' });
    try { (this.game as any).missions?.progress?.addRespect(1); } catch { /* respect is a nicety */ }
    this.game.bus.emit('toast', { big: 'CITY CHAMPION!', small: `All ${VENUES.length} stamps - +${pay} dollars and +1 respect` });
    this.game.shake += 0.2;
    this.persist();
    this.setHud(''); this.setHint('');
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
    const g = this.game, p = g.player.position, tod = g.gfx.timeOfDay;
    // In-game day rollover: midnight ends any active run and clears the champion.
    if (this.prevTod >= 0 && tod < this.prevTod) {
      this.day++; this.champion = false; this.banner.visible = false;
      if (this.active) { this.active = false; this.setHud(''); this.setHint(''); g.bus.emit('toast', { big: 'CHAMPIONSHIP OVER', small: 'The 24-hour window closed at midnight' }); }
      this.persist();
    }
    this.prevTod = tod;
    const open = tod >= OPEN && tod < CLOSE;
    const nearest = Math.min(...VENUES.map((v) => Math.hypot(p.x - v.x, p.z - v.z)), Math.hypot(p.x + 41, p.z + 41));
    this.group.visible = open || this.active || this.champion;
    if (nearest <= MAX_DIST && (open || this.active)) this.poseSpectators(g.time);
    if (g.dead || g.player.vehicle) { this.hold = 0; this.holdId = ''; if (!this.active) this.setHint(''); return; }
    if (!this.active) {
      if (open && this.near(-41, -41, HOLD_R, p)) {
        const done = this.playedDay === this.day;
        this.setHint(done ? (this.champion ? 'CHAMPION - banner flies today' : 'One championship per in-game day') : `E - Enter the City Championship (${ENTRY} dollars, ${VENUES.length} stamps)`);
        if (!done && g.input.pressed('KeyE')) this.enter();
      } else this.setHint('');
      return;
    }
    this.elapsedReal += dt;
    // Nearest un-stamped venue gets a frame blip, throttled.
    this.blipT -= dt;
    if (this.blipT <= 0) {
      this.blipT = 0.5;
      let best: Venue | null = null, bd = Infinity;
      for (const v of VENUES) if (!this.stamps.has(v.id)) { const d = Math.hypot(p.x - v.x, p.z - v.z); if (d < bd) { bd = d; best = v; } }
      if (best) g.frameBlips.push({ x: best.x, z: best.z, color: best.hex, size: 2.4 });
    }
    // Hold E at a venue arch; stepping away resets only that venue's hold.
    let held: Venue | null = null;
    for (const v of VENUES) {
      if (!this.stamps.has(v.id) && this.near(v.x, v.z, HOLD_R, p)) { held = v; break; }
    }
    if (held && g.input.down('KeyE')) {
      if (this.holdId !== held.id) { this.holdId = held.id; this.hold = 0; }
      this.hold += dt;
      const pct = Math.min(1, this.hold / HOLD_TIME);
      this.setHint(`STAMPING ${held.name}  ${'█'.repeat(Math.round(pct * 8))}${'░'.repeat(8 - Math.round(pct * 8))}`);
      if (this.hold >= HOLD_TIME) { this.stamp(held); return; }
    } else {
      if (held) this.setHint(`Hold E to stamp ${held.name} - 3s`);
      else { this.hold = 0; this.holdId = ''; this.setHint(''); }
    }
    const left = VENUES.filter((v) => !this.stamps.has(v.id));
    const nextName = left.length ? left[0].name : '';
    this.setHud(`CHAMPIONSHIP  ${this.stamps.size}/${VENUES.length} stamps${nextName ? `  ·  next: ${nextName}` : ''}  ·  ${Math.floor(this.elapsedReal / 60)}:${String(Math.floor(this.elapsedReal % 60)).padStart(2, '0')}`);
  }
}
