/**
 * S1956 Seagull Stampede - one feed, a whole crowd.
 * The fun is a chain reaction: feed one gull and it dives at the nearest ped;
 * that ped bolts, and every calm ped it passes scares the next. Set up one
 * feed, then watch the crowd scatter hands-free. 6 peds in 3 minutes pays
 * PAY.petty; a chain that dies under 3 links costs a 10 s lockout; a fleeing
 * ped that hits the road adds 10 heat. At rest only a GULL neon + one ring
 * on the east pavement at (340, 123); stall, peds and gull flock appear
 * only while a run is live. Hours 10:00-18:00, on foot. 6 local
 * CharacterModel peds, 1 gull InstBatch (R3), 1 blip.
 * Real game.pedestrians are scared too when they exist (optional, `?.`).
 * Perf: static props merged into 3 meshes (lit/metal/glow) + 2 sign panels.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props, type PropKind } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 328, CZ = 123;
const SX = 340, SZ = 123;
const NEAR = 120;
const RUN_S = 180;
const GOAL = 6;
const MAX_PEDS = 6;
const GULL_N = 8;
const CATCH_R = 8.5;
const ROAD_X = 328, ROAD_HALF = 9;

interface MPed {
  model: CharacterModel;
  x: number; z: number; hx: number; hz: number;
  calm: boolean; fleeT: number; fx: number; fz: number;
  heatCounted: boolean; phase: number;
}
interface Pending { idx: number; t: number }

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _up = new THREE.Vector3(0, 1, 0);
const _v = new THREE.Vector3();
const _e = new THREE.Euler();
const _one = new THREE.Vector3(1, 1, 1);

export class SeagullStampede implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private readonly runGroup = new THREE.Group(); // stall, peds and flock: run only, hidden at rest
  private geos: THREE.BufferGeometry[] = [];
  private ownedMats: THREE.Material[] = [];
  private ownedTex: THREE.Texture[] = [];
  private disposed = false;
  private peds: MPed[] = [];
  private gulls!: InstBatch;
  private ring!: InstHandle;
  private blip: Blip = { x: SX, z: SZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  private running = false;
  private links = 0;
  private timeLeft = 0;
  private lockout = 0;
  private chainAcc = 0;
  private lastSpread = 0;
  private pending: Pending[] = [];
  private diveIdx = -1;
  private diveT = 0;
  private diveTarget = -1;
  private gullPhase = 0;
  private won = false;

  constructor(private game: Game) {
    (game as any).seagullStampede = this;
    this.group.name = 'seagull-stampede';
    this.group.userData.noBatch = true;
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    props.add(this.group, 'neon', { x: SX, y: 4.2, z: SZ, rotY: -Math.PI / 2, text: 'GULL', color: 0x35e0ff });
    this.build();
    this.makePeds();
    this.gulls = inst.batch('sphere', GULL_N, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(0.38, 0.3, 0.62) });
    this.gulls.visible = false;
    this.ring = inst.add('ring', { x: SX, y: 0.06, z: SZ, scale: 2.6, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private signTex(text: string, col: number, neon: boolean): THREE.CanvasTexture {
    const W = 512, H = Math.max(64, Math.min(256, Math.round(W * 0.36 / 4) * 4));
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const c = cv.getContext('2d')!;
    const css = (k = 1) => `rgb(${Math.min(255, Math.round(((col >> 16) & 255) * k))},${Math.min(255, Math.round(((col >> 8) & 255) * k))},${Math.min(255, Math.round((col & 255) * k))})`;
    if (neon) c.fillStyle = '#0a0b10';
    else { const g = c.createLinearGradient(0, 0, W, H); g.addColorStop(0, '#fbf3df'); g.addColorStop(1, '#eddcb8'); c.fillStyle = g; c.strokeStyle = css(0.8); c.lineWidth = 5; }
    c.fillRect(0, 0, W, H);
    if (!neon) c.strokeRect(8, 8, W - 16, H - 16);
    let size = Math.min(H * 0.74, 190);
    c.font = `700 ${size}px "Bebas Neue", Rajdhani, sans-serif`; c.textAlign = 'center'; c.textBaseline = 'middle';
    while (size > 14 && c.measureText(text.toUpperCase()).width > W - 52) { size -= 3; c.font = `700 ${size}px "Bebas Neue", Rajdhani, sans-serif`; }
    if (neon) {
      c.shadowColor = css(); c.shadowBlur = 16; c.strokeStyle = css(0.9); c.lineWidth = Math.max(5, size * 0.055); c.strokeText(text.toUpperCase(), W / 2, H / 2);
      c.shadowBlur = 0; c.strokeStyle = '#ffeef6'; c.lineWidth = Math.max(1.6, size * 0.016); c.strokeText(text.toUpperCase(), W / 2, H / 2);
    } else c.fillStyle = css(0.55), c.fillText(text.toUpperCase(), W / 2, H / 2);
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    this.ownedTex.push(t); return t;
  }

  private build() {
    const specs: { kind: PropKind; x: number; y?: number; z: number; rotY?: number; color?: number; text?: string }[] = [
      { kind: 'stall', x: SX, z: SZ, rotY: -Math.PI / 2, text: 'GULL BAIT', color: 0xffa02e },
      { kind: 'crates', x: SX + 4, z: SZ + 5, rotY: 0.3, color: 0xb07a3a },
      { kind: 'barrels', x: SX + 4, z: SZ - 5, rotY: -0.2, color: 0x2f8f5b },
      { kind: 'pallets', x: SX + 7, z: SZ + 2, rotY: 0.5, color: 0x9a6b35 },
      { kind: 'bench', x: SX + 8, z: SZ, rotY: -Math.PI / 2, color: 0x7a4a26 },
      { kind: 'lamp', x: SX + 7, z: SZ - 7, color: 0xffe2a0 },
      { kind: 'cart', x: SX + 3, z: SZ + 8.5, rotY: 0.4, color: 0xffa02e },
      { kind: 'cones', x: SX - 0.4, z: SZ + 6.5, rotY: 0, color: 0xff5a2a },
    ];
    const buckets: Record<'lit' | 'metal' | 'glow', THREE.BufferGeometry[]> = { lit: [], metal: [], glow: [] };
    for (const s of specs) {
      const b = props.geometry(s.kind, s.color);
      const xf = new THREE.Matrix4().compose(new THREE.Vector3(s.x, s.y ?? 0, s.z), _q.setFromEuler(_e.set(0, s.rotY ?? 0, 0)), _one);
      for (const k of ['lit', 'metal', 'glow'] as const) {
        const src = b[k]; if (!src) continue;
        const g = src.clone(); g.applyMatrix4(xf); buckets[k].push(g);
      }
      if (s.text) for (const p of b.panels) {
        const geo = new THREE.PlaneGeometry(p.w, p.h);
        geo.applyMatrix4(new THREE.Matrix4().makeTranslation(p.x, p.y, p.z).multiply(new THREE.Matrix4().makeRotationY(p.ry)));
        geo.applyMatrix4(xf);
        const mat = p.look === 'neon' ? mats.uniqueBasic({ map: this.signTex(s.text, s.color ?? 0xffffff, true) }) : mats.unique({ map: this.signTex(s.text, s.color ?? 0xffffff, false), roughness: 0.6 });
        this.ownedMats.push(mat);
        const mesh = new THREE.Mesh(geo, mat);
        mesh.matrixAutoUpdate = false; mesh.updateMatrix();
        this.geos.push(geo); this.runGroup.add(mesh);
      }
    }
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      if (!parts.length) return;
      const geo = mergeGeometries(parts, false);
      parts.forEach((p) => p.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.geos.push(geo); this.runGroup.add(mesh);
    };
    mk(buckets.lit, mats.std({ vertexColors: true, roughness: 0.75 }));
    mk(buckets.metal, mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.6 }));
    mk(buckets.glow, mats.basic({ vertexColors: true }));
  }

  private makePeds() {
    for (let i = 0; i < MAX_PEDS; i++) {
      const a = (i / MAX_PEDS) * Math.PI * 2 + 0.3;
      const r = 5 + (i % 3) * 3.2;
      const hx = SX + 2 + Math.cos(a) * r * 0.7 + (i % 2 ? 2 : 0);
      const hz = SZ + Math.sin(a) * r;
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      model.applyLook(randomLook(i % 3 === 0 ? 'beach' : 'casual', i % 2 === 1, () => 0.15 + i * 0.07));
      model.object.position.set(hx, 0, hz);
      model.object.rotation.y = a;
      model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
      this.runGroup.add(model.object);
      this.peds.push({ model, x: hx, z: hz, hx, hz, calm: true, fleeT: 0, fx: 0, fz: 0, heatCounted: false, phase: i * 0.7 });
    }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 10 && h < 18;
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, links: this.links, peds: this.peds.length, open: this.open(), lockout: this.lockout };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sound() {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: _v.set(SX, 2, SZ) }); } catch { /* audio optional */ }
  }

  private scareCity(x: number, z: number) {
    try { (this.game as any).pedestrians?.scare?.(_v.set(x, 1, z), 14); } catch { /* city peds optional */ }
  }

  start() {
    if (this.running || this.lockout > 0 || !this.open() || this.disposed) return;
    if (this.game.player.vehicle || this.game.dead) return;
    for (const p of this.peds) { p.calm = true; p.fleeT = 0; p.heatCounted = false; }
    this.pending.length = 0;
    this.runGroup.visible = true; this.gulls.visible = true;
    this.running = true; this.won = false; this.links = 0; this.timeLeft = RUN_S;
    this.lastSpread = 0; this.chainAcc = 0; this.diveIdx = -1; this.diveTarget = -1;
    this.game.bus.emit('mission', { kind: 'start', id: 'seagull-stampede', text: `Feed one gull - scatter ${GOAL} peds` });
    this.game.hud.toast('FEED THE GULL', `One dive starts the chain - scatter ${GOAL} peds`);
    this.scareCity(SX, SZ);
    this.sound();
    this.beginDive();
  }

  private beginDive() {
    if (this.diveIdx >= 0 || !this.running) return;
    let best = -1, bd = 1e9;
    for (let i = 0; i < this.peds.length; i++) {
      const p = this.peds[i]; if (!p.calm) continue;
      const d = (p.x - SX) ** 2 + (p.z - SZ) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    if (best < 0) return;
    this.diveIdx = 0; this.diveTarget = best; this.diveT = 0;
  }

  private scarePed(idx: number, sx: number, sz: number) {
    const p = this.peds[idx];
    if (!p || !p.calm) return;
    p.calm = false; p.fleeT = 7; p.heatCounted = false;
    let dx = p.x - sx, dz = p.z - sz;
    const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
    p.fx = dx * 0.75 + (Math.random() - 0.5) * 0.5;
    p.fz = dz * 0.75 + (Math.random() - 0.5) * 0.5;
    const ll = Math.hypot(p.fx, p.fz) || 1; p.fx /= ll; p.fz /= ll;
    this.links++;
    this.lastSpread = 0;
    this.scareCity(p.x, p.z);
    if (this.links === GOAL) this.finish(true);
  }

  private finish(win: boolean) {
    if (!this.running) return;
    this.running = false; this.diveIdx = -1; this.pending.length = 0;
    this.runGroup.visible = false; this.gulls.visible = false;
    if (win) {
      this.won = true;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'seagull stampede' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'seagull-stampede' });
      this.game.hud.toast('STAMPEDE!', `${GOAL} peds scattered - +${PAY.petty} dollars`);
      this.sound();
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'seagull-stampede' });
      if (this.links < 3) {
        this.lockout = 10;
        this.game.hud.toast('CHAIN BROKEN', `Only ${this.links} links - 10 s lockout`);
      } else {
        this.game.hud.toast('CHAIN ENDED', `${this.links} peds scattered - needed ${GOAL}`);
      }
    }
    this.setHud('');
  }

  stop(win = false) { if (this.running) this.finish(win); }
  cancel() { this.stop(false); }
  abort() { this.stop(false); }

  private chainTick() {
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const q = this.pending[i]; if (!q || typeof q.t !== 'number') { this.pending.splice(i, 1); continue; } q.t -= 0.1;
      if (q.t <= 0) { const idx = q.idx; const p = this.peds[idx]; this.pending.splice(i, 1); if (p && this.running) this.scarePed(idx, p.x, p.z); if (!this.running) break; }
    }
    for (let i = 0; i < this.peds.length; i++) {
      const p = this.peds[i];
      if (!p || p.calm || p.fleeT <= 0) continue;
      if (Math.abs(p.x - ROAD_X) < ROAD_HALF && !p.heatCounted) {
        p.heatCounted = true;
        try { this.game.wanted?.addHeat?.(10); } catch { /* wanted optional */ }
        this.game.hud.toast('PED IN THE ROAD', '+10 heat');
      }
      for (let j = 0; j < this.peds.length; j++) {
        if (j === i) continue;
        const q = this.peds[j];
        if (!q || !q.calm || q.fleeT > 0) continue;
        let queued = false;
        for (const pd of this.pending) if (pd.idx === j) { queued = true; break; }
        if (!queued && (q.x - p.x) ** 2 + (q.z - p.z) ** 2 < CATCH_R * CATCH_R) {
          this.pending.push({ idx: j, t: 0.3 + Math.random() * 0.6 });
        }
      }
    }
    if (this.running && this.diveIdx < 0 && this.pending.length === 0 && this.lastSpread > 3) this.beginDive();
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - SX, dz = cam.z - SZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.gullPhase += d;
    if (this.lockout > 0) this.lockout -= d;

    if (this.open()) this.game.frameBlips.push(this.blip);
    const player = this.game.player;
    const pdist = (player.position.x - SX) ** 2 + (player.position.z - SZ) ** 2;
    if (this.open() && !player.vehicle && !this.game.dead && !this.running && this.lockout <= 0 && pdist < 36) {
      (this.game as any).interact?.offer({
        id: 'seagull-stampede-feed', x: SX, y: 1, z: SZ, r: 4.5, priority: 3,
        label: `Feed a gull - scatter ${GOAL} peds for ${PAY.petty} dollars`,
        act: () => this.start(),
      });
    }

    if (this.running) {
      this.timeLeft -= d;
      this.lastSpread += d;
      this.chainAcc += d;
      if (this.chainAcc >= 0.1) { this.chainAcc = 0; this.chainTick(); }
      if (this.timeLeft <= 0) this.finish(false);
      else if (this.links > 0 && this.diveIdx < 0 && this.pending.length === 0 && !this.peds.some((p) => !p.calm)) this.finish(false);
      this.setHud(`GULL CHAIN ${this.links}/${GOAL} - ${Math.max(0, Math.ceil(this.timeLeft))}s left`);
    } else this.setHud('');

    if (this.running) { this.stepPeds(d); this.stepGulls(d); }
  }

  private stepPeds(d: number) {
    for (const p of this.peds) {
      let speed = 0;
      if (!p.calm && p.fleeT > 0) {
        p.fleeT -= d;
        speed = 6.2;
        p.x += p.fx * speed * d; p.z += p.fz * speed * d;
        p.model.locomote(speed);
        if (p.fleeT <= 0) { p.calm = true; p.fleeT = 0; }
      } else {
        const dx = p.hx - p.x, dz = p.hz - p.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.6) {
          speed = 1.1;
          p.x += (dx / dist) * speed * d; p.z += (dz / dist) * speed * d;
          p.model.locomote(speed);
        } else p.model.locomote(0);
      }
      p.model.object.position.set(p.x, 0, p.z);
      p.model.object.rotation.y = Math.atan2(p.fx !== 0 || !p.calm ? p.fx : Math.sin(this.gullPhase * 0.4 + p.phase), p.fz !== 0 || !p.calm ? p.fz : Math.cos(this.gullPhase * 0.4 + p.phase));
      p.model.update(d);
    }
  }

  private stepGulls(d: number) {
    if (!this.gulls) return;
    for (let i = 0; i < GULL_N; i++) {
      const ang = this.gullPhase * (0.55 + i * 0.04) + i * 1.1;
      const r = 6 + (i % 3) * 3.5;
      let x = SX + Math.cos(ang) * r, z = SZ + Math.sin(ang) * r, y = 8 + (i % 3) * 2.2 + Math.sin(this.gullPhase * 2 + i) * 0.6;
      let yaw = -ang;
      if (i === this.diveIdx && this.diveTarget >= 0) {
        this.diveT += d;
        const tp = this.peds[this.diveTarget];
        if (!tp) { this.diveIdx = -1; this.diveTarget = -1; continue; }
        const k = Math.min(1, this.diveT / 1.1);
        x = x + (tp.x - x) * k; z = z + (tp.z - z) * k; y = y + (1.4 - y) * k;
        yaw = Math.atan2(tp.x - x, tp.z - z);
        if (k >= 1) {
          this.scarePed(this.diveTarget, tp.x + 0.5, tp.z);
          this.diveIdx = -1; this.diveTarget = -1;
        }
      }
      _q.setFromAxisAngle(_up, yaw);
      _m.compose(_p.set(x, y, z), _q, _s);
      this.gulls.setMatrixAt(i, _m);
    }
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.gulls?.dispose();
    this.ring?.remove();
    this.hud?.remove();
    for (const p of this.peds) this.group.remove(p.model.object);
    this.peds.length = 0;
    for (const g of this.geos) g.dispose();
    for (const m of this.ownedMats) m.dispose();
    for (const t of this.ownedTex) t.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).seagullStampede;
  }
}
