import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

// The fun is: the gauge is the burst - a jet only pays while the pressure gauge sits in the green, so you fire on
// the gauge, not on a timer. One merged steel burst front (pipe run + pressure gauge), one needle, one jet lamp.
// CX -316, CZ -16: pavement east of street x = -328 (12 m off the line), ground y 0, Downtown glass / steel / amber.
const CX = -316, CZ = -16;
const NEAR = 300;
const BURST_LEN = 120;
const NEED = 6; // clean (green) shots that bank PAY.job
const GREEN_LO = 0.55, GREEN_HI = 0.85; // pressure in [0,1]; above GREEN_HI is red

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);
const _dir = new THREE.Vector3();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class DowntownWestWaterMain implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private heroGeo: THREE.BufferGeometry | null = null;
  private needle!: THREE.Mesh;
  private jet!: THREE.Mesh;
  private jetMat = mats.uniqueBasic({ color: 0x6ec8ff, transparent: true, opacity: 0.75, depthWrite: false });
  private lampMat = mats.unique({ color: 0x332200, emissive: 0xffb02e, emissiveIntensity: 0.3, roughness: 0.4 });
  private lamp!: THREE.Mesh;
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private ped: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35c8ff', size: 9, job: true };
  private disposed = false;
  private active = false;
  private remain = 0;
  private elapsed = 0;
  private pressure = 0.3;
  private clean = 0;
  private jetT = 0;
  private lampPulse = 0;

  constructor(private game: Game) {
    (game as any).downtownWestWaterMain = this;
    this.group.name = 'downtown-west-water-main';
    this.game.gfx.scene.add(this.group);

    props.add(this.group, 'neon', { x: -313, y: 4.2, z: -22, rotY: Math.PI / 2, text: 'WATER', color: 0x35c8ff });
    props.add(this.group, 'lamp', { x: -313.5, z: -11 });
    props.add(this.group, 'floodlight', { x: -315, z: -23, rotY: Math.PI / 2 });
    props.add(this.group, 'cones', { x: -313.5, z: -24.5, rotY: Math.PI / 2, color: 0xff7a1a });
    props.add(this.group, 'barrier', { x: -314.5, z: -9.5, rotY: Math.PI / 2 });
    props.add(this.group, 'crates', { x: -313, z: -10.5, color: 0xb87333 });

    this.buildHero();
    this.ring = inst.add('ring', { x: CX + 1.5, y: 0.05, z: CZ, scale: 2.5, color: 0xffb02e, owner: this.group });

    this.jet = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.42, 1, 10, 1, true), this.jetMat);
    this.jet.visible = false;
    this.jet.castShadow = false;
    this.group.add(this.jet);

    this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(-321.5, 0.9, -24), Math.PI / 2, 0x8a5a3a);
    this.car.input.handbrake = true;

    this.ped = new CharacterModel(MODELS.man);
    this.ped.applyLook(randomLook('worker', false, () => 0.37));
    this.ped.object.position.set(-314.5, 0, -20);
    this.ped.object.rotation.y = Math.PI * 0.25;
    this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
    this.group.add(this.ped.object);

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fdcff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
  }

  // One merged mesh: plinth, slanted steel burst front, pipe run along z, riser, gauge body + face + zone wedges,
  // burst nozzle and amber trim. Materials: just this one vertex-coloured steel material.
  private buildHero() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number) => { parts.push(tint(g.toNonIndexed(), hex)); };
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
      g.translate(x, y, z); return g;
    };
    push(box(3.2, 0.35, 5.4, CX, 0.18, CZ), 0x565b60); // plinth
    push(box(1.4, 2.6, 5.0, CX - 0.7, 1.3, CZ), 0x707a82); // burst front block
    push(box(0.5, 2.4, 4.4, CX + 0.15, 1.2, CZ, 0, 0, 0.14), 0x8fa4ae); // slanted steel face
    push(box(0.18, 0.22, 4.4, CX + 0.45, 2.28, CZ, 0, 0, 0.14), 0xffb02e); // amber trim strip
    const pipe = new THREE.CylinderGeometry(0.3, 0.3, 4.6, 10).rotateX(Math.PI / 2).translate(CX, 0.55, CZ); push(pipe, 0x7a8a94);
    push(new THREE.CylinderGeometry(0.44, 0.44, 0.24, 10).rotateX(Math.PI / 2).translate(CX, 0.55, CZ - 2.3), 0x54626c);
    push(new THREE.CylinderGeometry(0.44, 0.44, 0.24, 10).rotateX(Math.PI / 2).translate(CX, 0.55, CZ + 2.3), 0x54626c);
    const riser = new THREE.CylinderGeometry(0.26, 0.26, 1.6, 10).translate(CX + 0.5, 1.3, CZ); push(riser, 0x9fb2bc);
    const broken = new THREE.CylinderGeometry(0.2, 0.24, 1.5, 10).rotateZ(-0.95).translate(CX + 1.15, 1.75, CZ + 0.6); push(broken, 0xa83a2e);
    // gauge: body + face facing +x (east, toward the show spot), red / amber / green zones on the dial
    const body = new THREE.CylinderGeometry(0.52, 0.52, 0.28, 18).rotateZ(Math.PI / 2).translate(CX + 0.85, 2.05, CZ); push(body, 0x39434b);
    const face = new THREE.CylinderGeometry(0.44, 0.44, 0.06, 18).rotateZ(Math.PI / 2).translate(CX + 1.0, 2.05, CZ); push(face, 0xf2e8c8);
    for (let i = 0; i < 3; i++) { // zone wedges: low amber, green, red
      const a = -1.15 + i * 1.15;
      push(box(0.04, 0.34, 0.1, CX + 1.04, 2.05 + Math.sin(a) * 0.3, CZ + Math.cos(a) * 0.3, a, 0, 0), i === 0 ? 0xffb02e : i === 1 ? 0x3cdc5a : 0xd83a2a);
    }
    const valve = new THREE.TorusGeometry(0.3, 0.06, 8, 14).translate(CX + 0.5, 2.45, CZ); push(valve, 0xc23a2a);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.heroGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.65 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);

    this.needle = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.36, 0.07), mats.basic({ color: 0x201510 }));
    this.needle.position.set(CX + 1.06, 2.05, CZ);
    this.needle.geometry.translate(0, 0.16, 0); // pivot at the hub, needle points +y
    this.needle.castShadow = false;
    this.group.add(this.needle);

    this.lamp = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), this.lampMat);
    this.lamp.position.set(CX + 1.06, 2.62, CZ);
    this.group.add(this.lamp);
  }

  busy() { return this.active; }

  start() {
    if (this.disposed || this.active) return;
    this.active = true;
    this.remain = BURST_LEN;
    this.elapsed = 0;
    this.clean = 0;
    this.jetT = 0;
    this.game.hud.toast('GREEN BURST!', `Fire only while the gauge is green - ${NEED} clean shots pay`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.end(); }

  private end() {
    if (!this.active) return;
    this.active = false;
    this.jetT = 0;
    this.jet.visible = false;
    this.setHud('');
  }

  private zone(): 'low' | 'green' | 'red' {
    return this.pressure >= GREEN_HI ? 'red' : this.pressure >= GREEN_LO ? 'green' : 'low';
  }

  private fire() {
    if (!this.active) return;
    const z = this.zone();
    this.jetT = z === 'green' ? 0.7 : 0.35;
    this.lampPulse = 1;
    if (z === 'green') {
      this.clean++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'downtown west water main green burst' });
      this.game.hud.toast(`GREEN BURST ${this.clean}/${NEED}`, `+${PAY.petty} dollars`);
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.clean >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'downtown west water main clean burst' });
        this.game.hud.toast('BURST BANKED!', `${NEED} clean shots - +${PAY.job} dollars`);
        this.end();
      }
    } else if (z === 'red') {
      this.remain = Math.max(0, this.remain - 10);
      this.game.wanted.addHeat(50);
      this.game.hud.toast('RED GAUGE!', '-10 seconds and the cops notice');
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.remain <= 0) this.end();
    } else {
      this.game.hud.toast('GAUGE TOO LOW', 'Wait for the green');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;

    const raining = (this.game as any).weather?.raining === true;
    if (this.active) {
      this.elapsed += d;
      this.remain -= d;
      if (this.remain <= 0) { this.end(); return; }
      // Climb from low into the green in ~18 s (rain pushes it faster), then swing through green / red.
      const climb = Math.min(1, this.elapsed / (raining ? 12 : 18));
      this.pressure = Math.max(0, Math.min(1, 0.35 + 0.3 * climb + 0.28 * Math.sin(this.elapsed * 0.55)));
    } else {
      this.pressure = 0.42 + 0.08 * Math.sin(this.game.time * 0.4); // idle needle drift
    }
    this.needle.rotation.x = (this.pressure - 0.5) * 4.4; // -2.2 .. +2.2 rad in the y-z plane

    this.lampPulse = Math.max(0, this.lampPulse - d * 2.2);
    const inGreen = this.zone() === 'green';
    this.lampMat.emissiveIntensity = 0.3 + this.lampPulse * 2.5 + (this.active && inGreen ? 0.7 + Math.sin(this.game.time * 8) * 0.4 : 0);
    this.jetMat.opacity = this.active && inGreen ? 0.65 + Math.sin(this.game.time * 8) * 0.15 : 0.55;

    if (this.jetT > 0) {
      this.jetT -= d;
      const len = 7 + Math.sin(this.game.time * 18) * 0.4;
      _dir.set(1, 0.35, 0).normalize();
      _q.setFromUnitVectors(_up, _dir);
      this.jet.position.set(CX + 1.4 + _dir.x * len * 0.5, 1.7 + _dir.y * len * 0.5, CZ + _dir.z * len * 0.5);
      this.jet.quaternion.copy(_q);
      this.jet.scale.set(1, len, 1);
      this.jet.visible = true;
    } else this.jet.visible = false;

    if (this.ped && dx * dx + dz * dz < 120 * 120) this.ped.update(d);
    if (this.active) this.game.frameBlips.push(this.blip);

    const p = this.game.player.position;
    const pNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64;
    if (!this.active) {
      if (pNear && !this.game.dead && !this.game.player.vehicle) {
        (this.game as any).interact?.offer({
          id: 'downtown-west-water-main-start', x: CX + 1.5, y: 1, z: CZ, r: 4, priority: 4,
          label: `Start Green Burst - ${NEED} clean shots pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.setHud('Start a Green Burst - fire only in the green');
      } else this.setHud('');
      return;
    }
    const z = this.zone();
    this.setHud(pNear ? `${z === 'green' ? 'GAUGE GREEN - FIRE!' : z === 'red' ? 'GAUGE RED - WAIT' : 'GAUGE LOW - WAIT'}  ${this.clean}/${NEED} - ${Math.ceil(this.remain)}s` : '');
    if (pNear && !this.game.dead && !this.game.player.vehicle) {
      (this.game as any).interact?.offer({
        id: 'downtown-west-water-main-fire', x: CX + 1.5, y: 1, z: CZ, r: 4, priority: 5,
        label: z === 'green' ? `FIRE - gauge green - +${PAY.petty} dollars` : z === 'red' ? 'FIRE - gauge RED (costs 10s)' : 'FIRE - gauge too low',
        act: () => this.fire(),
      });
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, pressure: Number(this.pressure.toFixed(2)), zone: this.zone(), clean: this.clean, remain: Math.max(0, Math.ceil(this.remain)) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.heroGeo?.dispose();
    if (this.needle) this.needle.geometry.dispose();
    if (this.jet) this.jet.geometry.dispose();
    if (this.lamp) this.lamp.geometry.dispose();
    this.jetMat.dispose();
    this.lampMat.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).downtownWestWaterMain;
  }
}
