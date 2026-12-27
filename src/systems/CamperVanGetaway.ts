/**
 * S1111 - Camper Van Getaway: steal the camper, sightsee at speed.
 * 10:00-20:00 at (176, 144), on the pavement of street x = 164. At rest only a CAMPER sign + one ring;
 * the van (VEHICLE_SPECS 'van', else the closest kind), its owner and the holiday set appear only while a run is live.
 * A vehicleOk interact.offer starts a
 * 4-minute getaway in your own car: 4 blipped scenic viewpoints in order,
 * each due in under 50 s (+PAY.petty, double over 12 m/s, +25% while
 * wanted), finishing pays PAY.big. The owner flags you down at the last
 * viewpoint (within 3 m costs 10 s). Starting adds 75 heat.
 * Perf: one spawned camper, one ped, one ring, one blip; idle work skips
 * outside hours, on foot, or when the camera is far (unless a run is live).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

const CX = 176, CZ = 144;
const NEAR = 300;
const RUN_S = 240, LEG_S = 50, HIT_R = 12, FAST_MS = 12, OWNER_R = 3, OWNER_COST = 10;
const KEY = 'havocbay-camper-van-getaway';

const VIEWPOINTS: { name: string; x: number; z: number }[] = [
  { name: 'WEST CLIFF VIEW', x: 36, z: 257 },
  { name: 'EAST HEADLAND VIEW', x: 208, z: 257 },
  { name: 'NORTH RIDGE VIEW', x: 198, z: 110 },
  { name: 'GOLDEN GATE VIEW', x: 70, z: 108 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}

export class CamperVanGetaway implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private props: THREE.Mesh | null = null;
  private rack: THREE.Group | null = null;
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = RUN_S;
  private legLeft = LEG_S;
  private ownerCd = 0;
  private wins = 0;
  private camper: Vehicle | null = null;
  private owner: CharacterModel | null = null;

  constructor(private game: Game) {
    (game as any).camperVanGetaway = this;
    this.group.name = 'camper-van-getaway';
    game.gfx.scene.add(this.group);
    this.runGroup.name = 'camper-viewpoint-signs-run-only';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.buildProps();
    this.buildHoliday();
    // At rest: only the CAMPER sign + one ring. Camper, owner and holiday set are run-only.
    props.add(this.group, 'sign', { x: CX, z: CZ, rotY: -Math.PI / 2, text: 'CAMPER', color: 0x0f5a4d });
    this.ring = inst.add('ring', { x: CX, y: 0.1, z: CZ, scale: 3, color: 0xffd23f, owner: this.group, visible: true });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.load();
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down on the tour'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'camper', name: 'CAMPER', glyph: 'C', bg: '#0f5a4d',
        rows: () => [
          { t: 'Camper Van Getaway', s: this.active ? `${this.idx}/${VIEWPOINTS.length} viewpoints - ${Math.ceil(this.timeLeft)}s left` : '10:00-20:00, drive up to the camper', c: '#ffd23f' },
          { t: 'Start the tour', s: `4 viewpoints, finish pays ${PAY.big} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildProps() {
    // Run only: board + flag at each viewpoint. Plates and cubes deleted.
    const parts: THREE.BufferGeometry[] = [];
    for (const v of VIEWPOINTS) {
      part(parts, new THREE.BoxGeometry(0.22, 2.4, 0.22), 0x7a5230, v.x + 2.6, 1.2, v.z + 1.5);
      part(parts, new THREE.BoxGeometry(2.2, 0.9, 0.12), 0xd9b45c, v.x + 2.6, 2.1, v.z + 1.5, -0.6);
      part(parts, new THREE.CylinderGeometry(0.07, 0.07, 3.4, 8), 0xb9c0c7, v.x - 2.6, 1.7, v.z + 1.5);
      part(parts, new THREE.BoxGeometry(1.3, 0.7, 0.06), 0xb8483f, v.x - 1.95, 3.0, v.z + 1.5);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.05 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.props = mesh;
    this.runGroup.add(mesh);
  }

  /** Holiday just stopped: cream/coral striped awning (x 177.5..180), table, chairs, postcard rack, suitcases, rug, 6 bulbs. */
  private buildHoliday() {
    const CREAM = 0xefe4cc, CORAL = 0xd9705a, WOOD = 0x6b4a33, CANVAS = 0xd9cfae, LEATHER = 0x7a4a3a, BRASS = 0xb8924e;
    const parts: THREE.BufferGeometry[] = [];
    const put = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0, rx = 0) => {
      if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); g.translate(x, y, z); parts.push(tint(g.toNonIndexed(), hex));
    };
    // striped awning: sloped stripes from the van's east side out to x 180, two thin poles
    for (let i = 0; i < 6; i++) {
      const cx = 177.8 + i * 0.42;
      put(new THREE.BoxGeometry(0.4, 0.04, 2.6), i % 2 ? CORAL : CREAM, cx, 2.15 - (i / 5) * 0.55, CZ, 0, 0.22);
    }
    for (const dz of [-1.2, 1.2]) put(new THREE.CylinderGeometry(0.035, 0.035, 1.65, 8), BRASS, 180.1, 0.82, CZ + dz);
    // folding table + map + coffee pot, two canvas chairs
    put(new THREE.BoxGeometry(1.1, 0.05, 0.7), WOOD, 178.6, 0.72, CZ - 0.2);
    for (const dx of [-0.45, 0.45]) for (const dz of [-0.25, 0.25]) put(new THREE.BoxGeometry(0.04, 0.72, 0.04), WOOD, 178.6 + dx, 0.36, CZ - 0.2 + dz);
    put(new THREE.BoxGeometry(0.7, 0.02, 0.45), 0x8fa8c8, 178.6, 0.76, CZ - 0.2, 0.1);
    put(new THREE.CylinderGeometry(0.09, 0.11, 0.18, 10), 0x9a4a2e, 179.25, 0.84, CZ - 0.05);
    put(new THREE.CylinderGeometry(0.02, 0.02, 0.16, 6), BRASS, 179.25, 0.97, CZ - 0.05);
    for (const s of [-1, 1]) {
      put(new THREE.BoxGeometry(0.5, 0.05, 0.45), CANVAS, 178.6 + s * 0.85, 0.45, CZ + 0.9);
      put(new THREE.BoxGeometry(0.5, 0.5, 0.04), CANVAS, 178.6 + s * 0.85, 0.7, CZ + 1.08, 0.3);
      for (const dx of [-0.2, 0.2]) for (const dz of [-0.18, 0.18]) put(new THREE.BoxGeometry(0.04, 0.45, 0.04), WOOD, 178.6 + s * 0.85 + dx, 0.22, CZ + 0.9 + dz);
    }
    // three old suitcases with stickers + rolled rug (west of the awning, by the van's rear)
    for (let i = 0; i < 3; i++) {
      const sx = 177.3, sz = CZ - 2.4 + i * 0.55;
      put(new THREE.BoxGeometry(0.5, 0.34, 0.38), i % 2 ? LEATHER : 0x3f5a47, sx, 0.17, sz, i * 0.12);
      put(new THREE.BoxGeometry(0.12, 0.1, 0.02), [0xffd23f, 0x4f9a94, 0xd9705a][i], sx + 0.26, 0.2, sz, i * 0.12);
    }
    const rug = new THREE.CylinderGeometry(0.14, 0.14, 1.5, 10); rug.rotateZ(Math.PI / 2);
    put(rug, CORAL, 177.5, 0.14, CZ + 2.3);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.name = 'camper-holiday';
      this.runGroup.add(mesh);
    }
    // six warm bulbs along the awning edge (one glow mesh)
    const bulbs: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 6; i++) {
      const g = new THREE.SphereGeometry(0.06, 8, 6);
      g.translate(177.8 + i * 0.42, 1.62 - (i / 5) * 0.55, CZ + 1.35);
      bulbs.push(tint(g.toNonIndexed(), 0xffc27a));
    }
    const bgeo = mergeGeometries(bulbs, false); bulbs.forEach((g) => g.dispose());
    if (bgeo) {
      const bm = new THREE.Mesh(bgeo, mats.basic({ vertexColors: true }));
      bm.castShadow = false; bm.name = 'camper-bulbs'; this.runGroup.add(bm);
    }
    // turning postcard rack: one group, one matrix per frame
    const rack = new THREE.Group(); rack.position.set(179.2, 0, CZ + 1.9); rack.name = 'postcard-rack';
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.1, 8), mats.std({ color: WOOD, roughness: 0.8 }));
    pole.position.y = 0.55; rack.add(pole);
    const cols = [0xd9705a, 0x4f9a94, 0xffd23f, 0x8d4f3f, 0xefe4cc, 0x4a525c];
    for (let i = 0; i < 6; i++) {
      const card = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.22, 0.02), mats.std({ color: cols[i], roughness: 0.7 }));
      const a = (i / 6) * Math.PI * 2;
      card.position.set(Math.cos(a) * 0.22, 0.85, Math.sin(a) * 0.22); card.rotation.y = -a; card.castShadow = false;
      rack.add(card);
    }
    this.runGroup.add(rack); this.rack = rack;
  }

  private camperKind(): string {
    if ('van' in VEHICLE_SPECS) return 'van';
    for (const k of ['delivery', 'suv', 'sedan']) if (k in VEHICLE_SPECS) return k;
    return 'van';
  }
  private spawnCamper() {
    if (this.camper && !this.camper.destroyed && this.game.vehicles.includes(this.camper)) return;
    if (this.camper && !this.camper.destroyed && this.game.player.vehicle !== this.camper) {
      try { this.game.removeVehicle(this.camper); } catch { /* already gone */ }
    }
    try {
      const v = this.game.spawnVehicle(this.camperKind(), new THREE.Vector3(CX, 0.9, CZ), Math.PI / 2, 0x2fb8a6);
      v.input.handbrake = true;
      this.camper = v;
    } catch { this.camper = null; }
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 20; }
  private wantedLevel(): number { try { return this.game.wanted?.level ?? 0; } catch { return 0; } }
  private addHeat(h: number) { try { this.game.wanted?.addHeat(h); } catch { /* wanted optional */ } }
  private load() { try { this.wins = Number(JSON.parse(localStorage.getItem(KEY) ?? '{}').wins) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem(KEY, JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private playerSpeed(): number {
    const v = this.game.player.vehicle;
    if (!v) return 0;
    try {
      const lv = v.body.linvel();
      const horiz = Math.hypot(lv.x, lv.z);
      return Math.max(Math.abs(v.speed ?? 0), horiz);
    } catch { return Math.abs(v.speed ?? 0); }
  }

  private ensureOwner() {
    if (this.owner) return;
    this.owner = new CharacterModel(MODELS.woman);
    this.owner.applyLook(randomLook('casual', true, () => 0.37));
    this.owner.object.position.set(CX - 3.2, 0, CZ - 3.2);
    this.owner.object.rotation.y = -Math.PI * 0.75;
    this.owner.whenReady.then(() => { if (!this.disposed) this.owner?.play('idle', 0); }).catch(() => {});
    this.runGroup.add(this.owner.object);
  }

  private cleanupRunVisuals() {
    this.runGroup.visible = false;
    if (this.camper && !this.camper.destroyed && this.game.player.vehicle !== this.camper) {
      try { this.game.removeVehicle(this.camper); } catch { /* already gone */ }
    }
    this.camper = null;
    if (this.owner) { this.runGroup.remove(this.owner.object); this.owner = null; }
    this.ring.set(CX, 0.1, CZ, 3);
    this.ring.setColor(0xffd23f);
    this.ring.setVisible(true);
  }

  private start() {
    if (this.active || !this.open() || this.game.dead || !this.game.player.vehicle) return;
    this.ensureOwner();
    this.spawnCamper();
    this.runGroup.visible = true;
    this.active = true; this.idx = 0; this.timeLeft = RUN_S; this.legLeft = LEG_S; this.ownerCd = 0;
    this.addHeat(75);
    this.game.bus.emit('mission', { kind: 'start', id: 'camper-van-getaway', text: 'Camper getaway: 4 viewpoints in 4 minutes' });
    this.game.hud.toast('CAMPER GETAWAY!', `4 viewpoints - each in ${LEG_S}s - finish pays ${PAY.big} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1.5, CZ) });
  }

  private hitViewpoint() {
    const v = VIEWPOINTS[this.idx];
    const fast = this.playerSpeed() > FAST_MS;
    const wanted = this.wantedLevel() > 0;
    const pay = Math.round(PAY.petty * (fast ? 2 : 1) * (wanted ? 1.25 : 1));
    this.game.bus.emit('cash', { amount: pay, reason: 'camper viewpoint' });
    this.game.hud.toast(`${v.name} HIT`, `+${pay} dollars${fast ? ' (speed bonus x2)' : ''}${wanted ? ' (wanted +25%)' : ''} - ${this.idx + 1}/${VIEWPOINTS.length}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(v.x, 1.5, v.z) });
    this.idx++; this.legLeft = LEG_S;
    if (this.idx >= VIEWPOINTS.length) { this.finish(); return; }
    if (this.idx === VIEWPOINTS.length - 1 && this.owner) {
      const last = VIEWPOINTS[this.idx];
      this.owner.object.position.set(last.x + 3, 0, last.z + 3);
      this.owner.object.rotation.y = -Math.PI * 0.75;
      this.owner.whenReady.then(() => { if (!this.disposed) this.owner?.play('idle', 0); }).catch(() => {});
    }
  }

  private finish() {
    this.active = false;
    this.cleanupRunVisuals();
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'camper van getaway' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'camper-van-getaway' });
    this.wins++; this.save();
    this.game.hud.toast('TOUR COMPLETE!', `All 4 viewpoints banked - +${PAY.big} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1.5, CZ) });
  }
  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.cleanupRunVisuals();
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'camper-van-getaway' });
      this.game.hud.toast('GETAWAY LOST', why);
    }
  }

  busy(): boolean { return this.active; }
  debug() {
    return { active: this.active, visible: this.group.visible, viewpoint: this.idx, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), legLeft: Math.max(0, Math.round(this.legLeft * 10) / 10), wins: this.wins, open: this.open(), camper: !!this.camper && !this.camper.destroyed, x: CX, z: CZ };
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    if (camFar && !this.active) { this.group.visible = false; this.runGroup.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.runGroup.visible = this.active;
    if (this.active) { this.updateRun(dt); return; }
    const open = this.open();
    this.ring.set(CX, 0.1, CZ, 3);
    this.ring.setColor(open ? 0xffd23f : 0x666666);
    this.ring.setVisible(true);
    if (open) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.blip.size = 9; this.game.frameBlips.push(this.blip); }
    const p = this.game.player.position;
    if (open && !this.game.dead && this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
      (this.game as any).interact?.offer({
        id: 'camper-van-getaway', x: CX, y: 1, z: CZ, r: 7, priority: 5, vehicleOk: true,
        label: `Steal the camper getaway - 4 viewpoints, finish pays ${PAY.big} dollars`,
        act: () => this.start(),
      });
    }
    this.setHud(open
      ? `CAMPER GETAWAY - drive up in your car to steal the tour - 4 viewpoints, finish pays ${PAY.big} dollars - ${this.wins} tours banked`
      : `CAMPER GETAWAY - 10:00-20:00 only - 4 viewpoints, finish pays ${PAY.big} dollars`);
  }

  private updateRun(dt: number) {
    const p = this.game.player.position;
    this.timeLeft -= dt; this.legLeft -= dt; this.ownerCd -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'Out of time - the tour ran cold'); return; }
    if (this.legLeft <= 0) { this.end(false, `Missed ${VIEWPOINTS[this.idx].name} in ${LEG_S} seconds`); return; }
    if (this.game.dead) { this.end(false, 'You went down on the tour'); return; }
    if (!this.game.player.vehicle) { this.end(false, 'Left your car mid-tour'); return; }

    const target = VIEWPOINTS[this.idx];
    const dist = Math.hypot(p.x - target.x, p.z - target.z);
    let blocked = false;
    // The owner flags you down at the last viewpoint before you can bank it.
    if (this.idx === VIEWPOINTS.length - 1 && this.owner) {
      const op = this.owner.object.position;
      if (Math.hypot(p.x - op.x, p.z - op.z) < OWNER_R && this.ownerCd <= 0) {
        this.ownerCd = 8;
        this.timeLeft = Math.max(1, this.timeLeft - OWNER_COST);
        blocked = true;
        this.game.shake = Math.max(this.game.shake, 0.25);
        this.game.hud.toast('OWNER FLAGS YOU DOWN!', `She wants her camper back - ${OWNER_COST} seconds lost`);
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(op.x, 1.5, op.z) });
      }
    }
    if (!blocked && dist < HIT_R) this.hitViewpoint();
    if (!this.active) { this.setHud(''); return; }

    this.ring.set(target.x, 0.1, target.z, 2.6 + Math.sin(this.game.time * 5) * 0.3);
    this.ring.setColor(dist < HIT_R ? 0x7dff9a : 0xffd23f);
    this.ring.setVisible(true);
    this.blip.x = target.x; this.blip.z = target.z; this.blip.color = '#ffd23f'; this.blip.size = 9;
    this.game.frameBlips.push(this.blip);
    if (this.owner && (p.x - target.x) ** 2 + (p.z - target.z) ** 2 < 120 * 120) {
      try { this.owner.update(dt); } catch { /* anim optional */ }
    }
    if (this.rack && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 120 * 120) this.rack.rotation.y = this.game.time * 0.4;
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    const lmins = Math.floor(Math.max(0, this.legLeft) / 60), lsecs = Math.floor(Math.max(0, this.legLeft) % 60);
    this.setHud(`CAMPER GETAWAY - ${target.name} ${this.idx + 1}/${VIEWPOINTS.length} - ${mins}:${String(secs).padStart(2, '0')} left - viewpoint due in ${lmins}:${String(lsecs).padStart(2, '0')} - ${Math.round(this.playerSpeed() * 3.6)} km/h${this.wantedLevel() > 0 ? ' - wanted +25%' : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.owner) { this.runGroup.remove(this.owner.object); this.owner = null; }
    if (this.camper && !this.camper.destroyed && this.game.player.vehicle !== this.camper) {
      try { if (this.game.vehicles.includes(this.camper)) this.game.removeVehicle(this.camper); } catch { /* already gone */ }
    }
    this.camper = null;
    this.props?.geometry.dispose();
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).camperVanGetaway;
  }
}
