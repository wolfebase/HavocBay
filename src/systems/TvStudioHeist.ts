/**
 * S1022 - TV Studio Heist: steal the live feed, own the headline.
 * The real Bayline studio (game.tvStudio) sits at (287,-287), so this heist
 * runs on a merged broadcast set at (540,397) in the open field east of the
 * city, so the set, its walls and its roof stand clear of the streets -
 * open 10:00-20:00. On foot at
 * the control desk, start a 4-minute heist: hold 1.5 s at each of 4 blipped
 * broadcast booths in order for PAY.petty each, PAY.heist on finishing.
 * The studio director checks one booth per minute; being caught within 3 m
 * costs 10 s. Hijacking while wanted pays +25%.
 * Show spot: 503.5,2,398,540,2,395 - west side, looking through the entrance.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { BeltGround } from '../world/BeltGround';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 540, CZ = 397;
const OPEN = 10, CLOSE = 20;
const TIME_LIMIT = 240, HOLD_S = 1.5, CATCH_R = 3, CATCH_COST = 10;
const CHECK_EVERY = 60, CHECK_WAIT = 3, DIRECTOR_SPEED = 4.2;
const BOOTHS = [
  { x: 520, z: 385 }, { x: 560, z: 385 }, { x: 520, z: 409 }, { x: 560, z: 409 },
];
const HOME = { x: CX, z: CZ - 6 }; // control desk / director home

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), a = new Float32Array(g.getAttribute('position').count * 3);
  for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(parts: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0, rx = 0) {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (ry) g.rotateY(ry);
  if (rx) g.rotateX(rx);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}

interface Booth { mesh: THREE.Group; screen: THREE.MeshStandardMaterial; done: boolean; }

export class TvStudioHeist implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  static spot = [503.5, 2, 398, 540, 2, 395];
  private group = new THREE.Group();
  private homeRing: InstHandle;
  private boothRing: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff3b30', size: 12 };
  private booths: Booth[] = [];
  private onAirMat!: THREE.MeshStandardMaterial;
  private director: CharacterModel | null = null;
  private dirX = HOME.x; private dirZ = HOME.z; private dirYaw = Math.PI;
  private dirState: 'idle' | 'walk' | 'check' = 'idle';
  private dirTarget = 0; private checkLeft = 0; private checkFired = false;
  private nextCheck = 0;
  private active = false;
  private idx = 0;
  private left = 0;
  private cooldown = 0;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private belt: BeltGround | null = null;

  constructor(private game: Game) {
    (game as any).tvStudioHeist = this;
    this.group.name = 'tv-studio-heist';
    this.game.gfx.scene.add(this.group);
    this.buildSet();
    this.buildBooths();
    this.homeRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0xffd23f, owner: this.group });
    this.boothRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff3b30, owner: this.group });
    this.boothRing.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.buildIdea();
    this.belt = new BeltGround(game.gfx.scene, { name: 'TV STUDIO', x0: 509, x1: 571, z0: 375, z1: 414, hole: [514, 566, 381, 413], gate: ['w', 394.5], path: [[505.6, 394.5]], floor: 'paving', edge: 'hedge', trees: [[575, 377], [575, 412], [575, 395], [549, 371]], tree: 'tall', people: [[511, 393, 1.5], [511, 396, 3.1], [510, 387, 1.3], [510, 402, 3.1]] });
  }

  private buildIdea() {
    let base = 0; try { const y = this.game.city.heightAt(512, 385); if (Number.isFinite(y)) base = y; } catch { /* flat */ }
    const parts: THREE.BufferGeometry[] = [];
    const disc = new THREE.CylinderGeometry(0.55, 0.6, 0.14, 16).translate(512, base + 0.12, 385); parts.push(tint(flat(disc), 0x3c4046));
    for (const [dx, dz] of [[-0.42, -0.42], [0.42, -0.42], [-0.42, 0.42], [0.42, 0.42]] as const) {
      const w = new THREE.CylinderGeometry(0.11, 0.11, 0.08, 10).rotateX(Math.PI / 2).translate(512 + dx, base + 0.11, 385 + dz); parts.push(tint(flat(w), 0x15181c));
    }
    box(parts, 512, base + 0.75, 385, 0.14, 1.15, 0.14, 0x59636e);
    box(parts, 512, base + 1.45, 385, 0.5, 0.36, 0.85, 0x22262e);
    box(parts, 512, base + 1.5, 385, 0.42, 0.12, 0.6, 0x35e0ff);
    const lens = new THREE.CylinderGeometry(0.14, 0.17, 0.5, 12).rotateZ(Math.PI / 2).translate(512.55, base + 1.45, 385); parts.push(tint(flat(lens), 0x15181c));
    const lamp = new THREE.SphereGeometry(0.07, 8, 6).translate(512, base + 1.72, 385); parts.push(tint(flat(lamp), 0xe83a3a));
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    geo.translate(-512, 0, -385).rotateY(-Math.PI / 2 - 0.3).translate(512, 0, 385); // the lens looks at the entrance
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.4 }));
    mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildSet() {
    const parts: THREE.BufferGeometry[] = [];
    const WALL = 0x8f8a80, RAIL = 0x7d786e, BASE = 0xc0b9ab, FRAME = 0x3c4046;
    const seg = (x0: number, x1: number, y0: number, y1: number, hex: number, z = 382, d = 0.3) =>
      box(parts, (x0 + x1) / 2, (y0 + y1) / 2, z, x1 - x0, y1 - y0, d, hex);
    // floor, side walls (open south for entry), roof edge - one warm mid-grey family
    box(parts, CX, 0.06, CZ, 52, 0.12, 32, 0x2e3440);
    for (let i = 0; i < 13; i++) box(parts, CX - 24 + i * 4, 0.13, CZ, 3.8, 0.02, 30, i % 2 ? 0x39424e : 0x323a46);
    box(parts, CX - 25.5, 2.1, CZ, 0.3, 4.2, 32, WALL);
    box(parts, CX + 25.5, 2.1, CZ, 0.3, 4.2, 32, WALL);
    box(parts, CX - 25.68, 0.28, CZ, 0.36, 0.56, 32, BASE);
    box(parts, CX + 25.68, 0.28, CZ, 0.36, 0.56, 32, BASE);
    box(parts, CX, 4.25, CZ, 52, 0.15, 32, 0x6b665d);
    box(parts, CX, 4.34, 382, 52, 0.28, 0.5, 0x57524a); // north parapet / cornice
    // North wall at z 382: piers, rails, 6 lit window bands and a glazed
    // entrance - no plain run longer than 3.3 m. Windows: y 1.5-3.05, w 4.2.
    const winX = [518, 525.5, 533, 547, 554.5, 562];
    for (const [x0, x1] of [[514, 515.9], [520.1, 523.4], [527.6, 530.9], [535.1, 538.2], [541.8, 544.9], [549.1, 552.4], [556.6, 559.9], [564.1, 566]] as const)
      seg(x0, x1, 0, 4.2, WALL);
    for (const wx of winX) { seg(wx - 2.1, wx + 2.1, 3.05, 4.2, RAIL); seg(wx - 2.1, wx + 2.1, 0.55, 1.5, WALL); }
    seg(538.2, 541.8, 3.05, 4.2, RAIL); seg(538.2, 541.8, 2.6, 3.05, 0xffc46a); // entrance transom
    // lighter base strip, jointed bay by bay, proud of the face
    const edges = [514, 515.9, 520.1, 523.4, 527.6, 530.9, 535.1, 538.2, 541.8, 544.9, 549.1, 552.4, 556.6, 559.9, 564.1, 566];
    for (let i = 0; i < edges.length - 1; i++) seg(edges[i], edges[i + 1], 0, 0.55, BASE, 381.95, 0.4);
    // window glass, frames and mullions
    for (let i = 0; i < winX.length; i++) {
      const wx = winX[i], warm = i !== 3;
      box(parts, wx, 2.28, 381.94, 4.2, 1.55, 0.08, warm ? 0xffc46a : 0xa8d8ff);
      box(parts, wx, 3.05, 381.88, 4.5, 0.1, 0.1, FRAME); box(parts, wx, 1.5, 381.88, 4.5, 0.1, 0.1, FRAME);
      box(parts, wx - 2.1, 2.28, 381.88, 0.1, 1.55, 0.1, FRAME); box(parts, wx + 2.1, 2.28, 381.88, 0.1, 1.55, 0.1, FRAME);
      box(parts, wx, 2.28, 381.88, 0.09, 1.55, 0.1, FRAME); box(parts, wx, 2.28, 381.88, 4.2, 0.09, 0.1, FRAME);
    }
    // entrance: glazed double door, handles, awning and the only pavement steps
    box(parts, CX, 1.55, 381.92, 3.7, 3.1, 0.12, FRAME);
    box(parts, 539.1, 1.28, 381.9, 1.65, 2.55, 0.06, 0x33506b); box(parts, 540.9, 1.28, 381.9, 1.65, 2.55, 0.06, 0x33506b);
    box(parts, CX, 1.28, 381.88, 0.1, 2.55, 0.08, FRAME);
    box(parts, 539.72, 1.3, 381.83, 0.06, 0.7, 0.06, 0xd8dce2); box(parts, 540.28, 1.3, 381.83, 0.06, 0.7, 0.06, 0xd8dce2);
    box(parts, CX, 3.35, 381, 5.6, 0.12, 1.7, 0xd8483a, 0, -0.35);
    box(parts, CX, 2.98, 380.16, 5.6, 0.32, 0.08, 0xd8483a);
    for (let i = -2; i <= 2; i++) box(parts, CX + i * 1.12, 2.98, 380.11, 0.56, 0.32, 0.04, 0xf2ead8);
    box(parts, 537.6, 2.85, 380.2, 0.06, 0.5, 0.06, FRAME); box(parts, 542.4, 2.85, 380.2, 0.06, 0.5, 0.06, FRAME);
    box(parts, CX, 0.07, 381.3, 4.6, 0.14, 0.6, 0xb0aca2); box(parts, CX, 0.035, 380.65, 4.6, 0.07, 0.6, 0xb0aca2);
    // news desk + backdrop + control console
    box(parts, CX, 0.55, CZ - 12, 8, 1.1, 1.4, 0x6a4a2e);
    box(parts, CX, 1.13, CZ - 12, 8.2, 0.08, 1.6, 0x8a6a42);
    box(parts, CX - 12, 1.9, CZ - 14.4, 10, 3.8, 0.2, 0x1a2a5a);
    box(parts, CX - 12, 1.9, CZ - 14.1, 9.4, 3.2, 0.1, 0x2a6fb0);
    box(parts, HOME.x, 0.5, HOME.z, 3.4, 1.0, 1.2, 0x3a4450);
    box(parts, HOME.x, 1.02, HOME.z, 3.6, 0.08, 1.4, 0x9aa6b2);
    // lighting truss + heads, cable runs
    for (const ox of [-14, 14]) {
      box(parts, CX + ox, 3.9, CZ - 6, 0.14, 0.14, 10, 0x59636e);
      box(parts, CX + ox, 3.9, CZ + 6, 0.14, 0.14, 10, 0x59636e);
      for (let i = -1; i <= 1; i++) box(parts, CX + ox, 3.6, CZ + i * 4, 0.4, 0.3, 0.4, 0xfff0c0);
    }
    for (const b of BOOTHS) {
      box(parts, b.x, 0.06, b.z, 6, 0.12, 6, 0x1c2830); // booth pad
      box(parts, b.x, 0.55, b.z - 2.4, 3.4, 1.1, 1.0, 0x313a46); // booth desk
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // ON AIR sign (animated unique material, not merged)
    this.onAirMat = mats.unique({ color: 0x330000, emissive: 0xe83a3a, emissiveIntensity: 0.4, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.6, 0.15), this.onAirMat);
    sign.position.set(CX, 3.5, CZ - 14.8); sign.name = 'tv-heist-onair';
    this.group.add(sign);
    // Street dressing (PropKit, shared materials): lit HAVOC TV neon over the
    // entrance, 3 show posters on piers, 2 floodlights on the roof edge.
    props.add(this.group, 'neon', { x: CX, y: 3.62, z: 381.62, rotY: Math.PI, text: 'HAVOC TV', color: 0x35e0ff });
    const posters: [number, string, number][] = [[521.75, 'LIVE\nTONIGHT', 0xe83a3a], [529.25, 'NIGHT\nSHIFT', 0x35e0ff], [550.75, 'STUDIO\nTAPES', 0xffb02a]];
    for (const [x, text, color] of posters) props.add(this.group, 'sign', { x, y: 0.35, z: 381.6, rotY: Math.PI, text, color });
    for (const x of [520, 560]) props.add(this.group, 'floodlight', { x, y: 4.33, z: 383.2, rotY: Math.PI, scale: 0.75, color: 0xf0b01c });
  }

  private buildBooths() {
    for (const b of BOOTHS) {
      const g = new THREE.Group();
      const desk = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.9, 0.9), mats.std({ color: 0x2a323c, roughness: 0.5, metalness: 0.3 }));
      desk.position.set(b.x, 0.45, b.z - 1.2); desk.castShadow = false;
      const screenMat = mats.unique({ color: 0x120a0a, emissive: 0xe83a3a, emissiveIntensity: 1.2, roughness: 0.3 });
      const screen = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 0.9), screenMat);
      screen.position.set(b.x, 1.25, b.z - 1.7); screen.rotation.y = Math.PI;
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.9, 0.1), mats.std({ color: 0x59636e, roughness: 0.5, metalness: 0.6 }));
      post.position.set(b.x, 0.9, b.z - 1.65);
      g.add(desk, screen, post);
      this.group.add(g);
      this.booths.push({ mesh: g, screen: screenMat, done: false });
    }
  }

  private hoursOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }
  private onFootNear(x: number, z: number, r: number): boolean {
    if (this.game.player.vehicle || (this.game as any).dead) return false;
    const p = this.game.player.position;
    return Math.hypot(p.x - x, p.z - z) < r;
  }

  private spawnDirector() {
    this.clearDirector();
    const m = new CharacterModel(MODELS.man ?? MODELS[Object.keys(MODELS)[0]]);
    m.applyLook(randomLook('business', false, () => 0.4));
    m.whenReady.then(() => { if (!this.disposed && this.director === m) m.play('idle', 0); }).catch(() => {});
    this.dirX = HOME.x; this.dirZ = HOME.z; this.dirYaw = Math.PI;
    m.object.position.set(this.dirX, 0, this.dirZ);
    this.group.add(m.object);
    this.director = m;
    this.dirState = 'idle'; this.nextCheck = CHECK_EVERY;
  }
  private clearDirector() {
    if (this.director) { this.group.remove(this.director.object); this.director = null; }
    this.dirState = 'idle';
  }

  private start() {
    if (this.active || this.cooldown > 0) return;
    this.active = true; this.idx = 0; this.left = TIME_LIMIT;
    this.booths.forEach((b) => {
      b.done = false;
      b.screen.emissive.setHex(0xe83a3a); b.screen.emissiveIntensity = 1.2;
    });
    this.spawnDirector();
    this.game.wanted.addHeat(60);
    this.game.bus.emit('crime', { kind: 'tv-studio-heist', heat: 60, position: this.game.player.position.clone() });
    this.game.bus.emit('mission', { kind: 'start', id: 'tv-studio-heist', text: 'Hijack 4 broadcast booths in 4 minutes' });
    this.game.hud.toast('ON AIR HEIST', `4 booths in ${TIME_LIMIT / 60} minutes - dodge the director`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private hijack() {
    if (!this.active || this.idx >= BOOTHS.length) return;
    const wanted = this.game.wanted.level > 0;
    const pay = Math.round(PAY.petty * (wanted ? 1.25 : 1));
    this.game.bus.emit('cash', { amount: pay, reason: 'broadcast hijack' });
    this.game.hud.toast(`FEED HIJACKED ${this.idx + 1}/4`, `+${pay} dollars${wanted ? ' (wanted +25%)' : ''}`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    const booth = this.booths[this.idx];
    booth.done = true;
    booth.screen.emissive.setHex(0x3ae07a); booth.screen.emissiveIntensity = 2.2;
    this.idx++;
    if (this.idx >= BOOTHS.length) this.finish(true);
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'tv-studio-heist' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'tv studio heist' });
      this.game.hud.toast('HEADLINE OWNED', `+${PAY.heist} dollars - all 4 feeds hijacked`);
    } else {
      this.game.hud.toast('HEIST FAILED', 'Out of time - the studio cut to backup feeds');
    }
    this.clearDirector();
    this.boothRing.setVisible(false);
    this.cooldown = 45;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    this.belt?.tick(this.game);
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > 400;
    if (camFar && !this.active) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.cooldown = Math.max(0, this.cooldown - dt);
    // pulse the ON AIR sign while a heist runs
    if (this.onAirMat) this.onAirMat.emissiveIntensity = this.active ? 2 + Math.sin(this.game.time * 6) * 0.8 : 0.4 + this.game.gfx.night * 0.5;

    if (!this.active) {
      if (this.hoursOpen() && this.cooldown <= 0 && !camFar) {
        this.setHud(`TV HEIST - control desk: steal 4 feeds for ${PAY.heist} dollars (10:00-20:00)`);
        const inter = (this.game as any).interact;
        if (inter && this.onFootNear(HOME.x, HOME.z, 4)) {
          inter.offer({
            id: 'tv-studio-heist-start', x: HOME.x, y: 1, z: HOME.z, r: 4,
            priority: 7, hold: 1,
            label: `Start the TV heist - 4 booths, ${PAY.heist} dollars`,
            act: () => this.start(),
          });
        }
      } else {
        this.setHud(this.hoursOpen() ? '' : `TV heist ${OPEN}:00-${CLOSE}:00 - off air now`);
      }
      return;
    }

    this.left -= dt;
    if (this.left <= 0) { this.finish(false); return; }
    const booth = BOOTHS[this.idx];
    this.blip.x = booth.x; this.blip.z = booth.z;
    this.game.frameBlips.push(this.blip);
    this.boothRing.set(booth.x, 0.06, booth.z, 3);
    this.boothRing.setVisible(true);
    const p = this.game.player.position;
    const wanted = this.game.wanted.level > 0;
    this.setHud(`BOOTH ${this.idx + 1}/4 - ${Math.ceil(this.left)}s LEFT - ${Math.round(Math.hypot(p.x - booth.x, p.z - booth.z))}m${wanted ? ' - wanted +25%' : ''}${this.dirState === 'check' ? ' - DIRECTOR CHECKING!' : ''}`);

    // director: checks one booth per minute, then returns home
    if (this.director && !camFar) {
      this.nextCheck -= dt;
      if (this.dirState === 'idle' && this.nextCheck <= 0) {
        // next unhijacked booth (or the current one), else home patrol
        this.dirTarget = this.idx < BOOTHS.length ? this.idx : 0;
        this.dirState = 'walk'; this.checkFired = false;
      }
      if (this.dirState === 'check') {
        this.checkLeft -= dt;
        this.dirYaw = Math.atan2(p.x - this.dirX, p.z - this.dirZ);
        if (!this.checkFired && Math.hypot(p.x - this.dirX, p.z - this.dirZ) <= CATCH_R) {
          this.checkFired = true;
          this.left -= CATCH_COST;
          this.game.hud.toast('CAUGHT BY THE DIRECTOR', `-${CATCH_COST}s - the booth check exposed you`);
          this.game.wanted.addHeat(20);
        }
        if (this.checkLeft <= 0) { this.dirState = 'walk'; this.dirTarget = -1; }
      } else if (this.dirState === 'walk') {
        const dest = this.dirTarget >= 0 ? BOOTHS[this.dirTarget] : HOME;
        const dx = dest.x - this.dirX, dz = dest.z - this.dirZ, d = Math.hypot(dx, dz);
        if (d > 0.5) {
          this.dirX += (dx / d) * DIRECTOR_SPEED * dt;
          this.dirZ += (dz / d) * DIRECTOR_SPEED * dt;
          this.dirYaw = Math.atan2(dx, dz);
        } else if (this.dirTarget >= 0) {
          this.dirState = 'check'; this.checkLeft = CHECK_WAIT;
          try { this.director.play('idle', 0); } catch { /* not ready yet */ }
        } else {
          this.dirState = 'idle'; this.nextCheck = CHECK_EVERY;
        }
      }
      this.director.object.position.set(this.dirX, 0, this.dirZ);
      this.director.object.rotation.y = this.dirYaw;
      this.director.update(dt);
    }

    const inter = (this.game as any).interact;
    if (inter && this.onFootNear(booth.x, booth.z, 5)) {
      inter.offer({
        id: 'tv-studio-hijack', x: booth.x, y: 1, z: booth.z, r: 5,
        priority: 8, hold: HOLD_S,
        label: `Hold to hijack feed ${this.idx + 1}/4 - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`,
        act: () => this.hijack(),
      });
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    const cam = this.game.gfx.camera.position;
    return {
      active: this.active, visible: this.group.visible && Math.hypot(cam.x - CX, cam.z - CZ) < 400,
      idx: this.idx, left: Math.max(0, Math.ceil(this.left)), director: !!this.director, dirState: this.dirState,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  dispose() {
    this.belt?.dispose(); this.belt = null;
    this.disposed = true;
    this.active = false;
    this.clearDirector();
    this.homeRing.remove();
    this.boothRing.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    for (const b of this.booths) b.screen.dispose();
    this.onAirMat?.dispose();
    this.hud?.remove();
    delete (this.game as any).tvStudioHeist;
  }
}
