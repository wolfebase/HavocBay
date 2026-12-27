import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props, type PropKind } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// Night Market Usher - the crowd flows, you wave it.
// Two pedestrian lanes run east from the intersection (246,164), 24 m east of it on the sidewalks.
// Wave at the USHER post to open ONE lane (the other always shuts): peds pour
// through the open lane and queue at the closed gate. Keep the flow meter at
// 70%+ for 300 good seconds and the shift pays PAY.gig; a jam held over 15 s
// costs 10 good seconds. Lanes auto-close after a while, so you keep waving.
const CX = 270, CZ = 176;            // south sidewalk, 24 m east of the 246 road, 12 m off the 164 road
const UX = 281, UZ = 177;            // usher post: 35 m east of the 246 road, 13 m off the 164 road
const GATE_X = 270;                   // lane checkpoint
const SPAWN_X = 257, EXIT_X = 324; // 11 m off the x=246 road, like every other prop here
const LANE_Z = [152, 176];           // north / south walkways, 12 m off the 164 road
const SHIFT_GOOD = 300;               // good seconds needed
const FLOW_TARGET = 70;
const LANE_HOLD = 14;                 // seconds a waved lane stays open
const NEAR = 120;
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _one = new THREE.Vector3(1, 1, 1);

interface Ped { model: CharacterModel; x: number; z: number; lane: number; speed: number; waiting: boolean; passed: boolean; }

