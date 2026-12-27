import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { Getaway } from './Getaway';

const CX = -259, CZ = -273;
const NEAR = 300;
const WALL_X = -261.2;
const GUARD_X = -258.2;
const OPEN_H = 12, CLOSE_H = 20;
const RUN_TIME = 240;
const VIEW = 13, HALF = 0.55;
const PAINT_Z = [-289, -281, -265, -257];
const REAL_COLORS = [0xd8322a, 0x2f8fe0, 0xe8b33a, 0x37b06a];

interface Guard {
  model: CharacterModel;
  z: number; from: number; to: number; dir: number;
  yaw: number; pause: number; speed: number;
  seesPainting: boolean[]; seesPlayer: boolean; warned: number;
  cone: THREE.Mesh; coneMat: THREE.MeshBasicMaterial;
}

export class MuseumSwap implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private swapped = 0;
  private checkAcc = 0;
  private guards: Guard[] = [];
  private canvasMats: THREE.MeshStandardMaterial[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private blip: Blip = { x: WALL_X, z: PAINT_Z[0], color: '#ffd23f', size: 10 };
  private ring: InstHandle;
  private crateBox: InstHandle;
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[-175, -274, 'the coal hatch'], [-235, -218, 'the laundry door'], [-300, -235, 'the ice cellar']], 120, 'paintings');
    (game as any).museumSwap = this;
    this.group.name = 'museum-swap';
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    this.buildPaintings();
    this.ring = inst.add('ring', { x: WALL_X + 1.5, y: 0.06, z: PAINT_Z[0], scale: 2.2, color: 0xffd23f, owner: this.group });
    this.ring.setVisible(false);
    this.crateBox = inst.add('box', { x: GUARD_X, y: 0.55, z: CZ, sx: 1.1, sy: 1.1, sz: 1.1, color: 0x8a6a40, owner: this.group });
    this.crateBox.setVisible(false);
    this.makeGuards();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active && !this.getaway.on) this.end(false, 'The guards called it off'); });
  }

  private geo(g: THREE.BufferGeometry): THREE.BufferGeometry { this.myGeos.push(g); return g; }

  private buildDressing() {
    props.add(this.group, 'desk', { x: -259, z: CZ, rotY: Math.PI / 2, text: 'GALLERY' });
    props.add(this.group, 'neon', { x: -260, y: 4.2, z: CZ, rotY: Math.PI / 2, text: 'ART', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: -258.5, z: -289 });
    props.add(this.group, 'lamp', { x: -258.5, z: -257 });
    props.add(this.group, 'crates', { x: -258, z: -294, rotY: 0.2 });
    props.add(this.group, 'barrels', { x: -258, z: -284, rotY: 0.15 });
    props.add(this.group, 'bench', { x: -259.5, z: -268.5, rotY: Math.PI / 2 });
    const parts: THREE.BufferGeometry[] = [];
    const wall = new THREE.BoxGeometry(0.4, 4.4, 46); wall.translate(WALL_X, 2.2, CZ); parts.push(wall.toNonIndexed());
    const cornice = new THREE.BoxGeometry(0.7, 0.35, 46.4); cornice.translate(WALL_X, 4.55, CZ); parts.push(cornice.toNonIndexed());
    const base = new THREE.BoxGeometry(0.8, 0.5, 46.4); base.translate(WALL_X, 0.25, CZ); parts.push(base.toNonIndexed());
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(this.geo(merged), mats.std({ color: 0xd8cdb4, roughness: 0.85 }));
      mesh.receiveShadow = true; mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.name = 'museum-wall'; this.group.add(mesh);
    }
  }

  private buildPaintings() {
    const frameParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const z = PAINT_Z[i];
      const outer = new THREE.BoxGeometry(0.18, 2.1, 2.7); outer.translate(WALL_X + 0.28, 1.8, z);
      const inner = new THREE.BoxGeometry(0.22, 1.7, 2.3); inner.translate(WALL_X + 0.29, 1.8, z);
      frameParts.push(outer.toNonIndexed(), inner.toNonIndexed());
      const mat = mats.unique({ color: REAL_COLORS[i], roughness: 0.55, emissive: REAL_COLORS[i], emissiveIntensity: 0.3 });
      this.canvasMats.push(mat);
      const canvas = new THREE.Mesh(this.geo(new THREE.PlaneGeometry(2.0, 1.4)), mat);
      canvas.position.set(WALL_X + 0.42, 1.8, z); canvas.rotation.y = Math.PI / 2;
      canvas.name = 'museum-painting-' + i; this.group.add(canvas);
    }
    const merged = mergeGeometries(frameParts, false);
    frameParts.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(this.geo(merged), mats.std({ color: 0xb08d3e, roughness: 0.4, metalness: 0.7 }));
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private makeGuards() {
    for (let i = 0; i < 4; i++) {
      const female = i % 2 === 1;
      const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', female, () => 0.3 + i * 0.11));
      m.object.position.set(GUARD_X, 0, PAINT_Z[i]);
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      const coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false });
      const cone = new THREE.Mesh(
        this.geo(new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2)), coneMat);
      cone.position.set(GUARD_X, 0.08, PAINT_Z[i]); cone.renderOrder = 2;
      this.group.add(cone);
      this.guards.push({
        model: m, z: PAINT_Z[i], from: PAINT_Z[i] - 6, to: PAINT_Z[i] + 6,
        dir: i % 2 ? -1 : 1, yaw: -Math.PI / 2, pause: 0, speed: 1.5,
        seesPainting: [false, false, false, false], seesPlayer: false, warned: 0,
        cone, coneMat,
      });
    }
  }

  busy(): boolean { return this.active || this.getaway.on; }

  start() {
    if (this.active || this.disposed) return;
    this.active = true; this.timeLeft = RUN_TIME; this.swapped = 0; this.checkAcc = 0;
    for (const g of this.guards) { g.seesPainting = [false, false, false, false]; g.seesPlayer = false; }
    for (let i = 0; i < this.canvasMats.length; i++) { this.canvasMats[i].color.setHex(REAL_COLORS[i]); this.canvasMats[i].emissive.setHex(REAL_COLORS[i]); this.canvasMats[i].emissiveIntensity = 0.3; }
    this.crateBox.setVisible(false);
    this.ring.set(WALL_X + 1.5, 0.06, PAINT_Z[0], 2.2); this.ring.setColor(0xffd23f); this.ring.setVisible(true);
    for (const g of this.guards) g.cone.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'museum-swap', text: 'Swap 4 paintings in the guards blind moments, then get away' });
    this.game.hud.toast('MUSEUM SWAP', 'Hang the fake only when the cone is turned away');
  }

  private async begin() {
    if (this.active || this.disposed) return;
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      try {
        const pick = await dlg.play([
          { who: 'Marisol', text: 'Four real paintings, four fakes. Swap them while the guards back is turned. No broken windows.' },
          { who: 'player', text: 'And if a guard sees me?', choice: [{ label: 'Ten seconds and heat. Do it.', value: 'yes' }, { label: 'Not today', value: 'no' }] },
        ]);
        if (this.disposed || pick === 'no') return;
      } catch { /* fall through to a straight start */ }
    }
    this.start();
  }

  private nextIndex(): number {
    for (let i = 0; i < 4; i++) if (this.canvasMats[i].emissiveIntensity > 0) return i;
    return -1;
  }

  private swap(i: number) {
    if (!this.active) return;
    if (this.canvasMats[i].emissiveIntensity <= 0) return;
    for (const g of this.guards) {
      if (g.seesPainting[i]) {
        this.timeLeft -= 10;
        try { (this.game as any).wanted?.addHeat?.(15); } catch { /* wanted optional */ }
        this.game.hud.toast('GUARD SPOTTED THE SWAP', '-10 seconds, +15 heat');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(WALL_X, 1, PAINT_Z[i]) });
        if (this.timeLeft <= 0) { this.end(false, 'Out of time'); return; }
        return;
      }
    }
    const m = this.canvasMats[i];
    m.color.setHex(0x6a6a66); m.emissive.setHex(0x222222); m.emissiveIntensity = 0;
    this.swapped++;
    this.crateBox.setVisible(true);
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'museum swap' });
    this.game.hud.toast(`PAINTING SWAPPED ${this.swapped}/4`, `+${PAY.job} dollars - real one crated`);
    const nxt = this.nextIndex();
    if (nxt < 0) {
      if (!this.getaway.on) {
        this.ring.setVisible(false);
        for (const g of this.guards) g.cone.visible = false;
        this.setHud('');
        this.getaway.start(() => this.end(true, 'All four swapped'), () => this.end(false, 'The getaway failed'));
      }
      return;
    }
    this.ring.set(WALL_X + 1.5, 0.06, PAINT_Z[nxt], 2.2); this.ring.setColor(0xffd23f);
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.getaway.stop();
    this.active = false;
    this.ring.setVisible(false);
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'museum swap heist' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'museum-swap' });
      this.game.hud.toast('HEIST COMPLETE', `+${PAY.heist} dollars for all four paintings`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'museum-swap' });
      this.game.hud.toast('SWAP FAILED', why);
    }
    this.setHud('');
  }

  stop() { this.end(false, 'Called off'); }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private stepGuard(g: Guard, d: number, animate: boolean) {
    g.warned -= d;
    if (g.pause > 0) {
      g.pause -= d;
      g.yaw = -Math.PI / 2 + Math.sin(this.game.time * 0.7 + g.from) * 1.05;
    } else {
      g.z += g.dir * g.speed * d;
      if (g.z >= g.to || g.z <= g.from) { g.dir *= -1; g.z = Math.max(g.from, Math.min(g.to, g.z)); g.pause = 2.5; }
      else g.yaw = Math.atan2(0, g.dir);
    }
    g.model.object.position.set(GUARD_X, 0, g.z);
    g.model.object.rotation.y = g.yaw;
    g.cone.position.set(GUARD_X, 0.08, g.z);
    g.cone.rotation.y = g.yaw;
    if (animate) g.model.locomote(g.pause > 0 ? 0 : g.speed);
  }

  private coneCheck() {
    const p = this.game.player.position;
    for (const g of this.guards) {
      for (let i = 0; i < 4; i++) {
        const dx = WALL_X - GUARD_X, dz = PAINT_Z[i] - g.z;
        const dist = Math.hypot(dx, dz);
        const off = Math.atan2(dx, dz) - g.yaw;
        g.seesPainting[i] = dist < VIEW && Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF;
      }
      const dx = p.x - GUARD_X, dz = p.z - g.z;
      const dist = Math.hypot(dx, dz);
      const off = Math.atan2(dx, dz) - g.yaw;
      g.seesPlayer = dist < VIEW && Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF;
      g.coneMat.color.setHex(g.seesPlayer ? 0xff4433 : g.seesPainting.some(Boolean) ? 0xffc833 : 0x66ff99);
    }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= OPEN_H && hour < CLOSE_H;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const animate = dx * dx + dz * dz < 120 * 120;

    for (const g of this.guards) this.stepGuard(g, d, animate);
    if (animate) for (const g of this.guards) g.model.update(d);

    this.checkAcc += d;
    if (this.checkAcc >= 1) { this.checkAcc = 0; this.coneCheck(); }

    if (!this.active) {
      const atDesk = (p.x + 259) ** 2 + (p.z - CZ) ** 2 < 36;
      if (open && onFoot && atDesk) {
        (this.game as any).interact?.offer({
          id: 'museum-swap-start', x: -259, y: 1, z: CZ, r: 4, priority: 4,
          label: `Start museum swap - ${PAY.heist} dollars if all four swap`,
          act: () => { void this.begin(); },
        });
      }
      this.setHud(atDesk && open ? 'MUSEUM SWAP - 4 paintings, watch the guard cones' : '');
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(false, 'Out of time'); return; }
    const idx = this.nextIndex();
    if (idx < 0) {
      if (!this.getaway.on) {
        this.ring.setVisible(false);
        for (const g of this.guards) g.cone.visible = false;
        this.setHud('');
        this.getaway.start(() => this.end(true, 'All four swapped'), () => this.end(false, 'The getaway failed'));
      }
      return;
    }
    const pz = PAINT_Z[idx];
    this.blip.x = WALL_X + 1.5; this.blip.z = pz;
    this.game.frameBlips.push(this.blip);
    const watched = this.guards.some((g) => g.seesPainting[idx]);
    if (onFoot && (p.x - (WALL_X + 1.5)) ** 2 + (p.z - pz) ** 2 < 16) {
      (this.game as any).interact?.offer({
        id: 'museum-swap-painting', x: WALL_X + 1.5, y: 1.5, z: pz, r: 4, priority: 5, hold: 1.0,
        label: watched ? `Swap painting ${this.swapped + 1} of 4 - GUARD WATCHING` : `Swap painting ${this.swapped + 1} of 4 - blind moment`,
        act: () => this.swap(idx),
      });
    }
    this.setHud(`MUSEUM SWAP ${this.swapped}/4 - ${Math.ceil(this.timeLeft)}s - ${watched ? 'guard watching' : 'blind moment'} - ${Math.round(Math.hypot(p.x - WALL_X, p.z - pz))}m`);
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      swapped: this.swapped,
      guards: this.guards.length,
      timeLeft: Math.max(0, Math.round(this.timeLeft)),
      open: this.game.gfx.timeOfDay >= OPEN_H && this.game.gfx.timeOfDay < CLOSE_H,
    };
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.active = false;
    for (const g of this.guards) { this.group.remove(g.model.object); this.group.remove(g.cone); g.coneMat.dispose(); }
    this.guards.length = 0;
    for (const m of this.canvasMats) m.dispose();
    this.canvasMats.length = 0;
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.ring?.remove(); this.crateBox?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).museumSwap;
  }
}
