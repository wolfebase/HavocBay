import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 700, CZ = 580;
const NEAR = 300;
const GOAL = 4, SIEGE_TIME = 300, OPEN_H = 10, CLOSE_H = 18;
const WASH_LEN = 4; // seconds of wash at the start of each tide cycle
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _c = new THREE.Color();

interface Wall { state: 'empty' | 'fresh' | 'held'; kind: 'low' | 'high'; pack: number; packCycle: number; x: number; z: number; horiz: boolean; dirty: boolean; }

const _wet = new THREE.Color(0x8a6c38), _dry = new THREE.Color(0xe8cf95), _vc = new THREE.Color();

/** Sand part: wet dark sand low, dry pale sand high, by vertex colour; an explicit hex paints solid. */
function sandPart(list: THREE.BufferGeometry[], geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex?: number) {
  const g = geo.toNonIndexed();
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  const pos = g.getAttribute('position');
  const cols = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    if (hex !== undefined) _vc.setHex(hex);
    else { const t = Math.min(1, Math.max(0, (pos.getY(i) - 0.1) / 2.2)); _vc.copy(_wet).lerp(_dry, t); }
    cols[i * 3] = _vc.r; cols[i * 3 + 1] = _vc.g; cols[i * 3 + 2] = _vc.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  list.push(g);
}

