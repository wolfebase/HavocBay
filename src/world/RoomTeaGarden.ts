/**
 * S3429 — Tea Garden, Palm Flats: the steam picks the pour.
 * Stucco front at (430, -522) facing +z, coral tea arch, lettered TEA neon.
 * The kettle steams on its own rise and fall: start a 120-second service for
 * PAY.petty at the kettle, then pour 6 cups only while the steam is up.
 * A flat pour costs 10 s off the service; 6 clean pours pay PAY.job.
 * At rest: the front, one ring, one parked car at the kerb.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = 430, CZ = -522;
const FRONT_Z = CZ + 6;            // stucco wall face
const KX = CX, KZ = CZ + 7.2;      // kettle on the counter, in front of the wall
const NEAR = 300;
const SERVICE_S = 120, GOAL = 6, POUR_COST_S = 10, CYCLE = 8;

function box(w: number, h: number, d: number, x: number, y: number, z: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return g;
}

export class RoomTeaGarden implements System {
  static anchor = { x: CX, z: CZ, r: 32 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private glow = mats.unique({ color: 0x9ff3e8, emissive: 0x2fd8c8, emissiveIntensity: 0.8, roughness: 0.4, transparent: true, opacity: 0.85 });
  private puffs: THREE.Mesh[] = [];
  private puffGeo = new THREE.SphereGeometry(0.32, 8, 6);
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement;
  private lastHud = '';
  private lastGlow = -1;
  private lastRing = -1;
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8c8', size: 8 };
  private disposed = false;
  private running = false;
  private left = 0;
  private cups = 0;
  private steamLevel = 0;
  private steamUp = false;

  constructor(private game: Game) {
    (game as any).teagarden = this;
    this.group.name = 'tea-garden';
    this.game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8f4e8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.build();
    this.ring = inst.add('ring', { x: KX, y: 0.06, z: KZ, scale: 2.4, color: 0x2fd8c8, owner: this.group });
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX - 2, 0.9, CZ + 20.2), Math.PI / 2, 0x2a9a8f);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return null;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
    return mesh;
  }

  private build() {
    const stucco = mats.std({ color: 0xe8d5ae, roughness: 0.9 });   // Palm Flats sand stucco
    const coral = mats.std({ color: 0xff6a5a, roughness: 0.55 });   // coral tea arch
    const turq = mats.std({ color: 0x1f8f86, roughness: 0.45, metalness: 0.25 }); // turquoise counter / kettle
    this.merged([
      box(16, 3.6, 0.35, CX, 1.8, FRONT_Z),
      box(16.5, 0.5, 0.55, CX, 3.85, FRONT_Z),
      box(17, 0.18, 1.3, CX, 0.09, FRONT_Z + 0.45),
      box(0.55, 3.6, 0.45, CX - 7.6, 1.8, FRONT_Z + 0.08),
      box(0.55, 3.6, 0.45, CX + 7.6, 1.8, FRONT_Z + 0.08),
      box(2.2, 1.1, 0.12, CX, 2.45, FRONT_Z + 0.22),
    ], stucco);
    const archParts: THREE.BufferGeometry[] = [
      new THREE.CylinderGeometry(0.18, 0.22, 1.0, 10).toNonIndexed().translate(CX - 2.8, 0.5, FRONT_Z + 0.5),
      new THREE.CylinderGeometry(0.18, 0.22, 1.0, 10).toNonIndexed().translate(CX + 2.8, 0.5, FRONT_Z + 0.5),
      new THREE.TorusGeometry(2.8, 0.22, 8, 24, Math.PI).toNonIndexed().translate(CX, 0.8, FRONT_Z + 0.5),
      box(6.4, 0.22, 0.3, CX, 0.22, FRONT_Z + 0.5),
    ];
    this.merged(archParts, coral);
    const counter: THREE.BufferGeometry[] = [
      box(5.2, 1.05, 0.9, KX, 0.52, KZ),
      box(5.6, 0.08, 1.05, KX, 1.09, KZ),
      box(0.5, 1.05, 0.9, KX - 2.9, 0.52, KZ),
      box(0.5, 1.05, 0.9, KX + 2.9, 0.52, KZ),
    ];
    for (let i = 0; i < 6; i++) counter.push(new THREE.CylinderGeometry(0.09, 0.11, 0.13, 10).toNonIndexed().translate(KX - 2 + i * 0.8, 1.19, KZ));
    counter.push(new THREE.CylinderGeometry(0.28, 0.32, 0.5, 14).toNonIndexed().translate(KX, 1.38, KZ));
    counter.push(box(0.08, 0.3, 0.3, KX + 0.36, 1.45, KZ, 0.5));
    counter.push(new THREE.SphereGeometry(0.12, 8, 6).toNonIndexed().translate(KX, 1.66, KZ));
    this.merged(counter, turq);
    // one unique emissive material: arch crown bulb, post orbs and the steam puffs
    for (const [x, y] of [[CX, 3.42], [CX - 2.8, 1.12], [CX + 2.8, 1.12]] as [number, number][]) {
      const bulb = new THREE.Mesh(this.puffGeo, this.glow);
      bulb.scale.setScalar(x === CX ? 0.55 : 0.38);
      bulb.position.set(x, y, FRONT_Z + 0.5);
      bulb.castShadow = false;
      this.group.add(bulb);
      this.puffs.push(bulb); // first three entries are the lamps, not steam
    }
    const puffStart = this.puffs.length;
    for (let i = 0; i < 6; i++) {
      const puff = new THREE.Mesh(this.puffGeo, this.glow);
      puff.position.set(KX, 1.8, KZ);
      puff.visible = false;
      this.group.add(puff);
      this.puffs.push(puff);
    }
    this.puffStart = puffStart;
    // six PropKit props, kept off the driving lanes
    props.add(this.group, 'neon', { x: CX, y: 2.45, z: FRONT_Z + 0.32, text: 'TEA', color: 0x2fd8c8 });
    props.add(this.group, 'lamp', { x: CX - 6.5, z: FRONT_Z + 1, color: 0xffd98a });
    props.add(this.group, 'desk', { x: CX + 6.5, z: FRONT_Z + 2.5, rotY: -0.3, text: 'POUR HERE', color: 0x1f8f86 });
    props.add(this.group, 'stall', { x: CX - 6.5, z: FRONT_Z + 2.5, rotY: 0.2, text: 'TEA CUPS', color: 0xff6a5a });
    props.add(this.group, 'floodlight', { x: CX + 6.5, z: FRONT_Z + 1, color: 0x2fd8c8 });
    props.add(this.group, 'bench', { x: CX - 6.5, z: FRONT_Z + 4.5, rotY: 0.1, color: 0x1f8f86 });
  }
  private puffStart = 0;

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private steamAt(t: number): number {
    const p = t % CYCLE;
    if (p < 2) { const q = p / 2; return q * q * (3 - 2 * q); }
    if (p < 4.5) return 1;
    if (p < 6.5) { const q = (p - 4.5) / 2; return 1 - q * q * (3 - 2 * q); }
    return 0;
  }

  private startService() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'tea garden service')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start a service`);
      return;
    }
    this.running = true; this.left = SERVICE_S; this.cups = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'tea-garden-pour', text: 'Pour 6 cups while the steam is up' });
    this.game.hud.toast('STEAM POUR', `${SERVICE_S} seconds - pour only while the steam is up`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
  }

  private pour() {
    if (!this.running) return;
    if (!this.steamUp) {
      this.game.hud.toast('STEAM DOWN', 'Wait for the rise - do not pour yet');
      return;
    }
    this.cups++;
    this.left -= POUR_COST_S;
    this.game.shake += 0.003;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(KX, 1.5, KZ) });
    if (this.cups >= GOAL) {
      this.running = false;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'tea garden service' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'tea-garden-pour' });
      this.game.hud.toast('SERVICE BANKED', `6 clean pours - +${PAY.job} dollars`);
    } else {
      this.game.hud.toast(`CUP ${this.cups}/${GOAL}`, `Steam hot - ${Math.max(0, Math.ceil(this.left))} s left`);
    }
    this.setHud('');
  }

  private endService(why: string) {
    if (!this.running) return;
    this.running = false;
    this.game.bus.emit('mission', { kind: 'fail', id: 'tea-garden-pour' });
    this.game.hud.toast('SERVICE OVER', why);
    this.setHud('');
  }

  update(dt: number) {
    const p = this.game.player.position;
    const dx = p.x - CX, dz = p.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    if (dx * dx + dz * dz < 150 * 150) this.game.frameBlips.push(this.blip);
    const t = this.game.time;
    this.steamLevel = this.steamAt(t);
    this.steamUp = this.steamLevel > 0.65;
    const glowV = 0.5 + this.steamLevel * 1.7 + this.game.gfx.night * 0.7;
    if (Math.abs(glowV - this.lastGlow) > 0.05) { this.lastGlow = glowV; this.glow.emissiveIntensity = glowV; }
    const ringV = Math.round((this.steamUp ? 3.0 : 2.3 + Math.sin(t * 2) * 0.3) * 10) / 10;
    if (ringV !== this.lastRing) { this.lastRing = ringV; this.ring.set(KX, 0.06, KZ, ringV); }
    for (let i = this.puffStart; i < this.puffs.length; i++) {
      const puff = this.puffs[i];
      if (this.steamLevel < 0.05) { if (puff.visible) puff.visible = false; continue; }
      const ph = (t * 0.22 + i * 0.17) % 1;
      const h = ph * (1.1 + 2.4 * this.steamLevel);
      puff.visible = true;
      puff.position.set(KX + Math.sin(t * 1.3 + i * 2.1) * 0.12 * h, 1.8 + h, KZ);
      const s = 0.45 + ph * (0.5 + this.steamLevel * 0.5);
      if (puff.scale.x !== s) puff.scale.setScalar(s);
    }
    if (this.running) {
      this.left -= dt;
      if (this.left <= 0) { this.endService(`${this.cups} of ${GOAL} cups - the steam cooled`); }
      else if (this.game.player.vehicle || this.game.dead || Math.hypot(p.x - KX, p.z - KZ) > 12) this.endService('Walked away from the kettle');
      else this.setHud(`STEAM POUR ${this.cups}/${GOAL} - ${Math.ceil(this.left)}s${this.steamUp ? ' - STEAM UP, POUR' : ''}`);
    } else this.setHud('');
    if (this.game.player.vehicle || this.game.dead || Math.hypot(p.x - KX, p.z - KZ) > 6) return;
    (this.game as any).interact?.offer({
      id: 'tea-garden-kettle', x: KX, y: 1.2, z: KZ, r: 5, priority: 3,
      label: this.running
        ? (this.steamUp ? `Pour cup ${this.cups + 1}/${GOAL} - steam up` : `Pour cup ${this.cups + 1}/${GOAL} - wait for steam`)
        : `Steam Pour - ${PAY.petty} dollars`,
      act: () => (this.running ? this.pour() : this.startService()),
    });
  }

  busy() { return this.running; }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.hud?.remove();
    this.ring.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.puffGeo.dispose();
    this.glow.dispose();
    delete (this.game as any).teagarden;
  }
}
