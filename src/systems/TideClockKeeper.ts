/**
 * S725 - Tide Clock Keeper: bells, boats, bay time.
 * At the tide clock pier (keeper post at 247, 682, next to the tower at
 * 262, 683 - see src/world/TideClock.ts) or the fallback pier post at
 * (270, -95), start a 3-minute keeper round: 5 blipped tide markers in
 * order, hold to work 1 s to ring each for PAY.petty, finishing all 5
 * pays PAY.job. 35% of markers arrive wrapped in a fog bell: hold 1 s
 * to clear the fog before you can ring, or the marker decays and is
 * lost. Rain (game.weather) doubles every ring. Extends the tide clock
 * only through game.tideClock?.debug() and game.weather?.cur, both
 * optional. One blip, one bell mesh, one work ring + beam, one merged
 * static kit for both posts. Idle and far: no work.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const REAL = { x: 247, z: 682, y: 2 };      // keeper post on the carnival deck, beside the TideClock tower (262, 683)
const FALLBACK = { x: 270, z: -95, y: 0 };  // fallback pier post (show spot)
const ROUND_T = 180, MARKERS = 5, HOLD_T = 1, FOG_P = 0.35, FOG_GRACE = 15;
const NEAR = 300;
const DECK_ROUND: [number, number][] = [[246, 658], [270, 640], [276, 606], [248, 612], [274, 668]];

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class TideClockKeeper implements System {
  static anchor = { x: 262, z: 277, r: 400 }; // covers both posts (682 and -95)
  private group = new THREE.Group();
  private bell!: THREE.Mesh;
  private ring!: InstHandle;
  private beam!: InstHandle;
  private startRing!: InstHandle;
  private startRing2!: InstHandle;
  private blip: Blip = { x: FALLBACK.x, z: FALLBACK.z, color: '#ffd25a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private active = false;
  private left = 0;
  private idx = 0;
  private origin: { x: number; z: number; y?: number } = FALLBACK;
  private markers: { x: number; z: number; fog: boolean; cleared: boolean }[] = [];
  private fogLeft = 0;
  private ringSwing = 0;
  private best = 0;
  private bellGeo: THREE.BufferGeometry | null = null;

  constructor(private game: Game) {
    (game as any).tideClockKeeper = this;
    this.group.name = 'tide-clock-keeper';
    game.gfx.scene.add(this.group);
    this.buildKit();
    this.buildBell();
    this.ring = inst.add('ring', { x: FALLBACK.x, y: 0.08, z: FALLBACK.z, scale: 3, color: 0xffd25a, owner: this.group });
    this.beam = inst.add('beam', { x: FALLBACK.x, y: 0, z: FALLBACK.z, scale: 1, color: 0xffd25a, owner: this.group });
    this.startRing = inst.add('ring', { x: REAL.x, y: REAL.y + 0.1, z: REAL.z, scale: 3, color: 0x3fb6d8, owner: this.group });
    this.startRing2 = inst.add('ring', { x: FALLBACK.x, y: 0.08, z: FALLBACK.z, scale: 3, color: 0x3fb6d8, owner: this.group });
    this.ring.setVisible(false); this.beam.setVisible(false); this.startRing.setVisible(false); this.startRing2.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-tide-clock-keeper') ?? '{}').best) || 0; } catch { /* first run */ }
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'Keeper down - round aborted'); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'tide-keeper', name: 'TIDE KEEPER', glyph: 'T', bg: '#0e4a5a',
      rows: () => [
        { t: 'Tide Clock Keeper', s: this.active ? `Marker ${this.idx + 1}/${MARKERS} - ${Math.ceil(this.left)}s left` : `5 markers, each ${PAY.petty} dollars, finish ${PAY.job} dollars${this.best ? ` - best ${this.best}` : ''}`, c: '#ffd25a' },
        { t: 'Start a round', s: this.active ? 'Round live - follow the blip' : 'At the tide clock pier post', act: () => { if (!this.active) this.start(this.nearestOrigin()); } },
      ],
    });
  }

  debug() {
    return {
      active: this.active, visible: this.visible, markers: MARKERS, done: this.idx,
      left: Math.max(0, Math.ceil(this.left)), raining: this.raining(),
      fogged: this.active && this.markers[this.idx]?.fog && !this.markers[this.idx]?.cleared,
      origin: { x: this.origin.x, z: this.origin.z }, best: this.best,
      target: this.active && this.markers[this.idx] ? { x: Math.round(this.markers[this.idx].x), z: Math.round(this.markers[this.idx].z) } : null,
    };
  }

  busy(): boolean { return this.active; }

  private raining(): boolean {
    const w: any = (this.game as any).weather;
    if (w?.raining === true) return true;
    if (w?.cur) return w.cur.rain > 0.3 || w.cur.storm > 0.15;
    return w?.name === 'rain' || w?.name === 'storm';
  }

  private tideHour(): number {
    try { const d: any = (this.game as any).tideClock?.debug?.(); if (typeof d?.hour === 'number') return d.hour; } catch { /* tide clock absent */ }
    return Math.floor(this.game.gfx.timeOfDay);
  }

  private nearestOrigin(): { x: number; z: number } {
    const p = this.game.player.position;
    return Math.hypot(p.x - REAL.x, p.z - REAL.z) <= Math.hypot(p.x - FALLBACK.x, p.z - FALLBACK.z) ? REAL : FALLBACK;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) => {
      const g = new THREE.BoxGeometry(sx, sy, sz);
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      parts.push(paint(g, hex));
    };
    const cyl = (x: number, y: number, z: number, rT: number, rB: number, h: number, hex: number, seg = 10) => {
      parts.push(paint(new THREE.CylinderGeometry(rT, rB, h, seg).translate(x, y, z), hex));
    };
    const post = (o: { x: number; y: number; z: number }) => {
      const from = parts.length;
      box(o.x, 0.15, o.z + 2.2, 5.4, 0.3, 2.6, 0x7d705c);              // dock platform
      cyl(o.x, 1.5, o.z, 0.14, 0.18, 3, 0x6b4a2c);                      // sign post
      box(o.x, 3.3, o.z, 2.6, 1.0, 0.12, 0x2b3a42);                    // sign board
      box(o.x, 3.85, o.z, 2.8, 0.12, 0.16, 0xc9a227);                  // sign cap
      box(o.x, 2.6, o.z, 0.9, 0.3, 0.1, 0xffd25a);                     // tide face
      cyl(o.x + 1.1, 0.9, o.z + 1.4, 0.09, 0.09, 1.8, 0x4f3520);       // lantern post
      parts.push(paint(new THREE.SphereGeometry(0.22, 8, 6).translate(o.x + 1.1, 1.95, o.z + 1.4), 0xffe9a0));
      for (const dx of [-2.2, 2.2]) cyl(o.x + dx, 0.45, o.z + 1.9, 0.08, 0.08, 0.9, 0x8a3324, 6); // bollards
      if (o.y) for (let i = from; i < parts.length; i++) parts[i].translate(0, o.y, 0);
    };
    post(REAL); post(FALLBACK);
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.08 }));
    mesh.name = 'tide-clock-keeper-posts';
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private buildBell() {
    const parts = [
      paint(new THREE.CylinderGeometry(0.55, 0.8, 0.85, 12).translate(0, 0, 0), 0xc9a227),
      paint(new THREE.SphereGeometry(0.18, 8, 6).translate(0, -0.48, 0), 0x8a6d1f),
      paint(new THREE.CylinderGeometry(0.08, 0.08, 0.5, 6).translate(0, 0.62, 0), 0x4f3520),
    ];
    const merged = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    this.bellGeo = merged ?? new THREE.BoxGeometry(1, 1, 1);
    this.bell = new THREE.Mesh(this.bellGeo, mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.85 }));
    this.bell.name = 'tide-clock-keeper-bell';
    this.bell.castShadow = false; this.bell.frustumCulled = false; this.bell.visible = false;
    this.group.add(this.bell);
  }

  private start(origin: { x: number; z: number; y?: number }) {
    if (this.active) return;
    this.origin = origin;
    this.markers = [];
    // On the carnival deck the round stays on the boards: around the post there is only sea.
    if (origin.y) for (const [x, z] of DECK_ROUND) this.markers.push({ x, z, fog: Math.random() < FOG_P, cleared: false });
    // Walk out from the post in a loose ring: each next marker 30-48 m from the last,
    // kept within 65 m of the post so 5 of them fit in 3 minutes. Start angle follows the tide hour.
    let cx = origin.x, cz = origin.z, ang = (this.tideHour() / 12) * Math.PI * 2 - Math.PI / 2;
    while (this.markers.length < MARKERS) {
      ang += 0.7 + Math.random() * 0.7;
      const nx = cx + Math.cos(ang) * (30 + Math.random() * 18);
      const nz = cz + Math.sin(ang) * (30 + Math.random() * 18);
      if (Math.hypot(nx - origin.x, nz - origin.z) > 65) continue; // stay in reach, retry angle
      if (this.markers.some((m) => Math.hypot(m.x - nx, m.z - nz) < 24)) continue;
      this.markers.push({ x: nx, z: nz, fog: Math.random() < FOG_P, cleared: false });
      cx = nx; cz = nz;
    }
    this.idx = 0; this.left = ROUND_T; this.active = true;
    this.fogLeft = this.markers[0]?.fog ? FOG_GRACE : 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'tide-clock-keeper', text: 'Ring 5 tide markers in order' });
    this.game.bus.emit('toast', { big: 'TIDE KEEPER ROUND', small: `Tide hour ${this.tideHour()} - 5 markers, hold to ring each - rain pays double` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private ringMarker() {
    const m = this.markers[this.idx];
    if (!m || !this.active) return;
    const pay = this.raining() ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'tide marker rung' });
    this.game.bus.emit('toast', { big: `MARKER ${this.idx + 1}/${MARKERS} RUNG`, small: `+${pay} dollars${this.raining() ? ' - rain double pay' : ''}` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6 });
    this.ringSwing = 1;
    this.advance();
  }

  private clearFog() {
    const m = this.markers[this.idx];
    if (!m || !m.fog || m.cleared) return;
    m.cleared = true;
    this.game.bus.emit('toast', { big: 'FOG CLEARED', small: 'The bell is clear - hold to ring it now' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5 });
  }

  private advance() {
    this.idx++;
    if (this.idx >= MARKERS) { this.finish(); return; }
    const m = this.markers[this.idx];
    this.fogLeft = m?.fog ? FOG_GRACE : 0;
  }

  private finish() {
    this.active = false;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'tide clock keeper round complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'tide-clock-keeper' });
    this.game.bus.emit('toast', { big: 'ROUND COMPLETE', small: `All 5 markers rung - +${PAY.job} dollars job pay` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
    if (MARKERS > this.best) { this.best = MARKERS; try { localStorage.setItem('havocbay-tide-clock-keeper', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
    this.setHud('');
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tide-clock-keeper' });
      this.game.bus.emit('toast', { big: 'ROUND OVER', small: `${why} - ${this.idx}/${MARKERS} markers rung` });
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private near(x: number, z: number, r: number): boolean {
    const p = this.game.player.position;
    return !this.game.dead && !this.game.player.vehicle && Math.hypot(p.x - x, p.z - z) < r;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - REAL.x, cam.z - REAL.z) < NEAR || Math.hypot(cam.x - FALLBACK.x, cam.z - FALLBACK.z) < NEAR;
    this.visible = this.active || camNear;
    this.group.visible = this.visible;
    if (!this.visible) { this.setHud(''); return; }

    const p = this.game.player.position;
    if (!this.active) {
      this.ring.setVisible(false); this.beam.setVisible(false); this.bell.visible = false;
      for (let oi = 0; oi < 2; oi++) {
        const o = oi === 0 ? REAL : FALLBACK;
        const h = oi === 0 ? this.startRing : this.startRing2;
        const nearPost = this.near(o.x, o.z, 6);
        h.set(o.x, o.y + 0.1, o.z, 3 + Math.sin(this.game.time * 3) * 0.3);
        h.setColor(0x3fb6d8);
        h.setVisible(nearPost || Math.hypot(p.x - o.x, p.z - o.z) < 40);
        if (nearPost) {
          (this.game as any).interact?.offer({
            id: 'tide-keeper-start', x: o.x, y: o.y + 1, z: o.z, r: 4.5, priority: 4,
            label: `Start keeper round - 5 markers, ${PAY.job} dollars to finish`,
            act: () => this.start(o),
          });
          this.setHud(`TIDE KEEPER - 5 markers in ${ROUND_T}s, each ${PAY.petty} dollars${this.raining() ? ' (rain: double pay)' : ''}`);
          return;
        }
      }
      this.setHud('');
      return;
    }

    // ---- live round ----
    this.left -= dt;
    if (this.left <= 0) { this.end(false, 'The 3-minute tide window closed'); return; }
    const m = this.markers[this.idx];
    if (!m) { this.end(false, 'No markers left'); return; }

    if (m.fog && !m.cleared) {
      this.fogLeft -= dt;
      if (this.fogLeft <= 0) {
        this.game.bus.emit('toast', { big: 'FOG BELL LOST', small: `Marker ${this.idx + 1} swallowed by fog - no pay` });
        this.advance();
        return;
      }
    }

    const dist = Math.hypot(p.x - m.x, p.z - m.z);
    const fogged = m.fog && !m.cleared;
    const pulse = 3 + Math.sin(this.game.time * 4) * 0.35;
    this.ring.set(m.x, (this.origin.y ?? 0) + 0.1, m.z, pulse);
    this.ring.setColor(fogged ? 0x8fa8b8 : 0xffd25a);
    this.ring.setVisible(true);
    this.beam.setTRS(m.x, this.origin.y ?? 0, m.z, 1.6, 18, 1.6, 0);
    this.beam.setColor(fogged ? 0x8fa8b8 : 0xffd25a);
    this.beam.setVisible(true);
    this.bell.position.set(m.x, (this.origin.y ?? 0) + 2.3, m.z);
    this.bell.visible = true;
    if (this.ringSwing > 0) {
      this.ringSwing = Math.max(0, this.ringSwing - dt * 1.6);
      this.bell.rotation.z = Math.sin(this.game.time * 11) * 0.35 * this.ringSwing;
    } else this.bell.rotation.z = 0;

    this.blip.x = m.x; this.blip.z = m.z;
    this.blip.color = fogged ? '#9fc8e8' : this.raining() ? '#ffd25a' : '#ffd25a';
    this.game.frameBlips.push(this.blip);

    if (dist < 4.5 && !this.game.player.vehicle) {
      if (fogged) {
        (this.game as any).interact?.offer({
          id: 'tide-keeper-fog', x: m.x, y: (this.origin.y ?? 0) + 1, z: m.z, r: 4.5, priority: 5, hold: HOLD_T,
          label: `Clear fog bell ${this.idx + 1}/${MARKERS} - hold to work`,
          act: () => this.clearFog(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'tide-keeper-ring', x: m.x, y: (this.origin.y ?? 0) + 1, z: m.z, r: 4.5, priority: 5, hold: HOLD_T,
          label: `Ring tide marker ${this.idx + 1}/${MARKERS} - +${this.raining() ? PAY.petty * 2 : PAY.petty} dollars`,
          act: () => this.ringMarker(),
        });
      }
    }
    this.setHud(`TIDE KEEPER ${this.idx + 1}/${MARKERS} - ${Math.ceil(this.left)}s${fogged ? ` - FOG BELL ${Math.ceil(this.fogLeft)}s - clear it or lose the marker` : ''}${this.raining() ? ' - RAIN: double pay' : ''} - ${Math.round(dist)}m`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.ring.remove(); this.beam.remove(); this.startRing.remove(); this.startRing2.remove();
    this.game.gfx.scene.remove(this.group);
    if (this.bellGeo) this.bellGeo.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.bellGeo) m.geometry.dispose(); });
    delete (this.game as any).tideClockKeeper;
  }
}
