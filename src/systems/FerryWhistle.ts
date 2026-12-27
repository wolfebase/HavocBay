/**
 * S3447 Ferry Whistle, now a boat on cradles - Sunset Shore rebuild.
 * 09:00-19:00 at (41, 581), ground y -0.4, on foot. The fun is Ear Steer:
 * a SHORT whistle and a LONG whistle sound different, so you steer by ear,
 * not by looking at the posts. Short-short-long swings her left,
 * long-short-short swings her right. The posts light only the blast you
 * just blew, so a wrong rhythm is heard before it runs her aground.
 * A wrong rhythm only warns (no time, heat or grounding loss); drifting
 * past the rocks is what runs her aground: -10 s and +10 heat.
 * Five clean swings pay PAY.job each; a clean arrival pays PAY.gig.
 * Idle picture: the little ferry dry on two wooden cradles, white hull,
 * navy stripe, coral funnel, ladder and two paint pots; TICKETS stall
 * beside it. The water sheet, piers, rocks and channel rings run only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 41, GY = -0.4, PIER_Z = 592, FAR_Z = 532;
const CHANNEL = PIER_Z - FAR_Z; // 60 m
const EDGE = 13, NEAR = 300;
const DURATION = 240, SPEED = 0.55, GOAL_SWINGS = 5;
const OPEN_H = 9, CLOSE_H = 19;
const SHORT_X = 39.2, LONG_X = 42.8;
const LEFT: number[] = [0, 0, 1];  // short-short-long
const RIGHT: number[] = [1, 0, 0]; // long-short-short
const DIM_SHORT = 0x4a3d10, BRIGHT_SHORT = 0xffd23f;
const DIM_LONG = 0x123a42, BRIGHT_LONG = 0x35e0ff;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
function sameSeq(a: number[], b: number[]): boolean { return a.length === b.length && a.every((v, i) => v === b[i]); }

export class FerryWhistle implements System {
  static anchor = { x: CX, z: 581, r: 140 };

  private group = new THREE.Group();
  private run = new THREE.Group();
  private dyn = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private ferry: THREE.Group | null = null;
  private puff: THREE.Mesh | null = null;
  private glowMat = mats.unique({ color: 0xffd23f, emissive: 0xffb03a, emissiveIntensity: 1.2, roughness: 0.4, transparent: true, opacity: 0.9 });
  private rings: InstBatch | null = null;
  private shortPost: InstHandle | null = null;
  private longPost: InstHandle | null = null;
  private shortOrb: InstHandle | null = null;
  private longOrb: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: PIER_Z, color: '#ffd23f', size: 10 };

  private state: 'idle' | 'active' = 'idle';
  private timeLeft = 0;
  private elapsed = 0;
  private fx = CX;
  private fz = 581;
  private vx = 0;
  private swings = 0;
  private groundings = 0;
  private seq: number[] = [];
  private pollT = 0;
  private grace = 0;
  private glowT = 0;
  private puffPhase = 0;
  private fleetSeen = false;
  private boatsSeen = false;
  private disposed = false;
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).ferryWhistle = this;
    this.group.name = 'ferry-whistle';
    this.dyn.name = 'ferry-whistle-dyn';
    this.buildStatic();
    this.ferry = this.makeFerry();
    this.dyn.add(this.ferry);
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.run);
    game.gfx.scene.add(this.dyn);
    this.rings = inst.batch('ring', 8, { owner: this.run });
    for (let i = 0; i < 8; i++) {
      const z = i < 6 ? PIER_Z - 6 - i * 11 : i === 6 ? PIER_Z : FAR_Z;
      this._m.makeScale(i < 6 ? 2.2 : 5, 1, 2.2);
      this._m.setPosition(CX, GY + 0.08, z);
      this.rings.setMatrixAt(i, this._m);
      this.rings.setColorAt(i, this._c.setHex(i < 6 ? 0x35e0ff : 0xffd23f));
    }
    this.shortPost = inst.add('pole', { x: SHORT_X, y: GY + 0.1, z: PIER_Z, sx: 0.14, sy: 1.5, sz: 0.14, color: DIM_SHORT, owner: this.run });
    this.longPost = inst.add('pole', { x: LONG_X, y: GY + 0.1, z: PIER_Z, sx: 0.14, sy: 1.5, sz: 0.14, color: DIM_LONG, owner: this.run });
    this.shortOrb = inst.add('orb', { x: SHORT_X, y: GY + 1.8, z: PIER_Z, scale: 0.28, color: DIM_SHORT, owner: this.run });
    this.longOrb = inst.add('orb', { x: LONG_X, y: GY + 1.8, z: PIER_Z, scale: 0.28, color: DIM_LONG, owner: this.run });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'ferry-whistle', name: 'WHISTLE', glyph: 'W', bg: '#2a7fb8',
        rows: () => [
          { t: 'Ferry Whistle', s: this.state === 'active' ? `${this.swings}/${GOAL_SWINGS} swings - ${Math.ceil(this.timeLeft)}s left` : `${OPEN_H}:00-${CLOSE_H}:00, steer by ear`, c: '#ffd23f' },
          { t: 'Start a crossing', s: this.state === 'active' ? 'Crossing live' : `Clean crossing pays ${PAY.gig} dollars`, act: () => { if (!this.disposed) this.start(); } },
        ],
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dyn.visible,
      swings: this.swings, groundings: this.groundings, seq: this.seq.length,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      x: Math.round(this.fx), z: Math.round(this.fz),
      hoursOpen: this.hoursOpen(), ferryFleet: this.fleetSeen, boats: this.boatsSeen,
    };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private probeFeatures() {
    try { this.fleetSeen = !!this.game.feature('FerryFleet'); } catch { this.fleetSeen = false; }
    try { this.boatsSeen = !!this.game.feature('Boats'); } catch { this.boatsSeen = false; }
  }

  private merge(parts: THREE.BufferGeometry[], parent: THREE.Group) {
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    parent.add(mesh);
  }

  private buildStatic() {
    // Idle picture: the little ferry dry on two wooden cradles at (41, 581),
    // ladder + two paint pots beside her, paint-pot lamp on the shared glow mat.
    const parts: THREE.BufferGeometry[] = [];
    for (const z of [577, 585]) {
      parts.push(part(new THREE.BoxGeometry(8.4, 0.28, 0.9), CX, GY + 0.14, z, 0x9a7b58));
      parts.push(part(new THREE.BoxGeometry(8.4, 0.28, 0.9), CX, GY + 0.14, z + 0.7, 0x8a6b48));
      for (const dx of [-3.4, 0, 3.4]) parts.push(part(new THREE.BoxGeometry(0.5, 0.35, 2.2), CX + dx, GY + 0.18, z + 0.35, 0x7a5f3e));
    }
    parts.push(part(new THREE.BoxGeometry(0.1, 2.6, 0.1), 36.7, GY + 1.3, 579.6, 0x9a7b58));
    parts.push(part(new THREE.BoxGeometry(0.1, 2.6, 0.1), 36.7, GY + 1.3, 582.4, 0x9a7b58));
    for (let i = 0; i < 5; i++) parts.push(part(new THREE.BoxGeometry(0.12, 0.07, 3.0), 36.7, GY + 0.45 + i * 0.52, 581, 0x6a4f30));
    parts.push(part(new THREE.CylinderGeometry(0.32, 0.32, 0.45, 10), 46.2, GY + 0.22, 578.5, 0x24384e));
    parts.push(part(new THREE.CylinderGeometry(0.32, 0.32, 0.45, 10), 47.0, GY + 0.22, 579.6, 0xd9705a));
    parts.push(part(new THREE.CylinderGeometry(0.28, 0.28, 0.4, 10), 46.6, GY + 0.2, 583.2, 0xf2ece0));
    parts.push(part(new THREE.BoxGeometry(0.1, 1.4, 0.1), 46.6, GY + 0.7, 583.2, 0x39434e));
    this.merge(parts, this.group);
    const lampHead = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 6), this.glowMat);
    lampHead.position.set(46.6, GY + 1.45, 583.2); lampHead.castShadow = false;
    this.group.add(lampHead);
    // Six PropKit props: TICKETS stall + sign, lamp, desk, barrel, cones.
    props.add(this.group, 'stall', { x: 48.2, y: GY, z: 584.5, rotY: -0.5, text: 'TICKETS', color: 0x9a7b58 });
    props.add(this.group, 'sign', { x: 45.4, y: GY, z: 586.8, rotY: 0.4, text: 'TICKETS', color: 0xd9705a });
    props.add(this.group, 'lamp', { x: 35.4, y: GY, z: 577.2, color: 0xffd98a });
    props.add(this.group, 'desk', { x: 48.6, y: GY, z: 579.2, rotY: 0.4, text: 'TICKETS', color: 0x9a7b58 });
    props.add(this.group, 'barrels', { x: 45.0, y: GY, z: 577.0, color: 0x35e0ff });
    props.add(this.group, 'cones', { x: 34.8, y: GY, z: 585.0, rotY: 0.5, color: 0xff7a3c });
    // Run only: channel sheet, piers, cone rocks, ball buoys.
    const run: THREE.BufferGeometry[] = [];
    run.push(part(new THREE.BoxGeometry(34, 0.14, 72), CX, GY + 0.03, 562, 0x1f6f9e));
    run.push(part(new THREE.BoxGeometry(20, 0.5, 8), CX, GY + 0.25, 598, 0x8a8f96));
    run.push(part(new THREE.BoxGeometry(20, 0.5, 8), CX, GY + 0.25, 528, 0x8a8f96));
    for (const pz of [594, 596, 530, 532]) for (const px of [CX - 8, CX + 8])
      run.push(part(new THREE.CylinderGeometry(0.28, 0.28, 1.1, 8), px, GY + 0.1, pz, 0x39434e));
    for (let i = 0; i < 6; i++) {
      const z = PIER_Z - 10 - i * 11;
      run.push(part(new THREE.ConeGeometry(1.5, 2.4, 7), CX - 17, GY + 0.6, z, 0x6b6f76));
      run.push(part(new THREE.ConeGeometry(1.3, 2.0, 7), CX + 17, GY + 0.5, z + 4, 0x8a8f96));
    }
    for (let i = 0; i < 5; i++)
      run.push(part(new THREE.SphereGeometry(0.45, 8, 6), CX, GY + 0.35, PIER_Z - 8 - i * 13, i % 2 ? 0xff5a3c : 0xffd23f));
    this.merge(run, this.run);
    this.run.visible = false;
  }

  private makeFerry(): THREE.Group {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(6.4, 1.0, 11), 0, 0.5, 0, 0xf2ece0)); // white hull
    parts.push(part(new THREE.BoxGeometry(6.45, 0.28, 11.05), 0, 0.62, 0, 0x24384e)); // navy stripe
    parts.push(part(new THREE.BoxGeometry(5.2, 0.6, 1.4), 0, 1.05, -5.2, 0xf2ece0, 0, 0, 0.35)); // bow flare
    parts.push(part(new THREE.BoxGeometry(4.6, 1.5, 3.6), 0, 1.75, -1.2, 0xf2ece0)); // cabin
    parts.push(part(new THREE.BoxGeometry(4.2, 0.9, 3.0), 0, 2.9, -1.2, 0x24384e)); // wheelhouse
    parts.push(part(new THREE.BoxGeometry(4.4, 0.25, 3.4), 0, 3.45, -1.2, 0x5f9a94)); // roof trim
    parts.push(part(new THREE.CylinderGeometry(0.55, 0.65, 2.0, 10), 0, 3.1, 3.4, 0xd9705a)); // coral funnel
    parts.push(part(new THREE.CylinderGeometry(0.09, 0.09, 2.2, 6), -2.6, 1.8, -2.5, 0x39434e)); // mast
    parts.push(part(new THREE.BoxGeometry(1.2, 0.7, 0.08), -2.6, 2.7, -2.5, 0x35e0ff)); // signal flag
    parts.push(part(new THREE.BoxGeometry(6.6, 0.18, 0.4), 0, 1.05, 5.2, 0xffd23f)); // stern bar
    for (const sx of [-3.1, 3.1]) parts.push(part(new THREE.BoxGeometry(0.18, 0.9, 9.5), sx, 1.35, 0, 0xcfd8de)); // rails
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    const g = new THREE.Group();
    if (merged) {
      this.geos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.15 }));
      mesh.castShadow = false;
      g.add(mesh);
    }
    this.puff = new THREE.Mesh(new THREE.SphereGeometry(0.45, 10, 8), this.glowMat);
    this.puff.position.set(0, 4.2, 3.4);
    this.puff.castShadow = false;
    g.add(this.puff);
    return g;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string, vol = 0.5) {
    try { (this.game as any).audio?.play(path, { volume: vol }); } catch { /* optional */ }
  }

  private lightPost(kind: number) {
    // Ear Steer: only the post of the blast just blown lights.
    if (kind === 0) {
      this.shortPost?.setColor(BRIGHT_SHORT); this.shortOrb?.setColor(BRIGHT_SHORT);
      this.longPost?.setColor(DIM_LONG); this.longOrb?.setColor(DIM_LONG);
    } else {
      this.longPost?.setColor(BRIGHT_LONG); this.longOrb?.setColor(BRIGHT_LONG);
      this.shortPost?.setColor(DIM_SHORT); this.shortOrb?.setColor(DIM_SHORT);
    }
    this.glowT = 0.9;
  }

  private dimPosts() {
    this.shortPost?.setColor(DIM_SHORT); this.shortOrb?.setColor(DIM_SHORT);
    this.longPost?.setColor(DIM_LONG); this.longOrb?.setColor(DIM_LONG);
  }

  start() {
    if (this.state === 'active' || this.disposed || this.game.dead) return;
    if (!this.hoursOpen()) { this.game.hud.toast('FERRY CLOSED', `Whistle crossings run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.probeFeatures();
    this.state = 'active';
    this.timeLeft = DURATION; this.elapsed = 0; this.pollT = 0; this.grace = 3;
    this.fx = CX; this.fz = PIER_Z; this.vx = 0;
    this.swings = 0; this.groundings = 0; this.seq = [];
    this.game.bus.emit('mission', { kind: 'start', id: 'ferry-whistle', text: 'Whistle the captain: short-short-long turns left, long-short-short turns right' });
    this.game.hud.toast('FERRY WHISTLE!', `SHORT left post, LONG right post - ${GOAL_SWINGS} clean swings pay ${PAY.job} dollars each`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  stop() {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.fx = CX; this.fz = 581; this.vx = 0; this.seq = [];
    this.setHud('');
  }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private finish(ok: boolean, why: string) {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok && this.groundings === 0) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'clean ferry crossing' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'ferry-whistle' });
      this.game.hud.toast('CLEAN CROSSING!', `+${PAY.gig} dollars (${this.swings} swings)`);
    } else if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'ferry-whistle' });
      this.game.hud.toast('CROSSING DONE', `${this.swings} swings but ${this.groundings} groundings - no clean bonus`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ferry-whistle' });
      this.game.hud.toast('CROSSING FAILED', why);
    }
    this.fx = CX; this.fz = 581; this.vx = 0; this.seq = [];
    this.setHud('');
  }

  private ground(why: string) {
    if (this.grace > 0 || this.state !== 'active') return;
    this.groundings++;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    try { this.game.wanted?.addHeat(10); } catch { /* wanted optional */ }
    this.grace = 3;
    this.seq = [];
    this.fx += (this.fx < CX ? -3 : 3); // knock toward the rocks, captain checks herself
    this.vx = this.fx < CX ? -1.5 : 1.5;
    this.game.hud.toast('AGROUND!', `-10 seconds and +10 heat - ${why}`);
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
    if (this.timeLeft <= 0) this.finish(false, 'Grounded out of time');
  }

  private blow(kind: number) {
    if (this.state !== 'active') return;
    this.seq.push(kind);
    this.lightPost(kind);
    this.sound(kind === 0 ? '/assets/audio/kenney-interface-sounds/click_001.ogg' : '/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.45);
    if (this.seq.length < 3) return;
    const seq = this.seq; this.seq = [];
    if (sameSeq(seq, LEFT)) this.swing(-1);
    else if (sameSeq(seq, RIGHT)) this.swing(1);
    else {
      // Heard before she runs aground: warn only, no penalty.
      this.game.hud.toast('WRONG RHYTHM', 'Heard it - captain waits. S-S-L left, L-S-S right');
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.35);
    }
  }

  private swing(dir: number) {
    this.vx += dir * 3.6;
    this.swings++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'ferry whistle swing' });
    this.game.hud.toast(`SWING ${dir < 0 ? 'LEFT' : 'RIGHT'} ${this.swings}/${GOAL_SWINGS}`, `+${PAY.job} dollars - captain obeys!`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.45);
    if (this.swings === GOAL_SWINGS) this.game.hud.toast('ALL SWINGS DONE', 'Ride her in - a clean arrival pays the gig');
  }

  private stepFerry(d: number) {
    this.fz -= SPEED * d;
    const current = Math.sin(this.elapsed * 0.5 + 1.3) * 2.1 + Math.sin(this.elapsed * 0.23) * 1.0;
    this.vx += current * d;
    this.vx *= Math.max(0, 1 - 0.45 * d);
    this.fx += this.vx * d;
  }

  private syncFerry() {
    if (!this.ferry) return;
    if (this.state !== 'active') { this.ferry.position.set(this.fx, GY + 0.35, this.fz); this.ferry.rotation.set(0, 0, 0); return; }
    const t = this.game.time;
    this.ferry.position.set(this.fx, GY + 0.15 + Math.sin(t * 1.6 + this.fz * 0.3) * 0.07, this.fz);
    this.ferry.rotation.set(Math.sin(t * 1.3) * 0.02, -this.vx * 0.09, -this.vx * 0.05);
  }

  private animateGlow(d: number) {
    this.glowMat.emissiveIntensity = 1.1 + Math.sin(this.game.time * 3) * 0.55;
    if (this.puff) {
      this.puffPhase += d * 0.55;
      const ph = this.puffPhase % 1;
      const s = 0.45 + ph * 0.9;
      this.puff.scale.set(s, s * 0.8, s);
      this.puff.position.y = 4.15 + ph * 1.1;
    }
  }

  private offerStart(p: { x: number; z: number }) {
    const inter = (this.game as any).interact;
    if (!inter || this.game.dead || this.game.player.vehicle) return;
    if ((p.x - CX) ** 2 + (p.z - 581) ** 2 > 49) return;
    inter.offer({
      id: 'ferry-whistle-start', x: CX, y: 1, z: 581, r: 7, priority: 8,
      label: this.hoursOpen() ? `Start a whistle crossing - ${GOAL_SWINGS} swings, clean arrival +${PAY.gig} dollars` : `Ferry whistle ${OPEN_H}:00-${CLOSE_H}:00`,
      act: () => this.start(),
    });
  }

  private offerWhistles() {
    const inter = (this.game as any).interact;
    if (!inter || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - PIER_Z) ** 2 > 64) return;
    inter.offer({
      id: 'ferry-whistle-short', x: SHORT_X, y: 1, z: PIER_Z, r: 2.4, priority: 9,
      label: `Blow SHORT whistle (${this.seq.length}/3)`, act: () => this.blow(0),
    });
    inter.offer({
      id: 'ferry-whistle-long', x: LONG_X, y: 1, z: PIER_Z, r: 2.4, priority: 9,
      label: `Blow LONG whistle (${this.seq.length}/3)`, act: () => this.blow(1),
    });
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const nearCam = (cam.x - CX) ** 2 + (cam.z - 581) ** 2 < NEAR * NEAR;
    this.group.visible = nearCam;
    this.run.visible = nearCam && this.state === 'active';
    this.dyn.visible = nearCam;
    if (!nearCam) { this.setHud(''); return; }
    this.animateGlow(d);
    if (this.glowT > 0) { this.glowT -= d; if (this.glowT <= 0) this.dimPosts(); }
    const p = this.game.player?.position;

    if (this.state !== 'active') {
      this.fx = CX; this.fz = 581; this.vx = 0;
      this.syncFerry();
      this.setHud(p && (p.x - CX) ** 2 + (p.z - PIER_Z) ** 2 < 196 && !this.game.dead
        ? (this.hoursOpen() ? `FERRY WHISTLE - ${GOAL_SWINGS} swings, clean crossing +${PAY.gig} dollars` : `FERRY WHISTLE ${OPEN_H}:00-${CLOSE_H}:00`)
        : '');
      if (p) this.offerStart(p);
      return;
    }

    if (this.game.dead) { this.finish(false, 'You went down'); return; }
    this.timeLeft -= d; this.elapsed += d;
    if (this.grace > 0) this.grace -= d;
    if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
    this.stepFerry(d);
    this.pollT -= d;
    if (this.pollT <= 0) {
      this.pollT = 1;
      if (this.state === 'active' && Math.abs(this.fx - CX) > EDGE) this.ground('she drifted past the rocks');
    }
    if (this.state !== 'active') return;
    if (this.fz <= FAR_Z + 2) {
      if (this.swings >= GOAL_SWINGS) this.finish(true, '');
      else this.finish(false, `Only ${this.swings}/${GOAL_SWINGS} swings - the captain wanted more`);
      return;
    }
    this.syncFerry();
    this.offerWhistles();
    this.blip.x = this.fx; this.blip.z = this.fz;
    this.game.frameBlips.push(this.blip);
    const secs = Math.ceil(this.timeLeft);
    const dots = this.seq.map((s) => s === 0 ? 'S' : 'L').join('-') || '--';
    this.setHud(`WHISTLE ${this.swings}/${GOAL_SWINGS} swings - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} - S-S-L left, L-S-S right - heard: ${dots} (${this.seq.length}/3)`);
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.run);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    this.puff?.geometry.dispose();
    this.glowMat.dispose();
    this.rings?.dispose();
    this.shortPost?.remove();
    this.longPost?.remove();
    this.shortOrb?.remove();
    this.longOrb?.remove();
    this.hud?.remove();
    delete (this.game as any).ferryWhistle;
  }
}
