import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// Neon Strip dance flashmob: the thump is the floor. The bass drum hits every
// half second (120 bpm) and the crew only dances on the thump - between thumps
// they freeze. Join by tapping the offer on a thump: 6 on-thump joins pay
// PAY.job, an off-thump tap costs 10 s. Auto-starts every 6 real minutes,
// 14:00-21:00, for 60-90 s. Pavement at -260, 316; lanes stay free.
const CX = -260, CZ = 316;
const NEAR = 300;
const BEAT = 0.5, THUMP_WINDOW = 0.22, NEED = 6, MISS_COST = 10, COOLDOWN = 0.8;
const AUTO_EVERY = 360, OPEN_H = 14, CLOSE_H = 21;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  if (g.index) { const n = g.toNonIndexed(); g.dispose(); if (n.hasAttribute('uv')) n.deleteAttribute('uv'); return n; }
  if (g.hasAttribute('uv')) g.deleteAttribute('uv');
  return g;
}

export class NeonStripDanceFlashmob implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private dancers: CharacterModel[] = [];
  private drummer: CharacterModel | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private pulseMat: THREE.MeshStandardMaterial | null = null;
  private ring: InstHandle | null = null;
  private ringThump = false;
  private hits = 0;
  private timeLeft = 0;
  private dur = 75;
  private startAt = 0;
  private lastStart = -AUTO_EVERY; // first eligible window starts promptly
  private cooldown = 0;
  private checkAcc = 0;
  private onThump = false;
  private pulse = 0;
  private acc = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff2d95', size: 9 };

  constructor(private game: Game) {
    (game as any).neonStripDanceFlashmob = this;
    this.group.name = 'neon-strip-dance-flashmob';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX - 2, y: 0.06, z: CZ + 1, scale: 4, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'neonstripdanceflashmob', name: 'FLASHMOB', glyph: 'D', bg: '#ff2d95',
        rows: () => [{ t: 'Dance Flashmob', s: this.active ? `${this.hits}/${NEED} on the thump - ${Math.ceil(this.timeLeft)}s left` : `6 thump joins pay ${PAY.job}`, act: () => this.start() }],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    // One merged drum + speaker stack: bass drum, two cabs, pink/cyan trim,
    // warm-white cones - one material (vertex colours), one draw call.
    const parts: THREE.BufferGeometry[] = [];
    const box = (hex: number, w: number, h: number, d: number, x: number, y: number, z: number) => {
      parts.push(tint(flat(new THREE.BoxGeometry(w, h, d)), hex).translate(x, y, z));
    };
    const drumX = CX - 9, drumZ = CZ - 2;
    box(0x2a2438, 1.6, 1.1, 0.5, drumX, 0.55, drumZ); // bass drum shell
    box(0xffe6b8, 1.45, 0.95, 0.06, drumX, 0.55, drumZ + 0.28); // drum head facing the crew
    box(0xff2d95, 1.7, 0.1, 0.56, drumX, 1.12, drumZ);
    box(0x35e0ff, 1.7, 0.1, 0.56, drumX, 0.04, drumZ);
    box(0x141821, 1.1, 1.6, 1.0, CX - 11.2, 0.8, CZ - 2.6); // low cab
    box(0x141821, 0.9, 1.2, 0.9, CX - 11.2, 2.2, CZ - 2.6); // top cab
    box(0xffe6b8, 0.8, 0.8, 0.06, CX - 11.2, 0.8, CZ - 2.05); // cone
    box(0xffe6b8, 0.6, 0.6, 0.06, CX - 11.2, 2.2, CZ - 2.05);
    box(0xff2d95, 0.14, 1.6, 1.04, CX - 10.62, 0.8, CZ - 2.6);
    box(0x35e0ff, 0.14, 1.2, 0.94, CX - 10.62, 2.2, CZ - 2.6);
    box(0x141821, 1.0, 1.3, 0.9, CX - 6.8, 0.65, CZ - 2.6); // second cab
    box(0xffe6b8, 0.7, 0.7, 0.06, CX - 6.8, 0.65, CZ - 2.1);
    box(0x35e0ff, 1.04, 0.08, 0.94, CX - 6.8, 1.32, CZ - 2.6);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.3 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    // Pulsing thump strip over the drum head: the only animated material.
    this.pulseMat = mats.unique({ color: 0x111111, emissive: 0xff2d95, emissiveIntensity: 0.15, roughness: 0.4 });
    const stripGeo = new THREE.BoxGeometry(1.5, 0.22, 0.08);
    this.geos.push(stripGeo);
    const strip = new THREE.Mesh(stripGeo, this.pulseMat);
    strip.position.set(drumX, 0.55, drumZ + 0.34); strip.castShadow = false;
    this.group.add(strip);
    // Dressing: at most 4 PropKit props - neon, lamp, stall.
    props.add(this.group, 'neon', { x: CX - 2, y: 4.2, z: CZ - 4.5, text: 'DANCE', color: 0xff2d95 });
    props.add(this.group, 'lamp', { x: CX + 25, z: CZ - 3.5 });
    props.add(this.group, 'stall', { x: CX + 25.5, z: CZ - 4, rotY: -0.25, text: 'BEAT DROP', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX - 13, z: CZ + 3.5 });
    // Six dancers in a loose arc facing the street (+z), one drummer at the kit.
    const spots: [number, number][] = [[-4, 0], [-2, 2], [0, 0], [2, 2], [4, 0], [1, -1.5]];
    spots.forEach(([ox, oz], i) => {
      try {
        const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
        m.applyLook(randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.13));
        m.object.position.set(CX + ox, 0, CZ + oz);
        m.object.rotation.y = 0.3 * (i - 2.5);
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.dancers.push(m);
        this.group.add(m.object);
      } catch { /* model optional */ }
    });
    try {
      this.drummer = new CharacterModel(MODELS.man);
      this.drummer.applyLook(randomLook('gang', false, () => 0.65));
      this.drummer.object.position.set(drumX - 1.4, 0, drumZ);
      this.drummer.object.rotation.y = Math.PI / 2;
      this.drummer.whenReady.then(() => this.drummer?.play('idle', 0)).catch(() => {});
      this.group.add(this.drummer.object);
    } catch { this.drummer = null; }
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.hits = 0;
    this.dur = 60 + Math.floor(Math.random() * 31);
    this.timeLeft = this.dur;
    this.startAt = this.game.time;
    this.lastStart = this.game.time;
    this.cooldown = 0;
    this.checkAcc = 0;
    this.onThump = false;
    this.game.hud.toast('DANCE FLASHMOB', `Join on the thump - ${NEED} joins pay ${PAY.job} dollars`);
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-strip-dance-flashmob', text: 'Dance flashmob' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.onThump = false;
    this.pulse = 0;
    if (this.pulseMat) this.pulseMat.emissiveIntensity = 0.15;
    for (const d of this.dancers) { try { d.dance(0); } catch { /* not ready */ } }
    if (this.drummer) { try { this.drummer.play('idle', 0.2); } catch { /* not ready */ } }
    this.setHud('');
  }

  busy() { return this.active; }

  private join() {
    if (!this.active || this.disposed || this.cooldown > 0) return;
    this.cooldown = COOLDOWN;
    if (this.onThump) {
      this.hits++;
      this.pulse = 1;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1.5, CZ) });
      if (this.hits >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'dance flashmob' });
        this.game.hud.toast('FLASHMOB BANKED', `+${PAY.job} dollars - you danced on the thump`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'neon-strip-dance-flashmob' });
        this.stop();
        return;
      }
      this.game.hud.toast('ON THE THUMP', `${this.hits}/${NEED} - keep tapping the beat`);
    } else {
      this.timeLeft -= MISS_COST;
      this.game.hud.toast('OFF THE THUMP', `Too early - ${MISS_COST} s gone`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const nearSpot = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64;
    // Auto-start: once per 6 real minutes, only 14:00-21:00.
    if (!this.active) {
      this.acc += d;
      if (this.acc >= 1) {
        this.acc = 0;
        const h = this.game.gfx.timeOfDay;
        if (h >= OPEN_H && h < CLOSE_H && this.game.time - this.lastStart >= AUTO_EVERY) this.start();
      }
    }
    if (!this.active) {
      for (const m of this.dancers) { try { m.update(d); } catch { /* not ready */ } }
      if (this.drummer) { try { this.drummer.update(d); } catch { /* not ready */ } }
      if (nearSpot) {
        (this.game as any).interact?.offer({
          id: 'neon-strip-dance-flashmob-start', x: CX, y: 1, z: CZ, r: 6, priority: 5,
          label: `Join the flashmob - ${NEED} thump joins pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.game.frameBlips.push(this.blip);
        this.setHud('Flashmob on the thump - tap to start');
      } else this.setHud('');
      return;
    }
    // Live: thump check at 10 Hz only - beat phase, ring colour, drum sound,
    // and the crew dances only inside the thump window.
    this.timeLeft -= d;
    this.cooldown = Math.max(0, this.cooldown - d);
    if (this.timeLeft <= 0) { this.game.bus.emit('mission', { kind: 'fail', id: 'neon-strip-dance-flashmob' }); this.stop(); return; }
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      const phase = (this.game.time - this.startAt) % BEAT;
      const thump = phase < THUMP_WINDOW;
      if (thump !== this.onThump) {
        this.onThump = thump;
        if (thump && this.ring) this.ring.setColor(0xff2d95);
        if (!thump && this.ring) this.ring.setColor(0x35e0ff);
        if (thump) {
          this.pulse = 1;
          (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX - 9, 1, CZ - 2) });
          for (let i = 0; i < this.dancers.length; i++) { try { this.dancers[i].dance(2 + (i % 3), 120); } catch { /* not ready */ } }
          if (this.drummer) { try { this.drummer.dance(4, 120); } catch { /* not ready */ } }
        } else {
          for (const m of this.dancers) { try { m.dance(0); } catch { /* not ready */ } }
          if (this.drummer) { try { this.drummer.dance(0); } catch { /* not ready */ } }
        }
      }
    }
    this.pulse = Math.max(0, this.pulse - d * 4);
    if (this.pulseMat) this.pulseMat.emissiveIntensity = 0.15 + this.pulse * 3.5;
    for (const m of this.dancers) { try { m.update(d); } catch { /* not ready */ } }
    if (this.drummer) { try { this.drummer.update(d); } catch { /* not ready */ } }
    if (nearSpot) {
      (this.game as any).interact?.offer({
        id: 'neon-strip-dance-flashmob-join', x: CX, y: 1, z: CZ, r: 6, priority: 6,
        label: this.onThump ? `JOIN NOW - THUMP! ${this.hits}/${NEED}` : `Join on the thump... ${this.hits}/${NEED}`,
        act: () => this.join(),
      });
      this.game.frameBlips.push(this.blip);
    }
    this.setHud(`${this.onThump ? 'THUMP - JOIN NOW!' : 'WAIT FOR THE THUMP'} ${this.hits}/${NEED} - ${Math.ceil(this.timeLeft)}s left`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, hits: this.hits, timeLeft: Math.ceil(this.timeLeft), onThump: this.onThump, dancers: this.dancers.length };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    if (this.pulseMat) this.pulseMat.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).neonStripDanceFlashmob;
  }
}
