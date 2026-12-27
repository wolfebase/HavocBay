import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { groundY } from '../ai/PedTypes';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -575, CZ = 1858;
const NEAR = 300;
const RUN_TIME = 240;
const WINDOW = 4;
const NEED = 5;
const PED_Z = [-24, -12, 0, 12, 24];
const _m = new THREE.Matrix4();

interface Target {
  model: CharacterModel;
  x: number; z: number; y: number;
  yaw: number;
  lookT: number;
  window: number;
  distCd: number;
  liftCd: number;
  done: boolean;
  ring: InstHandle;
  purse: InstHandle;
}

export class DistractionLift implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private targets: Target[] = [];
  private coneBatch: ReturnType<typeof inst.batch> | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private doneCount = 0;
  private faceAcc = 0;
  private bottle: { t: number; fx: number; fy: number; fz: number; tx: number; ty: number; tz: number } | null = null;
  private bottleH: InstHandle | null = null;

  constructor(private game: Game) {
    (game as any).distractionLift = this;
    this.group.name = 'distraction-lift';
    this.group.userData.hero = true;
    this.game.gfx.scene.add(this.group);
    this.build();
    this.spawnPeds();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.stop(false); });
  }

  private build() {
    props.add(this.group, 'stall', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'LIFT CREW', color: 0xffd23f });
    props.add(this.group, 'neon', { x: CX + 2.2, y: groundY(CX + 2.2, CZ - 5.8) + 4.2, z: CZ - 5.8, rotY: Math.PI / 2, text: 'LIFT', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX, z: CZ - 9, rotY: Math.PI / 2 });
    props.add(this.group, 'lamp', { x: CX, z: CZ + 9, rotY: Math.PI / 2 });
    props.add(this.group, 'bench', { x: CX - 1.5, z: CZ + 5, rotY: Math.PI / 2 });
    props.add(this.group, 'crates', { x: CX - 1.5, z: CZ - 4, rotY: 0.3 });
    this.coneBatch = inst.batch(prop('coneUnit'), 6, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35), color: 0xff7722 });
    for (let i = 0; i < 6; i++) {
      const x = CX - 2.2 + (i % 2) * 0.6;
      const z = CZ - 30 + i * 12;
      _m.makeTranslation(x, groundY(x, z), z);
      this.coneBatch.setMatrixAt(i, _m);
    }
    this.bottleH = inst.add('sphere', { x: CX, y: groundY(CX, CZ) + 1.2, z: CZ, scale: 0.09, color: 0x9be15d, owner: this.group, visible: false });
  }

  private spawnPeds() {
    for (let i = 0; i < NEED; i++) {
      const female = i % 2 === 1;
      const model = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      model.applyLook(randomLook('casual', female, () => 0.15 + i * 0.13));
      const z = CZ + PED_Z[i];
      const y = groundY(CX, z);
      model.object.position.set(CX, y, z);
      model.object.rotation.y = i % 2 ? Math.PI / 2 : -Math.PI / 2;
      model.whenReady.then(() => { if (!this.disposed) model.play('idle', 0); }).catch(() => {});
      this.group.add(model.object);
      this.targets.push({
        model, x: CX, z, y, yaw: model.object.rotation.y,
        lookT: 1 + i * 0.7, window: 0, distCd: 0, liftCd: 0, done: false,
        ring: inst.add('ring', { x: CX, y: y + 0.05, z, scale: 1.2, color: 0x66ff99, owner: this.group, visible: false }),
        purse: inst.add('box', { x: CX + 0.45, y: y + 1.0, z, sx: 0.32, sy: 0.24, sz: 0.16, color: 0xb84a9e, owner: this.group }),
      });
    }
  }

  busy(): boolean { return this.running; }

  start() {
    if (this.running || this.disposed) return;
    if (this.game.player.vehicle || this.game.dead) return;
    const h = this.game.gfx.timeOfDay;
    if (h < 10 || h >= 18) { this.game.hud.toast('LIFT CREW CLOSED', 'Open 10:00 to 18:00'); return; }
    for (const t of this.targets) {
      t.done = false; t.window = 0; t.distCd = 0; t.liftCd = 0;
      t.purse.setVisible(true);
      t.ring.setVisible(false);
    }
    this.running = true; this.timeLeft = RUN_TIME; this.doneCount = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'distraction-lift', text: 'Turn 5 peds, lift from behind' });
    this.game.hud.toast('LIFT RUN', `Turn ${NEED} peds - 4 minutes`);
  }

  stop(ok: boolean) {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    for (const t of this.targets) { t.window = 0; t.ring.setVisible(false); }
    if (ok) this.game.bus.emit('mission', { kind: 'pass', id: 'distraction-lift' });
    else this.game.bus.emit('mission', { kind: 'fail', id: 'distraction-lift' });
  }

  private endRun() {
    if (this.doneCount >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'distraction lift gig' });
      this.game.hud.toast('GIG BANKED', `+${PAY.gig} dollars - all 5 lifted`);
    } else {
      this.game.hud.toast('RUN OVER', `${this.doneCount} of ${NEED} lifted`);
    }
    this.stop(this.doneCount >= NEED);
  }

  private distract(t: Target) {
    const p = this.game.player.position;
    const dx = t.x - p.x, dz = t.z - p.z;
    const d = Math.hypot(dx, dz);
    if (d > 9 || t.distCd > 0 || t.done || !this.running) return;
    t.distCd = 6;
    t.window = WINDOW;
    // Turn away from the player: the ped looks at the noise behind them.
    t.yaw = Math.atan2(dx, dz) + Math.PI;
    t.model.object.rotation.y = t.yaw;
    try { modelPlayHit(t); } catch { /* not ready yet */ }
    this.bottle = { t: 0, fx: p.x, fy: p.y + 1.4, fz: p.z, tx: t.x, ty: t.y + 1.3, tz: t.z };
    this.bottleH?.setVisible(true);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(t.x, t.y + 1.3, t.z) });
    this.game.hud.toast('TURNED', 'Get behind them - 4 seconds');
  }

  private lift(t: Target) {
    if (!this.running || t.done || t.liftCd > 0) return;
    const p = this.game.player.position;
    const dx = p.x - t.x, dz = p.z - t.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 1.6) return;
    // Ped forward is +Z rotated by yaw.
    const fx = Math.sin(t.yaw), fz = Math.cos(t.yaw);
    const facing = (dx * fx + dz * fz) / (dist || 1);
    const behind = facing < -0.2;
    if (t.window > 0 && behind) {
      t.done = true; t.window = 0; this.doneCount++;
      t.ring.setColor(0x3cdc5a); t.ring.setVisible(true);
      t.purse.setVisible(false);
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'purse lift' });
      this.game.hud.toast('PURSE LIFTED', `+${PAY.job} dollars - ${this.doneCount} of ${NEED}`);
      if (this.doneCount >= NEED) this.endRun();
      return;
    }
    if (facing > 0.2) {
      t.liftCd = 3;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      try { this.game.wanted?.addHeat(20); } catch { /* wanted not ready */ }
      t.yaw = Math.atan2(dx, dz);
      t.model.object.rotation.y = t.yaw;
      this.game.hud.toast('CAUGHT FACING YOU', '-10 seconds, heat up');
      if (this.timeLeft <= 0) this.endRun();
      return;
    }
    t.liftCd = 2;
    this.game.hud.toast('NOT TURNED', 'Distract them first, then slip behind');
  }

  private stepFace(dt: number) {
    this.faceAcc += dt;
    if (this.faceAcc < 0.2) return;
    this.faceAcc = 0;
    const p = this.game.player.position;
    for (const t of this.targets) {
      if (!this.running || t.done || t.window <= 0) continue;
      const dx = p.x - t.x, dz = p.z - t.z;
      if (dx * dx + dz * dz > 36) continue; // only near a ped
      const fx = Math.sin(t.yaw), fz = Math.cos(t.yaw);
      const facing = (dx * fx + dz * fz) / (Math.hypot(dx, dz) || 1);
      if (facing > 0.5) {
        t.window = 0;
        this.game.hud.toast('THEY TURNED BACK', 'Window gone - distract again');
      }
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;

    // Ambient life: idle peds shift their look-around every few seconds.
    for (const t of this.targets) {
      t.distCd = Math.max(0, t.distCd - d);
      t.liftCd = Math.max(0, t.liftCd - d);
      if (this.running && t.window > 0) {
        t.window -= d;
        if (t.window <= 0) {
          t.window = 0;
          t.ring.setVisible(false);
          this.game.hud.toast('WINDOW GONE', 'Distract again');
        } else {
          t.ring.setVisible(true);
          const pulse = 1.1 + Math.sin(this.game.time * 10) * 0.15;
          t.ring.set(CX, t.y + 0.05, t.z, pulse);
          t.ring.setColor(t.window < 1.5 ? 0xffc833 : 0x3cdc5a);
        }
      } else if (!t.done && !this.running) {
        t.lookT -= d;
        if (t.lookT <= 0) {
          t.lookT = 2 + (t.x * 0.7 + t.z) % 2;
          t.yaw += (Math.random() - 0.5) * 1.2;
          t.model.object.rotation.y = t.yaw;
        }
      }
      if (cam.x - t.x < 130 && cam.z - t.z < 130 && cam.x - t.x > -130 && cam.z - t.z > -130) {
        try { t.model.update(d); } catch { /* not ready */ }
      }
    }

    // Thrown bottle arc.
    if (this.bottle && this.bottleH) {
      this.bottle.t += d / 0.45;
      const b = this.bottle;
      if (b.t >= 1) { this.bottle = null; this.bottleH.setVisible(false); }
      else {
        this.bottleH.set(
          b.fx + (b.tx - b.fx) * b.t,
          b.fy + (b.ty - b.fy) * b.t + Math.sin(b.t * Math.PI) * 1.2,
          b.fz + (b.tz - b.fz) * b.t,
          0.09,
        );
      }
    }

    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.endRun(); return; }
      this.stepFace(d);
      // One blip on the nearest un-lifted ped.
      const p = this.game.player.position;
      let best: Target | null = null, bd = Infinity;
      for (const t of this.targets) {
        if (t.done) continue;
        const dd = (p.x - t.x) ** 2 + (p.z - t.z) ** 2;
        if (dd < bd) { bd = dd; best = t; }
      }
      if (best) { this.blip.x = best.x; this.blip.z = best.z; this.game.frameBlips.push(this.blip); }
      this.setHud(`LIFT ${this.doneCount}/${NEED} - ${Math.ceil(this.timeLeft)}s`);
    } else {
      this.setHud('');
      this.blip.x = CX; this.blip.z = CZ;
      this.game.frameBlips.push(this.blip);
    }

    const player = this.game.player;
    if (this.game.dead || player.vehicle) return;

    // Start offer at the stall, daytime only.
    const h = this.game.gfx.timeOfDay;
    if (!this.running && h >= 10 && h < 18) {
      const p = player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'distraction-lift-start', x: CX, y: groundY(CX, CZ) + 1, z: CZ, r: 6, priority: 3,
          label: `Start lift run - ${NEED} peds, 4 min`,
          act: () => this.start(),
        });
      }
    }

    if (!this.running) return;
    // Nearest target offers: distract from range, lift from behind up close.
    let nearest: Target | null = null, nd = Infinity;
    for (const t of this.targets) {
      if (t.done) continue;
      const dd = (player.position.x - t.x) ** 2 + (player.position.z - t.z) ** 2;
      if (dd < nd) { nd = dd; nearest = t; }
    }
    if (!nearest) return;
    const ndist = Math.sqrt(nd);
    if (ndist <= 1.6) {
      (this.game as any).interact?.offer({
        id: 'distraction-lift-lift', x: nearest.x, y: groundY(nearest.x, nearest.z) + 1, z: nearest.z, r: 1.6, priority: 6,
        label: nearest.window > 0 ? 'Lift the purse!' : 'Lift the purse',
        act: () => this.lift(nearest!),
      });
    } else if (ndist <= 9) {
      (this.game as any).interact?.offer({
        id: 'distraction-lift-distract', x: nearest.x, y: groundY(nearest.x, nearest.z) + 1, z: nearest.z, r: 9, priority: 5,
        label: 'Distract - honk / throw bottle',
        act: () => this.distract(nearest!),
      });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      done: this.doneCount,
      needed: NEED,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      peds: this.targets.length,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.hud?.remove();
    for (const t of this.targets) { t.ring.remove(); t.purse.remove(); }
    this.targets.length = 0;
    this.bottleH?.remove(); this.bottleH = null;
    this.coneBatch?.dispose(); this.coneBatch = null;
    this.group.traverse((o) => { const mm = o as THREE.Mesh; if (mm.isMesh && mm.geometry) mm.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).distractionLift;
  }
}

function modelPlayHit(t: Target) {
  if (t.model.ready) t.model.play('hit', 0.05, true);
}
