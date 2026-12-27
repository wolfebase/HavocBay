import { markers } from './InstancedMarkers';
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { charge } from '../core/Wallet';
import { City } from '../world/City';
import { offerCompat } from './InteractCompat';

const KEY = 'havocbay-properties-v1';
const TRIGGER_R = 4.5;
const BLIP_R = 150;
const ALL_UPGRADED_BONUS = 500;

interface HouseDef {
  id: string; x: number; z: number; price: number; income: number;
  district: string; name: string;
}

interface House {
  def: HouseDef;
  group: THREE.Group;
  icon: THREE.Mesh;
  ring: THREE.Mesh;
  beaconMat: THREE.MeshBasicMaterial;
  ringMat: THREE.MeshBasicMaterial;
}

/** Safehouse purchase: 6 sidewalk markers, one per district. On foot press B to buy
 *  (or, once owned, to make it your respawn point; press B again at your home to
 *  upgrade it: double income for 2x price). Press X at an owned marker to sell it
 *  back for 60% of what was paid in. Owned houses pay rent income each in-game day
 *  (when the clock wraps past midnight) via the cash bus event. */
export class Properties implements System {
  private houses: House[] = [];
  private owned = new Set<string>();
  private upgraded = new Set<string>();
  private respawnId: string | null = null;
  private hint: HTMLDivElement;
  private titleEl: HTMLDivElement;
  private subEl: HTMLDivElement;
  private banner: HTMLDivElement;
  private bannerTitle: HTMLDivElement;
  private bannerBody: HTMLDivElement;
  private bannerUntil = -1;
  private allUpgradedPaid = false;
  private reEarnPending = false;
  private goldPulseUntil = -1;
  private goldPulsing = false;
  private prevTod: number;
  private wasDead = false;
  private warnUntil = 0;
  private sellArmUntil = 0;
  private sellArmId: string | null = null;

