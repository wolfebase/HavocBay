import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// Mermaid Pearl Tide (Sunset Shore, -78, 582, sand at y -0.6): the foam is
// the return. A pearl only trades UP while the foam ring is RISING - throw
// on the rise, not into the falling surf. A falling-foam throw costs 10 s;
// a throw at the foam's low trough is lost to sea for good (-10 s, fresh
// starter). Bank 4 upgrades in 4 minutes for PAY.big. Open 08:00-18:00,
// rain narrows the rise. Throws are tap offers. One strong shape (coral
// stall, PEARL sign, lantern post, one parked car), one moving thing (the
// foam ring and the pearl lamps rise together on one emissive material).
const CX = -78, CZ = 582;
const WATER_X = -91; // 13 m west of the stall: the waterline / surf zone
const NEAR = 300;
const OPEN_H = 8, CLOSE_H = 18;
const RUN_TIME = 240;
const GOAL = 4;
const RETURN_DELAY = 2.4;
const CYCLE = 9; // seconds per foam cycle
const TIERS = ['SHELL', 'ROSE', 'OPAL', 'SIREN'] as const;
const TIER_COLORS = [0xd8cfc0, 0xff9ec6, 0x9be8ff, 0xffd23f];
const TIER_SIZE = [0.16, 0.2, 0.24, 0.3];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
type Outcome = 'up' | 'same' | 'lost';

