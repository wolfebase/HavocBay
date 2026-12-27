import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// The fun is a pad that moves with the sun: a cloud shadow drifts across
// four field pads and only the pad inside the shadow is lit. Wait for the
// shadow to cover a pad, then touch down in the lit ring. A dark pad rolls
// the glider (-10 s) and letting the window pass is a shadow miss (-10 s).
// Land 4 times in lit pads in 5 minutes and it pays PAY.big.
const CX = 1900, CZ = -400;
const NEAR = 300;
const RUN_S = 300;
const NEED = 4;
const PENALTY_S = 10;
const OPEN_H = 10, CLOSE_H = 16;
const APPROACH_S = 14; // launch -> pad; the landing window opens at 9 s
const WINDOW_FROM = 9;
const ROLL_S = 2;
const SHADOW_R = 18; // shadow disc radius
const LIT_R = 14; // pad counts as lit inside this distance from the shadow centre

const PADS: { x: number; z: number }[] = [
  { x: CX - 45, z: CZ },
  { x: CX - 15, z: CZ + 6 },
  { x: CX + 15, z: CZ - 6 },
  { x: CX + 45, z: CZ },
];

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class ShadowPadLanding implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private groundY = 51.7;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];

  private glider!: THREE.Group;
  private rings!: InstBatch;
  private shadow!: InstHandle;
  private startRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private car: unknown = null;

  private running = false;
  private mode: 'idle' | 'approach' | 'roll' | 'reset' = 'idle';
  private left = RUN_S;
  private done = 0;
  private target = 0; // pad the glider is flying to
  private t = 0; // time in current mode
  private checkAcc = 0;
  private lit: boolean[] = [false, false, false, false];
  private lastLitKey = '';
  private shadowX = CX;
  private shadowZ = CZ;
  private lastShadowX = 0;
  private lastShadowZ = 0;
  private ang = 0; // idle circle angle
  private fromX = CX;
  private fromZ = CZ - 30;
  private fromY = 0;
  private rollYaw = 0;

  constructor(private game: Game) {
    (game as any).shadowPadLanding = this;
    this.group.name = 'shadow-pad-landing';
    this.game.gfx.scene.add(this.group);
    this.groundY = this.heightAt(CX, CZ);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private heightAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 51.7;
  }

  private makeGlider(): THREE.Group {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(0.55, 0.55, 4.6).toNonIndexed();
    body.translate(0, 0, 0); parts.push(body);
    const nose = new THREE.ConeGeometry(0.4, 1.4, 8).toNonIndexed();
    nose.rotateX(Math.PI / 2); nose.translate(0, 0, 3.0); parts.push(nose);
    const wing = new THREE.BoxGeometry(7.4, 0.1, 1.7).toNonIndexed();
    wing.translate(0, 0.15, 0.4); parts.push(wing);
    const tail = new THREE.BoxGeometry(2.2, 0.08, 1.1).toNonIndexed();
    tail.translate(0, 0.1, -2.3); parts.push(tail);
    const fin = new THREE.BoxGeometry(0.08, 0.7, 1.1).toNonIndexed();
    fin.translate(0, 0.4, -2.3); parts.push(fin);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    const g = new THREE.Group();
    if (merged) {
      this.myGeos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ color: 0xffb02e, roughness: 0.55, metalness: 0.25 }));
      mesh.castShadow = false;
      g.add(mesh);
    }
    const canopyGeo = new THREE.SphereGeometry(0.32, 10, 8).toNonIndexed();
    canopyGeo.scale(1, 0.7, 1.6); canopyGeo.translate(0, 0.42, 1.1);
    this.myGeos.push(canopyGeo);
    const canopyMat = mats.uniqueBasic({ color: 0x9fe8ff });
    this.myMats.push(canopyMat);
    const cm = new THREE.Mesh(canopyGeo, canopyMat);
    cm.castShadow = false;
    g.add(cm);
    return g;
  }

  private build() {
    const gy = this.groundY;
    props.add(this.group, 'gantry', { x: CX + 2, y: gy, z: CZ + 13, rotY: 0, text: 'SHADOW PAD', color: 0xffd23f });
    props.add(this.group, 'neon', { x: CX, y: gy + 3.6, z: CZ + 11, text: 'PAD', color: 0xffd23f });
    props.add(this.group, 'cones', { x: CX - 6, y: gy, z: CZ + 8, rotY: 0.3, color: 0xff8a2a });
    props.add(this.group, 'cones', { x: CX + 7, y: gy, z: CZ - 8, rotY: -0.4, color: 0xff8a2a });
    props.add(this.group, 'crates', { x: CX - 8.4, y: gy, z: CZ - 3.2, rotY: 0.4, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: CX + 8.8, y: gy, z: CZ + 4.4, color: 0xd86a2e });
    props.add(this.group, 'lamp', { x: CX - 3.6, y: gy, z: CZ + 6.2, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX + 5.4, y: gy, z: CZ - 4.6, rotY: 0.8, color: 0xfff2cc });

    this.glider = this.makeGlider();
    this.glider.userData.hero = true;
    this.group.add(this.glider);

    // 1 ring batch: one ring per pad, lit gold inside the shadow, dim red in the dark
    this.rings = inst.batch('ring', NEED, { owner: this.group, base: new THREE.Matrix4().makeScale(6, 6, 6), color: 0xff5544 });
    for (let i = 0; i < NEED; i++) {
      _m.makeScale(1, 1, 1); _m.setPosition(PADS[i].x, this.heightAt(PADS[i].x, PADS[i].z) + 0.06, PADS[i].z);
      this.rings.setMatrixAt(i, _m);
    }
    this.startRing = inst.add('ring', { x: CX, y: gy + 0.06, z: CZ, scale: 2, color: 0xffd23f, owner: this.group });
    // 1 shadow mesh: the soft dark patch the cloud throws on the field
    this.shadow = inst.add('shadow', { x: CX, y: gy + 0.04, z: CZ, scale: SHADOW_R, color: 0x223344, owner: this.group });
    try {
      if (typeof (this.game as any).spawnVehicle === 'function' && Array.isArray((this.game as any).vehicles)) {
        this.car = this.game.spawnVehicle('van', new THREE.Vector3(CX + 1, gy + 0.9, CZ + 17), Math.PI, 0x2a6fd8);
        const v = this.car as any; if (v?.input) v.input.handbrake = true;
      }
    } catch { this.car = null; }
  }

  private open(): boolean {
    const h = this.game.gfx?.timeOfDay ?? -1;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.running; }
  start() { this.begin(); }
  stop() { this.end(false); }

  private begin() {
    if (this.running) return;
    try { (this.game as any).weather?.setWeather?.('clear', false); } catch { /* weather optional */ }
    this.running = true; this.left = RUN_S; this.done = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'shadow-pad-landing', text: 'Land 4 gliders in the lit shadow pads' });
    this.game.hud.toast('SHADOW PAD LANDING', `Land ${NEED} times in the lit ring in ${RUN_S / 60} minutes - pays ${PAY.big} dollars`);
    this.launchNext();
  }

  private launchNext() {
    this.mode = 'approach'; this.t = 0; this.checkAcc = 0;
    this.fromX = CX; this.fromZ = CZ - 30; this.fromY = this.groundY + 16;
    this.glider.position.set(this.fromX, this.fromY, this.fromZ);
  }

  private nextTarget() {
    this.target = (this.target + 1) % NEED;
    this.launchNext();
  }

  private penalize(label: string, detail: string) {
    this.left = Math.max(0, this.left - PENALTY_S);
    this.game.hud.toast(label, detail);
    if (this.left <= 0) this.end(false);
  }

  private touchDown() {
    if (!this.running || this.mode !== 'approach' || this.t < WINDOW_FROM) return;
    const pad = PADS[this.target];
    if (this.lit[this.target]) {
      this.done++;
      this.game.hud.toast(`LIT LANDING ${this.done} OF ${NEED}`, this.done >= NEED ? 'Four lit pads - the shadow gave it up' : 'In the shadow - clean touchdown');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: { x: pad.x, y: this.groundY + 2, z: pad.z } }); } catch { /* sound optional */ }
      if (this.done >= NEED) { this.end(true); return; }
      this.nextTarget();
    } else {
      this.mode = 'roll'; this.t = 0; this.rollYaw = this.glider.rotation.y;
      this.penalize('DARK PAD ROLL!', `Pad ${this.target + 1} was dark - minus ${PENALTY_S} seconds`);
    }
  }

  private end(ok: boolean) {
    if (!this.running) return;
    this.running = false;
    this.mode = 'idle'; this.done = 0;
    this.setHud('');
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'shadow-pad-landing', text: `Landed ${NEED} times in the lit shadow - +${PAY.big} dollars` });
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'shadow pad landing' });
      this.game.hud.toast('SHADOW MASTER', `+${PAY.big} dollars - four lit landings, zero rolls`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'shadow-pad-landing' });
    }
  }

  // Shadow drifts with the sun (game.time, so the showreel clock jumps do not teleport it).
  private shadowPos() {
    const t = this.game.time ?? 0;
    this.shadowX = CX + Math.sin(t * 0.045) * 55;
    this.shadowZ = CZ + Math.sin(t * 0.031 + 1.2) * 9;
  }

  private refreshShadowAndRings() {
    this.shadowPos();
    const sx = Math.round(this.shadowX * 10) / 10, sz = Math.round(this.shadowZ * 10) / 10;
    if (sx !== this.lastShadowX || sz !== this.lastShadowZ) {
      this.lastShadowX = sx; this.lastShadowZ = sz;
      this.shadow.set(sx, this.groundY + 0.04, sz, SHADOW_R);
    }
    let key = '';
    for (let i = 0; i < NEED; i++) {
      const lit = (PADS[i].x - sx) ** 2 + (PADS[i].z - sz) ** 2 < LIT_R * LIT_R;
      this.lit[i] = lit;
      key += lit ? '1' : '0';
    }
    if (key !== this.lastLitKey) {
      this.lastLitKey = key;
      for (let i = 0; i < NEED; i++) {
        const isTarget = this.running && i === this.target;
        _c.setHex(this.lit[i] ? (isTarget ? 0xffffff : 0xffd23f) : isTarget ? 0xff5544 : 0x662222);
        this.rings.setColorAt(i, _c);
      }
    }
  }

  private placeGlider(d: number) {
    const gy = this.groundY;
    if (this.mode === 'approach') {
      const pad = PADS[this.target];
      const padY = this.heightAt(pad.x, pad.z);
      const k = Math.min(1, this.t / APPROACH_S);
      const e = k * k * (3 - 2 * k);
      const x = this.fromX + (pad.x - this.fromX) * e;
      const z = this.fromZ + (pad.z - this.fromZ) * e;
      const y = this.fromY + (padY + 3.5 - this.fromY) * e;
      this.glider.position.set(x, y, z);
      this.glider.rotation.set(0, Math.atan2(pad.x - x, pad.z - z), 0.08);
    } else if (this.mode === 'roll') {
      const pad = PADS[this.target];
      this.glider.position.set(pad.x, this.heightAt(pad.x, pad.z) + 1.2, pad.z);
      this.glider.rotation.set(this.t * 3.2, this.rollYaw, this.t * 5);
    } else if (this.mode === 'reset') {
      const pad = PADS[this.target];
      const k = Math.min(1, this.t / 1.5);
      this.glider.position.set(pad.x, this.heightAt(pad.x, pad.z) + 1.2 + k * 14, pad.z);
      this.glider.rotation.set(0, this.rollYaw, 0);
    } else {
      this.ang += d * 0.35;
      const p = PADS[0];
      this.glider.position.set(p.x + Math.cos(this.ang) * 11, this.heightAt(p.x, p.z) + 9 + Math.sin(this.game.time * 0.7) * 0.8, p.z + Math.sin(this.ang) * 11);
      this.glider.rotation.set(0, -this.ang + Math.PI / 2, 0.1);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const cdx = cam.x - CX, cdz = cam.z - CZ;
    if (cdx * cdx + cdz * cdz > NEAR * NEAR) { this.setHud(''); this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.refreshShadowAndRings();
    const p = this.game.player?.position;
    const open = this.open();

    if (!this.running) {
      if (open && p && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        this.game.frameBlips.push(this.blip);
        (this.game as any).interact?.offer({
          id: 'shadow-pad-landing', x: CX, y: this.groundY + 1, z: CZ, r: 8, priority: 3, vehicleOk: true,
          label: `Shadow pad landing - ${NEED} lit landings, ${PAY.big} dollars`,
          act: () => this.begin(),
        });
        this.setHud(`SHADOW PAD ${OPEN_H}:00-${CLOSE_H}:00 - land in the lit ring`);
      } else {
        this.setHud('');
      }
      this.placeGlider(d);
      return;
    }

    this.left -= d;
    if (this.left <= 0) { this.end(false); this.game.hud.toast('OUT OF TIME', 'The shadow drifted away'); return; }

    // 1 Hz shadow check, only while a landing run is live
    this.checkAcc += d;
    if (this.checkAcc >= 1) { this.checkAcc = 0; this.refreshShadowAndRings(); }
    this.t += d;

    if (this.mode === 'approach') {
      const pad = PADS[this.target];
      if (this.t >= WINDOW_FROM && p) {
        (this.game as any).interact?.offer({
          id: 'shadow-pad-touchdown', x: pad.x, y: this.groundY + 1, z: pad.z, r: 14, priority: 4, vehicleOk: true,
          label: this.lit[this.target] ? 'Touch down - LIT PAD!' : 'Touch down - dark pad!',
          act: () => this.touchDown(),
        });
      }
      if (this.t >= APPROACH_S) {
        // window passed without a touchdown: a shadow miss
        this.penalize('SHADOW MISS!', `Pad ${this.target + 1} window closed - minus ${PENALTY_S} seconds`);
        if (this.running) this.nextTarget();
      }
    } else if (this.mode === 'roll') {
      if (this.t >= ROLL_S) { this.mode = 'reset'; this.t = 0; }
    } else if (this.mode === 'reset') {
      if (this.t >= 1.5) this.nextTarget();
    }

    const mins = Math.floor(this.left / 60), secs = Math.floor(this.left % 60);
    const state = this.mode === 'approach' ? (this.t >= WINDOW_FROM ? (this.lit[this.target] ? 'LIT - TOUCH DOWN!' : 'DARK - WAIT') : 'FLYING IN') : this.mode === 'roll' ? 'ROLLED!' : 'CLIMBING';
    this.setHud(`SHADOW PAD ${this.done}/${NEED} - ${state} - ${mins}:${secs < 10 ? '0' : ''}${secs}`);
    this.placeGlider(d);
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      running: this.running, mode: this.mode, done: this.done, target: this.target,
      left: Math.round(this.left), open: this.open(),
      lit: this.lit.join(''), shadowX: Math.round(this.shadowX), shadowZ: Math.round(this.shadowZ),
      weather: (this.game as any).weather?.name ?? 'unknown', x: CX, z: CZ,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.rings?.dispose();
    this.shadow?.remove();
    this.startRing?.remove();
    if (this.car && typeof (this.game as any).removeVehicle === 'function' && (this.car as any).destroyed !== true) {
      try { this.game.removeVehicle(this.car as any); } catch { /* already gone */ }
    }
    this.hud?.remove();
    delete (this.game as any).shadowPadLanding;
  }
}
