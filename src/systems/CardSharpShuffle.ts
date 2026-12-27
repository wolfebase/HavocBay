import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props, type PropOpts } from '../render/PropKit';
import { PAY } from './Bank';
import { takeUpTo } from '../core/Wallet';

const CX = 281, CZ = 82;
const NEAR = 300;
const TABLE_Z = 70; // north sidewalk of the z=82 road: the shipped camera at z=93 looks north, so the tables must be past the road, not under the lens
const OPEN_H = 19, CLOSE_H = 2;
const RUN_TIME = 240;
const VIEW = 11, HALF = 0.55;
const TABLE_X = [263, 275, 287, 299];
const CARD_COLORS = [0xffd23f, 0x35e0ff, 0xff5a7a, 0x7dff5a];

interface Table {
  x: number;
  model: CharacterModel;
  cone: THREE.Mesh;
  coneMat: THREE.MeshBasicMaterial;
  cardMat: THREE.MeshStandardMaterial;
  card: THREE.Mesh;
  phase: number;
  sweep: number;
  yaw: number;
  seesPlayer: boolean;
  burned: number;
  done: boolean;
  shuffleCd: number;
  shuffleT: number; // -1 idle, else seconds into the current shuffle
  shuffleDur: number;
  tell: number; // 0 clean, 1 held a beat longer, 2 flipped the wrong way
}

