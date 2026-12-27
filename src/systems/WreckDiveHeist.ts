/**
 * S947 - Sunken Wreck Dive. A merged wreck hull (4 m high, top at y -1.5)
 * lies fully under water on the bay floor at (210, 675) in 4 m of water,
 * 09:00-17:00. Dive in for 4 minutes of air (+60 s per blipped
 * air bubble), crack 4 cargo holds in order (hold 1.5 s each, PAY.petty each)
 * for PAY.big. A current shoves the diver 3 m sideways every 20 s and a shark
 * circles each hold, darting in to cost 10 s of air. The dive shop
 * (RoomDiveShop, rental counter at -287, 287) is checked with ?. - if its
 * rental is live the dive is free of extra kit costs; otherwise the wreck
 * carries its own kit, so the dive always works. Player is depth-pinned
 * under water like RoomDiveShop's freedive, so WASD / touch stick swims.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { Player } from '../entities/Player';
import { waterHeight } from '../entities/Boat';

const CX = 210, CZ = 675;
const OPEN_H = 9, CLOSE_H = 17;
const AIR_SECS = 240, AIR_MAX = 300, BUBBLE_AIR = 60;
const DEPTH = 3.5; // metres below the surface the diver is pinned to (hull top is at y -1.5)
const HOLD_HOLD = 1.5, CURRENT_EVERY = 20, CURRENT_PUSH = 3, SHARK_BITE = 10;
const HOLD_OFF: [number, number][] = [[-15, -11], [1, -15], [15, -7], [2, 14]];
const BUBBLE_OFF: [number, number][] = [[-7, -16], [10, 2], [-12, 8], [9, 16]];
const HOLD_COLS = [0xffd23f, 0x35e8ff, 0xff6a4a, 0x9ae84a];

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, rotY = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (rotY) g.rotateY(rotY);
  return paint(g.translate(x, y, z), hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 8): THREE.BufferGeometry {
  return paint(new THREE.CylinderGeometry(rt, rb, h, seg).toNonIndexed().translate(x, y, z), hex);
}

export class WreckDiveHeist implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private sharkGroup = new THREE.Group();
  private entryRing!: InstHandle;
  private holdHandles: InstHandle[] = [];
  private bubbleHandles: InstHandle[] = [];
  private sharkRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#35e8ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private diving = false;
  private air = AIR_SECS;
  private target = 0;
  private cracked: boolean[] = [false, false, false, false];
  private bubblesTaken: boolean[] = [false, false, false, false];
  private currentT = CURRENT_EVERY;
  private currentDir = 1;
  private sharkAngle = 0;
  private holdT = 0; // seconds on current hold
  private biteCd = 0;
  private surfY = 0;
  private tmpV = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).wreckDiveHeist = this;
    this.group.name = 'sunken-wreck-dive';
    this.game.gfx.scene.add(this.group);
    this.buildWreck();
    this.buildShark();
    this.entryRing = inst.add('ring', { x: CX, y: 0.15, z: CZ, scale: 3.2, color: 0x35e8ff, owner: this.group });
    inst.add('pole', { x: CX + 3.4, y: 0, z: CZ, sy: 2.4, sx: 0.16, sz: 0.16, color: 0xffd23f, owner: this.group });
    inst.add('orb', { x: CX + 3.4, y: 2.6, z: CZ, scale: 0.35, color: 0xffd23f, owner: this.group });
    for (let i = 0; i < 4; i++) {
      const [dx, dz] = HOLD_OFF[i];
      this.holdHandles.push(inst.add('box', { x: CX + dx, y: -DEPTH + 1, z: CZ + dz, sx: 2.4, sy: 2, sz: 2, color: HOLD_COLS[i], owner: this.group }));
      const [bx, bz] = BUBBLE_OFF[i];
      this.bubbleHandles.push(inst.add('orb', { x: CX + bx, y: -DEPTH + 1, z: CZ + bz, scale: 0.7, color: 0x9ae8ff, owner: this.group }));
    }
    this.sharkRing = inst.add('ringThin', { x: CX, y: -DEPTH + 0.1, z: CZ, scale: 2.4, color: 0xff4444, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bdf3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.diving) this.endDive(false, 'Wiped out - the wreck keeps its cargo.'); });
  }

  private buildWreck() {
    // Hull spans y -5.5 .. -1.5: exactly 4 m high, top fully under water (sea level -0.6).
    const b = -5.5;
    const parts: THREE.BufferGeometry[] = [
      box(26, 2.2, 8, 0, b + 1.1, 0, 0x6b4a26),          // hull
      box(24, 0.5, 7.4, 0, b + 2.45, 0, 0x8a6a3a),       // deck
      box(26.6, 0.7, 8.6, 0, b + 0.35, 0, 0x3a2c1a),      // keel / silt skirt
      box(7, 1.7, 6.4, -6, b + 3.05, 0, 0x5a3f22),        // forward hold
      box(7, 1.7, 6.4, 6, b + 3.05, 0, 0x4a3620),         // aft hold
      box(3.2, 1.2, 4, 0, b + 2.9, 0, 0x6b4a26),           // mid cabin
      box(0.35, 1.4, 0.35, -9, b + 3.3, 0, 0x2c2c2c),      // mast stub
      box(0.35, 1.4, 0.35, 9, b + 3.3, 0, 0x2c2c2c),
      box(4.5, 0.18, 0.18, -9, b + 3.85, 0, 0x8a8f96),     // yard
      box(4.5, 0.18, 0.18, 9, b + 3.85, 0, 0x8a8f96),
      cyl(0.9, 1.1, 3, -13.4, b + 1.2, 0, 0x3a2c1a),      // bow prow
      box(2, 1.2, 2, -3, b + 0.6, 2.6, 0x7a5a34),         // sunken crates
      box(1.8, 1.1, 1.8, 3.5, b + 0.55, -2.6, 0x8a6a3a),
      box(1.6, 1.0, 1.6, 12, b + 0.5, 2.2, 0x5a4a2e),
    ];
    for (let i = 0; i < 8; i++) parts.push(box(0.9, 0.9, 0.9, -11 + i * 3, b + 0.45, i % 2 ? 2.8 : -2.8, 0x4a4a3a)); // silt blocks
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.25 }));
    mesh.position.set(CX, 0, CZ);
    mesh.rotation.y = 0.35;
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.name = 'sunken-wreck-hull';
    this.group.add(mesh);
  }

  private buildShark() {
    const parts: THREE.BufferGeometry[] = [
      paint(new THREE.SphereGeometry(1, 12, 8).toNonIndexed().scale(2.6, 0.55, 0.55).translate(0, 0, 0), 0x5a7a8a),
      paint(new THREE.ConeGeometry(0.5, 1.6, 8).toNonIndexed().rotateZ(-Math.PI / 2).translate(-3.1, 0, 0), 0x4a6a7a),
      paint(new THREE.ConeGeometry(0.55, 1.2, 8).toNonIndexed().rotateZ(Math.PI / 2).translate(3, 0.4, 0), 0x4a6a7a),
      box(0.2, 1, 0.5, 0.4, 0.7, 0, 0xe8e8e8),
      box(0.7, 0.25, 0.4, 1.6, -0.45, 0, 0xd8d8d8),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.3 }));
    mesh.castShadow = false;
    mesh.name = 'wreck-shark';
    this.sharkGroup.add(mesh);
    this.sharkGroup.name = 'wreck-shark-group';
    this.sharkGroup.visible = false;
    this.group.add(this.sharkGroup);
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private holdPos(i: number): [number, number] { const [dx, dz] = HOLD_OFF[i]; return [CX + dx, CZ + dz]; }

  private startDive() {
    if (this.diving || !this.open()) return;
    // Dive shop rental (if streamed in) means the kit is already paid for; otherwise the wreck carries its own.
    const shop = this.game.feature<{ debug?: () => { rental?: boolean } }>('RoomDiveShop');
    const rented = shop?.debug?.()?.rental === true;
    this.diving = true;
    this.air = AIR_SECS;
    this.target = 0; this.holdT = 0; this.currentT = CURRENT_EVERY; this.currentDir = 1;
    this.biteCd = 0; this.sharkAngle = 0;
    this.cracked = [false, false, false, false];
    this.bubblesTaken = [false, false, false, false];
    this.game.player.teleport(this.tmpV.set(CX, 0.4, CZ + 6));
    this.game.bus.emit('mission', { kind: 'start', id: 'sunken-wreck-dive', text: 'Crack 4 cargo holds before the air runs out' });
    this.game.bus.emit('toast', { big: 'DIVE!', small: rented ? 'Kit already rented - crack 4 holds' : `Wreck kit ready - crack 4 holds, finish +${PAY.big} dollars` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.tmpV.set(CX, 1, CZ) });
  }

  private crackHold() {
    if (!this.diving || this.target >= 4 || this.cracked[this.target]) return;
    const i = this.target;
    this.cracked[i] = true;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'wreck cargo hold cracked' });
    this.game.bus.emit('crime', { kind: 'wreck-heist', heat: 30, position: this.game.player.position.clone() });
    try { this.game.wanted.addHeat(30); } catch { /* wanted optional */ }
    this.game.bus.emit('toast', { big: `HOLD ${i + 1} CRACKED`, small: `+${PAY.petty} dollars - ${i + 1}/4` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
    this.target++;
    this.holdT = 0;
    if (this.target >= 4) this.finishDive();
  }

  private grabBubble(i: number) {
    if (!this.diving || this.bubblesTaken[i] || this.air >= AIR_MAX) return;
    this.bubblesTaken[i] = true;
    this.air = Math.min(AIR_MAX, this.air + BUBBLE_AIR);
    this.game.bus.emit('toast', { big: 'AIR BUBBLE', small: `+${BUBBLE_AIR} seconds of air` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: this.game.player.position.clone() });
  }

  private finishDive() {
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'sunken wreck heist complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'sunken-wreck-dive' });
    this.game.bus.emit('toast', { big: 'WRECK CLEARED!', small: `All 4 holds - +${PAY.big} dollars` });
    this.endDive(true, '');
  }

  private endDive(done: boolean, msg: string) {
    if (!this.diving) return;
    this.diving = false;
    if (!done) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'sunken-wreck-dive' });
      if (msg) this.game.bus.emit('toast', { big: 'SURFACED', small: msg });
    }
    this.game.player.teleport(this.tmpV.set(CX, 0.4, CZ + 8));
    this.cracked = [false, false, false, false];
    this.bubblesTaken = [false, false, false, false];
    this.target = 0;
  }

  private pinDepth() {
    const p = this.game.player.position;
    const surf = waterHeight(p.x, p.z, this.game.time);
    this.surfY = surf;
    this.game.player.body.setTranslation({ x: p.x, y: surf - DEPTH + Player.HALF_H + Player.RADIUS, z: p.z }, true);
    this.game.player.position.y = surf - DEPTH;
    this.game.player.velocity.y = 0;
  }

  private pushByCurrent() {
    const b = this.game.player.body.translation();
    this.game.player.body.setTranslation({ x: b.x + this.currentDir * CURRENT_PUSH, y: b.y, z: b.z }, true);
    this.currentDir = -this.currentDir;
    this.game.bus.emit('toast', { big: 'CURRENT!', small: `Shoved ${CURRENT_PUSH} m sideways` });
  }

  private sharkRadius(): number {
    // Circles the hold, then darts in once per cycle (18 s) to try to reach the diver.
    const t = this.holdT % 18;
    if (t < 9) return 6;
    if (t < 12) return 6 - (t - 9) * 2;      // dart in to 0
    if (t < 15) return (t - 12) * 2;         // dart back out to 6
    return 6;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    this.group.visible = camD2 < 400 * 400 || this.diving;
    if (!this.group.visible) { this.setHud(''); return; }
    const p = this.game.player.position;
    const pulse = 1 + Math.sin(this.game.time * 3) * 0.12;
    this.entryRing.set(CX, 0.15, CZ, 3.2 * pulse);
    this.entryRing.setVisible(!this.diving);
    // Holds / bubbles markers.
    for (let i = 0; i < 4; i++) {
      const [hx, hz] = this.holdPos(i);
      const showHold = this.diving && !this.cracked[i];
      this.holdHandles[i].setVisible(showHold);
      if (showHold) this.holdHandles[i].setTRS(hx, -DEPTH + 1 + Math.sin(this.game.time * 2 + i) * 0.15, hz, 2.4, 2, 2);
      const [bx, bz] = BUBBLE_OFF[i];
      const showBub = this.diving && !this.bubblesTaken[i];
      this.bubbleHandles[i].setVisible(showBub);
      if (showBub) this.bubbleHandles[i].setTRS(CX + bx, -DEPTH + 1 + Math.sin(this.game.time * 2.4 + i * 2) * 0.3, CZ + bz, 0.7, 0.7, 0.7);
    }
    if (!this.diving) {
      if (this.open() && !this.game.dead && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 5) {
        (this.game as any).interact?.offer({
          id: 'wreck-dive', x: CX, y: 1, z: CZ, r: 5, priority: 5,
          label: `Dive the sunken wreck - 4 holds, finish +${PAY.big} dollars`,
          act: () => this.startDive(),
        });
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#35e8ff';
        this.game.frameBlips.push(this.blip);
      }
      this.sharkGroup.visible = false;
      this.sharkRing.setVisible(false);
      this.setHud(this.open() ? 'SUNKEN WRECK - dive at (210, 675) - 4 holds, finish big payout' : `SUNKEN WRECK - closed (hours ${OPEN_H}:00-${CLOSE_H}:00)`);
      return;
    }
    // ---- diving ----
    this.pinDepth();
    this.air -= dt;
    this.holdT += dt;
    if (this.biteCd > 0) this.biteCd -= dt;
    this.currentT -= dt;
    if (this.currentT <= 0) { this.currentT = CURRENT_EVERY; this.pushByCurrent(); }
    // Shark circles the current hold and darts in periodically.
    const [hx, hz] = this.holdPos(Math.min(this.target, 3));
    this.sharkAngle += dt * (Math.PI * 2 / 40);
    const r = this.sharkRadius();
    const sx = hx + Math.cos(this.sharkAngle) * r, sz = hz + Math.sin(this.sharkAngle) * r;
    this.sharkGroup.visible = true;
    this.sharkGroup.position.set(sx, this.surfY - DEPTH + 0.4, sz);
    this.sharkGroup.rotation.y = -this.sharkAngle + Math.PI / 2;
    this.sharkRing.setVisible(true);
    this.sharkRing.set(sx, this.surfY - DEPTH + 0.15, sz, 1.4 + Math.sin(this.game.time * 4) * 0.2);
    if (this.biteCd <= 0 && Math.hypot(p.x - sx, p.z - sz) < 3) {
      this.biteCd = 5; this.air -= SHARK_BITE;
      this.game.bus.emit('toast', { big: 'SHARK BITE!', small: `-${SHARK_BITE} seconds of air - move off the hold` });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.tmpV.set(sx, 1, sz) });
    }
    // Blip + offers: current hold, plus any air bubble in reach.
    if (this.target < 4 && !this.cracked[this.target]) {
      this.blip.x = hx; this.blip.z = hz; this.blip.color = '#ffd23f';
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && !this.game.player.vehicle && Math.hypot(p.x - hx, p.z - hz) < 4.5) {
        (this.game as any).interact?.offer({
          id: 'wreck-hold', x: hx, y: -DEPTH + 1, z: hz, r: 4.5, priority: 6, hold: HOLD_HOLD,
          label: `Crack hold ${this.target + 1}/4 - hold to work - +${PAY.petty} dollars`,
          act: () => this.crackHold(),
        });
      }
    }
    for (let i = 0; i < 4; i++) {
      if (this.bubblesTaken[i]) continue;
      const [bx, bz] = BUBBLE_OFF[i];
      if (Math.hypot(p.x - (CX + bx), p.z - (CZ + bz)) < 3.5) {
        (this.game as any).interact?.offer({
          id: `wreck-bubble-${i}`, x: CX + bx, y: -DEPTH + 1, z: CZ + bz, r: 3.5, priority: 4,
          label: `Air bubble - +${BUBBLE_AIR} seconds`,
          act: () => this.grabBubble(i),
        });
      }
    }
    const mm = Math.floor(Math.max(0, this.air) / 60), ss = Math.floor(Math.max(0, this.air) % 60);
    this.setHud(`AIR ${mm}:${String(ss).padStart(2, '0')} - hold ${Math.min(this.target + 1, 4)}/4 - holds cracked ${this.cracked.filter((c) => c).length}/4 - bubbles ${this.bubblesTaken.filter((c) => c).length}/4 - watch the shark`);
    if (this.air <= 0) { this.air = 0; this.endDive(false, 'Out of air - surfaced empty-handed.'); }
  }

  busy(): boolean { return this.diving; }

  debug() {
    return {
      active: this.diving || this.group.visible, visible: this.group.visible,
      diving: this.diving, air: +Math.max(0, this.air).toFixed(1), target: this.target,
      cracked: this.cracked.join(','), bubbles: this.bubblesTaken.join(','),
      open: this.open(), tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  dispose() {
    this.disposed = true;
    if (this.diving) { this.diving = false; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.entryRing.remove();
    for (const h of this.holdHandles) h.remove();
    for (const h of this.bubbleHandles) h.remove();
    this.sharkRing.remove();
    this.hud?.remove();
    delete (this.game as any).wreckDiveHeist;
  }
}
