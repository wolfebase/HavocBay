import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

// clearing: 48
const CX = -600, CZ = -1710, GY = 53.2, NEAR = 300;
const DURATION = 240, HOLD = 1.2, PUSH_R = 3.4;

interface Log {
  x: number; z: number; y: number; rot: number;
  hx: number; hz: number; hy: number; hrot: number;
  state: 'jam' | 'free' | 'wobble'; t: number; delay: number; moved: boolean;
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);

export class RiverLogJamBreak implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private logs: Log[] = [];
  private batch: InstBatch | null = null;
  private handles: InstHandle[] = [];
  private keystone = 0;
  private ring: InstHandle | null = null;
  private blip = { x: CX, z: CZ, color: '#ffcf4d', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private running = false;
  private jamState: 'jammed' | 'freeing' | 'resetting' = 'jammed';
  private timeLeft = 0;
  private cleared = 0;
  private rejams = 0;
  private checkAcc = 0;
  private nearest = -1;
  private lockT = 0;
  private resetT = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).riverLogJamBreak = this;
    this.group.name = 'river-log-jam-break';
    this.game.gfx.scene.add(this.group);
    this.buildChannel();
    this.buildProps();
    this.buildLogs();
    this.buildJam();
    this.ring = inst.add('ring', { x: CX, y: GY + 0.15, z: CZ, scale: 2.6, color: 0xffcf4d, owner: this.group, visible: false });
    for (let i = 0; i < 6; i++) {
      const h = inst.add('disc', { x: CX - 24 + i * 9, y: GY + 0.2, z: CZ + ((i % 3) - 1) * 2.4, scale: 0.7, color: 0xdff6ff, owner: this.group, visible: false });
      this.handles.push(h);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 17; }

  private buildChannel() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (hex: number, w: number, hgt: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, hgt, d).toNonIndexed();
      const n = g.attributes.position.count;
      const col = new Float32Array(n * 3);
      const c = new THREE.Color(hex);
      for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.translate(x, y, z);
      parts.push(g);
    };
    add(0x2e6f8e, 60, 0.3, 8.6, CX, GY + 0.12, CZ);            // water
    add(0x4d7a6b, 60, 0.5, 1.6, CX, GY + 0.28, CZ - 4.8);      // north bank grass edge
    add(0x4d7a6b, 60, 0.5, 1.6, CX, GY + 0.28, CZ + 4.8);
    add(0x8a7a5c, 60, 0.4, 1.2, CX, GY + 0.22, CZ - 5.7);      // gravel aprons
    add(0x8a7a5c, 60, 0.4, 1.2, CX, GY + 0.22, CZ + 5.7);
    add(0x6b5a40, 56, 0.35, 6.4, CX, GY - 0.1, CZ);           // bed under the water
    add(0x7a6a4a, 4, 0.6, 14, CX - 29, GY + 0.3, CZ);          // head / tail banks
    add(0x7a6a4a, 4, 0.6, 14, CX + 29, GY + 0.3, CZ);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildProps() {
    props.add(this.group, 'gantry', { x: CX, y: GY, z: CZ - 11, rotY: 0, text: 'LOG JAM BREAK', color: 0xffb52e });
    props.add(this.group, 'stall', { x: CX - 10, y: GY, z: CZ + 9.5, rotY: Math.PI, text: 'CREW STALL', color: 0x2f8f5b });
    props.add(this.group, 'lamp', { x: CX + 11, y: GY, z: CZ - 10, color: 0xffd27a });
    props.add(this.group, 'floodlight', { x: CX + 13, y: GY, z: CZ + 10, rotY: -Math.PI / 2, color: 0xbfd9ff });
    props.add(this.group, 'crates', { x: CX - 13, y: GY, z: CZ - 8, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: CX + 12, y: GY, z: CZ + 7, rotY: 0.4, color: 0xc0392b });
  }

  private buildLogs() {
    if (!inst.hasKind('river-log')) {
      const g = new THREE.CylinderGeometry(0.55, 0.62, 9.5, 12);
      g.rotateX(Math.PI / 2);
      inst.defineKind('river-log', g, mats.std({ color: 0x7a5230, roughness: 0.9 }));
    }
    this.batch = inst.batch('river-log', 4, { owner: this.group, color: new THREE.Color(0xffffff) });
  }

  private buildJam() {
    const slots = [
      { x: -1.3, z: -1.7, y: GY + 0.42, rot: 0.16 },
      { x: 1.3, z: 1.7, y: GY + 0.42, rot: -0.13 },
      { x: -0.8, z: -0.35, y: GY + 0.98, rot: 0.34 },
      { x: 0.8, z: 0.4, y: GY + 1.05, rot: -0.3 },
    ];
    this.keystone = (Math.random() * 4) | 0;
    this.logs.length = 0;
    for (let i = 0; i < 4; i++) {
      const s = slots[i];
      const key = i === this.keystone;
      this.logs.push({
        x: s.x + CX, z: s.z + CZ, y: s.y + (key ? 0.22 : 0), rot: s.rot + (key ? 0.08 : 0),
        hx: s.x + CX, hz: s.z + CZ, hy: s.y + (key ? 0.22 : 0), hrot: s.rot + (key ? 0.08 : 0),
        state: 'jam', t: 0, delay: 0, moved: true,
      });
    }
    this.jamState = 'jammed';
    this.lockT = 0;
  }

  start() {
    if (this.running || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('LOG JAM CLOSED', 'Open 09:00 to 17:00'); return; }
    if (!charge(this.game, PAY.petty, 'log jam entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`);
      return;
    }
    this.running = true;
    this.timeLeft = DURATION;
    this.cleared = 0;
    this.rejams = 0;
    this.buildJam();
    this.game.bus.emit('mission', { kind: 'start', id: 'river-log-jam', text: 'Clear 4 jams' });
    this.game.hud.toast('CLEAR THE JAM', 'Push the log the others lean on');
  }

  busy(): boolean { return this.running; }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.jamState = 'jammed';
    this.buildJam();
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'river-log-jam' });
  }

  private pushLog(i: number) {
    if (!this.running || this.jamState !== 'jammed' || this.lockT > 0) return;
    const log = this.logs[i];
    if (!log) return;
    if (i === this.keystone) {
      this.jamState = 'freeing';
      for (let k = 0; k < this.logs.length; k++) {
        const l = this.logs[k];
        l.state = 'free'; l.t = 0; l.delay = k * 0.22; l.moved = true;
      }
      this.game.bus.emit('splash', { position: new THREE.Vector3(CX, GY + 1, CZ), speed: 3 });
      this.game.hud.toast('KEYSTONE!', 'The whole jam runs free');
    } else {
      this.rejams++;
      log.state = 'wobble'; log.t = 0.9; log.moved = true;
      this.lockT = 1.5;
      const took = takeUpTo(this.game, PAY.petty, 'log re-jammed');
      this.game.hud.toast('JAMMED TIGHTER', took > 0 ? `-${took} dollars, wrong log` : 'Wrong log - it wedges tighter');
      this.game.bus.emit('splash', { position: new THREE.Vector3(log.x, GY + 1, log.z), speed: 1.5 });
    }
  }

  private finishJam() {
    this.cleared++;
    if (this.cleared >= 4) {
      const clean = this.rejams === 0;
      const pay = clean ? PAY.score : PAY.job;
      this.game.bus.emit('cash', { amount: pay, reason: clean ? 'flawless log jam' : 'log jam cleared' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'river-log-jam' });
      this.game.hud.toast(clean ? 'FLAWLESS RIVER!' : 'ALL JAMS CLEARED', `+${pay} dollars`);
      this.stop();
      return;
    }
    this.buildJam();
    this.game.hud.toast(`JAM ${this.cleared}/4 CLEARED`, this.rejams ? 'Still wedging - find the keystone' : 'Clean. Next jam waits');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private placeLog(i: number) {
    if (!this.batch) return;
    const l = this.logs[i];
    _e.set(0, l.rot, 0);
    _q.setFromEuler(_e);
    _m.compose(_p.set(l.x, l.y, l.z), _q, _s);
    this.batch.setMatrixAt(i, _m);
    l.moved = false;
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;

    const p = this.game.player.position;
    const open = this.open();
    if (open && !this.running && !this.game.player.vehicle && !this.game.dead &&
      (p.x - CX) ** 2 + (p.z - (CZ - 11)) ** 2 < 64) {
      (this.game as any).interact?.offer({
        id: 'river-log-jam-start', x: CX, y: GY + 1, z: CZ - 11, r: 6, priority: 4,
        label: `Break the log jam - ${PAY.petty} dollars entry`,
        act: () => this.start(),
      });
    }

    // 10 Hz push check: who is the player standing at, and which log gets the ring?
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      this.nearest = -1;
      if (this.running && this.jamState === 'jammed' && !this.game.player.vehicle && !this.game.dead) {
        let best = PUSH_R * PUSH_R;
        for (let i = 0; i < this.logs.length; i++) {
          const l = this.logs[i];
          const dd = (p.x - l.x) ** 2 + (p.z - l.z) ** 2;
          if (dd < best) { best = dd; this.nearest = i; }
        }
      }
      const showRing = this.running && this.jamState === 'jammed' && this.nearest >= 0;
      this.ring?.setVisible(showRing);
      if (showRing) this.ring?.set(this.logs[this.nearest].x, GY + 0.15, this.logs[this.nearest].z, 2.4);
      if (this.ring && this.ring.visible && this.nearest < 0) this.ring.setVisible(false);
    }

    if (this.running) {
      this.timeLeft -= d;
      if (this.lockT > 0) this.lockT -= d;
      if (this.jamState === 'jammed' && this.nearest >= 0 && !this.game.player.vehicle && !this.game.dead) {
        const l = this.logs[this.nearest];
        (this.game as any).interact?.offer({
          id: `river-log-jam-push-${this.nearest}`, x: l.x, y: GY + 1, z: l.z, r: PUSH_R, priority: 7, hold: HOLD,
          label: 'Push the log', act: () => this.pushLog(this.nearest),
        });
      }
      const mins = Math.max(0, Math.ceil(this.timeLeft / 60));
      this.setHud(`JAMS ${this.cleared}/4 - ${mins} min left${this.rejams ? ` - ${this.rejams} re-jam${this.rejams > 1 ? 's' : ''}` : ''}`);
      if (this.timeLeft <= 0) {
        if (this.cleared >= 2) {
          const pay = this.cleared * PAY.petty;
          this.game.bus.emit('cash', { amount: pay, reason: 'log jam partial' });
          this.game.hud.toast('TIME UP', `+${pay} dollars for ${this.cleared} jams`);
        } else this.game.hud.toast('TIME UP', 'No jam cleared');
        this.game.bus.emit('mission', { kind: 'fail', id: 'river-log-jam' });
        this.stop();
      }
    } else {
      this.setHud('');
    }

    // flow dashes, only while near
    for (let i = 0; i < this.handles.length; i++) {
      const h = this.handles[i];
      h.setVisible(near);
      const flow = ((this.game.time * 2.2 + i * 9) % 54) - 27;
      h.set(CX + flow, GY + 0.2, CZ + ((i % 3) - 1) * 2.4, 0.7);
    }

    for (let i = 0; i < this.logs.length; i++) {
      const l = this.logs[i];
      if (l.state === 'free') {
        l.t += d;
        if (l.t > l.delay) {
          const k = Math.min(1, (l.t - l.delay) / 2.4);
          const ease = 1 - (1 - k) * (1 - k);
          l.x = l.hx + ease * 17;
          l.y = l.hy + Math.sin(k * 9) * 0.12 * (1 - k);
          l.rot = l.hrot + ease * 0.7;
          l.moved = true;
        }
        if (l.t - l.delay >= 2.4 && l.state === 'free') {
          l.state = 'jam'; l.moved = false;
          if (this.logs.every((o) => o.state !== 'free')) {
            if (this.running) this.finishJam();
            else this.buildJam();
          }
        }
      } else if (l.state === 'wobble') {
        l.t -= d;
        l.rot = l.hrot + Math.sin(l.t * 14) * 0.12 * Math.max(0, l.t);
        l.moved = true;
        if (l.t <= 0) { l.rot = l.hrot; l.state = 'jam'; l.moved = true; }
      }
      if (l.moved) this.placeLog(i);
    }
    if (this.jamState === 'resetting') {
      this.resetT -= d;
      if (this.resetT <= 0) { this.buildJam(); }
    }
    if (open) this.game.frameBlips.push(this.blip);
  }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      jamState: this.jamState,
      cleared: this.cleared,
      rejams: this.rejams,
      keystone: this.keystone,
      open: this.open(),
      timeLeft: Math.round(this.timeLeft),
    };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.batch?.dispose();
    this.handles.forEach((h) => h.remove());
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).riverLogJamBreak;
  }
}
