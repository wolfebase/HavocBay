/**
 * S1514 / S2179 / S2241 - Barrel Chain: set it up, light it once.
 * The fun is G6 chain reaction with memory: the player lays a LINE of
 * 8 barrels in order on a 60 s clock (head first, each next barrel
 * joins the one before it) and must ARM every barrel with an offer -
 * grey is unarmed, red is armed. Light the head with one interact
 * offer (R4) and step back. The head burns on a 2 s fuse; each pop
 * lights only the NEXT barrel in the line on a 1-2 s fuse drawn from
 * their spacing (near first), so the chain always runs in order.
 * An unarmed barrel in the line breaks the chain at that barrel and
 * costs a 10 s cooldown, and so does a gap over 6.8 m between
 * neighbours - the rampage is about the set-up, not the timer.
 * Barrel n pays PAY.petty x n; a chain of 5 banks PAY.gig. Arena
 * (177, 344) on the pavement east of street x = 164, 10:00-20:00, phone app kept.
 * Sign and crates stand on the pavement facing the street; barrels show only while a run is on.
 * Perf: one inst barrel batch + one disc batch (R3), one blip, fuses
 * tick 1 Hz, ground heights sampled only when a barrel is placed,
 * early return past 300 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';

const CX = 177, CZ = 344; // pavement east of street x = 164 (12 m off the centre line)
const NEAR = 300;
const TOTAL = 8, ARM_SECONDS = 60, LEAD = 10, LIGHT_WINDOW = 20;
const FUSE_HEAD = 2, MISFIRE_GAP = 6.8, COOLDOWN = 10;
const PLACE_RADIUS = 28, PLACE_MIN_DIST = 1.4;
// Display line only (idle preview at the sign): [along, perp] metres
// from the head. The real line is whatever the player lays, in order.
const LAYOUT: [number, number][] = [[0, 0], [3.6, 1.3], [3.4, -1.3], [7.0, 1.6], [6.8, -1.6], [10.4, 1.3], [10.2, -1.3], [17.0, -1.6]];
// Reused for sound positions only: AudioEngine reads it synchronously.
const _audioPos = new THREE.Vector3();

const RED = 0xd83a2a, ORANGE = 0xf2b705, DARK = 0x2a2c30, WHITE = 0xe8e6de, GREY = 0x7a7f85;
const COL_STAND = new THREE.Color(RED);
const COL_BURNING = new THREE.Color(ORANGE);
const COL_GONE = new THREE.Color(0x8a4a2a);
const COL_OUT = new THREE.Color(GREY);

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  list.push(tint(g.translate(x, y, z).toNonIndexed(), hex));
}

export class BarrelChainRampage implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private barrels!: InstBatch;
  private discs!: InstBatch;
  private ring!: InstHandle;
  private beacon!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff5a1a', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private pos: { x: number; z: number }[] = []; // current line, head first
  private gy: number[] = new Array(TOTAL).fill(0);
  private centerGy = 0.18;
  private disposed = false;
  private phase: 'idle' | 'placing' | 'chaining' = 'idle';
  private state: number[] = new Array(TOTAL).fill(0); // 0 unarmed, 4 armed, 1 burning, 2 gone, 3 knocked out of line
  private fuse: number[] = new Array(TOTAL).fill(0);
  private placed: boolean[] = new Array(TOTAL).fill(false); // barrel has been laid by the player
  private armed: boolean[] = new Array(TOTAL).fill(false); // barrel has been armed (red) - grey is unarmed
  private parent: number[] = new Array(TOTAL).fill(-1); // previous barrel in the line, -1 for the head
  private placedCount = 0;
  private timeLeft = 0;
  private chain = 0; // barrels exploded in the current chain
  private gigBanked = false;
  private misfires = 0;
  private cooldown = 0; // 10 s after a misfire
  private acc = 0;
  private wins = 0;
  private bestChain = 0;
  private _dummy = new THREE.Object3D();

  constructor(private game: Game) {
    (game as any).barrelChainRampage = this;
    this.group.name = 'barrel-chain-rampage';
    game.gfx.scene.add(this.group);
    this.centerGy = this.ground(CX, CZ);
    this.buildDressing();
    this.barrels = inst.batch(prop('barrelUnit'), TOTAL, { owner: this.group, base: new THREE.Matrix4().makeScale(0.36, 0.95, 0.36), color: RED });
    this.discs = inst.batch('disc', TOTAL, { owner: this.group, base: new THREE.Matrix4().makeScale(1.1, 1, 1.1), color: RED });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: RED, owner: this.group, visible: false });
    this.beacon = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.4, sy: 18, sz: 1.4, color: RED, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.layoutLine(CX, CZ + LEAD, 0); // hidden until a run starts: barrels show only while playing
    this.barrels.visible = false; this.discs.visible = false;
    this.load();
    game.bus.on('playerDied', () => { if (!this.disposed) this.endChain(false, 'You went down mid-rampage'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'barrel-chain', name: 'BARRELS', glyph: 'B', bg: '#a62c1c',
        rows: () => [
          { t: 'Barrel Chain Rampage', s: this.phase === 'placing' ? `LINE ${this.placedCount}/8, ARMED ${this.armedCount()} - ${Math.ceil(this.timeLeft)}s left` : this.phase === 'chaining' ? `CHAIN x${this.chain}!` : '10:00-20:00, lay and arm a line', c: '#ff8a5a' },
          { t: 'Lay 8 barrels in a line', s: this.phase === 'idle' ? `60s to place and arm, keep gaps under 6.8m, chain of 5 pays ${PAY.gig} dollars` : 'Line is being laid', act: () => this.startPlacing() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private armedCount(): number { let n = 0; for (let i = 0; i < this.placedCount; i++) if (this.armed[i]) n++; return n; }

  private ground(x: number, z: number): number {
    try { const v = this.game.city.heightAt(x, z); if (Number.isFinite(v)) return v; } catch { /* fallback */ }
    return 0.18;
  }
  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 20; }

  private buildDressing() {
    const gy = this.centerGy;
    const parts: THREE.BufferGeometry[] = [];
    // Sign on the pavement facing west toward street x = 164: posts and board at
    // x = CX - 2 (11 m off the centre line), board runs along z, 7.4 m wide.
    // Crates behind the sign, on the pavement (x >= CX + 1, z >= CZ - 5).
    part(parts, new THREE.BoxGeometry(0.25, 4.2, 0.25), DARK, CX - 2, gy + 2.1, CZ - 3);
    part(parts, new THREE.BoxGeometry(0.25, 4.2, 0.25), DARK, CX - 2, gy + 2.1, CZ + 3);
    part(parts, new THREE.BoxGeometry(0.2, 2.2, 7.4), RED, CX - 2, gy + 3.6, CZ);
    part(parts, new THREE.BoxGeometry(0.24, 0.35, 7.4), ORANGE, CX - 2, gy + 4.6, CZ);
    for (let i = 0; i < 4; i++) part(parts, new THREE.BoxGeometry(1.2, 0.9, 1.2), WHITE, CX + 1, gy + 0.45, CZ - 5 + i * 2.2);
    for (let i = 0; i < 3; i++) part(parts, new THREE.BoxGeometry(1.2, 0.9, 1.2), DARK, CX + 3.2, gy + 1.35, CZ - 3 + i * 2.2);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
      mesh.name = 'barrel-chain-sign'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  // Lay 8 barrels as a straight display line from (x, z) along yaw,
  // snapped to a street axis, all armed. Called on build and on reset
  // (the real line is whatever the player lays, in order).
  private layoutLine(x: number, z: number, yaw: number) {
    const snapped = Math.abs(Math.sin(yaw)) >= Math.abs(Math.cos(yaw)) ? (Math.sin(yaw) > 0 ? Math.PI / 2 : -Math.PI / 2) : (Math.cos(yaw) > 0 ? 0 : Math.PI);
    const dx = Math.sin(snapped), dz = Math.cos(snapped);
    const px_ = -dz, pz_ = dx; // perpendicular
    this.pos.length = 0;
    this.placed.fill(true); this.armed.fill(true); this.parent.fill(-1);
    for (let i = 0; i < TOTAL; i++) {
      const [along, perp] = LAYOUT[i];
      this.pos.push({ x: x + dx * along + px_ * perp, z: z + dz * along + pz_ * perp });
      this.gy[i] = this.ground(this.pos[i].x, this.pos[i].z);
      if (i > 0) this.parent[i] = i - 1; // a line: each barrel follows the previous one
    }
    this.placedCount = TOTAL;
    this.state.fill(4); this.fuse.fill(0);
    this.refreshBarrels();
  }
  // Only on state change / placement - never per frame.
  private setBarrel(i: number) {
    const d = this._dummy, p = this.pos[i], gy = this.gy[i], s = this.state[i];
    if (!p || !this.placed[i]) { // not laid yet: invisible in both batches
      d.position.set(0, -10, 0); d.rotation.set(0, 0, 0); d.scale.set(0.05, 0.05, 0.05); d.updateMatrix();
      this.barrels.setMatrixAt(i, d.matrix); this.barrels.setColorAt(i, COL_GONE);
      this.discs.setMatrixAt(i, d.matrix); this.discs.setColorAt(i, COL_GONE);
      return;
    }
    if (s === 0 || s === 4) { d.position.set(p.x, gy, p.z); d.rotation.set(0, (i % 5) * 0.4, 0); d.scale.set(1, 1, 1); }
    else if (s === 1) { d.position.set(p.x, gy, p.z); d.rotation.set(0.25, 0, 0.25); d.scale.set(1.15, 1.1, 1.15); }
    else if (s === 3) { d.position.set(p.x + 0.35, gy, p.z + 0.15); d.rotation.set(Math.PI / 2, 0, 0.3); d.scale.set(1, 1, 1); }
    else { d.position.set(p.x, gy, p.z); d.rotation.set(0, 0, 0); d.scale.set(0.05, 0.05, 0.05); }
    d.updateMatrix();
    this.barrels.setMatrixAt(i, d.matrix);
    this.barrels.setColorAt(i, s === 4 ? COL_STAND : s === 1 ? COL_BURNING : s === 3 || s === 0 ? COL_OUT : COL_GONE);
    d.position.set(p.x, gy + 0.03, p.z); d.rotation.set(0, 0, 0); d.scale.set(1, 1, 1); d.updateMatrix();
    this.discs.setMatrixAt(i, d.matrix);
    this.discs.setColorAt(i, s === 4 ? COL_STAND : s === 1 ? COL_BURNING : s === 3 || s === 0 ? COL_OUT : COL_GONE);
  }
  private refreshBarrels() { for (let i = 0; i < TOTAL; i++) this.setBarrel(i); }

  private startPlacing() {
    if (this.disposed || this.phase !== 'idle' || this.game.dead) return;
    if (this.cooldown > 0) { this.game.hud.toast('MISFIRE COOLDOWN', `${Math.ceil(this.cooldown)}s before you can lay a new line`); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 24) { this.game.hud.toast('BARREL CHAIN', 'Go to the sign at the start ring first'); return; }
    if (!this.openHours()) { this.game.hud.toast('BARREL CHAIN CLOSED', 'Trees run 10:00-20:00'); return; }
    this.pos.length = 0;
    this.placed.fill(false); this.armed.fill(false); this.parent.fill(-1); this.state.fill(0); this.fuse.fill(0);
    this.placedCount = 0; this.chain = 0; this.gigBanked = false; this.misfires = 0; this.acc = 0;
    this.refreshBarrels();
    this.phase = 'placing'; this.timeLeft = ARM_SECONDS;
    this.barrels.visible = true; this.discs.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'barrel-chain-rampage', text: `Lay a line of 8 barrels in ${ARM_SECONDS}s, arm every one, keep gaps under ${MISFIRE_GAP}m` });
    this.game.hud.toast('LAY THE LINE!', `Place barrel 1 of 8 here, then arm it - ${ARM_SECONDS}s, gaps over ${MISFIRE_GAP}m break the chain`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  // Place one barrel at the player, unarmed (grey). A line: it joins
  // the barrel placed just before it, whatever direction you walked.
  private placeBarrel() {
    if (this.disposed || this.phase !== 'placing' || this.game.dead || this.placedCount >= TOTAL) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > PLACE_RADIUS) { this.game.hud.toast('TOO FAR FROM THE ARENA', `Stay within ${PLACE_RADIUS}m of the sign`); return; }
    for (let j = 0; j < this.placedCount; j++) {
      if ((p.x - this.pos[j].x) ** 2 + (p.z - this.pos[j].z) ** 2 < PLACE_MIN_DIST * PLACE_MIN_DIST) {
        this.game.hud.toast('TOO CLOSE', 'Step a bit further from that barrel'); return;
      }
    }
    const i = this.placedCount;
    const prevDist = i > 0 ? Math.hypot(p.x - this.pos[i - 1].x, p.z - this.pos[i - 1].z) : 0;
    this.pos.push({ x: p.x, z: p.z });
    this.gy[i] = this.ground(p.x, p.z);
    this.placed[i] = true; this.armed[i] = false; this.state[i] = 0; this.fuse[i] = 0;
    this.parent[i] = i - 1; // the line: previous barrel only
    this.placedCount++;
    this.setBarrel(i);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5, position: _audioPos.set(p.x, 1, p.z) }); } catch { /* optional */ }
    if (this.placedCount >= TOTAL) {
      this.timeLeft = LIGHT_WINDOW; // light window replaces the place clock
      this.game.hud.toast('LINE LAID!', `Arm every barrel (${this.armedCount()}/${TOTAL} armed), then light the head - chain of 5 pays ${PAY.gig} dollars`);
      return;
    }
    if (i > 0 && prevDist > MISFIRE_GAP) {
      this.game.hud.toast('GAP TOO WIDE!', `Barrel ${i + 1} is ${prevDist.toFixed(1)}m from barrel ${i} - the chain will break there`);
    } else {
      this.game.hud.toast(`BARREL ${i + 1} DOWN`, `Arm it (grey to red) - ${TOTAL - this.placedCount} to place, ${Math.ceil(this.timeLeft)}s left`);
    }
  }

  // Arm one placed barrel: grey -> red. An unarmed barrel in the line
  // breaks the chain when the blast reaches it.
  private armBarrel(i: number) {
    if (this.disposed || this.phase !== 'placing' || this.game.dead) return;
    if (i < 0 || i >= this.placedCount || this.armed[i] || this.state[i] !== 0) return;
    this.armed[i] = true; this.state[i] = 4; this.setBarrel(i);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: _audioPos.set(this.pos[i].x, 1, this.pos[i].z) }); } catch { /* optional */ }
    this.game.hud.toast(`BARREL ${i + 1} ARMED`, this.armedCount() === this.placedCount ? 'All placed barrels armed - keep laying or light the head' : `${this.placedCount - this.armedCount()} placed barrel(s) still grey`);
  }

  // Light the head barrel: a 2 s fuse, then the line runs in order.
  private lightHead() {
    if (this.disposed || this.phase !== 'placing' || this.placedCount < 2 || this.state[0] === 1 || this.state[0] === 2) return;
    this.phase = 'chaining'; this.chain = 0; this.gigBanked = false; this.misfires = 0; this.acc = 0;
    this.state[0] = 1; this.fuse[0] = FUSE_HEAD; this.setBarrel(0);
    this.game.hud.toast('FUSE LIT!', this.armed[0] ? '2 seconds - step back and watch it run down the line' : '2 seconds - but the head is UNARMED, it will break!');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5, position: _audioPos.set(this.pos[0].x, 1, this.pos[0].z) }); } catch { /* optional */ }
  }
  private explode(i: number) {
    if (!this.armed[i]) { // the blast reaches an unarmed barrel: the chain breaks here
      this.state[i] = 3; this.fuse[i] = 0; this.setBarrel(i); this.misfires++;
      this.game.hud.toast('UNARMED!', `Barrel ${i + 1} was never armed - chain broke, ${COOLDOWN}s cooldown`);
      this.endChain(this.gigBanked, `Barrel ${i + 1} was never armed - chain broke`);
      return;
    }
    this.state[i] = 2; this.fuse[i] = 0; this.setBarrel(i);
    this.chain++;
    const pay = PAY.petty * this.chain; // verified pay rule: barrel n pays PAY.petty x n
    this.game.bus.emit('cash', { amount: pay, reason: 'barrel chain x' + this.chain });
    this.game.shake = Math.max(this.game.shake, 0.05 + this.chain * 0.01);
    this.game.bus.emit('explosion', { position: new THREE.Vector3(this.pos[i].x, 1, this.pos[i].z), radius: 6 });
    try { this.game.wanted?.addHeat?.(8); } catch { /* optional */ }
    try { (this.game as any).pedestrians?.scare?.(_audioPos.set(this.pos[i].x, 1, this.pos[i].z), 25); } catch { /* optional */ }
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_heavy_000.ogg', { volume: 0.6, position: _audioPos.set(this.pos[i].x, 1, this.pos[i].z) }); } catch { /* optional */ }
    if (!this.gigBanked && this.chain >= 5) {
      this.gigBanked = true;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'barrel chain of 5' });
      this.game.hud.toast('CHAIN OF 5!', '+' + PAY.gig + ' dollars banked');
    } else {
      this.game.hud.toast('CHAIN x' + this.chain, '+' + pay + ' dollars');
    }
    const next = i + 1; // the line runs in order: only the next barrel is woken
    if (next >= this.placedCount) { this.endChain(this.gigBanked, 'Chain spent - ' + this.chain + '/' + this.placedCount); return; }
    const dist = Math.hypot(this.pos[next].x - this.pos[i].x, this.pos[next].z - this.pos[i].z);
    if (dist > MISFIRE_GAP) { // gap over 6.8 m: fuse cannot jump it
      this.state[next] = 3; this.setBarrel(next); this.misfires++;
      this.game.hud.toast('MISFIRE!', `Gap of ${dist.toFixed(1)}m - barrel ${next + 1} never lights, ${COOLDOWN}s cooldown`);
      this.endChain(this.gigBanked, `Gap of ${dist.toFixed(1)}m - barrel ${next + 1} never lights`);
      return;
    }
    if (!this.armed[next]) { // unarmed in the line: knock it out and break the chain
      this.state[next] = 3; this.setBarrel(next); this.misfires++;
      this.game.hud.toast('UNARMED!', `Barrel ${next + 1} was never armed - chain broke, ${COOLDOWN}s cooldown`);
      this.endChain(this.gigBanked, `Barrel ${next + 1} was never armed - chain broke`);
      return;
    }
    this.state[next] = 1; this.fuse[next] = dist <= 4 ? 1 : 2; this.setBarrel(next); // near first, verified fuse rule
  }
  // 1 Hz fuse check (R14): fuses are whole seconds, so a near next
  // barrel (1 s) pops before a far one (2 s) and the line runs in order.
  private stepChain(d: number) {
    if (this.phase !== 'chaining') return;
    this.acc += d;
    if (this.acc < 1) return;
    this.acc = 0;
    const burningNow: number[] = []; // snapshot: barrels woken this tick wait for the next
    for (let i = 0; i < TOTAL; i++) if (this.state[i] === 1) burningNow.push(i);
    for (const i of burningNow) {
      if (this.state[i] !== 1) continue;
      this.fuse[i] -= 1;
      if (this.fuse[i] <= 0) { this.explode(i); if (this.phase !== 'chaining') return; }
    }
    let burning = false;
    for (let i = 0; i < TOTAL; i++) if (this.state[i] === 1) { burning = true; break; }
    if (!burning) this.endChain(this.gigBanked, this.misfires > 0 ? `${this.misfires} misfire(s) - gap over ${MISFIRE_GAP}m` : 'Chain spent - ' + this.chain + '/' + TOTAL);
  }
  private endChain(ok: boolean, why = '') {
    if (this.phase === 'idle') return;
    this.phase = 'idle';
    this.ring.setVisible(false); this.beacon.setVisible(false); this.discs.visible = false;
    if (this.misfires > 0) this.cooldown = COOLDOWN;
    this.bestChain = Math.max(this.bestChain, this.chain);
    this.setHud('');
    if (ok) {
      this.wins++; this.save();
      this.game.bus.emit('mission', { kind: 'pass', id: 'barrel-chain-rampage', text: 'Chain of 5+ - +' + PAY.gig + ' dollars banked' });
      this.game.hud.toast('CHAIN BANKED!', this.chain + '/' + TOTAL + ' barrels - +' + PAY.gig + ' dollars');
      try { this.game.wanted?.addHeat?.(-25); } catch { /* optional */ }
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'barrel-chain-rampage', text: why || 'Chain over' });
      this.game.hud.toast('CHAIN OVER', why || 'No chain this time');
    }
    // Reset to a fresh armed display line at the sign so the next place is one tap.
    this.layoutLine(CX, CZ + LEAD, 0);
    this.barrels.visible = false; this.discs.visible = false;
  }
  private resetLine() { this.endChain(false, 'Line cleared'); }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camDx = cam.x - CX, camDz = cam.z - CZ;
    if (camDx * camDx + camDz * camDz > NEAR * NEAR) { // over 300 m: hide, let clocks run
      this.group.visible = false;
      this.barrels.visible = false; this.discs.visible = false;
      this.ring.setVisible(false); this.beacon.setVisible(false);
      this.setHud('');
      if (this.cooldown > 0) this.cooldown = Math.max(0, this.cooldown - d);
      if (this.phase === 'placing') { this.timeLeft -= d; if (this.timeLeft <= 0) this.endChain(false, this.placedCount >= TOTAL ? 'Out of time - light window closed' : 'Out of time - line fizzled'); }
      else if (this.phase === 'chaining') this.stepChain(d);
      return;
    }
    this.group.visible = true;
    this.barrels.visible = true;
    const p = this.game.player.position;
    const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 576;

    if (this.phase === 'idle') {
      if (this.cooldown > 0) this.cooldown = Math.max(0, this.cooldown - d);
      this.blip.x = CX; this.blip.z = CZ;
      this.blip.color = this.openHours() ? '#ff5a1a' : '#888888'; this.blip.size = 9;
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && near && this.cooldown <= 0) {
        (this.game as any).interact?.offer({
          id: 'barrel-chain-start', x: CX, y: 1, z: CZ, r: 14, priority: 4, vehicleOk: true,
          label: this.openHours() ? 'Lay and arm an 8-barrel line - 60s to place, keep gaps under ' + MISFIRE_GAP + 'm, chain of 5 pays ' + PAY.gig + ' dollars' : 'Barrel Chain closed - open 10:00-20:00',
          act: () => this.startPlacing(),
        });
      }
      this.ring.set(CX, this.centerGy + 0.06, CZ, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setVisible(true); this.beacon.setVisible(false);
      this.barrels.visible = false; this.discs.visible = false;
      this.setHud(this.cooldown > 0 ? `MISFIRE COOLDOWN - ${Math.ceil(this.cooldown)}s` : near ? 'BARREL CHAIN - lay a line, arm every barrel, light the head - chain of 5 pays ' + PAY.gig + ' dollars - chains ' + this.wins : '');
      return;
    }

    if (this.phase === 'placing') {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.endChain(false, this.placedCount >= TOTAL ? 'Out of time - light window closed' : 'Out of time - line fizzled'); return; }
      if (this.game.dead) { this.endChain(false, 'You went down mid-rampage'); return; }
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ff5a1a'; this.blip.size = 11;
      this.game.frameBlips.push(this.blip);
      this.discs.visible = true;
      this.ring.set(p.x, this.centerGy + 0.06, p.z, 1.6 + Math.sin(this.game.time * 5) * 0.25);
      this.ring.setVisible(true);
      if (this.placedCount > 0) { // beacon marks the head you will light
        this.beacon.setTRS(this.pos[0].x, this.gy[0], this.pos[0].z, 1.4, 18, 1.4); this.beacon.setVisible(true);
      } else this.beacon.setVisible(false);
      if (!this.game.dead) {
        if (this.placedCount < TOTAL) {
          (this.game as any).interact?.offer({
            id: 'barrel-chain-place', x: p.x, y: 1, z: p.z, r: 3.5, priority: 5, vehicleOk: true,
            label: 'Place barrel ' + (this.placedCount + 1) + ' of 8 here' + (this.placedCount > 0 ? ' - under ' + MISFIRE_GAP + 'm from barrel ' + this.placedCount : ' - this one is the head'), act: () => this.placeBarrel(),
          });
        }
        for (let i = 0; i < this.placedCount; i++) { // arm any grey barrel, in any order
          if (this.state[i] !== 0) continue;
          (this.game as any).interact?.offer({
            id: 'barrel-chain-arm-' + i, x: this.pos[i].x, y: 1, z: this.pos[i].z, r: 3.5, priority: 6, vehicleOk: true,
            label: 'Arm barrel ' + (i + 1) + ' (grey to red)' + (i === 0 ? ' - the head' : ' - next in line after barrel ' + i), act: () => this.armBarrel(i),
          });
        }
        if (this.placedCount >= 2) { // one light runs the whole line, in order
          (this.game as any).interact?.offer({
            id: 'barrel-chain-light', x: this.pos[0].x, y: 1, z: this.pos[0].z, r: 5, priority: 6, vehicleOk: true,
            label: 'Light the head - ' + this.armedCount() + '/' + this.placedCount + ' armed, chain runs in order', act: () => this.lightHead(),
          });
        }
        (this.game as any).interact?.offer({
          id: 'barrel-chain-clear', x: p.x, y: 1, z: p.z, r: 3.5, priority: 2, vehicleOk: true,
          label: 'Clear the line', act: () => this.resetLine(),
        });
      }
      this.setHud('LINE ' + this.placedCount + '/8 - ARMED ' + this.armedCount() + '/' + this.placedCount + ' - ' + Math.ceil(Math.max(0, this.timeLeft)) + 's - arm every grey barrel');
      return;
    }

    // chaining: one blip on the head barrel.
    const head = this.pos[0];
    this.blip.x = head.x; this.blip.z = head.z; this.blip.color = '#ff5a1a'; this.blip.size = 11;
    this.game.frameBlips.push(this.blip);
    this.ring.set(head.x, this.gy[0] + 0.06, head.z, 2.2 + Math.sin(this.game.time * 5) * 0.35);
    this.ring.setVisible(true);
    this.beacon.setTRS(head.x, this.gy[0], head.z, 1.4, 18, 1.4);
    this.beacon.setVisible(true);
    this.stepChain(d);
    if ((this.phase as string) === 'idle') return; // chain finished (endChain reset the display line)
    let nextFuse = 99;
    for (let i = 0; i < TOTAL; i++) if (this.state[i] === 1 && this.fuse[i] < nextFuse) nextFuse = this.fuse[i];
    this.setHud('CHAIN x' + this.chain + ' - ' + this.chain + '/' + TOTAL + ' - next pops in ' + (nextFuse === 99 ? 0 : nextFuse) + 's');
  }

  busy(): boolean { return this.phase !== 'idle'; }

  debug() {
    return {
      active: this.phase !== 'idle', phase: this.phase, visible: this.group.visible, chain: this.chain, total: TOTAL, placed: this.placedCount, armed: this.armedCount(), parents: this.parent.slice(0, this.placedCount),
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), wins: this.wins, bestChain: this.bestChain, gigBanked: this.gigBanked, misfires: this.misfires, cooldown: Math.round(this.cooldown * 10) / 10,
      open: this.openHours(), x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-barrel-chain') ?? '{}'); this.wins = Number(s.wins) || 0; this.bestChain = Number(s.bestChain) || 0; } catch { this.wins = 0; } }
  private save() { try { localStorage.setItem('havocbay-barrel-chain', JSON.stringify({ wins: this.wins, bestChain: this.bestChain })); } catch { /* private mode */ } }

  dispose() {
    this.disposed = true;
    this.phase = 'idle';
    try { this.barrels.dispose(); this.discs.dispose(); this.ring.remove(); this.beacon.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).barrelChainRampage;
  }
}
