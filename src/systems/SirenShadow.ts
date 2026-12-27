import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = -108, CZ = 132; // shelter park (was 0, 82: platform stood on the crossing)
const NEAR = 280;
const HIDE_LEN = 240;
const SWEEP_LEN = 15;
const SWEEP_ACTIVE = 2.5;

interface Zone { x: number; z: number; side: number; ring: InstHandle; disc: InstHandle; shadowed: boolean; }

export class SirenShadow implements System {
  static anchor = { x: CX, z: CZ, r: 240 }; // zones span x -123..123, so the anchor must still cover every ring
  private group = new THREE.Group();
  private zones: Zone[] = [];
  private targetBeam: InstHandle;
  private beacon: InstHandle;
  private sweepMat = mats.uniqueBasic({ color: 0xff3040, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide });
  private sweepMesh: THREE.Mesh;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#7fe8ff', size: 9 };
  private disposed = false;
  private active = false;
  private left = 0;
  private acc = 0;
  private sweepCycle = -1;
  private spotted = 0;
  private sweepsSurvived = 0;
  private inShadow = false;
  private shadowSide = 1;
  private lastHour = -1;
  private targetIdx = -1;

  constructor(private game: Game) {
    (game as any).sirenShadow = this;
    this.group.name = 'siren-shadow';
    this.game.gfx.scene.add(this.group);
    this.buildShelter();
    this.buildZones();
    this.targetBeam = inst.add('beam', { x: CX, y: 0, z: CZ + 11, sx: 3, sy: 22, sz: 3, color: 0x7fe8ff, owner: this.group, visible: false });
    this.beacon = inst.add('orb', { x: CX, y: 4.6, z: CZ + 11, scale: 0.45, color: 0x7fe8ff, owner: this.group });
    const geo = new THREE.PlaneGeometry(4, 7);
    this.sweepMesh = new THREE.Mesh(geo, this.sweepMat);
    this.sweepMesh.position.set(-160, 3.5, CZ);
    this.sweepMesh.visible = false;
    this.sweepMesh.renderOrder = 5;
    this.group.add(this.sweepMesh);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9be8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'BUSTED', 'You went down in the open'); });
  }

  private buildShelter() {
    const dark: THREE.BufferGeometry[] = [];
    const wood: THREE.BufferGeometry[] = [];
    const roof = new THREE.BoxGeometry(9, 0.35, 6.5).toNonIndexed(); roof.translate(CX, 3.4, CZ + 11); dark.push(roof);
    const sign = new THREE.BoxGeometry(5, 1.1, 0.25).toNonIndexed(); sign.translate(CX, 2.5, CZ + 8.1); dark.push(sign);
    for (const dx of [-4, 4]) for (const dz of [-2.8, 2.8]) {
      const pole = new THREE.BoxGeometry(0.28, 3.4, 0.28).toNonIndexed(); pole.translate(CX + dx, 1.7, CZ + 11 + dz); dark.push(pole);
    }
    const counter = new THREE.BoxGeometry(6.4, 1.05, 1.4).toNonIndexed(); counter.translate(CX, 0.52, CZ + 9.2); wood.push(counter);
    const crate = new THREE.BoxGeometry(1.1, 1.1, 1.1).toNonIndexed(); crate.translate(CX - 5.2, 0.55, CZ + 11.8); wood.push(crate);
    const crate2 = new THREE.BoxGeometry(0.9, 0.9, 0.9).toNonIndexed(); crate2.translate(CX + 5.2, 0.45, CZ + 10.6); wood.push(crate2);
    const dg = mergeGeometries(dark, false);
    if (dg) {
      dark.forEach((g) => g.dispose());
      const m = new THREE.Mesh(dg, mats.std({ color: 0x1d2b3a, roughness: 0.75 }));
      m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
    } else dark.forEach((g) => g.dispose());
    const wg = mergeGeometries(wood, false);
    if (wg) {
      wood.forEach((g) => g.dispose());
      const m = new THREE.Mesh(wg, mats.look('wood'));
      m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
    } else wood.forEach((g) => g.dispose());
  }

  private buildZones() {
    const xs = [-123, -82, -41, 0, 41, 82, 123];
    for (let i = 0; i < xs.length; i++) {
      const side = i % 2 === 0 ? 1 : -1;
      const x = xs[i], z = CZ + side * 11;
      const ring = inst.add('ring', { x, y: 0.06, z, scale: 9, color: 0x7fe8ff, owner: this.group });
      const disc = inst.add('shadow', { x, y: 0.05, z, scale: 9, color: 0x224455, owner: this.group });
      this.zones.push({ x, z, side, ring, disc, shadowed: side === this.shadowSide });
    }
    this.refreshZoneLooks();
  }

  private wanted(): any { return (this.game as any).wanted ?? this.game.wanted; }
  private hour(): number { return this.game.gfx?.timeOfDay ?? 20; }
  private inHours(): boolean { const h = this.hour(); return h >= 17 && h < 23; }

  private refreshZoneLooks() {
    for (const zn of this.zones) {
      zn.shadowed = zn.side === this.shadowSide;
      zn.disc.setColor(zn.shadowed ? 0x0e2a3a : 0x3a3a22);
      zn.ring.setColor(zn.shadowed ? 0x7fe8ff : 0x666655);
    }
  }

  private zoneAt(x: number, z: number): Zone | null {
    for (const zn of this.zones) {
      const dx = x - zn.x, dz = z - zn.z;
      if (dx * dx + dz * dz < 81) return zn;
    }
    return null;
  }

  private pickTarget(exclude = -1): number {
    const p = this.game.player.position;
    let best = -1, bestD = Infinity;
    for (let i = 0; i < this.zones.length; i++) {
      const zn = this.zones[i];
      if (!zn.shadowed || i === exclude) continue;
      const d = (zn.x - p.x) ** 2 + (zn.z - p.z) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }

  start() { this.startHide(); }
  stop() { if (this.active) this.end(false, 'HIDE CALLED OFF', 'You slipped out of the shade'); }

  private startHide() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.left = HIDE_LEN;
    this.acc = 0;
    this.spotted = 0;
    this.sweepsSurvived = 0;
    this.sweepCycle = Math.floor(this.game.time / SWEEP_LEN);
    this.targetIdx = this.pickTarget();
    this.game.bus.emit('mission', { kind: 'start', id: 'siren-shadow', text: 'Shed the heat in the shadows' });
    this.game.hud.toast('SIREN SHADOW', 'Stay in building shade - heat cools there');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position });
  }

  private end(ok: boolean, big: string, small: string) {
    if (!this.active) return;
    this.active = false;
    this.targetBeam.setVisible(false);
    this.sweepMesh.visible = false;
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'siren shadow hide' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'siren-shadow' });
      this.game.hud.toast(big, `${small} - +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'siren-shadow' });
      this.game.hud.toast(big, small);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }

    const h = this.hour();
    const sh = h >= 20 ? -1 : 1;
    if (sh !== this.shadowSide) { this.shadowSide = sh; this.refreshZoneLooks(); }

    for (const zn of this.zones) zn.disc.setVisible(this.active); // idle: rings only, no dark patches on the street
    const p = this.game.player.position;
    const w = this.wanted();

    if (this.active) {
      if (this.game.player.vehicle) { this.end(false, 'HIDE BLOWN', 'No hiding in a car - get out on foot'); return; }
      this.left -= dt;
      if (this.left <= 0) { this.end(false, 'TOO SLOW', 'The night ended before the heat did'); return; }
    } else if (!this.game.player.vehicle && !this.game.dead && w && (w.level ?? 0) >= 1) {
      const ox = p.x - CX, oz = p.z - (CZ + 11);
      if (ox * ox + oz * oz < 36) {
        (this.game as any).interact?.offer({
          id: 'siren-shadow-start', x: CX, y: 1, z: CZ + 11, r: 6, priority: 3,
          label: this.inHours() ? `Shed heat in the shadows - ${PAY.big} dollars` : 'Shed heat (best 17:00-23:00)',
          act: () => this.startHide(),
        });
      }
    }

    if (this.active) {
      const phase = this.game.time % SWEEP_LEN;
      const sweeping = phase < SWEEP_ACTIVE;
      this.sweepMesh.visible = sweeping;
      if (sweeping) this.sweepMesh.position.x = -150 + (phase / SWEEP_ACTIVE) * 300;
      const zn = this.zoneAt(p.x, p.z);
      this.inShadow = !!zn && zn.shadowed;
      if (this.inShadow && zn) {
        this.targetIdx = this.pickTarget(this.zones.indexOf(zn));
        if (this.targetIdx < 0) this.targetIdx = this.zones.indexOf(zn);
      }
      if (this.targetIdx >= 0) {
        const t = this.zones[this.targetIdx];
        this.blip.x = t.x; this.blip.z = t.z;
        this.blip.color = this.inShadow ? '#7fe8ff' : '#ffdd55';
        this.game.frameBlips.push(this.blip);
        this.targetBeam.setVisible(true);
        this.targetBeam.set(t.x, 0, t.z, 1);
        this.targetBeam.setColor(this.inShadow ? 0x7fe8ff : 0xffdd55);
      } else {
        this.targetBeam.setVisible(false);
      }
      this.beacon.setColor(this.inShadow ? 0x7fe8ff : 0xff4455);
    } else {
      this.sweepMesh.visible = false;
      this.beacon.setColor(0x7fe8ff);
    }

    this.acc += dt;
    if (this.acc < 1) return;
    this.acc = 0;
    if (!this.active) return;

    if (this.inShadow) {
      if (w?.addHeat) w.addHeat(-5);
    } else if (w?.addHeat) {
      w.addHeat(2);
    }

    const cycle = Math.floor(this.game.time / SWEEP_LEN);
    if (cycle !== this.sweepCycle) {
      this.sweepCycle = cycle;
      if (this.inShadow) {
        this.sweepsSurvived++;
      } else {
        if (w?.addHeat) w.addHeat(25);
        this.spotted++;
        this.game.hud.toast('SPOTTED IN THE LIGHT', `+25 heat - ${this.spotted} of 2`);
        (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/hit_001.ogg', { volume: 0.4, position: p });
        if (this.spotted >= 2) { this.end(false, 'SPOTTED TWICE', 'The sweep cars boxed you in'); return; }
      }
    }

    const heat = w?.heat ?? 0;
    const lvl = w?.level ?? 0;
    this.setHud(`SHADOW ${Math.ceil(this.left)}s | HEAT ${Math.round(heat)} (${lvl} stars) | ${this.inShadow ? 'IN SHADE - cooling' : 'IN LIGHT - climbing'} | sweeps ${this.sweepsSurvived}/2 | spotted ${this.spotted}/2`);
    if (heat <= 0 && lvl === 0 && this.sweepsSurvived >= 2) this.end(true, 'HEAT SHED', 'Clean through two sweeps');
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, zones: this.zones.length,
      inShadow: this.inShadow, spotted: this.spotted, sweepsSurvived: this.sweepsSurvived,
      left: Math.max(0, Math.ceil(this.left)), hour: this.hour(),
      heat: (this.wanted()?.heat as number | undefined) ?? -1, level: (this.wanted()?.level as number | undefined) ?? -1,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m !== this.sweepMesh) m.geometry.dispose(); });
    this.sweepMesh.geometry.dispose();
    this.sweepMat.dispose();
    for (const zn of this.zones) { zn.ring.remove(); zn.disc.remove(); }
    this.targetBeam.remove();
    this.beacon.remove();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).sirenShadow;
  }
}
