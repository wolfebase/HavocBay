import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

/** Cliff Dive Rings - the entry angle is the whole dive.
 *  The fun is an angle you set in the air: a flat entry splashes through the ring, a steep entry skips over it,
 *  and only the narrow clean angle threads it - so you steer with A / D on the way down, not at the tower.
 *  A wooden tower stands on the shore at (1500, 776) with its deck 18 m over the sea, reaching out over
 *  open water; the rings hang on the dive ray south of it and every landing is in the sea.
 *  Thread 4 rings in 5 minutes for PAY.gig. A splash-through or a skip-over costs 10 s. */
const CX = 1500, BASE_Z = 776;         // tower base on the dry beach; sea is open water to the south (+z)
const PLAT_Z = 792, PLAT_Y = 17.4;     // deck centre, 18 m above SEA_Y; deck spans z 787..797 over the water
const LAUNCH_Z = PLAT_Z + 4;
const OPEN_H = 10, CLOSE_H = 18;
const ROUND_S = 300, PENALTY_S = 10, NEED = 4;
const SEA_Y = -0.6;
const NEAR = 300;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _up = new THREE.Vector3(0, 1, 0);
const _col = new THREE.Color();

interface RingDef { x: number; y: number; z: number; lo: number; hi: number; }

export class CliffDiveRings implements System {
  static anchor = { x: CX, z: BASE_Z, r: 150 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private splashH: ReturnType<typeof inst.add> | null = null;
  private diver = new THREE.Group();
  private diverBody!: THREE.Mesh;
  private gy = 7; // shore dressing ground height, sampled at the tower foot
  private ringDefs: RingDef[] = [];
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: BASE_Z, color: '#35e0ff', size: 9 };
  private active = false;          // a round is live
  private phase: 'ready' | 'falling' | 'splash' = 'ready';
  private threaded = 0;
  private timeLeft = ROUND_S;
  private splashT = 0;
  private px = CX; private py = 0; private pz = BASE_Z;
  private seaY = SEA_Y; // sampled from game.city.waterLevel over the rings; SEA_Y fallback
  private speed = 0; private angle = 40; private prevY = 0;
  private drift = 0; private windX = 0;
  private wins = 0;

