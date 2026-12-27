/**
 * S2691 - Clock Tower Bell Heist. S2880: OLD (-41,205) -> NEW (-123,133) park;
 * tower front faces the z = 164 street, SHOW SPOT (-123,2,151), 18 m away. Ground y 0.
 * A real bronze bell hangs in an open belfry and swings over the street; a
 * rope drops down the tower face. The bell is the alarm: every ring (1 Hz
 * check, ~14 s apart) lights the street below, flashes the floodlights and
 * raises heat. The fun is stealing the 4 bell pieces on the ground BETWEEN
 * rings - grab one mid-ring and you lose 10 s and extra heat. Pieces pay
 * PAY.petty each; all 4 bank PAY.heist and clear one star. Street crowd,
 * watchman, sign, lamps and a parked getaway car dress the plaza.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = -123, CZ = 133;
const NEAR = 400;
const DURATION = 150;
const HOLD_S = 1.2;
const RING_GAP = 14;
const RING_LEN = 4;
const START_R = 7;
const PIECES: [number, number][] = [[-7, 8], [7, 8], [-7, 13.5], [7, 13.5]];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z); parts.push(tint(flat(g), hex));
}
function cyl(parts: THREE.BufferGeometry[], r1: number, r2: number, h: number, x: number, y: number, z: number, hex: number, seg = 14, open = false) {
  const g = new THREE.CylinderGeometry(r1, r2, h, seg, 1, open);
  g.translate(x, y, z); parts.push(tint(flat(g), hex));
}

export class ClockTowerBellHeist implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private blip: Blip = { x: CX, z: CZ + 8, color: '#ffb020', size: 10 };
  private geos: THREE.BufferGeometry[] = [];
  private myMats: THREE.MeshStandardMaterial[] = [];
  private pieceMeshes: THREE.Mesh[] = [];
  private pieceRings: InstHandle[] = [];
  private crowd: CharacterModel[] = [];
  private watchman: CharacterModel;
  private wmPos = new THREE.Vector3(CX + 4, 0, CZ + 5);
  private wmAngle = 0;
  private wmCd = 0;
  private car: Vehicle | null = null;
  private bellPivot = new THREE.Group();
  private rope!: THREE.Mesh;
  private ropeCoil!: THREE.Mesh;
  private ropeLen = 26;
  private floodMat: THREE.MeshStandardMaterial;
  private clockFaceMat: THREE.MeshStandardMaterial;
  private clockHands = new THREE.Group();
  private poolHandles: InstHandle[] = [];
  private beamHandle!: InstHandle;
  private active = false;
  private stage = 0;
  private timeLeft = 0;
  private ringGap = RING_GAP;
  private ringLeft = 0;
  private ringPhase = 0;
  private acc = 0;
  private cooldown = 0;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).clockTowerBellHeist = this;
    this.group.name = 'clock-tower-bell-heist';
    this.dynGroup.name = 'clock-tower-bell-heist-dyn';
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.floodMat = mats.unique({ color: 0x111111, emissive: 0xffc866, emissiveIntensity: 0.3, roughness: 0.4 });
    this.clockFaceMat = mats.unique({ color: 0xfbf3df, emissive: 0xffd98a, emissiveIntensity: 0.7, roughness: 0.6 });
    this.myMats.push(this.floodMat, this.clockFaceMat);
    this.buildTower();
    this.buildBell();
    this.buildRope();
    this.buildPieces();
    this.buildStreetLights();
    this.spawnCrowd();
    this.spawnCar();
    this.watchman = new CharacterModel(MODELS.man);
    this.watchman.applyLook(randomLook('police', false, () => 0.31));
    this.watchman.object.position.copy(this.wmPos);
    this.watchman.object.rotation.y = Math.PI * 0.75;
    this.watchman.whenReady.then(() => { if (!this.disposed) this.watchman.play('idle', 0); }).catch(() => {});
    this.dynGroup.add(this.watchman.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'clocktower-bell', name: 'BELL HEIST', glyph: 'B', bg: '#8a5a1a',
      rows: () => [
        { t: 'Clock tower bell', s: this.active ? `Piece ${this.stage + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : `Finish pays ${PAY.heist} dollars`, c: '#ffb020' },
        { t: this.active ? 'Heist running' : 'Start the bell heist', s: this.active ? 'Steal pieces between rings' : '4 pieces, grab them between rings', act: () => { if (!this.active) this.start(); } },
      ],
    });
  }

  private buildTower() {
    const p: THREE.BufferGeometry[] = [];
    box(p, 24, 0.18, 18, CX, 0.09, CZ + 11, 0x6e675a); // plaza slab
    box(p, 9.4, 21, 9.4, CX, 10.5, CZ, 0x9a8f76); // shaft
    box(p, 10.2, 1.1, 10.2, CX, 21.4, CZ, 0x6e675a); // cornice
    box(p, 10.2, 0.8, 10.2, CX, 1.1, CZ, 0x6e675a); // base plinth
    box(p, 3.4, 4.6, 0.5, CX, 2.3, CZ + 4.85, 0x3a3428); // door
    box(p, 4.2, 0.5, 1.4, CX, 4.9, CZ + 5.2, 0x8d8574); // door lintel / step
    box(p, 5.6, 0.5, 1.1, CX, 0.25, CZ + 5.9, 0x7a7260); // front step
    for (const sx of [-1, 1]) { // buttress + window slits on the front
      box(p, 1.3, 8, 1.4, CX + sx * 4.1, 4, CZ + 4.9, 0x8d8574);
      box(p, 0.9, 3.4, 0.3, CX + sx * 2.1, 13, CZ + 4.8, 0x2e3238);
      box(p, 0.9, 3.4, 0.3, CX + sx * 2.1, 17.5, CZ + 4.8, 0x2e3238);
    }
    // Open belfry: 4 corner posts, lintels, dark inner chamber, then roof.
    for (const dx of [-1, 1]) for (const dz of [-1, 1])
      box(p, 1.1, 6.4, 1.1, CX + dx * 4.35, 25.1, CZ + dz * 4.35, 0xa89e88);
    box(p, 10.4, 1.0, 1.1, CX, 28.4, CZ - 4.35, 0x6e675a);
    box(p, 10.4, 1.0, 1.1, CX, 28.4, CZ + 4.35, 0x6e675a);
    box(p, 1.1, 1.0, 10.4, CX - 4.35, 28.4, CZ, 0x6e675a);
    box(p, 1.1, 1.0, 10.4, CX + 4.35, 28.4, CZ, 0x6e675a);
    box(p, 7.6, 5.6, 7.6, CX, 25.1, CZ, 0x2a2620); // dark chamber behind the bell
    box(p, 10.6, 0.6, 10.6, CX, 29.2, CZ, 0x6e675a); // belfry cap
    const roof = new THREE.ConeGeometry(7.4, 4.6, 4);
    roof.rotateY(Math.PI / 4); roof.translate(CX, 31.8, CZ); p.push(tint(flat(roof), 0x3d5a72));
    cyl(p, 0.14, 0.14, 2.0, CX, 35.2, CZ, 0xc99a3f, 6);
    cyl(p, 0.45, 0.45, 0.5, CX, 36.3, CZ, 0xc99a3f, 10);
    cyl(p, 6.2, 6.2, 0.3, CX, 0.2, CZ + 11, 0x4a463e, 18); // plaza ring detail
    const mesh = new THREE.Mesh(mergeGeometries(p, false)!, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.08 }));
    mesh.name = 'bell-heist-tower'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    this.geos.push(mesh.geometry);
    // Clock face on the front, under the belfry.
    const face = new THREE.Mesh(new THREE.CircleGeometry(2.2, 24), this.clockFaceMat);
    face.position.set(CX, 22.4, CZ + 4.8); this.group.add(face); this.geos.push(face.geometry);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(2.2, 0.22, 8, 28), mats.std({ color: 0xc99a3f, roughness: 0.35, metalness: 0.9 }));
    rim.position.copy(face.position); this.group.add(rim); this.geos.push(rim.geometry);
    const handMat = mats.std({ color: 0x1c1a16, roughness: 0.5 });
    const hour = new THREE.Mesh(new THREE.BoxGeometry(0.22, 1.3, 0.08), handMat); hour.geometry.translate(0, 0.6, 0);
    const min = new THREE.Mesh(new THREE.BoxGeometry(0.15, 1.9, 0.08), handMat); min.geometry.translate(0, 0.9, 0);
    this.clockHands.position.set(CX, 22.4, CZ + 4.95);
    this.clockHands.add(hour, min); this.geos.push(hour.geometry, min.geometry);
    this.group.add(this.clockHands);
    (this.clockHands as any).hour = hour; (this.clockHands as any).min = min;
    // Dressing: sign, lamps, floodlights, crates and barrels off the lanes.
    props.add(this.group, 'sign', { x: CX - 8.5, z: CZ + 6.5, rotY: 0.25, text: 'BELL\nHEIST', color: 0xffb020 });
    props.add(this.group, 'lamp', { x: CX - 9.5, z: CZ + 14.5 });
    props.add(this.group, 'lamp', { x: CX + 9.5, z: CZ + 14.5 });
    props.add(this.group, 'floodlight', { x: CX - 10, z: CZ + 17, rotY: Math.PI });
    props.add(this.group, 'floodlight', { x: CX + 10, z: CZ + 17, rotY: Math.PI });
    props.add(this.group, 'crates', { x: CX - 11, z: CZ + 7, rotY: 0.4 });
    props.add(this.group, 'barrels', { x: CX + 11, z: CZ + 7, rotY: -0.3 });
    props.add(this.group, 'bench', { x: CX - 9, z: CZ + 11.5, rotY: 0.2 });
    props.add(this.group, 'bench', { x: CX + 9, z: CZ + 11.5, rotY: -0.2 });
  }

  private buildBell() {
    const pts: THREE.Vector2[] = [];
    pts.push(new THREE.Vector2(0.12, 0), new THREE.Vector2(0.55, 0.05), new THREE.Vector2(0.85, 0.35),
      new THREE.Vector2(1.05, 0.85), new THREE.Vector2(1.15, 1.35), new THREE.Vector2(1.05, 1.85),
      new THREE.Vector2(0.7, 2.2), new THREE.Vector2(0.55, 2.45), new THREE.Vector2(0.55, 2.6));
    const geo = new THREE.LatheGeometry(pts, 18);
    const bronze = mats.unique({ color: 0xb07820, roughness: 0.3, metalness: 0.92, emissive: 0x331a00, emissiveIntensity: 0.4 });
    this.myMats.push(bronze);
    const bell = new THREE.Mesh(geo, bronze);
    bell.position.y = -2.6; // pivot at the beam, bell hangs below
    const beam = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.4, 0.4), mats.std({ color: 0x4a3a20, roughness: 0.8 }));
    this.bellPivot.add(bell, beam);
    this.bellPivot.position.set(CX, 28.0, CZ + 2.2);
    this.dynGroup.add(this.bellPivot);
    this.geos.push(geo, beam.geometry);
    const clapper = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 8), mats.std({ color: 0x6e4a14, roughness: 0.4, metalness: 0.8 }));
    clapper.position.set(0, -2.85, 0); bell.add(clapper); this.geos.push(clapper.geometry);
  }

  private buildRope() {
    const geo = new THREE.CylinderGeometry(0.07, 0.07, 1, 8);
    this.rope = new THREE.Mesh(geo, mats.std({ color: 0xbfa26a, roughness: 0.9 }));
    this.rope.castShadow = false;
    const coil = new THREE.Mesh(new THREE.TorusGeometry(0.45, 0.12, 8, 18), mats.std({ color: 0xa88a52, roughness: 0.9 }));
    coil.rotation.x = Math.PI / 2;
    this.dynGroup.add(this.rope, coil);
    this.ropeCoil = coil;
    this.geos.push(geo, coil.geometry);
    this.placeRope();
  }

  private placeRope() { // called only on pickup (and once at build): never per frame
    const top = 27.9, x = CX + 0.9, z = CZ + 4.55;
    this.rope.scale.y = this.ropeLen;
    this.rope.position.set(x, top - this.ropeLen / 2, z);
    this.ropeCoil.position.set(x, Math.max(0.15, top - this.ropeLen), z);
  }

  private buildPieces() {
    const bronze = mats.std({ color: 0xc99a3f, roughness: 0.3, metalness: 0.9 });
    for (const [dx, dz] of PIECES) {
      const geo = new THREE.CylinderGeometry(0.5, 0.75, 0.6, 12);
      const m = new THREE.Mesh(geo, bronze);
      m.position.set(CX + dx, 0.45, CZ + dz);
      this.dynGroup.add(m);
      this.pieceMeshes.push(m); this.geos.push(geo);
      this.pieceRings.push(inst.add('ring', { x: CX + dx, y: 0.06, z: CZ + dz, scale: 1.6, color: 0xffb020, owner: this.group }));
    }
  }

  private buildStreetLights() {
    const poleGeo = new THREE.CylinderGeometry(0.12, 0.14, 4.4, 8);
    const headGeo = new THREE.BoxGeometry(1.1, 0.35, 0.7);
    for (const dx of [-6.8, 6.8]) {
      const pole = new THREE.Mesh(poleGeo, mats.std({ color: 0x2e3238, roughness: 0.5, metalness: 0.6 }));
      pole.position.set(CX + dx, 2.2, CZ + 5.6);
      const head = new THREE.Mesh(headGeo, this.floodMat);
      head.position.set(CX + dx, 4.4, CZ + 5.6); head.rotation.x = 0.5;
      this.group.add(pole, head);
      this.geos.push(poleGeo, headGeo);
      this.poolHandles.push(inst.add('disc', { x: CX + dx, y: 0.07, z: CZ + 8.5, scale: 5.5, color: 0xffc866, owner: this.group, visible: false }));
    }
    this.beamHandle = inst.add('beam', { x: CX, y: 27.9, z: CZ + 4.55, sx: 2.2, sy: 28, sz: 2.2, color: 0xffd98a, owner: this.group, visible: false });
  }

  private spawnCrowd() {
    const spots: [number, number, number][] = [
      [-7, 15.5, 0.3], [-3.5, 16.5, 0.1], [0, 16, 0], [3.5, 16.5, -0.1], [7, 15.5, -0.3],
      [-5, 18, 0.5], [5, 18, -0.5], [-1.5, 18.5, 0.2],
    ];
    spots.forEach(([dx, dz, ry], i) => {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook(i % 3 ? 'casual' : 'beach', i % 2 === 1, () => 0.13 + i * 0.07));
      m.object.position.set(CX + dx, 0, CZ + dz);
      m.object.rotation.y = ry + Math.PI; // face the tower
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.dynGroup.add(m.object);
      this.crowd.push(m);
    });
  }

  private spawnCar() {
    try {
      this.car = this.game.spawnVehicle('sports', new THREE.Vector3(CX + 11.5, 0.9, CZ + 11), -0.35, 0xc2262c);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private snd(path: string, vol = 0.5) {
    (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, 10, CZ) });
  }

  private start() {
    if (this.active || this.disposed) return;
    this.active = true; this.stage = 0; this.timeLeft = DURATION;
    this.ringGap = RING_GAP; this.ringLeft = 0; this.wmCd = 0; this.cooldown = 0;
    this.pieceMeshes.forEach((m) => { m.visible = true; });
    this.ropeLen = 26; this.placeRope();
    this.game.bus.emit('mission', { kind: 'start', id: 'clock-tower-bell-heist', text: 'Steal 4 bell pieces between rings' });
    this.game.bus.emit('toast', { big: 'BELL HEIST STARTED', small: `4 pieces, ${DURATION} s - grab them between rings` });
    this.snd('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
  }

  private ring() { // the bell is the alarm
    this.ringLeft = RING_LEN;
    this.floodMat.emissiveIntensity = 3.2;
    this.clockFaceMat.emissiveIntensity = 2.2;
    for (const h of this.poolHandles) h.setVisible(true);
    this.beamHandle.setVisible(true);
    this.game.shake = Math.max(this.game.shake, 0.3);
    this.snd('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.85);
    if (this.active) {
      try { this.game.wanted.addHeat(25); } catch { /* heat optional */ }
      this.game.hud.toast('THE BELL RINGS', 'Street lit up - heat up. Grab nothing while it rings!');
    }
  }

  private grabPiece() {
    if (!this.active || this.disposed) return;
    const i = this.stage;
    this.pieceMeshes[i].visible = false;
    this.pieceRings[i].setVisible(false);
    this.ropeLen = Math.max(6, this.ropeLen - 5); this.placeRope();
    if (this.ringLeft > 0) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      try { this.game.wanted.addHeat(20); } catch { /* heat optional */ }
      this.game.hud.toast('GRABBED MID-RING', '-10 seconds - the whole street saw you');
    } else {
      this.game.hud.toast(`PIECE ${i + 1}/4 STOLEN`, `+${PAY.petty} dollars - clean, between rings`);
    }
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'bell piece stolen' });
    this.snd('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.55);
    this.stage++;
    if (this.stage >= 4) this.finish(true);
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'clock-tower-bell-heist' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'clock tower bell heist' });
      try { this.game.wanted.addHeat(-100); } catch { /* heat optional */ }
      this.game.bus.emit('toast', { big: 'HEIST BANKED!', small: `All 4 pieces - ${PAY.heist} dollars. The getaway car is yours` });
      this.snd('/assets/audio/kenney-interface-sounds/confirmation_002.ogg', 0.7);
      this.cooldown = 60;
    } else {
      this.game.bus.emit('toast', { big: 'HEIST FAILED', small: 'The bell keeps its secrets tonight' });
      this.cooldown = 30;
    }
    this.setHud('');
    this.pieceMeshes.forEach((m) => { m.visible = true; });
    this.pieceRings.forEach((h) => { h.setVisible(true); });
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      this.group.visible = false; this.dynGroup.visible = false;
      if (this.active) this.finish(false);
      this.setHud('');
      return;
    }
    this.group.visible = true; this.dynGroup.visible = true;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle;
    if (this.cooldown > 0) this.cooldown -= dt;
    // 1 Hz ring check: countdown, swing phase and street-light decay.
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc -= 1;
      if (this.ringLeft > 0) this.ringLeft -= 1;
      else { this.ringGap -= 1; if (this.ringGap <= 0) { this.ring(); this.ringGap = RING_GAP; } }
      if (this.ringLeft <= 0 && this.floodMat.emissiveIntensity > 0.3) {
        this.floodMat.emissiveIntensity = 0.3; this.clockFaceMat.emissiveIntensity = 0.7;
        for (const h of this.poolHandles) h.setVisible(false);
        this.beamHandle.setVisible(false);
      }
    }
    // Bell swing: wide while ringing, gentle sway otherwise.
    this.ringPhase += dt * (this.ringLeft > 0 ? 6.5 : 1.1);
    this.bellPivot.rotation.x = Math.sin(this.ringPhase) * (this.ringLeft > 0 ? 0.34 : 0.04);
    // Clock hands follow the in-game hour.
    const hod = this.game.gfx.timeOfDay % 24;
    (this.clockHands as any).hour.rotation.z = -(hod / 12) * Math.PI * 2;
    (this.clockHands as any).min.rotation.z = -(hod * 60 / 60) * Math.PI * 2;
    // Crowd idles only when the camera is close enough to see them.
    if (dx * dx + dz * dz < 120 * 120) {
      for (const c of this.crowd) if (c.ready) c.update(dt);
      if (this.watchman.ready) this.watchman.update(dt);
    }
    // Watchman paces the base.
    this.wmAngle += dt * 0.18;
    const wx = CX + 4 + Math.cos(this.wmAngle) * 2.5;
    const wz = CZ + 5 + Math.sin(this.wmAngle) * 1.6;
    if (Math.abs(wx - this.wmPos.x) > 0.01 || Math.abs(wz - this.wmPos.z) > 0.01) {
      this.wmPos.set(wx, 0, wz);
      this.watchman.object.position.copy(this.wmPos);
      this.watchman.object.rotation.y = Math.atan2(-Math.sin(this.wmAngle), Math.cos(this.wmAngle));
    }
    if (!this.active) {
      if (this.cooldown > 0) this.setHud(`BELL HEIST - cooling down (${Math.ceil(this.cooldown)}s)`);
      else this.setHud(`BELL HEIST - steal 4 bell pieces between rings, finish pays ${PAY.heist} dollars`);
      if (this.cooldown <= 0 && onFoot && Math.hypot(p.x - CX, p.z - (CZ + 8)) < START_R && Math.abs(p.y) < 2.5) {
        (this.game as any).interact?.offer({
          id: 'clock-tower-bell-heist-start', x: CX, y: 1, z: CZ + 8, r: START_R, priority: 4,
          label: `Start bell heist - 4 pieces, finish pays ${PAY.heist} dollars`,
          act: () => this.start(),
        });
      }
      this.pieceRings.forEach((h, i) => { if (h) h.setColor(i === 0 ? 0xffb020 : 0x6e675a); });
      return;
    }
    // Active: steal pieces between rings.
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    if (this.wmCd > 0) this.wmCd -= dt;
    if (this.wmCd <= 0 && Math.abs(p.y) < 2.5 && Math.hypot(p.x - this.wmPos.x, p.z - this.wmPos.z) < 4) {
      this.wmCd = 8;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('WATCHMAN SPOTTED YOU', '-10 seconds - break line of sight');
      this.snd('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
      try { this.game.wanted.addHeat(30); } catch { /* heat optional */ }
    }
    const [pdx, pdz] = PIECES[this.stage];
    this.blip.x = CX + pdx; this.blip.z = CZ + pdz;
    this.game.frameBlips.push(this.blip);
    this.pieceRings.forEach((h, i) => { h.setVisible(i === this.stage); if (i === this.stage) h.setColor(this.ringLeft > 0 ? 0xff4444 : 0xffb020); });
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60);
    const secs = String(Math.floor(Math.max(0, this.timeLeft) % 60)).padStart(2, '0');
    this.setHud(`PIECE ${this.stage + 1}/4 - ${mins}:${secs} left${this.ringLeft > 0 ? ' - RINGING! WAIT!' : ` - next ring ${this.ringGap}s`} - ${Math.round(Math.hypot(p.x - (CX + pdx), p.z - (CZ + pdz)))}m`);
    if (onFoot && Math.hypot(p.x - (CX + pdx), p.z - (CZ + pdz)) < 3.4 && Math.abs(p.y) < 2.5) {
      (this.game as any).interact?.offer({
        id: 'clock-tower-bell-heist-grab', x: CX + pdx, y: 1, z: CZ + pdz, r: 3.4, priority: 8, hold: HOLD_S,
        label: `Hold to steal bell piece ${this.stage + 1}/4 - +${PAY.petty} dollars`,
        act: () => this.grabPiece(),
      });
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, stage: this.stage, timeLeft: Math.round(this.timeLeft), ring: this.ringLeft > 0, ropeLen: this.ropeLen };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    for (const m of this.myMats) m.dispose();
    for (const h of this.pieceRings) h.remove();
    for (const h of this.poolHandles) h.remove();
    this.beamHandle.remove();
    this.hud?.remove();
    delete (this.game as any).clockTowerBellHeist;
  }
}
