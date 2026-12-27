/**
 * S3405 - The Clockworks, rebuilt around the escapement. At (277, -559),
 * Crown Heights: at rest only a CLOCKWORKS sign and a 2.5 m ring at
 * (277, -559); the front wall, bench and six brass gears appear only while
 * a Click Wind run is live, and disappear when it ends. The
 * escapement is the beat: every tick it clicks one gear forward, and only the
 * gear that just clicked can be wound clean. Click Wind: pay PAY.petty at the
 * bench for 120 s, wind 6 gears fresh (within 3.6 s of their click) to bank
 * PAY.job; a stale gear costs 10 s. Watch buying and shop-clock winding stay,
 * open 09:00-19:00. Show spot: 277,2,-542 looking at 277,2,-559.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';


const CX = 277, CZ = -559;
const FRONT_Z = -554; // front wall centre; the face the show camera sees
const BENCH = { x: CX, z: -551.2 };
const DESK = { x: CX + 4.2, z: -552.4 };
const DOOR = { x: CX - 6, z: -552.4 };
const TICK_S = 1.05, FRESH_S = 3.6, WIND_S = 120, GEARS = 6;

export class RoomClockworks implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private group = new THREE.Group();
  private live = new THREE.Group();
  private ring: InstHandle;
  private geos: THREE.BufferGeometry[] = [];
  private glow = mats.unique({ color: 0x1a1206, emissive: 0xffc94d, emissiveIntensity: 1 });
  private gearMeshes: THREE.Mesh[] = [];
  private gearAngles: number[] = [];
  private pallet = new THREE.Group();
  private palletTarget = 0.35;
  private tickAcc = 0;
  private lastGear = -1;
  private lastClickAt = -99;
  private pulse = 0;
  private winding = false;
  private windLeft = 0;
  private clean = 0;
  private wound = new Set<number>();
  private windReady = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  constructor(private game: Game) {
    (game as any).clockworks = this;
    this.group.name = 'clockworks-front';
    this.live.name = 'clockworks-live';
    this.live.visible = false;
    this.group.add(this.live);
    game.gfx.scene.add(this.group);
    this.buildFront();
    this.buildBench();
    this.buildGears();
    // Run-only dressing.
    props.add(this.live, 'lamp', { x: CX - 8, z: BENCH.z + 0.6, color: 0xffc94d });
    props.add(this.live, 'floodlight', { x: CX + 8.2, z: BENCH.z + 0.6, color: 0xffc94d });
    props.add(this.live, 'desk', { x: DESK.x, z: DESK.z, rotY: Math.PI, text: 'WATCHES' });
    props.add(this.live, 'stall', { x: CX - 6, z: -551, rotY: 0, text: 'CLOCKS', color: 0x2e5c3e });
    props.add(this.live, 'crates', { x: CX - 7.6, z: -551.4, rotY: 0.3 });
    // Rest front: one grounded lettered sign south of the ring, nothing else.
    props.add(this.group, 'sign', { x: CX, z: CZ + 3.4, text: 'CLOCKWORKS', color: 0xffc94d });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffc94d, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  busy() { return this.winding; }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 19; }

  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return null;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.live.add(mesh);
    return mesh;
  }
  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    g.rotateY(ry); g.translate(x, y, z); parts.push(g);
  }

  private buildFront() {
    const stone = mats.std({ color: 0x8d8778, roughness: 0.9 });
    const green = mats.std({ color: 0x2e5c3e, roughness: 0.7 });
    const brass = mats.look('gold');
    const s: THREE.BufferGeometry[] = [], gr: THREE.BufferGeometry[] = [], br: THREE.BufferGeometry[] = [];
    this.box(s, 16, 5.6, 0.6, CX, 2.8, FRONT_Z);                 // main wall
    this.box(s, 0.6, 5.6, 3.4, CX - 8, 2.8, FRONT_Z + 1.4);       // side returns
    this.box(s, 0.6, 5.6, 3.4, CX + 8, 2.8, FRONT_Z + 1.4);
    this.box(s, 16.8, 0.35, 1, CX, 5.75, FRONT_Z);               // cornice ledge
    this.box(s, 16, 0.3, 0.7, CX, 0.15, FRONT_Z);                  // plinth
    this.box(gr, 17.2, 0.3, 1.2, CX, 6.05, FRONT_Z);              // green roof trim
    this.box(gr, 0.5, 5.6, 0.5, CX - 7.6, 2.8, FRONT_Z + 0.35);    // pilasters
    this.box(gr, 0.5, 5.6, 0.5, CX + 7.6, 2.8, FRONT_Z + 0.35);
    this.box(gr, 1.5, 2.5, 0.15, DOOR.x, 1.25, FRONT_Z + 0.38);    // door
    this.box(gr, 1.9, 0.2, 0.2, DOOR.x, 2.65, FRONT_Z + 0.38);
    for (const wx of [CX - 3.4, CX + 3.4]) {                      // window insets + frames
      this.box(gr, 1.8, 1.5, 0.12, wx, 1.7, FRONT_Z + 0.36);
      this.box(br, 2.0, 0.12, 0.14, wx, 2.5, FRONT_Z + 0.38);
      this.box(br, 2.0, 0.12, 0.14, wx, 0.9, FRONT_Z + 0.38);
      this.box(br, 0.12, 1.7, 0.14, wx - 1.0, 1.7, FRONT_Z + 0.38);
      this.box(br, 0.12, 1.7, 0.14, wx + 1.0, 1.7, FRONT_Z + 0.38);
      this.box(br, 0.08, 1.5, 0.14, wx, 1.7, FRONT_Z + 0.38);
    }
    this.box(br, 0.9, 0.9, 0.18, CX + 6.2, 4.3, FRONT_Z + 0.36);   // wall clock face
    this.merged(s, stone); this.merged(gr, green); this.merged(br, brass);
  }

  private buildBench() {
    const green = mats.std({ color: 0x2e5c3e, roughness: 0.7 });
    const brass = mats.look('gold');
    const gr: THREE.BufferGeometry[] = [], br: THREE.BufferGeometry[] = [];
    this.box(gr, 2.4, 0.12, 0.65, BENCH.x, 0.55, BENCH.z);        // seat
    this.box(gr, 2.4, 0.55, 0.1, BENCH.x, 0.85, BENCH.z - 0.3);   // back
    this.box(br, 0.12, 0.55, 0.55, BENCH.x - 1.05, 0.28, BENCH.z);
    this.box(br, 0.12, 0.55, 0.55, BENCH.x + 1.05, 0.28, BENCH.z);
    this.box(br, 0.08, 2.1, 0.08, BENCH.x - 0.9, 1.05, BENCH.z + 0.25); // bench lamp pole
    const pole = new THREE.CylinderGeometry(0.05, 0.06, 2.1, 8).toNonIndexed();
    pole.translate(BENCH.x + 0.9, 1.05, BENCH.z + 0.25); br.push(pole);
    this.merged(gr, green); this.merged(br, brass);
    const lampGeo = new THREE.SphereGeometry(0.18, 12, 10);
    this.geos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.glow);
    lamp.position.set(BENCH.x + 0.9, 2.25, BENCH.z + 0.25);
    lamp.castShadow = false; lamp.matrixAutoUpdate = false; lamp.updateMatrix();
    this.live.add(lamp);
  }

  private gearGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    const disc = new THREE.CylinderGeometry(0.85, 0.85, 0.14, 20).toNonIndexed();
    disc.rotateX(Math.PI / 2); parts.push(disc);
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const t = new THREE.BoxGeometry(0.3, 0.3, 0.14).toNonIndexed();
      t.rotateZ(a); t.translate(Math.cos(a) * 0.95, Math.sin(a) * 0.95, 0); parts.push(t);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    this.geos.push(geo!);
    return geo!;
  }

  private buildGears() {
    const geo = this.gearGeometry();
    const brass = mats.look('gold');
    for (let i = 0; i < GEARS; i++) {
      const m = new THREE.Mesh(geo, brass);
      m.position.set(CX - 6 + i * 2.4, 3.5, FRONT_Z + 0.4);
      m.castShadow = false; m.receiveShadow = true;
      this.live.add(m);
      this.gearMeshes.push(m); this.gearAngles.push(0);
    }
    this.pallet.position.set(CX, 4.55, FRONT_Z + 0.45);
    const bar = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.1, 0.1), brass);
    bar.position.set(0, 0.35, 0); this.pallet.add(bar);
    const toothGeo = new THREE.BoxGeometry(0.55, 0.12, 0.1);
    this.geos.push(toothGeo);
    const tooth = new THREE.Mesh(toothGeo, this.glow);
    tooth.position.set(0, 0.05, 0.06); this.pallet.add(tooth);
    this.live.add(this.pallet);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private fresh() { return this.game.time - this.lastClickAt < FRESH_S; }

  private tick() {
    this.lastGear = (this.lastGear + 1) % GEARS;
    this.lastClickAt = this.game.time;
    this.pulse = 1;
    this.palletTarget = this.palletTarget > 0 ? -0.35 : 0.35;
    this.gearAngles[this.lastGear] += 0.55;
    this.gearMeshes[this.lastGear].rotation.z = this.gearAngles[this.lastGear];
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.25, position: new THREE.Vector3(CX, 3.5, FRONT_Z) });
  }

  private startWind() {
    if (this.winding) return;
    if (!charge(this.game, PAY.petty, 'clockworks click wind')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start a wind`); return;
    }
    this.winding = true; this.windLeft = WIND_S; this.clean = 0; this.wound.clear();
    this.game.hud.toast('CLICK WIND LIVE', `Wind the gear that just clicked - 6 clean pays ${PAY.job} dollars`);
  }

  private windGear() {
    if (!this.winding || this.lastGear < 0) return;
    if (this.wound.has(this.lastGear)) {
      this.game.hud.toast('ALREADY WOUND', 'Wait for the next click'); return;
    }
    if (this.fresh()) {
      this.wound.add(this.lastGear); this.clean++;
      this.game.hud.toast(`GEAR ${this.lastGear + 1} WOUND CLEAN`, `${this.clean}/6 - ${Math.ceil(this.windLeft)} s left`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4 });
      if (this.clean >= GEARS) {
        this.winding = false;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'clockworks click wind' });
        this.game.hud.toast('WIND BANKED', `+${PAY.job} dollars - all six gears sing`);
      }
    } else {
      this.windLeft -= 10;
      this.game.hud.toast('STALE GEAR', `-10 s - wind only the gear that just clicked`);
      if (this.windLeft <= 0) { this.winding = false; this.game.hud.toast('WIND LOST', 'The escapement ran down'); }
    }
  }

  private buyWatch() {
    let owned = 0;
    try { owned = Number(JSON.parse(localStorage.getItem('havocbay-watch') ?? '{}').count) || 0; } catch { /* first run */ }
    const price = 40 + ((owned * 17) % 51);
    if (!charge(this.game, price, 'clockworks watch')) {
      this.game.hud.toast('NOT ENOUGH CASH', `This watch costs ${price} dollars`); return;
    }
    try { localStorage.setItem('havocbay-watch', JSON.stringify({ count: owned + 1, total: 0, last: 'Clockworks Watch' })); } catch { /* storage unavailable */ }
    this.game.hud.toast('WATCH BOUGHT', `${price} dollars (owned: ${owned + 1})`);
  }

  private windClock() {
    if (this.game.time < this.windReady) return;
    if (!charge(this.game, 5, 'clockworks wind')) {
      this.game.hud.toast('NOT ENOUGH CASH', 'Winding costs 5 dollars'); return;
    }
    this.game.player.health = Math.min(100, this.game.player.health + 10);
    this.windReady = this.game.time + 20;
    this.game.hud.toast('CLOCK WOUND', '+10 HP - it ticks again');
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 300 * 300;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#f4d47a' });
    this.live.visible = this.winding;
    if (this.winding) {
      this.tickAcc += Math.min(dt, 0.1);
      if (this.tickAcc >= TICK_S) { this.tickAcc = 0; this.tick(); }
      this.pulse = Math.max(0, this.pulse - dt * 3);
      this.glow.emissiveIntensity = 0.8 + this.game.gfx.night * 0.9 + this.pulse * 1.6;
      this.pallet.rotation.z += (this.palletTarget - this.pallet.rotation.z) * Math.min(1, dt * 14);
    }
    this.ring.setColor(this.winding ? (this.fresh() ? 0x3cdc5a : 0xff5544) : 0xffc94d);
    if (this.winding) {
      this.windLeft -= dt;
      if (this.windLeft <= 0) {
        this.winding = false;
        this.game.hud.toast('WIND LOST', `Only ${this.clean}/6 gears wound`);
      }
      this.setHud(`CLICK WIND ${this.clean}/6 - ${Math.max(0, Math.ceil(this.windLeft))} s - gear ${this.lastGear + 1} ${this.fresh() ? 'FRESH!' : 'stale'}`);
    } else this.setHud('');
    if (this.game.player.vehicle || this.game.dead) return;
    const interact = (this.game as any).interact;
    if (!interact) return;
    const dBench = Math.hypot(p.x - BENCH.x, p.z - BENCH.z);
    if (this.winding && dBench < 4) {
      interact.offer({
        id: 'clockworks-wind-gear', x: BENCH.x, y: 1, z: BENCH.z, r: 3.5, priority: 8,
        label: this.wound.has(this.lastGear) ? `Gear ${this.lastGear + 1} already wound` : this.fresh() ? `Wind gear ${this.lastGear + 1} - FRESH!` : `Wind gear ${this.lastGear + 1} - stale, -10 s`,
        act: () => this.windGear(),
      });
    } else if (Math.hypot(p.x - CX, p.z - CZ) < 4.5) {
      interact.offer({
        id: 'clockworks-click-wind', x: CX, y: 1, z: CZ, r: 4.5, priority: 7,
        label: `Click Wind - ${PAY.petty} dollars, 6 fresh gears pays ${PAY.job} dollars`,
        act: () => this.startWind(),
      });
    }
    if (this.open()) {
      if (Math.hypot(p.x - DESK.x, p.z - DESK.z) < 3.2) {
        interact.offer({ id: 'clockworks-watch', x: DESK.x, y: 1, z: DESK.z, r: 3.2, priority: 5, label: 'Buy a watch', act: () => this.buyWatch() });
      }
      if (Math.hypot(p.x - DOOR.x, p.z - DOOR.z) < 3) {
        interact.offer({ id: 'clockworks-clock', x: DOOR.x, y: 1, z: DOOR.z, r: 3, priority: 4, label: this.game.time < this.windReady ? 'Shop clock winding...' : 'Wind the shop clock - 5 dollars, +10 HP', act: () => this.windClock() });
      }
    }
  }

  dispose() {
    this.disposed = true;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.glow.dispose();
    delete (this.game as any).clockworks;
  }
}
