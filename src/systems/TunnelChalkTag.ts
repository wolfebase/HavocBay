import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { Getaway } from './Getaway';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 0, CZ = -287; // tunnel centre (course unchanged)
const START_X = -12, START_Z = -312; // sign on the pavement, 12 m off street x=0
const TUNNEL_Z0 = -262, TUNNEL_Z1 = -316;
const WALL_X = 8.4;
const RUN_TIME = 240;
const HOLD_S = 1.5;
const WASH_EVERY = 25;
const FAST_S = 40;
const SPOTS: { x: number; z: number; side: 1 | -1 }[] = [
  { x: -WALL_X, z: -268, side: -1 },
  { x: WALL_X, z: -280, side: 1 },
  { x: -WALL_X, z: -292, side: -1 },
  { x: WALL_X, z: -304, side: 1 },
];
const CHALK_COLORS = [0x7ff2ff, 0xff7fd0, 0xffe14d, 0x8aff6a];
const CHALK_HEX = ['#7ff2ff', '#ff7fd0', '#ffe14d', '#8aff6a'];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(tint(g, hex));
}

export class TunnelChalkTag implements System {
  static anchor = { x: START_X, z: START_Z, r: 120 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private wallCols: RAPIER.Collider[] = [];
  private tagMeshes: THREE.Mesh[] = [];
  private tagMats: THREE.MeshBasicMaterial[] = [];
  private ring: InstHandle;
  private warden: CharacterModel | null = null;
  private wardenX = 0; private wardenZ = TUNNEL_Z0 + 6; private wardenDir = 1;
  private blip: Blip = { x: START_X, z: START_Z, color: '#7ff2ff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private elapsed = 0;
  private nextIdx = 0;
  private tagged: boolean[] = [false, false, false, false];
  private washAcc = 0;
  private washTickAcc = 0;
  private catchCd = 0;
  private best = 0;
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[-28, -421, 'the laundry door'], [-123, -421, 'the corner kiosk']], 100, 'chalk bag');
    (game as any).tunnelChalkTag = this;
    this.group.name = 'tunnel-chalk-tag';
    this.game.gfx.scene.add(this.group);
    this.runGroup.name = 'tunnel-chalk-run-only';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    props.add(this.group, 'sign', { x: START_X, z: START_Z, rotY: Math.PI / 2, text: 'CHALK TAG', color: 0x8a7a5a });
    this.buildKit();
    this.buildTags();
    this.buildWarden();
    if (this.warden) this.warden.object.visible = false;
    this.ring = inst.add('ring', { x: START_X, y: 0.06, z: START_Z, scale: 4, color: 0x7ff2ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#aef4ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-tunnel-chalk-tag') ?? '{}').best) || 0; } catch { /* first run */ }
  }

  private buildKit() {
    const concrete: THREE.BufferGeometry[] = [];
    const lamps: THREE.BufferGeometry[] = [];
    for (let z = TUNNEL_Z0; z > TUNNEL_Z1; z -= 12) {
      box(concrete, 1, 4.6, 1.1, -WALL_X - 0.4, 2.3, z, 0x3c4148);
      box(concrete, 1, 4.6, 1.1, WALL_X + 0.4, 2.3, z, 0x3c4148);
      box(concrete, WALL_X * 2 + 2, 0.9, 1.1, 0, 4.9, z, 0x4a5058);
      const lg = new THREE.BoxGeometry(0.5, 0.18, 6).toNonIndexed();
      lg.translate(0, 4.35, z - 6); lamps.push(lg);
    }
    box(concrete, 1.1, 4.6, TUNNEL_Z0 - TUNNEL_Z1, -WALL_X - 0.6, 2.3, (TUNNEL_Z0 + TUNNEL_Z1) / 2, 0x565c66);
    box(concrete, 1.1, 4.6, TUNNEL_Z0 - TUNNEL_Z1, WALL_X + 0.6, 2.3, (TUNNEL_Z0 + TUNNEL_Z1) / 2, 0x565c66);
    box(concrete, WALL_X * 2 + 2.2, 0.8, TUNNEL_Z0 - TUNNEL_Z1, 0, 5.1, (TUNNEL_Z0 + TUNNEL_Z1) / 2, 0x2e333a);
    box(concrete, 0.4, 0.06, TUNNEL_Z0 - TUNNEL_Z1, -1.6, 0.06, (TUNNEL_Z0 + TUNNEL_Z1) / 2, 0x22262c);
    box(concrete, 0.4, 0.06, TUNNEL_Z0 - TUNNEL_Z1, 1.6, 0.06, (TUNNEL_Z0 + TUNNEL_Z1) / 2, 0x22262c);
    box(concrete, 0.7, 1.4, 0.5, -WALL_X - 0.2, 1.4, TUNNEL_Z0 + 2, 0x6e1f3a);
    box(concrete, 0.7, 1.4, 0.5, WALL_X + 0.2, 1.4, TUNNEL_Z0 + 2, 0x6e1f3a);
    const geo = mergeGeometries(concrete, false);
    if (geo) {
      concrete.forEach((g) => g.dispose());
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.receiveShadow = true; mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    const lampGeo = mergeGeometries(lamps, false);
    if (lampGeo) {
      lamps.forEach((g) => g.dispose());
      const mesh = new THREE.Mesh(lampGeo, mats.basic({ color: 0xffd9a0 }));
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
  }

  private buildTags() {
    for (let i = 0; i < SPOTS.length; i++) {
      const m = mats.uniqueBasic({ color: CHALK_COLORS[i] });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1.8, 1.3), m);
      const s = SPOTS[i];
      mesh.position.set(s.x + s.side * -0.06, 1.7, s.z);
      mesh.rotation.y = s.side < 0 ? Math.PI / 2 : -Math.PI / 2;
      mesh.visible = false;
      this.tagMats.push(m);
      this.tagMeshes.push(mesh);
      this.group.add(mesh);
    }
  }

  private buildWarden() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('police', false, () => 0.31));
    m.object.position.set(this.wardenX, 0, this.wardenZ);
    m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
    this.group.add(m.object);
    this.warden = m;
  }

  busy(): boolean { return this.active; }

  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 18 && h < 24;
  }

  private addWallColliders() {
    this.removeWallColliders();
    const midZ = (TUNNEL_Z0 + TUNNEL_Z1) / 2, half = (TUNNEL_Z0 - TUNNEL_Z1) / 2;
    for (const sx of [-1, 1]) {
      const c = this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(0.6, 2.3, half).setTranslation(sx * (WALL_X + 0.6), 2.3, midZ));
      this.wallCols.push(c);
    }
  }

  private removeWallColliders() {
    for (const c of this.wallCols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.wallCols.length = 0;
  }

  private startRun() {
    if (this.active || !this.openHours() || this.game.player.vehicle || this.game.dead) return;
    this.active = true;
    this.runGroup.visible = true;
    if (this.warden) this.warden.object.visible = true;
    this.addWallColliders();
    this.timeLeft = RUN_TIME;
    this.elapsed = 0;
    this.nextIdx = 0;
    this.tagged = [false, false, false, false];
    this.washAcc = 0;
    this.catchCd = 0;
    for (const m of this.tagMeshes) m.visible = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'tunnel-chalk-tag', text: 'Chalk 4 tunnel walls before the wash crew, then get away' });
    this.game.hud.toast('TUNNEL CHALK TAG', 'Chalk 4 walls in order - beat the wash crew');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private tagWall(i: number) {
    if (!this.active || i !== this.nextIdx || this.tagged[i]) return;
    this.tagged[i] = true;
    this.tagMeshes[i].visible = true;
    this.tagMeshes[i].rotation.z = (i % 2 ? -1 : 1) * 0.08;
    const fast = this.elapsed < FAST_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: fast ? 'fast tunnel chalk tag' : 'tunnel chalk tag' });
    this.game.hud.toast(fast ? 'FAST TAG!' : 'TAGGED', `+${pay} dollars${fast ? ' (under 40 s)' : ''}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    this.nextIdx++;
    if (this.nextIdx >= SPOTS.length) {
      if (!this.getaway.on) { this.ring.setVisible(false); this.setHud(''); this.getaway.start(() => this.finishRun(true), () => this.finishRun(false)); }
    }
  }

  private finishRun(ok: boolean) {
    const was = this.active;
    this.active = false;
    this.runGroup.visible = false;
    if (this.warden) this.warden.object.visible = false;
    for (const m of this.tagMeshes) m.visible = false;
    this.removeWallColliders();
    if (!was) return;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'tunnel chalk tag complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'tunnel-chalk-tag' });
      this.game.hud.toast('ALL 4 TAGGED', `+${PAY.big} dollars`);
      if (this.timeLeft > this.best) {
        this.best = Math.floor(this.timeLeft);
        try { localStorage.setItem('havocbay-tunnel-chalk-tag', JSON.stringify({ best: this.best })); } catch { /* private mode */ }
      }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tunnel-chalk-tag' });
      this.game.hud.toast('TIME UP', 'The wash crew got there first');
    }
    this.setHud('');
  }

  private washOne() {
    let idx = -1;
    for (let i = SPOTS.length - 1; i >= 0; i--) if (this.tagged[i]) { idx = i; break; }
    if (idx < 0) return;
    this.tagged[idx] = false;
    this.tagMeshes[idx].visible = false;
    if (idx < this.nextIdx) {
      this.nextIdx = idx;
      for (let i = idx + 1; i < SPOTS.length; i++) { this.tagged[i] = false; this.tagMeshes[i].visible = false; }
    }
    const cur = (this.game as any).interact?.current?.() as { id?: string; progress?: number } | null | undefined;
    const p = this.game.player.position;
    const midWash = cur?.id === `tunnel-tag-${idx}` && (cur.progress ?? 0) > 0 && Math.hypot(p.x - SPOTS[idx].x, p.z - SPOTS[idx].z) < 4;
    if (midWash) this.timeLeft -= 10;
    this.game.hud.toast('WASHED!', midWash ? 'Caught mid-tag - 10 seconds lost' : `Tag ${idx + 1} scrubbed by the wash crew`);
    if (this.timeLeft <= 0) this.finishRun(false);
  }

  private catchByWarden() {
    this.timeLeft -= 10;
    this.catchCd = 5;
    this.game.wanted.addHeat(50);
    this.game.hud.toast('WARDEN SPOTTED YOU', '-10 seconds and heat added');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 });
    this.wardenDir *= -1;
    if (this.timeLeft <= 0) this.finishRun(false);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 320 * 320;
    this.group.visible = camNear;
    const p = this.game.player.position;
    const playerNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 140 * 140;
    if (!camNear && !this.active) { this.setHud(''); return; }

    this.runGroup.visible = this.active;
    if (this.catchCd > 0) this.catchCd -= dt;
    if (this.warden && this.active && playerNear) {
      this.wardenZ += this.wardenDir * 2.3 * dt;
      if (this.wardenZ < TUNNEL_Z1 + 8) { this.wardenZ = TUNNEL_Z1 + 8; this.wardenDir = 1; }
      if (this.wardenZ > TUNNEL_Z0 + 6) { this.wardenZ = TUNNEL_Z0 + 6; this.wardenDir = -1; }
      this.wardenX = Math.sin(this.wardenZ * 0.05) * 1.6;
      this.warden.object.position.set(this.wardenX, 0, this.wardenZ);
      this.warden.object.rotation.y = this.wardenDir > 0 ? 0 : Math.PI;
      this.warden.update(dt);
      if (this.active && this.catchCd <= 0 && Math.hypot(p.x - this.wardenX, p.z - this.wardenZ) < 3) this.catchByWarden();
    }

    const interact = (this.game as any).interact as { offer?: (o: object) => void } | undefined;
    if (interact?.offer && !this.game.player.vehicle && !this.game.dead) {
      if (!this.active) {
        if ((p.x - START_X) ** 2 + (p.z - START_Z) ** 2 < 36) {
          if (this.openHours()) {
            interact.offer({
              id: 'tunnel-chalk-tag-start', x: START_X, y: 1, z: START_Z, r: 6, priority: 5,
              label: `Start tunnel chalk tag - 4 walls, then get away, ${PAY.big} dollars`,
              act: () => this.startRun(),
            });
          } else this.setHud('Tunnel Chalk Tag - open 18:00 to 24:00');
        } else this.setHud('');
      } else if (this.nextIdx < SPOTS.length) {
        const s = SPOTS[this.nextIdx];
        if ((p.x - s.x) ** 2 + (p.z - s.z) ** 2 < 11) {
          interact.offer({
            id: `tunnel-tag-${this.nextIdx}`, x: s.x, y: 1.6, z: s.z, r: 3.3, priority: 7, hold: HOLD_S,
            label: `Hold to chalk wall ${this.nextIdx + 1} of 4`,
            act: () => this.tagWall(this.nextIdx),
          });
        }
      }
    }

    if (!this.active) {
      this.ring.set(START_X, 0.06, START_Z, 4);
      this.ring.setVisible(camNear);
      return;
    }
    this.ring.setVisible(false);

    this.elapsed += dt;
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finishRun(false); return; }
    const s = SPOTS[this.nextIdx];
    this.blip.x = s.x; this.blip.z = s.z;
    this.blip.color = CHALK_HEX[this.nextIdx];
    if (camNear) this.game.frameBlips.push(this.blip);
    const done = this.tagged.filter(Boolean).length;
    this.setHud(`CHALK ${done}/4  -  ${Math.ceil(this.timeLeft)}s left  -  wall ${this.nextIdx + 1} next${this.elapsed < FAST_S ? ' (fast-tag bonus live)' : ''}`);

    this.washTickAcc += dt;
    if (this.washTickAcc >= 1) {
      this.washTickAcc = 0;
      this.washAcc += 1;
      if (this.washAcc >= WASH_EVERY) { this.washAcc = 0; this.washOne(); }
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, busy: this.active,
      tagged: this.tagged.filter(Boolean).length, next: this.nextIdx,
      timeLeft: +Math.max(0, this.timeLeft).toFixed(1), elapsed: +this.elapsed.toFixed(1),
      wardenZ: +this.wardenZ.toFixed(1), open: this.openHours(),
    };
  }

  stop() {
    if (this.getaway.on) this.getaway.stop();
    if (this.active) this.finishRun(false);
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.active = false;
    this.removeWallColliders();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
      const w = o as THREE.Object3D & { children: unknown };
      void w;
    });
    for (const m of this.tagMats) m.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).tunnelChalkTag;
  }
}
