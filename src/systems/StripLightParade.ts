import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { pay } from '../core/Wallet';

// Strip Light Parade: at rest only a LIGHT neon and one 3 m ring at
// (176, -26) on the east pavement of street x = 164, ground y 0. While a
// run is live the 6 m arch (posts at x 176, z -29 and -23) with six lamps
// appears; one travelling light stays on a lamp, then glides to the next.
// The fun is the queue: catch lamps in order 1 to 6 - wait for your lamp,
// do not race the clock. One start offer, 120 s run, hold 1 s on your lamp
// while the light is there for PAY.petty each; catching a lamp out of order
// costs 10 s; 6 catches pay PAY.job. Ending a run hides the arch, lamps and
// travelling light again. Show spot: 161,2,-26 looking at 176,2,-26.
const CX = 176;
const CZ = -26;
const LAMP_X = 175.6;
const LAMP_Y = 4.05;
const LAMP_Z = [-29, -27.8, -26.6, -25.4, -24.2, -23];
const LAMP_COLORS = [0xff2f7d, 0x2fd8ff, 0xfff1c4, 0xff2f7d, 0x2fd8ff, 0xfff1c4];
const RUN_TIME = 120;
const CATCHES_TO_WIN = 6;
const NEAR = 300;
const PINK = 0xff2f7d;
const CYAN = 0x2fd8ff;
const WARM = 0xfff1c4;
const DARK = 0x23272e;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _dim = new THREE.Color();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

function dimmed(hex: number): number {
  _dim.setHex(hex).multiplyScalar(0.28);
  return _dim.getHex();
}

