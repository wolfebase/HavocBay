import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

// Flock Gather - feed, scatter, re-gather the flock. A letter only sends when the flock
// re-gathers after a scatter: feed a ring, watch the pigeons burst out, then walk round
// calming six of them before the flock drifts off.
const CX = 602, CZ = 118;
const NEAR = 300;
const RUN_TIME = 240;
const SCATTER_TIME = 20;
const NEED_SETTLED = 6;
const PIGEONS = 8;

interface Bird { x: number; z: number; vx: number; vz: number; state: number; ox: number; oz: number; hop: number }

const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3(1, 1, 1);
const _col = new THREE.Color();
const _ringBase = new THREE.Matrix4().makeScale(2, 2, 2);
const _birdBase = new THREE.Matrix4().makeScale(0.35, 0.28, 0.35);

export class FlockGather implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private birds!: InstBatch;
  private grain: THREE.Object3D[] = [];
  private birdsArr: Bird[] = [];
  private ringPos: { x: number; z: number }[] = [
    { x: CX - 7, z: CZ - 7 }, { x: CX + 7, z: CZ - 7 },
    { x: CX - 7, z: CZ + 7 }, { x: CX + 7, z: CZ + 7 },
  ];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private disposed = false;
  private running = false;
  private runT = 0;
  private sends = 0;
  private lost = 0;
  private bonusPaid = false;
  private scattered = false;
  private scatterT = 0;
  private feedCd = 0;

  constructor(private game: Game) {
    (game as any).flockGather = this;
    this.group.name = 'flock-gather';
    this.game.gfx.scene.add(this.group);
    this.build();
    for (let i = 0; i < PIGEONS; i++) {
      const a = (i / PIGEONS) * Math.PI * 2;
      this.birdsArr.push({ x: CX - 7 + Math.cos(a) * 1.2, z: CZ - 7 + Math.sin(a) * 1.2, vx: 0, vz: 0, state: 0, ox: Math.cos(a) * 1.3, oz: Math.sin(a) * 1.3, hop: i * 1.37 });
      _col.setHex([0x9aa0a6, 0x7d838a, 0xb8bcc0, 0x8a6f5a][i % 4]);
      this.birds.setColorAt(i, _col);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    props.add(this.group, 'stall', { x: CX - 8, z: CZ - 9, rotY: 0.7, text: 'FLOCK POST', color: 0xd8a53a });
    props.add(this.group, 'lamp', { x: CX + 8, z: CZ + 6, color: 0xffd23f });
    props.add(this.group, 'floodlight', { x: CX - 9, z: CZ + 8, rotY: 0.5, color: 0xffe9a8 });
    props.add(this.group, 'crates', { x: CX + 11, z: CZ - 10, rotY: -0.3, color: 0xb07a3a });
    props.add(this.group, 'barrels', { x: CX - 12, z: CZ + 2, rotY: 0.4, color: 0x3a7ab0 });
    props.add(this.group, 'bench', { x: CX + 2, z: CZ + 12, rotY: Math.PI, color: 0x8a5a3a });
    props.add(this.group, 'cart', { x: CX - 11, z: CZ - 3, rotY: 0.9, color: 0xd8a53a });
    // Feed trays under each ring, merged into one mesh.
    const parts: THREE.BufferGeometry[] = [];
    for (const r of this.ringPos) {
      const tray = new THREE.CylinderGeometry(1.1, 0.9, 0.25, 12).toNonIndexed();
      tray.translate(r.x, 0.12, r.z);
      parts.push(tray);
      const post = new THREE.BoxGeometry(0.14, 0.7, 0.14).toNonIndexed();
      post.translate(r.x + 1.2, 0.35, r.z + 1.2);
      parts.push(post);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x9a8a70, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.rings = inst.batch('ring', 4, { owner: this.group, base: _ringBase, color: 0xffd23f });
    this.birds = inst.batch('sphere', PIGEONS, { owner: this.group, base: _birdBase });
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(this.ringPos[i].x, 0.05, this.ringPos[i].z);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _col.setHex(0xffd23f));
    }
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 18; }

  busy(): boolean { return this.running; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string) {
    (this.game as any).audio?.play(path, { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
  }

  start() { this.startRun(); }

  private startRun() {
    if (this.running) return;
    if (!this.isOpen()) { this.game.hud.toast('FLOCK POST CLOSED', 'Open 09:00 to 18:00'); return; }
    if (!charge(this.game, PAY.petty, 'flock gather entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return;
    }
    this.running = true; this.runT = RUN_TIME; this.sends = 0; this.lost = 0;
    this.bonusPaid = false; this.scattered = false; this.scatterT = 0; this.feedCd = 0;
    this.resetFlock(0);
    this.game.bus.emit('mission', { kind: 'start', id: 'flock-gather', text: 'Feed the flock, then re-gather it' });
    this.game.hud.toast('FLOCK GATHER', `Feed a ring, re-gather ${NEED_SETTLED} pigeons to send a letter`);
  }

  stop() {
    if (!this.running) return;
    this.running = false; this.scattered = false;
    this.setHud('');
    this.resetFlock(0);
  }

  private resetFlock(ring: number) {
    const r = this.ringPos[ring % 4];
    for (let i = 0; i < this.birdsArr.length; i++) {
      const b = this.birdsArr[i];
      b.x = r.x + b.ox; b.z = r.z + b.oz; b.vx = 0; b.vz = 0; b.state = 0;
    }
  }

  private feedRing(idx: number) {
    if (!this.running || this.scattered || this.feedCd > 0) return;
    this.feedCd = 1;
    this.scattered = true; this.scatterT = SCATTER_TIME;
    const r = this.ringPos[idx];
    for (const b of this.birdsArr) {
      const a = Math.atan2(b.z - r.z, b.x - r.x) + (Math.random() - 0.5) * 0.9;
      const sp = 6 + Math.random() * 3;
      b.vx = Math.cos(a) * sp; b.vz = Math.sin(a) * sp; b.state = 1;
    }
    this.rings.setColorAt(idx, _col.setHex(0x3cdc5a));
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
    this.game.hud.toast('FED!', 'The flock scatters - walk round and calm them');
  }

  private sendLetter() {
    this.sends++;
    this.scattered = false;
    // Re-gather at the ring nearest the player.
    const p = this.game.player.position;
    let best = 0, bd = Infinity;
    for (let i = 0; i < 4; i++) {
      const d = (this.ringPos[i].x - p.x) ** 2 + (this.ringPos[i].z - p.z) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    this.resetFlock(best);
    this.rings.setColorAt(best, _col.setHex(0xffd23f));
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'flock letter sent' });
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg');
    if (this.sends >= 4 && !this.bonusPaid) {
      this.bonusPaid = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'flock four letters' });
      if (this.lost === 0) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'flock no losses' });
        this.game.hud.toast('FOUR LETTERS, NONE LOST!', `+${PAY.job + PAY.score} dollars`);
      } else {
        this.game.hud.toast('FOUR LETTERS SENT', `+${PAY.job} dollars`);
      }
    } else {
      this.game.hud.toast('LETTER SENT', `+${PAY.petty} dollars - ${this.sends}/4 sends`);
    }
  }

  private flockDriftedOff() {
    this.lost++; this.scattered = false;
    const took = takeUpTo(this.game, PAY.petty, 'flock drifted off');
    this.game.hud.toast('FLOCK DRIFTED OFF!', took > 0 ? `-${took} dollars` : 'No cash to take');
    this.resetFlock(0);
  }

  private finish() {
    const ok = this.sends >= 1;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'flock-gather' });
    this.game.hud.toast(ok ? 'FLOCK GATHER DONE' : 'FLOCK GATHER ENDED', `${this.sends} letters sent, ${this.lost} lost`);
    this.stop();
  }

  private stepBirds(dt: number) {
    const p = this.game.player.position;
    let settled = 0;
    for (const b of this.birdsArr) {
      if (b.state === 1) { // fleeing burst
        b.x += b.vx * dt; b.z += b.vz * dt;
        b.vx *= Math.max(0, 1 - dt * 2.2); b.vz *= Math.max(0, 1 - dt * 2.2);
        if (Math.hypot(b.vx, b.vz) < 0.8) b.state = 2;
      } else if (b.state === 2) { // scattered: drift slowly outward, calm when player is close
        const dx = b.x - CX, dz = b.z - CZ, d = Math.hypot(dx, dz) || 1;
        if (d < 22) { b.x += (dx / d) * 0.45 * dt; b.z += (dz / d) * 0.45 * dt; }
        if (this.running && Math.hypot(p.x - b.x, p.z - b.z) < 3.5) b.state = 3;
      } else if (b.state === 3) { settled++; }
      else { // gathered: peck around the home ring
        const home = this.birdsArr.indexOf(b) % 4;
        const r = this.ringPos[home];
        const tx = r.x + b.ox, tz = r.z + b.oz;
        const dx = tx - b.x, dz = tz - b.z, d = Math.hypot(dx, dz);
        if (d > 0.3) { b.x += (dx / d) * 0.7 * dt; b.z += (dz / d) * 0.7 * dt; }
      }
    }
    if (this.scattered && settled >= NEED_SETTLED) this.sendLetter();
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    if (this.feedCd > 0) this.feedCd -= d;

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;

    if (this.running) {
      this.runT -= d;
      if (this.runT <= 0) { this.finish(); return; }
      if (this.scattered) {
        this.scatterT -= d;
        if (this.scatterT <= 0) this.flockDriftedOff();
      }
      this.game.frameBlips.push(this.blip);
      if (interact && onFoot && !this.scattered) {
        for (let i = 0; i < 4; i++) {
          const r = this.ringPos[i];
          if ((p.x - r.x) ** 2 + (p.z - r.z) ** 2 < 16) {
            interact.offer({ id: `flock-feed-${i}`, x: r.x, y: 1, z: r.z, r: 4, priority: 4, hold: 1,
              label: 'Feed the flock', act: () => this.feedRing(i) });
          }
        }
      }
      const mm = Math.floor(Math.max(0, this.runT) / 60), ss = Math.floor(Math.max(0, this.runT) % 60);
      let settled = 0;
      for (const b of this.birdsArr) if (b.state === 3) settled++;
      this.setHud(this.scattered
        ? `CALM ${settled}/${NEED_SETTLED} PIGEONS - ${Math.ceil(this.scatterT)}s before they drift off`
        : `FLOCK ${this.sends}/4 SENDS - feed a ring - ${mm}:${String(ss).padStart(2, '0')} left`);
    } else {
      this.setHud('');
      if (interact && onFoot && this.isOpen() && (p.x - (CX - 8)) ** 2 + (p.z - (CZ - 9)) ** 2 < 36) {
        interact.offer({ id: 'flock-entry', x: CX - 8, y: 1, z: CZ - 9, r: 6, priority: 3,
          label: `Flock Gather - ${PAY.petty} dollars entry`, act: () => this.startRun() });
      }
    }

    this.stepBirds(d);
    // Write bird matrices (only when near; hop bob from game.time).
    for (let i = 0; i < this.birdsArr.length; i++) {
      const b = this.birdsArr[i];
      const y = 0.35 + (b.state === 0 ? Math.abs(Math.sin(this.game.time * 3 + b.hop)) * 0.06 : 0);
      _q.setFromAxisAngle(_v.set(0, 1, 0), b.hop);
      _m.compose(_v.set(b.x, y, b.z), _q, _s);
      this.birds.setMatrixAt(i, _m);
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, sends: this.sends, lost: this.lost, scattered: this.scattered, open: this.isOpen() };
  }

  dispose() {
    this.disposed = true;
    this.setHud('');
    this.rings?.dispose();
    this.birds?.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).flockGather;
  }
}
