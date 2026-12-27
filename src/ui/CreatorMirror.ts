/**
 * S795 [E2] - Creator Mirror: face, hair and colours at the safehouse.
 * At any safehouse mirror (properties.respawnPoint, falling back to -41,-41)
 * a hold-free offer opens a 2-minute mirror session: 4 blipped look stops in
 * order (model, skin and hair, colours, accessories). Hold to work 1 s to set
 * each stop on a one-ped player-model preview; each pays PAY.petty (favourite
 * stops pay double) and finishing all 4 pays PAY.job and saves the look via
 * Profile under player.look - the same shape CharacterCreator reads - then
 * applies it to the player. A picky mirror (35% per stop) rejects a choice:
 * hold to retry or lose the stop. CharacterCreator is consulted with ?. when
 * present (it only exposes open()/debug(), so saving goes through Profile).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, SKIN_TONES, LOOKS, type Look } from '../entities/CharacterModel';

const FALLBACK = { x: -41, z: -41 };
const NEAR = 300;
const SESSION = 120;
const COUNT = 4;
const RETRY_SECONDS = 15;

const SKIN_HAIR: { skin: number; hair: string | null; hairColor: number }[] = [
  { skin: SKIN_TONES[1], hair: 'Hair_SimpleParted', hairColor: 0x3a2516 },
  { skin: SKIN_TONES[2], hair: 'Hair_Long', hairColor: 0x6a4326 },
  { skin: SKIN_TONES[3], hair: 'Hair_Buns', hairColor: 0x2a1b12 },
  { skin: SKIN_TONES[4], hair: 'Hair_Buzzed', hairColor: 0x15110f },
  { skin: SKIN_TONES[5], hair: null, hairColor: 0x8c5a2b },
  { skin: SKIN_TONES[0], hair: 'Hair_BuzzedFemale', hairColor: 0xd8b66a },
];
const COLOUR_PAIRS: { top: number; bottom: number }[] = [
  { top: 0xcfd2d6, bottom: 0x232d42 }, { top: 0x8a2f2f, bottom: 0x1b1f27 },
  { top: 0x2e6b4a, bottom: 0x2f3b52 }, { top: 0xd9b24a, bottom: 0x232b3a },
  { top: 0x3a3a40, bottom: 0xb9b4a6 }, { top: 0xe07a3a, bottom: 0x141416 },
];
const ACCESSORIES: { hat: Look['hat']; hatColor: number; shades: boolean; jacket: number | null }[] = [
  { hat: null, hatColor: 0x20242b, shades: false, jacket: null },
  { hat: 'cap', hatColor: 0xd9b24a, shades: true, jacket: 0x23262d },
  { hat: 'beanie', hatColor: 0x8a2f2f, shades: false, jacket: 0x2f4a6d },
  { hat: null, hatColor: 0x20242b, shades: true, jacket: 0x2e6b4a },
  { hat: 'cap', hatColor: 0x4aa3b8, shades: false, jacket: null },
];
const STOP_NAMES = ['MODEL', 'SKIN & HAIR', 'COLOURS', 'ACCESSORIES'];
const STOP_OFFSET: [number, number][] = [[0, -2.4], [-2.6, 0], [2.6, 0], [0, 2.4]];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}
function isNum(v: unknown): v is number { return typeof v === 'number' && Number.isFinite(v); }

export class CreatorMirror implements System {
  static anchor = { x: FALLBACK.x, z: FALLBACK.z, r: 60 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private orb!: InstHandle;
  private blip: Blip = { x: FALLBACK.x, z: FALLBACK.z, color: '#ffd98a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private index = 0;
  private timeLeft = 0;
  private setCount = 0;
  private sessions = 0;
  private preview: CharacterModel | null = null;
  private dress: THREE.Mesh | null = null;
  private glow: THREE.Mesh | null = null;
  private mirror = { ...FALLBACK };
  private spotAcc = 0;
  private signMat = mats.unique({ color: 0x20140a, emissive: 0xffd98a, emissiveIntensity: 1, roughness: 0.4 });
  private body: 'man' | 'woman' = 'man';
  private draft: Look = { ...LOOKS.player };
  private picks = [0, 0, 0, 0];
  private favourite = false;
  private pending: number | null = null;
  private rejected = false;
  private retryLeft = 0;
  private anyPicky = false;
  private anyFav = false;
  private creatorOpen = false;

  constructor(private game: Game) {
    (game as any).creatorMirror = this;
    this.group.name = 'creator-mirror';
    game.gfx.scene.add(this.group);
    this.loadDraft();
    this.ring = inst.add('ring', { x: this.mirror.x, y: 0.06, z: this.mirror.z, scale: 2.4, color: 0xffd98a, owner: this.group, visible: false });
    this.orb = inst.add('orb', { x: this.mirror.x, y: 2.4, z: this.mirror.z, scale: 0.18, color: 0xffd98a, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe6b0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('tc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endSession(false, 'You went down mid-session'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'mirror', name: 'CREATOR MIRROR', glyph: 'M', bg: '#7a5a2a',
        rows: () => [
          { t: 'Safehouse Mirror', s: this.active ? `Stop ${this.index + 1}/${COUNT} - ${Math.ceil(this.timeLeft)}s left` : `4 look stops - finish pays ${PAY.job} dollars`, c: '#ffd98a' },
          { t: 'Start mirror session', s: this.active ? 'Session live' : 'Hold to set each look stop', act: () => this.startSession() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private profile() {
    return (this.game as any).profile as { get?: <T>(ns: string, k: string, d: T) => T; set?: (ns: string, k: string, v: unknown) => boolean } | undefined;
  }

  private loadDraft() {
    const saved = this.profile()?.get?.('player', 'look', null) as { body?: unknown; look?: unknown } | null;
    if (saved?.body === 'woman' || saved?.body === 'man') this.body = saved.body;
    const r = saved?.look;
    if (r && typeof r === 'object') {
      const l = r as Record<string, unknown>;
      if (isNum(l.skin)) this.draft.skin = l.skin;
      if (typeof l.hair === 'string' || l.hair === null) this.draft.hair = l.hair;
      if (isNum(l.hairColor)) this.draft.hairColor = l.hairColor;
      if (isNum(l.top)) this.draft.top = l.top;
      if (isNum(l.bottom)) this.draft.bottom = l.bottom;
      if (l.shoes === null || isNum(l.shoes)) this.draft.shoes = l.shoes;
      if (l.sleeves === 'none' || l.sleeves === 'short' || l.sleeves === 'long') this.draft.sleeves = l.sleeves;
      if (l.legs === 'long' || l.legs === 'shorts') this.draft.legs = l.legs;
      if (l.hat === null || l.hat === 'cap' || l.hat === 'beanie') this.draft.hat = l.hat;
      if (isNum(l.hatColor)) this.draft.hatColor = l.hatColor;
      if (typeof l.shades === 'boolean') this.draft.shades = l.shades;
      if (l.jacket === null || isNum(l.jacket)) this.draft.jacket = l.jacket;
    }
  }

  private refreshSpot() {
    try {
      const rp = (this.game as any).properties?.respawnPoint?.() as THREE.Vector3 | null | undefined;
      if (rp && (Math.abs(rp.x - this.mirror.x) > 0.5 || Math.abs(rp.z - this.mirror.z) > 0.5)) {
        this.mirror = { x: rp.x, z: rp.z };
        this.buildDress();
      }
    } catch { /* properties optional: keep fallback */ }
  }

  private buildDress() {
    if (this.dress) {
      this.group.remove(this.dress);
      this.dress.geometry.dispose();
      this.dress = null;
    }
    if (this.glow) { this.group.remove(this.glow); this.glow.geometry.dispose(); this.glow = null; }
    const { x: mx, z: mz } = this.mirror;
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(2.2, 0.12, 0.9), 0x6a4a2a, mx, 0.75, mz);
    part(parts, new THREE.BoxGeometry(0.12, 0.75, 0.12), 0x3a2a18, mx - 1, 0.38, mz);
    part(parts, new THREE.BoxGeometry(0.12, 0.75, 0.12), 0x3a2a18, mx + 1, 0.38, mz);
    part(parts, new THREE.BoxGeometry(1.6, 1.5, 0.08), 0x2a2118, mx, 1.7, mz - 0.35);
    part(parts, new THREE.BoxGeometry(1.4, 1.3, 0.04), 0x9adfff, mx, 1.7, mz - 0.3);
    for (let i = 0; i < 5; i++) part(parts, new THREE.BoxGeometry(0.09, 0.09, 0.09), 0xffd98a, mx - 0.7 + i * 0.35, 2.55, mz - 0.3);
    part(parts, new THREE.BoxGeometry(0.45, 0.55, 0.45), 0x8a2f2f, mx + 1.4, 0.28, mz + 0.3);
    part(parts, new THREE.CylinderGeometry(0.12, 0.16, 0.05, 10), 0xd9b24a, mx - 0.5, 0.85, mz + 0.15);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    this.dress = mesh;
    const glow = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 1.3), this.signMat);
    glow.position.set(mx, 1.7, mz - 0.27); glow.castShadow = false;
    this.group.add(glow);
    this.glow = glow;
  }

  private stopPos(i: number) {
    const [dx, dz] = STOP_OFFSET[i % COUNT];
    return { x: this.mirror.x + dx, z: this.mirror.z + dz };
  }

  private buildPreview() {
    if (this.preview) { try { this.group.remove(this.preview.object); } catch { /* gone */ } }
    const m = new CharacterModel(this.body === 'woman' ? MODELS.woman : MODELS.man);
    m.lodFixed = 0;
    try { m.applyLook({ ...this.draft }); } catch { /* queued until ready */ }
    m.object.position.set(this.mirror.x, 0, this.mirror.z + 0.8);
    m.object.rotation.y = Math.PI;
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.group.add(m.object);
    this.preview = m;
  }

  private startSession() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle || !this.game.started) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - this.mirror.x, p.z - this.mirror.z) > 6) { this.game.hud.toast('CREATOR MIRROR', 'Stand at the safehouse mirror first'); return; }
    const creator = this.game.feature<{ isOpen?: boolean }>('CharacterCreator');
    if (creator?.isOpen) return;
    this.loadDraft();
    this.active = true; this.index = 0; this.setCount = 0; this.timeLeft = SESSION;
    this.anyPicky = false; this.anyFav = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'creator-mirror', text: 'Set 4 look stops at the mirror' });
    this.game.hud.toast('MIRROR SESSION', `4 look stops in ${SESSION / 60} minutes - finish pays ${PAY.job} dollars`);
    this.buildPreview();
    this.showStop();
  }

  private showStop() {
    this.pending = null; this.rejected = false;
    this.favourite = Math.random() < 0.2 || (this.index === COUNT - 1 && !this.anyFav);
    if (this.favourite) this.anyFav = true;
    const pos = this.stopPos(this.index);
    this.blip.x = pos.x; this.blip.z = pos.z;
    this.blip.color = this.favourite ? '#ffd23f' : '#ffd98a'; this.blip.size = 10;
    this.ring.set(pos.x, 0.06, pos.z, 2.2); this.ring.setColor(this.favourite ? 0xffd23f : 0xffd98a); this.ring.setVisible(true);
    this.orb.set(this.mirror.x, 2.6, this.mirror.z + 0.8, 0.18); this.orb.setColor(this.favourite ? 0xffd23f : 0xffd98a); this.orb.setVisible(true);
    if (this.preview) { try { this.preview.play('idle', 0); } catch { /* not ready */ } }
  }

  private applyPending(choice: number) {
    switch (this.index) {
      case 0: this.body = choice % 2 ? 'woman' : 'man'; this.buildPreview(); break;
      case 1: { const s = SKIN_HAIR[choice % SKIN_HAIR.length]; this.draft.skin = s.skin; this.draft.hair = s.hair; this.draft.hairColor = s.hairColor; break; }
      case 2: { const c = COLOUR_PAIRS[choice % COLOUR_PAIRS.length]; this.draft.top = c.top; this.draft.bottom = c.bottom; break; }
      case 3: { const a = ACCESSORIES[choice % ACCESSORIES.length]; this.draft.hat = a.hat; this.draft.hatColor = a.hatColor; this.draft.shades = a.shades; this.draft.jacket = a.jacket; break; }
    }
    if (this.preview && this.index !== 0) { try { this.preview.applyLook({ ...this.draft }); } catch { /* queued */ } }
  }

  private attempt() {
    if (!this.active || this.rejected) return;
    const choice = (this.picks[this.index] + 1) % (this.index === 0 ? 2 : this.index === 1 ? SKIN_HAIR.length : this.index === 2 ? COLOUR_PAIRS.length : ACCESSORIES.length);
    this.pending = choice;
    const picky = Math.random() < 0.35 || (this.index === COUNT - 1 && !this.anyPicky);
    if (picky) {
      this.anyPicky = true; this.rejected = true; this.retryLeft = RETRY_SECONDS;
      this.game.hud.toast('PICKY MIRROR', `${STOP_NAMES[this.index]} rejected - hold to retry, or lose the stop`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      return;
    }
    this.commit(choice);
  }

  private retry() {
    if (!this.active || !this.rejected || this.pending === null) return;
    this.commit(this.pending);
  }

  private commit(choice: number) {
    this.picks[this.index] = choice;
    this.applyPending(choice);
    this.setCount++;
    const pay = this.favourite ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `mirror: ${STOP_NAMES[this.index].toLowerCase()}` });
    this.game.hud.toast(this.favourite ? `FAVOURITE - DOUBLE PAY - ${this.setCount}/${COUNT}` : `LOOK SET - ${this.setCount}/${COUNT}`,
      `${STOP_NAMES[this.index]} locked - +${pay} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.rejected = false; this.pending = null;
    this.advance();
  }

  private loseStop() {
    this.game.hud.toast('STOP LOST', `The mirror kept ${STOP_NAMES[this.index]} - moving on`);
    this.rejected = false; this.pending = null;
    this.advance();
  }

  private advance() {
    this.index++;
    if (this.index >= COUNT) { this.finishSession(); return; }
    this.showStop();
  }

  private finishSession() {
    const saved = { body: this.body, look: { ...this.draft, jacket: this.draft.jacket ?? null } };
    try { this.profile()?.set?.('player', 'look', saved); } catch { /* profile optional */ }
    try { this.game.player.applyLook({ ...this.draft }); } catch { /* model not ready */ }
    this.sessions++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'mirror session complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'creator-mirror', text: `${this.setCount}/${COUNT} look stops set - +${PAY.job} dollars` });
    this.game.hud.toast('LOOK SAVED', `${this.setCount}/${COUNT} stops - +${PAY.job} dollars, new look locked in`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_002.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.endSession(true);
  }

  private endSession(_ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    this.ring.setVisible(false); this.orb.setVisible(false);
    if (this.preview) { try { this.group.remove(this.preview.object); } catch { /* gone */ } this.preview = null; }
    this.setHud('');
    if (!_ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'creator-mirror', text: why });
      this.game.hud.toast('MIRROR SESSION OVER', why);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - this.mirror.x, cam.z - this.mirror.z) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) return;
    this.spotAcc += dt;
    if (this.spotAcc >= 1 && !this.active) { this.spotAcc = 0; this.refreshSpot(); }
    this.signMat.emissiveIntensity = 0.8 + Math.sin(this.game.time * 2.4) * 0.3;
    const p = this.game.player.position;

    if (!this.active) {
      if (!this.dress) this.buildDress();
      const creator = this.game.feature<{ isOpen?: boolean }>('CharacterCreator');
      this.creatorOpen = creator?.isOpen === true;
      if (camNear) {
        this.ring.set(this.mirror.x, 0.06, this.mirror.z, 2.4 + Math.sin(this.game.time * 3) * 0.3);
        this.ring.setColor(0xffd98a); this.ring.setVisible(true);
        this.blip.x = this.mirror.x; this.blip.z = this.mirror.z; this.blip.color = '#ffd98a'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
        this.setHud(`SAFEHOUSE MIRROR - 4 look stops, each ${PAY.petty} dollars (favourite double), finish ${PAY.job} dollars - sessions ${this.sessions}`);
      }
      if (!this.game.dead && !this.game.player.vehicle && !this.creatorOpen && (p.x - this.mirror.x) ** 2 + (p.z - this.mirror.z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'creator-mirror-start', x: this.mirror.x, y: 1, z: this.mirror.z, r: 4, priority: 4,
          label: `Mirror session - 4 look stops, finish pays ${PAY.job} dollars`,
          act: () => this.startSession(),
        });
      }
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endSession(false, 'Out of time - the mirror went dark'); return; }
    if (this.game.dead || this.game.player.vehicle) { this.endSession(false, 'Session interrupted'); return; }
    if (this.rejected) {
      this.retryLeft -= dt;
      if (this.retryLeft <= 0) { this.loseStop(); if (!this.active) return; }
    }
    if (camNear && this.preview) { try { this.preview.update(dt); } catch { /* not ready */ } }
    const pos = this.stopPos(this.index);
    this.game.frameBlips.push(this.blip);
    this.ring.set(pos.x, 0.06, pos.z, 2.2 + Math.sin(this.game.time * 5) * 0.25);
    if (!this.game.dead && !this.game.player.vehicle && (p.x - pos.x) ** 2 + (p.z - pos.z) ** 2 < 12.25) {
      if (this.rejected) {
        (this.game as any).interact?.offer({
          id: 'creator-mirror-retry', x: pos.x, y: 1.2, z: pos.z, r: 3.5, priority: 7, hold: 1,
          label: `Picky mirror - retry ${STOP_NAMES[this.index]} - hold to work - ${Math.ceil(this.retryLeft)}s or lose the stop`,
          act: () => this.retry(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: `creator-mirror-stop-${this.index}`, x: pos.x, y: 1.2, z: pos.z, r: 3.5, priority: 6, hold: 1,
          label: `Set ${STOP_NAMES[this.index]} ${this.index + 1}/${COUNT} - hold to work - +${this.favourite ? PAY.petty * 2 : PAY.petty} dollars${this.favourite ? ' (favourite)' : ''}`,
          act: () => this.attempt(),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.rejected
      ? `MIRROR PICKY - ${STOP_NAMES[this.index]} REJECTED - RETRY IN ${Math.ceil(this.retryLeft)}s - ${mins}:${String(secs).padStart(2, '0')} left`
      : `SET ${STOP_NAMES[this.index]} ${this.index + 1}/${COUNT} - ${this.setCount} set${this.favourite ? ' - FAVOURITE: DOUBLE PAY' : ''} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - pos.x, p.z - pos.z))}m to the stop`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, stop: this.index, set: this.setCount,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), rejected: this.rejected,
      favourite: this.favourite, body: this.body, sessions: this.sessions,
      mirror: { x: this.mirror.x, z: this.mirror.z },
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); this.orb.remove(); } catch { /* already gone */ }
    if (this.preview) { try { this.group.remove(this.preview.object); } catch { /* gone */ } this.preview = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).creatorMirror;
  }
}
