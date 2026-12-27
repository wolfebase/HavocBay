/**
 * S208 — The Cloud Bar. An open-air 20 x 10 m bar gondola hanging under the
 * S3 feed blimp, riding its exact orbit (radius 420, y ~140, 14 m/s, angle
 * starting at 0.6 — duplicated from Blimp.ts, never a second hull). A lift
 * pad on the avenue sidewalk at (-41, 14) ascends the player to the deck;
 * while aboard the player is carried in deck-local coordinates (clamped to
 * the deck) so bar / DJ interactions work mid-flight. Open 19:00-02:00.
 * DO: E at the pad (10 dollars) to ascend; E at the bar for a 12 dollar
 * cocktail (+20 HP, 30 s cooldown); E at the DJ booth for a 5-minute
 * timing-bar shift (8 hits, 3 misses end it) paying 150-300 dollars; E at
 * the lift hatch to descend. Perf: ground kit + gondola are one merged
 * vertex-coloured mesh each, guests one InstancedMesh, one sign texture.
 */
import * as THREE from 'three';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';

const RADIUS = 420, ALT = 140, SPEED = 14; // mirror Blimp.ts orbit
const DECK_DROP = 9.3; // gondola deck top, metres below the blimp origin
const PAD = { x: -41, z: 14 };
const HW = 10, HD = 5; // half deck
const BAR_LOCAL = { x: -7, z: -3.4 };
const DJ_LOCAL = { x: -8, z: 3.2 };
const HATCH_LOCAL = { x: 8.6, z: 3.4 };
const COCKTAIL = 12, LIFT_FARE = 10, DJ_TIME = 300, DJ_HITS = 8, DJ_MAX_MISS = 3;
const WOOD = 0x8a6238, WOOD_D = 0x5a4020, STEEL = 0x8a98a4, STEEL_D = 0x4a545c;
const DECK_A = 0x544231, DECK_B = 0x4a3a30, BRASS = 0xc99a3f, NEON = 0xff3aa8, CYAN = 0x38e0ff, WARM = 0xffd9a0;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(parts: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number, hex: number) {
  parts.push(tint(new THREE.BoxGeometry(w, h, d).translate(x, y, z), hex));
}
function prism(parts: THREE.BufferGeometry[], x: number, y: number, z: number, r: number, h: number, hex: number, seg = 6) {
  parts.push(tint(new THREE.CylinderGeometry(r, r, h, seg).translate(x, y, z), hex));
}
function canvasTex(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'); if (g) draw(g);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
}

interface Guest { x: number; z: number; yaw: number; phase: number; kind: number }
const GUEST_COLS = [0xff4a5a, 0x22a8ff, 0xffd23f, 0x3ee06a, 0xff7a1a, 0xb478ff, 0xf2f0e8, 0x22d8ff, 0xff3aa8, 0x59d8ff];

