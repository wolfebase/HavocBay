/**
 * S93 - The Canal Duck Derby. Every in-game day at 15:00 for 20 real
 * minutes, 60 numbered rubber ducks race down the storm canal at z=-287
 * from x=-246 to x=246 with current, eddies and jostling, past 4 judging
 * bridges with banners and a start gantry at (-246,-287). Press E at the
 * gantry for a 10 dollar bet on a duck number (win pays 30 dollars), press
 * E at a bridge to feed the ducks (5 dollars, 8 surge to the front).
 * Capsized ducks are replaced and keep racing; the trophy duck sits at the
 * finish for the rest of the day. Ducks one InstancedMesh, kit one merged
 * mesh. Procedural only (no downloads needed). Registered on game.duckDerby.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';

const N = 60, START_X = -246, FINISH_X = 246, CZ = -287, BANK_Z = -276;
const BRIDGES = [-164, -82, 41, 123];
const WATER_FALLBACK = -4.96;
const COLOURS = [0xffd23e, 0xff8c1a, 0xff5a7a, 0x35e08a, 0x2ec4ff, 0xb45cff, 0xff6b35, 0xffe066, 0x3ad6c8, 0xf2f2f2];

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z); p.push(tint(flat(g), hex));
}
/** Rubber duck facing +Z, body white so instanceColor tints the coat. */
function duckGeo(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  part(p, new THREE.SphereGeometry(0.55, 12, 9).scale(0.85, 0.62, 1.35), 0xffffff, 0, 0.08, 0);
  part(p, new THREE.SphereGeometry(0.32, 10, 8).scale(0.85, 0.7, 1.1), 0xffffff, 0, 0.38, 0.55);
  part(p, new THREE.SphereGeometry(0.26, 10, 8), 0xffffff, 0, 0.68, 0.68);
  part(p, new THREE.BoxGeometry(0.34, 0.1, 0.36), 0xff8c1a, 0, 0.62, 0.95);
  for (const s of [-1, 1]) {
    part(p, new THREE.SphereGeometry(0.045, 6, 5), 0x111111, s * 0.1, 0.72, 0.82);
    part(p, new THREE.SphereGeometry(0.2, 8, 6).scale(1, 0.45, 0.7), 0xffffff, s * 0.6, 0.02, -0.05);
  }
  part(p, new THREE.ConeGeometry(0.3, 0.65, 8).rotateX(-Math.PI / 2.4), 0xffffff, 0, 0.16, -1.0);
  part(p, new THREE.SphereGeometry(0.18, 8, 6).scale(1, 0.35, 1), 0xffffff, 0, -0.18, 0.3);
  return mergeGeometries(p, false)!;
}

