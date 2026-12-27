/**
 * S3523 Vending Vendetta - a vending row on the x = -246 pavement at (-234, -120).
 * The coin is the key: a machine only pays while its coin return is lit, so
 * you work the lit returns, not the nearest machine. Three cream-and-teal
 * machines, their returns flickering in turn under one breathing row lamp.
 * One offer starts a 120-second round; hold 1 s on a lit return for PAY.petty,
 * a dark return costs 10 s, and 6 lit returns bank PAY.job. Lit work raises
 * a little heat. At most 6 PropKit props, 2 own materials, one ring.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -234, CZ = -120;          // front: 12 m east of the x = -246 road, ground y 0
const NEAR = 300;
const ROUND_S = 120;
const GOAL = 6;
const CYCLE_S = 2.2;                 // one machine lit at a time, in turn
const HOLD_S = 1;
const WORK_R = 2.6;
const START_R = 6;
const COOLDOWN = 10;
const CREAM = 0xf2ead8, TEAL = 0x1f8a84, TEAL_DARK = 0x155e59, GLASS = 0x182028, AMBER = 0xf2a83b, STEEL = 0x5a5e64;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  list.push(tint(g, hex));
}

export class VendingVendetta implements System {
  static anchor = { x: CX, z: CZ, r: 45 };

  private group = new THREE.Group();
  private ring: InstHandle;
  private returns: InstBatch;
  private lampMat!: THREE.MeshStandardMaterial;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#f2a83b', size: 9 };
  private geos: THREE.BufferGeometry[] = [];
  private active = false;
  private timeLeft = 0;
  private lit = 0;
  private litCount = 0;
  private workCd = 0;
  private cooldown = 0;
  private lastLit = -1;
  private lastFlick = -1;
  private wins = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).vendingVendetta = this;
    this.group.name = 'vending-vendetta';
    this.group.userData.noBatch = true;
    this.load();
    this.build();
    game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xf2a83b, owner: this.group });
    this.returns = inst.batch('box', 3, { owner: this.group, color: 0x223344 });
    for (let i = 0; i < 3; i++) {
      _v.set(CX - 0.52, 0.72, CZ - 3 + i * 3);
      _s.set(0.08, 0.45, 0.6);
      _m.compose(_v, _q.identity(), _s);
      this.returns.setMatrixAt(i, _m);
      this.returns.setColorAt(i, _c.setHex(0x223344));
    }
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'vendingvendetta', name: 'VEND', glyph: 'V', bg: '#155e59',
        rows: () => [
          { t: 'Vending Row', s: this.active ? `${this.litCount}/${GOAL} lit returns - ${Math.ceil(this.timeLeft)}s left` : `Work lit returns only - 6 pays ${PAY.job} dollars`, c: '#f2a83b' },
          { t: this.active ? 'Work a lit return' : 'Start the round', s: this.active ? `Hold 1s on a lit return - ${PAY.petty} dollars` : `120 seconds - 6 lit returns pays ${PAY.job} dollars`, act: () => { if (!this.active) this.startRound(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    // At most 6 PropKit props, all east of the kerb on the pavement.
    props.add(this.group, 'neon', { x: CX - 1.2, y: 3.4, z: CZ, rotY: -Math.PI / 2, text: 'VEND', color: 0xf2a83b });
    props.add(this.group, 'lamp', { x: CX + 1, z: CZ - 5.5 });
    props.add(this.group, 'floodlight', { x: CX + 1.2, z: CZ + 5.5, rotY: -Math.PI / 2 });
    props.add(this.group, 'stall', { x: CX + 2.5, z: CZ - 5.5, rotY: -Math.PI / 2, text: 'ICE COLD', color: 0x1f8a84 });
    props.add(this.group, 'sign', { x: CX + 2.5, z: CZ + 5.5, rotY: -Math.PI / 2, text: 'VEND\nROW', color: 0xf2a83b });
    props.add(this.group, 'crates', { x: CX + 2.2, z: CZ });

    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) {
      const z = CZ - 3 + i * 3;
      const body = i % 2 ? CREAM : TEAL, trim = i % 2 ? TEAL : CREAM;
      part(parts, 0.95, 2.1, 1.35, CX, 1.05, z, body);          // body
      part(parts, 1.0, 0.18, 1.4, CX, 2.19, z, trim);            // roof trim
      part(parts, 0.07, 1.25, 1.05, CX - 0.5, 1.45, z, GLASS);    // glass front (west face)
      part(parts, 0.08, 0.35, 1.1, CX - 0.5, 2.02, z, CREAM);     // header
      part(parts, 0.06, 0.12, 1.1, CX - 0.5, 0.95, z, AMBER);     // stripe
      part(parts, 0.06, 1.4, 0.9, CX + 0.5, 1.1, z, TEAL_DARK);   // east side panel
      part(parts, 0.8, 0.15, 1.1, CX, 0.075, z, STEEL);           // steel foot
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.3 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // One row lamp, one unique emissive material shared by the bar alone.
    this.lampMat = mats.unique({ color: 0x3a2a00, emissive: 0xf2a83b, emissiveIntensity: 1.2, roughness: 0.4, metalness: 0.4 });
    const lampGeo = new THREE.BoxGeometry(0.3, 0.18, 9.6);
    this.geos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX - 0.15, 2.85, CZ);
    lamp.castShadow = false;
    this.group.add(lamp);
  }

  busy(): boolean { return this.active; }
  start() { this.startRound(); }
  stop() { if (this.active) this.finish(false, 'Round ended'); }

  debug() {
    return { active: this.active, visible: this.group.visible, lit: this.lit, litCount: this.litCount, timeLeft: this.active ? Math.ceil(this.timeLeft) : 0, wins: this.wins, cooldown: Math.ceil(this.cooldown) };
  }

  private load() { try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-vending-vendetta') ?? '{}').wins) || 0; } catch { this.wins = 0; } }
  private save() { try { localStorage.setItem('havocbay-vending-vendetta', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private nearSpot(r: number): boolean {
    const p = this.game.player.position;
    return !this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < r * r;
  }
  private sound(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(CX, 1.5, CZ) }); } catch { /* optional */ }
  }

  private startRound() {
    if (this.disposed || this.active || this.cooldown > 0 || !this.nearSpot(START_R)) return;
    this.active = true; this.timeLeft = ROUND_S; this.litCount = 0; this.workCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'vending-vendetta', text: 'Work 6 lit coin returns before the round ends' });
    this.game.hud.toast('LIT RETURNS ONLY', `6 lit returns bank ${PAY.job} dollars - dark returns cost 10s`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private workReturn(i: number) {
    if (!this.active || this.workCd > 0 || this.disposed) return;
    this.workCd = 0.5;
    if (i === this.lit) {
      this.litCount++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'lit coin return' });
      try { this.game.wanted?.addHeat?.(8); } catch { /* optional */ }
      this.game.hud.toast(`LIT RETURN ${this.litCount}/${GOAL}`, `+${PAY.petty} dollars - keep chasing the light`);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
      if (this.litCount >= GOAL) this.finish(true);
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('DARK RETURN', 'That return was dark - 10 seconds lost');
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
      if (this.timeLeft <= 0) this.finish(false, 'Out of time');
    }
  }

  private finish(ok: boolean, why = '') {
    if (!this.active) return;
    this.active = false;
    if (ok) {
      this.wins++; this.save();
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'vending row banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'vending-vendetta', text: `6 lit returns - +${PAY.job} dollars` });
      this.game.hud.toast('ROW BANKED!', `6 lit returns - +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'vending-vendetta', text: why || 'Round over' });
      this.game.hud.toast('ROUND OVER', why || `${this.litCount}/${GOAL} lit returns`);
    }
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private updateReturns() {
    const t = this.game.time;
    this.lit = Math.floor(t / CYCLE_S) % 3;
    const flick = Math.round((Math.sin(t * 17 + this.lit * 2.1) * 0.5 + 0.5) * 3); // 0..3
    if (this.lit === this.lastLit && flick === this.lastFlick) return;
    this.lastLit = this.lit; this.lastFlick = flick;
    for (let i = 0; i < 3; i++) {
      if (i === this.lit) this.returns.setColorAt(i, _c.setHex(AMBER).multiplyScalar(0.35 + flick * 0.28));
      else this.returns.setColorAt(i, _c.setHex(0x223344));
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    if (this.cooldown > 0) this.cooldown -= d;
    if (this.workCd > 0) this.workCd -= d;
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    // The row lamp breathes; the returns flicker in turn.
    this.lampMat.emissiveIntensity = 1.1 + Math.sin(this.game.time * 2.4) * 0.45 + (this.active ? 0.35 : 0);
    this.updateReturns();
    const p = this.game.player.position;

    if (!this.active) {
      this.ring.set(CX, 0.06, CZ, 3 + Math.sin(this.game.time * 3) * 0.15);
      this.ring.setColor(0xf2a83b); this.ring.setVisible(true);
      this.game.frameBlips.push(this.blip);
      if (this.nearSpot(START_R)) {
        (this.game as any).interact?.offer({
          id: 'vending-vendetta-start', x: CX, y: 1, z: CZ, r: START_R, priority: 5,
          label: this.cooldown > 0 ? 'Machines restocking' : `Start the lit-return round - 6 pays ${PAY.job} dollars`,
          act: () => this.startRound(),
        });
        this.setHud(this.cooldown > 0 ? `VENDING ROW - restocking (${Math.ceil(this.cooldown)}s)` : `VEND ROW - work lit returns only, 6 bank ${PAY.job} dollars`);
      } else this.setHud('');
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0 || this.game.dead || this.game.player.vehicle) { this.finish(false, this.game.dead ? 'Round over' : this.game.player.vehicle ? 'Got in a car - round over' : 'Out of time'); return; }
    const litZ = CZ - 3 + this.lit * 3;
    this.ring.set(CX - 1.1, 0.06, litZ, 2.6 + Math.sin(this.game.time * 5) * 0.15);
    this.ring.setColor(0xf2a83b); this.ring.setVisible(true);
    this.blip.x = CX - 1; this.blip.z = litZ;
    this.game.frameBlips.push(this.blip);
    // Only the nearest machine is offered: walk to the lit one.
    let best = -1, bestD = WORK_R * WORK_R;
    for (let i = 0; i < 3; i++) {
      const dx = p.x - (CX - 1), dz = p.z - (CZ - 3 + i * 3), dd = dx * dx + dz * dz;
      if (dd < bestD) { bestD = dd; best = i; }
    }
    if (best >= 0) {
      const isLit = best === this.lit;
      (this.game as any).interact?.offer({
        id: `vending-return-${best}`, x: CX - 1, y: 1, z: CZ - 3 + best * 3, r: WORK_R, priority: 8, hold: HOLD_S,
        label: this.workCd > 0 ? 'Working the return...' : isLit ? `LIT RETURN! Hold - +${PAY.petty} dollars (${this.litCount}/${GOAL})` : `Dark return - hold costs 10s (${this.litCount}/${GOAL})`,
        act: () => this.workReturn(best),
      });
    }
    this.setHud(`VEND ${this.litCount}/${GOAL} - ${best >= 0 && best === this.lit ? 'LIT RETURN - HOLD!' : best >= 0 ? 'THAT ONE IS DARK' : 'FOLLOW THE LIT RETURN'} - ${Math.ceil(this.timeLeft)}s LEFT`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.returns.dispose();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.lampMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).vendingVendetta;
  }
}
