/**
 * North forest burst water main - the pressure is the show.
 * A rusted main bursts in a clearing at (-463, -1436). The jet spits
 * whatever it likes, but the puddle only splashes while the main holds
 * pressure (green lamp) - cap a valve only on the pressure, never on the
 * jet. A dead-pressure cap costs 10 s. Six caps on the pressure pay
 * PAY.job. Bursts auto-start every 6 real minutes, 08:00-20:00, 60-90 s.
 */
// clearing: 60
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -463, CZ = -1436;
const NEAR = 300;
const CAPS = 6;
const _m = new THREE.Matrix4();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class NorthForestBurstMain implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private gy = 70.1;
  private ring!: InstHandle;
  private splash: InstBatch | null = null;
  private jet: THREE.Mesh | null = null;
  private puddle: THREE.Mesh | null = null;
  private lampHead: THREE.Mesh | null = null;
  private ped: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private lampMat = mats.unique({ color: 0x332211, emissive: 0xffc83d, emissiveIntensity: 0.5, roughness: 0.4 });
  private waterMat = mats.unique({ color: 0x3fb6e8, transparent: true, opacity: 0.55, roughness: 0.1, metalness: 0.1, depthWrite: false });
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private live = false;
  private burstT = 0;
  private caps = 0;
  private hold = true;
  private phaseT = 4;
  private pressAcc = 0;
  private capCd = 0;
  private splashT = 0;
  private nextAuto = 30;
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;

  constructor(private game: Game) {
    (game as any).northForestBurstMain = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* keep 70.1 */ }
    this.group.name = 'north-forest-burst-main';
    this.group.position.set(0, this.gy, 0);
    game.gfx.scene.add(this.group);
    this.buildPipe();
    this.buildWater();
    props.add(this.group, 'sign', { x: CX - 6, z: CZ + 6, rotY: 0.5, text: 'WATER\nWORKS', color: 0xd8a41c });
    props.add(this.group, 'floodlight', { x: CX + 8, z: CZ - 6, rotY: Math.PI, color: 0x9fdcff });
    props.add(this.group, 'cones', { x: CX + 2, z: CZ + 8, rotY: 0.3, color: 0xff7a2a });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3.2, color: 0xffd23f, owner: this.group });
    this.splash = inst.batch('sphere', 18, { owner: this.group, base: new THREE.Matrix4().makeScale(0.13, 0.13, 0.13), color: 0xbfeaff });
    this.splash.visible = false;
    try {
      this.ped = new CharacterModel(MODELS.man);
      this.ped.applyLook(randomLook('worker', false, () => 0.3));
      this.ped.object.position.set(CX + 4.5, this.gyOff(CX + 4.5, CZ + 3.5), CZ + 3.5);
      this.ped.object.rotation.y = Math.atan2(CX - (CX + 4.5), CZ - (CZ + 3.5));
      this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
      this.group.add(this.ped.object);
    } catch { this.ped = null; }
    try {
      this.car = this.game.spawnVehicle('van', new THREE.Vector3(CX + 15, this.groundY(CX + 15, CZ + 7) + 0.9, CZ + 7), -0.6, 0xd8a41c);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.live; }
  start() { this.startBurst(); }
  stop() { this.endBurst(false); }

  debug() {
    return { active: this.live, visible: this.group.visible, caps: this.caps, pressure: this.hold ? 'hold' : 'dead', burstT: Math.round(this.burstT * 10) / 10, busy: this.busy() };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* slope fallback */ }
    return this.gy;
  }
  private gyOff(x: number, z: number): number { return this.groundY(x, z) - this.gy; }

  private buildPipe() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, hex: number) => { parts.push(tint(g, hex)); };
    const main = new THREE.CylinderGeometry(0.36, 0.36, 9, 12); main.rotateZ(Math.PI / 2); main.translate(CX, 0.7, CZ); add(main, 0x7a4a28);
    const riser = new THREE.CylinderGeometry(0.26, 0.26, 1.5, 10); riser.translate(CX - 1, 1.6, CZ); add(riser, 0x8a5a30);
    const capP = new THREE.CylinderGeometry(0.38, 0.38, 0.3, 10); capP.translate(CX - 1, 2.4, CZ); add(capP, 0xc8562a);
    const valve = new THREE.TorusGeometry(0.24, 0.07, 8, 16); valve.rotateX(Math.PI / 2); valve.translate(CX - 1, 2.75, CZ); add(valve, 0xd8a41c);
    for (let i = 0; i < 6; i++) { const f = new THREE.BoxGeometry(0.32, 1.1, 1.1); f.translate(CX - 4 + i * 1.6, 0.55, CZ); add(f, 0x39434a); }
    const rail = new THREE.BoxGeometry(9.4, 0.18, 0.18); rail.translate(CX, 1.35, CZ + 0.7); add(rail, 0x6e6355);
    for (let i = 0; i < 6; i++) { const v = new THREE.CylinderGeometry(0.11, 0.11, 0.55, 8); v.translate(CX - 4 + i * 1.6, 1.65, CZ + 0.7); add(v, i % 2 ? 0xd8a41c : 0x9a8f7a); }
    const stone = new THREE.BoxGeometry(2.2, 0.6, 2.2); stone.translate(CX - 1, 0.3, CZ + 1.2); add(stone, 0x8a7f6e);
    const pole = new THREE.CylinderGeometry(0.06, 0.08, 3.6, 8); pole.translate(CX + 3, 1.8, CZ - 2.5); add(pole, 0x39434a);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.45 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    const lgeo = new THREE.SphereGeometry(0.22, 10, 8);
    this.myGeos.push(lgeo);
    this.lampHead = new THREE.Mesh(lgeo, this.lampMat);
    this.lampHead.position.set(CX + 3, 3.8, CZ - 2.5);
    this.lampHead.castShadow = false;
    this.group.add(this.lampHead);
  }

  private buildWater() {
    const pgeo = new THREE.CircleGeometry(2.6, 24); pgeo.rotateX(-Math.PI / 2);
    this.myGeos.push(pgeo);
    this.puddle = new THREE.Mesh(pgeo, this.waterMat);
    this.puddle.position.set(CX - 1, 0.08, CZ + 0.4);
    this.puddle.renderOrder = 2; this.puddle.castShadow = false; this.puddle.visible = false;
    this.group.add(this.puddle);
    const jgeo = new THREE.CylinderGeometry(0.16, 0.42, 3.4, 10, 1, true);
    this.myGeos.push(jgeo);
    this.jet = new THREE.Mesh(jgeo, this.waterMat);
    this.jet.position.set(CX - 1, 4.1, CZ);
    this.jet.renderOrder = 3; this.jet.castShadow = false; this.jet.visible = false;
    this.group.add(this.jet);
  }

  private startBurst() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.burstT = 60 + Math.random() * 30;
    this.caps = 0; this.hold = true; this.phaseT = 4; this.pressAcc = 0; this.capCd = 0;
    if (this.puddle) this.puddle.visible = true;
    if (this.jet) this.jet.visible = true;
    if (this.splash) this.splash.visible = true;
    this.ring.setColor(0x3cdc5a);
    this.game.bus.emit('mission', { kind: 'start', id: 'north-forest-burst-main', text: 'Cap the valves on the pressure - six caps pay' });
    this.game.hud.toast('MAIN BURST!', 'Cap on the green pressure - not the jet');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 1, CZ) }); } catch { /* optional */ }
  }

  private endBurst(won: boolean) {
    if (!this.live) return;
    this.live = false;
    if (this.puddle) this.puddle.visible = false;
    if (this.jet) this.jet.visible = false;
    if (this.splash) this.splash.visible = false;
    this.ring.setColor(0xffd23f);
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'north forest burst main caps' });
      this.game.hud.toast('MAIN CAPPED', `6 caps on the pressure - +${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'north-forest-burst-main', text: 'All six valves capped' });
    } else if (this.caps > 0) {
      this.game.hud.toast('PRESSURE LOST', `Burst dried up - ${this.caps}/6 caps`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'north-forest-burst-main', text: 'The burst dried up' });
    }
  }

  private cap() {
    if (!this.live || this.capCd > 0 || this.game.player.vehicle || this.game.dead) return;
    this.capCd = 0.7;
    if (!this.hold) {
      this.burstT = Math.max(0, this.burstT - 10);
      this.game.hud.toast('DEAD PRESSURE', 'No splash, no cap - 10 s lost');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 1, CZ) }); } catch { /* optional */ }
      return;
    }
    this.caps++;
    this.splashT = 0;
    this.game.hud.toast(`VALVE CAPPED ${this.caps}/${CAPS}`, this.caps >= CAPS ? 'Main sealed!' : 'Pressure held - cap the next');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 1, CZ) }); } catch { /* optional */ }
    if (this.caps >= CAPS) this.endBurst(true);
  }

  private samplePressure() {
    this.pressAcc = 0;
    this.phaseT -= 0.1;
    if (this.phaseT <= 0) {
      this.hold = !this.hold;
      const raining = (this.game as any).weather?.raining === true;
      this.phaseT = this.hold ? (raining ? 5.2 : 4.2) : 2.1;
    }
  }

  private stepSplash(d: number) {
    if (!this.splash || !this.puddle) return;
    this.splash.visible = this.hold;
    if (!this.hold) return;
    this.splashT += d * 7;
    const a = this.splashT;
    for (let i = 0; i < 18; i++) {
      const t = (a * 0.7 + i * 0.37) % 1;
      const ang = i * 2.39996;
      const r = 0.6 + t * 2.1;
      _m.makeTranslation(CX - 1 + Math.cos(ang) * r, 0.25 + Math.sin(t * Math.PI) * 1.1, CZ + 0.4 + Math.sin(ang) * r * 0.7);
      this.splash.setMatrixAt(i, _m);
    }
    const pulse = 1 + Math.sin(a * 3.1) * 0.08;
    this.puddle.scale.set(pulse, 1, pulse);
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !far;
    if (far) { this.setHud(''); return; }
    if (this.capCd > 0) this.capCd -= d;
    if (!this.live) {
      this.lampMat.emissiveIntensity = 0.45 + Math.sin(this.game.time * 2.3) * 0.15;
      this.lampMat.emissive.setHex(0xffc83d);
      this.nextAuto -= d;
      const h = this.game.gfx.timeOfDay;
      if (this.nextAuto <= 0) {
        if (h >= 8 && h < 20) this.startBurst();
        this.nextAuto = 360;
      }
      if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 144) this.setHud('Burst main - caps on the pressure pay ' + PAY.job + ' dollars');
      else this.setHud('');
      if (this.ped && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) this.ped.update(d);
      return;
    }
    this.burstT -= d;
    if (this.burstT <= 0) { this.endBurst(false); return; }
    this.pressAcc += d;
    if (this.pressAcc >= 0.1) this.samplePressure();
    this.lampMat.emissive.setHex(this.hold ? 0x3cdc5a : 0xff4433);
    this.lampMat.emissiveIntensity = this.hold ? 1.2 + Math.sin(this.game.time * 6) * 0.3 : 0.25;
    this.ring.setColor(this.hold ? 0x3cdc5a : 0xff4433);
    if (this.jet) this.jet.scale.set(1, 1 + Math.sin(this.game.time * 9) * 0.1, 1);
    if (this.waterMat) this.waterMat.opacity = this.hold ? 0.55 : 0.3;
    this.stepSplash(d);
    if (this.ped && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) this.ped.update(d);
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'north-forest-burst-main', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 8,
        label: this.hold ? `Cap valve ${this.caps + 1}/${CAPS} - pressure holding` : `Cap valve ${this.caps + 1}/${CAPS} (dead pressure - 10 s)`,
        act: () => this.cap(),
      });
    }
    this.setHud(`CAPS ${this.caps}/${CAPS} - ${this.hold ? 'PRESSURE HOLDING' : 'DEAD PRESSURE'} - ${Math.ceil(this.burstT)}s`);
  }

  dispose() {
    this.disposed = true; this.live = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    this.splash?.dispose();
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.lampMat.dispose();
    this.waterMat.dispose();
    this.hud?.remove();
    delete (this.game as any).northForestBurstMain;
  }
}
