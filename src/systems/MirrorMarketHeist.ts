import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 1040, CZ = 120;
const NEAR = 300;
const RUN_S = 240;
const VIEW = 13, HALF = 0.55;
const DOORS: { x: number; z: number }[] = [
  { x: 1026, z: 120 }, { x: 1036, z: 120 }, { x: 1046, z: 120 }, { x: 1056, z: 120 },
];
const MIRROR_X = 1040, MIRROR_Z = 126;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _eye = new THREE.Vector3(), _you = new THREE.Vector3();

interface Guard {
  model: CharacterModel;
  x: number; z: number; yaw: number; tx: number; tz: number;
  pauseT: number; speed: number; alert: number; sees: boolean; punishCd: number;
  cone: THREE.Mesh; coneMat: THREE.MeshBasicMaterial; coneGeo: THREE.BufferGeometry;
}

export class MirrorMarketHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: MIRROR_X, z: MIRROR_Z, color: '#ff5fd2', size: 9 };
  private doorBatch!: InstBatch;
  private ring!: InstHandle;
  private orb!: InstHandle;
  private myGeos: THREE.BufferGeometry[] = [];
  private guards: Guard[] = [];

  private running = false;
  private briefing = false;
  private timeLeft = 0;
  private opened: boolean[] = [false, false, false, false];
  private openedCount = 0;
  private trueIdx = 0;
  private clueLeft = 0;
  private flashIdx = -1;
  private flashT = 0;
  private orbT = 0;
  private seeAcc = 0;
  private fakeHits = 0;

  constructor(private game: Game) {
    (game as any).mirrorMarketHeist = this;
    this.group.name = 'mirror-market-heist';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.makeGuards();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ff9fe4;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 0;
  }

  private merged(parts: { w: number; h: number; d: number; x: number; y: number; z: number }[], mat: THREE.Material): void {
    const geos: THREE.BufferGeometry[] = [];
    for (const p of parts) {
      const g = new THREE.BoxGeometry(p.w, p.h, p.d).toNonIndexed();
      g.translate(p.x, p.y, p.z);
      geos.push(g);
    }
    const geo = mergeGeometries(geos, false);
    geos.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private build() {
    const gy = this.ground(CX, CZ - 1.7);
    this.merged([
      { w: 44, h: 4.6, d: 0.5, x: CX, y: gy + 2.3, z: CZ - 1.7 },
      { w: 44, h: 0.35, d: 1.4, x: CX, y: gy + 4.75, z: CZ - 1.7 },
      { w: 44, h: 0.25, d: 1.2, x: CX, y: gy + 0.12, z: CZ - 0.7 },
    ], mats.std({ color: 0x17323a, roughness: 0.85 }));
    const frames: { w: number; h: number; d: number; x: number; y: number; z: number }[] = [];
    for (const d of DOORS) {
      frames.push(
        { w: 0.18, h: 2.6, d: 0.3, x: d.x - 0.7, y: gy + 1.3, z: d.z - 0.1 },
        { w: 0.18, h: 2.6, d: 0.3, x: d.x + 0.7, y: gy + 1.3, z: d.z - 0.1 },
        { w: 1.58, h: 0.18, d: 0.3, x: d.x, y: gy + 2.62, z: d.z - 0.1 },
        { w: 1.3, h: 0.12, d: 0.12, x: d.x, y: gy + 2.95, z: d.z - 0.05 },
      );
    }
    this.merged(frames, mats.std({ color: 0xc9a24b, roughness: 0.45, metalness: 0.7 }));
    this.doorBatch = inst.batch('box', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1.2, 2.4, 0.16) });
    DOORS.forEach((d, i) => {
      _m.makeTranslation(d.x, gy + 1.2, d.z - 0.05);
      this.doorBatch.setMatrixAt(i, _m);
      this.doorBatch.setColorAt(i, _c.setHex(0xbfe8ff));
      this.doorBatch.handles[i].setVisible(true);
    });
    this.ring = inst.add('ring', { x: CX, y: this.ground(CX, CZ) + 0.06, z: CZ, scale: 2, color: 0xff5fd2, owner: this.group, visible: false });
    this.orb = inst.add('orb', { x: CX, y: this.ground(CX, CZ) + 1.2, z: CZ, scale: 0.3, color: 0xffd23f, owner: this.group, visible: false });
    props.add(this.group, 'stall', { x: MIRROR_X, y: this.ground(MIRROR_X, MIRROR_Z), z: MIRROR_Z, text: 'MIRROR', color: 0xff5fd2 });
    props.add(this.group, 'neon', { x: CX, y: this.ground(CX, CZ - 0.4) + 4.2, z: CZ - 0.4, text: 'MIRROR', color: 0xff5fd2 });
    props.add(this.group, 'lamp', { x: CX - 21, y: this.ground(CX - 21, CZ + 1), z: CZ + 1 });
    props.add(this.group, 'lamp', { x: CX + 11, y: this.ground(CX + 11, CZ + 1), z: CZ + 1 });
    props.add(this.group, 'crates', { x: CX - 22, y: this.ground(CX - 22, CZ + 3.5), z: CZ + 3.5, rotY: 0.3, color: 0xff5fd2 });
    props.add(this.group, 'sign', { x: CX + 6, y: this.ground(CX + 6, CZ + 2.5), z: CZ + 2.5, rotY: Math.PI, text: 'MIRROR\nMARKET', color: 0xff5fd2 });
  }

  private makeGuards() {
    const spots = [
      { x: CX - 17, z: CZ + 1 }, { x: CX - 8, z: CZ + 2.5 }, { x: CX + 8, z: CZ + 1 }, { x: CX + 17, z: CZ + 2.5 },
    ];
    spots.forEach((s, i) => {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('police', i % 2 === 1, () => 0.15 + i * 0.17));
      m.object.position.set(s.x, this.ground(s.x, s.z), s.z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      const coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide });
      const coneGeo = new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
      const cone = new THREE.Mesh(coneGeo, coneMat);
      cone.position.set(s.x, this.ground(s.x, s.z) + 0.08, s.z); cone.rotation.y = i % 2 ? Math.PI : 0;
      cone.renderOrder = 2;
      this.group.add(cone);
      this.guards.push({
        model: m, x: s.x, z: s.z, yaw: i % 2 ? Math.PI : 0,
        tx: i % 2 ? CX - 20 : CX + 20, tz: s.z, pauseT: 1 + i * 0.7, speed: 1.5,
        alert: 0, sees: false, punishCd: 0, cone, coneMat, coneGeo,
      });
    });
  }

  private openNow(): boolean { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 2; }
  busy() { return this.running; }
  start() { this.startHeist(); }

  private async startViaDialogue() {
    if (this.running || this.briefing) return;
    const dlg = (this.game as any).dialogue;
    if (!dlg || typeof dlg.play !== 'function') { this.startHeist(); return; }
    this.briefing = true;
    try {
      const pick = await dlg.play([
        { who: 'Vex', text: 'Four mirrored doors. Only one is real. Check the mirror at the stall, then hit the true door before the guards sweep.' },
        { who: 'player', text: 'Fake doors cost me, right?', choice: [{ label: 'Show me the mirrors', value: 'yes' }, { label: 'Not tonight', value: 'no' }] },
      ]);
      if (!this.disposed && pick !== 'no') this.startHeist();
    } catch { if (!this.disposed) this.startHeist(); }
    this.briefing = false;
  }

  private pickTrue(): void {
    const left: number[] = [];
    for (let i = 0; i < 4; i++) if (!this.opened[i]) left.push(i);
    this.trueIdx = left.length ? left[Math.floor(Math.random() * left.length)] : 0;
  }

  private startHeist() {
    if (this.running) return;
    this.running = true;
    this.timeLeft = RUN_S;
    this.opened = [false, false, false, false];
    this.openedCount = 0;
    this.clueLeft = 0;
    this.flashIdx = -1; this.flashT = 0; this.orbT = 0; this.fakeHits = 0;
    this.pickTrue();
    DOORS.forEach((_, i) => {
      this.doorBatch.handles[i].setVisible(true);
      this.doorBatch.setColorAt(i, _c.setHex(0xbfe8ff));
    });
    this.ring.setVisible(false);
    this.orb.setVisible(false);
    this.blip.x = MIRROR_X; this.blip.z = MIRROR_Z;
    this.game.bus.emit('mission', { kind: 'start', id: 'mirror-market-heist', text: 'Open 4 true doors - check the mirror first' });
    this.game.hud.toast('MIRROR MARKET HEIST', 'Check the mirror, then open the true door. Fake doors cost 10 seconds and 15 heat');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  stop(pass: boolean) {
    if (!this.running) return;
    this.running = false;
    this.clueLeft = 0;
    this.ring.setVisible(false);
    this.orb.setVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: pass ? 'pass' : 'fail', id: 'mirror-market-heist' });
  }

  private checkMirror() {
    if (!this.running) return;
    this.clueLeft = 15;
    const d = DOORS[this.trueIdx];
    this.ring.set(d.x, this.ground(d.x, d.z + 1.2) + 0.06, d.z + 1.2, 2);
    this.ring.setColor(0xffd23f);
    this.ring.setVisible(true);
    this.doorBatch.setColorAt(this.trueIdx, _c.setHex(0xffd23f));
    this.blip.x = d.x; this.blip.z = d.z;
    this.game.hud.toast('MIRROR CLUE', `Door ${this.trueIdx + 1} is true - for 15 seconds`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
  }

  private tryDoor(i: number) {
    if (!this.running || this.opened[i]) return;
    if (i === this.trueIdx) {
      this.opened[i] = true;
      this.openedCount++;
      this.doorBatch.handles[i].setVisible(false);
      const d = DOORS[i];
      this.orb.set(d.x, this.ground(d.x, d.z + 0.6) + 1.4, d.z + 0.6, 0.3);
      this.orb.setColor(0xffd23f);
      this.orb.setVisible(true);
      this.orbT = 1.6;
      this.clueLeft = 0;
      this.ring.setVisible(false);
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'mirror market door' });
      this.game.hud.toast(`TRUE DOOR ${this.openedCount}/4`, `+${PAY.job} dollars - find the next true door`);
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'mirror-market-heist', text: `True door ${this.openedCount} of 4` });
      if (this.openedCount >= 4) {
        this.game.bus.emit('cash', { amount: PAY.heist, reason: 'mirror market heist' });
        this.game.hud.toast('MIRROR MARKET HEIST COMPLETE', `All 4 true doors - bonus +${PAY.heist} dollars`);
        this.stop(true);
        return;
      }
      this.pickTrue();
      this.blip.x = MIRROR_X; this.blip.z = MIRROR_Z;
      return;
    }
    this.fakeHits++;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    try { this.game.wanted?.addHeat?.(15); } catch { /* wanted optional */ }
    this.clueLeft = 0;
    this.ring.setVisible(false);
    this.blip.x = MIRROR_X; this.blip.z = MIRROR_Z;
    this.flashIdx = i; this.flashT = 0.6;
    this.doorBatch.setColorAt(i, _c.setHex(0xff3333));
    this.game.hud.toast('MIRRORED DOOR!', '-10 seconds, +15 heat - check the mirror first');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_002.ogg', { volume: 0.5 });
  }

  private punishGuard(g: Guard) {
    if (g.punishCd > 0) return;
    g.punishCd = 6;
    g.alert = 0.35;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    try { this.game.wanted?.addHeat?.(30); } catch { /* wanted optional */ }
    this.game.hud.toast('GUARD SAW YOU', '-10 seconds, +30 heat - break line of sight');
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'mirror-market-heist', text: 'Guard spotted you' });
  }

  private moveGuard(g: Guard, dt: number, camDist: number) {
    g.punishCd = Math.max(0, g.punishCd - dt);
    let speed = 0;
    if (g.pauseT > 0) {
      g.pauseT -= dt;
      g.yaw += Math.sin(this.game.time * 0.9 + g.x) * dt * 1.1;
    } else {
      const dx = g.tx - g.x, dz = g.tz - g.z, d = Math.hypot(dx, dz);
      if (d < 1.2) {
        g.tx = g.tx < CX ? CX + 20 : CX - 20;
        g.pauseT = 2.5 + (g.x % 3);
      } else {
        speed = g.speed;
        const want = Math.atan2(dx, dz);
        let off = want - g.yaw;
        while (off > Math.PI) off -= Math.PI * 2;
        while (off < -Math.PI) off += Math.PI * 2;
        g.yaw += off * Math.min(1, dt * 6);
        g.x += Math.sin(g.yaw) * speed * dt;
        g.z += Math.cos(g.yaw) * speed * dt;
      }
    }
    if (camDist < 120) {
      g.model.object.position.set(g.x, this.ground(g.x, g.z), g.z);
      g.model.object.rotation.y = g.yaw;
      g.model.locomote(speed);
      g.model.update(dt);
    }
    g.cone.position.set(g.x, this.ground(g.x, g.z) + 0.08, g.z);
    g.cone.rotation.y = g.yaw;
  }

  private checkCones() {
    const p = this.game.player.position;
    for (const g of this.guards) {
      const dx = p.x - g.x, dz = p.z - g.z, dist = Math.hypot(dx, dz);
      let inCone = false;
      if (dist < VIEW && dist > 0.5) {
        const off = Math.atan2(dx, dz) - g.yaw;
        inCone = Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF;
      }
      g.sees = false;
      if (inCone) {
        try { g.sees = los(this.game, _eye.set(g.x, 1.6, g.z), _you.set(p.x, p.y + 0.6, p.z)); }
        catch { g.sees = true; }
      }
    }
  }

  private offer() {
    const p = this.game.player.position;
    if (this.game.dead || this.game.player.vehicle) return;
    const near = (x: number, z: number, r: number) => (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;
    if (!this.running) {
      if (!near(CX, CZ, 10)) return;
      if (!this.openNow()) {
        this.setHud('MIRROR MARKET  20:00-02:00');
        (this.game as any).interact?.offer({
          id: 'mirror-market-closed', x: CX, y: this.ground(CX, CZ) + 1, z: CZ, r: 8, priority: 3,
          label: 'Mirror Market Heist - closed, opens 20:00',
          act: () => this.game.hud.toast('CLOSED', 'Mirror Market Heist runs 20:00-02:00'),
        });
        return;
      }
      this.setHud('');
      (this.game as any).interact?.offer({
        id: 'mirror-market-start', x: CX, y: this.ground(CX, CZ) + 1, z: CZ, r: 8, priority: 5,
        label: `Mirror Market Heist - 4 doors, up to ${PAY.heist} dollars`,
        act: () => this.startViaDialogue(),
      });
      return;
    }
    if (near(MIRROR_X, MIRROR_Z, 3.5)) {
      (this.game as any).interact?.offer({
        id: 'mirror-market-mirror', x: MIRROR_X, y: this.ground(MIRROR_X, MIRROR_Z) + 1, z: MIRROR_Z, r: 3.5, priority: 5, hold: 1.5,
        label: 'Check the mirror - reveal the true door',
        act: () => this.checkMirror(),
      });
    }
    DOORS.forEach((d, i) => {
      if (this.opened[i]) return;
      if (near(d.x, d.z, 3.5)) {
        (this.game as any).interact?.offer({
          id: `mirror-market-door-${i}`, x: d.x, y: this.ground(d.x, d.z) + 1, z: d.z, r: 3.5, priority: 5,
          label: `Try door ${i + 1}${this.clueLeft > 0 && i === this.trueIdx ? ' (mirror says TRUE)' : ''}`,
          act: () => this.tryDoor(i),
        });
      }
    });
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const camDist = Math.sqrt(dx * dx + dz * dz);
    for (const g of this.guards) this.moveGuard(g, dt, camDist);

    if (this.flashT > 0) {
      this.flashT -= dt;
      if (this.flashT <= 0 && this.flashIdx >= 0) {
        this.doorBatch.setColorAt(this.flashIdx, _c.setHex(0xbfe8ff));
        this.flashIdx = -1;
      }
    }
    if (this.orbT > 0) {
      this.orbT -= dt;
      if (this.orbT <= 0) this.orb.setVisible(false);
    }
    if (!this.running) {
      if (!((this.game.player.position.x - CX) ** 2 + (this.game.player.position.z - CZ) ** 2 < 100)) this.setHud('');
      this.offer();
      return;
    }
    this.game.frameBlips.push(this.blip);
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) {
      this.timeLeft = 0;
      this.game.hud.toast('TIME UP', `${this.openedCount} of 4 true doors opened`);
      this.stop(false);
      return;
    }
    if (this.clueLeft > 0) {
      this.clueLeft -= dt;
      if (this.clueLeft <= 0) {
        this.ring.setVisible(false);
        this.doorBatch.setColorAt(this.trueIdx, _c.setHex(0xbfe8ff));
        this.blip.x = MIRROR_X; this.blip.z = MIRROR_Z;
      }
    }
    this.seeAcc += dt;
    if (this.seeAcc >= 0.2) { this.seeAcc = 0; this.checkCones(); }
    const p = this.game.player;
    for (const g of this.guards) {
      const rate = g.sees ? (p.crouch ? 0.7 : 1.6) * (1.3 - Math.hypot(p.position.x - g.x, p.position.z - g.z) / VIEW) : -0.5;
      g.alert = Math.max(0, Math.min(1, g.alert + rate * dt));
      g.coneMat.color.setHex(g.alert > 0.6 ? 0xff4433 : g.alert > 0.05 ? 0xffc833 : 0x66ff99);
      if (g.alert >= 1) this.punishGuard(g);
    }
    this.offer();
    this.setHud(`MIRROR MARKET  Door ${this.openedCount}/4  ${Math.ceil(this.timeLeft)}s  ${this.clueLeft > 0 ? `Mirror clue ${Math.ceil(this.clueLeft)}s - door ${this.trueIdx + 1}` : 'Check the mirror'}  Fakes ${this.fakeHits}`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, opened: this.openedCount,
      trueIdx: this.trueIdx, clueLeft: this.clueLeft, timeLeft: this.timeLeft,
      fakeHits: this.fakeHits, guards: this.guards.length, open: this.openNow(),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.clueLeft = 0;
    this.game.gfx.scene.remove(this.group);
    this.doorBatch?.dispose();
    this.ring?.remove();
    this.orb?.remove();
    for (const g of this.guards) { g.coneGeo.dispose(); g.coneMat.dispose(); }
    for (const g of this.myGeos) g.dispose();
    this.guards.length = 0;
    this.hud?.remove();
    delete (this.game as any).mirrorMarketHeist;
  }
}
