import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

// Neon Sign Storm Chase: the face is the flag. Six neon signs swing on a
// pavement rail south of street z = -328; a sign only scores while its face
// turns toward the player. Chase the turning signs, never the lit ones: a
// turned-away tap costs 10 s. Six facing scores bank PAY.gig.
const CX = -372, CZ = -316;
const NEAR = 300;
const DUR = 180, NEED = 6, MISS_COST = 10;
const PINK = 0xff2d95, CYAN = 0x35e0ff, WARM = 0xffe6b8, GREEN = 0x3cdc5a;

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
interface Sign { pivot: THREE.Object3D; x: number; z: number; phase: number; speed: number; facing: boolean; scored: boolean; downT: number }

export class NeonStripSignStormChase implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private signs: Sign[] = [];
  private rings: InstHandle[] = [];
  private faceMat: THREE.MeshStandardMaterial | null = null;
  private chaser: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff2d95', size: 9 };
  private scored = 0;
  private timeLeft = 0;
  private startAt = 0;
  private checkAcc = 0;
  private cooldown = 0;
  private chaserX = CX - 6;
  private chaserDir = 1;
  private knockCd = 0;

  constructor(private game: Game) {
    (game as any).neonStripSignStormChase = this;
    this.group.name = 'neon-strip-sign-storm-chase';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'neonstripsignstorm', name: 'SIGN STORM', glyph: 'S', bg: '#ff2d95',
        rows: () => [{ t: 'Sign Storm Chase', s: this.active ? `${this.scored}/${NEED} facing - ${Math.ceil(this.timeLeft)}s left` : `6 facing signs pay ${PAY.gig}`, act: () => this.start() }],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    // Chase front + sign rail in ONE merged mesh (vertex colours, one draw):
    // two end posts, a top chase bar, the sign rail, feet and trim.
    const parts: THREE.BufferGeometry[] = [];
    const box = (hex: number, w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (rx || ry || rz) g.rotateX(rx), g.rotateY(ry), g.rotateZ(rz);
      parts.push(tint(flat(g), hex).translate(x, y, z));
    };
    for (const ox of [-9.5, 9.5]) {
      box(0x222633, 0.6, 0.18, 2.4, CX + ox, 0.09, CZ);
      box(0x39415c, 0.3, 4.4, 0.3, CX + ox, 2.2, CZ - 0.7);
      box(0x39415c, 0.3, 4.4, 0.3, CX + ox, 2.2, CZ + 0.7);
      box(PINK, 0.36, 0.12, 2.0, CX + ox, 4.45, CZ);
    }
    box(CYAN, 19.6, 0.28, 0.28, CX, 4.35, CZ); // chase bar
    box(PINK, 19.6, 0.1, 0.34, CX, 4.22, CZ);
    box(0x2a2438, 19.6, 0.22, 0.22, CX, 3.1, CZ); // sign rail
    box(WARM, 19.6, 0.08, 0.3, CX, 3.22, CZ);
    for (let i = 0; i < NEED; i++) {
      const x = CX - 7.5 + i * 3;
      box(0x39415c, 0.22, 3.1, 0.22, x, 1.55, CZ);
      box(i % 2 ? CYAN : PINK, 0.3, 0.1, 0.3, x, 3.05, CZ);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    // Six swinging sign panels (shared geometry, two shared basic mats).
    const panelGeo = new THREE.BoxGeometry(1.7, 1.1, 0.12);
    this.geos.push(panelGeo);
    const pinkMat = mats.basic({ color: PINK });
    const cyanMat = mats.basic({ color: CYAN });
    for (let i = 0; i < NEED; i++) {
      const x = CX - 7.5 + i * 3;
      const pivot = new THREE.Object3D();
      pivot.position.set(x, 2.45, CZ);
      const panel = new THREE.Mesh(panelGeo, i % 2 ? cyanMat : pinkMat);
      panel.position.set(0, -0.15, 0.35);
      panel.castShadow = false;
      pivot.add(panel);
      this.group.add(pivot);
      this.signs.push({ pivot, x, z: CZ, phase: i * 1.13, speed: 0.85 + (i % 3) * 0.18, facing: false, scored: false, downT: 0 });
      this.rings.push(inst.add('ring', { x, y: 0.06, z: CZ + 1.4, scale: 1.6, color: PINK, owner: this.group }));
    }
    // Face lamp: one unique emissive material, green while a sign faces you.
    this.faceMat = mats.unique({ color: 0x111111, emissive: PINK, emissiveIntensity: 1.5, roughness: 0.4 });
    const lampGeo = new THREE.BoxGeometry(0.55, 0.55, 0.2);
    this.geos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.faceMat);
    lamp.position.set(CX, 3.9, CZ + 0.4); lamp.castShadow = false;
    this.group.add(lamp);
    // Dressing: at most 6 PropKit props, all on the pavement (z >= -318).
    props.add(this.group, 'neon', { x: CX - 8, y: 4.2, z: -318, rotY: Math.PI, text: 'CHASE', color: PINK });
    props.add(this.group, 'lamp', { x: CX + 8, z: -312 });
    props.add(this.group, 'floodlight', { x: CX - 11, z: -312, rotY: 0.4, color: CYAN });
    props.add(this.group, 'cones', { x: CX + 11.5, z: -312, color: PINK });
    props.add(this.group, 'cones', { x: CX - 11.5, z: -312, rotY: 0.5, color: CYAN });
    // One chaser ped pacing the rail.
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('gang', false, () => 0.37));
      m.object.position.set(this.chaserX, 0, CZ + 2.2);
      m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
      this.chaser = m; this.group.add(m.object);
    } catch { this.chaser = null; }
    // Parked real car in a kerb bay (6.4 m off street centre z = -328).
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 6, 0.9, -321.6), Math.PI / 2, CYAN);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.scored = 0; this.timeLeft = DUR; this.startAt = this.game.time;
    this.checkAcc = 0; this.cooldown = 0; this.knockCd = 0;
    for (const s of this.signs) { s.facing = false; s.scored = false; s.downT = 0; }
    this.game.hud.toast('SIGN STORM', `Tap only while a sign faces you - ${NEED} pay ${PAY.gig} dollars`);
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-strip-sign-storm-chase', text: 'Sign storm chase' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    if (this.faceMat) this.faceMat.emissive.setHex(PINK);
    for (const h of this.rings) h.setColor(PINK);
    this.setHud('');
  }

  busy() { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private nearestSign(): Sign | null {
    const p = this.game.player.position;
    let best: Sign | null = null, bd = 1e9;
    for (const s of this.signs) {
      const d = (p.x - s.x) ** 2 + (p.z - s.z) ** 2;
      if (d < bd) { bd = d; best = s; }
    }
    return bd < 49 ? best : null;
  }

  private score() {
    if (!this.active || this.disposed || this.cooldown > 0) return;
    this.cooldown = 0.7;
    const s = this.nearestSign();
    if (!s) { this.game.hud.toast('TOO FAR', 'Get close to a sign'); return; }
    if (s.downT > 0) { this.game.hud.toast('SIGN DOWN', 'That sign is knocked out'); return; }
    if (s.facing && !s.scored) {
      s.scored = true; this.scored++;
      this.game.bus.emit('cash', { amount: Math.floor(PAY.petty / NEED) + 1, reason: 'sign facing you' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.55, position: new THREE.Vector3(s.x, 2, CZ) });
      if (this.scored >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'sign storm chase' });
        this.game.hud.toast('BANKED', `+${PAY.gig} dollars - six facing signs`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'neon-strip-sign-storm-chase' });
        this.stop();
        return;
      }
      this.game.hud.toast('FACE TO FACE', `${this.scored}/${NEED} - keep chasing the turn`);
    } else {
      this.timeLeft -= MISS_COST;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(s.x, 2, CZ) });
      this.game.hud.toast('TURNED AWAY', `That sign is not facing you - ${MISS_COST} s gone`);
    }
  }

  private checkFaces() {
    const p = this.game.player.position;
    let anyFacing = false;
    for (let i = 0; i < this.signs.length; i++) {
      const s = this.signs[i];
      if (s.downT > 0) { s.facing = false; continue; }
      const toPlayer = Math.atan2(p.x - s.x, p.z - s.z);
      let off = toPlayer - s.pivot.rotation.y;
      off = Math.atan2(Math.sin(off), Math.cos(off));
      s.facing = Math.abs(off) < 0.55;
      if (s.facing) anyFacing = true;
      if (this.rings[i]) this.rings[i].setColor(s.scored ? WARM : s.facing ? GREEN : PINK);
    }
    if (this.faceMat) this.faceMat.emissive.setHex(anyFacing ? GREEN : PINK);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    // Signs swing on the rail, always while on camera.
    const t = this.game.time - (this.active ? this.startAt : 0);
    for (const s of this.signs) {
      s.pivot.rotation.y = Math.sin(t * s.speed + s.phase) * 1.15;
      if (s.downT > 0) { s.downT -= d; if (s.downT <= 0) s.scored = false; }
    }
    // Chaser paces the pavement.
    if (this.chaser) {
      this.chaserX += this.chaserDir * d * (this.active ? 2.2 : 0.8);
      if (this.chaserX < CX - 8.5) this.chaserDir = 1;
      if (this.chaserX > CX + 8.5) this.chaserDir = -1;
      this.chaser.object.position.set(this.chaserX, 0, CZ + 2.2);
      this.chaser.object.rotation.y = this.chaserDir > 0 ? Math.PI / 2 : -Math.PI / 2;
      try { this.chaser.update(d); } catch { /* not ready */ }
    }
    const nearSpot = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100;
    if (!this.active) {
      if (nearSpot) {
        (this.game as any).interact?.offer({
          id: 'neon-strip-sign-storm-start', x: CX, y: 1, z: CZ, r: 8, priority: 5,
          label: `Start the sign storm - ${NEED} facing signs pay ${PAY.gig} dollars`,
          act: () => this.start(),
        });
        this.game.frameBlips.push(this.blip);
        this.setHud('Sign storm - tap to start, chase the turning signs');
      } else this.setHud('');
      return;
    }
    this.timeLeft -= d;
    this.cooldown = Math.max(0, this.cooldown - d);
    this.knockCd = Math.max(0, this.knockCd - d);
    if (this.timeLeft <= 0) {
      this.game.hud.toast('TIME UP', this.scored ? `${this.scored}/${NEED} facing signs` : 'No facing signs scored');
      this.game.bus.emit('mission', { kind: this.scored >= NEED ? 'pass' : 'fail', id: 'neon-strip-sign-storm-chase' });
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
        if (s.downT > 0) continue;
        if ((p.x - s.x) ** 2 + (p.z - s.z) ** 2 < 9) {
          s.downT = 6; s.facing = false; this.knockCd = 2;
          this.game.wanted.addHeat(25);
          this.game.hud.toast('SIGN IN THE LANE', 'Knocked into traffic - heat up');
          (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactSoft_heavy_001.ogg', { volume: 0.6, position: new THREE.Vector3(s.x, 1, CZ) });
          break;
        }
      }
    }
    const nearest = this.nearestSign();
    (this.game as any).interact?.offer({
      id: 'neon-strip-sign-storm-score', x: CX, y: 1, z: CZ, r: 8, priority: 6,
      label: nearest && nearest.facing && !nearest.scored ? `TAP - SIGN IS FACING YOU! ${this.scored}/${NEED}` : `Wait for a face - ${this.scored}/${NEED}`,
      act: () => this.score(),
    });
    this.game.frameBlips.push(this.blip);
    this.setHud(`${nearest && nearest.facing ? 'FACE!' : 'TURNING...'} ${this.scored}/${NEED} - ${Math.ceil(this.timeLeft)}s`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, scored: this.scored, timeLeft: Math.ceil(this.timeLeft), facing: this.signs.filter((s) => s.facing).length, signs: this.signs.length };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    if (this.faceMat) this.faceMat.dispose();
    for (const h of this.rings) h.remove();
    this.rings.length = 0;
    this.hud?.remove();
    delete (this.game as any).neonStripSignStormChase;
  }
}
