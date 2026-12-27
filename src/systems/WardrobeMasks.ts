import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { interiorSpots } from '../world/Interiors';

const FALLBACK = { x: -41, z: -41 };
const PRICE = PAY.job;
const FACTOR = 0.6;
const KEY = 'havocbay-mask';
const NEAR = 300;
const OFFER_R = 6;
const CHANGE_R = 1.9; // this close to the changing room E belongs to 'Change clothes' (Wardrobe, 1.5 m)

/**
 * Wardrobe Masks: a mask stand at the fallback spot (-41, -41), plus an offer
 * at the Thread & Tide changing room (resolved via interiorSpots(), the same
 * hook Wardrobe uses; it has no exported position). Buying a mask for
 * PAY.job persists in localStorage and shows a MASKED chip in hud 'tr'.
 * While masked, pending witness heat (Witnesses stores the refunded crime
 * heat in witness.pending and adds pending * 0.8 when a witness calls it
 * in) is scaled by 0.6 once per witness on a 1 Hz check, so a witness
 * call lands at exactly 60% of the usual heat. A second offer removes
 * the mask for free. Pending already discounted stays discounted.
 */
export class WardrobeMasks implements System {
  static anchor = { x: FALLBACK.x, z: FALLBACK.z, r: 90 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private chip: HTMLDivElement | null = null;
  private lastChip = '';
  private masked = false;
  private spot: { x: number; y: number; z: number } | null = null;
  private acc = 0;
  private discounted = 0;
  private disposed = false;
  private blip = { x: FALLBACK.x, z: FALLBACK.z, color: '#ffd23f', size: 8 };
  private maskMat: THREE.MeshStandardMaterial;

  constructor(private game: Game) {
    (game as any).wardrobeMasks = this;
    this.group.name = 'wardrobe-masks';
    this.game.gfx.scene.add(this.group);
    this.maskMat = mats.unique({ color: 0x14161a, roughness: 0.55, metalness: 0.25, emissive: 0xffb13d, emissiveIntensity: 0.25 });
    this.build();
    this.ring = inst.add('ring', { x: FALLBACK.x, y: 0.05, z: FALLBACK.z, scale: 2, color: 0xffd23f, owner: this.group });
    this.chip = document.createElement('div');
    this.chip.style.cssText = 'font:700 13px Rajdhani,sans-serif;letter-spacing:2px;color:#ffd98a;background:rgba(10,10,14,.65);border:1px solid rgba(255,210,63,.55);border-radius:6px;padding:4px 10px;pointer-events:none;display:none';
    try { this.game.hud.region('tr').appendChild(this.chip); } catch { document.body.appendChild(this.chip); }
    this.load();
    this.setChip();
  }

  private build() {
    const x = FALLBACK.x, z = FALLBACK.z;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 2.2, 8), mats.std({ color: 0x3a3f46, roughness: 0.5, metalness: 0.7 }));
    pole.position.set(x, 1.1, z);
    const counter = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.08, 0.7), mats.std({ color: 0x8a5a3a, roughness: 0.8 }));
    counter.position.set(x, 0.95, z);
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, 0.7), mats.std({ color: 0x3a3f46, roughness: 0.5, metalness: 0.7 }));
    post.position.set(x, 1.35, z);
    this.group.add(pole, counter, post);
    for (let i = -1; i <= 1; i++) {
      const mask = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.42, 0.06), this.maskMat);
      mask.position.set(x + i * 0.48, 1.62, z);
      mask.rotation.y = i * 0.35;
      mask.castShadow = false;
      const eyes = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.06, 0.02), mats.basic({ color: 0xffd23f }));
      eyes.position.set(x + i * 0.48, 1.68, z + 0.04);
      eyes.rotation.y = i * 0.35;
      eyes.castShadow = false;
      this.group.add(mask, eyes);
    }
    const sign = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.34, 0.06), mats.unique({ color: 0x111111, emissive: 0xffb13d, emissiveIntensity: 0.9 }));
    sign.position.set(x, 2.32, z);
    sign.castShadow = false;
    this.group.add(sign);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.castShadow = false; m.receiveShadow = false; m.matrixAutoUpdate = false; m.updateMatrix(); } });
  }

  private load() {
    try { const s = JSON.parse(localStorage.getItem(KEY) ?? '{}'); this.masked = s.masked === true; } catch { this.masked = false; }
  }

  private save() {
    try { localStorage.setItem(KEY, JSON.stringify({ masked: this.masked })); } catch { /* private mode */ }
  }

  isMasked() { return this.masked; }

  private setChip() {
    const s = this.masked ? 'MASKED - witness heat at 60%' : '';
    if (s === this.lastChip || !this.chip) return;
    this.lastChip = s;
    this.chip.textContent = s;
    this.chip.style.display = s ? '' : 'none';
  }

  private toggle() {
    if (this.disposed) return;
    if (this.masked) {
      this.masked = false;
      this.save();
      this.setChip();
      this.game.hud.toast('UNMASKED', 'faces are free again');
      return;
    }
    if (this.game.player.cash < PRICE) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PRICE} dollars needed`);
      return;
    }
    this.game.bus.emit('cash', { amount: -PRICE, reason: 'disguise mask' });
    this.masked = true;
    this.save();
    this.setChip();
    this.game.hud.toast('MASKED', `witness heat at 60% - ${PRICE} dollars`);
  }

  private resolveSpot() {
    try {
      const e = interiorSpots().find((s) => /thread/i.test(s.name) && s.changing);
      if (e?.changing) this.spot = { x: e.changing[0], y: e.changing[1], z: e.changing[2] };
    } catch { /* interiors not built yet: fallback stand still works */ }
  }

  /** 1 Hz: discount pending witness heat once per witness while masked. */
  private tick() {
    this.resolveSpot();
    if (!this.masked) return;
    const list = (this.game as any).witnesses?.witnesses;
    if (!Array.isArray(list)) return;
    for (const w of list as any[]) {
      if (!w || typeof w.pending !== 'number' || w.__maskScaled) continue;
      w.pending *= FACTOR;
      w.__maskScaled = true;
      this.discounted++;
    }
  }

  private offerAt(id: string, x: number, y: number, z: number) {
    (this.game as any).interact?.offer({
      id,
      x, y, z, r: OFFER_R, priority: 3,
      label: this.masked ? 'Remove mask - free' : `Buy disguise mask - ${PRICE} dollars`,
      act: () => this.toggle(),
    });
  }

  update(dt: number) {
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.tick(); }
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const nearStand = (cam.x - FALLBACK.x) ** 2 + (cam.z - FALLBACK.z) ** 2 < NEAR * NEAR;
    const nearSpot = this.spot ? (cam.x - this.spot.x) ** 2 + (cam.z - this.spot.z) ** 2 < NEAR * NEAR : false;
    this.group.visible = nearStand;
    if (this.masked) this.maskMat.emissiveIntensity = 0.9 + Math.sin(this.game.time * 4) * 0.35;
    else this.maskMat.emissiveIntensity = 0.25;
    if (!nearStand && !nearSpot) return;
    const p = this.game.player;
    if (p.vehicle || this.game.dead) return;
    if (nearStand && (p.position.x - FALLBACK.x) ** 2 + (p.position.z - FALLBACK.z) ** 2 < OFFER_R * OFFER_R) {
      this.offerAt('wardrobe-mask-stand', FALLBACK.x, 1, FALLBACK.z);
      this.game.frameBlips.push(this.blip);
    }
    const d2 = this.spot && nearSpot ? (p.position.x - this.spot.x) ** 2 + (p.position.z - this.spot.z) ** 2 : 1e9;
    if (this.spot && d2 < OFFER_R * OFFER_R && d2 > CHANGE_R * CHANGE_R) {
      this.offerAt('wardrobe-mask-changing', this.spot.x, this.spot.y + 1, this.spot.z);
    }
  }

  debug() {
    return {
      active: this.masked,
      visible: this.group.visible,
      masked: this.masked,
      spot: this.spot ? { x: this.spot.x, z: this.spot.z } : null,
      discounted: this.discounted,
    };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ring.remove();
    this.chip?.remove();
    this.chip = null;
    delete (this.game as any).wardrobeMasks;
  }
}
