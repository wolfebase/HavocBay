import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 528, CZ = 368, GY = 0; // surf shack (run area stays CX/CZ +/- LOT)
const NEAR = 300;
const RUN_S = 240;
const LOT = 40; // board stays within CX +/- LOT, CZ +/- LOT
const RINGS: [number, number][] = [[-26, -18], [26, -14], [-22, 16], [24, 20]];
const FILL_S = 4.2, GUST_S = 2.4;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();
const _tp = new THREE.Vector3();

export class GustKiteboard implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private board = new THREE.Group();
  private runGroup = new THREE.Group();
  private kiteGroup = new THREE.Group();
  private boards!: InstBatch;
  private ringBatch!: InstBatch;
  private restRing!: ReturnType<typeof inst.add>;
  private runRing!: ReturnType<typeof inst.add>;
  private gauge!: ReturnType<typeof inst.add>;
  private sailMat = mats.unique({ color: 0xffb03a, emissive: 0x9a5a00, emissiveIntensity: 0.6, side: THREE.DoubleSide, roughness: 0.5 });
  private myGeos: THREE.BufferGeometry[] = [];
  private peds: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffb03a', size: 8 };

  private running = false;
  private timeLeft = 0;
  private bx = CX - 30; private bz = CZ - 8;
  private heading = Math.PI / 2;
  private vx = 0; private vz = 0;
  private gustRings = 0; private ringsHit = 0; private ringIdx = 0;
  private capsizes = 0; private capCd = 0; private flipT = 0;
  private gustT = 0; private gusting = false; private gustDir = 0.2;
  private gaugeBucket = -1;
  private best = 0;

  constructor(private game: Game) {
    (game as any).gustKiteboard = this;
    this.group.name = 'gust-kiteboard';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    try { this.best = Number(localStorage.getItem('havocbay-gust-kiteboard-best')) || 0; } catch { /* first run */ }
    this.build();
    // At rest: only the KITEBOARD sign (built in build) and this 2.5 m ring.
    this.restRing = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ, scale: 2.5, color: 0xffb03a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    // Run-only dressing: big ring, gantry, floodlight, crates, cones.
    this.runGroup.name = 'gust-run-only';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    props.add(this.runGroup, 'gantry', { x: CX, z: CZ - 38, text: 'GUST KITEBOARD' });
    props.add(this.runGroup, 'floodlight', { x: CX + 34, z: CZ - 30, rotY: -0.7 });
    props.add(this.runGroup, 'crates', { x: CX - 48, z: CZ - 18, rotY: 0.3 }); // 480: 12 m west of the 492 road line, on the sidewalk
    props.add(this.runGroup, 'cones', { x: CX + 30, z: CZ + 34, rotY: 0.2 });
    this.runRing = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ, scale: 40, color: 0xffb03a, owner: this.runGroup });
    // Surf shack for land kites: low hut, grass roof, counter, board rail.
    // One merged mesh, per-part vertex colours.
    const tinted: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) => {
      g.rotateY(ry); g.translate(x, y, z);
      const n = g.attributes.position.count, a = new Float32Array(n * 3), c = new THREE.Color(hex);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3)); tinted.push(g);
    };
    add(new THREE.BoxGeometry(6, 2.4, 4.4).toNonIndexed(), 0x9a7b58, CX, GY + 1.2, CZ); // hut walls
    add(new THREE.BoxGeometry(7.2, 0.7, 5.6).toNonIndexed(), 0x6a8a4a, CX, GY + 2.75, CZ); // grass roof
    add(new THREE.BoxGeometry(7.4, 0.22, 5.8).toNonIndexed(), 0x4e6e3a, CX, GY + 3.15, CZ); // roof edge
    add(new THREE.BoxGeometry(4.6, 0.9, 1.1).toNonIndexed(), 0xf2ece0, CX, GY + 0.45, CZ + 2.6); // counter
    add(new THREE.BoxGeometry(4.6, 0.1, 1.1).toNonIndexed(), 0x9a7b58, CX, GY + 0.95, CZ + 2.6); // counter top
    add(new THREE.BoxGeometry(0.18, 2.6, 0.18).toNonIndexed(), 0x8a6a42, CX - 2.6, GY + 1.3, CZ + 2.4);
    add(new THREE.BoxGeometry(0.18, 2.6, 0.18).toNonIndexed(), 0x8a6a42, CX + 2.6, GY + 1.3, CZ + 2.4);
    add(new THREE.BoxGeometry(0.18, 1.0, 1.0).toNonIndexed(), 0x24384e, CX - 1.2, GY + 1.7, CZ + 2.22); // window
    // Rail for leaning boards on the east side.
    add(new THREE.BoxGeometry(0.16, 1.1, 0.16).toNonIndexed(), 0x8a6a42, CX + 4.2, GY + 0.55, CZ - 3.4);
    add(new THREE.BoxGeometry(0.16, 1.1, 0.16).toNonIndexed(), 0x8a6a42, CX + 4.2, GY + 0.55, CZ + 3.4);
    add(new THREE.BoxGeometry(0.14, 0.14, 7.2).toNonIndexed(), 0x8a6a42, CX + 4.2, GY + 1.05, CZ);
    const geo = mergeGeometries(tinted, false);
    tinted.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.name = 'gust-shack'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.runGroup.add(mesh);
    }
    props.add(this.group, 'sign', { x: CX, y: GY, z: CZ, rotY: 0, text: 'KITEBOARD', color: 0x24384e });
    props.add(this.runGroup, 'bench', { x: CX - 5, z: CZ + 4, rotY: 0.4 });
    // Eight boards leaning on the rail, one SharedInst batch.
    this.boards = inst.batch('box', 8, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(0.35, 1.9, 0.08) });
    for (let i = 0; i < 8; i++) {
      _m.makeRotationX(-0.26); _m.setPosition(CX + 4.05, GY + 0.95, CZ - 3.1 + i * 0.88);
      this.boards.setMatrixAt(i, _m);
      this.boards.setColorAt(i, _c.setHex(i % 2 ? 0xf2ece0 : 0xd9705a));
    }
    // One large bow kite in coral and white, parked in the air on two lines.
    this.kiteGroup.name = 'parked-kite';
    this.kiteGroup.position.set(CX - 2, GY, CZ - 1);
    const kitePanel = (hex: number, pts: number[]) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pts), 3));
      g.setIndex([0, 1, 2]); g.computeVertexNormals(); this.myGeos.push(g);
      const mesh = new THREE.Mesh(g, mats.unique({ color: hex, side: THREE.DoubleSide, roughness: 0.6 }));
      mesh.position.set(0, 9, 0); mesh.castShadow = false; this.kiteGroup.add(mesh);
    };
    kitePanel(0xd9705a, [0, 1.3, 0, -2.4, 0.1, 0, 0, -1.5, 0]);
    kitePanel(0xf2ece0, [0, 1.3, 0, 0, -1.5, 0, 2.4, 0.1, 0]);
    for (const [lx, lz] of [[-1.6, 0.6], [1.6, -0.6]] as const) {
      const line = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 9, 4), mats.std({ color: 0x3a2e20, roughness: 0.8 }));
      line.position.set(lx / 2, 4.5, lz / 2); line.rotation.z = -lx * 0.12; line.castShadow = false;
      this.myGeos.push(line.geometry); this.kiteGroup.add(line);
    }
    this.runGroup.add(this.kiteGroup);
    // 4 gust rings in ONE inst batch (hoop, vertical like a goal)
    this.ringBatch = inst.batch('hoop', 4, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(2.4, 2.4, 2.4) });
    for (let i = 0; i < 4; i++) this.placeRing(i, 0x2fd8ff);
    this.gauge = inst.add('beam', { x: CX + 2, y: GY + 1.5, z: CZ + 4.5, sx: 0.4, sy: 3, sz: 0.4, color: 0x35e0ff, owner: this.runGroup });
    this.buildBoard();
    for (let i = 0; i < 3; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.3 + i * 0.17));
      m.object.position.set(CX - 4 + i * 2.2, GY, CZ + 4.5);
      m.object.rotation.y = 0.8 + i * 0.3;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.peds.push(m);
      this.runGroup.add(m.object);
    }
  }

  private placeRing(i: number, color: number) {
    const [rx, rz] = RINGS[i];
    _m.makeRotationY(Math.PI / 2);
    _m.setPosition(CX + rx, GY + 2.4, CZ + rz);
    this.ringBatch.setMatrixAt(i, _m);
    this.ringBatch.setColorAt(i, _c.setHex(color));
  }

  private buildBoard() {
    // deck + nose + 3 fins merged, one material
    const parts: THREE.BufferGeometry[] = [];
    const deck = new THREE.BoxGeometry(0.7, 0.12, 2.1).toNonIndexed(); deck.translate(0, 0.35, 0); parts.push(deck);
    const nose = new THREE.ConeGeometry(0.36, 0.7, 4).toNonIndexed(); nose.rotateX(Math.PI / 2); nose.scale(1, 0.35, 1); nose.translate(0, 0.35, 1.35); parts.push(nose);
    for (const fx of [-0.25, 0, 0.25]) {
      const fin = new THREE.BoxGeometry(0.05, 0.3, 0.35).toNonIndexed(); fin.translate(fx, 0.16, -0.8); parts.push(fin);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x0e9aa8, roughness: 0.45, metalness: 0.15 }));
      mesh.castShadow = false;
      this.board.add(mesh);
    }
    // mast + kite diamond above the board
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 3.4, 6), mats.std({ color: 0xd8dde2, roughness: 0.35, metalness: 0.7 }));
    mast.position.set(0, 2.1, -0.3); mast.castShadow = false;
    this.myGeos.push(mast.geometry);
    this.board.add(mast);
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 1.5, -1.2, 0, 0, 0.9, 0, -1.4, 0.9, 0, 0, -1.2, 0, 0]), 3));
    sg.setIndex([0, 1, 2, 3, 4, 2]);
    sg.computeVertexNormals();
    this.myGeos.push(sg);
    const sail = new THREE.Mesh(sg, this.sailMat);
    sail.position.set(0, 4.1, -0.3);
    this.board.add(sail);
    this.board.position.set(this.bx, GY, this.bz);
    this.runGroup.add(this.board);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 17; }
  private gaugeFill(): number { return this.gusting ? 1 : Math.max(0, Math.min(1, this.gustT / FILL_S)); }
  busy() { return this.running; }

  private start() {
    if (this.running || this.disposed || !this.open()) return;
    if (!charge(this.game, PAY.petty, 'gust kiteboard entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`);
      return;
    }
    this.running = true; this.timeLeft = RUN_S;
    this.bx = CX - 30; this.bz = CZ - 8; this.heading = Math.PI / 2;
    this.vx = 0; this.vz = 0;
    this.gustRings = 0; this.ringsHit = 0; this.ringIdx = 0;
    this.capsizes = 0; this.capCd = 0; this.flipT = 0;
    this.gustT = 0; this.gusting = false;
    for (let i = 0; i < 4; i++) this.placeRing(i, i === 0 ? 0xffd23f : 0x2fd8ff);
    this.game.player.frozen = true;
    this.syncPlayer();
    this.game.bus.emit('mission', { kind: 'start', id: 'gust-kiteboard', text: 'Ride the gust through the rings' });
    this.game.hud.toast('GUST KITEBOARD', 'W/S rides, A/D steers - thread a ring in a gust');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: _v.set(CX, 2, CZ) });
  }

  private syncPlayer() {
    try { this.game.player.teleport(_tp.set(this.bx, GY, this.bz)); this.game.player.facing = this.heading; } catch { /* gone */ }
  }

  private capsize() {
    this.capsizes++; this.capCd = 4; this.flipT = 0.7;
    this.vx = 0; this.vz = 0;
    const taken = takeUpTo(this.game, PAY.petty, 'gust kiteboard capsize');
    this.game.hud.toast('CAPSIZED!', taken > 0 ? `-${taken} dollars - you faced the gust` : 'You faced the gust head-on');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_001.ogg', { volume: 0.5, position: _v.set(this.bx, 2, this.bz) });
  }

  private end(ok: boolean) {
    if (!this.running) return;
    this.running = false;
    try { this.game.player.frozen = false; } catch { /* gone */ }
    if (this.gustRings >= 4) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'four gust kiteboard rings' });
      this.game.hud.toast('FOUR GUST RINGS', `+${PAY.job} dollars`);
    }
    if (this.gustRings >= 4 && this.capsizes === 0) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'clean gust kiteboard run' });
      this.game.hud.toast('CLEAN RUN', `+${PAY.score} dollars - no capsize`);
    }
    if (this.gustRings > this.best) {
      this.best = this.gustRings;
      try { localStorage.setItem('havocbay-gust-kiteboard-best', String(this.best)); } catch { /* private mode */ }
    }
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'gust-kiteboard' });
    this.setHud('');
  }
  stop() { this.end(false); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  fixedUpdate(dt: number) {
    if (!this.running || this.disposed) return;
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(this.gustRings >= 4); return; }
    // gust cycle: fill, then blow from the west (mostly +x, slight wobble)
    this.gustT += dt;
    if (!this.gusting && this.gustT >= FILL_S) { this.gusting = true; this.gustT = 0; this.gustDir = 0.12 + Math.sin(this.game.time * 0.5) * 0.12; }
    else if (this.gusting && this.gustT >= GUST_S) { this.gusting = false; this.gustT = 0; }
    const wind = this.gusting ? 11 : 1.6;
    const wx = Math.cos(this.gustDir) * wind, wz = Math.sin(this.gustDir) * wind;
    // ride: W forward, S brake/back, A/D steer (axis also covers the phone stick)
    const thrust = this.game.input.axis('KeyS', 'KeyW');
    const steer = this.game.input.axis('KeyA', 'KeyD');
    this.heading += steer * 1.9 * dt;
    this.vx += Math.sin(this.heading) * thrust * 9 * dt;
    this.vz += Math.cos(this.heading) * thrust * 9 * dt;
    this.vx += wx * 0.55 * dt; this.vz += wz * 0.55 * dt; // the gust shoves the board sideways
    const drag = Math.max(0, 1 - 0.35 * dt);
    this.vx *= drag; this.vz *= drag;
    const sp = Math.hypot(this.vx, this.vz);
    if (sp > 13) { this.vx *= 13 / sp; this.vz *= 13 / sp; }
    this.bx += this.vx * dt; this.bz += this.vz * dt;
    if (this.bx < CX - LOT) { this.bx = CX - LOT; this.vx = Math.abs(this.vx) * 0.5; }
    if (this.bx > CX + LOT) { this.bx = CX + LOT; this.vx = -Math.abs(this.vx) * 0.5; }
    if (this.bz < CZ - LOT) { this.bz = CZ - LOT; this.vz = Math.abs(this.vz) * 0.5; }
    if (this.bz > CZ + LOT) { this.bz = CZ + LOT; this.vz = -Math.abs(this.vz) * 0.5; }
    // riding head-on into a gust capsizes you
    this.capCd -= dt;
    if (this.gusting && this.capCd <= 0 && sp > 4) {
      const dot = (Math.sin(this.heading) * wx + Math.cos(this.heading) * wz) / (wind || 1);
      if (dot < -0.6) this.capsize();
    }
    // next ring: thread it, ideally while the gust blows
    const [rx, rz] = RINGS[this.ringIdx];
    const ddx = this.bx - (CX + rx), ddz = this.bz - (CZ + rz);
    if (ddx * ddx + ddz * ddz < 3.2 * 3.2) {
      const inGust = this.gusting;
      this.ringsHit++;
      if (inGust) {
        this.gustRings++;
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'gust kiteboard ring' });
        this.game.hud.toast(`GUST RING ${this.gustRings}`, `+${PAY.petty} dollars - the gust did the work`);
      } else {
        this.game.hud.toast('RING IN THE LULL', 'Wait for the gust for pay');
      }
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55, position: _v.set(CX + rx, 2.5, CZ + rz) });
      this.placeRing(this.ringIdx, 0x7cfc9a);
      this.ringIdx = (this.ringIdx + 1) % 4;
      this.placeRing(this.ringIdx, 0xffd23f);
      if (this.gustRings >= 4) { this.end(true); return; }
    }
    this.syncPlayer();
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    this.runGroup.visible = this.running;
    if (this.running) this.kiteGroup.rotation.z = Math.sin(this.game.time * 0.5) * 0.03;
    if (!near) { this.setHud(''); return; }
    this.game.frameBlips.push(this.blip);
    if (this.running) {
      const d = Math.min(dt, 0.05);
      if (this.flipT > 0) {
        this.flipT -= d;
        this.board.rotation.z = Math.sin((1 - Math.max(0, this.flipT) / 0.7) * Math.PI) * 1.2;
        if (this.flipT <= 0) this.board.rotation.z = 0;
      }
      this.board.position.set(this.bx, GY + 0.05 + Math.abs(Math.sin(this.game.time * 3)) * 0.08, this.bz);
      this.board.rotation.y = this.heading;
      this.board.rotation.x = this.gusting ? Math.sin(this.game.time * 6) * 0.06 : 0;
      const fill = this.gaugeFill();
      const f = Math.floor(fill * 10);
      if (f !== this.gaugeBucket) {
        this.gaugeBucket = f;
        this.gauge.setTRS(CX + 2, GY + 1.5, CZ + 4.5, 0.4, Math.max(0.1, fill * 3), 0.4);
        this.gauge.setColor(this.gusting ? 0xff8830 : 0x35e0ff);
      }
      const secs = Math.max(0, Math.ceil(this.timeLeft));
      const bar = '##########'.slice(0, Math.round(fill * 10)).padEnd(10, '-');
      this.setHud(`${this.gusting ? 'GUST!' : 'GUST'} [${bar}] rings ${this.gustRings}/4 - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left${this.capsizes ? ` - capsized ${this.capsizes}` : ''}`);
    }
    if (this.running && dx * dx + dz * dz < 120 * 120) for (const m of this.peds) m.update(dt);
    const p = this.game.player.position;
    const pd = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    if (!this.running && !this.game.player.vehicle && !this.game.dead && pd < 100 && this.open()) {
      (this.game as any).interact?.offer({
        id: 'gust-kiteboard-stall', x: CX, y: GY + 1, z: CZ + 3.6, r: 7, priority: 3,
        label: `Ride the gust kite - ${PAY.petty} dollars entry`,
        act: () => this.start(),
      });
    }
    // phone steering: taps steer the board while riding (keyboard A/D/W/S also work)
    if (this.running && pd < 3600) {
      const inter = (this.game as any).interact;
      inter?.offer({ id: 'gust-kite-left', x: p.x, y: p.y + 1, z: p.z, r: 3, priority: 6, label: 'Steer left', act: () => { this.heading -= 0.35; } });
      inter?.offer({ id: 'gust-kite-right', x: p.x, y: p.y + 1, z: p.z, r: 3, priority: 6, label: 'Steer right', act: () => { this.heading += 0.35; } });
      inter?.offer({ id: 'gust-kite-ride', x: p.x, y: p.y + 1, z: p.z, r: 3, priority: 5, label: 'Ride harder', act: () => { this.vx += Math.sin(this.heading) * 3; this.vz += Math.cos(this.heading) * 3; } });
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, gustRings: this.gustRings, ringsHit: this.ringsHit, capsizes: this.capsizes, gusting: this.gusting, gauge: +this.gaugeFill().toFixed(2), open: this.open(), best: this.best };
  }

  dispose() {
    this.disposed = true;
    if (this.running) { this.running = false; try { this.game.player.frozen = false; } catch { /* gone */ } }
    for (const g of this.myGeos) g.dispose();
    this.sailMat.dispose();
    this.ringBatch?.dispose();
    this.boards?.dispose();
    this.gauge?.remove();
    this.restRing?.remove();
    this.runRing?.remove();
    this.hud?.remove();
    this.group.clear();
    this.game.gfx.scene.remove(this.group);
    this.peds.length = 0;
    delete (this.game as any).gustKiteboard;
  }
}
