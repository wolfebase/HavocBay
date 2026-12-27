import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 224, CZ = -825, GY = 16.2;
const PF = { x: 212, z: -825 }; // your fort wall
const EF = { x: 236, z: -825 }; // enemy fort wall
const NEAR = 300, RUN_T = 300, PACK_T = 2, POOL = 10;

interface Shot { on: boolean; fromPlayer: boolean; x: number; y: number; z: number; vx: number; vy: number; vz: number; life: number; }
interface Defender { m: CharacterModel; homeX: number; homeZ: number; x: number; z: number; down: number; hitOnce: boolean; throwT: number; }

const _m = new THREE.Matrix4();

export class SnowballFortWar implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private left = 0;
  private aim = Math.PI / 2;
  private myBlocks: InstHandle[] = [];
  private foeBlocks: InstHandle[] = [];
  private myLeft = 5;
  private foeLeft = 5;
  private myHits = 0; // chips dealt to the enemy fort
  private scorePaid = false;
  private defenders: Defender[] = [];
  private shots: Shot[] = [];
  private shotHandles: InstHandle[] = [];
  private arrow: InstHandle;
  private startRing: InstHandle;
  private blip: Blip = { x: PF.x, z: PF.z, color: '#7ec8ff', size: 9 };

  constructor(private game: Game) {
    (game as any).snowballFortWar = this;
    this.group.name = 'snowball-fort-war';
    game.gfx.scene.add(this.group);
    this.build();
    this.startRing = inst.add('ring', { x: PF.x, y: GY + 0.06, z: PF.z, scale: 5, color: 0x7ec8ff, owner: this.group });
    this.arrow = inst.add('arrow', { x: PF.x, y: GY + 1.2, z: PF.z, scale: 1, color: 0xffe27a, owner: this.group });
    this.arrow.setVisible(false);
    for (let i = 0; i < POOL; i++) {
      const h = inst.add('sphere', { x: 0, y: -100, z: 0, scale: 0.32, color: 0xffffff, owner: this.group });
      h.setVisible(false);
      this.shotHandles.push(h);
      this.shots.push({ on: false, fromPlayer: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0 });
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#cfe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.makeDefenders();
  }

  private build() {
    const snow: THREE.BufferGeometry[] = [];
    const trim: THREE.BufferGeometry[] = [];
    const bx = (w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      return g;
    };
    const sph = (r: number, x: number, y: number, z: number, sx: number, sy: number, sz: number) => {
      const g = new THREE.SphereGeometry(r, 10, 8).toNonIndexed();
      g.scale(sx, sy, sz);
      g.translate(x, y, z);
      return g;
    };
    // fort berms + back walls (the 5 chip-able blocks are inst handles, not merged)
    for (const fx of [PF.x, EF.x]) {
      snow.push(bx(1.2, 0.7, 8.6, fx, GY + 0.35, CZ));
      snow.push(bx(0.8, 2.4, 1.1, fx + (fx === PF.x ? -1.6 : 1.6), GY + 1.2, CZ - 3.4));
      snow.push(bx(0.8, 2.4, 1.1, fx + (fx === PF.x ? -1.6 : 1.6), GY + 1.2, CZ + 3.4));
      snow.push(sph(1, fx + (fx === PF.x ? -1 : 1), GY + 0.4, CZ, 1.4, 0.55, 2.2));
    }
    // 4 snowball piles
    const piles: Array<[number, number]> = [[208, -831], [218, -819], [230, -831], [240, -819]];
    for (const [x, z] of piles) {
      snow.push(sph(1, x, GY + 0.35, z, 1.5, 0.7, 1.5));
      snow.push(sph(0.55, x + 0.8, GY + 0.3, z + 0.5, 1, 0.6, 1));
      snow.push(sph(0.45, x - 0.7, GY + 0.25, z - 0.6, 1, 0.55, 1));
    }
    // ground snow apron in two strips (flat paint only, never over a road: this is open field)
    snow.push(bx(34, 0.12, 16, CX, GY + 0.03, CZ));
    // flags + trim boards
    trim.push(bx(0.12, 3.4, 0.12, PF.x - 1.6, GY + 1.7, CZ));
    trim.push(bx(0.12, 3.4, 0.12, EF.x + 1.6, GY + 1.7, CZ));
    trim.push(bx(1.5, 0.8, 0.08, PF.x - 1.6, GY + 3.2, CZ));
    trim.push(bx(1.5, 0.8, 0.08, EF.x + 1.6, GY + 3.2, CZ));
    trim.push(bx(8.6, 0.35, 0.35, PF.x, GY + 2.45, CZ - 4.4));
    trim.push(bx(8.6, 0.35, 0.35, EF.x, GY + 2.45, CZ + 4.4));
    const snowGeo = mergeGeometries(snow, false);
    if (snowGeo) {
      const m = new THREE.Mesh(snowGeo, mats.std({ color: 0xeaf4ff, roughness: 0.95 }));
      m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
      snow.forEach((g) => g.dispose());
    }
    const trimGeo = mergeGeometries(trim, false);
    if (trimGeo) {
      const m = new THREE.Mesh(trimGeo, mats.std({ color: 0x3a7bd5, roughness: 0.7 }));
      m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
      trim.forEach((g) => g.dispose());
    }
    props.add(this.group, 'stall', { x: 210, z: -818, rotY: 0.3, text: 'SNOW FORT\nWAR', color: 0x35a8ff });
    props.add(this.group, 'lamp', { x: 220, z: -833 });
    props.add(this.group, 'lamp', { x: 229, z: -817 });
    props.add(this.group, 'floodlight', { x: 224, z: -812, rotY: Math.PI });
    // 5 blocks per fort: top row first so chips take the roof before the base
    const offsets: Array<[number, number]> = [[-1.35, 1.65], [1.35, 1.65], [-2.7, 0.55], [0, 0.55], [2.7, 0.55]];
    for (const [dz, dy] of offsets) {
      this.myBlocks.push(inst.add('box', { x: PF.x, y: GY + dy, z: CZ + dz, sx: 2.4, sy: 1.0, sz: 0.7, color: 0xcfe6ff, owner: this.group }));
      this.foeBlocks.push(inst.add('box', { x: EF.x, y: GY + dy, z: CZ + dz, sx: 2.4, sy: 1.0, sz: 0.7, color: 0xffd9d0, owner: this.group }));
    }
  }

  private makeDefenders() {
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.3 + i * 0.13));
      const z = CZ - 3 + i * 2;
      m.object.position.set(EF.x + 2.2, GY, z);
      m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.defenders.push({ m, homeX: EF.x + 2.2, homeZ: z, x: EF.x + 2.2, z, down: 0, hitOnce: false, throwT: 2 + i * 1.1 });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private start() {
    if (this.running) return;
    if (!charge(this.game, PAY.petty, 'snow fort entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry fee`);
      return;
    }
    this.running = true; this.left = RUN_T; this.aim = Math.PI / 2;
    this.myLeft = 5; this.foeLeft = 5; this.myHits = 0; this.scorePaid = false;
    for (const h of this.myBlocks) h.setVisible(true);
    for (const h of this.foeBlocks) h.setVisible(true);
    for (const d of this.defenders) { d.down = 0; d.hitOnce = false; d.x = d.homeX; d.z = d.homeZ; d.m.object.position.set(d.x, GY, d.z); }
    this.game.bus.emit('mission', { kind: 'start', id: 'snowball-fort-war', text: 'Snowball fort war' });
    this.game.hud.toast('SNOWBALL FORT WAR', 'Pack, aim and chip their wall');
    this.setHud('');
  }

  private end(win: boolean, why: string) {
    if (!this.running) return;
    this.running = false;
    this.arrow.setVisible(false);
    for (const s of this.shots) s.on = false;
    for (const h of this.shotHandles) h.setVisible(false);
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'snow fort war win' });
      this.game.hud.toast('FORT TAKEN', `+${PAY.job} dollars - ${why}`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'snowball-fort-war' });
    } else {
      this.game.hud.toast('FORT LOST', why);
      this.game.bus.emit('mission', { kind: 'fail', id: 'snowball-fort-war' });
    }
    this.setHud('');
  }

  stop() { this.end(false, 'War called off'); }

  busy() { return this.running; }

  private fire(fromPlayer: boolean, x: number, y: number, z: number, dirX: number, dirZ: number, speed: number, vy: number) {
    for (let i = 0; i < POOL; i++) {
      const s = this.shots[i];
      if (s.on) continue;
      s.on = true; s.fromPlayer = fromPlayer; s.x = x; s.y = y; s.z = z;
      s.vx = dirX * speed; s.vz = dirZ * speed; s.vy = vy; s.life = 4;
      this.shotHandles[i].set(x, y, z, 1);
      this.shotHandles[i].setVisible(true);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.35, position: new THREE.Vector3(x, y, z) });
      return;
    }
  }

  private throwPlayer() {
    if (!this.running) return;
    const p = this.game.player.position;
    this.fire(true, p.x, p.y + 1.6, p.z, Math.sin(this.aim), Math.cos(this.aim), 24, 4.5);
  }

  private chip(blocks: InstHandle[], left: number, who: string) {
    if (left <= 0) return;
    const h = blocks[5 - left];
    if (h) h.setVisible(false);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(PF.x, GY + 1.5, CZ) });
    if (who === 'foe') {
      this.foeLeft--; this.myHits++;
      this.game.hud.toast('FORT CHIPPED', `Their wall ${this.foeLeft}/5 left`);
      if (this.myHits >= 3 && !this.scorePaid) {
        this.scorePaid = true;
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'first to three fort hits' });
        this.game.hud.toast('FIRST TO THREE', `+${PAY.score} dollars`);
      }
      if (this.foeLeft <= 0) this.end(true, 'their wall is rubble');
    } else {
      this.myLeft--;
      this.game.hud.toast('YOUR WALL CHIPPED', `Your wall ${this.myLeft}/5 left`);
      if (this.myLeft <= 0) this.end(false, 'your wall fell');
    }
  }

  private stepShots(d: number) {
    for (let i = 0; i < POOL; i++) {
      const s = this.shots[i];
      if (!s.on) continue;
      s.life -= d;
      s.vy -= 14 * d;
      const px = s.x;
      s.x += s.vx * d; s.y += s.vy * d; s.z += s.vz * d;
      let dead = s.life <= 0 || s.y < GY + 0.15;
      if (!dead && s.fromPlayer) {
        for (const df of this.defenders) {
          if (df.down > 0) continue;
          if ((s.x - df.x) ** 2 + (s.z - df.z) ** 2 < 1.2 && s.y < GY + 2.2) {
            df.down = 5; df.hitOnce = true;
            df.m.object.position.set(df.x, GY, df.z + 1.2);
            this.game.bus.emit('cash', { amount: PAY.petty, reason: 'defender hit' });
            this.game.hud.toast('DEFENDER HIT', `+${PAY.petty} dollars`);
            dead = true;
            break;
          }
        }
        if (!dead && px < EF.x - 0.35 && s.x >= EF.x - 0.35 && Math.abs(s.z - CZ) <= 4.4 && s.y < GY + 2.5) {
          this.chip(this.foeBlocks, this.foeLeft, 'foe');
          dead = true;
        }
      } else if (!dead) {
        if (px > PF.x + 0.35 && s.x <= PF.x + 0.35 && Math.abs(s.z - CZ) <= 4.4 && s.y < GY + 2.5) {
          this.chip(this.myBlocks, this.myLeft, 'mine');
          dead = true;
        } else {
          const p = this.game.player.position;
          if (this.myLeft < 2 && (s.x - p.x) ** 2 + (s.z - p.z) ** 2 < 1.4 && s.y < p.y + 2.2) {
            this.game.hud.toast('HIT', 'Your wall is down - pack slower, aim better');
            dead = true;
          }
        }
      }
      if (dead) { s.on = false; this.shotHandles[i].setVisible(false); }
      else this.shotHandles[i].set(s.x, s.y, s.z, 1);
    }
  }

  private stepEnemies(d: number) {
    const p = this.game.player.position;
    for (const df of this.defenders) {
      if (df.down > 0) {
        df.down -= d;
        if (df.down <= 0) { df.x = df.homeX; df.z = df.homeZ; df.m.object.position.set(df.x, GY, df.z); }
        continue;
      }
      df.throwT -= d;
      // shuffle a little behind the wall so shots are not all from one spot
      df.z += Math.sin(this.game.time * 0.7 + df.homeZ) * 0.12 * d;
      df.m.object.position.set(df.x, GY, df.z);
      if (df.throwT > 0) continue;
      df.throwT = 3.2 + Math.random() * 2.2;
      const exposed = this.myLeft < 2 || p.x > PF.x + 1.5;
      if (exposed && Math.random() < 0.55) {
        const dx = p.x - df.x, dz = p.z - df.z, len = Math.hypot(dx, dz) || 1;
        this.fire(false, df.x, GY + 1.6, df.z, dx / len, dz / len, 20, 4);
      } else {
        const tz = CZ + (Math.random() * 6 - 3);
        const dx = PF.x - df.x, dz = tz - df.z, len = Math.hypot(dx, dz) || 1;
        this.fire(false, df.x, GY + 1.6, df.z, dx / len, dz / len, 21, 4.5);
      }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= 9 && hour < 17;
    if (!this.running) {
      this.startRing.setVisible(open && !this.game.player.vehicle && !this.game.dead);
      if (open && !this.game.player.vehicle && !this.game.dead && (p.x - PF.x) ** 2 + (p.z - PF.z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'snowball-fort-war-start', x: PF.x, y: GY + 1, z: PF.z, r: 6, priority: 4,
          label: `Start fort war - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
      }
      for (const df of this.defenders) df.m.update(d);
      return;
    }

    this.left -= d;
    if (this.left <= 0) { this.end(false, 'Time up - their wall stands'); return; }
    if (Math.hypot(p.x - CX, p.z - CZ) > 45 || this.game.dead) { this.end(false, 'You left the field'); return; }
    this.game.frameBlips.push(this.blip);

    // A/D (stick too) aims the throw; exposed forts pack slower.
    this.aim += this.game.input.axis('KeyA', 'KeyD') * 1.7 * d;
    const packT = this.myLeft < 2 ? PACK_T * 2 : PACK_T;
    this.arrow.set(p.x + Math.sin(this.aim) * 4, p.y + 1.1, p.z + Math.cos(this.aim) * 4, 1);
    this.arrow.setVisible(true);
    this.startRing.setVisible(false);
    if (!this.game.player.vehicle && (p.x - PF.x) ** 2 + (p.z - PF.z) ** 2 < 144) {
      (this.game as any).interact?.offer({
        id: 'snowball-fort-war-throw', x: PF.x, y: GY + 1, z: PF.z, r: 12, priority: 5,
        hold: packT, label: packT > PACK_T ? 'Hold to pack slow (exposed) and throw' : 'Hold to pack and throw',
        act: () => this.throwPlayer(),
      });
    }
    const allDown = this.defenders.every((df) => df.hitOnce);
    if (allDown) { this.end(true, 'all four defenders hit'); return; }
    this.setHud(`FORT WAR ${Math.ceil(this.left)}s - Their wall ${this.foeLeft}/5, yours ${this.myLeft}/5`);
    this.stepShots(d);
    this.stepEnemies(d);
    for (const df of this.defenders) df.m.update(d);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, foeLeft: this.foeLeft, myLeft: this.myLeft, left: Math.ceil(this.left) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.startRing.remove();
    this.arrow.remove();
    for (const h of this.myBlocks) h.remove();
    for (const h of this.foeBlocks) h.remove();
    for (const h of this.shotHandles) h.remove();
    this.hud?.remove();
    delete (this.game as any).snowballFortWar;
  }
}
