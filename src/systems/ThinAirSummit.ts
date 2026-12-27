// clearing: 60
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -638, CZ = -1082, GY = 178.4, NEAR = 300;
const RUN_S = 300, PATH = 60;
const CAIRNS = [12, 24, 36, 48]; // metres along the climb
// lane: steep is fast and hungry, switchback is slow and cheap
const ROUTES = [
  { name: 'Steep', speed: 7.2, drain: 13 },
  { name: 'Ridge', speed: 5.6, drain: 9 },
  { name: 'Switchback', speed: 4.2, drain: 6 },
];
const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();

interface Cairn { x: number; z: number; y: number; dist: number }

export class ThinAirSummit implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private rings: InstBatch | null = null;
  private cairns: Cairn[] = [];
  private summit = { x: CX, y: GY, z: CZ - 44 };
  private disposed = false;
  private running = false;
  private progress = 0; // metres along the climb, 0..PATH
  private lane = 1;
  private breath = 100;
  private timeLeft = RUN_S;
  private lastCairn = -1; // index of highest cairn rested at, -1 = start
  private resting = 0; // seconds left in a cairn rest
  private restIdx = -1;
  private wasInRing = false;
  private hud: HTMLDivElement | null = null;
  private bar: HTMLDivElement | null = null;
  private lastHud = '';
  private lastBar = -1;
  private guide: CharacterModel | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#7fe8ff', size: 8 };

  constructor(private game: Game) {
    (game as any).thinAirSummit = this;
    this.group.name = 'thin-air-summit';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfefff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.bar = document.createElement('div');
    this.bar.style.cssText = 'height:10px;margin:4px auto 0;width:260px;max-width:60vw;background:#123;border:1px solid #7fe8ff;border-radius:5px;overflow:hidden';
    const fill = document.createElement('div');
    fill.style.cssText = 'height:100%;width:100%;background:#7fe8ff;transition:width .15s';
    fill.id = 'tas-breath-fill';
    this.bar.appendChild(fill);
    this.hud.appendChild(this.bar);
    this.bar.id = 'tas-breath-bar';
    this.hud.style.display = 'none';
    this.game.hud.region('bc').appendChild(this.hud);
    try {
      this.guide = new CharacterModel(MODELS.man);
      this.guide.applyLook(randomLook('worker', true, () => 0.31));
      this.guide.object.position.set(CX - 4.5, this.ground(CX - 4.5, CZ + 10), CZ + 10);
      this.guide.object.rotation.y = Math.PI;
      this.guide.whenReady.then(() => this.guide?.play('idle', 0)).catch(() => {});
      this.group.add(this.guide.object);
    } catch { /* guide is decoration only */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return GY;
  }

  private build() {
    const stallY = this.ground(CX - 6, CZ + 10);
    props.add(this.group, 'stall', { x: CX - 6, y: stallY, z: CZ + 10, rotY: 0.3, text: 'THIN AIR\nGUIDES', color: 0x35b6d8 });
    props.add(this.group, 'lamp', { x: CX + 7, y: this.ground(CX + 7, CZ + 8), z: CZ + 8 });
    props.add(this.group, 'floodlight', { x: CX + 9, y: this.ground(CX + 9, CZ - 6), z: CZ - 6, rotY: -0.6, color: 0x7fe8ff });
    props.add(this.group, 'gantry', { x: CX, y: this.ground(CX, CZ + 16), z: CZ + 16, text: 'THIN AIR SUMMIT', color: 0x35b6d8 });
    props.add(this.group, 'bench', { x: CX - 10, y: this.ground(CX - 10, CZ + 12), z: CZ + 12, rotY: 0.2 });
    props.add(this.group, 'crates', { x: CX + 5, y: this.ground(CX + 5, CZ + 13), z: CZ + 13, rotY: -0.3 });
    props.add(this.group, 'barrels', { x: CX - 11, y: this.ground(CX - 11, CZ + 7), z: CZ + 7 });

    // Cairn stacks + summit stack, merged into two meshes (stone + glowing trim).
    const stone: THREE.BufferGeometry[] = [];
    const trim: THREE.BufferGeometry[] = [];
    const addCairn = (x: number, z: number, big: boolean) => {
      const y = this.ground(x, z);
      const n = big ? 5 : 3;
      for (let i = 0; i < n; i++) {
        const s = (big ? 1.5 : 1.1) - i * 0.22;
        const g = new THREE.DodecahedronGeometry(s * 0.62, 0).toNonIndexed();
        g.rotateY(i * 1.1 + x * 0.1);
        g.translate(x + Math.sin(i * 2.1) * 0.12, y + 0.35 + i * 0.55, z + Math.cos(i * 1.7) * 0.12);
        stone.push(g);
      }
      const cap = new THREE.SphereGeometry(0.28, 8, 6).toNonIndexed();
      cap.translate(x, y + 0.35 + n * 0.55, z);
      trim.push(cap);
    };
    for (const d of CAIRNS) {
      const z = CZ + 16 - d;
      this.cairns.push({ x: CX, z, y: this.ground(CX, z), dist: d });
      addCairn(CX, z, false);
    }
    this.summit = { x: CX, y: this.ground(CX, CZ - 44), z: CZ - 44 };
    addCairn(CX, this.summit.z, true);
    // Stepping stones along the spine.
    for (let d = 4; d < PATH; d += 4) {
      const z = CZ + 16 - d;
      const g = new THREE.CylinderGeometry(0.9, 1.05, 0.22, 9).toNonIndexed();
      g.translate(CX + (d % 8 === 4 ? 1.2 : -1.2), this.ground(CX, z) + 0.08, z);
      stone.push(g);
    }
    const stoneGeo = mergeGeometries(stone, false);
    const trimGeo = mergeGeometries(trim, false);
    stone.forEach((g) => g.dispose()); trim.forEach((g) => g.dispose());
    if (stoneGeo) {
      this.myGeos.push(stoneGeo);
      const mesh = new THREE.Mesh(stoneGeo, mats.std({ color: 0x8d9299, roughness: 0.95 }));
      mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    if (trimGeo) {
      this.myGeos.push(trimGeo);
      const mesh = new THREE.Mesh(trimGeo, mats.basic({ color: 0x7fe8ff }));
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // 5 rings in one batch: 4 cairns + summit.
    this.rings = inst.batch('ring', 5, { owner: this.group });
    for (let i = 0; i < CAIRNS.length; i++) {
      const c = this.cairns[i];
      _m.makeScale(2.4, 1, 2.4); _m.setPosition(c.x, c.y + 0.06, c.z);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, new THREE.Color(0x7fe8ff));
    }
    _m.makeScale(3.6, 1, 3.6); _m.setPosition(this.summit.x, this.summit.y + 0.06, this.summit.z);
    this.rings.setMatrixAt(4, _m);
    this.rings.setColorAt(4, new THREE.Color(0xffd23f));
  }

  private posFor(progress: number, lane: number): { x: number; y: number; z: number } {
    const z = CZ + 16 - progress;
    const x = CX + (lane - 1) * 6.5 + Math.sin(progress * 0.22) * 1.4;
    return { x, y: this.ground(x, z), z };
  }

  private teleport(x: number, y: number, z: number) {
    this.game.player.position.set(x, y, z);
    try {
      const b = (this.game.player as any).body;
      if (b?.setTranslation) b.setTranslation({ x, y: y + 0.99, z }, true);
    } catch { /* position set above still shows */ }
    this.game.player.velocity.set(0, 0, 0);
  }

  start() {
    if (this.running || this.disposed) return;
    const h = this.game.gfx.timeOfDay;
    if (h < 9 || h >= 17) { this.game.hud.toast('GUIDES CLOSED', 'The climb runs 09:00 to 17:00'); return; }
    if (!charge(this.game, PAY.petty, 'thin air summit entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return;
    }
    this.running = true;
    this.progress = 0; this.lane = 1; this.breath = 100; this.timeLeft = RUN_S;
    this.lastCairn = -1; this.resting = 0; this.restIdx = -1; this.wasInRing = false;
    const p = this.posFor(0, 1);
    this.game.player.frozen = true;
    this.teleport(p.x, p.y, p.z);
    this.game.bus.emit('mission', { kind: 'start', id: 'thin-air-summit', text: 'Climb to the summit before your breath runs out' });
    this.game.hud.toast('CLIMB', 'Hold W to climb - A and D switch route - rest at a cairn');
    this.playSfx('bong_001.ogg');
  }

  stop() {
    if (!this.running) return;
    this.running = false; this.resting = 0;
    this.game.player.frozen = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'thin-air-summit' });
  }

  private endRun(win: boolean, breathOut: boolean) {
    if (!this.running) return;
    const p = this.posFor(this.progress, this.lane);
    this.running = false; this.resting = 0;
    this.game.player.frozen = false;
    this.setHud('');
    if (win) {
      const clean = this.breath >= 30;
      const pay = clean ? PAY.score : PAY.job;
      this.game.bus.emit('cash', { amount: pay, reason: clean ? 'clean summit, no breath out' : 'thin air summit' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'thin-air-summit' });
      this.game.hud.toast(clean ? 'SUMMIT - NO BREATH OUT' : 'SUMMIT REACHED', `+${pay} dollars`);
      this.playSfx('confirmation_001.ogg');
    } else if (breathOut) {
      this.game.hud.toast('OUT OF BREATH', 'Down to the last cairn');
      this.playSfx('error_001.ogg');
      return; // breath-out drop keeps the run going; handled by caller
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'thin-air-summit' });
      this.game.hud.toast('OUT OF TIME', 'The guides close the climb - walk back to the stall');
    }
    this.teleport(p.x, p.y, p.z);
  }

  private breathOut() {
    if (!this.running) return;
    const lost = takeUpTo(this.game, PAY.petty, 'breath out on the climb');
    this.game.hud.toast('OUT OF BREATH', lost > 0 ? `-${lost} dollars - down to the last cairn` : 'Down to the last cairn');
    this.playSfx('error_001.ogg');
    const idx = this.lastCairn;
    if (idx >= 0) {
      const c = this.cairns[idx];
      this.progress = c.dist; this.lane = 1; this.breath = 55;
      this.teleport(c.x, c.y, c.z);
    } else {
      this.progress = 0; this.lane = 1; this.breath = 60;
      const p = this.posFor(0, 1); this.teleport(p.x, p.y, p.z);
    }
    this.resting = 0; this.wasInRing = false;
  }

  private stepClimb(d: number) {
    const inp = this.game.input;
    if (inp.pressed('KeyA')) this.switchLane(-1);
    if (inp.pressed('KeyD')) this.switchLane(1);
    const up = inp.axis('KeyS', 'KeyW'); // W forward, S back
    if (this.resting > 0) {
      this.resting -= d;
      this.breath = Math.min(100, this.breath + d * 85);
      if (this.resting <= 0) {
        this.resting = 0;
        this.breath = 100;
        this.game.hud.toast('BREATH BACK', 'Keep climbing');
        this.playSfx('click_001.ogg');
      }
      this.setHud(`RESTING AT CAIRN - breath ${Math.round(this.breath)}%`);
      this.syncBar();
      return;
    }
    if (up > 0) {
      const r = ROUTES[this.lane];
      this.progress = Math.min(PATH, this.progress + r.speed * d);
      this.breath -= r.drain * d;
    } else if (up < 0) {
      this.progress = Math.max(0, this.progress - 4 * d);
      this.breath -= 3 * d;
    }
    // Cairn rest: standing in a ring refills breath.
    const p = this.game.player.position;
    let inRing = false;
    for (let i = 0; i < this.cairns.length; i++) {
      const c = this.cairns[i];
      if ((p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 3.2 * 3.2) {
        inRing = true;
        if (!this.wasInRing && this.breath < 99) {
          this.resting = 1.4; this.restIdx = i;
          if (i > this.lastCairn) this.lastCairn = i;
          this.game.hud.toast('RESTING', 'Catching breath at the cairn');
        }
        break;
      }
    }
    this.wasInRing = inRing;
    const pos = this.posFor(this.progress, this.lane);
    this.teleport(pos.x, pos.y, pos.z);
    if (this.progress >= PATH) { this.endRun(true, false); return; }
    if (this.breath <= 0) { this.breath = 0; this.breathOut(); return; }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) this.endRun(false, false);
  }

  private switchLane(dir: number) {
    const next = this.lane + dir;
    if (next < 0 || next > 2) return;
    this.lane = next;
    this.breath = Math.max(0, this.breath - 4);
    this.game.hud.toast('ROUTE', `${ROUTES[next].name} - ${ROUTES[next].speed} m/s, breath ${ROUTES[next].drain}/s`);
    this.playSfx('click_001.ogg');
  }

  private playSfx(file: string) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: 0.5, position: new THREE.Vector3(CX, GY + 2, CZ) }); } catch { /* silent */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    if (this.bar) { this.hud.appendChild(this.bar); this.bar.style.display = s ? '' : 'none'; }
    this.hud.style.display = s ? '' : 'none';
    // Re-appending bar after textContent wipe keeps the bar div alive.
    if (s) this.syncBar();
  }

  private syncBar() {
    const pct = Math.max(0, Math.round(this.breath));
    if (pct === this.lastBar) return;
    this.lastBar = pct;
    const fill = document.getElementById('tas-breath-fill');
    if (fill) fill.style.width = `${pct}%`;
  }

  busy() { return this.running; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.game.frameBlips.push(this.blip);
    if (this.guide && dx * dx + dz * dz < 120 * 120) {
      try { this.guide.update(dt); } catch { /* idle guide */ }
    }
    // Pulse the summit ring when idle so the place reads from the show spot.
    if (this.rings && !this.running) {
      const pulse = 3.4 + Math.sin(this.game.time * 2) * 0.25;
      _m.makeScale(pulse, 1, pulse); _m.setPosition(this.summit.x, this.summit.y + 0.06, this.summit.z);
      this.rings.setMatrixAt(4, _m);
    }
    const p = this.game.player.position;
    const h = this.game.gfx.timeOfDay;
    const open = h >= 9 && h < 17;
    if (!this.running && !this.game.player.vehicle && !this.game.dead && open
        && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 120 && Math.hypot(p.x - (CX - 6), p.z - (CZ + 10)) < 6) {
      (this.game as any).interact?.offer({
        id: 'thin-air-summit-entry', x: CX - 6, y: GY + 1, z: CZ + 10, r: 6, priority: 3,
        label: `Climb Thin Air - ${PAY.petty} dollars entry`,
        act: () => this.start(),
      });
    }
    if (!this.running) { if (this.lastHud) this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.stepClimb(d);
    if (!this.running) return;
    const r = ROUTES[this.lane];
    const nextDist = this.lastCairn >= 0 ? CAIRNS[Math.min(3, this.lastCairn + 1)] - this.progress : CAIRNS[0] - this.progress;
    const secs = Math.max(0, Math.ceil(this.timeLeft));
    this.setHud(`BREATH ${Math.round(this.breath)}% - ${r.name} - ${Math.max(0, Math.round(nextDist))}m to cairn - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`);
    this.syncBar();
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      breath: Math.round(this.breath), progress: Math.round(this.progress),
      route: ROUTES[this.lane].name, timeLeft: Math.round(this.timeLeft),
      open: this.game.gfx.timeOfDay >= 9 && this.game.gfx.timeOfDay < 17,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.running) { this.running = false; this.game.player.frozen = false; }
    this.rings?.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    delete (this.game as any).thinAirSummit;
  }
}
