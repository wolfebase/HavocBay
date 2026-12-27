import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const SX = 428;                 // start / show spot, west end of the park row around (451, 451)
const CZ = 432;                 // start ring; ledges run east along z = 438, pads north of each
const NEAR = 300;
const RUN_TIME = 240;           // 4 minutes
const OPEN_H = 10, CLOSE_H = 19;
const LEDGE_H = 6;
const PAD_TOP = 0.55;           // trampoline mat height
const CENTRE_R = 0.75;          // landing within this of the centre = centre hit
const PAD_R = 1.15;             // outside this = no bounce at all
const NEED_CHAIN = 3;           // centre hits required before a ledge pays
const MISS_COST = 10;           // seconds lost on a centre miss

interface Ledge { x: number; z: number; done: boolean; orb: InstHandle; ring: InstHandle }
interface Pad { x: number; z: number; ledge: number; ox: number; oz: number; tx: number; tz: number; ang: number; tAng: number; wx: number; wz: number; disc: InstHandle; discTilted: boolean }

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

function trampolineGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(tint(g, hex));
  };
  box(2.3, 0.22, 2.3, 0, 0.16, 0, 0x23262b);        // frame
  box(1.95, 0.12, 1.95, 0, PAD_TOP - 0.06, 0, 0x3cdc5a);  // mat
  box(2.15, 0.07, 0.12, 0, 0.30, 1.06, 0xffd23f);  // front trim
  box(0.12, 0.07, 2.15, 1.06, 0.30, 0, 0xffd23f);  // side trim
  for (const sx of [-0.95, 0.95]) for (const sz of [-0.95, 0.95]) box(0.14, 0.2, 0.14, sx, 0.05, sz, 0x8a8f96);
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  return geo ?? new THREE.BoxGeometry(2.3, 0.5, 2.3);
}

