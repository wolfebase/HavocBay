import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { dress, type Herd } from '../render/AnimalKit';

// The fun is: a choice with a nose. Fruit pays cash and is quiet; gold pays
// double but the guard dog sniffs gold sacks. Fill sacks with fruit at the
// trees, swap in gold only while the dog is away, and deposit four sacks at
// the stall. A sniff costs 10 heat and 10 seconds; a dog sighting costs 10 s.
// On foot, 21:00-03:00, on a gentle west slope.
const CX = -1090, CZ = -896; // stall, 12 m off the country road
const GOLD_X = -1106, GOLD_Z = -908; // gold cache, west of the trees
const NEAR = 300;
const RUN_S = 300;
const NEED = 4;
const FRUIT_PAY = 1250; // 4 x fruit = PAY.heist; gold doubles a sack
const PENALTY_S = 10;
const SNIFF_R = 7; // dog nose range
const SIGHT_R = 12; // dog sighting range
const CHECK_S = 1; // sniff check 1 Hz, only in a raid
const OPEN_H = 21, CLOSE_H = 3; // wraps midnight

const TREES: { x: number; z: number }[] = [
  { x: CX - 12, z: CZ - 8 }, { x: CX - 6, z: CZ - 14 }, { x: CX + 2, z: CZ - 12 },
  { x: CX + 10, z: CZ - 7 }, { x: CX + 14, z: CZ + 2 }, { x: CX - 4, z: CZ + 4 },
];
// Dog patrol waypoints, looping around the orchard.
const WAYPOINTS: { x: number; z: number }[] = [
  { x: CX + 20, z: CZ - 14 }, { x: CX + 6, z: CZ + 14 }, { x: CX - 16, z: CZ + 12 }, { x: CX - 20, z: CZ - 6 },
];

const _m = new THREE.Matrix4();

