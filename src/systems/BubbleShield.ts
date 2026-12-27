/**
 * S1917 - Bubble Shield: a soap dome, a shrinking clock.
 * On the sidewalk at (-51, 151), 13 m off the 164 road and 31 m off -82,
 * hours 12:00-20:00. Blow a dome around yourself: peds and barrels bounce off
 * it, but every bounce shrinks it and rain shrinks it faster, so you blow a big
 * dome, take a few hits and blow again. Hold a dome through 12 bounces for
 * PAY.petty. A dome popped under 2 m costs 10 s, a ped through the dome costs 10 s.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';

const CX = -51, CZ = 151;          // stall centre / anchor
const SX = -51, SZ = 151;          // stall, 13 m off the 164 road, 31 m off -82
const NEAR = 300, PED_N = 12, BARRELS = 6;
const GOAL = 12, RUN_T = 60, START_R = 9, POP_R = 2, PENALTY = 10;
const OPEN_H = 12, CLOSE_H = 20;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface HeroPed { model: CharacterModel; x: number; z: number; speed: number; retreat: number; cd: number; through: boolean; }
interface Barrel { h: InstHandle; x: number; z: number; vx: number; vz: number; flying: boolean; }
interface Puff { x: number; z: number; t: number; }

export class BubbleShield implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private domeMat = mats.uniqueBasic({ color: 0x9fe8ff, transparent: true, opacity: 0.2, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  private dome: THREE.Mesh;
  private ring!: InstHandle;
  private puffs!: InstBatch;
  private blip: Blip = { x: SX, z: SZ, color: '#7fe8ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private run = false;            // a 12-bounce attempt is live
  private domeOn = false;
  private radius = 0;
  private bounces = 0;
  private timeLeft = 0;
  private popCd = 0;              // re-blow cooldown
  private checkAcc = 0;           // 10 Hz bounce check
  private barrels: Barrel[] = [];
  private peds: HeroPed[] = [];
  private puffList: Puff[] = [];
  private cityCd = new Map<object, number>();
  private best = 0;
  private rounds = 0;

  constructor(private game: Game) {
    (game as any).bubbleShield = this;
    this.group.name = 'bubble-shield';
    this.game.gfx.scene.add(this.group);
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), this.domeMat);
    this.dome.name = 'bubble-dome'; this.dome.castShadow = false; this.dome.visible = false;
    this.dome.userData.hero = true;
    this.group.add(this.dome);
    props.add(this.group, 'stall', { x: SX, z: SZ, rotY: -Math.PI / 4, text: 'BUBBLE', color: 0x35c8ff });
    props.add(this.group, 'lamp', { x: SX - 3.2, z: SZ + 1.5, color: 0xffd27a });
    props.add(this.group, 'neon', { x: SX + 0.4, y: 4.2, z: SZ - 1.6, rotY: Math.PI / 4, text: 'BUBBLE', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: SX + 4.2, z: SZ + 3.2, rotY: 0.5, color: 0x6b4a2e });
    props.add(this.group, 'bench', { x: SX - 4.4, z: SZ - 2.6, rotY: Math.PI / 4, color: 0x9a6a3a });
    this.ring = inst.add('ring', { x: SX, y: 0.08, z: SZ, scale: 3.2, color: 0x7fe8ff, owner: this.group });
    this.puffs = inst.batch('orb', PED_N, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 0.55, 0.55) });
    this.puffs.visible = false;
    for (let i = 0; i < BARRELS; i++) {
      const bx = SX + 2.4 + i * 1.25, bz = SZ - 3.4 + (i % 2) * 1.4;
      const h = inst.add('box', { x: bx, y: 0.5, z: bz, sx: 0.72, sy: 1, sz: 0.72, color: i % 2 ? 0xb8452a : 0x2a7a9a, owner: this.group });
      this.barrels.push({ h, x: bx, z: bz, vx: 0, vz: 0, flying: false });
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfefff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'bubble-shield', name: 'BUBBLE', glyph: 'O', bg: '#1a6a8a',
        rows: () => [
          { t: 'Bubble Shield', s: this.run ? `${this.bounces}/${GOAL} bounces - ${Math.ceil(this.timeLeft)}s left` : this.open() ? `12 bounces pays ${PAY.petty} dollars` : `Closed - ${OPEN_H}:00-${CLOSE_H}:00`, c: '#7fe8ff' },
          { t: 'Blow a dome', s: this.run ? 'Dome live' : `Goal ${GOAL} bounces`, act: () => this.blow(true) },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private raining(): boolean {
    const w: any = (this.game as any).weather;
    if (w?.raining === true) return true;
    if (w?.cur) return w.cur.rain > 0.3 || w.cur.storm > 0.15;
    return w?.name === 'rain' || w?.name === 'storm';
  }
  private sound(path: string, v: number) { try { (this.game as any).audio?.play(path, { volume: v }); } catch { /* optional */ } }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  /** Start (or, mid-run, re-blow) a dome. From the stall offer = fresh run; from the player = top-up. */
  private blow(fresh: boolean) {
    if (this.disposed || this.game.dead || this.game.player.vehicle) return;
    if (fresh && !this.run) {
      if (!this.open()) { this.game.hud.toast('BUBBLE SHIELD', `Closed - ${OPEN_H}:00-${CLOSE_H}:00`); return; }
      const p = this.game.player.position;
      if (Math.hypot(p.x - SX, p.z - SZ) > 7) { this.game.hud.toast('BUBBLE SHIELD', 'Go to the BUBBLE stall first'); return; }
      this.run = true; this.bounces = 0; this.timeLeft = RUN_T; this.rounds++;
      this.game.bus.emit('mission', { kind: 'start', id: 'bubble-shield', text: `Hold a dome through ${GOAL} bounces` });
      this.game.hud.toast('BLOWN!', `Hold through ${GOAL} bounces - ${PAY.petty} dollars${this.raining() ? ' - rain shrinks it fast' : ''}`);
      this.spawnPeds();
    }
    if (this.domeOn && this.popCd > 0) return;
    const wasOn = this.domeOn;
    this.domeOn = true; this.popCd = 5;
    this.radius = wasOn && !fresh ? Math.max(this.radius, 7) : START_R;
    if (!fresh && wasOn) { this.timeLeft -= 4; this.game.hud.toast('RE-BLOWN', `Dome back up - 4 s cost`); }
    this.tossBarrels();
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.55);
  }

  private spawnPeds() {
    this.clearPeds();
    const p = this.game.player.position;
    for (let i = 0; i < PED_N; i++) {
      const ang = (i / PED_N) * Math.PI * 2 + Math.random() * 0.3;
      const dist = 15 + Math.random() * 5;
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.11));
      const x = p.x + Math.cos(ang) * dist, z = p.z + Math.sin(ang) * dist;
      m.object.position.set(x, 0, z); m.object.rotation.y = Math.atan2(p.x - x, p.z - z);
      m.whenReady.then(() => { try { m.play('walk', 0); } catch { /* anim optional */ } }).catch(() => {});
      this.group.add(m.object);
      this.peds.push({ model: m, x, z, speed: 1.5 + Math.random() * 0.7, retreat: 0, cd: 0, through: false });
    }
  }
  private clearPeds() {
    for (const v of this.peds) { this.group.remove(v.model.object); try { v.model.whenReady.catch(() => {}); } catch { /* gone */ } }
    this.peds.length = 0;
  }

  private tossBarrels() {
    const p = this.game.player.position;
    for (const b of this.barrels) {
      if (b.flying) continue;
      const dx = b.x - p.x, dz = b.z - p.z, d = Math.hypot(dx, dz);
      if (d > this.radius + 1.6 || d < 0.5) continue;
      b.flying = true; b.vx = (dx / d) * 7; b.vz = (dz / d) * 7;
      this.registerBounce(b.x, b.z);
    }
  }

  private registerBounce(x: number, z: number) {
    this.bounces++; this.radius = Math.max(0, this.radius - 0.22);
    this.puffList.push({ x, z, t: 0.45 });
    if (this.puffList.length > PED_N) this.puffList.shift();
    this.sound(this.bounces >= GOAL ? '/assets/audio/kenney-interface-sounds/success_001.ogg' : '/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.45);
    if (this.bounces >= GOAL) this.finish(true);
  }

  private penalise(reason: string) {
    this.timeLeft -= PENALTY;
    this.game.hud.toast('PENALTY -10s', reason);
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
    if (this.timeLeft <= 0) this.end(false, `${reason} - out of time`);
  }

  private finish(ok: boolean) {
    if (!this.run) return;
    this.run = false; this.domeOn = false; this.dome.visible = false;
    this.clearPeds();
    if (ok) {
      this.best = Math.max(this.best, GOAL);
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'bubble shield - 12 bounces' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'bubble-shield', text: `${GOAL} bounces - +${PAY.petty} dollars` });
      this.game.hud.toast('SHIELD HELD!', `${GOAL} bounces - +${PAY.petty} dollars`);
    }
    this.setHud(''); this.puffList.length = 0;
  }
  private end(ok: boolean, why: string) {
    if (!this.run) return;
    this.finish(ok);
    if (!ok) { this.game.bus.emit('mission', { kind: 'fail', id: 'bubble-shield', text: why }); this.game.hud.toast('SHIELD DOWN', why); }
  }

  /** 10 Hz only: local peds, then city peds when the world provides them. */
  private bounceCheck() {
    if (!this.domeOn || !this.run) return;
    const p = this.game.player.position;
    const r = this.radius;
    for (const v of this.peds) {
      if (v.cd > 0) continue;
      const dx = v.x - p.x, dz = v.z - p.z, d = Math.hypot(dx, dz);
      if (d < r - 0.4) { // through the dome
        v.through = true; v.retreat = 2.5; v.cd = 3;
        this.penalise('A ped slipped through the dome');
      } else if (d < r + 0.55) {
        v.x = p.x + (dx / (d || 1)) * (r + 1.3); v.z = p.z + (dz / (d || 1)) * (r + 1.3);
        v.retreat = 1.6 + Math.random() * 0.8; v.cd = 2.6;
        this.registerBounce(v.x, v.z);
        if (!this.run) return;
      }
    }
    const city: any[] = (this.game as any).pedestrians?.peds ?? [];
    if (city.length) {
      for (const cp of city) {
        if (!cp?.position || cp.alive === false || cp.state === 'dead') continue;
        const cd = this.cityCd.get(cp) ?? -9;
        if (this.game.time - cd < 3) continue;
        const dx = cp.position.x - p.x, dz = cp.position.z - p.z, d = Math.hypot(dx, dz);
        if (d < r + 0.55 && d > 0.5) {
          cp.position.x = p.x + (dx / d) * (r + 1.4); cp.position.z = p.z + (dz / d) * (r + 1.4);
          this.cityCd.set(cp, this.game.time);
          this.registerBounce(cp.position.x, cp.position.z);
          if (!this.run) return;
        }
      }
    }
  }

  private movePeds(dt: number) {
    const p = this.game.player.position;
    for (const v of this.peds) {
      v.cd = Math.max(0, v.cd - dt);
      const dx = p.x - v.x, dz = p.z - v.z, d = Math.hypot(dx, dz) || 1;
      const away = v.retreat > 0 || v.through;
      v.retreat = Math.max(0, v.retreat - dt);
      const sp = away ? v.speed * 1.25 : v.speed;
      const ux = (away ? -dx : dx) / d, uz = (away ? -dz : dz) / d;
      v.x += ux * sp * dt; v.z += uz * sp * dt;
      v.model.object.position.set(v.x, 0, v.z);
      v.model.object.rotation.y = Math.atan2(ux, uz);
      try { v.model.locomote(sp); v.model.update(dt); } catch { /* anim optional */ }
    }
  }

  private syncPuffs() {
    this.puffs.visible = this.puffList.length > 0;
    this.puffs.count = this.puffList.length;
    for (let i = 0; i < this.puffList.length; i++) {
      const f = this.puffList[i];
      const s = 1 + (0.45 - f.t) * 2.2;
      _m.makeTranslation(f.x, 1.1, f.z).scale(new THREE.Vector3(s, s, s));
      this.puffs.setMatrixAt(i, _m);
      _c.setHex(0xbfefff); this.puffs.setColorAt(i, _c);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.visible = near; this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    this.popCd = Math.max(0, this.popCd - d);

    if (!this.run) {
      this.dome.visible = false; this.ring.set(SX, 0.08, SZ, 3.2 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setColor(this.open() ? 0x7fe8ff : 0x5a6a72); this.ring.setVisible(true);
      this.puffList.length = 0; this.syncPuffs();
      if (Math.hypot(p.x - SX, p.z - SZ) < 40) { this.blip.x = SX; this.blip.z = SZ; this.blip.color = this.open() ? '#7fe8ff' : '#5a6a72'; this.game.frameBlips.push(this.blip); }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 20.25) {
        (this.game as any).interact?.offer({
          id: 'bubble-shield-blow', x: SX, y: 1, z: SZ, r: 4.5, priority: 4,
          label: this.open() ? `Blow a bubble dome - ${GOAL} bounces pays ${PAY.petty} dollars` : `Bubble Shield (closed - ${OPEN_H}:00-${CLOSE_H}:00)`,
          act: () => this.blow(true),
        });
      }
      this.setHud(this.open() ? `BUBBLE SHIELD - ${GOAL} bounces, finish pays ${PAY.petty} dollars${this.raining() ? ' (rain shrinks domes fast)' : ''}` : `BUBBLE SHIELD - closed ${OPEN_H}:00-${CLOSE_H}:00`);
      return;
    }

    // run live: clock, shrink, dome follows the player
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(false, 'Out of time'); return; }
    if (this.domeOn) {
      this.radius -= (this.raining() ? 0.55 : 0.22) * d;
      if (this.radius < POP_R) {
        this.domeOn = false; this.dome.visible = false;
        this.penalise('Dome popped under 2 m - blow again');
      }
    }
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.bounceCheck(); if (!this.run) return; }
    this.movePeds(d);
    for (const b of this.barrels) {
      if (!b.flying) { b.h.set(b.x, 0.5, b.z); continue; }
      b.x += b.vx * d; b.z += b.vz * d; b.vx *= 0.9; b.vz *= 0.9;
      b.h.set(b.x, 0.5, b.z);
      if (Math.hypot(b.vx, b.vz) < 0.4) { b.flying = false; b.h.set(b.x, 0.5, b.z); }
    }
    if (this.domeOn) {
      const wob = 1 + Math.sin(this.game.time * 5) * 0.015;
      this.dome.visible = true;
      this.dome.position.set(p.x, this.radius * 0.62, p.z);
      this.dome.scale.setScalar(this.radius * wob);
      this.domeMat.opacity = this.raining() ? 0.3 : 0.2;
      this.ring.set(p.x, 0.08, p.z, this.radius); this.ring.setColor(this.raining() ? 0xffd27a : 0x7fe8ff); this.ring.setVisible(true);
    } else this.ring.setVisible(false);
    for (let i = this.puffList.length - 1; i >= 0; i--) { this.puffList[i].t -= d; if (this.puffList[i].t <= 0) this.puffList.splice(i, 1); }
    this.syncPuffs();
    this.blip.x = p.x; this.blip.z = p.z; this.blip.color = this.domeOn ? '#7fe8ff' : '#ff8a6a'; this.game.frameBlips.push(this.blip);
    if (!this.game.player.vehicle && this.popCd <= 0) {
      (this.game as any).interact?.offer({
        id: 'bubble-shield-reblow', x: p.x, y: 1, z: p.z, r: 3, priority: 5,
        label: this.domeOn ? `Re-blow dome - back to ${Math.round(Math.max(this.radius, 7))} m, costs 4 s` : 'Blow a fresh dome',
        act: () => this.blow(false),
      });
    }
    this.setHud(`BUBBLE ${this.bounces}/${GOAL} - ${this.domeOn ? `${Math.max(0, this.radius).toFixed(1)} m` : 'POPPED'} - ${Math.ceil(this.timeLeft)}s${this.raining() ? ' - RAIN' : ''}`);
  }

  busy(): boolean { return this.run; }
  start() { this.blow(true); }
  stop() { this.end(false, 'Shield stopped'); }
  debug() {
    return { active: this.run, visible: this.visible, dome: this.domeOn, radius: Math.round(this.radius * 100) / 100,
      bounces: this.bounces, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      open: this.open(), raining: this.raining(), peds: this.peds.length, best: this.best, rounds: this.rounds, x: CX, z: CZ };
  }

  dispose() {
    this.disposed = true; this.run = false; this.domeOn = false;
    this.clearPeds();
    this.setHud(''); this.hud?.remove(); this.hud = null;
    try { this.puffs.dispose(); this.ring.remove(); } catch { /* already gone */ }
    for (const b of this.barrels) b.h.remove();
    this.barrels.length = 0;
    this.domeMat.dispose(); this.dome.geometry.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.dome.geometry) m.geometry.dispose(); });
    delete (this.game as any).bubbleShield;
  }
}
