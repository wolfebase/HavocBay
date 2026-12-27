/**
 * S3204 Crown Heights Street Chase - the runner answers your body.
 * One runner ped patrols the north pavement (z = -12) of street z = 0,
 * ground y 0, CX -36, CZ -12, hours 19:00-02:00. Sprint within 8 m and
 * he dodges into the nearest of three alley mouths; stand still for 3 s
 * and he slows to walking. Corner him with one 2 s hold at an alley
 * mouth for PAY.job. Reach the third alley and he is gone for 30 s.
 * Heat rises 1 star only if you use a weapon.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -36, CZ = -12; // rest front: CHASE sign + 2.5 m ring at (-36, -12)
const NEAR = 300;
const HOME_X = -50, HOME_Z = -12, FAR_X = -22;
const ALLEYS = [-46, -36, -26]; // alley mouths on the z = -12 pavement, mouths face the street
const ALLEY_DEPTH = -19.5;
const SPRINT_SPEED = 6, DODGE_DIST = 8, STILL_S = 3, WALK_SPD = 1.6, JOG_SPD = 3.2, DODGE_SPD = 5.2, CORNER_S = 2, GONE_S = 30;

type State = 'patrol' | 'dodge' | 'alley' | 'gone';

export class CrownStreetChase implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // alley mouths and start markers: only while a chase is live
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff4444', size: 9 };
  private active = false;
  private state: State = 'patrol';
  private runner: CharacterModel | null = null;
  private rx = HOME_X;
  private rz = HOME_Z;
  private dir = 1;
  private speed = 0;
  private alley = -1; // alley the runner is dodging into / hiding in
  private visited = new Set<number>();
  private stillT = 0;
  private goneT = 0;
  private nextIn = 8;
  private heatGiven = false;
  private myGeos: THREE.BufferGeometry[] = [];
  private sirenMat: THREE.MeshBasicMaterial | null = null;
  private lastSirenPhase = -1;
  private farHidden = false;
  private ringShown = true;
  private lastRx = NaN; private lastRz = NaN; private lastRot = NaN;
  private rot = 1;
  private disposed = false;
  private onShot = (e: { byPlayer: boolean }) => { if (!this.disposed && this.active && e.byPlayer && !this.heatGiven) { this.heatGiven = true; try { this.game.wanted.addHeat(100); } catch { /* wanted optional */ } this.game.hud.toast('WEAPON USED', 'Heat up - one star'); } };

  constructor(private game: Game) {
    (game as any).crownStreetChase = this;
    this.group.name = 'crown-street-chase';
    this.runGroup.name = 'crown-street-chase-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    // At rest: only the CHASE sign and one 2.5 m ring at (-36, -12).
    // Alley mouths and start markers appear only while a chase is live.
    props.add(this.group, 'sign', { x: CX, z: CZ - 4.6, rotY: 0, text: 'CHASE', color: 0xff4444 });
    this.buildKit();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffcc33, owner: this.group, visible: true });
    this.makeRunner();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('shot', this.onShot);
    this.registerPhone();
  }

  private setRing(shown: boolean) {
    if (shown === this.ringShown) return;
    this.ringShown = shown; this.ring.setVisible(shown);
  }

  /** Chase kit as three merged meshes only: standing posts / barriers /
   *  lamps, alley mouths and start markers share ONE vertex-colour
   *  material; every glow strip shares ONE basic material; the siren
   *  cells share ONE pulsing material. Plus the PropKit sign: 4
   *  materials in this file total. Standing kit stays up at rest,
   *  alley / marker kit only while a chase is live. */
  private buildKit() {
    const parts: THREE.BufferGeometry[] = []; // run-only: alleys + markers
    const glow: THREE.BufferGeometry[] = [];
    const standing: THREE.BufferGeometry[] = []; // always up, on the pavement
    const standGlow: THREE.BufferGeometry[] = []; // lamp heads
    const sirens: THREE.BufferGeometry[] = []; // one mesh, pulsed by colour
    const P = (list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => {
      g.translate(x, y, z);
      const t = g.toNonIndexed(); const n = t.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      t.setAttribute('color', new THREE.BufferAttribute(a, 3)); list.push(t);
    };
    // Standing kit: posts, barriers and lamps on the z = -12 pavement
    // (3 m clear of the z = 0 road kerb, nothing in a driving lane).
    for (const x of [-51, -43, -41, -33, -29, -21]) {
      P(standing, new THREE.BoxGeometry(0.42, 0.22, 0.42), 0x22242a, x, 0.11, -12.5); // foot
      P(standing, new THREE.BoxGeometry(0.13, 2.2, 0.13), 0x3a3f46, x, 1.32, -12.5); // post
      P(standing, new THREE.BoxGeometry(0.32, 0.12, 0.32), 0xff4444, x, 2.46, -12.5); // cap
      P(sirens, new THREE.BoxGeometry(0.36, 0.22, 0.36), 0xff3333, x, 2.66, -12.5); // siren cell
    }
    for (const x of [-48, -40, -34, -28, -22]) {
      P(standing, new THREE.BoxGeometry(0.16, 0.85, 0.16), 0x2e3136, x - 1.05, 0.43, -12.2); // legs
      P(standing, new THREE.BoxGeometry(0.16, 0.85, 0.16), 0x2e3136, x + 1.05, 0.43, -12.2);
      P(standing, new THREE.BoxGeometry(2.3, 0.22, 0.08), 0xd8322a, x, 0.78, -12.2); // red plank
      P(standing, new THREE.BoxGeometry(2.3, 0.22, 0.08), 0xe8e4da, x, 0.48, -12.2); // white plank
    }
    for (const x of [-50, -42, -30, -22]) {
      P(standing, new THREE.BoxGeometry(0.14, 3.4, 0.14), 0x2e3136, x, 1.7, -13.4); // lamp pole
      P(standing, new THREE.BoxGeometry(0.1, 0.1, 0.9), 0x2e3136, x, 3.4, -12.95); // arm toward the pavement
      P(standGlow, new THREE.BoxGeometry(0.5, 0.12, 0.26), 0xffd98a, x, 3.32, -12.6); // lamp head
    }
    const tones = [0x6e4438, 0x7a4d3d, 0x5f3d33];
    for (let i = 0; i < ALLEYS.length; i++) {
      const x = ALLEYS[i];
      P(parts, new THREE.BoxGeometry(3.4, 3.6, 0.4), 0x17181c, x, 1.8, -17.4); // dark recess
      P(parts, new THREE.BoxGeometry(0.28, 3.8, 0.5), tones[i % 3], x - 1.7, 1.9, -16.9); // jambs
      P(parts, new THREE.BoxGeometry(0.28, 3.8, 0.5), tones[(i + 1) % 3], x + 1.7, 1.9, -16.9);
      P(parts, new THREE.BoxGeometry(3.7, 0.35, 0.5), 0x2e2a26, x, 3.85, -16.9); // lintel
      P(parts, new THREE.BoxGeometry(3.4, 0.06, 0.8), 0x3d3a33, x, 0.03, -16.2); // threshold
      P(parts, new THREE.BoxGeometry(0.18, 0.03, 1.6), 0x8a8478, x - 1.1, 0.02, -14.6); // pavement guides
      P(parts, new THREE.BoxGeometry(0.18, 0.03, 1.6), 0x8a8478, x + 1.1, 0.02, -14.6);
      P(glow, new THREE.BoxGeometry(3.4, 0.12, 0.06), i % 2 ? 0xffcc33 : 0xff4444, x, 3.68, -16.62);
      P(glow, new THREE.BoxGeometry(3.0, 0.04, 0.15), 0xffcc33, x, 0.06, -16.2);
    }
    // Start markers: dark pads with glowing centres at both ends and the centre.
    for (const x of [HOME_X, CX, FAR_X]) {
      P(parts, new THREE.BoxGeometry(1.4, 0.04, 1.4), 0x2c2c30, x, 0.02, CZ);
      P(glow, new THREE.BoxGeometry(0.9, 0.04, 0.9), 0xffcc33, x, 0.05, CZ);
    }
    const stdMat = mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 });
    const glowMat = mats.basic({ vertexColors: true });
    this.sirenMat = mats.uniqueBasic({ color: 0xff3333 });
    const merge = (list: THREE.BufferGeometry[], mat: THREE.Material, parent: THREE.Object3D) => {
      const geo = mergeGeometries(list, false); list.forEach((g) => g.dispose());
      if (!geo) return;
      this.myGeos.push(geo);
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      parent.add(m);
    };
    merge(standing, stdMat, this.group);
    merge(standGlow, glowMat, this.group);
    merge(sirens, this.sirenMat, this.group);
    merge(parts, stdMat, this.runGroup);
    merge(glow, glowMat, this.runGroup);
  }

  /** Write the runner position / facing only when they actually changed. */
  private syncRunner() {
    const r = this.runner; if (!r) return;
    if (this.rx !== this.lastRx || this.rz !== this.lastRz) {
      this.lastRx = this.rx; this.lastRz = this.rz;
      r.object.position.set(this.rx, 0, this.rz);
    }
    if (this.rot !== this.lastRot) { this.lastRot = this.rot; r.object.rotation.y = this.rot; }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, state: this.state, alleys: this.visited.size, stillT: Math.round(this.stillT * 10) / 10, heatGiven: this.heatGiven, nextIn: Math.round(this.nextIn), hoursOpen: this.hoursOpen(), busy: this.busy() };
  }

  private hoursOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 19 || h < 2; }

  private makeRunner() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('gang', false, () => 0.41));
      m.object.position.set(this.rx, 0, this.rz);
      m.object.visible = false; // hidden at rest; shown by start()
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip loading */ } }).catch(() => {});
      this.group.add(m.object);
      this.runner = m;
    } catch { this.runner = null; }
  }

  private registerPhone() {
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'crown-chase', name: 'SIREN WATCH', glyph: 'C', bg: '#8f1f2e',
        rows: () => [
          { t: this.active ? `Runner: ${this.state}` : 'Crown Heights Street Chase', s: this.active ? 'Sprint near him - he dodges into an alley' : `Next chase in ${Math.ceil(this.nextIn)}s, 19:00-02:00`, c: '#ffcc33' },
          { t: 'Call the runner now', s: `Cornering him pays ${PAY.job} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true; this.state = 'patrol';
    this.rx = HOME_X; this.rz = HOME_Z; this.dir = 1; this.speed = 0;
    this.alley = -1; this.visited.clear(); this.stillT = 0; this.heatGiven = false;
    if (this.runner) this.runner.object.visible = true;
    this.runGroup.visible = true;
    this.setRing(false);
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-street-chase', text: 'The runner is on the pavement - sprint to make him dodge' });
    this.game.hud.toast('RUNNER ON THE PAVEMENT', 'Sprint within 8 m - he dodges into an alley');
  }

  stop() { this.endChase(false); }

  private endChase(paid: boolean, gone = false) {
    if (!this.active) return;
    this.active = false; this.state = 'gone'; this.speed = 0;
    this.rx = HOME_X; this.rz = HOME_Z; this.rot = 1;
    if (this.runner) { this.runner.object.visible = false; this.syncRunner(); }
    this.runGroup.visible = false;
    this.nextIn = gone ? GONE_S : 90 + Math.random() * 60;
    this.setRing(true);
    this.setHud('');
    if (paid) this.game.bus.emit('mission', { kind: 'pass', id: 'crown-street-chase', text: 'Runner cornered in the alley' });
    else this.game.bus.emit('mission', { kind: 'fail', id: 'crown-street-chase', text: gone ? 'Runner reached the third alley and vanished' : 'Chase called off' });
  }

  /** One 2 s hold at the alley mouth corners the runner and pays. */
  private corner() {
    if (!this.active || this.state !== 'alley' || this.alley < 0) return;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'cornered the runner in a Crown Heights alley' });
    this.game.hud.toast('CORNERED!', `+${PAY.job} dollars - alley ${this.alley + 1} of 3`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.endChase(true);
  }

  /** Move the runner toward (tx, tz) at spd; returns true on arrival. */
  private moveTo(tx: number, tz: number, spd: number, d: number): boolean {
    const dx = tx - this.rx, dz = tz - this.rz, dist = Math.hypot(dx, dz);
    if (dist < 0.6) { this.speed = 0; return true; }
    this.speed = spd;
    this.rx += (dx / dist) * spd * d;
    this.rz += (dz / dist) * spd * d;
    this.rot = Math.atan2(dx, dz);
    return false;
  }

  /** True when the player ride (or player on foot) is within 60 m of the kit. */
  private nearRide(): boolean {
    const r = this.game.player?.vehicle?.position ?? this.game.player?.position;
    return !!r && (r.x - CX) ** 2 + (r.z - CZ) ** 2 < 60 * 60;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if (this.disposed || (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) {
      // Far: do no work, and never hide anything within 60 m of the camera
      // or the player ride (a camera past 300 m is past 60 m from every part).
      if (!this.disposed && !this.farHidden && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > 60 * 60 && !this.nearRide()) {
        this.farHidden = true; this.group.visible = false; this.setHud('');
      }
      return;
    }
    if (this.farHidden) { this.farHidden = false; this.group.visible = true; }
    // Siren cells pulse red/blue, but only write the colour when it flips.
    const phase = Math.floor(this.game.time * 2) % 2;
    if (phase !== this.lastSirenPhase) {
      this.lastSirenPhase = phase;
      this.sirenMat?.color.setHex(phase ? 0x3366ff : 0xff3333);
    }
    const d = Math.min(dt, 0.05);
    if (!this.active) {
      if (this.hoursOpen()) {
        this.nextIn -= d;
        if (this.nextIn <= 0) this.start();
      }
      if (!this.active) {
        const p = this.game.player?.position;
        this.setHud(p && Math.hypot(p.x - CX, p.z - CZ) < 40 && this.hoursOpen() ? `Runner next in ${Math.ceil(this.nextIn)}s - sprint near him when he runs` : '');
        return;
      }
    }
    if (this.runner) { try { this.runner.update(d); } catch { /* clip loading */ } }
    const p = this.game.player?.position;
    if (!p || this.game.dead) { this.setHud(''); return; }
    this.game.frameBlips.push(this.blip);
    const playerSpeed = Math.hypot(this.game.player.velocity.x, this.game.player.velocity.z);
    const inVehicle = !!this.game.player.vehicle;
    this.stillT = !inVehicle && playerSpeed < 0.5 ? this.stillT + d : 0;
    const distToRunner = Math.hypot(p.x - this.rx, p.z - this.rz);
    if (this.state === 'patrol') {
      // Sprint signal: dodge into the nearest alley.
      if (!inVehicle && playerSpeed > SPRINT_SPEED && distToRunner < DODGE_DIST) {
        let best = 0, bd = Infinity;
        for (let i = 0; i < ALLEYS.length; i++) { const dd = Math.abs(ALLEYS[i] - this.rx); if (dd < bd) { bd = dd; best = i; } }
        this.alley = best; this.state = 'dodge';
        this.game.hud.toast('HE DODGED!', `Into alley ${best + 1} - cut him off at the mouth`);
      } else {
        // Still signal: standing still for 3 s slows him to walking.
        const spd = this.stillT >= STILL_S ? WALK_SPD : JOG_SPD;
        if (this.rx <= HOME_X) this.dir = 1; else if (this.rx >= FAR_X) this.dir = -1;
        this.moveTo(this.rx + this.dir * 2, HOME_Z, spd, d);
        if (this.stillT >= STILL_S) this.setHud(`Runner slowed - ${Math.ceil(distToRunner)} m away, keep still`);
        else this.setHud(distToRunner < 30 ? `Runner on the pavement - sprint within ${DODGE_DIST} m to flush him` : '');
      }
    } else if (this.state === 'dodge') {
      const mouthX = ALLEYS[this.alley];
      if (Math.abs(this.rx - mouthX) > 0.8 || this.rz > HOME_Z + 0.3) {
        this.moveTo(mouthX, HOME_Z, DODGE_SPD, d);
      } else if (this.moveTo(mouthX, ALLEY_DEPTH, DODGE_SPD, d)) {
        this.state = 'alley';
        this.visited.add(this.alley);
        if (this.visited.size >= 3) {
          this.game.hud.toast('GONE!', `Third alley - the runner vanished for ${GONE_S} s`);
          this.endChase(false, true);
          return;
        }
        this.game.hud.toast('IN THE ALLEY', `Hold at the mouth - ${this.visited.size}/3 alleys`);
      }
      this.setHud('Dodging - cut him off at the alley mouth');
    } else if (this.state === 'alley') {
      this.speed = 0;
      this.rot = 0; // faces the mouth
      const mouthX = ALLEYS[this.alley];
      if (!inVehicle && Math.hypot(p.x - mouthX, p.z - CZ) < 3.5) {
        (this.game as any).interact?.offer({
          id: 'crown-street-chase-corner', x: mouthX, y: 1, z: CZ, r: 3.5, priority: 8, hold: CORNER_S,
          label: `Corner him in the alley - ${PAY.job} dollars`,
          act: () => this.corner(),
        });
        this.setHud(`In the alley - hold the mouth for ${CORNER_S} s`);
      } else this.setHud(`In alley ${this.alley + 1} - ${this.visited.size}/3, get to the mouth`);
    }
    if (this.runner) {
      this.syncRunner();
      try { this.runner.locomote(this.speed); } catch { /* clip loading */ }
    }
  }

  dispose() {
    this.disposed = true; this.active = false;
    if (this.runner) { this.group.remove(this.runner.object); this.runner = null; }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.sirenMat?.dispose(); this.sirenMat = null;
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).crownStreetChase;
  }
}
