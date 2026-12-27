import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const AX = 320, AZ = 700;
const NEAR = 320;
const GATE_COUNT = 5;
const CHASE_LEN = 300;
const FOG_EVERY = 25;
const FOG_LEN = 8;
const GATE_RADIUS = 9;

const _m = new THREE.Matrix4();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class GhostShipChase implements System {
  static anchor = { x: AX, z: AZ, r: 120 };
  private group = new THREE.Group();
  private ship = new THREE.Group();
  private lanterns: THREE.Mesh[] = [];
  private lanternMat: THREE.MeshStandardMaterial;
  private gateRing: InstHandle;
  private gateBeam: InstHandle;
  private startRing: InstHandle;
  private blip: Blip = { x: AX, z: AZ, color: '#8ef2ff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private gateIdx = 0;
  private gateTime = 0;
  private fogT = 0;
  private inFog = false;
  private fogAcc = 0;
  private captain: CharacterModel | null = null;
  private captainCd = 0;
  private shipPos = new THREE.Vector3(AX, 0, AZ);
  private shipYaw = Math.PI;
  private shipSpeed = 0;
  private elapsed = 0;
  private gates: { x: number; z: number }[] = [];
  private lifted = 0;
  private shown = false;

  constructor(private game: Game) {
    (game as any).ghostShipChase = this;
    this.group.name = 'ghost-ship-chase';
    this.ship.name = 'ghost-ship';
    this.group.add(this.ship);
    this.game.gfx.scene.add(this.group);
    this.lanternMat = mats.unique({ color: 0x3a2a10, emissive: 0xffc24a, emissiveIntensity: 2.2, roughness: 0.5 });
    this.buildShip();
    this.buildGates();
    this.gateRing = inst.add('ring', { x: AX, y: 0.15, z: AZ, scale: 3, color: 0x8ef2ff, owner: this.group });
    this.gateBeam = inst.add('beam', { x: AX, y: 0, z: AZ, sx: 1.2, sy: 26, sz: 1.2, color: 0x8ef2ff, owner: this.group });
    this.startRing = inst.add('ringThin', { x: AX, y: 0.15, z: AZ, scale: 4, color: 0xffc24a, owner: this.group });
    this.gateRing.setVisible(false);
    this.gateBeam.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#bdefff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.setHud('');
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endChase(false, 'The captain claims another soul.'); });
    this.group.visible = false;
  }

  private buildShip() {
    const parts: THREE.BufferGeometry[] = [];
    const hull = new THREE.BoxGeometry(5, 2.2, 14).toNonIndexed();
    hull.translate(0, 1.1, 0); parts.push(tint(hull, 0x2b2433));
    const bow = new THREE.ConeGeometry(2.5, 5, 4).toNonIndexed();
    bow.rotateX(Math.PI / 2); bow.rotateY(Math.PI / 4); bow.translate(0, 1.1, 9.5); parts.push(tint(bow, 0x352c42));
    const stern = new THREE.BoxGeometry(5, 3, 3).toNonIndexed();
    stern.translate(0, 2, -6.5); parts.push(tint(stern, 0x2b2433));
    const mast = new THREE.CylinderGeometry(0.18, 0.26, 13, 6).toNonIndexed();
    mast.translate(0, 8, 1); parts.push(tint(mast, 0x4a3a26));
    const sailL = new THREE.BoxGeometry(0.15, 7, 5.4).toNonIndexed();
    sailL.translate(0, 9.5, 1); parts.push(tint(sailL, 0xd8d2c4));
    const sailR = new THREE.BoxGeometry(0.15, 5.5, 4).toNonIndexed();
    sailR.translate(0, 7.5, -5); parts.push(tint(sailR, 0xc9c2b2));
    const rail = new THREE.BoxGeometry(5.2, 0.3, 14.4).toNonIndexed();
    rail.translate(0, 2.3, 0); parts.push(tint(rail, 0x8a6a3a));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, transparent: true, opacity: 0.92 }));
      mesh.castShadow = false; mesh.receiveShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.ship.add(mesh);
    }
    const spots: [number, number, number][] = [[-2.6, 2.6, 6], [2.6, 2.6, 6], [-2.6, 2.6, -6], [2.6, 2.6, -6]];
    const lg = new THREE.SphereGeometry(0.42, 10, 8);
    for (const [x, y, z] of spots) {
      const l = new THREE.Mesh(lg, this.lanternMat);
      l.position.set(x, y, z);
      l.castShadow = false;
      this.ship.add(l);
      this.lanterns.push(l);
    }
  }

  private waterAt(x: number, z: number): boolean {
    try { return this.game.city.isWater(x, z); } catch { return true; }
  }

  private buildGates() {
    const offs: [number, number][] = [[0, 70], [90, 130], [170, 80], [110, 190], [10, 270]];
    for (const [dx, dz] of offs) {
      let x = AX + dx, z = AZ + dz;
      for (let k = 0; k < 24 && !this.waterAt(x, z); k++) { z += 6; x += 2; }
      this.gates.push({ x, z });
    }
  }

  private isNight(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 20 || h < 4;
  }

  private playerOnWater(): boolean {
    const p = this.game.player.position;
    if (this.game.player.vehicle) return true;
    return this.waterAt(p.x, p.z);
  }

  private startChase() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.timeLeft = CHASE_LEN;
    this.gateIdx = 0;
    this.gateTime = 0;
    this.fogT = 0;
    this.inFog = false;
    this.lifted = 0;
    this.elapsed = 0;
    this.captainCd = 0;
    this.shipPos.set(AX, 0, AZ - 20);
    this.shipYaw = 0;
    this.shipSpeed = 6.5;
    this.spawnCaptain();
    this.game.bus.emit('mission', { kind: 'start', id: 'ghost-ship-chase', text: 'Outrun the ghost ship through 5 fog gates' });
    this.game.hud.toast('THE CURSE WAITS', 'Lift all 5 lanterns before the clock runs out');
    this.playCue('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    const m = (this.game as any).music as { setMood?: (m: string) => void } | undefined;
    if (m?.setMood) m.setMood('chase');
    this.showGate();
  }

  private spawnCaptain() {
    if (this.captain) return;
    try {
      const c = new CharacterModel(MODELS.man);
      c.applyLook(randomLook('gang', true, () => 0.31));
      this.captain = c;
      this.group.add(c.object);
      c.whenReady.then(() => c.play('idle', 0)).catch(() => {});
    } catch { this.captain = null; }
  }

  private dropCaptain() {
    if (!this.captain) return;
    this.group.remove(this.captain.object);
    this.captain = null;
  }

  private showGate() {
    const g = this.gates[this.gateIdx];
    if (!g) return;
    this.gateRing.set(g.x, 0.15, g.z, 3);
    this.gateRing.setColor(0x8ef2ff);
    this.gateRing.setVisible(true);
    this.gateBeam.set(g.x, 0, g.z);
    this.gateBeam.setVisible(true);
    this.blip.x = g.x; this.blip.z = g.z;
    this.game.hud.toast(`FOG GATE ${this.gateIdx + 1} OF ${GATE_COUNT}`, 'Hold the lantern offer to lift it');
  }

  private liftGate() {
    if (!this.active) return;
    const g = this.gates[this.gateIdx];
    if (!g) return;
    const fast = this.gateTime < 45;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'ghost lantern lifted' });
    this.game.hud.toast(fast ? 'LANTERN LIFTED - DOUBLE' : 'LANTERN LIFTED', `+${pay} dollars${fast ? ' (under 45 seconds)' : ''}`);
    this.playCue('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.7);
    this.lifted++;
    if (this.inFog) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('LIFTED IN FOG', 'The fog steals 10 seconds');
    }
    this.gateIdx++;
    this.gateTime = 0;
    if (this.gateIdx >= GATE_COUNT) {
      this.endChase(true, 'The curse breaks - the bay is yours tonight.');
    } else {
      this.showGate();
    }
  }

  private endChase(won: boolean, msg: string) {
    if (!this.active) return;
    this.active = false;
    this.gateRing.setVisible(false);
    this.gateBeam.setVisible(false);
    this.dropCaptain();
    this.game.bus.emit('mission', { kind: won ? 'pass' : 'fail', id: 'ghost-ship-chase' });
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'ghost ship chase finished' });
      this.game.hud.toast('CURSE BROKEN', `+${PAY.big} dollars`);
    } else {
      this.game.hud.toast('THE CURSE HOLDS', msg);
    }
    this.setHud('');
  }

  private playCue(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: this.shipPos }); } catch {}
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, gates: this.gates.length, gateIdx: this.gateIdx, lifted: this.lifted, fog: this.inFog };
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - AX, dz = cam.z - AZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    if (!near && !this.active) { if (this.group.visible) this.group.visible = false; return; }
    const night = this.isNight();
    const wantVisible = night && (this.active || near);
    if (this.group.visible !== wantVisible) this.group.visible = wantVisible;
    if (!this.group.visible) { this.setHud(this.active ? '' : 'Ghost ship: 20:00-04:00, open water only'); return; }

    if (!this.active) {
      this.idle(dt);
      return;
    }
    this.chase(dt);
  }

  private idle(dt: number) {
    this.shipSpeed += ((nightSpeed(this.game) - this.shipSpeed) * dt * 0.4);
    this.shipPos.z += Math.sin(this.elapsed * 0.05) * dt * 2;
    this.elapsed += dt;
    this.ship.position.set(this.shipPos.x, Math.sin(this.elapsed * 0.8) * 0.12, this.shipPos.z);
    this.ship.rotation.y = this.shipYaw;
    this.lanternMat.emissiveIntensity = 1.8 + Math.sin(this.elapsed * 3) * 0.6;
    this.startRing.setColor(0xffc24a);
    const p = this.game.player.position;
    if (!this.game.dead && this.playerOnWater() && Math.hypot(p.x - AX, p.z - AZ) < 12) {
      (this.game as any).interact?.offer({
        id: 'ghost-ship-chase-start', x: AX, y: 1, z: AZ, r: 12, priority: 5, vehicleOk: true,
        label: `Chase the ghost ship - ${GATE_COUNT} fog gates`,
        act: () => this.startChase(),
      });
    } else if (Math.hypot(p.x - AX, p.z - AZ) < 40) {
      this.setHud('Board the water near the lantern ring to chase the ghost ship');
    } else {
      this.setHud('');
    }
  }

  private chase(dt: number) {
    this.elapsed += dt;
    this.timeLeft -= dt;
    this.gateTime += dt;
    if (this.timeLeft <= 0) { this.endChase(false, 'Dawn nearly came - the ship vanished into the fog.'); return; }

    this.fogAcc += dt;
    if (this.fogAcc >= 1) {
      this.fogAcc = 0;
      this.fogT += 1;
      if (!this.inFog && this.fogT >= FOG_EVERY) {
        this.inFog = true;
        this.fogT = 0;
        this.game.hud.toast('FOG BANK', 'The ghost ship is hidden for a few seconds');
      } else if (this.inFog && this.fogT >= FOG_LEN) {
        this.inFog = false;
        this.fogT = 0;
      }
    }
    const g = this.gates[this.gateIdx];
    this.blip.x = g ? g.x : this.shipPos.x;
    this.blip.z = g ? g.z : this.shipPos.z;
    this.game.frameBlips.push(this.blip);

    const targetX = g ? g.x : this.shipPos.x, targetZ = g ? g.z : this.shipPos.z;
    const wantYaw = Math.atan2(targetX - this.shipPos.x, targetZ - this.shipPos.z);
    let dy = wantYaw - this.shipYaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    this.shipYaw += dy * Math.min(1, dt * 1.1);
    const spd = 6.5 + this.gateIdx * 0.4;
    this.shipSpeed += (spd - this.shipSpeed) * Math.min(1, dt * 0.5);
    this.shipPos.x += Math.sin(this.shipYaw) * this.shipSpeed * dt;
    this.shipPos.z += Math.cos(this.shipYaw) * this.shipSpeed * dt;
    const ghostVisible = !this.inFog;
    this.ship.visible = ghostVisible;
    this.ship.position.set(this.shipPos.x, Math.sin(this.elapsed * 1.4) * 0.15, this.shipPos.z);
    this.ship.rotation.y = this.shipYaw;
    this.lanternMat.emissiveIntensity = 2.4 + Math.sin(this.elapsed * 5) * 0.9;

    const p = this.game.player.position;
    if (g && Math.hypot(p.x - g.x, p.z - g.z) < GATE_RADIUS) {
      (this.game as any).interact?.offer({
        id: `ghost-gate-${this.gateIdx}`, x: g.x, y: 1, z: g.z, r: GATE_RADIUS, priority: 7, vehicleOk: true, hold: 1.5,
        label: `Lift lantern ${this.gateIdx + 1} of ${GATE_COUNT}`,
        act: () => this.liftGate(),
      });
    }

    if (this.captain) {
      this.captainCd -= dt;
      const o = this.captain.object;
      o.position.set(this.shipPos.x + Math.sin(this.elapsed * 0.7) * 2.2, Math.sin(this.elapsed * 1.4) * 0.15, this.shipPos.z + Math.cos(this.elapsed * 0.7) * 2.2);
      o.rotation.y = this.shipYaw;
      try { this.captain.update(dt); } catch {}
      if (ghostVisible && this.captainCd <= 0 && Math.hypot(p.x - o.position.x, p.z - o.position.z) < 3) {
        this.captainCd = 5;
        this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.game.wanted.addHeat(25);
        this.game.hud.toast('THE CAPTAIN TOUCHED YOU', 'Minus 10 seconds and the law is watching');
      }
    }

    const mm = Math.floor(this.timeLeft / 60);
    const ss = Math.floor(this.timeLeft % 60);
    this.setHud(`Gate ${this.gateIdx + 1}/${GATE_COUNT} - ${this.gateTime < 45 ? 'fast gate bonus live' : ''} - ${mm}:${ss < 10 ? '0' : ''}${ss}${this.inFog ? ' - FOG' : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.dropCaptain();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.lanterns[0]?.geometry) m.geometry.dispose(); });
    if (this.lanterns.length) this.lanterns[0].geometry.dispose();
    this.lanternMat.dispose();
    this.gateRing.remove();
    this.gateBeam.remove();
    this.startRing.remove();
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).ghostShipChase;
  }
}

function nightSpeed(game: Game): number {
  void game;
  return 1.2;
}
