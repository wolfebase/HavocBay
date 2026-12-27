/**
 * S618 - Premium Speakers: the mod shop sells sound.
 *
 * Drive (slowly) into a Bayside Customs shop and fit Premium Speakers for
 * PAY.job, per vehicle kind (persisted in localStorage 'havocbay-speakers').
 * While driving a fitted car, RadioDial's music uses the 'full' voicing at
 * level 1.15 instead of the muffled cabin 'car' voicing, and a glow disc
 * under the car thumps every 0.47 s while music plays. ModShop exposes no
 * public speaker/underglow hook, so the pulse is a SharedInst disc (and a
 * best-effort hook probe for future ModShop setters).
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import type { MusicBus } from '../audio/MusicBus';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const STORE_KEY = 'havocbay-speakers';
// Fallback copy of ModShop's SHOP_SPOTS, used only if game.modShop has not
// published its (private) shops list yet.
const FALLBACK_SHOPS: { x: number; z: number }[] = [
  { x: -246, z: 164 },
  { x: 328, z: -246 },
];
const BUY_RANGE2 = 8 * 8;
const BOOST_LEVEL = 1.15;
const BEAT_PERIOD = 0.47;
const NEAR_CAM2 = 300 * 300;

export class PremiumSpeakers implements System {
  private group = new THREE.Group();
  private glow: InstHandle;
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private fitted = new Set<string>();
  private disposed = false;
  private acc = 0;          // 1 Hz voicing refresh
  private beatT = 0;        // time since last beat
  private beat = 0;         // 1 on the beat, decaying
  private boosted = false;  // we raised music.level / set 'full' last cycle
  private currentKind = '';
  private wasFittedDrive = false;

  constructor(private game: Game) {
    (game as any).premiumSpeakers = this;
    this.group.name = 'premium-speakers';
    this.game.gfx.scene.add(this.group);
    this.load();
    this.glow = inst.add('disc', { x: 0, y: 0.12, z: 0, scale: 2, color: 0x22d3ee, owner: this.group, visible: false });
    this.ring = inst.add('ring', { x: 0, y: 0.12, z: 0, scale: 3, color: 0x22d3ee, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#7ff3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;letter-spacing:2px;text-transform:uppercase';
    this.hud.style.display = 'none';
    try { game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
  }

  // ---------------- persistence (R13) ----------------
  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}');
      if (s && typeof s.byKind === 'object' && s.byKind) {
        for (const [k, v] of Object.entries(s.byKind)) if (v) this.fitted.add(k);
      }
    } catch { /* first run / private mode */ }
  }
  private save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ byKind: Object.fromEntries([...this.fitted].map((k) => [k, true])) })); } catch { /* private mode */ }
  }

  private music(): MusicBus | undefined { return (this.game as any).music as MusicBus | undefined; }
  private isStream(): boolean { return !!(this.game as any).audio?.eng?.stream; }

  /** Shop positions read from ModShop (private `shops`), with a fallback. */
  private shops(): { x: number; z: number }[] {
    const ms: any = (this.game as any).modShop;
    const list = ms?.shops ?? ms?.shopSpots;
    if (Array.isArray(list) && list.length) return list.filter((s: any) => typeof s?.x === 'number' && typeof s?.z === 'number');
    return FALLBACK_SHOPS;
  }

  private isFitted(v: Vehicle | null): boolean {
    if (!v) return false;
    return this.fitted.has(v.kind) || v.userData.premiumSpeakers === true;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private buy(v: Vehicle) {
    if (this.disposed || v.destroyed || this.game.player.vehicle !== v) return;
    if (this.isFitted(v)) { this.game.hud.toast('ALREADY FITTED', 'Premium speakers are in this car'); return; }
    if (this.game.player.cash < PAY.job) { this.game.hud.toast('SHORT ON CASH', `${PAY.job} dollars needed`); return; }
    this.game.bus.emit('cash', { amount: -PAY.job, reason: 'premium speakers' });
    this.fitted.add(v.kind);
    this.save();
    v.userData.premiumSpeakers = true;
    this.tryModShopHook(v);
    this.game.hud.toast('PREMIUM SPEAKERS FITTED', `Full sound in your ${v.spec.name} - drive off and listen`);
    this.game.shake = Math.max(this.game.shake, 0.02);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: v.position });
  }

  /** Best-effort: ModShop currently has no speaker hook; probe anyway. */
  private tryModShopHook(v: Vehicle) {
    const ms: any = (this.game as any).modShop;
    if (!ms) return;
    for (const name of ['fitSpeakers', 'setSpeakers', 'applySpeakers', 'setPremiumSpeakers']) {
      if (typeof ms[name] === 'function') { try { ms[name](v, true); } catch { /* no hook */ } break; }
    }
  }

  /** Restore voicing / level after leaving a fitted car (hint: 'car' back). */
  private releaseBoost() {
    if (!this.boosted) return;
    this.boosted = false;
    const m = this.music();
    if (!m) return;
    if (m.level === BOOST_LEVEL) m.level = 1;
    if (!m.playing) return;
    if (this.game.player.vehicle) m.setVoicing('car');
    else m.setVoicing('full');
  }

  /** 1 Hz: keep a fitted car's radio full and loud; hand back when leaving. */
  private refreshBoost() {
    const pv = this.game.player.vehicle;
    const fittedDrive = !!pv && !pv.destroyed && pv.driver === 'player' && this.isFitted(pv);
    if (!fittedDrive || this.isStream()) {
      if (this.wasFittedDrive || this.boosted) this.releaseBoost();
      this.wasFittedDrive = false;
      return;
    }
    this.wasFittedDrive = true;
    const m = this.music();
    if (!m?.available || !m.playing) return;
    m.setVoicing('full');
    m.level = BOOST_LEVEL;
    this.boosted = true;
  }

  update(dt: number) {
    if (this.disposed) return;
    const p = this.game.player;
    const pv = p.vehicle;
    this.currentKind = pv?.kind ?? '';
    const fittedDrive = !!pv && !pv.destroyed && pv.driver === 'player' && this.isFitted(pv);

    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.refreshBoost(); }
    // Immediate hand-back the frame the player exits / switches cars.
    if (this.wasFittedDrive && !fittedDrive) this.releaseBoost();

    const m = this.music();
    const musicOn = !!m?.available && m.playing && !this.isStream();
    const cam = this.game.gfx.camera.position;
    const nearCam = fittedDrive && pv && (cam.x - pv.position.x) ** 2 + (cam.z - pv.position.z) ** 2 < NEAR_CAM2;

    // Beat glow: thump every 0.47 s while music plays in a fitted car.
    if (fittedDrive && pv && musicOn && nearCam) {
      this.beatT += dt;
      if (this.beatT >= BEAT_PERIOD) { this.beatT -= BEAT_PERIOD; this.beat = 1; }
      this.beat = Math.max(0, this.beat - dt * 5);
      const s = 2.2 + this.beat * 1.6;
      const yaw = -pv.yaw;
      this.glow.set(pv.position.x, pv.position.y + 0.12, pv.position.z, s, yaw);
      this.ring.set(pv.position.x, pv.position.y + 0.12, pv.position.z, 3 + this.beat * 2.2, yaw);
      this.glow.setVisible(true);
      this.ring.setVisible(true);
    } else {
      this.beat = 0; this.beatT = 0;
      this.glow.setVisible(false);
      this.ring.setVisible(false);
    }

    this.setHud(fittedDrive && musicOn ? 'PREMIUM SPEAKERS - FULL SOUND' : '');

    // Buy offer at Bayside Customs (R4, vehicleOk, within 8 m of a shop).
    if (!pv || pv.driver !== 'player' || pv.destroyed || this.game.dead) return;
    const interact = (this.game as any).interact;
    if (!interact) return;
    const shopList = this.shops();
    for (let i = 0; i < shopList.length; i++) {
      const shop = shopList[i];
      const dx = pv.position.x - shop.x, dz = pv.position.z - shop.z;
      if (dx * dx + dz * dz >= BUY_RANGE2) continue;
      const fitted = this.isFitted(pv);
      interact.offer({
        id: 'premium-speakers-' + i, x: shop.x, y: 0.18, z: shop.z, r: 8, vehicleOk: true, priority: 4,
        label: fitted ? `Premium speakers fitted - ${pv.spec.name}` : `Fit Premium speakers - ${PAY.job} dollars`,
        act: () => this.buy(pv),
      });
      break;
    }
  }

  busy(): boolean { return this.wasFittedDrive || this.boosted; }

  debug() {
    const pv = this.game.player.vehicle;
    return {
      active: this.wasFittedDrive || this.boosted,
      visible: this.glow.visible,
      fitted: !!pv && this.isFitted(pv),
      kind: this.currentKind,
    };
  }

  dispose() {
    this.disposed = true;
    this.releaseBoost();
    this.glow.remove();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).premiumSpeakers;
  }
}
