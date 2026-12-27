import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { bridgeProfile, BRIDGE } from '../world/IslandLayout';

const BX = -410;
const ANCHOR_Z = 880;
const RAIL_X = BRIDGE.girder - 0.25; // parapet line used by Bridge.ts deckBox
const NEAR = 350;
const RESCUE_SECS = 240;
const GUST_EVERY = 25;
const GUST_LEN = 4;
const HAUL_HOLD = 1.5;
const SPOTS: { z: number; side: 1 | -1 }[] = [
  { z: 960, side: 1 },
  { z: 1130, side: -1 },
  { z: 1300, side: 1 },
  { z: 1480, side: -1 },
];

interface Jumper { model: CharacterModel; x: number; y: number; z: number; side: number; done: boolean; lift: number; }
interface Daredevil { model: CharacterModel; z: number; side: number; }

export class BridgeJumperRescue implements System {
  static anchor = { x: -410, z: 880, r: 120 };
  private group = new THREE.Group();
  private railKit = new THREE.Group();
  private disposed = false;
  private ring!: InstHandle;
  private beam!: InstHandle;
  private hoop!: InstHandle;
  private profile: { pts: [number, number][]; y: Float32Array } | null = null;
  private jumpers: Jumper[] = [];
  private daredevil: Daredevil | null = null;
  private active = false;
  private startTime = 0;
  private deadline = 0;
  private gustActive = false;
  private gustNext = 0;
  private gustAnnounced = false;
  private acc = 0;
  private lastHud = '';
  private hud: HTMLDivElement | null = null;
  private blip: Blip = { x: BX, z: ANCHOR_Z, color: '#ff5a4a', size: 10 };
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).bridgeJumperRescue = this;
    this.group.name = 'bridge-jumper-rescue';
    this.railKit.name = 'bridge-jumper-rescue-rail';
    this.group.add(this.railKit);
    this.game.gfx.scene.add(this.group);
    try { this.profile = bridgeProfile(); } catch { this.profile = null; }
    this.buildRailKit();
    this.beam = inst.add('beam', { x: BX, y: 0, z: ANCHOR_Z, sy: 14, color: 0xff5a4a, owner: this.group });
    this.ring = inst.add('ring', { x: BX, y: 1, z: ANCHOR_Z, scale: 3, color: 0xff5a4a, owner: this.group, visible: false });
    this.hoop = inst.add('hoop', { x: BX, y: 2, z: ANCHOR_Z, scale: 0.8, rotY: Math.PI / 2, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private deckY(z: number): number {
    const p = this.profile;
    if (!p || p.pts.length < 2) return Math.max(0, (z - 500.5) * 0.06);
    if (z <= p.pts[0][1]) return p.y[0];
    if (z >= p.pts[p.pts.length - 1][1]) return p.y[p.y.length - 1];
    const idx = Math.min(p.pts.length - 2, Math.max(0, Math.floor((z - p.pts[0][1]) / 4)));
    const t = Math.min(1, Math.max(0, (z - p.pts[idx][1]) / 4));
    return p.y[idx] + (p.y[idx + 1] - p.y[idx]) * t;
  }

  private buildRailKit() {
    const steel: THREE.BufferGeometry[] = [];
    const orange: THREE.BufferGeometry[] = [];
    const up = new THREE.Vector3(0, 1, 0), zAxis = new THREE.Vector3(0, 0, 1), dir = new THREE.Vector3(), q = new THREE.Quaternion();
    const box = (parts: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number, pitch = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (pitch) q.setFromAxisAngle(new THREE.Vector3(1, 0, 0), pitch); else q.identity();
      g.applyQuaternion(q);
      g.translate(x, y, z);
      parts.push(g);
    };
    for (const side of [1, -1] as const) {
      const x = BX + side * RAIL_X;
      let prevZ = 840;
      for (let z = 840; z <= 1620; z += 8) {
        const y0 = this.deckY(prevZ), y1 = this.deckY(z);
        const dy = y1 - y0, len = Math.hypot(dz(prevZ, z), dy);
        dir.set(0, dy, z - prevZ).normalize();
        q.setFromUnitVectors(zAxis, dir);
        const g = new THREE.BoxGeometry(0.12, 0.12, len + 0.1).toNonIndexed();
        g.applyQuaternion(q);
        g.translate(x, (y0 + y1) / 2 + 1.25, (prevZ + z) / 2);
        steel.push(g);
        box(steel, x, y1 + 0.62, z, 0.14, 1.25, 0.14);
        if (z % 40 === 0) {
          const t = new THREE.TorusGeometry(0.45, 0.11, 8, 16).toNonIndexed();
          t.rotateY(Math.PI / 2);
          t.translate(x, y1 + 1.55, z);
          orange.push(t);
        }
        prevZ = z;
      }
    }
    const finish = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      if (!parts.length) return;
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.railKit.add(mesh);
    };
    finish(steel, mats.std({ color: 0x4a5258, roughness: 0.5, metalness: 0.7 }));
    finish(orange, mats.std({ color: 0xff7a1a, roughness: 0.6 }));
    function dz(a: number, b: number) { return b - a; }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 22; }

  private start() {
    if (this.active || !this.open() || this.disposed) return;
    this.clearPeople();
    this.active = true;
    this.startTime = this.game.time;
    this.deadline = this.game.time + RESCUE_SECS;
    this.gustNext = this.game.time + GUST_EVERY;
    this.gustActive = false; this.gustAnnounced = false;
    SPOTS.forEach((s, i) => {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.13));
      m.object.position.set(BX + s.side * RAIL_X, this.deckY(s.z) + 1.25, s.z);
      m.object.rotation.y = s.side > 0 ? -Math.PI / 2 : Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.jumpers.push({ model: m, x: BX + s.side * RAIL_X, y: this.deckY(s.z) + 1.25, z: s.z, side: s.side, done: false, lift: 0 });
    });
    const d = new CharacterModel(MODELS.man);
    d.applyLook(randomLook('beach', false, () => 0.4));
    d.object.position.set(BX + RAIL_X, this.deckY(900) + 1.25, 900);
    d.whenReady.then(() => d.play('idle', 0)).catch(() => {});
    this.group.add(d.object);
    this.daredevil = { model: d, z: 900, side: 1 };
    this.beam.setVisible(false);
    this.hoop.setVisible(false);
    this.game.bus.emit('mission', { kind: 'start', id: 'bridge-jumper-rescue', text: 'Haul 4 jumpers off the Fortuna Bridge rail' });
    this.game.hud.toast('RESCUE!', 'Haul 4 jumpers off the rail - in order');
  }

  private haul(j: Jumper) {
    if (j.done || this.disposed) return;
    j.done = true;
    if (this.gustActive) {
      this.deadline -= 10;
      this.game.hud.toast('GUST!', 'Hauling in a gust cost 10 seconds');
    }
    this.hoop.set(BX + j.side * RAIL_X, j.y + 0.6, j.z, 0.9);
    this.hoop.setVisible(true);
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'bridge jumper rescued' });
    this.game.hud.toast('JUMPER HAULED', `+${PAY.petty} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(j.x, j.y + 1, j.z) });
    const done = this.jumpers.filter((x) => x.done).length;
    if (done >= SPOTS.length) this.finish(true);
  }

  private catchDaredevil() {
    if (!this.daredevil || this.disposed) return;
    this.deadline -= 10;
    this.game.hud.toast('DAREDEVIL CAUGHT', 'That cost 10 seconds');
    this.group.remove(this.daredevil.model.object);
    this.daredevil = null;
  }

  private finish(ok: boolean) {
    const elapsed = this.game.time - this.startTime;
    this.active = false;
    if (ok) {
      const fast = elapsed < 40;
      const pay = fast ? PAY.big * 2 : PAY.big;
      this.game.bus.emit('cash', { amount: pay, reason: 'bridge rescue complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'bridge-jumper-rescue' });
      this.game.hud.toast(fast ? 'SPEED RESCUE!' : 'ALL RESCUED', `+${pay} dollars - ${Math.round(elapsed)} seconds`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'bridge-jumper-rescue' });
      this.game.hud.toast('RESCUE FAILED', ok ? '' : 'The gusts scattered the jumpers');
    }
    this.clearPeople();
    this.ring.setVisible(false); this.hoop.setVisible(false); this.beam.setVisible(true);
    this.setHud('');
  }

  private clearPeople() {
    for (const j of this.jumpers) this.group.remove(j.model.object);
    this.jumpers.length = 0;
    if (this.daredevil) { this.group.remove(this.daredevil.model.object); this.daredevil = null; }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - BX, dz = cam.z - ANCHOR_Z;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const open = this.open();
    const p = this.game.player.position;
    if (!this.active) {
      this.beam.setVisible(open);
      this.ring.setVisible(false);
      this.setHud(open ? 'BRIDGE RESCUE - start at the north tower rail' : 'BRIDGE RESCUE - open 10:00 to 22:00');
      if (open && !this.game.dead && (p.x - BX) ** 2 + (p.z - ANCHOR_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'bridge-jumper-rescue-start', x: BX, y: 1, z: ANCHOR_Z, r: 6, priority: 6, hold: 1, vehicleOk: true,
          label: `Start bridge rescue - ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    // 1 Hz gust check
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      if (!this.gustActive && this.game.time >= this.gustNext) {
        this.gustActive = true; this.gustAnnounced = false;
      } else if (this.gustActive && this.game.time >= this.gustNext + GUST_LEN) {
        this.gustActive = false;
        this.gustNext = this.game.time + GUST_EVERY;
      }
    }
    if (this.gustActive && !this.gustAnnounced) {
      this.gustAnnounced = true;
      this.game.hud.toast('GUST!', 'The rail is shaking - hauls cost 10 seconds');
    }
    this.railKit.position.x = this.gustActive ? Math.sin(this.game.time * 28) * 0.09 : 0;
    const left = this.deadline - this.game.time;
    if (left <= 0) { this.finish(false); return; }
    const cur = this.jumpers.find((j) => !j.done);
    if (!cur) { this.finish(true); return; }
    this.blip.x = cur.x; this.blip.z = cur.z;
    this.game.frameBlips.push(this.blip);
    this.ring.set(cur.x, this.deckY(cur.z) + 0.1, cur.z, 2.4 + Math.sin(this.game.time * 4) * 0.3);
    this.ring.setColor(this.gustActive ? 0xff2222 : 0xff5a4a);
    this.ring.setVisible(true);
    // jumpers: sway, then haul animation (drop to deck, step in, vanish)
    for (const j of this.jumpers) {
      if (!j.done) {
        j.model.object.position.set(j.x, j.y, j.z);
        j.model.object.rotation.z = Math.sin(this.game.time * (this.gustActive ? 9 : 2) + j.z) * (this.gustActive ? 0.12 : 0.04);
        j.model.update(dt);
      } else if (j.lift < 1) {
        j.lift = Math.min(1, j.lift + dt * 1.4);
        j.model.object.position.set(j.x - j.side * j.lift * 2.2, j.y - j.lift * 1.25, j.z);
        j.model.object.rotation.z = 0;
        j.model.update(dt);
        if (j.lift >= 1) this.group.remove(j.model.object);
      }
    }
    if (this.hoop.visible && this.game.time - this.startTime > 0) {
      // keep hoop brief: hide once current target moves on / after a second via lift of hauled jumper
      const hauled = this.jumpers.some((j) => j.done && j.lift >= 1);
      if (hauled) this.hoop.setVisible(false);
    }
    // daredevil keeps climbing the east rail
    if (this.daredevil) {
      const d = this.daredevil;
      d.z += dt * 2.2;
      if (d.z > 1560) d.z = 900;
      const climb = Math.sin(this.game.time * 1.6) * 0.5 + 0.5;
      d.model.object.position.set(BX + d.side * RAIL_X, this.deckY(d.z) + 1.25 + climb * 0.7, d.z);
      d.model.object.rotation.y = -Math.PI / 2;
      d.model.update(dt);
      if (!this.game.dead && (p.x - d.model.object.position.x) ** 2 + (p.z - d.z) ** 2 < 9) {
        (this.game as any).interact?.offer({
          id: 'bridge-jumper-daredevil', x: d.model.object.position.x, y: 2, z: d.z, r: 3, priority: 8, hold: HAUL_HOLD, vehicleOk: true,
          label: 'Grab the daredevil', act: () => this.catchDaredevil(),
        });
      }
    }
    if (!this.game.dead && (p.x - cur.x) ** 2 + (p.z - cur.z) ** 2 < 16) {
      (this.game as any).interact?.offer({
        id: `bridge-jumper-haul-${cur.z}`, x: cur.x, y: 2, z: cur.z, r: 4, priority: 7, hold: HAUL_HOLD, vehicleOk: true,
        label: `Toss life-ring and haul - ${PAY.petty} dollars`,
        act: () => this.haul(cur),
      });
    }
    const hauled = this.jumpers.filter((j) => j.done).length;
    this.setHud(`RESCUE ${hauled}/4 - ${Math.max(0, Math.ceil(left))}s left${this.gustActive ? ' - GUST!' : ''}${this.daredevil ? ' - daredevil on the rail' : ''}`);
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      hauled: this.jumpers.filter((j) => j.done).length,
      jumpers: this.jumpers.length,
      daredevil: !!this.daredevil,
      gust: this.gustActive,
      timeLeft: this.active ? Math.max(0, Math.ceil(this.deadline - this.game.time)) : 0,
      open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    this.clearPeople();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.ring?.remove(); this.beam?.remove(); this.hoop?.remove();
    this.hud?.remove();
    delete (this.game as any).bridgeJumperRescue;
  }
}
