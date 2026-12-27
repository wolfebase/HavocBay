/**
 * S660 — Casino Chip Runner: hot chips, cold hands.
 * At the chip cage on the pavement east of street x = 164 (176, 114) start a 3-minute
 * run: 5 chip stops in order around the plaza, each a hold-to-work 1 s offer
 * paying PAY.petty. Bank all 5 and the cage pays PAY.score. A roaming dealer
 * ped patrols the plaza; while you are carrying chips (after the first
 * pickup) he hunts you — a catch raises wanted by about one star
 * (addHeat(100)). One blip, one ped, idle when no run is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Getaway } from './Getaway';

const CAGE_X = 176, CAGE_Z = 114;         // rest front: CHIPS sign + one 2.5 m ring, 9 m from the CONVOY front at (176, 123), 18 m from the LIFT front at (176, 132); centre (185, 121) - (9, 7), plaza
const RUN_SECONDS = 180;
const NEAR = 300;                          // camera cull for the static cage dressing
const CHIP_FY = 0;                         // plaza ground height
// Chip stops, relative to the plaza centre (185, 119): roulette, blackjack x3, slots.
const STOPS: readonly [number, number][] = [
  [-6.4, -4.5], [5.2, -5.5], [5.2, -1.3], [5.2, 2.9], [-3.5, 6.0],
];
const PATROL: readonly [number, number][] = [
  [-9, -7], [-7.5, -4.5], [0, -1.5], [6.5, -1.3], [-3.5, 6.0], [0, 0],
];
const CHIP_COLORS = [0xc2262c, 0x1f6b4a, 0x2456a8, 0x141416, 0xc9a227];

export class CasinoChipRunner implements System {
  static anchor = { x: CAGE_X, z: CAGE_Z, r: 50 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // cage, chip stacks and dealer: run only, hidden at rest
  private cageRing!: InstHandle;
  private chipRing!: InstHandle;
  private chipBeam!: InstHandle;
  private chipStack!: THREE.Mesh;
  private blip: Blip = { x: CAGE_X, z: CAGE_Z, color: '#ffd76a', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private index = 0;
  private timeLeft = 0;
  private grace = 0;          // seconds of dealer grace after a catch
  private runs = 0;
  private dealer: CharacterModel | null = null;
  private dealerPos = { x: CAGE_X, z: CAGE_Z };
  private patrolIdx = 0;
  private cage = { x: CAGE_X, z: CAGE_Z };
  private centre = { x: 185, z: 119 };
  private floorY = CHIP_FY;
  private resolved = false;
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[235, 54, 'the coal hatch'], [235, -28, 'the laundry door']], 90, 'hot chips');
    (game as any).casinoChipRunner = this;
    this.group.name = 'casino-chip-runner';
    this.runGroup.name = 'casino-chip-runner-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    // At rest a visitor sees only this: one CHIPS sign and one 2.5 m ring.
    props.add(this.group, 'sign', { x: CAGE_X, z: CAGE_Z, rotY: -Math.PI / 2, text: 'CHIPS', color: 0xffd76a });
    this.buildDressing();
    this.cageRing = inst.add('ring', { x: CAGE_X, y: CHIP_FY + 0.06, z: CAGE_Z, scale: 2.5, color: 0xc9a227, owner: this.group });
    this.chipRing = inst.add('ring', { x: CAGE_X, y: CHIP_FY + 0.06, z: CAGE_Z, scale: 2, color: 0xffd76a, owner: this.group, visible: false });
    this.chipBeam = inst.add('beam', { x: CAGE_X, y: CHIP_FY, z: CAGE_Z, sx: 0.5, sy: 7, sz: 0.5, color: 0xffd76a, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9c4;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'Busted'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'chip-runner', name: 'CHIP RUNNER', glyph: 'C', bg: '#5a1016',
        rows: () => [
          { t: 'Casino Chip Runner', s: this.running ? `Chip ${this.index + 1}/5 - ${Math.ceil(this.timeLeft)}s left` : '3 minutes, 5 chips, dodge the dealer, then get away', c: '#ffd76a' },
          { t: 'Start a run', s: this.running ? 'Run live' : `5 chips, then get away - finish pays ${PAY.score} dollars`, act: () => this.tryStart() },
        ],
      });
    } catch { /* phone optional */ }
  }

  // ---- setup ------------------------------------------------------------

  private buildDressing() {
    // Old cashier's cage: walnut counter, cream marble top, brass grille with round window,
    // two posts carrying a curved roof, chip stacks in front, green banker's lamp.
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material, name: string) => {
      const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat); mesh.name = name; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.runGroup.add(mesh);
    };
    const box = (list: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); list.push(g);
    };
    const walnut: THREE.BufferGeometry[] = [], marble: THREE.BufferGeometry[] = [], brass: THREE.BufferGeometry[] = [], dark: THREE.BufferGeometry[] = [];
    box(walnut, CAGE_X, 0.55, CAGE_Z, 3.4, 1.1, 1.0);
    box(walnut, CAGE_X - 1.75, 0.55, CAGE_Z, 0.12, 1.1, 1.0); box(walnut, CAGE_X + 1.75, 0.55, CAGE_Z, 0.12, 1.1, 1.0);
    box(marble, CAGE_X, 1.12, CAGE_Z, 3.6, 0.08, 1.15);
    // two posts that carry the roof
    box(brass, CAGE_X - 1.6, 1.75, CAGE_Z - 0.5, 0.1, 1.5, 0.1); box(brass, CAGE_X + 1.6, 1.75, CAGE_Z - 0.5, 0.1, 1.5, 0.1);
    box(brass, CAGE_X - 1.6, 1.75, CAGE_Z + 0.5, 0.1, 1.5, 0.1); box(brass, CAGE_X + 1.6, 1.75, CAGE_Z + 0.5, 0.1, 1.5, 0.1);
    // brass grille 1.2 m high on the west face, with a round window
    for (let i = 0; i < 8; i++) box(brass, CAGE_X - 1.75, 1.75, CAGE_Z - 0.55 + i * 0.16, 0.06, 1.2, 0.06);
    box(brass, CAGE_X - 1.75, 2.32, CAGE_Z, 0.06, 0.06, 1.2); box(brass, CAGE_X - 1.75, 1.18, CAGE_Z, 0.06, 0.06, 1.2);
    const ringGeo = new THREE.TorusGeometry(0.22, 0.035, 8, 20); ringGeo.translate(CAGE_X - 1.8, 1.85, CAGE_Z);
    const paneGeo = new THREE.CircleGeometry(0.2, 20); paneGeo.rotateY(-Math.PI / 2); paneGeo.translate(CAGE_X - 1.78, 1.85, CAGE_Z);
    mk([ringGeo], mats.std({ color: 0xb8924e, roughness: 0.3, metalness: 0.8 }), 'chip-grille-window');
    const pane = new THREE.Mesh(paneGeo, mats.std({ color: 0xcfe4e8, roughness: 0.1, transparent: true, opacity: 0.4 }));
    pane.castShadow = false; this.runGroup.add(pane);
    // curved roof: three angled slabs
    for (let i = -1; i <= 1; i++) {
      const slab = new THREE.BoxGeometry(3.8, 0.07, 0.65).toNonIndexed();
      slab.rotateX(i * 0.32); slab.translate(CAGE_X, 2.62 - Math.abs(i) * 0.08, CAGE_Z + i * 0.55); dark.push(slab);
    }
    mk(walnut, mats.look('wood'), 'chip-cage-counter');
    mk(marble, mats.std({ color: 0xefe4cc, roughness: 0.45 }), 'chip-cage-top');
    mk(brass, mats.std({ color: 0xb8924e, roughness: 0.3, metalness: 0.8 }), 'chip-cage-grille');
    mk(dark, mats.std({ color: 0x3f5a47, roughness: 0.6 }), 'chip-cage-roof');
    // stacks of big chips (0.3 m, five colours, white edge marks) in front (+x)
    CHIP_COLORS.forEach((col, i) => {
      const parts: THREE.BufferGeometry[] = [], whites: THREE.BufferGeometry[] = [];
      const h = 0.35 + (i % 3) * 0.22, n = Math.round(h / 0.12);
      for (let k = 0; k < n; k++) {
        const disc = new THREE.CylinderGeometry(0.15, 0.15, 0.1, 16); disc.translate(CAGE_X + 1.15, 0.06 + k * 0.12, CAGE_Z - 0.9 + i * 0.45); parts.push(disc);
        const edge = new THREE.CylinderGeometry(0.155, 0.155, 0.02, 16); edge.translate(CAGE_X + 1.15, 0.1 + k * 0.12, CAGE_Z - 0.9 + i * 0.45); whites.push(edge);
      }
      mk(parts, mats.std({ color: col, roughness: 0.4 }), `chip-stack-${i}`);
      mk(whites, mats.std({ color: 0xf2ead8, roughness: 0.5 }), `chip-edge-${i}`);
    });
    // green glass banker's lamp on the counter
    const lampBase = new THREE.CylinderGeometry(0.09, 0.11, 0.06, 12); lampBase.translate(CAGE_X + 0.9, 1.2, CAGE_Z - 0.25);
    const shade = new THREE.CylinderGeometry(0.05, 0.16, 0.22, 12); shade.translate(CAGE_X + 0.9, 1.38, CAGE_Z - 0.25);
    const glowGeo = new THREE.SphereGeometry(0.07, 10, 8); glowGeo.translate(CAGE_X + 0.9, 1.3, CAGE_Z - 0.25);
    mk([lampBase], mats.std({ color: 0xb8924e, roughness: 0.3, metalness: 0.8 }), 'bankers-lamp-base');
    mk([shade], mats.std({ color: 0x2e7d5b, roughness: 0.15, transparent: true, opacity: 0.75, emissive: 0x2e8f6b, emissiveIntensity: 0.9 }), 'bankers-lamp-shade');
    mk([glowGeo], mats.basic({ color: 0xffc27a }), 'bankers-lamp-glow');
    // Movable chip stack (one small mesh, repositioned per stop).
    this.chipStack = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.22, 16), mats.std({ color: 0xc2262c, roughness: 0.4 }));
    this.chipStack.name = 'chip-runner-stack'; this.chipStack.castShadow = false;
    this.chipStack.visible = false;
    this.runGroup.add(this.chipStack);
  }

  /** Cage / centre are fixed at (176, 114) / (185, 121); nothing indoor to resolve. */
  private resolve() {
    if (this.resolved) return;
    this.cage = { x: CAGE_X, z: CAGE_Z };
    this.centre = { x: CAGE_X + 9, z: CAGE_Z + 7 };
    this.floorY = CHIP_FY;
    this.resolved = true;
  }

  private stopPos(i: number) {
    const s = STOPS[i] ?? STOPS[0];
    return { x: this.centre.x + s[0], z: this.centre.z + s[1] };
  }

  private tryStart() {
    if (this.disposed || this.running || this.game.dead || this.game.player.vehicle) return;
    this.resolve();
    const p = this.game.player.position;
    if (Math.hypot(p.x - this.cage.x, p.z - this.cage.z) > 6) {
      this.game.hud.toast('CHIP RUNNER', 'Go to the chip cage first');
      return;
    }
    this.startRun();
  }

  private startRun() {
    if (this.running) return;
    this.running = true; this.runGroup.visible = true; this.index = 0; this.timeLeft = RUN_SECONDS; this.grace = 0;
    this.dealerPos = { ...this.cage }; this.patrolIdx = 0;
    this.spawnDealer();
    this.showChipMarker();
    this.game.bus.emit('mission', { kind: 'start', id: 'casino-chip-runner', text: 'Run 5 chips - dodge the dealer, then get away' });
    this.game.hud.toast('CHIP RUNNER', `5 chips in 3 minutes, then get away - finish pays ${PAY.score} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnDealer() {
    if (this.dealer) return;
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('business', false, () => 0.41)); } catch { /* default look */ }
    m.object.position.set(this.dealerPos.x, this.floorY, this.dealerPos.z);
    m.object.rotation.y = 0;
    this.runGroup.add(m.object);
    m.whenReady.then(() => { try { m.play('walk', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.dealer = m;
  }

  private showChipMarker() {
    const s = this.stopPos(this.index);
    this.chipRing.set(s.x, this.floorY + 0.06, s.z, 2); this.chipRing.setVisible(true);
    this.chipBeam.set(s.x, this.floorY, s.z, 1); this.chipBeam.setVisible(true);
    this.chipStack.position.set(s.x, this.floorY + 0.15, s.z);
    this.chipStack.visible = true;
    const mat = this.chipStack.material as THREE.MeshStandardMaterial;
    // Shared stack colour cycles per stop via a fresh shared material lookup by index colour is unsafe to mutate,
    // so tint only through the ring/beam; the stack stays red/gold-trimmed.
    void mat;
    this.blip.x = s.x; this.blip.z = s.z; this.blip.color = '#ffd76a'; this.blip.size = 9;
  }

  private collectChip() {
    if (!this.running) return;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'casino chip run' });
    this.game.hud.toast(`CHIP ${this.index + 1}/5`, `+${PAY.petty} dollars - carrying hot chips`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.index++;
    if (this.index >= STOPS.length) { if (!this.getaway.on) { this.chipRing.setVisible(false); this.chipBeam.setVisible(false); this.chipStack.visible = false; this.setHud(''); this.getaway.start(() => this.finishRun(), () => this.endRun(false, 'The getaway failed')); } return; }
    this.showChipMarker();
  }

  private finishRun() {
    this.runs++;
    this.game.bus.emit('cash', { amount: PAY.score, reason: 'casino chip run complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'casino-chip-runner', text: `All 5 chips banked - +${PAY.score} dollars` });
    this.game.hud.toast('CHIPS BANKED!', `Run complete - +${PAY.score} dollars`);
    this.endRun(true);
  }

  private endRun(_ok = false, _why = '') {
    if (!this.running) return;
    this.getaway.stop();
    this.running = false;
    this.chipRing.setVisible(false); this.chipBeam.setVisible(false);
    this.cageRing.set(this.cage.x, this.floorY + 0.06, this.cage.z, 2.5); this.cageRing.setVisible(true);
    this.chipStack.visible = false;
    this.runGroup.visible = false;
    if (this.dealer) { this.runGroup.remove(this.dealer.object); this.dealer = null; }
    this.setHud('');
    if (!_ok && _why) this.game.hud.toast('RUN OVER', _why);
  }

  private onTimeout() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'casino-chip-runner', text: `Time up on chip ${this.index + 1}/5` });
    this.game.hud.toast('TIME UP', `Out of time on chip ${this.index + 1} of 5`);
    this.endRun(false);
  }

  private catchPlayer() {
    this.grace = 10;
    try { this.game.wanted?.addHeat(100); } catch { /* wanted optional */ }
    this.game.hud.toast('SPOTTED!', 'Dealer caught you carrying chips - wanted +1 star');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.patrolIdx = 0; // dealer falls back to the cage
  }

  private updateDealer(dt: number) {
    const d = this.dealer; if (!d) return;
    const carrying = this.index > 0;
    let tx = this.centre.x + (PATROL[this.patrolIdx % PATROL.length][0]);
    let tz = this.centre.z + (PATROL[this.patrolIdx % PATROL.length][1]);
    let speed = 2.1;
    const pp = this.game.player.position;
    if (carrying && this.grace <= 0 && !this.game.player.vehicle && !this.game.dead) {
      tx = pp.x; tz = pp.z; speed = 3.4;
    }
    const dx = tx - d.object.position.x, dz = tz - d.object.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 0.6) {
      const step = Math.min(dist, speed * dt);
      d.object.position.x += (dx / dist) * step;
      d.object.position.z += (dz / dist) * step;
      d.object.rotation.y = Math.atan2(dx, dz);
      if (dist < 120) { try { d.play('walk', 0.1); } catch { /* clip optional */ } }
    } else {
      this.patrolIdx = (this.patrolIdx + 1) % PATROL.length;
      if (dist < 120) { try { d.play('idle', 0.15); } catch { /* clip optional */ } }
    }
    if (dist < 120) { try { d.update(dt); } catch { /* model not ready */ } }
    this.dealerPos.x = d.object.position.x; this.dealerPos.z = d.object.position.z;
    if (carrying && this.grace <= 0 && !this.game.player.vehicle && !this.game.dead
      && Math.hypot(pp.x - d.object.position.x, pp.z - d.object.position.z) < 2.4) this.catchPlayer();
  }

  // ---- per-frame ----------------------------------------------------------

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    if (this.disposed) return;
    this.resolve();
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - this.cage.x, cam.z - this.cage.z) < NEAR;
    this.group.visible = camNear || this.running;
    if (!this.running) {
      // At rest: only the CHIPS sign and its 2.5 m ring (runGroup stays hidden, run markers off).
      this.runGroup.visible = false;
      this.chipRing.setVisible(false); this.chipBeam.setVisible(false); this.chipStack.visible = false;
      this.cageRing.set(this.cage.x, this.floorY + 0.06, this.cage.z, 2.5); this.cageRing.setVisible(true);
      if (!camNear) return;
      this.blip.x = this.cage.x; this.blip.z = this.cage.z; this.blip.color = '#ffd76a'; this.blip.size = 8;
      if (Math.hypot(cam.x - this.cage.x, cam.z - this.cage.z) < 200) this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.dead && !this.game.player.vehicle
        && (p.x - this.cage.x) ** 2 + (p.z - this.cage.z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'casino-chip-runner-cage', x: this.cage.x, y: this.floorY + 1, z: this.cage.z, r: 4.5, priority: 4,
          label: `Start chip run - 5 chips, then get away, finish pays ${PAY.score} dollars`,
          act: () => this.startRun(),
        });
      }
      this.setHud('');
      return;
    }
    // Live run: timer, blip, chip offer, dealer.
    this.cageRing.set(this.cage.x, this.floorY + 0.06, this.cage.z, 2.5); this.cageRing.setVisible(true);
    this.timeLeft -= dt;
    if (this.grace > 0) this.grace -= dt;
    if (this.timeLeft <= 0) { this.onTimeout(); return; }
    this.chipRing.set(this.blip.x, this.floorY + 0.06, this.blip.z, 2 + Math.sin(this.game.time * 5) * 0.35);
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const carrying = this.index > 0;
    if (!this.game.dead && !this.game.player.vehicle
      && (p.x - this.blip.x) ** 2 + (p.z - this.blip.z) ** 2 < 12.25) {
      (this.game as any).interact?.offer({
        id: 'casino-chip-runner-chip', x: this.blip.x, y: this.floorY + 1, z: this.blip.z, r: 3.5, priority: 5, hold: 1,
        label: `Work chip ${this.index + 1}/5 - hold to work, +${PAY.petty} dollars`,
        act: () => this.collectChip(),
      });
    }
    if (this.dealer && Math.hypot(cam.x - this.dealerPos.x, cam.z - this.dealerPos.z) < 250) this.updateDealer(dt);
    const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
    this.setHud(`CHIP ${this.index + 1}/5 ${carrying ? '- CARRYING HOT CHIPS' : ''} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - this.blip.x, p.z - this.blip.z))}m`);
  }

  busy(): boolean { return this.running || this.getaway.on; }

  debug() {
    return {
      active: this.running, visible: this.group.visible, running: this.running,
      index: this.index, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      runs: this.runs, dealer: !!this.dealer, cageX: this.cage.x, cageZ: this.cage.z,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.running = false;
    if (this.dealer) { this.runGroup.remove(this.dealer.object); this.dealer = null; }
    try { this.cageRing.remove(); this.chipRing.remove(); this.chipBeam.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).casinoChipRunner;
  }
}
