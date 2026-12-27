import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo, pay } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// clearing: 60
const CX = -95, CZ = -1298;
const NEAR = 300;
const OPEN_H = 19; // open 19:00-24:00
const RUN_TIME = 300;
const REST_TIME = 10;
const ROOST_NAME = ['CRIMSON', 'AMBER', 'VERDANT', 'AZURE'];
const ROOST_COL = [0xff4455, 0xffaa33, 0x44dd77, 0x33aaff];
const ROOST_OFF = [[-14, -12], [14, -12], [-14, 12], [14, 12]];
const LETTER_ROOST = [2, 0, 3, 1, 0, 3]; // tray order, left to right
const LETTER_NAME = ['Harbour', 'Dockside', 'Meadow', 'Cliff', 'Lantern', 'Pine'];
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const _up = new THREE.Vector3(0, 1, 0);

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = geo.attributes.position.count, arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class OwlPostCourier implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private owlGroup = new THREE.Group();
  private wingL = new THREE.Group();
  private wingR = new THREE.Group();
  private carryBox = new THREE.Mesh();
  private letters!: InstBatch;
  private roostRings: InstHandle[] = [];
  private folk: CharacterModel[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private stallX = CX;
  private stallZ = CZ - 5;
  private perch = { x: CX, z: CZ - 9.5, y: 38 };
  private roostPos: { x: number; y: number; z: number }[] = [];
  private letterPos: { x: number; y: number; z: number; rot: number }[] = [];
  private running = false;
  private timeLeft = 0;
  private delivered = 0;
  private refusals = 0;
  private jobPaid = false;
  private sel = 0;
  private prevAxis = 0;
  private owlWant = 0;
  private owlState: 'perched' | 'out' | 'return' = 'perched';
  private restT = 0;
  private flightT = 0;
  private flightDur = 2.4;
  private from = new THREE.Vector3();
  private ctrl = new THREE.Vector3();
  private to = new THREE.Vector3();
  private inFlight = -1;
  private deliveredFlag = [false, false, false, false, false, false];
  private t = 0;

  constructor(private game: Game) {
    (game as any).owlPostCourier = this;
    this.group.name = 'owl-post-courier';
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.refreshLetters();
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 35.2;
  }

  private box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    g.translate(x, y, z);
    return tint(g, hex);
  }

  private build() {
    const gy = this.ground(CX, CZ);
    this.stallZ = CZ - 5;
    this.perch.y = this.ground(this.perch.x, this.perch.z) + 2.6;
    for (let i = 0; i < 4; i++) {
      const x = CX + ROOST_OFF[i][0], z = CZ + ROOST_OFF[i][1];
      this.roostPos.push({ x, y: this.ground(x, z), z });
    }
    for (let i = 0; i < 6; i++) {
      const x = this.stallX - 4 + i * 1.6, z = this.stallZ + 1.6;
      this.letterPos.push({ x, y: this.ground(x, z), z, rot: -0.12 + i * 0.05 });
    }
    // Roost posts + owl perch post + trees, one merged vertex-coloured mesh.
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const r = this.roostPos[i], col = ROOST_COL[i];
      parts.push(this.box(0.28, 3.6, 0.28, r.x, r.y + 1.8, r.z, 0x6b4a2e));
      parts.push(this.box(1.3, 0.16, 0.16, r.x, r.y + 3.35, r.z, 0x8a5f38));
      parts.push(this.box(0.95, 0.18, 0.55, r.x, r.y + 3.1, r.z, col));
      parts.push(this.box(0.34, 0.34, 0.34, r.x - 0.38, r.y + 0.4, r.z + 0.3, 0x4a3626));
      parts.push(this.box(0.34, 0.34, 0.34, r.x + 0.38, r.y + 0.4, r.z - 0.3, 0x4a3626));
    }
    const pg = this.ground(this.perch.x, this.perch.z);
    parts.push(this.box(0.3, 2.9, 0.3, this.perch.x, pg + 1.45, this.perch.z, 0x6b4a2e));
    parts.push(this.box(1.1, 0.16, 0.6, this.perch.x, pg + 2.65, this.perch.z, 0xffd23f));
    const treeSpots: [number, number][] = [[-26, -18], [-20, 20], [22, -20], [26, 14], [-24, -2], [20, 4], [-8, 24], [10, -24]];
    for (const [dx, dz] of treeSpots) {
      const x = CX + dx, z = CZ + dz, y = this.ground(x, z);
      const trunk = new THREE.CylinderGeometry(0.22, 0.32, 2.2, 6).toNonIndexed(); trunk.translate(x, y + 1.1, z);
      parts.push(tint(trunk, 0x5a3d24));
      for (let k = 0; k < 2; k++) {
        const cone = new THREE.ConeGeometry(2.1 - k * 0.55, 2.6, 8).toNonIndexed();
        cone.translate(x, y + 3 + k * 1.7, z);
        parts.push(tint(cone, k ? 0x1e5c34 : 0x276b3d));
      }
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Letters: one shared inst batch.
    this.letters = inst.batch('box', 6, { owner: this.group });
    for (let i = 0; i < 4; i++) {
      const r = this.roostPos[i];
      this.roostRings.push(inst.add('ring', { x: r.x, y: r.y + 0.08, z: r.z, scale: 2.2, color: ROOST_COL[i], owner: this.group }));
    }
    // Dressing (PropKit).
    const stallGy = this.ground(this.stallX, this.stallZ);
    props.add(this.group, 'stall', { x: this.stallX, y: stallGy, z: this.stallZ, rotY: 0.5, text: 'OWL POST', color: 0xffc93c });
    props.add(this.group, 'lamp', { x: this.stallX - 4, y: this.ground(this.stallX - 4, this.stallZ), z: this.stallZ, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX - 8, y: this.ground(CX - 8, CZ - 8), z: CZ - 8, rotY: 0.8, color: 0xffe9a8 });
    props.add(this.group, 'neon', { x: CX, y: gy + 4.3, z: CZ - 8, text: 'OWL POST', color: 0xffc93c });
    props.add(this.group, 'crates', { x: this.stallX + 4.5, y: this.ground(this.stallX + 4.5, this.stallZ), z: this.stallZ + 1, rotY: -0.3, color: 0xc98f3a });
    props.add(this.group, 'bench', { x: CX + 6, y: this.ground(CX + 6, CZ - 2), z: CZ - 2, rotY: -0.4, color: 0x8a5a3a });
    this.buildOwl();
    // Post folk.
    const spots: [number, number, number][] = [[-4, -2, 0.6], [4.5, -3, -0.5], [-5, 3, 0.2], [5, 4, 2.6]];
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.15 + i * 0.11));
      const x = CX + spots[i][0], z = CZ + spots[i][1];
      m.object.position.set(x, this.ground(x, z), z);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.folk.push(m);
    }
  }

  private buildOwl() {
    const bodyMat = mats.std({ color: 0x9a7b4f, roughness: 0.9 });
    const darkMat = mats.std({ color: 0x6e5636, roughness: 0.9 });
    const bellyMat = mats.std({ color: 0xe8dcc0, roughness: 0.9 });
    const mk = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number): THREE.Mesh => {
      const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = false;
      this.myGeos.push(geo); return m;
    };
    const bodyGeo = new THREE.SphereGeometry(0.34, 12, 10); bodyGeo.scale(1, 1.15, 0.9);
    this.owlGroup.add(mk(bodyGeo, bodyMat, 0, 0.55, 0));
    const bellyGeo = new THREE.SphereGeometry(0.26, 10, 8); bellyGeo.scale(0.85, 1, 0.7);
    this.owlGroup.add(mk(bellyGeo, bellyMat, 0, 0.5, 0.14));
    const headGeo = new THREE.SphereGeometry(0.22, 12, 10);
    this.owlGroup.add(mk(headGeo, bodyMat, 0, 1.02, 0.02));
    const beakGeo = new THREE.ConeGeometry(0.07, 0.2, 8); beakGeo.rotateX(Math.PI / 2);
    this.owlGroup.add(mk(beakGeo, mats.std({ color: 0xe8a33d, roughness: 0.5 }), 0, 0.98, 0.3));
    for (const sx of [-1, 1]) {
      const eyeGeo = new THREE.SphereGeometry(0.055, 8, 8);
      this.owlGroup.add(mk(eyeGeo, mats.basic({ color: 0xffe94a }), sx * 0.09, 1.06, 0.2));
    }
    const tailGeo = new THREE.BoxGeometry(0.3, 0.06, 0.4);
    this.owlGroup.add(mk(tailGeo, darkMat, 0, 0.32, -0.42));
    for (const side of [-1, 1]) {
      const wing = side < 0 ? this.wingL : this.wingR;
      wing.position.set(side * 0.3, 0.72, 0);
      const wgeo = new THREE.BoxGeometry(0.85, 0.05, 0.42);
      const wm = mk(wgeo, darkMat, side * 0.45, 0, 0);
      wing.add(wm); this.owlGroup.add(wing);
    }
    const carryGeo = new THREE.BoxGeometry(0.34, 0.07, 0.24);
    this.carryBox = mk(carryGeo, mats.std({ color: 0xfff2cc, roughness: 0.8 }), 0, 0.22, 0.05);
    this.carryBox.visible = false;
    this.owlGroup.add(this.carryBox);
    this.owlGroup.position.set(this.perch.x, this.perch.y, this.perch.z);
    this.owlGroup.rotation.y = Math.PI;
    this.group.add(this.owlGroup);
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < 24; }

  private snd(file: string, vol = 0.5) {
    (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: vol, position: new THREE.Vector3(this.perch.x, this.perch.y, this.perch.z) });
  }

  start() {
    if (this.running) return;
    if (!this.open()) { this.game.hud.toast('OWL POST CLOSED', 'Open 19:00 to midnight'); return; }
    if (!charge(this.game, PAY.petty, 'owl post entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.delivered = 0; this.refusals = 0; this.jobPaid = false;
    this.deliveredFlag.fill(false); this.inFlight = -1; this.restT = 0;
    this.timeLeft = RUN_TIME; this.sel = 0;
    this.owlState = 'perched'; this.owlWant = Math.floor(Math.random() * 4);
    this.running = true;
    this.refreshLetters();
    this.game.bus.emit('mission', { kind: 'start', id: 'owl-post', text: 'Sort the post for the owl' });
    this.game.hud.toast('OWL POST', `Match the ${ROOST_NAME[this.owlWant]} ring, then hand over`);
  }

  stop() { this.endRun(false); }

  private endRun(success: boolean) {
    if (!this.running && this.owlState === 'perched') return;
    this.running = false; this.inFlight = -1; this.restT = 0;
    if (this.owlState !== 'perched') { this.owlState = 'return'; this.flightT = 0; this.flightDur = 2.2; this.from.copy(this.owlGroup.position); this.to.set(this.perch.x, this.perch.y, this.perch.z); this.ctrl.set((this.from.x + this.to.x) / 2, Math.max(this.from.y, this.to.y) + 4, (this.from.z + this.to.z) / 2); }
    this.setHud('');
    if (success) {
      if (this.refusals === 0) { pay(this.game, PAY.score, 'flawless owl post'); this.game.hud.toast('FLAWLESS POST', `All 6 delivered, +${PAY.score} dollars`); }
      else this.game.hud.toast('POST DELIVERED', `All 6 letters home`);
    } else if (this.delivered > 0) {
      this.game.hud.toast('SHIFT OVER', `${this.delivered} of 6 delivered`);
    }
    this.game.bus.emit('mission', { kind: success ? 'pass' : 'fail', id: 'owl-post' });
    this.refreshLetters();
  }

  busy(): boolean { return this.running || this.owlState !== 'perched'; }

  private nextWant(except: number): number {
    const avail: number[] = [];
    for (let i = 0; i < 6; i++) if (!this.deliveredFlag[i] && i !== this.inFlight) {
      if (LETTER_ROOST[i] !== except && avail.indexOf(LETTER_ROOST[i]) < 0) avail.push(LETTER_ROOST[i]);
    }
    if (!avail.length) { for (let i = 0; i < 6; i++) if (!this.deliveredFlag[i] && LETTER_ROOST[i] !== except && avail.indexOf(LETTER_ROOST[i]) < 0) avail.push(LETTER_ROOST[i]); }
    return avail.length ? avail[Math.floor(Math.random() * avail.length)] : except;
  }

  private moveSel(dir: number) {
    for (let k = 0; k < 6; k++) {
      const idx = (((this.sel + dir * (k + 1)) % 6) + 6) % 6;
      if (!this.deliveredFlag[idx] && idx !== this.inFlight) { this.sel = idx; this.refreshLetters(); this.snd('click_001.ogg', 0.3); return; }
    }
  }

  private handOver() {
    if (!this.running || this.owlState !== 'perched' || this.restT > 0) return;
    const letter = this.sel;
    if (this.deliveredFlag[letter] || letter === this.inFlight) return;
    if (LETTER_ROOST[letter] !== this.owlWant) {
      this.refusals++;
      const lost = takeUpTo(this.game, PAY.petty, 'owl refused wrong letter');
      this.restT = REST_TIME;
      this.snd('back_001.ogg', 0.6);
      this.game.hud.toast('WRONG ROOST', `The owl hoots and rests - ${lost} dollars lost`);
      return;
    }
    this.inFlight = letter;
    const r = this.roostPos[this.owlWant];
    this.from.set(this.perch.x, this.perch.y, this.perch.z);
    this.to.set(r.x, r.y + 3.5, r.z);
    this.ctrl.set((this.from.x + this.to.x) / 2, Math.max(this.from.y, this.to.y) + 5, (this.from.z + this.to.z) / 2);
    this.flightT = 0; this.flightDur = 2.4; this.owlState = 'out';
    this.carryBox.visible = true;
    this.snd('click_003.ogg', 0.4);
    this.game.hud.toast('THE OWL FLYS', `${LETTER_NAME[letter]} to the ${ROOST_NAME[this.owlWant]} roost`);
    this.refreshLetters();
  }

  private deliver() {
    const letter = this.inFlight;
    if (letter >= 0) this.deliveredFlag[letter] = true;
    this.delivered++;
    this.inFlight = -1; this.carryBox.visible = false;
    pay(this.game, PAY.petty, 'owl delivered letter');
    this.snd('confirmation_001.ogg', 0.5);
    if (this.delivered === 4 && !this.jobPaid) { this.jobPaid = true; pay(this.game, PAY.job, 'owl post four delivered'); this.game.hud.toast('FOUR DELIVERED', `Bonus +${PAY.job} dollars`); }
    else this.game.hud.toast('DELIVERED', `+${PAY.petty} dollars - ${this.delivered} of 6`);
    this.owlWant = this.nextWant(this.owlWant);
    this.refreshLetters();
    if (this.delivered >= 6) { this.endRun(true); return; }
    // Return home.
    this.from.copy(this.to);
    this.to.set(this.perch.x, this.perch.y, this.perch.z);
    this.ctrl.set((this.from.x + this.to.x) / 2, Math.max(this.from.y, this.to.y) + 4, (this.from.z + this.to.z) / 2);
    this.flightT = 0; this.flightDur = 2.2; this.owlState = 'return';
  }

  private refreshLetters() {
    if (!this.letters) return;
    for (let i = 0; i < 6; i++) {
      const p = this.letterPos[i], sel = i === this.sel && this.running;
      _q.setFromAxisAngle(_up, p.rot);
      _m.compose(_v.set(p.x, p.y + (sel ? 0.5 : 0.25), p.z), _q, _s.set(sel ? 0.58 : 0.44, 0.09, 0.36));
      this.letters.setMatrixAt(i, _m);
      this.letters.setColorAt(i, _c.setHex(ROOST_COL[LETTER_ROOST[i]]));
      this.letters.handles[i].setVisible(this.running && !this.deliveredFlag[i] && i !== this.inFlight);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    this.t += d;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const nearStall = (p.x - this.stallX) ** 2 + (p.z - this.stallZ) ** 2 < 36;
    const open = this.open();
    if (this.running && !open) this.endRun(false);
    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.endRun(false); }
      else {
        if (nearStall && !this.game.player.vehicle && !this.game.dead) {
          const ax = this.game.input.axis('KeyA', 'KeyD');
          if (ax !== this.prevAxis && ax !== 0 && this.owlState === 'perched' && this.restT <= 0) this.moveSel(ax);
          this.prevAxis = ax;
        }
        this.setHud(`POST ${this.delivered}/6 - ${Math.ceil(this.timeLeft)}s - ${LETTER_NAME[this.sel]} for ${ROOST_NAME[LETTER_ROOST[this.sel]]} - owl wants ${ROOST_NAME[this.owlWant]}`);
      }
      if (open) this.game.frameBlips.push(this.blip);
    } else this.setHud('');
    // Offers.
    if (!this.game.player.vehicle && !this.game.dead) {
      const inter = (this.game as any).interact;
      if (inter && nearStall && !this.running && open) {
        inter.offer({ id: 'owl-post-entry', x: this.stallX, y: 1, z: this.stallZ, r: 4, priority: 3, label: `Run the owl post - ${PAY.petty} dollars`, act: () => this.start() });
      } else if (inter && this.running && this.owlState === 'perched' && this.restT <= 0 && (p.x - this.perch.x) ** 2 + (p.z - this.perch.z) ** 2 < 36) {
        inter.offer({ id: 'owl-post-hand', x: this.perch.x, y: 1, z: this.perch.z, r: 4, priority: 4, hold: 1.2, label: `Hand ${LETTER_NAME[this.sel]} to the owl - ${ROOST_NAME[this.owlWant]} roost`, act: () => this.handOver() });
      }
    }
    // Owl rest + flight.
    if (this.restT > 0) this.restT -= d;
    if (this.owlState !== 'perched') {
      this.flightT += d / this.flightDur;
      const t = Math.min(1, this.flightT);
      const a = 1 - t;
      this.owlGroup.position.set(
        a * a * this.from.x + 2 * a * t * this.ctrl.x + t * t * this.to.x,
        a * a * this.from.y + 2 * a * t * this.ctrl.y + t * t * this.to.y,
        a * a * this.from.z + 2 * a * t * this.ctrl.z + t * t * this.to.z);
      this.owlGroup.rotation.y = Math.atan2(this.to.x - this.from.x, this.to.z - this.from.z);
      this.owlGroup.rotation.z = Math.sin(t * Math.PI) * 0.15;
      const flap = Math.sin(this.t * 16) * 0.85;
      this.wingL.rotation.z = flap; this.wingR.rotation.z = -flap;
      if (this.flightT >= 1) {
        this.owlGroup.rotation.z = 0;
        if (this.owlState === 'out') this.deliver();
        else { this.owlState = 'perched'; this.owlGroup.position.set(this.perch.x, this.perch.y, this.perch.z); this.owlGroup.rotation.y = Math.PI; }
      }
    } else {
      this.owlGroup.position.y = this.perch.y + Math.sin(this.t * 1.6) * 0.05;
      const flap = this.restT > 0 ? 0 : Math.sin(this.t * 1.4) * 0.06;
      this.wingL.rotation.z = flap; this.wingR.rotation.z = -flap;
    }
    // Roost rings: wanted roost pulses gold while running.
    for (let i = 0; i < 4; i++) {
      const r = this.roostPos[i], h = this.roostRings[i];
      if (!h) continue;
      if (this.running && i === this.owlWant) {
        const sc = 2.4 + Math.sin(this.t * 5) * 0.45;
        h.set(r.x, r.y + 0.08, r.z, sc); h.setColor(0xffd23f);
      } else { h.set(r.x, r.y + 0.08, r.z, 2.2); h.setColor(ROOST_COL[i]); }
    }
    // Folk idle when close.
    if (dx * dx + dz * dz < 120 * 120) for (const f of this.folk) f.update(d);
    // Keep a selected letter lifted while picking.
    if (this.running && this.owlState === 'perched') {
      const p0 = this.letterPos[this.sel];
      if (p0 && !this.deliveredFlag[this.sel]) {
        _q.setFromAxisAngle(_up, p0.rot);
        _m.compose(_v.set(p0.x, p0.y + 0.5 + Math.sin(this.t * 3) * 0.06, p0.z), _q, _s.set(0.58, 0.09, 0.36));
        this.letters.setMatrixAt(this.sel, _m);
      }
    }
  }

  debug() {
    return { active: this.running || this.owlState !== 'perched', visible: this.group.visible, running: this.running, delivered: this.delivered, refusals: this.refusals, owlWant: this.owlWant, sel: this.sel, owlState: this.owlState, open: this.open(), timeLeft: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.letters?.dispose();
    for (const h of this.roostRings) h.remove();
    this.hud?.remove();
    delete (this.game as any).owlPostCourier;
  }
}