export class NightOrchardRaid implements System {
  private realHerd: Herd | null = null; // real animals, see docs/COOKBOOK.md R24
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private groundY = 40.9;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];

  private dog!: THREE.Group;
  private dogBody!: THREE.Mesh;
  private canopy!: InstBatch;
  private fruitOrbs!: InstBatch;
  private goldBars!: InstBatch;
  private sack: InstHandle | null = null;
  private startRing: InstHandle | null = null;
  private goldRing: InstHandle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  private running = false;
  private starting = false;
  private left = RUN_S;
  private sacks = 0; // deposited
  private fruitSacks = 0;
  private goldSacks = 0;
  private carrying: 'none' | 'fruit' | 'gold' = 'none';
  private dogX = WAYPOINTS[0].x;
  private dogZ = WAYPOINTS[0].z;
  private dogYaw = 0;
  private dogWp = 0;
  private dogPause = 0;
  private checkAcc = 0;
  private sightCd = 0;
  private sniffCd = 0;

  constructor(private game: Game) {
    (game as any).nightOrchardRaid = this;
    this.group.name = 'night-orchard-raid';
    this.game.gfx.scene.add(this.group);
    this.groundY = this.heightAt(CX, CZ);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private heightAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 40.9;
  }

  private build() {
    const gy = this.groundY;
    props.add(this.group, 'stall', { x: CX, y: gy, z: CZ, rotY: Math.PI / 2, text: 'ORCHARD', color: 0x2f8f5b });
    props.add(this.group, 'crates', { x: CX - 3.2, y: gy, z: CZ - 2.2, rotY: 0.4, color: 0x8a6a40 });
    props.add(this.group, 'neon', { x: CX + 1, y: gy + 3.6, z: CZ + 2.2, text: 'ORCHARD', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX + 3.4, y: gy, z: CZ + 2.4, color: 0xffd98a });
    props.add(this.group, 'crates', { x: GOLD_X, y: this.heightAt(GOLD_X, GOLD_Z), z: GOLD_Z, rotY: -0.5, color: 0xb8a23a });
    props.add(this.group, 'barrels', { x: CX + 4.6, y: gy, z: CZ - 2.4, color: 0x5a7a3a });

    // Tree trunks: one merged mesh, six trees, canopy in one batch below.
    const parts: THREE.BufferGeometry[] = [];
    for (const t of TREES) {
      const g = new THREE.CylinderGeometry(0.22, 0.32, 3.2, 6).toNonIndexed();
      g.translate(t.x, this.heightAt(t.x, t.z) + 1.6, t.z);
      parts.push(g);
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.myGeos.push(merged);
      const trunks = new THREE.Mesh(merged, mats.std({ color: 0x5a4028, roughness: 0.9 }));
      trunks.castShadow = false;
      this.group.add(trunks);
    }
    this.canopy = inst.batch('sphere', TREES.length, { owner: this.group, base: new THREE.Matrix4().makeScale(2.4, 1.9, 2.4), color: 0x3d7a2e });
    this.fruitOrbs = inst.batch('orb', TREES.length * 2, { owner: this.group, base: new THREE.Matrix4().makeScale(0.28, 0.28, 0.28), color: 0xff7a2a });
    TREES.forEach((t, i) => {
      const y = this.heightAt(t.x, t.z);
      _m.makeScale(2.4, 1.9, 2.4); _m.setPosition(t.x, y + 4.4, t.z);
      this.canopy.setMatrixAt(i, _m);
      for (let k = 0; k < 2; k++) {
        _m.makeScale(0.28, 0.28, 0.28);
        _m.setPosition(t.x + (k === 0 ? -1.1 : 1.1), y + 4.1, t.z + (k === 0 ? 0.8 : -0.7));
        this.fruitOrbs.setMatrixAt(i * 2 + k, _m);
      }
    });
    // Gold bars at the cache, one batch.
    this.goldBars = inst.batch('box', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 0.22, 0.35), color: 0xffd23f });
    const gyy = this.heightAt(GOLD_X, GOLD_Z);
    for (let i = 0; i < 4; i++) {
      _m.makeRotationY(i * 0.3); _m.setPosition(GOLD_X - 0.8 + i * 0.55, gyy + 0.15, GOLD_Z + 0.6);
      this.goldBars.setMatrixAt(i, _m);
    }
    this.startRing = inst.add('ring', { x: CX, y: gy + 0.06, z: CZ, scale: 1.6, color: 0xffd23f, owner: this.group });
    this.goldRing = inst.add('ring', { x: GOLD_X, y: gyy + 0.06, z: GOLD_Z, scale: 1.8, color: 0xffd23f, owner: this.group });
    this.sack = inst.add('box', { x: CX, y: gy + 0.5, z: CZ, sx: 0.7, sy: 0.8, sz: 0.5, color: 0xd8a53a, owner: this.group });
    this.sack.setVisible(false);
    this.buildDog();
  }

  // One procedural dog: merged body, head, ears and tail; no new lights.
  private buildDog() {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(1.25, 0.55, 0.45).toNonIndexed(); body.translate(0, 0.62, 0); parts.push(body);
    const head = new THREE.BoxGeometry(0.5, 0.45, 0.42).toNonIndexed(); head.translate(0.78, 0.85, 0); parts.push(head);
    const snout = new THREE.BoxGeometry(0.3, 0.22, 0.24).toNonIndexed(); snout.translate(1.12, 0.78, 0); parts.push(snout);
    for (const s of [-1, 1]) {
      const ear = new THREE.BoxGeometry(0.14, 0.3, 0.12).toNonIndexed(); ear.translate(0.68, 1.2, s * 0.14); parts.push(ear);
      for (const lx of [-0.45, 0.45]) {
        const leg = new THREE.BoxGeometry(0.13, 0.55, 0.13).toNonIndexed(); leg.translate(lx, 0.28, s * 0.16); parts.push(leg);
      }
    }
    const tail = new THREE.BoxGeometry(0.5, 0.1, 0.1).toNonIndexed(); tail.translate(-0.8, 0.85, 0); parts.push(tail);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    this.dog = new THREE.Group();
    if (geo) {
      this.myGeos.push(geo);
      const mat = mats.unique({ color: 0x9a6a38, roughness: 0.85 });
      this.myMats.push(mat);
      this.dogBody = new THREE.Mesh(geo, mat);
      this.dogBody.castShadow = false;
      this.dog.add(this.dogBody);
    }
    this.dog.position.set(this.dogX, this.heightAt(this.dogX, this.dogZ), this.dogZ);
    this.group.add(this.dog);
    this.realHerd = dress([this.dog], 'dog', { trial: true, owner: this.group, yaw: Math.PI / 2, colors: [0x3a3028] });
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H || h < CLOSE_H;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.running; }
  start() { void this.begin(); }
  stop() { this.end(false); }

  private async begin() {
    if (this.running || this.starting || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('ORCHARD AT REST', `The raid runs ${OPEN_H}:00 to ${CLOSE_H}:00`); return; }
    if (this.game.player?.vehicle) { this.game.hud.toast('ON FOOT ONLY', 'Park the car and raid on foot'); return; }
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      this.starting = true;
      try {
        const pick = await dlg.play([
          { who: 'Marisol', text: 'Fruit pays quiet, gold pays double. But the dog sniffs gold. Swap only when he is away.' },
          { who: 'player', text: 'Four sacks, no nose?', choice: [{ label: `Take the raid - ${PAY.heist} dollars`, value: 'yes' }, { label: 'Not tonight', value: 'no' }] },
        ]);
        if (this.disposed || pick === 'no') { this.starting = false; return; }
      } catch { /* dialogue unavailable: carry on */ }
      this.starting = false;
    }
    if (this.running || this.disposed) return;
    this.running = true; this.left = RUN_S; this.sacks = 0; this.fruitSacks = 0; this.goldSacks = 0;
    this.carrying = 'none'; this.checkAcc = 0; this.sightCd = 0; this.sniffCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'night-orchard-raid', text: `Fill ${NEED} sacks before the dog sniffs gold` });
    this.game.hud.toast('ORCHARD RAID LIVE', `Fill ${NEED} sacks - fruit is quiet, gold pays double`);
    this.sound('bong_001.ogg', CX, CZ);
  }

  private sound(file: string, x: number, z: number) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: 0.5, position: { x, y: this.heightAt(x, z) + 1, z } }); } catch { /* audio optional */ }
  }

  private end(ok: boolean) {
    if (!this.running) return;
    this.running = false;
    this.carrying = 'none';
    this.sack?.setVisible(false);
    this.setHud('');
    const payout = this.fruitSacks * FRUIT_PAY + this.goldSacks * FRUIT_PAY * 2;
    if (ok && payout > 0) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'night-orchard-raid', text: `${this.sacks} sacks - +${payout} dollars` });
      this.game.bus.emit('cash', { amount: payout, reason: 'orchard raid' });
      this.game.hud.toast('ORCHARD HAUL', `+${payout} dollars - ${this.goldSacks} gold, ${this.fruitSacks} fruit`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'night-orchard-raid' });
      if (payout > 0) { this.game.bus.emit('cash', { amount: payout, reason: 'orchard raid (partial)' }); this.game.hud.toast('PARTIAL HAUL', `+${payout} dollars`); }
    }
    this.sound(ok ? 'bong_001.ogg' : 'click_001.ogg', CX, CZ);
  }

  private penalize(label: string, detail: string, heat = 0) {
    this.left = Math.max(0, this.left - PENALTY_S);
    if (heat > 0) { try { this.game.wanted?.addHeat(heat); } catch { /* wanted optional */ } }
    this.game.hud.toast(label, detail);
    this.sound('click_001.ogg', this.dogX, this.dogZ);
    if (this.left <= 0) this.end(false);
  }

  private dogAwayFrom(px: number, pz: number): boolean {
    return Math.hypot(px - this.dogX, pz - this.dogZ) > SIGHT_R;
  }

  // 1 Hz, only in a raid: sniff a gold sack held near the dog.
  private sniffCheck(px: number, pz: number) {
    const dist = Math.hypot(px - this.dogX, pz - this.dogZ);
    if (this.carrying === 'gold' && dist < SNIFF_R && this.sniffCd <= 0) {
      this.sniffCd = 12;
      this.carrying = 'fruit'; // the sack is ransacked back to fruit
      this.sack?.setColor(0xd8a53a);
      try { (this.game as any).pedestrians?.scare?.(this.dogBody?.position ?? this.dog.position, 18); } catch { /* optional */ }
      this.penalize('DOG SNIFFED GOLD!', 'Heat up - minus 10 seconds, sack demoted to fruit', 10);
      return;
    }
    if (this.carrying === 'gold' && dist < SIGHT_R && this.sightCd <= 0) {
      this.sightCd = 12;
      this.penalize('DOG SIGHTING!', `He saw the gold - minus ${PENALTY_S} seconds`);
    }
  }

  private fillFruit() {
    if (!this.running || this.carrying !== 'none') return;
    this.carrying = 'fruit';
    this.sack?.setColor(0xd8a53a);
    this.sack?.setVisible(true);
    this.game.hud.toast('SACK FILLED', 'Fruit in the sack - quiet. Swap for gold only when the dog is away');
    this.sound('bong_001.ogg', CX, CZ);
  }

  private swapGold() {
    if (!this.running || this.carrying !== 'fruit') return;
    const p = this.game.player.position;
    if (this.dogAwayFrom(p.x, p.z)) {
      this.carrying = 'gold';
      this.sack?.setColor(0xffd23f);
      this.game.hud.toast('GOLD SWAPPED IN', 'Double pay - deposit before the dog gets close');
      this.sound('bong_001.ogg', GOLD_X, GOLD_Z);
    } else {
      // Swapping with the nose nearby is a sniff, straight away.
      this.sniffCd = 12;
      this.penalize('DOG SNIFFED GOLD!', 'Too close to swap - heat up, minus 10 seconds', 10);
    }
  }

  private deposit() {
    if (!this.running || this.carrying === 'none') return;
    const isGold = this.carrying === 'gold';
    this.carrying = 'none';
    this.sack?.setVisible(false);
    this.sacks++;
    if (isGold) this.goldSacks++; else this.fruitSacks++;
    this.game.hud.toast(`SACK DEPOSITED ${this.sacks} OF ${NEED}`, isGold ? 'Gold banked - double pay' : 'Fruit banked');
    if (this.sacks >= NEED) this.end(true);
  }

  private stepDog(d: number) {
    this.dogPause -= d;
    if (this.dogPause > 0) return;
    const target = WAYPOINTS[this.dogWp % WAYPOINTS.length];
    const dx = target.x - this.dogX, dz = target.z - this.dogZ;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) {
      this.dogWp++;
      if (this.running && this.carrying === 'gold') this.dogPause = 1.5; // he pauses and looks
      else this.dogPause = 0.6;
      return;
    }
    const speed = this.running && this.carrying === 'gold' ? 2.8 : 2.1;
    this.dogX += (dx / dist) * speed * d;
    this.dogZ += (dz / dist) * speed * d;
    this.dogYaw = Math.atan2(dx, dz) - Math.PI / 2;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const cdx = cam.x - CX, cdz = cam.z - CZ;
    if (cdx * cdx + cdz * cdz > NEAR * NEAR) { this.setHud(''); this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const p = this.game.player?.position;
    const onFoot = !!p && !this.game.player.vehicle && !this.game.dead;
    if (onFoot && this.open()) this.game.frameBlips.push(this.blip);
    this.sightCd = Math.max(0, this.sightCd - d);
    this.sniffCd = Math.max(0, this.sniffCd - d);

    if (onFoot && !this.running && this.open() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'night-orchard-raid', x: CX, y: this.heightAt(CX, CZ) + 1, z: CZ, r: 4, priority: 3,
        label: `Raid the orchard - fill ${NEED} sacks, up to ${PAY.heist * 2} dollars`,
        act: () => void this.begin(),
      });
      this.setHud(`ORCHARD ${OPEN_H}:00-${CLOSE_H}:00 - fruit is quiet, gold pays double`);
    }

    if (this.running && p) {
      this.left -= d;
      if (this.left <= 0) { this.end(false); this.game.hud.toast('OUT OF TIME', 'The orchard went quiet'); }
      else {
        // One offer per place: trees fill fruit, the cache swaps gold, the stall deposits.
        if (this.carrying === 'none') {
          for (const t of TREES) {
            if ((p.x - t.x) ** 2 + (p.z - t.z) ** 2 < 9) {
              (this.game as any).interact?.offer({
                id: 'orchard-fill', x: t.x, y: this.heightAt(t.x, t.z) + 1, z: t.z, r: 3, priority: 4,
                label: 'Fill sack with fruit (quiet)', act: () => this.fillFruit(), hold: 1.5,
              });
              break;
            }
          }
        } else if (this.carrying === 'fruit' && (p.x - GOLD_X) ** 2 + (p.z - GOLD_Z) ** 2 < 16) {
          (this.game as any).interact?.offer({
            id: 'orchard-gold', x: GOLD_X, y: this.heightAt(GOLD_X, GOLD_Z) + 1, z: GOLD_Z, r: 4, priority: 4,
            label: this.dogAwayFrom(p.x, p.z) ? 'Swap in gold (dog away)' : 'Swap in gold (dog near!)',
            act: () => this.swapGold(), hold: 1.2,
          });
        }
        if (this.carrying !== 'none' && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 16) {
          (this.game as any).interact?.offer({
            id: 'orchard-deposit', x: CX, y: this.heightAt(CX, CZ) + 1, z: CZ, r: 4, priority: 4,
            label: `Deposit ${this.carrying} sack (${this.sacks}/${NEED})`, act: () => this.deposit(),
          });
        }
        this.checkAcc += d;
        if (this.checkAcc >= CHECK_S) { this.checkAcc = 0; this.sniffCheck(p.x, p.z); }
        const mins = Math.floor(this.left / 60), secs = Math.floor(this.left % 60);
        const away = this.carrying === 'gold' ? (this.dogAwayFrom(p.x, p.z) ? ' - dog away' : ' - DOG CLOSE') : '';
        this.setHud(`SACKS ${this.sacks}/${NEED} - carrying ${this.carrying}${away} - ${mins}:${secs < 10 ? '0' : ''}${secs}`);
      }
    } else if (!this.running && !this.open()) {
      this.setHud('');
    }

    // Dog always patrols (idle: lazy loop, so the Show spot reads).
    this.stepDog(d);
    if (this.dog) {
      this.dog.position.set(this.dogX, this.heightAt(this.dogX, this.dogZ), this.dogZ);
      this.dog.rotation.y = this.dogYaw;
      if (this.dogBody) this.dogBody.rotation.z = this.dogPause > 0 ? Math.sin(this.game.time * 8) * 0.06 : 0;
    }
    // Sack follows the player while carried.
    if (this.running && this.carrying !== 'none' && this.sack && p) {
      this.sack.setTRS(p.x, this.heightAt(p.x, p.z) + 0.5, p.z, 0.7, 0.8, 0.5);
    }
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, running: this.running,
      sacks: this.sacks, fruitSacks: this.fruitSacks, goldSacks: this.goldSacks,
      carrying: this.carrying, left: Math.round(this.left), open: this.open(),
      dogX: Math.round(this.dogX), dogZ: Math.round(this.dogZ),
    };
  }

  dispose() {
    this.disposed = true;
    this.realHerd?.dispose();
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.canopy?.dispose();
    this.fruitOrbs?.dispose();
    this.goldBars?.dispose();
    this.sack?.remove();
    this.startRing?.remove();
    this.goldRing?.remove();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).nightOrchardRaid;
  }
}
