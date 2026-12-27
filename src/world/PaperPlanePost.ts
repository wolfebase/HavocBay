/**
 * S658 - Paper Plane Post Office. Four post boxes (clustered on the
 * (-41,-41) fallback area, one by the PaperPlanes park pad). Fold a plane
 * for PAY.petty and throw one merged paper plane on a gliding arc to a
 * random contact over 20-40 s. On arrival a dialogue reply pays PAY.job
 * (50%), a free next fold as a tip (30%), or a rival sighting worth
 * +50 heat (about half a star, 20%). One plane at a time; update()
 * returns early when the camera is > 600 m from every box.
 * debug() for the on-air test.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { PLACES } from '../missions/content/places';
import { CONTACTS } from '../missions/content/contacts';

interface Box { x: number; z: number; name: string; }
interface Dest { key: string; x: number; z: number; }
interface Pt { x: number; y: number; z: number; }

const BOXES: Box[] = [
  { x: -41, z: -41, name: 'Old Town Post Box' },
  { x: -60, z: 12, name: 'Park Gate Post Box' },
  { x: 94, z: -30, name: 'Midline Post Box' },
  { x: -95, z: 70, name: 'South Gate Post Box' },
];
const DESTS: Dest[] = [
  { key: 'vex', x: PLACES.vexHQ.x, z: PLACES.vexHQ.z },
  { key: 'brisk', x: PLACES.briskYard.x, z: PLACES.briskYard.z },
  { key: 'doc', x: PLACES.docClinic.x, z: PLACES.docClinic.z },
  { key: 'lux', x: PLACES.luxBank.x, z: PLACES.luxBank.z },
  { key: 'corva', x: PLACES.briskWarehouse.x, z: PLACES.briskWarehouse.z },
  { key: 'wren', x: PLACES.luxLockup.x, z: PLACES.luxLockup.z },
];
const RED = 0xd93a2b, BLUE = 0x2a6fd8, CREAM = 0xf2e8c8, PAPER = 0xffffff, TAN = 0xd9c98a;

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry);
  g.translate(x, y, z); parts.push(tint(flat(g), hex));
}

export class PaperPlanePost implements System {
  static anchor = { x: -41, z: -41, r: 720 };
  private group = new THREE.Group();
  private plane: THREE.Mesh | null = null;
  private rings: InstHandle[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: 0, z: 0, color: '#ffd23e', size: 9 };
  private rivalBlip: Blip = { x: 0, z: 0, color: '#ff5544', size: 10 };
  private flying = false;
  private path: Pt[] = [];
  private segLens: number[] = [];
  private totalLen = 0;
  private travelled = 0;
  private speed = 0;
  private duration = 0;
  private elapsed = 0;
  private dest: Dest | null = null;
  private box: Box | null = null;
  private freeNext = false;
  private rivalAt: Dest | null = null;
  private rivalUntil = 0;
  private sent = 0;
  private paid = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).paperPlanePost = this;
    this.group.name = 'paper-plane-post';
    this.game.gfx.scene.add(this.group);
    this.buildBoxes();
    this.buildPlane();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9b8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.flying) this.cancel(); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'paperpost', name: 'POST OFFICE', glyph: 'P', bg: '#2a6fd8',
      rows: () => [{
        t: this.flying ? `Plane away to ${this.dest ? CONTACTS[this.dest.key as keyof typeof CONTACTS].name : '?'}` : 'Fold & throw a plane',
        s: this.flying ? `${Math.max(0, Math.ceil(this.duration - this.elapsed))} s left` : freeLabel(this.freeNext),
        act: () => { const n = this.nearest(); if (n.d2 < 25) this.throwPlane(n.box); },
      }, { t: 'Post boxes', s: `${BOXES.length} boxes - Old Town, Park Gate, Midline, South Gate`, c: '#ffd23e' }],
    });
  }

  busy(): boolean { return this.flying; }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }

  private buildBoxes() {
    const parts: THREE.BufferGeometry[] = [];
    for (const b of BOXES) {
      const y = this.groundY(b.x, b.z);
      part(parts, new THREE.BoxGeometry(0.9, 1.9, 0.6), BLUE, b.x, y + 0.95, b.z);
      part(parts, new THREE.BoxGeometry(1.02, 0.12, 0.72), RED, b.x, y + 1.95, b.z);
      part(parts, new THREE.BoxGeometry(0.7, 0.5, 0.08), CREAM, b.x, y + 1.25, b.z + 0.32);
      part(parts, new THREE.BoxGeometry(0.5, 0.06, 0.04), RED, b.x, y + 1.25, b.z + 0.37);
      part(parts, new THREE.CylinderGeometry(0.06, 0.06, 0.5, 8), 0x8a8a90, b.x, y + 0.25, b.z - 0.35);
      part(parts, new THREE.BoxGeometry(0.8, 0.06, 0.5), TAN, b.x, y + 0.03, b.z);
      this.rings.push(inst.add('ring', { x: b.x, y: y + 0.08, z: b.z, scale: 2.6, color: 0xffd23e, owner: this.group }));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
    mesh.name = 'paper-plane-post-boxes'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildPlane() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(1.7, 0.03, 0.42), PAPER, 0, 0, 0);
    part(parts, new THREE.BoxGeometry(0.16, 0.1, 0.95), CREAM, 0, 0, 0);
    part(parts, new THREE.BoxGeometry(0.55, 0.03, 0.28), PAPER, 0, 0.06, -0.55);
    part(parts, new THREE.BoxGeometry(0.03, 0.22, 0.3), PAPER, 0, 0.1, -0.55);
    part(parts, new THREE.BoxGeometry(0.02, 0.18, 0.3), TAN, 0, -0.05, 0.4);
    part(parts, new THREE.BoxGeometry(0.34, 0.035, 0.2), RED, 0, 0.02, -0.42);
    const geo = mergeGeometries(parts, false);
    if (!geo) return;
    this.plane = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, side: THREE.DoubleSide }));
    this.plane.name = 'paper-plane-post-plane';
    this.plane.visible = false; this.plane.castShadow = false;
    this.group.add(this.plane);
  }

  private nearest(): { box: Box; d2: number } {
    const p = this.game.player.position;
    let best = BOXES[0], bd = Infinity;
    for (const b of BOXES) { const d2 = (p.x - b.x) ** 2 + (p.z - b.z) ** 2; if (d2 < bd) { bd = d2; best = b; } }
    return { box: best, d2: bd };
  }

  private throwPlane(box: Box) {
    if (this.flying || this.disposed || this.game.dead || this.game.player.vehicle) return;
    const pp = (this.game as any).paperPlanes;
    try { if (pp?.debug?.().flying) { this.game.hud.toast('RING FLIGHT FIRST', 'Paper Planes is mid-flight - wait for it to land'); return; } } catch { /* park feature optional */ }
    if (!this.freeNext && this.game.player.cash < PAY.petty) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to fold a plane`);
      return;
    }
    if (!this.freeNext) this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'paper plane post fold' });
    const free = this.freeNext; this.freeNext = false;
    const dest = DESTS[Math.floor(Math.random() * DESTS.length)];
    const gy = this.groundY(box.x, box.z), dy = this.groundY(dest.x, dest.z);
    const mx = (box.x + dest.x) / 2, mz = (box.z + dest.z) / 2;
    const apex = 26 + Math.random() * 12;
    this.path = [
      { x: box.x, y: gy + 1.8, z: box.z },
      { x: box.x + (mx - box.x) * 0.25, y: apex, z: box.z + (mz - box.z) * 0.25 },
      { x: mx, y: apex + 4, z: mz },
      { x: dest.x, y: Math.max(18, apex * 0.55), z: dest.z },
      { x: dest.x, y: dy + 1.6, z: dest.z },
    ];
    this.segLens = []; this.totalLen = 0;
    for (let i = 0; i < this.path.length - 1; i++) {
      const a = this.path[i], b = this.path[i + 1];
      const len = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
      this.segLens.push(len); this.totalLen += len;
    }
    const dist = Math.hypot(dest.x - box.x, dest.z - box.z);
    this.duration = THREE.MathUtils.clamp(dist / 13, 20, 40);
    this.speed = this.totalLen / this.duration;
    this.travelled = 0; this.elapsed = 0;
    this.dest = dest; this.box = box; this.flying = true; this.sent++;
    if (this.plane) this.plane.visible = true;
    const name = CONTACTS[dest.key as keyof typeof CONTACTS].name;
    this.game.bus.emit('mission', { kind: 'start', id: 'paper-plane-post', text: `Plane away to ${name}` });
    this.game.hud.toast('PLANE AWAY!', `${free ? 'Free fold - ' : ''}Gliding to ${name}, reply in about ${Math.round(this.duration)} s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(box.x, 2, box.z) });
  }

  private cancel() {
    this.flying = false; if (this.plane) this.plane.visible = false;
    this.dest = null; this.box = null;
    this.game.bus.emit('mission', { kind: 'abandon', id: 'paper-plane-post' });
    this.setHud('');
  }

  private arrive() {
    const dest = this.dest;
    this.flying = false; if (this.plane) this.plane.visible = false;
    this.dest = null; this.box = null;
    if (!dest) return;
    this.game.bus.emit('mission', { kind: 'pass', id: 'paper-plane-post' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
    void this.deliver(dest);
  }

  private async deliver(dest: Dest) {
    const roll = Math.random();
    const kind: 'cash' | 'free' | 'rival' = roll < 0.5 ? 'cash' : roll < 0.8 ? 'free' : 'rival';
    const name = CONTACTS[dest.key as keyof typeof CONTACTS].name;
    const lines = kind === 'cash'
      ? [{ who: dest.key, text: `A paper plane just folded itself into my window - classic. Here, take your fee: ${PAY.job} dollars for the delivery.` }]
      : kind === 'free'
        ? [{ who: dest.key, text: 'Your plane arrived, folded beautifully. Tip from me: the next fold is on me. Free plane, no questions.' }]
        : [{ who: dest.key, text: 'Careful - I saw your rival watching the skyline near here, tracking that little plane. They know you are out here now. Move.' }];
    const d = (this.game as any).dialogue;
    if (d && typeof d.play === 'function') {
      try { await d.play(lines); } catch { /* dialogue busy */ }
      if (this.disposed) return;
    }
    if (kind === 'cash') {
      this.paid++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'paper plane delivery' });
      this.game.hud.toast('DELIVERY PAID', `+${PAY.job} dollars from ${name}`);
    } else if (kind === 'free') {
      this.freeNext = true;
      this.game.hud.toast('FREE PLANE TIP', `${name} folded the next one for you - free at any post box`);
    } else {
      this.rivalAt = dest; this.rivalUntil = this.game.time + 90;
      try { this.game.wanted.addHeat(50); } catch { /* wanted not ready */ }
      this.game.hud.toast('RIVAL SIGHTING', `${name} saw your rival - about half a star of heat`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private movePlane(dt: number) {
    this.travelled += this.speed * dt;
    this.elapsed += dt;
    let rem = Math.min(this.travelled, this.totalLen);
    let px = this.path[0].x, py = this.path[0].y, pz = this.path[0].z, yaw = 0, pitch = 0;
    for (let i = 0; i < this.segLens.length; i++) {
      const a = this.path[i], b = this.path[i + 1];
      if (rem <= this.segLens[i]) {
        const f = this.segLens[i] ? rem / this.segLens[i] : 0;
        px = a.x + (b.x - a.x) * f; py = a.y + (b.y - a.y) * f; pz = a.z + (b.z - a.z) * f;
        yaw = Math.atan2(b.x - a.x, b.z - a.z); pitch = Math.atan2(b.y - a.y, Math.hypot(b.x - a.x, b.z - a.z));
        break;
      }
      rem -= this.segLens[i]; px = b.x; py = b.y; pz = b.z;
      yaw = Math.atan2(b.x - a.x, b.z - a.z); pitch = Math.atan2(b.y - a.y, Math.hypot(b.x - a.x, b.z - a.z));
    }
    if (!this.plane) return;
    const wob = Math.sin(this.elapsed * 2.2) * 0.35;
    this.plane.position.set(px + Math.sin(this.elapsed * 1.7) * 0.3, py + wob * 0.25, pz);
    this.plane.rotation.set(-pitch * 0.7 + wob * 0.12, yaw, Math.sin(this.elapsed * 2.2) * 0.22);
    if (this.travelled >= this.totalLen) this.arrive();
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = BOXES.some((b) => (cam.x - b.x) ** 2 + (cam.z - b.z) ** 2 < 600 * 600);
    this.group.visible = camNear || this.flying;
    if (!this.group.visible) { this.setHud(''); return; }
    const near = this.nearest();
    if (!this.flying && !this.game.dead && !this.game.player.vehicle && near.d2 < 25) {
      (this.game as any).interact?.offer({
        id: 'paper-plane-post', x: near.box.x, y: 1, z: near.box.z, r: 5, priority: 3,
        label: this.freeNext ? 'Throw a free paper plane' : `Fold & throw a paper plane - ${PAY.petty} dollars`,
        act: () => this.throwPlane(near.box),
      });
    } else if (this.flying) {
      this.setHud(this.dest ? `Plane away to ${CONTACTS[this.dest.key as keyof typeof CONTACTS].name} - ${Math.max(0, Math.ceil(this.duration - this.elapsed))} s` : '');
    }
    if (this.flying) {
      this.movePlane(dt);
      if (this.dest) {
        this.blip.x = this.dest.x; this.blip.z = this.dest.z;
        this.blip.color = CONTACTS[this.dest.key as keyof typeof CONTACTS].color;
        this.game.frameBlips.push(this.blip);
      }
    } else if (near.d2 < 150 * 150) {
      this.blip.x = near.box.x; this.blip.z = near.box.z; this.blip.color = '#ffd23e';
      this.game.frameBlips.push(this.blip);
      if (!this.freeNext) this.setHud('');
    }
    if (this.rivalAt && this.game.time <= this.rivalUntil) {
      this.rivalBlip.x = this.rivalAt.x; this.rivalBlip.z = this.rivalAt.z;
      this.game.frameBlips.push(this.rivalBlip);
    } else this.rivalAt = null;
  }

  debug() {
    return {
      active: this.flying,
      visible: !!this.plane?.visible || this.group.visible,
      flying: this.flying,
      contact: this.dest?.key ?? '',
      remaining: this.flying ? Math.max(0, Math.ceil(this.duration - this.elapsed)) : 0,
      boxes: BOXES.length,
      sent: this.sent, paid: this.paid, freeNext: this.freeNext, rival: !!this.rivalAt,
    };
  }

  dispose() {
    this.disposed = true;
    this.flying = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    for (const h of this.rings) h.remove();
    this.hud?.remove();
    delete (this.game as any).paperPlanePost;
  }
}

function freeLabel(free: boolean): string {
  return free ? 'Next fold is free - tip earned' : `${PAY.petty} dollars to fold, ${PAY.job} dollars if paid`;
}
