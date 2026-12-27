import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -430, CZ = 1858;
const NEAR = 300;
const ROUND_T = 120, NEED = 6, COCK_T = 1.4, HIT_Z = 2.6;
const ELEV = 0.733, SPEED = 16;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _zAxis = new THREE.Vector3(0, 0, 1);

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  _c.setHex(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

export class IslaCoconutCatapult implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private frontRing: InstHandle | null = null;
  private targetRing: InstHandle | null = null;
  private disposed = false;
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private armBatch: InstBatch | null = null;
  private lastArmWritten = -999;
  private shown = true;
  private coconut: THREE.Mesh | null = null;
  private lampGroup = new THREE.Group();
  private lampMat = mats.unique({ color: 0x2a1c08, emissive: 0xff5a2a, emissiveIntensity: 1 });
  private car: Vehicle | null = null;
  private gy = 16;
  private targetX = CX + 26;
  private state: 'idle' | 'cocking' | 'flying' = 'idle';
  private cockT = 0;
  private loaded = false;
  private hits = 0;
  private timeLeft = 0;
  private lampT = 0;
  private lampZ = CZ;
  private lastLampZ = 1e9;
  private inZone = false;
  private armAngle = -0.55;
  private armTarget = -0.55;
  private flight = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };

  constructor(private game: Game) {
    (game as any).islaCoconutCatapult = this;
    this.group.name = 'isla-coconut-catapult';
    this.game.gfx.scene.add(this.group);
    this.liveGroup.name = 'isla-coconut-catapult-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    this.gy = this.safeHeight(CX, CZ);
    this.simulateLanding();
    // At rest: only the COCONUT sign and one ring of at most 3 m, on the west front.
    // Ring centre (-439, 1861) sits 9.5 m from the CANNON ring (-430, 1858), leaving 4.5 m free to walk between them.
    props.add(this.group, 'sign', { x: CX - 13, y: this.gy, z: CZ + 3, text: 'COCONUT', color: 0xffd23f });
    this.frontRing = inst.add('ring', { x: CX - 9, y: this.gy + 0.06, z: CZ + 3, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private safeHeight(x: number, z: number): number {
    try { return this.game.city?.heightAt?.(x, z) ?? 16; } catch { return 16; }
  }

  private simulateLanding() {
    let x = CX, y = this.gy + 2.5;
    let vx = Math.cos(ELEV) * SPEED, vy = Math.sin(ELEV) * SPEED;
    for (let i = 0; i < 240; i++) {
      vy -= 9.8 * 0.05; x += vx * 0.05; y += vy * 0.05;
      if (y <= this.gy + 0.2 && vy < 0) break;
    }
    this.targetX = x;
  }

  private build() {
    const gy = this.gy;
    const wood = mats.std({ vertexColors: true, roughness: 0.85 });
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0x8a6a40) => {
      g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
      g.deleteAttribute('uv'); // PropKit uses vertex colours alone.
      parts.push(tint(g.toNonIndexed(), hex));
    };
    // stone fort front across the parade ground (facing +z, the show camera)
    add(new THREE.BoxGeometry(16, 4.6, 1.1), CX - 2, gy + 2.3, CZ - 8, 0, 0, 0, 0x9a958c);
    add(new THREE.BoxGeometry(16, 0.7, 1.5), CX - 2, gy + 4.9, CZ - 8, 0, 0, 0, 0x7d786f);
    for (let i = 0; i < 6; i++) add(new THREE.BoxGeometry(1.4, 1.1, 1.6), CX - 9.5 + i * 2.9, gy + 5.6, CZ - 8, 0, 0, 0, 0x8f8a80);
    add(new THREE.BoxGeometry(2.4, 3.1, 0.3), CX - 2, gy + 1.55, CZ - 7.4, 0, 0, 0, 0x4a3a26); // gate doors
    add(new THREE.BoxGeometry(2.6, 0.25, 0.4), CX - 2, gy + 3.25, CZ - 7.35, 0, 0, 0, 0xb8863b); // gold gate lintel
    add(new THREE.BoxGeometry(15.4, 0.35, 3.2), CX - 2, gy + 0.18, CZ - 6.2, 0, 0, 0, 0x6f6a60); // apron
    // parade-ground platform under the catapult
    add(new THREE.BoxGeometry(5, 0.3, 4.6), CX, gy + 0.15, CZ, 0, 0, 0, 0xb59a6a);
    // timber catapult frame: sled + two A-frames + crossbeam (one merged mesh)
    add(new THREE.BoxGeometry(3.4, 0.35, 2.4), CX, gy + 0.48, CZ, 0, 0, 0, 0x6b4e2e);
    add(new THREE.BoxGeometry(0.3, 2.2, 0.3), CX - 1.1, gy + 1.55, CZ - 1.0, 0, 0, 0.32, 0x8a6a40);
    add(new THREE.BoxGeometry(0.3, 2.2, 0.3), CX - 1.1, gy + 1.55, CZ + 1.0, 0, 0, 0.32, 0x8a6a40);
    add(new THREE.BoxGeometry(0.3, 2.2, 0.3), CX + 1.1, gy + 1.55, CZ - 1.0, 0, 0, -0.32, 0x9c7a4e);
    add(new THREE.BoxGeometry(0.3, 2.2, 0.3), CX + 1.1, gy + 1.55, CZ + 1.0, 0, 0, -0.32, 0x9c7a4e);
    add(new THREE.BoxGeometry(0.24, 0.24, 2.6), CX, gy + 2.65, CZ, 0, 0, 0, 0x5e4526);
    add(new THREE.BoxGeometry(1.8, 0.18, 0.5), CX - 0.4, gy + 0.9, CZ, 0, 0, 0.4, 0x7a5c36);
    add(new THREE.BoxGeometry(0.5, 0.5, 0.5), CX - 2.2, gy + 0.55, CZ, 0, 0, 0, 0xb8863b); // rust-gold winch drum
    // six PropKit props folded into the same two meshes: lit + metal into the
    // vertex-colour one, glow into one unlit vertex-colour mesh (front sign stays a prop)
    const glowParts: THREE.BufferGeometry[] = [];
    const mergeProp = (kind: Parameters<typeof props.geometry>[0], x: number, y: number, z: number, rotY: number, color?: number) => {
      const b = props.geometry(kind, color);
      for (const src of [b.lit, b.metal]) if (src) {
        const g = src.clone();
        g.applyMatrix4(_m.compose(_p.set(x, y, z), _q.setFromAxisAngle(_up, rotY), _s.set(1, 1, 1)));
        parts.push(g);
      }
      if (b.glow) {
        const g = b.glow.clone();
        g.applyMatrix4(_m.compose(_p.set(x, y, z), _q.setFromAxisAngle(_up, rotY), _s.set(1, 1, 1)));
        glowParts.push(g);
      }
    };
    mergeProp('neon', CX, gy + 4.3, CZ - 7.3, 0, 0xffd23b);
    mergeProp('stall', CX - 9, gy, CZ - 4, 0.4, 0xffd23b);
    mergeProp('desk', CX - 3, gy, CZ - 5.2, 0.15);
    mergeProp('lamp', CX + 3.5, gy, CZ - 6.5, 0);
    mergeProp('floodlight', CX - 11.5, gy, CZ + 2, 0.6);
    mergeProp('cones', CX + 5, gy, CZ - 7, 0, 0xff9f1c);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, wood);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.liveGroup.add(mesh);
    }
    const glowGeo = mergeGeometries(glowParts, false);
    glowParts.forEach((g) => g.dispose());
    if (glowGeo) {
      this.myGeos.push(glowGeo);
      const mesh = new THREE.Mesh(glowGeo, mats.basic({ vertexColors: true }));
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.liveGroup.add(mesh);
    }
    // swinging arm + cup, pivots at the crossbeam: one SharedInst batch
    const ap: THREE.BufferGeometry[] = [];
    const bar = new THREE.BoxGeometry(2.6, 0.22, 0.22).toNonIndexed(); bar.translate(0.9, 0, 0); ap.push(tint(bar, 0xb8863b));
    const cup = new THREE.CylinderGeometry(0.42, 0.32, 0.4, 10).toNonIndexed(); cup.translate(2.15, 0.05, 0); ap.push(tint(cup, 0xd8d0b8));
    const counter = new THREE.BoxGeometry(0.7, 0.7, 0.7).toNonIndexed(); counter.translate(-0.7, -0.25, 0); ap.push(tint(counter, 0xc2552a));
    const beacon = new THREE.SphereGeometry(0.18, 10, 8).toNonIndexed(); beacon.translate(2.4, 0.35, 0); ap.push(tint(beacon, 0xffd23f));
    const armGeo = mergeGeometries(ap, false);
    ap.forEach((g) => g.dispose());
    if (armGeo) {
      if (!inst.hasKind('isla-catapult-arm')) inst.defineKind('isla-catapult-arm', armGeo, wood);
      else armGeo.dispose();
      this.armBatch = inst.batch('isla-catapult-arm', 1, { owner: this.liveGroup });
      _q.setFromAxisAngle(_zAxis, this.armAngle);
      _m.compose(_p.set(CX, gy + 2.65, CZ), _q, _s.set(1, 1, 1));
      this.armBatch.setMatrixAt(0, _m);
      this.lastArmWritten = this.armAngle;
    }
    // the one coconut, in the shared vertex-colour material
    const coconutGeo = tint(new THREE.SphereGeometry(0.32, 12, 10), 0x6b4423);
    this.myGeos.push(coconutGeo);
    this.coconut = new THREE.Mesh(coconutGeo, wood);
    this.coconut.position.set(CX, gy + 2.9, CZ);
    this.coconut.visible = false;
    this.liveGroup.add(this.coconut);
    // moving target lamp: pole in the shared vertex-colour material, head in the unique emissive one
    const poleGeo = tint(new THREE.CylinderGeometry(0.09, 0.12, 2.3, 8).toNonIndexed(), 0x6b5a3a);
    poleGeo.translate(0, 1.15, 0);
    this.myGeos.push(poleGeo);
    const pole = new THREE.Mesh(poleGeo, wood);
    pole.castShadow = false;
    this.lampGroup.add(pole);
    const headGeo = new THREE.SphereGeometry(0.34, 12, 10);
    this.myGeos.push(headGeo);
    const head = new THREE.Mesh(headGeo, this.lampMat);
    head.position.y = 2.45;
    this.lampGroup.add(head);
    this.lampGroup.position.set(this.targetX, gy, CZ);
    this.liveGroup.add(this.lampGroup);
    this.targetRing = inst.add('ring', { x: this.targetX, y: gy + 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.liveGroup });
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
    this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 13, this.gy + 0.9, CZ + 2), Math.PI / 2, 0xd8a02a);
    this.car.input.handbrake = true;
  }

  private dropCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
  }

  busy(): boolean { return this.state !== 'idle'; }

  start() {
    if (this.state !== 'idle') return;
    if (!charge(this.game, PAY.petty, 'coconut catapult range')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.liveGroup.visible = true;
    this.state = 'cocking'; this.cockT = COCK_T; this.loaded = true;
    this.hits = 0; this.timeLeft = ROUND_T; this.lampT = 0; this.lastLampZ = 1e9;
    this.armTarget = -0.95;
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'isla-coconut-catapult', text: 'Load-fire: 6 hits on the moving lamp' });
    this.game.hud.toast('COCONUT LOAD FIRE', `${NEED} hits in ${ROUND_T}s - wait for COCKED`);
  }

  stop() { this.endRound(false, true); }

  private endRound(ok: boolean, quiet = false) {
    if (this.state === 'idle') return;
    this.state = 'idle'; this.loaded = false;
    this.liveGroup.visible = false;
    this.dropCar();
    if (this.coconut) this.coconut.visible = false;
    this.armTarget = -0.55;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'coconut load fire' });
      this.game.hud.toast('RANGE BANKED', `+${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'isla-coconut-catapult' });
    } else if (!quiet) {
      this.game.hud.toast('OUT OF TIME', `${this.hits} of ${NEED} lamps hit`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'isla-coconut-catapult' });
    }
  }

  private slackFire() {
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.cockT = COCK_T; // a slack pull re-cocks the arm from scratch
    this.game.hud.toast('SLACK FIRE', '-10s: wait for COCKED');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
  }

  private fire() {
    this.flight = { x: CX, y: this.gy + 2.9, z: CZ, vx: Math.cos(ELEV) * SPEED, vy: Math.sin(ELEV) * SPEED, vz: 0 };
    this.state = 'flying'; this.loaded = false;
    this.armTarget = ELEV;
    if (this.coconut) this.coconut.visible = true;
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
  }

  private resolveLanding() {
    const hit = Math.abs(this.lampZ - CZ) < HIT_Z;
    this.state = 'cocking'; this.cockT = COCK_T; this.loaded = true;
    this.armTarget = -0.95;
    if (this.coconut) this.coconut.visible = false;
    if (hit) {
      this.hits++;
      this.game.hud.toast('LAMP HIT!', `${this.hits} of ${NEED}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
      if (this.hits >= NEED) this.endRound(true);
    } else {
      this.game.hud.toast('MISSED THE LAMP', 'Fire when the lamp is over the gold ring');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      // far: no work, and hide only if the player and the ride are also past 60 m
      const p = this.game.player?.position;
      const ride = (this.game.player?.vehicle ?? (this.game as any).flying) as { position?: { x: number; z: number } } | undefined;
      const rp = ride?.position ?? p;
      if (!p || ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 3600 && (!rp || (rp.x - CX) ** 2 + (rp.z - CZ) ** 2 > 3600))) {
        if (this.shown) { this.shown = false; this.group.visible = false; }
        this.setHud('');
        return;
      }
    }
    if (!this.shown) { this.shown = true; this.group.visible = true; }
    const d = Math.min(dt, 0.05);
    if (this.busy()) {
      // lamp slides along the landing line; the ring follows it
      this.lampT += d * 0.7;
      this.lampZ = CZ + Math.sin(this.lampT) * 4.2;
      if (Math.abs(this.lampZ - this.lastLampZ) > 0.05) {
        this.lastLampZ = this.lampZ;
        this.lampGroup.position.set(this.targetX, this.gy, this.lampZ);
        this.targetRing?.set(this.targetX, this.gy + 0.06, this.lampZ);
      }
      const cocked = this.state === 'cocking' && this.cockT <= 0;
      const zone = Math.abs(this.lampZ - CZ) < HIT_Z;
      if (zone !== this.inZone) {
        this.inZone = zone;
        this.lampMat.emissive.setHex(zone ? 0xffd23f : 0xff5a2a);
      }
      this.lampMat.emissiveIntensity = cocked ? (zone ? 2.2 : 0.7) : 1 + Math.sin(this.game.time * 6) * 0.35;
      if (this.state === 'cocking') {
        if (this.cockT > 0) this.cockT -= d;
        this.timeLeft -= d;
        if (this.timeLeft <= 0) { this.timeLeft = 0; this.endRound(false); }
      }
      if (this.state === 'flying') {
        const sub = 3, sd = d / sub;
        for (let i = 0; i < sub; i++) {
          this.flight.vy -= 9.8 * sd;
          this.flight.x += this.flight.vx * sd;
          this.flight.y += this.flight.vy * sd;
          this.flight.z += this.flight.vz * sd;
        }
        if (this.coconut) {
          this.coconut.position.set(this.flight.x, this.flight.y, this.flight.z);
          this.coconut.rotation.x += d * 7;
        }
        if (this.flight.y <= this.safeHeight(this.flight.x, this.flight.z) + 0.2 && this.flight.vy < 0) this.resolveLanding();
      }
      this.game.frameBlips.push(this.blip);
    }
    // arm swing and the loaded coconut rides the cup (write the batch only on change)
    this.armAngle += (this.armTarget - this.armAngle) * Math.min(1, d * (this.state === 'flying' ? 12 : 6));
    if (this.armBatch && Math.abs(this.armAngle - this.lastArmWritten) > 1e-4) {
      this.lastArmWritten = this.armAngle;
      _q.setFromAxisAngle(_zAxis, this.armAngle);
      _m.compose(_p.set(CX, this.gy + 2.65, CZ), _q, _s.set(1, 1, 1));
      this.armBatch.setMatrixAt(0, _m);
      if (this.loaded && this.coconut) {
        if (!this.coconut.visible) this.coconut.visible = true;
        this.coconut.position.set(CX + 2.15 * Math.cos(this.armAngle), this.gy + 2.65 + 2.15 * Math.sin(this.armAngle) + 0.3, CZ);
      }
    }
    // one tap offer: start, slack-fire or fire on the load
    const p = this.game.player?.position;
    if (p && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
      const cocked = this.state === 'cocking' && this.cockT <= 0;
      (this.game as any).interact?.offer({
        id: 'isla-coconut-catapult', x: CX, y: this.gy + 1, z: CZ, r: 7, priority: 3,
        label: this.state === 'idle' ? `Load fire range - ${PAY.petty} dollars, ${NEED} hits`
          : this.state === 'flying' ? 'Coconut away!'
          : cocked ? 'COCKED - FIRE!' : `Cocking... (${Math.max(0, this.cockT).toFixed(1)}s)`,
        act: () => {
          if (this.state === 'idle') this.start();
          else if (this.state === 'cocking') { if (cocked) this.fire(); else this.slackFire(); }
        },
      });
    }
    if (this.state === 'cocking') {
      const cocked = this.cockT <= 0;
      this.setHud(`LOAD FIRE ${this.hits}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${cocked ? 'COCKED: FIRE!' : 'cocking...'}`);
    } else if (this.state === 'flying') this.setHud(`LOAD FIRE ${this.hits}/${NEED} - ${Math.ceil(this.timeLeft)}s`);
    else if (p && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) this.setHud(`COCONUT LOAD FIRE - ${PAY.petty} dollars, ${NEED} hits`);
    else this.setHud('');
  }

  debug() {
    return { active: this.busy(), visible: this.group.visible, state: this.state, hits: this.hits, timeLeft: Math.round(this.timeLeft), cockT: this.cockT, lampZ: this.lampZ, targetX: this.targetX };
  }

  dispose() {
    this.disposed = true;
    this.dropCar();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.lampMat.dispose();
    this.armBatch?.dispose();
    this.armBatch = null;
    this.frontRing?.remove();
    this.targetRing?.remove();
    this.hud?.remove();
    delete (this.game as any).islaCoconutCatapult;
  }
}
