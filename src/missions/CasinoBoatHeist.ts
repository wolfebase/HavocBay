/**
 * S638 - Casino Boat Finale: the last hand on the water.
 * Starts at a ring on the pier beside the Casino Boat's berth (src/world/CasinoBoat.ts) and is played below deck, in the
 * set of src/world/RoomCasinoBoat.ts: four vaults (two card tables, the bar, the safe room) cracked in order, hold 2 s
 * each, PAY.score per vault; all four also bank PAY.heist. Two cops walk the hall; a catch adds 100 heat (about one
 * star) and costs the most recent cracked vault. The boat waits at the pier until the job is over.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CX, CZ, FY, PIER_Y, casinoBelow, isBelow } from '../world/casinoBelow';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const DURATION = 180; // 3 minutes
const WORK_S = 2; // hold time per vault
const CATCH_R = 2.4;
const COP_SPEED = 1.7;
const START = { x: 289.5, z: 656 }; // on the pier beside the berth

// Vault order below deck, local (lx, lz) of the set - see RoomCasinoBoat.ts.
const VAULTS: { lx: number; lz: number; name: string }[] = [
  { lx: -8.2, lz: -1.4, name: 'North Table Vault' },
  { lx: 4.3, lz: 2.4, name: 'South Table Vault' },
  { lx: 1.4, lz: -6.9, name: 'Bar Safe' },
  { lx: 18.9, lz: -6.7, name: 'Safe Room Strongbox' },
];
// Cop patrol loop round the hall, clear of tables, bar and slots.
const PATROL: [number, number][] = [[-11.6, -4.7], [8.5, -4.7], [8.5, 5.2], [-11.6, 5.2]];

interface Cop {
  model: CharacterModel;
  wp: number;
  lx: number; lz: number;
  catchCd: number;
  alerted: number;
}

export class CasinoBoatHeist implements System {
  static anchor = { x: 320, z: 640, r: 200 };

  private group = new THREE.Group();
  private vaultMeshes: THREE.Mesh[] = [];
  private vaultMats: THREE.MeshStandardMaterial[] = [];
  private ring: InstHandle;
  private blip: Blip = { x: 320, z: 640, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private active = false;
  private berthed = false;
  private timeLeft = 0;
  private cracked = 0; // next vault index
  private boatX = 320; private boatZ = 640;
  private boatSeen = false;
  private cops: Cop[] = [];
  private catchFlash = 0;

  constructor(private game: Game) {
    (game as any).casinoBoatHeist = this;
    this.group.name = 'casino-boat-heist';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);

    const geo = new THREE.BoxGeometry(1.2, 0.9, 0.85);
    for (const v of VAULTS) {
      const m = mats.unique({ color: 0x8a6a2a, roughness: 0.45, metalness: 0.7, emissive: 0xffaa00, emissiveIntensity: 0 });
      this.vaultMats.push(m);
      const mesh = new THREE.Mesh(geo, m);
      mesh.castShadow = false;
      mesh.visible = false;
      this.group.add(mesh);
      this.vaultMeshes.push(mesh);
    }
    this.ring = inst.add('ring', { x: 320, y: 0.1, z: 640, scale: 2.4, color: 0xffd23f, owner: this.group, visible: false });

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You were taken down on deck'); });
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      cracked: this.cracked, timeLeft: Math.ceil(this.timeLeft),
      boatX: +this.boatX.toFixed(1), boatZ: +this.boatZ.toFixed(1),
      cops: this.cops.length, boatSeen: this.boatSeen,
    };
  }

  private toWorld(lx: number, lz: number, out: THREE.Vector3): THREE.Vector3 {
    return out.set(CX + lx, FY, CZ + lz);
  }

  private readBoat() {
    const b = (this.game as any).casinoBoat as { debug?: () => { x: number; z: number; berthed?: boolean } } | undefined;
    const d = b?.debug?.();
    if (!d || !Number.isFinite(d.x) || !Number.isFinite(d.z)) { this.boatSeen = false; return; }
    this.boatSeen = true; this.berthed = d.berthed === true;
    this.boatX = d.x; this.boatZ = d.z;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private ensureCops() {
    if (this.cops.length >= 2) return;
    const defs = [MODELS.man, MODELS.woman];
    for (let i = 0; i < 2; i++) {
      const m = new CharacterModel(defs[i]);
      m.applyLook(randomLook('police', i === 1, () => 0.31 + i * 0.17));
      m.object.visible = false;
      this.group.add(m.object);
      this.cops.push({ model: m, wp: i, lx: PATROL[i][0], lz: PATROL[i][1], catchCd: 0, alerted: 0 });
    }
  }

  private start() {
    if (this.active || !this.boatSeen || this.game.dead || this.game.player.vehicle) return;
    const below = casinoBelow(this.game);
    if (!below) return;
    this.ensureCops();
    below.enter('fore');
    this.active = true; this.timeLeft = DURATION; this.cracked = 0; this.catchFlash = 0;
    for (const c of this.cops) {
      c.wp = this.cops.indexOf(c); c.lx = PATROL[c.wp][0]; c.lz = PATROL[c.wp][1];
      c.catchCd = 0; c.alerted = 0;
      c.model.object.visible = true;
      c.model.play('walk', 0.1);
    }
    for (let i = 0; i < this.vaultMeshes.length; i++) {
      this.vaultMeshes[i].visible = true;
      this.vaultMats[i].color.setHex(0x8a6a2a);
      this.vaultMats[i].emissiveIntensity = 0;
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'casino-boat-heist', text: 'Casino Boat Finale - crack 4 vaults in order' });
    this.game.bus.emit('toast', { big: 'LAST HAND ON THE WATER', small: 'Crack the vaults in order - the deck cops are circling' });
    this.game.bus.emit('crime', { kind: 'casino-boat-heist', heat: 0, position: this.game.player.position.clone() });
  }

  private crack(i: number) {
    if (!this.active || i !== this.cracked) return;
    this.cracked++;
    this.game.bus.emit('cash', { amount: PAY.score, reason: 'casino boat vault' });
    this.game.bus.emit('toast', { big: `VAULT ${i + 1} CRACKED`, small: `+${PAY.score} dollars - ${this.cracked === VAULTS.length ? 'the strongbox is yours' : 'next vault is marked'}` });
    this.vaultMats[i].color.setHex(0x3cdc5a);
    this.vaultMats[i].emissive.setHex(0x3cdc5a);
    this.vaultMats[i].emissiveIntensity = 0.8;
    if (this.cracked >= VAULTS.length) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'casino boat heist' });
      this.end(true, `Heist banked - +${PAY.heist} dollars`);
    }
  }

  private end(won: boolean, msg: string) {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: won ? 'pass' : 'fail', id: 'casino-boat-heist' });
    this.game.bus.emit('toast', { big: won ? 'HEIST BANKED' : 'HEIST FAILED', small: msg });
    for (const m of this.vaultMeshes) m.visible = false;
    for (const c of this.cops) c.model.object.visible = false;
    this.ring.setVisible(false);
    this.setHud('');
  }

  private updateCops(dt: number, pv: THREE.Vector3, tmp: THREE.Vector3) {
    for (const c of this.cops) {
      if (c.catchCd > 0) c.catchCd -= dt;
      if (c.alerted > 0) c.alerted -= dt;
      const target = PATROL[c.wp];
      const dx = target[0] - c.lx, dz = target[1] - c.lz;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.4) {
        c.wp = (c.wp + 1) % PATROL.length;
      } else {
        const step = Math.min(dist, COP_SPEED * dt);
        c.lx += (dx / dist) * step; c.lz += (dz / dist) * step;
        this.toWorld(c.lx, c.lz, tmp);
        c.model.object.rotation.y = Math.atan2(tmp.x - c.model.object.position.x, tmp.z - c.model.object.position.z);
      }
      this.toWorld(c.lx, c.lz, tmp);
      c.model.object.position.set(tmp.x, tmp.y, tmp.z);
      c.model.update(dt);
      // Catch: close to the player while the finale runs.
      if (c.catchCd <= 0 && Math.hypot(pv.x - tmp.x, pv.z - tmp.z) < CATCH_R) {
        c.catchCd = 8; this.catchFlash = 1.2;
        this.game.wanted?.addHeat(100);
        this.game.bus.emit('toast', { big: 'SPOTTED BY DECK COP', small: this.cracked > 0 ? 'A star hotter - and you lose the last vault' : 'A star hotter - they know you are on the deck' });
        if (this.cracked > 0) {
          const lost = --this.cracked;
          this.vaultMats[lost].color.setHex(0x8a6a2a);
          this.vaultMats[lost].emissive.setHex(0xffaa00);
          this.vaultMats[lost].emissiveIntensity = 0;
        }
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: pv.clone() });
      }
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    this.readBoat();
    if (!this.boatSeen) {
      this.group.visible = false;
      if (this.active) this.end(false, 'The boat slipped away');
      return;
    }
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - this.boatX) ** 2 + (cam.z - this.boatZ) ** 2 > 300 * 300;
    if (!this.active && camFar) { this.group.visible = false; return; }
    const p = this.game.player, inside = isBelow(p.position);
    this.group.visible = inside;

    const interact = (this.game as any).interact;
    const tmp = _tmp;

    // Start on the pier while the boat lies at her berth; the job is played below deck, and she waits for it.
    if (!this.active && this.berthed && !inside && !this.game.dead && !p.vehicle && interact?.offer) {
      const d2 = (p.position.x - START.x) ** 2 + (p.position.z - START.z) ** 2;
      if (d2 < 100) {
        interact.offer({
          id: 'casino-boat-heist-start', x: START.x, y: PIER_Y + 1, z: START.z, r: 3.5, priority: 6,
          label: 'Start the Casino Boat Finale - 4 vaults, 3 minutes',
          act: () => this.start(),
        });
      }
    }

    if (!this.active) {
      const far = !this.berthed || inside || (cam.x - START.x) ** 2 + (cam.z - START.z) ** 2 > 90 * 90;
      if (!far) { this.group.visible = true; this.ring.set(START.x, PIER_Y + 0.06, START.z, 2 + Math.sin(this.game.time * 3) * 0.2); this.ring.setColor(0xffd23f); }
      this.ring.setVisible(!far);
      return;
    }

    this.timeLeft -= dt;
    if (this.catchFlash > 0) this.catchFlash -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'The boat sailed on without you'); return; }

    // Place vaults on the deck, in order.
    for (let i = 0; i < VAULTS.length; i++) {
      const v = VAULTS[i];
      this.toWorld(v.lx, v.lz, tmp);
      const mesh = this.vaultMeshes[i];
      mesh.position.set(tmp.x, tmp.y + 0.45, tmp.z);
      if (i === this.cracked) {
        this.vaultMats[i].emissiveIntensity = 0.7 + Math.sin(this.game.time * 5) * 0.4;
        this.blip.x = tmp.x; this.blip.z = tmp.z;
        this.ring.set(tmp.x, tmp.y + 0.05, tmp.z, 2.4 + Math.sin(this.game.time * 4) * 0.25);
        this.ring.setColor(0xffd23f);
        this.ring.setVisible(true);
        // Hold-to-crack offer for the next vault only.
        if (!this.game.dead && !p.vehicle && interact?.offer) {
          interact.offer({
            id: 'casino-boat-heist-vault', x: tmp.x, y: FY + 1, z: tmp.z, r: 2.6, priority: 9, hold: WORK_S,
            label: `Crack ${v.name} (${this.cracked + 1}/4) - ${PAY.score} dollars`,
            act: () => this.crack(this.cracked),
          });
        }
      }
    }
    this.game.frameBlips.push(this.blip);
    this.updateCops(dt, p.position, tmp);

    const cur = VAULTS[this.cracked];
    const d = cur ? Math.round(Math.hypot(p.position.x - CX - cur.lx, p.position.z - CZ - cur.lz)) : 0;
    this.setHud(`CASINO BOAT FINALE - ${Math.ceil(this.timeLeft)} s - vaults ${this.cracked}/4 - next: ${cur ? cur.name : 'done'} - ${inside ? d + ' m' : 'below deck'}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const c of this.cops) this.group.remove(c.model.object);
    this.cops.length = 0;
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.vaultMats.forEach((m) => m.dispose());
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).casinoBoatHeist;
  }
}

const _tmp = new THREE.Vector3();
