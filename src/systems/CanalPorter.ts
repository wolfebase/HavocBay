/**
 * S582 - Canal Porter: crates between the barges.
 * CanalBoats (src/systems/CanalBoats.ts) moors six pedal boats along the storm
 * canal at z = -287, but there is no (41, 41) basin in src/world/Canal.ts -
 * the canal runs east-west at z = -287, so this falls back to the nearest
 * working bank: the north-bank depot at (41, -266), with six porter barges
 * moored at z = -283 in front of it. Start a 4-minute shift at the depot,
 * hold to load each crate in order (1 s at the berth), then walk to the
 * blipped shore stack before the boat's 45 s timer runs out. Six delivered
 * pays PAY.gig; a missed boat costs one crate. One inst batch holds all
 * six crates; one blip, one HUD line, no work when no shift is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';

const DEPOT_X = 41, DEPOT_Z = -266;      // north-bank depot (canal at z = -287)
const BERTH_Z = -283, RING_Z = -270.5;   // barges in the trough, gangplank rings on the bank
const BERTH_X = [15, 25.4, 35.8, 46.2, 56.6, 67]; // six berths between streets x 0 and x 82
const SHIFT_TIME = 240, CRATE_TIME = 45, TOTAL = 6, LOAD_HOLD = 1;
const NEAR = 320;

export class CanalPorter implements System {
  static anchor = { x: DEPOT_X, z: DEPOT_Z, r: 90 };
  private group = new THREE.Group();
  private crates!: InstBatch;
  private deckCrates: InstHandle[] = [];
  private ring!: ReturnType<typeof inst.add>;
  private depotRing!: ReturnType<typeof inst.add>;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: DEPOT_X, z: DEPOT_Z, color: '#ffd23f', size: 9 };
  private disposed = false;
  private shift = false;
  private stopped = false;
  private shiftT = 0;
  private idx = 0;          // next crate, 0..TOTAL
  private delivered = 0;
  private phase: 'load' | 'carry' = 'load';
  private crateT = 0;
  private visible = false;
  private plankMesh: THREE.Mesh | null = null;
  private _m = new THREE.Matrix4();

  constructor(private game: Game) {
    (game as any).canalPorter = this;
    this.group.name = 'canal-porter';
    game.gfx.scene.add(this.group);
    this.build();
    this.crates = inst.batch(prop('crateUnit'), TOTAL, { owner: this.group, base: new THREE.Matrix4().makeScale(1.3, 1.05, 1.3), color: 0xb0803a });
    this.crates.visible = false;
    this.ring = inst.add('ring', { x: DEPOT_X, y: 0.25, z: DEPOT_Z, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.depotRing = inst.add('ringThin', { x: DEPOT_X, y: 0.22, z: DEPOT_Z, scale: 3.2, color: 0x39e6ff, owner: this.group });
    this.ring.setVisible(false);
    this.depotRing.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  debug() {
    return {
      active: this.shift, visible: this.visible, shift: this.shift,
      delivered: this.delivered, crate: this.idx, phase: this.phase,
      timeLeft: Math.max(0, Math.ceil(this.shift ? this.crateT : 0)),
      shiftLeft: Math.max(0, Math.ceil(this.shiftT)),
    };
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const planks: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, yaw: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (yaw) g.rotateY(yaw);
      g.translate(x, y, z);
      const c = new THREE.Color(hex), n = g.attributes.position.count;
      const a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      parts.push(g.toNonIndexed());
    };
    const plankBox = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d);
      g.translate(x, y, z);
      const c = new THREE.Color(hex), n = g.attributes.position.count;
      const a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      planks.push(g.toNonIndexed());
    };
    // Six porter barges moored in the trough, cabins facing the bank.
    const hulls = [0x7a5240, 0x4a6a7a, 0x6a7a52, 0x7a6a4a, 0x6a4a6a, 0x4a6e60];
    for (let i = 0; i < TOTAL; i++) {
      const x = BERTH_X[i];
      box(9.2, 1.1, 3.6, x, 0.35, BERTH_Z, 0, hulls[i]);            // hull
      box(9.6, 0.25, 4.0, x, 1.0, BERTH_Z, 0, 0x3a3c40);          // gunwale
      box(3.4, 1.5, 2.4, x + 2.9, 1.75, BERTH_Z, 0, 0xd8c8a8);     // cabin
      box(3.6, 0.15, 2.6, x + 2.9, 2.55, BERTH_Z, 0, 0x8a3a34);    // cabin roof
      box(2.2, 0.9, 0.2, x + 2.9, 1.8, BERTH_Z + 1.25, 0, 0x9adfff); // window
      // deck crate stack: two real prop('crate') side by side, foot at y 1.0 (old box centred at 1.35)
      this.deckCrates.push(
        inst.add(prop('crate'), { x: x - 3.6, y: 1.0, z: BERTH_Z - 0.75, sx: 1.4, sy: 0.7, sz: 1.4, owner: this.group }),
        inst.add(prop('crate'), { x: x - 3.6, y: 1.0, z: BERTH_Z + 0.75, sx: 1.4, sy: 0.7, sz: 1.4, owner: this.group }),
      );
      box(0.35, 1.1, 0.35, x - 4.5, 0.55, BERTH_Z + 1.5, 0, 0x3a3c40); // mooring post
      box(0.35, 1.1, 0.35, x + 4.5, 0.55, BERTH_Z + 1.5, 0, 0x3a3c40);
      plankBox(0.7, 0.12, 12.5, x, 0.35, (RING_Z + BERTH_Z) / 2, 0x7a5a34); // gangplank (run only)
      plankBox(0.7, 0.12, 12.5, x + 2.4, 0.35, (RING_Z + BERTH_Z) / 2, 0x7a5a34);
    }
    // Depot: platform, sign board (half width, cream / dark blue), shore stack pallets, lamp posts.
    box(14, 0.3, 6, DEPOT_X, 0.15, DEPOT_Z, 0, 0x8a8378);
    box(0.3, 3.0, 0.3, DEPOT_X - 1.8, 1.5, DEPOT_Z - 2.2, 0, 0x5a4630);
    box(0.3, 3.0, 0.3, DEPOT_X + 1.8, 1.5, DEPOT_Z - 2.2, 0, 0x5a4630);
    box(4.3, 1.5, 0.18, DEPOT_X, 3.1, DEPOT_Z - 2.2, 0, 0xe8dcc0);
    box(4.3, 0.3, 0.22, DEPOT_X, 3.85, DEPOT_Z - 2.2, 0, 0x24406e);
    box(4.3, 0.3, 0.22, DEPOT_X, 2.35, DEPOT_Z - 2.2, 0, 0x24406e);
    for (let i = 0; i < TOTAL; i++) box(1.6, 0.18, 1.6, this.stackX(i), 0.39, this.stackZ(i), 0, 0x6a5a40);
    for (const s of [-6, 6]) {
      box(0.25, 3.6, 0.25, DEPOT_X + s, 1.8, DEPOT_Z + 2.4, 0, 0x39424a);
      box(0.6, 0.3, 0.6, DEPOT_X + s, 3.7, DEPOT_Z + 2.4, 0, 0xffe9a0);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.name = 'canal-porter-kit'; mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    const plankGeo = mergeGeometries(planks, false);
    planks.forEach((g) => g.dispose());
    if (plankGeo) {
      this.plankMesh = new THREE.Mesh(plankGeo, mats.std({ vertexColors: true, roughness: 0.85 }));
      this.plankMesh.name = 'canal-porter-planks'; this.plankMesh.castShadow = false; this.plankMesh.visible = false;
      this.group.add(this.plankMesh);
    }
  }

  private stackX(i: number) { return DEPOT_X - 2.6 + (i % 3) * 2.6; }
  private stackZ(i: number) { return DEPOT_Z + 1.1 + Math.floor(i / 3) * 1.9; }

  private startShift() {
    this.stopped = false;
    this.shift = true; this.shiftT = SHIFT_TIME; this.idx = 0; this.delivered = 0;
    if (this.plankMesh) this.plankMesh.visible = true;
    this.spawnCrate();
    this.game.bus.emit('mission', { kind: 'start', id: 'canal-porter', text: 'Port 6 crates boat to shore' });
    this.game.hud.toast('PORTER SHIFT', `6 crates · ${Math.round(SHIFT_TIME / 60)} minutes · ${PAY.gig} dollars if all 6 land`, 4);
  }

  private spawnCrate() {
    this.phase = 'load'; this.crateT = CRATE_TIME;
    if (this.idx >= TOTAL) { this.endShift(true); return; }
    this.placeCrate(this.idx, BERTH_X[this.idx], 1.35, BERTH_Z);
    this.crates.visible = true;
  }

  private placeCrate(i: number, x: number, y: number, z: number) {
    this._m.makeTranslation(x, y, z);
    this.crates.setMatrixAt(i, this._m);
    this.crates.setColorAt(i, new THREE.Color(0xb0803a));
  }

  private loadDone() {
    // Crate is on the shore stack at the marked spot; walk there to deliver it.
    this.phase = 'carry';
    this.placeCrate(this.idx, this.stackX(this.idx), 0.95, this.stackZ(this.idx));
    this.game.hud.toast('LOADED', 'Carry it to the blipped shore stack', 2);
  }

  private deliver() {
    this.delivered++;
    this.placeCrate(this.idx, this.stackX(this.idx), 0.95, this.stackZ(this.idx));
    this.crates.setColorAt(this.idx, new THREE.Color(0x3cdc5a));
    this.game.hud.toast('DELIVERED', `${this.delivered} / ${TOTAL} crates on the shore stack`, 2);
    this.idx++;
    if (this.idx >= TOTAL) this.endShift(true);
    else this.spawnCrate();
  }

  private miss() {
    this._m.makeScale(0.001, 0.001, 0.001);
    this.crates.setMatrixAt(this.idx, this._m);
    this.game.hud.toast('BOAT LEFT', `Crate ${this.idx + 1} went with the barge - one crate lost`, 3);
    this.idx++;
    if (this.idx >= TOTAL) this.endShift(false);
    else this.spawnCrate();
  }

  private endShift(allAttempted: boolean) {
    const was = this.shift;
    this.shift = false;
    this.crates.visible = false;
    if (this.plankMesh) this.plankMesh.visible = false;
    this.depotRing.setVisible(false);
    this.ring.setVisible(false);
    this.setHud('');
    if (!was) return;
    if (this.delivered >= TOTAL) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'canal porter shift' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'canal-porter' });
      this.game.hud.toast('SHIFT COMPLETE', `All 6 delivered - +${PAY.gig} dollars`, 5);
    } else if (this.delivered > 0) {
      const pay = this.delivered * 30;
      this.game.bus.emit('cash', { amount: pay, reason: 'canal porter partial shift' });
      this.game.bus.emit('mission', { kind: 'fail', id: 'canal-porter' });
      this.game.hud.toast('SHIFT OVER', `${this.delivered} / ${TOTAL} delivered - +${pay} dollars`, 4);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'canal-porter' });
      this.game.hud.toast('SHIFT OVER', 'No crates landed - the barges left empty-handed', 4);
    }
    void allAttempted;
  }

  stop() {
    if (!this.shift) return;
    this.stopped = true;
    this.shift = false;
    this.idx = 0; this.delivered = 0; this.phase = 'load'; this.crateT = 0; this.shiftT = 0;
    this.crates.visible = false;
    if (this.plankMesh) this.plankMesh.visible = false;
    this.depotRing.setVisible(false);
    this.ring.setVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'canal-porter' });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.shift; }

  update(dt: number) {
    if (this.disposed) return;
    const g = this.game, p = g.player;
    const cam = g.gfx.camera.position;
    const near = (cam.x - DEPOT_X) ** 2 + (cam.z - DEPOT_Z) ** 2 < NEAR * NEAR;
    this.visible = near || this.shift;
    this.group.visible = this.visible;
    if (!near && !this.shift) { this.setHud(''); return; }

    if (!this.shift) {
      this.depotRing.setVisible(false);
      this.ring.setVisible(false);
      if (!p.vehicle && !g.dead && Math.hypot(p.position.x - DEPOT_X, p.position.z - DEPOT_Z) < 4.5) {
        (g as any).interact?.offer({
          id: 'canal-porter-start', x: DEPOT_X, y: 1, z: DEPOT_Z, r: 4.5, priority: 4,
          label: `Start porter shift - 6 crates · ${PAY.gig} dollars`,
          act: () => this.startShift(),
        });
      }
      this.setHud(this.stopped ? '' : 'CANAL PORTER - depot at the canal bank');
      return;
    }

    this.depotRing.setVisible(false);
    this.shiftT -= dt;
    this.crateT -= dt;
    if (this.shiftT <= 0) { this.endShift(false); return; }
    if (this.crateT <= 0) { this.miss(); return; }

    const targetX = this.phase === 'load' ? BERTH_X[this.idx] : this.stackX(this.idx);
    const targetZ = this.phase === 'load' ? RING_Z : this.stackZ(this.idx);
    const pulse = 2.1 + Math.sin(g.time * 5) * 0.25;
    this.ring.set(targetX, this.phase === 'load' ? 0.35 : 0.3, targetZ, pulse);
    this.ring.setColor(this.crateT < 10 ? 0xff5544 : 0xffd23f);
    this.ring.setVisible(true);
    this.blip.x = targetX; this.blip.z = targetZ;
    this.blip.color = this.crateT < 10 ? '#ff5544' : '#ffd23f';
    g.frameBlips.push(this.blip);

    if (this.phase === 'load') {
      if (!p.vehicle && !g.dead) {
        (g as any).interact?.offer({
          id: 'canal-porter-load', x: targetX, y: 1, z: targetZ, r: 4.5, priority: 4, hold: LOAD_HOLD,
          label: `Hold to load crate ${this.idx + 1} / ${TOTAL}`,
          act: () => this.loadDone(),
        });
      }
      this.setHud(`CRATE ${this.idx + 1}/${TOTAL} · LOAD THE BARGE - ${Math.ceil(this.crateT)}s before it leaves · shift ${Math.ceil(this.shiftT)}s`);
    } else {
      if (Math.hypot(p.position.x - targetX, p.position.z - targetZ) < 2.6) this.deliver();
      else this.setHud(`CRATE ${this.idx + 1}/${TOTAL} · DELIVER TO THE SHORE STACK - ${Math.ceil(this.crateT)}s · delivered ${this.delivered}`);
    }
  }

  dispose() {
    this.disposed = true;
    this.shift = false;
    this.crates?.dispose();
    for (const h of this.deckCrates) h.remove();
    this.deckCrates.length = 0;
    this.ring?.remove();
    this.depotRing?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).canalPorter;
  }
}
