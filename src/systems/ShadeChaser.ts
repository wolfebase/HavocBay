import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 1175, CZ = -330;
const NEAR = 300;
const RUN_S = 360;
const OPEN_H = 11, CLOSE_H = 15;
const SHADE_R = 7.5;
const MARKS: ReadonlyArray<readonly [number, number]> = [
  [CX - 32, CZ - 14], [CX - 10, CZ + 12], [CX + 14, CZ - 12], [CX + 34, CZ + 10],
];

const _col = new THREE.Color();
const _m = new THREE.Matrix4();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0, rz = 0, rx = 0) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z); parts.push(tint(flat(g), hex));
}
function merged(parts: THREE.BufferGeometry[]): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!geo) return null;
  const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
  m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
  return m;
}

/** Shade Chaser - run the cool side of the street. A shade canopy drifts
 *  across the field, faster as the hour passes. Standing in sun builds heat
 *  (sprinting through sun builds it twice as fast), standing in shade cools
 *  you. Claim 4 shade marks while the shade covers them before it drifts
 *  away: 4 marks in 6 minutes pays PAY.gig; a burn or a lost shade costs 10 s. */
export class ShadeChaser implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private shade: THREE.Mesh | null = null;
  private shadeMat!: THREE.MeshStandardMaterial;
  private rings: ReturnType<typeof inst.batch> | null = null;
  private myMats: THREE.Material[] = [];
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#7fe8ff', size: 9 };

  private running = false;
  private left = RUN_S;
  private markIdx = 0;
  private heat = 0;
  private shadeX = CX; private shadeZ = CZ;
  private dir = 1;
  private runT = 0;
  private checkAcc = 0;
  private prevX = 0; private prevZ = 0;
  private distAcc = 0;
  private shadeWasNear = false;
  private lostFired = false;
  private lastShadeKey = '';

  constructor(private game: Game) {
    (game as any).shadeChaser = this;
    this.group.name = 'shade-chaser';
    this.game.gfx.scene.add(this.group);
    const y = this.yAt(CX, CZ);
    this.buildField(y);
    this.buildShade();
    this.rings = inst.batch('ring', MARKS.length + 1, { owner: this.group, base: new THREE.Matrix4().makeScale(2.5, 2.5, 2.5), color: 0x7fe8ff });
    this.syncRings(true);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aeeeff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.prevX = this.game.player.position.x; this.prevZ = this.game.player.position.z;
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private yAt(x: number, z: number): number { return this.game.city?.heightAt(x, z) ?? 8; }

  private buildField(y: number) {
    const parts: THREE.BufferGeometry[] = [];
    // sand patches, low bushes and stones scattered around the field (never on the stall line)
    for (let i = 0; i < 14; i++) {
      const bx = CX - 52 + ((i * 37) % 104), bz = CZ - 30 + ((i * 23) % 60);
      if (Math.hypot(bx - CX, bz - CZ) < 12) continue;
      part(parts, new THREE.CylinderGeometry(2.2, 2.6, 0.14, 7), i % 2 ? 0xd8c49a : 0xc9b586, bx, y + 0.07, bz);
      part(parts, new THREE.SphereGeometry(0.9 + (i % 3) * 0.25, 7, 5), 0x3d7a3a, bx + 1.2, y + 0.5, bz + 0.8, 0, 0, Math.PI / 2);
      part(parts, new THREE.BoxGeometry(0.7, 0.5, 0.6), 0x8a8f96, bx - 1.4, y + 0.25, bz - 1, (i % 5) * 0.4);
    }
    // cool-water trough and a few hay bales near the stall
    part(parts, new THREE.BoxGeometry(3.2, 0.7, 1.2), 0x6b4a2e, CX - 5.5, y + 0.35, CZ + 4.2);
    part(parts, new THREE.BoxGeometry(3.0, 0.3, 1.0), 0x35b6d8, CX - 5.5, y + 0.75, CZ + 4.2);
    part(parts, new THREE.CylinderGeometry(0.8, 0.8, 1.5, 9), 0xc9a83c, CX + 5.5, y + 0.8, CZ + 4.5, 0, 0, Math.PI / 2);
    part(parts, new THREE.CylinderGeometry(0.8, 0.8, 1.5, 9), 0xb89430, CX + 7.5, y + 0.8, CZ + 3.2, 0, 0, Math.PI / 2);
    const m = merged(parts); if (m) this.group.add(m);
    props.add(this.group, 'stall', { x: CX, z: CZ, text: 'COOL SHADE', color: 0x35c8e8 });
    props.add(this.group, 'neon', { x: CX + 1, y: y + 4.2, z: CZ - 4.5, text: 'SHADE', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX - 6, z: CZ - 5 });
    props.add(this.group, 'crates', { x: CX + 6, z: CZ - 5.5, color: 0x35c8e8 });
    props.add(this.group, 'cones', { x: CX - 4, z: CZ + 8, color: 0xff8a3c });
  }

  private buildShade() {
    this.shadeMat = mats.unique({ color: 0x2a7fa8, roughness: 0.8, emissive: 0x0a3a4a, emissiveIntensity: 0.5 }) as THREE.MeshStandardMaterial;
    this.myMats.push(this.shadeMat);
    const parts: THREE.BufferGeometry[] = [];
    // cool ground disc under the canopy (the actual shade patch)
    part(parts, new THREE.CylinderGeometry(SHADE_R, SHADE_R * 1.05, 0.12, 20), 0x1d6f96, 0, 0.06, 0);
    part(parts, new THREE.CylinderGeometry(SHADE_R * 0.7, SHADE_R * 0.7, 0.14, 16), 0x2a8fb8, 0, 0.07, 0);
    // four poles and a big striped canopy that casts the shade
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      part(parts, new THREE.CylinderGeometry(0.09, 0.11, 3.6, 6), 0x8a5a3a, Math.cos(a) * SHADE_R * 0.72, 1.8, Math.sin(a) * SHADE_R * 0.72);
    }
    part(parts, new THREE.ConeGeometry(SHADE_R * 1.15, 1.6, 12), 0x35c8e8, 0, 4.4, 0);
    part(parts, new THREE.ConeGeometry(SHADE_R * 0.8, 1.2, 12), 0xbfeef7, 0, 4.6, 0);
    part(parts, new THREE.SphereGeometry(0.45, 8, 6), 0xffe14d, 0, 5.5, 0);
    const m = merged(parts);
    if (!m) return;
    // swap the canopy tone to the unique material so it can pulse when a mark is covered
    this.shade = m;
    this.shadeMat.color.setHex(0x35c8e8);
    this.group.add(this.shade);
    this.shade.position.set(this.shadeX, this.yAt(CX, CZ), this.shadeZ);
  }

  private shadeSpeed(): number {
    const h = this.game.gfx?.timeOfDay ?? 13;
    const hourF = Math.max(0, Math.min(1, (h - OPEN_H) / (CLOSE_H - OPEN_H)));
    return this.running ? 2.8 + hourF * 3.2 + Math.min(2, this.runT / 120) : 0.7 + hourF * 0.6;
  }

  private stepShade(d: number) {
    this.shadeX += this.dir * this.shadeSpeed() * d;
    if (this.shadeX > CX + 48) { this.shadeX = CX + 48; this.dir = -1; }
    else if (this.shadeX < CX - 48) { this.shadeX = CX - 48; this.dir = 1; }
    this.shadeZ = CZ + Math.sin((this.shadeX - CX) * 0.055 + (this.running ? this.runT * 0.12 : this.game.time * 0.02)) * 16;
    if (this.shade) {
      const y = this.yAt(this.shadeX, this.shadeZ);
      const key = `${Math.round(this.shadeX * 2)}|${Math.round(this.shadeZ * 2)}|${Math.round(y * 2)}`;
      if (key !== this.lastShadeKey) {
        this.lastShadeKey = key;
        this.shade.position.set(this.shadeX, y, this.shadeZ);
      }
    }
    if (this.running) {
      const mark = MARKS[this.markIdx];
      const nearMark = mark && (this.shadeX - mark[0]) ** 2 + (this.shadeZ - mark[1]) ** 2 < 100;
      if (nearMark && !this.shadeWasNear) { this.shadeWasNear = true; this.lostFired = false; }
      if (this.shadeWasNear && !nearMark && !this.lostFired) {
        this.lostFired = true; this.shadeWasNear = false;
        this.left -= 10;
        this.game.hud.toast('SHADE LOST', 'The shade drifted off the mark. -10 seconds');
        if (this.left <= 0) this.endRun(false, 'Out of time');
      }
      this.shadeMat.emissiveIntensity = nearMark ? 1.4 : 0.5;
    } else {
      this.shadeMat.emissiveIntensity = 0.5 + Math.sin(this.game.time * 2) * 0.15;
    }
  }

  private heatCheck() {
    if (!this.running) return;
    const p = this.game.player.position;
    const inShade = (p.x - this.shadeX) ** 2 + (p.z - this.shadeZ) ** 2 < SHADE_R * SHADE_R;
    const sprinting = this.distAcc > 6.5; // metres travelled in the last second
    this.distAcc = 0;
    if (inShade) {
      this.heat = Math.max(0, this.heat - 2);
    } else {
      this.heat += sprinting ? 2 : 1;
      if (this.heat >= 5) {
        this.heat = 0;
        this.left -= 10;
        this.game.hud.toast('BURNED', 'Too much sun. -10 seconds - get under the shade');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.45 });
        if (this.left <= 0) this.endRun(false, 'Burned out of time');
      }
    }
  }

  private syncRings(force = false) {
    if (!this.rings) return;
    const key = `${this.running}|${this.markIdx}|${this.heat}`;
    if (!force && key === (this.rings as any).__sig) return;
    (this.rings as any).__sig = key;
    for (let i = 0; i < MARKS.length; i++) {
      const m = MARKS[i];
      _m.makeTranslation(m[0], this.yAt(m[0], m[1]) + 0.15, m[1]);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _col.setHex(i < this.markIdx ? 0x3cdc5a : i === this.markIdx && this.running ? 0xffe14d : 0x7fe8ff));
    }
    _m.makeTranslation(CX, this.yAt(CX, CZ) + 0.15, CZ);
    this.rings.setMatrixAt(MARKS.length, _m);
    this.rings.setColorAt(MARKS.length, _col.setHex(this.running ? 0xffe14d : 0x7fe8ff));
  }

  busy(): boolean { return this.running; }

  start() {
    if (this.running || this.disposed) return;
    const h = this.game.gfx?.timeOfDay ?? 13;
    if (!(h >= OPEN_H && h < CLOSE_H)) { this.game.hud.toast('SHADE CLOSED', 'Open 11:00-15:00 - the sun is too low'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('SHADE CHASER', 'Get out of the car first'); return; }
    this.running = true; this.left = RUN_S; this.markIdx = 0; this.heat = 0;
    this.runT = 0; this.checkAcc = 0; this.distAcc = 0;
    this.shadeWasNear = false; this.lostFired = false;
    this.shadeX = CX - 40; this.shadeZ = CZ; this.dir = 1;
    this.prevX = this.game.player.position.x; this.prevZ = this.game.player.position.z;
    this.game.bus.emit('mission', { kind: 'start', id: 'shade-chaser', text: 'Chase the shade and claim 4 marks' });
    this.game.hud.toast('SHADE CHASER', 'Stay under the canopy - claim 4 marks');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
    this.syncRings(true);
  }

  stop() { this.endRun(false, 'Chase over'); }

  private endRun(ok: boolean, why: string) {
    if (!this.running) return;
    this.running = false; this.setHud('');
    this.syncRings(true);
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'shade chaser' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'shade-chaser' });
      this.game.hud.toast('SHADE CHASER', `${PAY.gig} dollars - cool and collected`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'shade-chaser' });
      this.game.hud.toast('SHADE CHASER', why);
    }
  }

  private claimMark() {
    if (!this.running || this.markIdx >= MARKS.length) return;
    const p = this.game.player.position;
    const mark = MARKS[this.markIdx];
    const inShade = (p.x - this.shadeX) ** 2 + (p.z - this.shadeZ) ** 2 < SHADE_R * SHADE_R;
    const atMark = (p.x - mark[0]) ** 2 + (p.z - mark[1]) ** 2 < 36;
    if (!inShade || !atMark) return;
    this.markIdx++;
    this.shadeWasNear = false; this.lostFired = false;
    this.heat = Math.max(0, this.heat - 2);
    this.syncRings(true);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45 });
    if (this.markIdx >= MARKS.length) { this.endRun(true, ''); return; }
    this.game.hud.toast(`SHADE MARK ${this.markIdx}/4`, 'Next mark is lit - chase the canopy');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.stepShade(d);
    const p = this.game.player.position;
    this.distAcc += Math.hypot(p.x - this.prevX, p.z - this.prevZ);
    this.prevX = p.x; this.prevZ = p.z;
    const h = this.game.gfx?.timeOfDay ?? 13;
    if (this.running) {
      this.runT += d;
      this.left -= d;
      if (this.game.player.vehicle || this.game.dead) { this.endRun(false, 'You left the chase'); return; }
      this.checkAcc += dt;
      if (this.checkAcc >= 1) { this.checkAcc = 0; this.heatCheck(); }
      const mark = MARKS[this.markIdx];
      if (mark) {
        this.blip.x = mark[0]; this.blip.z = mark[1];
        this.game.frameBlips.push(this.blip);
        const inShade = (p.x - this.shadeX) ** 2 + (p.z - this.shadeZ) ** 2 < SHADE_R * SHADE_R;
        const atMark = (p.x - mark[0]) ** 2 + (p.z - mark[1]) ** 2 < 36;
        this.setHud(`SHADE ${this.markIdx}/4 - ${Math.ceil(Math.max(0, this.left))}s - heat ${this.heat}${inShade ? ' - cool' : ' - sun!'}`);
        if (inShade && atMark) {
          (this.game as any).interact?.offer({
            id: 'shade-chaser-claim', x: mark[0], y: this.yAt(mark[0], mark[1]) + 1, z: mark[1], r: 6, priority: 5,
            label: `Claim shade mark ${this.markIdx + 1} of 4`, act: () => this.claimMark(),
          });
        } else if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
          (this.game as any).interact?.offer({
            id: 'shade-chaser-stop', x: CX, y: this.yAt(CX, CZ) + 1, z: CZ, r: 10, priority: 3,
            label: 'Give up the chase', act: () => this.stop(),
          });
        }
      }
      if (this.left <= 0) this.endRun(false, 'Out of time');
      return;
    }
    this.setHud('');
    this.syncRings();
    if (h >= OPEN_H && h < CLOSE_H && !this.game.dead && !this.game.player.vehicle
      && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
      (this.game as any).interact?.offer({
        id: 'shade-chaser', x: CX, y: this.yAt(CX, CZ) + 1, z: CZ, r: 10, priority: 3,
        label: `Shade Chaser - ${PAY.gig} dollars, 4 marks`,
        act: () => this.start(),
      });
      this.game.frameBlips.push(this.blip);
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, marks: this.markIdx, heat: this.heat, left: Math.ceil(this.left), shadeX: Math.round(this.shadeX), shadeZ: Math.round(this.shadeZ) };
  }

  dispose() {
    this.disposed = true;
    this.endRun(false, 'Chase over');
    this.rings?.dispose(); this.rings = null;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    for (const m of this.myMats) m.dispose();
    this.group.traverse((o) => { const mm = o as THREE.Mesh; if (mm.isMesh) mm.geometry.dispose(); });
    delete (this.game as any).shadeChaser;
  }
}
