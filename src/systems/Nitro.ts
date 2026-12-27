import { markers } from './InstancedMarkers';
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { City, rng } from '../world/City';

/** Nitro: hold ShiftLeft while driving to boost. 3 s tank, full recharge in 12 s.
 *  Exposes `(game as any).nitroActive` for audio; HUD bar sits above the speedo. */
const CAPACITY = 3; // seconds of boost
const RECHARGE = CAPACITY / 12; // fraction of tank per second
const TOP_FACTOR = 1.3; // boost may exceed the car's top speed by this much
const CANISTER_COUNT = 8;
const CANISTER_RESPAWN_S = 180;
const CANISTER_RADIUS = 2.6;
const CANISTER_BLIP = '#38b6ff';
const DROP_CHANCE = 0.3;
const DROP_LIFE_S = 90;
const DROP_WARN_S = 10;
const MAX_DROP_CANISTERS = 4;
const DROP_TOAST_S = 3;

interface Canister {
  x: number; z: number; y: number;
  group: THREE.Group; icon: THREE.Mesh; ring: THREE.Mesh;
  phase: number; hidden: boolean; respawnAt: number;
  dynamic: boolean; expiresAt: number;
}

interface TrailPuff { alive: boolean; t: number; life: number; x: number; y: number; z: number; vx: number; vy: number; vz: number; s0: number; s1: number; heat: number; release: boolean; }

