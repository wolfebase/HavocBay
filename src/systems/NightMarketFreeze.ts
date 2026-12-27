import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

// S2976: stall row on the pavement of z = -82 (12 m off the centre line), vendors south of each stall.
const CX = -104, CZ = -94;
const NEAR = 260;
const RUN_S = 180, FREEZE_S = 6, VIEW = 12, HALF = 0.55;
const STALLS = [{ x: -114, z: -94 }, { x: -109, z: -94 }, { x: -104, z: -94 }, { x: -99, z: -94 }, { x: -94, z: -94 }];
const STALL_TEXT = ['FRUIT', 'NOODLES', 'SPICES', 'PAINT', 'TEA'];
const CANOPY = [0xd93a4e, 0x2f9e6e, 0xe8a33d, 0x3a7bd9, 0x9b4fd0];

interface Vendor {
  model: CharacterModel;
  sx: number; sz: number; x: number; z: number; yaw: number; phase: number;
  frozen: boolean; freezeT: number; stolen: boolean; cool: number;
  turning: boolean; seen: boolean;
  cone: THREE.Mesh; mat: THREE.MeshBasicMaterial; sample: InstHandle;
}

export class NightMarketFreeze implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private game: Game;
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private target = 0;
  private stolen = 0;
  private hzAcc = 0;
  private vendors: Vendor[] = [];
  private handles: InstHandle[] = [];
  private ring: InstHandle | null = null;
  private myMats: THREE.Material[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(game: Game) {
    this.game = game;
    (game as any).nightMarketFreeze = this;
    // Verify city pedestrians first; they move, so vendors are always local (R9) - the city peds are never relied on.
    void (game as any).pedestrians?.peds;
    this.group.name = 'night-market-freeze';
    game.gfx.scene.add(this.group);
    this.runGroup.name = 'night-market-freeze-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    props.add(this.group, 'sign', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'FREEZE', color: 0x2f9e6e });
    this.buildStalls();
    this.buildVendors();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.6, color: 0xe8a33d, owner: this.group });
    this.handles.push(this.ring);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down'); });
  }

  private buildStalls() {
    for (let i = 0; i < STALLS.length; i++) {
      props.add(this.runGroup, 'stall', { x: STALLS[i].x, z: STALLS[i].z, text: STALL_TEXT[i], color: CANOPY[i] });
      this.handles.push(inst.add('orb', { x: STALLS[i].x, y: 2.3, z: STALLS[i].z, scale: 0.32, color: 0xffd98a, owner: this.runGroup }));
    }
  }

  private buildVendors() {
    for (let i = 0; i < STALLS.length; i++) {
      const x = STALLS[i].x, z = STALLS[i].z;
      const vx = x, vz = z + 1.5; // vendor south of the stall, facing south (yaw 0)
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      model.applyLook(randomLook('worker', i % 2 === 1, () => 0.23 + i * 0.13));
      model.object.position.set(vx, 0, vz);
      model.whenReady.then(() => { if (!this.disposed) model.play('idle', 0); }).catch(() => {});
      this.runGroup.add(model.object);
      const mat = mats.uniqueBasic({ color: 0xffc833, transparent: true, opacity: 0.2, depthWrite: false, side: THREE.DoubleSide });
      this.myMats.push(mat);
      const cone = new THREE.Mesh(new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2), mat);
      cone.position.set(vx, 0.08, vz);
      cone.userData.noBatch = true;
      cone.renderOrder = 1;
      this.runGroup.add(cone);
      const sample = inst.add('orb', { x: vx, y: 0.85, z: vz - 1.1, scale: 0.3, color: 0x22e6ff, owner: this.runGroup });
      this.handles.push(sample);
      this.vendors.push({ model, sx: x, sz: z, x: vx, z: vz, yaw: 0, phase: i * 1.31, frozen: false, freezeT: 0, stolen: false, cool: 0, turning: false, seen: false, cone, mat, sample });
    }
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.runGroup.visible = true;
    this.timeLeft = RUN_S;
    this.target = 0;
    this.stolen = 0;
    this.hzAcc = 0;
    for (const v of this.vendors) { v.frozen = false; v.freezeT = 0; v.stolen = false; v.cool = 0; v.sample.setVisible(true); }
    this.game.bus.emit('mission', { kind: 'start', id: 'night-market-freeze', text: 'Night market freeze: freeze a gaze, steal the sample behind the stall' });
    this.game.hud.toast('FREEZE THE GAZE', 'Freeze a vendor, slip behind the stall, take the sample');
    this.playSfx('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  stop() { if (this.active) this.end(false, 'Called off'); }

  private end(win: boolean, reason: string) {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    for (const v of this.vendors) { v.frozen = false; v.freezeT = 0; }
    this.setHud('');
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'night-market-freeze' });
    if (win) this.game.hud.toast('MARKET SWEPT', `All 5 samples - +${PAY.petty} dollars gig`);
    else if (reason) this.game.hud.toast('RUN FAILED', reason);
  }

  private playSfx(path: string) {
    try { (this.game as any).audio?.play?.(path, { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) }); } catch { /* sound optional */ }
  }

  private addHeat(n: number) {
    try { this.game.wanted?.addHeat?.(n); } catch { /* heat optional */ }
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 19 && h < 23;
  }

  private near(x: number, z: number, r: number): boolean {
    const p = this.game.player.position;
    return (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z) < r * r;
  }

  private freezeVendor(v: Vendor) {
    if (!this.active || v.stolen || v.frozen) return;
    v.frozen = true;
    v.freezeT = FREEZE_S;
    v.yaw = Math.sin(this.game.time * 0.7 + v.phase) * 0.85;
    try { v.model.play('idle', 0.1); } catch { /* clip optional */ }
    v.mat.color.setHex(0x22e6ff);
    this.game.hud.toast('GAZE FROZEN', `${FREEZE_S} seconds - get behind the stall`);
    this.playSfx('/assets/audio/kenney-interface-sounds/click_001.ogg');
  }

  private stealVendor(v: Vendor) {
    if (!this.active || v.stolen || v.cool > 0) return;
    if (v.frozen && v.freezeT > 0) {
      v.stolen = true;
      v.frozen = false;
      v.freezeT = 0;
      v.sample.setVisible(false);
      this.stolen++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'market sample' });
      this.game.hud.toast('SAMPLE TAKEN', `+${PAY.petty} dollars - ${this.stolen}/5`);
      this.playSfx('/assets/audio/kenney-interface-sounds/jump_001.ogg');
      if (this.stolen >= 5) {
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'night market freeze gig' });
        this.end(true, '');
      } else {
        this.target = this.vendors.findIndex((x) => !x.stolen);
      }
      return;
    }
    // Caught: a steal while the gaze is turning costs heat, any unfrozen grab costs time.
    v.cool = 4;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    if (v.turning || v.seen) {
      this.addHeat(50);
      this.game.hud.toast('CAUGHT IN THE GAZE', '+50 heat, -10 seconds - freeze first');
      this.playSfx('/assets/audio/kenney-interface-sounds/error_001.ogg');
    } else {
      this.game.hud.toast('NOT FROZEN', '-10 seconds - freeze the gaze first');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const nearCam = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = nearCam;
    if (!nearCam) return;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const cur = this.active ? this.vendors[this.target] : null;

    this.blip.x = cur ? cur.sx : CX;
    this.blip.z = cur ? cur.sz : CZ;
    if ((this.active || (this.isOpen() && onFoot)) && (p.x - CX) * (p.x - CX) + (p.z - CZ) * (p.z - CZ) < 150 * 150) this.game.frameBlips.push(this.blip);
    if (this.ring && cur) this.ring.set(cur.sx, 0.06, cur.sz, 2.6);
    else if (this.ring) this.ring.set(CX, 0.06, CZ, 2.6);
    if (this.active) {
      // 1 Hz: gaze-turning check (is the vendor sweeping toward the player right now?)
      this.hzAcc += d;
      if (this.hzAcc >= 1) {
        this.hzAcc = 0;
        for (const v of this.vendors) {
          const vdx = p.x - v.x, vdz = p.z - v.z;
          const dist = Math.hypot(vdx, vdz);
          let off = Math.atan2(vdx, vdz) - v.yaw;
          off = Math.atan2(Math.sin(off), Math.cos(off));
          v.seen = !v.frozen && dist < VIEW && Math.abs(off) < HALF;
          v.turning = !v.frozen && dist < VIEW + 2 && Math.abs(off) < HALF + 0.35;
          if (!v.frozen && !v.stolen) v.mat.color.setHex(v.seen ? 0xff4433 : 0xffc833);
        }
      }
      for (const v of this.vendors) {
        v.cool = Math.max(0, v.cool - d);
        if (v.frozen) {
          v.freezeT -= d;
          if (v.freezeT <= 0) { v.frozen = false; v.freezeT = 0; v.mat.color.setHex(0xffc833); this.game.hud.toast('GAZE THAWED', 'That vendor is watching again'); }
        } else {
          v.yaw = Math.sin(this.game.time * 0.7 + v.phase) * 0.85;
        }
        v.model.object.position.set(v.x, 0, v.z);
        v.model.object.rotation.y = v.yaw;
        try { v.model.update(d); } catch { /* model optional */ }
        v.cone.position.set(v.x, 0.08, v.z);
        v.cone.rotation.y = v.yaw;
        v.cone.visible = !v.stolen;
      }
    }

    const inter = (this.game as any).interact;
    if (inter && typeof inter.offer === 'function' && onFoot) {
      if (!this.active && this.isOpen() && this.near(CX, CZ, 4.5)) {
        inter.offer({ id: 'night-market-freeze-start', x: CX, y: 1, z: CZ, r: 4.5, priority: 5, label: `Freeze the market - 5 samples, ${PAY.petty} dollars gig`, act: () => this.start() });
      } else if (this.active && cur) {
        // Freeze from the road side (south of the vendor), steal from behind (north of the vendor).
        if (!cur.stolen && !cur.frozen && this.near(cur.x, cur.z + 1.5, 4.5)) {
          inter.offer({ id: 'night-market-freeze-gaze', x: cur.x, y: 1, z: cur.z + 1.5, r: 4.5, priority: 6, label: `Freeze gaze - ${FREEZE_S} seconds`, act: () => this.freezeVendor(cur) });
        }
        if (!cur.stolen && this.near(cur.x, cur.z - 1.1, 3.2)) {
          inter.offer({ id: 'night-market-freeze-steal', x: cur.x, y: 1, z: cur.z - 1.1, r: 3.2, priority: 7, label: cur.frozen ? `Steal sample - +${PAY.petty} dollars` : 'Grab sample (gaze live)', act: () => this.stealVendor(cur) });
        }
      }
    }

    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.end(false, 'Ran out of time'); return; }
      if (this.game.player.vehicle) { this.end(false, 'Get out of the vehicle'); return; }
      const left = cur ? Math.ceil(cur.freezeT) : 0;
      this.setHud(cur && cur.frozen ? `FREEZE ${this.stolen}/5 - ${Math.ceil(this.timeLeft)}s - GAZE ${left}s` : `NIGHT MARKET FREEZE ${this.stolen}/5 - ${Math.ceil(this.timeLeft)}s - FREEZE THE GAZE`);
    } else {
      this.setHud(onFoot && this.isOpen() && this.near(CX, CZ, 6) ? 'Night market freeze: open 19:00-23:00' : '');
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, stolen: this.stolen, target: this.target, timeLeft: Math.ceil(this.timeLeft), vendors: this.vendors.length, open: this.isOpen() };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    for (const mat of this.myMats) mat.dispose();
    for (const h of this.handles) h.remove();
    this.handles.length = 0;
    this.ring = null;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).nightMarketFreeze;
  }
}
