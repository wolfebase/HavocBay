import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { charge } from '../core/Wallet';
import { PAY } from './Bank';

const CX = -630, CZ = 300;
const NEAR = 300;
const RUN_TIME = 150;
const GOAL = 6;
const POSE_T = 7;          // seconds a seal holds a pose
const RECHARGE = 3.5;      // seconds the flash stays hot after any shot
const HOT_COST = 10;       // run seconds lost on a hot / empty shot
const HOT_HEAT = 25;       // wanted heat when a startled seal bolts
const SHOOT_R = 8;         // offer range from the hide

interface Seal {
  x: number; z: number; topY: number; phase: number;
  state: 'away' | 'pose';
  timer: number; poseT: number;
  mesh: THREE.Mesh; ring: InstHandle;
}

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  if (n.hasAttribute('uv')) n.deleteAttribute('uv');
  return n;
}
function put(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z); return g;
}

export class SealPhotoSafari implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // hide / jetty / rocks / boat / photographer: run only, SEAL sign + ring stay at rest
  private disposed = false;
  private seals: Seal[] = [];
  private sealGeo: THREE.BufferGeometry | null = null;
  private lampMat = mats.unique({ color: 0xc9a227, roughness: 0.35, metalness: 0.7, emissive: 0xffc84d, emissiveIntensity: 0.8 });
  private flash: InstHandle | null = null;
  private startRing: InstHandle | null = null;
  private ped: CharacterModel | null = null;
  private waterX = -648;
  private waterY = -0.6;
  private running = false;
  private left = RUN_TIME;
  private photos = 0;
  private hot = 0;        // flash recharge remaining; > 0 = hot
  private flashT = 0;     // flash orb visible timer
  private poseWait = 0;   // delay before the next seal poses
  private nextSeal = 0;   // round-robin rock index
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#3ce0d0', size: 9 };

  constructor(private game: Game) {
    (game as any).sealPhotoSafari = this;
    this.group.name = 'seal-photo-safari';
    this.game.gfx.scene.add(this.group);
    this.group.add(this.runGroup);
    this.runGroup.visible = false;
    this.findWaterline();
    this.buildHide();
    this.buildJetty();
    this.buildRocks();
    this.buildBoat();
    this.buildSeals();
    this.buildPed();
    props.add(this.group, 'neon', { x: CX + 2.2, y: 3.4, z: CZ, rotY: -Math.PI / 2, text: 'SEAL', color: 0x2fd8c8 });
    props.add(this.runGroup, 'lamp', { x: CX + 7.5, z: CZ + 3, rotY: 0.4 });
    props.add(this.runGroup, 'floodlight', { x: CX + 7, z: CZ - 4, rotY: -Math.PI / 2, color: 0xffd98a });
    props.add(this.runGroup, 'stall', { x: CX + 6, z: CZ + 7.5, rotY: -Math.PI / 2, text: 'PHOTOS', color: 0x2f8f8a });
    props.add(this.runGroup, 'cones', { x: CX + 5.5, z: CZ - 5.5, rotY: 0.3, color: 0xff7a2a });
    this.flash = inst.add('orb', { x: -649, y: 3.6, z: CZ, scale: 3, color: 0xffffff, owner: this.runGroup });
    this.flash.setVisible(false);
    this.startRing = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 2.5, color: 0x3ce0d0, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef5ec;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { /* hud optional */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }
  private isWater(x: number, z: number): boolean {
    try { return this.game.city.isWater(x, z); } catch { return false; }
  }
  private waterLevelAt(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* sea fallback */ }
    return -0.6;
  }

  private findWaterline() {
    for (let x = CX; x >= CX - 80; x -= 1) {
      if (this.isWater(x, CZ)) { this.waterX = x; break; }
      if (x === CX - 80) this.waterX = CX - 28;
    }
    this.waterY = this.waterLevelAt(this.waterX, CZ);
  }

  private merged(parts: THREE.BufferGeometry[]): THREE.Mesh {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return new THREE.Mesh(new THREE.BufferGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }));
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.runGroup.add(mesh);
    return mesh;
  }

  private buildHide() {
    const P: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) =>
      P.push(tint(flat(put(new THREE.BoxGeometry(w, h, d), x, y, z, 0, ry, 0)), hex));
    const x0 = CX - 2.25, x1 = CX + 2.25, z0 = CZ - 3, z1 = CZ + 3;
    // corner posts, dark weathered wood
    for (const px of [x0, x1]) for (const pz of [z0, z1]) box(0.28, 3.1, 0.28, px, 1.55, pz, 0x4a3826);
    // east (back) wall + sample-photo panels facing the quay
    for (let i = 0; i < 5; i++) box(0.14, 2.5, 1.1, x1 - 0.08, 1.35, CZ - 2.4 + i * 1.2, i % 2 ? 0x7a5c3a : 0x5f6f6b);
    for (let i = 0; i < 3; i++) box(0.06, 0.85, 0.7, x1 + 0.06, 1.35, CZ - 0.8 + i * 0.8, 0xd8d2c4);
    // north / south slatted walls (rust + teal)
    for (const pz of [z0, z1]) {
      for (let i = 0; i < 7; i++) box(0.3, 2.5, 0.12, CX - 1.8 + i * 0.6, 1.35, pz, i % 2 ? 0x2f8f8a : 0x8a4a30);
      box(4.5, 0.16, 0.16, CX, 2.66, pz, 0x543f28);
      box(4.5, 0.14, 0.16, CX, 0.28, pz, 0x4a3826);
    }
    // west opening: lintel + two short side slats, counter inside
    box(0.16, 0.5, 6, x0, 2.85, CZ, 0x8a4a30);
    box(0.14, 2.5, 0.9, x0, 1.35, CZ - 2.55, 0x2f8f8a);
    box(0.14, 2.5, 0.9, x0, 1.35, CZ + 2.55, 0x2f8f8a);
    box(0.7, 0.1, 5.2, CX - 0.8, 1.0, CZ, 0x6e5638);   // counter
    for (const pz of [CZ - 2.2, CZ + 2.2]) box(0.6, 1.0, 0.6, CX - 0.8, 0.5, pz, 0x4a3826);
    // pitched corrugated roof, ridge along z
    box(2.9, 0.12, 6.6, CX - 0.75, 3.35, CZ, 0x9a5a34, 0);
    box(2.9, 0.12, 6.6, CX + 0.75, 3.35, CZ, 0x7d4526, 0);
    P.push(tint(flat(put(new THREE.BoxGeometry(0.18, 0.18, 6.7), CX, 3.48, CZ)), 0x543f28));
    box(4.9, 0.14, 0.14, CX, 3.18, CZ - 3.28, 0x4a3826);
    box(4.9, 0.14, 0.14, CX, 3.18, CZ + 3.28, 0x4a3826);
    // tripod + camera, aimed west at the rocks
    for (let i = 0; i < 3; i++) {
      const a = i * (Math.PI * 2 / 3) + 0.5;
      P.push(tint(flat(put(new THREE.CylinderGeometry(0.04, 0.04, 1.3, 6), CX - 1.5 + Math.cos(a) * 0.35, 0.6, CZ + Math.sin(a) * 0.35, Math.cos(a) * 0.5, 0, -Math.sin(a) * 0.5)), 0x22262b));
    }
    box(0.5, 0.3, 0.32, CX - 1.5, 1.35, CZ, 0x22262b);
    box(0.18, 0.22, 0.22, CX - 1.85, 1.35, CZ, 0x3a4048);
    this.merged(P);
    // hide lamp on one unique emissive material, shared with the pose lamp
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.2, 0.3), this.lampMat);
    lamp.position.set(CX, 2.85, CZ); this.runGroup.add(lamp);
  }

  private buildJetty() {
    const P: THREE.BufferGeometry[] = [];
    const deck = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) =>
      P.push(tint(flat(put(new THREE.BoxGeometry(w, h, d), x, y, z)), hex));
    deck(20.5, 0.28, 4.2, -640, 0.55, CZ, 0x8a6a42);
    deck(4.6, 0.28, 6.2, -649.5, 0.55, CZ, 0x7d5f3a);
    deck(20.5, 0.3, 0.35, -640, 0.28, CZ - 1.9, 0x5e4a30);
    deck(20.5, 0.3, 0.35, -640, 0.28, CZ + 1.9, 0x5e4a30);
    for (const px of [-631, -637, -643, -649]) {
      for (const pz of [CZ - 1.7, CZ + 1.7]) deck(0.38, 1.5, 0.38, px, -0.15, pz, 0x4a3a28);
      deck(0.3, 1.15, 0.3, px, 1.2, CZ - 2.15, 0x6b5236);
      deck(0.3, 1.15, 0.3, px, 1.2, CZ + 2.15, 0x6b5236);
    }
    deck(20.5, 0.14, 0.14, -640, 1.75, CZ - 2.15, 0x9c7c4e);
    deck(20.5, 0.14, 0.14, -640, 1.75, CZ + 2.15, 0x9c7c4e);
    deck(20.5, 0.12, 0.12, -640, 1.2, CZ - 2.15, 0x8a6a42);
    deck(20.5, 0.12, 0.12, -640, 1.2, CZ + 2.15, 0x8a6a42);
    this.merged(P);
    // pose lamp: pole at the jetty tip, head over the rocks, same lamp material
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 3.2, 8), mats.std({ color: 0x4a3a28, roughness: 0.8 }));
    post.position.set(-650.5, 2.15, CZ); this.runGroup.add(post);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.38, 0.5), this.lampMat);
    head.position.set(-650.5, 3.7, CZ); this.runGroup.add(head);
  }

  private buildRocks() {
    const P: THREE.BufferGeometry[] = [];
    const spots = [[this.waterX - 5, CZ - 9], [this.waterX - 9, CZ], [this.waterX - 5, CZ + 9]];
    for (const [rx, rz] of spots) {
      const r = new THREE.DodecahedronGeometry(1.5, 0);
      r.scale(1.5, 0.75, 1.1); P.push(tint(flat(put(r, rx, this.waterY + 0.35, rz)), 0x6b6f72));
      const r2 = new THREE.DodecahedronGeometry(1, 0);
      r2.scale(1.1, 0.6, 0.9); P.push(tint(flat(put(r2, rx + 1.4, this.waterY + 0.15, rz + 0.6)), 0x565b5e));
      const r3 = new THREE.DodecahedronGeometry(0.7, 0);
      r3.scale(0.9, 0.5, 0.8); P.push(tint(flat(put(r3, rx - 1.3, this.waterY + 0.1, rz - 0.7)), 0x7d7a72));
    }
    this.merged(P);
  }

  private buildBoat() {
    let bx = this.waterX - 8; const bz = CZ + 13; let guard = 0;
    while (!this.isWater(bx, bz) && guard++ < 20) bx -= 2;
    const P: THREE.BufferGeometry[] = [];
    const part = (w: number, h: number, d: number, x: number, y: number, z: number, ry: number, hex: number) =>
      P.push(tint(flat(put(new THREE.BoxGeometry(w, h, d), x, y, z, 0, ry, 0)), hex));
    part(4.6, 0.7, 1.9, bx, this.waterY + 0.4, bz, 0.35, 0x3a6b8a);
    part(1.6, 0.5, 1.95, bx - 1.5, this.waterY + 0.75, bz, 0.35, 0x2f5a74);
    part(3.4, 0.12, 1.7, bx, this.waterY + 0.85, bz, 0.35, 0x8a6a42);
    part(3.2, 0.35, 0.12, bx, this.waterY + 1.05, bz - 0.85, 0.35, 0x9c7c4e);
    part(3.2, 0.35, 0.12, bx, this.waterY + 1.05, bz + 0.85, 0.35, 0x9c7c4e);
    part(0.9, 0.16, 1.5, bx - 0.6, this.waterY + 0.95, bz, 0.35, 0xb98d54);
    part(0.9, 0.16, 1.5, bx + 1.0, this.waterY + 0.95, bz, 0.35, 0xb98d54);
    part(0.45, 0.7, 0.5, bx + 2.5, this.waterY + 1.0, bz, 0.35, 0x22262b);
    part(1.4, 0.55, 1.3, bx + 0.4, this.waterY + 1.25, bz, 0.35, 0x2f5a74);
    P.push(tint(flat(put(new THREE.CylinderGeometry(0.06, 0.06, 3.4, 8), bx - 1.2, this.waterY + 2.6, bz)), 0x6b5236));
    P.push(tint(flat(put(new THREE.ConeGeometry(1.15, 2.6, 4), bx - 1.2, this.waterY + 3.9, bz, 0, Math.PI / 4, 0)), 0xd8d2c4));
    this.merged(P);
  }

  private buildSeals() {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.SphereGeometry(1, 14, 10); body.scale(0.55, 0.42, 1.15);
    parts.push(tint(flat(put(body, 0, 0.34, 0)), 0x6b7280));
    const belly = new THREE.SphereGeometry(1, 12, 8); belly.scale(0.44, 0.3, 0.95);
    parts.push(tint(flat(put(belly, 0, 0.22, 0.05)), 0xb9c0c8));
    parts.push(tint(flat(put(new THREE.SphereGeometry(0.34, 12, 9), 0, 0.62, 0.95)), 0x7d8590));
    const snout = new THREE.SphereGeometry(0.2, 10, 8); snout.scale(1, 0.7, 1.1);
    parts.push(tint(flat(put(snout, 0, 0.56, 1.25)), 0xc7cdd4));
    for (const s of [-1, 1]) {
      parts.push(tint(flat(put(new THREE.BoxGeometry(0.55, 0.07, 0.34), s * 0.62, 0.28, 0.35, 0, 0, s * 0.35)), 0x565e68));
      parts.push(tint(flat(put(new THREE.BoxGeometry(0.5, 0.06, 0.3), s * 0.22, 0.3, -1.15, 0, 0, s * 0.2)), 0x565e68));
      parts.push(tint(flat(put(new THREE.SphereGeometry(0.045, 8, 6), s * 0.14, 0.7, 1.18)), 0x14181d));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.sealGeo = geo;
    const spots = [[this.waterX - 5, CZ - 9], [this.waterX - 9, CZ], [this.waterX - 5, CZ + 9]];
    for (let i = 0; i < 3; i++) {
      let [x, z] = spots[i];
      let guard = 0;
      while (!this.isWater(x, z) && guard++ < 24) x -= 2;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.visible = false;
      mesh.rotation.y = Math.PI / 2;
      this.runGroup.add(mesh);
      const ring = inst.add('ring', { x, y: this.waterY + 0.12, z, scale: 1.8, color: 0xffd23f, owner: this.runGroup });
      ring.setVisible(false);
      this.seals.push({ x, z, topY: this.waterY + 1.05, phase: i * 1.37, state: 'away', timer: 4 + i * 2, poseT: 0, mesh, ring });
    }
  }

  private buildPed() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.3));
      m.object.position.set(CX + 1.2, 0, CZ - 2.2);
      m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.runGroup.add(m.object);
      this.ped = m;
    } catch { /* photographer is dressing only */ }
  }

  start() {
    if (this.running || this.disposed) return;
    if (this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'seal photo safari')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed for a safari`);
      return;
    }
    this.running = true;
    this.runGroup.visible = true;
    this.left = RUN_TIME; this.photos = 0; this.hot = 0; this.poseWait = 1.2; this.nextSeal = 0;
    for (const s of this.seals) { s.state = 'away'; s.timer = 999; s.poseT = 0; s.mesh.visible = false; s.ring.setVisible(false); }
    this.game.bus.emit('mission', { kind: 'start', id: 'seal-photo-safari', text: `Photograph ${GOAL} posing seals` });
    this.game.hud.toast('SEAL SAFARI', `Wait for a pose, flash cold - ${GOAL} shots, ${PAY.gig} dollars`);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.runGroup.visible = false;
    this.setHud('');
    for (const s of this.seals) { s.state = 'away'; s.timer = 999; s.mesh.visible = false; s.ring.setVisible(false); }
  }

  busy(): boolean { return this.running; }

  private endRun(ok: boolean) {
    this.running = false;
    this.runGroup.visible = false;
    this.setHud('');
    for (const s of this.seals) { s.state = 'away'; s.mesh.visible = false; s.ring.setVisible(false); }
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'seal photo safari' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'seal-photo-safari' });
      this.game.hud.toast('SAFARI COMPLETE', `${GOAL} patient poses banked - +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'seal-photo-safari' });
      this.game.hud.toast('SAFARI OVER', 'The seals keep their dignity');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private posingSeal(): Seal | null {
    for (const s of this.seals) if (s.state === 'pose') return s;
    return null;
  }

  private shoot() {
    if (!this.running) return;
    this.flashT = 0.25;
    if (this.flash) { this.flash.set(-650.5, 3.7, CZ, 3); this.flash.setVisible(true); }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position }); } catch { /* sound optional */ }
    const s = this.posingSeal();
    if (s && this.hot <= 0) {
      this.photos++;
      this.hot = RECHARGE;
      s.state = 'away'; s.timer = 999; s.poseT = 0; s.mesh.visible = false; s.ring.setVisible(false);
      this.poseWait = 1.2;
      this.game.hud.toast(`POSE ${this.photos}/${GOAL}`, 'Patient shot - flash hot, wait for the next pose');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: this.game.player.position }); } catch { /* sound optional */ }
      if (this.photos >= GOAL) this.endRun(true);
      return;
    }
    // Hot flash or no pose: startle. Costs run time and raises heat; ruins the current pose.
    this.hot = RECHARGE;
    this.left = Math.max(0, this.left - HOT_COST);
    this.poseWait = 2.5;
    for (const o of this.seals) if (o.state === 'pose') { o.state = 'away'; o.timer = 999; o.mesh.visible = false; o.ring.setVisible(false); }
    try { this.game.wanted.addHeat(HOT_HEAT); } catch { /* wanted optional */ }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: this.game.player.position }); } catch { /* sound optional */ }
    this.game.hud.toast('STARTLED SEALS', this.hot > 0 && !s ? `Flash hot - minus ${HOT_COST} seconds` : `No pose - minus ${HOT_COST} seconds`);
    if (this.left <= 0) this.endRun(false);
  }

  private stepSeals(dt: number, t: number) {
    if (!this.running) return;
    if (this.hot > 0) this.hot -= dt;
    if (!this.posingSeal() && this.hot <= 0) {
      this.poseWait -= dt;
      if (this.poseWait <= 0) {
        const s = this.seals[this.nextSeal % this.seals.length]; this.nextSeal++;
        if (s) { s.state = 'pose'; s.poseT = POSE_T; s.mesh.visible = true; }
      }
    }
    for (const s of this.seals) {
      if (s.state !== 'pose') continue;
      s.poseT -= dt;
      if (s.poseT <= 0) { s.state = 'away'; s.timer = 999; s.mesh.visible = false; s.ring.setVisible(false); this.poseWait = 1.5; continue; }
      const bob = Math.sin(t * 1.4 + s.phase) * 0.06;
      s.mesh.position.set(s.x, s.topY + bob, s.z);
      s.mesh.rotation.y = Math.PI / 2 + Math.sin(t * 0.7 + s.phase) * 0.15;
      s.ring.set(s.x, this.waterY + 0.12, s.z, 1.8 + Math.sin(t * 6 + s.phase) * 0.12);
      s.ring.setColor(0xffd23f);
      s.ring.setVisible(true);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.running) this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const atHide = onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < SHOOT_R * SHOOT_R;
    if (!this.running && onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'seal-photo-safari-start', x: CX, y: 1, z: CZ, r: 6, priority: 3,
        label: `Start seal safari - ${GOAL} poses, ${PAY.petty} dollars`,
        act: () => this.start(),
      });
      this.setHud('SEAL SAFARI - patience is the lens: wait for a pose');
    } else if (!this.running) this.setHud('');
    if (this.running) {
      this.left -= dt;
      if (this.left <= 0) { this.endRun(false); return; }
      const posing = this.posingSeal() !== null;
      if (atHide) {
        (this.game as any).interact?.offer({
          id: 'seal-photo-safari-shoot', x: CX, y: 1, z: CZ, r: SHOOT_R, priority: 4, hold: 1,
          label: posing && this.hot <= 0 ? `Hold to shoot - seal posing ${this.photos + 1}/${GOAL}` : this.hot > 0 ? 'Hold to shoot - flash HOT' : 'Hold to shoot - waiting for a pose',
          act: () => this.shoot(),
        });
      }
      const secs = Math.max(0, Math.ceil(this.left));
      const state = posing && this.hot <= 0 ? 'SEAL POSING!' : this.hot > 0 ? `flash hot ${Math.ceil(this.hot)}s` : 'wait for a pose';
      this.setHud(`SEALS ${this.photos}/${GOAL} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left - ${state}`);
      this.game.frameBlips.push(this.blip);
    } else {
      this.game.frameBlips.push(this.blip);
    }
    if (this.flashT > 0) {
      this.flashT -= dt;
      if (this.flashT <= 0 && this.flash) this.flash.setVisible(false);
    }
    // One unique emissive material: pose lamp and hide lamp breathe together, flare on a shot.
    this.lampMat.emissiveIntensity = this.flashT > 0 ? 4 : 0.75 + Math.sin(this.game.time * 3) * 0.35 + (this.running && this.posingSeal() ? 0.6 : 0);
    this.stepSeals(d, this.game.time);
    if (this.running && this.ped && dx * dx + dz * dz < 120 * 120) this.ped.update(dt);
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.flash?.remove();
    this.startRing?.remove();
    for (const s of this.seals) s.ring.remove();
    this.seals.length = 0;
    if (this.sealGeo) this.sealGeo.dispose();
    this.lampMat.dispose();
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry !== this.sealGeo) m.geometry.dispose();
    });
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).sealPhotoSafari;
  }
}
