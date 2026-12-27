import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 396, CZ = -152;
const NEAR = 300;
const PULL_S = 150;
const WIND_S = 3.2, SLACK_S = 2.2;
const NEED = 6;
const CORAL = 0xff7a59, TURQ = 0x2fd8ff, SAND = 0xe8d9b0, STEEL = 0x5a646e, DARK = 0x2c343a;

const _up = new THREE.Vector3(0, 1, 0);
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _d = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4(), _p = new THREE.Vector3(), _one = new THREE.Vector3(1, 1, 1);

function painted(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  const r = ((hex >> 16) & 255) / 255, gg = ((hex >> 8) & 255) / 255, b = (hex & 255) / 255;
  for (let i = 0; i < n; i++) { col[i * 3] = r; col[i * 3 + 1] = gg; col[i * 3 + 2] = b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

/** Non-indexed, position/normal/color only: mergeGeometries needs identical attributes. */
function clean(g: THREE.BufferGeometry): THREE.BufferGeometry {
  let out = g;
  if (out.index) { const ni = out.toNonIndexed(); out.dispose(); out = ni; }
  for (const k of Object.keys(out.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'color') out.deleteAttribute(k);
  return out;
}

function part(list: THREE.BufferGeometry[], geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  const g = clean(painted(geo, hex));
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  list.push(g);
}

function ropeSegment(list: THREE.BufferGeometry[], x1: number, y1: number, x2: number, y2: number, hex: number) {
  _a.set(x1, y1, CZ); _b.set(x2, y2, CZ);
  const len = _a.distanceTo(_b);
  const g = clean(painted(new THREE.CylinderGeometry(0.09, 0.09, len, 7), hex));
  _d.subVectors(_b, _a).normalize();
  g.applyQuaternion(_q.setFromUnitVectors(_up, _d));
  g.translate((_a.x + _b.x) / 2, (_a.y + _b.y) / 2, CZ);
  list.push(g);
}

export class PalmTugOfWar implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private folk: Crowd;
  private ring!: InstHandle;
  private drum!: THREE.Mesh;
  private drumGeo!: THREE.BufferGeometry;
  private standingGeo: THREE.BufferGeometry | null = null;
  private glowGeo: THREE.BufferGeometry | null = null;
  private signGeo: THREE.BufferGeometry | null = null;
  private signTex: THREE.CanvasTexture | null = null;
  private signMat: THREE.MeshBasicMaterial | null = null;
  // 3 materials total: standing vertex-colour, glow (drum/lamp/props), sign. Spare unused.
  private glow = mats.unique({ vertexColors: true, color: 0xffffff, emissive: TURQ, emissiveIntensity: 1, roughness: 0.4 });
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#2fd8ff', size: 8 };
  private disposed = false;
  private actMode = '';
  private groupShown = false;
  private folkShown = false;
  private lastGlowI = -1;
  private lastPeds = -1;

  private live = false;
  private winding = false;
  private phaseT = 0;
  private left = 0;
  private pulls = 0;

  constructor(private game: Game) {
    (game as any).palmTugOfWar = this;
    this.group.name = 'palm-tug-of-war';
    game.gfx.scene.add(this.group);

    this.buildMerged();

    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: TURQ, owner: this.group });

    this.folk = crowd('gang', 6, {
      owner: this.group,
      act: 'stand',
      look: (i) => ({ top: i < 3 ? CORAL : TURQ }),
    });
    this.setFolkVisible(false);
    this.placePeds(0);

    try {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(403.5, 0.9, CZ), 0, CORAL);
      this.car.input.handbrake = true;
    } catch { this.car = null; }

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildMerged() {
    const standing: THREE.BufferGeometry[] = [], glow: THREE.BufferGeometry[] = [];
    // Base and west front, facing the show camera.
    part(standing, new THREE.BoxGeometry(10.4, 0.25, 2.6), DARK, CX, 0.12, CZ);
    part(standing, new THREE.BoxGeometry(10.4, 0.18, 0.18), TURQ, CX, 0.32, CZ + 1.32);
    part(standing, new THREE.BoxGeometry(0.32, 1.9, 2.3), CORAL, CX - 4.35, 1.0, CZ);
    part(standing, new THREE.BoxGeometry(0.5, 2.7, 0.5), CORAL, CX - 4.2, 1.35, CZ - 1.1);
    part(standing, new THREE.BoxGeometry(0.5, 2.7, 0.5), CORAL, CX - 4.2, 1.35, CZ + 1.1);
    part(standing, new THREE.BoxGeometry(0.5, 0.5, 2.8), CORAL, CX - 4.2, 2.65, CZ);
    part(standing, new THREE.BoxGeometry(0.16, 0.6, 0.16), STEEL, CX - 4.2, 3.1, CZ);
    // Anchor winch frame and anchor block.
    part(standing, new THREE.BoxGeometry(1.3, 0.32, 2.5), DARK, CX + 4.3, 0.16, CZ);
    part(standing, new THREE.BoxGeometry(0.42, 2.1, 0.42), STEEL, CX + 4.3, 1.05, CZ - 1.05);
    part(standing, new THREE.BoxGeometry(0.42, 2.1, 0.42), STEEL, CX + 4.3, 1.05, CZ + 1.05);
    part(standing, new THREE.BoxGeometry(0.55, 0.5, 2.6), TURQ, CX + 4.3, 2.15, CZ);
    part(standing, new THREE.BoxGeometry(1.6, 0.85, 1.6), CORAL, CX + 5.4, 0.42, CZ);
    part(standing, new THREE.BoxGeometry(0.5, 0.5, 0.5), DARK, CX + 5.4, 1.1, CZ);
    // Sagging rope, west front to winch drum.
    let px = CX - 4.2, py = 2.45;
    for (let i = 1; i <= 8; i++) {
      const t = i / 8;
      const x = CX - 4.2 + t * 8.5;
      const y = 2.45 + (1.45 - 2.45) * t - Math.sin(t * Math.PI) * 0.55;
      ropeSegment(standing, px, py, x, y, i % 3 === 0 ? CORAL : SAND);
      px = x; py = y;
    }
    // Pavement props merged the same way: lit+metal -> standing, glow -> glow.
    let sign: { w: number; h: number; lx: number; ly: number; lz: number; ry: number; ox: number; oy: number; oz: number } | null = null;
    const addProp = (kind: 'neon' | 'lamp' | 'floodlight' | 'stall' | 'desk' | 'cones', x: number, y: number, z: number, rotY: number, color: number) => {
      const b = props.geometry(kind, color);
      _m.compose(_p.set(x, y, z), _q.setFromAxisAngle(_up, rotY), _one);
      const norm = (g: THREE.BufferGeometry) => { const c = clean(g.clone()); c.applyMatrix4(_m); return c; };
      if (b.lit) standing.push(norm(b.lit));
      if (b.metal) standing.push(norm(b.metal));
      if (b.glow) glow.push(norm(b.glow));
      if (kind === 'neon' && b.panels.length && !sign) { const p = b.panels[0]; sign = { w: p.w, h: p.h, lx: p.x, ly: p.y, lz: p.z, ry: p.ry, ox: x, oy: y, oz: z }; }
    };
    addProp('neon', CX - 2, 4.2, CZ + 1.5, -Math.PI / 2, TURQ);
    addProp('lamp', CX - 6.5, 0, CZ + 2.8, 0, 0xffe0b0);
    addProp('floodlight', CX + 4, 0, CZ + 2.8, 0, 0xffffff);
    addProp('stall', CX - 6.5, 0, CZ - 2.8, -Math.PI / 2, CORAL);
    addProp('desk', CX + 4, 0, CZ - 2.8, 0, TURQ);
    addProp('cones', CX - 1, 0, CZ + 4.2, 0, CORAL);
    // Mast lamp into the glow mesh (white vertex colour; the glow material tints it).
    part(glow, new THREE.SphereGeometry(0.24, 12, 10), 0xffffff, CX - 4.2, 3.5, CZ);

    const geo = mergeGeometries(standing, false);
    standing.forEach((g) => g.dispose());
    if (geo) {
      this.standingGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const glowGeo = mergeGeometries(glow, false);
    glow.forEach((g) => g.dispose());
    if (glowGeo) {
      this.glowGeo = glowGeo;
      const mesh = new THREE.Mesh(glowGeo, this.glow);
      mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Drum stays separate: it spins while winding, but shares the glow material.
    this.drumGeo = clean(painted(new THREE.CylinderGeometry(0.55, 0.55, 0.95, 16).rotateX(Math.PI / 2), 0xffffff));
    this.drum = new THREE.Mesh(this.drumGeo, this.glow);
    this.drum.position.set(CX + 4.3, 1.45, CZ);
    this.drum.castShadow = false;
    this.group.add(this.drum);
    if (sign) this.buildSign(sign);
  }

  private buildSign(p: { w: number; h: number; lx: number; ly: number; lz: number; ry: number; ox: number; oy: number; oz: number }) {
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 128;
    const ctx = cv.getContext('2d'); if (!ctx) return;
    ctx.fillStyle = '#0a0b10'; ctx.fillRect(0, 0, 512, 128);
    ctx.font = '700 84px "Bebas Neue", Rajdhani, "Arial Narrow", sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.shadowColor = '#2fd8ff'; ctx.shadowBlur = 18; ctx.strokeStyle = '#2fd8ff'; ctx.lineWidth = 5;
    ctx.strokeText('TUG', 256, 68);
    ctx.shadowBlur = 0; ctx.strokeStyle = '#ffeef6'; ctx.lineWidth = 2;
    ctx.strokeText('TUG', 256, 68);
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
    this.signTex = tex;
    this.signMat = mats.uniqueBasic({ map: tex, side: THREE.DoubleSide });
    this.signGeo = new THREE.PlaneGeometry(p.w, p.h);
    const mesh = new THREE.Mesh(this.signGeo, this.signMat);
    const rotY = -Math.PI / 2, cos = Math.cos(rotY), sin = Math.sin(rotY);
    mesh.position.set(p.ox + p.lx * cos + p.lz * sin, p.oy + p.ly, p.oz - p.lx * sin + p.lz * cos);
    mesh.rotation.y = rotY + p.ry;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private setFolkVisible(v: boolean) {
    if (v === this.folkShown) return;
    this.folkShown = v;
    for (let i = 0; i < 6; i++) this.folk.setVisible(i, v);
  }

  private setAct(a: string) {
    if (this.actMode === a) return;
    this.actMode = a;
    this.folk.act(-1, a as never);
  }

  private placePeds(pulls: number) {
    if (pulls === this.lastPeds) return;
    this.lastPeds = pulls;
    const off = pulls * 0.35;
    for (let i = 0; i < 3; i++) {
      this.folk.setAt(i, CX - 3.4 - i * 1.25 + off, 0, CZ + (i === 1 ? 0 : i === 0 ? -0.7 : 0.7), Math.PI / 2);
      this.folk.setAt(3 + i, CX + 2.6 + i * 1.25 + off, 0, CZ + (i === 1 ? 0 : i === 0 ? 0.7 : -0.7), -Math.PI / 2);
    }
  }

  busy(): boolean { return this.live; }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'winch pull entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start a pull`);
      return;
    }
    this.live = true;
    this.left = PULL_S;
    this.pulls = 0;
    this.phaseT = 0;
    this.winding = true;
    this.setFolkVisible(true);
    this.setAct('work');
    this.placePeds(0);
    this.game.hud.toast('WINCH PULL', `Pull only while the winch winds - ${NEED} pulls pay ${PAY.job} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.live) return;
    this.endPull(false, true);
  }

  private endPull(_banked: boolean, silent = false) {
    this.live = false;
    this.winding = false;
    this.setFolkVisible(false);
    this.setAct('stand');
    this.setHud('');
    if (silent || _banked) return;
    this.game.hud.toast('TIME UP', 'No bank - the winch went slack for good');
  }

  private pull() {
    if (!this.live) return;
    if (this.winding) {
      this.pulls++;
      this.placePeds(this.pulls);
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.35, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.pulls >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'winch pull' });
        this.game.wanted.addHeat(-25);
        this.game.hud.toast('WINCH BANKED', `+${PAY.job} dollars, 25 heat cleared`);
        this.endPull(true);
      }
      return;
    }
    this.left = Math.max(0, this.left - 10);
    this.game.wanted.addHeat(30);
    this.game.hud.toast('SLACK PULL', '-10 seconds, heat up');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      // Hide only when camera AND player (and their ride) are all far: never hide within 60 m of either.
      const p0 = this.game.player.position;
      const veh = this.game.player.vehicle;
      if ((p0.x - CX) ** 2 + (p0.z - CZ) ** 2 > NEAR * NEAR && (!veh || (veh.position.x - CX) ** 2 + (veh.position.z - CZ) ** 2 > NEAR * NEAR)) {
        if (this.groupShown) { this.groupShown = false; this.group.visible = false; }
        return;
      }
    }
    if (!this.groupShown) { this.groupShown = true; this.group.visible = true; }
    const d = Math.min(dt, 0.05);
    const setGlow = (v: number) => { const q = Math.round(v * 20) / 20; if (q !== this.lastGlowI) { this.lastGlowI = q; this.glow.emissiveIntensity = q; } };

    if (!this.live) {
      setGlow(0.7 + Math.sin(this.game.time * 2) * 0.3);
      this.setHud('');
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'palm-tug-winch-start', x: CX, y: 1, z: CZ, r: 5, priority: 4,
          label: `Start Winch Pull - ${PAY.petty} dollars, ${PULL_S} seconds`,
          act: () => this.start(),
        });
      }
      return;
    }

    this.phaseT += d;
    const nowWinding = this.phaseT < WIND_S;
    if (this.phaseT >= WIND_S + SLACK_S) this.phaseT = 0;
    if (nowWinding !== this.winding) {
      this.winding = nowWinding;
      this.setAct(nowWinding ? 'work' : 'stand');
    }
    if (this.winding) {
      this.drum.rotation.z -= d * 7;
      setGlow(1.5 + Math.sin(this.game.time * 7) * 0.5);
    } else {
      setGlow(0.3);
    }
    this.left -= d;
    if (this.left <= 0) { this.endPull(false); return; }
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    this.setHud(`${this.winding ? 'WINDING - PULL NOW' : 'SLACK'} - ${this.pulls}/${NEED} - ${Math.ceil(this.left)}s`);
    if (!this.game.player.vehicle && !this.game.dead && (p.x - (CX - 3)) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'palm-tug-winch-pull', x: CX - 3, y: 1, z: CZ, r: 4.5, priority: 5,
        label: this.winding ? 'PULL! Winch winding' : 'Pull (slack rope)',
        act: () => this.pull(),
      });
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, pulls: this.pulls, winding: this.winding, left: Math.max(0, Math.ceil(this.left)) };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.folk.dispose();
    this.ring.remove();
    this.standingGeo?.dispose();
    this.glowGeo?.dispose();
    this.signGeo?.dispose();
    this.signTex?.dispose();
    this.signMat?.dispose();
    this.drumGeo.dispose();
    this.glow.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).palmTugOfWar;
  }
}
