import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { Getaway } from './Getaway';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 82, CZ = -164;
const START_X = 70, START_Z = -135;
const NEAR = 350;
const HEIST_TIME = 240;
const HOLD = 1.5;
const SHIFT_CYCLE = 25;
const SHIFT_LEN = 5;
const SPOT_DIST = 3;
const SPOT_CD = 6;
const CELL_OFFS: readonly (readonly [number, number])[] = [
  [-18, -13], [18, -13], [-18, 13], [18, 13],
];
const CELL_NAMES = ['RAIN CELL', 'LIGHTNING CELL', 'HAIL CELL', 'FOG CELL'];
const SHIFT_NAMES = ['CLEAR SKY', 'RAIN FRONT', 'THUNDERHEAD', 'FOG BANK'];

interface Cell { x: number; z: number; name: string; mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; bottled: boolean; phase: number; }

export class StormCellHeist implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private readonly set = new THREE.Group();
  private disposed = false;
  private active = false;
  private cells: Cell[] = [];
  private ring!: InstHandle;
  private tech: CharacterModel | null = null;
  private wp = 0;
  private spotCd = 0;
  private bottledCount = 0;
  private timeLeft = HEIST_TIME;
  private shiftT = SHIFT_CYCLE;
  private shifting = 0;
  private shiftIdx = 0;
  private signMat: THREE.MeshStandardMaterial | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#27d8e8', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private hasRoom = false;
  private hasWeatherLife = false;
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[-28, -153, "the baker's cellar"], [-71, -54, "the tailor's hatch"], [11, -28, 'the ice cellar']], 120, 'storm bottles');
    (game as any).stormCellHeist = this;
    this.group.name = 'storm-cell-heist';
    this.set.name = 'storm-cell-heist-set';
    this.group.add(this.set);
    this.game.gfx.scene.add(this.group);
    try { this.hasRoom = !!this.game.feature('RoomStormLab'); } catch { this.hasRoom = false; }
    try { this.hasWeatherLife = !!(this.game as any).weatherLife; } catch { this.hasWeatherLife = false; }
    this.buildKit();
    this.buildCells();
    this.buildTech();
    this.ring = inst.add('ring', { x: START_X, y: 0.06, z: START_Z, scale: 2, color: 0x27d8e8, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#a8f0ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.fail('Busted - the storm blew itself out'); });
    this.set.visible = false;
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 3; }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number) {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(x, y, z);
    parts.push(g.toNonIndexed());
  }

  private merge(parts: THREE.BufferGeometry[], mat: THREE.Material, name: string) {
    const merged = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    const mesh = new THREE.Mesh(merged, mat);
    mesh.name = name;
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.set.add(mesh);
  }

  private buildKit() {
    const steel: THREE.BufferGeometry[] = [];
    const dark: THREE.BufferGeometry[] = [];
    const panel: THREE.BufferGeometry[] = [];
    // open-air storm lab kiosk: low perimeter walls + roof frame at the centre
    this.box(panel, 30, 0.18, 24, CX, 0.09, CZ);
    this.box(dark, 30, 2.6, 0.4, CX, 1.3, CZ - 12);
    this.box(dark, 30, 2.6, 0.4, CX, 1.3, CZ + 12);
    this.box(dark, 0.4, 2.6, 24, CX - 15, 1.3, CZ);
    this.box(dark, 0.4, 2.6, 24, CX + 15, 1.3, CZ);
    this.box(steel, 30, 0.3, 24, CX, 2.75, CZ);
    for (const sx of [-14, 14]) for (const sz of [-11, 11]) this.box(steel, 0.5, 2.7, 0.5, CX + sx, 1.35, CZ + sz);
    for (const sx of [-7, 0, 7]) this.box(steel, 0.25, 0.25, 22, CX + sx, 2.6, CZ);
    // console row along the north wall + tank pedestals under each cell
    for (const sx of [-9, -3, 3, 9]) {
      this.box(steel, 3.2, 1.05, 1.1, CX + sx, 0.52, CZ - 10.6);
      this.box(steel, 3.4, 0.06, 1.3, CX + sx, 1.08, CZ - 10.6);
      this.box(panel, 1.5, 0.9, 0.08, CX + sx + 0.4, 1.8, CZ - 10.6);
    }
    for (const [dx, dz] of CELL_OFFS) {
      this.box(steel, 2.4, 0.7, 2.4, CX + dx, 0.35, CZ + dz);
      this.box(panel, 2.6, 0.12, 2.6, CX + dx, 0.74, CZ + dz);
      this.box(steel, 0.18, 1.4, 0.18, CX + dx - 0.9, 1.4, CZ + dz - 0.9);
      this.box(steel, 0.18, 1.4, 0.18, CX + dx + 0.9, 1.4, CZ + dz - 0.9);
    }
    for (let i = 0; i < 5; i++) this.box(steel, 0.14, 0.14, 20, CX - 12 + i * 6, 3.1, CZ);
    this.merge(steel, mats.std({ color: 0x5a646e, roughness: 0.4, metalness: 0.7 }), 'storm-steel');
    this.merge(dark, mats.std({ color: 0x2a3238, roughness: 0.85 }), 'storm-dark');
    this.merge(panel, mats.std({ color: 0x38434c, roughness: 0.7 }), 'storm-panel');
    this.signMat = mats.unique({ color: 0x0a1a22, emissive: 0x27d8e8, emissiveIntensity: 1.2, roughness: 0.4 });
    this.myMats.push(this.signMat);
    const signGeo = new THREE.PlaneGeometry(11, 1.1);
    this.myGeos.push(signGeo);
    const sign = new THREE.Mesh(signGeo, this.signMat);
    sign.position.set(CX, 3.6, CZ - 12.2);
    sign.name = 'storm-heist-sign';
    this.set.add(sign);
  }

  private buildCells() {
    const geo = new THREE.IcosahedronGeometry(1.55, 1);
    this.myGeos.push(geo);
    CELL_OFFS.forEach(([dx, dz], i) => {
      const mat = mats.uniqueBasic({ color: 0x27d8e8 });
      this.myMats.push(mat);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(CX + dx, 3.1, CZ + dz);
      mesh.name = `storm-cell-${i + 1}`;
      mesh.userData.noBatch = true;
      this.set.add(mesh);
      this.cells.push({ x: CX + dx, z: CZ + dz, name: CELL_NAMES[i], mesh, mat, bottled: false, phase: i * 1.7 });
    });
  }

  private buildTech() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.23));
    m.object.position.set(CX, 0, CZ - 10);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.set.add(m.object);
    this.tech = m;
  }

  private waypoints(): readonly (readonly [number, number])[] {
    return [[CX - 18, CZ - 13], [CX + 18, CZ - 13], [CX + 18, CZ + 13], [CX - 18, CZ + 13], [CX, CZ - 9], [CX, CZ + 9]];
  }

  private start() {
    if (this.active || !this.open()) return;
    this.set.visible = true;
    try { this.game.feature<{ debug?: () => unknown }>('RoomStormLab')?.debug?.(); } catch { /* room may be mid-stream */ }
    try { (this.game as any).weatherLife?.kind; } catch { /* weather life optional */ }
    this.active = true;
    this.bottledCount = 0;
    this.timeLeft = HEIST_TIME;
    this.shiftT = SHIFT_CYCLE;
    this.shifting = 0;
    this.shiftIdx = 0;
    this.spotCd = 0;
    this.wp = 0;
    for (const c of this.cells) { c.bottled = false; c.mesh.visible = true; c.mat.color.setHex(0x27d8e8); }
    this.game.bus.emit('mission', { kind: 'start', id: 'storm-cell-heist', text: 'Bottle 4 storm cells in 4 minutes - beat the weather shifts and dodge the lab tech, then get away' });
    this.game.hud.toast('STORM CELL HEIST', this.hasRoom ? 'The real storm lab is at Palm Flats - these cells are live here' : 'Steal 4 storm cells, in order');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private bottle(c: Cell) {
    if (!this.active || c.bottled) return;
    c.bottled = true;
    c.mesh.visible = false;
    this.bottledCount++;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `bottled ${c.name}` });
    if (!wanted) this.game.wanted.addHeat(15);
    if (this.shifting > 0) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('MID-SHIFT BOTTLE!', `${c.name} bottled during a weather shift - -10 seconds. +${pay} dollars`);
    } else {
      this.game.hud.toast(`${c.name} BOTTLED`, wanted ? `+${pay} dollars (wanted bonus)` : `+${pay} dollars - cell ${this.bottledCount}/4`);
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    if (this.bottledCount >= this.cells.length && !this.getaway.on) { this.ring.setVisible(false); this.setHud(''); this.getaway.start(() => this.finish(), () => this.fail('The getaway failed - the cells dispersed')); }
  }

  private finish() {
    this.getaway.stop();
    this.active = false;
    this.set.visible = false;
    this.ring.setVisible(false);
    this.restoreWx();
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'storm cell heist complete' });
    this.game.wanted.addHeat(100);
    this.game.bus.emit('mission', { kind: 'pass', id: 'storm-cell-heist' });
    this.game.hud.toast('STORM STOLEN', `4 cells bottled - +${PAY.heist} dollars. Summon your own rain tonight`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6 });
    const m = (this.game as any).music;
    if (m && typeof m.setMood === 'function') m.setMood('drive');
  }

  private fail(why: string) {
    this.getaway.stop();
    this.active = false;
    this.set.visible = false;
    this.ring.setVisible(false);
    this.restoreWx();
    for (const c of this.cells) { c.bottled = false; c.mesh.visible = true; c.mat.color.setHex(0x27d8e8); }
    this.game.bus.emit('mission', { kind: 'fail', id: 'storm-cell-heist' });
    this.game.hud.toast('STORM LOST', why);
  }

  private applyShift() {
    this.shiftIdx = (this.shiftIdx + 1) % SHIFT_NAMES.length;
    const wx = this.game.gfx.wx;
    if (this.shiftIdx === 0) { wx.rain = 0; wx.fog = 0; wx.cloud = 0.3; wx.overcast = 0; }
    else if (this.shiftIdx === 1) { wx.rain = 0.55; wx.fog = 0.1; wx.cloud = 0.85; wx.overcast = 0.5; }
    else if (this.shiftIdx === 2) { wx.rain = 0.8; wx.fog = 0.05; wx.cloud = 0.95; wx.overcast = 0.7; wx.flash = 1; this.game.shake += 0.02; }
    else { wx.rain = 0.1; wx.fog = 0.75; wx.cloud = 0.7; wx.overcast = 0.4; }
    this.game.hud.toast('WEATHER SHIFT', `${SHIFT_NAMES[this.shiftIdx]} - bottling now costs 10 seconds`);
  }

  private restoreWx() {
    const wx = this.game.gfx.wx;
    wx.rain = 0; wx.fog = 0; wx.cloud = 0.32; wx.overcast = 0;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private updateTech(dt: number) {
    const e = this.tech;
    if (!e) return;
    const wps = this.waypoints();
    const wp = wps[this.wp];
    const dx = wp[0] - e.object.position.x, dz = wp[1] - e.object.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.wp = (this.wp + 1) % wps.length; e.play('idle', 0.2); return; }
    const speed = this.active ? 2.6 : 1.4;
    e.object.position.x += (dx / dist) * speed * dt;
    e.object.position.z += (dz / dist) * speed * dt;
    e.object.rotation.y = Math.atan2(dx, dz);
    e.play('walk', 0.15);
    e.update(dt);
    if (!this.active || this.spotCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - e.object.position.x, p.z - e.object.position.z) < SPOT_DIST) {
      this.spotCd = SPOT_CD;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('LAB TECH SPOTTED YOU', '-10 seconds - break line of sight');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/back_001.ogg', { volume: 0.4 });
    }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (this.signMat) this.signMat.emissiveIntensity = 1.0 + this.game.gfx.night * 0.7 + Math.sin(this.game.time * 2) * 0.15;
    const open = this.open();
    for (const c of this.cells) {
      if (!c.bottled) {
        const s = 1 + Math.sin(this.game.time * 2.4 + c.phase) * 0.12;
        c.mesh.scale.setScalar(this.active ? s * 1.15 : s);
        c.mesh.rotation.y += dt * (this.active ? 1.6 : 0.5);
        c.mesh.position.y = 3.1 + Math.sin(this.game.time * 1.6 + c.phase) * 0.25;
      }
    }
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 140 * 140) this.updateTech(dt);
    if (!open) {
      if (this.active) this.fail('The night window closed - heist over');
      this.setHud('STORM CELL HEIST - open 20:00 to 03:00');
      this.ring.setVisible(false);
      return;
    }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    if (this.spotCd > 0) this.spotCd -= dt;
    if (!this.active) {
      this.setHud(`STORM CELL HEIST - 20:00 to 03:00${this.hasWeatherLife ? ' - weather life watching' : ''}`);
      const atStart = (p.x - START_X) ** 2 + (p.z - START_Z) ** 2 < 36;
      this.ring.set(START_X, 0.06, START_Z, 2);
      this.ring.setVisible(onFoot && atStart);
      if (onFoot && atStart && interact) {
        interact.offer({ id: 'storm-heist-start', x: START_X, y: 1, z: START_Z, r: 4, priority: 5, hold: 1, label: `Start storm heist - ${PAY.heist} dollars, then get away`, act: () => this.start() });
      }
      return;
    }
    this.timeLeft -= dt;
    if (this.shifting > 0) {
      this.shifting -= dt;
      if (this.shifting <= 0) { this.shifting = 0; this.shiftT = SHIFT_CYCLE; }
    } else {
      this.shiftT -= dt;
      if (this.shiftT <= 0) { this.shifting = SHIFT_LEN; this.applyShift(); }
    }
    const next = this.cells.find((q) => !q.bottled);
    if (!next) return;
    this.blip.x = next.x; this.blip.z = next.z; this.blip.color = this.shifting > 0 ? '#ff5040' : '#27d8e8';
    this.game.frameBlips.push(this.blip);
    this.ring.set(next.x, 0.06, next.z, 2 + Math.sin(this.game.time * 4) * 0.3);
    this.ring.setColor(this.shifting > 0 ? 0xff5040 : 0x27d8e8);
    this.ring.setVisible(true);
    if (onFoot && interact && (p.x - next.x) ** 2 + (p.z - next.z) ** 2 < 16) {
      interact.offer({ id: `storm-cell-${this.bottledCount + 1}`, x: next.x, y: 1, z: next.z, r: 4, priority: 6, hold: HOLD, label: `${this.shifting > 0 ? 'BOTTLE MID-SHIFT (-10s) ' : ''}Bottle ${next.name} - ${PAY.petty} dollars`, act: () => this.bottle(next) });
    }
    this.setHud(`STORM ${this.bottledCount}/4 - ${Math.max(0, Math.ceil(this.timeLeft))}s - ${SHIFT_NAMES[this.shiftIdx]}${this.shifting > 0 ? ` SHIFT ${Math.ceil(this.shifting)}s` : ` - shift in ${Math.ceil(this.shiftT)}s`}`);
    if (this.timeLeft <= 0) this.fail('Out of time - the cells dispersed');
  }

  busy(): boolean { return this.active || this.getaway.on; }

  debug() {
    return { active: this.active, visible: this.group.visible, bottled: this.bottledCount, cells: this.cells.length, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), shifting: this.shifting > 0, shift: SHIFT_NAMES[this.shiftIdx], open: this.open(), hasRoom: this.hasRoom, hasTech: !!this.tech };
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.set.visible = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).stormCellHeist;
  }
}
