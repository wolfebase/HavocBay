import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = -287, CZ = -82;
const NEAR = 300;
const CHASE_S = 240;
const TAG_HOLD = 1.5;
const SWAP_EVERY = 25;
const SWAP_WINDOW = 2;
const SHADOW_CATCH_R = 3;
const SHADOW_REARM_R = 6;
const DOUBLE_COUNT = 4;

interface Double {
  model: CharacterModel;
  x: number; z: number; yaw: number;
  wx: number; wz: number; // wander waypoint
  tagged: boolean;
  isReal: boolean;
}

export class DoppelgangerSwapChase implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private startRing: InstHandle;
  private rings: InstHandle[] = [];
  private shadowRing: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#59d8ff', size: 12 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private active = false;
  private doubles: Double[] = [];
  private shadow: CharacterModel | null = null;
  private shadowX = CX; private shadowZ = CZ; private shadowYaw = 0;
  private targetIdx = 0; // next double to tag, in spawn order
  private timeLeft = CHASE_S;
  private elapsed = 0;
  private lastTagAt = 0;
  private swapTimer = SWAP_EVERY;
  private swappingUntil = -1;
  private shadowArmed = true;
  private hzAcc = 0;
  private lastSwapInfo = '';

  constructor(private game: Game) {
    (game as any).doppelgangerSwapChase = this;
    this.group.name = 'doppelganger-swap-chase';
    game.gfx.scene.add(this.group);
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0x59d8ff, owner: this.group });
    for (let i = 0; i < DOUBLE_COUNT; i++) {
      this.rings.push(inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.6, color: 0xff4fd8, owner: this.group, visible: false }));
    }
    this.shadowRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0xff4444, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aee9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try { this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down - the doubles slipped away'); }); } catch { /* bus optional */ }
  }

  busy() { return this.active; }
  debug() { return { active: this.active, visible: this.group.visible, tagged: this.doubles.filter((d) => d.tagged).length, timeLeft: Math.ceil(this.timeLeft), target: this.active ? this.targetIdx : -1 }; }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.18;
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 22 || h < 4; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private playerLook(): unknown {
    try { return (this.game.player as any).character?.look ?? null; } catch { return null; }
  }

  private start() {
    if (this.active || !this.inHours() || this.game.player.vehicle || this.game.dead) return;
    this.active = true;
    this.targetIdx = 0; this.timeLeft = CHASE_S; this.elapsed = 0;
    this.lastTagAt = 0; this.swapTimer = SWAP_EVERY; this.swappingUntil = -1;
    this.shadowArmed = true; this.hzAcc = 0; this.lastSwapInfo = '';
    this.doubles = [];
    const look = this.playerLook();
    const spots = [26, -24, 38, -40];
    for (let i = 0; i < DOUBLE_COUNT; i++) {
      const ang = (i / DOUBLE_COUNT) * Math.PI * 2 + 0.6;
      const r = 28 + (i % 2) * 14;
      const x = CX + Math.cos(ang) * r, z = CZ + Math.sin(ang) * r;
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      model.lodFixed = 0;
      try { if (look) model.applyLook(look as any); else model.applyLook(randomLook('casual', i % 2 === 1, () => 0.3 + i * 0.13)); } catch { /* default look */ }
      model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
      model.object.position.set(x, this.groundY(x, z), z);
      this.group.add(model.object);
      this.doubles.push({ model, x, z, yaw: ang, wx: CX + Math.cos(ang + 1) * 20, wz: CZ + Math.sin(ang + 1) * 20, tagged: false, isReal: i === 2 });
    }
    this.shadow = new CharacterModel(MODELS.man);
    this.shadow.lodFixed = 0;
    try { this.shadow.applyLook(randomLook('gang', false, () => 0.45)); } catch { /* default */ }
    this.shadow.whenReady.then(() => this.shadow?.play('idle', 0)).catch(() => {});
    this.shadowX = CX + 10; this.shadowZ = CZ + 6;
    this.shadow.object.position.set(this.shadowX, this.groundY(this.shadowX, this.shadowZ), this.shadowZ);
    this.group.add(this.shadow.object);
    this.game.bus.emit('mission', { kind: 'start', id: 'doppelganger-swap-chase', text: 'Tag all 4 doubles in order - spot the real you' });
    this.game.hud.toast('THE DOUBLES ARE HERE', `Tag 4 doubles in ${CHASE_S / 60} minutes - they swap every ${SWAP_EVERY}s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }).catch?.(() => {});
  }

  private tagDouble(idx: number) {
    if (!this.active || this.doubles[idx]?.tagged || idx !== this.targetIdx) return;
    const d = this.doubles[idx];
    d.tagged = true;
    const fast = this.elapsed - this.lastTagAt < 40;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.lastTagAt = this.elapsed;
    if (this.game.time < this.swappingUntil) {
      this.timeLeft = Math.max(1, this.timeLeft - 10);
      try { this.game.wanted.addHeat(25); } catch { /* wanted optional */ }
      this.game.hud.toast('TAGGED MID-SWAP', '-10 seconds and the city noticed (+25 heat)');
    } else {
      this.game.hud.toast(fast ? 'FAST TAG - DOUBLE PAY' : `DOUBLE ${idx + 1} TAGGED`, `+${pay} dollars`);
    }
    this.game.bus.emit('cash', { amount: pay, reason: 'doppelganger tag' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.4, position: new THREE.Vector3(d.x, 1, d.z) }).catch?.(() => {});
    this.rings[idx].setColor(0x3cdc5a);
    this.rings[idx].set(d.x, this.groundY(d.x, d.z) + 0.06, d.z, 1.6);
    this.targetIdx++;
    if (this.targetIdx >= DOUBLE_COUNT) this.end(true, `Real double caught - +${PAY.big} dollars`);
  }

  private doSwap() {
    if (this.doubles.length < 2) return;
    let a = Math.floor(Math.random() * DOUBLE_COUNT);
    let b = Math.floor(Math.random() * DOUBLE_COUNT);
    if (a === b) b = (b + 1) % DOUBLE_COUNT;
    const da = this.doubles[a], db = this.doubles[b];
    const tx = da.x, tz = da.z, tyaw = da.yaw, twx = da.wx, twz = da.wz;
    da.x = db.x; da.z = db.z; da.yaw = db.yaw; da.wx = db.wx; da.wz = db.wz;
    db.x = tx; db.z = tz; db.yaw = tyaw; db.wx = twx; db.wz = twz;
    // Identities trade too: the real one may now wear another double's spot.
    const ri = da.isReal; da.isReal = db.isReal; db.isReal = ri;
    this.swappingUntil = this.game.time + SWAP_WINDOW;
    this.lastSwapInfo = `Doubles ${a + 1} and ${b + 1} swapped places`;
    this.game.hud.toast('THE DOUBLES SWAPPED', `${this.lastSwapInfo} - tagging now costs 10s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.35, position: new THREE.Vector3(CX, 1, CZ) }).catch?.(() => {});
  }

  private end(win: boolean, msg: string) {
    if (!this.active) return;
    this.active = false;
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'caught the real double' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'doppelganger-swap-chase' });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'doppelganger-swap-chase' });
    }
    this.game.hud.toast(win ? 'THE REAL YOU, TAKEN DOWN' : 'CHASE LOST', msg);
    for (const d of this.doubles) { this.group.remove(d.model.object); }
    if (this.shadow) { this.group.remove(this.shadow.object); this.shadow = null; }
    this.doubles = [];
    for (const r of this.rings) r.setVisible(false);
    this.shadowRing.setVisible(false);
    this.setHud('');
  }

  private moveDouble(d: Double, dt: number) {
    if (d.tagged) { d.model.locomote(0); return; }
    const dx = d.wx - d.x, dz = d.wz - d.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.5) {
      const ang = Math.random() * Math.PI * 2;
      d.wx = THREE.MathUtils.clamp(CX + Math.cos(ang) * (20 + Math.random() * 45), CX - 85, CX + 85);
      d.wz = THREE.MathUtils.clamp(CZ + Math.sin(ang) * (20 + Math.random() * 45), CZ - 85, CZ + 85);
      return;
    }
    const sp = 1.1;
    d.x += (dx / dist) * sp * dt; d.z += (dz / dist) * sp * dt;
    const wantYaw = Math.atan2(dx, dz);
    let dy = wantYaw - d.yaw;
    d.yaw += Math.atan2(Math.sin(dy), Math.cos(dy)) * Math.min(1, 6 * dt);
    d.model.locomote(sp);
    d.model.object.position.set(d.x, this.groundY(d.x, d.z), d.z);
    d.model.object.rotation.y = d.yaw;
  }

  private moveShadow(dt: number) {
    if (!this.shadow || !this.doubles.length) return;
    // Guard the current target, hovering ~5 m off so the player must slip past.
    const t = this.doubles[this.targetIdx] ?? this.doubles[0];
    if (!t) return;
    const dx = t.x - this.shadowX, dz = t.z - this.shadowZ;
    const dist = Math.hypot(dx, dz);
    const want = dist > 6 ? 1 : dist < 3.5 ? -1 : 0;
    const sp = 3.4;
    if (want !== 0) {
      this.shadowX += (dx / Math.max(dist, 0.01)) * want * sp * dt;
      this.shadowZ += (dz / Math.max(dist, 0.01)) * want * sp * dt;
    }
    this.shadowYaw = Math.atan2(dx, dz);
    this.shadow.object.position.set(this.shadowX, this.groundY(this.shadowX, this.shadowZ), this.shadowZ);
    this.shadow.object.rotation.y = this.shadowYaw;
    this.shadow.locomote(want !== 0 ? sp : 0);
    const p = this.game.player.position;
    const pd = Math.hypot(p.x - this.shadowX, p.z - this.shadowZ);
    if (pd > SHADOW_REARM_R) this.shadowArmed = true;
    if (this.active && pd < SHADOW_CATCH_R && this.shadowArmed && !this.game.player.vehicle) {
      this.shadowArmed = false;
      this.timeLeft = Math.max(1, this.timeLeft - 10);
      this.game.hud.toast('CAUGHT BY THE SHADOW', '-10 seconds - break away and tag from behind');
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    if (!this.active && far) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const interact = (this.game as any).interact as { offer?: (o: any) => void } | undefined;

    if (!this.active) {
      this.startRing.setVisible(this.inHours());
      if (this.inHours() && !this.game.player.vehicle && !this.game.dead && interact?.offer) {
        const p = this.game.player.position;
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
          interact.offer({
            id: 'doppelganger-swap-start', x: CX, y: 1, z: CZ, r: 4, priority: 4, hold: 1,
            label: `Hunt the doubles - ${PAY.big} dollars`,
            act: () => this.start(),
          });
        }
      }
      this.setHud(this.inHours() ? '' : 'Doppelganger Swap Chase - 22:00 to 04:00, on foot');
      return;
    }

    if (this.game.player.vehicle || this.game.dead || !this.inHours()) { this.end(false, 'The chase broke - get back on foot, at night'); return; }
    this.elapsed += dt;
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'Out of time - the doubles melted into the night'); return; }

    // 1 Hz swap check (timer + swap expiry messaging only).
    this.hzAcc += dt;
    if (this.hzAcc >= 1) {
      this.hzAcc = 0;
      this.swapTimer -= 1;
      if (this.swapTimer <= 0) { this.swapTimer = SWAP_EVERY; this.doSwap(); }
    }

    const pulse = 1 + Math.sin(this.game.time * 4) * 0.15;
    for (let i = 0; i < this.doubles.length; i++) {
      const d = this.doubles[i];
      if (!d.tagged) {
        this.moveDouble(d, dt);
        const cur = i === this.targetIdx;
        this.rings[i].setVisible(true);
        this.rings[i].setColor(cur ? 0x59d8ff : 0xff4fd8);
        this.rings[i].set(d.x, this.groundY(d.x, d.z) + 0.06, d.z, cur ? 1.8 * pulse : 1.4);
      }
    }
    this.moveShadow(dt);
    if (this.shadow) {
      this.shadowRing.setVisible(true);
      this.shadowRing.setColor(0xff4444);
      this.shadowRing.set(this.shadowX, this.groundY(this.shadowX, this.shadowZ) + 0.06, this.shadowZ, 1.8 * pulse);
    }

    const cur = this.doubles[this.targetIdx];
    if (cur && !far) {
      this.blip.x = cur.x; this.blip.z = cur.z;
      this.blip.color = this.game.time < this.swappingUntil ? '#ff4444' : '#59d8ff';
      this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if ((p.x - cur.x) ** 2 + (p.z - cur.z) ** 2 < 16 && interact?.offer) {
        interact.offer({
          id: 'doppelganger-swap-tag', x: cur.x, y: 1, z: cur.z, r: 4, priority: 6, hold: TAG_HOLD,
          label: this.game.time < this.swappingUntil
            ? `Spot double ${this.targetIdx + 1} - mid-swap!`
            : `Spot double ${this.targetIdx + 1} - hold to work`,
          act: () => this.tagDouble(this.targetIdx),
        });
      }
    }
    const swapping = this.game.time < this.swappingUntil;
    this.setHud(`DOUBLES ${this.doubles.filter((d) => d.tagged).length}/4 - ${Math.ceil(this.timeLeft)}s - next: double ${this.targetIdx + 1}${swapping ? ' - SWAPPING!' : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const d of this.doubles) { this.group.remove(d.model.object); }
    if (this.shadow) { this.group.remove(this.shadow.object); this.shadow = null; }
    this.doubles = [];
    this.startRing.remove();
    for (const r of this.rings) r.remove();
    this.shadowRing.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).doppelgangerSwapChase;
  }
}
