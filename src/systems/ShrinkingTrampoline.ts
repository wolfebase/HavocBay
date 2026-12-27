import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { terrainHeight } from '../world/Layout';
import { keyHint } from '../ui/KeyHint';

const CX = 533;
const CZ = -790;
const NEAR = 300;
const RUN_TIME = 240;
const OPEN_H = 10;
const CLOSE_H = 18;
const MAX_R = 2.6;
const MIN_R = 0.55;
const SHRINK = 0.38;
const FRAME_R = 3.1;
const JUMP_VY = 8.6;
const AIM_SPEED = 2.4;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

interface Jumper { m: CharacterModel; x: number; z: number; y: number; hopT: number; nextHop: number }

export class ShrinkingTrampoline implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private gy = 8.4;
  private matMesh: THREE.Mesh | null = null;
  private matMat: THREE.MeshStandardMaterial | null = null;
  private edgeRing!: InstHandle;
  private centreDisc!: InstHandle;
  private aimDisc!: InstHandle;
  private startRing!: InstHandle;
  private rings!: InstBatch;
  private jumpers: Jumper[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ff7a3c', size: 9 };
  private active = false;
  private timeLeft = 0;
  private radius = MAX_R;
  private shownRadius = MAX_R;
  private hits = 0;
  private misses = 0;
  private bonusPaid = false;
  private aim = 0;
  private launched = false;
  private prevGrounded = true;
  private padCool = 0;
  private ringStage = -1;

  constructor(private game: Game) {
    (game as any).shrinkingTrampoline = this;
    this.group.name = 'shrinking-trampoline';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    try { const h = terrainHeight(CX, CZ); if (Number.isFinite(h)) this.gy = h; } catch { /* keep 8.4 fallback */ }
    this.build();
    this.makeJumpers();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffc4a3;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    const gy = this.gy;
    props.add(this.group, 'stall', { x: CX - 9.5, z: CZ + 3.5, rotY: 0.55, text: 'SHRINK PAD\nBOUNCE', color: 0xff7a3c });
    props.add(this.group, 'lamp', { x: CX + 7, z: CZ - 6 });
    props.add(this.group, 'floodlight', { x: CX - 7, z: CZ - 7.5, rotY: 2.4, color: 0xffd23f });

    const parts: THREE.BufferGeometry[] = [];
    const rim = new THREE.TorusGeometry(FRAME_R, 0.13, 8, 28).rotateX(Math.PI / 2).toNonIndexed(); rim.translate(0, 0.5, 0); parts.push(tint(rim, 0x39424a));
    const inner = new THREE.TorusGeometry(1.15, 0.06, 6, 20).rotateX(Math.PI / 2).toNonIndexed(); inner.translate(0, 0.28, 0); parts.push(tint(inner, 0xff7a3c));
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const leg = new THREE.CylinderGeometry(0.09, 0.11, 0.55, 8).toNonIndexed();
      leg.translate(Math.cos(a) * FRAME_R, 0.27, Math.sin(a) * FRAME_R);
      parts.push(tint(leg, 0x8a8f96));
      const foot = new THREE.BoxGeometry(0.3, 0.08, 0.3).toNonIndexed();
      foot.translate(Math.cos(a) * FRAME_R, 0.04, Math.sin(a) * FRAME_R);
      parts.push(tint(foot, 0x23262b));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const frame = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.4 }));
      frame.position.set(CX, gy, CZ);
      frame.castShadow = false; frame.receiveShadow = true;
      frame.matrixAutoUpdate = false; frame.updateMatrix();
      this.group.add(frame);
    }

    this.matMat = mats.unique({ color: 0xff7a3c, roughness: 0.55 });
    this.matMesh = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 0.16, 36), this.matMat);
    this.matMesh.position.set(CX, gy + 0.55, CZ);
    this.matMesh.scale.set(MAX_R, 1, MAX_R);
    this.matMesh.castShadow = false; this.matMesh.receiveShadow = true;
    this.group.add(this.matMesh);

    this.edgeRing = inst.add('ring', { x: CX, y: gy + 0.68, z: CZ, scale: MAX_R, color: 0xffd23f, owner: this.group });
    this.centreDisc = inst.add('disc', { x: CX, y: gy + 0.66, z: CZ, scale: 0.55, color: 0xffd23f, owner: this.group });
    this.aimDisc = inst.add('disc', { x: CX, y: gy + 0.1, z: CZ, scale: 0.8, color: 0x3cdc5a, owner: this.group, visible: false });
    this.startRing = inst.add('ring', { x: CX - 9.5, y: gy + 0.08, z: CZ + 3.5, scale: 2.4, color: 0xff7a3c, owner: this.group });

    this.rings = inst.batch('ring', 4, { owner: this.group });
    const stageR = [MAX_R, 1.9, 1.2, MIN_R];
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(CX, gy + 0.62, CZ).scale(_s(stageR[i]));
      this.rings.setMatrixAt(i, _m);
    }
    this.paintStages();
  }

  private makeJumpers() {
    const spots: [number, number][] = [[CX - 4.6, CZ - 4.2], [CX + 4.6, CZ - 4.2], [CX - 4.6, CZ + 4.6], [CX + 4.6, CZ + 4.6]];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.17));
      m.object.position.set(spots[i][0], this.gy, spots[i][1]);
      m.object.rotation.y = Math.atan2(CX - spots[i][0], CZ - spots[i][1]);
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.jumpers.push({ m, x: spots[i][0], z: spots[i][1], y: this.gy, hopT: 0, nextHop: 1.5 + i * 1.1 });
    }
  }

  private paintStages() {
    const stage = this.radius > 2.2 ? 0 : this.radius > 1.55 ? 1 : this.radius > 0.85 ? 2 : 3;
    if (stage === this.ringStage) return;
    this.ringStage = stage;
    for (let i = 0; i < 4; i++) this.rings.setColorAt(i, _c.setHex(i === stage ? 0xffd23f : i < stage ? 0x3cdc5a : 0x2f8f8f));
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  start(chargeIt = false) {
    if (this.active || this.disposed || this.game.dead || this.game.player.vehicle) return;
    if (!this.open()) { this.game.hud.toast('SHRINK PAD CLOSED', `Runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (chargeIt && !charge(this.game, PAY.petty, 'shrink pad entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.active = true; this.timeLeft = RUN_TIME;
    this.radius = MAX_R; this.shownRadius = MAX_R;
    this.hits = 0; this.misses = 0; this.bonusPaid = false;
    this.launched = false; this.padCool = 0; this.prevGrounded = this.game.player.grounded;
    this.game.bus.emit('mission', { kind: 'start', id: 'shrinking-trampoline', text: 'Land in the shrinking centre' });
    this.game.hud.toast('SHRINK PAD', `Land centre 4 times - ${keyHint('E', true)} to bounce`);
  }

  stop() { if (this.active) this.finish(false); }

  busy(): boolean { return this.active; }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false; this.launched = false;
    this.aimDisc.setVisible(false);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'shrinking-trampoline' });
    this.game.hud.toast(ok ? 'PAD SHRUNK TO NOTHING' : 'RUN OVER', `${this.hits} landings, ${this.misses} misses`);
    this.setHud('');
  }

  private jump() {
    if (!this.active || this.disposed || this.game.dead) return;
    const p = this.game.player;
    if (!p.grounded || p.vehicle) return;
    const dx = p.position.x - CX, dz = p.position.z - CZ;
    if (dx * dx + dz * dz > (MAX_R + 0.6) * (MAX_R + 0.6)) return;
    p.velocity.y = JUMP_VY;
    p.velocity.x = Math.sin(this.aim) * AIM_SPEED;
    p.velocity.z = Math.cos(this.aim) * AIM_SPEED;
    p.grounded = false;
    this.launched = true; this.padCool = 0.4;
    this.audio(0.55);
  }

  private judgeLanding() {
    const p = this.game.player;
    const dist = Math.hypot(p.position.x - CX, p.position.z - CZ);
    this.launched = false;
    if (dist <= this.radius) {
      this.hits++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'shrink pad centre' });
      this.game.hud.toast('CENTRE LANDING', `+${PAY.petty} dollars - pad shrinks`);
      this.radius = Math.max(MIN_R, this.radius - SHRINK);
      p.velocity.y = JUMP_VY;
      p.velocity.x *= 0.35; p.velocity.z *= 0.35;
      p.grounded = false;
      this.launched = true; this.padCool = 0.4;
      this.paintStages();
      this.audio(0.65);
      if (this.hits >= 4 && !this.bonusPaid) {
        this.bonusPaid = true;
        if (this.misses === 0) {
          this.game.bus.emit('cash', { amount: PAY.score, reason: 'perfect shrink' });
          this.game.hud.toast('PERFECT SHRINK', `No misses - +${PAY.score} dollars`);
        } else {
          this.game.bus.emit('cash', { amount: PAY.job, reason: 'shrink pad four landings' });
          this.game.hud.toast('FOUR LANDINGS', `+${PAY.job} dollars`);
        }
      }
    } else {
      this.misses++;
      const took = takeUpTo(this.game, PAY.petty, 'shrink pad miss');
      this.radius = MAX_R;
      this.paintStages();
      this.game.hud.toast('OFF THE PAD', took > 0 ? `-${took} dollars - pad resets` : 'Pad resets');
      this.audio(0.35);
    }
  }

  private audio(volume: number) {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume, position: this.game.player.position }); } catch { /* optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player;
    const onFoot = !p.vehicle && !this.game.dead;

    if (this.padCool > 0) this.padCool -= d;

    if (Math.abs(this.shownRadius - this.radius) > 0.004) {
      this.shownRadius += (this.radius - this.shownRadius) * Math.min(1, d * 6);
      if (this.matMesh) this.matMesh.scale.set(this.shownRadius, 1, this.shownRadius);
      this.edgeRing.set(CX, this.gy + 0.68, CZ, this.shownRadius);
    }

    if (dx * dx + dz * dz < 120 * 120) {
      for (const j of this.jumpers) {
        if (j.hopT > 0) {
          j.hopT -= d;
          j.m.object.position.y = j.y + Math.max(0, Math.sin((1 - Math.max(0, j.hopT) / 0.6) * Math.PI)) * 0.9;
          if (j.hopT <= 0) { j.m.object.position.y = j.y; j.m.play('idle', 0); }
        } else {
          j.nextHop -= d;
          if (j.nextHop <= 0) { j.nextHop = 2.5 + Math.random() * 3; j.hopT = 0.6; j.m.play('jump', 0.05); }
        }
        j.m.update(d);
      }
    }

    if (!this.active) {
      if (onFoot && this.open() && (p.position.x - (CX - 9.5)) ** 2 + (p.position.z - (CZ + 3.5)) ** 2 < 30) {
        (this.game as any).interact?.offer({
          id: 'shrinking-trampoline-start', x: CX - 9.5, y: this.gy + 1, z: CZ + 3.5, r: 5, priority: 3,
          label: `Bounce the shrink pad - ${PAY.petty} dollars, 4 minutes`,
          act: () => this.start(true),
        });
      }
      const nearStall = onFoot && (p.position.x - (CX - 9.5)) ** 2 + (p.position.z - (CZ + 3.5)) ** 2 < 64;
      this.setHud(nearStall ? (this.open() ? 'SHRINK PAD - entry 40 dollars, land in the centre' : `SHRINK PAD - opens ${OPEN_H}:00`) : '');
      return;
    }

    if (!onFoot) { this.finish(false); return; }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.finish(false); return; }

    const distPad = Math.hypot(p.position.x - CX, p.position.z - CZ);
    if (p.grounded && distPad < FRAME_R + 1) {
      this.aim += this.game.input.axis('KeyA', 'KeyD') * 2.6 * d;
      this.aimDisc.setVisible(true);
      this.aimDisc.set(p.position.x + Math.sin(this.aim) * 1.7, this.gy + 0.1, p.position.z + Math.cos(this.aim) * 1.7, 0.8);
      if (distPad <= MAX_R + 0.6) {
        (this.game as any).interact?.offer({
          id: 'shrinking-trampoline-jump', x: CX, y: this.gy + 1, z: CZ, r: 3.5, priority: 5, hold: 0.5,
          label: 'Hold to bounce',
          act: () => this.jump(),
        });
      }
    } else this.aimDisc.setVisible(false);

    if (this.launched && p.grounded && !this.prevGrounded && this.padCool <= 0) this.judgeLanding();
    this.prevGrounded = p.grounded;

    this.game.frameBlips.push(this.blip);
    const left = Math.max(0, Math.ceil(this.timeLeft));
    this.setHud(`SHRINK ${this.hits} landings - pad ${this.radius.toFixed(1)}m - ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, radius: +this.radius.toFixed(2), hits: this.hits, misses: this.misses, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), gy: +this.gy.toFixed(2) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.rings?.dispose();
    this.edgeRing?.remove();
    this.centreDisc?.remove();
    this.aimDisc?.remove();
    this.startRing?.remove();
    this.jumpers.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.matMat?.dispose();
    this.hud?.remove();
    delete (this.game as any).shrinkingTrampoline;
  }
}

function _s(r: number): THREE.Vector3 { return new THREE.Vector3(r, r, r); }
