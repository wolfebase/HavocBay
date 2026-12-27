import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook, type ClipKey } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

// Neon Strip Busker Battle - the rival is the clock. A note only wins while
// the rival has just stolen your beat and the next one is open: answer the
// steal, not a song list. Place: pavement east of street x = 164, 176, -41.
const CX = 176, CZ = -41;
const RING_X = 172.5, RING_Z = -41; // answer ring, 8.5 m off the road centre
const NEAR = 300;
const BATTLE_TIME = 120;
const NEED = 6;
const STEAL_GAP = 1.0; // quiet beat between steals
const WINDOW = 2.6;    // how long a stolen note stays open
const NOTES = ['DO', 'RE', 'MI', 'FA'] as const;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  n.translate(x, y, z);
  p.push(tint(n, hex));
}

export class BuskerBattle implements System {
  static anchor = { x: CX, z: CZ, r: 30 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: RING_X, z: RING_Z, color: '#ff3cac', size: 9 };
  private ring: InstHandle | null = null;
  private frontGeo: THREE.BufferGeometry | null = null;
  private lampGeo: THREE.BufferGeometry | null = null;
  private lampMat = mats.unique({ color: 0x331111, emissive: 0xff3cac, emissiveIntensity: 0.6, roughness: 0.4 });
  private frontMat = mats.std({ vertexColors: true, roughness: 0.75 });
  private buskers: CharacterModel[] = [];
  private car: Vehicle | null = null;
  private active = false;
  private left = 0;
  private answers = 0;
  private noteIdx = -1;      // note the rival last stole
  private windowLeft = 0;    // > 0: the steal is open to answer
  private stealT = 0;        // counts down to the next steal (paused while open)
  private answerCd = 0;
  private lastRingScale = -1;
  private lastRingColor = -1;
  private lastLamp = -1;

