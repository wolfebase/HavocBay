import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// The beat is the door: the rope parts only on the downbeat. Join the queue
// for PAY.petty, then tap Step on the downbeat 6 times in 150 seconds.
// An off-beat step costs 10 seconds. 6 clean steps pay PAY.job.
const CX = 205, CZ = 69;
const NEAR = 300;
const BEAT = 0.5; // seconds per beat (120 BPM)
const BAR = BEAT * 4; // downbeat every bar
const WINDOW = 0.18; // seconds either side of the downbeat that count as on-beat
const QUEUE_S = 150;
const NEED = 6;
const ROPE_Z = CZ + 0.5;

export class BouncerTimingRing implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private geos: THREE.BufferGeometry[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ff3b8d', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private beatT = 0;
  private wasDown = false;
  private timeLeft = 0;
  private steps = 0;
  private offs = 0;
  private ropeL: THREE.Mesh | null = null;
  private ropeR: THREE.Mesh | null = null;
  private lampBar: THREE.Mesh | null = null;
  private glowMat = mats.unique({ color: 0x5a1018, emissive: 0xff3b8d, emissiveIntensity: 0.35, roughness: 0.6 });
  private bouncer: CharacterModel | null = null;
  private visibleNow = false;
  private lastDown = false;

  constructor(private game: Game) {
    (game as any).bouncerTimingRing = this;
    this.group.name = 'bouncer-timing-ring';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.makeBouncer();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: ROPE_Z, scale: 1.4, color: 0xff3b8d, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private colored(parts: THREE.BufferGeometry[], hex: number, w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    if (ry) g.rotateY(ry);
    g.translate(x, y, z);
    const c = new THREE.Color(hex);
    const n = g.getAttribute('position').count;
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    parts.push(g);
  }

  private build() {
    // PropKit dressing: one neon CLUB, one sign, one lamp, one floodlight, crates.
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ - 2.2, text: 'CLUB', color: 0xff3b8d });
    props.add(this.group, 'sign', { x: CX - 3.7, z: CZ - 2.2, text: 'CLUB\nTONIGHT', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX - 2.7, z: CZ + 3.2, color: 0x35e0ff });
    props.add(this.group, 'floodlight', { x: CX + 4.8, z: CZ - 1.8, rotY: Math.PI, color: 0xffd98a });
    props.add(this.group, 'crates', { x: CX + 4.9, z: CZ + 2.7, color: 0x8a6a40 });

    // Posts + lamp uprights: one merged dark-metal mesh.
    const metal: THREE.BufferGeometry[] = [];
    for (const side of [-1, 1]) {
      const g = new THREE.BoxGeometry(0.1, 1.0, 0.1).toNonIndexed(); g.translate(CX + side * 1.7, 0.5, ROPE_Z); metal.push(g);
      const cap = new THREE.BoxGeometry(0.2, 0.07, 0.2).toNonIndexed(); cap.translate(CX + side * 1.7, 1.03, ROPE_Z); metal.push(cap);
      const up = new THREE.BoxGeometry(0.08, 2.2, 0.08).toNonIndexed(); up.translate(CX + side * 1.9, 1.1, ROPE_Z); metal.push(up);
    }
    const mg = mergeGeometries(metal, false); metal.forEach((g) => g.dispose());
    if (mg) {
      this.geos.push(mg);
      const m = new THREE.Mesh(mg, mats.std({ color: 0x2a2d33, roughness: 0.45, metalness: 0.85 }));
      m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
    }

    // Speaker stack: one merged vertex-coloured mesh (dark cabinets, pink/cyan cones).
    const sp: THREE.BufferGeometry[] = [];
    for (let s = 0; s < 2; s++) {
      const y = 0.6 + s * 1.3;
      this.colored(sp, 0x15171c, 1.1, 1.2, 0.7, CX + 3.4, y, CZ - 1.6);
      this.colored(sp, 0x35e0ff, 0.8, 0.3, 0.06, CX + 3.4, y + 0.25, CZ - 1.22);
      this.colored(sp, s ? 0xff3b8d : 0xffe6b0, 0.55, 0.22, 0.06, CX + 3.4, y - 0.28, CZ - 1.22);
    }
    this.colored(sp, 0xff3b8d, 1.14, 0.07, 0.74, CX + 3.4, 2.53, CZ - 1.6);
    const sg = mergeGeometries(sp, false); sp.forEach((g) => g.dispose());
    if (sg) {
      this.geos.push(sg);
      const m = new THREE.Mesh(sg, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 }));
      m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
    }

    // Rope: two segments pivoted on the posts, sharing the sign-lamp material.
    const mkRope = (sign: number) => {
      const g = new THREE.BoxGeometry(1.62, 0.07, 0.07).toNonIndexed();
      g.translate(sign * 0.81, 0, 0);
      this.geos.push(g);
      const mesh = new THREE.Mesh(g, this.glowMat);
      mesh.position.set(CX + sign * 1.7, 0.95, ROPE_Z);
      mesh.castShadow = false;
      this.group.add(mesh);
      return mesh;
    };
    this.ropeL = mkRope(1);
    this.ropeR = mkRope(-1);
    const barGeo = new THREE.BoxGeometry(3.8, 0.12, 0.12).toNonIndexed();
    this.geos.push(barGeo);
    this.lampBar = new THREE.Mesh(barGeo, this.glowMat);
    this.lampBar.position.set(CX, 2.24, ROPE_Z);
    this.lampBar.castShadow = false;
    this.group.add(this.lampBar);
  }

  private makeBouncer() {
    const b = new CharacterModel(MODELS.man);
    b.applyLook(randomLook('gang', false, () => 0.37));
    b.object.position.set(CX, 0, CZ - 1.8);
    b.object.rotation.y = 0; // facing +z, toward the street
    b.whenReady.then(() => { if (!this.disposed) b.play('idle', 0); }).catch(() => {});
    this.group.add(b.object);
    this.bouncer = b;
  }

  busy() { return this.running; }

  start() { if (!this.disposed && !this.running) this.startQueue(); }

  stop(pass: boolean) {
    if (!this.running) return;
    this.running = false;
    if (!pass) this.game.bus.emit('mission', { kind: 'fail', id: 'bouncer-timing-ring', text: 'Queue lost' });
    this.setHud('');
  }

  private startQueue() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'club queue')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to join the queue`);
      return;
    }
    this.running = true;
    this.timeLeft = QUEUE_S;
    this.steps = 0;
    this.offs = 0;
    this.game.hud.toast('QUEUE OPEN', `Step on the downbeat ${NEED} times - ${QUEUE_S} seconds`);
    this.game.bus.emit('mission', { kind: 'start', id: 'bouncer-timing-ring', text: 'Downbeat queue: 6 clean steps' });
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: this.game.player.position });
  }

  private step() {
    if (!this.running) return;
    if (this.inDownbeat()) {
      this.steps++;
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55, position: this.game.player.position });
      if (this.steps >= NEED) {
        this.running = false;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'downbeat queue - 6 clean steps' });
        this.game.hud.toast('IN!', `+${PAY.job} dollars - 6 steps on the beat`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'bouncer-timing-ring', text: 'Downbeat queue banked' });
        this.setHud('');
        return;
      }
      this.game.hud.toast('ON THE BEAT', `${this.steps}/${NEED} clean steps`);
    } else {
      this.offs++;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: this.game.player.position });
      this.game.hud.toast('OFF BEAT', '-10 seconds - wait for the downbeat');
    }
  }

  private inDownbeat() {
    const ph = this.beatT % BAR;
    return ph < WINDOW || ph > BAR - WINDOW;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.visibleNow = near;
    if (!near) { if (this.running) this.stop(false); this.setHud(''); return; }

    // The beat drops whether or not a queue is running, so the rope always parts on it.
    this.beatT += d;
    const down = this.inDownbeat();
    if (down && !this.wasDown) {
      if (this.running) (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.25, position: this.game.player.position });
      if (this.running && this.bouncer?.ready && this.bouncer.has('dance')) this.bouncer.play('dance', 0.05);
    }
    if (!down && this.wasDown && this.bouncer?.ready) this.bouncer.play('idle', 0.15);
    this.wasDown = down;

    // One moving thing: rope parts (tips lift) and the sign lamp brightens, on one material.
    const ph = this.beatT % BAR;
    const edge = Math.min(ph, BAR - ph); // 0 at the downbeat, grows away from it
    const open = Math.max(0, 1 - edge / 0.32); // peaks on the downbeat, shut by 0.32 s away
    const ang = open * open * 0.55;
    if (this.ropeL) this.ropeL.rotation.z = ang;
    if (this.ropeR) this.ropeR.rotation.z = -ang;
    this.glowMat.emissiveIntensity = 0.35 + open * 1.9;
    if (this.lampBar) this.lampBar.scale.set(1, 1, 1 + open * 0.6);
    if (down !== this.lastDown) {
      this.lastDown = down;
      this.ring.set(CX, 0.06, ROPE_Z, down ? 1.7 : 1.4);
      this.ring.setColor(down ? 0x35e0ff : 0xff3b8d);
    }

    this.blip.color = this.running ? '#35e0ff' : '#ff3b8d';
    this.game.frameBlips.push(this.blip);

    const p = this.game.player.position;
    const distSq = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    const onFoot = !this.game.player.vehicle && !(this.game as any).dead;
    const interact = (this.game as any).interact;

    if (this.running) {
      if (!onFoot || distSq > 36) { this.stop(false); this.game.hud.toast('QUEUE LOST', 'Stay at the rope'); }
      else {
        this.timeLeft -= d;
        if (this.timeLeft <= 0) {
          this.running = false;
          this.game.bus.emit('mission', { kind: 'fail', id: 'bouncer-timing-ring', text: 'Queue timed out' });
          this.game.hud.toast('TIME UP', `${this.steps}/${NEED} clean steps - try again`);
          this.setHud('');
        } else {
          interact?.offer({ id: 'bouncer-step', x: CX, y: 1, z: ROPE_Z, r: 6, priority: 9,
            label: down ? 'STEP - ON THE DOWNBEAT!' : `Step on the downbeat - ${this.steps}/${NEED}`, act: () => this.step() });
          this.setHud(down ? `STEP NOW! ${this.steps}/${NEED} - ${Math.ceil(this.timeLeft)}s` : `WAIT FOR THE DOWNBEAT - ${this.steps}/${NEED} - ${Math.ceil(this.timeLeft)}s`);
        }
      }
    } else if (onFoot && distSq < 36) {
      interact?.offer({ id: 'bouncer-queue', x: CX, y: 1, z: ROPE_Z, r: 6, priority: 5,
        label: `Join the queue - ${PAY.petty} dollars, ${NEED} downbeat steps pay ${PAY.job}`, act: () => this.startQueue() });
      this.setHud('');
    } else this.setHud('');

    if (this.bouncer && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) this.bouncer.update(d);
  }

  debug() {
    return { active: this.running, visible: this.visibleNow, steps: this.steps, offs: this.offs, timeLeft: Math.ceil(this.timeLeft), downbeat: this.inDownbeat() };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.glowMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).bouncerTimingRing;
  }
}
