import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// The fun is: a lasting choice - carry, drive or hide each remembers, and the
// corner pays (and looks) differently on the next visit.
const CX = 20, CZ = -70;   // stall strip moved +20 m east and 2 m south along the sidewalk (x 20 is 20 m off the x = 0 road, z -70 is 12 m off the z = -82 road)
const NEAR = 300;
const OPEN_H = 10, CLOSE_H = 20;
const STRANGER_X = 22.5, STRANGER_Z = -70.3;
const SAVE_KEY = 'havocbay-helpful-stranger';

type Favour = 'carry' | 'hide' | 'drive';
const FAVOURS: Favour[] = ['carry', 'hide', 'drive'];
// What the street expects next, cycled by how many favours were already picked.
const MOODS: Favour[] = ['carry', 'hide', 'drive'];
// Pavement posts, all 12 m off a street centre line (z = -70 is 12 m off
// z = -82; x = 12 / 34 keep 12 m off x = 0). Hidden until a visit starts.
const POSTS: Array<{ name: string; x: number; z: number }> = [
  { name: 'North Post', x: 20, z: -70 },
  { name: 'East Post', x: 34, z: -70 },
  { name: 'West Post', x: 12, z: -94 },
];
const TIME: Record<Favour, number> = { carry: 150, hide: 120, drive: 90 };
const HOLD: Record<Favour, number> = { carry: 1.8, hide: 1.5, drive: 0.8 };
const MULT: Record<Favour, number> = { carry: 1.5, hide: 1, drive: 0.8 };
const COLOUR: Record<Favour, number> = { carry: 0xff9a3d, hide: 0x35e0ff, drive: 0x3cdc5a };
const COLOUR_CSS: Record<Favour, string> = { carry: '#ff9a3d', hide: '#35e0ff', drive: '#3cdc5a' };

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
function tintGeo(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry { const n = g.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3); for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; } return g.setAttribute('color', new THREE.BufferAttribute(a, 3)); }

interface Helper { model: CharacterModel }

