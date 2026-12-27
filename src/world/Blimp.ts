/**
 * S3 — Feed blimp. One original airship circling downtown (420 m radius,
 * y ~140) whose scrolling LED banners show the newest shipped line from
 * the dev feed. Three draws total: one merged hull/gondola/fins mesh, one
 * merged two-flank banner mesh sharing a 1024x128 CanvasTexture, and one
 * Points draw for the blinking nav lights. No per-frame allocations;
 * motion + banner redraws are skipped when the player is > 600 m away.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const RADIUS = 420;
const ALT = 140;
const SPEED = 14; // m/s along the circle
const MAX_DIST = 600;
const FETCH_EVERY = 10; // s
const DRAW_EVERY = 0.25; // s — at most 4 banner redraws / s
const BANNER_LEN = 28;
const BANNER_H = 4.4;
const SCROLL_PX_S = 130;

interface FeedItem { kind?: string; by?: string; text?: string; at?: number }

const FALLBACK = 'HAVOC BAY · WELCOME TO THE SKY';

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

/** Hull profile as [z, radius], tail -> nose (max radius 7.2 m at mid-body). */
const PROFILE: [number, number][] = [
  [-24, 0.3], [-22, 1.6], [-18, 3.6], [-13, 5.6], [-8, 6.8],
  [-3, 7.2], [3, 7.2], [8, 6.6], [13, 5.2], [18, 3.4], [22, 1.7], [24, 0.3],
];

function hullRadius(z: number): number {
  if (z <= PROFILE[0][0]) return PROFILE[0][1];
  for (let i = 1; i < PROFILE.length; i++) {
    if (z <= PROFILE[i][0]) {
      const [z0, r0] = PROFILE[i - 1], [z1, r1] = PROFILE[i];
      return r0 + ((r1 - r0) * (z - z0)) / (z1 - z0);
    }
  }
  return PROFILE[PROFILE.length - 1][1];
}

