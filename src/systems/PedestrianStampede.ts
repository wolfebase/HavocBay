/**
 * S1364 - Pedestrian Stampede: chase the pickpocket through the crowd.
 * At the plaza (192, 116; 08:00-19:00) an interact.offer starts a chase: a kid
 * (S3021: moved off the basketball-court fence to open plaza ground; the
 * shelter, deck and yellow frame are gone, the orange barriers show only
 * while a chase runs. Show spot: 178,2,98,192,2,116.)
 * thief snatches a purse, looks back, laughs and weaves off through a panicking
 * plaza (COOKBOOK G5: flees from the player, sidesteps, tires under pressure).
 * The local crowd parts around the pair and city peds are scared away. A tired
 * thief drops coins. Catch him only once pressure has winded him, then choose:
 * return the purse (PAY.gig, heat clears) or keep it (PAY.score, heat rises).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 192, CZ = 116;
const NEAR = 300;
const CHASE_SECONDS = 150;
const ARENA_R = 28; // keeps the chase mostly in the neon plaza, clear of the z=82 road
const CATCH_R = 2.3;
const CATCH_WIND = 0.55;
const PRESSURE_R = 16;
const COIN_MAX = 10;
const COIN_PAY = 15;

const _v = new THREE.Vector3();

interface Thief { model: CharacterModel; x: number; z: number; dir: number; breath: number; jukeT: number; dropT: number; tauntT: number; }
interface Victim { model: CharacterModel; x: number; z: number; heading: number; }
interface CrowdPed { model: CharacterModel; angle: number; radius: number; dir: number; speed: number; }
interface Coin { h: InstHandle; x: number; z: number; active: boolean; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  g.rotateY(ry); g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}

export class PedestrianStampede implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // barriers only: visible while a chase runs
  private ring!: InstHandle;
  private beacon!: InstHandle;
  private purse!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private phase: 'idle' | 'grab' | 'chase' | 'talking' = 'idle';
  private thief: Thief | null = null;
  private victim: Victim | null = null;
  private crowd: CrowdPed[] = [];
  private coins: Coin[] = [];
  private timeLeft = 0;
  private grabT = 0;
  private scareCd = 0;
  private coinsGot = 0;
  private hzAcc = 0;
  private externalNear = 0;
  private wins = 0;
  private keeps = 0;
  constructor(private game: Game) {
    (game as any).pedestrianStampede = this;
    this.group.name = 'pedestrian-stampede';
    this.runGroup.name = 'stampede-barriers';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.buildPlaza();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.4, color: 0xffd23f, owner: this.group, visible: false });
    this.beacon = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.2, sy: 16, sz: 1.2, color: 0xffd23f, owner: this.group, visible: false });
    this.purse = inst.add('box', { x: CX, y: 0.9, z: CZ, sx: 0.55, sy: 0.45, sz: 0.2, color: 0xc93a6b, owner: this.group, visible: false });
    for (let i = 0; i < COIN_MAX; i++) this.coins.push({ h: inst.add('orb', { x: 0, y: 0.35, z: 0, scale: 0.22, color: 0xffd23f, owner: this.group, visible: false }), x: 0, z: 0, active: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.load();
    game.bus.on('playerDied', () => { if (!this.disposed && this.phase !== 'idle') this.endChase(false, 'You went down in the crowd'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'stampede', name: 'STAMPEDE', glyph: 'S', bg: '#b8862a',
        rows: () => [
          { t: 'Pedestrian Stampede', s: this.phase === 'idle' ? '08:00-19:00, catch the pickpocket kid' : `Chase live - ${Math.ceil(this.timeLeft)}s left, wind him down`, c: '#ffd23f' },
          { t: 'Start a chase', s: this.phase === 'idle' ? `Return pays ${PAY.gig} / keep pays ${PAY.score}` : 'Chase live', act: () => this.startChase() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildPlaza() {
    // Idle: one sign and one bench on open plaza ground - nothing else.
    props.add(this.group, 'sign', { x: CX - 6, y: 0.35, z: CZ + 5, rotY: 0.4, text: 'PICKPOCKET\nCHASE', color: 0xffd23f });
    props.add(this.group, 'bench', { x: CX + 6, y: 0, z: CZ + 5, rotY: -0.4 });
    // Run only: ring of orange barriers 11 m out, shown while a chase runs.
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) {
      const a = Math.PI * 0.15 + i * Math.PI * 0.18;
      part(parts, new THREE.BoxGeometry(3, 0.8, 0.18), 0xff8a3c, CX + Math.cos(a) * 11, 0.4, CZ + Math.sin(a) * 11, -a);
      part(parts, new THREE.BoxGeometry(3, 0.8, 0.18), 0xff8a3c, CX + Math.cos(a + Math.PI) * 11, 0.4, CZ + Math.sin(a + Math.PI) * 11, -a);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.2 }));
      mesh.name = 'stampede-barriers'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 19; }
  private active(): boolean { return this.phase !== 'idle'; }
  private scareCrowd(x: number, z: number) {
    try { (this.game as any).pedestrians?.scare?.(_v.set(x, 1, z), 28); } catch { /* city peds optional */ }
  }
  private playSnd(path: string, vol = 0.5) { try { (this.game as any).audio?.play(path, { volume: vol }); } catch { /* optional */ } }

  private makePed(i: number, female: boolean, kind: 'casual' | 'worker' | 'beach', scale: number): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    try { m.applyLook(randomLook(kind, female, () => 0.19 + i * 0.11)); } catch { /* default look */ }
    if (scale !== 1) m.object.scale.setScalar(scale);
    this.group.add(m.object);
    return m;
  }

  private countExternalPeds(): number {
    const peds: { position?: THREE.Vector3; alive?: boolean }[] = (this.game as any).pedestrians?.peds ?? [];
    let n = 0;
    for (let i = 0; i < peds.length; i++) {
      const p = peds[i];
      if (p?.alive !== false && p.position && Math.hypot(p.position.x - CX, p.position.z - CZ) < 60) n++;
    }
    return n;
  }

  private startChase() {
    if (this.disposed || this.active() || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('STAMPEDE', 'Go to the plaza sign first'); return; }
    if (!this.openHours()) { this.game.hud.toast('PLAZA QUIET', 'Crowds run 08:00-19:00'); return; }
    this.runGroup.visible = true;
    this.externalNear = this.countExternalPeds();
    const crowdCount = this.externalNear >= 6 ? 4 : 8;
    this.crowd = [];
    for (let i = 0; i < crowdCount; i++) {
      const m = this.makePed(10 + i, i % 2 === 1, i % 3 ? 'casual' : 'worker', 1);
      const angle = (i / crowdCount) * Math.PI * 2 + 0.4;
      const radius = 12 + (i % 3) * 4; // max 20: crowd stays in the plaza, off the z=82 road
      m.object.position.set(CX + Math.cos(angle) * radius, 0, CZ + Math.sin(angle) * radius);
      m.whenReady.then(() => { try { m.play('walk', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.crowd.push({ model: m, angle, radius, dir: i % 2 ? 1 : -1, speed: 1.3 + (i % 3) * 0.25 });
    }
    const vm = this.makePed(40, true, 'casual', 1);
    vm.object.position.set(CX + 10, 0, CZ + 4); vm.object.rotation.y = Math.PI;
    vm.whenReady.then(() => { try { vm.play('idle', 0); } catch { /* optional */ } }).catch(() => {});
    this.victim = { model: vm, x: CX + 10, z: CZ + 4, heading: 0 };
    const tm = this.makePed(41, false, 'casual', 0.68);
    tm.object.position.set(CX + 5, 0, CZ + 8);
    tm.whenReady.then(() => { try { tm.play('walk', 0); } catch { /* optional */ } }).catch(() => {});
    this.thief = { model: tm, x: CX + 5, z: CZ + 8, dir: Math.atan2(5, -4), breath: 1, jukeT: 0, dropT: 2, tauntT: 0 };
    this.phase = 'grab'; this.grabT = 1.6; this.timeLeft = CHASE_SECONDS; this.scareCd = 0; this.coinsGot = 0; this.hzAcc = 0;
    for (const c of this.coins) { c.active = false; c.h.setVisible(false); }
    this.purse.setTRS(CX + 10, 0.9, CZ + 4, 0.55, 0.45, 0.2); this.purse.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'pedestrian-stampede', text: 'A pickpocket grabbed a purse - chase him through the plaza' });
    this.game.hud.toast('A PURSE IS GONE!', 'The kid is right there - get on his trail before he vanishes into the crowd');
    this.playSnd('/assets/audio/kenney-interface-sounds/select_001.ogg');
  }

  private stepGrab(dt: number) {
    const t = this.thief, v = this.victim; if (!t || !v) return;
    const dx = v.x - t.x, dz = v.z - t.z, d = Math.hypot(dx, dz);
    if (d > 0.3) { const sp = Math.min(6 * dt, d); t.x += (dx / d) * sp; t.z += (dz / d) * sp; t.dir = Math.atan2(dx, dz); }
    t.model.object.position.set(t.x, 0, t.z); t.model.object.rotation.y = t.dir;
    try { t.model.locomote(d > 0.3 ? 6 : 0); t.model.update(dt); } catch { /* not ready */ }
    this.purse.setTRS(v.x, 0.9, v.z, 0.55, 0.45, 0.2);
    if (d <= 0.3) {
      this.grabT -= dt;
      if (this.grabT <= 0) {
        this.phase = 'chase'; this.scareCd = 0;
        this.purse.setTRS(t.x, 0.9, t.z, 0.55, 0.45, 0.2);
        this.game.hud.toast('PURSE SNATCHED!', 'He looks back and laughs - chase him! Stay close to wind him down');
        this.scareCrowd(t.x, t.z);
        this.playSnd('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
      }
    }
  }

  private stepThief(dt: number) {
    const t = this.thief; if (!t) return;
    const p = this.game.player.position;
    const dx = t.x - p.x, dz = t.z - p.z, dist = Math.hypot(dx, dz);
    const chased = dist < PRESSURE_R;
    t.breath = Math.max(0, Math.min(1, t.breath + (chased ? -0.11 : 0.16) * dt));
    t.jukeT -= dt; t.tauntT -= dt;
    if (chased) {
      let want = Math.atan2(dx, dz);
      const ox = t.x - CX, oz = t.z - CZ;
      if (ox * ox + oz * oz > ARENA_R * ARENA_R) want = Math.atan2(-ox, -oz);
      if (dist < 5 && t.jukeT <= 0) {
        t.jukeT = t.breath < 0.4 ? 3.2 : 1.6 + Math.random();
        t.dir += (Math.random() < 0.5 ? 1 : -1) * (t.breath < 0.4 ? 0.7 : 1.5);
        if (t.tauntT <= 0) { t.tauntT = 5; this.game.hud.toast('HE LAUGHS IT OFF!', t.breath < 0.4 ? 'He is winded - press in!' : 'Too easy for him - stay on him to tire him out'); }
      }
      const off = want - t.dir;
      t.dir += Math.atan2(Math.sin(off), Math.cos(off)) * Math.min(1, dt * (t.breath < 0.4 ? 1.6 : 3));
    }
    const speed = chased ? 4.4 + t.breath * 4.2 : 1.2;
    t.x += Math.sin(t.dir) * speed * dt; t.z += Math.cos(t.dir) * speed * dt;
    const rr = Math.hypot(t.x - CX, t.z - CZ);
    if (rr > ARENA_R) { t.x = CX + (t.x - CX) / rr * ARENA_R; t.z = CZ + (t.z - CZ) / rr * ARENA_R; t.dir = Math.atan2(CX - t.x, CZ - t.z); }
    t.model.object.position.set(t.x, 0, t.z); t.model.object.rotation.y = t.dir;
    try { t.model.locomote(speed); t.model.update(dt); } catch { /* not ready */ }
    this.purse.setTRS(t.x, 0.9, t.z, 0.55, 0.45, 0.2);
    if (t.breath < 0.45 && chased) {
      t.dropT -= dt;
      if (t.dropT <= 0) {
        t.dropT = 2.2;
        const c = this.coins.find((k) => !k.active);
        if (c) { c.active = true; c.x = t.x; c.z = t.z; c.h.set(c.x, 0.35, c.z, 0.22); c.h.setVisible(true); this.game.hud.toast('COINS DROP!', 'He fumbles - grab them as you close in'); }
      }
    }
  }

  private stepVictim(dt: number) {
    const v = this.victim; if (!v) return;
    const o = v.model.object;
    if (this.phase === 'chase') {
      let dx = CX - v.x, dz = CZ - v.z;
      const d = Math.hypot(dx, dz) || 1; dx /= d; dz /= d;
      v.x += dx * 3 * dt; v.z += dz * 3 * dt;
      v.heading = Math.atan2(dx, dz);
    }
    o.position.set(v.x, 0, v.z); o.rotation.y = v.heading;
    try { v.model.locomote(this.phase === 'chase' ? 3 : 0); v.model.update(dt); } catch { /* not ready */ }
  }

  private updateCrowd(dt: number) {
    const p = this.game.player.position;
    for (const c of this.crowd) {
      const panicking = this.phase === 'chase';
      c.angle += c.dir * c.speed * (panicking ? 2.4 : 1) * dt / c.radius;
      const o = c.model.object;
      let x = CX + Math.cos(c.angle) * c.radius, z = CZ + Math.sin(c.angle) * c.radius;
      let px = 0, pz = 0;
      if (this.thief) { const d = Math.hypot(x - this.thief.x, z - this.thief.z); if (d < 7 && d > 0.01) { px += (x - this.thief.x) / d * (1 - d / 7) * 3; pz += (z - this.thief.z) / d * (1 - d / 7) * 3; } }
      const dp = Math.hypot(x - p.x, z - p.z);
      if (dp < 6 && dp > 0.01) { px += (x - p.x) / dp * (1 - dp / 6) * 2.5; pz += (z - p.z) / dp * (1 - dp / 6) * 2.5; }
      o.position.set(x + px, 0, z + pz);
      o.rotation.y = Math.atan2(Math.cos(c.angle) * c.dir, -Math.sin(c.angle) * c.dir);
      try { c.model.locomote(panicking ? 4 : 1.5); c.model.update(dt); } catch { /* not ready */ }
    }
  }

  private collectCoins() {
    const p = this.game.player.position;
    for (const c of this.coins) {
      if (!c.active) continue;
      if ((p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 6.25) {
        c.active = false; c.h.setVisible(false); this.coinsGot++;
        this.game.bus.emit('cash', { amount: COIN_PAY, reason: 'coin dropped by the pickpocket' });
        this.playSnd('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.35);
      }
    }
  }

  private async catchThief() {
    const t = this.thief; if (!t || this.phase !== 'chase') return;
    this.phase = 'talking';
    t.model.object.rotation.y = Math.atan2(this.game.player.position.x - t.x, this.game.player.position.z - t.z);
    let choice: string | null = null;
    try {
      choice = await (this.game as any).dialogue?.play([
        { who: 'Kid Thief', text: 'You caught me. Purse is yours, I swear. ...Unless you want to be the one who keeps it, huh?' },
        { who: 'player', text: 'The lady is waiting.', choice: [
          { label: 'Return the purse - earn trust, clear heat', value: 'return' },
          { label: 'Keep the purse - fat payout, heat follows', value: 'keep' },
        ] },
      ]);
    } catch { choice = null; }
    if (this.disposed || this.phase !== 'talking') return;
    const keep = choice === 'keep';
    this.wins++; if (keep) this.keeps++; this.save();
    this.game.bus.emit('cash', { amount: keep ? PAY.score : PAY.gig, reason: keep ? 'purse kept by the player' : 'purse returned to its owner' });
    if (keep) { try { this.game.wanted.addHeat(80); } catch { /* optional */ } }
    else { try { this.game.wanted.addHeat(-30); } catch { /* optional */ } }
    this.game.hud.toast(keep ? 'PURSE KEPT!' : 'PURSE RETURNED!', keep ? `+${PAY.score} dollars - the lady saw you, heat is up` : `+${PAY.gig} dollars - heat easing off`);
    this.game.bus.emit('mission', { kind: 'pass', id: 'pedestrian-stampede', text: keep ? 'Purse kept' : 'Purse returned' });
    this.playSnd(keep ? '/assets/audio/kenney-interface-sounds/error_001.ogg' : '/assets/audio/kenney-interface-sounds/confirm_001.ogg');
    this.endChase(true);
  }

  private endChase(_ok = false, why = '') {
    if (this.phase === 'idle') return;
    this.phase = 'idle';
    this.runGroup.visible = false;
    this.ring.setVisible(false); this.beacon.setVisible(false); this.purse.setVisible(false);
    if (this.thief) { try { this.group.remove(this.thief.model.object); } catch { /* gone */ } this.thief = null; }
    if (this.victim) { try { this.group.remove(this.victim.model.object); } catch { /* gone */ } this.victim = null; }
    for (const c of this.crowd) { try { this.group.remove(c.model.object); } catch { /* gone */ } }
    this.crowd = [];
    for (const c of this.coins) { c.active = false; c.h.setVisible(false); }
    this.setHud('');
    if (!_ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'pedestrian-stampede', text: why }); this.game.hud.toast('CHASE OVER', why); }
  }

  private hzTick() {
    this.externalNear = this.countExternalPeds();
    if (this.phase === 'chase' && this.thief) this.scareCrowd(this.thief.x, this.thief.z);
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active();
    if (!camNear && !this.active()) { this.setHud(''); return; }
    const p = this.game.player.position;
    this.runGroup.visible = this.active();
    this.hzAcc += d;
    if (this.hzAcc >= 1) { this.hzAcc -= 1; this.hzTick(); }
    if (!this.active()) {
      this.ring.set(CX, 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setVisible(camNear);
      if (camNear) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.openHours() ? '#ffd23f' : '#888888'; this.blip.size = 8; this.game.frameBlips.push(this.blip); }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'stampede-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: this.openHours() ? `Chase the pickpocket - return pays ${PAY.gig} dollars, keeping pays ${PAY.score} dollars` : 'Plaza quiet - crowds run 08:00-19:00',
          act: () => this.startChase(),
        });
      }
      this.setHud(camNear ? `PICKPOCKET CHASE - wind the kid down by staying close, return ${PAY.gig} dollars or keep ${PAY.score} dollars - chases won ${this.wins}` : '');
      return;
    }
    if (this.phase === 'chase') {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.endChase(false, 'He slipped into the crowd and vanished'); return; }
    }
    if (Math.hypot(cam.x - CX, cam.z - CZ) < 160) {
      if (this.phase === 'grab') this.stepGrab(d);
      else if (this.phase === 'chase') { this.stepThief(d); this.collectCoins(); }
      if (this.phase !== 'talking') this.stepVictim(d);
      this.updateCrowd(d);
    }
    const t = this.thief; if (!t) return;
    this.blip.x = t.x; this.blip.z = t.z; this.blip.color = t.breath < CATCH_WIND ? '#3cdc5a' : '#ff5a3c'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    this.ring.set(t.x, 0.06, t.z, 2.0 + Math.sin(this.game.time * 5) * 0.25);
    this.ring.setColor(t.breath < CATCH_WIND ? 0x3cdc5a : 0xff5a3c);
    this.beacon.setTRS(t.x, 0, t.z, 1.2, 16, 1.2);
    this.beacon.setVisible(true);
    const dist = Math.hypot(p.x - t.x, p.z - t.z);
    const winded = t.breath < CATCH_WIND;
    if (this.phase === 'chase' && !this.game.dead && !this.game.player.vehicle && dist < CATCH_R) {
      (this.game as any).interact?.offer({
        id: 'stampede-catch', x: t.x, y: 1.2, z: t.z, r: CATCH_R, priority: 7,
        label: winded ? 'Grab the winded kid thief!' : `Too fresh - wind him down first (${Math.round(t.breath * 100)}% wind)`,
        act: () => { if (winded) this.catchThief(); },
      });
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.phase === 'grab' ? 'HE IS GRABBING THE PURSE - move in!' : this.phase === 'talking' ? 'Caught him - choose what happens to the purse' : `CHASE THE KID - ${Math.round(dist)}m away - wind ${Math.round(t.breath * 100)}%${winded ? ' - CATCHABLE!' : ' - stay close to tire him'} - coins ${this.coinsGot} - ${mins}:${String(secs).padStart(2, '0')} left${this.game.player.vehicle ? ' - get out on foot' : ''}`);
  }

  busy(): boolean { return this.active(); }

  debug() {
    return {
      active: this.active(), phase: this.phase, visible: this.group.visible,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), wins: this.wins, keeps: this.keeps, open: this.openHours(),
      breath: this.thief ? Math.round(this.thief.breath * 100) / 100 : null, coinsGot: this.coinsGot,
      crowd: this.crowd.length, externalNear: this.externalNear, hasThief: !!this.thief, hasVictim: !!this.victim, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-pedestrian-stampede') ?? '{}'); this.wins = Number(s.wins) || 0; this.keeps = Number(s.keeps) || 0; } catch { this.wins = 0; this.keeps = 0; } }
  private save() { try { localStorage.setItem('havocbay-pedestrian-stampede', JSON.stringify({ wins: this.wins, keeps: this.keeps })); } catch { /* private mode */ } }

  dispose() {
    this.disposed = true;
    this.phase = 'idle';
    try { this.ring.remove(); this.beacon.remove(); this.purse.remove(); for (const c of this.coins) c.h.remove(); } catch { /* already gone */ }
    if (this.thief) { try { this.group.remove(this.thief.model.object); } catch { /* gone */ } this.thief = null; }
    if (this.victim) { try { this.group.remove(this.victim.model.object); } catch { /* gone */ } this.victim = null; }
    for (const c of this.crowd) { try { this.group.remove(c.model.object); } catch { /* gone */ } }
    this.crowd = [];
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).pedestrianStampede;
  }
}
