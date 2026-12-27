import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { props, chamferBox } from '../render/PropKit';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { CharacterModel, MODELS, LOOKS } from '../entities/CharacterModel';
import { PAY } from './Bank';

/** Bribe Broker: at rest only a BRIBE sign and a 3 m ring at (258, 41), 8 m from
 *  KiteLift's front at (258, 33) and 8 m from WheeliePostman's at (258, 49).
 *  The glass-and-steel booth, officer, envelopes and kerb car appear only while a
 *  deal is live and disappear when it ends. Open 10:00-22:00.
 *  The fun is the window: each call lights the next envelope stack through the glass, and a
 *  too-hot offer (quote over 200, 4+ stars, or calling too fast) slides the envelope window
 *  shut for 10 s. Pay a quote under 120 dollars and bank a PAY.gig bonus; over 200 dollars the
 *  paperwork takes 10 s; refusing a call adds 10 heat. The whole deal also runs from the phone. */

const CX = 246, CZ = 41;           // road centre (x = 246 is a road line)
const SX = 258, SZ = 41;            // sign + ring, 12 m off the road centre
const BX = 258.6;                   // booth centre x (front glass at x = 257.5)
const NEAR = 300;                  // camera beyond this: update returns at once
const OPEN_H = 10, CLOSE_H = 22;
const WAIT_S = 30;                 // wait this long between calls for the price to fall
const QUOTE_LIFE = 25;             // a quote stays live this long
const FLOOR = 45, CEIL = 280;
const SHUT_S = 10;                 // window shut time on a too-hot offer
const STACKS = 3, PER_STACK = 6;   // envelope stacks visible through the glass
const ENV_LIT = new THREE.Color(0xffb52e), ENV_DIM = new THREE.Color(0xcfc4a8);
const _m = new THREE.Matrix4();