  constructor(private game: Game) {
    (game as any).buskerBattle = this;
    this.group.name = 'busker-battle';
    game.gfx.scene.add(this.group);
    this.build();
    this.makeBuskers();
    this.spawnCar();
    this.ring = inst.add('ring', { x: RING_X, y: 0.05, z: RING_Z, scale: 2.6, color: 0xff3cac, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* HUD not ready */ }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  busy(): boolean { return this.active; }

  private build() {
    // Six PropKit props on the east pavement (x 173..180, z -48..-34), off the lanes.
    props.add(this.group, 'neon', { x: 173.2, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'BUSKER', color: 0xff3cac });
    props.add(this.group, 'floodlight', { x: 179.5, z: CZ - 6.5, rotY: Math.PI / 2, color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: 179.5, z: CZ + 6.5, color: 0xffd27a });
    props.add(this.group, 'sign', { x: 178.8, z: CZ + 4.2, rotY: -Math.PI / 2, text: 'BUSKER', color: 0x35e0ff });
    props.add(this.group, 'barrier', { x: 179.5, z: CZ - 2.5, rotY: Math.PI / 2, color: 0xff3cac });
    props.add(this.group, 'cones', { x: 179.5, z: CZ - 4.5, rotY: Math.PI / 2, color: 0xf0621c });
    this.buildFront();
    this.buildLampHead();
  }

  // One merged pink front facing the road: backboard, dark base, cyan trim,
  // two instrument stands and a hat tray - frontMat only.
  private buildFront() {
    const p: THREE.BufferGeometry[] = [];
    part(p, new THREE.BoxGeometry(0.18, 2.4, 7.2), 0xff3cac, 173.2, 1.2, CZ);       // pink backboard
    part(p, new THREE.BoxGeometry(0.5, 0.35, 7.6), 0x241a26, 173.2, 0.18, CZ);       // dark base
    part(p, new THREE.BoxGeometry(0.24, 0.16, 7.2), 0x35e0ff, 173.2, 2.48, CZ);     // cyan top trim
    part(p, new THREE.BoxGeometry(0.2, 0.12, 5.2), 0xfff2d0, 173.2, 1.95, CZ);      // warm-white strip
    part(p, new THREE.BoxGeometry(0.24, 2.4, 0.24), 0x1b1220, 173.2, 1.2, CZ - 3.55);
    part(p, new THREE.BoxGeometry(0.24, 2.4, 0.24), 0x1b1220, 173.2, 1.2, CZ + 3.55);
    // Instrument stand 1: pole, mic head, small amp body.
    part(p, new THREE.CylinderGeometry(0.04, 0.04, 1.5, 8), 0x2a2e34, 172.3, 0.75, CZ - 1.8);
    part(p, new THREE.SphereGeometry(0.12, 10, 8), 0xffd23f, 172.3, 1.55, CZ - 1.8);
    part(p, new THREE.BoxGeometry(0.45, 0.5, 0.35), 0x1b6f84, 172.3, 0.25, CZ - 1.8);
    // Instrument stand 2.
    part(p, new THREE.CylinderGeometry(0.04, 0.04, 1.5, 8), 0x2a2e34, 172.3, 0.75, CZ + 1.8);
    part(p, new THREE.SphereGeometry(0.12, 10, 8), 0x35e0ff, 172.3, 1.55, CZ + 1.8);
    part(p, new THREE.BoxGeometry(0.45, 0.5, 0.35), 0x1b6f84, 172.3, 0.25, CZ + 1.8);
    // Lamp pole (head is a separate mesh so it can pulse).
    part(p, new THREE.BoxGeometry(0.14, 2.5, 0.14), 0x2a2e34, 172.2, 1.25, CZ - 2.6);
    // Hat tray on the ground in front of the board.
    part(p, new THREE.CylinderGeometry(0.62, 0.5, 0.09, 14), 0x241a26, RING_X, 0.05, RING_Z + 2.2);
    part(p, new THREE.CylinderGeometry(0.64, 0.64, 0.04, 14), 0xffd23f, RING_X, 0.02, RING_Z + 2.2);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    this.frontGeo = geo;
    const mesh = new THREE.Mesh(geo, this.frontMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  // The moving thing: one stand-lamp head on lampMat, the only unique
  // emissive material in this feature - it pulses while a steal is open.
  private buildLampHead() {
    this.lampGeo = new THREE.SphereGeometry(0.2, 12, 9);
    const head = new THREE.Mesh(this.lampGeo, this.lampMat);
    head.position.set(172.2, 2.6, CZ - 2.6);
    head.castShadow = false; head.matrixAutoUpdate = false; head.updateMatrix();
    this.group.add(head);
  }

  private makeBuskers() {
    const spots: [number, number][] = [[174.6, CZ - 1.8], [174.6, CZ + 1.8]]; // [0] player, [1] rival
    for (let i = 0; i < 2; i++) {
      const m = new CharacterModel(i ? MODELS.woman : MODELS.man);
      try { m.applyLook(randomLook('casual', i === 1, () => 0.23 + i * 0.19)); } catch { /* default */ }
      m.object.position.set(spots[i][0], 0, spots[i][1]);
      m.object.rotation.y = -Math.PI / 2; // face the road / the answer ring
      m.whenReady.then(() => { if (!this.disposed) { try { m.play('idle', 0); } catch { /* clip optional */ } } }).catch(() => {});
      this.group.add(m.object);
      this.buskers.push(m);
    }
  }

  private spawnCar() {
    try {
      // Kerb bay 6.5 m off the road centre, facing along the street (z).
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(170.5, 0.9, CZ - 11), 0, 0xff3cac);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private play(i: number, clip: ClipKey) {
    const m = this.buskers[i]; if (!m) return;
    try { m.play(clip, 0.1); } catch { /* clip optional */ }
  }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'busker battle entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to play`);
      return;
    }
    this.active = true; this.left = BATTLE_TIME; this.answers = 0;
    this.noteIdx = -1; this.windowLeft = 0; this.stealT = 1.2; this.answerCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'busker-battle', text: 'Answer the rival steal' });
    this.game.hud.toast('BUSKER BATTLE', `Answer ${NEED} steals in ${BATTLE_TIME} seconds - ${PAY.job} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1.5, CZ) });
  }

  stop(won: boolean) {
    if (!this.active) return;
    this.active = false; this.windowLeft = 0;
    this.play(0, 'idle'); this.play(1, 'idle');
    this.setHud('');
    this.game.bus.emit('mission', { kind: won ? 'pass' : 'fail', id: 'busker-battle' });
  }

  // The rival steals: a new note (never the one just stolen) goes open.
  private steal() {
    let n = (this.noteIdx + 1) % NOTES.length;
    if (n === this.noteIdx) n = (n + 1) % NOTES.length;
    this.noteIdx = n;
    this.windowLeft = WINDOW;
    this.play(1, 'dance'); // rival takes the beat
    this.game.hud.toast('STEAL!', `The rival took ${NOTES[n]} - answer it now`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1.5, CZ) });
  }

  private tryAnswer() {
    if (!this.active || this.answerCd > 0) return;
    this.answerCd = 1.0;
    if (this.windowLeft > 0) {
      this.answers++;
      this.windowLeft = 0; this.stealT = STEAL_GAP;
      this.play(0, 'dance'); this.play(1, 'idle');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.7, position: new THREE.Vector3(RING_X, 1, RING_Z) });
      if (this.answers >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'busker steal answers' });
        this.game.hud.toast('BANKED', `${NEED} steals answered - +${PAY.job} dollars`);
        this.stop(true);
        return;
      }
      this.game.hud.toast(`STEAL ANSWERED ${this.answers}/${NEED}`, `${NOTES[this.noteIdx]} back in your hands - wait for the next steal`);
    } else {
      // Same beat: the rival has not stolen a fresh note yet - playing now costs time.
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('SAME BEAT!', 'No fresh steal - 10 seconds lost');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.6, position: new THREE.Vector3(RING_X, 1, RING_Z) });
      if (this.left <= 0) { this.game.hud.toast('TIME UP', 'The rival outlasted you'); this.stop(false); }
    }
  }

  private stepBattle(d: number) {
    if (this.windowLeft > 0) {
      this.windowLeft -= d;
      if (this.windowLeft <= 0) { this.windowLeft = 0; this.stealT = STEAL_GAP; }
    } else {
      this.stealT -= d;
      if (this.stealT <= 0) this.steal();
    }
    // Lamp pulses while a steal is open, rests dim pink otherwise.
    const open = this.windowLeft > 0;
    const want = open ? 1.6 + Math.sin(this.game.time * 12) * 1.1 : 0.6;
    if (Math.abs(this.lastLamp - want) > 0.05) {
      this.lastLamp = want;
      this.lampMat.emissive.setHex(open ? 0xffd23f : 0xff3cac);
      this.lampMat.emissiveIntensity = want;
    }
    const scale = open ? 3.0 : 2.6;
    const color = open ? 0xffd23f : 0xff3cac;
    if (this.ring && (this.lastRingScale !== scale || this.lastRingColor !== color)) {
      this.lastRingScale = scale; this.lastRingColor = color;
      this.ring.set(RING_X, 0.05, RING_Z, scale); this.ring.setColor(color);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const nearRing = (p.x - RING_X) ** 2 + (p.z - RING_Z) ** 2 < 36;
    this.game.frameBlips.push(this.blip);
    if (!this.active) {
      this.setHud('');
      if (nearRing && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'busker-steal-start', x: RING_X, y: 1, z: RING_Z, r: 6, priority: 4,
          label: `Start BUSKER battle - ${PAY.petty} dollars entry, ${PAY.job} for ${NEED} steal answers`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.left -= d;
    this.answerCd = Math.max(0, this.answerCd - d);
    if (this.left <= 0) { this.game.hud.toast('TIME UP', `${this.answers}/${NEED} answered - the steals ran out`); this.stop(false); return; }
    this.stepBattle(d);
    for (const m of this.buskers) { try { m.update(d); } catch { /* clip optional */ } }
    if (nearRing && !this.game.player.vehicle && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'busker-steal-answer', x: RING_X, y: 1, z: RING_Z, r: 6, priority: 5,
        label: this.windowLeft > 0
          ? `ANSWER THE STEAL - play ${NOTES[this.noteIdx]}  ${this.answers}/${NEED}`
          : `Wait for the rival steal  ${this.answers}/${NEED}`,
        act: () => this.tryAnswer(),
      });
    }
    this.setHud(this.windowLeft > 0
      ? `STEAL! Play ${NOTES[this.noteIdx]} - ${this.answers}/${NEED} - ${Math.ceil(this.left)}s`
      : `Wait for the steal - ${this.answers}/${NEED} - ${Math.ceil(this.left)}s`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.ring?.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.frontGeo?.dispose();
    this.lampGeo?.dispose();
    this.lampMat.dispose(); this.frontMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).buskerBattle;
  }
}
