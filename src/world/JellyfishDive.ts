/**
 * S657 - Jellyfish Night Dive: 20:00-05:00, launch from the dive dock at the north-east corner of the deck
 * (284, 593, deck y 2) and thread 5 glowing hoops through the jellyfish swarm around
 * (262, 700) in 4 minutes. Sting divers (at most 4) each nudge you back 5 m
 * once per dive. Works on foot / swimming or aboard the submersible (it
 * drives the player body, so ring checks read the player position either
 * way). Never rebuilds the JellyfishBloom swarm - it only asks it to show
 * via start() when present. Finishing pays PAY.gig.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const DOCK = { x: 284, z: 593 }; // north-east corner of the deck (deck y 2): at (293, 622) it stood in the east stall
const DECK_Y = 2;
const SWARM = { x: 262, z: 700 };
const DIVE_S = 240;
const N_RINGS = 5;
const N_PEDS = 4;
const STING_RANGE = 4.2;
const RING_RANGE = 4.5;
const MAX_CAM = 600;
const RING_COLOURS = [0x33e0ff, 0xff5fd0, 0x2effc8, 0x9a6bff, 0xff9a3d];

interface Ped { model: CharacterModel; x: number; z: number; y: number; phase: number; stung: boolean; }

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return paint(g, hex);
}
function cyl(x: number, y: number, z: number, r0: number, r1: number, h: number, hex: number, seg = 10): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r1, r0, h, seg);
  g.translate(x, y, z);
  return paint(g, hex);
}

export class JellyfishDive implements System {
  static anchor = { x: DOCK.x, z: DOCK.z, r: 180 };
  private group = new THREE.Group();
  private disposed = false;
  private hoops: InstHandle[] = [];
  private dockRing!: InstHandle;
  private beaconMat!: THREE.MeshStandardMaterial;
  private beacon!: THREE.Mesh;
  private peds: Ped[] = [];
  private ringX = new Float32Array(N_RINGS);
  private ringY = new Float32Array(N_RINGS);
  private ringZ = new Float32Array(N_RINGS);
  private blip: Blip = { x: DOCK.x, z: DOCK.z, color: '#33e0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private elapsed = 0;
  private diving = false;
  private ringIndex = 0;
  private left = 0;
  private stings = 0;
  private best = 0;
  private announcedClosed = false;
  private tmp = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).jellyfishDive = this;
    this.group.name = 'jellyfish-dive';
    game.gfx.scene.add(this.group);
    this.loadBest();
    // Hoop course: a weaving line south into the bloom ellipse (262,700).
    const xs = [262, 204, 312, 224, 262];
    const zs = [656, 680, 702, 726, 744];
    for (let i = 0; i < N_RINGS; i++) {
      this.ringX[i] = xs[i]; this.ringZ[i] = zs[i];
      this.ringY[i] = this.waterY(xs[i], zs[i]) + 0.9;
      const h = inst.add('hoopThick', { x: xs[i], y: this.ringY[i], z: zs[i], scale: 3.2, color: RING_COLOURS[i], owner: this.group });
      h.setVisible(false);
      this.hoops.push(h);
    }
    this.dockRing = inst.add('ring', { x: DOCK.x, y: DECK_Y + 0.1, z: DOCK.z, scale: 3.2, color: 0x33e0ff, owner: this.group });
    this.buildDock();
    this.buildPeds();
    try {
      const host = game.hud?.region('bc');
      if (host) {
        const d = document.createElement('div');
        d.style.cssText = 'padding:4px 12px;font:700 16px Rajdhani,sans-serif;color:#bffcff;background:rgba(2,30,38,.72);border:1px solid rgba(80,240,255,.55);border-radius:8px;display:none;pointer-events:none;text-align:center;letter-spacing:.04em;';
        host.appendChild(d); this.hud = d;
      }
    } catch { /* HUD optional */ }
    const phone: any = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try { phone.registerApp({ key: 'jellydive', name: 'JELLY DIVE', glyph: 'J', bg: '#0b5f73', rows: () => [
        { t: 'Jellyfish Night Dive', s: this.diving ? `Ring ${this.ringIndex + 1}/${N_RINGS} - ${Math.ceil(this.left)}s` : (this.isNight() ? 'Open 20:00-05:00 - dive dock (284, 593, by the entrance)' : 'Closed - opens 20:00'), c: '#33e0ff' },
        { t: 'Start a dive', s: `${N_RINGS} rings - ${DIVE_S / 60} min - ${PAY.gig} dollars`, act: () => this.startDive() },
      ] }); } catch { /* phone optional */ }
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.diving) this.endDive(false, 'caught by the tide'); });
  }

  private waterY(x: number, z: number): number {
    try { const w = this.game.city.waterLevel(x, z); if (typeof w === 'number' && Number.isFinite(w)) return w; } catch { /* fallback */ }
    return -0.6;
  }
  private isNight(): boolean { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 5; }
  private loadBest() { try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-jellydive') ?? '{}').best) || 0; } catch { /* first run */ } }
  private saveBest() { try { localStorage.setItem('havocbay-jellydive', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }

  private buildDock() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(box(0, 0.4, 0, 7, 0.8, 3.2, 0x51606c));
    parts.push(box(0, 1.15, 0, 7, 0.22, 0.4, 0xffd23f));
    for (const sx of [-3.2, 3.2]) for (const sz of [-1.3, 1.3]) parts.push(cyl(sx, 0, sz, 0.22, 0.22, 2.6, 0x8a97a5, 8));
    parts.push(box(0, 3.4, -1.3, 0.3, 2.6, 0.3, 0x6b7a88));
    parts.push(box(-1.6, 4.6, -1.3, 3.6, 0.35, 0.35, 0xd86a2a));
    parts.push(box(0, 4.9, -1.3, 2.4, 0.5, 0.25, 0x12384a));
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    if (!geo) return;
    parts.forEach((g) => g.dispose());
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35 }));
    mesh.name = 'jellyfish-dive-dock';
    mesh.position.set(DOCK.x, DECK_Y, DOCK.z);
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
    this.beaconMat = mats.unique({ color: 0x33e0ff, emissive: 0x33e0ff, emissiveIntensity: 2.2 });
    this.beacon = new THREE.Mesh(new THREE.SphereGeometry(0.34, 10, 8), this.beaconMat);
    this.beacon.position.set(DOCK.x, DECK_Y + 5.3, DOCK.z - 1.3);
    this.beacon.castShadow = false;
    this.group.add(this.beacon);
  }

  private buildPeds() {
    // One sting diver between consecutive rings, drifting just off the line.
    for (let i = 0; i < N_PEDS; i++) {
      const x = (this.ringX[i] + this.ringX[i + 1]) / 2 + (i % 2 ? 7 : -7);
      const z = (this.ringZ[i] + this.ringZ[i + 1]) / 2 + 4;
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.31 + i * 0.13));
      m.object.position.set(x, this.waterY(x, z) + 0.25, z);
      m.object.rotation.y = Math.PI * 0.5;
      m.object.visible = false;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.peds.push({ model: m, x, z, y: this.waterY(x, z) + 0.25, phase: i * 1.7, stung: false });
    }
  }

  private startDive() {
    if (this.diving || this.disposed || !this.isNight()) return;
    if (this.game.player.vehicle || this.game.dead) return;
    this.diving = true; this.ringIndex = 0; this.left = DIVE_S; this.stings = 0;
    for (const p of this.peds) { p.stung = false; p.model.object.visible = true; }
    for (const h of this.hoops) h.setVisible(true);
    // Show the real swarm through the dive, without rebuilding it.
    try { (this.game as any).jellyfishBloom?.start?.(); } catch { /* bloom may be streamed out */ }
    try { const sub: any = (this.game as any).submersible; if (sub?.diving) { /* rings read player pos, which the sub drives */ } } catch { /* no sub */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'jellyfish-dive', text: `Thread ${N_RINGS} glowing rings in the swarm` });
    this.game.bus.emit('toast', { big: 'JELLYFISH NIGHT DIVE', small: `Thread ${N_RINGS} rings - sting divers will shove you back` });
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.tmp.set(DOCK.x, DECK_Y + 1, DOCK.z) });
  }

  private completeRing() {
    if (!this.diving || this.ringIndex >= N_RINGS) return;
    const n = this.ringIndex + 1;
    this.hoops[this.ringIndex].setColor(0x3cdc5a);
    this.game.bus.emit('toast', { big: `RING ${n}/${N_RINGS}`, small: n < N_RINGS ? 'Glow on - to the next hoop' : 'Swarm cleared!' });
    this.game.shake = Math.max(this.game.shake ?? 0, 0.006);
    this.ringIndex++;
    if (this.ringIndex >= N_RINGS) this.endDive(true, '');
  }

  private sting(ped: Ped) {
    if (ped.stung) return;
    ped.stung = true; this.stings++;
    const p = this.game.player.position;
    const dx = p.x - ped.x, dz = p.z - ped.z;
    const d = Math.hypot(dx, dz) || 1;
    const nx = dx / d, nz = dz / d;
    // Nudge 5 m away from the sting diver (sub position if aboard, else player).
    try {
      const sub: any = (this.game as any).submersible;
      if (sub?.diving && sub.position) { sub.position.x = p.x + nx * 5; sub.position.z = p.z + nz * 5; return; }
    } catch { /* no sub */ }
    this.tmp.set(p.x + nx * 5, p.y, p.z + nz * 5);
    try { this.game.player.teleport(this.tmp); } catch { this.game.player.position.copy(this.tmp); }
    this.game.shake = Math.max(this.game.shake ?? 0, 0.012);
    this.game.bus.emit('toast', { big: 'STUNG!', small: 'Shoved 5 m back - keep going' });
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.35, position: this.tmp.set(ped.x, 1, ped.z) });
  }

  private endDive(ok: boolean, why: string) {
    if (!this.diving) return;
    this.diving = false;
    for (const h of this.hoops) { h.setVisible(false); h.setColor(RING_COLOURS[this.hoops.indexOf(h)]); }
    for (const p of this.peds) p.model.object.visible = false;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'jellyfish night dive' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'jellyfish-dive' });
      this.game.bus.emit('toast', { big: `DIVE COMPLETE +${PAY.gig} DOLLARS`, small: this.stings ? `Finished with ${this.stings} sting${this.stings > 1 ? 's' : ''}` : 'Clean run - no stings!' });
      if (this.stings < this.best || this.best === 0) { this.best = this.stings; this.saveBest(); }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'jellyfish-dive' });
      this.game.bus.emit('toast', { big: 'DIVE OVER', small: why || `Out of time - ${this.ringIndex}/${N_RINGS} rings` });
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    this.elapsed += dt;
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - SWARM.x, cam.z - SWARM.z);
    this.group.visible = camDist <= MAX_CAM;
    if (camDist > MAX_CAM) { this.setHud(''); return; }
    const inter: any = (this.game as any).interact;
    const p = this.game.player.position;
    const night = this.isNight();
    const beaconPulse = 1.6 + Math.sin(this.elapsed * 3.2) * 1.1;
    if (this.beaconMat) this.beaconMat.emissiveIntensity = this.diving || night ? beaconPulse : 0.25;

    if (!this.diving) {
      this.announcedClosed = false;
      for (const h of this.hoops) h.setVisible(false);
      const nearDock = Math.hypot(p.x - DOCK.x, p.z - DOCK.z) < 10;
      if (nearDock && !this.game.player.vehicle && !this.game.dead) {
        if (night) {
          if (inter) inter.offer({ id: 'jellyfish-dive', x: DOCK.x, y: DECK_Y + 1, z: DOCK.z, r: 8, priority: 5, label: `Start night dive - ${N_RINGS} rings - ${PAY.gig} dollars`, act: () => this.startDive() });
          this.setHud(`JELLYFISH NIGHT DIVE - ${N_RINGS} rings, ${DIVE_S / 60} min, ${PAY.gig} dollars`);
          this.blip.x = DOCK.x; this.blip.z = DOCK.z; this.blip.color = '#33e0ff';
          if (Math.hypot(p.x - DOCK.x, p.z - DOCK.z) < 150) this.game.frameBlips.push(this.blip);
        } else {
          this.setHud('JELLYFISH NIGHT DIVE - opens 20:00');
        }
      } else this.setHud('');
      return;
    }

    // Active dive.
    this.left -= dt;
    if (this.left <= 0) { this.endDive(false, ''); return; }
    const rx = this.ringX[this.ringIndex], ry = this.ringY[this.ringIndex], rz = this.ringZ[this.ringIndex];
    const pulse = 3.2 + Math.sin(this.elapsed * 3.4) * 0.35;
    this.hoops[this.ringIndex].set(rx, ry + Math.sin(this.elapsed * 1.4) * 0.25, rz, pulse, Math.atan2(p.x - rx, p.z - rz));
    this.blip.x = rx; this.blip.z = rz; this.blip.color = '#33e0ff';
    this.game.frameBlips.push(this.blip);
    this.setHud(`JELLYFISH DIVE ${this.ringIndex + 1}/${N_RINGS} - ${Math.ceil(this.left)}s${this.stings ? ` - STINGS ${this.stings}` : ''}`);
    // Threading by proximity (swim or sub - both drive player.position),
    // plus a hold-free tap offer for phones.
    const dRing = Math.hypot(p.x - rx, p.z - rz);
    if (dRing < RING_RANGE && Math.abs(p.y - ry) < 3.5) this.completeRing();
    else if (inter && dRing < 9 && !this.game.player.vehicle) {
      inter.offer({ id: 'jellyfish-ring', x: rx, y: ry, z: rz, r: 9, priority: 7, label: `Thread ring ${this.ringIndex + 1}/${N_RINGS} (${Math.ceil(this.left)}s)`, act: () => this.completeRing() });
    }
    // Sting divers bob and shove once each.
    if (camDist < 160) {
      for (const ped of this.peds) {
        if (!ped.model.object.visible) continue;
        ped.model.object.position.set(ped.x, ped.y + Math.sin(this.elapsed * 1.6 + ped.phase) * 0.18, ped.z);
        ped.model.object.rotation.y += dt * 0.35;
        try { ped.model.update(dt); } catch { /* model still loading */ }
        if (!ped.stung && Math.hypot(p.x - ped.x, p.z - ped.z) < STING_RANGE && Math.abs(p.y - ped.y) < 3.5) this.sting(ped);
      }
    }
  }

  busy(): boolean { return this.diving; }

  debug() {
    return { active: this.diving, visible: this.group.visible, ring: this.ringIndex, rings: N_RINGS, left: Math.max(0, Math.round(this.left)), stings: this.stings, night: this.isNight(), tod: +this.game.gfx.timeOfDay.toFixed(2), bloom: !!(this.game as any).jellyfishBloom, sub: !!(this.game as any).submersible };
  }

  dispose() {
    this.disposed = true;
    if (this.diving) { this.diving = false; for (const h of this.hoops) h.setVisible(false); }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    if (this.beaconMat) this.beaconMat.dispose();
    for (const h of this.hoops) h.remove();
    this.dockRing.remove();
    if (this.hud) { this.hud.remove(); this.hud = null; }
    delete (this.game as any).jellyfishDive;
  }
}