export class Nitro implements System {
  private tank = 1; // 1 = full
  private active = false;
  private refillFlash = 0;
  private rechargePulse = 0;
  private depleted = false;
  private fxAcc = 0;
  private trailAcc = 0;
  private trailWasActive = false;
  private releaseTankEmpty = false;
  private boostHitEmpty = false;
  private trail: TrailPuff[] = [];
  private trailMesh!: THREE.InstancedMesh;
  private readonly _rear = new THREE.Vector3();
  private readonly _fwd = new THREE.Vector3();
  private readonly _right = new THREE.Vector3();
  private readonly _vel = new THREE.Vector3();
  private readonly _m4 = new THREE.Matrix4();
  private readonly _q = new THREE.Quaternion();
  private readonly _col = new THREE.Color();
  private readonly _pos = new THREE.Vector3();
  private readonly _scale = new THREE.Vector3();
  private readonly _canisterPos = new THREE.Vector3();
  private canisters: Canister[] = [];
  private lastDropToastAt = -10;
  private canisterGeo = new THREE.CylinderGeometry(0.26, 0.26, 0.72, 12);
  private canisterMat = new THREE.MeshStandardMaterial({ color: 0x2e9bff, emissive: 0x2e9bff, emissiveIntensity: 1.7, roughness: 0.35, metalness: 0.1 });
  private canisterRingMat = new THREE.MeshBasicMaterial({ color: 0x38b6ff, transparent: true, opacity: 0.75, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
  private root: HTMLDivElement;
  private bar: HTMLDivElement;
  private label: HTMLDivElement;

  constructor(private game: Game) {
    this.root = document.createElement('div');
    this.root.id = 'nitro';
    this.root.innerHTML = `<div id="nitro-label">NITRO</div><div id="nitro-track"><div id="nitro-bar"></div></div>`;
    const ui = document.getElementById('ui');
    if (ui) ui.appendChild(this.root);
    const style = document.createElement('style');
    style.textContent = `
      #nitro { position:absolute; right:34px; bottom:158px; text-align:right; pointer-events:none; opacity:0; transition:opacity .2s; }
      #nitro.on { opacity:1; }
      #nitro-label { font-family:'Bebas Neue'; font-size:18px; letter-spacing:4px; color:#7ad6ff; text-shadow:0 2px 8px rgba(0,0,0,.9); }
      #nitro.active #nitro-label { color:#bff0ff; text-shadow:0 0 14px rgba(80,200,255,.9), 0 2px 8px rgba(0,0,0,.9); }
      #nitro-track { width:200px; height:8px; background:rgba(0,0,0,.55); border-radius:4px; margin:4px 0 0 auto; overflow:hidden; }
      #nitro-bar { height:100%; width:100%; background:linear-gradient(90deg,#2e9bff,#7ad6ff,#d6f6ff); }
      #nitro.active #nitro-bar { background:linear-gradient(90deg,#ff8a3d,#ffd45a,#7ad6ff); }
      #nitro.refill #nitro-label { color:#ffd700; text-shadow:0 0 16px rgba(255,215,0,.95), 0 2px 8px rgba(0,0,0,.9); animation:nitroRefill .25s ease-in-out infinite alternate; }
      #nitro.refill #nitro-bar { background:linear-gradient(90deg,#ffd700,#fff3a0,#ffffff); box-shadow:0 0 12px rgba(255,215,0,.9); }
      #nitro.recharged #nitro-label { color:#eafaff; text-shadow:0 0 14px rgba(90,210,255,.95), 0 2px 8px rgba(0,0,0,.9); animation:nitroRecharge .3s ease-in-out infinite alternate; }
      #nitro.recharged #nitro-bar { background:linear-gradient(90deg,#38b6ff,#aee9ff,#ffffff); box-shadow:0 0 10px rgba(90,210,255,.8); }
      @keyframes nitroRefill { from { transform:scale(1); } to { transform:scale(1.08); } }
      @keyframes nitroRecharge { from { transform:scale(1); } to { transform:scale(1.06); } }`;
    document.head.appendChild(style);
    this.label = this.root.querySelector('#nitro-label')!;
    this.bar = this.root.querySelector('#nitro-bar')!;
    this.seedCanisters();
    this.initTrail();
    this.game.bus.on('vehicleDestroyed', (e) => this.dropCanister(e.vehicle.position.x, e.vehicle.position.z));
  }

  private initTrail() {
    const cv = document.createElement('canvas'); cv.width = cv.height = 64;
    const ctx = cv.getContext('2d')!;
    const grad = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.45, 'rgba(255,255,255,0.55)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad; ctx.fillRect(0, 0, 64, 64);
    const mat = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(cv), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
    this.trailMesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), mat, 40);
    this.trailMesh.frustumCulled = false;
    this.trailMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 40; i++) {
      this.trail.push({ alive: false, t: 0, life: 0.5, x: 0, y: -100, z: 0, vx: 0, vy: 0, vz: 0, s0: 0.4, s1: 1.3, heat: 0, release: false });
      this.trailMesh.setColorAt(i, this._col.setRGB(0, 0, 0));
    }
    this.game.gfx.scene.add(this.trailMesh);
  }

  private spawnTrailPuff(v: any, side: number, release = false) {
    const p = this.trail.find((t) => !t.alive);
    if (!p) return;
    this._right.set(1, 0, 0).applyQuaternion(v.quaternion);
    p.x = this._rear.x + this._right.x * side * 0.45 * v.spec.hx;
    p.y = this._rear.y;
    p.z = this._rear.z + this._right.z * side * 0.45 * v.spec.hx;
    try { this._vel.copy(v.body.linvel()); } catch { this._vel.set(0, 0, 0); }
    const back = release ? 3 + v.speed * 0.08 : 6 + v.speed * 0.18;
    p.vx = this._vel.x * 0.55 - this._fwd.x * back + this._right.x * (Math.random() - 0.5) * 1.2;
    p.vy = 0.2 + Math.random() * 0.4;
    p.vz = this._vel.z * 0.55 - this._fwd.z * back + this._right.z * (Math.random() - 0.5) * 1.2;
    p.t = 0; p.life = release ? 0.3 : 0.4 + Math.random() * 0.2;
    // Speed heat: 0 at crawl, 1 at the boost ceiling (TOP_FACTOR x top speed).
    // Fast puffs whiten and stretch (see updateTrail) so speed reads above top speed.
    p.heat = Math.min(1, Math.max(0, Math.abs(v.speed) / Math.max(1, v.spec.topSpeed * TOP_FACTOR)));
    p.s0 = (release ? 0.3 + Math.random() * 0.2 : 0.35 + Math.random() * 0.25) * (1 + 0.2 * p.heat);
    p.s1 = (1.1 + Math.random() * 0.5) * (1 + 0.35 * p.heat);
    p.release = release;
    p.alive = true;
  }

  private updateTrail(dt: number) {
    const v = this.game.player.vehicle;
    if (this.trailWasActive && !this.active) {
      // Clean let-off only: a tank-empty cutoff or losing the ground mid-boost
      // sputters, so it gets no release pair.
      const tankEmpty = this.releaseTankEmpty;
      this.releaseTankEmpty = false;
      if (v && !v.destroyed && v.driver === 'player' && !tankEmpty && v.grounded >= 2) {
        v.forward(this._fwd);
        this._rear.copy(v.position).addScaledVector(this._fwd, -(v.spec.hz + 0.4));
        this._rear.y += 0.45;
        this.spawnTrailPuff(v, -1, true);
        this.spawnTrailPuff(v, 1, true);
      }
    }
    this.trailWasActive = this.active;
    if (this.active && v && !v.destroyed) {
      this.trailAcc -= dt;
      if (this.trailAcc <= 0) {
        // Denser streaks as speed heat rises: 30 Hz at a crawl up to 40 Hz at the
        // boost ceiling (same heat scale as spawnTrailPuff). spawnTrailPuff
        // already skips when all 40 pool slots are alive, so the cap holds.
        const heat = Math.min(1, Math.max(0, Math.abs(v.speed) / Math.max(1, v.spec.topSpeed * TOP_FACTOR)));
        this.trailAcc = 1 / (30 + 10 * heat);
        v.forward(this._fwd);
        this._rear.copy(v.position).addScaledVector(this._fwd, -(v.spec.hz + 0.4));
        this._rear.y += 0.45;
        this.spawnTrailPuff(v, -1);
        this.spawnTrailPuff(v, 1);
      }
    } else this.trailAcc = 0;
    this._q.copy(this.game.gfx.camera.quaternion);
    for (let i = 0; i < this.trail.length; i++) {
      const p = this.trail[i];
      if (!p.alive) { this._m4.makeScale(0, 0, 0); this.trailMesh.setMatrixAt(i, this._m4); continue; }
      p.t += dt;
      if (p.t >= p.life) { p.alive = false; this._m4.makeScale(0, 0, 0); this.trailMesh.setMatrixAt(i, this._m4); this.trailMesh.setColorAt(i, this._col.setRGB(0, 0, 0)); continue; }
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      const k = p.t / p.life;
      const s = p.s0 + (p.s1 - p.s0) * k;
      // Stretch horizontally with heat (up to ~2x) and flatten slightly, so fast puffs read as flame streaks.
      this._pos.set(p.x, p.y, p.z); this._scale.set(s * (1 + 1.1 * p.heat), s * (1 - 0.25 * p.heat), s);
      this._m4.compose(this._pos, this._q, this._scale);
      this.trailMesh.setMatrixAt(i, this._m4);
      const fade = Math.sin(Math.min(1, k * 1.15) * Math.PI); // bright core -> deep blue tail
      // Whiten toward white as heat rises: lift red/green toward the blue peak and brighten overall.
      // Release (let-off) puffs keep the same speed-heat whitening, dimmed ~20% so the dying
      // flame reads cooler than full boost.
      const heat = p.release ? p.heat * 0.8 : p.heat;
      const boost = 1 + 0.35 * heat;
      const r = ((1.4 - 1.3 * k) * fade + 0.05) * (1 - 0.55 * heat) + 2.6 * fade * 0.55 * heat;
      const g = ((2.0 - 1.7 * k) * fade + 0.03) * (1 - 0.55 * heat) + 2.6 * fade * 0.55 * heat;
      const b = ((2.6 - 2.3 * k) * fade + 0.08) * (1 - 0.55 * heat) + 2.6 * fade * 0.55 * heat;
      this.trailMesh.setColorAt(i, this._col.setRGB(r * boost, g * boost, b * boost));
    }
    this.trailMesh.instanceMatrix.needsUpdate = true;
    if (this.trailMesh.instanceColor) this.trailMesh.instanceColor.needsUpdate = true;
  }

  private seedCanisters() {
    const R = rng(7417);
    const { PITCH, HALF, BLOCK, SIDEWALK } = City;
    const edge = BLOCK / 2 - SIDEWALK / 2; // centre of the outer sidewalk band
    for (let i = 0; i < CANISTER_COUNT; i++) {
      const bi = Math.floor(R() * (2 * HALF)) - HALF;
      const bj = Math.floor(R() * (2 * HALF)) - HALF;
      const cx = (bi + 0.5) * PITCH, cz = (bj + 0.5) * PITCH;
      const side = Math.floor(R() * 4), t = (R() - 0.5) * (BLOCK - SIDEWALK - 2);
      const x = side === 0 ? cx - edge : side === 1 ? cx + edge : cx + t;
      const z = side === 0 ? cz + t : side === 1 ? cz + t : side === 2 ? cz - edge : cz + edge;
      this.canisters.push(this.makeCanister(x, z, 0.18, false));
    }
  }

  private makeCanister(x: number, z: number, y: number, dynamic: boolean): Canister {
    const group = new THREE.Group();
    const icon = new THREE.Mesh(this.canisterGeo, this.canisterMat);
    icon.position.y = 0.55;
    // Dynamic drops need a private ring material so only their ring can blink red/blue (L537).
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.5, 0.7, 24), dynamic ? this.canisterRingMat.clone() : this.canisterRingMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.06;
    group.add(icon, ring);
    group.position.set(x, y, z);
    this.game.gfx.scene.add(group);
    { const mk = markers(this.game); mk.adopt(icon); mk.adopt(ring); }
    return { x, z, y, group, icon, ring, phase: Math.random() * Math.PI * 2, hidden: false, respawnAt: 0, dynamic, expiresAt: dynamic ? this.game.time + DROP_LIFE_S : 0 };
  }

  private disposeCanister(c: Canister) {
    if (c.dynamic) (c.ring.material as THREE.MeshBasicMaterial).dispose();
    this.game.gfx.scene.remove(c.group);
  }

  private dropCanister(x: number, z: number) {
    if (this.tank >= 0.99 || Math.random() >= DROP_CHANCE) return;
    const a = Math.random() * Math.PI * 2, d = 1.6 + Math.random() * 2;
    while (this.canisters.filter((c) => c.dynamic).length >= MAX_DROP_CANISTERS) {
      const i = this.canisters.findIndex((c) => c.dynamic);
      if (i < 0) break;
      this.disposeCanister(this.canisters[i]);
      this.canisters.splice(i, 1);
    }
    this.canisters.push(this.makeCanister(x + Math.cos(a) * d, z + Math.sin(a) * d, 0, true));
    if (this.game.time - this.lastDropToastAt >= DROP_TOAST_S) {
      this.lastDropToastAt = this.game.time;
      this.game.hud?.toast('NITRO DROP', 'a wreck dropped a nitro canister · 90s', 2);
    }
  }

  private collectCanister(c: Canister, index: number) {
    const g = this.game;
    this.tank = 1;
    this.depleted = false;
    this.rechargePulse = 0;
    this._canisterPos.set(c.x, c.y + 0.55, c.z);
    (g as any).fx?.emit?.('sparks', this._canisterPos, { count: 10, intensity: 0.7 });
    g.bus.emit('pickup', { kind: 'nitro', position: this._canisterPos.clone() });
    g.hud?.toast('NITRO REFILLED', 'tank full', 1.4);
    this.refillFlash = 1.2;
    this._pos.copy(g.player.vehicle!.position);
    this._pos.y += 1.5;
    (g as any).floaters?.spawn('NITRO FULL!', this._pos, '#ffd700', 1.3);
    g.shake = Math.max(g.shake, 0.012);
    if (c.dynamic) {
      this.disposeCanister(c);
      this.canisters.splice(index, 1);
    } else {
      c.hidden = true;
      c.group.visible = false;
      c.respawnAt = g.time + CANISTER_RESPAWN_S;
    }
  }

  private updateCanisters(dt: number) {
    const g = this.game;
    if (g.dead) return;
    const pl = g.player;
    let reducedMotion = false;
    try { const rm = localStorage.getItem('havocbay-reduce-motion'); reducedMotion = !!rm && rm !== '0' && rm !== 'false'; } catch { /* storage unavailable */ }
    const driving = !!pl.vehicle && !pl.vehicle.destroyed && pl.vehicle.driver === 'player';
    const lowTank = driving && !reducedMotion && this.tank < 0.25;
    let nearestIdx = -1; let nearestD2 = Infinity;
    if (lowTank) for (let i = 0; i < this.canisters.length; i++) {
      const c = this.canisters[i];
      if (c.dynamic || c.hidden) continue;
      const dx = pl.position.x - c.x, dz = pl.position.z - c.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < nearestD2) { nearestD2 = d2; nearestIdx = i; }
    }
    for (let i = this.canisters.length - 1; i >= 0; i--) {
      const c = this.canisters[i];
      if (c.dynamic && g.time >= c.expiresAt) { this.disposeCanister(c); this.canisters.splice(i, 1); continue; }
      if (c.hidden) {
        if (g.time >= c.respawnAt) { c.hidden = false; c.group.visible = true; }
        else continue;
      }
      c.icon.rotation.y += dt * 2.4;
      c.icon.position.y = 0.55 + Math.sin(g.time * 2.2 + c.phase) * 0.14;
      if (c.dynamic) {
        const ringMat = c.ring.material as THREE.MeshBasicMaterial;
        if (c.expiresAt - g.time <= DROP_WARN_S) {
          // Last 10 s: blink red/blue (solid red under reduced motion) and swell faster.
          const red = reducedMotion || Math.floor(g.time * 4) % 2 === 0;
          ringMat.color.setHex(red ? 0xff3344 : 0x38b6ff);
          ringMat.opacity = reducedMotion ? 1 : red ? 1 : 0.6;
          const s = reducedMotion ? 1.3 : 1.15 + Math.sin(g.time * 12 + c.phase) * 0.25;
          c.ring.scale.set(s, s, 1);
        } else {
          ringMat.color.setHex(0x38b6ff);
          ringMat.opacity = 0.75;
          const s = 1 + Math.sin(g.time * 3 + c.phase) * 0.14;
          c.ring.scale.set(s, s, 1);
        }
      } else if (lowTank) {
        // Low tank while driving: pulse faster and wider; nearest refill pulses widest.
        const amp = i === nearestIdx ? 0.3 : 0.24;
        const s = 1 + Math.sin(g.time * 9 + c.phase) * amp;
        c.ring.scale.set(s, s, 1);
      } else {
        const s = 1 + Math.sin(g.time * 3 + c.phase) * 0.14;
        c.ring.scale.set(s, s, 1);
      }
      const dx = pl.position.x - c.x, dz = pl.position.z - c.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < 150 * 150 && Math.abs(pl.position.y - c.y) < 3) g.frameBlips.push({ x: c.x, z: c.z, color: CANISTER_BLIP });
      if (d2 < CANISTER_RADIUS * CANISTER_RADIUS && Math.abs(pl.position.y - c.y) < 3
        && pl.vehicle && !pl.vehicle.destroyed && pl.vehicle.driver === 'player' && this.tank < 0.99) this.collectCanister(c, i);
    }
  }

  fixedUpdate(dt: number) {
    const v = this.game.player.vehicle;
    if (!v || v.destroyed || v.driver !== 'player') { this.active = false; this.releaseTankEmpty = false; return; }
    const wasActive = this.active;
    const want = this.game.input.down('ShiftLeft') && v.grounded >= 2 && v.input.throttle > 0 && this.tank > 0 && v.speed < v.spec.topSpeed * TOP_FACTOR;
    if (want) {
      if (!wasActive) this.boostHitEmpty = false;
      v.forward(this._fwd);
      v.body.applyImpulse({ x: this._fwd.x * v.spec.mass * 0.35, y: 0, z: this._fwd.z * v.spec.mass * 0.35 }, true);
      this.tank = Math.max(0, this.tank - dt / CAPACITY);
      if (this.tank <= 0.01) { this.depleted = true; this.boostHitEmpty = true; }
      this.active = true;
      this.releaseTankEmpty = false;
    } else {
      if (wasActive) this.releaseTankEmpty = this.boostHitEmpty;
      this.active = false;
      const wasFull = this.tank >= 1;
      this.tank = Math.min(1, this.tank + RECHARGE * dt);
      if (this.depleted && !wasFull && this.tank >= 1) {
        this.depleted = false;
        this.rechargePulse = 1.2;
      }
    }
  }

  update(dt: number) {
    const g = this.game;
    const v = g.player.vehicle;
    (g as any).nitroActive = this.active;
    this.root.classList.toggle('on', !!v && !v.destroyed);
    this.root.classList.toggle('active', this.active);
    if (this.refillFlash > 0) this.refillFlash -= dt;
    if (this.rechargePulse > 0) this.rechargePulse -= dt;
    this.root.classList.toggle('refill', this.refillFlash > 0);
    this.root.classList.toggle('recharged', this.rechargePulse > 0 && this.refillFlash <= 0);
    this.bar.style.width = `${Math.round(this.tank * 100)}%`;
    this.label.textContent = this.active ? 'NITRO!' : this.rechargePulse > 0 ? 'NITRO READY' : 'NITRO · SHIFT';
    this.updateCanisters(dt);
    this.updateTrail(dt);
    if (!this.active || !v) return;
    g.shake += 0.004;
    // Blue flame from the rear, throttled to avoid spamming the particle pool.
    this.fxAcc -= dt;
    if (this.fxAcc > 0) return;
    this.fxAcc = 1 / 30;
    v.forward(this._fwd);
    this._rear.copy(v.position).addScaledVector(this._fwd, -(v.spec.hz + 0.4));
    this._rear.y += 0.45;
    (g as any).fx?.emit?.('fire', this._rear, { intensity: 0.6 });
  }
}
