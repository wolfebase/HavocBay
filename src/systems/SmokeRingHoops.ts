import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 830, CZ = 66;
const NEAR = 300;
const OPEN_H = 10, CLOSE_H = 20;
const RUN_S = 240;
const MAX_MISSES = 10;
const PIPE_Y = 1.7;

interface Hoop { x: number; y: number; z: number; r: number; dist: number; }

const HOOPS: Hoop[] = [
  { x: CX + 8, y: 1.6, z: CZ + 0.0, r: 1.0, dist: 8 },
  { x: CX + 11, y: 1.8, z: CZ + 1.2, r: 0.95, dist: 11 },
  { x: CX + 14, y: 1.7, z: CZ - 1.0, r: 0.9, dist: 14 },
  { x: CX + 17, y: 1.9, z: CZ + 1.4, r: 0.85, dist: 17 },
  { x: CX + 20, y: 1.8, z: CZ - 0.8, r: 0.8, dist: 20 },
];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const _up = new THREE.Vector3(0, 1, 0);

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class SmokeRingHoops implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private disposed = false;
  private hoops!: InstBatch;
  private startRing!: InstHandle;
  private aimOrb!: InstHandle;
  private ringMat = mats.uniqueBasic({ color: 0xdfe9ec, transparent: true, opacity: 0.85, depthWrite: false });
  private ringMesh: THREE.Mesh;
  private judges: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private barWrap: HTMLDivElement | null = null;
  private barFill: HTMLDivElement | null = null;
  private lastHud = '';
  private lastBar = -1;

  private running = false;
  private timeLeft = 0;
  private nextHoop = 0;
  private misses = 0;
  private aim = 0;
  private charging = false;
  private power = 0;

  private ringActive = false;
  private rx = 0; private ry = PIPE_Y; private rz = 0;
  private rvx = 0; private rvz = 0;
  private rAge = 0; private rRadius = 0.4;
  private rDirX = 1; private rDirZ = 0;
  private rPrevS = 0; private rScored = false; private rCounted = false;

  constructor(private game: Game) {
    (game as any).smokeRingHoops = this;
    this.group.name = 'smoke-ring-hoops';
    game.gfx.scene.add(this.group);
    this.buildPipe();
    this.buildHoops();
    props.add(this.group, 'stall', { x: CX - 4, z: CZ + 5, rotY: 0.3, text: 'SMOKE RINGS', color: 0x2fd8ff });
    props.add(this.group, 'lamp', { x: CX - 3, z: CZ - 4, color: 0x24332f });
    props.add(this.group, 'floodlight', { x: CX + 6, z: CZ - 5, color: 0xf0b01c });
    props.add(this.group, 'crates', { x: CX + 2, z: CZ + 4.5, rotY: 0.15 });
    this.buildJudges();
    this.ringMesh = new THREE.Mesh(new THREE.TorusGeometry(1, 0.07, 8, 32), this.ringMat);
    this.ringMesh.visible = false;
    this.ringMesh.castShadow = false;
    this.group.add(this.ringMesh);
    this.startRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.aimOrb = inst.add('orb', { x: CX + 1.6, y: PIPE_Y, z: CZ, scale: 0.18, color: 0x39e6ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.barWrap = document.createElement('div');
    this.barWrap.style.cssText = 'width:180px;height:10px;margin:4px auto 0;border:1px solid #39e6ff;border-radius:5px;overflow:hidden;display:none;pointer-events:none';
    this.barFill = document.createElement('div');
    this.barFill.style.cssText = 'height:100%;width:0%;background:#39e6ff';
    this.barWrap.appendChild(this.barFill);
    game.hud.region('bc').appendChild(this.barWrap);
    this.refreshHoopColors();
  }

  private buildPipe() {
    const parts: THREE.BufferGeometry[] = [];
    const legL = coloured(new THREE.BoxGeometry(0.18, 1.7, 0.18), 0x39424a); legL.translate(CX - 0.5, 0.85, CZ - 0.4); parts.push(legL);
    const legR = coloured(new THREE.BoxGeometry(0.18, 1.7, 0.18), 0x39424a); legR.translate(CX - 0.5, 0.85, CZ + 0.4); parts.push(legR);
    const cross = coloured(new THREE.BoxGeometry(0.9, 0.14, 1.0), 0x22282e); cross.translate(CX - 0.5, 1.62, CZ); parts.push(cross);
    const barrel = coloured(new THREE.CylinderGeometry(0.24, 0.24, 2.2, 14), 0xb03030); barrel.rotateZ(Math.PI / 2); barrel.translate(CX + 0.6, PIPE_Y, CZ); parts.push(barrel);
    const tip = coloured(new THREE.CylinderGeometry(0.13, 0.2, 0.5, 12), 0x8a8f96); tip.rotateZ(Math.PI / 2); tip.translate(CX + 1.9, PIPE_Y, CZ); parts.push(tip);
    const tank = coloured(new THREE.CylinderGeometry(0.55, 0.55, 1.1, 14), 0x2f6fc0); tank.translate(CX - 1.1, 0.55, CZ); parts.push(tank);
    const gauge = coloured(new THREE.BoxGeometry(0.34, 0.24, 0.08), 0x39e6ff); gauge.translate(CX + 0.2, PIPE_Y + 0.32, CZ + 0.24); parts.push(gauge);
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.45 }));
    mesh.castShadow = true; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildHoops() {
    this.hoops = inst.batch('hoop', HOOPS.length, { owner: this.group });
    for (let i = 0; i < HOOPS.length; i++) {
      const h = HOOPS[i];
      _q.setFromAxisAngle(_up, Math.PI / 2);
      _m.compose(_p.set(h.x, h.y, h.z), _q, _s.set(h.r, h.r, h.r));
      this.hoops.setMatrixAt(i, _m);
    }
  }

  private buildJudges() {
    const spots: Array<[number, number, number]> = [[CX - 2.5, CZ - 3, 0.6], [CX + 5, CZ + 3.2, -0.5], [CX + 12, CZ - 3.2, 0.4], [CX + 19, CZ + 3, -0.7]];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.1));
      m.object.position.set(spots[i][0], 0, spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.judges.push(m);
      this.group.add(m.object);
    }
  }

  private refreshHoopColors() {
    for (let i = 0; i < HOOPS.length; i++) {
      const col = !this.running ? 0x39e6ff : i < this.nextHoop ? 0x3cdc5a : i === this.nextHoop ? 0xffd23f : 0x5a7a8a;
      this.hoops.setColorAt(i, _c.setHex(col));
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private setBar(frac: number) {
    const pct = Math.round(frac * 100);
    if (!this.barWrap || !this.barFill) return;
    if (pct !== this.lastBar) { this.lastBar = pct; this.barFill.style.width = `${pct}%`; }
    this.barWrap.style.display = this.charging ? '' : 'none';
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private nearPipe(r: number): boolean {
    const p = this.game.player.position;
    return (p.x - CX) ** 2 + (p.z - CZ) ** 2 < r * r;
  }

  private start() {
    if (this.running || !this.isOpen()) return;
    if (!charge(this.game, PAY.petty, 'smoke ring hoops entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.running = true; this.timeLeft = RUN_S; this.nextHoop = 0; this.misses = 0;
    this.aim = 0; this.charging = false; this.power = 0;
    this.ringActive = false; this.ringMesh.visible = false;
    this.refreshHoopColors();
    this.game.hud.toast('SMOKE RINGS', `Thread all 5 hoops - ${RUN_S / 60} minutes`);
  }

  stop() { this.endRun(false); }

  private endRun(won: boolean) {
    if (!this.running && !won) { this.setHud(''); this.setBar(-1); this.charging = false; return; }
    this.running = false; this.charging = false; this.power = 0;
    this.ringActive = false; this.ringMesh.visible = false;
    this.refreshHoopColors();
    this.setHud(''); this.setBar(-1);
    if (won) this.game.bus.emit('mission', { kind: 'pass', id: 'smoke-ring-hoops' });
  }

  private releaseRing() {
    const power = this.power;
    this.ringActive = true;
    this.rDirX = Math.cos(this.aim); this.rDirZ = Math.sin(this.aim);
    this.rx = CX + 2.15; this.ry = PIPE_Y; this.rz = CZ;
    const speed = 3.5 + power * 6.5;
    this.rvx = this.rDirX * speed; this.rvz = this.rDirZ * speed;
    this.rAge = 0; this.rRadius = 0.35 + power * 0.9;
    this.rPrevS = 0; this.rScored = false; this.rCounted = false;
    this.ringMesh.visible = true;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.35, position: new THREE.Vector3(CX, PIPE_Y, CZ) });
  }

  private countMiss() {
    if (this.rCounted) return;
    this.rCounted = true;
    this.misses++;
    if (this.misses >= MAX_MISSES) {
      this.game.hud.toast('TOO MANY MISSES', '10 rings gone without a score');
      this.endRun(false);
    }
  }

  private stepRing(dt: number) {
    if (!this.ringActive) return;
    this.rAge += dt;
    this.rx += this.rvx * dt; this.rz += this.rvz * dt;
    // light breeze: slight sideways drift and a gentle sag
    this.rz += Math.sin(this.game.time * 0.7 + this.rAge) * 0.25 * dt;
    this.ry -= 0.12 * dt;
    const grow = 0.12 + this.power * 0.45;
    if (this.power > 0.85 && this.rAge > 0.6) this.rRadius -= 0.5 * dt; // too hard: collapses
    else this.rRadius += grow * dt;
    const s = (this.rx - CX) * this.rDirX + (this.rz - CZ) * this.rDirZ;
    if (!this.rScored && this.nextHoop < HOOPS.length) {
      const h = HOOPS[this.nextHoop];
      if (this.rPrevS < h.dist && s >= h.dist) {
        const lat = (this.rx - h.x) * -this.rDirZ + (this.rz - h.z) * this.rDirX;
        const ok = Math.abs(lat) < h.r * 0.8 && Math.abs(this.ry - h.y) < h.r * 0.8 && this.rRadius < h.r + 0.35;
        if (ok) {
          this.rScored = true;
          const perfect = Math.abs(this.rRadius * 2 - h.r * 2) < 0.3;
          const pay = perfect ? PAY.petty * 2 : PAY.petty;
          this.misses = 0;
          this.game.bus.emit('cash', { amount: pay, reason: 'smoke ring hoop' + (perfect ? ' perfect' : '') });
          this.game.hud.toast(perfect ? 'PERFECT RING' : 'THROUGH THE HOOP', `+${pay} dollars`);
          this.nextHoop++;
          this.refreshHoopColors();
          if (this.nextHoop >= HOOPS.length) {
            this.game.bus.emit('cash', { amount: PAY.job, reason: 'smoke ring all five' });
            this.game.hud.toast('ALL FIVE HOOPS', `+${PAY.job} dollars bonus`);
            this.endRun(true);
            return;
          }
        } else this.countMiss();
      }
    }
    this.rPrevS = s;
    const dead = this.rAge > 3.2 || this.rRadius < 0.15 || this.rRadius > 2.2 || this.ry < 0.25;
    if (dead) {
      this.ringActive = false; this.ringMesh.visible = false;
      if (!this.rScored) this.countMiss();
      return;
    }
    this.ringMesh.position.set(this.rx, this.ry, this.rz);
    this.ringMesh.rotation.y = Math.atan2(this.rvx, this.rvz);
    const fade = this.rAge > 2 ? Math.max(0.15, 1 - (this.rAge - 2) / 1.2) : 0.85;
    this.ringMat.opacity = fade;
    const sc = Math.max(0.05, this.rRadius);
    this.ringMesh.scale.set(sc, sc, sc);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!this.running && onFoot && this.nearPipe(4.5)) {
      if (this.isOpen()) {
        (this.game as any).interact?.offer({
          id: 'smoke-ring-hoops-start', x: CX, y: 1, z: CZ, r: 4.5, priority: 4,
          label: `Blow smoke rings - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'smoke-ring-hoops-closed', x: CX, y: 1, z: CZ, r: 4.5, priority: 2,
          label: 'Smoke Hoops open 10:00-20:00', act: () => {},
        });
      }
    }
    if (!this.running) { this.setHud(''); this.setBar(-1); return; }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.game.hud.toast('TIME UP', `${this.nextHoop} of 5 hoops threaded`); this.endRun(false); return; }
    // aim + blow, only at the pipe on foot
    if (onFoot && this.nearPipe(4.5)) {
      (this.game as any).interact?.offer({
        id: 'smoke-ring-hoops-blow', x: CX, y: 1, z: CZ, r: 4.5, priority: 5, hold: 999,
        label: 'Hold to blow - A/D aim', act: () => {},
      });
      this.aim = THREE.MathUtils.clamp(this.aim + this.game.input.axis('KeyA', 'KeyD') * 1.2 * d, -0.45, 0.45);
      const holding = this.game.input.down('KeyE');
      if (holding && !this.charging) { this.charging = true; this.power = 0; }
      if (this.charging) {
        if (holding) this.power = Math.min(1, this.power + d / 1.1);
        else { this.charging = false; this.releaseRing(); }
      }
    } else if (this.charging) { this.charging = false; this.power = 0; }
    this.setBar(this.power);
    // aim guide orb
    this.aimOrb.set(CX + 2.15 + Math.cos(this.aim) * 1.4, PIPE_Y, CZ + Math.sin(this.aim) * 1.4, 0.18);
    this.stepRing(d);
    const hint = this.charging ? `BLOWING ${Math.round(this.power * 100)}% - release to let go` : 'Hold E to blow - A/D to aim';
    this.setHud(`SMOKE ${this.nextHoop}/5 - ${Math.ceil(this.timeLeft)}s - misses ${this.misses}/10 - ${hint}`);
    if (dx * dx + dz * dz < 120 * 120) for (const j of this.judges) j.update(d);
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, nextHoop: this.nextHoop, misses: this.misses, timeLeft: Math.ceil(this.timeLeft), ring: this.ringActive, open: this.isOpen() };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.ringMesh.geometry.dispose();
    this.ringMat.dispose();
    this.hoops?.dispose();
    this.startRing?.remove();
    this.aimOrb?.remove();
    this.hud?.remove();
    this.barWrap?.remove();
    delete (this.game as any).smokeRingHoops;
  }
}
