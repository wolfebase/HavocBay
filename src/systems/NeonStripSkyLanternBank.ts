import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

// Neon Strip Sky Lantern Bank: the wind gauge IS the pot. Release a lantern
// only while the gauge needle sits in the green window - a clean release
// banks 50 dollars into the pot and lifts a real lantern over the open sky;
// an early or late release tears the streak: 10 s gone and the pot halved.
// Six clean releases in a row bank PAY.gig. Pavement at 480, 32 (west side
// of street x = 492); lanes stay free, lanterns rise over open sky.
const CX = 480, CZ = 32;
const NEAR = 300;
const DUR = 180, NEED = 6, MISS_COST = 10, CLEAN_PAY = PAY.gig / NEED; // 50
const GREEN_LO = 0.45, GREEN_HI = 0.65;
const PINK = 0xff2d95, CYAN = 0x35e0ff, WARM = 0xffe6b8;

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

interface Lantern { mesh: THREE.Mesh; x: number; z: number; y: number; seed: number; live: boolean }

export class NeonStripSkyLanternBank implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private frame: THREE.Mesh | null = null;
  private gaugeMat: THREE.MeshStandardMaterial | null = null;
  private lanternMat: THREE.MeshStandardMaterial | null = null;
  private needle: THREE.Mesh | null = null;
  private lanterns: Lantern[] = [];
  private lanternGeo: THREE.BufferGeometry | null = null;
  private keeper: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private ring: InstHandle | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff2d95', size: 9 };
  private pot = 0;
  private streak = 0;
  private timeLeft = 0;
  private startAt = 0;
  private gauge = 0.5; // 0..1, 1 = gusting hardest
  private inGreen = false;
  private checkAcc = 0;
  private cooldown = 0;

  constructor(private game: Game) {
    (game as any).neonStripSkyLanternBank = this;
    this.group.name = 'neon-strip-sky-lantern-bank';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ + 1, scale: 3.5, color: PINK, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'neonstripkylanternbank', name: 'LANTERN BANK', glyph: 'L', bg: '#ff2d95',
        rows: () => [{ t: 'Sky Lantern Bank', s: this.active ? `${this.streak}/${NEED} clean - ${Math.ceil(this.timeLeft)}s left` : `6 clean releases pay ${PAY.gig}`, act: () => this.start() }],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    // Bank frame + launch rail in ONE merged mesh (vertex colours, one draw):
    // two steel A-frames, a rising launch rail, cross braces, pink/cyan trim.
    const parts: THREE.BufferGeometry[] = [];
    const box = (hex: number, w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (rx || ry || rz) g.rotateX(rx), g.rotateY(ry), g.rotateZ(rz);
      parts.push(tint(flat(g), hex).translate(x, y, z));
    };
    // Feet and A-frame legs (frame faces the street, +x).
    for (const oz of [-1.4, 1.4]) {
      box(0x222633, 0.5, 0.18, 3.6, CX - 1.6, 0.09, CZ + oz); // foot bar
      box(0x39415c, 0.28, 3.4, 0.28, CX - 1.6, 1.7, CZ + oz, 0, 0, 0.18);
      box(0x39415c, 0.28, 3.4, 0.28, CX - 1.6, 1.7, CZ + oz + 0.9, 0, 0, -0.18);
    }
    box(0x39415c, 0.3, 0.3, 3.4, CX - 1.6, 3.35, CZ); // top bar
    box(PINK, 0.34, 0.12, 3.5, CX - 1.6, 3.45, CZ); // pink trim
    // Launch rail rising away from the frame toward +x.
    box(CYAN, 5.2, 0.22, 0.3, CX + 1.0, 2.2, CZ - 1.4, 0, 0, 0.32);
    box(CYAN, 5.2, 0.22, 0.3, CX + 1.0, 2.2, CZ + 1.4, 0, 0, 0.32);
    box(0x2a2438, 0.24, 0.9, 0.24, CX + 3.6, 2.9, CZ - 1.4); // rail post
    box(0x2a2438, 0.24, 0.9, 0.24, CX + 3.6, 2.9, CZ + 1.4);
    box(WARM, 4.6, 0.1, 0.5, CX + 1.0, 2.35, CZ, 0, 0, 0.32); // warm release pad
    // Crank wheel on the frame face (player cranks, gauge answers).
    box(0xd8b13a, 0.16, 1.1, 0.16, CX - 1.35, 1.6, CZ + 0.55);
    box(0xd8b13a, 0.16, 1.1, 0.16, CX - 1.35, 1.6, CZ - 0.55);
    box(0xd8b13a, 0.14, 0.14, 1.3, CX - 1.35, 1.6, CZ);
    // Gauge dial housing on a pole at the rail head.
    box(0x141821, 0.24, 3.6, 0.24, CX + 3.9, 1.8, CZ + 2.1);
    box(0x141821, 1.3, 1.3, 0.22, CX + 3.9, 3.85, CZ + 2.1); // dial face plate
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.geos.push(geo);
      this.frame = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 }));
      this.frame.castShadow = false; this.frame.receiveShadow = true;
      this.group.add(this.frame);
    }
    // Gauge lamp: one unique emissive material (red -> amber -> green).
    this.gaugeMat = mats.unique({ color: 0x111111, emissive: 0xff4433, emissiveIntensity: 1.4, roughness: 0.4 });
    const lampGeo = new THREE.BoxGeometry(0.5, 0.5, 0.18);
    this.geos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.gaugeMat);
    lamp.position.set(CX + 3.9, 4.45, CZ + 2.1); lamp.castShadow = false;
    this.group.add(lamp);
    // Needle: thin shared warm-white wedge pivoting on the dial.
    const needleGeo = new THREE.BoxGeometry(0.08, 0.55, 0.06);
    this.geos.push(needleGeo);
    this.needle = new THREE.Mesh(needleGeo, mats.basic({ color: 0xfff2cc }));
    this.needle.position.set(CX + 3.9, 3.85, CZ + 2.18); this.needle.geometry.translate(0, 0.24, 0);
    this.needle.castShadow = false;
    this.group.add(this.needle);
    // Lantern pool: warm paper spheres that rise once released.
    this.lanternMat = mats.unique({ color: 0xffe6b8, emissive: 0xff9a3c, emissiveIntensity: 1.1, roughness: 0.7 });
    this.lanternGeo = new THREE.SphereGeometry(0.42, 12, 9);
    this.geos.push(this.lanternGeo);
    for (let i = 0; i < NEED; i++) {
      const mesh = new THREE.Mesh(this.lanternGeo, this.lanternMat);
      mesh.scale.set(1.15, 0.85, 1.15); mesh.visible = false; mesh.castShadow = false;
      this.group.add(mesh);
      this.lanterns.push({ mesh, x: 0, z: 0, y: 0, seed: i * 1.37, live: false });
    }
    // Dressing: at most 6 PropKit props, pink / cyan / warm white.
    props.add(this.group, 'neon', { x: CX + 1, y: 4.2, z: CZ - 3.4, rotY: Math.PI / 2, text: 'LANTERN BANK', color: PINK });
    props.add(this.group, 'lamp', { x: CX - 6, z: CZ - 2.5 });
    props.add(this.group, 'floodlight', { x: CX, z: CZ - 3.2, rotY: -0.4, color: CYAN });
    props.add(this.group, 'cones', { x: CX - 4.5, z: CZ + 3.4, color: PINK });
    props.add(this.group, 'cones', { x: CX + 0.4, z: CZ + 3.2, rotY: 0.5, color: CYAN });
    // One lantern keeper ped, waiting by the rail.
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.42));
      m.object.position.set(CX - 2.6, 0, CZ + 2.2);
      m.object.rotation.y = -0.6;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.keeper = m; this.group.add(m.object);
    } catch { this.keeper = null; }
    // Parked real car at the kerb (x = 485.6, 6.4 m off street centre 492).
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(485.6, 0.9, CZ + 7.5), Math.PI / 2, PINK);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.pot = 0; this.streak = 0; this.timeLeft = DUR;
    this.startAt = this.game.time; this.checkAcc = 0; this.cooldown = 0;
    this.game.hud.toast('LANTERN BANK', `Release in the green - ${NEED} clean pay ${PAY.gig} dollars`);
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-strip-sky-lantern-bank', text: 'Sky lantern bank' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private release() {
    if (!this.active || this.disposed || this.cooldown > 0) return;
    this.cooldown = 0.8;
    if (this.inGreen) {
      this.streak++; this.pot += CLEAN_PAY;
      const l = this.lanterns.find((q) => !q.live);
      if (l) {
        l.live = true; l.x = CX + 3.6 + Math.random() * 1.2; l.z = CZ + (Math.random() * 2 - 1); l.y = 3.2;
        l.mesh.visible = true; l.mesh.position.set(l.x, l.y, l.z);
      }
      if (this.ring) this.ring.setColor(0x3cdc5a);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.55, position: new THREE.Vector3(CX, 2, CZ) });
      if (this.streak >= NEED) {
        this.game.bus.emit('cash', { amount: this.pot, reason: 'lantern bank' });
        this.game.hud.toast('BANKED', `+${this.pot} dollars - six clean releases`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'neon-strip-sky-lantern-bank' });
        this.stop(true);
        return;
      }
      this.game.hud.toast('CLEAN RELEASE', `${this.streak}/${NEED} - pot ${this.pot} dollars`);
    } else {
      this.streak = 0;
      this.pot = Math.floor(this.pot / 2);
      this.timeLeft -= MISS_COST;
      const l = this.lanterns.find((q) => q.live);
      if (l) { l.live = false; l.mesh.visible = false; }
      if (this.ring) this.ring.setColor(0xff4433);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
      this.game.hud.toast('GUST TEARS IT', `Outside the green - ${MISS_COST} s gone, pot halved`);
    }
  }

  stop(paid = false) {
    if (!this.active) return;
    this.active = false; this.inGreen = false;
    if (this.gaugeMat) this.gaugeMat.emissive.setHex(0xff4433);
    if (this.ring) this.ring.setColor(PINK);
    if (!paid && this.pot > 0) { /* timeout / death: no payout */ }
    this.setHud('');
  }

  busy() { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const nearSpot = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64;
    if (this.keeper) { try { this.keeper.update(d); } catch { /* not ready */ } }
    // Rising lanterns drift with the wind, always while on camera.
    for (const l of this.lanterns) {
      if (!l.live) continue;
      l.y += d * 1.15;
      l.x += Math.sin(this.game.time * 0.7 + l.seed) * d * 0.35;
      if (l.y > 15) { l.live = false; l.mesh.visible = false; continue; }
      l.mesh.position.set(l.x, l.y, l.z + Math.sin(this.game.time * 0.5 + l.seed) * 0.4);
    }
    if (!this.active) {
      if (nearSpot) {
        (this.game as any).interact?.offer({
          id: 'neon-strip-sky-lantern-bank-start', x: CX, y: 1, z: CZ, r: 6, priority: 5,
          label: `Start a lantern bank - ${NEED} clean releases pay ${PAY.gig} dollars`,
          act: () => this.start(),
        });
        this.game.frameBlips.push(this.blip);
        this.setHud('Lantern bank - tap to start, release in the green');
      } else this.setHud('');
      return;
    }
    this.timeLeft -= d;
    this.cooldown = Math.max(0, this.cooldown - d);
    if (this.timeLeft <= 0) {
      if (this.pot > 0) {
        this.game.bus.emit('cash', { amount: this.pot, reason: 'lantern bank, time up' });
        this.game.hud.toast('TIME UP', `Banked +${this.pot} dollars`);
      } else this.game.hud.toast('TIME UP', 'No clean releases - pot empty');
      this.game.bus.emit('mission', { kind: this.pot > 0 ? 'pass' : 'fail', id: 'neon-strip-sky-lantern-bank' });
      this.stop(true);
      return;
    }
    // Gauge check at 10 Hz only while live: sweep with a live weather wind
    // bias so gusts (game.weather.wind) shift when the green window opens.
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      let windBias = 0;
      const w = (this.game as any).weather?.wind;
      if (w && typeof w.x === 'number') windBias = Math.max(-0.12, Math.min(0.12, (w.x + w.z) * 0.02));
      this.gauge = 0.5 + 0.5 * Math.sin((this.game.time - this.startAt) * 0.85 + windBias * 10);
      const wasGreen = this.inGreen;
      this.inGreen = this.gauge >= GREEN_LO && this.gauge <= GREEN_HI;
      if (this.needle) this.needle.rotation.z = -0.9 + this.gauge * 1.8;
      if (this.gaugeMat) {
        const hex = this.inGreen ? 0x3cdc5a : this.gauge > GREEN_HI ? 0xff8833 : 0xff4433;
        if (this.gaugeMat.emissive.getHex() !== hex) this.gaugeMat.emissive.setHex(hex);
      }
      if (this.inGreen !== wasGreen && this.ring) this.ring.setColor(this.inGreen ? 0x3cdc5a : PINK);
    }
    if (nearSpot) {
      (this.game as any).interact?.offer({
        id: 'neon-strip-sky-lantern-bank-release', x: CX, y: 1, z: CZ, r: 6, priority: 6,
        label: this.inGreen ? `RELEASE NOW - GREEN! ${this.streak}/${NEED}` : `Crank... release in the green ${this.streak}/${NEED}`,
        act: () => this.release(),
      });
      this.game.frameBlips.push(this.blip);
    }
    this.setHud(`${this.inGreen ? 'GREEN - RELEASE NOW!' : 'WAIT FOR THE GREEN'} ${this.streak}/${NEED} - pot ${this.pot} - ${Math.ceil(this.timeLeft)}s`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, streak: this.streak, pot: this.pot, gauge: +this.gauge.toFixed(2), inGreen: this.inGreen, timeLeft: Math.ceil(this.timeLeft), lanterns: this.lanterns.filter((l) => l.live).length };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    if (this.gaugeMat) this.gaugeMat.dispose();
    if (this.lanternMat) this.lanternMat.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).neonStripSkyLanternBank;
  }
}
