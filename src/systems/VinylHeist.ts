import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -140, CZ = -360; // park lot, 24 m east of the x=-164 street: the 14.6 m shop fits off the lanes
const NEAR = 350;
const DURATION = 240;
const HOLD_S = 1.5;
const START_R = 6;
const WORK_R = 4;
const CATCH_R = 3;
const RESET_PERIOD = 30;
const RESET_LEN = 5;
const COST = 10;
const COOLDOWN = 20;

const CRATES: readonly (readonly [number, number])[] = [
  [-140, -360], [-142, -272], [-186, -264], [-140, -309],
];
const RARITIES: readonly string[] = [
  'Sunset Static - first pressing', 'Harbour Lights - demo acetate',
  'Neon Rain - test pressing', 'Glass Dunes - silver vinyl',
];
const WAYPOINTS: readonly (readonly [number, number])[] = [
  [-140, -360], [-142, -272], [-186, -264], [-140, -309], [-140, -351],
];

export class VinylHeist implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff4fd8', size: 10 };
  private geos: THREE.BufferGeometry[] = [];
  private crateGeo: THREE.BufferGeometry | null = null;
  private crates: THREE.Mesh[] = [];
  private signMat = mats.unique({ color: 0x1a0a12, emissive: 0xff4fd8, emissiveIntensity: 1.2, roughness: 0.5 });
  private keeper: CharacterModel | null = null;
  private keeperWp = 0;
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private catchCd = 0;
  private resetTimer = RESET_PERIOD;
  private resetT = 0;
  private lifting = false;
  private heists = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).vinylHeist = this;
    this.group.name = 'vinyl-heist';
    this.dynGroup.name = 'vinyl-heist-dyn';
    this.dynGroup.visible = false;
    this.buildShop();
    this.buildCrates();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0xff4fd8, owner: this.group, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffb3ec;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    this.load();
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'vinyl', name: 'VINYL', glyph: 'V', bg: '#7a1e5e',
        rows: () => [
          { t: 'Vinyl Heist', s: this.state === 'active' ? `Live - crate ${this.idx + 1}/4, ${Math.ceil(this.timeLeft)}s` : (this.hoursOpen() ? `Open 20:00-03:00 - finish pays ${PAY.big} dollars` : 'Closed 20:00-03:00'), c: '#ff4fd8' },
          { t: 'Start the heist', s: `4 rarities, ${PAY.petty} dollars each`, act: () => this.startHeist() },
        ],
      });
    } catch { /* phone optional */ }
    game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active') this.finish(false, 'Heist over'); });
  }

  busy(): boolean { return this.state === 'active' || this.lifting; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dynGroup.visible,
      state: this.state,
      crate: this.idx,
      crates: CRATES.length,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      resetting: this.resetT > 0,
      hoursOpen: this.hoursOpen(),
      heists: this.heists,
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= 20 || h < 3;
  }

  private buildShop() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (yaw) g.rotateY(yaw);
      g.translate(x, y, z);
      parts.push(g);
    };
    box(14, 0.2, 10, CX, 0.1, CZ + 7);
    box(14, 4.2, 0.4, CX, 2.1, CZ + 12.2);
    box(14.6, 0.3, 0.6, CX, 4.3, CZ + 12.2);
    for (let i = 0; i < 4; i++) {
      const x = CX - 5.25 + i * 3.5;
      box(1.6, 0.7, 0.35, x, 1.1, CZ + 11.9);
      box(1.6, 0.7, 0.35, x, 2.3, CZ + 11.9);
      box(1.6, 0.7, 0.35, x, 3.5, CZ + 11.9);
      box(0.35, 3.6, 0.35, x - 0.75, 1.8, CZ + 12.1);
      box(0.35, 3.6, 0.35, x + 0.75, 1.8, CZ + 12.1);
    }
    box(13, 0.25, 2.4, CX, 4.55, CZ + 10.6);
    for (let i = 0; i < 5; i++) {
      const x = CX - 5.5 + i * 2.75;
      const g = new THREE.CylinderGeometry(0.09, 0.09, 1.4, 8).toNonIndexed();
      g.translate(x, 3.9, CZ + 11.4); parts.push(g);
    }
    box(2.2, 2.6, 0.4, CX - 4.5, 1.3, CZ + 11.9);
    box(4, 0.12, 1.1, CX + 4, 0.9, CZ + 10.6);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ color: 0x3d2430, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    const signGeo = new THREE.BoxGeometry(8, 0.9, 0.2);
    this.geos.push(signGeo);
    const sign = new THREE.Mesh(signGeo, this.signMat);
    sign.position.set(CX, 5.1, CZ + 11.8);
    sign.castShadow = false;
    sign.userData.noBatch = true;
    this.group.add(sign);
  }

  private buildCrates() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z);
      parts.push(g);
    };
    box(1.3, 0.9, 1.3, 0, 0.45, 0);
    box(1.4, 0.14, 1.4, 0, 0.96, 0);
    box(0.9, 0.55, 0.1, 0, 0.45, 0.66);
    for (let i = 0; i < 3; i++) {
      const g = new THREE.CylinderGeometry(0.32, 0.32, 0.06, 14).toNonIndexed();
      g.rotateX(Math.PI / 2);
      g.translate(-0.35 + i * 0.35, 0.35, 0.69);
      parts.push(g);
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.crateGeo = merged;
    this.geos.push(merged);
    const mat = mats.std({ color: 0x8a5a34, roughness: 0.85 });
    for (let i = 0; i < CRATES.length; i++) {
      const m = new THREE.Mesh(merged, mat);
      m.position.set(CRATES[i][0], 0, CRATES[i][1]);
      m.rotation.y = i * 0.7;
      m.castShadow = false;
      m.userData.noBatch = true;
      m.visible = false;
      this.group.add(m);
      this.crates.push(m);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-vinyl-heist') ?? '{}');
      this.heists = Number(s.heists) || 0;
    } catch { /* first run */ }
  }

  private save() {
    try { localStorage.setItem('havocbay-vinyl-heist', JSON.stringify({ heists: this.heists })); } catch { /* private mode */ }
  }

  private sound(file: string) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnKeeper() {
    if (this.keeper) return;
    try {
      const m = new CharacterModel(MODELS.man ?? MODELS.woman);
      m.applyLook(randomLook('worker', false, () => 0.62));
      m.object.position.set(WAYPOINTS[0][0], 0, WAYPOINTS[0][1]);
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* optional */ } }).catch(() => {});
      this.dynGroup.add(m.object);
      this.keeper = m;
    } catch { this.keeper = null; }
  }

  private startHeist() {
    if (this.state === 'active' || this.cooldown > 0 || this.disposed) return;
    if (!this.hoursOpen()) { this.game.hud.toast('VINYL SHOP CLOSED', 'Vinyl heists run 20:00-03:00'); return; }
    if (this.game.player?.vehicle || this.game.dead) return;
    this.state = 'active';
    this.idx = 0;
    this.timeLeft = DURATION;
    this.catchCd = 0;
    this.resetTimer = RESET_PERIOD;
    this.resetT = 0;
    this.lifting = false;
    this.keeperWp = 0;
    this.crates.forEach((c) => { c.visible = true; });
    this.spawnKeeper();
    this.dynGroup.visible = true;
    this.markCrate();
    try {
      this.game.bus.emit('crime', { kind: 'vinyl-heist', heat: 30, position: this.game.player.position.clone() });
      this.game.wanted.addHeat(20);
    } catch { /* wanted optional */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'vinyl-heist', text: 'Lift 4 rarities before the lockup resets' });
    this.game.hud.toast('VINYL HEIST', 'Lift 4 rarities in order - the shopkeeper is watching');
    this.sound('bong_001.ogg');
  }

  private markCrate() {
    const c = CRATES[this.idx];
    if (!c) return;
    this.ring.set(c[0], 0.06, c[1], 3);
    this.ring.setColor(this.resetT > 0 ? 0xff4444 : 0xff4fd8);
    this.ring.setVisible(true);
    this.blip.x = c[0]; this.blip.z = c[1];
  }

  private async liftCurrent() {
    if (this.state !== 'active' || this.lifting || this.idx >= CRATES.length) return;
    this.lifting = true;
    const wasReset = this.resetT > 0;
    const idx = this.idx;
    const correct = idx % 2 === 0 ? 'take' : 'talk';
    let pick: string | null = null;
    let haveDialogue = false;
    try { haveDialogue = typeof (this.game as any).dialogue?.play === 'function'; } catch { haveDialogue = false; }
    if (haveDialogue) {
      try {
        pick = await (this.game as any).dialogue.play([
          { who: 'keeper', text: `That crate is tagged: ${RARITIES[idx]}. You want it?` },
          { who: 'player', text: 'Looks like my kind of night.', choice: [
            { label: 'Take it - quick and quiet', value: 'take' },
            { label: 'Talk your way past the lockup', value: 'talk' },
          ] },
          { who: 'keeper', text: correct === 'take' ? 'Well. Lock it and get it out of my shop.' : 'Mind the alarm, then. I did not see you.' },
        ], { at: { x: CRATES[idx][0], y: 0, z: CRATES[idx][1] } });
      } catch { pick = null; }
    }
    this.lifting = false;
    if (this.disposed || this.state !== 'active' || this.idx !== idx) return;
    const right = !haveDialogue || pick === correct;
    const pay = right ? PAY.petty * 2 : PAY.petty;
    this.crates[idx].visible = false;
    this.idx++;
    this.game.bus.emit('cash', { amount: pay, reason: 'vinyl rarity lifted' });
    if (wasReset) {
      this.timeLeft = Math.max(0, this.timeLeft - COST);
      try { this.game.wanted.addHeat(20); } catch { /* wanted optional */ }
      this.game.hud.toast(`RARITY ${this.idx}/4 - MID-RESET`, `-${COST} seconds, +${pay} dollars`);
    } else if (!haveDialogue) {
      this.game.hud.toast(`RARITY ${this.idx}/4`, `+${pay} dollars - ${RARITIES[idx]}`);
    } else if (right) {
      this.game.hud.toast(`RARITY ${this.idx}/4 - RIGHT CALL`, `+${pay} dollars - ${RARITIES[idx]}`);
    } else {
      this.game.hud.toast(`RARITY ${this.idx}/4 - WRONG CALL`, `Only +${pay} dollars - ${RARITIES[idx]}`);
    }
    this.sound(right ? 'success_001.ogg' : 'error_001.ogg');
    if (this.idx >= CRATES.length) this.finish(true);
    else this.markCrate();
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.lifting = false;
    if (ok) {
      this.heists++;
      this.save();
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'vinyl heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'vinyl-heist' });
      this.game.hud.toast('HEIST BANKED', `All 4 rarities - bonus +${PAY.big} dollars`);
      this.sound('success_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'vinyl-heist' });
      this.game.hud.toast('HEIST FAILED', why || 'Out of time - the lockup won');
      this.sound('error_001.ogg');
    }
    this.clearHeist();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearHeist() {
    if (this.keeper) { this.dynGroup.remove(this.keeper.object); this.keeper = null; }
    this.dynGroup.visible = false;
    this.ring.setVisible(false);
    this.resetT = 0;
    this.crates.forEach((c) => { c.visible = false; });
  }

  private updateKeeper(dt: number) {
    const k = this.keeper;
    if (!k) return;
    const [tx, tz] = WAYPOINTS[this.keeperWp];
    const o = k.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) {
      this.keeperWp = (this.keeperWp + 1) % WAYPOINTS.length;
      try { k.play('idle', 0); } catch { /* optional */ }
    } else {
      o.position.x += (dx / dist) * 2.2 * dt;
      o.position.z += (dz / dist) * 2.2 * dt;
      o.rotation.y = Math.atan2(dx, dz);
      try { k.play('walk', 0); } catch { /* optional */ }
    }
    if (this.catchCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < CATCH_R) {
      this.catchCd = 3;
      this.timeLeft = Math.max(0, this.timeLeft - COST);
      try { this.game.wanted.addHeat(20); } catch { /* optional */ }
      this.game.hud.toast('CAUGHT BY THE KEEPER', `-${COST} seconds - keep moving`);
      this.sound('error_001.ogg');
    }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.catchCd > 0) this.catchCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Heist over');
      this.setHud('');
      return;
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    if (!camFar) {
      this.signMat.emissiveIntensity = this.state === 'active' ? 1.6 + Math.sin(this.game.time * 6) * 0.5 : (this.hoursOpen() ? 1.2 : 0.25);
    }
    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the lockup won'); return; }
      if (this.resetT > 0) {
        this.resetT -= dt;
        if (this.resetT <= 0) { this.resetT = 0; this.markCrate(); }
      } else {
        this.resetTimer -= dt;
        if (this.resetTimer <= 0) {
          this.resetTimer = RESET_PERIOD;
          this.resetT = RESET_LEN;
          this.markCrate();
          this.game.hud.toast('LOCKUP RESETTING', 'Do not lift a crate mid-reset');
          this.sound('error_001.ogg');
        }
      }
      const c = CRATES[this.idx];
      this.setHud(c ? `VINYL HEIST - CRATE ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s${this.resetT > 0 ? ' - LOCKUP RESETTING!' : ` - reset ${Math.ceil(this.resetTimer)}s`}` : '');
      if (!camFar && c) {
        this.game.frameBlips.push(this.blip);
        this.ring.setColor(this.resetT > 0 ? 0xff4444 : 0xff4fd8);
        this.updateKeeper(dt);
        const inter = (this.game as any).interact;
        if (inter && !this.game.player.vehicle && !this.lifting && Math.hypot(p.x - c[0], p.z - c[1]) < WORK_R) {
          inter.offer({
            id: 'vinyl-lift', x: c[0], y: 1, z: c[1], r: WORK_R, priority: 8, hold: HOLD_S,
            label: `Lift ${RARITIES[this.idx]} - hold`,
            act: () => { void this.liftCurrent(); },
          });
        }
      }
      return;
    }
    if (camFar) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    if (!this.hoursOpen()) {
      this.ring.set(CX, 0.06, CZ, 4); this.ring.setColor(0x888888); this.ring.setVisible(true);
      this.setHud(`VINYL HEIST 20:00-03:00 - finish pays ${PAY.big} dollars`);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
        inter.offer({ id: 'vinyl-closed', x: CX, y: 1, z: CZ, r: START_R, priority: 3, label: 'Vinyl heists 20:00-03:00', act: () => this.game.hud.toast('VINYL SHOP CLOSED', 'Vinyl heists run 20:00-03:00') });
      }
      return;
    }
    if (this.cooldown > 0) {
      this.ring.set(CX, 0.06, CZ, 4); this.ring.setColor(0xff4fd8); this.ring.setVisible(true);
      this.setHud(`VINYL HEIST - restocking (${Math.ceil(this.cooldown)}s)`);
      return;
    }
    this.ring.set(CX, 0.06, CZ, 4); this.ring.setColor(0xff4fd8); this.ring.setVisible(true);
    this.blip.x = CX; this.blip.z = CZ;
    this.game.frameBlips.push(this.blip);
    this.setHud(`VINYL HEIST - 4 rarities, each ${PAY.petty} dollars (right call double), finish ${PAY.big} dollars`);
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      inter.offer({ id: 'vinyl-start', x: CX, y: 1, z: CZ, r: START_R, priority: 6, label: `Steal the rarities - finish ${PAY.big} dollars`, act: () => this.startHeist() });
    }
  }

  dispose() {
    this.disposed = true;
    this.clearHeist();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    this.signMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).vinylHeist;
  }
}
