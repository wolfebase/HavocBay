/**
 * S3218 - Crown Heights: the buskers draw a chalk line. Three buskers play on the
 * pavement corner at (12.5, -340); a set runs 90 s, five songs of 18 s. A chalk
 * ring marks where the player must stand: hold the prompt on the line for 1 s to
 * work a song for PAY.petty, then the line shifts one step to a new spot. Let a
 * song run out and the line still shifts, but the next hold is blocked for 10 s.
 * All five songs pays PAY.job on top. Sets auto-start every 4 real minutes.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from './Bank';

const CX = 12.5, CZ = -340;
const SET_LEN = 90, SONG_LEN = 18, SONGS = 5, PERIOD = 240;
const SLOTS = [-348, -345.5, -343, -340.5, -338]; // all south of the z=-328 road edge (-337)
const ORDER = [2, 3, 4, 1, 0]; // slot for each song: the line walks away, then back
const BUSKERS: [number, number][] = [[11.0, -342.5], [11.2, -340], [11.0, -337.6]];
const SND = '/assets/audio/kenney-interface-sounds/';
const _m = new THREE.Matrix4();
const _pos = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  const c = new THREE.Color(hex), cnt = n.attributes.position.count, a = new Float32Array(cnt * 3);
  for (let i = 0; i < cnt; i++) c.toArray(a, i * 3);
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}
function part(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = tint(geo, hex);
  if (rx || ry || rz) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
  g.translate(x, y, z);
  return g;
}

export class ChalkLineBuskers implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private line!: InstBatch;
  private restRing!: InstHandle; // at rest: only the BUSKERS sign + this one ring (scale 2.5)
  private folk: Crowd;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private disposed = false;
  private live = false;
  private joined = false;
  private song = 0; // 0..4, index into ORDER
  private songLeft = SONG_LEN;
  private setLeft = SET_LEN;
  private songsDone = 0;
  private misses = 0;
  private penaltyLeft = 0;
  private nextStart: number;
  private tick = 0;

  constructor(private game: Game) {
    (game as any).chalkLineBuskers = this;
    this.nextStart = game.time + 6; // first set soon, so the spot is never empty on arrival
    this.group.name = 'chalk-line-buskers';
    this.group.userData.noBatch = true;
    this.liveGroup.name = 'chalk-line-live';
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);

    props.add(this.group, 'sign', { x: 15.2, z: -340, rotY: -Math.PI / 2, text: 'CHALK', color: 0xffd23f });

    this.buildHat();
    this.line = inst.batch('ring', SLOTS.length, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(1.5, 1, 1.5), color: 0x9fb8ff });
    for (let i = 0; i < SLOTS.length; i++) {
      _m.makeTranslation(CX, 0.06, SLOTS[i]);
      this.line.setMatrixAt(i, _m);
      this.line.handles[i].setVisible(false);
    }
    this.liveGroup.visible = false;
    this.restRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.folk = crowd('casual', 3, { owner: this.liveGroup, act: 'work' });
    for (let i = 0; i < 3; i++) this.folk.setVisible(i, false);

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private buildHat() {
    const parts: THREE.BufferGeometry[] = [
      part(new THREE.CylinderGeometry(0.34, 0.38, 0.12, 14), 0x7a4a22, 12.2, 0.06, -341.8),
      part(new THREE.CylinderGeometry(0.18, 0.21, 0.14, 12), 0x8a5a30, 12.2, 0.17, -341.8),
      part(new THREE.BoxGeometry(0.5, 0.06, 0.34), 0xd8c98a, 12.2, 0.03, -340.9),
      part(new THREE.BoxGeometry(0.44, 0.05, 0.3), 0x2a6fd8, 11.6, 0.03, -342.6, 0, 0.4),
      part(new THREE.SphereGeometry(0.09, 8, 6), 0xffd23f, 12.35, 0.12, -341.6),
      part(new THREE.SphereGeometry(0.07, 8, 6), 0x3cdc5a, 12.05, 0.12, -342.0),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const hat = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    hat.castShadow = false; hat.receiveShadow = true; hat.matrixAutoUpdate = false; hat.updateMatrix();
    this.liveGroup.add(hat);
  }

  start() {
    if (this.disposed || this.live) return;
    this.live = true; this.joined = false; this.song = 0; this.songLeft = SONG_LEN;
    this.setLeft = SET_LEN; this.songsDone = 0; this.misses = 0; this.penaltyLeft = 0;
    this.nextStart = this.game.time + PERIOD;
    this.liveGroup.visible = true;
    this.restRing.setVisible(false);
    this.showLine();
    for (let i = 0; i < 3; i++) { this.folk.setVisible(i, true); this.folk.act(i, 'work'); }
    this.game.hud.toast('BUSKERS ON THE LINE', 'Join, then hold on the chalk ring');
    this.sound('confirmation_001', 0.5);
  }

  stop() { this.end(false); }

  private end(finished: boolean) {
    if (!this.live) return;
    this.live = false; this.joined = false; this.penaltyLeft = 0;
    this.liveGroup.visible = false;
    this.restRing.setVisible(true);
    for (let i = 0; i < 3; i++) this.folk.setVisible(i, false);
    if (finished) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'buskers full set' });
      this.game.hud.toast('FULL SET!', `+${PAY.job} dollars for all five songs`);
      this.sound('confirmation_001', 0.6);
    } else if (this.songsDone > 0) {
      this.game.hud.toast('SET OVER', `${this.songsDone} of 5 songs worked`);
    }
    this.setHud('');
  }

  private shiftLine() {
    this.song++;
    if (this.song >= SONGS) { this.end(false); return; }
    this.songLeft = SONG_LEN;
    this.showLine();
    this.sound('click_001', 0.45);
  }

  private showLine() {
    const cur = ORDER[this.song];
    for (let i = 0; i < SLOTS.length; i++) {
      this.line.handles[i].setVisible(true);
      if (i === cur) { _m.makeTranslation(CX, 0.06, SLOTS[i]); this.line.setMatrixAt(i, _m); this.line.handles[i].setColor(0xffd23f); }
      else { _m.makeTranslation(CX, 0.06, SLOTS[i]); this.line.setMatrixAt(i, _m); this.line.handles[i].setColor(0x9fb8ff); }
    }
  }

  private completeSong() {
    if (!this.live || !this.joined || this.penaltyLeft > 0) return;
    this.songsDone++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'buskers chalk line' });
    this.game.hud.toast(`SONG ${this.songsDone}/5`, `+${PAY.petty} dollars - follow the line`);
    this.sound('drop_002', 0.55);
    if (this.songsDone >= SONGS) { this.end(true); return; }
    this.shiftLine();
  }

  private sound(name: string, volume: number) {
    (this.game as any).audio?.play(`${SND}${name}.ogg`, { volume, position: _pos.set(CX, 1, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    if (!this.live && this.game.time >= this.nextStart) this.start();
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > 300 * 300) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 900; // 30 m
    if (!near) { this.setHud(''); return; }

    if (this.live) {
      this.game.frameBlips.push(this.blip);
      this.setLeft -= dt; this.songLeft -= dt; if (this.penaltyLeft > 0) this.penaltyLeft -= dt;
      this.tick += dt;
      if (this.tick >= 1) { // 1 Hz only: song expiry and set end
        this.tick = 0;
        if (this.setLeft <= 0) this.end(false);
        else if (this.songLeft <= 0) {
          this.misses++; this.penaltyLeft = 10;
          this.game.hud.toast('LINE MOVED', 'Off the line - 10 s wait for the next hold');
          this.shiftLine();
        }
      }
      for (let i = 0; i < 3; i++) this.folk.setAt(i, BUSKERS[i][0], 0, BUSKERS[i][1], Math.PI / 2);
      if (!this.game.player.vehicle && !this.game.dead) {
        const inter = (this.game as any).interact;
        if (!this.joined && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 25) {
          inter?.offer({ id: 'chalk-line-join', x: CX, y: 1, z: CZ, r: 5, priority: 4, label: 'Join the buskers - follow the chalk line', act: () => { this.joined = true; this.game.hud.toast('ON THE LINE', 'Hold on the chalk ring'); } });
        } else if (this.joined && this.penaltyLeft <= 0) {
          inter?.offer({ id: 'chalk-line-work', x: CX, y: 1, z: SLOTS[ORDER[this.song]], r: 2.4, priority: 5, hold: 1, label: `Work the chalk line - Song ${this.song + 1}/5, ${PAY.petty} dollars`, act: () => this.completeSong() });
        }
      }
      if (!this.joined) this.setHud('BUSKERS: join, then follow the chalk line');
      else if (this.penaltyLeft > 0) this.setHud(`Line moved! Wait ${Math.ceil(this.penaltyLeft)} s - Song ${this.song + 1}/5`);
      else this.setHud(`Hold on the chalk line - Song ${this.song + 1}/5 - ${Math.ceil(this.songLeft)} s`);
    } else {
      this.setHud((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144 ? `Buskers play every 4 minutes - next set ${Math.max(0, Math.ceil(this.nextStart - this.game.time))} s` : '');
    }
  }

  busy() { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, joined: this.joined, song: this.song + 1, songsDone: this.songsDone, misses: this.misses, lineZ: this.live ? SLOTS[ORDER[this.song]] : 0, setLeft: Math.max(0, Math.ceil(this.setLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.restRing?.remove();
    this.line?.dispose();
    this.folk?.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).chalkLineBuskers;
  }
}
