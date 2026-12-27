/**
 * S4216 Dock Strike - the taut rebuild: the banner is the picket line.
 * A rust strike front on the x = -316 pavement east of street x = -328
 * (ground y 0): one gantry carries a banner line over a picket rail, a
 * parked van at the kerb, STRIKE neon. The line sags, then snaps taut;
 * a picket only lands while it is taut. One offer starts a 150 s strike:
 * tap to strike only on the taut for PAY.petty; a slack strike costs 10 s
 * and adds 10 heat via game.wanted. 6 clean strikes pay PAY.job; a strike
 * stepped into the lane tips a banner into traffic and adds 15 heat.
 * Front lamp pulses on one unique emissive material. At rest: STRIKE
 * sign and one ring (<= 3 m).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { crowd, type Crowd } from '../render/PeopleKit';

const CX = -316, CZ = 40;
const NEAR = 300;
const DURATION = 150;
const HOLD_NEEDED = 6;
const PICKET_R = 4.5;
const START_R = 7;
const SLACK_COST = 10;
const CYCLE = 4.2;
const TAUT_FROM = 2.9;
const COOLDOWN = 20;

const PICKETS: readonly (readonly [number, number])[] = [
  [-316.2, 33.5], [-316.2, 36], [-316.2, 38.5], [-316.2, 41], [-316.2, 43.5], [-316.2, 46],
];
const HUT: readonly [number, number] = [-313, 49.5];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) {
  g.translate(x, y, z); return tint(flat(g), hex);
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  return part(new THREE.BoxGeometry(w, h, d), x, y, z, hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10) {
  return part(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, hex);
}

export class DockStrike implements System {
  static anchor = { x: CX, z: CZ, r: 60 };

  private group = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff5040', size: 9 };
  private geos: THREE.BufferGeometry[] = [];
  private mergedMat!: THREE.MeshStandardMaterial;
  private glow = mats.unique({ color: 0x22241c, emissive: 0xff3020, emissiveIntensity: 0.8, roughness: 0.5 });
  private lampGeo!: THREE.BufferGeometry;
  private banner!: THREE.Mesh;
  private bannerGeo!: THREE.BufferGeometry;
  private bannerBase!: Float32Array;
  private cars: import('../entities/Vehicle').Vehicle[] = [];
  private folk: Crowd | null = null;
  private state: 'idle' | 'active' = 'idle';
  private order: number[] = [];
  private idx = 0;
  private timeLeft = 0;
  private cycleT = 1.2;
  private sag = 0.65;
  private taut = false;
  private lastTaut = false;
  private cooldown = 0;
  private slackCd = 0;
  private visT = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).dockStrike = this;
    this.group.name = 'dock-strike';
    this.build();
    game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xff5040, owner: this.group });
    this.lampGeo = new THREE.SphereGeometry(0.17, 10, 8);
    const lamp = new THREE.Mesh(this.lampGeo, this.glow);
    lamp.position.set(-317.2, 4.45, 40); lamp.castShadow = false;
    this.group.add(lamp);
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    this.spawnVan();
    try { this.folk = crowd('worker', HOLD_NEEDED, { owner: this.group }); } catch { this.folk = null; }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'dock-strike', name: 'DOCK STRIKE', glyph: 'S', bg: '#c23b2a',
      rows: () => [
        { t: 'Dock Strike', s: this.state === 'active' ? `Picket ${this.idx + 1}/${HOLD_NEEDED} - line ${this.taut ? 'TAUT' : 'slack'}` : '150 seconds - strike only while the line is taut', c: '#ffd23f' },
        { t: 'Start a strike', s: `${PAY.job} dollars + picket pay`, act: () => this.startStrike() },
      ],
    });
  }

  private spawnVan() {
    try {
      const v = this.game.spawnVehicle('van', new THREE.Vector3(-321.5, 0.9, 38), 0, 0xb0402a);
      v.input.handbrake = true;
      this.cars.push(v);
    } catch { /* no van this load */ }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active', visible: this.group.visible, state: this.state,
      held: this.idx, timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      taut: this.taut, sag: Math.round(this.sag * 100) / 100, strikes: this.idx, parked: this.cars.length,
    };
  }

  private build() {
    const RUST = 0xb0402a, RUST_D = 0x7a2e20, RED = 0xc23b2a, TEAL = 0x1fbfae,
      BRASS = 0xc9a227, BRASS_D = 0x8a6f1a, DARK = 0x2a2c30, STEEL = 0x5a6068,
      YELLOW = 0xd8b020, WHITE = 0xe8e6de, WOOD = 0x8a6b45;
    const parts: THREE.BufferGeometry[] = [];
    // Gantry: two posts, cross beam, lamp housing (lamp sphere is separate).
    for (const pz of [33, 47]) {
      parts.push(box(0.18, 4.0, 0.18, -317.2, 2.0, pz, STEEL));
      parts.push(box(0.3, 0.18, 0.3, -317.2, 0.09, pz, DARK));
      parts.push(cyl(0.09, 0.11, 0.5, -317.2, 4.2, pz, BRASS_D, 8));
    }
    parts.push(box(0.18, 0.22, 14.4, -317.2, 4.05, 40, STEEL));
    parts.push(box(0.34, 0.2, 0.34, -317.2, 4.32, 40, DARK));
    // Picket rail: posts, top rail, six placards facing the road.
    for (const pz of [33, 35.5, 38, 40.5, 43, 45.5, 47]) parts.push(box(0.1, 1.1, 0.1, -316.2, 0.55, pz, DARK));
    parts.push(box(0.08, 0.12, 14.4, -316.2, 1.06, 40, STEEL));
    for (let i = 0; i < PICKETS.length; i++) {
      const pz = PICKETS[i][1];
      parts.push(cyl(0.05, 0.05, 1.6, -316.6, 0.8, pz, DARK, 5));
      parts.push(box(0.07, 0.9, 1.35, -316.6, 1.25, pz, i % 2 ? YELLOW : WHITE));
      parts.push(box(0.09, 0.12, 1.39, -316.6, 1.72, pz, RED));
      parts.push(box(0.09, 0.12, 1.39, -316.6, 0.78, pz, TEAL));
    }
    // Rust strike hut.
    parts.push(box(3.2, 2.2, 2.6, HUT[0], 1.1, HUT[1], RUST));
    parts.push(box(3.7, 0.18, 3.1, HUT[0], 2.3, HUT[1], RUST_D));
    parts.push(box(0.95, 1.9, 0.12, HUT[0] - 0.8, 0.95, HUT[1] - 1.32, DARK));
    parts.push(box(0.8, 0.7, 0.12, HUT[0] + 0.7, 1.45, HUT[1] - 1.32, TEAL));
    parts.push(box(0.1, 0.6, 0.1, HUT[0] - 1.5, 0.3, HUT[1] - 1.45, WOOD));
    // Crate cluster on the east pavement, clear of lanes.
    parts.push(box(1.1, 1.1, 1.1, -313.8, 0.55, 32.6, STEEL));
    parts.push(box(0.9, 0.9, 0.9, -313.6, 1.55, 32.6, WOOD));
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    this.mergedMat = mats.std({ vertexColors: true, roughness: 0.85 });
    const mesh = new THREE.Mesh(merged, this.mergedMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // Banner line: a segmented plane the sag code bends; red with teal trim.
    this.bannerGeo = new THREE.PlaneGeometry(13.2, 0.95, 24, 1).rotateY(Math.PI / 2);
    this.bannerGeo.deleteAttribute('uv');
    const bn = this.bannerGeo.getAttribute('position').count;
    const bc = new Float32Array(bn * 3);
    const col = new THREE.Color(RED);
    for (let i = 0; i < bn; i++) { bc[i * 3] = col.r; bc[i * 3 + 1] = col.g; bc[i * 3 + 2] = col.b; }
    this.bannerGeo.setAttribute('color', new THREE.BufferAttribute(bc, 3));
    this.bannerGeo.computeVertexNormals();
    this.bannerBase = new Float32Array(this.bannerGeo.getAttribute('position').array);
    this.banner = new THREE.Mesh(this.bannerGeo, this.mergedMat);
    this.banner.position.set(-317.2, 3.55, 40);
    this.banner.castShadow = false;
    this.group.add(this.banner);
    this.geos.push(this.bannerGeo);
    // PropKit dressing: exactly 6 props.
    props.add(this.group, 'neon', { x: -318.2, y: 4.2, z: 40, rotY: Math.PI / 2, text: 'STRIKE', color: 0xff3020 });
    props.add(this.group, 'lamp', { x: -318.5, z: 47.5, color: 0xffe9b0 });
    props.add(this.group, 'stall', { x: -314.2, z: 31.2, rotY: Math.PI / 2, text: 'PICKET', color: TEAL });
    props.add(this.group, 'cones', { x: -317.5, z: 36, rotY: Math.PI / 2, color: 0xff7a20 });
    props.add(this.group, 'barrier', { x: -314.5, z: 48, rotY: Math.PI / 2, color: 0xff7a20 });
    props.add(this.group, 'floodlight', { x: -314.2, z: 47, rotY: -Math.PI / 2, color: 0xfff2c0 });
  }

  private updateBanner() {
    const pos = this.bannerGeo.getAttribute('position');
    const arr = pos.array as Float32Array;
    for (let i = 0; i < arr.length; i += 3) {
      const u = (this.bannerBase[i + 2] + 6.6) / 13.2; // 0 at one post, 1 at the other
      arr[i + 1] = this.bannerBase[i + 1] - this.sag * Math.sin(Math.PI * u);
    }
    pos.needsUpdate = true;
    this.bannerGeo.computeVertexNormals();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private startStrike() {
    if (this.state === 'active' || this.cooldown > 0) return;
    this.order = [0, 1, 2, 3, 4, 5].sort(() => Math.random() - 0.5);
    this.idx = 0; this.timeLeft = DURATION; this.slackCd = 0;
    this.state = 'active';
    this.markTarget();
    this.game.bus.emit('mission', { kind: 'start', id: 'dock-strike', text: 'Strike 6 pickets - only while the banner line is taut' });
    this.game.hud.toast('DOCK STRIKE', 'Strike only while the line is taut - slack costs 10 seconds and heat');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private markTarget() {
    const [x, z] = PICKETS[this.order[this.idx]];
    this.ring.set(x, 0.06, z, 2.5);
    this.ring.setColor(0xffd23f);
    this.blip.x = x; this.blip.z = z;
  }

  private strike() {
    if (this.state !== 'active' || this.slackCd > 0) return;
    if (!this.taut) {
      this.slackCd = 1.2;
      this.timeLeft = Math.max(0, this.timeLeft - SLACK_COST);
      this.game.wanted.addHeat(10);
      this.game.bus.emit('crime', { kind: 'dock-strike-slack', heat: 10, position: this.game.player.position.clone() });
      this.game.hud.toast('LINE SLACK', `-${SLACK_COST} seconds - heat up, wait for the snap`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      return;
    }
    this.idx++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'dock strike picket' });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.game.player.position.x < -319.5) {
      this.game.wanted.addHeat(15);
      this.game.hud.toast(`PICKET ${this.idx}/${HOLD_NEEDED} - BANNER TIPPED`, `+${PAY.petty} dollars - into the lane: heat up`);
    } else {
      this.game.hud.toast(`PICKET ${this.idx}/${HOLD_NEEDED} STRUCK`, `+${PAY.petty} dollars - line taut`);
    }
    if (this.idx >= HOLD_NEEDED) this.finish(true);
    else this.markTarget();
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.ring.set(CX, 0.06, CZ, 2.5);
    this.ring.setColor(0xff5040);
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'dock strike won' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'dock-strike' });
      this.game.hud.toast('STRIKE BANKED', `6 pickets - bonus +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'dock-strike' });
      this.game.hud.toast('STRIKE LOST', why || 'Out of time');
    }
    this.setHud('');
    this.cooldown = COOLDOWN;
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    if (this.cooldown > 0) this.cooldown -= d;
    if (this.slackCd > 0) this.slackCd -= d;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar;
    if (camFar) { this.setHud(''); return; }
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Strike over');
      this.setHud(''); return;
    }
    // The banner line sags, then snaps taut every cycle; lamp pulses on the one unique material.
    this.visT += d;
    this.cycleT += d;
    const phase = this.cycleT % CYCLE;
    this.taut = phase >= TAUT_FROM;
    const sagTarget = this.taut ? 0.05 : 0.65 - 0.12 * (phase / TAUT_FROM);
    const prevSag = this.sag;
    this.sag += (sagTarget - this.sag) * Math.min(1, d * (this.taut ? 14 : 1.5));
    if (this.bannerGeo && Math.abs(this.sag - prevSag) > 0.002) this.updateBanner();
    this.glow.emissiveIntensity = 0.7 + 0.5 * (0.5 + 0.5 * Math.sin(this.visT * 2.1)) + (this.taut ? 0.8 : 0);
    if (this.taut !== this.lastTaut) {
      this.lastTaut = this.taut;
      if (this.folk) this.folk.act(-1, this.taut ? 'cheer' : 'stand');
    }
    if (this.folk) {
      for (let i = 0; i < PICKETS.length; i++) this.folk.setAt(i, -315.4, 0, PICKETS[i][1], -Math.PI / 2);
    }
    if (this.state === 'active') {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the line broke'); return; }
      const [lx, lz] = PICKETS[this.order[this.idx]];
      this.ring.set(lx, 0.06, lz, this.taut ? 3 : 2.5);
      this.ring.setColor(this.taut ? 0xffd23f : 0xff8a5a);
      this.setHud(`PICKET ${this.idx + 1}/${HOLD_NEEDED} - ${Math.ceil(this.timeLeft)}s - LINE ${this.taut ? 'TAUT: STRIKE!' : 'SLACK'}`);
      this.game.frameBlips.push(this.blip);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - lx, p.z - lz) < PICKET_R && this.slackCd <= 0) {
        inter.offer({
          id: 'dock-strike-picket', x: lx, y: 1, z: lz, r: PICKET_R, priority: 8,
          label: this.taut ? `Strike picket ${this.idx + 1}/${HOLD_NEEDED} - line taut, ${PAY.petty} dollars` : `Strike picket ${this.idx + 1}/${HOLD_NEEDED} - slack: -10s and heat`,
          act: () => this.strike(),
        });
      }
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push(this.blip);
    if (this.cooldown > 0) { this.setHud(`DOCK STRIKE - crew resting (${Math.ceil(this.cooldown)}s)`); return; }
    this.setHud(Math.hypot(p.x - CX, p.z - CZ) < 30 ? `DOCK STRIKE - 6 pickets, ${PAY.job} dollars` : '');
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      inter.offer({
        id: 'dock-strike-start', x: CX, y: 1, z: CZ, r: START_R, priority: 7,
        label: `Start dock strike - 6 pickets, ${PAY.job} dollars`, act: () => this.startStrike(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.folk?.dispose(); this.folk = null;
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) this.game.removeVehicle(c);
    this.cars.length = 0;
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.lampGeo.dispose();
    this.glow.dispose();
    this.hud?.remove();
    delete (this.game as any).dockStrike;
  }
}
