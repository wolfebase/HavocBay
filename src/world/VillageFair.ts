/**
 * S3451 - Sunset Shore promenade fair. Two rows of ring-toss stalls (x 190
 * and 220, z 504-528) on sand, warm bulb strings between the rows at 3.6 m,
 * prize wheel at (205, 514). The wheel is the crowd: it spins faster and
 * the bulbs pulse brighter together on one emissive material, so the Bright
 * Toss pays double while the strings are at full brightness - a toss in a
 * lull costs 10 s. Ring toss wins PAY.petty, the wheel costs PAY.petty and
 * pays PAY.job one spin in four. 8 instanced fairgoers. Skipped beyond 600 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from '../systems/Bank';

const CX = 205, CZ = 516, MAX_DIST = 600, PED_DIST = 130;
const WHEEL = { x: 205, z: 514 };
const STALLS: { x: number; z: number; yaw: number; c1: number }[] = [
  { x: 190, z: 505, yaw: Math.PI / 2, c1: 0xd9705a },
  { x: 190, z: 516, yaw: Math.PI / 2, c1: 0x5f9a94 },
  { x: 190, z: 527, yaw: Math.PI / 2, c1: 0xdcb878 },
  { x: 220, z: 505, yaw: -Math.PI / 2, c1: 0x5f9a94 },
  { x: 220, z: 516, yaw: -Math.PI / 2, c1: 0xd9705a },
  { x: 220, z: 527, yaw: -Math.PI / 2, c1: 0xdcb878 },
];
const PALETTE = [0xd9705a, 0x5f9a94, 0xdcb878, 0x24384e, 0xf2ece0];
const TOSS_LEN = 30, TOSS_NEED = 3, HIT_P = 0.68, WHEEL_LEN = 3.2, CREAM = 0xf2ece0;
const _soundPos = new THREE.Vector3(CX, 1, CZ);

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number,
  x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z); parts.push(tint(flat(g), hex));
}

export class VillageFair implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  static spot = [205, 2, 501, 205, 0, 514];
  private group = new THREE.Group();
  private wheelSpin = new THREE.Group();
  private rings: InstHandle[] = [];
  private own: THREE.Mesh[] = [];
  private folk: Crowd | null = null;
  private wander: { x: number; z: number; tx: number; tz: number; pause: number }[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private disposed = false;
  private mode: 'idle' | 'toss' | 'wheel' = 'idle';
  private tossLeft = 0;
  private hits = 0;
  private wheelT = 0;
  private wheelFrom = 0;
  private wheelTo = 0;
  private wheelWin = false;
  private wins = 0;
  private spins = 0;
  private brightness = 0.5;
  private glowMat = mats.unique({ color: 0xffd9a0, emissive: 0xffb45e, emissiveIntensity: 1.2 });

  constructor(private game: Game) {
    (game as any).villageFair = this;
    this.group.name = 'village-fair';
    this.game.gfx.scene.add(this.group);
    this.buildKit();
    this.buildWheel();
    this.buildProps();
    this.buildCrowd();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    // Sunset Shore sand apron, flat at y 0.
    part(parts, new THREE.BoxGeometry(34, 0.04, 30), 0xe6d3a3, CX, 0.02, CZ);
    part(parts, new THREE.BoxGeometry(34, 0.05, 0.5), 0xd8bd85, CX, 0.025, CZ - 15);
    part(parts, new THREE.BoxGeometry(34, 0.05, 0.5), 0xd8bd85, CX, 0.025, CZ + 15);
    for (const s of STALLS) {
      const cy = Math.cos(s.yaw), sy = Math.sin(s.yaw);
      const fwd = (dx: number, dz: number): [number, number] => [s.x + dx * cy + dz * sy, s.z - dx * sy + dz * cy];
      const [cx0, cz0] = fwd(0, 0); part(parts, new THREE.BoxGeometry(3.4, 1, 1.2), 0x8a5a3a, cx0, 0.5, cz0, 0, s.yaw);
      const [bx, bz] = fwd(0, -0.55); part(parts, new THREE.BoxGeometry(3.4, 2.1, 0.12), s.c1, bx, 1.05, bz, 0, s.yaw);
      for (const dx of [-1.6, 1.6]) {
        const [px, pz] = fwd(dx, -0.55); part(parts, new THREE.CylinderGeometry(0.06, 0.06, 2.3, 6), 0x6b4a2e, px, 1.15, pz);
        const [fx, fz] = fwd(dx, 0.6); part(parts, new THREE.CylinderGeometry(0.06, 0.06, 2.3, 6), 0x6b4a2e, fx, 1.15, fz);
      }
      // Scalloped cream awning: cream slats, muted colour, scallop fringe.
      for (let i = 0; i < 5; i++) {
        const [sx, sz] = fwd(-1.5 + i * 0.75, 0);
        part(parts, new THREE.BoxGeometry(0.72, 0.07, 1.6), i % 2 ? CREAM : s.c1, sx, 2.35, sz, 0, s.yaw);
      }
      for (let i = 0; i < 7; i++) {
        const [sx, sz] = fwd(-1.5 + i * 0.5, 0.82);
        part(parts, new THREE.SphereGeometry(0.14, 8, 6, 0, Math.PI * 2, 0, Math.PI / 2), i % 2 ? CREAM : s.c1, sx, 2.28, sz, 0, s.yaw);
      }
      const [vx, vz] = fwd(0, 0.6); part(parts, new THREE.BoxGeometry(3.4, 0.34, 0.07), s.c1, vx, 2.15, vz, 0, s.yaw);
      const [g1x, g1z] = fwd(-1.1, 0.2); part(parts, new THREE.BoxGeometry(0.55, 0.45, 0.45), 0xb57a3a, g1x, 1.22, g1z, 0, s.yaw);
      const [g2x, g2z] = fwd(1.1, 0.2); part(parts, new THREE.BoxGeometry(0.55, 0.45, 0.45), 0x4a7a4a, g2x, 1.22, g2z, 0, s.yaw);
      for (let i = 0; i < 3; i++) {
        const [jx, jz] = fwd(-0.45 + i * 0.45, -0.1);
        part(parts, new THREE.CylinderGeometry(0.14, 0.14, 0.42, 8), PALETTE[i]!, jx, 1.21, jz);
      }
      // Ring-toss bottles in front of each stall.
      for (let i = 0; i < 3; i++) {
        const [rx, rz] = fwd(-0.6 + i * 0.6, 1.3);
        part(parts, new THREE.CylinderGeometry(0.13, 0.15, 0.5, 8), 0x2e9e5b, rx, 0.25, rz);
        part(parts, new THREE.CylinderGeometry(0.05, 0.09, 0.18, 6), 0xffe9c8, rx, 0.58, rz);
      }
      this.rings.push(inst.add('ring', { x: s.x, y: 0.05, z: s.z, scale: 2.4, color: s.c1, owner: this.group }));
    }
    // Prize-wheel frame and pointer; the disc spins separately.
    part(parts, new THREE.BoxGeometry(0.22, 2.6, 0.22), 0x6b4a2e, WHEEL.x - 1.3, 1.3, WHEEL.z - 0.4);
    part(parts, new THREE.BoxGeometry(0.22, 2.6, 0.22), 0x6b4a2e, WHEEL.x + 1.3, 1.3, WHEEL.z - 0.4);
    part(parts, new THREE.BoxGeometry(3.1, 0.22, 0.22), 0x8a5a3a, WHEEL.x, 2.65, WHEEL.z - 0.4);
    part(parts, new THREE.ConeGeometry(0.2, 0.5, 6), 0xffd23e, WHEEL.x, 2.35, WHEEL.z + 0.35, Math.PI, 0, 0);
    this.rings.push(inst.add('ring', { x: WHEEL.x, y: 0.05, z: WHEEL.z, scale: 2.6, color: 0xffd23e, owner: this.group }));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh); this.own.push(mesh);
    // Warm bulb strings between the rows at 3.6 m, on the one glow material.
    const bulbParts: THREE.BufferGeometry[] = [];
    for (const z of [505, 511, 516, 521, 527]) {
      for (let i = 0; i <= 10; i++) {
        const x = 191 + i * 2.8, sag = Math.sin((i / 10) * Math.PI) * 0.35;
        bulbParts.push(flat(new THREE.SphereGeometry(0.09, 8, 6)).translate(x, 3.6 - sag, z));
      }
    }
    const bulbGeo = mergeGeometries(bulbParts, false); bulbParts.forEach((g) => g.dispose());
    if (bulbGeo) {
      const bulbs = new THREE.Mesh(bulbGeo, this.glowMat);
      bulbs.castShadow = false; bulbs.matrixAutoUpdate = false; bulbs.updateMatrix();
      this.group.add(bulbs); this.own.push(bulbs);
    }
  }

  private buildWheel() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.CylinderGeometry(1.55, 1.55, 0.16, 24), 0x2b2f3a, 0, 0, 0, Math.PI / 2);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      part(parts, new THREE.BoxGeometry(0.85, 1.35, 0.2), PALETTE[i % PALETTE.length]!, Math.cos(a) * 0.82, Math.sin(a) * 0.82, 0, 0, 0, -a + Math.PI / 2);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const disc = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.2 }));
      disc.castShadow = false; this.wheelSpin.add(disc); this.own.push(disc);
    }
    // Rim + hub share the bulb material: wheel and strings pulse together.
    const rim = new THREE.Mesh(new THREE.TorusGeometry(1.5, 0.09, 8, 28), this.glowMat);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 0.3, 12).rotateX(Math.PI / 2), this.glowMat);
    rim.castShadow = hub.castShadow = false;
    this.wheelSpin.add(rim, hub); this.own.push(rim, hub);
    this.wheelSpin.position.set(WHEEL.x, 1.9, WHEEL.z - 0.4);
    this.group.add(this.wheelSpin);
  }

  private buildProps() {
    props.add(this.group, 'sign', { x: 205, z: 500.5, text: 'FAIR', color: 0xd9705a });
    props.add(this.group, 'lamp', { x: 192, z: 501, color: 0xffd98a });
    props.add(this.group, 'desk', { x: 218, z: 501, rotY: -Math.PI / 2, text: 'RINGS', color: 0x5f9a94 });
    props.add(this.group, 'tent', { x: 205, z: 531, rotY: Math.PI, color: 0x5f9a94 });
    props.add(this.group, 'cones', { x: 196, z: 500, rotY: Math.PI / 2, color: 0xd9705a });
    props.add(this.group, 'lamp', { x: 214, z: 529, color: 0xffd98a });
  }

  private buildCrowd() {
    this.folk = crowd('beach', 8, { owner: this.group });
    for (let i = 0; i < 8; i++) {
      const w = { x: 194 + (i % 4) * 7, z: 506 + Math.floor(i / 4) * 20, tx: 0, tz: 0, pause: 1 + i * 0.4 };
      w.tx = w.x; w.tz = w.z;
      this.wander.push(w);
      this.folk.setAt(i, w.x, 0, w.z, Math.PI * (i % 2));
    }
  }

  private sound(path: string) {
    (this.game as any).audio?.play(path, { volume: 0.5, position: _soundPos });
  }

  private throwRing() {
    if (this.mode === 'wheel') return;
    if (this.mode === 'idle') { this.mode = 'toss'; this.tossLeft = TOSS_LEN; this.hits = 0; }
    if (this.brightness >= 0.8) { // Bright Toss: full strings, counts double.
      this.hits += 2;
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
    } else if (this.brightness < 0.3) { // Lull: miss and lose 10 s.
      this.tossLeft -= 10;
      this.sound('/assets/audio/kenney-interface-sounds/error_004.ogg');
      this.game.hud.toast('IN THE LULL', 'Bulb strings dim - 10 seconds lost');
    } else if (Math.random() < HIT_P) {
      this.hits++;
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
    } else this.sound('/assets/audio/kenney-interface-sounds/impactSoft_heavy_001.ogg');
    if (this.hits >= TOSS_NEED) {
      this.mode = 'idle'; this.wins++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'village fair ring toss' });
      this.game.hud.toast('RING TOSS WINNER', `+${PAY.petty} dollars - the crowd goes wild`);
      this.setHud('');
      return;
    }
    if (this.tossLeft <= 0) {
      this.mode = 'idle';
      this.game.hud.toast('TIME UP', `Only ${this.hits}/${TOSS_NEED} rings landed - try again`);
      this.setHud('');
      return;
    }
    this.setHud(`RING TOSS - ${this.hits}/${TOSS_NEED} hits - ${Math.ceil(this.tossLeft)} s left`);
  }

  private spinWheel() {
    if (this.mode !== 'idle') return;
    if (this.game.player.cash < PAY.petty) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed for a spin`);
      return;
    }
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'village fair prize wheel' });
    this.spins++;
    this.wheelWin = Math.random() < 0.25;
    this.wheelFrom = this.wheelSpin.rotation.z;
    this.wheelTo = this.wheelFrom - (Math.PI * 2 * (5 + Math.floor(Math.random() * 3)) + Math.random() * Math.PI);
    this.wheelT = 0;
    this.mode = 'wheel';
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < MAX_DIST * MAX_DIST;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.game.frameBlips.push(this.blip);
    // Bulb brightness: 12 s cycle, full at the top, lull at the bottom.
    this.brightness = 0.5 + 0.5 * Math.sin((this.game.time % 12) / 12 * Math.PI * 2 - Math.PI / 2);
    this.glowMat.emissiveIntensity = 0.35 + this.brightness * 2.2;
    if (this.mode === 'toss') {
      this.tossLeft -= dt;
      if (this.tossLeft <= 0) {
        this.mode = 'idle';
        this.game.hud.toast('TIME UP', `Only ${this.hits}/${TOSS_NEED} rings landed - try again`);
        this.setHud('');
      } else this.setHud(`RING TOSS - ${this.hits}/${TOSS_NEED} hits - ${Math.ceil(this.tossLeft)} s left`);
    } else if (this.mode === 'wheel') {
      this.wheelT += dt;
      const k = Math.min(1, this.wheelT / WHEEL_LEN);
      const eased = 1 - Math.pow(1 - k, 3);
      this.wheelSpin.rotation.z = this.wheelFrom + (this.wheelTo - this.wheelFrom) * eased;
      if (k >= 1) {
        this.mode = 'idle';
        if (this.wheelWin) {
          this.wins++;
          this.game.bus.emit('cash', { amount: PAY.job, reason: 'village fair prize wheel' });
          this.game.hud.toast('PRIZE WHEEL JACKPOT', `+${PAY.job} dollars`);
        } else this.game.hud.toast('NO PRIZE', 'The wheel says try again - 1 in 4 pays out');
        this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
      } else this.setHud('PRIZE WHEEL spinning...');
    } else {
      // The crowd turns the wheel: brighter strings, faster spin.
      this.wheelSpin.rotation.z += (0.25 + this.brightness * 1.4) * dt;
    }
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead) {
      let atStall = false;
      for (let i = 0; i < STALLS.length; i++) {
        const s = STALLS[i]!;
        if ((p.x - s.x) ** 2 + (p.z - s.z) ** 2 < 20) {
          atStall = true;
          (this.game as any).interact?.offer({
            id: `village-fair-ring-${i}`, x: s.x, y: 1, z: s.z, r: 4.5, priority: 4, hold: 1,
            label: this.mode === 'toss' ? `Throw a ring - ${this.hits}/${TOSS_NEED} hits` : this.brightness >= 0.8 ? `BRIGHT TOSS x2 - throw now` : `Ring toss - 3 hits wins ${PAY.petty} dollars`,
            act: () => this.throwRing(),
          });
        }
      }
      if ((p.x - WHEEL.x) ** 2 + (p.z - WHEEL.z) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: 'village-fair-wheel', x: WHEEL.x, y: 1, z: WHEEL.z, r: 4, priority: 5,
          label: this.mode === 'wheel' ? 'Prize wheel spinning...' : `Spin the prize wheel - ${PAY.petty} dollars, wins ${PAY.job} dollars 1 in 4`,
          act: () => this.spinWheel(),
        });
      }
      if (this.mode === 'idle' && atStall) {
        this.setHud(this.brightness >= 0.8 ? 'BRIGHT - toss now for double hits' : this.brightness < 0.3 ? 'LULL - wait for the bulbs to brighten' : 'Ring toss - watch the bulb strings');
      } else if (this.mode === 'idle' && dx * dx + dz * dz < 100 * 100) {
        this.setHud('SUNSET SHORE FAIR - stalls open!');
      } else if (this.mode === 'idle') this.setHud('');
    } else if (this.mode === 'idle') this.setHud('');
    if (dx * dx + dz * dz < PED_DIST * PED_DIST && this.folk) {
      for (let i = 0; i < this.wander.length; i++) {
        const w = this.wander[i]!;
        if (w.pause > 0) { w.pause -= dt; this.folk.setAt(i, w.x, 0, w.z, 0); continue; }
        const ddx = w.tx - w.x, ddz = w.tz - w.z, d = Math.hypot(ddx, ddz);
        if (d < 0.4) {
          w.pause = 1 + Math.random() * 3;
          w.tx = 193 + Math.random() * 24; w.tz = 505 + Math.random() * 23;
          this.folk.setAt(i, w.x, 0, w.z, 0);
          continue;
        }
        const step = Math.min(d, 1.3 * dt);
        w.x += (ddx / d) * step; w.z += (ddz / d) * step;
        this.folk.setAt(i, w.x, 0, w.z, Math.atan2(ddx, ddz));
      }
    }
  }

  busy(): boolean { return this.mode !== 'idle'; }

  debug() {
    return { active: this.group.visible, visible: this.group.visible, mode: this.mode, hits: this.hits, wins: this.wins, spins: this.spins, brightness: Math.round(this.brightness * 100) / 100, peds: this.wander.length };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    for (const m of this.own) m.geometry.dispose();
    this.own.length = 0;
    this.glowMat.dispose();
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    this.folk?.dispose(); this.folk = null;
    this.wander.length = 0;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).villageFair;
  }
}
