/**
 * S973 - Bridge Underpass Toll Robbery. The storm canal at z=-287 has a real
 * road bridge at x=0 (k*PITCH, see src/world/Canal.ts): a deck over the trough
 * with parapets, floor at -5 m. Idle first impression: two plain pillars,
 * crates and a floodlight below in the drain, plus one small sign on the
 * pavement at (12, -302). No crossbeam, sign board or lamp heads over the lanes.
 * 21:00-03:00, a 4-minute on-foot heist: lift 4 blipped toll bags in
 * order (hold 1.5 s each, PAY.petty each), finish for PAY.big. Traffic above
 * shakes the deck every 20 s - a bag grabbed close by drops for -10 s - and a
 * toll attendant sweeps the trough: caught within 3 m costs 10 s. One merged
 * arch, one ped, one blip, one inst batch; idle work stops > 400 m away.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { canalHeight } from '../world/Canal';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Getaway } from './Getaway';

const CX = 0, CZ = -287;              // under the x=0 canal bridge (bag course)
const START_X = 12, START_Z = -302;   // small sign on the pavement, 12 m off street x=0
const FAR_M = 400;
const HEIST_S = 240, HOLD_S = 1.5, SHAKE_EVERY = 20, PENALTY_S = 10;
const BAGS: { x: number; z: number }[] = [
  { x: -9, z: -292 }, { x: -3, z: -283 }, { x: 3, z: -292 }, { x: 9, z: -283 },
];

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function floorY(x: number, z: number): number { return canalHeight(x, z) ?? -5; }

export class BridgeUnderpassHeist implements System {
  static anchor = { x: START_X, z: START_Z, r: 90 };

  private group = new THREE.Group();
  private staticMesh: THREE.Mesh | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private startRing: InstHandle | null = null;
  private targetRing: InstHandle | null = null;
  private bags: InstBatch | null = null;
  private ped: CharacterModel | null = null;
  private pedX = -16;
  private pedDir = 1;
  private pedY = -5;
  private pedWalking = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: START_X, z: START_Z, color: '#ffd23f', size: 9 };
  private getaway: Getaway;
  private phase: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private shakeT = SHAKE_EVERY;
  private shakeAnim = 0;
  private catchCd = 0;
  private visible = false;
  private disposed = false;
  private _m = new THREE.Matrix4();
  private onDied = () => { if (!this.disposed && this.phase === 'active' && !this.getaway.on) this.endHeist(false, 'You went down in the trough'); };

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[-28, -399, 'the ice cellar'], [-123, -399, 'the garden gate']], 100, 'toll bags');
    (game as any).bridgeUnderpassHeist = this;
    this.group.name = 'bridge-underpass-heist';
    this.game.gfx.scene.add(this.group);
    props.add(this.group, 'sign', { x: START_X, z: START_Z, rotY: -Math.PI / 2, text: 'TOLL HEIST', color: 0x8a7a5a });
    this.buildPillars();
    this.buildStatic();
    this.startRing = inst.add('ring', { x: START_X, y: 0.1, z: START_Z, scale: 2.6, color: 0xffd23f, owner: this.group });
    this.targetRing = inst.add('ring', { x: BAGS[0].x, y: floorY(BAGS[0].x, BAGS[0].z) + 0.1, z: BAGS[0].z, scale: 2.2, color: 0xff5a3c, owner: this.group });
    this.bags = inst.batch('box', BAGS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.15, 0.85, 1.15) });
    this.refreshBags();
    this.bags.visible = false;
    this.ped = new CharacterModel(MODELS.man);
    this.ped.applyLook(randomLook('worker', false, () => 0.31));
    this.ped.object.position.set(this.pedX, this.pedY, CZ);
    this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
    this.ped.object.visible = false;
    this.group.add(this.ped.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', this.onDied);
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'underpass', name: 'UNDERPASS', glyph: 'T', bg: '#33414d',
        rows: () => [
          { t: 'Toll underpass', s: this.phase === 'active' ? `Bag ${this.idx + 1} of 4 - ${Math.max(0, Math.ceil(this.timeLeft))}s left` : this.openHours() ? '21:00-03:00 - start at the sign at 12, -302' : 'Closed - 21:00-03:00', c: '#ffd23f' },
          { t: 'Start the robbery', s: `${PAY.petty} per bag, ${PAY.big} on the finish`, act: () => this.startHeist() },
        ],
      });
    }
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 21 || h < 3; }

  private buildPillars() {
    // Plain pillars + caps + braces below the deck only. The crossbeam, sign
    // board and lamp heads that used to span the lanes are deleted entirely.
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number, rotZ = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (rotZ) g.rotateZ(rotZ);
      g.translate(x, y, z);
      parts.push(paint(g, hex));
    };
    for (const s of [-1, 1]) {
      box(s * 12, -0.2, CZ, 1.1, 9.6, 1.1, 0x3a4a56);            // pillar
      box(s * 12, 4.6, CZ, 1.5, 0.5, 1.5, 0x2e3a44);             // cap
      box(s * 12, 3.4, CZ + 1.6, 0.18, 3.0, 0.18, 0x55606a, -s * 0.5); // brace
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
    mesh.name = 'underpass-pillars';
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private buildStatic() {
    // Ground clutter under the deck: crates, drums and a floodlight pole.
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z);
      parts.push(paint(g, hex));
    };
    const by = floorY(-13, -276);
    box(-13, by + 0.55, -276, 1.2, 1.1, 1.2, 0x8a6a40); box(-11.6, by + 0.55, -276, 1.2, 1.1, 1.2, 0x7a5a34);
    box(-12.3, by + 1.65, -276, 1.1, 1.0, 1.1, 0x9a7a52);
    box(13, by + 0.55, -298, 1.2, 1.1, 1.2, 0x6a4a2a); box(14.3, by + 0.55, -298, 1.2, 1.1, 1.2, 0x8a6a40);
    for (let i = 0; i < 3; i++) {
      const g = new THREE.CylinderGeometry(0.45, 0.45, 1.1, 10).toNonIndexed();
      g.translate(14.5 + i * 1.1, by + 0.55, -276);
      parts.push(paint(g, i % 2 ? 0x2a6a8a : 0xc0392b));
    }
    // floodlight (PropKit, added below the merged kit)
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    this.staticMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    this.staticMesh.name = 'underpass-static';
    this.staticMesh.castShadow = false; this.staticMesh.receiveShadow = true;
    this.group.add(this.staticMesh);
    props.add(this.group, 'floodlight', { x: -15, y: -2.2, z: CZ, scale: 0.57 });
  }

  private refreshBags() {
    if (!this.bags) return;
    for (let i = 0; i < BAGS.length; i++) {
      if (this.phase === 'active' && i < this.idx) { this._m.makeScale(0.001, 0.001, 0.001); }
      else this._m.makeTranslation(BAGS[i].x, floorY(BAGS[i].x, BAGS[i].z) + 0.45, BAGS[i].z);
      this.bags.setMatrixAt(i, this._m);
      this.bags.setColorAt(i, new THREE.Color(i % 2 ? 0xffd23f : 0xffb13c));
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private startHeist() {
    if (this.phase !== 'idle' || !this.openHours() || this.game.dead) return;
    this.phase = 'active';
    this.idx = 0;
    this.timeLeft = HEIST_S;
    this.shakeT = SHAKE_EVERY;
    this.shakeAnim = 0;
    this.catchCd = 0;
    this.pedX = -16; this.pedDir = 1;
    this.bags!.visible = true;
    this.refreshBags();
    this.ped!.object.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'bridge-underpass-heist', text: 'Lift 4 toll bags under the bridge, then get away' });
    this.game.bus.emit('crime', { kind: 'toll-underpass', heat: 60, position: new THREE.Vector3(CX, 0, CZ) });
    this.game.hud.toast('TOLL HEIST', 'Lift the bags in order - dodge the attendant and the deck shake');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private liftBag(i: number) {
    if (this.phase !== 'active' || i !== this.idx) return;
    this.idx++;
    this.refreshBags();
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'toll bag lifted' });
    this.game.hud.toast('BAG LIFTED', `+${PAY.petty} dollars - ${this.idx} of 4`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(BAGS[i].x, 1, BAGS[i].z) });
    if (this.idx >= BAGS.length && !this.getaway.on) { this.targetRing?.setVisible(false); this.setHud(''); this.getaway.start(() => this.endHeist(true), () => this.endHeist(false, 'the getaway failed')); }
  }

  private endHeist(win: boolean, why = '') {
    if (this.phase !== 'active') return;
    this.phase = 'idle';
    this.bags!.visible = false;
    this.ped!.object.visible = false;
    this.shakeAnim = 0;
    this.setHud('');
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'underpass toll heist' });
      this.game.wanted.addHeat(150);
      this.game.bus.emit('mission', { kind: 'pass', id: 'bridge-underpass-heist' });
      this.game.hud.toast('HEIST BANKED', `+${PAY.big} dollars - heat up`);
      (this.game as any).music?.setMood?.('calm');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'bridge-underpass-heist' });
      this.game.hud.toast('HEIST FAILED', why || 'Out of time under the deck');
    }
  }

  private onShake() {
    this.shakeAnim = 1.2;
    const p = this.game.player.position;
    const b = BAGS[this.idx];
    const nearBag = b && Math.hypot(p.x - b.x, p.z - b.z) < 4;
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
    if (nearBag) {
      this.timeLeft -= PENALTY_S;
      this.game.hud.toast('DECK SHAKE!', 'The bag slipped - 10 seconds gone');
    } else {
      this.game.hud.toast('DECK SHAKE!', 'Traffic above - stay clear of the bags');
    }
  }

  private moveAttendant(dt: number) {
    if (!this.ped) return;
    this.pedX += this.pedDir * 2.4 * dt;
    if (this.pedX > 16) { this.pedX = 16; this.pedDir = -1; }
    if (this.pedX < -16) { this.pedX = -16; this.pedDir = 1; }
    this.pedY = floorY(this.pedX, CZ);
    this.ped.object.position.set(this.pedX, this.pedY, CZ);
    this.ped.object.rotation.y = this.pedDir > 0 ? Math.PI / 2 : -Math.PI / 2;
    if (!this.pedWalking) { this.pedWalking = true; this.ped.whenReady.then(() => this.ped?.play('walk', 0)).catch(() => {}); }
    this.ped.update(dt);
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    this.visible = camDist <= FAR_M || this.phase === 'active';
    this.group.visible = this.visible;
    if (!this.visible) { this.setHud(''); return; }
    const open = this.openHours();
    const p = this.game.player.position;

    if (this.phase === 'idle') {
      this.startRing?.setVisible(camDist < 80);
      this.targetRing?.setVisible(false);
      this.blip.x = START_X; this.blip.z = START_Z;
      if (camDist < 200) this.game.frameBlips.push(this.blip);
      if (open && !this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - START_X, p.z - START_Z) < 8) {
        (this.game as any).interact?.offer({
          id: 'bridge-underpass-start', x: START_X, y: 1, z: START_Z, r: 8, priority: 5,
          label: `Rob the toll under the bridge - 4 bags, then get away, ${PAY.big} dollars`,
          act: () => this.startHeist(),
        });
      }
      this.setHud(open && camDist < 80 ? 'TOLL UNDERPASS - robbery runs 21:00-03:00' : camDist < 80 ? 'TOLL UNDERPASS - closed until 21:00' : '');
      return;
    }

    // Active heist.
    this.timeLeft -= dt;
    this.shakeT -= dt;
    this.catchCd -= dt;
    if (this.shakeT <= 0) { this.shakeT = SHAKE_EVERY; this.onShake(); }
    if (this.timeLeft <= 0) { this.endHeist(false); return; }
    if (this.shakeAnim > 0) this.shakeAnim = Math.max(0, this.shakeAnim - dt);
    const b = BAGS[this.idx];
    if (b) {
      this.targetRing?.set(b.x, floorY(b.x, b.z) + 0.1, b.z, 2.2 + Math.sin(this.game.time * 5) * 0.25);
      this.targetRing?.setColor(this.shakeAnim > 0 ? 0xff5a3c : 0xffd23f);
      this.targetRing?.setVisible(true);
      this.blip.x = b.x; this.blip.z = b.z;
      this.game.frameBlips.push(this.blip);
      if (!this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - b.x, p.z - b.z) < 3.5) {
        const i = this.idx;
        (this.game as any).interact?.offer({
          id: `bridge-underpass-bag-${i}`, x: b.x, y: 1, z: b.z, r: 3.5, priority: 6, hold: HOLD_S,
          label: `Lift toll bag ${i + 1} of 4 - +${PAY.petty} dollars`, act: () => this.liftBag(i),
        });
      }
    }
    this.moveAttendant(dt);
    if (this.catchCd <= 0 && this.ped && Math.hypot(p.x - this.pedX, p.z - CZ) < 3) {
      this.catchCd = 6;
      this.timeLeft -= PENALTY_S;
      this.pedX = p.x > 0 ? -16 : 16;
      this.pedDir = p.x > 0 ? 1 : -1;
      this.game.hud.toast('ATTENDANT SPOTTED YOU!', 'Caught in the sweep - 10 seconds gone');
      if (this.timeLeft <= 0) { this.endHeist(false, 'The attendant caught you'); return; }
    }
    this.setHud(`TOLL HEIST  bag ${this.idx}/4   ${Math.max(0, Math.ceil(this.timeLeft))}s   next shake ${Math.max(0, Math.ceil(this.shakeT))}s`);
  }

  busy(): boolean { return this.phase === 'active'; }

  debug() {
    return { active: this.phase === 'active', phase: this.phase, visible: this.visible, bags: this.idx, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), open: this.openHours() };
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.phase = 'idle';
    this.startRing?.remove(); this.startRing = null;
    this.targetRing?.remove(); this.targetRing = null;
    this.bags?.dispose(); this.bags = null;
    if (this.ped) { this.ped.object.visible = false; this.group.remove(this.ped.object); this.ped = null; }
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos = [];
    delete (this.game as any).bridgeUnderpassHeist;
  }
}
