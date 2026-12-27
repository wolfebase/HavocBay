import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// Oyster Bed Tide: a shell tells you the tide. Oysters gape only while the
// water is turning, so pry the gape and leave the shut ones - prying a shut
// shell snaps the hinge and costs the bed, and prying on a slack tide costs
// 10 s. Pry 4 of 6 beds in 5 minutes, 09:00-18:00, on foot at the west
// quay shore. Tide is read hands-free (1 Hz only while a run is live),
// prys are tap offers.
const CX = -620, CZ = -660;
const NEAR = 300;
const OPEN_H = 9, CLOSE_H = 18;
const RUN_TIME = 300;
const NEED = 4;
const ACCENT = 0x2fd8a0;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Bed {
  x: number; z: number; y: number;
  state: 'ready' | 'done' | 'broken';
  gape: number;
  phase: number;
  ring: InstHandle;
}

export class OysterBedTide implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8a0', size: 9 };
  private beds: Bed[] = [];
  private shells: InstBatch | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private active = false;
  private runT = 0;
  private pryed = 0;
  private cooldown = 0;
  private tideAcc = 0;
  private turning = 0;
  private slack = true;
  private lastGapeBucket = -1;
  private stallX = -632;
  private stallY = 0.6;

  constructor(private game: Game) {
    (game as any).oysterBedTide = this;
    this.group.name = 'oyster-bed-tide';
    this.game.gfx.scene.add(this.group);
    try { void (game as any).weather?.raining; } catch { /* local tide mesh is the fallback */ }
    try { void this.game.player; void this.game.hud; } catch { /* fall back to local meshes below */ }
    this.buildDressing();
    this.buildBeds();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8ffd9;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { /* HUD optional */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(); });
  }

  private ground(x: number, z: number): number {
    try { const h = this.game.city?.heightAt?.(x, z); if (typeof h === 'number' && isFinite(h)) return h; } catch { /* fallback */ }
    return 0.6;
  }

  private waterY(x: number, z: number): number {
    try { const w = this.game.city?.waterLevel?.(x, z); if (typeof w === 'number' && isFinite(w)) return w; } catch { /* fallback */ }
    return -0.6;
  }

  private buildDressing() {
    const gy = this.ground(this.stallX, CZ);
    this.stallY = gy;
    props.add(this.group, 'stall', { x: this.stallX, z: CZ, y: gy, rotY: Math.PI / 2, text: 'OYSTER BED', color: ACCENT });
    props.add(this.group, 'lamp', { x: this.stallX + 2, z: CZ + 8, y: this.ground(this.stallX + 2, CZ + 8) });
    props.add(this.group, 'neon', { x: this.stallX, y: gy + 4.2, z: CZ - 6, text: 'OYSTERS', color: ACCENT });
    props.add(this.group, 'crates', { x: this.stallX + 3, z: CZ - 4, y: this.ground(this.stallX + 3, CZ - 4), rotY: 0.4 });
    props.add(this.group, 'barrels', { x: this.stallX + 4, z: CZ + 5, y: this.ground(this.stallX + 4, CZ + 5), rotY: -0.3 });
    props.add(this.group, 'cones', { x: this.stallX + 1, z: CZ + 10, y: this.ground(this.stallX + 1, CZ + 10), rotY: 0.2 });
    // low-poly rock skirt between the stall and the waterline
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 8; i++) {
      const x = -637 + (i % 3) * 2.2, z = CZ - 14 + i * 4.1;
      const g = new THREE.DodecahedronGeometry(1.1 + (i % 3) * 0.35, 0);
      g.scale(1, 0.55, 1); g.translate(x, this.ground(x, z) + 0.1, z);
      parts.push(g.toNonIndexed());
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x6b6f6a, roughness: 0.95 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private bedX(z: number): number {
    try {
      for (let x = -646; x >= -695; x -= 2) if (this.game.city?.isWater?.(x, z)) return x;
    } catch { /* fallback */ }
    return -660;
  }

  private buildBeds() {
    const shellGeo = new THREE.SphereGeometry(0.55, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.55);
    shellGeo.scale(1.35, 0.45, 1);
    inst.defineKind('oyster-bed-shell', shellGeo, mats.std({ color: 0x8a7f6a, roughness: 0.85 }));
    const zs = [-672, -668, -664, -660, -656, -652];
    for (let i = 0; i < zs.length; i++) {
      const x = this.bedX(zs[i]);
      const y = this.waterY(x, zs[i]) + 0.18;
      const ring = inst.add('ring', { x, y: y + 0.12, z: zs[i], scale: 1.6, color: ACCENT, owner: this.group });
      this.beds.push({ x, z: zs[i], y, state: 'ready', gape: 0, phase: i * 1.9, ring });
    }
    this.shells = inst.batch('oyster-bed-shell', this.beds.length, { owner: this.group, color: 0x8a7f6a });
    this.layoutShells(true);
  }

  private layoutShells(force: boolean) {
    if (!this.shells) return;
    for (let i = 0; i < this.beds.length; i++) {
      const b = this.beds[i];
      const open = b.state === 'ready' ? b.gape : 0;
      const sy = 0.5 + open * 0.9;
      _m.makeScale(1, sy, 1);
      _m.setPosition(b.x, b.y + open * 0.22, b.z);
      this.shells.setMatrixAt(i, _m);
      this.shells.setColorAt(i, _c.setHex(b.state === 'done' ? 0x3cdc5a : b.state === 'broken' ? 0x333333 : 0x8a7f6a));
    }
    if (force) this.lastGapeBucket = -1;
  }

  private open(): boolean {
    try { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; } catch { return true; }
  }

  start() {
    if (this.active || this.disposed) return;
    for (const b of this.beds) { b.state = 'ready'; b.gape = 0; b.ring.setVisible(true); b.ring.setColor(ACCENT); }
    this.active = true;
    this.runT = RUN_TIME;
    this.pryed = 0;
    this.cooldown = 0;
    this.tideAcc = 0;
    this.layoutShells(true);
    try { this.game.bus.emit('mission', { kind: 'start', id: 'oyster-bed-tide', text: 'Pry 4 beds on the turn' }); } catch { /* optional */ }
    this.setHud(`PRY 0/${NEED} - watch the shells gape`);
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
  }

  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy(): boolean { return this.active; }

  private pry(bed: Bed) {
    if (!this.active || this.cooldown > 0 || bed.state !== 'ready') return;
    if (this.slack) {
      this.cooldown = 10;
      this.game.hud.toast('SLACK TIDE', 'Shells shut - wait for the turn');
      return;
    }
    if (bed.gape >= 0.55) {
      bed.state = 'done';
      bed.ring.setVisible(false);
      this.pryed++;
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: { x: bed.x, y: 1, z: bed.z } }); } catch { /* no audio */ }
      if (this.pryed >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'oyster beds' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'oyster-bed-tide' });
        this.game.hud.toast('BEDS CLEARED', `+${PAY.gig} dollars`);
        this.stop();
      } else {
        this.game.hud.toast('PRIED', `${this.pryed}/${NEED} beds - keep reading the gape`);
      }
      return;
    }
    bed.state = 'broken';
    bed.ring.setColor(0xff4433);
    this.cooldown = 10;
    this.game.hud.toast('SNAPPED HINGE', 'Shut shell lost - 10 s');
    const left = this.beds.filter((b) => b.state === 'ready').length;
    if (this.pryed + left < NEED) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'oyster-bed-tide' });
      this.game.hud.toast('BEDS RUINED', 'Too many hinges snapped');
      this.stop();
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    if (this.cooldown > 0) this.cooldown -= d;
    if (this.active) {
      this.runT -= d;
      if (this.runT <= 0) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'oyster-bed-tide' });
        this.game.hud.toast('TIDE LEFT', `Only ${this.pryed}/${NEED} beds pried`);
        this.stop();
        return;
      }
      this.tideAcc += d;
      if (this.tideAcc >= 1) {
        this.tideAcc = 0;
        this.readTide();
      }
      this.setHud(`${this.slack ? 'SLACK TIDE - shells shut' : 'TIDE TURNING - shells gape'}  ${this.pryed}/${NEED}  ${Math.ceil(this.runT)}s`);
    }
    const p = this.game.player?.position;
    if (!p || this.game.dead || this.game.player?.vehicle) return;
    const pl = this.game.player as any;
    const nearStall = (p.x - this.stallX) ** 2 + (p.z - CZ) ** 2 < 36;
    if (!this.active && this.open() && nearStall) {
      (this.game as any).interact?.offer({
        id: 'oyster-bed-start', x: this.stallX, y: 1, z: CZ, r: 6, priority: 3,
        label: `Pry oyster beds - ${NEED} in 5 min for ${PAY.gig} dollars`,
        act: () => this.start(),
      });
    }
    if (this.active && this.cooldown <= 0) {
      for (const b of this.beds) {
        if (b.state !== 'ready') continue;
        if ((p.x - b.x) ** 2 + (p.z - b.z) ** 2 < 25) {
          (this.game as any).interact?.offer({
            id: `oyster-bed-${b.z}`, x: b.x, y: 1, z: b.z, r: 5, priority: 3,
            label: 'Pry oyster bed',
            act: () => this.pry(b),
          });
          break;
        }
      }
    }
    if (!this.active && this.open()) {
      this.blip.x = this.stallX; this.blip.z = CZ;
      this.game.frameBlips.push(this.blip);
    } else if (this.active) {
      let best: Bed | null = null, bd = 1e9;
      for (const b of this.beds) {
        if (b.state !== 'ready') continue;
        const dist = (p.x - b.x) ** 2 + (p.z - b.z) ** 2;
        if (dist < bd) { bd = dist; best = b; }
      }
      if (best) { this.blip.x = best.x; this.blip.z = best.z; this.game.frameBlips.push(this.blip); }
    }
    void pl;
  }

  private readTide() {
    let wind = 1;
    try {
      const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
      if (w) wind = 0.85 + Math.min(0.3, w.length() * 0.05);
      if ((this.game as any).weather?.raining === true) wind *= 0.9;
    } catch { /* local tide */ }
    const t = this.game.time;
    const phase = (t * Math.PI * 2) / 240;
    this.turning = Math.max(0, Math.min(1, Math.abs(Math.cos(phase)) * wind));
    this.slack = this.turning < 0.35;
    let changed = false;
    for (const b of this.beds) {
      if (b.state !== 'ready') { b.gape = 0; continue; }
      const breathe = 0.55 + 0.45 * Math.sin(t * 0.5 + b.phase);
      const g = this.slack ? 0.05 : Math.max(0, Math.min(1, this.turning * breathe * 1.15));
      if (Math.abs(g - b.gape) > 0.08) changed = true;
      b.gape = g;
      b.ring.setColor(g >= 0.55 ? 0x3cdc5a : g < 0.25 ? 0xff5544 : 0xffd23f);
    }
    const bucket = Math.round((this.turning + (this.beds[0]?.gape ?? 0)) * 10);
    if (changed || bucket !== this.lastGapeBucket) {
      this.lastGapeBucket = bucket;
      this.layoutShells(false);
    }
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      pryed: this.pryed,
      turning: Math.round(this.turning * 100) / 100,
      slack: this.slack,
      beds: this.beds.length,
      ready: this.beds.filter((b) => b.state === 'ready').length,
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.shells?.dispose();
    this.shells = null;
    for (const b of this.beds) b.ring.remove();
    this.beds.length = 0;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).oysterBedTide;
  }
}
