import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { props } from '../render/PropKit';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

// At rest: only a GULL neon sign and one 2.5 m ring at 176, 217 (pavement east
// of street x = 164, ground y 0). Rail, perch gulls, giant gull, props and the
// car are built once and shown only while a flock chain is live.

const CX = 176, CZ = 217, NEAR = 300; // pavement east of street x = 164, ground y 0
const RUN_S = 120, N_GULLS = 6, WRONG_S = 10;
const PERCH_X = 176;

interface Flyer { group: THREE.Group; wingL: THREE.Mesh; wingR: THREE.Mesh; on: boolean; t: number; sx: number; sy: number; sz: number }

export class SeagullSlalom implements System {
  static anchor = { x: CX, z: CZ, r: 30 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // rail, perch, giant gull, props: run only
  private runBuilt = false;
  private gullMat = mats.std({ color: 0xf4f0e6, roughness: 0.8, side: THREE.DoubleSide });
  private railMat = mats.std({ color: 0x2b2f36, roughness: 0.55, metalness: 0.6 });
  private cyanMat = mats.basic({ color: 0x35e0ff });
  private lampMat = mats.unique({ color: 0x111111, emissive: 0x35e0ff, emissiveIntensity: 1 });
  private bodyGeo: THREE.BufferGeometry | null = null;
  private wingGeo = new THREE.BoxGeometry(1.05, 0.05, 0.42);
  private perchMesh: THREE.Mesh | null = null;
  private flyers: Flyer[] = [];
  private car: Vehicle | null = null;
  private restRing: InstHandle | null = null;
  private topRing: InstHandle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private next = 0;
  private chain = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private flushed: boolean[] = new Array(N_GULLS).fill(false);
  private startleT = 0;
  private wrongFlash = 0;
  private lastLampHex = -1;
  private lastLampI = -1;
  private shownTop = -1;
  private chains = 0;

  constructor(private game: Game) {
    (game as any).seagullSlalom = this;
    this.group.name = 'seagull-slalom';
    this.runGroup.name = 'seagull-run';
    this.runGroup.visible = false;
    game.gfx.scene.add(this.group);
    this.group.add(this.runGroup);
    this.buildGullGeos();
    this.buildRestFront();
    this.buildFlyers();
    this.restRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0x35e0ff, owner: this.group });
    this.topRing = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 2, color: 0xff4fa8, owner: this.group });
    this.topRing.setVisible(false);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false); });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef4ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private perchPos(i: number) { return { x: PERCH_X, y: 3.4 - i * 0.4, z: 210.5 + i * 2.8 }; }

  private buildGullGeos() {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.SphereGeometry(0.42, 10, 8); body.scale(1, 0.8, 1.35); parts.push(body);
    const head = new THREE.SphereGeometry(0.24, 10, 8); head.translate(0, 0.22, 0.5); parts.push(head);
    const beak = new THREE.ConeGeometry(0.09, 0.4, 8); beak.rotateX(Math.PI / 2); beak.translate(0, 0.2, 0.85); parts.push(beak);
    this.bodyGeo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
  }

  private gullParts(x: number, y: number, z: number, yaw: number, parts: THREE.BufferGeometry[]) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const add = (geo: THREE.BufferGeometry, lx: number, ly: number, lz: number) => {
      geo.rotateY(yaw);
      geo.translate(x + lx * c + lz * s, y + ly, z - lx * s + lz * c);
      parts.push(geo);
    };
    const body = new THREE.SphereGeometry(0.42, 10, 8); body.scale(1, 0.8, 1.35); add(body, 0, 0, 0);
    const head = new THREE.SphereGeometry(0.24, 10, 8); add(head, 0, 0.22, 0.5);
    const beak = new THREE.ConeGeometry(0.09, 0.4, 8); beak.rotateX(Math.PI / 2); add(beak, 0, 0.2, 0.85);
    const wl = new THREE.BoxGeometry(1.05, 0.05, 0.42); add(wl, 0.6, 0.12, -0.05);
    const wr = new THREE.BoxGeometry(1.05, 0.05, 0.42); add(wr, -0.6, 0.12, -0.05);
  }

  private buildRail() {
    const dark: THREE.BufferGeometry[] = [], cyan: THREE.BufferGeometry[] = [];
    const top = this.perchPos(0), bot = this.perchPos(N_GULLS - 1);
    const bar = new THREE.BoxGeometry(0.22, 0.22, Math.hypot(bot.z - top.z, bot.y - top.y) + 0.6);
    bar.rotateX(Math.atan2(bot.y - top.y, bot.z - top.z));
    bar.translate(PERCH_X, (top.y + bot.y) / 2, (top.z + bot.z) / 2);
    dark.push(bar);
    for (let i = 0; i < N_GULLS; i++) {
      const p = this.perchPos(i);
      const post = new THREE.BoxGeometry(0.18, p.y, 0.18); post.translate(PERCH_X, p.y / 2, p.z); dark.push(post);
      const perch = new THREE.BoxGeometry(1.1, 0.12, 0.3); perch.translate(PERCH_X, p.y - 0.12, p.z); dark.push(perch);
      const trim = new THREE.BoxGeometry(1.14, 0.05, 0.34); trim.translate(PERCH_X, p.y - 0.2, p.z); cyan.push(trim);
    }
    const pole = new THREE.CylinderGeometry(0.09, 0.09, 2.8, 8); pole.translate(CX - 1.5, 1.4, CZ); dark.push(pole);
    const dg = mergeGeometries(dark, false); dark.forEach((g) => g.dispose());
    if (dg) { const m = new THREE.Mesh(dg, this.railMat); m.castShadow = false; m.receiveShadow = true; this.runGroup.add(m); }
    const cg = mergeGeometries(cyan, false); cyan.forEach((g) => g.dispose());
    if (cg) { const m = new THREE.Mesh(cg, this.cyanMat); m.castShadow = false; this.runGroup.add(m); }
    const lampGeo = new THREE.SphereGeometry(0.22, 10, 8);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat); lamp.position.set(CX - 1.5, 2.9, CZ); lamp.castShadow = false; this.runGroup.add(lamp);
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.SphereGeometry(1, 12, 10); body.scale(1.1, 1.5, 0.35); body.translate(-1.8, 3.4, CZ); parts.push(body);
    const head = new THREE.SphereGeometry(0.55, 10, 8); head.translate(-1.8, 4.7, CZ + 0.3); parts.push(head);
    const beak = new THREE.ConeGeometry(0.18, 0.8, 8); beak.rotateZ(Math.PI / 2); beak.translate(-2.6, 4.65, CZ + 0.3); parts.push(beak);
    for (const s of [1, -1]) {
      const wing = new THREE.BoxGeometry(0.28, 1.1, 2.6);
      wing.rotateX(s * 0.45); wing.translate(-1.8, 3.6, CZ + s * 1.9); parts.push(wing);
    }
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) { const m = new THREE.Mesh(geo, this.cyanMat); m.castShadow = false; m.name = 'cyan-gull-front'; this.runGroup.add(m); }
  }

  private buildRestFront() {
    // At rest: only this one lettered GULL sign (plus the start ring).
    props.add(this.group, 'neon', { x: CX, y: 5.6, z: CZ, rotY: -Math.PI / 2, text: 'GULL', color: 0x35e0ff });
  }

  private buildRunProps() {
    props.add(this.runGroup, 'sign', { x: 178, z: 211.5, rotY: -Math.PI / 2, text: 'SLALOM', color: 0xff4fa8 });
    props.add(this.runGroup, 'lamp', { x: 175, z: 225.5, color: 0x35e0ff });
    props.add(this.runGroup, 'floodlight', { x: 179, z: 225, rotY: Math.PI, color: 0x35e0ff });
    props.add(this.runGroup, 'stall', { x: 180, z: 212, text: 'FISH & CHIPS', color: 0x35e0ff });
  }

  private buildRunSet() {
    if (this.runBuilt) return;
    this.runBuilt = true;
    this.buildRail();
    this.buildFront();
    this.buildRunProps();
  }

  private buildFlyers() {
    for (let i = 0; i < N_GULLS; i++) {
      const g = new THREE.Group();
      const b = new THREE.Mesh(this.bodyGeo ?? this.wingGeo, this.gullMat); b.castShadow = false;
      const wl = new THREE.Mesh(this.wingGeo, this.gullMat); wl.position.set(0.6, 0.12, -0.05); wl.castShadow = false;
      const wr = new THREE.Mesh(this.wingGeo, this.gullMat); wr.position.set(-0.6, 0.12, -0.05); wr.castShadow = false;
      g.add(b, wl, wr); g.visible = false;
      this.group.add(g);
      this.flyers.push({ group: g, wingL: wl, wingR: wr, on: false, t: 0, sx: 0, sy: 0, sz: 0 });
    }
  }

  private rebuildPerch() {
    if (this.perchMesh) { this.runGroup.remove(this.perchMesh); this.perchMesh.geometry.dispose(); this.perchMesh = null; }
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < N_GULLS; i++) {
      if (this.flushed[i]) continue;
      const p = this.perchPos(i);
      this.gullParts(p.x, p.y, p.z, -Math.PI / 2, parts);
    }
    if (!parts.length) return;
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.perchMesh = new THREE.Mesh(geo, this.gullMat);
    this.perchMesh.castShadow = false;
    this.runGroup.add(this.perchMesh);
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
    this.car = this.game.spawnVehicle(kind, new THREE.Vector3(170.5, 0.9, 221), Math.PI / 2, 0x35e0ff);
    this.car.input.handbrake = true;
  }

  private start() {
    if (this.active || this.disposed || this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'flock chain start')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start a flock chain`); return; }
    this.buildRunSet();
    this.runGroup.visible = true;
    this.spawnCar();
    this.active = true; this.next = 0; this.chain = 0; this.timeLeft = RUN_S; this.cooldown = 0; this.startleT = 0; this.wrongFlash = 0;
    this.flushed.fill(false);
    this.rebuildPerch();
    this.game.bus.emit('mission', { kind: 'start', id: 'seagull-slalom', text: `Flock chain - flush the top gull only, 6 in a row pays ${PAY.job} dollars` });
    this.game.hud.toast('FLOCK CHAIN', `Flush the top gull - each flush frees the next - wrong gull costs ${WRONG_S} s`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private flush(i: number) {
    if (!this.active || this.flushed[i]) return;
    if (i !== this.next) {
      this.timeLeft -= WRONG_S; this.wrongFlash = 1.2; this.startleT = 0.5;
      this.game.hud.toast('WRONG GULL', `That one is not the top - -${WRONG_S} s. Flush the pink-ringed top gull`);
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.35, position: new THREE.Vector3(CX, 1, CZ) });
      return;
    }
    const p = this.perchPos(i);
    const f = this.flyers[i];
    f.sx = p.x; f.sy = p.y; f.sz = p.z; f.t = 0; f.on = true; f.group.visible = true;
    this.flushed[i] = true; this.next++; this.chain++; this.startleT = 0.5;
    this.rebuildPerch();
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.4, position: new THREE.Vector3(p.x, p.y, p.z) });
    if (this.next >= N_GULLS) this.complete();
    else this.game.hud.toast(`CHAIN x${this.chain}`, `${this.next} of ${N_GULLS} flushed - the next gull is free`);
  }

  private complete() {
    this.chains++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'flock chain of 6' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'seagull-slalom' });
    this.game.hud.toast('FLOCK CHAIN COMPLETE', `+${PAY.job} dollars - 6 gulls, one flush each`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
    this.end(true);
  }

  private end(_ok: boolean) {
    if (!this.active) return;
    this.active = false; this.cooldown = 2; this.shownTop = -1;
    this.runGroup.visible = false;
    this.topRing?.setVisible(false);
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    for (const f of this.flyers) { f.on = false; f.group.visible = false; }
    if (!_ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'seagull-slalom' });
      this.game.hud.toast('CHAIN BROKE', `Time up - ${this.chain} of ${N_GULLS} flushed`);
    }
    this.flushed.fill(false);
  }

  busy() { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (this.cooldown > 0) this.cooldown -= d;
    if (this.wrongFlash > 0) this.wrongFlash -= d;
    if (this.startleT > 0) this.startleT -= d;
    if (this.active && this.perchMesh) this.perchMesh.position.y = this.startleT > 0 ? Math.sin(this.startleT * 28) * 0.04 : 0;

    const hex = this.wrongFlash > 0 ? 0xff3344 : 0x35e0ff;
    const inten = this.active ? 1.6 + Math.sin(this.game.time * 6) * 1.1 : 0.9;
    if (hex !== this.lastLampHex) { this.lampMat.emissive.setHex(hex); this.lastLampHex = hex; }
    if (Math.abs(inten - this.lastLampI) > 0.15) { this.lampMat.emissiveIntensity = inten; this.lastLampI = inten; }

    for (const f of this.flyers) {
      if (!f.on) continue;
      f.t += d / 2.2;
      if (f.t >= 1) { f.on = false; f.group.visible = false; continue; }
      f.group.position.set(f.sx + 16 * f.t, f.sy + Math.sin(Math.PI * f.t) * 3 + f.t * 2, f.sz - 4 * f.t);
      f.group.rotation.y = Math.PI / 2;
      const flap = Math.sin(this.game.time * 14 + f.sx) * 0.6;
      f.wingL.rotation.z = flap; f.wingR.rotation.z = -flap;
    }

    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.end(false); return; }
      const top = this.perchPos(this.next);
      this.blip.x = top.x; this.blip.z = top.z;
      this.game.frameBlips.push(this.blip);
      if (this.shownTop !== this.next) {
        this.shownTop = this.next;
        this.topRing?.set(top.x, 0.08, top.z, 2);
        this.topRing?.setColor(0xff4fa8);
        this.topRing?.setVisible(true);
      }
      if (onFoot) {
        for (let i = 0; i < N_GULLS; i++) {
          if (this.flushed[i]) continue;
          const pp = this.perchPos(i);
          if ((p.x - pp.x) ** 2 + (p.z - pp.z) ** 2 < 7) {
            (this.game as any).interact?.offer({
              id: `seagull-slalom-flush-${i}`, x: pp.x, y: 1, z: pp.z, r: 2.7, priority: i === this.next ? 7 : 4,
              label: i === this.next ? `Flush top gull - chain ${this.chain + 1}/${N_GULLS}` : `Flush gull ${i + 1} - not the top (-${WRONG_S} s)`,
              act: () => this.flush(i),
            });
          }
        }
      }
      const secs = Math.max(0, Math.ceil(this.timeLeft));
      this.setHud(`FLOCK CHAIN ${this.chain}/${N_GULLS} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left - flush the pink-ringed gull`);
    } else if (onFoot && this.cooldown <= 0 && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'seagull-slalom-start', x: CX, y: 1, z: CZ, r: 6, priority: 5,
        label: `Start flock chain - ${RUN_S}s, ${PAY.petty} dollars, 6 gulls pay ${PAY.job} dollars`,
        act: () => this.start(),
      });
      this.setHud(`FLOCK CHAIN - tap start: flush the top gull, the flock follows - ${PAY.job} dollars for 6${this.chains ? ` - chains banked ${this.chains}` : ''}`);
    } else {
      this.setHud('');
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, next: this.next, chain: this.chain, timeLeft: Math.max(0, Math.round(this.timeLeft)), chains: this.chains, gulls: N_GULLS };
  }

  dispose() {
    this.disposed = true;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    if (this.perchMesh) this.perchMesh.geometry.dispose();
    if (this.bodyGeo) this.bodyGeo.dispose();
    this.wingGeo.dispose();
    this.lampMat.dispose();
    this.restRing?.remove(); this.topRing?.remove();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).seagullSlalom;
  }
}
