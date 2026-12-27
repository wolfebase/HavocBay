// clearing: 24
// S2482 Gear Vault Heist - turn the teeth, not the alarm. Three gears must each
// stop on their gold notch: hold E to turn the selected gear forward, release
// the instant a tooth meshes. Overshoot trips the alarm (petty only, +20 heat).
// Mesh all three and the vault opens; three vaults in five minutes banks the heist.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 13, CZ = -1310;
const GY = 42.1;
const NEAR = 300;
const TEETH = 12;
const STEP = (Math.PI * 2) / TEETH;
const WINDOW = 0.22;
const OVER = 0.32;
const TURN_RATE = 1.35 * STEP; // rad/s while holding
const RUN_TIME = 300;
const GATE = { x: CX + 11, z: CZ + 17 };
const RIG_Z = CZ - 4.9;
const ACCENTS = [0x35e0ff, 0xffd23f, 0xff5a3c] as const;

interface Gear { x: number; angle: number; target: number; meshed: boolean; mesh: THREE.Mesh; marker: InstHandle }

function tint(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(color);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(geo: THREE.BufferGeometry, x: number, y: number, z: number, rx: number, ry: number, rz: number, color: number): THREE.BufferGeometry {
  const g = tint(geo, color);
  g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(1, 1, 1)));
  return g;
}

