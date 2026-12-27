/**
 * S3430 - Tool Library, Palm Flats: the belt is the queue. A stucco lending front
 * on sand (CX 352, CZ -522, ground y 0) with a coral return belt carrying six tools
 * round in front of it, a lettered neon TOOLS sign, a desk and a parked car at the
 * kerb. The Belt Grab: an offer at the desk for PAY.petty starts a 120-second shift;
 * grab 6 tools as they pass the south edge of the belt, a missed pass costs 10 s,
 * 6 grabs pay PAY.job. Belt runs at rest; desk lamp pulses on one unique material.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = 352, CZ = -522;
const NEAR = 300;
const FRONT_Z = CZ + 5.5;          // stucco front wall, faces +z (south, show camera)
const DESK = { x: CX, z: CZ + 10.5 };
const GRAB = { x: CX, z: CZ + 8 }; // south edge of the belt, mid-way
const BELT_Y = 0.95;
const HX = 6, ZN = CZ + 2.5, ZS = CZ + 8; // belt: x CX+-6, z ZN .. ZS (south edge is the grab edge)
const PERIM = 2 * (HX * 2 + (ZS - ZN)); // 35 m loop
const SHIFT_TIME = 120, NEED = 6, MISS_COST = 10, BELT_SPEED = 1.8;
const TOOL_NAMES = ['Torque Wrench', 'Impact Driver', 'Pipe Wrench', 'Multimeter', 'Hex Set', 'Bench Saw'];

export class RoomToolLibrary implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private blip = { x: CX, z: CZ, color: '#ff6b5a', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lampMat: THREE.MeshStandardMaterial;
  private tools: THREE.Mesh[] = [];
  private toolGeo = new THREE.BoxGeometry(0.55, 0.3, 0.35);
  private beltS = 0;
  private inWindow: boolean[] = new Array(6).fill(false);
  private running = false;
  private left = 0;
  private grabs = 0;
  private grabIdx = -1;
  private car: { destroyed?: boolean } | null = null;
  private disposed = false;
  private visible = false;

  constructor(private game: Game) {
    (game as any).toolLibrary = this;
    this.group.name = 'tool-library-belt';
    this.game.gfx.scene.add(this.group);
    this.lampMat = mats.unique({ color: 0xffe9b8, emissive: 0xffc94d, emissiveIntensity: 1.4, roughness: 0.4 });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.buildFront();
    this.buildBelt();
    this.buildProps();
    this.ring = inst.add('ring', { x: GRAB.x, y: 0.05, z: GRAB.z, scale: 2.5, color: 0xff6b5a, owner: this.group });
    const v = this.game.spawnVehicle('sedan', new THREE.Vector3(352, 0.9, -485.6), Math.PI / 2, 0x2ec4b6);
    v.input.handbrake = true;
    this.car = v as unknown as typeof this.car;
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false); });
  }

  private part(list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    if (rx) g.rotateX(rx);
    if (ry) g.rotateY(ry);
    g.translate(x, y, z);
    list.push(g);
  }

  private merged(list: THREE.BufferGeometry[], mat: THREE.Material) {
    const geo = mergeGeometries(list, false);
    list.forEach((g) => g.dispose());
    if (!geo) return;
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = false; m.receiveShadow = true;
    m.matrixAutoUpdate = false; m.updateMatrix();
    this.group.add(m);
  }

  private buildFront() {
    const stucco = mats.std({ color: 0xe8d9b8, roughness: 0.9 });
    const coral = mats.std({ color: 0xff6b5a, roughness: 0.6 });
    const teal = mats.std({ color: 0x2ec4b6, roughness: 0.5, metalness: 0.2 });
    const s: THREE.BufferGeometry[] = [], c: THREE.BufferGeometry[] = [], t: THREE.BufferGeometry[] = [];
    // stucco shell: front wall, side walls, roof, counter, pillars
    this.part(s, 16, 3.8, 0.3, CX, 1.9, FRONT_Z);
    this.part(s, 0.3, 3.8, 6, CX - 8, 1.9, CZ + 2.5);
    this.part(s, 0.3, 3.8, 6, CX + 8, 1.9, CZ + 2.5);
    this.part(s, 16.6, 0.25, 6.6, CX, 3.95, CZ + 2.5);
    this.part(s, 10, 1.1, 0.4, CX, 0.55, CZ + 2.1);
    this.part(s, 0.5, 3.8, 0.5, CX - 7, 1.9, FRONT_Z + 0.2);
    this.part(s, 0.5, 3.8, 0.5, CX + 7, 1.9, FRONT_Z + 0.2);
    // coral trim: awning, bands, door, roof edge
    this.part(c, 12, 0.12, 3, CX, 3.3, CZ + 7.2, -0.35);
    this.part(c, 16.2, 0.25, 0.36, CX, 3.55, FRONT_Z + 0.05);
    this.part(c, 16.6, 0.18, 0.3, CX, 4.0, FRONT_Z + 0.15);
    this.part(c, 1.4, 2.4, 0.12, CX - 4.5, 1.2, FRONT_Z + 0.1);
    this.part(c, 0.14, 2.4, 0.14, CX - 3.8, 1.2, FRONT_Z + 0.12);
    // teal: window panes, sills, roof side trim
    this.part(t, 2.6, 1.6, 0.12, CX - 1.5, 2.1, FRONT_Z + 0.1);
    this.part(t, 2.6, 1.6, 0.12, CX + 2.5, 2.1, FRONT_Z + 0.1);
    this.part(t, 3, 0.12, 0.2, CX - 1.5, 1.24, FRONT_Z + 0.12);
    this.part(t, 3, 0.12, 0.2, CX + 2.5, 1.24, FRONT_Z + 0.12);
    this.part(t, 0.3, 0.18, 6.6, CX - 8.2, 4.0, CZ + 2.5);
    this.part(t, 0.3, 0.18, 6.6, CX + 8.2, 4.0, CZ + 2.5);
    this.merged(s, stucco); this.merged(c, coral); this.merged(t, teal);
  }

  private buildBelt() {
    const coral = mats.std({ color: 0xff6b5a, roughness: 0.6 });
    const teal = mats.std({ color: 0x2ec4b6, roughness: 0.5, metalness: 0.2 });
    const bed: THREE.BufferGeometry[] = [], frame: THREE.BufferGeometry[] = [];
    // coral belt bed: four strips at y BELT_Y
    this.part(bed, HX * 2 + 0.4, 0.12, 0.7, CX, BELT_Y, ZN); // north
    this.part(bed, HX * 2 + 0.4, 0.12, 0.7, CX, BELT_Y, ZS); // south (grab edge)
    this.part(bed, 0.7, 0.12, ZS - ZN, CX - HX, BELT_Y, (ZN + ZS) / 2);
    this.part(bed, 0.7, 0.12, ZS - ZN, CX + HX, BELT_Y, (ZN + ZS) / 2);
    // teal rails + legs
    this.part(frame, HX * 2 + 0.4, 0.12, 0.1, CX, BELT_Y + 0.18, ZN - 0.3);
    this.part(frame, HX * 2 + 0.4, 0.12, 0.1, CX, BELT_Y + 0.18, ZS + 0.3);
    this.part(frame, 0.1, 0.12, ZS - ZN, CX - HX - 0.3, BELT_Y + 0.18, (ZN + ZS) / 2);
    this.part(frame, 0.1, 0.12, ZS - ZN, CX + HX + 0.3, BELT_Y + 0.18, (ZN + ZS) / 2);
    for (const sx of [-1, 0, 1]) for (const sz of [-1, 1]) {
      this.part(frame, 0.15, BELT_Y, 0.15, CX + sx * HX, BELT_Y / 2, sz < 0 ? ZN : ZS);
    }
    this.merged(bed, coral); this.merged(frame, teal);
    // six tools riding the loop
    const matsCycle = [coral, teal, mats.std({ color: 0xe8d9b8, roughness: 0.9 })];
    for (let i = 0; i < 6; i++) {
      const m = new THREE.Mesh(this.toolGeo, matsCycle[i % 3]);
      m.castShadow = false;
      this.group.add(m);
      this.tools.push(m);
    }
  }

  private buildProps() {
    props.add(this.group, 'neon', { x: CX, y: 3.0, z: FRONT_Z + 0.35, text: 'TOOLS', color: 0x2ec4b6 });
    props.add(this.group, 'lamp', { x: CX - 7.5, z: CZ + 9.5 });
    props.add(this.group, 'desk', { x: DESK.x, z: DESK.z, rotY: Math.PI, text: 'BELT' });
    props.add(this.group, 'stall', { x: CX + 8.8, z: CZ + 2, rotY: -Math.PI / 2, text: 'RETURN', color: 0xff6b5a });
    props.add(this.group, 'floodlight', { x: CX - 8.5, z: CZ + 9.5 });
    props.add(this.group, 'crates', { x: CX + 7.5, z: CZ + 9.5 });
    // desk lamp: turquoise stem + one unique emissive shade
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.4, 8), mats.std({ color: 0x2ec4b6, roughness: 0.5 }));
    stem.position.set(DESK.x + 0.8, 0.7, DESK.z - 0.4);
    const shade = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), this.lampMat);
    shade.position.set(DESK.x + 0.8, 1.45, DESK.z - 0.4);
    this.group.add(stem, shade);
  }

  private loopPoint(s: number, out: { x: number; z: number; yaw: number }) {
    const d = ((s % PERIM) + PERIM) % PERIM;
    if (d < HX * 2) { out.x = CX - HX + d; out.z = ZN; out.yaw = Math.PI / 2; }
    else if (d < HX * 2 + (ZS - ZN)) { out.x = CX + HX; out.z = ZN + d - HX * 2; out.yaw = 0; }
    else if (d < HX * 4 + (ZS - ZN)) { out.x = CX + HX - (d - HX * 2 - (ZS - ZN)); out.z = ZS; out.yaw = -Math.PI / 2; }
    else { out.x = CX - HX; out.z = ZS - (d - HX * 4 - (ZS - ZN)); out.yaw = Math.PI; }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private startShift() {
    if (this.running) return;
    if (!charge(this.game, PAY.petty, 'tool library belt shift')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start a belt shift`);
      return;
    }
    this.running = true; this.left = SHIFT_TIME; this.grabs = 0;
    for (const t of this.tools) t.visible = true;
    this.inWindow.fill(false);
    this.game.bus.emit('toast', { big: 'BELT SHIFT', small: `Grab ${NEED} tools - ${SHIFT_TIME} seconds` });
  }

  private grabTool() {
    if (!this.running || this.grabIdx < 0) return;
    const t = this.tools[this.grabIdx];
    if (!t.visible) return;
    t.visible = false;
    this.grabs++;
    this.inWindow[this.grabIdx] = false;
    this.game.bus.emit('toast', { big: `GRABBED ${this.grabs}/${NEED}`, small: TOOL_NAMES[this.grabIdx] });
    if (this.grabs >= NEED) this.endShift(true);
  }

  private endShift(pay: boolean) {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    if (pay) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'tool library belt shift' });
      this.game.bus.emit('toast', { big: 'SHIFT BANKED', small: `+${PAY.job} dollars - all ${NEED} tools grabbed` });
    } else if (this.left <= 0 || this.grabs > 0) {
      this.game.hud.toast('SHIFT OVER', `Only ${this.grabs}/${NEED} tools - the belt keeps turning`);
    }
    for (const t of this.tools) t.visible = true;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.beltS += d * BELT_SPEED;
    const p = { x: 0, z: 0, yaw: 0 };
    const player = this.game.player.position;
    const nearDesk = !this.game.player.vehicle && !this.game.dead && (player.x - DESK.x) ** 2 + (player.z - DESK.z) ** 2 < 36;
    this.grabIdx = -1;
    for (let i = 0; i < this.tools.length; i++) {
      this.loopPoint(this.beltS + (i * PERIM) / 6, p);
      const t = this.tools[i];
      if (!t.visible) { this.inWindow[i] = false; continue; }
      t.position.set(p.x, BELT_Y + 0.21, p.z);
      t.rotation.y = p.yaw;
      // grab window: south edge, |x - CX| < 1.4 (belt runs westward there)
      const inWin = p.z === ZS && Math.abs(p.x - CX) < 1.4;
      if (inWin) this.grabIdx = i;
      if (this.running && nearDesk) {
        if (inWin && !this.inWindow[i]) this.inWindow[i] = true;
        else if (!inWin && this.inWindow[i]) {
          this.inWindow[i] = false;
          this.left -= MISS_COST;
          this.game.hud.toast('MISSED PASS', `-${MISS_COST} seconds - grab the next one`);
        }
      } else if (!inWin) this.inWindow[i] = false;
    }
    if (this.running) {
      this.left -= d;
      this.setHud(`BELT ${this.grabs}/${NEED} - ${Math.max(0, Math.ceil(this.left))}s left`);
      if (this.left <= 0) this.endShift(false);
    } else this.setHud('');
    this.lampMat.emissiveIntensity = 1.2 + Math.sin(this.game.time * 3) * 0.45;
    if ((player.x - CX) ** 2 + (player.z - CZ) ** 2 < 22500) this.game.frameBlips.push(this.blip);
    if (this.game.dead || this.game.player.vehicle) return;
    const interact = (this.game as any).interact;
    if (!interact?.offer) return;
    if (this.running && this.grabIdx >= 0 && (player.x - GRAB.x) ** 2 + (player.z - GRAB.z) ** 2 < 36) {
      interact.offer({ id: 'tool-library-grab', x: GRAB.x, y: 1, z: GRAB.z, r: 4, priority: 5, label: `Grab ${TOOL_NAMES[this.grabIdx]}`, act: () => this.grabTool() });
    } else if (!this.running && nearDesk) {
      interact.offer({ id: 'tool-library-shift', x: DESK.x, y: 1, z: DESK.z, r: 4, priority: 3, label: `Start belt shift - ${PAY.petty} dollars`, act: () => this.startShift() });
    }
  }

  debug() {
    return { active: this.running, visible: this.visible, x: CX, z: CZ, grabs: this.grabs, left: Math.max(0, Math.ceil(this.left)), beltS: +this.beltS.toFixed(1) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.toolGeo) m.geometry.dispose(); });
    this.toolGeo.dispose();
    this.lampMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    if (this.car && !(this.car as any).destroyed && this.game.player.vehicle !== (this.car as unknown as never)) {
      this.game.removeVehicle(this.car as unknown as Parameters<Game['removeVehicle']>[0]);
    }
    delete (this.game as any).toolLibrary;
  }
}
