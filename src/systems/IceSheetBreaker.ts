import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 333, CZ = 82;
const START_X = 333, START_Z = 82; // the rest front: one ICE neon + one ring; the sheet lies on the lanes only during a run
const PANELS = 6, PW = 10, PD = 8.4, GAP = 0.35;
const SESSION = 240, FREEZE_COST = 10, NEAR = 300;

interface Panel {
  mesh: THREE.Mesh;
  mat: THREE.MeshStandardMaterial;
  split: boolean;
  crack: number; // 0..1 propagation progress from neighbours
  seed: number; // seconds until this panel starts spreading its crack
  px: number; pz: number;
}

const _m = new THREE.Matrix4();

export class IceSheetBreaker implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private panels: Panel[] = [];
  private cracks!: InstBatch;
  private startRing!: InstHandle;
  private blip: Blip = { x: START_X, z: START_Z, color: '#7fd8ff', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private timeLeft = 0;
  private freezeT = 0;
  private jobPaid = false;
  private gigPaid = false;
  private disposed = false;
  private myGeos: THREE.BufferGeometry[] = [];
  private boatsSeen = false;

  /** water, ice and cracks: on the street only while a run is on */
  private readonly set = new THREE.Group();

  constructor(private game: Game) {
    (game as any).iceSheetBreaker = this;
    this.group.name = 'ice-sheet-breaker';
    this.game.gfx.scene.add(this.group);
    this.startRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0x7fd8ff, owner: this.group });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'ICE', color: 0x35e0ff });
    this.group.add(this.set);
    this.build();
    this.set.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfeaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private panelPos(i: number) {
    return { x: CX, z: CZ - ((PANELS - 1) * (PD + GAP)) / 2 + i * (PD + GAP) };
  }

  private build() {
    // Water channel under the sheet (merged, static) + banks.
    const parts: THREE.BufferGeometry[] = [];
    const water = new THREE.PlaneGeometry(PW + 1.2, PANELS * (PD + GAP)).toNonIndexed();
    water.rotateX(-Math.PI / 2); water.translate(CX, 0.02, CZ); parts.push(water);
    for (const s of [-1, 1]) {
      const bank = new THREE.BoxGeometry(1.6, 0.5, PANELS * (PD + GAP)).toNonIndexed();
      bank.translate(CX + s * (PW / 2 + 0.8), 0.25, CZ); parts.push(bank);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x1b5f8a, roughness: 0.25 }));
      mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix(); mesh.userData.noBatch = true;
      this.set.add(mesh);
    }
    // Six ice panels, one mesh each, in one group.
    for (let i = 0; i < PANELS; i++) {
      const { x, z } = this.panelPos(i);
      const g = new THREE.BoxGeometry(PW, 0.4, PD); this.myGeos.push(g);
      const mat = mats.unique({ color: 0xaedcf5, roughness: 0.18, metalness: 0.1, emissive: 0x1a4a66, emissiveIntensity: 0.35 });
      const mesh = new THREE.Mesh(g, mat);
      mesh.position.set(x, 0.32, z); mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.userData.noBatch = true;
      this.set.add(mesh);
      this.panels.push({ mesh, mat, split: false, crack: 0, seed: 0, px: x, pz: z });
    }
    // One crack batch: thin dark boxes that appear as cracks run.
    this.cracks = inst.batch('box', PANELS * 5, { owner: this.set, base: new THREE.Matrix4().makeScale(0.18, 0.12, 1), color: 0x123a52 });
    this.hideCracks();
    // At rest nothing else stands here: the ICE neon + ring above are the whole front.
  }

  private hideCracks() {
    _m.makeScale(0.001, 0.001, 0.001);
    for (let i = 0; i < PANELS * 5; i++) this.cracks.setMatrixAt(i, _m);
    this.cracks.instanceMatrix.needsUpdate = true;
  }

  private showCrack(panel: number, slot: number, crack: number) {
    const idx = panel * 5 + slot;
    const { px, pz } = this.panels[panel];
    const t = this.game.time;
    _m.makeScale(0.18, 0.12, 1 + crack * 3.2);
    _m.setPosition(px + Math.sin(slot * 2.1 + panel * 1.3) * 2.4, 0.55, pz + (slot - 2) * 1.7 + Math.sin(t * 0.7 + slot) * 0.05);
    this.cracks.setMatrixAt(idx, _m);
    this.cracks.instanceMatrix.needsUpdate = true;
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 8 && h < 17;
  }

  busy() { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    this.boatsSeen = !!this.game.feature('Boats');
    this.set.visible = true;
    this.active = true; this.timeLeft = SESSION; this.freezeT = 0;
    this.jobPaid = false; this.gigPaid = false;
    for (const p of this.panels) {
      p.split = false; p.crack = 0; p.seed = 0;
      p.mesh.position.y = 0.32; p.mesh.rotation.set(0, 0, 0);
      p.mat.emissive.setHex(0x1a4a66); p.mat.emissiveIntensity = 0.35;
    }
    this.hideCracks();
    this.game.bus.emit('mission', { kind: 'start', id: 'ice-sheet-breaker', text: 'Crack the ice sheet' });
    this.game.hud.toast('ICE SHEET', 'Strike a panel - let the crack do the rest');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.end(false); }

  private end(paid: boolean) {
    this.set.visible = false;
    if (!this.active) return;
    this.active = false;
    if (paid) this.game.bus.emit('mission', { kind: 'pass', id: 'ice-sheet-breaker' });
    else this.game.bus.emit('mission', { kind: 'fail', id: 'ice-sheet-breaker' });
    this.setHud('');
  }

  private strike(i: number) {
    const p = this.panels[i];
    if (!this.active || !p) return;
    if (p.split || p.crack > 0.6) { this.freezeChannel(); return; }
    p.split = true; p.seed = 0.45;
    p.mesh.position.y = 0.22; p.mesh.rotation.z = 0.03 + (i % 2 ? -0.02 : 0.02);
    p.mat.emissive.setHex(0x35c8ff); p.mat.emissiveIntensity = 0.9;
    for (let s = 0; s < 5; s++) this.showCrack(i, s, 1);
    this.game.hud.toast(`PANEL ${i + 1} SPLIT`, 'The crack is running');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.5, position: new THREE.Vector3(p.px, 1, p.pz) });
    this.checkProgress();
  }

  private freezeChannel() {
    if (this.freezeT > 0) return;
    this.freezeT = FREEZE_COST;
    for (const p of this.panels) if (!p.split) p.crack *= 0.35;
    this.game.hud.toast('FROZEN SHUT', `Bad strike - channel refreezes for ${FREEZE_COST} s`);
    (this.game as any).audio?.play('/assets/audio/kenney-digital-audio/confirm_001.ogg', { volume: 0.3, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private longestRun(): number {
    let best = 0, run = 0;
    for (const p of this.panels) { run = p.split ? run + 1 : 0; best = Math.max(best, run); }
    return best;
  }

  private checkProgress() {
    const splitCount = this.panels.filter((p) => p.split).length;
    if (!this.jobPaid && this.longestRun() >= 3) {
      this.jobPaid = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'channel opened' });
      this.game.hud.toast('CHANNEL OPEN', `+${PAY.job} dollars`);
    }
    if (!this.gigPaid && splitCount >= PANELS) {
      this.gigPaid = true;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'sheet fully split' });
      this.game.hud.toast('SHEET SHATTERED', `+${PAY.gig} dollars`);
      this.end(true);
    }
  }

  fixedUpdate(dt: number) {
    if (!this.active || this.disposed) return;
    const wx = (this.game as any).weather;
    const wet = wx ? (wx.name === 'rain' || wx.name === 'storm' || (typeof wx.wet === 'number' && wx.wet > 0.4)) : false;
    const rate = wet ? 1.6 : 1; // wet ice cracks faster (and refreezes faster)
    if (this.freezeT > 0) {
      this.freezeT -= dt;
      if (this.freezeT <= 0) this.game.hud.toast('THAWING', 'Strike again');
      return; // propagation paused while frozen
    }
    for (let i = 0; i < PANELS; i++) {
      const p = this.panels[i];
      if (!p.split) continue;
      p.seed -= dt;
      if (p.seed > 0) continue;
      for (const j of [i - 1, i + 1]) {
        const q = this.panels[j];
        if (!q || q.split) continue;
        q.crack = Math.min(1, q.crack + dt * 0.55 * rate);
        this.showCrack(j, 0, q.crack);
        if (q.crack >= 1) {
          q.split = true; q.seed = 0.45;
          q.mesh.position.y = 0.22; q.mesh.rotation.z = -0.03 + (j % 2 ? 0.02 : -0.02);
          q.mat.emissive.setHex(0x35c8ff); q.mat.emissiveIntensity = 0.9;
          for (let s = 0; s < 5; s++) this.showCrack(j, s, 1);
          this.checkProgress();
        }
      }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    this.frameBlipsPush();
    const p = this.game.player.position;
    const dist2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.game.hud.toast('TIME UP', 'The sheet sets again'); this.end(false); }
      const splitCount = this.panels.filter((q) => q.split).length;
      const frozen = this.freezeT > 0 ? ` - FROZEN ${Math.ceil(this.freezeT)}s` : '';
      this.setHud(`CRACKING ${splitCount}/${PANELS} - ${Math.ceil(Math.max(0, this.timeLeft))}s${frozen}`);
      if (!this.game.player.vehicle && !this.game.dead && dist2 < 900) {
        for (let i = 0; i < PANELS; i++) {
          const { x, z } = this.panelPos(i);
          if ((p.x - x) ** 2 + (p.z - z) ** 2 < 25) {
            (this.game as any).interact?.offer({
              id: `ice-strike-${i}`, x, y: 1, z, r: 5, priority: 3,
              label: this.panels[i].split ? `Panel ${i + 1} already split` : `Strike panel ${i + 1}`,
              act: () => this.strike(i),
            });
          }
        }
      }
    } else {
      this.setHud('');
      if (this.open() && !this.game.player.vehicle && !this.game.dead && (p.x - START_X) ** 2 + (p.z - START_Z) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: 'ice-sheet-start', x: START_X, y: 1, z: START_Z, r: 4, priority: 3,
          label: `Start cracking - ${PAY.job} / ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
    }
  }

  private frameBlipsPush() {
    if (!this.active && !this.open()) return;
    this.game.frameBlips.push(this.blip);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      panels: this.panels.filter((p) => p.split).length, timeLeft: Math.ceil(Math.max(0, this.timeLeft)),
      freezeT: Math.ceil(Math.max(0, this.freezeT)), open: this.open(), boatsSeen: this.boatsSeen,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const p of this.panels) p.mat.dispose();
    this.cracks.dispose();
    this.startRing.remove();
    this.hud?.remove();
    delete (this.game as any).iceSheetBreaker;
  }
}
