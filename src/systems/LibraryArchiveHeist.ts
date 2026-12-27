/**
 * S992 - Library Archive Box Heist: dust, ledgers, no noise.
 * Night-only archive annex at (-143, -224), 21:00-03:00. An on-foot
 * interact.offer starts a 4-minute heist: 4 blipped archive boxes in a
 * shuffled order, hold 1.5 s at each to lift a ledger (PAY.petty each,
 * +25% while wanted), finishing pays PAY.gig. A night librarian ped
 * patrols the stacks - spotted within 4 m costs 10 s. Verifies
 * game.feature('LibraryQuietShift') first (?.); when that entry sits
 * near the anchor its x/z are used, otherwise merged archive shelves
 * are built at (-143, -224). One blip, one ped, at most 4 box meshes.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -143, CZ = -224;
const NEAR = 300;
const DURATION = 240;
const HOLD_S = 1.5;
const COUNT = 4;
const SPOT_R = 4;
const SPOT_COST = 10;
const COOLDOWN = 30;

const BOX_OFF: readonly (readonly [number, number])[] = [
  [-9, -6], [-3, 6], [8, -5], [10, 7],
];
const PATROL: readonly (readonly [number, number])[] = [
  [-11, -9], [11, -9], [11, 9], [-11, 9],
];
const LEDGER_COLS = [0xc9a227, 0x8a5a3a, 0x4a6d4a, 0x7a2f2f];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}

export class LibraryArchiveHeist implements System {
  static anchor = { x: CX, z: CZ, r: 70 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring!: InstHandle;
  private orb!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#e8c97a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private order: number[] = [0, 1, 2, 3];
  private heists = 0;
  private cooldown = 0;
  private spotCd = 0;
  private quietSeen = false;
  private geos: THREE.BufferGeometry[] = [];
  private boxMeshes: THREE.Mesh[] = [];
  private signMat = mats.unique({ color: 0x1a2433, emissive: 0xe8c97a, emissiveIntensity: 0.7, roughness: 0.6 });
  // Resolved centre: anchor unless LibraryQuietShift reports a nearby entry.
  private libX = CX;
  private libZ = CZ;
  private ped: CharacterModel | null = null;
  private pedWp = 0;

  constructor(private game: Game) {
    (game as any).libraryArchiveHeist = this;
    this.group.name = 'library-archive-heist';
    this.dynGroup.name = 'library-archive-heist-dyn';
    this.dynGroup.visible = false;
    this.resolveSpot();
    this.buildShelves();
    this.buildBoxes();
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: this.libX, y: 0.06, z: this.libZ + 4.6, scale: 2.2, color: 0xe8c97a, owner: this.dynGroup, visible: false });
    this.orb = inst.add('orb', { x: this.libX, y: 2.1, z: this.libZ, scale: 0.3, color: 0xff5a3a, owner: this.dynGroup, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9ad;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endHeist(false, 'You went down in the stacks'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'archive-heist', name: 'ARCHIVE', glyph: 'A', bg: '#6b5a1f',
        rows: () => [
          { t: 'Archive Box Heist', s: this.active ? `Ledger ${this.idx + 1}/${COUNT} - ${Math.ceil(Math.max(0, this.timeLeft))}s left` : '21:00-03:00 - 4 ledgers, finish pays PAY.gig', c: '#e8c97a' },
          { t: 'Start the heist', s: this.active ? 'Heist live' : `Finish pays ${PAY.gig} dollars`, act: () => this.startHeist() },
        ],
      });
    } catch { /* phone optional */ }
    this.spawnLibrarian();
  }

  private resolveSpot() {
    try {
      const d = this.game.feature<{ debug(): unknown }>('LibraryQuietShift')?.debug?.() as { x?: unknown; z?: unknown } | undefined;
      if (d && Number.isFinite(d.x) && Number.isFinite(d.z)) {
        const x = d.x as number, z = d.z as number;
        this.quietSeen = true;
        if (Math.hypot(x - CX, z - CZ) < 70) { this.libX = x; this.libZ = z; }
      }
    } catch { /* feature may be streaming out */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 21 || h < 3; }

  private buildShelves() {
    const parts: THREE.BufferGeometry[] = [];
    // Four archive shelf rows: uprights + 3 tiers + dusty ledgers.
    for (const [ox, oz] of [[-8, -9], [8, -9], [-8, 9], [8, 9]] as const) {
      const x = this.libX + ox, z = this.libZ + oz;
      for (const dx of [-1.6, 1.6]) part(parts, new THREE.BoxGeometry(0.18, 3.1, 0.18), 0x5a4230, x + dx, 1.55, z);
      for (const y of [0.5, 1.5, 2.5]) part(parts, new THREE.BoxGeometry(3.6, 0.08, 0.7), 0x7a5a38, x, y, z);
      for (let i = 0; i < 6; i++) part(parts, new THREE.BoxGeometry(0.14, 0.42, 0.28), LEDGER_COLS[i % LEDGER_COLS.length], x - 1.4 + i * 0.55, 0.72, z);
    }
    // Entrance desk + archive sign, south of the stacks.
    const dx = this.libX, dz = this.libZ + 4.6;
    part(parts, new THREE.BoxGeometry(2.4, 0.9, 0.9), 0x3a3f46, dx, 0.45, dz);
    part(parts, new THREE.BoxGeometry(2.6, 0.08, 1.1), 0x7a5a38, dx, 0.95, dz);
    part(parts, new THREE.BoxGeometry(2.2, 0.7, 0.06), 0x1a2433, dx, 2.1, dz - 0.45);
    part(parts, new THREE.BoxGeometry(0.12, 2.5, 0.12), 0x3a3f46, dx - 1.1, 1.25, dz - 0.45);
    part(parts, new THREE.BoxGeometry(0.12, 2.5, 0.12), 0x3a3f46, dx + 1.1, 1.25, dz - 0.45);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.name = 'archive-shelves'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // Glowing sign strip over the desk, animated via the unique material.
    const stripGeo = new THREE.BoxGeometry(2.0, 0.22, 0.04);
    this.geos.push(stripGeo);
    const strip = new THREE.Mesh(stripGeo, this.signMat);
    strip.position.set(dx, 2.1, dz - 0.4); strip.castShadow = false;
    this.dynGroup.add(strip);
  }

  private buildBoxes() {
    const geo = new THREE.BoxGeometry(1.1, 0.75, 0.85);
    this.geos.push(geo);
    BOX_OFF.forEach(([ox, oz], i) => {
      const m = new THREE.Mesh(geo, mats.std({ color: LEDGER_COLS[i % LEDGER_COLS.length], roughness: 0.7 }));
      m.position.set(this.libX + ox, 0.38, this.libZ + oz);
      m.rotation.y = (i % 2 ? -1 : 1) * 0.35;
      m.castShadow = false; m.visible = false;
      this.dynGroup.add(m);
      this.boxMeshes.push(m);
    });
  }

  private spawnLibrarian() {
    try {
      const m = new CharacterModel(MODELS.woman);
      try { m.applyLook(randomLook('business', true, () => 0.47)); } catch { /* default look */ }
      m.object.position.set(this.libX + PATROL[0][0], 0, this.libZ + PATROL[0][1]);
      m.object.visible = false;
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.dynGroup.add(m.object);
      this.ped = m;
    } catch { this.ped = null; }
  }

  private startHeist() {
    if (this.disposed || this.active || this.cooldown > 0 || this.game.dead || this.game.player.vehicle) return;
    if (!this.open()) { this.game.hud.toast('ARCHIVE CLOSED', 'Archive heists run 21:00-03:00 - dust settles until night'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - this.libX, p.z - (this.libZ + 4.6)) > 7) { this.game.hud.toast('ARCHIVE HEIST', 'Go to the archive desk first'); return; }
    this.active = true; this.idx = 0; this.timeLeft = DURATION; this.spotCd = 0; this.pedWp = 1;
    this.order = [0, 1, 2, 3];
    for (let i = this.order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = this.order[i]; this.order[i] = this.order[j]; this.order[j] = t;
    }
    this.dynGroup.visible = true;
    this.boxMeshes.forEach((b) => { b.visible = true; });
    if (this.ped) this.ped.object.visible = true;
    this.showCurrent();
    this.game.bus.emit('crime', { kind: 'library-archive-heist', heat: 20, position: p.clone() });
    this.game.wanted.addHeat(20);
    this.game.bus.emit('mission', { kind: 'start', id: 'library-archive-heist', text: 'Lift 4 archive ledgers - stay quiet' });
    this.game.hud.toast('ARCHIVE HEIST', `4 ledgers in 4 minutes - finish pays ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private currentBox() { return this.order[this.idx] ?? 0; }

  private showCurrent() {
    const [ox, oz] = BOX_OFF[this.currentBox()];
    this.blip.x = this.libX + ox; this.blip.z = this.libZ + oz;
    this.blip.color = '#e8c97a'; this.blip.size = 9;
    this.ring.set(this.blip.x, 0.06, this.blip.z, 1.7); this.ring.setColor(0xe8c97a); this.ring.setVisible(true);
  }

  private liftLedger() {
    if (!this.active) return;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.boxMeshes[this.currentBox()].visible = false;
    this.game.bus.emit('cash', { amount: pay, reason: 'archive ledger lifted' });
    this.game.hud.toast(`LEDGER ${this.idx + 1}/${COUNT} LIFTED`, wanted ? `Wanted bonus - +${pay} dollars` : `+${pay} dollars - dust on your gloves`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.idx++;
    if (this.idx >= COUNT) { this.finishHeist(); return; }
    this.showCurrent();
  }

  private finishHeist() {
    this.heists++;
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'library archive heist complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'library-archive-heist', text: `4 ledgers lifted - +${PAY.gig} dollars` });
    this.game.hud.toast('ARCHIVE BANKED!', `4 ledgers, no noise - +${PAY.gig} dollars`);
    this.endHeist(true);
  }

  private endHeist(ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    this.dynGroup.visible = false;
    this.boxMeshes.forEach((b) => { b.visible = false; });
    if (this.ped) this.ped.object.visible = false;
    this.ring.setVisible(false); this.orb.setVisible(false);
    this.setHud('');
    if (!ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'library-archive-heist', text: why }); this.game.hud.toast('HEIST OVER', why); }
    this.cooldown = COOLDOWN;
  }

  private updateLibrarian(dt: number) {
    const g = this.ped;
    if (!g || !g.object.visible) return;
    const [tx, tz] = [this.libX + PATROL[this.pedWp][0], this.libZ + PATROL[this.pedWp][1]];
    const o = g.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.pedWp = (this.pedWp + 1) % PATROL.length; return; }
    const speed = 1.6;
    o.position.x += (dx / dist) * speed * dt;
    o.position.z += (dz / dist) * speed * dt;
    o.rotation.y = Math.atan2(dx, dz);
    try { g.play('walk', 0); } catch { /* clip loading */ }
    try { g.update(dt); } catch { /* not ready yet */ }
    if (this.spotCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < SPOT_R) {
      this.spotCd = 3;
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      this.game.wanted.addHeat(25);
      this.orb.set(o.position.x, 2.1, o.position.z, 0.4); this.orb.setVisible(true);
      this.game.hud.toast('SPOTTED BY THE NIGHT LIBRARIAN', `-${SPOT_COST} seconds - keep quiet`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible || this.dynGroup.visible,
      lifted: this.idx, count: COUNT, timeLeft: this.active ? Math.max(0, Math.round(this.timeLeft * 10) / 10) : 0,
      open: this.open(), heists: this.heists, quietShiftSeen: this.quietSeen,
      x: this.libX, z: this.libZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.spotCd > 0) this.spotCd -= dt;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - this.libX, cam.z - this.libZ) < NEAR;
    this.group.visible = camNear;
    this.signMat.emissiveIntensity = this.open() ? 0.6 + Math.sin(this.game.time * 2.4) * 0.25 : 0.15;
    if (!camNear && !this.active) { this.dynGroup.visible = false; this.setHud(''); return; }

    const p = this.game.player.position;
    if (!this.active) {
      this.dynGroup.visible = camNear;
      if (camNear) {
        this.ring.set(this.libX, 0.06, this.libZ + 4.6, 2.2 + Math.sin(this.game.time * 3) * 0.3);
        this.ring.setColor(this.open() ? 0xe8c97a : 0x666666);
        this.ring.setVisible(true);
        this.blip.x = this.libX; this.blip.z = this.libZ + 4.6; this.blip.color = this.open() ? '#e8c97a' : '#888888'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
        if (!this.game.dead && !this.game.player.vehicle && (p.x - this.libX) ** 2 + (p.z - (this.libZ + 4.6)) ** 2 < 36) {
          if (this.open() && this.cooldown <= 0) {
            (this.game as any).interact?.offer({
              id: 'library-archive-heist-start', x: this.libX, y: 1, z: this.libZ + 4.6, r: 4.5, priority: 4,
              label: `Start archive heist - 4 ledgers, finish pays ${PAY.gig} dollars`,
              act: () => this.startHeist(),
            });
          } else {
            this.setHud(this.open() ? `ARCHIVE HEIST - restocking (${Math.ceil(Math.max(0, this.cooldown))}s)` : 'ARCHIVE HEIST - 21:00-03:00 - the stacks sleep until night');
          }
        } else this.setHud(camNear ? `ARCHIVE HEIST - 21:00-03:00 - ${this.heists} banked` : '');
      }
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endHeist(false, `Out of time on ledger ${this.idx + 1} of ${COUNT}`); return; }
    this.dynGroup.visible = true;
    this.game.frameBlips.push(this.blip);
    if (camNear) {
      this.ring.set(this.blip.x, 0.06, this.blip.z, 1.7 + Math.sin(this.game.time * 5) * 0.2);
      this.ring.setColor(0xe8c97a); this.ring.setVisible(true);
      this.updateLibrarian(dt);
      const wanted = this.game.wanted.level > 0;
      if (!this.game.dead && !this.game.player.vehicle && (p.x - this.blip.x) ** 2 + (p.z - this.blip.z) ** 2 < 12.25) {
        (this.game as any).interact?.offer({
          id: 'library-archive-heist-lift', x: this.blip.x, y: 1.3, z: this.blip.z, r: 3.5, priority: 6, hold: HOLD_S,
          label: `Lift ledger ${this.idx + 1}/${COUNT} - hold to work, +${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars${wanted ? ' (wanted +25%)' : ''}`,
          act: () => this.liftLedger(),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`LEDGER ${this.idx + 1}/${COUNT} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - this.blip.x, p.z - this.blip.z))}m - stay quiet past the librarian`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); this.orb.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    this.signMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).libraryArchiveHeist;
  }
}
