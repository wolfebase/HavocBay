import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

// Downtown Tower Storm Chase: the turn IS the light. A storm lamp on the
// west pavement of street x = 492 sweeps a beam round and round; a tower
// sign only lights while the beam turns to face it. Chase the turning
// storm, never the lit signs: a turned-away tap costs 10 s. Six facing
// lights bank PAY.gig; driving a sign into the lane adds 25 heat.
const CX = 478, CZ = -148; // storm mast, pavement west of street x = 492
const NEAR = 300;
const DUR = 180, NEED = 6, MISS_COST = 10;
const BEAM_SPEED = 0.21; // rad/s: a full turn in about 30 s
const FACE_TOL = 0.6; // radians either side of the bearing to a sign
const AMBER = 0xffb020, GLASS = 0x1c3f4a, STEEL = 0x8a93a6, DARK = 0x222633, RED = 0xff4433, GREEN = 0x3cdc5a;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  if (g.index) { const n = g.toNonIndexed(); g.dispose(); if (n.hasAttribute('uv')) n.deleteAttribute('uv'); return n; }
  if (g.hasAttribute('uv')) g.deleteAttribute('uv');
  return g;
}
interface Sign { x: number; z: number; bearing: number; facing: boolean; scored: boolean; downT: number; ring: InstHandle; col: number }
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
const _amber = new THREE.Color(AMBER), _dimAmber = new THREE.Color(0xcc7a00);

