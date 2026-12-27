/**
 * S4012 Neon Strip delivery gone wrong - the slide is the sorter.
 * A delivery van lists toward the kerb on the west pavement of street x = 246.
 * Its boxes only roll toward the kerb while the van is on the list, so you
 * gather on the list, not on the crash. A level-van grab costs 10 seconds.
 * 6 grabs pay PAY.job. Auto-starts every 6 real minutes, 09:00-18:00, 60-90 s.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 234, CZ = 292;
const VAN_X = 232, VAN_Z = 292;
const KERB_X = 236.4;
const OPEN_H = 9, CLOSE_H = 18;
const AUTO_EVERY = 360;
const NEED = 6;
const BOXES = 8;
const NEAR = 300;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _zAxis = new THREE.Vector3(0, 0, 1);
const _yAxis = new THREE.Vector3(0, 1, 0);

interface BoxState { sx: number; sz: number; tx: number; tz: number; yaw: number; slide: number; taken: boolean; }

export class NeonDeliveryTip implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private ring: InstHandle;
  private batch: InstBatch;
  private lampMat = mats.unique({ color: 0x111111, emissive: 0x35e0ff, emissiveIntensity: 0.4, roughness: 0.4 });
  private lampHead: THREE.Mesh;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private van: Vehicle | null = null;
  private driver: CharacterModel | null = null;
  private boxes: BoxState[] = [];
  private live = false;
  private timeLeft = 0;
  private grabs = 0;
  private list = 0;
  private phaseT = 0;
  private phase: 'level' | 'rising' | 'listed' | 'falling' = 'level';
  private nextAuto = 0;
  private pollT = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).neonDeliveryTip = this;
    this.group.name = 'neon-delivery-tip';
    this.dyn.name = 'neon-delivery-tip-dyn';
    this.dyn.visible = false;
    // At rest: only the DELIVERY sign and one ring (scale 3). Van, boxes, floodlight, cones, lamp and driver are in dyn (hidden).
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ, rotY: Math.PI / 2, text: 'DELIVERY', color: 0x35e0ff });
    props.add(this.dyn, 'floodlight', { x: 230, z: 296, rotY: Math.PI, color: 0x35e0ff });
    props.add(this.dyn, 'cones', { x: 230.5, z: 288, rotY: Math.PI / 2, color: 0xff7a1e });
    const poleGeo = new THREE.CylinderGeometry(0.07, 0.09, 3.2, 8);
    const pole = new THREE.Mesh(poleGeo, mats.std({ color: 0x3a3f46, roughness: 0.6, metalness: 0.6 }));
    pole.position.set(230, 1.6, 292); pole.castShadow = false;
    this.lampHead = new THREE.Mesh(new THREE.SphereGeometry(0.32, 12, 10), this.lampMat);
    this.lampHead.position.set(230, 3.3, 292); this.lampHead.castShadow = false;
    this.dyn.add(pole, this.lampHead);
    this.group.add(this.dyn);
    game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0x35e0ff, owner: this.group });
    this.batch = inst.batch('box', BOXES, { owner: this.dyn, base: new THREE.Matrix4().makeScale(0.85, 0.85, 0.85), color: 0xc98a3a });
    this.batch.visible = false;
    for (let i = 0; i < BOXES; i++) {
      this.boxes.push({ sx: VAN_X + 0.4, sz: VAN_Z - 2.6 + (i % 4) * 1.45, tx: KERB_X, tz: VAN_Z - 2.6 + (i % 4) * 1.45 + (i >= 4 ? 0.6 : -0.6), yaw: (i % 3 - 1) * 0.25, slide: 0, taken: false });
      this.placeBox(i);
    }
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef4ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    this.nextAuto = this.game.time + AUTO_EVERY;
  }

  busy(): boolean { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, grabs: this.grabs, listing: this.list > 0.15, list: Math.round(this.list * 100) / 100, timeLeft: this.live ? Math.ceil(this.timeLeft) : 0, van: !!this.van && !this.van.destroyed, open: this.hoursOpen() };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.live || this.disposed) return;
    try {
      const kind = 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
      this.van = this.game.spawnVehicle(kind, new THREE.Vector3(VAN_X, 0.9, VAN_Z), 0, 0x35e0ff);
      this.van.input.handbrake = true; this.van.input.throttle = 0; this.van.input.steer = 0;
    } catch { this.van = null; }
    if (!this.van) { this.game.hud.toast('VAN STILL COMING', 'Try again in a moment'); return; }
    this.spawnDriver();
    for (const b of this.boxes) { b.slide = 0; b.taken = false; }
    this.batch.visible = true;
    for (let i = 0; i < BOXES; i++) this.placeBox(i);
    this.live = true; this.grabs = 0; this.list = 0; this.phase = 'level'; this.phaseT = 2.5;
    this.timeLeft = 60 + Math.random() * 30;
    this.dyn.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-delivery-tip', text: 'Gather the boxes while the van lists' });
    this.game.hud.toast('DELIVERY GONE WRONG', 'Grab boxes only while the van lists');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactSoft_heavy_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
  }

  private spawnDriver() {
    if (this.driver) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.37));
      m.object.position.set(233.4, 0, 296.4); m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.dyn.add(m.object);
      this.driver = m;
    } catch { this.driver = null; }
  }

  private placeBox(i: number) {
    const b = this.boxes[i];
    if (b.taken) { _m.makeScale(0, 0, 0); this.batch.setMatrixAt(i, _m); return; }
    const x = b.sx + (b.tx - b.sx) * b.slide;
    const z = b.sz + (b.tz - b.sz) * b.slide;
    const y = 1.55 + (0.45 - 1.55) * b.slide;
    _q.setFromAxisAngle(_yAxis, b.yaw + b.slide * 0.3);
    _m.compose(_p.set(x, y, z), _q, _s.set(1, 1, 1));
    this.batch.setMatrixAt(i, _m);
    this.batch.setColorAt(i, new THREE.Color(0xc98a3a));
  }

  private pinVan() {
    const v = this.van;
    if (!v || v.destroyed || this.game.player.vehicle === v) return;
    _q.setFromAxisAngle(_zAxis, -this.list * 0.42);
    v.body.setRotation(_q, true);
    v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true;
  }

  private grab(i: number) {
    if (!this.live || this.boxes[i].taken) return;
    if (this.list > 0.15) {
      this.boxes[i].taken = true; this.boxes[i].slide = 1; this.placeBox(i);
      this.grabs++;
      this.game.hud.toast(`BOX ${this.grabs}/${NEED} ON THE LIST`, this.grabs >= NEED ? 'Load cleared - paid' : 'On the list - grab the next one');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5 }); } catch { /* optional */ }
      if (this.grabs >= NEED) this.finish(true);
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('LEVEL VAN', '-10 seconds - wait for the list');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 }); } catch { /* optional */ }
      if (this.timeLeft <= 0) this.finish(false);
    }
  }

  private finish(ok: boolean) {
    if (!this.live) return;
    this.live = false;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'neon delivery tip' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'neon-delivery-tip' });
      this.game.hud.toast('LOAD CLEARED', `+${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'neon-delivery-tip' });
      this.game.hud.toast('LOAD LOST', 'The van was righted empty-handed');
    }
    this.cleanupRun();
    this.nextAuto = this.game.time + AUTO_EVERY;
  }

  stop() { if (this.live) this.finish(false); }

  private cleanupRun() {
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) {
      try { this.game.removeVehicle(this.van); } catch { /* gone */ }
    }
    this.van = null;
    if (this.driver) { this.dyn.remove(this.driver.object); this.driver = null; }
    this.list = 0; this.batch.visible = false;
    this.dyn.visible = false;
    this.setHud('');
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !camFar;
    if (camFar) { this.setHud(''); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    this.pollT -= d;
    if (this.pollT <= 0) {
      this.pollT = 0.1;
      if (!this.live && this.hoursOpen() && this.game.time >= this.nextAuto) this.start();
    }
    if (!this.live) {
      if (this.hoursOpen() && onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'neon-delivery-tip-join', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: `Join the tip - ${NEED} boxes on the list, ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    this.phaseT -= d;
    if (this.phase === 'level' && this.phaseT <= 0) { this.phase = 'rising'; this.phaseT = 2; }
    else if (this.phase === 'rising') {
      this.list = Math.min(1, this.list + d / 2);
      if (this.list >= 1) { this.phase = 'listed'; this.phaseT = 2.5; }
    } else if (this.phase === 'listed' && this.phaseT <= 0) { this.phase = 'falling'; this.phaseT = 2; }
    else if (this.phase === 'falling') {
      this.list = Math.max(0, this.list - d / 2);
      if (this.list <= 0) { this.phase = 'level'; this.phaseT = 3; }
    }
    this.pinVan();
    this.lampMat.emissiveIntensity = this.list > 0.15 ? 1.6 + Math.sin(this.game.time * 10) * 0.5 : 0.35;
    if (this.list > 0.15) {
      for (let i = 0; i < BOXES; i++) {
        const b = this.boxes[i];
        if (b.taken || b.slide >= 1) continue;
        const before = b.slide;
        b.slide = Math.min(1, b.slide + d * 0.35 * this.list);
        if (b.slide !== before) this.placeBox(i);
      }
    }
    if (this.driver && !camFar) { try { this.driver.update(d); } catch { /* clip loading */ } }
    this.setHud(this.list > 0.15 ? `ON THE LIST - grab ${this.grabs}/${NEED} - ${Math.ceil(this.timeLeft)}s` : `VAN LEVEL - wait for the list - ${Math.ceil(this.timeLeft)}s`);
    this.blip.x = KERB_X; this.blip.z = CZ;
    this.game.frameBlips.push(this.blip);
    if (onFoot) {
      let best = -1; let bestD = 3.2 * 3.2;
      for (let i = 0; i < BOXES; i++) {
        const b = this.boxes[i];
        if (b.taken) continue;
        const x = b.sx + (b.tx - b.sx) * b.slide, z = b.sz + (b.tz - b.sz) * b.slide;
        const dd = (p.x - x) ** 2 + (p.z - z) ** 2;
        if (dd < bestD) { bestD = dd; best = i; }
      }
      if (best >= 0) {
        const b = this.boxes[best];
        const x = b.sx + (b.tx - b.sx) * b.slide, z = b.sz + (b.tz - b.sz) * b.slide;
        (this.game as any).interact?.offer({
          id: 'neon-delivery-tip-grab', x, y: 1, z, r: 3.2, priority: 7,
          label: this.list > 0.15 ? `Grab box ${this.grabs + 1}/${NEED} - on the list` : `Grab box - level van, -10s`,
          act: () => this.grab(best),
        });
      }
    }
  }

  dispose() {
    this.disposed = true;
    if (this.live) { this.live = false; this.cleanupRun(); }
    else if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) { try { this.game.removeVehicle(this.van); } catch { /* gone */ } this.van = null; }
    this.game.gfx.scene.remove(this.group);
    this.ring.remove(); this.batch.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).neonDeliveryTip;
  }
}
