import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, LOOKS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

const OX = 16, OZ = -685; // flat northern field (was open sea at -287, 831)
const NEAR = 300;
const OPEN_H = 11, CLOSE_H = 18;
const SET_TIME = 240, TUNE_TIME = 6, TUNES = 6, MAX_CROWD = 12;
const TUNE_NAMES = ['Harbour Reel', 'Coin Toss Waltz', 'Bellows Breakdown', 'Sidewalk Strut', 'Golden Grinder', 'Encore Ramble'];

interface CrowdPed { m: CharacterModel; x: number; z: number; ang: number; r: number; anim: string }

export class OrganGrinderGold implements System {
  static anchor = { x: OX, z: OZ, r: 140 };
  private group = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private ring: InstHandle;
  private coins!: InstBatch;
  private rippleMat!: THREE.MeshBasicMaterial;
  private ripple!: THREE.Mesh<THREE.CircleGeometry>;
  private bellows: THREE.Mesh | null = null;
  private grinder!: CharacterModel;
  private cop!: CharacterModel;
  private crowd: CrowdPed[] = [];
  private blip: Blip = { x: OX, z: OZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private active = false;
  private playing = false;
  private loud = false;
  private tuneT = 0;
  private setT = 0;
  private tunesPlayed = 0;
  private crowdN = 3;
  private noise = 0;
  private copState: 'none' | 'coming' | 'leaving' = 'none';
  private copX = 0; private copZ = 0; private copT = 0;
  private coinT = 0;
  private baseY = 0;
  private acc = 0;

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }
  private idleT = 0;
  private pulse = 0;
  private earned = 0;

