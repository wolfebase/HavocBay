import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props, type PropKind } from '../render/PropKit';
import type { TextPanel } from '../render/PropKitModels';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

// Harvest Balance Load (S2226): the fun is a cart that leans against your
// load - every crate shifts the balance, so you alternate heavy and light
// crates left and right to keep it level, and a cart tipped past 20 degrees
// spills. On a gentle east slope at (900, 395), 08:00-16:00: stack 4
// balanced loads (4 crates each) in 5 minutes for PAY.job. A spill or a
// heavy-side tip costs 10 s. One offer, one tilting cart, one crate batch,
// one blip; balance checks run at 10 Hz only while a load is live.
const CX = 900, CZ = 395;            // stall / offer point
const CART_X = 906, CART_Z = 395;   // tilting cart, 6 m east of the stall
const TRUCK_X = 914, TRUCK_Z = 387; // parked harvest truck
const YAW = Math.PI / 2;            // cart faces east (+z local -> +x world)
const NEAR = 300;
const OPEN_H = 8, CLOSE_H = 16;
const RUN_S = 300, NEED = 4, PER_LOAD = 4, TIP_DEG = 20;
const HEAVY = 2, LIGHT = 1;
const HEAVY_COL = 0x7a4a22, LIGHT_COL = 0xd8c49a;