export class NightMarketUsher implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private ownedMats: THREE.Material[] = [];
  private ownedTex: THREE.Texture[] = [];
  private disposed = false;
  private peds: Ped[] = [];
  private rings: InstHandle[] = [];
  private orbs: InstBatch | null = null;
  private lanternA: InstBatch | null = null;
  private lanternB: InstBatch | null = null;
  private lanternData: { x: number; y: number; z: number; ph: number }[] = [];
  private steam: THREE.Mesh | null = null;
  private blip: Blip = { x: UX, z: UZ, color: '#ff4fd8', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private openLane = 0;               // 0 or 1, never both, never none
  private holdT = 0;                  // seconds left on the open lane
  private usher: CharacterModel | null = null;
  private flow = 100;                 // 0..100, smoothed, 1 Hz
  private good = 0;                   // seconds banked at/above target
  private jamT = 0;                   // continuous jam seconds
  private jamPenalised = false;
  private acc = 0;
  private startH = 0;
  private banks = 0;

  constructor(private game: Game) {
    (game as any).nightMarketUsher = this;
    this.group.name = 'night-market-usher';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.spawnCrowd();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3ec;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    const usher = new CharacterModel(MODELS.man);
    usher.applyLook(randomLook('worker', false, () => 0.4));
    usher.object.position.set(UX, 0, UZ);
    usher.object.rotation.y = Math.PI; // faces the road / crowd
    usher.whenReady.then(() => { try { usher.play('idle', 0); } catch { /* gone */ } }).catch(() => {});
    this.group.add(usher.object);
    this.usher = usher;
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'usher', name: 'USHER', glyph: 'U', bg: '#ff4fd8',
      rows: () => [
        { t: 'Night Market Usher', s: this.active ? `Flow ${Math.round(this.flow)}% - good ${this.good}/${SHIFT_GOOD}s` : this.openHours() ? `Open - ${PAY.gig} dollars a shift` : 'Open 19:00-24:00', c: '#ffb3ec' },
        { t: 'Start / wave', s: this.active ? 'Open the other lane' : 'Head to the USHER post', act: () => { if (this.active) this.wave(); else this.startShift(); } },
      ],
    });
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endShift(false); });
  }

  private signTex(text: string, col: number, neon: boolean): THREE.CanvasTexture {
    const W = 512, H = Math.max(64, Math.min(256, Math.round(W * 0.36 / 4) * 4));
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const c = cv.getContext('2d')!;
    const css = (k = 1) => `rgb(${Math.min(255, Math.round(((col >> 16) & 255) * k))},${Math.min(255, Math.round(((col >> 8) & 255) * k))},${Math.min(255, Math.round((col & 255) * k))})`;
    if (neon) { c.fillStyle = '#0a0b10'; c.fillRect(0, 0, W, H); }
    else {
      const g = c.createLinearGradient(0, 0, W, H); g.addColorStop(0, '#fbf3df'); g.addColorStop(1, '#eddcb8');
      c.fillStyle = g; c.fillRect(0, 0, W, H); c.strokeStyle = css(0.8); c.lineWidth = 5; c.strokeRect(8, 8, W - 16, H - 16);
    }
    let size = Math.min(H * 0.74, 190);
    c.font = `700 ${size}px "Bebas Neue", Rajdhani, sans-serif`; c.textAlign = 'center'; c.textBaseline = 'middle';
    while (size > 14 && c.measureText(text).width > W - 52) { size -= 3; c.font = `700 ${size}px "Bebas Neue", Rajdhani, sans-serif`; }
    if (neon) { c.shadowColor = css(); c.shadowBlur = 16; c.strokeStyle = css(0.9); c.lineWidth = Math.max(5, size * 0.055); c.strokeText(text.toUpperCase(), W / 2, H / 2); c.shadowBlur = 0; c.strokeStyle = '#ffeef6'; c.lineWidth = Math.max(1.6, size * 0.016); c.strokeText(text.toUpperCase(), W / 2, H / 2); }
    else { c.fillStyle = css(0.55); c.fillText(text.toUpperCase(), W / 2, H / 2); }
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    this.ownedTex.push(t); return t;
  }

  private build() {
    // All static props merged into one mesh per bucket (lit / metal / glow) via
    // props.geometry(), cloned + transformed; only text panels stay separate meshes.
    // Two muted awning colours only, every board low (stall/desk panels at
    // 0.55 m); no neon board above 3 m. All 12 m off the z=164 line.
    const TAN = 0x6b4a33, SAGE = 0x3f5a47;
    const specs: { kind: PropKind; x: number; y?: number; z: number; rotY?: number; color?: number; text?: string }[] = [
      { kind: 'stall', x: 276, z: 152, rotY: 0, text: 'NOODLES', color: TAN },
      { kind: 'stall', x: 283, z: 152, rotY: 0, text: 'FRUIT', color: SAGE },
      { kind: 'stall', x: 290, z: 152, rotY: 0, text: 'LANTERNS', color: TAN },
      { kind: 'tent', x: 299, z: 152, color: SAGE },
      { kind: 'stall', x: 298, z: 176, rotY: Math.PI, text: 'TEA', color: TAN },
      { kind: 'desk', x: UX, z: UZ, rotY: Math.PI, text: 'USHER', color: 0x5a6e6a },
    ];
    const buckets: Record<'lit' | 'metal' | 'glow', THREE.BufferGeometry[]> = { lit: [], metal: [], glow: [] };
    for (const s of specs) {
      const b = props.geometry(s.kind, s.color);
      const xf = new THREE.Matrix4().compose(new THREE.Vector3(s.x, s.y ?? 0, s.z), _q.setFromEuler(_e.set(0, s.rotY ?? 0, 0)), _one);
      for (const k of ['lit', 'metal', 'glow'] as const) {
        const src = b[k]; if (!src) continue;
        const g = src.clone(); g.applyMatrix4(xf); buckets[k].push(g);
      }
      if (s.text) for (const p of b.panels) {
        const geo = new THREE.PlaneGeometry(p.w, p.h);
        geo.applyMatrix4(new THREE.Matrix4().makeRotationY(p.ry).setPosition(p.x, p.y, p.z)); geo.applyMatrix4(xf); // on its board, not on the ground
        const mat = p.look === 'neon' ? mats.uniqueBasic({ map: this.signTex(s.text, s.color ?? 0xff4fd8, true) }) : mats.unique({ map: this.signTex(s.text, s.color ?? 0xffffff, false), roughness: 0.6 });
        this.ownedMats.push(mat);
        const mesh = new THREE.Mesh(geo, mat);
        mesh.matrixAutoUpdate = false; mesh.updateMatrix();
        this.geos.push(geo); this.group.add(mesh);
      }
    }
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      if (!parts.length) return;
      const geo = mergeGeometries(parts, false);
      parts.forEach((p) => p.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.geos.push(geo); this.group.add(mesh);
    };
    mk(buckets.lit, mats.std({ vertexColors: true, roughness: 0.75 }));
    mk(buckets.metal, mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.6 }));
    mk(buckets.glow, mats.basic({ vertexColors: true }));
    this.buildLanternStreet();
    for (let i = 0; i < 2; i++) {
      this.rings.push(inst.add('ring', { x: GATE_X, y: 0.06, z: LANE_Z[i], scale: 2.2, color: 0x3cdc5a, owner: this.group }));
    }
  }

  private tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    const nn = g.index ? g.toNonIndexed() : g; nn.deleteAttribute('uv'); return nn;
  }
  private buildLanternStreet() {
    const parts: THREE.BufferGeometry[] = [];
    const poles = [274, 278.5, 283, 287.5, 292, 296.5];
    for (const px of poles) {
      const p = new THREE.CylinderGeometry(0.05, 0.07, 4.2, 6); p.translate(px, 2.1, 151);
      parts.push(this.tint(p, 0x7a8a4a));
      const tie = new THREE.CylinderGeometry(0.09, 0.09, 0.12, 6); tie.translate(px, 4.2, 151);
      parts.push(this.tint(tie, 0xb8924e));
    }
    for (let i = 0; i < poles.length - 1; i++) {
      const len = poles[i + 1] - poles[i];
      const wire = new THREE.CylinderGeometry(0.015, 0.015, len, 4);
      wire.rotateZ(Math.PI / 2 - 0.06); wire.translate((poles[i] + poles[i + 1]) / 2, 4.05, 151);
      parts.push(this.tint(wire, 0x2e2a24));
    }
    // dark-wood counters + cloth skirts to the ground under the three north stalls
    for (let i = 0; i < 3; i++) {
      const x = 276 + i * 7;
      const c = new THREE.BoxGeometry(2.6, 0.85, 0.9); c.translate(x, 0.43, 152.6);
      parts.push(this.tint(c, 0x4a3524));
      const skirt = new THREE.BoxGeometry(2.7, 1.05, 0.12); skirt.translate(x, 0.52, 153.15);
      parts.push(this.tint(skirt, i % 2 ? 0xefe4cc : 0xd9705a));
      const pot = new THREE.CylinderGeometry(0.28, 0.32, 0.42, 10); pot.translate(x - 0.7, 1.06, 152.6);
      parts.push(this.tint(pot, 0xb87333));
    }
    const geo = mergeGeometries(parts, false);
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.geos.push(geo); this.group.add(mesh);
    }
    // 40 paper lanterns in two swaying groups, never past z 155
    const cols = [0xffc27a, 0xd9705a, 0xefe4cc];
    this.lanternA = inst.batch('orb', 20, { owner: this.group });
    this.lanternB = inst.batch('orb', 20, { owner: this.group });
    let li = 0;
    for (let s = 0; s < poles.length - 1; s++) for (let k = 0; k < 8; k++) {
      const x = poles[s] + (k + 0.5) / 8 * (poles[s + 1] - poles[s]);
      const y = 2.6 + ((li * 37) % 15) / 10, z = 151 + (li % 3) * 1.1;
      this.lanternData.push({ x, y, z, ph: li * 1.31 });
      (li % 2 ? this.lanternB : this.lanternA)!.setColorAt(li % 2 ? (li - 1) / 2 : li / 2, new THREE.Color(cols[li % 3]));
      li++;
    }
    // noodle steam: one soft mesh of pale blobs
    const sp: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const b = new THREE.SphereGeometry(0.22 - i * 0.02, 8, 6); b.scale(1, 1.5, 1);
      b.translate(275.3 + i * 0.22, 1.45 + i * 0.22, 152.6); sp.push(b);
    }
    const sg = mergeGeometries(sp, false);
    if (sg) {
      this.steam = new THREE.Mesh(sg, mats.basic({ color: 0xf5efe0, transparent: true, opacity: 0.32, depthWrite: false }));
      this.steam.castShadow = false; this.geos.push(sg); this.group.add(this.steam);
    }
  }
  private updateLanterns(t: number) {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), s = new THREE.Vector3(0.3, 0.42, 0.3);
    const upd = (batch: InstBatch | null, off: number, ph2: number) => {
      if (!batch) return;
      for (let i = 0; i < 20; i++) {
        const d = this.lanternData[off + i * 2]; if (!d) continue;
        v.set(d.x + Math.sin(t * 0.8 + d.ph + ph2) * 0.09, d.y + Math.sin(t * 1.1 + d.ph) * 0.04, d.z + Math.cos(t * 0.7 + d.ph + ph2) * 0.06);
        m.compose(v, q.identity(), s); batch.setMatrixAt(i, m);
      }
    };
    upd(this.lanternA, 0, 0); upd(this.lanternB, 1, Math.PI);
    if (this.steam) this.steam.position.y = Math.sin(t * 1.3) * 0.06;
  }

  private spawnCrowd() {
    for (let i = 0; i < 5; i++) {
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      model.applyLook(randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.07));
      model.whenReady.then(() => { try { model.play('idle', 0); } catch { /* gone */ } }).catch(() => {});
      this.group.add(model.object);
      const lane = i % 2;
      this.peds.push({ model, x: SPAWN_X + i * 6.2, z: LANE_Z[lane] + (i % 3 - 1) * 0.5, lane, speed: 1.6 + (i % 5) * 0.18, waiting: false, passed: false });
    }
  }

  busy(): boolean { return this.active; }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 19 && h < 24; }

  private startShift() {
    if (this.active || this.disposed) return;
    if (!this.openHours()) { this.game.hud.toast('MARKET CLOSED', 'The usher shift runs 19:00 to 24:00'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT', 'Park up to usher the crowd'); return; }
    this.active = true; this.good = 0; this.jamT = 0; this.jamPenalised = false;
    this.holdT = LANE_HOLD; this.startH = this.game.gfx.timeOfDay;
    this.game.bus.emit('mission', { kind: 'start', id: 'night-market-usher', text: 'Usher the night market crowd' });
    this.game.hud.toast('SHIFT STARTED', `Keep flow over ${FLOW_TARGET}% for ${SHIFT_GOOD} seconds`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* no audio */ }
  }

  private endShift(win: boolean) {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'night-market-usher' });
    if (win) {
      this.banks++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'night market usher shift' });
      this.game.hud.toast('SHIFT BANKED', `+${PAY.gig} dollars - crowd kept flowing`);
    } else {
      this.game.hud.toast('SHIFT ENDED', 'The crowd scattered. Wave again at 19:00');
    }
    this.setHud('');
  }

  /** Wave: open the other lane and shut this one (never both, never none). */
  private wave() {
    const target = 1 - this.openLane;
    this.openLane = target; this.holdT = LANE_HOLD;
    this.game.hud.toast(target === 0 ? 'LANE NORTH OPEN' : 'LANE SOUTH OPEN', 'Peds pour through - watch the other queue');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.4 }); } catch { /* no audio */ }
  }

  private stepPeds(dt: number) {
    this.holdT -= dt;
    if (this.holdT <= 0) { this.holdT = LANE_HOLD; this.openLane = 1 - this.openLane; } // lapsed: other queue drains
    if (this.usher) { try { this.usher.update(dt); } catch { /* model not ready */ } }
    for (const p of this.peds) {
      if (p.x < GATE_X - 0.8 && p.x > GATE_X - 4.5 && p.lane !== this.openLane) {
        p.waiting = true; // queued at the closed gate
      } else {
        p.waiting = false;
        p.x += p.speed * dt;
      }
      if (p.x >= GATE_X && !p.passed) p.passed = true;
      if (p.x >= EXIT_X) {
        p.x = SPAWN_X - 4 + Math.random() * 3; p.passed = false; p.waiting = false;
        p.lane = p.lane === 0 ? (Math.random() < 0.5 ? 1 : 0) : (Math.random() < 0.5 ? 0 : 1);
        p.z = LANE_Z[p.lane] + (Math.random() - 0.5) * 1.2;
      }
      p.model.object.position.set(p.x, 0, p.z);
      p.model.object.rotation.y = Math.PI / 2;
      try { p.model.locomote(p.waiting ? 0 : p.speed); p.model.update(dt); } catch { /* model not ready */ }
    }
  }

  private flowTick() {
    // 1 Hz: share of crowd actually moving, plus queue pressure.
    let moving = 0, queued = 0;
    for (const p of this.peds) { if (p.waiting) queued++; else moving++; }
    const raw = this.peds.length ? Math.round((moving / this.peds.length) * 100) : 100;
    this.flow += (raw - this.flow) * 0.5;
    const jammed = this.flow < 55 || queued >= 5;
    if (this.active) {
      if (this.flow >= FLOW_TARGET) { this.good++; this.jamT = 0; this.jamPenalised = false; }
      else {
        if (jammed) {
          this.jamT++;
          if (this.jamT === 10) this.game.hud.toast('JAM!', 'The market stalls - wave the other lane');
          if (this.jamT === 15 && !this.jamPenalised) {
            this.jamPenalised = true;
            this.good = Math.max(0, this.good - 10);
            this.game.hud.toast('JAM TOO LONG', '10 seconds of good flow docked');
          }
        } else this.jamT = 0;
      }
      if (this.good >= SHIFT_GOOD) { this.endShift(true); return; }
      if (!this.openHours()) { this.endShift(false); return; }
      const left = Math.max(0, SHIFT_GOOD - this.good);
      this.setHud(`FLOW ${Math.round(this.flow)}%  GOOD ${this.good}s / ${SHIFT_GOOD}s  LANE ${this.openLane === 0 ? 'NORTH' : 'SOUTH'} ${Math.ceil(this.holdT)}s  QUEUE ${queued}`);
    }
    // Ring colours: open = green, closed with queue = red, closed empty = amber.
    for (let i = 0; i < 2; i++) {
      const q = this.peds.reduce((n, p) => n + (p.waiting && p.lane === i ? 1 : 0), 0);
      this.rings[i].setColor(i === this.openLane ? 0x3cdc5a : q > 0 ? 0xff4433 : 0xffc833);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    this.updateLanterns(this.game.time);
    this.game.frameBlips.push(this.blip);
    this.stepPeds(d);
    this.acc += d;
    if (this.acc >= 1) { this.acc -= 1; this.flowTick(); }
    const p = this.game.player.position;
    const nearPost = !this.game.player.vehicle && !this.game.dead && (p.x - UX) ** 2 + (p.z - UZ) ** 2 < 49;
    if (nearPost) {
      (this.game as any).interact?.offer({
        id: 'night-market-usher', x: UX, y: 1, z: UZ, r: 7, priority: 3,
        label: this.active ? `Wave lane ${this.openLane === 0 ? 'SOUTH' : 'NORTH'} - flow ${Math.round(this.flow)}%` : this.openHours() ? `Start usher shift - ${PAY.gig} dollars` : 'Usher shift 19:00-24:00',
        act: () => { if (this.active) this.wave(); else this.startShift(); },
      });
    }
    if (!this.active && this.lastHud !== '') this.setHud('');
  }

  start() { this.startShift(); }
  stop() { this.endShift(false); }
  cancel() { this.endShift(false); }
  abort() { this.endShift(false); }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      flow: Math.round(this.flow), good: this.good, openLane: this.openLane,
      peds: this.peds.length, banks: this.banks,
      hours: this.openHours(), playerCash: (this.game.player as any).cash ?? 0,
      cityPeds: ((this.game as any).pedestrians?.peds?.length ?? 0),
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    this.orbs?.dispose();
    this.orbs = null;
    this.lanternA?.dispose(); this.lanternB?.dispose();
    this.lanternA = null; this.lanternB = null;
    for (const g of this.geos) g.dispose();
    for (const m of this.ownedMats) m.dispose();
    for (const t of this.ownedTex) t.dispose();
    this.hud?.remove();
    delete (this.game as any).nightMarketUsher;
  }
}
