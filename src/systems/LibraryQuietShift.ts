/**
 * S685 - Library Quiet Shift: shush, shelf, bank.
 * Extends RoomLibrary (41, 205; desk 36.5, 199.6 - derived from game.library?.debug()
 * x/z, falling back to (41, 41) when the room is not present). An interact.offer
 * at the desk starts a 3-minute quiet shift: 5 blipped bookstack shelves in a
 * shuffled order, hold to work 1 s to re-shelf each for PAY.petty, finishing
 * all 5 pays PAY.job. One noisy visitor ped shouts once mid-shift: hold to
 * work 1 s to shush them, or lose 10 s when the shout window runs out.
 * Hours 08:00-20:00. One blip, one ped, one ring; idle when no shift is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const SHIFT_SECONDS = 180;
const SHUSH_WINDOW = 15;
const NEAR = 300;
const COUNT = 5;
const BOOK_COLS = [0x7a2f2f, 0x2f4a6d, 0x2e6b4a, 0xd9b24a, 0x4a3a6b, 0xb85a2a];
// Shelf offsets from the library centre (41, 205): just off the 3 bookstacks
// at local x -9, 0 and +9, z -4.5, so the player can reach every one.
const SHELF_OFF: [number, number][] = [
  [-7.4, -7.5], [-1.4, -2.5], [1.6, -7.5], [7.4, -2.5], [-7.4, 1.5],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}

export class LibraryQuietShift implements System {
  static anchor = { x: 41, z: 205, r: 60 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private orb!: InstHandle;
  private blip: Blip = { x: 41, z: 205, color: '#7fe8f0', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private done = 0;
  private timeLeft = 0;
  private order: number[] = [0, 1, 2, 3, 4];
  private shifts = 0;
  private shelfX: number[] = [];
  private shelfZ: number[] = [];
  // Desk / library centre, resolved from game.library when present.
  private deskX = 41;
  private deskZ = 41;
  private libX = 41;
  private libZ = 41;
  private resolved = false;
  // Noisy visitor: created once, hidden until the shout.
  private ped: CharacterModel | null = null;
  private pedX = 0;
  private pedZ = 0;
  private shouted = false;
  private shouting = false;
  private shoutLeft = 0;
  private shoutAt = 35;

  constructor(private game: Game) {
    (game as any).libraryQuietShift = this;
    this.group.name = 'library-quiet-shift';
    this.game.gfx.scene.add(this.group);
    this.resolveSpot();
    this.build();
    this.ring = inst.add('ring', { x: this.deskX, y: 0.24, z: this.deskZ + 1.4, scale: 2.2, color: 0x2ad8e8, owner: this.group, visible: false });
    this.orb = inst.add('orb', { x: 0, y: 2.1, z: 0, scale: 0.3, color: 0xff5a3a, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#b8f4ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false, 'You went down mid-shift'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'quiet-shift', name: 'QUIET SHIFT', glyph: 'Q', bg: '#1f8a96',
        rows: () => [
          { t: 'Library Quiet Shift', s: this.active ? `Shelf ${this.done + 1}/${COUNT} - ${Math.ceil(this.timeLeft)}s left` : '3 minutes, 5 shelves, one loud visitor', c: '#7fe8f0' },
          { t: 'Start a shift', s: this.active ? 'Shift live' : `Finish pays ${PAY.job} dollars`, act: () => this.startShift() },
        ],
      });
    } catch { /* phone optional */ }
    const ped = new CharacterModel(MODELS.woman);
    try { ped.applyLook(randomLook('casual', true, () => 0.31)); } catch { /* default look */ }
    ped.object.visible = false;
    ped.whenReady.then(() => { try { ped.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.group.add(ped.object);
    this.ped = ped;
    this.pedX = this.libX + 4.5;
    this.pedZ = this.libZ - 2.4;
  }

  private libraryInfo(): { x: number; z: number } | null {
    try {
      const d = (this.game as any).library?.debug?.();
      if (d && Number.isFinite(d.x) && Number.isFinite(d.z)) return { x: d.x, z: d.z };
    } catch { /* room may be gone */ }
    return null;
  }

  private resolveSpot(): boolean {
    const info = this.libraryInfo();
    if (!info) return false;
    // RoomLibrary: deskPos = (CX - 4.5, CZ - 5.4), room centre (CX, CZ).
    this.libX = info.x; this.libZ = info.z;
    this.deskX = info.x - 4.5; this.deskZ = info.z - 5.4;
    this.resolved = true;
    return true;
  }

  private recomputeShelves() {
    this.shelfX = []; this.shelfZ = [];
    for (const [ox, oz] of SHELF_OFF) { this.shelfX.push(this.libX + ox); this.shelfZ.push(this.libZ + oz); }
  }

  private build() {
    this.recomputeShelves();
    const parts: THREE.BufferGeometry[] = [];
    // Quiet-shift trolley south of the desk: frame, 3 tiers, books, SHHH board.
    const tx = this.deskX + 2.4, tz = this.deskZ + 1.4;
    for (const dx of [-0.7, 0.7]) for (const dz of [-0.3, 0.3]) part(parts, new THREE.BoxGeometry(0.07, 0.85, 0.07), 0x3a3f46, tx + dx, 0.62, tz + dz);
    for (const y of [0.25, 0.55, 0.85]) part(parts, new THREE.BoxGeometry(1.6, 0.05, 0.7), 0x7a5a38, tx, y, tz);
    for (let i = 0; i < 8; i++) part(parts, new THREE.BoxGeometry(0.09, 0.24, 0.16), BOOK_COLS[i % BOOK_COLS.length], tx - 0.68 + i * 0.19, y2(i), tz - 0.1);
    function y2(i: number) { return i < 4 ? 0.43 : 0.73; }
    part(parts, new THREE.BoxGeometry(1.3, 0.55, 0.06), 0x1f8a96, tx, 1.55, tz - 0.35);
    part(parts, new THREE.BoxGeometry(1.14, 0.4, 0.03), 0xd8f4ff, tx, 1.55, tz - 0.31);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
      mesh.name = 'quiet-shift-trolley'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 20; }

  private startShift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    if (!this.open()) { this.game.hud.toast('QUIET SHIFT', 'Library quiet shifts run 08:00-20:00'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - this.deskX, p.z - (this.deskZ + 1.4)) > 6) { this.game.hud.toast('QUIET SHIFT', 'Go to the library desk first'); return; }
    this.active = true; this.done = 0; this.timeLeft = SHIFT_SECONDS;
    this.order = [0, 1, 2, 3, 4];
    for (let i = this.order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = this.order[i]; this.order[i] = this.order[j]; this.order[j] = t;
    }
    this.shouted = false; this.shouting = false; this.shoutLeft = 0;
    this.shoutAt = 30 + Math.random() * 20;
    this.showCurrent();
    this.game.bus.emit('mission', { kind: 'start', id: 'library-quiet-shift', text: 'Re-shelf 5 shelves - keep it quiet' });
    this.game.hud.toast('QUIET SHIFT', `5 shelves in 3 minutes - finish pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private currentShelf() { return this.order[this.done] ?? 0; }

  private showCurrent() {
    const s = this.currentShelf();
    this.blip.x = this.shelfX[s]; this.blip.z = this.shelfZ[s];
    this.blip.color = this.shouting ? '#ff5a3a' : '#7fe8f0'; this.blip.size = 9;
    this.ring.set(this.blip.x, 0.24, this.blip.z, 1.6); this.ring.setColor(this.shouting ? 0xff5a3a : 0x7fe8f0); this.ring.setVisible(true);
  }

  private reshelf() {
    if (!this.active || this.shouting) return;
    const s = this.currentShelf();
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'library re-shelf' });
    this.game.hud.toast(`SHELF ${this.done + 1}/${COUNT}`, `+${PAY.petty} dollars - books back in line`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.done++;
    if (this.done >= COUNT) { this.finishShift(); return; }
    this.showCurrent();
  }

  private shout() {
    this.shouting = true; this.shoutLeft = SHUSH_WINDOW;
    this.pedX = this.libX + 4.5; this.pedZ = this.libZ - 2.4;
    if (this.ped) { this.ped.object.position.set(this.pedX, 0.18, this.pedZ); this.ped.object.rotation.y = Math.PI; this.ped.object.visible = true; }
    this.orb.set(this.pedX, 2.1, this.pedZ, 0.35); this.orb.setVisible(true);
    this.blip.x = this.pedX; this.blip.z = this.pedZ; this.blip.color = '#ff5a3a'; this.blip.size = 10;
    this.game.hud.toast('NOISY VISITOR!', 'Hold to work 1 s to shush them - or lose 10 s');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private shush() {
    if (!this.active || !this.shouting) return;
    this.shouting = false; this.shoutLeft = 0;
    if (this.ped) this.ped.object.visible = false;
    this.orb.setVisible(false);
    this.game.hud.toast('SHH...', 'Visitor quieted. Back to the shelves.');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showCurrent();
  }

  private finishShift() {
    this.shifts++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'library quiet shift complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'library-quiet-shift', text: `5 shelves re-shelved - +${PAY.job} dollars` });
    this.game.hud.toast('SHIFT BANKED!', `5 shelves re-shelved - +${PAY.job} dollars`);
    this.endShift(true);
  }

  private endShift(ok = false, why = '') {
    if (!this.active) return;
    this.active = false; this.shouting = false; this.shoutLeft = 0;
    this.ring.setVisible(false); this.orb.setVisible(false);
    if (this.ped) this.ped.object.visible = false;
    this.setHud('');
    if (!ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'library-quiet-shift', text: why }); this.game.hud.toast('SHIFT OVER', why); }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, shelved: this.done, count: COUNT,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      shouting: this.shouting, shouted: this.shouted, shifts: this.shifts,
      open: this.open(), deskX: Math.round(this.deskX), deskZ: Math.round(this.deskZ),
      x: this.libX, z: this.libZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    if (!this.resolved) this.resolveSpot(); // library may stream in after us
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - this.libX, cam.z - this.libZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) return;
    const p = this.game.player.position;
    if (!this.active) {
      this.ring.set(this.deskX + 2.4, 0.24, this.deskZ + 1.4, 2.2 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setColor(0x2ad8e8); this.ring.setVisible(camNear && this.open());
      if (camNear) { this.blip.x = this.deskX; this.blip.z = this.deskZ; this.blip.color = '#2ad8e8'; this.blip.size = 8; this.game.frameBlips.push(this.blip); }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - this.deskX) ** 2 + (p.z - (this.deskZ + 1.4)) ** 2 < 36) {
        if (this.open()) {
          (this.game as any).interact?.offer({
            id: 'library-quiet-shift-start', x: this.deskX, y: 1, z: this.deskZ + 1.4, r: 4.5, priority: 4,
            label: `Start quiet shift - 5 shelves, finish pays ${PAY.job} dollars`,
            act: () => this.startShift(),
          });
        } else {
          this.setHud('QUIET SHIFT - 08:00-20:00 - the library is quiet for now');
        }
      } else this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (!this.shouted && SHIFT_SECONDS - this.timeLeft >= this.shoutAt) { this.shouted = true; this.shout(); }
    if (this.shouting) {
      this.shoutLeft -= dt;
      this.orb.set(this.pedX, 2.1 + Math.sin(this.game.time * 8) * 0.12, this.pedZ, 0.35 + Math.sin(this.game.time * 8) * 0.08);
      this.ring.set(this.pedX, 0.24, this.pedZ, 1.6 + Math.sin(this.game.time * 6) * 0.2);
      if (this.shoutLeft <= 0) {
        this.shouting = false;
        if (this.ped) this.ped.object.visible = false;
        this.orb.setVisible(false);
        this.timeLeft -= 10;
        this.game.hud.toast('TOO LOUD!', 'The shout cost 10 seconds');
        this.showCurrent();
      }
    }
    if (this.timeLeft <= 0) { this.endShift(false, `Out of time on shelf ${this.done + 1} of ${COUNT}`); return; }
    this.game.frameBlips.push(this.blip);
    if (!this.shouting) this.ring.set(this.blip.x, 0.24, this.blip.z, 1.6 + Math.sin(this.game.time * 5) * 0.2);
    const nearTarget = (p.x - this.blip.x) ** 2 + (p.z - this.blip.z) ** 2 < 12.25;
    if (nearTarget && !this.game.dead && !this.game.player.vehicle) {
      if (this.shouting) {
        (this.game as any).interact?.offer({
          id: 'library-quiet-shift-shush', x: this.pedX, y: 1.3, z: this.pedZ, r: 3.5, priority: 6, hold: 1,
          label: `Shush the visitor - hold to work - ${Math.ceil(Math.max(0, this.shoutLeft))}s left`,
          act: () => this.shush(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'library-quiet-shift-shelf', x: this.blip.x, y: 1.3, z: this.blip.z, r: 3.5, priority: 5, hold: 1,
          label: `Re-shelf ${this.done + 1}/${COUNT} - hold to work, +${PAY.petty} dollars`,
          act: () => this.reshelf(),
        });
      }
    }
    if (this.ped?.object.visible && Math.hypot(cam.x - this.pedX, cam.z - this.pedZ) < 120) {
      try { this.ped.update(dt); } catch { /* not ready yet */ }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.shouting
      ? `NOISY VISITOR - SHUSH THEM - ${Math.ceil(Math.max(0, this.shoutLeft))}s left - ${this.done}/${COUNT} shelved`
      : `SHELF ${this.done + 1}/${COUNT} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - this.blip.x, p.z - this.blip.z))}m to the shelf`);
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.shouting = false;
    try { this.ring.remove(); this.orb.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).libraryQuietShift;
  }
}
