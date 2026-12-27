/**
 * S592 - Alley Cat Rescue: feed, carry, rehome. Rust Docks cats live in the
 * colony Cats.ts built at (-369, 41) (verified in Cats.ts COLONIES); the
 * rescue cage itself now stands on the pavement north of street z = 0 at
 * (-424, -20) (rescue centre (-424, -12), show spot (-430, 2, -16)). This
 * feature reuses those instanced cats as-is:
 * feeding steers the cat's own wander state (mode/tx/tz/speed on game.cats)
 * behind the player for 90 s. One merged rescue cage + one SharedInst ring.
 * Feed for PAY.petty, rehome at the cage for PAY.job per cat. A fed cat the
 * player leaves >20 m away for 10 s wanders off and is lost.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';

const COLONY_X = -424, COLONY_Z = -12; // rescue centre, pavement north of street z = 0
const CAGE_X = -424, CAGE_Z = -20; // rescue cage, 8 m north of the centre, in the yard
const MAX_DIST = 600;
const FOLLOW_SECS = 90;
const FAR_DIST = 20, FAR_SECS = 10;
const FEED_RANGE = 3, CAGE_RANGE = 4;

interface Fed { idx: number; until: number; farT: number; }

function flatTint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex), count = n.getAttribute('position').count, a = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}

export class AlleyCatRescue implements System {
  static anchor = { x: COLONY_X, z: COLONY_Z, r: 120 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private fed: Fed[] = [];
  private rehomed = 0;
  private gy = 0.18;
  private disposed = false;
  private blip = { x: CAGE_X, z: CAGE_Z, color: '#ffc94d', size: 9 };

  constructor(private game: Game) {
    (game as any).alleyCatRescue = this;
    this.group.name = 'alley-cat-rescue';
    game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CAGE_X, CAGE_Z); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    this.load();
    this.buildCage();
    this.ring = inst.add('ring', { x: CAGE_X, y: this.gy + 0.06, z: CAGE_Z, scale: 3, color: 0xffc94d, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    game.bus.on('playerDied', () => { if (!this.disposed) { this.fed.length = 0; this.setHud(''); } });
  }

  private buildCage() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); parts.push(flatTint(g, hex));
    };
    const Y = this.gy;
    box(3.2, 0.18, 2.8, CAGE_X, Y + 0.09, CAGE_Z, 0x6a6f75); // slab
    box(3.4, 0.12, 3.0, CAGE_X, Y + 0.24, CAGE_Z, 0x8a5a3a); // deck
    // perimeter bars
    for (let x = CAGE_X - 1.5; x <= CAGE_X + 1.51; x += 0.38) {
      box(0.07, 1.15, 0.07, x, Y + 0.3 + 0.575, CAGE_Z - 1.25, 0x2e3136);
      box(0.07, 1.15, 0.07, x, Y + 0.3 + 0.575, CAGE_Z + 1.25, 0x2e3136);
    }
    for (let z = CAGE_Z - 0.85; z <= CAGE_Z + 0.86; z += 0.38) {
      box(0.07, 1.15, 0.07, CAGE_X - 1.5, Y + 0.875, z, 0x2e3136);
      box(0.07, 1.15, 0.07, CAGE_X + 1.5, Y + 0.875, z, 0x2e3136);
    }
    box(3.3, 0.09, 0.09, CAGE_X, Y + 1.5, CAGE_Z - 1.25, 0x9aa0a6);
    box(3.3, 0.09, 0.09, CAGE_X, Y + 1.5, CAGE_Z + 1.25, 0x9aa0a6);
    box(0.09, 0.09, 2.6, CAGE_X - 1.5, Y + 1.5, CAGE_Z, 0x9aa0a6);
    box(0.09, 0.09, 2.6, CAGE_X + 1.5, Y + 1.5, CAGE_Z, 0x9aa0a6);
    box(3.6, 0.1, 3.0, CAGE_X, Y + 1.62, CAGE_Z, 0x4a3a28); // roof
    box(1.1, 0.7, 0.9, CAGE_X - 0.9, Y + 0.65, CAGE_Z - 0.7, 0x7a4a2a); // shelter hut
    box(1.2, 0.08, 1.0, CAGE_X - 0.9, Y + 1.04, CAGE_Z - 0.7, 0x5a3820);
    // PropKit sign north of the cage (not a blank glowing plate).
    props.add(this.group, 'sign', { x: CAGE_X, z: CAGE_Z - 2.6, text: 'CAT RESCUE', color: 0xffc94d });
    for (const dx of [-0.7, 0.7]) {
      const bowl = new THREE.CylinderGeometry(0.24, 0.18, 0.1, 10);
      bowl.translate(CAGE_X + dx, Y + 0.35, CAGE_Z + 0.6); parts.push(flatTint(bowl, 0x3a7ab8));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.15 }));
    mesh.name = 'rescue-cage'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private catsAny(): any { return (this.game as any).cats ?? null; }

  private isRustCat(idx: number): boolean {
    const c = this.catsAny(); if (!c) return false;
    if (Array.isArray(c.colonyOf) || c.colonyOf) { const v = c.colonyOf?.[idx]; if (typeof v === 'number') return v === 2; }
    return idx >= 9 && idx < 14; // first colony 5 + pier 4 = Rust Docks 9..13
  }

  private catPos(idx: number): { x: number; z: number } | null {
    const c = this.catsAny(); if (!c) return null;
    const x = c.x?.[idx], z = c.z?.[idx];
    return Number.isFinite(x) && Number.isFinite(z) ? { x, z } : null;
  }

  private isFed(idx: number): boolean { return this.fed.some((f) => f.idx === idx); }

  private feed(idx: number) {
    if (this.disposed || this.isFed(idx)) return;
    const pos = this.catPos(idx); if (!pos) return;
    if (this.game.player.cash < PAY.petty) {
      this.game.hud.toast('NOT ENOUGH CASH', `Feeding costs ${PAY.petty} dollars`);
      return;
    }
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'alley cat feed' });
    this.fed.push({ idx, until: this.game.time + FOLLOW_SECS, farT: 0 });
    this.game.bus.emit('bark', { text: 'MEOW!', position: new THREE.Vector3(pos.x, this.gy + 0.4, pos.z), kind: 'meow' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(pos.x, 1, pos.z) });
    this.game.hud.toast('CAT FED', `It follows you for ${FOLLOW_SECS} s - lead it to the cage for ${PAY.job} dollars`);
  }

  private rehome() {
    if (this.disposed) return;
    let paid = 0;
    for (let i = this.fed.length - 1; i >= 0; i--) {
      const pos = this.catPos(this.fed[i].idx); if (!pos) continue;
      if (Math.hypot(pos.x - CAGE_X, pos.z - CAGE_Z) <= 8) { this.fed.splice(i, 1); paid++; }
    }
    if (paid <= 0) { this.game.hud.toast('CATS NOT AT THE CAGE', 'Lead the fed cats inside the ring first'); return; }
    for (let i = 0; i < paid; i++) this.game.bus.emit('cash', { amount: PAY.job, reason: 'alley cat rehomed' });
    this.rehomed += paid; this.save();
    this.game.bus.emit('bark', { text: 'PURR!', position: new THREE.Vector3(CAGE_X, this.gy + 0.4, CAGE_Z), kind: 'meow' });
    this.game.hud.toast('CATS REHOMED!', `+${PAY.job} dollars each - ${this.rehomed} rehomed so far`);
  }

  private load() { try { this.rehomed = Math.max(0, Number(JSON.parse(localStorage.getItem('havocbay-alley-cat-rescue') ?? '{}').rehomed) || 0); } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-alley-cat-rescue', JSON.stringify({ rehomed: this.rehomed })); } catch { /* private mode */ } }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.fed.length > 0; }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - COLONY_X, p.z - COLONY_Z) > MAX_DIST) {
      this.group.visible = false; this.setHud(''); return;
    }
    this.group.visible = true;
    const t = this.game.time;
    this.ring.set(CAGE_X, this.gy + 0.06, CAGE_Z, 3 + Math.sin(t * 3) * 0.25);
    this.ring.setColor(this.fed.length ? 0x3cdc5a : 0xffc94d);
    if (this.fed.length) this.game.frameBlips.push(this.blip);

    // Steer fed cats behind the player via Cats' own wander state; drop lost ones.
    const cats = this.catsAny();
    for (let i = this.fed.length - 1; i >= 0; i--) {
      const f = this.fed[i];
      const pos = this.catPos(f.idx);
      if (!pos || t > f.until) { this.fed.splice(i, 1); this.game.hud.toast('CAT GAVE UP', 'It waited too long and slipped away'); continue; }
      const dPlayer = Math.hypot(p.x - pos.x, p.z - pos.z);
      if (dPlayer > FAR_DIST) { f.farT += dt; if (f.farT >= FAR_SECS) { this.fed.splice(i, 1); this.game.hud.toast('CAT WANDERED OFF', 'It lost your scent and ran home'); continue; } }
      else f.farT = 0;
      if (!cats || !Array.isArray(cats.tx) && !cats.tx) continue;
      const slot = this.fed.indexOf(f);
      const back = 3.2 + slot * 0.9;
      const tx = p.x - Math.sin(this.game.player.facing) * back + Math.cos(this.game.player.facing) * ((slot % 2 === 0 ? 1 : -1) * 0.9);
      const tz = p.z - Math.cos(this.game.player.facing) * back + Math.sin(this.game.player.facing) * ((slot % 2 === 0 ? 1 : -1) * 0.9);
      const d = Math.hypot(tx - pos.x, tz - pos.z);
      cats.mode[f.idx] = 1; cats.tx[f.idx] = tx; cats.tz[f.idx] = tz;
      cats.speed[f.idx] = d > 12 ? 6.5 : d > 6 ? 4.5 : 2.2; cats.wait[f.idx] = 0;
    }

    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (onFoot) {
      const offer = (this.game as any).interact?.offer as ((o: any) => void) | undefined;
      if (offer) {
        let nearIdx = -1, nd = FEED_RANGE;
        for (let idx = 0; idx < 36; idx++) {
          if (!this.isRustCat(idx) || this.isFed(idx)) continue;
          if (cats && cats.befriended === idx && t < (cats.followUntil ?? 0)) continue;
          const pos = this.catPos(idx); if (!pos) continue;
          const d = Math.hypot(p.x - pos.x, p.z - pos.z);
          if (d < nd) { nd = d; nearIdx = idx; }
        }
        if (nearIdx >= 0) {
          offer({ id: `alley-cat-feed-${nearIdx}`, x: this.catPos(nearIdx)!.x, y: 1, z: this.catPos(nearIdx)!.z, r: FEED_RANGE + 0.5, priority: 4,
            label: `Feed alley cat - ${PAY.petty} dollars`, act: () => this.feed(nearIdx) });
        }
        if (Math.hypot(p.x - CAGE_X, p.z - CAGE_Z) < CAGE_RANGE + 0.5) {
          offer({ id: 'alley-cat-cage', x: CAGE_X, y: 1, z: CAGE_Z, r: CAGE_RANGE, priority: 4,
            label: this.fed.length ? `Rehome ${this.fed.length} cat${this.fed.length === 1 ? '' : 's'} - ${PAY.job} dollars each` : 'Rescue cage - feed alley cats, then lead them here',
            act: () => (this.fed.length ? this.rehome() : this.game.hud.toast('RESCUE CAGE', `Feed alley cats for ${PAY.petty} dollars, then lead them here for ${PAY.job} dollars each`)) });
        }
      }
    }
    const left = this.fed.length ? Math.max(0, Math.ceil(Math.min(...this.fed.map((f) => f.until - t)))) : 0;
    this.setHud(this.fed.length
      ? `CAT RESCUE: ${this.fed.length} following - ${left} s left - lead them to the cage`
      : Math.hypot(p.x - CAGE_X, p.z - CAGE_Z) < 30 ? `CAT RESCUE: feed alley cats (${PAY.petty} dollars) - cage pays ${PAY.job} dollars each` : '');
  }

  debug() {
    return { active: this.fed.length > 0 || this.group.visible, visible: this.group.visible, following: this.fed.length, rehomed: this.rehomed };
  }

  dispose() {
    this.disposed = true;
    this.fed.length = 0;
    this.ring?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null; this.lastHud = '';
    delete (this.game as any).alleyCatRescue;
  }
}
