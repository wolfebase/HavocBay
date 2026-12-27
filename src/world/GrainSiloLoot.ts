/**
 * S963 - Grain Silo Sky Loot. A dedicated loot silo at Larkin Village
 * (1150, -520; RuralFarm already has a decorative farmstead silo, and
 * game.feature('LarkinVillage') is checked with ?. - this silo is its own
 * climbable landmark). Hours 10:00-18:00, on foot at the base: 4-minute
 * climb, 4 ledges in order, hold to sack grain for PAY.petty each (+25%
 * while wanted), a crow ped swoops once per ledge (within 3 m costs 10 s),
 * finishing pays PAY.job. One merged silo, one ped, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 1150, CZ = -520;
const OPEN_H = 10, CLOSE_H = 18;
const CLIMB_TIME = 240, HOLD_T = 1.5, RADIUS = 3.4;
const LEDGE_H = [4, 8, 12, 16];
const LEDGE_ANG = [Math.PI / 4, (3 * Math.PI) / 4, (5 * Math.PI) / 4, (7 * Math.PI) / 4];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d); if (ry) g.rotateY(ry); g.translate(x, y, z); return tint(flat(g), hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 14): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg); g.translate(x, y, z); return tint(flat(g), hex);
}

export class GrainSiloLoot implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private ring: InstHandle | null = null;
  private baseRing: InstHandle | null = null;
  private gy = 0;
  private active = false;
  private index = 0;
  private timeLeft = 0;
  private crow: CharacterModel | null = null;
  private crowMode: 'perch' | 'swoop' | 'retreat' | 'done' = 'perch';
  private crowT = 0;
  private crowPos = new THREE.Vector3(CX + 6, 0, CZ - 6);
  private disposed = false;
  private farmsteadSeen = false;

  constructor(private game: Game) {
    (game as any).grainSiloLoot = this;
    this.group.name = 'grain-silo-loot';
    game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    // Verify the village / farmstead silo exists; our loot silo is built either way.
    try { this.farmsteadSeen = !!game.feature?.('LarkinVillage'); } catch { this.farmsteadSeen = false; }
    this.build();
    this.baseRing = inst.add('ring', { x: CX, y: this.gy + 0.08, z: CZ, scale: 5, color: 0xffd23f, owner: this.group });
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.08, z: CZ, scale: 3, color: 0xff8c1a, owner: this.group });
    this.ring.setVisible(false);
    this.crow = new CharacterModel(MODELS.man);
    this.crow.applyLook(randomLook('worker', false, () => 0.42));
    this.crow.object.visible = false;
    this.group.add(this.crow.object);
    this.crow.whenReady.then(() => { if (!this.disposed) this.crow?.play('idle', 0); }).catch(() => {});
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.crowPos.set(CX + 7, this.gy + 19, CZ - 7);
  }

  private ledge(i: number): { x: number; y: number; z: number } {
    const a = LEDGE_ANG[i];
    return { x: CX + Math.cos(a) * RADIUS, y: this.gy + LEDGE_H[i], z: CZ + Math.sin(a) * RADIUS };
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const gy = this.gy;
    parts.push(cyl(2.8, 2.9, 18, CX, gy + 9, CZ, 0xb8bcc0, 18)); // silo body
    const dome = new THREE.SphereGeometry(2.8, 18, 8, 0, Math.PI * 2, 0, Math.PI / 2);
    dome.translate(CX, gy + 18, CZ); parts.push(tint(flat(dome), 0x9aa0a6));
    parts.push(cyl(0.5, 0.5, 1.4, CX, gy + 19.2, CZ, 0x8a9096, 8)); // vent stack
    parts.push(cyl(3.0, 3.0, 0.18, CX, gy + 1.2, CZ, 0x8a9096, 18));
    for (let i = 1; i < 7; i++) parts.push(cyl(2.88, 2.88, 0.14, CX, gy + i * 2.6, CZ, 0x8a9096, 18)); // hoop bands
    parts.push(cyl(3.4, 3.8, 0.6, CX, gy + 0.3, CZ, 0x7a7e84, 14)); // base ring
    // spiral ladder rungs up one face
    for (let i = 0; i < 28; i++) {
      const y = gy + 1 + i * 0.62, a = Math.PI / 2 + i * 0.22;
      parts.push(box(0.5, 0.06, 0.06, CX + Math.cos(a) * 2.9, y, CZ + Math.sin(a) * 2.9, 0x5a5e62, -a));
    }
    // ledge platforms + grain sacks + supports
    for (let i = 0; i < 4; i++) {
      const L = this.ledge(i), a = LEDGE_ANG[i];
      parts.push(box(2.6, 0.18, 2.6, L.x, L.y, L.z, 0x8a6b45, -a));
      parts.push(box(0.14, 1.1, 2.6, L.x + Math.cos(a) * 1.3, L.y + 0.55, L.z + Math.sin(a) * 1.3, 0x6a5440, -a));
      parts.push(box(0.14, 1.1, 2.6, L.x - Math.cos(a) * 1.3, L.y + 0.55, L.z - Math.sin(a) * 1.3, 0x6a5440, -a));
      parts.push(box(0.7, 0.5, 0.5, L.x - 0.6, L.y + 0.34, L.z + 0.4, 0xd8b95a, 0.4));
      parts.push(box(0.6, 0.45, 0.45, L.x + 0.5, L.y + 0.32, L.z - 0.5, 0xc8a85a, -0.3));
      parts.push(box(1.4, 0.8, 0.08, L.x + Math.cos(a) * 1.35, L.y + 0.45, L.z + Math.sin(a) * 1.35, 0x3a3e42, -a)); // back board
    }
    // grain pile + sacks at the base, hay bales for dressing
    parts.push(cyl(1.4, 2.0, 1.2, CX + 5.5, gy + 0.6, CZ + 3, 0xd8b95a, 10));
    parts.push(box(0.8, 0.55, 0.55, CX + 4.6, gy + 0.28, CZ + 4.2, 0xc8a85a, 0.5));
    parts.push(box(0.8, 0.55, 0.55, CX + 5.6, gy + 0.28, CZ + 4.4, 0xd8b95a, -0.4));
    for (let i = 0; i < 3; i++) {
      const b = new THREE.CylinderGeometry(0.9, 0.9, 1.4, 10); b.rotateZ(Math.PI / 2);
      b.rotateY(i * 0.7); b.translate(CX - 6 - i * 2.2, gy + 0.9, CZ + 5 - i * 1.5);
      parts.push(tint(flat(b), 0xc8a85a));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.25 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private start() {
    if (this.active) return;
    this.active = true; this.index = 0; this.timeLeft = CLIMB_TIME;
    this.crowMode = 'perch'; this.crowT = 0;
    if (this.crow) this.crow.object.visible = true;
    const L = this.ledge(0);
    this.game.player.teleport(new THREE.Vector3(L.x, L.y + 0.1, L.z));
    this.game.bus.emit('crime', { kind: 'silo-loot', heat: 30, position: this.game.player.position.clone() });
    this.game.bus.emit('mission', { kind: 'start', id: 'grain-silo-loot', text: 'Climb the silo, sack 4 ledges' });
    this.game.bus.emit('toast', { big: 'SILO CLIMB', small: 'Sack all 4 ledges before time runs out' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, this.gy + 2, CZ) });
    this.setHud('');
  }

  private sack() {
    if (!this.active) return;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'silo grain sack' });
    this.game.bus.emit('toast', { big: `SACKED ${this.index + 1}/4`, small: `+${pay} dollars${wanted ? ' (wanted bonus +25%)' : ''}` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, this.gy + 4, CZ) });
    this.index++;
    this.crowMode = 'done'; // crow has had its one swoop at this ledge
    if (this.index >= 4) { this.finish(true); return; }
    const L = this.ledge(this.index);
    this.game.player.teleport(new THREE.Vector3(L.x, L.y + 0.1, L.z));
    this.crowMode = 'perch'; this.crowT = 0;
    this.setHud('');
  }

  private finish(ok: boolean) {
    this.active = false;
    if (this.crow) this.crow.object.visible = false;
    this.ring?.setVisible(false);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'grain-silo-loot' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'silo climb complete' });
      this.game.bus.emit('toast', { big: 'HARVEST SACKED', small: `+${PAY.job} dollars job payout` });
      (this.game as any).audio?.play('/assets/audio/kenney-music-jingles/success_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, this.gy + 2, CZ) });
    } else {
      this.game.bus.emit('toast', { big: 'TOO SLOW', small: 'The crow scared the crew off' });
    }
    this.setHud('');
  }

  private updateCrow(dt: number) {
    if (!this.crow) return;
    const p = this.game.player.position;
    if (this.crowMode === 'perch') {
      // circle high above the silo, then dive when the player is near this ledge
      this.crowT += dt;
      const a = this.crowT * 0.7;
      this.crowPos.set(CX + Math.cos(a) * 8, this.gy + 19 + Math.sin(this.crowT * 1.3) * 1.2, CZ + Math.sin(a) * 8);
      const L = this.ledge(this.index);
      if (Math.hypot(p.x - L.x, p.z - L.z) < 6 && this.crowT > 1) { this.crowMode = 'swoop'; this.crowT = 0; }
    } else if (this.crowMode === 'swoop') {
      this.crowT += dt;
      const target = new THREE.Vector3(p.x, p.y + 1, p.z);
      const dir = target.sub(this.crowPos); const d = dir.length();
      if (d < 3) {
        this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.game.shake += 0.06;
        this.game.bus.emit('toast', { big: 'CROW HIT!', small: '10 seconds lost' });
        this.crowMode = 'retreat'; this.crowT = 0;
      } else if (this.crowT > 4) {
        this.crowMode = 'retreat'; this.crowT = 0;
      } else {
        dir.multiplyScalar(Math.min(1, (15 * dt) / d));
        this.crowPos.add(dir);
      }
    } else if (this.crowMode === 'retreat') {
      this.crowT += dt;
      const home = new THREE.Vector3(CX + 7, this.gy + 19, CZ - 7);
      this.crowPos.lerp(home, Math.min(1, dt * 1.6));
      if (this.crowT > 1.2) { this.crowMode = 'perch'; this.crowT = 0; }
    }
    this.crow.object.position.copy(this.crowPos);
    this.crow.object.rotation.y = Math.atan2(this.crowPos.x - p.x, this.crowPos.z - p.z) + Math.PI;
    if (this.crowMode === 'swoop') this.crow.play('run', 0.1);
    else this.crow.play('idle', 0.1);
    this.crow.update(dt);
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > 400;
    if (camFar && !this.active) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false); return; }
      if (this.game.dead || this.game.player.vehicle) { this.finish(false); return; }
      const L = this.ledge(this.index);
      const p = this.game.player.position;
      const near = Math.hypot(p.x - L.x, p.z - L.z) < 4.5;
      if (near && this.crowMode === 'perch' && this.crowT < 1) this.crowT = 1; // arm the crow
      this.updateCrow(dt);
      this.blip.x = L.x; this.blip.z = L.z; this.blip.color = '#ffd23f';
      this.game.frameBlips.push(this.blip);
      this.ring?.set(L.x, L.y + 0.08, L.z, 3); this.ring?.setVisible(true);
      if (near) {
        const wanted = this.game.wanted.level > 0;
        (this.game as any).interact?.offer({
          id: 'grain-silo-sack', x: L.x, y: L.y + 1, z: L.z, r: 4.5, priority: 5, hold: HOLD_T,
          label: `Sack grain ${this.index + 1}/4 - +${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`,
          act: () => this.sack(),
        });
      }
      const hudT = Math.max(0, Math.ceil(this.timeLeft));
      this.setHud(`SILO LOOT  ${hudT} s  -  LEDGE ${this.index + 1}/4${this.crowMode === 'swoop' ? '  -  CROW!' : ''}`);
      return;
    }
    this.ring?.setVisible(false);
    if (!this.open()) {
      if (Math.hypot(cam.x - CX, cam.z - CZ) < 260) {
        this.setHud(`GRAIN SILO  -  open ${OPEN_H}:00-${CLOSE_H}:00`);
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#888888';
        this.game.frameBlips.push(this.blip);
      } else this.setHud('');
      return;
    }
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return;
    if (Math.hypot(p.x - CX, p.z - CZ) < 7) {
      (this.game as any).interact?.offer({
        id: 'grain-silo-start', x: CX, y: this.gy + 1, z: CZ, r: 7, priority: 4,
        label: `Climb the silo - 4 ledges, +${PAY.job} dollars`,
        act: () => this.start(),
      });
      this.setHud(`SILO LOOT  -  4 ledges, 4 minutes, +${PAY.job} dollars`);
    } else {
      this.setHud('');
      if (Math.hypot(cam.x - CX, cam.z - CZ) < 260) {
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f';
        this.game.frameBlips.push(this.blip);
      }
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, ledge: this.index, timeLeft: Math.round(this.timeLeft), open: this.open(), farmsteadSeen: this.farmsteadSeen };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.hud?.remove();
    this.ring?.remove(); this.baseRing?.remove();
    if (this.crow) { this.game.gfx.scene.remove(this.crow.object); this.crow = null; }
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).grainSiloLoot;
  }
}