export class GearVaultHeist implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private gears: Gear[] = [];
  private door = new THREE.Group();
  private doorOpen = 0;
  private doorTarget = 0;
  private lootMat = mats.unique({ color: 0xffc433, emissive: 0xffc433, emissiveIntensity: 1.4, roughness: 0.3, metalness: 0.6 });
  private loot!: THREE.Mesh;
  private selRing: InstHandle;
  private gateRing: InstHandle;
  private car: Vehicle | null = null;
  private phase: 'idle' | 'crack' | 'getaway' = 'idle';
  private vaults = 0;
  private alarmed = false;
  private timeLeft = 0;
  private sel = 0;
  private doorPause = 0;
  private finishing = false;
  private wasTurning = false;
  private tapTimer = 0;
  private hourAcc = 0;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX - 6, z: CZ + 3, color: '#35e0ff', size: 8 };
  private gateBlip: Blip = { x: GATE.x, z: GATE.z, color: '#3cdc5a', size: 9 };
  private myGeos: THREE.BufferGeometry[] = [];
  private _gy = GY;

  constructor(private game: Game) {
    (game as any).gearVaultHeist = this;
    this.group.name = 'gear-vault-heist';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this._gy = y; } catch { /* fallback */ }
    game.gfx.scene.add(this.group);
    this.buildStatic();
    this.buildGears();
    this.buildDoor();
    this.selRing = inst.add('ring', { x: CX - 3, y: this.gy + 0.08, z: CZ - 3.6, scale: 1.7, color: 0x35e0ff, owner: this.group });
    this.selRing.setVisible(false);
    this.gateRing = inst.add('ring', { x: GATE.x, y: this.gy + 0.08, z: GATE.z, scale: 4, color: 0x3cdc5a, owner: this.group });
    this.gateRing.setVisible(false);
    props.add(this.group, 'stall', { x: CX - 6, y: this.gy, z: CZ + 3, rotY: 0.4, text: 'GEAR VAULT\nKNOCK 40', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX + 5.5, y: this.gy, z: CZ + 4, color: 0xffd23f });
    props.add(this.group, 'floodlight', { x: CX - 4.5, y: this.gy, z: CZ - 2, rotY: Math.PI, color: 0x35e0ff });
    props.add(this.group, 'neon', { x: CX, y: this.gy + 4.4, z: CZ - 5.9, text: 'GEAR VAULT', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX + 6.5, y: this.gy, z: CZ + 1, rotY: -0.3, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: CX - 8.5, y: this.gy, z: CZ - 2, color: 0x8a1f1f });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.phase !== 'idle') this.endRun(false); });
    this.resetGears();
  }

  private get gy(): number { return this._gy; }

  private buildStatic() {
    const gy = this.gy;
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(12, 0.4, 7), CX, gy + 0.2, CZ - 3, 0, 0, 0, 0x5a5f66)); // platform
    parts.push(part(new THREE.BoxGeometry(11, 4.8, 0.6), CX, gy + 2.4, CZ - 6.2, 0, 0, 0, 0x3a3f46)); // back wall
    parts.push(part(new THREE.BoxGeometry(0.7, 4.8, 1), CX - 5.4, gy + 2.4, CZ - 5.2, 0, 0, 0, 0x8a6a3a));
    parts.push(part(new THREE.BoxGeometry(0.7, 4.8, 1), CX + 5.4, gy + 2.4, CZ - 5.2, 0, 0, 0, 0x8a6a3a));
    parts.push(part(new THREE.BoxGeometry(11.6, 0.7, 1.2), CX, gy + 4.9, CZ - 5.2, 0, 0, 0, 0x8a6a3a)); // lintel
    parts.push(part(new THREE.BoxGeometry(3.6, 3.2, 0.5), CX, gy + 1.6, CZ - 5.7, 0, 0, 0, 0x2b3038)); // door surround
    parts.push(part(new THREE.BoxGeometry(4.2, 0.5, 0.5), CX, gy + 3.45, CZ - 5.5, 0, 0, 0, 0xffd23f)); // brass trim
    parts.push(part(new THREE.BoxGeometry(0.35, 3.4, 0.35), GATE.x - 2.2, gy + 1.7, GATE.z, 0, 0, 0, 0x35e0ff)); // gate posts
    parts.push(part(new THREE.BoxGeometry(0.35, 3.4, 0.35), GATE.x + 2.2, gy + 1.7, GATE.z, 0, 0, 0, 0x35e0ff));
    parts.push(part(new THREE.BoxGeometry(5, 0.35, 0.35), GATE.x, gy + 3.5, GATE.z, 0, 0, 0, 0x35e0ff));
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) { this.myGeos.push(geo); const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.45 })); m.receiveShadow = true; this.group.add(m); }
    const lootGeo = new THREE.BoxGeometry(2.6, 1.6, 0.8);
    this.myGeos.push(lootGeo);
    this.loot = new THREE.Mesh(lootGeo, this.lootMat);
    this.loot.position.set(CX, gy + 0.9, CZ - 6.0);
    this.group.add(this.loot);
  }

  private buildGears() {
    const gy = this.gy;
    for (let i = 0; i < 3; i++) {
      const parts: THREE.BufferGeometry[] = [];
      const disc = tint(new THREE.CylinderGeometry(1.05, 1.05, 0.28, 20), 0x6a7078);
      disc.applyMatrix4(new THREE.Matrix4().makeRotationX(Math.PI / 2));
      parts.push(disc);
      for (let t = 0; t < TEETH; t++) {
        const a = (t / TEETH) * Math.PI * 2;
        parts.push(part(new THREE.BoxGeometry(0.36, 0.52, 0.3), Math.cos(a) * 1.18, Math.sin(a) * 1.18, 0, 0, 0, a, ACCENTS[i]));
      }
      const hub = tint(new THREE.CylinderGeometry(0.32, 0.32, 0.5, 12), 0x22262c);
      hub.applyMatrix4(new THREE.Matrix4().makeRotationX(Math.PI / 2));
      parts.push(hub);
      parts.push(part(new THREE.BoxGeometry(1.7, 0.24, 0.3), 0, 0, 0, 0, 0, Math.PI / 4, 0x9aa2ab));
      parts.push(part(new THREE.BoxGeometry(1.7, 0.24, 0.3), 0, 0, 0, 0, 0, -Math.PI / 4, 0x9aa2ab));
      const geo = mergeGeometries(parts, false);
      parts.forEach((p) => p.dispose());
      if (!geo) continue;
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.65 }));
      mesh.castShadow = false;
      const x = CX - 3 + i * 3;
      mesh.position.set(x, gy + 2.5, RIG_Z);
      mesh.userData.noBatch = true;
      this.group.add(mesh);
      const marker = inst.add('orb', { x, y: gy + 2.5, z: RIG_Z + 0.4, scale: 0.22, color: 0xffd23f, owner: this.group });
      this.gears.push({ x, angle: 0, target: 0, meshed: false, mesh, marker });
    }
  }

  private buildDoor() {
    const gy = this.gy;
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(3, 3.1, 0.22), 1.5, 1.55, 0, 0, 0, 0, 0x4a5058));
    parts.push(part(new THREE.BoxGeometry(2.6, 0.18, 0.1), 1.5, 2.6, 0.16, 0, 0, 0, 0xffd23f));
    parts.push(part(new THREE.BoxGeometry(2.6, 0.18, 0.1), 1.5, 0.5, 0.16, 0, 0, 0, 0xffd23f));
    parts.push(part(new THREE.BoxGeometry(0.14, 0.14, 0.3), 2.75, 1.55, 0.18, 0, 0, 0, 0x35e0ff));
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    this.door.position.set(CX - 1.5, gy + 0.4, CZ - 5.4);
    this.door.userData.noBatch = true;
    if (geo) { this.myGeos.push(geo); const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.6 })); this.door.add(m); }
    this.group.add(this.door);
  }

  private resetGears() {
    for (let i = 0; i < this.gears.length; i++) {
      const g = this.gears[i];
      const start = Math.floor(Math.random() * TEETH);
      g.target = (start + 2 + Math.floor(Math.random() * 5)) * STEP;
      g.angle = start * STEP;
      g.meshed = false;
      g.mesh.rotation.z = -g.angle;
      g.marker.set(g.x + Math.cos(-g.target) * 1.45, this.gy + 2.5 + Math.sin(-g.target) * 1.45, RIG_Z + 0.4, 0.22);
      g.marker.setColor(0xffd23f);
      g.marker.setVisible(this.phase === 'crack');
    }
    this.sel = 0;
    this.updateSelRing();
  }

  private updateSelRing() {
    const g = this.gears[this.sel];
    if (!g) return;
    this.selRing.set(g.x, this.gy + 0.08, RIG_Z + 1.6, 1.7);
    this.selRing.setColor(this.phase === 'crack' ? 0x35e0ff : 0x2a6a7a);
    this.selRing.setVisible(this.phase === 'crack');
  }

  private play(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.45, position: new THREE.Vector3(CX, this.gy + 2, CZ) }); } catch { /* audio optional */ }
  }

  start() { this.beginRun(true); }
  stop() { if (this.phase !== 'idle') this.resetRun(); }

  busy() { return this.phase !== 'idle'; }

  private beginRun(free: boolean) {
    if (this.phase !== 'idle' || this.disposed) return;
    const h = this.game.gfx.timeOfDay;
    if (!free && (h < 19 || h >= 23)) { this.game.hud.toast('GEAR VAULT CLOSED', 'Open 19:00 to 23:00'); return; }
    if (!free && !charge(this.game, PAY.petty, 'gear vault entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.phase = 'crack'; this.vaults = 0; this.alarmed = false; this.timeLeft = RUN_TIME;
    this.doorPause = 0; this.finishing = false; this.wasTurning = false;
    this.ensureCar();
    this.resetGears();
    this.gateRing.setVisible(false);
    this.game.bus.emit('mission', { kind: 'start', id: 'gear-vault', text: 'Turn the gears' });
    this.game.hud.toast('GEAR VAULT', `Hold E to turn a gear. Stop on the gold notch. ${RUN_TIME / 60} minutes.`);
  }

  private ensureCar() {
    if (this.car && !this.car.destroyed) return;
    const kind = 'muscle' in VEHICLE_SPECS ? 'muscle' : 'sports';
    this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 10, this.gy + 0.9, CZ + 6), Math.PI / 2, 0x8a1f1f);
    this.car.input.handbrake = true;
  }
  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  private openVault(alarm: boolean) {
    this.vaults++;
    this.doorTarget = 1; this.doorPause = 1.4; this.finishing = this.vaults >= 3;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'gear vault' });
    this.play(alarm ? '/assets/audio/kenney-interface-sounds/confirmation_001.ogg' : '/assets/audio/kenney-interface-sounds/bong_001.ogg');
    if (alarm) {
      this.alarmed = true;
      try { this.game.wanted.addHeat(20); } catch { /* wanted optional */ }
      this.game.hud.toast('ALARM!', `Turned past the notch. +${PAY.petty} dollars, 20 heat.`);
    } else {
      this.game.hud.toast('VAULT OPEN', `Meshed! +${PAY.petty} dollars. ${this.vaults}/3 vaults.`);
    }
  }

  private resetRun() {
    this.phase = 'idle'; this.doorTarget = 0; this.doorPause = 0; this.finishing = false;
    this.wasTurning = false; this.vaults = 0; this.alarmed = false;
    this.gateRing.setVisible(false);
    for (const g of this.gears) g.marker.setVisible(false);
    this.updateSelRing();
    this.setHud('');
  }

  private endRun(success: boolean) {
    if (this.phase === 'idle') return;
    if (success) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'gear vault heist' });
      let bonus = '';
      if (!this.alarmed) { this.game.bus.emit('cash', { amount: PAY.score, reason: 'gear vault clean' }); bonus = ` Clean bonus +${PAY.score} dollars.`; }
      this.game.hud.toast('HEIST BANKED', `+${PAY.heist} dollars.${bonus}`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'gear-vault', text: 'heist banked' });
    } else {
      this.game.hud.toast('HEIST LOST', 'The vault stays shut this time.');
      this.game.bus.emit('mission', { kind: 'fail', id: 'gear-vault', text: 'run lost' });
    }
    this.resetRun();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dcx = cam.x - CX, dcz = cam.z - CZ;
    if (dcx * dcx + dcz * dcz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.updateDoor();
    const p = this.game.player.position;
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= 19 && hour < 23;
    this.hourAcc += d;
    if (this.hourAcc >= 1) {
      this.hourAcc = 0;
      if (open) this.ensureCar(); else if (this.phase === 'idle') this.removeCar();
    }
    if (this.phase === 'idle') {
      if (open && !this.game.player.vehicle && !this.game.dead && (p.x - CX + 6) ** 2 + (p.z - CZ - 3) ** 2 < 30) {
        (this.game as any).interact?.offer({
          id: 'gear-vault-entry', x: CX - 6, y: this.gy + 1, z: CZ + 3, r: 4.5, priority: 3,
          label: `Gear Vault - ${PAY.petty} dollars entry`,
          act: () => this.beginRun(false),
        });
      }
      if (open && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 14400) this.game.frameBlips.push(this.blip);
      this.setHud('');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endRun(false); return; }
    if (this.phase === 'getaway') {
      this.gateRing.setVisible(true);
      this.game.frameBlips.push(this.gateBlip);
      this.setHud(`GETAWAY - drive to the gate - ${Math.ceil(this.timeLeft)}s`);
      if (this.game.player.vehicle && (p.x - GATE.x) ** 2 + (p.z - GATE.z) ** 2 < 20) this.endRun(true);
      return;
    }
    // crack phase
    if (this.doorPause > 0) {
      this.doorPause -= d;
      if (this.doorPause <= 0) {
        this.doorTarget = 0;
        if (this.finishing) { this.phase = 'getaway'; this.game.hud.toast('ALL THREE VAULTS', 'Drive the getaway car to the gate!'); }
        else this.resetGears();
      }
      this.setHud(`VAULT ${Math.min(this.vaults + 1, 3)}/3 - ${Math.ceil(this.timeLeft)}s`);
      return;
    }
    const nearRig = (p.x - CX) ** 2 + (p.z - (CZ - 3.5)) ** 2 < 49 && !this.game.player.vehicle && !this.game.dead;
    if (this.game.input.pressed('KeyA')) { this.sel = (this.sel + 2) % 3; this.updateSelRing(); }
    if (this.game.input.pressed('KeyD')) { this.sel = (this.sel + 1) % 3; this.updateSelRing(); }
    for (let i = 0; i < this.gears.length; i++) {
      if ((p.x - this.gears[i].x) ** 2 + (p.z - (RIG_Z + 1.6)) ** 2 < 12) { if (this.sel !== i) { this.sel = i; this.updateSelRing(); } break; }
    }
    if (nearRig) {
      (this.game as any).interact?.offer({
        id: 'gear-vault-turn', x: this.gears[this.sel]?.x ?? CX, y: this.gy + 2, z: RIG_Z, r: 6, priority: 3,
        label: `Turn gear ${this.sel + 1} - stop on the gold notch`,
        act: () => { this.tapTimer = 0.4; },
      });
    }
    this.tapTimer = Math.max(0, this.tapTimer - d);
    const wantTurn = nearRig && (this.game.input.down('KeyE') || this.tapTimer > 0);
    const g = this.gears[this.sel];
    if (wantTurn && g && !g.meshed) {
      g.angle += TURN_RATE * d;
      g.mesh.rotation.z = -g.angle;
      if (g.angle >= g.target + OVER) { this.openVault(true); return; }
    }
    if (this.wasTurning && !wantTurn && g && !g.meshed && Math.abs(g.angle - g.target) < WINDOW) {
      g.angle = g.target; g.meshed = true; g.mesh.rotation.z = -g.angle;
      g.marker.setColor(0x3cdc5a);
      this.play('/assets/audio/kenney-interface-sounds/click_001.ogg');
      if (this.gears.every((x) => x.meshed)) this.openVault(false);
      else this.game.hud.toast(`GEAR ${this.sel + 1} MESHED`, `${this.gears.filter((x) => x.meshed).length}/3 gears locked.`);
    }
    this.wasTurning = wantTurn;
    const turning = wantTurn && g && !g.meshed;
    this.setHud(turning ? `TURNING GEAR ${this.sel + 1} - release on the gold notch` : `GEAR ${this.sel + 1}/3 - VAULT ${this.vaults + 1}/3 - ${Math.ceil(this.timeLeft)}s`);
  }

  updateDoor() {
    if (this.doorOpen === this.doorTarget) return;
    this.doorOpen += Math.sign(this.doorTarget - this.doorOpen) * 0.03;
    if ((this.doorTarget > this.doorOpen && this.doorOpen > this.doorTarget) || Math.abs(this.doorOpen - this.doorTarget) < 0.03) this.doorOpen = this.doorTarget;
    this.door.rotation.y = -this.doorOpen * 1.8;
  }

  debug() {
    return {
      active: this.phase !== 'idle', visible: this.group.visible, phase: this.phase,
      vaults: this.vaults, alarmed: this.alarmed, sel: this.sel, timeLeft: Math.ceil(this.timeLeft),
      gears: this.gears.length, open: this.game.gfx.timeOfDay >= 19 && this.game.gfx.timeOfDay < 23,
    };
  }

  dispose() {
    this.disposed = true;
    this.removeCar();
    for (const g of this.gears) g.marker.remove();
    this.selRing.remove(); this.gateRing.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.lootMat.dispose();
    this.hud?.remove();
    delete (this.game as any).gearVaultHeist;
  }
}
