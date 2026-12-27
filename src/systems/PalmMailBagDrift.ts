import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 316, CZ = -384;
const NEAR = 300;
const AUTO_EVERY = 360;
const NEED = 6;
const PLANE_Y = 16, PLANE_SPEED = 15;
const BOX = { x0: 305, x1: 318.5, z0: -396, z1: -372 };

const _m = new THREE.Matrix4();

function coloredBox(w: number, h: number, d: number, x: number, y: number, z: number, rx: number, ry: number, rz: number, color: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  const n = g.attributes.position.count;
  const c = new Float32Array(n * 3);
  const r = ((color >> 16) & 255) / 255, gr = ((color >> 8) & 255) / 255, b = (color & 255) / 255;
  for (let i = 0; i < n; i++) { c[i * 3] = r; c[i * 3 + 1] = gr; c[i * 3 + 2] = b; }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  if (rx || ry || rz) g.applyMatrix4(_m.makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
  g.translate(x, y, z);
  return g;
}

export class PalmMailBagDrift implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private plane = new THREE.Group();
  private bagMesh: THREE.Mesh | null = null;
  private bagMat!: THREE.MeshStandardMaterial;
  private ped: CharacterModel | null = null;
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private state: 'idle' | 'live' = 'idle';
  private timeLeft = 0;
  private untilAuto = 25;
  private grabbed = 0;
  private drops = 0;
  private nextDrop = 0;
  private flying = false;
  private planeX = 270;
  private droppedThisPass = false;
  private bagState: 'none' | 'falling' | 'drifting' | 'still' = 'none';
  private bx = CX;
  private bz = CZ;
  private by = PLANE_Y;
  private bvx = 0;
  private bvz = 0;
  private bvy = 0;
  private driftAcc = 0;
  private windX = 1.8;
  private windZ = 0.9;
  private t = 0;
  private disposed = false;
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 8, job: true };

  constructor(private game: Game) {
    (game as any).palmMailBagDrift = this;
    this.group.name = 'palm-mail-bag-drift';
    game.gfx.scene.add(this.group);
    props.add(this.group, 'sign', { x: CX, z: CZ - 3.5, rotY: Math.PI / 2, text: 'MAIL', color: 0xffd23f });
    this.buildPlane();
    this.buildBag();
    this.buildPed();
    if (this.ped) this.ped.object.visible = false;
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildPlane() {
    const parts: THREE.BufferGeometry[] = [
      coloredBox(5.5, 0.7, 0.7, 0, 0, 0, 0, 0, 0, 0xd8dde2),
      coloredBox(1.2, 0.5, 0.6, 2.6, 0.15, 0, 0, 0, 0, 0x2f8f5b),
      coloredBox(0.25, 0.9, 0.12, -3.1, 0.55, 0, 0, 0, 0, 0xd8322a),
      coloredBox(1.1, 0.12, 1.5, -3.0, 0.35, 0, 0, 0, 0, 0xd8322a),
      coloredBox(6.5, 0.14, 0.9, -0.3, 0.45, 0, 0, 0, 0, 0x35b6e0),
      coloredBox(0.9, 0.5, 0.5, -1.6, 0.1, 0, 0, 0, 0, 0x111111),
      coloredBox(1.5, 0.5, 0.12, 3.15, 0, 0, 0, 0, Math.PI / 2, 0x111111),
      coloredBox(0.5, 0.18, 0.18, -0.2, -0.45, 0.55, 0, 0, 0, 0x8a5a2a),
      coloredBox(0.5, 0.18, 0.18, -0.2, -0.45, -0.55, 0, 0, 0, 0x8a5a2a),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6 }));
    mesh.castShadow = false;
    this.plane.add(mesh);
    this.plane.position.set(this.planeX, PLANE_Y, CZ);
    this.plane.visible = false;
    this.group.add(this.plane);
  }

  private buildBag() {
    this.bagMat = mats.unique({ vertexColors: true, roughness: 0.85 });
    const body = new THREE.SphereGeometry(0.42, 10, 8).toNonIndexed();
    body.scale(1, 0.72, 0.8);
    const n = body.attributes.position.count;
    const c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { c[i * 3] = 0.55; c[i * 3 + 1] = 0.38; c[i * 3 + 2] = 0.16; }
    body.setAttribute('color', new THREE.BufferAttribute(c, 3));
    const strap = coloredBox(0.86, 0.08, 0.1, 0, 0.05, 0, 0, 0, 0, 0x2f5aa8);
    const tie = coloredBox(0.16, 0.2, 0.16, 0, -0.28, 0, 0, 0, 0, 0x111111);
    const geo = mergeGeometries([body, strap, tie], false);
    body.dispose(); strap.dispose(); tie.dispose();
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, this.bagMat);
    mesh.castShadow = false;
    mesh.visible = false;
    this.bagMesh = mesh;
    this.group.add(mesh);
  }

  private buildPed() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.4));
    m.object.position.set(314, 0, -386);
    m.object.rotation.y = Math.PI / 2;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.ped = m;
    this.group.add(m.object);
  }

  start() {
    if (this.disposed || this.state === 'live') return;
    this.state = 'live';
    this.timeLeft = 60 + Math.random() * 30;
    this.grabbed = 0;
    this.drops = 0;
    this.nextDrop = 1.5;
    this.untilAuto = AUTO_EVERY;
    this.clearBag();
    if (this.ped) this.ped.object.visible = true;
    this.ring.set(CX, 0.06, CZ, 1.5);
    this.game.hud.toast('MAIL PLANE INBOUND', 'Grab bags while they drift');
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-mail-bag-drift', text: 'Catch the drifting mail bags' });
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/whoosh_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 2, CZ) });
  }

  stop() { this.end(false); }

  private end(ok: boolean) {
    if (this.state === 'idle') return;
    this.state = 'idle';
    this.clearBag();
    this.flying = false;
    this.plane.visible = false;
    if (this.ped) this.ped.object.visible = false;
    this.ring.set(CX, 0.06, CZ, 1.5);
    this.ring.setColor(0xffd23f);
    this.untilAuto = AUTO_EVERY;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'mail bags caught' });
      this.game.hud.toast('ALL BAGS CAUGHT', `+${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'palm-mail-bag-drift' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'palm-mail-bag-drift' });
      this.game.hud.toast('MAIL RUN OVER', 'The plane leaves empty-handed');
    }
    this.setHud('');
  }

  busy() { return this.state === 'live'; }

  private clearBag() {
    this.bagState = 'none';
    if (this.bagMesh) this.bagMesh.visible = false;
  }

  private sampleWind() {
    const w = (this.game as any).weather?.wind;
    if (w && typeof w.x === 'number' && typeof w.z === 'number' && Math.hypot(w.x, w.z) > 0.3) {
      this.windX = w.x; this.windZ = w.z;
    } else {
      this.windX = 1.8 + Math.sin(this.t * 0.3) * 0.4; this.windZ = 0.9 + Math.cos(this.t * 0.23) * 0.3;
    }
    const sp = Math.hypot(this.windX, this.windZ);
    if (sp > 3.5) { this.windX *= 3.5 / sp; this.windZ *= 3.5 / sp; }
    if (sp < 1.4) { this.windX = this.windX / Math.max(sp, 0.01) * 1.4; this.windZ = this.windZ / Math.max(sp, 0.01) * 1.4; }
  }

  private dropBag() {
    this.drops++;
    this.bagState = 'falling';
    this.bx = this.planeX; this.by = PLANE_Y - 0.5; this.bz = CZ;
    this.bvx = PLANE_SPEED * 0.25 + this.windX * 0.5;
    this.bvz = this.windZ * 0.5;
    this.bvy = -6;
    if (this.bagMesh) { this.bagMesh.visible = true; this.bagMesh.position.set(this.bx, this.by, this.bz); }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(this.bx, 3, CZ) });
  }

  private grab() {
    if (this.state !== 'live' || this.bagState === 'none') return;
    if (this.bagState === 'drifting') {
      this.clearBag();
      this.grabbed++;
      this.game.hud.toast('BAG CAUGHT ON THE DRIFT', `${this.grabbed}/${NEED} bags`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: new THREE.Vector3(this.bx, 1, this.bz) });
      if (this.grabbed >= NEED) this.end(true);
    } else {
      this.timeLeft -= 10;
      this.game.hud.toast('STILL BAG', 'Grabbing a still bag costs 10 seconds');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(this.bx, 1, this.bz) });
      if (this.timeLeft <= 0) this.end(false);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    this.t += dt;
    if (this.state === 'idle') {
      this.untilAuto -= dt;
      if (this.untilAuto <= 0) {
        const h = this.game.gfx.timeOfDay;
        if (h >= 9 && h < 18) this.start(); else this.untilAuto = 60;
      }
    } else {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.end(false); return; }
      // next flight
      if (!this.flying && this.bagState === 'none' && this.drops < NEED + 3) {
        this.nextDrop -= dt;
        if (this.nextDrop <= 0) { this.flying = true; this.droppedThisPass = false; this.planeX = 268; this.plane.visible = true; }
      }
      if (this.flying) {
        this.planeX += PLANE_SPEED * dt;
        this.plane.position.set(this.planeX, PLANE_Y + Math.sin(this.t * 1.2) * 0.4, CZ);
        if (!this.droppedThisPass && this.planeX >= CX && this.drops < NEED + 3 && this.bagState === 'none') { this.droppedThisPass = true; this.sampleWind(); this.dropBag(); }
        if (this.planeX > 366) { this.flying = false; this.plane.visible = false; this.nextDrop = 9; }
      }
      if (this.bagState === 'falling' && this.bagMesh) {
        this.bvy -= 14 * dt;
        this.bx += this.bvx * dt; this.bz += this.bvz * dt; this.by += this.bvy * dt;
        if (this.by <= 0.35) {
          this.by = 0.35; this.bagState = 'drifting';
          this.bvx = this.windX * 1.2; this.bvz = this.windZ * 1.2;
          this.game.hud.toast('BAG DOWN', 'Chase where it drifts');
        }
        this.bagMesh.position.set(this.bx, this.by, this.bz);
        this.bagMesh.rotation.z = Math.min(0.6, -this.bvy * 0.03);
      } else if (this.bagState === 'drifting' || this.bagState === 'still') {
        this.driftAcc += dt;
        if (this.driftAcc >= 0.1) {
          this.driftAcc = 0;
          this.sampleWind();
          if (this.bagState === 'drifting') {
            this.bvx = this.bvx * 0.86 + this.windX * 1.2 * 0.14;
            this.bvz = this.bvz * 0.86 + this.windZ * 1.2 * 0.14;
            if (Math.hypot(this.bvx, this.bvz) < 0.4) { this.bagState = 'still'; this.bvx = 0; this.bvz = 0; }
          }
        }
        if (this.bagState === 'drifting') {
          this.bx += this.bvx * dt; this.bz += this.bvz * dt;
          if (this.bx < BOX.x0) { this.bx = BOX.x0; this.bvx = Math.abs(this.bvx) * 0.4; }
          if (this.bx > BOX.x1) { this.bx = BOX.x1; this.bvx = -Math.abs(this.bvx) * 0.4; }
          if (this.bz < BOX.z0) { this.bz = BOX.z0; this.bvz = Math.abs(this.bvz) * 0.4; }
          if (this.bz > BOX.z1) { this.bz = BOX.z1; this.bvz = -Math.abs(this.bvz) * 0.4; }
          if (this.bagMesh) { this.bagMesh.position.set(this.bx, 0.35 + Math.abs(Math.sin(this.t * 6)) * 0.05, this.bz); this.bagMesh.rotation.z = Math.sin(this.t * 5) * 0.12; }
        }
      }
    }
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const dist2 = dx * dx + dz * dz;
    this.group.visible = dist2 < 400 * 400;
    if (dist2 > NEAR * NEAR) { this.setHud(''); return; }
    if (this.state === 'live') {
      this.blip.x = this.bagState === 'none' ? CX : this.bx;
      this.blip.z = this.bagState === 'none' ? CZ : this.bz;
      this.game.frameBlips.push(this.blip);
      this.ring.setColor(this.bagState === 'drifting' ? 0x3cdc5a : 0xffd23f);
      if (this.bagMesh && this.bagState !== 'none') this.ring.set(this.bx, 0.06, this.bz, 1.5);
    }
    if (this.ped && this.ped.object.visible && dist2 < 14400) this.ped.update(dt);
    const p = this.game.player.position;
    const nearPlayer = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 625;
    if (this.state === 'idle' && nearPlayer) {
      (this.game as any).interact?.offer({ id: 'palm-mail-join', x: CX, y: 1, z: CZ, r: 7, priority: 3, hold: 1, label: 'Mail plane coming - join the catch', act: () => this.start() });
    }
    if (this.state === 'live' && this.bagState !== 'none' && !this.game.player.vehicle && !this.game.dead && (p.x - this.bx) ** 2 + (p.z - this.bz) ** 2 < 16) {
      (this.game as any).interact?.offer({
        id: 'palm-mail-grab', x: this.bx, y: 1, z: this.bz, r: 4, priority: 5, hold: 1,
        label: this.bagState === 'drifting' ? `Grab drifting bag ${this.grabbed + 1}/${NEED}` : `Bag is still - grab costs 10 s (${this.grabbed}/${NEED})`,
        act: () => this.grab(),
      });
    }
    this.setHud(this.state === 'live' && nearPlayer
      ? `${this.bagState === 'drifting' ? 'DRIFTING!' : this.bagState === 'falling' ? 'BAG FALLING' : 'PLANE INBOUND'} ${this.grabbed}/${NEED} - ${Math.ceil(Math.max(0, this.timeLeft))}s left`
      : '');
  }

  debug() {
    return { active: this.state === 'live', visible: this.group.visible, state: this.state, grabbed: this.grabbed, drops: this.drops, bag: this.bagState, flying: this.flying, bagX: Math.round(this.bx), bagZ: Math.round(this.bz), timeLeft: Math.ceil(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle'; // no fail toast on teardown: just hide the live-only plane, bag and ped
    this.plane.visible = false;
    if (this.ped) this.ped.object.visible = false;
    this.setHud('');
    this.ring.remove();
    this.hud?.remove();
    this.clearBag();
    this.plane.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    if (this.bagMesh) this.bagMesh.geometry.dispose();
    this.bagMat.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).palmMailBagDrift;
  }
}
