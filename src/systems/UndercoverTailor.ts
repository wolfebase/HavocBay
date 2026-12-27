/**
 * S1240 Undercover Tailor - dress the crew, keep the seams clean.
 * A night tailor shop at (-140, -347.5) in the suburbs park, 18:00-24:00, on foot: an interact
 * offer starts a 4-minute sewing run - sew 4 blipped disguise kits in
 * order, hold 1.5 s at each station to pick the fabric the client asked
 * for via a dialogue choice. Each kit pays PAY.petty (double if sewn
 * within 40 s of becoming the target); a wrong fabric costs 10 s and the
 * kit must be sewn again. A fabric inspector ped patrols the shop
 * (caught within 3 m costs 10 s and +25 heat). Finishing banks PAY.big
 * and, if wanted, clears one star via addHeat(-100).
 * Perf: one merged tailor kit, one kit batch (<= 4), one ped, one blip,
 * 1 Hz inspector check, skip outside hours or in a vehicle.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import { Getaway } from './Getaway';

const CX = -140, CZ = -347.5;
const NEAR = 280;
const DURATION = 240;
const HOLD_S = 1.5;
const SEW_R = 4.5;
const START_R = 7;
const SPOT_R = 3;
const SPOT_COST = 10;
const FAST_PAY_S = 40;
const OPEN_H = 18, CLOSE_H = 24;
const COOLDOWN = 30;

const STATIONS: readonly (readonly [number, number])[] = [
  [CX - 10, CZ - 6], [CX - 4, CZ - 6], [CX + 4, CZ - 6], [CX + 10, CZ - 6],
  [CX - 10, CZ + 6], [CX - 4, CZ + 6], [CX + 4, CZ + 6], [CX + 10, CZ + 6],
];
const WAYPOINTS: readonly (readonly [number, number])[] = [
  [CX - 14, CZ], [CX, CZ - 9], [CX + 14, CZ], [CX, CZ + 6],
];
const FABRICS: readonly { name: string; color: number; desc: string }[] = [
  { name: 'Crimson Velvet', color: 0xa52a3a, desc: 'rich crimson velvet' },
  { name: 'Navy Wool', color: 0x2a4a8a, desc: 'heavy navy wool' },
  { name: 'Olive Canvas', color: 0x6b7a3a, desc: 'sturdy olive canvas' },
  { name: 'Cream Linen', color: 0xe8dcc0, desc: 'soft cream linen' },
];
const CLIENTS: readonly string[] = ['Courier', 'Driver', 'Waiter', 'Guard'];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) {
  g.translate(x, y, z); return tint(flat(g), hex);
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  return part(new THREE.BoxGeometry(w, h, d), x, y, z, hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10) {
  return part(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, hex);
}

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class UndercoverTailor implements System {
  static anchor = { x: CX, z: CZ, r: 110 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private kits: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff9ec4', size: 9 };
  private stationY: number[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private inspector: CharacterModel | null = null;
  private inspectorWp = 0;
  private state: 'idle' | 'active' = 'idle';
  private order: number[] = [];
  private fabricIdx: number[] = [];
  private idx = 0;
  private timeLeft = 0;
  private kitT = 0;
  private picking = false;
  private cooldown = 0;
  private spotCd = 0;
  private spotAcc = 0;
  private disposed = false;

  private getaway: Getaway;
  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[-205, -312, 'the pantry window'], [-175, -399, 'the news stand']], 90, 'disguise kits');
    (game as any).undercoverTailor = this;
    this.group.name = 'undercover-tailor';
    this.dynGroup.name = 'undercover-tailor-dyn';
    this.dynGroup.visible = false;
    this.buildKit();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 11.8, text: 'TAILOR', color: 0xff9ec4 });
    props.add(this.group, 'lamp', { x: CX - 14, z: CZ + 6 });
    props.add(this.group, 'crates', { x: CX + 13, z: CZ + 3, rotY: -0.3 });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff9ec4, owner: this.dynGroup, visible: false });
    this.kits = inst.batch('box', 4, {
      owner: this.dynGroup, base: new THREE.Matrix4().makeScale(1.2, 0.55, 0.8), color: 0xffffff,
    });
    this.kits.visible = false;
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active', visible: this.group.visible || this.dynGroup.visible,
      state: this.state, sewn: this.idx, timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(), picking: this.picking, inspector: !!this.inspector,
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const gy = this.ground(CX, CZ);
    // Ground pad, shop front and striped awning.
    parts.push(box(30, 0.08, 14, CX, gy + 0.04, CZ - 2, 0x6e5a44));
    parts.push(box(24, 3.6, 0.4, CX, gy + 1.8, CZ - 12, 0x7a4a3a));
    parts.push(box(24.8, 0.3, 1.0, CX, gy + 3.75, CZ - 12, 0x4a2e24));
    for (let i = 0; i < 8; i++) parts.push(box(3.1, 0.12, 5.2, CX - 11.3 + i * 3.1, gy + 4.3, CZ - 9.4, i % 2 ? 0x9e3b4a : 0xf2e8d8));
    parts.push(box(3.4, 2.2, 0.3, CX - 8, gy + 1.1, CZ - 11.8, 0x2a2a2a));
    parts.push(box(3.4, 2.2, 0.3, CX + 8, gy + 1.1, CZ - 11.8, 0x2a2a2a));
    // Counter, shelves and fabric bolts along the back.
    parts.push(box(10, 1.1, 1.2, CX, gy + 0.55, CZ - 9, 0x8a6b45));
    for (let i = 0; i < 5; i++) {
      parts.push(box(4, 0.1, 0.8, CX - 10 + i * 5, gy + 1.6 + (i % 2) * 0.8, CZ - 11, 0x5a4630));
      parts.push(cyl(0.28, 0.28, 0.9, CX - 11 + i * 5, gy + 2.1 + (i % 2) * 0.8, CZ - 11, FABRICS[i % FABRICS.length].color, 8));
      parts.push(cyl(0.28, 0.28, 0.9, CX - 9.2 + i * 5, gy + 2.1 + (i % 2) * 0.8, CZ - 11, FABRICS[(i + 2) % FABRICS.length].color, 8));
    }
    // Sewing tables with machines and mannequins at every station.
    for (const [x, z] of STATIONS) {
      const y = this.ground(x, z);
      this.stationY.push(y);
      parts.push(box(2.6, 0.1, 1.3, x, y + 0.78, z, 0x9a7a52));
      for (const dx of [-1.1, 1.1]) for (const dz of [-0.5, 0.5]) parts.push(box(0.1, 0.78, 0.1, x + dx, y + 0.39, z + dz, 0x5a4630));
      parts.push(box(0.9, 0.45, 0.5, x - 0.4, y + 1.05, z, 0x333a44));
      parts.push(box(0.12, 0.3, 0.12, x - 0.05, y + 1.4, z, 0x222222));
      parts.push(cyl(0.45, 0.5, 1.45, x + 0.85, y + 0.85, z, 0xd8cbb0, 8));
      parts.push(cyl(0.16, 0.16, 0.28, x + 0.85, y + 1.7, z, 0xe8c8a0, 8));
      parts.push(box(0.5, 0.06, 0.35, x + 0.85, y + 1.55, z, 0x222222));
    }
    // Workbench, spools and hanging shirts at the front.
    parts.push(box(6, 1.0, 1.4, CX + 12, gy + 0.5, CZ + 8.5, 0x6e4a2e));
    for (let i = 0; i < 6; i++) parts.push(cyl(0.07, 0.07, 0.24, CX + 9.8 + i * 0.9, gy + 1.15, CZ + 8.5, FABRICS[i % FABRICS.length].color, 6));
    for (let i = 0; i < 4; i++) parts.push(box(0.7, 1.0, 0.08, CX - 10 + i * 2.2, gy + 2.2, CZ + 8.5, FABRICS[i % FABRICS.length].color));
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private ensureInspector() {
    if (this.inspector) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('police', false, () => 0.61));
      m.object.position.set(WAYPOINTS[0][0], this.ground(WAYPOINTS[0][0], WAYPOINTS[0][1]), WAYPOINTS[0][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.inspector = m;
    } catch { this.inspector = null; }
  }

  private startRun() {
    if (this.state === 'active' || this.cooldown > 0 || this.picking) return;
    if (!this.hoursOpen()) { this.game.hud.toast('TAILOR CLOSED', `Disguise runs run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const pool = [0, 1, 2, 3, 4, 5, 6, 7].sort(() => Math.random() - 0.5);
    this.order = pool.slice(0, 4);
    this.fabricIdx = [0, 1, 2, 3].map(() => (Math.random() * FABRICS.length) | 0);
    this.idx = 0; this.timeLeft = DURATION; this.kitT = 0; this.spotCd = 0; this.spotAcc = 0;
    this.state = 'active';
    this.dynGroup.visible = true;
    this.kits.visible = true;
    this.showKits();
    this.ensureInspector();
    this.markTarget();
    this.game.bus.emit('mission', { kind: 'start', id: 'undercover-tailor', text: 'Sew 4 disguise kits - pick the right fabric' });
    this.game.hud.toast('SEWING RUN', 'Sew 4 disguise kits in 4 minutes - fast kits pay double');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private showKits() {
    for (let i = 0; i < 4; i++) {
      const [x, z] = STATIONS[this.order[i]];
      _m.makeTranslation(x, this.stationY[this.order[i]] + 1.05, z);
      this.kits.setMatrixAt(i, _m);
      this.kits.setColorAt(i, _c.set(FABRICS[this.fabricIdx[i]].color));
      this.kits.handles[i].setVisible(true);
    }
    this.kits.instanceMatrix.needsUpdate = true;
  }

  private markTarget() {
    const hi = this.order[this.idx];
    this.ring.set(STATIONS[hi][0], this.stationY[hi] + 0.06, STATIONS[hi][1], 3);
    this.ring.setVisible(true);
    this.blip.x = STATIONS[hi][0]; this.blip.z = STATIONS[hi][1];
  }

  private async askFabric() {
    if (this.state !== 'active' || this.picking) return;
    this.picking = true;
    const want = FABRICS[this.fabricIdx[this.idx]];
    const client = CLIENTS[this.idx % CLIENTS.length];
    let pick: string | null = null;
    try {
      const choices = FABRICS.map((f, i) => ({ label: `${f.name} - ${f.desc}`, value: `f${i}` }))
        .sort(() => Math.random() - 0.5);
      pick = await (this.game as any).dialogue?.play([
        { who: 'Client', text: `${client} needs a disguise tonight - sew it in ${want.desc}. Keep the seams clean, inspector walks the shop.` },
        { who: 'player', text: `Right. Which fabric goes on the table?`, choice: choices },
      ]);
    } catch { pick = null; }
    this.picking = false;
    if (this.disposed || this.state !== 'active') return;
    if (!pick) { this.sewKit(true); return; } // no dialogue available: sew the right fabric
    if (pick === `f${this.fabricIdx[this.idx]}`) this.sewKit(true);
    else this.sewKit(false);
  }

  private sewKit(right: boolean) {
    if (this.state !== 'active') return;
    const fast = this.kitT < FAST_PAY_S;
    if (!right) {
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      this.game.hud.toast('WRONG FABRIC!', `Not what the client asked - -${SPOT_COST} seconds, sew it again`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      if (this.timeLeft <= 0) this.finish(false, 'Out of time - the seams gave you away');
      return;
    }
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.idx++;
    this.kits.handles[this.idx - 1].setVisible(false);
    this.game.bus.emit('cash', { amount: pay, reason: 'disguise kit sewn' });
    this.game.hud.toast(`KIT ${this.idx}/4 SEWN`, `+${pay} dollars${fast ? ' (fast double)' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= this.order.length) { this.ring.setVisible(false); this.setHud(''); this.getaway.start(() => this.finish(true), () => this.finish(false, 'The getaway failed')); }
    else { this.kitT = 0; this.markTarget(); }
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.getaway.stop();
    this.state = 'idle';
    if (ok) {
      const wasWanted = this.game.wanted.level > 0;
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'undercover tailor complete' });
      if (wasWanted) this.game.wanted.addHeat(-100);
      this.game.bus.emit('mission', { kind: 'pass', id: 'undercover-tailor' });
      this.game.hud.toast('CREW DRESSED', `All 4 kits - bonus +${PAY.big} dollars${wasWanted ? ' - one star cleared' : ''}`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'undercover-tailor' });
      this.game.hud.toast('SEWING RUN FAILED', why || 'Out of time');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    this.dynGroup.visible = false;
    this.kits.visible = false;
    this.ring.setVisible(false);
  }

  private updateInspector(dt: number) {
    const ins = this.inspector;
    if (!ins) return;
    const [tx, tz] = WAYPOINTS[this.inspectorWp];
    const o = ins.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.inspectorWp = (this.inspectorWp + 1) % WAYPOINTS.length; return; }
    const speed = 1.9;
    o.position.x += (dx / dist) * speed * dt;
    o.position.z += (dz / dist) * speed * dt;
    o.position.y = this.ground(o.position.x, o.position.z);
    o.rotation.y = Math.atan2(dx, dz);
    try { ins.play('walk', 0); } catch { /* clip loading */ }
    // 1 Hz inspector check, active runs only.
    this.spotAcc += dt;
    if (this.spotAcc < 1 || this.state !== 'active' || this.spotCd > 0) return;
    this.spotAcc = 0;
    const p = this.game.player.position;
    if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < SPOT_R) {
      this.spotCd = 3;
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      this.game.wanted.addHeat(25);
      this.game.hud.toast('INSPECTOR CAUGHT YOU', `-${SPOT_COST} seconds, +25 heat`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      if (this.timeLeft <= 0) this.finish(false, 'The inspector caught you');
    }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.spotCd > 0) this.spotCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Run over');
      this.setHud('');
      return;
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar;
    const inter = (this.game as any).interact;
    if (this.state === 'active') {
      this.timeLeft -= dt;
      this.kitT += dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the clients left'); return; }
      const [lx, lz] = STATIONS[this.order[this.idx]];
      this.setHud(`KIT ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left - ${FABRICS[this.fabricIdx[this.idx]].name}${this.kitT < FAST_PAY_S ? ` - fast double ${Math.ceil(FAST_PAY_S - this.kitT)}s` : ''}`);
      this.blip.x = lx; this.blip.z = lz;
      this.game.frameBlips.push(this.blip);
      if (camFar) return;
      this.updateInspector(dt);
      if (inter && !this.game.player.vehicle && !this.picking && Math.hypot(p.x - lx, p.z - lz) < SEW_R) {
        inter.offer({
          id: 'undercover-tailor-sew', x: lx, y: 1, z: lz, r: SEW_R, priority: 8, hold: HOLD_S,
          label: `Hold to sew kit ${this.idx + 1}/4 - ${this.kitT < FAST_PAY_S ? PAY.petty * 2 : PAY.petty} dollars`,
          act: () => void this.askFabric(),
        });
      }
      return;
    }
    if (camFar) { this.setHud(''); return; }
    const open = this.hoursOpen();
    if (!open) {
      this.setHud(`TAILOR ${OPEN_H}:00-${CLOSE_H}:00`);
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
        inter.offer({ id: 'undercover-tailor-closed', x: CX, y: 1, z: CZ, r: START_R, priority: 3,
          label: `Tailor open ${OPEN_H}:00-${CLOSE_H}:00`, act: () => this.game.hud.toast('TAILOR CLOSED', `Disguise runs run ${OPEN_H}:00-${CLOSE_H}:00`) });
      }
      return;
    }
    this.ensureInspector();
    this.updateInspector(dt);
    if (this.cooldown > 0) { this.setHud(`TAILOR - resting (${Math.ceil(this.cooldown)}s)`); return; }
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push(this.blip);
    this.setHud(`TAILOR - sew 4 disguise kits, bank ${PAY.big} dollars`);
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      inter.offer({ id: 'undercover-tailor-start', x: CX, y: 1, z: CZ, r: START_R, priority: 7,
        label: `Start sewing run - 4 kits, ${PAY.big} dollars`, act: () => this.startRun() });
    }
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    if (this.inspector) { this.group.remove(this.inspector.object); this.inspector = null; }
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    this.ring.remove();
    this.kits.dispose();
    this.hud?.remove();
    delete (this.game as any).undercoverTailor;
  }
}
