import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import { Getaway } from './Getaway';

const CX = -140, CZ = 108; // park edge: >9 m from every street line (nearest: x=-164, z=82)
const NEAR = 350;
const HEIST_TIME = 240;
const PRESS_CYCLE = 30;
const RESET_LEN = 5;
const HOLD = 1.5;
const SPOT_DIST = 3;
const SPOT_CD = 6;

interface Plate { dx: number; dz: number; yaw: number; name: string; x: number; z: number; mesh: THREE.Group; mat: THREE.MeshBasicMaterial; lifted: boolean; }

export class NewsroomScoopHeist implements System {
  static anchor = { x: CX, z: CZ, r: 30 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private disposed = false;
  private active = false;
  private plates: Plate[] = [];
  private ring!: InstHandle;
  private editor: CharacterModel | null = null;
  private wp = 0;
  private spotCd = 0;
  private liftedCount = 0;
  private timeLeft = HEIST_TIME;
  private pressT = PRESS_CYCLE;
  private resetting = 0;
  private pressLamp!: THREE.MeshStandardMaterial;
  private drums: THREE.Mesh[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private best = 0;
  private hasRoom = false;
  private getaway: Getaway;

  private static WAYPOINTS: readonly (readonly [number, number])[] = [
    [CX - 4, CZ - 3], [CX + 4, CZ - 3], [CX + 4, CZ + 3], [CX - 4, CZ + 3], [CX, CZ - 4], [CX, CZ + 4],
  ];

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[-153, 28, 'the coal hatch'], [-93, -28, 'the laundry door'], [-175, -28, 'the ice cellar']], 120, 'printing plates');
    (game as any).newsroomScoopHeist = this;
    this.group.name = 'newsroom-scoop-heist';
    this.game.gfx.scene.add(this.group);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-scoop-heist') ?? '{}').best) || 0; } catch { this.best = 0; }
    this.hasRoom = !!this.game.feature('RoomNewsroom');
    this.runGroup.name = 'newsroom-scoop-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.buildKit();
    this.buildPress();
    this.buildPlates();
    this.buildEditor();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.fail('Busted - the scoop is buried'); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 21 || h < 4; }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number) {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(x, y, z);
    parts.push(g.toNonIndexed());
  }

  private merge(parts: THREE.BufferGeometry[], mat: THREE.Material, name: string, parent: THREE.Object3D = this.group) {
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
    parent.add(mesh);
  }

  private buildKit() {
    // Idle: three desks and a printer under a 5 x 3 m canvas roof. No hall.
    const wood: THREE.BufferGeometry[] = [];
    const steel: THREE.BufferGeometry[] = [];
    const canvas: THREE.BufferGeometry[] = [];
    for (const dx of [-2, 0, 2]) {
      this.box(wood, 2.0, 0.08, 0.95, CX + dx, 0.78, CZ - 0.6);
      this.box(wood, 0.08, 0.78, 0.8, CX + dx - 0.85, 0.39, CZ - 0.6);
      this.box(wood, 0.08, 0.78, 0.8, CX + dx + 0.85, 0.39, CZ - 0.6);
      this.box(wood, 0.55, 0.34, 0.4, CX + dx, 0.97, CZ - 0.72);
    }
    // Printer on its own stand, south of the desks.
    this.box(steel, 0.6, 0.55, 0.5, CX + 1.4, 0.55, CZ + 1.2);
    this.box(steel, 0.7, 0.12, 0.55, CX + 1.4, 0.88, CZ + 1.2);
    this.box(steel, 0.5, 0.08, 0.4, CX + 1.4, 0.98, CZ + 1.2);
    // Canvas roof on four posts.
    for (const dx of [-2.3, 2.3]) for (const dz of [-1.3, 1.3])
      this.box(canvas, 0.14, 2.6, 0.14, CX + dx, 1.3, CZ + dz);
    this.box(canvas, 5, 0.12, 3, CX, 2.68, CZ);
    this.box(canvas, 5.2, 0.08, 0.3, CX, 2.6, CZ - 1.55);
    this.merge(wood, mats.std({ color: 0x8a5c30, roughness: 0.75 }), 'scoop-wood');
    this.merge(steel, mats.std({ color: 0x5a646e, roughness: 0.4, metalness: 0.7 }), 'scoop-printer');
    this.merge(canvas, mats.std({ color: 0x9a8a68, roughness: 0.9 }), 'scoop-canvas-roof');
    props.add(this.group, 'sign', { x: CX, z: CZ + 2.6, rotY: Math.PI, text: 'SCOOP\nHEIST', color: 0x8a5c30 });
  }

  private buildPress() {
    // Run only: the press frame, drums, lamp and story sign.
    const steel: THREE.BufferGeometry[] = [];
    this.box(steel, 0.5, 3.2, 3.2, CX - 1.6, 1.6, CZ - 2.6);
    this.box(steel, 0.5, 3.2, 3.2, CX + 1.6, 1.6, CZ - 2.6);
    this.box(steel, 4.0, 0.3, 3.4, CX, 3.35, CZ - 2.6);
    this.box(steel, 3.2, 1.6, 0.25, CX, 1.1, CZ - 4.05);
    this.merge(steel, mats.std({ color: 0x5a646e, roughness: 0.4, metalness: 0.7 }), 'scoop-steel', this.runGroup);
    for (const dz of [-0.9, 0.9]) {
      const geo = new THREE.CylinderGeometry(0.7, 0.7, 2.6, 14);
      geo.rotateX(Math.PI / 2);
      this.myGeos.push(geo);
      const drum = new THREE.Mesh(geo, mats.std({ color: 0xb8bcc0, metalness: 0.7, roughness: 0.35 }));
      drum.position.set(CX, 2.1, CZ - 2.6 + dz);
      drum.castShadow = false;
      this.runGroup.add(drum);
      this.drums.push(drum);
    }
    this.pressLamp = mats.unique({ color: 0x2a1a08, emissive: 0xffc860, emissiveIntensity: 1.6, roughness: 0.4 });
    this.myMats.push(this.pressLamp);
    const lampGeo = new THREE.PlaneGeometry(2.4, 0.5);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.pressLamp);
    lamp.position.set(CX, 3.0, CZ - 1.9);
    this.runGroup.add(lamp);
    const signGeo = new THREE.PlaneGeometry(4, 0.9);
    this.myGeos.push(signGeo);
    const sign = new THREE.Mesh(signGeo, mats.basic({ color: 0xffd23f }));
    sign.position.set(CX, 3.3, CZ - 3.95);
    this.runGroup.add(sign);
  }

  private platesDef(): { dx: number; dz: number; yaw: number; name: string }[] {
    return [
      { dx: -2, dz: -0.6, yaw: 0, name: 'Scoop 1 - Pier Leak' },
      { dx: 0, dz: -0.6, yaw: 0, name: 'Scoop 2 - Press Secrets' },
      { dx: 2, dz: -0.6, yaw: 0, name: 'Scoop 3 - Mayor Memo' },
      { dx: 0, dz: 1.3, yaw: 0, name: 'Scoop 4 - Front Page Truth' },
    ];
  }

  private buildPlates() {
    for (const d of this.platesDef()) {
      const g = new THREE.Group();
      const stackGeo = new THREE.BoxGeometry(0.55, 0.1, 0.4);
      this.myGeos.push(stackGeo);
      const stack = new THREE.Mesh(stackGeo, mats.std({ color: 0xf2e6c8, roughness: 0.9 }));
      stack.position.y = 0.86;
      g.add(stack);
      const mat = mats.uniqueBasic({ color: 0xffd23f });
      this.myMats.push(mat);
      const glowGeo = new THREE.BoxGeometry(0.62, 0.05, 0.47);
      this.myGeos.push(glowGeo);
      const glow = new THREE.Mesh(glowGeo, mat);
      glow.position.y = 0.84;
      g.add(glow);
      g.position.set(CX + d.dx, 0, CZ + d.dz);
      g.rotation.y = d.yaw;
      g.userData.noBatch = true;
      this.runGroup.add(g);
      this.plates.push({ ...d, x: CX + d.dx, z: CZ + d.dz, mesh: g, mat, lifted: false });
    }
  }

  private buildEditor() {
    const m = new CharacterModel(MODELS.woman);
    m.applyLook(randomLook('business', true, () => 0.37));
    const wp = NewsroomScoopHeist.WAYPOINTS[0];
    m.object.position.set(wp[0], 0, wp[1]);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.runGroup.add(m.object);
    this.editor = m;
  }

  private start() {
    if (this.active || !this.open()) return;
    const room = this.game.feature< { debug?: () => unknown } >('RoomNewsroom');
    try { room?.debug?.(); } catch { /* room may be mid-stream */ }
    this.active = true;
    this.runGroup.visible = true;
    this.liftedCount = 0;
    this.timeLeft = HEIST_TIME;
    this.pressT = PRESS_CYCLE;
    this.resetting = 0;
    this.spotCd = 0;
    this.wp = 0;
    for (const p of this.plates) { p.lifted = false; p.mesh.visible = true; p.mat.color.setHex(0xffd23f); }
    this.game.bus.emit('mission', { kind: 'start', id: 'newsroom-scoop-heist', text: 'Lift 4 story plates in 4 minutes - mind the press reset and the editor, then get away' });
    this.game.hud.toast('SCOOP HEIST', this.hasRoom ? 'The real newsroom is up the block - steal the plates here first' : 'Steal the 4 story plates, in order');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private lift(p: Plate) {
    if (!this.active || p.lifted) return;
    p.lifted = true;
    p.mesh.visible = false;
    this.liftedCount++;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `lifted ${p.name}` });
    this.game.wanted.addHeat(wanted ? 0 : 15);
    if (this.resetting > 0) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('PRESS RESET!', `Lifted mid-reset - -10 seconds. +${pay} dollars`);
    } else {
      this.game.hud.toast(`${p.name} LIFTED`, wanted ? `+${pay} dollars (wanted bonus)` : `+${pay} dollars - plate ${this.liftedCount}/4`);
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    if (this.liftedCount >= this.plates.length) {
      this.runGroup.visible = false;
      this.ring.setVisible(false);
      this.setHud('');
      this.getaway.start(() => this.finish(), () => this.fail('The getaway failed'));
    }
  }

  private finish() {
    this.getaway.stop();
    this.active = false;
    this.runGroup.visible = false;
    this.ring.setVisible(false);
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'newsroom scoop heist complete' });
    this.game.wanted.addHeat(100);
    this.game.bus.emit('mission', { kind: 'pass', id: 'newsroom-scoop-heist' });
    this.game.hud.toast('SCOOP PRINTED', `The truth is out - +${PAY.heist} dollars`);
    if (this.liftedCount > this.best) { this.best = this.liftedCount; try { localStorage.setItem('havocbay-scoop-heist', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
    const m = (this.game as any).music;
    if (m && typeof m.setMood === 'function') m.setMood('drive');
  }

  private fail(why: string) {
    this.getaway.stop();
    this.active = false;
    this.runGroup.visible = false;
    this.ring.setVisible(false);
    for (const p of this.plates) { p.lifted = false; p.mesh.visible = true; p.mat.color.setHex(0xffd23f); }
    this.game.bus.emit('mission', { kind: 'fail', id: 'newsroom-scoop-heist' });
    this.game.hud.toast('SCOOP BURIED', why);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private updateEditor(dt: number) {
    const e = this.editor;
    if (!e) return;
    const wp = NewsroomScoopHeist.WAYPOINTS[this.wp];
    const dx = wp[0] - e.object.position.x, dz = wp[1] - e.object.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.wp = (this.wp + 1) % NewsroomScoopHeist.WAYPOINTS.length; e.play('idle', 0.2); return; }
    const speed = this.active ? 2.4 : 1.4;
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
      this.game.hud.toast('EDITOR SPOTTED YOU', '-10 seconds - lose her by the desks');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/back_001.ogg', { volume: 0.4 });
    }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const open = this.open();
    const spin = this.active ? 8 : 0;
    for (const d of this.drums) d.rotation.z -= spin * dt;
    if (this.active && this.pressLamp) this.pressLamp.emissiveIntensity = this.resetting > 0 ? 0.2 : 1.5 + Math.sin(this.game.time * 11) * 0.25;
    this.runGroup.visible = this.active;
    if (this.active && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 140 * 140) this.updateEditor(dt);
    if (!open) {
      if (this.active) this.fail('The newsroom went quiet - heist over');
      this.setHud('NEWSROOM SCOOP HEIST - open 21:00 to 04:00');
      this.ring.setVisible(false);
      return;
    }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    if (this.spotCd > 0) this.spotCd -= dt;
    if (!this.active) {
      this.setHud(this.best > 0 ? `SCOOP HEIST - best ${this.best}/4 plates - 21:00 to 04:00` : 'SCOOP HEIST - 21:00 to 04:00');
      if (onFoot && interact && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        interact.offer({ id: 'scoop-heist-start', x: CX, y: 1, z: CZ, r: 4, priority: 5, hold: 1, label: `Start scoop heist - ${PAY.heist} dollars`, act: () => this.start() });
      }
      return;
    }
    this.timeLeft -= dt;
    if (this.resetting > 0) {
      this.resetting -= dt;
      if (this.resetting <= 0) { this.resetting = 0; this.pressT = PRESS_CYCLE; }
    } else {
      this.pressT -= dt;
      if (this.pressT <= 0) { this.resetting = RESET_LEN; this.pressT = PRESS_CYCLE; this.game.hud.toast('PRESS RESET', 'Press is reloading - lifts now cost 10 seconds'); }
    }
    const next = this.plates.find((q) => !q.lifted);
    if (!next) return;
    this.blip.x = next.x; this.blip.z = next.z; this.blip.color = this.resetting > 0 ? '#ff5040' : '#ffd23f';
    this.game.frameBlips.push(this.blip);
    this.ring.set(next.x, 0.06, next.z, 2 + Math.sin(this.game.time * 4) * 0.3);
    this.ring.setVisible(true);
    if (onFoot && interact && (p.x - next.x) ** 2 + (p.z - next.z) ** 2 < 16) {
      interact.offer({ id: `scoop-plate-${this.liftedCount + 1}`, x: next.x, y: 1, z: next.z, r: 4, priority: 6, hold: HOLD, label: `${this.resetting > 0 ? 'LIFT MID-RESET (-10s) ' : ''}Lift ${next.name} - ${PAY.petty} dollars`, act: () => this.lift(next) });
    }
    this.setHud(`SCOOP ${this.liftedCount}/4 - ${Math.max(0, Math.ceil(this.timeLeft))}s - press ${this.resetting > 0 ? `RESET ${Math.ceil(this.resetting)}s` : `${Math.ceil(this.pressT)}s`}`);
    if (this.timeLeft <= 0) this.fail('Out of time - the edition went to press');
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, lifted: this.liftedCount, plates: this.plates.length, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), resetting: this.resetting > 0, open: this.open(), hasRoom: this.hasRoom, hasEditor: !!this.editor };
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).newsroomScoopHeist;
  }
}
