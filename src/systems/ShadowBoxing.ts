/**
 * S2434 Shadow Boxing - punch the shadow, not the air.
 * The opponent is lit from behind a backlight wall, so the only truth is his
 * shadow on the wall. The shadow walks its own track (different from the body);
 * A/D shifts your stance, holding E throws a punch that lands only if your fist
 * matches the shadow within 1 m at impact - lead it, do not chase it.
 * 5 landed punches pays job, 5 with no whiff pays score; a whiff costs petty
 * and the opponent advances.
 */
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

const CX = 320, CZ = -839, NEAR = 300;
const SESSION_S = 240, GOAL = 5, HIT_RANGE = 1.0, WINDUP = 0.32;
const WALL_Z = CZ - 6.5, APRON_Z = CZ + 3.6;
const _v = new THREE.Vector3();

function ground(game: Game, x: number, z: number): number {
  try { const y = game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
  return 20.5;
}

export class ShadowBoxing implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = 20.5;
  private running = false;
  private timeLeft = 0;
  private hits = 0;
  private whiffs = 0;
  private stanceX = 0;
  private shadowX = 0;
  private shadowTarget = 0;
  private pauseT = 0;
  private punchT = 0;      // >0: windup counting down to impact
  private cooldown = 0;
  private wasHolding = false;
  private advance = 0;     // opponent steps closer on every whiff
  private flashT = 0;      // fist/shadow flash after a punch resolves
  private flashGood = false;
  private oppX = 0;
  private oppPrevX = 0;
  private shadow!: THREE.Mesh;
  private shadowMat = mats.uniqueBasic({ color: 0x14101a });
  private wallMat = mats.unique({ color: 0xffe2a8, emissive: 0xffc86a, emissiveIntensity: 1.1, roughness: 0.9 });
  private opponent!: CharacterModel;
  private corners: CharacterModel[] = [];
  private stanceRing!: InstHandle;
  private fist!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };

  constructor(private game: Game) {
    (game as any).shadowBoxing = this;
    this.group.name = 'shadow-boxing';
    this.gy = ground(game, CX, CZ);
    game.gfx.scene.add(this.group);
    this.build();
    this.buildPeople();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'shadow-boxing', name: 'SHADOW BOX', glyph: 'S', bg: '#8a3a1a',
      rows: () => [
        { t: 'Shadow Boxing', s: this.running ? `${this.hits}/${GOAL} landed - ${Math.ceil(this.timeLeft)}s left` : this.open() ? `Open 18:00-23:00 - entry ${PAY.petty} dollars` : 'Closed - opens 18:00', c: '#ffd23f' },
        { t: 'Punch the shadow', s: this.running ? 'Hold the prompt to punch - A/D shift stance' : `Land 5 on the shadow - no whiff pays ${PAY.score}`, act: () => this.start() },
      ],
    });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 18 && h < 23; }

  private build() {
    const gy = (x: number, z: number) => ground(this.game, x, z);
    // Ring platform, apron border and trim: one merged mesh per material.
    const deck: THREE.BufferGeometry[] = [];
    const plat = new THREE.BoxGeometry(9.6, 0.24, 9.6).toNonIndexed();
    plat.translate(CX, this.gy + 0.12, CZ); deck.push(plat);
    const border = new THREE.BoxGeometry(10.4, 0.1, 0.35).toNonIndexed();
    border.translate(CX, this.gy + 0.06, CZ + 4.95); deck.push(border);
    const border2 = border.clone(); border2.translate(0, 0, -9.9); deck.push(border2);
    for (let i = 0; i < 2; i++) {
      const side = new THREE.BoxGeometry(0.35, 0.1, 9.6).toNonIndexed();
      side.translate(CX - 5.05 + i * 10.1, this.gy + 0.06, CZ); deck.push(side);
    }
    const deckGeo = mergeGeometries(deck, false); deck.forEach((g) => g.dispose());
    if (deckGeo) {
      const mesh = new THREE.Mesh(deckGeo, mats.std({ color: 0x6a4a2e, roughness: 0.85 }));
      mesh.receiveShadow = true; mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Corner posts + two rope heights, merged by material.
    const posts: THREE.BufferGeometry[] = [], ropes: THREE.BufferGeometry[] = [];
    const px = [-4.6, 4.6], pz = [-4.6, 4.6];
    for (const x of px) for (const z of pz) {
      const post = new THREE.CylinderGeometry(0.09, 0.11, 1.45, 8).toNonIndexed();
      post.translate(CX + x, this.gy + 0.72, CZ + z); posts.push(post);
      const cap = new THREE.SphereGeometry(0.14, 8, 6).toNonIndexed();
      cap.translate(CX + x, this.gy + 1.48, CZ + z); posts.push(cap);
    }
    for (const h of [1.0, 1.32]) {
      const n = new THREE.BoxGeometry(9.2, 0.06, 0.06).toNonIndexed();
      n.translate(CX, this.gy + h, CZ - 4.6); ropes.push(n);
      const s = n.clone(); s.translate(0, 0, 9.2); ropes.push(s);
      const e = new THREE.BoxGeometry(0.06, 0.06, 9.2).toNonIndexed();
      e.translate(CX - 4.6, this.gy + h, CZ); ropes.push(e);
      const w = e.clone(); w.translate(10.5, 0, 0); ropes.push(w);
    }
    const postGeo = mergeGeometries(posts, false); posts.forEach((g) => g.dispose());
    if (postGeo) {
      const mesh = new THREE.Mesh(postGeo, mats.look('wood'));
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.group.add(mesh);
    }
    const ropeGeo = mergeGeometries(ropes, false); ropes.forEach((g) => g.dispose());
    if (ropeGeo) {
      const mesh = new THREE.Mesh(ropeGeo, mats.std({ color: 0xc23b2e, roughness: 0.6 }));
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.group.add(mesh);
    }
    // Backlight wall: bright, so the silhouette reads as the only truth.
    const wall = new THREE.Mesh(new THREE.BoxGeometry(15, 4.4, 0.3), this.wallMat);
    wall.position.set(CX, gy(CX, WALL_Z) + 2.2, WALL_Z);
    wall.receiveShadow = true; wall.userData.hero = true;
    this.group.add(wall);
    const wallFoot = new THREE.Mesh(new THREE.BoxGeometry(15.6, 0.5, 0.9), mats.std({ color: 0x3a3230, roughness: 0.9 }));
    wallFoot.position.set(CX, gy(CX, WALL_Z) + 0.25, WALL_Z);
    wallFoot.castShadow = false; this.group.add(wallFoot);
    // The shadow: one merged silhouette, flat against the wall.
    const parts: THREE.BufferGeometry[] = [];
    const torso = new THREE.BoxGeometry(0.95, 1.25, 0.12).toNonIndexed(); torso.translate(0, 1.25, 0); parts.push(torso);
    const head = new THREE.SphereGeometry(0.3, 10, 8).toNonIndexed(); head.translate(0, 2.12, 0); parts.push(head);
    const legL = new THREE.BoxGeometry(0.34, 0.8, 0.12).toNonIndexed(); legL.translate(-0.24, 0.4, 0); parts.push(legL);
    const legR = legL.clone(); legR.translate(0.48, 0, 0); parts.push(legR);
    const armL = new THREE.BoxGeometry(0.78, 0.22, 0.12).toNonIndexed(); armL.rotateZ(0.55); armL.translate(-0.72, 1.55, 0); parts.push(armL);
    const armR = new THREE.BoxGeometry(0.78, 0.22, 0.12).toNonIndexed(); armR.rotateZ(-0.55); armR.translate(0.72, 1.55, 0); parts.push(armR);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      this.shadow = new THREE.Mesh(geo, this.shadowMat);
      this.shadow.castShadow = false; this.shadow.userData.hero = true;
      this.shadow.position.set(CX, gy(CX, WALL_Z) + 0.15, WALL_Z + 0.22);
      this.group.add(this.shadow);
    }
    // Dressing: stall, lamps, floodlights, neon, crates and barrels off the lanes.
    props.add(this.group, 'stall', { x: CX - 11.5, z: CZ + 9, rotY: 0.35, text: 'SHADOW\nBOXING', color: 0xffb02e });
    props.add(this.group, 'lamp', { x: CX - 8, z: CZ + 7.5, rotY: 0.4 });
    props.add(this.group, 'lamp', { x: CX + 8, z: CZ + 7.5, rotY: -0.4 });
    props.add(this.group, 'floodlight', { x: CX - 5.5, z: WALL_Z - 2.2, rotY: Math.PI });
    props.add(this.group, 'floodlight', { x: CX + 5.5, z: WALL_Z - 2.2, rotY: Math.PI });
    props.add(this.group, 'neon', { x: CX, y: gy(CX, WALL_Z) + 3.6, z: WALL_Z + 0.4, text: 'SHADOW', color: 0xffb02e });
    props.add(this.group, 'crates', { x: CX + 10.5, z: CZ - 2, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: CX - 10.5, z: CZ - 3, rotY: 0.2 });
    props.add(this.group, 'bench', { x: CX + 9, z: CZ + 8, rotY: -0.3 });
    this.stanceRing = inst.add('ring', { x: CX, y: this.gy + 0.3, z: APRON_Z, scale: 1.2, color: 0xffd23f, owner: this.group });
    this.fist = inst.add('orb', { x: CX, y: this.gy + 1.2, z: APRON_Z, scale: 0.22, color: 0xffd23f, owner: this.group });
  }

  private buildPeople() {
    this.opponent = new CharacterModel(MODELS.man);
    this.opponent.applyLook(randomLook('gang', false, () => 0.55));
    this.opponent.object.position.set(CX, this.gy + 0.25, CZ - 2.2);
    this.opponent.whenReady.then(() => this.opponent.play('idle', 0)).catch(() => {});
    this.group.add(this.opponent.object);
    const spots: Array<[number, number, number]> = [
      [CX - 6.4, CZ - 4.4, 0.9], [CX + 6.4, CZ - 4.4, -0.9], [CX - 6.4, CZ + 5.4, 2.4], [CX + 6.4, CZ + 5.4, -2.4],
    ];
    for (let i = 0; i < spots.length; i++) {
      const [x, z, yaw] = spots[i];
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.25 + i * 0.12));
      m.object.position.set(x, ground(this.game, x, z), z);
      m.object.rotation.y = yaw;
      m.whenReady.then(() => m.play(i % 2 ? 'idle' : 'dance', 0)).catch(() => {});
      this.group.add(m.object);
      this.corners.push(m);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private snd(path: string, vol = 0.55) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: _v.set(CX, this.gy + 2, CZ) }); } catch { /* optional */ }
  }

  start() {
    if (this.running || !this.open()) return;
    if (!charge(this.game, PAY.petty, 'shadow boxing entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return;
    }
    this.running = true; this.timeLeft = SESSION_S;
    this.hits = 0; this.whiffs = 0; this.stanceX = 0; this.advance = 0;
    this.punchT = 0; this.cooldown = 0; this.wasHolding = false; this.pauseT = 0;
    this.shadowTarget = 2.5; this.shadowX = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'shadow-boxing', text: 'Punch the shadow on the wall' });
    this.game.hud.toast('SHADOW BOXING', `${keyHint('E', true)} to punch - A/D shift stance`);
    this.snd('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  stop() { this.end(false); }

  private end(ok: boolean) {
    if (!this.running) return;
    this.running = false; this.punchT = 0; this.wasHolding = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'abandon', id: 'shadow-boxing', text: ok ? 'Shadow landed' : 'Shadow boxing over' });
    this.setHud('');
  }

  private resolvePunch() {
    const miss = Math.abs(this.stanceX - this.shadowX);
    this.flashT = 0.35;
    if (miss <= HIT_RANGE) {
      this.hits++; this.flashGood = true;
      this.shadowMat.color.setHex(0x3cdc5a);
      this.snd('/assets/audio/kenney-interface-sounds/confirmation_002.ogg', 0.6);
      (this.game.player as any).notifyPunch?.();
      try { this.opponent.play('hit', 0.05, true); } catch { /* clip not ready */ }
      if (this.hits >= GOAL) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'shadow boxing five landed' });
        this.game.hud.toast('FIVE LANDED', `+${PAY.job} dollars`);
        if (this.whiffs === 0) {
          this.game.bus.emit('cash', { amount: PAY.score, reason: 'shadow boxing no whiff' });
          this.game.hud.toast('FLAWLESS', `No whiff - +${PAY.score} dollars`);
        }
        this.end(true); return;
      }
      this.game.hud.toast('LANDED', `${this.hits}/${GOAL} - the shadow jukes faster`);
    } else {
      this.whiffs++; this.flashGood = false;
      this.shadowMat.color.setHex(0xff4444);
      this.advance = Math.min(3, this.advance + 1);
      const lost = takeUpTo(this.game, PAY.petty, 'shadow boxing whiff');
      this.snd('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.6);
      this.game.hud.toast('WHIFF', `Lost ${lost} dollars - he advances!`);
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const p = this.game.player.position;
    const nearApron = (p.x - CX) ** 2 + (p.z - APRON_Z) ** 2 < 16 * 16;
    const interact = (this.game as any).interact;
    // Shadow walks its own track: eased toward a target, then a fresh juke.
    const speed = this.running ? 2.6 + this.hits * 0.25 + this.advance * 0.35 : 1.6;
    if (this.pauseT > 0) {
      this.pauseT -= d;
      if (this.pauseT <= 0) this.shadowTarget = (Math.random() * 2 - 1) * 3.4;
    } else {
      const diff = this.shadowTarget - this.shadowX;
      if (Math.abs(diff) <= speed * d) { this.shadowX = this.shadowTarget; this.pauseT = 0.35 + Math.random() * 0.5; }
      else this.shadowX += Math.sign(diff) * speed * d;
    }
    // The body moves on a different rhythm: it is a decoy, the wall is the truth.
    this.oppPrevX = this.oppX;
    this.oppX = Math.sin(this.game.time * 0.7) * 3 + Math.sin(this.game.time * 1.9) * 0.6;
    if (this.shadow) {
      this.shadow.position.x = CX + this.shadowX;
      this.shadow.position.y = this.gy + 0.15 + Math.abs(Math.sin(this.game.time * 2.2)) * 0.08;
      const s = this.pauseT > 0 ? 1.08 : 1;
      this.shadow.scale.set(s, s, 1);
    }
    this.opponent.object.position.set(CX + this.oppX, this.gy + 0.25, CZ - 2.2 + this.advance * 0.35);
    this.opponent.object.rotation.y = 0;
    if (this.oppPrevX !== this.oppX) this.opponent.locomote(Math.min(4, Math.abs(this.oppX - this.oppPrevX) / Math.max(d, 0.001)), 0.15);
    if (dx * dx + dz * dz < 120 * 120) {
      this.opponent.update(d);
      for (const c of this.corners) c.update(d);
    }
    // Stance + punch, only while a round is running.
    if (this.flashT > 0) {
      this.flashT -= d;
      if (this.flashT <= 0) this.shadowMat.color.setHex(0x14101a);
    }
    if (this.cooldown > 0) this.cooldown -= d;
    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0 || !this.open() || !nearApron || this.game.dead || this.game.player.vehicle) { this.end(false); return; }
      const ax = this.game.input?.axis('KeyA', 'KeyD') ?? 0;
      this.stanceX = Math.max(-3.4, Math.min(3.4, this.stanceX + ax * 4.6 * d));
      const holding = this.game.input?.down('KeyE') === true;
      if (holding && !this.wasHolding && this.cooldown <= 0 && this.punchT <= 0) {
        this.punchT = WINDUP;
        (this.game.player as any).notifyPunch?.();
      }
      this.wasHolding = holding;
      if (this.punchT > 0) {
        this.punchT -= d;
        if (this.punchT <= 0) { this.punchT = 0; this.cooldown = 0.45; this.resolvePunch(); if (!this.running) return; }
      }
      const secs = Math.max(0, Math.ceil(this.timeLeft));
      this.setHud(`SHADOW BOXING ${this.hits}/${GOAL} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} - ${keyHint('E', true)}, A/D shift`);
      if (interact && !this.game.dead) interact.offer({
        id: 'shadow-boxing-punch', x: p.x, y: p.y + 1, z: p.z, r: 4, priority: 6, hold: 9999,
        label: this.punchT > 0 ? 'Punching...' : `${keyHint('E', true)} to punch - lead the shadow`,
        act: () => { /* hold only: punching reads input.down('KeyE') */ },
      });
    } else {
      this.wasHolding = false;
      this.setHud('');
      if (this.open() && nearApron && !this.game.player.vehicle && !this.game.dead && interact) {
        interact.offer({
          id: 'shadow-boxing-entry', x: CX, y: this.gy + 1, z: APRON_Z, r: 6, priority: 3,
          label: `Shadow boxing - ${PAY.petty} dollars entry, 4 minutes`,
          act: () => this.start(),
        });
        this.game.frameBlips.push(this.blip);
      }
    }
    // Stance markers: floor ring + fist, only rewritten when they move.
    const fx = CX + this.stanceX;
    this.stanceRing.set(fx, this.gy + 0.3, APRON_Z, this.punchT > 0 ? 1.45 : 1.2);
    this.stanceRing.setColor(this.punchT > 0 ? 0xff8844 : 0xffd23f);
    this.fist.set(fx, this.gy + 1.2, APRON_Z, this.punchT > 0 ? 0.32 : 0.22);
    this.fist.setColor(this.flashT > 0 ? (this.flashGood ? 0x3cdc5a : 0xff4444) : 0xffd23f);
    this.wallMat.emissiveIntensity = 1.0 + Math.sin(this.game.time * 1.7) * 0.12;
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, open: this.open(), hits: this.hits, whiffs: this.whiffs, advance: this.advance, shadowX: Math.round(this.shadowX * 100) / 100, stance: Math.round(this.stanceX * 100) / 100, timeLeft: Math.max(0, Math.round(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.stanceRing.remove();
    this.fist.remove();
    this.shadowMat.dispose();
    this.wallMat.dispose();
    this.hud?.remove();
    delete (this.game as any).shadowBoxing;
  }
}
