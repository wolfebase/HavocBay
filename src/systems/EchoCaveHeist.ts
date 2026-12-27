/**
 * S2567 Echo Cave Heist - shout to see the guards.
 * The fun is: shouting as radar - a shout reveals every guard for 3 seconds,
 * but each shout adds heat, so you loot in the dark between shouts and only
 * call the echo when you are lost. Forest clearing at (991, -1239), 18:00-23:00.
 * Entry PAY.petty, 4 minutes on foot: hold E near the cave mouth to enter,
 * hold E anywhere in the clearing to shout (+20 heat, guards lit for 3 s),
 * hold E at a loot ring to grab it. 4 rings pays PAY.heist, and exactly one
 * shout adds a PAY.score bonus. A guard sighting adds 40 heat.
 * Perf: 4 loot rings in one InstBatch, 2 CharacterModel guards, camera > 300 m returns.
 */
// clearing: 48
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';

const CX = 991, CZ = -1239;
const NEAR = 300;
const RUN_SECS = 240;
const OPEN_H = 18, CLOSE_H = 23;
const VIEW = 13, HALF = 0.55;
const REVEAL_S = 3;
const SHOUT_COOL = 1.2;
const _m = new THREE.Matrix4();
const _eye = new THREE.Vector3();
const _you = new THREE.Vector3();
const _col = new THREE.Color();

const LOOT: Array<[number, number, string]> = [
  [1000, -1249, 'Gold stash'], [1003, -1230, 'Gem stash'], [985, -1226, 'Silver stash'], [978, -1246, 'Relic stash'],
];
const MOUTH: [number, number] = [CX - 11, CZ];
const GUARD_WPS: Array<Array<[number, number]>> = [
  [[1002, -1250], [1002, -1228], [986, -1228], [986, -1250]],
  [[978, -1239], [1004, -1239], [1004, -1256], [978, -1256]],
];

interface Guard {
  model: CharacterModel; x: number; z: number; yaw: number; wp: number;
  alert: number; seeT: number; spotCd: number;
  cone: THREE.Mesh; coneMat: THREE.MeshBasicMaterial; head: InstHandle;
}

function flatTint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const a = new Float32Array(n.getAttribute('position').count * 3);
  for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}

