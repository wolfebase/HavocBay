import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';

const CX = -184, CZ = -184;
const POLE_X = CX + 6, POLE_Z = CZ;
const BOX_X = CX - 2.5, PULL_X = POLE_X - 1.2;
const NEAR = 300;
const RUN_SECS = 240;
const PULL_SECS = 3;
const VIEW = 13, HALF = 0.55;
const BOX_Z = [CZ - 2, CZ - 1, CZ, CZ + 1, CZ + 2];
const BOX_COLORS = [0xffc833, 0x3cdc5a, 0xffc833, 0x39a8ff, 0xffc833];
const WPS: Array<[number, number]> = [[-190, -186], [-190, -182], [-180, -182], [-180, -186]];
const _m = new THREE.Matrix4();
const _eye = new THREE.Vector3();
const _you = new THREE.Vector3();
const _col = new THREE.Color();

interface Guard { model: CharacterModel; x: number; z: number; yaw: number; wp: number; alert: number; seeT: number; spotCd: number; cone: THREE.Mesh; coneMat: THREE.MeshBasicMaterial; }
interface BoxState { x: number; z: number; state: 'home' | 'pulling' | 'done'; }

function flatTint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const a = new Float32Array(n.getAttribute('position').count * 3);
  for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}
function part(list: THREE.BufferGeometry[], geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  flatTint(geo, hex); geo.translate(x, y, z); list.push(geo);
}

