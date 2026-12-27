/**
 * S1023 Press Forgery Ring - print the papers, sell the lies.
 * Outdoor forged-press yard at (-220, -541), 09:00-19:00. The real Printworks
 * walk-in sits at (-116, -226) (RoomPrintShop); this ring runs merged press
 * beds out front so the scam works even when that room is not streamed in.
 * On foot, start a 4-minute run: 4 blipped press beds in order, hold 1.5 s
 * at each to print a forged document (PAY.petty each, +25% and +25 heat
 * while wanted). Finish all 4 for PAY.big. A proof-reader ped inspects one
 * bed per minute - caught within 3 m costs 10 s. One merged press kit, at
 * most 4 bed rings, one ped, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { BeltGround } from '../world/BeltGround';
import { Getaway } from './Getaway';

const CX = -220, CZ = -541;
const NEAR = 300;
const DURATION = 240;
const HOLD_S = 1.5;
const BED_R = 4.5;
const START_R = 6;
const SPOT_R = 3;
const SPOT_COST = 10;
const OPEN_H = 9, CLOSE_H = 19;
const COOLDOWN = 20;
const INSPECT_EVERY = 60;

const BEDS: readonly (readonly [number, number])[] = [
  [-220, -547], [-224, -533], [-216, -519], [-220, -505],
];
const DOCS = ['Deed', 'Licence', 'Permit', 'Bond'];
const COLOURS = [0xffd23f, 0xff8a3c, 0x35c8ff, 0xff4fd8] as const;

export class PressForgeryRing implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  static spot = [-217, 2, -503.5, -220, 2, -530];

  private belt: BeltGround | null = null;
  private idea: THREE.Mesh | null = null;
  private group = new THREE.Group();
  private rings: InstHandle[] = [];
  private lamp: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private geos: THREE.BufferGeometry[] = [];
  private proof: CharacterModel | null = null;
  private proofWp = 0;
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private inspectT = INSPECT_EVERY;
  private dwell = 0;
  private spotCd = 0;
  private wins = 0;
  private pollT = 0;
  private printshopSeen = false;
  private disposed = false;
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[-136, -563, 'the coal hatch'], [-136, -481, 'the laundry door'], [-192, -421, 'the ice cellar']], 120, 'printing beds');
    (game as any).pressForgeryRing = this;
    this.group.name = 'press-forgery-ring';
    this.group.userData.noBatch = true;
    this.load();
    this.buildPressKit();
    game.gfx.scene.add(this.group);
    for (let i = 0; i < BEDS.length; i++) {
      this.rings.push(inst.add('ring', { x: BEDS[i][0], y: 0.06, z: BEDS[i][1], scale: 3.2, color: COLOURS[i], owner: this.group, visible: false }));
    }
    this.lamp = inst.add('orb', { x: CX, y: 2.4, z: CZ, scale: 1, color: 0xffd23f, owner: this.group, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'pressforgery', name: 'PRESS', glyph: 'P', bg: '#8a5a1a',
        rows: () => [
          { t: 'Press Forgery Ring', s: this.state === 'active' ? `Bed ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : `09:00-19:00, 4 beds, finish pays ${PAY.big} dollars`, c: '#ffd23f' },
          { t: 'Start a print run', s: this.state === 'idle' && this.hoursOpen() ? `Finish pays ${PAY.big} dollars` : 'Press closed or run live', act: () => this.startRun() },
        ],
      });
    } catch { /* phone optional */ }
    this.buildPaperBoy();
    this.belt = new BeltGround(game.gfx.scene, { name: 'PRINT WORKS', x0: -233, x1: -208, z0: -554, z1: -507, gate: ['s', -220.5], path: [[-220.5, -505.6]], floor: 'gravel', edge: 'hedge', trees: [[-229, -558], [-211, -558]], tree: 'round', people: [[-222, -509, 3.1], [-219, -509, -1.6], [-228, -508, 2.8], [-213, -508, -1.6]] });
  }

  /** Bronze paper boy, 1.5 m, newspaper in the raised hand, at (-227, -511). One merged mesh. */
  private buildPaperBoy() {
    const parts: THREE.BufferGeometry[] = [];
    const c = new THREE.Color();
    const part = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const o = g.index ? g.toNonIndexed() : g; if (o !== g) g.dispose();
      o.deleteAttribute('uv');
      if (rx) o.rotateX(rx); if (ry) o.rotateY(ry); if (rz) o.rotateZ(rz); o.translate(x, y, z);
      const n = o.attributes.position.count, a = new Float32Array(n * 3); c.setHex(hex);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      o.setAttribute('color', new THREE.BufferAttribute(a, 3)); parts.push(o);
    };
    let gy = 0; try { const y = this.game.city.heightAt(-227, -511); if (Number.isFinite(y)) gy = y; } catch { /* flat fallback */ }
    const B = 0x8a6a2f, BD = 0x6e5322, ST = 0x9a9382, PAPER = 0xf2ead8;
    part(new THREE.CylinderGeometry(0.42, 0.5, 0.22, 12), ST, -227, gy + 0.11, -511);
    for (const dx of [-0.1, 0.1]) {
      part(new THREE.CapsuleGeometry(0.075, 0.36, 4, 10), BD, -227 + dx, gy + 0.5, -511); // legs
      part(new THREE.SphereGeometry(0.1, 12, 8).scale(0.9, 0.6, 1.5), BD, -227 + dx, gy + 0.27, -510.95); // shoes
    }
    part(new THREE.LatheGeometry([[0.25, 0], [0.23, 0.2], [0.18, 0.42], [0.19, 0.55], [0.07, 0.64]].map(([r, h]) => new THREE.Vector2(r, h)), 18), B, -227, gy + 0.68, -511); // coat
    part(new THREE.TorusGeometry(0.1, 0.035, 8, 18), BD, -227, gy + 1.32, -511, Math.PI / 2); // scarf
    part(new THREE.SphereGeometry(0.15, 16, 12), B, -227, gy + 1.47, -511); // head
    part(new THREE.SphereGeometry(0.03, 8, 6), B, -227, gy + 1.46, -510.85); // nose
    part(new THREE.SphereGeometry(0.19, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.55, 1), BD, -227, gy + 1.52, -511); // flat cap
    part(new THREE.CylinderGeometry(0.13, 0.13, 0.025, 14), BD, -227, gy + 1.53, -510.86);
    part(new THREE.CapsuleGeometry(0.055, 0.36, 4, 8), B, -226.75, gy + 1.05, -511, 0, 0, 0.18); // left arm down
    part(new THREE.CapsuleGeometry(0.055, 0.38, 4, 8), B, -227.27, gy + 1.42, -510.98, 0, 0, 0.55); // right arm raised
    part(new THREE.BoxGeometry(0.34, 0.44, 0.05), PAPER, -227.42, gy + 1.8, -510.94, -0.15, 0, 0.2); // newspaper
    part(new THREE.BoxGeometry(0.28, 0.12, 0.02), 0x3a3630, -227.44, gy + 1.92, -510.92, -0.15, 0, 0.2);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose()); if (!geo) return;
    this.idea = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.65 }));
    this.idea.name = 'press-paper-boy'; this.idea.castShadow = false;
    this.game.gfx.scene.add(this.idea);
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active', visible: this.group.visible, state: this.state,
      bed: this.idx, timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(), wins: this.wins, printshopSeen: this.printshopSeen,
      proofReader: !!this.proof, inspectIn: this.state === 'active' ? Math.ceil(this.inspectT) : 0,
    };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private wanted() { try { return (this.game.wanted?.level ?? 0) > 0; } catch { return false; } }
  private pay() { return this.wanted() ? Math.round(PAY.petty * 1.25) : PAY.petty; }
  private addHeat(h: number) { try { this.game.wanted?.addHeat?.(h); } catch { /* optional */ } }

  private load() { try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-press-forgery') ?? '{}').wins) || 0; } catch { this.wins = 0; } }
  private save() { try { localStorage.setItem('havocbay-press-forgery', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private buildPressKit() {
    const parts: THREE.BufferGeometry[] = [];
    const c = new THREE.Color();
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (yaw) g.rotateY(yaw);
      g.translate(x, y, z);
      const n = g.getAttribute('position').count;
      const arr = new Float32Array(n * 3);
      c.setHex(hex);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      parts.push(g);
    };
    for (const [x, z] of BEDS) {
      box(3.2, 0.9, 1.8, x, 0.45, z, 0x3c4148);                 // press frame
      box(3.4, 0.14, 2.0, x, 0.97, z, 0x565d66);                 // bed plate
      box(1.2, 0.5, 1.0, x, 1.25, z, 0xf2ead8);                  // paper stack
      for (const dx of [-1.4, 1.4]) box(0.16, 2.8, 0.16, x + dx, 1.4, z, 0x3c4148); // posts
      box(3.0, 0.14, 0.14, x, 2.85, z, 0xc9a24a);               // brass top bar
      box(0.5, 0.35, 0.5, x + 1.9, 0.2, z + 0.6, 0x23262e, 0.3); // ink can
      inst.add(prop('crate'), { x: x - 2.0, y: 0, z, rotY: -0.2, scale: 0.8, owner: this.group }); // type crate
    }
    box(7, 1.2, 0.3, CX, 2.2, CZ - 5, 0x141020);                // start sign
    box(7.4, 0.25, 0.5, CX, 1.45, CZ - 5, 0xd8a838);
    for (const dx of [-3.4, 3.4]) box(0.3, 2.6, 0.3, CX + dx, 1.3, CZ - 5, 0x9a7434);
    props.add(this.group, 'pallets', { x: CX + 5.5, y: 0, z: CZ - 4.5, rotY: 0.4 }); // paper pallets
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.15 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private startRun() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('PRESS YARD CLOSED', `Forgery runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (this.game.player.vehicle || this.game.dead) return;
    this.state = 'active'; this.idx = 0; this.timeLeft = DURATION;
    this.inspectT = INSPECT_EVERY; this.dwell = 0; this.spotCd = 0; this.proofWp = 0;
    this.group.visible = true;
    this.spawnProofReader();
    this.markBed();
    this.game.bus.emit('mission', { kind: 'start', id: 'press-forgery-ring', text: 'Print 4 forged documents before the proof-reader catches you, then get away' });
    this.game.hud.toast('FORGERY RUN', `Print 4 forged documents in 4 minutes, then get away - finish pays ${PAY.big} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnProofReader() {
    if (this.proof) return;
    try {
      const m = new CharacterModel(MODELS.woman);
      m.applyLook(randomLook('business', true, () => 0.53));
      m.object.position.set(BEDS[0][0] + 3, 0, BEDS[0][1] + 2);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.proof = m;
    } catch { this.proof = null; }
  }

  private markBed() { const [x, z] = BEDS[this.idx]; this.blip.x = x; this.blip.z = z; }

  private printDoc() {
    if (this.state !== 'active') return;
    const pay = this.pay();
    const wasWanted = this.wanted();
    this.game.bus.emit('cash', { amount: pay, reason: `forged ${DOCS[this.idx].toLowerCase()} print` });
    if (wasWanted) this.addHeat(25);
    this.game.hud.toast(`FORGED ${this.idx + 1}/4 - ${DOCS[this.idx].toUpperCase()}`, wasWanted ? `Wanted bonus - +${pay} dollars, +25 heat` : `+${pay} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.idx++;
    if (this.idx >= BEDS.length) {
      if (!this.getaway.on) {
        if (this.proof) { this.group.remove(this.proof.object); this.proof = null; }
        this.rings.forEach((r) => r.setVisible(false));
        this.lamp?.setVisible(false);
        this.setHud('');
        this.getaway.start(() => this.finish(true), () => this.finish(false, 'The getaway failed'));
      }
    } else this.markBed();
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.getaway.stop();
    this.state = 'idle';
    if (ok) {
      this.wins++; this.save();
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'press forgery ring complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'press-forgery-ring', text: `4 forged documents - +${PAY.big} dollars` });
      this.game.hud.toast('RING COMPLETE', `4 forged documents sold - +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'press-forgery-ring' });
      this.game.hud.toast('RUN BUSTED', why || 'Out of time');
    }
    if (this.proof) { this.group.remove(this.proof.object); this.proof = null; }
    this.dwell = 0; this.lamp?.setVisible(false);
    this.rings.forEach((r) => r.setVisible(false));
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private updateProofReader(dt: number) {
    const g = this.proof;
    if (!g) return;
    const [bx, bz] = BEDS[this.proofWp];
    const tx = bx + 2.2, tz = bz + 1.6;
    const o = g.object;
    if (this.dwell > 0) {
      this.dwell -= dt;
      if (this.lamp) { this.lamp.set(o.position.x, 2.4, o.position.z, 1.1); this.lamp.setColor(0xff4444); this.lamp.setVisible(true); }
      try { g.play('idle', 0); } catch { /* loading */ }
      if (this.spotCd <= 0) {
        const pp = this.game.player.position;
        if (Math.hypot(pp.x - o.position.x, pp.z - o.position.z) < SPOT_R) {
          this.spotCd = 5;
          this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
          this.game.hud.toast('CAUGHT PROVING', `-${SPOT_COST} seconds - the proof-reader spotted the forgery`);
          try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
        }
      }
      if (this.dwell <= 0) {
        this.lamp?.setVisible(false);
        this.inspectT = INSPECT_EVERY;
        this.proofWp = (this.proofWp + 1) % BEDS.length;
      }
      return;
    }
    this.inspectT -= dt;
    const dist = Math.hypot(tx - o.position.x, tz - o.position.z);
    if (dist < 1.2) {
      if (this.inspectT <= 0) { this.dwell = 3; this.inspectT = INSPECT_EVERY; }
      else { try { g.play('idle', 0); } catch { /* loading */ } }
      return;
    }
    const speed = 2.2;
    o.position.x += ((tx - o.position.x) / dist) * speed * dt;
    o.position.z += ((tz - o.position.z) / dist) * speed * dt;
    o.rotation.y = Math.atan2(tx - o.position.x, tz - o.position.z);
    try { g.play('walk', 0); } catch { /* loading */ }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    this.belt?.tick(this.game);
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.spotCd > 0) this.spotCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) { if (this.state === 'active') this.finish(false, 'Run over'); this.setHud(''); return; }
    this.pollT -= dt;
    if (this.pollT <= 0) { this.pollT = 0.25; try { this.printshopSeen = !!this.game.feature('RoomPrintShop'); } catch { this.printshopSeen = false; } }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;

    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the ink dried'); return; }
      this.group.visible = true;
      const [lx, lz] = BEDS[this.idx];
      const warn = this.dwell > 0 ? ' - PROOF-READER INSPECTING' : this.inspectT < 4 ? ' - INSPECTION SOON' : '';
      this.setHud(`FORGERY ${this.idx + 1}/4 - ${DOCS[this.idx]} - ${Math.ceil(this.timeLeft)}s left${this.wanted() ? ' - wanted +25%, +25 heat' : ''}${warn}`);
      this.blip.x = lx; this.blip.z = lz;
      this.game.frameBlips.push(this.blip);
      for (let i = 0; i < BEDS.length; i++) {
        const [x, z] = BEDS[i];
        if (i < this.idx) { this.rings[i].setColor(0x3cdc5a); this.rings[i].set(x, 0.06, z, 3.2); this.rings[i].setVisible(true); }
        else if (i === this.idx) {
          const pulse = 3.2 + Math.sin(this.game.time * 5) * 0.3;
          this.rings[i].setColor(COLOURS[i]); this.rings[i].set(x, 0.06, z, pulse); this.rings[i].setVisible(true);
        } else { this.rings[i].setColor(0x7a4a8a); this.rings[i].set(x, 0.06, z, 3.2); this.rings[i].setVisible(true); }
      }
      if (!camFar) {
        this.updateProofReader(dt);
        const inter = (this.game as any).interact;
        if (inter && !this.game.player.vehicle && Math.hypot(p.x - lx, p.z - lz) < BED_R) {
          inter.offer({
            id: 'press-forgery-print', x: lx, y: 1, z: lz, r: BED_R, priority: 8, hold: HOLD_S,
            label: `Hold to print forged ${DOCS[this.idx]} ${this.idx + 1}/4 - ${this.pay()} dollars${this.wanted() ? ' (wanted +25%, +25 heat)' : ''}`,
            act: () => this.printDoc(),
          });
        }
      }
      return;
    }

    if (camFar) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.rings.forEach((r) => r.setVisible(false));
    if (this.cooldown > 0) this.setHud(`PRESS YARD - presses restacking (${Math.ceil(this.cooldown)}s)`);
    else if (!this.hoursOpen()) this.setHud(`PRESS FORGERY RING ${OPEN_H}:00-${CLOSE_H}:00 - print 4 forged documents, finish pays ${PAY.big} dollars`);
    else this.setHud(`PRESS FORGERY RING - 4 forged documents, each ${PAY.petty} dollars, finish ${PAY.big} dollars${this.wanted() ? ' (wanted +25%)' : ''}`);
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      inter.offer({
        id: 'press-forgery-start', x: CX, y: 1, z: CZ, r: START_R, priority: 4,
        label: this.cooldown > 0 ? 'Press yard restacking' : this.hoursOpen() ? `Start a forgery run - 4 documents, ${PAY.big} dollars` : `Press yard ${OPEN_H}:00-${CLOSE_H}:00`,
        act: () => this.startRun(),
      });
    }
  }

  dispose() {
    this.getaway.dispose();
    this.belt?.dispose(); this.belt = null;
    this.idea?.removeFromParent(); this.idea?.geometry.dispose(); this.idea = null;
    this.disposed = true;
    if (this.state === 'active') this.state = 'idle';
    if (this.proof) { this.group.remove(this.proof.object); this.proof = null; }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.rings.forEach((r) => r.remove()); this.rings.length = 0;
    this.lamp?.remove(); this.lamp = null;
    this.hud?.remove();
    delete (this.game as any).pressForgeryRing;
  }
}