export class DowntownTowerStormChase implements System {
  static anchor = { x: 480, z: -148, r: 55 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private signs: Sign[] = [];
  private signMat: THREE.MeshBasicMaterial | null = null;
  private shell: InstBatch | null = null;
  private lastShellYaw = 0;
  private coneHandles: InstHandle[] = [];
  private marshal: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb020', size: 9 };
  private scored = 0;
  private timeLeft = 0;
  private stormYaw = 0;
  private checkAcc = 0;
  private cooldown = 0;
  private knockCd = 0;
  private marshalX = CX - 6;
  private marshalDir = 1;
  private heldWeather: string | null = null;

  constructor(private game: Game) {
    (game as any).downtownTowerStormChase = this;
    this.group.name = 'downtown-tower-storm-chase';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'downtowntowerstorm', name: 'STORM CHASE', glyph: 'S', bg: '#ffb020',
        rows: () => [{ t: 'Tower Storm Chase', s: this.active ? `${this.scored}/${NEED} lit - ${Math.ceil(this.timeLeft)}s left` : `6 storm-facing signs pay ${PAY.gig}`, act: () => this.start() }],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const glowParts: THREE.BufferGeometry[] = [];
    const signParts: THREE.BufferGeometry[] = [];
    const box = (hex: number, w: number, h: number, d: number, x: number, y: number, z: number) => {
      parts.push(tint(flat(new THREE.BoxGeometry(w, h, d)), hex).translate(x, y, z));
    };
    const glowBox = (w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) => {
      const g = tint(flat(new THREE.BoxGeometry(w, h, d)), AMBER);
      if (ry) g.rotateY(ry);
      glowParts.push(g.translate(x, y, z));
    };
    const signBox = (w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) => {
      const g = tint(flat(new THREE.BoxGeometry(w, h, d)), AMBER);
      if (ry) g.rotateY(ry);
      signParts.push(g.translate(x, y, z));
    };
    // Storm mast at the centre of the pavement, taller than the signs.
    box(DARK, 1.2, 0.3, 1.2, CX, 0.15, CZ);
    box(STEEL, 0.32, 5.2, 0.32, CX, 2.6, CZ);
    glowBox(0.5, 0.18, 0.5, CX, 5.15, CZ);
    box(STEEL, 0.2, 0.2, 2.6, CX, 4.55, CZ); // crossarm the head rides on
    // Six tower sign posts, zig-zag along the pavement so the storm beam
    // reaches each one at a different turn. Panels face east, to the road.
    for (let i = 0; i < NEED; i++) {
      const x = CX + (i % 2 === 0 ? -3.5 : 3.5), z = CZ - 12 + i * 4.8;
      box(DARK, 0.9, 0.25, 0.9, x, 0.12, z);
      box(STEEL, 0.24, 3.4, 0.24, x, 1.7, z);
      glowBox(0.34, 0.12, 0.34, x, 3.44, z);
      box(GLASS, 0.12, 1.1, 1.9, x + 0.16, 2.9, z); // glass face
      glowBox(0.16, 0.14, 1.98, x + 0.16, 3.48, z); // amber cap
      glowBox(0.16, 0.14, 1.98, x + 0.16, 2.32, z); // amber sill
      signBox(0.05, 1.06, 1.86, x + 0.24, 2.9, z); // lit sign face
      box(STEEL, 0.16, 1.14, 0.14, x + 0.16, 2.9, z - 0.95);
      box(STEEL, 0.16, 1.14, 0.14, x + 0.16, 2.9, z + 0.95);
      this.signs.push({
        x, z, bearing: Math.atan2(x - CX, z - CZ), facing: false, scored: false, downT: 0, col: AMBER,
        ring: inst.add('ring', { x, y: 0.06, z, scale: 1.8, color: AMBER, owner: this.group }),
      });
    }
    // Dressing, all on the pavement (x < 483): lamp, floodlight, STORM sign.
    box(DARK, 0.5, 0.2, 0.5, 474, 0.1, -158);
    box(STEEL, 0.18, 4.6, 0.18, 474, 2.3, -158);
    glowBox(0.5, 0.22, 0.34, 474, 4.7, -158);
    box(DARK, 0.5, 0.2, 0.5, 474, 0.1, -138);
    box(STEEL, 0.18, 3.8, 0.18, 474, 1.9, -138);
    box(STEEL, 0.16, 0.16, 1.2, 474, 3.85, -138);
    glowBox(0.4, 0.3, 0.5, 474, 4.05, -137.4, 0.4);
    box(STEEL, 0.16, 4.2, 0.16, 476, 2.1, -143.6);
    box(STEEL, 0.16, 4.2, 0.16, 476, 2.1, -140.4);
    box(DARK, 0.14, 2.0, 4.0, 476, 4.2, -142);
    signBox(0.07, 1.8, 3.7, 476.12, 4.2, -142);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.4 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    const glowGeo = mergeGeometries(glowParts, false);
    glowParts.forEach((p) => p.dispose());
    if (glowGeo) {
      this.geos.push(glowGeo);
      const mesh = new THREE.Mesh(glowGeo, mats.basic({ color: AMBER }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    this.signMat = mats.uniqueBasic({ color: AMBER });
    const signGeo = mergeGeometries(signParts, false);
    signParts.forEach((p) => p.dispose());
    if (signGeo) {
      this.geos.push(signGeo);
      const mesh = new THREE.Mesh(signGeo, this.signMat);
      mesh.castShadow = false;
      this.group.add(mesh);
    }
    // Moving storm shell: head + beam as ONE SharedInst batch (instance 0 head, 1 beam).
    this.shell = inst.batch('box', 2, { owner: this.group });
    this.shell.setColorAt(0, _amber); this.shell.setColorAt(1, _dimAmber);
    for (let i = 0; i < 3; i++) {
      this.coneHandles.push(inst.add('cone', { x: 479 - i * 1.1, y: 0, z: -162, scale: 0.45, color: AMBER, owner: this.group }));
    }
    // One marshal ped pacing the pavement.
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.41));
      m.object.position.set(this.marshalX, 0, CZ + 2.4);
      m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
      this.marshal = m; this.group.add(m.object);
    } catch { this.marshal = null; }
    // Parked real car in a kerb bay, 6 m off the street centre x = 492.
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(486, 0.9, -134), Math.PI / 2, AMBER);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.scored = 0; this.timeLeft = DUR;
    this.checkAcc = 0; this.cooldown = 0; this.knockCd = 0;
    for (const s of this.signs) { s.facing = false; s.scored = false; s.downT = 0; }
    try {
      const w = (this.game as any).weather;
      if (w?.setWeather) { this.heldWeather = typeof w.name === 'string' ? w.name : null; w.setWeather('storm', false); }
    } catch { this.heldWeather = null; }
    this.game.hud.toast('STORM CHASE', `Light a sign only while the storm faces it - ${NEED} pay ${PAY.gig} dollars`);
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-tower-storm-chase', text: 'Tower storm chase' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    for (const s of this.signs) { s.facing = false; if (s.col !== AMBER) { s.col = AMBER; s.ring.setColor(AMBER); } }
    if (this.heldWeather) {
      try { (this.game as any).weather?.setWeather(this.heldWeather, false); } catch { /* weather optional */ }
      this.heldWeather = null;
    }
    this.setHud('');
  }

