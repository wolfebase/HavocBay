/**
 * S882 - Manhole Mafia: stash it, sweat it, dig it up.
 * Six manholes along z = 0 (x = -164..164). On foot, hold to stash a cash
 * crate worth PAY.petty in a manhole for free. A buried crate doubles after
 * 5 real minutes. Hold 2 s to dig it up - but a sweep every 60 s
 * blips every stash red, and a matured crate left buried through one more
 * sweep is confiscated. Four successful digs pay a PAY.gig bonus.
 * Works at any hour; stashes persist in localStorage (epoch-ms timestamps).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const XS = [-164, -98, -32, 32, 98, 164];
const Z = 0;
const NEAR = 320;
const STASH_HOLD = 1;
const DIG_HOLD = 2;
const MATURE_MS = 5 * 60 * 1000;
const SWEEP_MS = 60 * 1000;
const WARN_MS = 10 * 1000;
const DIG_RANGE = 3.6;
const GOAL = 4;
const KEY = 'havocbay-manhole-mafia';

interface Stash { since: number; warned: boolean }

function flatTint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex), count = n.getAttribute('position').count, a = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}

export class ManholeMafia implements System {
  static anchor = { x: 0, z: 0, r: 200 };
  private group = new THREE.Group();
  private rings: InstHandle[] = [];
  private crates: InstHandle[] = [];
  private blips: Blip[] = [];
  private ground: number[] = XS.map(() => 0);
  private stashes = new Map<number, Stash>();
  private dug = 0;
  private totalDug = 0;
  private sweepAt = 0;
  private warnUntil = 0;
  private acc = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  constructor(private game: Game) {
    (game as any).manholeMafia = this;
    this.group.name = 'manhole-mafia';
    this.game.gfx.scene.add(this.group);
    for (let i = 0; i < XS.length; i++) {
      try { const y = this.game.city.heightAt(XS[i], Z); if (Number.isFinite(y)) this.ground[i] = y; } catch { /* flat fallback */ }
    }
    this.load();
    this.buildKit();
    for (let i = 0; i < XS.length; i++) {
      this.rings.push(inst.add('ring', { x: XS[i], y: this.ground[i] + 0.06, z: Z, scale: 2.2, color: 0x6a6f75, owner: this.group }));
      const crate = inst.add('box', { x: XS[i], y: this.ground[i] + 0.28, z: Z, sx: 0.95, sy: 0.5, sz: 0.62, color: 0x7a5a2a, owner: this.group });
      crate.setVisible(false);
      this.crates.push(crate);
      this.blips.push({ x: XS[i], z: Z, color: '#ffd23f', size: 9 });
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'manhole', name: 'MANHOLE MAFIA', glyph: 'M', bg: '#5a4632',
        rows: () => [
          { t: 'Manhole Mafia', s: `${this.stashes.size} buried, dug ${this.dug}/${GOAL}, sweep in ${Math.max(0, Math.ceil((this.sweepAt - Date.now()) / 1000))}s`, c: '#ffd23f' },
          { t: 'Stash a crate', s: `Free, ${PAY.petty} dollars, doubles after 5 min`, act: () => this.game.hud.toast('MANHOLE MAFIA', 'Hold at a manhole on the z = 0 road to stash') },
          { t: 'Dig it up', s: `Hold 2 s, ${GOAL} digs pay ${PAY.gig} dollars`, act: () => this.game.hud.toast('MANHOLE MAFIA', 'Hold at a buried manhole to dig before the sweep') },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, hex: number) => { parts.push(flatTint(g, hex)); };
    for (const x of XS) {
      const gy = this.ground[XS.indexOf(x)];
      add(new THREE.CylinderGeometry(1.55, 1.65, 0.18, 12).translate(x, gy + 0.09, Z), 0x8a8d90); // concrete surround
      add(new THREE.CylinderGeometry(1.18, 1.18, 0.14, 12).translate(x, gy + 0.2, Z), 0x3a3d42); // iron cover
      add(new THREE.CylinderGeometry(1.32, 1.32, 0.07, 12).translate(x, gy + 0.16, Z), 0x5a5e64); // rim
      add(new THREE.BoxGeometry(1.7, 0.07, 0.14).translate(x, gy + 0.29, Z), 0x8a4a2a); // rusty handle bars
      add(new THREE.BoxGeometry(0.14, 0.07, 1.7).translate(x, gy + 0.29, Z), 0x8a4a2a);
      for (const a of [0.7, 2.3, 3.8, 5.4]) {
        add(new THREE.CylinderGeometry(0.07, 0.07, 0.12, 6).translate(x + Math.cos(a) * 1.42, gy + 0.2, Z + Math.sin(a) * 1.42), 0x9aa0a6); // bolts
      }
      add(new THREE.BoxGeometry(0.7, 0.22, 0.55).translate(x + 2.15, gy + 0.11, Z + 1.1), 0x6e5a40); // dirt mound
      add(new THREE.BoxGeometry(0.5, 0.16, 0.4).translate(x - 2.1, gy + 0.08, Z - 1.0), 0x5a4a34); // gravel patch
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.72, metalness: 0.35 }));
    mesh.name = 'manhole-kit';
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(KEY) ?? '{}');
      this.dug = Math.max(0, Math.floor(Number(s.dug) || 0)) % (GOAL + 1);
      this.totalDug = Math.max(0, Math.floor(Number(s.totalDug) || 0));
      if (Array.isArray(s.stashes)) for (const e of s.stashes) {
        if (e && Number.isInteger(e.i) && e.i >= 0 && e.i < XS.length && Number.isFinite(e.since)) {
          this.stashes.set(e.i, { since: e.since, warned: e.warned === true });
        }
      }
      this.sweepAt = Number.isFinite(s.sweepAt) && s.sweepAt > Date.now() ? s.sweepAt : Date.now() + SWEEP_MS;
    } catch { this.sweepAt = Date.now() + SWEEP_MS; }
  }

  private save() {
    try {
      localStorage.setItem(KEY, JSON.stringify({
        dug: this.dug, totalDug: this.totalDug, sweepAt: this.sweepAt,
        stashes: [...this.stashes.entries()].map(([i, s]) => ({ i, since: s.since, warned: s.warned })),
      }));
    } catch { /* private mode */ }
  }

  private valueOf(stash: Stash, now: number): number {
    return now - stash.since >= MATURE_MS ? PAY.petty * 2 : PAY.petty;
  }

  private isMature(stash: Stash, now: number): boolean {
    return now - stash.since >= MATURE_MS;
  }

  private sound() {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* audio optional */ }
  }

  private stash(i: number) {
    if (this.disposed || this.stashes.has(i)) return;
    this.stashes.set(i, { since: Date.now(), warned: false });
    this.save();
    this.sound();
    this.game.hud.toast('STASHED', `Crate buried - ${PAY.petty} dollars, doubles after 5 minutes`);
  }

  private dig(i: number) {
    if (this.disposed) return;
    const stash = this.stashes.get(i);
    if (!stash) return;
    const value = this.valueOf(stash, Date.now());
    const mature = this.isMature(stash, Date.now());
    this.stashes.delete(i);
    this.dug++; this.totalDug++;
    this.game.bus.emit('cash', { amount: value, reason: 'manhole crate dig' });
    this.game.wanted.addHeat(25);
    this.sound();
    if (this.dug >= GOAL) {
      this.dug = 0;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'manhole mafia four digs' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'manhole-mafia', text: `Four crates dug - +${PAY.gig} dollars` });
      this.game.hud.toast('FOUR DUG!', `+${value} dollars crate and +${PAY.gig} dollars gig bonus`);
    } else {
      this.game.hud.toast(mature ? 'DOUBLE DUG!' : 'CRATE DUG UP', `+${value} dollars - ${this.dug}/${GOAL} toward the gig`);
    }
    this.save();
  }

  private sweep() {
    const now = Date.now();
    this.sweepAt = now + SWEEP_MS;
    if (this.stashes.size === 0) { this.save(); return; }
    this.warnUntil = now + WARN_MS;
    const taken: number[] = [];
    for (const [i, stash] of this.stashes) {
      if (this.isMature(stash, now) && stash.warned) taken.push(i);
      else if (this.isMature(stash, now)) stash.warned = true;
    }
    for (const i of taken) this.stashes.delete(i);
    if (taken.length > 0) {
      const p = this.game.player?.position;
      const nearTaken = !!p && taken.some((i) => (p.x - XS[i]) ** 2 + (p.z - Z) ** 2 <= 30 * 30);
      if (!(this.game as any).missions?.run && nearTaken) this.game.wanted.addHeat(40);
      this.game.hud.toast('SWEEP TOOK IT!', `${taken.length} mature crate${taken.length > 1 ? 's' : ''} confiscated by the sweep`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'manhole-mafia', text: `${taken.length} crate(s) taken by the sweep` });
    } else {
      this.game.hud.toast('SWEEP!', `${this.stashes.size} stash${this.stashes.size > 1 ? 'es' : ''} blipped red - dig mature crates before the next sweep`);
    }
    this.sound();
    this.save();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = cam.x * cam.x + cam.z * cam.z < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const now = Date.now();
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      if (now >= this.sweepAt) this.sweep();
      const left = Math.max(0, Math.ceil((this.sweepAt - Date.now()) / 1000));
      const mature = [...this.stashes.values()].filter((s) => this.isMature(s, Date.now())).length;
      this.setHud(this.stashes.size > 0
        ? `MANHOLE MAFIA - buried ${this.stashes.size} (${mature} doubled) - dug ${this.dug}/${GOAL} - sweep in ${left}s`
        : `MANHOLE MAFIA - hold at a manhole to stash free - dug ${this.dug}/${GOAL} - sweep in ${left}s`);
    }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    for (let i = 0; i < XS.length; i++) {
      const stash = this.stashes.get(i);
      const ring = this.rings[i], crate = this.crates[i], blip = this.blips[i];
      if (stash) {
        const warning = now < this.warnUntil;
        const mature = this.isMature(stash, now);
        crate.setVisible(true);
        ring.setVisible(true).set(XS[i], this.ground[i] + 0.06, Z, mature ? 2.4 + Math.sin(this.game.time * 4 + i) * 0.25 : 2.2);
        ring.setColor(warning ? 0xff3333 : mature ? 0x3cdc5a : 0xffd23f);
        blip.color = warning ? '#ff3333' : mature ? '#3cdc5a' : '#ffd23f';
        this.game.frameBlips.push(blip);
      } else {
        crate.setVisible(false);
        ring.setVisible(true).set(XS[i], this.ground[i] + 0.06, Z, 2.2);
        ring.setColor(0x6a6f75);
      }
      if (!onFoot) continue;
      const dx = p.x - XS[i], dz = p.z - Z;
      if (dx * dx + dz * dz >= DIG_RANGE * DIG_RANGE) continue;
      if (stash) {
        const value = this.valueOf(stash, now);
        (this.game as any).interact?.offer({
          id: `manhole-dig-${i}`, x: XS[i], y: this.ground[i] + 1, z: Z, r: DIG_RANGE, priority: 5, hold: DIG_HOLD,
          label: `Dig up crate - hold 2 s - +${value} dollars${this.isMature(stash, now) ? ' (DOUBLED)' : ''}`,
          act: () => this.dig(i),
        });
      } else {
        (this.game as any).interact?.offer({
          id: `manhole-stash-${i}`, x: XS[i], y: this.ground[i] + 1, z: Z, r: DIG_RANGE, priority: 5, hold: STASH_HOLD,
          label: `Stash cash crate - hold - free, ${PAY.petty} dollars, doubles after 5 min`,
          act: () => this.stash(i),
        });
      }
    }
  }

  debug() {
    return {
      active: this.stashes.size > 0 || this.dug > 0,
      visible: this.group.visible,
      buried: this.stashes.size,
      dug: this.dug,
      totalDug: this.totalDug,
      sweepIn: Math.max(0, Math.ceil((this.sweepAt - Date.now()) / 1000)),
    };
  }

  busy(): boolean { return false; }

  dispose() {
    this.disposed = true;
    for (const h of this.rings) h.remove();
    for (const h of this.crates) h.remove();
    this.rings.length = 0; this.crates.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).manholeMafia;
  }
}
