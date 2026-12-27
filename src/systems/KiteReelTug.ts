import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

// Kite Reel Tug: the kite has ideas. Wind drags you downwind (+x) toward the
// next pole; reeling in (A) steadies you but shortens the line and loses pull,
// letting out (D) restores pull but builds tension until the kite yanks you.
// Let the kite do the walking, reel only before the yank. W/S walks as usual.
const CX = 658, CZ = 379;
const NEAR = 300;
const STALL_X = 642, STALL_Z = 379;
const POLES: readonly (readonly [number, number])[] = [[674, 379], [694, 379], [714, 379], [734, 379]];
const RUN_TIME = 240;
const LINE_MIN = 18, LINE_MAX = 70;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class KiteReelTug implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private kite = new THREE.Group();
  private kiteBody: THREE.Mesh | null = null;
  private kiteMat = mats.unique({ color: 0xff5a2a, roughness: 0.55, side: THREE.DoubleSide });
  private lineGeo = new THREE.BufferGeometry();
  private linePos = new Float32Array(6);
  private line: THREE.Line;
  private rings!: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: STALL_X, z: STALL_Z, color: '#ff8a3c', size: 8 };
  private running = false;
  private timeLeft = 0;
  private lineLen = 45;
  private tension = 0;
  private yankWarnT = 0;
  private yanked = false;
  private nextPole = 0;
  private banked = 0;
  private gust = 1;
  private idlePhase = 0;
  private disposed = false;
  private reelTap = 0; // phone tap reel, decays

  constructor(private game: Game) {
    (game as any).kiteReelTug = this;
    this.group.name = 'kite-reel-tug';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.build();
    this.lineGeo.setAttribute('position', new THREE.BufferAttribute(this.linePos, 3));
    this.line = new THREE.Line(this.lineGeo, mats.basic({ color: 0xffffff }));
    this.line.frustumCulled = false;
    this.group.add(this.line);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'kite-reel', name: 'KITE REEL', glyph: 'K', bg: '#d3542a',
      rows: () => [{ t: 'Kite Reel Tug', s: this.running ? `${this.nextPole}/4 poles - ${Math.ceil(this.timeLeft)}s` : 'Open 11:00-17:00', c: '#ffd23f' },
        { t: 'Start a run', s: `${PAY.petty} dollars entry`, act: () => this.start() }],
    });
  }

  private build() {
    props.add(this.group, 'stall', { x: STALL_X, z: STALL_Z, rotY: Math.PI / 2, text: 'KITE REEL\nTUGS', color: 0xd3542a });
    props.add(this.group, 'lamp', { x: CX - 12, z: CZ - 14 });
    props.add(this.group, 'lamp', { x: CX + 14, z: CZ + 15 });
    props.add(this.group, 'floodlight', { x: CX - 10, z: CZ + 14, rotY: 0.6 });
    props.add(this.group, 'gantry', { x: CX, z: CZ - 12, text: 'KITE REEL TUG', color: 0xff8a3c });
    props.add(this.group, 'crates', { x: STALL_X - 5, z: STALL_Z + 4, rotY: 0.4 });
    props.add(this.group, 'barrels', { x: STALL_X - 4, z: STALL_Z - 4, rotY: -0.3 });

    // Poles: one merged mesh (pole + crossarm + flag), rings in one inst batch.
    const parts: THREE.BufferGeometry[] = [];
    for (const [x, z] of POLES) {
      const p = new THREE.CylinderGeometry(0.14, 0.18, 5.2, 8).toNonIndexed(); p.translate(x, 2.6, z); parts.push(p);
      const arm = new THREE.BoxGeometry(2.4, 0.14, 0.14).toNonIndexed(); arm.translate(x, 4.9, z); parts.push(arm);
      const flag = new THREE.BoxGeometry(1.1, 0.7, 0.05).toNonIndexed(); flag.translate(x + 0.55, 4.5, z); parts.push(flag);
      const foot = new THREE.CylinderGeometry(0.55, 0.7, 0.25, 8).toNonIndexed(); foot.translate(x, 0.12, z); parts.push(foot);
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ color: 0x5a6470, roughness: 0.6, metalness: 0.5 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.rings = inst.batch('ring', POLES.length, { owner: this.group, base: new THREE.Matrix4().makeScale(3.4, 3.4, 3.4) });
    this.refreshRings();

    // Diamond kite: two crossed diamond sails, spine, tail bows.
    const kparts: THREE.BufferGeometry[] = [];
    const sail1 = new THREE.PlaneGeometry(2.6, 3.4).toNonIndexed(); sail1.rotateX(-Math.PI / 2); sail1.rotateZ(Math.PI / 4); sail1.scale(1, 1, 1.35); kparts.push(sail1);
    const sail2 = new THREE.PlaneGeometry(2.6, 3.4).toNonIndexed(); sail2.rotateX(-Math.PI / 2); sail2.rotateZ(-Math.PI / 4); sail2.scale(1, 1, 1.35); kparts.push(sail2);
    const spine = new THREE.CylinderGeometry(0.04, 0.04, 3.6, 6).toNonIndexed(); kparts.push(spine);
    const kgeo = mergeGeometries(kparts, false);
    kparts.forEach((g) => g.dispose());
    if (kgeo) {
      this.kiteBody = new THREE.Mesh(kgeo, this.kiteMat);
      this.kiteBody.castShadow = false;
      this.kite.add(this.kiteBody);
    }
    const tail = new THREE.Group();
    for (let i = 0; i < 5; i++) {
      const bow = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.05, 0.55), mats.basic({ color: i % 2 ? 0x35e0ff : 0xffd23f }));
      bow.position.set(0, -1.6 - i * 0.55, 0); bow.rotation.y = i * 0.7;
      tail.add(bow);
    }
    this.kite.add(tail);
    this.kite.userData.noBatch = true;
    this.group.add(this.kite);
  }

  private refreshRings() {
    for (let i = 0; i < POLES.length; i++) {
      _m.makeTranslation(POLES[i][0], 0.06, POLES[i][1]);
      this.rings.setMatrixAt(i, _m);
      _c.setHex(i < this.nextPole ? 0x3cdc5a : i === this.nextPole ? 0xffd23f : 0xff8a3c);
      this.rings.setColorAt(i, _c);
    }
  }

  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 17; }

  start() {
    if (this.running || this.disposed) return;
    if (!this.isOpen()) { this.game.hud.toast('KITE FIELD CLOSED', 'Open 11:00 to 17:00'); return; }
    if (this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'kite reel entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.running = true; this.timeLeft = RUN_TIME; this.lineLen = 45; this.tension = 0;
    this.yankWarnT = 0; this.yanked = false; this.nextPole = 0; this.banked = 0; this.reelTap = 0;
    this.refreshRings();
    this.game.bus.emit('mission', { kind: 'start', id: 'kite-reel-tug', text: 'Let the kite drag you to the poles' });
    this.game.hud.toast('KITE LAUNCHED', 'Let it pull - reel in before the yank');
    this.setHud(`KITE 1/4 - ${Math.ceil(this.timeLeft)}s`);
  }

  stop(finished: boolean) {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    if (finished) this.game.bus.emit('mission', { kind: 'pass', id: 'kite-reel-tug' });
    else this.game.bus.emit('mission', { kind: 'abandon', id: 'kite-reel-tug' });
  }

  busy() { return this.running; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string, vol = 0.5) {
    (this.game as any).audio?.play(path, { volume: vol, position: this.game.player.position });
  }

  fixedUpdate(dt: number) {
    if (!this.running || this.game.player.vehicle || this.game.dead) return;
    const pull = this.pullNow();
    // Drag the player downwind (+x). Systems run before Player.fixedUpdate,
    // which blends velocity toward the walk wish, so add the pull now.
    const pv = this.game.player.velocity;
    pv.x += pull * 55 * dt * (1 - Math.max(0, pv.x) / 9);
    pv.z += pull * 3 * dt * Math.sin(this.game.time * 0.7); // small crosswind wander
  }

  private pullNow(): number {
    const wind = Math.max(0.35, 0.75 + 0.45 * Math.sin(this.game.time * 0.45) + 0.2 * Math.sin(this.game.time * 1.3));
    return THREE.MathUtils.clamp(((this.lineLen - 26) / 44) * wind, 0, 1.25);
  }

  private yank() {
    this.yanked = true;
    this.tension = 0; this.yankWarnT = 0;
    this.lineLen = Math.max(LINE_MIN, this.lineLen - 22);
    const taken = Math.min(PAY.petty, Math.max(0, Math.floor(this.game.player.cash)));
    if (taken > 0) this.game.bus.emit('cash', { amount: -taken, reason: 'kite yank' });
    this.game.player.velocity.x -= 3.5; this.game.player.velocity.z += 2.5;
    this.game.hud.toast('YANKED OFF COURSE', `-${PAY.petty} dollars - reel in sooner`);
    this.sound('/assets/audio/kenney-interface-sounds/back_001.ogg', 0.6);
  }

  private capturePole() {
    this.nextPole++;
    this.banked += PAY.petty;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'kite pole' });
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.55);
    this.refreshRings();
    if (this.nextPole >= POLES.length) {
      if (!this.yanked) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'kite clean run' });
        this.game.hud.toast('CLEAN RUN', `All 4 poles - bonus ${PAY.score} dollars`);
      } else {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'kite all poles' });
        this.game.hud.toast('ALL 4 POLES', `+${PAY.job} dollars`);
      }
      this.stop(true);
      return;
    }
    this.game.hud.toast(`POLE ${this.nextPole}/4`, `+${PAY.petty} dollars - next pole downwind`);
    this.setHud(`KITE ${this.nextPole + 1}/4 - ${Math.ceil(this.timeLeft)}s`);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const hour = this.game.gfx.timeOfDay;
    this.gust = Math.max(0.35, 0.75 + 0.45 * Math.sin(this.game.time * 0.45) + 0.2 * Math.sin(this.game.time * 1.3));

    // Idle kite dances over the stall so the place reads alive from the Show spot.
    this.idlePhase += d;
    const p = this.game.player.position;

    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.game.hud.toast('TIME UP', `Banked ${this.banked} dollars`); this.stop(false); }
      else {
        // A reels in, D lets out; phone taps nudge the same line.
        const reel = this.game.input.axis('KeyA', 'KeyD'); // -1 reel in, +1 let out
        if (this.reelTap > 0) this.reelTap = Math.max(0, this.reelTap - d * 1.4);
        else if (this.reelTap < 0) this.reelTap = Math.min(0, this.reelTap + d * 1.4);
        this.lineLen = THREE.MathUtils.clamp(this.lineLen + (-reel * 16 + this.reelTap * 14) * d, LINE_MIN, LINE_MAX);
        const pull = this.pullNow();
        this.tension += (pull * 1.5 - (reel < 0 || this.reelTap < 0 ? 1.6 : 0) - 0.28) * d;
        this.tension = THREE.MathUtils.clamp(this.tension, 0, 1.35);
        if (this.tension > 1) {
          this.yankWarnT += d;
          if (this.yankWarnT > 1.2) this.yank();
        } else this.yankWarnT = 0;
        const np = POLES[this.nextPole];
        if (np && pull > 0.3 && (p.x - np[0]) * (p.x - np[0]) + (p.z - np[1]) * (p.z - np[1]) < 3.4 * 3.4) this.capturePole();
        this.setHud(`KITE ${Math.min(this.nextPole + 1, 4)}/4 - ${Math.ceil(this.timeLeft)}s - ${this.tension > 0.7 ? 'REEL IN!' : 'line ' + Math.round(this.lineLen) + 'm'}`);
      }
      // Phone: tap reels. Offers ride on the player so thumbs can do it.
      if (!this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({ id: 'kite-reel-in', x: p.x, y: 1, z: p.z, r: 9, priority: 5, label: 'Reel in', act: () => { this.reelTap = -1; } });
        (this.game as any).interact?.offer({ id: 'kite-let-out', x: p.x, y: 1, z: p.z, r: 9, priority: 4, label: 'Let out', act: () => { this.reelTap = 1; } });
      }
    } else {
      this.tension = Math.max(0, this.tension - d);
      this.lineLen += (45 - this.lineLen) * Math.min(1, d * 0.5);
      const atStall = !this.game.player.vehicle && !this.game.dead && (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 36;
      if (atStall) {
        if (this.isOpen()) (this.game as any).interact?.offer({ id: 'kite-reel-tug', x: STALL_X, y: 1, z: STALL_Z, r: 5, priority: 3, label: `Launch kite - ${PAY.petty} dollars entry`, act: () => this.start() });
        else this.setHud('Kite field opens 11:00');
      } else this.setHud('');
      if (this.isOpen()) this.game.frameBlips.push(this.blip);
    }

    // Kite + string, from the player (or the stall when idle).
    const ax = this.running ? p.x : STALL_X, az = this.running ? p.z : STALL_Z;
    const kx = ax + this.lineLen * 0.8 + Math.sin(this.idlePhase * 0.9) * 1.4;
    const kz = az + Math.sin(this.idlePhase * 0.6) * 2.2;
    const ky = 7 + this.lineLen * 0.28 + Math.sin(this.idlePhase * 1.7) * 0.8;
    this.kite.position.set(kx, ky, kz);
    this.kite.rotation.set(Math.sin(this.idlePhase * 1.1) * 0.18, Math.sin(this.idlePhase * 0.5) * 0.4, Math.sin(this.idlePhase * 1.3) * 0.22);
    this.kite.visible = hour >= 6 && hour < 21;
    this.linePos[0] = ax; this.linePos[1] = 1.3; this.linePos[2] = az;
    this.linePos[3] = kx; this.linePos[4] = ky - 1.4; this.linePos[5] = kz;
    this.lineGeo.attributes.position.needsUpdate = true;
    this.line.visible = this.kite.visible;
  }

  debug() {
    return { active: this.running, visible: this.group.visible, poles: this.nextPole, yanked: this.yanked, line: Math.round(this.lineLen), tension: +this.tension.toFixed(2), open: this.isOpen(), timeLeft: Math.round(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.lineGeo.dispose();
    this.kiteMat.dispose();
    this.rings?.dispose();
    this.hud?.remove();
    delete (this.game as any).kiteReelTug;
  }
}
