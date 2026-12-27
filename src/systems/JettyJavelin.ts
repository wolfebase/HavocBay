import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
const _javScale = new THREE.Vector3(); // compose() needs its own vector for the scale

const CX = -1500, CZ = -1140;
const HEAD_X = -1469, HEAD_Z = -1140, DECK_Y = 3.6;
const NEAR = 300;
const SESSION = 240;
const Z_MIN = -1166, Z_MAX = -1114;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _c = new THREE.Color();

interface Barrel { x: number; z: number; speed: number; phase: number; alive: boolean; sink: number }

export class JettyJavelin implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private barrels: Barrel[] = [];
  private batch: InstBatch | null = null;
  private ring: ReturnType<typeof inst.add> | null = null;
  private aimRing: ReturnType<typeof inst.add> | null = null;
  private javelin: THREE.Mesh | null = null;
  private javGeo: THREE.BufferGeometry | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private peds: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: HEAD_X, z: HEAD_Z, color: '#ffd23f', size: 9 };
  private disposed = false;
  private waterY = -0.6;
  private active = false;
  private left = 0;
  private hits = 0;
  private paidJob = false;
  private aim = 0;
  private charging = false;
  private chargeT = 0;
  private wasE = false;
  private flying = false;
  private jx = 0; private jy = 0; private jz = 0;
  private jvx = 0; private jvy = 0; private jvz = 0;
  private flightT = 0;
  private lostT = 0;
  private open = false;

  constructor(private game: Game) {
    (game as any).jettyJavelin = this;
    this.group.name = 'jetty-javelin';
    this.game.gfx.scene.add(this.group);
    try { const w = this.game.city.waterLevel(-1475, -1140); if (typeof w === 'number' && Number.isFinite(w)) this.waterY = w; } catch { /* sea fallback */ }
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private ground(x: number, z: number, fb: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* steep shore fallback */ }
    return fb;
  }

  private build() {
    // Jetty deck + posts + rails, one merged mesh, dry-side props set back 15 m from the waterline.
    const parts: THREE.BufferGeometry[] = [];
    const deck = new THREE.BoxGeometry(32, 0.35, 3.2).toNonIndexed(); deck.translate(-1483, DECK_Y, CZ); parts.push(deck);
    const head = new THREE.BoxGeometry(5.5, 0.35, 6.5).toNonIndexed(); head.translate(HEAD_X - 1, DECK_Y, CZ); parts.push(head);
    for (let i = 0; i < 9; i++) {
      const p = new THREE.BoxGeometry(0.4, DECK_Y + 1.2, 0.4).toNonIndexed();
      p.translate(-1498 + i * 3.6, (DECK_Y + 1.2) / 2 - 0.4, CZ + (i % 2 ? 1.3 : -1.3)); parts.push(p);
    }
    for (const dz of [-1.5, 1.5]) {
      const rail = new THREE.BoxGeometry(32, 0.12, 0.12).toNonIndexed(); rail.translate(-1483, DECK_Y + 0.85, CZ + dz); parts.push(rail);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x7a5a36, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Dry-side dressing, set back from the steep shore.
    props.add(this.group, 'stall', { x: -1514, y: this.ground(-1514, -1154, 24), z: -1154, rotY: Math.PI / 2, text: 'JAVELIN\nTHROW', color: 0xe08a2e });
    props.add(this.group, 'barrier', { x: -1514, y: this.ground(-1514, -1128, 24), z: -1128, rotY: 0.3, color: 0xe08a2e });
    props.add(this.group, 'lamp', { x: -1516, y: this.ground(-1516, -1140, 25), z: -1140, color: 0xffd23f });
    props.add(this.group, 'floodlight', { x: -1512, y: this.ground(-1512, -1160, 24), z: -1160, rotY: 0.6, color: 0xfff2cc });
    // Dockhands: two on the deck, two on the shore.
    const spots: [number, number, number, number][] = [
      [-1486, DECK_Y, -1139, Math.PI / 2], [-1478, DECK_Y, -1141, Math.PI / 2],
      [-1510, this.ground(-1510, -1136, 26), -1136, Math.PI / 2], [-1512, this.ground(-1512, -1148, 26), -1148, 0.4],
    ];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(spots[i][0], spots[i][1], spots[i][2]);
      m.object.rotation.y = spots[i][3];
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    }
    // Floating barrels: one instanced batch, drifting sideways on the current.
    if (!inst.hasKind('jetty-barrel')) {
      const bg = new THREE.CylinderGeometry(0.55, 0.55, 1.2, 12); bg.translate(0, 0.6, 0);
      this.myGeos.push(bg);
      const bm = mats.std({ color: 0xc84a2a, roughness: 0.55, metalness: 0.35 });
      this.myMats.push(bm);
      inst.defineKind('jetty-barrel', bg, bm);
    }
    this.batch = inst.batch('jetty-barrel', 6, { owner: this.group });
    this.resetBarrels();
    this.ring = inst.add('ring', { x: HEAD_X, y: DECK_Y + 0.06, z: HEAD_Z, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.aimRing = inst.add('ring', { x: HEAD_X, y: this.waterY + 0.15, z: HEAD_Z, scale: 1.4, color: 0xff9f43, owner: this.group });
    this.aimRing.setVisible(false);
    // Javelin: shaft along +X, tip forward.
    const shaft = new THREE.CylinderGeometry(0.035, 0.035, 1.7, 8).rotateZ(-Math.PI / 2).toNonIndexed();
    const tip = new THREE.ConeGeometry(0.09, 0.35, 8).rotateZ(-Math.PI / 2).toNonIndexed(); tip.translate(1.0, 0, 0);
    const jg = mergeGeometries([shaft, tip], false);
    shaft.dispose(); tip.dispose();
    if (jg) {
      this.javGeo = jg; this.myGeos.push(jg);
      this.javelin = new THREE.Mesh(jg, mats.std({ color: 0xd8d2c4, roughness: 0.35, metalness: 0.6 }));
      this.javelin.castShadow = false; this.javelin.visible = false;
      this.group.add(this.javelin);
    }
  }

  private resetBarrels() {
    this.barrels.length = 0;
    for (let i = 0; i < 6; i++) {
      this.barrels.push({
        x: -1484 + (i % 3) * 7 + (i % 2) * 2, z: -1160 + i * 9.5,
        speed: 1.1 + (i % 3) * 0.35 + ((i * 37) % 10) / 40, phase: i * 1.7, alive: true, sink: 0,
      });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private snd(path: string, vol = 0.5) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: _v.set(HEAD_X, DECK_Y + 1, HEAD_Z) }); } catch { /* no audio */ }
  }

  private start() {
    if (this.active || !this.open) return;
    if (!charge(this.game, PAY.petty, 'jetty javelin entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.active = true; this.left = SESSION; this.hits = 0; this.paidJob = false;
    this.flying = false; this.charging = false; this.lostT = 0; this.resetBarrels();
    this.game.bus.emit('mission', { kind: 'start', id: 'jetty-javelin', text: 'Sink the drifting barrels' });
    this.game.hud.toast('JETTY JAVELIN', `Sink 6 barrels in ${SESSION / 60} minutes - lead the drift`);
  }

  private throwJavelin(power: number) {
    const p = this.game.player.position;
    this.flying = true; this.flightT = 0;
    this.jx = p.x; this.jy = p.y + 1.5; this.jz = p.z;
    const sp = 16 + power * 18;
    this.jvx = Math.cos(this.aim) * sp; this.jvz = Math.sin(this.aim) * sp;
    this.jvy = 4 + power * 2;
    this.snd('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.35);
  }

  private endRun(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.charging = false; this.flying = false; this.lostT = 0;
    if (this.javelin) this.javelin.visible = false;
    if (this.aimRing) this.aimRing.setVisible(false);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'jetty-javelin' });
    this.game.hud.toast(ok ? 'ALL SUNK' : 'TIME UP', why);
    this.setHud('');
  }

  private stepBarrels(d: number, t: number) {
    if (!this.batch) return;
    const surge = this.flying ? 1.5 : 1;
    for (let i = 0; i < this.barrels.length; i++) {
      const b = this.barrels[i];
      if (b.alive) {
        b.z += b.speed * surge * d;
        if (b.z > Z_MAX) { b.z = Z_MAX; b.speed = -Math.abs(b.speed); }
        else if (b.z < Z_MIN) { b.z = Z_MIN; b.speed = Math.abs(b.speed); }
      } else if (b.sink < 1.2) b.sink += d * 0.9;
      const bob = Math.sin(t * 1.3 + b.phase) * 0.07;
      const y = this.waterY + 0.22 + bob - b.sink * 1.1;
      _q.setFromEuler(_e.set(Math.sin(t + b.phase) * 0.06, b.phase, Math.cos(t * 0.9 + b.phase) * 0.06));
      _m.compose(_v.set(b.x, y, b.z), _q, _javScale.set(1, Math.max(0.05, 1 - b.sink * 0.8), 1));
      this.batch.setMatrixAt(i, _m);
    }
    this.batch.instanceMatrix.needsUpdate = true;
  }

  private stepFlight(d: number) {
    if (!this.flying || !this.javelin) return;
    this.flightT += d;
    this.jvx += Math.sin(this.game.time * 0.7) * 0.1; // barely: current tugs the shaft
    this.jvy -= 12 * d;
    this.jx += this.jvx * d; this.jy += this.jvy * d; this.jz += this.jvz * d;
    const hs = Math.hypot(this.jvx, this.jvz) || 1;
    this.javelin.position.set(this.jx, this.jy, this.jz);
    this.javelin.rotation.set(0, -this.aim, Math.atan2(this.jvy, hs));
    this.javelin.visible = true;
    // Hit a floating barrel?
    for (const b of this.barrels) {
      if (!b.alive) continue;
      const dx = this.jx - b.x, dz = this.jz - b.z;
      if (dx * dx + dz * dz < 1.44 && this.jy < this.waterY + 1.6) { this.onHit(b); return; }
    }
    if (this.jy < this.waterY + 0.15 || this.flightT > 2.5 || Math.hypot(this.jx - HEAD_X, this.jz - HEAD_Z) > 55) this.onMiss();
  }

  private onHit(b: Barrel) {
    b.alive = false; b.sink = 0.01; this.hits++;
    this.flying = false; if (this.javelin) this.javelin.visible = false;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'jetty javelin hit' });
    this.snd('/assets/audio/kenney-impact-sounds/impactMetal_heavy_000.ogg', 0.6);
    if (this.hits === 5 && !this.paidJob) { this.paidJob = true; this.game.bus.emit('cash', { amount: PAY.job, reason: 'jetty javelin 5 hits' }); this.game.hud.toast('FIVE SUNK', `+${PAY.job} dollars bonus`); }
    if (this.hits >= 6) { this.game.bus.emit('cash', { amount: PAY.score, reason: 'jetty javelin all six' }); this.endRun(true, `+${PAY.score} dollars - all six sunk`); return; }
    this.game.hud.toast('SUNK', `${this.hits} of 6 - +${PAY.petty} dollars`);
  }

  private onMiss() {
    this.flying = false; this.lostT = 10;
    if (this.javelin) this.javelin.visible = false;
    const lost = takeUpTo(this.game, PAY.petty, 'javelin miss');
    this.snd('/assets/audio/kenney-digital-audio/lowDown.ogg', 0.4);
    this.game.hud.toast('MISSED', lost > 0 ? `-${lost} dollars - javelin lost for 10 s` : 'Javelin lost for 10 s - lead the drift');
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    const h = this.game.gfx.timeOfDay;
    this.open = h >= 9 && h < 19;
    const p = this.game.player.position;
    const nearHead = (p.x - HEAD_X) ** 2 + (p.z - HEAD_Z) ** 2 < 81;
    if (this.open && !this.active && !this.game.player.vehicle && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'jetty-javelin', x: HEAD_X, y: DECK_Y + 1, z: HEAD_Z, r: 5, priority: 3,
        label: `Jetty Javelin - ${PAY.petty} dollars entry`,
        act: () => this.start(),
      });
      this.game.frameBlips.push(this.blip);
    }
    if (this.active && nearHead) this.game.frameBlips.push(this.blip);
    // Barrels drift whether or not a run is on, so the place always looks alive.
    this.stepBarrels(d, this.game.time);
    for (const ped of this.peds) ped.update(d);
    if (!this.active) return;
    this.left -= d;
    if (this.left <= 0) { this.endRun(false, 'Time up - the barrels drift on'); return; }
    if (this.lostT > 0) this.lostT -= d;
    // Aim with A/D (stick drives the same virtual keys), hold E to charge, release to throw.
    if (nearHead && !this.game.player.vehicle && !this.flying && this.lostT <= 0) {
      this.aim += (this.game.input?.axis('KeyA', 'KeyD') ?? 0) * 1.5 * d;
      this.aim = Math.max(-0.7, Math.min(0.7, this.aim));
      (this.game as any).interact?.line?.('Hold and let go to throw', 1);
      const eDown = this.game.input?.down('KeyE') ?? false;
      if (eDown && !this.wasE) this.charging = true;
      if (this.charging) {
        this.chargeT = Math.min(1.4, this.chargeT + d);
        const power = 0.35 + (this.chargeT / 1.4) * 0.65;
        if (this.aimRing) {
          const reach = 9 + power * 15;
          this.aimRing.set(HEAD_X + Math.cos(this.aim) * reach, this.waterY + 0.15, HEAD_Z + Math.sin(this.aim) * reach, 1.2 + power * 0.6);
          this.aimRing.setColor(power > 0.85 ? 0xff4433 : 0xff9f43);
          this.aimRing.setVisible(true);
        }
        if (this.javelin) {
          this.javelin.position.set(p.x, p.y + 1.4, p.z);
          this.javelin.rotation.set(0, -this.aim, 0);
          this.javelin.visible = true;
        }
      }
      if (!eDown && this.wasE && this.charging) {
        this.charging = false;
        this.throwJavelin(0.35 + (this.chargeT / 1.4) * 0.65);
        this.chargeT = 0;
        if (this.aimRing) this.aimRing.setVisible(false);
      }
      if (!eDown) this.chargeT = 0;
    } else {
      this.charging = false; this.chargeT = 0;
      if (this.aimRing) this.aimRing.setVisible(false);
    }
    this.wasE = this.game.input?.down('KeyE') ?? false;
    this.stepFlight(d);
    const alive = this.barrels.filter((b) => b.alive).length;
    this.setHud(this.lostT > 0
      ? `JAVELIN LOST - ${Math.ceil(this.lostT)}s - ${this.hits}/6 sunk - ${Math.ceil(this.left)}s left`
      : this.charging
        ? `THROWING - aim ${this.aim < 0 ? 'left' : this.aim > 0 ? 'right' : 'straight'} - ${this.hits}/6 sunk - ${Math.ceil(this.left)}s left`
        : `Sink the drifting barrels - ${this.hits}/6 sunk - ${alive} afloat - ${Math.ceil(this.left)}s left`);
  }

  busy() { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.open,
      hits: this.hits, alive: this.barrels.filter((b) => b.alive).length,
      aim: +this.aim.toFixed(2), flying: this.flying, lostT: Math.round(this.lostT * 10) / 10,
      left: Math.ceil(this.left),
    };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.batch?.dispose(); this.batch = null;
    this.ring?.remove(); this.aimRing?.remove();
    this.hud?.remove();
    delete (this.game as any).jettyJavelin;
  }
}
