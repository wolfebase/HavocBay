// clearing: 24
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

/**
 * S2644 - Glacier Crack Jump: the ice opens, then it closes.
 * Four cracks breathe open and shut on a 6 s cycle, each offset 1.5 s from
 * the last, so you wait on a slab, jump the open crack, and the next slab is
 * already closing. A/D (or the stick) steps along the slab, hold E (tap the
 * prompt on phones) jumps. 4 cracks pays PAY.job; 4 with no water pays
 * PAY.score; landing in a closed crack costs PAY.petty. Open 09:00-17:00,
 * PAY.petty entry at the tent.
 */

const CX = 760, CZ = -1970, GY = 115.5;
const NEAR = 300, RUN_S = 240, CYCLE = 6, AIR_S = 0.85;
const TOP = GY + 0.7; // slab top
const SLAB_X = [-16, -8, 0, 8, 16]; // slab centres, metres from CX
const CRACK_X = [-12, -4, 4, 12]; // crack centres, metres from CX
const SLAB_HALF = 2.9;
const STEP_SPEED = 3.4;
const OPEN_MIN = 0.4; // crack counts as open above this

const _m = new THREE.Matrix4(), _c = new THREE.Color();
const _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3();

export class GlacierCrackJump implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private running = false;
  private runT = 0;
  private px = CX - 16; // player x along the slab
  private slab = 0;
  private lastDir = 1;
  private air = false;
  private airT = 0;
  private airFromX = 0;
  private airToX = 0;
  private airFromSlab = 0;
  private airToSlab = 0;
  private jumps = 0;
  private wet = false;
  private checkT = 0;
  private lastOpen: number[] = [-1, -1, -1, -1];
  private rings: InstBatch | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX - 22, z: CZ + 8, color: '#7fd4ff', size: 8 };

  constructor(private game: Game) {
    (game as any).glacierCrackJump = this;
    this.group.name = 'glacier-crack-jump';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.buildSlabs();
    this.buildProps();
    this.buildRings();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfe6ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'glacier', name: 'GLACIER', glyph: 'G', bg: '#2a6f9e',
        rows: () => [
          { t: 'Glacier Crack Jump', s: this.running ? `Jumps ${this.jumps}/4 - ${Math.ceil(this.runT)}s left` : `Open 09:00-17:00 - entry ${PAY.petty} dollars`, c: '#7fd4ff' },
          { t: 'Start a jump run', s: this.running ? 'Jumping now' : `4 cracks pays ${PAY.job} dollars, no water pays ${PAY.score}`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private part(list: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    g.translate(x, y, z);
    list.push(g);
  }

  private buildSlabs() {
    const ice: THREE.BufferGeometry[] = [];
    const snow: THREE.BufferGeometry[] = [];
    const water: THREE.BufferGeometry[] = [];
    for (const sx of SLAB_X) {
      this.part(ice, CX + sx, GY + 0.35, CZ, 6, 0.7, 12); // slab body
      this.part(ice, CX + sx - 3, GY + 0.35, CZ, 0.35, 0.7, 12); // west edge trim
      this.part(ice, CX + sx + 3, GY + 0.35, CZ, 0.35, 0.7, 12); // east edge trim
      this.part(snow, CX + sx, TOP + 0.06, CZ, 5.4, 0.12, 11); // snow cap
    }
    for (const cx of CRACK_X) {
      this.part(water, CX + cx, GY + 0.12, CZ, 2, 0.24, 12); // cold water below the crack
    }
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.receiveShadow = true;
      mesh.castShadow = false;
      mesh.userData.hero = true;
      this.group.add(mesh);
    };
    mk(ice, mats.std({ color: 0xa8cfe8, roughness: 0.35, metalness: 0.05 }));
    mk(snow, mats.std({ color: 0xeef6ff, roughness: 0.9 }));
    mk(water, mats.std({ color: 0x0b3a5c, roughness: 0.15, metalness: 0.3 }));
  }

  private buildProps() {
    props.add(this.group, 'tent', { x: CX - 22, y: GY, z: CZ + 8, rotY: 0.4, color: 0x35b6ff });
    props.add(this.group, 'stall', { x: CX - 22, y: GY, z: CZ - 8, rotY: -0.3, text: 'ICE GUIDE', color: 0x35b6ff });
    props.add(this.group, 'lamp', { x: CX + 22, y: GY, z: CZ + 8, rotY: -0.4 });
    props.add(this.group, 'floodlight', { x: CX + 22, y: GY, z: CZ - 8, rotY: 0.9 });
    props.add(this.group, 'crates', { x: CX - 25, y: GY, z: CZ + 2, rotY: 0.5 });
  }

  private buildRings() {
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1, 1, 1), color: 0x35b6ff });
    for (let i = 0; i < 4; i++) {
      _p.set(CX + CRACK_X[i], TOP + 0.15, CZ); _q.identity(); _s.set(1.6, 1.6, 1.6);
      _m.compose(_p, _q, _s);
      this.rings.setMatrixAt(i, _m);
      _c.setHex(0x35b6ff);
      this.rings.setColorAt(i, _c);
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 17; }
  busy(): boolean { return this.running; }

  private openness(i: number): number {
    const phase = ((this.game.time / CYCLE) + i * 0.25) % 1;
    return 0.5 - 0.5 * Math.cos(phase * Math.PI * 2);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private placePlayer(x: number, y: number) {
    const p = this.game.player;
    p.position.set(x, y, CZ);
    p.velocity.set(0, 0, 0);
    p.facing = this.lastDir > 0 ? Math.PI / 2 : -Math.PI / 2;
  }

  start() {
    if (this.running || this.disposed || !this.open()) return;
    const p = this.game.player;
    if (!p || p.vehicle || (this.game as any).dead) return;
    if (!charge(this.game, PAY.petty, 'glacier crack jump entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return;
    }
    this.running = true; this.runT = RUN_S;
    this.px = CX - 16; this.slab = 0; this.lastDir = 1;
    this.air = false; this.jumps = 0; this.wet = false; this.checkT = 0;
    this.lastOpen = [-1, -1, -1, -1];
    p.frozen = true;
    this.placePlayer(this.px, TOP);
    this.game.bus.emit('mission', { kind: 'start', id: 'glacier-crack-jump', text: 'Jump 4 cracks - wait for the ice to open' });
    this.game.hud.toast('GLACIER CRACK JUMP', 'Step along the slab, hold E to jump the open crack');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, TOP + 1, CZ) }); } catch { /* optional */ }
  }

  stop() {
    if (!this.running) return;
    this.running = false; this.air = false;
    try { this.game.player.frozen = false; this.game.player.velocity.set(0, 0, 0); } catch { /* player gone */ }
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'glacier-crack-jump', text: 'Jump run stopped' });
  }

  private endRun() {
    this.running = false; this.air = false;
    try { this.game.player.frozen = false; this.game.player.velocity.set(0, 0, 0); } catch { /* player gone */ }
    this.setHud('');
  }

  private finish() {
    this.endRun();
    if (!this.wet) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'glacier crack jump, no water' });
      this.game.hud.toast('DRY LANDING!', `4 cracks, feet dry - +${PAY.score} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'glacier-crack-jump', text: `4 cracks, no water - +${PAY.score} dollars` });
    } else {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'glacier crack jump complete' });
      this.game.hud.toast('ACROSS!', `4 cracks - +${PAY.job} dollars (you got wet - dry run pays ${PAY.score})`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'glacier-crack-jump', text: `4 cracks - +${PAY.job} dollars` });
    }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, TOP + 1, CZ) }); } catch { /* optional */ }
  }

  private doJump() {
    if (!this.running || this.air) return;
    const to = this.slab + this.lastDir;
    if (to < 0 || to > 4) return;
    this.air = true; this.airT = 0;
    this.airFromX = this.px; this.airToX = CX + SLAB_X[to];
    this.airFromSlab = this.slab; this.airToSlab = to;
  }

  private land() {
    this.air = false;
    const crack = Math.min(this.airFromSlab, this.airToSlab);
    const open = this.openness(crack);
    if (open >= OPEN_MIN) {
      this.slab = this.airToSlab;
      this.px = this.airToX;
      this.jumps++;
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'glacier-crack-jump', text: `Crack ${this.jumps}/4 jumped` });
      this.game.hud.toast(`CRACK ${this.jumps}/4`, this.jumps >= 4 && this.slab === 4 ? 'Last slab!' : 'Next crack - watch it breathe');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.px, TOP + 1, CZ) }); } catch { /* optional */ }
      if (this.slab === 4 && this.jumps >= 4) { this.finish(); return; }
    } else {
      this.wet = true;
      this.slab = this.airFromSlab;
      this.px = CX + SLAB_X[this.slab];
      const lost = takeUpTo(this.game, PAY.petty, 'glacier crack water');
      this.game.hud.toast('IN THE WATER!', lost > 0 ? `-${lost} dollars - the crack was shut, back on the slab` : 'The crack was shut - back on the slab, feet wet');
      this.game.bus.emit('mission', { kind: 'objective', id: 'glacier-crack-jump', text: 'Landed in a closed crack - wet, no score bonus' });
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/failure_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.px, TOP + 1, CZ) }); } catch { /* optional */ }
    }
    this.placePlayer(this.px, TOP);
  }

  private refreshRings() {
    if (!this.rings) return;
    for (let i = 0; i < 4; i++) {
      const open = this.openness(i);
      const q = Math.round(open * 10); // quantise: only touch the GPU when the shown state changes
      if (q === this.lastOpen[i]) continue;
      this.lastOpen[i] = q;
      const scale = 1.5 + open * 1.5;
      _p.set(CX + CRACK_X[i], TOP + 0.15, CZ); _q.identity(); _s.set(scale, scale, scale);
      _m.compose(_p, _q, _s);
      this.rings.setMatrixAt(i, _m);
      _c.setHex(open >= OPEN_MIN ? 0x35b6ff : open > 0.2 ? 0xffc833 : 0xff5544);
      this.rings.setColorAt(i, _c);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (this.open()) this.game.frameBlips.push(this.blip);

    // Cracks breathe whether or not a run is live: 10 Hz visual refresh.
    this.checkT += dt;
    if (this.checkT >= 0.1) { this.checkT = 0; this.refreshRings(); }

    const p = this.game.player;
    if (!this.running) {
      if (p && !p.vehicle && !(this.game as any).dead && this.open() &&
          (p.position.x - (CX - 22)) ** 2 + (p.position.z - (CZ + 8)) ** 2 < 42.25) {
        (this.game as any).interact?.offer({
          id: 'glacier-crack-jump-start', x: CX - 22, y: GY + 1, z: CZ + 8, r: 6.5, priority: 3,
          label: `Glacier crack jump - ${PAY.petty} dollars entry, 4 cracks pays ${PAY.job}`,
          act: () => this.start(),
        });
        this.setHud('GLACIER - wait for a crack to open, then jump it');
      } else this.setHud('');
      return;
    }

    if (!p || p.vehicle || (this.game as any).dead) { this.stop(); return; }
    const d = Math.min(dt, 0.05);
    this.runT -= d;
    if (this.runT <= 0) {
      this.endRun();
      this.game.hud.toast('TIME UP', `${this.jumps}/4 cracks`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'glacier-crack-jump', text: 'Time up' });
      return;
    }

    if (this.air) {
      this.airT += d;
      const k = Math.min(1, this.airT / AIR_S);
      this.px = this.airFromX + (this.airToX - this.airFromX) * k;
      p.position.set(this.px, TOP + Math.sin(k * Math.PI) * 1.15, CZ);
      p.velocity.set(0, 0, 0);
      p.facing = this.lastDir > 0 ? Math.PI / 2 : -Math.PI / 2;
      p.moveSpeed = 0;
      if (k >= 1) this.land();
    } else {
      const stick = this.game.input.stickX !== 0 ? this.game.input.stickX : 0;
      const dir = stick !== 0 ? Math.sign(stick) : this.game.input.axis('KeyA', 'KeyD');
      if (dir !== 0) {
        this.lastDir = dir;
        this.px += dir * STEP_SPEED * d;
        const lo = CX + SLAB_X[this.slab] - SLAB_HALF, hi = CX + SLAB_X[this.slab] + SLAB_HALF;
        if (this.px < lo) this.px = lo;
        if (this.px > hi) this.px = hi;
        p.moveSpeed = STEP_SPEED;
      } else p.moveSpeed = 0;
      this.placePlayer(this.px, TOP);
      if (this.slab < 4 || this.lastDir < 0) {
        const next = this.slab + this.lastDir;
        const nextOk = next >= 0 && next <= 4;
        const crack = nextOk ? Math.min(this.slab, next) : -1;
        const state = crack >= 0 ? (this.openness(crack) >= OPEN_MIN ? 'OPEN - jump!' : 'shut - wait') : '';
        (this.game as any).interact?.offer({
          id: 'glacier-crack-jump-jump', x: this.px, y: TOP + 1, z: CZ, r: 3, priority: 5, hold: 0.35,
          label: nextOk ? `Hold to jump the crack - ${state}` : 'Edge of the glacier - step back',
          act: () => this.doJump(),
        });
      }
    }

    const next = this.slab + this.lastDir;
    const crack = next >= 0 && next <= 4 ? Math.min(this.slab, next) : -1;
    const state = crack >= 0 ? (this.openness(crack) >= OPEN_MIN ? 'OPEN' : 'shut') : 'edge';
    this.setHud(`CRACK JUMP ${this.jumps}/4 - ${Math.ceil(this.runT)}s - next crack ${state}${this.wet ? ' - wet' : ''}`);
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, jumps: this.jumps, wet: this.wet,
      slab: this.slab, air: this.air, open: this.open(), timeLeft: Math.max(0, Math.ceil(this.runT)), x: CX, z: CZ,
      cracks: [0, 1, 2, 3].map((i) => Math.round(this.openness(i) * 100) / 100),
    };
  }

  dispose() {
    this.disposed = true; this.running = false;
    try { this.game.player.frozen = false; } catch { /* player gone */ }
    this.rings?.dispose(); this.rings = null;
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).glacierCrackJump;
  }
}
