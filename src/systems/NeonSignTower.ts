import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 70;
const CZ = -228;
const ROAD = 82; // street centre line the Strip runs down
const NEAR = 300;
const CLIMB_S = 180;
const LAMPS = 8;
const SPACING = 12;
const COLORS = [0xff2d78, 0xff8a1e, 0xffd23f, 0x3cdc5a, 0x35e0ff, 0xb46bff, 0xff3d3d, 0xffffff];

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _e = new THREE.Euler();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _one = new THREE.Vector3(1, 1, 1);

function lampZ(i: number): number { return CZ + (i + 1) * SPACING; }

export class NeonSignTower implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private ring;
  private relays: InstBatch;
  private standingMat = mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.55 });
  private glowMat = mats.uniqueBasic({ vertexColors: true, color: 0xffffff });
  private signMat = mats.unique({ color: 0x11131a, emissive: 0xff2d78, emissiveIntensity: 0.9, roughness: 0.5 });
  private textMat: THREE.MeshStandardMaterial | null = null;
  private textTex: THREE.CanvasTexture | null = null;
  private lastVisible: boolean | null = null;
  private lastGlow = -1;
  private lastSign = -1;
  private lastRingColor = -1;
  private lastRelayColors = new Array<number>(LAMPS).fill(0x223344);
  private lastPedX = NaN;
  private lastPedZ = NaN;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff2d78', size: 8, job: true };
  private blipLamp: Blip = { x: CX, z: lampZ(0), color: '#ffd23f', size: 8, job: true };
  private state: 'idle' | 'climb' | 'done' = 'idle';
  private lit: boolean[] = new Array(LAMPS).fill(false);
  private litCount = 0;
  private timeLeft = CLIMB_S;
  private checkAcc = 0;
  private shownNext = -1;
  private disposed = false;
  private ped: CharacterModel | null = null;
  private pedX = CX - 2;
  private pedZ = CZ + 3;
  private pedTargetX = CX - 2;
  private pedTargetZ = CZ + 3;
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).neonSignTower = this;
    this.group.name = 'neon-sign-tower';
    this.game.gfx.scene.add(this.group);
    this.buildTower();
    this.relays = inst.batch('box', LAMPS, { owner: this.group, base: new THREE.Matrix4().makeScale(1.7, 3, 0.3), color: 0x223344 });
    for (let i = 0; i < LAMPS; i++) {
      _m.makeTranslation(CX, 1.5, lampZ(i));
      this.relays.setMatrixAt(i, _m);
      this.relays.setColorAt(i, _c.setHex(0x223344));
    }
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: 0xff2d78, owner: this.group });
    this.ped = new CharacterModel(MODELS.man);
    this.ped.applyLook(randomLook('worker', false, () => 0.42));
    this.ped.object.position.set(this.pedX, 0, this.pedZ);
    this.ped.object.rotation.y = Math.PI / 2;
    this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
    this.group.add(this.ped.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private part(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, color: number, ry = 0) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    g.deleteAttribute('uv'); // PropKit parts carry no uv: one attribute set, one merged mesh
    if (ry) g.rotateY(ry);
    g.translate(x, y, z);
    const n = g.attributes.position.count;
    const arr = new Float32Array(n * 3);
    _c.setHex(color);
    for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    parts.push(g);
  }

  private plain(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    g.translate(x, y, z);
    parts.push(g);
  }

  private glowCell(parts: THREE.BufferGeometry[], x: number, y: number, z: number, color: number, r = 0.13) {
    const g = new THREE.SphereGeometry(r, 8, 6).toNonIndexed();
    g.deleteAttribute('uv');
    g.translate(x, y, z);
    const n = g.attributes.position.count;
    const arr = new Float32Array(n * 3);
    _c.setHex(color);
    for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    parts.push(g);
  }

  private setGlow(v: number) {
    const q = Math.round(v * 20) / 20;
    if (q === this.lastGlow) return;
    this.lastGlow = q;
    this.glowMat.color.setScalar(q);
  }

  private setSign(v: number) {
    const q = Math.round(v * 20) / 20;
    if (q === this.lastSign) return;
    this.lastSign = q;
    this.signMat.emissiveIntensity = q;
  }

  private setRingColor(hex: number) {
    if (hex === this.lastRingColor) return;
    this.lastRingColor = hex;
    this.ring.setColor(hex);
  }

  /** Clone a cached PropKit part, move it to its spot, and queue it for the standing / glow merge. The shared cache is never touched. */
  private addPropPart(src: THREE.BufferGeometry | null, target: THREE.BufferGeometry[], m: THREE.Matrix4) {
    if (!src) return;
    const g = src.clone();
    g.deleteAttribute('uv');
    g.applyMatrix4(m);
    target.push(g);
  }

  /** Fold one PropKit prop into the tower merges (lit + metal -> standing, glow -> glow) and its text panel into the text mesh. */
  private addProp(standing: THREE.BufferGeometry[], glow: THREE.BufferGeometry[], textParts: THREE.BufferGeometry[], kind: 'neon' | 'lamp' | 'floodlight', color: number, x: number, y: number, z: number, rotY = 0) {
    const b = props.geometry(kind, color);
    const m = _m.compose(_v.set(x, y, z), _q.setFromEuler(_e.set(0, rotY, 0)), _one);
    this.addPropPart(b.lit, standing, m);
    this.addPropPart(b.metal, standing, m);
    this.addPropPart(b.glow, glow, m);
    for (const p of b.panels) {
      const pg = new THREE.PlaneGeometry(p.w, p.h);
      pg.applyMatrix4(new THREE.Matrix4().compose(_v.set(p.x, p.y, p.z), _q.setFromEuler(_e.set(0, p.ry, 0)), _one));
      pg.applyMatrix4(m);
      textParts.push(pg);
    }
  }

  private buildTextMat() {
    const cv = document.createElement('canvas');
    cv.width = 512; cv.height = 128;
    const c = cv.getContext('2d')!;
    c.fillStyle = '#0a0b10'; c.fillRect(0, 0, 512, 128);
    c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = '700 84px "Bebas Neue", Rajdhani, Arial, sans-serif';
    c.lineJoin = 'round'; c.shadowColor = '#ff2d78'; c.shadowBlur = 18;
    c.strokeStyle = '#ff2d78'; c.lineWidth = 9; c.strokeText('TOWER', 256, 68);
    c.shadowBlur = 0; c.strokeStyle = '#ffeef6'; c.lineWidth = 2; c.strokeText('TOWER', 256, 68);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    this.textTex = tex;
    this.textMat = mats.unique({ map: tex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.6 });
    (this.textMat as any).emissiveMap = tex; this.textMat.needsUpdate = true;
  }

  private buildTower() {
    const parts: THREE.BufferGeometry[] = [];
    // lattice pole, 12 m: four legs, cross braces, two sign arms and a crown frame
    for (const sx of [-0.55, 0.55]) for (const sz of [-0.55, 0.55])
      this.part(parts, 0.22, 12, 0.22, CX + sx, 6, CZ + sz, 0x3a3f47);
    for (let y = 1.5; y < 12; y += 2.2) {
      this.part(parts, 1.35, 0.16, 0.16, CX, y, CZ - 0.55, 0x565e6b);
      this.part(parts, 1.35, 0.16, 0.16, CX, y, CZ + 0.55, 0x565e6b);
      this.part(parts, 0.16, 0.16, 1.35, CX - 0.55, y, CZ, 0x565e6b);
      this.part(parts, 0.16, 0.16, 1.35, CX + 0.55, y, CZ, 0x565e6b);
    }
    this.part(parts, 0.4, 12.4, 0.4, CX, 6.2, CZ, 0x6b7686); // spine
    this.part(parts, 4.6, 0.28, 0.28, CX + 2.1, 10.6, CZ, 0xff2d78); // arm toward the street
    this.part(parts, 4.6, 0.28, 0.28, CX + 2.1, 9.4, CZ, 0x35e0ff);
    this.part(parts, 2.4, 0.3, 0.3, CX, 12.15, CZ, 0xffd23f); // crown
    this.part(parts, 0.5, 0.5, 0.5, CX, 12.55, CZ, 0xffd23f);
    this.part(parts, 2.6, 0.35, 2.6, CX, 0.18, CZ, 0x2a2e36); // foot pad on the pavement
    // pavement props folded into the same meshes: neon sign, street lamp, floodlight (no extra meshes or materials)
    const glowParts: THREE.BufferGeometry[] = [];
    const textParts: THREE.BufferGeometry[] = [];
    this.addProp(parts, glowParts, textParts, 'neon', 0xff2d78, CX, 11.2, CZ, Math.PI / 2);
    this.addProp(parts, glowParts, textParts, 'lamp', 0x24332f, CX + 2, 0, CZ + 8);
    this.addProp(parts, glowParts, textParts, 'floodlight', 0xf0b01c, CX - 2, 0, CZ - 8, Math.PI / 2);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, this.standingMat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // glow cells: one merged mesh, one pulsing material - spine, crown, sign frames and arm tips
    let gi = 0;
    for (let y = 1.5; y < 12; y += 2.2) this.glowCell(glowParts, CX + 0.35, y, CZ, COLORS[(gi++) % COLORS.length]);
    for (let i = -2; i <= 2; i++) this.glowCell(glowParts, CX + i * 0.55, 12.35, CZ, 0xffd23f);
    this.glowCell(glowParts, CX, 12.72, CZ, 0xffffff, 0.18);
    this.glowCell(glowParts, CX + 4.4, 10.6, CZ, 0xff2d78);
    this.glowCell(glowParts, CX + 4.4, 9.4, CZ, 0x35e0ff);
    for (const zOff of [-0.75, 0, 0.75]) {
      this.glowCell(glowParts, CX + 4.42, 10.75, CZ + zOff, 0xff2d78);
      this.glowCell(glowParts, CX + 4.42, 9.25, CZ + zOff, 0xff2d78);
      this.glowCell(glowParts, CX - 1.82, 10.75, CZ + zOff, 0xff2d78);
      this.glowCell(glowParts, CX - 1.82, 9.25, CZ + zOff, 0xff2d78);
    }
    const glowGeo = mergeGeometries(glowParts, false);
    glowParts.forEach((g) => g.dispose());
    if (glowGeo) {
      this.myGeos.push(glowGeo);
      const glowMesh = new THREE.Mesh(glowGeo, this.glowMat);
      glowMesh.castShadow = false; glowMesh.receiveShadow = false;
      glowMesh.matrixAutoUpdate = false; glowMesh.updateMatrix();
      this.group.add(glowMesh);
    }
    // sign boards and faces: one merged mesh, one emissive material
    const signParts: THREE.BufferGeometry[] = [];
    this.plain(signParts, 2.2, 1.4, 0.22, CX + 4.2, 10, CZ); // street-side board
    this.plain(signParts, 2.2, 1.4, 0.22, CX - 1.6, 10, CZ); // west board
    this.plain(signParts, 2.0, 1.2, 0.05, CX + 4.34, 10, CZ); // street face
    this.plain(signParts, 2.0, 1.2, 0.05, CX - 1.72, 10, CZ); // west face
    this.plain(signParts, 2.2, 0.12, 0.26, CX + 4.2, 10.76, CZ);
    this.plain(signParts, 2.2, 0.12, 0.26, CX + 4.2, 9.24, CZ);
    this.plain(signParts, 2.2, 0.12, 0.26, CX - 1.6, 10.76, CZ);
    this.plain(signParts, 2.2, 0.12, 0.26, CX - 1.6, 9.24, CZ);
    const signGeo = mergeGeometries(signParts, false);
    signParts.forEach((g) => g.dispose());
    if (signGeo) {
      this.myGeos.push(signGeo);
      const signMesh = new THREE.Mesh(signGeo, this.signMat);
      signMesh.castShadow = false; signMesh.receiveShadow = true;
      signMesh.matrixAutoUpdate = false; signMesh.updateMatrix();
      this.group.add(signMesh);
    }
    // neon 'TOWER' face from the folded neon prop: one plane, one spare material
    if (textParts.length) {
      this.buildTextMat();
      const textGeo = mergeGeometries(textParts, false);
      textParts.forEach((g) => g.dispose());
      if (textGeo && this.textMat) {
        this.myGeos.push(textGeo);
        const textMesh = new THREE.Mesh(textGeo, this.textMat);
        textMesh.castShadow = false; textMesh.receiveShadow = false;
        textMesh.matrixAutoUpdate = false; textMesh.updateMatrix();
        this.group.add(textMesh);
      }
    }
  }

  busy(): boolean { return this.state === 'climb'; }

  start() {
    if (this.state === 'climb') return;
    if (!charge(this.game, PAY.petty, 'strip sign tower climb')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to climb`);
      return;
    }
    this.state = 'climb';
    this.lit.fill(false);
    this.litCount = 0;
    this.timeLeft = CLIMB_S;
    this.checkAcc = 0;
    this.refreshRelays();
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-sign-tower', text: 'Light the Strip, lamp by lamp' });
    this.game.hud.toast('THE STRIP', 'Light lamp 1 - the next sign answers');
    this.playSound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  stop(pay = false) {
    if (this.state !== 'climb') return;
    this.state = 'idle';
    this.setHud('');
    if (pay) this.game.hud.toast('CLIMB BANKED', `${this.litCount} lamps lit`);
    this.game.bus.emit('mission', { kind: 'abandon', id: 'neon-sign-tower' });
  }

  private lightLamp(i: number) {
    if (this.state !== 'climb') return;
    if (i !== this.litCount) {
      this.game.hud.toast('DARK RELAY', 'Light the relay above first');
      this.playSound('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.4);
      return;
    }
    this.lit[i] = true;
    this.litCount++;
    const double = i >= 6;
    const pay = double ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `strip relay ${i + 1}` });
    if (double) {
      this.game.wanted.addHeat(30);
      this.game.hud.toast(`RELAY ${i + 1} DOUBLE`, `+${pay} dollars - heat is climbing`);
    } else {
      this.game.hud.toast(`RELAY ${i + 1} LIT`, `+${pay} dollars - street answers`);
    }
    this.playSound('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', 0.5);
    this.refreshRelays();
    this.pedTargetX = CX - 2; this.pedTargetZ = lampZ(Math.min(i + 1, LAMPS - 1)) + 3;
    if (this.litCount >= LAMPS) {
      this.state = 'done';
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'whole strip lit' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'neon-sign-tower' });
      this.game.hud.toast('THE WHOLE STRIP', `+${PAY.gig} dollars`);
      this.setHud('');
    }
  }

  private refreshRelays() {
    for (let i = 0; i < LAMPS; i++) {
      const want = this.lit[i] ? COLORS[i] : this.state === 'climb' && i === this.litCount ? 0xffd23f : 0x223344;
      if (want === this.lastRelayColors[i]) continue;
      this.lastRelayColors[i] = want;
      this.relays.setColorAt(i, _c.setHex(want));
    }
    const next = this.state === 'climb' ? this.litCount : -1;
    if (next !== this.shownNext) this.shownNext = next;
  }

  private playSound(path: string, volume: number) {
    (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, 2, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (this.disposed || dx * dx + dz * dz > NEAR * NEAR) {
      // far: no work at all - unless the player ride is within 60 m, which must never be hidden
      if (!this.disposed) {
        const p = this.game.player.position;
        const fly = (this.game as any).flying?.position as { x: number; z: number } | undefined;
        const nearRide = Math.min((p.x - CX) ** 2 + (p.z - CZ) ** 2, fly ? (fly.x - CX) ** 2 + (fly.z - CZ) ** 2 : Infinity);
        if (nearRide > 60 * 60) { if (this.lastVisible !== false) { this.group.visible = false; this.lastVisible = false; } return; }
      } else return;
    }
    const p = this.game.player.position;
    if (this.lastVisible !== true) { this.group.visible = true; this.lastVisible = true; }
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    // offers: every frame while near, so phones get a tap button too
    if (onFoot) {
      if (this.state === 'idle' && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: 'neon-sign-tower-start', x: CX, y: 1, z: CZ, r: 4, priority: 3,
          label: `Climb the Strip - ${PAY.petty} dollars, 3 minutes`,
          act: () => this.start(),
        });
      }
      if (this.state === 'climb') {
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 16) {
          (this.game as any).interact?.offer({
            id: 'neon-sign-tower-quit', x: CX, y: 1, z: CZ, r: 4, priority: 2,
            label: 'Bank the climb', hold: 1, act: () => this.stop(true),
          });
        }
        for (let i = 0; i < LAMPS; i++) {
          if ((p.x - CX) ** 2 + (p.z - lampZ(i)) ** 2 < 12.25) {
            const next = i === this.litCount;
            (this.game as any).interact?.offer({
              id: `neon-sign-tower-lamp-${i}`, x: CX, y: 1.5, z: lampZ(i), r: 3.5, priority: 4,
              hold: next ? 1 : 10,
              label: next ? `Light relay ${i + 1} - +${i >= 6 ? PAY.petty * 2 : PAY.petty} dollars` : `Relay ${i + 1} dark - hold 10s, no pay`,
              act: () => this.lightLamp(i),
            });
          }
        }
      }
    }
    if (this.state === 'climb') {
      this.timeLeft -= dt;
      this.checkAcc += dt;
      if (this.checkAcc >= 0.1) { // lamp / timer check at 10 Hz only while live
        this.checkAcc = 0;
        if (this.timeLeft <= 0) {
          this.state = 'idle';
          this.setHud('');
          this.game.bus.emit('mission', { kind: 'fail', id: 'neon-sign-tower' });
          this.game.hud.toast('TIME UP', `${this.litCount} lamps lit - start again`);
          this.refreshRelays();
        } else {
          this.refreshRelays();
          this.setHud(`STRIP ${this.litCount}/8 - ${Math.ceil(this.timeLeft)}s left - light relay ${Math.min(this.litCount + 1, 8)}`);
          if (this.litCount < LAMPS) { this.blipLamp.x = CX; this.blipLamp.z = lampZ(this.litCount); this.game.frameBlips.push(this.blipLamp); }
        }
      }
      this.game.frameBlips.push(this.blip);
      // climber walks toward the next relay (pavement side, lanes stay free)
      if (this.ped) {
        const ddx = this.pedTargetX - this.pedX, ddz = this.pedTargetZ - this.pedZ;
        const dist = Math.hypot(ddx, ddz);
        if (dist > 0.2) {
          const step = Math.min(dist, 2.2 * dt);
          this.pedX += (ddx / dist) * step; this.pedZ += (ddz / dist) * step;
          if (this.pedX !== this.lastPedX || this.pedZ !== this.lastPedZ) {
            this.ped.object.position.set(this.pedX, 0, this.pedZ);
            this.lastPedX = this.pedX; this.lastPedZ = this.pedZ;
          }
          this.ped.object.rotation.y = Math.atan2(ddx, ddz);
          this.ped.locomote(2.2);
        } else this.ped.play('idle', 0.2);
        if (dx * dx + dz * dz < 14400) this.ped.update(dt);
      }
      const pulse = Math.sin(this.game.time * 6) * 0.5;
      this.setGlow(1.2 + pulse);
      this.setSign(1.4 + pulse * 0.8);
      this.setRingColor(0xffd23f);
    } else {
      if (this.ped) {
        if (this.pedX !== this.lastPedX || this.pedZ !== this.lastPedZ) {
          this.ped.object.position.set(this.pedX, 0, this.pedZ);
          this.lastPedX = this.pedX; this.lastPedZ = this.pedZ;
        }
        if (dx * dx + dz * dz < 14400) this.ped.update(dt);
      }
      this.setGlow(this.state === 'done' ? 1.6 : 0.4);
      this.setSign(this.state === 'done' ? 1.6 : 0.9);
      this.setRingColor(0xff2d78);
      if (onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 16 && this.state === 'idle') {
        this.setHud(`Light the Strip - ${PAY.petty} dollars to climb`);
      } else this.setHud('');
    }
  }

  debug() {
    return { active: this.state === 'climb', visible: this.group.visible, state: this.state, lit: this.litCount, timeLeft: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.myGeos.forEach((g) => g.dispose());
    this.myGeos.length = 0;
    this.glowMat.dispose();
    this.signMat.dispose();
    this.textMat?.dispose(); this.textMat = null;
    this.textTex?.dispose(); this.textTex = null;
    this.ring.remove();
    this.relays.dispose();
    this.hud?.remove();
    delete (this.game as any).neonSignTower;
  }
}
