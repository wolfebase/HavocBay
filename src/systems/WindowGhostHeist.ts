import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -164, CZ = 41;
const GLASS_X = -175;
const LOOT_X = -178.6;
const MANNEQUIN_X = -177.2;
const Z0 = 29, Z1 = 53;
const NEAR = 280;
const HEIST_TIME = 240;
const SPOT_CD = 6;

interface DisplayDef { z: number; color: number; name: string }
interface Display extends DisplayDef { looted: boolean; clean: boolean; ring: InstHandle }

const DEFS: DisplayDef[] = [
  { z: 31, color: 0xff4d6d, name: 'Rose Coat' },
  { z: 36, color: 0x4dd8ff, name: 'Neon Sneakers' },
  { z: 41, color: 0xffd23f, name: 'Gold Watch' },
  { z: 46, color: 0x9dff57, name: 'Jade Scarf' },
  { z: 51, color: 0xff9f43, name: 'Amber Bag' },
];

export class WindowGhostHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private displays: Display[] = [];
  private keepers: CharacterModel[] = [];
  private keeperZ: number[] = [];
  private keeperDir: number[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ff4d6d', size: 9 };
  private startRing!: InstHandle;
  private glass: THREE.Mesh | null = null;
  private signMat: THREE.MeshBasicMaterial;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private timeLeft = HEIST_TIME;
  private spotCd = 0;
  private checkAcc = 0;
  private bestClean = 0;

  constructor(private game: Game) {
    (game as any).windowGhostHeist = this;
    this.group.name = 'window-ghost-heist';
    this.game.gfx.scene.add(this.group);
    this.signMat = mats.uniqueBasic({ color: 0xffd23f });
    this.myMats.push(this.signMat);
    try { this.bestClean = Number(JSON.parse(localStorage.getItem('havocbay-window-ghost') ?? '{}').bestClean) || 0; } catch { this.bestClean = 0; }
    this.buildShopfront();
    this.buildDisplays();
    this.buildKeepers();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xff4d6d, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.fail('Ghosted out - you got caught'); });
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 18 && h < 23;
  }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) {
    const g = new THREE.BoxGeometry(w, h, d);
    if (yaw) g.rotateY(yaw);
    g.translate(x, y, z);
    parts.push(g.toNonIndexed());
  }

  private buildShopfront() {
    const parts: THREE.BufferGeometry[] = [];
    this.box(parts, 12, 0.3, 26, -180.5, -0.1, 41); // its top 5 cm over the ground, or the two flicker
    this.box(parts, 1.2, 5, 26, -186.5, 2.5, 41);
    this.box(parts, 12, 5, 1.2, -180.5, 2.5, 28.4);
    this.box(parts, 12, 5, 1.2, -180.5, 2.5, 53.6);
    this.box(parts, 13, 0.4, 27.5, -180.5, 5.2, 41);
    this.box(parts, 1.4, 5, 1.4, -175.4, 2.5, 39.4);
    this.box(parts, 1.4, 5, 1.4, -175.4, 2.5, 42.6);
    this.box(parts, 3.2, 1.1, 0.5, -175.4, 4.5, 41);
    this.box(parts, 0.5, 1.6, 1.6, -177.5, 0.8, 33);
    this.box(parts, 0.5, 1.6, 1.6, -177.5, 0.8, 49);
    const merged = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (merged) {
      this.myGeos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ color: 0x3d4450, roughness: 0.85 }));
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const glassGeo = new THREE.PlaneGeometry(24, 4.2);
    glassGeo.rotateY(-Math.PI / 2);
    this.myGeos.push(glassGeo);
    const glass = new THREE.Mesh(glassGeo, mats.uniqueBasic({ color: 0x9fe8ff, transparent: true, opacity: 0.28, depthWrite: false }));
    glass.position.set(GLASS_X, 2.1, 41);
    glass.visible = false; // run only: the shopfront reads as a plain dark front until a heist starts
    glass.userData.noBatch = true;
    this.myMats.push(glass.material as THREE.Material);
    this.group.add(glass);
    this.glass = glass;
    // One 4 m sign on the pavement side (east of the glass, off the road lanes).
    const signGeo = new THREE.BoxGeometry(0.4, 1, 4);
    this.myGeos.push(signGeo);
    const sign = new THREE.Mesh(signGeo, this.signMat);
    sign.position.set(-173.6, 4.9, 41);
    sign.userData.noBatch = true;
    this.group.add(sign);
  }

  private buildDisplays() {
    const pedestalParts: THREE.BufferGeometry[] = [];
    const mannequinParts: THREE.BufferGeometry[] = [];
    const panelParts: THREE.BufferGeometry[] = [];
    for (const d of DEFS) {
      this.box(pedestalParts, 1.6, 0.9, 1.6, LOOT_X, 0.45, d.z);
      this.box(pedestalParts, 0.5, 1.5, 0.5, LOOT_X, 1.65, d.z);
      this.box(mannequinParts, 0.5, 1.7, 0.35, MANNEQUIN_X, 1.05, d.z);
      this.box(mannequinParts, 0.85, 0.5, 0.35, MANNEQUIN_X, 1.65, d.z);
      this.box(mannequinParts, 0.35, 0.35, 0.35, MANNEQUIN_X, 2.15, d.z);
      this.box(panelParts, 0.25, 2.6, 1.3, MANNEQUIN_X - 0.9, 1.3, d.z);
      const ring = inst.add('ring', { x: LOOT_X, y: 0.06, z: d.z, scale: 1.6, color: d.color, owner: this.group, visible: false });
      this.displays.push({ ...d, looted: false, clean: false, ring });
    }
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const geo = mergeGeometries(parts, false);
      parts.forEach((p) => p.dispose());
      if (!geo) return;
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    mk(pedestalParts, mats.std({ color: 0x22262e, roughness: 0.6, metalness: 0.4 }));
    mk(mannequinParts, mats.std({ color: 0xd8d2c4, roughness: 0.55 }));
    mk(panelParts, mats.basic({ color: 0xbdf3ff }));
  }

  private buildKeepers() {
    const spots: [number, number, number][] = [[-173, 33, -1], [-172.6, 41, 1], [-173.2, 49, -1]];
    for (let i = 0; i < spots.length; i++) {
      const [x, z, dir] = spots[i];
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('business', i % 2 === 1, () => 0.21 + i * 0.17));
      m.object.position.set(x, 0, z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.keepers.push(m);
      this.keeperZ.push(z);
      this.keeperDir.push(dir);
    }
  }

  private start() {
    if (this.active || !this.open() || this.game.player.vehicle || this.game.dead) return;
    this.active = true;
    this.timeLeft = HEIST_TIME;
    this.spotCd = 0;
    this.checkAcc = 0;
    for (const d of this.displays) {
      d.looted = false; d.clean = false;
      d.ring.setVisible(false);
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'window-ghost-heist', text: 'Loot 5 displays from behind the mannequins - stay out of the glass reflection' });
    this.game.hud.toast('WINDOW GHOST', 'Go round the ends - loot from behind the mannequins, never from the glass');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private loot(d: Display, clean: boolean) {
    if (!this.active || d.looted) return;
    d.looted = true;
    d.clean = clean;
    d.ring.setColor(0x3cdc5a);
    this.game.bus.emit('cash', { amount: PAY.petty, reason: `window ghost - ${d.name}` });
    if (!clean) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      try { this.game.wanted?.addHeat?.(30); } catch { /* optional */ }
      this.game.hud.toast('GLASS BROKEN', `${d.name} -10 seconds, no clean bonus`);
    } else {
      this.game.hud.toast(`${d.name} STOLEN`, `+${PAY.petty} dollars - clean, no reflection`);
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    if (this.displays.every((x) => x.looted)) this.finish();
  }

  private finish() {
    this.active = false;
    for (const d of this.displays) d.ring.setVisible(false);
    const cleanCount = this.displays.filter((d) => d.clean).length;
    if (cleanCount === this.displays.length) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'window ghost - all clean' });
      this.game.hud.toast('GHOST COMPLETE', `All 5 clean - +${PAY.heist} dollars`);
      if (cleanCount > this.bestClean) {
        this.bestClean = cleanCount;
        try { localStorage.setItem('havocbay-window-ghost', JSON.stringify({ bestClean: this.bestClean })); } catch { /* private mode */ }
      }
    } else {
      this.game.hud.toast('HEIST DONE', `Glass broke it - ${cleanCount}/5 clean, no heist bonus`);
    }
    this.game.bus.emit('mission', { kind: cleanCount === this.displays.length ? 'pass' : 'fail', id: 'window-ghost-heist' });
  }

  private fail(why: string) {
    this.active = false;
    for (const d of this.displays) d.ring.setVisible(false);
    this.game.bus.emit('mission', { kind: 'fail', id: 'window-ghost-heist' });
    this.game.hud.toast('GHOST FAILED', why);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private updateKeepers(dt: number) {
    for (let i = 0; i < this.keepers.length; i++) {
      const m = this.keepers[i];
      if (!m) continue;
      this.keeperZ[i] += this.keeperDir[i] * (this.active ? 1.6 : 0.9) * dt;
      if (this.keeperZ[i] < Z0 + 2) this.keeperDir[i] = 1;
      if (this.keeperZ[i] > Z1 - 2) this.keeperDir[i] = -1;
      m.object.position.set(-173 - (i % 2) * 0.5, 0, this.keeperZ[i]);
      m.object.rotation.y = Math.atan2(-this.keeperDir[i], 1) + Math.PI / 2;
      m.play('walk', 0.1);
      m.update(dt);
    }
  }

  private reflectionCheck() {
    if (!this.active || this.spotCd > 0) return;
    const p = this.game.player.position;
    const inFront = p.x > MANNEQUIN_X - 0.1 && p.x < GLASS_X + 4 && p.z > Z0 && p.z < Z1;
    if (!inFront) return;
    this.spotCd = SPOT_CD;
    try { this.game.wanted?.addHeat?.(50); } catch { /* optional */ }
    this.game.bus.emit('crime', { kind: 'window-ghost-reflection', heat: 50, position: p });
    this.game.hud.toast('REFLECTION SPOTTED', 'The keeper saw you in the glass - +50 heat');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/back_001.ogg', { volume: 0.4 });
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const open = this.open();
    if (this.glass) this.glass.visible = this.active;
    this.signMat.color.setHex(open ? (this.active ? 0xff4d6d : 0xffd23f) : 0x555555);
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) this.updateKeepers(dt);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    if (this.spotCd > 0) this.spotCd -= dt;
    if (!this.active) {
      this.startRing.setVisible(open && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 80 * 80);
      if (open) {
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ff4d6d';
        this.game.frameBlips.push(this.blip);
        this.setHud(this.bestClean > 0 ? `WINDOW GHOST - best ${this.bestClean}/5 clean, 18:00 to 23:00` : 'WINDOW GHOST - go round the ends, loot behind the mannequins');
      } else {
        this.setHud('WINDOW GHOST opens 18:00 to 23:00');
      }
      if (open && onFoot && interact && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        interact.offer({ id: 'window-ghost-start', x: CX, y: 1, z: CZ, r: 4, priority: 5, hold: 1, label: `Start window ghost - 5 displays, ${PAY.heist} dollars if all clean`, act: () => this.start() });
      }
      return;
    }
    const next = this.displays.find((d) => !d.looted);
    if (!next) return;
    this.blip.x = LOOT_X; this.blip.z = next.z; this.blip.color = '#ff4d6d';
    this.game.frameBlips.push(this.blip);
    const inRange = (p.x - LOOT_X) ** 2 + (p.z - next.z) ** 2 < 6.25;
    const behind = p.x < MANNEQUIN_X - 0.2;
    const front = p.x > MANNEQUIN_X + 0.2;
    if (inRange && onFoot && interact) {
      if (behind) {
        interact.offer({ id: `window-ghost-${next.name}`, x: LOOT_X, y: 1, z: next.z, r: 2.5, priority: 6, hold: 1.2, label: `Loot ${next.name} behind the mannequin - ${PAY.petty} dollars`, act: () => this.loot(next, true) });
      } else if (front) {
        interact.offer({ id: `window-ghost-glass-${next.name}`, x: LOOT_X, y: 1, z: next.z, r: 2.5, priority: 6, hold: 1.5, label: `Break glass for ${next.name} - ${PAY.petty} dollars, -10 seconds`, act: () => this.loot(next, false) });
      }
    }
    for (const d of this.displays) if (!d.looted) d.ring.setVisible(true);
    this.checkAcc += dt;
    if (this.checkAcc >= 1) { this.checkAcc = 0; this.reflectionCheck(); }
    const looted = this.displays.filter((d) => d.looted).length;
    this.setHud(`WINDOW GHOST ${looted}/5 - ${Math.max(0, Math.ceil(this.timeLeft))}s left - behind the mannequins only`);
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) this.fail('The keepers changed the locks - out of time');
  }

  busy(): boolean { return this.active; }

  debug() {
    const peds = (this.game as any).pedestrians?.peds;
    return {
      active: this.active,
      visible: this.group.visible,
      open: this.open(),
      looted: this.displays.filter((d) => d.looted).length,
      displays: this.displays.length,
      keepers: this.keepers.length,
      cityPeds: Array.isArray(peds) ? peds.length : 0,
      wantedLevel: (this.game as any).wanted?.level ?? -1,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
    };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    for (const d of this.displays) d.ring?.remove();
    this.startRing?.remove();
    this.hud?.remove();
    delete (this.game as any).windowGhostHeist;
  }
}
