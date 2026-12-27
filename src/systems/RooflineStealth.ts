import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 273, CZ = 82, START_X = 273, START_Z = 93;
const NEAR = 300;
const RUN_S = 300;
const OPEN_H = 17, CLOSE_H = 23;
const VIEW = 16, HALF = 0.55;
const PAD_COUNT = 5;

interface Pad { x: number; y: number; z: number }
interface Guard {
  pad: number; x: number; y: number; z: number;
  baseYaw: number; speed: number; phase: number;
  alert: number; seeT: number; spotCd: number;
  model: CharacterModel; cone: THREE.Mesh; mat: THREE.MeshBasicMaterial;
}

export class RooflineStealth implements System {
  static anchor = { x: START_X, z: START_Z, r: 140 };
  private group = new THREE.Group();
  private pads: Pad[] = [];
  private guards: Guard[] = [];
  private rings: InstHandle[] = [];
  private startRing: InstHandle | null = null;
  private coneGeo: THREE.CircleGeometry | null = null;
  private blip: Blip = { x: START_X, z: START_Z, color: '#35e0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private claimed: boolean[] = [];
  private seenPad: boolean[] = [];
  private bestUnseen = 0;

  constructor(private game: Game) {
    (game as any).rooflineStealth = this;
    this.group.name = 'roofline-stealth';
    this.game.gfx.scene.add(this.group);
    this.pickPads();
    this.build();
    this.buildGuards();
    try { this.bestUnseen = Number(localStorage.getItem('havocbay-roofline-best')) || 0; } catch { /* first run */ }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9ff5ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private pickPads() {
    const city: any = (this.game as any).city;
    const src: any[] = Array.isArray(city?.buildings) ? city.buildings : [];
    const cands: Pad[] = [];
    for (const b of src) {
      if (!b || typeof b.x !== 'number' || typeof b.z !== 'number' || typeof b.h !== 'number') continue;
      const dx = b.x - CX, dz = b.z - CZ;
      if (dx * dx + dz * dz > 65 * 65) continue;
      if ((b.w ?? 0) < 8 || (b.d ?? 0) < 8 || b.h < 8 || b.h > 24) continue;
      cands.push({ x: b.x, y: b.h + 0.18, z: b.z });
    }
    cands.sort((a, b) => (a.x - CX) ** 2 + (a.z - CZ) ** 2 - ((b.x - CX) ** 2 + (b.z - CZ) ** 2));
    for (const c of cands) {
      if (this.pads.length >= PAD_COUNT) break;
      if (this.pads.some((p) => (p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 15 * 15)) continue;
      this.pads.push(c);
    }
    if (this.pads.length < PAD_COUNT) {
      this.pads = [
        { x: 266, y: 11, z: 82 }, { x: 282, y: 13, z: 93 }, { x: 266, y: 15, z: 105 },
        { x: 290, y: 12, z: 105 }, { x: 280, y: 14, z: 117 },
      ];
    }
  }

  private build() {
    const slabParts: THREE.BufferGeometry[] = [];
    const trimParts: THREE.BufferGeometry[] = [];
    for (const p of this.pads) {
      const slab = new THREE.BoxGeometry(6.5, 0.4, 6.5).toNonIndexed();
      slab.translate(p.x, p.y + 0.2, p.z);
      slabParts.push(slab);
      for (const [sx, sz] of [[-3.1, -3.1], [3.1, -3.1], [-3.1, 3.1], [3.1, 3.1]] as const) {
        const post = new THREE.BoxGeometry(0.4, 1.2, 0.4).toNonIndexed();
        post.translate(p.x + sx, p.y + 1.0, p.z + sz);
        trimParts.push(post);
      }
      const lip = new THREE.BoxGeometry(7.1, 0.18, 0.3).toNonIndexed();
      lip.translate(p.x, p.y + 0.55, p.z + 3.3);
      trimParts.push(lip);
      this.rings.push(inst.add('ring', { x: p.x, y: p.y + 0.5, z: p.z, scale: 3, color: 0x35e0ff, owner: this.group }));
    }
    const slabGeo = mergeGeometries(slabParts, false);
    slabParts.forEach((g) => g.dispose());
    if (slabGeo) {
      const mesh = new THREE.Mesh(slabGeo, mats.std({ color: 0x5b6470, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const trimGeo = mergeGeometries(trimParts, false);
    trimParts.forEach((g) => g.dispose());
    if (trimGeo) {
      const mesh = new THREE.Mesh(trimGeo, mats.basic({ color: 0x35e0ff }));
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.startRing = inst.add('ring', { x: START_X, y: 0.06, z: START_Z, scale: 3.2, color: 0xffd23f, owner: this.group });
    props.add(this.group, 'lamp', { x: START_X + 4.5, z: START_Z + 1.5 });
    props.add(this.group, 'crates', { x: START_X - 5, z: START_Z + 2.5, rotY: 0.3 });
    props.add(this.group, 'crates', { x: START_X - 4.5, z: START_Z + 4.5, rotY: -0.2 });
    props.add(this.group, 'neon', { x: START_X - 1, y: 4.2, z: START_Z + 5.5, rotY: Math.PI, text: 'QUIET', color: 0x35e0ff });
    if (this.pads[0]) props.add(this.group, 'crates', { x: this.pads[0].x - 2.2, y: this.pads[0].y + 0.4, z: this.pads[0].z + 2.2, rotY: 0.4 });
  }

  private buildGuards() {
    this.coneGeo = new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
    for (let i = 0; i < this.pads.length; i++) {
      const p = this.pads[i];
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      model.applyLook(randomLook('gang', i % 2 === 1, () => 0.15 + i * 0.13));
      model.object.position.set(p.x, p.y + 0.4, p.z);
      model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
      this.group.add(model.object);
      const mat = mats.uniqueBasic({ color: 0x35e0ff, transparent: true, opacity: 0.22, depthWrite: false }) as THREE.MeshBasicMaterial;
      const cone = new THREE.Mesh(this.coneGeo, mat);
      cone.position.set(p.x, p.y + 0.55, p.z);
      cone.renderOrder = 2;
      this.group.add(cone);
      this.guards.push({
        pad: i, x: p.x, y: p.y + 0.4, z: p.z,
        baseYaw: i * 1.1, speed: 0.45 + i * 0.07, phase: i * 1.7,
        alert: 0, seeT: 0, spotCd: 0, model, cone, mat,
      });
    }
  }

  private start() {
    if (this.running || this.disposed || this.game.dead || this.game.player.vehicle) return;
    if (!this.inHours()) { this.game.hud.toast('ROOFLINE CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.running = true;
    this.timeLeft = RUN_S;
    this.claimed = this.pads.map(() => false);
    this.seenPad = this.pads.map(() => false);
    for (const g of this.guards) { g.alert = 0; g.seeT = 0; g.spotCd = 0; }
    this.game.bus.emit('mission', { kind: 'start', id: 'roofline-stealth', text: 'Cross 5 rooftops unseen' });
    this.game.hud.toast('ROOFLINE', 'Wait for each cone to turn away, then hop');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  private claim(i: number) {
    if (!this.running || this.disposed || this.claimed[i]) return;
    this.claimed[i] = true;
    const unseen = !this.seenPad[i];
    if (unseen) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'roofline pad unseen' });
      this.game.hud.toast('UNSEEN PAD', `+${PAY.job} dollars - ${this.claimed.filter(Boolean).length} of ${PAD_COUNT}`);
    } else {
      this.game.hud.toast('SEEN PAD', 'The guard clocked you - no pay for this roof');
    }
    const ring = this.rings[i];
    if (ring) ring.setColor(unseen ? 0x3cdc5a : 0xff4433);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
    if (this.claimed.every(Boolean)) this.finish();
  }

  private finish() {
    if (!this.running) return;
    const unseenCount = this.pads.filter((_, i) => !this.seenPad[i]).length;
    if (unseenCount === PAD_COUNT) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'roofline all unseen' });
      this.game.hud.toast('GHOST CROSSING', `All 5 unseen - +${PAY.gig} dollars gig bonus`);
      if (unseenCount > this.bestUnseen) {
        this.bestUnseen = unseenCount;
        try { localStorage.setItem('havocbay-roofline-best', String(this.bestUnseen)); } catch { /* private mode */ }
      }
    } else {
      this.game.hud.toast('CROSSING DONE', `${unseenCount} of 5 roofs unseen`);
    }
    this.stop(true);
  }

  private stop(pass: boolean) {
    if (!this.running) return;
    this.running = false;
    if (pass) this.game.bus.emit('mission', { kind: 'pass', id: 'roofline-stealth' });
    else this.game.bus.emit('mission', { kind: 'fail', id: 'roofline-stealth' });
    this.setHud('');
    for (let i = 0; i < this.rings.length; i++) this.rings[i].setColor(0x35e0ff);
  }

  private onSpotted(g: Guard) {
    if (g.spotCd > 0 || !this.running) return;
    g.spotCd = 4;
    g.alert = 0.3;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.wanted.addHeat(15);
    let nearest = -1, nd = 20 * 20;
    for (let i = 0; i < this.pads.length; i++) {
      const d = (this.game.player.position.x - this.pads[i].x) ** 2 + (this.game.player.position.z - this.pads[i].z) ** 2;
      if (d < nd) { nd = d; nearest = i; }
    }
    if (nearest >= 0 && !this.claimed[nearest]) this.seenPad[nearest] = true;
    this.game.hud.toast('SPOTTED!', '10 seconds gone - 15 heat added');
    this.sound('/assets/audio/kenney-impact-sounds/impactMetal_001.ogg', 0.5);
  }

  private stepGuard(g: Guard, d: number) {
    const yaw = g.baseYaw + Math.sin(this.game.time * g.speed + g.phase) * 0.95;
    g.cone.rotation.y = yaw;
    g.model.object.rotation.y = yaw;
    g.spotCd = Math.max(0, g.spotCd - d);
    if (!this.running) { g.alert = Math.max(0, g.alert - d * 0.6); this.paintCone(g); return; }
    const p = this.game.player.position;
    const dx = p.x - g.x, dz = p.z - g.z;
    const dist = Math.hypot(dx, dz);
    g.seeT -= d;
    let sees = false;
    if (g.seeT <= 0 && dist < VIEW) {
      g.seeT = 0.2;
      const off = Math.atan2(dx, dz) - yaw;
      sees = Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF;
    }
    const rate = sees ? (this.game.player.crouch ? 0.7 : 1.4) * (1.3 - dist / VIEW) : -0.5;
    g.alert = Math.max(0, Math.min(1, g.alert + rate * d));
    this.paintCone(g);
    if (g.alert >= 1) this.onSpotted(g);
  }

  private paintCone(g: Guard) {
    const c = g.alert > 0.6 ? 0xff4433 : g.alert > 0.05 ? 0xffc833 : 0x35e0ff;
    if (g.mat.color.getHex() !== c) g.mat.color.setHex(c);
    g.mat.opacity = g.alert > 0.05 ? 0.3 : 0.2;
  }

  private sound(path: string, volume: number) {
    (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(START_X, 2, START_Z) });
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
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.game.hud.toast('TIME UP', 'The crossing window closed'); this.stop(false); }
      else {
        const claimedCount = this.claimed.filter(Boolean).length;
        this.setHud(`ROOFLINE ${claimedCount}/${PAD_COUNT} - ${Math.ceil(this.timeLeft)}s left - wait for backs`);
        for (let i = 0; i < this.pads.length; i++) {
          if (this.claimed[i] || !onFoot) continue;
          const pd = this.pads[i];
          if ((p.x - pd.x) ** 2 + (p.z - pd.z) ** 2 < 20.25) {
            (this.game as any).interact?.offer({
              id: 'roofline-pad-' + i, x: pd.x, y: pd.y + 1, z: pd.z, r: 4.5, priority: 3,
              label: this.seenPad[i] ? `Hop roof ${i + 1} - seen, no pay` : `Hop roof ${i + 1} unseen - ${PAY.job} dollars`,
              act: () => this.claim(i),
            });
          }
        }
        let next = -1;
        for (let i = 0; i < this.pads.length; i++) if (!this.claimed[i]) { next = i; break; }
        if (next >= 0) { this.blip.x = this.pads[next].x; this.blip.z = this.pads[next].z; this.game.frameBlips.push(this.blip); }
      }
    } else if (onFoot && this.inHours() && (p.x - START_X) ** 2 + (p.z - START_Z) ** 2 < 36) {
      this.setHud('ROOFLINE OPEN - cross 5 roofs unseen');
      (this.game as any).interact?.offer({
        id: 'roofline-start', x: START_X, y: 1, z: START_Z, r: 6, priority: 3,
        label: `Start roofline crossing - 5 roofs, ${PAY.gig} dollars if all unseen`,
        act: () => this.start(),
      });
      this.game.frameBlips.push(this.blip);
    } else {
      this.setHud('');
    }
    for (const g of this.guards) {
      this.stepGuard(g, d);
      if (cam.x - g.x < 140 && cam.x - g.x > -140 && cam.z - g.z < 140 && cam.z - g.z > -140) g.model.update(dt);
    }
  }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      pads: this.pads.length,
      guards: this.guards.length,
      claimed: this.claimed.filter(Boolean).length,
      timeLeft: Math.round(this.timeLeft),
      open: this.inHours(),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    for (const r of this.rings) r.remove();
    if (this.startRing) this.startRing.remove();
    for (const g of this.guards) g.mat.dispose();
    if (this.coneGeo) this.coneGeo.dispose();
    this.hud?.remove();
    delete (this.game as any).rooflineStealth;
  }
}