export class Blimp implements System {
  private group = new THREE.Group();
  private bodyMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.15 });
  private bannerMat: THREE.MeshBasicMaterial;
  private navMat: THREE.PointsMaterial;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private texture: THREE.CanvasTexture;
  private angle = 0.6;
  private fetchT = 0;
  private drawT = 0;
  private scroll = 0;
  private period = 2048;
  private message = FALLBACK;
  private isLocal = false;
  private textDirty = true;
  private fetching = false;
  private fetches = 0;
  private redraws = 0;
  private visible = false;

  constructor(private game: Game) {
    (game as any).blimp = this;
    this.canvas = document.createElement('canvas');
    this.canvas.width = 1024;
    this.canvas.height = 128;
    this.ctx = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.wrapS = THREE.RepeatWrapping;
    this.texture.anisotropy = 4;

    const body = new THREE.Mesh(this.buildBody(), this.bodyMat);
    body.name = 'blimp-body';
    body.frustumCulled = false;
    this.group.add(body);

    this.bannerMat = new THREE.MeshBasicMaterial({
      map: this.texture, side: THREE.DoubleSide, toneMapped: false,
    });
    const banner = new THREE.Mesh(this.buildBanner(), this.bannerMat);
    banner.name = 'blimp-banner';
    banner.frustumCulled = false;
    banner.renderOrder = 2;
    this.group.add(banner);

    const navGeo = new THREE.BufferGeometry();
    navGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
      -7.3, 0.4, 2, 7.3, 0.4, 2, 0, 0.6, -23.6, 0, -7.9, 4,
    ]), 3));
    navGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array([
      1, 0.15, 0.1, 0.15, 1, 0.25, 1, 1, 1, 1, 0.9, 0.6,
    ]), 3));
    this.navMat = new THREE.PointsMaterial({
      size: 3.4, sizeAttenuation: true, vertexColors: true,
      transparent: true, opacity: 0.2, depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const nav = new THREE.Points(navGeo, this.navMat);
    nav.name = 'blimp-nav';
    nav.frustumCulled = false;
    this.group.add(nav);

    this.group.name = 'feed-blimp';
    this.group.visible = false;
    this.group.rotation.order = 'YXZ';
    this.drawBanner();
    this.poll();
    game.gfx.scene.add(this.group);
  }

  debug() {
    const p = this.game.player.position;
    return {
      visible: this.visible, angle: +this.angle.toFixed(3),
      x: +this.group.position.x.toFixed(1), y: +this.group.position.y.toFixed(1), z: +this.group.position.z.toFixed(1),
      playerDist: +Math.hypot(p.x - this.group.position.x, p.z - this.group.position.z).toFixed(1),
      message: this.message, isLocal: this.isLocal, fetches: this.fetches,
      redraws: this.redraws, tod: +this.game.gfx.timeOfDay.toFixed(2),
      night: +this.game.gfx.night.toFixed(2),
    };
  }

  /** One merged mesh: lathe hull + gondola + fins + struts, vertex-coloured. */
  private buildBody(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    const lathe = new THREE.LatheGeometry(
      PROFILE.map(([z, r]) => new THREE.Vector2(r, z)), 24,
    ).rotateX(Math.PI / 2);
    lathe.scale(1, 0.82, 1); // flatten vertically so the banner sits on a wide flank
    parts.push(tint(lathe, 0xe8e2d4)); // cream envelope

    // Gondola: cabin + glass nose, hanging under the mid-body.
    parts.push(tint(new THREE.BoxGeometry(3.4, 2.1, 6.4).translate(0, -8.1, 4), 0x2b3a4a));
    parts.push(tint(new THREE.BoxGeometry(3.0, 1.1, 0.4).translate(0, -7.9, 7.3), 0x9fd8ff));
    // Tail fins (red): vertical + horizontal + ventral.
    parts.push(tint(new THREE.BoxGeometry(0.35, 5.2, 7.5).translate(0, 2.6, -20.5), 0xc8372a));
    parts.push(tint(new THREE.BoxGeometry(12.5, 0.35, 4.2).translate(0, 0.2, -20.8), 0xc8372a));
    parts.push(tint(new THREE.BoxGeometry(0.35, 4.2, 6.5).translate(0, -2.4, -20.5), 0xc8372a));
    // Nose cap + rear fin tips in the same red.
    parts.push(tint(new THREE.SphereGeometry(1.9, 12, 8).scale(1, 0.82, 1).translate(0, 0, 23.2), 0xc8372a));
    // Struts from hull belly to gondola roof.
    for (const sx of [-2.6, 2.6]) {
      parts.push(tint(new THREE.CylinderGeometry(0.18, 0.18, 2.4, 6).translate(sx, -6.7, 2.2), 0x39434e));
      parts.push(tint(new THREE.CylinderGeometry(0.18, 0.18, 2.4, 6).translate(sx, -6.7, 5.8), 0x39434e));
    }
    return mergeGeometries(parts, false)!;
  }

  /** Both flank boards in one mesh, bent to hug the hull; -X board has flipped U. */
  private buildBanner(): THREE.BufferGeometry {
    const geos: THREE.BufferGeometry[] = [];
    for (const side of [1, -1] as const) {
      const g = new THREE.PlaneGeometry(BANNER_LEN, BANNER_H, 28, 1);
      const pos = g.attributes.position as THREE.BufferAttribute;
      const uv = g.attributes.uv as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const z = pos.getX(i); // plane local X becomes world Z
        const y = pos.getY(i);
        pos.setXYZ(i, side * (hullRadius(z) * 0.99 + 0.18), y, z);
        if (side < 0) uv.setX(i, 1 - uv.getX(i));
      }
      g.computeVertexNormals();
      geos.push(g);
    }
    return mergeGeometries(geos, false)!;
  }

  /** Newest `kind === 'ship'` line from /__devfeed (items are newest-first, but pick max `at`). */
  private async poll() {
    if (this.fetching) return;
    this.fetching = true;
    try {
      const r = await fetch('/__devfeed', { cache: 'no-store' });
      const d = (await r.json()) as { items?: FeedItem[] };
      const items = Array.isArray(d?.items) ? d.items : [];
      let best: FeedItem | null = null;
      for (const it of items) {
        if (!it || it.kind !== 'ship' || !it.text) continue;
        if (!best || (it.at ?? 0) > (best.at ?? 0)) best = it;
      }
      if (best) {
        const text = String(best.text).replace(/\s+/g, ' ').trim().slice(0, 220);
        const next = best.by === 'local' ? `LOCAL MODEL · ${text}` : text;
        if (next !== this.message) {
          this.message = next;
          this.isLocal = best.by === 'local';
          this.textDirty = true;
          this.measure();
        }
      }
      this.fetches++;
    } catch { /* dev feed absent (production build): keep the fallback banner */ }
    finally { this.fetching = false; }
  }

  private measure() {
    if (!this.ctx) return;
    this.ctx.font = 'bold 58px Arial, sans-serif';
    this.period = Math.ceil(this.ctx.measureText(this.message).width) + 150;
  }

  /** Draw one scrolling window of the (possibly longer than canvas) message. */
  private drawBanner() {
    const ctx = this.ctx;
    if (!ctx) return;
    ctx.fillStyle = '#04060a';
    ctx.fillRect(0, 0, 1024, 128);
    ctx.fillStyle = this.isLocal ? '#ffd34d' : '#7ee7ff';
    ctx.fillRect(0, 0, 1024, 5);
    ctx.fillRect(0, 123, 1024, 5);
    ctx.font = 'bold 58px Arial, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillStyle = this.isLocal ? '#ffe98a' : '#aef1ff';
    const off = this.scroll % this.period;
    ctx.fillText(this.message, -off, 66);
    ctx.fillText(this.message, this.period - off, 66);
    this.texture.needsUpdate = true;
    this.redraws++;
  }

  update(dt: number) {
    if (dt <= 0) return;
    this.fetchT += dt;
    if (this.fetchT >= FETCH_EVERY) { this.fetchT = 0; this.poll(); }

    const p = this.game.player.position;
    const dist = Math.hypot(p.x - this.group.position.x, p.z - this.group.position.z);
    if (dist > MAX_DIST) {
      this.visible = false; this.group.visible = false;
      this.angle += (SPEED * dt) / RADIUS; // keep circling cheaply so it is back when the player returns
      return;
    }
    this.visible = true;
    this.group.visible = true;

    this.angle += (SPEED * dt) / RADIUS;
    const t = this.game.time;
    this.group.position.set(
      Math.cos(this.angle) * RADIUS,
      ALT + Math.sin(t * 0.11) * 2.5,
      Math.sin(this.angle) * RADIUS,
    );
    // Forward +Z, tangent to the circle; gentle bank into the turn, soft pitch bob.
    this.group.rotation.set(Math.sin(t * 0.07) * 0.012, -this.angle, 0.085);

    // Nav lights: blink on a 1.4 Hz square wave, bright at night, faint by day.
    const night = this.game.gfx.night;
    const blink = Math.sin(t * 6.3) > 0 ? 1 : 0.12;
    this.navMat.opacity = (0.15 + 0.85 * night) * blink + 0.06;
    // LED boards stay legible in daylight but pop harder after dark.
    const s = 0.62 + 0.38 * night;
    this.bannerMat.color.setRGB(s, s, s);

    this.scroll += SCROLL_PX_S * dt;
    this.drawT += dt;
    if (this.drawT >= DRAW_EVERY || this.textDirty) {
      this.drawT = 0;
      this.textDirty = false;
      this.measure();
      this.drawBanner();
    }
  }
}