export class TrampolineParkour implements System {
  static anchor = { x: SX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private pads: Pad[] = [];
  private ledges: Ledge[] = [];
  private padBatch!: InstBatch;
  private startRing!: InstHandle;
  private cols: RAPIER.Collider[] = [];
  private peds: CharacterModel[] = [];
  private cityPeds = 0;
  private blip: Blip = { x: SX, z: CZ, color: '#3cdc5a', size: 9 };
  private active = false;
  private timeLeft = 0;
  private chain = 0;            // consecutive centre hits
  private boost = 8.2;          // vertical speed the next bounce gives
  private bounceAcc = 0;        // 10 Hz airborne check accumulator
  private padCool = new Float32Array(0);
  private flashIdx = -1; private flashT = 0;
  private warnT = 0;
  private doneCount = 0;

  constructor(private game: Game) {
    (game as any).trampolineParkour = this;
    this.group.name = 'trampoline-parkour';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.build();
    this.makePeds();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8ffb0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try { this.cityPeds = (game as any).pedestrians?.peds?.length ?? 0; } catch { this.cityPeds = 0; }
  }

  private build() {
    // Start dressed at the west end of the park row; ledges run east, clear of the fountain.
    props.add(this.group, 'stage', { x: SX, z: 438, rotY: Math.PI / 2, text: 'BOUNCE\nPARKOUR', color: 0x3cdc5a });
    props.add(this.group, 'neon', { x: SX, y: 4.2, z: CZ + 2, rotY: Math.PI, text: 'BOUNCE', color: 0x3cdc5a });
    props.add(this.group, 'lamp', { x: SX + 5, z: CZ - 2 });
    props.add(this.group, 'stall', { x: SX + 2, z: CZ - 8, rotY: Math.PI / 2, text: 'BOUNCE\nTICKETS', color: 0x2fd8ff });
    props.add(this.group, 'crates', { x: SX + 2, z: CZ - 3, rotY: -0.4, color: 0xb9824a });
    props.add(this.group, 'bench', { x: SX - 3, z: CZ - 2, rotY: 0.2 });
    props.add(this.group, 'cones', { x: SX + 2, z: CZ + 4, rotY: Math.PI / 2 });

    const ledgeX = [435, 445, 455, 465, 475]; // five ledges east along z = 438; pads north of each, fountain stays south
    const parts: THREE.BufferGeometry[] = [];
    for (let s = 0; s < 5; s++) {
      const x = ledgeX[s];
      const z = 438;
      const box = (w: number, h: number, d: number, xx: number, y: number, zz: number, hex: number) => {
        const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(xx, y, zz); parts.push(tint(g, hex));
      };
      box(3.6, LEDGE_H, 3.2, x, LEDGE_H / 2, z, 0x8a5a3a);        // platform block
      box(3.9, 0.35, 3.5, x, LEDGE_H + 0.1, z, 0x3a3f46);        // cap
      box(0.25, 0.22, 3.7, x + 1.9, LEDGE_H - 0.6, z, 0xffd23f); // gold trim
      box(0.9, LEDGE_H, 0.9, x - 1.2, LEDGE_H / 2, z - 1.1, 0x5a3a1c); // foot
      this.cols.push(this.game.world.createCollider(
        RAPIER.ColliderDesc.cuboid(1.8, LEDGE_H / 2, 1.6).setTranslation(x, LEDGE_H / 2, z)));
      const orb = inst.add('orb', { x, y: LEDGE_H + 1.1, z, scale: 0.42, color: 0xffd23f, owner: this.group });
      const ring = inst.add('ring', { x, y: 0.06, z: z + 3.4, scale: 2.4, color: 0xffd23f, owner: this.group });
      this.ledges.push({ x, z, done: false, orb, ring });
      for (let k = 0; k < 3; k++) this.pads.push({ x, z: z - 5.6 - k * 4.2, ledge: s, ox: 0, oz: 0, tx: 0, tz: 0, ang: 0, tAng: 0, wx: 0, wz: 0, disc: null as unknown as InstHandle, discTilted: false });
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    if (!inst.hasKind('trampoline')) inst.defineKind('trampoline', trampolineGeo(), mats.std({ vertexColors: true, roughness: 0.55 }));
    this.padBatch = inst.batch('trampoline', this.pads.length, { owner: this.group });
    this.padCool = new Float32Array(this.pads.length);
    for (let i = 0; i < this.pads.length; i++) {
      _m.makeTranslation(this.pads[i].x, 0, this.pads[i].z);
      this.padBatch.setMatrixAt(i, _m);
      this.padBatch.setColorAt(i, _c.setHex(i % 3 === 2 ? 0x3cdc5a : 0xffffff));
      this.pads[i].disc = inst.add('disc', { x: this.pads[i].x, y: 0.58, z: this.pads[i].z, scale: CENTRE_R, color: 0x3cdc5a, owner: this.group });
    }
    this.startRing = inst.add('ring', { x: SX, y: 0.05, z: CZ, scale: 2.4, color: 0x3cdc5a, owner: this.group });
  }

  private makePeds() {
    // City pedestrians verified first; only fall back to local guard peds when none exist.
    try { if ((this.game as any).pedestrians?.peds?.length) return; } catch { /* fall through */ }
    const spots: [number, number, number][] = [[SX - 2.6, CZ - 0.8, 1.1], [SX + 3.2, CZ + 0.6, -0.9], [SX - 1.2, CZ - 5.2, 2.4]];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(spots[i][0], 0, spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  start() {
    if (this.active || this.disposed || this.game.dead || this.game.player.vehicle) return;
    if (!this.open()) { this.game.hud.toast('BOUNCE PARK CLOSED', `Runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.active = true; this.timeLeft = RUN_TIME;
    this.chain = 0; this.boost = 8.2; this.doneCount = 0; this.warnT = 0;
    this.resetTilts();
    for (const l of this.ledges) { l.done = false; l.orb.setVisible(true); l.orb.setColor(0xffd23f); l.ring.setColor(0xffd23f); }
    this.game.bus.emit('mission', { kind: 'start', id: 'trampoline-parkour', text: 'Chain 3 centre hits, clear 5 ledges' });
    this.game.hud.toast('BOUNCE CHAIN', 'Land on pad centres - edge hits cost 10 s');
  }

  stop() { if (this.active) this.finish(false); }

  busy(): boolean { return this.active; }

  private finish(ok: boolean) {
    this.active = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'trampoline-parkour' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'bounce gig' });
      this.game.hud.toast('GIG BANKED', `All 5 ledges - +${PAY.gig} dollars`);
    } else {
      this.game.hud.toast('RUN OVER', `${this.doneCount}/5 ledges - ${Math.max(0, Math.ceil(this.timeLeft))}s left`);
    }
    this.setHud('');
  }

  private setPadMatrix(i: number) {
    const p = this.pads[i];
    if (p.ang !== 0 && (p.wx !== 0 || p.wz !== 0)) _q.setFromAxisAngle(_axis.set(p.wz, 0, -p.wx), p.ang);
    else _q.identity();
    _m.compose(_v.set(p.x, 0, p.z), _q, _s.set(1, 1, 1));
    this.padBatch.setMatrixAt(i, _m);
    p.disc.set(p.x + p.ox, 0.58, p.z + p.oz, CENTRE_R);
  }

  private resetTilts() {
    for (const p of this.pads) { p.tx = 0; p.tz = 0; p.tAng = 0; p.wx = 0; p.wz = 0; if (p.discTilted) { p.discTilted = false; p.disc.setColor(0x3cdc5a); } }
  }

  /** A gust tilts the next pad (nearest other pad, preferring one ahead/south) toward the live wind. */
  private tiltNext(from: number) {
    const p = this.game.player.position;
    let best = -1, bestAhead = Infinity, bestAny = Infinity;
    for (let i = 0; i < this.pads.length; i++) {
      if (i === from) continue;
      const dd = (this.pads[i].x - p.x) ** 2 + (this.pads[i].z - p.z) ** 2;
      if (dd < bestAny) bestAny = dd;
      if (this.pads[i].z <= p.z + 1 && dd < bestAhead) { bestAhead = dd; best = i; }
      if (best === -1 || bestAhead === Infinity) { /* fall through to nearest below */ }
    }
    if (best < 0) best = this.pads.findIndex((_, i) => i !== from);
    if (best < 0) return;
    let wx = 0, wz = 0, speed = 0;
    try { const w = (this.game as any).weather?.wind; if (w && Number.isFinite(w.x) && Number.isFinite(w.z)) { wx = w.x; wz = w.z; speed = Math.hypot(wx, wz); } } catch { /* calm fallback */ }
    if (speed < 0.1) { const a = this.game.time * 0.13; wx = Math.cos(a) * 4; wz = Math.sin(a) * 4; speed = 4; }
    const mag = 0.25 + Math.min(1, speed / 9) * 0.45;
    const pad = this.pads[best];
    pad.wx = wx / speed; pad.wz = wz / speed;
    pad.tx = pad.wx * mag; pad.tz = pad.wz * mag;
    pad.tAng = mag * 0.28;
    if (!pad.discTilted) { pad.discTilted = true; pad.disc.setColor(0xffd23f); }
  }

  private stepTilts(d: number) {
    let any = false;
    for (let i = 0; i < this.pads.length; i++) {
      const p = this.pads[i];
      if (Math.abs(p.ox - p.tx) < 0.002 && Math.abs(p.oz - p.tz) < 0.002 && Math.abs(p.ang - p.tAng) < 0.002) continue;
      any = true;
      const k = Math.min(1, d * 4);
      p.ox += (p.tx - p.ox) * k; p.oz += (p.tz - p.oz) * k; p.ang += (p.tAng - p.ang) * k;
      this.setPadMatrix(i);
    }
    return any;
  }

  /** One bounce. Returns true when it bounced. Centre = sweet spot (tilted centre); edge = 20% decay + 10 s. */
  private doBounce(i: number): boolean {
    const p = this.game.player;
    const pad = this.pads[i];
    const dSweet = Math.hypot(p.position.x - (pad.x + pad.ox), p.position.z - (pad.z + pad.oz));
    const dGeo = Math.hypot(p.position.x - pad.x, p.position.z - pad.z);
    if (dSweet > CENTRE_R && dGeo > PAD_R) return false;
    if (dSweet <= CENTRE_R) {
      this.chain++;
      this.boost = Math.min(13.5, this.boost * 1.18 + 1.0);
      this.tiltNext(i);
      this.game.hud.toast('CENTRE HIT', `chain x${this.chain} - next pad tilted downwind, aim for the gold spot`);
    } else {
      this.chain = 0;
      this.boost = Math.max(7.5, this.boost * 0.8);
      pad.tx = 0; pad.tz = 0; pad.tAng = 0; pad.wx = 0; pad.wz = 0;
      if (pad.discTilted) { pad.discTilted = false; pad.disc.setColor(0x3cdc5a); }
      if (this.active) {
        this.timeLeft = Math.max(0, this.timeLeft - MISS_COST);
        this.game.hud.toast('CENTRE MISS', `-${MISS_COST} seconds - aim for the gold sweet spot`);
      } else {
        this.game.hud.toast('EDGE HIT', 'Bounce again, on the sweet spot');
      }
    }
    p.velocity.y = this.boost;
    p.grounded = false;
    this.padCool[i] = 0.6;
    this.flashIdx = i; this.flashT = 0.3;
    this.padBatch.setColorAt(i, _c.setHex(0xffe23d));
    this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
    return true;
  }

  private audio(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: this.game.player.position }); } catch { /* optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - SX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player;
    const onFoot = !p.vehicle && !this.game.dead;

    if (this.flashT > 0) {
      this.flashT -= d;
      if (this.flashT <= 0 && this.flashIdx >= 0) {
        this.padBatch.setColorAt(this.flashIdx, _c.setHex(this.flashIdx % 3 === 2 ? 0x3cdc5a : 0xffffff));
        this.flashIdx = -1;
      }
    }
    for (let i = 0; i < this.padCool.length; i++) if (this.padCool[i] > 0) this.padCool[i] -= d;
    this.stepTilts(d);
    this.warnT -= d;

    // Peds only when close.
    if (dx * dx + dz * dz < 120 * 120) for (const m of this.peds) m.update(d);

    // One start offer (R4), on foot, in hours.
    if (onFoot && !this.active && this.open() &&
        (p.position.x - SX) ** 2 + (p.position.z - CZ) ** 2 < 30) {
      (this.game as any).interact?.offer({
        id: 'trampoline-parkour-start', x: SX, y: 1, z: CZ, r: 5, priority: 3,
        label: `Start a bounce run - 5 ledges, ${RUN_TIME / 60} minutes`,
        act: () => this.start(),
      });
    }
    // Tap-to-bounce offers on the ground (phones); keyboard players land on pads instead.
    if (onFoot && p.grounded) {
      for (let i = 0; i < this.pads.length; i++) {
        const dd = (p.position.x - this.pads[i].x) ** 2 + (p.position.z - this.pads[i].z) ** 2;
        if (dd < 4.8) {
          (this.game as any).interact?.offer({
            id: `trampoline-parkour-bounce-${i}`, x: this.pads[i].x, y: 1, z: this.pads[i].z, r: 2.2, priority: 4,
            label: this.chain > 0 ? `Bounce - chain x${this.chain}` : 'Bounce',
            act: () => this.doBounce(i),
          });
          break;
        }
      }
    }

    // Airborne bounce check: 10 Hz only, only while airborne (perf spec).
    if (onFoot && !p.grounded && p.velocity.y < 1 && p.position.y <= PAD_TOP + 0.45) {
      this.bounceAcc += d;
      if (this.bounceAcc >= 0.1) {
        this.bounceAcc = 0;
        for (let i = 0; i < this.pads.length; i++) {
          if (this.padCool[i] > 0) continue;
          const pad = this.pads[i];
          const dd = (p.position.x - pad.x) ** 2 + (p.position.z - pad.z) ** 2;
          const ds = (p.position.x - (pad.x + pad.ox)) ** 2 + (p.position.z - (pad.z + pad.oz)) ** 2;
          if (dd < PAD_R * PAD_R || ds < CENTRE_R * CENTRE_R) { this.doBounce(i); break; }
        }
      }
    }

    if (!this.active) {
      const nearStart = onFoot && (p.position.x - SX) ** 2 + (p.position.z - CZ) ** 2 < 64;
      this.setHud(nearStart ? (this.open() ? 'BOUNCE PARK - chain 3 centre hits, clear 5 ledges' : `BOUNCE PARK - opens ${OPEN_H}:00`) : '');
      return;
    }

    // Run timer.
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.finish(false); return; }

    // Ledge reach: high enough, close enough, and a real chain behind it.
    if (p.position.y >= LEDGE_H - 0.6 && onFoot) {
      for (const l of this.ledges) {
        if (l.done) continue;
        const dd = (p.position.x - l.x) ** 2 + (p.position.z - l.z) ** 2;
        if (dd < 6) {
          if (this.chain >= NEED_CHAIN) this.collect(l);
          else if (this.warnT <= 0) {
            this.warnT = 3;
            this.game.hud.toast('NEED A CHAIN', `Land ${NEED_CHAIN} centre hits first - you have ${this.chain}`);
          }
          break;
        }
      }
    }

    // Blip the next undone ledge.
    for (const l of this.ledges) if (!l.done) { this.blip.x = l.x; this.blip.z = l.z; this.game.frameBlips.push(this.blip); break; }

    const left = Math.max(0, Math.ceil(this.timeLeft));
    const tilted = this.pads.some((p) => p.discTilted);
    this.setHud(`BOUNCE ${this.doneCount}/5 - chain x${this.chain} - ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left${tilted ? ' - aim gold spot' : ''}`);
  }

  private collect(l: Ledge) {
    l.done = true; this.doneCount++;
    l.orb.setVisible(false); l.ring.setColor(0x3cdc5a);
    this.chain = 0; this.boost = 8.2;
    this.resetTilts();
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'bounce ledge' });
    this.game.hud.toast('LEDGE CLEARED', `+${PAY.job} dollars - ${this.doneCount}/5`);
    this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    try { (this.game as any).pedestrians?.scare?.(this.game.player.position, 12); } catch { /* optional */ }
    if (this.doneCount >= 5) this.finish(true);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, ledges: this.doneCount, chain: this.chain, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), cityPeds: this.cityPeds, localPeds: this.peds.length };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.cols.length = 0;
    this.padBatch?.dispose();
    for (const p of this.pads) p.disc?.remove();
    this.pads.length = 0;
    this.startRing?.remove();
    for (const l of this.ledges) { l.orb.remove(); l.ring.remove(); }
    this.ledges.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).trampolineParkour;
  }
}
