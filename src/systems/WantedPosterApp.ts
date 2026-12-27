/**
 * S1098 - Wanted Poster App: hang a poster, collect a bounty.
 * Phone app (key 'wantedposter') lists 3 poster targets 100-250 m away,
 * bounty 150 / 250 / 400 dollars. Tapping one spawns one target ped there
 * and drops a blip on it. Hold 1.5 s next to the target to arrest:
 * PAY.petty + bounty each (+25% while wanted). 3 arrests inside a
 * 5-minute window pays PAY.gig. A target that spots you within 3 m
 * flees once and costs 10 s off the window. Phone-wide: no anchor.
 * 1 Hz poster scan, one ped, one blip, DOM only via the phone app + HUD.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const BX = -41, BZ = -41; // poster board (show spot)
const WINDOW = 300; // 5-minute arrest window
const HOLD = 1.5;
const ARREST_RANGE = 3.5;
const SPOT_RANGE = 3;
const FLEE_SPEED = 4.6;
const FLEE_TIME = 1.2;
const EXTENT = 460;

const ALIASES = ['GILT', 'HOLLOW', 'SCRAP', 'MIRA', 'TESS', 'BARN', 'ODD', 'PALE', 'JUNIPER', 'COYOTE', 'VESPER', 'MARROW'];
const BOUNTIES = [150, 250, 400];

interface Poster { name: string; bounty: number; x: number; z: number; hung: boolean; }
interface Target { poster: Poster; model: CharacterModel; spotted: boolean; fleeT: number; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  g.rotateY(ry); g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}

export class WantedPosterApp implements System {
  private group = new THREE.Group();
  private boardRing!: InstHandle;
  private targetRing!: InstHandle;
  private beacon!: InstHandle;
  private blip: Blip = { x: BX, z: BZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private posters: Poster[] = [];
  private target: Target | null = null;
  private genX = 0; private genZ = 0;
  private acc = 0;
  private arrests: number[] = []; // game.time of arrests in the current window
  private windowEnd = 0; // game.time when the current 5-minute window closes
  private wins = 0;
  private signMat = mats.unique({ color: 0x1a1206, emissive: 0xffd23f, emissiveIntensity: 0.9, roughness: 0.4 });

  constructor(private game: Game) {
    (game as any).wantedPosterApp = this;
    this.group.name = 'wanted-poster-app';
    this.game.gfx.scene.add(this.group);
    this.buildBoard();
    this.boardRing = inst.add('ring', { x: BX, y: 0.06, z: BZ, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.targetRing = inst.add('ring', { x: BX, y: 0.06, z: BZ, scale: 2.2, color: 0xff5a3c, owner: this.group, visible: false });
    this.beacon = inst.add('beam', { x: BX, y: 0, z: BZ, sx: 1.2, sy: 16, sz: 1.2, color: 0xff5a3c, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.load();
    this.regenPosters();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.clearTarget(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'wantedposter', name: 'WANTED POSTERS', glyph: 'W', bg: '#8a6d1f',
        rows: () => this.rows(),
      });
    } catch { /* phone optional */ }
  }

  private buildBoard() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(0.22, 2.6, 0.22), 0x6b4a2e, BX - 1.6, 1.3, BZ);
    part(parts, new THREE.BoxGeometry(0.22, 2.6, 0.22), 0x6b4a2e, BX + 1.6, 1.3, BZ);
    part(parts, new THREE.BoxGeometry(4.2, 2.2, 0.18), 0x5a4630, BX, 1.6, BZ - 0.1);
    part(parts, new THREE.BoxGeometry(3.9, 1.9, 0.06), 0xcfc4a8, BX, 1.6, BZ + 0.02);
    // Three paper posters pinned on the board.
    part(parts, new THREE.BoxGeometry(1.1, 1.5, 0.04), 0xe8e0c8, BX - 1.15, 1.6, BZ + 0.07, 0.05);
    part(parts, new THREE.BoxGeometry(1.1, 1.5, 0.04), 0xd8cdb2, BX, 1.6, BZ + 0.07, -0.04);
    part(parts, new THREE.BoxGeometry(1.1, 1.5, 0.04), 0xe0d2b0, BX + 1.15, 1.6, BZ + 0.07, 0.03);
    part(parts, new THREE.BoxGeometry(0.9, 0.35, 0.04), 0xb03a2a, BX - 1.15, 2.15, BZ + 0.09);
    part(parts, new THREE.BoxGeometry(0.9, 0.35, 0.04), 0x2a6fb0, BX, 2.15, BZ + 0.09);
    part(parts, new THREE.BoxGeometry(0.9, 0.35, 0.04), 0x2a8a4a, BX + 1.15, 2.15, BZ + 0.09);
    part(parts, new THREE.BoxGeometry(1.2, 0.7, 1.0), 0x7a6a4a, BX + 2.9, 0.35, BZ + 1.2);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.name = 'wanted-poster-board'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sign = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.42, 0.1), this.signMat);
    sign.position.set(BX, 2.95, BZ + 0.05); sign.castShadow = false;
    this.group.add(sign);
  }

  private wantedLevel(): number { try { return (this.game as any).wanted?.level ?? this.game.wanted?.level ?? 0; } catch { return 0; } }
  private hasPeds(): boolean { return !!(this.game as any).pedestrians?.peds; }
  private inWindow(): boolean { this.pruneArrests(); return this.arrests.length > 0; }

  private pruneArrests() {
    if (!this.arrests.length) return;
    const now = this.game.time;
    this.arrests = this.arrests.filter((t) => now - t <= WINDOW);
    if (!this.arrests.length) this.windowEnd = 0;
  }

  /** 1 Hz scan: refresh posters when stale / player drifted, from live peds when possible. */
  private regenPosters() {
    const p = this.game.player.position;
    if (this.posters.length >= 3 && Math.hypot(p.x - this.genX, p.z - this.genZ) < 50) return;
    const found: Poster[] = [];
    const used = new Set<string>();
    if (this.hasPeds()) {
      for (const ped of (this.game as any).pedestrians.peds as { alive?: boolean; position: THREE.Vector3 }[]) {
        if (found.length >= 3) break;
        if (!ped?.alive || !ped.position) continue;
        const d = Math.hypot(ped.position.x - p.x, ped.position.z - p.z);
        if (d < 100 || d > 250) continue;
        const key = `${Math.round(ped.position.x / 20)},${Math.round(ped.position.z / 20)}`;
        if (used.has(key)) continue;
        used.add(key);
        found.push({ name: '', bounty: 0, x: ped.position.x, z: ped.position.z, hung: false });
      }
    }
    const bounties = [...BOUNTIES].sort(() => Math.random() - 0.5);
    const names = [...ALIASES].sort(() => Math.random() - 0.5);
    while (found.length < 3) {
      const a = Math.random() * Math.PI * 2;
      const d = 100 + Math.random() * 150;
      found.push({
        name: '', bounty: 0,
        x: Math.max(-EXTENT, Math.min(EXTENT, p.x + Math.cos(a) * d)),
        z: Math.max(-EXTENT, Math.min(EXTENT, p.z + Math.sin(a) * d)),
        hung: false,
      });
    }
    this.posters = found.slice(0, 3).map((q, i) => ({ ...q, name: names[i], bounty: bounties[i] }));
    this.genX = p.x; this.genZ = p.z;
  }

  private rows() {
    const rows: { t: string; s: string; c?: string; act?: () => void }[] = [
      { t: 'WANTED POSTERS', s: this.target ? `Hunting ${this.target.poster.name} - ${this.target.poster.bounty} dollars bounty` : 'Hang a poster, follow the blip, hold to arrest', c: '#ffd23f' },
      { t: `Arrests in window: ${this.inWindow() ? this.arrests.length : 0}/3`, s: this.inWindow() && this.windowEnd > 0 ? `${Math.max(0, Math.ceil(this.windowEnd - this.game.time))}s left - 3 pays ${PAY.gig} dollars` : `3 arrests in 5 minutes pays ${PAY.gig} dollars`, c: '#9adfff' },
    ];
    this.posters.forEach((poster, i) => {
      const d = Math.round(Math.hypot(poster.x - this.game.player.position.x, poster.z - this.game.player.position.z));
      rows.push({
        t: `${poster.name} - ${poster.bounty} dollars`,
        s: poster.hung ? `Poster hung - ${d} m away` : `${d} m away - tap to hang the poster`,
        c: '#ffb08a',
        act: () => this.hangPoster(i),
      });
    });
    rows.push({ t: 'Refresh posters', s: 'New targets 100-250 m away', act: () => { this.posters = []; this.regenPosters(); this.game.hud.toast('POSTERS REFRESHED', '3 new targets on the board'); } });
    return rows;
  }

  private hangPoster(i: number) {
    const poster = this.posters[i];
    if (!poster || this.disposed || this.game.dead) return;
    if (!this.hasPeds()) {
      poster.hung = true;
      this.game.hud.toast('POSTER HUNG', `${poster.name} - ${poster.bounty} dollars bounty (no live targets nearby)`);
      return;
    }
    if (this.target?.poster === poster) { this.game.hud.toast('ALREADY HUNTING', `Follow the blip to ${poster.name}`); return; }
    this.clearTarget();
    poster.hung = true;
    const female = i % 2 === 1;
    const model = new CharacterModel(female ? MODELS.woman : MODELS.man);
    try { model.applyLook(randomLook('casual', female, () => 0.13 + i * 0.17)); } catch { /* default look */ }
    model.object.position.set(poster.x, 0, poster.z);
    model.object.rotation.y = Math.atan2(-(poster.x - this.game.player.position.x), -(poster.z - this.game.player.position.z));
    model.whenReady.then(() => { try { model.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.group.add(model.object);
    this.target = { poster, model, spotted: false, fleeT: 0 };
    this.game.bus.emit('mission', { kind: 'start', id: 'wanted-poster', text: `Hang a poster on ${poster.name} - ${poster.bounty} dollars bounty` });
    this.game.hud.toast('POSTER HUNG!', `Follow the blip - ${poster.name} is ${Math.round(Math.hypot(poster.x - this.game.player.position.x, poster.z - this.game.player.position.z))} m away`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private clearTarget() {
    if (this.target) {
      try { this.group.remove(this.target.model.object); } catch { /* gone */ }
      this.target = null;
    }
    this.targetRing.setVisible(false); this.beacon.setVisible(false);
  }

  private arrest() {
    const t = this.target; if (!t || this.disposed) return;
    const wanted = this.wantedLevel() > 0;
    const base = PAY.petty + t.poster.bounty;
    const pay = wanted ? Math.round(base * 1.25) : base;
    this.game.bus.emit('cash', { amount: pay, reason: `wanted poster arrest - ${t.poster.name}` });
    this.arrests.push(this.game.time);
    if (!this.windowEnd) this.windowEnd = this.game.time + WINDOW;
    this.pruneArrests();
    this.game.hud.toast(wanted ? `ARRESTED +25% WANTED BONUS - ${this.arrests.length}/3` : `ARRESTED - ${this.arrests.length}/3`,
      `+${pay} dollars (${PAY.petty} petty + ${t.poster.bounty} bounty)${wanted ? ' - wanted bonus' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.clearTarget();
    if (this.arrests.length >= 3) {
      this.wins++; this.save();
      this.arrests = []; this.windowEnd = 0;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'wanted posters - 3 arrests in 5 minutes' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'wanted-poster', text: `3 arrests in 5 minutes - +${PAY.gig} dollars` });
      this.game.hud.toast('GIG PAYOUT!', `3 arrests banked - +${PAY.gig} dollars`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'wanted-poster', text: `${this.arrests.length}/3 arrests - ${Math.max(0, Math.ceil(this.windowEnd - this.game.time))}s left in window` });
    }
    this.posters = []; this.regenPosters();
  }

  private updateTarget(dt: number) {
    const t = this.target; if (!t) return;
    const o = t.model.object;
    const p = this.game.player.position;
    const dx = o.position.x - p.x, dz = o.position.z - p.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 0.5) o.rotation.y = Math.atan2(dx, dz);
    if (!t.spotted && dist <= SPOT_RANGE && !this.game.player.vehicle) {
      t.spotted = true; t.fleeT = FLEE_TIME;
      if (this.windowEnd > this.game.time) { this.windowEnd -= 10; this.game.hud.toast('TARGET SPOTTED YOU!', 'Fleeing - 10 seconds off the window'); }
      else this.game.hud.toast('TARGET SPOTTED YOU!', 'Fleeing - get closer to arrest');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
    if (t.fleeT > 0) {
      t.fleeT -= dt;
      const len = Math.hypot(dx, dz) || 1;
      o.position.x += (dx / len) * FLEE_SPEED * dt;
      o.position.z += (dz / len) * FLEE_SPEED * dt;
      o.position.x = Math.max(-EXTENT, Math.min(EXTENT, o.position.x));
      o.position.z = Math.max(-EXTENT, Math.min(EXTENT, o.position.z));
      try { t.model.play('run', 0); } catch { /* not ready */ }
    } else {
      // Caught sight of you: holds ground now, so a hold-to-arrest can land.
      const sway = Math.sin(this.game.time * 1.3) * 0.4 * dt;
      o.position.x += sway; o.position.z += Math.cos(this.game.time * 1.1) * 0.3 * dt;
      try { t.model.play('idle', 0); } catch { /* not ready */ }
    }
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - o.position.x, cam.z - o.position.z) < 150) {
      try { t.model.update(dt); } catch { /* not ready */ }
    }
    this.blip.x = o.position.x; this.blip.z = o.position.z;
    this.blip.color = this.wantedLevel() > 0 ? '#ffd23f' : '#ff5a3c'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    this.targetRing.set(o.position.x, 0.06, o.position.z, 2.2 + Math.sin(this.game.time * 5) * 0.25);
    this.targetRing.setColor(this.wantedLevel() > 0 ? 0xffd23f : 0xff5a3c);
    this.beacon.setTRS(o.position.x, 0, o.position.z, 1.2, 16, 1.2);
    this.beacon.setVisible(true);
    if (!this.game.dead && !this.game.player.vehicle && dist < ARREST_RANGE && t.fleeT <= 0) {
      const wanted = this.wantedLevel() > 0;
      (this.game as any).interact?.offer({
        id: 'wanted-poster-arrest', x: o.position.x, y: 1.2, z: o.position.z, r: ARREST_RANGE, priority: 6, hold: HOLD,
        label: `Arrest ${t.poster.name} - hold to work, +${wanted ? Math.round((PAY.petty + t.poster.bounty) * 1.25) : PAY.petty + t.poster.bounty} dollars${wanted ? ' (wanted +25%)' : ''}`,
        act: () => this.arrest(),
      });
    }
    const left = this.windowEnd > this.game.time ? Math.max(0, Math.ceil(this.windowEnd - this.game.time)) : WINDOW;
    this.setHud(`ARREST ${t.poster.name} - ${t.poster.bounty} dollars bounty - ${Math.round(dist)}m away${t.fleeT > 0 ? ' - FLEEING!' : t.spotted ? ' - cornered, hold to arrest' : ''} - ${this.arrests.length}/3 in window (${left}s)${this.wantedLevel() > 0 ? ' - wanted +25%' : ''}`);
  }

  update(dt: number) {
    if (this.disposed) return;
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.regenPosters(); this.pruneArrests(); }
    this.signMat.emissiveIntensity = 0.7 + Math.sin(this.game.time * 3) * 0.3;
    this.boardRing.set(BX, 0.06, BZ, 2.2 + Math.sin(this.game.time * 3) * 0.3);
    if (!this.target) {
      this.setHud(this.posters.length ? `WANTED POSTERS - ${this.posters.map((q) => `${q.name} ${q.bounty}`).join(' · ')} - ${this.arrests.length}/3 in window, 3 pays ${PAY.gig} dollars` : 'WANTED POSTERS - scanning for targets...');
      return;
    }
    this.updateTarget(dt);
  }

  busy(): boolean { return this.target !== null; }

  debug() {
    return {
      active: this.target !== null, visible: this.group.visible,
      posters: this.posters.length, arrests: this.arrests.length,
      target: this.target?.poster.name ?? null, wins: this.wins, x: BX, z: BZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private load() { try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-wanted-posters') ?? '{}').wins) || 0; } catch { this.wins = 0; } }
  private save() { try { localStorage.setItem('havocbay-wanted-posters', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }

  dispose() {
    this.disposed = true;
    this.clearTarget();
    try { this.boardRing.remove(); this.targetRing.remove(); this.beacon.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).wantedPosterApp;
  }
}
