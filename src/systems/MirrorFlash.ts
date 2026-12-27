import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 1196, CZ = 40, GY = 13.4, NEAR = 300;
const RUN_S = 240, BLIND_S = 6, GATE_S = 12;
const TOWERS = [{ x: 1188, z: 28 }, { x: 1196, z: 28 }, { x: 1204, z: 28 }];
const MIRRORS = [{ x: 1189, z: 37 }, { x: 1196, z: 37 }, { x: 1203, z: 37 }];

interface Cam { cone: THREE.Mesh; coneMat: THREE.MeshBasicMaterial; lens: THREE.Mesh; lensMat: THREE.MeshBasicMaterial; yaw: number; blind: number; phase: number; }

export class MirrorFlash implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private cams: Cam[] = [];
  private guards: CharacterModel[] = [];
  private guardCones: THREE.Mesh[] = [];
  private guardMat: THREE.MeshBasicMaterial;
  private gateDoor: THREE.Mesh | null = null;
  private plates: THREE.MeshBasicMaterial[] = [];
  private beams: InstHandle[] = [];
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#7df9ff', size: 9 };
  private running = false; private gateOpen = 0; private timeLeft = 0;
  private tripleDone = false; private gigPaid = false; private heistPaid = false;
  private elapsed = 0; private guardAlert = 0; private guardCool = 0;
  private disposed = false; private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).mirrorFlash = this;
    this.group.name = 'mirror-flash';
    this.game.gfx.scene.add(this.group);
    this.guardMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false });
    this.build();
    this.ring = inst.add('ring', { x: CX, y: GY + 0.15, z: 28, scale: 6, color: 0x7df9ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef6ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private gy(x: number, z: number) { return this.game.city.heightAt(x, z); }

  private part(list: THREE.BufferGeometry[], hex: number, w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    if (ry) g.rotateY(ry);
    g.translate(x, y, z);
    const cols: number[] = [];
    const n = g.attributes.position.count;
    for (let i = 0; i < n; i++) cols.push(((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255);
    g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    list.push(g);
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // Gate wall (south of gate line, z 28), two piers + top beam, ground-level gap for the door.
    for (const x of [1184, 1208]) { this.part(parts, 0x3a424c, 1.2, 5.2, 1.2, x, this.gy(x, 28) + 2.6, 28); this.part(parts, 0x22262c, 1.6, 0.5, 1.6, x, this.gy(x, 28) + 0.25, 28); }
    this.part(parts, 0x4a545f, 26, 1.1, 1.1, CX, this.gy(CX, 28) + 5.6, 28);
    this.part(parts, 0x7df9ff, 26, 0.18, 0.18, CX, this.gy(CX, 28) + 5.05, 28.6);
    this.part(parts, 0x4a545f, 12, 4.2, 0.5, CX, this.gy(CX, 28) + 2.1, 29.2); // back wall behind door track
    for (let i = 0; i < 5; i++) this.part(parts, 0x2c323a, 0.25, 4.2, 0.3, 1187 + i * 4.5, this.gy(CX, 28) + 2.1, 28.8);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) { const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.6 })); m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    // Sliding gate door (own mesh so it can move).
    const doorGeo = new THREE.BoxGeometry(11.4, 3.8, 0.35).toNonIndexed();
    this.myGeos.push(doorGeo);
    this.gateDoor = new THREE.Mesh(doorGeo, mats.std({ color: 0x8a2020, roughness: 0.5, metalness: 0.5 }));
    this.gateDoor.position.set(CX, this.gy(CX, 28) + 1.9, 28.6); this.gateDoor.castShadow = false;
    this.group.add(this.gateDoor);
    // Camera towers + mirror posts merged into one static mesh.
    const tp: THREE.BufferGeometry[] = [];
    TOWERS.forEach((t, i) => {
      this.part(tp, 0x565e68, 0.7, 7.2, 0.7, t.x, this.gy(t.x, t.z) + 3.6, t.z);
      this.part(tp, 0x2c323a, 1.6, 0.5, 1.6, t.x, this.gy(t.x, t.z) + 0.25, t.z);
      this.part(tp, 0x6b7683, 1.3, 0.9, 1.3, t.x, this.gy(t.x, t.z) + 7.6, t.z);
      const lensMat = mats.uniqueBasic({ color: 0xff3040 });
      const lens = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), lensMat);
      lens.position.set(t.x, this.gy(t.x, t.z) + 7.6, t.z + 0.75);
      this.group.add(lens);
      const coneMat = mats.uniqueBasic({ color: 0xffd23f, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide });
      const coneGeo = new THREE.CircleGeometry(11, 16, -0.5, 1).rotateX(-Math.PI / 2);
      this.myGeos.push(coneGeo);
      const cone = new THREE.Mesh(coneGeo, coneMat);
      cone.position.set(t.x, this.gy(t.x, t.z) + 0.15, t.z + 0.6); cone.renderOrder = 2;
      this.group.add(cone);
      this.cams.push({ cone, coneMat, lens, lensMat, yaw: 0, blind: 0, phase: i * 2.1 });
    });
    MIRRORS.forEach((m, i) => {
      this.part(tp, 0x9aa3ad, 0.22, 2.4, 0.22, m.x, this.gy(m.x, m.z) + 1.2, m.z);
      this.part(tp, 0x6b7683, 0.7, 0.5, 0.7, m.x, this.gy(m.x, m.z) + 0.25, m.z);
      const plateMat = mats.uniqueBasic({ color: 0xcfefff });
      const pg = new THREE.PlaneGeometry(1.1, 1.1).toNonIndexed(); this.myGeos.push(pg);
      const plate = new THREE.Mesh(pg, plateMat);
      plate.position.set(m.x, this.gy(m.x, m.z) + 2.4, m.z + 0.15); plate.rotation.y = Math.PI; // face north, toward towers
      this.group.add(plate); this.plates.push(plateMat);
      this.beams.push(inst.add('beam', { x: m.x, y: this.gy(m.x, m.z) + 2.4, z: m.z, sx: 0.5, sy: 10, sz: 0.5, color: 0xffffff, owner: this.group, visible: false }));
    });
    const tgeo = mergeGeometries(tp, false);
    tp.forEach((g) => g.dispose());
    if (tgeo) { const m = new THREE.Mesh(tgeo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.65 })); m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    // Dressing: gantry over the gate, neon, floodlights, lamps (PropKit handles ground height).
    props.add(this.group, 'gantry', { x: CX, z: 22, rotY: Math.PI, text: 'MIRROR GATE', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: CX, y: this.gy(CX, 34) + 4.2, z: 34.4, text: 'BLIND THEM ALL', color: 0x35e0ff });
    props.add(this.group, 'floodlight', { x: 1186, z: 31, rotY: 0.6, color: 0x7df9ff });
    props.add(this.group, 'floodlight', { x: 1206, z: 31, rotY: -0.6, color: 0x7df9ff });
    props.add(this.group, 'lamp', { x: 1185, z: 38 });
    props.add(this.group, 'lamp', { x: 1207, z: 38 });
    props.add(this.group, 'barrier', { x: 1186, z: 44, rotY: 0.3, color: 0xd8322a });
    props.add(this.group, 'barrier', { x: 1206, z: 44, rotY: -0.3, color: 0xd8322a });
    // Two guards patrolling the mirror yard.
    for (let i = 0; i < 2; i++) {
      const cm = new CharacterModel(MODELS[i ? 'woman' : 'man']);
      cm.applyLook(randomLook('gang', i === 1, () => 0.3 + i * 0.17));
      cm.whenReady.then(() => cm.play('idle', 0)).catch(() => {});
      cm.object.position.set(1192 + i * 8, this.gy(1192 + i * 8, 42), 42);
      this.group.add(cm.object); this.guards.push(cm);
      const cg = new THREE.CircleGeometry(8, 14, -0.55, 1.1).rotateX(-Math.PI / 2); this.myGeos.push(cg);
      const cone = new THREE.Mesh(cg, this.guardMat);
      cone.position.set(cm.object.position.x, this.gy(1192 + i * 8, 42) + 0.12, 42); cone.renderOrder = 2;
      this.group.add(cone); this.guardCones.push(cone);
    }
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 19 || h < 2; }

  start() { this.begin(); }
  private begin() {
    if (this.running) return;
    this.running = true; this.timeLeft = RUN_S; this.elapsed = 0;
    this.tripleDone = false; this.gigPaid = false; this.heistPaid = false; this.gateOpen = 0;
    for (const c of this.cams) c.blind = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'mirror-flash', text: 'Flash the mirrors in sweep order' });
    this.game.hud.toast('MIRROR FLASH', 'Blind all 3 cameras at once');
  }
  stop() { this.endRun(false); }
  private endRun(ok: boolean) {
    if (!this.running) return;
    this.running = false; this.gateOpen = 0; this.setHud('');
    if (this.gateDoor) this.gateDoor.position.x = CX;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'mirror-flash' });
  }
  busy() { return this.running; }

  /** Camera whose sweep crosses centre next: the next mirror the player must flash. */
  private nextTarget(): number {
    let best = 0, bestD = Infinity;
    for (let i = 0; i < 3; i++) {
      const toCentre = Math.abs((this.elapsed * 0.55 + this.cams[i].phase) % Math.PI - Math.PI / 2);
      if (toCentre < bestD) { bestD = toCentre; best = i; }
    }
    return best;
  }

  private flash(i: number) {
    if (!this.running) return;
    const t = this.nextTarget();
    if (i !== t) {
      for (const c of this.cams) c.blind = 0;
      this.game.wanted.addHeat(30);
      this.game.bus.emit('crime', { kind: 'mirror-flash-wrong', heat: 0, position: this.game.player.position.clone() });
      this.game.hud.toast('WRONG MIRROR', '+30 heat - all cameras awake');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5, position: this.game.player.position });
      return;
    }
    this.cams[i].blind = BLIND_S;
    this.plates[i].color.setHex(0xffffff);
    this.beams[i].setVisible(true);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: this.game.player.position });
    this.game.hud.toast(`MIRROR ${i + 1} BLINDED`, `${BLIND_S}s - next mirror in sweep order`);
    if (this.cams.every((c) => c.blind > 0)) {
      this.gateOpen = GATE_S; this.tripleDone = true;
      if (!this.gigPaid) { this.gigPaid = true; this.game.bus.emit('cash', { amount: PAY.gig, reason: 'mirror flash gate' }); this.game.hud.toast('GATE OPEN', `+${PAY.gig} dollars - get through`); }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    this.elapsed += d;
    const isOpen = this.open();
    // Sweep cones (always animate so the sequence is readable, blinded ones go dim).
    for (let i = 0; i < this.cams.length; i++) {
      const c = this.cams[i];
      c.yaw = Math.sin(this.elapsed * 0.55 + c.phase) * 0.75;
      c.cone.rotation.y = c.yaw;
      if (this.running) c.blind = Math.max(0, c.blind - d);
      const blinded = c.blind > 0;
      c.coneMat.opacity = blinded ? 0.06 : 0.28;
      c.lensMat.color.setHex(blinded ? 0x223344 : 0xff3040);
      if (blinded && !this.beams[i].visible) this.beams[i].setVisible(true);
      else if (!blinded && this.beams[i].visible) this.beams[i].setVisible(false);
      this.plates[i].color.setHex(blinded ? 0xaeeeff : 0xcfefff);
    }
    if (this.gateOpen > 0) {
      this.gateOpen -= d;
      if (this.gateDoor) this.gateDoor.position.x = CX + (1 - Math.max(0, this.gateOpen - (GATE_S - 1)) / 1) * 5.4 * Math.min(1, (GATE_S - this.gateOpen) * 2);
      if (this.gateOpen <= 0 && this.gateDoor) this.gateDoor.position.x = CX;
    }
    // Guards patrol the yard; alert if the player walks in their cone while running.
    this.guardCool -= d;
    for (let i = 0; i < this.guards.length; i++) {
      const g = this.guards[i], t = 42 + Math.sin(this.elapsed * 0.3 + i * Math.PI) * 3.5;
      const x = 1192 + i * 8 + Math.sin(this.elapsed * 0.22 + i * 2) * 3;
      g.object.position.set(x, this.gy(x, t), t);
      g.object.rotation.y = Math.sin(this.elapsed * 0.22 + i * 2) > 0 ? 0.5 : -0.5;
      g.update(d);
      const cone = this.guardCones[i];
      cone.position.set(x, this.gy(x, t) + 0.12, t); cone.rotation.y = g.object.rotation.y;
    }
    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.endRun(false); this.game.hud.toast('TOO LATE', 'The cameras reset'); }
      // Leaving through the gate pays the heist if all three were blinded together.
      const p = this.game.player.position;
      if (this.tripleDone && this.gateOpen > 0 && p.z < 25.5 && !this.heistPaid) {
        this.heistPaid = true;
        this.game.bus.emit('cash', { amount: PAY.heist, reason: 'mirror flash heist' });
        this.game.hud.toast('THROUGH THE GATE', `+${PAY.heist} dollars`);
        this.endRun(true);
      }
      if (this.running) {
        const nxt = this.nextTarget() + 1;
        this.setHud(`MIRROR ${nxt} NEXT - blinded ${this.cams.filter((c) => c.blind > 0).length}/3 - ${Math.ceil(this.timeLeft)}s`);
      }
    } else if (isOpen && !this.game.dead && !this.game.player.vehicle) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - 28) ** 2 < 36) {
        (this.game as any).interact?.offer({ id: 'mirror-flash-entry', x: CX, y: this.gy(CX, 28) + 1, z: 28, r: 5, priority: 5, label: `Enter - ${PAY.petty} dollars`, act: () => { if (charge(this.game, PAY.petty, 'mirror flash entry')) this.begin(); else this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); } });
        this.setHud(`MIRROR GATE - flash mirrors in sweep order - ${PAY.petty} dollars to enter`);
      } else this.setHud('');
    } else this.setHud('');
    // Mirror offers while running (hold to flash).
    if (this.running) {
      const p = this.game.player.position;
      MIRRORS.forEach((m, i) => {
        if ((p.x - m.x) ** 2 + (p.z - m.z) ** 2 < 16) {
          (this.game as any).interact?.offer({ id: `mirror-flash-${i}`, x: m.x, y: this.gy(m.x, m.z) + 1.5, z: m.z, r: 4, priority: 7, hold: 0.8, label: `Flash mirror ${i + 1}`, act: () => this.flash(i) });
        }
      });
    }
    if (this.running || isOpen) this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, open: this.open(), blinded: this.cams.filter((c) => c.blind > 0).length, gateOpen: this.gateOpen > 0, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), nextTarget: this.running ? this.nextTarget() + 1 : 0 };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const c of this.cams) { c.coneMat.dispose(); c.lensMat.dispose(); }
    this.guardMat.dispose();
    for (const m of this.plates) m.dispose();
    this.beams.forEach((b) => b.remove());
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).mirrorFlash;
  }
}