  busy() { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private lightSign(i: number) {
    if (!this.active || this.disposed || this.cooldown > 0) return;
    const s = this.signs[i];
    if (!s || s.scored || s.downT > 0) return;
    this.cooldown = 0.7;
    if (s.facing) {
      s.scored = true; this.scored++;
      if (s.col !== GREEN) { s.col = GREEN; s.ring.setColor(GREEN); }
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'storm-facing sign lit' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.55, position: new THREE.Vector3(s.x, 2.5, s.z) });
      if (this.scored >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'tower storm chase' });
        this.game.hud.toast('BANKED', `+${PAY.gig} dollars - six signs lit by the storm`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'downtown-tower-storm-chase' });
        this.stop();
        return;
      }
      this.game.hud.toast('STORM ON IT', `${this.scored}/${NEED} lit - keep chasing the turn`);
    } else {
      this.timeLeft -= MISS_COST;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(s.x, 2.5, s.z) });
      this.game.hud.toast('TURNED AWAY', `The storm is not facing that sign - ${MISS_COST} s gone`);
    }
  }

  private checkFaces() {
    for (const s of this.signs) {
      if (s.downT > 0 || s.scored) { s.facing = false; continue; }
      let off = s.bearing - this.stormYaw;
      off = Math.atan2(Math.sin(off), Math.cos(off));
      s.facing = Math.abs(off) < FACE_TOL;
      const want = s.facing ? GREEN : AMBER;
      if (want !== s.col) { s.col = want; s.ring.setColor(want); }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 >= NEAR * NEAR) {
      const p = this.game.player.position;
      if (this.group.visible && (p.x - CX) ** 2 + (p.z - CZ) ** 2 > 60 * 60) this.group.visible = false;
      return;
    }
    if (!this.group.visible) this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    // The storm turns, live or idle, so the place reads from the show spot.
    this.stormYaw += BEAM_SPEED * d;
    if (this.shell && Math.abs(this.stormYaw - this.lastShellYaw) > 0.0001) {
      this.lastShellYaw = this.stormYaw;
      _q.setFromAxisAngle(_up, this.stormYaw);
      _m.compose(_p.set(CX, 4.7, CZ), _q, _s.set(0.55, 0.55, 0.9));
      this.shell.setMatrixAt(0, _m);
      _m.compose(_p.set(CX + Math.sin(this.stormYaw) * 5.5, 4.7, CZ + Math.cos(this.stormYaw) * 5.5), _q, _s.set(0.35, 0.35, 11));
      this.shell.setMatrixAt(1, _m);
    }
    if (this.marshal) {
      const nx = this.marshalX + this.marshalDir * d * (this.active ? 2.2 : 0.8);
      if (nx < CX - 6.5) this.marshalDir = 1;
      if (nx > CX + 6.5) this.marshalDir = -1;
      if (nx !== this.marshalX) {
        this.marshalX = nx;
        this.marshal.object.position.set(nx, 0, CZ + 2.4);
        this.marshal.object.rotation.y = this.marshalDir > 0 ? Math.PI / 2 : -Math.PI / 2;
      }
      try { this.marshal.update(d); } catch { /* not ready */ }
    }
    for (const s of this.signs) {
      if (s.downT > 0) { s.downT -= d; if (s.downT <= 0 && s.col !== AMBER) { s.col = AMBER; s.ring.setColor(AMBER); } }
    }
    const nearSpot = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100;
    if (!this.active) {
      if (nearSpot) {
        (this.game as any).interact?.offer({
          id: 'downtown-tower-storm-start', x: CX, y: 1, z: CZ, r: 8, priority: 5,
          label: `Start the storm chase - ${NEED} facing signs pay ${PAY.gig} dollars`,
          act: () => this.start(),
        });
        this.game.frameBlips.push(this.blip);
        this.setHud('Storm chase - tap to start, light only facing signs');
      } else this.setHud('');
      return;
    }
    this.timeLeft -= d;
    this.cooldown = Math.max(0, this.cooldown - d);
    this.knockCd = Math.max(0, this.knockCd - d);
    if (this.timeLeft <= 0) {
      this.game.hud.toast('TIME UP', `${this.scored}/${NEED} signs lit`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'downtown-tower-storm-chase' });
      this.stop();
      return;
    }
    // Face check at 10 Hz only while live.
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.checkFaces(); }
    // Driving fast into a sign knocks it into the lane: +25 heat.
    const v = this.game.player.vehicle;
    if (v && this.knockCd <= 0 && v.speed > 10) {
      for (const s of this.signs) {
        if (s.downT > 0 || s.scored) continue;
        if ((p.x - s.x) ** 2 + (p.z - s.z) ** 2 < 9) {
          s.downT = 8; s.facing = false; if (s.col !== RED) { s.col = RED; s.ring.setColor(RED); } this.knockCd = 2;
          try { this.game.wanted.addHeat(25); } catch { /* wanted optional */ }
          this.game.hud.toast('SIGN IN THE LANE', 'Knocked into traffic - heat up');
          (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactSoft_heavy_001.ogg', { volume: 0.6, position: new THREE.Vector3(s.x, 1, s.z) });
          break;
        }
      }
    }
    // One tap offer per sign (phones get a button each); light only a facing one.
    for (let i = 0; i < this.signs.length; i++) {
      const s = this.signs[i];
      const dist2 = (p.x - s.x) ** 2 + (p.z - s.z) ** 2;
      if (dist2 >= 12.25) continue;
      (this.game as any).interact?.offer({
        id: `downtown-tower-storm-sign-${i}`, x: s.x, y: 1, z: s.z, r: 3.5, priority: 6,
        label: s.scored ? `Sign ${i + 1} lit` : s.downT > 0 ? `Sign ${i + 1} down` : s.facing ? `LIGHT SIGN ${i + 1} - STORM IS ON IT! +${PAY.petty}` : `Wait for the turn - sign ${i + 1}`,
        act: () => this.lightSign(i),
      });
    }
    this.game.frameBlips.push(this.blip);
    const anyFacing = this.signs.some((s) => s.facing);
    this.setHud(`${anyFacing ? 'STORM ON A SIGN!' : 'Storm turning...'} ${this.scored}/${NEED} - ${Math.ceil(this.timeLeft)}s`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, lit: this.scored, timeLeft: Math.ceil(this.timeLeft), stormYaw: +this.stormYaw.toFixed(2), facing: this.signs.filter((s) => s.facing).length, signs: this.signs.length };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.signMat?.dispose();
    this.shell?.dispose();
    for (const h of this.coneHandles) h.remove();
    this.coneHandles.length = 0;
    for (const s of this.signs) s.ring.remove();
    this.signs.length = 0;
    this.hud?.remove();
    delete (this.game as any).downtownTowerStormChase;
  }
}