export class HelpfulStranger implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: STRANGER_Z, color: '#ffd23f', size: 9 };
  private accent = mats.unique({ color: 0x2a2a2a, roughness: 0.5, emissive: 0x888888, emissiveIntensity: 0.7 });
  private stranger!: CharacterModel;
  private helpers: Helper[] = [];
  private postRings!: InstBatch;
  private postBoxes!: InstBatch;
  private flutter!: InstBatch;
  private myGeos: THREE.BufferGeometry[] = [];
  private choice: Favour = 'carry';
  private visits = 0;
  private completions = 0;
  private earned = 0;
  private active = false;
  private choosing = false;
  private idx = 0;
  private timeLeft = 0;
  private cooldownUntil = 0;
  private tickAcc = 0;
  private postBorn = 0;

  constructor(private game: Game) {
    (game as any).helpfulStranger = this;
    this.group.name = 'helpful-stranger';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.load();
    this.build();
    // One post batch per kind (rings + parcel boxes), set once at build.
    this.postRings = inst.batch('ring', 3, { owner: this.group, base: new THREE.Matrix4().makeScale(2.4, 2.4, 2.4), color: 0xffd23f });
    this.postBoxes = inst.batch('box', 3, { owner: this.group, base: new THREE.Matrix4().makeScale(0.9, 0.9, 0.9), color: 0xd8a84f });
    for (let i = 0; i < POSTS.length; i++) {
      _m.makeTranslation(POSTS[i].x, 0.05, POSTS[i].z);
      this.postRings.setMatrixAt(i, _m);
      _m.makeTranslation(POSTS[i].x, 0.45, POSTS[i].z);
      this.postBoxes.setMatrixAt(i, _m);
    }
    this.postRings.visible = false;
    this.postBoxes.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.makeStranger();
    this.applyChoice();
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}');
      if (FAVOURS.includes(s.choice)) this.choice = s.choice;
      this.visits = Math.max(0, Math.floor(Number(s.visits) || 0));
      this.completions = Math.max(0, Math.floor(Number(s.completions) || 0));
      this.earned = Math.max(0, Math.floor(Number(s.earned) || 0));
    } catch { /* first run */ }
  }

  private save() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ choice: this.choice, visits: this.visits, completions: this.completions, earned: this.earned })); } catch { /* private mode */ }
  }

  /** The wall of small favours: a 2.6 x 1.6 m notice board under a shingle
   *  roof at (22.5, -71.8), 60 paper slips (one third flutter), hooks with
   *  an umbrella, pump, lead, red ladder and cake tin, a bicycle with a
   *  basket, and one glowing lamp over the board. The stall stays dark
   *  green and cream. */
  private build() {
    props.add(this.group, 'stall', { x: 20, z: -70, rotY: Math.PI, text: 'HELPER', color: 0x3f5a47 });
    props.add(this.group, 'bench', { x: 25.2, z: -70.6, rotY: Math.PI });
    props.add(this.group, 'lamp', { x: 15.8, z: -70.4 });
    const parts: THREE.BufferGeometry[] = [], glow: THREE.BufferGeometry[] = [];
    const P = (list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
      const t = g.toNonIndexed(); const n = t.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      t.setAttribute('color', new THREE.BufferAttribute(a, 3)); list.push(t);
    };
    const BX = 22.5, BZ = -71.8;
    // Posts and board.
    for (const dx of [-1.2, 1.2]) P(parts, new THREE.BoxGeometry(0.14, 2.1, 0.14), 0x6b4a33, BX + dx, 1.05, BZ);
    P(parts, new THREE.BoxGeometry(2.6, 1.6, 0.08), 0x6b4a33, BX, 1.55, BZ);
    P(parts, new THREE.BoxGeometry(2.44, 1.44, 0.03), 0xefe4cc, BX, 1.55, BZ + 0.05);
    // Shingle roof.
    P(parts, new THREE.BoxGeometry(3.0, 0.08, 0.9), 0x4a3a2c, BX, 2.45, BZ, -0.18);
    for (let i = 0; i < 6; i++) P(parts, new THREE.BoxGeometry(0.46, 0.03, 0.8), 0x5a4636, BX - 1.25 + i * 0.5, 2.5 + (i % 2) * 0.02, BZ - 0.02, -0.18);
    // 40 static paper slips in cream, pale coral and pale green.
    const slipCols = [0xfff6dd, 0xf2b8a0, 0xbcd8b0];
    let seed = 11; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let i = 0; i < 40; i++) {
      P(parts, new THREE.BoxGeometry(0.26, 0.34, 0.015), slipCols[i % 3], BX - 1.08 + (i % 8) * 0.31 + (rnd() - 0.5) * 0.03, 1.05 + Math.floor(i / 8) * 0.42 + (rnd() - 0.5) * 0.03, BZ + 0.075, 0, (rnd() - 0.5) * 0.2);
    }
    // Hooks below with things to borrow.
    for (let i = 0; i < 5; i++) P(parts, new THREE.SphereGeometry(0.04, 8, 6), 0xb8924e, BX - 1.0 + i * 0.5, 0.62, BZ + 0.08);
    P(parts, new THREE.ConeGeometry(0.22, 0.55, 8), 0xd9705a, BX - 1.0, 0.28, BZ + 0.18, 0, 0, 0.12); // umbrella
    P(parts, new THREE.CylinderGeometry(0.05, 0.05, 0.4, 8), 0x8a929a, BX - 0.5, 0.35, BZ + 0.18, 0, 0, 0.5); // pump
    P(parts, new THREE.TorusGeometry(0.14, 0.025, 6, 12, Math.PI * 1.4), 0x6b4a33, BX, 0.32, BZ + 0.18); // lead
    P(parts, new THREE.BoxGeometry(0.06, 0.7, 0.06), 0xc0392b, BX + 0.5, 0.4, BZ + 0.18, 0, 0, 0.1); // red ladder
    P(parts, new THREE.BoxGeometry(0.06, 0.7, 0.06), 0xc0392b, BX + 0.68, 0.4, BZ + 0.18, 0, 0, -0.1);
    for (let i = 0; i < 4; i++) P(parts, new THREE.BoxGeometry(0.2, 0.03, 0.04), 0x8a929a, BX + 0.59, 0.15 + i * 0.16, BZ + 0.18);
    P(parts, new THREE.BoxGeometry(0.3, 0.12, 0.24), 0xb8bcc2, BX + 1.0, 0.28, BZ + 0.18); // cake tin
    // Bicycle with a basket leaning at the side.
    const CXB = 20.6, CZB = -70.9;
    for (const dx of [-0.55, 0.55]) {
      const w = new THREE.TorusGeometry(0.32, 0.03, 8, 18).toNonIndexed(); w.translate(CXB + dx, 0.32, CZB); parts.push(tintGeo(w, 0x1a1c1e));
    }
    const frameGeo = new THREE.CylinderGeometry(0.03, 0.03, 1.1, 6).toNonIndexed(); frameGeo.rotateZ(Math.PI / 2 - 0.35); frameGeo.translate(CXB, 0.55, CZB); parts.push(tintGeo(frameGeo, 0x3f5a47));
    P(parts, new THREE.BoxGeometry(0.4, 0.24, 0.28), 0xb8924e, CXB + 0.45, 0.62, CZB + 0.05); // basket
    P(parts, new THREE.BoxGeometry(0.3, 0.06, 0.2), 0x6b4a33, CXB - 0.15, 0.78, CZB); // seat
    // Lamp over the board: post, arm and a glowing head (choice colour).
    P(parts, new THREE.BoxGeometry(0.1, 2.3, 0.1), 0x2c333a, BX + 1.45, 1.15, BZ - 0.15);
    P(parts, new THREE.BoxGeometry(0.08, 0.08, 0.5), 0x2c333a, BX + 1.45, 2.3, BZ + 0.08);
    const fg = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (fg) { this.myGeos.push(fg); const m = new THREE.Mesh(fg, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.3 })); m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    const gg = glow.length ? mergeGeometries(glow, false) : null; // empty since the board lost its lamps: merging nothing threw, and the whole feature was gone
    glow.forEach((g) => g.dispose());
    if (gg) { this.myGeos.push(gg); const m = new THREE.Mesh(gg, mats.uniqueBasic({ vertexColors: true })); m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    // Glowing lamp head (accent takes the saved favour colour).
    const headGeo = new THREE.SphereGeometry(0.14, 10, 8); this.myGeos.push(headGeo);
    const head = new THREE.Mesh(headGeo, this.accent); head.position.set(BX + 1.45, 2.24, BZ + 0.28); head.castShadow = false; this.group.add(head);
    // 20 fluttering slips (one third of the 60): SharedInst boxes, animated in update().
    this.flutter = inst.batch('box', 20, { owner: this.group, base: new THREE.Matrix4().makeScale(0.26, 0.34, 0.015), color: 0xfff6dd });
    for (let i = 0; i < 20; i++) {
      _m.makeTranslation(BX - 1.08 + (i % 8) * 0.31, 1.05 + Math.floor(i / 8) * 0.42, BZ + 0.09);
      this.flutter.setMatrixAt(i, _m);
      _c.setHex([0xfff6dd, 0xf2b8a0, 0xbcd8b0][i % 3]); this.flutter.setColorAt(i, _c);
    }
  }

  private makeStranger() {
    const m = new CharacterModel(MODELS.woman);
    try { m.applyLook(randomLook('casual', true, () => 0.42)); } catch { /* default look */ }
    m.object.position.set(STRANGER_X, 0, STRANGER_Z);
    m.object.rotation.y = Math.PI; // faces the road / show camera
    m.whenReady.then(() => { if (!this.disposed) { try { m.play('idle', 0); } catch { /* clip optional */ } } }).catch(() => {});
    this.group.add(m.object);
    this.stranger = m;
  }

  private spawnHelper(x: number, z: number, seed: number, female: boolean, kind: 'worker' | 'gang' | 'casual') {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    try { m.applyLook(randomLook(kind, female, () => 0.15 + seed * 0.17)); } catch { /* default look */ }
    m.object.position.set(x, 0, z);
    m.object.rotation.y = Math.atan2(CX - x, STRANGER_Z - z);
    m.whenReady.then(() => { if (!this.disposed) { try { m.play('idle', 0); } catch { /* clip optional */ } } }).catch(() => {});
    this.group.add(m.object);
    return { model: m };
  }

  // The corner remembers: lamp colour, helper crowd and looks all follow the
  // last favour. At most 3 helpers + the stranger = 4 peds.
  private applyChoice() {
    this.accent.emissive.setHex(COLOUR[this.choice]);
    this.accent.emissiveIntensity = 1.3;
    for (const h of this.helpers) { try { this.group.remove(h.model.object); } catch { /* gone */ } }
    this.helpers = [];
    if (this.disposed) return;
    if (this.choice === 'carry') {
      this.helpers.push(this.spawnHelper(18.4, -69.2, 1, false, 'worker'));
      this.helpers.push(this.spawnHelper(35.6, -69.4, 2, true, 'worker'));
      this.helpers.push(this.spawnHelper(12.4, -70.6, 3, false, 'worker'));
    } else if (this.choice === 'hide') {
      this.helpers.push(this.spawnHelper(17.6, -70.4, 4, true, 'gang'));
      this.helpers.push(this.spawnHelper(24.4, -70.2, 5, false, 'gang'));
      this.helpers.push(this.spawnHelper(21.8, -71.6, 6, true, 'gang'));
    } else {
      this.helpers.push(this.spawnHelper(18.2, -69.4, 7, false, 'casual'));
      this.helpers.push(this.spawnHelper(24.2, -69.8, 8, true, 'casual'));
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy(): boolean { return this.active || this.choosing; }

  private postPay(): number { return Math.round(PAY.job * MULT[this.choice]); }
  private addHeat(h: number) { try { this.game.wanted?.addHeat?.(h); } catch { /* wanted optional */ } }
  private sound(path: string) { try { (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(CX, 1, STRANGER_Z) }); } catch { /* optional */ } }

  // On-air / test entry: start a visit with the saved favour, no dialogue.
  start() {
    if (this.active || this.choosing || this.disposed) return;
    this.startVisit(this.choice, this.visits > 0);
  }
  stop() {
    if (this.active) this.endVisit(false, 'Visit stopped');
    this.choosing = false;
  }

  private async ask() {
    if (this.active || this.choosing || this.game.time < this.cooldownUntil || !this.open()) return;
    const dlg = (this.game as any).dialogue as { play(lines: unknown[]): Promise<string | null> } | undefined;
    if (!dlg || typeof dlg.play !== 'function') {
      // No dialogue engine: fall back to the last remembered favour.
      this.game.hud.toast('HELPER', `No talk engine - running the last favour: ${this.choice}`);
      this.startVisit(this.choice, this.visits > 0);
      return;
    }
    this.choosing = true;
    try {
      const expected = MOODS[this.visits % MOODS.length];
      const pick = await dlg.play([
        { who: 'Stranger', text: `Same corner, different favour every visit. This street expects ${expected} today - pick wrong and you lose 10 seconds.` },
        { who: 'Stranger', text: `Carry: heavy parcels, ${Math.round(PAY.job * 1.5)} dollars a post, but heat follows. Hide: ${PAY.job} a post and the heat melts. Drive: ${Math.round(PAY.job * 0.8)} a post, but fast - work them from a car.` },
        { who: 'player', text: 'What do you need?', choice: [
          { label: `Carry the parcels - ${Math.round(PAY.job * 1.5)} dollars, heat follows`, value: 'carry' },
          { label: `Hide the parcels - ${PAY.job} dollars, heat melts`, value: 'hide' },
          { label: `Drive the parcels - fast, from a car`, value: 'drive' },
          { label: 'Not now', value: 'none' },
        ] },
      ]);
      if (this.disposed || !pick || pick === 'none' || !FAVOURS.includes(pick as Favour)) return;
      this.startVisit(pick as Favour, this.visits > 0);
    } catch { /* dialogue hiccup: no visit, player can ask again */ }
    finally { this.choosing = false; }
  }

  private startVisit(pick: Favour, hadChoice: boolean) {
    if (this.active || this.disposed) return;
    const expected = MOODS[this.visits % MOODS.length];
    const wrong = hadChoice && pick !== expected;
    this.choice = pick;
    this.visits++;
    this.save();
    this.applyChoice();
    this.active = true; this.idx = 0;
    this.timeLeft = TIME[pick] - (wrong ? 10 : 0);
    this.postBorn = this.game.time;
    this.game.bus.emit('mission', { kind: 'start', id: 'helpful-stranger', text: `Helper: ${pick} - 3 posts` });
    this.game.bus.emit('toast', { big: wrong ? 'WRONG FAVOUR' : 'FAVOUR TAKEN', small: wrong ? `${pick} is not what this street expects -10 seconds` : `${pick} - ${this.postPay()} dollars a post, all 3 pays ${PAY.gig} dollars` });
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
    this.postRings.visible = true;
    this.postBoxes.visible = true;
    this.refreshPosts();
  }

  private refreshPosts() {
    for (let i = 0; i < POSTS.length; i++) {
      this.postRings.handles[i].setColor(i < this.idx ? 0x3cdc5a : i === this.idx ? 0xffd23f : 0x888888);
      this.postBoxes.handles[i].setVisible(i >= this.idx);
    }
  }

  private completePost() {
    if (!this.active) return;
    const p = POSTS[this.idx];
    const pay = this.postPay();
    this.earned += pay;
    this.game.bus.emit('cash', { amount: pay, reason: `helper post ${this.idx + 1}: ${p.name} (${this.choice})` });
    if (this.choice === 'carry') this.addHeat(12);
    else if (this.choice === 'hide') this.addHeat(-25);
    this.game.hud.toast(`POST ${this.idx + 1}/3`, `${p.name} - +${pay} dollars${this.choice === 'carry' ? ' (heat +12)' : this.choice === 'hide' ? ' (heat -25)' : ''}`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    this.idx++;
    if (this.idx >= POSTS.length) { this.endVisit(true, 'All 3 posts worked'); return; }
    this.postBorn = this.game.time;
    this.refreshPosts();
  }

  private endVisit(ok: boolean, reason: string) {
    if (!this.active) return;
    this.active = false;
    this.postRings.visible = false;
    this.postBoxes.visible = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'helpful-stranger', text: reason });
    if (ok) {
      this.completions++;
      this.earned += PAY.gig;
      if (this.choice === 'carry') this.addHeat(20);
      else if (this.choice === 'hide') this.addHeat(-30);
      this.save();
      this.game.bus.emit('cash', { amount: PAY.gig, reason: `helper complete (${this.choice})` });
      this.game.hud.toast('ALL 3 POSTS', `Bonus +${PAY.gig} dollars - the corner now remembers: ${this.choice}`);
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    } else {
      this.game.hud.toast('VISIT ENDED', reason);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
    }
    this.cooldownUntil = this.game.time + 20;
    this.applyChoice(); // show the remembered favour on the corner itself
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (!this.active) this.setHud(''); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const isOpen = this.open();
    if (this.stranger) {
      this.stranger.object.visible = isOpen || this.active;
      try { this.stranger.update(dt); } catch { /* not ready */ }
    }
    for (const h of this.helpers) { try { h.model.update(dt); } catch { /* not ready */ } }
    if (this.flutter) { // lower edges of one third of the slips flutter
      const w = Math.sin(this.game.time * 2.2) * 0.12;
      for (let i = 0; i < 20; i++) { _m.makeRotationX(w * (i % 2 ? 1 : -1)).setPosition(22.5 - 1.08 + (i % 8) * 0.31, 1.05 + Math.floor(i / 8) * 0.42, -71.71); this.flutter.setMatrixAt(i, _m); }
    }
    // 1 Hz choice check: the street mood is re-read (HUD/blip below are
    // per-frame, cheap deduped writes) and hide favours slowly cool heat.
    this.tickAcc += dt;
    if (this.tickAcc >= 1) {
      this.tickAcc = 0;
      if (this.active && this.choice === 'hide' && this.game.wanted?.level > 0) this.addHeat(-2);
    }

    if (!this.active) {
      if (onFoot && isOpen && this.game.time >= this.cooldownUntil && (p.x - STRANGER_X) ** 2 + (p.z - STRANGER_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'helpful-stranger-ask', x: STRANGER_X, y: 1, z: STRANGER_Z, r: 6, priority: 5,
          label: this.visits ? `Ask the stranger - last favour: ${this.choice} - 3 posts` : 'Ask the stranger for a favour - carry, hide or drive',
          act: () => void this.ask(),
        });
        this.blip.x = STRANGER_X; this.blip.z = STRANGER_Z; this.blip.color = '#ffd23f';
        this.game.frameBlips.push(this.blip);
        this.setHud(`HELPER - ${this.visits ? `last favour: ${this.choice} - ` : ''}${this.completions} visits done - ${OPEN_H}:00-${CLOSE_H}:00`);
      } else {
        this.setHud(isOpen ? 'HELPER - talk to the stranger by the stall' : `HELPER - stranger back at ${OPEN_H}:00`);
      }
      return;
    }

    this.timeLeft -= dt;
    if (this.game.dead || this.timeLeft <= 0) { this.endVisit(false, this.game.dead ? 'You went down' : 'The street moved on - time ran out'); return; }
    const post = POSTS[this.idx];
    this.blip.x = post.x; this.blip.z = post.z; this.blip.color = COLOUR_CSS[this.choice];
    this.game.frameBlips.push(this.blip);
    const canWork = this.choice === 'drive' ? !this.game.dead : onFoot;
    if (canWork && (p.x - post.x) ** 2 + (p.z - post.z) ** 2 < 16) {
      (this.game as any).interact?.offer({
        id: `helpful-stranger-post-${this.idx}`, x: post.x, y: 1, z: post.z, r: 4, priority: 8, hold: HOLD[this.choice],
        vehicleOk: this.choice === 'drive',
        label: `${this.choice === 'drive' ? 'Drive' : this.choice === 'hide' ? 'Hide' : 'Carry'} post ${this.idx + 1}/3 - ${post.name} - ${this.postPay()} dollars`,
        act: () => this.completePost(),
      });
    }
    this.setHud(`HELPER ${this.idx + 1}/3 - ${post.name} - ${Math.ceil(this.timeLeft)}s - ${this.choice} ${this.postPay()} dollars`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, choosing: this.choosing, idx: this.idx, choice: this.choice, visits: this.visits, completions: this.completions, earned: this.earned, timeLeft: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.choosing = false;
    for (const h of this.helpers) { try { this.group.remove(h.model.object); } catch { /* gone */ } }
    this.helpers = [];
    if (this.stranger) { try { this.group.remove(this.stranger.object); } catch { /* gone */ } }
    this.postRings?.dispose();
    this.postBoxes?.dispose();
    this.flutter?.dispose();
    this.accent.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).helpfulStranger;
  }
}
