import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { BeltGround } from '../world/BeltGround';
import { PAY } from './Bank';

const CX = 437, CZ = 512;
const NEAR = 300;
const GAMBIT_TIME = 240;
const OPEN_H = 18, CLOSE_H = 23;
const N = 6;
const CHAIN_FUSE = 0.35;
const THICK_FUSE = 0.9;
const REACH = 5.2;
const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _c = new THREE.Color();

interface Vault { x: number; z: number; thin: boolean; state: number; fuse: number; chain: boolean; pane: THREE.Mesh }

export class GlasshouseGambit implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  static spot = [440, 2, 503.5, 437, 2, 518];
  private belt: BeltGround | null = null;
  private group = new THREE.Group();
  private vaults: Vault[] = [];
  private shards: InstBatch | null = null;
  private orbs: InstBatch | null = null;
  private startRing: ReturnType<typeof inst.add> | null = null;
  private thinMat: THREE.MeshBasicMaterial;
  private thickMat: THREE.MeshBasicMaterial;
  private glassMat: THREE.MeshBasicMaterial;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#7fd8a8', size: 9 };
  private disposed = false;
  private active = false;
  private remaining = 0;
  private opened = 0;
  private chainOpened = 0;
  private cracks = 0;
  private shardLife = new Float32Array(24);
  private shardX = new Float32Array(24);
  private shardY = new Float32Array(24);
  private shardZ = new Float32Array(24);
  private shardVy = new Float32Array(24);
  private shardHead = 0;
  private shownSec = -1;

  constructor(private game: Game) {
    (game as any).glasshouseGambit = this;
    this.group.name = 'glasshouse-gambit';
    this.game.gfx.scene.add(this.group);
    this.thinMat = mats.uniqueBasic({ color: 0x9fe8c8, transparent: true, opacity: 0.5 });
    this.thickMat = mats.uniqueBasic({ color: 0xa8d8e0, transparent: true, opacity: 0.45 });
    this.glassMat = mats.uniqueBasic({ color: 0xd8f4ee, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide });
    this.build();
    this.shards = inst.batch('box', 24, { owner: this.group, color: 0xbfeee0 });
    for (let i = 0; i < 24; i++) this.shards.handles[i].setVisible(false);
    this.orbs = inst.batch('orb', N, { owner: this.group, color: 0x8dff6a });
    for (let i = 0; i < N; i++) this.orbs.handles[i].setVisible(false);
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ + 7, scale: 3, color: 0x7fd8a8, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfeee0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    this.belt = new BeltGround(this.game.gfx.scene, { name: 'GLASSHOUSE', x0: 417, x1: 457, z0: 507, z1: 529, hole: [422, 452, 507, 524], gate: ['n', 437], path: [[437, 505.6]], floor: 'gravel', edge: 'hedge', trees: [[413, 527], [461, 527], [413, 518], [461, 518]], tree: 'round', people: [[421, 508, 1], [421, 510, 3.1], [454, 508, -1], [421, 513, 1.7]] });
    this.buildWheelbarrow();
  }

  private buildWheelbarrow() {
    const x = 420, z = 516;
    let gy = 0;
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) gy = y; } catch { /* flat fallback */ }
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, px: number, py: number, pz: number, hex: number) => {
      const n = g.toNonIndexed(); n.deleteAttribute('uv');
      const c = new THREE.Color(hex); const a = new Float32Array(n.getAttribute('position').count * 3);
      for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
      n.setAttribute('color', new THREE.BufferAttribute(a, 3));
      n.translate(px, py, pz); parts.push(n);
    };
    add(new THREE.BoxGeometry(1.3, 0.08, 0.7), x, gy + 0.55, z, 0x6b7a78);
    add(new THREE.BoxGeometry(1.3, 0.35, 0.06), x, gy + 0.72, z - 0.32, 0x5a6b68);
    add(new THREE.BoxGeometry(1.3, 0.35, 0.06), x, gy + 0.72, z + 0.32, 0x5a6b68);
    add(new THREE.BoxGeometry(0.06, 0.35, 0.7), x - 0.62, gy + 0.72, z, 0x5a6b68);
    add(new THREE.BoxGeometry(0.06, 0.35, 0.7), x + 0.62, gy + 0.72, z, 0x5a6b68);
    add(new THREE.BoxGeometry(0.12, 0.5, 0.12), x - 0.45, gy + 0.28, z - 0.25, 0x6b4a33);
    add(new THREE.BoxGeometry(0.12, 0.5, 0.12), x - 0.45, gy + 0.28, z + 0.25, 0x6b4a33);
    const wheel = new THREE.TorusGeometry(0.2, 0.05, 8, 18); // one wheel in front, as a barrow has
    add(wheel, x + 0.88, gy + 0.25, z, 0x2c3134);
    const hub = new THREE.CylinderGeometry(0.05, 0.05, 0.3, 10); hub.rotateX(Math.PI / 2); add(hub, x + 0.88, gy + 0.25, z, 0x8a6a44);
    for (const dz of [-0.13, 0.13]) { const arm = new THREE.BoxGeometry(0.62, 0.06, 0.05); arm.rotateZ(-0.5); add(arm, x + 0.68, gy + 0.38, z + dz, 0x8a6a44); }
    add(new THREE.SphereGeometry(0.5, 14, 8).scale(1.15, 0.35, 0.58), x, gy + 0.84, z, 0x5a4030); // heap of earth
    for (const dz of [-0.3, 0.3]) add(new THREE.BoxGeometry(0.8, 0.07, 0.07), x - 0.95, gy + 0.62, z + dz, 0x8a6a44);
    const heads = [0xff7a5a, 0xffd23f, 0xff9ec7, 0xffffff, 0xff5a4a, 0xffd23f, 0xff9ec7];
    for (let i = 0; i < 7; i++) {
      const ox = -0.4 + (i % 4) * 0.27, oz = (i % 2 === 0 ? -1 : 1) * 0.18;
      add(new THREE.CylinderGeometry(0.02, 0.02, 0.7, 6), x + ox, gy + 1.1, z + oz, 0x3f7a44);
      add(new THREE.SphereGeometry(0.11, 8, 6), x + ox, gy + 1.48, z + oz, heads[i] ?? 0xffffff);
    }
    const glove = new THREE.SphereGeometry(0.1, 10, 8).scale(1.3, 0.6, 0.8); glove.rotateY(0.3);
    add(glove, x - 1.32, gy + 0.66, z + 0.3, 0xefe4cc);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.15 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.name = 'glasshouse-wheelbarrow'; mesh.userData.noBatch = true;
      this.group.add(mesh);
    }
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (geo: THREE.BufferGeometry, x: number, y: number, z: number, color: number) => {
      geo.translate(x, y, z);
      const n = geo.attributes.position.count;
      const arr = new Float32Array(n * 3); const col = new THREE.Color(color);
      for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      parts.push(geo);
    };
    push(new THREE.BoxGeometry(30, 0.14, 12).toNonIndexed(), CX, 0.07, CZ + 1, 0xa8b09a);
    push(new THREE.BoxGeometry(30, 0.1, 6).toNonIndexed(), CX, 0.05, CZ + 9, 0x9aa48e);
    // Light timber frame for the glass walls; the walls themselves are
    // translucent panes added below, so the hall reads as a glasshouse
    // from the park instead of a black box.
    for (const dx of [-14, -7, 0, 7, 14]) push(new THREE.BoxGeometry(0.3, 4.4, 0.3).toNonIndexed(), CX + dx, 2.2, CZ - 2.6, 0x8a7a5a);
    for (const dz of [-2.6, 0, 2.6]) {
      push(new THREE.BoxGeometry(0.3, 4.4, 0.3).toNonIndexed(), CX - 14, 2.2, CZ + dz, 0x8a7a5a);
      push(new THREE.BoxGeometry(0.3, 4.4, 0.3).toNonIndexed(), CX + 14, 2.2, CZ + dz, 0x8a7a5a);
    }
    push(new THREE.BoxGeometry(28.8, 0.3, 5.8).toNonIndexed(), CX, 4.5, CZ, 0x7a8a7e);
    const roof = new THREE.BoxGeometry(29, 0.22, 6.4).toNonIndexed();
    roof.rotateX(0.32); push(roof, CX, 5.35, CZ - 1.5, 0x8fb8a0);
    const roof2 = new THREE.BoxGeometry(29, 0.22, 6.4).toNonIndexed();
    roof2.rotateX(-0.32); push(roof2, CX, 5.35, CZ + 1.5, 0x7fae94);
    push(new THREE.BoxGeometry(29, 0.22, 0.5).toNonIndexed(), CX, 6.15, CZ, 0x5a6b62);
    for (const [w, h, px, pz, ry] of [[28, 4.4, CX, CZ - 2.6, 0], [5.6, 4.4, CX - 14, CZ, Math.PI / 2], [5.6, 4.4, CX + 14, CZ, Math.PI / 2]] as const) {
      const pane = new THREE.Mesh(new THREE.PlaneGeometry(w, h), this.glassMat);
      pane.position.set(px, 2.2, pz); pane.rotation.y = ry;
      pane.renderOrder = 3; pane.userData.noBatch = true;
      this.group.add(pane);
    }
    for (let i = 0; i < N; i++) {
      const x = CX + (i - 2.5) * 4.6;
      push(new THREE.BoxGeometry(3.8, 3.5, 0.5).toNonIndexed(), x, 1.85, CZ - 1.6, 0x6b7a78);
      push(new THREE.BoxGeometry(4.0, 0.28, 0.28).toNonIndexed(), x, 0.18, CZ - 1.3, 0x141b1f);
      push(new THREE.BoxGeometry(4.0, 0.28, 0.28).toNonIndexed(), x, 3.66, CZ - 1.3, 0x141b1f);
      push(new THREE.BoxGeometry(0.28, 3.5, 0.28).toNonIndexed(), x - 1.95, 1.85, CZ - 1.3, 0x141b1f);
      push(new THREE.BoxGeometry(0.28, 3.5, 0.28).toNonIndexed(), x + 1.95, 1.85, CZ - 1.3, 0x141b1f);
      const thin = i >= 1 && i <= 4;
      const pane = new THREE.Mesh(new THREE.PlaneGeometry(3.7, 3.3), thin ? this.thinMat : this.thickMat);
      pane.position.set(x, 1.9, CZ - 1.28);
      pane.userData.noBatch = true;
      this.group.add(pane);
      this.vaults.push({ x, z: CZ - 1.3, thin, state: 0, fuse: 0, chain: false, pane });
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.25 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'gantry', { x: CX, z: CZ - 7, rotY: Math.PI / 2, text: 'SEEDS', color: 0x7fd8a8 });
    props.add(this.group, 'neon', { x: CX, y: 4.4, z: CZ - 1.0, text: 'SEEDS', color: 0x7fd8a8 });
    props.add(this.group, 'lamp', { x: CX - 1, z: CZ + 6, color: 0xffd98a });
    props.add(this.group, 'lamp', { x: CX + 11, z: CZ + 6, color: 0xffd98a });
    props.add(this.group, 'crates', { x: CX - 2.5, z: CZ + 6.5, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: CX + 12.5, z: CZ + 6.5, rotY: -0.2 });
    props.add(this.group, 'bench', { x: CX - 6, z: CZ + 6.5, rotY: 0.1 });
  }

  private addHeat(h: number) {
    try { const w = (this.game as any).wanted ?? this.game.wanted; if (w && typeof w.addHeat === 'function') w.addHeat(h); } catch { /* wanted optional */ }
  }

  private scare() {
    try { (this.game as any).pedestrians?.scare?.(_v.set(CX, 0, CZ), 25); } catch { /* pedestrians optional */ }
  }

  private sound() {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_002.ogg', { volume: 0.5, position: _v.set(CX, 1.5, CZ) }); } catch { /* no audio */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.disposed || this.active) return;
    if (!this.isOpen()) { this.game.hud.toast('GLASSHOUSE CLOSED', 'Opens 18:00 - seeds rest in the dark'); return; }
    if (this.game.player?.vehicle) { this.game.hud.toast('ON FOOT ONLY', 'Park up - you cannot crack glass from a car'); return; }
    this.active = true;
    this.remaining = GAMBIT_TIME;
    this.opened = 0; this.chainOpened = 0; this.cracks = 0; this.shownSec = -1;
    for (const v of this.vaults) { v.state = 0; v.fuse = 0; v.chain = false; v.pane.visible = true; }
    if (this.orbs) for (let i = 0; i < N; i++) this.orbs.handles[i].setVisible(false);
    for (let i = 0; i < 24; i++) this.shardLife[i] = 0;
    if (this.shards) for (let i = 0; i < 24; i++) this.shards.handles[i].setVisible(false);
    this.startRing?.setVisible(false);
    this.game.bus.emit('mission', { kind: 'start', id: 'glasshouse-gambit', text: 'Crack one thin pane - let the glass chain open the vaults' });
    this.game.hud.toast('GLASSHOUSE GAMBIT', `${GAMBIT_TIME}s - crack one thin pane and let the chain work`);
  }

  stop() { this.end(false, 'GAMBIt CALLED OFF'); }

  private end(success: boolean, title: string) {
    if (!this.active) return;
    const all = this.opened >= N;
    this.active = false;
    this.remaining = 0; this.shownSec = -1;
    for (const v of this.vaults) { v.state = 0; v.fuse = 0; v.pane.visible = true; }
    if (this.orbs) for (let i = 0; i < N; i++) this.orbs.handles[i].setVisible(false);
    this.startRing?.setVisible(true);
    this.setHud('');
    if (all && this.chainOpened >= N - 1) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'seed haul - all six by chain' });
      this.game.hud.toast('SEED HAUL BANKED', `+${PAY.heist} dollars - the glass did the work`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'glasshouse-gambit' });
    } else if (all) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'seed haul - loud and messy' });
      this.game.hud.toast('ALL VAULTS OPEN', `+${PAY.gig} dollars - loud, but done`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'glasshouse-gambit' });
    } else if (this.opened > 0) {
      this.game.hud.toast(title, `${this.opened}/${N} vaults opened - chain count ${this.chainOpened}`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'glasshouse-gambit' });
    } else {
      this.game.hud.toast(title, 'No panes broken');
      this.game.bus.emit('mission', { kind: 'fail', id: 'glasshouse-gambit' });
    }
    void success;
  }

  private crack(i: number, byChain: boolean) {
    const v = this.vaults[i];
    if (!v || v.state !== 0) return;
    v.state = 2; v.chain = byChain; v.pane.visible = false;
    this.opened++;
    if (byChain) {
      this.chainOpened++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'seed vault opened by the glass chain' });
    }
    if (this.orbs) { this.orbs.handles[i].set(v.x, 1.9, v.z, 0.55); this.orbs.handles[i].setVisible(true); }
    this.burst(v.x, 1.9, v.z);
    const h = this.game.gfx.timeOfDay;
    const daylight = h < OPEN_H || h >= CLOSE_H;
    const loud = !byChain && (!v.thin || this.cracks > 0);
    this.cracks++;
    if (loud || daylight) {
      if (!byChain) this.remaining = Math.max(0, this.remaining - 10);
      this.addHeat(15);
      if (loud) { this.scare(); this.game.hud.toast('LOUD BREAK', '-10 seconds and +15 heat - pick a thin pane next time'); }
      else if (daylight) this.game.hud.toast('DAYLIGHT BREAK', '+15 heat - too many eyes');
    }
    this.sound();
    const fuse = v.thin ? CHAIN_FUSE : THICK_FUSE;
    for (let j = 0; j < N; j++) {
      if (j === i) continue;
      const o = this.vaults[j];
      if (o.state === 0 && Math.abs(o.x - v.x) < REACH) { o.state = 1; o.fuse = fuse; }
    }
  }

  private burst(x: number, y: number, z: number) {
    if (!this.shards) return;
    for (let k = 0; k < 4; k++) {
      const s = this.shardHead; this.shardHead = (this.shardHead + 1) % 24;
      this.shardX[s] = x + (Math.random() - 0.5) * 2.4;
      this.shardY[s] = y + (Math.random() - 0.5) * 1.4;
      this.shardZ[s] = z + (Math.random() - 0.5) * 0.4;
      this.shardVy[s] = 1.5 + Math.random() * 2;
      this.shardLife[s] = 0.7 + Math.random() * 0.3;
      this.shards.handles[s].set(this.shardX[s], this.shardY[s], this.shardZ[s], 0.22);
      this.shards.handles[s].setVisible(true);
    }
  }

  fixedUpdate(dt: number) {
    if (this.disposed || !this.active) return;
    this.remaining -= dt;
    if (this.remaining <= 0) { this.remaining = 0; this.end(false, 'TIME UP'); return; }
    for (let i = 0; i < N; i++) {
      const v = this.vaults[i];
      if (v.state !== 1) continue;
      v.fuse -= dt;
      if (v.fuse <= 0) this.crack(i, true);
    }
    if (this.shards) {
      let any = false;
      for (let s = 0; s < 24; s++) {
        if (this.shardLife[s] <= 0) continue;
        any = true;
        this.shardLife[s] -= dt;
        if (this.shardLife[s] <= 0) { this.shards.handles[s].setVisible(false); continue; }
        this.shardVy[s] -= 7 * dt;
        this.shardY[s] += this.shardVy[s] * dt;
        if (this.shardY[s] < 0.15) { this.shardY[s] = 0.15; this.shardVy[s] = 0; }
        this.shards.handles[s].set(this.shardX[s], this.shardY[s], this.shardZ[s], 0.22);
      }
      void any;
    }
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    this.belt?.tick(this.game);
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const p = this.game.player?.position;
    if (this.active) {
      let target: Vault | null = null;
      for (const v of this.vaults) if (v.state === 0) { target = v; break; }
      if (target) { this.blip.x = target.x; this.blip.z = target.z; this.game.frameBlips.push(this.blip); }
      if (!this.game.player?.vehicle && !this.game.dead && p) {
        for (let i = 0; i < N; i++) {
          const v = this.vaults[i];
          if (v.state !== 0) continue;
          const ddx = p.x - v.x, ddz = p.z - v.z;
          if (ddx * ddx + ddz * ddz < 9) {
            (this.game as any).interact?.offer({
              id: `glasshouse-pane-${i}`, x: v.x, y: 1.5, z: v.z, r: 3, priority: 3,
              label: v.thin ? `Crack thin pane ${i + 1} - quiet, chain it` : `Crack thick pane ${i + 1} - loud`,
              act: () => this.crack(i, false),
            });
          }
        }
      }
      const sec = Math.ceil(this.remaining);
      if (sec !== this.shownSec) {
        this.shownSec = sec;
        this.setHud(`SEED GAMBIT ${this.opened}/${N} - chain ${this.chainOpened} - ${sec}s - thin panes break quietly`);
      }
      return;
    }
    const atStart = p && (p.x - CX) ** 2 + (p.z - (CZ + 7)) ** 2 < 64;
    if (atStart) {
      this.setHud(this.isOpen() ? 'GLASSHOUSE - crack one thin pane, let the glass chain open all six' : 'GLASSHOUSE - opens 18:00');
      if (this.isOpen() && !this.game.player?.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'glasshouse-start', x: CX, y: 1, z: CZ + 7, r: 8, priority: 3,
          label: `Start seed gambit - ${GAMBIT_TIME}s, ${PAY.heist} dollars if all chain`,
          act: () => this.start(),
        });
      }
    } else this.setHud('');
    if (this.startRing) this.startRing.set(CX, 0.06, CZ + 7, this.isOpen() ? 2.9 + Math.sin(this.game.time * 3) * 0.35 : 2.6);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.isOpen(),
      remaining: Math.ceil(this.remaining), opened: this.opened, chainOpened: this.chainOpened,
      vaults: this.vaults.map((v) => v.state), busy: this.active,
    };
  }

  dispose() {
    this.belt?.dispose(); this.belt = null;
    this.disposed = true;
    this.active = false;
    this.hud?.remove(); this.hud = null;
    this.shards?.dispose(); this.shards = null;
    this.orbs?.dispose(); this.orbs = null;
    this.startRing?.remove(); this.startRing = null;
    this.thinMat.dispose(); this.thickMat.dispose(); this.glassMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).glasshouseGambit;
  }
}
