/**
 * S4033 - Downtown glass courier drop: the doors are the runway.
 * A courier crate only lands while the glass lobby doors stand open, so you
 * catch on the doors, not on a drop list. Pavement east of street x = 82 at
 * (94, -94): one merged glass lobby front, sliding doors, one door lamp,
 * one courier ped, one kerb car. Live 60-90 s, auto every 6 real minutes
 * at 09:00-19:00. Catch on open doors for PAY.petty; 6 clean catches bank
 * PAY.job. A catch on closed doors costs 10 s.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 94, CZ = -94;
const FRONT_X = 100; // glass front, east edge of the pavement
const CATCH_X = 96.5; // crates land here, on the pavement
const NEAR = 300;
const NEED = 6;
const AUTO_EVERY = 360; // 6 real minutes

function tint(geo: THREE.BufferGeometry, hex: number) {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  parts.push(tint(g, hex));
}

export class DowntownGlassCourierDrop implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private dressGroup = new THREE.Group();
  private frontMesh: THREE.Mesh | null = null;
  private doorL: THREE.Mesh | null = null;
  private doorR: THREE.Mesh | null = null;
  private lampMesh: THREE.Mesh | null = null;
  private lampMat = mats.unique({ color: 0x2a1c08, emissive: 0xffb02a, emissiveIntensity: 0.4, roughness: 0.4 });
  private car: Vehicle | null = null;
  private ped: CharacterModel | null = null;
  private ring: InstHandle;
  private crateH: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CATCH_X, z: CZ, color: '#ffb02a', size: 8 };
  private disposed = false;

  private live = false;
  private timeLeft = 0;
  private liveT = 0;
  private doorAcc = 0;
  private doorsOpen = false;
  private doorSlide = 0; // 0 closed, 1 open
  private crateState: 'none' | 'falling' | 'landed' = 'none';
  private crateY = 3.4;
  private crateZ = CZ;
  private crateWait = 0;
  private clean = 0;
  private nextAuto = 0;
  private spawnGate = false;

  constructor(private game: Game) {
    (game as any).downtownGlassCourierDrop = this;
    this.nextAuto = game.time + 15; // first drop soon, so the place comes alive fast
    this.group.name = 'downtown-glass-courier-drop';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CATCH_X, y: 0.06, z: CZ, scale: 2.5, color: 0xffb02a, owner: this.group });
    this.crateH = inst.add('box', { x: CATCH_X, y: 3.4, z: CZ, scale: 0.85, color: 0xd8a050, owner: this.group });
    this.crateH.setVisible(false);
    this.spawnCar();
    this.makePed();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    props.add(this.group, 'neon', { x: FRONT_X - 0.3, y: 4.4, z: CZ, rotY: -Math.PI / 2, text: 'DROP', color: 0xffb02a });
    this.dressGroup.visible = false;
    this.group.add(this.dressGroup);
    props.add(this.dressGroup, 'lamp', { x: CATCH_X + 0.5, z: CZ - 5, color: 0xffd98a });
    props.add(this.dressGroup, 'floodlight', { x: FRONT_X - 1, z: CZ - 6, rotY: -Math.PI / 2, color: 0xfff2c0 });

    // One merged lobby front: glass panes, steel mullions, amber trim, header.
    const pp: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) box(pp, 0.15, 3.4, 3.2, FRONT_X, 1.7, CZ - 7.5 + i * 5, 0x5f9fc4); // glass panes
    for (let i = 0; i <= 4; i++) box(pp, 0.3, 3.6, 0.35, FRONT_X, 1.8, CZ - 7.5 + i * 5, 0x8a939c); // mullions
    box(pp, 0.35, 0.4, 16.5, FRONT_X, 3.7, CZ, 0x565e66); // header
    box(pp, 0.2, 0.18, 16.5, FRONT_X - 0.2, 3.35, CZ, 0xf0a51c); // amber trim
    box(pp, 0.3, 0.25, 16.5, FRONT_X, 0.13, CZ, 0x33393f); // threshold
    box(pp, 0.4, 2.5, 0.3, FRONT_X, 1.25, CZ - 2.6, 0x6b747d); // door frame
    box(pp, 0.4, 2.5, 0.3, FRONT_X, 1.25, CZ + 2.6, 0x6b747d);
    box(pp, 0.4, 0.3, 5.4, FRONT_X, 2.55, CZ, 0x565e66); // door header
    const geo = mergeGeometries(pp, false);
    pp.forEach((g) => g.dispose());
    if (geo) {
      this.frontMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.25, metalness: 0.55, transparent: true, opacity: 0.92 }));
      this.frontMesh.castShadow = false; this.frontMesh.receiveShadow = true;
      this.frontMesh.matrixAutoUpdate = false; this.frontMesh.updateMatrix();
      this.group.add(this.frontMesh);
    }
    // Two sliding door leaves (glass, shared material), home at the opening.
    const doorGeo = new THREE.BoxGeometry(0.12, 2.4, 2.45).toNonIndexed();
    const doorMat = mats.std({ color: 0x7fc0e8, roughness: 0.15, metalness: 0.4, transparent: true, opacity: 0.65 });
    this.doorL = new THREE.Mesh(doorGeo, doorMat);
    this.doorR = new THREE.Mesh(doorGeo, doorMat);
    this.doorL.position.set(FRONT_X - 0.15, 1.25, CZ - 1.25);
    this.doorR.position.set(FRONT_X - 0.15, 1.25, CZ + 1.25);
    this.doorL.castShadow = false; this.doorR.castShadow = false;
    this.group.add(this.doorL, this.doorR);
    // Door lamp: one unique emissive material, bright only while doors stand open.
    const lampGeo = new THREE.BoxGeometry(0.3, 0.18, 1.2).toNonIndexed();
    this.lampMesh = new THREE.Mesh(lampGeo, this.lampMat);
    this.lampMesh.position.set(FRONT_X - 0.35, 2.75, CZ);
    this.lampMesh.castShadow = false;
    this.group.add(this.lampMesh);
  }

  private spawnCar() {
    try {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports';
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(88.5, 0.9, -102), Math.PI / 2, 0xd8872a);
      v.input.handbrake = true;
      this.car = v;
    } catch { /* kerb car is dressing only */ }
  }

  private makePed() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.41));
      m.object.position.set(CATCH_X + 2, 0, CZ + 3.5);
      m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { /* ped is dressing only */ }
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.timeLeft = 60 + Math.floor(Math.random() * 31); // 60-90 s
    this.liveT = 0; this.doorAcc = 0; this.doorsOpen = false; this.doorSlide = 0;
    this.crateState = 'none'; this.crateWait = 0; this.clean = 0; this.spawnGate = false;
    this.crateH.setVisible(false);
    this.dressGroup.visible = true;
    this.lampMat.emissiveIntensity = 0.4;
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-glass-courier-drop', text: 'Catch courier crates only while the lobby doors stand open' });
    this.game.hud.toast('GLASS COURIER DROP', 'Catch a crate only while the doors stand open');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.dressGroup.visible = false;
    this.crateState = 'none'; this.doorsOpen = false; this.doorSlide = 0;
    this.crateH.setVisible(false);
    if (this.doorL) this.doorL.position.z = CZ - 1.25;
    if (this.doorR) this.doorR.position.z = CZ + 1.25;
    this.lampMat.emissiveIntensity = 0.4;
    this.ring.set(CATCH_X, 0.06, CZ, 2.5);
    this.ring.setColor(0xffb02a);
    this.ring.setVisible(true);
    this.setHud('');
    this.nextAuto = this.game.time + AUTO_EVERY;
  }

  busy(): boolean { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, doorsOpen: this.doorsOpen, crate: this.crateState, clean: this.clean, timeLeft: +this.timeLeft.toFixed(1) };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  /** 10 Hz only while live: the doors cycle open 2.2 s, closed 1.6 s. */
  private doorCheck() {
    const phase = this.doorAcc % 3.8;
    this.doorsOpen = phase < 2.2;
  }

  private spawnCrate() {
    this.crateState = 'falling';
    this.crateY = 3.4;
    this.crateZ = CZ - 4 + (this.clean % 3) * 4; // -4, 0 or +4 from home
    this.crateH.set(CATCH_X, this.crateY, this.crateZ, 0.85);
    this.crateH.setColor(0xd8a050);
    this.crateH.setVisible(true);
    this.ring.set(CATCH_X, 0.06, this.crateZ, 2.5);
    this.ring.setColor(this.doorsOpen ? 0x3cdc5a : 0xffb02a);
    this.ring.setVisible(true);
  }

  private catchCrate() {
    if (!this.live || this.crateState !== 'landed' || this.disposed) return;
    const z = this.crateZ;
    this.crateState = 'none';
    this.crateH.setVisible(false);
    if (this.doorsOpen) {
      this.clean++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'door catch' });
      this.game.hud.toast(`CLEAN CATCH ${this.clean}/${NEED}`, `+${PAY.petty} dollars - doors were open`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CATCH_X, 1, z) });
      if (this.clean >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'six clean door catches' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'downtown-glass-courier-drop' });
        this.game.hud.toast('DROP BANKED', `+${PAY.job} dollars - six clean catches on the doors`);
        this.stop();
        return;
      }
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('CLOSED DOORS', '-10 seconds - wait for the doors to open');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.45, position: new THREE.Vector3(CATCH_X, 1, z) });
      if (this.timeLeft <= 0) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'downtown-glass-courier-drop' });
        this.game.hud.toast('DROP LOST', 'Out of time - next drop in 6 minutes');
        this.stop();
      }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (!this.live && this.game.time >= this.nextAuto) {
      const h = this.game.gfx.timeOfDay;
      if (h >= 9 && h < 19) this.start(); else this.nextAuto = this.game.time + 30;
    }
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    if (!this.hud) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.hud.style.display = 'none';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    if (this.ped && dx * dx + dz * dz < 14400) this.ped.update(dt);
    const p = this.game.player.position;
    if (!this.live) {
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'downtown-glass-courier-join', x: CATCH_X, y: 1, z: CZ, r: 6, priority: 4,
          label: `Join the glass courier drop - ${NEED} clean catches pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'downtown-glass-courier-drop' });
      this.game.hud.toast('DROP LOST', 'Out of time - next drop in 6 minutes');
      this.stop();
      return;
    }
    this.liveT += dt;
    this.doorAcc += dt;
    // 10 Hz door state (what a catch reads); panels slide every frame toward it.
    const tick = Math.floor(this.liveT * 10);
    if (tick !== this.spawnGateTick) { this.spawnGateTick = tick; this.doorCheck(); }
    const target = this.doorsOpen ? 1 : 0;
    this.doorSlide += (target - this.doorSlide) * Math.min(1, dt * 6);
    if (this.doorL) this.doorL.position.z = CZ - 1.25 - this.doorSlide * 0.95;
    if (this.doorR) this.doorR.position.z = CZ + 1.25 + this.doorSlide * 0.95;
    this.lampMat.emissiveIntensity = this.doorsOpen ? 1.6 + Math.sin(this.liveT * 8) * 0.5 : 0.4;
    // Drop a crate on a fresh opening, if none is in play.
    if (this.doorsOpen && !this.spawnGate && this.crateState === 'none') { this.spawnGate = true; this.spawnCrate(); }
    if (!this.doorsOpen) this.spawnGate = false;
    if (this.crateState === 'falling') {
      this.crateY -= dt * 3.2;
      if (this.crateY <= 0.5) { this.crateY = 0.5; this.crateState = 'landed'; this.crateWait = 7; }
      this.crateH.set(CATCH_X, this.crateY, this.crateZ, 0.85);
    } else if (this.crateState === 'landed') {
      this.crateWait -= dt;
      if (this.crateWait <= 0) { this.crateState = 'none'; this.crateH.setVisible(false); }
    }
    this.setHud(`GLASS DROP ${this.clean}/${NEED} - doors ${this.doorsOpen ? 'OPEN - catch now!' : 'closed - wait'} - ${Math.ceil(this.timeLeft)} s`);
    if (this.game.frameBlips && dx * dx + dz * dz < 90000) this.game.frameBlips.push(this.blip);
    if (this.crateState === 'landed' && !this.game.player.vehicle && !this.game.dead &&
        (p.x - CATCH_X) ** 2 + (p.z - this.crateZ) ** 2 < 12.25) {
      (this.game as any).interact?.offer({
        id: 'downtown-glass-courier-catch', x: CATCH_X, y: 1, z: this.crateZ, r: 3.5, priority: 5,
        label: this.doorsOpen ? `CATCH ON THE DOORS - ${this.clean}/${NEED}` : `CLOSED DOORS - catch costs 10 s (${this.clean}/${NEED})`,
        act: () => this.catchCrate(),
      });
    }
  }

  private spawnGateTick = -1;

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.live = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.ring.remove();
    this.crateH.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    if (this.frontMesh) this.frontMesh.geometry.dispose();
    if (this.doorL) this.doorL.geometry.dispose();
    if (this.lampMesh) this.lampMesh.geometry.dispose();
    this.lampMat.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).downtownGlassCourierDrop;
  }
}
