// clearing: 60
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 922, CZ = -1122;
const NEAR = 300;
const RUN_TIME = 240;
const BANK_SPEED = 8;
const BOUND = 38;
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
const _c = new THREE.Color();

interface RingPt { x: number; z: number; taken: boolean; slowCd: number }

export class IceSlideRun implements System {
  static anchor = { x: CX, z: -1122, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private rings: InstBatch | null = null;
  private poles: InstBatch | null = null;
  private startRing: ReturnType<typeof inst.add> | null = null;
  private slider = new THREE.Group();
  private sliderGeos: THREE.BufferGeometry[] = [];
  private vendor: CharacterModel | null = null;
  private running = false;
  private runT = 0;
  private x = CX; private z = CZ - 16; private heading = 0; private speed = 0;
  private taken = 0; private stopped = false; private stopT = 0; private stopCd = 0;
  private boundCd = 0; private steerVis = 0;
  private ringPts: RingPt[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#9fe6ff', size: 9 };

  constructor(private game: Game) {
    (game as any).iceSlideRun = this;
    this.group.name = 'ice-slide-run';
    game.gfx.scene.add(this.group);
    this.buildSlide();
    this.buildDressing();
    this.buildSlider();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#cfefff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud optional */ }
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 72.1;
  }

  private buildSlide() {
    // Gentle S-curve ribbon of ice segments over a snow sheet, with snow berms.
    const ice: THREE.BufferGeometry[] = [];
    const berm: THREE.BufferGeometry[] = [];
    const steps = 24;
    let px = CX, pz = CZ - 16;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const x = CX + Math.sin(t * Math.PI * 1.6) * 15;
      const z = CZ - 16 + t * 34;
      const dx = x - px, dz = z - pz;
      const len = Math.hypot(dx, dz) || 1;
      const yaw = Math.atan2(dx, dz);
      const y = (this.ground(px, pz) + this.ground(x, z)) / 2 + 0.12;
      const seg = new THREE.BoxGeometry(7, 0.18, len + 0.7).toNonIndexed();
      seg.rotateY(yaw); seg.translate((px + x) / 2, y, (pz + z) / 2);
      ice.push(seg);
      const nx = Math.cos(yaw), nz = -Math.sin(yaw);
      for (const side of [-1, 1]) {
        const b = new THREE.BoxGeometry(1.3, 0.55, len + 0.5).toNonIndexed();
        b.rotateY(yaw); b.translate((px + x) / 2 + nx * side * 4.3, y + 0.18, (pz + z) / 2 + nz * side * 4.3);
        berm.push(b);
      }
      px = x; pz = z;
    }
    const sheet = new THREE.BoxGeometry(54, 0.14, 46).toNonIndexed();
    sheet.translate(CX, this.ground(CX, CZ) + 0.04, CZ);
    berm.push(sheet);
    const iceGeo = mergeGeometries(ice, false); ice.forEach((g) => g.dispose());
    const bermGeo = mergeGeometries(berm, false); berm.forEach((g) => g.dispose());
    if (iceGeo) {
      this.sliderGeos.push(iceGeo);
      const mesh = new THREE.Mesh(iceGeo, mats.std({ color: 0xaee2f7, roughness: 0.12, metalness: 0.1 }));
      mesh.receiveShadow = true; mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    if (bermGeo) {
      this.sliderGeos.push(bermGeo);
      const mesh = new THREE.Mesh(bermGeo, mats.std({ color: 0xeaf6ff, roughness: 0.9 }));
      mesh.receiveShadow = true; mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.startRing = inst.add('ring', { x: CX, y: this.ground(CX, CZ - 16) + 0.25, z: CZ - 16, scale: 2.6, color: 0x9fe6ff, owner: this.group });
    this.ringPts = [
      { x: CX - 13, z: CZ - 8, taken: false, slowCd: 0 },
      { x: CX + 14, z: CZ - 3, taken: false, slowCd: 0 },
      { x: CX - 13, z: CZ + 6, taken: false, slowCd: 0 },
      { x: CX + 13, z: CZ + 13, taken: false, slowCd: 0 },
    ];
    this.rings = inst.batch('ring', 4, { owner: this.group, color: 0x35e0ff });
    for (let i = 0; i < 4; i++) {
      const r = this.ringPts[i];
      _p.set(r.x, this.ground(r.x, r.z) + 0.25, r.z); _s.set(2.6, 1, 2.6); _q.identity();
      _m.compose(_p, _q, _s);
      this.rings.setMatrixAt(i, _m);
      _c.setHex(0x35e0ff); this.rings.setColorAt(i, _c);
    }
    // edge poles along the ribbon
    const poles = (this.poles = inst.batch('pole', 8, { owner: this.group, color: 0x9fe6ff }));
    for (let i = 0; i < 8; i++) {
      const t = (i + 0.5) / 8;
      const x = CX + Math.sin(t * Math.PI * 1.6) * 15 + (i % 2 ? 5.2 : -5.2);
      const z = CZ - 16 + t * 34;
      _p.set(x, this.ground(x, z) + 0.6, z); _s.set(0.14, 1.2, 0.14); _q.identity();
      _m.compose(_p, _q, _s);
      poles.setMatrixAt(i, _m);
    }
  }

  private buildDressing() {
    const gy = (x: number, z: number) => this.ground(x, z);
    props.add(this.group, 'stall', { x: CX, y: gy(CX, CZ - 23), z: CZ - 23, rotY: 0, text: 'ICE SLIDE', color: 0x35e0ff });
    props.add(this.group, 'gantry', { x: CX, y: gy(CX, CZ - 19), z: CZ - 19, rotY: 0, text: 'ICE SLIDE', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX - 8, y: gy(CX - 8, CZ - 21), z: CZ - 21 });
    props.add(this.group, 'floodlight', { x: CX + 9, y: gy(CX + 9, CZ - 21), z: CZ - 21, rotY: -0.4, color: 0x9fe6ff });
    props.add(this.group, 'crates', { x: CX + 7, y: gy(CX + 7, CZ - 25), z: CZ - 25, rotY: 0.3 });
    props.add(this.group, 'cones', { x: CX - 8, y: gy(CX - 8, CZ - 25), z: CZ - 25, rotY: 0.1 });
    try {
      const v = new CharacterModel(MODELS.worker ?? MODELS.man);
      v.applyLook(randomLook('worker', false, () => 0.4));
      v.object.position.set(CX - 2.2, gy(CX - 2.2, CZ - 21), CZ - 21);
      v.object.rotation.y = 0.3;
      v.whenReady.then(() => { if (!this.disposed) v.play('idle', 0); }).catch(() => {});
      this.group.add(v.object);
      this.vendor = v;
    } catch { /* vendor is dressing only */ }
  }

  private buildSlider() {
    const parts: THREE.BufferGeometry[] = [];
    const board = new THREE.BoxGeometry(0.7, 0.09, 1.9).toNonIndexed(); board.translate(0, 0.14, 0); parts.push(board);
    const nose = new THREE.ConeGeometry(0.35, 0.8, 4).toNonIndexed(); nose.rotateX(Math.PI / 2); nose.translate(0, 0.14, 1.25); parts.push(nose);
    const torso = new THREE.BoxGeometry(0.48, 0.8, 0.36).toNonIndexed(); torso.translate(0, 0.85, -0.15); parts.push(torso);
    const head = new THREE.SphereGeometry(0.18, 8, 6).toNonIndexed(); head.translate(0, 1.42, -0.15); parts.push(head);
    const legL = new THREE.BoxGeometry(0.18, 0.55, 0.3).toNonIndexed(); legL.translate(-0.2, 0.45, -0.35); parts.push(legL);
    const legR = new THREE.BoxGeometry(0.18, 0.55, 0.3).toNonIndexed(); legR.translate(0.2, 0.45, -0.35); parts.push(legR);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      this.sliderGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0xe8382a, roughness: 0.5, metalness: 0.2 }));
      mesh.castShadow = false;
      this.slider.add(mesh);
      const padGeo = new THREE.BoxGeometry(0.5, 0.08, 0.7); this.sliderGeos.push(padGeo);
      const pad = new THREE.Mesh(padGeo, mats.basic({ color: 0xffe9a8 }));
      pad.position.set(0, 0.24, 0); this.slider.add(pad);
    }
    this.slider.name = 'ice-slider';
    this.slider.visible = false;
    this.group.add(this.slider);
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 10 && h < 17;
  }

  busy(): boolean { return this.running; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private beep() {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
  }

  start() {
    if (this.running || !this.open()) return;
    const p = this.game.player;
    if (!p || p.vehicle || (this.game as any).dead) return;
    if (!charge(this.game, PAY.petty, 'ice slide entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars for the ice slide`);
      return;
    }
    this.running = true;
    this.runT = RUN_TIME; this.x = CX; this.z = CZ - 16; this.heading = 0; this.speed = 0;
    this.taken = 0; this.stopped = false; this.stopT = 0; this.stopCd = 0; this.boundCd = 0;
    for (let i = 0; i < 4; i++) {
      const r = this.ringPts[i];
      r.taken = false; r.slowCd = 0;
      if (this.rings) { _c.setHex(0x35e0ff); this.rings.setColorAt(i, _c); }
    }
    this.slider.visible = true;
    try { this.game.bus.emit('mission', { kind: 'start', id: 'ice-slide-run', text: 'Bank 4 rings at speed - never stop' }); } catch { /* optional */ }
    this.game.hud.toast('ICE SLIDE', `W slides, A/D bank - only turns at speed. ${PAY.petty} dollars in.`);
    this.beep();
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.slider.visible = false;
    this.setHud('');
    try { this.game.bus.emit('mission', { kind: 'fail', id: 'ice-slide-run' }); } catch { /* optional */ }
  }

  private finish(win: boolean) {
    const wasRunning = this.running;
    this.running = false;
    this.slider.visible = false;
    this.setHud('');
    if (!wasRunning) return;
    if (win) {
      const bonus = this.stopped ? PAY.job : PAY.score;
      this.game.bus.emit('cash', { amount: bonus, reason: 'ice slide run' });
      this.game.hud.toast(this.stopped ? 'ALL 4 RINGS' : 'FLAWLESS RUN', `+${bonus} dollars${this.stopped ? ' - you stopped once' : ' - never stopped'}`);
      try { this.game.bus.emit('mission', { kind: 'pass', id: 'ice-slide-run' }); } catch { /* optional */ }
    } else {
      this.game.hud.toast('RUN OVER', `${this.taken} of 4 rings banked - ring pay already in your pocket`);
      try { this.game.bus.emit('mission', { kind: 'fail', id: 'ice-slide-run' }); } catch { /* optional */ }
    }
    this.beep();
  }

  private stepRun(d: number) {
    const p = this.game.player;
    this.runT -= d;
    if (this.runT <= 0) { this.finish(this.taken >= 4); return; }
    const throttle = typeof this.game.input?.axis === 'function' ? this.game.input.axis('KeyS', 'KeyW') : 0;
    const steer = typeof this.game.input?.axis === 'function' ? this.game.input.axis('KeyA', 'KeyD') : 0;
    // Glide: gentle slope adds a little push; W slides harder, S brakes hard.
    this.speed += (throttle * 7 + 1.1 - this.speed * 0.045) * d;
    if (throttle < 0) this.speed -= 13 * d;
    if (this.speed < 0) this.speed = 0;
    if (this.speed > 18) this.speed = 18;
    // Banking: the slide only turns while moving - turn rate scales with speed.
    const turnAuthority = this.speed < 1 ? 0 : Math.min(1, this.speed / 11);
    this.heading += steer * 1.85 * turnAuthority * d;
    this.steerVis += (steer * turnAuthority - this.steerVis) * Math.min(1, d * 8);
    this.x += Math.sin(this.heading) * this.speed * d;
    this.z += Math.cos(this.heading) * this.speed * d;
    // Stay on the clearing.
    const dx = this.x - CX, dz = this.z - CZ;
    const dist = Math.hypot(dx, dz);
    if (dist > BOUND) {
      this.x = CX + (dx / dist) * BOUND; this.z = CZ + (dz / dist) * BOUND;
      this.speed *= 0.6;
      if (this.boundCd <= 0) { this.boundCd = 4; this.game.hud.toast('EDGE OF THE ICE', 'Bank back toward the rings'); }
    }
    this.boundCd -= d; this.stopCd -= d;
    // Stopping on the ice costs more than a bad line.
    if (this.speed < 1) {
      this.stopT += d;
      if (this.stopT > 0.6 && this.stopCd <= 0) {
        this.stopCd = 3; this.stopT = 0; this.stopped = true;
        const took = takeUpTo(this.game, PAY.petty, 'stopped on the ice');
        this.game.hud.toast('STOPPED ON THE ICE', took ? `-${took} dollars - keep sliding` : 'Keep sliding - stopping costs');
        this.speed = 4.5; // a nudge: the run stays alive
      }
    } else this.stopT = 0;
    // Rings: banked only at speed.
    for (let i = 0; i < 4; i++) {
      const r = this.ringPts[i];
      r.slowCd -= d;
      if (r.taken) continue;
      const ddx = this.x - r.x, ddz = this.z - r.z;
      if (ddx * ddx + ddz * ddz > 9) continue;
      if (this.speed >= BANK_SPEED) {
        r.taken = true; this.taken++;
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'ice slide bank ring' });
        if (this.rings) { _c.setHex(0xffd23f); this.rings.setColorAt(i, _c); }
        this.game.hud.toast('RING BANKED', `+${PAY.petty} dollars - ${this.taken} of 4`);
        this.beep();
        if (this.taken >= 4) { this.finish(true); return; }
      } else if (r.slowCd <= 0) {
        r.slowCd = 2.5;
        this.game.hud.toast('TOO SLOW', `Bank it at ${BANK_SPEED} or faster - keep sliding`);
      }
    }
    const gy = this.ground(this.x, this.z);
    this.slider.position.set(this.x, gy + 0.2, this.z);
    this.slider.rotation.y = this.heading;
    this.slider.rotation.z = -this.steerVis * 0.35;
    this.slider.rotation.x = Math.sin(this.game.time * 5) * 0.02;
    p.position.set(this.x, gy + 1, this.z);
    p.facing = this.heading;
    this.setHud(`ICE SLIDE ${this.taken}/4 - ${Math.ceil(this.runT)}s - ${Math.round(this.speed * 3.6)} km/h${this.stopped ? ' - stopped once' : ' - clean'}`);
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (this.open()) this.game.frameBlips.push(this.blip);
    if (this.vendor && near) { try { this.vendor.update(dt); } catch { /* vendor optional */ } }
    const p = this.game.player;
    if (!this.running) {
      if (this.open() && p && !p.vehicle && !(this.game as any).dead && (p.position.x - CX) ** 2 + (p.position.z - (CZ - 19)) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'ice-slide-start', x: CX, y: 1, z: CZ - 19, r: 6, priority: 3,
          label: `Slide the ice - ${PAY.petty} dollars entry, bank 4 rings`,
          act: () => this.start(),
        });
        this.setHud('ICE SLIDE 10:00-17:00 - W slides, A/D bank at speed, never stop');
      } else this.setHud('');
      return;
    }
    if (!p || p.vehicle || (this.game as any).dead) { this.stop(); return; }
    this.stepRun(Math.min(dt, 0.05));
  }

  debug() {
    return { active: this.running, visible: this.group.visible, rings: this.taken, speed: Math.round(this.speed), stopped: this.stopped, open: this.open(), runT: Math.max(0, Math.ceil(this.runT)) };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.running = false;
    this.rings?.dispose(); this.rings = null;
    this.poles?.dispose(); this.poles = null;
    this.startRing?.remove(); this.startRing = null;
    if (this.vendor) { this.group.remove(this.vendor.object); this.vendor = null; }
    while (this.group.children.length) this.group.remove(this.group.children[0]);
    this.game.gfx.scene.remove(this.group);
    for (const g of this.sliderGeos) g.dispose();
    this.sliderGeos.length = 0;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).iceSlideRun;
  }
}