  constructor(private game: Game) {
    (game as any).organGrinderGold = this;
    this.group.name = 'organ-grinder-gold';
    this.game.gfx.scene.add(this.group);
    this.baseY = this.gy(OX, OZ);
    this.build();
    this.ring = inst.add('ring', { x: OX, y: this.baseY + 0.06, z: OZ, scale: 5.5, color: 0xffd23f, owner: this.group });
    this.coins = inst.batch('orb', 12, { owner: this.group, base: new THREE.Matrix4().makeScale(0.13, 0.13, 0.13), color: 0xffd23f });
    this.coins.visible = false;
    this.grinder = new CharacterModel(MODELS.man);
    this.grinder.applyLook(randomLook('casual', false, () => 0.41));
    this.grinder.object.position.set(OX - 1.1, this.baseY, OZ + 0.2);
    this.grinder.object.rotation.y = 0.35;
    this.grinder.whenReady.then(() => { if (!this.disposed) this.grinder.play('idle', 0); }).catch(() => {});
    this.group.add(this.grinder.object);
    for (let i = 0; i < MAX_CROWD; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.19 + i * 0.11));
      const ang = -1.15 + (i / (MAX_CROWD - 1)) * 2.3;
      const r = 3.4 + (i % 3) * 0.55;
      const x = OX + Math.sin(ang) * r, z = OZ + Math.cos(ang) * r;
      m.object.position.set(x, this.baseY, z);
      m.object.rotation.y = Math.atan2(OX - x, OZ - z);
      m.object.visible = i < this.crowdN;
      m.whenReady.then(() => { if (!this.disposed && m.object.visible) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.crowd.push({ m, x, z, ang, r, anim: '' });
    }
    this.cop = new CharacterModel(MODELS.man);
    this.cop.applyLook(LOOKS.officer);
    this.cop.object.visible = false;
    this.cop.whenReady.then(() => { if (!this.disposed) this.cop.play('idle', 0); }).catch(() => {});
    this.group.add(this.cop.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endSet('You went down mid-set'); });
    this.registerPhone();
  }

  busy(): boolean { return this.active; }

  private build() {
    const tint = (g: THREE.BufferGeometry, hex: number) => {
      const c = new THREE.Color(hex);
      const n = g.getAttribute('position').count;
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      return g;
    };
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(tint(g, hex));
    };
    const cyl = (rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10) => {
      const g = new THREE.CylinderGeometry(rt, rb, h, seg).toNonIndexed(); g.translate(x, y, z); parts.push(tint(g, hex));
    };
    // One organ mesh: cabinet, trim, pipe bank, keyboard, wheels and feet.
    box(1.5, 1.25, 0.55, OX, 0.75, OZ, 0x7a4a26);
    box(1.62, 0.12, 0.62, OX, 1.42, OZ, 0x4a2c14);
    box(1.62, 0.1, 0.62, OX, 0.18, OZ, 0x4a2c14);
    box(0.08, 1.1, 0.08, OX - 0.68, 0.75, OZ + 0.28, 0xffd23f);
    box(0.08, 1.1, 0.08, OX + 0.68, 0.75, OZ + 0.28, 0xffd23f);
    box(1.1, 0.16, 0.1, OX, 0.42, OZ + 0.32, 0xf3e6c8);
    box(1.1, 0.06, 0.06, OX, 0.38, OZ + 0.38, 0x222222);
    for (let i = 0; i < 5; i++) {
      const h = 0.55 + (2 - Math.abs(i - 2)) * 0.18;
      cyl(0.07, 0.07, h, OX - 0.44 + i * 0.22, 1.55 + h / 2, OZ - 0.05, 0xd8dde3, 8);
    }
    box(1.3, 0.22, 0.5, OX, 1.52, OZ, 0x8a5a3a);
    cyl(0.34, 0.34, 0.12, OX - 0.55, 0.34, OZ + 0.42, 0x22242a, 12);
    cyl(0.34, 0.34, 0.12, OX + 0.55, 0.34, OZ + 0.42, 0x22242a, 12);
    box(0.8, 0.07, 0.07, OX, 0.34, OZ + 0.42, 0x555a63);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.position.y = this.baseY;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Bellows: the one animated part, pumped while a tune plays.
    const bellGeo = new THREE.BoxGeometry(0.42, 0.55, 0.3).toNonIndexed();
    this.geos.push(bellGeo);
    this.bellows = new THREE.Mesh(bellGeo, mats.unique({ color: 0x9c2b2b, roughness: 0.8 }));
    this.myMats.push(this.bellows.material as THREE.Material);
    this.bellows.position.set(OX + 0.85, this.baseY + 0.85, OZ - 0.28);
    this.bellows.rotation.y = -0.3;
    this.bellows.castShadow = false;
    this.group.add(this.bellows);
    // Sound ripple.
    this.rippleMat = mats.uniqueBasic({ color: 0xffd23f, transparent: true, opacity: 0.12, depthWrite: false });
    this.myMats.push(this.rippleMat);
    this.ripple = new THREE.Mesh(new THREE.CircleGeometry(1, 24).rotateX(-Math.PI / 2), this.rippleMat);
    this.geos.push(this.ripple.geometry);
    this.ripple.position.set(OX, this.baseY + 0.1, OZ);
    this.ripple.renderOrder = 1;
    this.group.add(this.ripple);
    // Coin hat in front of the organ.
    const hatGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.05, 12).toNonIndexed();
    hatGeo.translate(OX + 1.6, 0.05, OZ + 1.1);
    this.geos.push(hatGeo);
    const hat = new THREE.Mesh(hatGeo, mats.std({ color: 0x2f6b4a, roughness: 0.7 }));
    hat.position.y = this.baseY;
    hat.castShadow = false;
    this.group.add(hat);
    props.add(this.group, 'stall', { x: OX - 4.2, z: OZ - 0.5, rotY: 0.5, text: 'ORGAN', color: 0xd9a02f });
    props.add(this.group, 'lamp', { x: OX + 3.4, z: OZ - 1.2 });
    props.add(this.group, 'neon', { x: OX, y: this.baseY + 3.6, z: OZ - 2.2, text: 'ORGAN', color: 0xffd23f });
    props.add(this.group, 'cart', { x: OX + 3.8, z: OZ + 2.4, rotY: -0.3, color: 0x8a5a3a });
    props.add(this.group, 'crates', { x: OX - 3.2, z: OZ + 2.2, rotY: 0.25 });
  }

  private openHours() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private startSet() {
    if (this.active) return;
    if (!this.openHours()) { this.game.hud.toast('ORGAN GRINDER GOLD', 'Open 11:00 - 18:00'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT', 'Park up and work the corner'); return; }
    if (this.game.dead) return;
    this.active = true; this.playing = false;
    this.setT = SET_TIME; this.tunesPlayed = 0; this.crowdN = 3;
    this.noise = 0; this.idleT = 0; this.earned = 0;
    this.copState = 'none'; this.cop.object.visible = false;
    for (const p of this.crowd) p.m.object.visible = false;
    for (let i = 0; i < this.crowdN; i++) { this.crowd[i].m.object.visible = true; this.crowd[i].anim = ''; }
    this.inviteCityPeds();
    this.game.bus.emit('mission', { kind: 'start', id: 'organ-grinder-gold', text: 'Six tunes - soft draws coins, loud draws a crowd (and maybe a cop)' });
    this.game.hud.toast('ORGAN GRINDER GOLD', 'Soft for coins, loud for a crowd - watch the noise');
    this.setHud('ORGAN - pick a tune: soft or loud');
  }

  private inviteCityPeds() {
    const peds = (this.game as any).pedestrians as { spawnAt?: (x: number, z: number, yaw: number, kind: string, setup: (p: any) => void) => unknown; goTo?: (p: any, x: number, z: number, cb: any, speed?: number) => void; beh?: { setAct?: (p: any, act: string, dur: number, yaw: number | null) => void } } | undefined;
    if (!peds?.spawnAt) return;
    try {
      for (let k = 0; k < 3; k++) {
        const a = -0.9 + k * 0.9;
        const p: any = peds.spawnAt(OX + Math.sin(a) * 7, OZ + Math.cos(a) * 7, 0, 'casual', (q: any) => { q.speed = 1; });
        if (p && peds.goTo) peds.goTo(p, OX + Math.sin(a) * 5.2, OZ + Math.cos(a) * 5.2, (q: any) => peds.beh?.setAct?.(q, 'watch', 120, Math.atan2(OZ - q.position.z, OX - q.position.x)), 1.4);
      }
    } catch { /* decorative only; local crowd still shows */ }
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    try {
      phone.registerApp({
        key: 'organ', name: 'ORGAN', glyph: '♪', bg: '#b8860b',
        rows: () => [
          { t: `Crowd ${this.crowdN} - tunes ${this.tunesPlayed}/${TUNES}`, s: this.active ? `Noise ${Math.round(this.noise)}% - ${Math.ceil(this.setT)}s left` : 'Open 11:00 - 18:00, on foot', c: '#ffd23f' },
          { t: 'Start a set', s: this.active ? 'Set already live' : '4 minutes, 6 tunes', dim: this.active, act: () => this.startSet() },
          { t: 'Play soft', s: this.active && !this.playing ? '+1 crowd, quiet coins' : 'Start a set first', dim: !this.active || this.playing, act: () => this.playTune(false) },
          { t: 'Play loud', s: this.active && !this.playing ? '+2 crowd, noise climbs' : 'Start a set first', dim: !this.active || this.playing, act: () => this.playTune(true) },
        ],
      });
    } catch { /* phone app optional */ }
  }

  private playTune(loud: boolean) {
    if (!this.active || this.playing || this.tunesPlayed >= TUNES) return;
    if (!this.openHours()) { this.endSet('The corner closed'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT', 'You cannot grind from a car'); return; }
    this.playing = true; this.loud = loud; this.tuneT = TUNE_TIME; this.pulse = 0; this.idleT = 0;
    this.rippleMat.color.setHex(loud ? 0xff6a2f : 0xffd23f);
    this.grinder.whenReady.then(() => { if (!this.disposed && this.playing) this.grinder.play('dance', 0); }).catch(() => {});
    try {
      (this.game as any).audio?.play(loud ? '/assets/audio/kenney-interface-sounds/confirmation_001.ogg' : '/assets/audio/kenney-interface-sounds/bong_001.ogg',
        { volume: loud ? 0.6 : 0.3, position: new THREE.Vector3(OX, this.baseY + 1.5, OZ) });
    } catch { /* audio optional */ }
    this.game.hud.toast(`TUNE ${this.tunesPlayed + 1}/${TUNES} ${loud ? 'LOUD' : 'SOFT'}`, TUNE_NAMES[this.tunesPlayed]);
  }

  private finishTune() {
    this.playing = false;
    this.tunesPlayed++;
    const gain = this.loud ? 2 : 1;
    this.crowdN = Math.min(MAX_CROWD, this.crowdN + gain);
    this.noise = Math.min(100, this.noise + (this.loud ? 38 : 8));
    for (let i = 0; i < this.crowd.length; i++) {
      const on = i < this.crowdN;
      if (on && !this.crowd[i].m.object.visible) { this.crowd[i].m.object.visible = true; this.crowd[i].anim = ''; }
      if (!on) this.crowd[i].m.object.visible = false;
    }
    const pay = this.crowdN >= 6 ? PAY.job : 10 + this.crowdN * 5;
    this.earned += pay;
    this.game.bus.emit('cash', { amount: pay, reason: 'organ tune' });
    this.coinT = 1.2; this.coins.visible = true;
    this.grinder.whenReady.then(() => { if (!this.disposed) this.grinder.play('idle', 0); }).catch(() => {});
    this.game.hud.toast(`CROWD ${this.crowdN}`, `+${pay} dollars - noise ${Math.round(this.noise)}%${this.noise >= 100 ? ' - COP!' : ''}`);
    if (this.noise >= 100) this.summonCop();
    else if (this.tunesPlayed >= TUNES) this.endSet('Full set!', true);
  }

  private summonCop() {
    if (this.copState !== 'none') return;
    this.copState = 'coming'; this.copT = 0;
    this.copX = OX + 13; this.copZ = OZ + 12;
    this.cop.object.visible = true;
    this.game.hud.toast('TOO LOUD', 'A cop is coming - the set will cost 10 s');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5, position: new THREE.Vector3(OX, this.baseY + 1.5, OZ) }); } catch { /* optional */ }
  }

  private copArrives() {
    this.copState = 'leaving'; this.copT = 0;
    this.setT = Math.max(0, this.setT - 10);
    this.noise = 40;
    this.crowdN = Math.max(3, this.crowdN - 2);
    for (let i = 0; i < this.crowd.length; i++) this.crowd[i].m.object.visible = i < this.crowdN;
    try { this.game.wanted?.addHeat(10); } catch { /* heat optional */ }
    this.game.hud.toast('COP ARRIVED', '-10 s on the set, +10 heat, crowd thins');
  }

  private endSet(reason: string, full = false) {
    if (!this.active) return;
    this.active = false; this.playing = false;
    if (this.copState === 'coming') { this.copState = 'leaving'; this.copT = 0; }
    if (full) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'organ full set' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'organ-grinder-gold' });
      this.game.hud.toast('FULL SET!', `+${PAY.gig} dollars - the corner sings`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'organ-grinder-gold' });
      this.game.hud.toast('SET OVER', reason);
    }
    this.setHud('');
  }

  private stop() { this.endSet('Set stopped'); }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - OX, dz = cam.z - OZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    if (this.openHours()) this.game.frameBlips.push(this.blip);

    // Coin burst: one batch, parabolic arc organ -> hat, then hide.
    if (this.coinT > 0) {
      this.coinT -= d;
      for (let i = 0; i < 12; i++) {
        const t = 1 - Math.max(0, this.coinT) / 1.2;
        const sx = OX - 0.6 + (i % 4) * 0.4, sz = OZ + 0.3;
        const ex = OX + 1.6, ez = OZ + 1.1;
        const x = sx + (ex - sx) * t, z = sz + (ez - sz) * t;
        const y = this.baseY + 0.15 + Math.sin(t * Math.PI) * (1.2 + (i % 3) * 0.25);
        this._m.makeTranslation(x, y, z);
        this.coins.setMatrixAt(i, this._m);
        this._c.setHex(0xffd23f);
        this.coins.setColorAt(i, this._c);
      }
      if (this.coinT <= 0) this.coins.visible = false;
    }

    // Cop walk: one ped, two straight legs.
    if (this.copState === 'coming') {
      this.copT += d;
      const tx = OX + 1.2, tz = OZ + 2.2;
      const k = Math.min(1, this.copT / 4.5);
      this.copX += (tx - this.copX) * Math.min(1, d * 1.6);
      this.copZ += (tz - this.copZ) * Math.min(1, d * 1.6);
      this.cop.object.position.set(this.copX, this.baseY, this.copZ);
      this.cop.object.rotation.y = Math.atan2(tx - this.copX, tz - this.copZ);
      this.cop.whenReady.then(() => { if (!this.disposed && this.copState === 'coming') this.cop.play('walk', 0); }).catch(() => {});
      this.cop.update(d);
      if (k >= 1 && Math.hypot(tx - this.copX, tz - this.copZ) < 1.2) this.copArrives();
    } else if (this.copState === 'leaving') {
      this.copT += d;
      this.copX += d * 2.4; this.copZ += d * 2.4;
      this.cop.object.position.set(this.copX, this.baseY, this.copZ);
      this.cop.object.rotation.y = Math.PI / 4;
      this.cop.update(d);
      if (this.copT > 6 || Math.hypot(OX - this.copX, OZ - this.copZ) > 22) { this.copState = 'none'; this.cop.object.visible = false; }
    }

    // 1 Hz: noise settles, a stale crowd drifts away.
    this.acc += d;
    if (this.acc >= 1) {
      this.acc = 0;
      if (this.active && !this.playing) {
        this.noise = Math.max(0, this.noise - 5);
        this.idleT++;
        if (this.idleT >= 18 && this.crowdN > 3) {
          this.crowdN--; this.idleT = 0;
          for (let i = 0; i < this.crowd.length; i++) this.crowd[i].m.object.visible = i < this.crowdN;
        }
        if (!this.openHours()) this.endSet('The corner closed');
        else if (this.game.dead) this.endSet('You went down mid-set');
      }
    }

    if (this.active) {
      this.setT -= d;
      if (this.setT <= 0) { this.endSet('Time up'); return; }
      if (this.playing) {
        this.tuneT -= d; this.pulse += d;
        const beat = 0.5 + 0.5 * Math.sin(this.pulse * 6.28 * (this.loud ? 3.4 : 2.2));
        this.ripple.scale.setScalar(2.5 + beat * (this.loud ? 7 : 4.5));
        this.rippleMat.opacity = 0.12 + beat * 0.2;
        if (this.bellows) this.bellows.scale.x = 1 + beat * 0.35;
        if (this.tuneT <= 0) { this.ripple.scale.setScalar(2); this.finishTune(); }
      } else {
        this.ripple.scale.setScalar(2 + Math.sin(this.game.time * 2) * 0.4);
        this.rippleMat.opacity = 0.1;
        if (this.bellows) this.bellows.scale.x = 1;
      }
    } else {
      this.ripple.scale.setScalar(1.6); this.rippleMat.opacity = 0.08;
      if (this.bellows) this.bellows.scale.x = 1;
    }

    this.grinder.update(d);
    for (const p of this.crowd) {
      if (!p.m.object.visible) continue;
      const want = this.playing ? 'dance' : 'idle';
      if (want !== p.anim) {
        p.anim = want;
        p.m.whenReady.then(() => { if (!this.disposed && p.anim === want) p.m.play(want as never, 0); }).catch(() => {});
      }
      p.m.update(d);
    }

    const p = this.game.player.position;
    const atSpot = (p.x - OX) ** 2 + (p.z - OZ) ** 2 < 36;
    if (atSpot && !this.game.player.vehicle && !this.game.dead && this.openHours()) {
      if (!this.active) {
        (this.game as any).interact?.offer({ id: 'organ-grinder-start', x: OX, y: this.baseY + 1, z: OZ, r: 6, priority: 3, label: `Start a 4-minute organ set - 6 tunes, ${PAY.gig} dollars for a full set`, act: () => this.startSet() });
      } else if (!this.playing && this.tunesPlayed < TUNES) {
        (this.game as any).interact?.offer({ id: 'organ-grinder-soft', x: OX, y: this.baseY + 1, z: OZ, r: 6, priority: 3, label: `Soft tune ${this.tunesPlayed + 1}/${TUNES}: ${TUNE_NAMES[this.tunesPlayed]} - +1 crowd, quiet`, act: () => this.playTune(false) });
        (this.game as any).interact?.offer({ id: 'organ-grinder-loud', x: OX, y: this.baseY + 1, z: OZ, r: 6, priority: 2, label: `LOUD tune ${this.tunesPlayed + 1}/${TUNES}: ${TUNE_NAMES[this.tunesPlayed]} - +2 crowd, noise ${Math.round(this.noise)}%`, act: () => this.playTune(true) });
      }
    }
    if (this.active && this.playing) {
      this.setHud(`ORGAN ${this.tunesPlayed + 1}/${TUNES} ${this.loud ? 'LOUD' : 'SOFT'} - ${Math.ceil(this.tuneT)}s - CROWD ${this.crowdN} - NOISE ${Math.round(this.noise)}% - ${Math.ceil(this.setT)}s`);
    } else if (this.active) {
      this.setHud(`ORGAN ${this.tunesPlayed}/${TUNES} - CROWD ${this.crowdN} - NOISE ${Math.round(this.noise)}% - ${Math.ceil(this.setT)}s - soft or loud?`);
    } else if (atSpot && this.openHours()) {
      this.setHud('ORGAN GRINDER GOLD - open 11:00-18:00 - start a set');
    } else this.setHud('');
  }

  debug() {
    return { active: this.active, visible: this.group.visible, tunes: this.tunesPlayed, crowd: this.crowdN, noise: Math.round(this.noise), setT: Math.ceil(this.setT), playing: this.playing, loud: this.loud, cop: this.copState, earned: this.earned };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.ring.remove();
    this.coins.dispose();
    this.hud?.remove();
    delete (this.game as any).organGrinderGold;
  }
}
