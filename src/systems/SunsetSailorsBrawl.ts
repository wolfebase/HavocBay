/**
 * S3292 - Sunset Shore west: sailors settle a dockside debt the loud way.
 * The ring is a chain: one shove makes the next sailor fall, so a good
 * shove cascades around the ring. A brawl auto-starts every 5 real
 * minutes and lasts 60-90 s. Holding the shove offer pays PAY.petty;
 * a chain of 3 pays double. Shoving the cop costs 10 s and heat.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = -176, CZ = 368;
const NEAR = 300;
const HOLD_S = 1;
const LOCKOUT_S = 10;
const COP_HEAT = 30;
const DOWN_S = 3;
const SAILORS = 6;

interface Brawler {
  model: CharacterModel;
  homeX: number; homeZ: number;
  isCop: boolean;
  standing: boolean;
  downUntil: number;
}

interface PendingFall { idx: number; at: number; byPlayer: boolean }

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class SunsetSailorsBrawl implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // brawlers + crates: hidden at rest, shown only while a brawl is live
  private ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3.0, color: 0xff6a3d, owner: this.group });
  private brawlers: Brawler[] = [];
  private pending: PendingFall[] = [];
  private crateGeo: THREE.BufferGeometry | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ff6a3d', size: 9 };
  private live = false;
  private startAt = 0;
  private dur = 75;
  private nextAt = 0;
  private hzAcc = 0;
  private lockoutUntil = 0;
  private ambientAt = 0;
  private chain = 0;
  private bestChain = 0;
  private paidDouble = false;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).sunsetSailorsBrawl = this;
    this.group.name = 'sunset-sailors-brawl';
    this.runGroup.name = 'sunset-sailors-brawl-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    // At rest: only the SAILORS sign and one ring. Brawlers and crates appear only during a brawl.
    this.buildProps();
    this.buildCrates();
    this.buildBrawlers();
    game.gfx.scene.add(this.group);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb27a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less: brawl still works */ }
    this.nextAt = game.time + 15; // first brawl soon after boot, then every 5 real minutes after each ends
  }

  private buildProps() {
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ - 4.5, text: 'SAILORS', color: 0xff6a3d });
  }

  private buildCrates() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z); parts.push(tint(g, hex));
    };
    add(1.2, 1.2, 1.2, CX - 4.2, 0.6, CZ - 3.8, 0x8a5a3a);
    add(1.0, 1.0, 1.0, CX - 4.1, 1.7, CZ - 3.9, 0xa06a42);
    add(0.8, 0.8, 0.8, CX - 4.3, 2.6, CZ - 3.8, 0x77502f);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.crateGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.runGroup.add(mesh);
  }

  private buildBrawlers() {
    for (let i = 0; i < SAILORS; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      try { m.applyLook(randomLook('worker', i % 2 === 1, () => 0.41 + i * 0.17)); } catch { /* queued until ready */ }
      const a = (i / SAILORS) * Math.PI * 2 + 0.4;
      const x = CX + Math.sin(a) * 2.2, z = CZ + Math.cos(a) * 2.2;
      m.object.position.set(x, 0, z);
      m.object.rotation.y = Math.atan2(-Math.sin(a), -Math.cos(a));
      m.whenReady.then(() => { if (!this.disposed) { try { m.play('idle', 0); } catch { /* loading */ } } }).catch(() => {});
      this.runGroup.add(m.object);
      this.brawlers.push({ model: m, homeX: x, homeZ: z, isCop: false, standing: true, downUntil: 0 });
    }
    const cop = new CharacterModel(MODELS.man);
    try { cop.applyLook(randomLook('police', false, () => 0.6)); } catch { /* queued until ready */ }
    cop.object.position.set(CX - 3.4, 0, CZ + 1.0);
    cop.object.rotation.y = Math.atan2(3.4, -1.0);
    cop.whenReady.then(() => { if (!this.disposed) { try { cop.play('idle', 0); } catch { /* loading */ } } }).catch(() => {});
    this.runGroup.add(cop.object);
    this.brawlers.push({ model: cop, homeX: CX - 3.4, homeZ: CZ + 1.0, isCop: true, standing: true, downUntil: 0 });
  }

  start() { if (!this.live && !this.disposed) this.beginBrawl(); }
  stop() { if (this.live) this.endBrawl(); }
  busy() { return this.live; }

  private beginBrawl() {
    this.live = true;
    this.runGroup.visible = true;
    this.startAt = this.game.time;
    this.dur = 60 + Math.random() * 30;
    this.pending.length = 0;
    this.chain = 0; this.bestChain = 0; this.paidDouble = false;
    this.lockoutUntil = 0;
    this.ambientAt = this.game.time + 3;
    this.ring.setColor(0xff6a3d);
    for (const b of this.brawlers) {
      b.standing = true; b.downUntil = 0;
      b.model.object.position.set(b.homeX, 0, b.homeZ);
      try { b.model.play('idle', 0); } catch { /* loading */ }
    }
    this.game.hud.toast('SAILORS BRAWL', 'A dockside debt, settled loud - shove one and watch the ring fall');
  }

  private endBrawl() {
    this.live = false;
    this.runGroup.visible = false;
    this.nextAt = this.game.time + 300;
    this.pending.length = 0;
    this.ring.setColor(0x8a8fa0);
    for (const b of this.brawlers) {
      b.standing = true;
      b.model.object.position.set(b.homeX, 0, b.homeZ);
      try { b.model.play('idle', 0); } catch { /* loading */ }
    }
    this.setHud('');
  }

  private queueNext(idx: number, byPlayer: boolean) {
    for (let k = 1; k <= SAILORS; k++) {
      const nxt = (idx + k) % SAILORS;
      if (this.brawlers[nxt].standing) {
        this.pending.push({ idx: nxt, at: this.game.time + 0.35 + Math.random() * 0.15, byPlayer });
        return;
      }
    }
  }

  private fallBrawler(idx: number, byPlayer: boolean) {
    const b = this.brawlers[idx];
    if (!b || !b.standing) return;
    b.standing = false;
    b.downUntil = this.game.time + DOWN_S;
    const dx = b.homeX - CX, dz = b.homeZ - CZ, len = Math.hypot(dx, dz) || 1;
    b.model.object.position.set(b.homeX + (dx / len) * 0.9, 0, b.homeZ + (dz / len) * 0.9);
    try { b.model.play('hit', 0.05, true); } catch { /* loading */ }
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.5, position: b.model.object.position });
    if (byPlayer) {
      this.chain++;
      this.bestChain = Math.max(this.bestChain, this.chain);
      if (this.chain >= 3 && !this.paidDouble) {
        this.paidDouble = true;
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'sunset sailors chain of 3 double' });
        this.game.hud.toast(`CHAIN x${this.chain}`, `Chain of 3 - double pay, +${PAY.petty} dollars`);
      }
      this.queueNext(idx, true);
    }
  }

  private shove() {
    if (!this.live || this.disposed || this.game.time < this.lockoutUntil) return;
    const p = this.game.player.position;
    let best = -1, bestD = 36;
    for (let i = 0; i < this.brawlers.length; i++) {
      const b = this.brawlers[i];
      if (!b.standing) continue;
      const d = (b.homeX - p.x) ** 2 + (b.homeZ - p.z) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best < 0) { this.game.hud.toast('ALL DOWN', 'The ring is on the floor - wait for them to get up'); return; }
    if (this.brawlers[best].isCop) {
      this.lockoutUntil = this.game.time + LOCKOUT_S;
      this.fallBrawler(best, false);
      try { this.game.wanted.addHeat(COP_HEAT); } catch { /* wanted optional */ }
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.game.hud.toast('COP SHOVED', `${LOCKOUT_S} seconds off - the dock cops noticed`);
      return;
    }
    this.chain = 0; this.paidDouble = false;
    this.ambientAt = this.game.time + 5;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'sunset sailors shove' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
    this.fallBrawler(best, true);
    this.game.hud.toast('SHOVED!', `+${PAY.petty} dollars - the next sailor is going down`);
  }

  private tick() {
    const now = this.game.time;
    for (let i = this.pending.length - 1; i >= 0; i--) {
      if (now >= this.pending[i].at) { const p = this.pending.splice(i, 1)[0]; this.fallBrawler(p.idx, p.byPlayer); }
    }
    for (const b of this.brawlers) {
      if (!b.standing && now >= b.downUntil) {
        b.standing = true;
        b.model.object.position.set(b.homeX, 0, b.homeZ);
        try { b.model.play('idle', 0); } catch { /* loading */ }
      }
    }
    if (this.live && now >= this.ambientAt && this.pending.length === 0) {
      this.ambientAt = now + 4 + Math.random() * 3;
      const up: number[] = [];
      for (let i = 0; i < SAILORS; i++) if (this.brawlers[i].standing) up.push(i);
      if (up.length >= 2) {
        const idx = up[Math.floor(Math.random() * up.length)];
        try { this.brawlers[idx].model.play('punch', 0.05, true); } catch { /* loading */ }
        this.queueNext(idx, false);
      }
    }
    if (!this.live) return;
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 625 && !this.game.player.vehicle && !this.game.dead) {
      const left = Math.max(0, Math.ceil(this.dur - (now - this.startAt)));
      if (now < this.lockoutUntil) this.setHud(`COP SHOVED - ${Math.ceil(this.lockoutUntil - now)}s left`);
      else this.setHud(`SAILORS BRAWL - best chain ${this.bestChain} - ${left}s left - hold to shove`);
    } else this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    if (!this.live && this.game.time >= this.nextAt) this.beginBrawl();
    if (this.live && this.game.time - this.startAt >= this.dur) { this.endBrawl(); return; }
    this.hzAcc += dt;
    if (this.hzAcc >= 0.1) { this.hzAcc = 0; if (this.live) this.tick(); }
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    if (far) { this.group.visible = false; return; }
    this.group.visible = true;
    if (!this.live) return;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) {
      for (const b of this.brawlers) b.model.update(dt);
    }
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 >= 36 || this.game.player.vehicle || this.game.dead || this.game.time < this.lockoutUntil) return;
    const inter = (this.game as any).interact;
    if (!inter || typeof inter.offer !== 'function') return;
    inter.offer({
      id: 'sunset-sailors-brawl', x: CX, y: 1, z: CZ, r: 6, priority: 4, hold: HOLD_S,
      label: `Hold to shove a sailor - +${PAY.petty} dollars, chain of 3 pays double`,
      act: () => this.shove(),
    });
  }

  debug() {
    return {
      active: this.live,
      visible: this.group.visible,
      chain: this.bestChain,
      standing: this.brawlers.filter((b) => b.standing).length,
      left: this.live ? Math.max(0, Math.round(this.dur - (this.game.time - this.startAt))) : 0,
      nextIn: this.live ? 0 : Math.max(0, Math.round(this.nextAt - this.game.time)),
      peds: this.brawlers.length,
    };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.pending.length = 0;
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.crateGeo?.dispose();
    this.hud?.remove();
    delete (this.game as any).sunsetSailorsBrawl;
  }
}
