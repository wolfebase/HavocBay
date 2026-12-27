import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

// Sunset Shore Wake Rider, reverse rebuild: the wake is a conveyor.
// The tow boat pulls the rider south, away from the gantry, then the
// wake itself pushes the rider back north toward the gantry. A trick
// only lands on the return leg - riding backwards on the conveyor.
// A forward trick costs 10 seconds. Six clean return tricks bank PAY.job.
const CX = 272, CZ = 356; // gantry in the beach park, street z = 369, ground y 0
const MAX_S = 48; // metres of course, south from the gantry
const RUN_TIME = 120;
const OUT_SPEED = 7, BACK_SPEED = 9.5;
const NEAR = 300;
const CORAL = 0xff6b5e, TURQ = 0x2fd8c8, ACCENT = 0x35e0ff;
const _pos = new THREE.Vector3();

export class WakeRider implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private live = new THREE.Group(); // dressing shown only while a ride runs
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ + 8, color: '#35e0ff', size: 9 };
  private ring: InstHandle | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private car: ReturnType<Game['spawnVehicle']> | null = null;
  private boat: THREE.Group | null = null;
  private craft: THREE.Group | null = null;
  private wakeCurl: THREE.Mesh | null = null;
  private glowMat: THREE.MeshStandardMaterial;
  private active = false;
  private s = 0; // distance south of the gantry
  private lat = 0; // lateral offset from the course line
  private dir = 1; // +1 outbound (away), -1 return (conveyor pushes back)
  private runT = 0;
  private tricks = 0;
  private trickCd = 0;
  private penalties = 0;

  constructor(private game: Game) {
    (game as any).wakeRider = this;
    this.group.name = 'wake-rider';
    this.live.name = 'wake-rider-live';
    this.group.add(this.live);
    this.game.gfx.scene.add(this.group);
    this.glowMat = mats.unique({ color: 0x0a2a30, emissive: ACCENT, emissiveIntensity: 1.2, roughness: 0.4 });
    this.buildGantry();
    this.buildLive();
    this.boat = this.buildBoat();
    this.craft = this.buildCraft();
    this.live.add(this.boat, this.craft);
    // At rest: only the WAKE sign and one ring of at most 3 m.
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ, text: 'WAKE', color: ACCENT });
    this.ring = inst.add('ring', { x: CX, y: 0.1, z: CZ + 2, scale: 2.5, color: ACCENT, owner: this.group });
    this.live.visible = false;
    // One parked real car at the kerb of street z = 369.
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 16, 0.9, 357.5), Math.PI / 2, CORAL);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh {
    const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (!geo) return new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), mat);
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = false;
    return mesh;
  }

  private buildGantry() {
    // Coral gantry front: two posts, top beam and a turquoise panel.
    const parts: THREE.BufferGeometry[] = [];
    const postL = new THREE.BoxGeometry(0.7, 5.2, 0.7); postL.translate(CX - 5, 2.6, CZ); parts.push(postL);
    const postR = new THREE.BoxGeometry(0.7, 5.2, 0.7); postR.translate(CX + 5, 2.6, CZ); parts.push(postR);
    const beam = new THREE.BoxGeometry(11.4, 0.9, 0.9); beam.translate(CX, 5.4, CZ); parts.push(beam);
    const footL = new THREE.BoxGeometry(1.4, 0.3, 1.4); footL.translate(CX - 5, 0.15, CZ); parts.push(footL);
    const footR = new THREE.BoxGeometry(1.4, 0.3, 1.4); footR.translate(CX + 5, 0.15, CZ); parts.push(footR);
    this.live.add(this.merged(parts, mats.std({ color: CORAL, roughness: 0.55, metalness: 0.25 })));
    const panel = new THREE.BoxGeometry(8.4, 1.3, 0.25); panel.translate(CX, 4.55, CZ);
    this.live.add(this.merged([panel], mats.std({ color: TURQ, roughness: 0.35, metalness: 0.4 })));
    // Gantry lamp on the shared glow material (pulses with the wake curl).
    const lampGeo = new THREE.SphereGeometry(0.32, 10, 8); lampGeo.translate(CX, 5.05, CZ + 0.6);
    this.geos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.glowMat);
    lamp.castShadow = false;
    this.live.add(lamp);
  }

  private buildLive() {
    // Six PropKit props, all live-only so rest stays sign + ring.
    props.add(this.live, 'lamp', { x: CX - 10, z: CZ + 2 });
    props.add(this.live, 'floodlight', { x: CX + 10, z: CZ - 2, rotY: Math.PI });
    props.add(this.live, 'stall', { x: CX - 8, z: CZ - 4, rotY: 0.3, text: 'WAKE BAR', color: TURQ });
    props.add(this.live, 'desk', { x: CX + 8, z: CZ - 4, rotY: -0.3, text: 'TRICKS' });
    props.add(this.live, 'cones', { x: CX - 4, z: CZ + 6 });
  }

  private buildBoat(): THREE.Group {
    const g = new THREE.Group(); g.name = 'wake-boat';
    const hull: THREE.BufferGeometry[] = [];
    const h = new THREE.BoxGeometry(3.2, 1.1, 8); h.translate(0, 0.35, 0); hull.push(h);
    const bow = new THREE.BoxGeometry(2.2, 0.9, 1.6); bow.translate(0, 0.3, 4.4); hull.push(bow);
    const cabin = new THREE.BoxGeometry(2.2, 0.9, 2.2); cabin.translate(0, 1.55, -0.6); hull.push(cabin);
    g.add(this.merged(hull, mats.std({ color: TURQ, roughness: 0.45, metalness: 0.35 })));
    const trim: THREE.BufferGeometry[] = [];
    const stripe = new THREE.BoxGeometry(3.3, 0.28, 7.6); stripe.translate(0, 0.72, 0); trim.push(stripe);
    const motor = new THREE.BoxGeometry(0.9, 1.0, 0.7); motor.translate(0, 1.0, -4.5); trim.push(motor);
    g.add(this.merged(trim, mats.std({ color: CORAL, roughness: 0.4, metalness: 0.3 })));
    return g;
  }

  private buildCraft(): THREE.Group {
    const g = new THREE.Group(); g.name = 'wake-craft';
    const parts: THREE.BufferGeometry[] = [];
    const board = new THREE.BoxGeometry(0.9, 0.18, 3.2); board.translate(0, 0.15, 0); parts.push(board);
    const nose = new THREE.BoxGeometry(0.7, 0.14, 0.8); nose.translate(0, 0.13, 1.8); parts.push(nose);
    const rider = new THREE.BoxGeometry(0.55, 0.9, 0.5); rider.translate(0, 0.8, -0.2); parts.push(rider);
    const head = new THREE.BoxGeometry(0.42, 0.42, 0.42); head.translate(0, 1.5, -0.2); parts.push(head);
    const fin = new THREE.BoxGeometry(0.12, 0.35, 0.6); fin.translate(0, 0.0, -1.4); parts.push(fin);
    g.add(this.merged(parts, mats.std({ color: TURQ, roughness: 0.4, metalness: 0.3, emissive: TURQ, emissiveIntensity: 0.15 })));
    return g;
  }

  private buildWakeCurl(): THREE.Mesh {
    // One merged wake: V-shaped foam arms plus a curl ridge behind the boat.
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 6; i++) {
      const zl = -2 - i * 1.3, xr = 1 + i * 0.85;
      const l = new THREE.BoxGeometry(0.9, 0.22, 1.5); l.translate(-xr, 0.12, zl); parts.push(l);
      const r = new THREE.BoxGeometry(0.9, 0.22, 1.5); r.translate(xr, 0.12, zl); parts.push(r);
    }
    const ridge = new THREE.BoxGeometry(3.4, 0.4, 0.9); ridge.translate(0, 0.25, -0.6); parts.push(ridge);
    const curl = this.merged(parts, this.glowMat);
    curl.name = 'wake-curl';
    return curl;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private audio(path: string, volume = 0.5) {
    try { (this.game as any).audio?.play(path, { volume, position: _pos.set(CX, 1, CZ + this.s) }); } catch { /* no audio */ }
  }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'wake rider')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.active = true; this.runT = RUN_TIME; this.tricks = 0; this.penalties = 0;
    this.trickCd = 0; this.s = 0; this.lat = 0; this.dir = 1;
    this.wakeCurl = this.buildWakeCurl();
    this.live.add(this.wakeCurl);
    this.live.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'wake-rider', text: 'Reverse tricks on the return' });
    this.game.hud.toast('WAKE RIDER', 'Ride out, then trick on the way back');
    this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  stop(ok: boolean) {
    if (!this.active) return;
    this.active = false; this.live.visible = false; this.setHud('');
    if (this.wakeCurl) { this.live.remove(this.wakeCurl); this.wakeCurl.geometry.dispose(); this.wakeCurl = null; }
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'wake-rider' });
    if (ok) this.game.hud.toast('RIDE BANKED', `${this.tricks} clean tricks`);
    else this.game.hud.toast('RIDE OVER', `${this.tricks} of 6 clean tricks`);
  }

  private doTrick() {
    if (!this.active || this.trickCd > 0) return;
    this.trickCd = 1.0;
    if (this.dir < 0) {
      this.tricks++;
      this.audio('/assets/audio/kenney-digital-audio/whoosh_001.ogg');
      if (this.tricks >= 6) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'wake reverse tricks' });
        this.game.hud.toast('SIX CLEAN TRICKS', `+${PAY.job} dollars banked`);
        this.stop(true);
      } else {
        this.game.hud.toast('CLEAN TRICK', `${this.tricks} of 6 - keep riding back`);
      }
    } else {
      this.penalties++; this.runT -= 10;
      this.game.hud.toast('FORWARD TRICK', '10 seconds lost - turn around, ride the conveyor back');
      this.audio('/assets/audio/kenney-interface-sounds/error_004.ogg');
    }
  }

  private place(obj: THREE.Group, s: number, lat: number, y: number) {
    obj.position.set(CX + lat, y, CZ + s);
    obj.rotation.set(0, this.dir > 0 ? 0 : Math.PI, Math.sin(this.game.time * 5 + s * 0.3) * 0.04);
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camDist2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    this.group.visible = camDist2 < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    if (!this.active) { this.offerStart(); return; }
    // The wake curl and gantry lamp share one emissive material: pulse it.
    this.glowMat.emissiveIntensity = 1.1 + Math.sin(this.game.time * 4.5) * 0.6;
    const raining = (this.game as any).weather?.raining === true;
    const speed = this.dir > 0 ? OUT_SPEED : BACK_SPEED * (raining ? 0.88 : 1);
    this.s += this.dir * speed * d;
    if (this.s >= MAX_S) { this.s = MAX_S; this.dir = -1; this.game.hud.toast('CONVEYOR', 'The wake pushes you back - trick now'); }
    if (this.s <= 0) { this.s = 0; this.dir = 1; }
    const steer = this.game.input.axis('KeyA', 'KeyD');
    this.lat += steer * 5.5 * d;
    this.lat = Math.max(-4.5, Math.min(4.5, this.lat));
    this.trickCd = Math.max(0, this.trickCd - d);
    this.runT -= d;
    if (this.runT <= 0) { this.stop(false); this.game.hud.toast('TIME UP', `${this.tricks} of 6 clean tricks`); return; }
    if (this.boat) this.place(this.boat, this.s + 12, 0, -0.2 + Math.sin(this.game.time * 1.6) * 0.1);
    if (this.craft) this.place(this.craft, this.s, this.lat, 0.25 + Math.sin(this.game.time * 6) * 0.08);
    if (this.wakeCurl) {
      this.wakeCurl.position.set(CX + this.lat * 0.4, 0.1, CZ + this.s + 4.5);
      this.wakeCurl.rotation.y = this.dir > 0 ? Math.PI : 0;
      const pulse = 1 + Math.sin(this.game.time * 6) * 0.08;
      this.wakeCurl.scale.set(pulse, 1, pulse);
    }
    this.blip.x = CX + this.lat; this.blip.z = CZ + this.s;
    this.game.frameBlips.push(this.blip);
    this.setHud(this.dir < 0
      ? `WAKE ${this.tricks}/6  ${Math.ceil(this.runT)}s  RETURN - TRICK NOW!`
      : `WAKE ${this.tricks}/6  ${Math.ceil(this.runT)}s  OUT - WAIT FOR THE CONVEYOR`);
    this.offerTrick();
  }

  private offerStart() {
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 49 || this.game.dead || this.game.player.vehicle) return;
    (this.game as any).interact?.offer({
      id: 'wake-rider-start', x: CX, y: 1, z: CZ + 2, r: 4.5, priority: 3,
      label: `Reverse Trick ride - ${PAY.petty} dollars`,
      act: () => this.start(),
    });
  }

  private offerTrick() {
    if (this.game.dead || this.trickCd > 0) return;
    (this.game as any).interact?.offer({
      id: 'wake-rider-trick', x: CX + this.lat, y: 1, z: CZ + this.s, r: 4.5, priority: 4,
      label: this.dir < 0 ? 'TRICK - on the conveyor!' : 'TRICK (forward - costs 10 s)',
      act: () => this.doTrick(),
    });
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      tricks: this.tricks, penalties: this.penalties,
      timeLeft: Math.max(0, Math.round(this.runT)),
      s: Math.round(this.s * 10) / 10, returning: this.dir < 0,
      raining: (this.game as any).weather?.raining === true,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.active) { this.active = false; this.live.visible = false; this.setHud(''); }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.glowMat.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).wakeRider;
  }
}
