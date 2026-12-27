/**
 * S1271 Film Reel Heist - steal the vault reels before the projector wakes.
 * Vault at (-104, 512) on open ground, off the road, 22:00-04:00, on foot: a 4-minute heist. Crack 4 blipped
 * film-reel cases in order, holding 2 s at each (PAY.petty each, +25% while
 * wanted). A projector hum every 25 s re-locks the case - cracking mid-hum
 * costs 10 s and 50 heat. A projectionist ped patrols the vault (caught
 * within 3 m costs 10 s). All 4 reels pay PAY.heist.
 * CinemaProjectionist exposes no vault API (only a debug() summary), so the
 * vault is a local merged kit from mats; game.cinemaProjectionist is only
 * consulted with ?. for a toast line.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -104, CZ = 512;
const NEAR = 260;
const DURATION = 240;
const HOLD_S = 2;
const PENALTY = 10;
const HUM_PERIOD = 25;
const HUM_LEN = 6;
const SPOT_R = 3;
const CATCH_R = 3;
const CATCH_CD = 4;
const GUARD_SPEED = 2.8;
const COOLDOWN = 20;

// Case spots in lift order: NW, NE, SE, SW of the vault floor.
const CASES: readonly (readonly [number, number])[] = [
  [CX - 6, CZ - 4], [CX + 6, CZ - 4], [CX + 6, CZ + 4], [CX - 6, CZ + 4],
];
const NAMES = ['BAY CHASE', 'ROBOT CAT', 'SUNSET HEIST', 'MIDNIGHT DRIVE'];
const REEL_COLOURS = [0xffd23f, 0x3a8ad8, 0xff5a7a, 0x3ad88a];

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

export class FilmReelHeist implements System {
  static anchor = { x: CX, z: CZ, r: 110 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private groundY = 0;
  private geos: THREE.BufferGeometry[] = [];
  private lampMat: THREE.MeshStandardMaterial;
  private signMat: THREE.MeshStandardMaterial;
  private vaultRing: InstHandle | null = null;
  private caseRing: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private pollT = 0;
  private humT = HUM_PERIOD;
  private humLeft = 0;
  private catchCd = 0;
  private guardWp = 0;
  private disposed = false;
  private heists = 0;
  private reels: THREE.Mesh[] = [];
  private guard: CharacterModel | null = null;

  constructor(private game: Game) {
    (game as any).filmReelHeist = this;
    this.group.name = 'film-reel-heist';
    this.dyn.name = 'film-reel-heist-dyn';
    this.dyn.visible = false;
    this.lampMat = mats.unique({ color: 0xfff2c8, emissive: 0xffe9a0, emissiveIntensity: 0.3, roughness: 0.4 });
    this.signMat = mats.unique({ color: 0x1a120a, emissive: 0xffd23f, emissiveIntensity: 1.2, roughness: 0.4 });
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.groundY = y; } catch { /* flat fallback */ }
    this.buildVault();
    this.buildReels();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dyn);
    this.vaultRing = inst.add('ring', { x: CX, y: this.groundY + 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.caseRing = inst.add('ring', { x: CX, y: this.groundY + 0.06, z: CZ, scale: 2.4, color: 0xffd23f, owner: this.dyn, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active') this.finish(false, 'You went down in the vault'); });
    try { this.heists = Number(JSON.parse(localStorage.getItem('havocbay-film-reel-heist') ?? '{}').heists) || 0; } catch { /* first run */ }
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'film-reel', name: 'FILM REELS', glyph: 'F', bg: '#8a1f2e',
        rows: () => [
          { t: 'Film Reel Heist', s: this.state === 'active' ? `Reel ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : '22:00-04:00, hold to crack each case', c: '#ffd23f' },
          { t: 'Start the heist', s: this.state === 'active' ? 'Heist live' : `Finish pays ${PAY.heist} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dyn.visible,
      reel: this.idx,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(),
      humming: this.humLeft > 0,
      heists: this.heists,
      x: CX, z: CZ,
    };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= 22 || h < 4; }

  private groundAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return this.groundY;
  }

  private buildVault() {
    const gy = this.groundY;
    const parts: THREE.BufferGeometry[] = [];
    // Floor, back wall, side walls and a roof lip; door gap on the south side.
    parts.push(part(new THREE.BoxGeometry(16, 0.3, 12), CX, gy + 0.15, CZ, 0x2b3440));
    parts.push(part(new THREE.BoxGeometry(16, 3.6, 0.3), CX, gy + 1.8, CZ - 6, 0x3a3f4a));
    parts.push(part(new THREE.BoxGeometry(0.3, 3.6, 12), CX - 8, gy + 1.8, CZ, 0x333945));
    parts.push(part(new THREE.BoxGeometry(0.3, 3.6, 12), CX + 8, gy + 1.8, CZ, 0x333945));
    parts.push(part(new THREE.BoxGeometry(6, 3.6, 0.3), CX - 5, gy + 1.8, CZ + 6, 0x333945));
    parts.push(part(new THREE.BoxGeometry(6, 3.6, 0.3), CX + 5, gy + 1.8, CZ + 6, 0x333945));
    parts.push(part(new THREE.BoxGeometry(16.6, 0.25, 12.6), CX, gy + 3.7, CZ, 0x1d2430));
    // Vault door frame + shelves along the back wall.
    parts.push(part(new THREE.BoxGeometry(4, 3.2, 0.35), CX, gy + 1.6, CZ + 6.15, 0x9aa2aa));
    parts.push(part(new THREE.BoxGeometry(3, 2.6, 0.2), CX, gy + 1.3, CZ + 6.1, 0x5a1f1f));
    for (let i = 0; i < 3; i++) {
      parts.push(part(new THREE.BoxGeometry(15, 0.12, 0.8), CX, gy + 0.9 + i * 0.85, CZ - 5.4, 0x6b4a2f));
      for (let j = 0; j < 6; j++) parts.push(part(new THREE.CylinderGeometry(0.22, 0.22, 0.09, 12), CX - 6 + j * 2.4, gy + 1.0 + i * 0.85, CZ - 5.4, REEL_COLOURS[j % 4], Math.PI / 2));
    }
    // Projector on a stand at the centre-north, lamp housing facing south.
    parts.push(part(new THREE.BoxGeometry(1.4, 0.9, 0.9), CX, gy + 1.1, CZ - 2, 0x14161c));
    parts.push(part(new THREE.CylinderGeometry(0.18, 0.18, 0.6, 10), CX, gy + 1.15, CZ - 1.4, 0x9aa2aa));
    parts.push(part(new THREE.BoxGeometry(1.6, 1.0, 1.2), CX, gy + 0.5, CZ - 2, 0x2a2e36));
    // Case pedestals at each reel spot.
    for (const [x, z] of CASES) {
      parts.push(part(new THREE.BoxGeometry(1.2, 0.85, 1.2), x, this.groundAt(x, z) + 0.43, z, 0x3a2e22));
      parts.push(part(new THREE.BoxGeometry(1.5, 0.12, 1.5), x, this.groundAt(x, z) + 0.92, z, 0x8a6a2a));
    }
    // Flickering bulb poles flanking the door.
    for (const dx of [-9.5, 9.5]) {
      parts.push(part(new THREE.CylinderGeometry(0.09, 0.11, 4, 6), CX + dx, gy + 2, CZ + 5, 0x3a3f4a));
      parts.push(part(new THREE.BoxGeometry(0.7, 0.3, 0.4), CX + dx, gy + 4.1, CZ + 5, 0xffe9b0));
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (merged) {
      this.geos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.15 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const signGeo = new THREE.BoxGeometry(8, 1.2, 0.25);
    this.geos.push(signGeo);
    const sign = new THREE.Mesh(signGeo, this.signMat);
    sign.position.set(CX, gy + 3.1, CZ - 5.8); sign.castShadow = false;
    this.group.add(sign);
    const lampGeo = new THREE.SphereGeometry(0.16, 10, 8);
    this.geos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX, gy + 1.15, CZ - 1.25); lamp.castShadow = false;
    this.group.add(lamp);
  }

  private buildReels() {
    const geo = new THREE.CylinderGeometry(0.5, 0.5, 0.14, 20);
    this.geos.push(geo);
    for (let i = 0; i < CASES.length; i++) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: REEL_COLOURS[i], roughness: 0.35, metalness: 0.6 }));
      mesh.position.set(CASES[i][0], this.groundAt(CASES[i][0], CASES[i][1]) + 1.25, CASES[i][1]);
      mesh.rotation.x = Math.PI / 2;
      mesh.castShadow = false;
      this.reels.push(mesh);
      this.dyn.add(mesh);
    }
  }

  private ensureGuard() {
    if (this.guard) return;
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.3));
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* not ready */ } }).catch(() => {});
    m.object.position.set(CASES[0][0], this.groundAt(CASES[0][0], CASES[0][1]), CASES[0][1]);
    m.object.visible = false;
    this.dyn.add(m.object);
    this.guard = m;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, this.groundY + 1, CZ) }); } catch { /* optional */ }
  }

  private start() {
    if (this.state === 'active' || this.cooldown > 0 || this.game.dead || this.game.player.vehicle) return;
    if (!this.hoursOpen()) { this.game.hud.toast('VAULT CLOSED', 'The vault runs 22:00-04:00'); return; }
    this.ensureGuard();
    this.state = 'active'; this.idx = 0; this.timeLeft = DURATION;
    this.humT = HUM_PERIOD; this.humLeft = 0; this.catchCd = 0; this.pollT = 0;
    this.guardWp = 0;
    for (const r of this.reels) r.visible = true;
    if (this.guard) { this.guard.object.visible = true; this.guard.object.position.set(CASES[0][0], this.groundAt(CASES[0][0], CASES[0][1]), CASES[0][1]); }
    this.dyn.visible = true;
    this.markCase();
    this.game.bus.emit('mission', { kind: 'start', id: 'film-reel-heist', text: 'Lift 4 film reels - dodge the projectionist' });
    const cine = (() => { try { return (this.game as any).cinemaProjectionist?.debug?.() ?? null; } catch { return null; } })();
    this.game.hud.toast('HEIST LIVE', `Lift 4 reels in ${DURATION / 60} minutes${cine ? ' - the booth is staffed' : ''} - finish pays ${PAY.heist} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
  }

  private markCase() {
    if (this.idx >= CASES.length) { this.caseRing?.setVisible(false); return; }
    const [x, z] = CASES[this.idx];
    this.caseRing?.set(x, this.groundAt(x, z) + 0.06, z, 2.4);
    this.caseRing?.setColor(this.humLeft > 0 ? 0xff3d3d : 0xffd23f);
    this.caseRing?.setVisible(true);
    this.blip.x = x; this.blip.z = z;
    this.blip.color = this.humLeft > 0 ? '#ff5a3a' : '#ffd23f';
    this.blip.size = 9;
  }

  private crack() {
    if (this.state !== 'active' || this.idx >= CASES.length) return;
    const reel = this.reels[this.idx];
    if (reel) reel.visible = false;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `film reel ${NAMES[this.idx]} lifted` });
    if (this.humLeft > 0) {
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      this.game.wanted.addHeat(50);
      this.game.hud.toast(`REEL ${this.idx + 1}/4 LIFTED`, `+${pay} dollars - cracked mid-hum: -${PENALTY} seconds, +50 heat`);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
    } else {
      this.game.hud.toast(`REEL ${this.idx + 1}/4 LIFTED`, `+${pay} dollars${wanted ? ' (wanted +25%)' : ''} - ${NAMES[this.idx]} in hand`);
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.5);
    }
    this.idx++;
    if (this.idx >= CASES.length) { this.finish(true); return; }
    this.markCase();
    if (this.timeLeft <= 0) this.finish(false, 'Out of time');
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle'; this.humLeft = 0;
    if (ok) {
      this.heists++;
      try { localStorage.setItem('havocbay-film-reel-heist', JSON.stringify({ heists: this.heists })); } catch { /* private mode */ }
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'film reel heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'film-reel-heist' });
      this.game.hud.toast('HEIST BANKED!', `All 4 reels lifted - vault bonus +${PAY.heist} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.6);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'film-reel-heist' });
      this.game.hud.toast('HEIST OVER', why || 'Out of time - the projector woke first');
    }
    for (const r of this.reels) r.visible = false;
    if (this.guard) this.guard.object.visible = false;
    this.dyn.visible = false;
    this.caseRing?.setVisible(false);
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private updateGuard(dt: number) {
    if (!this.guard || this.state !== 'active') return;
    const o = this.guard.object;
    o.visible = true;
    const [tx, tz] = CASES[this.guardWp];
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.1) {
      this.guardWp = (this.guardWp + 1) % CASES.length;
      return;
    }
    const sp = Math.min(dist, GUARD_SPEED * dt);
    o.position.x += (dx / dist) * sp;
    o.position.z += (dz / dist) * sp;
    o.rotation.y = Math.atan2(dx, dz);
    try { this.guard.play('walk', 0.1); this.guard.update(dt); } catch { /* not ready */ }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.catchCd > 0) this.catchCd -= dt;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) < NEAR * NEAR;
    this.group.visible = near || this.state === 'active';
    this.signMat.emissiveIntensity = this.hoursOpen() ? 1.1 + Math.sin(this.game.time * 2.2) * 0.35 : 0.2;
    this.lampMat.emissiveIntensity = this.humLeft > 0 ? 2.4 + Math.sin(this.game.time * 22) * 1.2 : 0.3 + Math.sin(this.game.time * 3) * 0.12;
    if (!near && this.state !== 'active') { this.setHud(''); return; }
    const p = this.game.player;
    if (this.game.dead) {
      if (this.state === 'active') this.finish(false, 'You went down in the vault');
      this.setHud('');
      return;
    }

    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the projector woke first'); return; }
      // 1 Hz hum / catch bookkeeping.
      this.pollT -= dt;
      if (this.pollT <= 0) {
        this.pollT = 1;
        if (this.humLeft > 0) {
          this.humLeft -= 1;
          if (this.humLeft <= 0) { this.humT = HUM_PERIOD; this.markCase(); }
        } else {
          this.humT -= 1;
          if (this.humT <= 0) {
            this.humLeft = HUM_LEN;
            this.game.hud.toast('PROJECTOR HUM!', 'The case re-locked - a crack now costs 10 s and 50 heat');
            this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
            this.markCase();
          }
        }
        if (this.catchCd <= 0 && this.guard) {
          const o = this.guard.object;
          if (Math.hypot(p.position.x - o.position.x, p.position.z - o.position.z) < CATCH_R) {
            this.catchCd = CATCH_CD;
            this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
            this.game.hud.toast('PROJECTIONIST SPOTTED YOU', `Caught in the vault - -${PENALTY} seconds`);
            this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
            if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the projector woke first'); return; }
          }
        }
      }
      if ((cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) < 130 * 130) {
        this.updateGuard(dt);
        const cur = this.reels[this.idx];
        if (cur && cur.visible) cur.rotation.z += dt * 0.9;
      }
      const secs = Math.ceil(this.timeLeft);
      const wanted = this.game.wanted.level > 0;
      this.setHud(`REEL ${Math.min(this.idx + 1, 4)}/4 - ${NAMES[this.idx] ?? ''} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left - hold 2 s to crack${this.humLeft > 0 ? ' - HUM!' : wanted ? ' - wanted +25%' : ''}`);
      const inter = (this.game as any).interact;
      if (inter && !p.vehicle && this.idx < CASES.length) {
        const [x, z] = CASES[this.idx];
        if (Math.hypot(p.position.x - x, p.position.z - z) < 3.5) {
          inter.offer({
            id: 'film-reel-heist-crack', x, y: this.groundY + 1.2, z, r: 3.5, priority: 9, hold: HOLD_S,
            label: `Crack case ${this.idx + 1}/4 - ${NAMES[this.idx]} - hold to work, +${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars${this.humLeft > 0 ? ' (HUM - costs 10 s!)' : ''}`,
            act: () => this.crack(),
          });
        }
      }
      this.game.frameBlips.push(this.blip);
      return;
    }

    if (near) {
      this.vaultRing?.set(CX, this.groundY + 0.06, CZ, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.vaultRing?.setVisible(true);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.hoursOpen() ? '#ffd23f' : '#8a8f96'; this.blip.size = 8;
      this.game.frameBlips.push(this.blip);
    } else {
      this.vaultRing?.setVisible(false);
    }
    this.setHud(this.hoursOpen()
      ? (this.cooldown > 0 ? `VAULT - next heist in ${Math.ceil(this.cooldown)}s${this.heists ? ` - heists: ${this.heists}` : ''}` : `FILM VAULT - 4 reels, each ${PAY.petty} dollars, finish ${PAY.heist} dollars`)
      : 'FILM VAULT - open 22:00-04:00');
    const inter = (this.game as any).interact;
    if (inter && !p.vehicle && Math.hypot(p.position.x - CX, p.position.z - CZ) < 6) {
      inter.offer({
        id: 'film-reel-heist-start', x: CX, y: this.groundY + 1, z: CZ, r: 6, priority: 5,
        label: this.hoursOpen()
          ? (this.cooldown > 0 ? `Vault - next heist in ${Math.ceil(this.cooldown)}s` : `Lift the vault reels - 4 cases, finish ${PAY.heist} dollars`)
          : 'Film vault - open 22:00-04:00',
        act: () => this.start(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.vaultRing?.remove(); this.vaultRing = null;
    this.caseRing?.remove(); this.caseRing = null;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.lampMat.dispose(); this.signMat.dispose();
    this.reels.length = 0;
    this.guard = null;
    delete (this.game as any).filmReelHeist;
  }
}
