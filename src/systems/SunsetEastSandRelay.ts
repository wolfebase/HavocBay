/**
 * S4132 - Sunset east sand relay. The fun is: the lit buoy is the baton -
 * a runner only hands over while a buoy is lit, so you relay on the light
 * and not on a runner list. On the sand at 570, 540 (ground y 0), a relay
 * front and a buoy rail hold four buoys. One buoy lights at a time on a
 * slow cycle; a handover tapped while a buoy is lit is clean, a dark one
 * costs 10 s. Six clean handovers bank PAY.job. Auto-starts every 6 real
 * minutes while the game clock is 14:00-20:00, 60-90 s each.
 * Standing kit is merged into one vertex-colour mesh, one glow mesh and
 * one sign; only the four buoys move (one SharedInst batch).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 570, CZ = 540;
const GY = -0.2;            // beach ground
const NEAR = 300;
const BUOYS = [558, 566, 574, 582];
const NEED = 6;
const PENALTY = 10;
const LIT_FOR = 2.0;      // seconds a buoy stays lit
const GAP = 0.4;          // dark gap before the next buoy lights
const CYCLE = LIT_FOR + GAP;
const AUTO_EVERY = 360;   // real seconds between auto-starts
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry { return g.index ? g.toNonIndexed() : g; }
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0, rx = 0, rz = 0) {
  if (ry) g.rotateY(ry);
  if (rx) g.rotateX(rx);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z); p.push(tint(flat(g), hex));
}
function glowPart(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, x: number, y: number, z: number) {
  g.translate(x, y, z); p.push(g);
}

export class SunsetEastSandRelay implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private restRing: ReturnType<typeof inst.add> | null = null;
  private buoys: InstBatch | null = null;
  private lampMat: THREE.MeshStandardMaterial;
  private signMat: THREE.MeshBasicMaterial;
  private signTex: THREE.CanvasTexture;
  private runShown = false;
  private lastLit = -999;
  private lastLive = false;
  private pedShownX = [558, 566];
  private pedShownRot = [Math.PI, Math.PI];
  private pedRunning = [false, false];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private handovers = 0;
  private timeLeft = 0;
  private dur = 75;
  private elapsed = 0;
  private lightAcc = 0;
  private lit = -1;          // lit buoy index, -1 = all dark
  private litWindow = -1;   // cycle id of the current lit window
  private lastLitWindow = -1;
  private nextAuto = 0;
  private wins = 0;
  private peds: CharacterModel[] = [];
  private pedX = [558, 566];
  private pedTarget = [558, 566];
  private blip: Blip = { x: CX, z: CZ, color: '#ff7a59', size: 9, job: true };

  constructor(private game: Game) {
    (game as any).sunsetEastSandRelay = this;
    this.group.name = 'sunset-east-sand-relay';
    this.runGroup.name = 'sunset-east-sand-relay-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.lampMat = mats.unique({ color: 0x331111, emissive: 0x35e0ff, emissiveIntensity: 0.2, roughness: 0.35 });
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 128;
    const ctx = cv.getContext('2d')!;
    ctx.fillStyle = '#20100a'; ctx.fillRect(0, 0, 512, 128);
    ctx.strokeStyle = '#ff7a59'; ctx.lineWidth = 10; ctx.strokeRect(6, 6, 500, 116);
    ctx.fillStyle = '#ffb03a'; ctx.font = '700 72px Rajdhani, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('RELAY', 256, 68);
    this.signTex = new THREE.CanvasTexture(cv);
    this.signTex.colorSpace = THREE.SRGBColorSpace; this.signTex.anisotropy = 4;
    this.signMat = mats.uniqueBasic({ map: this.signTex });
    this.build();
    this.buildBuoys();
    this.buildPeds();
    this.nextAuto = this.game.time + AUTO_EVERY;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud optional */ }
    this.setLit(-1, false);
  }

  private build() {
    // One standing mesh for everything that does not move: relay front, buoy
    // rail, stall, lamp, floodlight, umbrella, chairs, flags and cones -
    // all vertex colours, one shared material.
    const p: THREE.BufferGeometry[] = [];
    part(p, new THREE.BoxGeometry(18, 0.5, 4), 0xff7a59, CX, GY + 0.25, CZ - 7);            // front slab
    part(p, new THREE.BoxGeometry(18, 0.3, 0.5), 0x35e0ff, CX, GY + 0.55, CZ - 9);         // turquoise trims
    part(p, new THREE.BoxGeometry(18, 0.3, 0.5), 0x35e0ff, CX, GY + 0.55, CZ - 5);
    part(p, new THREE.BoxGeometry(18, 0.4, 3.4), 0xff9a7a, CX, GY + 3.6, CZ - 7);           // roof beam
    for (const dx of [-8.5, -4, 4, 8.5]) part(p, new THREE.BoxGeometry(0.45, 3.4, 0.45), 0xd8563f, CX + dx, GY + 1.7, CZ - 7);
    part(p, new THREE.CylinderGeometry(0.14, 0.14, 1.5, 8), 0x8a5a3a, CX, GY + 0.75, CZ - 8.5); // lamp post
    part(p, new THREE.CylinderGeometry(0.1, 0.1, 1.3, 8), 0x8a5a3a, CX - 13.5, GY + 0.65, CZ); // rail posts
    part(p, new THREE.CylinderGeometry(0.1, 0.1, 1.3, 8), 0x8a5a3a, CX + 13.5, GY + 0.65, CZ);
    part(p, new THREE.CylinderGeometry(0.1, 0.1, 1.3, 8), 0x8a5a3a, CX, GY + 0.65, CZ);
    part(p, new THREE.BoxGeometry(29, 0.18, 0.18), 0x35e0ff, CX, GY + 1.32, CZ);            // buoy rail
    // Sign posts (board itself is the one sign-material mesh below).
    part(p, new THREE.BoxGeometry(0.18, 4.4, 0.18), 0x3a2a1c, CX - 3, GY + 2.2, CZ - 9.6);
    part(p, new THREE.BoxGeometry(0.18, 4.4, 0.18), 0x3a2a1c, CX + 3, GY + 2.2, CZ - 9.6);
    // Stall behind the front: counter, posts, canopy, crates, barrels.
    const SX = CX - 11, SZ = CZ - 11;
    part(p, new THREE.BoxGeometry(3.4, 1, 1.3), 0x8a5a3a, SX, GY + 0.5, SZ);
    part(p, new THREE.BoxGeometry(3.4, 0.6, 0.1), 0xff7a59, SX, GY + 0.3, SZ + 0.7);
    part(p, new THREE.BoxGeometry(3.4, 0.12, 1.3), 0x6b4426, SX, GY + 1.06, SZ);
    for (const ox of [-1.6, 1.6]) for (const oz of [-0.9, 0.9])
      part(p, new THREE.BoxGeometry(0.12, 2.6, 0.12), 0x6b4426, SX + ox, GY + 1.3, SZ + oz);
    part(p, new THREE.BoxGeometry(4.2, 0.15, 2.4), 0xff7a59, SX, GY + 2.65, SZ);
    part(p, new THREE.BoxGeometry(4.2, 0.08, 2.4), 0xd8563f, SX, GY + 2.54, SZ);
    part(p, new THREE.BoxGeometry(0.75, 0.75, 0.75), 0xa8763e, SX - 2.2, GY + 0.38, SZ + 0.5, 0.3);
    part(p, new THREE.BoxGeometry(0.75, 0.75, 0.75), 0x8a5a3a, SX - 2.2, GY + 1.13, SZ + 0.5, -0.15);
    part(p, new THREE.BoxGeometry(0.75, 0.75, 0.75), 0x7a9a5a, SX + 2.2, GY + 0.38, SZ + 0.4, 0.2);
    part(p, new THREE.CylinderGeometry(0.35, 0.35, 0.9, 10), 0x2f8f7a, SX + 2.7, GY + 0.45, SZ - 0.9);
    part(p, new THREE.CylinderGeometry(0.35, 0.35, 0.9, 10), 0x35506a, SX + 3.3, GY + 0.45, SZ - 0.9);
    // Lamp on the sand.
    part(p, new THREE.BoxGeometry(0.4, 0.2, 0.4), 0x3a3d42, CX - 11, GY + 0.1, CZ - 6);
    part(p, new THREE.CylinderGeometry(0.09, 0.09, 3.6, 8), 0x3a3d42, CX - 11, GY + 1.8, CZ - 6);
    part(p, new THREE.BoxGeometry(0.9, 0.08, 0.08), 0x3a3d42, CX - 10.65, GY + 3.55, CZ - 6);
    // Floodlight.
    part(p, new THREE.CylinderGeometry(0.11, 0.11, 4.2, 8), 0x2e3136, CX + 11, GY + 2.1, CZ - 6);
    part(p, new THREE.BoxGeometry(0.9, 0.5, 0.25), 0x2e3136, CX + 11, GY + 4.3, CZ - 5.9, 0, -0.4);
    part(p, new THREE.BoxGeometry(0.5, 0.28, 0.18), 0x35e0ff, CX + 10.3, GY + 4.15, CZ - 6.2, 0, -0.4);
    // Beach umbrella and two chairs.
    part(p, new THREE.CylinderGeometry(0.06, 0.06, 2.6, 8), 0x8a5a3a, CX + 9, GY + 1.3, CZ + 5);
    part(p, new THREE.ConeGeometry(1.6, 0.7, 10), 0xff7a59, CX + 9, GY + 2.75, CZ + 5);
    part(p, new THREE.ConeGeometry(0.7, 0.4, 10), 0x35e0ff, CX + 9, GY + 3.05, CZ + 5);
    for (const ox of [-3.4, -1.4]) {
      part(p, new THREE.BoxGeometry(0.6, 0.08, 0.55), 0x35e0ff, CX + ox, GY + 0.35, CZ + 5.6);
      part(p, new THREE.BoxGeometry(0.6, 0.55, 0.08), 0x35e0ff, CX + ox, GY + 0.6, CZ + 5.32, 0, -0.5);
      part(p, new THREE.BoxGeometry(0.08, 0.35, 0.08), 0x6b4426, CX + ox - 0.25, GY + 0.18, CZ + 5.6);
      part(p, new THREE.BoxGeometry(0.08, 0.35, 0.08), 0x6b4426, CX + ox + 0.25, GY + 0.18, CZ + 5.6);
    }
    // Flag at each buoy, cone markers in front of the slab.
    for (let i = 0; i < 4; i++) {
      part(p, new THREE.CylinderGeometry(0.05, 0.05, 1.2, 8), 0x8a5a3a, BUOYS[i], GY + 0.6, CZ + 2.5);
      part(p, new THREE.BoxGeometry(0.5, 0.3, 0.04), 0xff7a59, BUOYS[i] + 0.25, GY + 1.05, CZ + 2.5);
      part(p, new THREE.CylinderGeometry(0.22, 0.22, 0.08, 10), 0x3a3d42, BUOYS[i], GY + 0.04, CZ + 2.5);
    }
    for (let i = 0; i < 3; i++)
      part(p, new THREE.ConeGeometry(0.3, 0.6, 8), i % 2 ? 0x35e0ff : 0xff7a59, CX - 12 + i * 12, GY + 0.3, CZ + 3);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Glow: lamp head, roof orbs and floodlight eye on one mesh, one material.
    const glow: THREE.BufferGeometry[] = [];
    glowPart(glow, new THREE.SphereGeometry(0.34, 12, 10), CX, GY + 1.55, CZ - 8.5);
    glowPart(glow, new THREE.SphereGeometry(0.22, 10, 8), CX - 8.5, GY + 3.95, CZ - 7);
    glowPart(glow, new THREE.SphereGeometry(0.22, 10, 8), CX + 8.5, GY + 3.95, CZ - 7);
    glowPart(glow, new THREE.SphereGeometry(0.16, 10, 8), CX - 10.2, GY + 3.52, CZ - 6);
    glowPart(glow, new THREE.SphereGeometry(0.18, 10, 8), CX + 11, GY + 4.38, CZ - 5.8);
    const gGeo = mergeGeometries(glow, false);
    glow.forEach((g) => g.dispose());
    if (gGeo) {
      const glowMesh = new THREE.Mesh(gGeo, this.lampMat);
      glowMesh.castShadow = false;
      glowMesh.matrixAutoUpdate = false; glowMesh.updateMatrix();
      this.group.add(glowMesh);
    }
    // Sign board: the third material, a textured RELAY board.
    const sign = new THREE.Mesh(new THREE.BoxGeometry(6.4, 1.3, 0.16), this.signMat);
    sign.position.set(CX, GY + 4.9, CZ - 9.6);
    sign.castShadow = false;
    this.group.add(sign);
    this.restRing = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ, scale: 1.5, color: 0x35e0ff, owner: this.group });
  }

  private buildBuoys() {
    this.buoys = inst.batch('sphere', 4, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(0.48, 0.48, 0.48), color: 0xff7a59 });
    this.buoys.visible = false;
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(BUOYS[i], GY + 1.5, CZ);
      this.buoys.setMatrixAt(i, _m);
      this.buoys.setColorAt(i, _c.setHex(0xff7a59));
    }
  }

  private buildPeds() {
    const defs = [MODELS.man, MODELS.woman];
    for (let i = 0; i < 2; i++) {
      const m = new CharacterModel(defs[i]);
      m.applyLook(randomLook('beach', i === 1, () => 0.2 + i * 0.13));
      m.object.position.set(this.pedX[i], GY, CZ + 2);
      m.object.rotation.y = Math.PI;
      this.pedShownX[i] = this.pedX[i]; this.pedShownRot[i] = Math.PI;
      m.whenReady.then(() => { if (!this.disposed) { try { m.play('idle', 0); } catch { /* clip optional */ } } }).catch(() => {});
      this.runGroup.add(m.object);
      this.peds.push(m);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }
  private setRunVisible(v: boolean) {
    if (this.runShown === v) return;
    this.runShown = v;
    this.runGroup.visible = v;
    if (this.buoys) this.buoys.visible = v;
  }
  /** Hide only when nobody who matters is within 60 m: camera, player, ride. */
  private nearSixty(): boolean {
    const pts = [this.game.player?.position, this.game.player?.vehicle?.position];
    for (const p of pts) if (p && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 60 * 60) return true;
    return false;
  }
  private toast(big: string, small = '') { try { this.game.hud?.toast(big, small, 3); } catch { /* hud optional */ } }
  private snd(file: string, vol = 0.6) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: vol, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* audio optional */ }
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.setRunVisible(true);
    this.dur = 60 + Math.random() * 30;
    this.timeLeft = this.dur;
    this.elapsed = 0;
    this.handovers = 0;
    this.lit = -1; this.litWindow = -1; this.lastLitWindow = -1; this.lightAcc = 0;
    this.pedX = [BUOYS[0], BUOYS[1]]; this.pedTarget = [BUOYS[0], BUOYS[1]];
    this.pedShownX = [BUOYS[0], BUOYS[1]]; this.pedRunning = [false, false];
    for (let i = 0; i < 2; i++) { const m = this.peds[i]; if (m) m.object.position.set(this.pedX[i], GY, CZ + 2); }
    this.setLit(-1, false);
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-east-sand-relay', text: 'Hand over only while a buoy is lit' });
    this.toast('SAND RELAY', `Hand over on the light - 6 clean pay ${PAY.job} dollars`);
    this.snd('click_001.ogg', 0.5);
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.setRunVisible(false);
    this.setLit(-1, false);
    this.setHud('');
  }

  private handOver() {
    if (!this.active) return;
    if (this.lit >= 0 && this.litWindow !== this.lastLitWindow) {
      this.lastLitWindow = this.litWindow;
      this.handovers++;
      // The baton passes: runner 0 takes the next buoy, runner 1 follows.
      const next = BUOYS[(this.lit + 1) % 4];
      this.pedTarget[0] = next;
      this.pedTarget[1] = BUOYS[this.lit];
      this.toast(`CLEAN HANDOVER ${this.handovers}/${NEED}`, 'The baton moves on the light');
      this.snd('confirmation_001.ogg', 0.6);
      if (this.handovers >= NEED) {
        this.active = false;
        this.setRunVisible(false);
        this.setLit(-1, false);
        this.wins++;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'sunset sand relay' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-east-sand-relay' });
        this.toast('RELAY BANKED', `+${PAY.job} dollars`);
        this.setHud('');
      }
    } else {
      this.timeLeft -= PENALTY;
      this.toast('DARK HANDOVER', `-${PENALTY}s - wait for a buoy to light`);
      this.snd('error_004.ogg', 0.6);
    }
  }

  /** 10 Hz light check, only while live: which buoy is lit, if any. */
  private checkLight(d: number) {
    this.lightAcc += d;
    if (this.lightAcc < 0.1) return;
    this.lightAcc = 0;
    const slot = Math.floor(this.elapsed / CYCLE);
    const phase = this.elapsed - slot * CYCLE;
    const lit = phase < LIT_FOR ? slot % 4 : -1;
    if (lit !== this.lit || (lit >= 0 && slot !== this.litWindow)) {
      this.lit = lit;
      if (lit >= 0) this.litWindow = slot;
      this.setLit(lit, true);
    }
  }

  private setLit(lit: number, live: boolean) {
    if (lit === this.lastLit && live === this.lastLive) return;
    this.lastLit = lit; this.lastLive = live;
    this.lampMat.emissiveIntensity = lit >= 0 ? 2.4 : 0.2;
    if (!this.buoys) return;
    for (let i = 0; i < 4; i++) {
      this.buoys.setColorAt(i, _c.setHex(live && i === lit ? 0x35e0ff : 0xff7a59));
    }
  }

  update(dt: number) {
    const cam = this.game.gfx?.camera?.position;
    if (!cam) return;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { if (this.group.visible && !this.nearSixty()) this.group.visible = false; return; }
    if (!this.group.visible) this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.game.frameBlips.push(this.blip);
    const p = this.game.player?.position;
    const atFront = !!p && !this.game.player?.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 81;
    // Auto-start every 6 real minutes, only in the 14:00-20:00 window.
    if (!this.active && this.game.time >= this.nextAuto) {
      const h = this.game.gfx.timeOfDay;
      if (h >= 14 && h < 20) { this.nextAuto = this.game.time + AUTO_EVERY; this.start(); }
      else this.nextAuto = Math.min(this.nextAuto + 30, this.game.time + 30);
    }
    if (!this.active) {
      this.setHud(atFront ? `SAND RELAY - 6 handovers on the light pay ${PAY.job}` : '');
      if (atFront) {
        (this.game as any).interact?.offer({
          id: 'sunset-east-sand-relay-join', x: CX, y: 1, z: CZ, r: 8, priority: 4,
          label: `Join Sand Relay - 6 clean handovers pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.elapsed += d;
    this.timeLeft -= d;
    if (this.timeLeft <= 0) {
      this.timeLeft = 0;
      this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-east-sand-relay' });
      this.toast('TIME UP', `You made ${this.handovers}/${NEED} clean handovers`);
      this.stop();
      return;
    }
    this.checkLight(d);
    // Runners shuffle along the sand between buoys (never off the sand, never on a lane).
    // Position, rotation and locomote writes only when they change.
    for (let i = 0; i < 2; i++) {
      const m = this.peds[i]; if (!m) continue;
      const diff = this.pedTarget[i] - this.pedX[i];
      const moving = Math.abs(diff) > 0.05;
      if (moving) {
        const step = Math.sign(diff) * Math.min(Math.abs(diff), 3.2 * d);
        this.pedX[i] += step;
        const rot = step > 0 ? Math.PI / 2 : -Math.PI / 2;
        if (this.pedShownX[i] !== this.pedX[i] || this.pedShownRot[i] !== rot) {
          m.object.position.set(this.pedX[i], GY, CZ + 2);
          m.object.rotation.y = rot;
          this.pedShownX[i] = this.pedX[i]; this.pedShownRot[i] = rot;
        }
        if (!this.pedRunning[i]) { this.pedRunning[i] = true; m.locomote(3.2); }
      } else if (this.pedRunning[i]) {
        this.pedRunning[i] = false; m.locomote(0);
      }
      if (dx * dx + dz * dz < 120 * 120) m.update(d);
    }
    this.setHud(`SAND RELAY ${this.handovers}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${this.lit >= 0 ? 'BUOY LIT - HAND OVER!' : 'wait for the light'}`);
    if (atFront) {
      (this.game as any).interact?.offer({
        id: 'sunset-east-sand-relay-handover', x: CX, y: 1, z: CZ, r: 8, priority: 4,
        label: this.lit >= 0 ? 'HAND OVER - the buoy is lit!' : 'Hand over (dark -10s, wait for the light)',
        act: () => this.handOver(),
      });
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      lit: this.lit, handovers: this.handovers, timeLeft: Math.ceil(this.timeLeft),
      dur: Math.round(this.dur), wins: this.wins, peds: this.peds.length,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.runGroup.visible = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.buoys?.dispose(); this.buoys = null;
    this.restRing?.remove(); this.restRing = null;
    this.lampMat.dispose();
    this.signMat.dispose(); this.signTex.dispose();
    this.peds.length = 0;
    this.hud?.remove();
    delete (this.game as any).sunsetEastSandRelay;
  }
}
