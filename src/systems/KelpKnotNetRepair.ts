import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { SEA_Y } from '../entities/Boat';

const CX = -160, CZ = 640;
const BOAT_X = -160, BOAT_Z = 652;
const NET_X = -160, NET_Z = 665;
const NEAR = 320;
const REPAIR_TIME = 240;
const TEAR_EVERY = 25;
const KNOT_HOLD = 1.5;
const KNOTS: [number, number][] = [[-6, 0], [6, 0], [-6, 10], [6, 10]];
const FISH_N = 14;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _up = new THREE.Vector3(0, 1, 0);

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class KelpKnotNetRepair implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private boat!: THREE.Mesh;
  private net!: THREE.Mesh;
  private netMat!: THREE.MeshStandardMaterial;
  private knots: InstHandle[] = [];
  private startRing!: InstHandle;
  private kelp!: InstBatch;
  private fish!: InstBatch;
  private blip: Blip = { x: NET_X - 6, z: NET_Z, color: '#ffd23f', size: 9 };
  private geos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private timeLeft = 0;
  private knotIdx = 0;
  private knotBecameAt = 0;
  private tearTimer = 0;
  private tears = 0;
  private tugCd = 0;
  private jolt = 0;
  private acc = 0;
  private fishPhase = 0;

  constructor(private game: Game) {
    (game as any).kelpKnotNetRepair = this;
    this.group.name = 'kelp-knot-net-repair';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.startRing = inst.add('ring', { x: BOAT_X, y: SEA_Y + 0.15, z: BOAT_Z, scale: 3.2, color: 0x38e0ff, owner: this.group });
    for (let i = 0; i < KNOTS.length; i++) {
      this.knots.push(inst.add('ring', { x: NET_X + KNOTS[i][0], y: SEA_Y + 0.18, z: NET_Z + KNOTS[i][1], scale: 1.7, color: 0x445566, owner: this.group }));
    }
    if (!inst.hasKind('kelp-fish')) {
      const fg = new THREE.ConeGeometry(0.35, 1.5, 6);
      fg.rotateZ(-Math.PI / 2);
      inst.defineKind('kelp-fish', fg, mats.std({ color: 0x8fd4e8, roughness: 0.35, metalness: 0.6 }));
    }
    this.fish = inst.batch('kelp-fish', FISH_N, { owner: this.group });
    this.kelp = inst.batch('pole', 10, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 1, 0.35) });
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      _m.makeTranslation(NET_X + Math.cos(a) * 18, SEA_Y, NET_Z + Math.sin(a) * 13);
      this.kelp.setMatrixAt(i, _m);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'DOWN ON DECK'); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({ key: 'kelpnet', name: 'KELP NET', glyph: 'K', bg: '#0e6f5a', rows: () => [
        { t: 'Kelp Knot Net Repair', s: this.active ? `Knot ${this.knotIdx + 1} of 4 - ${Math.ceil(this.timeLeft)}s left` : `06:00-14:00, in a boat at ${BOAT_X}, ${BOAT_Z}`, c: '#ffd23f' },
        { t: 'Start a repair', s: `4 knots, ${PAY.big} dollars to finish`, act: () => this.start() },
      ] });
    }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const hull = coloured(new THREE.BoxGeometry(3, 0.9, 7), 0x2e7d4f); hull.translate(BOAT_X, SEA_Y + 0.35, BOAT_Z); parts.push(hull);
    const deck = coloured(new THREE.BoxGeometry(2.6, 0.18, 6.2), 0xd8c49a); deck.translate(BOAT_X, SEA_Y + 0.85, BOAT_Z); parts.push(deck);
    const cab = coloured(new THREE.BoxGeometry(1.8, 1.1, 2), 0xf2f0e6); cab.translate(BOAT_X, SEA_Y + 1.45, BOAT_Z - 1); parts.push(cab);
    const win = coloured(new THREE.BoxGeometry(1.85, 0.5, 1.2), 0x1a4a66); win.translate(BOAT_X, SEA_Y + 1.7, BOAT_Z - 1); parts.push(win);
    const mast = coloured(new THREE.CylinderGeometry(0.07, 0.07, 4.5, 6), 0x8a6a40); mast.translate(BOAT_X, SEA_Y + 2.8, BOAT_Z + 1.4); parts.push(mast);
    const merged = mergeGeometries(parts.map((g) => g.toNonIndexed()), false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.geos.push(merged);
      this.boat = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.7 }));
      this.boat.castShadow = false; this.boat.receiveShadow = true;
      this.group.add(this.boat);
    }
    const netGeo = new THREE.PlaneGeometry(26, 16, 12, 8);
    this.geos.push(netGeo);
    this.netMat = mats.unique({ color: 0xcfb35a, roughness: 0.9, transparent: true, opacity: 0.75, emissive: 0xff3333, emissiveIntensity: 0 });
    this.net = new THREE.Mesh(netGeo, this.netMat);
    this.net.rotation.x = -Math.PI / 2;
    this.net.position.set(NET_X, SEA_Y + 0.35, NET_Z);
    this.net.castShadow = false; this.net.receiveShadow = true;
    this.group.add(this.net);
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 6 && h < 14; }

  private inBoat(): boolean {
    try {
      const b: any = this.game.feature('Boats') ?? (this.game as any).boats;
      if (b) return !!b.active || !!(this.game as any).boating;
    } catch { /* fall through */ }
    return !!(this.game as any).boating;
  }

  private boatsKnown(): boolean {
    try { return !!(this.game.feature('Boats') ?? (this.game as any).boats); } catch { return !!(this.game as any).boating; }
  }

  private start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!this.inHours()) { this.game.hud.toast('KELP NET CLOSED', 'Open 06:00-14:00'); return; }
    if (typeof this.game.city?.isWater === 'function' && !this.game.city.isWater(CX, CZ)) {
      this.game.hud.toast('NO WATER HERE', 'The net floats south of the shore'); return;
    }
    if (this.boatsKnown() && !this.inBoat()) {
      this.game.hud.toast('NEED A BOAT', 'Board a moored boat, then hold at the glowing ring'); return;
    }
    this.active = true; this.timeLeft = REPAIR_TIME; this.knotIdx = 0;
    this.knotBecameAt = this.game.time; this.tearTimer = 0; this.tears = 0; this.tugCd = 0; this.jolt = 0;
    this.refreshKnots();
    this.blip.x = NET_X + KNOTS[0][0]; this.blip.z = NET_Z + KNOTS[0][1];
    this.game.bus.emit('mission', { kind: 'start', id: 'kelp-knot-net-repair', text: 'Tie 4 knots on the torn net' });
    this.game.hud.toast('NET REPAIR', 'Tie the knots in order - hold at each glowing ring');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  private refreshKnots() {
    for (let i = 0; i < this.knots.length; i++) {
      const h = this.knots[i]; if (!h) continue;
      h.setVisible(true);
      if (i < this.knotIdx) h.setColor(0x3cdc5a);
      else if (i === this.knotIdx && this.active) h.setColor(0xffd23f);
      else h.setColor(0x445566);
    }
  }

  private completeKnot() {
    if (!this.active || this.knotIdx >= KNOTS.length) return;
    const fast = this.game.time - this.knotBecameAt < 40;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'kelp knot tied' });
    this.game.hud.toast(fast ? 'FAST KNOT - DOUBLE' : 'KNOT SET', `+${pay} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    this.knotIdx++;
    if (this.knotIdx >= KNOTS.length) { this.end(true, 'NET MENDED'); return; }
    this.knotBecameAt = this.game.time;
    this.refreshKnots();
    this.blip.x = NET_X + KNOTS[this.knotIdx][0]; this.blip.z = NET_Z + KNOTS[this.knotIdx][1];
  }

  private end(win: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'kelp-knot-net-repair' });
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'kelp net repair finished' });
      this.game.hud.toast('NET MENDED', `${why} - +${PAY.big} dollars, catch saved`);
    } else this.game.hud.toast('REPAIR FAILED', why);
    this.netMat.emissiveIntensity = 0;
    this.refreshKnots();
    this.setHud('');
  }

  private hurt(seconds: number, why: string) {
    if (!this.active) return;
    this.timeLeft -= seconds;
    this.jolt = 1;
    this.game.hud.toast(why, `-${seconds} seconds`);
    this.sound('/assets/audio/kenney-impact-sounds/splash_001.ogg', 0.45);
    if (this.timeLeft <= 0) this.end(false, 'OUT OF TIME');
  }

  private tickSecond() {
    if (!this.active) return;
    this.timeLeft -= 1;
    if (this.tugCd > 0) this.tugCd -= 1;
    this.tearTimer += 1;
    if (this.tearTimer >= TEAR_EVERY) {
      this.tearTimer = 0; this.tears++;
      const kx = NET_X + KNOTS[this.knotIdx][0], kz = NET_Z + KNOTS[this.knotIdx][1];
      const p = this.game.player.position;
      const nearKnot = (p.x - kx) ** 2 + (p.z - kz) ** 2 < 36;
      this.netMat.emissiveIntensity = 0.9;
      if (nearKnot) this.hurt(10, 'NET TEARS MID-KNOT');
      else this.game.hud.toast('NET TEARS AGAIN', 'The tear moved - keep tying');
    }
    if (!this.active) return;
    if (this.tugCd <= 0) {
      const kx = NET_X + KNOTS[this.knotIdx][0], kz = NET_Z + KNOTS[this.knotIdx][1];
      for (let i = 0; i < FISH_N; i++) {
        const fx = NET_X + Math.cos(this.fishPhase + i * 0.85) * (8 + (i % 3) * 2.5);
        const fz = NET_Z + Math.sin(this.fishPhase + i * 0.85) * (6 + (i % 4) * 1.5);
        if ((fx - kx) ** 2 + (fz - kz) ** 2 < 9) { this.tugCd = 6; this.hurt(10, 'FISH TUG ON THE KNOT'); break; }
      }
    }
    if (this.timeLeft <= 0) this.end(false, 'OUT OF TIME');
  }

  private updateFish(dt: number) {
    this.fishPhase += dt * 0.55;
    const t = this.game.time;
    for (let i = 0; i < FISH_N; i++) {
      const a = this.fishPhase + i * 0.85;
      const rx = 8 + (i % 3) * 2.5, rz = 6 + (i % 4) * 1.5;
      const x = NET_X + Math.cos(a) * rx, z = NET_Z + Math.sin(a) * rz;
      _q.setFromAxisAngle(_up, -a);
      _m.compose(_p.set(x, SEA_Y + 0.25 + Math.sin(t * 2 + i) * 0.12, z), _q, _s);
      this.fish.setMatrixAt(i, _m);
    }
  }

  private sound(path: string, volume: number) {
    (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(NET_X, 1, NET_Z) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const t = this.game.time;
    this.boat.position.set(0, 0.06 * Math.sin(t * 2.1), 0);
    if (this.jolt > 0) {
      this.jolt = Math.max(0, this.jolt - dt);
      this.net.position.x = NET_X + Math.sin(t * 30) * 0.25 * this.jolt;
    } else this.net.position.x = NET_X;
    if (!this.active) this.netMat.emissiveIntensity = Math.max(0, this.netMat.emissiveIntensity - dt * 1.5);
    else if (this.tearTimer > TEAR_EVERY - 3) this.netMat.emissiveIntensity = 0.25 + 0.2 * Math.sin(t * 8);
    else this.netMat.emissiveIntensity = Math.max(0, this.netMat.emissiveIntensity - dt * 1.5);
    if (this.inHours() || this.active) { this.fish.visible = true; this.updateFish(dt); }
    else this.fish.visible = false;

    const p = this.game.player.position;
    if (!this.active) {
      const dBoat = (p.x - BOAT_X) ** 2 + (p.z - BOAT_Z) ** 2;
      if (!this.game.dead && !this.game.player.vehicle && dBoat < 100 && this.inHours()) {
        (this.game as any).interact?.offer({ id: 'kelp-knot-start', x: BOAT_X, y: 1, z: BOAT_Z, r: 10, priority: 5, vehicleOk: true, label: `Start Net Repair - 4 knots, ${PAY.big} dollars`, act: () => this.start() });
        this.setHud(`KELP KNOT NET REPAIR - 4 knots in ${REPAIR_TIME}s, ${PAY.big} dollars to finish`);
      } else if (dBoat < 100) this.setHud('Kelp Net Repair - open 06:00-14:00, in a boat');
      else this.setHud('');
      this.startRing.set(BOAT_X, SEA_Y + 0.15, BOAT_Z, 3.2 + Math.sin(t * 3) * 0.4);
      this.startRing.setColor(this.inHours() ? 0x38e0ff : 0x445566);
      for (let i = 0; i < this.knots.length; i++) this.knots[i]?.setVisible(false);
      return;
    }

    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.tickSecond(); }
    if (!this.active) return;
    const k = this.knotIdx;
    const kx = NET_X + KNOTS[k][0], kz = NET_Z + KNOTS[k][1];
    this.knots[k]?.set(NET_X + KNOTS[k][0], SEA_Y + 0.18, NET_Z + KNOTS[k][1], 1.7 + Math.sin(t * 4) * 0.25);
    this.game.frameBlips.push(this.blip);
    (this.game as any).interact?.offer({ id: `kelp-knot-${k}`, x: kx, y: 1, z: kz, r: 9, priority: 8, hold: KNOT_HOLD, vehicleOk: true, label: `Hold to tie Knot ${k + 1} of 4 - ${PAY.petty} dollars`, act: () => this.completeKnot() });
    this.setHud(`KNOT ${k + 1}/4  TIME ${Math.max(0, Math.ceil(this.timeLeft))}s  TEARS ${this.tears}  KNOT <40s PAYS DOUBLE`);
  }

  debug() { return { active: this.active, visible: this.group.visible, knots: this.knotIdx, timeLeft: Math.ceil(this.timeLeft), tears: this.tears }; }

  dispose() {
    this.disposed = true;
    if (this.active) this.active = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.netMat.dispose();
    this.fish?.dispose();
    this.kelp?.dispose();
    for (const h of this.knots) h.remove();
    this.startRing?.remove();
    this.hud?.remove();
    delete (this.game as any).kelpKnotNetRepair;
  }
}