export class MermaidPearlTide implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff9ec6', size: 9 };
  private ring: InstHandle | null = null;
  private pearls!: InstBatch;
  private foam!: THREE.Mesh;
  private orbs: THREE.Mesh[] = [];
  private poleHandles: InstHandle[] = [];
  private wave!: THREE.Group;
  // One unique emissive material drives foam ring + pearl lamps; wave + sand
  // are the only other materials this feature owns (3 total).
  private foamMat = mats.unique({ color: 0x0a3a44, emissive: 0x2ee8ff, emissiveIntensity: 1.2, roughness: 0.35, transparent: true, opacity: 0.92 });
  private waveMat = mats.uniqueBasic({ color: 0x2fa8c9, transparent: true, opacity: 0.7, depthWrite: false, side: THREE.DoubleSide });
  private geos: THREE.BufferGeometry[] = [];
  private car: Vehicle | null = null;
  private gy = -0.6; // sand height at the stall
  // run state
  private active = false;
  private runT = 0;
  private upgrades = 0;
  private heldTier = 0;
  private collected: number[] = [];
  private throws = 0;
  private lost = 0;
  private bad = 0;
  private waveT = 0;
  private pearlState: 'held' | 'flying' | 'waiting' = 'held';
  private pearlT = 0;
  private fromX = CX; private fromZ = CZ;
  private throwZ = CZ;
  private outcome: Outcome = 'up';
  private rainFactor = 0;
  private tideAcc = 0;
  private cooldown = 0;
  private wins = 0;

  constructor(private game: Game) {
    (game as any).mermaidPearlTide = this;
    this.group.name = 'mermaid-pearl-tide';
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* -0.6 fallback */ }
    this.group.position.y = this.gy;
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    this.wave = this.buildWave();
    this.group.add(this.wave);
    this.buildFoam();
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.08, z: CZ, scale: 3, color: 0xff9ec6, owner: this.group });
    this.pearls = inst.batch('sphere', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(1, 1, 1) });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    if (this.game.hud?.region) this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(); });
    this.refreshPearls();
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private raining(): boolean {
    try {
      const w = (this.game as any).weather;
      if (!w) return false;
      if (w.raining === true) return true;
      if (typeof w.cur?.rain === 'number' && w.cur.rain > 0.3) return true;
      return w.name === 'rain' || w.name === 'storm';
    } catch { return false; }
  }

  // The foam rises for the first half of the cycle (rain ends the rise early).
  private riseEnd(): number { return 0.5 - this.rainFactor * 0.12; }
  private phase(): number { return (this.waveT % CYCLE) / CYCLE; }
  private rising(): boolean { return this.phase() < this.riseEnd(); }
  // 0 at the trough, 1 at the crest, 0 again - the ring and lamps share this.
  private foamHeight(): number { return Math.sin(this.phase() * Math.PI); }
  private outcomeFor(phase: number): Outcome {
    if (phase < this.riseEnd()) return 'up';
    return phase < 0.85 ? 'same' : 'lost';
  }

  private buildDressing() {
    // At most 6 PropKit props, only the kinds the rebuild asks for.
    props.add(this.group, 'stall', { x: CX, z: CZ, rotY: -Math.PI / 2, text: 'PEARL TIDE', color: 0xff7a5c });
    props.add(this.group, 'sign', { x: CX + 4, z: CZ + 4.5, rotY: 0, text: 'PEARL', color: 0x2ec4c6 });
    props.add(this.group, 'lamp', { x: CX - 5.5, z: CZ + 3.5, color: 0x2ec4c6 });
    props.add(this.group, 'desk', { x: CX + 3.5, z: CZ - 2.5, rotY: -0.3, text: 'TRADE', color: 0xff7a5c });
    props.add(this.group, 'barrels', { x: CX + 5.5, z: CZ + 2, color: 0x2ec4c6 });
    props.add(this.group, 'cones', { x: CX + 1, z: CZ + 6.8, rotY: Math.PI / 2, color: 0xff7a5c });
    // Flat sand pads under the stall and the car: one merged mesh, shared sand material.
    const parts: THREE.BufferGeometry[] = [];
    const stallPad = new THREE.BoxGeometry(11, 0.25, 9).toNonIndexed(); stallPad.translate(CX + 1, 0.12, CZ + 0.5);
    const carPad = new THREE.BoxGeometry(6, 0.25, 5).toNonIndexed(); carPad.translate(CX + 10, 0.12, CZ + 5);
    parts.push(stallPad, carPad);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0xd9c49a, roughness: 1 }));
      mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // One parked real car on the dry sand, turquoise to match the foam.
    try {
      this.car = this.game.spawnVehicle('sports', new THREE.Vector3(CX + 10, this.gy + 0.9, CZ + 5), Math.PI / 2, 0x2ec4c6);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private buildFoam() {
    const geo = new THREE.TorusGeometry(3.2, 0.18, 8, 28);
    this.geos.push(geo);
    this.foam = new THREE.Mesh(geo, this.foamMat);
    this.foam.rotation.x = Math.PI / 2;
    this.foam.position.set(WATER_X, 0.15, CZ);
    this.foam.castShadow = false;
    this.foam.userData.noBatch = true;
    this.group.add(this.foam);
    // Four pearl lamps: SharedInst poles, orbs on the same foamMat so they rise with the ring.
    const orbGeo = new THREE.SphereGeometry(0.18, 10, 8);
    this.geos.push(orbGeo);
    for (let i = 0; i < 4; i++) {
      const x = CX - 3.5 + i * 2.3, z = CZ + 3.2;
      this.poleHandles.push(inst.add('pole', { x, y: this.gy, z, sx: 0.07, sy: 1.1, sz: 0.07, color: 0x2ec4c6, owner: this.group }));
      const orb = new THREE.Mesh(orbGeo, this.foamMat);
      orb.position.set(x, 1.25, z);
      orb.castShadow = false;
      this.group.add(orb);
      this.orbs.push(orb);
    }
  }

  private buildWave(): THREE.Group {
    const g = new THREE.Group(); g.name = 'pearl-wave';
    const shellGeo = new THREE.CylinderGeometry(3.4, 3.4, 13, 12, 1, true, Math.PI * 0.1, Math.PI * 0.9);
    shellGeo.rotateZ(Math.PI / 2);
    shellGeo.rotateX(Math.PI / 2);
    this.geos.push(shellGeo);
    const shell = new THREE.Mesh(shellGeo, this.waveMat);
    shell.castShadow = false; shell.position.y = 0.7;
    const faceGeo = new THREE.PlaneGeometry(13, 5.5).rotateX(-Math.PI / 2);
    this.geos.push(faceGeo);
    const face = new THREE.Mesh(faceGeo, this.waveMat);
    face.castShadow = false; face.position.y = 0.25;
    g.add(shell, face);
    g.position.set(WATER_X, 0, CZ);
    g.userData.noBatch = true;
    return g;
  }

  start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!this.open()) { this.game.hud.toast('PEARL TIDE CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.active = true;
    this.runT = RUN_TIME;
    this.upgrades = 0;
    this.heldTier = 0;
    this.collected.length = 0;
    this.throws = 0; this.lost = 0; this.bad = 0;
    this.pearlState = 'held'; this.cooldown = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'mermaid-pearl-tide', text: 'Throw on the foam rise, trade up 4 pearls' });
    this.game.hud.toast('PEARL TIDE', `Throw on the rise - 4 upgrades in 4 minutes pays ${PAY.big} dollars`);
    this.refreshPearls();
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.pearlState = 'held';
    this.setHud('');
    this.refreshPearls();
  }

  private finish(win: boolean) {
    if (win) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'mermaid pearl tide' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'mermaid-pearl-tide' });
      this.game.hud.toast('FOUR PEARLS!', `+${PAY.big} dollars - the mermaid tips her hat`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* audio optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'mermaid-pearl-tide' });
      this.game.hud.toast('TIDE TAKES BACK', `${this.upgrades} of ${GOAL} upgrades banked`);
    }
    this.stop();
  }

  private penalty(big: string, small: string) {
    this.runT = Math.max(0, this.runT - 10);
    this.game.hud.toast(big, `${small} -10 s`);
  }

  private throwPearl() {
    if (!this.active || this.pearlState !== 'held' || this.cooldown > 0) return;
    const p = this.game.player.position;
    this.fromX = p.x; this.fromZ = p.z;
    this.throwZ = CZ + (Math.random() - 0.5) * 4;
    // The throw is scored NOW, on the foam as the player sees it - not on
    // whatever the wave happens to be doing when the pearl floats back.
    this.outcome = this.outcomeFor(this.phase());
    this.pearlState = 'flying'; this.pearlT = 0; this.throws++;
  }

  private resolveReturn() {
    const thrownTier = this.heldTier;
    if (this.outcome === 'up') {
      const got = Math.min(3, thrownTier + 1);
      this.collected.push(got);
      this.upgrades++;
      this.game.hud.toast('THE FOAM TRADES UP', `${TIERS[thrownTier]} back as a ${TIERS[got]} - ${this.upgrades}/${GOAL}`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(WATER_X, 1, CZ) }); } catch { /* audio optional */ }
    } else if (this.outcome === 'same') {
      this.bad++;
      this.penalty('FALLING FOAM', `The same ${TIERS[thrownTier]} pearl comes back`);
    } else {
      this.lost++;
      this.penalty('LOST TO SEA', `The trough takes the ${TIERS[thrownTier]} pearl for good`);
    }
    this.heldTier = 0;
    this.pearlState = 'held';
    this.cooldown = 0.5;
    this.refreshPearls();
    if (this.upgrades >= GOAL) this.finish(true);
  }

  // Batch positions are in the owner's (group) space: local y, not world y.
  private refreshPearls() {
    if (!this.pearls) return;
    _m.makeScale(TIER_SIZE[this.heldTier] * 2, TIER_SIZE[this.heldTier] * 2, TIER_SIZE[this.heldTier] * 2);
    _m.setPosition(CX - 2.2, 0.55, CZ + 1.6);
    this.pearls.setMatrixAt(0, _m);
    this.pearls.setColorAt(0, _c.setHex(TIER_COLORS[this.heldTier]));
    _m.makeScale(0.01, 0.01, 0.01); _m.setPosition(CX, -1, CZ);
    this.pearls.setMatrixAt(1, _m);
    for (let i = 0; i < 4; i++) {
      const t = this.collected[i];
      if (t === undefined) {
        _m.makeScale(0.01, 0.01, 0.01); _m.setPosition(CX, -1, CZ);
      } else {
        _m.makeScale(TIER_SIZE[t] * 2, TIER_SIZE[t] * 2, TIER_SIZE[t] * 2);
        _m.setPosition(CX - 3 + i * 2, 0.4, CZ - 3.4);
      }
      this.pearls.setMatrixAt(2 + i, _m);
      if (t !== undefined) this.pearls.setColorAt(2 + i, _c.setHex(TIER_COLORS[t]));
    }
  }

  private updateThrownPearl(d: number) {
    if (this.pearlState === 'flying') {
      this.pearlT += d / 0.8;
      const t = Math.min(1, this.pearlT);
      const x = this.fromX + (WATER_X - 2 - this.fromX) * t;
      const z = this.fromZ + (this.throwZ - this.fromZ) * t;
      _m.makeScale(TIER_SIZE[this.heldTier] * 2, TIER_SIZE[this.heldTier] * 2, TIER_SIZE[this.heldTier] * 2);
      _m.setPosition(x, 0.5 + Math.sin(t * Math.PI) * 2.4, z);
      this.pearls.setMatrixAt(1, _m);
      this.pearls.setColorAt(1, _c.setHex(TIER_COLORS[this.heldTier]));
      if (t >= 1) { this.pearlState = 'waiting'; this.pearlT = 0; }
    } else if (this.pearlState === 'waiting') {
      this.pearlT += d;
      _m.makeScale(TIER_SIZE[this.heldTier] * 2, TIER_SIZE[this.heldTier] * 2, TIER_SIZE[this.heldTier] * 2);
      _m.setPosition(WATER_X - 2 + Math.sin(this.game.time * 3) * 0.3, 0.35 + this.foamHeight() * 0.5, this.throwZ);
      this.pearls.setMatrixAt(1, _m);
      if (this.pearlT >= RETURN_DELAY) this.resolveReturn();
    }
  }

  private offerStart() {
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 36) return;
    (this.game as any).interact?.offer({
      id: 'mermaid-pearl-tide-start', x: CX, y: 1, z: CZ, r: 4, priority: 3,
      label: this.open() ? `Pearl Tide - 4 upgrades in 4 minutes, ${PAY.big} dollars` : `Pearl Tide opens ${OPEN_H}:00`,
      act: () => this.start(),
    });
  }

  private offerThrow(rising: boolean) {
    if (this.pearlState !== 'held' || this.cooldown > 0) return;
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 30) return;
    (this.game as any).interact?.offer({
      id: 'mermaid-pearl-tide-throw', x: CX, y: 1, z: CZ, r: 4, priority: 4,
      label: rising ? `Throw ${TIERS[this.heldTier]} pearl - FOAM RISING, trade up!` : `Throw ${TIERS[this.heldTier]} pearl - falling foam, -10 s`,
      act: () => this.throwPearl(),
    });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.tideAcc += d;
    if (this.tideAcc >= 1) {
      this.tideAcc = 0;
      const w = (this.game as any).weather;
      this.rainFactor = w ? Math.max(0, Math.min(1, typeof w.cur?.rain === 'number' ? w.cur.rain : w.raining ? 0.75 : 0)) : 0;
      this.blip.color = this.raining() ? '#7fe8ff' : '#ff9ec6';
    }
    this.waveT += d * (1 + this.rainFactor * 0.3);
    const phase = this.phase();
    const rise = this.foamHeight();
    const rising = phase < this.riseEnd();
    // The one moving thing: foam ring + pearl lamps + wave all ride the rise.
    this.foam.position.y = 0.15 + rise * 0.85;
    const fs = 0.85 + rise * 0.35;
    this.foam.scale.set(fs, fs, fs);
    this.foamMat.emissiveIntensity = 0.8 + rise * 1.6;
    for (const orb of this.orbs) orb.position.y = 1.25 + rise * 0.85;
    this.wave.position.x = WATER_X + 4 - phase * 8;
    this.wave.position.y = rise * 0.3;
    this.waveMat.opacity = 0.5 + rise * 0.3;
    this.ring?.set(CX, this.gy + 0.08, CZ, 3 + rise * 0.4);
    this.ring?.setColor(this.open() ? 0xff9ec6 : 0x666666);
    this.ring?.setVisible(true);
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.active) {
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49 && !this.game.player.vehicle) {
        this.setHud(this.open() ? 'PEARL TIDE - throw on the foam rise, trade up 4' : `PEARL TIDE - opens ${OPEN_H}:00`);
      } else this.setHud('');
      this.offerStart();
      return;
    }
    if (!this.open()) { this.stop(); return; }
    this.runT -= d;
    if (this.cooldown > 0) this.cooldown -= d;
    if (this.runT <= 0) { this.finish(false); return; }
    this.updateThrownPearl(d);
    const stateTxt = this.pearlState === 'flying' ? ' - pearl in the air' : this.pearlState === 'waiting' ? ' - foam bringing it back' : '';
    this.setHud(`PEARLS ${this.upgrades}/${GOAL} - ${Math.ceil(this.runT)}s - FOAM ${rising ? 'RISING, throw now!' : 'FALLING, wait'}${stateTxt}`);
    this.offerThrow(rising);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, upgrades: this.upgrades, goal: GOAL,
      timeLeft: Math.max(0, Math.round(this.runT)), heldTier: TIERS[this.heldTier], held: this.heldTier,
      rising: this.rising(), foam: +this.foamHeight().toFixed(2), phase: +this.phase().toFixed(2),
      outcome: this.outcome, pearlState: this.pearlState, throws: this.throws, lost: this.lost, bad: this.bad,
      wins: this.wins, open: this.open(), raining: this.raining(), x: CX, z: CZ,
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.setHud('');
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.foamMat.dispose();
    this.waveMat.dispose();
    this.pearls?.dispose();
    this.ring?.remove();
    for (const h of this.poleHandles) h.remove();
    this.hud?.remove();
    delete (this.game as any).mermaidPearlTide;
  }
}
