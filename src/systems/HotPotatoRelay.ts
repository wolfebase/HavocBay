import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { keyHintCap } from '../ui/KeyHint';

const CX = -35, CZ = -1014;
const NEAR = 300;
const RUN_SECS = 240;
const GOAL = 12;
const STALL_X = CX - 18, STALL_Z = CZ + 9;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

interface Runner {
  model: CharacterModel;
  x: number; y: number; z: number;
  benchT: number;
  holdT: number; // seconds left before an auto-pass (runners only)
}

export class HotPotatoRelay implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = 53.3;
  private runners: Runner[] = [];
  private stationRings: InstHandle[] = [];
  private holderRing!: InstHandle;
  private heatBeam!: InstHandle;
  private cones!: InstBatch;
  private potato!: THREE.Mesh;
  private potatoMat = mats.unique({ color: 0xd97b28, roughness: 0.55, emissive: 0xff5a00, emissiveIntensity: 0.6 });
  private potatoGeo!: THREE.BufferGeometry;
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ff9a2e', size: 8 };
  private running = false;
  private timeLeft = 0;
  private passes = 0;
  private paidJob = false;
  private paidScore = false;
  private holder = -1; // -1 player, 0..5 runner, -2 in flight
  private selected = 0;
  private selCd = 0;
  private holdTime = 0;
  private heat = 0;
  private slowHold = false;
  private lastPlayerTarget = -1;
  private sincePlayer = 0;
  private flightT = 0;
  private flightDur = 0.45;
  private flightTarget = -1;
  private fx = 0; private fy = 0; private fz = 0;
  private tx = 0; private ty = 0; private tz = 0;
  private lastRingCol: number[] = [];
  private lastHeatBeam = -1;

  constructor(private game: Game) {
    (game as any).hotPotatoRelay = this;
    this.group.name = 'hot-potato-relay';
    game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffcf8a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'hot-potato', name: 'HOT POTATO', glyph: 'P', bg: '#c86414',
      rows: () => [
        { t: 'Hot Potato Relay', s: this.running ? `Passes ${this.passes}/${GOAL} - keep it moving` : `Open 10:00-20:00 - entry ${PAY.petty} dollars`, c: '#ff9a2e' },
        { t: this.running ? 'Passing...' : 'Start a run', s: this.running ? 'Stick picks, tap the prompt to pass' : `${GOAL} passes pays ${PAY.job} dollars`, act: () => this.start() },
      ],
    });
    game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.end(false); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.gy;
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
      const g = tint(geo, hex); g.translate(x, y, z); parts.push(g);
    };
    // lane strip + 6 station platforms, one merged mesh
    add(new THREE.BoxGeometry(36, 0.08, 7), CX, this.ground(CX, CZ + 0.5) + 0.04, CZ + 0.5, 0x6a5a44);
    for (let i = 0; i < 6; i++) {
      const x = CX - 15 + i * 6, z = CZ - 4.5;
      add(new THREE.BoxGeometry(2.4, 0.18, 2.4), x, this.ground(x, z) + 0.09, z, i % 2 ? 0xc86414 : 0x8a6a34);
      add(new THREE.BoxGeometry(2.6, 0.1, 0.5), x, this.ground(x, z) + 0.05, z + 1.45, 0xffd23f);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.receiveShadow = true; mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // glowing potato (one pooled mesh)
    this.potatoGeo = new THREE.SphereGeometry(0.42, 16, 12);
    this.geos.push(this.potatoGeo);
    this.potato = new THREE.Mesh(this.potatoGeo, this.potatoMat);
    this.potato.scale.set(1.25, 0.85, 1.25);
    this.potato.castShadow = false;
    this.group.add(this.potato);
    this.placePotatoIdle();
    // rings: one per station, one under the holder, one heat beam
    for (let i = 0; i < 6; i++) {
      const x = CX - 15 + i * 6, z = CZ - 4.5;
      this.stationRings.push(inst.add('ring', { x, y: this.ground(x, z) + 0.14, z, scale: 1.3, color: 0xffd23f, owner: this.group }));
    }
    this.holderRing = inst.add('ring', { x: CX - 15, y: this.gy + 0.15, z: CZ - 4.5, scale: 1.2, color: 0xff8c2a, owner: this.group, visible: false });
    this.heatBeam = inst.add('beam', { x: CX, y: this.gy + 1.2, z: CZ, sx: 1.4, sy: 0.01, sz: 1.4, color: 0xff4400, owner: this.group, visible: false });
    // one inst cone batch along both lane edges
    this.cones = inst.batch(prop('coneUnit'), 12, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35) });
    for (let i = 0; i < 12; i++) {
      const x = CX - 17 + i * 3.1, z = i % 2 ? CZ + 4.2 : CZ - 4.2;
      _m.makeTranslation(x, this.ground(x, z), z);
      this.cones.setMatrixAt(i, _m);
      this.cones.setColorAt(i, i % 3 ? _c.setHex(0xff7a1a) : _c.setHex(0xffd23f));
    }
    // dressing (R23)
    props.add(this.group, 'stall', { x: STALL_X, y: this.ground(STALL_X, STALL_Z), z: STALL_Z, rotY: 0.5, text: 'HOT\nPOTATO', color: 0xff8c2a });
    props.add(this.group, 'cones', { x: CX + 21, y: this.ground(CX + 21, CZ + 6), z: CZ + 6, rotY: -0.4 });
    props.add(this.group, 'lamp', { x: CX - 21, y: this.ground(CX - 21, CZ - 6), z: CZ - 6 });
    props.add(this.group, 'floodlight', { x: CX + 20, y: this.ground(CX + 20, CZ - 7), z: CZ - 7, rotY: 0.7 });
    props.add(this.group, 'floodlight', { x: CX - 20, y: this.ground(CX - 20, CZ + 12), z: CZ + 12, rotY: -0.6 });
    props.add(this.group, 'crates', { x: CX + 23, y: this.ground(CX + 23, CZ + 9), z: CZ + 9, rotY: 0.3 });
    // 6 runners
    for (let i = 0; i < 6; i++) {
      const x = CX - 15 + i * 6, z = CZ - 4.5;
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.11));
      m.object.position.set(x, this.ground(x, z), z);
      m.object.rotation.y = Math.PI; // face the lane (+z)
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.runners.push({ model: m, x, y: this.ground(x, z), z, benchT: 0, holdT: 0 });
    }
  }

  private placePotatoIdle() {
    const r = this.runners[0];
    this.potato.position.set(r ? r.x : CX - 15, (r ? r.y : this.gy) + 1.3, r ? r.z : CZ - 4.5);
  }

  private start() {
    if (this.running || this.disposed) return;
    const h = this.game.gfx.timeOfDay;
    if (h < 10 || h >= 20) { this.game.hud.toast('CLOSED', 'Hot Potato Relay opens 10:00-20:00'); return; }
    if (!charge(this.game, PAY.petty, 'hot potato entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`);
      return;
    }
    this.running = true; this.timeLeft = RUN_SECS;
    this.passes = 0; this.paidJob = false; this.paidScore = false;
    this.holder = -1; this.selected = 0; this.holdTime = 0; this.heat = 0; this.slowHold = false;
    this.lastPlayerTarget = -1; this.sincePlayer = 0; this.flightT = 0;
    for (const r of this.runners) { r.benchT = 0; r.holdT = 0; }
    this.game.bus.emit('mission', { kind: 'start', id: 'hot-potato-relay', text: 'Hot Potato Relay' });
    this.game.hud.toast('HOT POTATO', `${keyHintCap()} A/D picks a runner, hold E to pass it`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: { x: CX, y: 1, z: CZ } });
  }

  stop() { if (this.running) this.end(false); }

  private end(ok: boolean) {
    if (!this.running) return;
    this.running = false; this.holder = -1; this.flightT = 0; this.heat = 0;
    this.holderRing.setVisible(false); this.heatBeam.setVisible(false);
    this.placePotatoIdle();
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'hot-potato-relay' });
    this.game.hud.toast('HOT POTATO', `${this.passes}/${GOAL} passes - ${ok ? 'relay held together' : 'the potato got away'}`);
    this.setHud('');
  }

  private burst() {
    const lost = takeUpTo(this.game, PAY.petty, 'hot potato burst');
    this.game.hud.toast('BURST!', lost > 0 ? `The potato popped - ${lost} dollars` : 'The potato popped!');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.7, position: { x: CX, y: 1, z: CZ } });
    this.end(false);
  }

  private passTo(target: number) {
    if (this.holder === -2 || target === this.holder) return;
    // snapshot start / end positions
    if (this.holder === -1) {
      const p = this.game.player.position;
      this.fx = p.x; this.fy = p.y + 1.2; this.fz = p.z;
    } else {
      const r = this.runners[this.holder];
      this.fx = r.x; this.fy = r.y + 1.3; this.fz = r.z;
    }
    if (target === -1) {
      const p = this.game.player.position;
      this.tx = p.x; this.ty = p.y + 1.2; this.tz = p.z;
    } else {
      const r = this.runners[target];
      this.tx = r.x; this.ty = r.y + 1.3; this.tz = r.z;
    }
    this.flightDur = Math.max(0.3, Math.min(0.6, Math.hypot(this.tx - this.fx, this.tz - this.fz) / 14));
    this.flightT = 0; this.flightTarget = target; this.holder = -2;
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.45, position: { x: this.tx, y: 1, z: this.tz } });
  }

  private land() {
    const t = this.flightTarget;
    this.holder = t; this.holdTime = 0; this.passes++;
    if (t === -1) {
      this.sincePlayer = 0;
    } else {
      this.sincePlayer++;
      const r = this.runners[t];
      r.holdT = 0.9 + Math.random() * 0.8;
      if (this.holder === t) r.model.play('idle', 0.1);
    }
    if (this.passes >= GOAL && !this.paidJob) {
      this.paidJob = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'hot potato relay 12 passes' });
      this.game.hud.toast('12 PASSES!', `+${PAY.job} dollars`);
    }
    if (this.passes >= GOAL && !this.paidScore && !this.slowHold) {
      this.paidScore = true;
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'hot potato relay clean 12 passes' });
      this.game.hud.toast('CLEAN RELAY!', `No holder over 2 s - +${PAY.score} dollars`);
    }
  }

  private nextRunner(from: number): number {
    for (let k = 1; k <= 6; k++) {
      const i = (from + k) % 6;
      if (this.runners[i].benchT <= 0) return i;
    }
    return -1; // everyone benched: back to the player
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.running; }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    // runners idle-wiggle and bench steps
    const camNear = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) < 16900;
    if (camNear) {
      for (const r of this.runners) {
        if (r.benchT > 0) {
          r.benchT -= d;
          r.model.object.position.set(r.x, r.y, r.z - 1.2);
        } else if (r.model.object.position.z !== r.z) r.model.object.position.z = r.z;
        r.model.update(d);
      }
    }
    const open = this.game.gfx.timeOfDay >= 10 && this.game.gfx.timeOfDay < 20;
    const p = this.game.player.position;
    const atStall = (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 49 && !this.game.player.vehicle && !this.game.dead;
    if (!this.running) {
      if (open && atStall) (this.game as any).interact?.offer({
        id: 'hot-potato-entry', x: STALL_X, y: 1, z: STALL_Z, r: 7, priority: 3,
        label: `Hot Potato Relay - ${PAY.petty} dollars entry`,
        act: () => this.start(),
      });
      if (open) this.game.frameBlips.push(this.blip);
      this.holderRing.setVisible(false); this.heatBeam.setVisible(false);
      this.placePotatoIdle();
      this.setHud('');
      this.refreshRings();
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(this.passes >= GOAL); return; }
    this.game.frameBlips.push(this.blip);
    // selection (player holds only): A/D or the stick, throttled
    if (this.holder === -1 && this.flightT <= 0) {
      this.selCd -= d;
      let dir = 0;
      if (this.game.input.pressed('KeyA') || this.game.input.pressed('ArrowLeft')) dir = -1;
      else if (this.game.input.pressed('KeyD') || this.game.input.pressed('ArrowRight')) dir = 1;
      else if (this.selCd <= 0) dir = this.game.input.axis('KeyA', 'KeyD');
      if (dir !== 0) {
        this.selCd = 0.18;
        for (let k = 0; k < 6; k++) {
          const i = ((this.selected + dir * (k + 1)) % 6 + 6) % 6;
          if (this.runners[i].benchT <= 0) { this.selected = i; break; }
        }
      }
    }
    // holding: heat only climbs once a holder has kept it over 4 s
    if (this.holder !== -2) {
      this.holdTime += d;
      if (this.holdTime > 2) this.slowHold = true;
      if (this.holdTime > 4) this.heat = Math.min(1, this.heat + d * 0.3);
      else this.heat = Math.max(0, this.heat - d * 0.35);
      if (this.heat >= 1) { this.burst(); return; }
    } else this.heat = Math.max(0, this.heat - d * 0.35);
    // flight
    if (this.holder === -2) {
      this.flightT += d;
      const k = Math.min(1, this.flightT / this.flightDur);
      this.potato.position.set(
        this.fx + (this.tx - this.fx) * k,
        this.fy + (this.ty - this.fy) * k + Math.sin(k * Math.PI) * 1.1,
        this.fz + (this.tz - this.fz) * k,
      );
      this.potato.rotation.y += d * 9;
      if (k >= 1) this.land();
    } else if (this.holder === -1) {
      this.potato.position.set(p.x, p.y + 1.25 + Math.sin(this.game.time * 6) * 0.04, p.z);
      // pass offer (hold = tap-hold on phones, hold E on desktop)
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 2025) {
        (this.game as any).interact?.offer({
          id: 'hot-potato-pass', x: p.x, y: 1, z: p.z, r: 3.5, priority: 9, hold: 0.6,
          label: `Pass to runner ${this.selected + 1} - hold`,
          act: () => {
            if (!this.running || this.holder !== -1) return;
            if (this.runners[this.selected].benchT > 0) return;
            if (this.selected === this.lastPlayerTarget) {
              this.runners[this.selected].benchT = 5;
              this.game.hud.toast('TOO HOT!', `Runner ${this.selected + 1} sits out 5 s`);
            }
            this.lastPlayerTarget = this.selected;
            this.passTo(this.selected);
          },
        });
      }
    } else {
      const r = this.runners[this.holder];
      this.potato.position.set(r.x, r.y + 1.3 + Math.sin(this.game.time * 7 + this.holder) * 0.05, r.z);
      r.holdT -= d;
      if (r.holdT <= 0) {
        const target = this.sincePlayer >= 4 ? -1 : this.nextRunner(this.holder);
        if (target !== -1 && target !== this.holder) this.passTo(target);
        else this.passTo(-1);
      }
    }
    // potato glow + holder ring + heat beam
    this.potatoMat.emissiveIntensity = 0.6 + this.heat * 2.4 + Math.sin(this.game.time * 8) * 0.12;
    if (this.holder === -1) this.holderRing.set(p.x, p.y + 0.12, p.z, 1.2);
    else if (this.holder >= 0) this.holderRing.set(this.runners[this.holder].x, this.runners[this.holder].y + 0.14, this.runners[this.holder].z, 1.2);
    this.holderRing.setVisible(this.holder >= -1);
    this.holderRing.setColor(this.heat > 0.6 ? 0xff2211 : this.heat > 0.15 ? 0xff8c2a : 0xffd23f);
    const hb = Math.round(this.heat * 20) / 20;
    if (hb !== this.lastHeatBeam) {
      this.lastHeatBeam = hb;
      if (this.holder === -1) this.heatBeam.setTRS(p.x, p.y + 1.2, p.z, 1.4, Math.max(0.01, hb * 3.2), 1.4);
      else if (this.holder >= 0) this.heatBeam.setTRS(this.runners[this.holder].x, this.runners[this.holder].y + 1.2, this.runners[this.holder].z, 1.4, Math.max(0.01, hb * 3.2), 1.4);
      this.heatBeam.setVisible(hb > 0.01 && this.holder >= -1);
    }
    this.refreshRings();
    const secs = Math.ceil(this.timeLeft);
    const bars = '▮'.repeat(Math.round(this.heat * 6)) + '▯'.repeat(6 - Math.round(this.heat * 6));
    const holderTxt = this.holder === -1 ? 'YOU hold it' : this.holder === -2 ? 'in the air' : `Runner ${this.holder + 1} holds it`;
    this.setHud(`Passes ${this.passes}/${GOAL}  Heat ${bars}  ${holderTxt}  ${Math.floor(secs / 60)}:${secs % 60 < 10 ? '0' : ''}${secs % 60}`);
  }

  private refreshRings() {
    for (let i = 0; i < 6; i++) {
      const col = this.runners[i].benchT > 0 ? 0x555555 : i === this.selected && this.running ? 0xff9a2e : i === this.holder ? 0xffd23f : 0x8a7a5a;
      if (this.lastRingCol[i] !== col) { this.lastRingCol[i] = col; this.stationRings[i].setColor(col); }
    }
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      passes: this.passes, holder: this.holder, selected: this.selected,
      heat: Math.round(this.heat * 100) / 100, holdTime: Math.round(this.holdTime * 10) / 10,
      timeLeft: Math.max(0, Math.round(this.timeLeft)), slowHold: this.slowHold,
      benched: this.runners.map((r) => Math.ceil(r.benchT)),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    for (const h of this.stationRings) h.remove();
    this.holderRing?.remove(); this.heatBeam?.remove();
    this.cones?.dispose();
    for (const g of this.geos) g.dispose();
    this.potatoMat.dispose();
    this.hud?.remove();
    delete (this.game as any).hotPotatoRelay;
  }
}
