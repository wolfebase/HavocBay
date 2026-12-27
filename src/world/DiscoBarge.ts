/**
 * S378 - The Disco Barge: a 24 m disco barge moored off the east beach at
 * (384, 706), sailing a slow ping-pong loop to the harbour roads (466, 706) and back
 * on gentle swell. On board: a checker dance floor under a disco ball with
 * 4 sweeping light beams (one InstancedMesh), a DJ booth, a bar with 6
 * stools and a photo wall; 1 DJ, 2 bartenders and 20 dancers in a wave
 * loop, string lights and a neon sign glowing at night.
 * DO: E at the gangway for a 10 dollar boarding pass (18:00-02:00) and ride;
 * E at the DJ booth for a 5-minute timing-bar shift (8 hits in the green,
 * 3 misses end it, 150-300 dollars); E at the bar for an 8 dollar cocktail
 * (+20 HP, 30 s cooldown). Hull + deck kit one merged mesh, dancers one
 * InstancedMesh, beams one InstancedMesh. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const ROUTE: [number, number][] = [[384, 706], [425, 702], [466, 706]]; // the harbour roads, south of the flower barges; clear of the carnival deck
const SPEED = 5, DWELL = 22, FARE = 10, COCKTAIL = 8;
const DECK_Y = 1.3;
const DJ_TIME = 300, DJ_HITS = 8, DJ_MAX_MISS = 3;
const _m = new THREE.Matrix4(); const _q = new THREE.Quaternion(); const _e = new THREE.Euler();
const _v = new THREE.Vector3(); const _s = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();
const dummy = new THREE.Object3D();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count; const a = new Float32Array(n * 3); _c.setHex(hex);
  for (let i = 0; i < n; i++) a.set([_c.r, _c.g, _c.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) =>
  tint(new THREE.BoxGeometry(w, h, d).translate(x, y, z), hex);
function canvasTex(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'); if (g) draw(g);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
}
interface Person { lx: number; lz: number; yaw: number; phase: number; kind: number; } // 0 staff, 1 dancer

export class DiscoBarge implements System {
  private group = new THREE.Group();
  private dancers!: THREE.InstancedMesh;
  private beams!: THREE.InstancedMesh;
  private ball!: THREE.Mesh;
  private signMat!: THREE.MeshStandardMaterial;
  private lamp!: THREE.PointLight;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pMark: HTMLDivElement;
  private people: Person[] = [];
  private x = ROUTE[0][0]; private z = ROUTE[0][1]; private yaw = 0;
  private seg = 0; private dir: 1 | -1 = 1; private state: 'dwell' | 'sail' = 'dwell';
  private dwellT = 10; private dockDir = new THREE.Vector3(0, 0, 1);
  private aboard = false; private departed = false;
  private visible = false; private lastBody = '';
  private djing = false; private djLeft = 0; private djHits = 0; private djMisses = 0;
  private djMarker = 0; private djDir = 1; private djZone = 0.5;
  private cocktailUntil = 0;

  constructor(private game: Game) {
    (game as any).discoBarge = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9f4;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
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
    this.buildKit(); this.buildDancers(); this.buildBeams();
    this.lamp = new THREE.PointLight(0xff6ad5, 0, 40, 1.6);
    this.lamp.position.set(0, 4.6, 0); this.lamp.name = 'disco-barge-lamp';
    this.group.add(this.lamp);
    this.group.name = 'disco-barge';
    this.game.gfx.scene.add(this.group);
  }

  debug() {
    return {
      active: this.isOpen(), visible: this.visible, dancers: this.people.length, djing: this.djing,
      aboard: this.aboard, sailing: this.state === 'sail', x: +this.x.toFixed(1), z: +this.z.toFixed(1),
      seg: this.seg, state: this.state, djHits: this.djHits, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= 18 || h < 2; }
  private waterY(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (y !== null && Number.isFinite(y)) return y; } catch {}
    return -0.6;
  }
  private localToWorld(lx: number, lz: number, out: THREE.Vector3): THREE.Vector3 {
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    return out.set(this.x + s * lz + c * lx, this.group.position.y + DECK_Y, this.z + c * lz - s * lx);
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    // hull + bow wedge + checker dance-floor deck
    parts.push(box(10, 2.2, 22, 0, 0.2, -1, 0x14304a));
    parts.push(tint(new THREE.ConeGeometry(5, 4.5, 4).rotateY(Math.PI / 4).rotateX(Math.PI / 2).scale(1.15, 1, 1).translate(0, 0.2, 12.2), 0x14304a));
    parts.push(box(10.2, 0.3, 24, 0, DECK_Y - 0.15, 0, 0x1c1420));
    const A = 0x8a2be2, B = 0x1a8aaa;
    for (let i = 0; i < 10; i++) for (let j = 0; j < 24; j++)
      parts.push(box(1, 0.05, 1, -4.5 + i, DECK_Y + 0.03, -11.5 + j, (i + j) % 2 ? A : B));
    // aft DJ canopy on 4 posts + disco-ball pole
    parts.push(box(10.2, 0.2, 8, 0, DECK_Y + 3.4, -7, 0x141020));
    for (const [px, pz] of [[-4.8, -10.8], [4.8, -10.8], [-4.8, -3.2], [4.8, -3.2]] as [number, number][])
      parts.push(box(0.16, 3.4, 0.16, px, DECK_Y + 1.7, pz, 0xc9a227));
    parts.push(tint(new THREE.CylinderGeometry(0.07, 0.07, 3.4, 8).translate(0, DECK_Y + 1.7, 0), 0xc9a227));
    parts.push(tint(new THREE.CylinderGeometry(0.07, 0.07, 3.4, 8).translate(0, DECK_Y + 1.7, -7), 0xc9a227));
    // DJ booth + speaker stacks
    parts.push(box(4.4, 0.5, 1.8, 0, DECK_Y + 0.25, -9.6, 0x101018));
    parts.push(box(4.6, 0.06, 2.0, 0, DECK_Y + 0.53, -9.6, 0x2a3a5a));
    for (const sx of [-5.6, 5.6]) {
      parts.push(box(1.1, 2.6, 1.1, sx, DECK_Y + 1.3, -9.6, 0x14181e));
      parts.push(tint(new THREE.CylinderGeometry(0.42, 0.42, 0.12, 16).rotateX(Math.PI / 2).translate(sx, DECK_Y + 2.2, -8.95), 0x22d8ff));
      parts.push(tint(new THREE.CylinderGeometry(0.3, 0.3, 0.12, 16).rotateX(Math.PI / 2).translate(sx, DECK_Y + 1.5, -8.95), 0xff3aa8));
    }
    // bar along the starboard side + 6 stools + bottles
    parts.push(box(1.1, 1.05, 9, 4.3, DECK_Y + 0.52, 2, 0x8a5a2a));
    parts.push(box(1.3, 0.06, 9.4, 4.3, DECK_Y + 1.08, 2, 0xc9a227));
    for (let i = 0; i < 6; i++) {
      parts.push(box(0.45, 0.55, 0.45, 3.3, DECK_Y + 0.27, -1.5 + i * 1.4, 0xff3aa8));
      parts.push(tint(new THREE.SphereGeometry(0.09, 8, 6).translate(4.3, DECK_Y + 1.25, -1.5 + i * 1.4), [0x3ee06a, 0x22a8ff, 0xff7a1a, 0xb478ff, 0xffd23f, 0x59d8ff][i]));
    }
    // photo wall + wheelhouse + gangway plank + string lights
    for (let i = 0; i < 5; i++) parts.push(box(1.3, 1.1, 0.1, -4.6, DECK_Y + 1.9, -3 + i * 1.7, [0xffd23f, 0x22a8ff, 0xff3aa8, 0x3ee06a, 0xff7a1a][i]));
    parts.push(box(5, 2.2, 3.2, 0, DECK_Y + 1.1, 11.4, 0xe8e2d4));
    parts.push(box(5.15, 0.7, 3.35, 0, DECK_Y + 1.6, 11.4, 0x1c2a3a));
    parts.push(box(2.2, 0.18, 1.1, -5.6, 0.5, 0, 0x6a4630));
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      parts.push(tint(new THREE.SphereGeometry(0.09, 8, 6).translate(Math.cos(a) * 5.1, DECK_Y + 2.6, Math.sin(a) * 5.1), [0xffd9a0, 0xff3aa8, 0x38e0ff][i % 3]));
    }
    const mesh = new THREE.Mesh(mergeGeometries(parts)!, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.15 }));
    mesh.name = 'disco-barge-kit'; mesh.frustumCulled = false; mesh.castShadow = true;
    this.group.add(mesh);
    this.ball = new THREE.Mesh(new THREE.IcosahedronGeometry(0.55, 1),
      mats.std({ color: 0xdfe8ff, metalness: 0.95, roughness: 0.15, emissive: 0x8899ff, emissiveIntensity: 0.35 }));
    this.ball.position.set(0, DECK_Y + 3.15, -7); this.ball.name = 'disco-barge-ball';
    this.group.add(this.ball);
    const tex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#180a18'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff3aa8'; g.shadowBlur = 16; g.fillStyle = '#ffe8f6'; g.fillText('DISCO BARGE · DANCE ALL NIGHT', 360, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(9, 1.1), this.signMat);
    sign.position.set(0, DECK_Y + 2.2, 13.05); sign.name = 'disco-barge-sign';
    this.group.add(sign);
    // people: DJ, 2 bartenders, 20 dancers on the floor
    this.people.push({ lx: 0, lz: -8.6, yaw: 0, phase: 0, kind: 0 });
    this.people.push({ lx: 3.9, lz: 0, yaw: -Math.PI / 2, phase: 1.3, kind: 0 });
    this.people.push({ lx: 3.9, lz: 4, yaw: -Math.PI / 2, phase: 2.6, kind: 0 });
    const cols: [number, number, number][] = [];
    for (let r = 0; r < 5; r++) for (let cI = 0; cI < 4; cI++) cols.push([-3 + cI * 2, -1.5 + r * 1.7, (r * 4 + cI) % 2 ? 0.3 : -0.3]);
    for (const [lx, lz, yaw] of cols) this.people.push({ lx, lz, yaw, phase: this.people.length * 1.37, kind: 1 });
  }

  private buildDancers() {
    const body = tint(new THREE.CylinderGeometry(0.24, 0.3, 1.25, 8).translate(0, 0.85, 0), 0xffffff);
    const head = tint(new THREE.SphereGeometry(0.21, 10, 8).translate(0, 1.68, 0), 0xe8b58a);
    const geo = mergeGeometries([body, head])!;
    this.dancers = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }), this.people.length);
    this.dancers.name = 'disco-barge-dancers'; this.dancers.frustumCulled = false;
    const coats = [0xff4a5a, 0x22a8ff, 0xffd23f, 0x3ee06a, 0xff7a1a, 0xb478ff, 0xf2f0e8, 0xff3aa8];
    this.people.forEach((_, i) => this.dancers.setColorAt(i, _c.setHex(coats[i % coats.length])));
    if (this.dancers.instanceColor) this.dancers.instanceColor.needsUpdate = true;
    this.group.add(this.dancers);
  }

  private buildBeams() {
    const geo = new THREE.ConeGeometry(1.7, 14, 12, 1, true).translate(0, -7, 0);
    const mat = mats.basic({ color: 0xff9ad0, transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
    this.beams = new THREE.InstancedMesh(geo, mat, 4);
    this.beams.name = 'disco-barge-beams'; this.beams.frustumCulled = false;
    this.group.add(this.beams);
  }

  private pose(t: number) {
    const y = this.waterY(this.x, this.z) + Math.sin(t * 0.85) * 0.14;
    this.group.position.set(this.x, y, this.z);
    this.group.rotation.set(Math.sin(t * 0.62) * 0.02, this.yaw, Math.sin(t * 0.74 + 1.3) * 0.03);
    this.ball.rotation.y = t * 0.9; this.ball.rotation.x = t * 0.4;
    this.signMat.emissiveIntensity = 1.2 + this.game.gfx.night * 0.6;
    this.lamp.intensity = this.game.gfx.night * 300;
    if (this.aboard) {
      const p = this.localToWorld(0, 0, _v);
      this.game.player.teleport(new THREE.Vector3(p.x, p.y + 1.7, p.z));
      this.game.player.facing = this.yaw;
    }
  }

  private updatePeople(t: number) {
    const open = this.isOpen();
    this.dancers.visible = open;
    if (!open) return;
    for (let i = 0; i < this.people.length; i++) {
      const p = this.people[i];
      const dance = p.kind === 1;
      const bob = dance ? Math.abs(Math.sin(t * 3.2 + p.phase)) * 0.16 : Math.sin(t * 1.2 + p.phase) * 0.02;
      _e.set(dance ? Math.sin(t * 1.9 + p.phase) * 0.14 : 0, p.yaw + (dance ? Math.sin(t * 1.7 + p.phase) * 0.45 : 0), dance ? Math.sin(t * 2.3 + p.phase * 2) * 0.12 : 0);
      _q.setFromEuler(_e);
      _m.compose(_v.set(p.lx, DECK_Y + bob, p.lz), _q, _s);
      this.dancers.setMatrixAt(i, _m);
    }
    this.dancers.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < 4; i++) {
      const yaw = Math.sin(t * 0.7 + i * 1.57) * 1.1;
      const tilt = 0.45 + Math.abs(Math.sin(t * 0.9 + i * 2.1)) * 0.35;
      _e.set(tilt, yaw, 0); _q.setFromEuler(_e);
      _m.compose(_v.set(0, DECK_Y + 3.2, -7), _q, _s);
      this.beams.setMatrixAt(i, _m);
    }
    this.beams.instanceMatrix.needsUpdate = true;
  }

  private move(dt: number) {
    if (this.state === 'dwell') { this.dwellT -= dt; if (this.dwellT <= 0) this.state = 'sail'; return; }
    const next = ROUTE[this.seg + this.dir];
    const dx = next[0] - this.x, dz = next[1] - this.z, dist = Math.hypot(dx, dz);
    const want = Math.atan2(dx, dz);
    let dy = want - this.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.yaw += THREE.MathUtils.clamp(dy, -0.25 * dt, 0.25 * dt);
    const step = Math.min(dist, SPEED * dt);
    this.x += Math.sin(this.yaw) * step; this.z += Math.cos(this.yaw) * step;
    if (step >= dist) {
      this.x = next[0]; this.z = next[1];
      const prev = ROUTE[this.seg];
      this.seg = ROUTE.indexOf(next);
      this.dockDir.set(this.x - prev[0], 0, this.z - prev[1]).normalize();
      if (this.dir === 1 && this.seg === ROUTE.length - 1) { this.dir = -1; this.dwellT = DWELL; }
      else if (this.dir === -1 && this.seg === 0) { this.dir = 1; this.dwellT = DWELL; }
      else this.dwellT = 4;
      this.state = 'dwell';
      if ((this.seg === 0 || this.seg === ROUTE.length - 1) && this.aboard && this.departed)
        this.game.bus.emit('toast', { big: 'ARRIVED', small: this.seg === 0 ? 'East beach - E to alight' : 'Harbour roads - E to alight' });
    }
  }

  private endDj(pay: boolean) {
    this.djing = false; this.panel.style.display = 'none';
    if (pay && this.djHits >= DJ_HITS) {
      const amount = Math.min(300, 180 + Math.ceil(this.djLeft));
      this.game.bus.emit('cash', { amount, reason: 'disco barge DJ shift' });
      this.game.bus.emit('toast', { big: 'DJ SHIFT DONE', small: `${this.djHits} beats - the floor stays moving: +${amount} dollars` });
    } else if (pay) this.game.bus.emit('toast', { big: 'DJ SHIFT OVER', small: `${this.djHits}/${DJ_HITS} beats - no pay` });
    else this.game.bus.emit('toast', { big: 'DJ SHIFT ENDED', small: 'The floor empties - no pay' });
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

  private board() {
    if (this.game.player.cash < FARE) { this.game.bus.emit('toast', { big: 'DISCO BARGE', small: `Boarding pass is ${FARE} dollars` }); return; }
    this.game.bus.emit('cash', { amount: -FARE, reason: 'disco barge boarding' });
    this.aboard = true; this.departed = false; this.game.player.frozen = true;
    this.game.bus.emit('toast', { big: 'ALL ABOARD', small: this.dir === 1 ? 'Bound for the harbour roads' : 'Bound for the east beach' });
  }
  private alight() {
    this.aboard = false; this.departed = false; this.game.player.frozen = false;
    const lx = this.x + this.dockDir.x * 16, lz = this.z + this.dockDir.z * 16;
    const y = Math.max(0.2, this.game.city.heightAt(lx, lz));
    this.game.player.teleport(new THREE.Vector3(lx, y, lz));
    this.game.bus.emit('toast', { big: 'ASHORE', small: 'Thanks for dancing with the Disco Barge' });
  }
  private cocktail() {
    if (this.game.time < this.cocktailUntil) { this.game.bus.emit('toast', { big: 'BAR BUSY', small: `Next cocktail in ${Math.ceil(this.cocktailUntil - this.game.time)} s` }); return; }
    if (this.game.player.cash < COCKTAIL) { this.game.bus.emit('toast', { big: 'DISCO BARGE', small: `A cocktail is ${COCKTAIL} dollars` }); return; }
    this.game.bus.emit('cash', { amount: -COCKTAIL, reason: 'disco barge cocktail' });
    this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 20);
    this.cocktailUntil = this.game.time + 30;
    this.game.bus.emit('toast', { big: 'COCKTAIL SERVED', small: '+20 HP - dance on' });
  }
  private startDj() {
    this.djing = true; this.djLeft = DJ_TIME; this.djHits = 0; this.djMisses = 0;
    this.djMarker = 0; this.djDir = 1; this.djZone = 0.5; this.lastBody = '';
    this.pTitle.textContent = 'DJ SHIFT - DISCO BARGE';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'DJ SHIFT STARTED', small: 'Hit E in the green zone 8 times - 3 misses ends it' });
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, t = g.time, p = g.player.position;
    const cam = g.gfx.camera.position;
    this.visible = Math.hypot(cam.x - this.x, cam.z - this.z) < 900 || this.aboard;
    this.group.visible = this.visible;
    this.beams.visible = this.isOpen();
    if (Math.hypot(p.x - this.x, p.z - this.z) < 150) g.frameBlips.push({ x: this.x, z: this.z, color: '#ff3aa8' });
    this.move(dt);
    this.pose(t);
    if (Math.hypot(cam.x - this.x, cam.z - this.z) < 600 || this.aboard) this.updatePeople(t);
    if (this.state === 'sail') this.departed = true;
    if (this.djing) {
      if (!this.aboard || !this.isOpen()) { this.endDj(false); this.hint.style.opacity = '0'; return; }
      this.updateDj(dt);
      this.hint.style.opacity = '0';
      return;
    }
    if (g.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (this.aboard) {
      if (this.state === 'dwell' && (this.seg === 0 || this.seg === ROUTE.length - 1)) {
        this.hint.textContent = 'E - alight';
        this.hint.style.opacity = '1';
        if (g.input.pressed('KeyE')) this.alight();
      } else if (this.isOpen()) {
        // Pinned to deck centre: the bar (4.7 m away) is nearer than the DJ
        // booth (9.6 m), so E serves a cocktail first time and, once a
        // cocktail is on cooldown, starts the DJ set instead.
        const atBar = this.game.time < this.cocktailUntil;
        this.hint.textContent = atBar ? 'E - DJ shift (5 min, 8 beats, 150-300 dollars)' : `E - cocktail (${COCKTAIL} dollars, +20 HP) · then E for the DJ shift`;
        this.hint.style.opacity = '1';
        if (g.input.pressed('KeyE')) { if (atBar) this.startDj(); else this.cocktail(); }
      } else { this.hint.style.opacity = '0'; }
      return;
    }
    if (this.state === 'dwell' && this.isOpen() && (this.seg === 0 || this.seg === ROUTE.length - 1) && Math.hypot(p.x - this.x, p.z - this.z) < 20) {
      this.hint.textContent = `E - board the Disco Barge (${FARE} dollars)`;
      this.hint.style.opacity = '1';
      if (g.input.pressed('KeyE')) this.board();
    } else if (this.state === 'dwell' && !this.isOpen() && Math.hypot(p.x - this.x, p.z - this.z) < 20) {
      this.hint.textContent = 'DISCO BARGE - CLOSED (18:00-02:00)';
      this.hint.style.opacity = '1';
    } else this.hint.style.opacity = '0';
  }
}
