/**
 * S1233 Street Finder App - find it, bring it home, get paid.
 * At (41, 11.5) on the sidewalk south of the z=0 road, 08:00-22:00, a phone-app row or an on-foot offer starts a
 * 4-minute find: pick up 4 lost items in order (hold 1.5 s each, PAY.petty
 * each, double for an item found in under 40 s), then return them to the
 * blipped owner ped before their patience runs out (60 s; giving up costs
 * 10 s of find time). Finishing pays PAY.big. One inst batch for the items,
 * one local owner ped (seeded from game.pedestrians when present), one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 41, CZ = 11.5; // sidewalk: 11.5 m south of the z=0 road
const NEAR = 300;
const FIND_SECONDS = 240;
const ITEMS = 4;
const HOLD_SECONDS = 1.5;
const FAST_SECONDS = 40;
const PATIENCE_SECONDS = 60;
const GIVEUP_COST = 10;
const ITEM_COLORS = [0xffd23f, 0x3ad8ff, 0xff7ad9, 0x9dff57];

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class StreetFinderApp implements System {
  static anchor = { x: CX, z: CZ, r: 120 }; // CZ is the sidewalk kiosk (11.5 m off the z=0 road)
  private group = new THREE.Group();
  private ring!: InstHandle;
  private items!: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: 'items' | 'return' = 'items';
  private index = 0;
  private timeLeft = 0;
  private itemT = 0;
  private patience = PATIENCE_SECONDS;
  private finds = 0;
  private itemX: number[] = [];
  private itemZ: number[] = [];
  private itemShown = -1;
  private owner: CharacterModel | null = null;
  private ownerX = CX + 8;
  private ownerZ = CZ + 8;
  private signMat = mats.unique({ color: 0x14141c, emissive: 0x3ad8ff, emissiveIntensity: 0.7, roughness: 0.4 });

  constructor(private game: Game) {
    (game as any).streetFinderApp = this;
    this.group.name = 'street-finder';
    game.gfx.scene.add(this.group);
    this.buildKiosk();
    this.items = inst.batch('sphere', ITEMS, {
      owner: this.group,
      base: new THREE.Matrix4().makeScale(0.35, 0.35, 0.35),
    });
    this.items.visible = false;
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0x3ad8ff, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8f0ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endFind(false, 'You went down mid-find'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'street-finder', name: 'STREET FINDER', glyph: 'S', bg: '#0e7c8a',
        rows: () => [
          { t: 'Street Finder', s: this.active ? `${this.phase === 'items' ? `Item ${this.index + 1}/${ITEMS}` : 'Return it to the owner'} - ${Math.ceil(this.timeLeft)}s left` : '08:00-22:00, 4 lost items, finish pays big', c: '#3ad8ff' },
          { t: 'Start a find', s: this.active ? 'Find live' : `Finish pays ${PAY.big} dollars`, act: () => this.startFind() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildKiosk() {
    const parts: THREE.BufferGeometry[] = [];
    const part = (g: THREE.BufferGeometry, x: number, y: number, z: number) => { g.translate(x, y, z); parts.push(g.toNonIndexed()); };
    part(new THREE.BoxGeometry(9, 0.25, 6), CX, 0.12, CZ);
    for (const dx of [-4, 4]) part(new THREE.BoxGeometry(0.25, 3.4, 0.25), CX + dx, 1.7, CZ - 2.2);
    part(new THREE.BoxGeometry(9.4, 0.3, 0.3), CX, 3.5, CZ - 2.2);
    part(new THREE.BoxGeometry(1.2, 1.2, 1.2), CX - 5.4, 0.6, CZ + 1.5);
    part(new THREE.CylinderGeometry(0.5, 0.5, 0.9, 12), CX + 5.2, 0.45, CZ + 1.8);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x0e7c8a, roughness: 0.75 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sign = new THREE.Mesh(new THREE.BoxGeometry(8.6, 1.2, 0.12), this.signMat);
    sign.position.set(CX, 3.0, CZ - 2.2); sign.castShadow = false;
    this.group.add(sign);
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 22; }

  private startFind() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('STREET FINDER', 'Go to the blue kiosk first'); return; }
    if (!this.openHours()) { this.game.hud.toast('STREET FINDER CLOSED', 'Open 08:00-22:00'); return; }
    // Scatter 4 lost items in a ring around the kiosk, shuffled order.
    this.itemX = []; this.itemZ = [];
    const order = [0, 1, 2, 3].sort(() => Math.random() - 0.5);
    for (let i = 0; i < ITEMS; i++) {
      const ang = (order[i] / ITEMS) * Math.PI * 2 + 0.7 + Math.random() * 0.4;
      const rad = 24 + Math.random() * 18;
      this.itemX.push(CX + Math.cos(ang) * rad);
      this.itemZ.push(CZ + Math.sin(ang) * rad);
      _m.makeTranslation(this.itemX[i], 0.45, this.itemZ[i]);
      this.items.setMatrixAt(i, _m);
      this.items.setColorAt(i, _c.setHex(ITEM_COLORS[i % ITEM_COLORS.length]));
    }
    this.items.visible = true;
    this.index = 0; this.itemT = 0; this.timeLeft = FIND_SECONDS; this.active = true; this.phase = 'items';
    this.spawnOwner();
    this.finds++;
    this.game.bus.emit('mission', { kind: 'start', id: 'street-finder', text: `Find ${ITEMS} lost items, then return them to the owner` });
    this.game.hud.toast('STREET FIND', `${ITEMS} items lost nearby - pick them up in order, fast finds pay double`);
    this.showCurrent();
  }

  private showCurrent() {
    if (!this.active) { this.ring.setVisible(false); return; }
    if (this.phase === 'items') {
      const x = this.itemX[this.index], z = this.itemZ[this.index];
      this.blip.x = x; this.blip.z = z; this.blip.color = '#3ad8ff'; this.blip.size = 10;
      this.ring.set(x, 0.06, z, 1.8); this.ring.setColor(0x3ad8ff); this.ring.setVisible(true);
    } else {
      this.blip.x = this.ownerX; this.blip.z = this.ownerZ; this.blip.color = '#ffd23f'; this.blip.size = 12;
      this.ring.set(this.ownerX, 0.06, this.ownerZ, 2.6); this.ring.setColor(0xffd23f); this.ring.setVisible(true);
    }
  }

  private spawnOwner() {
    this.removeOwner();
    // Seed the owner's spot from a real pedestrian near the kiosk, else fall back to (41, 0) area.
    let hx = CX + 10, hz = CZ + 10;
    try {
      const peds: { position?: THREE.Vector3 }[] = (this.game as any).pedestrians?.peds ?? [];
      for (const p of peds) {
        if (p.position && Math.hypot(p.position.x - CX, p.position.z - CZ) < 45) { hx = p.position.x; hz = p.position.z; break; }
      }
    } catch { /* fall back to the kiosk area */ }
    this.ownerX = hx; this.ownerZ = hz;
    const m = new CharacterModel(MODELS.woman ?? MODELS.man);
    m.applyLook(randomLook('casual', true, () => 0.35));
    m.object.position.set(hx, 0, hz);
    m.object.rotation.y = Math.PI;
    m.whenReady.then(() => { if (!this.disposed && this.owner === m) m.play('idle', 0); }).catch(() => {});
    this.group.add(m.object);
    this.owner = m;
  }

  private removeOwner() {
    if (this.owner) {
      this.group.remove(this.owner.object);
      this.owner = null;
    }
  }

  private pickUpItem() {
    if (!this.active || this.phase !== 'items') return;
    const fast = this.itemT < FAST_SECONDS;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: fast ? 'fast find' : 'lost item found' });
    this.game.hud.toast(fast ? 'FAST FIND' : 'ITEM FOUND', `+${pay} dollars - item ${this.index + 1}/${ITEMS}${fast ? ' (double!)' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.index++;
    if (this.index >= ITEMS) {
      this.phase = 'return';
      this.patience = PATIENCE_SECONDS;
      this.game.hud.toast('ALL ITEMS FOUND', `Return them to the owner before patience runs out (${PATIENCE_SECONDS}s)`);
    } else {
      this.itemT = 0;
    }
    this.showCurrent();
  }

  private ownerGaveUp() {
    if (!this.active || this.phase !== 'return') return;
    this.timeLeft = Math.max(0, this.timeLeft - GIVEUP_COST);
    this.patience = PATIENCE_SECONDS;
    this.game.hud.toast('OWNER GAVE UP', `Cost ${GIVEUP_COST} seconds - they are still waiting, get there`);
    this.showCurrent();
  }

  private returnItems() {
    if (!this.active || this.phase !== 'return') return;
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'street finder return' });
    this.game.hud.toast('ITEMS RETURNED', `+${PAY.big} dollars - the owner thanks you`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
    this.endFind(true, 'Returned');
  }

  private endFind(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.items.visible = false;
    this.ring.setVisible(false);
    this.removeOwner();
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'street-finder' });
    if (!ok) this.game.hud.toast('FIND OVER', why);
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      phase: this.active ? this.phase : 'idle',
      items: this.index,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      patience: Math.max(0, Math.ceil(this.patience)),
      finds: this.finds,
    };
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = camNear || this.active;
    this.signMat.emissiveIntensity = 0.6 + Math.sin(this.game.time * 3) * 0.25;
    if (!camNear && !this.active) { this.setHud(''); return; }

    const p = this.game.player.position;
    if (!this.active) {
      if (camNear) {
        this.ring.set(CX, 0.06, CZ, 2.2 + Math.sin(this.game.time * 3) * 0.3);
        this.ring.setVisible(true);
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.openHours() ? '#3ad8ff' : '#888888'; this.blip.size = 9;
        this.game.frameBlips.push(this.blip);
      }
      this.setHud('');
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'street-finder-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: this.openHours() ? `Start a street find - ${ITEMS} items, finish pays ${PAY.big} dollars` : 'Street Finder closed - open 08:00-22:00',
          act: () => this.startFind(),
        });
      }
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endFind(false, 'Out of time - the trail went cold'); return; }

    if (this.phase === 'items') {
      this.itemT += dt;
      if (!this.game.dead && !this.game.player.vehicle) {
        (this.game as any).interact?.offer({
          id: 'street-finder-pickup', x: this.itemX[this.index], y: 0.6, z: this.itemZ[this.index], r: 3.5, priority: 7, hold: HOLD_SECONDS,
          label: `Pick up lost item ${this.index + 1}/${ITEMS} - hold to work${this.itemT < FAST_SECONDS ? ` (${Math.ceil(FAST_SECONDS - this.itemT)}s for double pay)` : ''}`,
          act: () => this.pickUpItem(),
        });
      }
      this.setHud(`ITEM ${this.index + 1}/${ITEMS} - ${Math.ceil(this.timeLeft)}s left`);
    } else {
      this.patience -= dt;
      if (this.owner) this.owner.update(dt);
      if (this.patience <= 0) this.ownerGaveUp();
      if (!this.game.dead && !this.game.player.vehicle) {
        (this.game as any).interact?.offer({
          id: 'street-finder-return', x: this.ownerX, y: 1, z: this.ownerZ, r: 4.5, priority: 8, hold: HOLD_SECONDS,
          label: `Return the lost items - owner patience ${Math.max(0, Math.ceil(this.patience))}s`,
          act: () => this.returnItems(),
        });
      }
      this.setHud(`RETURN TO OWNER - patience ${Math.max(0, Math.ceil(this.patience))}s - ${Math.ceil(this.timeLeft)}s left`);
    }
    this.game.frameBlips.push(this.blip);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeOwner();
    this.hud?.remove();
    this.ring.remove();
    this.items.dispose();
    this.game.gfx.scene.remove(this.group);
    this.signMat.dispose();
    delete (this.game as any).streetFinderApp;
  }
}
