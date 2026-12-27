import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

/**
 * Pool Deck Pile-Up - the float that keeps paying (Palm Flats, west sidewalk of the 492 / -410 crossing).
 * The fun is greed: a pile-up auto-starts every 4 real minutes for 90 s. Hold to grab float rings - each
 * pays PAY.petty into the pot and adds 25 heat. Cash out any time, or keep grabbing: all 8 rings bank a
 * PAY.gig jackpot and push the heat hard. Rings and loungers only exist while a pile-up is live; the
 * lanes stay free (everything sits 11-19 m west of the road centre line).
 */

const CX = 492;
const CZ = -410;
const DX = 479; // deck centre (live), west pavement of street x = 492
const DZ = -410;
const FRONT_X = 479, FRONT_Z = -420; // rest front: POOL sign + 2.5 m ring, 13 m west / 10 m south of the road lines
const NEAR = 300;
const DURATION = 90;
const CYCLE = 240; // 4 real minutes
const RINGS = 8;
const RING_HEAT = 25;

const RING_X = [477, 481];
const RING_Z = [-418, -412, -406, -400];
const COLORS = [0xff5a3c, 0xffd23f, 0x35e0ff, 0x3cdc5a, 0xff7ac8, 0xff8c1a, 0x9a6bff, 0x4dd8ff];

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function part(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const n = g.attributes.position.count;
  const cols = new Float32Array(n * 3);
  _c.setHex(hex);
  for (let i = 0; i < n; i++) { cols[i * 3] = _c.r; cols[i * 3 + 1] = _c.g; cols[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz);
  g.translate(x, y, z);
  return g;
}

export class PoolDeckPileUp implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private live = new THREE.Group(); // rings, lounger, ped - only while a pile-up is live
  private ringMarker: InstHandle;
  private floats!: InstBatch;
  private ped: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: DX, z: DZ, color: '#35e0ff', size: 9, job: true };
  private disposed = false;

  private active = false;
  private joined = false;
  private got = 0;
  private pot = 0;
  private timeLeft = 0;
  private nextIn = 12; // first pile-up rolls up fast so the show spot is alive
  private tick = 0;
  private onDeath = () => { if (!this.disposed) this.end('You went down - pot lost'); };

  constructor(private game: Game) {
    (game as any).poolDeckPileUp = this;
    this.group.name = 'pool-deck-pile-up';
    this.live.name = 'pool-deck-live';
    this.live.visible = false;
    this.group.add(this.live);
    this.game.gfx.scene.add(this.group);

    // Float rings: one SharedInst batch of flat hoops, hidden until a pile-up starts.
    const base = new THREE.Matrix4().makeRotationX(-Math.PI / 2).multiply(new THREE.Matrix4().makeScale(1.15, 1.15, 1.15));
    this.floats = inst.batch('hoop', RINGS, { owner: this.live, base, color: 0xffffff });
    this.floats.visible = false;
    for (let i = 0; i < RINGS; i++) {
      _m.makeTranslation(RING_X[i % 2], 0.28, RING_Z[Math.floor(i / 2)]);
      this.floats.setMatrixAt(i, _m);
      this.floats.setColorAt(i, _c.setHex(COLORS[i]));
    }
    this.ringMarker = inst.add('ring', { x: FRONT_X, y: 0.06, z: FRONT_Z, scale: 2.5, color: 0x35e0ff, owner: this.group });
    // At rest only this POOL sign and the 2.5 m ring show; the deck is live-only.
    props.add(this.group, 'sign', { x: 482, z: FRONT_Z, rotY: Math.PI / 2, text: 'POOL', color: 0x35e0ff });

    this.buildDeck();
    this.buildLounger();
    this.makePed();
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#8fe9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', this.onDeath);
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'pool-deck', name: 'POOL DECK', glyph: 'P', bg: '#0e7f8c',
        rows: () => [
          { t: this.active ? 'Pile-up live' : 'Pool Deck pile-up', s: this.active ? `${this.got}/${RINGS} floats - ${this.pot} dollars pot` : `Next pile-up in ${Math.max(0, Math.ceil(this.nextIn))}s`, c: '#35e0ff' },
          { t: 'Join the pile-up', s: `Each float pays ${PAY.petty} dollars, +${RING_HEAT} heat`, act: () => this.join() },
          { t: 'Cash out', s: this.pot > 0 ? `Bank ${this.pot} dollars` : 'Nothing banked yet', act: () => this.cashOut() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, joined: this.joined, got: this.got, pot: this.pot, timeLeft: Math.round(Math.max(0, this.timeLeft)), nextIn: Math.round(Math.max(0, this.nextIn)) };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  /** Live-only deck props on the west pavement, facing the road. */
  private buildDeck() {
    const accent = 0x35e0ff;
    props.add(this.live, 'neon', { x: 481.6, y: 4.2, z: DZ, rotY: Math.PI / 2, text: 'POOL DECK', color: accent });
    props.add(this.live, 'lamp', { x: 474, z: -402 });
    props.add(this.live, 'stall', { x: 475, z: -422, rotY: Math.PI / 2, text: 'FLOATS', color: 0xff5a3c });
    props.add(this.live, 'desk', { x: 476, z: -422, rotY: Math.PI / 2, text: 'CASH OUT', color: accent });
    props.add(this.live, 'cones', { x: 478, z: -422, rotY: Math.PI / 2 });
    props.add(this.live, 'floodlight', { x: 473, z: -424, rotY: Math.PI });
  }

  /** One merged lounger: frame, deck, pillow and trim. */
  private buildLounger() {
    const parts: THREE.BufferGeometry[] = [
      part(new THREE.BoxGeometry(1.9, 0.18, 0.55), 0x8a6a40, 0, 0.32, 0, 0, 0.55),
      part(new THREE.BoxGeometry(1.7, 0.12, 0.42), 0x2fa8c8, 0, 0.45, 0, 0, 0.55),
      part(new THREE.BoxGeometry(0.5, 0.14, 0.38), 0xffd23f, -0.6, 0.54, 0, 0, 0.55),
      part(new THREE.BoxGeometry(0.12, 0.3, 0.12), 0x5a4630, -0.85, 0.15, 0.55, 0, 0.55),
      part(new THREE.BoxGeometry(0.12, 0.3, 0.12), 0x5a4630, 0.85, 0.15, -0.55, 0, 0.55),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.position.set(478, 0, -407);
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.live.add(mesh);
  }

  private makePed() {
    try {
      const m = new CharacterModel(MODELS.woman);
      m.applyLook(randomLook('beach', true, () => 0.42));
      m.object.position.set(477, 0, -411);
      m.object.rotation.y = Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.live.add(m.object);
      this.ped = m;
    } catch { /* ped optional */ }
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true; this.joined = false;
    this.got = 0; this.pot = 0; this.timeLeft = DURATION;
    for (let i = 0; i < RINGS; i++) this.floats.handles[i].setVisible(true);
    this.floats.visible = true;
    this.live.visible = true;
    this.ringMarker.setColor(0xffd23f);
    this.game.bus.emit('mission', { kind: 'start', id: 'pool-deck-pile-up', text: 'Pool Deck pile-up - grab floats, cash out' });
    this.game.hud.toast('PILE-UP!', 'Floats are out - grab one, then another. Heat rises with every ring.');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(DX, 1, DZ) }); } catch { /* optional */ }
  }

  stop() { this.end(); }
  cancel() { this.end(); }
  abort() { this.end(); }

  private end(why?: string) {
    if (!this.active) { this.nextIn = CYCLE; return; }
    this.active = false; this.joined = false;
    this.live.visible = false;
    this.floats.visible = false;
    this.ringMarker.setColor(0x35e0ff);
    this.setHud('');
    if (why) this.game.hud.toast('PILE-UP OVER', why);
    this.nextIn = CYCLE;
  }

  private join() {
    if (!this.active || this.joined || this.disposed) return;
    this.joined = true;
    this.game.hud.toast('JOINED', 'Hold at a float to grab it - each ring adds heat.');
    try { this.ped?.play('dance', 0.2); } catch { /* optional */ }
  }

  private collect(i: number) {
    if (!this.active || !this.joined || i < 0 || i >= RINGS || this.floats.handles[i].visible === false) return;
    this.floats.handles[i].setVisible(false);
    this.got++;
    this.pot += PAY.petty;
    try { this.game.wanted.addHeat(RING_HEAT); } catch { /* wanted optional */ }
    if (this.got >= RINGS) {
      this.pot += PAY.gig; // the full set pays the gig on top of the pot
      try { this.game.wanted.addHeat(200); } catch { /* wanted optional */ }
      this.game.hud.toast('ALL 8 FLOATS!', `Jackpot: +${PAY.gig} dollars on the pot - heat is boiling`);
    } else {
      this.game.hud.toast(`FLOAT ${this.got}/${RINGS}`, `+${PAY.petty} dollars pot - heat +${RING_HEAT}. One more?`);
    }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.45, position: new THREE.Vector3(RING_X[i % 2], 1, RING_Z[Math.floor(i / 2)]) }); } catch { /* optional */ }
    try { this.ped?.play('dance', 0.2); } catch { /* optional */ }
  }

  private cashOut() {
    if (!this.active || !this.joined || this.pot <= 0) return;
    const amount = this.pot;
    this.game.bus.emit('cash', { amount, reason: 'pool deck pile-up' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'pool-deck-pile-up', text: `Cashed out ${amount} dollars` });
    this.game.hud.toast('CASHED OUT', `+${amount} dollars - you got away clean`);
    this.end();
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    if (far) {
      this.group.visible = false;
      if (!this.active) {
        this.nextIn -= d;
        if (this.nextIn <= 0) this.start();
      } else this.timeLeft -= d, this.timeLeft <= 0 && this.end('Time up - pot lost');
      return;
    }
    this.group.visible = true;

    if (!this.active) {
      this.nextIn -= d;
      if (this.nextIn <= 0) this.start();
    } else {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.end('Time up - pot lost'); return; }
      // 1 Hz tick: warm the marker ring as the pot grows, and keep the blip alive.
      this.tick += d;
      if (this.tick >= 1) {
        this.tick = 0;
        this.ringMarker.setColor(this.got >= 4 ? 0xff5a3c : this.got > 0 ? 0xffd23f : 0x35e0ff);
      }
      this.game.frameBlips.push(this.blip);
    }
    if (this.active && this.ped) {
      const dx = cam.x - DX, dz = cam.z - DZ;
      if (dx * dx + dz * dz < 120 * 120) this.ped.update(d);
    }

    const p = this.game.player.position;
    const nearDeck = (p.x - DX) ** 2 + (p.z - DZ) ** 2 < 49;
    const usable = nearDeck && !this.game.player.vehicle && !this.game.dead;
    if (!usable) { this.setHud(this.active && nearDeck ? '' : ''); if (!nearDeck) this.setHud(''); return; }

    const interact = (this.game as any).interact;
    if (!this.active) { this.setHud(''); return; }
    if (!interact) { this.setHud(''); return; }
    if (!this.joined) {
      interact.offer({
        id: 'pool-deck-join', x: DX, y: 1, z: DZ, r: 6, priority: 3,
        label: `Join the pile-up - floats pay ${PAY.petty} dollars, +${RING_HEAT} heat`,
        act: () => this.join(),
      });
      this.setHud(`PILE-UP LIVE - ${Math.ceil(this.timeLeft)}s - join for floats`);
      return;
    }
    // Cash out first at the desk, then the nearest free float.
    interact.offer({
      id: 'pool-deck-cashout', x: 476, y: 1, z: -422, r: 5, priority: 3,
      label: this.pot > 0 ? `Cash out - bank ${this.pot} dollars` : 'Cash out - nothing banked yet',
      act: () => this.cashOut(),
    });
    let best = -1, bestD = 49; // 7 m
    for (let i = 0; i < RINGS; i++) {
      if (this.floats.handles[i].visible === false) continue;
      const dd = (p.x - RING_X[i % 2]) ** 2 + (p.z - RING_Z[Math.floor(i / 2)]) ** 2;
      if (dd < bestD) { best = i; bestD = dd; }
    }
    if (best >= 0) {
      interact.offer({
        id: `pool-deck-float-${best}`, x: RING_X[best % 2], y: 1, z: RING_Z[Math.floor(best / 2)], r: 2.5, priority: 5, hold: 1,
        label: `Hold to grab float ${this.got + 1}/${RINGS} - +${PAY.petty} dollars, +${RING_HEAT} heat`,
        act: () => this.collect(best),
      });
    }
    this.setHud(`FLOATS ${this.got}/${RINGS} - pot ${this.pot} dollars - ${Math.ceil(this.timeLeft)}s - cash out soon`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.floats.dispose();
    this.ringMarker.remove();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).poolDeckPileUp;
  }
}
