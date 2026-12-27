import { padY } from '../world/FarPads';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 1600, CZ = -1800;
const GY = padY('AvalancheInsurance', 78.5);
const NEAR = 300;
const RUN_TIME = 240;
const LEDGE_X = 1600, LEDGE_Z = -1822;
const SAFE_X = 1568, SAFE_Z = -1768;
const SLIDE_TIME = 14;
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3();
const _c = new THREE.Color();
// crate apron spots: first two near the ledge (grab in <60 s), the rest slide down in order
const CRATE_HOME: [number, number][] = [
  [1594, -1812], [1606, -1814], [1590, -1802], [1612, -1800], [1596, -1788], [1608, -1784],
];
const CRATE_SPAWN: [number, number][] = [
  [1594, -1824], [1606, -1825], [1590, -1826], [1612, -1826], [1596, -1827], [1608, -1828],
];

interface Crate { taken: boolean; sliding: boolean; t: number; fromX: number; fromZ: number }

export class AvalancheInsurance implements System {
  static anchor = { x: CX, z: CZ, r: 100 };
  private group = new THREE.Group();
  private disposed = false;
  private geos: THREE.BufferGeometry[] = [];
  private crates!: InstBatch;
  private crateState: Crate[] = [];
  private safeRing: ReturnType<typeof inst.add> | null = null;
  private ledgeRing: ReturnType<typeof inst.add> | null = null;
  private snowFront!: THREE.Mesh;
  private frontMat: THREE.MeshBasicMaterial;
  private rescuers: CharacterModel[] = [];
  private running = false;
  private phase: 'grab' | 'slide' = 'grab';
  private runT = 0;
  private elapsed = 0;
  private meter = 0;
  private grabbed = 0;
  private slideT = 0;
  private safeHold = 0;
  private frontX = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#9fe8ff', size: 9 };

  constructor(private game: Game) {
    (game as any).avalancheInsurance = this;
    this.group.name = 'avalanche-insurance';
    this.game.gfx.scene.add(this.group);
    this.frontMat = mats.uniqueBasic({ color: 0xeaf6ff, transparent: true, opacity: 0.85, depthWrite: false });
    this.buildSlope();
    this.buildSnowWall();
    this.buildDressing();
    this.buildCrates();
    this.buildRescuers();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#cdeeff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud optional */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 16; }
  busy(): boolean { return this.running; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private merge(parts: THREE.BufferGeometry[], mat: THREE.Material) {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  // Stepped snow slope rising north from the apron, plus a flat snow apron pad.
  private buildSlope() {
    const parts: THREE.BufferGeometry[] = [];
    const pad = new THREE.BoxGeometry(56, 0.4, 56).toNonIndexed();
    pad.translate(CX, GY - 0.2, CZ - 6); parts.push(pad);
    for (let i = 0; i < 5; i++) {
      const h = 1.4 + i * 1.5;
      const g = new THREE.BoxGeometry(52 - i * 2, h, 4.4).toNonIndexed();
      g.translate(CX, GY + h / 2, LEDGE_Z + 3 + i * 4.2);
      parts.push(g);
    }
    this.merge(parts, mats.std({ color: 0xeaf4fc, roughness: 0.92 }));
    // ledge deck: orange safety trim + posts, merged
    const trim: THREE.BufferGeometry[] = [];
    const deck = new THREE.BoxGeometry(14, 0.5, 3.4).toNonIndexed(); deck.translate(LEDGE_X, GY + 7.9, LEDGE_Z); trim.push(deck);
    for (let i = -3; i <= 3; i++) {
      const post = new THREE.BoxGeometry(0.35, 1.4, 0.35).toNonIndexed();
      post.translate(LEDGE_X + i * 2, GY + 8.6, LEDGE_Z + 1.6); trim.push(post);
    }
    this.merge(trim, mats.std({ color: 0xd8601c, roughness: 0.7 }));
  }
  private buildSnowWall() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 9; i++) {
      const h = 7 + (i % 3) * 1.3;
      const g = new THREE.BoxGeometry(7.4, h, 2.2).toNonIndexed();
      g.translate(CX - 30 + i * 7.5, GY + h / 2, CZ - 34); parts.push(g);
      const cap = new THREE.BoxGeometry(7.6, 0.5, 2.6).toNonIndexed();
      cap.translate(CX - 30 + i * 7.5, GY + h + 0.25, CZ - 34); parts.push(cap);
    }
    this.merge(parts, mats.std({ color: 0xf2f9ff, roughness: 0.95 }));
    const flags: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) {
      const pole = new THREE.BoxGeometry(0.18, 4.4, 0.18).toNonIndexed();
      pole.translate(CX - 24 + i * 12, GY + 9.4, CZ - 32.8); flags.push(pole);
      const flag = new THREE.BoxGeometry(1.7, 0.8, 0.08).toNonIndexed();
      flag.translate(CX - 23.1 + i * 12, GY + 11.2, CZ - 32.8); flags.push(flag);
    }
    this.merge(flags, mats.std({ color: 0xff5340, roughness: 0.6 }));
  }

