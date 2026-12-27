/**
 * S958 - Sewer Croc Caper: feed the croc, loot the dark.
 * Six street manholes on z = 0 (x = -164..164, the SewerClearer / ManholeMafia
 * row) - the real Sewer tunnel (src/world/Sewer.ts, ladders at z = -369) is
 * left alone; no ladders are rebuilt here. Manholes are street furniture, so
 * the merged mesh is hidden until a run starts (flat start rings only idle);
 * no solid prop stands in a lane before the player starts. At night (18:00-02:00) a hold-free
 * offer at any manhole starts a 4-minute caper: loot 4 undercity caches in
 * order (hold 1.5 s each, PAY.petty each, finish pays PAY.score). One croc
 * patrols the drains; getting within 3 m costs 10 s, but holding 1 s at the
 * centre bait grate sends it away for 20 s. Rain quickens the croc, high
 * wanted makes it hunt. One croc mesh, one blip, inst markers only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const XS = [-164, -98, -33, 33, 98, 164];
const Z = 0;
const BAIT_X = 0, BAIT_Z = 0;
const CAPER_LEN = 240;
const LOOT_HOLD = 1.5;
const BAIT_HOLD = 1;
const CATCH_R = 3;
const BAIT_AWAY = 20;
const CATCH_COST = 10;
const NEAR = 300;
const CROCK_MIN = -162, CROCK_MAX = 162;

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) => {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (ry) g.rotateY(ry);
  return paint(g.translate(x, y, z), hex);
};
const cyl = (x: number, y: number, z: number, r: number, h: number, hex: number, seg = 12) =>
  paint(new THREE.CylinderGeometry(r, r, h, seg).translate(x, y, z), hex);

export class SewerCrocCaper implements System {
  static anchor = { x: 0, z: 0, r: 70 };
  private group = new THREE.Group();
  private manholes: THREE.Mesh | null = null;
  private croc!: THREE.Mesh;
  private rings: InstHandle[] = [];
  private crates: InstHandle[] = [];
  private baitRing: InstHandle;
  private crocRing: InstHandle;
  private eyes: InstHandle[] = [];
  private ground: number[] = XS.map(() => 0);
  private baitY = 0;
  private blip: Blip = { x: BAIT_X, z: BAIT_Z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = 0;
  private caches: number[] = [];
  private idx = 0;
  private wins = 0;
  private crocX = -160;
  private crocDir = 1;
  private crocAway = 0;
  private catchCd = 0;
  private bob = 0;
  private winsKey = 'havocbay-sewer-croc-caper-wins';

  constructor(private game: Game) {
    (game as any).sewerCrocCaper = this;
    this.group.name = 'sewer-croc-caper';
    for (let i = 0; i < XS.length; i++) {
      try { const y = game.city.heightAt(XS[i], Z); if (Number.isFinite(y)) this.ground[i] = y; } catch { /* flat fallback */ }
    }
    try { const y = game.city.heightAt(BAIT_X, BAIT_Z); if (Number.isFinite(y)) this.baitY = y; } catch { /* flat fallback */ }
    this.buildManholes();
    this.buildCroc();
    for (let i = 0; i < XS.length; i++) {
      const r = inst.add('ring', { x: XS[i], y: this.ground[i] + 0.07, z: Z, scale: 2.4, color: 0xffd23f, owner: this.group });
      r.setVisible(false);
      this.rings.push(r);
      const crate = inst.add('box', { x: XS[i], y: this.ground[i] + 0.35, z: Z, sx: 1.1, sy: 0.55, sz: 0.7, color: 0x7a5a2a, owner: this.group });
      crate.setVisible(false);
      this.crates.push(crate);
    }
    this.baitRing = inst.add('ring', { x: BAIT_X, y: this.baitY + 0.07, z: BAIT_Z, scale: 2.6, color: 0x39d98a, owner: this.group });
    this.baitRing.setVisible(false);
    this.crocRing = inst.add('ring', { x: this.crocX, y: 0.07, z: Z, scale: 2.6, color: 0xff5a4a, owner: this.group });
    this.crocRing.setVisible(false);
    for (let i = 0; i < 2; i++) {
      const e = inst.add('orb', { x: this.crocX, y: 0.7, z: Z, scale: 0.09, color: 0xffd23f, owner: this.group });
      e.setVisible(false);
      this.eyes.push(e);
    }
    try { this.wins = Math.max(0, Number(localStorage.getItem(this.winsKey)) || 0); } catch { /* first run */ }
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8e6ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
  }

  private buildManholes() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < XS.length; i++) {
      const x = XS[i], y = this.ground[i];
      parts.push(cyl(x, y + 0.07, Z, 1.2, 0.14, 0x3a3f45, 14));
      parts.push(cyl(x, y + 0.14, Z, 1.0, 0.08, 0x22262b, 14));
      for (let k = -2; k <= 2; k++) parts.push(box(x + k * 0.36, y + 0.2, Z, 0.13, 0.05, 1.7, 0x6a7078));
      parts.push(box(x, y + 0.2, Z, 1.9, 0.05, 0.13, 0x6a7078));
      parts.push(box(x, y + 0.2, Z, 0.13, 0.05, 1.9, 0x6a7078));
      parts.push(paint(new THREE.CylinderGeometry(0.28, 0.28, 1.1, 10).rotateZ(Math.PI / 2).translate(x - 1.9, y + 0.28, Z), 0x555a60));
      parts.push(paint(new THREE.CylinderGeometry(0.32, 0.32, 0.12, 10).rotateZ(Math.PI / 2).translate(x - 2.48, y + 0.28, Z), 0x2e6b3a));
    }
    // centre bait grate (where the croc is fed)
    parts.push(box(BAIT_X, this.baitY + 0.06, BAIT_Z, 2.6, 0.12, 2.6, 0x2f4a34));
    for (let k = -1; k <= 1; k++) parts.push(box(BAIT_X + k * 0.8, this.baitY + 0.14, BAIT_Z, 0.16, 0.05, 2.2, 0x39d98a));
    parts.push(box(BAIT_X, this.baitY + 0.14, BAIT_Z, 2.2, 0.05, 0.16, 0x39d98a));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.5 }));
    mesh.name = 'sewer-croc-manholes';
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.visible = false; // street manholes appear only while a caper runs
    this.manholes = mesh;
    this.group.add(mesh);
  }

  private buildCroc() {
    const SKIN = 0x3d6b2e, DARK = 0x2a4d1e, BELLY = 0x6b7d4a, TOOTH = 0xe8e4d0;
    const parts: THREE.BufferGeometry[] = [
      box(0, 0.42, 0, 1.15, 0.45, 2.2, SKIN),                 // body
      box(0, 0.34, 1.45, 0.72, 0.3, 0.95, DARK),              // snout
      box(-0.28, 0.36, 1.82, 0.12, 0.14, 0.1, TOOTH),         // teeth
      box(0.28, 0.36, 1.82, 0.12, 0.14, 0.1, TOOTH),
      box(0, 0.42, -1.35, 0.85, 0.34, 0.7, SKIN),             // tail
      box(0, 0.4, -1.95, 0.55, 0.26, 0.6, DARK),
      box(0, 0.38, -2.45, 0.3, 0.18, 0.5, DARK),
      box(-0.5, 0.2, 0.85, 0.26, 0.4, 0.4, DARK),             // legs
      box(0.5, 0.2, 0.85, 0.26, 0.4, 0.4, DARK),
      box(-0.5, 0.2, -0.85, 0.26, 0.4, 0.4, DARK),
      box(0.5, 0.2, -0.85, 0.26, 0.4, 0.4, DARK),
      box(0, 0.24, 0, 0.85, 0.12, 1.7, BELLY),                // belly stripe
    ];
    for (let i = 0; i < 4; i++) parts.push(box(0, 0.68, -0.7 + i * 0.45, 0.22, 0.22, 0.14, DARK)); // back spikes
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.croc = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    this.croc.name = 'sewer-croc';
    this.croc.castShadow = false;
    this.croc.visible = false;
    this.group.add(this.croc);
  }

  private groundAt(x: number): number {
    if (x <= XS[0]) return this.ground[0];
    for (let i = 0; i < XS.length - 1; i++) {
      if (x <= XS[i + 1]) {
        const t = (x - XS[i]) / (XS[i + 1] - XS[i]);
        return this.ground[i] + (this.ground[i + 1] - this.ground[i]) * t;
      }
    }
    return this.ground[this.ground.length - 1];
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 18 || h < 2;
  }

  private busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(this.crocX, 1, Z) }); } catch { /* audio optional */ }
  }

  private start() {
    if (this.active || this.game.dead || this.game.player.vehicle) return;
    if (!this.open()) { this.game.hud.toast('CROC CAPER CLOSED', 'Runs 18:00-02:00 - the drains sleep by day'); return; }
    const pool = [0, 1, 2, 3, 4, 5];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = pool[i]; pool[i] = pool[j]; pool[j] = t;
    }
    this.caches = pool.slice(0, 4).sort((a, b) => XS[a] - XS[b]);
    this.idx = 0;
    this.left = CAPER_LEN;
    this.active = true;
    this.crocX = -160; this.crocDir = 1; this.crocAway = 0; this.catchCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'sewer-croc-caper', text: 'Loot 4 undercity caches - bait the croc at the centre grate' });
    this.game.hud.toast('SEWER CROC CAPER', `4 caches, 4 minutes, finish pays ${PAY.score} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private loot() {
    if (!this.active || this.idx >= this.caches.length) return;
    const mi = this.caches[this.idx];
    const p = this.game.player.position;
    if (Math.hypot(p.x - XS[mi], p.z - Z) > 4.5) return;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'undercity cache' });
    try { this.game.wanted?.addHeat(20); } catch { /* wanted optional */ }
    this.game.hud.toast(`CACHE ${this.idx + 1}/4 LOOTED`, `+${PAY.petty} dollars - mind the croc`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
    this.idx++;
    if (this.idx >= this.caches.length) this.finish(true);
  }

  private bait() {
    if (!this.active || this.crocAway > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - BAIT_X, p.z - BAIT_Z) > 4) return;
    this.crocAway = BAIT_AWAY;
    this.game.hud.toast('CROC BAITED!', `Fed at the centre grate - gone ${BAIT_AWAY} s`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_002.ogg');
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    if (this.manholes) this.manholes.visible = false;
    this.croc.visible = false;
    this.crocRing.setVisible(false);
    this.baitRing.setVisible(false);
    this.eyes.forEach((e) => e.setVisible(false));
    this.rings.forEach((r) => r.setVisible(false));
    this.crates.forEach((c) => c.setVisible(false));
    if (ok) {
      this.wins++;
      try { localStorage.setItem(this.winsKey, String(this.wins)); } catch { /* private mode */ }
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'sewer croc caper complete' });
      try { this.game.wanted?.addHeat(40); } catch { /* wanted optional */ }
      this.game.bus.emit('mission', { kind: 'pass', id: 'sewer-croc-caper', text: `All 4 caches - +${PAY.score} dollars` });
      this.game.hud.toast('CROC CAPER BANKED!', `All 4 caches - +${PAY.score} dollars - capers ${this.wins}`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'sewer-croc-caper', text: 'The drains keep their loot' });
      this.game.hud.toast('CAPER FAILED', `Looted ${this.idx}/4 caches - the drains keep the rest`);
    }
    this.setHud('');
  }

  private updateCroc(dt: number) {
    const p = this.game.player.position;
    const raining = (this.game as any).weather?.raining === true;
    const heat = (this.game as any).wanted?.level ?? 0;
    this.catchCd = Math.max(0, this.catchCd - dt);
    if (this.crocAway > 0) {
      this.crocAway -= dt;
      this.croc.visible = false; this.crocRing.setVisible(false);
      this.eyes.forEach((e) => e.setVisible(false));
      if (this.crocAway <= 0) {
        this.crocX = this.crocX > 0 ? CROCK_MIN : CROCK_MAX;
        this.crocDir = this.crocX < 0 ? 1 : -1;
      }
      return;
    }
    let speed = 3.1 * (raining ? 1.25 : 1);
    const hunting = heat >= 3 && !this.game.player.vehicle && Math.abs(p.x - this.crocX) < 28 && Math.abs(p.z - Z) < 12;
    if (hunting) { this.crocDir = p.x > this.crocX ? 1 : -1; speed = 4.2; }
    this.crocX += this.crocDir * speed * dt;
    if (this.crocX > CROCK_MAX) { this.crocX = CROCK_MAX; this.crocDir = -1; }
    if (this.crocX < CROCK_MIN) { this.crocX = CROCK_MIN; this.crocDir = 1; }
    this.bob += dt * (hunting ? 9 : 6);
    const y = this.groundAt(this.crocX) + Math.abs(Math.sin(this.bob)) * 0.06;
    this.croc.position.set(this.crocX, y, Z + Math.sin(this.game.time * 0.7) * 0.4);
    this.croc.rotation.y = this.crocDir > 0 ? Math.PI / 2 : -Math.PI / 2;
    this.croc.visible = true;
    this.crocRing.set(this.crocX, this.groundAt(this.crocX) + 0.07, Z, 2.6 + Math.sin(this.game.time * 5) * 0.2);
    this.crocRing.setVisible(true);
    const yaw = this.croc.rotation.y;
    const fx = Math.sin(yaw), fz = Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw);
    for (let i = 0; i < 2; i++) {
      const side = i === 0 ? -1 : 1;
      this.eyes[i].set(this.crocX + fx * 1.55 + rx * 0.3 * side, y + 0.62, Z + fz * 1.55 + rz * 0.3 * side, 0.09);
      this.eyes[i].setVisible(true);
    }
    // caught: within 3 m on foot
    if (this.catchCd <= 0 && !this.game.player.vehicle && !this.game.dead &&
        Math.abs(p.y - y) < 3 && Math.hypot(p.x - this.crocX, p.z - Z) < CATCH_R) {
      this.catchCd = 3;
      this.left -= CATCH_COST;
      this.crocX = this.crocX > 0 ? CROCK_MIN : CROCK_MAX;
      this.crocDir = this.crocX < 0 ? 1 : -1;
      this.game.hud.toast('THE CROC GOT YOU!', `-${CATCH_COST} s - it slithered off`);
      this.sound('/assets/audio/kenney-interface-sounds/back_001.ogg');
      if (this.left <= 0) { this.left = 0; this.finish(false); }
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x, cam.z) > NEAR;
    if (!this.active && camFar) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const nearStreet = Math.hypot(p.x, p.z) < 40;

    if (this.active) {
      if (this.manholes) this.manholes.visible = true;
      this.left -= dt;
      if (this.left <= 0) { this.left = 0; this.finish(false); return; }
      if (this.game.dead) { this.finish(false); return; }
      this.updateCroc(dt);
      if (!this.active) return; // caught out the clock
      // markers: only the current cache shows, crates for all four
      for (let i = 0; i < XS.length; i++) {
        const isCache = this.caches.indexOf(i) >= 0 && this.caches.indexOf(i) >= this.idx;
        this.crates[i].setVisible(isCache);
        this.rings[i].setVisible(i === this.caches[this.idx] && this.crocAway <= 0);
      }
      if (this.idx < this.caches.length) {
        this.rings[this.caches[this.idx]].set(XS[this.caches[this.idx]], this.ground[this.caches[this.idx]] + 0.07, Z, 2.4 + Math.sin(this.game.time * 4) * 0.25);
      }
      this.baitRing.setVisible(this.crocAway <= 0);
      if (this.crocAway <= 0) this.baitRing.set(BAIT_X, this.baitY + 0.07, BAIT_Z, 2.6 + Math.sin(this.game.time * 3) * 0.2);
      // one blip: bait when the croc is close and un-baited, else the cache
      const crocNear = this.crocAway <= 0 && Math.hypot(p.x - this.crocX, p.z - Z) < 30;
      if (crocNear) {
        this.blip.x = BAIT_X; this.blip.z = BAIT_Z; this.blip.color = '#39d98a';
      } else if (this.idx < this.caches.length) {
        this.blip.x = XS[this.caches[this.idx]]; this.blip.z = Z; this.blip.color = '#ffd23f';
      }
      this.game.frameBlips.push(this.blip);
      // hold offers (phones + keyboard)
      if (!this.game.player.vehicle && this.idx < this.caches.length) {
        const cx = XS[this.caches[this.idx]];
        if (Math.hypot(p.x - cx, p.z - Z) < 4.5 && Math.abs(p.y) < 3) {
          (this.game as any).interact?.offer({
            id: 'sewer-croc-cache', x: cx, y: 1, z: Z, r: 4.5, priority: 6, hold: LOOT_HOLD,
            label: `Loot undercity cache ${this.idx + 1}/4 - +${PAY.petty} dollars`,
            act: () => this.loot(),
          });
        }
      }
      if (!this.game.player.vehicle && this.crocAway <= 0 && Math.hypot(p.x - BAIT_X, p.z - BAIT_Z) < 4) {
        (this.game as any).interact?.offer({
          id: 'sewer-croc-bait', x: BAIT_X, y: 1, z: BAIT_Z, r: 4, priority: 7, hold: BAIT_HOLD,
          label: `Bait the croc - sends it away ${BAIT_AWAY} s`,
          act: () => this.bait(),
        });
      }
      const raining = (this.game as any).weather?.raining === true;
      const secs = Math.ceil(this.left);
      this.setHud(`SEWER CROC CAPER  ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}  ·  CACHE ${Math.min(4, this.idx + 1)}/4  ·  ${this.crocAway > 0 ? `CROC GONE ${Math.ceil(this.crocAway)} s` : crocNear ? 'CROC NEAR - BAIT AT CENTRE GRATE' : 'CROC PATROLLING'}${raining ? '  ·  RAIN: DRAINS FAST' : ''}  ·  finish +${PAY.score} dollars`);
      return;
    }

    // idle: closed hours still say so; open hours offer a start at any manhole.
    // The manhole mesh stays hidden (street furniture, only during a run);
    // flat start rings are the only idle marker.
    if (this.manholes) this.manholes.visible = false;
    this.croc.visible = false; this.crocRing.setVisible(false);
    this.eyes.forEach((e) => e.setVisible(false));
    this.baitRing.setVisible(false);
    this.rings.forEach((r) => r.setVisible(this.open()));
    this.crates.forEach((c) => c.setVisible(false));
    if (!this.open()) {
      this.setHud(nearStreet ? 'SEWER CROC CAPER · runs 18:00-02:00 - the drains sleep by day' : '');
      return;
    }
    this.setHud(nearStreet ? `SEWER CROC CAPER · hold at a manhole: 4 caches, 4 minutes, finish +${PAY.score} dollars` : '');
    if (this.game.player.vehicle || this.game.dead) return;
    for (let i = 0; i < XS.length; i++) {
      if (Math.hypot(p.x - XS[i], p.z - Z) < 4.5 && Math.abs(p.y) < 3) {
        (this.game as any).interact?.offer({
          id: `sewer-croc-start-${i}`, x: XS[i], y: 1, z: Z, r: 4.5, priority: 4,
          label: `Start Sewer Croc Caper - 4 caches, finish +${PAY.score} dollars`,
          act: () => this.start(),
        });
      }
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, looted: this.idx,
      timeLeft: Math.max(0, Math.ceil(this.left)), crocAway: Math.max(0, Math.ceil(this.crocAway)),
      crocX: Math.round(this.crocX), wins: this.wins,
      open: this.open(), sewer: !!(this.game as any).sewer || !!this.game.feature?.('Sewer'),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.hud?.remove();
    this.rings.forEach((r) => r.remove());
    this.crates.forEach((c) => c.remove());
    this.baitRing.remove();
    this.crocRing.remove();
    this.eyes.forEach((e) => e.remove());
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).sewerCrocCaper;
  }
}
