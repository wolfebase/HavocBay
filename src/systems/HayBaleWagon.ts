import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 1300, CZ = 100;                 // stall on the farm track, 12 m off the 1312 road line
const NEAR = 300;
const OPEN_H = 9, CLOSE_H = 17;
const RUN_TIME = 240, GOAL = 5, PENALTY = 10;
const SPEED = 6;                           // wagon loop speed, m/s
const FLIGHT = 0.55;                       // bale arc time, s
const REACH = 48;                          // longest throw from the stall, m
const HIT_R = 4.2;                         // wagon must be this close to the led point on landing
const SPIN_EVERY = 30, SPIN_LEN = 1.4;     // wagon spins in place: throws during a spin miss
const AX = 1252, BX = 1292, AZ = 108, BZ = 132; // field loop rectangle (12 m+ clear of roads at 1230/1312, 82/164)
const PERIM = 2 * ((BX - AX) + (BZ - AZ));

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);

export class HayBaleWagon implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private wagonGroup = new THREE.Group();  // fallback local wagon only
  private disposed = false;
  private running = false;
  private wagon: Vehicle | null = null;
  private fallback = false;
  private gy = 0;
  private s = 0;                           // distance along the loop
  private spinT = 0; private spinNext = SPIN_EVERY;
  private hits = 0;
  private timeLeft = RUN_TIME;
  private flyT = -1;                       // <0 idle, else 0..1 bale in the air
  private flyFrom = { x: 0, y: 0, z: 0 };
  private flyTx = 0; private flyTz = 0; private flyShort = false;
  private startRing: InstHandle | null = null;
  private flyH: InstHandle | null = null;
  private aimH: InstHandle | null = null;  // ring where the led bale will land
  private baleBatch: InstBatch | null = null;   // supply stack beside the stall
  private loaded: InstHandle[] = [];       // bales stacked on the wagon
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).hayBaleWagon = this;
    this.group.name = 'hay-bale-wagon';
    this.game.gfx.scene.add(this.group);
    try { this.gy = this.game.city?.heightAt?.(CX, CZ) ?? 0; } catch { this.gy = 0; }
    if (!Number.isFinite(this.gy)) this.gy = 0;
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy(): boolean { return this.running; }

  /** Point + heading (yaw, forward +Z) at distance s along the field loop. */
  private posAt(s: number, out: { x: number; z: number; yaw: number }) {
    const d = ((s % PERIM) + PERIM) % PERIM;
    const w = BX - AX, h = BZ - AZ;
    if (d < w) { out.x = AX + d; out.z = AZ; out.yaw = Math.PI / 2; }
    else if (d < w + h) { out.x = BX; out.z = AZ + (d - w); out.yaw = 0; }
    else if (d < 2 * w + h) { out.x = BX - (d - w - h); out.z = BZ; out.yaw = -Math.PI / 2; }
    else { out.x = AX; out.z = BZ - (d - 2 * w - h); out.yaw = Math.PI; }
  }

  private build() {
    props.add(this.group, 'stall', { x: CX, z: CZ, rotY: Math.PI, text: 'HAY\nBALES', color: 0xe8b832 });
    props.add(this.group, 'neon', { x: CX + 2, y: 4.2, z: CZ + 1, rotY: Math.PI, text: 'HAY', color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX + 4.5, z: CZ + 1, rotY: -0.3, color: 0xe8b832 });
    props.add(this.group, 'lamp', { x: CX - 4, z: CZ + 1, color: 0xffd23f });
    props.add(this.group, 'barrier', { x: CX - 7, z: CZ + 1, rotY: 0.15, color: 0xff7a1a });
    this.startRing = inst.add('ring', { x: CX, y: this.gy + 0.05, z: CZ, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.flyH = inst.add('box', { x: CX, y: 1.2, z: CZ, color: 0xe8b832, owner: this.group, visible: false });
    this.flyH.setTRS(CX, 1.2, CZ, 0.85, 0.6, 0.85);
    this.aimH = inst.add('ringThin', { x: CX, y: this.gy + 0.05, z: CZ, scale: 2, color: 0x3cdc5a, owner: this.group, visible: false });
    this.baleBatch = inst.batch('box', GOAL, { owner: this.group, base: new THREE.Matrix4().makeScale(0.85, 0.6, 0.85), color: 0xe8b832 });
    this.layoutBales();
    for (let i = 0; i < GOAL; i++) {
      const h = inst.add('box', { x: CX, y: 1.4, z: CZ, color: 0xe8b832, owner: this.group, visible: false });
      h.setTRS(CX, 1.4, CZ, 0.85, 0.6, 0.85);
      this.loaded.push(h);
    }
    this.wagonGroup.name = 'hay-bale-wagon-fallback';
    this.wagonGroup.visible = false;
    this.group.add(this.wagonGroup);
  }

  private layoutBales() {
    if (!this.baleBatch) return;
    for (let i = 0; i < GOAL; i++) {
      _m.makeTranslation(CX - 2.2 + (i % 3) * 1.05, this.gy + 0.3 + Math.floor(i / 3) * 0.62, CZ + 2.6);
      this.baleBatch.setMatrixAt(i, _m);
      this.baleBatch.setColorAt(i, _c.set(0xe8b832));
    }
    this.baleBatch.count = Math.max(0, GOAL - this.hits);
  }

  private buildFallbackWagon() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(g);
    };
    add(2.2, 1.1, 3.6, 0, 0.9, -0.4);       // tractor body
    add(1.9, 0.9, 1.2, 0, 1.75, -1.1);      // cab
    add(2.6, 0.5, 2.6, 0, 1.35, 1.5);       // flat wagon bed
    add(2.6, 0.7, 0.15, 0, 1.7, 2.7);       // wagon tailgate
    const geo = mergeGeometries(parts, false);
    if (!geo) return;
    parts.forEach((g) => g.dispose());
    this.myGeos.push(geo);
    const body = new THREE.Mesh(geo, mats.std({ color: 0xd8322a, roughness: 0.6, metalness: 0.2 }));
    body.castShadow = false;
    const cab = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.7, 1.0), mats.basic({ color: 0x9adfff }));
    cab.position.set(0, 1.8, -1.1); cab.castShadow = false;
    this.myGeos.push(cab.geometry as THREE.BufferGeometry);
    this.wagonGroup.add(body, cab);
  }

  private ensureWagon() {
    if (this.wagon || this.fallback || !this.open()) return;
    if (typeof this.game.spawnVehicle === 'function' && 'tractor' in VEHICLE_SPECS) {
      try {
        const p = { x: 0, z: 0, yaw: 0 }; this.posAt(this.s, p);
        this.wagon = this.game.spawnVehicle('tractor', new THREE.Vector3(p.x, this.gy + 0.9, p.z), p.yaw, 0xd8322a);
        this.wagon.input.handbrake = true; this.wagon.driver = null; (this.wagon as any)._noSleep = true;
        return;
      } catch { this.wagon = null; }
    }
    if (!this.wagonGroup.children.length) this.buildFallbackWagon();
    this.fallback = true; this.wagonGroup.visible = true;
  }

  private clearWagon() {
    if (this.wagon && !this.wagon.destroyed && this.game.player?.vehicle !== this.wagon) {
      try { this.game.removeVehicle(this.wagon); } catch { /* gone */ }
    }
    this.wagon = null; this.fallback = false; this.wagonGroup.visible = false;
    for (const h of this.loaded) h.setVisible(false);
  }

  start() {
    if (this.running || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('HAY WAGON CLOSED', `Open ${OPEN_H}:00 to ${CLOSE_H}:00`); return; }
    this.running = true; this.hits = 0; this.timeLeft = RUN_TIME; this.flyT = -1;
    this.spinT = 0; this.spinNext = SPIN_EVERY;
    this.ensureWagon();
    this.layoutBales();
    this.game.bus.emit('mission', { kind: 'start', id: 'hay-bale-wagon', text: 'Land 5 bales in the moving wagon' });
    this.game.hud.toast('HAY BALE WAGON', 'Lead the wagon - toss at where it will be');
  }

  stop(win: boolean) {
    if (!this.running) return;
    this.running = false; this.flyT = -1;
    this.flyH?.setVisible(false); this.aimH?.setVisible(false);
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'hay bale wagon' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'hay-bale-wagon' });
      this.game.hud.toast('WAGON FULL', `+${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'hay-bale-wagon' });
      this.game.hud.toast('OUT OF TIME', 'The wagon rolled on empty');
    }
    this.setHud('');
  }

  private toss() {
    if (!this.running || this.flyT >= 0 || this.game.player?.vehicle || this.game.dead) return;
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 36) return;
    // Lead: aim at where the wagon will be when the bale lands.
    const lead = this.spinT > 0 ? 0 : SPEED * FLIGHT;
    const target = { x: 0, z: 0, yaw: 0 }; this.posAt(this.s + lead, target);
    this.flyFrom.x = p.x; this.flyFrom.y = this.gy + 1.4; this.flyFrom.z = p.z;
    this.flyTx = target.x; this.flyTz = target.z;
    this.flyShort = Math.hypot(target.x - p.x, target.z - p.z) > REACH || this.spinT > 0;
    this.flyT = 0;
    this.flyH?.setVisible(true);
    this.aimH?.setVisible(true);
    this.aimH?.set(target.x, this.gy + 0.06, target.z, 2);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(p.x, 1, p.z) });
    if (this.flyShort) this.game.hud.toast('TOO FAR', `Bale falls short - wait for the wagon`);
  }

  private stepWagon(d: number) {
    if (!this.wagon && !this.fallback) return;
    const p = { x: 0, z: 0, yaw: 0 };
    if (this.spinT > 0) {
      this.spinT -= d;
      this.posAt(this.s, p);
      p.yaw += Math.sin(this.spinT * 14) * 0.5;   // wagon spins in place
      if (this.running) this.setHud(`WAGON SPINNING - ${this.hits}/${GOAL} - ${Math.max(0, Math.ceil(this.timeLeft))}s`);
    } else {
      this.s += SPEED * d;
      this.posAt(this.s, p);
      this.spinNext -= d;
      if (this.spinNext <= 0 && this.running) { this.spinT = SPIN_LEN; this.spinNext = SPIN_EVERY + Math.random() * 8; this.game.hud.toast('WAGON SPIN', `-${PENALTY} seconds`); this.timeLeft -= PENALTY; }
    }
    if (this.wagon && !this.wagon.destroyed) {
      try {
        _q.setFromAxisAngle(_up, p.yaw);
        this.wagon.body.setTranslation({ x: p.x, y: this.gy + 0.9, z: p.z }, true);
        this.wagon.body.setRotation(_q, true);
        this.wagon.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        this.wagon.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
        this.wagon.input.handbrake = true; this.wagon.input.throttle = 0;
      } catch { /* body gone */ }
    }
    if (this.fallback) {
      this.wagonGroup.visible = true;
      this.wagonGroup.position.set(p.x, this.gy, p.z);
      this.wagonGroup.rotation.y = p.yaw;
    }
    // Loaded bales ride on the bed, in a pyramid.
    const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw), rx = Math.cos(p.yaw), rz = -Math.sin(p.yaw);
    for (let i = 0; i < GOAL; i++) {
      if (i >= this.hits) { this.loaded[i].setVisible(false); continue; }
      const row = Math.floor(i / 3), off = i % 3;
      const lx = (off - 1) * 0.95 + (row ? 0.4 : 0), lz = 1.5 + row * 0.4;
      this.loaded[i].setVisible(true);
      this.loaded[i].setTRS(p.x + fx * lz + rx * lx, this.gy + 1.75 + row * 0.55, p.z + fz * lz + rz * lx, 0.85, 0.6, 0.85, p.yaw);
    }
  }

  private stepFly(d: number) {
    if (this.flyT < 0 || !this.flyH) return;
    this.flyT += d / FLIGHT;
    if (this.flyT >= 1) {
      this.flyT = -1;
      this.flyH.setVisible(false); this.aimH?.setVisible(false);
      const wagon = { x: 0, z: 0, yaw: 0 }; this.posAt(this.s, wagon);
      const landed = !this.flyShort && this.spinT <= 0 && Math.hypot(wagon.x - this.flyTx, wagon.z - this.flyTz) < HIT_R;
      if (landed) {
        this.hits++;
        this.layoutBales();
        this.game.hud.toast('BALE LANDED', `${this.hits}/${GOAL} in the wagon`);
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.flyTx, 1, this.flyTz) });
        if (this.hits >= GOAL) this.stop(true);
      } else {
        this.timeLeft -= PENALTY;
        this.game.hud.toast('BALE MISSED', `-${PENALTY} seconds`);
      }
      return;
    }
    const t = this.flyT;
    const x = this.flyFrom.x + (this.flyTx - this.flyFrom.x) * t;
    const z = this.flyFrom.z + (this.flyTz - this.flyFrom.z) * t;
    const y = this.flyFrom.y + (this.gy + 1.7 - this.flyFrom.y) * t + Math.sin(t * Math.PI) * 1.6;
    this.flyH.setTRS(x, y, z, 0.85, 0.6, 0.85, Math.atan2(this.flyTx - this.flyFrom.x, this.flyTz - this.flyFrom.z));
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    if (this.open() || this.running) this.game.frameBlips.push(this.blip);
    if (this.open() && !this.running) this.ensureWagon();
    if (!this.open() && !this.running && (this.wagon || this.fallback)) this.clearWagon();
    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.stop(false); }
    }
    this.stepWagon(d);
    this.stepFly(d);
    const p = this.game.player?.position;
    if (!p) { this.setHud(''); return; }
    const atStall = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!this.running) {
      if (atStall && onFoot) {
        if (this.open()) {
          (this.game as any).interact?.offer({
            id: 'hay-bale-wagon', x: CX, y: 1, z: CZ, r: 6, priority: 3,
            label: `Start Hay Toss - ${PAY.gig} dollars`,
            act: () => this.start(),
          });
          this.setHud('HAY BALE WAGON - lead the wagon, land 5 bales');
        } else this.setHud(`HAY BALE WAGON - opens ${OPEN_H}:00`);
      } else this.setHud('');
      return;
    }
    if (atStall && onFoot) {
      (this.game as any).interact?.offer({
        id: 'hay-bale-wagon-throw', x: CX, y: 1, z: CZ, r: 6, priority: 4,
        label: this.spinT > 0 ? 'Wagon spinning - wait' : 'Toss bale - lead the wagon',
        act: () => this.toss(),
      });
    }
    if (this.spinT <= 0) this.setHud(`HAY ${this.hits}/${GOAL} - ${Math.max(0, Math.ceil(this.timeLeft))}s`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, hits: this.hits, timeLeft: Math.round(this.timeLeft), open: this.open(), fallback: this.fallback, wagon: this.wagon !== null, spinning: this.spinT > 0 };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.clearWagon();
    this.startRing?.remove(); this.flyH?.remove(); this.aimH?.remove();
    for (const h of this.loaded) h.remove();
    this.loaded.length = 0;
    this.baleBatch?.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).hayBaleWagon;
  }
}
