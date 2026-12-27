/**
 * S1226 Sky Bar Cellar Heist - the wine vault under the dance floor.
 * Sky bar at (444, 440), 20:00-02:00, on foot: a 4-minute heist.
 * Crack 4 blipped wine crates in order from the cellar (hold 1.5 s each,
 * PAY.petty each, +25% while wanted). The DJ set drops every 25 s and
 * masks your noise: a lift mid-drop pays double, a lift in a quiet gap
 * costs 10 s and +50 heat. A cellar guard patrols the racks; being
 * caught within 3 m costs 10 s. All 4 crates pay PAY.heist.
 * RoomSkyBar is a roaming rooftop (no fixed cellar), so the bar + cellar
 * kit is built locally from mats (fallback at (444, 440)).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 444, CZ = 440;
const NEAR = 260;
const DURATION = 240;
const HOLD_S = 1.5;
const CRATE_R = 4.5;
const PENALTY = 10;
const DROP_PERIOD = 25;
const DROP_LEN = 12;
const GUARD_SPEED = 2.5;
const GUARD_R = 3;
const COOLDOWN = 20;

const CRATES: readonly (readonly [number, number])[] = [
  [CX - 14, CZ + 9], [CX + 13, CZ + 10], [CX - 12, CZ - 11], [CX + 14, CZ - 12],
];
const GUARD_WP: readonly (readonly [number, number])[] = [
  [CX - 16, CZ + 11], [CX + 16, CZ + 11], [CX + 16, CZ - 13], [CX - 16, CZ - 13],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, ry = 0) {
  if (ry) g.rotateY(ry); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class SkyBarCellarHeist implements System {
  static anchor = { x: CX, z: CZ, r: 110 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private neon: THREE.MeshStandardMaterial;
  private startRing: InstHandle | null = null;
  private crateRing: InstHandle | null = null;
  private crateMeshes: THREE.Mesh[] = [];
  private crateGeo: THREE.BufferGeometry | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff3aa8', size: 9 };
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private pollT = 0;
  private dropT = 0;
  private dropOn = false;
  private guardCd = 0;
  private guardWp = 0;
  private disposed = false;
  private heists = 0;
  private guard: CharacterModel | null = null;

  constructor(private game: Game) {
    (game as any).skyBarCellarHeist = this;
    this.group.name = 'skybar-cellar-heist';
    this.dyn.name = 'skybar-cellar-heist-dyn';
    this.dyn.visible = false;
    this.neon = mats.unique({ color: 0x1a0a12, emissive: 0xff3aa8, emissiveIntensity: 1.2, roughness: 0.4 });
    this.buildKit();
    this.buildCrates();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dyn);
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff3aa8, owner: this.group });
    this.crateRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3.2, color: 0xffd23f, owner: this.dyn, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active') this.finish(false, 'You went down - the vault keeps its wine'); });
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dyn.visible,
      crates: this.idx,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      dropOn: this.dropOn,
      hoursOpen: this.hoursOpen(),
      heists: this.heists,
      guard: !!this.guard,
    };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 2; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    // dance floor + bar front
    parts.push(part(new THREE.BoxGeometry(26, 0.4, 18), CX, 0.2, CZ, 0x3a2b3f));
    parts.push(part(new THREE.BoxGeometry(26, 0.3, 18.6), CX, 0.5, CZ - 0.2, 0x2a1e33));
    // bar counter + back shelf + stools
    parts.push(part(new THREE.BoxGeometry(12, 1.1, 0.9), CX, 0.55, CZ - 7.5, 0x6b4a26));
    parts.push(part(new THREE.BoxGeometry(12.4, 0.08, 1.1), CX, 1.15, CZ - 7.5, 0x8a6238));
    parts.push(part(new THREE.BoxGeometry(12, 2.4, 0.25), CX, 1.2, CZ - 8.3, 0x241a28));
    for (let i = 0; i < 10; i++) parts.push(part(new THREE.BoxGeometry(0.22, 0.55, 0.22), CX - 5.4 + i * 1.2, 1.45, CZ - 8.2, [0x3ee06a, 0x22a8ff, 0xff7a1a, 0xb478ff][i % 4]));
    for (let i = 0; i < 4; i++) {
      const sx = CX - 4.5 + i * 3;
      parts.push(part(new THREE.CylinderGeometry(0.16, 0.16, 0.55, 8), sx, 0.28, CZ - 6.2, 0xc99a3f));
      parts.push(part(new THREE.CylinderGeometry(0.3, 0.3, 0.08, 10), sx, 0.6, CZ - 6.2, 0x2a2430));
    }
    // DJ booth (east) + speakers
    parts.push(part(new THREE.BoxGeometry(4.2, 1.0, 1.8), CX + 10, 0.5, CZ - 4, 0x14181e));
    parts.push(part(new THREE.BoxGeometry(4.4, 0.08, 2.0), CX + 10, 1.05, CZ - 4, 0x8a98a4));
    parts.push(part(new THREE.BoxGeometry(1.4, 2.6, 1.4), CX + 12.6, 1.3, CZ - 4, 0x1a1a20));
    parts.push(part(new THREE.BoxGeometry(1.4, 2.6, 1.4), CX + 12.6, 1.3, CZ - 6.4, 0x1a1a20));
    // cellar hatch / stairs south + racks (wine shelves) around crate spots
    parts.push(part(new THREE.BoxGeometry(3.4, 0.25, 3.4), CX, 0.62, CZ + 13, 0x4a545c));
    parts.push(part(new THREE.BoxGeometry(2.6, 0.2, 2.6), CX, 0.85, CZ + 13, 0x2a2f36));
    for (const [rx, rz, ry] of [[CX - 18, CZ + 13, 0], [CX + 18, CZ + 13, 0], [CX - 18, CZ - 14, 0], [CX + 18, CZ - 14, 0], [CX - 18, CZ, Math.PI / 2], [CX + 18, CZ, Math.PI / 2]] as [number, number, number][]) {
      parts.push(part(new THREE.BoxGeometry(6, 1.9, 0.5), rx, 0.95, rz, 0x5a4020, ry));
      parts.push(part(new THREE.BoxGeometry(5.6, 0.12, 0.4), rx, 1.25, rz, 0x8a6238, ry));
      for (let i = 0; i < 5; i++) parts.push(part(new THREE.CylinderGeometry(0.11, 0.11, 0.5, 6), rx - 2.2 + i * 1.1, 1.6, rz, 0x7a1f3a, ry));
    }
    // string-light poles + tables
    for (const sx of [-11, 0, 11]) {
      parts.push(part(new THREE.CylinderGeometry(0.09, 0.11, 4.2, 6), CX + sx, 2.1, CZ + 7, 0x3a3f4a));
      parts.push(part(new THREE.BoxGeometry(1.2, 0.22, 0.35), CX + sx, 4.3, CZ + 7, 0xffe9b0));
    }
    for (let i = 0; i < 4; i++) {
      const tx = CX - 9 + i * 6, tz = CZ + 1.5;
      parts.push(part(new THREE.CylinderGeometry(0.7, 0.7, 0.1, 10), tx, 0.85, tz, 0xc0392b));
      parts.push(part(new THREE.CylinderGeometry(0.08, 0.08, 0.8, 6), tx, 0.4, tz, 0x39434e));
    }
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (merged) {
      this.geos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.1 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const signGeo = new THREE.BoxGeometry(8, 1.4, 0.3);
    this.geos.push(signGeo);
    const sign = new THREE.Mesh(signGeo, this.neon);
    sign.position.set(CX, 4.2, CZ - 8.5);
    sign.castShadow = false;
    this.group.add(sign);
  }

  private buildCrates() {
    const g = new THREE.BoxGeometry(1.15, 0.75, 1.15);
    this.crateGeo = g; this.geos.push(g);
    const mat = mats.std({ color: 0x8a6238, roughness: 0.85 });
    for (const [x, z] of CRATES) {
      const m = new THREE.Mesh(g, mat);
      m.position.set(x, 0.38, z);
      m.rotation.y = (x * 0.37) % 1;
      m.castShadow = false; m.visible = false;
      this.dyn.add(m);
      this.crateMeshes.push(m);
    }
  }

  private ensureGuard() {
    if (this.guard) return;
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.31));
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* not ready */ } }).catch(() => {});
    m.object.position.set(GUARD_WP[0][0], 0, GUARD_WP[0][1]);
    this.dyn.add(m.object);
    this.guard = m;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
  }

  private wantedBonus(): number { return this.game.wanted.level > 0 ? 1.25 : 1; }

  private cratePay(): number {
    let pay = Math.round(PAY.petty * this.wantedBonus());
    if (this.dropOn) pay *= 2;
    return pay;
  }

  private start() {
    if (this.state === 'active' || this.cooldown > 0 || this.game.player.vehicle) return;
    if (!this.hoursOpen()) { this.game.hud.toast('SKY BAR CLOSED', 'Cellar heists run 20:00-02:00'); return; }
    try {
      const sky = (this.game as any).skybar;
      if (sky?.debug && typeof sky.debug === 'function') { /* roof bar verified; cellar kit is local fallback */ }
    } catch { /* skybar optional */ }
    this.ensureGuard();
    this.state = 'active';
    this.idx = 0; this.timeLeft = DURATION; this.cooldown = 0;
    this.pollT = 0; this.dropT = 0; this.dropOn = false;
    this.guardCd = 0; this.guardWp = 0;
    this.dyn.visible = true;
    this.crateMeshes.forEach((m) => { m.visible = true; });
    this.markCrate();
    this.game.bus.emit('mission', { kind: 'start', id: 'skybar-cellar-heist', text: 'Crack 4 wine crates - ride the DJ drops' });
    this.game.hud.toast('CELLAR HEIST', `Crack 4 wine crates in ${DURATION / 60} minutes - finish pays ${PAY.heist} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
  }

  private markCrate() {
    if (this.idx >= CRATES.length) { this.crateRing?.setVisible(false); return; }
    const [x, z] = CRATES[this.idx];
    this.crateRing?.set(x, 0.06, z, 3.2); this.crateRing?.setVisible(true);
    this.blip.x = x; this.blip.z = z;
  }

  private crackCrate() {
    if (this.state !== 'active' || this.idx >= CRATES.length) return;
    const pay = this.cratePay();
    const midDrop = this.dropOn;
    this.game.bus.emit('cash', { amount: pay, reason: 'wine crate cracked' });
    if (midDrop) {
      this.game.hud.toast(`CRATE ${this.idx + 1}/4 CRACKED`, `+${pay} dollars (mid-drop - double${this.game.wanted.level > 0 ? ', wanted +25%' : ''})`);
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      this.game.wanted.addHeat(50);
      this.game.hud.toast(`CRATE ${this.idx + 1}/4 CRACKED`, `+${pay} dollars - quiet gap: -${PENALTY} s, +50 heat`);
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
    }
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.5);
    const mesh = this.crateMeshes[this.idx];
    if (mesh) mesh.visible = false;
    this.idx++;
    if (this.idx >= CRATES.length) { this.finish(true); return; }
    this.markCrate();
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.dropOn = false;
    if (ok) {
      this.heists++;
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'sky bar cellar heist' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'skybar-cellar-heist' });
      this.game.hud.toast('HEIST BANKED', `All 4 wine crates cracked - bonus +${PAY.heist} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'skybar-cellar-heist' });
      this.game.hud.toast('HEIST FAILED', why || 'Out of time - the DJ set ends');
    }
    this.dyn.visible = false;
    this.crateRing?.setVisible(false);
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private updateGuard(dt: number) {
    if (!this.guard) return;
    const o = this.guard.object;
    const [tx, tz] = GUARD_WP[this.guardWp];
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    o.visible = this.state === 'active';
    if (dist < 1.2) { this.guardWp = (this.guardWp + 1) % GUARD_WP.length; return; }
    const sp = Math.min(dist, GUARD_SPEED * dt);
    o.position.x += (dx / dist) * sp;
    o.position.z += (dz / dist) * sp;
    o.rotation.y = Math.atan2(dx, dz);
    try { this.guard.play('walk', 0.1); this.guard.update(dt); } catch { /* not ready */ }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) < NEAR * NEAR;
    this.group.visible = near;
    this.neon.emissiveIntensity = this.state === 'active' && this.dropOn
      ? 1.6 + Math.sin(this.game.time * 8) * 0.5
      : this.hoursOpen() ? 1.0 + Math.sin(this.game.time * 2.2) * 0.25 : 0.25;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player;
    if (this.game.dead) {
      if (this.state === 'active') this.finish(false, 'You went down - the vault keeps its wine');
      this.setHud('');
      return;
    }
    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the DJ set ends'); return; }
      // DJ cycle: drop every 25 s, lasts DROP_LEN.
      if (this.dropOn) {
        this.dropT += dt;
        if (this.dropT >= DROP_LEN) { this.dropOn = false; this.dropT = 0; this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.35); }
      } else {
        this.dropT += dt;
        if (this.dropT >= DROP_PERIOD - DROP_LEN) {
          this.dropOn = true; this.dropT = 0;
          this.game.hud.toast('DJ DROP!', 'The set drops - noise is masked, lifts pay double');
          this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.55);
        }
      }
      if (this.guardCd > 0) this.guardCd -= dt;
      this.pollT -= dt;
      if (this.pollT <= 0) {
        this.pollT = 1;
        if (this.guardCd <= 0 && this.guard) {
          const o = this.guard.object;
          if (Math.hypot(p.position.x - o.position.x, p.position.z - o.position.z) < GUARD_R) {
            this.guardCd = 4;
            this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
            this.game.hud.toast('GUARD SPOTTED YOU', `Caught on the racks - -${PENALTY} seconds`);
            this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
            if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the DJ set ends'); return; }
          }
        }
      }
      if ((cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) < 130 * 130) this.updateGuard(dt);
      const secs = Math.ceil(this.timeLeft);
      this.setHud(`CELLAR HEIST ${this.idx + 1}/4 - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left - ${this.dropOn ? 'DROP ON - lifts pay double' : 'QUIET GAP - wait for the drop'}`);
      const inter = (this.game as any).interact;
      if (inter && !p.vehicle && this.idx < CRATES.length) {
        const [cx, cz] = CRATES[this.idx];
        if (Math.hypot(p.position.x - cx, p.position.z - cz) < CRATE_R) {
          inter.offer({
            id: 'skybar-cellar-crate', x: cx, y: 1, z: cz, r: CRATE_R, priority: 9, hold: HOLD_S,
            label: `Hold to crack wine crate ${this.idx + 1}/4 - ${this.cratePay()} dollars${this.dropOn ? ' (drop: double)' : ' (quiet: -10 s, +50 heat)'}`,
            act: () => this.crackCrate(),
          });
        }
      }
      this.game.frameBlips.push(this.blip);
      return;
    }

    this.setHud(this.hoursOpen()
      ? (this.cooldown > 0 ? `SKY BAR CELLAR - next heist in ${Math.ceil(this.cooldown)}s` : `SKY BAR CELLAR HEIST - 4 crates, finish pays ${PAY.heist} dollars`)
      : 'SKY BAR CELLAR - open 20:00-02:00');
    const inter = (this.game as any).interact;
    if (inter && !p.vehicle && Math.hypot(p.position.x - CX, p.position.z - CZ) < 6) {
      inter.offer({
        id: 'skybar-cellar-start', x: CX, y: 1, z: CZ, r: 6, priority: 5,
        label: this.hoursOpen()
          ? (this.cooldown > 0 ? `Cellar heist in ${Math.ceil(this.cooldown)}s` : `Start cellar heist - 4 wine crates, ${PAY.heist} dollars`)
          : 'Cellar heist - open 20:00-02:00',
        act: () => this.start(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    this.startRing?.remove(); this.startRing = null;
    this.crateRing?.remove(); this.crateRing = null;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.crateMeshes.length = 0;
    this.neon.dispose();
    this.guard = null;
    delete (this.game as any).skyBarCellarHeist;
  }
}
