/**
 * S1093 — Antenna Heist. Broadcast mast at (452, -15.5), 18:00-02:00, no mast
 * mesh exists in DistrictLandmarks, so a merged lattice kit is built here.
 * Start on foot at the base for a 4-minute climb: cut 4 transmitter dishes in
 * order (hold 1.5 s each, PAY.petty each, +25% while wanted), finishing pays
 * PAY.score. The mast sways every 30 s (a cut mid-sway costs 10 s) and a
 * signal tech climbs one level per minute - caught within 3 m costs 10 s.
 * Perf: one merged lower mast + one merged upper mast, 4 dish meshes, one
 * ped, one blip, one ring. Far / closed hours = no work.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import { Getaway } from '../systems/Getaway';

const CX = 452, CZ = -15.5;
const HEIST_TIME = 240, HOLD = 1.5, FAR = 350, SWAY_PERIOD = 30, SWAY_LEN = 3;
const STAGES: { angle: number; y: number; label: string }[] = [
  { angle: 0.6, y: 8, label: 'Low VHF Dish' },
  { angle: 2.2, y: 14, label: 'FM Dish' },
  { angle: 3.8, y: 20, label: 'Data Dish' },
  { angle: 5.4, y: 26, label: 'Main Transmitter' },
];
const DISH_R = 3.6;

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0, rz = 0) {
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  p.push(tint(flat(g), hex));
}

export class AntennaHeist implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private top = new THREE.Group(); // pivots at the sway hinge, holds upper mast + dishes
  private dishes: THREE.Mesh[] = [];
  private dishMats: THREE.MeshStandardMaterial[] = [];
  private beaconMat!: THREE.MeshStandardMaterial;
  private tech: CharacterModel | null = null;
  private ring: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private disposed = false;
  private visible = false;
  private ringRest = false;
  private gy = 2;
  private active = false;
  private stage = 0;
  private timeLeft = HEIST_TIME;
  private elapsed = 0;
  private swayT = 0;          // time since last sway started
  private swayCd = SWAY_PERIOD;
  private swayActive = false;
  private catchCd = 0;
  private techLevel = 0;
  private wins = 0;
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[464, 71, 'the coal hatch'], [464, 153, 'the laundry door']], 90, 'antenna parts');
    (game as any).antennaHeist = this;
    this.group.name = 'antenna-heist';
    game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = Math.max(0.4, y); } catch { /* fallback */ }
    this.buildMast();
    this.buildDishes();
    this.buildTech();
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.1, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.ring.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active && !this.getaway.on) this.finish(false); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'antenna', name: 'MAST', glyph: 'A', bg: '#8a4a1a',
        rows: () => [
          { t: 'Antenna Heist', s: this.active ? `Dish ${this.stage + 1}/4 - ${Math.ceil(this.timeLeft)} s left` : (this.open() ? 'Open - climb at the mast base' : 'Runs 18:00-02:00'), c: '#ffd23f' },
          { t: 'Cut 4 dishes', s: `Each +${PAY.petty} dollars, finish +${PAY.score} dollars, then get away`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  stop() { if (this.active) this.finish(false); }

  busy(): boolean { return this.active || this.getaway.on; }

  debug() {
    return { active: this.active, visible: this.visible, stage: this.stage, timeLeft: Math.max(0, Math.round(this.timeLeft)),
      swaying: this.swaying(), techLevel: this.techLevel, wins: this.wins, hours: this.open() ? 'open' : 'closed', x: CX, z: CZ };
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 18 || h < 2; }
  private swaying(): boolean { return this.swayActive; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private play(path: string, vol = 0.5) {
    (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, this.gy + 4, CZ) });
  }
  private stagePos(i: number) {
    const s = STAGES[i];
    return { x: CX + Math.cos(s.angle) * DISH_R, z: CZ + Math.sin(s.angle) * DISH_R, y: this.gy + s.y };
  }

  private buildMast() {
    // Lower mast: merged lattice legs + braces + base cabinet, static.
    const p: THREE.BufferGeometry[] = [];
    part(p, new THREE.CylinderGeometry(4.5, 5.5, 1.1, 18), 0x6a6f76, CX, this.gy + 0.55, CZ);
    part(p, new THREE.BoxGeometry(2.6, 1.9, 1.4), 0x39424a, CX + 5.2, this.gy + 0.95, CZ - 2, 0.4); // equipment cabinet
    part(p, new THREE.BoxGeometry(1.6, 1.1, 0.3), 0xd8641e, CX + 5.2, this.gy + 2.2, CZ - 2.6, 0.4);
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2 + Math.PI / 4, r0 = 1.5, r1 = 0.85;
      const leg = new THREE.BoxGeometry(0.22, 9.2, 0.22);
      leg.translate(Math.cos(a) * (r0 + r1) / 2, 4.6, Math.sin(a) * (r0 + r1) / 2);
      leg.rotateZ(0.09 * Math.cos(a)); leg.rotateX(-0.09 * Math.sin(a));
      // rotate around base: rebuild via quaternion-free approximation - translate then tilt about axis through base
      leg.translate(-Math.cos(a) * (r0 + r1) / 2, -4.6, -Math.sin(a) * (r0 + r1) / 2);
      leg.translate(CX + Math.cos(a) * r1, this.gy + 4.6, CZ + Math.sin(a) * r1);
      p.push(tint(flat(leg), 0x9aa0a8));
      for (let k = 0; k < 3; k++) { // cross braces per face
        const a2 = a + Math.PI / 4, r = r0 - (r0 - r1) * (k / 3);
        part(p, new THREE.BoxGeometry(2.4, 0.14, 0.14), 0x7a8088, CX + Math.cos(a2) * r * 0.72, this.gy + 1.8 + k * 2.6, CZ + Math.sin(a2) * r * 0.72, -a2, (k % 2 ? 0.5 : -0.5));
      }
    }
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.55 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.name = 'antenna-mast-base';
      this.group.add(mesh);
    }
    // Upper mast lives in the sway pivot (hinge at y = gy + 9).
    this.top.position.set(CX, this.gy + 9, CZ);
    const u: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2 + Math.PI / 4, r0 = 0.85, r1 = 0.28;
      part(u, new THREE.BoxGeometry(0.18, 19.5, 0.18), 0x9aa0a8, Math.cos(a) * (r0 + r1) / 2, 9.7, Math.sin(a) * (r0 + r1) / 2, 0, 0.06 * Math.cos(a));
      for (let k = 0; k < 4; k++) {
        const a2 = a + Math.PI / 4, r = r0 - (r0 - r1) * (k / 4);
        part(u, new THREE.BoxGeometry(1.4, 0.12, 0.12), 0x7a8088, Math.cos(a2) * r * 0.72, 2.6 + k * 4.4, Math.sin(a2) * r * 0.72, -a2, (k % 2 ? 0.5 : -0.5));
      }
    }
    for (const s of STAGES) { // platform under each dish
      const x = Math.cos(s.angle) * DISH_R, z = Math.sin(s.angle) * DISH_R;
      const deck = new THREE.BoxGeometry(2.2, 0.28, 2.2); deck.translate(x, s.y - 9 + 1.1, z);
      u.push(tint(flat(deck), 0x6a7078));
      const rail = new THREE.TorusGeometry(1.1, 0.07, 6, 18); rail.rotateX(Math.PI / 2); rail.translate(x, s.y - 9 + 2.1, z);
      u.push(tint(flat(rail), 0x7a8088));
    }
    part(u, new THREE.CylinderGeometry(0.12, 0.12, 3.2, 6), 0x39424a, 0, 20.4, 0); // tip antenna
    part(u, new THREE.BoxGeometry(1.4, 0.5, 1.4), 0x39424a, 0, 19.3, 0);            // tip cap
    const ug = mergeGeometries(u, false);
    u.forEach((g) => g.dispose());
    if (ug) {
      const mesh = new THREE.Mesh(ug, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.55 }));
      mesh.castShadow = false; mesh.name = 'antenna-mast-top';
      this.top.add(mesh);
    }
    this.beaconMat = mats.unique({ color: 0x330000, emissive: 0xff2222, emissiveIntensity: 2, roughness: 0.4 });
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.32, 10, 8), this.beaconMat);
    beacon.position.set(0, 22.2, 0); beacon.castShadow = false;
    this.top.add(beacon);
    this.group.add(this.top);
    props.add(this.group, 'sign', { x: CX - 4, z: CZ - 6, text: 'MAST CLIMB', color: 0x8a4a1a });
  }

  private buildDishes() {
    for (let i = 0; i < STAGES.length; i++) {
      const s = STAGES[i], x = Math.cos(s.angle) * DISH_R, z = Math.sin(s.angle) * DISH_R, y = s.y - 9;
      const parts: THREE.BufferGeometry[] = [];
      const bowl = new THREE.SphereGeometry(1.7, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2);
      bowl.rotateX(Math.PI / 2); bowl.scale(1, 1, 0.55); bowl.translate(0, 0, 0.9);
      parts.push(tint(flat(bowl), 0xc8ccd2));
      const feed = new THREE.CylinderGeometry(0.09, 0.09, 1.9, 6); feed.rotateX(Math.PI / 2); feed.translate(0, 0, 1.4);
      parts.push(tint(flat(feed), 0x39424a));
      const tip = new THREE.SphereGeometry(0.22, 8, 6); tip.translate(0, 0, 2.3);
      parts.push(tint(flat(tip), 0xd8641e));
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) continue;
      const mat = mats.unique({ vertexColors: true, roughness: 0.35, metalness: 0.7, emissive: 0x2266ff, emissiveIntensity: 0.7 });
      const dish = new THREE.Mesh(geo, mat);
      dish.position.set(x, y, z);
      dish.rotation.y = -s.angle + Math.PI / 2; // face outward
      dish.castShadow = false; dish.visible = false; dish.name = `antenna-dish-${i + 1}`;
      this.top.add(dish);
      this.dishes.push(dish); this.dishMats.push(mat);
    }
  }

  private buildTech() {
    try {
      const ped = new CharacterModel(MODELS.man);
      ped.applyLook(randomLook('worker', false, () => 0.4));
      ped.object.position.set(CX + 7, this.gy, CZ - 5);
      ped.object.visible = false; // tech only appears while a run is on
      ped.whenReady.then(() => ped.play('idle', 0)).catch(() => {});
      this.group.add(ped.object);
      this.tech = ped;
    } catch { /* tech optional */ }
  }

  private showRestRing() {
    if (this.ringRest) return;
    this.ringRest = true;
    this.ring?.set(CX, this.gy + 0.1, CZ, 3);
    this.ring?.setColor(0xffd23f);
    this.ring?.setVisible(true);
  }
  private hideRunParts() {
    this.dishes.forEach((d) => { d.visible = false; });
    if (this.tech) this.tech.object.visible = false;
  }
  private start() {
    const g = this.game;
    if (this.active || g.player.vehicle || g.dead) return;
    if (!this.open()) { g.hud.toast('MAST CLOSED', 'The climb runs 18:00-02:00'); return; }
    this.ringRest = false;
    if (this.tech) this.tech.object.visible = true;
    this.active = true; this.stage = 0; this.timeLeft = HEIST_TIME; this.elapsed = 0;
    this.swayT = 0; this.swayCd = SWAY_PERIOD; this.swayActive = false; this.catchCd = 0; this.techLevel = 0;
    this.dishes.forEach((d) => { d.visible = true; });
    this.dishMats.forEach((m) => { m.emissiveIntensity = 0.7; });
    if (this.tech) { const p0 = this.stagePos(0); this.tech.object.position.set(p0.x + 1.5, p0.y, p0.z + 1.5); }
    g.bus.emit('mission', { kind: 'start', id: 'antenna-heist', text: 'Climb the mast and cut 4 signals, then get away' });
    g.bus.emit('toast', { big: 'CLIMB STARTED!', small: '4 dishes, 4 minutes - hold at each one' });
    this.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
  }

  private cutDish() {
    const g = this.game;
    if (!this.active || this.stage >= STAGES.length) return;
    const i = this.stage;
    const swaying = this.swaying();
    const wantedBonus = g.wanted.level > 0;
    const pay = wantedBonus ? Math.round(PAY.petty * 1.25) : PAY.petty;
    g.bus.emit('cash', { amount: pay, reason: 'transmitter cut' });
    g.wanted?.addHeat(25);
    if (this.dishes[i]) this.dishes[i].visible = false;
    if (this.dishMats[i]) this.dishMats[i].emissiveIntensity = 0.05;
    this.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_000.ogg', 0.45);
    if (swaying) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      g.bus.emit('toast', { big: 'CUT MID-SWAY!', small: `+${pay} dollars - but the mast rocked: 10 seconds lost` });
    } else {
      g.bus.emit('toast', { big: `DISH ${i + 1} CUT!`, small: `+${pay} dollars${wantedBonus ? ' (wanted bonus)' : ''} - next: ${STAGES[i + 1]?.label ?? ''}`.trim() });
    }
    this.stage++;
    if (this.stage >= STAGES.length) {
      if (!this.getaway.on) { this.ring?.setVisible(false); this.setHud(''); this.getaway.start(() => this.finish(true), () => this.finish(false)); }
      return;
    }
  }

  private finish(ok: boolean) {
    const g = this.game;
    if (!this.active && !ok) return;
    this.getaway.stop();
    this.active = false;
    this.setHud(''); this.hideRunParts(); this.ringRest = false; this.showRestRing();
    if (ok) {
      this.wins++;
      g.bus.emit('cash', { amount: PAY.score, reason: 'antenna heist' });
      g.wanted?.addHeat(150);
      g.bus.emit('mission', { kind: 'pass', id: 'antenna-heist', text: 'All signals cut - city dark' });
      g.bus.emit('toast', { big: 'ALL SIGNALS CUT!', small: `Mast dark - +${PAY.score} dollars` });
      g.shake += 0.04;
      this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    } else {
      g.bus.emit('mission', { kind: 'fail', id: 'antenna-heist' });
      g.bus.emit('toast', { big: 'CLIMB FAILED', small: 'The signal stayed live - try again at night' });
    }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    if (dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    if (camDist > FAR && !this.active) {
      this.visible = false; this.group.visible = false; this.setHud('');
      this.ringRest = false;
      return;
    }
    this.visible = true; this.group.visible = true;
    this.beaconMat.emissiveIntensity = 1.4 + Math.sin(this.game.time * 3) * 1.2;
    if (this.tech && camDist < 120 && this.active) this.tech.update(dt);
    if (!this.active) {
      this.hideRunParts(); // at rest: mast + one ring only, dishes and tech appear on a run
      this.showRestRing();
      if (!this.open()) {
        this.setHud(`ANTENNA HEIST - climbs run 18:00-02:00${camDist < 260 ? '' : ''}`);
        if (camDist < 260) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.game.frameBlips.push(this.blip); }
        return;
      }
      const p = this.game.player;
      if (!p.vehicle && !this.game.dead && Math.hypot(p.position.x - CX, p.position.z - CZ) < 6) {
        (this.game as any).interact?.offer({
          id: 'antenna-heist-start', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 4,
          label: `Cut the mast signal - 4 dishes, finish +${PAY.score} dollars, then get away`,
          act: () => this.start(),
        });
        this.setHud(`ANTENNA HEIST - 4 dishes, each +${PAY.petty} dollars, finish +${PAY.score} dollars`);
      } else {
        this.setHud('');
        if (camDist < 260) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.game.frameBlips.push(this.blip); }
      }
      return;
    }
    // Active climb.
    const g = this.game, p = g.player;
    if (g.dead || p.vehicle) { this.finish(false); return; }
    this.elapsed += dt;
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.finish(false); return; }
    // Sway cycle: every 30 s the mast rocks for 3 s.
    if (!this.swayActive) {
      this.swayCd -= dt;
      if (this.swayCd <= 0) { this.swayActive = true; this.swayT = 0; }
    } else {
      this.swayT += dt;
      const w = Math.sin(this.swayT * 9) * 0.035 * Math.max(0, 1 - this.swayT / SWAY_LEN);
      this.top.rotation.z = w; this.top.rotation.x = w * 0.6;
      if (this.swayT >= SWAY_LEN) { this.swayActive = false; this.swayCd = SWAY_PERIOD; this.top.rotation.z = 0; this.top.rotation.x = 0; }
    }
    // Signal tech: one level per minute, up the same dish ladder.
    const wantLevel = Math.min(STAGES.length - 1, Math.floor(this.elapsed / 60));
    if (wantLevel !== this.techLevel) {
      this.techLevel = wantLevel;
      if (this.tech) {
        const t = this.stagePos(wantLevel);
        this.tech.object.position.set(t.x + 1.5, t.y, t.z + 1.5);
        this.tech.whenReady.then(() => this.tech?.play('walk', 0)).catch(() => {});
        g.bus.emit('toast', { big: 'TECH CLIMBING!', small: `Signal tech is on dish ${wantLevel + 1} - beat him there` });
      }
    }
    this.catchCd = Math.max(0, this.catchCd - dt);
    if (this.tech && this.catchCd <= 0) {
      const t = this.tech.object.position;
      if (Math.hypot(p.position.x - t.x, p.position.z - t.z) < 3) {
        this.catchCd = 8; this.timeLeft = Math.max(0, this.timeLeft - 10);
        g.wanted?.addHeat(40); g.shake += 0.05;
        g.bus.emit('toast', { big: 'TECH SPOTTED YOU!', small: 'He radioed it in - 10 seconds lost' });
        this.play('/assets/audio/kenney-impact-sounds/impactGeneric_light_001.ogg', 0.5);
        this.tech.object.position.x += 2.5;
      }
    }
    const s = this.stagePos(this.stage);
    this.blip.x = s.x; this.blip.z = s.z; this.blip.color = '#ff8c1a';
    g.frameBlips.push(this.blip);
    if (this.ring) {
      this.ring.set(s.x, this.gy + 0.15, s.z, 3 + Math.sin(g.time * 4) * 0.3);
      this.ring.setColor(0xff8c1a);
      this.ring.setVisible(true);
    }
    if (!p.vehicle && Math.hypot(p.position.x - s.x, p.position.z - s.z) < 5) {
      (g as any).interact?.offer({
        id: 'antenna-heist-cut', x: s.x, y: this.gy + 1, z: s.z, r: 5, priority: 5, hold: HOLD,
        label: `Cut ${STAGES[this.stage].label} ${this.stage + 1}/4 - hold, +${PAY.petty} dollars`,
        act: () => this.cutDish(),
      });
    }
    const mins = Math.floor(this.timeLeft / 60), secs = Math.ceil(this.timeLeft % 60);
    this.setHud(`ANTENNA HEIST ${mins}:${String(secs).padStart(2, '0')} - DISH ${this.stage + 1}/4 ${STAGES[this.stage].label} - ${Math.round(Math.hypot(p.position.x - s.x, p.position.z - s.z))} m away${this.swaying() ? ' - MAST SWAYING!' : ''} - TECH ${this.techLevel + 1}/4`);
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.active = false;
    if (this.tech?.object.parent) this.tech.object.parent.remove(this.tech.object);
    this.tech = null;
    this.ring?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    this.dishMats.forEach((m) => m.dispose());
    this.beaconMat?.dispose();
    delete (this.game as any).antennaHeist;
  }
}
