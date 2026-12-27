import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import RAPIER from '@dimforge/rapier3d-compat';
import { type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';

// Pond west of street x = 164, on its block; cast deck / crate / stall on
// the z = 410 pavement (12 m off the road). Old pond at 109,368 was inside
// a building.
const CX = 152, CZ = 388;
const WX0 = 130, WX1 = 150, WZ0 = 360, WZ1 = 396;
const CAST_X = 152, CAST_Z = 400;
const CRATE_X = 144, CRATE_Z = 400;
const STALL_X = 136, STALL_Z = 400;
const NEAR = 300;
const OPEN_H = 8, CLOSE_H = 19;
const MAGNET_COST = 40;
const SNAP_TENSION = 100;
const SAFE_TENSION = 60;
const MAX_STRENGTH = 100;
const MIN_CAST_STRENGTH = 20;

function tinted(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

type Phase = 'idle' | 'flying' | 'soaking' | 'hooked' | 'landed' | 'lost';

const _rippleM = new THREE.Matrix4();
const _rippleC = new THREE.Color();
const _fishM = new THREE.Matrix4();
const _fishQ = new THREE.Quaternion();
const _fishP = new THREE.Vector3();
const _fishS = new THREE.Vector3();
const _fishUp = new THREE.Vector3(0, 1, 0);
interface ScatterFish { active: boolean; x: number; z: number; vx: number; vz: number; life: number; yaw: number }

export class MagnetFishMarket implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private disposed = false;
  private phase: Phase = 'idle';
  private hasMagnet = true;
  private mx = CAST_X; private mz = CAST_Z;
  private flyFromX = 0; private flyFromZ = 0; private flyToX = 0; private flyToZ = 0; private flyT = 0;
  private soakT = 0;
  private weight = 0;
  private tension = 0;
  private acc1 = 0;
  private magnet!: THREE.Mesh;
  private haul!: THREE.Mesh;
  private water!: THREE.Mesh;
  private waterMat!: THREE.MeshStandardMaterial;
  private ripples!: InstBatch;
  private ripState: { x: number; z: number; ph: number }[] = [];
  private handles: InstHandle[] = [];
  private cols: RAPIER.Collider[] = [];
  private peds: CharacterModel[] = [];
  private line!: THREE.Line;
  private linePos!: THREE.BufferAttribute;
  private lineLastX = 0; private lineLastZ = 0;
  private castRing!: InstHandle;
  private crateRing!: InstHandle;
  private blip: Blip = { x: CAST_X, z: CAST_Z, color: '#ff9f2e', size: 9 };
  private hudEl: HTMLDivElement | null = null;
  private hudFill: HTMLDivElement | null = null;
  private hudStrFill: HTMLDivElement | null = null;
  private hudText: HTMLSpanElement | null = null;
  private lastPct = -1;
  private lastStr = -1;
  private lastHudText = '';
  private sold = 0;
  private strength = MAX_STRENGTH;
  private haulKind: 'fish' | 'crate' = 'fish';
  private chain = 0;
  private primed = false;
  private batchHauls = 0;
  private fishBatch!: InstBatch;
  private fish: ScatterFish[] = [];
  private haulMat!: THREE.MeshStandardMaterial;

  constructor(private game: Game) {
    (game as any).magnetFishMarket = this;
    this.group.name = 'magnet-fish-market';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.buildHud();
    this.castRing = inst.add('ring', { x: CAST_X, y: 0.46, z: CAST_Z, scale: 2.2, color: 0xff9f2e, owner: this.group });
    this.crateRing = inst.add('ring', { x: CRATE_X, y: 0.27, z: CRATE_Z, scale: 2.2, color: 0x3cdc5a, owner: this.group, visible: false });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0, color = 0xffffff) => {
      const m = new THREE.Matrix4().makeRotationY(ry).setPosition(x, y, z);
      parts.push(tinted(g.toNonIndexed(), color).applyMatrix4(m));
    };
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, ry = 0, c = 0x8a8a84) => add(new THREE.BoxGeometry(w, h, d), x, y, z, ry, c);
    const cyl = (rt: number, rb: number, h: number, x: number, y: number, z: number, c: number, seg = 9) => add(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, 0, c);
    box(26, 0.18, 42, 140, 0.09, 378, 0, 0x8d8b83);
    box(26, 0.06, 42, 140, 0.21, 378, 0, 0x9c9a92);
    box(WX1 - WX0 + 2.4, 0.95, 1.2, 140, 0.52, WZ0 - 0.4, 0, 0x5a4a38);
    box(WX1 - WX0 + 2.4, 0.95, 1.2, 140, 0.52, WZ1 + 0.4, 0, 0x5a4a38);
    box(1.2, 0.95, WZ1 - WZ0 + 2.4, WX0 - 0.4, 0.52, 378, 0, 0x5a4a38);
    box(1.2, 0.95, WZ1 - WZ0 + 2.4, WX1 + 0.4, 0.52, 378, 0, 0x5a4a38);
    box(WX1 - WX0 + 2.4, 0.16, 1.7, 140, 1.06, WZ0 - 0.4, 0, 0xb8b0a0);
    box(WX1 - WX0 + 2.4, 0.16, 1.7, 140, 1.06, WZ1 + 0.4, 0, 0xb8b0a0);
    box(1.7, 0.16, WZ1 - WZ0 + 2.4, WX0 - 0.4, 1.06, 378, 0, 0xb8b0a0);
    box(1.7, 0.16, WZ1 - WZ0 + 2.4, WX1 + 0.4, 1.06, 378, 0, 0xb8b0a0);
    box(WX1 - WX0 - 1.6, 0.34, WZ1 - WZ0 - 1.6, 140, 0.35, 378, 0, 0x12303c);
    box(2.4, 0.9, 2.4, 134, 0.45, 372, 0.4, 0x1d4450);
    box(1.8, 0.9, 1.8, 146, 0.45, 384, -0.3, 0x1d4450);
    cyl(0.55, 0.55, 1.1, 140, 0.55, 392, 0x274b52);
    box(7, 0.22, 4.6, CAST_X, 0.32, CAST_Z, 0, 0x7a6a4e);
    box(1.1, 0.9, 1.1, CRATE_X, 0.69, CRATE_Z, 0.3, 0xa87c3f);
    box(1.1, 0.9, 1.1, CRATE_X + 1.4, 0.69, CRATE_Z - 0.6, -0.2, 0x8a6a40);
    box(1.1, 0.9, 1.1, CRATE_X - 0.4, 0.69, CRATE_Z + 1.2, 0.9, 0xb08a4a);
    box(1.1, 0.9, 1.1, 118.5, 1.14, CRATE_Z + 0.2, 0.1, 0x9a7440);
    box(5.2, 1.0, 1.1, STALL_X, 0.72, STALL_Z, 0, 0x6b4a2e);
    box(5.2, 0.1, 1.5, STALL_X, 1.28, STALL_Z, 0, 0x3a3a3a);
    for (let i = 0; i < 5; i++) box(1.12, 0.1, 3.0, STALL_X - 2.24 + i * 1.12, 2.95, STALL_Z, 0, i % 2 ? 0xf2ead8 : 0xd94f3d);
    for (const px of [STALL_X - 2.5, STALL_X + 2.5]) for (const pz of [STALL_Z - 1.3, STALL_Z + 1.3]) cyl(0.07, 0.07, 2.9, px, 1.68, pz, 0x5a4632, 7);
    box(1.1, 0.9, 1.1, 128, 0.69, 356, 0.4, 0xa87c3f);
    box(1.1, 0.9, 1.1, 152, 0.69, 356, -0.3, 0x8a6a40);
    box(1.1, 0.9, 1.1, 152, 0.69, 380, 0.7, 0xb08a4a);
    cyl(0.45, 0.45, 0.9, 128, 0.68, 392, 0x3f6a6f);
    cyl(0.45, 0.45, 0.9, 152, 0.68, 394, 0xb84a35);
    cyl(0.45, 0.45, 0.9, 128, 0.68, 352, 0x2e8fa3);
    for (const [rx, rz] of [[134, 398.5], [144, 398.5], [128, 378], [152, 378]] as const) {
      const t = new THREE.TorusGeometry(0.55, 0.13, 6, 14).rotateX(Math.PI / 2);
      add(t, rx, 0.27, rz, 0, 0xc9b06a);
    }
    cyl(0.14, 0.18, 0.8, WX0 - 0.4, 0.64, WZ0 + 2, 0x2e3136);
    cyl(0.14, 0.18, 0.8, WX1 + 0.4, 0.64, WZ1 - 2, 0x2e3136);
    const merged = mergeGeometries(parts, false);
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.userData.noBatch = true;
      this.group.add(mesh);
    }
    parts.forEach((g) => g.dispose());
    this.waterMat = mats.unique({ color: 0x10455a, roughness: 0.12, metalness: 0.15, emissive: 0x0a2e3d, emissiveIntensity: 0.35, transparent: true, opacity: 0.88 });
    this.water = new THREE.Mesh(new THREE.PlaneGeometry(WX1 - WX0 - 1.6, WZ1 - WZ0 - 1.6), this.waterMat);
    this.water.rotation.x = -Math.PI / 2;
    this.water.position.set(140, 0.62, 378);
    this.water.receiveShadow = true;
    this.group.add(this.water);
    this.ripples = inst.batch('ringThin', 10, { owner: this.group, color: 0x9fd8e8 });
    for (let i = 0; i < 10; i++) this.ripState.push({ x: WX0 + 3 + ((i * 7) % 20), z: WZ0 + 4 + i * 3.7, ph: i * 0.7 });
    this.fishBatch = inst.batch('sphere', 6, { owner: this.group, color: 0xff7ad9 });
    for (let i = 0; i < 6; i++) { this.fish.push({ active: false, x: 0, z: 0, vx: 0, vz: 0, life: 0, yaw: 0 }); this.fishBatch.setMatrixAt(i, _fishM.makeScale(0, 0, 0)); }
    for (const [lx, lz] of [[128, 354], [152, 354]] as const) {
      const h = inst.add('orb', { x: lx, y: 3.1, z: lz, scale: 0.22, color: 0xffd98a, owner: this.group });
      this.handles.push(h);
      const pole = inst.add('pole', { x: lx, y: 0.24, z: lz, sx: 0.09, sy: 3.1, sz: 0.09, color: 0x33383f, owner: this.group });
      this.handles.push(pole);
    }
    const rim = (hx: number, hz: number, x: number, z: number) => {
      const c = this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, 0.6, hz).setTranslation(x, 0.6, z));
      this.cols.push(c);
    };
    rim((WX1 - WX0 + 2.4) / 2, 0.6, 140, WZ0 - 0.4); rim((WX1 - WX0 + 2.4) / 2, 0.6, 140, WZ1 + 0.4);
    rim(0.6, (WZ1 - WZ0 + 2.4) / 2, WX0 - 0.4, 378); rim(0.6, (WZ1 - WZ0 + 2.4) / 2, WX1 + 0.4, 378);
    const mparts: THREE.BufferGeometry[] = [];
    mparts.push(tinted(new THREE.CylinderGeometry(0.42, 0.48, 0.22, 12).toNonIndexed().translate(0, 0.11, 0), 0xd8262c));
    mparts.push(tinted(new THREE.BoxGeometry(0.22, 0.4, 0.22).toNonIndexed().translate(0, 0.42, 0), 0x6b4a26));
    const mGeo = mergeGeometries(mparts, false);
    if (mGeo) {
      this.magnet = new THREE.Mesh(mGeo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.4 }));
      this.magnet.visible = false; this.magnet.castShadow = false;
      this.group.add(this.magnet);
    }
    this.haulMat = mats.unique({ color: 0x9fb6c4, roughness: 0.7 });
    this.haul = new THREE.Mesh(new THREE.BoxGeometry(1, 0.6, 1), this.haulMat);
    this.haul.visible = false; this.haul.castShadow = false;
    this.group.add(this.haul);
    const lg = new THREE.BufferGeometry();
    this.linePos = new THREE.BufferAttribute(new Float32Array(6), 3);
    lg.setAttribute('position', this.linePos);
    this.line = new THREE.Line(lg, new THREE.LineBasicMaterial({ color: 0xeeeeee, transparent: true, opacity: 0.8 }));
    this.line.visible = false; this.line.frustumCulled = false;
    this.group.add(this.line);
    const mkPed = (m: CharacterModel, x: number, z: number, ry: number) => { m.object.position.set(x, 0.24, z); m.object.rotation.y = ry; m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {}); this.group.add(m.object); this.peds.push(m); };
    const vendor = new CharacterModel(MODELS.woman); vendor.applyLook(randomLook('worker', true, () => 0.31)); mkPed(vendor, STALL_X - 1.2, STALL_Z + 0.6, 0.4);
    const customer = new CharacterModel(MODELS.man); customer.applyLook(randomLook('casual', false, () => 0.53)); mkPed(customer, 148, 398.5, -2.8);
    this.group.add(customer.object); this.peds.push(customer);
    props.add(this.group, 'neon', { x: STALL_X, y: 3.2, z: STALL_Z - 1.6, rotY: Math.PI, text: 'FISH', color: 0xff9f2e });
  }

  private buildHud() {
    const el = document.createElement('div');
    el.style.cssText = 'pointer-events:none;text-align:center;font:700 15px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;';
    const bar = document.createElement('div');
    bar.style.cssText = 'width:260px;height:14px;margin:0 auto 3px;border:1px solid rgba(255,255,255,.6);background:rgba(0,0,0,.55);border-radius:7px;overflow:hidden;display:none;';
    const fill = document.createElement('div');
    fill.style.cssText = 'height:100%;width:0%;background:#3cdc5a;';
    const sbar = document.createElement('div');
    sbar.style.cssText = 'width:260px;height:10px;margin:0 auto 3px;border:1px solid rgba(255,255,255,.6);background:rgba(0,0,0,.55);border-radius:5px;overflow:hidden;';
    const sfill = document.createElement('div');
    sfill.style.cssText = 'height:100%;width:100%;background:#35e0ff;';
    const txt = document.createElement('span');
    el.appendChild(sbar); sbar.appendChild(sfill); el.appendChild(bar); bar.appendChild(fill); el.appendChild(txt);
    this.game.hud.region('bc').appendChild(el);
    this.hudEl = el; this.hudFill = fill; this.hudText = txt; this.hudStrFill = sfill;
  }

  private setTensionHud() {
    if (!this.hudEl || !this.hudFill || !this.hudText) return;
    const p = this.game.player.position;
    const nearCast = (p.x - CAST_X) ** 2 + (p.z - CAST_Z) ** 2 < 900;
    const show = this.phase === 'hooked' || this.phase === 'landed' || (this.strength < 99.5 && nearCast);
    if (!show) {
      if (this.lastPct !== -2) { this.lastPct = -2; this.lastStr = -2; this.hudEl.style.display = 'none'; }
      return;
    }
    if (this.hudEl.style.display === 'none') this.hudEl.style.display = '';
    const sp = Math.max(0, Math.min(100, Math.round(this.strength)));
    if (sp !== this.lastStr && this.hudStrFill) { this.lastStr = sp; this.hudStrFill.style.width = `${sp}%`; this.hudStrFill.style.background = sp < 25 ? '#ff4433' : sp < 55 ? '#ffc833' : '#35e0ff'; }
    if (this.phase === 'idle' || this.phase === 'lost') {
      const t = `MAGNET ${sp}% - light crates first, then ride the fish scatter`;
      if (t !== this.lastHudText) { this.lastHudText = t; this.hudText.textContent = t; }
      return;
    }
    const pct = Math.max(0, Math.min(100, Math.round(this.tension)));
    if (pct !== this.lastPct) {
      this.lastPct = pct;
      this.hudFill.style.width = `${pct}%`;
      this.hudFill.style.background = pct >= SNAP_TENSION - 15 ? '#ff4433' : pct >= SAFE_TENSION ? '#ffc833' : '#3cdc5a';
    }
    const t = this.phase === 'landed'
      ? `HAUL LANDED - ${this.weight.toFixed(1)} kg, magnet ${sp}%${this.primed && this.haulKind === 'fish' ? ', LIGHT-FIRST BONUS READY' : ''} - sell at the crate`
      : `TENSION ${pct}% MAGNET ${sp}% - reel in bursts under ${SAFE_TENSION}%${this.chain ? `, SCATTER x${this.chain}` : ''}`;
    if (t !== this.lastHudText) { this.lastHudText = t; this.hudText.textContent = t; }
  }
  private drain(v: number) { this.strength = Math.max(0, this.strength - v); }
  private sellPay(): number {
    if (this.primed && this.haulKind === 'fish') return PAY.job * 2 + this.chain * PAY.petty;
    return this.weight <= 4 ? PAY.petty : this.weight <= 8 ? PAY.job : PAY.gig;
  }
  private scatter() {
    let n = 0;
    for (const f of this.fish) {
      if (n >= 6) break;
      const a = (n / 6) * Math.PI * 2 + Math.random() * 0.5;
      f.active = true; f.x = this.mx + Math.cos(a) * (1.5 + Math.random() * 1.5); f.z = this.mz + Math.sin(a) * (1.5 + Math.random() * 1.5);
      f.vx = Math.cos(a) * (1.6 + Math.random()); f.vz = Math.sin(a) * (1.6 + Math.random()); f.life = 7; f.yaw = a; n++;
    }
    if (n) this.game.hud.toast('FISH SCATTER!', 'Reel through the fleeing school to chain them');
  }
  private dropHaul(reason: string) {
    this.phase = 'idle'; this.weight = 0; this.tension = 0; this.chain = 0;
    this.haul.visible = false; this.magnet.visible = true; this.magnet.position.set(this.mx, 0.62, this.mz);
    this.game.hud.toast(reason, `Magnet faded to ${Math.round(this.strength)}% - recharge at the cast deck`);
  }
  private stepFish(d: number) {
    let any = false;
    for (let i = 0; i < this.fish.length; i++) {
      const f = this.fish[i]; if (!f.active) continue;
      any = true; f.life -= d; f.x += f.vx * d; f.z += f.vz * d;
      f.x = Math.max(WX0 + 1, Math.min(WX1 - 1, f.x)); f.z = Math.max(WZ0 + 1, Math.min(WZ1 - 1, f.z));
      if (this.phase === 'hooked' && (f.x - this.mx) ** 2 + (f.z - this.mz) ** 2 < 2.6) {
        f.active = false; this.chain++; this.weight += 1.2; this.drain(2); this.tension = Math.min(120, this.tension + 4);
        if (this.chain >= 2) this.game.hud.toast(`SCATTER CHAIN x${this.chain}`, '+1.2 kg each - ride it to the edge');
        _fishM.makeScale(0, 0, 0); this.fishBatch.setMatrixAt(i, _fishM); continue;
      }
      if (f.life <= 0) { f.active = false; _fishM.makeScale(0, 0, 0); this.fishBatch.setMatrixAt(i, _fishM); continue; }
      _fishQ.setFromAxisAngle(_fishUp, f.yaw);
      _fishM.compose(_fishP.set(f.x, 0.68, f.z), _fishQ, _fishS.set(0.6, 0.24, 0.3));
      this.fishBatch.setMatrixAt(i, _fishM);
    }
    if (!any && this.phase === 'hooked') return;
  }

  private play(path: string, pos: THREE.Vector3) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: pos }); } catch { /* no audio */ }
  }

  private castMagnet() {
    if (this.phase !== 'idle' && this.phase !== 'lost') return;
    if (!this.open()) { this.game.hud.toast('FISH MARKET CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (this.strength < MIN_CAST_STRENGTH) { this.game.hud.toast('MAGNET TOO WEAK', `Strength ${Math.round(this.strength)}% - wait at the deck to recharge`); return; }
    if (!this.hasMagnet) {
      if (this.game.player.cash < MAGNET_COST) { this.game.hud.toast('NOT ENOUGH CASH', `${MAGNET_COST} dollars for a replacement magnet`); return; }
      this.game.bus.emit('cash', { amount: -MAGNET_COST, reason: 'replacement magnet' });
      this.hasMagnet = true;
    }
    const p = this.game.player.position;
    this.flyFromX = p.x; this.flyFromZ = p.z;
    this.flyToX = WX0 + 3 + Math.random() * (WX1 - WX0 - 6);
    this.flyToZ = WZ0 + 4 + Math.random() * (WZ1 - WZ0 - 8);
    this.mx = this.flyFromX; this.mz = this.flyFromZ;
    this.flyT = 0; this.tension = 0; this.chain = 0;
    this.phase = 'flying';
    this.game.hud.toast(this.batchHauls === 0 ? 'MAGNET OUT - LIGHT FIRST' : 'MAGNET OUT', this.batchHauls === 0 ? 'A light crate primes the next fish for double' : 'Drag it along the bottom');
  }

  private reel() {
    if (this.phase !== 'hooked') return;
    const p = this.game.player.position;
    const dx = p.x - this.mx, dz = p.z - this.mz;
    const d = Math.hypot(dx, dz) || 1;
    const step = Math.min(3.2, d - 1.4);
    if (step > 0) { this.mx += (dx / d) * step; this.mz += (dz / d) * step; }
    this.tension += this.weight * 4.2;
    if (this.tension > 120) this.tension = 120;
    this.drain(3 + this.weight * 0.8);
    if (this.strength <= 0) { this.dropHaul('MAGNET FADED'); return; }
    const nd = Math.hypot(p.x - this.mx, p.z - this.mz);
    if (nd < 2.6) this.land();
  }

  private land() {
    if (this.tension >= SAFE_TENSION) {
      this.phase = 'idle'; this.tension = 0; this.weight = 0;
      this.haul.visible = false; this.magnet.visible = true;
      this.magnet.position.set(this.mx, 0.62, this.mz);
      this.game.hud.toast('HAUL WRIGGLED FREE', `Tension was ${Math.round(this.tension)}% - land it under ${SAFE_TENSION}%`);
      return;
    }
    this.phase = 'landed';
    this.haul.visible = true;
    this.haul.position.set(this.mx, 0.4, this.mz);
    this.magnet.visible = false; this.line.visible = false;
    this.crateRing.setVisible(true);
    this.game.hud.toast('HAUL LANDED', `${this.weight.toFixed(1)} kg - take it to the crate`);
    this.game.bus.emit('mission', { kind: 'objective', id: 'magnet-fish-market', text: 'Sell the haul at the crate' });
  }

  private sell() {
    if (this.phase !== 'landed') return;
    const pay = this.sellPay();
    const bonus = this.primed && this.haulKind === 'fish';
    this.game.bus.emit('cash', { amount: pay, reason: 'magnet haul sale' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'magnet-fish-market', text: `Haul sold - +${pay} dollars` });
    this.game.hud.toast(bonus ? 'LIGHT-FIRST BONUS!' : 'HAUL SOLD', `+${pay} dollars for ${this.weight.toFixed(1)} kg${this.chain ? `, scatter x${this.chain}` : ''}`);
    this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', new THREE.Vector3(CRATE_X, 1, CRATE_Z));
    this.phase = 'idle'; this.weight = 0; this.tension = 0; this.chain = 0; this.sold++; this.batchHauls++;
    if (bonus) this.primed = false;
    if (this.batchHauls >= 3) { this.batchHauls = 0; this.primed = false; this.strength = MAX_STRENGTH; this.game.hud.toast('BATCH DONE', 'Fresh magnet charge - light crates first again'); }
    this.haul.visible = false; this.crateRing.setVisible(false);
  }

  private snapLine() {
    this.phase = 'lost'; this.hasMagnet = false; this.weight = 0; this.tension = 0;
    this.magnet.visible = false; this.haul.visible = false; this.line.visible = false;
    this.game.hud.toast('LINE SNAPPED', `Magnet lost - replacement ${MAGNET_COST} dollars`);
  }

  start() { if (this.open() && !this.game.player.vehicle) this.castMagnet(); }
  stop() {
    this.phase = 'idle'; this.tension = 0; this.weight = 0; this.chain = 0; this.primed = false; this.batchHauls = 0; this.strength = MAX_STRENGTH;
    for (const f of this.fish) f.active = false;
    this.magnet.visible = false; this.haul.visible = false; this.line.visible = false;
    this.crateRing.setVisible(false);
  }
  busy(): boolean { return this.phase === 'flying' || this.phase === 'soaking' || this.phase === 'hooked' || this.phase === 'landed'; }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setTensionHud(); return; }
    if (this.phase === 'idle' || this.phase === 'lost') this.strength = Math.min(MAX_STRENGTH, this.strength + 6 * d);
    else if (this.phase === 'landed') this.strength = Math.min(MAX_STRENGTH, this.strength + 2 * d);
    this.stepFish(d);
    if (this.waterMat) this.waterMat.emissiveIntensity = 0.3 + Math.sin(this.game.time * 1.4) * 0.12;
    if (this.water) this.water.position.y = 0.62 + Math.sin(this.game.time * 0.9) * 0.02;
    for (let i = 0; i < this.ripState.length; i++) {
      const r = this.ripState[i];
      r.z += d * 0.45; if (r.z > WZ1 - 3) r.z = WZ0 + 3;
      const s = 0.8 + Math.sin(this.game.time * 2 + r.ph) * 0.35;
      _rippleM.makeTranslation(r.x, 0.68, r.z);
      this.ripples.setMatrixAt(i, _rippleM);
      this.ripples.setColorAt(i, _rippleC.setHex(Math.sin(this.game.time * 2 + r.ph) > 0.4 ? 0xd8f4ff : 0x6fb6cc));
    }
    this.ripples.instanceMatrix.needsUpdate = true;
    this.ripples.instanceColor.needsUpdate = true;
    for (const ped of this.peds) if ((cam.x - ped.object.position.x) ** 2 + (cam.z - ped.object.position.z) ** 2 < 120 * 120) ped.update(d);
    if (this.phase === 'hooked' || this.phase === 'landed') this.setTensionHud(); else this.setTensionHud();
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const inter = (this.game as any).interact;
    if (onFoot && inter?.offer) {
      if (this.phase === 'idle' || this.phase === 'lost') {
        const dist = Math.hypot(p.x - CAST_X, p.z - CAST_Z);
        if (dist < 5) {
          inter.offer({
            id: 'magnet-cast', x: CAST_X, y: 1, z: CAST_Z, r: 4.5, priority: 4,
            hold: this.open() && this.hasMagnet ? 0.6 : 0,
            label: !this.open() ? `Fish market closed - opens ${OPEN_H}:00` : this.hasMagnet ? `Cast the magnet - strength ${Math.round(this.strength)}% (light first)` : `Buy a magnet - ${MAGNET_COST} dollars`,
            act: () => this.castMagnet(),
          });
        }
      } else if (this.phase === 'hooked') {
        const dist = Math.hypot(p.x - this.mx, p.z - this.mz);
        if (dist < 6) {
          inter.offer({
            id: 'magnet-reel', x: this.mx, y: 1, z: this.mz, r: 6, priority: 5, hold: 0.55,
            label: `Hold to reel - ${this.weight.toFixed(1)} kg, tension ${Math.round(this.tension)}%`,
            act: () => this.reel(),
          });
        }
      } else if (this.phase === 'landed') {
        const dist = Math.hypot(p.x - CRATE_X, p.z - CRATE_Z);
        if (dist < 5) {
          inter.offer({
            id: 'magnet-sell', x: CRATE_X, y: 1, z: CRATE_Z, r: 4.5, priority: 5, hold: 1,
            label: `Sell ${this.weight.toFixed(1)} kg haul - ${this.sellPay()} dollars${this.primed && this.haulKind === 'fish' ? ' (light-first double)' : ''}`,
            act: () => this.sell(),
          });
        }
      }
    }
    if (this.phase === 'idle' || this.phase === 'lost') { this.blip.x = CAST_X; this.blip.z = CAST_Z; this.blip.color = this.open() ? '#ff9f2e' : '#888888'; }
    else if (this.phase === 'hooked') { this.blip.x = this.mx; this.blip.z = this.mz; this.blip.color = '#ff4433'; }
    else if (this.phase === 'landed') { this.blip.x = CRATE_X; this.blip.z = CRATE_Z; this.blip.color = '#3cdc5a'; }
    else { this.blip.x = this.mx; this.blip.z = this.mz; this.blip.color = '#ff9f2e'; }
    this.game.frameBlips.push(this.blip);
    this.castRing.set(CAST_X, 0.46, CAST_Z, this.phase === 'idle' && this.open() ? 2.2 + Math.sin(this.game.time * 3) * 0.25 : 2.2);
    this.castRing.setVisible(this.phase === 'idle' || this.phase === 'lost');

    if (this.phase === 'flying') {
      this.flyT += d / 0.7;
      const t = Math.min(1, this.flyT);
      this.mx = this.flyFromX + (this.flyToX - this.flyFromX) * t;
      this.mz = this.flyFromZ + (this.flyToZ - this.flyFromZ) * t;
      this.magnet.visible = true;
      this.magnet.position.set(this.mx, 1.2 + Math.sin(t * Math.PI) * 3.2, this.mz);
      this.line.visible = true;
      if (t >= 1) {
        this.phase = 'soaking'; this.soakT = 1.2 + Math.random() * 1.3;
        this.magnet.position.set(this.mx, 0.62, this.mz);
        this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', new THREE.Vector3(this.mx, 1, this.mz));
      }
    } else if (this.phase === 'soaking') {
      this.soakT -= d;
      this.magnet.visible = true;
      this.magnet.position.set(this.mx, 0.62, this.mz);
      this.line.visible = true;
      if (this.soakT <= 0) {
        const first = this.batchHauls === 0 && !this.primed;
        const roll = Math.random();
        this.haulKind = (first && roll < 0.45) || (!first && roll < 0.15) ? 'crate' : 'fish';
        this.weight = this.haulKind === 'crate' ? 1.8 + Math.random() * 1.4 : roll < 0.55 ? 4.5 + Math.random() * 2.5 : 8.5 + Math.random() * 4;
        this.drain(this.haulKind === 'crate' ? 8 : 14 + this.weight * 1.5);
        this.phase = 'hooked'; this.tension = 12;
        this.haul.visible = true;
        this.haulMat.color.setHex(this.haulKind === 'crate' ? 0xa87c3f : 0x9fb6c4);
        this.haul.scale.set(0.6 + this.weight * 0.09, 0.4 + this.weight * 0.05, 0.6 + this.weight * 0.09);
        if (this.haulKind === 'crate' && first) { this.primed = true; this.game.hud.toast('LIGHT CRATE FIRST!', 'Magnet primed - the next fish pays double'); }
        else if (this.haulKind === 'crate') this.game.hud.toast('LIGHT CRATE', `${this.weight.toFixed(1)} kg - cheap on the magnet`);
        else { this.game.hud.toast('SOMETHING BITES', `${this.weight.toFixed(1)} kg on the line - reel in bursts, ride the scatter`); this.scatter(); }
      }
    } else if (this.phase === 'hooked') {
      this.mx += Math.sin(this.game.time * 0.8) * 0.25 * d;
      this.mz -= 0.55 * d;
      if (this.mx < WX0 + 1) this.mx = WX0 + 1; if (this.mx > WX1 - 1) this.mx = WX1 - 1;
      if (this.mz < WZ0 + 1) this.mz = WZ0 + 1; if (this.mz > WZ1 - 1) this.mz = WZ1 - 1;
      const dist = Math.hypot(p.x - this.mx, p.z - this.mz);
      if (dist > 10) this.tension += 6 * d; else if (dist < 5) this.tension -= 12 * d;
      if (this.tension < 0) this.tension = 0;
      this.magnet.visible = true;
      this.magnet.position.set(this.mx, 0.62, this.mz);
      const ms = 0.75 + 0.35 * (this.strength / MAX_STRENGTH); this.magnet.scale.setScalar(ms);
      this.haul.visible = true;
      this.haul.position.set(this.mx + 0.5, 0.35, this.mz + 0.3);
      this.haul.rotation.y += d * 1.2;
      this.line.visible = true;
      this.acc1 += d;
      if (this.acc1 >= 1) { this.acc1 = 0; if (this.tension >= SNAP_TENSION) this.snapLine(); }
    } else if (this.phase === 'landed') {
      this.line.visible = false;
    } else {
      this.magnet.visible = false;
      this.line.visible = false;
    }
    if (this.line.visible) {
      const arr = this.linePos.array as Float32Array;
      const hx = p.x, hz = p.z;
      if (hx !== this.lineLastX || hz !== this.lineLastZ || arr[3] !== this.mx || arr[5] !== this.mz) {
        arr[0] = hx; arr[1] = 1.3; arr[2] = hz; arr[3] = this.mx; arr[4] = 0.62; arr[5] = this.mz;
        this.linePos.needsUpdate = true;
      }
      this.lineLastX = hx; this.lineLastZ = hz;
    }
  }

  debug() {
    return { active: this.phase !== 'idle', visible: this.group.visible, phase: this.phase, hasMagnet: this.hasMagnet, tension: Math.round(this.tension), weight: Math.round(this.weight * 10) / 10, strength: Math.round(this.strength), haulKind: this.haulKind, chain: this.chain, primed: this.primed, batchHauls: this.batchHauls, scatter: this.fish.filter((f) => f.active).length, sold: this.sold, open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    if (this.line) { this.line.geometry.dispose(); (this.line.material as THREE.Material).dispose(); }
    this.waterMat?.dispose();
    this.haulMat?.dispose();
    this.ripples?.dispose();
    this.fishBatch?.dispose();
    for (const h of this.handles) h.remove();
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* gone */ } }
    this.castRing?.remove(); this.crateRing?.remove();
    this.hudEl?.remove();
    delete (this.game as any).magnetFishMarket;
  }
}