export class MagnetHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private guards: Guard[] = [];
  private boxes: BoxState[] = [];
  private boxBatch!: InstBatch;
  private poleRing!: InstHandle;
  private magnetMat = mats.unique({ color: 0x8a1a1a, roughness: 0.35, metalness: 0.7, emissive: 0xff2233, emissiveIntensity: 1 });
  private glassMat = mats.uniqueBasic({ color: 0x9fd8ff, transparent: true, opacity: 0.22, depthWrite: false });
  private signMat = mats.unique({ color: 0x111318, roughness: 0.4, metalness: 0.5, emissive: 0xffc833, emissiveIntensity: 1.2 });
  private blip: Blip = { x: POLE_X, z: POLE_Z, color: '#ff5577', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private runT = 0;
  private acc = 0;
  private alarm = 0;
  private pulled = 0;
  private pulling = -1;
  private pullT = 0;
  private inShopWarned = false;
  private completions = 0;
  private geoToDispose: THREE.BufferGeometry[] = [];
  private lastPullingKey = '';

  constructor(private game: Game) {
    (game as any).magnetHeist = this;
    this.group.name = 'magnet-heist';
    this.game.gfx.scene.add(this.group);
    for (let i = 0; i < 5; i++) this.boxes.push({ x: BOX_X, z: BOX_Z[i], state: 'home' });
    this.build();
    this.boxBatch = inst.batch('box', 5, { owner: this.group, base: new THREE.Matrix4().makeScale(0.95, 0.6, 0.6), color: 0xffc833 });
    for (let i = 0; i < 5; i++) { this.placeBox(i); this.boxBatch.setColorAt(i, _col.setHex(BOX_COLORS[i])); }
    this.poleRing = inst.add('ring', { x: POLE_X, y: 0.06, z: POLE_Z, scale: 2.2, color: 0xff5577, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false); });
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // Shed 6 x 5 m, dark grey roof. Front wall (x = CX) with a window opening y 1.0-2.4, z CZ-2..CZ+2
    part(parts, new THREE.BoxGeometry(0.4, 4.6, 0.5), 0x3a4a58, CX, 2.3, CZ - 2.25);
    part(parts, new THREE.BoxGeometry(0.4, 4.6, 0.5), 0x3a4a58, CX, 2.3, CZ + 2.25);
    part(parts, new THREE.BoxGeometry(0.4, 2.2, 4), 0x46586a, CX, 3.5, CZ);
    part(parts, new THREE.BoxGeometry(0.4, 1.0, 4), 0x2e3c4a, CX, 0.5, CZ);
    // Back and side walls, dark grey roof
    part(parts, new THREE.BoxGeometry(0.4, 4.6, 5), 0x333f4c, CX - 6, 2.3, CZ);
    part(parts, new THREE.BoxGeometry(6, 4.6, 0.4), 0x333f4c, CX - 3, 2.3, CZ - 2.5);
    part(parts, new THREE.BoxGeometry(6, 4.6, 0.4), 0x333f4c, CX - 3, 2.3, CZ + 2.5);
    part(parts, new THREE.BoxGeometry(6.3, 0.3, 5.3), 0x22272e, CX - 3, 4.75, CZ);
    part(parts, new THREE.BoxGeometry(6.6, 0.25, 5.6), 0x4a5058, CX - 3, 4.95, CZ);
    // Interior: counter, shelves, crates visible through the glass
    part(parts, new THREE.BoxGeometry(1.2, 1.0, 3.5), 0x6b4a2a, CX - 2.5, 0.5, CZ);
    part(parts, new THREE.BoxGeometry(1.0, 2.6, 0.4), 0x55606a, CX - 5.5, 1.3, CZ - 1.5);
    part(parts, new THREE.BoxGeometry(1.0, 2.6, 0.4), 0x55606a, CX - 5.5, 1.3, CZ + 1.5);
    part(parts, new THREE.BoxGeometry(0.9, 0.9, 0.9), 0x8a6a40, CX - 4.5, 0.45, CZ - 0.5);
    part(parts, new THREE.BoxGeometry(0.9, 0.9, 0.9), 0x7a5c38, CX - 4.5, 1.35, CZ - 0.5);
    // Magnet pole on the sidewalk
    part(parts, new THREE.CylinderGeometry(0.09, 0.12, 2.6, 8), 0x777d85, POLE_X, 1.3, POLE_Z);
    part(parts, new THREE.CylinderGeometry(0.35, 0.45, 0.18, 10), 0x444a52, POLE_X, 0.09, POLE_Z);
    part(parts, new THREE.CylinderGeometry(0.55, 0.55, 0.12, 12), 0x22262b, POLE_X, 2.65, POLE_Z);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geoToDispose.push(geo);
      const kit = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.15 }));
      kit.castShadow = false; kit.receiveShadow = true; kit.matrixAutoUpdate = false; kit.updateMatrix();
      kit.name = 'magnet-shop-kit'; kit.userData.noBatch = true;
      this.group.add(kit);
    }
    const glassGeo = new THREE.BoxGeometry(0.06, 1.4, 4);
    this.geoToDispose.push(glassGeo);
    const glass = new THREE.Mesh(glassGeo, this.glassMat);
    glass.position.set(CX, 1.7, CZ); glass.castShadow = false; glass.userData.noBatch = true;
    this.group.add(glass);
    const magGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.28, 14);
    this.geoToDispose.push(magGeo);
    const magnet = new THREE.Mesh(magGeo, this.magnetMat);
    magnet.position.set(POLE_X - 0.35, 2.55, POLE_Z); magnet.rotation.z = Math.PI / 2; magnet.castShadow = false; magnet.userData.noBatch = true;
    magnet.name = 'magnet-disc';
    this.group.add(magnet);
    const signGeo = new THREE.BoxGeometry(0.25, 0.9, 4.5);
    this.geoToDispose.push(signGeo);
    const sign = new THREE.Mesh(signGeo, this.signMat);
    sign.position.set(CX - 0.2, 3.6, CZ); sign.castShadow = false; sign.userData.noBatch = true;
    this.group.add(sign);
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 23 || h < 2; }
  private addHeat(h: number) {
    try { const w = (this.game as any).wanted ?? this.game.wanted; if (w && typeof w.addHeat === 'function') w.addHeat(h); } catch { /* toast-only */ }
  }
  private sound(path: string, x: number, z: number) {
    try { (this.game as any).audio?.play(path, { volume: 0.55, position: new THREE.Vector3(x, 1.5, z) }); } catch { /* no audio */ }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private placeBox(i: number) {
    const b = this.boxes[i];
    if (b.state === 'done') { _m.makeTranslation(b.x, -10, b.z); }
    else _m.makeTranslation(b.x, 1.05, b.z);
    this.boxBatch.setMatrixAt(i, _m);
  }
  private resetBoxes() {
    for (let i = 0; i < 5; i++) { this.boxes[i].state = 'home'; this.boxes[i].x = BOX_X; this.boxes[i].z = BOX_Z[i]; this.placeBox(i); }
  }

  start() { this.begin(); }
  stop() { this.end(false); }
  busy(): boolean { return this.active; }

  private begin() {
    if (this.active || this.disposed) return;
    this.active = true; this.runT = RUN_SECS; this.acc = 0; this.alarm = 0; this.pulled = 0;
    this.pulling = -1; this.pullT = 0; this.inShopWarned = false; this.lastPullingKey = '';
    this.resetBoxes();
    this.spawnGuards();
    this.game.bus.emit('mission', { kind: 'start', id: 'magnet-heist', text: 'Pull 5 cash boxes through the window - never touch the glass' });
    this.game.hud.toast('MAGNET HEIST LIVE', 'Stand at the pole and pull one box at a time - let the alarm cool');
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', POLE_X, POLE_Z);
  }

  private startHeist() {
    if (this.active || this.disposed) return;
    if (!this.inHours()) { this.game.hud.toast('HEIST AT REST', 'The cash shop works 23:00 to 02:00'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT ONLY', 'Park the car and work the magnet pole'); return; }
    this.begin();
  }

  private startPull() {
    if (!this.active || this.pulling >= 0 || this.disposed) return;
    const idx = this.boxes.findIndex((b) => b.state === 'home');
    if (idx < 0) return;
    if (this.alarm >= 60) {
      this.addHeat(25);
      this.runT = Math.max(0, this.runT - 10);
      this.game.hud.toast('ALARM HOT!', '+25 heat and -10 seconds - wait for the meter to cool');
      this.sound('/assets/audio/kenney-impact-sounds/thud_001.ogg', POLE_X, POLE_Z);
      this.game.bus.emit('crime', { kind: 'magnet-hot-pull', heat: 0, position: this.game.player.position.clone() });
    } else {
      this.game.hud.toast(`PULLING BOX ${this.pulled + 1}/5`, 'Through the window - no hands on the glass');
    }
    this.pulling = idx; this.pullT = 0; this.boxes[idx].state = 'pulling';
  }

  private finishPull() {
    const idx = this.pulling; if (idx < 0) return;
    const b = this.boxes[idx];
      this.pulling = -1; this.pullT = 0; b.state = 'done'; b.x = PULL_X;
    this.placeBox(idx);
    this.pulled++;
    this.alarm = Math.min(100, this.alarm + 35);
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'magnet heist box' });
    this.game.hud.toast(`BOX BANKED ${this.pulled}/5`, `+${PAY.job} dollars - alarm ${Math.round(this.alarm)}%`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', POLE_X, POLE_Z);
    if (this.pulled >= 5) this.end(true);
  }

  private spawnGuards() {
    this.dropGuards();
    for (let i = 0; i < 3; i++) {
      const [x, z] = WPS[i];
      const m = new CharacterModel(MODELS.man);
      try { m.applyLook(randomLook('worker', false, () => 0.41 + i * 0.13)); } catch { /* default look */ }
      m.object.position.set(x, 0, z);
      m.whenReady.then(() => { if (!this.disposed && this.active) m.play('walk', 0); }).catch(() => {});
      this.group.add(m.object);
      const coneGeo = new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
      const coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false });
      const cone = new THREE.Mesh(coneGeo, coneMat);
      cone.position.set(x, 0.08, z); cone.castShadow = false; cone.userData.noBatch = true;
      this.group.add(cone);
      this.guards.push({ model: m, x, z, yaw: 0, wp: i, alert: 0, seeT: 0, spotCd: 0, cone, coneMat });
    }
  }

  private dropGuards() {
    for (const g of this.guards) {
      this.group.remove(g.model.object);
      this.group.remove(g.cone);
      g.cone.geometry.dispose();
      g.coneMat.dispose();
    }
    this.guards.length = 0;
  }

  private stepGuard(g: Guard, dt: number) {
    const w = WPS[g.wp];
    if (w) {
      const dx = w[0] - g.x, dz = w[1] - g.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 1.4) {
        const step = Math.min(dist, 3.2 * dt);
        g.x += (dx / dist) * step; g.z += (dz / dist) * step;
        g.yaw = Math.atan2(dx, dz);
        g.model.locomote(3.2);
      } else g.wp = (g.wp + 1) % WPS.length;
    }
    g.model.object.position.set(g.x, 0, g.z);
    g.model.object.rotation.y = g.yaw;
    g.model.update(dt);
    g.cone.position.set(g.x, 0.08, g.z);
    g.cone.rotation.y = g.yaw;
    g.seeT -= dt;
    const p = this.game.player.position;
    const dx = p.x - g.x, dz = p.z - g.z;
    const dist = Math.hypot(dx, dz);
    if (g.seeT <= 0 && dist < VIEW && dist > 0.5 && !this.game.player.vehicle) {
      g.seeT = 0.2;
      const off = Math.atan2(dx, dz) - g.yaw;
      const inCone = Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF;
      if (inCone && los(this.game, _eye.set(g.x, 1.6, g.z), _you.set(p.x, p.y + 0.6, p.z))) g.alert = Math.min(1, g.alert + 0.34);
      else g.alert = Math.max(0, g.alert - 0.34);
    } else g.alert = Math.max(0, g.alert - dt * 0.25);
    g.coneMat.color.setHex(g.alert > 0.6 ? 0xff4433 : g.alert > 0.05 ? 0xffc833 : 0x66ff99);
    if (g.spotCd > 0) g.spotCd -= dt;
    if (g.alert >= 1 && g.spotCd <= 0) {
      g.spotCd = 8; g.alert = 0.4;
      this.addHeat(50);
      this.game.hud.toast('GUARD SPOTTED YOU!', '+50 heat - break line of sight');
      this.sound('/assets/audio/kenney-impact-sounds/thud_002.ogg', g.x, g.z);
      try { (this.game as any).pedestrians?.scare?.(new THREE.Vector3(g.x, 1, g.z), 20); } catch { /* local guards only */ }
    }
  }

  private end(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.pulling = -1;
    this.dropGuards();
    this.resetBoxes();
    this.setHud('');
    if (ok) {
      this.completions++;
      this.game.bus.emit('mission', { kind: 'pass', id: 'magnet-heist' });
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'magnet heist complete' });
      this.game.hud.toast('HEIST COMPLETE', `All 5 boxes, hands never on the glass: +${PAY.heist} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'magnet-heist' });
      this.game.hud.toast('HEIST FAILED', 'The alarm crew kept their cash');
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, pulled: this.pulled, alarm: Math.round(this.alarm), pulling: this.pulling, timeLeft: Math.max(0, Math.round(this.runT)), guards: this.guards.length, completions: this.completions, pole: `${POLE_X},${POLE_Z}` };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.dropGuards();
    this.boxBatch.dispose();
    this.poleRing.remove();
    this.magnetMat.dispose();
    this.glassMat.dispose();
    this.signMat.dispose();
    this.setHud('');
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geoToDispose) g.dispose();
    delete (this.game as any).magnetHeist;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    const atPole = (p.x - POLE_X) ** 2 + (p.z - POLE_Z) ** 2 < 20.25;
    this.poleRing.setVisible(!this.active && this.inHours() && onFoot);
    this.magnetMat.emissiveIntensity = this.active ? 1.6 + Math.sin(this.game.time * 7) * 0.6 : 0.8 + Math.sin(this.game.time * 2) * 0.3;
    this.signMat.emissiveIntensity = 1.1 + Math.sin(this.game.time * 3) * 0.25;

    if (!this.active) {
      if (atPole && onFoot) {
        if (this.inHours() && interact?.offer) {
          interact.offer({ id: 'magnet-heist-start', x: POLE_X, y: 1.5, z: POLE_Z, r: 4.5, priority: 5, label: `Start magnet heist - 5 boxes, finish +${PAY.heist} dollars`, act: () => this.startHeist() });
          this.blip.x = POLE_X; this.blip.z = POLE_Z;
          this.game.frameBlips.push(this.blip);
          this.setHud('');
        } else {
          this.setHud('Magnet heist - back 23:00 to 02:00');
        }
      } else this.setHud('');
      return;
    }

    this.runT -= d;
    if (this.runT <= 0) { this.runT = 0; this.end(false); return; }

    // 1 Hz: alarm decay, hot-meter check, glass-touch check
    this.acc += d;
    if (this.acc >= 1) {
      this.acc -= 1;
      this.alarm = Math.max(0, this.alarm - 9);
      if (this.alarm >= 60) this.setHud(`MAGNET HEIST ${this.pulled}/5 - ALARM HOT ${Math.round(this.alarm)}% - wait`);
      const insideShop = p.x < CX - 0.3 && p.z > CZ - 2.5 && p.z < CZ + 2.5;
      if (insideShop && !this.inShopWarned) {
        this.inShopWarned = true;
        this.alarm = 100;
        this.game.hud.toast('YOU TOUCHED THE GLASS!', 'Hands off - the guards saw you');
        this.sound('/assets/audio/kenney-impact-sounds/thud_002.ogg', p.x, p.z);
      }
      if (!insideShop) this.inShopWarned = false;
    }

    const next = this.boxes.find((b) => b.state === 'home');
    if (next) { this.blip.x = next.x; this.blip.z = next.z; this.game.frameBlips.push(this.blip); }

    if (this.pulling >= 0) {
      this.pullT += d;
      const t = Math.min(1, this.pullT / PULL_SECS);
      const b = this.boxes[this.pulling];
      b.x = BOX_X + (PULL_X - BOX_X) * (t * t * (3 - 2 * t));
      this.placeBox(this.pulling);
      if (this.pullT >= PULL_SECS) this.finishPull();
    } else if (atPole && onFoot && next && interact?.offer) {
      const hot = this.alarm >= 60;
      interact.offer({
        id: 'magnet-heist-pull', x: POLE_X, y: 1.5, z: POLE_Z, r: 4.5, priority: 7,
        label: hot ? `Pull box ${this.pulled + 1}/5 - ALARM HOT (+25 heat, -10s)` : `Pull box ${this.pulled + 1}/5 - +${PAY.job} dollars`,
        act: () => this.startPull(),
      });
    }

    for (const g of this.guards) this.stepGuard(g, d);
    const mm = Math.floor(Math.max(0, this.runT) / 60), ss = Math.floor(Math.max(0, this.runT) % 60);
    const pullingTxt = this.pulling >= 0 ? `PULLING ${Math.min(100, Math.round((this.pullT / PULL_SECS) * 100))}%` : this.alarm >= 60 ? 'ALARM HOT - COOLING' : 'PULL AT THE POLE';
    const key = `${this.pulled}|${mm}|${ss}|${Math.round(this.alarm)}|${pullingTxt}`;
    if (key !== this.lastPullingKey) { this.lastPullingKey = key; this.setHud(`MAGNET HEIST ${this.pulled}/5 - ${mm}:${ss < 10 ? '0' : ''}${ss} - ALARM ${Math.round(this.alarm)}% - ${pullingTxt}`); }
  }
}