export class CardSharpShuffle implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private staticGroup = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private swapped = 0;
  private checkAcc = 0;
  private tables: Table[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private staticGeos: THREE.BufferGeometry[] = [];
  private cardMats: THREE.MeshStandardMaterial[] = [];
  private cards: THREE.Mesh[] = [];
  private blip: Blip = { x: TABLE_X[0], z: TABLE_Z, color: '#ffd23f', size: 10 };
  private ring: InstHandle;

  constructor(private game: Game) {
    (game as any).cardSharpShuffle = this;
    this.group.name = 'card-sharp-shuffle';
    this.staticGroup.name = 'card-sharp-shuffle-static';
    this.staticGroup.userData.noCull = true; // visibility is gated solely by the 300 m camera check in update()
    this.game.gfx.scene.add(this.staticGroup);
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    this.buildTables();
    this.makeDealers();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: TABLE_Z, scale: 2.4, color: 0xffd23f, owner: this.staticGroup });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'Busted flat on your back'); });
  }

  private geo(g: THREE.BufferGeometry): THREE.BufferGeometry { this.myGeos.push(g); return g; }

  private resetCard(t: Table) {
    t.card.position.set(t.x, 1.0, TABLE_Z);
    t.card.rotation.set(-Math.PI / 2, 0, 0);
  }

  private buildDressing() {
    const defs: (PropOpts & { kind: import('../render/PropKit').PropKind })[] = [
      { x: CX, z: TABLE_Z, text: 'CARDS', kind: 'desk' },
      { x: CX, y: 4.2, z: 70, text: 'CARDS', color: 0x9a8648, kind: 'neon' },
      { x: 261, z: 72, kind: 'lamp' },
      { x: 301, z: 72, kind: 'lamp' },
      { x: CX, z: 69.5, kind: 'floodlight' },
      { x: 259, z: 69.5, rotY: 0.25, kind: 'crates' },
      { x: 303, z: 69.5, rotY: -0.2, kind: 'crates' },
      { x: 257, z: 69.5, rotY: 0.15, kind: 'barrels' },
      { x: 305, z: 69.5, rotY: -0.1, kind: 'barrels' },
      { x: 269, z: 72, rotY: Math.PI / 2, kind: 'bench' },
      { x: 293, z: 72, rotY: Math.PI / 2, kind: 'bench' },
    ];
    const tmp = new THREE.Group();
    for (const d of defs) props.add(tmp, d.kind, d);
    tmp.updateMatrixWorld(true);
    const buckets = new Map<THREE.Material, { geos: THREE.BufferGeometry[]; cast: boolean; recv: boolean }>();
    const panels: { g: THREE.BufferGeometry; mat: THREE.Material }[] = [];
    tmp.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const g = mesh.geometry.clone();
      g.applyMatrix4(mesh.matrixWorld);
      if (mesh.geometry.type === 'PlaneGeometry') { panels.push({ g, mat: mesh.material as THREE.Material }); return; }
      const mat = mesh.material as THREE.Material;
      let b = buckets.get(mat);
      if (!b) { b = { geos: [], cast: false, recv: false }; buckets.set(mat, b); }
      b.geos.push(g); b.cast = b.cast || mesh.castShadow; b.recv = b.recv || mesh.receiveShadow;
    });
    for (const [mat, b] of buckets) {
      const merged = mergeGeometries(b.geos, false);
      b.geos.forEach((g) => g.dispose());
      if (!merged) continue;
      this.staticGeos.push(merged);
      const m = new THREE.Mesh(merged, mat);
      m.castShadow = b.cast; m.receiveShadow = b.recv; m.matrixAutoUpdate = false; m.updateMatrix();
      this.staticGroup.add(m);
    }
    for (const p of panels) {
      this.staticGeos.push(p.g);
      const m = new THREE.Mesh(p.g, p.mat);
      m.matrixAutoUpdate = false; m.updateMatrix();
      this.staticGroup.add(m);
    }
  }

  private buildTables() {
    const tops: THREE.BufferGeometry[] = [];
    const legs: THREE.BufferGeometry[] = [];
    const felt: THREE.BufferGeometry[] = [];
    for (const x of TABLE_X) {
      const top = new THREE.BoxGeometry(3.2, 0.12, 1.6); top.translate(x, 0.92, TABLE_Z); tops.push(top.toNonIndexed());
      const skirt = new THREE.BoxGeometry(3.0, 0.35, 1.4); skirt.translate(x, 0.7, TABLE_Z); felt.push(skirt.toNonIndexed());
      for (const ox of [-1.4, 1.4]) for (const oz of [-0.6, 0.6]) {
        const leg = new THREE.BoxGeometry(0.12, 0.92, 0.12); leg.translate(x + ox, 0.46, TABLE_Z + oz); legs.push(leg.toNonIndexed());
      }
      const cardMat = mats.unique({ color: CARD_COLORS[TABLE_X.indexOf(x)], roughness: 0.4, emissive: CARD_COLORS[TABLE_X.indexOf(x)], emissiveIntensity: 0.7 });
      this.cardMats.push(cardMat);
      const card = new THREE.Mesh(this.geo(new THREE.PlaneGeometry(0.5, 0.7)), cardMat);
      card.rotation.x = -Math.PI / 2; card.position.set(x, 1.0, TABLE_Z);
      card.name = 'card-sharp-marked-card-' + x; this.staticGroup.add(card); this.cards.push(card);
    }
    const mergeInto = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const merged = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!merged) return;
      const mesh = new THREE.Mesh(this.geo(merged), mat);
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.staticGroup.add(mesh);
    };
    mergeInto(tops, mats.std({ color: 0x8a5a3a, roughness: 0.7 }));
    mergeInto(felt, mats.std({ color: 0x1d5c3a, roughness: 0.95 }));
    mergeInto(legs, mats.std({ color: 0x3a2c1c, roughness: 0.85 }));
  }

  private makeDealers() {
    for (let i = 0; i < TABLE_X.length; i++) {
      const female = i % 2 === 1;
      const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', female, () => 0.25 + i * 0.13));
      const dx = TABLE_X[i], dz = TABLE_Z + 2.2;
      m.object.position.set(dx, 0, dz);
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      const coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false });
      const cone = new THREE.Mesh(
        this.geo(new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2)), coneMat);
      cone.position.set(dx, 0.08, dz); cone.renderOrder = 2;
      this.group.add(cone);
      this.tables.push({
        x: TABLE_X[i], model: m, cone, coneMat,
        cardMat: this.cardMats[i], card: this.cards[i],
        phase: i * 1.7, sweep: 0.55 + i * 0.12, yaw: Math.PI, seesPlayer: false, burned: 0, done: false,
        shuffleCd: 0.5 + i * 0.4, shuffleT: -1, shuffleDur: 2.4, tell: 0,
      });
    }
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    this.active = true; this.timeLeft = RUN_TIME; this.swapped = 0; this.checkAcc = 0;
    for (let i = 0; i < this.tables.length; i++) {
      const t = this.tables[i]; t.done = false; t.burned = 0; t.seesPlayer = false;
      t.shuffleT = -1; t.tell = 0; t.shuffleCd = 0.5 + i * 0.4;
      t.cardMat.color.setHex(CARD_COLORS[i]); t.cardMat.emissive.setHex(CARD_COLORS[i]); t.cardMat.emissiveIntensity = 0.7;
      t.card.visible = true; this.resetCard(t);
    }
    this.ring.set(TABLE_X[0], 0.06, TABLE_Z, 2.4); this.ring.setColor(0xffd23f); this.ring.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'card-sharp-shuffle', text: 'Read the tell on each shuffle - double or lose petty' });
    this.game.hud.toast('CARD SHARP', 'Watch the shuffle: a held card or wrong flip pays double');
  }

  private async begin() {
    if (this.active || this.disposed) return;
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      try {
        const pick = await dlg.play([
          { who: 'Vex', text: 'Four tables, four marked cards. Watch the shuffle: one card is held a beat longer, or flipped the wrong way. Call the tell and it pays double. Call a clean shuffle and you lose petty.' },
          { who: 'player', text: 'And if a dealer catches a swap?', choice: [{ label: 'Ten seconds and heat. Deal.', value: 'yes' }, { label: 'Not tonight', value: 'no' }] },
        ]);
        if (this.disposed || pick === 'no') return;
      } catch { /* straight start */ }
    }
    this.start();
  }

  private nextIndex(): number {
    for (let i = 0; i < this.tables.length; i++) if (!this.tables[i].done) return i;
    return -1;
  }

  private swap(i: number) {
    if (!this.active) return;
    const t = this.tables[i];
    if (t.done || t.burned > 0) return;
    if (t.seesPlayer) {
      t.burned = 4;
      this.timeLeft -= 10;
      try { this.game.wanted?.addHeat(15); } catch { /* wanted optional */ }
      t.cardMat.emissive.setHex(0xff3333); t.cardMat.color.setHex(0xff3333);
      this.game.hud.toast('DEALER CAUGHT THE SWAP', '-10 seconds, +15 heat, deck burned');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(t.x, 1, TABLE_Z) });
      if (this.timeLeft <= 0) { this.end(false, 'Out of time'); return; }
      return;
    }
    t.done = true; t.shuffleT = -1; t.tell = 0; t.card.visible = false;
    this.swapped++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'card sharp swap' });
    this.game.hud.toast(`CARD SWAPPED ${this.swapped}/4`, `+${PAY.job} dollars - clean hands`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(t.x, 1, TABLE_Z) });
    const nxt = this.nextIndex();
    if (nxt < 0) { this.end(true, 'All four decks swapped'); return; }
    this.ring.set(TABLE_X[nxt], 0.06, TABLE_Z, 2.4); this.ring.setColor(0xffd23f);
  }

  private callTell(i: number) {
    if (!this.active) return;
    const t = this.tables[i];
    if (!t || t.done || t.burned > 0) return;
    if (t.shuffleT < 0) { this.game.hud.toast('NO SHUFFLE YET', 'Wait for the dealer to shuffle'); return; }
    const wasTell = t.tell;
    t.shuffleT = -1; t.tell = 0; this.resetCard(t); // the call spends this shuffle either way
    if (wasTell !== 0) {
      t.done = true; t.card.visible = false;
      this.swapped++;
      this.game.bus.emit('cash', { amount: PAY.job * 2, reason: 'card sharp tell called' });
      this.game.hud.toast(`TELL READ ${this.swapped}/4`, `+${PAY.job * 2} dollars - double for watching the hands`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(t.x, 1, TABLE_Z) });
      const nxt = this.nextIndex();
      if (nxt < 0) { this.end(true, 'All four tells read'); return; }
      this.ring.set(TABLE_X[nxt], 0.06, TABLE_Z, 2.4); this.ring.setColor(0xffd23f);
      return;
    }
    const lost = takeUpTo(this.game, PAY.petty, 'card sharp - clean shuffle called');
    t.burned = 1.5;
    t.cardMat.emissive.setHex(0xff3333); t.cardMat.color.setHex(0xff3333);
    this.game.hud.toast('CLEAN SHUFFLE', `No tell - ${lost} dollars gone, deck burned`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(t.x, 1, TABLE_Z) });
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    for (const t of this.tables) { t.shuffleT = -1; t.tell = 0; if (!t.done) this.resetCard(t); }
    this.ring.setVisible(false);
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'card sharp gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'card-sharp-shuffle' });
      this.game.hud.toast('GIG BANKED', `+${PAY.job} dollars for all four swaps`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'card-sharp-shuffle' });
      this.game.hud.toast('SHUFFLE BUSTED', why);
    }
    this.setHud('');
  }

  stop() { this.end(false, 'Called off'); }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private stepDealer(t: Table, d: number, animate: boolean, isTarget: boolean) {
    t.burned = Math.max(0, t.burned - d);
    if (t.burned === 0 && !t.done && t.cardMat.emissive.getHex() === 0xff3333) {
      const i = this.tables.indexOf(t);
      t.cardMat.color.setHex(CARD_COLORS[i]); t.cardMat.emissive.setHex(CARD_COLORS[i]);
    }
    t.yaw = Math.PI / 2 * (1 + Math.sin(this.game.time * t.sweep + t.phase));
    t.model.object.rotation.y = t.yaw;
    t.cone.position.set(t.x, 0.08, TABLE_Z + 2.2); t.cone.rotation.y = t.yaw;
    if (animate) t.model.update(d);
    this.stepShuffle(t, d, isTarget);
  }

  private stepShuffle(t: Table, d: number, isTarget: boolean) {
    if (!this.active || !isTarget || t.done) { if (t.shuffleT >= 0) { t.shuffleT = -1; this.resetCard(t); } return; }
    if (t.burned > 0) { if (t.shuffleT >= 0) { t.shuffleT = -1; this.resetCard(t); } t.shuffleCd = 0.6; return; }
    if (t.shuffleT < 0) {
      t.shuffleCd -= d;
      if (t.shuffleCd > 0) return;
      const r = Math.random();
      t.tell = r < 0.45 ? 0 : r < 0.72 ? 1 : 2; // clean about half the shuffles, so a call is a read, not a guess
      t.shuffleDur = t.tell === 1 ? 3.2 : 2.4; // held tell: the card stays up a whole beat longer
      t.shuffleT = 0;
    }
    t.shuffleT += d;
    if (t.shuffleT >= t.shuffleDur) { t.shuffleT = -1; t.tell = 0; t.shuffleCd = 1.0 + Math.random() * 1.2; this.resetCard(t); return; }
    const p = t.shuffleT / t.shuffleDur; // 0..1 through this shuffle
    const lift = t.tell === 1 ? (p < 0.45 ? p / 0.45 : p < 0.68 ? 1 : 1 - (p - 0.68) / 0.32) : Math.sin(p * Math.PI);
    t.card.position.set(t.x, 1.0 + lift * 0.2, TABLE_Z);
    // clean: card tips forward and back, never all the way over. wrong flip: it goes the other way, all the way face-down.
    t.card.rotation.set(-Math.PI / 2 + (t.tell === 2 ? -Math.sin(p * Math.PI) * Math.PI : Math.sin(p * Math.PI * 2) * 1.1), 0, 0);
  }

  private coneCheck() {
    const p = this.game.player.position;
    for (const t of this.tables) {
      const dx = p.x - t.x, dz = p.z - (TABLE_Z + 2.2);
      const dist = Math.hypot(dx, dz);
      const off = Math.atan2(dx, dz) - t.yaw;
      t.seesPlayer = dist < VIEW && Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF;
      t.coneMat.color.setHex(t.seesPlayer ? 0xff4433 : 0x66ff99);
      t.coneMat.opacity = t.seesPlayer ? 0.35 : 0.22;
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const p = this.game.player.position;
    // Static dressing (tables, lamp, crates, neon, desk, start ring) follows the CAMERA, not the player:
    // on the showreel the camera sits at (281, 93) with no player nearby, and the tables at z=70 must still show.
    const camD2 = (cam.x - CX) ** 2 + (cam.z - TABLE_Z) ** 2;
    const playerD2 = (p.x - CX) ** 2 + (p.z - TABLE_Z) ** 2;
    const camNear = camD2 < NEAR * NEAR;
    const playerNear = playerD2 < NEAR * NEAR;
    this.staticGroup.visible = camNear;
    this.group.visible = camNear || playerNear;
    if (!camNear && !playerNear) {
      this.setHud('');
      if (this.active) { this.timeLeft -= d; if (this.timeLeft <= 0) this.end(false, 'Out of time'); }
      return;
    }
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= OPEN_H || hour < CLOSE_H;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const animate = camD2 < 120 * 120 || playerD2 < 120 * 120;
    const targetIdx = this.active ? this.nextIndex() : -1;
    for (let ti = 0; ti < this.tables.length; ti++) this.stepDealer(this.tables[ti], d, animate, ti === targetIdx);

    this.checkAcc += d;
    if (this.checkAcc >= 1) { this.checkAcc = 0; this.coneCheck(); }

    if (!this.active) {
      // Start marker on the north sidewalk at (281, 70), past the z=82 road from the (281, 93) show camera.
      this.ring.setVisible(true); this.ring.set(CX, 0.06, TABLE_Z, 2.4); this.ring.setColor(0xffd23f);
      const atDesk = (p.x - CX) ** 2 + (p.z - TABLE_Z) ** 2 < 36;
      if (open && onFoot && atDesk) {
        (this.game as any).interact?.offer({
          id: 'card-sharp-start', x: CX, y: 1, z: TABLE_Z, r: 4, priority: 4,
          label: `Start card sharp round - ${PAY.job} dollars if all four swap`,
          act: () => { void this.begin(); },
        });
      }
      this.setHud(atDesk && open ? 'CARD SHARP - 4 tables, watch the dealer cones' : '');
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(false, 'Out of time'); return; }
    const idx = this.nextIndex();
    if (idx < 0) { this.end(true, 'All four swapped'); return; }
    const t = this.tables[idx];
    this.blip.x = t.x; this.blip.z = TABLE_Z;
    this.game.frameBlips.push(this.blip);
    if (onFoot && (p.x - t.x) ** 2 + (p.z - TABLE_Z) ** 2 < 16) {
      if (t.shuffleT >= 0 && t.burned <= 0) {
        (this.game as any).interact?.offer({
          id: 'card-sharp-tell', x: t.x, y: 1, z: TABLE_Z, r: 4, priority: 6, hold: 0.6,
          label: `Call the tell - ${PAY.job * 2} dollars if right, -${PAY.petty} if clean`,
          act: () => this.callTell(idx),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'card-sharp-swap', x: t.x, y: 1, z: TABLE_Z, r: 4, priority: 5, hold: 0.8,
          label: t.burned > 0 ? `Deck burned - ${Math.ceil(t.burned)}s` : t.seesPlayer ? `Swap card ${this.swapped + 1} of 4 - DEALER WATCHING` : `Swap card ${this.swapped + 1} of 4 - blind moment`,
          act: () => this.swap(idx),
        });
      }
    }
    this.setHud(`CARD SHARP ${this.swapped}/4 - ${Math.ceil(this.timeLeft)}s - ${t.burned > 0 ? 'deck burned' : t.shuffleT >= 0 ? 'shuffle: held or wrong flip?' : t.seesPlayer ? 'dealer watching' : 'wait for a shuffle'}`);
  }

  debug() {
    const t = this.nextIndex() >= 0 ? this.tables[this.nextIndex()] : null;
    return {
      active: this.active,
      visible: this.staticGroup.visible,
      staticVisible: this.staticGroup.visible,
      swapped: this.swapped,
      dealers: this.tables.length,
      timeLeft: Math.max(0, Math.round(this.timeLeft)),
      open: this.game.gfx.timeOfDay >= OPEN_H || this.game.gfx.timeOfDay < CLOSE_H,
      shuffling: !!t && t.shuffleT >= 0,
      tell: t ? t.tell : 0,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const t of this.tables) { this.group.remove(t.model.object); this.group.remove(t.cone); t.coneMat.dispose(); }
    this.tables.length = 0;
    for (const m of this.cardMats) m.dispose();
    this.cardMats.length = 0;
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    for (const g of this.staticGeos) g.dispose();
    this.staticGeos.length = 0;
    this.ring?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.staticGroup);
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).cardSharpShuffle;
  }
}
