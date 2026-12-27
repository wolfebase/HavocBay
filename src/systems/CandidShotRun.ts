/**
 * S1279 - Candid Shot Run: catch the moment, keep the film.
 * At (123, -152), 09:00-18:00, on foot: an interact offer starts a 4-minute
 * run. Snap 4 blipped candid moments in order - hold 1.5 s at each for
 * PAY.petty, double if the shot lands within 40 s of the moment appearing.
 * A crowd surge every 25 s (shot mid-surge costs 10 s) and a model ped
 * poses at each moment, blocking the lens (caught within 3 m costs 10 s).
 * All 4 shots pays PAY.big and fills the film roll. Local crowd (12 peds)
 * flows hands-free; city pedestrians are counted when present but never
 * required. One camera mesh, one blip, one ring, 1 Hz surge/model checks.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Getaway } from './Getaway';
import { props } from '../render/PropKit';

const CX = 123, CZ = -152; // 12 m north of the z=-164 street: plaza on its pavement
const NEAR = 350;
const CROWD_NEAR = 150;
const DURATION = 240;
const SURGE_EVERY = 25;
const SURGE_LEN = 4;
const FAST_S = 40;
const HOLD_S = 1.5;
const MOMENTS: { x: number; z: number; label: string }[] = [
  { x: CX - 28, z: CZ - 24, label: 'sunbather on the ledge' },
  { x: CX - 9, z: CZ - 24, label: 'street vendor weighing fruit' },
  { x: CX + 14, z: CZ, label: 'pigeon duel at the fountain' },
  { x: CX + 30, z: CZ - 24, label: 'window shopper, wide-eyed' },
];
const CROWD_N = 12;

interface Walker { m: CharacterModel; r: number; a: number; speed: number; dir: number; }

export class CandidShotRun implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private getaway: Getaway;
  private group = new THREE.Group();
  private frontGroup = new THREE.Group();
  private liveGroup = new THREE.Group();
  private liveShown = false;
  private ringHome = true;
  private ring: InstHandle;
  private cameraMesh!: THREE.Mesh;
  private camMat = mats.unique({ color: 0x222222, roughness: 0.35, metalness: 0.6, emissive: 0x000000, emissiveIntensity: 0 });
  private flashMat = mats.unique({ color: 0xffffff, emissive: 0xfff2b0, emissiveIntensity: 0.2 });
  private crowd: Walker[] = [];
  private model: CharacterModel;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private active = false;
  private idx = 0;
  private shots = 0;
  private endsAt = 0;
  private spotAt = 0;
  private nextSurgeAt = 0;
  private surgeUntil = 0;
  private surges = 0;
  private nextAt = 0;
  private modelPosing = false;
  private poseUntil = 0;
  private posePenalized = false;
  private flashUntil = 0;
  private acc = 0;
  private cityPeds = 0;
  private wins = 0;
  private disposed = false;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[205, -235, 'the garden gate'], [110, -257, 'the red shutters']], 100, 'film');
    (game as any).candidShotRun = this;
    this.group.name = 'candid-shot-run';
    this.frontGroup.name = 'candid-front';
    this.liveGroup.name = 'candid-live';
    this.liveGroup.visible = false;
    this.group.add(this.frontGroup, this.liveGroup);
    this.game.gfx.scene.add(this.group);
    // At rest: only the SHOT sign on the pavement (3 m clear of the ring) and the ring.
    props.add(this.frontGroup, 'sign', { x: CX, z: CZ - 3, rotY: Math.PI, text: 'SHOT', color: 0xffd23f });
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.frontGroup });
    for (let i = 0; i < CROWD_N; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook(i % 3 === 0 ? 'beach' : 'casual', i % 2 === 1, () => 0.15 + i * 0.07));
      m.object.visible = false;
      m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
      this.group.add(m.object);
      this.crowd.push({ m, r: 12 + (i % 5) * 5.5, a: (i / CROWD_N) * Math.PI * 2, speed: 0.32 + (i % 4) * 0.06, dir: i % 2 ? 1 : -1 });
    }
    this.model = new CharacterModel(MODELS.woman);
    this.model.applyLook(randomLook('business', true, () => 0.62));
    this.model.object.position.set(CX + 6, 0, CZ + 4);
    this.model.object.visible = false;
    this.model.whenReady.then(() => this.model.play('idle', 0)).catch(() => {});
    this.group.add(this.model.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'candid', name: 'CANDID', glyph: 'C', bg: '#8a5a1a',
        rows: () => [
          { t: 'Candid Shot Run', s: this.active ? `${this.shots}/4 shots - ${Math.max(0, Math.ceil(this.endsAt - this.game.time))}s left` : 'Photo plaza 09:00-18:00 at 123, -152', c: '#ffd23f' },
          { t: this.active ? 'Run live' : 'Start a shoot', s: this.active ? `${MOMENTS.length} moments, finish ${PAY.big} dollars` : `4 moments, each ${PAY.petty} dollars`, act: () => this.start() },
        ],
      });
    }
  }

  busy() { return this.active; }

  private setLive(v: boolean) {
    if (this.liveShown === v) return;
    this.liveShown = v;
    this.liveGroup.visible = v;
  }

  private resetRingHome() {
    this.ring.set(CX, 0.06, CZ, 2.5);
    this.ring.setColor(0xffd23f);
    this.ring.setVisible(true);
    this.ringHome = true;
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 9 && h < 18;
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    const col = (g: THREE.BufferGeometry, c: number) => {
      const cc = new THREE.Color(c); const n = g.attributes.position.count; const a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = cc.r; a[i * 3 + 1] = cc.g; a[i * 3 + 2] = cc.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
    };
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, c: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); if (ry) g.rotateY(ry); g.translate(x, y, z); parts.push(col(g, c));
    };
    const cyl = (x: number, y: number, z: number, rt: number, rb: number, h: number, c: number, seg = 12, rx = 0, rz = 0) => {
      const g = new THREE.CylinderGeometry(rt, rb, h, seg).toNonIndexed(); if (rx) g.rotateX(rx); if (rz) g.rotateZ(rz); g.translate(x, y, z); parts.push(col(g, c));
    };
    const BZ = CZ - 3.2; // backdrop, 2.4 x 2.2 m, facing the street
    box(CX, 0.03, CZ - 1.6, 3.2, 0.06, 3.4, 0xefe4cc); // rug
    box(CX - 1.3, 1.15, BZ, 0.09, 2.3, 0.09, 0x6b4a33); box(CX + 1.3, 1.15, BZ, 0.09, 2.3, 0.09, 0x6b4a33);
    box(CX, 2.32, BZ, 2.7, 0.09, 0.09, 0x6b4a33); box(CX, 0.04, BZ, 2.7, 0.09, 0.09, 0x6b4a33);
    box(CX - 0.9, 0.25, BZ, 0.08, 0.5, 0.08, 0x4a3a28); box(CX + 0.9, 0.25, BZ, 0.08, 0.5, 0.08, 0x4a3a28);
    const bands: [number, number][] = [[1.85, 0xc96a2e], [1.45, 0xe88a3c], [1.1, 0xeeb054], [0.75, 0xe8c46a], [0.45, 0x3f7d8a], [0.2, 0x2f5f74]];
    for (const [y, c] of bands) box(CX, y, BZ, 2.45, 0.34, 0.04, c);
    cyl(CX - 0.45, 1.55, BZ + 0.05, 0.27, 0.27, 0.04, 0xffe9a0, 16, Math.PI / 2); // sun over the bay
    cyl(CX + 0.6, 1.2, BZ + 0.05, 0.1, 0.1, 0.04, 0xefe4cc, 10, Math.PI / 2);
    // Tripod legs (static) under the bellows camera.
    for (let i = 0; i < 3; i++) { const a = (i / 3) * Math.PI * 2; cyl(CX + Math.sin(a) * 0.42, 0.62, CZ + 0.6 + Math.cos(a) * 0.42, 0.035, 0.035, 1.3, 0x4a3a28, 8, Math.cos(a) * 0.42, -Math.sin(a) * 0.42); }
    // Sitting chair and umbrella lamp.
    box(CX + 2.1, 0.45, CZ + 0.6, 0.55, 0.06, 0.55, 0x6b4a33); box(CX + 2.1, 0.95, CZ + 0.85, 0.55, 0.95, 0.06, 0x6b4a33);
    box(CX + 1.9, 0.22, CZ + 0.4, 0.06, 0.44, 0.06, 0x4a3a28); box(CX + 2.3, 0.22, CZ + 0.4, 0.06, 0.44, 0.06, 0x4a3a28);
    box(CX + 1.9, 0.22, CZ + 0.8, 0.06, 0.44, 0.06, 0x4a3a28); box(CX + 2.3, 0.22, CZ + 0.8, 0.06, 0.44, 0.06, 0x4a3a28);
    cyl(CX - 2.1, 0.9, CZ + 0.6, 0.03, 0.03, 1.8, 0x2e3136, 8);
    cyl(CX - 2.1, 1.95, CZ + 0.6, 0.12, 0.68, 0.35, 0xefe4cc, 12);
    const bulb = new THREE.SphereGeometry(0.09, 10, 8).toNonIndexed(); bulb.translate(CX - 2.1, 1.72, CZ + 0.6); glow.push(bulb);
    // String of eight framed pictures between two posts.
    box(CX - 4.2, 0.95, CZ + 3.2, 0.08, 1.9, 0.08, 0x4a3a28); box(CX + 4.2, 0.95, CZ + 3.2, 0.08, 1.9, 0.08, 0x4a3a28);
    box(CX, 1.88, CZ + 3.2, 8.4, 0.02, 0.02, 0x2e3136);
    const pics = [0xe88a3c, 0x3f7d8a, 0x8d4f3f, 0xefe4cc, 0x5a7a4a, 0xb8924e, 0x4a525c, 0xd98a6a];
    for (let i = 0; i < 8; i++) {
      const x = CX - 3.6 + i * 1.03; const ry = i % 2 ? 0.07 : -0.07;
      box(x, 1.48, CZ + 3.2, 0.52, 0.68, 0.03, 0x6b4a33, ry);
      box(x, 1.48, CZ + 3.22, 0.42, 0.58, 0.02, pics[i], ry);
    }
    // Photo sign desk.
    box(CX + 3.6, 0.45, CZ - 1.2, 1.2, 0.9, 0.7, 0x6b4a33); box(CX + 3.6, 1.05, CZ - 1.2, 1.3, 0.06, 0.8, 0x8a6a44);
    box(CX + 3.6, 1.45, CZ - 1.45, 1.1, 0.55, 0.05, 0xefe4cc);
    for (const [list, mat] of [[parts, mats.std({ vertexColors: true, roughness: 0.85 })], [glow, mats.std({ color: 0xffe9a0, emissive: 0xffc46a, emissiveIntensity: 1.4 })]] as const) {
      const geo = mergeGeometries(list, false); list.forEach((g) => g.dispose());
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mat); mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.liveGroup.add(mesh);
    }
    // Bellows camera head: wooden body, tapered bellows, brass lens.
    const body = new THREE.BoxGeometry(0.85, 0.6, 0.4).toNonIndexed();
    const bellows = new THREE.CylinderGeometry(0.3, 0.38, 0.42, 4).toNonIndexed(); bellows.rotateY(Math.PI / 4); bellows.rotateX(Math.PI / 2); bellows.translate(0, 0, -0.38);
    const lens = new THREE.CylinderGeometry(0.13, 0.17, 0.22, 14).toNonIndexed(); lens.rotateX(Math.PI / 2); lens.translate(0, 0.02, 0.3);
    const geo = mergeGeometries([body, bellows, lens], false); body.dispose(); bellows.dispose(); lens.dispose();
    this.cameraMesh = new THREE.Mesh(geo ?? new THREE.BoxGeometry(0.85, 0.6, 0.4), this.camMat);
    this.cameraMesh.position.set(CX, 1.3, CZ + 0.6); this.cameraMesh.castShadow = false; this.liveGroup.add(this.cameraMesh);
    const flash = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.18, 0.08), this.flashMat);
    flash.position.set(0.25, 0.22, 0.24); this.cameraMesh.add(flash);
  }

  private start() {
    if (this.disposed || this.active) return;
    if (!this.open()) { this.game.bus.emit('toast', { big: 'PLAZA CLOSED', small: 'Candid shots run 09:00-18:00' }); return; }
    if (this.game.time < this.nextAt) { this.game.bus.emit('toast', { big: 'CAMERA', small: 'The film roll is being swapped - a moment' }); return; }
    this.active = true;
    this.idx = 0; this.shots = 0; this.surges = 0;
    this.endsAt = this.game.time + DURATION;
    this.spotAt = this.game.time;
    this.nextSurgeAt = this.game.time + SURGE_EVERY;
    this.surgeUntil = 0;
    this.modelPosing = false; this.posePenalized = false; this.poseUntil = 0;
    this.model.object.visible = true;
    for (const w of this.crowd) w.m.object.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'candid-shot-run', text: 'Snap 4 candid moments in 4 minutes, then get away' });
    this.game.bus.emit('toast', { big: 'SHOOT LIVE', small: `4 minutes - hold ${HOLD_S} s per shot, finish pays ${PAY.big} dollars` });
    this.playSound();
  }

  private snap(i: number) {
    if (!this.active || i !== this.idx) return;
    const fast = this.game.time - this.spotAt < FAST_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    if (this.game.time < this.surgeUntil) {
      this.endsAt -= 10;
      this.game.bus.emit('toast', { big: 'MID-SURGE SHOT', small: 'The crowd swarmed the lens - 10 s off the clock' });
    }
    this.shots++;
    this.flashUntil = this.game.time + 0.35;
    this.game.bus.emit('cash', { amount: pay, reason: 'candid shot' });
    this.game.bus.emit('toast', { big: `SHOT ${i + 1}/4`, small: `+${pay} dollars${fast ? ' (under 40 s - double!)' : ''} - ${MOMENTS[i].label}` });
    this.playSound();
    this.idx++;
    this.spotAt = this.game.time;
    this.modelPosing = false; this.posePenalized = false;
    if (this.idx >= MOMENTS.length && !this.getaway.on) {
      this.ring.setVisible(false);
      this.setHud('');
      this.getaway.start(() => this.finish(true), () => this.finish(false));
    }
  }

  private finish(won: boolean) {
    if (!this.active) return;
    this.getaway.stop();
    this.active = false;
    this.resetRingHome();
    this.nextAt = this.game.time + 20;
    this.model.object.visible = false;
    this.modelPosing = false;
    for (const w of this.crowd) w.m.object.visible = false;
    this.setHud('');
    if (won) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'candid shot run complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'candid-shot-run' });
      this.game.bus.emit('toast', { big: 'ROLL FILLED', small: `All 4 moments - bonus +${PAY.big} dollars` });
      this.playSound();
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'candid-shot-run' });
      this.game.bus.emit('toast', { big: 'FILM EXPOSED', small: `Only ${this.shots} of 4 moments caught` });
    }
  }

  private playSound() {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private tick1Hz() {
    if (!this.active) return;
    if (this.game.time >= this.nextSurgeAt) {
      this.surges++;
      this.surgeUntil = this.game.time + SURGE_LEN;
      this.nextSurgeAt = this.game.time + SURGE_EVERY;
      this.game.bus.emit('toast', { big: 'CROWD SURGE', small: `Surge #${this.surges} - a shot in the next ${SURGE_LEN} s costs 10 s` });
    }
    // Model pose penalty: once per pose, if the player crowds within 3 m.
    if (this.modelPosing && !this.posePenalized && this.game.time < this.poseUntil) {
      const p = this.game.player.position;
      const dx = p.x - this.model.object.position.x, dz = p.z - this.model.object.position.z;
      if (dx * dx + dz * dz < 9) {
        this.posePenalized = true;
        this.endsAt -= 10;
        this.game.bus.emit('toast', { big: 'MODEL BLOCKS THE LENS', small: 'Caught within 3 m of the pose - 10 s off the clock' });
      }
    }
    const peds = (this.game as any).pedestrians?.peds as { position?: THREE.Vector3; alive?: boolean }[] | undefined;
    let n = 0;
    if (peds) {
      for (let i = 0; i < peds.length && n < 40; i++) {
        const q = peds[i];
        if (q?.alive !== false && q.position && (q.position.x - CX) ** 2 + (q.position.z - CZ) ** 2 < 1600) n++;
      }
    }
    this.cityPeds = n;
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    this.setLive(this.active);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const surging = this.active && this.game.time < this.surgeUntil;
    this.camMat.emissiveIntensity = this.game.time < this.flashUntil ? 1.4 : 0;
    this.flashMat.emissiveIntensity = this.game.time < this.flashUntil ? 2.2 : 0.2;
    // Camera watches the current moment (or the plaza when idle).
    const watch = this.active ? MOMENTS[this.idx] : { x: CX, z: CZ };
    this.cameraMesh.rotation.y = Math.atan2(watch.x - this.cameraMesh.position.x, watch.z - this.cameraMesh.position.z);

    if (!this.active) {
      if (!this.ringHome) this.resetRingHome();
      this.setHud(this.open() ? '' : 'CANDID SHOTS - closed, runs 09:00-18:00');
      if (this.open() && onFoot && this.game.time >= this.nextAt && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'candid-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: `Start a shoot - 4 moments, finish ${PAY.big} dollars, then get away`,
          act: () => this.start(),
        });
      }
      return;
    }

    if (this.game.time >= this.endsAt) { this.finish(false); return; }
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.tick1Hz(); }

    const cur = MOMENTS[this.idx];
    this.blip.x = cur.x; this.blip.z = cur.z;
    this.game.frameBlips.push(this.blip);
    this.ring.setColor(surging ? 0xff4444 : 0xffd23f);
    this.ring.set(cur.x, 0.06, cur.z, 2.5 + Math.sin(this.game.time * 3) * 0.3);
    this.ringHome = false;
    const left = Math.ceil(this.endsAt - this.game.time);
    const age = Math.floor(this.game.time - this.spotAt);
    this.setHud(`CANDID - ${left}s - shot ${this.idx + 1}/4 (${cur.label}) - ${age}s at this moment${surging ? ' - SURGE!' : ''}${this.modelPosing ? ' - MODEL POSING' : ''}`);

    if (onFoot && (p.x - cur.x) ** 2 + (p.z - cur.z) ** 2 < 12.25) {
      const fast = age < FAST_S;
      (this.game as any).interact?.offer({
        id: `candid-shot-${this.idx}`, x: cur.x, y: 1, z: cur.z, r: 3.5, priority: 5, hold: HOLD_S,
        label: `Snap ${cur.label} ${this.idx + 1}/4 - ${fast ? PAY.petty * 2 : PAY.petty} dollars${surging ? ' (surge!)' : ''}${this.modelPosing ? ' (model posing!)' : ''}`,
        act: () => this.snap(this.idx),
      });
    }

    // Crowd flows hands-free on circular paths; surge doubles their pace.
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < CROWD_NEAR * CROWD_NEAR) {
      const pace = surging ? 2.1 : 1;
      for (const w of this.crowd) {
        w.a += dt * w.speed * w.dir * pace;
        const ox = w.m.object;
        ox.position.set(CX + Math.cos(w.a) * w.r, 0, CZ + Math.sin(w.a) * w.r);
        ox.rotation.y = Math.atan2(Math.cos(w.a) * w.dir, -Math.sin(w.a) * w.dir) + (w.dir < 0 ? Math.PI : 0);
        w.m.update(dt);
      }
      // Model: walk to the current moment, pose there, then wait for the next.
      const mo = this.model.object;
      if (!this.modelPosing) {
        const tx = cur.x + 1.6, tz = cur.z + 1.6;
        const dx = tx - mo.position.x, dz = tz - mo.position.z;
        const d2 = dx * dx + dz * dz;
        if (d2 > 1.2) {
          const d = Math.sqrt(d2);
          mo.position.x += (dx / d) * dt * 2.1;
          mo.position.z += (dz / d) * dt * 2.1;
          mo.rotation.y = Math.atan2(dx, dz);
        } else {
          this.modelPosing = true;
          this.poseUntil = this.game.time + 4;
          this.posePenalized = false;
          mo.rotation.y = Math.atan2(mo.position.x - cur.x, mo.position.z - cur.z);
        }
      } else if (this.game.time >= this.poseUntil) {
        this.modelPosing = false;
      } else {
        mo.rotation.y += dt * 0.7; // pose: slow turn, lens blocked
      }
      this.model.update(dt);
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      open: this.open(), idx: this.idx, shots: this.shots, surges: this.surges,
      moments: MOMENTS.length, crowd: CROWD_N, cityPeds: this.cityPeds,
      posing: this.modelPosing, wins: this.wins,
      left: this.active ? Math.max(0, Math.ceil(this.endsAt - this.game.time)) : 0,
    };
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.active = false;
    this.hud?.remove();
    this.hud = null;
    this.ring.remove();
    for (const w of this.crowd) if (w.m.object.parent) w.m.object.parent.remove(w.m.object);
    if (this.model.object.parent) this.model.object.parent.remove(this.model.object);
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) { m.geometry?.dispose(); if (m.material === this.camMat || m.material === this.flashMat) (m.material as THREE.Material).dispose(); }
    });
    this.camMat.dispose(); this.flashMat.dispose();
    delete (this.game as any).candidShotRun;
  }
}
