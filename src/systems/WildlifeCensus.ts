/**
 * S322 - The Havoc Bay Wildlife Census. Eight signed census posts across the
 * districts aggregate the live counts of the existing animal systems (cats,
 * dogs, birds, wildlife, sea life, parrots) on a 1 Hz director tick, with no
 * per-frame allocation. Press E at a post for a 3-minute survey: count five
 * marked species groups in order, holding E for 2 s at each marker ring.
 * Finishing pays 120-250 dollars; surveying all 8 posts in one in-game day
 * pays a 200 dollar bonus plus +1 respect. Press E again at a surveyed post
 * for a 5 dollar field kit (+10 HP). Open 07:00-19:00.
 * Draws: one merged post kit, one merged counter-sign mesh, one InstancedMesh
 * of marker rings. Procedural boards throughout (no external assets).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';

const OPEN = 7, CLOSE = 19, MAX_DIST = 600, SURVEY_SECS = 180, HOLD = 2;
const KIT_COST = 5, KIT_HEAL = 10, KIT_CD = 30;

interface Post { name: string; x: number; z: number; y: number; surveyed: boolean; }
const POST_DEFS: [string, number, number][] = [
  ['Crown Heights', -41, 14], ['Midline', 41, -14], ['Neon Strip', 164, 13],
  ['Rust Docks', -369, 13], ['Sunset Shore', 205, 340], ['Palm Flats', 451, 13],
  ['East Beach', 369, 340], ['Larkin Farm', 1006, -420],
];
const GROUPS = ['CATS', 'DOGS', 'GULLS + PIGEONS', 'DEER / FOX / HERON', 'DOLPHINS + WHALE', 'PARROTS + SQUIRRELS'];
const GROUP_KEYS = ['cats', 'dogs', 'birds', 'wildlife', 'sea', 'parrots'] as const;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) => {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return tint(flat(g), hex);
};
const cyl = (x: number, y: number, z: number, r: number, h: number, hex: number, seg = 8) => {
  const g = new THREE.CylinderGeometry(r, r, h, seg);
  g.translate(x, y, z);
  return tint(flat(g), hex);
};

export class WildlifeCensus implements System {
  readonly position = new THREE.Vector3(-41, 0.18, 14);
  private posts: Post[] = [];
  private kit!: THREE.Mesh;
  private signs!: THREE.Mesh;
  private rings!: THREE.InstancedMesh;
  private canvas = document.createElement('canvas');
  private tex: THREE.CanvasTexture;
  private ctx: CanvasRenderingContext2D;
  private hint: HTMLDivElement;
  private counts = [36, 0, 0, 0, 0, 0]; // cats, dogs, birds, wildlife, sea, parrots
  private tickT = 0; private lastHour = -1; private dayBonus = false;
  private survey = -1; private surveyLeft = 0; private step = 0; private holdT = 0;
  private markers: { x: number; z: number; y: number; group: string }[] = [];
  private kitReadyAt = 0; private nearPost = -1;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).census = this;
    this.canvas.width = 1024; this.canvas.height = 256;
    this.ctx = this.canvas.getContext('2d')!;
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#eaffd8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    for (const [name, x, z] of POST_DEFS) {
      let y = 0.18;
      try { const h = game.city.heightAt(x, z); if (Number.isFinite(h)) y = h + 0.18; } catch { /* flat fallback */ }
      this.posts.push({ name, x, z, y, surveyed: false });
    }
    this.build();
    this.refreshCounts();
    this.drawSigns();
    game.gfx.scene.add(this.kit, this.signs, this.rings);
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }
  private ground(x: number, z: number) {
    try { const h = this.game.city.heightAt(x, z); if (Number.isFinite(h)) return h + 0.18; } catch { /* flat */ }
    return 0.18;
  }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const signParts: THREE.BufferGeometry[] = [];
    for (const post of this.posts) {
      const { x, z, y } = post;
      // A-frame posts, counter shelf, roof, binoculars + clipboard props, lamp.
      parts.push(box(x - 0.55, y + 0.55, z, 0.12, 1.1, 0.12, 0x5e4526));
      parts.push(box(x + 0.55, y + 0.55, z, 0.12, 1.1, 0.12, 0x5e4526));
      parts.push(box(x, y + 1.28, z, 1.5, 0.08, 0.34, 0x8a6a3a));
      parts.push(box(x, y + 0.72, z, 1.5, 0.06, 0.3, 0x9a7a48));
      parts.push(box(x, y + 1.62, z, 1.7, 0.1, 0.5, 0x3f9a44, 0.3));
      parts.push(cyl(x - 0.35, y + 0.88, z + 0.16, 0.045, 0.3, 0x222222));
      parts.push(cyl(x + 0.35, y + 0.88, z + 0.16, 0.045, 0.3, 0x222222));
      parts.push(box(x + 0.15, y + 0.8, z + 0.17, 0.3, 0.05, 0.22, 0xe8e0cc));
      parts.push(cyl(x + 0.95, y + 1.2, z, 0.05, 2.4, 0x777777));
      parts.push(box(x + 0.95, y + 2.5, z, 0.18, 0.18, 0.18, 0xffd76a));
      // Counter sign: one plane per post, UV-mapped to its own canvas cell.
      const plane = new THREE.PlaneGeometry(1.3, 0.78);
      const uv = plane.getAttribute('uv');
      const cx = (this.posts.indexOf(post) % 4) / 4, cy = Math.floor(this.posts.indexOf(post) / 4);
      for (let i = 0; i < uv.count; i++) uv.setXY(i, cx + uv.getX(i) / 4, 0.5 - cy * 0.5 + uv.getY(i) * 0.5);
      plane.translate(x, y + 1.02, z - 0.19);
      signParts.push(plane);
      try {
        this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(0.7, 0.6, 0.25).setTranslation(x, y + 0.6, z).setFriction(0.9));
      } catch { /* no collider */ }
    }
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }));
    this.signs = new THREE.Mesh(mergeGeometries(signParts, false)!, mats.basic({ map: this.tex, side: THREE.DoubleSide }));
    const ringGeo = new THREE.TorusGeometry(1.1, 0.07, 8, 24);
    ringGeo.rotateX(Math.PI / 2);
    this.rings = new THREE.InstancedMesh(ringGeo, mats.basic({ color: 0xffffff }), 5);
    this.rings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.rings.count = 0;
    this.rings.frustumCulled = false;
  }

  private readCount(key: string, names: string[], fields: string[]): number {
    for (const n of names) {
      try {
        const d = (this.game as any)[n]?.debug?.();
        if (!d) continue;
        if (key === 'birds' && typeof d.gulls === 'number') return d.gulls + (d.pigeons ?? 0);
        if (key === 'wildlife' && typeof d.deer === 'number') return d.deer + (d.foxes ?? 0) + (d.herons ?? 0);
        if (key === 'sea' && typeof d.dolphins === 'number') return d.dolphins + 1;
        if (key === 'parrots' && typeof d.parrots === 'number') return d.parrots + (d.squirrels ?? 0);
        if (key === 'dogs' && typeof d.adopted === 'boolean') return d.adopted ? 1 : 0;
        for (const f of fields) if (typeof d[f] === 'number') return d[f];
      } catch { /* system not up yet */ }
    }
    return this.counts[GROUP_KEYS.indexOf(key as typeof GROUP_KEYS[number])] ?? 0;
  }

  private refreshCounts() {
    this.counts[0] = this.readCount('cats', ['cats'], ['cats']);
    this.counts[1] = this.readCount('dogs', ['dog'], ['adopted']);
    this.counts[2] = this.readCount('birds', ['birds'], ['gulls']);
    this.counts[3] = this.readCount('wildlife', ['wildlife'], ['deer']);
    this.counts[4] = this.readCount('sea', ['seaLife'], ['dolphins']);
    this.counts[5] = this.readCount('parrots', ['parrots'], ['parrots']);
    this.drawSigns();
  }

  private drawSigns() {
    const c = this.ctx, total = this.counts.reduce((a, b) => a + b, 0);
    c.clearRect(0, 0, 1024, 256);
    for (let i = 0; i < 8; i++) {
      const ox = (i % 4) * 256, oy = Math.floor(i / 4) * 128;
      c.fillStyle = '#123a1a'; c.fillRect(ox + 4, oy + 4, 248, 120);
      c.strokeStyle = '#7dd8ff'; c.lineWidth = 3; c.strokeRect(ox + 4, oy + 4, 248, 120);
      c.fillStyle = '#eaffd8'; c.font = 'bold 22px Rajdhani, sans-serif'; c.textAlign = 'center';
      c.fillText('CENSUS', ox + 128, oy + 34);
      c.fillStyle = '#ffd76a'; c.font = 'bold 30px Rajdhani, sans-serif';
      c.fillText(String(total), ox + 128, oy + 72);
      c.fillStyle = '#bfe8c8'; c.font = '16px Rajdhani, sans-serif';
      c.fillText(this.posts[i]?.name ?? '', ox + 128, oy + 102);
    }
    this.tex.needsUpdate = true;
  }

  private startSurvey(postIdx: number) {
    const post = this.posts[postIdx];
    this.survey = postIdx; this.surveyLeft = SURVEY_SECS; this.step = 0; this.holdT = 0;
    this.markers = [];
    const order = [0, 1, 2, 3, 4, 5].map((k) => (k + postIdx) % 6).slice(0, 5);
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 + postIdx * 0.7;
      const r = 9 + (i % 2) * 5;
      const mx = post.x + Math.cos(a) * r, mz = post.z + Math.sin(a) * r;
      this.markers.push({ x: mx, z: mz, y: this.ground(mx, mz), group: GROUPS[order[i]] });
    }
    this.game.bus.emit('toast', { big: 'WILDLIFE SURVEY', small: `Count 5 groups around ${post.name} - hold E at each ring` });
    this.layoutRings();
  }

  private layoutRings() {
    this.rings.count = this.markers.length;
    for (let i = 0; i < this.markers.length; i++) {
      const m = this.markers[i];
      const s = i < this.step ? 0.01 : i === this.step ? 1 + 0.15 * Math.sin(this.game.time * 5) : 0.85;
      this.pos.set(m.x, m.y + 0.08, m.z);
      this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler);
      this.scl.set(s, s, s);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.rings.setMatrixAt(i, this.mat);
      this.tmp.set(i < this.step ? 0xffd76a : i === this.step ? 0x5aff7a : 0x7dd8ff);
      this.rings.setColorAt(i, this.tmp);
    }
    this.rings.instanceMatrix.needsUpdate = true;
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
  }

  private endSurvey(ok: boolean) {
    if (this.survey < 0) return;
    const post = this.posts[this.survey];
    this.markers = []; this.rings.count = 0; this.survey = -1; this.holdT = 0;
    if (!ok) { this.game.bus.emit('toast', { big: 'SURVEY TIME UP', small: `${post.name} goes uncounted` }); return; }
    post.surveyed = true;
    const pay = 120 + Math.floor(Math.random() * 131);
    this.game.bus.emit('cash', { amount: pay, reason: 'wildlife census survey' });
    this.game.bus.emit('toast', { big: 'SURVEY COMPLETE', small: `${post.name} +${pay} dollars - press E again for a field kit` });
    if (this.posts.every((p) => p.surveyed) && !this.dayBonus) {
      this.dayBonus = true;
      this.game.bus.emit('cash', { amount: 200, reason: 'all-posts census bonus' });
      try { (this.game as any).missions?.progress?.addRespect(1); } catch { /* respect is a nicety */ }
      this.game.bus.emit('toast', { big: 'FULL CENSUS!', small: 'All 8 posts +200 dollars and +1 respect' });
    }
  }

  private buyKit(post: Post) {
    if (this.game.time < this.kitReadyAt) return;
    if (this.game.player.cash < KIT_COST) { this.game.bus.emit('toast', { big: 'NO CASH', small: `A field kit costs ${KIT_COST} dollars` }); return; }
    this.kitReadyAt = this.game.time + KIT_CD;
    this.game.bus.emit('cash', { amount: -KIT_COST, reason: 'field kit' });
    this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + KIT_HEAL);
    this.game.bus.emit('toast', { big: 'FIELD KIT', small: `+${KIT_HEAL} HP, binoculars and clipboard in hand` });
  }

  update(dt: number) {
    const hour = this.game.gfx.timeOfDay;
    if (hour < this.lastHour) { for (const p of this.posts) p.surveyed = false; this.dayBonus = false; }
    this.lastHour = hour;
    this.tickT -= dt;
    if (this.tickT <= 0) {
      this.tickT = 1;
      const near = this.posts.some((p) => this.dist(p.x, p.z) < MAX_DIST);
      if (near) this.refreshCounts();
    }
    const onFoot = !this.game.player.vehicle;
    this.nearPost = -1;
    for (let i = 0; i < this.posts.length; i++) if (onFoot && this.dist(this.posts[i].x, this.posts[i].z) < 3) { this.nearPost = i; break; }

    if (this.survey >= 0) {
      this.surveyLeft -= dt;
      if (this.surveyLeft <= 0) { this.endSurvey(false); this.hint.style.opacity = '0'; return; }
      const m = this.markers[this.step];
      if (m && this.dist(m.x, m.z) < 2.2 && this.game.input.down('KeyE')) {
        this.holdT += dt;
        if (this.holdT >= HOLD) {
          this.hint.textContent = `COUNTED: ${m.group} (${this.step + 1}/5)`;
          this.step++; this.holdT = 0;
          if (this.step >= 5) { this.endSurvey(true); this.hint.style.opacity = '0'; return; }
          this.layoutRings();
        }
      } else {
        this.holdT = Math.max(0, this.holdT - dt * 2);
        this.hint.textContent = m ? `COUNT ${m.group} (${this.step + 1}/5) - hold E at the ring ${Math.max(0, HOLD - this.holdT).toFixed(1)}s` : '';
      }
      this.hint.style.opacity = '1';
      if (this.survey >= 0) this.layoutRings();
      return;
    }
    if (this.nearPost >= 0 && this.open() && this.game.input.pressed('KeyE')) {
      if (this.posts[this.nearPost].surveyed) this.buyKit(this.posts[this.nearPost]);
      else this.startSurvey(this.nearPost);
      return;
    }
    if (this.nearPost >= 0) {
      this.hint.textContent = this.open()
        ? (this.posts[this.nearPost].surveyed ? 'PRESS E - FIELD KIT (5 DOLLARS)' : 'PRESS E - START WILDLIFE SURVEY')
        : 'CENSUS POST - OPEN 07:00-19:00';
      this.hint.style.opacity = '1';
    } else this.hint.style.opacity = '0';
  }

  debug() {
    return {
      active: this.open() || this.survey >= 0, visible: this.kit.visible,
      posts: this.posts.length, surveyed: this.posts.filter((p) => p.surveyed).length,
      surveyActive: this.survey >= 0, step: this.survey >= 0 ? this.step : -1,
      counts: { ...Object.fromEntries(GROUP_KEYS.map((k, i) => [k, this.counts[i]])) },
      total: this.counts.reduce((a, b) => a + b, 0),
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }
}
