/**
 * S1266 - Mermaid Rescue. Hours 17:00-23:00 at the surf off (320, 700):
 * a hold offer starts a 4-minute rescue of 4 blipped mermaids, in order.
 * Hold 1.5 s at each to pull her clear of the surf (PAY.petty each, and a
 * finish under 40 s pays a double bonus on top of PAY.big). A rogue wave
 * every 25 s pushes the next mermaid out and a pull mid-wave costs 10 s;
 * a tide ped drags the next mermaid seaward - caught within 3 m costs 10 s.
 * Boats / SeaLife are probed with `?.`; without them a merged mermaid kit
 * from mats carries the show. Perf: 4 mermaid meshes, one ped, one blip,
 * one 1 Hz wave check, skip outside hours or on land.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { terrainHeight } from '../world/Layout';

const CX = 320, CZ = 700;
const NEAR = 340;
const RUN = 240;
const WAVE_EVERY = 25;
const WAVE_RING = 3;
const PENALTY = 10;
const FAST_BONUS = 40;

const NAMES = ['Lia', 'Nia', 'Mira', 'Tessa'];
const TAILS = [0x2f9e6e, 0x8e44ad, 0xc0392b, 0x2a6fd8];
const HAIRS = [0x6b3a1f, 0x222222, 0xd8a34a, 0x9a3a6b];
const SPOTS: { x: number; z: number }[] = [
  { x: 296, z: 692 }, { x: 310, z: 706 }, { x: 330, z: 718 }, { x: 346, z: 730 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff): THREE.BufferGeometry {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(g.toNonIndexed(), hex);
}
function groundY(x: number, z: number): number {
  try { return Math.max(terrainHeight(x, z), -0.6); } catch { return -0.6; }
}

interface Mermaid {
  mesh: THREE.Mesh;
  x: number; z: number;
  state: 0 | 1 | 2; // waiting, swimming ashore, rescued
  swimT: number;
  phase: number;
  dragged: boolean;
}

export class MermaidRescue implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private shore = new THREE.Group(); // lantern posts, buoys, rope line: 17:00-23:00 only
  private homeRing!: InstHandle;
  private targetRing!: InstHandle;
  private waveRing!: InstHandle;
  private foam!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff9ee0', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private resolving = false;
  private idx = 0;
  private left = 0;
  private elapsed = 0;
  private earned = 0;
  private runs = 0;
  private waveCd = WAVE_EVERY;
  private waveRingT = 0;
  private catchCd = 0;
  private acc = 0;
  private mermaids: Mermaid[] = [];
  private ped: CharacterModel | null = null;
  private pedTarget = 0;
  private pedDwell = 0;
  private pedDragCd = 0;
  private waveDragged = false;

  constructor(private game: Game) {
    (game as any).mermaidRescue = this;
    this.group.name = 'mermaid-rescue';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.shore.name = 'mermaid-shore';
    this.shore.visible = false;
    this.group.add(this.shore);
    this.buildShore();
    this.buildRaft();
    this.buildMermaids();
    this.homeRing = inst.add('ring', { x: CX, y: 0.1, z: CZ, scale: 4, color: 0xff9ee0, owner: this.group });
    this.targetRing = inst.add('ring', { x: CX, y: 0.1, z: CZ, scale: 2.4, color: 0xff9ee0, owner: this.group, visible: false });
    this.waveRing = inst.add('ring', { x: CX, y: 0.15, z: CZ, scale: 6, color: 0xffffff, owner: this.group, visible: false });
    this.foam = inst.add('disc', { x: CX, y: 0.12, z: CZ, scale: 5, color: 0xeaf6ff, owner: this.group, visible: false });
    this.spawnPed();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd6f2;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'You went down'); });
    // Optional hooks only - the rescue must work without them.
    void (this.game as any).boats;
    void (this.game as any).seaLife;
  }

  private buildShore() {
    const parts: THREE.BufferGeometry[] = [];
    // Rescue lantern posts, driftwood rails, buoys and a shore rope line.
    for (const dx of [-26, -9, 9, 26]) {
      parts.push(part(new THREE.CylinderGeometry(0.09, 0.11, 3.2, 6), CX + dx, groundY(CX + dx, 664) + 1.6, 664, 0, 0, 0, 0x5a4632));
      parts.push(part(new THREE.SphereGeometry(0.22, 10, 8), CX + dx, groundY(CX + dx, 664) + 3.3, 664, 0, 0, 0, 0xffd23f));
      parts.push(part(new THREE.CylinderGeometry(0.3, 0.3, 0.12, 10), CX + dx, groundY(CX + dx, 664) + 3.05, 664, 0, 0, 0, 0x8e44ad));
    }
    for (const dx of [-18, -3, 12, 24]) {
      parts.push(part(new THREE.CylinderGeometry(0.35, 0.35, 0.55, 10), CX + dx, groundY(CX + dx, 668) + 0.27, 668, 0, 0, 0, dx % 2 ? 0xc0392b : 0xffffff));
      parts.push(part(new THREE.CylinderGeometry(0.08, 0.08, 0.9, 6), CX + dx, groundY(CX + dx, 668) + 0.9, 668, 0, 0, 0, 0x333333));
    }
    for (let k = 0; k < 5; k++) {
      parts.push(part(new THREE.BoxGeometry(0.12, 0.9, 0.12), CX - 28 + k * 14, groundY(CX - 28 + k * 14, 676) + 0.45, 676, 0.12, 0, 0, 0x8a6a40));
      parts.push(part(new THREE.BoxGeometry(0.1, 0.08, 6), CX - 28 + k * 14, groundY(CX - 28 + k * 14, 676) + 0.95, 679, 0, 0, 0, 0xd8c9a8));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.shore.add(mesh);
  }

  /** Wooden raft at (CX, CZ) on the water (-0.6): always there, the posts are not. */
  private buildRaft() {
    const parts: THREE.BufferGeometry[] = [];
    const y = -0.45;
    for (let i = 0; i < 9; i++) {
      const tone = i % 2 ? 0x8a6a40 : 0x9c7d52;
      parts.push(part(new THREE.BoxGeometry(9.6, 0.18, 0.62), CX, y, CZ - 2.5 + i * 0.62, 0, 0, 0, tone));
    }
    for (const dz of [-2.75, 2.75]) parts.push(part(new THREE.BoxGeometry(9.9, 0.22, 0.22), CX, y + 0.08, CZ + dz, 0, 0, 0, 0x5a4632));
    for (const dx of [-4.4, 4.4]) parts.push(part(new THREE.BoxGeometry(0.22, 0.3, 5.7), CX + dx, y - 0.05, CZ, 0, 0, 0, 0x5a4632));
    parts.push(part(new THREE.CylinderGeometry(0.3, 0.3, 0.7, 10), CX - 3.4, y + 0.35, CZ + 1.6, 0, 0, 0, 0xc0392b));
    parts.push(part(new THREE.CylinderGeometry(0.3, 0.3, 0.7, 10), CX + 3.4, y + 0.35, CZ - 1.6, 0, 0, 0, 0xffffff));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.name = 'mermaid-raft';
    this.group.add(mesh);
  }

  private mermaidGeometry(tail: number, hair: number): THREE.BufferGeometry | null {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.SphereGeometry(0.34, 10, 8).scale(1, 1.25, 0.72), 0, 1.15, 0, 0, 0, 0, 0xf2c9a8)); // torso
    parts.push(part(new THREE.SphereGeometry(0.19, 10, 8), 0, 1.72, 0, 0, 0, 0, 0xf2c9a8)); // head
    parts.push(part(new THREE.SphereGeometry(0.21, 10, 8).scale(1, 1.25, 1), 0, 1.8, -0.03, 0.25, 0, 0, hair)); // hair
    parts.push(part(new THREE.ConeGeometry(0.16, 0.7, 6), 0.34, 1.2, 0, 0, 0, -0.9, 0xf2c9a8)); // arms
    parts.push(part(new THREE.ConeGeometry(0.16, 0.7, 6), -0.34, 1.2, 0, 0, 0, 0.9, 0xf2c9a8));
    parts.push(part(new THREE.ConeGeometry(0.26, 1.05, 8).scale(1, 1, 0.6), 0, 0.42, 0, Math.PI, 0, 0, tail)); // tail
    for (const s of [-1, 1]) parts.push(part(new THREE.BoxGeometry(0.55, 0.08, 0.3).rotateZ(s * 0.35).translate(s * 0.26, -0.05, 0), 0, 0, 0, 0, 0, 0, tail)); // fin
    parts.push(part(new THREE.TorusGeometry(0.24, 0.035, 6, 12), 0, 1.05, 0.22, 0.3, 0, 0, 0xffd23f)); // necklace
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    return geo;
  }

  private buildMermaids() {
    for (let i = 0; i < SPOTS.length; i++) {
      const geo = this.mermaidGeometry(TAILS[i], HAIRS[i]);
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6 }));
      mesh.castShadow = false;
      mesh.position.set(SPOTS[i].x, groundY(SPOTS[i].x, SPOTS[i].z), SPOTS[i].z);
      mesh.visible = false;
      this.group.add(mesh);
      this.mermaids.push({ mesh, x: SPOTS[i].x, z: SPOTS[i].z, state: 0, swimT: 0, phase: i * 1.37, dragged: false });
    }
  }

  private spawnPed() {
    const m = new CharacterModel(MODELS.woman);
    m.applyLook(randomLook('beach', true, () => 0.61));
    m.object.position.set(CX - 24, groundY(CX - 24, 668), 668);
    m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
    this.group.add(m.object);
    this.ped = m;
  }

  private inSurf(): boolean {
    const p = this.game.player.position;
    if (this.game.player.vehicle) return true;
    try { return this.game.city.isWater(p.x, p.z); } catch { return false; }
  }

  private startRun() {
    if (this.live || this.disposed || this.game.dead || !this.inSurf()) return;
    this.live = true; this.resolving = false; this.idx = 0;
    this.left = RUN; this.elapsed = 0; this.earned = 0;
    this.waveCd = WAVE_EVERY; this.waveRingT = 0; this.catchCd = 0; this.pedDragCd = 0; this.waveDragged = false;
    this.pedTarget = 0; this.pedDwell = 0;
    for (const m of this.mermaids) {
      m.state = 0; m.swimT = 0; m.dragged = false;
      m.x = SPOTS[this.mermaids.indexOf(m)].x; m.z = SPOTS[this.mermaids.indexOf(m)].z;
      m.mesh.visible = true;
    }
    if (this.ped) this.ped.object.position.set(CX - 24, groundY(CX - 24, 668), 668);
    this.game.bus.emit('mission', { kind: 'start', id: 'mermaid-rescue', text: 'Mermaid Rescue: pull 4 mermaids ashore in 4 minutes' });
    this.game.hud.toast('MERMAID RESCUE', 'Hold 1.5 s at each blip - mind the rogue waves and the tide ped');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private pull() {
    if (!this.live || this.resolving || this.idx >= this.mermaids.length) return;
    this.resolving = true;
    const m = this.mermaids[this.idx];
    m.state = 1; m.swimT = 0;
    let note = 'clear of the surf';
    if (this.waveRingT > 0) {
      this.left = Math.max(0, this.left - PENALTY);
      note = 'pulled mid-wave - -10 seconds';
    }
    this.earned += PAY.petty;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'mermaid rescue: ' + NAMES[this.idx] });
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'mermaid-rescue', text: NAMES[this.idx] + ' ashore' });
    this.game.hud.toast(NAMES[this.idx].toUpperCase() + ' ASHORE', `+${PAY.petty} dollars - ${note}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(m.x, 1, m.z) });
    this.resolving = false;
    this.idx++;
    if (this.idx >= this.mermaids.length) this.endRun(true, 'All four mermaids ashore');
  }

  private endRun(done: boolean, why: string) {
    if (!this.live) return;
    this.live = false;
    for (const m of this.mermaids) m.mesh.visible = false;
    this.targetRing.setVisible(false);
    this.waveRing.setVisible(false);
    this.foam.setVisible(false);
    if (done) {
      this.runs++;
      let bonus = 0;
      if (this.elapsed < FAST_BONUS) bonus = PAY.petty * 4;
      if (bonus > 0) this.game.bus.emit('cash', { amount: bonus, reason: 'mermaid rescue speed bonus' });
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'Mermaid Rescue complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'mermaid-rescue' });
      this.game.hud.toast('ALL RESCUED', bonus > 0
        ? `Under 40 seconds - speed bonus +${bonus} dollars, finish +${PAY.big} dollars`
        : `All 4 mermaids ashore - +${PAY.big} dollars (kept ${this.earned} on the way)`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'mermaid-rescue' });
      this.game.hud.toast('RESCUE OVER', `${why} - kept ${this.earned} dollars`);
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private patrolPed(dt: number) {
    const m = this.ped;
    if (!m) return;
    let tx = CX - 24, tz = 668;
    if (this.live && this.idx < this.mermaids.length) {
      const next = this.mermaids[this.idx];
      tx = next.x; tz = next.z;
    }
    if (this.pedDwell > 0) {
      this.pedDwell -= dt;
      m.object.rotation.y = Math.atan2(CX - m.object.position.x, CZ - m.object.position.z);
      m.update(dt);
      return;
    }
    const dx = tx - m.object.position.x, dz = tz - m.object.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) {
      this.pedDwell = 1.4;
      m.play('idle', 0.1);
      if (this.live && this.idx < this.mermaids.length && this.pedDragCd <= 0) {
        const next = this.mermaids[this.idx];
        if (!next.dragged) { next.dragged = true; next.z += 7; this.pedDragCd = 8; this.game.hud.toast('THE TIDE PED', NAMES[this.idx] + ' dragged further out - chase her down'); }
      }
      m.update(dt);
      return;
    }
    const step = Math.min(dist, 2.6 * dt);
    m.object.position.x += (dx / dist) * step;
    m.object.position.z += (dz / dist) * step;
    m.object.position.y = groundY(m.object.position.x, m.object.position.z);
    m.object.rotation.y = Math.atan2(dx, dz);
    m.update(dt);
  }

  private animateMermaids(dt: number) {
    for (const m of this.mermaids) {
      if (m.state === 2 || !m.mesh.visible) continue;
      if (m.state === 1) {
        m.swimT += dt / 1.2;
        const t = Math.min(1, m.swimT);
        m.mesh.position.x = m.x;
        m.mesh.position.z = m.z - t * 16;
        m.mesh.position.y = groundY(m.x, m.z - t * 16) + 0.15 + Math.sin(this.game.time * 6 + m.phase) * 0.08;
        m.mesh.rotation.y = Math.PI;
        if (t >= 1) { m.state = 2; m.mesh.visible = false; }
        continue;
      }
      m.mesh.position.set(m.x, groundY(m.x, m.z) + 0.12 + Math.sin(this.game.time * 2.2 + m.phase) * 0.1, m.z);
      m.mesh.rotation.y = Math.sin(this.game.time * 0.8 + m.phase) * 0.3;
      m.mesh.rotation.z = Math.sin(this.game.time * 2.2 + m.phase) * 0.06;
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.homeRing.setVisible(near && !this.live);
    if (!near) { this.setHud(''); return; }
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= 17 && hour < 23;
    // Posts and figures only 17:00-23:00 (or while a rescue is running); the raft stays.
    const showFig = open || this.live;
    this.shore.visible = showFig;
    if (this.ped) this.ped.object.visible = showFig;
    if (this.ped && showFig && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 14400) this.patrolPed(dt);
    if (this.pedDragCd > 0) this.pedDragCd -= dt;
    const p = this.game.player.position;
    if (!this.live) {
      if (open && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 196 && this.inSurf()) {
        (this.game as any).interact?.offer({ id: 'mermaid-rescue-start', x: CX, y: 1, z: CZ, r: 14, priority: 4, hold: 1.5, vehicleOk: true,
          label: `Start mermaid rescue - 4 mermaids, finish pays ${PAY.big} dollars`, act: () => this.startRun() });
      } else if (!open && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 196) {
        (this.game as any).interact?.offer({ id: 'mermaid-rescue-closed', x: CX, y: 1, z: CZ, r: 14, priority: 2,
          label: 'Mermaids surface 17:00-23:00', act: () => this.game.hud.toast('TIDE RESTING', 'Mermaid rescues run 17:00-23:00') });
      }
      return;
    }
    this.left -= dt;
    this.elapsed += dt;
    if (this.left <= 0) { this.endRun(false, 'The tide took them'); return; }
    // 1 Hz wave check.
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      if (this.waveRingT <= 0) {
        this.waveCd -= 1;
        if (this.waveCd <= 0) {
          this.waveCd = WAVE_EVERY; this.waveRingT = WAVE_RING; this.waveDragged = false;
          if (this.idx < this.mermaids.length && !this.mermaids[this.idx].dragged) {
            this.mermaids[this.idx].z += 5; this.mermaids[this.idx].dragged = true; this.waveDragged = true;
          }
          this.game.hud.toast('ROGUE WAVE', 'Pulling now costs 10 seconds - wait it out or take the hit');
          (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/splash_001.ogg', { volume: 0.55, position: new THREE.Vector3(CX, 1, CZ) });
        }
      }
    }
    if (this.waveRingT > 0) this.waveRingT -= dt;
    if (this.catchCd > 0) this.catchCd -= dt;
    const cur = this.mermaids[this.idx];
    if (!cur) return;
    this.animateMermaids(dt);
    this.blip.x = cur.x; this.blip.z = cur.z;
    this.game.frameBlips.push(this.blip);
    this.targetRing.set(cur.x, 0.12, cur.z, 2.4 + Math.sin(this.game.time * 4) * 0.25);
    this.targetRing.setColor(this.waveRingT > 0 ? 0xff4444 : 0xff9ee0);
    this.targetRing.setVisible(true);
    if (this.waveRingT > 0) {
      const k = 1 - Math.max(0, this.waveRingT) / WAVE_RING;
      this.waveRing.set(cur.x, 0.15, cur.z, 4 + k * 14);
      this.waveRing.setVisible(true);
      this.foam.set(cur.x, 0.12, cur.z, 4 + k * 12);
      this.foam.setVisible(true);
    } else {
      this.waveRing.setVisible(false);
      this.foam.setVisible(false);
    }
    if (this.ped && this.catchCd <= 0) {
      const dx = p.x - this.ped.object.position.x, dz = p.z - this.ped.object.position.z;
      if (dx * dx + dz * dz < 9) {
        this.catchCd = 5;
        this.left = Math.max(0, this.left - PENALTY);
        try { this.game.wanted?.addHeat?.(15); } catch { /* wanted optional */ }
        this.game.hud.toast('CAUGHT BY THE TIDE PED', `Within 3 m - -${PENALTY} seconds`);
      }
    }
    if (!this.game.dead && (p.x - cur.x) ** 2 + (p.z - cur.z) ** 2 < 16) {
      (this.game as any).interact?.offer({ id: 'mermaid-pull', x: cur.x, y: 1, z: cur.z, r: 4, priority: 7, hold: 1.5, vehicleOk: true,
        label: `Hold to pull ${NAMES[this.idx]} ashore - ${PAY.petty} dollars`, act: () => this.pull() });
    }
    const mm = Math.floor(Math.max(0, this.left) / 60), ss = String(Math.floor(Math.max(0, this.left) % 60)).padStart(2, '0');
    this.setHud(`MERMAID RESCUE - ${NAMES[this.idx]} (${this.idx + 1}/4)${this.waveRingT > 0 ? ' - ROGUE WAVE!' : ` - wave in ${Math.max(0, Math.ceil(this.waveCd))}s`}  ·  ${mm}:${ss} left  ·  earned ${this.earned} dollars`);
  }

  busy(): boolean { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, index: this.idx, left: +Math.max(0, this.left).toFixed(1),
      elapsed: +this.elapsed.toFixed(1), earned: this.earned, runs: this.runs, wave: this.waveRingT > 0,
      mermaids: this.mermaids.filter((m) => m.state !== 2).length };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.ped) { this.group.remove(this.ped.object); this.ped = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.homeRing.remove();
    this.targetRing.remove();
    this.waveRing.remove();
    this.foam.remove();
    this.hud?.remove();
    delete (this.game as any).mermaidRescue;
  }
}
