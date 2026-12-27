/**
 * S3677 - Neon Strip film shoot: the tally lamp calls the take.
 * The fun is: a scene only counts while the tally lamp is red, so you
 * call on the red, not on the clap. Pavement 12 m south of street
 * z = 164 at 260, 152 (ground y 0, flat); the rig stays on the
 * pavement and the lanes stay clear. A shoot auto-starts every 6 real
 * minutes at 17:00-22:00 and lasts 60 to 90 s. Hold for 1 s at the rig
 * to call a take: on the red it pays PAY.petty, in the dark it costs a
 * 10 s lockout. Six red calls bank PAY.job. At rest only a FILM neon
 * and one ring show.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook, type LookKind } from '../entities/CharacterModel';

const CX = 260, CZ = 152; // pavement south of street z = 164, ground y 0
const NEAR = 300;
const NEED = 6;
const FIRST_DELAY = 6, REPEAT_DELAY = 360; // 6 real minutes
const ACCENT = 0xff3b8d;
const RED = 0xff2211, DARK = 0x3a1512;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const out = tint(g.toNonIndexed(), hex);
  out.rotateX(rx); out.rotateY(ry); out.rotateZ(rz); out.translate(x, y, z);
  return out;
}
function merged(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  return geo;
}
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _v = new THREE.Vector3(), _s = new THREE.Vector3();

export class StripFilmShootLive implements System {
  static anchor = { x: CX, z: CZ, r: 45 };

  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff3b8d', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private peds: CharacterModel[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private tally: THREE.Mesh | null = null;
  private tallyMat: THREE.MeshBasicMaterial | null = null;
  private shownRed = false;
  private camBatch: ReturnType<typeof inst.batch> | null = null;
  private camT = 0;
  private camX = CX;
  private shownGroup = true;
  private shownLive = false;

  private live = false;
  private left = 0;
  private nextIn = FIRST_DELAY;
  private pollT = 0;
  private red = false; // tally state, updated at 10 Hz while live
  private phaseLeft = 0;
  private calls = 0;
  private banked = false;
  private penaltyT = 0;

  constructor(private game: Game) {
    (game as any).stripFilmShootLive = this;
    this.group.name = 'strip-film-shoot-live';
    this.liveGroup.name = 'strip-film-shoot-live-set';
    this.liveGroup.visible = false;
    game.gfx.scene.add(this.group, this.liveGroup);
    this.buildSet();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: ACCENT, owner: this.group });
    this.makeCamBatch();
    this.makePeds();
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.live; }

  debug() {
    return {
      active: this.live, visible: this.group.visible, red: this.red, calls: this.calls,
      left: Math.max(0, Math.round(this.left)), nextIn: Math.round(this.nextIn),
      banked: this.banked, penalty: Math.round(this.penaltyT), busy: this.busy(),
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  // One standing mesh (vertex colours) for the set front, rig and street props, one glow mesh, and the
  // tally lamp as the only unique (sign) material: 3 materials total in this file.
  private buildSet() {
    const dark = 0x1c2126, steel = 0x39424c, body = 0x24303c, wall = 0x232a36, wood = 0x6b4a2e, lens = 0x9fc8ff;
    const s: THREE.BufferGeometry[] = [];
    const g: THREE.BufferGeometry[] = [];
    // Set front: backdrop, sign board and platform behind the rig.
    s.push(part(new THREE.BoxGeometry(10.4, 4.3, 0.35), wall, CX, 2.15, CZ - 3.4));
    s.push(part(new THREE.BoxGeometry(10.6, 0.3, 0.45), dark, CX, 4.38, CZ - 3.4));
    s.push(part(new THREE.BoxGeometry(0.35, 4.3, 0.45), dark, CX - 5.15, 2.15, CZ - 3.4));
    s.push(part(new THREE.BoxGeometry(0.35, 4.3, 0.45), dark, CX + 5.15, 2.15, CZ - 3.4));
    s.push(part(new THREE.BoxGeometry(6.2, 1.15, 0.15), 0x111318, CX, 3.55, CZ - 3.2));
    s.push(part(new THREE.BoxGeometry(11.4, 0.12, 4.4), wood, CX, 0.06, CZ - 1.6));
    s.push(part(new THREE.BoxGeometry(11.4, 0.5, 0.25), dark, CX, 0.25, CZ + 0.55));
    s.push(part(new THREE.BoxGeometry(2.2, 0.8, 0.18), 0x2f8f5b, CX - 3.4, 0.4, CZ - 3.15));
    s.push(part(new THREE.BoxGeometry(2.2, 0.8, 0.18), 0x2f6f9f, CX + 3.4, 0.4, CZ - 3.15));
    // Glow: FILM letters on the sign board plus neon trims.
    const ly = 3.55, lz = CZ - 3.08;
    const seg = (w: number, h: number, x: number, y: number, rz = 0) => g.push(part(new THREE.BoxGeometry(w, h, 0.06), ACCENT, x, y, lz, 0, 0, rz));
    seg(0.14, 0.8, CX - 1.875 - 0.32, ly); seg(0.8, 0.12, CX - 1.875 + 0.05, ly + 0.34); seg(0.7, 0.12, CX - 1.875, ly + 0.05);
    seg(0.14, 0.8, CX - 0.625, ly);
    seg(0.14, 0.8, CX + 0.625 - 0.32, ly); seg(0.8, 0.12, CX + 0.625 + 0.05, ly - 0.34);
    seg(0.14, 0.8, CX + 1.875 - 0.35, ly); seg(0.14, 0.8, CX + 1.875 + 0.35, ly);
    seg(0.12, 0.55, CX + 1.875 - 0.18, ly - 0.1, 0.5); seg(0.12, 0.55, CX + 1.875 + 0.18, ly - 0.1, -0.5);
    g.push(part(new THREE.BoxGeometry(10.3, 0.12, 0.1), ACCENT, CX, 4.42, CZ - 3.15));
    g.push(part(new THREE.BoxGeometry(6.3, 0.08, 0.1), ACCENT, CX, 4.18, CZ - 3.15));
    g.push(part(new THREE.BoxGeometry(6.3, 0.08, 0.1), ACCENT, CX, 2.92, CZ - 3.15));
    // Camera rig on the platform.
    s.push(part(new THREE.BoxGeometry(0.14, 1.35, 0.14), dark, CX - 0.55, 0.68, CZ - 0.45, 0, 0, 0.28));
    s.push(part(new THREE.BoxGeometry(0.14, 1.35, 0.14), dark, CX + 0.55, 0.68, CZ - 0.45, 0, 0, -0.28));
    s.push(part(new THREE.BoxGeometry(0.14, 1.35, 0.14), dark, CX, 0.68, CZ + 0.55, 0.3, 0, 0));
    s.push(part(new THREE.BoxGeometry(0.7, 0.18, 0.7), steel, CX, 1.42, CZ));
    s.push(part(new THREE.BoxGeometry(0.55, 0.3, 0.4), steel, CX, 1.68, CZ));
    s.push(part(new THREE.BoxGeometry(1.0, 0.62, 0.62), body, CX, 2.05, CZ - 0.1));
    s.push(part(new THREE.BoxGeometry(0.7, 0.4, 0.55), dark, CX, 2.05, CZ + 0.35));
    s.push(part(new THREE.BoxGeometry(0.34, 0.34, 0.5), lens, CX, 2.05, CZ + 0.68));
    s.push(part(new THREE.CylinderGeometry(0.22, 0.22, 0.08, 12), dark, CX, 2.05, CZ + 0.94, Math.PI / 2));
    s.push(part(new THREE.BoxGeometry(1.04, 0.08, 0.64), ACCENT, CX, 2.38, CZ - 0.1));
    s.push(part(new THREE.BoxGeometry(0.5, 0.12, 0.4), steel, CX, 2.48, CZ - 0.1));
    s.push(part(new THREE.BoxGeometry(0.9, 0.06, 0.5), dark, CX, 1.85, CZ - 0.42));
    s.push(part(new THREE.BoxGeometry(0.24, 0.9, 0.24), steel, CX - 1.1, 0.45, CZ + 0.9));
    s.push(part(new THREE.BoxGeometry(0.55, 0.28, 0.4), wood, CX - 1.1, 0.14, CZ + 0.9));
    s.push(part(new THREE.BoxGeometry(0.24, 0.9, 0.24), steel, CX + 1.1, 0.45, CZ + 0.9));
    s.push(part(new THREE.BoxGeometry(0.55, 0.28, 0.4), wood, CX + 1.1, 0.14, CZ + 0.9));
    // Street props on the pavement (lanes stay clear).
    for (const px of [254, 266]) {
      s.push(part(new THREE.CylinderGeometry(0.07, 0.09, 4, 8), steel, px, 2, 150));
      s.push(part(new THREE.BoxGeometry(0.9, 0.12, 0.12), steel, px, 4.0, 150.35));
      s.push(part(new THREE.BoxGeometry(0.35, 0.18, 0.25), dark, px, 4.15, 150.45));
      g.push(part(new THREE.BoxGeometry(0.28, 0.1, 0.06), 0xffd9a0, px, 4.15, 150.6));
      s.push(part(new THREE.BoxGeometry(0.14, 1.1, 0.14), dark, px - 0.45, 0.55, 150.7, 0, 0, 0.3));
      s.push(part(new THREE.BoxGeometry(0.14, 1.1, 0.14), dark, px + 0.45, 0.55, 150.7, 0, 0, -0.3));
      s.push(part(new THREE.BoxGeometry(0.7, 0.45, 0.5), body, px, 1.3, 150.7, -0.35));
      g.push(part(new THREE.BoxGeometry(0.5, 0.32, 0.05), 0xfff2c0, px, 1.38, 150.95, -0.35));
    }
    s.push(part(new THREE.BoxGeometry(0.9, 0.9, 0.9), wood, 253.6, 0.45, CZ + 1.6, 0, 0.2));
    s.push(part(new THREE.BoxGeometry(0.8, 0.8, 0.8), dark, 253.6, 1.3, CZ + 1.6, 0, -0.1));
    s.push(part(new THREE.CylinderGeometry(0.4, 0.4, 0.95, 12), 0x8a5a3a, 266.6, 0.48, CZ + 1.6));
    s.push(part(new THREE.CylinderGeometry(0.38, 0.38, 0.9, 12), 0x9f8f6a, 266.6, 0.45, CZ + 2.6));
    s.push(part(new THREE.CylinderGeometry(0.45, 0.45, 0.3, 12), dark, 253.4, 0.15, CZ + 2.7, Math.PI / 2));
    for (const px of [252.8, 267.2]) {
      s.push(part(new THREE.ConeGeometry(0.22, 0.55, 10), 0xff6a1f, px, 0.28, CZ + 2.4));
      s.push(part(new THREE.CylinderGeometry(0.17, 0.19, 0.12, 10), 0xeeeeee, px, 0.32, CZ + 2.4));
    }
    const geo = merged(s);
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const glow = merged(g);
    if (glow) {
      this.geos.push(glow);
      const mesh = new THREE.Mesh(glow, mats.basic({ vertexColors: true }));
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Tally lamp: the sign material, unique so its colour can change.
    this.tallyMat = mats.uniqueBasic({ color: DARK });
    const tg = new THREE.SphereGeometry(0.13, 12, 8);
    this.geos.push(tg);
    this.tally = new THREE.Mesh(tg, this.tallyMat);
    this.tally.position.set(CX, 2.58, CZ - 0.1);
    this.tally.matrixAutoUpdate = false; this.tally.updateMatrix();
    this.group.add(this.tally);
  }

  private makeCamBatch() {
    this.camBatch = inst.batch('box', 3, { owner: this.liveGroup });
    this.camBatch.visible = false;
    const c = new THREE.Color();
    this.camBatch.setColorAt(0, c.setHex(0x24303c));
    this.camBatch.setColorAt(1, c.setHex(0x9fc8ff));
    this.camBatch.setColorAt(2, c.setHex(0x39424c));
    this.placeCam(CX, true);
  }

  private placeCam(x: number, force = false) {
    if (!this.camBatch || (!force && Math.abs(x - this.camX) < 0.01)) return;
    this.camX = x;
    _q.identity();
    _m.compose(_v.set(x, 1.25, CZ + 2.2), _q, _s.set(1.15, 0.6, 0.6)); this.camBatch.setMatrixAt(0, _m);
    _m.compose(_v.set(x, 1.25, CZ + 2.75), _q, _s.set(0.36, 0.36, 0.5)); this.camBatch.setMatrixAt(1, _m);
    _m.compose(_v.set(x, 0.08, CZ + 2.2), _q, _s.set(1.3, 0.16, 0.8)); this.camBatch.setMatrixAt(2, _m);
  }

  private setGroupVisible(v: boolean) {
    if (this.shownGroup === v) return;
    this.shownGroup = v; this.group.visible = v;
  }

  private setLiveVisible(v: boolean) {
    if (this.shownLive === v) return;
    this.shownLive = v; this.liveGroup.visible = v;
    if (this.camBatch) this.camBatch.visible = v;
  }

  private makePeds() {
    const defs: { model: string; x: number; z: number; kind: LookKind; female: boolean; seed: number }[] = [
      { model: 'man', x: 260, z: 148.4, kind: 'worker', female: false, seed: 0.21 }, // camera operator, behind the rig
      { model: 'woman', x: 257.2, z: 149.4, kind: 'business', female: true, seed: 0.47 }, // assistant
      { model: 'woman', x: 262.8, z: 149.4, kind: 'casual', female: true, seed: 0.73 }, // director
      { model: 'man', x: 260, z: 154.2, kind: 'casual', female: false, seed: 0.91 }, // runner, on the pavement edge
    ];
    for (const d of defs) {
      try {
        const m = new CharacterModel(MODELS[d.model]);
        m.applyLook(randomLook(d.kind, d.female, () => d.seed));
        m.object.position.set(d.x, 0, d.z);
        m.object.rotation.y = Math.PI / 2; // facing the street / camera
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.liveGroup.add(m.object);
        this.peds.push(m);
      } catch { /* ped optional */ }
    }
  }

  start() { if (!this.disposed && !this.live) this.begin(); }
  stop() { this.end(false); }
  cancel() { this.end(false); }

  private begin() {
    this.live = true;
    this.left = 60 + Math.floor(Math.random() * 31);
    this.pollT = 0;
    this.red = true; this.phaseLeft = 3; this.shownRed = true;
    if (this.tallyMat) this.tallyMat.color.setHex(RED);
    this.calls = 0; this.banked = false; this.penaltyT = 0;
    this.setLiveVisible(true);
    this.ring.setColor(RED);
    this.game.bus.emit('mission', { kind: 'start', id: 'strip-film-shoot-live', text: 'Film shoot on the pavement - call on the red tally lamp' });
    this.game.hud.toast('ACTION!', 'Call the take only while the tally lamp is red');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private end(done: boolean) {
    if (!this.live) return;
    this.live = false;
    this.setLiveVisible(false);
    this.red = false; this.shownRed = false;
    if (this.tallyMat) this.tallyMat.color.setHex(DARK);
    this.ring.setColor(ACCENT);
    this.nextIn = REPEAT_DELAY;
    this.setHud('');
    if (done) this.game.bus.emit('mission', { kind: 'pass', id: 'strip-film-shoot-live', text: 'Six red calls banked the shoot' });
    else this.game.bus.emit('mission', { kind: 'fail', id: 'strip-film-shoot-live', text: 'Shoot wrapped' });
  }

  private callTake() {
    if (!this.live || this.penaltyT > 0 || this.game.dead || this.game.player.vehicle) return;
    if (!this.red) {
      this.penaltyT = 10;
      this.game.hud.toast('DARK CALL!', 'The tally lamp was not red - 10 s lockout');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      return;
    }
    this.calls++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'red tally call on the Neon Strip film shoot' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    if (this.calls >= NEED && !this.banked) {
      this.banked = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'six red calls on the Neon Strip film shoot' });
      this.game.hud.toast('SHOOT BANKED!', `+${PAY.job} dollars - six red calls`);
      this.end(true);
      return;
    }
    this.game.hud.toast(`RED CALL ${this.calls}/${NEED}`, `+${PAY.petty} dollars - call again on the red`);
  }

  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 17 && h < 22;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) {
      const p = this.game.player.position, v = this.game.player.vehicle?.position;
      const nearRide = (p.x - CX) ** 2 + (p.z - CZ) ** 2 <= 60 * 60
        || (v !== undefined && (v.x - CX) ** 2 + (v.z - CZ) ** 2 <= 60 * 60);
      if (!nearRide) this.setGroupVisible(false);
      return;
    }
    const d = Math.min(dt, 0.05);
    this.setGroupVisible(true);
    this.setLiveVisible(this.live);
    if (!this.live) {
      if (!this.openHours()) { this.nextIn = 30; } // re-check the clock half a minute at a time
      else {
        this.nextIn -= d;
        if (this.nextIn <= 0 && !this.game.dead) this.begin();
      }
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        this.setHud(this.openHours() ? `NEXT SHOOT - ${Math.ceil(Math.max(0, this.nextIn))} s` : 'FILM SHOOT - opens 17:00 to 22:00');
      } else this.setHud('');
      return;
    }
    this.left -= d;
    if (this.left <= 0) { this.end(false); return; }
    this.penaltyT = Math.max(0, this.penaltyT - d);
    // Tally check at 10 Hz only while live.
    this.pollT += d;
    if (this.pollT >= 0.1) {
      this.pollT -= 0.1;
      this.phaseLeft -= 0.1;
      if (this.phaseLeft <= 0) {
        this.red = !this.red;
        this.phaseLeft = this.red ? 2.5 + Math.random() * 1.5 : 2 + Math.random() * 1.5;
      }
      if (this.red !== this.shownRed) {
        this.shownRed = this.red;
        if (this.tallyMat) this.tallyMat.color.setHex(this.red ? RED : DARK);
        this.ring.setColor(this.red ? RED : ACCENT);
      }
    }
    this.game.frameBlips.push(this.blip);
    this.camT += d;
    this.placeCam(CX + Math.sin(this.camT * 0.4) * 3.8);
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) {
      for (const m of this.peds) { try { m.update(d); } catch { /* clip loading */ } }
    }
    const p = this.game.player.position;
    if (this.penaltyT <= 0 && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 20.25) {
      (this.game as any).interact?.offer({
        id: 'strip-film-shoot-live-call', x: CX, y: 1, z: CZ, r: 4.5, priority: 8, hold: 1,
        label: this.red ? `CALL THE TAKE - tally red! +${PAY.petty} dollars (${this.calls}/${NEED})` : `Tally dark - wait for red (${this.calls}/${NEED})`,
        act: () => this.callTake(),
      });
    }
    this.setHud(this.penaltyT > 0
      ? `DARK CALL - lockout ${Math.ceil(this.penaltyT)} s, ${this.calls}/${NEED}`
      : `${this.red ? 'TALLY RED - CALL NOW' : 'TALLY DARK - WAIT'} - ${this.calls}/${NEED}, ${Math.ceil(this.left)} s`);
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.setLiveVisible(false);
    this.hud?.remove();
    this.ring.remove();
    this.camBatch?.dispose();
    this.camBatch = null;
    this.game.gfx.scene.remove(this.group, this.liveGroup);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    (this.tallyMat as THREE.Material | null)?.dispose();
    this.tallyMat = null;
    this.peds.length = 0;
    delete (this.game as any).stripFilmShootLive;
  }
}