  private buildDressing() {
    props.add(this.group, 'stall', { x: 1586, y: GY, z: -1792, rotY: 0.35, text: 'SNOW CREW', color: 0x35c4ff });
    props.add(this.group, 'floodlight', { x: 1608, y: GY, z: -1828, rotY: Math.PI });
    props.add(this.group, 'floodlight', { x: 1592, y: GY, z: -1828, rotY: Math.PI });
    props.add(this.group, 'lamp', { x: 1576, y: GY, z: -1782 });
    props.add(this.group, 'lamp', { x: 1624, y: GY, z: -1796 });
    props.add(this.group, 'cones', { x: 1588, y: GY, z: -1816, rotY: 0.2 });
    props.add(this.group, 'cones', { x: 1612, y: GY, z: -1816, rotY: -0.15 });
    props.add(this.group, 'crates', { x: 1622, y: GY, z: -1820, rotY: -0.3 });
    this.ledgeRing = inst.add('ring', { x: LEDGE_X, y: GY + 0.15, z: LEDGE_Z, scale: 3.2, color: 0xffc93c, owner: this.group });
    this.safeRing = inst.add('ring', { x: SAFE_X, y: GY + 0.15, z: SAFE_Z, scale: 4.2, color: 0x3cdc5a, owner: this.group });
    // the slide front: one translucent wall that sweeps south when the avalanche goes
    this.snowFront = new THREE.Mesh(new THREE.BoxGeometry(56, 9, 2.4), this.frontMat);
    this.geos.push(this.snowFront.geometry);
    this.snowFront.position.set(CX, GY + 4.5, CZ - 36);
    this.snowFront.visible = false;
    this.group.add(this.snowFront);
  }

  private buildCrates() {
    this.crates = inst.batch(prop('crateUnit'), 6, { owner: this.group, base: new THREE.Matrix4().makeScale(1.5, 1.5, 1.5), color: 0xd8a04a });
    this.crateState = CRATE_HOME.map(() => ({ taken: false, sliding: false, t: 0, fromX: 0, fromZ: 0 }));
    for (let i = 0; i < 6; i++) this.placeCrate(i, CRATE_SPAWN[i][0], CRATE_SPAWN[i][1]);
  }

  private placeCrate(i: number, x: number, z: number) {
    _p.set(x, GY + 0.75, z); _q.identity(); _s.set(1, 1, 1);
    _m.compose(_p, _q, _s);
    this.crates.setMatrixAt(i, _m);
    this.crates.setColorAt(i, _c.setHex(i % 2 ? 0xc47f34 : 0xd8a04a));
  }

