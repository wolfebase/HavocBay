import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Getaway } from './Getaway';

const CX = 105, CZ = -295;
const NEAR = 400;
const OPEN_H = 10, CLOSE_H = 18;
const RUN_TIME = 240;
const HOLD_S = 1.5;
const VAULT_CYCLE = 30;
const VAULT_SHUT_AFTER = 24;
const PENALTY = 10;
const CATCH_R = 3;

const PRESS_OFF: { x: number; z: number }[] = [
  { x: -10, z: -6 }, { x: -3.5, z: 6 }, { x: 3.5, z: -6 }, { x: 10, z: 6 },
];
const WAYPOINTS: { x: number; z: number }[] = [
  { x: CX - 13, z: CZ - 9 }, { x: CX + 13, z: CZ - 9 }, { x: CX + 13, z: CZ + 9 }, { x: CX - 13, z: CZ + 9 },
];

export class MintCoinRun implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // press floor, presses and crates: visible only during a run
  private disposed = false;
  private getaway: Getaway;
  private active = false;
  private runT = 0;
  private idx = 0;
  private elapsed = 0;
  private catchCool = 0;
  private vaultWasShut = false;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private ring!: InstHandle;
  private beam!: InstHandle;
  private vaultMat: THREE.MeshStandardMaterial;
  private trays: THREE.Mesh[] = [];
  private trayGeo: THREE.BoxGeometry;
  private coinMat: THREE.MeshStandardMaterial;
  private guard: CharacterModel;
  private guardWp = 0;
  private guardPos = new THREE.Vector3(WAYPOINTS[0].x, 0, WAYPOINTS[0].z);
  private hud: HTMLDivElement;
  private lastHud = '';
  private lastOpen = false;
  private geos: THREE.BufferGeometry[] = [];
  private geoCache: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[205, -339, 'the blue back door'], [235, -218, 'the parcel shelf']], 100, 'coins');
    (game as any).mintCoinRun = this;
    this.group.name = 'mint-coin-run';
    this.runGroup.name = 'mint-coin-run-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.vaultMat = mats.unique({ color: 0x8a6d2e, roughness: 0.45, metalness: 0.8, emissive: 0xffc83a, emissiveIntensity: 0.6 });
    this.trayGeo = new THREE.BoxGeometry(1.1, 0.14, 0.8);
    this.coinMat = mats.std({ color: 0xe8b83a, roughness: 0.25, metalness: 0.9, emissive: 0xffc83a, emissiveIntensity: 0.35 });
    this.buildKit();
    this.buildVaultDoor();
    for (let i = 0; i < 4; i++) {
      const tray = new THREE.Mesh(this.trayGeo, this.coinMat);
      tray.castShadow = false; tray.receiveShadow = true; tray.visible = false;
      this.group.add(tray); this.trays.push(tray);
    }
    this.guard = new CharacterModel(MODELS.man);
    this.guard.applyLook(randomLook('police', false, () => 0.3));
    this.guard.object.position.copy(this.guardPos);
    this.guard.object.visible = false;
    this.group.add(this.guard.object);
    this.guard.whenReady.then(() => this.guard.play('walk', 0)).catch(() => {});
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group, visible: false });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, scale: 1, sy: 14, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.lastOpen = this.open();
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private shut() { return this.elapsed % VAULT_CYCLE >= VAULT_SHUT_AFTER; }
  private nearCam(max: number) { const c = this.game.gfx.camera.position; return Math.hypot(c.x - CX, c.z - CZ) < max; }

  private addBox(parts: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number) {
    const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
    g.translate(x, y, z); parts.push(g);
  }

  private buildKit() {
    const steel: THREE.BufferGeometry[] = [], dark: THREE.BufferGeometry[] = [], brass: THREE.BufferGeometry[] = [];
    for (const o of PRESS_OFF) {
      const px = CX + o.x, pz = CZ + o.z;
      this.addBox(steel, px, 0.55, pz, 2.6, 1.1, 2.2);
      this.addBox(steel, px, 1.35, pz, 2.2, 0.5, 1.8);
      this.addBox(dark, px + 0.9, 1.85, pz, 0.5, 1.0, 0.5);
      this.addBox(steel, px, 2.45, pz, 1.6, 0.35, 1.2);
      this.addBox(brass, px, 1.62, pz, 0.7, 0.08, 0.7);
      this.addBox(brass, px, 1.1, pz - 1.12, 2.2, 0.35, 0.08);
      this.addBox(dark, px - 0.9, 2.0, pz, 0.3, 0.5, 0.3);
    }
    const floor: THREE.BufferGeometry[] = [];
    this.addBox(floor, CX, 0.03, CZ, 28, 0.06, 24);
    this.addBox(floor, CX, 0.5, CZ - 12.5, 28, 1.0, 0.4);
    this.addBox(floor, CX - 14.2, 0.5, CZ, 0.4, 1.0, 25);
    this.addBox(floor, CX + 14.2, 0.5, CZ, 0.4, 1.0, 25);
    props.add(this.group, 'lamp', { x: CX - 14, z: CZ - 10, rotY: 0 });
    props.add(this.runGroup, 'crates', { x: CX + 13, z: CZ + 10, rotY: 0.4 });
    props.add(this.group, 'sign', { x: CX - 13, z: CZ + 11, rotY: Math.PI / 2, text: 'MINT PRESS', color: 0xb89a55 });
    props.add(this.runGroup, 'barrels', { x: CX + 12, z: CZ - 11, rotY: -0.3, color: 0xb89a55 });
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      this.geoCache.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    };
    mk(steel, mats.std({ color: 0x9aa2a8, roughness: 0.45, metalness: 0.85 }));
    mk(dark, mats.std({ color: 0x4a5056, roughness: 0.55, metalness: 0.8 }));
    mk(brass, mats.std({ color: 0xc9a24a, roughness: 0.3, metalness: 0.9, emissive: 0xffc83a, emissiveIntensity: 0.2 }));
    mk(floor, mats.std({ color: 0x6a6252, roughness: 0.95 }));
  }

  private buildVaultDoor() {
    const geo = new THREE.BoxGeometry(6, 3.4, 0.35);
    this.geoCache.push(geo);
    const door = new THREE.Mesh(geo, this.vaultMat);
    door.position.set(CX, 1.7, CZ + 12.4);
    door.castShadow = false; door.receiveShadow = true;
    this.group.add(door);
    const barGeo = new THREE.BoxGeometry(6.4, 0.25, 0.2);
    this.geoCache.push(barGeo);
    const bar = new THREE.Mesh(barGeo, mats.std({ color: 0x2a2c30, roughness: 0.5, metalness: 0.8 }));
    bar.position.set(CX, 3.35, CZ + 12.4); bar.castShadow = false;
    this.group.add(bar);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private toast(big: string, small: string) { this.game.hud.toast(big, small); }

  private start() {
    if (this.active || !this.open()) return;
    const mint = (this.game as any).mint;
    if (mint && typeof mint.debug === 'function') {
      const d = mint.debug() as { active?: boolean };
      if (d.active) { this.toast('MINT BUSY', 'The mint floor is mid-shift - wait a moment'); return; }
    }
    this.active = true; this.runT = RUN_TIME; this.idx = 0; this.elapsed = 0; this.catchCool = 0; this.vaultWasShut = false;
    for (const t of this.trays) t.visible = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'mint-coin-run', text: 'Scoop 4 coin trays before the vault shuts, then get away' });
    this.game.wanted.addHeat(30);
    this.game.bus.emit('crime', { kind: 'mint-coin-run', heat: 30, position: this.game.player.position.clone() });
    this.toast('COIN RUN', '4 trays in 4 minutes - dodge the guard, mind the vault');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private finish(ok: boolean) {
    this.active = false;
    this.runGroup.visible = false;
    this.ring.setVisible(false); this.beam.setVisible(false);
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'mint coin run' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'mint-coin-run' });
      this.toast('ALL TRAYS BANKED', `${PAY.big} dollars - the presses keep humming`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'mint-coin-run' });
      this.toast('RUN FAILED', 'Time up - the vault crew closes the floor');
    }
    for (const t of this.trays) t.visible = false;
  }

  private scoop(i: number) {
    if (!this.active || i !== this.idx) return;
    if (this.shut()) {
      this.runT -= PENALTY;
      this.catchCool = Math.max(this.catchCool, 0);
      this.toast('VAULT SHUT', `Scoop blocked - minus ${PENALTY} seconds`);
      this.game.shake += 0.02;
      if (this.runT <= 0) this.finish(false);
      return;
    }
    const o = PRESS_OFF[i];
    const tray = this.trays[i];
    tray.position.set(CX + o.x, 1.68, CZ + o.z);
    tray.visible = true;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'mint coin tray' });
    this.game.bus.emit('toast', { big: 'TRAY SCOOPED', small: `${i + 1}/4 - +${PAY.petty} dollars` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX + o.x, 1, CZ + o.z) });
    this.idx++;
    if (this.idx >= PRESS_OFF.length && !this.getaway.on) { this.ring.setVisible(false); this.beam.setVisible(false); this.setHud(''); this.getaway.start(() => this.finish(true), () => this.finish(false)); }
  }

  private patrol(dt: number) {
    const target = WAYPOINTS[this.guardWp];
    const dx = target.x - this.guardPos.x, dz = target.z - this.guardPos.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.6) { this.guardWp = (this.guardWp + 1) % WAYPOINTS.length; return; }
    const sp = this.active ? 2.6 : 1.8;
    this.guardPos.x += (dx / d) * sp * dt;
    this.guardPos.z += (dz / d) * sp * dt;
    this.guard.object.position.set(this.guardPos.x, 0, this.guardPos.z);
    this.guard.object.rotation.y = Math.atan2(dx, dz);
  }

  busy() { return this.active; }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const camFar = !this.nearCam(NEAR);
    this.group.visible = !camFar;
    this.runGroup.visible = this.active;
    const isOpen = this.open();
    if (isOpen !== this.lastOpen) {
      this.lastOpen = isOpen;
      if (!isOpen && this.active) this.finish(false);
      if (!isOpen) this.setHud('THE PRESS YARD - OPEN 10:00-18:00');
      else if (!this.active) this.setHud('');
    }
    if (camFar) { this.setHud(''); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    const mint = (this.game as any).mint;
    const mintBusy = mint && typeof mint.debug === 'function' && (mint.debug() as { active?: boolean }).active === true;

    if (isOpen) {
      this.guard.object.visible = true;
      this.patrol(dt);
      if (this.nearCam(130)) this.guard.update(dt);
    } else {
      this.guard.object.visible = false;
    }

    if (!this.active) {
      if (isOpen && onFoot && !mintBusy && Math.hypot(p.x - CX, p.z - CZ) < 5.5) {
        interact?.offer({
          id: 'mint-coin-run-start', x: CX, y: 1, z: CZ, r: 5.5, priority: 5, hold: 1,
          label: `Start coin run - 4 trays, then get away, ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }

    this.runT -= dt;
    this.elapsed += dt;
    if (this.catchCool > 0) this.catchCool -= dt;
    if (this.runT <= 0) { this.finish(false); return; }

    const shutNow = this.shut();
    if (shutNow && !this.vaultWasShut) this.toast('VAULT SHUTTING', 'Scoops cost 10 seconds until it reopens');
    this.vaultWasShut = shutNow;
    this.vaultMat.emissiveIntensity = shutNow ? 0.1 : 0.6 + Math.sin(this.elapsed * 3) * 0.25;
    this.vaultMat.color.setHex(shutNow ? 0x8a3a2a : 0x8a6d2e);

    const target = PRESS_OFF[this.idx];
    const tx = CX + target.x, tz = CZ + target.z;
    const pulse = 1 + Math.sin(this.elapsed * 5) * 0.08;
    this.ring.set(tx, 0.06, tz, 2.4 * pulse);
    this.ring.setColor(shutNow ? 0xff4444 : 0xffd23f);
    this.ring.setVisible(true);
    this.beam.set(tx, 0, tz, 1.2);
    this.beam.setColor(shutNow ? 0xff4444 : 0xffd23f);
    this.beam.setVisible(true);
    this.blip.x = tx; this.blip.z = tz; this.blip.color = shutNow ? '#ff4444' : '#ffd23f';
    this.game.frameBlips.push(this.blip);

    if (onFoot && Math.hypot(p.x - tx, p.z - tz) < 3.6) {
      interact?.offer({
        id: `mint-coin-run-scoop-${this.idx}`, x: tx, y: 1, z: tz, r: 3.6, priority: 7, hold: HOLD_S,
        label: shutNow ? `Vault shut - scoop anyway? -${PENALTY}s` : `Scoop coin tray ${this.idx + 1}/4 - ${PAY.petty} dollars`,
        act: () => this.scoop(this.idx),
      });
    }

    if (this.catchCool <= 0 && Math.hypot(p.x - this.guardPos.x, p.z - this.guardPos.z) < CATCH_R) {
      this.catchCool = 5;
      this.runT -= PENALTY;
      this.game.wanted.addHeat(20);
      this.game.shake += 0.03;
      this.toast('CAUGHT BY THE GUARD', `Spotted within ${CATCH_R} m - minus ${PENALTY} seconds`);
      if (this.runT <= 0) this.finish(false);
    }

    const vaultLeft = shutNow ? Math.ceil(VAULT_CYCLE - (this.elapsed % VAULT_CYCLE)) : Math.ceil(VAULT_SHUT_AFTER - (this.elapsed % VAULT_CYCLE));
    this.setHud(`COIN RUN ${this.idx}/4 - ${Math.ceil(this.runT)}s left - vault ${shutNow ? 'SHUT' : `open ${vaultLeft}s`} - guard ${Math.round(Math.hypot(p.x - this.guardPos.x, p.z - this.guardPos.z))}m`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, x: CX, z: CZ, open: this.open(),
      trays: this.idx, runT: Math.max(0, Math.round(this.runT)), shut: this.shut(),
      guard: { x: +this.guardPos.x.toFixed(1), z: +this.guardPos.z.toFixed(1) },
    };
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geoCache) g.dispose();
    this.trayGeo.dispose();
    this.vaultMat.dispose();
    this.coinMat.dispose();
    this.ring.remove(); this.beam.remove();
    this.hud?.remove();
    delete (this.game as any).mintCoinRun;
  }
}
