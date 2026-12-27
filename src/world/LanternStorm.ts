// clearing: 24
/**
 * LanternStorm - the Neon Strip lantern tower at (216, 12).
 * The fun is push-your-luck with a wind gauge: hold W to crank the lantern up
 * the rail and the wind builds as it climbs. Release in the green window
 * (wind 0.35-0.70) and the streak and pot grow; release too early or too late
 * and the gust tears it sideways, the streak dies and the pot halves. Bank
 * any time - five clean releases pay the big one. A/D leans against the gust.
 * Hours 17:00-02:00, entry PAY.petty. One merged tower, one lantern,
 * one instanced pool of rising lanterns, six onlookers.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = 216, CZ = 12, NEAR = 260;
const TOP = 9, GREEN_LO = 0.35, GREEN_HI = 0.70;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const LANTERN_HEX = [0xff9d2e, 0xff5a8a, 0x35e0ff, 0xffe66d, 0xb98cff, 0x5aff8a];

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
function part(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const n = flat(geo);
  if (rx) n.rotateX(rx); if (ry) n.rotateY(ry); if (rz) n.rotateZ(rz);
  n.translate(x, y, z);
  return tint(n, hex);
}

interface Rising { x: number; y: number; z: number; life: number; sway: number; hex: number }

export class LanternStorm implements System {
  static anchor = { x: CX, z: CZ, r: 45 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private lantern: THREE.Mesh;
  private lanternMat = mats.unique({ color: 0xffc46b, emissive: 0xff8c1a, emissiveIntensity: 1.6, roughness: 0.5 });
  private flagMat = mats.uniqueBasic({ color: 0xff5a8a, side: THREE.DoubleSide });
  private flag: THREE.Mesh;
  private rising: InstBatch;
  private ring: InstHandle;
  private folk: Crowd;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff9d2e', size: 10, job: true };
  private disposed = false;

  private active = false;
  private timeLeft = 0;
  private height = 1.4; private wind = 0; private sway = 0;
  private streak = 0; private pot = 0; private releases = 0;
  private pool: Rising[] = [];
  private resetT = 0;
  private best = 0;
  private elapsed = 0;

  constructor(private game: Game) {
    (game as any).lanternStorm = this;
    this.group.name = 'lantern-storm';
    this.dyn.name = 'lantern-storm-dyn';
    this.buildStatic();
    this.lantern = this.buildLantern();
    this.dyn.add(this.lantern);
    this.flag = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 0.7), this.flagMat);
    this.flag.position.set(CX + 1.2, TOP + 0.4, CZ);
    this.dyn.add(this.flag);
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.dyn);
    this.rising = inst.batch('orb', 12, { owner: this.group, base: new THREE.Matrix4().makeScale(0.65, 0.65, 0.65) });
    for (let i = 0; i < 12; i++) {
      this.pool.push({ x: CX, y: -10, z: CZ, life: 0, sway: 0, hex: LANTERN_HEX[i % LANTERN_HEX.length] });
      _m.makeTranslation(CX, -10, CZ);
      this.rising.setMatrixAt(i, _m);
      this.rising.setColorAt(i, _c.setHex(LANTERN_HEX[i % LANTERN_HEX.length]));
    }
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ + 3, scale: 3, color: 0xff9d2e, owner: this.group });
    this.folk = crowd('casual', 6, { owner: this.group });
    for (let i = 0; i < 6; i++) {
      const a = Math.PI * 0.25 + i * 0.45;
      this.folk.setAt(i, CX + Math.cos(a) * 4.4, 0, CZ + 3 + Math.sin(a) * 3.4, Math.atan2(CX - (CX + Math.cos(a) * 4.4), CZ - (CZ + 3 + Math.sin(a) * 3.4)));
    }
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    this.loadBest();
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'lantern-storm', name: 'LANTERNS', glyph: 'L', bg: '#b05a1d',
        rows: () => [
          { t: 'Lantern Storm', s: this.active ? `Streak ${this.streak} - pot ${this.pot} dollars` : `${this.hoursOpen() ? 'Open now' : '17:00-02:00'} - entry ${PAY.petty}`, c: '#ff9d2e' },
          { t: this.active ? 'Bank the pot' : 'Start a climb', s: this.active ? 'Release in the green, then bank' : 'Crank up, release in the green', act: () => { if (!this.disposed) { if (this.active) this.bank(); else this.start(); } } },
        ],
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false, 'You went down'); });
  }

  busy(): boolean { return this.active; }
  cancel() { this.stop(false, 'Called off'); }
  abort() { this.stop(false, 'Called off'); }
  start() { this.begin(); }

  debug() {
    return { active: this.active, visible: this.group.visible, height: Math.round(this.height * 10) / 10,
      wind: Math.round(this.wind * 100) / 100, streak: this.streak, pot: this.pot, releases: this.releases,
      rising: this.pool.filter((r) => r.life > 0).length, best: this.best, hoursOpen: this.hoursOpen() };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= 17 || h < 2; }
  private loadBest() { try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-lantern-storm') ?? '{}').best) || 0; } catch { this.best = 0; } }
  private saveBest() { if (this.streak > this.best) { this.best = this.streak; try { localStorage.setItem('havocbay-lantern-storm', JSON.stringify({ best: this.best })); } catch { /* private mode */ } } }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    // Lattice tower: four legs leaning in, cross braces, top ring and a rail the lantern climbs.
    for (const sx of [-1.1, 1.1]) for (const sz of [-1.1, 1.1]) {
      parts.push(part(new THREE.BoxGeometry(0.28, TOP, 0.28), 0x39434e, CX + sx * 0.88, TOP / 2, CZ + sz * 0.88, sz * 0.1, 0, sx * 0.1));
    }
    for (let i = 0; i < 4; i++) {
      const y = 1.6 + i * 2.1;
      parts.push(part(new THREE.BoxGeometry(2.2, 0.16, 0.16), 0x4a5560, CX, y, CZ - 1.05, 0, 0, 0.35));
      parts.push(part(new THREE.BoxGeometry(2.2, 0.16, 0.16), 0x4a5560, CX, y, CZ + 1.05, 0, 0, -0.35));
      parts.push(part(new THREE.BoxGeometry(0.16, 0.16, 2.2), 0x4a5560, CX - 1.05, y, CZ, 0.35, 0, 0));
      parts.push(part(new THREE.BoxGeometry(0.16, 0.16, 2.2), 0x4a5560, CX + 1.05, y, CZ, -0.35, 0, 0));
    }
    parts.push(part(new THREE.CylinderGeometry(1.6, 1.6, 0.24, 20), 0xb05a1d, CX, TOP + 0.1, CZ));
    parts.push(part(new THREE.BoxGeometry(0.18, TOP, 0.18), 0xffd23f, CX, TOP / 2, CZ + 1.35));
    parts.push(part(new THREE.BoxGeometry(0.18, TOP, 0.18), 0xffd23f, CX, TOP / 2, CZ - 1.35));
    // Base deck, crank wheel and counter.
    parts.push(part(new THREE.BoxGeometry(5.4, 0.16, 4.4), 0x3a4148, CX, 0.08, CZ + 1.2));
    parts.push(part(new THREE.CylinderGeometry(0.7, 0.7, 0.18, 14), 0xd8dee2, CX - 1.7, 0.7, CZ + 3.1, Math.PI / 2));
    parts.push(part(new THREE.BoxGeometry(1.2, 0.9, 0.7), 0x8a5a3a, CX + 1.8, 0.45, CZ + 3.1));
    const merged = mergeGeometries(parts.map((g) => g), false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.geos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'neon', { x: CX, y: TOP + 2.2, z: CZ, text: 'LANTERN STORM', color: 0xff9d2e });
    props.add(this.group, 'stall', { x: CX - 4.2, y: 0, z: CZ + 2.4, rotY: 0.5, text: 'WIND CRAFT', color: 0xb05a1d });
    props.add(this.group, 'lamp', { x: CX + 4.4, y: 0, z: CZ + 2 });
    props.add(this.group, 'cones', { x: CX - 3.4, y: 0, z: CZ + 4.6, rotY: 0.3 });
    props.add(this.group, 'crates', { x: CX + 4.2, y: 0, z: CZ - 2.6, rotY: 0.4, color: 0x8a5a3a });
  }

  private buildLantern(): THREE.Mesh {
    const parts: THREE.BufferGeometry[] = [
      part(new THREE.CylinderGeometry(0.42, 0.5, 0.9, 12), 0xffc46b, 0, 0, 0),
      part(new THREE.CylinderGeometry(0.18, 0.28, 0.22, 12), 0x39434e, 0, 0.56, 0),
      part(new THREE.CylinderGeometry(0.28, 0.18, 0.22, 12), 0x39434e, 0, -0.56, 0),
    ];
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    const mesh = new THREE.Mesh(merged ?? new THREE.CylinderGeometry(0.45, 0.5, 0.9, 12), this.lanternMat);
    if (merged) this.geos.push(merged);
    mesh.castShadow = false;
    mesh.position.set(CX, 1.4, CZ);
    return mesh;
  }

  private begin() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!this.hoursOpen()) { this.game.hud.toast('LANTERNS CLOSED', 'The tower lights up 17:00-02:00'); return; }
    if (!charge(this.game, PAY.petty, 'lantern storm entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.active = true; this.timeLeft = 180; this.height = 1.4; this.wind = 0; this.sway = 0;
    this.streak = 0; this.pot = 0; this.releases = 0; this.resetT = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'lantern-storm', text: 'Crank the lantern up, release in the green wind' });
    this.game.hud.toast('LANTERN STORM!', `Hold W to crank - release while the wind is green, bank anytime`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
    this.folk.act(-1, 'cheer');
  }

  private stop(win: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.saveBest();
    if (win) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'lantern-storm' });
      this.game.hud.toast('POT BANKED!', why);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'lantern-storm' });
      this.game.hud.toast('STORM OVER', why);
    }
    this.streak = 0; this.pot = 0; this.height = 1.4; this.wind = 0; this.sway = 0;
    this.setHud('');
    this.folk.act(-1, 'stand');
  }

  private bank() {
    if (!this.active) return;
    if (this.pot <= 0) { this.game.hud.toast('POT IS EMPTY', 'Release a lantern first'); return; }
    const bonus = this.streak >= 5 ? PAY.score : 0;
    const pay = this.pot + bonus;
    this.game.bus.emit('cash', { amount: pay, reason: bonus ? 'lantern storm five streak' : 'lantern storm pot' });
    this.stop(true, `+${pay} dollars${bonus ? ' - five clean releases!' : ''}`);
  }

  private release() {
    if (!this.active || this.resetT > 0) return;
    if (this.wind >= GREEN_LO && this.wind <= GREEN_HI && Math.abs(this.sway) < 2.2) {
      this.streak++; this.releases++;
      const gain = 40 + this.streak * 20;
      this.pot += gain;
      const slot = this.pool.find((r) => r.life <= 0) ?? this.pool[0];
      slot.x = CX + this.sway; slot.y = this.height; slot.z = CZ; slot.life = 22; slot.sway = this.sway * 0.4;
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
      this.game.hud.toast('RELEASED!', `Streak ${this.streak} - +${gain} dollars to the pot`);
      this.height = 1.4; this.wind = 0; this.sway = 0; this.resetT = 0.6;
      if (this.streak >= 5) this.game.hud.toast('FIVE CLEAN!', 'Bank now for the big bonus');
    } else {
      this.streak = 0; this.pot = Math.floor(this.pot / 2); this.releases++;
      this.resetT = 2.2;
      this.game.wanted.addHeat(20);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.55);
      this.game.hud.toast('GUST GOT IT!', 'Wind was out of the green - streak lost, pot halved');
      this.height = 1.4; this.wind = 0; this.sway = 0;
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private sound(path: string, vol = 0.5) {
    try { (this.game as any).audio?.play(path, { volume: vol }); } catch { /* optional */ }
  }

  private offerStart() {
    const inter = (this.game as any).interact;
    if (!inter || this.game.dead || this.active) return;
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - (CZ + 3)) ** 2 > 49) return;
    inter.offer({
      id: 'lantern-storm-start', x: CX, y: 1, z: CZ + 3, r: 6, priority: 3,
      label: this.hoursOpen() ? `Climb the lantern tower - entry ${PAY.petty} dollars` : 'Lantern Storm 17:00-02:00',
      act: () => this.begin(),
    });
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    this.elapsed += d;
    const cam = this.game.gfx.camera.position;
    const nearCam = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = nearCam;
    this.dyn.visible = nearCam;
    if (!nearCam && !this.active) return;
    const p = this.game.player?.position;

    // Lantern + flag idle motion (always visible at the tower).
    const bob = Math.sin(this.elapsed * 1.4) * 0.08;
    this.lantern.position.set(CX + this.sway, this.height + bob, CZ);
    this.lantern.rotation.y += d * 0.6;
    this.lanternMat.emissiveIntensity = 1.3 + Math.sin(this.elapsed * 3) * 0.35 + (this.active ? this.wind * 1.4 : 0);
    this.flag.rotation.y = Math.sin(this.elapsed * 2.1) * 0.3 + (this.active ? this.wind * 1.2 : 0);
    this.flag.position.x = CX + 1.2 + (this.active ? this.wind * 0.5 : 0);
    for (let i = 0; i < this.pool.length; i++) {
      const r = this.pool[i];
      if (r.life > 0) {
        r.life -= d; r.y += d * 1.15; r.x += Math.sin(this.elapsed * 1.2 + i) * d * 0.35;
        _m.makeTranslation(r.x, r.y, r.z);
        this.rising.setMatrixAt(i, _m);
        if (r.life <= 0) _m.makeTranslation(r.x, -10, r.z), this.rising.setMatrixAt(i, _m);
      }
    }

    if (!this.active) {
      this.offerStart();
      return;
    }
    this.timeLeft -= d;
    if (this.game.dead) { this.stop(false, 'You went down'); return; }
    if (p && (p.x - CX) ** 2 + (p.z - (CZ + 3)) ** 2 > 625) { this.stop(false, 'You walked away from the tower'); return; }
    if (this.timeLeft <= 0) { this.bank(); if (this.active) this.stop(false, 'Out of time'); return; }

    const inp = this.game.input;
    const crank = inp.stickY !== 0 ? inp.stickY : inp.axis('KeyS', 'KeyW'); // +1 crank up
    const lean = inp.stickX !== 0 ? inp.stickX : inp.axis('KeyA', 'KeyD');
    if (this.resetT > 0) { this.resetT -= d; this.wind = Math.max(0, this.wind - d * 1.2); }
    else {
      if (crank > 0 && this.height < TOP) {
        this.height += d * 1.7;
        this.wind = Math.min(1, this.wind + d * 0.28);
      } else {
        this.wind = Math.max(0, this.wind - d * 0.45);
      }
      // Gust pushes the lantern sideways; A/D leans back.
      this.sway += (lean * 2.2 - this.wind * Math.sin(this.elapsed * 1.3) * 1.1 - this.sway * 0.6) * d;
      if (this.sway > 2.4 || this.sway < -2.4) {
        this.sway = Math.max(-2.4, Math.min(2.4, this.sway));
        this.streak = 0; this.pot = Math.floor(this.pot / 2);
        this.resetT = 2.2; this.height = 1.4; this.wind = 0;
        this.game.wanted.addHeat(20);
        this.game.hud.toast('SWAYED OFF THE RAIL!', 'Keep the lantern centred - pot halved');
        this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
      }
    }
    // Offers: release while the wind is live, bank any time with a pot.
    const inter = (this.game as any).interact;
    if (inter && !this.game.dead) {
      if (this.wind > 0.05 && this.resetT <= 0) {
        inter.offer({
          id: 'lantern-storm-release', x: CX, y: this.height, z: CZ, r: 8, priority: 5,
          label: this.wind >= GREEN_LO && this.wind <= GREEN_HI ? 'Release the lantern - GREEN!' : `Release - wind ${Math.round(this.wind * 100)}%`,
          act: () => this.release(),
        });
      }
      if (this.pot > 0) {
        inter.offer({
          id: 'lantern-storm-bank', x: CX, y: 1, z: CZ + 3, r: 7, priority: 4,
          label: `Bank the pot - ${this.pot} dollars`, act: () => this.bank(),
        });
      }
    }
    this.blip.x = CX; this.blip.z = CZ;
    this.game.frameBlips.push(this.blip);
    const state = this.wind >= GREEN_LO && this.wind <= GREEN_HI ? 'GREEN - release now' : this.wind > GREEN_HI ? 'wind too strong' : this.wind > 0.05 ? 'wind building' : 'hold W to crank';
    this.setHud(`Lantern ${this.height >= TOP ? 'at the top' : 'climbing'} - ${state} - streak ${this.streak}, pot ${this.pot}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    this.flag.geometry.dispose();
    this.lanternMat.dispose(); this.flagMat.dispose();
    this.rising.dispose();
    this.ring.remove();
    this.folk.dispose();
    this.hud?.remove();
    delete (this.game as any).lanternStorm;
  }
}