export class SandCastleSiege implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private walls!: InstBatch;
  private wallRings: InstHandle[] = [];
  private foamRings: InstHandle[] = [];
  private staticHandles: InstHandle[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private siege = false;
  private heldCount = 0;
  private crumbles = 0;
  private left = SIEGE_TIME;
  private wallsArr: Wall[] = [];
  private stallX = CX; private stallZ = CZ; private stallY = 0;
  private castleX = CX; private castleZ = CZ + 12; private castleY = 0;
  private phase = 0; private cycle = 0; private pushIn = 12;
  private tickAcc = 0; private elapsed = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private rngState = 2151;

  constructor(private game: Game) {
    (game as any).sandCastleSiege = this;
    this.group.name = 'sand-castle-siege';
    this.game.gfx.scene.add(this.group);
    this.resolveSpot();
    this.buildStatic();
    this.buildCastle();
    this.walls = inst.batch('box', GOAL, { owner: this.group, base: new THREE.Matrix4().makeScale(1, 1, 1) });
    this.walls.visible = false;
    for (let i = 0; i < GOAL; i++) {
      const w = this.wallsArr[i];
      this.wallRings.push(inst.add('ring', { x: w.x, y: this.castleY + 0.08, z: w.z, scale: 3, color: 0xffd23f, owner: this.group, visible: false }));
      this.foamRings.push(inst.add('ringThin', { x: w.x, y: this.castleY + 0.06, z: w.z, scale: 2, color: 0x6fd8ff, owner: this.group, visible: false }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private rnd() { this.rngState = (this.rngState * 1103515245 + 12345) & 0x7fffffff; return this.rngState / 0x7fffffff; }
  private groundY(x: number, z: number): number { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* streamed out */ } return 0; }
  private isWater(x: number, z: number): boolean { try { return this.game.city.isWater(x, z) === true; } catch { return false; } }
  private raining(): boolean {
    const w = (this.game as any).weather as { raining?: boolean; name?: string; cur?: { rain?: number } } | undefined;
    return !!w && (w.raining === true || w.name === 'rain' || w.name === 'storm' || (typeof w.cur?.rain === 'number' && w.cur.rain > 0.3));
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private period(): number { return this.raining() ? 10 : 12; }
  private washActive(): boolean { return this.phase < WASH_LEN; }
  busy(): boolean { return this.siege; }

  private resolveSpot() {
    let waterZ = NaN;
    for (let z = CZ; z <= CZ + 180; z += 2) if (this.isWater(CX, z)) { waterZ = z; break; }
    if (Number.isFinite(waterZ)) {
      this.castleZ = waterZ - 15; this.stallZ = this.castleZ - 12;
      if (this.stallZ < CZ - 40) { this.stallZ = CZ; this.castleZ = CZ + 12; }
    }
    this.stallX = CX; this.castleX = CX;
    this.stallY = this.groundY(this.stallX, this.stallZ);
    this.castleY = this.groundY(this.castleX, this.castleZ);
    this.blip.x = this.stallX; this.blip.z = this.stallZ;
    const H = 8;
    this.wallsArr = [
      { state: 'empty', kind: 'low', pack: 0, packCycle: -1, x: this.castleX, z: this.castleZ - H, horiz: true, dirty: true },
      { state: 'empty', kind: 'low', pack: 0, packCycle: -1, x: this.castleX + H, z: this.castleZ, horiz: false, dirty: true },
      { state: 'empty', kind: 'low', pack: 0, packCycle: -1, x: this.castleX, z: this.castleZ + H, horiz: true, dirty: true },
      { state: 'empty', kind: 'low', pack: 0, packCycle: -1, x: this.castleX - H, z: this.castleZ, horiz: false, dirty: true },
    ];
  }

  private buildStatic() {
    props.add(this.group, 'stall', { x: this.stallX, y: this.stallY, z: this.stallZ, rotY: Math.PI, text: 'SAND SIEGE', color: 0x9a7b58 });
    props.add(this.group, 'lamp', { x: this.stallX + 3.5, y: this.stallY, z: this.stallZ + 3.5, color: 0xffd98a });
    props.add(this.group, 'bench', { x: this.stallX + 5, y: this.stallY, z: this.stallZ - 3, rotY: Math.PI / 2, color: 0x8a6a40 });
    this.staticHandles.push(inst.add('shadow', { x: this.castleX, y: this.castleY + 0.04, z: this.castleZ, scale: 11, color: 0x8a6a40, owner: this.group }));
    this.staticHandles.push(inst.add('ring', { x: this.stallX, y: this.stallY + 0.06, z: this.stallZ, scale: 3, color: 0xffd23f, owner: this.group }));
  }

  private buildCastle() {
    const sand: THREE.BufferGeometry[] = [];
    sandPart(sand, new THREE.BoxGeometry(17, 0.7, 17), 0, 0.35, 0);
    // Walls leaning inwards, with crenels along each top.
    for (const s of [-1, 1]) {
      sandPart(sand, new THREE.BoxGeometry(15, 2.2, 1.2), 0, 1.3, s * 7.6, 0, 0, -s * 0.1);
      sandPart(sand, new THREE.BoxGeometry(1.2, 2.2, 15), s * 7.6, 1.3, 0, 0, 0, s * 0.1);
      for (let i = -2; i <= 2; i++) {
        sandPart(sand, new THREE.BoxGeometry(1, 0.65, 1), i * 3.2, 2.65, s * 8.05);
        sandPart(sand, new THREE.BoxGeometry(1, 0.65, 1), s * 8.05, 2.65, i * 3.2);
      }
    }
    // Corner towers: dripped, rough tips, shell windows.
    for (const [dx, dz] of [[-8, -8], [8, -8], [8, 8], [-8, 8]] as const) {
      sandPart(sand, new THREE.CylinderGeometry(1.0, 1.4, 3.7, 9), dx, 2.1, dz);
      sandPart(sand, new THREE.CylinderGeometry(1.25, 1.1, 0.7, 9), dx, 3.7, dz); // drip skirt
      sandPart(sand, new THREE.ConeGeometry(1.45, 1.5, 9), dx, 4.7, dz);
      sandPart(sand, new THREE.SphereGeometry(0.42, 7, 5), dx + 0.5, 5.3, dz, 0, 0, 0.4); // rough tip blob
      sandPart(sand, new THREE.SphereGeometry(0.36, 7, 5), dx - 0.45, 5.15, dz + 0.4, 0, 0, -0.3);
      sandPart(sand, new THREE.SphereGeometry(0.3, 8, 6), dx, 2.4, dz + 1.32, 0, 0, 0, 0x2b2118); // dark oval window
      sandPart(sand, new THREE.SphereGeometry(0.3, 8, 6), dx + 1.32, 2.4, dz, 0, 0, 0, 0x2b2118);
    }
    // Keep with parapet, spiral ramp and shell windows.
    sandPart(sand, new THREE.CylinderGeometry(2.5, 2.9, 3.3, 12), 0, 1.95, 0);
    sandPart(sand, new THREE.CylinderGeometry(2.85, 2.6, 0.55, 12), 0, 3.85, 0);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      sandPart(sand, new THREE.BoxGeometry(0.8, 0.6, 0.6), Math.cos(a) * 2.8, 4.4, Math.sin(a) * 2.8, 0, -a, 0);
      if (i % 2 === 0) sandPart(sand, new THREE.SphereGeometry(0.28, 8, 6), Math.cos(a) * 2.62, 2.6, Math.sin(a) * 2.62, 0, 0, 0, 0x2b2118);
    }
    for (let i = 0; i < 10; i++) { // spiral ramp round the keep
      const a = -Math.PI / 2 + i * 0.62;
      sandPart(sand, new THREE.BoxGeometry(1.7, 0.35, 1.1), Math.cos(a) * 3.6, 0.55 + i * 0.32, Math.sin(a) * 3.6, 0, -a, 0);
    }
    sandPart(sand, new THREE.CylinderGeometry(0.09, 0.09, 3.4, 6), 0, 5.6, 0);
    // Scattered shells on the sand.
    for (let i = 0; i < 8; i++) {
      const a = i * 2.4, r = 5.5 + (i % 3);
      sandPart(sand, new THREE.SphereGeometry(0.22, 7, 5), Math.cos(a) * r, 0.75, Math.sin(a) * r, 0.3, 0, 0, i % 2 ? 0xf2ece0 : 0xd9705a);
    }
    const geo = mergeGeometries(sand, false);
    sand.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.97 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.position.set(this.castleX, this.castleY, this.castleZ);
      this.group.add(mesh);
    }
    const flagGeo = new THREE.BoxGeometry(1.5, 0.8, 0.06).toNonIndexed();
    this.myGeos.push(flagGeo);
    const flag = new THREE.Mesh(flagGeo, mats.basic({ color: 0xd9705a }));
    flag.matrixAutoUpdate = false; flag.updateMatrix();
    flag.position.set(this.castleX + 0.75, this.castleY + 7.1, this.castleZ);
    this.group.add(flag);
  }

  start() {
    if (this.disposed || this.siege) return;
    this.siege = true; this.heldCount = 0; this.crumbles = 0; this.left = SIEGE_TIME;
    this.phase = 0; this.cycle = 0; this.pushIn = 14; this.tickAcc = 0;
    for (const w of this.wallsArr) { w.state = 'empty'; w.pack = 0; w.packCycle = -1; w.dirty = true; }
    this.walls.visible = true;
    this.game.hud.toast('SAND CASTLE SIEGE', `Hold ${GOAL} walls in ${SIEGE_TIME / 60} min - build low, let the wash pack it`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _p.set(this.stallX, 1, this.stallZ) });
  }

  stop() {
    if (!this.siege) return;
    this.siege = false;
    for (const w of this.wallsArr) { w.state = 'empty'; w.dirty = true; }
    this.walls.visible = false;
    for (const r of this.wallRings) r.setVisible(false);
    for (const r of this.foamRings) r.setVisible(false);
    this.setHud('');
  }

  private buildWall(w: Wall) {
    if (this.washActive()) {
      w.kind = 'low'; w.pack = 1; w.packCycle = this.cycle; // this wash is already packing it
      this.game.hud.toast('LOW AND WET', 'The wash is packing it - one more wash and it holds');
    } else {
      w.kind = 'high'; w.pack = 0;
      this.game.hud.toast('HIGH AND DRY', 'Tall, but dry sand crumbles on the first push - wait for the wash');
    }
    w.state = 'fresh'; w.dirty = true;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _p.set(w.x, this.castleY + 1, w.z) });
  }

  private tick() {
    this.phase++;
    if (this.phase >= this.period()) { this.phase = 0; this.cycle++; }
    // 1 Hz wash packing: one pack per low wall per wash cycle
    if (this.washActive()) {
      for (const w of this.wallsArr) {
        if (w.state === 'fresh' && w.kind === 'low' && w.packCycle !== this.cycle) {
          w.packCycle = this.cycle; w.pack++; w.dirty = true;
          if (w.pack >= 2) this.game.hud.toast('WALL PACKED', 'Hard as stone - now make it survive a push');
        }
      }
    }
    this.pushIn--;
    if (this.pushIn <= 0) {
      this.pushIn = this.raining() ? 8 + Math.floor(this.rnd() * 4) : 11 + Math.floor(this.rnd() * 5);
      const standing = this.wallsArr.filter((w) => w.state === 'fresh');
      if (standing.length) this.pushOn(standing[Math.floor(this.rnd() * standing.length)]);
    }
  }

  private pushOn(w: Wall) {
    if (w.kind === 'low' && w.pack >= 2) {
      w.state = 'held'; w.dirty = true; this.heldCount++;
      this.game.hud.toast('WALL HELD', `Packed wall ${this.heldCount} of ${GOAL} survives the push`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _p.set(w.x, this.castleY + 1, w.z) });
      if (this.heldCount >= GOAL) this.win();
      return;
    }
    this.crumbles++; this.left = Math.max(0, this.left - 10);
    this.game.hud.toast(w.kind === 'high' ? 'DRY WALL PUSH' : 'WALL CRUMBLED', w.kind === 'high' ? 'High dry sand gave way -10 seconds' : 'Not packed enough -10 seconds');
    w.state = 'empty'; w.pack = 0; w.dirty = true;
    this.wallRings[this.wallsArr.indexOf(w)].setColor(0xff4444);
  }

  private win() {
    this.siege = false;
    const bonus = this.crumbles === 0 ? PAY.job : 0;
    this.game.bus.emit('cash', { amount: PAY.gig + bonus, reason: 'sand castle siege' });
    this.game.hud.toast('CASTLE HOLDS', bonus ? `+${PAY.gig + bonus} dollars - not one wall crumbled` : `+${PAY.gig} dollars - all four walls held`);
    this.game.bus.emit('mission', { kind: 'pass', id: 'sand-castle-siege' });
    for (const w of this.wallsArr) w.dirty = true;
    this.setHud('');
  }

  private refreshWalls() {
    let anyVisible = false;
    for (let i = 0; i < GOAL; i++) {
      const w = this.wallsArr[i]; if (!w.dirty) continue; w.dirty = false;
      const ring = this.wallRings[i];
      if (w.state === 'empty') {
        _q.identity(); _p.set(w.x, this.castleY + 0.05, w.z); _s.set(0.01, 0.01, 0.01); _m.compose(_p, _q, _s);
        this.walls.setMatrixAt(i, _m);
        ring.setColor(0xffd23f); ring.set(w.x, this.castleY + 0.08, w.z, 2.6); ring.setVisible(this.siege);
        continue;
      }
      anyVisible = true;
      const h = w.state === 'held' ? 0.55 : w.kind === 'low' ? 0.55 : 1.4;
      const len = 16;
      _q.identity(); _p.set(w.x, this.castleY + h / 2, w.z);
      _s.set(w.horiz ? len : 1.1, h, w.horiz ? 1.1 : len); _m.compose(_p, _q, _s);
      this.walls.setMatrixAt(i, _m);
      const col = w.state === 'held' ? 0x8a9a4a : w.kind === 'low' ? (w.pack >= 2 ? 0x9a7f4a : 0xc9a86a) : 0xe0c88a;
      this.walls.setColorAt(i, _c.set(col));
      ring.setColor(w.state === 'held' ? 0x7ee06a : 0xffd23f);
      ring.set(w.x, this.castleY + 0.08, w.z, w.state === 'held' ? 3.2 : 2.6);
      ring.setVisible(true);
    }
    if (anyVisible || this.siege) { this.walls.instanceMatrix.needsUpdate = true; if (this.walls.instanceColor) this.walls.instanceColor.needsUpdate = true; }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    this.elapsed += dt;
    const playerOk = !!this.game.player && !this.game.dead && !this.game.player.vehicle;
    if (this.siege) {
      this.left -= dt;
      if (this.left <= 0) { this.game.hud.toast('TIME UP', `Only ${this.heldCount} of ${GOAL} walls held`); this.game.bus.emit('mission', { kind: 'fail', id: 'sand-castle-siege' }); this.stop(); return; }
      this.tickAcc += dt;
      if (this.tickAcc >= 1) { this.tickAcc = 0; this.tick(); }
      this.refreshWalls();
      // wash foam: rings breathe while the wash is in, fade between washes
      for (let i = 0; i < GOAL; i++) {
        const w = this.wallsArr[i];
        const show = this.washActive() && w.state !== 'empty';
        this.foamRings[i].setVisible(show);
        if (show) this.foamRings[i].set(w.x, this.castleY + 0.06, w.z, 3 + Math.sin(this.elapsed * 3 + i) * 0.6);
      }
      const washTxt = this.washActive() ? 'WASH IN - build low now' : `wash in ${this.period() - 1 - this.phase}s - dry`;
      this.setHud(`SIEGE walls held ${this.heldCount}/${GOAL} - ${washTxt} - ${Math.ceil(this.left)}s`);
      if (playerOk) {
        let best: Wall | null = null, bd = 36;
        for (const w of this.wallsArr) if (w.state === 'empty') {
          const d = (this.game.player.position.x - w.x) ** 2 + (this.game.player.position.z - w.z) ** 2;
          if (d < bd) { bd = d; best = w; }
        }
        if (best) (this.game as any).interact?.offer({
          id: 'sand-castle-wall', x: best.x, y: this.castleY + 1, z: best.z, r: 6, priority: 4,
          label: this.washActive() ? 'Build low wall - the wash packs it' : 'Build high wall (dry - risky)',
          act: () => this.buildWall(best!),
        });
      }
    } else {
      for (const r of this.foamRings) r.setVisible(false);
      if (playerOk && this.open()) {
        const p = this.game.player.position;
        if ((p.x - this.stallX) ** 2 + (p.z - this.stallZ) ** 2 < 49) {
          (this.game as any).interact?.offer({
            id: 'sand-castle-start', x: this.stallX, y: this.stallY + 1, z: this.stallZ, r: 7, priority: 3,
            label: `Start the siege - hold 4 walls, pays ${PAY.gig} dollars`, act: () => this.start(),
          });
          this.setHud(`SIEGE - build low, let the wash pack it, hold ${GOAL} walls`);
        } else this.setHud('');
      } else this.setHud('');
    }
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return {
      active: this.siege, visible: this.group.visible, held: this.heldCount, crumbles: this.crumbles,
      wash: this.washActive(), phase: this.phase, open: this.open(), timeLeft: Math.max(0, Math.ceil(this.left)),
      stall: [Math.round(this.stallX), Math.round(this.stallZ)], castle: [Math.round(this.castleX), Math.round(this.castleZ)],
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.setHud('');
    this.walls?.dispose();
    for (const r of this.wallRings) r.remove();
    this.wallRings.length = 0;
    for (const r of this.foamRings) r.remove();
    this.foamRings.length = 0;
    for (const h of this.staticHandles) h.remove();
    this.staticHandles.length = 0;
    while (this.group.children.length) this.group.remove(this.group.children[0]);
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).sandCastleSiege;
  }
}
