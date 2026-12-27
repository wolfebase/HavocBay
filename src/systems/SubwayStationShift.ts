/**
 * S741 - Subway Station Shift: doors, tokens, no crush.
 * At the (41, -41) station an interact offer starts a 3-minute round:
 * 5 trains in order, each blipped, hold to work 1 s to open the doors
 * (PAY.petty each), finishing pays PAY.job. A rush-hour crush (40% per
 * train) needs a hold to work 1 s to hold the crowd back or that train
 * is lost; a lost token (20% per train) found with a hold pays double.
 * One blip, one crowd ped, skip when no round is live. Polls
 * game.feature('SubwayShift') and game.feature('Subway') with ?. only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const ST = { x: 41, z: -41 };
const ROUND_TIME = 180;
const GOAL = 5;
const NEAR = 300;
const CRUSH_P = 0.4;
const TOKEN_P = 0.2;
const CRUSH_TIME = 20;
const DOOR_TIME = 25;
const TOKEN_TIME = 15;
const ARRIVE_TIME = 3;
const DEPART_TIME = 2.5;

type Phase = 'idle' | 'arrive' | 'crush' | 'door' | 'token' | 'depart';

function box(parts: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(g);
}

export class SubwayStationShift implements System {
  static anchor = { x: ST.x, z: ST.z, r: 120 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private workRing!: InstHandle;
  private workBeam!: InstHandle;
  private tokenMark!: InstHandle;
  private blip: Blip = { x: ST.x, z: ST.z, color: '#36d8ff', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: Phase = 'idle';
  private idx = 0;
  private phaseLeft = 0;
  private timeLeft = 0;
  private crush = false;
  private token = false;
  private doors = 0;
  private crushed = 0;
  private tokensFound = 0;
  private rounds = 0;
  private groundY = 0.2;
  private door!: THREE.Mesh;
  private doorMat!: THREE.MeshStandardMaterial;
  private doorBase = new THREE.Vector3();
  private doorOpen = 0;
  private train = new THREE.Group();
  private trainZ = -72;
  private crowd: CharacterModel | null = null;
  private crowdT = 0;
  private pollAcc = 0;
  private subwayPhase = '';
  private shiftInfo = '';

  constructor(private game: Game) {
    (game as any).subwayStationShift = this;
    this.group.name = 'subway-station-shift';
    this.game.gfx.scene.add(this.group);
    this.groundY = this.ground(ST.x, ST.z);
    this.buildDressing();
    this.buildTrain();
    this.ring = inst.add('ring', { x: ST.x, y: this.groundY + 0.06, z: ST.z, scale: 3.4, color: 0x36d8ff, owner: this.group });
    this.workRing = inst.add('ring', { x: ST.x, y: this.groundY + 0.06, z: ST.z, scale: 2.4, color: 0xffd23f, owner: this.group, visible: false });
    this.workBeam = inst.add('beam', { x: ST.x, y: this.groundY, z: ST.z, sx: 0.5, sy: 8, sz: 0.5, color: 0xffd23f, owner: this.group, visible: false });
    this.tokenMark = inst.add('orb', { x: ST.x, y: this.groundY + 0.6, z: ST.z, scale: 0.35, color: 0xffd23f, owner: this.group, visible: false });
    this.doorMat = mats.unique({ color: 0xdfe9ee, roughness: 0.3, metalness: 0.55, emissive: 0x36d8ff, emissiveIntensity: 1.2 });
    this.door = new THREE.Mesh(new THREE.BoxGeometry(1.8, 2.2, 0.14), this.doorMat);
    this.door.castShadow = false; this.door.visible = false;
    this.group.add(this.door);
    try {
      const c = new CharacterModel(MODELS.man);
      c.applyLook(randomLook('casual', false, () => 0.29));
      c.object.visible = false;
      this.group.add(c.object);
      c.whenReady.then(() => c.play('idle', 0)).catch(() => {});
      this.crowd = c;
    } catch { /* crowd is flavour */ }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfe9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endRound('Shift over - you went down'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'subway-station', name: 'STATION SHIFT', glyph: 'T', bg: '#14525f',
        rows: () => [
          { t: 'Station Shift', s: this.active ? `Train ${Math.min(this.idx + 1, GOAL)}/${GOAL} - ${Math.ceil(this.timeLeft)}s left` : '3 minutes, 5 trains in order' },
          { t: 'Start at (41, -41)', s: this.active ? 'Round live' : `Free - finish pays ${PAY.job} dollars`, act: () => this.startRound() },
        ],
      });
    } catch { /* phone optional */ }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, phase: this.phase, idx: this.idx,
      timeLeft: Math.max(0, Math.round(this.timeLeft)), phaseLeft: Math.max(0, Math.round(this.phaseLeft)),
      doors: this.doors, crushed: this.crushed, tokensFound: this.tokensFound, rounds: this.rounds,
      crush: this.crush, token: this.token, subwayPhase: this.subwayPhase };
  }

  busy(): boolean { return this.active; }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.2;
  }

  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material, name: string) {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildDressing() {
    const gy = this.groundY;
    const plat: THREE.BufferGeometry[] = [];
    const trim: THREE.BufferGeometry[] = [];
    const canopy: THREE.BufferGeometry[] = [];
    for (let i = -2; i <= 2; i++) box(plat, ST.x + i * 7.5, gy + 0.12, ST.z + 4.2, 7.0, 0.24, 2.6); // platform slabs per car
    box(plat, ST.x, gy + 0.9, ST.z - 5.4, 38, 1.8, 1.2);   // track wall / back wall
    box(trim, ST.x - 20, gy + 0.5, ST.z + 4.2, 1.2, 1.0, 2.6);
    box(trim, ST.x + 20, gy + 0.5, ST.z + 4.2, 1.2, 1.0, 2.6);
    box(trim, ST.x + 20.5, gy + 1.0, ST.z - 1.5, 2.2, 2.0, 2.0); // token booth
    box(trim, ST.x + 20.5, gy + 2.1, ST.z - 1.5, 2.4, 0.15, 2.2);
    for (let i = -2; i <= 2; i++) box(canopy, ST.x + i * 7.5, gy + 3.1, ST.z + 4.2, 7.0, 0.14, 3.0);
    this.merged(plat, mats.std({ color: 0x4a545e, roughness: 0.9 }), 'station-platform');
    this.merged(trim, mats.std({ color: 0xd9a83a, roughness: 0.45, metalness: 0.3 }), 'station-trim');
    this.merged(canopy, mats.std({ color: 0x1c3a5e, roughness: 0.7 }), 'station-canopy');
  }

  private buildTrain() {
    const body: THREE.BufferGeometry[] = [];
    const trim: THREE.BufferGeometry[] = [];
    for (let i = 0; i < GOAL; i++) {
      const cx = ST.x + (i - 2) * 7.5;
      box(body, cx, this.groundY + 1.35, 0, 6.6, 2.7, 2.6);
      box(trim, cx, this.groundY + 2.85, 0, 6.8, 0.18, 2.8);
      box(trim, cx - 1.7, this.groundY + 1.35, 1.31, 1.3, 2.0, 0.06);
      box(trim, cx + 1.7, this.groundY + 1.35, 1.31, 1.3, 2.0, 0.06);
    }
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material, name: string) => {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = name; mesh.castShadow = false;
      this.train.add(mesh);
    };
    mk(body, mats.std({ color: 0x1a7a8a, roughness: 0.45, metalness: 0.4 }), 'station-train-body');
    mk(trim, mats.std({ color: 0xd9eef2, roughness: 0.25, metalness: 0.3, emissive: 0x36d8ff, emissiveIntensity: 0.35 }), 'station-train-trim');
    this.train.position.set(0, 0, this.trainZ);
    this.train.visible = false;
    this.group.add(this.train);
  }

  private carX(i: number) { return ST.x + (i - 2) * 7.5; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private pollUpstream() {
    try {
      const d = (this.game.feature('Subway') as any)?.debug?.();
      if (d && typeof d.phase === 'string') this.subwayPhase = d.phase;
    } catch { /* optional */ }
    try {
      const d = (this.game.feature('SubwayShift') as any)?.debug?.();
      if (d) this.shiftInfo = typeof d.shifts === 'number' ? `${d.shifts} line shifts` : '';
    } catch { /* optional */ }
  }

  private startRound() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - ST.x, p.z - ST.z) > 8) { this.game.hud.toast('STATION SHIFT', 'Go to the station at 41, -41 first'); return; }
    this.active = true; this.idx = 0; this.timeLeft = ROUND_TIME;
    this.doors = 0; this.crushed = 0; this.tokensFound = 0;
    this.train.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'subway-station-shift', text: 'Work 5 trains in order, 3 minutes' });
    this.game.hud.toast('STATION ROUND STARTED', `5 trains in order - each door pays ${PAY.petty} dollars, finish pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.beginTrain();
  }

  private beginTrain() {
    this.crush = Math.random() < CRUSH_P;
    this.token = Math.random() < TOKEN_P;
    this.doorOpen = 0;
    this.phase = 'arrive'; this.phaseLeft = ARRIVE_TIME;
    this.trainZ = -72;
    this.doorBase.set(this.carX(this.idx), this.groundY + 1.2, ST.z + 1.35);
    this.door.position.copy(this.doorBase); this.door.visible = true;
    this.tokenMark.setVisible(false);
    if (this.crowd) this.crowd.object.visible = false;
  }

  private advance() {
    this.idx++;
    if (this.idx >= GOAL) { this.finishRound(); return; }
    this.beginTrain();
  }

  private workDoors() {
    if (!this.active || this.disposed || this.phase !== 'door') return;
    this.doors++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'station door opened' });
    this.game.hud.toast('DOORS OPEN!', `Train ${this.idx + 1}/${GOAL} - +${PAY.petty} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.doorOpen = 1;
    if (this.token) {
      this.phase = 'token'; this.phaseLeft = TOKEN_TIME;
      this.tokenMark.set(this.carX(this.idx) + 2.2, this.groundY + 0.6, ST.z + 3.2, 1);
      this.tokenMark.setVisible(true);
      this.game.hud.toast('LOST TOKEN!', 'A token fell on the platform - find it for double pay');
    } else {
      this.phase = 'depart'; this.phaseLeft = DEPART_TIME;
    }
  }

  private holdCrowd() {
    if (!this.active || this.disposed || this.phase !== 'crush') return;
    this.crushed++;
    this.game.hud.toast('CROWD HELD!', `Train ${this.idx + 1}/${GOAL} - crowd back, doors next`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.crowd) this.crowd.object.visible = false;
    this.phase = 'door'; this.phaseLeft = DOOR_TIME;
  }

  private findToken() {
    if (!this.active || this.disposed || this.phase !== 'token') return;
    this.tokensFound++;
    const pay = PAY.petty * 2;
    this.game.bus.emit('cash', { amount: pay, reason: 'lost token found' });
    this.game.hud.toast('TOKEN FOUND!', `Double pay - +${pay} dollars`);
    this.tokenMark.setVisible(false);
    this.phase = 'depart'; this.phaseLeft = DEPART_TIME;
  }

  private finishRound() {
    this.rounds++;
    this.active = false; this.phase = 'idle';
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'station shift complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'subway-station-shift', text: `All 5 trains worked - ${this.doors} doors, ${this.crushed} crushes held, ${this.tokensFound} tokens - +${PAY.job} dollars` });
    this.game.hud.toast('ROUND COMPLETE!', `5 trains worked - ${this.doors} doors, ${this.crushed} crushes held, ${this.tokensFound} tokens - +${PAY.job} dollars`);
    this.cleanup();
  }

  private endRound(why: string) {
    if (!this.active) return;
    this.active = false; this.phase = 'idle';
    this.game.bus.emit('mission', { kind: 'fail', id: 'subway-station-shift', text: why });
    this.game.hud.toast('ROUND OVER', why);
    this.cleanup();
  }

  private cleanup() {
    this.workRing.setVisible(false); this.workBeam.setVisible(false); this.tokenMark.setVisible(false);
    this.door.visible = false; this.train.visible = false;
    if (this.crowd) this.crowd.object.visible = false;
    this.setHud('');
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - ST.x, cam.z - ST.z) < NEAR;
    this.group.visible = camNear || this.active;
    this.ring.set(ST.x, this.groundY + 0.06, ST.z, 3.4 + Math.sin(this.game.time * 3) * 0.3);
    this.ring.setVisible(camNear && !this.active);
    if (!this.active) {
      if (!camNear) return;
      const p = this.game.player.position;
      if (!this.game.dead && !this.game.player.vehicle && (p.x - ST.x) ** 2 + (p.z - ST.z) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'subway-station-start', x: ST.x, y: this.groundY + 1, z: ST.z, r: 5, priority: 4,
          label: `Start station round - 5 trains, 3 minutes, finish pays ${PAY.job} dollars`,
          act: () => this.startRound(),
        });
      }
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRound('The 3-minute round ran out'); return; }
    this.phaseLeft -= dt;
    this.pollAcc += dt;
    if (this.pollAcc >= 0.5) { this.pollAcc = 0; this.pollUpstream(); }
    const cx = this.carX(this.idx);
    if (this.phase === 'arrive') {
      const k = 1 - Math.max(0, this.phaseLeft / ARRIVE_TIME);
      this.trainZ = -72 + k * 31;
      if (this.phaseLeft <= 0) {
        if (this.crush) { this.phase = 'crush'; this.phaseLeft = CRUSH_TIME;
          if (this.crowd) { this.crowd.object.visible = true; this.crowd.object.position.set(cx + 1.8, this.groundY, ST.z + 2.2); this.crowd.object.rotation.y = Math.PI; try { this.crowd.play('idle', 0.1); } catch { /* optional */ } }
          this.game.hud.toast('CRUSH!', `Train ${this.idx + 1}/${GOAL} - hold the crowd back or lose this train`);
        } else { this.phase = 'door'; this.phaseLeft = DOOR_TIME; }
      }
    } else if (this.phase === 'crush') {
      this.crowdT += dt;
      if (this.crowd) this.crowd.object.position.y = this.groundY + Math.abs(Math.sin(this.crowdT * 6)) * 0.12;
      if (this.phaseLeft <= 0) { this.game.hud.toast('TRAIN LOST!', `Train ${this.idx + 1}/${GOAL} left in the crush`); this.phase = 'depart'; this.phaseLeft = DEPART_TIME; }
    } else if (this.phase === 'door') {
      if (this.phaseLeft <= 0) { this.game.hud.toast('TRAIN LOST!', `Train ${this.idx + 1}/${GOAL} left - doors never opened`); this.phase = 'depart'; this.phaseLeft = DEPART_TIME; }
    } else if (this.phase === 'token') {
      if (this.phaseLeft <= 0) { this.game.hud.toast('TOKEN GONE', 'The lost token was swept away'); this.tokenMark.setVisible(false); this.phase = 'depart'; this.phaseLeft = DEPART_TIME; }
    } else if (this.phase === 'depart') {
      const k = 1 - Math.max(0, this.phaseLeft / DEPART_TIME);
      this.trainZ = ST.z + k * 32;
      if (this.phaseLeft <= 0) this.advance();
    }
    this.train.position.z = this.trainZ;
    if (this.doorOpen < 1 && (this.phase === 'door' || this.phase === 'token' || this.phase === 'depart')) {
      if (this.phase === 'door') this.doorOpen = Math.min(1, this.doorOpen + dt * 2.5);
    }
    this.door.position.set(this.doorBase.x + this.doorOpen * 1.1, this.doorBase.y, this.doorBase.z);
    this.doorMat.emissiveIntensity = this.phase === 'crush' ? 2 + Math.sin(this.game.time * 8) * 0.8 : 1.2;
    const want = this.phase === 'crush' || this.phase === 'door' || this.phase === 'token';
    if (want) {
      const tx = this.phase === 'token' ? cx + 2.2 : cx;
      const tz = this.phase === 'token' ? ST.z + 3.2 : ST.z + 1.35;
      const col = this.phase === 'crush' ? 0xff5a3c : 0xffd23f;
      this.blip.x = tx; this.blip.z = tz; this.blip.color = this.phase === 'crush' ? '#ff5a3c' : '#ffd23f'; this.blip.size = 9;
      this.game.frameBlips.push(this.blip);
      this.workRing.set(tx, this.groundY + 0.06, tz, 2.4 + Math.sin(this.game.time * 5) * 0.3);
      this.workRing.setColor(col); this.workRing.setVisible(true);
      this.workBeam.set(tx, this.groundY, tz, 1); this.workBeam.setColor(col); this.workBeam.setVisible(true);
      const p = this.game.player.position;
      if (!this.game.dead && !this.game.player.vehicle && (p.x - tx) ** 2 + (p.z - tz) ** 2 < 20.25) {
        if (this.phase === 'crush') (this.game as any).interact?.offer({
          id: 'subway-station-crowd', x: tx, y: this.groundY + 1, z: tz, r: 4.5, priority: 5, hold: 1,
          label: `CRUSH train ${this.idx + 1}/${GOAL} - hold to work, hold the crowd back (${Math.ceil(this.phaseLeft)}s)`,
          act: () => this.holdCrowd(),
        });
        else if (this.phase === 'door') (this.game as any).interact?.offer({
          id: 'subway-station-door', x: tx, y: this.groundY + 1, z: tz, r: 4.5, priority: 5, hold: 1,
          label: `${this.idx + 1}/${GOAL} train ${cx === ST.x ? 'CENTRE' : cx < ST.x ? 'WEST' : 'EAST'} car - hold to work, open doors +${PAY.petty} dollars (${Math.ceil(this.phaseLeft)}s)`,
          act: () => this.workDoors(),
        });
        else (this.game as any).interact?.offer({
          id: 'subway-station-token', x: tx, y: this.groundY + 1, z: tz, r: 4.5, priority: 5, hold: 1,
          label: `LOST TOKEN - hold to work, find it for double pay +${PAY.petty * 2} dollars (${Math.ceil(this.phaseLeft)}s)`,
          act: () => this.findToken(),
        });
      }
    } else {
      this.workRing.setVisible(false); this.workBeam.setVisible(false);
    }
    if (this.crowd && this.phase === 'crush' && Math.hypot(cam.x - cx, cam.z - ST.z) < 120) { try { this.crowd.update(dt); } catch { /* not ready */ } }
    const phaseText = this.phase === 'arrive' ? 'train arriving' : this.phase === 'crush' ? `CRUSH ${Math.ceil(this.phaseLeft)}s` : this.phase === 'door' ? `open doors ${Math.ceil(this.phaseLeft)}s` : this.phase === 'token' ? `lost token ${Math.ceil(this.phaseLeft)}s` : 'train leaving';
    this.setHud(`STATION SHIFT ${this.idx + 1}/${GOAL} - ${phaseText} - doors ${this.doors}, crushes held ${this.crushed}, tokens ${this.tokensFound} - ${Math.ceil(this.timeLeft)}s left${this.subwayPhase ? ` - subway ${this.subwayPhase}` : ''}${this.shiftInfo ? ` - ${this.shiftInfo}` : ''}`);
  }

  dispose() {
    this.disposed = true; this.active = false;
    try { this.ring.remove(); this.workRing.remove(); this.workBeam.remove(); this.tokenMark.remove(); } catch { /* already gone */ }
    this.door.geometry.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m !== this.door) m.geometry.dispose(); });
    delete (this.game as any).subwayStationShift;
  }
}