  constructor(private game: Game) {
    (game as any).properties = this;
    this.prevTod = game.gfx.timeOfDay;
    this.load();

    // Sidewalk spots (road centre + 11.2 m = inner sidewalk), verified per-district
    // by districtAt at runtime. Prices / daily income scale with district tier.
    const P = City.PITCH, S = City.ROAD / 2 + 2.2;
    const defs: Array<[string, number, number, number, number]> = [
      ['crown', -S, -S, 2500, 50],        // Crown Heights
      ['neon', 2 * P + S, 2 * P + S, 2000, 40], // Neon Strip
      ['midtown', 2 * P + S, -P + S, 1500, 30],      // Midline
      ['docks', -5 * P + S, -S, 1200, 24],       // Rust Docks
      ['suburbs', 3 * P + S, -2 * P + S, 1000, 20],  // Palm Flats
      ['beach', -P + S, 4 * P - S, 1800, 36],        // Sunset Shore
    ];
    const iconGeo = new THREE.BoxGeometry(1.1, 0.9, 1.1);
    const postGeo = new THREE.CylinderGeometry(0.07, 0.07, 0.9, 6);
    for (const [id, x, z, price, income] of defs) {
      const district = game.city.districtAt(x, z).name;
      const def: HouseDef = { id, x, z, price, income, district, name: `${district} Safehouse` };
      const group = new THREE.Group();
      const pad = new THREE.Mesh(
        new THREE.CircleGeometry(TRIGGER_R, 28),
        mats.basic({color: 0xffd25a, transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false }),
      );
      pad.rotation.x = -Math.PI / 2; pad.position.y = 0.06;
      const ringMat = mats.uniqueBasic({color: 0xffd25a, transparent: true, opacity: 0.9, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
      const ring = new THREE.Mesh(new THREE.RingGeometry(TRIGGER_R - 0.3, TRIGGER_R, 36), ringMat);
      ring.rotation.x = -Math.PI / 2; ring.position.y = 0.08;
      const icon = new THREE.Mesh(iconGeo, mats.unique({color: 0xffd25a, emissive: 0xffd25a, emissiveIntensity: 1.6, roughness: 0.4 }));
      icon.position.y = 1.5;
      const post = new THREE.Mesh(postGeo, mats.std({color: 0x555a63, roughness: 0.8 }));
      post.position.y = 0.45;
      const beaconMat = mats.uniqueBasic({color: 0xffd25a, transparent: true, opacity: 0.15, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
      const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 5, 12, 1, true), beaconMat);
      beacon.position.y = 2.5;
      group.add(pad, ring, icon, post, beacon);
      group.position.set(x, 0.18, z);
      game.gfx.scene.add(group);
      { const mk = markers(game); mk.adopt(pad); mk.adopt(ring); mk.adopt(icon); mk.adopt(post); mk.adopt(beacon); }
      this.houses.push({ def, group, icon, ring, beaconMat, ringMat });
      this.refresh(this.houses[this.houses.length - 1]);
    }
    // Prune persisted ids that no longer exist.
    const ids = new Set(this.houses.map((h) => h.def.id));
    for (const id of [...this.owned]) if (!ids.has(id)) this.owned.delete(id);
    for (const id of [...this.upgraded]) if (!this.owned.has(id)) this.upgraded.delete(id);
    if (this.respawnId && !this.owned.has(this.respawnId)) this.respawnId = null;
    if (this.owned.size && !this.respawnId) this.respawnId = [...this.owned][0];
    // A set already fully upgraded on load counts as consumed; only a later
    // upgrade that completes a fresh set pays again.
    this.allUpgradedPaid = this.allOwnedUpgraded();
    if (this.allOwnedUpgraded()) this.reEarnPending = false;
    if (this.owned.size) this.persist();

    this.hint = document.createElement('div');
    this.hint.id = 'property-hint';
    this.titleEl = document.createElement('div');
    this.titleEl.id = 'property-title';
    this.subEl = document.createElement('div');
    this.subEl.id = 'property-sub';
    this.hint.append(this.titleEl, this.subEl);
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    const style = document.createElement('style');
    style.textContent = `
      #property-hint { position:absolute; left:50%; bottom:96px; transform:translateX(-50%); pointer-events:none; opacity:0; transition:opacity .2s; text-align:center; }
      #property-hint.on { opacity:1; }
      #property-title { font-family:'Bebas Neue'; font-size:24px; letter-spacing:3px; color:#ffd25a; text-shadow:0 2px 8px rgba(0,0,0,.9), 0 0 14px rgba(255,210,90,.7); }
      #property-sub { font-family:'Bebas Neue'; font-size:16px; letter-spacing:2px; color:#fff2c4; text-shadow:0 2px 6px rgba(0,0,0,.9); }`;
    document.head.appendChild(style);
    this.banner = document.createElement('div');
    this.banner.id = 'property-all-banner';
    this.bannerTitle = document.createElement('div');
    this.bannerTitle.id = 'property-all-title';
    this.bannerBody = document.createElement('div');
    this.bannerBody.id = 'property-all-body';
    this.banner.append(this.bannerTitle, this.bannerBody);
    (document.getElementById('ui') ?? document.body).appendChild(this.banner);
    const bannerStyle = document.createElement('style');
    bannerStyle.textContent = `
      #property-all-banner { position:absolute; left:50%; top:110px; transform:translateX(-50%); min-width:340px; text-align:center;
        background:rgba(28,20,4,.88); border:1px solid rgba(255,210,90,.95); border-radius:10px; padding:10px 20px 12px;
        pointer-events:none; opacity:0; transition:opacity .2s; box-shadow:0 0 30px rgba(255,210,90,.35), 0 4px 24px rgba(0,0,0,.55); }
      #property-all-banner.on { opacity:1; }
      #property-all-title { font-family:'Bebas Neue'; font-size:32px; letter-spacing:6px; color:#ffd25a; text-shadow:0 0 16px rgba(255,210,90,.85), 0 2px 8px rgba(0,0,0,.9); }
      #property-all-body { font-family:'Bebas Neue'; font-size:20px; letter-spacing:2px; color:#fff; text-shadow:0 2px 6px rgba(0,0,0,.9); }`;
    document.head.appendChild(bannerStyle);
  }

  private load() {
    try {
      const d = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { owned?: unknown; respawn?: unknown; upgrades?: unknown; allUpgraded?: unknown; reEarn?: unknown } | null;
      if (!d || typeof d !== 'object') return;
      if (Array.isArray(d.owned)) for (const id of d.owned) if (typeof id === 'string') this.owned.add(id);
      if (Array.isArray(d.upgrades)) for (const id of d.upgrades) if (typeof id === 'string' && this.owned.has(id)) this.upgraded.add(id);
      if (typeof d.respawn === 'string') this.respawnId = d.respawn;
      this.allUpgradedPaid = d.allUpgraded === true;
      this.reEarnPending = d.reEarn === true;
    } catch { /* storage unavailable: start unowned */ }
    if (this.respawnId && !this.owned.has(this.respawnId)) this.respawnId = null;
    if (this.owned.size && !this.respawnId) this.respawnId = [...this.owned][0];
  }

  private persist() {
    try { localStorage.setItem(KEY, JSON.stringify({ owned: [...this.owned], respawn: this.respawnId, upgrades: [...this.upgraded], allUpgraded: this.allUpgradedPaid, reEarn: this.reEarnPending })); } catch { /* keep playing */ }
  }

  private allOwnedUpgraded(): boolean {
    if (!this.owned.size) return false;
    for (const id of this.owned) if (!this.upgraded.has(id)) return false;
    return true;
  }

  private showAllUpgradedBanner() {
    this.bannerTitle.textContent = 'EMPIRE UPGRADED';
    this.bannerBody.textContent = `${this.owned.size}/${this.owned.size} SAFEHOUSES UPGRADED · +$${ALL_UPGRADED_BONUS.toLocaleString()}`;
    this.banner.classList.add('on');
    this.bannerUntil = this.game.time + 3.5;
  }

  /** L333: base price per owned house plus the 2x-price upgrade cost if upgraded. */
  private investedTotal(): number {
    let total = 0;
    for (const h of this.houses) if (this.owned.has(h.def.id)) total += h.def.price + (this.isUpgraded(h) ? this.upgradeCost(h) : 0);
    return total;
  }

  private showEmpireCompleteBanner() {
    this.bannerTitle.textContent = 'EMPIRE COMPLETE';
    this.bannerBody.textContent = `6/6 SAFEHOUSES · INVESTED $${this.investedTotal().toLocaleString()}`;
    this.banner.classList.add('on');
    this.bannerUntil = this.game.time + 3.5;
  }

  private isUpgraded(h: House): boolean { return this.upgraded.has(h.def.id); }
  private incomeFor(h: House): number { return this.isUpgraded(h) ? h.def.income * 2 : h.def.income; }
  private upgradeCost(h: House): number { return h.def.price * 2; }
  private sellValue(h: House): number { return Math.round((h.def.price + (this.isUpgraded(h) ? this.upgradeCost(h) : 0)) * 0.6); }

  private refresh(h: House) {
    const own = this.owned.has(h.def.id);
    const col = this.isUpgraded(h) ? 0xb366ff : own ? 0x2ee6a0 : 0xffd25a;
    h.beaconMat.color.setHex(col);
    h.beaconMat.opacity = 0.15;
    h.ringMat.color.setHex(col);
    h.ringMat.opacity = 0.9;
    (h.icon.material as THREE.MeshStandardMaterial).color.setHex(col);
    (h.icon.material as THREE.MeshStandardMaterial).emissive.setHex(col);
  }

  private clearSellArm() { this.sellArmUntil = 0; this.sellArmId = null; }
  private isSellArmed(h: House): boolean { return this.sellArmId === h.def.id && this.game.time < this.sellArmUntil; }

  private warn(big: string, small: string) {
    if (this.game.time < this.warnUntil) return;
    this.warnUntil = this.game.time + 2;
    this.game.bus.emit('toast', { big, small });
  }

  private buy(h: House) {
    const g = this.game;
    if (g.player.cash < h.def.price) { this.warn('NOT ENOUGH CASH', `${h.def.name} costs $${h.def.price.toLocaleString()}`); return; }
    if (!charge(g, h.def.price, 'safehouse')) return;
    this.owned.add(h.def.id);
    // Buying a fresh (un-upgraded) house after the empire bonus was already
    // earned clears the paid flag and starts a re-earn chase for this set.
    if (this.allUpgradedPaid) this.reEarnPending = true;
    this.allUpgradedPaid = false;
    if (!this.respawnId) this.respawnId = h.def.id;
    this.persist();
    this.refresh(h);
    g.shake = Math.max(g.shake, 0.02);
    (g as any).fx?.emit?.('sparks', new THREE.Vector3(h.def.x, 1.2, h.def.z), { count: 16, intensity: 1 });
    (g as any).floaters?.spawn?.(`BUY -$${h.def.price.toLocaleString()}`, new THREE.Vector3(h.def.x, 2.2, h.def.z), '#ffd25a', 1.3);
    if (this.owned.size === this.houses.length) {
      g.bus.emit('toast', { big: 'EMPIRE COMPLETE', small: `6/6 SAFEHOUSES · INVESTED $${this.investedTotal().toLocaleString()} · +$${h.def.income}/day` });
      this.showEmpireCompleteBanner();
    } else {
      g.bus.emit('toast', { big: 'SAFEHOUSE PURCHASED', small: `${h.def.name} · -$${h.def.price.toLocaleString()} · +$${h.def.income}/day` });
    }
    g.bus.emit('mission', { kind: 'pass', id: 'property', text: h.def.name });
  }

  private upgrade(h: House) {
    const g = this.game;
    const cost = this.upgradeCost(h);
    if (g.player.cash < cost) { this.warn('NOT ENOUGH CASH', `Upgrade costs $${cost.toLocaleString()}`); return; }
    if (!charge(g, cost, 'safehouse upgrade')) return;
    this.upgraded.add(h.def.id);
    this.persist();
    this.refresh(h);
    g.shake = Math.max(g.shake, 0.02);
    const pos = new THREE.Vector3(h.def.x, 1.2, h.def.z);
    (g as any).fx?.emit?.('sparks', pos, { count: 28, intensity: 1.3, color: 0xb366ff });
    (g as any).floaters?.spawn?.(`UPGRADED +$${this.incomeFor(h).toLocaleString()}/DAY`, new THREE.Vector3(h.def.x, 2.2, h.def.z), '#b366ff', 1.4);
    g.bus.emit('toast', { big: 'SAFEHOUSE UPGRADED', small: `${h.def.name} · -$${cost.toLocaleString()} · +$${this.incomeFor(h)}/day` });
    g.bus.emit('mission', { kind: 'pass', id: 'property', text: `${h.def.name} upgraded` });
    if (!this.allUpgradedPaid && this.allOwnedUpgraded()) {
      this.allUpgradedPaid = true;
      this.reEarnPending = false;
      this.persist();
      (g as any).fx?.emit?.('sparks', pos, { count: 36, intensity: 1.6, color: 0xffd25a });
      (g as any).floaters?.spawn?.(`EMPIRE UPGRADED +$${ALL_UPGRADED_BONUS.toLocaleString()}`, pos.clone().setY(3.2), '#ffd25a', 1.8);
      g.bus.emit('cash', { amount: ALL_UPGRADED_BONUS, reason: 'all safehouses upgraded' });
      g.bus.emit('mission', { kind: 'pass', id: 'property', text: 'All safehouses upgraded' });
      g.shake = Math.max(g.shake, 0.05);
      this.goldPulseUntil = g.time + 5;
      this.showAllUpgradedBanner();
    }
  }

  private sell(h: House) {
    if (!this.owned.has(h.def.id)) return;
    const g = this.game;
    const value = this.sellValue(h);
    const invested = h.def.price + (this.isUpgraded(h) ? this.upgradeCost(h) : 0);
    const wasHome = this.respawnId === h.def.id;
    this.owned.delete(h.def.id);
    this.upgraded.delete(h.def.id);
    if (wasHome) this.respawnId = this.owned.size ? [...this.owned][0] : null;
    if (!this.allOwnedUpgraded()) this.allUpgradedPaid = false;
    else this.reEarnPending = false;
    this.persist();
    this.refresh(h);
    g.shake = Math.max(g.shake, 0.02);
    (g as any).fx?.emit?.('sparks', new THREE.Vector3(h.def.x, 1.2, h.def.z), { count: 16, intensity: 1 });
    (g as any).floaters?.spawn?.(`SOLD +$${value.toLocaleString()}`, new THREE.Vector3(h.def.x, 1.2, h.def.z), '#8dff9a', 1.3);
    g.bus.emit('cash', { amount: value, reason: `safehouse sale: ${h.def.id}` });
    const fallback = wasHome && this.respawnId
      ? this.houses.find((x) => x.def.id === this.respawnId)?.def.name
      : null;
    const small = fallback
      ? `+$${value.toLocaleString()} (60% of $${invested.toLocaleString()} paid in) · respawn moved to ${fallback}`
      : wasHome
        ? `+$${value.toLocaleString()} (60% of $${invested.toLocaleString()} paid in) · respawn cleared`
        : `+$${value.toLocaleString()} (60% of $${invested.toLocaleString()} paid in)`;
    g.bus.emit('toast', { big: 'SAFEHOUSE SOLD', small });
  }

  private setRespawn(h: House) {
    this.respawnId = h.def.id;
    this.persist();
    (this.game as any).fx?.emit?.('sparks', new THREE.Vector3(h.def.x, 1.2, h.def.z), { count: 10, intensity: 0.8 });
    this.game.bus.emit('toast', { big: 'RESPAWN SET', small: h.def.name });
  }

  /** World position of the chosen respawn safehouse, if any (for future lanes). */
  respawnPoint(): THREE.Vector3 | null {
    const h = this.houses.find((x) => x.def.id === this.respawnId);
    return h ? new THREE.Vector3(h.def.x, 0.25, h.def.z) : null;
  }

  update(dt: number) {
    const g = this.game;
    if (this.bannerUntil > 0 && g.time > this.bannerUntil) { this.banner.classList.remove('on'); this.bannerUntil = -1; }

    // Rent: pay once per in-game day, when timeOfDay wraps past midnight.
    const tod = g.gfx.timeOfDay;
    if (tod < this.prevTod - 12 && this.owned.size) {
      let total = 0;
      for (const h of this.houses) if (this.owned.has(h.def.id)) total += this.incomeFor(h);
      if (total > 0) {
        g.bus.emit('cash', { amount: total, reason: 'safehouse rent' });
        g.bus.emit('toast', { big: 'SAFEHOUSE INCOME', small: `+$${total.toLocaleString()} rent · ${this.owned.size} ${this.owned.size === 1 ? 'property' : 'properties'}` });
      }
    }
    this.prevTod = tod;

    // Lifecycle respawned the player: move them home instead of the hospital.
    if (this.wasDead && !g.dead) {
      const home = this.respawnPoint();
      if (home && !g.player.vehicle) {
        g.player.teleport(home);
        g.hud.toast('HOME SWEET HOME', this.houses.find((h) => h.def.x === home.x && h.def.z === home.z)?.def.name ?? '');
      }
    }
    this.wasDead = g.dead;

    const goldPulse = g.time < this.goldPulseUntil;
    if (!goldPulse && this.goldPulsing) {
      this.goldPulsing = false;
      for (const h of this.houses) this.refresh(h);
    }
    for (const h of this.houses) {
      const dx = g.player.position.x - h.def.x, dz = g.player.position.z - h.def.z;
      if (dx * dx + dz * dz < BLIP_R * BLIP_R) g.frameBlips.push({ x: h.def.x, z: h.def.z, color: this.isUpgraded(h) ? '#b366ff' : this.owned.has(h.def.id) ? '#2ee6a0' : '#ffd25a' });
      h.icon.rotation.y += dt * 1.8;
      h.icon.position.y = 1.5 + Math.sin(g.time * 2.2 + h.def.x) * 0.14;
      const pulse = 1 + Math.sin(g.time * 3 + h.def.z) * 0.06;
      h.ring.scale.set(pulse, pulse, 1);
      if (goldPulse && this.owned.has(h.def.id)) {
        this.goldPulsing = true;
        const swell = 0.5 + 0.5 * Math.sin(g.time * 6 + h.def.z * 0.1);
        h.beaconMat.color.setHex(0xffd25a);
        h.beaconMat.opacity = 0.15 + 0.35 * swell;
        h.ringMat.color.setHex(0xffd25a);
        h.ringMat.opacity = 0.45 + 0.5 * swell;
      }
    }

    if (!g.started || g.dead || (g as any).photoMode?.active || (g as any).pauseMenu?.isOpen) { this.hint.classList.remove('on'); return; }
    if (g.player.vehicle) { this.hint.classList.remove('on'); return; }

    let near: House | null = null;
    for (const h of this.houses) {
      const dx = g.player.position.x - h.def.x, dz = g.player.position.z - h.def.z;
      if (dx * dx + dz * dz < TRIGGER_R * TRIGGER_R) { near = h; break; }
    }
    if (!near) { this.clearSellArm(); this.hint.classList.remove('on'); return; }
    const own = this.owned.has(near.def.id);
    if (!own) {
      offerCompat(g, { id: 'property-buy-' + near.def.id, x: near.def.x, y: 1, z: near.def.z, r: TRIGGER_R, label: `Buy ${near.def.name} — $${near.def.price.toLocaleString()}`, act: () => this.buy(near) });
    } else if (!this.isUpgraded(near) || this.respawnId !== near.def.id) {
      offerCompat(g, { id: 'property-' + near.def.id, x: near.def.x, y: 1, z: near.def.z, r: TRIGGER_R, label: this.respawnId === near.def.id ? 'Upgrade house' : 'Set respawn here', act: () => { this.clearSellArm(); if (this.respawnId === near.def.id && !this.isUpgraded(near)) this.upgrade(near); else if (this.respawnId !== near.def.id) this.setRespawn(near); } });
    }
    if (own) {
      const isHome = this.respawnId === near.def.id;
      const upg = this.isUpgraded(near);
      const income = this.incomeFor(near);
      const sellValue = this.sellValue(near).toLocaleString();
      const armed = this.isSellArmed(near);
      if (!armed && this.sellArmId) this.clearSellArm();
      this.titleEl.textContent = `${near.def.name.toUpperCase()} · OWNED${upg ? ' · UPGRADED' : ''}`;
      this.subEl.textContent = armed
        ? `SELL? X AGAIN · $${sellValue} · ${Math.ceil(this.sellArmUntil - g.time)}s`
        : isHome
          ? upg
            ? `RESPAWN HERE · +$${income}/DAY (MAX) · X — SELL FOR $${sellValue}`
            : `B — UPGRADE +$${income}/DAY → +$${income * 2}/DAY ($${this.upgradeCost(near).toLocaleString()}) · X — SELL FOR $${sellValue}`
          : `B — SET RESPAWN HERE · +$${income}/DAY · X — SELL FOR $${sellValue}`;
      // L738: re-earn chase — any still-un-upgraded house (the newly bought one
      // in particular) advertises the empire bonus until the set is fully upgraded again.
      if (!upg && this.reEarnPending) this.subEl.textContent += ' · UPGRADE ALL FOR EMPIRE BONUS';
      if (g.input.pressed('KeyB')) {
        this.clearSellArm();
        if (isHome && !upg) this.upgrade(near);
        else if (!isHome) this.setRespawn(near);
      } else if (g.input.pressed('KeyX')) {
        if (armed) { this.clearSellArm(); this.sell(near); }
        else { this.sellArmId = near.def.id; this.sellArmUntil = g.time + 3; }
      }
    } else {
      this.titleEl.textContent = `BUY ${near.def.name.toUpperCase()}?`;
      this.subEl.textContent = `B — $${near.def.price.toLocaleString()} · +$${near.def.income}/DAY · YOU HAVE $${Math.max(0, Math.round(g.player.cash)).toLocaleString()}`;
      if (g.input.pressed('KeyB')) this.buy(near);
    }
    this.hint.classList.add('on');
  }
}
