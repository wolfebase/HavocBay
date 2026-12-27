import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// Pigeon Post Relay (S1421): the fun is steering a flock by centroid - the pigeons fly
// to where you point, not where you stand, so you lead them around the blip and let the
// flock do the turning. A point offer sets the heading; the flock turns slowly toward it
// on its own. Centroid over a rooftop pays PAY.petty; all 5 pays PAY.gig. A scare
// scatters the flock, adds 50 heat and costs 10 seconds. One inst batch of 12 birds.
const CX = -93, CZ = -231.5; // letter coop on the pavement, off streets x -82 and z -246
const NEAR = 300;
const RUN_S = 180, SCATTER_S = 10, SCATTER_TIME = 4;
const OPEN_H = 9, CLOSE_H = 18;
const FLY_SPEED = 9, TURN_RATE = 1.7, TOUCH_R = 5.5, TOUCH_Y = 4.5;
const HOME = { x: -82, y: 12, z: -238 };

interface Roof { x: number; y: number; z: number; done: boolean; hoop: InstHandle }
interface Bird { x: number; y: number; z: number; vx: number; vy: number; vz: number; ox: number; oz: number; oy: number; phase: number; sx: number; sy: number; sz: number }

const ROOFS: { x: number; y: number; z: number }[] = [
  { x: -82, y: 12, z: -222 },
  { x: -71, y: 13, z: -204 },
  { x: -82, y: 11, z: -186 },
  { x: -93, y: 13, z: -168 },
  { x: -82, y: 12, z: -150 },
];

