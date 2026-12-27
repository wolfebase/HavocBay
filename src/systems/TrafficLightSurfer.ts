import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const ROAD_X = 328;            // road runs along z (multiple of 82)
const CZ = 205;                // crossing line
const STALL_X = ROAD_X - 11;   // 317: sidewalk 11 m off the road centre
const NEAR = 300;
const NEED = 4;                // reds surfed unseen to bank the gig
const RUN_LEN = 150;
const RED_T = 8, GREEN_T = 9;  // light cycle seconds
const WATCH_T = 4.2, BLIND_T = 3.2; // cop gaze cycle
const VIEW = 22, HALF = 0.62;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Cop { model: CharacterModel; x: number; z: number; baseYaw: number; main: boolean }

export class TrafficLightSurfer implements System {
  // Props already stand outside: stall/neon at STALL_X (317, on the x=328
  // pavement), crossing on the road itself. Anchor corrected to the stall;
  // Show spot 316, 2, 222 (pavement, 17 m south of the stall, looking north).
  static anchor = { x: STALL_X, z: CZ, r: 140 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private cones!: InstBatch;
  private disposed = false;
  private running = false;
  private elapsed = 0;
  private reds = 0; private greens = 0; private caught = 0;
  private prevZ = 0; private prevX = 0; private hasPrev = false;
  private lightT = 0; private copT = 0; private gazeAcc = 0;
  private watching = true; private sees = false; private alert = 0;
  private cops: Cop[] = [];
  private cars: Vehicle[] = [];
  private open = false;
  private lastHud = ''; private hud: HTMLDivElement | null = null;
  private blip: Blip = { x: STALL_X, z: CZ, color: '#ffd23f', size: 9 };
  private redMat: THREE.MeshStandardMaterial;
  private greenMat: THREE.MeshStandardMaterial;
  private coneMat: THREE.MeshBasicMaterial;
  private cone!: THREE.Mesh;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];

