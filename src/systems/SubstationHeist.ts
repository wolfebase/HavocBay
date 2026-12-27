/**
 * S3528 - Substation Heist: the Steady Hum Trip.
 * One fenced substation front in the -123, -123 park at (-147, -147), ground y 0.
 * The hum is the gate: the grid hums steady for 4 s, then goes shaky for 2 s.
 * One offer starts a 120-second heist; holding 1 s at the breaker post trips the
 * next breaker. A steady-hum trip pays PAY.petty; a shaky-hum trip still trips
 * but costs 10 seconds and answers the alarm (heat). Six trips bank PAY.job.
 * Two transformer housings, one humming breaker post, one warning board,
 * six PropKit props, one unique emissive material for the breaker lights + lamp.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -147, CZ = -147; // substation front centre (park, 17 m off the -164 street)
const POST_X = -147, POST_Z = -144.5; // breaker post, on the show side
const FAR = 300;
const ROUND_SECONDS = 120;
const TRIPS = 6;
const HOLD_T = 1;
const WORK_RANGE = 5;
const STEADY_CYCLE = 6, STEADY_LEN = 4; // 4 s steady, 2 s shaky

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  const geo = tint(g.toNonIndexed(), hex);
  if (ry) geo.rotateY(ry);
  geo.translate(x, y, z);
  list.push(geo);
}

export class SubstationHeist implements System {
  static anchor = { x: CX, z: CZ, r: 35 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb020', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private trips = 0;
  private timeLeft = 0;
  private alarm = false;
  private wins = 0;
  private glow = mats.unique({ color: 0x2a1c08, emissive: 0xffb020, emissiveIntensity: 1.4, roughness: 0.4 });
  private kitGeo: THREE.BufferGeometry | null = null;
  private lampGeo: THREE.BufferGeometry | null = null;
  private breakerGeo: THREE.BufferGeometry | null = null;
  private lastSteady: boolean | null = null;

  constructor(private game: Game) {
    (game as any).substationHeist = this;
    this.group.name = 'substation-heist';
    game.gfx.scene.add(this.group);
    this.buildKit();
    this.buildGlow();
    this.ring = inst.add('ring', { x: POST_X, y: 0.06, z: POST_Z, scale: 2.8, color: 0xffb020, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe08a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.load();
    game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.fail('You went down mid-heist'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'substation-heist', name: 'SUBSTATION HEIST', glyph: 'S', bg: '#2a1a00',
        rows: () => [
          { t: 'Substation Heist', s: this.running ? `Breaker ${this.trips}/${TRIPS} - ${Math.ceil(this.timeLeft)}s left - hum ${this.steady() ? 'STEADY' : 'SHAKY'}` : 'Trip 6 breakers on a steady hum', c: '#ffb020' },
          { t: 'Start the heist', s: this.running ? 'Heist live' : `6 trips bank ${PAY.job} dollars`, act: () => this.startHeist() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildKit() {
    const p: THREE.BufferGeometry[] = [];
    // Concrete pad + amber walkway strip to the breaker post.
    part(p, new THREE.BoxGeometry(12.4, 0.16, 12.4), 0x777d84, CX, 0.08, CZ);
    part(p, new THREE.BoxGeometry(1.2, 0.04, 4.6), 0xd8a020, POST_X, 0.19, -142.6);
    // Fence: posts every 2 m + two rails around the 12 m square (gate gap on the west side).
    const H = 6;
    for (let i = -H; i <= H; i += 2) {
      if (i === -2 || i === 0 || i === 2) { /* keep the west gate open below */ }
      part(p, new THREE.BoxGeometry(0.14, 2.2, 0.14), 0x9aa2ab, CX + i, 1.1, CZ - H);
      part(p, new THREE.BoxGeometry(0.14, 2.2, 0.14), 0x9aa2ab, CX + i, 1.1, CZ + H);
      part(p, new THREE.BoxGeometry(0.14, 2.2, 0.14), 0x9aa2ab, CX - H, 1.1, CZ + i);
      part(p, new THREE.BoxGeometry(0.14, 2.2, 0.14), 0x9aa2ab, CX + H, 1.1, CZ + i);
    }
    for (const z of [CZ - H, CZ + H]) {
      part(p, new THREE.BoxGeometry(12.4, 0.09, 0.09), 0x6f767e, CX, 2.05, z);
      part(p, new THREE.BoxGeometry(12.4, 0.09, 0.09), 0x6f767e, CX, 1.15, z);
    }
    for (const x of [CX - H, CX + H]) {
      part(p, new THREE.BoxGeometry(0.09, 0.09, 12.4), 0x6f767e, x, 2.05, CZ);
      part(p, new THREE.BoxGeometry(0.09, 0.09, 12.4), 0x6f767e, x, 1.15, CZ);
    }
    // West gate rails (gap in the middle for entry).
    part(p, new THREE.BoxGeometry(0.09, 0.09, 3.4), 0x6f767e, CX - H, 2.05, CZ - 4.7);
    part(p, new THREE.BoxGeometry(0.09, 0.09, 3.4), 0x6f767e, CX - H, 2.05, CZ + 4.7);
    part(p, new THREE.BoxGeometry(0.09, 0.09, 3.4), 0x6f767e, CX - H, 1.15, CZ - 4.7);
    part(p, new THREE.BoxGeometry(0.09, 0.09, 3.4), 0x6f767e, CX - H, 1.15, CZ + 4.7);
    // Two transformer housings with cooling fins, glass faces and amber trim.
    for (const tx of [-150.5, -143.5]) {
      part(p, new THREE.BoxGeometry(3.2, 2.4, 1.8), 0x5d7684, tx, 1.28, -149.5);
      part(p, new THREE.BoxGeometry(3.4, 0.18, 2.0), 0x3c4c58, tx, 2.56, -149.5);
      part(p, new THREE.BoxGeometry(3.3, 0.14, 0.1), 0xd8a020, tx, 2.18, -148.58);
      part(p, new THREE.BoxGeometry(2.6, 1.5, 0.06), 0x2e4a63, tx, 1.3, -148.57);
      for (let f = -2; f <= 2; f++) part(p, new THREE.BoxGeometry(0.16, 1.9, 1.9), 0x4c6172, tx + f * 0.62, 1.28, -149.5);
      for (const bx of [-1, 1]) {
        part(p, new THREE.CylinderGeometry(0.11, 0.14, 1.0, 8), 0x8a929a, tx + bx * 1.1, 3.1, -149.5);
        part(p, new THREE.CylinderGeometry(0.2, 0.2, 0.14, 8), 0xd8a020, tx + bx * 1.1, 3.66, -149.5);
      }
    }
    // Overhead bus bar between the housings.
    part(p, new THREE.BoxGeometry(8, 0.14, 0.14), 0x8a929a, -147, 4.1, -149.5);
    // Breaker post: cabinet, head pole, cable trays to both housings.
    part(p, new THREE.BoxGeometry(1.3, 1.9, 0.8), 0x37424d, POST_X, 1.03, POST_Z);
    part(p, new THREE.BoxGeometry(1.45, 0.14, 0.95), 0xd8a020, POST_X, 2.02, POST_Z);
    part(p, new THREE.BoxGeometry(1.1, 1.3, 0.08), 0x2e4a63, POST_X, 1.15, POST_Z - 0.42);
    part(p, new THREE.CylinderGeometry(0.08, 0.11, 1.4, 8), 0x9aa2ab, POST_X, 2.85, POST_Z);
    part(p, new THREE.BoxGeometry(3.4, 0.14, 0.14), 0x6f767e, POST_X - 1.7, 0.35, -147.2);
    part(p, new THREE.BoxGeometry(3.4, 0.14, 0.14), 0x6f767e, POST_X + 1.7, 0.35, -147.2);
    // Small steel feet / cable drums around the pad (merged, no extra meshes).
    for (const [dx, dz] of [[-5, 4.6], [5, 4.6], [-5, -4.6], [5, -4.6]] as const) {
      part(p, new THREE.CylinderGeometry(0.34, 0.34, 0.5, 10), 0x4c545c, CX + dx, 0.33, CZ + dz);
    }
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    this.kitGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.4 }));
    mesh.name = 'substation-heist-kit'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // Six PropKit props, exactly: POWER neon, lamp, floodlight, warning sign, cones, crates.
    props.add(this.group, 'neon', { x: -153.2, y: 3.4, z: CZ, rotY: -Math.PI / 2, text: 'POWER', color: 0xffb020 });
    props.add(this.group, 'sign', { x: -153.2, y: 0, z: -144.2, rotY: -Math.PI / 2, text: 'HIGH\nVOLTAGE', color: 0xd8a020 });
    props.add(this.group, 'lamp', { x: -152.4, z: -140.6, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: -141.6, z: -152.4, rotY: Math.PI, color: 0xffd98a });
    props.add(this.group, 'cones', { x: -148.5, z: -140.7, rotY: 0.2, color: 0xff7a1a });
    props.add(this.group, 'crates', { x: -142.2, z: -141.4, rotY: 0.3, color: 0xb08a4a });
  }

  private buildGlow() {
    // One unique emissive material: six breaker lights on the cabinet + the post lamp head.
    this.breakerGeo = new THREE.SphereGeometry(0.13, 10, 8);
    for (let i = 0; i < TRIPS; i++) {
      const s = new THREE.Mesh(this.breakerGeo, this.glow);
      s.position.set(POST_X - 0.45 + i * 0.18, 1.62, POST_Z - 0.48);
      s.castShadow = false;
      this.group.add(s);
    }
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.26, 12, 10), this.glow);
    head.position.set(POST_X, 3.68, POST_Z);
    head.castShadow = false;
    this.group.add(head);
    this.lampGeo = head.geometry as THREE.BufferGeometry;
  }

  private steady(): boolean { return (this.game.time % STEADY_CYCLE) < STEADY_LEN; }
  private addHeat(h: number) { try { this.game.wanted?.addHeat(h); } catch { /* wanted optional */ } }
  private snd(name: string) { try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${name}`, { volume: 0.5 }); } catch { /* optional */ } }

  private startHeist() {
    if (this.disposed || this.running || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - POST_X, p.z - POST_Z) > WORK_RANGE + 2) { this.game.hud.toast('SUBSTATION HEIST', 'Stand at the breaker post to start'); return; }
    this.running = true; this.trips = 0; this.timeLeft = ROUND_SECONDS; this.alarm = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'substation-heist', text: 'Trip 6 breakers on a steady hum' });
    this.game.bus.emit('crime', { kind: 'substation-heist', heat: 20, position: p.clone() });
    this.game.hud.toast('SUBSTATION HEIST', `Trip 6 breakers in 2 minutes - steady hum pays ${PAY.petty} dollars each`);
    this.snd('confirmation_001');
  }

  private tripBreaker() {
    if (!this.running) return;
    this.trips++;
    if (this.steady()) {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: `steady breaker ${this.trips}` });
      this.game.hud.toast(`BREAKER TRIPPED ${this.trips}/${TRIPS}`, `Steady hum - +${PAY.petty} dollars`);
      this.snd('confirmation_001');
    } else {
      this.timeLeft -= 10;
      this.alarm = true;
      this.addHeat(50);
      this.game.hud.toast(`SHAKY TRIP ${this.trips}/${TRIPS}`, 'Alarm answered - 10 seconds gone, heat rising');
      this.snd('error_004');
    }
    if (this.trips >= TRIPS) this.finish();
    else if (this.timeLeft <= 0) this.fail('Out of time - the grid held');
  }

  private finish() {
    this.wins++; this.save();
    this.running = false;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'substation heist - six breakers tripped' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'substation-heist', text: `6 breakers tripped - +${PAY.job} dollars` });
    if (this.alarm) this.addHeat(50);
    this.game.hud.toast('HEIST BANKED!', `All 6 breakers tripped - +${PAY.job} dollars${this.alarm ? ' (alarm answered)' : ' (clean hum)'}`);
    this.snd('confirmation_001');
  }

  private fail(why: string) {
    if (!this.running) return;
    this.running = false; this.trips = 0;
    this.game.bus.emit('mission', { kind: 'fail', id: 'substation-heist', text: why });
    this.game.hud.toast('HEIST FAILED', why);
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > FAR * FAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    // The one moving thing: breaker lights pulse / lamp breathes on the unique material.
    const steady = this.steady();
    if (steady !== this.lastSteady) {
      this.lastSteady = steady;
      this.glow.emissive.setHex(steady ? 0xffb020 : 0xff4433);
      this.ring.setColor(steady ? 0xffb020 : 0xff4433);
    }
    this.glow.emissiveIntensity = steady
      ? 1.5 + Math.sin(this.game.time * 6) * 0.5
      : 0.5 + 0.35 * Math.sin(this.game.time * 23) + 0.25 * Math.sin(this.game.time * 17 + 1.3);
    this.ring.set(POST_X, 0.06, POST_Z, this.running ? 2.8 + Math.sin(this.game.time * 5) * 0.25 : 2.8);
    this.ring.setVisible(true);
    const p = this.game.player.position;
    const nearPost = Math.hypot(p.x - POST_X, p.z - POST_Z);
    this.blip.x = POST_X; this.blip.z = POST_Z; this.blip.color = this.running ? '#ffcf3f' : '#ffb020'; this.blip.size = this.running ? 12 : 10;
    if (this.running || nearPost < 14) this.game.frameBlips.push(this.blip);
    if (!this.running) {
      if (!this.game.dead && !this.game.player.vehicle && nearPost < WORK_RANGE + 2) {
        (this.game as any).interact?.offer({
          id: 'substation-heist-start', x: POST_X, y: 1.2, z: POST_Z, r: WORK_RANGE + 2, priority: 4,
          label: `Start the substation heist - 6 breakers, steady hum pays ${PAY.petty} dollars`,
          act: () => this.startHeist(),
        });
        this.setHud(`SUBSTATION HEIST - hum ${steady ? 'STEADY' : 'SHAKY'} - 6 trips bank ${PAY.job} dollars`);
      } else this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.fail('Out of time - the grid held'); return; }
    if (!this.game.dead && !this.game.player.vehicle && nearPost < WORK_RANGE) {
      (this.game as any).interact?.offer({
        id: 'substation-heist-breaker', x: POST_X, y: 1.2, z: POST_Z, r: WORK_RANGE, priority: 6, hold: HOLD_T,
        label: steady
          ? `Trip breaker ${this.trips + 1}/${TRIPS} - hum STEADY, hold to work, +${PAY.petty} dollars`
          : `Trip breaker ${this.trips + 1}/${TRIPS} - hum SHAKY, hold to work (costs 10 s)`,
        act: () => this.tripBreaker(),
      });
    }
    this.setHud(`BREAKER ${this.trips}/${TRIPS} - hum ${steady ? 'STEADY' : 'SHAKY'} - ${Math.ceil(this.timeLeft)}s left`);
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, running: this.running, trips: this.trips, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), steady: this.steady(), alarm: this.alarm, wins: this.wins, x: CX, z: CZ };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private load() { try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-substation-heist') ?? '{}').wins) || 0; } catch { this.wins = 0; } }
  private save() { try { localStorage.setItem('havocbay-substation-heist', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }

  dispose() {
    this.disposed = true; this.running = false;
    try { this.ring.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.kitGeo?.dispose(); this.kitGeo = null;
    this.lampGeo?.dispose(); this.lampGeo = null;
    this.breakerGeo?.dispose(); this.breakerGeo = null;
    this.glow.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).substationHeist;
  }
}
