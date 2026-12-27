// clearing: 24
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 2260, CZ = -1390;
const NEAR = 300;
const RUN_S = 240;
const OPEN_H = 18, CLOSE_H = 23;
const VIEW = 18, HALF = 0.55;
const PUFFS = 5, CRATES = 4;

interface Puff { cx: number; cz: number; orbit: number; speed: number; phase: number; r: number; x: number; z: number; }
interface Crate { x: number; z: number; taken: boolean; prop: THREE.Group; }

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _col = new THREE.Color();

export class FogPuffHideout implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private gy = 85.9;
  private puffs: Puff[] = [];
  private crates: Crate[] = [];
  private puffBatch: InstBatch | null = null;
  private ringBatch: InstBatch | null = null;
  private lookout: CharacterModel | null = null;
  private coneMat: THREE.MeshBasicMaterial | null = null;
  private coneGeo: THREE.CircleGeometry | null = null;
  private cone: THREE.Mesh | null = null;
  private lx = CX; private lz = CZ + 14; private lyaw = 0; private lphase = 0;
  private alert = 0; private seeT = 0; private spotCd = 0;
  private running = false; private timeLeft = 0; private seen = false;
  private blip: Blip = { x: CX, z: CZ, color: '#cfe8ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  constructor(private game: Game) {
    (game as any).fogPuffHideout = this;
    this.group.name = 'fog-puff-hideout';
    this.game.gfx.scene.add(this.group);
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback 85.9 */ }
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#d6ecff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private inPuff(x: number, z: number): boolean {
    for (const p of this.puffs) { const dx = x - p.x, dz = z - p.z; if (dx * dx + dz * dz < p.r * p.r) return true; }
    return false;
  }

  private build() {
    if (!inst.hasKind('fogpuff')) {
      const geo = new THREE.SphereGeometry(1, 20, 14);
      inst.defineKind('fogpuff', geo, mats.uniqueBasic({ color: 0xffffff, transparent: true, opacity: 0.5, depthWrite: false }), 3);
    }
    this.puffs = [];
    for (let i = 0; i < PUFFS; i++) {
      this.puffs.push({
        cx: CX, cz: CZ, orbit: 11 + (i % 3) * 2.5, speed: 0.22 + i * 0.045, phase: (i / PUFFS) * Math.PI * 2,
        r: 3.4 + (i % 2) * 0.4, x: CX, z: CZ,
      });
    }
    this.puffBatch = inst.batch('fogpuff', PUFFS, { owner: this.group, color: 0xdcefff });
    this.ringBatch = inst.batch('ring', CRATES, { owner: this.group, color: 0xffd23f });
    const offs: [number, number][] = [[-9, -8], [9, -9], [-10, 8], [10, 9]];
    // rings are static: matrices set once here, only colours change on steal
    for (let i = 0; i < CRATES; i++) {
      const x = CX + offs[i][0], z = CZ + offs[i][1];
      const prop = props.add(this.group, 'crates', { x, z, rotY: 0.35 + i * 0.5 });
      this.crates.push({ x, z, taken: false, prop });
    }
    this.updateRings();
    props.add(this.group, 'stall', { x: CX - 13, z: CZ + 2, rotY: Math.PI / 2, text: 'FOG CRATES', color: 0x9fd8ff });
    props.add(this.group, 'lamp', { x: CX - 11, z: CZ - 4 });
    props.add(this.group, 'floodlight', { x: CX + 12, z: CZ + 4, rotY: -Math.PI / 2 });
    props.add(this.group, 'neon', { x: CX - 13, y: this.gy + 4.2, z: CZ + 5.5, rotY: Math.PI / 2, text: 'FOG', color: 0x9fd8ff });
    this.coneGeo = new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
    this.coneMat = mats.uniqueBasic({ color: 0xff8c5a, transparent: true, opacity: 0.22, depthWrite: false }) as THREE.MeshBasicMaterial;
    this.cone = new THREE.Mesh(this.coneGeo, this.coneMat);
    this.cone.renderOrder = 2;
    this.group.add(this.cone);
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('gang', false, () => 0.3));
    m.object.position.set(this.lx, this.gy, this.lz);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.lookout = m;
  }

  private start() {
    if (this.running || this.disposed || this.game.dead || this.game.player.vehicle) return;
    if (!this.inHours()) { this.game.hud.toast('FOG HIDEOUT CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!charge(this.game, PAY.petty, 'fog hideout entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return;
    }
    this.running = true; this.timeLeft = RUN_S; this.seen = false;
    this.alert = 0; this.seeT = 0; this.spotCd = 0;
    for (const c of this.crates) { c.taken = false; c.prop.visible = true; }
    if (this.ringBatch) for (let i = 0; i < CRATES; i++) this.ringBatch.setColorAt(i, _col.setHex(0xffd23f));
    this.game.bus.emit('mission', { kind: 'start', id: 'fog-puff-hideout', text: 'Steal 4 crates inside the fog puffs' });
    this.game.hud.toast('FOG HIDEOUT', 'Hide in a puff, then steal - the lookout only sees you outside one');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private steal(i: number) {
    if (!this.running || this.disposed || this.crates[i].taken) return;
    const p = this.game.player.position;
    if (!this.inPuff(p.x, p.z)) return;
    const c = this.crates[i]; c.taken = true; c.prop.visible = false;
    if (this.ringBatch) this.ringBatch.setColorAt(i, _col.setHex(0x3cdc5a));
    const n = this.crates.filter((x) => x.taken).length;
    this.game.hud.toast('CRATE STOLEN', `${n} of ${CRATES} - unseen so far: ${this.seen ? 'no' : 'yes'}`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
    if (n === CRATES) this.finish();
  }

  private finish() {
    if (!this.running) return;
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'fog puff hideout' });
    if (!this.seen) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'fog puff hideout unseen' });
      this.game.hud.toast('GHOST HEIST', `All 4 unseen - +${PAY.heist} and +${PAY.score} dollars`);
    } else {
      this.game.hud.toast('HEIST DONE', `All 4 crates - +${PAY.heist} dollars`);
    }
    this.stop(true);
  }

  private stop(pass: boolean) {
    if (!this.running) return;
    this.running = false;
    this.game.bus.emit('mission', { kind: pass ? 'pass' : 'fail', id: 'fog-puff-hideout' });
    this.setHud('');
  }

  private onSpotted() {
    if (this.spotCd > 0 || !this.running) return;
    this.spotCd = 4; this.seen = true; this.alert = 0.2;
    this.game.wanted.addHeat(40);
    this.game.hud.toast('SPOTTED!', 'Outside the fog - 40 heat added');
    this.sound('/assets/audio/kenney-impact-sounds/impactMetal_001.ogg');
  }

  private stepLookout(d: number) {
    this.lphase += d * 0.16;
    const tx = CX + Math.sin(this.lphase) * 14;
    const tz = CZ + Math.cos(this.lphase) * 14;
    const dx = tx - this.lx, dz = tz - this.lz;
    const len = Math.hypot(dx, dz) || 1;
    const sp = 2.2;
    this.lx += (dx / len) * sp * d; this.lz += (dz / len) * sp * d;
    this.lyaw = Math.atan2(dx, dz) + Math.sin(this.game.time * 0.7) * 0.35;
    if (this.lookout) {
      this.lookout.object.position.set(this.lx, this.gy, this.lz);
      this.lookout.object.rotation.y = this.lyaw;
      this.lookout.locomote(sp);
    }
    if (this.cone) { this.cone.position.set(this.lx, this.gy + 0.08, this.lz); this.cone.rotation.y = this.lyaw; }
    this.spotCd = Math.max(0, this.spotCd - d);
    if (!this.running) { this.alert = Math.max(0, this.alert - d * 0.6); this.paintCone(); return; }
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return;
    const px = p.x - this.lx, pz = p.z - this.lz;
    const dist = Math.hypot(px, pz);
    this.seeT -= d;
    let sees = false;
    if (this.seeT <= 0 && dist < VIEW) {
      this.seeT = 0.2;
      const off = Math.atan2(px, pz) - this.lyaw;
      sees = Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF && !this.inPuff(p.x, p.z);
    }
    const rate = sees ? (this.game.player.crouch ? 0.7 : 1.4) * (1.3 - dist / VIEW) : -0.5;
    this.alert = Math.max(0, Math.min(1, this.alert + rate * d));
    this.paintCone();
    if (this.alert >= 1) this.onSpotted();
  }

  private paintCone() {
    if (!this.coneMat) return;
    const c = this.alert > 0.6 ? 0xff4433 : this.alert > 0.05 ? 0xffc833 : 0xff8c5a;
    if (this.coneMat.color.getHex() !== c) this.coneMat.color.setHex(c);
    this.coneMat.opacity = this.alert > 0.05 ? 0.3 : 0.2;
  }

  private stepPuffs(d: number) {
    for (let i = 0; i < this.puffs.length; i++) {
      const p = this.puffs[i];
      p.phase += d * p.speed;
      p.x = p.cx + Math.sin(p.phase) * p.orbit;
      p.z = p.cz + Math.cos(p.phase * 0.83 + i) * p.orbit * 0.85;
      const breathe = 1 + Math.sin(this.game.time * 0.8 + i * 1.3) * 0.08;
      const s = p.r * breathe;
      _q.setFromAxisAngle(_up, this.game.time * 0.05 + i);
      _m.compose(_p.set(p.x, this.gy + p.r * 0.55, p.z), _q, _s.set(s, s * 0.55, s));
      this.puffBatch?.setMatrixAt(i, _m);
    }
  }

  private updateRings() {
    if (!this.ringBatch) return;
    for (let i = 0; i < this.crates.length; i++) {
      const c = this.crates[i];
      _m.compose(_p.set(c.x, this.gy + 0.06, c.z), _q.identity(), _s.set(2.6, 1, 2.6));
      this.ringBatch.setMatrixAt(i, _m);
    }
  }

  private sound(path: string) {
    (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 2, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.running; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.stepPuffs(d);
    this.stepLookout(d);
    if (this.lookout) {
      const cx = cam.x - this.lx, cz = cam.z - this.lz;
      if (cx * cx + cz * cz < 140 * 140) this.lookout.update(dt);
    }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.game.hud.toast('TIME UP', 'The fog lifts'); this.stop(false); return; }
      const n = this.crates.filter((c) => c.taken).length;
      const hidden = this.inPuff(p.x, p.z);
      this.setHud(`FOG ${n}/${CRATES} - ${Math.ceil(this.timeLeft)}s - ${hidden ? 'hidden in fog' : 'exposed - get in a puff'}`);
      for (let i = 0; i < CRATES; i++) {
        const c = this.crates[i];
        if (c.taken || !onFoot || !hidden) continue;
        if ((p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 12.25) {
          (this.game as any).interact?.offer({
            id: 'fog-puff-steal-' + i, x: c.x, y: this.gy + 1, z: c.z, r: 3.5, priority: 4, hold: 1.2,
            label: `Steal crate ${i + 1} inside the fog`,
            act: () => this.steal(i),
          });
        }
      }
      let next = -1;
      for (let i = 0; i < CRATES; i++) if (!this.crates[i].taken) { next = i; break; }
      if (next >= 0) { this.blip.x = this.crates[next].x; this.blip.z = this.crates[next].z; this.game.frameBlips.push(this.blip); }
    } else if (onFoot && this.inHours() && (p.x - (CX - 13)) ** 2 + (p.z - (CZ + 2)) ** 2 < 36) {
      this.setHud('FOG HIDEOUT - steal 4 crates inside the drifting fog');
      (this.game as any).interact?.offer({
        id: 'fog-puff-start', x: CX - 13, y: this.gy + 1, z: CZ + 2, r: 6, priority: 3,
        label: `Start fog heist - ${PAY.petty} dollars entry`,
        act: () => this.start(),
      });
      this.game.frameBlips.push(this.blip);
    } else {
      this.setHud('');
    }
  }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      puffs: this.puffs.length,
      crates: this.crates.filter((c) => c.taken).length,
      seen: this.seen,
      alert: Math.round(this.alert * 100) / 100,
      timeLeft: Math.round(this.timeLeft),
      open: this.inHours(),
      hidden: this.inPuff(this.game.player.position.x, this.game.player.position.z),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.puffBatch?.dispose();
    this.ringBatch?.dispose();
    this.puffBatch = null; this.ringBatch = null;
    if (this.coneGeo) this.coneGeo.dispose();
    if (this.coneMat) this.coneMat.dispose();
    this.hud?.remove();
    delete (this.game as any).fogPuffHideout;
  }
}
