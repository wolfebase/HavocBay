import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 95, CZ = -174; // pavement south of street z=-164, east of x=82: goldsmith stand facing the street
const FURNACE = { x: CX, z: CZ + 2.2 };
const COUNTER = { x: CX, z: CZ };
const RUN_TIME = 240;
const OVERHEAT_EVERY = 30;
const OVERHEAT_DUR = 6;
const TRAY_SPOTS = [
  { x: 54, z: -140 }, { x: 112, z: -188 }, { x: 56, z: -190 }, { x: 110, z: -138 },
];
const PATROL = [
  { x: 91, z: -176 }, { x: 99, z: -176 }, { x: 99, z: -172 }, { x: 91, z: -172 },
];

function merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false; mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  return mesh;
}
function box(parts: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, rotY = 0) {
  const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
  if (rotY) { const m = new THREE.Matrix4().makeRotationY(rotY); g.applyMatrix4(m); }
  g.translate(x, y, z);
  parts.push(g);
}
function cyl(parts: THREE.BufferGeometry[], x: number, y: number, z: number, r: number, h: number, seg = 12) {
  const g = new THREE.CylinderGeometry(r, r, h, seg).toNonIndexed();
  g.translate(x, y, z);
  parts.push(g);
}

export class PawnMeltRun implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private carrying = false;
  private idx = 0;
  private timeLeft = 0;
  private heatT = 0;
  private overheating = false;
  private overheatT = 0;
  private catchCd = 0;
  private earned = 0;
  private best = 0;
  private trayMeshes: THREE.Mesh[] = [];
  private trayRings: InstHandle[] = [];
  private furnaceRing!: InstHandle;
  private startRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private furnaceMat = mats.unique({ color: 0x8a2a1a, emissive: 0xff5500, emissiveIntensity: 1.2, roughness: 0.6, metalness: 0.4 });
  private trayMats: THREE.MeshStandardMaterial[] = [];
  private ped: CharacterModel | null = null;
  private pedPos = new THREE.Vector3(PATROL[0].x, 0, PATROL[0].z);
  private pedTarget = 1;
  private pedPause = 0;
  private pedSpeed = 2.4;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private geos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).pawnMeltRun = this;
    try { this.best = Number(localStorage.getItem('havocbay-pawn-melt-best')) || 0; } catch { /* first run */ }
    this.group.name = 'pawn-melt-run';
    game.gfx.scene.add(this.group);
    this.build();
    this.buildPed();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'BUSTED - run ruined'); });
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 19; }
  private near(x: number, z: number, r: number) {
    const p = this.game.player.position;
    return (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;
  }
  private onFoot() { return !this.game.player.vehicle && !this.game.dead; }

  private build() {
    const wood: THREE.BufferGeometry[] = [];
    const steel: THREE.BufferGeometry[] = [];
    const dark: THREE.BufferGeometry[] = [];
    const green: THREE.BufferGeometry[] = [];
    // Walnut bench, 3 m wide, facing the street (north).
    box(wood, CX, 0.5, COUNTER.z, 3, 1.0, 0.9);
    box(wood, CX, 1.05, COUNTER.z, 3.2, 0.1, 1.0);
    box(wood, CX - 1.3, 0.45, COUNTER.z + 0.35, 0.12, 0.9, 0.12);
    box(wood, CX + 1.3, 0.45, COUNTER.z + 0.35, 0.12, 0.9, 0.12);
    box(wood, CX - 1.3, 0.45, COUNTER.z - 0.35, 0.12, 0.9, 0.12);
    box(wood, CX + 1.3, 0.45, COUNTER.z - 0.35, 0.12, 0.9, 0.12);
    // Grille in front of the bench (north face): frame + 4 brass bars.
    box(steel, CX, 1.45, COUNTER.z - 0.52, 3.1, 0.08, 0.08);
    box(steel, CX, 0.85, COUNTER.z - 0.52, 3.1, 0.08, 0.08);
    for (let i = 0; i < 5; i++) box(steel, CX - 1.4 + i * 0.7, 1.15, COUNTER.z - 0.52, 0.06, 0.68, 0.06);
    // Trays with gold bars on the bench, behind the grille.
    for (let i = 0; i < 3; i++) {
      box(steel, CX - 1 + i * 1.0, 1.16, COUNTER.z - 0.1, 0.7, 0.06, 0.45);
      box(steel, CX - 1 + i * 1.0, 1.24, COUNTER.z - 0.1, 0.28, 0.12, 0.16);
    }
    // Brass scales: post, beam, two pans on the bench.
    box(steel, CX + 1.25, 1.35, COUNTER.z + 0.2, 0.07, 0.55, 0.07);
    box(steel, CX + 1.25, 1.66, COUNTER.z + 0.2, 0.7, 0.05, 0.05);
    cyl(steel, CX + 0.95, 1.52, COUNTER.z + 0.2, 0.13, 0.04, 10);
    cyl(steel, CX + 1.55, 1.52, COUNTER.z + 0.2, 0.13, 0.04, 10);
    // Small round furnace behind the bench, orange mouth facing north.
    cyl(steel, FURNACE.x, 0.75, FURNACE.z, 0.62, 1.5, 14);
    cyl(steel, FURNACE.x, 1.72, FURNACE.z, 0.28, 0.55, 10);
    box(dark, FURNACE.x, 0.1, FURNACE.z, 1.4, 0.2, 1.4);
    // Green awning on two posts, tilted toward the street.
    box(green, CX, 2.55, COUNTER.z - 0.45, 3.4, 0.08, 1.3);
    box(wood, CX - 1.5, 1.5, COUNTER.z - 0.95, 0.1, 3.0, 0.1);
    box(wood, CX + 1.5, 1.5, COUNTER.z - 0.95, 0.1, 3.0, 0.1);
    // Glow mouth (unique material, animated).
    const doorGeo = new THREE.BoxGeometry(0.7, 0.55, 0.1).toNonIndexed();
    doorGeo.translate(FURNACE.x, 0.8, FURNACE.z - 0.62);
    const door = new THREE.Mesh(doorGeo, this.furnaceMat);
    door.castShadow = false; door.matrixAutoUpdate = false; door.updateMatrix();
    this.geos.push(doorGeo);
    this.group.add(door);
    // gold trays (max 4 meshes, shared geometry)
    const trayGeo = new THREE.BoxGeometry(1.2, 0.12, 0.8).toNonIndexed();
    this.geos.push(trayGeo);
    for (let i = 0; i < 4; i++) {
      const m = new THREE.MeshStandardMaterial({ color: 0xd8a838, roughness: 0.25, metalness: 0.9, emissive: 0x442200, emissiveIntensity: 0.6 });
      this.trayMats.push(m);
      const mesh = new THREE.Mesh(trayGeo, m);
      mesh.position.set(TRAY_SPOTS[i].x, 0.35, TRAY_SPOTS[i].z);
      mesh.castShadow = false; mesh.receiveShadow = false;
      this.group.add(mesh);
      this.trayMeshes.push(mesh);
      this.trayRings.push(inst.add('ring', { x: TRAY_SPOTS[i].x, y: 0.06, z: TRAY_SPOTS[i].z, scale: 1.6, color: 0xd8a838, owner: this.group, visible: false }));
    }
    for (const [parts, mat] of [[wood, mats.std({ color: 0x6b4a33, roughness: 0.8 })], [steel, mats.std({ color: 0xb8924e, roughness: 0.35, metalness: 0.85 })], [dark, mats.std({ color: 0x33363c, roughness: 0.7, metalness: 0.5 })], [green, mats.std({ color: 0x3f5a47, roughness: 0.85 })]] as const) {
      const mesh = merged(parts as THREE.BufferGeometry[], mat);
      if (mesh) this.group.add(mesh);
    }
    this.furnaceRing = inst.add('ring', { x: FURNACE.x, y: 0.06, z: FURNACE.z, scale: 2.4, color: 0xff7722, owner: this.group, visible: false });
    this.startRing = inst.add('ring', { x: COUNTER.x, y: 0.06, z: COUNTER.z, scale: 3, color: 0xffd23f, owner: this.group, visible: false });
    this.setVisible(false);
  }

  private buildPed() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.31));
    m.object.position.copy(this.pedPos);
    m.object.visible = false;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.ped = m;
  }

  private setVisible(v: boolean) {
    this.group.visible = v;
    if (this.ped) this.ped.object.visible = v && this.active;
  }

  private start() {
    if (this.active || !this.open()) return;
    this.active = true; this.carrying = false; this.idx = 0;
    this.timeLeft = RUN_TIME; this.heatT = 0; this.overheating = false; this.overheatT = 0;
    this.catchCd = 0; this.earned = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'pawn-melt-run', text: 'Melt 4 gold trays' });
    this.game.bus.emit('crime', { kind: 'pawn-melt-run', heat: 40, position: this.game.player.position.clone() });
    this.game.bus.emit('toast', { big: 'PAWN MELT RUN', small: `Grab tray 1 of 4 - ${RUN_TIME} seconds` });
    this.pedTarget = (Math.random() * PATROL.length) | 0;
    this.pedPause = 0;
  }

  private end(ok: boolean, msg: string) {
    if (!this.active) return;
    this.active = false; this.carrying = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'pawn-melt-run' });
    this.game.bus.emit('toast', { big: ok ? 'MELT COMPLETE' : 'RUN OVER', small: msg });
    if (ok && this.earned > this.best) {
      this.best = this.earned;
      try { localStorage.setItem('havocbay-pawn-melt-best', String(this.best)); } catch { /* private mode */ }
    }
    this.setHud('');
  }

  private feed() {
    const spot = TRAY_SPOTS[this.idx];
    if (!this.carrying) {
      this.carrying = true;
      this.game.bus.emit('toast', { big: 'TRAY LOADED', small: `Tray ${this.idx + 1} of 4 - feed it to the furnace` });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(spot.x, 1, spot.z) });
      return;
    }
    // at the furnace
    const wanted = this.game.wanted.level > 0;
    let pay: number = PAY.petty;
    if (wanted) pay = Math.round(pay * 1.25);
    this.earned += pay;
    this.game.bus.emit('cash', { amount: pay, reason: 'melted gold tray' });
    if (this.overheating) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.bus.emit('toast', { big: 'FURNACE OVERHEAT', small: `Fed mid-overheat: -10 seconds (paid ${pay} dollars)` });
    } else {
      this.game.bus.emit('toast', { big: 'MELTED', small: `Tray ${this.idx + 1} of 4 - +${pay} dollars${wanted ? ' (wanted bonus)' : ''}` });
    }
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_001.ogg', { volume: 0.45, position: new THREE.Vector3(FURNACE.x, 1, FURNACE.z) });
    this.carrying = false;
    this.idx++;
    if (this.idx >= 4) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'pawn melt run complete' });
      this.end(true, `Banked ${this.earned + PAY.big} dollars total`);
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
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > 350 * 350;
    this.group.visible = !far; // goldsmith stand stays visible when closed
    if (far && !this.active) { this.setHud(''); return; }
    if (this.ped) this.ped.object.visible = this.active;

    if (!this.active) {
      this.furnaceMat.emissiveIntensity = 1.1 + Math.sin(this.game.time * 2.2) * 0.35; // mouth breathes
      this.startRing.setVisible(this.onFoot() && this.near(COUNTER.x, COUNTER.z, 6));
      if (this.onFoot() && this.near(COUNTER.x, COUNTER.z, 5)) {
        (this.game as any).interact?.offer({
          id: 'pawn-melt-start', x: COUNTER.x, y: 1, z: COUNTER.z, r: 5, priority: 4,
          label: `Melt run - 4 gold trays, ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
      if (!this.open()) this.setHud('PAWN MELT SHED - CLOSED (10:00-19:00)');
      else this.setHud(this.best ? `Melt run open 10:00-19:00 - best bank ${this.best} dollars` : 'Melt run open 10:00-19:00');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'Time ran out before the last tray melted'); return; }
    // overheat cycle
    this.heatT += dt;
    if (this.overheating) {
      this.overheatT -= dt;
      if (this.overheatT <= 0) { this.overheating = false; this.heatT = 0; }
    } else if (this.heatT >= OVERHEAT_EVERY) {
      this.overheating = true; this.overheatT = OVERHEAT_DUR;
      this.game.bus.emit('toast', { big: 'FURNACE OVERHEATING', small: 'Feeding now costs 10 seconds' });
    }
    this.furnaceMat.emissiveIntensity = this.overheating ? 2.4 + Math.sin(this.game.time * 12) * 0.6 : 1.1 + Math.sin(this.game.time * 3) * 0.3;
    this.furnaceRing.setVisible(true);
    this.furnaceRing.set(FURNACE.x, 0.06, FURNACE.z, this.overheating ? 3.2 : 2.4 + Math.sin(this.game.time * 4) * 0.2);
    this.furnaceRing.setColor(this.overheating ? 0xff2222 : 0xff7722);

    // ped patrols the counters, pausing at the till
    if (this.ped) {
      const p = this.ped.object.position;
      if (this.pedPause > 0) {
        this.pedPause -= dt;
        this.ped.play('idle', 0.1);
      } else {
        const t = PATROL[this.pedTarget];
        const dx = t.x - p.x, dz = t.z - p.z, d = Math.hypot(dx, dz);
        if (d < 0.6) {
          this.pedTarget = (this.pedTarget + 1) % PATROL.length;
          if (Math.random() < 0.55) this.pedPause = 2 + Math.random() * 2;
        } else {
          p.x += (dx / d) * this.pedSpeed * dt;
          p.z += (dz / d) * this.pedSpeed * dt;
          this.ped.object.rotation.y = Math.atan2(dx, dz);
          this.ped.play('walk', 0.1);
        }
      }
      this.ped.update(dt);
      this.catchCd = Math.max(0, this.catchCd - dt);
      if (this.catchCd <= 0 && Math.hypot(this.game.player.position.x - p.x, this.game.player.position.z - p.z) < 3) {
        this.catchCd = 5;
        this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.game.bus.emit('toast', { big: 'CAUGHT BY THE BROKER', small: '-10 seconds - keep clear of the till' });
        this.game.wanted.addHeat(30);
      }
    }

    // current tray: blip + ring + hold offer
    const spot = TRAY_SPOTS[this.idx];
    this.blip.x = this.carrying ? FURNACE.x : spot.x;
    this.blip.z = this.carrying ? FURNACE.z : spot.z;
    this.blip.color = this.overheating ? '#ff4444' : '#ffd23f';
    this.game.frameBlips.push(this.blip);
    for (let i = 0; i < 4; i++) {
      const cur = i === this.idx;
      this.trayMeshes[i].visible = cur && !this.carrying;
      this.trayRings[i].setVisible(cur && !this.carrying);
      if (cur && !this.carrying) this.trayRings[i].set(spot.x, 0.06, spot.z, 1.6 + Math.sin(this.game.time * 5) * 0.15);
      this.trayMats[i].emissiveIntensity = cur ? 1.2 : 0.2;
    }
    if (this.onFoot()) {
      if (!this.carrying && this.near(spot.x, spot.z, 3)) {
        (this.game as any).interact?.offer({
          id: 'pawn-melt-tray', x: spot.x, y: 1, z: spot.z, r: 3, priority: 5,
          label: `Load gold tray ${this.idx + 1} of 4`, hold: 1.5,
          act: () => this.feed(),
        });
      } else if (this.carrying && this.near(FURNACE.x, FURNACE.z, 3)) {
        (this.game as any).interact?.offer({
          id: 'pawn-melt-feed', x: FURNACE.x, y: 1, z: FURNACE.z, r: 3, priority: 5,
          label: this.overheating ? 'Feed furnace (overheating -10 s)' : `Feed tray ${this.idx + 1} to the furnace`,
          hold: 1.5,
          act: () => this.feed(),
        });
      }
    }
    const secs = Math.ceil(this.timeLeft);
    this.setHud(`MELT RUN ${this.idx}/4 ${this.carrying ? '- CARRYING TRAY' : ''} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} - furnace ${this.overheating ? 'OVERHEATING' : `overheats in ${Math.ceil(OVERHEAT_EVERY - this.heatT)} s`} - earned ${this.earned}`);
  }

  busy() { return this.active; }
  debug() { return { active: this.active, visible: this.group.visible, idx: this.idx, carrying: this.carrying, overheating: this.overheating, timeLeft: Math.round(this.timeLeft), earned: this.earned, open: this.open() }; }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    for (const m of this.trayMats) m.dispose();
    this.furnaceMat.dispose();
    this.trayRings.forEach((h) => h.remove());
    this.furnaceRing?.remove();
    this.startRing?.remove();
    this.hud?.remove();
    delete (this.game as any).pawnMeltRun;
  }
}
