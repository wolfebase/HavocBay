/**
 * S3713 - Wake Ski Timing, rebuilt as a steel ski gate on the west quay.
 * Quay strip at (-630, -217), ground y 0, flat: two steel posts carry a
 * timing lamp over the shore, a canvas stall, lamp, crates, cones and a
 * floodlight dress the quay. West of the quay the sea run loops a real
 * speedboat (BoatModel) around (-720, -217); a skier trails its wake and
 * the crest rings sit on the sea run only.
 * The fun is: the timing lamp is the gate - a crest only counts while the
 * lamp is green, so you ski on the green, not on the wake. 4 clean crests
 * in 5 minutes pays PAY.gig; a red-lamp crest, a trough drag or a missed
 * green break costs 10 s off the clock. Hours 10:00-18:00. Steer with A/D
 * or the tap nudge offer, jump with the tap offer.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { buildBoatModel } from '../entities/BoatModel';
import { BOAT_DEFS } from '../entities/Boat';
import { PAY } from './Bank';

const CX = -630, CZ = -217; // quay / gate
const BX = -720, BZ = -217; // sea run centre, open water west of the quay
const NEAR = 300, RUN_S = 300, GOAL = 4, LOOP_R = 34, TRAIL = 9;
const CREST_W = 2.4, TROUGH_D = 3.6, BREAK_EVERY = 8, BREAK_WIN = 3.5;
const GREEN_S = 4, RED_S = 3; // timing lamp cycle: 4 s green, 3 s red
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry { return g.index ? g.toNonIndexed() : g; }
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const p = g.attributes.position as THREE.BufferAttribute, c = new THREE.Color(hex), a = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function cylX(r: number, len: number): THREE.BufferGeometry { const g = new THREE.CylinderGeometry(r, r, len, 10); g.rotateZ(Math.PI / 2); return g; }
function cylZ(r: number, len: number): THREE.BufferGeometry { const g = new THREE.CylinderGeometry(r, r, len, 10); g.rotateX(Math.PI / 2); return g; }

export class WakeSkiTiming implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // gate / boat / skier / skis / crest rings: run only, SKI sign + ring stay at rest
  private boat!: THREE.Group;
  private skier!: THREE.Group;
  private lampMat: THREE.MeshStandardMaterial;
  private crest!: InstBatch;
  private startRing: InstHandle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private waterY = -0.6;
  private geos: THREE.BufferGeometry[] = [];
  private boatA = 0; // loop angle
  private lat = 0; // skier lateral offset from the boat line
  private crestLat = 0;
  private runT = 0;
  private timeLeft = RUN_S;
  private crests = 0;
  private breakT = BREAK_EVERY; // counts down to the next crest break
  private troughCd = 0;
  private checkAcc = 0;
  private nudgeT = 0;
  private nudgeCycle = 0;
  private windS = 2;
  private windA = 0.6;
  private sway = 0;
  private lampT = GREEN_S; // seconds left in the current lamp phase
  private lampGreen = true;

  constructor(private game: Game) {
    (game as any).wakeSkiTiming = this;
    this.lampMat = mats.unique({ color: 0x111111, emissive: 0x2bff6a, emissiveIntensity: 1.2, roughness: 0.4 });
    this.group.name = 'wake-ski-timing';
    this.group.userData.noCull = true;
    this.group.add(this.runGroup);
    this.runGroup.visible = false;
    this.build();
    this.startRing = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.crest = inst.batch('ring', 6, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(1.6, 1.6, 1.6) });
    this.crest.visible = false;
    this.game.gfx.scene.add(this.group);
    const hud = document.createElement('div');
    hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(hud);
    this.hud = hud;
    this.registerPhone();
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 18; }
  busy(): boolean { return this.active; }

  private build() {
    // Quay dressing: exactly six PropKit props, all on the quay strip (y 0).
    props.add(this.group, 'sign', { x: CX, y: 0, z: CZ, rotY: Math.PI / 2, text: 'SKI', color: 0x2fd8ff });
    props.add(this.runGroup, 'stall', { x: CX + 6, y: 0, z: CZ + 9, rotY: Math.PI / 2, text: 'WAKE SKI', color: 0x2f8f5b });
    props.add(this.runGroup, 'lamp', { x: CX + 7, y: 0, z: CZ - 3 });
    props.add(this.runGroup, 'crates', { x: CX + 5, y: 0, z: CZ - 9, rotY: 0.3 });
    props.add(this.runGroup, 'cones', { x: CX + 1, y: 0, z: CZ - 6, rotY: Math.PI / 2 });
    props.add(this.runGroup, 'floodlight', { x: CX - 3, y: 0, z: CZ - 7, rotY: Math.PI / 2, color: 0x2fd8ff });
    // Steel gate: two quay posts, crossbars and diagonal braces merged into
    // one vertex-coloured mesh; timing lamp + gate lamp share one unique
    // emissive material so both breathe / cycle together.
    const parts: THREE.BufferGeometry[] = [];
    for (const s of [-1, 1]) {
      const post = flat(new THREE.CylinderGeometry(0.12, 0.16, 3.4, 10)); post.translate(CX, 1.7, CZ + s * 3.5); parts.push(tint(post, 0x9aa3ab));
      const foot = flat(new THREE.BoxGeometry(0.7, 0.18, 0.7)); foot.translate(CX, 0.09, CZ + s * 3.5); parts.push(tint(foot, 0x3c454d));
      const cap = flat(new THREE.CylinderGeometry(0.2, 0.2, 0.12, 10)); cap.translate(CX, 3.46, CZ + s * 3.5); parts.push(tint(cap, 0x2fd8ff));
      const brace = flat(cylX(0.06, 3.0)); brace.rotateY(Math.PI / 2); brace.translate(CX, 1.5, CZ + s * 2.0); parts.push(tint(brace, 0x6d7880));
    }
    const bar = flat(cylZ(0.1, 7.6)); bar.translate(CX, 3.2, CZ); parts.push(tint(bar, 0xb9c2c9));
    const bar2 = flat(cylZ(0.08, 7.6)); bar2.translate(CX, 2.2, CZ); parts.push(tint(bar2, 0x6d7880));
    const housing = flat(new THREE.BoxGeometry(0.7, 0.6, 1.1)); housing.translate(CX + 0.15, 3.65, CZ); parts.push(tint(housing, 0x232a30));
    const gGeo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (gGeo) {
      this.geos.push(gGeo);
      const gate = new THREE.Mesh(gGeo, mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.75 }));
      gate.castShadow = false; gate.userData.hero = true;
      this.runGroup.add(gate);
    }
    const dome = new THREE.Mesh(new THREE.SphereGeometry(0.34, 14, 10, 0, Math.PI * 2, 0, Math.PI / 2), this.lampMat);
    dome.position.set(CX + 0.55, 3.65, CZ); dome.rotation.z = -Math.PI / 2; dome.castShadow = false;
    this.runGroup.add(dome);
    const gateLamp = new THREE.Mesh(new THREE.SphereGeometry(0.2, 12, 8), this.lampMat);
    gateLamp.position.set(CX + 0.2, 3.2, CZ); gateLamp.castShadow = false;
    this.runGroup.add(gateLamp);
    // Real speedboat (BoatModel, not boxes), driven kinematically on the sea run.
    try {
      const def = BOAT_DEFS.find((d) => d.id === 'speed-h') ?? BOAT_DEFS[0];
      this.boat = buildBoatModel(def.style, def.l, def.w).group;
      this.boat.castShadow = false; this.boat.visible = false;
      this.runGroup.add(this.boat);
    } catch { this.boat = new THREE.Group(); this.boat.visible = false; }
    // Skier: body, head, legs, two skis - merged, vertex colours.
    const sp: THREE.BufferGeometry[] = [];
    const torso = flat(new THREE.BoxGeometry(0.55, 0.8, 0.35)); torso.translate(0, 1.15, 0); sp.push(tint(torso, 0x2f8f5b));
    const head = flat(new THREE.SphereGeometry(0.22, 10, 8)); head.translate(0, 1.75, 0); sp.push(tint(head, 0xe8b58a));
    const helmet = flat(new THREE.SphereGeometry(0.26, 10, 6, 0, Math.PI * 2, 0, 1.2)); helmet.translate(0, 1.78, 0); sp.push(tint(helmet, 0xffd23f));
    const legL = flat(new THREE.BoxGeometry(0.16, 0.8, 0.16)); legL.translate(-0.14, 0.4, 0); sp.push(tint(legL, 0x24344d));
    const legR = flat(new THREE.BoxGeometry(0.16, 0.8, 0.16)); legR.translate(0.14, 0.4, 0); sp.push(tint(legR, 0x24344d));
    const skiL = flat(new THREE.BoxGeometry(0.14, 0.05, 2.4)); skiL.translate(-0.14, 0.03, 0); sp.push(tint(skiL, 0xff5a2a));
    const skiR = flat(new THREE.BoxGeometry(0.14, 0.05, 2.4)); skiR.translate(0.14, 0.03, 0); sp.push(tint(skiR, 0xff5a2a));
    const sGeo = mergeGeometries(sp, false);
    sp.forEach((p) => p.dispose());
    this.skier = new THREE.Group();
    if (sGeo) {
      this.geos.push(sGeo);
      const mesh = new THREE.Mesh(sGeo, mats.std({ vertexColors: true, roughness: 0.7 }));
      mesh.castShadow = false;
      this.skier.add(mesh);
    }
    this.skier.visible = false;
    this.runGroup.add(this.skier);
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    phone.registerApp({
      key: 'wake-ski', name: 'WAKE SKI', glyph: 'W', bg: '#2f8f5b',
      rows: () => [
        { t: 'Wake Ski Timing', s: this.active ? `Crest ${this.crests}/${GOAL} - ${Math.ceil(this.timeLeft)}s left, lamp ${this.lampGreen ? 'GREEN' : 'RED'}` : this.open() ? `Open 10:00-18:00 - 4 clean crests pays ${PAY.gig} dollars` : 'Closed - opens 10:00', c: '#ffd23f' },
        { t: 'Start a run', s: this.active ? 'Already skiing' : `${PAY.gig} dollars`, act: () => this.start() },
      ],
    });
  }

  private windSample() {
    const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    if (w) {
      const s = Math.hypot(w.x, w.z);
      if (s > 0.05) { this.windA = Math.atan2(w.z, w.x); this.windS = Math.min(7, Math.max(1, s)); }
    } else {
      this.windS = 2.5 + Math.sin(this.game.time * 0.05) * 1.2;
    }
  }
  private rainOn(): boolean { return ((this.game as any).weather?.cur?.rain ?? 0) > 0.4; }

  /** Advance the timing lamp: 4 s green, 3 s red. Both lamp domes breathe. */
  private tickLamp(d: number) {
    this.lampT -= d;
    if (this.lampT <= 0) {
      this.lampGreen = !this.lampGreen;
      this.lampT = this.lampGreen ? GREEN_S : RED_S;
      this.lampMat.emissive.setHex(this.lampGreen ? 0x2bff6a : 0xff3524);
    }
    this.lampMat.emissiveIntensity = 0.95 + Math.sin(this.sway * 3.2) * 0.4;
  }

  start() {
    if (this.disposed || this.active || !this.open() || this.game.dead) return;
    this.active = true; this.runGroup.visible = true; this.crest.visible = true; if (this.boat) this.boat.visible = true; this.skier.visible = true; this.runT = 0; this.timeLeft = RUN_S; this.crests = 0;
    this.lat = 0; this.breakT = BREAK_EVERY + 2; this.troughCd = 0; this.checkAcc = 0; this.nudgeT = 0;
    this.lampGreen = true; this.lampT = GREEN_S; this.lampMat.emissive.setHex(0x2bff6a);
    this.windSample();
    this.game.bus.emit('mission', { kind: 'start', id: 'wake-ski-timing', text: 'Ride 4 wake crests on the green lamp' });
    this.game.hud.toast('WAKE SKI', `Chase the crest - jump it on the GREEN lamp, ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* no audio */ }
  }

  stop() { if (this.active) this.finish(false, 'Run called off'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private finish(win: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.runGroup.visible = false;
    this.crest.visible = false; if (this.boat) this.boat.visible = false; this.skier.visible = false;
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'wake ski timing' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'wake-ski-timing' });
      this.game.hud.toast('ALL 4 CRESTS RIDDEN', `+${PAY.gig} dollars`);
    } else {
      const pay = this.crests * 50;
      if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'wake ski crests' });
      this.game.bus.emit('mission', { kind: 'fail', id: 'wake-ski-timing' });
      this.game.hud.toast('RUN OVER', `${why} - ${this.crests}/${GOAL} crests${pay ? `, +${pay} dollars` : ''}`);
    }
    this.setHud('');
  }

  private onCrest(): boolean { return Math.abs(this.lat - this.crestLat) <= (this.rainOn() ? CREST_W - 0.4 : CREST_W); }

  private jump() {
    if (!this.active) return;
    if (this.breakT > BREAK_WIN) { this.game.hud.toast('TOO EARLY', 'Wait for the crest to break'); return; }
    if (!this.onCrest()) {
      this.game.hud.toast('MISSED THE CREST', 'Jump on the gold crest line');
      return;
    }
    if (!this.lampGreen) {
      this.timeLeft -= 10;
      this.game.hud.toast('RED LAMP!', '-10 s - crests only count on the green');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* no audio */ }
      return;
    }
    this.crests++;
    this.breakT = BREAK_EVERY + Math.random() * 3;
    this.game.hud.toast(`CREST ${this.crests}/${GOAL} RIDDEN`, this.crests < GOAL ? 'Next break - jump it on the green' : 'All four - bay clear!');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(BX, this.waterY + 1, BZ) }); } catch { /* no audio */ }
    if (this.crests >= GOAL) this.finish(true, 'All crests ridden');
  }

  private checkCrest() {
    if (!this.active) return;
    this.troughCd -= 0.1;
    if (Math.abs(this.lat - this.crestLat) > TROUGH_D && this.troughCd <= 0) {
      this.troughCd = 3; this.timeLeft -= 10;
      this.game.hud.toast('TROUGH DRAG', '-10 s - get back on the crest');
      try { this.game.bus.emit('splash', { position: new THREE.Vector3(BX, this.waterY, BZ), speed: -2 }); } catch { /* no bus splash */ }
    }
    // Break window expired without a jump: only a missed GREEN break costs time.
    if (this.breakT <= 0 && this.onCrest() && this.lampGreen) {
      this.breakT = BREAK_EVERY + Math.random() * 3; this.timeLeft -= 10;
      this.game.hud.toast('CREST BROKE', '-10 s - jump it on the green before it breaks');
    } else if (this.breakT <= 0) {
      this.breakT = BREAK_EVERY + Math.random() * 3;
    }
  }

  private placeCrest(boatX: number, boatZ: number, heading: number) {
    const fx = Math.sin(heading), fz = Math.cos(heading);
    const px = fz, pz = -fx; // lateral axis
    const breaking = this.active && this.breakT <= BREAK_WIN;
    for (let i = 0; i < 6; i++) {
      const back = 6 + i * 2.4;
      const x = boatX - fx * back + px * this.crestLat;
      const z = boatZ - fz * back + pz * this.crestLat;
      _m.makeTranslation(x, this.waterY + 0.12, z);
      this.crest.setMatrixAt(i, _m);
      const col = breaking && !this.lampGreen ? 0xff4433 : breaking ? 0x2bff6a : this.active && this.onCrest() ? 0xffd23f : 0x2fd8ff;
      this.crest.setColorAt(i, _c.setHex(col));
    }
  }

  private placeBoatAndSkier(speed: number, dt: number) {
    this.boatA += (speed / LOOP_R) * dt;
    const bx = BX + Math.sin(this.boatA) * LOOP_R;
    const bz = BZ + Math.cos(this.boatA) * LOOP_R;
    const heading = this.boatA + Math.PI / 2; // tangent
    if (this.boat) {
      this.boat.position.set(bx, this.waterY + 0.1 + Math.sin(this.sway * 2.1) * 0.06, bz);
      this.boat.rotation.set(0, heading, Math.sin(this.sway * 1.7) * 0.03);
    }
    const fx = Math.sin(heading), fz = Math.cos(heading);
    const px = fz, pz = -fx;
    const sx = bx - fx * TRAIL + px * this.lat;
    const sz = bz - fz * TRAIL + pz * this.lat;
    this.skier.position.set(sx, this.waterY + 0.15 + (this.onCrest() ? 0.25 : 0) + Math.sin(this.sway * 3.1) * 0.05, sz);
    this.skier.rotation.y = heading;
    this.skier.rotation.z = (this.lat - this.crestLat) * 0.03;
    this.placeCrest(bx, bz, heading);
  }

  private steer(dt: number) {
    const inp = this.game.input;
    const ax = typeof inp?.axis === 'function' ? inp.axis('KeyA', 'KeyD') : 0;
    this.lat += ax * 6 * dt;
    this.lat = Math.max(-6, Math.min(6, this.lat));
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    if (!this.active && camFar) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.sway += d;
    if (this.active) {
      this.tickLamp(d);
      this.windSample();
      this.runT += d; this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
      this.breakT -= d;
      // Crest wanders with the wind; stronger wind = faster, wilder line.
      const wob = this.windS / 7;
      this.crestLat = Math.sin(this.runT * (0.5 + wob * 0.35) + this.windA) * 4.2;
      const speed = 9 + this.windS * 0.35;
      this.placeBoatAndSkier(speed, d);
      this.steer(d);
      this.checkAcc += d;
      if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.checkCrest(); }
      this.nudgeT -= d;
      if (this.nudgeT <= 0) { this.nudgeT = 1.6; this.nudgeCycle = (this.nudgeCycle + 1) & 1; }
      const p = this.game.player;
      const inter = (this.game as any).interact;
      if (inter && p && !this.game.dead) {
        inter.offer({ id: 'wake-ski-jump', x: p.position.x, y: 1, z: p.position.z, r: 8, priority: 10, label: this.breakT <= BREAK_WIN ? (this.lampGreen ? 'JUMP THE BREAK! (GREEN)' : 'RED LAMP - WAIT') : 'Jump the crest (green lamp)', vehicleOk: true, act: () => this.jump() });
        const dir = this.nudgeCycle === 0 ? -1 : 1;
        inter.offer({ id: 'wake-ski-steer', x: p.position.x, y: 1, z: p.position.z, r: 8, priority: 8, label: dir < 0 ? 'Steer LEFT' : 'Steer RIGHT', vehicleOk: true, act: () => { this.lat = Math.max(-6, Math.min(6, this.lat + dir * 2.2)); } });
      }
      this.setHud(`WAKE SKI ${this.crests}/${GOAL} - ${Math.ceil(this.timeLeft)}s - LAMP ${this.lampGreen ? 'GREEN' : 'RED'}${this.breakT <= BREAK_WIN ? ' - BREAK!' : ''}`);
      this.blip.x = CX; this.blip.z = CZ;
      this.game.frameBlips.push(this.blip);
    } else {
      const p = this.game.player;
      const nearStall = p && (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 49;
      const inter = (this.game as any).interact;
      if (nearStall && !this.game.dead && inter) {
        inter.offer({ id: 'wake-ski-start', x: CX, y: 1, z: CZ, r: 7, priority: 5, label: this.open() ? `Start wake ski - green-lamp crests, ${PAY.gig} dollars` : 'Wake ski 10:00-18:00', vehicleOk: true, act: () => this.start() });
      }
      if (nearStall && !camFar) this.setHud(this.open() ? `WAKE SKI - green-lamp crests, ${PAY.gig} dollars` : 'WAKE SKI - opens 10:00');
      else this.setHud('');
      if (!camFar) { this.blip.x = CX; this.blip.z = CZ; this.game.frameBlips.push(this.blip); }
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, crests: this.crests, timeLeft: Math.max(0, Math.round(this.timeLeft)), lat: +this.lat.toFixed(2), crestLat: +this.crestLat.toFixed(2), onCrest: this.onCrest(), breakT: +this.breakT.toFixed(1), lampGreen: this.lampGreen, lampT: +this.lampT.toFixed(1), open: this.open(), waterY: +this.waterY.toFixed(2), groundY: 0 };
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.lampMat.dispose();
    this.startRing?.remove(); this.startRing = null;
    this.crest?.dispose();
    this.setHud(''); this.hud?.remove(); this.hud = null;
    delete (this.game as any).wakeSkiTiming;
  }
}
