/**
 * S327 — The Havoc Bay Night Photography Contest. 20:00–04:00, 8 marked
 * photo subjects across the city. Press E within 25 m of a subject, facing
 * it within 30 degrees, in its hour window and moving no faster than
 * 3 m/s: the live frame is rendered once (same synchronous-render trick
 * as PhotoMode.capture, so the drawing buffer is still valid without
 * preserveDrawingBuffer) and cropped into a 512x288 thumbnail strip in
 * the HUD. Six distinct subjects inside 15 real minutes submits the
 * entry for 300–600 dollars, +1 respect, best score in localStorage.
 * Subject rings: one InstancedMesh. Camera tripod: one merged mesh.
 * No per-frame allocations; all work skipped outside 20:00–04:00 or
 * when the player is > 600 m from every subject.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const OPEN = 20, CLOSE = 4;            // 20:00–04:00
const NEED = 6;                        // distinct subjects to submit
const WINDOW_S = 900;                  // 15 real minutes
const RANGE = 25, MAX_SPEED = 3;
const COS_30 = Math.cos(Math.PI / 6);
const NEAR = 600;          // rings / tripod / blip range
const HUD_NEAR = 120;      // idle HUD only this close to a subject (or while a session runs)
const BEST_KEY = 'havocbay-nightphoto';

interface Subject { name: string; x: number; y: number; z: number; from: number; to: number }

function inWin(h: number, from: number, to: number): boolean {
  return from <= to ? h >= from && h < to : h >= from || h < to;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class NightPhoto implements System {
  private group = new THREE.Group();
  private rings!: THREE.InstancedMesh;
  private camProp!: THREE.Mesh;
  private subjects: Subject[] = [];
  private shot = new Uint8Array(8);
  private shots = 0;
  private submitted = 0;
  private best = 0;
  private sessionLeft = 0;
  private sessionOn = false;
  private wasActive = false;
  private hud!: HTMLDivElement;
  private hudText!: HTMLSpanElement;
  private thumbs: HTMLCanvasElement[] = [];
  private hudT = 0;
  private hudShown = false;
  private lastHudText = '';
  private nearest = -1;
  private blip: { x: number; z: number; color: string } | null = null;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private colGold = new THREE.Color(0xffd25a);
  private colDone = new THREE.Color(0x4dff88);
  private colDim = new THREE.Color(0x44505c);
  private s = new THREE.Vector3();
  private v = new THREE.Vector3();
  private dir = new THREE.Vector3();
  private camDir = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).nightPhoto = this;
    try { const b = Number(localStorage.getItem(BEST_KEY)); if (Number.isFinite(b) && b > 0) this.best = Math.floor(b); } catch { /* ignore */ }
    this.subjects = [
      { name: 'NEON CORNER', x: -41, y: 2, z: -41, from: 20, to: 24 },
      { name: 'LIGHTHOUSE BEAM', x: -154, y: 20, z: 1936, from: 21, to: 3 },
      { name: 'WET DOWNTOWN STREET', x: -41, y: 1.7, z: -27, from: 19, to: 23 },
      { name: 'FORTUNA BRIDGE', x: -410, y: 18, z: 1190, from: 20, to: 24 },
      { name: 'SHOPFRONT WINDOW', x: 205, y: 2, z: 41, from: 19, to: 23 },
      { name: 'HOLOFATE SWEEP', x: -246, y: 4, z: -60, from: 20, to: 24 },
      { name: 'AQUARIUM GLASS', x: 205, y: 2, z: 369, from: 20, to: 22 },
      { name: 'ROOFTOP BEACON', x: -41, y: 90, z: -123, from: 20, to: 4 },
    ];
    try {
      const roof = (this.game.city.baseJumpRoofs ?? [])[0];
      if (roof && Number.isFinite(roof.x) && Number.isFinite(roof.roofY)) {
        this.subjects[7] = { name: 'ROOFTOP BEACON', x: roof.x, y: roof.roofY + 1, z: roof.z, from: 20, to: 4 };
      }
    } catch { /* fallback beacon stays */ }
    const geo = new THREE.TorusGeometry(3.2, 0.16, 6, 28).rotateX(Math.PI / 2);
    this.rings = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }), this.subjects.length);
    this.rings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.rings.frustumCulled = false;
    this.group.add(this.rings);
    this.camProp = new THREE.Mesh(this.buildCamProp(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.4 }));
    this.camProp.frustumCulled = false;
    this.group.add(this.camProp);
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);
    this.buildHud();
  }

  private buildCamProp(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) {
      const leg = new THREE.CylinderGeometry(0.045, 0.045, 1.5, 5);
      const a = (i / 3) * Math.PI * 2;
      leg.rotateZ(0.32); leg.translate(Math.sin(a) * 0.42, 0.72, Math.cos(a) * 0.42);
      parts.push(tint(leg, 0x9aa3ad));
    }
    const head = new THREE.BoxGeometry(0.62, 0.42, 0.95); head.translate(0, 1.6, 0);
    parts.push(tint(head, 0x22262c));
    const lens = new THREE.CylinderGeometry(0.16, 0.19, 0.42, 10); lens.rotateX(Math.PI / 2); lens.translate(0, 1.6, 0.66);
    parts.push(tint(lens, 0x39424d));
    const flash = new THREE.BoxGeometry(0.3, 0.12, 0.1); flash.translate(0, 1.88, 0.35);
    parts.push(tint(flash, 0xffd25a));
    return mergeGeometries(parts)!;
  }

  private buildHud() {
    const hud = document.createElement('div');
    hud.style.cssText = 'display:none;gap:6px;align-items:flex-end;justify-content:center;flex-wrap:wrap;padding:8px 10px;border-radius:10px;background:rgba(4,8,14,.78);border:1px solid rgba(255,210,90,.55);color:#ffe9b0;font-family:\'Bebas Neue\',sans-serif;letter-spacing:1px;pointer-events:none;max-width:100%;box-sizing:border-box';
    const strip = document.createElement('div');
    strip.style.cssText = 'display:flex;gap:5px;flex-wrap:wrap;justify-content:center;max-width:100%';
    for (let i = 0; i < NEED; i++) {
      const c = document.createElement('canvas');
      c.width = 512; c.height = 288;
      c.style.cssText = 'width:clamp(40px,9vw,96px);height:auto;aspect-ratio:16/9;border-radius:5px;background:#101820;border:1px dashed rgba(255,210,90,.5)';
      strip.appendChild(c); this.thumbs.push(c);
    }
    this.hudText = document.createElement('span');
    this.hudText.style.cssText = 'font-size:17px;line-height:1.25;max-width:190px;white-space:pre-line';
    hud.append(strip, this.hudText);
    this.game.hud.region('bc').appendChild(hud);
    this.hud = hud;
  }

  /** Show/hide only on change, so update() writes no DOM style when far away. */
  private setHudVisible(show: boolean) {
    if (show === this.hudShown || !this.hud) return;
    this.hudShown = show;
    this.hud.style.display = show ? 'flex' : 'none';
  }

  /** Cheat / test hook: reset the contest and start a fresh session window. */
  start() { this.resetSession(); this.sessionOn = false; this.game.bus.emit('toast', { big: 'NIGHT PHOTO CONTEST', small: 'Shoot 6 distinct subjects, E within 25 m facing it' }); }

  private resetSession() {
    this.shot.fill(0); this.shots = 0; this.sessionLeft = 0; this.sessionOn = false;
    for (const c of this.thumbs) { const ctx = c.getContext('2d'); if (ctx) ctx.clearRect(0, 0, c.width, c.height); }
  }

  private setBlip(i: number) {
    if (this.blip) { const ix = this.game.blips.indexOf(this.blip); if (ix >= 0) this.game.blips.splice(ix, 1); }
    this.blip = { x: this.subjects[i].x, z: this.subjects[i].z, color: '#ffd25a' };
    this.game.blips.push(this.blip);
  }
  private clearBlip() {
    if (this.blip) { const ix = this.game.blips.indexOf(this.blip); if (ix >= 0) this.game.blips.splice(ix, 1); this.blip = null; }
  }

  private speed(): number {
    const p = this.game.player;
    return p.vehicle ? Math.abs(p.vehicle.speed) : p.moveSpeed;
  }

  private shoot(i: number) {
    const g = this.game, s = this.subjects[i], h = g.gfx.timeOfDay;
    const p = g.player.position;
    const dx = s.x - p.x, dz = s.z - p.z;
    if (dx * dx + dz * dz > RANGE * RANGE) { g.bus.emit('toast', { big: 'TOO FAR', small: `Get within ${RANGE} m of ${s.name}` }); return; }
    if (this.shot[i]) { g.bus.emit('toast', { big: 'ALREADY SHOT', small: `${s.name} is already in your strip` }); return; }
    if (!inWin(h, s.from, s.to)) { g.bus.emit('toast', { big: 'WRONG HOUR', small: `${s.name} counts ${String(Math.floor(s.from)).padStart(2, '0')}:00-${String(Math.floor(s.to % 24)).padStart(2, '0')}:00` }); return; }
    g.gfx.camera.getWorldDirection(this.camDir);
    this.dir.set(s.x, s.y, s.z).sub(g.gfx.camera.position);
    if (this.dir.lengthSq() < 0.01 || this.dir.normalize().dot(this.camDir) < COS_30) { g.bus.emit('toast', { big: 'NOT FACING', small: `Turn to face ${s.name} within 30 degrees` }); return; }
    const sp = this.speed();
    if (sp > MAX_SPEED) { g.bus.emit('toast', { big: 'BLURRY PHOTO', small: `Slow to ${MAX_SPEED} m/s or less first` }); return; }
    // Snapshot: render synchronously, then draw into the thumbnail in the
    // same task (PhotoMode.capture pattern) so the buffer is still valid.
    try {
      g.gfx.render(0);
      const src = g.gfx.renderer.domElement;
      const tw = 512, th = 288, ctx = this.thumbs[this.shots].getContext('2d');
      if (!ctx) return;
      const scale = Math.max(tw / src.width, th / src.height);
      const sw = tw / scale, sh = th / scale;
      ctx.drawImage(src, (src.width - sw) / 2, (src.height - sh) / 2, sw, sh, 0, 0, tw, th);
      ctx.fillStyle = 'rgba(4,8,14,.65)'; ctx.fillRect(0, th - 22, tw, 22);
      ctx.fillStyle = '#ffd25a'; ctx.font = '16px "Bebas Neue", sans-serif';
      ctx.fillText(s.name, 8, th - 6);
    } catch { g.bus.emit('toast', { big: 'PHOTO FAILED', small: 'Try again' }); return; }
    this.shot[i] = 1; this.shots++;
    if (!this.sessionOn) { this.sessionOn = true; this.sessionLeft = WINDOW_S; }
    g.bus.emit('toast', { big: `SHOT ${this.shots}/${NEED}`, small: s.name });
    g.shake += 0.15;
    if (this.shots >= NEED) this.submit();
  }

  private submit() {
    const g = this.game;
    const distinct = this.shots;
    const pay = 300 + 50 * distinct; // 300-600, scaled by distinct subjects
    this.submitted++;
    if (pay > this.best) { this.best = pay; try { localStorage.setItem(BEST_KEY, String(this.best)); } catch { /* ignore */ } }
    g.bus.emit('cash', { amount: pay, reason: 'Night photography contest' });
    const pr = (g as any).missions?.progress;
    if (pr) { try { pr.addRespect(1); } catch { /* respect is a nicety */ } }
    g.bus.emit('toast', { big: 'CONTEST SUBMITTED!', small: `${pay} dollars for ${distinct} subjects · best ${this.best}` });
    this.resetSession();
  }

  update(dt: number) {
    const g = this.game, h = g.gfx.timeOfDay;
    const active = inWin(h, OPEN, CLOSE);
    if (!active) {
      if (this.sessionOn || this.shots) this.resetSession();
      if (this.wasActive) { this.wasActive = false; this.group.visible = false; this.clearBlip(); }
      this.setHudVisible(false);
      return;
    }
    if (!this.wasActive) {
      this.wasActive = true;
      g.bus.emit('toast', { big: 'NIGHT PHOTO CONTEST', small: '8 subjects lit - E within 25 m, facing it, slow down' });
    }
    const p = g.player.position;
    let nearest = -1, nd = Infinity;
    for (let i = 0; i < this.subjects.length; i++) {
      const s = this.subjects[i], dx = s.x - p.x, dz = s.z - p.z, d2 = dx * dx + dz * dz;
      if (d2 < nd) { nd = d2; nearest = i; }
    }
    // HUD: only near a subject, or while a session has shots / a live 15-min window.
    // The countdown must tick even when the player drives far from every subject.
    const running = this.sessionOn || this.shots > 0;
    this.setHudVisible(running || (nearest >= 0 && nd <= HUD_NEAR * HUD_NEAR));
    if (this.sessionOn) {
      this.sessionLeft -= dt;
      if (this.sessionLeft <= 0) {
        this.resetSession();
        g.bus.emit('toast', { big: 'CONTEST TIME UP', small: 'Shoot 6 subjects in 15 minutes next night' });
        this.setHudVisible(nearest >= 0 && nd <= HUD_NEAR * HUD_NEAR);
      }
    }
    if (this.hudShown) this.refreshHudText(dt);
    if (nearest < 0 || nd > NEAR * NEAR) {
      this.group.visible = false; this.clearBlip();
      return;
    }
    this.group.visible = true;
    if (nearest !== this.nearest) { this.nearest = nearest; this.setBlip(nearest); }
    (g as any).interact?.line?.('Take the photo');
    if (g.input.pressed('KeyE')) this.shoot(nearest);
    // Rings: gold when shootable, green when shot, dim outside its hour.
    const pulse = 1 + Math.sin(performance.now() * 0.003) * 0.08;
    for (let i = 0; i < this.subjects.length; i++) {
      const s = this.subjects[i];
      this.v.set(s.x, s.y + 0.15, s.z);
      this.s.setScalar(this.shot[i] ? 0.9 : pulse);
      this.m.compose(this.v, this.q, this.s);
      this.rings.setMatrixAt(i, this.m);
      this.rings.setColorAt(i, this.shot[i] ? this.colDone : inWin(h, s.from, s.to) ? this.colGold : this.colDim);
    }
    this.rings.instanceMatrix.needsUpdate = true;
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
    // Tripod marker on the nearest unshot, in-window subject (else nearest).
    let marker = nearest;
    for (let i = 0; i < this.subjects.length; i++) {
      const s = this.subjects[i];
      if (!this.shot[i] && inWin(h, s.from, s.to)) { marker = i; break; }
    }
    const ms = this.subjects[marker];
    this.camProp.position.set(ms.x + 4.5, ms.y, ms.z + 4.5);
    this.camProp.rotation.y = Math.atan2(p.x - ms.x, p.z - ms.z);
  }

  /** Throttled, change-only HUD text (runs even when far, while a session runs). */
  private refreshHudText(dt: number) {
    this.hudT -= dt;
    if (this.hudT > 0) return;
    this.hudT = 0.25;
    const left = Math.ceil(Math.max(0, this.sessionLeft));
    const text = this.sessionOn
      ? `${this.shots}/${NEED} SHOTS · ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} LEFT\nE AT A GOLD RING`
      : `${this.shots}/${NEED} SHOTS · FIRST SHOT STARTS 15 MIN\nBEST ${this.best} DOLLARS`;
    if (text === this.lastHudText) return;
    this.lastHudText = text;
    this.hudText.textContent = text;
  }

  dispose() {
    this.clearBlip();
    this.setHudVisible(false);
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); } });
    delete (this.game as any).nightPhoto;
  }

  debug() {
    return {
      active: this.wasActive && this.group.visible,
      visible: this.group.visible,
      shots: this.shots,
      submitted: this.submitted,
      session: this.sessionOn,
      best: this.best,
      subjects: this.subjects.length,
    };
  }
}
