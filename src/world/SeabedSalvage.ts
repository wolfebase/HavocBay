/**
 * S579 - Seabed Salvage: dive the drift, surface rich.
 * Over the existing seabed only (SeabedPbr / UnderwaterPost untouched).
 * At the pier ladder on the west deck edge (231.5, 655) start a 4-minute salvage dive: 6 glowing
 * wrecks scatter over a 120 m ellipse off the pier. Hold to work 2 s on
 * each while the tide (game.gfx.timeOfDay) pushes them 1 m/s toward deeper
 * water - slow divers lose them. All 6 pays PAY.gig; surfacing early keeps
 * what was found at PAY.petty each. One InstBatch of orbs + one of wreck
 * crates; drift skipped when the player is over 600 m from the pier.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const PIER = { x: 231.5, z: 655 }; // west edge of the deck, ladder on the outside (deck y 2)
const DECK_Y = 2;
const CX = 262, CZ = 692; // ellipse centre, south (deeper) of the pier
const RX = 48, RZ = 58; // 120 m ellipse (major axis ~116 m)
const COUNT = 6;
const DIVE_SECS = 240;
const HOLD_SECS = 2;
const WORK_R = 4.5;
const DRIFT = 1.0; // m/s toward deeper water
const FAR = 600;
const NEAR = 320;

interface Mark { x: number; y: number; z: number; state: 'live' | 'found' | 'lost'; phase: number; }

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class SeabedSalvage implements System {
  static anchor = { x: PIER.x, z: PIER.z, r: 140 };
  private group = new THREE.Group();
  private orbs!: InstBatch;
  private wrecks!: InstBatch;
  private pierRing!: InstHandle;
  private marks: Mark[] = [];
  private active = false;
  private timeLeft = 0;
  private found = 0;
  private lost = 0;
  private disposed = false;
  private visible = false;
  private best = 0;
  private seed = 579;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blipT = 0;
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).seabedSalvage = this;
    this.group.name = 'seabed-salvage';
    this.game.gfx.scene.add(this.group);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-seabed-salvage') ?? '{}').best) || 0; } catch { /* first run */ }
    this.buildLadder();
    this.orbs = inst.batch('orb', COUNT, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 0.55, 0.55) });
    this.wrecks = inst.batch('box', COUNT, { owner: this.group, base: new THREE.Matrix4().makeScale(1.7, 0.9, 1.2) });
    this.pierRing = inst.add('ring', { x: PIER.x, y: DECK_Y + 0.15, z: PIER.z, scale: 2.2, color: 0xffd23e, owner: this.group });
    this.scatter(this.seed);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.registerPhone();
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endDive(false, true); });
  }

  private buildLadder() {
    // Pier ladder + beacon mast, one merged vertex-coloured mesh.
    const parts: THREE.BufferGeometry[] = [];
    const y0 = DECK_Y;
    for (const dx of [-0.45, 0.45]) parts.push(tint(new THREE.CylinderGeometry(0.07, 0.07, 4.2, 6).translate(PIER.x + dx, y0 + 2.1, PIER.z), 0x3a4a55));
    for (let i = 0; i < 6; i++) parts.push(tint(new THREE.CylinderGeometry(0.04, 0.04, 0.9, 5).rotateZ(Math.PI / 2).translate(PIER.x, y0 + 0.5 + i * 0.68, PIER.z), 0xd8a84a));
    parts.push(tint(new THREE.CylinderGeometry(0.1, 0.14, 5.4, 8).translate(PIER.x + 1.4, y0 + 2.7, PIER.z), 0xc2262c));
    parts.push(tint(new THREE.SphereGeometry(0.42, 10, 8).translate(PIER.x + 1.4, y0 + 5.6, PIER.z), 0xffd23e));
    parts.push(tint(new THREE.BoxGeometry(2.4, 0.7, 0.12).translate(PIER.x, y0 + 4.4, PIER.z - 0.4), 0x1e6f8a));
    parts.push(tint(new THREE.BoxGeometry(1.5, 0.12, 0.12).translate(PIER.x + 0.75, y0 + 3.4, PIER.z), 0x3a4a55)); // strut back to the deck edge
    const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
    mesh.name = 'seabed-salvage-ladder';
    mesh.castShadow = false;
    mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  private groundY(x: number, z: number): number {
    try {
      const y = this.game.city.heightAt(x, z);
      const lv = this.game.city.waterLevel(x, z);
      return lv != null ? Math.min(y, lv - 0.3) : y;
    } catch { return -8; }
  }

  private scatter(seed: number) {
    const rng = mulberry(seed);
    this.marks = [];
    for (let i = 0; i < COUNT; i++) {
      // Golden-angle spread inside the ellipse, jittered: no two wrecks crowd.
      const a = (i / COUNT) * Math.PI * 2 + (rng() - 0.5) * 0.5;
      const r = 0.3 + rng() * 0.45;
      const x = CX + Math.cos(a) * RX * r;
      const z = CZ + Math.sin(a) * RZ * r;
      this.marks.push({ x, y: this.groundY(x, z) + 1.1, z, state: 'live', phase: rng() * Math.PI * 2 });
    }
    this.refreshMarks(true);
  }

  private refreshMarks(force = false) {
    for (let i = 0; i < this.marks.length; i++) {
      const mk = this.marks[i];
      const t = this.game.time;
      if (mk.state === 'found') {
        this._m.makeScale(0.001, 0.001, 0.001);
        this._m.setPosition(mk.x, mk.y, mk.z);
        this.orbs.setMatrixAt(i, this._m);
        this._m.makeScale(0.001, 0.001, 0.001);
        this._m.setPosition(mk.x, mk.y - 0.4, mk.z);
        this.wrecks.setMatrixAt(i, this._m);
        continue;
      }
      if (mk.state === 'lost') {
        this._m.makeScale(0.001, 0.001, 0.001);
        this._m.setPosition(mk.x, mk.y, mk.z);
        this.orbs.setMatrixAt(i, this._m);
        this._m.makeScale(0.001, 0.001, 0.001);
        this._m.setPosition(mk.x, mk.y - 0.4, mk.z);
        this.wrecks.setMatrixAt(i, this._m);
        continue;
      }
      const pulse = 0.85 + 0.3 * Math.sin(t * 3 + mk.phase);
      const s = this.active ? pulse : 0.55 + 0.12 * Math.sin(t * 2 + mk.phase);
      this._m.makeScale(s, s, s);
      this._m.setPosition(mk.x, mk.y + Math.sin(t * 2.2 + mk.phase) * 0.25, mk.z);
      this.orbs.setMatrixAt(i, this._m);
      this._c.setHex(this.active ? 0xffd23e : 0x39c6ff);
      this.orbs.setColorAt(i, this._c);
      this._m.makeScale(1, 1, 1);
      this._m.setPosition(mk.x, mk.y - 0.45, mk.z);
      this.wrecks.setMatrixAt(i, this._m);
      this._c.setHex(i % 2 ? 0x8a5a33 : 0x5a6a78);
      this.wrecks.setColorAt(i, this._c);
    }
    void force;
  }

  private startDive() {
    if (this.active) return;
    this.active = true;
    this.timeLeft = DIVE_SECS;
    this.found = 0;
    this.lost = 0;
    this.seed = (Math.random() * 1e9) | 0;
    this.scatter(this.seed);
    this.game.bus.emit('mission', { kind: 'start', id: 'seabed-salvage', text: 'Salvage dive - work 6 wrecks before the tide takes them' });
    this.game.bus.emit('toast', { big: 'SALVAGE DIVE', small: '6 glowing wrecks - hold to work each for 2 s, beat the tide' });
    this.ping('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private recover(i: number) {
    const mk = this.marks[i];
    if (!this.active || mk.state !== 'live') return;
    mk.state = 'found';
    this.found++;
    this.refreshMarks();
    this.game.bus.emit('toast', { big: `WRECK RECOVERED ${this.found} OF 6`, small: this.found >= COUNT ? 'All 6 - surfacing pays the gig!' : 'Next wreck is still glowing' });
    this.ping('/assets/audio/kenney-interface-sounds/bong_001.ogg');
    if (this.found >= COUNT) this.endDive(true);
  }

  private endDive(full: boolean, died = false) {
    if (!this.active) return;
    this.active = false;
    this.refreshMarks();
    if (died) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'seabed-salvage', text: 'Dive cut short' });
      this.setHud('');
      return;
    }
    const pay = full ? PAY.gig : this.found * PAY.petty;
    if (this.found > 0) this.game.bus.emit('cash', { amount: pay, reason: 'Seabed salvage' });
    this.game.bus.emit('mission', { kind: full || this.found > 0 ? 'pass' : 'fail', id: 'seabed-salvage', text: full ? `Gig payout ${PAY.gig} dollars` : `Surfaced with ${this.found} wreck(s)` });
    this.game.bus.emit('toast', { big: full ? 'SALVAGE COMPLETE' : 'SURFACED', small: full ? `All 6 wrecks - +${PAY.gig} dollars` : this.found > 0 ? `${this.found} wreck(s) - +${pay} dollars` : 'No wrecks recovered - dive again' });
    if (this.found > this.best) {
      this.best = this.found;
      try { localStorage.setItem('havocbay-seabed-salvage', JSON.stringify({ best: this.best })); } catch { /* private mode */ }
    }
    this.setHud('');
    this.scatter(this.seed);
  }

  private ping(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(PIER.x, DECK_Y + 1, PIER.z) }); } catch { /* audio optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'salvage', name: 'SALVAGE', glyph: 'S', bg: '#0b6e8a',
        rows: () => [
          { t: 'Seabed Salvage', s: this.active ? `Dive running - ${this.found}/6, ${Math.ceil(this.timeLeft)} s left` : `Pier ladder 231.5, 655 (west deck edge) - best ${this.best}/6`, c: '#ffd23e' },
          { t: 'Start a dive', s: `${PAY.gig} dollars for 6 wrecks`, act: () => { if (!this.active) this.game.bus.emit('toast', { big: 'SALVAGE', small: 'Go to the pier ladder at 231.5, 655 (west deck edge) to dive' }); } },
        ],
      });
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    const dCam = Math.hypot(cam.x - PIER.x, cam.z - PIER.z);
    this.visible = dCam < NEAR || this.active;
    this.group.visible = this.visible;
    this.pierRing.setVisible(this.visible && !this.active);
    if (!this.visible) { this.setHud(''); return; }
    const dPlayer = Math.hypot(p.x - PIER.x, p.z - PIER.z);
    const interact = (this.game as any).interact;
    if (!this.game.player.vehicle && !this.game.dead && interact?.offer) {
      if (!this.active && dPlayer < 5) {
        interact.offer({ id: 'seabed-salvage-start', x: PIER.x, y: DECK_Y + 1, z: PIER.z, r: 5, priority: 5, vehicleOk: false,
          label: `Salvage dive - 6 wrecks, ${PAY.gig} dollars`, act: () => this.startDive() });
      } else if (this.active && dPlayer < 5) {
        interact.offer({ id: 'seabed-salvage-surface', x: PIER.x, y: DECK_Y + 1, z: PIER.z, r: 5, priority: 6, vehicleOk: false,
          label: `Surface - keep ${this.found} wreck(s)`, act: () => this.endDive(false) });
      }
    }
    if (!this.active) {
      if ((Math.floor(this.game.time * 10) % 3) === 0) this.refreshMarks();
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endDive(false); return; }
    // Tide: 1 m/s toward deeper water (+z), veering with the hour. Skip when far.
    if (dPlayer <= FAR) {
      const tod = this.game.gfx.timeOfDay;
      const vx = Math.sin((tod - 6) * Math.PI / 12) * 0.4;
      const vz = Math.sqrt(Math.max(0.2, 1 - vx * vx));
      for (const mk of this.marks) {
        if (mk.state !== 'live') continue;
        mk.x += vx * DRIFT * dt;
        mk.z += vz * DRIFT * dt;
        mk.y = this.groundY(mk.x, mk.z) + 1.1;
        const ex = (mk.x - CX) / RX, ez = (mk.z - CZ) / RZ;
        if (ex * ex + ez * ez > 1.55 || mk.z > CZ + RZ + 18) {
          mk.state = 'lost';
          this.lost++;
          this.game.bus.emit('toast', { big: 'WRECK LOST TO THE TIDE', small: `${this.lost} gone - ${COUNT - this.found - this.lost} still drifting` });
        }
      }
    }
    // Hold-to-work on the nearest live wreck.
    if (interact?.offer && !this.game.player.vehicle && !this.game.dead) {
      let best = -1, bestD = WORK_R;
      for (let i = 0; i < this.marks.length; i++) {
        if (this.marks[i].state !== 'live') continue;
        const d = Math.hypot(p.x - this.marks[i].x, p.z - this.marks[i].z);
        if (d < bestD) { bestD = d; best = i; }
      }
      if (best >= 0) {
        interact.offer({ id: 'seabed-salvage-work-' + best, x: this.marks[best].x, y: this.marks[best].y, z: this.marks[best].z, r: WORK_R, priority: 6, vehicleOk: false, hold: HOLD_SECS,
          label: `Work the wreck ${this.found + 1} of 6 - hold`, act: () => this.recover(best) });
      }
    }
    this.refreshMarks();
    this.blipT -= dt;
    if (this.blipT <= 0) {
      this.blipT = 0.5;
      for (const mk of this.marks) if (mk.state === 'live' && Math.hypot(p.x - mk.x, p.z - mk.z) < 150)
        this.game.frameBlips.push({ x: mk.x, z: mk.z, color: '#ffd23e', size: 8 });
    }
    const remain = Math.max(0, Math.ceil(this.timeLeft));
    this.setHud(`SALVAGE ${this.found}/6  LOST ${this.lost}  TIME ${remain}s  TIDE PUSHES SOUTH`);
  }

  debug() {
    return { active: this.active, visible: this.visible, markers: this.marks.length, found: this.found, lost: this.lost, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), best: this.best };
  }

  dispose() {
    this.disposed = true;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    this.pierRing.remove();
    this.orbs.dispose();
    this.wrecks.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).seabedSalvage;
  }
}
