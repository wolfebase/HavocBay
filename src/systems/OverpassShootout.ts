/**
 * S1110 — Overpass Shootout: hold the overpass, break the ambush.
 * Night hours 18:00-02:00, start ring on the sidewalk at (-152, 120). An on-foot interact offer starts a
 * 4-minute shootout: 4 blipped ambush / cover points in order. Hold to work
 * 1.5 s at a cover point to drive off its rival ped (PAY.petty each, +25%
 * while wanted). Clearing all 4 banks PAY.gig. Starting adds 100 heat.
 * A cleared point is re-ambushed by a returning rival every 30 s; driving
 * one off mid-return pushes its next return out by 10 s. Weapons are only
 * probed with ?. — the hold offer works with or without them.
 * Perf: one merged cover kit, at most 4 rival peds, one blip, idle outside
 * hours or when the camera is over 350 m away.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -152, CZ = 120;
const NEAR = 350;
const DURATION = 240;
const HOLD_S = 1.5;
const SPOT_R = 3.5;
const RETURN_S = 30;
const MID_RETURN_COST = 10;
// Cover / ambush points in order; the last one is the show spot's road.
const SPOTS: readonly [number, number][] = [
  [-164, 123],
  [-179, 138],
  [-149, 146],
  [-164, 162],
];

interface Rival {
  model: CharacterModel;
  spot: number;
  returning: boolean; // true during the walk-in grace after a re-ambush
  grace: number;
}

export class OverpassShootout implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private readonly set = new THREE.Group();
  private ring!: InstHandle;
  private spotRing!: InstHandle;
  private spotBeam!: InstHandle;
  private beaconMat = mats.unique({ color: 0xff3030, emissive: 0xff2020, emissiveIntensity: 1.4 });
  private blip: Blip = { x: CX, z: CZ, color: '#ff5040', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private index = 0;
  private timeLeft = 0;
  private shoots = 0;
  private rivals: Rival[] = [];
  private returnT: number[] = SPOTS.map(() => -1); // -1 = not re-ambushing
  private cleared: boolean[] = SPOTS.map(() => false);

  constructor(private game: Game) {
    (game as any).overpassShootout = this;
    this.group.name = 'overpass-shootout';
    game.gfx.scene.add(this.group);
    this.set.name = 'overpass-shootout-set';
    this.group.add(this.set);
    this.buildDressing();
    this.set.visible = false;
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff5040, owner: this.group });
    this.spotRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0xff5040, owner: this.group, visible: false });
    this.spotBeam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 0.5, sy: 8, sz: 0.5, color: 0xff5040, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb0a0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'Down on the overpass - shootout over'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'overpass-shootout', name: 'OVERPASS', glyph: 'O', bg: '#5a1a12',
        rows: () => [
          { t: 'Overpass Shootout', s: this.active ? `Ambush ${this.index + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : '18:00-02:00, 4 cover points, finish pays ' + PAY.gig + ' dollars', c: '#ff5040' },
          { t: 'Start shootout', s: this.active ? 'Shootout live' : 'At -152, 120, on foot', act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private hasWeapons(): boolean {
    const w = (this.game as any).weapons;
    return !!w && typeof w === 'object';
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 18 || h < 2;
  }

  private buildDressing() {
    // One merged cover kit: barriers + crates + pillars around every spot,
    // one merged overpass deck slab, one merged beacon strip on the deck.
    const barriers: THREE.BufferGeometry[] = [];
    const crates: THREE.BufferGeometry[] = [];
    const pillars: THREE.BufferGeometry[] = [];
    const add = (list: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (ry) g.rotateY(ry);
      g.translate(x, y, z); list.push(g);
    };
    for (let i = 0; i < SPOTS.length; i++) {
      const [x, z] = SPOTS[i];
      add(barriers, x - 2.6, 0.55, z - 1.8, 4.6, 1.1, 0.8, 0.3);
      add(barriers, x + 2.6, 0.55, z + 1.8, 4.6, 1.1, 0.8, -0.3);
      add(barriers, x, 0.45, z - 3.4, 3.2, 0.9, 0.7, 0.12);
      add(crates, x - 1.4, 0.6, z + 1.2, 2.2, 1.2, 2.2, 0.25);
      add(crates, x + 1.5, 0.55, z - 1.1, 1.8, 1.1, 1.8, -0.15);
      add(pillars, x - 5, 1.6, z - 5, 1.2, 3.2, 1.2);
      add(pillars, x + 5, 1.6, z + 5, 1.2, 3.2, 1.2);
    }
    // Deck slab spanning the anchor, raised just above the road plane.
    add(barriers, CX, 0.18, 135, 46, 0.36, 46, 0);
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material, name: string) => {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = name; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.set.add(mesh);
    };
    mk(barriers, mats.std({ color: 0x9aa0a8, roughness: 0.85 }), 'overpass-barriers');
    mk(crates, mats.std({ color: 0x8a6a38, roughness: 0.85 }), 'overpass-crates');
    mk(pillars, mats.std({ color: 0x4a5560, roughness: 0.7, metalness: 0.4 }), 'overpass-pillars');
    // Beacon strip: a thin merged line along the deck, pulsed in update().
    const strips: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 6; i++) {
      const g = new THREE.BoxGeometry(2.4, 0.12, 0.6).toNonIndexed();
      g.translate(CX - 12 + i * 4.8, 0.42, 127); strips.push(g);
    }
    const sGeo = mergeGeometries(strips, false);
    strips.forEach((g) => g.dispose());
    if (sGeo) {
      const m = new THREE.Mesh(sGeo, this.beaconMat);
      m.name = 'overpass-beacon'; m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix();
      this.set.add(m);
    }
  }

  private start() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    if (!this.inHours()) {
      this.game.hud.toast('OVERPASS SHOOTOUT', 'Ambushes run 18:00-02:00');
      return;
    }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 6) {
      this.game.hud.toast('OVERPASS SHOOTOUT', 'Go to the overpass first');
      return;
    }
    this.set.visible = true;
    this.active = true; this.index = 0; this.timeLeft = DURATION;
    this.cleared = SPOTS.map(() => false);
    this.returnT = SPOTS.map(() => -1);
    this.clearRivals();
    try { this.game.wanted?.addHeat?.(100); } catch { /* wanted optional */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'overpass-shootout', text: 'Hold 4 cover points - break the ambush' });
    this.game.hud.toast('OVERPASS SHOOTOUT!', `4 ambush points in ${DURATION / 60} minutes - finish pays ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showSpot();
  }

  private showSpot() {
    const [x, z] = SPOTS[this.index];
    this.spotRing.set(x, 0.06, z, 2); this.spotRing.setVisible(true);
    this.spotBeam.set(x, 0, z, 1); this.spotBeam.setVisible(true);
    this.blip.x = x; this.blip.z = z; this.blip.color = '#ff5040'; this.blip.size = 9;
    if (!this.rivalAt(this.index)) this.spawnRival(this.index, false);
  }

  private rivalAt(spot: number): Rival | undefined {
    return this.rivals.find((r) => r.spot === spot);
  }

  private spawnRival(spot: number, returning: boolean) {
    if (this.rivals.length >= 4 || this.rivalAt(spot)) return;
    const [x, z] = SPOTS[spot];
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('gang', false, () => 0.31 + spot * 0.07)); } catch { /* default look */ }
    m.object.position.set(x + 4, 0, z + 3);
    m.object.rotation.y = Math.PI * 0.75;
    this.group.add(m.object);
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.rivals.push({ model: m, spot, returning, grace: returning ? 3 : 0 });
  }

  private removeRival(r: Rival) {
    this.group.remove(r.model.object);
    this.rivals.splice(this.rivals.indexOf(r), 1);
  }

  private clearRivals() {
    for (const r of [...this.rivals]) this.removeRival(r);
  }

  private payDriveOff(spot: number, midReturn: boolean) {
    const wanted = (this.game.wanted?.level ?? 0) > 0;
    const amount = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount, reason: midReturn ? 'mid-return drive-off' : 'overpass drive-off' });
    this.game.hud.toast(midReturn ? `MID-RETURN DRIVE-OFF ${spot + 1}/4` : `RIVAL DRIVEN OFF ${spot + 1}/4`,
      `+${amount} dollars${wanted ? ' (wanted bonus)' : ''}${midReturn ? ' - next return +10s' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    // Next re-ambush: 30 s, or 40 s when caught mid-return.
    this.returnT[spot] = RETURN_S + (midReturn ? MID_RETURN_COST : 0);
  }

  private driveOff(spot: number) {
    if (!this.active) return;
    const r = this.rivalAt(spot);
    if (!r) return;
    const midReturn = r.returning && r.grace > 0;
    this.removeRival(r);
    const first = spot === this.index && !this.cleared[spot];
    this.payDriveOff(spot, midReturn);
    if (first) {
      this.cleared[spot] = true;
      this.index++;
      if (this.index >= SPOTS.length) { this.finish(); return; }
      this.showSpot();
    }
    // Bonus (already-cleared) points only re-arm their return timer.
  }

  private finish() {
    this.shoots++;
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'overpass shootout complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'overpass-shootout', text: `All 4 ambushes broken - +${PAY.gig} dollars` });
    this.game.hud.toast('SHOOTOUT BROKEN!', `All 4 cover points held - +${PAY.gig} dollars (shootouts ${this.shoots})`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.end(true);
  }

  private end(ok = false, why = '') {
    if (!this.active) return;
    this.set.visible = false;
    this.active = false;
    this.clearRivals();
    this.returnT = SPOTS.map(() => -1);
    this.spotRing.setVisible(false); this.spotBeam.setVisible(false);
    this.setHud('');
    if (!ok && why) this.game.hud.toast('SHOOTOUT OVER', why);
  }

  private onTimeout() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'overpass-shootout', text: `Time up on ambush ${this.index + 1}/4` });
    this.end(false, `Out of time on ambush ${this.index + 1} of 4`);
  }

  private offerAt(x: number, z: number, spot: number, label: string, priority: number) {
    const p = this.game.player.position;
    if (this.game.dead || this.game.player.vehicle) return;
    if ((p.x - x) ** 2 + (p.z - z) ** 2 >= SPOT_R * SPOT_R) return;
    (this.game as any).interact?.offer({
      id: `overpass-shootout-${spot}`, x, y: 1, z, r: SPOT_R, priority, hold: HOLD_S,
      label, act: () => this.driveOff(spot),
    });
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear;
    if (!camNear) return;
    this.beaconMat.emissiveIntensity = this.active ? 1.6 + Math.sin(this.game.time * 6) * 1.1 : 0.5 + Math.sin(this.game.time * 2) * 0.25;
    if (!this.active) {
      this.ring.set(CX, 0.06, CZ, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setVisible(true);
      if (this.inHours()) {
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ff5040'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
        const p = this.game.player.position;
        if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
          (this.game as any).interact?.offer({
            id: 'overpass-shootout-start', x: CX, y: 1, z: CZ, r: 4.5, priority: 4,
            label: `Start overpass shootout - 4 ambush points, finish pays ${PAY.gig} dollars`,
            act: () => this.start(),
          });
        }
        this.setHud(`OVERPASS SHOOTOUT - 18:00-02:00, 4 cover points, ${DURATION / 60} minutes, finish pays ${PAY.gig} dollars - shootouts ${this.shoots}`);
      } else {
        this.setHud(`OVERPASS SHOOTOUT - ambushes run 18:00-02:00 (now ${String(Math.floor(this.game.gfx.timeOfDay)).padStart(2, '0')}:00)`);
      }
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.onTimeout(); return; }
    // Returning rivals: countdown, then re-ambush a cleared point.
    for (let i = 0; i < SPOTS.length; i++) {
      if (this.returnT[i] >= 0) {
        this.returnT[i] -= dt;
        if (this.returnT[i] <= 0) { this.returnT[i] = -1; if (!this.rivalAt(i)) this.spawnRival(i, true); }
      }
    }
    // Walk-in rivals walk toward their spot; grace counts down.
    for (const r of this.rivals) {
      if (r.returning) {
        r.grace -= dt;
        const [x, z] = SPOTS[r.spot];
        const o = r.model.object.position;
        const dx = x - o.x, dz = z - o.z, d = Math.hypot(dx, dz);
        if (d > 0.4) { o.x += (dx / d) * dt * 2.2; o.z += (dz / d) * dt * 2.2; r.model.object.rotation.y = Math.atan2(dx, dz); }
        if (r.grace <= 0) r.returning = false;
      }
    }
    const [sx, sz] = SPOTS[this.index];
    this.spotRing.set(sx, 0.06, sz, 2 + Math.sin(this.game.time * 5) * 0.35);
    this.blip.x = sx; this.blip.z = sz;
    this.game.frameBlips.push(this.blip);
    const armed = this.hasWeapons();
    const cur = this.rivalAt(this.index);
    if (cur) {
      this.offerAt(sx, sz, this.index,
        `${armed ? 'Hold to fire - drive off rival' : 'Hold to drive off rival'} ${this.index + 1}/4 - +${PAY.petty} dollars${(this.game.wanted?.level ?? 0) > 0 ? ' (+25% wanted bonus)' : ''}`,
        5);
    }
    // Bonus offers on re-ambushed (already cleared) points.
    for (let i = 0; i < SPOTS.length; i++) {
      if (i === this.index || !this.cleared[i]) continue;
      const r = this.rivalAt(i);
      if (!r) continue;
      const [x, z] = SPOTS[i];
      this.offerAt(x, z, i, r.returning && r.grace > 0
        ? `Mid-return rival - hold to drive off (next return +10s)`
        : `Re-ambush at point ${i + 1} - hold to drive off, +${PAY.petty} dollars`, 3);
    }
    const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
    const p = this.game.player.position;
    const returns = this.rivals.filter((r) => r.spot !== this.index).length;
    this.setHud(`AMBUSH ${this.index + 1}/4 - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - sx, p.z - sz))}m to cover${returns ? ` - ${returns} rival(s) returning` : ''} - finish pays ${PAY.gig} dollars`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, index: this.index,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      rivals: this.rivals.length, shoots: this.shoots, inHours: this.inHours(),
      x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.set.visible = false;
    this.active = false;
    this.clearRivals();
    try { this.ring.remove(); this.spotRing.remove(); this.spotBeam.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.beaconMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).overpassShootout;
  }
}
