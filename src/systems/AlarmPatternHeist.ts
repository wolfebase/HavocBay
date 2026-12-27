import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = 94, CZ = 186;
const NEAR = 300;
const RUN_SECS = 120;
const DOORS = 6;
const LIGHTS = 4;
const DOOR_Z0 = CZ - 6.3;
const DOOR_DZ = 2.52;
const LIGHT_Z0 = CZ - 4.5;
const LIGHT_DZ = 3;
const LIGHT_COLS = [0xff4455, 0xffb020, 0x3ce66a, 0x39a8ff];
const LIGHT_NAMES = ['red', 'amber', 'green', 'blue'];
const DOOR_LIGHT = [0, 1, 2, 3, 0, 1];
const _m = new THREE.Matrix4();
const _col = new THREE.Color();

function flatTint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const a = new Float32Array(n.getAttribute('position').count * 3);
  for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}

interface Door { mesh: THREE.Mesh; opened: boolean; }

export class AlarmPatternHeist implements System {
  static anchor = { x: CX, z: CZ, r: 30 };
  private group = new THREE.Group();
  private doors: Door[] = [];
  private doorOrbs!: InstBatch;
  private lamp!: InstHandle;
  private sweep!: InstHandle;
  private ring!: InstHandle;
  private siren!: THREE.Mesh;
  private lightMat = mats.unique({ color: 0x1a120a, roughness: 0.3, metalness: 0.2, emissive: 0xffb020, emissiveIntensity: 1.1 });
  private doorMat = mats.unique({ color: 0x3a4a55, roughness: 0.35, metalness: 0.8, emissive: 0x113344, emissiveIntensity: 0.4 });
  private sirenMat = mats.unique({ color: 0xff3322, roughness: 0.2, emissive: 0xff2211, emissiveIntensity: 1.6 });
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb020', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: 'show' | 'input' | 'done' = 'done';
  private runT = 0;
  private pattern: number[] = [];
  private progress = 0;
  private showT = 0;
  private showIdx = -1;
  private completions = 0;
  private geoToDispose: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).alarmPatternHeist = this;
    this.group.name = 'alarm-pattern-heist';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffb020, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false); });
    try {
      this.car = game.spawnVehicle('sedan', new THREE.Vector3(89.5, 0.9, CZ - 3), 0, 0xff8a1e);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number) => { parts.push(flatTint(g, hex)); };
    push(new THREE.BoxGeometry(0.7, 4.4, 15.6).translate(CX + 0.35, 2.2, CZ), 0x4b5560);
    push(new THREE.BoxGeometry(1.0, 0.25, 16.4).translate(CX + 0.35, 4.55, CZ), 0xffb020);
    push(new THREE.BoxGeometry(0.16, 0.5, 15.6).translate(CX - 0.02, 3.9, CZ), 0x22262b);
    push(new THREE.BoxGeometry(0.16, 0.18, 15.6).translate(CX - 0.02, 0.35, CZ), 0xffb020);
    for (let i = 0; i < 5; i++) push(new THREE.BoxGeometry(0.12, 1.1, 0.8).translate(CX - 0.05, 3.35, CZ - 6.3 + i * 3.15), 0x9fd8ff);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geoToDispose.push(geo);
      const kit = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.65 }));
      kit.castShadow = false; kit.receiveShadow = true; kit.matrixAutoUpdate = false; kit.updateMatrix();
      kit.name = 'alarm-front'; kit.userData.noBatch = true;
      this.group.add(kit);
    }
    const doorGeo = new THREE.BoxGeometry(0.14, 2.2, 1.5);
    this.geoToDispose.push(doorGeo);
    for (let i = 0; i < DOORS; i++) {
      const mesh = new THREE.Mesh(doorGeo, this.doorMat);
      mesh.position.set(CX - 0.05, 1.1, DOOR_Z0 + i * DOOR_DZ);
      mesh.castShadow = false; mesh.userData.noBatch = true;
      this.group.add(mesh);
      this.doors.push({ mesh, opened: false });
    }
    const lightGeo = new THREE.SphereGeometry(0.22, 10, 8);
    this.geoToDispose.push(lightGeo);
    for (let i = 0; i < LIGHTS; i++) {
      const lampMesh = new THREE.Mesh(lightGeo, this.lightMat);
      lampMesh.position.set(CX - 0.15, 2.9, LIGHT_Z0 + i * LIGHT_DZ);
      lampMesh.castShadow = false; lampMesh.userData.noBatch = true;
      this.group.add(lampMesh);
    }
    const sirenGeo = new THREE.SphereGeometry(0.26, 10, 8);
    this.geoToDispose.push(sirenGeo);
    this.siren = new THREE.Mesh(sirenGeo, this.sirenMat);
    this.siren.position.set(CX - 0.15, 4.25, CZ);
    this.siren.castShadow = false; this.siren.userData.noBatch = true;
    this.group.add(this.siren);
    this.doorOrbs = inst.batch('orb', DOORS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.28, 0.28, 0.28), color: 0x333333 });
    for (let i = 0; i < DOORS; i++) {
      _m.makeTranslation(CX - 0.35, 2.55, DOOR_Z0 + i * DOOR_DZ);
      this.doorOrbs.setMatrixAt(i, _m);
      this.doorOrbs.setColorAt(i, _col.setHex(0x333333));
    }
    this.doorOrbs.visible = false;
    this.lamp = inst.add('orb', { x: CX - 0.4, y: 2.9, z: CZ, scale: 0.4, color: 0xffb020, owner: this.group, visible: false });
    this.sweep = inst.add('beam', { x: CX - 0.2, y: 0, z: CZ, sx: 0.5, sy: 4.4, sz: 0.5, color: 0xff5533, owner: this.group, visible: false });
    props.add(this.group, 'neon', { x: CX - 0.25, y: 3.7, z: CZ, rotY: -Math.PI / 2, text: 'ALARM', color: 0xffb020 });
    props.add(this.group, 'floodlight', { x: CX - 2, z: CZ - 7, rotY: -Math.PI / 2, color: 0xffb020 });
    props.add(this.group, 'lamp', { x: CX - 2, z: CZ + 7, color: 0xffd98a });
    props.add(this.group, 'sign', { x: CX + 3, z: CZ + 7, rotY: Math.PI / 2, text: 'ALARM\nHEIST', color: 0xffb020 });
    props.add(this.group, 'cones', { x: CX - 2.2, z: CZ + 4.5, rotY: Math.PI / 2, color: 0xff6622 });
    props.add(this.group, 'crates', { x: CX + 3, z: CZ - 7, rotY: Math.PI / 2, color: 0xb07a3a });
  }

  private sound(path: string, x: number, z: number) {
    try { (this.game as any).audio?.play(path, { volume: 0.55, position: new THREE.Vector3(x, 1.5, z) }); } catch { /* no audio */ }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private startHeist() {
    if (this.active || this.disposed || this.game.player.vehicle) return;
    this.active = true;
    this.runT = RUN_SECS;
    this.progress = 0;
    for (const d of this.doors) { d.opened = false; d.mesh.position.x = CX - 0.05; }
    for (let i = 0; i < DOORS; i++) this.doorOrbs.setColorAt(i, _col.setHex(LIGHT_COLS[DOOR_LIGHT[i]]));
    this.doorOrbs.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'alarm-pattern-heist', text: 'Watch the siren, then open 6 doors in light order' });
    this.game.hud.toast('ALARM HEIST LIVE', 'Watch the siren lights - then open doors in that colour order');
    this.newPattern();
  }

  private newPattern() {
    this.pattern = [];
    for (let i = 0; i < DOORS; i++) {
      let v = Math.floor(Math.random() * LIGHTS);
      if (i > 0 && v === this.pattern[i - 1]) v = (v + 1) % LIGHTS;
      this.pattern.push(v);
    }
    this.phase = 'show';
    this.showT = 0; this.showIdx = -1;
    this.lamp.setVisible(true);
  }

  private openDoor(i: number) {
    if (!this.active || this.phase !== 'input' || this.doors[i]?.opened) return;
    if (DOOR_LIGHT[i] !== this.pattern[this.progress]) {
      this.runT = Math.max(0, this.runT - 10);
      this.game.wanted.addHeat(25);
      this.game.bus.emit('crime', { kind: 'alarm-pattern-wrong', heat: 0, position: this.game.player.position.clone() });
      this.game.hud.toast('WRONG LIGHT!', `Expected ${LIGHT_NAMES[this.pattern[this.progress]]} - -10 seconds, +25 heat`);
      this.sound('/assets/audio/kenney-impact-sounds/thud_001.ogg', CX, CZ);
      this.newPattern();
      return;
    }
    const d = this.doors[i];
    d.opened = true;
    d.mesh.position.x = CX + 1.2;
    this.doorOrbs.setColorAt(i, _col.setHex(0x3ce66a));
    this.progress++;
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', CX, DOOR_Z0 + i * DOOR_DZ);
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'alarm pattern door' });
    if (this.progress >= DOORS) { this.end(true); return; }
    this.game.hud.toast(`DOOR ${this.progress}/6`, `+${PAY.petty} dollars - next: ${LIGHT_NAMES[this.pattern[this.progress]]}`);
  }

  private end(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.phase = 'done';
    this.doorOrbs.visible = false;
    this.lamp.setVisible(false);
    this.sweep.setVisible(false);
    this.setHud('');
    if (ok) {
      this.completions++;
      this.game.bus.emit('mission', { kind: 'pass', id: 'alarm-pattern-heist' });
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'alarm pattern heist' });
      this.game.hud.toast('HEIST BANKED', `All 6 doors: +${PAY.heist} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'alarm-pattern-heist' });
      this.game.hud.toast('HEIST FAILED', 'The siren kept the pattern');
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, phase: this.phase, opened: this.progress, patternLen: this.pattern.length, timeLeft: Math.max(0, Math.round(this.runT)), completions: this.completions, panel: `${CX},${CZ}` };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && this.game.player.vehicle !== this.car && !this.car.destroyed) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.doorOrbs.dispose();
    this.lamp.remove();
    this.sweep.remove();
    this.ring.remove();
    this.lightMat.dispose();
    this.doorMat.dispose();
    this.sirenMat.dispose();
    this.setHud('');
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geoToDispose) g.dispose();
    delete (this.game as any).alarmPatternHeist;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    this.ring.setVisible(!this.active);
    if (!this.active) {
      if (onFoot && interact?.offer && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        interact.offer({ id: 'alarm-pattern-start', x: CX - 1, y: 1, z: CZ, r: 5, priority: 5, label: `Start alarm pattern heist - 6 doors, each +${PAY.petty} dollars, finish +${PAY.heist} dollars`, act: () => this.startHeist() });
      }
      this.setHud('');
      return;
    }
    this.runT -= d;
    if (this.runT <= 0) { this.runT = 0; this.end(false); return; }
    if (this.phase === 'show') {
      this.showT += d;
      const step = Math.floor(this.showT / 0.55);
      if (step !== this.showIdx) {
        this.showIdx = step;
        if (step < this.pattern.length) {
          const li = this.pattern[step];
          this.lamp.set(CX - 0.4, 2.9, LIGHT_Z0 + li * LIGHT_DZ, 0.42);
          this.lamp.setColor(LIGHT_COLS[li]);
          this.sweep.setTRS(CX - 0.2, 0, LIGHT_Z0 + li * LIGHT_DZ, 0.5, 4.4, 0.5);
          this.sweep.setVisible(true);
          this.sirenMat.emissiveIntensity = 2.2;
          this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', CX, CZ);
        } else {
          this.phase = 'input';
          this.lamp.setVisible(false);
          this.sweep.setVisible(false);
          this.sirenMat.emissiveIntensity = 0.3;
          this.game.hud.toast('YOUR TURN', `Open doors in light order - next: ${LIGHT_NAMES[this.pattern[this.progress]]}`);
        }
      }
    }
    if (this.phase === 'input' && onFoot && interact?.offer) {
      for (let i = 0; i < DOORS; i++) {
        if (this.doors[i].opened) continue;
        const z = DOOR_Z0 + i * DOOR_DZ;
        interact.offer({ id: `alarm-pattern-door-${i}`, x: CX - 1, y: 1.2, z, r: 2.4, priority: 7, hold: 1, label: `Door ${i + 1} - ${LIGHT_NAMES[DOOR_LIGHT[i]]} light - hold, +${PAY.petty} dollars`, act: () => this.openDoor(i) });
      }
      for (let i = 0; i < DOORS; i++) {
        if (!this.doors[i].opened && DOOR_LIGHT[i] === this.pattern[this.progress]) {
          this.blip.x = CX; this.blip.z = DOOR_Z0 + i * DOOR_DZ;
          this.game.frameBlips.push(this.blip);
          break;
        }
      }
    }
    this.lightMat.emissiveIntensity = this.phase === 'show' ? 1.6 : 1.0;
    const mm = Math.floor(Math.max(0, this.runT) / 60), ss = Math.floor(Math.max(0, this.runT) % 60);
    const phaseTxt = this.phase === 'show' ? 'WATCH THE SIREN' : `NEXT: ${LIGHT_NAMES[this.pattern[this.progress]] ?? 'done'}`;
    this.setHud(`ALARM HEIST ${this.progress}/6 - ${mm}:${ss < 10 ? '0' : ''}${ss} - ${phaseTxt}`);
  }
}
