import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// West Ridge at (-1700, -1000): a gentle west slope, ground about 103 m.
// The station sits 12 m east of the ridge track (the Show spot looks at it).
// The fun is a signal that only answers in sunlight: the far mirror flashes
// back only when the sun angle lines up with the station-to-mirror line, so
// you wave a flag, wait for the answer flash, and relay four flags in order.
// A wave in shadow answers nothing (-10 s); a wave at the wrong flag (-10 s).
const CX = -1700, CZ = -1000;
const SX = CX + 12, SZ = CZ; // station
const FX = CX + 30, FZ = CZ + 24; // far mirror, south-east of the station
const NEAR = 300;
const OPEN_H = 10, CLOSE_H = 16;
const DURATION = 300; // 5 minutes
const GOAL = 4;
const ANSWER_WAIT = 1.4; // seconds from wave to the answer flash
const PENALTY = 10; // seconds
const FLASH_T = 1.6; // seconds the far mirror glows after answering
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _cGold = new THREE.Color(0xffd23f);
const _cCyan = new THREE.Color(0x35e0ff);
const _cOrange = new THREE.Color(0xff8a2a);
const _cGreen = new THREE.Color(0x3cdc5a);
const FLAG_COLORS = [0xffd23f, 0x35e0ff, 0xff8a2a, 0x3cdc5a];

interface RelayFlag { x: number; y: number; z: number; ring: InstHandle; done: boolean; }

