import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 205, CZ = -164;          // road centre (z = -164); the corner lives on the sidewalk
const PZ = CZ - 12;                  // 12 m north of the z=-164 road (205, -176), lanes stay free
const NEAR = 300;
const OPEN_H = 16, CLOSE_H = 23;
const HOLD_S = 180;                  // a truce must hold 3 minutes
const BRIBE_COST = 25;
const FAIL_HEAT = 15;
const TRUCE_FLOOR = 35;              // either crew below this breaks the truce
const DEAL_AT = 55;                  // both crews at/above this sign the truce
const DISPUTE_WINDOW = 15;
const NAME_A = 'Ember Line', NAME_B = 'Harbor Hands';

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface CrewPed { model: CharacterModel; clip: string; }

export class CeasefireTranslator implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private frontGroup = new THREE.Group();
  private liveGroup = new THREE.Group();
  private liveShown = false;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ring!: InstHandle;
  private orbs!: InstBatch;
  private cones!: InstBatch;
  private blip: Blip = { x: CX, z: PZ, color: '#3cdc5a', size: 9 };
  private pedsA: CrewPed[] = [];
  private pedsB: CrewPed[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private steam: THREE.Mesh | null = null;
  private phase: 'idle' | 'truce' = 'idle';
  private choosing = false;
  private mediating = false;
  private trustA = 45;
  private trustB = 45;
  private held = 0;                 // truces that survived the full 10 minutes
  private truceEnd = 0;
  private nextDispute = 0;
  private disputeActive = false;
  private disputeUntil = 0;
  private cooldownUntil = 0;
  private acc = 0;
  private shownTrustA = -1;
  private shownTrustB = -1;

  constructor(private game: Game) {
    (game as any).ceasefireTranslator = this;
    this.group.name = 'ceasefire-translator';
    this.group.userData.noBatch = true;
    this.frontGroup.name = 'ceasefire-front';
    this.liveGroup.name = 'ceasefire-live';
    this.liveGroup.visible = false;
    this.group.add(this.frontGroup, this.liveGroup);
    this.game.gfx.scene.add(this.group);
    // At rest: only the TALK sign on the pavement (2 m clear of the ring) and the ring.
    props.add(this.frontGroup, 'sign', { x: CX, z: PZ - 2.8, rotY: Math.PI, text: 'TALK', color: 0x3cdc5a });
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: PZ, scale: 2.5, color: 0x3cdc5a, owner: this.frontGroup });
    this.cones = inst.batch(prop('coneUnit'), 4, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(0.4, 0.8, 0.4), color: 0xff8830 });
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(CX - 6 + i * 4, 0, PZ + 3.5); // south side: 14.5 m off street z=-164
      this.cones.setMatrixAt(i, _m);
    }
    this.orbs = inst.batch('orb', 6, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(0.35, 0.35, 0.35) });
    this.spawnCrews();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.load();
    this.refreshOrbs();
  }

  busy(): boolean { return this.phase === 'truce' || this.choosing || this.mediating; }

  start() { if (!this.disposed && this.phase === 'idle' && !this.choosing) void this.negotiate(); }

  stop() {
    if (this.phase === 'truce') { this.phase = 'idle'; this.disputeActive = false; this.setHud(''); this.setLive(false); }
  }

  private vpart(src: THREE.BufferGeometry[], geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
    const g = geo.toNonIndexed();
    g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(1, 1, 1)));
    const c = new THREE.Color(hex), n = g.attributes.position.count, arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    src.push(g);
  }
  private build() {
    // Tea garden for enemies: round table, two facing chairs, brass samovar, flower tubs, hedge, lantern line.
    // Run-only: all of this lives in liveGroup, hidden at rest (front = TALK sign + ring only).
    props.add(this.liveGroup, 'lamp', { x: CX + 7, z: PZ, color: 0xffd27a });
    const lit: THREE.BufferGeometry[] = [], glow: THREE.BufferGeometry[] = [];
    this.vpart(lit, new THREE.CylinderGeometry(0.75, 0.75, 0.06, 20), 0x6b4a33, CX, 0.78, PZ);
    this.vpart(lit, new THREE.CylinderGeometry(0.08, 0.12, 0.75, 10), 0x4a3524, CX, 0.38, PZ);
    for (const dz of [-1.35, 1.35]) { // chairs facing each other across the table
      this.vpart(lit, new THREE.BoxGeometry(0.55, 0.07, 0.55), 0x6b4a33, CX, 0.45, PZ + dz, 0, dz < 0 ? Math.PI : 0, 0);
      this.vpart(lit, new THREE.BoxGeometry(0.55, 0.6, 0.07), 0x8a6a44, CX, 0.75, PZ + dz + (dz < 0 ? -0.26 : 0.26), 0, dz < 0 ? Math.PI : 0, 0);
      this.vpart(lit, new THREE.BoxGeometry(0.07, 0.45, 0.07), 0x4a3524, CX - 0.22, 0.22, PZ + dz - 0.22);
      this.vpart(lit, new THREE.BoxGeometry(0.07, 0.45, 0.07), 0x4a3524, CX + 0.22, 0.22, PZ + dz - 0.22);
      this.vpart(lit, new THREE.BoxGeometry(0.07, 0.45, 0.07), 0x4a3524, CX - 0.22, 0.22, PZ + dz + 0.22);
      this.vpart(lit, new THREE.BoxGeometry(0.07, 0.45, 0.07), 0x4a3524, CX + 0.22, 0.22, PZ + dz + 0.22);
    }
    // samovar in brass on the table
    this.vpart(lit, new THREE.CylinderGeometry(0.16, 0.2, 0.42, 12), 0xb8924e, CX, 1.02, PZ);
    this.vpart(lit, new THREE.SphereGeometry(0.13, 12, 8), 0xc9a35a, CX, 1.26, PZ);
    this.vpart(lit, new THREE.BoxGeometry(0.05, 0.05, 0.22), 0xb8924e, CX + 0.2, 0.98, PZ);
    this.vpart(lit, new THREE.TorusGeometry(0.12, 0.02, 6, 12), 0x8a6a30, CX, 1.38, PZ, 0, 0, 0);
    for (const [tx, tz] of [[CX - 2.3, PZ - 2.1], [CX + 2.3, PZ - 2.1], [CX - 2.3, PZ + 2.1], [CX + 2.3, PZ + 2.1]] as const) {
      this.vpart(lit, new THREE.CylinderGeometry(0.42, 0.34, 0.55, 12), 0xa85a34, tx, 0.28, tz);
      this.vpart(lit, new THREE.SphereGeometry(0.34, 10, 8), 0x3f5a47, tx, 0.68, tz, 0, 0, 0);
      this.vpart(glow, new THREE.SphereGeometry(0.09, 8, 6), 0xff7a9a, tx - 0.15, 0.85, tz + 0.12);
      this.vpart(glow, new THREE.SphereGeometry(0.09, 8, 6), 0xffd98a, tx + 0.14, 0.82, tz - 0.1);
      this.vpart(glow, new THREE.SphereGeometry(0.09, 8, 6), 0xffffff, tx, 0.92, tz);
    }
    this.vpart(lit, new THREE.BoxGeometry(5.4, 1.1, 0.6), 0x3f5a47, CX, 0.55, PZ + 3.1); // low hedge at the back
    this.vpart(lit, new THREE.SphereGeometry(0.5, 10, 8), 0x476b52, CX - 2.2, 1.2, PZ + 3.1);
    this.vpart(lit, new THREE.SphereGeometry(0.5, 10, 8), 0x476b52, CX, 1.25, PZ + 3.1);
    this.vpart(lit, new THREE.SphereGeometry(0.5, 10, 8), 0x476b52, CX + 2.2, 1.2, PZ + 3.1);
    for (const px of [CX - 3.2, CX + 3.2]) this.vpart(lit, new THREE.CylinderGeometry(0.05, 0.05, 2.6, 8), 0x4a3524, px, 1.3, PZ - 1.6);
    this.vpart(lit, new THREE.BoxGeometry(6.4, 0.03, 0.03), 0x4a3524, CX, 2.55, PZ - 1.6);
    for (let i = 0; i < 4; i++) {
      const lx = CX - 2.4 + i * 1.6;
      this.vpart(glow, new THREE.SphereGeometry(0.22, 10, 8), 0xffc37a, lx, 2.3, PZ - 1.6, 0, 0, 0);
      this.vpart(lit, new THREE.ConeGeometry(0.26, 0.12, 10), 0x6b4a33, lx, 2.56, PZ - 1.6);
    }
    for (const k of ['lit', 'glow'] as const) {
      const arr = k === 'lit' ? lit : glow;
      const geo = mergeGeometries(arr, false); if (!geo) continue;
      arr.forEach((p) => p.dispose()); this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, k === 'lit' ? mats.std({ vertexColors: true, roughness: 0.8 }) : mats.basic({ vertexColors: true }));
      mesh.castShadow = k === 'lit'; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.liveGroup.add(mesh);
    }
    this.steam = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.09, 0.5, 8), mats.uniqueBasic({ color: 0xffffff, transparent: true, opacity: 0.35, depthWrite: false }));
    this.steam.position.set(CX, 1.6, PZ);
    this.steam.visible = false;
    this.liveGroup.add(this.steam);
  }

  private spawnCrews() {
    const mk = (x: number, z: number, seed: number, female: boolean, faceEast: boolean): CrewPed => {
      const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
      try { m.applyLook(randomLook('gang', female, () => 0.15 + seed * 0.13)); } catch { /* default look */ }
      m.object.position.set(x, 0, z);
      m.object.rotation.y = faceEast ? Math.PI / 2 : -Math.PI / 2;
      m.whenReady.then(() => { if (!this.disposed) { try { m.play('idle', 0); } catch { /* clip optional */ } } }).catch(() => {});
      this.liveGroup.add(m.object);
      return { model: m, clip: 'idle' };
    };
    this.pedsA = [mk(CX - 8, PZ - 1, 21, false, true), mk(CX - 6.5, PZ + 2, 22, true, true), mk(CX - 9, PZ + 3, 23, false, true)];
    this.pedsB = [mk(CX + 8, PZ - 1, 24, false, false), mk(CX + 6.5, PZ + 2, 25, true, false), mk(CX + 9, PZ + 3, 26, false, false)];
    const spots: Array<[number, number]> = [
      [CX - 8, PZ - 1], [CX - 6.5, PZ + 2], [CX - 9, PZ + 3],
      [CX + 8, PZ - 1], [CX + 6.5, PZ + 2], [CX + 9, PZ + 3],
    ];
    for (let i = 0; i < 6; i++) { _m.makeTranslation(spots[i][0], 2.4, spots[i][1]); this.orbs.setMatrixAt(i, _m); }
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-ceasefire-translator') ?? '{}');
      this.trustA = Math.max(0, Math.min(100, Number(s.trustA) || 45));
      this.trustB = Math.max(0, Math.min(100, Number(s.trustB) || 45));
      this.held = Math.max(0, Math.floor(Number(s.held) || 0));
    } catch { /* first run */ }
  }

  private save() {
    try { localStorage.setItem('havocbay-ceasefire-translator', JSON.stringify({ trustA: this.trustA, trustB: this.trustB, held: this.held })); } catch { /* private mode */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private clampTrust() {
    this.trustA = Math.max(0, Math.min(100, Math.round(this.trustA)));
    this.trustB = Math.max(0, Math.min(100, Math.round(this.trustB)));
  }

  private refreshOrbs() {
    if (this.trustA === this.shownTrustA && this.trustB === this.shownTrustB) return;
    this.shownTrustA = this.trustA; this.shownTrustB = this.trustB;
    for (let i = 0; i < 3; i++) this.orbs.setColorAt(i, _c.setHex(this.trustA >= 60 ? 0x3cdc5a : this.trustA >= 45 ? 0xffd23f : 0xff4444));
    for (let i = 3; i < 6; i++) this.orbs.setColorAt(i, _c.setHex(this.trustB >= 60 ? 0x3cdc5a : this.trustB >= 45 ? 0xffd23f : 0xff4444));
  }

  private sound(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(CX, 1, PZ) }); } catch { /* optional */ }
  }

  private canBribe(): boolean { return typeof this.game.player.cash === 'number' && this.game.player.cash >= BRIBE_COST; }

  private payBribe(who: string) {
    if (!this.canBribe()) { this.game.hud.toast('NOT ENOUGH CASH', `${BRIBE_COST} dollars needed`); return false; }
    this.game.bus.emit('cash', { amount: -BRIBE_COST, reason: `bribe ${who}` });
    return true;
  }

  // One dialogue round: every choice moves one crew's trust up and the other's down - never both for free.
  private async round(idx: number, big: boolean, inTruce = false): Promise<boolean> {
    const dlg = (this.game as any).dialogue;
    if (typeof dlg?.play !== 'function') return false;
    const choices = [
      { label: `Back ${NAME_A} - their trust up, ${NAME_B} down`, value: 'a' },
      { label: `Back ${NAME_B} - their trust up, ${NAME_A} down`, value: 'b' },
      { label: 'Even hand - both crews gain a little', value: 'even' },
    ];
    if (this.canBribe()) {
      choices.push({ label: `Bribe ${NAME_A} - ${BRIBE_COST} dollars`, value: 'bribeA' });
      choices.push({ label: `Bribe ${NAME_B} - ${BRIBE_COST} dollars`, value: 'bribeB' });
    }
    const lines: Array<{ who: string; text: string; choice?: Array<{ label: string; value: string }> }> = [
      { who: NAME_A, text: idx === 0
        ? `This corner feeds our people, ${NAME_A === 'Ember Line' ? 'Harbor Hands' : 'Ember Line'}. You pick a side, we move on.`
        : 'You have not heard us out yet. The street is still hot.' },
      { who: NAME_B, text: idx === 0
        ? 'We kept this block calm for years. Do not hand it away for a handshake.'
        : 'Talk straight. We want calm, not a favour traded for a fight.' },
      { who: 'player', text: `Round ${idx + 1}: how do you answer?`, choice: choices },
    ];
    const pick = await dlg.play(lines);
    if (this.disposed || this.phase !== (inTruce ? 'truce' : 'idle')) return false;
    if (pick === 'a') { this.trustA += big ? 18 : 10; this.trustB -= big ? 7 : 6; }
    else if (pick === 'b') { this.trustB += big ? 18 : 10; this.trustA -= big ? 7 : 6; }
    else if (pick === 'even') { this.trustA += big ? 8 : 7; this.trustB += big ? 8 : 7; }
    else if (pick === 'bribeA' && this.payBribe(NAME_A)) { this.trustA += big ? 20 : 14; this.trustB -= 5; }
    else if (pick === 'bribeB' && this.payBribe(NAME_B)) { this.trustB += big ? 20 : 14; this.trustA -= 5; }
    else return false;
    this.clampTrust(); this.save(); this.refreshOrbs();
    this.game.hud.toast('TRUST SHIFTED', `${NAME_A} ${this.trustA} - ${NAME_B} ${this.trustB} - both need ${DEAL_AT} to sign`);
    return true;
  }

  private async negotiate() {
    if (this.phase !== 'idle' || this.choosing || this.game.time < this.cooldownUntil) return;
    this.choosing = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'ceasefire-translator', text: `${NAME_A} vs ${NAME_B}` });
    try {
      const dlg = (this.game as any).dialogue;
      if (typeof dlg?.play !== 'function') { this.trustA = 60; this.trustB = 60; this.startTruce(); return; }
      let ok = true;
      for (let r = 0; r < 3; r++) { if (!(await this.round(r, true))) { ok = false; break; } }
      if (!ok || this.disposed || this.phase !== 'idle') return;
      if (this.trustA >= DEAL_AT && this.trustB >= DEAL_AT) this.startTruce();
      else {
        this.game.bus.emit('mission', { kind: 'fail', id: 'ceasefire-translator', text: 'No deal yet' });
        this.game.hud.toast('NO DEAL YET', `${NAME_A} ${this.trustA} - ${NAME_B} ${this.trustB} - both need ${DEAL_AT}. Talk again later.`);
        this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
        this.cooldownUntil = this.game.time + 20;
      }
    } catch { /* dialogue unavailable: leave the corner idle */ }
    finally { this.choosing = false; }
  }

  private startTruce() {
    this.phase = 'truce';
    this.truceEnd = this.game.time + HOLD_S;
    this.nextDispute = this.game.time + 45 + Math.random() * 25;
    this.disputeActive = false;
    this.ring.setColor(0x3cdc5a);
    this.game.hud.toast('TRUCE SIGNED', `${NAME_A} and ${NAME_B} stand down for ${HOLD_S / 60} minutes - keep the street calm`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
  }

  private async mediate() {
    if (this.phase !== 'truce' || this.mediating || !this.disputeActive) return;
    this.mediating = true;
    try {
      const ok = await this.round(0, false, true);
      if (!ok) { this.disputeActive = false; this.nextDispute = this.game.time + 45 + Math.random() * 25; return; }
      this.disputeActive = false;
      this.nextDispute = this.game.time + 45 + Math.random() * 25;
      this.game.hud.toast('DISPUTE CALMED', `${NAME_A} ${this.trustA} - ${NAME_B} ${this.trustB}`);
      if (this.trustA < TRUCE_FLOOR || this.trustB < TRUCE_FLOOR) this.failTruce(`${this.trustA < this.trustB ? NAME_A : NAME_B} walked away - trust fell to ${Math.min(this.trustA, this.trustB)}`);
    } catch { /* keep the truce ticking */ }
    finally { this.mediating = false; }
  }

  private failTruce(reason: string) {
    if (this.phase !== 'truce') return;
    this.phase = 'idle'; this.disputeActive = false;
    try { this.game.wanted?.addHeat?.(FAIL_HEAT); } catch { /* wanted optional */ }
    this.game.bus.emit('mission', { kind: 'fail', id: 'ceasefire-translator', text: reason });
    this.game.hud.toast('TRUCE BROKEN', `${reason} - +${FAIL_HEAT} heat`);
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
    this.trustA = 40; this.trustB = 40; this.save(); this.refreshOrbs();
    this.ring.setColor(0xffd23f);
    this.cooldownUntil = this.game.time + 20;
    this.setHud('');
  }

  private succeedTruce() {
    this.phase = 'idle'; this.disputeActive = false;
    this.held++;
    const pay = this.held >= 2 ? PAY.gig : PAY.job;
    this.game.bus.emit('mission', { kind: 'pass', id: 'ceasefire-translator', text: `${this.held} truce${this.held === 1 ? '' : 's'} held` });
    this.game.bus.emit('cash', { amount: pay, reason: 'ceasefire truce held' });
    this.game.hud.toast('STREET STAYED CALM', `${HOLD_S / 60} minutes held - +${pay} dollars - truces held: ${this.held}${this.held < 2 ? ' (one more pays the gig)' : ''}`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    this.trustA = 55; this.trustB = 55; this.save(); this.refreshOrbs();
    this.ring.setColor(0xffd23f);
    this.setHud('');
  }

  private setLive(v: boolean) {
    if (this.liveShown === v) return;
    this.liveShown = v;
    this.liveGroup.visible = v;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    this.setLive(this.phase === 'truce' || this.choosing);
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - PZ) ** 2;
    this.group.visible = camD2 < NEAR * NEAR;
    if (!this.group.visible) { if (this.steam) this.steam.visible = false; return; }
    if (this.steam) { this.steam.visible = this.liveShown && camD2 < 14400; this.steam.scale.set(1, 1 + Math.sin(this.game.time * 2.2) * 0.25, 1); this.steam.position.y = 1.6 + Math.sin(this.game.time * 1.7) * 0.04; }
    this.ring.setVisible(true);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const nearPlayer = (p.x - CX) ** 2 + (p.z - PZ) ** 2 < 144;

    if (this.liveShown && camD2 < 120 * 120) {
      for (const c of [...this.pedsA, ...this.pedsB]) { try { c.model.update(dt); } catch { /* not ready */ } }
    }

    if (this.phase === 'truce') {
      this.acc += dt;
      if (this.acc >= 1) {   // 1 Hz trust / dispute check
        this.acc = 0;
        if (this.game.time >= this.truceEnd) { this.succeedTruce(); return; }
        if (this.disputeActive && this.game.time >= this.disputeUntil) {
          this.trustA -= 18; this.trustB -= 18; this.clampTrust(); this.save(); this.refreshOrbs();
          this.disputeActive = false;
          this.nextDispute = this.game.time + 45 + Math.random() * 25;
          this.game.hud.toast('DISPUTE IGNORED', `${NAME_A} ${this.trustA} - ${NAME_B} ${this.trustB}`);
          if (this.trustA < TRUCE_FLOOR || this.trustB < TRUCE_FLOOR) this.failTruce('The crews fought it out alone');
        } else if (!this.disputeActive && !this.mediating && this.game.time >= this.nextDispute) {
          this.disputeActive = true; this.disputeUntil = this.game.time + DISPUTE_WINDOW;
          this.game.hud.toast('DISPUTE!', 'The crews are arguing again - mediate at the stall now');
          this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
        }
      }
      this.blip.x = CX; this.blip.z = PZ; this.blip.color = this.disputeActive ? '#ff4444' : '#3cdc5a';
      this.game.frameBlips.push(this.blip);
      const left = Math.max(0, Math.ceil(this.truceEnd - this.game.time));
      this.setHud(this.disputeActive
        ? `TRUCE ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} - DISPUTE! mediate now - trust ${this.trustA}/${this.trustB}`
        : `TRUCE ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} - street calm - trust ${this.trustA}/${this.trustB} - held ${this.held}`);
      if (onFoot && this.disputeActive) {
        (this.game as any).interact?.offer({
          id: 'ceasefire-mediate', x: CX, y: 1, z: PZ, r: 6, priority: 9,
          label: `Mediate the dispute - trust ${this.trustA}/${this.trustB}`,
          act: () => void this.mediate(),
        });
      }
      return;
    }

    // Idle: invitation only when the player actually stands at the corner.
    if (onFoot && this.open() && nearPlayer && this.game.time >= this.cooldownUntil) {
      (this.game as any).interact?.offer({
        id: 'ceasefire-talk', x: CX, y: 1, z: PZ, r: 6, priority: 5,
        label: `Talk ${NAME_A} and ${NAME_B} down - trust ${this.trustA}/${this.trustB}`,
        act: () => void this.negotiate(),
      });
      this.blip.x = CX; this.blip.z = PZ; this.blip.color = '#3cdc5a';
      this.game.frameBlips.push(this.blip);
      this.setHud(`CEASEFIRE - ${NAME_A} ${this.trustA} / ${NAME_B} ${this.trustB} - truces held ${this.held}`);
    } else if (nearPlayer) {
      this.setHud(this.open() ? 'CEASEFIRE - crews are waiting for a word' : `CEASEFIRE - crews meet ${OPEN_H}:00-${CLOSE_H}:00`);
    } else this.setHud('');
  }

  debug() {
    return {
      active: this.phase !== 'idle' || this.choosing, visible: this.group.visible,
      phase: this.phase, trustA: this.trustA, trustB: this.trustB, held: this.held,
      remaining: this.phase === 'truce' ? Math.max(0, Math.ceil(this.truceEnd - this.game.time)) : 0,
      dispute: this.disputeActive,
    };
  }

  dispose() {
    this.disposed = true;
    this.phase = 'idle'; this.disputeActive = false;
    for (const c of [...this.pedsA, ...this.pedsB]) { try { this.group.remove(c.model.object); } catch { /* gone */ } }
    this.pedsA = []; this.pedsB = [];
    this.ring.remove();
    this.cones.dispose();
    this.orbs.dispose();
    for (const g of this.myGeos) g.dispose();
    if (this.steam) { this.steam.geometry.dispose(); (this.steam.material as THREE.Material).dispose(); this.steam = null; }
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).ceasefireTranslator;
  }
}
