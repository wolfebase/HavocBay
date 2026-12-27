import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

// Rust Docks net-cast raft off the quay: throw ahead of a moving fish school.
// Tap once to wind up (power grows, preview ring shows the landing), turn to lead
// the school, tap again to release. A clean catch needs the net on the school
// when it lands - the school keeps swimming during the whole flight.
const CX = -945, CZ = 50;            // anchor / raft centre (open water off the quay)
const STALL_X = -933;                // stall 12 m east of the raft edge, facing the camera spot
const DECK_Y = 0.55;                 // raft deck above the sea surface (SEA = -0.6)
const SX = -932, SZ = 50;            // school arena centre
const RX = 17, RZ = 24;              // school arena ellipse
const CATCH_R = 4.4;                 // net centre to school centre, metres
const ROUND_T = 300, NEED = 4;       // 4 clean casts in 5 minutes
const WIND_MAX = 2.6;                // seconds of wind-up to full power
const FLIGHT_T = 0.65;               // net arc time
const SCARE_T = 20;                  // school flees this long after a miss
const NEAR = 300;
const FISH_N = 18;
const PLAT_X = CX - 5;                 // raised casting platform, west end of the raft
const PLAT_TOP = 1.06;                 // platform deck above raft deck
const OFFER_R = 18;                    // covers the whole raft (stall to platform is 17 m)
const SEA_Y = -0.35;                   // fish shimmer just under the surface

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _col = new THREE.Color();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = geo.attributes.position.count;
  const c = new Float32Array(n * 3); _col.setHex(hex);
  for (let i = 0; i < n; i++) { c[i * 3] = _col.r; c[i * 3 + 1] = _col.g; c[i * 3 + 2] = _col.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return geo;
}

