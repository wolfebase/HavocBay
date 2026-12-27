import { padY } from '../world/FarPads';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 1700, CZ = -500, GY = padY('QuarryBlastRelay', 48.1), NEAR = 300, RUN_SECS = 300;
const NODES: Array<[number, number]> = [[1686, -508], [1698, -492], [1710, -508], [1722, -492]];
const _v = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const a = new Float32Array(n.getAttribute('position').count * 3);
  for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}

interface Tunnel { a: [number, number]; b: [number, number]; mid: THREE.Mesh; ring: InstHandle; open: boolean; }
interface Blaster { model: CharacterModel; x: number; z: number; }

function shifted(a: [number, number], b: [number, number], off: number): Array<[number, number]> {
  const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz) || 1;
  const px = (-dz / len) * off, pz = (dx / len) * off;
  return [[a[0] + px, a[1] + pz], [b[0] + px, b[1] + pz]];
}

export class QuarryBlastRelay implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private tunnels: Tunnel[] = [];
  private blasters: Blaster[] = [];
  private blastRings: InstHandle[] = [];
  private crateMesh!: THREE.Mesh;
  private crateRing!: InstHandle;
  private crateMat = mats.unique({ color: 0xd8641e, roughness: 0.7, emissive: 0xff7700, emissiveIntensity: 0.55 });
  private blip: Blip = { x: CX, z: CZ, color: '#ff8c2a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: 'fuse' | 'lit' | 'carry' | 'done' = 'fuse';
  private stage = 0;
  private runT = 0;
  private fuseT = 0;
  private carrying = false;
  private entered = false;
  private crateX = NODES[0][0]; private crateZ = NODES[0][1];
  private completions = 0;
  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 17; }

  constructor(private game: Game) {
    (game as any).quarryBlastRelay = this;
    this.group.name = 'quarry-blast-relay';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.spawnBlasters();
    this.crateMesh = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.85, 1.1), this.crateMat);
    this.crateMesh.position.set(this.crateX, GY + 0.45, this.crateZ);
    this.crateMesh.castShadow = false;
    this.crateMesh.visible = false;
    this.group.add(this.crateMesh);
    this.crateRing = inst.add('ring', { x: this.crateX, y: GY + 0.06, z: this.crateZ, scale: 1.6, color: 0xff8c2a, owner: this.group, visible: false });
    for (const n of NODES.slice(0, 3)) {
      this.blastRings.push(inst.add('ring', { x: n[0], y: GY + 0.06, z: n[1], scale: 3, color: 0xff8c2a, owner: this.group }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (ry) g.rotateY(ry);
      g.translate(x, GY + y, z);
      parts.push(tint(g, hex));
    };
    const defs: Array<[number, number, number]> = [
      [0, 0, 1], [1, 1, 2], [2, 2, 3],
      [0, 1, 6.5], [1, 2, 6.5], [0, 2, -6.5],
    ];
    const segs: Array<[number, number]>[] = [];
    for (const [ai, bi, off] of defs) {
      const s = off ? shifted(NODES[ai], NODES[bi], off) : [NODES[ai], NODES[bi]];
      segs.push(s);
      const [a, b] = s;
      const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz), yaw = Math.atan2(dx, dz);
      const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2;
      box(len + 1.2, 0.25, 3.4, mx, 0.12, mz, 0x6f6a5e, yaw);
      box(0.9, 2.6, 0.9, a[0] - 1.7, 1.3, a[1], 0x8a8378);
      box(0.9, 2.6, 0.9, a[0] + 1.7, 1.3, a[1], 0x8a8378);
      box(3.8, 0.7, 1.1, a[0], 2.85, a[1], 0x5e564a);
      box(0.9, 2.6, 0.9, b[0] - 1.7, 1.3, b[1], 0x7d7668, yaw);
      box(0.9, 2.6, 0.9, b[0] + 1.7, 1.3, b[1], 0x7d7668, yaw);
      box(3.8, 0.7, 1.1, b[0], 2.85, b[1], 0x5e564a, yaw);
      box(2.2, 1.1, 1.6, mx - len * 0.25, 0.55, mz - 1.6, 0x7a6f5c, yaw);
      box(2.2, 1.1, 1.6, mx + len * 0.25, 0.55, mz + 1.6, 0x837a66, yaw);
    }
    for (const [i, n] of NODES.entries()) {
      box(3, 0.3, 3, n[0], 0.15, n[1], 0x5e564a);
      box(0.7, 1.4, 0.7, n[0] + 1.6, 0.7, n[1] + 1.2, 0xc23a1e);
      box(0.7, 1.4, 0.7, n[0] + 1.6, 0.7, n[1] - 1.2, 0xd84a22);
      box(1.5, 0.5, 1.5, n[0] - 1.6, 0.25, n[1], i === 3 ? 0x2e7d4f : 0x8a8378);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.92 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const rockMat = mats.std({ color: 0x7d7260, roughness: 0.95 });
    for (let i = 0; i < segs.length; i++) {
      const [a, b] = segs[i];
      const m = new THREE.Mesh(new THREE.BoxGeometry(3.2, 2.4, 2.6), rockMat);
      m.position.set((a[0] + b[0]) / 2, GY + 1.2, (a[1] + b[1]) / 2);
      m.rotation.y = Math.atan2(b[0] - a[0], b[1] - a[1]);
      m.castShadow = false; m.userData.noBatch = true;
      this.group.add(m);
      const ring = inst.add('ring', { x: m.position.x, y: GY + 0.06, z: m.position.z, scale: 2.6, color: 0xff4444, owner: this.group });
      this.tunnels.push({ a, b, mid: m, ring, open: false });
    }
    props.add(this.group, 'gantry', { x: CX, z: CZ - 14, rotY: 0, text: 'QUARRY BLAST', color: 0xff8c2a });
    props.add(this.group, 'crates', { x: CX - 16, z: CZ + 12, rotY: 0.3, color: 0xff8c2a });
    props.add(this.group, 'barrels', { x: CX + 15, z: CZ + 11, rotY: -0.25, color: 0xc23a1e });
    props.add(this.group, 'crates', { x: CX + 13, z: CZ - 10, rotY: 0.5, color: 0xff8c2a });
    props.add(this.group, 'floodlight', { x: CX - 13, z: CZ - 12, rotY: 0.6, color: 0xffd23f });
    props.add(this.group, 'floodlight', { x: CX + 12, z: CZ + 13, rotY: -0.6, color: 0xffd23f });
    props.add(this.group, 'sign', { x: CX - 8, z: CZ + 7, rotY: 0.4, text: 'BLAST\nRELAY', color: 0xff8c2a });
  }

  private spawnBlasters() {
    const spots: Array<[number, number, number]> = [
      [NODES[0][0] - 3, NODES[0][1] + 2, 2.6], [NODES[0][0] + 3, NODES[0][1] - 2, -2.6],
      [NODES[1][0] - 3, NODES[1][1] - 2, 2.6], [NODES[2][0] + 3, NODES[2][1] + 2, -2.6],
    ];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.41 + i * 0.13));
      m.object.position.set(spots[i][0], GY, spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.blasters.push({ model: m, x: spots[i][0], z: spots[i][1] });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private sound(path: string, x: number, z: number) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: _v.set(x, GY + 1, z) }); } catch { /* optional */ }
  }
  private refreshTunnels() {
    for (const t of this.tunnels) {
      t.mid.visible = !t.open;
      t.ring.setColor(t.open ? 0x3cdc5a : 0xff4444);
    }
    for (let i = 0; i < this.blastRings.length; i++) {
      this.blastRings[i].setColor(this.active && i === this.stage && this.phase === 'fuse' ? 0xffd23f : 0xff8c2a);
    }
  }
  private tryStart() {
    if (this.active || this.disposed) return;
    if (!this.inHours()) { this.game.hud.toast('QUARRY CLOSED', 'Open 09:00 - 17:00'); return; }
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return;
    if ((p.x - NODES[0][0]) ** 2 + (p.z - NODES[0][1]) ** 2 > 20.25) return;
    if (!charge(this.game, PAY.petty, 'quarry blast relay entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.active = true; this.phase = 'fuse'; this.stage = 0; this.runT = RUN_SECS;
    this.carrying = false; this.entered = false; this.crateMesh.visible = false; this.crateRing.setVisible(false);
    for (const t of this.tunnels) t.open = false;
    this.refreshTunnels();
    this.game.bus.emit('mission', { kind: 'start', id: 'quarry-blast-relay', text: 'Light 3 fuses, carry the crate through each tunnel' });
    this.game.hud.toast('BLAST RELAY', `3 blasts - ${PAY.gig} dollars if all land`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', NODES[0][0], NODES[0][1]);
  }
  private lightFuse() {
    if (!this.active || this.phase !== 'fuse') return;
    const n = NODES[this.stage];
    const p = this.game.player.position;
    if ((p.x - n[0]) ** 2 + (p.z - n[1]) ** 2 > 16) return;
    this.phase = 'lit'; this.fuseT = 3; this.refreshTunnels();
    this.game.hud.toast('FUSE LIT', 'Blast in 3 seconds - step clear');
    this.sound('/assets/audio/kenney-interface-sounds/click_002.ogg', n[0], n[1]);
  }
  private doBlast() {
    const t = this.tunnels[this.stage];
    const prev = this.tunnels[this.stage === 0 ? 5 : this.stage - 1];
    if (prev && prev.open && this.inTunnel(this.game.player.position.x, this.game.player.position.z, prev)) {
      this.runT -= 10;
      this.game.hud.toast('CAUGHT IN THE FALL', '-10 seconds, crate dropped');
      if (this.carrying) { this.carrying = false; this.crateX = this.game.player.position.x; this.crateZ = this.game.player.position.z; }
    }
    if (t) t.open = true;
    if (prev) prev.open = false;
    this.phase = 'carry'; this.entered = false; this.carrying = false;
    this.crateX = NODES[this.stage][0]; this.crateZ = NODES[this.stage][1];
    this.crateMesh.visible = true; this.crateRing.setVisible(true);
    this.crateMesh.position.set(this.crateX, GY + 0.45, this.crateZ);
    this.crateRing.set(this.crateX, GY + 0.06, this.crateZ, 1.6);
    this.refreshTunnels();
    this.game.bus.emit('explosion', { position: new THREE.Vector3(NODES[this.stage][0], GY + 1, NODES[this.stage][1]), radius: 8 });
    this.sound('/assets/audio/kenney-impact-sounds/thud_002.ogg', NODES[this.stage][0], NODES[this.stage][1]);
    this.game.hud.toast(`BLAST ${this.stage + 1}/3`, 'Tunnel open - grab the marked crate');
  }
  private inTunnel(x: number, z: number, t: Tunnel): boolean {
    const dx = t.b[0] - t.a[0], dz = t.b[1] - t.a[1];
    const len2 = dx * dx + dz * dz || 1;
    let u = ((x - t.a[0]) * dx + (z - t.a[1]) * dz) / len2;
    if (u < 0 || u > 1) return false;
    const px = t.a[0] + dx * u, pz = t.a[1] + dz * u;
    return (x - px) ** 2 + (z - pz) ** 2 < 12.25;
  }
  private stop(ok: boolean) {
    if (!this.active) return;
    this.active = false; this.phase = 'done';
    this.crateMesh.visible = false; this.crateRing.setVisible(false);
    this.setHud('');
    if (ok) {
      this.completions++;
      this.game.bus.emit('mission', { kind: 'pass', id: 'quarry-blast-relay' });
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'quarry blast relay' });
      this.game.hud.toast('RELAY COMPLETE', `+${PAY.gig} dollars - all 3 tunnels shifted`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'quarry-blast-relay' });
      this.game.hud.toast('RELAY FAILED', 'Out of time - the shift ended');
    }
  }
  busy(): boolean { return this.active; }
  debug() {
    return { active: this.active, visible: this.group.visible, phase: this.phase, stage: this.stage, carrying: this.carrying, openTunnels: this.tunnels.filter((t) => t.open).length, completions: this.completions, runT: Math.max(0, Math.ceil(this.runT)) };
  }
  dispose() {
    this.disposed = true; this.active = false;
    this.game.gfx.scene.remove(this.group);
    for (const t of this.tunnels) { t.mid.geometry.dispose(); t.ring.remove(); }
    for (const r of this.blastRings) r.remove();
    this.crateRing.remove();
    this.crateMesh.geometry.dispose(); this.crateMat.dispose();
    this.hud?.remove();
    delete (this.game as any).quarryBlastRelay;
  }
  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    if (Math.hypot(cam.x - CX, cam.z - CZ) < 120) {
      for (const b of this.blasters) b.model.update(d);
    }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    if (!this.active) {
      this.setHud('');
      if (onFoot && this.inHours() && (p.x - NODES[0][0]) ** 2 + (p.z - NODES[0][1]) ** 2 < 36) {
        interact?.offer({ id: 'quarry-blast-entry', x: NODES[0][0], y: GY + 1, z: NODES[0][1], r: 4, priority: 3, label: `Start Blast Relay - ${PAY.petty} dollars entry`, act: () => this.tryStart() });
        this.blip.x = NODES[0][0]; this.blip.z = NODES[0][1]; this.game.frameBlips.push(this.blip);
      }
      return;
    }
    this.runT -= d;
    if (this.runT <= 0) { this.stop(false); return; }
    const target = this.phase === 'carry' ? NODES[this.stage + 1] : NODES[this.stage];
    this.blip.x = target[0]; this.blip.z = target[1]; this.game.frameBlips.push(this.blip);
    const mm = Math.floor(Math.max(0, this.runT) / 60), ss = Math.floor(Math.max(0, this.runT) % 60);
    if (this.phase === 'fuse') {
      this.setHud(`BLAST ${this.stage + 1}/3 - light the fuse - ${mm}:${String(ss).padStart(2, '0')}`);
      if (onFoot && (p.x - NODES[this.stage][0]) ** 2 + (p.z - NODES[this.stage][1]) ** 2 < 16) {
        interact?.offer({ id: `quarry-blast-fuse-${this.stage}`, x: NODES[this.stage][0], y: GY + 1, z: NODES[this.stage][1], r: 4, priority: 5, hold: 1.5, label: `Light fuse ${this.stage + 1}/3 - hold`, act: () => this.lightFuse() });
      }
    } else if (this.phase === 'lit') {
      this.fuseT -= d;
      this.setHud(`FUSE LIT - blast in ${Math.ceil(this.fuseT)}s - step clear`);
      if (this.fuseT <= 0) this.doBlast();
    } else if (this.phase === 'carry') {
      const t = this.tunnels[this.stage];
      if (this.carrying && t) {
        if (this.inTunnel(p.x, p.z, t)) this.entered = true;
        this.crateMesh.position.set(p.x, GY + 0.45, p.z + 0.9);
        this.crateRing.set(p.x, GY + 0.06, p.z + 0.9, 1.6);
        if (this.entered && (p.x - target[0]) ** 2 + (p.z - target[1]) ** 2 < 9) {
          this.carrying = false; this.entered = false;
          this.crateMesh.visible = false; this.crateRing.setVisible(false);
          if (this.stage >= 2) { this.stop(true); return; }
          this.stage++; this.phase = 'fuse'; this.refreshTunnels();
          this.game.hud.toast(`CRATE DELIVERED - BLAST ${this.stage + 1}/3`, 'Next blast point is lit');
          this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', target[0], target[1]);
        } else {
          this.setHud(`CARRY THE CRATE - ${mm}:${String(ss).padStart(2, '0')} left`);
        }
      } else if (onFoot && (p.x - this.crateX) ** 2 + (p.z - this.crateZ) ** 2 < 16) {
        this.setHud(`PICK UP THE CRATE - ${mm}:${String(ss).padStart(2, '0')} left`);
        interact?.offer({ id: 'quarry-blast-crate', x: this.crateX, y: GY + 1, z: this.crateZ, r: 4, priority: 5, hold: 0.5, label: 'Take the marked crate', act: () => { this.carrying = true; } });
      } else {
        this.setHud(`CRATE AT LAST BLAST - ${mm}:${String(ss).padStart(2, '0')} left`);
      }
    }
  }
}