export class CloudBar implements System {
  private ground = new THREE.Group();
  private gondola = new THREE.Group();
  private angle = 0.6;
  private guests!: THREE.InstancedMesh;
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private guestSpots: Guest[] = [];
  private flame!: THREE.Mesh;
  private flameInner!: THREE.Mesh;
  private signMat!: THREE.MeshStandardMaterial;
  private padSignMat!: THREE.MeshStandardMaterial;
  private aboard = false;
  private djing = false;
  private djLeft = 0; private djHits = 0; private djMisses = 0;
  private djMarker = 0; private djDir = 1; private djZone = 0.5;
  private cocktailUntil = 0;
  private visible = false;
  private lastBody = '';
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pMark: HTMLDivElement;
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();
  private tmp = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).cloudBar = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd9f4;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(28,8,28,.93);border:1px solid #ff3aa8;border-radius:10px;padding:12px 16px;color:#ffe8f6;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,58,168,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ff8ac8;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#38e0ff,#ff3aa8)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:32%;background:rgba(90,255,140,.35);border-left:1px solid #5aff8c;border-right:1px solid #5aff8c;pointer-events:none';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2a1024;border:1px solid #ff3aa8;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.buildGround();
    this.buildGondola();
    this.game.gfx.scene.add(this.ground, this.gondola);
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, aboard: this.aboard, djing: this.djing,
      guests: this.guestSpots.length, angle: +this.angle.toFixed(3),
      x: +this.gondola.position.x.toFixed(1), y: +this.deckY().toFixed(1), z: +this.gondola.position.z.toFixed(1),
      djHits: this.djHits, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 19 || h < 2; }
  private deckY() { return this.gondola.position.y - DECK_DROP; }
  private dz(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  /** World offset -> gondola-local (group rotation.y = -angle, pitch/roll ignored). */
  private toLocal(wx: number, wz: number) {
    const th = -this.angle, dx = wx - this.gondola.position.x, dz = wz - this.gondola.position.z;
    const c = Math.cos(th), s = Math.sin(th);
    return { x: dx * c - dz * s, z: dx * s + dz * c };
  }
  private toWorld(lx: number, lz: number) {
    const th = -this.angle, c = Math.cos(th), s = Math.sin(th);
    return { x: this.gondola.position.x + lx * c + lz * s, z: this.gondola.position.z - lx * s + lz * c };
  }

  private buildGround() {
    const parts: THREE.BufferGeometry[] = [];
    const { x, z } = PAD;
    // Pad: raised disc + ring + 4 posts + lift cage frame + mast up to the sky.
    prism(parts, x, 0.18, z, 3.2, 0.36, DECK_A, 24);
    prism(parts, x, 0.38, z, 3.6, 0.08, BRASS, 24);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      prism(parts, x + Math.cos(a) * 2.6, 0.38, z + Math.sin(a) * 2.6, 0.09, 1.6, STEEL_D);
    }
    box(parts, x - 1.1, 0.38, z - 1.1, 0.15, 2.6, 2.2, STEEL_D);
    box(parts, x + 1.1, 0.38, z - 1.1, 0.15, 2.6, 2.2, STEEL_D);
    box(parts, x, 0.38 + 1.3, z - 1.1, 2.35, 0.15, 2.2, STEEL);
    box(parts, x, 0.38, z - 1.1, 2.2, 1.1, 2.0, WOOD_D);
    box(parts, x - 1.3, 0.38, z - 2.2, 2.8, 0.2, 0.3, BRASS);
    // Sky mast: thin lattice pole so the lift reads as a real sky dock.
    prism(parts, x + 4.2, 0, z, 0.22, 140, STEEL_D, 8);
    for (let i = 0; i < 12; i++) box(parts, x + 4.2, 8 + i * 11, z, 0.6, 0.14, 0.6, BRASS);
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.2 }));
    mesh.name = 'cloudbar-pad'; this.ground.add(mesh);
    const tex = canvasTex(640, 96, (g) => {
      g.fillStyle = '#180a18'; g.fillRect(0, 0, 640, 96);
      g.font = 'bold 44px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff3aa8'; g.shadowBlur = 16; g.fillStyle = '#ffe8f6'; g.fillText('CLOUD BAR · SKY LIFT', 320, 50);
    });
    this.padSignMat = new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 0.7), this.padSignMat);
    sign.position.set(x, 2.6, z - 2.35); sign.name = 'cloudbar-pad-sign'; this.ground.add(sign);
  }

  private buildGondola() {
    const parts: THREE.BufferGeometry[] = [];
    const D = -DECK_DROP;
    // Support struts from hull belly to the deck roof frame.
    for (const sx of [-5, 0, 5]) for (const sz of [-3, 3]) prism(parts, sx, D + 4.2, sz, 0.14, 4.6, STEEL_D, 6);
    // Deck planking (checker) + roof frame.
    for (let i = 0; i < 20; i++) for (let j = 0; j < 10; j++)
      box(parts, -HW + 0.5 + i, D - 0.02, -HD + 0.5 + j, 1, 0.04, 1, (i + j) % 2 ? DECK_A : DECK_B);
    for (const [u, v, w, d] of [[0, -HD, 20, 0.14], [0, HD, 20, 0.14], [-HW, 0, 0.14, 10], [HW, 0, 0.14, 10]] as [number, number, number, number][])
      box(parts, u, D + 1.0, v, w, 0.09, d, BRASS);
    for (const [u, v] of [[-9.6, -4.6], [0, -4.6], [9.6, -4.6], [-9.6, 4.6], [0, 4.6], [9.6, 4.6]] as [number, number][]) {
      prism(parts, u, D + 1.6, v, 0.07, 3.2, STEEL_D);
      parts.push(tint(new THREE.SphereGeometry(0.11, 8, 6).translate(u, D + 3.25, v), WARM));
    }
    for (const v of [-4.6, 0, 4.6]) for (let i = 0; i <= 8; i++) {
      const u = -9.6 + i * 2.4, sag = Math.sin((i / 8) * Math.PI) * 0.4;
      parts.push(tint(new THREE.SphereGeometry(0.09, 8, 6).translate(u, D + 3.05 - sag, v), [WARM, NEON, CYAN][(i + (v > 0 ? 1 : 0)) % 3]));
    }
    // Bar: 4 m teak counter + shelf + stools (local BAR_LOCAL).
    box(parts, BAR_LOCAL.x, D, BAR_LOCAL.z, 4.2, 1.05, 0.7, WOOD);
    box(parts, BAR_LOCAL.x, D + 1.05, BAR_LOCAL.z, 4.5, 0.06, 0.85, WOOD);
    for (let i = 0; i < 8; i++) parts.push(tint(new THREE.SphereGeometry(0.09, 8, 6).translate(BAR_LOCAL.x - 1.9 + i * 0.52, D + 1.2, BAR_LOCAL.z - 0.3), [0x3ee06a, 0x22a8ff, 0xff7a1a, 0xb478ff][i % 4]));
    box(parts, BAR_LOCAL.x, D + 1.9, BAR_LOCAL.z - 0.55, 4.2, 0.05, 0.3, STEEL_D);
    for (let i = 0; i < 3; i++) prism(parts, BAR_LOCAL.x - 1.2 + i * 1.2, D, BAR_LOCAL.z + 1.2, 0.08, 0.55, BRASS, 8);
    // DJ booth.
    box(parts, DJ_LOCAL.x, D, DJ_LOCAL.z, 3.4, 0.35, 1.6, STEEL_D);
    box(parts, DJ_LOCAL.x, D + 0.35, DJ_LOCAL.z, 3.4, 0.06, 1.6, STEEL);
    for (const [u, v] of [[DJ_LOCAL.x - 0.7, DJ_LOCAL.z], [DJ_LOCAL.x + 0.7, DJ_LOCAL.z]] as [number, number][]) {
      box(parts, u, D + 0.41, v, 0.7, 0.12, 0.5, 0x14181e);
      parts.push(tint(new THREE.SphereGeometry(0.1, 8, 6).translate(u, D + 0.55, v), CYAN));
    }
    box(parts, DJ_LOCAL.x, D + 1.0, DJ_LOCAL.z + 0.95, 3.4, 0.7, 0.08, 0x14181e);
    // Fire-pit ring.
    for (let i = 0; i < 10; i++) { const a = (i / 10) * Math.PI * 2; prism(parts, 6.5 + Math.cos(a) * 0.85, D, Math.sin(a) * 0.85, 0.11, 0.4, 0x6a655c, 6); }
    box(parts, 6.5, D, 0, 1.0, 0.22, 1.0, 0x2a2a2e);
    // 6 tables + stools.
    const tables: [number, number][] = [[-4, 0.6], [-1.5, 2.4], [1, -1.4], [3, 2.2], [5.2, -2.6], [8.4, -1.8]];
    for (const [u, v] of tables) {
      box(parts, u, D, v, 1.2, 0.75, 1.2, WOOD);
      box(parts, u, D + 0.75, v, 1.35, 0.05, 1.35, 0xf2e8d8);
      parts.push(tint(new THREE.SphereGeometry(0.12, 8, 6).translate(u, D + 0.86, v), 0xff9ad0));
      for (const s of [-1, 1]) prism(parts, u + s * 1.05, D, v, 0.08, 0.5, BRASS, 8);
    }
    // Lift hatch marker (descend point).
    box(parts, HATCH_LOCAL.x, D + 0.02, HATCH_LOCAL.z, 1.6, 0.05, 1.6, CYAN);
    prism(parts, HATCH_LOCAL.x, D + 1.2, HATCH_LOCAL.z - 0.8, 0.08, 2.4, BRASS, 6);
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.2 }));
    mesh.name = 'cloudbar-deck'; mesh.frustumCulled = false; this.gondola.add(mesh);
    this.flame = new THREE.Mesh(new THREE.ConeGeometry(0.42, 1.15, 10), mats.std({ color: 0xff7a1a, emissive: 0xff5a00, emissiveIntensity: 2.2, roughness: 0.4 }));
    this.flame.position.set(6.5, D + 0.8, 0); this.flame.name = 'cloudbar-flame'; this.gondola.add(this.flame);
    this.flameInner = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.7, 8), mats.basic({ color: 0xffe9a0 }));
    this.flameInner.position.set(6.5, D + 0.62, 0); this.flameInner.name = 'cloudbar-flame-inner'; this.gondola.add(this.flameInner);
    const tex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#180a18'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff3aa8'; g.shadowBlur = 16; g.fillStyle = '#ffe8f6'; g.fillText('CLOUD BAR · 140 M UP', 360, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.34), this.signMat);
    sign.position.set(0, D + 2.6, -HD - 0.3); sign.name = 'cloudbar-sign'; this.gondola.add(sign);
    // Guests (bartender, DJ, 6 seated, 2 dancers) in deck-local coords.
    const spots: [number, number, number, number][] = [
      [BAR_LOCAL.x, BAR_LOCAL.z - 0.8, 0, 0], [DJ_LOCAL.x, DJ_LOCAL.z + 0.55, Math.PI, 3],
      // seated: the feet are 0.27 m in front of the middle of the stool
      [BAR_LOCAL.x - 1.2, BAR_LOCAL.z + 0.93, Math.PI, 1], [-3.22, 0.6, -Math.PI / 2, 1], [-0.72, 2.4, -Math.PI / 2, 1],
      [1.78, -1.4, -Math.PI / 2, 1], [3.78, 2.2, -Math.PI / 2, 1], [9.18, -1.8, -Math.PI / 2, 1],
      [5.4, -1.2, -0.6, 2], [7.6, 1.6, 0.6, 2],
    ];
    for (const [x, z, yaw, kind] of spots) this.guestSpots.push({ x, z, yaw, phase: this.guestSpots.length * 1.37, kind });
    const body = new THREE.CylinderGeometry(0.22, 0.3, 1.35, 8);
    const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 0.9, 0);
    const gm = mergeGeometries([tint(body, 0xffffff), tint(head, 0xf0c8a0)], true)!;
    this.guests = new THREE.InstancedMesh(gm, mats.std({ vertexColors: true, roughness: 0.75 }), spots.length);
    this.guests.name = 'cloudbar-guests'; this.guests.frustumCulled = false;
    spots.forEach((_, i) => this.guests.setColorAt(i, this.col.setHex(GUEST_COLS[i % GUEST_COLS.length])));
    if (this.guests.instanceColor) this.guests.instanceColor.needsUpdate = true;
    this.gondola.add(this.guests);
    this.folk = dressPeople(this.guests, 'casual', { trial: true, owner: this.guests, still: () => true, act: (i) => (['work', 'sitTalk', 'dance', 'dance', 'talk'] as const)[this.guestSpots[i].kind], look: () => ({ bag: null }) });
    this.gondola.name = 'cloudbar-gondola';
    this.gondola.visible = false;
  }

  private ascend() {
    if (this.game.player.cash < LIFT_FARE) { this.game.bus.emit('toast', { big: 'CLOUD BAR', small: `The sky lift is ${LIFT_FARE} dollars` }); return; }
    this.game.bus.emit('cash', { amount: -LIFT_FARE, reason: 'cloud bar lift' });
    this.aboard = true;
    this.game.bus.emit('toast', { big: 'SKY LIFT UP', small: 'Ascending 140 m — welcome to the Cloud Bar' });
    this.game.shake = Math.max(this.game.shake, 0.02);
  }
  private descend(auto = false) {
    this.aboard = false;
    this.game.player.teleport(this.tmp.set(PAD.x, 0.2, PAD.z + 1.5));
    this.game.bus.emit('toast', { big: auto ? 'LIFT RETURNED' : 'SKY LIFT DOWN', small: auto ? 'The Cloud Bar is closed (19:00-02:00)' : 'Back on the avenue below' });
  }
  private endDj(pay: boolean) {
    this.djing = false; this.panel.style.display = 'none';
    if (pay && this.djHits >= DJ_HITS) {
      const amount = Math.min(300, 180 + Math.ceil(this.djLeft));
      this.game.bus.emit('cash', { amount, reason: 'cloud bar DJ shift' });
      this.game.bus.emit('toast', { big: 'DJ SHIFT DONE', small: `${this.djHits} hits — the deck stays moving: +${amount} dollars` });
    } else if (pay) this.game.bus.emit('toast', { big: 'DJ SHIFT OVER', small: `${this.djHits}/${DJ_HITS} hits — no pay` });
    else this.game.bus.emit('toast', { big: 'DJ SHIFT ENDED', small: 'The floor empties — no pay' });
  }
  private updateDj(dt: number) {
    this.djLeft -= dt;
    if (this.djLeft <= 0) { this.endDj(true); return; }
    this.djMarker += this.djDir * dt * 0.85;
    if (this.djMarker > 1) { this.djMarker = 1; this.djDir = -1; }
    if (this.djMarker < 0) { this.djMarker = 0; this.djDir = 1; }
    if (this.game.input.pressed('KeyE')) {
      if (Math.abs(this.djMarker - this.djZone) <= 0.16) {
        this.djHits++;
        this.game.bus.emit('toast', { big: `BEAT HIT ${this.djHits}/${DJ_HITS}`, small: this.djHits >= DJ_HITS ? 'Set complete!' : 'Keep the floor moving' });
        this.djZone = 0.25 + Math.random() * 0.5;
        if (this.djHits >= DJ_HITS) { this.endDj(true); return; }
      } else {
        this.djMisses++;
        this.game.bus.emit('toast', { big: `MISS (${this.djMisses}/${DJ_MAX_MISS})`, small: 'Press E inside the green zone' });
        if (this.djMisses >= DJ_MAX_MISS) { this.endDj(false); return; }
      }
    }
    this.pFill.style.width = `${(this.djMarker * 100).toFixed(1)}%`;
    this.pMark.style.left = `${((this.djZone - 0.16) * 100).toFixed(1)}%`;
    const body = `HITS ${this.djHits}/${DJ_HITS} · MISSES ${this.djMisses}/${DJ_MAX_MISS} · ${Math.ceil(this.djLeft)} s left — press E in the green`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, t = g.time;
    this.angle += (SPEED * dt) / RADIUS;
    this.gondola.position.set(Math.cos(this.angle) * RADIUS, ALT + Math.sin(t * 0.11) * 2.5, Math.sin(this.angle) * RADIUS);
    this.gondola.rotation.set(Math.sin(t * 0.07) * 0.012, -this.angle, 0.085);
    const dist = Math.hypot(p.x - this.gondola.position.x, p.z - this.gondola.position.z);
    this.visible = dist < 600 || this.aboard;
    this.gondola.visible = this.visible;
    this.signMat.emissiveIntensity = 1.2 + g.gfx.night * 0.5;
    this.padSignMat.emissiveIntensity = 1.2 + g.gfx.night * 0.5;
    if (this.open() && this.dz(PAD.x, PAD.z) < 150) g.frameBlips.push({ x: PAD.x, z: PAD.z, color: '#ff3aa8' });
    // Guests + flame only when the deck is actually in range.
    if (this.visible && this.open()) {
      for (let i = 0; i < this.guestSpots.length; i++) {
        const s = this.guestSpots[i];
        this.dummy.position.set(s.x, -DECK_DROP + (s.kind === 2 ? Math.abs(Math.sin(t * 3.2 + s.phase)) * 0.12 : s.kind === 3 ? 0.41 : 0), s.z);
        this.dummy.rotation.set(0, s.yaw + (s.kind === 2 ? Math.sin(t * 1.8 + s.phase) * 0.35 : Math.sin(t * 0.6 + s.phase) * 0.1), 0);
        this.dummy.scale.setScalar(1);
        this.dummy.updateMatrix();
        this.guests.setMatrixAt(i, this.dummy.matrix);
      }
      this.guests.instanceMatrix.needsUpdate = true;
    }
    this.guests.visible = this.open();
    const f = 1 + Math.sin(t * 9) * 0.12;
    this.flame.scale.set(f, 1 + Math.sin(t * 11) * 0.14, f);
    this.flameInner.scale.set(1 / f, 1 + Math.sin(t * 13) * 0.1, 1 / f);

    if (this.djing) {
      if (!this.aboard || !this.open()) { this.endDj(false); this.hint.style.opacity = '0'; return; }
      this.updateDj(dt);
      this.hint.style.opacity = '0';
    }
    if (g.player.vehicle) { this.hint.style.opacity = '0'; return; }
    // Aboard: pin the player to the deck (local clamp) so they walk the bar.
    if (this.aboard) {
      if (!this.open()) { this.descend(true); this.hint.style.opacity = '0'; return; }
      const l = this.toLocal(p.x, p.z);
      const cx = Math.max(-HW + 0.6, Math.min(HW - 0.6, l.x));
      const cz = Math.max(-HD + 0.6, Math.min(HD - 0.6, l.z));
      const w = this.toWorld(cx, cz);
      g.player.teleport(this.tmp.set(w.x, this.deckY() + 0.1, w.z));
      if (Math.hypot(cx - HATCH_LOCAL.x, cz - HATCH_LOCAL.z) < 2.0) {
        this.hint.textContent = 'E — Sky lift down to the avenue';
        this.hint.style.opacity = '1';
        if (g.input.pressed('KeyE')) this.descend();
        return;
      }
      if (Math.hypot(cx - BAR_LOCAL.x, cz - BAR_LOCAL.z) < 2.6) {
        this.hint.textContent = g.time < this.cocktailUntil ? 'COCKTAIL — ON COOLDOWN' : `E — Cocktail · ${COCKTAIL} dollars · +20 HP`;
        this.hint.style.opacity = '1';
        if (g.input.pressed('KeyE') && g.time >= this.cocktailUntil) {
          if (g.player.cash < COCKTAIL) g.bus.emit('toast', { big: 'CLOUD BAR', small: `A cocktail is ${COCKTAIL} dollars` });
          else {
            g.bus.emit('cash', { amount: -COCKTAIL, reason: 'cloud bar cocktail' });
            g.player.health = Math.min((g.player as any).maxHealth ?? 100, g.player.health + 20);
            this.cocktailUntil = g.time + 30;
            g.bus.emit('toast', { big: 'COCKTAIL SERVED', small: '+20 HP — 140 m above the city' });
          }
        }
        return;
      }
      if (Math.hypot(cx - DJ_LOCAL.x, cz - DJ_LOCAL.z) < 2.6) {
        this.hint.textContent = 'E — DJ shift (5 min, 8 beats, 150-300 dollars)';
        this.hint.style.opacity = '1';
        if (g.input.pressed('KeyE')) {
          this.djing = true; this.djLeft = DJ_TIME; this.djHits = 0; this.djMisses = 0; this.djMarker = 0; this.djDir = 1; this.djZone = 0.5;
          this.pTitle.textContent = 'DJ SHIFT — CLOUD BAR';
          this.panel.style.display = 'block';
          g.bus.emit('toast', { big: 'DJ SHIFT STARTED', small: 'Hit E in the green zone 8 times — 3 misses ends it' });
        }
        return;
      }
      this.hint.style.opacity = '0';
      return;
    }
    // Ground lift pad (only when standing on the street, not mid-air).
    if (p.y < 5 && this.dz(PAD.x, PAD.z) < 2.8) {
      this.hint.textContent = this.open() ? `E — Sky lift up to the Cloud Bar · ${LIFT_FARE} dollars` : 'CLOUD BAR — LIFT CLOSED (19:00-02:00)';
      this.hint.style.opacity = '1';
      if (g.input.pressed('KeyE') && this.open()) this.ascend();
      return;
    }
    this.hint.style.opacity = '0';
  }
}
