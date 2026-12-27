import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { props } from '../render/PropKit';
import type { Vehicle } from '../entities/Vehicle';

// Vault front at 179,33 facing west to the street x=164 (15 m east, pavement).
// Ground y 0, flat. Neon Strip: pink, cyan and warm white on dark.
const FX = 179, FZ = 33;
const FAR_M = 300;
const ROUND_SECONDS = 150;
const OPEN_SECONDS = 4.5; // door swings open and shut in this time, then rests shut 1.5 s
const CLOSED_SECONDS = 1.5;
const MAX_TAKES = 8;
const CLOSED_COST = 10;
const CLOSED_HEAT = 15;
const DOOR_OPEN = 1.35; // radians the door swings into the vault

export class CashTruckJackpot implements System {
  static anchor = { x: FX, z: FZ, r: 45 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private doorPivot = new THREE.Group();
  private lampMat = mats.unique({ color: 0x331111, emissive: 0xffd98a, emissiveIntensity: 0.6, roughness: 0.4 });
  private standMat = mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35 });
  private truck: Vehicle | null = null;
  private col: RAPIER.Collider | null = null;
  private active = false;
  private timeLeft = 0;
  private cycleT = 0;
  private doorAngle = 0;
  private takes = 0;
  private pot = 0;
  private cooldown = 0;
  private disposed = false;
  private groupVisible = true;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).cashTruckJackpot = this;
    this.group.name = 'cash-truck-jackpot';
    game.gfx.scene.add(this.group);
    this.buildVault();
    this.buildProps();
    this.spawnTruck();
    this.ring = inst.add('ring', { x: FX - 1.6, y: 0.06, z: FZ, scale: 3, color: 0xff4da6, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'cashtruck', name: 'VAULT SWING', glyph: 'V', bg: '#2b1b3a',
        rows: () => [{ t: 'Vault Swing', s: this.active ? `${this.takes}/${MAX_TAKES} takes - ${Math.ceil(this.timeLeft)}s left, pot ${this.pot}` : `Start for ${PAY.petty} dollars - 8 takes pay ${PAY.gig}`, c: '#ff4da6', act: () => this.start() }],
      });
    }
  }

  private buildVault() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (geo: THREE.BufferGeometry, color: number) => {
      const g = geo.toNonIndexed();
      const n = g.attributes.position.count;
      const cols = new Float32Array(n * 3);
      const c = new THREE.Color(color);
      for (let i = 0; i < n; i++) { cols[i * 3] = c.r; cols[i * 3 + 1] = c.g; cols[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      parts.push(g);
    };
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, color: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); push(g, color);
    };
    const DARK = 0x2e3238, DARKER = 0x1c1f24, PINK = 0xff4da6, CYAN = 0x35e0ff, WARM = 0xffe8b0, STEEL = 0x8a929c;
    // Front slab with a door opening (z 31.3..34.5, height 3.4): two side piers + lintel above the door.
    box(0.6, 5.2, 2.3, FX, 2.6, FZ - 2.85, DARK);       // south pier
    box(0.6, 5.2, 2.3, FX, 2.6, FZ + 2.85, DARK);       // north pier
    box(0.6, 1.8, 3.2, FX, 4.3, FZ - 0.1, DARK);        // lintel over door (z 31.3..34.5)
    // Flanking walls going east, roof slab and a pink roof trim.
    box(4.6, 5.2, 0.5, FX + 2.3, 2.6, FZ - 4.1, DARKER);
    box(4.6, 5.2, 0.5, FX + 2.3, 2.6, FZ + 4.1, DARKER);
    box(5.4, 0.35, 8.8, FX + 2.2, 5.35, FZ, DARKER);
    box(5.4, 0.18, 0.3, FX + 2.2, 5.15, FZ - 4.35, PINK);
    box(5.4, 0.18, 0.3, FX + 2.2, 5.15, FZ + 4.35, PINK);
    // Dark door recess and a cyan door rail along the front.
    box(0.25, 3.4, 3.2, FX - 0.15, 1.7, FZ - 0.1, 0x0b0c0e);
    box(0.18, 0.14, 8.0, FX - 0.42, 3.55, FZ, CYAN);
    box(0.18, 0.14, 8.0, FX - 0.42, 0.35, FZ, STEEL);
    // Warm-white step and pink corner lights (static, part of the merged front).
    box(1.6, 0.18, 4.0, FX - 0.9, 0.09, FZ - 0.1, WARM);
    box(0.3, 0.3, 0.3, FX - 0.45, 4.7, FZ - 3.9, PINK);
    box(0.3, 0.3, 0.3, FX - 0.45, 4.7, FZ + 3.9, PINK);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, this.standMat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Swinging door on a south hinge, opening east into the vault.
    const doorGeo = new THREE.BoxGeometry(0.25, 3.3, 3.2).toNonIndexed();
    const dn = doorGeo.attributes.position.count;
    const dcols = new Float32Array(dn * 3);
    const dc = new THREE.Color(0x3a4149);
    for (let i = 0; i < dn; i++) { dcols[i * 3] = dc.r; dcols[i * 3 + 1] = dc.g; dcols[i * 3 + 2] = dc.b; }
    doorGeo.setAttribute('color', new THREE.BufferAttribute(dcols, 3));
    const door = new THREE.Mesh(doorGeo, this.standMat);
    door.position.set(-0.1, 1.65, 1.6);
    door.castShadow = false;
    const spoke = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.12, 10).rotateZ(Math.PI / 2), this.lampMat);
    spoke.position.set(-0.3, 1.65, 1.6);
    this.doorPivot.add(door, spoke);
    this.doorPivot.position.set(FX - 0.1, 0, FZ - 1.7);
    this.group.add(this.doorPivot);
    // Front lamp above the door: the one moving emissive (unique material).
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.35, 1.2), this.lampMat);
    lamp.position.set(FX - 0.5, 3.85, FZ - 0.1);
    this.group.add(lamp);
    this.col = this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(0.4, 2.6, 4.2).setTranslation(FX, 2.6, FZ));
  }

  private buildProps() {
    props.add(this.group, 'neon', { x: FX - 0.7, y: 4.7, z: FZ, rotY: -Math.PI / 2, text: 'VAULT', color: 0xffe8b0 });
    props.add(this.group, 'lamp', { x: 176.5, z: FZ + 5.5, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: 181, z: FZ - 4.5, rotY: Math.PI / 2, color: 0x35e0ff });
    props.add(this.group, 'stall', { x: 177.5, z: FZ + 5.2, rotY: -Math.PI / 2, text: 'CASH BAGS', color: 0xff4da6 });
    props.add(this.group, 'sign', { x: 176.5, z: FZ - 4.5, rotY: -Math.PI / 2, text: 'SWING\nPAYOUT', color: 0xff4da6 });
    props.add(this.group, 'crates', { x: 181.5, z: FZ + 4.8, rotY: 0.3, color: 0x8a5a3a });
  }

  private spawnTruck() {
    try {
      this.truck = this.game.spawnVehicle('truck', new THREE.Vector3(175.8, 0.9, FZ + 8), Math.PI / 2, 0xd8d8d0);
      this.truck.input.handbrake = true;
    } catch { this.truck = null; }
  }

  private nearDoor(): boolean {
    const p = this.game.player.position;
    return (p.x - (FX - 1.6)) ** 2 + (p.z - FZ) ** 2 < 49;
  }

  private doorOpen(): boolean { return this.doorAngle > 0.35; }

  private start() {
    if (this.disposed || this.active || this.cooldown > 0 || this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'vault swing entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to play`);
      return;
    }
    this.active = true;
    this.timeLeft = ROUND_SECONDS;
    this.cycleT = 0;
    this.takes = 0;
    this.pot = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'cash-truck-jackpot', text: 'Vault Swing - take while the door swings, bank before it shuts' });
    this.game.hud.toast('VAULT SWING', `Take while the door swings - ${MAX_TAKES} takes pay ${PAY.gig} dollars`);
  }

  private take() {
    if (!this.active) return;
    if (this.doorOpen()) {
      this.takes++;
      const gain = PAY.petty + (this.takes - 1) * 10;
      this.pot += gain;
      this.game.hud.toast(`TAKE ${this.takes}/${MAX_TAKES}`, `+${gain} dollars in the pot`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5 }); } catch { /* optional */ }
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - CLOSED_COST);
      try { this.game.wanted.addHeat(CLOSED_HEAT); } catch { /* wanted optional */ }
      this.game.bus.emit('crime', { kind: 'vault-forced', heat: CLOSED_HEAT, position: this.game.player.position.clone() });
      this.game.hud.toast('DOOR SHUT', `Forced - -${CLOSED_COST}s and +${CLOSED_HEAT} heat, no payout`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  private bank() {
    if (!this.active || this.pot <= 0 && this.takes === 0) return;
    const gig = this.takes >= MAX_TAKES;
    const amount = gig ? PAY.gig : this.pot;
    this.active = false;
    this.cooldown = 20;
    this.game.bus.emit('mission', { kind: 'pass', id: 'cash-truck-jackpot' });
    if (amount > 0) this.game.bus.emit('cash', { amount, reason: gig ? 'vault swing jackpot' : 'vault swing pot' });
    this.game.hud.toast(gig ? 'VAULT JACKPOT' : 'POT BANKED', gig ? `${MAX_TAKES} takes - +${PAY.gig} dollars` : `+${amount} dollars`);
    this.takes = 0; this.pot = 0;
  }

  private expire() {
    const gig = this.takes >= MAX_TAKES;
    this.active = false;
    this.cooldown = 20;
    this.game.bus.emit('mission', { kind: gig ? 'pass' : 'fail', id: 'cash-truck-jackpot' });
    if (gig) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'vault swing jackpot' });
      this.game.hud.toast('VAULT JACKPOT', `${MAX_TAKES} takes - +${PAY.gig} dollars`);
    } else {
      this.game.hud.toast('DOOR SHUT FOR GOOD', 'Time up - pot lost, bank before it shuts');
    }
    this.takes = 0; this.pot = 0;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - FX, dz = cam.z - FZ;
    const near = dx * dx + dz * dz < FAR_M * FAR_M;
    if (this.groupVisible !== near) { this.groupVisible = near; this.group.visible = near; }
    if (!near) return;
    const d = Math.min(dt, 0.05);
    if (this.cooldown > 0) this.cooldown -= d;
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.expire(); return; }
      this.cycleT += d;
      const period = OPEN_SECONDS + CLOSED_SECONDS;
      const phase = this.cycleT % period;
      const next = phase < OPEN_SECONDS ? Math.sin((Math.PI * phase) / OPEN_SECONDS) * DOOR_OPEN : 0;
      if (Math.abs(next - this.doorAngle) > 0.001) this.doorAngle = next;
      this.doorPivot.rotation.y = this.doorAngle;
      const glow = 0.6 + (this.doorOpen() ? 2.2 : 0.4) + Math.sin(this.game.time * 6) * 0.35;
      if (Math.abs(this.lampMat.emissiveIntensity - glow) > 0.01) this.lampMat.emissiveIntensity = glow;
      this.setHud(`VAULT SWING ${this.takes}/${MAX_TAKES} - pot ${this.pot} - ${Math.ceil(this.timeLeft)}s - ${this.doorOpen() ? 'TAKE NOW' : 'DOOR SHUT'}`);
      if (!this.game.player.vehicle && !this.game.dead && this.nearDoor()) {
        (this.game as any).interact?.offer({
          id: 'vault-swing-take', x: FX - 1.6, y: 1, z: FZ, r: 5, priority: 4,
          label: this.doorOpen() ? `Take cash - ${this.takes + 1}/${MAX_TAKES}` : 'Force the shut door - -10s',
          act: () => this.take(),
        });
        if (this.takes > 0) {
          (this.game as any).interact?.offer({
            id: 'vault-swing-bank', x: FX - 1.6, y: 1, z: FZ, r: 5, priority: 3,
            label: `Bank pot - ${this.pot} dollars`,
            act: () => this.bank(),
          });
        }
      }
      return;
    }
    // At rest the door stays shut and the lamp idles warm.
    if (this.doorAngle !== 0) { this.doorAngle = 0; this.doorPivot.rotation.y = 0; }
    if (Math.abs(this.lampMat.emissiveIntensity - 0.6) > 0.01) this.lampMat.emissiveIntensity = 0.6;
    this.setHud('');
    if (!this.game.player.vehicle && !this.game.dead && this.cooldown <= 0 && this.nearDoor()) {
      (this.game as any).interact?.offer({
        id: 'vault-swing-start', x: FX - 1.6, y: 1, z: FZ, r: 5, priority: 3,
        label: `Start vault swing - ${PAY.petty} dollars, ${MAX_TAKES} takes pay ${PAY.gig} dollars`,
        act: () => this.start(),
      });
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, takes: this.takes, pot: this.pot, timeLeft: Math.ceil(this.timeLeft), doorAngle: this.doorAngle };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.truck && !this.truck.destroyed && this.game.player.vehicle !== this.truck) {
      try { this.game.removeVehicle(this.truck); } catch { /* already gone */ }
    }
    this.truck = null;
    if (this.col) { try { this.game.world.removeCollider(this.col, false); } catch { /* already gone */ } this.col = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ring.remove();
    this.hud?.remove();
    this.lampMat.dispose();
    delete (this.game as any).cashTruckJackpot;
  }
}
