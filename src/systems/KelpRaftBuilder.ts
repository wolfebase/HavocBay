import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 1200, CZ = 700;
const NEAR = 300;
const GOAL = 4, PIECES = 4, BUILD_TIME = 300;
const OPEN_H = 10, CLOSE_H = 18;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _c = new THREE.Color();

interface Piece { state: 'drift' | 'lashed' | 'lost' | 'away'; x: number; z: number; slot: number; left: number; respawn: number; }

export class KelpRaftBuilder implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private raftGroup = new THREE.Group();
  private kelp!: InstBatch;
  private rings: InstHandle[] = [];
  private disposed = false;
  private building = false;
  private rafts = 0;
  private losses = 0;
  private buildLeft = BUILD_TIME;
  private pieces: Piece[] = [];
  private completeT = -1;
  private tickAcc = 0;
  private elapsed = 0;
  private stallX = CX;
  private stallY = 0;
  private raftX = CX - 60;
  private raftY = -0.6;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#3ddc84', size: 9 };
  private rngState = 2149;

  constructor(private game: Game) {
    (game as any).kelpRaftBuilder = this;
    this.group.name = 'kelp-raft-builder';
    this.raftGroup.name = 'kelp-raft';
    this.group.add(this.raftGroup);
    this.game.gfx.scene.add(this.group);
    this.resolveSpot();
    this.buildStatic();
    this.buildRaft();
    this.kelp = inst.batch('box', PIECES, { owner: this.group, base: new THREE.Matrix4().makeScale(2.4, 0.35, 1.15), color: 0x2f8f4a });
    this.kelp.visible = false;
    for (let i = 0; i < PIECES; i++) this.rings.push(inst.add('ring', { x: this.raftX, y: this.raftY + 0.15, z: CZ, scale: 1.6, color: 0xffd23f, owner: this.group, visible: false }));
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8ff9a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private rnd() { this.rngState = (this.rngState * 1103515245 + 12345) & 0x7fffffff; return this.rngState / 0x7fffffff; }

  private groundY(x: number, z: number): number { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* streamed out */ } return 0; }
  private waterY(x: number, z: number): number { try { const y = this.game.city.waterLevel(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* streamed out */ } return -0.6; }
  private isWater(x: number, z: number): boolean { try { return this.game.city.isWater(x, z) === true; } catch { return false; } }

  private resolveSpot() {
    let waterX = NaN;
    for (let x = 1240; x >= 1000; x--) if (this.isWater(x, CZ)) { waterX = x; break; }
    if (!Number.isFinite(waterX)) { this.stallX = CX; this.raftX = CX - 60; }
    else {
      this.stallX = waterX + 10;
      this.raftX = waterX - 8;
    }
    this.stallY = this.groundY(this.stallX, CZ);
    this.raftY = this.waterY(this.raftX, CZ);
    this.blip.x = this.stallX; this.blip.z = CZ;
  }

  private buildStatic() {
    const y = this.stallY;
    props.add(this.group, 'stall', { x: this.stallX, y, z: CZ, rotY: -Math.PI / 2, text: 'KELP RAFTS', color: 0x2f8f4a });
    props.add(this.group, 'lamp', { x: this.stallX + 3.5, y, z: CZ + 3.5, color: 0xffd23f });
    props.add(this.group, 'neon', { x: this.stallX + 4, y: y + 4.2, z: CZ - 3.5, rotY: -Math.PI / 2, text: 'LASH', color: 0x3ddc84 });
    props.add(this.group, 'crates', { x: this.stallX + 5, y, z: CZ + 2, rotY: 0.3, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: this.stallX + 2, y, z: CZ - 5, rotY: -0.2, color: 0x2a6fd8 });
    props.add(this.group, 'bench', { x: this.stallX + 6, y, z: CZ - 2, rotY: -Math.PI / 2, color: 0x8a6a40 });
    const ring = inst.add('ring', { x: this.stallX, y: y + 0.06, z: CZ, scale: 3, color: 0x3ddc84, owner: this.group });
    this.rings.push(ring); // stall marker, last slot
  }

  private buildRaft() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < PIECES; i++) {
      const g = new THREE.CylinderGeometry(0.32, 0.32, 5.4, 7).rotateZ(Math.PI / 2);
      g.translate(0, 0, -1.4 + (i % 2) * 2.8);
      parts.push(g);
    }
    for (let i = 0; i < 2; i++) {
      const g = new THREE.CylinderGeometry(0.22, 0.22, 4.4, 6).rotateX(Math.PI / 2);
      g.translate(-2.2 + i * 4.4, 0.18, 0);
      parts.push(g);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x8a6a40, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.raftGroup.add(mesh);
    this.raftGroup.position.set(this.raftX, this.raftY + 0.15, CZ);
    this.raftGroup.userData.noBatch = true;
  }

  private raining(): boolean {
    const w = (this.game as any).weather as { raining?: boolean; name?: string; cur?: { rain?: number } } | undefined;
    return !!w && (w.raining === true || w.name === 'rain' || w.name === 'storm' || (typeof w.cur?.rain === 'number' && w.cur.rain > 0.3));
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy(): boolean { return this.building; }

  start() {
    if (this.disposed || this.building) return;
    this.building = true; this.rafts = 0; this.losses = 0; this.buildLeft = BUILD_TIME; this.tickAcc = 0; this.completeT = -1;
    this.game.hud.toast('KELP RAFT BUILD', `Build ${GOAL} rafts in ${BUILD_TIME / 60} min - lash before the kelp drifts away`);
    this.spawnRaft();
  }

  stop() {
    if (!this.building) return;
    this.building = false; this.completeT = -1;
    for (const p of this.pieces) p.state = 'away';
    this.refreshPieces(true);
    this.setHud('');
  }

  private spawnRaft() {
    this.pieces = [];
    const bad = this.raining();
    for (let i = 0; i < PIECES; i++) {
      this.pieces.push({ state: 'drift', x: this.raftX - 7 - i * 1.6, z: CZ - 4.5 + i * 3, slot: i, left: (13 + this.rnd() * 8) * (bad ? 0.72 : 1), respawn: 0 });
    }
    this.refreshPieces(false);
  }

  private slotPos(slot: number): [number, number] { return [this.raftX - 2.2 + (slot % 2) * 4.4, CZ - 1.4 + Math.floor(slot / 2) * 2.8]; }

  private lash(piece: Piece) {
    if (piece.state !== 'drift') return;
    if (piece.left <= 4) { this.buildLeft = Math.max(0, this.buildLeft - 10); this.game.hud.toast('LATE LASH', '-10 seconds'); }
    else (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _p.set(this.stallX, 1, CZ) });
    piece.state = 'lashed';
    const [sx, sz] = this.slotPos(piece.slot); piece.x = sx; piece.z = sz;
    this.refreshPieces(false);
    if (this.pieces.every((p) => p.state === 'lashed')) this.completeRaft();
  }

  private completeRaft() {
    this.rafts++; this.completeT = 0;
    this.game.hud.toast('RAFT LASHED', `Raft ${this.rafts} of ${GOAL} - it floats off west`);
    if (this.rafts >= GOAL) {
      this.building = false; this.completeT = -1;
      this.game.bus.emit('cash', { amount: PAY.gig + (this.losses === 0 ? PAY.job : 0), reason: 'kelp raft builder' });
      this.game.hud.toast('FOUR RAFTS BUILT', this.losses === 0 ? `+${PAY.gig + PAY.job} dollars - not one piece lost` : `+${PAY.gig} dollars`);
      for (const p of this.pieces) p.state = 'away';
      this.refreshPieces(true);
      this.setHud('');
    }
  }

  private refreshPieces(hideAll: boolean) {
    for (let i = 0; i < PIECES; i++) {
      const p = this.pieces[i];
      const r = this.rings[i];
      if (!p || hideAll || p.state === 'away') { r.setVisible(false); continue; }
      if (p.state === 'drift') {
        r.set(p.x, this.raftY + 0.2, p.z, 1.6);
        r.setColor(p.left <= 4 ? 0xff4444 : 0xffd23f);
        r.setVisible(true);
      } else r.setVisible(false);
    }
    this.kelp.visible = !hideAll;
  }

  private tick() {
    if (!this.building || this.completeT >= 0) return;
    for (const p of this.pieces) {
      if (p.state === 'drift') {
        p.left -= 1;
        if (p.left <= 0) {
          p.state = 'lost'; p.respawn = 2; this.losses++;
          this.buildLeft = Math.max(0, this.buildLeft - 10);
          this.game.hud.toast('PIECE DRIFTED AWAY', 'The raft shrinks -10 seconds');
        }
      } else if (p.state === 'lost') {
        p.respawn -= 1;
        if (p.respawn <= 0) { p.state = 'drift'; p.x = this.raftX - 7 - this.rnd() * 3; p.z = CZ - 4.5 + this.rnd() * 9; p.left = (13 + this.rnd() * 8) * (this.raining() ? 0.72 : 1); }
      }
    }
    this.refreshPieces(false);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    this.elapsed += dt;
    const nearPlayer = this.game.player && !this.game.dead;
    // raft bob + completed raft drifting west
    if (this.completeT >= 0) {
      this.completeT += dt;
      this.raftGroup.position.x = this.raftX - this.completeT * 3;
      this.raftGroup.position.y = this.raftY + 0.15 + Math.sin(this.elapsed * 2.2) * 0.08;
      if (this.completeT > 3.5) { this.completeT = -1; this.raftGroup.position.set(this.raftX, this.raftY + 0.15, CZ); if (this.building) this.spawnRaft(); }
    } else {
      this.raftGroup.position.y = this.raftY + 0.15 + Math.sin(this.elapsed * 2.2) * 0.08;
      this.raftGroup.rotation.z = Math.sin(this.elapsed * 1.4) * 0.03;
    }
    if (this.building) {
      this.buildLeft -= dt;
      if (this.buildLeft <= 0) { this.game.hud.toast('TIME UP', `Only ${this.rafts} of ${GOAL} rafts built`); this.stop(); return; }
      this.tickAcc += dt;
      if (this.tickAcc >= 1) { this.tickAcc = 0; this.tick(); }
      // drift pieces west, slowly, only while lashed-free
      const speed = this.raining() ? 0.55 : 0.35;
      for (let i = 0; i < PIECES; i++) {
        const p = this.pieces[i]; if (!p) continue;
        if (p.state === 'drift') p.x -= speed * dt;
        const col = p.state === 'lashed' ? 0x1f6b33 : p.state === 'lost' ? 0x7a9a6a : p.left <= 4 ? 0xe0483a : 0x2f8f4a;
        _q.setFromAxisAngle(_up, this.elapsed * 0.4 + i);
        _p.set(p.x, this.raftY + 0.25 + Math.sin(this.elapsed * 2 + i * 1.7) * 0.06, p.z);
        _s.set(1, 1, 1);
        _m.compose(_p, _q, _s);
        this.kelp.setMatrixAt(i, _m);
        this.kelp.setColorAt(i, _c.set(col));
        if (p.state === 'drift') this.rings[i].set(p.x, this.raftY + 0.2, p.z, 1.6);
      }
      this.kelp.instanceMatrix.needsUpdate = true;
      this.kelp.instanceColor.needsUpdate = true;
      const lashed = this.pieces.filter((p) => p.state === 'lashed').length;
      this.setHud(`KELP RAFTS ${this.rafts}/${GOAL} - lashed ${lashed}/${PIECES} - ${Math.ceil(this.buildLeft)}s left`);
      if (nearPlayer) {
        let best: Piece | null = null, bd = 1e9;
        for (const p of this.pieces) if (p.state === 'drift') { const d = (p.x - this.game.player.position.x) ** 2 + (p.z - this.game.player.position.z) ** 2; if (d < bd) { bd = d; best = p; } }
        if (best) (this.game as any).interact?.offer({ id: 'kelp-raft-lash', x: best.x, y: this.raftY + 1, z: best.z, r: 5.5, priority: 4, vehicleOk: true, label: `Lash kelp piece - ${Math.max(0, Math.ceil(best.left))}s before it drifts`, act: () => this.lash(best!) });
      }
    } else {
      this.kelp.visible = false;
      for (let i = 0; i < PIECES; i++) this.rings[i].setVisible(false);
      if (nearPlayer && this.open()) {
        const p = this.game.player.position;
        if ((p.x - this.stallX) ** 2 + (p.z - CZ) ** 2 < 49) {
          (this.game as any).interact?.offer({ id: 'kelp-raft-start', x: this.stallX, y: this.stallY + 1, z: CZ, r: 7, priority: 3, vehicleOk: true, label: `Build 4 kelp rafts - pays ${PAY.gig} dollars`, act: () => this.start() });
          this.setHud(`KELP RAFTS - ${GOAL} in ${BUILD_TIME / 60} min pays ${PAY.gig} dollars`);
        } else this.setHud('');
      } else this.setHud('');
    }
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.building, visible: this.group.visible, rafts: this.rafts, losses: this.losses, open: this.open(), stallX: Math.round(this.stallX), raftX: Math.round(this.raftX), raining: this.raining(), timeLeft: Math.max(0, Math.ceil(this.buildLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.kelp.dispose();
    for (const r of this.rings) r.remove();
    this.hud?.remove();
    delete (this.game as any).kelpRaftBuilder;
  }
}