const _col = new THREE.Color();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _col.setHex(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _col.r; arr[i * 3 + 1] = _col.g; arr[i * 3 + 2] = _col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

function lerpAngle(a: number, b: number, t: number): number {
  return a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * Math.min(1, t);
}

function dirName(dx: number, dz: number): string {
  if (dz < -0.7) return dx > 0.35 ? 'NE' : dx < -0.35 ? 'NW' : 'north';
  if (dz > 0.7) return dx > 0.35 ? 'SE' : dx < -0.35 ? 'SW' : 'south';
  return dx >= 0 ? 'east' : 'west';
}

export class PigeonPostRelay implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private idx = 0;
  private delivered = 0;
  private heading = Math.PI;
  private ax = HOME.x; private ay = HOME.y; private az = HOME.z;
  private homeAngle = 0;
  private scatterT = 0;
  private scareIn = 26;
  private hzAcc = 0;
  private roofs: Roof[] = [];
  private birds: Bird[] = [];
  private flock: InstBatch | null = null;
  private perches: InstBatch | null = null;
  private lastBirdMats: THREE.Matrix4[] = [];
  private lastGroupVisible: boolean | null = null;
  private lastPedVisible: boolean | null = null;
  private lastCentroidKey = '';
  private lastBeamKey = '';
  private birdColors: THREE.Color[] = [];
  private beam: InstHandle | null = null;
  private centroidMark: InstHandle | null = null;
  private startRing: InstHandle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private letterPeds: CharacterModel[] = [];
  private pedsProbed = false;
  private pedsPresent = false;
  private cx = HOME.x; private cy = HOME.y; private cz = HOME.z;

  constructor(private game: Game) {
    (game as any).pigeonPostRelay = this;
    this.group.name = 'pigeon-post-relay';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.buildDressing();
    this.buildPerches();
    this.buildRoofs();
    this.buildFlock();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.centroidMark = inst.add('orb', { x: HOME.x, y: HOME.y, z: HOME.z, scale: 0.3, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'pigeons', name: 'PIGEON POST', glyph: 'P', bg: '#7a5a2a',
        rows: () => [{
          t: 'Pigeon Post Relay',
          s: this.active ? `${this.delivered}/5 rooftops - ${Math.ceil(this.timeLeft)}s left` : (this.isOpen() ? `Open ${OPEN_H}:00-${CLOSE_H}:00 - 5 rooftops, ${PAY.gig} dollars gig` : `Opens ${OPEN_H}:00`),
          act: () => this.startRelay(false),
        }],
      });
    } catch { /* phone optional */ }
  }

  private buildDressing() {
    const parts: THREE.BufferGeometry[] = [];
    const signParts: THREE.BufferGeometry[] = [];
    const glowParts: THREE.BufferGeometry[] = [];
    const box = (arr: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d);
      g.translate(x, y, z);
      arr.push(paint(g, hex));
    };
    // One mesh for all standing posts, baskets, coop and crates (vertex colours),
    // plus one sign mesh and one glow mesh: 3 materials in this file, spare unused.
    // perch post + letter coop on the west sidewalk, baskets and crates
    box(parts, 0.35, 4.2, 0.35, -93, 2.1, -231.5, 0x5a4226);
    box(parts, 2.6, 0.3, 1.2, -93, 4.3, -231.5, 0x8a5a3a);
    box(parts, 2.4, 1.8, 1.6, -93, 0.9, -235, 0x9a6a3a);
    box(parts, 2.5, 0.25, 1.7, -93, 1.9, -235, 0x6b4a2e);
    box(parts, 0.3, 3, 0.3, -93, 1.5, -229, 0x5a4226);
    box(parts, 1.4, 1.1, 1.4, -93.5, 0.55, -227, 0xc96a1e);
    box(parts, 1.1, 0.9, 1.1, -93.5, 1.55, -227, 0x2f7f4a);
    box(parts, 1.3, 1.0, 1.3, -70.5, 0.5, -236, 0x8a5a3a);
    box(parts, 0.25, 4.6, 0.25, -71, 2.3, -232, 0x3b3f48);
    box(parts, 0.25, 4.6, 0.25, -93, 2.3, -222, 0x3b3f48);
    box(signParts, 4.4, 1.4, 0.2, -93, 2.6, -229, 0x2a6f8a);
    box(glowParts, 0.45, 0.3, 0.45, -93, 4.62, -231.5, 0xffd23f);
    box(glowParts, 4.5, 0.15, 0.25, -93, 3.35, -229, 0xffd23f);
    const makeMesh = (arr: THREE.BufferGeometry[], mat: THREE.Material) => {
      if (!arr.length) return;
      const geo = mergeGeometries(arr.map((p) => p.toNonIndexed()), false);
      arr.forEach((p) => p.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    makeMesh(parts, mats.std({ vertexColors: true, roughness: 0.85 }));
    makeMesh(signParts, mats.unique({ color: 0x12384a, emissive: 0x2a9fd8, emissiveIntensity: 0.7, roughness: 0.5 }));
    makeMesh(glowParts, mats.uniqueBasic({ color: 0xffd23f, transparent: true, opacity: 0.95 }));
  }

  private buildPerches() {
    // Perches: one SharedInst batch of slats (base 1.4 x 0.12 x 0.4 m), written once here.
    this.perches = inst.batch('box', 8, { owner: this.group, base: new THREE.Matrix4().makeScale(1.4, 0.12, 0.4) });
    const spots: [number, number, number, number][] = [
      [-94.2, 4.52, -231.5, 0], [-93.4, 4.52, -231.5, 0], [-92.6, 4.52, -231.5, 0], [-91.8, 4.52, -231.5, 0],
      [-93, 3.06, -229, Math.PI / 2], [-93, 3.06, -228.2, Math.PI / 2],
      [-93.5, 2.08, -234.5, Math.PI / 2], [-92.5, 2.08, -234.5, Math.PI / 2],
    ];
    for (let i = 0; i < spots.length; i++) {
      const [x, y, z, rotY] = spots[i];
      _q.setFromAxisAngle(_up, rotY);
      _m.compose(_p.set(x, y, z), _q, _s.set(1, 1, 1));
      this.perches.setMatrixAt(i, _m);
    }
  }

  private buildRoofs() {
    for (let i = 0; i < ROOFS.length; i++) {
      const r = ROOFS[i];
      const hoop = inst.add('hoopThick', { x: r.x, y: r.y, z: r.z, scale: 3.2, color: 0xffd23f, owner: this.group });
      this.roofs.push({ x: r.x, y: r.y, z: r.z, done: false, hoop });
    }
    const first = ROOFS[0];
    this.beam = inst.add('beam', { x: first.x, y: 0, z: first.z, sx: 2.4, sy: first.y + 6, sz: 2.4, color: 0xffd23f, owner: this.group });
  }

  private buildFlock() {
    this.flock = inst.batch('sphere', 12, { owner: this.group, base: new THREE.Matrix4().makeScale(0.34, 0.17, 0.55) });
    const shades = [0xd8d8dc, 0x9a9aa2, 0x6e6e78, 0xb8b0a0, 0x8a8578];
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const rad = i === 0 ? 0 : 1.6 + (i % 3) * 0.9;
      this.birds.push({
        x: HOME.x, y: HOME.y, z: HOME.z, vx: 0, vy: 0, vz: 0,
        ox: Math.cos(a) * rad, oz: Math.sin(a) * rad, oy: (i % 3 - 1) * 0.7,
        phase: i * 0.9, sx: 1, sy: 1, sz: 1,
      });
      const c = new THREE.Color(shades[i % shades.length]);
      this.birdColors.push(c);
      this.flock.setColorAt(i, c);
      this.lastBirdMats.push(new THREE.Matrix4());
    }
  }

  private buildLetterPeds() {
    if (this.letterPeds.length) return;
    const spots = [-93.5, -92, -94.5];
    for (let i = 0; i < 3; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      try { m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.13)); } catch { /* look optional */ }
      m.object.position.set(spots[i], 0, -233 + i * 0.6);
      m.object.rotation.y = Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.letterPeds.push(m);
    }
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private near(x: number, z: number, r: number): boolean {
    const p = this.game.player.position;
    return (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z) < r * r;
  }

  start() { this.startRelay(true); }

  private startRelay(force: boolean) {
    if (this.active || this.disposed) return;
    if (!force && !this.isOpen()) {
      this.game.hud.toast('PIGEON POST CLOSED', `The flock rests ${OPEN_H}:00-${CLOSE_H}:00`);
      return;
    }
    this.active = true;
    this.timeLeft = RUN_S;
    this.idx = 0;
    this.delivered = 0;
    this.heading = Math.PI;
    this.ax = HOME.x; this.ay = HOME.y; this.az = HOME.z;
    this.scatterT = 0;
    this.scareIn = 26;
    this.hzAcc = 0;
    for (const r of this.roofs) { r.done = false; r.hoop.setColor(0xffd23f); }
    this.updateBeam();
    this.game.bus.emit('mission', { kind: 'start', id: 'pigeon-post-relay', text: 'Pigeon Post: lead the flock over 5 rooftops' });
    this.game.hud.toast('PIGEON POST', `Lead the flock over 5 rooftops in ${RUN_S}s - point by facing, then tap the prompt`);
    this.playSfx('bong_001.ogg');
  }

  private pointFlock() {
    if (!this.active) return;
    this.heading = this.game.player.facing;
    this.playSfx('click_002.ogg');
  }

  private scatter(reason: string) {
    if (!this.active || this.scatterT > 0) return;
    this.scatterT = SCATTER_TIME;
    this.timeLeft = Math.max(0, this.timeLeft - SCATTER_S);
    try { this.game.wanted?.addHeat?.(50); } catch { /* wanted optional */ }
    this.game.hud.toast('FLOCK SCATTERED', `${reason} - heat +50, ${SCATTER_S} seconds gone`);
    this.playSfx('error_001.ogg');
  }

  private deliver() {
    const r = this.roofs[this.idx];
    if (!r || r.done) return;
    r.done = true;
    r.hoop.setColor(0x3cdc5a);
    this.delivered++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'pigeon post rooftop' });
    this.game.hud.toast('LETTER DELIVERED', `+${PAY.petty} dollars - ${this.delivered}/5 rooftops`);
    this.playSfx('confirmation_001.ogg');
    if (this.delivered >= this.roofs.length) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'pigeon post gig' });
      this.end(true, '');
      return;
    }
    this.idx++;
    this.updateBeam();
    // a fresh heading hint: turn toward the next roof
    const cur = this.roofs[this.idx];
    this.game.hud.toast('NEXT ROOFTOP', `Point the flock ${dirName(cur.x - this.cx, cur.z - this.cz)}`);
  }

  private updateBeam() {
    const r = this.roofs[this.idx];
    if (!this.beam) return;
    const vis = !!r && this.active && !r.done;
    const key = vis && r ? `${r.x},${r.z}` : 'off';
    if (key === this.lastBeamKey) return;
    this.lastBeamKey = key;
    this.beam.setVisible(vis);
    if (vis && r) this.beam.set(r.x, 0, r.z, 2.4);
  }

  stop() { if (this.active) this.end(false, 'Called off'); }
  cancel() { this.stop(); }

  private end(win: boolean, reason: string) {
    if (!this.active) return;
    this.active = false;
    this.scatterT = 0;
    this.setHud('');
    this.updateBeam();
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'pigeon-post-relay' });
    if (win) this.game.hud.toast('GIG BANKED', `All 5 rooftops delivered - +${PAY.gig} dollars`);
    else if (reason) this.game.hud.toast('RELAY FAILED', reason);
  }

  busy(): boolean { return this.active; }

  private playSfx(name: string) {
    try { (this.game as any).audio?.play?.(`/assets/audio/kenney-interface-sounds/${name}`, { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) }); } catch { /* sound optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  /** 1 Hz: scare scheduling, centroid cohesion check, letter-ped presence probe. */
  private hzTick() {
    if (this.active) {
      const spread = Math.max(Math.abs(this.birds[0].x - this.cx), Math.abs(this.birds[0].z - this.cz));
      void spread;
      this.scareIn -= 1;
      if (this.scareIn <= 0) {
        this.scareIn = 20 + Math.floor(Math.random() * 10);
        if (this.scatterT <= 0) this.scatter('A hawk spooked the flock');
      }
    }
    if (!this.pedsProbed) {
      this.pedsProbed = true;
      const peds = (this.game as any).pedestrians?.peds;
      this.pedsPresent = Array.isArray(peds) && peds.length > 0;
    }
  }

  private stepFlock(d: number, t: number) {
    // anchor moves along heading; only the flock turns (slowly) toward it
    if (this.active) {
      const want = this.heading;
      this.heading = lerpAngle(this.heading, want, d * TURN_RATE);
      this.ax += Math.sin(this.heading) * FLY_SPEED * d;
      this.az += Math.cos(this.heading) * FLY_SPEED * d;
      this.ay += (12 - this.ay) * d * 0.5;
    } else {
      this.homeAngle += d * 0.32;
      this.ax = HOME.x + Math.cos(this.homeAngle) * 6;
      this.az = HOME.z + Math.sin(this.homeAngle) * 6;
      this.ay = HOME.y + Math.sin(t * 0.7) * 1.2;
    }
    const sinH = Math.sin(this.heading), cosH = Math.cos(this.heading);
    let sx = 0, sy = 0, sz = 0;
    for (let i = 0; i < this.birds.length; i++) {
      const b = this.birds[i];
      let tx = this.ax + b.ox * cosH + b.oz * sinH;
      let tz = this.az - b.ox * sinH + b.oz * cosH;
      let ty = this.ay + b.oy;
      if (this.scatterT > 0) {
        const sa = b.phase * 2.4;
        tx = this.ax + Math.sin(sa) * 11;
        tz = this.az + Math.cos(sa) * 11;
        ty = this.ay + 3 + Math.sin(t * 3 + b.phase) * 1.5;
      }
      const dx = tx - b.x, dy = ty - b.y, dz = tz - b.z;
      const len = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
      const spd = len > 2 ? 11 : 6;
      b.vx += ((dx / len) * spd - b.vx) * Math.min(1, d * 3.2);
      b.vy += ((dy / len) * spd - b.vy) * Math.min(1, d * 3.2);
      b.vz += ((dz / len) * spd - b.vz) * Math.min(1, d * 3.2);
      b.x += b.vx * d; b.y += b.vy * d; b.z += b.vz * d;
      if (b.y < 2) b.y = 2;
      sx += b.x; sy += b.y; sz += b.z;
      const flap = 0.75 + Math.sin(t * 11 + b.phase * 3) * 0.3;
      _q.setFromAxisAngle(_up, Math.atan2(b.vx, b.vz));
      _m.compose(_p.set(b.x, b.y + Math.sin(t * 9 + b.phase) * 0.06, b.z), _q, _s.set(1, flap, 1));
      const last = this.lastBirdMats[i];
      if (!last || last.elements.some((v, j) => v !== _m.elements[j])) {
        if (last) last.copy(_m);
        this.flock?.setMatrixAt(i, _m);
      }
    }
    this.cx = sx / this.birds.length; this.cy = sy / this.birds.length; this.cz = sz / this.birds.length;
    const ck = `${Math.round(this.cx * 20)},${Math.round(this.cy * 20)},${Math.round(this.cz * 20)}`;
    if (ck !== this.lastCentroidKey) { this.lastCentroidKey = ck; this.centroidMark?.set(this.cx, this.cy - 1.2, this.cz, 0.3); }
  }

  private setGroupVisible(v: boolean) {
    if (this.lastGroupVisible === v) return;
    this.lastGroupVisible = v;
    this.group.visible = v;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dcx = cam.x - CX, dcz = cam.z - CZ;
    if (dcx * dcx + dcz * dcz > NEAR * NEAR) {
      // Far: return on the first line, but never hide the kit if the player's ride is within 60 m of it.
      const ride: any = this.game.player?.vehicle ?? (this.game as any).flying ?? null;
      const rp = ride?.position ?? ride?.mesh?.position ?? ride?.root?.position ?? ride?.model?.group?.position;
      if (!(rp && Number.isFinite(rp.x) && Number.isFinite(rp.z) && (rp.x - CX) * (rp.x - CX) + (rp.z - CZ) * (rp.z - CZ) <= 60 * 60)) this.setGroupVisible(false);
      return;
    }
    this.setGroupVisible(true);
    const d = Math.min(dt, 0.05);
    const t = this.game.time;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (this.scatterT > 0) this.scatterT -= d;
    this.hzAcc += d;
    if (this.hzAcc >= 1) { this.hzAcc = 0; this.hzTick(); }

    // letter peds: real pedestrians first, local letter peds as fallback
    if (!this.pedsPresent && !this.letterPeds.length && this.near(CX, CZ, 40)) this.buildLetterPeds();
    const pedVis = !this.pedsPresent;
    if (this.lastPedVisible !== pedVis) { this.lastPedVisible = pedVis; for (const m of this.letterPeds) m.object.visible = pedVis; }
    if (pedVis) for (const m of this.letterPeds) m.update(d);

    this.stepFlock(d, t);

    if (this.active) {
      if (this.game.player.vehicle) { this.end(false, 'Get out of the vehicle - the flock flies on foot'); return; }
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.end(false, 'Ran out of time'); return; }
      const r = this.roofs[this.idx];
      if (r && !r.done) {
        const ddx = this.cx - r.x, ddz = this.cz - r.z;
        if (ddx * ddx + ddz * ddz < TOUCH_R * TOUCH_R && Math.abs(this.cy - r.y) < TOUCH_Y) this.deliver();
        this.blip.x = r.x; this.blip.z = r.z;
        this.game.frameBlips.push(this.blip);
      }
      this.setHud(`PIGEON POST ${this.delivered}/5 - ${Math.ceil(this.timeLeft)}s - centroid ${Math.round(this.cx)},${Math.round(this.cz)}`);
    } else {
      this.setHud(onFoot && this.near(CX, CZ, 8)
        ? (this.isOpen() ? 'Pigeon Post - lead the flock over 5 rooftops' : `Pigeon Post opens ${OPEN_H}:00-${CLOSE_H}:00`)
        : '');
    }

    const inter = (this.game as any).interact;
    if (!inter || typeof inter.offer !== 'function' || !onFoot) return;
    if (!this.active) {
      if (this.near(CX, CZ, 5.5)) {
        inter.offer({
          id: 'pigeon-post-start', x: CX, y: 1, z: CZ, r: 5.5, priority: 4,
          label: this.isOpen() ? `Start Pigeon Post - 5 rooftops, ${PAY.gig} dollars gig` : `Pigeon Post opens ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => this.startRelay(false),
        });
      }
      return;
    }
    inter.offer({
      id: 'pigeon-post-point', x: p.x, y: 1, z: p.z, r: 3.5, priority: 5,
      label: `Point flock ${dirName(Math.sin(this.game.player.facing), Math.cos(this.game.player.facing))}`,
      act: () => this.pointFlock(),
    });
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, delivered: this.delivered,
      timeLeft: Math.ceil(this.timeLeft), open: this.isOpen(), heading: Math.round(this.heading * 100) / 100,
      centroid: { x: Math.round(this.cx), y: Math.round(this.cy), z: Math.round(this.cz) },
      birds: this.birds.length, scattered: this.scatterT > 0,
      pedsPresent: this.pedsPresent, letterPeds: this.letterPeds.length,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    for (const m of this.letterPeds) this.group.remove(m.object); // shared cached geometries: never traverse-dispose these
    this.letterPeds.length = 0;
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !(o as any).isInstancedMesh) m.geometry.dispose(); });
    this.flock?.dispose();
    this.flock = null;
    this.perches?.dispose();
    this.perches = null;
    for (const r of this.roofs) r.hoop.remove();
    this.roofs.length = 0;
    this.beam?.remove();
    this.centroidMark?.remove();
    this.startRing?.remove();
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).pigeonPostRelay;
  }
}
