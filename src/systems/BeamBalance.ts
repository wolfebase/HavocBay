import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const SX = 12, SZ = 296; // first beam, on the pavement of street x = 0
const BEAM_X = 12;
const START_Z = 282; // south approach, 14 m before the first beam
const BEAM_LEN = 14, NEAR = 300, RUN_TIME = 240;
const DECK_TOP = 0.8, DECK_T = 0.14, RAMP_LEN = 3.4;
const LEAN_MAX = 35;
// Later beams are narrower and tighter: width steps down, lean limit steps down.
const BEAM_WIDTHS = [1.5, 1.3, 1.1, 0.9];
const LEAN_LIMITS = [25, 22, 19, 16];
// Beam centres along z on the pavement. 348 skips the z = 328 road crossing (319-337).
const BEAMS = [296, 348, 370, 392];
const YELLOW = 0xffd23f, STEEL = 0x6a7078, DARK = 0x22262c, CONC = 0x9a9a96, BLACK = 0x141619, WHITE = 0xf2f0e6;

function tinted(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const n = g.attributes.position.count;
  const col = new THREE.Color(color);
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(w: number, h: number, d: number, x: number, y: number, z: number, color: number, rotZ = 0, rotX = 0): THREE.BufferGeometry {
  const g = tinted(new THREE.BoxGeometry(w, h, d), color);
  if (rotX) g.rotateX(rotX);
  if (rotZ) g.rotateZ(rotZ);
  g.translate(x, y, z);
  return g;
}

interface BeamState { done: boolean; onBeam: boolean; drops: number; maxDeg: number }

export class BeamBalance implements System {
  static anchor = { x: SX, z: SZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private car: Vehicle | null = null;
  private fallback: THREE.Group | null = null;
  private marshal: CharacterModel | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private deckMats: THREE.MeshStandardMaterial[] = [];
  private startRing: InstHandle;
  private leanMesh: THREE.Mesh;
  private leanMat = mats.uniqueBasic({ color: 0xffd23f, transparent: true, opacity: 0.85, side: THREE.DoubleSide });
  private blip: Blip = { x: BEAM_X, z: START_Z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private timeLeft = RUN_TIME;
  private lean = 0;
  private leanV = 0;
  private checkAcc = 0;
  private dropCooldown = 0;
  private states: BeamState[] = BEAMS.map(() => ({ done: false, onBeam: false, drops: 0, maxDeg: 0 }));
  private crossed = 0;
  private totalDrops = 0;
  private lastShownBeam = -1;

  constructor(private game: Game) {
    (game as any).beamBalance = this;
    this.group.name = 'beam-balance';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.build();
    this.makeMarshal();
    this.startRing = inst.add('ring', { x: BEAM_X, y: 0.06, z: START_Z, scale: 3.5, color: 0xffd23f, owner: this.group });
    const leanGeo = new THREE.PlaneGeometry(3.2, 0.5);
    this.myGeos.push(leanGeo);
    this.leanMesh = new THREE.Mesh(leanGeo, this.leanMat);
    this.leanMesh.rotation.x = -Math.PI / 2;
    this.leanMesh.position.set(BEAM_X, 0.35, START_Z);
    this.leanMesh.castShadow = false;
    this.group.add(this.leanMesh);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.ensureCar();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private beamWidth(i: number): number { return BEAM_WIDTHS[i] ?? BEAM_WIDTHS[BEAM_WIDTHS.length - 1]; }
  private leanLimit(i: number): number { return LEAN_LIMITS[i] ?? LEAN_LIMITS[LEAN_LIMITS.length - 1]; }
  private isPractice(i: number): boolean { return i === 0; } // first beam: no penalties, learn the feel

  /** One raised deck per beam, length along z, width across x (own unique vertex-colour material so a crossed / active beam can be tinted). */
  private buildDeck(cz: number, width: number) {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(width, DECK_T, BEAM_LEN, BEAM_X, DECK_TOP - DECK_T / 2, cz, YELLOW));
    for (const s of [-1, 1]) {
      parts.push(part(0.08, 0.12, BEAM_LEN, BEAM_X + s * (width / 2 + 0.03), DECK_TOP - DECK_T / 2, cz, DARK));
      parts.push(part(0.1, 0.12, BEAM_LEN - 1, BEAM_X + s * Math.max(0.28, width / 2 - 0.2), DECK_TOP - DECK_T - 0.06, cz, STEEL));
    }
    for (const side of [-1, 1]) for (let j = 0; j < 2; j++) {
      parts.push(part(width, 0.03, 0.5, BEAM_X, DECK_TOP + 0.015, cz + side * (6.1 - j * 0.62), j % 2 ? WHITE : BLACK));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mat = mats.unique({ vertexColors: true, roughness: 0.55, metalness: 0.35 });
    this.deckMats.push(mat);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  /** All trestle supports, ramps and chevrons in one merged mesh; decks sit 0.8 m up on legs, ramps slope up at both ends. */
  private buildStructure() {
    const parts: THREE.BufferGeometry[] = [];
    const rampA = Math.atan2(DECK_TOP, RAMP_LEN);
    for (let bi = 0; bi < BEAMS.length; bi++) {
      const cz = BEAMS[bi];
      const width = this.beamWidth(bi);
      const legX = Math.max(0.3, width / 2 - 0.12);
      const rampW = Math.max(1.25, width + 0.4);
      for (const off of [-5.5, 0, 5.5]) {
        for (const s of [-1, 1]) {
          parts.push(part(0.16, DECK_TOP - DECK_T, 0.16, BEAM_X + s * legX, (DECK_TOP - DECK_T) / 2, cz + off, STEEL));
          parts.push(part(0.5, 0.08, 0.5, BEAM_X + s * legX, 0.04, cz + off, CONC));
        }
        parts.push(part(width + 0.1, 0.14, 0.16, BEAM_X, 0.45, cz + off, DARK));
        parts.push(part(0.1, 1.37, 0.1, BEAM_X, 0.33, cz + off, DARK, 1.07, 0));
        parts.push(part(0.1, 1.37, 0.1, BEAM_X, 0.33, cz + off, DARK, -1.07, 0));
      }
      for (const side of [-1, 1]) {
        const highZ = cz + side * BEAM_LEN / 2;
        const toeZ = highZ - side * RAMP_LEN;
        const midZ = highZ - side * RAMP_LEN / 2;
        const rotX = -side * rampA;
        parts.push(part(rampW, 0.12, RAMP_LEN + 0.15, BEAM_X, DECK_TOP / 2, midZ, YELLOW, 0, rotX));
        for (const s of [-1, 1]) parts.push(part(0.1, 0.18, RAMP_LEN + 0.15, BEAM_X + s * (rampW / 2 + 0.05), DECK_TOP / 2 - 0.08, midZ, DARK, 0, rotX));
        for (let j = 0; j < 3; j++) {
          const d = 0.6 + j * 1.1;
          parts.push(part(rampW, 0.03, 0.5, BEAM_X, 0.07 + d * Math.sin(rampA), toeZ + side * d * Math.cos(rampA), j % 2 ? WHITE : BLACK, 0, rotX));
        }
        parts.push(part(2.6, 0.06, 3.2, BEAM_X, 0.03, toeZ - side * 1.6, 0x3a3d42));
        parts.push(part(2.6, 0.07, 0.35, BEAM_X, 0.035, toeZ - side * 0.2, YELLOW));
      }
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.4 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private build() {
    // 4 props only, on the start pavement (x = 12, z 274-280), 2 m free to walk around them.
    props.add(this.group, 'sign', { x: BEAM_X, z: 280, text: 'BEAM', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: BEAM_X, z: 278 });
    props.add(this.group, 'crates', { x: BEAM_X, z: 274, rotY: 0.3 });
    props.add(this.group, 'floodlight', { x: BEAM_X, z: 276, rotY: 0.5 });
    props.add(this.group, 'cones', { x: BEAM_X, z: 292, rotY: Math.PI / 2 });
    for (let i = 0; i < BEAMS.length; i++) this.buildDeck(BEAMS[i], this.beamWidth(i));
    this.buildStructure();
  }

  /** Real marshal on the pavement south of the first beam (x = 11, z = 282). */
  private makeMarshal() {
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('worker', false, () => 0.37)); } catch { /* default look */ }
    m.object.position.set(11, 0, START_Z);
    m.object.rotation.y = 0; // face the beams / north (+z)
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.group.add(m.object);
    this.marshal = m;
  }

  private ensureCar() {
    if (this.car && !this.car.destroyed) return;
    this.car = null;
    const spawn = (this.game as any).spawnVehicle as ((k: string, p: THREE.Vector3, y?: number, c?: number) => Vehicle) | undefined;
    if (typeof spawn === 'function') {
      try {
        this.car = spawn.call(this.game, 'sedan', new THREE.Vector3(BEAM_X, 0.9, START_Z), 0, 0xffd23f);
        return;
      } catch { this.car = null; }
    }
    if (!this.fallback) {
      const g = new THREE.Group();
      const bodyGeo = new THREE.BoxGeometry(1.8, 0.7, 4.2); this.myGeos.push(bodyGeo);
      const body = new THREE.Mesh(bodyGeo, mats.std({ color: 0xffd23f, roughness: 0.4, metalness: 0.3 }));
      body.position.y = 0.7; g.add(body);
      const cabGeo = new THREE.BoxGeometry(1.6, 0.65, 2); this.myGeos.push(cabGeo);
      const cab = new THREE.Mesh(cabGeo, mats.std({ color: 0x222831, roughness: 0.2, metalness: 0.5 }));
      cab.position.set(0, 1.3, -0.3); g.add(cab);
      g.position.set(BEAM_X, 0, START_Z); g.rotation.y = 0;
      this.group.add(g);
      this.fallback = g;
    }
  }

  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 12 && h < 19;
  }

  start() {
    if (this.active) return;
    this.startRun(true);
  }

  private startRun(force: boolean) {
    if (this.active || this.disposed || this.game.dead) return;
    if (!force && !this.openHours()) {
      this.game.hud.toast('BEAM LINE CLOSED', 'The beams run 12:00 to 19:00');
      return;
    }
    this.ensureCar();
    this.active = true;
    this.timeLeft = RUN_TIME;
    this.lean = 0; this.leanV = 0; this.checkAcc = 0; this.dropCooldown = 0;
    this.crossed = 0; this.totalDrops = 0; this.lastShownBeam = -1;
    for (const s of this.states) { s.done = false; s.onBeam = false; s.drops = 0; s.maxDeg = 0; }
    this.refreshBeams();
    this.game.bus.emit('mission', { kind: 'start', id: 'beam-balance', text: 'Cross 4 narrowing beams - first is practice' });
    this.game.hud.toast('BEAM BALANCE', 'Beam 1 is practice: no penalties. Later beams narrow and lean limits tighten');
  }

  stop() {
    if (this.active) this.game.bus.emit('mission', { kind: 'abandon', id: 'beam-balance' });
    this.active = false;
    this.setHud('');
    this.refreshBeams();
  }

  busy(): boolean { return this.active; }

  private refreshBeams() {
    for (let i = 0; i < this.deckMats.length; i++) {
      const st = this.states[i];
      this.deckMats[i].color.setHex(st.done ? 0x3cdc5a : (this.active && i === this.crossed ? 0xff7a2f : 0xffffff));
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  fixedUpdate(dt: number) {
    if (!this.active || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - SX, dz = cam.z - SZ;
    if (dx * dx + dz * dz > NEAR * NEAR) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) { this.checkAcc = 0; return; }
    const onBeam = this.states.some((s) => s.onBeam);
    if (onBeam) {
      this.leanV += (v.input.steer * v.speed * 0.35 - this.lean * 7 - this.leanV * 1.4) * dt;
    } else {
      this.leanV += (-this.lean * 4 - this.leanV * 2.2) * dt;
    }
    this.lean = Math.max(-1, Math.min(1, this.lean + this.leanV * dt));
    this.checkAcc += dt;
    this.dropCooldown = Math.max(0, this.dropCooldown - dt);
    if (this.checkAcc < 1) return;
    this.checkAcc = 0;
    if (!onBeam || this.dropCooldown > 0) return;
    const deg = Math.abs(this.lean) * LEAN_MAX;
    const cur = this.states[this.crossed];
    if (cur) cur.maxDeg = Math.max(cur.maxDeg, deg);
    // Practice beam (first): lean is tracked for the HUD but never drops a wheel or costs time.
    if (this.isPractice(this.crossed)) return;
    if (deg > this.leanLimit(this.crossed)) this.wheelDrop(v, deg);
  }

  private wheelDrop(v: Vehicle, deg: number) {
    if (this.isPractice(this.crossed)) return;
    const cur = this.states[this.crossed];
    if (cur) cur.drops++;
    this.totalDrops++;
    this.dropCooldown = 1.5;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.lean *= 0.35; this.leanV = 0;
    try {
      const lv = v.body.linvel();
      v.body.setLinvel({ x: lv.x * 0.55, y: lv.y, z: lv.z * 0.55 }, true);
    } catch { /* body busy */ }
    this.game.hud.toast('WHEEL DROPPED', `${Math.round(deg)} degrees - minus 10 seconds, slow down`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/hitLow_001.ogg', { volume: 0.5, position: v.position }); } catch { /* no audio */ }
  }

  private finish(ok: boolean) {
    this.active = false;
    if (ok && this.crossed >= BEAMS.length) {
      if (this.totalDrops === 0) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'beam balance gig' });
        this.game.hud.toast('ALL FOUR UPRIGHT', `Gig bonus +${PAY.gig} dollars`);
      } else {
        this.game.hud.toast('BEAMS DONE', `${this.crossed} crossed, ${this.totalDrops} wheel drops`);
      }
      this.game.bus.emit('mission', { kind: 'pass', id: 'beam-balance' });
    } else {
      this.game.hud.toast('OUT OF TIME', `${this.crossed} of 4 beams crossed`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'beam-balance' });
    }
    this.setHud('');
    this.refreshBeams();
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - SX, dz = cam.z - SZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      this.group.visible = false;
      if (this.lastHud) this.setHud('');
      return;
    }
    this.group.visible = true;
    if (this.marshal) this.marshal.update(dt);
    const p = this.game.player.position;
    const v = this.game.player.vehicle;

    if (!this.active) {
      if (!this.game.dead && this.openHours() && (p.x - BEAM_X) ** 2 + (p.z - START_Z) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'beam-balance-start', x: BEAM_X, y: 1, z: START_Z, r: 7, priority: 3, vehicleOk: true,
          label: `Beam balance - ${PAY.job} dollars per beam, ${PAY.gig} for all 4`,
          act: () => this.startRun(false),
        });
      }
      if (!this.game.dead && !this.openHours() && (p.x - BEAM_X) ** 2 + (p.z - START_Z) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'beam-balance-closed', x: BEAM_X, y: 1, z: START_Z, r: 7, priority: 2, vehicleOk: true,
          label: 'Beam balance - runs 12:00 to 19:00',
          act: () => this.game.hud.toast('BEAM LINE CLOSED', 'The beams run 12:00 to 19:00'),
        });
      }
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    this.blip.x = BEAM_X; this.blip.z = BEAMS[this.crossed] ?? START_Z;
    this.game.frameBlips.push(this.blip);
    if (this.crossed !== this.lastShownBeam) {
      this.lastShownBeam = this.crossed;
      this.refreshBeams();
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'beam-balance', text: `Beam ${this.crossed + 1} of 4` });
    }
    const pulse = 3.5 + Math.sin(this.game.time * 3) * 0.3;
    this.startRing.set(BEAM_X, 0.06, START_Z, pulse);
    const leanDeg = Math.round(this.lean * LEAN_MAX);
    const curLimit = this.leanLimit(Math.min(this.crossed, BEAMS.length - 1));
    const curWidth = this.beamWidth(Math.min(this.crossed, BEAMS.length - 1));
    this.leanMesh.position.x = v ? v.position.x : BEAM_X;
    this.leanMesh.position.z = v ? v.position.z : START_Z;
    this.leanMesh.rotation.z = -this.lean * 0.5;
    this.leanMat.color.setHex(this.isPractice(this.crossed) ? 0x3cdc5a : Math.abs(leanDeg) > curLimit ? 0xff4444 : Math.abs(leanDeg) > curLimit - 7 ? 0xffa02f : 0xffd23f);
    this.leanMat.opacity = v ? 0.9 : 0.35;
    if (v && !v.destroyed) this.checkBeams(v);
    this.setHud(`BEAM ${Math.min(this.crossed + 1, BEAMS.length)}/4 ${curWidth.toFixed(1)}m - ${Math.ceil(this.timeLeft)}s - LEAN ${leanDeg}/${curLimit}deg${this.isPractice(this.crossed) ? ' PRACTICE' : Math.abs(leanDeg) > curLimit ? ' - WHEEL!' : ''} - DROPS ${this.totalDrops}`);
  }

  private checkBeams(v: Vehicle) {
    const pos = v.position;
    for (let i = 0; i < BEAMS.length; i++) {
      const st = this.states[i];
      if (st.done || i !== this.crossed) continue;
      const inside = Math.abs(pos.z - BEAMS[i]) <= BEAM_LEN / 2 && Math.abs(pos.x - BEAM_X) < 2.2;
      if (inside && !st.onBeam) {
        st.onBeam = true;
        this.game.hud.toast(`BEAM ${i + 1} - ${this.beamWidth(i).toFixed(1)}m`, this.isPractice(i) ? 'Practice beam - no penalties, feel the lean' : `Small nudges only - past ${this.leanLimit(i)} degrees, or off the edge, drops a wheel`);
      }
      // On a narrowing beam, straying past the deck edge drops a wheel (practice beam exempt).
      if (inside && st.onBeam && !this.isPractice(i) && this.dropCooldown <= 0 && Math.abs(pos.x - BEAM_X) > this.beamWidth(i) / 2 + 0.55) {
        this.wheelDrop(v, Math.max(Math.abs(this.lean) * LEAN_MAX, this.leanLimit(i) + 1));
      }
      if (!inside && st.onBeam) {
        st.onBeam = false; st.done = true; this.crossed = i + 1;
        // Practice beam always pays: no drops are possible, so it only teaches the feel.
        if (this.isPractice(i) || (st.drops === 0 && st.maxDeg <= this.leanLimit(i))) {
          this.game.bus.emit('cash', { amount: PAY.job, reason: 'beam crossed upright' });
          this.game.hud.toast(`BEAM ${i + 1} UPRIGHT`, `+${PAY.job} dollars`);
        } else {
          this.game.hud.toast(`BEAM ${i + 1} DONE`, st.drops > 0 ? `${st.drops} wheel drop(s) - no pay` : 'Lean peaked - no pay');
        }
        if (this.crossed >= BEAMS.length) this.finish(true);
        return;
      }
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, crossed: this.crossed, drops: this.totalDrops, leanDeg: Math.round(this.lean * LEAN_MAX), leanLimit: this.leanLimit(Math.min(this.crossed, BEAMS.length - 1)), beamWidth: this.beamWidth(Math.min(this.crossed, BEAMS.length - 1)), practice: this.isPractice(this.crossed), widths: BEAM_WIDTHS, leanLimits: LEAN_LIMITS, timeLeft: Math.ceil(this.timeLeft), car: !!this.car && !this.car.destroyed };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    for (const m of this.deckMats) m.dispose();
    this.deckMats.length = 0;
    if (this.marshal) { this.group.remove(this.marshal.object); this.marshal = null; }
    this.startRing.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.leanMat.dispose();
    delete (this.game as any).beamBalance;
  }
}
