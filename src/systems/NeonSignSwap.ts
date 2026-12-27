/**
 * S3499 - Neon Sign Swap: the swap is a match.
 * Painted kiosk at (94, 152): 12 m east of the x = 82 street and 12 m north
 * of the z = 164 road, ground y 0, flat, front facing west to the corner.
 * A striped awning shades three sign boards (pink, cyan, warm white) on a
 * dark frame. The kiosk light cycles pink / cyan / warm every 4 s and the
 * board strips flash on one unique emissive material. One offer starts a
 * 120 s Colour Match round: hold 1 s on a board only while its colour
 * matches the kiosk light for PAY.petty, a mismatch costs 10 s, and 6
 * matches bank PAY.job. At rest: kiosk, SWAP sign and one ring of 3 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const KX = 94, KZ = 152; // kiosk centre: 12 m east of x=82, 12 m from z=164
const NEAR = 300;
const ROUND_SECS = 120, CYCLE_SECS = 4, NEED = 6, WRONG_SECS = 10;
const NAMES = ['PINK', 'CYAN', 'WARM'];
const COLS = [0xff2fa8, 0x22d8ff, 0xffe6b8];
const BOARDS: [number, number][] = [[92.5, 149.8], [92.5, 152], [92.5, 154.2]];
const _c = new THREE.Color();

function tinted(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, color: number, rz = 0): void {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  const geo = g.toNonIndexed();
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _c.setHex(color);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  parts.push(geo);
}

function plain(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number): void {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  parts.push(g);
}

function merged(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  return geo;
}

export class NeonSignSwap implements System {
  static anchor = { x: KX, z: KZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // kiosk, boards, dressing: run only, hidden at rest
  private glow = mats.unique({ color: 0x15151c, emissive: COLS[0], emissiveIntensity: 1.8, roughness: 0.4 });
  private baseRing!: InstHandle;
  private boardRings!: InstBatch;
  private blip: Blip = { x: KX, z: KZ, color: '#ff2fa8', size: 10 };
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private left = 0;
  private matches = 0;
  private lightIdx = -1;

  constructor(private game: Game) {
    (game as any).neonSignSwap = this;
    this.group.name = 'neon-sign-swap';
    this.runGroup.name = 'neon-sign-swap-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.buildKiosk();
    this.buildDressing();
    this.boardRings = inst.batch('ring', 3, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(1, 1, 1) });
    for (let i = 0; i < 3; i++) {
      this.boardRings.setMatrixAt(i, new THREE.Matrix4().makeTranslation(BOARDS[i][0], 0.07, BOARDS[i][1]));
      this.boardRings.setColorAt(i, this._c0(COLS[i]));
    }
    this.boardRings.visible = false;
    // At rest a visitor sees only this: one SWAP sign (above) and one 3 m ring.
    this.baseRing = inst.add('ring', { x: KX, y: 0.06, z: KZ, scale: 3, color: COLS[0], owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'neonsign', name: 'SIGN SWAP', glyph: 'N', bg: '#8e2de2',
      rows: () => this.disposed ? [] : [
        { t: 'Kiosk light', s: NAMES[this.currentLight()], c: '#ffd23f' },
        { t: 'Start a colour match', s: this.running ? `${this.matches}/${NEED} - ${Math.ceil(this.left)} s` : `${ROUND_SECS} s, ${NEED} matches for ${PAY.job}`, act: () => this.startRound() },
      ],
    });
  }

  private _c0(hex: number): THREE.Color { return new THREE.Color(hex); }

  private buildKiosk() {
    // Painted dark frame: counter, back wall, posts, roof and board frames.
    const dark: THREE.BufferGeometry[] = [
      // w,h,d,x,y,z
    ];
    plain(dark, 2.4, 1.1, 3.8, KX, 0.55, KZ);
    plain(dark, 0.2, 2.6, 3.8, 95.2, 1.35, KZ);
    plain(dark, 0.16, 2.6, 0.16, 92.9, 1.35, 150.2);
    plain(dark, 0.16, 2.6, 0.16, 92.9, 1.35, 153.8);
    plain(dark, 3.2, 0.18, 4.6, KX, 2.72, KZ);
    plain(dark, 3.4, 0.14, 0.14, 92.9, 3.05, 150.2);
    plain(dark, 3.4, 0.14, 0.14, 92.9, 3.05, 153.8);
    for (let i = 0; i < 3; i++) plain(dark, 0.1, 1.7, 2.1, 93.02, 2.3, BOARDS[i][1]);
    const darkGeo = merged(dark);
    if (darkGeo) { this.myGeos.push(darkGeo); const m = new THREE.Mesh(darkGeo, mats.std({ color: 0x18202c, roughness: 0.55, metalness: 0.35 })); m.castShadow = false; m.receiveShadow = true; this.runGroup.add(m); }
    // Wooden counter top and roof trim.
    const wood: THREE.BufferGeometry[] = [];
    plain(wood, 2.6, 0.1, 4.0, KX, 1.14, KZ);
    plain(wood, 3.3, 0.12, 4.7, KX, 2.86, KZ);
    const woodGeo = merged(wood);
    if (woodGeo) { this.myGeos.push(woodGeo); const m = new THREE.Mesh(woodGeo, mats.look('wood')); m.castShadow = false; this.runGroup.add(m); }
    // One vertex-colour material: striped awning + the three board faces.
    const paint: THREE.BufferGeometry[] = [];
    const stripes = [COLS[0], 0x18202c, COLS[1], 0x18202c, COLS[2]];
    for (let i = 0; i < 5; i++) tinted(paint, 0.58, 0.08, 4.3, 92.15 + i * 0.6, 2.52 - i * 0.09, KZ, stripes[i], -0.28);
    for (let i = 0; i < 3; i++) tinted(paint, 0.08, 1.5, 1.9, 93.1, 2.3, BOARDS[i][1], COLS[i]);
    const paintGeo = merged(paint);
    if (paintGeo) { this.myGeos.push(paintGeo); const m = new THREE.Mesh(paintGeo, mats.std({ vertexColors: true, roughness: 0.6 })); m.castShadow = false; this.runGroup.add(m); }
    // One unique emissive material: board strips, hanging lamp, counter strip.
    const glowParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) plain(glowParts, 0.08, 0.12, 1.9, 93.1, 3.18, BOARDS[i][1]);
    plain(glowParts, 0.22, 0.22, 0.9, 93.3, 2.32, KZ);
    plain(glowParts, 0.08, 0.12, 3.4, 93.15, 1.24, KZ);
    const glowGeo = merged(glowParts);
    if (glowGeo) { this.myGeos.push(glowGeo); const m = new THREE.Mesh(glowGeo, this.glow); m.castShadow = false; this.runGroup.add(m); }
    const orbGeo = new THREE.SphereGeometry(0.28, 14, 10);
    this.myGeos.push(orbGeo);
    const orb = new THREE.Mesh(orbGeo, this.glow);
    orb.position.set(93.3, 3.55, KZ);
    orb.castShadow = false;
    this.runGroup.add(orb);
  }

  private buildDressing() {
    props.add(this.group, 'neon', { x: 92.9, y: 3.7, z: KZ, rotY: -Math.PI / 2, text: 'SWAP', color: COLS[0] });
    props.add(this.runGroup, 'lamp', { x: 97, z: 149.5, color: 0xffd23f });
    props.add(this.runGroup, 'floodlight', { x: 97, z: 154.5, rotY: -Math.PI / 2, color: 0x9fe8ff });
    props.add(this.runGroup, 'sign', { x: 97, z: 152, rotY: -Math.PI / 2, text: 'COLOUR\nMATCH', color: COLS[1] });
    props.add(this.runGroup, 'crates', { x: 97.6, z: 150.4, rotY: 0.2, color: 0xd8a13a });
  }

  private currentLight(): number { return Math.floor(this.game.time / CYCLE_SECS) % 3; }

  private refreshLight() {
    const idx = this.currentLight();
    if (idx !== this.lightIdx) {
      this.lightIdx = idx;
      this.glow.emissive.setHex(COLS[idx]);
      this.baseRing.setColor(COLS[idx]);
      if (this.running) {
        for (let i = 0; i < 3; i++) {
          const s = i === idx ? 1.35 : 0.85;
          this.boardRings.setMatrixAt(i, new THREE.Matrix4().makeTranslation(BOARDS[i][0], 0.07, BOARDS[i][1]));
          this.boardRings.setColorAt(i, this._c0(COLS[i]));
        }
      }
    }
    const night = this.game.gfx.night || 0;
    this.glow.emissiveIntensity = (1.7 + night * 1.1) + 0.35 * Math.sin(this.game.time * 5);
  }

  private audio(path: string, volume = 0.5) {
    (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(KX, 2, KZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.running; }

  private startRound() {
    if (this.running || this.disposed || this.game.dead) return;
    this.running = true; this.left = ROUND_SECS; this.matches = 0;
    this.runGroup.visible = true;
    this.boardRings.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-sign-swap', text: 'Colour Match - match the kiosk light' });
    this.game.hud.toast('COLOUR MATCH!', `${NEED} matching boards, ${ROUND_SECS} s - match the kiosk light`);
    this.audio('/assets/audio/kenney-digital-audio/zap1.ogg', 0.5);
  }

  stop() { this.finishRound(false, 'called off'); }

  private workBoard(i: number) {
    if (!this.running || this.disposed) return;
    if (i === this.currentLight()) {
      this.matches++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: `colour match - ${NAMES[i]} board` });
      this.game.hud.toast(`${NAMES[i]} MATCH!`, `${this.matches}/${NEED} - +${PAY.petty} dollars`);
      this.audio('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
      if (this.matches >= NEED) this.finishRound(true, '');
    } else {
      this.left = Math.max(0, this.left - WRONG_SECS);
      this.game.hud.toast('WRONG COLOUR!', `Light is ${NAMES[this.currentLight()]}, board is ${NAMES[i]} - -${WRONG_SECS} s`);
      this.audio('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.5);
      if (this.left <= 0) this.finishRound(false, `A wrong-colour board used up the clock at ${this.matches} of ${NEED}`);
    }
  }

  private finishRound(ok: boolean, why: string) {
    if (!this.running) return;
    this.running = false;
    this.runGroup.visible = false;
    this.boardRings.visible = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'neon-sign-swap', text: ok ? 'Colour Match banked' : why });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'colour match - six matching boards' });
      this.game.hud.toast('COLOUR MATCH BANKED!', `+${PAY.job} dollars - six boards matched`);
      this.audio('/assets/audio/kenney-digital-audio/powerUp1.ogg', 0.6);
    } else {
      this.game.hud.toast('COLOUR MATCH OVER', why || `${this.matches}/${NEED} matches`);
    }
    this.setHud('');
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - KX) ** 2 + (cam.z - KZ) ** 2 > NEAR * NEAR;
    this.group.visible = !camFar;
    if (camFar) { this.setHud(''); return; }
    this.refreshLight();
    const p = this.game.player?.position;
    if (!p || this.game.dead) { if (this.running) this.finishRound(false, 'you went down'); this.setHud(''); return; }
    const playerNear = Math.hypot(p.x - KX, p.z - KZ);
    if (!this.running) {
      this.runGroup.visible = false;
      if (playerNear < 14) this.game.frameBlips.push(this.blip);
      this.setHud(playerNear < 9 ? `Colour Match - light is ${NAMES[this.currentLight()]} - ${NEED} matches, ${ROUND_SECS} s` : '');
      if (!this.game.player.vehicle && playerNear < 4.5) {
        (this.game as any).interact?.offer({
          id: 'neon-sign-swap-start', x: KX - 1.4, y: 1, z: KZ, r: 4.5, priority: 3,
          label: `Start Colour Match - ${NEED} matches for ${PAY.job}`,
          act: () => this.startRound(),
        });
      }
      return;
    }
    this.left -= Math.min(dt, 0.05);
    if (this.left <= 0) { this.finishRound(false, `Time ran out at ${this.matches} of ${NEED}`); return; }
    this.game.frameBlips.push(this.blip);
    this.setHud(`${this.matches}/${NEED} MATCHES - LIGHT ${NAMES[this.currentLight()]} - ${Math.ceil(this.left)} s`);
    if (this.game.player.vehicle) return;
    const light = this.currentLight();
    for (let i = 0; i < 3; i++) {
      if (Math.hypot(p.x - BOARDS[i][0], p.z - BOARDS[i][1]) > 1.8) continue;
      (this.game as any).interact?.offer({
        id: `neon-sign-swap-board-${i}`, x: BOARDS[i][0], y: 1, z: BOARDS[i][1], r: 1.8, priority: 4, hold: 1,
        label: i === light ? `Work ${NAMES[i]} board - matches the light!` : `Work ${NAMES[i]} board - light is ${NAMES[light]}`,
        act: () => this.workBoard(i),
      });
    }
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, running: this.running,
      matches: this.matches, light: NAMES[this.currentLight()], left: this.running ? Math.ceil(this.left) : 0,
      x: KX, z: KZ, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.runGroup.visible = false;
    this.setHud(''); this.hud?.remove(); this.hud = null;
    this.boardRings.dispose();
    this.baseRing.remove();
    for (const g of this.myGeos) g.dispose();
    this.glow.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).neonSignSwap;
  }
}