export class BribeBroker implements System {
  static anchor = { x: SX, z: SZ, r: 60 };
  private group = new THREE.Group();
  private live = new THREE.Group(); // run-only dressing: booth, officer, envelopes, kerb car
  private ring: InstHandle;
  private envelopes!: InstBatch;
  private officer: CharacterModel;
  private car: Vehicle | null = null;
  private doorPivot: THREE.Group | null = null;
  private windowPane: THREE.Group | null = null;   // sliding envelope window (front glass)
  private ledge!: InstHandle;
  private windowZ = SZ - 1.55;                      // open: parked over the fixed pane; shut: covers the opening
  private shutT = 0;                                // seconds the window stays shut
  private lit = 0;                                  // envelopes lit so far
  private resetLitT = 0;                            // after a deal, dim the stacks again
  private col: RAPIER.Collider | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private blip: Blip = { x: SX, z: SZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private dealLive = false;
  private closing = 0;             // seconds of paperwork left after paying > 200
  private quote = 0;
  private lastCallT = -999;
  private rapid = 0;               // calls made in a row without a 30 s wait
  private acc = 0;
  private officerYaw = -Math.PI / 2;
  private deals = 0;
  private bestQuote = 0;
  private liveShown = false;

  constructor(private game: Game) {
    (game as any).bribeBroker = this;
    this.group.name = 'bribe-broker';
    this.live.name = 'bribe-broker-live';
    this.live.visible = false;
    this.group.add(this.live);
    this.game.gfx.scene.add(this.group);
    this.load();
    this.build();
    // At rest: one BRIBE sign and one ring only (built in build() / here).
    this.ring = inst.add('ring', { x: SX, y: 0.05, z: SZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.officer = new CharacterModel(MODELS.man);
    this.officer.applyLook(LOOKS.officer);
    this.officer.object.position.set(BX + 0.4, 0, SZ + 0.2);
    this.officer.object.rotation.y = this.officerYaw;
    this.officer.object.visible = false; // run only
    this.officer.whenReady.then(() => this.officer.play('idle', 0)).catch(() => {});
    this.live.add(this.officer.object);
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
      this.hud = d;
      game.hud.region('bc').appendChild(d);
    } catch { this.hud = null; }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'bribe-broker', name: 'BROKER', glyph: 'B', bg: '#8a6d1f',
          rows: () => this.rows(),
        });
      } catch { /* phone app optional */ }
    }
  }

  // ------------------------------------------------------------------ build
  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) {
    const g = chamferBox(w, h, d, Math.min(0.03, w * 0.3, h * 0.3, d * 0.3));
    g.applyMatrix4(new THREE.Matrix4().makeRotationY(ry).setPosition(x, y, z));
    parts.push(g);
  }

  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material, name: string): THREE.Mesh | null {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return null;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.live.add(mesh); // booth dressing: run only
    return mesh;
  }

  private build() {
    const steel: THREE.BufferGeometry[] = [], glass: THREE.BufferGeometry[] = [], amber: THREE.BufferGeometry[] = [];
    const fx = BX - 1.1, bx = BX + 1.1;                       // front / back faces
    const z0 = SZ - 2.2, z1 = SZ + 2.2;
    for (const x of [fx, bx]) for (const z of [z0, z1]) this.box(steel, 0.16, 3.1, 0.16, x, 1.55, z);
    for (const z of [z0, z1]) { this.box(steel, 2.4, 0.16, 0.16, BX, 3.02, z); this.box(steel, 2.4, 0.16, 0.16, BX, 0.3, z); }
    this.box(steel, 2.6, 0.12, 4.8, BX, 3.16, SZ);            // roof slab
    this.box(steel, 2.7, 0.1, 5.0, BX, 3.28, SZ);             // roof cap
    this.box(steel, 0.12, 3.0, 4.4, bx, 1.6, SZ);             // back wall frame
    this.box(steel, 0.12, 1.1, 4.4, bx, 0.55, SZ);            // back lower panel
    this.box(steel, 0.14, 3.0, 0.14, fx, 1.6, SZ - 0.9);       // front mullion (fixed pane | opening)
    this.box(steel, 2.2, 0.12, 0.12, fx, 2.32, SZ);           // window rail
    this.box(steel, 2.2, 0.12, 0.12, fx, 0.95, SZ);           // counter nose rail
    this.box(steel, 1.7, 0.95, 4.0, BX - 0.3, 0.48, SZ);       // counter block
    this.box(steel, 1.9, 0.07, 4.3, BX - 0.3, 0.99, SZ);       // counter top
    this.box(steel, 0.1, 0.1, 4.6, fx - 0.35, 2.95, SZ, 0.42); // awning front edge (tilted slab below)
    for (const z of [z0 + 0.25, SZ, z1 - 0.25]) this.box(steel, 0.08, 0.08, 0.08, fx - 0.6, 2.78, z, 0.42);
    this.merged(steel, mats.std({ color: 0x3a3f47, roughness: 0.45, metalness: 0.85 }), 'booth-steel');

    // glass: fixed front pane, upper front, both sides, back upper
    this.box(glass, 0.05, 2.25, 1.3, fx, 1.6, SZ - 1.55);
    this.box(glass, 0.05, 0.68, 4.4, fx, 2.66, SZ);
    this.box(glass, 2.2, 2.5, 0.05, BX, 1.6, z0);
    this.box(glass, 2.2, 2.5, 0.05, BX, 1.6, z1);
    this.box(glass, 0.05, 1.9, 4.4, bx, 2.1, SZ);
    const glassMat = mats.unique({ color: 0x9fc8e0, roughness: 0.08, metalness: 0.2, transparent: true, opacity: 0.38, depthWrite: false, side: THREE.DoubleSide });
    this.myMats.push(glassMat);
    this.merged(glass, glassMat, 'booth-glass');

    // amber awning + warm strips (emissive, no lights)
    const awningGeo = chamferBox(1.6, 0.08, 5.0, 0.03);
    awningGeo.applyMatrix4(new THREE.Matrix4().makeRotationZ(0.34)); // outer edge drops
    awningGeo.applyMatrix4(new THREE.Matrix4().makeTranslation(fx - 0.65, 2.86, SZ));
    amber.push(awningGeo);
    this.box(amber, 2.2, 0.06, 4.6, fx - 0.02, 2.42, SZ);      // warm strip under the rail
    this.box(amber, 1.9, 0.05, 4.35, BX - 0.3, 1.04, SZ);       // counter glow line
    const amberMat = mats.unique({ color: 0x8a5a10, roughness: 0.6, emissive: 0xff9d1c, emissiveIntensity: 1.15 });
    this.myMats.push(amberMat);
    this.merged(amber, amberMat, 'booth-awning');

    // sliding envelope window: steel frame + glass, moves along z on the front rail only
    const pane = new THREE.Group(); pane.name = 'envelope-window';
    const frameParts: THREE.BufferGeometry[] = [];
    this.box(frameParts, 0.09, 1.28, 0.09, 0, 1.68, -0.95);
    this.box(frameParts, 0.09, 1.28, 0.09, 0, 1.68, 0.95);
    this.box(frameParts, 0.09, 0.09, 2.0, 0, 2.3, 0);
    this.box(frameParts, 0.09, 0.09, 2.0, 0, 1.06, 0);
    this.box(frameParts, 0.09, 0.09, 0.16, -0.08, 1.68, 0.72);  // handle
    const fGeo = mergeGeometries(frameParts, false); frameParts.forEach((g) => g.dispose());
    if (fGeo) { this.myGeos.push(fGeo); const fm = new THREE.Mesh(fGeo, mats.std({ color: 0x2e3238, roughness: 0.4, metalness: 0.9 })); fm.castShadow = false; pane.add(fm); }
    const pGeo = new THREE.PlaneGeometry(1.82, 1.16);
    this.myGeos.push(pGeo);
    const pm = new THREE.Mesh(pGeo, glassMat); pm.rotation.y = Math.PI / 2; pm.position.set(0, 1.68, 0); pm.castShadow = false; pane.add(pm);
    pane.position.set(fx, 0, this.windowZ);
    this.windowPane = pane;
    this.live.add(pane);

    // envelope stacks on the counter (instanced, one draw call)
    this.envelopes = inst.batch('box', STACKS * PER_STACK, { owner: this.live });
    for (let s = 0; s < STACKS; s++) for (let i = 0; i < PER_STACK; i++) {
      _m.makeRotationY((s - 1) * 0.06).setPosition(BX - 0.35, 1.06 + i * 0.026, SZ - 1.3 + s * 1.3);
      this.envelopes.setMatrixAt(s * PER_STACK + i, _m);
    }
    this.refreshEnvelopes();
    // single envelope waiting on the window ledge while a deal is live
    this.ledge = inst.add('box', { x: fx - 0.35, y: 1.06, z: SZ + 0.3, sx: 0.36, sy: 0.025, sz: 0.26, color: 0xffb52e, owner: this.live, visible: false });

    // The one rest-of-day front: a single BRIBE sign (booth dressing is run only).
    props.add(this.group, 'sign', { x: SX, z: SZ, rotY: -Math.PI / 2, text: 'BRIBE', color: 0xffb52e });
    void bx; // booth back face used only by the run-only build above
  }

  /** Show / hide the booth, officer, envelopes and kerb car with a live deal. */
  private syncLive() {
    const want = this.busy();
    if (want === this.liveShown) return;
    this.liveShown = want;
    this.live.visible = want;
    if (this.officer?.object) this.officer.object.visible = want;
    if (want) {
      if (!this.col) {
        try { this.col = this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(1.2, 1.5, 2.3).setTranslation(BX, 1.5, SZ)); } catch { this.col = null; }
      }
      this.spawnKerbCar();
    } else {
      if (this.col) { try { this.game.world.removeCollider(this.col, false); } catch { /* world gone */ } this.col = null; }
      if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
        try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
      }
      this.car = null;
    }
  }

  private spawnKerbCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      // kerb bay 6.5 m off the road centre, north of the front (run only)
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(252.5, 0.9, SZ + 9), 0, 0x7a1f1f);
      this.car.input.handbrake = true;
      this.car.doorsOpen = true;
      if (this.doorPivot) { this.live.remove(this.doorPivot); this.doorPivot = null; }
      const pivot = new THREE.Group();
      pivot.position.set(251.9, 0, SZ + 10.1);
      pivot.rotation.y = 1.0;
      const doorGeo = new THREE.BoxGeometry(0.05, 1.05, 1.05);
      this.myGeos.push(doorGeo);
      const door = new THREE.Mesh(doorGeo, mats.std({ color: 0x7a1f1f, roughness: 0.35, metalness: 0.6 }));
      door.position.set(0, 0.55, -0.55); door.castShadow = false;
      pivot.add(door);
      this.doorPivot = pivot;
      this.live.add(pivot);
    } catch { this.car = null; }
  }

  private refreshEnvelopes() {
    for (let i = 0; i < STACKS * PER_STACK; i++) this.envelopes.setColorAt(i, i < this.lit ? ENV_LIT : ENV_DIM);
    this.ledge?.setVisible(this.dealLive && this.shutT <= 0);   // build() calls this once before the ledge exists
  }

  // ------------------------------------------------------------------ helpers
  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private level(): number {
    try { return this.game.wanted?.level ?? 0; } catch { return 0; }
  }

  private addHeat(h: number) {
    try { this.game.wanted?.addHeat(h); } catch { /* wanted optional */ }
  }

  private onFoot(): boolean {
    return !this.game.player.vehicle && !this.game.dead;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-bribe-broker') ?? '{}');
      this.deals = Number(s.deals) || 0;
      this.bestQuote = Number(s.bestQuote) || 0;
    } catch { /* first run */ }
  }

  private save() {
    try { localStorage.setItem('havocbay-bribe-broker', JSON.stringify({ deals: this.deals, bestQuote: this.bestQuote })); } catch { /* private mode */ }
  }

  private shutWindow(seconds: number, why: string) {
    this.shutT = Math.max(this.shutT, seconds);
    this.refreshEnvelopes();
    this.game.hud.toast('WINDOW SHUT', `${why} - back in ${Math.ceil(seconds)}s`);
  }

  // ------------------------------------------------------------------ phone
  private rows() {
    if (this.disposed) return [{ t: 'Broker closed', dim: true }];
    const lvl = this.level();
    const head = !this.openHours()
      ? { t: 'Broker closed', s: `Open ${OPEN_H}:00-${CLOSE_H}:00`, c: '#ff8a6b', dim: true }
      : lvl === 0
        ? { t: 'Clean record', s: 'No heat to clear - make trouble first', c: '#8ef2ff', dim: true }
        : { t: `${'★'.repeat(Math.min(5, lvl))} Wanted`, s: this.shutT > 0 ? `Window shut - ${Math.ceil(this.shutT)}s` : this.dealLive ? `Live quote: ${this.quote} dollars` : 'Call for a quote', c: '#ff6b6b' };
    const out: { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] = [head];
    out.push({ t: 'Call the officer', s: this.dealLive ? 'Re-calling raises the price' : `Wait ${WAIT_S} s between calls for a low price`, c: '#ffd23f', act: () => this.callOfficer() });
    out.push({ t: this.dealLive ? `Pay ${this.quote} dollars` : 'Pay quote', s: this.dealLive
      ? (this.shutT > 0 ? 'Window is shut' : this.quote < 120 ? 'Under 120: bonus PAY.gig' : this.quote > 200 ? 'Over 200: 10 s paperwork' : 'Clears one star')
      : 'Call first', c: '#3cdc5a', dim: !this.dealLive, act: () => this.payOfficer() });
    out.push({ t: 'Refuse the call', s: 'Adds 10 heat', c: '#ff8a6b', dim: !this.dealLive, act: () => this.refuseCall() });
    if (this.deals > 0) out.push({ t: `Deals banked: ${this.deals}`, s: this.bestQuote ? `Best quote ${this.bestQuote} dollars` : undefined, dim: true });
    return out;
  }

  // ------------------------------------------------------------------ actions
  callOfficer() {
    if (this.disposed) return;
    if (!this.openHours()) { this.game.hud.toast('BROKER CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!this.onFoot()) { this.game.hud.toast('ON FOOT ONLY', 'Walk to the booth to talk'); return; }
    if (this.level() <= 0) { this.game.hud.toast('CLEAN RECORD', 'No heat to clear'); return; }
    const rapid = this.game.time - this.lastCallT < WAIT_S;
    this.rapid = rapid ? this.rapid + 1 : 0;
    this.quote = Math.max(FLOOR, Math.min(CEIL, Math.round(55 + this.level() * 18 + this.rapid * 48)));
    this.lastCallT = this.game.time;
    this.dealLive = true;
    this.closing = 0;
    // the window is the negotiation: each call lights the next envelope stack
    this.lit = Math.min(STACKS * PER_STACK, this.lit + PER_STACK);
    this.refreshEnvelopes();
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(SX, 1, SZ) });
    if (this.rapid > 0) this.game.hud.toast('HE REMEMBERS', `Price up: ${this.quote} dollars - wait ${WAIT_S} s`);
    else this.game.hud.toast('QUOTE', `${this.quote} dollars to clear one star`);
    if (this.quote > 200 || this.level() >= 4 || this.rapid >= 2) {
      this.shutWindow(SHUT_S, this.quote > 200 ? 'Too rich' : this.level() >= 4 ? 'Heat too high' : 'Too pushy');
    }
  }

  payOfficer() {
    if (this.disposed || !this.dealLive) { this.game.hud.toast('NO QUOTE', 'Call the officer first'); return; }
    if (this.shutT > 0) { this.game.hud.toast('WINDOW SHUT', `Wait ${Math.ceil(this.shutT)}s - he is not sliding it open`); return; }
    if (this.level() <= 0) { this.dealLive = false; this.game.hud.toast('ALREADY CLEAN', 'The heat faded on its own'); return; }
    if (this.game.player.cash < this.quote) { this.game.hud.toast('NOT ENOUGH CASH', `${this.quote} dollars needed`); return; }
    const q = this.quote;
    this.dealLive = false;
    this.refreshEnvelopes();
    this.game.bus.emit('cash', { amount: -q, reason: 'bribe broker' });
    if (q > 200) {
      this.closing = 10;
      this.game.hud.toast('PAPERWORK', '10 seconds to close the deal');
      return;
    }
    this.completeDeal(q);
  }

  refuseCall() {
    if (this.disposed || !this.dealLive) return;
    this.dealLive = false;
    this.addHeat(10);
    this.refreshEnvelopes();
    this.game.hud.toast('CALL REFUSED', '+10 heat - he will remember');
    this.shutT = Math.max(this.shutT, 5);
  }

  private completeDeal(q: number) {
    this.addHeat(-100); // clears about one star
    this.deals++;
    if (!this.bestQuote || q < this.bestQuote) this.bestQuote = q;
    this.save();
    this.lit = STACKS * PER_STACK; this.resetLitT = 3; this.refreshEnvelopes();
    if (q < 120) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'bribe broker bonus' });
      this.game.hud.toast('HEAT CLEARED', `+${PAY.gig} dollars bonus - sharp timing`);
    } else {
      this.game.hud.toast('HEAT CLEARED', `${q} dollars - one star gone`);
    }
  }

  /** On-air test hook: begin a negotiation with no arguments. */
  start() { this.callOfficer(); }

  stop() { this.dealLive = false; this.closing = 0; this.shutT = 0; this.lit = 0; this.refreshEnvelopes(); this.setHud(''); }

  busy(): boolean { return this.dealLive || this.closing > 0 || this.shutT > 0; }

  // ------------------------------------------------------------------ loop
  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - SX, dz = cam.z - SZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const open = this.openHours();
    this.syncLive(); // booth, officer, envelopes and kerb car only while a deal is live
    if (this.officer.object) this.officer.object.visible = this.liveShown;

    // sliding window moves only while it is travelling to its target
    const wantZ = this.shutT > 0 ? SZ + 0.05 : SZ - 1.55;
    if (Math.abs(wantZ - this.windowZ) > 0.01) {
      this.windowZ += (wantZ - this.windowZ) * Math.min(1, dt * 3.2);
      if (this.windowPane) this.windowPane.position.z = this.windowZ;
    }
    if (this.shutT > 0) {
      this.shutT -= dt;
      if (this.shutT <= 0) { this.shutT = 0; this.refreshEnvelopes(); }
    }
    if (this.resetLitT > 0) {
      this.resetLitT -= dt;
      if (this.resetLitT <= 0) { this.lit = 0; this.refreshEnvelopes(); }
    }

    if (open && dx * dx + dz * dz < 120 * 120) {
      this.officer.update(dt);
      const p = this.game.player.position;
      if ((p.x - SX) * (p.x - SX) + (p.z - SZ) * (p.z - SZ) < 64) {
        const want = Math.atan2(SX + 1.5 - p.x, SZ - 2.5 - p.z) + Math.PI;
        const off = Math.atan2(Math.sin(want - this.officerYaw), Math.cos(want - this.officerYaw));
        this.officerYaw += off * Math.min(1, dt * 3);
        this.officer.object.rotation.y = this.officerYaw;
      }
      // broker slides back behind the counter when the window shuts, steps forward when it opens
      const tx = this.shutT > 0 ? BX + 0.8 : BX - 0.6, tz = this.shutT > 0 ? SZ - 1.2 : SZ + 0.2;
      const op = this.officer.object.position;
      if ((tx - op.x) ** 2 + (tz - op.z) ** 2 > 0.002) {
        op.x += (tx - op.x) * Math.min(1, dt * 2.5);
        op.z += (tz - op.z) * Math.min(1, dt * 2.5);
      }
    }

    if (this.closing > 0) {
      this.closing -= dt;
      this.setHud(`PAPERWORK ${Math.ceil(Math.max(0, this.closing))}s - deal closing`);
      if (this.closing <= 0) { const q = this.quote; this.closing = 0; this.completeDeal(q); }
    } else if (this.dealLive && this.game.time - this.lastCallT > QUOTE_LIFE) {
      this.dealLive = false;
      this.setHud('');
    }

    // 1 Hz: heat rising to 4+ near the booth slides the window shut
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      const p = this.game.player.position;
      if (open && this.shutT <= 0 && this.level() >= 4 && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 3600) this.shutWindow(SHUT_S, 'Heat too high');
      if ((this.game as any).phone?.open && this.dealLive) {
        this.ring.setColor(this.quote < 120 ? 0x3cdc5a : this.quote > 200 ? 0xff4433 : 0xffd23f);
      }
    }
    if (this.dealLive) this.ring.set(SX, 0.05, SZ, 3 + Math.sin(this.game.time * 4) * 0.3);
    else this.ring.set(SX, 0.05, SZ, 3);

    if (open) this.game.frameBlips.push(this.blip);

    const p = this.game.player.position;
    const near = (p.x - SX) * (p.x - SX) + (p.z - SZ) * (p.z - SZ) < 36;
    if (open && this.onFoot() && near) {
      (this.game as any).interact?.offer({
        id: 'bribe-broker', x: SX, y: 1, z: SZ, r: 6, priority: 3,
        label: this.shutT > 0 ? `Window shut - ${Math.ceil(this.shutT)}s` : this.dealLive ? `Pay ${this.quote} dollars - clear 1 star` : 'Call the officer - get a quote',
        act: () => { if (this.shutT > 0) this.game.hud.toast('WINDOW SHUT', `Wait ${Math.ceil(this.shutT)}s`); else if (this.dealLive) this.payOfficer(); else this.callOfficer(); },
      });
      this.setHud(this.shutT > 0
        ? `WINDOW SHUT ${Math.ceil(this.shutT)}s - too hot`
        : this.dealLive
          ? `QUOTE ${this.quote} dollars - pay now or wait ${WAIT_S} s for less`
          : `Officer here - call for a quote (${this.level()} star${this.level() === 1 ? '' : 's'})`);
    } else if (!this.dealLive && this.closing <= 0 && this.shutT <= 0) {
      this.setHud('');
    }
  }

  debug() {
    return {
      active: this.openHours(),
      visible: this.group.visible && this.openHours(),
      deal: this.dealLive,
      busy: this.busy(),
      quote: this.quote,
      wanted: this.level(),
      deals: this.deals,
      windowShut: this.shutT > 0,
      envelopesLit: this.lit,
      car: !!this.car,
    };
  }

  dispose() {
    this.disposed = true;
    this.dealLive = false;
    this.closing = 0;
    this.shutT = 0;
    this.ledge.remove();
    this.envelopes.dispose();
    this.ring.remove();
    if (this.col) { try { this.game.world.removeCollider(this.col, false); } catch { /* world gone */ } this.col = null; }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    delete (this.game as any).bribeBroker;
  }
}