  constructor(private game: Game) {
    (game as any).trafficLightSurfer = this;
    this.group.name = 'traffic-light-surfer';
    this.game.gfx.scene.add(this.group);
    this.redMat = mats.unique({ color: 0x2a0a0a, emissive: 0xff2222, emissiveIntensity: 0.15, roughness: 0.4 });
    this.greenMat = mats.unique({ color: 0x0a2a12, emissive: 0x22ff55, emissiveIntensity: 0.15, roughness: 0.4 });
    this.myMats.push(this.redMat, this.greenMat);
    this.coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false });
    this.myMats.push(this.coneMat);
    this.build();
    this.ring = inst.add('ring', { x: STALL_X, y: 0.06, z: CZ, scale: 4.5, color: 0xffd23f, owner: this.group });
    this.cones = inst.batch(prop('coneUnit'), 8, { owner: this.group, base: new THREE.Matrix4().makeScale(0.28, 0.55, 0.28) });
    // S2932: the cone course stands in the lanes, so the cones show only
    // while a run is on (visible toggled in start()/stop()).
    this.cones.visible = false;
    const spots: Array<[number, number]> = [[ROAD_X - 7.4, CZ - 5], [ROAD_X - 7.4, CZ - 3], [ROAD_X - 7.4, CZ + 3], [ROAD_X - 7.4, CZ + 5], [ROAD_X + 7.4, CZ - 5], [ROAD_X + 7.4, CZ - 3], [ROAD_X + 7.4, CZ + 3], [ROAD_X + 7.4, CZ + 5]];
    for (let i = 0; i < 8; i++) { _m.makeTranslation(spots[i][0], 0, spots[i][1]); this.cones.setMatrixAt(i, _m); this.cones.setColorAt(i, _c.setHex(i % 2 ? 0xffcc22 : 0xd8322a)); }
    this.cones.instanceColor.needsUpdate = true;
    this.makeCops();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    props.add(this.group, 'gantrywide', { x: ROAD_X, z: CZ + 14, rotY: 0, text: 'LIGHTS', color: 0xffd23f });
    props.add(this.group, 'neon', { x: STALL_X, y: 4.2, z: CZ, rotY: Math.PI / 2, text: 'LIGHTS', color: 0xffd23f });
    props.add(this.group, 'stall', { x: STALL_X, z: CZ, rotY: Math.PI / 2, text: 'LIGHTS', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: STALL_X - 1.2, z: CZ - 5.5 });
    props.add(this.group, 'crates', { x: STALL_X - 2.4, z: CZ - 3.4, rotY: 0.3 });
    props.add(this.group, 'barrier', { x: STALL_X - 1, z: CZ + 5.5, rotY: 0.15 });
    // gaze cone for the main cop, rebuilt from the cop corner
    this.cone = new THREE.Mesh(new THREE.CircleGeometry(VIEW, 16, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2), this.coneMat);
    this.myGeos.push(this.cone.geometry);
    this.cone.position.set(ROAD_X - 11.5, 0.08, CZ - 6.5);
    this.cone.renderOrder = 1;
    this.group.add(this.cone);
    // two signal posts flanking the crossing, on the pavements (S2932:
    // 11.5 m off the road centre, clear of the driving lanes)
    for (const px of [ROAD_X - 11.5, ROAD_X + 11.5]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 3.2, 8), mats.std({ color: 0x2a2e33, roughness: 0.5, metalness: 0.6 }));
      this.myGeos.push(post.geometry); post.position.set(px, 1.6, CZ - 6.2); post.castShadow = false; this.group.add(post);
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.95, 0.35), mats.std({ color: 0x14161a, roughness: 0.6 }));
      this.myGeos.push(box.geometry); box.position.set(px, 3.1, CZ - 6.2); box.castShadow = false; this.group.add(box);
      const gb = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 8), this.greenMat);
      this.myGeos.push(gb.geometry); gb.position.set(px, 3.32, CZ - 6.02); gb.castShadow = false; this.group.add(gb);
      const rb = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 8), this.redMat);
      this.myGeos.push(rb.geometry); rb.position.set(px, 2.88, CZ - 6.02); rb.castShadow = false; this.group.add(rb);
    }
    // white stop-line across both lanes
    for (const lx of [ROAD_X - 3.2, ROAD_X + 3.2]) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.03, 0.7), mats.std({ color: 0xf2f2e8, roughness: 0.9 }));
      this.myGeos.push(bar.geometry); bar.position.set(lx, 0.02, CZ - 2.2); bar.receiveShadow = true; bar.castShadow = false; this.group.add(bar);
    }
  }

  private makeCops() {
    const defs: Array<[number, number, number, boolean]> = [[ROAD_X - 11.5, CZ - 6.5, Math.PI / 2, true], [ROAD_X + 11.5, CZ + 6.5, -Math.PI / 2, false]];
    for (const [x, z, yaw, main] of defs) {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('police', false, () => 0.31));
      m.object.position.set(x, 0, z); m.object.rotation.y = yaw;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.cops.push({ model: m, x, z, baseYaw: yaw, main });
    }
  }

  private spawnCars() {
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* already gone */ } }
    this.cars.length = 0;
    const kinds = ['sedan', 'taxi'].filter((k) => k in VEHICLE_SPECS);
    if (!kinds.length) return;
    const spots: Array<[number, number, number]> = [[ROAD_X + 7.75, 178, Math.PI], [ROAD_X - 7.75, 232, 0]]; // kerb bays, clear of the lanes
    for (let i = 0; i < spots.length; i++) {
      const v = this.game.spawnVehicle(kinds[i % kinds.length], new THREE.Vector3(spots[i][0], 0.9, spots[i][1]), spots[i][2], i ? 0x2a6fd8 : 0xd8c92a);
      v.input.handbrake = true;
      this.cars.push(v);
    }
  }

  busy() { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, open: this.open, reds: this.reds, greens: this.greens,
      caught: this.caught, watching: this.watching, sees: this.sees, left: this.running ? Math.max(0, Math.round(RUN_LEN - this.elapsed)) : 0,
      cops: this.cops.length, cars: this.cars.length };
  }

  start() {
    if (this.running || this.disposed) return;
    this.running = true; this.cones.visible = true; this.elapsed = 0; this.reds = 0; this.greens = 0; this.caught = 0;
    this.hasPrev = false; this.lightT = 0; this.copT = 0; this.watching = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'traffic-light-surfer', text: 'Surf 4 reds unseen' });
    this.game.hud.toast('LIGHTS SURFER', 'Surf 4 reds while the cop looks away');
    this.setHud('LIGHTS 0/4 reds - watch the cop');
  }

  stop() {
    if (!this.running) return;
    this.running = false; this.cones.visible = false; this.setHud('');
  }

  private isRed(): boolean { return this.lightT < RED_T; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private addHeat(h: number) {
    try { const w = (this.game as any).wanted ?? this.game.wanted; if (w && typeof w.addHeat === 'function') w.addHeat(h); } catch { /* toast only */ }
  }

  private onCross() {
    const red = this.isRed();
    if (!red) {
      this.greens++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'green light' });
      this.game.hud.toast('GREEN', `+${PAY.petty} dollars - safe but small`);
      this.setHud(`LIGHTS ${this.reds}/${NEED} reds - green +${PAY.petty}`);
      return;
    }
    if (this.watching && this.sees) {
      this.caught++;
      this.elapsed = Math.min(RUN_LEN, this.elapsed + 10);
      this.addHeat(15);
      this.game.hud.toast('SPOTTED!', 'Red caught in his gaze - 10s lost, heat up');
      this.setHud(`LIGHTS ${this.reds}/${NEED} reds - SPOTTED!`);
      return;
    }
    this.reds++;
    if (this.reds >= NEED) {
      this.stop();
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'lights surfer gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'traffic-light-surfer' });
      this.game.hud.toast('GIG BANKED', `+${PAY.gig} dollars - 4 reds unseen`);
    } else {
      this.game.hud.toast('RED SURFED!', `${this.reds}/${NEED} unseen - keep him guessing`);
      this.setHud(`LIGHTS ${this.reds}/${NEED} reds - blind seconds pay`);
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - ROAD_X) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const h = this.game.gfx.timeOfDay;
    const wasOpen = this.open;
    this.open = h >= 12 && h < 20;
    if (this.open && !wasOpen) this.spawnCars();
    if (!this.open && wasOpen) { for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } } this.cars.length = 0; }
    if (this.open) this.game.frameBlips.push(this.blip);
    // light cycle always runs so the street looks alive when closed
    this.lightT += d; if (this.lightT >= RED_T + GREEN_T) this.lightT = 0;
    const red = this.isRed();
    this.redMat.emissiveIntensity = red ? 1.4 : 0.15;
    this.greenMat.emissiveIntensity = red ? 0.15 : 1.4;
    // cop gaze cycle: watch the road, then glance at his phone / street
    this.copT += d;
    this.watching = this.copT < WATCH_T;
    if (this.copT >= WATCH_T + BLIND_T) this.copT = 0;
    const main = this.cops[0];
    if (main) {
      const targetYaw = this.watching ? main.baseYaw : main.baseYaw + Math.PI * 0.85;
      main.model.object.rotation.y = targetYaw;
      this.cone.position.set(main.x, 0.08, main.z);
      this.cone.rotation.y = targetYaw;
      this.coneMat.color.setHex(this.watching ? (this.sees ? 0xff4433 : 0xffc833) : 0x66ff99);
    }
    for (const cop of this.cops) if (cam.distanceToSquared(cop.model.object.position) < 120 * 120) cop.model.update(d);
    // gaze check: 5 Hz, only when the player is near a light
    const p = this.game.player.position;
    const nearLight = Math.abs(p.x - ROAD_X) < 26 && Math.abs(p.z - CZ) < 26;
    this.gazeAcc += d;
    if (this.gazeAcc >= 0.2) {
      this.gazeAcc = 0;
      this.sees = false;
      if (this.watching && main && nearLight) {
        const dx = p.x - main.x, dz = p.z - main.z;
        const dist = Math.hypot(dx, dz);
        if (dist < VIEW) {
          const off = Math.atan2(dx, dz) - main.baseYaw;
          if (Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF) this.sees = true;
        }
      }
    }
    if (!this.open || this.game.dead) { if (!this.running) this.setHud(''); return; }
    // offer: works on foot or driving
    const atStall = (p.x - STALL_X) ** 2 + (p.z - CZ) ** 2 < 36;
    if (!this.running && atStall) {
      (this.game as any).interact?.offer({
        id: 'traffic-light-surfer', x: STALL_X, y: 1, z: CZ, r: 6, priority: 3, vehicleOk: true,
        label: `Start LIGHTS SURFER - 4 reds for ${PAY.gig} dollars`,
        act: () => this.start(),
      });
    }
    if (!this.running) { this.setHud(''); return; }
    this.elapsed += d;
    const left = RUN_LEN - this.elapsed;
    if (left <= 0) {
      this.stop();
      this.game.bus.emit('mission', { kind: 'fail', id: 'traffic-light-surfer' });
      this.game.hud.toast('TIME UP', `${this.reds}/${NEED} reds surfaced`);
      return;
    }
    this.setHud(`LIGHTS ${this.reds}/${NEED} reds - ${Math.ceil(left)}s - ${this.watching ? 'COP WATCHING' : 'COP BLIND'} - ${red ? 'RED' : 'GREEN'}`);
    // crossing detection: player vehicle (or body on foot) crosses the z=CZ line in the road band
    const v = this.game.player.vehicle;
    const pos = v ? v.position : p;
    const spd = v ? v.speedKmh : 0;
    if (this.hasPrev && Math.abs(pos.x - ROAD_X) < 6 && spd > 4 && ((this.prevZ < CZ && pos.z >= CZ) || (this.prevZ > CZ && pos.z <= CZ))) this.onCross();
    this.prevZ = pos.z; this.prevX = pos.x; this.hasPrev = true;
  }

  dispose() {
    this.disposed = true;
    this.stop();
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
    this.cars.length = 0;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.ring?.remove();
    this.cones?.dispose();
    this.hud?.remove();
    delete (this.game as any).trafficLightSurfer;
  }
}
