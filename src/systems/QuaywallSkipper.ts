import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -629, CZ = 140;
const NEAR = 300;
const RUN_S = 180;
const BUOYS: [number, number][] = [
  [-638, 132], [-646, 137], [-654, 131], [-652, 149], [-644, 152], [-636, 148],
];

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  _c.setHex(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

export class QuaywallSkipper implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private restRing!: ReturnType<typeof inst.add>;
  private dinghy: THREE.Mesh | null = null;
  private rope: THREE.Line | null = null;
  private ropeGeo: THREE.BufferGeometry | null = null;
  private batch!: InstBatch;
  private watcher: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private pendingChoice = false;
  private method: 'rope' | 'swim' | '' = '';
  private savedMethod: 'rope' | 'swim' = 'swim';
  private left = 0;
  private collected: boolean[] = new Array(6).fill(false);
  private penalized: number[] = new Array(6).fill(-99);
  private got = 0;
  private checkAcc = 0;
  private dx = -638;
  private dz = 132;
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8ff', size: 9, job: true };

  constructor(private game: Game) {
    (game as any).quaywallSkipper = this;
    this.group.name = 'quaywall-skipper';
    this.liveGroup.name = 'quaywall-skipper-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    this.game.gfx.scene.add(this.group);
    try {
      const s = localStorage.getItem('havocbay-quaywall-skipper-method');
      if (s === 'rope' || s === 'swim') this.savedMethod = s;
    } catch { /* first run */ }
    this.buildQuay();
    props.add(this.group, 'neon', { x: CX, y: 3.2, z: CZ, rotY: -Math.PI / 2, text: 'SKIPPER', color: 0x2fd8ff });
    this.restRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.6, color: 0x2fd8ff, owner: this.group });
    props.add(this.liveGroup, 'lamp', { x: CX + 8, z: CZ - 7, color: 0xffb84d });
    props.add(this.liveGroup, 'floodlight', { x: CX + 8, z: CZ + 7, rotY: -Math.PI / 2, color: 0x2fd8ff });
    props.add(this.liveGroup, 'crates', { x: CX + 8, z: CZ - 8, rotY: 0.3, color: 0xb8862a });
    this.buildDinghy();
    this.buildRope();
    this.buildBuoys();
    this.buildWatcher();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#2fd8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.live) this.stop(false); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'quaywall-skipper', name: 'QUAY SKIP', glyph: 'Q', bg: '#0e5a66',
      rows: () => [
        { t: 'Quaywall Skip', s: this.live ? `${this.got}/6 buoys - ${Math.ceil(this.left)}s left` : `Entry ${PAY.petty} dollars, 6 buoys pays ${PAY.job}`, c: '#2fd8ff' },
        { t: 'Last skip', s: `by ${this.savedMethod} - rope raises heat, swim stays clean`, c: '#ffd98a' },
      ],
    });
  }

  private buildQuay() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      parts.push(tint(g, hex));
    };
    add(1.2, 1.3, 26, CX - 0.6, 0.65, CZ, 0x6b4a33); // quay wall, rust
    add(12, 0.3, 26, CX + 5.4, 0.15, CZ, 0x3d4a4c); // deck slab east (dry side)
    add(0.5, 1.1, 0.5, CX + 1.2, 1.0, CZ - 10, 0x2a7f8a); // teal bollard
    add(0.5, 1.1, 0.5, CX + 1.2, 1.0, CZ + 10, 0x2a7f8a);
    add(0.5, 1.1, 0.5, CX + 1.2, 1.0, CZ, 0xb8862a); // sodium cleat post
    add(1.6, 0.9, 1.2, CX + 6.5, 0.75, CZ - 6, 0x8a5a2e); // rusted crate stack base
    add(1.2, 0.8, 1.0, CX + 6.5, 1.6, CZ - 5.6, 0x2a7f8a);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.liveGroup.add(mesh);
  }

  private buildDinghy() {
    const parts: THREE.BufferGeometry[] = [];
    const hull = new THREE.BoxGeometry(4.6, 0.55, 1.5).toNonIndexed();
    hull.translate(0, 0.35, 0); parts.push(tint(hull, 0x2a7f8a));
    const bow = new THREE.ConeGeometry(0.75, 1.4, 4).toNonIndexed();
    bow.rotateZ(-Math.PI / 2); bow.rotateY(Math.PI / 4);
    bow.scale(1, 0.7, 1); bow.translate(2.7, 0.35, 0); parts.push(tint(bow, 0x1f626d));
    const stern = new THREE.BoxGeometry(0.5, 0.7, 1.4).toNonIndexed();
    stern.translate(-2.3, 0.5, 0); parts.push(tint(stern, 0xb8862a));
    const seat = new THREE.BoxGeometry(1.4, 0.18, 1.2).toNonIndexed();
    seat.translate(-0.4, 0.68, 0); parts.push(tint(seat, 0x6b4a33));
    const motor = new THREE.BoxGeometry(0.4, 0.8, 0.4).toNonIndexed();
    motor.translate(-2.7, 0.9, 0); parts.push(tint(motor, 0x33383c));
    const flag = new THREE.BoxGeometry(0.7, 0.5, 0.05).toNonIndexed();
    flag.translate(1.2, 1.25, 0); parts.push(tint(flag, 0xffd23f));
    const mast = new THREE.CylinderGeometry(0.04, 0.04, 1.1, 5).toNonIndexed();
    mast.translate(1.2, 0.85, 0); parts.push(tint(mast, 0x8a8f96));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.dinghy = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6 }));
    this.dinghy.castShadow = false;
    this.dinghy.position.set(this.dx, 0, this.dz);
    this.dinghy.rotation.y = -Math.PI / 2;
    this.liveGroup.add(this.dinghy);
  }

  private buildRope() {
    this.ropeGeo = new THREE.BufferGeometry();
    this.ropeGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    this.rope = new THREE.Line(this.ropeGeo, new THREE.LineBasicMaterial({ color: 0xffd23f }));
    this.rope.frustumCulled = false;
    this.rope.visible = false;
    this.liveGroup.add(this.rope);
  }

  private buildBuoys() {
    this.batch = inst.batch('ring', 6, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(1.8, 1.8, 1.8) });
    this.batch.visible = false;
    this.placeBuoys();
  }

  private placeBuoys() {
    for (let i = 0; i < 6; i++) {
      _m.makeTranslation(BUOYS[i][0], 0.1, BUOYS[i][1]);
      this.batch.setMatrixAt(i, _m);
      this.batch.setColorAt(i, _c.setHex(this.collected[i] ? 0x3cdc5a : 0x2fd8ff));
    }
  }

  private buildWatcher() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.35));
    m.object.position.set(CX + 2.5, 0, CZ - 2);
    m.object.rotation.y = -Math.PI / 2; // watching the water to the west
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.liveGroup.add(m.object);
    this.watcher = m;
  }

  private startOffer() {
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return;
    if ((p.x - (CX + 2.5)) ** 2 + (p.z - CZ) ** 2 > 30) return;
    (this.game as any).interact?.offer({
      id: 'quaywall-skipper-start', x: CX + 2.5, y: 1, z: CZ, r: 5, priority: 4,
      label: `Quaywall Skip - ${PAY.petty} dollars, 6 buoys pays ${PAY.job} dollars`,
      act: () => this.begin(),
    });
  }

  private begin() {
    if (this.live || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'quaywall skip')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to skip`);
      return;
    }
    this.method = '';
    this.pendingChoice = true;
    this.game.hud.toast('ROPE OR SWIM?', `Last time: ${this.savedMethod}. Rope is fast, swim is clean.`);
    this.game.bus.emit('mission', { kind: 'start', id: 'quaywall-skipper', text: 'Pick rope or swim' });
  }

  private choiceOffer() {
    if (this.live || !this.pendingChoice || this.game.dead) return;
    const p = this.game.player.position;
    if ((p.x - (CX + 2.5)) ** 2 + (p.z - CZ) ** 2 > 30) return;
    (this.game as any).interact?.offer({
      id: 'quaywall-skipper-rope', x: CX + 2.5, y: 1, z: CZ, r: 5, priority: 5,
      label: 'Take the rope - fast, +25 heat', act: () => this.choose('rope'),
    });
    (this.game as any).interact?.offer({
      id: 'quaywall-skipper-swim', x: CX + 2.5, y: 1, z: CZ - 3, r: 5, priority: 5,
      label: 'Swim out - slow, clean', act: () => this.choose('swim'),
    });
  }

  private choose(m: 'rope' | 'swim') {
    if (this.live || !this.pendingChoice) return;
    this.pendingChoice = false;
    this.method = m;
    this.savedMethod = m;
    try { localStorage.setItem('havocbay-quaywall-skipper-method', m); } catch { /* private mode */ }
    this.live = true;
    this.liveGroup.visible = true;
    this.left = RUN_S;
    this.got = 0;
    this.collected.fill(false);
    this.penalized.fill(-99);
    this.dx = -638; this.dz = 132;
    this.batch.visible = true;
    this.placeBuoys();
    if (m === 'rope') {
      this.game.wanted.addHeat(25);
      this.rope!.visible = true;
      this.game.hud.toast('ROPE TAUGHT', 'The whole quay saw that. +25 heat');
    } else {
      this.rope!.visible = false;
      this.game.hud.toast('IN THE WATER', 'Slow, but nobody saw a thing');
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.4, position: this.game.player.position });
  }

  private endRun(ok: boolean) {
    if (!this.live) return;
    this.live = false;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'quaywall skip' });
      this.game.hud.toast('SKIP BANKED!', `+${PAY.job} dollars - ${this.method} take, whole quay watching`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'quaywall-skipper' });
    } else {
      this.game.hud.toast('SKIP LOST', this.method ? 'Time ran out on the water' : 'The dinghy is gone');
      this.game.bus.emit('mission', { kind: 'fail', id: 'quaywall-skipper' });
    }
    this.cleanupRun();
  }

  stop(win = false) {
    if (this.live) this.endRun(win);
    else this.cleanupRun();
  }

  private cleanupRun() {
    this.liveGroup.visible = false;
    this.batch.visible = false;
    if (this.rope) this.rope.visible = false;
    this.dx = -638; this.dz = 132;
    if (this.dinghy) { this.dinghy.position.set(this.dx, 0, this.dz); this.dinghy.rotation.y = -Math.PI / 2; }
    this.method = '';
    this.pendingChoice = false;
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private checkBuoys() {
    const p = this.game.player.position;
    const r = this.method === 'rope' ? 5 : 3;
    for (let i = 0; i < 6; i++) {
      const dx = p.x - BUOYS[i][0], dz = p.z - BUOYS[i][1];
      if (dx * dx + dz * dz > r * r) continue;
      if (!this.collected[i]) {
        this.collected[i] = true;
        this.got++;
        this.placeBuoys();
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: p });
        if (this.got >= 6) { this.endRun(true); return; }
        this.game.hud.toast(`BUOY ${this.got}/6`, this.method === 'rope' ? 'Towed quick' : 'Swum clean');
      } else if (this.game.time > this.penalized[i] + 5) {
        this.penalized[i] = this.game.time;
        this.left = Math.max(0, this.left - 10);
        this.game.hud.toast('BUOY AGAIN', '-10 seconds for doubling back');
      }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dxc = cam.x - CX, dzc = cam.z - CZ;
    this.group.visible = dxc * dxc + dzc * dzc < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    if (this.live && this.watcher && dxc * dxc + dzc * dzc < 120 * 120) this.watcher.update(dt);
    if (!this.live && this.pendingChoice) this.choiceOffer();
    else if (!this.live) this.startOffer();
    if (!this.live) {
      if (this.dinghy) { this.dinghy.position.y = Math.sin(this.game.time * 1.1) * 0.08; this.dinghy.rotation.z = Math.sin(this.game.time * 0.9) * 0.03; }
      this.setHud('');
      return;
    }
    this.left -= dt;
    if (this.left <= 0) { this.endRun(false); return; }
    this.game.frameBlips.push(this.blip);
    this.checkAcc += dt;
    if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.checkBuoys(); if (!this.live) return; }
    // rope: the dinghy tows toward the nearest uncollected buoy; swim: it stays put
    if (this.method === 'rope' && this.dinghy) {
      let best = -1, bd = Infinity;
      for (let i = 0; i < 6; i++) {
        if (this.collected[i]) continue;
        const d = (this.dx - BUOYS[i][0]) ** 2 + (this.dz - BUOYS[i][1]) ** 2;
        if (d < bd) { bd = d; best = i; }
      }
      if (best >= 0) {
        const step = Math.min(3.2 * dt, Math.sqrt(bd));
        this.dx += ((BUOYS[best][0] - this.dx) / Math.max(0.001, Math.sqrt(bd))) * step;
        this.dz += ((BUOYS[best][1] - this.dz) / Math.max(0.001, Math.sqrt(bd))) * step;
        this.dinghy.rotation.y = Math.atan2(BUOYS[best][0] - this.dx, BUOYS[best][1] - this.dz) + Math.PI / 2;
      }
      this.dinghy.position.set(this.dx, Math.sin(this.game.time * 1.6) * 0.08, this.dz);
      const pos = this.ropeGeo!.attributes.position as THREE.BufferAttribute;
      pos.setXYZ(0, CX + 1.2, 1.1, CZ);
      pos.setXYZ(1, this.dx + 2.7, 0.5, this.dz);
      pos.needsUpdate = true;
    } else if (this.dinghy) {
      this.dinghy.position.y = Math.sin(this.game.time * 1.1) * 0.08;
    }
    const secs = Math.ceil(this.left);
    this.setHud(`SKIP ${this.got}/6 - ${secs}s left - ${this.method}`);
  }

  busy() { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, method: this.method || this.savedMethod, buoys: this.got, left: Math.max(0, Math.ceil(this.left)) };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    this.ropeGeo?.dispose();
    (this.rope?.material as THREE.Material | undefined)?.dispose();
    this.batch?.dispose();
    this.restRing?.remove();
    this.hud?.remove();
    delete (this.game as any).quaywallSkipper;
  }
}
