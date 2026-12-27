/**
 * S1448 Moth Light Lure - move the light, catch the swarm.
 * The fun is a swarm that follows the light, not you: carry a lantern, moths
 * orbit it, and a jar only catches the moths circling inside its ring when you
 * tap - so you walk the light into the jar's ring. 3-minute hunt over 5 jars:
 * a full jar (>= 3 moths in the ring) pays PAY.petty, all five pay PAY.gig.
 * A gust scatters the swarm and costs 10 s. Hours 20:00-23:00, on foot.
 * Perf: one lantern mesh, one 12-moth batch, one 5-jar batch, one blip, 1 Hz gust check.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -164, CZ = -328;
const NEAR = 320;
const HUNT_S = 180;
const MIN_CATCH = 3;
const RING_R = 3.2;
const MOTH_N = 12;
const JAR_Z = [-316, -306, -296, -286, -276];

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Moth { ang: number; rad: number; spd: number; h: number; caught: number; }
interface Jar { x: number; z: number; full: boolean; caught: number; ring: InstHandle; }

export class MothLightLure implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private lantern!: THREE.Mesh;
  private lanternMat = mats.unique({ color: 0x3a2a12, emissive: 0xffb340, emissiveIntensity: 1.2, roughness: 0.6, metalness: 0.3 });
  private moths: Moth[] = [];
  private mothBatch!: InstBatch;
  private jarBatch!: InstBatch;
  private jars: Jar[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private keepers: CharacterModel[] = [];
  private active = false;
  private timeLeft = 0;
  private gustT = 20;
  private scatterT = 0;
  private acc = 0;
  private started = 0;
  private gustCount = 0;
  private filled = 0;

  constructor(private game: Game) {
    (game as any).mothLightLure = this;
    this.group.name = 'moth-light-lure';
    this.game.gfx.scene.add(this.group);
    this.buildPost();
    this.buildLantern();
    for (let i = 0; i < MOTH_N; i++) this.moths.push({ ang: (i / MOTH_N) * Math.PI * 2, rad: 1.2 + (i % 4) * 0.45, spd: 1.6 + (i % 3) * 0.35, h: 1.3 + (i % 3) * 0.25, caught: 0 });
    this.mothBatch = inst.batch('orb', MOTH_N, { owner: this.group, base: new THREE.Matrix4().makeScale(0.14, 0.14, 0.14) });
    for (let i = 0; i < MOTH_N; i++) this.mothBatch.setColorAt(i, _c.setHex(i % 2 ? 0xfff2b0 : 0xffe27a));
    this.jarBatch = inst.batch('box', JAR_Z.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.5, 0.6, 0.5) });
    for (let j = 0; j < JAR_Z.length; j++) {
      const x = CX + (j % 2 === 0 ? -5 : 5), z = JAR_Z[j];
      this.jars.push({ x, z, full: false, caught: 0, ring: inst.add('ring', { x, y: 0.06, z, scale: RING_R, color: 0xffd23f, owner: this.group }) });
      this.jarBatch.setColorAt(j, _c.setHex(0x9fd8ff));
      _m.makeTranslation(x, 0.3, z); this.jarBatch.setMatrixAt(j, _m);
    }
    this.mothBatch.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.spawnKeepers();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 20 && h < 23; }

  private spawnKeepers() {
    // Prefer the living crowd when it exists; the two jar-keepers are local either way.
    const crowd: { position: THREE.Vector3 }[] = (this.game as any).pedestrians?.peds ?? [];
    void crowd;
    for (let i = 0; i < 2; i++) {
      const m = new CharacterModel(MODELS[i === 0 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i === 0, () => 0.31 + i * 0.17));
      m.object.position.set(CX - 2 + i * 4, 0, CZ - 3.5);
      m.object.rotation.y = Math.PI * (i === 0 ? 0.9 : 1.1);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.keepers.push(m);
    }
  }

  private buildPost() {
    const parts: THREE.BufferGeometry[] = [];
    const stake = new THREE.BoxGeometry(0.18, 2.2, 0.18).toNonIndexed(); stake.translate(CX, 1.1, CZ); parts.push(stake);
    const cross = new THREE.BoxGeometry(1.4, 0.12, 0.12).toNonIndexed(); cross.translate(CX, 2.1, CZ); parts.push(cross);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x6a4a2a, roughness: 0.9 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
    inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.2, color: 0xffb340, owner: this.group });
  }

  private buildLantern() {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(0.34, 0.42, 0.34).toNonIndexed(); body.translate(0, 0, 0); parts.push(body);
    const cap = new THREE.ConeGeometry(0.32, 0.22, 4).toNonIndexed(); cap.rotateY(Math.PI / 4); cap.translate(0, 0.32, 0); parts.push(cap);
    const knob = new THREE.SphereGeometry(0.07, 8, 6).toNonIndexed(); knob.translate(0, 0.48, 0); parts.push(knob);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.lantern = new THREE.Mesh(geo, this.lanternMat);
    this.lantern.castShadow = false;
    this.lantern.position.set(CX, 1.6, CZ);
    this.group.add(this.lantern);
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.timeLeft = HUNT_S;
    this.gustT = 18 + Math.random() * 8;
    this.scatterT = 0;
    this.gustCount = 0;
    this.started = this.game.time;
    this.filled = 0;
    for (const j of this.jars) { j.full = false; j.caught = 0; j.ring.setColor(0xffd23f); }
    for (let j = 0; j < this.jars.length; j++) this.jarBatch.setColorAt(j, _c.setHex(0x9fd8ff));
    for (const m of this.moths) m.caught = 0;
    this.mothBatch.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'moth-light-lure', text: 'Moth Light Lure: lead the light into 5 jars' });
    this.game.hud.toast('MOTH LIGHT LURE', 'Lead the light into each jar ring - 5 jars, 3 minutes');
  }

  stop(passed: boolean) {
    if (!this.active) return;
    this.active = false;
    this.mothBatch.visible = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: passed ? 'pass' : 'fail', id: 'moth-light-lure' });
  }

  busy(): boolean { return this.active; }
  cancel() { this.stop(false); }

  private inRing(j: Jar, lx: number, lz: number): number {
    let n = 0;
    for (const m of this.moths) {
      if (m.caught > 0) continue;
      const mx = lx + Math.cos(m.ang) * m.rad, mz = lz + Math.sin(m.ang) * m.rad;
      if ((mx - j.x) ** 2 + (mz - j.z) ** 2 < RING_R * RING_R) n++;
    }
    return n;
  }

  private catchJar(j: Jar) {
    const p = this.game.player.position;
    const n = this.inRing(j, p.x, p.z);
    if (n < MIN_CATCH) {
      this.game.hud.toast('TOO FEW MOTHS', `${n} in the ring - bring the light closer (need ${MIN_CATCH}+)`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: p });
      return;
    }
    j.full = true; j.caught = n; this.filled++;
    j.ring.setColor(0x3cdc5a);
    let left = 0;
    for (const m of this.moths) {
      if (m.caught > 0) continue;
      const mx = p.x + Math.cos(m.ang) * m.rad, mz = p.z + Math.sin(m.ang) * m.rad;
      if ((mx - j.x) ** 2 + (mz - j.z) ** 2 < RING_R * RING_R && left < n) { m.caught = 6; left++; }
    }
    _m.makeTranslation(j.x, 0.3, j.z); this.jarBatch.setMatrixAt(JAR_Z.indexOf(j.z), _m);
    this.jarBatch.setColorAt(JAR_Z.indexOf(j.z), _c.setHex(0xffd23f));
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'moth jar sealed' });
    this.game.hud.toast(`JAR ${this.filled}/5 SEALED`, `+${PAY.petty} dollars - ${n} moths caught`);
    if (this.filled >= JAR_Z.length) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'moth light lure - all five jars' });
      this.game.hud.toast('ALL FIVE JARS FULL', `Gig paid - +${PAY.gig} dollars`);
      this.stop(true);
    }
  }

  private gust() {
    this.gustCount++;
    this.scatterT = 3.5;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast('GUST!', 'The swarm scattered - 10 seconds lost');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const nearCam = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = nearCam;
    if (!nearCam) { this.setHud(''); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const atPost = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;

    // lantern: on the post when idle, carried (over the player's shoulder) during a hunt
    if (this.active && onFoot) {
      this.lantern.position.set(p.x + Math.sin(this.game.player.facing) * 0.5, 1.6 + Math.sin(this.game.time * 3.1) * 0.04, p.z + Math.cos(this.game.player.facing) * 0.5);
    } else if (!this.active) {
      this.lantern.position.set(CX, 2.35, CZ);
    }
    this.lanternMat.emissiveIntensity = 1.1 + Math.sin(this.game.time * 5) * 0.25 + (this.active ? 0.4 : 0);
    this.lantern.rotation.y = this.game.time * 0.7;

    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.game.hud.toast('TIME UP', `${this.filled}/5 jars sealed - no gig`); this.stop(false); }
      // 1 Hz: gust scheduling
      this.acc += d;
      if (this.acc >= 1) {
        this.acc = 0;
        this.gustT -= 1;
        if (this.gustT <= 0) { this.gust(); this.gustT = 18 + Math.random() * 10; }
      }
      if (this.scatterT > 0) this.scatterT -= d;
      // moths orbit the lantern; a gust blows them outward, then they settle back
      const lx = this.lantern.position.x, lz = this.lantern.position.z;
      const spread = this.scatterT > 0 ? 3.2 : 0;
      for (let i = 0; i < this.moths.length; i++) {
        const m = this.moths[i];
        if (m.caught > 0) { m.caught -= d; _m.makeScale(0.001, 0.001, 0.001); this.mothBatch.setMatrixAt(i, _m); continue; }
        m.ang += m.spd * d * (this.scatterT > 0 ? -1.4 : 1);
        const r = m.rad + spread + Math.sin(this.game.time * 2 + i * 1.7) * 0.25;
        _m.makeTranslation(lx + Math.cos(m.ang) * r, m.h + Math.sin(this.game.time * 4 + i * 2.3) * 0.3, lz + Math.sin(m.ang) * r);
        this.mothBatch.setMatrixAt(i, _m);
      }
      this.mothBatch.instanceMatrix.needsUpdate = true;
      // blip: next unfilled jar
      const next = this.jars.find((j) => !j.full);
      if (next) { this.blip.x = next.x; this.blip.z = next.z; this.blip.color = '#ffd23f'; this.game.frameBlips.push(this.blip); }
      // jar offers (tap-friendly), live count in the ring
      if (onFoot) for (const j of this.jars) {
        if (j.full || (p.x - j.x) ** 2 + (p.z - j.z) ** 2 >= 16) continue;
        const n = this.inRing(j, p.x, p.z);
        (this.game as any).interact?.offer({ id: `moth-jar-${j.z}`, x: j.x, y: 1, z: j.z, r: 4, priority: 4,
          label: `Seal jar ${JAR_Z.indexOf(j.z) + 1} - ${n} moths${n >= MIN_CATCH ? `, +${PAY.petty} dollars` : ` (need ${MIN_CATCH}+)`}`,
          act: () => this.catchJar(j) });
      }
      const nextJar = this.jars.find((j) => !j.full);
      this.setHud(nextJar ? `MOTH LURE ${this.filled}/5 - ${Math.ceil(Math.max(0, this.timeLeft))}s - lead the light into jar ${JAR_Z.indexOf(nextJar.z) + 1} ring (${nextJar.x}, ${nextJar.z})` : `MOTH LURE ${this.filled}/5 - ${Math.ceil(Math.max(0, this.timeLeft))}s`);
    } else {
      this.mothBatch.visible = false;
      if (atPost && onFoot) {
        this.game.frameBlips.push(this.blip);
        const open = this.openHours();
        (this.game as any).interact?.offer({ id: 'moth-start', x: CX, y: 1, z: CZ, r: 4, priority: 3,
          label: open ? `Start moth hunt - 5 jars, finish pays ${PAY.gig} dollars` : `Moth hunt opens 20:00 - finish pays ${PAY.gig} dollars`,
          act: () => { if (this.openHours()) this.start(); else this.game.hud.toast('TOO EARLY', 'Moths come out at 20:00'); } });
        this.setHud(open ? `MOTH LIGHT LURE - 5 jars, each ${PAY.petty} dollars, finish ${PAY.gig} dollars` : 'MOTH LIGHT LURE - opens 20:00');
      } else this.setHud('');
    }
    for (const k of this.keepers) k.update(d);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, hunted: this.active, filled: this.filled, timeLeft: +Math.max(0, this.timeLeft).toFixed(1), moths: this.moths.length, gusts: this.gustCount, scatter: this.scatterT > 0, peds: (this.game as any).pedestrians?.peds?.length ?? 0, x: CX, z: CZ };
  }

  dispose() {
    this.disposed = true;
    this.stop(false);
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.lanternMat.dispose();
    this.mothBatch.dispose(); this.jarBatch.dispose();
    for (const j of this.jars) j.ring.remove();
    this.hud?.remove();
    delete (this.game as any).mothLightLure;
  }
}
