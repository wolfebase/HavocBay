import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { keyHint } from '../ui/KeyHint';

const CX = 1820, CZ = -1060;
const NEAR = 300;
const SESSION = 300;
const SAFE = -15.5, EDGE = 18;
const CREW_MIN = -16, CREW_MAX = 17;
const OUT_TIME = 20;
const GUST_EVERY = 30;
const _dir = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

interface Hiker {
  model: CharacterModel;
  ring: InstHandle;
  s: number;
  state: 'wait' | 'slide' | 'safe' | 'out';
  outT: number;
  slideV: number;
}

export class RidgeRescueRope implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private disposed = false;
  private running = false;
  private gy = 105.7;
  private topY = 108.3;
  private botY = 103.7;
  private crewS = -14;
  private crew!: CharacterModel;
  private hikers: Hiker[] = [];
  private rope!: THREE.Mesh;
  private ropeGeo!: THREE.BufferGeometry;
  private timeLeft = 0;
  private gustT = GUST_EVERY;
  private rescued = 0;
  private lost = 0;
  private paidJob = false;
  private phoneDrag = false;
  private dragging = -1;
  private prevDrag = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff9a3d', size: 9 };
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).ridgeRescueRope = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    try { const y = game.city.heightAt(CX - 17, CZ); if (Number.isFinite(y)) this.topY = y; } catch { /* fallback */ }
    try { const y = game.city.heightAt(CX + 17, CZ); if (Number.isFinite(y)) this.botY = y; } catch { /* fallback */ }
    this.group.name = 'ridge-rescue-rope';
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'ridge', name: 'RIDGE RESCUE', glyph: 'R', bg: '#b35a1e',
      rows: () => [
        { t: 'Ridge Rescue Rope', s: this.running ? `${this.rescued}/6 rescued` : 'Open 09:00-18:00', c: '#ffd23f' },
        { t: 'Start a shift', s: `${PAY.petty} dollars`, act: () => this.start() },
      ],
    });
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.gy;
  }

  private slopeY(s: number): number {
    const t = Math.min(1, Math.max(0, (s + 17) / 34));
    return this.topY + (this.botY - this.topY) * t;
  }

  private build() {
    const gy = this.gy;
    // Sloped dirt band: one tilted box following the terrain drop.
    const drop = this.topY - this.botY;
    const slope = new THREE.BoxGeometry(38, 0.5, 7).toNonIndexed();
    slope.rotateZ(-Math.atan2(drop, 38));
    slope.translate(CX, (this.topY + this.botY) / 2 - 0.22, CZ);
    this.myGeos.push(slope);
    const band = new THREE.Mesh(slope, mats.look('dirt'));
    band.castShadow = false; band.receiveShadow = true;
    band.matrixAutoUpdate = false; band.updateMatrix();
    this.group.add(band);
    // Anchor posts + static rope line along the slope, merged wood posts.
    const parts: THREE.BufferGeometry[] = [];
    for (const px of [CX - 17.5, CX + 17.5]) {
      const p = new THREE.BoxGeometry(0.35, 3.4, 0.35).toNonIndexed();
      p.translate(px, this.slopeY(px - CX) + 1.6, CZ + 3.4);
      parts.push(p);
    }
    const bar = new THREE.BoxGeometry(36, 0.25, 0.25).toNonIndexed();
    bar.rotateZ(-Math.atan2(drop, 38));
    bar.translate(CX, (this.topY + this.botY) / 2 + 3.1, CZ + 3.4);
    parts.push(bar);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.myGeos.push(merged);
      const posts = new THREE.Mesh(merged, mats.look('wood'));
      posts.castShadow = false; posts.receiveShadow = true;
      posts.matrixAutoUpdate = false; posts.updateMatrix();
      this.group.add(posts);
    }
    // Rope line along the slope face.
    const ropeLineGeo = new THREE.BoxGeometry(35, 0.08, 0.08).toNonIndexed();
    ropeLineGeo.rotateZ(-Math.atan2(drop, 38));
    ropeLineGeo.translate(CX, (this.topY + this.botY) / 2 + 1.15, CZ + 3.4);
    this.myGeos.push(ropeLineGeo);
    const ropeLine = new THREE.Mesh(ropeLineGeo, mats.std({ color: 0xd8c98a, roughness: 0.9 }));
    ropeLine.matrixAutoUpdate = false; ropeLine.updateMatrix();
    this.group.add(ropeLine);
    // Dynamic drag rope: one cylinder, re-aimed at the dragged hiker.
    this.ropeGeo = new THREE.CylinderGeometry(0.05, 0.05, 1, 6);
    this.myGeos.push(this.ropeGeo);
    this.rope = new THREE.Mesh(this.ropeGeo, mats.std({ color: 0xffe08a, roughness: 0.6, emissive: 0xffaa22, emissiveIntensity: 0.35 }));
    this.rope.castShadow = false; this.rope.frustumCulled = false; this.rope.visible = false;
    this.group.add(this.rope);
    // Dressing: stall uphill, barriers at the edge, lamp + floodlight, crates.
    const stallY = this.groundY(CX - 20.5, CZ + 3);
    props.add(this.group, 'stall', { x: CX - 20.5, y: stallY, z: CZ + 3, rotY: 0.35, text: 'RIDGE\nRESCUE', color: 0xff8a2a });
    props.add(this.group, 'barrier', { x: CX + 19.5, y: this.groundY(CX + 19.5, CZ - 3), z: CZ - 3, rotY: 0.2, color: 0xff8a2a });
    props.add(this.group, 'barrier', { x: CX + 19.5, y: this.groundY(CX + 19.5, CZ + 3), z: CZ + 3, rotY: -0.15, color: 0xff8a2a });
    props.add(this.group, 'lamp', { x: CX - 19.5, y: this.groundY(CX - 19.5, CZ - 5), z: CZ - 5 });
    props.add(this.group, 'floodlight', { x: CX + 8, y: this.groundY(CX + 8, CZ - 6.5), z: CZ - 6.5, rotY: -0.4, color: 0xff8a2a });
    props.add(this.group, 'crates', { x: CX - 19, y: this.groundY(CX - 19, CZ + 6.5), z: CZ + 6.5, rotY: 0.4 });
    props.add(this.group, 'cones', { x: CX - 12, y: this.groundY(CX - 12, CZ - 4.5), z: CZ - 4.5, rotY: 0.1 });
    props.add(this.group, 'sign', { x: CX - 20.5, y: this.groundY(CX - 20.5, CZ - 4) + 1.4, z: CZ - 4, rotY: 0.2, text: 'RESCUE\nPOINT', color: 0xff8a2a });
    inst.add('ring', { x: CX + 17.5, y: this.slopeY(17.5) + 0.15, z: CZ, scale: 2.2, color: 0xff4444, owner: this.group });
    inst.add('ring', { x: CX - 16, y: this.slopeY(-16) + 0.15, z: CZ, scale: 2.2, color: 0x3cdc5a, owner: this.group });
    // Crew (rescue worker) at the top of the slope.
    this.crew = new CharacterModel(MODELS.man);
    this.crew.applyLook(randomLook('worker', false, () => 0.31));
    this.placeCrew(0);
    this.crew.whenReady.then(() => this.crew.play('idle', 0)).catch(() => {});
    this.group.add(this.crew.object);
    // Six stranded hikers on stations along the slope.
    for (let i = 0; i < 6; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.17 + i * 0.13));
      const ring = inst.add('ring', { x: CX - 13 + i * 5.2, y: this.slopeY(-13 + i * 5.2) + 0.12, z: CZ, scale: 1.3, color: 0xff9a3d, owner: this.group });
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.hikers.push({ model: m, ring, s: -13 + i * 5.2, state: 'wait', outT: 0, slideV: 0.42 + i * 0.03 });
    }
  }

  private placeCrew(speed: number) {
    this.crew.object.position.set(CX + this.crewS, this.slopeY(this.crewS), CZ);
    this.crew.object.rotation.y = Math.PI / 2;
    if (speed > 0.1) this.crew.locomote(speed, 0.15); else this.crew.play('idle', 0.15);
  }

  private placeHiker(h: Hiker) {
    h.model.object.position.set(CX + h.s, this.slopeY(h.s), CZ);
    h.model.object.rotation.y = Math.PI / 2;
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 9 && h < 18;
  }

  private playSfx(file: string, vol = 0.5) {
    (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: vol, position: this.game.player.position });
  }

  start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'ridge rescue shift')) {
      this.game.hud.toast('SHORT ON CASH', `${PAY.petty} dollars to start a shift`);
      return;
    }
    this.running = true;
    this.timeLeft = SESSION; this.gustT = GUST_EVERY;
    this.rescued = 0; this.lost = 0; this.paidJob = false;
    this.crewS = -14; this.phoneDrag = false; this.dragging = -1;
    this.hikers.forEach((h, i) => {
      h.s = -13 + i * 5.2; h.state = 'slide'; h.outT = 0;
      h.model.object.visible = true;
      h.ring.setVisible(true); h.ring.setColor(0xff9a3d);
      this.placeHiker(h);
    });
    this.game.bus.emit('mission', { kind: 'start', id: 'ridge-rescue-rope', text: 'Ridge Rescue Rope' });
    this.game.hud.toast('RIDGE RESCUE', `Walk ${keyHint('A')} / ${keyHint('D')} - ${keyHint('E', true)} to drag`);
    this.playSfx('select_001.ogg', 0.5);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.phoneDrag = false; this.dragging = -1;
    if (this.rope) this.rope.visible = false;
    this.hikers.forEach((h, i) => {
      h.s = -13 + i * 5.2; h.state = 'wait'; h.outT = 0;
      h.model.object.visible = true;
      h.ring.setVisible(true); h.ring.setColor(0xff9a3d);
      this.placeHiker(h);
    });
    this.setHud('');
  }

  busy(): boolean { return this.running; }

  private finish(ok: boolean) {
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'ridge-rescue-rope' });
    this.stop();
  }

  private rescue(h: Hiker) {
    h.state = 'safe';
    this.placeHiker(h);
    h.ring.setColor(0x3cdc5a);
    this.rescued++;
    this.playSfx('success_001.ogg', 0.6);
    this.game.hud.toast('HIKER SAVED', `${this.rescued}/6 rescued`);
    if (this.rescued >= 5 && !this.paidJob) {
      this.paidJob = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'five hikers rescued' });
      this.game.hud.toast('FIVE DOWN', `+${PAY.job} dollars`);
    }
    if (this.rescued >= 6) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'all six hikers rescued' });
      this.game.hud.toast('ALL SIX SAVED', `+${PAY.score} dollars`);
      this.finish(true);
    }
  }

  private lose(h: Hiker) {
    h.state = 'out'; h.outT = OUT_TIME;
    h.model.object.visible = false;
    h.ring.setVisible(false);
    this.lost++;
    const fee = takeUpTo(this.game, PAY.petty, 'hiker reached the edge');
    this.playSfx('error_001.ogg', 0.6);
    this.game.hud.toast('LOST AT THE EDGE', fee > 0 ? `-${fee} dollars - back in ${OUT_TIME}s` : `Back in ${OUT_TIME}s`);
    this.game.bus.emit('crime', { kind: 'ridge-rescue-loss', heat: 0, position: this.game.player.position.clone() });
  }

  private gust() {
    this.gustT = GUST_EVERY;
    let hit = false;
    for (const h of this.hikers) {
      if (h.state !== 'slide') continue;
      h.s += 2; hit = true;
      if (h.s >= EDGE) this.lose(h);
      else if (h.s <= SAFE) this.rescue(h);
      if (!this.running) break;
    }
    if (hit) {
      this.playSfx('bong_001.ogg', 0.55);
      this.game.hud.toast('WIND GUST', 'Hikers pushed 2 m downhill');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const playerNear = (p.x - CX + 20.5) ** 2 + (p.z - CZ - 3) ** 2 < 100; // at the prompt, on the upper side
    const animNear = dx * dx + dz * dz < 19600;

    if (!this.running) {
      if (this.open() && !this.game.player.vehicle && !this.game.dead && playerNear) {
        (this.game as any).interact?.offer({
          id: 'ridge-rescue', x: CX - 20.5, y: this.gy + 1, z: CZ + 3, r: 7, priority: 3,
          label: `Ridge Rescue - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
        this.setHud('RIDGE RESCUE - open 09:00-18:00');
      } else this.setHud('');
      if (this.open()) this.game.frameBlips.push(this.blip);
      if (animNear) {
        this.crew.update(d);
        for (const h of this.hikers) h.model.update(d);
      }
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) {
      const ok = this.rescued >= 5;
      this.game.hud.toast('SHIFT OVER', `${this.rescued}/6 rescued`);
      this.finish(ok);
      return;
    }
    this.gustT -= d;
    if (this.gustT <= 0) this.gust();
    if (!this.running) return; // gust may have ended the run

    // Crew walks along the slope with A/D (stick maps to the same keys).
    const ax = this.game.input.axis('KeyA', 'KeyD');
    const prevS = this.crewS;
    this.crewS = Math.min(CREW_MAX, Math.max(CREW_MIN, this.crewS + ax * 5.5 * d));
    this.placeCrew(Math.abs(this.crewS - prevS) / Math.max(d, 0.001));

    const dragging = this.game.input.down('KeyE') || this.phoneDrag;
    if (dragging !== this.prevDrag) {
      this.prevDrag = dragging;
      if (!dragging) { this.dragging = -1; this.rope.visible = false; }
    }
    // Pick the nearest sliding hiker within reach of the crew.
    let target = -1, best = 3.6;
    for (let i = 0; i < this.hikers.length; i++) {
      const h = this.hikers[i];
      if (h.state !== 'slide') continue;
      const dist = Math.abs(h.s - this.crewS);
      if (dist < best) { best = dist; target = i; }
    }
    this.dragging = dragging ? target : -1;

    for (const h of this.hikers) {
      if (h.state === 'out') {
        h.outT -= d;
        if (h.outT <= 0) {
          h.s = -8; h.state = 'slide';
          h.model.object.visible = true;
          h.ring.setVisible(true); h.ring.setColor(0xff9a3d);
          this.placeHiker(h);
        }
        continue;
      }
      if (h.state !== 'slide') continue;
      const slide = h.slideV + Math.max(0, h.s) * 0.012;
      h.s += slide * d;
      if (this.dragging >= 0 && this.hikers[this.dragging] === h) {
        const pull = Math.max(0.5, 2.8 - h.s * 0.1); // drag weakens downhill
        h.s -= pull * d;
      }
      if (h.s >= EDGE) this.lose(h);
      else if (h.s <= SAFE) this.rescue(h);
      else this.placeHiker(h);
      if (!this.running) break;
    }
    if (!this.running) return;

    // Rope from crew hand to the dragged hiker.
    if (this.dragging >= 0) {
      const h = this.hikers[this.dragging];
      const hx = CX + h.s, hy = this.slopeY(h.s) + 1.0, hz = CZ;
      const cx = CX + this.crewS, cy = this.slopeY(this.crewS) + 1.4, cz = CZ;
      _dir.set(hx - cx, hy - cy, hz - cz);
      const len = _dir.length();
      if (len > 0.01) {
        _dir.divideScalar(len);
        this.rope.position.set((hx + cx) / 2, (hy + cy) / 2, (hz + cz) / 2);
        this.rope.scale.set(1, len, 1);
        this.rope.quaternion.setFromUnitVectors(_up, _dir);
        this.rope.visible = true;
      }
    } else this.rope.visible = false;

    if (!this.game.player.vehicle && !this.game.dead && playerNear) {
      (this.game as any).interact?.offer({
        id: 'ridge-drag', x: CX + this.crewS, y: this.slopeY(this.crewS) + 1, z: CZ, r: 8, priority: 4,
        label: this.dragging >= 0 ? 'Stop dragging' : 'Drag hiker',
        act: () => { this.phoneDrag = !this.phoneDrag; },
      });
    }
    if (animNear) {
      this.crew.update(d);
      for (const h of this.hikers) if (h.state !== 'out') h.model.update(d);
    }
    this.setHud(`RESCUE ${this.rescued}/6 - ${this.lost} LOST - ${Math.ceil(this.timeLeft)}s${this.dragging >= 0 ? ' - DRAGGING' : ''}`);
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, rescued: this.rescued, lost: this.lost,
      crewS: Number(this.crewS.toFixed(2)), dragging: this.dragging,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)), open: this.open(),
      hikers: this.hikers.map((h) => ({ s: Number(h.s.toFixed(2)), state: h.state })),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const h of this.hikers) h.ring.remove();
    this.hud?.remove();
    delete (this.game as any).ridgeRescueRope;
  }
}