export class NetCastCrew implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private fish: InstBatch;
  private aim: ReturnType<typeof inst.add>;
  private shimmer: ReturnType<typeof inst.add>;
  private ped: CharacterModel | null = null;
  private deckY = DECK_Y;
  private net!: THREE.Mesh;
  private netGeo!: THREE.BufferGeometry;
  private deckGeo: THREE.BufferGeometry | null = null;
  private blip: Blip = { x: STALL_X, z: CZ, color: '#2fd8c8', size: 1.4 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  // round state
  private round = false;
  private mode: 'idle' | 'windup' | 'flying' | 'landed' = 'idle';
  private hits = 0;
  private left = ROUND_T;
  private windT = 0;
  private flyT = 0;
  private landedT = 0;
  private scareT = 0;
  private fromX = 0; private fromY = 0; private fromZ = 0;
  private landX = 0; private landZ = 0;
  private openPrev = false;
  // school state
  private phase = 0;               // ellipse parameter
  private sx = SX; private sz = SZ;
  private fleeX = 1; private fleeZ = 0;
  private fishOff: { x: number; z: number; ph: number }[] = [];
  private schoolAcc = 0;
  private t = 0;

  constructor(private game: Game) {
    (game as any).netCastCrew = this;
    this.group.name = 'net-cast-crew';
    game.gfx.scene.add(this.group);
    let deckY = DECK_Y;
    try { const y = game.city.heightAt(STALL_X, CZ); if (Number.isFinite(y)) deckY = Math.max(DECK_Y, y + 1.2); } catch { /* sea deck */ }
    this.deckY = deckY;
    this.build(deckY);
    this.ped = new CharacterModel(MODELS.man);
    this.ped.applyLook(randomLook('worker', false, () => 0.42));
    this.ped.object.position.set(PLAT_X, deckY + PLAT_TOP, CZ);
    this.ped.object.rotation.y = Math.PI / 2; // faces east, out over the school
    this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
    this.group.add(this.ped.object);
    this.fish = inst.batch('sphere', FISH_N, { owner: this.group, base: new THREE.Matrix4().makeScale(0.5, 0.5, 0.5) });
    for (let i = 0; i < FISH_N; i++) {
      const a = (i / FISH_N) * Math.PI * 2, r = 1.2 + ((i * 7) % 5) * 0.7;
      this.fishOff.push({ x: Math.cos(a) * r, z: Math.sin(a) * r * 0.75, ph: i * 1.7 });
      this.fish.setColorAt(i, _col.setHex(i % 3 === 0 ? 0xff9a3d : 0x35c8d8));
    }
    this.aim = inst.add('ring', { x: CX, y: 0.15, z: CZ, scale: 3.2, color: 0x2fd8c8, owner: this.group, visible: false });
    this.shimmer = inst.add('ring', { x: this.sx, y: 0.02, z: this.sz, scale: 5, color: 0x7ff5e6, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#7ff5e6;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud unavailable */ }
    game.bus.on('playerDied', () => { if (!this.disposed && this.round) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'netcast', name: 'NET CAST', glyph: 'N', bg: '#0f5f5a',
        rows: () => [
          { t: 'Net Cast Crew', s: this.round ? `${this.hits}/${NEED} clean casts, ${Math.max(0, Math.ceil(this.left))}s left` : (this.isOpen() ? `${NEED} clean casts, lead the school` : 'Open 08:00-18:00'), c: '#7ff5e6' },
          { t: this.round ? 'Wind up the net' : 'Start a shift', s: this.round ? 'Tap wind up, then release ahead of the school' : `${PAY.gig} dollars for ${NEED} clean casts`, act: () => { if (!this.round) this.startRound(); else if (this.mode === 'idle') this.windUp(); } },
          { t: this.round && this.mode === 'windup' ? 'Release the net' : 'School', s: this.round && this.mode === 'windup' ? 'Release ahead of where it will be' : (this.scareT > 0 ? `Scared ${Math.ceil(this.scareT)}s` : 'Swimming hands-free'), act: () => { if (this.mode === 'windup') this.release(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build(deckY: number) {
    const parts: THREE.BufferGeometry[] = [];
    const plank = (x: number, z: number, w: number, d: number, hex: number, y = deckY) => {
      const g = new THREE.BoxGeometry(w, 0.18, d).toNonIndexed(); g.translate(x, y, z); parts.push(tint(g, hex));
    };
    for (let i = 0; i < 6; i++) plank(CX - 7.5 + i * 3, CZ, 2.7, 10.5, i % 2 ? 0x7a5a36 : 0x8a6a42);
    for (const dx of [-8.4, 8.4]) for (const dz of [-4.6, 4.6]) {
      const g = new THREE.CylinderGeometry(0.22, 0.22, 1.6, 8).toNonIndexed(); g.translate(CX + dx, deckY - 0.6, CZ + dz); parts.push(tint(g, 0x3a3f45));
    }
    // raised casting platform: deck, posts, rails on the west/north/south edges (east stays open to the school)
    const railPost = (x: number, z: number, y0: number, h: number) => {
      const g = new THREE.BoxGeometry(0.12, h, 0.12).toNonIndexed(); g.translate(x, y0 + h / 2, z); parts.push(tint(g, 0x6b4a2a));
    };
    const railBar = (x: number, y: number, z: number, w: number, d: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, 0.08, d).toNonIndexed(); g.translate(x, y, z); parts.push(tint(g, hex));
    };
    const plat = new THREE.BoxGeometry(4.6, 0.22, 4.6).toNonIndexed(); plat.translate(PLAT_X, deckY + PLAT_TOP - 0.11, CZ); parts.push(tint(plat, 0x9a6b3d));
    const trim = new THREE.BoxGeometry(4.7, 0.08, 4.7).toNonIndexed(); trim.translate(PLAT_X, deckY + PLAT_TOP - 0.24, CZ); parts.push(tint(trim, 0x2fd8c8));
    for (const dx of [-2.1, 2.1]) for (const dz of [-2.1, 2.1]) railPost(PLAT_X + dx, CZ + dz, deckY, PLAT_TOP);
    for (const dz of [-2.1, 2.1]) { railBar(PLAT_X, deckY + PLAT_TOP + 0.85, CZ + dz, 4.6, 0.08, 0x6b4a2a); railBar(PLAT_X, deckY + PLAT_TOP + 0.45, CZ + dz, 4.6, 0.06, 0x2fd8c8); }
    railBar(PLAT_X - 2.1, deckY + PLAT_TOP + 0.85, CZ, 0.08, 4.6, 0x6b4a2a);
    railBar(PLAT_X - 2.1, deckY + PLAT_TOP + 0.45, CZ, 0.08, 4.6, 0x2fd8c8);
    // raft side rails (north / south) so the hull reads as a boat, not a floating floor
    for (const dz of [-5.1, 5.1]) {
      for (let i = 0; i <= 5; i++) railPost(CX - 7.5 + i * 3, CZ + dz, deckY, 0.9);
      railBar(CX, deckY + 0.95, CZ + dz, 15.2, 0.08, 0x6b4a2a);
      railBar(CX, deckY + 0.5, CZ + dz, 15.2, 0.06, 0x2fd8c8);
    }
    // bait bucket with orange bait, on the east deck
    const bucket = new THREE.CylinderGeometry(0.42, 0.34, 0.65, 12).toNonIndexed(); bucket.translate(CX + 3.6, deckY + 0.33, CZ + 3.3); parts.push(tint(bucket, 0x2f8f85));
    const rimB = new THREE.TorusGeometry(0.42, 0.05, 6, 16).toNonIndexed(); rimB.rotateX(Math.PI / 2); rimB.translate(CX + 3.6, deckY + 0.66, CZ + 3.3); parts.push(tint(rimB, 0xffd23f));
    for (let i = 0; i < 5; i++) {
      const a = i * 1.26, s = new THREE.SphereGeometry(0.13, 8, 6).toNonIndexed();
      s.translate(CX + 3.6 + Math.cos(a) * 0.2, deckY + 0.62, CZ + 3.3 + Math.sin(a) * 0.2); parts.push(tint(s, i % 2 ? 0xff9a3d : 0xff6a3d));
    }
    const crate = (x: number, z: number, ry: number) => {
      const g = new THREE.BoxGeometry(1.1, 1.1, 1.1).toNonIndexed(); g.rotateY(ry); g.translate(x, deckY + 0.55, z); parts.push(tint(g, 0x9a6b3d));
      const g2 = new THREE.BoxGeometry(1.12, 0.1, 1.12).toNonIndexed(); g2.rotateY(ry); g2.translate(x, deckY + 1.12, z); parts.push(tint(g2, 0x2fd8c8));
    };
    crate(CX - 5.5, CZ + 3.8, 0.3);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.deckGeo = geo;
      const deck = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      deck.receiveShadow = true; deck.castShadow = false; deck.matrixAutoUpdate = false; deck.updateMatrix();
      this.group.add(deck);
    }
    props.add(this.group, 'stall', { x: STALL_X, y: deckY, z: CZ, rotY: -Math.PI / 2, text: 'NET CREW', color: 0x2fd8c8 });
    props.add(this.group, 'neon', { x: PLAT_X + 2.35, y: deckY + PLAT_TOP + 0.85, z: CZ, rotY: Math.PI / 2, text: 'NET', color: 0x2fd8c8 });
    props.add(this.group, 'neon', { x: STALL_X, y: deckY + 3.4, z: CZ, rotY: -Math.PI / 2, text: 'NET', color: 0x2fd8c8 });
    props.add(this.group, 'lamp', { x: CX - 5, y: deckY, z: CZ - 5.4 });
    props.add(this.group, 'crates', { x: CX - 6.5, y: deckY, z: CZ + 3.8, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: CX + 7.5, y: deckY, z: CZ + 3.6, rotY: -0.2 });
    // one net mesh: rim + spokes + knot, vertex-coloured
    const np: THREE.BufferGeometry[] = [];
    const rim = new THREE.TorusGeometry(3.0, 0.07, 6, 28).toNonIndexed(); rim.rotateX(Math.PI / 2); np.push(tint(rim, 0xd8e8e0));
    for (let i = 0; i < 8; i++) {
      const g = new THREE.BoxGeometry(0.06, 0.04, 2.95).toNonIndexed();
      g.rotateY((i / 8) * Math.PI * 2); g.translate(Math.sin((i / 8) * Math.PI * 2) * 1.5, 0, Math.cos((i / 8) * Math.PI * 2) * 1.5);
      np.push(tint(g, 0x35c8d8));
    }
    const knot = new THREE.SphereGeometry(0.28, 10, 8).toNonIndexed(); knot.translate(0, 0.05, 0); np.push(tint(knot, 0xff9a3d));
    const ngeo = mergeGeometries(np, false);
    np.forEach((g) => g.dispose());
    this.netGeo = ngeo ?? new THREE.RingGeometry(2.6, 3.1, 24).rotateX(-Math.PI / 2);
    this.net = new THREE.Mesh(this.netGeo, mats.std({ vertexColors: true, roughness: 0.6, side: THREE.DoubleSide }));
    this.net.castShadow = false; this.net.visible = false;
    this.group.add(this.net);
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 18; }

  private range(): number { return 8 + 20 * Math.min(1, this.windT / WIND_MAX); }

  /** Landing point for the current facing / power, with wind drift over the flight. */
  private aimPoint(px: number, pz: number): { x: number; z: number } {
    const r = this.range();
    let x = px + Math.sin(this.game.player.facing) * r;
    let z = pz + Math.cos(this.game.player.facing) * r;
    const w = (this.game as any).weather?.wind;
    if (w) { x += w.x * FLIGHT_T * 0.4; z += w.z * FLIGHT_T * 0.4; }
    return { x, z };
  }

  private startRound() {
    if (this.round || !this.isOpen()) return;
    this.round = true; this.mode = 'idle'; this.hits = 0; this.left = ROUND_T; this.scareT = 0;
    this.game.hud.toast('NET CREW SHIFT', `Land ${NEED} clean casts in 5 minutes`);
    this.game.bus.emit('mission', { kind: 'start', id: 'net-cast-crew', text: 'Land 4 clean casts' });
  }

  private windUp() {
    if (!this.round || this.mode !== 'idle') return;
    this.mode = 'windup'; this.windT = 0;
    this.aim.setVisible(true);
  }

  private release() {
    if (!this.round || this.mode !== 'windup') return;
    const p = this.game.player.position;
    const aim = this.aimPoint(p.x, p.z);
    this.fromX = p.x; this.fromY = p.y + 1.4; this.fromZ = p.z;
    this.landX = aim.x; this.landZ = aim.z;
    this.mode = 'flying'; this.flyT = 0;
    this.aim.setVisible(false);
    this.net.visible = true;
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_001.ogg', { volume: 0.5, position: _v.set(this.fromX, 1, this.fromZ) }); } catch { /* no audio */ }
  }

  private resolveLanding() {
    this.mode = 'landed'; this.landedT = 0;
    const dx = this.landX - this.sx, dz = this.landZ - this.sz;
    if (dx * dx + dz * dz <= CATCH_R * CATCH_R) {
      this.hits++;
      this.game.hud.toast(`CLEAN CAST ${this.hits}/${NEED}`, 'School stays calm');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55, position: _v.set(this.landX, 1, this.landZ) }); } catch { /* no audio */ }
      if (this.hits >= NEED) this.endRound(true);
    } else {
      this.left -= 10; this.scareT = SCARE_T;
      const d = Math.hypot(this.sx - this.landX, this.sz - this.landZ) || 1;
      this.fleeX = (this.sx - this.landX) / d; this.fleeZ = (this.sz - this.landZ) / d;
      this.game.hud.toast('EMPTY WATER', 'School scared for 20 s - 10 s gone');
      if (this.left <= 0) this.endRound(false);
    }
  }

  private endRound(win: boolean) {
    this.round = false; this.mode = 'idle'; this.net.visible = false; this.aim.setVisible(false);
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'net cast crew' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'net-cast-crew' });
      this.game.hud.toast('SHIFT DONE', `+${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'net-cast-crew' });
      this.game.hud.toast('TIME UP', `Only ${this.hits}/${NEED} clean casts`);
    }
    this.setHud('');
  }

  stop() {
    if (!this.round && this.mode === 'idle') return;
    this.round = false; this.mode = 'idle'; this.net.visible = false; this.aim.setVisible(false);
    this.setHud('');
  }

  busy(): boolean { return this.round; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.t += d;
    const open = this.isOpen();
    if (this.round && this.openPrev && !open) this.stop();
    this.openPrev = open;
    // school swims hands-free: 10 Hz check while a round runs, 2 Hz ambient drift otherwise
    this.schoolAcc += d;
    const schoolStep = this.round ? 0.1 : 0.5;
    if (this.schoolAcc >= schoolStep) {
      const step = this.schoolAcc; this.schoolAcc = 0;
      if (this.scareT > 0) {
        this.scareT -= step;
        this.sx += this.fleeX * 7.5 * step; this.sz += this.fleeZ * 7.5 * step;
        if ((this.sx - SX) ** 2 > (RX + 12) ** 2) this.sx = SX + Math.sign(this.sx - SX) * (RX + 12);
        if ((this.sz - SZ) ** 2 > (RZ + 12) ** 2) this.sz = SZ + Math.sign(this.sz - SZ) * (RZ + 12);
        if (this.scareT <= 0) this.phase = Math.atan2((this.sz - SZ) / RZ, (this.sx - SX) / RX);
      } else {
        this.phase += step * 0.09; // ~3 m/s around the ellipse
        this.sx = SX + Math.cos(this.phase) * RX;
        this.sz = SZ + Math.sin(this.phase) * RZ;
      }
      for (let i = 0; i < FISH_N; i++) {
        const o = this.fishOff[i];
        const bob = Math.sin(this.t * 2.2 + o.ph) * 0.09;
        _m.compose(_v.set(this.sx + o.x, SEA_Y + bob, this.sz + o.z), _q.identity(), _s);
        this.fish.setMatrixAt(i, _m);
      }
      this.fish.instanceMatrix.needsUpdate = true;
      this.shimmer.set(this.sx, 0.02, this.sz, 5);
      this.shimmer.setColor(this.scareT > 0 ? 0xff5544 : 0x7ff5e6);
    }
    if (this.ped && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) this.ped.update(d);
    // net flight / landed soak
    if (this.mode === 'flying') {
      this.flyT += d;
      const k = Math.min(1, this.flyT / FLIGHT_T);
      this.net.position.set(this.fromX + (this.landX - this.fromX) * k, this.fromY + (0.15 - this.fromY) * k + Math.sin(k * Math.PI) * 3.4, this.fromZ + (this.landZ - this.fromZ) * k);
      this.net.rotation.set(k * 7, 0, 0);
      if (k >= 1) { this.net.rotation.set(0, 0, 0); this.resolveLanding(); }
    } else if (this.mode === 'landed') {
      this.landedT += d;
      if (this.landedT > 1.4) { this.net.visible = false; if (this.mode === 'landed') this.mode = 'idle'; }
    } else if (this.mode === 'windup') {
      this.windT += d;
      const aim = this.aimPoint(this.game.player.position.x, this.game.player.position.z);
      this.aim.set(aim.x, 0.15, aim.z, 3.2);
      this.aim.setColor(this.scareT > 0 ? 0xff5544 : 0x2fd8c8);
      if (this.windT >= WIND_MAX + 1.2) this.release();
    }
    // round clock
    if (this.round) {
      this.left -= d;
      if (this.left <= 0 && this.mode !== 'flying') { this.endRound(false); return; }
    }
    // offers: one start offer, one cast offer while idle, release while winding up
    const p = this.game.player;
    const nearStall = !p.vehicle && !this.game.dead && (p.position.x - STALL_X) ** 2 + (p.position.z - CZ) ** 2 < OFFER_R * OFFER_R;
    const interact = (this.game as any).interact;
    if (nearStall && interact?.offer) {
      if (!this.round) {
        if (open) interact.offer({ id: 'net-cast-start', x: STALL_X, y: 1.2, z: CZ, r: OFFER_R, priority: 5, label: `Start net cast shift - ${NEED} clean casts, ${PAY.gig} dollars`, act: () => this.startRound() });
      } else if (this.mode === 'idle') {
        interact.offer({ id: 'net-cast-throw', x: STALL_X, y: 1.2, z: CZ, r: OFFER_R, priority: 6, label: `Wind up the net - ${this.hits}/${NEED}`, act: () => this.windUp() });
      } else if (this.mode === 'windup') {
        interact.offer({ id: 'net-cast-release', x: STALL_X, y: 1.2, z: CZ, r: OFFER_R, priority: 7, label: 'Release the net - lead the school', act: () => this.release() });
      }
    }
    if (this.round) {
      const secs = Math.max(0, Math.ceil(this.left));
      const label = this.scareT > 0 ? `NET ${this.hits}/${NEED} - school scared ${Math.ceil(this.scareT)}s - ${secs}s`
        : this.mode === 'windup' ? `NET ${this.hits}/${NEED} - release ahead of the school - ${secs}s`
        : `NET ${this.hits}/${NEED} - wind up, lead the school - ${secs}s`;
      this.setHud(label);
    } else this.setHud('');
    if (nearStall || this.round) this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.round || this.mode !== 'idle', visible: this.group.visible, hits: this.hits, left: Math.max(0, Math.round(this.left)), school: { x: Math.round(this.sx), z: Math.round(this.sz) }, scared: this.scareT > 0, open: this.isOpen() };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    this.deckGeo?.dispose();
    this.netGeo.dispose();
    this.fish.dispose();
    this.aim.remove();
    this.shimmer.remove();
    this.ped = null;
    this.hud?.remove();
    delete (this.game as any).netCastCrew;
  }
}
