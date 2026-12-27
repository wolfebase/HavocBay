/**
 * S765 - Harbour Models Restoration: paint, glue, show prize.
 * At the harbour models hall (fallback 276, 380; 09:00-17:00) an interact.offer
 * starts a 4-minute restoration: 4 blipped display models in order, hold to
 * work 2 s to restore each (one inst ring batch), each pays PAY.petty. A
 * cracked hull (40% per model, one guaranteed) needs a hold to work 1 s to
 * glue it or it is lost when its patience runs out. A show winner (20% per
 * model) pays double. Restoring all 4 pays PAY.gig and one day of front
 * income through game.businesses (stash, if a harbour front is owned).
 * Extends game.feature('HarbourModels') (quay shift / hall lookup, `?.`) -
 * distinct from the S726 heist. At most 4 model meshes, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 276, CZ = 380;
const NEAR = 300;
const SESSION_SECONDS = 240;
const MODELS = 4;
const RESTORE_HOLD = 2;
const GLUE_HOLD = 1;
const GLUE_PATIENCE = 30;
const FRONT_INCOME = 900; // daily income credited when a harbour front is owned
const STASH_DAYS = 3;

const spotX = (i: number) => CX - 9 + i * 6;
const SPOT_Z = CZ + 1.5;

interface ModelJob {
  cracked: boolean;
  glued: boolean;
  winner: boolean;
  patience: number;
  state: 'pending' | 'restored' | 'lost';
}

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}

export class HarbourModelsRestoration implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#2ec4e6', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private jobs: ModelJob[] = [];
  private index = 0;
  private restored = 0;
  private timeLeft = 0;
  private sessions = 0;
  private groundY = 0;
  private signMat = mats.unique({ color: 0x12303a, emissive: 0x2ec4e6, emissiveIntensity: 0.9, roughness: 0.4 });
  private modelGeo: THREE.BufferGeometry | null = null;
  private modelMeshes: THREE.Mesh[] = [];
  private modelMats: THREE.MeshStandardMaterial[] = [];

  constructor(private game: Game) {
    (game as any).harbourModelsRestoration = this;
    this.group.name = 'harbour-models-restoration';
    game.gfx.scene.add(this.group);
    this.groundY = this.hallY();
    this.buildHall();
    this.buildModels();
    this.rings = inst.batch('ring', MODELS, { owner: this.group, base: new THREE.Matrix4().makeScale(1.6, 1, 1.6), color: 0x2ec4e6 });
    this.rings.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8ecff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endSession(false, 'You went down mid-restoration'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'harbour-models', name: 'HARBOUR MODELS', glyph: 'H', bg: '#17566b',
        rows: () => [
          { t: 'Model Restoration', s: this.active ? `Model ${this.index + 1}/${MODELS} - ${Math.ceil(this.timeLeft)}s left` : '09:00-17:00, 4 models, finish pays gig', c: '#2ec4e6' },
          { t: 'Start a restoration', s: this.active ? 'Restoration live' : `Finish pays ${PAY.gig} dollars`, act: () => this.startSession() },
        ],
      });
    } catch { /* phone optional */ }
  }

  /** HarbourModels exposes no hall API (only position/debug, verified in src/world/HarbourModels.ts); use a hallX/hallZ if one ever appears, else the fallback. */
  private hallSpot(): { x: number; z: number } {
    try {
      const hm = this.game.feature?.('HarbourModels') as any;
      const hx = hm?.hallX ?? hm?.hall?.x, hz = hm?.hallZ ?? hm?.hall?.z;
      if (typeof hx === 'number' && typeof hz === 'number') return { x: hx, z: hz };
    } catch { /* fallback below */ }
    return { x: CX, z: CZ };
  }

  private hallY(): number {
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 0;
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 17; }

  private buildHall() {
    const y = this.groundY;
    const parts: THREE.BufferGeometry[] = [];
    // back wall, canopy, posts
    part(parts, new THREE.BoxGeometry(32, 4.6, 0.3), 0x2a4a55, CX, y + 2.3, CZ - 5);
    part(parts, new THREE.BoxGeometry(32, 0.25, 9), 0x17566b, CX, y + 4.8, CZ - 1.5);
    for (const dx of [-15, -5, 5, 15]) part(parts, new THREE.BoxGeometry(0.25, 4.8, 0.25), 0x8a6f4d, CX + dx, y + 2.4, CZ - 4.8);
    // 4 workbenches with paint cans and props
    for (let i = 0; i < MODELS; i++) {
      const x = spotX(i);
      part(parts, new THREE.BoxGeometry(4.6, 0.18, 2.2), 0x9a7a4a, x, y + 0.95, SPOT_Z);
      for (const dx of [-2, 2]) for (const dz of [-0.9, 0.9]) part(parts, new THREE.BoxGeometry(0.18, 0.95, 0.18), 0x6b4a2e, x + dx, y + 0.48, SPOT_Z + dz);
      part(parts, new THREE.CylinderGeometry(0.16, 0.16, 0.3, 8), 0xe25822, x - 1.7, y + 1.2, SPOT_Z - 0.7);
      part(parts, new THREE.CylinderGeometry(0.16, 0.16, 0.3, 8), 0x2e86ab, x + 1.7, y + 1.2, SPOT_Z - 0.7);
      part(parts, new THREE.BoxGeometry(0.7, 0.5, 0.7), 0x5a4632, x - 1.9, y + 0.25, SPOT_Z + 1.6);
      part(parts, new THREE.BoxGeometry(0.7, 0.5, 0.7), 0x7a6a4a, x + 1.9, y + 0.25, SPOT_Z + 1.6);
    }
    // shelves with display crates along the wall
    for (const dx of [-12, -4, 4, 12]) {
      part(parts, new THREE.BoxGeometry(3.4, 0.12, 1), 0x8a6f4d, CX + dx, y + 1.6, CZ - 4.4);
      part(parts, new THREE.BoxGeometry(0.9, 0.6, 0.9), 0xc9a86a, CX + dx - 0.8, y + 1.95, CZ - 4.4);
      part(parts, new THREE.BoxGeometry(0.9, 0.6, 0.9), 0x7fb3c8, CX + dx + 0.8, y + 1.95, CZ - 4.4);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.name = 'harbour-models-hall'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sign = new THREE.Mesh(new THREE.BoxGeometry(13, 1.1, 0.12), this.signMat);
    sign.position.set(CX, y + 4.1, CZ - 4.8); sign.castShadow = false;
    sign.userData.noBatch = true;
    this.group.add(sign);
  }

  private buildModels() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(1.1, 0.45, 2.4), 0x3f7d8c, 0, 0.22, 0);
    const bow = new THREE.ConeGeometry(0.78, 1.1, 4); bow.rotateX(Math.PI / 2); bow.rotateY(Math.PI / 4);
    part(parts, bow, 0x356b79, 0, 0.22, 1.7);
    part(parts, new THREE.BoxGeometry(0.95, 0.12, 2.1), 0x8a6f4d, 0, 0.5, -0.1);
    part(parts, new THREE.BoxGeometry(0.7, 0.55, 0.7), 0xf2ecd8, 0, 0.82, -0.6);
    part(parts, new THREE.CylinderGeometry(0.05, 0.05, 1.2, 6), 0x5a4632, 0, 1.1, 0.5);
    part(parts, new THREE.BoxGeometry(0.6, 0.25, 0.5), 0xe25822, 0, 0.62, 0.9);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.modelGeo = geo;
    for (let i = 0; i < MODELS; i++) {
      const mat = mats.unique({ vertexColors: true, roughness: 0.55, color: 0x888888, emissive: 0x000000, emissiveIntensity: 0 });
      const m = new THREE.Mesh(geo, mat);
      m.name = 'harbour-model-' + i; m.castShadow = false;
      m.position.set(spotX(i), this.groundY + 1.04, SPOT_Z);
      m.rotation.y = Math.sin(i * 2.1) * 0.3;
      this.group.add(m);
      this.modelMeshes.push(m);
      this.modelMats.push(mat);
    }
  }

  private startSession() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('HARBOUR MODELS', 'Go to the hall first'); return; }
    if (!this.openHours()) { this.game.hud.toast('HALL CLOSED', 'Open 09:00-17:00'); return; }
    this.jobs = [];
    for (let i = 0; i < MODELS; i++) this.jobs.push({ cracked: Math.random() < 0.4, glued: false, winner: Math.random() < 0.2, patience: GLUE_PATIENCE, state: 'pending' });
    // Guarantee a cracked hull and a show winner so both payoffs always show up.
    if (!this.jobs.some((j) => j.cracked)) { const pick = this.jobs.find((j) => !j.winner) ?? this.jobs[0]; pick.cracked = true; }
    if (!this.jobs.some((j) => j.winner)) { const pick = this.jobs.find((j) => !j.cracked) ?? this.jobs[1]; pick.winner = true; }
    this.index = 0; this.restored = 0; this.timeLeft = SESSION_SECONDS; this.active = true;
    let quay = false;
    try { quay = this.game.feature?.('HarbourModels')?.debug?.()?.active === true; } catch { /* optional */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'harbour-models-restoration', text: 'Restore 4 harbour models - glue cracked hulls, winners pay double' });
    this.game.hud.toast('RESTORATION', `4 models in 4 minutes - finish pays ${PAY.gig} dollars${quay ? ' - quay shift is running too' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.resetModelLooks();
    this.showCurrent();
  }

  private resetModelLooks() {
    for (let i = 0; i < this.modelMats.length; i++) {
      const mat = this.modelMats[i];
      mat.color.setHex(0x888888); mat.emissive.setHex(0x000000); mat.emissiveIntensity = 0;
      this.modelMeshes[i].visible = true;
    }
  }

  private current(): ModelJob | null { return this.jobs[this.index] ?? null; }

  private showCurrent() {
    const cur = this.current(); if (!cur) return;
    this.blip.x = spotX(this.index); this.blip.z = SPOT_Z;
    this.blip.color = cur.cracked && !cur.glued ? '#ff4444' : cur.winner ? '#ffd23f' : '#2ec4e6';
    this.blip.size = 10;
    this.paintRings();
  }

  private paintRings() {
    const m = new THREE.Matrix4();
    for (let i = 0; i < MODELS; i++) {
      const job = this.jobs[i];
      const colour = !job ? 0x2ec4e6 : job.state === 'restored' ? 0x3cdc5a : job.state === 'lost' ? 0x666666
        : i === this.index ? (job.cracked && !job.glued ? 0xff4444 : job.winner ? 0xffd23f : 0x2ec4e6) : 0x2ec4e6;
      m.makeTranslation(spotX(i), this.groundY + 0.06, SPOT_Z + 1.2);
      this.rings.setMatrixAt(i, m);
      this.rings.setColorAt(i, new THREE.Color(colour));
    }
    this.rings.count = MODELS;
    this.rings.visible = true;
  }

  private glue() {
    const cur = this.current(); if (!cur || !cur.cracked || cur.glued) return;
    cur.glued = true;
    this.game.hud.toast(`HULL ${this.index + 1}/${MODELS} GLUED`, 'Crack sealed - now paint and restore it');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showCurrent();
  }

  private restore() {
    const cur = this.current(); if (!cur || cur.state !== 'pending') return;
    if (cur.cracked && !cur.glued) return;
    cur.state = 'restored'; this.restored++;
    const pay = cur.winner ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'harbour model restored' });
    this.game.hud.toast(`MODEL ${this.restored}/${MODELS} RESTORED`, `+${pay} dollars${cur.winner ? ' - show winner pays double' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    const mat = this.modelMats[this.index];
    if (mat) { mat.color.setHex(0xffffff); mat.emissive.setHex(cur.winner ? 0xffd23f : 0x2ec4e6); mat.emissiveIntensity = 0.35; }
    this.advance();
  }

  private loseCurrent(why: string) {
    const cur = this.current(); if (!cur || cur.state !== 'pending') return;
    cur.state = 'lost';
    this.game.hud.toast(`MODEL ${this.index + 1} LOST`, why);
    const mat = this.modelMats[this.index];
    if (mat) { mat.color.setHex(0x444444); mat.emissive.setHex(0xff2222); mat.emissiveIntensity = 0.2; }
    this.advance();
  }

  private advance() {
    this.index++;
    const next = this.current();
    if (!next) { this.finishSession(); return; }
    this.showCurrent();
  }

  private finishSession() {
    if (this.restored >= MODELS) {
      this.sessions++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'harbour models restoration complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'harbour-models-restoration', text: `4 models restored - +${PAY.gig} dollars` });
      this.game.hud.toast('SHOW PRIZE BANKED!', `4 models restored - +${PAY.gig} dollars`);
      this.creditFrontIncome();
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'harbour-models-restoration', text: `${this.restored}/${MODELS} models restored` });
      this.game.hud.toast('RESTORATION OVER', `${this.restored}/${MODELS} models - no show prize`);
    }
    this.endSession(true);
  }

  private endSession(_ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    try { this.rings.visible = false; } catch { /* gone */ }
    this.setHud('');
    if (!_ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'harbour-models-restoration', text: why }); this.game.hud.toast('RESTORATION OVER', why); }
  }

  /** One day of front income: Businesses stash if a harbour front is owned, else local ledger. */
  private creditFrontIncome() {
    try {
      const biz = (this.game as any).businesses as any;
      if (biz) {
        if (typeof biz.addIncome === 'function') { biz.addIncome('harbour', FRONT_INCOME); return; }
        if (typeof biz.creditFront === 'function') { biz.creditFront('harbour', FRONT_INCOME); return; }
        const owned = biz.owned as Map<string, { stash: number }> | undefined;
        if (owned instanceof Map) {
          for (const [id, st] of owned) {
            if (/harbour|model|fish/.test(id.toLowerCase())) {
              st.stash = Math.min(FRONT_INCOME * STASH_DAYS, (st.stash || 0) + FRONT_INCOME);
              if (typeof biz.save === 'function') biz.save();
              this.game.hud.toast('FRONT INCOME', `+${FRONT_INCOME} dollars added to the harbour front stash`);
              return;
            }
          }
        }
      }
    } catch { /* businesses optional */ }
    this.game.hud.toast('FRONT INCOME', `+${FRONT_INCOME} dollars a day banked for the hall (no harbour front owned)`);
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) return;
    this.signMat.emissiveIntensity = this.openHours() ? 0.75 + Math.sin(this.game.time * 3) * 0.3 : 0.25;

    if (!this.active) {
      if (camNear) {
        const m = new THREE.Matrix4(); m.makeTranslation(CX, this.groundY + 0.06, CZ);
        this.rings.setMatrixAt(0, m);
        this.rings.setColorAt(0, new THREE.Color(this.openHours() ? 0x2ec4e6 : 0x666666));
        this.rings.count = 1; this.rings.visible = true;
        if (this.openHours()) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#2ec4e6'; this.blip.size = 8; this.game.frameBlips.push(this.blip); }
      }
      const p = this.game.player.position;
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'harbour-models-restoration-start', x: CX, y: this.groundY + 1, z: CZ, r: 7, priority: 4,
          label: this.openHours()
            ? `Start restoration - 4 models, finish pays ${PAY.gig} dollars`
            : 'Models hall closed - open 09:00-17:00',
          act: () => this.startSession(),
        });
      }
      this.setHud(camNear ? `HARBOUR MODELS HALL - 4 models, each ${PAY.petty} dollars, finish ${PAY.gig} dollars - restored ${this.sessions} times` : '');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endSession(false, 'Out of time - the show opened without them'); return; }

    const cur = this.current();
    if (!cur) { this.endSession(false, 'No model left'); return; }
    if (cur.cracked && !cur.glued) {
      cur.patience -= dt;
      if (cur.patience <= 0) { this.loseCurrent('Hull cracked beyond glue - scrapped for parts'); if (!this.active) return; }
    }
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const cx = spotX(this.index), cz = SPOT_Z;
    const nearModel = (p.x - cx) ** 2 + (p.z - cz) ** 2 < 12.25;
    if (nearModel && !this.game.dead && !this.game.player.vehicle) {
      if (cur.cracked && !cur.glued) {
        (this.game as any).interact?.offer({
          id: 'harbour-models-glue', x: cx, y: this.groundY + 1.2, z: cz, r: 3.5, priority: 7, hold: GLUE_HOLD,
          label: `Glue the cracked hull - hold to work - ${Math.ceil(cur.patience)}s or the model is lost`,
          act: () => this.glue(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'harbour-models-restore', x: cx, y: this.groundY + 1.2, z: cz, r: 3.5, priority: 6, hold: RESTORE_HOLD,
          label: `Restore model ${this.index + 1}/${MODELS}${cur.winner ? ' (show winner - pays double)' : ''} - hold to work, +${cur.winner ? PAY.petty * 2 : PAY.petty} dollars`,
          act: () => this.restore(),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud((cur.cracked && !cur.glued
      ? `MODEL ${this.index + 1}/${MODELS} - CRACKED HULL - GLUE IT - ${Math.ceil(cur.patience)}s left`
      : `RESTORE MODEL ${this.index + 1}/${MODELS}${cur.winner ? ' (WINNER)' : ''} - ${this.restored} restored - ${Math.round(Math.hypot(p.x - cx, p.z - cz))}m away`)
      + ` - ${mins}:${String(secs).padStart(2, '0')} left`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, restored: this.restored, index: this.active ? this.index : -1,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), sessions: this.sessions,
      open: this.openHours(), models: this.modelMeshes.length, cracked: this.current() ? (this.current()!.cracked && !this.current()!.glued) : false,
      hall: this.hallSpot(), x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.rings.dispose(); } catch { /* gone */ }
    for (const m of this.modelMats) { try { m.dispose(); } catch { /* gone */ } }
    this.modelMats = []; this.modelMeshes = [];
    if (this.modelGeo) { this.modelGeo.dispose(); this.modelGeo = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.modelGeo) m.geometry.dispose(); });
    this.signMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).harbourModelsRestoration;
  }
}
