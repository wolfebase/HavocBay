/**
 * S4 — Live billboards. Six large LED screens on poles at downtown corners
 * (road multiples of City.PITCH, offset 14 m onto the sidewalk) sharing ONE
 * CanvasTexture atlas (2 x 3 cells of 960x360). Each screen cycles original
 * fake ads (FIZZ BAY, VOLT RUSH, KRAKEN KOLA, ...); every third slide is a
 * NOW SHIPPING card with the newest `by === 'local'` shipped line from
 * /__devfeed and the pass number from `feed.loop.pass`. The face material is
 * unlit, so it reads as an LED board; brightness ramps up with `gfx.night`.
 * Two draws total (one merged pole/frame mesh, one merged faces mesh) plus
 * six fixed pole colliders. No work at all when the player is > 600 m away.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { City } from './City';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';

const FRONT_X = 30, FRONT_Z = 12; // BOARD sign + 2.5 m ring on the z = 0 pavement, at rest
const SHOW_DIST = 45; // a show is live while the player is within this of a screen
const MAX_DIST = 600;
const FETCH_EVERY = 12;
const SLIDE_EVERY = 4; // s per slide, staggered per screen
const SHINE_EVERY = 2.5; // s; redraw all cells so the light sweep moves
const SCREEN_W = 14;
const SCREEN_H = 5.25;
const SCREEN_Y = 7.6; // centre height above the slab
const ATLAS_W = 1920;
const ATLAS_H = 1080;
const COLS = 2;
const ROWS = 3;
const CELL_W = ATLAS_W / COLS; // 960
const CELL_H = ATLAS_H / ROWS; // 360

interface Spot { x: number; z: number; yaw: number }
interface Ad { brand: string; tag: string; promo: string; c0: string; c1: string; fg: string; accent: string; shape: 'rings' | 'bars' | 'wave' | 'burst' }
interface FeedItem { kind?: string; by?: string; text?: string; at?: number }

const SPOTS: Spot[] = [
  { x: 14, z: -14, yaw: 0 },
  { x: -14, z: 14, yaw: Math.PI },
  { x: 96, z: 68, yaw: -Math.PI / 2 },
  { x: 68, z: -68, yaw: Math.PI / 2 },
  { x: -68, z: 96, yaw: Math.PI },
  { x: -14, z: -68, yaw: Math.PI / 2 },
];

const ADS: Ad[] = [
  { brand: 'FIZZ BAY', tag: 'TASTE THE TIDE', promo: '2 FOR 1', c0: '#1aa89a', c1: '#0a4a5a', fg: '#ffffff', accent: '#f2c230', shape: 'wave' },
  { brand: 'VOLT RUSH', tag: 'ZERO SLEEP. ALL GO.', promo: 'NEW FLAVOUR', c0: '#141414', c1: '#3a3a10', fg: '#e8ff2a', accent: '#2a8ad8', shape: 'burst' },
  { brand: 'KRAKEN KOLA', tag: 'UNLEASH THE DEEP', promo: 'ICE COLD', c0: '#c8262c', c1: '#3a0a0a', fg: '#ffffff', accent: '#1a1a1a', shape: 'rings' },
  { brand: 'BAY MUTUAL', tag: 'WE COVER THE CHAOS', promo: 'OPEN 24H', c0: '#e8eef2', c1: '#7a9ab8', fg: '#1f3a5a', accent: '#f2c230', shape: 'bars' },
  { brand: 'KOI NOODLE BAR', tag: 'SLURP RESPONSIBLY', promo: 'NOODLE OF THE DAY', c0: '#f2c230', c1: '#c8262c', fg: '#1a1a1a', accent: '#ffffff', shape: 'wave' },
  { brand: 'SUNSET GELATO', tag: '24 FLAVOURS OF SUMMER', promo: 'FRESH TODAY', c0: '#ff9ac8', c1: '#ffd08a', fg: '#5a2a4a', accent: '#ffffff', shape: 'rings' },
  { brand: 'CLUB MAREA', tag: 'FRIDAYS · ISLA FORTUNA', promo: 'LIVE DJ', c0: '#3a0a5a', c1: '#0a0a1a', fg: '#36d8ff', accent: '#ffd34d', shape: 'burst' },
  { brand: 'HOTEL FORTUNA', tag: 'YOUR ISLAND ESCAPE', promo: 'SUITES FROM $99', c0: '#7ac0e8', c1: '#f2e0b0', fg: '#1f3a5a', accent: '#c8262c', shape: 'bars' },
  { brand: 'NEON RECORDS', tag: 'VINYL · TAPES · BEATS', promo: 'BUY · SELL · TRADE', c0: '#1a1a2e', c1: '#5a1a8a', fg: '#ffe98a', accent: '#36d8ff', shape: 'rings' },
  { brand: 'TIDEWATER COFFEE', tag: 'ROASTED ON THE PIER', promo: 'FREE REFILL', c0: '#6a3a1a', c1: '#2a1a12', fg: '#f2c890', accent: '#e8603a', shape: 'bars' },
  { brand: 'GULL PHARMACY', tag: 'OPEN LATE · WALK-INS', promo: '24H COUNTER', c0: '#1a7a3a', c1: '#0a3a1a', fg: '#ffffff', accent: '#f2e04a', shape: 'wave' },
];

const FALLBACK_SHIP = 'A brand-new feature from the local model just landed in Havoc Bay — look up, it is all around you.';

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class LiveBillboards implements System {
  static anchor = { x: FRONT_X, z: FRONT_Z, r: 130 };
  private disposed = false;
  private group = new THREE.Group();
  private showGroup = new THREE.Group();
  private frontRing!: InstHandle;
  private showLive = false;
  private faceMat = new THREE.MeshBasicMaterial({ toneMapped: false });
  private staticMat: THREE.MeshStandardMaterial | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private cols: RAPIER.Collider[] = [];
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private texture: THREE.CanvasTexture;
  private cycles: number[] = []; // slides shown so far per screen (cycle % 3 === 2 -> NOW SHIPPING)
  private timers: number[] = [];
  private shipText = FALLBACK_SHIP;
  private shipPass: number | null = null;
  private fetchT = 0;
  private shineT = 0;
  private fetching = false;
  private fetches = 0;
  private redraws = 0;
  private visible = false;

  constructor(private game: Game) {
    (game as any).liveBillboards = this;
    this.canvas = document.createElement('canvas');
    this.canvas.width = ATLAS_W;
    this.canvas.height = ATLAS_H;
    this.ctx = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;
    this.faceMat.map = this.texture;

    this.staticMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.3 });
    this.showGroup.name = 'live-billboards-show';
    this.showGroup.visible = false;
    this.showGroup.add(new THREE.Mesh(this.buildStatics(), this.staticMat));
    const faces = new THREE.Mesh(this.buildFaces(), this.faceMat);
    faces.name = 'live-billboards';
    faces.frustumCulled = false;
    this.showGroup.add(faces);
    // At rest: only the BOARD sign and a 2.5 m ring at 30, 12. Poles and
    // faces live in showGroup, shown only while a show is live.
    this.group.add(this.showGroup);
    props.add(this.group, 'sign', { x: FRONT_X, z: FRONT_Z + 1.5, rotY: Math.PI, text: 'BOARD', color: 0xe8a21c });
    this.frontRing = inst.add('ring', { x: FRONT_X, y: 0.06, z: FRONT_Z, scale: 2.5, color: 0xe8a21c, owner: this.group });
    this.group.name = 'live-billboards';
    for (let i = 0; i < SPOTS.length; i++) { this.cycles.push(i); this.timers.push(i * 0.7); this.drawCell(i); }
    this.poll();
    game.gfx.scene.add(this.group);
  }

  debug() {
    const p = this.game.player.position;
    let min = Infinity;
    for (const s of SPOTS) min = Math.min(min, Math.hypot(p.x - s.x, p.z - s.z));
    return {
      visible: this.visible, show: this.showLive, screens: SPOTS.length, draws: 2, tod: +this.game.gfx.timeOfDay.toFixed(2),
      night: +this.game.gfx.night.toFixed(2), playerDist: +min.toFixed(1), fetches: this.fetches, redraws: this.redraws,
      shipPass: this.shipPass, shipText: this.shipText.slice(0, 80),
      slides: this.cycles.map((c, i) => `${i}:${c % 3 === 2 ? 'ship' : 'ad'}`),
    };
  }

  private buildStatics(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    for (const s of SPOTS) {
      const gy = this.game.city.heightAt(s.x, s.z);
      const cy = gy + SCREEN_Y;
      parts.push(tint(new THREE.CylinderGeometry(0.34, 0.46, SCREEN_Y + 2.6, 10).translate(s.x, gy + (SCREEN_Y + 2.6) / 2 - 0.2, s.z), 0x39434e));
      parts.push(tint(new THREE.CylinderGeometry(1.1, 1.3, 0.4, 12).translate(s.x, gy + 0.2, s.z), 0x2b3a4a));
      const frame = tint(new THREE.BoxGeometry(SCREEN_W + 0.7, SCREEN_H + 0.6, 0.55).rotateY(s.yaw), 0x14181e);
      frame.translate(s.x, cy, s.z);
      parts.push(frame);
      const trim = tint(new THREE.BoxGeometry(SCREEN_W + 0.9, 0.22, 0.7).rotateY(s.yaw), 0xd8a832);
      trim.translate(s.x, cy + SCREEN_H / 2 + 0.45, s.z);
      parts.push(trim);
      // diagonal brace from pole to frame bottom
      const brace = tint(new THREE.CylinderGeometry(0.09, 0.09, 3.4, 6).rotateZ(Math.PI / 4), 0x39434e);
      brace.translate(s.x + Math.cos(s.yaw) * 1.1, gy + SCREEN_Y - 2.2, s.z - Math.sin(s.yaw) * 1.1);
      parts.push(brace);
      this.cols.push(this.game.world.createCollider(
        RAPIER.ColliderDesc.cuboid(0.3, (SCREEN_Y + 2.6) / 2, 0.3).setTranslation(s.x, gy + (SCREEN_Y + 2.6) / 2 - 0.2, s.z),
      ));
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) this.myGeos.push(merged);
    return merged!;
  }

  private buildFaces(): THREE.BufferGeometry {
    const geos: THREE.BufferGeometry[] = [];
    SPOTS.forEach((s, i) => {
      const gy = this.game.city.heightAt(s.x, s.z);
      const cy = gy + SCREEN_Y;
      const col = i % COLS, row = Math.floor(i / COLS);
      const u0 = col / COLS, u1 = (col + 1) / COLS;
      const v0 = 1 - ((row + 1) / ROWS), v1 = 1 - (row / ROWS); // flipY: row 0 is the top of the canvas
      for (const back of [false, true]) {
        const g = new THREE.PlaneGeometry(SCREEN_W, SCREEN_H);
        const uv = g.attributes.uv as THREE.BufferAttribute;
        for (let k = 0; k < uv.count; k++) uv.setXY(k, u0 + uv.getX(k) * (u1 - u0), v0 + uv.getY(k) * (v1 - v0));
        const nx = Math.sin(s.yaw) * (back ? -0.34 : 0.34), nz = Math.cos(s.yaw) * (back ? -0.34 : 0.34);
        g.rotateY(back ? s.yaw + Math.PI : s.yaw);
        g.translate(s.x + nx, cy, s.z + nz);
        geos.push(g);
      }
    });
    const merged = mergeGeometries(geos, false);
    geos.forEach((g) => g.dispose());
    if (merged) this.myGeos.push(merged);
    return merged!;
  }

  private async poll() {
    if (this.disposed) return;
    if (this.fetching) return;
    this.fetching = true;
    try {
      const r = await fetch('/__devfeed', { cache: 'no-store' });
      if (this.disposed) return;
      const d = (await r.json()) as { items?: FeedItem[]; loop?: { pass?: number } };
      if (this.disposed) return;
      const items = Array.isArray(d?.items) ? d.items : [];
      let best: FeedItem | null = null;
      for (const it of items) {
        if (!it || it.kind !== 'ship' || it.by !== 'local' || !it.text) continue;
        if (!best || (it.at ?? 0) > (best.at ?? 0)) best = it;
      }
      const pass = typeof d?.loop?.pass === 'number' && d.loop.pass > 0 ? Math.floor(d.loop.pass) : null;
      const text = best ? String(best.text).replace(/\s+/g, ' ').trim().slice(0, 240) : null;
      if ((text && text !== this.shipText) || pass !== this.shipPass) {
        if (text) this.shipText = text;
        this.shipPass = pass;
        for (let i = 0; i < SPOTS.length; i++) if (this.cycles[i] % 3 === 2) this.drawCell(i);
        this.texture.needsUpdate = true;
      }
      this.fetches++;
    } catch { /* dev feed absent (production build): keep the fallback card */ }
    finally { this.fetching = false; }
  }

  private fitFont(font: string, t: string, max: number, px: number) {
    const ctx = this.ctx!;
    let s = px;
    ctx.font = font.replace('{S}', String(s));
    while (ctx.measureText(t).width > max && s > 12) { s -= 2; ctx.font = font.replace('{S}', String(s)); }
  }

  private wrap(t: string, max: number, font: string, px: number): string[] {
    const ctx = this.ctx!;
    ctx.font = font.replace('{S}', String(px));
    const lines: string[] = [];
    for (const word of t.split(' ')) {
      const cur = lines[lines.length - 1];
      if (cur && ctx.measureText(cur + ' ' + word).width <= max) lines[lines.length - 1] = cur + ' ' + word;
      else lines.push(word);
    }
    return lines;
  }

  private drawCell(i: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    const col = i % COLS, row = Math.floor(i / COLS);
    const ox = col * CELL_W, oy = row * CELL_H;
    ctx.save();
    ctx.beginPath(); ctx.rect(ox, oy, CELL_W, CELL_H); ctx.clip();
    const cycle = this.cycles[i];
    if (cycle % 3 === 2) this.drawShipping(ctx, ox, oy);
    else {
      const ad = ADS[(i * 3 + Math.floor(cycle / 3) * 2 + (cycle % 3)) % ADS.length];
      this.drawAd(ctx, ox, oy, ad, i);
    }
    // moving light sweep + thin scanlines, like a real LED wall
    const sw = ((this.game.time * 0.11 + i * 0.17) % 1.4) - 0.2;
    const grad = ctx.createLinearGradient(ox + sw * CELL_W - 120, oy, ox + sw * CELL_W + 120, oy);
    grad.addColorStop(0, 'rgba(255,255,255,0)'); grad.addColorStop(0.5, 'rgba(255,255,255,0.10)'); grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad; ctx.fillRect(ox, oy, CELL_W, CELL_H);
    ctx.fillStyle = 'rgba(0,0,0,0.12)';
    for (let y = oy + 4; y < oy + CELL_H; y += 6) ctx.fillRect(ox, y, CELL_W, 1);
    ctx.restore();
    this.redraws++;
  }

  private drawAd(ctx: CanvasRenderingContext2D, ox: number, oy: number, ad: Ad, i: number) {
    const grad = ctx.createLinearGradient(ox, oy, ox, oy + CELL_H);
    grad.addColorStop(0, ad.c0); grad.addColorStop(1, ad.c1);
    ctx.fillStyle = grad; ctx.fillRect(ox, oy, CELL_W, CELL_H);
    ctx.fillStyle = ad.fg; ctx.globalAlpha = 0.16;
    if (ad.shape === 'rings') for (let k = 0; k < 5; k++) { ctx.beginPath(); ctx.arc(ox + CELL_W - 110 - k * 46, oy + 110, 74 - k * 11, 0, Math.PI * 2); ctx.fill(); }
    else if (ad.shape === 'bars') for (let k = 0; k < 6; k++) ctx.fillRect(ox + 60 + k * 54, oy + CELL_H - 150, 26, 150 - (k % 3) * 34);
    else if (ad.shape === 'burst') { ctx.beginPath(); for (let k = 0; k < 24; k++) { const a = (k / 24) * Math.PI * 2, r = k % 2 ? 58 : 108; ctx[k ? 'lineTo' : 'moveTo'](ox + CELL_W - 150 + Math.cos(a) * r, oy + 118 + Math.sin(a) * r); } ctx.closePath(); ctx.fill(); }
    else { ctx.beginPath(); for (let k = 0; k <= 48; k++) { const x = ox + (k / 48) * CELL_W; ctx[k ? 'lineTo' : 'moveTo'](x, oy + CELL_H - 74 + Math.sin(k * 0.55) * 20); } ctx.lineTo(ox + CELL_W, oy + CELL_H); ctx.lineTo(ox, oy + CELL_H); ctx.closePath(); ctx.fill(); }
    ctx.globalAlpha = 1;
    ctx.fillStyle = ad.accent; ctx.fillRect(ox, oy, CELL_W, 7); ctx.fillRect(ox, oy + CELL_H - 7, CELL_W, 7);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    this.fitFont('900 {S}px "Arial Black", Impact, Arial, sans-serif', ad.brand, CELL_W - 90, 118);
    ctx.fillStyle = ad.fg; ctx.fillText(ad.brand, ox + CELL_W / 2, oy + 128);
    this.fitFont('bold {S}px Arial, sans-serif', ad.tag, CELL_W - 120, 40);
    ctx.fillStyle = ad.accent; ctx.fillText(ad.tag, ox + CELL_W / 2, oy + 218);
    ctx.textAlign = 'left';
    ctx.fillStyle = ad.accent; ctx.fillRect(ox + 30, oy + CELL_H - 66, 8, 36);
    this.fitFont('900 {S}px "Arial Black", Impact, Arial, sans-serif', ad.promo, 430, 30);
    ctx.fillStyle = ad.fg; ctx.fillText(ad.promo, ox + 52, oy + CELL_H - 48);
    ctx.textAlign = 'right';
    ctx.font = 'bold 20px Arial, sans-serif'; ctx.fillStyle = ad.fg;
    ctx.fillText(`HAVOC BAY · LED ${String(i + 1).padStart(2, '0')}`, ox + CELL_W - 30, oy + CELL_H - 48);
    ctx.textAlign = 'center';
  }

  private drawShipping(ctx: CanvasRenderingContext2D, ox: number, oy: number) {
    const grad = ctx.createLinearGradient(ox, oy, ox + CELL_W, oy + CELL_H);
    grad.addColorStop(0, '#14181e'); grad.addColorStop(0.55, '#2b2110'); grad.addColorStop(1, '#0a0c10');
    ctx.fillStyle = grad; ctx.fillRect(ox, oy, CELL_W, CELL_H);
    ctx.fillStyle = '#ffd34d'; ctx.fillRect(ox, oy, CELL_W, 62);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = '900 38px "Arial Black", Impact, Arial, sans-serif'; ctx.fillStyle = '#14181e';
    ctx.fillText('★ NOW SHIPPING ★', ox + CELL_W / 2, oy + 34);
    ctx.fillStyle = '#ffd34d'; ctx.font = '900 30px "Arial Black", Impact, Arial, sans-serif';
    ctx.fillText(this.shipPass ? `PASS #${this.shipPass} · LOCAL MODEL` : 'LOCAL MODEL · HAVOC BAY', ox + CELL_W / 2, oy + 108);
    let px = 40;
    let lines = this.wrap(this.shipText, CELL_W - 110, 'bold {S}px Arial, sans-serif', px);
    while (lines.length > 4 && px > 20) { px -= 4; lines = this.wrap(this.shipText, CELL_W - 110, 'bold {S}px Arial, sans-serif', px); }
    ctx.font = `bold ${px}px Arial, sans-serif`; ctx.fillStyle = '#ffffff';
    const y0 = oy + 172;
    lines.forEach((l, k) => ctx.fillText(l, ox + CELL_W / 2, y0 + k * (px + 12)));
    ctx.fillStyle = '#7ee7ff'; ctx.font = 'bold 22px Arial, sans-serif';
    ctx.fillText('SHIPPED BY THE LOCAL MODEL · WATCH THE STREAM', ox + CELL_W / 2, oy + CELL_H - 34);
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const p = this.game.player.position;
    let min = Infinity;
    for (const s of SPOTS) min = Math.min(min, Math.hypot(p.x - s.x, p.z - s.z));
    const frontDist = Math.hypot(p.x - FRONT_X, p.z - FRONT_Z);
    if (frontDist > MAX_DIST && min > MAX_DIST) { this.visible = false; this.showLive = false; this.group.visible = false; this.showGroup.visible = false; return; }
    this.group.visible = true; // BOARD sign + ring at rest
    this.showLive = min <= SHOW_DIST;
    this.showGroup.visible = this.showLive; // poles and faces only while a show is live
    if (!this.showLive) { this.visible = false; return; }
    this.visible = true;
    this.fetchT += dt;
    if (this.fetchT >= FETCH_EVERY) { this.fetchT = 0; this.poll(); }
    // LED brightness: dim daylight wash, full emissive glow at night.
    const s = 0.58 + 0.42 * this.game.gfx.night;
    this.faceMat.color.setRGB(s, s, s);
    let dirty = false;
    for (let i = 0; i < SPOTS.length; i++) {
      this.timers[i] += dt;
      if (this.timers[i] >= SLIDE_EVERY) { this.timers[i] -= SLIDE_EVERY; this.cycles[i]++; this.drawCell(i); dirty = true; }
    }
    this.shineT += dt;
    if (this.shineT >= SHINE_EVERY) {
      this.shineT = 0;
      for (let i = 0; i < SPOTS.length; i++) this.drawCell(i);
      dirty = true;
    }
    if (dirty) this.texture.needsUpdate = true;
  }

  dispose() {
    this.disposed = true;
    this.frontRing?.remove();
    this.group.visible = false;
    this.showGroup.visible = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.staticMat?.dispose();
    this.staticMat = null;
    this.faceMat.dispose();
    this.texture.dispose();
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.cols.length = 0;
    delete (this.game as any).liveBillboards;
  }
}
