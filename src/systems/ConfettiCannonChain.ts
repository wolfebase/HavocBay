/**
 * S1671 - Confetti Cannon Chain: lay a fuse of colour, light one, watch it pop.
 * The fun is G6 chain reaction with setup: place up to 8 cannons on a plaza,
 * light the first, and each pop scares the crowd (and the next cannon) into
 * the next one. No firing, no aiming - the plan is the play.
 * Plaza (-369, 588) on the sidewalk north of the z=574 road, 12:00-20:00,
 * on foot. Setup lasts 240 s; a chain of 3+ pays PAY.job scaled by chain
 * squared, a chain of 8 also pays PAY.gig, lighting a chain under 3 costs
 * a 10 s cooldown. Perf: one cannon batch + one disc batch (R3), one blip,
 * 6 local crowd peds, chain/fuses in fixedUpdate only, early return >300 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = -369, CZ = 581;       // anchor (spec) - sidewalk by the z=574 road
const PZ = 588;                  // plaza centre, clear of the driving lanes
const NEAR = 300;
const MAX_CANNONS = 8, SETUP_SECS = 240, REACH = 9, COOLDOWN = 10;
const PALETTE = [0xff3d5e, 0xffd23f, 0x35e0ff, 0x3cdc5a, 0xb56bff, 0xff7a1a, 0xff5ad2, 0x7dff6a];
const _dummy = new THREE.Object3D();
const _pos = new THREE.Vector3();
const WOOD = 0x9a7b58, CREAM = 0xf2ece0, NAVY = 0x24384e, CURTAIN = 0x8a3a2e, GILT = 0xd8c98a, BRASS = 0xb08d4a;
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z); return tint(flat(g), hex);
}

interface Cannon { x: number; z: number; gy: number; state: number; fuse: number }
interface Ped { model: CharacterModel; x: number; z: number; hx: number; hz: number; fleeT: number; dx: number; dz: number }
interface Particle { alive: boolean; x: number; y: number; z: number; vx: number; vy: number; vz: number; life: number }

export class ConfettiCannonChain implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private cannons: Cannon[] = [];
  private cannonBatch!: InstBatch;
  private discBatch!: InstBatch;
  private parts!: InstBatch;
  private ring!: ReturnType<typeof inst.add>;
  private runGroup = new THREE.Group();
  private scatter!: InstBatch;
  private myGeos: THREE.BufferGeometry[] = [];
  private blip: Blip = { x: CX, z: PZ, color: '#ff5ad2', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private phase: 'idle' | 'setup' | 'chaining' = 'idle';
  private placed = 0;
  private chain = 0;
  private setupLeft = 0;
  private cooldown = 0;
  private particles: Particle[] = [];
  private peds: Ped[] = [];
  private centerGy = 0.18;
  private wins = 0;
  private bestChain = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).confettiCannonChain = this;
    this.group.name = 'confetti-cannon-chain';
    game.gfx.scene.add(this.group);
    this.centerGy = this.ground(CX, PZ);
    for (let i = 0; i < MAX_CANNONS; i++) this.cannons.push({ x: CX, z: PZ, gy: this.centerGy, state: 3, fuse: 0 });
    this.group.add(this.runGroup);
    this.buildDressing();
    if (!inst.hasKind('confetti-cannon')) {
      const geo = new THREE.CylinderGeometry(0.26, 0.38, 1.15, 10);
      geo.translate(0, 0.575, 0);
      inst.defineKind('confetti-cannon', geo, mats.std({ color: 0xffffff, roughness: 0.45, metalness: 0.35 }));
    }
    this.cannonBatch = inst.batch('confetti-cannon', MAX_CANNONS, { owner: this.group });
    this.discBatch = inst.batch('disc', MAX_CANNONS, { owner: this.group, base: new THREE.Matrix4().makeScale(1.15, 1, 1.15) });
    this.parts = inst.batch('sphere', 96, { owner: this.group, base: new THREE.Matrix4().makeScale(0.1, 0.1, 0.1) });
    for (let i = 0; i < 96; i++) this.particles.push({ alive: false, x: 0, y: -10, z: 0, vx: 0, vy: 0, vz: 0, life: 0 });
    this.ring = inst.add('ring', { x: CX, y: this.centerGy + 0.06, z: PZ, scale: 7, color: 0xff5ad2, owner: this.group });
    for (let i = 0; i < 96; i++) this.hideParticle(i);
    this.hideAllCannons();
    this.buildCrowd();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.load();
    game.bus.on('playerDied', () => { if (!this.disposed && this.phase !== 'idle') this.endChain(false, 'You went down mid-chain'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'confetti-chain', name: 'POP CHAIN', glyph: 'P', bg: '#b0306e',
        rows: () => [
          { t: 'Confetti Cannon Chain', s: this.phase === 'setup' ? `Setup - ${this.placed}/8 placed, ${Math.ceil(this.setupLeft)}s` : this.phase === 'chaining' ? `CHAIN x${this.chain}!` : '12:00-20:00, on foot', c: '#ff8ad2' },
          { t: 'Start a 4-minute setup', s: `Chain of 8 pays ${PAY.gig} dollars`, act: () => this.startSetup() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private ground(x: number, z: number): number {
    try { const v = this.game.city.heightAt(x, z); if (Number.isFinite(v)) return v; } catch { /* fallback */ }
    return 0.18;
  }
  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 12 && h < 20; }

  // Visitor sees (no run): a travelling theatre wagon - open side, red-brown curtains, gilt edge, brass cannon.
  private buildDressing() {
    const gy = this.centerGy, wx = CX - 2, wz = PZ + 3;
    const P: THREE.BufferGeometry[] = [];
    // Wagon body on two axle wheels, open south side.
    P.push(part(new THREE.BoxGeometry(5.6, 1.9, 2.2), wx, gy + 1.35, wz, WOOD));
    P.push(part(new THREE.BoxGeometry(5.9, 0.14, 2.5), wx, gy + 2.35, wz, NAVY));
    P.push(part(new THREE.BoxGeometry(5.9, 0.08, 2.5), wx, gy + 2.44, wz, GILT));
    P.push(part(new THREE.BoxGeometry(0.12, 1.7, 2.2), wx - 2.85, gy + 1.35, wz, CURTAIN));
    P.push(part(new THREE.BoxGeometry(0.12, 1.7, 2.2), wx + 2.85, gy + 1.35, wz, CURTAIN));
    for (const s of [-1, 1]) {
      P.push(part(new THREE.CylinderGeometry(0.55, 0.55, 0.18, 14), wx - 1.5, gy + 0.55, wz + s * 1.25, 0x2a2a2a, Math.PI / 2, 0, 0));
      P.push(part(new THREE.CylinderGeometry(0.55, 0.55, 0.18, 14), wx + 1.5, gy + 0.55, wz + s * 1.25, 0x2a2a2a, Math.PI / 2, 0, 0));
    }
    // Red-brown curtains, gathered, across the open side.
    for (let i = 0; i < 5; i++) P.push(part(new THREE.BoxGeometry(0.85, 1.7, 0.14), wx - 2.2 + i * 1.1, gy + 1.35, wz + 1.14, i % 2 ? CURTAIN : 0x9a4a36, 0, (i % 2 ? -1 : 1) * 0.1, 0));
    P.push(part(new THREE.BoxGeometry(5.6, 0.09, 0.09), wx, gy + 2.3, wz + 1.15, GILT));
    // Brass cannon on spoked wheels in front.
    const cx = wx, cz = wz + 3.1;
    P.push(part(new THREE.CylinderGeometry(0.13, 0.17, 1.5, 12), cx, gy + 1.05, cz, BRASS, Math.PI / 2.4, 0, 0));
    P.push(part(new THREE.BoxGeometry(0.3, 0.3, 0.6), cx, gy + 0.55, cz - 0.4, WOOD));
    for (const s of [-1, 1]) {
      P.push(part(new THREE.TorusGeometry(0.55, 0.05, 8, 18), cx, gy + 0.55, cz + s * 0.55, WOOD, 0, 0, 0));
      for (let k = 0; k < 4; k++) P.push(part(new THREE.BoxGeometry(0.05, 1.05, 0.05), cx, gy + 0.55, cz + s * 0.55, BRASS, 0, 0, k * Math.PI / 4));
    }
    const geo = mergeGeometries(P, false);
    P.forEach((g) => g.dispose());
    if (geo) { this.myGeos.push(geo); const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.15 })); m.castShadow = false; m.receiveShadow = true; this.group.add(m); }
    // One small stall as the finder (permanent); the second stall is run-only.
    props.add(this.group, 'stall', { x: CX - 7.5, y: gy, z: 590, rotY: 0.6, text: 'CONFETTI', color: 0xb56b7a });
    props.add(this.runGroup, 'stall', { x: CX + 7.5, y: gy, z: 590, rotY: -0.6, text: 'POP CORN', color: 0x9a7b58 });
    this.runGroup.visible = false;
    props.add(this.group, 'sign', { x: CX, y: gy, z: 594.5, rotY: Math.PI, text: 'POP\nCHAIN', color: NAVY });
    props.add(this.group, 'bench', { x: CX - 5, y: gy, z: 583.5, rotY: 0.2 });
    props.add(this.group, 'bench', { x: CX + 5, y: gy, z: 583.5, rotY: -0.2 });
    props.add(this.group, 'lamp', { x: CX - 9, y: gy, z: 583.5 });
    props.add(this.group, 'lamp', { x: CX + 9, y: gy, z: 583.5 });
    // One small scatter batch of muted old confetti on the sand.
    this.scatter = inst.batch('box', 28, { owner: this.group, base: new THREE.Matrix4().makeScale(0.14, 0.03, 0.1) });
    const muted = [0xb56b7a, 0x9a8a6a, 0x6b8a8a, 0x8a7a9a, 0xc4b49a];
    for (let i = 0; i < 28; i++) {
      const a = i * 2.399, r = 1 + (i % 7) * 0.55;
      _dummy.position.set(wx + Math.cos(a) * r, gy + 0.03, wz + 1.4 + Math.sin(a) * r * 0.6);
      _dummy.rotation.set(0, a, 0); _dummy.scale.set(1, 1, 1); _dummy.updateMatrix();
      this.scatter.setMatrixAt(i, _dummy.matrix);
      this.scatter.setColorAt(i, new THREE.Color(muted[i % muted.length]));
    }
  }

  private buildCrowd() {
    const spots: [number, number][] = [[-5, 585], [-2.5, 591], [0, 584], [2.5, 591], [5, 585], [-3.5, 588.5]];
    for (let i = 0; i < spots.length; i++) {
      const [ox, oz] = spots[i];
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.11));
      m.object.position.set(CX + ox, this.ground(CX + ox, oz), oz);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.peds.push({ model: m, x: CX + ox, z: oz, hx: CX + ox, hz: oz, fleeT: 0, dx: 0, dz: 0 });
    }
  }

  private setCannon(i: number) {
    const c = this.cannons[i];
    if (c.state === 3) { _dummy.position.set(c.x, -10, c.z); _dummy.rotation.set(0, 0, 0); _dummy.scale.setScalar(0.05); }
    else if (c.state === 1) { _dummy.position.set(c.x, c.gy + 0.08, c.z); _dummy.rotation.set(0.22, 0, -0.22); _dummy.scale.setScalar(1.12); }
    else if (c.state === 2) { _dummy.position.set(c.x, c.gy, c.z); _dummy.rotation.set(0, 0, 0); _dummy.scale.setScalar(0.05); }
    else { _dummy.position.set(c.x, c.gy, c.z); _dummy.rotation.set(0, i * 0.7, 0); _dummy.scale.setScalar(1); }
    _dummy.updateMatrix();
    this.cannonBatch.setMatrixAt(i, _dummy.matrix);
    this.cannonBatch.setColorAt(i, new THREE.Color(PALETTE[i % PALETTE.length]));
    _dummy.position.set(c.x, c.gy + 0.03, c.z); _dummy.rotation.set(0, 0, 0); _dummy.scale.set(1.15, 1, 1.15); _dummy.updateMatrix();
    this.discBatch.setMatrixAt(i, _dummy.matrix);
    this.discBatch.setColorAt(i, new THREE.Color(c.state === 2 ? 0x888888 : PALETTE[i % PALETTE.length]));
  }
  private hideAllCannons() { for (let i = 0; i < MAX_CANNONS; i++) { this.cannons[i].state = 3; this.cannons[i].fuse = 0; this.setCannon(i); } this.placed = 0; }
  private hideParticle(i: number) {
    _dummy.position.set(0, -10, 0); _dummy.rotation.set(0, 0, 0); _dummy.scale.setScalar(0.1); _dummy.updateMatrix();
    this.parts.setMatrixAt(i, _dummy.matrix);
  }

  private startSetup() {
    if (this.disposed || this.phase !== 'idle' || this.game.dead) return;
    if (this.cooldown > 0) { this.game.hud.toast('COOLDOWN', `${Math.ceil(this.cooldown)}s before a new setup`); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT', 'Hop out - cannons are placed where you stand'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - PZ) > 22) { this.game.hud.toast('GO TO THE PLAZA', 'Start at the POP stage, north of the road'); return; }
    if (!this.openHours()) { this.game.hud.toast('POP CHAIN CLOSED', 'Setups run 12:00-20:00'); return; }
    this.hideAllCannons();
    this.phase = 'setup'; this.setupLeft = SETUP_SECS; this.chain = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'confetti-cannon-chain', text: `Place up to 8 cannons in ${SETUP_SECS}s, then light the first` });
    this.game.hud.toast('SETUP!', `Place up to 8 cannons - a chain of 8 pays ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private placeCannon() {
    if (this.phase !== 'setup' || this.placed >= MAX_CANNONS) return;
    const p = this.game.player.position;
    const x = Math.max(CX - 9, Math.min(CX + 9, p.x));
    const z = Math.max(583.5, Math.min(594.5, p.z));
    for (let i = 0; i < this.placed; i++) {
      if ((this.cannons[i].x - x) ** 2 + (this.cannons[i].z - z) ** 2 < 4.8) { this.game.hud.toast('TOO CLOSE', 'Cannons need about 2.2 m of breathing room'); return; }
    }
    const idx = this.placed;
    this.cannons[idx] = { x, z, gy: this.ground(x, z), state: 0, fuse: 0 };
    this.placed++;
    this.setCannon(idx);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.45, position: _pos.set(x, 1, z) }); } catch { /* optional */ }
    this.game.hud.toast('CANNON DOWN', `${this.placed}/8 placed - light the first when ready`);
  }

  private lightChain() {
    if (this.phase !== 'setup' || this.placed < 1) return;
    this.phase = 'chaining'; this.chain = 0;
    this.cannons[0].state = 1; this.cannons[0].fuse = 0.8; this.setCannon(0);
    this.game.hud.toast('LIT!', 'Step back - the fuse is burning');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5, position: _pos.set(this.cannons[0].x, 1, this.cannons[0].z) }); } catch { /* optional */ }
  }

  private pop(i: number) {
    const c = this.cannons[i];
    c.state = 2; c.fuse = 0; this.setCannon(i);
    this.chain++;
    this.spawnBurst(c.x, c.gy + 1.2, c.z);
    try { (this.game as any).pedestrians?.scare?.(_pos.set(c.x, 1, c.z), 18); } catch { /* optional */ }
    for (const p of this.peds) {
      if (p.fleeT <= 0 && (p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 196) {
        p.fleeT = 1.6; const d = Math.hypot(p.x - c.x, p.z - c.z) || 1;
        p.dx = (p.x - c.x) / d; p.dz = (p.z - c.z) / d;
      }
    }
    for (let j = 0; j < this.placed; j++) {
      const o = this.cannons[j];
      if (o.state !== 0) continue;
      const d = Math.hypot(o.x - c.x, o.z - c.z);
      if (d <= REACH) { o.state = 1; o.fuse = 0.45 + d * 0.09; this.setCannon(j); }
    }
    this.game.shake = Math.max(this.game.shake, 0.04 + this.chain * 0.008);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactGeneric_light_000.ogg', { volume: 0.6, position: _pos.set(c.x, 1, c.z) }); } catch { /* optional */ }
    this.game.hud.toast(`POP x${this.chain}`, `${this.chain}/${this.placed} cannons - ${this.chain >= 3 ? 'paying chain' : 'needs 3+ to pay'}`);
  }

  private spawnBurst(x: number, y: number, z: number) {
    let made = 0;
    for (let i = 0; i < 96 && made < 12; i++) {
      const p = this.particles[i];
      if (p.alive) continue;
      const a = Math.random() * Math.PI * 2, r = 1.2 + Math.random() * 3.2;
      p.alive = true; p.x = x; p.y = y; p.z = z;
      p.vx = Math.cos(a) * r; p.vy = 5 + Math.random() * 4.5; p.vz = Math.sin(a) * r; p.life = 1.6 + Math.random() * 0.9;
      this.parts.setColorAt(i, new THREE.Color(PALETTE[(i + this.chain) % PALETTE.length]));
      made++;
    }
  }

  private endChain(ok: boolean, why = '') {
    if (this.phase === 'idle') return;
    const wasChaining = this.phase === 'chaining';
    this.phase = 'idle';
    let pay = 0;
    if (wasChaining && this.chain >= 3) {
      pay = Math.round(PAY.job * this.chain * this.chain / 8);
      if (this.chain >= MAX_CANNONS) pay += PAY.gig;
      this.game.bus.emit('cash', { amount: pay, reason: 'confetti chain x' + this.chain });
      this.bestChain = Math.max(this.bestChain, this.chain); this.wins++; this.save();
      this.game.bus.emit('mission', { kind: 'pass', id: 'confetti-cannon-chain', text: `Chain of ${this.chain} - +${pay} dollars` });
      this.game.hud.toast('CHAIN BANKED!', `Chain of ${this.chain} - +${pay} dollars`);
      if (this.chain >= MAX_CANNONS) this.game.hud.toast('ALL EIGHT!', `Plus the ${PAY.gig} dollar gig bonus`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    } else {
      if (wasChaining) this.cooldown = COOLDOWN; // lighting a chain under 3 (or none) costs 10 s
      this.bestChain = Math.max(this.bestChain, this.chain);
      this.game.bus.emit('mission', { kind: 'fail', id: 'confetti-cannon-chain', text: why || 'Chain spent' });
      this.game.hud.toast(wasChaining ? 'FIZZLE' : 'SETUP OVER', why || (wasChaining ? `Only ${this.chain} popped - 3+ pays, 10s cooldown` : 'No chain lit - set up again'));
    }
    this.hideAllCannons();
    this.setHud('');
  }

  fixedUpdate(dt: number) {
    if (this.disposed || dt <= 0) return;
    if (this.cooldown > 0) this.cooldown = Math.max(0, this.cooldown - dt);
    if (this.phase === 'setup') {
      this.setupLeft -= dt;
      if (this.setupLeft <= 0) this.endChain(false, 'Out of setup time - cannons cleared');
      return;
    }
    if (this.phase !== 'chaining') return;
    for (let i = 0; i < this.placed; i++) {
      const c = this.cannons[i];
      if (c.state !== 1) continue;
      c.fuse -= dt;
      if (c.fuse <= 0) this.pop(i);
    }
    let burning = false;
    for (let i = 0; i < this.placed; i++) if (this.cannons[i].state === 1) { burning = true; break; }
    if (!burning) this.endChain(this.chain >= 3, this.chain === 0 ? 'No chain this time' : `Chain spent - ${this.chain}/${this.placed}`);
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - PZ) ** 2 > NEAR * NEAR) {
      this.group.visible = false; this.setHud('');
      if (this.cooldown > 0) { /* cooldown ticks in fixedUpdate */ }
      return;
    }
    this.group.visible = true;
    this.runGroup.visible = this.phase !== 'idle';
    this.stepFx(d);
    this.blip.x = CX; this.blip.z = PZ;
    this.blip.color = this.openHours() ? '#ff5ad2' : '#888888'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    this.ring.set(CX, this.centerGy + 0.06, PZ, 7 + Math.sin(this.game.time * 3) * 0.35);
    const p = this.game.player.position;
    const nearPlaza = (p.x - CX) ** 2 + (p.z - PZ) ** 2 < 484;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (this.phase === 'idle') {
      this.setHud(this.cooldown > 0 ? `POP CHAIN - cooldown ${Math.ceil(this.cooldown)}s` : nearPlaza ? `POP CHAIN - ${this.openHours() ? 'start a 4-minute cannon setup' : 'closed 12:00-20:00'} - best chain ${this.bestChain}` : '');
      if (onFoot && nearPlaza && this.cooldown <= 0) {
        (this.game as any).interact?.offer({
          id: 'confetti-chain-start', x: CX, y: 1, z: PZ, r: 10, priority: 4,
          label: this.openHours() ? `Start cannon setup - chain of 8 pays ${PAY.gig} dollars` : 'POP CHAIN closed - open 12:00-20:00',
          act: () => this.startSetup(),
        });
      }
      return;
    }
    if (this.phase === 'setup') {
      if (onFoot && nearPlaza) {
        (this.game as any).interact?.offer({
          id: 'confetti-chain-place', x: p.x, y: 1, z: p.z, r: 3, priority: 5,
          label: this.placed >= MAX_CANNONS ? '8 cannons down - light the first one' : `Place a cannon here (${this.placed}/8)`,
          act: () => this.placeCannon(),
        });
        if (this.placed >= 1) {
          (this.game as any).interact?.offer({
            id: 'confetti-chain-light', x: this.cannons[0].x, y: 1, z: this.cannons[0].z, r: 5, priority: 6,
            label: `Light the first cannon - chain of ${this.placed} ready`, act: () => this.lightChain(),
          });
        }
      }
      this.setHud(`SETUP ${Math.ceil(Math.max(0, this.setupLeft))}s - placed ${this.placed}/8 - light the first cannon when ready`);
      return;
    }
    this.setHud(`CHAIN x${this.chain} - ${this.chain}/${this.placed} popped - hands-free`);
  }

  private stepFx(d: number) {
    // particles + crowd, only when near (caller guarantees <300 m; crowd <120 m)
    const cam = this.game.gfx.camera.position;
    for (let i = 0; i < 96; i++) {
      const p = this.particles[i];
      if (!p.alive) continue;
      p.life -= d;
      if (p.life <= 0 || p.y < this.centerGy + 0.05) { p.alive = false; this.hideParticle(i); continue; }
      p.vy -= 9.8 * d; p.x += p.vx * d; p.y += p.vy * d; p.z += p.vz * d;
      _dummy.position.set(p.x, p.y, p.z); _dummy.rotation.set(0, 0, 0); _dummy.scale.setScalar(0.1); _dummy.updateMatrix();
      this.parts.setMatrixAt(i, _dummy.matrix);
    }
    if ((cam.x - CX) ** 2 + (cam.z - PZ) ** 2 > 14400) return;
    for (const ped of this.peds) {
      if (ped.fleeT > 0) {
        ped.fleeT -= d;
        ped.x += ped.dx * 3.6 * d; ped.z += ped.dz * 3.6 * d;
        ped.model.object.position.set(ped.x, this.ground(ped.x, ped.z), ped.z);
        ped.model.object.rotation.y = Math.atan2(ped.dx, ped.dz);
        ped.model.locomote(3.6);
        if (ped.fleeT <= 0) { ped.x = ped.hx; ped.z = ped.hz; ped.model.object.position.set(ped.x, this.ground(ped.x, ped.z), ped.z); ped.model.play('idle', 0.2); }
      }
      ped.model.update(d);
    }
  }

  busy(): boolean { return this.phase !== 'idle'; }

  debug() {
    return {
      active: this.phase !== 'idle', phase: this.phase, visible: this.group.visible,
      placed: this.placed, chain: this.chain, setupLeft: Math.max(0, Math.round(this.setupLeft * 10) / 10),
      cooldown: Math.round(this.cooldown * 10) / 10, open: this.openHours(), wins: this.wins, bestChain: this.bestChain, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-confetti-chain') ?? '{}'); this.wins = Number(s.wins) || 0; this.bestChain = Number(s.bestChain) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-confetti-chain', JSON.stringify({ wins: this.wins, bestChain: this.bestChain })); } catch { /* private mode */ } }

  dispose() {
    this.disposed = true;
    this.phase = 'idle';
    try { this.cannonBatch.dispose(); this.discBatch.dispose(); this.parts.dispose(); this.scatter.dispose(); this.ring.remove(); } catch { /* already gone */ }
    for (const g of this.myGeos) g.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const ped of this.peds) { ped.model.object.parent?.remove(ped.model.object); }
    this.peds.length = 0;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).confettiCannonChain;
  }
}
