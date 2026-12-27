import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 164, CZ = 246;              // road cross (roads at multiples of 82)
const OX = 175, OZ = 257;              // offer point: 11 m off both road centres (corner sidewalk)
const WALL_Z = 258;                    // gallery facade, front faces south (-z) toward the road
const PAINT_X = [177, 180.5, 184];
const PAINT_Y = 1.7, PAINT_Z = 257.3;
const CUR_Z = 256.9;                   // curator patrol line, just in front of the facade
const NEAR = 300;
const VIEW = 13, HALF = 0.55;          // curator sight: length (m) and half-angle (rad)
const STRAIGHT = 0.35;                 // player facing within this of +z (the wall) hangs straight
const ORIG_COLORS = [0x2e5a8a, 0x8a3a2e, 0x2e7a5a];
const FORGE_COLORS = [0x3a6ea8, 0xa04a38, 0x3a8a6a];
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();

interface Paint { swapped: boolean; crooked: boolean; lockout: number; tilt: number }

export class LoanwordHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private paintings!: InstBatch;
  private orbs!: InstBatch;
  private curatorRing: ReturnType<typeof inst.add> | null = null;
  private blip: Blip = { x: OX, z: OZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: 'idle' | 'run' | 'bank' = 'idle';
  private paints: Paint[] = [
    { swapped: false, crooked: false, lockout: 0, tilt: 0 },
    { swapped: false, crooked: false, lockout: 0, tilt: 0 },
    { swapped: false, crooked: false, lockout: 0, tilt: 0 },
  ];
  private swapped = 0;
  private spotted = 0;
  private checkAcc = 0;      // 10 Hz hang / count check, only near the gallery
  private paintsDirty = true;
  private geoToDispose: THREE.BufferGeometry[] = [];
  private wallMat = mats.unique({ color: 0x9a5a48, roughness: 0.9 });
  private trimMat = mats.unique({ color: 0xb8912f, roughness: 0.45, metalness: 0.7, emissive: 0x332200, emissiveIntensity: 0.4 });
  private brassTex: THREE.Texture | null = null;
  private curator: CharacterModel | null = null;
  private cx = 178; private cz = CUR_Z; private cyaw = Math.PI;
  private curMode: 'walk' | 'street' | 'count' = 'walk';
  private curWp = 1; private curWait = 0; private counting = false;

  constructor(private game: Game) {
    (game as any).loanwordHeist = this;
    this.group.name = 'loanword-heist';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.paintings = inst.batch('box', 3, { owner: this.group, base: new THREE.Matrix4().makeScale(1.7, 1.15, 0.1) });
    this.orbs = inst.batch('orb', 3, { owner: this.group, base: new THREE.Matrix4().makeScale(0.14, 0.14, 0.14) });
    for (let i = 0; i < 3; i++) {
      _m.makeTranslation(PAINT_X[i]!, 2.65, 257.2);
      this.orbs.setMatrixAt(i, _m);
      this.orbs.setColorAt(i, _c.setHex(0xffe9a8));
    }
    this.curatorRing = inst.add('ring', { x: this.cx, y: 0.05, z: this.cz, scale: 1.1, color: 0x66ff99, owner: this.group });
    this.refreshPaintings();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const cur = new CharacterModel(MODELS.woman);
    cur.applyLook(randomLook('business', true, () => 0.42));
    cur.object.position.set(this.cx, 0, this.cz);
    cur.object.rotation.y = this.cyaw;
    cur.whenReady.then(() => cur.play('idle', 0)).catch(() => {});
    this.group.add(cur.object);
    this.curator = cur;
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private vpart(list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, yaw: number, hex: number) {
    const g = new THREE.BoxGeometry(w, h, d);
    if (yaw) g.rotateY(yaw);
    g.translate(x, y, z);
    const col = new THREE.Color(hex), n = g.attributes.position.count;
    const a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) a.set([col.r, col.g, col.b], i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    list.push(g.toNonIndexed());
  }

  private build() {
    // Museum front: one merged wall + merged vertex-colour dressing (columns,
    // pediment, deep gilt frames, walnut door, urns, picture lamps).
    // The stall, crates and lamps are gone; painting places/sizes stay.
    const walls: THREE.BufferGeometry[] = [];
    const wall = new THREE.BoxGeometry(12, 3.2, 0.6).toNonIndexed();
    wall.translate(181, 1.6, WALL_Z + 0.3); walls.push(wall);
    const roof = new THREE.BoxGeometry(12.6, 0.35, 1.2).toNonIndexed();
    roof.translate(181, 3.37, WALL_Z + 0.3); walls.push(roof);
    const plinth = new THREE.BoxGeometry(12, 0.4, 1.0).toNonIndexed();
    plinth.translate(181, 0.2, WALL_Z - 0.1); walls.push(plinth);
    const wg = mergeGeometries(walls, false);
    if (wg) { this.geoToDispose.push(wg); const m = new THREE.Mesh(wg, this.wallMat); m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    walls.forEach((g) => g.dispose());

    const parts: THREE.BufferGeometry[] = [];
    // four half columns in cream stone, facing the street (-z)
    for (const cx of [174.2, 176.2, 185.8, 187.8]) {
      const colGeo = new THREE.CylinderGeometry(0.28, 0.32, 3.1, 12, 1, false, -Math.PI / 2, Math.PI).toNonIndexed();
      colGeo.translate(cx, 1.55, WALL_Z - 0.05); parts.push(colGeo);
      this.vpart(parts, 0.72, 0.14, 0.72, cx, 3.18, WALL_Z - 0.05, 0, 0xefe4cc);
      this.vpart(parts, 0.72, 0.14, 0.72, cx, 0.12, WALL_Z - 0.05, 0, 0xefe4cc);
    }
    // round pediment over the walnut door
    this.vpart(parts, 1.7, 0.18, 0.9, 175.4, 2.62, WALL_Z - 0.05, 0, 0xefe4cc);
    const ped = new THREE.CylinderGeometry(0.95, 0.95, 0.5, 14, 1, false, 0, Math.PI).toNonIndexed();
    ped.translate(175.4, 2.62, WALL_Z - 0.05); parts.push(ped);
    // deep gilt frames around the three paintings
    for (const px of PAINT_X) {
      this.vpart(parts, 2.3, 1.75, 0.12, px, PAINT_Y, WALL_Z - 0.05, 0, 0xb8924e);
      this.vpart(parts, 1.95, 1.4, 0.14, px, PAINT_Y, WALL_Z - 0.1, 0, 0xd8b15c);
      // brass picture lamp arm + shade over each frame
      this.vpart(parts, 0.08, 0.3, 0.08, px, 2.85, WALL_Z - 0.25, 0, 0xb8924e);
      this.vpart(parts, 0.3, 0.12, 0.3, px, 3.0, WALL_Z - 0.25, 0, 0xffc27a);
    }
    this.vpart(parts, 1.2, 2.4, 0.12, 175.4, 1.2, WALL_Z - 0.05, 0, 0x6b4a33);
    this.vpart(parts, 0.1, 0.1, 0.1, 175.85, 1.2, WALL_Z - 0.14, 0, 0xb8924e);
    // two stone urns with clipped round trees
    for (const ux of [174.0, 188.0]) {
      this.vpart(parts, 0.6, 0.7, 0.6, ux, 0.35, 256.5, 0, 0xefe4cc);
      this.vpart(parts, 0.8, 0.15, 0.8, ux, 0.75, 256.5, 0, 0xefe4cc);
    }
    for (const g of parts) if (!g.attributes.color) { const n = g.attributes.position.count, c = new THREE.Color(0xefe4cc), a = new Float32Array(n * 3); for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3); g.setAttribute('color', new THREE.BufferAttribute(a, 3)); } // columns, pediment, trees
    const dg = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (dg) {
      this.geoToDispose.push(dg);
      const m = new THREE.Mesh(dg, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.35 }));
      m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
    }
    // clipped trees: two pale-green balls on the urns
    for (const ux of [174.0, 188.0]) {
      const tree = new THREE.Mesh(new THREE.SphereGeometry(0.55, 12, 9), mats.std({ color: 0x3f5a47, roughness: 1 }));
      tree.position.set(ux, 1.35, 256.5); tree.castShadow = false;
      this.group.add(tree);
    }
    // flat picture motifs in front of each canvas: red boat, lemon, lady
    const motifs: THREE.BufferGeometry[] = [];
    const mz = PAINT_Z - 0.12, my = PAINT_Y - 0.38;
    this.vpart(motifs, 0.7, 0.14, 0.03, PAINT_X[0]!, my, mz, 0, 0xd84a3a);
    this.vpart(motifs, 0.12, 0.4, 0.03, PAINT_X[0]!, my + 0.25, mz, 0, 0xefe4cc);
    this.vpart(motifs, 0.9, 0.1, 0.03, PAINT_X[0]!, my - 0.12, mz, 0, 0x4a6a8a);
    this.vpart(motifs, 0.5, 0.12, 0.03, PAINT_X[1]!, my, mz, 0, 0x4a6a8a);
    this.vpart(motifs, 0.32, 0.2, 0.03, PAINT_X[1]!, my + 0.12, mz, 0, 0xf2c94c);
    this.vpart(motifs, 0.34, 0.1, 0.03, PAINT_X[2]!, my + 0.28, mz, 0, 0x3f7a4a);
    this.vpart(motifs, 0.18, 0.22, 0.03, PAINT_X[2]!, my + 0.08, mz, 0, 0xefe4cc);
    this.vpart(motifs, 0.3, 0.4, 0.03, PAINT_X[2]!, my - 0.2, mz, 0, 0x8a4a6a);
    const mg = mergeGeometries(motifs, false); motifs.forEach((g) => g.dispose());
    if (mg) {
      this.geoToDispose.push(mg);
      const m = new THREE.Mesh(mg, mats.std({ vertexColors: true, roughness: 0.8 }));
      m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
    }
    // brass letters over the door
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 64;
    const c = cv.getContext('2d')!;
    c.fillStyle = '#6b4a33'; c.fillRect(0, 0, 512, 64);
    c.fillStyle = '#d8b15c'; c.font = '700 42px Rajdhani, sans-serif';
    c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('LOANWORD', 256, 34);
    this.brassTex = new THREE.CanvasTexture(cv); this.brassTex.colorSpace = THREE.SRGBColorSpace;
    const letters = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 0.33), mats.uniqueBasic({ map: this.brassTex }));
    letters.position.set(175.4, 2.85, WALL_Z - 0.35); letters.rotation.y = Math.PI;
    this.group.add(letters);
    props.add(this.group, 'bench', { x: 176.5, z: OZ + 3.5, rotY: Math.PI / 2 });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 17 && h < 22; }

  start() {
    if (this.active || this.disposed) return;
    this.active = true; this.phase = 'run';
    this.swapped = 0; this.spotted = 0; this.checkAcc = 0; this.curWait = 0;
    for (const p of this.paints) { p.swapped = false; p.crooked = false; p.lockout = 0; p.tilt = 0; }
    this.paintsDirty = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'loanword-heist', text: 'Swap 3 paintings unseen, hang them straight' });
    this.game.hud.toast('LOAN HEIST', 'Hang a forgery only while the curator counts - face the wall square');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _p.set(OX, 1, OZ) });
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.phase = 'idle';
    for (const p of this.paints) { p.swapped = false; p.crooked = false; p.lockout = 0; p.tilt = 0; }
    this.paintsDirty = true;
    this.setHud('');
  }

  busy(): boolean { return this.active; }

  private refreshPaintings() {
    for (let i = 0; i < 3; i++) {
      const p = this.paints[i]!;
      _e.set(p.crooked ? p.tilt : 0, Math.PI, p.crooked ? p.tilt * 0.6 : 0);
      _q.setFromEuler(_e);
      _m.compose(_p.set(PAINT_X[i]!, PAINT_Y, PAINT_Z), _q, _s);
      this.paintings.setMatrixAt(i, _m);
      this.paintings.setColorAt(i, _c.setHex(p.swapped ? FORGE_COLORS[i]! : ORIG_COLORS[i]!));
    }
    this.paintsDirty = false;
  }

  private curatorSeesPlayer(): boolean {
    const p = this.game.player.position;
    const dx = p.x - this.cx, dz = p.z - this.cz;
    const dist = Math.hypot(dx, dz);
    if (dist > VIEW || dist < 0.01) return false;
    const off = Math.atan2(dx, dz) - this.cyaw;
    return Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF;
  }

  private hang(idx: number) {
    if (!this.active || this.phase !== 'run') return;
    const p = this.paints[idx]; if (!p || p.swapped || p.lockout > 0) return;
    const pl = this.game.player.position;
    if ((pl.x - PAINT_X[idx]!) ** 2 + (pl.z - PAINT_Z) ** 2 > 12.25 || pl.z >= PAINT_Z) return; // on foot, south of the canvas
    if (this.curatorSeesPlayer()) { this.spottedSwap(idx); return; }
    const off = Math.atan2(Math.sin(this.game.player.facing), Math.cos(this.game.player.facing)); // 0 = facing +z (the wall)
    if (Math.abs(off) > STRAIGHT) {
      p.crooked = true; p.lockout = 10; p.tilt = (off > 0 ? 1 : -1) * 0.28;
      this.paintsDirty = true;
      this.game.hud.toast('CROOKED HANG', 'Skewed - 10 seconds before you can re-hang it straight');
      return;
    }
    p.swapped = true; p.crooked = false; p.tilt = 0;
    this.swapped++; this.paintsDirty = true;
    this.game.hud.toast('SWAPPED', `${this.swapped}/3 forgeries hung straight`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: _p.set(PAINT_X[idx]!, 1.5, PAINT_Z) });
    if (this.swapped >= 3) {
      this.phase = 'bank';
      this.game.hud.toast('ALL THREE SWAPPED', 'Return to the museum door to bank the heist');
    }
  }

  private spottedSwap(idx: number) {
    const p = this.paints[idx]; if (!p) return;
    p.swapped = false; p.crooked = false; p.tilt = 0; p.lockout = 0;
    this.spotted++;
    this.paintsDirty = true;
    try { this.game.wanted?.addHeat(20); } catch { /* wanted optional */ }
    this.game.bus.emit('crime', { kind: 'loanword-spotted', heat: 0, position: _p.set(PAINT_X[idx]!, 0, PAINT_Z) });
    this.game.hud.toast('CURATOR SPOTTED YOU', '+20 heat - that forgery came down');
  }

  private payout(): number {
    return this.spotted === 0 ? PAY.heist : Math.max(1000, PAY.heist - this.spotted * 1000);
  }

  private bank() {
    if (this.phase !== 'bank') return;
    const pay = this.payout();
    this.game.bus.emit('cash', { amount: pay, reason: 'loanword heist' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'loanword-heist' });
    this.game.hud.toast('HEIST BANKED', `+${pay} dollars${this.spotted ? ` - ${this.spotted} spotted` : ' - totally unseen'}`);
    this.stop();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private stepCurator(dt: number) {
    const c = this.curator; if (!c) return;
    let speed = 0;
    const tx = PAINT_X[this.curWp]!;
    if (this.curMode === 'walk') {
      if (Math.hypot(tx - this.cx, CUR_Z - this.cz) < 0.7) {
        this.curWait = 0;
        if (this.curWp === 1) { this.curMode = 'count'; this.counting = true; this.curWait = 3.5; this.cyaw = 0; }       // counts the gallery, back to the street
        else { this.curMode = 'street'; this.curWait = 1.4; this.cyaw = Math.PI; }                                      // pauses facing the street
      } else speed = 1.5;
    } else {
      this.curWait -= dt;
      if (this.curWait <= 0) {
        this.counting = false;
        this.curWp = this.curWp === 0 ? 2 : this.curWp === 2 ? 1 : 0;
        this.curMode = 'walk';
      }
    }
    if (speed > 0) {
      const dx = tx - this.cx, dz = CUR_Z - this.cz, d = Math.hypot(dx, dz) || 1;
      this.cx += (dx / d) * speed * dt; this.cz += (dz / d) * speed * dt;
      this.cyaw = Math.atan2(dx, dz);
    }
    c.object.position.set(this.cx, 0, this.cz);
    c.object.rotation.y = this.cyaw;
    try { c.locomote(speed); } catch { /* anim optional */ }
    c.update(dt);
    if (this.curatorRing) {
      this.curatorRing.set(this.cx, 0.05, this.cz, 1.1);
      this.curatorRing.setColor(this.counting ? 0x3cdc5a : this.curMode === 'street' ? 0xff5544 : 0x66ff99);
    }
  }

  private checkHang() { // 10 Hz, only called near the gallery while a heist runs
    for (let i = 0; i < 3; i++) {
      const p = this.paints[i]!;
      if (p.lockout > 0) {
        p.lockout = Math.max(0, p.lockout - 0.1);
        if (p.lockout <= 0) { p.crooked = false; p.tilt = 0; this.paintsDirty = true; }
      }
      // a crooked forgery is caught when the curator counts it up close
      if (p.crooked && this.counting && Math.abs(this.cx - PAINT_X[i]!) < 3.2) {
        p.lockout = 10;
        this.spottedSwap(i);
        p.crooked = false; p.tilt = 0; // spottedSwap already reset; keep the 10 s penalty
        p.lockout = 10; this.paintsDirty = true;
        this.game.hud.toast('CROOKED SPOTTED', 'The curator saw the skew - +20 heat, 10 s penalty');
      }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    if (this.paintsDirty) this.refreshPaintings();
    this.stepCurator(dt);

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const nearGallery = (p.x - 181) ** 2 + (p.z - WALL_Z) ** 2 < 900; // 30 m
    const atStall = (p.x - OX) ** 2 + (p.z - OZ) ** 2 < 20.25;

    if (this.active) {
      this.game.frameBlips.push(this.blip);
      if (nearGallery) {
        this.checkAcc += dt;
        if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.checkHang(); }
      }
    }

    if (!this.active) {
      if (onFoot && atStall) {
        if (this.open()) {
          (this.game as any).interact?.offer({ id: 'loanword-start', x: OX, y: 1, z: OZ, r: 4.5, priority: 3, label: `Borrow the masterpiece - 3 swaps, ${PAY.heist} dollars`, act: () => this.start() });
        } else {
          (this.game as any).interact?.offer({ id: 'loanword-closed', x: OX, y: 1, z: OZ, r: 4.5, priority: 2, label: 'Gallery opens 17:00-22:00', act: () => this.game.hud.toast('GALLERY CLOSED', 'The LOAN exhibit opens 17:00') });
        }
      }
      this.setHud(onFoot && atStall && this.open() ? `LOAN HEIST - swap 3, face the wall straight, wait for the count` : '');
      return;
    }

    if (onFoot) {
      if (this.phase === 'bank' && atStall) {
        (this.game as any).interact?.offer({ id: 'loanword-bank', x: OX, y: 1, z: OZ, r: 4.5, priority: 4, label: `Bank heist - ${this.payout()} dollars`, act: () => this.bank() });
      }
      if (this.phase === 'run' && atStall) {
        (this.game as any).interact?.offer({ id: 'loanword-quit', x: OX, y: 1, z: OZ, r: 4.5, priority: 1, label: 'Give up heist', act: () => this.stop() });
      }
      for (let i = 0; i < 3; i++) {
        const pt = this.paints[i]!;
        if (this.phase !== 'run' || pt.swapped || pt.lockout > 0) continue;
        if ((p.x - PAINT_X[i]!) ** 2 + (p.z - PAINT_Z) ** 2 < 12.25) {
          (this.game as any).interact?.offer({ id: `loanword-hang-${i}`, x: PAINT_X[i]!, y: 1, z: PAINT_Z, r: 3.5, priority: 5, label: this.curatorSeesPlayer() ? `Hang forgery ${i + 1} - CURATOR WATCHING` : `Hang forgery ${i + 1} straight`, act: () => this.hang(i) });
        }
      }
    }
    this.setHud(this.phase === 'bank' ? `BANK AT THE MUSEUM DOOR - ${this.swapped}/3${this.spotted ? `, ${this.spotted} spotted` : ''}` : `LOAN ${this.swapped}/3 - ${this.counting ? 'CURATOR COUNTING - hang now' : 'wait for the count'}`);
  }

  debug() {
    let peds = 0;
    try { peds = (this.game as any).pedestrians?.peds?.length ?? 0; } catch { /* pedestrians optional */ }
    return { active: this.active, visible: this.group.visible, phase: this.phase, swapped: this.swapped, spotted: this.spotted, counting: this.counting, open: this.open(), peds, cash: this.game.player?.cash ?? 0 };
  }

  dispose() {
    this.disposed = true;
    if (this.curator) { this.curator.object.removeFromParent(); this.curator = null; }
    this.paintings?.dispose();
    this.orbs?.dispose();
    this.curatorRing?.remove();
    for (const g of this.geoToDispose) g.dispose();
    this.brassTex?.dispose(); this.brassTex = null;
    this.wallMat.dispose();
    this.trimMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).loanwordHeist;
  }
}
