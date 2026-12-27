import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

// The shadow is the finish: a seaplane only wins while its shadow still sits
// on the lagoon, so you race the shadow and never the plane. The plane flies
// east-west over a turquoise lagoon strip south of the pavement; its ground
// shadow lags 5 m behind it, and only banks taken while that shadow is inside
// the 18 m lagoon zone count. Six clean banks bank PAY.gig and clear 25 heat.
const CX = 451, CZ = -94.5;
const NEAR = 300;
const LAG_Z = CZ - 7;            // lagoon flight line
const LAG_HALF = 9;              // lagoon zone: |shadowX - CX| <= 9
const DURATION = 180;
const NEED = 6;
const RANGE = 22;                // plane travel: CX - RANGE .. CX + RANGE
const SPEED = 6.5;               // m/s: the shadow crosses the lagoon in ~3 s
const SHADOW_DX = -5;            // sun throws the shadow west of the plane
const SHADOW_DZ = 2.5;
const CORAL = 0xff6b5e, TURQ = 0x2fd8c7, SAND = 0xe8d5a8, WHITE = 0xf2ede2, WOOD = 0x8a6a4a, STEEL = 0x9aa3ab;

function paint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = geo.attributes.position.count;
  const c = new Float32Array(n * 3);
  const col = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { c[i * 3] = col.r; c[i * 3 + 1] = col.g; c[i * 3 + 2] = col.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return geo;
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  return paint(g, hex);
}
function cyl(r: number, h: number, x: number, y: number, z: number, hex: number, seg = 10): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r, r, h, seg).toNonIndexed();
  g.translate(x, y, z);
  return paint(g, hex);
}
function cylZ(r: number, h: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r, r, h, 10).toNonIndexed();
  g.rotateX(Math.PI / 2);
  g.translate(x, y, z);
  return paint(g, hex);
}
function merged(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  return geo;
}

