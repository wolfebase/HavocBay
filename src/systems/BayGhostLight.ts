import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 326, CZ = -683; // hillside clearing north of the city, ground 0.9 m
const STALL_X = 326, STALL_Z = -674; // 9 m south of the clearing centre
const NEAR = 300;
const ROUND_T = 240, NEED = 4;
const ARENA = { x0: 308, x1: 344, z0: -693, z1: -664 };
const _m = new THREE.Matrix4();

interface Coin { x: number; z: number; on: boolean; phase: number }

export class BayGhostLight implements System {
  static anchor = { x: CX, z: CZ, r: 160 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#7ee7ff', size: 9 };
  private lightMat = mats.uniqueBasic({ color: 0x9df2ff, transparent: true, opacity: 0.95 });
  private lightGeo = new THREE.SphereGeometry(0.45, 14, 10);
  private lightMesh: THREE.Mesh;
  private beam!: InstHandle;
  private ring!: InstHandle;
  private coins!: InstBatch;
  private coinList: Coin[] = [];
  private gy = 0;
  private running = false;
  private lx = CX; private lz = STALL_Z + 6; private dir = 0.6; private speed = 0;
  private px = 0; private pz = 0; // light position a moment ago (drop spot)
  private timeLeft = 0; private got = 0;
  private acc = 0; private dropCd = 0; private mistCd = 0;
  private chasing = false; private turnT = 0;
  private wxHeld: string | null = null;
  private elapsed = 0;

  constructor(private game: Game) {
    (game as any).bayGhostLight = this;
    try { this.gy = this.game.city.heightAt(STALL_X, STALL_Z); } catch { /* flat fallback */ }
    this.group.name = 'bay-ghost-light';
    this.game.gfx.scene.add(this.group);
    props.add(this.group, 'stall', { x: STALL_X, z: STALL_Z, text: 'GHOST LIGHT', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: STALL_X - 4.5, z: STALL_Z + 1, color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: STALL_X + 4.5, z: STALL_Z + 1, color: 0xffd23f });
    props.add(this.group, 'neon', { x: STALL_X, y: 4.2, z: STALL_Z - 2.2, text: 'GHOST', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: STALL_X - 5.5, z: STALL_Z - 1.5, color: 0x35e0ff });
    props.add(this.group, 'pallets', { x: STALL_X + 5.5, z: STALL_Z - 1.5, color: 0xd8b25a });
    this.lightMesh = new THREE.Mesh(this.lightGeo, this.lightMat);
    this.lightMesh.castShadow = false;
    this.group.add(this.lightMesh);
    this.beam = inst.add('beam', { x: CX, y: this.gy + 4.5, z: STALL_Z + 6, sx: 1.4, sy: 9, sz: 1.4, color: 0x7ee7ff, owner: this.group });
    this.ring = inst.add('ring', { x: STALL_X, y: this.gy + 0.06, z: STALL_Z, scale: 3.2, color: 0x35e0ff, owner: this.group });
    this.coins = inst.batch('orb', 10, { owner: this.group, base: new THREE.Matrix4().makeScale(0.3, 0.3, 0.3), color: 0xffd23f });
    for (let i = 0; i < 10; i++) this.coinList.push({ x: 0, z: 0, on: false, phase: i * 0.7 });
    this.hideCoins();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aeeaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* HUD optional */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false, 'caught'); });
  }

  busy() { return this.running; }

  private weather() { try { return (this.game as any).weather as { name?: string; cur?: { rain?: number }; setWeather?: (n: string, imm?: boolean) => void } | undefined; } catch { return undefined; } }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 22 || h < 3; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private hideCoins() { for (let i = 0; i < this.coinList.length; i++) _m.makeScale(0, 0, 0).setPosition(0, -10, 0), this.coins.setMatrixAt(i, _m); }

  private dropCoin() {
    for (const c of this.coinList) if (!c.on) { c.on = true; c.x = this.px; c.z = this.pz; c.phase = Math.random() * 6.28; return; }
    // all slots busy: recycle the oldest-looking one (first slot)
    const c = this.coinList[0]; c.on = true; c.x = this.px; c.z = this.pz;
  }

  private start() {
    if (this.running) return;
    this.running = true; this.timeLeft = ROUND_T; this.got = 0; this.elapsed = 0;
    this.acc = 0; this.dropCd = 0; this.mistCd = 0; this.turnT = 0; this.chasing = false;
    for (const c of this.coinList) c.on = false;
    this.hideCoins();
    this.lx = STALL_X; this.lz = STALL_Z + 6; this.px = this.lx; this.pz = this.lz; this.dir = Math.random() * 6.28;
    const w = this.weather();
    if (w?.setWeather) { this.wxHeld = w.name ?? 'clear'; try { w.setWeather('fog', false); } catch { this.wxHeld = null; } }
    this.game.bus.emit('mission', { kind: 'start', id: 'bay-ghost-light', text: 'Follow the ghost light - grab 4 coins' });
    this.game.hud.toast('THE GHOST LIGHT', 'Follow it - turn back for its coins');
  }

  private stop(win: boolean, why = '') {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'ghost light coins' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'bay-ghost-light' });
      this.game.hud.toast('GHOST CAUGHT - BY ITS COINS', `+${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'bay-ghost-light' });
      this.game.hud.toast('THE LIGHT FADED', why === 'caught' ? 'The shore kept its secret' : 'It vanished before you had 4 coins');
    }
    const w = this.weather();
    if (this.wxHeld && w?.setWeather) { try { w.setWeather(this.wxHeld, false); } catch { /* ignore */ } }
    this.wxHeld = null;
    for (const c of this.coinList) c.on = false;
    this.hideCoins();
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dxc = cam.x - CX, dzc = cam.z - CZ;
    const near = dxc * dxc + dzc * dzc < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player?.position;
    if (!p) return;
    // ---- light movement (G5: flees the player, wanders when left alone) ----
    const dx = this.lx - p.x, dz = this.lz - p.z;
    const dist = Math.hypot(dx, dz) || 1;
    if (this.running && dist < 24) {
      const want = Math.atan2(dx, dz);
      const off = Math.atan2(Math.sin(want - this.dir), Math.cos(want - this.dir));
      this.dir += off * Math.min(1, d * 3.2);
      this.speed = Math.min(6.5, 3.2 + (24 - dist) * 0.16);
    } else {
      this.speed = this.running ? 2.2 : 0.7;
      if (Math.random() < d * 0.25) this.dir += (Math.random() - 0.5) * 1.6;
    }
    this.px = this.lx; this.pz = this.lz;
    this.lx += Math.sin(this.dir) * this.speed * d;
    this.lz += Math.cos(this.dir) * this.speed * d;
    if (this.lx < ARENA.x0) { this.lx = ARENA.x0; this.dir = Math.PI - this.dir; }
    if (this.lx > ARENA.x1) { this.lx = ARENA.x1; this.dir = Math.PI - this.dir; }
    if (this.lz < ARENA.z0) { this.lz = ARENA.z0; this.dir = -this.dir; }
    if (this.lz > ARENA.z1) { this.lz = ARENA.z1; this.dir = -this.dir; }
    const flick = this.running && dist < 5 ? 0.55 + Math.random() * 0.45 : 0.9;
    const gyLight = this.game.city.heightAt(this.lx, this.lz);
    this.lightMesh.position.set(this.lx, gyLight + 1.35 + Math.sin(this.game.time * 2.1) * 0.12, this.lz);
    this.lightMesh.scale.setScalar(1 + Math.sin(this.game.time * 3.3) * 0.15);
    this.lightMat.opacity = flick;
    this.beam.setTRS(this.lx, gyLight + 4.5, this.lz, 1.4, 9, 1.4);
    this.beam.setColor(0x7ee7ff);
    this.ring.set(STALL_X, this.gy + 0.06, STALL_Z, 3.2 + Math.sin(this.game.time * 1.8) * 0.3);
    // coins bob
    for (let i = 0; i < this.coinList.length; i++) {
      const c = this.coinList[i];
      if (!c.on) continue;
      _m.makeTranslation(c.x, this.game.city.heightAt(c.x, c.z) + 0.55 + Math.sin(this.game.time * 2.4 + c.phase) * 0.12, c.z);
      this.coins.setMatrixAt(i, _m);
    }
    if (this.running) {
      this.elapsed += d;
      this.timeLeft -= d;
      this.dropCd = Math.max(0, this.dropCd - d);
      this.mistCd = Math.max(0, this.mistCd - d);
      // pickup
      for (const c of this.coinList) {
        if (c.on && (c.x - p.x) ** 2 + (c.z - p.z) ** 2 < 5.3) {
          c.on = false; this.got++;
          this.game.hud.toast(`COIN ${this.got}/${NEED}`, 'It dropped one when you turned back');
          try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 }); } catch { /* sound optional */ }
          if (this.got >= NEED) { this.stop(true); return; }
        }
      }
      // hill mist: straying well clear of the clearing loses time, briefly
      if ((p.x < ARENA.x0 - 10 || p.x > ARENA.x1 + 10 || p.z < ARENA.z0 - 10 || p.z > ARENA.z1 + 10) && this.mistCd <= 0) { this.mistCd = 15; this.timeLeft -= 10; this.game.hud.toast('HILL MIST', '-10 s - get back to the clearing'); }
      this.setHud(`GHOST LIGHT ${this.got}/${NEED} - ${Math.max(0, Math.ceil(this.timeLeft))}s left`);
      this.blip.x = this.lx; this.blip.z = this.lz;
      this.game.frameBlips.push(this.blip);
      if (this.timeLeft <= 0) { this.stop(false); return; }
      // 1 Hz light check: turning back, losing it
      this.acc += d;
      if (this.acc >= 1) {
        this.acc = 0;
        const toLight = Math.atan2(this.lx - p.x, this.lz - p.z);
        const facing = (this.game.player as any)?.facing as number | undefined;
        const dot = facing === undefined ? 0 : Math.cos(toLight - facing);
        const wasChasing = dot > 0.4 && dist < 30;
        if (wasChasing && dot < -0.35 && this.dropCd <= 0) {
          this.dropCoin(); this.dropCd = 6;
          this.game.hud.toast('IT DROPPED A COIN', 'Turn back and grab it');
        }
        if (dist > 50 && this.dropCd <= 0) {
          this.timeLeft -= 10; this.dropCd = 10;
          this.dropCoin();
          this.game.hud.toast('LIGHT LOST', '-10 s - it dropped a coin behind');
        }
        this.chasing = wasChasing;
      }
    } else {
      this.setHud('');
      // start offer: on foot, near the stall, at night
      if (this.open() && !this.game.player?.vehicle && !this.game.dead && (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'bay-ghost-light', x: STALL_X, y: 1, z: STALL_Z, r: 5, priority: 3,
          label: `Follow the ghost light - ${PAY.big} dollars for 4 coins`,
          act: () => this.start(),
        });
      }
    }
  }

  debug() { return { active: this.running, visible: this.group.visible, coins: this.got, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), light: [Math.round(this.lx), Math.round(this.lz)] }; }

  dispose() {
    this.disposed = true;
    this.stop(false);
    try { this.game.gfx.scene.remove(this.group); } catch { /* already gone */ }
    this.coins?.dispose();
    this.beam?.remove(); this.ring?.remove();
    this.lightGeo.dispose(); this.lightMat.dispose();
    this.hud?.remove();
    delete (this.game as any).bayGhostLight;
  }
}
