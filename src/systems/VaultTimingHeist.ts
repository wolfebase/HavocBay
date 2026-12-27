import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -464, CZ = -353;
const NEAR = 300;
const HEIST_TIME = 240;
const JAM_TIME = 10;
const SPOT_DIST = 3;
const CRANK_X = CX, CRANK_Z = CZ + 4.2;

export class VaultTimingHeist implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private openDoor = false;
  private meter = 0;
  private paidQuarters = 0;
  private jams = 0;
  private timeLeft = HEIST_TIME;
  private jamLeft = 0;
  private spotCd = 0;
  private pulseAcc = 0;
  private shownGreen: boolean | null = null;
  private doorPivot: THREE.Group | null = null;
  private lampMat: THREE.MeshBasicMaterial | null = null;
  private guard: CharacterModel | null = null;
  private guardWp = 0;
  private blip: Blip = { x: CX, z: CRANK_Z, color: '#3cdc5a', size: 9 };
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private wins = 0;

  private static WAYPOINTS: readonly (readonly [number, number])[] = [
    [CX - 14, CZ - 10], [CX + 14, CZ - 10], [CX + 14, CZ + 10], [CX - 14, CZ + 10],
  ];

  constructor(private game: Game) {
    (game as any).vaultTimingHeist = this;
    this.group.name = 'vault-timing-heist';
    this.game.gfx.scene.add(this.group);
    try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-vault-timing') ?? '{}').wins) || 0; } catch { this.wins = 0; }
    this.buildVault();
    this.buildGuard();
    this.ring = inst.add('ring', { x: CRANK_X, y: 0.06, z: CRANK_Z, scale: 2.2, color: 0x3cdc5a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.fail('Busted - the vault stayed shut'); });
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 22 || h < 4;
  }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) {
    const g = new THREE.BoxGeometry(w, h, d);
    if (yaw) g.rotateY(yaw);
    g.translate(x, y, z);
    parts.push(g.toNonIndexed());
  }

  private buildVault() {
    const parts: THREE.BufferGeometry[] = [];
    this.box(parts, 34, 0.3, 26, CX, -0.15, CZ);
    this.box(parts, 34, 6, 1.2, CX, 3, CZ - 13.6);
    this.box(parts, 34, 6, 1.2, CX, 3, CZ + 13.6);
    this.box(parts, 1.2, 6, 26, CX - 17.6, 3, CZ);
    this.box(parts, 1.2, 6, 26, CX + 17.6, 3, CZ);
    this.box(parts, 34, 0.4, 26, CX, 6.2, CZ);
    this.box(parts, 10, 1.2, 1.6, CX, 4.6, CZ + 14.6);
    this.box(parts, 0.8, 3.6, 0.8, CX - 5.5, 1.8, CZ + 14.6);
    this.box(parts, 0.8, 3.6, 0.8, CX + 5.5, 1.8, CZ + 14.6);
    this.box(parts, 6, 0.5, 1.2, CX - 9, 0.25, CZ + 6);
    this.box(parts, 6, 0.5, 1.2, CX + 9, 0.25, CZ + 6);
    this.box(parts, 1.6, 1.2, 1.6, CX - 12, 0.6, CZ - 8);
    this.box(parts, 1.6, 1.2, 1.6, CX + 12, 0.6, CZ - 8);
    this.box(parts, 0.3, 3.4, 0.3, CX - 15, 1.7, CZ - 11);
    this.box(parts, 0.3, 3.4, 0.3, CX + 15, 1.7, CZ - 11);
    this.box(parts, 0.3, 3.4, 0.3, CX - 15, 1.7, CZ + 11);
    this.box(parts, 0.3, 3.4, 0.3, CX + 15, 1.7, CZ + 11);
    this.box(parts, 4.4, 4.4, 0.6, CX, 2.2, CZ + 6.2);
    this.box(parts, 5.4, 0.4, 1.2, CX, 4.6, CZ + 6.2);
    this.box(parts, 0.9, 1.1, 0.9, CX - 2.2, 0.55, CZ + 4.2);
    this.box(parts, 0.9, 1.1, 0.9, CX + 2.2, 0.55, CZ + 4.2);
    const merged = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    const vault = new THREE.Mesh(merged, mats.std({ color: 0x7d848e, roughness: 0.85, metalness: 0.25 }));
    vault.receiveShadow = true;
    vault.matrixAutoUpdate = false; vault.updateMatrix();
    this.group.add(vault);
    const doorGeo = new THREE.BoxGeometry(3.4, 3.6, 0.35);
    this.myGeos.push(doorGeo);
    const door = new THREE.Mesh(doorGeo, mats.std({ color: 0x3a4a52, roughness: 0.35, metalness: 0.85 }));
    door.position.set(1.7, 0, 0);
    door.castShadow = false;
    this.doorPivot = new THREE.Group();
    this.doorPivot.position.set(CX - 1.7, 1.8, CZ + 6.6);
    this.doorPivot.add(door);
    this.doorPivot.userData.noBatch = true;
    this.group.add(this.doorPivot);
    const lampGeo = new THREE.BoxGeometry(0.5, 0.5, 0.25);
    this.myGeos.push(lampGeo);
    this.lampMat = mats.uniqueBasic({ color: 0x3cdc5a });
    this.myMats.push(this.lampMat);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX, 4.2, CZ + 6.9);
    lamp.matrixAutoUpdate = false; lamp.updateMatrix();
    this.group.add(lamp);
    const crankGeo = new THREE.CylinderGeometry(0.55, 0.55, 0.18, 12);
    this.myGeos.push(crankGeo);
    const crank = new THREE.Mesh(crankGeo, mats.std({ color: 0xc9a227, roughness: 0.35, metalness: 0.7 }));
    crank.rotation.x = Math.PI / 2;
    crank.position.set(CRANK_X, 1.0, CRANK_Z);
    crank.castShadow = false;
    this.group.add(crank);
  }

  private buildGuard() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('police', false, () => 0.31));
    const wp = VaultTimingHeist.WAYPOINTS[0];
    m.object.position.set(wp[0], 0, wp[1]);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.guard = m;
  }

  private period(): number {
    return Math.max(1.1, 2.4 - this.paidQuarters * 0.4);
  }

  private isGreen(): boolean {
    if (!this.active || this.jamLeft > 0) return false;
    const phase = (this.game.time % this.period()) / this.period();
    return phase < 0.5;
  }

  private start() {
    if (this.active || !this.open()) return;
    this.active = true;
    this.openDoor = false;
    this.meter = 0;
    this.paidQuarters = 0;
    this.jams = 0;
    this.timeLeft = HEIST_TIME;
    this.jamLeft = 0;
    this.spotCd = 0;
    this.shownGreen = null;
    if (this.doorPivot) this.doorPivot.rotation.y = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'vault-timing-heist', text: 'Turn the crank only on green - open the vault in 4 minutes' });
    this.game.hud.toast('VAULT TIMING HEIST', 'Green pulse only - a wrong turn jams the door');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private crank() {
    if (!this.active) return;
    if (this.jamLeft > 0) {
      this.game.hud.toast('DOOR JAMMED', `${Math.ceil(this.jamLeft)}s - wait for the lock to clear`);
      return;
    }
    if (this.isGreen()) {
      this.meter = Math.min(100, this.meter + 12.5);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5 });
      const quarter = Math.floor(this.meter / 25);
      if (quarter > this.paidQuarters) {
        this.paidQuarters = quarter;
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'vault quarter turned' });
        this.game.hud.toast(`QUARTER ${quarter}/4`, `+${PAY.petty} dollars - the pulse quickens`);
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
      }
      if (this.meter >= 100) this.finish(true);
    } else {
      this.jams++;
      this.jamLeft = JAM_TIME;
      this.game.hud.toast('WRONG TURN - JAMMED', this.jams >= 3 ? 'Alarm tripped!' : `Door jammed ${JAM_TIME}s - jam ${this.jams}/3`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/back_001.ogg', { volume: 0.5 });
      if (this.jams >= 3) {
        this.game.wanted?.addHeat(150);
        this.fail('Third jam tripped the alarm');
      }
    }
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    if (ok) {
      this.openDoor = true;
      if (this.doorPivot) this.doorPivot.rotation.y = -Math.PI * 0.72;
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'vault timing heist' });
      this.game.wanted?.addHeat(-100);
      this.game.bus.emit('mission', { kind: 'pass', id: 'vault-timing-heist' });
      this.game.hud.toast('VAULT OPEN', `+${PAY.heist} dollars - one star cleared`);
      this.wins++;
      try { localStorage.setItem('havocbay-vault-timing', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'vault-timing-heist' });
    }
  }

  private fail(why: string) {
    this.finish(false);
    this.game.hud.toast('HEIST FAILED', why);
  }

  stop() {
    if (this.active) this.fail('Heist cancelled');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private updateGuard(dt: number) {
    const g = this.guard;
    if (!g) return;
    const wp = VaultTimingHeist.WAYPOINTS[this.guardWp];
    const dx = wp[0] - g.object.position.x, dz = wp[1] - g.object.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) {
      this.guardWp = (this.guardWp + 1) % VaultTimingHeist.WAYPOINTS.length;
      g.play('idle', 0.2);
      return;
    }
    const speed = this.active ? 2.6 : 1.5;
    g.object.position.x += (dx / dist) * speed * dt;
    g.object.position.z += (dz / dist) * speed * dt;
    g.object.rotation.y = Math.atan2(dx, dz);
    g.play('walk', 0.15);
    g.update(dt);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    const playerNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 120 * 120;
    if (playerNear) this.updateGuard(dt);
    if (this.spotCd > 0) this.spotCd -= dt;
    if (this.jamLeft > 0) this.jamLeft -= dt;
    if (this.active) {
      this.pulseAcc += dt;
      if (this.pulseAcc >= 1) {
        this.pulseAcc = 0;
        if (this.spotCd <= 0 && this.guard) {
          const gd = Math.hypot(p.x - this.guard.object.position.x, p.z - this.guard.object.position.z);
          if (gd < SPOT_DIST) {
            this.spotCd = 6;
            this.game.wanted?.addHeat(50);
            this.game.hud.toast('GUARD SPOTTED YOU', '+50 heat - break line of sight');
          }
        }
      }
      const green = this.isGreen();
      if (green !== this.shownGreen) {
        this.shownGreen = green;
        if (this.lampMat) this.lampMat.color.setHex(green ? 0x3cdc5a : 0xff4433);
        this.ring.setColor(green ? 0x3cdc5a : 0xff4433);
      }
      this.ring.set(CRANK_X, 0.06, CRANK_Z, 2.2 + Math.sin(this.game.time * 4) * 0.3);
      this.ring.setVisible(true);
      this.blip.x = CRANK_X; this.blip.z = CRANK_Z;
      this.game.frameBlips.push(this.blip);
      this.setHud(`VAULT ${Math.floor(this.meter)}% - ${this.jamLeft > 0 ? `JAMMED ${Math.ceil(this.jamLeft)}s` : green ? 'GREEN - CRANK NOW' : 'RED - WAIT'} - ${Math.max(0, Math.ceil(this.timeLeft))}s left - jams ${this.jams}/3`);
      if (onFoot && interact && (p.x - CRANK_X) ** 2 + (p.z - CRANK_Z) ** 2 < 16) {
        interact.offer({
          id: 'vault-timing-crank', x: CRANK_X, y: 1, z: CRANK_Z, r: 4, priority: 6, hold: 0.6,
          label: this.jamLeft > 0 ? `Crank jammed - ${Math.ceil(this.jamLeft)}s` : green ? `Turn crank - GREEN - ${Math.floor(this.meter)}%` : `Hold crank - wait for GREEN - ${Math.floor(this.meter)}%`,
          act: () => this.crank(),
        });
      }
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) this.fail('Out of time - the vault stayed shut');
      return;
    }
    if (this.openDoor) {
      this.setHud(playerNear ? 'VAULT OPEN - come back after 22:00 for another run' : '');
      return;
    }
    if (this.open()) {
      this.game.frameBlips.push(this.blip);
      this.setHud(playerNear ? (this.wins > 0 ? `VAULT HEIST - 22:00 to 04:00 - opened ${this.wins}x` : 'VAULT TIMING HEIST - 22:00 to 04:00') : '');
      if (onFoot && interact && (p.x - CRANK_X) ** 2 + (p.z - CRANK_Z) ** 2 < 36) {
        interact.offer({
          id: 'vault-timing-start', x: CRANK_X, y: 1, z: CRANK_Z, r: 4, priority: 5, hold: 1,
          label: `Start vault heist - crank on green - bank ${PAY.heist} dollars`,
          act: () => this.start(),
        });
      }
    } else {
      this.setHud(playerNear ? 'VAULT TIMING HEIST - opens 22:00 to 04:00' : '');
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      meter: Math.floor(this.meter),
      jams: this.jams,
      jammed: this.jamLeft > 0,
      green: this.shownGreen ?? false,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      open: this.open(),
      hasGuard: !!this.guard,
      wins: this.wins,
    };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).vaultTimingHeist;
  }
}
