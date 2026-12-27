import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 664, CZ = -1286;
const HEAD_X = 653, FAR_X = 675, LEN = FAR_X - HEAD_X;
const DECK_H = 1.15;
const RUN_T = 240, LIMIT_DEG = 25, NEAR = 300;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tinted(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  _c.set(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

export class RopeBridgeToll implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private pivot = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ff9a3c', size: 8 };
  private headRing!: InstHandle;
  private farRing!: InstHandle;
  private bag: THREE.Mesh | null = null;
  private bagGeo: THREE.BufferGeometry | null = null;
  private keepers: CharacterModel[] = [];
  private gyCache = new Map<string, number>();
  private running = false;
  private s = 0;
  private dir = 1;
  private lean = 0;
  private leanV = 0;
  private left = RUN_T;
  private crossings = 0;
  private walkPhase = 0;
  private lastLeanDeg = -1;

  constructor(private game: Game) {
    (game as any).ropeBridgeToll = this;
    this.group.name = 'rope-bridge-toll';
    game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.build();
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private gy(x: number, z: number): number {
    const k = `${Math.round(x)},${Math.round(z)}`;
    const hit = this.gyCache.get(k);
    if (hit !== undefined) return hit;
    let y = 84.0;
    try { const h = this.game.city.heightAt(x, z); if (Number.isFinite(h)) y = h; } catch { /* flat fallback */ }
    this.gyCache.set(k, y);
    return y;
  }

  private deckY(s: number): number {
    return this.gy(HEAD_X + s * LEN, CZ) + DECK_H + Math.sin(s * Math.PI) * 0.35;
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const plankCols = [0x8a5f33, 0x96703e, 0x7d5530, 0x9c7746];
    for (let i = 0; i < 20; i++) {
      const t = (i + 0.5) / 20;
      parts.push(tinted(1.9, 0.09, 0.86, HEAD_X + t * LEN, this.deckY(t), CZ, plankCols[i % 4]));
      parts.push(tinted(0.12, 0.06, 0.86, HEAD_X + t * LEN, this.deckY(t) + 0.05, CZ - 1.05, 0x5a3d22));
      parts.push(tinted(0.12, 0.06, 0.86, HEAD_X + t * LEN, this.deckY(t) + 0.05, CZ + 1.05, 0x5a3d22));
    }
    for (let i = 0; i <= 5; i++) {
      const x = HEAD_X + (i / 5) * LEN, y = this.deckY(i / 5);
      parts.push(tinted(0.14, 1.15, 0.14, x, y - 0.55, CZ - 1.15, 0x6b4a2c));
      parts.push(tinted(0.14, 1.15, 0.14, x, y - 0.55, CZ + 1.15, 0x6b4a2c));
      parts.push(tinted(0.16, 1.0, 0.16, x, y + 0.45, CZ - 1.15, 0x7d5530));
      parts.push(tinted(0.16, 1.0, 0.16, x, y + 0.45, CZ + 1.15, 0x7d5530));
    }
    for (const side of [-1, 1]) {
      parts.push(tinted(LEN, 0.08, 0.08, CX, this.deckY(0.5) + 0.95, CZ + side * 1.15, 0xc9b083));
      parts.push(tinted(LEN, 0.07, 0.07, CX, this.deckY(0.5) + 0.5, CZ + side * 1.15, 0xa68a5a));
      parts.push(tinted(LEN, 0.5, 0.06, CX, this.deckY(0.5) - 0.7, CZ + side * 0.92, 0x3d2b1a));
    }
    parts.push(tinted(2.4, 0.25, 2.4, HEAD_X, this.gy(HEAD_X, CZ) + 0.12, CZ, 0x6e5130));
    parts.push(tinted(2.4, 0.25, 2.4, FAR_X, this.gy(FAR_X, CZ) + 0.12, CZ, 0x6e5130));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      geo.translate(-CX, -this.deckY(0.5), -CZ);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.pivot.add(mesh);
    }
    this.pivot.position.set(CX, this.deckY(0.5), CZ);
    this.group.add(this.pivot);

    const bagParts = [
      tinted(0.55, 0.5, 0.55, 0, 0.25, 0, 0xd9a72e),
      tinted(0.3, 0.18, 0.3, 0, 0.56, 0, 0xb8891f),
      tinted(0.6, 0.08, 0.6, 0, 0.04, 0, 0x8a6a12),
    ];
    const bg = mergeGeometries(bagParts, false);
    bagParts.forEach((g) => g.dispose());
    if (bg) {
      this.bagGeo = bg;
      this.bag = new THREE.Mesh(bg, mats.std({ vertexColors: true, roughness: 0.7 }));
      this.bag.castShadow = false;
      this.bag.position.set(HEAD_X + 1.5, this.gy(HEAD_X, CZ) + 0.1, CZ + 2.2);
      this.group.add(this.bag);
    }

    this.headRing = inst.add('ring', { x: HEAD_X, y: this.gy(HEAD_X, CZ) + 0.08, z: CZ, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.farRing = inst.add('ring', { x: FAR_X, y: this.gy(FAR_X, CZ) + 0.08, z: CZ, scale: 2.4, color: 0x6ee7ff, owner: this.group });

    props.add(this.group, 'stall', { x: HEAD_X - 3, y: this.gy(HEAD_X - 3, CZ - 3), z: CZ - 3, rotY: Math.PI / 2, text: 'TOLL\nBRIDGE', color: 0xd8a03c });
    props.add(this.group, 'barrier', { x: HEAD_X - 1, y: this.gy(HEAD_X - 1, CZ + 3), z: CZ + 3, rotY: 0.2, color: 0xd8642a });
    props.add(this.group, 'barrier', { x: FAR_X + 1.5, y: this.gy(FAR_X + 1.5, CZ + 3), z: CZ + 3, rotY: -0.3, color: 0xd8642a });
    props.add(this.group, 'lamp', { x: HEAD_X - 4, y: this.gy(HEAD_X - 4, CZ + 2.5), z: CZ + 2.5 });
    props.add(this.group, 'floodlight', { x: FAR_X + 3, y: this.gy(FAR_X + 3, CZ - 3), z: CZ - 3, rotY: Math.PI });
    props.add(this.group, 'crates', { x: FAR_X + 4, y: this.gy(FAR_X + 4, CZ + 2), z: CZ + 2, rotY: 0.3 });

    const spots: Array<[number, number, number]> = [
      [HEAD_X - 2, CZ - 4.5, Math.PI], [HEAD_X + 2.5, CZ + 3.5, 0],
      [FAR_X - 2, CZ + 3.5, Math.PI], [FAR_X + 2.5, CZ - 4, 0],
    ];
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(spots[i][0], this.gy(spots[i][0], spots[i][1]), spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.keepers.push(m);
    }
  }

  private open() {
    const h = this.game.gfx.timeOfDay;
    return h >= 9 && h < 19;
  }

  private start() {
    if (this.running || !this.open()) return;
    if (this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'rope bridge toll')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed for the toll`);
      return;
    }
    this.running = true;
    this.s = 0; this.dir = 1; this.lean = 0; this.leanV = 0;
    this.left = RUN_T; this.crossings = 0; this.walkPhase = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'rope-bridge-toll', text: 'Carry the toll bag across' });
    this.game.hud.toast('CROSS THE BRIDGE', 'W walks, A and D steady the sway');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(HEAD_X, this.deckY(0) + 1, CZ) });
  }

  private finish(ok: boolean) {
    if (!this.running) return;
    this.running = false;
    this.lean = 0; this.leanV = 0;
    this.pivot.rotation.x = 0;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'rope-bridge-toll' });
    this.setHud('');
    if (this.bag) this.bag.position.set(HEAD_X + 1.5, this.gy(HEAD_X, CZ) + 0.1, CZ + 2.2);
  }

  stop() { this.finish(false); }

  private dropBag() {
    this.crossings = 0;
    this.s = this.dir > 0 ? 0 : 1;
    this.lean = 0; this.leanV = 0;
    this.game.hud.toast('BAG IN THE GAP', 'Back to the head - steady hands');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.5, position: new THREE.Vector3(HEAD_X + this.s * LEN, this.deckY(this.s) + 1, CZ) });
  }

  private bankCross() {
    this.crossings++;
    const amt = PAY.job;
    this.game.bus.emit('cash', { amount: amt, reason: 'rope bridge toll crossing' });
    if (this.crossings >= 2) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'rope bridge double crossing' });
      this.game.hud.toast('DOUBLE CROSSING', `+${amt + PAY.score} dollars`);
      this.finish(true);
      return;
    }
    this.game.hud.toast('FAR SIDE', `+${amt} dollars - turn and cross back`);
    this.dir = -this.dir;
    this.s = this.dir > 0 ? 0 : 1;
    this.lean = 0; this.leanV = 0;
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
    this.group.visible = near || this.running;
    if (!near && !this.running) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.game.frameBlips.push(this.blip);
    if (this.keepers.length && dx * dx + dz * dz < 120 * 120) {
      for (const k of this.keepers) k.update(d);
    }
    const p = this.game.player.position;
    if (!this.running) {
      if (this.open() && !this.game.player.vehicle && !this.game.dead && (p.x - HEAD_X) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'rope-bridge-toll', x: HEAD_X, y: this.deckY(0), z: CZ, r: 4, priority: 3,
          label: `Pay the toll - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud('');
      return;
    }
    this.left -= d;
    if (this.left <= 0) {
      this.game.hud.toast('TIME UP', 'The keepers close the bridge');
      this.finish(false);
      return;
    }
    const fwd = this.game.input.axis('KeyS', 'KeyW');
    const weight = this.game.input.axis('KeyA', 'KeyD');
    const moving = fwd !== 0;
    if (moving) {
      const speed = 2.2 * (0.75 + Math.abs(this.lean) * 0.15);
      this.s += fwd * this.dir * speed * d / LEN;
      this.walkPhase += d * 7;
      this.leanV += Math.sin(this.walkPhase) * 1.1 * d;
    }
    this.leanV += (this.lean * 1.6 + Math.sin(this.game.time * 1.25 + this.s * 4) * 0.55 - weight * 3.4 - this.leanV * 1.35) * d;
    this.lean += this.leanV * d;
    const deg = this.lean * 25;
    this.pivot.rotation.x = this.lean * 0.35;
    const px = HEAD_X + this.s * LEN;
    const py = this.deckY(this.s) + Math.sin(this.walkPhase) * (moving ? 0.04 : 0.01) - Math.abs(this.lean) * 0.35;
    p.set(px, py, CZ + this.lean * 0.4);
    this.game.player.facing = this.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
    if (this.bag) {
      this.bag.position.set(px + Math.sin(this.game.player.facing) * 0.55, py + 0.25, CZ + Math.cos(this.game.player.facing) * 0.55);
      this.bag.rotation.z = -this.lean * 1.2;
    }
    if (this.s <= 0) this.s = 0;
    if (this.s >= 1) this.s = 1;
    if (Math.abs(deg) > LIMIT_DEG) {
      this.dropBag();
      return;
    }
    if (this.s <= 0 && this.dir < 0) this.bankCross();
    else if (this.s >= 1 && this.dir > 0) this.bankCross();
    const leanTxt = Math.abs(deg) > 18 ? 'STEADY NOW' : Math.abs(deg) > 10 ? 'leaning' : 'steady';
    const hud = `BRIDGE ${Math.max(0, Math.ceil(this.left))}s - ${this.crossings}/2 - ${leanTxt} ${Math.round(Math.abs(deg))} deg`;
    this.setHud(hud);
    if (this.lastLeanDeg !== Math.round(Math.abs(deg))) this.lastLeanDeg = Math.round(Math.abs(deg));
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      open: this.open(),
      leanDeg: Math.round(this.lean * 25),
      crossings: this.crossings,
      left: Math.max(0, Math.ceil(this.left)),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.hud?.remove();
    this.headRing.remove();
    this.farRing.remove();
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry && m.geometry !== this.bagGeo) m.geometry.dispose();
    });
    if (this.bagGeo) this.bagGeo.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).ropeBridgeToll;
  }
}
