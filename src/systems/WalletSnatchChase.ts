import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -82, CZ = 41;
const NEAR = 280;
const TOTAL_S = 240;
const RUN_S = 90;
const GRAB_HOLD = 1;
const CATCH_R = 3;
const WITNESS_R = 6;

type Phase = 'idle' | 'seek' | 'chase';

export class WalletSnatchChase implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff9f1c', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private wallet: THREE.Mesh | null = null;
  private walletGeo: THREE.BufferGeometry | null = null;
  private phase: Phase = 'idle';
  private victim: CharacterModel | null = null;
  private runner: CharacterModel | null = null;
  private lookout: CharacterModel | null = null;
  private totalT = 0;
  private chaseT = 0;
  private chasesDone = 0;
  private runnerSpeed = 5.2;
  private wpX = 0;
  private wpZ = 0;
  private wanderX = 0;
  private wanderZ = 0;
  private wanderT = 0;
  private witnessed = false;
  private witnessAcc = 0;
  private lastHealth = 100;
  private visible = false;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).walletSnatchChase = this;
    this.group.name = 'wallet-snatch-chase';
    this.game.gfx.scene.add(this.group);
    this.buildWallet();
    this.ring = inst.add('ring', { x: CX, y: 0.07, z: CZ, scale: 2, color: 0xff9f1c, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.phase !== 'idle') this.endChase(false, 'You went down - chase over'); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'wallet-snatch', name: 'WALLET SNATCH', glyph: 'W', bg: '#b45309',
        rows: () => [
          { t: 'Wallet snatch chase', s: this.phase === 'idle' ? '09:00-21:00, on foot at the marker' : this.phase === 'seek' ? 'Go to the blipped victim' : 'Chase the runner - 90 seconds', c: '#ff9f1c' },
          { t: 'Snatch pay', s: `${PAY.petty} dollars + ${PAY.job} dollars gig if caught`, c: '#ffd23f' },
        ],
      });
    }
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 9 && h < 21;
  }

  private onFoot(): boolean {
    return !this.game.player.vehicle && !this.game.dead;
  }

  private buildWallet() {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(0.22, 0.13, 0.06); body.translate(0, 0.07, 0); parts.push(body.toNonIndexed());
    const flap = new THREE.BoxGeometry(0.2, 0.05, 0.07); flap.translate(0, 0.14, 0); parts.push(flap.toNonIndexed());
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.walletGeo = merged;
    this.wallet = new THREE.Mesh(merged, mats.unique({ color: 0x7a2e0e, roughness: 0.5, emissive: 0xff9f1c, emissiveIntensity: 0.7 }));
    this.wallet.castShadow = false;
    this.wallet.visible = false;
    this.wallet.name = 'wallet-snatch-wallet';
    this.group.add(this.wallet);
  }

  private spawnPed(x: number, z: number, female: boolean, kind: 'casual' | 'gang'): CharacterModel | null {
    const model = MODELS[female ? 'woman' : 'man'] ?? MODELS.man;
    if (!model) return null;
    const m = new CharacterModel(model);
    try { m.applyLook(randomLook(kind, female)); } catch { /* default look */ }
    m.object.position.set(x, 0, z);
    m.object.rotation.y = Math.random() * Math.PI * 2;
    this.group.add(m.object);
    return m;
  }

  private removePed(slot: 'victim' | 'runner' | 'lookout') {
    const m = this[slot];
    if (m) { this.group.remove(m.object); this[slot] = null; }
  }

  private clearPeds() {
    this.removePed('victim');
    this.removePed('runner');
    this.removePed('lookout');
    if (this.wallet) this.wallet.visible = false;
  }

  private start() {
    if (this.phase !== 'idle' || !this.inHours() || !this.onFoot()) return;
    const p = this.game.player.position;
    const ang = Math.random() * Math.PI * 2;
    const dist = 10 + Math.random() * 4;
    const vx = p.x + Math.cos(ang) * dist;
    const vz = p.z + Math.sin(ang) * dist;
    const victim = this.spawnPed(vx, vz, Math.random() < 0.5, 'casual');
    if (!victim) { this.game.hud.toast('NO VICTIM', 'Try again in a moment'); return; }
    this.victim = victim;
    victim.whenReady.then(() => { if (!this.disposed && this.victim === victim) victim.play('idle', 0); }).catch(() => {});
    this.wanderX = vx; this.wanderZ = vz; this.wanderT = 0;
    this.witnessed = false; this.witnessAcc = 0;
    this.lastHealth = this.game.player.health;
    this.phase = 'seek';
    this.totalT = TOTAL_S;
    this.game.bus.emit('mission', { kind: 'start', id: 'wallet-snatch-chase', text: 'Snatch the wallet, then chase the runner' });
    this.game.hud.toast('WALLET SNATCH', `Reach the blipped victim - ${TOTAL_S / 60} minutes on the clock`);
  }

  private scanWitness() {
    if (!this.victim) return;
    const v = this.victim.object.position;
    const peds = ((this.game as any).pedestrians?.peds ?? []) as { position?: THREE.Vector3; alive?: boolean }[];
    for (const p of peds) {
      if (!p.position || p.alive === false) continue;
      const dx = p.position.x - v.x, dz = p.position.z - v.z;
      if (dx * dx + dz * dz < WITNESS_R * WITNESS_R) { this.witnessed = true; return; }
    }
  }

  private grab() {
    if (this.phase !== 'seek' || !this.victim) return;
    const v = this.victim.object.position;
    if (this.witnessed) {
      try { this.game.wanted.addHeat(25); } catch { /* wanted optional */ }
      this.game.hud.toast('SPOTTED!', 'A witness saw the grab - +25 heat');
    }
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'wallet snatch' });
    this.game.bus.emit('mission', { kind: 'objective', id: 'wallet-snatch-chase', text: 'Runner is bolting - catch them within 90 seconds' });
    this.game.hud.toast('WALLET GRABBED', `+${PAY.petty} dollars - now chase the runner for +${PAY.job} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: this.game.player.position });
    this.removePed('victim');
    const runner = this.spawnPed(v.x, v.z, Math.random() < 0.4, 'gang');
    if (!runner) { this.endChase(false, 'Runner vanished'); return; }
    this.runner = runner;
    runner.whenReady.then(() => { if (!this.disposed && this.runner === runner) runner.play('run', 0); }).catch(() => {});
    this.runnerSpeed = Math.min(7.6, 5.1 + this.chasesDone * 0.55);
    this.phase = 'chase';
    this.chaseT = RUN_S;
    this.lastHealth = this.game.player.health;
    this.pickWaypoint(v.x, v.z);
    if (this.chasesDone >= 1) {
      const look = this.spawnPed(v.x - 5, v.z - 5, Math.random() < 0.5, 'gang');
      if (look) {
        this.lookout = look;
        look.whenReady.then(() => { if (!this.disposed && this.lookout === look) look.play('run', 0); }).catch(() => {});
      }
    }
    if (this.wallet) { this.wallet.visible = true; this.wallet.position.set(v.x, 1.1, v.z); }
  }

  private pickWaypoint(fromX: number, fromZ: number) {
    const ang = Math.random() * Math.PI * 2;
    const dist = 20 + Math.random() * 14;
    let x = fromX + Math.cos(ang) * dist;
    let z = fromZ + Math.sin(ang) * dist;
    if ((x - CX) ** 2 + (z - CZ) ** 2 > 160 * 160) { x = CX + Math.cos(ang) * 60; z = CZ + Math.sin(ang) * 60; }
    this.wpX = x; this.wpZ = z;
  }

  private movePed(m: CharacterModel, tx: number, tz: number, speed: number, dt: number): boolean {
    const o = m.object.position;
    const dx = tx - o.x, dz = tz - o.z;
    const d = Math.hypot(dx, dz);
    if (d < 1.2) return true;
    o.x += (dx / d) * speed * dt;
    o.z += (dz / d) * speed * dt;
    m.object.rotation.y = Math.atan2(dx, dz);
    m.locomote(speed);
    return false;
  }

  private endChase(ok: boolean, why: string) {
    if (this.phase === 'idle') return;
    const wasChase = this.phase === 'chase';
    this.phase = 'idle';
    this.chasesDone++;
    this.clearPeds();
    this.ring.setVisible(false);
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'wallet snatch gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'wallet-snatch-chase' });
      this.game.hud.toast('RUNNER CAUGHT', `${why} - gig payout +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'wallet-snatch-chase' });
      this.game.hud.toast(wasChase ? 'RUNNER FADED' : 'CHASE OVER', `${why} - keep only the snatch pay`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private fmt(t: number): string {
    const m = Math.floor(Math.max(0, t) / 60);
    return `${m}:${String(Math.floor(Math.max(0, t) % 60)).padStart(2, '0')}`;
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    const open = this.inHours();
    this.visible = !far && (this.phase !== 'idle' || open);
    this.group.visible = this.visible || this.phase !== 'idle';
    if (far && this.phase === 'idle') { this.setHud(''); this.ring.setVisible(false); return; }
    const p = this.game.player.position;
    const foot = this.onFoot();

    if (this.phase === 'seek' && this.victim) {
      this.totalT -= dt;
      if (this.totalT <= 0) { this.endChase(false, 'Out of time'); return; }
      if (this.game.player.health < this.lastHealth - 0.5) { this.lastHealth = this.game.player.health; this.endChase(false, 'Wallet dropped - you took a hit'); return; }
      this.lastHealth = this.game.player.health;
      this.witnessAcc += dt;
      if (this.witnessAcc >= 1) { this.witnessAcc = 0; this.scanWitness(); }
      const v = this.victim.object.position;
      this.wanderT -= dt;
      if (this.wanderT <= 0) {
        this.wanderT = 3 + Math.random() * 3;
        this.wanderX = v.x + (Math.random() - 0.5) * 14;
        this.wanderZ = v.z + (Math.random() - 0.5) * 14;
      }
      this.movePed(this.victim, this.wanderX, this.wanderZ, 1.3, dt);
      this.victim.update(dt);
      this.blip.x = v.x; this.blip.z = v.z;
      this.game.frameBlips.push(this.blip);
      this.ring.set(v.x, 0.07, v.z, 2 + Math.sin(this.game.time * 5) * 0.35);
      this.ring.setColor(0xff9f1c);
      this.ring.setVisible(true);
      if (foot) {
        (this.game as any).interact?.offer({
          id: 'wallet-snatch-grab', x: v.x, y: 1, z: v.z, r: 3.5, priority: 9, hold: GRAB_HOLD,
          label: `Hold to snatch the wallet - +${PAY.petty} dollars`,
          act: () => this.grab(),
        });
      }
      this.setHud(`SNATCH - ${this.fmt(this.totalT)} left - hold to grab${this.witnessed ? ' - WITNESS NEARBY' : ''}`);
      return;
    }

    if (this.phase === 'chase' && this.runner) {
      this.totalT -= dt;
      this.chaseT -= dt;
      if (this.game.player.health < this.lastHealth - 0.5) { this.lastHealth = this.game.player.health; this.endChase(false, 'Wallet dropped - you took a hit'); return; }
      this.lastHealth = this.game.player.health;
      if (this.chaseT <= 0) { this.endChase(false, 'The runner faded into the crowd'); return; }
      if (this.totalT <= 0) { this.endChase(false, 'Out of time'); return; }
      const r = this.runner.object.position;
      if (this.movePed(this.runner, this.wpX, this.wpZ, this.runnerSpeed, dt)) this.pickWaypoint(r.x, r.z);
      this.runner.update(dt);
      if (this.lookout) {
        const behindX = r.x - Math.sin(this.runner.object.rotation.y) * 5;
        const behindZ = r.z - Math.cos(this.runner.object.rotation.y) * 5;
        this.movePed(this.lookout, behindX, behindZ, Math.min(8.2, this.runnerSpeed + 0.4), dt);
        this.lookout.update(dt);
      }
      if (this.wallet) {
        this.wallet.position.set(r.x, 1.15 + Math.sin(this.game.time * 8) * 0.08, r.z);
        this.wallet.rotation.y += dt * 3;
      }
      this.blip.x = r.x; this.blip.z = r.z;
      this.game.frameBlips.push(this.blip);
      this.ring.set(r.x, 0.07, r.z, 2.2 + Math.sin(this.game.time * 6) * 0.4);
      this.ring.setColor(0xff4444);
      this.ring.setVisible(true);
      const dx = p.x - r.x, dz = p.z - r.z;
      if (foot && dx * dx + dz * dz < CATCH_R * CATCH_R) { this.endChase(true, 'Runner caught'); return; }
      this.setHud(`CHASE - catch the runner - ${this.fmt(this.chaseT)} left${this.lookout ? ' - lookout trailing' : ''}`);
      return;
    }

    if (!open) {
      this.ring.setVisible(false);
      this.setHud(this.phase === 'idle' ? 'Wallet snatch - 09:00-21:00' : '');
      return;
    }
    if (foot) {
      this.ring.set(CX, 0.07, CZ, 2.2 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setColor(0xff9f1c);
      this.ring.setVisible(true);
      this.blip.x = CX; this.blip.z = CZ;
      this.game.frameBlips.push(this.blip);
      (this.game as any).interact?.offer({
        id: 'wallet-snatch-start', x: CX, y: 1, z: CZ, r: 5, priority: 6,
        label: `Start wallet snatch - +${PAY.petty} dollars, +${PAY.job} dollars gig pay`,
        act: () => this.start(),
      });
      this.setHud(`WALLET SNATCH - ${this.chasesDone > 0 ? `runner faster, lookout on chase ${this.chasesDone + 1}` : 'first chase'} - on foot`);
    } else {
      this.ring.setVisible(false);
      this.setHud('');
    }
  }

  busy() { return this.phase !== 'idle'; }

  debug() {
    return { active: this.phase !== 'idle', visible: this.visible, phase: this.phase, chaseT: Math.max(0, Math.ceil(this.chaseT)), totalT: Math.max(0, Math.ceil(this.totalT)), chasesDone: this.chasesDone, runnerSpeed: this.runnerSpeed, open: this.inHours() };
  }

  dispose() {
    this.disposed = true;
    this.phase = 'idle';
    this.clearPeds();
    this.ring.remove();
    const geo = this.walletGeo; this.walletGeo = null; this.wallet = null;
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== geo) m.geometry.dispose(); });
    geo?.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).walletSnatchChase;
  }
}
