import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -1340, CZ = -780;
const NEAR = 300;
const RUN_TIME = 300, NEED = 4, CUT_TIME = 10;
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3();

interface Seg { x: number; z: number; y: number; lit: boolean; cut: boolean; gapX: number }

export class NightFerryFence implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private segs: Seg[] = [];
  private fenceZ = CZ - 8;
  private waterZ = CZ + 30;
  private stallX = CX - 12;
  private stallZ = CZ - 10;
  private stallY = 4.6;
  private rails!: InstBatch;
  private posts!: InstBatch;
  private orbs!: InstBatch;
  private gapRings!: InstBatch;
  private boat = new THREE.Group();
  private boatX = CX - 40;
  private boatDir = 1;
  private boatY = 0;
  private boatGeos: THREE.BufferGeometry[] = [];
  private running = false;
  private runT = 0;
  private cuts = 0;
  private cutting: { seg: number; t: number } | null = null;
  private patrolAcc = 0;
  private spotCd = 0;
  private wasNearBoat = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private orbPulse = -1;

  constructor(private game: Game) {
    (game as any).nightFerryFence = this;
    this.group.name = 'night-ferry-fence';
    game.gfx.scene.add(this.group);
    this.findShore();
    this.buildFence();
    this.buildBoat();
    this.buildStall();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud optional */ }
  }

  private ground(x: number, z: number): number {
    try { return this.game.city.heightAt(x, z); } catch { return 4.6; }
  }
  private isWater(x: number, z: number): boolean {
    try { return this.game.city.isWater(x, z); } catch { return false; }
  }
  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 20 || h < 2;
  }
  private raining(): boolean {
    try {
      const w = (this.game as any).weather;
      return w?.raining === true || (typeof w?.cur?.rain === 'number' && w.cur.rain > 0.3);
    } catch { return false; }
  }
  private addHeat(h: number) {
    try { this.game.wanted?.addHeat(h); } catch { /* wanted optional */ }
  }

  private findShore() {
    for (let z = CZ - 10; z <= CZ + 60; z += 4) {
      if (this.isWater(CX, z)) { this.waterZ = z; break; }
    }
    this.fenceZ = this.waterZ - 8;
    if (this.isWater(CX, this.fenceZ)) this.fenceZ = this.waterZ - 14;
    this.stallZ = this.waterZ - 12;
    if (this.isWater(this.stallX, this.stallZ)) this.stallZ = this.fenceZ - 8;
    this.stallY = this.ground(this.stallX, this.stallZ);
  }

  private buildFence() {
    const startX = CX - 36.6;
    for (let i = 0; i < 8; i++) {
      const x = startX + i * 10.2;
      this.segs.push({ x, z: this.fenceZ, y: this.ground(x, this.fenceZ), lit: i % 2 === 0, cut: false, gapX: x + 5.1 });
    }
    this.rails = inst.batch('box', 16, { owner: this.group, color: 0xffffff });
    this.posts = inst.batch('pole', 17, { owner: this.group, color: 0x3a3f46 });
    this.orbs = inst.batch('orb', 4, { owner: this.group, color: 0xffd98a });
    this.gapRings = inst.batch('ring', 4, { owner: this.group, color: 0x35e0ff });
    let oi = 0, ri = 0;
    for (let i = 0; i < 8; i++) {
      const s = this.segs[i];
      _p.set(s.x, s.y + 2.2, s.z); _s.set(9, 0.12, 0.12); _m.compose(_p, _q, _s);
      this.rails.setMatrixAt(i * 2, _m); this.rails.setColorAt(i * 2, new THREE.Color(s.lit ? 0xffd98a : 0x4a5560));
      _p.set(s.x, s.y + 1.1, s.z); _s.set(9, 0.1, 0.1); _m.compose(_p, _q, _s);
      this.rails.setMatrixAt(i * 2 + 1, _m); this.rails.setColorAt(i * 2 + 1, new THREE.Color(s.lit ? 0xffe9b0 : 0x4a5560));
      if (s.lit) { _p.set(s.x, s.y + 2.75, s.z); _s.set(0.5, 0.5, 0.5); _m.compose(_p, _q, _s); this.orbs.setMatrixAt(oi++, _m); }
      else { _p.set(s.gapX, this.ground(s.gapX, s.z) + 0.07, s.z); _s.set(1.6, 1, 1.6); _m.compose(_p, _q, _s); this.gapRings.setMatrixAt(ri++, _m); }
    }
    for (let i = 0; i < 17; i++) {
      const x = startX - 4.5 + i * 10.2;
      _p.set(x, this.ground(x, this.fenceZ) + 1.2, this.fenceZ); _s.set(0.14, 2.4, 0.14); _m.compose(_p, _q, _s);
      this.posts.setMatrixAt(i, _m);
    }
  }

  private buildBoat() {
    const parts: THREE.BufferGeometry[] = [];
    const hull = new THREE.BoxGeometry(7, 1, 2.4).toNonIndexed(); hull.translate(0, 0.5, 0); parts.push(hull);
    const bow = new THREE.ConeGeometry(1.2, 2.2, 4).toNonIndexed(); bow.rotateZ(-Math.PI / 2); bow.rotateY(Math.PI / 4); bow.translate(4.4, 0.5, 0); parts.push(bow);
    const cabin = new THREE.BoxGeometry(2.4, 1.4, 2).toNonIndexed(); cabin.translate(-0.8, 1.7, 0); parts.push(cabin);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.boatGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x8a2a24, roughness: 0.6, metalness: 0.3 }));
      mesh.castShadow = false;
      this.boat.add(mesh);
      const lampGeo = new THREE.SphereGeometry(0.28, 8, 6);
      this.boatGeos.push(lampGeo);
      const lamp = new THREE.Mesh(lampGeo, mats.basic({ color: 0xffd98a }));
      lamp.position.set(-0.8, 2.7, 0); this.boat.add(lamp);
    }
    this.boat.name = 'ferry-patrol-boat';
    this.group.add(this.boat);
  }

  private buildStall() {
    const y = this.stallY;
    props.add(this.group, 'stall', { x: this.stallX, y, z: this.stallZ, text: 'FERRY FENCE', color: 0xffc837 });
    props.add(this.group, 'lamp', { x: this.stallX + 3.2, y, z: this.stallZ + 2.5 });
    props.add(this.group, 'neon', { x: this.stallX + 1, y: y + 4.2, z: this.stallZ - 3.4, text: 'FENCE', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: this.stallX - 4.5, y, z: this.stallZ + 2.2, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: this.stallX + 5.4, y, z: this.stallZ - 1.6, rotY: -0.2 });
  }

  busy(): boolean { return this.running; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.running || !this.open()) return;
    this.running = true; this.runT = RUN_TIME; this.cuts = 0; this.cutting = null; this.spotCd = 0;
    for (const s of this.segs) s.cut = false;
    for (let i = 0; i < 16; i++) this.rails.handles[i].setVisible(true);
    try { this.game.bus.emit('mission', { kind: 'start', id: 'night-ferry-fence', text: 'Cut 4 fence gaps before the patrol notices' }); } catch { /* bus optional */ }
    this.game.hud.toast('FERRY FENCE', `Cut ${NEED} gaps - lit fence is safe, gaps hide you`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.stallX, 1, this.stallZ) }); } catch { /* audio optional */ }
  }

  stop(win: boolean) {
    if (!this.running && !this.cutting) return;
    this.running = false; this.cutting = null;
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'ferry fence cut' });
      this.game.hud.toast('FENCE CUT', `+${PAY.heist} dollars`);
      try { this.game.bus.emit('mission', { kind: 'pass', id: 'night-ferry-fence' }); } catch { /* optional */ }
    } else {
      try { this.game.bus.emit('mission', { kind: 'fail', id: 'night-ferry-fence' }); } catch { /* optional */ }
    }
    this.setHud('');
  }

  private nearestSeg(): number {
    const p = this.game.player.position;
    let best = -1, bd = 25;
    for (let i = 0; i < this.segs.length; i++) {
      const s = this.segs[i]; if (s.cut) continue;
      const d = (p.x - s.x) ** 2 + (p.z - s.z) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  private beginCut(i: number) {
    if (!this.running || this.cutting || this.segs[i].cut) return;
    this.cutting = { seg: i, t: CUT_TIME };
    const s = this.segs[i];
    this.game.hud.toast(s.lit ? 'CUTTING LIT FENCE' : 'CUTTING GAP FENCE', s.lit ? 'Safe - keep moving' : 'Trip wire: this will add heat');
  }

  private finishCut() {
    const c = this.cutting; if (!c) return;
    this.cutting = null;
    const s = this.segs[c.seg];
    s.cut = true;
    this.rails.handles[c.seg * 2].setVisible(false);
    this.rails.handles[c.seg * 2 + 1].setVisible(false);
    this.cuts++;
    const p = this.game.player.position;
    const boatNear = Math.hypot(p.x - this.boatX, p.z - (this.waterZ + 6)) < 14;
    if (!s.lit) { this.addHeat(10); this.game.hud.toast('TRIP WIRE', '+10 heat - the gap was watched'); }
    else if (boatNear) { this.addHeat(10); this.game.hud.toast('PATROL SAW YOU', '+10 heat'); }
    else this.game.hud.toast('GAP CUT', `${this.cuts} of ${NEED} - clean`);
    if (this.cuts >= NEED) this.stop(true);
  }

  private patrolCheck() {
    const p = this.game.player.position;
    const dBoat = Math.hypot(p.x - this.boatX, p.z - (this.waterZ + 6));
    if (this.spotCd > 0) this.spotCd -= 1;
    if (dBoat < 12) {
      const inGap = this.segs.some((s) => !s.lit && Math.abs(p.x - s.gapX) < 3.5 && Math.abs(p.z - s.z) < 4);
      if (inGap) {
        if (!this.wasNearBoat) this.game.hud.toast('HIDDEN IN THE GAP', 'The patrol passes without seeing you');
      } else if (this.spotCd <= 0) {
        this.spotCd = 15; this.addHeat(10);
        this.game.hud.toast('SPOTTED ON THE LIT FENCE', '+10 heat - hide in a gap next time');
      }
    }
    this.wasNearBoat = dBoat < 16;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const open = this.open();
    const bz = this.waterZ + 6;
    try { this.boatY = this.game.city.waterLevel(this.boatX, bz) ?? this.boatY; } catch { /* keep last */ }
    const speed = 4 * (this.raining() ? 0.7 : 1);
    this.boatX += this.boatDir * speed * dt;
    if (this.boatX > CX + 45) { this.boatX = CX + 45; this.boatDir = -1; }
    if (this.boatX < CX - 45) { this.boatX = CX - 45; this.boatDir = 1; }
    this.boat.position.set(this.boatX, this.boatY + 0.15 + Math.sin(this.game.time * 1.4) * 0.08, bz);
    this.boat.rotation.y = this.boatDir > 0 ? 0 : Math.PI;
    if (open) this.game.frameBlips.push(this.blip);

    // lit orbs pulse, quantized so colours only change when the phase bucket moves
    const phase = Math.floor(this.game.time * 3) % 2;
    if (phase !== this.orbPulse) {
      this.orbPulse = phase;
      const c = phase ? 0xffe9b0 : 0xffc837;
      for (let i = 0; i < 4; i++) this.orbs.setColorAt(i, new THREE.Color(c));
    }

    const p = this.game.player.position;
    const dead = !!(this.game as any).dead;
    if (!this.running) {
      if (open && !dead && (p.x - this.stallX) ** 2 + (p.z - this.stallZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'night-ferry-fence-start', x: this.stallX, y: 1, z: this.stallZ, r: 6, priority: 3, vehicleOk: true,
          label: `Cut the ferry fence - ${NEED} gaps pay ${PAY.heist} dollars`,
          act: () => this.start(),
        });
        this.setHud('FERRY FENCE 20:00-02:00 - cut on the lit fence, hide in the gap');
      } else this.setHud('');
      return;
    }

    this.runT -= dt;
    if (this.runT <= 0) { this.stop(false); return; }
    if (this.cutting) {
      const s = this.segs[this.cutting.seg];
      if ((p.x - s.x) ** 2 + (p.z - s.z) ** 2 > 36) { this.cutting = null; this.game.hud.toast('CUT ABANDONED', 'Stay at the fence'); }
      else {
        this.cutting.t -= dt;
        if (this.cutting.t <= 0) this.finishCut();
      }
    }
    if (!this.cutting) {
      const i = this.nearestSeg();
      if (i >= 0 && !dead) {
        const s = this.segs[i];
        (this.game as any).interact?.offer({
          id: 'night-ferry-fence-cut', x: s.x, y: 1, z: s.z, r: 5, priority: 4, vehicleOk: true,
          label: s.lit ? `Cut lit fence - safe (${this.cuts}/${NEED})` : `Cut gap fence - adds heat (${this.cuts}/${NEED})`,
          act: () => this.beginCut(i),
        });
      }
    }
    this.patrolAcc += dt;
    if (this.patrolAcc >= 1) { this.patrolAcc = 0; this.patrolCheck(); }
    const cutLine = this.cutting
      ? `CUTTING ${this.cutting.t.toFixed(0)}s - ${this.cuts}/${NEED} - ${Math.ceil(this.runT)}s left`
      : `${this.cuts}/${NEED} gaps - ${Math.ceil(this.runT)}s left - hide in a gap when the boat nears`;
    this.setHud(cutLine);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, cuts: this.cuts, open: this.open(), boatX: Math.round(this.boatX) };
  }

  dispose() {
    this.disposed = true;
    this.running = false; this.cutting = null;
    this.rails?.dispose(); this.posts?.dispose(); this.orbs?.dispose(); this.gapRings?.dispose();
    for (const g of this.boatGeos) g.dispose();
    this.boatGeos.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).nightFerryFence;
  }
}