export class WestRidgeSignalRelay implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private flags: RelayFlag[] = [];
  private flagBatch!: InstBatch;
  private beam!: InstHandle;
  private mirror!: THREE.Mesh;
  private mirrorMat = mats.unique({ color: 0xdfe8f0, roughness: 0.12, metalness: 0.9, emissive: 0x000000 });
  private localMat = mats.unique({ color: 0xdfe8f0, roughness: 0.12, metalness: 0.9, emissive: 0xffd23f, emissiveIntensity: 0.15 });
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: SX, z: SZ, color: '#ffd23f', size: 9 };
  private active = false;
  private disposed = false;
  private gy = 103;
  private timeLeft = 0;
  private next = 0; // next flag in order
  private waiting = false; // waved, waiting for the answer flash
  private waitT = 0;
  private flashT = 0;
  private sunOk = false;
  private sunAcc = 0;
  private lastSunAlign = 0;

  constructor(private game: Game) {
    (game as any).westRidgeSignalRelay = this;
    this.group.name = 'west-ridge-signal-relay';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.gy = this.yAt(CX, CZ);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private yAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 103;
  }

  private build() {
    // Station dressing: gantry, crates and a SIGNAL neon, 12 m off the track.
    props.add(this.group, 'gantry', { x: SX, y: this.gy, z: SZ, rotY: Math.PI / 2, text: 'SIGNAL', color: 0xffd23f });
    props.add(this.group, 'crates', { x: SX - 3.4, y: this.gy, z: SZ + 4.4, rotY: 0.4 });
    props.add(this.group, 'neon', { x: SX, y: this.gy + 4.2, z: SZ - 3.2, rotY: Math.PI / 2, text: 'SIGNAL', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: SX + 2.4, y: this.gy, z: SZ - 4.2 });
    props.add(this.group, 'bench', { x: SX - 4.6, y: this.gy, z: SZ - 2.2, rotY: Math.PI / 2 });

    // Four flag poles, one merged mesh (dark steel), plus the flag batch.
    const poleParts: THREE.BufferGeometry[] = [];
    const offsets: [number, number][] = [[6.5, 4.5], [10.5, -1.5], [4.5, -8], [-3.5, 6.5]];
    for (const [ox, oz] of offsets) {
      const x = SX + ox, z = SZ + oz, y = this.yAt(x, z);
      const g = new THREE.BoxGeometry(0.16, 3.1, 0.16).toNonIndexed();
      g.translate(x, y + 1.55, z);
      poleParts.push(g);
      const ring = inst.add('ring', { x, y: y + 0.12, z, scale: 1.7, color: 0xffd23f, owner: this.group });
      this.flags.push({ x, y, z, ring, done: false });
    }
    const poleGeo = mergeGeometries(poleParts, false);
    poleParts.forEach((g) => g.dispose());
    if (poleGeo) {
      this.myGeos.push(poleGeo);
      const poles = new THREE.Mesh(poleGeo, mats.std({ color: 0x3a4149, roughness: 0.6, metalness: 0.7 }));
      poles.castShadow = false;
      poles.matrixAutoUpdate = false; poles.updateMatrix();
      this.group.add(poles);
    }
    // Flags: one batch of small boxes on top of the poles, coloured per flag.
    this.flagBatch = inst.batch('box', GOAL, { owner: this.group });
    for (let i = 0; i < GOAL; i++) {
      const f = this.flags[i];
      _p.set(f.x + 0.55, f.y + 2.85, f.z);
      _q.setFromAxisAngle(_up, -0.4);
      _s.set(1.1, 0.7, 0.08);
      _m.compose(_p, _q, _s);
      this.flagBatch.setMatrixAt(i, _m);
      this.flagBatch.setColorAt(i, new THREE.Color(FLAG_COLORS[i]));
    }
    this.flagBatch.instanceMatrix.needsUpdate = true;

    // Local mirror on a post at the station (emissive trim, yours to animate).
    const post = new THREE.BoxGeometry(0.22, 2.6, 0.22).toNonIndexed();
    post.translate(SX, this.gy + 1.3, SZ + 1.4);
    const plate = new THREE.BoxGeometry(1.5, 1.1, 0.08).toNonIndexed();
    plate.translate(SX, this.gy + 2.9, SZ + 1.4);
    const merged = mergeGeometries([post, plate], false);
    post.dispose(); plate.dispose();
    if (merged) {
      this.myGeos.push(merged);
      const local = new THREE.Mesh(merged, this.localMat);
      local.castShadow = false;
      local.matrixAutoUpdate = false; local.updateMatrix();
      this.group.add(local);
    }

    // Far mirror: tall post + one reflective plate, its own material for flashes.
    const fy = this.yAt(FX, FZ);
    const fPost = new THREE.CylinderGeometry(0.18, 0.24, 7, 8).toNonIndexed();
    fPost.translate(0, 3.5, 0);
    const fGeo = new THREE.BoxGeometry(2.2, 1.6, 0.1).toNonIndexed();
    fGeo.translate(0, 7.1, 0);
    const farParts = mergeGeometries([fPost, fGeo], false);
    fPost.dispose(); fGeo.dispose();
    if (farParts) {
      this.myGeos.push(farParts);
      this.mirror = new THREE.Mesh(farParts, this.mirrorMat);
      this.mirror.position.set(FX, fy, FZ);
      this.mirror.lookAt(SX, this.gy + 2.9, SZ); // face the station
      this.mirror.castShadow = false;
      this.group.add(this.mirror);
    }
    // Signal beam shown while an answer is in flight.
    this.beam = inst.add('beam', { x: SX, y: this.gy + 2.9, z: SZ + 1.4, sy: 1, color: 0xffd23f, owner: this.group, visible: false });
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.timeLeft = DURATION;
    this.next = 0;
    this.waiting = false;
    this.waitT = 0;
    this.flashT = 0;
    this.sunAcc = 1; // re-check the sun at once
    for (const f of this.flags) { f.done = false; f.ring.setColor(0xffd23f); f.ring.setVisible(true); }
    this.game.hud.toast('SIGNAL RELAY', `Wave ${GOAL} flags in order - only in sunlight`);
    this.game.bus.emit('mission', { kind: 'start', id: 'west-ridge-signal-relay', text: 'Relay 4 answers before the sun moves on' });
  }

  stop(win = false) {
    if (!this.active) return;
    this.active = false;
    this.waiting = false;
    this.flashT = 0;
    this.beam.setVisible(false);
    this.mirrorMat.emissiveIntensity = 0;
    this.localMat.emissiveIntensity = 0.15;
    this.setHud('');
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'west ridge signal relay' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'west-ridge-signal-relay' });
      this.game.hud.toast('RELAY COMPLETE', `+${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'west-ridge-signal-relay' });
      this.game.hud.toast('RELAY FAILED', `${this.next} of ${GOAL} answers relayed`);
    }
  }

  private checkSun() {
    // 1 Hz, only during a relay. The mirror answers when the sun is up, not
    // blocked by cloud, and its horizontal direction lines up with the
    // station -> far-mirror line (a rising sun lines up better than a set one).
    const sun = this.game.gfx?.sunDir;
    if (!sun) { this.sunOk = false; this.lastSunAlign = 0; return; }
    const overcast = (this.game.gfx as any).wx?.overcast ?? 0;
    const raining = (this.game as any).weather?.raining === true;
    const horizLen = Math.hypot(sun.x, sun.z) || 1;
    const dx = FX - SX, dz = FZ - SZ;
    const dLen = Math.hypot(dx, dz) || 1;
    const align = (sun.x / horizLen) * (dx / dLen) + (sun.z / horizLen) * (dz / dLen);
    this.lastSunAlign = align;
    this.sunOk = sun.y > 0.12 && align > 0.55 && overcast < 0.6 && !raining;
  }

  private wave(i: number) {
    if (!this.active || this.waiting) return;
    const f = this.flags[i];
    if (!f) return;
    if (i !== this.next) {
      this.timeLeft -= PENALTY;
      f.ring.setColor(0xff5544);
      this.game.hud.toast('OUT OF ORDER', `Flag ${i + 1} answers nothing - wave flag ${this.next + 1} first - ${PENALTY} seconds lost`);
      if (this.timeLeft <= 0) this.stop(false);
      return;
    }
    if (!this.sunOk) {
      this.timeLeft -= PENALTY;
      f.ring.setColor(0x888888);
      this.game.hud.toast('IN SHADOW', 'No answer - the sun is not lined up yet - ' + PENALTY + ' seconds lost');
      if (this.timeLeft <= 0) this.stop(false);
      return;
    }
    this.waiting = true;
    this.waitT = ANSWER_WAIT;
    this.beam.setVisible(true);
    f.ring.setColor(0x35e0ff);
    this.localMat.emissiveIntensity = 1.2;
    this.game.hud.toast(`WAVE ${i + 1} SENT`, 'Wait for the far mirror to flash back');
    (this.game as any).audio?.play?.('/assets/audio/kenney-digital-audio/laser1.ogg', { volume: 0.4, position: new THREE.Vector3(SX, this.gy + 2, SZ) });
  }

  private answer() {
    this.waiting = false;
    this.beam.setVisible(false);
    this.flashT = FLASH_T;
    const f = this.flags[this.next];
    if (f) { f.done = true; f.ring.setColor(0x3cdc5a); }
    this.next++;
    this.localMat.emissiveIntensity = 0.15;
    this.game.hud.toast('ANSWER FLASH', `${this.next} of ${GOAL} - ${this.next < GOAL ? 'wave flag ' + (this.next + 1) : 'relay complete'}`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-digital-audio/highUp.ogg', { volume: 0.4, position: new THREE.Vector3(FX, this.yAt(FX, FZ) + 7, FZ) });
    if (this.next >= GOAL) this.stop(true);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const h = this.game.gfx.timeOfDay;
    const open = h >= OPEN_H && h < CLOSE_H;
    if (open || this.active) this.game.frameBlips.push(this.blip);
    const p = this.game.player?.position;
    if (!p || this.game.dead) { this.setHud(this.active ? 'SIGNAL RELAY - player down' : ''); return; }

    // Answer flash decay (cheap, only while glowing).
    if (this.flashT > 0) {
      this.flashT -= d;
      const k = Math.max(0, this.flashT / FLASH_T);
      this.mirrorMat.emissive.setHex(0xffd23f);
      this.mirrorMat.emissiveIntensity = 2.2 * k;
      if (this.flashT <= 0) this.mirrorMat.emissiveIntensity = 0;
    }

    if (!this.active) {
      const atStation = !this.game.player?.vehicle && Math.hypot(p.x - SX, p.z - SZ) < 6;
      this.setHud(atStation && open ? 'Signal relay open - tap to start' : atStation ? `Signal relay ${OPEN_H}:00-${CLOSE_H}:00` : '');
      if (atStation && open) {
        (this.game as any).interact?.offer({
          id: 'west-ridge-signal-relay-start', x: SX, y: this.gy + 1, z: SZ, r: 6, priority: 3,
          label: `Start the signal relay - ${GOAL} answers for ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(false); return; }

    // Sun check 1 Hz, only in a relay.
    this.sunAcc += d;
    if (this.sunAcc >= 1) { this.sunAcc = 0; this.checkSun(); }

    if (this.waiting) {
      this.waitT -= d;
      if (this.waitT <= 0) this.answer();
      this.setHud(`SIGNAL ${this.next}/${GOAL} - ${Math.ceil(this.timeLeft)}s - WAIT FOR ANSWER`);
      return;
    }

    // Pulse the next flag's ring; mark wrong-flag rings back to gold.
    const cur = this.flags[this.next];
    if (cur && !cur.done) {
      cur.ring.set(cur.x, cur.y + 0.12, cur.z, 1.7 + Math.sin(this.game.time * 5) * 0.25);
      if (this.game.time % 2 < 1) cur.ring.setColor(0xffd23f);
    }
    this.setHud(`SIGNAL ${this.next}/${GOAL} - ${Math.ceil(this.timeLeft)}s - ${this.sunOk ? 'WAVE FLAG ' + (this.next + 1) : 'SUN NOT LINED UP - WAIT'}`);
    if (this.game.player?.vehicle) return;
    for (let i = 0; i < this.flags.length; i++) {
      const f = this.flags[i];
      if (Math.hypot(p.x - f.x, p.z - f.z) < 3.5) {
        (this.game as any).interact?.offer({
          id: 'west-ridge-signal-relay-wave', x: f.x, y: f.y + 1, z: f.z, r: 3.5, priority: 4,
          label: i === this.next ? `Wave flag ${i + 1} - wait for the answer` : `Wave flag ${i + 1} (wrong order - costs ${PENALTY} s)`,
          act: () => this.wave(i),
        });
        break;
      }
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    const h = this.game.gfx.timeOfDay;
    return {
      active: this.active, visible: this.group.visible, busy: this.active,
      next: this.next, waiting: this.waiting, flashT: this.flashT,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)), sunOk: this.sunOk, sunAlign: this.lastSunAlign,
      open: h >= OPEN_H && h < CLOSE_H, gy: this.gy, flags: this.flags.length,
      hasPlayer: !!this.game.player, hasHud: !!this.game.hud, hasWeather: !!(this.game as any).weather, hasGfx: !!this.game.gfx,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.waiting = false;
    this.flagBatch?.dispose();
    this.beam?.remove();
    for (const f of this.flags) f.ring.remove();
    this.flags.length = 0;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.mirrorMat.dispose();
    this.localMat.dispose();
    delete (this.game as any).westRidgeSignalRelay;
  }
}
