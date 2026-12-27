/**
 * S3573 - Ghost Tour Night Shift: the iron gate is the ghost.
 * 19:00-02:00 at the gate on the pavement east of street x = 82 (94.6, 145).
 * The gate creaks open and shut on its own. A story only lands while the
 * gate creaks: hold 1 s on the creak for PAY.petty, a shut-gate story costs
 * 10 s of tour. Start costs PAY.petty; 6 creaking stories bank PAY.job.
 * One tour lasts 120 s. At rest: the GHOST neon, one ring, the gate.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Look } from '../entities/CharacterModel';

const GX = 94.6, GZ = 145;
const NEAR = 300;
const TOUR_SECONDS = 120;
const NEED = 6;
const OPEN_ANGLE = 1.05;
const CYCLE = 5.2, OPEN_T = 0.9, HOLD_OPEN = 1.6, SHUT_T = 0.9; // 0.9 creak, 1.6 hold, 0.9 creak, 1.6 hold
const TALES = [
  'The bell rang itself the night the harbour flooded. No hand touched it.',
  'Widow Hall keeps a teacup on the steps for the next ghost. It is never empty.',
  'This lantern burned thirty years with no flame. It still lights the way home for the dead.',
  'Sailor Sam is under the street, counting cobbles. Do not stop counting.',
  '11:47 is not when the street went dark. It is when the dark learned to tell time.',
  'The gate only creaks for the living who listen. Tonight it listened back.',
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class GhostTourNightShift implements System {
  static anchor = { x: GX, z: GZ, r: 30 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private blip: Blip = { x: GX, z: GZ, color: '#ffd98a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private creakingTold = 0;
  private tours = 0;
  private cycleT = 0;
  private creaking = false;
  private lastMove = 0; // 0 still, 1 opening, 2 shutting
  private gatePivot = new THREE.Group();
  private lanternPivot = new THREE.Group();
  private lanternMat = mats.unique({ color: 0xffd98a, emissive: 0xffaa33, emissiveIntensity: 1.6 });
  private guide: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private extraProps: THREE.Object3D[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private lastOpen: boolean | null = null;

  constructor(private game: Game) {
    (game as any).ghostTourNightShift = this;
    this.group.name = 'ghost-tour-night-shift';
    this.group.add(this.gatePivot);
    this.group.add(this.lanternPivot);
    this.buildStatic();
    this.buildGate();
    this.buildLantern();
    // PropKit dressing (6 props): neon is the rest-state sign, the rest only when open.
    const neon = props.add(this.group, 'neon', { x: 93.2, y: 3.9, z: GZ, rotY: -Math.PI / 2, text: 'GHOST', color: 0x35e0ff });
    neon.name = 'ghost-neon';
    this.extraProps.push(
      props.add(this.group, 'lamp', { x: 92.9, z: 141.6 }),
      props.add(this.group, 'floodlight', { x: 95.0, z: 147.8, rotY: Math.PI / 2, color: 0xffd98a }),
      props.add(this.group, 'stall', { x: 95.2, z: 141.0, rotY: -Math.PI / 2, text: 'GHOST TOURS', color: 0x2e8f5b }),
      props.add(this.group, 'sign', { x: 95.2, z: 149.0, rotY: -Math.PI / 2, text: 'NIGHT\nTOUR', color: 0xd9a441 }),
      props.add(this.group, 'cones', { x: 93.9, z: 148.6, rotY: Math.PI / 2, color: 0xd8322a }),
    );
    this.ring = inst.add('ring', { x: GX, y: 0.06, z: GZ, scale: 2.8, color: 0xffd98a, owner: this.group });
    game.gfx.scene.add(this.group);
    this.spawnGuide();
    this.spawnCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endTour(false, 'You went down mid-tour'); });
    this.load();
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'ghost-tour-night', name: 'GHOST NIGHT', glyph: 'L', bg: '#4a2c08',
        rows: () => [
          { t: 'Night Shift Tour', s: this.active ? `${this.creakingTold}/${NEED} creaking stories - ${Math.ceil(this.timeLeft)}s left` : '19:00-02:00, 6 creaking stories pay ' + PAY.job + ' dollars', c: '#ffd98a' },
          { t: 'Start at the gate', s: this.active ? 'Tour live' : 'Gate at 94.6, 145', act: () => this.startTour() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 19 || h < 2; }

  private merged(parts: THREE.BufferGeometry[]): THREE.Mesh | null {
    parts.forEach((g) => { if (!(g.attributes as any).color) tint(g, 0x888888); });
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return null;
    this.myGeos.push(geo);
    const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.45 }));
    m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
    return m;
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, hex: number, x: number, y: number, z: number, rz = 0) => {
      const g = new THREE.BoxGeometry(w, h, d); if (rz) g.rotateZ(rz); g.translate(x, y, z); parts.push(tint(g.toNonIndexed(), hex));
    };
    const cyl = (rt: number, rb: number, h: number, hex: number, x: number, y: number, z: number, rx = 0) => {
      const g = new THREE.CylinderGeometry(rt, rb, h, 10); if (rx) g.rotateX(rx); g.translate(x, y, z); parts.push(tint(g.toNonIndexed(), hex));
    };
    const sph = (r: number, hex: number, x: number, y: number, z: number, sx = 1, sy = 1) => {
      const g = new THREE.SphereGeometry(r, 12, 10); g.scale(sx, sy, 1); g.translate(x, y, z); parts.push(tint(g.toNonIndexed(), hex));
    };
    for (const dz of [-2.1, 2.1]) {
      box(0.8, 0.25, 0.8, 0x8a8578, GX, 0.12, GZ + dz); // plinth
      box(0.6, 2.9, 0.6, 0xb8b0a0, GX, 1.55, GZ + dz); // Crown Heights stone pier
      box(0.78, 0.22, 0.78, 0x9a968c, GX, 3.05, GZ + dz); // cap
      sph(0.26, 0xd9a441, GX, 3.32, GZ + dz); // gold finial ball
      sph(0.28, 0x2e8f5b, GX - 0.2, 2.2, GZ + dz, 1.2, 0.7); // green ivy
    }
    // Lantern arm out over the pavement from the north pier.
    box(0.07, 0.07, 0.07, 0x1c1e20, GX - 0.35, 3.05, GZ - 2.1);
    cyl(0.04, 0.04, 1.0, 0x1c1e20, GX - 0.7, 3.05, GZ - 2.1, Math.PI / 2);
    const m = this.merged(parts); if (m) this.group.add(m);
  }

  private buildGate() {
    // Wing local space: hinge at the north pier (GX, GZ-2.1), bars run +z toward the south pier.
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, hex: number, x: number, y: number, z: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d); if (ry) g.rotateY(ry); g.translate(x, y, z); parts.push(tint(g.toNonIndexed(), hex));
    };
    const sph = (r: number, hex: number, x: number, y: number, z: number) => {
      const g = new THREE.SphereGeometry(r, 10, 8); g.translate(x, y, z); parts.push(tint(g.toNonIndexed(), hex));
    };
    for (let i = 0; i <= 11; i++) box(0.055, 2.4, 0.055, 0x1c1e20, 0, 1.35, 0.35 + i * 0.33); // 12 iron bars
    box(0.07, 0.07, 4.0, 0x2a2d30, 0, 2.45, 2.2); // top rail
    box(0.07, 0.07, 4.0, 0x2a2d30, 0, 0.75, 2.2); // bottom rail
    box(0.07, 0.07, 4.0, 0x2a2d30, 0, 1.6, 2.2); // mid rail
    for (const z of [0.35, 2.2, 4.05]) sph(0.11, 0xd9a441, 0, 2.6, z); // gold finials
    const wreath = new THREE.CylinderGeometry(0.42, 0.42, 0.09, 12); wreath.rotateX(Math.PI / 2); wreath.translate(0, 1.55, 2.2); parts.push(tint(wreath.toNonIndexed(), 0x2e8f5b));
    const m = this.merged(parts);
    if (m) { this.gatePivot.add(m); }
    this.gatePivot.position.set(GX, 0, GZ - 2.1);
    this.group.add(this.gatePivot);
  }

  private buildLantern() {
    // Hangs from the arm tip; sways as one pivot on the unique emissive material.
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, hex: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); parts.push(tint(g.toNonIndexed(), hex));
    };
    box(0.06, 0.3, 0.06, 0x1c1e20, 0, -0.15, 0); // chain drop
    box(0.34, 0.05, 0.34, 0xd9a441, 0, -0.32, 0); // brass cap
    box(0.26, 0.32, 0.26, 0x2a2d30, 0, -0.52, 0); // iron cage
    box(0.36, 0.05, 0.36, 0xd9a441, 0, -0.71, 0); // brass base
    const m = this.merged(parts);
    if (m) this.lanternPivot.add(m);
    const flameGeo = new THREE.SphereGeometry(0.09, 10, 8); this.myGeos.push(flameGeo);
    const flame = new THREE.Mesh(flameGeo, this.lanternMat);
    flame.position.y = -0.52; flame.scale.y = 1.35;
    this.lanternPivot.add(flame);
    this.lanternPivot.position.set(GX - 1.2, 3.05, GZ - 2.1);
    this.group.add(this.lanternPivot);
  }

  private spawnGuide() {
    try {
      const m = new CharacterModel(MODELS.man);
      const look: Look = { ...randomLook('casual', false, () => 0.37), top: 0x2e6b4a, bottom: 0x232b3a, jacket: 0x1f4d33, coat: true, hood: true };
      m.applyLook(look);
      m.object.position.set(93.4, 0, GZ);
      m.object.rotation.y = -Math.PI / 2; // face the street
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* optional */ } }).catch(() => {});
      this.group.add(m.object);
      this.guide = m;
    } catch { /* guide optional */ }
  }

  private spawnCar() {
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(88.6, 0.9, GZ), Math.PI / 2, 0x2e6b4a);
      v.input.handbrake = true;
      this.car = v;
    } catch { /* car optional */ }
  }

  private startTour() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    if (!this.open()) { this.game.hud.toast('GHOST NIGHT SHIFT', 'Tours run 19:00-02:00 - come back after dark'); return; }
    if (!charge(this.game, PAY.petty, 'ghost tour ticket')) { this.game.hud.toast('GHOST NIGHT', `${PAY.petty} dollars needed for the ticket`); return; }
    this.active = true; this.timeLeft = TOUR_SECONDS; this.creakingTold = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'ghost-tour-night', text: 'Creaking-story tour - 6 stories on the creak' });
    this.game.hud.toast('NIGHT TOUR!', `6 creaking stories in 2 minutes - bank ${PAY.job} dollars`);
    this.playSound('select_001.ogg', 0.5);
  }

  private tellStory() {
    if (!this.active) return;
    if (this.creaking) {
      this.creakingTold++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'creaking ghost story' });
      this.playSound('confirmation_001.ogg', 0.55);
      this.game.hud.toast(`CREAKING STORY ${this.creakingTold}/${NEED}`, `${TALES[(this.creakingTold - 1) % TALES.length]} - +${PAY.petty} dollars`);
      if (this.creakingTold >= NEED) this.bankTour();
    } else {
      this.timeLeft -= 10;
      this.playSound('error_001.ogg', 0.45);
      this.game.hud.toast('SHUT-GATE STORY', 'The gate did not creak - that costs 10 seconds');
    }
  }

  private bankTour() {
    this.tours++; this.save();
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'ghost tour banked' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'ghost-tour-night', text: `6 creaking stories - +${PAY.job} dollars` });
    this.game.hud.toast('TOUR BANKED!', `6 creaking stories - +${PAY.job} dollars`);
    this.endTour(true);
  }

  private endTour(_ok: boolean, why = '') {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    if (why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ghost-tour-night', text: why });
      this.game.hud.toast('TOUR OVER', why);
    }
  }

  private playSound(file: string, volume: number) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume, position: new THREE.Vector3(GX, 1, GZ) }); } catch { /* optional */ }
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - GX, cam.z - GZ) < NEAR;
    this.group.visible = camNear;
    if (!camNear) return;
    // Gate creak cycle: always alive near the camera, tour or not.
    this.cycleT = (this.cycleT + dt) % CYCLE;
    let angle = 0, move = 0;
    const t = this.cycleT;
    if (t < OPEN_T) { const k = t / OPEN_T; angle = OPEN_ANGLE * (k * k * (3 - 2 * k)); move = 1; }
    else if (t < OPEN_T + HOLD_OPEN) angle = OPEN_ANGLE;
    else if (t < OPEN_T + HOLD_OPEN + SHUT_T) { const k = 1 - (t - OPEN_T - HOLD_OPEN) / SHUT_T; angle = OPEN_ANGLE * (k * k * (3 - 2 * k)); move = 2; }
    if (move !== this.lastMove && move > 0) this.playSound('close_001.ogg', 0.4);
    this.lastMove = move;
    this.creaking = move > 0;
    this.gatePivot.rotation.y = angle;
    // Lantern sway on its unique emissive material.
    this.lanternPivot.rotation.z = Math.sin(this.game.time * 1.3) * 0.09 + Math.sin(this.game.time * 2.7 + 1.2) * 0.03;
    this.lanternMat.emissiveIntensity = 1.5 + Math.sin(this.game.time * 3.1) * 0.35;
    const open = this.open();
    if (open !== this.lastOpen) {
      this.lastOpen = open;
      for (const p of this.extraProps) p.visible = open;
      if (this.guide) this.guide.object.visible = open;
      if (this.car) this.car.mesh.visible = open || this.game.player.vehicle === this.car;
    }
    this.ring.set(GX, 0.06, GZ, 2.8 + Math.sin(this.game.time * 3) * 0.2);
    this.ring.setVisible(!this.active);
    const p = this.game.player.position;
    const nearGate = (p.x - GX) ** 2 + (p.z - GZ) ** 2 < 64 && !this.game.player.vehicle && !this.game.dead;
    if (!this.active) {
      if (nearGate && open) {
        this.game.frameBlips.push(this.blip);
        (this.game as any).interact?.offer({
          id: 'ghost-night-start', x: GX, y: 1, z: GZ, r: 8, priority: 4, hold: 1,
          label: `Start ghost tour - ${PAY.petty} dollars, 6 creaking stories pay ${PAY.job} dollars`,
          act: () => this.startTour(),
        });
        this.setHud(`GHOST TOURS - hold to start, ${PAY.job} dollars for 6 creaking stories`);
      } else this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endTour(false, `Out of time at ${this.creakingTold}/${NEED} creaking stories`); return; }
    this.game.frameBlips.push(this.blip);
    if (nearGate) {
      (this.game as any).interact?.offer({
        id: 'ghost-night-story', x: GX, y: 1.3, z: GZ, r: 5, priority: 6, hold: 1,
        label: this.creaking ? `Tell a creaking story - hold to work, +${PAY.petty} dollars (${this.creakingTold}/${NEED})` : `Tell a shut-gate story - costs 10 seconds (${this.creakingTold}/${NEED})`,
        act: () => this.tellStory(),
      });
    }
    if (this.guide && Math.hypot(cam.x - 93.4, cam.z - GZ) < 120) { try { this.guide.update(dt); } catch { /* not ready */ } }
    this.setHud(`GHOST GATE ${this.creakingTold}/${NEED} - ${Math.ceil(this.timeLeft)}s left - ${this.creaking ? 'GATE CREAKING - TELL NOW' : 'wait for the creak'}`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, creaking: this.creaking, creakingTold: this.creakingTold, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), tours: this.tours, open: this.open(), x: GX, z: GZ };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-ghost-night') ?? '{}'); this.tours = Number(s.tours) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-ghost-night', JSON.stringify({ tours: this.tours })); } catch { /* private mode */ } }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); } catch { /* already gone */ }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.lanternMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).ghostTourNightShift;
  }
}