export class EchoCaveHeist implements System {
  static anchor = { x: CX, z: CZ, r: 100 };
  private group = new THREE.Group();
  private lootBatch!: InstBatch;
  private guards: Guard[] = [];
  private looted: boolean[] = [false, false, false, false];
  private mouthRing!: InstHandle;
  private glowMat = mats.unique({ color: 0x1a1408, roughness: 0.9, emissive: 0xffaa22, emissiveIntensity: 0.35 });
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private runT = 0;
  private lootedCount = 0;
  private shouts = 0;
  private revealT = 0;
  private shoutCd = 0;
  private completions = 0;
  private geos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).echoCaveHeist = this;
    this.group.name = 'echo-cave-heist';
    game.gfx.scene.add(this.group);
    this.build();
    this.mouthRing = inst.add('ring', { x: MOUTH[0], y: this.ground(MOUTH[0], MOUTH[1]) + 0.06, z: MOUTH[1], scale: 3, color: 0xffaa22, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 70;
  }

  private build() {
    // Cave mouth: rock pillars, lintel and a dark back wall, one merged vertex-coloured mesh.
    const parts: THREE.BufferGeometry[] = [];
    const gy = this.ground(MOUTH[0], MOUTH[1]);
    const rock = (w: number, h: number, d: number, x: number, z: number, hex: number, tilt = 0, y?: number) => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (tilt) g.rotateZ(tilt);
      flatTint(g, hex); g.translate(x, y ?? gy + h / 2 - 0.2, z); parts.push(g);
    };
    rock(1.6, 4.6, 2.4, MOUTH[0] - 2.6, MOUTH[1], 0x6b625a, 0.08);
    rock(1.6, 4.6, 2.4, MOUTH[0] + 2.6, MOUTH[1], 0x5d554d, -0.08);
    rock(7.2, 1.4, 2.6, MOUTH[0], MOUTH[1], 0x776d62, 0, gy + 4.6);
    rock(6.4, 4.2, 0.8, MOUTH[0], MOUTH[1] - 2.2, 0x4a423b, 0, gy + 2.1);
    const mound = new THREE.CylinderGeometry(5.2, 6.4, 1.2, 10); flatTint(mound, 0x5a5348); mound.translate(MOUTH[0], gy + 0.4, MOUTH[1] - 1); parts.push(mound);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.userData.noBatch = true; mesh.userData.hero = true;
      this.group.add(mesh);
    }
    // Dark glowing mouth panel (own material: pulses while a heist is live).
    const mouthGeo = new THREE.PlaneGeometry(3.4, 3.4);
    this.geos.push(mouthGeo);
    const mouth = new THREE.Mesh(mouthGeo, this.glowMat);
    mouth.position.set(MOUTH[0], gy + 1.9, MOUTH[1] - 1.75); mouth.castShadow = false; mouth.userData.noBatch = true;
    this.group.add(mouth);
    // Stash boxes at the loot rings, one merged mesh.
    const boxes: THREE.BufferGeometry[] = [];
    for (const [x, z] of LOOT) {
      const g = new THREE.BoxGeometry(1.3, 0.9, 0.9); flatTint(g, 0x8a6a30);
      g.rotateY((x * 7 + z * 13) % 3); g.translate(x, this.ground(x, z) + 0.45, z); boxes.push(g);
      const lid = new THREE.BoxGeometry(1.4, 0.14, 1.0); flatTint(lid, 0xd8b45a);
      lid.translate(x, this.ground(x, z) + 0.95, z); boxes.push(lid);
    }
    const boxGeo = mergeGeometries(boxes, false);
    boxes.forEach((g) => g.dispose());
    if (boxGeo) {
      this.geos.push(boxGeo);
      const mesh = new THREE.Mesh(boxGeo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.userData.noBatch = true;
      this.group.add(mesh);
    }
    // Dressing: stall, lamp, floodlight and neon face the clearing.
    const stallY = this.ground(CX - 4, CZ + 6);
    props.add(this.group, 'stall', { x: CX - 4, y: stallY, z: CZ + 6, rotY: 0.5, text: 'ECHO CAVE', color: 0xffaa22 });
    props.add(this.group, 'lamp', { x: CX + 4, y: this.ground(CX + 4, CZ - 5), z: CZ - 5 });
    props.add(this.group, 'floodlight', { x: CX + 8, y: this.ground(CX + 8, CZ + 3), z: CZ + 3, rotY: -0.6 });
    props.add(this.group, 'neon', { x: CX - 4, y: stallY + 4.2, z: CZ + 6.9, rotY: 0.5, text: 'SHHH', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX - 7, y: this.ground(CX - 7, CZ - 4), z: CZ - 4, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: CX + 6, y: this.ground(CX + 6, CZ + 7), z: CZ + 7, rotY: -0.4 });
    // Loot rings: one batch of 4, matrices set once.
    this.lootBatch = inst.batch('ring', LOOT.length, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2) });
    for (let i = 0; i < LOOT.length; i++) {
      _m.makeTranslation(LOOT[i][0], this.ground(LOOT[i][0], LOOT[i][1]) + 0.06, LOOT[i][1]);
      this.lootBatch.setMatrixAt(i, _m);
      this.lootBatch.setColorAt(i, _col.setHex(0xffd23f));
      this.lootBatch.handles[i].setVisible(false);
    }
    this.lootBatch.instanceMatrix.needsUpdate = true;
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private addHeat(h: number) { try { this.game.wanted.addHeat(h); } catch { /* toast-only */ } }
  private sound(path: string, x: number, z: number) {
    try { (this.game as any).audio?.play(path, { volume: 0.55, position: new THREE.Vector3(x, 1.5, z) }); } catch { /* no audio */ }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private resetRings() {
    for (let i = 0; i < LOOT.length; i++) {
      this.looted[i] = false;
      this.lootBatch.setColorAt(i, _col.setHex(0xffd23f));
      this.lootBatch.handles[i].setVisible(this.active);
    }
  }

  start() { this.begin(); }
  stop() { this.end(false); }
  busy(): boolean { return this.active; }

  private startHeist() {
    if (this.active || this.disposed) return;
    if (!this.inHours()) { this.game.hud.toast('CAVE AT REST', 'The guards work 18:00 to 23:00'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT ONLY', 'Park the car and slip into the cave'); return; }
    if (!charge(this.game, PAY.petty, 'echo cave entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to slip in`); return; }
    this.begin();
  }

  private begin() {
    if (this.active || this.disposed) return;
    this.active = true; this.runT = RUN_SECS; this.lootedCount = 0; this.shouts = 0; this.revealT = 0; this.shoutCd = 0;
    this.resetRings();
    this.spawnGuards();
    this.game.bus.emit('mission', { kind: 'start', id: 'echo-cave-heist', text: 'Shout to reveal the guards, loot 4 rings in the dark' });
    this.game.hud.toast('ECHO CAVE LIVE', 'Shout to see the guards - every shout adds heat');
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', CX, CZ);
  }

  private spawnGuards() {
    this.dropGuards();
    for (let i = 0; i < 2; i++) {
      const start = GUARD_WPS[i][0];
      const m = new CharacterModel(i ? MODELS.man : MODELS.man);
      m.applyLook(randomLook('gang', false, () => 0.31 + i * 0.19));
      m.object.position.set(start[0], this.ground(start[0], start[1]), start[1]);
      m.whenReady.then(() => { if (!this.disposed && this.active) m.play('walk', 0); }).catch(() => {});
      this.group.add(m.object);
      const coneGeo = new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
      const coneMat = mats.uniqueBasic({ color: 0xffc833, transparent: true, opacity: 0.12, depthWrite: false });
      const cone = new THREE.Mesh(coneGeo, coneMat);
      cone.position.set(start[0], this.ground(start[0], start[1]) + 0.08, start[1]); cone.castShadow = false; cone.userData.noBatch = true;
      this.group.add(cone);
      this.geos.push(coneGeo);
      const head = inst.add('orb', { x: start[0], y: this.ground(start[0], start[1]) + 2.2, z: start[1], scale: 0.4, color: 0x35e0ff, owner: this.group, visible: false });
      this.guards.push({ model: m, x: start[0], z: start[1], yaw: 0, wp: 1, alert: 0, seeT: 0, spotCd: 0, cone, coneMat, head });
    }
  }

  private dropGuards() {
    for (const g of this.guards) {
      this.group.remove(g.model.object);
      this.group.remove(g.cone);
      g.head.remove();
      g.coneMat.dispose();
    }
    this.guards.length = 0;
  }

  private shout() {
    if (!this.active || this.shoutCd > 0) return;
    this.shoutCd = SHOUT_COOL;
    this.revealT = REVEAL_S;
    this.shouts++;
    this.addHeat(20);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', this.game.player.position.x, this.game.player.position.z);
    this.game.hud.toast('ECHO!', 'Guards revealed for 3 seconds - +20 heat');
  }

  private loot(i: number) {
    if (!this.active || this.looted[i]) return;
    this.looted[i] = true; this.lootedCount++;
    this.lootBatch.setColorAt(i, _col.setHex(0x3cdc5a));
    this.sound('/assets/audio/kenney-interface-sounds/bong_002.ogg', LOOT[i][0], LOOT[i][1]);
    this.game.bus.emit('crime', { kind: 'echo-cave-loot', heat: 0, position: this.game.player.position.clone() });
    if (this.lootedCount >= LOOT.length) { this.end(true); return; }
    this.game.hud.toast(`STASH ${this.lootedCount}/4`, `${LOOT[i][2]} grabbed - ${4 - this.lootedCount} left`);
  }

  private stepGuard(g: Guard, dt: number) {
    const wps = GUARD_WPS[this.guards.indexOf(g)] ?? GUARD_WPS[0];
    const w = wps[g.wp % wps.length];
    if (w) {
      const dx = w[0] - g.x, dz = w[1] - g.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 1.4) {
        const step = Math.min(dist, 3.0 * dt);
        g.x += (dx / dist) * step; g.z += (dz / dist) * step;
        g.yaw = Math.atan2(dx, dz);
        g.model.locomote(3.0);
      } else g.wp = (g.wp + 1) % wps.length;
    }
    const gy = this.ground(g.x, g.z);
    g.model.object.position.set(g.x, gy, g.z);
    g.model.object.rotation.y = g.yaw;
    g.model.update(dt);
    g.cone.position.set(g.x, gy + 0.08, g.z);
    g.cone.rotation.y = g.yaw;
    const revealed = this.revealT > 0;
    g.coneMat.opacity = revealed ? 0.45 : 0.12;
    g.coneMat.color.setHex(revealed ? 0x35e0ff : g.alert > 0.6 ? 0xff4433 : g.alert > 0.05 ? 0xffc833 : 0xffc833);
    g.head.set(g.x, gy + 2.2, g.z, 0.4);
    g.head.setVisible(revealed);
    g.seeT -= dt;
    const p = this.game.player.position;
    const dx = p.x - g.x, dz = p.z - g.z;
    const dist = Math.hypot(dx, dz);
    if (g.seeT <= 0 && dist < VIEW && dist > 0.5 && !this.game.player.vehicle) {
      g.seeT = 0.2;
      const off = Math.atan2(dx, dz) - g.yaw;
      const inCone = Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF;
      if (inCone && los(this.game, _eye.set(g.x, gy + 1.6, g.z), _you.set(p.x, p.y + 0.6, p.z))) g.alert = Math.min(1, g.alert + 0.34);
      else g.alert = Math.max(0, g.alert - 0.34);
    } else g.alert = Math.max(0, g.alert - dt * 0.25);
    if (g.spotCd > 0) g.spotCd -= dt;
    if (g.alert >= 1 && g.spotCd <= 0) {
      g.spotCd = 8; g.alert = 0.4;
      this.addHeat(40);
      this.game.hud.toast('GUARD SPOTTED YOU!', '+40 heat - break line of sight');
      this.sound('/assets/audio/kenney-impact-sounds/thud_002.ogg', g.x, g.z);
    }
  }

  private end(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.revealT = 0;
    this.dropGuards();
    for (let i = 0; i < LOOT.length; i++) this.lootBatch.handles[i].setVisible(false);
    this.mouthRing.setVisible(false);
    this.setHud('');
    if (ok) {
      this.completions++;
      const bonus = this.shouts === 1;
      this.game.bus.emit('mission', { kind: 'pass', id: 'echo-cave-heist' });
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'echo cave heist' });
      if (bonus) this.game.bus.emit('cash', { amount: PAY.score, reason: 'echo cave one-shout bonus' });
      this.game.hud.toast('ECHO CAVE BANKED', bonus ? `All 4 stashes: +${PAY.heist} dollars and one-shout bonus +${PAY.score} dollars` : `All 4 stashes: +${PAY.heist} dollars`);
    } else if (this.runT <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'echo-cave-heist' });
      this.game.hud.toast('TIME UP', 'The guards close the cave');
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, looted: this.lootedCount, shouts: this.shouts, timeLeft: Math.max(0, Math.round(this.runT)), guards: this.guards.length, reveal: Math.round(this.revealT * 10) / 10, completions: this.completions, open: this.inHours() };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.dropGuards();
    if (this.lootBatch) this.lootBatch.dispose();
    if (this.mouthRing) this.mouthRing.remove();
    this.glowMat.dispose();
    this.setHud('');
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    delete (this.game as any).echoCaveHeist;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    if (!this.active) {
      const open = this.inHours();
      const atMouth = (p.x - MOUTH[0]) ** 2 + (p.z - MOUTH[1]) ** 2 < 20.25;
      this.mouthRing.setVisible(open && onFoot && atMouth);
      if (open && onFoot && atMouth && interact?.offer) {
        interact.offer({ id: 'echo-cave-start', x: MOUTH[0], y: this.ground(MOUTH[0], MOUTH[1]) + 1, z: MOUTH[1], r: 4.5, priority: 5, hold: 1, label: `Slip into Echo Cave - ${PAY.petty} dollars entry, 4 stashes`, act: () => this.startHeist() });
      }
      this.setHud(atMouth && !open ? 'Echo Cave closed - back 18:00 to 23:00' : '');
      return;
    }
    this.mouthRing.setVisible(false);
    if (this.shoutCd > 0) this.shoutCd -= d;
    if (this.revealT > 0) this.revealT -= d;
    this.runT -= d;
    if (this.runT <= 0) { this.runT = 0; this.end(false); return; }
    for (const g of this.guards) this.stepGuard(g, d);
    this.glowMat.emissiveIntensity = 0.5 + Math.sin(this.game.time * 6) * 0.35;
    // Next unlooted ring blip + loot offers.
    for (let i = 0; i < LOOT.length; i++) {
      if (this.looted[i]) continue;
      this.blip.x = LOOT[i][0]; this.blip.z = LOOT[i][1];
      this.game.frameBlips.push(this.blip);
      if (onFoot && interact?.offer && (p.x - LOOT[i][0]) ** 2 + (p.z - LOOT[i][1]) ** 2 < 12.25) {
        interact.offer({ id: `echo-cave-loot-${i}`, x: LOOT[i][0], y: this.ground(LOOT[i][0], LOOT[i][1]) + 1, z: LOOT[i][1], r: 3.5, priority: 8, hold: 1.5, label: `Grab ${LOOT[i][2]} - ${this.lootedCount + 1}/4`, act: () => this.loot(i) });
      }
    }
    // Shout: hold E anywhere in the clearing, unless a loot ring claims the prompt.
    let nearRing = false;
    for (let i = 0; i < LOOT.length; i++) if (!this.looted[i] && (p.x - LOOT[i][0]) ** 2 + (p.z - LOOT[i][1]) ** 2 < 12.25) nearRing = true;
    const inClearing = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 400;
    if (onFoot && !nearRing && inClearing && interact?.offer) {
      interact.offer({ id: 'echo-cave-shout', x: CX, y: this.ground(CX, CZ) + 1, z: CZ, r: 20, priority: 4, hold: 0.6, label: this.revealT > 0 ? 'Echo ringing - guards lit' : 'SHOUT - reveal guards for 3 seconds, +20 heat', act: () => this.shout() });
    }
    const mm = Math.floor(Math.max(0, this.runT) / 60), ss = Math.floor(Math.max(0, this.runT) % 60);
    this.setHud(`ECHO CAVE ${this.lootedCount}/4 - ${mm}:${ss < 10 ? '0' : ''}${ss} - ${this.revealT > 0 ? 'guards lit' : 'hold E to shout'}`);
  }
}
