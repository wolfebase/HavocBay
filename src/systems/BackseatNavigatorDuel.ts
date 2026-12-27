import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = -152, CZ = -20;
const RUN_S = 120, NEED = 6, NEAR = 300, TOL = 0.55, SPIN = 0.55;
const DIRS = ['SOUTH', 'RIGHT', 'NORTH', 'LEFT'] as const;
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = _c.setHex(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class BackseatNavigatorDuel implements System {
  static anchor = { x: CX, z: CZ, r: 24 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ring: InstHandle | null = null;
  private arrow = new THREE.Group();
  private glowMat = mats.unique({ color: 0x332200, emissive: 0xffb81f, emissiveIntensity: 1.2, roughness: 0.4 });
  private myGeos: THREE.BufferGeometry[] = [];
  private car: Vehicle | null = null;
  private ped: CharacterModel | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private active = false;
  private timeLeft = 0;
  private calls = 0;
  private required = 0;
  private arrowA = 0;
  private lockout = 0;
  private pulse = 0;

  constructor(private game: Game) {
    (game as any).backseatNavigatorDuel = this;
    this.group.name = 'backseat-navigator-duel';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.6, color: 0xffd23f, owner: this.group });
    this.makeCab();
    this.makePed();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* HUD not ready */ }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'backseat', name: 'NAVIGATOR', glyph: 'N', bg: '#c0392b',
        rows: () => [{ t: 'Arrow Call Duel', s: this.active ? `${this.calls}/${NEED} calls - ${Math.ceil(this.timeLeft)}s - call ${DIRS[this.required]}` : `${NEED} arrow calls, ${PAY.job} dollars`, c: '#ffd23f' },
          { t: 'Start duel', s: this.active ? 'Duel live' : `Each call ${PAY.petty} dollars`, act: () => this.start() }],
      });
    }
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    if (ry) g.rotateY(ry);
    g.translate(x, y, z);
    tint(g, hex);
    parts.push(g);
  }

  private build() {
    const steel = 0x5a6672, dark = 0x2e343c, amber = 0xd99a26, cream = 0xe8ddc4;
    const parts: THREE.BufferGeometry[] = [];
    // cab bench: seat, back, arms, roof posts and roof, facing the street (-x)
    this.box(parts, 0.75, 0.14, 2.7, CX, 0.46, CZ, amber);
    this.box(parts, 0.75, 0.55, 2.7, CX + 0.28, 0.82, CZ, dark);
    this.box(parts, 0.6, 0.1, 0.18, CX, 0.78, CZ - 1.42, steel);
    this.box(parts, 0.6, 0.1, 0.18, CX, 0.78, CZ + 1.42, steel);
    this.box(parts, 0.12, 0.46, 0.12, CX - 0.28, 0.23, CZ - 1.28, steel);
    this.box(parts, 0.12, 0.46, 0.12, CX - 0.28, 0.23, CZ + 1.28, steel);
    this.box(parts, 0.12, 0.46, 0.12, CX + 0.28, 0.23, CZ - 1.28, steel);
    this.box(parts, 0.12, 0.46, 0.12, CX + 0.28, 0.23, CZ + 1.28, steel);
    this.box(parts, 0.14, 2.6, 0.14, CX + 0.55, 1.3, CZ - 1.35, steel);
    this.box(parts, 0.14, 2.6, 0.14, CX + 0.55, 1.3, CZ + 1.35, steel);
    this.box(parts, 1.7, 0.12, 3.3, CX + 0.35, 2.68, CZ, dark);
    this.box(parts, 1.72, 0.08, 3.32, CX + 0.35, 2.6, CZ, amber);
    this.box(parts, 0.08, 0.1, 0.08, CX - 0.55, 2.2, CZ - 1.35, steel);
    this.box(parts, 0.08, 0.1, 0.08, CX - 0.55, 2.2, CZ + 1.35, steel);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // folded paper map on the seat, tilted toward the kerb
    const paper = mats.std({ color: 0xf3e6c4, roughness: 0.9 });
    const map = new THREE.Group();
    map.position.set(CX - 0.15, 0.56, CZ);
    map.rotation.z = -0.18;
    const mkPanel = (w: number, x: number, rz: number) => {
      const g = new THREE.BoxGeometry(w, 0.03, 1.05);
      this.myGeos.push(g);
      const m = new THREE.Mesh(g, paper);
      m.position.set(x, 0, 0); m.rotation.z = rz;
      map.add(m);
    };
    mkPanel(0.55, -0.45, 0.22); mkPanel(0.55, 0, 0); mkPanel(0.55, 0.45, -0.22);
    this.group.add(map);
    // brass compass beside the map
    const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.07, 20), mats.std({ color: 0xc9a227, metalness: 0.85, roughness: 0.35 }));
    this.myGeos.push(rim.geometry);
    rim.position.set(CX + 0.05, 0.57, CZ - 0.85);
    this.group.add(rim);
    const face = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.03, 20), paper);
    this.myGeos.push(face.geometry);
    face.position.set(CX + 0.05, 0.61, CZ - 0.85);
    this.group.add(face);
    // rotating map arrow (one unique emissive material, shared with the roof sign)
    const shaft = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.05, 0.55), this.glowMat);
    this.myGeos.push(shaft.geometry);
    shaft.position.z = 0.15;
    this.arrow.add(shaft);
    const head = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.38, 4), this.glowMat);
    this.myGeos.push(head.geometry);
    head.rotation.x = Math.PI / 2;
    head.position.set(0, 0, 0.6);
    this.arrow.add(head);
    this.arrow.position.set(CX - 0.15, 0.68, CZ);
    this.group.add(this.arrow);
    // roof sign: an L in the same glowing material, facing the street
    const lv = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.55, 0.16), this.glowMat);
    this.myGeos.push(lv.geometry);
    lv.position.set(CX - 0.62, 3.05, CZ - 0.28);
    this.group.add(lv);
    const lf = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.16, 0.55), this.glowMat);
    this.myGeos.push(lf.geometry);
    lf.position.set(CX - 0.62, 2.8, CZ - 0.02);
    this.group.add(lf);
    // PropKit dressing, all on the pavement (x >= -154.5, east of the road edge)
    props.add(this.group, 'neon', { x: CX + 1.2, y: 3.4, z: CZ, rotY: -Math.PI / 2, text: 'NAV', color: 0xffb81f });
    props.add(this.group, 'lamp', { x: CX + 2.5, z: CZ - 4.2 });
    props.add(this.group, 'floodlight', { x: CX + 2.5, z: CZ + 4.2, rotY: Math.PI });
    props.add(this.group, 'stall', { x: CX + 1, z: CZ - 5.2, rotY: Math.PI / 2, text: 'ARROW CALL', color: 0xffb81f });
    props.add(this.group, 'sign', { x: CX + 1, z: CZ + 5.2, rotY: -Math.PI / 2, text: 'CALL\nTHE ARROW', color: 0xffb81f });
    props.add(this.group, 'cones', { x: CX - 2.5, z: CZ - 5.5, rotY: Math.PI / 2 });
  }

  private makeCab() {
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(-157.5, 0.9, CZ), Math.PI / 2, 0xf2b53a);
      if (v) { v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0; this.car = v; }
    } catch { this.car = null; }
  }

  private makePed() {
    try {
      const m = new CharacterModel(MODELS.woman ?? MODELS.man ?? Object.values(MODELS)[0]);
      m.applyLook(randomLook('casual', true, () => 0.37));
      m.object.position.set(CX + 1.6, 0, CZ + 1.9);
      m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip missing */ } }).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { this.ped = null; }
  }

  private arrowDir(): number {
    const n = Math.round(this.arrowA / (Math.PI / 2));
    return ((n % 4) + 4) % 4;
  }

  private start() {
    if (this.active || this.disposed) return;
    this.active = true; this.timeLeft = RUN_S; this.calls = 0;
    this.required = Math.floor(Math.random() * 4);
    this.lockout = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'backseat-navigator-duel', text: 'Arrow Call duel - 6 calls' });
    this.game.hud.toast('ARROW CALL DUEL', `Hold to call ${DIRS[this.required]} when the arrow points ${DIRS[this.required]}`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: 'fail', id: 'backseat-navigator-duel', text: 'Arrow Call duel over' });
    this.setHud('');
  }

  private callTurn() {
    if (!this.active || this.lockout > 0) return;
    const want = this.required * Math.PI / 2;
    let diff = this.arrowA - want;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    if (Math.abs(diff) <= TOL) {
      this.calls++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'arrow call' });
      this.game.hud.toast('ARROW CALLED!', `+${PAY.petty} dollars - ${this.calls}/${NEED}`);
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.calls >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'arrow call duel' });
        this.game.hud.toast('DUEL BANKED!', `All ${NEED} calls - +${PAY.job} dollars`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'backseat-navigator-duel', text: 'Arrow Call duel complete' });
        this.active = false; this.setHud('');
        return;
      }
      do { this.required = Math.floor(Math.random() * 4); } while (this.required === this.arrowDir() && Math.random() < 0.5);
    } else {
      this.timeLeft -= 10;
      this.lockout = 1;
      this.game.hud.toast('WRONG ARROW!', `The arrow points ${DIRS[this.arrowDir()]} -10s`);
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.pulse += d;
    this.arrowA += SPIN * d;
    this.arrow.rotation.y = this.arrowA;
    this.glowMat.emissiveIntensity = this.active ? 1.6 + Math.sin(this.pulse * 9) * 0.7 : 1.1 + Math.sin(this.pulse * 2.4) * 0.35;
    if (this.ped) this.ped.update(d);
    const p = this.game.player.position;
    const nearSpot = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    if (!this.active) {
      if (!this.game.player.vehicle && !this.game.dead && nearSpot) {
        (this.game as any).interact?.offer({
          id: 'nav-duel-start', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: `Start Arrow Call duel - ${NEED} calls, ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud(nearSpot && !this.game.player.vehicle ? `ARROW CALL - call the turn the arrow shows, ${PAY.petty} dollars each` : '');
      return;
    }
    this.timeLeft -= d;
    if (this.lockout > 0) this.lockout -= d;
    if (this.timeLeft <= 0) {
      this.game.hud.toast('TIME UP', `${this.calls}/${NEED} calls banked`);
      this.stop();
      return;
    }
    this.blip.x = CX; this.blip.z = CZ;
    this.game.frameBlips.push(this.blip);
    if (!this.game.player.vehicle && !this.game.dead && nearSpot) {
      (this.game as any).interact?.offer({
        id: 'nav-arrow-call', x: CX, y: 1, z: CZ, r: 6, priority: 4, hold: 1,
        label: `Hold to call ${DIRS[this.required]} - arrow shows ${DIRS[this.arrowDir()]}`,
        act: () => this.callTurn(),
      });
    }
    this.setHud(`ARROW CALL ${this.calls}/${NEED} - ${Math.ceil(this.timeLeft)}s - call ${DIRS[this.required]}, arrow ${DIRS[this.arrowDir()]}`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, calls: this.calls, required: DIRS[this.required], arrow: DIRS[this.arrowDir()], timeLeft: Math.ceil(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    try { if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car); } catch { /* gone */ }
    this.car = null;
    if (this.ped) { this.group.remove(this.ped.object); this.ped = null; }
    this.ring?.remove(); this.ring = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.glowMat.dispose();
    delete (this.game as any).backseatNavigatorDuel;
  }
}
