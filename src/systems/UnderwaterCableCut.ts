/**
 * S1247 - Underwater Cable Cut: 22:00-04:00 at the seabed cable landing
 * off the west side of Puerto Fortuna (cable climbing from 8 m to 2 m of water). An interact.offer starts a 4-minute cut: sever 4 blipped
 * cable nodes in order, holding 2 s at each (PAY.petty each, +25% while
 * wanted). A current surge every 25 s lifts the cable - cutting mid-surge
 * costs 10 s - and a diver guard patrols the cable: caught within 3 m
 * costs 10 s and 50 heat. Finishing pays PAY.heist and cuts Isla Fortuna
 * off the grid. On foot or aboard the submersible (game.submersible?.diving
 * drives player.position either way); falls back to on-foot play when the
 * sub is streamed out.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';
import { SEA, terrainHeight } from '../world/Layout';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -662, CZ = 1702; // sea west of the cove, a swim from the west jetty; depths: tools/qa/boat-routes.mjs
const PAD_X = -662, PAD_Z = 1746; // dry quay pad south of the cable run (ground from city.heightAt), ~73 m along the water from (-590, 1712)
const floorAt = (z: number, x = CX) => terrainHeight(x, z);
const NODES = 4;
const SESSION_S = 240;
const HOLD_S = 2;
const SURGE_EVERY = 25;
const SURGE_LEN = 8;
const GUARD_RANGE = 3;
const MAX_CAM = 350;
const NODE_Z = [1672, 1692, 1712, 1732];
const NODE_COL = 0xff9a3d;

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return paint(g, hex);
}
function cylY(x: number, y: number, z: number, r: number, h: number, hex: number, seg = 8): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r, r, h, seg);
  g.translate(x, y, z);
  return paint(g, hex);
}
function cableSeg(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, r: number, hex: number): THREE.BufferGeometry {
  const len = Math.hypot(x1 - x0, y1 - y0, z1 - z0);
  const g = new THREE.CylinderGeometry(r, r, len, 8);
  const mid = new THREE.Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  const dir = new THREE.Vector3(x1 - x0, y1 - y0, z1 - z0).normalize();
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  g.applyQuaternion(q);
  g.translate(mid.x, mid.y, mid.z);
  return paint(g, hex);
}

export class UnderwaterCableCut implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group(); // rest front only: CABLE sign + one 3 m ring on the dry quay pad
  private run = new THREE.Group(); // cable kit, node boxes and diver guard: visible only while a cut is live
  private padRing: InstHandle | null = null;
  private disposed = false;
  private active = false;
  private idx = 0;
  private left = 0;
  private surgeLeft = 0;
  private surgeIn = SURGE_EVERY;
  private hzAcc = 0;
  private guardCd = 0;
  private elapsed = 0;
  private nodeMeshes: THREE.Mesh[] = [];
  private nodeMats: THREE.MeshStandardMaterial[] = [];
  private nodeRings: InstHandle[] = [];
  private cutFlags = new Uint8Array(NODES);
  private guard: CharacterModel | null = null;
  private guardX = CX - 6; private guardZ = NODE_Z[0];
  private guardDir = 1;
  private blip: Blip = { x: CX, z: CZ, color: '#ff9a3d', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private tmp = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).underwaterCableCut = this;
    this.group.name = 'underwater-cable-cut';
    this.run.name = 'underwater-cable-cut-run';
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.run);
    this.run.visible = false;
    this.buildRest();
    this.buildKit();
    for (let i = 0; i < NODES; i++) {
      const mat = mats.unique({ color: 0x2a3a44, roughness: 0.5, metalness: 0.6, emissive: NODE_COL, emissiveIntensity: 1.4 });
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.1, 1.6), mat);
      mesh.position.set(CX, floorAt(NODE_Z[i]) + 0.5, NODE_Z[i]);
      mesh.castShadow = false;
      this.run.add(mesh);
      this.nodeMeshes.push(mesh); this.nodeMats.push(mat);
      const ring = inst.add('ring', { x: CX, y: SEA + 0.15, z: NODE_Z[i], scale: 3.4, color: NODE_COL, owner: this.run });
      ring.setVisible(false);
      this.nodeRings.push(ring);
    }
    this.buildGuard();
    try {
      const host = game.hud?.region('bc');
      if (host) {
        const d = document.createElement('div');
        d.style.cssText = 'padding:4px 12px;font:700 16px Rajdhani,sans-serif;color:#ffe2b0;background:rgba(30,18,2,.72);border:1px solid rgba(255,154,61,.55);border-radius:8px;display:none;pointer-events:none;text-align:center;letter-spacing:.04em;';
        host.appendChild(d); this.hud = d;
      }
    } catch { /* HUD optional */ }
    try {
      const phone: any = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'cablecut', name: 'CABLE CUT', glyph: 'C', bg: '#3a2206',
        rows: () => [
          { t: 'Underwater Cable Cut', s: this.active ? `Node ${this.idx + 1}/${NODES} - ${Math.ceil(this.left)}s` : (this.isOpen() ? 'Open 22:00-04:00 - seabed west of Puerto Fortuna' : 'Closed - opens 22:00'), c: '#ff9a3d' },
          { t: 'Start a cut', s: `${NODES} nodes - ${SESSION_S / 60} min - finish pays ${PAY.heist} dollars`, act: () => this.startCut() },
        ],
      });
    } catch { /* phone optional */ }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endCut(false, 'You went down mid-cut'); });
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 22 || h < 4; }
  private subDiving(): boolean { try { return (this.game as any).submersible?.diving === true; } catch { return false; } }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.2;
  }

  private buildRest() {
    // At rest only: one CABLE sign and one ring of at most 3 m on the dry quay pad.
    props.add(this.group, 'sign', { x: PAD_X, y: this.ground(PAD_X, PAD_Z), z: PAD_Z, text: 'CABLE', color: 0xff9a3d });
    this.padRing = inst.add('ring', { x: PAD_X, y: this.ground(PAD_X, PAD_Z) + 0.1, z: PAD_Z, scale: 1.5, color: 0xff9a3d, owner: this.group }); // 3 m ring
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    // Sand trench + seabed rocks along the cable run.
    for (let i = 0; i < 14; i++) {
      const z = NODE_Z[0] - 8 + i * 5.8, x = CX + ((i % 3) - 1) * 6.5;
      parts.push(box(x, floorAt(z, x) + 0.2, z, 1.4 + (i % 3) * 0.5, 0.7, 1.2 + (i % 2) * 0.4, 0x55504a, i * 0.4));
    }
    // The buried cable itself: landing -> node 0 -> ... -> node 3 -> outfall.
    const pts: [number, number, number][] = []; // follows the sea floor, from deep water up to the island
    for (let z = NODE_Z[0] - 32; z <= NODE_Z[NODES - 1] + 8; z += 5) pts.push([CX, floorAt(z) + 0.25, z]);
    for (let i = 0; i < pts.length - 1; i++) parts.push(cableSeg(pts[i][0], pts[i][1], pts[i][2], pts[i + 1][0], pts[i + 1][1], pts[i + 1][2], 0.32, 0x22262b));
    // Surface buoys marking each node and the landing gantry kit.
    for (let i = 0; i < NODES; i++) {
      parts.push(cylY(CX + 2.4, SEA + 0.25, NODE_Z[i], 0.5, 1.0, 0xff9a3d));
      parts.push(cylY(CX + 2.4, SEA + 0.9, NODE_Z[i], 0.28, 0.3, 0xffd23f));
    }
    parts.push(box(CX - 7, SEA + 0.2, CZ, 8, 1.2, 2.2, 0x51606c));
    parts.push(box(CX - 7, SEA + 0.95, CZ, 8, 0.2, 0.4, 0xffd23f));
    for (const sx of [-7.4, -0.6]) for (const sz of [-1, 1]) parts.push(cylY(CX + sx - 3, SEA + 1.2, CZ + sz * 0.9, 0.12, 1.2, 0x8a97a5));
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.run.add(mesh);
  }

  private buildGuard() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('police', false, () => 0.41));
      m.object.position.set(this.guardX, SEA - 1.05, this.guardZ);
      m.object.rotation.y = Math.PI;
      m.object.visible = false;
      m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
      this.run.add(m.object);
      this.guard = m;
    } catch { /* ped optional - cut still works */ }
  }

  private startCut() {
    if (this.active || this.disposed || !this.isOpen()) return;
    if (this.game.dead || this.game.player.vehicle) return;
    this.active = true; this.idx = 0; this.left = SESSION_S;
    this.run.visible = true; // cable gear and nodes appear only while a cut is live
    this.surgeIn = SURGE_EVERY; this.surgeLeft = 0; this.guardCd = 0;
    this.cutFlags.fill(0);
    for (let i = 0; i < NODES; i++) {
      this.nodeMats[i].emissive.set(NODE_COL); this.nodeMats[i].emissiveIntensity = 1.4;
      this.nodeRings[i].setColor(NODE_COL); this.nodeRings[i].setVisible(true);
    }
    if (this.guard) this.guard.object.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'underwater-cable-cut', text: `Sever ${NODES} seabed cable nodes in order` });
    this.game.bus.emit('toast', { big: 'CABLE CUT LIVE', small: `Sever node 1 of ${NODES} - ${SESSION_S / 60} minutes on the clock` });
    try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.tmp.set(CX, 1, CZ) }); } catch { /* no audio */ }
  }

  private cutNode() {
    if (!this.active || this.idx >= NODES) return;
    const i = this.idx;
    this.cutFlags[i] = 1;
    this.nodeMats[i].emissive.set(0x3cdc5a); this.nodeMats[i].emissiveIntensity = 0.6;
    this.nodeRings[i].setColor(0x3cdc5a);
    const hot = this.game.wanted.level > 0;
    const pay = hot ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `cable node ${i + 1} severed${hot ? ' (wanted bonus)' : ''}` });
    if (this.surgeLeft > 0) {
      this.left -= 10;
      this.game.bus.emit('toast', { big: `NODE ${i + 1} SEVERED - SURGE!`, small: `+${pay} dollars - mid-surge cut cost 10 s` });
    } else {
      this.game.bus.emit('toast', { big: `NODE ${i + 1}/${NODES} SEVERED`, small: `+${pay} dollars${hot ? ' (wanted +25%)' : ''} - next node blipped` });
    }
    this.idx++;
    this.game.shake = Math.max(this.game.shake ?? 0, 0.006);
    try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: this.tmp.set(CX, 1, NODE_Z[i]) }); } catch { /* no audio */ }
    if (this.idx >= NODES) this.endCut(true, '');
  }

  private endCut(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.surgeLeft = 0;
    this.run.visible = false; // cable gear disappears when the cut ends
    for (let i = 0; i < NODES; i++) {
      this.nodeRings[i].setVisible(false);
      if (!this.cutFlags[i]) { this.nodeMats[i].emissive.set(NODE_COL); this.nodeMats[i].emissiveIntensity = 1.4; this.nodeRings[i].setColor(NODE_COL); }
    }
    if (this.guard) this.guard.object.visible = false;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'island cable cut - off the grid' });
      this.game.wanted.addHeat(60);
      this.game.bus.emit('mission', { kind: 'pass', id: 'underwater-cable-cut' });
      this.game.bus.emit('toast', { big: `ISLA FORTUNA OFF THE GRID +${PAY.heist} DOLLARS`, small: 'All 4 cables severed - the island is dark and silent' });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'underwater-cable-cut' });
      this.game.bus.emit('toast', { big: 'CUT FAILED', small: why || `${this.idx}/${NODES} nodes severed before time ran out` });
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    this.elapsed += dt;
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    this.group.visible = camDist <= MAX_CAM;
    this.run.visible = this.active && camDist <= MAX_CAM;
    const p = this.game.player.position;
    const inter: any = (this.game as any).interact;

    if (this.active) {
      this.left -= dt;
      if (this.left <= 0) { this.endCut(false, ''); return; }
      // 1 Hz surge / guard-catch logic (hands-free clock).
      this.hzAcc += dt;
      if (this.hzAcc >= 1) {
        this.hzAcc = 0;
        if (this.surgeLeft > 0) this.surgeLeft -= 1;
        else if (--this.surgeIn <= 0) { this.surgeLeft = SURGE_LEN; this.surgeIn = SURGE_EVERY; this.game.bus.emit('toast', { big: 'CURRENT SURGE!', small: 'The cable lifts - cutting now costs 10 s' }); }
        if (this.guardCd > 0) this.guardCd -= 1;
        else if (this.guard && Math.hypot(p.x - this.guardX, p.z - this.guardZ) < GUARD_RANGE) {
          this.left -= 10; this.guardCd = 6; this.guardDir *= -1;
          this.game.wanted.addHeat(50);
          this.game.bus.emit('toast', { big: 'DIVER GUARD SPOTTED YOU!', small: '-10 s and +50 heat - break contact' });
        }
      }
      if (camDist > MAX_CAM) return;
      const z = NODE_Z[this.idx];
      const pulse = 3.2 + Math.sin(this.elapsed * 3.4) * 0.35;
      const lift = this.surgeLeft > 0 ? 0.8 + Math.sin(this.elapsed * 2.6) * 0.25 : 0;
      this.nodeRings[this.idx].set(CX, SEA + 0.15 + lift * 0.3, z, pulse);
      this.nodeMeshes[this.idx].position.y = floorAt(z) + 0.5 + lift;
      this.blip.x = CX; this.blip.z = z; this.blip.color = '#ff9a3d';
      this.game.frameBlips.push(this.blip);
      this.setHud(`CABLE CUT ${this.idx + 1}/${NODES} - ${Math.ceil(this.left)}s${this.surgeLeft > 0 ? ' - SURGE!' : ''} - hold at the blipped node`);
      if (inter && !this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - CX, p.z - z) < 5) {
        inter.offer({ id: 'underwater-cable-cut-node', x: CX, y: SEA - 1, z, r: 5, priority: 6, hold: HOLD_S,
          label: `Hold to sever cable node ${this.idx + 1}/${NODES} - ${PAY.petty} dollars${this.game.wanted.level > 0 ? ' (+25% wanted)' : ''}`, act: () => this.cutNode() });
      }
      // Diver guard patrols the cable line, ping-pong between the ends.
      if (this.guard && camDist < 220) {
        this.guardZ += this.guardDir * dt * 3.2;
        if (this.guardZ > NODE_Z[NODES - 1] + 4) { this.guardZ = NODE_Z[NODES - 1] + 4; this.guardDir = -1; }
        if (this.guardZ < NODE_Z[0] - 4) { this.guardZ = NODE_Z[0] - 4; this.guardDir = 1; }
        this.guardX = CX + Math.sin(this.elapsed * 0.5) * 2;
        this.guard.object.position.set(this.guardX, SEA - 1.05 + Math.sin(this.elapsed * 2) * 0.12, this.guardZ);
        this.guard.object.rotation.y = this.guardDir > 0 ? Math.PI : 0;
        try { this.guard.update(dt); } catch { /* model still loading */ }
      }
      return;
    }

    if (camDist > MAX_CAM) return;
    const nearStart = Math.hypot(p.x - PAD_X, p.z - PAD_Z) < 10;
    if (!nearStart) { this.setHud(''); return; }
    if (this.isOpen()) {
      if (inter && !this.game.player.vehicle && !this.game.dead) {
        inter.offer({ id: 'underwater-cable-cut-start', x: PAD_X, y: this.ground(PAD_X, PAD_Z) + 1, z: PAD_Z, r: 6, priority: 4,
          label: `Start cable cut - ${NODES} nodes, ${SESSION_S / 60} min, finish pays ${PAY.heist} dollars`, act: () => this.startCut() });
      }
      this.setHud(`CABLE CUT - sever ${NODES} seabed nodes in ${SESSION_S / 60} min - finish pays ${PAY.heist} dollars`);
      this.blip.x = PAD_X; this.blip.z = PAD_Z; this.blip.color = '#ff9a3d';
      if (Math.hypot(p.x - PAD_X, p.z - PAD_Z) < 150) this.game.frameBlips.push(this.blip);
    } else {
      this.setHud('CABLE CUT - opens 22:00, closes 04:00');
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, node: this.idx, nodes: NODES, left: Math.max(0, Math.round(this.left)), surge: this.surgeLeft > 0, open: this.isOpen(), tod: +this.game.gfx.timeOfDay.toFixed(2), sub: this.subDiving(), x: CX, z: CZ };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const r of this.nodeRings) r.remove();
    this.padRing?.remove();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.run);
    this.run.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    for (const m of this.nodeMats) m.dispose();
    if (this.hud) { this.hud.remove(); this.hud = null; }
    delete (this.game as any).underwaterCableCut;
  }
}
