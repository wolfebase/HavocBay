import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { Getaway } from './Getaway';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 232, CZ = -316;
const NEAR = 350;
const HEIST_TIME = 240;
const RELOCK_TIME = 30;
const CATCH_DIST = 3;
const CATCH_CD = 6;
const PENALTY = 10;
const SX = 208, SZ = -310; // compact shell west of road x=246, north of road z=-328
const GATE_Z = -306;

interface Gate {
  x: number; z: number; name: string;
  panel: THREE.Mesh; mat: THREE.MeshStandardMaterial;
  open: boolean; everOpened: boolean; relockT: number; code: number;
  slide: number;
}

export class GarageGateCodeHeist implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private gates: Gate[] = [];
  private guard: CharacterModel | null = null;
  private guardWp = 0;
  private guardCd = 0;
  private timeLeft = HEIST_TIME;
  private blip: Blip = { x: CX, z: CZ, color: '#ff5a3c', size: 9 };
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private best = 0;
  private getaway: Getaway;
  private static GUARD_WPS: readonly (readonly [number, number])[] = [
    [194, -313], [222, -313], [222, -305], [194, -305],
  ];

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[317, -274, 'the blue back door'], [274, -175, 'the parcel shelf'], [356, -257, 'the old phone box']], 120, 'garage takings');
    (game as any).garageGateCodeHeist = this;
    this.group.name = 'garage-gate-code-heist';
    this.game.gfx.scene.add(this.group);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-gate-heist') ?? '{}').best) || 0; } catch { this.best = 0; }
    // game.garage is the safehouse store (12,40) - no gate API at this site,
    // so the facade below is a self-contained merged fallback.
    if ((game as any).garage?.debug) (game as any).garage.debug();
    this.buildShell();
    this.buildGates();
    this.buildGuard();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0xff5a3c, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.fail('You went down - the gates sealed'); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'gate-heist', name: 'GATE HEIST', glyph: 'G', bg: '#c0392b',
      rows: () => [
        { t: 'Garage gates', s: this.active ? `Heist live - ${this.openCount()}/4 open` : (this.open() ? 'Open 21:00-04:00' : 'Closed - 21:00-04:00'), c: '#ffd23f' },
        { t: 'Start at the pad', s: `${PAY.heist} dollars if all 4 stay open`, act: () => this.start() },
      ],
    });
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 21 || h < 4;
  }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number) {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(x, y, z);
    parts.push(g.toNonIndexed());
  }

  private buildShell() {
    const parts: THREE.BufferGeometry[] = [];
    this.box(parts, 36, 0.3, 14, SX, -0.15, SZ);
    this.box(parts, 36, 7, 1.4, SX, 3.5, SZ + 7);
    this.box(parts, 1.4, 7, 14, SX - 18.1, 3.5, SZ);
    this.box(parts, 1.4, 7, 14, SX + 18.1, 3.5, SZ);
    this.box(parts, 36, 0.6, 14, SX, 7.3, SZ);
    for (const dx of [-14, -5, 5, 14]) this.box(parts, 1.1, 7, 1.1, SX + dx, 3.5, SZ + 5.6);
    const merged = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    const shell = new THREE.Mesh(merged, mats.std({ color: 0x4a5058, roughness: 0.9 }));
    shell.receiveShadow = true;
    shell.matrixAutoUpdate = false; shell.updateMatrix();
    this.group.add(shell);
    const trim: THREE.BufferGeometry[] = [];
    this.box(trim, 36, 0.5, 0.5, SX, 7.05, SZ + 6.6);
    for (const dx of [-14, -4.7, 4.7, 14]) {
      this.box(trim, 0.4, 3.6, 0.4, SX + dx - 2.5, 1.8, GATE_Z + 1.6);
      this.box(trim, 0.4, 3.6, 0.4, SX + dx + 2.5, 1.8, GATE_Z + 1.6);
      this.box(trim, 5.4, 0.4, 0.4, SX + dx, 3.7, GATE_Z + 1.6);
      this.box(trim, 0.7, 0.9, 0.25, SX + dx - 3.1, 1.4, GATE_Z + 1.1);
    }
    const trimMerged = mergeGeometries(trim, false);
    trim.forEach((p) => p.dispose());
    if (!trimMerged) return;
    this.myGeos.push(trimMerged);
    const frame = new THREE.Mesh(trimMerged, mats.std({ color: 0xb8862a, roughness: 0.45, metalness: 0.7 }));
    frame.matrixAutoUpdate = false; frame.updateMatrix();
    this.group.add(frame);
  }

  private buildGates() {
    const geo = new THREE.BoxGeometry(4.6, 3.2, 0.18);
    this.myGeos.push(geo);
    const names = ['BAY 1', 'BAY 2', 'BAY 3', 'BAY 4'];
    for (let i = 0; i < 4; i++) {
      const x = SX + [-14, -4.7, 4.7, 14][i];
      const mat = mats.unique({ color: 0x8a8f96, roughness: 0.5, metalness: 0.6, emissive: 0xff3020, emissiveIntensity: 0.35 });
      this.myMats.push(mat);
      const panel = new THREE.Mesh(geo, mat);
      panel.position.set(x, 1.6, GATE_Z);
      panel.castShadow = false;
      panel.userData.noBatch = true;
      this.group.add(panel);
      this.gates.push({ x, z: GATE_Z, name: names[i], panel, mat, open: false, everOpened: false, relockT: 0, code: 1000 + i * 111, slide: 0 });
    }
  }

  private buildGuard() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('gang', false, () => 0.37));
    const wp = GarageGateCodeHeist.GUARD_WPS[0];
    m.object.position.set(wp[0], 0, wp[1]);
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.group.add(m.object);
    this.guard = m;
  }

  private openCount(): number { return this.gates.reduce((n, g) => n + (g.open ? 1 : 0), 0); }

  private start() {
    if (this.active || !this.open()) return;
    this.active = true;
    this.timeLeft = HEIST_TIME;
    this.guardCd = 0;
    for (const g of this.gates) {
      g.open = false; g.everOpened = false; g.relockT = 0; g.code = 1000 + Math.floor(Math.random() * 9000);
      g.mat.emissive.setHex(0xff3020); g.mat.emissiveIntensity = 0.35;
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'garage-gate-code-heist', text: 'Crack 4 garage gates in 4 minutes - dodge the guard, then get away' });
    this.game.hud.toast('GATE CODE HEIST', '4 gates in order - keep them all open at once');
    this.playSound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  private playSound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* no audio yet */ }
  }

  private crack(g: Gate) {
    if (!this.active || g.open) return;
    const wanted = (this.game.wanted?.level ?? 0) > 0;
    g.open = true;
    const relocked = g.everOpened;
    g.everOpened = true;
    g.relockT = RELOCK_TIME;
    g.mat.emissive.setHex(0x2aff5a); g.mat.emissiveIntensity = 0.6;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `cracked ${g.name}` });
    if (relocked) {
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      this.game.hud.toast(`${g.name} RE-CRACKED`, `-${PENALTY} seconds - +${pay} dollars`);
    } else {
      this.game.hud.toast(`${g.name} OPEN - CODE ${g.code}`, wanted ? `+${pay} dollars (wanted bonus) - re-locks in 30s` : `+${pay} dollars - re-locks in 30s`);
    }
    this.playSound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
    if (this.openCount() >= this.gates.length && !this.getaway.on) { this.ring.setVisible(false); this.setHud(''); this.getaway.start(() => this.finish(), () => this.fail('The getaway failed - the gates were re-locked')); }
    else if (this.timeLeft <= 0) this.fail('Out of time - the yard sealed');
  }

  private finish() {
    this.getaway.stop();
    this.active = false;
    this.ring.setVisible(false);
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'garage gate heist complete' });
    try { this.game.wanted?.addHeat(100); } catch { /* heat optional */ }
    this.game.bus.emit('mission', { kind: 'pass', id: 'garage-gate-code-heist' });
    this.game.hud.toast('HEIST COMPLETE', `All 4 gates open - +${PAY.heist} dollars`);
    this.playSound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    if (this.openCount() > this.best) { this.best = this.openCount(); try { localStorage.setItem('havocbay-gate-heist', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
    const m = (this.game as any).music; if (m?.playing !== undefined && typeof m.setMood === 'function') m.setMood('drive');
  }

  private fail(why: string) {
    if (!this.active) return;
    this.getaway.stop();
    this.active = false;
    this.ring.setVisible(false);
    for (const g of this.gates) { g.open = false; g.relockT = 0; g.mat.emissive.setHex(0xff3020); g.mat.emissiveIntensity = 0.35; }
    this.game.bus.emit('mission', { kind: 'fail', id: 'garage-gate-code-heist' });
    this.game.hud.toast('HEIST FAILED', why);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private updateGuard(dt: number) {
    const c = this.guard;
    if (!c) return;
    const wp = GarageGateCodeHeist.GUARD_WPS[this.guardWp];
    const dx = wp[0] - c.object.position.x, dz = wp[1] - c.object.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.4) { this.guardWp = (this.guardWp + 1) % GarageGateCodeHeist.GUARD_WPS.length; c.play('idle', 0.2); return; }
    const speed = this.active ? 2.9 : 1.4;
    c.object.position.x += (dx / dist) * speed * dt;
    c.object.position.z += (dz / dist) * speed * dt;
    c.object.rotation.y = Math.atan2(dx, dz);
    c.play('walk', 0.15);
    c.update(dt);
    if (!this.active || this.guardCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - c.object.position.x, p.z - c.object.position.z) < CATCH_DIST) {
      this.guardCd = CATCH_CD;
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      try { this.game.wanted?.addHeat(25); } catch { /* heat optional */ }
      this.game.hud.toast('GUARD SPOTTED YOU', `-${PENALTY} seconds - break line of sight`);
      this.playSound('/assets/audio/kenney-interface-sounds/back_001.ogg', 0.4);
      if (this.timeLeft <= 0) this.fail('The guard caught you');
    }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (this.guardCd > 0) this.guardCd -= dt;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 140 * 140) this.updateGuard(dt);
    for (const g of this.gates) {
      const target = g.open ? 1.85 : 0;
      g.slide += (target - g.slide) * Math.min(1, dt * 3);
      g.panel.position.y = 1.6 + g.slide;
      if (g.open && g.relockT > 0) {
        g.relockT -= dt;
        if (g.relockT <= 6) g.mat.emissiveIntensity = 0.4 + Math.sin(this.game.time * 10) * 0.3;
        if (g.relockT <= 0) {
          g.open = false;
          g.mat.emissive.setHex(0xff3020); g.mat.emissiveIntensity = 0.35;
          this.game.hud.toast(`${g.name} RE-LOCKED`, 'Crack it again before time runs out');
          this.playSound('/assets/audio/kenney-interface-sounds/back_001.ogg', 0.35);
          if (!this.active) break;
        }
      }
    }
    const open = this.open();
    if (!open) {
      if (this.active) this.fail('The yard locked up for the night');
      this.setHud('GATE HEIST - open 21:00 to 04:00');
      this.ring.setVisible(false);
      return;
    }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    if (!this.active) {
      this.setHud(this.best > 0 ? `GATE HEIST - best ${this.best}/4 - 21:00 to 04:00` : 'GATE HEIST - 21:00 to 04:00');
      this.ring.set(CX, 0.06, CZ, 2 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setVisible(true);
      if (onFoot && interact && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        interact.offer({ id: 'garage-gate-heist-start', x: CX, y: 1, z: CZ, r: 4, priority: 5, hold: 1, label: `Start gate code heist - ${PAY.heist} dollars, then get away`, act: () => this.start() });
      }
      return;
    }
    const next = this.gates.find((g) => !g.open);
    if (!next) return;
    this.blip.x = next.x; this.blip.z = next.z; this.blip.color = '#ff5a3c';
    this.game.frameBlips.push(this.blip);
    this.ring.set(next.x, 0.06, next.z, 2.4 + Math.sin(this.game.time * 4) * 0.3);
    this.ring.setVisible(true);
    if (onFoot && interact && (p.x - next.x) ** 2 + (p.z - next.z) ** 2 < 16) {
      interact.offer({ id: `garage-gate-heist-${next.name}`, x: next.x, y: 1, z: next.z, r: 3.5, priority: 6, hold: 1.5, label: `Enter code ${next.code} - open ${next.name} - ${PAY.petty} dollars`, act: () => this.crack(next) });
    }
    const openRelock = this.gates.filter((g) => g.open).map((g) => `${g.name} ${Math.max(0, Math.ceil(g.relockT))}s`).join('  ');
    this.setHud(`GATE ${this.openCount()}/4 OPEN - ${Math.max(0, Math.ceil(this.timeLeft))}s - NEXT ${next.name} CODE ${next.code}${openRelock ? '  |  ' + openRelock : ''}`);
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) this.fail('Out of time - the gates re-locked');
  }

  busy(): boolean { return this.active || this.getaway.on; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      open: this.open(),
      opened: this.openCount(),
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      gates: this.gates.length,
      hasGuard: !!this.guard,
    };
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).garageGateCodeHeist;
  }
}
