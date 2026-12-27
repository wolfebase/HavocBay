import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props, type PropKind } from '../render/PropKit';
import type { TextPanel } from '../render/PropKitModels';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';

const CX = 124, CZ = 12, NEAR = 300;
const GREEN = 0x2f8f5b, GOLD = 0xd8a832, STONE = 0x9a958a;

interface Ped { hx: number; hz: number; x: number; z: number; yaw: number; state: number; t: number; vx: number; vz: number; }

const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const _up = new THREE.Vector3(0, 1, 0);

function tinted(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  _c.setHex(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
function part(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) geo.rotateX(rx); if (ry) geo.rotateY(ry); if (rz) geo.rotateZ(rz);
  geo.translate(x, y, z);
  parts.push(tinted(geo, hex));
}

export class CrownSandwichFlock implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private stallGroup = new THREE.Group();
  private batch!: InstBatch;
  private vendor: CharacterModel;
  private peds: Ped[] = [];
  private edgeRingA: ReturnType<typeof inst.add>;
  private edgeRingB: ReturnType<typeof inst.add>;
  private stallRing: ReturnType<typeof inst.add>;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private liveT = 0;
  private liveDur = 75;
  private nextAuto = 4;
  private tip = 0;
  private chainAcc = 0;
  private chainFromEdge = false;
  private chainDone = false;
  private cleanStarts = 0;
  private started = false;
  // the only materials this file creates: standing (shared by the tipping stall and the merged kerb), glow, sign atlas
  private standingMat = mats.std({ vertexColors: true, roughness: 0.8 });
  private signMat: THREE.MeshStandardMaterial | null = null;
  private signTex: THREE.CanvasTexture | null = null;
  private lastRingState = -1;
  private lastRingScale = 0;
  private lastTipRot = NaN;
  private lastVendorX = NaN;
  private lastPedX = new Float32Array(6).fill(NaN);
  private lastPedZ = new Float32Array(6).fill(NaN);
  private lastPedYaw = new Float32Array(6).fill(NaN);

  constructor(private game: Game) {
    (game as any).crownSandwichFlock = this;
    this.group.name = 'crown-sandwich-flock';
    this.game.gfx.scene.add(this.group);
    this.buildStall();
    this.buildKerb();
    this.edgeRingA = inst.add('ring', { x: 118, y: 0.06, z: 10.6, scale: 1.4, color: GOLD, owner: this.group });
    this.edgeRingB = inst.add('ring', { x: 130, y: 0.06, z: 10.6, scale: 1.4, color: GOLD, owner: this.group });
    this.stallRing = inst.add('ringThin', { x: CX, y: 0.06, z: CZ, scale: 3.4, color: GREEN, owner: this.group });
    this.batch = inst.batch('sphere', 6, { owner: this.group });
    const tints = [GREEN, GOLD, STONE, 0x3a6ea5, GREEN, 0xb5543a];
    for (let i = 0; i < 6; i++) {
      const hx = 118 + i * 2.4;
      this.peds.push({ hx, hz: 10.6, x: hx, z: 10.6, yaw: Math.PI, state: 0, t: 0, vx: 0, vz: 0 });
      this.batch.setColorAt(i, _c.setHex(tints[i]));
    }
    this.vendor = new CharacterModel(MODELS['woman'] ?? MODELS['man']);
    this.vendor.applyLook(randomLook('worker', true, () => 0.37));
    this.vendor.object.position.set(125.6, 0, 12.6);
    this.vendor.object.rotation.y = Math.PI;
    this.vendor.whenReady.then(() => this.vendor.play('idle', 0)).catch(() => {});
    this.group.add(this.vendor.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.resetPeds();
  }

  // Standing kerb props: lit+metal cloned, transformed and merged into ONE vertex-colour mesh,
  // glow into one more; text boards into one atlas mesh. The tipping stall keeps its own mesh
  // (it rotates) but shares standingMat, so the file still uses only 3 materials.
  private buildKerb() {
    const specs: { kind: PropKind; x: number; z: number; rotY?: number; color?: number; text?: string }[] = [
      { kind: 'sign', x: 119.5, z: 11.2, rotY: Math.PI, text: 'CROWN\nSANDWICHES', color: GOLD },
      { kind: 'lamp', x: 129.5, z: 11.2 },
      { kind: 'stall', x: 131.5, z: 13.5, rotY: Math.PI, text: 'SOUPS', color: GREEN },
      { kind: 'cones', x: 116.5, z: 13.5, rotY: Math.PI / 2, color: GOLD },
    ];
    const standing: THREE.BufferGeometry[] = [];
    const glowParts: THREE.BufferGeometry[] = [];
    const signs: { text: string; color: number; panel: TextPanel; place: THREE.Matrix4 }[] = [];
    for (const s of specs) {
      const b = props.geometry(s.kind, s.color);
      const place = new THREE.Matrix4().compose(_v.set(s.x, 0, s.z), _q.setFromAxisAngle(_up, s.rotY ?? 0), _s.set(1, 1, 1));
      for (const k of ['lit', 'metal'] as const) {
        const src = b[k]; if (!src) continue;
        const g = src.clone(); g.applyMatrix4(place); standing.push(g);
      }
      if (b.glow) { const g = b.glow.clone(); g.applyMatrix4(place); glowParts.push(g); }
      if (s.text) for (const p of b.panels) signs.push({ text: s.text, color: s.color ?? GOLD, panel: p, place: place.clone() });
    }
    const addMesh = (parts: THREE.BufferGeometry[], mat: THREE.Material, cast: boolean) => {
      if (!parts.length) return;
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = cast; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    addMesh(standing, this.standingMat, true);
    addMesh(glowParts, mats.basic({ vertexColors: true }), false);
    if (!signs.length) return;
    const SCALE = 140;
    const cells = signs.map((s) => ({ ...s, w: Math.max(8, Math.round(s.panel.w * SCALE)), h: Math.max(8, Math.round(s.panel.h * SCALE)), y: 0 }));
    let totalH = 0; for (const c of cells) { c.y = totalH; totalH += c.h; }
    const cv = document.createElement('canvas'); cv.width = Math.max(...cells.map((c) => c.w)); cv.height = totalH;
    const ctx = cv.getContext('2d')!;
    const css = (c: number, k = 1) => `rgb(${Math.min(255, Math.round(((c >> 16) & 255) * k))},${Math.min(255, Math.round(((c >> 8) & 255) * k))},${Math.min(255, Math.round((c & 255) * k))})`;
    for (const c of cells) {
      const neon = c.panel.look === 'neon';
      if (neon) ctx.fillStyle = '#0a0b10'; else { const g = ctx.createLinearGradient(0, c.y, 0, c.y + c.h); g.addColorStop(0, '#fbf3df'); g.addColorStop(1, '#eddcb8'); ctx.fillStyle = g; }
      ctx.fillRect(0, c.y, c.w, c.h);
      if (!neon) { ctx.strokeStyle = css(c.color, 0.8); ctx.lineWidth = 5; ctx.strokeRect(4, c.y + 4, c.w - 8, c.h - 8); }
      const lines = c.text.toUpperCase().split('\n');
      let size = Math.min(c.h * 0.74 / lines.length, 220);
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const widest = () => Math.max(...lines.map((l) => { ctx.font = `700 ${size}px "Bebas Neue", Rajdhani, sans-serif`; return ctx.measureText(l).width; }));
      while (size > 14 && widest() > c.w - 52) size -= 3;
      ctx.font = `700 ${size}px "Bebas Neue", Rajdhani, sans-serif`;
      lines.forEach((l, i) => {
        const y = c.y + c.h / 2 + (i - (lines.length - 1) / 2) * size * 1.04;
        if (neon) { ctx.lineJoin = 'round'; ctx.shadowColor = css(c.color); ctx.shadowBlur = 16; ctx.strokeStyle = css(c.color, 0.9); ctx.lineWidth = Math.max(3, size * 0.055); ctx.strokeText(l, c.w / 2, y); ctx.shadowBlur = 0; ctx.strokeStyle = '#ffeef6'; ctx.lineWidth = Math.max(1.2, size * 0.016); ctx.strokeText(l, c.w / 2, y); }
        else { ctx.fillStyle = css(c.color, 0.55); ctx.fillText(l, c.w / 2, y); }
      });
    }
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    this.signTex = tex;
    this.signMat = mats.unique({ map: tex, emissive: 0xffffff, emissiveIntensity: 0.6, roughness: 0.6 });
    this.signMat.emissiveMap = tex; this.signMat.needsUpdate = true;
    const parts: THREE.BufferGeometry[] = [];
    for (const c of cells) {
      const p = c.panel, g = new THREE.PlaneGeometry(p.w, p.h), uv = g.attributes.uv;
      const vTop = 1 - c.y / totalH, vBot = 1 - (c.y + c.h) / totalH;
      uv.setXY(0, 0, vTop); uv.setXY(1, 1, vTop); uv.setXY(2, 0, vBot); uv.setXY(3, 1, vBot);
      g.applyMatrix4(new THREE.Matrix4().makeRotationY(p.ry).setPosition(p.x, p.y, p.z));
      g.applyMatrix4(c.place);
      parts.push(g);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, this.signMat);
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildStall() {
    const p: THREE.BufferGeometry[] = [];
    part(p, new THREE.BoxGeometry(3.4, 0.35, 1.6), STONE, 0, 0.55, 0); // counter
    part(p, new THREE.BoxGeometry(3.6, 0.14, 1.8), GOLD, 0, 0.82, 0); // counter top
    part(p, new THREE.BoxGeometry(3.4, 0.9, 1.4), GREEN, 0, 0.25, 0); // base
    part(p, new THREE.BoxGeometry(0.12, 2.2, 0.12), STONE, -1.6, 1.4, -0.7);
    part(p, new THREE.BoxGeometry(0.12, 2.2, 0.12), STONE, 1.6, 1.4, -0.7);
    part(p, new THREE.BoxGeometry(0.12, 2.2, 0.12), STONE, -1.6, 1.4, 0.7);
    part(p, new THREE.BoxGeometry(0.12, 2.2, 0.12), STONE, 1.6, 1.4, 0.7);
    part(p, new THREE.BoxGeometry(3.8, 0.12, 2.0), GREEN, 0, 2.55, 0); // canopy
    part(p, new THREE.BoxGeometry(3.8, 0.08, 0.5), GOLD, 0, 2.44, 1.0); // gold trim
    part(p, new THREE.BoxGeometry(0.7, 0.3, 0.45), 0xe8dcc0, -1.0, 1.0, 0.1); // sandwiches
    part(p, new THREE.BoxGeometry(0.7, 0.3, 0.45), 0xc95f3a, 0.1, 1.0, 0.1);
    part(p, new THREE.BoxGeometry(0.6, 0.25, 0.4), 0x6aa84f, 1.0, 1.0, 0.1);
    part(p, new THREE.BoxGeometry(0.8, 0.5, 0.8), STONE, -2.2, 0.25, 0.4); // crate
    part(p, new THREE.BoxGeometry(0.7, 0.4, 0.7), GOLD, 2.2, 0.2, -0.3);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, this.standingMat);
    mesh.castShadow = true; mesh.receiveShadow = true;
    this.stallGroup.add(mesh);
    this.stallGroup.position.set(CX, 0, CZ);
    this.stallGroup.rotation.y = Math.PI;
    this.group.add(this.stallGroup);
  }

  private resetPeds() {
    for (const ped of this.peds) { ped.x = ped.hx; ped.z = ped.hz; ped.state = 0; ped.t = 0; ped.vx = 0; ped.vz = 0; }
  }

  private startTip(auto: boolean) {
    if (this.live) return;
    this.live = true;
    this.liveDur = 60 + Math.random() * 30;
    this.liveT = this.liveDur;
    this.started = true;
    this.chainFromEdge = false;
    this.chainDone = false;
    this.resetPeds();
    const first = this.peds[0];
    this.startle(first, -1);
    this.game.hud.toast('STALL TIPPING', 'The crowd is scattering');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.5, position: _v.set(CX, 1, CZ) });
    (this.game as any).pedestrians?.scare?.(_v.set(CX, 1, CZ), 18);
  }

  private startle(ped: Ped, from: number) {
    if (ped.state !== 0) return;
    ped.state = 1; ped.t = 0.35;
    const dir = ped.hx < CX ? -1 : 1;
    ped.vx = dir * 2.2 + (from < 0 ? -1.2 : from > 0 ? 1.2 : 0);
    ped.vz = 2.6;
  }

  private startChainAt(idx: number) {
    if (this.peds.every((p) => p.state !== 0)) return;
    const edge = idx === 0 || idx === 5;
    this.chainFromEdge = edge;
    this.chainDone = false;
    if (!this.live) { this.live = true; this.liveDur = 20; this.liveT = 20; }
    else this.liveT = Math.max(this.liveT, 12);
    this.startle(this.peds[idx], idx === 0 ? -1 : idx === 5 ? 1 : 0);
    if (edge) {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'sandwich chain start' });
      this.game.hud.toast('CHAIN STARTED', `+${PAY.petty} dollars`);
    } else {
      this.game.hud.toast('MID-CHAIN', 'Slower start, no cash');
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.4, position: _v.set(this.peds[idx].x, 1, this.peds[idx].z) });
  }

  private chainStep() {
    for (let i = 0; i < this.peds.length; i++) {
      const ped = this.peds[i];
      if (ped.state === 1) {
        ped.t -= 0.1;
        if (ped.t <= 0) ped.state = 2;
      }
      if (ped.state === 2) {
        for (let j = 0; j < this.peds.length; j++) {
          if (j === i) continue;
          const o = this.peds[j];
          if (o.state === 0 && (o.x - ped.x) ** 2 + (o.z - ped.z) ** 2 < 6.25) this.startle(o, ped.hx < CX ? -1 : 1);
        }
      }
    }
    if (!this.chainDone && this.peds.every((p) => p.state !== 0)) {
      this.chainDone = true;
      if (this.chainFromEdge) {
        this.cleanStarts++;
        this.game.hud.toast('FULL CHAIN', `Chain ${this.cleanStarts} of 6 clean`);
        if (this.cleanStarts % 6 === 0) {
          this.game.bus.emit('cash', { amount: PAY.job, reason: 'six clean sandwich chains' });
          this.game.hud.toast('SIX CLEAN CHAINS', `+${PAY.job} dollars`);
        }
      }
    }
  }

  busy() { return this.live; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      // far: never hide anything within 60 m of the player ride, even if the camera lags
      const ride = this.game.player.vehicle?.position ?? (this.game as any).flying?.position;
      const rideNear = !!ride && (ride.x - CX) ** 2 + (ride.z - CZ) ** 2 < 60 * 60;
      if (rideNear) { if (!this.group.visible) this.group.visible = true; }
      else if (this.group.visible) { this.group.visible = false; this.setHud(''); }
      return;
    }
    if (!this.group.visible) this.group.visible = true;
    const d = Math.min(dt, 0.05);
    // auto tip: every 6 real minutes, 11:00-19:00 (first one 4 s in so the stall tips on arrival)
    if (!this.live && this.game.time >= this.nextAuto) {
      this.nextAuto = this.game.time + 360;
      const h = this.game.gfx.timeOfDay;
      if (h >= 11 && h < 19) this.startTip(true);
    }
    if (this.live) {
      this.liveT -= d;
      const want = this.liveT < this.liveDur - 0.6 ? 1 : 0;
      this.tip += (want - this.tip) * Math.min(1, d * 4);
      if (this.liveT <= 0) { this.live = false; this.resetPeds(); this.setHud(''); }
      this.game.frameBlips.push(this.blip);
    }
    const tipRot = -this.tip * 0.55;
    if (tipRot !== this.lastTipRot) { this.lastTipRot = tipRot; this.stallGroup.rotation.x = tipRot; }
    if ((this.live ? 1 : 0) !== this.lastRingState) {
      this.lastRingState = this.live ? 1 : 0;
      this.stallRing.setVisible(this.live);
      this.edgeRingA.setVisible(!this.live);
      this.edgeRingB.setVisible(!this.live);
    }
    if (this.live) {
      const scale = 3.4 + Math.sin(this.game.time * 3) * 0.2;
      if (Math.abs(scale - this.lastRingScale) > 0.001) { this.lastRingScale = scale; this.stallRing.set(CX, 0.06, CZ, scale); }
    }
    // chain propagation: 10 Hz, only while a scatter is live
    if (this.peds.some((p) => p.state === 1 || p.state === 2)) {
      this.chainAcc += d;
      if (this.chainAcc >= 0.1) { this.chainAcc = 0; this.chainStep(); }
    }
    // move the crowd markers
    for (let i = 0; i < this.peds.length; i++) {
      const ped = this.peds[i];
      if (ped.state === 2) {
        ped.x += ped.vx * d; ped.z += ped.vz * d;
        ped.vx *= 1 - d * 1.2; ped.vz *= 1 - d * 1.2;
        ped.yaw = Math.atan2(ped.vx, ped.vz);
        ped.t += d;
        if (ped.t > 4) { ped.state = 3; ped.t = 0; }
      } else if (ped.state === 3) {
        ped.x += (ped.hx - ped.x) * Math.min(1, d * 2);
        ped.z += (ped.hz - ped.z) * Math.min(1, d * 2);
        if (ped.t > 0.6) ped.state = 0;
        ped.t += d;
      }
      if (Math.abs(ped.x - this.lastPedX[i]) > 0.001 || Math.abs(ped.z - this.lastPedZ[i]) > 0.001 || Math.abs(ped.yaw - this.lastPedYaw[i]) > 0.001) {
        this.lastPedX[i] = ped.x; this.lastPedZ[i] = ped.z; this.lastPedYaw[i] = ped.yaw;
        _v.set(ped.x, 0.95, ped.z);
        _q.setFromAxisAngle(_up, ped.yaw);
        _s.set(0.42, 0.95, 0.42);
        _m.compose(_v, _q, _s);
        this.batch.setMatrixAt(i, _m);
      }
    }
    // vendor steps back while the stall tips
    const vx = this.live ? 126.6 : 125.6;
    const nx = this.vendor.object.position.x + (vx - this.vendor.object.position.x) * Math.min(1, d * 3);
    if (Math.abs(nx - this.lastVendorX) > 0.001) { this.lastVendorX = nx; this.vendor.object.position.x = nx; }
    if (dx * dx + dz * dz < 120 * 120) this.vendor.update(d);
    // one join offer: edge = hold 1 s for petty cash, mid-chain = hold 10 s
    if (!this.game.player.vehicle && !this.game.dead && this.peds.some((p) => p.state === 0)) {
      const p = this.game.player.position;
      let best = -1, bestD = 12.25;
      for (let i = 0; i < this.peds.length; i++) {
        const dd = (p.x - this.peds[i].hx) ** 2 + (p.z - this.peds[i].hz) ** 2;
        if (dd < bestD) { bestD = dd; best = i; }
      }
      if (best >= 0) {
        const edge = best === 0 || best === 5;
        (this.game as any).interact?.offer({
          id: 'crown-sandwich-chain', x: this.peds[best].hx, y: 1, z: this.peds[best].hz, r: 4, priority: 3,
          label: edge ? `Start the sandwich chain - ${PAY.petty} dollars` : 'Start mid-chain - slow going',
          hold: edge ? 1 : 10,
          act: () => this.startChainAt(best),
        });
      }
    }
    if (this.live) this.setHud(`SANDWICH CHAIN - ${Math.ceil(this.liveT)}s left, ${this.peds.filter((p) => p.state === 0).length} still calm`);
    else if (this.peds.some((p) => p.state === 0)) this.setHud('Stand at a chain edge to start a scatter');
    else this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.live || this.peds.some((p) => p.state !== 0), visible: this.group.visible, cleanStarts: this.cleanStarts, scattered: this.peds.filter((p) => p.state === 2).length, started: this.started };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.batch.dispose();
    this.signTex?.dispose(); this.signTex = null;
    this.signMat?.dispose(); this.signMat = null;
    this.edgeRingA.remove(); this.edgeRingB.remove(); this.stallRing.remove();
    this.hud?.remove();
    delete (this.game as any).crownSandwichFlock;
  }
}