export class DuckDerby implements System {
  private group = new THREE.Group();
  private ducks!: THREE.InstancedMesh;
  private trophy!: THREE.Mesh;
  private hint: HTMLDivElement; private panel: HTMLDivElement; private panelBody: HTMLDivElement;
  private x = new Float32Array(N); private zOff = new Float32Array(N);
  private speed = new Float32Array(N); private phase = new Float32Array(N);
  private capT = new Float32Array(N); private boostT = new Float32Array(N);
  private roll = new Float32Array(N);
  private winner = -1; private heat = 0; private settledT = 0; private countdown = 0; private trophyDay = false;
  private betDuck = -1; private betSettled = false;
  private forcedUntil = 0; private announced = false; private dayTag = -1; private muted = false;
  private waterY = WATER_FALLBACK; private visible = false;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).duckDerby = this;
    try { const w = game.city.waterLevel(-41, CZ); if (typeof w === 'number' && Number.isFinite(w)) this.waterY = w; } catch { /* fallback */ }
    for (let i = 0; i < N; i++) {
      this.x[i] = START_X + (i % 10) * 1.6 + (i * 7 % 5) * 0.3;
      this.zOff[i] = ((i * 13) % 17) - 8;
      this.speed[i] = 3.1 + ((i * 37) % 11) * 0.14 + Math.random() * 0.3;
      this.phase[i] = i * 1.31;
    }
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;top:38%;transform:translate(-50%,-50%);width:420px;background:rgba(6,18,34,.95);border:2px solid #ffd23e;border-radius:12px;padding:16px;color:#fff;font-family:Rajdhani,sans-serif;z-index:40;display:none;text-align:center;box-shadow:0 0 30px rgba(255,210,62,.35)';
    const title = document.createElement('div');
    title.style.cssText = 'font-size:24px;font-weight:800;letter-spacing:2px;color:#ffd23e';
    title.textContent = 'DUCK DERBY - BET 10 dollars (win 30 dollars)';
    this.panelBody = document.createElement('div');
    this.panelBody.style.cssText = 'display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:12px';
    const close = document.createElement('button');
    close.textContent = 'CANCEL'; close.style.cssText = 'margin-top:12px;padding:8px 18px;font-weight:700;cursor:pointer;border-radius:8px;border:0;background:#889';
    close.addEventListener('click', () => { this.panel.style.display = 'none'; });
    this.panel.append(title, this.panelBody, close);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    for (let k = 0; k < 12; k++) {
      const num = 1 + k * 5;
      const b = document.createElement('button');
      b.textContent = '#' + num; b.style.cssText = 'padding:10px 0;font-weight:800;font-size:18px;cursor:pointer;border-radius:8px;border:0;color:#1a1a1a;background:' + '#' + new THREE.Color(COLOURS[(num - 1) % COLOURS.length]).getHexString();
      b.addEventListener('click', () => this.placeBet(num - 1));
      this.panelBody.appendChild(b);
    }
    this.buildKit();
    this.ducks = new THREE.InstancedMesh(duckGeo(), mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.05 }), N);
    this.ducks.name = 'duck-derby-ducks'; this.ducks.frustumCulled = false;
    this.ducks.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N; i++) { this.tmp.setHex(COLOURS[i % COLOURS.length]); this.ducks.setColorAt(i, this.tmp); }
    if (this.ducks.instanceColor) this.ducks.instanceColor.needsUpdate = true;
    this.group.add(this.ducks);
    this.trophy = new THREE.Mesh(duckGeo(), mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.3, emissive: 0x554400 }));
    this.trophy.scale.setScalar(2.2); this.trophy.position.set(FINISH_X, this.waterY + 0.3, CZ - 4);
    this.trophy.visible = false; this.trophy.name = 'duck-derby-trophy';
    this.group.add(this.trophy);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  /** Cheat / test hook: force a race window for the next 120 real seconds. */
  start() { this.muted = false; this.forcedUntil = this.game.time + 120; if (!this.announced) this.announce(); }

  /** Test hook: end any running heat at once, paying nothing. Safe when idle. */
  stop() {
    const running = this.isRaceDay();
    this.muted = true; this.forcedUntil = 0;
    if (running) {
      this.resetHeat();
      this.countdown = 0; this.settledT = 0;
      this.trophy.visible = false;
    }
    if (this.visible) { this.visible = false; this.group.visible = false; }
    this.panel.style.display = 'none';
    this.setHint('');
  }

  private announce() {
    this.announced = true;
    this.game.bus.emit('toast', { big: 'CANAL DUCK DERBY!', small: '60 ducks racing to the finish - bet at the start gantry, feed them at the bridges' });
  }

  debug() {
    return { active: this.isRaceDay(), visible: this.visible, ducks: N, winner: this.winner, heat: this.heat,
      bet: this.betDuck, settled: this.betSettled, trophy: this.trophy.visible, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private isRaceDay(): boolean {
    if (this.muted) return false;
    const h = this.game.gfx.timeOfDay;
    return (h >= 15 && h < 15.34) || this.game.time < this.forcedUntil;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const banner = (x: number, y: number, z: number, w: number, hex: number) => part(parts, new THREE.BoxGeometry(w, 1.1, 0.15), hex, x, y, z);
    const post = (x: number, y: number, z: number) => part(parts, new THREE.CylinderGeometry(0.16, 0.2, y, 7), 0x8a6a3a, x, y / 2, z);
    // Start gantry: arch over the canal + flag posts.
    for (const s of [-1, 1]) {
      post(START_X, 5.4, CZ + s * 10.5);
      part(parts, new THREE.SphereGeometry(0.35, 8, 6), 0xffd23e, START_X, 5.6, CZ + s * 10.5);
    }
    part(parts, new THREE.BoxGeometry(1.2, 1.2, 21.6), 0x1a7a8a, START_X, 5.0, CZ);
    banner(START_X, 4.3, CZ, 1.1, 0xffd23e);
    part(parts, new THREE.BoxGeometry(2.4, 0.3, 2.4), 0xd8d8de, START_X, 0.15, BANK_Z);
    // Finish arch: taller, gold.
    for (const s of [-1, 1]) {
      post(FINISH_X, 6.2, CZ + s * 10.5);
      part(parts, new THREE.SphereGeometry(0.45, 8, 6), 0xffd23e, FINISH_X, 6.4, CZ + s * 10.5);
    }
    part(parts, new THREE.BoxGeometry(1.4, 1.3, 21.6), 0xd9a83a, FINISH_X, 5.6, CZ);
    banner(FINISH_X, 4.7, CZ, 1.2, 0xc0392b);
    part(parts, new THREE.BoxGeometry(2.4, 0.3, 2.4), 0xd8d8de, FINISH_X, 0.15, BANK_Z);
    // Judging bridges: banner spans + flag poles on the north bank.
    BRIDGES.forEach((x, i) => {
      part(parts, new THREE.BoxGeometry(1.0, 0.9, 21.4), 0x2980b9, x, 4.2, CZ);
      banner(x, 3.6, CZ, 1.0, [0xff5a7a, 0x35e08a, 0xff8c1a, 0xb45cff][i]);
      post(x - 2.5, 3.2, BANK_Z); post(x + 2.5, 3.2, BANK_Z);
      part(parts, new THREE.BoxGeometry(3.4, 0.28, 1.6), 0xd8d8de, x, 0.14, BANK_Z);
      part(parts, new THREE.ConeGeometry(0.3, 0.9, 6), 0xc0392b, x, 5.4, BANK_Z);
    });
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.05, side: THREE.DoubleSide }));
    mesh.name = 'duck-derby-kit'; mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  private setHint(text: string) {
    if (this.hint.textContent === text && this.hint.style.opacity !== (text ? '1' : '0')) { /* keep */ }
    this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0';
  }

  private placeBet(duck: number) {
    this.panel.style.display = 'none';
    if (this.winner >= 0 || this.countdown > 0) { this.game.bus.emit('toast', { big: 'NO BETTING', small: 'Wait for the next heat' }); return; }
    if (this.betDuck >= 0) { this.game.bus.emit('toast', { big: 'BET ALREADY DOWN', small: 'One bet per heat' }); return; }
    if (this.game.player.cash < 10) { this.game.bus.emit('toast', { big: 'NO MONEY', small: 'A bet costs 10 dollars' }); return; }
    this.game.bus.emit('cash', { amount: -10, reason: 'Duck Derby bet' });
    this.betDuck = duck; this.betSettled = false;
    this.game.bus.emit('toast', { big: `BET ON DUCK ${duck + 1}!`, small: 'Win pays 30 dollars' });
  }

  private feed(x: number) {
    if (this.game.player.cash < 5) { this.game.bus.emit('toast', { big: 'NO MONEY', small: 'Feeding costs 5 dollars' }); return; }
    this.game.bus.emit('cash', { amount: -5, reason: 'Duck feed' });
    let fed = 0;
    for (let i = 0; i < N && fed < 8; i++) {
      const d = Math.hypot(this.x[i] - x, CZ + this.zOff[i] - CZ);
      if (d < 60) { this.boostT[i] = 8; fed++; }
    }
    if (fed < 8) { // nearest 8 by distance, regardless
      const order = [...Array(N).keys()].sort((a, b) => Math.abs(this.x[a] - x) - Math.abs(this.x[b] - x));
      for (const i of order.slice(0, 8)) this.boostT[i] = 8;
    }
    this.game.bus.emit('toast', { big: 'DUCKS FED!', small: '8 ducks surge to the front' });
  }

  private resetHeat() {
    for (let i = 0; i < N; i++) {
      this.x[i] = START_X + (i % 10) * 1.6 + (i * 7 % 5) * 0.3;
      this.zOff[i] = ((i * 13) % 17) - 8; this.capT[i] = 0; this.boostT[i] = 0; this.roll[i] = 0;
    }
    this.winner = -1; this.betDuck = -1; this.betSettled = false; this.settledT = 0;
    this.countdown = 3;
  }

  private updateDucks(dt: number, t: number) {
    if (this.countdown > 0) { this.countdown -= dt; if (this.countdown <= 0) this.game.bus.emit('toast', { big: 'HEAT ' + (this.heat + 1) + ' - GO!', small: 'First duck to the finish wins' }); }
    for (let i = 0; i < N; i++) {
      this.boostT[i] = Math.max(0, this.boostT[i] - dt);
      if (this.capT[i] > 0) {
        this.capT[i] -= dt;
        if (this.capT[i] <= 0) { // replaced and keeps racing
          this.x[i] = START_X + (i % 10) * 1.6; this.roll[i] = 0;
          this.game.bus.emit('toast', { big: `DUCK ${i + 1} REPLACED`, small: 'A fresh duck takes its place' });
        }
        continue;
      }
      if (Math.random() < dt * 0.004) { this.capT[i] = 2; continue; } // capsize
      const current = 0.7 + Math.sin(this.x[i] * 0.02 + t * 0.7 + this.phase[i]) * 0.45;
      const surge = this.boostT[i] > 0 ? 1.6 : 1;
      this.x[i] += (this.speed[i] + current) * surge * dt;
      // Eddy drift + gentle jostling from neighbours.
      let push = Math.sin(this.x[i] * 0.11 + t * 1.3 + this.phase[i]) * 0.9;
      for (let j = 0; j < N; j++) {
        if (j === i) continue;
        const dx = this.x[j] - this.x[i];
        if (Math.abs(dx) < 1.2 && Math.abs(this.zOff[j] - this.zOff[i]) < 1.2) push += dx > 0 ? -0.7 : 0.7;
      }
      this.zOff[i] = THREE.MathUtils.clamp(this.zOff[i] + push * dt, -9.5, 9.5);
      if (this.winner < 0 && this.countdown <= 0 && this.x[i] >= FINISH_X) {
        this.winner = i; this.settledT = 6; this.heat++; this.trophyDay = true;
        this.game.frameBlips.push({ x: FINISH_X, z: CZ, color: '#ffd23e', size: 2 });
        if (this.betDuck === i) { this.game.bus.emit('cash', { amount: 30, reason: 'Duck Derby win' }); this.game.bus.emit('toast', { big: `DUCK ${i + 1} WINS!`, small: 'You win 30 dollars' }); }
        else if (this.betDuck >= 0) this.game.bus.emit('toast', { big: `DUCK ${i + 1} WINS`, small: `Your duck ${this.betDuck + 1} came up short` });
        else this.game.bus.emit('toast', { big: `DUCK ${i + 1} WINS HEAT ${this.heat}`, small: 'Bet at the gantry for the next heat' });
        this.betSettled = true;
      } else if (this.x[i] > FINISH_X + 12) {
        this.x[i] = START_X + (i % 10) * 1.6; // lapped ducks recycle to the back
      }
    }
    if (this.settledT > 0) { this.settledT -= dt; if (this.settledT <= 0) this.resetHeat(); }
  }

  private refreshDucks(t: number) {
    for (let i = 0; i < N; i++) {
      const bob = Math.sin(t * 2.2 + this.phase[i]) * 0.08;
      const pitch = Math.sin(t * 1.7 + this.phase[i]) * 0.08;
      const roll = this.capT[i] > 0 ? Math.PI * 0.55 : Math.sin(t * 1.9 + this.phase[i]) * 0.06;
      this.euler.set(pitch, Math.PI / 2, roll, 'YXZ'); this.quat.setFromEuler(this.euler);
      this.pos.set(this.x[i], this.waterY + 0.15 + bob, CZ + this.zOff[i]);
      this.scl.set(0.9, 0.9, 0.9);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.ducks.setMatrixAt(i, this.mat);
    }
    this.ducks.instanceMatrix.needsUpdate = true;
    this.trophy.rotation.y = t * 0.8;
    this.trophy.position.y = this.waterY + 0.3 + Math.sin(t * 1.5) * 0.1;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, pp = g.player.position;
    const near = Math.abs(pp.z - CZ) < 600 && pp.x > -850 && pp.x < 850;
    const active = this.isRaceDay() && near;
    if (active !== this.visible) { this.visible = active; this.group.visible = active; if (!active) this.setHint(''); }
    if (!active) return;
    const tod = g.gfx.timeOfDay;
    if (!this.announced && tod >= 15 && tod < 15.34) this.announce();
    if (this.dayTag !== Math.floor(g.time / 3600)) { this.dayTag = Math.floor(g.time / 3600); }
    this.trophy.visible = this.trophyDay;
    this.updateDucks(dt, g.time);
    this.refreshDucks(g.time);
    if (g.player.vehicle || g.dead) { this.setHint(''); return; }
    // Gantry bet (north bank, facing the channel).
    if (Math.hypot(pp.x - START_X, pp.z - BANK_Z) < 3.6) {
      this.setHint(this.winner >= 0 ? `Winner: duck ${this.winner + 1} - next heat soon` : 'E - Bet on the Duck Derby (10 dollars, win 30)');
      if (g.input.pressed('KeyE') && this.winner < 0) this.panel.style.display = 'block';
    } else {
      let fed = false;
      for (const bx of BRIDGES) {
        if (Math.hypot(pp.x - bx, pp.z - BANK_Z) < 3.6) {
          this.setHint('E - Feed the ducks (5 dollars)');
          if (g.input.pressed('KeyE')) { this.feed(bx); fed = true; }
          break;
        }
      }
      if (!fed) this.setHint('');
    }
  }
}
