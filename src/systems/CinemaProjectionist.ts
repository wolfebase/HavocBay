/**
 * S681 - Cinema Projectionist: thread it, dim it, sell the popcorn.
 * At the open-air projection booth in the downtown plaza (20, -124; the
 * Rialto in src/world/RoomCinema.ts sits at 205, -41 with its screen on
 * the north wall, so its booth is above the screen and unreachable - this
 * portable booth station is the player-facing one, and game.cinema is
 * consulted with ?. for what film is playing). An interact.offer starts
 * a 3-minute show:
 * 4 blipped reels in order, hold to work 2 s to thread each, each pays
 * PAY.petty, finishing all 4 pays PAY.job. A projector jam (30% per reel,
 * guaranteed once by the 2nd reel) costs 10 s unless you hold to work
 * 1 s to clear it. One blip, one uniqueBasic screen-glow mesh, idle when
 * no show is live. Popcorn: an 8 dollar bucket (+20 HP) at the stand.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';

const BX = 20, BZ = -124;   // downtown plaza, 55 x 55 around (41, -123): booth, pedestals and popcorn stand all inside it
const SHOW_SECONDS = 180;
const JAM_SECONDS = 10;
const REELS = 4;
const NEAR = 300;
const REEL_COLOURS = [0x8a7a3a, 0x3a5a7a, 0x8a5a6a, 0x3a7a5a]; // muted reel cans
const BRASS = 0xb08d57; // brass instead of yellow trim
const REEL_NAMES = ['BAY CHASE', 'ROBOT CAT', 'SUNSET HEIST', 'MIDNIGHT DRIVE'];
const REEL_X = (i: number) => BX - 4.5 + i * 3;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  g.rotateY(ry);
  g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}

export class CinemaProjectionist implements System {
  static anchor = { x: BX, z: BZ, r: 60 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // thread pedestals: visible only during a show
  private ring!: InstHandle;
  private blip: Blip = { x: BX, z: BZ, color: '#ffd23f', size: 9 };
  private glowMat = mats.uniqueBasic({ color: 0xfff2c8, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
  private glow!: THREE.Mesh;
  private reelA: THREE.Mesh | null = null;
  private reelB: THREE.Mesh | null = null;
  private coneMat = mats.uniqueBasic({ color: 0xfff2c8, transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
  private heapMat = mats.unique({ color: 0xffe9b8, emissive: 0xffc873, emissiveIntensity: 1.1, roughness: 0.9 });
  private glassMat = mats.unique({ color: 0xbfe6e8, transparent: true, opacity: 0.22, roughness: 0.08, metalness: 0.3, side: THREE.DoubleSide, depthWrite: false });
  private bulbs: InstBatch | null = null;
  private boardTex: THREE.CanvasTexture | null = null;
  private lampMat = mats.unique({ color: 0xfff2c8, emissive: 0xffe9a0, emissiveIntensity: 0.2, roughness: 0.4 });
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private reel = 0;
  private timeLeft = 0;
  private jam = false;
  private jamLeft = 0;
  private shows = 0;
  private lastPop = -999;

  constructor(private game: Game) {
    (game as any).cinemaProjectionist = this;
    this.group.name = 'cinema-projectionist';
    this.runGroup.name = 'cinema-run'; this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.buildBooth();
    this.ring = inst.add('ring', { x: BX, y: 0.06, z: BZ, scale: 2, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endShow(false, 'You went down mid-show'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'projectionist', name: 'PROJECTION', glyph: 'P', bg: '#8a1f2e',
        rows: () => [
          { t: 'Cinema Projectionist', s: this.active ? `Reel ${this.reel + 1}/${REELS} - ${Math.ceil(this.timeLeft)}s left` : '4 reels, hold to thread, jams cost 10 s', c: '#ffd23f' },
          { t: 'Start a show', s: this.active ? 'Show live' : `Finish pays ${PAY.job} dollars`, act: () => this.startShow() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private cinemaInfo(): any { try { return (this.game as any).cinema?.debug?.() ?? null; } catch { return null; } }

  private textTex(text: string, bg: string, fg: string): THREE.CanvasTexture {
    const cv = document.createElement('canvas'); cv.width = 1024; cv.height = 144;
    const c = cv.getContext('2d')!; c.fillStyle = bg; c.fillRect(0, 0, 1024, 144);
    c.fillStyle = fg; c.font = '700 92px Rajdhani, Arial, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(text, 512, 76);
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; this.boardTex = tex; return tex;
  }

  private buildBooth() {
    const parts: THREE.BufferGeometry[] = [];
    const partR = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx: number) => {
      g.rotateX(rx); g.translate(x, y, z); parts.push(tint(g.toNonIndexed(), hex));
    };
    part(parts, new THREE.BoxGeometry(11, 1.05, 1.1), 0x6b4a33, BX, 0.53, BZ);
    part(parts, new THREE.BoxGeometry(11.4, 0.08, 1.3), BRASS, BX, 1.09, BZ);
    part(parts, new THREE.BoxGeometry(11, 3.4, 0.12), 0x241c16, BX, 1.7, BZ - 1.6);
    part(parts, new THREE.BoxGeometry(10.4, 3.2, 0.1), BRASS, BX, 1.8, BZ - 1.5);
    // oxblood side walls in stepped tiles
    for (const sx of [-5.5, 5.5]) for (let r = 0; r < 5; r++) for (let k = 0; k < 4; k++) {
      part(parts, new THREE.BoxGeometry(0.1, 0.62, 0.72), (r + k) % 2 ? 0x6e1f26 : 0x8d3a32, BX + sx, 0.65 + r * 0.66, BZ - 1.35 + k * 0.72 + (r % 2 ? 0.12 : 0));
    }
    // flat grey shapes on the screen: moon and a sailing boat
    part(parts, new THREE.CylinderGeometry(0.55, 0.55, 0.06, 20), 0x9aa2aa, BX + 3.2, 2.7, BZ - 1.38, Math.PI / 2);
    part(parts, new THREE.BoxGeometry(2.4, 0.28, 0.08), 0x6f757e, BX - 2.2, 1.25, BZ - 1.38);
    part(parts, new THREE.BoxGeometry(0.08, 1.7, 0.08), 0x8a8f96, BX - 2.2, 2.15, BZ - 1.38);
    partR(new THREE.BoxGeometry(0.9, 1.5, 0.05), 0x9aa2aa, BX - 1.65, 2.15, BZ - 1.38, 0); partR(new THREE.BoxGeometry(0.7, 1.2, 0.05), 0x767d86, BX - 2.75, 2.05, BZ - 1.38, 0);
    // curved cream canopy: four slanted panels rising to the back
    const zs = [1.35, 0.25, -0.85, -1.95], ys = [3.3, 3.62, 3.94, 4.26], rxs = [-0.24, -0.08, 0.08, 0.24];
    for (let i = 0; i < 4; i++) partR(new THREE.BoxGeometry(11.6, 0.09, 1.25), 0xefe4cc, BX, ys[i], BZ + zs[i], rxs[i]);
    part(parts, new THREE.BoxGeometry(11.6, 0.14, 0.14), BRASS, BX, 3.28, BZ + 1.95);
    // title board with black letters
    const board = new THREE.Mesh(new THREE.PlaneGeometry(7.2, 1.0), mats.std({ map: this.textTex('PICTURE HOUSE', '#efe4cc', '#1c1712'), roughness: 0.8 }));
    board.position.set(BX, 4.55, BZ + 1.9); board.castShadow = false; this.group.add(board);
    // projector: as tall as a man standing on the counter, two 0.9 m reels
    part(parts, new THREE.BoxGeometry(1.5, 0.22, 0.9), 0x14161c, BX, 1.22, BZ);
    part(parts, new THREE.BoxGeometry(0.9, 1.1, 0.7), 0x1e222b, BX, 1.9, BZ);
    part(parts, new THREE.BoxGeometry(1.1, 0.5, 0.85), 0x14161c, BX, 2.55, BZ);
    part(parts, new THREE.CylinderGeometry(0.14, 0.14, 0.5, 10), 0x9aa2aa, BX, 2.3, BZ - 0.55);
    const reelGeo = new THREE.CylinderGeometry(0.45, 0.45, 0.09, 20); reelGeo.rotateX(Math.PI / 2);
    this.reelA = new THREE.Mesh(reelGeo, mats.std({ color: 0x8a7a3a, metalness: 0.8, roughness: 0.35 }));
    this.reelA.position.set(BX - 0.62, 3.05, BZ); this.reelA.castShadow = false; this.group.add(this.reelA);
    this.reelB = new THREE.Mesh(reelGeo.clone(), mats.std({ color: 0x3a5a7a, metalness: 0.8, roughness: 0.35 }));
    this.reelB.position.set(BX + 0.62, 3.05, BZ); this.reelB.castShadow = false; this.group.add(this.reelB);
    // pale light cone, projector lens to screen
    const coneGeo = new THREE.ConeGeometry(0.85, 1.5, 12, 1, true); coneGeo.rotateX(Math.PI / 2);
    const cone = new THREE.Mesh(coneGeo, this.coneMat); cone.position.set(BX, 2.3, BZ - 0.95); cone.castShadow = false; this.group.add(cone);
    // 4 reel cans on the back wall; thread pedestals stay run only
    const pedParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < REELS; i++) {
      part(parts, new THREE.CylinderGeometry(0.34, 0.34, 0.1, 14), REEL_COLOURS[i], REEL_X(i), 2.5, BZ - 1.45, Math.PI / 2);
      part(pedParts, new THREE.BoxGeometry(0.5, 0.9, 0.5), 0x3a2e22, REEL_X(i), 0.45, BZ + 2.2);
      part(pedParts, new THREE.CylinderGeometry(0.12, 0.12, 0.3, 8), 0x9aa2aa, REEL_X(i), 1.05, BZ + 2.2);
    }
    // popcorn counter as a glass case with a glowing heap
    part(parts, new THREE.BoxGeometry(2.6, 1.0, 1.1), 0x6b4a33, BX + 7, 0.5, BZ);
    part(parts, new THREE.BoxGeometry(2.8, 0.08, 1.25), BRASS, BX + 7, 1.04, BZ);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
      mesh.name = 'projectionist-booth'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const pedGeo = mergeGeometries(pedParts, false);
    pedParts.forEach((g) => g.dispose());
    if (pedGeo) {
      const pedMesh = new THREE.Mesh(pedGeo, mats.std({ vertexColors: true, roughness: 0.75 }));
      pedMesh.name = 'projectionist-pedestals'; pedMesh.castShadow = false; pedMesh.receiveShadow = true;
      pedMesh.matrixAutoUpdate = false; pedMesh.updateMatrix();
      this.runGroup.add(pedMesh);
    }
    const caseMesh = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.9, 1.0), this.glassMat);
    caseMesh.position.set(BX + 7, 1.53, BZ); caseMesh.castShadow = false; this.group.add(caseMesh);
    const heap = new THREE.Mesh(new THREE.SphereGeometry(0.55, 12, 8), this.heapMat);
    heap.scale.set(1.6, 0.75, 1.0); heap.position.set(BX + 7, 1.18, BZ); heap.castShadow = false; this.group.add(heap);
    // two rows of warm bulbs under the canopy edge
    this.bulbs = inst.batch('orb', 24, { owner: this.group, base: new THREE.Matrix4().makeScale(0.11, 0.11, 0.11) });
    const _m = new THREE.Matrix4();
    for (let r = 0; r < 2; r++) for (let i = 0; i < 12; i++) { _m.makeTranslation(BX - 5.25 + i * 0.95, 3.18, BZ + (r ? -0.35 : 1.35)); this.bulbs.setMatrixAt(i + r * 12, _m); this.bulbs.setColorAt(i + r * 12, new THREE.Color(0xffc27a)); }
    this.glow = new THREE.Mesh(new THREE.PlaneGeometry(10, 3.0), this.glowMat);
    this.glow.position.set(BX, 1.8, BZ - 1.44); this.glow.name = 'projectionist-screen-glow';
    this.glow.castShadow = false;
    this.group.add(this.glow);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 8), this.lampMat);
    lamp.position.set(BX, 2.3, BZ - 0.45); lamp.name = 'projectionist-lamp'; lamp.castShadow = false;
    this.group.add(lamp);
  }

  private startShow() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - BX, p.z - BZ) > 6) { this.game.hud.toast('PROJECTIONIST', 'Go to the booth first'); return; }
    this.active = true; this.reel = 0; this.timeLeft = SHOW_SECONDS;
    this.jam = false; this.jamLeft = 0;
    this.showCurrent();
    this.game.bus.emit('mission', { kind: 'start', id: 'cinema-projectionist', text: 'Thread 4 reels - clear any jams' });
    this.game.hud.toast('SHOW STARTED', `Thread 4 reels in 3 minutes - finish pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private showCurrent() {
    this.blip.x = REEL_X(this.reel); this.blip.z = BZ + 2.2;
    this.blip.color = this.jam ? '#ff5a3a' : '#ffd23f'; this.blip.size = 9;
    this.ring.set(this.blip.x, 0.06, this.blip.z, 1.8); this.ring.setColor(this.jam ? 0xff5a3a : 0xffd23f); this.ring.setVisible(true);
  }

  private thread() {
    if (!this.active || this.jam) return;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'cinema reel threaded' });
    this.game.hud.toast(`REEL ${this.reel + 1}/${REELS} LIVE`, `${REEL_NAMES[this.reel]} threaded - +${PAY.petty} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.reel++;
    if (this.reel >= REELS) { this.finishShow(); return; }
    // Jam: 30% per reel, guaranteed once by the 2nd reel.
    if (this.reel === 2 || Math.random() < 0.3) {
      this.jam = true; this.jamLeft = JAM_SECONDS;
      this.game.hud.toast('PROJECTOR JAM!', 'Hold to work 1 s to clear it - or lose 10 s');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
    }
    this.showCurrent();
  }

  private clearJam() {
    if (!this.active || !this.jam) return;
    this.jam = false;
    this.game.hud.toast('JAM CLEARED', 'Back to threading');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showCurrent();
  }

  private finishShow() {
    this.shows++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'cinema show complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'cinema-projectionist', text: `Show complete - +${PAY.job} dollars` });
    this.game.hud.toast('SHOW BANKED!', `4 reels threaded - +${PAY.job} dollars. Popcorn stand is hot.`);
    this.endShow(true);
  }

  private endShow(ok: boolean, why = '') {
    if (!this.active) return;
    this.active = false; this.jam = false; this.runGroup.visible = false;
    this.ring.setVisible(false);
    this.glowMat.opacity = 0; this.lampMat.emissiveIntensity = 0.2;
    this.setHud('');
    if (!ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'cinema-projectionist', text: why }); this.game.hud.toast('SHOW OVER', why); }
  }

  private buyPopcorn() {
    if (this.game.time - this.lastPop < 30) { this.game.hud.toast('POPCORN', 'One serving per 30 seconds'); return; }
    if (this.game.player.cash < 8) { this.game.hud.toast('POPCORN', '8 dollars a bucket'); return; }
    this.game.bus.emit('cash', { amount: -8, reason: 'cinema popcorn' });
    this.lastPop = this.game.time;
    this.game.player.health = Math.min(100, this.game.player.health + 20);
    this.game.hud.toast('POPCORN!', '+20 HP - crunchy and salty');
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - BX, cam.z - BZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) { this.setHud(''); return; }
    if (this.reelA) this.reelA.rotation.z += dt * 1.4;
    if (this.reelB) this.reelB.rotation.z -= dt * 1.1;
    const p = this.game.player.position;
    const cinema = this.cinemaInfo();
    const filmLine = cinema && typeof cinema.film === 'number' && cinema.film >= 0 ? ` Rialto is showing a film.` : '';
    if (!this.active) {
      this.runGroup.visible = false;
      this.glowMat.opacity = 0.25;
      this.lampMat.emissiveIntensity = 0.2 + Math.sin(this.game.time * 3) * 0.15;
      this.ring.set(BX, 0.06, BZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setVisible(camNear);
      if (camNear) { this.blip.x = BX; this.blip.z = BZ; this.blip.color = '#ffd23f'; this.blip.size = 8; this.game.frameBlips.push(this.blip); }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - BX) ** 2 + (p.z - BZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'projectionist-start', x: BX, y: 1, z: BZ, r: 5, priority: 4,
          label: `Start a show - thread 4 reels, finish pays ${PAY.job} dollars`,
          act: () => this.startShow(),
        });
      }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - (BX + 7)) ** 2 + (p.z - BZ) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: 'projectionist-popcorn', x: BX + 7, y: 1, z: BZ, r: 3.5, priority: 3,
          label: 'Buy popcorn - 8 dollars, +20 HP', act: () => this.buyPopcorn(),
        });
      }
      this.setHud(camNear ? `PROJECTION BOOTH - 4 reels, each ${PAY.petty} dollars, finish ${PAY.job} dollars.${filmLine}` : '');
      return;
    }
    this.runGroup.visible = true;
    this.timeLeft -= dt;
    if (this.jam) {
      this.jamLeft -= dt;
      this.glowMat.opacity = 0.08 + Math.max(0, Math.sin(this.game.time * 22)) * 0.1;
      if (this.jamLeft <= 0) {
        this.jam = false;
        this.game.hud.toast('JAM RAN OVER', '10 seconds lost - the reel waits');
        this.showCurrent();
      }
    } else {
      // Screen glow pulses while a reel is live; lamp follows.
      this.glowMat.opacity = 0.45 + Math.sin(this.game.time * 6) * 0.22 + Math.sin(this.game.time * 17) * 0.06;
      this.lampMat.emissiveIntensity = 2.2;
    }
    if (this.timeLeft <= 0) { this.endShow(false, `Out of time on reel ${this.reel + 1} of ${REELS}`); return; }
    this.game.frameBlips.push(this.blip);
    this.ring.set(this.blip.x, 0.06, this.blip.z, 1.8 + Math.sin(this.game.time * 5) * 0.25);
    if ((p.x - this.blip.x) ** 2 + (p.z - this.blip.z) ** 2 < 12.25) {
      if (this.jam) {
        (this.game as any).interact?.offer({
          id: 'projectionist-clear-jam', x: this.blip.x, y: 1.3, z: this.blip.z, r: 3.5, priority: 5, hold: 1,
          label: `Clear the jam - hold to work - ${Math.ceil(this.jamLeft)}s left`, act: () => this.clearJam(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'projectionist-thread', x: this.blip.x, y: 1.3, z: this.blip.z, r: 3.5, priority: 5, hold: 2,
          label: `Thread reel ${this.reel + 1}/${REELS} - ${REEL_NAMES[this.reel]} - hold to work, +${PAY.petty} dollars`,
          act: () => this.thread(),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.jam
      ? `JAMMED - CLEAR IT - ${Math.ceil(this.jamLeft)}s left - reel ${this.reel + 1}/${REELS} - ${mins}:${String(secs).padStart(2, '0')}`
      : `REEL ${this.reel + 1}/${REELS} - ${REEL_NAMES[this.reel]} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - this.blip.x, p.z - this.blip.z))}m to the reel`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, reel: this.reel, jam: this.jam,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), shows: this.shows,
      glowOpacity: Math.round(this.glowMat.opacity * 100) / 100,
      cinema: !!this.cinemaInfo(), x: BX, z: BZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.jam = false;
    try { this.ring.remove(); } catch { /* already gone */ }
    try { this.bulbs?.dispose(); } catch { /* gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.glowMat.dispose(); this.lampMat.dispose(); this.coneMat.dispose(); this.heapMat.dispose(); this.glassMat.dispose();
    this.boardTex?.dispose(); this.boardTex = null;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).cinemaProjectionist;
  }
}