  private buildRescuers() {
    const spots: [number, number, number][] = [
      [1584, -1790, 0.6], [1588.5, -1793, -0.4], [1570, -1768, Math.PI], [1564, -1772, Math.PI * 0.8],
    ];
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(i % 2 ? MODELS['woman'] : MODELS['man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.15 + i * 0.13));
      m.object.position.set(spots[i][0], GY, spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => m.play('idle', 0)).catch(() => { /* placeholder stays */ });
      this.rescuers.push(m);
      this.group.add(m.object);
    }
  }

  start() {
    if (this.running || this.disposed || !this.open()) return;
    if (!charge(this.game, PAY.petty, 'avalanche insurance entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return;
    }
    this.running = true; this.phase = 'grab';
    this.runT = RUN_TIME; this.elapsed = 0; this.meter = 0; this.grabbed = 0;
    this.slideT = 0; this.safeHold = 0; this.snowFront.visible = false;
    for (let i = 0; i < 6; i++) {
      this.crateState[i] = { taken: false, sliding: false, t: 0, fromX: CRATE_SPAWN[i][0], fromZ: CRATE_SPAWN[i][1] };
      this.placeCrate(i, CRATE_SPAWN[i][0], CRATE_SPAWN[i][1]);
    }
    try { this.game.bus.emit('mission', { kind: 'start', id: 'avalanche-insurance', text: 'Grab crates before the avalanche - reach the green safe ring' }); } catch { /* optional */ }
    this.game.hud.toast('AVALANCHE INSURANCE', `4 minutes - grab crates, watch the meter, escape to the green ring`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, GY + 1, CZ) }); } catch { /* optional */ }
  }

  stop() {
    if (!this.running) return;
    this.running = false; this.snowFront.visible = false; this.setHud('');
    try { this.game.bus.emit('mission', { kind: 'fail', id: 'avalanche-insurance' }); } catch { /* optional */ }
  }

  private grab(i: number) {
    const c = this.crateState[i];
    if (!c || c.taken || c.sliding || !this.running) return;
    c.taken = true;
    _p.set(CRATE_HOME[i][0], GY - 2, CRATE_HOME[i][1]); _q.identity(); _s.set(0.001, 0.001, 0.001);
    _m.compose(_p, _q, _s); this.crates.setMatrixAt(i, _m);
    this.grabbed++;
    this.meter = Math.min(100, this.meter + 15);
    try { this.game.wanted.addHeat(6); } catch { /* wanted optional */ }
    this.game.hud.toast(`CRATE ${this.grabbed}/6`, `Meter ${Math.round(this.meter)} - the snow is restless`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.4, position: new THREE.Vector3(CRATE_HOME[i][0], GY + 1, CRATE_HOME[i][1]) }); } catch { /* optional */ }
  }

  private bank(caught: boolean) {
    const haul = this.grabbed * PAY.petty;
    let bonus = 0;
    if (this.grabbed >= 6) bonus = PAY.score;
    else if (this.grabbed >= 5) bonus = PAY.job;
    let total = haul + bonus;
    if (caught) total = Math.floor(total / 2);
    if (total > 0) this.game.bus.emit('cash', { amount: total, reason: 'avalanche insurance haul' });
    this.game.hud.toast(caught ? 'BURIED - HALF KEPT' : 'HAUL BANKED', `+${total} dollars - ${this.grabbed} crates`);
    try { this.game.bus.emit('mission', { kind: caught ? 'fail' : 'pass', id: 'avalanche-insurance' }); } catch { /* optional */ }
    this.running = false; this.snowFront.visible = false; this.setHud('');
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (this.open()) this.game.frameBlips.push(this.blip);
    for (const r of this.rescuers) r.update(dt);
    const p = this.game.player;
    if (!this.running) {
      if (this.open() && p && !p.vehicle && !(this.game as any).dead && (p.position.x - LEDGE_X) ** 2 + (p.position.z - LEDGE_Z) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'avalanche-insurance-start', x: LEDGE_X, y: GY + 1, z: LEDGE_Z, r: 7, priority: 4,
          label: `Work the slide - ${PAY.petty} dollars entry, 4 minutes`,
          act: () => this.start(),
        });
        this.setHud(`AVALANCHE INSURANCE 10:00-16:00 - entry ${PAY.petty} dollars - grab crates, beat the meter`);
      } else this.setHud('');
      return;
    }
    if (!p || p.vehicle || (this.game as any).dead) { this.stop(); return; }
    const d = Math.min(dt, 0.05);
    this.runT -= d; this.elapsed += d;
    if (this.runT <= 0) { this.bank(true); return; }
    if (this.phase === 'grab') {
      this.meter = Math.min(100, this.meter + d * 2.1);
      // crates slide down into reach, one every 6 seconds, faster as the meter climbs
      for (let i = 0; i < 6; i++) {
        const c = this.crateState[i];
        if (c.taken) continue;
        if (!c.sliding && this.elapsed > i * 6) { c.sliding = true; c.t = 0; }
        if (c.sliding) {
          c.t += d * 0.5;
          const k = Math.min(1, c.t);
          const x = c.fromX + (CRATE_HOME[i][0] - c.fromX) * k;
          const z = c.fromZ + (CRATE_HOME[i][1] - c.fromZ) * k;
          this.placeCrate(i, x, z);
          if (k >= 1) c.sliding = false;
        }
      }
      if (this.meter >= 100) {
        this.phase = 'slide'; this.slideT = SLIDE_TIME;
        this.snowFront.visible = true; this.frontX = CZ - 36;
        this.game.hud.toast('AVALANCHE!', 'Run to the green safe ring - hold inside it!');
        try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/slide_001.ogg', { volume: 0.7, position: new THREE.Vector3(CX, GY + 2, CZ) }); } catch { /* optional */ }
      } else {
        // nearest grabbable crate
        let best = -1, bd = 9.5;
        for (let i = 0; i < 6; i++) {
          const c = this.crateState[i];
          if (c.taken || c.sliding) continue;
          const dd = (p.position.x - CRATE_HOME[i][0]) ** 2 + (p.position.z - CRATE_HOME[i][1]) ** 2;
          if (dd < bd) { bd = dd; best = i; }
        }
        if (best >= 0) {
          (this.game as any).interact?.offer({
            id: `avalanche-crate-${best}`, x: CRATE_HOME[best][0], y: GY + 1, z: CRATE_HOME[best][1], r: 3.2, priority: 5, hold: 1,
            label: `Hold to grab crate ${this.grabbed + 1}/6 - meter +15`,
            act: () => this.grab(best),
          });
        }
        this.setHud(`CRATES ${this.grabbed}/6 - METER ${Math.round(this.meter)} - ${Math.ceil(this.runT)}s left - 5 pays ${PAY.job}, 6 pays ${PAY.score}`);
      }
    } else {
      // slide: front sweeps south, safe ring banks the haul
      this.slideT -= d;
      this.frontX += d * 5.2;
      this.snowFront.position.z = this.frontX;
      const inSafe = (p.position.x - SAFE_X) ** 2 + (p.position.z - SAFE_Z) ** 2 < 18;
      if (inSafe) {
        this.safeHold += d;
        this.safeRing?.setColor(0x9dff9d);
        if (this.safeHold >= 2) { this.bank(false); return; }
      } else {
        this.safeHold = Math.max(0, this.safeHold - d * 2);
        this.safeRing?.setColor(0x3cdc5a);
      }
      this.setHud(`AVALANCHE! ${Math.ceil(this.slideT)}s - hold in the green ring ${inSafe ? Math.min(2, this.safeHold).toFixed(1) : '0.0'}/2s - ${this.grabbed}/6 crates`);
      if (this.slideT <= 0) { this.bank(true); return; }
    }
  }
  debug() {
    return { active: this.running, visible: this.group.visible, phase: this.phase, meter: Math.round(this.meter), grabbed: this.grabbed, open: this.open(), runT: Math.max(0, Math.ceil(this.runT)) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.crates?.dispose();
    this.ledgeRing?.remove(); this.ledgeRing = null;
    this.safeRing?.remove(); this.safeRing = null;
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.frontMat.dispose();
    for (const r of this.rescuers) { try { (r as any).dispose?.(); } catch { /* model cleanup is best-effort */ } }
    this.rescuers.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).avalancheInsurance;
  }
}