export class StripLightParade implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private timeLeft = RUN_TIME;
  private catches = 0;
  private nextLamp = 0; // next lamp to catch, in order
  private lightIdx = 0; // lamp the travelling light is on / leaving
  private cycleT = 0; // seconds into the current lamp's dwell
  private onLamp = true;
  private pulse = 0;
  private crestMat!: THREE.MeshStandardMaterial;
  private bulbs!: InstBatch;
  private ring!: InstHandle;
  private glow!: InstHandle; // travelling light
  private spot!: InstHandle; // ground disc under the lit lamp, run only
  private myGeos: THREE.BufferGeometry[] = [];
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };

  constructor(private game: Game) {
    (game as any).stripLightParade = this;
    this.group.name = 'strip-light-parade';
    this.runGroup.name = 'strip-light-parade-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    // At rest: only this LIGHT sign and the ring below it.
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ, rotY: -Math.PI / 2, text: 'LIGHT', color: PINK });
    this.buildArch();
    this.buildCrest();
    this.buildBulbs();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.glow = inst.add('orb', { x: LAMP_X, y: LAMP_Y, z: LAMP_Z[0], scale: 0.4, color: LAMP_COLORS[0], owner: this.runGroup });
    this.spot = inst.add('disc', { x: CX, y: 0.06, z: LAMP_Z[0], scale: 1.2, color: LAMP_COLORS[0], owner: this.runGroup, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private buildArch() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (hex: number, g: THREE.BufferGeometry) => parts.push(tint(g, hex));
    for (const z of [-29, -23]) {
      add(DARK, new THREE.BoxGeometry(0.36, 4.6, 0.36).translate(CX, 2.3, z));
      add(DARK, new THREE.BoxGeometry(0.72, 0.25, 0.72).translate(CX, 0.12, z));
    }
    add(DARK, new THREE.BoxGeometry(0.36, 0.55, 6.8).translate(CX, 4.6, CZ)); // top beam, 6 m span
    add(WARM, new THREE.BoxGeometry(0.08, 0.18, 6.2).translate(LAMP_X - 0.02, LAMP_Y + 0.05, CZ)); // warm-white lamp line
    add(PINK, new THREE.BoxGeometry(0.06, 0.12, 6.6).translate(CX - 0.22, 4.92, CZ)); // pink trim
    for (const [z, s] of [[-27.4, 1], [-24.6, -1]] as const) {
      const brace = new THREE.BoxGeometry(0.12, 2.6, 0.12).rotateX(s * 0.5).translate(CX, 3.4, z);
      add(0x2f353d, brace);
    }
    add(DARK, new THREE.BoxGeometry(1.0, 0.12, 7.2).translate(CX, 0.06, CZ)); // foot strip
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35 }));
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.runGroup.add(mesh);
  }

  private buildCrest() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(new THREE.BoxGeometry(0.22, 1.2, 1.2).rotateX(Math.PI / 4).translate(0, 0.2, 0)); // diamond
    parts.push(new THREE.BoxGeometry(0.22, 0.3, 2.3).translate(0, 0.2, 0)); // bar
    parts.push(new THREE.SphereGeometry(0.28, 12, 8).translate(0, 1.15, 0)); // knob
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    this.crestMat = mats.unique({ color: 0x2a0a18, emissive: PINK, emissiveIntensity: 1.4, roughness: 0.4 });
    const crest = new THREE.Mesh(geo, this.crestMat);
    crest.position.set(CX, 5.2, CZ);
    crest.castShadow = false;
    this.runGroup.add(crest);
  }

  private buildBulbs() {
    this.bulbs = inst.batch('orb', LAMP_Z.length, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(0.22, 0.22, 0.22) });
    for (let i = 0; i < LAMP_Z.length; i++) {
      _m.makeTranslation(LAMP_X, LAMP_Y, LAMP_Z[i]);
      this.bulbs.setMatrixAt(i, _m);
      this.bulbs.setColorAt(i, _c.setHex(i === 0 ? LAMP_COLORS[i] : dimmed(LAMP_COLORS[i])));
    }
  }

  private refreshBulbs() {
    for (let i = 0; i < LAMP_Z.length; i++) {
      this.bulbs.setColorAt(i, _c.setHex(i === this.lightIdx ? LAMP_COLORS[i] : dimmed(LAMP_COLORS[i])));
    }
  }

  private dwell(): number { return this.running ? 3 : 4.2; }

  private start() {
    if (this.disposed || this.running) return;
    this.running = true;
    this.runGroup.visible = true;
    this.timeLeft = RUN_TIME;
    this.catches = 0;
    this.nextLamp = 0;
    this.cycleT = 0;
    this.ring.setVisible(false);
    this.spot.setVisible(true);
    this.game.hud.toast('LIGHT PARADE', 'Catch lamps 1 to 6 in order - hold on your lamp');
    this.game.bus.emit('mission', { kind: 'start', id: 'strip-light-parade', text: 'Catch 6 lamps in order' });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private stop() {
    if (!this.running) return;
    this.running = false;
    this.runGroup.visible = false;
    this.spot.setVisible(false);
    this.ring.setVisible(true);
    this.setHud('');
  }

  private endRun(won: boolean) {
    if (!this.running) return;
    this.stop();
    if (won) {
      pay(this.game, PAY.job, 'light parade');
      this.game.bus.emit('mission', { kind: 'pass', id: 'strip-light-parade' });
      this.game.hud.toast('PARADE BANKED', `+${PAY.job} dollars - all 6 lamps in order`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'strip-light-parade' });
      this.game.hud.toast('PARADE FIZZLED', `${this.catches}/6 lamps - wait for your colour`);
    }
  }

  private catchLamp(i: number) {
    if (!this.running || !this.onLamp || this.lightIdx !== i) return;
    if (i === this.nextLamp) {
      this.nextLamp++;
      this.catches++;
      pay(this.game, PAY.petty, 'parade lamp catch');
      this.game.hud.toast(`LAMP ${i + 1} CAUGHT`, `+${PAY.petty} dollars - next is lamp ${Math.min(this.nextLamp + 1, 6)}`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      if (this.catches >= CATCHES_TO_WIN) this.endRun(true);
    } else {
      this.timeLeft -= 10;
      this.game.hud.toast(`LAMP ${i + 1} OUT OF ORDER`, '-10 seconds - lamp ' + (this.nextLamp + 1) + ' comes first');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 }); } catch { /* optional */ }
      if (this.timeLeft <= 0) this.endRun(false);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.pulse += d;
    const night = this.game.gfx.timeOfDay >= 18 || this.game.gfx.timeOfDay < 6;
    this.crestMat.emissiveIntensity = (this.running ? 1.5 : 0.9) + Math.sin(this.pulse * 3.2) * (night ? 0.55 : 0.35);

    // The travelling light: stay on a lamp, then glide to the next.
    const dwell = this.dwell();
    const stay = dwell * 0.6;
    this.cycleT += d;
    const prevIdx = this.lightIdx;
    if (this.cycleT >= dwell) {
      this.cycleT -= dwell;
      this.lightIdx = (this.lightIdx + 1) % LAMP_Z.length;
    }
    this.onLamp = this.cycleT < stay;
    if (this.lightIdx !== prevIdx) {
      this.refreshBulbs();
      this.glow.setColor(LAMP_COLORS[this.lightIdx]);
      this.spot.setColor(LAMP_COLORS[this.lightIdx]);
    }
    if (this.onLamp) {
      this.glow.set(LAMP_X, LAMP_Y, LAMP_Z[this.lightIdx], 0.4);
      if (this.running) {
        this.spot.set(CX, 0.06, LAMP_Z[this.lightIdx], 1.2);
        this.spot.setVisible(true);
      } else this.spot.setVisible(false);
    } else {
      const next = (this.lightIdx + 1) % LAMP_Z.length;
      const f = (this.cycleT - stay) / (dwell - stay);
      this.glow.set(LAMP_X, LAMP_Y, LAMP_Z[this.lightIdx] + (LAMP_Z[next] - LAMP_Z[this.lightIdx]) * f, 0.4);
      this.spot.setVisible(false);
    }

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const inter = (this.game as any).interact;

    if (!this.running) {
      if (onFoot && inter && typeof inter.offer === 'function' && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        this.setHud(`Parade arch - start a 120s catch run`);
        inter.offer({ id: 'strip-light-parade-start', x: CX, y: 1, z: CZ, r: 4.5, priority: 5, label: 'Start Light Parade', act: () => this.start() });
        this.game.frameBlips.push(this.blip);
      } else this.setHud('');
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endRun(false); return; }
    this.blip.x = CX; this.blip.z = LAMP_Z[this.nextLamp];
    this.game.frameBlips.push(this.blip);
    if (onFoot && inter && typeof inter.offer === 'function' && this.onLamp) {
      const i = this.lightIdx;
      if ((p.x - CX) ** 2 + (p.z - LAMP_Z[i]) ** 2 < 5.29) {
        const mine = i === this.nextLamp;
        inter.offer({
          id: `strip-light-parade-lamp-${i}`, x: CX, y: 1, z: LAMP_Z[i], r: 2.3, priority: 6, hold: 1,
          label: mine ? `Catch lamp ${i + 1} - your turn!` : `Catch lamp ${i + 1} - out of order (-10s)`,
          act: () => this.catchLamp(i),
        });
      }
    }
    this.setHud(`PARADE ${this.catches}/6 - lamp ${this.nextLamp + 1} next - ${Math.ceil(this.timeLeft)}s`);
  }

  busy() { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, light: this.lightIdx, onLamp: this.onLamp, catches: this.catches, next: this.nextLamp, timeLeft: Math.ceil(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.bulbs?.dispose();
    this.ring?.remove(); this.glow?.remove(); this.spot?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.crestMat?.dispose();
    this.hud?.remove();
    delete (this.game as any).stripLightParade;
  }
}
