// clearing: 24
/**
 * S2604 Bear Berry Truce - feed the bear, or fence it off, and the forest remembers.
 * Flat forest clearing at (1000, -2210), open 08:00-18:00. Pay a petty entry
 * at the stall, pick feed (bear follows you, rich payout, it may charge)
 * or fence (bear penned behind barriers, safer, leaner payout). The choice
 * is saved and reshapes the clearing on every later visit. Hold to gather
 * 4 berry rings in 5 minutes.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { tree } from '../world/TreeInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { keyHintCap } from '../ui/KeyHint';

const CX = 1000, CZ = -2210;
const NEAR = 300;
const OPEN_H = 8, CLOSE_H = 18;
const RUN_S = 300;
const START_R = 4;
const GATHER_R = 3.6;
const GATHER_HOLD = 1.5;
const N_RINGS = 4;
const KEY = 'havocbay-bear-berry-truce';

const RINGS: readonly (readonly [number, number])[] = [
  [CX - 11, CZ - 8], [CX + 11, CZ - 9], [CX - 12, CZ + 9], [CX + 12, CZ + 8],
];
const _m = new THREE.Matrix4();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) { g.translate(x, y, z); return tint(flat(g), hex); }
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number) { return part(new THREE.BoxGeometry(w, h, d), x, y, z, hex); }
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 9) { return part(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, hex); }
function sph(r: number, x: number, y: number, z: number, hex: number) { return part(new THREE.SphereGeometry(r, 10, 8), x, y, z, hex); }

export class BearBerryTruce implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private feedGroup = new THREE.Group();
  private fenceGroup = new THREE.Group();
  private rings!: InstBatch;
  private pines: InstHandle[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff6f9f', size: 9 };
  private state: 'idle' | 'active' = 'idle';
  private timeLeft = 0;
  private gathered = 0;
  private taken: boolean[] = new Array(N_RINGS).fill(false);
  private ringY: number[] = [];
  private side: '' | 'feed' | 'fence' = '';
  private bear: CharacterModel | null = null;
  private bearX = CX + 6; private bearZ = CZ - 6; private bearYaw = Math.PI;
  private homeX = CX + 6; private homeZ = CZ - 6;
  private chargeCd = 0; private nearBearT = 0; private charged = false;
  private choosing = false;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).bearBerryTruce = this;
    this.group.name = 'bear-berry-truce';
    this.feedGroup.name = 'bear-berry-truce-feed';
    this.fenceGroup.name = 'bear-berry-truce-fence';
    this.loadSide();
    this.build();
    this.group.add(this.feedGroup, this.fenceGroup);
    game.gfx.scene.add(this.group);
    this.rings = inst.batch('ring', N_RINGS, { owner: this.group, base: new THREE.Matrix4().makeScale(1.7, 1.7, 1.7), color: 0xff5fa2 });
    this.refreshRings();
    this.makeBear();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    this.applySide();
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active', visible: this.group.visible, side: this.side || 'none',
      gathered: this.gathered, timeLeft: Math.ceil(this.timeLeft), open: this.hoursOpen(),
      bear: !!this.bear, charged: this.charged,
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 72.6;
  }
  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private loadSide() {
    try { const s = localStorage.getItem(KEY); if (s === 'feed' || s === 'fence') this.side = s; } catch { /* first run */ }
  }
  private saveSide() { try { localStorage.setItem(KEY, this.side); } catch { /* private mode */ } }

  private applySide() {
    const fence = this.side === 'fence';
    this.fenceGroup.visible = fence;
    this.feedGroup.visible = !fence;
    this.homeX = fence ? CX + 6 : CX - 6;
    this.homeZ = fence ? CZ - 15 : CZ + 7;
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // Clearing pad and edge trees.
    parts.push(box(44, 0.08, 32, CX, this.ground(CX, CZ) + 0.03, CZ, 0x6f8a45));
    for (let i = 0; i < 10; i++) {
      const x = CX - 26 + i * 5.8, z = CZ - 17 + (i % 2) * 34;
      this.pines.push(inst.add(tree('pine'), { x, y: this.ground(x, z), z, scale: 0.65, rotY: i * 1.3, owner: this.group }));
    }
    // Berry bushes at the ring spots (static dressing, visible from the show spot).
    for (const [x, z] of RINGS) {
      const y = this.ground(x, z);
      parts.push(sph(1.1, x, y + 0.8, z, 0x2e7d32));
      parts.push(sph(0.8, x + 0.8, y + 0.6, z + 0.4, 0x388e3c));
      parts.push(sph(0.28, x - 0.5, y + 1.1, z + 0.5, 0xff4d8d));
      parts.push(sph(0.22, x + 0.6, y + 1.2, z - 0.4, 0xff4d8d));
    }
    // Feed dressing: honey pots and a berry bowl near the stall.
    const feedParts: THREE.BufferGeometry[] = [];
    const fy = this.ground(CX - 4, CZ + 4);
    feedParts.push(cyl(0.32, 0.4, 0.7, CX - 4, fy + 0.35, CZ + 4, 0xd9a441));
    feedParts.push(cyl(0.32, 0.4, 0.7, CX - 3.2, fy + 0.35, CZ + 4.6, 0xf2c14e));
    feedParts.push(cyl(0.5, 0.42, 0.35, CX - 6, fy + 0.18, CZ + 5, 0x8a5a2a));
    feedParts.push(sph(0.18, CX - 6.2, fy + 0.42, CZ + 5, 0xff4d8d));
    feedParts.push(sph(0.18, CX - 5.8, fy + 0.42, CZ + 4.8, 0xff4d8d));
    const fGeo = mergeGeometries(feedParts, false);
    feedParts.forEach((g) => g.dispose());
    if (fGeo) { this.geos.push(fGeo); const fm = new THREE.Mesh(fGeo, mats.std({ vertexColors: true, roughness: 0.85 })); fm.castShadow = false; fm.receiveShadow = true; fm.matrixAutoUpdate = false; fm.updateMatrix(); this.feedGroup.add(fm); }

    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.geos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'stall', { x: CX - 9, y: this.ground(CX - 9, CZ + 5), z: CZ + 5, rotY: 0.3, text: 'BERRY\nTRUCE', color: 0xff5fa2 });
    props.add(this.group, 'lamp', { x: CX + 9, y: this.ground(CX + 9, CZ + 6), z: CZ + 6 });
    props.add(this.group, 'floodlight', { x: CX - 8, y: this.ground(CX - 8, CZ - 10), z: CZ - 10, rotY: 0.7, color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX + 12, y: this.ground(CX + 12, CZ + 9), z: CZ + 9, rotY: -0.3, color: 0xff5fa2 });
    props.add(this.group, 'barrels', { x: CX - 13, y: this.ground(CX - 13, CZ - 11), z: CZ - 11, rotY: 0.2, color: 0x8a5a2a });
    // Fence side: a barrier line penning the bear to the north.
    for (let i = 0; i < 4; i++) props.add(this.fenceGroup, 'barrier', { x: CX - 9 + i * 6, y: this.ground(CX - 9 + i * 6, CZ - 12), z: CZ - 12, rotY: 0 });
  }

  private makeBear() {
    try {
      const m = new CharacterModel(MODELS.man, null, 1.35);
      m.applyLook(randomLook('worker', false, () => 0.42));
      m.setTint(0x7a5230);
      this.bear = m;
      this.bearX = this.homeX; this.bearZ = this.homeZ;
      m.object.position.set(this.bearX, this.ground(this.bearX, this.bearZ), this.bearZ);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
    } catch { /* bear is decoration */ }
  }

  private refreshRings() {
    for (let i = 0; i < N_RINGS; i++) {
      const y = this.ground(RINGS[i][0], RINGS[i][1]);
      this.ringY.push(y);
      _m.makeTranslation(RINGS[i][0], y + 0.08, RINGS[i][1]);
      this.rings.setMatrixAt(i, _m);
      this.rings.handles[i].setVisible(!this.taken[i]);
      this.rings.handles[i].setColor(this.taken[i] ? 0x3cdc5a : 0xff5fa2);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private async startAtStall() {
    if (this.state === 'active' || this.choosing) return;
    if (!this.hoursOpen()) { this.game.hud.toast('CLEARING CLOSED', `Berry Truce runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!charge(this.game, PAY.petty, 'bear berry truce entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return;
    }
    this.choosing = true;
    const dlg = (this.game as any).dialogue;
    const pick = dlg ? await dlg.play([
      { who: 'Warden', text: 'The bear guards these berries. Feed it, and it follows you for the good rings. Fence it, and you pick in peace - for less.' },
      { who: 'player', text: 'What do you want me to do?', choice: [
        { label: 'Feed the bear - rich pickings', value: 'feed' },
        { label: 'Fence the bear off - pick in peace', value: 'fence' },
      ] },
    ]).catch(() => undefined) : undefined;
    this.choosing = false;
    if (this.disposed || (pick !== 'feed' && pick !== 'fence')) return;
    this.side = pick; this.saveSide(); this.applySide();
    this.beginRun();
  }

  /** On-air test entry: start a run with the saved side (feed by default). */
  start() { if (this.state !== 'active' && !this.choosing) this.beginRun(); }

  private beginRun() {
    if (this.state === 'active') return;
    this.state = 'active';
    this.timeLeft = RUN_S;
    this.gathered = 0;
    this.taken.fill(false);
    this.chargeCd = 0; this.nearBearT = 0; this.charged = false;
    this.refreshRings();
    this.game.bus.emit('mission', { kind: 'start', id: 'bear-berry-truce', text: 'Gather 4 berry rings - mind the bear' });
    this.game.hud.toast('BERRY TRUCE', this.side === 'fence' ? 'Fenced off - pick in peace, leaner payout' : 'Fed - the bear follows you, rich payout');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private gather(i: number) {
    if (this.state !== 'active' || this.taken[i]) return;
    this.taken[i] = true;
    this.gathered++;
    this.rings.handles[i].setVisible(false);
    this.rings.handles[i].setColor(0x3cdc5a);
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'berry ring' });
    this.game.hud.toast(`BERRIES ${this.gathered}/4`, `+${PAY.petty} dollars - ${4 - this.gathered} rings left`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.gathered >= N_RINGS) this.finish(true);
  }

  private bearCharge() {
    this.chargeCd = 6;
    this.charged = true;
    const lost = takeUpTo(this.game, PAY.petty, 'bear charge');
    try { this.game.wanted.addHeat(20); } catch { /* wanted optional */ }
    this.game.bus.emit('crime', { kind: 'bear-charge', heat: 20, position: this.game.player.position.clone() });
    // The bear bolts back toward its home, giving the player room.
    const dx = this.homeX - this.bearX, dz = this.homeZ - this.bearZ, d = Math.hypot(dx, dz) || 1;
    this.bearX += (dx / d) * 6; this.bearZ += (dz / d) * 6;
    this.game.hud.toast('BEAR CHARGE!', `-${lost} dollars, +20 heat - back away from the bear`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/hit_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
  }

  private finish(ok: boolean) {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'berry truce haul' });
      this.game.hud.toast('BERRIES GATHERED', `+${PAY.job} dollars`);
      if (this.side === 'feed' && !this.charged) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'fed bear, clean haul' });
        this.game.hud.toast('TRUCE KEPT', `Fed bear, no charge - +${PAY.score} dollars bonus`);
      }
    } else {
      this.game.hud.toast('TIME UP', `${this.gathered} of 4 rings gathered`);
    }
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'bear-berry-truce' });
  }

  stop() { this.finish(false); }

  private stepBear(d: number) {
    const m = this.bear; if (!m) return;
    const p = this.game.player.position;
    let tx = this.homeX, tz = this.homeZ, speed = 0.6;
    if (this.state === 'active' && this.side === 'feed') {
      // Follows the player at a respectful distance.
      const dx = p.x - this.bearX, dz = p.z - this.bearZ, dist = Math.hypot(dx, dz);
      if (dist > 5) { tx = p.x - (dx / dist) * 5; tz = p.z - (dz / dist) * 5; speed = Math.min(4.5, dist * 0.7); }
      else { tx = this.bearX; tz = this.bearZ; speed = 0; }
    } else if (this.state === 'active' && this.side === 'fence') {
      tx = this.homeX + Math.sin(this.game.time * 0.35) * 3; tz = this.homeZ; speed = 0.8;
    } else {
      tx = this.homeX + Math.sin(this.game.time * 0.22) * 4; tz = this.homeZ + Math.cos(this.game.time * 0.17) * 3; speed = 0.9;
    }
    const dx = tx - this.bearX, dz = tz - this.bearZ, dist = Math.hypot(dx, dz);
    if (dist > 0.2) {
      this.bearYaw = Math.atan2(dx, dz);
      const step = Math.min(dist, speed * d);
      this.bearX += (dx / dist) * step; this.bearZ += (dz / dist) * step;
      try { m.locomote(speed); } catch { /* not ready yet */ }
    } else {
      try { m.play('idle', 0.25); } catch { /* not ready yet */ }
    }
    m.object.position.set(this.bearX, this.ground(this.bearX, this.bearZ), this.bearZ);
    m.object.rotation.y = this.bearYaw;
    m.update(d);
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const open = this.hoursOpen();
    const interact = (this.game as any).interact;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (this.state === 'idle' && !this.choosing && onFoot && open) {
      const sx = CX - 9, sz = CZ + 5;
      if ((p.x - sx) ** 2 + (p.z - sz) ** 2 < START_R * START_R) {
        interact?.offer({
          id: 'bear-berry-truce-start', x: sx, y: this.ground(sx, sz) + 1, z: sz, r: START_R, priority: 4, hold: 1,
          label: `Berry Truce - ${PAY.petty} dollars entry`,
          act: () => { void this.startAtStall(); },
        });
        this.setHud(`Berry Truce: ${keyHintCap()} at the stall - feed the bear or fence it off`);
      } else this.setHud(this.side ? `Berry Truce: ${this.side === 'feed' ? 'fed bear - rich rings' : 'fenced bear - peace, leaner rings'} - open ${OPEN_H}:00-${CLOSE_H}:00` : '');
    } else if (this.state !== 'active') {
      this.setHud(onFoot && !open && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144 ? `Berry Truce opens ${OPEN_H}:00 - ${CLOSE_H}:00` : '');
    }

    if (this.state === 'active') {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(false); }
      else {
        this.chargeCd -= d;
        if (this.side === 'feed' && onFoot) {
          const bd = Math.hypot(p.x - this.bearX, p.z - this.bearZ);
          if (bd < 3 && this.chargeCd <= 0) { this.nearBearT += d; if (this.nearBearT > 1.2) { this.nearBearT = 0; this.bearCharge(); } }
          else this.nearBearT = Math.max(0, this.nearBearT - d);
        }
        if (onFoot) {
          for (let i = 0; i < N_RINGS; i++) {
            if (this.taken[i]) continue;
            if ((p.x - RINGS[i][0]) ** 2 + (p.z - RINGS[i][1]) ** 2 < GATHER_R * GATHER_R) {
              interact?.offer({
                id: `bear-berry-truce-ring-${i}`, x: RINGS[i][0], y: this.ringY[i] + 1, z: RINGS[i][1], r: GATHER_R,
                priority: 7, hold: GATHER_HOLD,
                label: `Hold to gather berries - ${this.gathered + 1}/4`,
                act: () => this.gather(i),
              });
            }
          }
        }
        this.setHud(`Berries ${this.gathered}/4 - ${this.side === 'feed' ? 'bear following' : 'bear fenced'} - ${Math.ceil(this.timeLeft)} s`);
        this.game.frameBlips.push(this.blip);
      }
    }

    if (cam.x > CX - 130 && cam.x < CX + 130 && cam.z > CZ - 130 && cam.z < CZ + 130) this.stepBear(d);
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const h of this.pines) h.remove(); this.pines = [];
    for (const g of this.geos) g.dispose();
    this.rings?.dispose();
    if (this.bear) { this.group.remove(this.bear.object); this.bear = null; }
    this.hud?.remove();
    delete (this.game as any).bearBerryTruce;
  }
}
