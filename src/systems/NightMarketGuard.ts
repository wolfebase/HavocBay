/**
 * S1497 - Night Market Guard: protect the stall, not the street.
 * At the spice stall east of the 82 road (stall at 106,152),
 * 19:00-23:00, on foot. An interact.offer starts a 3-minute shift against
 * 5 blipped thief threats. Shoppers crowd the stall and press around the
 * thief; block the thief with a tap offer before it reaches the stall.
 * Shoving a shopper (charging into one) costs 10 s of shift time.
 * Each clean block pays PAY.job; all five pays PAY.gig. A steal costs the
 * trader patience (3). At most 6 local peds, one
 * stall kit, one blip, 1 Hz threat check.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mats } from '../render/Mats';

const SX = 106, SZ = 152;        // stall front (16 m east, clear of the 82 and 164 roads)
const STALL_X = 109, STALL_Z = 152;
const STEAL_X = 106.5, STEAL_Z = 152;
const NEAR = 260;
const OPEN_H = 19, CLOSE_H = 23;
const SHIFT_SECONDS = 180;
const THREATS = 5;
const PATIENCE_MAX = 3;
const BLOCK_RANGE = 4.2;
const SHOVE_RANGE = 1.1;
const SHOVE_SPEED = 4.2;

interface Shopper {
  model: CharacterModel;
  x: number; z: number; tx: number; tz: number;
  waitT: number; shoveCd: number; speed: number;
}
interface Thief {
  model: CharacterModel;
  x: number; z: number; fleeing: boolean; fleeX: number; fleeZ: number; goneT: number;
}

export class NightMarketGuard implements System {
  static anchor = { x: SX, z: SZ, r: 140 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private spiceGeo: THREE.BufferGeometry | null = null;
  private glowGeo: THREE.BufferGeometry | null = null;
  private trader!: CharacterModel;
  private shoppers: Shopper[] = [];
  private thief: Thief | null = null;
  private blip: Blip = { x: SX, z: SZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private active = false;
  private blocked = 0;
  private steals = 0;
  private shoves = 0;
  private patience = PATIENCE_MAX;
  private shiftT = 0;
  private spawnDelay = 0;
  private acc = 0;
  private best = 0;
  private cityPedsNear = 0;
  private ringActive = false;

  constructor(private game: Game) {
    (game as any).nightMarketGuard = this;
    this.group.name = 'night-market-guard';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: SX, y: 0.06, z: SZ, scale: 3.2, color: 0xffd23f, owner: this.group, visible: false });
    this.makeTrader();
    for (let i = 0; i < 4; i++) this.makeShopper(i);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-night-market-guard') ?? '{}').best) || 0; } catch { /* first run */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endShift(false, 'You went down on shift'); });
  }

  busy(): boolean { return this.active; }

  private tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    const nn = g.index ? g.toNonIndexed() : g; nn.deleteAttribute('uv'); return nn;
  }
  private build() {
    props.add(this.group, 'stall', { x: STALL_X, z: STALL_Z, rotY: -Math.PI / 2, text: 'SPICE STALL', color: 0x6b4a33 });
    const parts: THREE.BufferGeometry[] = [], glow: THREE.BufferGeometry[] = [];
    // stepped wooden table 4 m long (along z), three tiers
    for (let s = 0; s < 3; s++) {
      const b = new THREE.BoxGeometry(2.2 - s * 0.3, 0.12, 4.2); b.translate(STALL_X, 0.85 - s * 0.12, STALL_Z);
      parts.push(this.tint(b, 0x6b4a33));
      for (const dx of [-1, 1]) {
        const leg = new THREE.BoxGeometry(0.12, 0.85 - s * 0.12, 0.12);
        leg.translate(STALL_X + dx * (1.0 - s * 0.15), (0.85 - s * 0.12) / 2, STALL_Z - 1.9);
        parts.push(this.tint(leg, 0x4a3524));
      }
    }
    // 24 open linen sacks, 4 x 6, each with a smooth cone of spice
    const stops = [0xe8a020, 0xc46a28, 0xa84a3a, 0x7a3a5a, 0x4f7a3a, 0x3f5a47];
    let si = 0;
    for (let row = 0; row < 4; row++) for (let col = 0; col < 6; col++) {
      const x = STALL_X - 0.8 + row * 0.55, z = STALL_Z - 1.8 + col * 0.72;
      const y = 0.91 - Math.floor(row / 2) * 0.12;
      const sack = new THREE.BoxGeometry(0.4, 0.22, 0.4); sack.translate(x, y + 0.11, z);
      parts.push(this.tint(sack, 0xe8ddc8));
      const colIdx = Math.min(stops.length - 1, Math.floor(si / 4));
      const cone = new THREE.ConeGeometry(0.2, 0.3, 12); cone.translate(x, y + 0.32, z);
      parts.push(this.tint(cone, stops[colIdx]));
      si++;
    }
    // beam with strings of dried peppers and garlic
    const beam = new THREE.CylinderGeometry(0.06, 0.06, 4.4, 6); beam.rotateX(Math.PI / 2); beam.translate(STALL_X, 2.45, STALL_Z);
    parts.push(this.tint(beam, 0x4a3524));
    for (const px of [STALL_X - 0.9, STALL_X + 0.9]) {
      const post = new THREE.CylinderGeometry(0.05, 0.06, 2.45, 6); post.translate(px, 1.22, STALL_Z - 2.1);
      parts.push(this.tint(post, 0x6b4a33));
    }
    for (let i = 0; i < 8; i++) {
      const z = STALL_Z - 1.8 + i * 0.52;
      const str = new THREE.CylinderGeometry(0.012, 0.012, 0.5, 4); str.translate(STALL_X, 2.2, z);
      parts.push(this.tint(str, 0x8a7a5a));
      for (let k = 0; k < 4; k++) {
        const pep = new THREE.SphereGeometry(0.05, 6, 5); pep.scale(1, 1.6, 1);
        pep.translate(STALL_X + (k % 2 ? 0.04 : -0.04), 2.12 - k * 0.09, z);
        parts.push(this.tint(pep, k % 2 ? 0xb83a28 : 0xe8a020));
      }
      const bulb = new THREE.SphereGeometry(0.06, 6, 5); bulb.translate(STALL_X + 0.12, 1.95, z);
      parts.push(this.tint(bulb, 0xefe4cc));
    }
    // brass scales on the west end
    const base = new THREE.BoxGeometry(0.5, 0.08, 0.4); base.translate(STALL_X - 1.25, 0.9, STALL_Z - 1.6);
    parts.push(this.tint(base, 0xb8924e));
    const stem = new THREE.CylinderGeometry(0.03, 0.03, 0.4, 6); stem.translate(STALL_X - 1.25, 1.1, STALL_Z - 1.6);
    parts.push(this.tint(stem, 0xb8924e));
    for (const dx of [-0.3, 0.3]) {
      const pan = new THREE.CylinderGeometry(0.16, 0.12, 0.04, 10); pan.translate(STALL_X - 1.25 + dx, 1.05, STALL_Z - 1.6);
      parts.push(this.tint(pan, 0xb8924e));
    }
    // two copper lamps that glow
    for (const dx of [-0.9, 0.9]) {
      const lamp = new THREE.CylinderGeometry(0.09, 0.13, 0.3, 8); lamp.translate(STALL_X + dx, 1.05, STALL_Z + 1.8);
      parts.push(this.tint(lamp, 0xb87333));
      const shade = new THREE.ConeGeometry(0.22, 0.22, 10); shade.translate(STALL_X + dx, 1.3, STALL_Z + 1.8);
      glow.push(this.tint(shade, 0xffc27a));
    }
    const geo = mergeGeometries(parts, false);
    if (geo) {
      this.spiceGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const gGeo = mergeGeometries(glow, false);
    if (gGeo) {
      const mesh = new THREE.Mesh(gGeo, mats.basic({ vertexColors: true }));
      mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.group.add(mesh);
      this.glowGeo = gGeo;
    }
  }

  private makeTrader() {
    this.trader = new CharacterModel(MODELS.woman);
    this.trader.applyLook(randomLook('worker', true, () => 0.37));
    this.trader.object.position.set(111.4, 0, STALL_Z);
    this.trader.object.rotation.y = -Math.PI / 2;
    this.trader.whenReady.then(() => { if (!this.disposed) this.trader.play('idle', 0); }).catch(() => {});
    this.group.add(this.trader.object);
  }

  private makeShopper(i: number) {
    const model = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
    model.applyLook(randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.17));
    const x = SX - 1 + (i % 2 ? 2.2 : -1.4), z = SZ - 3 + i * 2;
    model.object.position.set(x, 0, z);
    model.whenReady.then(() => { if (!this.disposed) model.play('idle', 0); }).catch(() => {});
    this.group.add(model.object);
    this.shoppers.push({ model, x, z, tx: x, tz: z, waitT: Math.random() * 2, shoveCd: 0, speed: 1.1 + i * 0.1 });
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private nearStall(d: number): boolean {
    const p = this.game.player.position;
    return (p.x - SX) ** 2 + (p.z - SZ) ** 2 < d * d;
  }

  private async askStart() {
    if (this.active || this.disposed) return;
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      const pick = await dlg.play([
        { who: 'Trader', text: 'Thieves slip through the press at night. Guard my stall - five runs, three minutes.' },
        { who: 'player', text: 'What is it worth?', choice: [{ label: `Take the shift - ${PAY.job} per block`, value: 'yes' }, { label: 'Not now', value: 'no' }] },
      ]);
      if (this.disposed || pick === 'no') return;
    }
    this.start();
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true; this.blocked = 0; this.steals = 0; this.shoves = 0;
    this.patience = PATIENCE_MAX; this.shiftT = SHIFT_SECONDS; this.spawnDelay = 1.2;
    this.setRingActive(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'night-market-guard', text: 'Guard the spice stall' });
    this.game.hud.toast('GUARD SHIFT', `${THREATS} threats - block the thief, do not shove shoppers`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(SX, 1, SZ) });
  }

  stop() { if (this.active) this.endShift(false, 'Shift called off'); }

  private endShift(paid: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.clearThief();
    this.setRingActive(false);
    if (paid) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'night-market-guard' });
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'night market guard gig' });
      this.game.hud.toast('STALL SAFE', `All five blocked - gig paid +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'night-market-guard' });
      this.game.hud.toast('SHIFT OVER', why);
    }
    if (this.blocked > this.best) {
      this.best = this.blocked;
      try { localStorage.setItem('havocbay-night-market-guard', JSON.stringify({ best: this.best })); } catch { /* private mode */ }
    }
    this.setHud('');
  }

  private setRingActive(on: boolean) {
    if (on === this.ringActive) return;
    this.ringActive = on;
    this.ring.setVisible(on);
    this.ring.setColor(on ? 0xff5533 : 0xffd23f);
  }

  private spawnThief() {
    if (this.thief || this.disposed) return;
    const side = this.blocked + this.steals;
    const model = new CharacterModel(side % 2 ? MODELS.man : MODELS.woman);
    const look = randomLook('gang', side % 2 === 1, () => 0.5 + side * 0.08);
    look.face = 'mask'; look.accColor = 0x222222;
    model.applyLook(look);
    const fromNorth = side % 2 === 0;
    const x = 98, z = SZ + (fromNorth ? 17 : -17) + (side % 3 - 1) * 2;
    model.object.position.set(x, 0, z);
    model.whenReady.then(() => { if (!this.disposed && this.thief?.model === model) model.play('run', 0); }).catch(() => {});
    this.group.add(model.object);
    this.thief = { model, x, z, fleeing: false, fleeX: 98, fleeZ: z, goneT: 0 };
  }

  private clearThief() {
    if (!this.thief) return;
    this.group.remove(this.thief.model.object);
    this.thief = null;
  }

  private blockThief() {
    const t = this.thief;
    if (!this.active || !t || t.fleeing) return;
    const p = this.game.player.position;
    if ((p.x - t.x) ** 2 + (p.z - t.z) ** 2 > BLOCK_RANGE * BLOCK_RANGE) return;
    this.blocked++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'night market block' });
    this.game.hud.toast('BLOCKED', `+${PAY.job} dollars - ${THREATS - this.blocked} threats left`);
    t.fleeing = true; t.fleeX = 98; t.fleeZ = t.z > SZ ? t.z + 20 : t.z - 20; t.goneT = 0;
    this.spawnDelay = 4;
    if (this.blocked >= THREATS) this.endShift(true, '');
  }

  private steal() {
    const t = this.thief; if (!t) return;
    this.steals++; this.patience--;
    this.game.hud.toast('STOLEN!', `Trader patience ${Math.max(0, this.patience)}/${PATIENCE_MAX}`);
    t.fleeing = true; t.fleeX = 98; t.fleeZ = t.z > SZ ? t.z + 20 : t.z - 20; t.goneT = 0;
    this.spawnDelay = 4;
    if (this.patience <= 0) this.endShift(false, 'Trader gave up - too many steals');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private pickShopperTarget(s: Shopper) {
    if (this.thief && !this.thief.fleeing) {
      // press in around the thief so the player must part the crowd, not shove it
      s.tx = THREE.MathUtils.clamp(this.thief.x + (Math.random() - 0.5) * 3, SX - 5, SX + 2);
      s.tz = THREE.MathUtils.clamp(this.thief.z + (Math.random() - 0.5) * 3, SZ - 5, SZ + 5);
    } else {
      s.tx = SX - 4 + Math.random() * 6;
      s.tz = SZ - 4.5 + Math.random() * 9;
    }
  }

  private updateShoppers(dt: number) {
    const p = this.game.player.position;
    const pSpeed = Math.hypot(this.game.player.velocity.x, this.game.player.velocity.z);
    for (const s of this.shoppers) {
      s.shoveCd -= dt;
      s.waitT -= dt;
      const dx = s.tx - s.x, dz = s.tz - s.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.4) { if (s.waitT <= 0) { this.pickShopperTarget(s); s.waitT = 1.5 + Math.random() * 2.5; } s.model.locomote(0); }
      else {
        const step = Math.min(dist, s.speed * dt);
        s.x += (dx / dist) * step; s.z += (dz / dist) * step;
        s.model.object.rotation.y = Math.atan2(dx, dz);
        s.model.locomote(s.speed);
      }
      for (const o of this.shoppers) {
        if (o === s) continue;
        const ox = s.x - o.x, oz = s.z - o.z, d2 = ox * ox + oz * oz;
        if (d2 < 0.81 && d2 > 1e-6) { const d = Math.sqrt(d2); s.x += (ox / d) * 0.02; s.z += (oz / d) * 0.02; }
      }
      // charging into a shopper shoves them: -10 s, shopper steps back
      if (this.active && s.shoveCd <= 0 && pSpeed > SHOVE_SPEED) {
        const px = s.x - p.x, pz = s.z - p.z;
        if (px * px + pz * pz < SHOVE_RANGE * SHOVE_RANGE) {
          s.shoveCd = 2.5; this.shoves++; this.shiftT -= 10;
          const d = Math.hypot(px, pz) || 1;
          s.x += (px / d) * 1.2; s.z += (pz / d) * 1.2;
          s.model.play('hit', 0.1, true);
          this.game.hud.toast('SHOVED A SHOPPER', '-10 seconds - part the crowd, do not push');
        }
      }
      s.model.object.position.set(s.x, 0, s.z);
      s.model.update(dt);
    }
    this.trader.update(dt);
  }

  private updateThief(dt: number) {
    const t = this.thief; if (!t) return;
    let speed = t.fleeing ? 5.2 : 3.4 + this.blocked * 0.15;
    if (!t.fleeing) {
      for (const s of this.shoppers) {
        const d2 = (s.x - t.x) ** 2 + (s.z - t.z) ** 2;
        if (d2 < 2.9) speed *= 0.7; // the press slows the thief down
      }
    }
    const gx = t.fleeing ? t.fleeX : STEAL_X, gz = t.fleeing ? t.fleeZ : STEAL_Z;
    const dx = gx - t.x, dz = gz - t.z, dist = Math.hypot(dx, dz);
    if (dist > 0.1) {
      t.x += (dx / dist) * speed * dt; t.z += (dz / dist) * speed * dt;
      t.model.object.rotation.y = Math.atan2(dx, dz);
      t.model.locomote(speed);
    }
    if (t.fleeing) { t.goneT += dt; if (t.goneT > 3.5 || dist < 1) this.clearThief(); }
    else if (dist < 2.2) this.steal();
    t.model.object.position.set(t.x, 0, t.z);
    t.model.update(dt);
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - SX) ** 2 + (cam.z - SZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (this.active && onFoot && this.nearStall(30)) {
      const mm = Math.floor(this.shiftT / 60), ss = Math.floor(this.shiftT % 60);
      this.setHud(`GUARD ${this.blocked}/${THREATS} - ${mm}:${ss < 10 ? '0' : ''}${ss} left - patience ${Math.max(0, this.patience)} - block the thief, do not shove shoppers`);
    } else if (!this.active && onFoot && this.inHours() && this.nearStall(8)) {
      this.setHud('Guard shift open 19:00-23:00 - take it at the stall');
    } else this.setHud('');

    if (!this.active && onFoot && this.inHours() && this.nearStall(5)) {
      (this.game as any).interact?.offer({
        id: 'night-market-guard-start', x: SX, y: 1, z: SZ, r: 5, priority: 3,
        label: `Take the guard shift - ${PAY.job} per block`,
        act: () => { void this.askStart(); },
      });
    }
    if (this.active && this.thief && !this.thief.fleeing && onFoot &&
        (p.x - this.thief.x) ** 2 + (p.z - this.thief.z) ** 2 < BLOCK_RANGE * BLOCK_RANGE) {
      (this.game as any).interact?.offer({
        id: 'night-market-guard-block', x: this.thief.x, y: 1, z: this.thief.z, r: BLOCK_RANGE, priority: 6,
        label: 'Block the thief', act: () => this.blockThief(),
      });
    }

    this.updateShoppers(d);
    this.updateThief(d);

    if (this.active) {
      this.shiftT -= d;
      if (this.shiftT <= 0) { this.shiftT = 0; this.endShift(false, 'Shift ended with threats left'); return; }
      if (this.spawnDelay > 0) this.spawnDelay -= d;
      this.blip.x = this.thief ? this.thief.x : SX;
      this.blip.z = this.thief ? this.thief.z : SZ;
      this.blip.color = this.thief && !this.thief.fleeing ? '#ff5533' : '#ffd23f';
      this.game.frameBlips.push(this.blip);
    } else if (this.inHours()) {
      this.blip.x = SX; this.blip.z = SZ; this.blip.color = '#ffd23f';
      this.game.frameBlips.push(this.blip);
    }

    // 1 Hz threat check: spawn the next thief, count nearby city peds (?. only)
    this.acc += d;
    if (this.acc >= 1) {
      this.acc = 0;
      if (this.active && !this.thief && this.spawnDelay <= 0 && this.blocked + this.steals < THREATS) this.spawnThief();
      const peds: { position?: THREE.Vector3 }[] | undefined = (this.game as any).pedestrians?.peds;
      this.cityPedsNear = peds ? peds.filter((q) => q.position && (q.position.x - SX) ** 2 + (q.position.z - SZ) ** 2 < 400).length : 0;
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      blocked: this.blocked, steals: this.steals, shoves: this.shoves,
      patience: this.patience, timeLeft: Math.max(0, Math.ceil(this.shiftT)),
      threats: THREATS, best: this.best, cityPedsNear: this.cityPedsNear,
      inHours: this.inHours(), stall: [SX, SZ],
    };
  }

  dispose() {
    this.disposed = true;
    if (this.active) this.active = false;
    this.clearThief();
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    this.spiceGeo?.dispose(); this.glowGeo?.dispose();
    this.hud?.remove();
    delete (this.game as any).nightMarketGuard;
  }
}
