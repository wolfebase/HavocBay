/**
 * S182 — The Underwater Mail Room: sort the tide mail, three metres down.
 * A submerged 14 x 8 m sorting chamber on the seabed at (262, -4, 715),
 * south of the pier. Swim down through the flooded hatch ring at the
 * surface, then walk the flooded floor (frozen-player manual movement,
 * same contract as the Kelp Cellar). Inside: a sorting table with 6
 * numbered mail slots, a bubbling post box, a flooded desk lamp, crates
 * and two divers sorting on 08:00-20:00 routines. Fully procedural
 * (no CC0 downloads needed: the chamber is painted with the shared
 * dress material, which has its own procedural grime/wet hooks).
 * DO: E at the table for a 5-minute sorting shift — 8 letters arrive in
 * order, A/D picks a slot, hold E for 2 s to file (wrong slot resets
 * that letter); filing all 8 then surfacing with air to spare pays
 * 150-300 dollars, running the 5-minute air out loses the shift.
 * E at the post box: a 5 dollar stamped postcard, +10 HP, 30 s cooldown.
 * Perf: chamber in one DressKit mesh, divers + letters in two
 * InstancedMeshes, bubbles in one Points draw. Divers only animate
 * when the player is inside or swimming within 40 m of the hatch.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { Player } from '../entities/Player';
import { DressKit, sharedDressMaterial } from './DressKit';
import { mergeGeos, tint } from './Materials';

const CX = 262, CZ = 715, SEA = -0.6;
const HW = 7, HD = 4, OPEN_FROM = 8, OPEN_TO = 20;
const AIR_MAX = 300, SHIFT_TIME = 300, N_LETTERS = 8, N_SLOTS = 6, FILE_TIME = 2;
const POSTCARD = 5, POST_CD = 30;
const TABLE = { x: CX, z: CZ - 3.1 };
const POSTBOX = { x: CX + 6.2, z: CZ + 1.2 };
const HATCH = { x: CX, z: CZ };
const SLOT_COLS = [0xffd23f, 0x3ee06a, 0xff7a1a, 0x22a8ff, 0xff3aa8, 0xb478ff];
const SLOT_X: number[] = [];
for (let i = 0; i < N_SLOTS; i++) SLOT_X.push(CX - 2.5 + i * 1.0);

export class UnderwaterMailRoom implements System {
  private group = new THREE.Group();
  private hatchRing!: THREE.Mesh;
  private light!: THREE.PointLight;
  private divers!: THREE.InstancedMesh;
  private letters!: THREE.InstancedMesh;
  private bubbles!: THREE.Points;
  private bubblePos!: THREE.BufferAttribute;
  private bubbleSeed = new Float32Array(80);
  private hint: HTMLDivElement;
  private fy = -4;
  private t = 0;
  private visible = false;
  private inside = false;
  private ix = CX; private iz = CZ; private facing = Math.PI;
  private air = AIR_MAX;
  private shifting = false;
  private shiftLeft = 0;
  private filed = 0;
  private targetSlot = 0;
  private selectedSlot = 0;
  private fileProg = 0;
  private shiftDone = false;
  private postCd = 0;
  private diverPh = [0, 2.1];
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();
  private lastHint = '';

  constructor(private game: Game) {
    (game as any).mailRoom = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.fy = THREE.MathUtils.clamp(y + 0.4, -4.6, -3.4); } catch { /* seabed fallback */ }
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#bff3ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.buildKit();
    this.buildLife();
    this.game.gfx.scene.add(this.group);
  }

  debug() {
    return { active: this.inside || this.shifting, visible: this.visible, inside: this.inside, letters: this.filed, shifting: this.shifting, shiftDone: this.shiftDone, air: Math.max(0, Math.round(this.air)), open: this.open(), fy: +this.fy.toFixed(1), tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private open() { const tod = this.game.gfx.timeOfDay; return tod >= OPEN_FROM && tod < OPEN_TO; }

  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.9));
  }

  private buildKit() {
    const k = new DressKit(256);
    const fy = this.fy;
    // seabed apron + checker floor
    k.box(CX, fy - 0.5, CZ, 20, 0.5, 14, 0x5a6a62);
    for (let i = 0; i < 14; i++) for (let j = 0; j < 8; j++)
      k.box(CX - HW + 0.5 + i, fy, CZ - HD + 0.5 + j, 1, 0.06, 1, (i + j) % 2 ? 0x2e4a44 : 0x3d5f55, 0, 0.2);
    this.solid(CX, fy - 0.4, CZ, HW, 0.4, HD);
    // walls: north (sorting-table side), south, west, east (post-box side)
    for (const [u, v, w, d] of [[0, -HD, 14, 0.3], [0, HD, 14, 0.3], [-HW, 0, 0.3, 8], [HW, 0, 0.3, 8]] as [number, number, number, number][]) {
      k.box(CX + u, fy, CZ + v, w, 3.2, d, 0x2e4a44);
      k.box(CX + u, fy + 3.2, CZ + v, w, 0.15, d + 0.1, 0xc99a3f, 0, 0.5);
      this.solid(CX + u, fy, CZ + v, Math.max(w, 0.2) / 2, 1.6, Math.max(d, 0.2) / 2);
    }
    // sorting table with 6 numbered slots along the north wall
    k.box(TABLE.x, fy, TABLE.z, 7, 1.0, 0.9, 0x8a6238);
    k.box(TABLE.x, fy + 1.0, TABLE.z, 7.4, 0.07, 1.1, 0xe8ddc8, 0, 0.25);
    for (let i = 0; i < N_SLOTS; i++) {
      k.box(SLOT_X[i], fy + 1.07, TABLE.z, 0.8, 0.22, 0.7, SLOT_COLS[i], 0, 0.8);
      k.prism(SLOT_X[i], fy + 1.07, TABLE.z, 0.1, 0.5, 0x14181e, 6);
    }
    this.solid(TABLE.x, fy, TABLE.z, 3.5, 0.5, 0.5);
    // bubbling post box (east wall): big yellow box, slot + lamp
    k.box(POSTBOX.x, fy, POSTBOX.z, 1.2, 1.7, 1.0, 0xffd23f);
    k.box(POSTBOX.x, fy + 1.7, POSTBOX.z, 1.3, 0.1, 1.1, 0x14181e, 0, 0.4);
    k.lump(POSTBOX.x, fy + 1.8, POSTBOX.z, 0.12, 0.12, 0.12, 0xffe9a0, 0, 1.8);
    this.solid(POSTBOX.x, fy, POSTBOX.z, 0.65, 0.85, 0.55);
    // flooded desk lamp on a post by the table, hanging lamp bulbs
    k.prism(CX - 3.2, fy, CZ - 1.6, 0.09, 2.6, 0x39434e, 6);
    k.lump(CX - 3.2, fy + 2.6, CZ - 1.6, 0.16, 0.16, 0.16, 0xffe9a0, 0, 1.8);
    for (const u of [-2, 0, 2]) { k.prism(CX + u, fy + 3.2, CZ - 3.8, 0.05, 0.5, 0x14181e, 5); k.lump(CX + u, fy + 2.7, CZ - 3.8, 0.13, 0.13, 0.13, 0xffe9a0, 0, 1.6); }
    // crates, barrels, pipes along the south wall
    for (const [u, v, c] of [[-5.5, 3.2, 0x8a6238], [-4.3, 3.2, 0x5a4020], [4.6, 3.2, 0x6a7a84], [5.8, 3.2, 0x8a6238]] as [number, number, number][]) {
      k.box(CX + u, fy, CZ + v, 1.1, 1.1, 1.1, c);
      this.solid(CX + u, fy, CZ + v, 0.55, 0.55, 0.55);
    }
    k.prism(CX - 6.2, fy, CZ - 1, 0.45, 1.2, 0x6a5a3a, 10);
    k.prism(CX - 6.2, fy, CZ - 0.1, 0.45, 1.2, 0x5a4a30, 10);
    k.box(CX + 6.2, fy + 2.6, CZ, 0.25, 0.35, 7, 0x39434e);
    // hatch shaft from the roof down to the floor centre
    k.prism(HATCH.x, fy, HATCH.z, 0.9, 3.2, 0x39434e, 12);
    k.prism(HATCH.x, fy + 3.2, HATCH.z, 1.15, 0.35, 0xc9d2da, 12);
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      k.lump(CX + Math.cos(a) * 7.1, fy + 0.25, CZ + Math.sin(a) * 4.1, 0.1, 0.1, 0.1, 0xffe9a0, 0, 1.6);
    }
    k.flush(this.group, 'mail-room', sharedDressMaterial(), 600, false);
    // glass roof panel over the chamber
    const roof = new THREE.Mesh(new THREE.BoxGeometry(14.2, 0.1, 8.2),
      mats.std({color: 0x9fd8e8, transparent: true, opacity: 0.14, roughness: 0.08, metalness: 0.4, side: THREE.DoubleSide, depthWrite: false }));
    roof.position.set(CX, fy + 3.25, CZ); roof.name = 'mail-room-roof'; roof.renderOrder = 3;
    this.group.add(roof);
    // warm lamp light (one pooled light, adopted by LightBudget)
    this.light = new THREE.PointLight(0xffd9a0, 1.1, 18, 1.6);
    this.light.position.set(CX, fy + 2.4, CZ);
    this.group.add(this.light);
    // surface hatch ring: pulsing beacon you dive in through
    this.hatchRing = new THREE.Mesh(new THREE.RingGeometry(2.6, 3.1, 36).rotateX(-Math.PI / 2),
      mats.basic({color: 0x57e6ff, transparent: true, opacity: 0.7, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.hatchRing.position.set(HATCH.x, SEA + 0.15, HATCH.z); this.hatchRing.name = 'mail-room-hatch';
    this.group.add(this.hatchRing);
    // bubbles rising from the post box
    const bp = new Float32Array(80 * 3);
    for (let i = 0; i < 80; i++) { this.bubbleSeed[i] = Math.random() * 10; bp[i * 3] = POSTBOX.x; bp[i * 3 + 1] = fy + 1; bp[i * 3 + 2] = POSTBOX.z; }
    this.bubblePos = new THREE.BufferAttribute(bp, 3);
    this.bubbles = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', this.bubblePos),
      new THREE.PointsMaterial({ color: 0xbfefff, size: 0.14, transparent: true, opacity: 0.75, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.bubbles.name = 'mail-room-bubbles';
    this.group.add(this.bubbles);
  }

  private buildLife() {
    // 2 divers: tank body + head, one merged instanced mesh
    const body = new THREE.CylinderGeometry(0.22, 0.3, 1.35, 8);
    const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 0.9, 0);
    this.divers = new THREE.InstancedMesh(mergeGeos([tint(body, 0xffffff), tint(head, 0xf0c8a0)], true),
      mats.std({vertexColors: true, roughness: 0.75 }), 2);
    this.divers.name = 'mail-room-divers'; this.divers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.divers.setColorAt(0, this.col.setHex(0x22a8ff));
    this.divers.setColorAt(1, this.col.setHex(0xff7a1a));
    if (this.divers.instanceColor) this.divers.instanceColor.needsUpdate = true;
    this.group.add(this.divers);
    // 8 letters on the sorting table; the current one glows
    const geo = new THREE.BoxGeometry(0.42, 0.03, 0.3);
    this.letters = new THREE.InstancedMesh(geo, mats.std({roughness: 0.6, emissive: 0xffffff, emissiveIntensity: 0.15 }), N_LETTERS);
    this.letters.name = 'mail-room-letters'; this.letters.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.letters);
    this.placeLetters();
  }

  private placeLetters() {
    for (let i = 0; i < N_LETTERS; i++) {
      const x = CX - 3.1 + (i % 4) * 1.05, z = TABLE.z + (i < 4 ? -0.22 : 0.22);
      this.dummy.position.set(x, this.fy + 1.12, z);
      this.dummy.rotation.set(0, (i % 2 ? 0.4 : -0.3), 0);
      this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.letters.setMatrixAt(i, this.dummy.matrix);
      this.letters.setColorAt(i, this.col.setHex(i === this.filed ? 0x7dff8a : 0xf2ead0));
    }
    if (this.letters.instanceColor) this.letters.instanceColor.needsUpdate = true;
    this.letters.instanceMatrix.needsUpdate = true;
  }

  private enter() {
    this.inside = true; this.ix = HATCH.x; this.iz = HATCH.z; this.facing = Math.PI;
    this.air = AIR_MAX; this.shifting = false; this.shiftDone = false; this.filed = 0; this.fileProg = 0;
    this.placeLetters();
    this.game.player.frozen = true;
    this.game.player.velocity.set(0, 0, 0);
    (this.game as any).swimming && ((this.game as any).swimming.swimming = false);
    this.game.bus.emit('toast', { big: 'THE UNDERWATER MAIL ROOM', small: 'Dive in - the tide post waits below' });
  }

  private exit(paid: boolean) {
    const wasShifting = this.shifting, done = this.shiftDone, airLeft = this.air;
    this.inside = false; this.shifting = false; this.shiftDone = false; this.fileProg = 0;
    this.game.player.frozen = false;
    this.game.player.velocity.set(0, 0, 0);
    this.game.player.teleport(new THREE.Vector3(HATCH.x, SEA + 0.2, HATCH.z + 8));
    if (paid && done && airLeft > 0 && !wasShifting) {
      const amount = 150 + Math.floor(Math.random() * 151);
      this.game.bus.emit('cash', { amount, reason: 'underwater mail room shift' });
      this.game.bus.emit('toast', { big: 'MAIL SORTED', small: `${amount} dollars - surfaced with air to spare` });
    } else if (wasShifting) {
      this.game.bus.emit('toast', { big: 'SHIFT ABANDONED', small: 'The letters drift back - no pay' });
    } else {
      this.game.bus.emit('toast', { big: 'BACK ABOVE WATER', small: 'The tide keeps the post box full' });
    }
    this.setHint('');
  }

  private heal(n: number) { this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + n); }

  private tickLife() {
    // divers: one patrols table <-> post box, one circles the room (08:00-20:00 routines)
    const open = this.open();
    this.divers.visible = open;
    if (open) {
      for (let i = 0; i < 2; i++) {
        const ph = this.t * 0.28 + this.diverPh[i];
        let x: number, z: number, yaw: number;
        if (i === 0) { const s = Math.sin(ph); x = CX + s * 5.5; z = CZ - 1.6 + Math.cos(ph) * 0.6; yaw = Math.cos(ph) * 1.1; }
        else { x = CX + Math.cos(ph * 1.3) * 5.2; z = CZ + Math.sin(ph * 1.3) * 2.8; yaw = -ph * 1.3; }
        this.dummy.position.set(x, this.fy + 0.9 + Math.sin(this.t * 1.6 + this.diverPh[i]) * 0.12, z);
        this.dummy.rotation.set(Math.sin(this.t * 1.3 + i * 2) * 0.15, yaw, 0);
        this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
        this.divers.setMatrixAt(i, this.dummy.matrix);
      }
      this.divers.instanceMatrix.needsUpdate = true;
    }
    // bubbles rise from the post box and reset
    for (let i = 0; i < 80; i++) {
      const age = (this.t * 0.7 + this.bubbleSeed[i]) % 4;
      this.bubblePos.setXYZ(i, POSTBOX.x + Math.sin(age * 3 + i) * 0.3, this.fy + 1.8 + age * 0.9, POSTBOX.z + Math.cos(age * 2.4 + i) * 0.3);
    }
    this.bubblePos.needsUpdate = true;
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  update(dt: number) {
    if (dt <= 0) return;
    this.t += dt;
    const p = this.game.player.position;
    const nearSite = Math.hypot(p.x - CX, p.z - CZ) < 600;
    this.visible = nearSite || this.inside;
    this.group.visible = this.visible;
    if (this.visible) {
      const pulse = 1 + Math.sin(this.t * 2.4) * 0.12;
      this.hatchRing.scale.set(pulse, 1, pulse);
      this.light.intensity = this.open() ? 1.1 + Math.sin(this.t * 2.1) * 0.12 : 0.25;
      if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#57e6ff' });
      // divers only animate when inside or swimming within 40 m of the hatch
      if (this.inside || (this.game.city.isWater(p.x, p.z) && Math.hypot(p.x - HATCH.x, p.z - HATCH.z) < 40)) this.tickLife();
      else this.divers.visible = false;
    }
    this.postCd -= dt;
    if (this.inside && (this.game as any).dead) { this.inside = false; this.shifting = false; this.game.player.frozen = false; }
    if (this.inside) {
      const inp = this.game.input;
      if (inp.down('KeyA')) this.facing += 2.2 * dt;
      if (inp.down('KeyD')) this.facing -= 2.2 * dt;
      const fwd = (inp.down('KeyW') ? 1 : 0) - (inp.down('KeyS') ? 1 : 0);
      if (fwd) {
        this.ix += Math.sin(this.facing) * fwd * 2.4 * dt;
        this.iz += Math.cos(this.facing) * fwd * 2.4 * dt;
        this.ix = THREE.MathUtils.clamp(this.ix, CX - HW + 0.8, CX + HW - 0.8);
        this.iz = THREE.MathUtils.clamp(this.iz, CZ - HD + 0.8, CZ + HD - 0.8);
      }
      this.game.player.body.setTranslation({ x: this.ix, y: this.fy + Player.HALF_H + Player.RADIUS, z: this.iz }, true);
      this.game.player.position.set(this.ix, this.fy, this.iz);
      this.game.player.velocity.set(0, 0, 0);
      this.game.player.facing = this.facing;
      this.air -= dt;
      if (this.air <= 0) {
        this.air = 0;
        if (this.shifting) { this.game.bus.emit('toast', { big: 'AIR GONE', small: 'The shift drowns - no pay' }); this.shifting = false; this.shiftDone = false; }
        else this.game.bus.emit('toast', { big: 'AIR GONE', small: 'Surface before the next dive' });
        this.exit(false);
        return;
      }
      this.updateInside(dt);
      return;
    }
    if (!nearSite) { this.setHint(''); return; }
    if (!this.game.player.vehicle && p.y > SEA - 2.5 && Math.hypot(p.x - HATCH.x, p.z - HATCH.z) < 4.5) {
      if (!this.open()) this.setHint('MAIL ROOM — OPEN 08:00-20:00');
      else {
        this.setHint('E — Dive through the flooded hatch (Underwater Mail Room)');
        if (this.game.input.pressed('KeyE')) this.enter();
      }
      return;
    }
    this.setHint('');
  }

  private d(x: number, z: number) { return Math.hypot(this.ix - x, this.iz - z); }

  private updateInside(dt: number) {
    if (this.shifting) {
      this.shiftLeft -= dt;
      if (this.d(TABLE.x, TABLE.z) > 3.2 || this.shiftLeft <= 0 || !this.open()) {
        this.shifting = false; this.fileProg = 0;
        this.game.bus.emit('toast', { big: 'SHIFT OVER', small: `${this.filed}/${N_LETTERS} letters filed - no pay` });
        this.setHint(''); return;
      }
      const inp = this.game.input;
      if (inp.pressed('KeyA')) this.selectedSlot = (this.selectedSlot + N_SLOTS - 1) % N_SLOTS;
      if (inp.pressed('KeyD')) this.selectedSlot = (this.selectedSlot + 1) % N_SLOTS;
      if (inp.down('KeyE')) {
        this.fileProg += dt;
        if (this.fileProg >= FILE_TIME) {
          this.fileProg = 0;
          if (this.selectedSlot === this.targetSlot) {
            this.filed++;
            this.game.bus.emit('toast', { big: `LETTER ${this.filed}/${N_LETTERS}`, small: this.filed >= N_LETTERS ? 'All filed - surface to bank it!' : 'Filed - next letter, A/D to pick a slot' });
            this.placeLetters();
            if (this.filed >= N_LETTERS) { this.shifting = false; this.shiftDone = true; }
            else { this.targetSlot = Math.floor(Math.random() * N_SLOTS); this.selectedSlot = 0; }
          } else {
            this.game.bus.emit('toast', { big: 'WRONG SLOT', small: 'That letter drifts back - read the colour again' });
          }
        }
      } else this.fileProg = Math.max(0, this.fileProg - dt * 2);
      if (this.shifting) this.setHint(`SORTING  ${Math.ceil(this.shiftLeft)} s · letter ${this.filed + 1}/${N_LETTERS} · next slot ${this.targetSlot + 1} · picked ${this.selectedSlot + 1}/${N_SLOTS} — hold E to file (${Math.floor((this.fileProg / FILE_TIME) * 100)}%)`);
      return;
    }
    if (!this.open()) { this.setHint('MAIL ROOM — CLOSED (08:00-20:00)'); return; }
    if (this.d(HATCH.x, HATCH.z) < 2.2) {
      this.setHint(this.shiftDone ? `E — Surface and bank the shift (air ${Math.ceil(this.air)} s)` : 'E — Surface through the hatch');
      if (this.game.input.pressed('KeyE')) this.exit(true);
      return;
    }
    if (this.d(TABLE.x, TABLE.z) < 2.8) {
      this.setHint(this.shiftDone ? 'SHIFT COMPLETE — surface at the hatch to bank it' : 'E — Sorting shift (5 min, file 8 letters, 150-300 dollars)');
      if (!this.shiftDone && this.game.input.pressed('KeyE')) {
        this.shifting = true; this.shiftLeft = SHIFT_TIME; this.filed = 0; this.fileProg = 0;
        this.targetSlot = Math.floor(Math.random() * N_SLOTS); this.selectedSlot = 0;
        this.placeLetters();
        this.game.bus.emit('toast', { big: 'SORTING SHIFT STARTED', small: 'A/D to pick a slot, hold E for 2 s to file each letter' });
      }
      return;
    }
    if (this.d(POSTBOX.x, POSTBOX.z) < 2.4) {
      if (this.postCd > 0) this.setHint('POSTCARD — ON COOLDOWN');
      else {
        this.setHint(`E — Stamped postcard · ${POSTCARD} dollars · +10 HP`);
        if (this.game.input.pressed('KeyE')) {
          if (this.game.player.cash < POSTCARD) this.game.bus.emit('toast', { big: 'THE POST BOX', small: `A postcard is ${POSTCARD} dollars` });
          else { this.game.bus.emit('cash', { amount: -POSTCARD, reason: 'underwater mail room postcard' }); this.heal(10); this.postCd = POST_CD; this.game.bus.emit('toast', { big: 'POSTCARD POSTED', small: '+10 HP - it will arrive by tide' }); }
        }
      }
      return;
    }
    this.setHint('');
  }
}