  constructor(private game: Game) {
    (game as any).cliffDiveRings = this;
    this.group.name = 'cliff-dive-rings';
    try { const y = this.game.city.heightAt(CX, BASE_Z - 8); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    // Rings on the ~40 degree dive ray from the platform edge: drop d -> south d / tan(40deg).
    this.ringDefs = [
      { x: CX, y: PLAT_Y - 4, z: LAUNCH_Z + 4.8, lo: 24, hi: 56 },
      { x: CX, y: PLAT_Y - 8, z: LAUNCH_Z + 9.5, lo: 27, hi: 53 },
      { x: CX, y: PLAT_Y - 12, z: LAUNCH_Z + 14.3, lo: 30, hi: 50 },
      { x: CX, y: PLAT_Y - 16, z: LAUNCH_Z + 19.1, lo: 32, hi: 48 },
    ];
    // Guarantee every ring hangs over open water: nudge south until isWater says so.
    try {
      for (const r of this.ringDefs) { for (let n = 0; n < 12 && !this.game.city.isWater(r.x, r.z); n++) r.z += 2; }
      const w = this.game.city.waterLevel(CX, this.ringDefs[NEED - 1].z);
      if (typeof w === 'number' && Number.isFinite(w)) this.seaY = w;
    } catch { /* sea fallback */ }
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9be8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'cliffdive', name: 'CLIFF DIVE', glyph: 'D', bg: '#0e6f8f',
      rows: () => [
        { t: 'Cliff Dive Rings', s: this.active ? `${this.threaded}/${NEED} rings - ${Math.ceil(this.timeLeft)}s left` : `${OPEN_H}:00-${CLOSE_H}:00 - 4 rings pay ${PAY.gig} dollars`, c: '#9be8ff' },
        { t: 'Start a dive round', s: this.active ? 'Round live' : `${PAY.gig} dollars`, act: () => this.start() },
      ],
    });
  }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, rotZ = 0, rotY = 0) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    if (rotZ) g.rotateZ(rotZ);
    if (rotY) g.rotateY(rotY);
    g.translate(x, y, z);
    parts.push(g);
  }

  private build() {
    // Wooden dive tower: 4 legs buried to y -2 (so the slope and the sea never float it), deck at PLAT_Y
    // spanning z 787..797 - 16 m south of the dry beach base, out over open water. Merged into two meshes, one per wood tone.
    const wood: THREE.BufferGeometry[] = [], dark: THREE.BufferGeometry[] = [];
    for (const lx of [-2.6, 2.6]) for (const lz of [PLAT_Z - 4, PLAT_Z + 4]) {
      this.box(wood, 0.38, PLAT_Y + 2.2, 0.38, CX + lx, (PLAT_Y - 2) / 2, lz);
      this.box(dark, 0.55, 0.55, 0.55, CX + lx, PLAT_Y - 0.4, lz); // leg cap
      this.box(dark, 0.55, 0.55, 0.55, CX + lx, 0.4, lz); // foot block
    }
    // Deck planks along z, side beams, under-beams.
    for (let i = 0; i < 6; i++) this.box(wood, 1.1, 0.22, 10, CX - 2.75 + i * 1.1, PLAT_Y - 0.12, PLAT_Z);
    for (const lx of [-3, 3]) this.box(dark, 0.3, 0.4, 10.4, CX + lx, PLAT_Y - 0.35, PLAT_Z);
    for (const lz of [PLAT_Z - 4, PLAT_Z + 4]) this.box(dark, 6.4, 0.4, 0.3, CX, PLAT_Y - 0.35, lz);
    // Diagonal braces between legs, both faces.
    for (const lx of [-2.6, 2.6]) {
      this.box(dark, 0.22, 10, 0.22, CX + lx, 7, PLAT_Z, 0.55);
      this.box(dark, 0.22, 10, 0.22, CX + lx, 7, PLAT_Z, -0.55);
    }
    this.box(dark, 5.6, 0.22, 0.22, CX, 9, PLAT_Z); // cross strut
    // Safety rail on the north, east and west edges (open on the south dive edge).
    for (const rx of [-3, 3]) {
      this.box(dark, 0.16, 1.05, 0.16, CX + rx, PLAT_Y + 0.5, PLAT_Z - 4.8);
      this.box(dark, 0.16, 1.05, 0.16, CX + rx, PLAT_Y + 0.5, PLAT_Z + 4.8);
      this.box(dark, 0.16, 0.14, 9.8, CX + rx, PLAT_Y + 1.02, PLAT_Z);
    }
    this.box(dark, 6.2, 0.14, 0.16, CX, PLAT_Y + 1.02, PLAT_Z - 4.8);
    this.box(dark, 6.2, 0.14, 0.16, CX, PLAT_Y + 0.5, PLAT_Z - 4.8);
    // Ladder up the north face, rungs every 0.55 m.
    this.box(dark, 0.14, PLAT_Y, 0.14, CX - 0.45, PLAT_Y / 2, PLAT_Z - 5.2);
    this.box(dark, 0.14, PLAT_Y, 0.14, CX + 0.45, PLAT_Y / 2, PLAT_Z - 5.2);
    for (let y = 0.55; y < PLAT_Y; y += 0.55) this.box(wood, 0.9, 0.09, 0.09, CX, y, PLAT_Z - 5.2);
    // Shore steps / footpath slab at the ladder foot.
    this.box(dark, 3, 0.4, 3, CX, 0.2, PLAT_Z - 6.5);
    this.addMerged(wood, 0x9a6b43, 0.85);
    this.addMerged(dark, 0x5f3f26, 0.9);
    // Cyan edge line on the dive lip, and a flag pole on the deck corner.
    const lip = new THREE.Mesh(new THREE.BoxGeometry(6.2, 0.14, 0.4), mats.basic({ color: 0x35e0ff }));
    lip.position.set(CX, PLAT_Y + 0.08, PLAT_Z + 5); lip.castShadow = false; lip.matrixAutoUpdate = false; lip.updateMatrix();
    this.group.add(lip);
    const flag = new THREE.Mesh(new THREE.BoxGeometry(0.08, 3.2, 0.08), mats.std({ color: 0xbdbdbd, roughness: 0.5, metalness: 0.6 }));
    flag.position.set(CX - 2.8, PLAT_Y + 1.6, PLAT_Z - 4.6); flag.castShadow = false; flag.matrixAutoUpdate = false; flag.updateMatrix();
    this.group.add(flag);
    // Dressing on the dry beach north of the tower base (front faces +z, towards the sea).
    props.add(this.group, 'stall', { x: CX - 8, y: this.gy + 0.4, z: BASE_Z - 12, rotY: Math.PI / 2, text: 'DIVE SHACK', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX + 7, y: this.gy + 0.4, z: BASE_Z - 12, color: 0xffe0a0 });
    props.add(this.group, 'neon', { x: CX, y: this.gy + 4.6, z: BASE_Z - 14, text: 'DIVE', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX + 9, y: this.gy + 0.4, z: BASE_Z - 10, rotY: 0.4, color: 0x2f8f5b });
    props.add(this.group, 'bench', { x: CX - 9, y: this.gy + 0.4, z: BASE_Z - 10, rotY: Math.PI / 2, color: 0x8a5a3a });
    // One ring batch (R3): 4 hoops, radius ~2.2 m, hanging over open water between deck and sea.
    this.rings = inst.batch('hoopEmber', NEED, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2) });
    for (let i = 0; i < NEED; i++) this.placeRing(i);
    this.splashH = inst.add('ring', { x: CX, y: this.seaY + 0.15, z: LAUNCH_Z + 21, scale: 1, color: 0x9be8ff, owner: this.group });
    this.splashH.setVisible(false);
    this.buildDiver();
    this.resetDiverToLedge();
  }

  private addMerged(parts: THREE.BufferGeometry[], color: number, roughness: number) {
    const merged = this.merge(parts);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mats.std({ color, roughness }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
    // mergeGeometries lives in the addons bundle; load it lazily via a dynamic check on the module is not
    // possible synchronously, so merge with a tiny local implementation for boxes (position+normal only).
    const pos: number[] = []; const nor: number[] = [];
    for (const g of parts) {
      const p = g.getAttribute('position'); const n = g.getAttribute('normal');
      if (!p || !n) continue;
      for (let i = 0; i < p.count; i++) { pos.push(p.getX(i), p.getY(i), p.getZ(i)); nor.push(n.getX(i), n.getY(i), n.getZ(i)); }
    }
    if (!pos.length) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    return geo;
  }

  private placeRing(i: number) {
    const r = this.ringDefs[i]; if (!r) return;
    _m.compose(_p.set(r.x, r.y, r.z), _q.identity(), _s.set(1, 1, 1));
    this.rings.setMatrixAt(i, _m);
    this.rings.setColorAt(i, _col.setHex(i === this.threaded ? 0x35e0ff : i < this.threaded ? 0x3cdc5a : 0xff9f00));
  }

  private buildDiver() {
    const suit = mats.std({ color: 0xe8452c, roughness: 0.6 });
    const skin = mats.std({ color: 0xe8b58a, roughness: 0.7 });
    const bodyGeo = new THREE.CapsuleGeometry(0.32, 1.1, 4, 10);
    this.diverBody = new THREE.Mesh(bodyGeo, suit); this.diverBody.castShadow = false;
    this.diver.add(this.diverBody);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 10), skin);
    head.position.y = 1.05; head.castShadow = false; this.diver.add(head);
    const armGeo = new THREE.CapsuleGeometry(0.09, 0.7, 3, 8);
    const armL = new THREE.Mesh(armGeo, suit); armL.position.set(-0.55, 0.55, 0); armL.rotation.z = 0.9; armL.castShadow = false; this.diver.add(armL);
    const armR = new THREE.Mesh(armGeo, suit); armR.position.set(0.55, 0.55, 0); armR.rotation.z = -0.9; armR.castShadow = false; this.diver.add(armR);
    const legGeo = new THREE.CapsuleGeometry(0.13, 0.8, 3, 8);
    const legL = new THREE.Mesh(legGeo, suit); legL.position.set(-0.18, -1.0, 0); legL.castShadow = false; this.diver.add(legL);
    const legR = new THREE.Mesh(legGeo, suit); legR.position.set(0.18, -1.0, 0); legR.castShadow = false; this.diver.add(legR);
    this.diver.name = 'cliff-diver';
    this.group.add(this.diver);
  }

  private resetDiverToLedge() {
    this.phase = 'ready'; this.px = CX; this.py = PLAT_Y + 0.4; this.pz = LAUNCH_Z;
    this.speed = 0; this.angle = 40; this.drift = 0; this.prevY = this.py;
    this.diver.position.set(this.px, this.py + 1.0, this.pz);
    this.diver.rotation.set(0, 0, 0);
    this.diver.visible = true;
    if (this.splashH) this.splashH.setVisible(false);
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  start() {
    if (this.disposed || this.active) return;
    if (!this.open()) { this.game.hud.toast('CLIFF DIVE CLOSED', `Opens ${OPEN_H}:00 - closes ${CLOSE_H}:00`); return; }
    this.active = true; this.threaded = 0; this.timeLeft = ROUND_S;
    for (let i = 0; i < NEED; i++) this.placeRing(i);
    this.game.bus.emit('mission', { kind: 'start', id: 'cliff-dive-rings', text: 'Thread 4 rings - steer the angle in the air' });
    this.game.hud.toast('CLIFF DIVE', `Thread ${NEED} rings in ${ROUND_S / 60} minutes - pays ${PAY.gig} dollars`);
    this.launch();
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.resetDiverToLedge();
    this.setHud('');
    for (let i = 0; i < NEED; i++) this.placeRing(i);
  }

  busy() { return this.active; }

  private launch() {
    if (this.phase === 'falling') return;
    this.phase = 'falling'; this.speed = 8; this.angle = 40; this.drift = 0;
    this.px = CX; this.py = PLAT_Y + 0.8; this.pz = LAUNCH_Z;
    this.prevY = this.py;
    (gameAudio(this.game))?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
  }

  private endDive(bad: boolean, msg: string) {
    if (this.phase !== 'falling') return;
    this.phase = 'splash'; this.splashT = 1.1;
    this.diver.visible = false;
    if (this.splashH) { this.splashH.set(this.px, this.seaY + 0.15, this.pz, 1); this.splashH.setVisible(true); }
    this.game.bus.emit('splash', { position: new THREE.Vector3(this.px, this.seaY + 0.3, this.pz), speed: this.speed });
    if (bad) this.game.hud.toast('BAD ENTRY', msg);
  }

  private stepFall(dt: number) {
    const w = (this.game as any).weather;
    this.windX = typeof w?.wind?.x === 'number' ? w.wind.x : 0;
    // Angle is set in the air (G2-style balance input): A flatter, D steeper. No input = hands-free fall.
    const steer = this.game.input.axis('KeyA', 'KeyD');
    if (steer !== 0) this.angle = Math.max(5, Math.min(88, this.angle + steer * 55 * dt));
    this.speed += 26 * dt;
    const rad = this.angle * Math.PI / 180;
    this.prevY = this.py;
    this.pz += Math.cos(rad) * this.speed * dt;
    this.py -= Math.sin(rad) * this.speed * dt;
    this.drift = Math.max(-2.2, Math.min(2.2, this.drift + this.windX * 0.08 * dt));
    this.px = CX + this.drift;
    // Entry check on ring crossing only (not per-frame proximity).
    const r = this.ringDefs[this.threaded];
    if (r && this.prevY > r.y && this.py <= r.y) {
      if (this.angle < r.lo) { this.timeLeft -= PENALTY_S; this.endDive(true, `Flat - splashed through ring ${this.threaded + 1}, -${PENALTY_S}s`); return; }
      if (this.angle > r.hi) { this.timeLeft -= PENALTY_S; this.endDive(true, `Steep - skipped over ring ${this.threaded + 1}, -${PENALTY_S}s`); return; }
      if (Math.abs(this.px - r.x) <= 2.2) {
        this.threaded++;
        this.game.hud.toast(`RING ${this.threaded}/${NEED}`, this.threaded >= NEED ? 'Clean through!' : `Clean angle ${Math.round(this.angle)} degrees - next ring`);
        for (let i = 0; i < NEED; i++) this.placeRing(i);
        if (this.threaded >= NEED) { this.win(); return; }
      } else {
        this.endDive(false, ''); this.game.hud.toast('MISSED RING', 'Wind pushed you wide - dive again');
        return;
      }
    }
    if (this.py <= this.seaY + 0.4) {
      this.endDive(false, '');
      const r2 = this.ringDefs[this.threaded];
      if (r2 && this.angle < r2.lo) this.game.hud.toast('SPLASHED', 'Too flat for the water - steeper next time');
      else if (r2 && this.angle > r2.hi) this.game.hud.toast('SKIPPED', 'Too steep - flatter next time');
      else this.game.hud.toast('IN THE WATER', 'Clean entry - next dive in a moment');
    }
    // Diver mesh: head points along the travel direction.
    this.diver.position.set(this.px, this.py, this.pz);
    this.diver.rotation.set(Math.PI / 2 + rad, 0, 0);
  }

  private win() {
    this.active = false; this.phase = 'splash'; this.splashT = 1.1;
    this.diver.visible = false;
    if (this.splashH) { this.splashH.set(this.px, this.seaY + 0.15, this.pz, 1); this.splashH.setVisible(true); }
    this.wins++;
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'cliff dive rings' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'cliff-dive-rings', text: `4 rings threaded - +${PAY.gig} dollars` });
    this.game.hud.toast('ALL FOUR RINGS!', `+${PAY.gig} dollars - clean angles all the way down`);
    this.setHud('');
    for (let i = 0; i < NEED; i++) this.placeRing(i);
  }

  private failRound() {
    this.active = false;
    this.game.bus.emit('mission', { kind: 'fail', id: 'cliff-dive-rings', text: `${this.threaded}/${NEED} rings - time up` });
    this.game.hud.toast('TIME UP', `${this.threaded}/${NEED} rings threaded - no gig payout`);
    this.setHud('');
    this.resetDiverToLedge();
    for (let i = 0; i < NEED; i++) this.placeRing(i);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - BASE_Z) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.game.frameBlips.push(this.blip);
    const p = this.game?.player?.position;
    const onFoot = !this.game.player?.vehicle && !this.game.dead;
    const atLedge = onFoot && p && (p.x - CX) ** 2 + (p.z - BASE_Z) ** 2 < 49;
    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.failRound(); }
      else if (this.phase === 'falling') {
        this.stepFall(Math.min(dt, 0.05));
        if (this.phase === 'falling') {
          const r = this.ringDefs[this.threaded];
          this.setHud(`DIVE ${this.threaded}/${NEED} - angle ${Math.round(this.angle)} deg${r ? ` (need ${r.lo}-${r.hi})` : ''} - ${Math.ceil(this.timeLeft)}s left`);
        }
      } else if (this.phase === 'splash') {
        this.splashT -= dt;
        if (this.splashH) this.splashH.set(this.px, this.seaY + 0.15, this.pz, 1 + (1.1 - Math.max(0, this.splashT)) * 4);
        if (this.splashT <= 0) { this.resetDiverToLedge(); if (this.active) this.launch(); }
        this.setHud(`DIVE ${this.threaded}/${NEED} - ${Math.ceil(this.timeLeft)}s left`);
      } else {
        this.setHud(`DIVE ${this.threaded}/${NEED} - ${Math.ceil(this.timeLeft)}s left - angle set in the air`);
      }
    } else if (atLedge) {
      this.setHud(this.open() ? `CLIFF DIVE - ${NEED} rings, finish pays ${PAY.gig} dollars` : `CLIFF DIVE opens ${OPEN_H}:00-${CLOSE_H}:00`);
      (this.game as any).interact?.offer({
        id: 'cliff-dive-start', x: CX, y: 2, z: BASE_Z, r: 7, priority: 3,
        label: this.open() ? `Dive the rings - ${NEED} rings pays ${PAY.gig} dollars` : `Cliff Dive opens ${OPEN_H}:00-${CLOSE_H}:00`,
        act: () => this.start(),
      });
    } else if (this.phase === 'falling') {
      this.stepFall(Math.min(dt, 0.05)); this.setHud('');
    } else {
      this.setHud('');
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, phase: this.phase,
      threaded: this.threaded, timeLeft: Math.max(0, Math.round(this.timeLeft)),
      angle: Math.round(this.angle), diverY: Math.round(this.py), wins: this.wins,
      hours: `${OPEN_H}:00-${CLOSE_H}:00`, open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) { if (!isSharedGeo(m.geometry)) m.geometry.dispose(); }
    });
    this.rings.dispose();
    this.splashH?.remove();
    this.hud?.remove();
    delete (this.game as any).cliffDiveRings;
  }
}

function isSharedGeo(g: THREE.BufferGeometry) { return !!(g as any).userData?.shared; }

function gameAudio(game: Game) {
  const a = (game as any).audio;
  return a && typeof a.play === 'function' ? a : undefined;
}