const _col = new THREE.Color();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _yAxis = new THREE.Vector3(0, 1, 0);
const _zAxis = new THREE.Vector3(0, 0, 1);
const _rollQ = new THREE.Quaternion();

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _col.setHex(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _col.r; arr[i * 3 + 1] = _col.g; arr[i * 3 + 2] = _col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class HarvestBalanceLoad implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private cartGroup = new THREE.Group();   // tilts with the load; crates sit on it
  private disposed = false;
  private running = false;
  private timeLeft = RUN_S;
  private loadsDone = 0;
  private stack: number[] = [];           // per placed crate: +weight left / -weight right (side * w)
  private seq: number[] = [];             // weights to place this load, shuffled [H,H,L,L]
  private seqIdx = 0;
  private net = 0;                        // signed moment, heavy = 2, light = 1
  private lean = 0; private leanV = 0;    // degrees, spring toward net * 6.5
  private shownLean = 99;
  private lastPlaceT = -99; private lastHeavy = false;
  private checkAcc = 0;
  private truck: Vehicle | null = null;
  private crates: InstBatch | null = null;
  private preview: InstHandle | null = null;
  private ring: InstHandle | null = null;
  private blip: Blip = { x: CART_X, z: CART_Z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  // Merged dressing: one shared vertex-colour material for all standing parts
  // (cart included), one for glow, one unique sign-atlas material = 3 total.
  private matStatic = mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.15 });
  private matGlow = mats.basic({ vertexColors: true });
  private signTex: THREE.CanvasTexture | null = null;
  private signMat: THREE.MeshStandardMaterial | null = null;
  private cartGround = 0;
  private shownCartLean = 99;
  private previewShown = false;
  private previewCol = -1;
  private ringCol = -1;

  constructor(private game: Game) {
    (game as any).harvestBalanceLoad = this;
    this.group.name = 'harvest-balance-load';
    this.group.add(this.cartGroup);
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    this.buildCart();
    this.buildCrates();
    this.spawnTruck();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 2.4;
  }
  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private nextWeight(): number { return this.seq[this.seqIdx] ?? LIGHT; }

  private buildDressing() {
    // Every standing prop merges into ONE mesh (lit + metal, shared vertex-colour
    // material) and every glow part into ONE mesh; the two HARVEST boards share a
    // single sign-atlas texture/material. Same places, colours and ground as before.
    const specs: { kind: PropKind; x: number; y: number; z: number; rotY?: number; color?: number; text?: string }[] = [
      { kind: 'stall', x: CX, y: this.ground(CX, CZ), z: CZ, rotY: -Math.PI / 2, text: 'HARVEST', color: 0x3fae5a },
      { kind: 'neon', x: CX, y: this.ground(CX, CZ - 3) + 3.4, z: CZ - 3, rotY: -Math.PI / 2, text: 'HARVEST', color: 0xffc832 },
      { kind: 'crates', x: CX - 3, y: this.ground(CX - 3, CZ + 3), z: CZ + 3, rotY: 0.3, color: 0x8a5a3a },
      { kind: 'pallets', x: CART_X - 3, y: this.ground(CART_X - 3, CZ + 3), z: CZ + 3, rotY: -0.2, color: 0x8a5a3a },
      { kind: 'barrels', x: CART_X + 3, y: this.ground(CART_X + 3, CZ + 4), z: CZ + 4, rotY: 0.2, color: 0xd8322a },
      { kind: 'lamp', x: CX + 2, y: this.ground(CX + 2, CZ - 5), z: CZ - 5, color: 0xffd23f },
      { kind: 'bench', x: CX - 4, y: this.ground(CX - 4, CZ - 4), z: CZ - 4, rotY: 0.4, color: 0x3fae5a },
    ];
    const staticParts: THREE.BufferGeometry[] = [];
    const glowParts: THREE.BufferGeometry[] = [];
    const signs: { text: string; color: number; panel: TextPanel; place: THREE.Matrix4 }[] = [];
    for (const s of specs) {
      const b = props.geometry(s.kind, s.color);
      const place = new THREE.Matrix4().compose(new THREE.Vector3(s.x, s.y, s.z), new THREE.Quaternion().setFromAxisAngle(_yAxis, s.rotY ?? 0), _s.set(1, 1, 1));
      for (const k of ['lit', 'metal'] as const) {
        const src = b[k]; if (!src) continue;
        const g = src.clone(); g.applyMatrix4(place); staticParts.push(g);
      }
      if (b.glow) { const g = b.glow.clone(); g.applyMatrix4(place); glowParts.push(g); }
      if (s.text) for (const p of b.panels) signs.push({ text: s.text, color: s.color ?? 0xffd23f, panel: p, place });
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
    addMesh(staticParts, this.matStatic, true);
    addMesh(glowParts, this.matGlow, false);
    this.buildSigns(signs);
    this.ring = inst.add('ring', { x: CART_X, y: this.ground(CART_X, CART_Z) + 0.15, z: CART_Z, scale: 2.6, color: 0xffd23f, owner: this.group });
  }

  // Both boards on one canvas (stacked), one plane each remapped into its cell.
  private buildSigns(signs: { text: string; color: number; panel: TextPanel; place: THREE.Matrix4 }[]) {
    if (!signs.length) return;
    const SCALE = 140;
    const cells = signs.map((s) => ({ ...s, w: Math.max(8, Math.round(s.panel.w * SCALE)), h: Math.max(8, Math.round(s.panel.h * SCALE)), y: 0 }));
    let totalH = 0; for (const c of cells) { c.y = totalH; totalH += c.h; }
    const W = Math.max(...cells.map((c) => c.w)), H = totalH;
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d')!;
    const css = (c: number, k = 1) => { const f = (sh: number) => Math.min(255, Math.round(((c >> sh) & 255) * k)); return `rgb(${f(16)},${f(8)},${f(0)})`; };
    for (const c of cells) {
      const neon = c.panel.look === 'neon';
      if (neon) { ctx.fillStyle = '#0a0b10'; ctx.fillRect(0, c.y, c.w, c.h); }
      else {
        const g = ctx.createLinearGradient(0, c.y, 0, c.y + c.h);
        g.addColorStop(0, '#fbf3df'); g.addColorStop(1, '#eddcb8'); ctx.fillStyle = g; ctx.fillRect(0, c.y, c.w, c.h);
        ctx.strokeStyle = css(c.color, 0.8); ctx.lineWidth = 5; ctx.strokeRect(4, c.y + 4, c.w - 8, c.h - 8);
      }
      let size = Math.min(c.h * 0.74, 220);
      ctx.font = `700 ${size}px "Bebas Neue", Rajdhani, sans-serif`;
      while (size > 14 && ctx.measureText(c.text.toUpperCase()).width > c.w - 52) { size -= 3; ctx.font = `700 ${size}px "Bebas Neue", Rajdhani, sans-serif`; }
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const y = c.y + c.h / 2;
      if (neon) {
        ctx.lineJoin = 'round'; ctx.shadowColor = css(c.color); ctx.shadowBlur = 16;
        ctx.strokeStyle = css(c.color, 0.9); ctx.lineWidth = Math.max(3, size * 0.055); ctx.strokeText(c.text.toUpperCase(), c.w / 2, y);
        ctx.shadowBlur = 0; ctx.strokeStyle = '#ffeef6'; ctx.lineWidth = Math.max(1.2, size * 0.016); ctx.strokeText(c.text.toUpperCase(), c.w / 2, y);
      } else ctx.fillStyle = css(c.color, 0.55), ctx.fillText(c.text.toUpperCase(), c.w / 2, y);
    }
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    this.signTex = tex;
    this.signMat = mats.unique({ map: tex, emissive: 0xffffff, emissiveIntensity: 0.6, roughness: 0.6 });
    this.signMat.emissiveMap = tex; this.signMat.needsUpdate = true;
    const parts: THREE.BufferGeometry[] = [];
    for (const c of cells) {
      const p = c.panel, g = new THREE.PlaneGeometry(p.w, p.h);
      const uv = g.attributes.uv, vTop = 1 - c.y / H, vBot = 1 - (c.y + c.h) / H;
      uv.setXY(0, 0, vTop); uv.setXY(1, 1, vTop); uv.setXY(2, 0, vBot); uv.setXY(3, 1, vBot);
      g.applyMatrix4(new THREE.Matrix4().makeRotationY(p.ry).setPosition(p.x, p.y, p.z));
      g.applyMatrix4(c.place);
      parts.push(g);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, this.signMat);
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private buildCart() {
    const parts: THREE.BufferGeometry[] = [];
    const bed = new THREE.BoxGeometry(2.4, 0.35, 3.2); bed.translate(0, 0.9, 0); parts.push(paint(bed, 0x7a4a22));
    const floor = new THREE.BoxGeometry(2.2, 0.12, 3.0); floor.translate(0, 0.68, 0); parts.push(paint(floor, 0x4a3320));
    for (const sx of [-1, 1]) {
      const side = new THREE.BoxGeometry(0.12, 0.7, 3.2); side.translate(sx * 1.14, 1.3, 0); parts.push(paint(side, 0x3fae5a));
      const post = new THREE.BoxGeometry(0.12, 1.1, 0.12); post.translate(sx * 1.1, 1.75, -1.45); parts.push(paint(post, 0x8a6a3a));
      const wheel = new THREE.CylinderGeometry(0.46, 0.46, 0.22, 12); wheel.rotateZ(Math.PI / 2);
      wheel.translate(sx * 1.15, 0.46, 1.15); parts.push(paint(wheel, 0x222222));
      const wheel2 = new THREE.CylinderGeometry(0.46, 0.46, 0.22, 12); wheel2.rotateZ(Math.PI / 2);
      wheel2.translate(sx * 1.15, 0.46, -1.15); parts.push(paint(wheel2, 0x222222));
    }
    const handle = new THREE.BoxGeometry(2.1, 0.1, 0.1); handle.translate(0, 1.55, -1.75); parts.push(paint(handle, 0x8a6a3a));
    const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, this.matStatic);
    mesh.castShadow = false;
    this.cartGroup.add(mesh);
    this.cartGround = this.ground(CART_X, CART_Z);
    this.cartGroup.position.set(CART_X, this.cartGround, CART_Z);
    this.cartGroup.rotation.y = YAW;
  }

  private buildCrates() {
    this.crates = inst.batch('box', PER_LOAD, { owner: this.group });
    if (this.crates) {
      this.crates.visible = false;
      for (let i = 0; i < PER_LOAD; i++) this.crates.setColorAt(i, _col.setHex(HEAVY_COL));
    }
    // Next-crate preview floating at the cart's front, coloured by weight.
    this.preview = inst.add('box', { x: CART_X + 2.2, y: this.ground(CART_X + 2.2, CART_Z) + 1.1, z: CART_Z, sx: 0.85, sy: 0.85, sz: 0.85, color: LIGHT_COL, owner: this.group, visible: false });
  }

  private spawnTruck() {
    try {
      const kind = 'truck-flat' in VEHICLE_SPECS ? 'truck-flat' : 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
      this.truck = this.game.spawnVehicle(kind, new THREE.Vector3(TRUCK_X, this.ground(TRUCK_X, TRUCK_Z) + 0.9, TRUCK_Z), -Math.PI / 2, 0x3fae5a);
      if (this.truck) this.truck.input.handbrake = true;
    } catch { this.truck = null; }
  }

  private newSeq() {
    this.seq = [HEAVY, HEAVY, LIGHT, LIGHT];
    for (let i = this.seq.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [this.seq[i], this.seq[j]] = [this.seq[j], this.seq[i]]; }
    this.seqIdx = 0;
  }

  start() {
    if (this.running || this.disposed) return;
    this.running = true; this.loadsDone = 0; this.timeLeft = RUN_S;
    this.newSeq(); this.clearStack(false);
    this.game.bus.emit('mission', { kind: 'start', id: 'harvest-balance-load', text: `Harvest: ${NEED} balanced loads in ${RUN_S}s` });
    this.game.hud.toast('HARVEST LOADING', `Stack ${PER_LOAD} crates a load - heavy and light on opposite sides`);
    this.playSfx('confirmation_001.ogg');
  }

  stop() {
    if (!this.running) return;
    this.running = false; this.clearStack(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'harvest-balance-load' });
    this.game.hud.toast('LOADING CALLED OFF', `${this.loadsDone}/${NEED} loads stacked`);
  }
  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy(): boolean { return this.running; }

  private endRun(win: boolean) {
    if (!this.running) return;
    this.running = false; this.clearStack(false);
    this.setHud('');
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'harvest balance load' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'harvest-balance-load' });
      this.game.hud.toast('HARVEST DONE', `${NEED} balanced loads - +${PAY.job} dollars`);
      this.playSfx('confirmation_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'harvest-balance-load' });
      this.game.hud.toast('OUT OF TIME', `${this.loadsDone}/${NEED} loads - back to the stall`);
    }
  }

  private clearStack(hide: boolean) {
    this.stack.length = 0; this.net = 0; this.seqIdx = Math.min(this.seqIdx, PER_LOAD);
    if (this.crates) this.crates.visible = hide;
    if (this.preview && this.previewShown) { this.preview.setVisible(false); this.previewShown = false; }
  }

  // Player's side of the cart: local +x (world right of the facing) is right.
  private playerSide(): number {
    const p = this.game.player.position;
    const dx = p.x - CART_X, dz = p.z - CART_Z;
    const rx = Math.cos(YAW), rz = -Math.sin(YAW);
    return dx * rx + dz * rz >= 0 ? -1 : 1; // +1 = left (counter-tilts a right-heavy load)
  }

  private placeCrate() {
    if (!this.running || this.seqIdx >= PER_LOAD) return;
    const w = this.nextWeight();
    const side = this.playerSide(); // +1 left, -1 right
    const signed = side * w;
    this.stack.push(signed);
    this.net += signed;
    this.seqIdx++;
    this.lastPlaceT = this.game.time; this.lastHeavy = w === HEAVY;
    this.leanV += side * (w === HEAVY ? 6 : 3.5); // the crate shoves the cart
    this.playSfx(w === HEAVY ? 'impactSoft_001.ogg' : 'confirmation_001.ogg');
    if (this.crates) this.crates.visible = true;
    this.refreshCrates(true);
    if (this.seqIdx >= PER_LOAD && Math.abs(this.net) <= 2) this.completeLoad();
  }

  private completeLoad() {
    this.loadsDone++;
    this.game.hud.toast(`LOAD ${this.loadsDone}/${NEED} BALANCED`, Math.abs(this.net) === 0 ? 'Dead level - nicely stacked' : 'Level enough - next load');
    this.playSfx('confirmation_001.ogg');
    this.stack.length = 0; this.net = 0;
    if (this.crates) this.crates.visible = false;
    if (this.loadsDone >= NEED) { this.endRun(true); return; }
    this.newSeq();
  }

  private spill(tip: boolean) {
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast(tip ? 'HEAVY-SIDE TIP' : 'LOAD SPILLED', `Crates hit the ground - -10 seconds (${Math.ceil(this.timeLeft)}s left)`);
    this.playSfx('error_001.ogg');
    this.stack.length = 0; this.net = 0; this.lean = 0; this.leanV = 0;
    if (this.crates) this.crates.visible = false;
    this.newSeq();
  }

  // 10 Hz only while running: spring lean toward the load's moment, plus a
  // slow slope creep toward the heavy side. Past 20 degrees it goes over.
  private tick10Hz(d: number) {
    this.checkAcc += d;
    if (this.checkAcc < 0.1) return;
    this.checkAcc = 0;
    if (this.stack.length > 0) {
      const target = this.net * 6.5;
      this.leanV += (target - this.lean) * 6 * 0.1 - this.leanV * 1.6 * 0.1;
      if (this.net !== 0) this.lean += Math.sign(this.net) * 1.1 * 0.1; // east slope creep
      this.lean += this.leanV * 0.1;
      if (Math.abs(this.lean) >= TIP_DEG) {
        this.spill(this.lastHeavy && this.game.time - this.lastPlaceT < 1.2);
      }
    } else {
      this.leanV += (0 - this.lean) * 6 * 0.1 - this.leanV * 1.6 * 0.1;
      this.lean += this.leanV * 0.1;
    }
  }

  private refreshCrates(force: boolean) {
    if (!this.crates) return;
    if (!force && Math.abs(this.lean - this.shownLean) < 0.02) return;
    this.shownLean = this.lean;
    _rollQ.setFromAxisAngle(_zAxis, THREE.MathUtils.degToRad(this.lean));
    _q.setFromAxisAngle(_yAxis, YAW);
    _q.multiply(_rollQ); // yaw * roll: roll around local z, then yaw
    const counts = [0, 0]; // per side: layer count
    for (let i = 0; i < this.stack.length; i++) {
      const side = this.stack[i] > 0 ? 1 : -1;
      const layer = counts[side < 0 ? 0 : 1]++;
      const lx = side * 0.55, ly = 1.15 + layer * 0.9, lz = layer === 0 ? -0.42 : 0.42;
      _p.set(CART_X + lx * Math.cos(YAW) + lz * Math.sin(YAW), this.cartGround + ly, CART_Z - lx * Math.sin(YAW) + lz * Math.cos(YAW));
      _m.compose(_p, _q, _s.set(0.85, 0.85, 0.85));
      this.crates.setMatrixAt(i, _m);
      this.crates.setColorAt(i, _col.setHex(Math.abs(this.stack[i]) === HEAVY ? HEAVY_COL : LIGHT_COL));
    }
    // Unplaced slots were coloured once in buildCrates; never rewrite them.
  }

  private playSfx(name: string) {
    try { (this.game as any).audio?.play?.(`/assets/audio/kenney-interface-sounds/${name}`, { volume: 0.5, position: new THREE.Vector3(CART_X, this.cartGround + 2, CART_Z) }); } catch { /* sound optional */ }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { if (this.group.visible) this.group.visible = false; this.setHud(''); return; } // >300 m: no work (never hides within 60 m)
    const d = Math.min(dt, 0.05);
    if (!this.group.visible) this.group.visible = true;
    if (Math.abs(this.lean - this.shownCartLean) > 0.01) { this.shownCartLean = this.lean; this.cartGroup.rotation.z = THREE.MathUtils.degToRad(this.lean); }

    const p = this.game.player.position;
    const nearStall = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64;
    const nearCart = (p.x - CART_X) ** 2 + (p.z - CART_Z) ** 2 < 25;
    const inter = (this.game as any).interact;
    const canOffer = !!inter && typeof inter.offer === 'function' && !this.game.dead;

    if (!this.running) {
      this.setHud(nearStall ? (this.isOpen() ? 'Harvest loading - stack balanced loads on the cart' : `Loading runs ${OPEN_H}:00-${CLOSE_H}:00`) : '');
      if (canOffer && nearStall) {
        inter.offer({
          id: 'harvest-balance-load-start', x: CX, y: this.ground(CX, CZ) + 1, z: CZ, r: 8, priority: 4, vehicleOk: true,
          label: this.isOpen() ? `Start harvest loading - ${NEED} loads pays ${PAY.job} dollars` : `Loading opens ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => { if (!this.isOpen()) { this.game.hud.toast('STAND CLOSED', `Harvest loading runs ${OPEN_H}:00-${CLOSE_H}:00`); return; } this.start(); },
        });
      }
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endRun(false); return; }
    this.tick10Hz(d);
    if (!this.running) return;

    const showPreview = this.stack.length < PER_LOAD && this.seqIdx < PER_LOAD;
    if (this.preview && showPreview !== this.previewShown) { this.preview.setVisible(showPreview); this.previewShown = showPreview; }
    if (this.preview && showPreview) {
      const pc = this.nextWeight() === HEAVY ? HEAVY_COL : LIGHT_COL;
      if (pc !== this.previewCol) { this.preview.setColor(pc); this.previewCol = pc; }
    }
    const rc = Math.abs(this.lean) > 14 ? 0xff4444 : Math.abs(this.lean) > 7 ? 0xffc832 : 0x3cdc5a;
    if (this.ring && rc !== this.ringCol) { this.ring.setColor(rc); this.ringCol = rc; }
    if (this.crates && this.stack.length > 0) this.refreshCrates(false);

    const w = this.nextWeight();
    const leanTxt = Math.abs(this.lean) < 3 ? 'level' : `${Math.abs(Math.round(this.lean))} degrees ${this.lean > 0 ? 'left' : 'right'}`;
    this.setHud(this.stack.length === 0
      ? `HARVEST ${this.loadsDone}/${NEED} - ${Math.ceil(this.timeLeft)}s - next crate ${w === HEAVY ? 'HEAVY' : 'light'}: stand left or right of the cart`
      : `HARVEST ${this.loadsDone}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${leanTxt} - next ${w === HEAVY ? 'HEAVY' : 'light'}: ${this.playerSide() > 0 ? 'left' : 'right'} side`);

    if (canOffer) {
      if (nearCart) {
        inter.offer({
          id: 'harvest-balance-load-stack', x: CART_X, y: this.ground(CART_X, CART_Z) + 1, z: CART_Z, r: 6, priority: 4, vehicleOk: true,
          label: `Stack ${w === HEAVY ? 'HEAVY' : 'light'} crate - ${this.playerSide() > 0 ? 'left' : 'right'} side`,
          act: () => this.placeCrate(),
        });
      } else if (nearStall) {
        inter.offer({
          id: 'harvest-balance-load-stop', x: CX, y: this.ground(CX, CZ) + 1, z: CZ, r: 6, priority: 3, vehicleOk: true,
          label: 'Call it a day', act: () => this.stop(),
        });
      }
    }
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, running: this.running,
      loads: this.loadsDone, need: NEED, stacked: this.stack.length, net: this.net,
      lean: Math.round(this.lean * 10) / 10, timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      open: this.isOpen(), hasTruck: !!this.truck, cart: [CART_X, CART_Z], stall: [CX, CZ],
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    if (this.truck && !this.truck.destroyed && this.game.player.vehicle !== this.truck) {
      try { this.game.removeVehicle(this.truck); } catch { /* already gone */ }
    }
    this.truck = null;
    this.crates?.dispose(); this.crates = null;
    this.preview?.remove(); this.preview = null;
    this.ring?.remove(); this.ring = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat?.dispose(); this.signMat = null;
    this.signTex?.dispose(); this.signTex = null;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).harvestBalanceLoad;
  }
}
