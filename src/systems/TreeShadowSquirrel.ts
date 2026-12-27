// Tree Shadow Squirrel - hide where the trees hide you.
// Rival guards patrol with sight cones, but standing inside a tree-shade patch
// makes you invisible to them. Slip patch to patch in the moving shade and
// bank nut rings; get spotted and you pay and gain heat.
// clearing: 24
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { terrainHeight } from '../world/Layout';
import { tree } from '../world/TreeInst';
import { los } from '../ai/Cover';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = -147, CZ = -1470;
const NEAR = 300;
const VIEW = 14, HALF = 0.55;
const PATCH_R = 6.2;
const RUN_T = 240;
const _eye = new THREE.Vector3(), _you = new THREE.Vector3();
const _m = new THREE.Matrix4();

interface Patch { bx: number; bz: number; x: number; z: number; phase: number; got: boolean }
interface Guard {
  model: CharacterModel; x: number; z: number; yaw: number; wp: number;
  way: { x: number; z: number }[]; alert: number; seeT: number; sees: boolean; cool: number;
  cone: THREE.Mesh; coneMat: THREE.MeshBasicMaterial;
}

export class TreeShadowSquirrel implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb03a', size: 9 };
  private patches: Patch[] = [];
  private guards: Guard[] = [];
  private rings: InstHandle[] = [];
  private shade!: InstBatch;
  private squirrel!: THREE.Group;
  private sqT = 0; private sqFrom = 0; private sqTo = 1;
  private running = false; private left = 0; private got = 0; private sightings = 0;
  private open = false;

  constructor(private game: Game) {
    (game as any).treeShadowSquirrel = this;
    this.group.name = 'tree-shadow-squirrel';
    this.game.gfx.scene.add(this.group);
    const offs = [[-14, -10], [12, -13], [-16, 11], [14, 12], [0, 0]];
    offs.forEach(([ox, oz], i) => this.patches.push({ bx: CX + ox, bz: CZ + oz, x: CX + ox, z: CZ + oz, phase: i * 1.7, got: false }));
    this.buildTrees();
    props.add(this.group, 'stall', { x: CX - 3, z: CZ + 18, rotY: 0.15, text: 'NUT STASH\nSHADE RUN', color: 0x8a6a2f });
    props.add(this.group, 'lamp', { x: CX + 4, z: CZ + 20 });
    props.add(this.group, 'floodlight', { x: CX - 9, z: CZ - 19, rotY: 0.6 });
    props.add(this.group, 'crates', { x: CX + 6, z: CZ + 19, rotY: -0.3 });
    props.add(this.group, 'cart', { x: CX + 8, z: CZ - 16, rotY: 0.4, color: 0x8a6a2f });
    props.add(this.group, 'bench', { x: CX - 7, z: CZ + 16, rotY: 0.2 });
    this.shade = inst.batch('shadow', 5, { owner: this.group, base: new THREE.Matrix4().makeScale(PATCH_R, 1, PATCH_R) });
    this.buildSquirrel();
    this.makeGuards();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private trees: InstHandle[] = [];

  private buildTrees() {
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2 + 0.2, r = 21 + (i % 3) * 2.5;
      const x = CX + Math.cos(a) * r, z = CZ + Math.sin(a) * r;
      this.trees.push(inst.add(tree(i % 3 ? 'wide' : 'round'), { x, y: terrainHeight(x, z), z, rotY: i * 2.4, scale: 1.2 + (i % 3) * 0.12, owner: this.group }));
    }
  }

  private buildSquirrel() {
    this.squirrel = new THREE.Group();
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.32, 10, 8), mats.std({ color: 0xb5651d, roughness: 0.85 }));
    body.scale.set(1.2, 0.9, 0.9); body.position.y = 0.32;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 10, 8), mats.std({ color: 0xd98a3a, roughness: 0.85 }));
    head.position.set(0.36, 0.5, 0);
    const tail = new THREE.Mesh(new THREE.SphereGeometry(0.28, 8, 6), mats.std({ color: 0x8a4a14, roughness: 0.9 }));
    tail.scale.set(1.4, 0.6, 0.4); tail.position.set(-0.5, 0.55, 0); tail.rotation.z = 0.7;
    const nut = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 6), mats.basic({ color: 0xffd23f }));
    nut.position.set(0.45, 0.32, 0.12);
    this.squirrel.add(body, head, tail, nut);
    this.squirrel.position.set(this.patches[0].x, terrainHeight(this.patches[0].x, this.patches[0].z), this.patches[0].z);
    this.group.add(this.squirrel);
  }

  private makeGuards() {
    const loops: { x: number; z: number }[][] = [
      [{ x: -12, z: -8 }, { x: 12, z: -8 }, { x: 12, z: 8 }, { x: -12, z: 8 }],
      [{ x: -16, z: -14 }, { x: 4, z: -18 }, { x: 18, z: -4 }, { x: -2, z: 16 }],
      [{ x: 16, z: 14 }, { x: -4, z: 18 }, { x: -18, z: -4 }, { x: 2, z: -16 }],
    ];
    for (let i = 0; i < 3; i++) {
      const way = loops[i].map((p) => ({ x: CX + p.x, z: CZ + p.z }));
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('gang', i % 2 === 1, () => 0.3 + i * 0.17));
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      const coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false });
      const cone = new THREE.Mesh(new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2), coneMat);
      cone.position.y = 0.08; cone.renderOrder = 2;
      this.group.add(cone);
      this.guards.push({ model: m, x: way[0].x, z: way[0].z, yaw: 0, wp: 1, way, alert: 0, seeT: 0, sees: false, cool: 0, cone, coneMat });
    }
    for (let i = 0; i < 5; i++) {
      const h = inst.add('ring', { x: this.patches[i].bx, y: terrainHeight(this.patches[i].bx, this.patches[i].bz) + 0.12, z: this.patches[i].bz, scale: 2.2, color: 0xffd23f, owner: this.group });
      this.rings.push(h);
    }
  }

  private inShade(px: number, pz: number) {
    for (const p of this.patches) { const dx = px - p.x, dz = pz - p.z; if (dx * dx + dz * dz < PATCH_R * PATCH_R) return true; }
    return false;
  }

  private startRun() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'tree shadow squirrel')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to enter`); return; }
    this.running = true; this.left = RUN_T; this.got = 0; this.sightings = 0;
    for (const p of this.patches) p.got = false;
    this.rings.forEach((h) => { h.setVisible(true); h.setColor(0xffd23f); });
    this.game.bus.emit('mission', { kind: 'start', id: 'tree-shadow-squirrel', text: 'Bank 4 nut rings in the tree shade' });
    this.game.hud.toast('SHADE RUN', 'Stay in the tree shade. Guards cannot see you there.');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
  }

  private endRun(ok: boolean, clean: boolean) {
    this.running = false;
    if (ok) {
      const pay = clean ? PAY.score : PAY.job;
      this.game.bus.emit('cash', { amount: pay, reason: 'clean shade run' });
      this.game.hud.toast(clean ? 'UNSEEN SQUIRREL' : 'SHADE RUN DONE', `+${pay} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'tree-shadow-squirrel' });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tree-shadow-squirrel' });
      this.game.hud.toast('OUT OF TIME', `${this.got} of 4 rings banked`);
    }
    this.setHud('');
  }

  private onSpotted(g: Guard) {
    g.cool = 6; g.alert = 0;
    this.sightings++;
    takeUpTo(this.game, PAY.petty, 'spotted in the open');
    this.game.wanted.addHeat(20);
    this.game.hud.toast('SPOTTED!', `-${PAY.petty} dollars, wanted heat up`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
  }

  private stepGuard(g: Guard, dt: number) {
    const target = g.way[g.wp];
    const dx = target.x - g.x, dz = target.z - g.z, dist = Math.hypot(dx, dz);
    if (dist < 1.2) { g.wp = (g.wp + 1) % g.way.length; return; }
    const want = Math.atan2(dx, dz);
    let off = want - g.yaw; off = Math.atan2(Math.sin(off), Math.cos(off));
    g.yaw += off * Math.min(1, dt * 4);
    const sp = 1.9;
    g.x += Math.sin(g.yaw) * sp * dt; g.z += Math.cos(g.yaw) * sp * dt;
    g.model.object.position.set(g.x, terrainHeight(g.x, g.z), g.z);
    g.model.object.rotation.y = g.yaw;
    g.model.locomote(sp);
    // sight check 5x/sec, blocked by shade
    g.seeT -= dt;
    const p = this.game.player.position;
    if (g.seeT <= 0) {
      g.seeT = 0.2;
      const pdx = p.x - g.x, pdz = p.z - g.z, pd = Math.hypot(pdx, pdz);
      let o = Math.atan2(pdx, pdz) - g.yaw; o = Math.atan2(Math.sin(o), Math.cos(o));
      const inCone = pd < VIEW && Math.abs(o) < HALF && !this.inShade(p.x, p.z) && !this.game.player.vehicle;
      g.sees = inCone && pd > 1.5 && los(this.game, _eye.set(g.x, terrainHeight(g.x, g.z) + 1.6, g.z), _you.set(p.x, p.y + 0.6, p.z));
    }
    const rate = g.sees ? (this.game.player.crouch ? 0.6 : 1.5) * (1.3 - Math.hypot(p.x - g.x, p.z - g.z) / VIEW) : -0.4;
    g.alert = Math.max(0, Math.min(1, g.alert + rate * dt));
    g.cool = Math.max(0, g.cool - dt);
    g.coneMat.color.setHex(g.alert > 0.6 ? 0xff4433 : g.alert > 0.05 ? 0xffc833 : 0x66ff99);
    g.cone.position.set(g.x, terrainHeight(g.x, g.z) + 0.08, g.z);
    g.cone.rotation.y = g.yaw;
    if (this.running && g.alert >= 1 && g.cool <= 0) this.onSpotted(g);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const h = this.game.gfx.timeOfDay;
    this.open = h >= 10 && h < 18;
    // shade patches drift slowly with the sun
    for (let i = 0; i < this.patches.length; i++) {
      const p = this.patches[i];
      const s = Math.sin(this.game.time * 0.045 + p.phase);
      const nx = p.bx + s * 3.4, nz = p.bz + Math.cos(this.game.time * 0.03 + p.phase) * 1.8;
      if (Math.abs(nx - p.x) > 0.03 || Math.abs(nz - p.z) > 0.03) {
        p.x = nx; p.z = nz;
        _m.makeTranslation(nx, terrainHeight(nx, nz) + 0.1, nz);
        this.shade.setMatrixAt(i, _m);
        if (!p.got) this.rings[i].set(nx, terrainHeight(nx, nz) + 0.12, nz, 2.2);
      }
    }
    if (this.running) this.shade.handles.forEach((hd, i) => hd.setVisible(!this.patches[i].got));
    else this.shade.handles.forEach((hd) => hd.setVisible(true));
    // squirrel hops patch to patch
    this.sqT += d * 0.5;
    if (this.sqT >= 1) { this.sqT = 0; this.sqFrom = this.sqTo; this.sqTo = (this.sqTo + 1 + (this.sqFrom % 2)) % 5; }
    const a = this.patches[this.sqFrom], b = this.patches[this.sqTo];
    const sx = a.x + (b.x - a.x) * this.sqT, sz = a.z + (b.z - a.z) * this.sqT;
    this.squirrel.position.set(sx, terrainHeight(sx, sz) + Math.sin(this.sqT * Math.PI) * 0.7, sz);
    this.squirrel.rotation.y = Math.atan2(b.x - a.x, b.z - a.z) + Math.PI / 2;
    for (const g of this.guards) { this.stepGuard(g, d); g.model.update(d); }
    // offer at the stall
    const p = this.game.player.position;
    if (this.open && !this.running && !this.game.player.vehicle && !this.game.dead && (p.x - (CX - 3)) ** 2 + (p.z - (CZ + 18)) ** 2 < 36) {
      (this.game as any).interact?.offer({ id: 'tree-shadow-squirrel', x: CX - 3, y: 1, z: CZ + 18, r: 6, priority: 3, label: `Shade run - ${PAY.petty} dollars entry`, act: () => this.startRun() });
    }
    if (!this.running) return;
    this.frameBlipsPush();
    this.left -= d;
    if (this.left <= 0) { this.endRun(false, false); return; }
    const hidden = this.inShade(p.x, p.z);
    const anySeen = this.guards.some((g) => g.sees);
    for (let i = 0; i < this.patches.length; i++) {
      const patch = this.patches[i];
      if (patch.got) continue;
      const rdx = p.x - patch.x, rdz = p.z - patch.z;
      if (rdx * rdx + rdz * rdz < 2.6 * 2.6) {
        if (anySeen || !hidden) { this.game.hud.toast('SPOTTED IN THE OPEN', 'Get into tree shade first'); continue; }
        patch.got = true; this.got++;
        this.rings[i].setColor(0x55ff77);
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'nut ring in the shade' });
        this.game.hud.toast(`NUT RING ${this.got}/4`, `+${PAY.petty} dollars`);
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: p.clone() });
        if (this.got >= 4) this.endRun(true, this.sightings === 0);
      }
    }
    if (this.running) this.setHud(`SHADE ${this.got}/4 - ${Math.ceil(this.left)}s${hidden ? ' - HIDDEN' : ' - EXPOSED'}`);
  }

  private frameBlipsPush() { this.game.frameBlips.push(this.blip); }

  debug() {
    return { active: this.running, visible: this.group.visible, open: this.open, rings: this.got, sightings: this.sightings, guards: this.guards.length };
  }

  busy() { return this.running; }
  stop() { if (this.running) this.endRun(false, false); }

  dispose() {
    this.disposed = true;
    for (const t of this.trees) t.remove();
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); }); // shared mats.std materials stay alive
    for (const g of this.guards) g.coneMat.dispose();
    this.rings.forEach((h) => h.remove());
    this.shade.handles.forEach((h) => h.remove());
    this.hud?.remove();
    delete (this.game as any).treeShadowSquirrel;
  }
}