export class PalmLagoonSeaplaneRace implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8c7', size: 8, job: true };
  private ring: InstHandle;
  private shadow: InstHandle;
  private lampMat: THREE.MeshStandardMaterial;
  private lampGlow!: THREE.Mesh;
  private plane!: THREE.Mesh;
  private ped: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private live = false;
  private elapsed = 0;
  private banks = 0;
  private planeX = CX - 16;
  private dir = 1;
  private shadowX = CX - 16;
  private shadowZ = LAG_Z;
  private onLagoon = false;
  private wasOnLagoon = false;
  private shadowAcc = 0;
  private lastSec = -1;

  constructor(private game: Game) {
    (game as any).palmLagoonSeaplaneRace = this;
    this.group.name = 'palm-lagoon-seaplane-race';
    game.gfx.scene.add(this.group);
    this.lampMat = mats.unique({ color: 0xffe9b0, emissive: TURQ, emissiveIntensity: 0.7, roughness: 0.4 });
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.07, z: LAG_Z, scale: LAG_HALF, color: TURQ, owner: this.group, visible: false });
    this.shadow = inst.add('shadow', { x: this.planeX, y: 0.08, z: LAG_Z, sx: 2.4, sz: 1.4, color: 0x24404a, owner: this.group });
    const ped = new CharacterModel(MODELS.man);
    ped.applyLook(randomLook('worker', false, () => 0.31));
    ped.object.position.set(CX - 3, 0, CZ + 2);
    ped.object.rotation.y = Math.PI;
    ped.whenReady.then(() => ped.play('idle', 0)).catch(() => {});
    this.group.add(ped.object);
    this.ped = ped;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 8, 0.9, -88.5), Math.PI / 2, TURQ);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private build() {
    const shared = mats.std({ vertexColors: true, roughness: 0.75 });
    // Lagoon deck: turquoise water strip with sand banks, south of the pavement.
    const deck: THREE.BufferGeometry[] = [
      box(40, 0.12, 9, CX, 0.06, LAG_Z, TURQ),
      box(40, 0.2, 0.6, CX, 0.1, LAG_Z - 4.5, SAND),
      box(40, 0.2, 0.6, CX, 0.1, LAG_Z + 4.5, SAND),
      box(0.6, 0.2, 9, CX - 20, 0.1, LAG_Z, CORAL),
      box(0.6, 0.2, 9, CX + 20, 0.1, LAG_Z, CORAL),
    ];
    for (let i = -2; i <= 2; i++) deck.push(cyl(0.06, 0.35, CX + i * 8, 0.28, LAG_Z - 4.1, WHITE));
    const deckGeo = merged(deck);
    if (deckGeo) {
      this.myGeos.push(deckGeo);
      const m = new THREE.Mesh(deckGeo, shared);
      m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
    }
    // Race rail: one merged mesh - posts, top rail and coral end gates on the pavement.
    const rail: THREE.BufferGeometry[] = [];
    for (let i = 0; i <= 8; i++) {
      const x = CX - 20 + i * 5;
      rail.push(box(0.28, 1.1, 0.28, x, 0.55, CZ + 2, i % 2 ? TURQ : SAND));
      rail.push(box(0.5, 0.22, 0.5, x, 1.05, CZ + 2, i % 2 ? TURQ : SAND));
    }
    rail.push(box(42, 0.18, 0.18, CX, 1.16, CZ + 2, CORAL));
    rail.push(box(42, 0.1, 0.1, CX, 0.55, CZ + 2, WHITE));
    rail.push(cylZ(0.09, 1.2, CX - 20, 1.9, CZ + 2, CORAL));
    rail.push(cylZ(0.09, 1.2, CX + 20, 1.9, CZ + 2, CORAL));
    rail.push(box(0.7, 0.5, 0.7, CX - 20, 0.25, CZ + 2, WOOD));
    rail.push(box(0.7, 0.5, 0.7, CX + 20, 0.25, CZ + 2, WOOD));
    const railGeo = merged(rail);
    if (railGeo) {
      this.myGeos.push(railGeo);
      const m = new THREE.Mesh(railGeo, shared);
      m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
    }
    // Seaplane: one merged mesh, built facing +z (yaw PI/2 flies east).
    const p: THREE.BufferGeometry[] = [
      box(1.1, 0.9, 5.2, 0, 0.55, 0, WHITE),          // hull
      box(1.25, 0.35, 1.4, 0, 0.95, -1.4, CORAL),    // nose
      box(0.7, 0.5, 1.1, 0, 1.25, -0.6, TURQ),       // canopy
      box(6.4, 0.16, 1.1, 0, 1.35, 0.4, SAND),       // main wing
      box(2.6, 0.12, 0.9, 0, 1.1, 2.4, SAND),        // tailplane
      box(0.14, 0.9, 0.8, 0, 1.55, 2.4, CORAL),      // fin
      box(0.3, 0.5, 2.6, -0.55, 0.15, 0, STEEL),     // floats
      box(0.3, 0.5, 2.6, 0.55, 0.15, 0, STEEL),
      box(0.2, 0.35, 0.4, 0, 0.75, -2.7, STEEL),     // prop hub
    ];
    const planeGeo = merged(p);
    if (planeGeo) {
      this.myGeos.push(planeGeo);
      this.plane = new THREE.Mesh(planeGeo, shared);
      this.plane.castShadow = false;
      this.plane.position.set(this.planeX, 0.7, LAG_Z);
      this.group.add(this.plane);
    }
    // Race lamp: pole in the rail mesh family, one unique emissive globe.
    this.lampGlow = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 8), this.lampMat);
    this.myGeos.push(this.lampGlow.geometry);
    this.lampGlow.position.set(CX - 4.4, 3.7, CZ + 2);
    this.lampGlow.castShadow = false;
    this.group.add(this.lampGlow);
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ + 2.4, rotY: Math.PI, text: 'RACE', color: TURQ });
    props.add(this.group, 'lamp', { x: CX + 4.6, z: CZ + 2.4 });
    props.add(this.group, 'floodlight', { x: CX - 4.4, z: CZ + 2.4, rotY: Math.PI, color: CORAL });
    props.add(this.group, 'cones', { x: CX + 6, z: CZ + 3.6, rotY: Math.PI / 2, color: CORAL });
  }

  start() {
    if (this.disposed || this.live) return;
    this.live = true;
    this.elapsed = 0;
    this.banks = 0;
    this.planeX = CX - RANGE;
    this.dir = 1;
    this.shadowAcc = 1; // check the shadow on the first tick
    this.lastSec = -1;
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-lagoon-seaplane-race', text: 'Bank only while the shadow is on the lagoon' });
    this.game.hud.toast('SEAPLANE RACE', `Bank ${NEED} times on the shadow - ${DURATION} seconds`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 2, CZ) });
  }

  stop() { this.end(false); }

  private end(ok: boolean) {
    if (!this.live) return;
    this.live = false;
    this.planeX = CX - 16;
    this.ring.setVisible(false);
    this.lampMat.emissiveIntensity = 0.7;
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'palm lagoon seaplane race' });
      this.game.hud.toast('RACE BANKED!', `+${PAY.gig} dollars - heat cleared`);
      try { this.game.wanted.addHeat(-25); } catch { /* wanted optional */ }
      this.game.bus.emit('mission', { kind: 'pass', id: 'palm-lagoon-seaplane-race' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 2, CZ) });
    } else {
      this.game.hud.toast('RACE OVER', `${NEED} clean shadow banks needed`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'palm-lagoon-seaplane-race' });
    }
  }

  private bank() {
    if (!this.live) return;
    if (this.onLagoon) {
      this.banks++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'shadow bank' });
      this.game.hud.toast('CLEAN BANK', `${this.banks}/${NEED} on the shadow - +${PAY.petty} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 2, CZ) });
      if (this.banks >= NEED) this.end(true);
    } else {
      this.elapsed += 10;
      this.game.hud.toast('SHADOW OFF', 'Lost 10 seconds - wait for the shadow');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 2, CZ) });
      if (this.elapsed >= DURATION) this.end(false);
    }
  }

  busy(): boolean { return this.live; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    if (this.live) {
      this.elapsed += d;
      this.planeX += this.dir * SPEED * d;
      if (this.planeX > CX + RANGE) { this.planeX = CX + RANGE; this.dir = -1; }
      else if (this.planeX < CX - RANGE) { this.planeX = CX - RANGE; this.dir = 1; }
      // Shadow check at 10 Hz only while live.
      this.shadowAcc += d;
      if (this.shadowAcc >= 0.1) {
        this.shadowAcc = 0;
        this.shadowX = this.planeX + SHADOW_DX;
        this.shadowZ = LAG_Z + SHADOW_DZ;
        this.onLagoon = Math.abs(this.shadowX - CX) <= LAG_HALF && this.shadowZ >= LAG_Z - 4.5 && this.shadowZ <= LAG_Z + 4.5;
        if (this.onLagoon !== this.wasOnLagoon) {
          this.wasOnLagoon = this.onLagoon;
          this.shadow.setColor(this.onLagoon ? 0x1d5c4a : 0x5a3a34);
          this.lampMat.emissiveIntensity = this.onLagoon ? 2.4 : 0.35;
        }
      }
      this.plane.position.set(this.planeX, 9 + Math.sin(this.elapsed * 2.2) * 0.25, LAG_Z);
      this.plane.rotation.set(0, this.dir > 0 ? Math.PI / 2 : -Math.PI / 2, -this.dir * 0.14);
      this.shadow.set(this.shadowX, 0.08, this.shadowZ, 2.2);
      this.ring.setVisible(true);
      if (this.elapsed >= DURATION) this.end(false);
      if (this.live) {
        const sec = Math.ceil(DURATION - this.elapsed);
        if (sec !== this.lastSec) {
          this.lastSec = sec;
          this.setHud(`SEAPLANE ${this.banks}/${NEED} - ${sec}s - ${this.onLagoon ? 'SHADOW ON: BANK NOW' : 'shadow off - wait'}`);
        }
        this.game.frameBlips.push(this.blip);
        const p = this.game.player.position;
        if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
          (this.game as any).interact?.offer({
            id: 'palm-lagoon-bank', x: CX, y: 1, z: CZ, r: 8, priority: 3,
            label: this.onLagoon ? 'Bank on the shadow!' : 'Shadow off the lagoon - wait',
            act: () => this.bank(),
          });
        }
      }
    } else {
      this.onLagoon = false; this.wasOnLagoon = false;
      this.plane.position.set(this.planeX, 0.7, LAG_Z);
      this.plane.rotation.set(0, Math.PI / 2, 0);
      this.shadow.set(this.planeX, 0.08, LAG_Z, 2.2);
      this.setHud('');
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'palm-lagoon-start', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: `Start the shadow race - ${NEED} banks, ${PAY.petty} each`,
          act: () => this.start(),
        });
      }
    }
    if (dx * dx + dz * dz < 120 * 120) this.ped?.update(d);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, banks: this.banks, onLagoon: this.onLagoon, shadowX: Math.round(this.shadowX), elapsed: Math.round(this.elapsed) };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    this.ring.remove();
    this.shadow.remove();
    this.hud?.remove();
    delete (this.game as any).palmLagoonSeaplaneRace;
  }
}
