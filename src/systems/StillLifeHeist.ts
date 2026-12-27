/**
 * S1793 - Still Life Heist. Stillness is the weapon: stand with speed under
 * 0.1 m/s and no movement input for 3 s and the street freezes - guard patrols
 * halt and the heist clock stops for 4 s while you slip in. Any step breaks
 * the charge. One offer at the STILL desk starts a 4-minute night heist over
 * 5 prize cases on the x=11 sidewalk off the z=82 road: a case grabbed inside
 * a freeze pays PAY.job with no heat; a grab while unfrozen costs 10 s and
 * 15 heat. All 5 bank PAY.heist. Guards are local CharacterModels (<= 4),
 * cases are one SharedInst batch, one blip, freeze checked 10 Hz near a guard.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { props, type PropKind } from '../render/PropKit';
import type { TextPanel } from '../render/PropKitModels';
import { PAY } from './Bank';
import { Getaway } from './Getaway';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 11, CZ = 82;            // sidewalk 11 m off the x=0 road, on the z=82 road
const FAR_M = 120;
const HEIST_S = 240, CHARGE_S = 3, FREEZE_S = 4, PENALTY_S = 10, CATCH_R = 2.5;
const DESK = { x: 11, z: 94 }; // rest front: STILL desk + 2.5 m ring, 12 m off z=82
const CASES: { x: number; z: number }[] = [
  { x: 11, z: 58 }, { x: 11, z: 66 }, { x: 11, z: 74 }, { x: 11, z: 90 }, { x: 11, z: 98 },
];
const GUARD_SEG: { a: number; b: number }[] = [
  { a: 56, b: 70 }, { a: 64, b: 82 }, { a: 78, b: 94 }, { a: 90, b: 104 },
];
const _c = new THREE.Color();

interface Guard { model: CharacterModel; z: number; dir: number; speed: number; }

export class StillLifeHeist implements System {
  static anchor = { x: 11, z: 82, r: 140 };

  private group = new THREE.Group();
  private liveGroup = new THREE.Group(); // neon, lamp, crates, barrels, guards: only while a heist is live
  private guards: Guard[] = [];
  private cases: InstBatch | null = null;
  private startRing: InstHandle | null = null;
  private freezeRing: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private phase: 'idle' | 'active' = 'idle';
  private timeLeft = 0;
  private taken: boolean[] = [false, false, false, false, false];
  private charge = 0;
  private freezeT = 0;
  private freezeAcc = 0;
  private catchCd = 0;
  private prevX = 0; private prevZ = 0; private havePrev = false;
  private lastSpeed = 0;
  private visible = false;
  private disposed = false;
  private ownedGeos: THREE.BufferGeometry[] = [];
  private signTex: THREE.CanvasTexture | null = null;
  private signMat: THREE.Material | null = null;
  private _m = new THREE.Matrix4();
  private onDied = () => { if (!this.disposed && this.phase === 'active') this.endHeist(false, 'You went down on the street'); };

  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[-70, 26, 'the frame maker'], [18, 176, "the collector's gate"]], 140, 'paintings');
    (game as any).stillLifeHeist = this;
    this.group.name = 'still-life-heist';
    this.game.gfx.scene.add(this.group);
    this.liveGroup.name = 'still-life-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    this.build();
    this.startRing = inst.add('ring', { x: DESK.x, y: 0.06, z: DESK.z, scale: 1.25, color: 0x35e0ff, owner: this.group }); // 2.5 m rest ring
    this.freezeRing = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 2, color: 0x66eeff, owner: this.group });
    this.freezeRing.setVisible(false);
    this.cases = inst.batch('box', CASES.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.15, 0.85, 1.15), color: 0xffd23f });
    this.cases.visible = false;
    this.refreshCases();
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('police', i % 2 === 1, () => 0.2 + i * 0.11));
      const seg = GUARD_SEG[i];
      const g: Guard = { model: m, z: seg.a + (i % 2 ? 4 : 8), dir: i % 2 ? -1 : 1, speed: 1.3 + i * 0.15 };
      m.object.position.set(CX, 0, g.z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.liveGroup.add(m.object);
      this.guards.push(g);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#aeeaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', this.onDied);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'still', name: 'STILL', glyph: 'S', bg: '#12333d',
        rows: () => [
          { t: 'Still Life Heist', s: this.phase === 'active' ? `Cases ${this.takenCount()} of 5 - ${Math.max(0, Math.ceil(this.timeLeft))}s` : this.openHours() ? '20:00-03:00 - stand still to freeze' : 'Closed - 20:00-03:00', c: '#35e0ff' },
          { t: 'Start the heist', s: `${PAY.job} per case, ${PAY.heist} for all 5`, act: () => this.startHeist() },
        ],
      });
    }
  }

  // Standing dressing: ONE merged mesh (lit+metal, one vertex-colour material) + ONE glow mesh
  // + ONE sign mesh on one atlas material = 3 materials total (was 5 props x up to 3 meshes + 2 sign materials).
  private build() {
    const specs: { kind: PropKind; x: number; y?: number; z: number; rotY?: number; color?: number; text?: string }[] = [
      { kind: 'desk', x: DESK.x, z: DESK.z, rotY: 0.3, text: 'STILL' }, // rest front: STILL desk only
    ];
    // Live-only dressing (neon, lamp, crates, barrels): shown only while a heist runs.
    props.add(this.liveGroup, 'neon', { x: 11, y: 4.2, z: 91, text: 'STILL', color: 0x35e0ff });
    props.add(this.liveGroup, 'lamp', { x: 8, z: 93 });
    props.add(this.liveGroup, 'crates', { x: 12.2, z: 60, rotY: 0.4 });
    props.add(this.liveGroup, 'barrels', { x: 8, z: 100, rotY: -0.3 });
    const staticParts: THREE.BufferGeometry[] = [];
    const glowParts: THREE.BufferGeometry[] = [];
    const signs: { text: string; color: number; panel: TextPanel; place: THREE.Matrix4 }[] = [];
    for (const s of specs) {
      const b = props.geometry(s.kind, s.color);
      const place = new THREE.Matrix4().compose(
        new THREE.Vector3(s.x, s.y ?? 0, s.z),
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), s.rotY ?? 0),
        new THREE.Vector3(1, 1, 1));
      for (const k of ['lit', 'metal'] as const) {
        const src = b[k]; if (!src) continue;
        const g = src.clone(); g.applyMatrix4(place); staticParts.push(g);
      }
      if (b.glow) { const g = b.glow.clone(); g.applyMatrix4(place); glowParts.push(g); }
      if (s.text) for (const p of b.panels) signs.push({ text: s.text, color: s.color ?? 0x1f5f6d, panel: p, place });
    }
    const addMesh = (parts: THREE.BufferGeometry[], mat: THREE.Material, cast: boolean) => {
      if (!parts.length) return;
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = cast; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.ownedGeos.push(geo); this.group.add(mesh);
    };
    addMesh(staticParts, mats.std({ color: 0xffffff, vertexColors: true }), true);
    addMesh(glowParts, mats.basic({ color: 0xffffff, vertexColors: true }), false);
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
        ctx.lineJoin = 'round'; ctx.shadowColor = css(c.color); ctx.shadowBlur = 16; ctx.strokeStyle = css(c.color, 0.9); ctx.lineWidth = Math.max(3, size * 0.055); ctx.strokeText(c.text.toUpperCase(), c.w / 2, y);
        ctx.shadowBlur = 0; ctx.strokeStyle = '#ffeef6'; ctx.lineWidth = Math.max(1.2, size * 0.016); ctx.strokeText(c.text.toUpperCase(), c.w / 2, y);
      } else ctx.fillStyle = css(c.color, 0.55), ctx.fillText(c.text.toUpperCase(), c.w / 2, y);
    }
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    this.signTex = tex;
    this.signMat = mats.unique({ map: tex, emissive: 0xffffff, emissiveIntensity: 0.6, roughness: 0.6 });
    (this.signMat as THREE.MeshStandardMaterial).emissiveMap = tex; this.signMat.needsUpdate = true;
    const parts: THREE.BufferGeometry[] = [];
    for (const c of cells) {
      const p = c.panel;
      const g = new THREE.PlaneGeometry(p.w, p.h);
      const uv = g.attributes.uv, vTop = 1 - c.y / H, vBot = 1 - (c.y + c.h) / H;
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
    this.ownedGeos.push(geo); this.group.add(mesh);
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 3; }
  private takenCount(): number { let n = 0; for (const t of this.taken) if (t) n++; return n; }
  private frozen(): boolean { return this.freezeT > 0; }

  private addHeat(h: number) {
    try { const w = (this.game as any).wanted ?? this.game.wanted; if (w && typeof w.addHeat === 'function') w.addHeat(h); } catch { /* wanted optional */ }
  }

  private refreshCases() {
    if (!this.cases) return;
    for (let i = 0; i < CASES.length; i++) {
      if (this.taken[i]) this._m.makeScale(0.001, 0.001, 0.001);
      else this._m.makeTranslation(CASES[i].x, 0.45, CASES[i].z);
      this.cases.setMatrixAt(i, this._m);
      this.cases.setColorAt(i, _c.setHex(this.taken[i] ? 0x333333 : 0xffd23f));
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private startHeist() {
    if (this.phase !== 'idle' || !this.openHours() || this.game.dead || this.game.player.vehicle) return;
    this.phase = 'active';
    this.timeLeft = HEIST_S;
    this.taken = [false, false, false, false, false];
    this.charge = 0; this.freezeT = 0; this.catchCd = 0;
    this.cases!.visible = true;
    this.liveGroup.visible = true;
    this.refreshCases();
    this.game.bus.emit('mission', { kind: 'start', id: 'still-life-heist', text: 'Freeze the street, grab 5 prize cases' });
    this.game.bus.emit('crime', { kind: 'still-life-heist', heat: 40, position: new THREE.Vector3(CX, 0, CZ) });
    this.game.hud.toast('STILL LIFE HEIST', 'Stand still 3 s to freeze - grab cases in the gap');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(DESK.x, 1, DESK.z) });
  }

  private grab(i: number) {
    if (this.phase !== 'active' || this.taken[i] || this.game.dead || this.game.player.vehicle) return;
    this.taken[i] = true;
    this.refreshCases();
    if (this.frozen()) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'still-life case in freeze' });
      this.game.hud.toast('FROZEN GRAB', `+${PAY.job} dollars - clean`);
    } else {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'still-life case unfrozen' });
      this.timeLeft -= PENALTY_S;
      this.addHeat(15);
      this.game.hud.toast('UNFROZEN GRAB', `+${PAY.job} dollars - 10 s gone, heat up`);
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CASES[i].x, 1, CASES[i].z) });
    if (this.takenCount() >= CASES.length) { { this.setHud(''); this.cases!.visible = false; this.freezeRing?.setVisible(false); this.getaway.start(() => this.endHeist(true), () => this.endHeist(false, 'The paintings never got away')); }; return; }
    if (this.timeLeft <= 0) this.endHeist(false, 'Out of time on the street');
  }

  private endHeist(win: boolean, why = '') {
    if (this.phase !== 'active') return;
    this.phase = 'idle';
    this.getaway.stop();
    this.charge = 0; this.freezeT = 0;
    this.cases!.visible = false;
    this.liveGroup.visible = false;
    this.freezeRing?.setVisible(false);
    this.setHud('');
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'still-life heist banked' });
      this.addHeat(80);
      this.game.bus.emit('mission', { kind: 'pass', id: 'still-life-heist' });
      this.game.hud.toast('HEIST BANKED', `+${PAY.heist} dollars - all 5 cases`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'still-life-heist' });
      this.game.hud.toast('HEIST FAILED', why || 'Out of time on the street');
    }
  }

  private stepFreeze(dt: number) {
    this.freezeAcc += dt;
    if (this.freezeAcc < 0.1) return;           // 10 Hz only
    const tick = this.freezeAcc; this.freezeAcc = 0;
    if (this.frozen() || this.phase !== 'active' || this.game.dead || this.game.player.vehicle) { this.charge = 0; return; }
    const p = this.game.player.position;
    let nearGuard = false;
    for (const g of this.guards) if (Math.hypot(p.x - CX, p.z - g.z) < 30) { nearGuard = true; break; }
    if (!nearGuard) { this.charge = 0; return; }
    const inp = (this.game as any).input;
    const movingInput = inp ? (inp.axis('KeyA', 'KeyD') !== 0 || inp.axis('KeyS', 'KeyW') !== 0 || inp.down('Space')) : false;
    const still = this.lastSpeed < 0.1 && !movingInput;
    if (!still) { this.charge = 0; return; }    // any step breaks the charge
    this.charge = Math.min(CHARGE_S, this.charge + tick);
    if (this.charge >= CHARGE_S) {
      this.charge = 0;
      this.freezeT = FREEZE_S;
      this.game.hud.toast('STILL!', 'The street freezes - move now');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(p.x, 1, p.z) });
    }
  }

  private moveGuards(dt: number, camNear: boolean) {
    const frozen = this.frozen();
    for (let i = 0; i < this.guards.length; i++) {
      const g = this.guards[i];
      const seg = GUARD_SEG[i];
      if (!frozen) {
        g.z += g.dir * g.speed * dt;
        if (g.z > seg.b) { g.z = seg.b; g.dir = -1; }
        if (g.z < seg.a) { g.z = seg.a; g.dir = 1; }
        g.model.locomote(g.speed);
      } else {
        g.model.locomote(0);
      }
      g.model.object.position.set(CX, 0, g.z);
      g.model.object.rotation.y = g.dir > 0 ? 0 : Math.PI;
      if (camNear) g.model.update(dt);
    }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    this.visible = camDist <= FAR_M;
    this.group.visible = this.visible;
    this.liveGroup.visible = this.phase === 'active';
    if (!this.visible) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const open = this.openHours();
    const p = this.game.player.position;
    // player ground speed from position delta (works for keyboard and phone stick)
    if (this.havePrev && d > 0) this.lastSpeed = Math.hypot(p.x - this.prevX, p.z - this.prevZ) / d;
    this.prevX = p.x; this.prevZ = p.z; this.havePrev = true;

    this.startRing?.setVisible(this.phase === 'idle'); // rest front: ring always shown at the desk
    if (this.phase === 'idle') {
      this.freezeRing?.setVisible(false);
      if (open && !this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - DESK.x, p.z - DESK.z) < 4) {
        (this.game as any).interact?.offer({
          id: 'still-life-start', x: DESK.x, y: 1, z: DESK.z, r: 4, priority: 5,
          label: `Start Still Life Heist - 5 cases, ${PAY.heist} dollars`,
          act: () => this.startHeist(),
        });
      }
      this.setHud(camDist < 90 ? (open ? 'STILL LIFE HEIST - 20:00-03:00, stand still to freeze' : 'STILL LIFE HEIST - closed until 20:00') : '');
      return;
    }

    // Active heist.
    if (this.frozen()) {
      this.freezeT -= d;                          // guards and the alarm clock halt
      if (this.freezeT <= 0) this.freezeT = 0;
    } else {
      this.timeLeft -= d;
      this.catchCd -= d;
      if (this.timeLeft <= 0) { this.endHeist(false); return; }
    }
    this.stepFreeze(d);
    this.moveGuards(d, camDist < FAR_M);

    // freeze ring follows the player while charging / frozen
    if (this.freezeT > 0 || this.charge > 0) {
      const pulse = 2 + (this.freezeT > 0 ? Math.sin(this.game.time * 10) * 0.3 : this.charge / CHARGE_S * 1.2);
      this.freezeRing?.set(p.x, 0.08, p.z, Math.max(0.4, pulse));
      this.freezeRing?.setColor(this.freezeT > 0 ? 0x66eeff : 0x35e0ff);
      this.freezeRing?.setVisible(true);
    } else this.freezeRing?.setVisible(false);

    // blip the nearest remaining case, offers on every remaining case
    let best = -1; let bestD = Infinity;
    for (let i = 0; i < CASES.length; i++) {
      if (this.taken[i]) continue;
      const dd = (p.x - CASES[i].x) ** 2 + (p.z - CASES[i].z) ** 2;
      if (dd < bestD) { bestD = dd; best = i; }
      if (!this.game.player.vehicle && !this.game.dead && dd < 12.25) {
        const idx = i;
        (this.game as any).interact?.offer({
          id: `still-life-case-${idx}`, x: CASES[idx].x, y: 1, z: CASES[idx].z, r: 3.5, priority: 6,
          label: this.frozen() ? `Grab case ${idx + 1} - frozen, +${PAY.job} dollars` : `Grab case ${idx + 1} - unfrozen: -10 s, heat up`,
          act: () => this.grab(idx),
        });
      }
    }
    if (best >= 0) { this.blip.x = CASES[best].x; this.blip.z = CASES[best].z; this.game.frameBlips.push(this.blip); }

    // a guard catching you unfrozen costs time
    if (!this.frozen() && this.catchCd <= 0) {
      for (let i = 0; i < this.guards.length; i++) {
        if (Math.hypot(p.x - CX, p.z - this.guards[i].z) < CATCH_R) {
          this.catchCd = 6;
          this.timeLeft -= PENALTY_S;
          const seg = GUARD_SEG[i];
          this.guards[i].z = p.z > seg.a + (seg.b - seg.a) / 2 ? seg.a : seg.b;
          this.guards[i].dir = this.guards[i].z <= seg.a ? 1 : -1;
          this.game.hud.toast('GUARD SPOTTED YOU!', 'Caught moving - 10 seconds gone');
          if (this.timeLeft <= 0) { this.endHeist(false, 'A guard caught you'); return; }
          break;
        }
      }
    }
    const state = this.frozen() ? `FREEZE ${this.freezeT.toFixed(1)}s` : this.charge > 0 ? `FREEZE CHARGE ${this.charge.toFixed(1)}/${CHARGE_S}s - stay still` : 'stand still 3 s to freeze';
    this.setHud(`STILL LIFE ${this.takenCount()}/5  ${Math.max(0, Math.ceil(this.timeLeft))}s  ${state}`);
  }

  busy(): boolean { return this.phase === 'active'; }

  debug() {
    return { active: this.phase === 'active', phase: this.phase, visible: this.visible, cases: this.takenCount(), timeLeft: Math.max(0, Math.ceil(this.timeLeft)), frozen: this.frozen(), charge: this.charge, open: this.openHours() };
  }

  start() { this.startHeist(); }
  stop() { if (this.phase === 'active') this.endHeist(false, 'Heist stopped'); }

  dispose() {
    this.disposed = true;
    this.getaway.dispose();
    this.phase = 'idle';
    this.startRing?.remove(); this.startRing = null;
    this.freezeRing?.remove(); this.freezeRing = null;
    this.cases?.dispose(); this.cases = null;
    for (const g of this.guards) { this.group.remove(g.model.object); }
    this.guards.length = 0;
    for (const g of this.ownedGeos) g.dispose();
    this.ownedGeos.length = 0;
    this.signTex?.dispose(); this.signTex = null;
    this.signMat?.dispose(); this.signMat = null;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group); // PropKit / CharacterModel geometries are shared caches: never dispose them
    delete (this.game as any).stillLifeHeist;
  }
}
