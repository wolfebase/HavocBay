/**
 * S385 - The Street Orchestra. Evening concert on the beach promenade south
 * of the city at (0, 525), stage towards the sea: a raised stage with 12 instanced musicians in 4 sections
 * (strings, brass, woodwind, drums) plus a conductor on a front podium, 80
 * instanced audience peds in 6 listening groups, string lights and a sound
 * ripple ring per section. Runs 17:00-20:00 daily.
 * E at the tip hat: 10 dollar 3-minute timing-bar set (8 hits, 3 misses ends
 * it) for 150-300 dollars. Shift+E at the hat: 5 dollar programme, +10 HP.
 * E at the conductor podium: 5-minute conducting shift, cue 6 sections in
 * order (A/D to pick, hold E 2 s) for 120-250 dollars.
 * One merged stage kit + musicians InstancedMesh + audience InstancedMesh +
 * one ripple InstancedMesh. No per-frame allocation.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const STAGE = { x: 0, z: 522, w: 16, d: 9, h: 0.9 };
const HAT = { x: 0, z: 530 };
const PODIUM = { x: -6, z: 529 };
const SECTIONS = ['strings', 'brass', 'woodwind', 'drums'] as const;
type Section = (typeof SECTIONS)[number];
const SECTION_COLOR: Record<Section, number> = { strings: 0xd9a441, brass: 0xffc93c, woodwind: 0x26c6d9, drums: 0xff6a4d };
const SECTION_POS: Record<Section, { x: number; z: number }> = {
  strings: { x: -3.5, z: 519.5 }, brass: { x: 4, z: 519.5 }, woodwind: { x: -4.5, z: 524.5 }, drums: { x: 4.25, z: 524.5 },
};
// 4 strings, 3 brass, 3 woodwind, 2 drums = 12 musicians on the deck
const MUSICIANS: { x: number; z: number; section: Section }[] = [
  { x: -6.5, z: 519.5, section: 'strings' }, { x: -4.5, z: 519.5, section: 'strings' },
  { x: -2.5, z: 519.5, section: 'strings' }, { x: -0.5, z: 519.5, section: 'strings' },
  { x: 2, z: 519.5, section: 'brass' }, { x: 4, z: 519.5, section: 'brass' }, { x: 6, z: 519.5, section: 'brass' },
  { x: -6.5, z: 524.5, section: 'woodwind' }, { x: -4.5, z: 524.5, section: 'woodwind' }, { x: -2.5, z: 524.5, section: 'woodwind' },
  { x: 3, z: 524.5, section: 'drums' }, { x: 5.5, z: 524.5, section: 'drums' },
];
const CUES: Section[] = ['strings', 'brass', 'woodwind', 'drums', 'strings', 'brass'];
const POLES: [number, number][] = [[-8, 527.5], [8, 527.5], [-19, 537], [19, 537]];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z); parts.push(tint(flat(g), hex));
}
function personGeo(withInstrument: boolean): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  part(p, new THREE.BoxGeometry(0.42, 0.62, 0.26), 0, 1.05, 0, 0, 0, 0, 0xffffff);
  part(p, new THREE.SphereGeometry(0.15, 10, 8), 0, 1.55, 0, 0, 0, 0, 0xe8b88a);
  part(p, new THREE.BoxGeometry(0.1, 0.5, 0.1), -0.28, 1.05, 0, 0, 0, 0, 0xffffff);
  part(p, new THREE.BoxGeometry(0.1, 0.5, 0.1), 0.28, 1.05, 0, 0, 0, 0, 0xffffff);
  part(p, new THREE.BoxGeometry(0.11, 0.55, 0.11), -0.13, 0.42, 0, 0, 0, 0, 0x2b3a55);
  part(p, new THREE.BoxGeometry(0.11, 0.55, 0.11), 0.13, 0.42, 0, 0, 0, 0, 0x2b3a55);
  if (withInstrument) {
    part(p, new THREE.BoxGeometry(0.52, 0.36, 0.1), 0, 1.08, 0.3, 0, 0, 0, 0xd9a441);
    part(p, new THREE.BoxGeometry(0.5, 0.09, 0.09), 0, 1.34, 0.22, 0.5, 0, 0, 0xffd23e);
  }
  return mergeGeometries(p, false)!;
}

export class StreetOrchestra implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private group = new THREE.Group();
  private musicians!: THREE.InstancedMesh;
  private audience!: THREE.InstancedMesh;
  private ripples!: THREE.InstancedMesh;
  private hint: HTMLDivElement; private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private near = false; private announced = false;
  private set = false; private setT = 0; private hits = 0; private misses = 0;
  private shift = false; private shiftT = 0; private cueIdx = 0; private sel = 0; private hold = 0; private wrongT = 0; private wrongCd = 0;
  private progCd = 0;
  private ax = new Float32Array(80); private az = new Float32Array(80); private aGroup = new Uint8Array(80); private aPhase = new Float32Array(80);
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3(1, 1, 1);
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).orchestra = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #ffd23e;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.buildKit();
    this.musicians = new THREE.InstancedMesh(personGeo(true), mats.std({ vertexColors: true, roughness: 0.65 }), 13);
    this.musicians.name = 'orchestra-musicians'; this.musicians.frustumCulled = false; this.musicians.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 12; i++) { this.tmp.setHex(SECTION_COLOR[MUSICIANS[i].section]); this.musicians.setColorAt(i, this.tmp); }
    this.tmp.setHex(0x181a22); this.musicians.setColorAt(12, this.tmp);
    if (this.musicians.instanceColor) this.musicians.instanceColor.needsUpdate = true;
    this.group.add(this.musicians);
    this.audience = new THREE.InstancedMesh(personGeo(false), mats.std({ vertexColors: true, roughness: 0.8 }), 80);
    this.audience.name = 'orchestra-audience'; this.audience.frustumCulled = false; this.audience.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 80; i++) { this.tmp.setHSL((i * 0.6180339887) % 1, 0.6, 0.55); this.audience.setColorAt(i, this.tmp); }
    if (this.audience.instanceColor) this.audience.instanceColor.needsUpdate = true;
    this.group.add(this.audience);
    this.folk = dressPeople(this.audience, 'casual', { trial: true, owner: this.audience, act: (i) => (i % 5 ? 'stand' : 'clap') });
    this.ripples = new THREE.InstancedMesh(new THREE.TorusGeometry(1, 0.06, 6, 32), mats.uniqueBasic({ color: 0xffd23e, transparent: true, opacity: 0.4, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }), 4);
    this.ripples.name = 'orchestra-ripples'; this.ripples.frustumCulled = false; this.ripples.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.ripples);
    this.group.position.y = 0.1; // sand at the new beach place
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    let i = 0;
    for (let r = 0; r < 4 && i < 80; r++) for (let c = 0; c < 20; c++, i++) {
      this.ax[i] = -19 + c * 2 + ((r * 5 + c * 3) % 3 - 1) * 0.4;
      this.az[i] = 531 + r * 2.6;
      this.aGroup[i] = r % 6; this.aPhase[i] = r * 0.6 + c * 0.21;
    }
    this.refreshAll(0);
  }

  debug() {
    return { active: this.isOpen(), visible: this.group.visible, musicians: 12, audience: 80, set: this.set, hits: this.hits, shift: this.shift, cue: this.cueIdx, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= 17 && h < 20; }
  private nearDist() { return Math.hypot(this.game.player.position.x - STAGE.x, this.game.player.position.z - STAGE.z); }
  private charge(cost: number, what: string): boolean {
    if (this.game.player.cash < cost) { this.game.bus.emit('toast', { big: what, small: `Costs ${cost} dollars` }); return false; }
    this.game.bus.emit('cash', { amount: -cost, reason: what }); return true;
  }
  private setHint(t: string) { if (t === this.lastHint) return; this.lastHint = t; this.hint.textContent = t; this.hint.style.opacity = t ? '1' : '0'; }
  private setHud(t: string) { if (t === this.lastHud) return; this.lastHud = t; this.hud.textContent = t; this.hud.style.opacity = t ? '1' : '0'; }

  private buildKit() {
    const p: THREE.BufferGeometry[] = [];
    part(p, new THREE.BoxGeometry(STAGE.w, STAGE.h, STAGE.d), STAGE.x, STAGE.h / 2, STAGE.z, 0, 0, 0, 0x37404f);
    part(p, new THREE.BoxGeometry(STAGE.w + 0.6, 0.12, STAGE.d + 0.6), STAGE.x, STAGE.h + 0.06, STAGE.z, 0, 0, 0, 0x8a5a2a);
    part(p, new THREE.BoxGeometry(2.4, STAGE.h, 0.6), STAGE.x - 7.2, STAGE.h / 2, STAGE.z + 4.7, 0, 0, 0, 0x8a5a2a);
    part(p, new THREE.BoxGeometry(2.4, STAGE.h, 0.6), STAGE.x + 7.2, STAGE.h / 2, STAGE.z + 4.7, 0, 0, 0, 0x8a5a2a);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      part(p, new THREE.BoxGeometry(0.35, 4.6, 0.35), STAGE.x + sx * 7.8, 2.3, STAGE.z + sz * 4.2, 0, 0, 0, 0x2b3040);
    }
    part(p, new THREE.BoxGeometry(STAGE.w + 2.4, 0.3, STAGE.d + 2.2), STAGE.x, 4.8, STAGE.z, 0, 0, 0, 0x6a1f2a);
    part(p, new THREE.BoxGeometry(10, 1.6, 0.25), STAGE.x, 3.6, STAGE.z - 4.55, 0, 0, 0, 0x1c1f2a);
    for (let k = 0; k < 5; k++) part(p, new THREE.BoxGeometry(1.5, 1.1, 0.1), STAGE.x - 4 + k * 2, 3.6, STAGE.z - 4.42, 0, 0, 0, [0xffd23e, 0x26c6d9, 0xff7a1a, 0x2fa84f, 0x9b30ff][k]);
    // music stands + drum kit + amps on the deck
    for (let k = 0; k < 6; k++) part(p, new THREE.BoxGeometry(0.7, 0.5, 0.06), STAGE.x - 6 + k * 2.6, STAGE.h + 1.05, STAGE.z - 1.2, 0.3, 0, 0, 0x22262f);
    for (const dx of [-0.8, 0, 0.8]) part(p, new THREE.CylinderGeometry(0.55 - Math.abs(dx) * 0.2, 0.55 - Math.abs(dx) * 0.2, 0.5, 12), STAGE.x + 5.2 + dx, STAGE.h + 0.25, STAGE.z - 0.5, 0, 0, 0, 0xd8d8dc);
    for (const sx of [-1, 1]) {
      part(p, new THREE.BoxGeometry(1.4, 2.2, 1.0), STAGE.x + sx * 7.4, STAGE.h + 1.1, STAGE.z - 2.5, 0, 0, 0, 0x14161f);
      part(p, new THREE.BoxGeometry(1.1, 0.6, 0.3), STAGE.x + sx * 7.4, STAGE.h + 2.0, STAGE.z - 1.9, 0, 0, 0, 0x26c6d9);
    }
    // conductor podium + tip hat (gold, front of stage)
    part(p, new THREE.BoxGeometry(1.2, 1.0, 0.7), PODIUM.x, 0.5, PODIUM.z, 0, 0, 0, 0x6a3d1e);
    part(p, new THREE.CylinderGeometry(0.34, 0.4, 0.22, 12), HAT.x, 0.11, HAT.z, 0, 0, 0, 0x8a5a2a);
    part(p, new THREE.CylinderGeometry(0.62, 0.62, 0.06, 14), HAT.x, 0.24, HAT.z, 0, 0, 0, 0xffd23e);
    part(p, new THREE.CylinderGeometry(0.3, 0.34, 0.28, 12), HAT.x, 0.38, HAT.z, 0, 0, 0, 0xffd23e);
    // string-light poles + sagging bulb runs
    for (const [x, z] of POLES) {
      part(p, new THREE.CylinderGeometry(0.09, 0.11, 3.4, 6), x, 1.7, z, 0, 0, 0, 0x3a4156);
      part(p, new THREE.SphereGeometry(0.16, 8, 6), x, 3.45, z, 0, 0, 0, 0xfff3d8);
    }
    const runs: [[number, number], [number, number]][] = [[POLES[0], POLES[1]], [POLES[0], POLES[2]], [POLES[1], POLES[3]], [POLES[2], POLES[3]]];
    runs.forEach(([a, b], ri) => {
      for (let k = 1; k <= 7; k++) {
        const f = k / 8, x = a[0] + (b[0] - a[0]) * f, z = a[1] + (b[1] - a[1]) * f;
        part(p, new THREE.SphereGeometry(0.13, 6, 5), x, 3.3 - Math.sin(f * Math.PI) * 0.7, z, 0, 0, 0, (k + ri) % 2 ? 0xffd23e : 0xff7a1a);
      }
    });
    // rope barrier in front of the stage
    for (const dx of [-6, -3, 0, 3, 6]) part(p, new THREE.BoxGeometry(0.12, 0.9, 0.12), STAGE.x + dx, 0.45, STAGE.z + 4.9, 0, 0, 0, 0xd8d8dc);
    const kit = new THREE.Mesh(mergeGeometries(p, false)!, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }));
    kit.name = 'orchestra-kit'; kit.frustumCulled = false; this.group.add(kit);
    this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(STAGE.w / 2, STAGE.h / 2, STAGE.d / 2).setTranslation(STAGE.x, 0.1 + STAGE.h / 2, STAGE.z));
  }

  private refreshAll(t: number) {
    this.scl.set(1, 1, 1);
    const tempo: Record<Section, number> = { strings: 2.2, brass: 1.8, woodwind: 2.6, drums: 4.2 };
    for (let i = 0; i < 12; i++) {
      const m = MUSICIANS[i], sp = tempo[m.section];
      const bob = Math.abs(Math.sin(t * sp + i * 0.9)) * (m.section === 'drums' ? 0.14 : 0.06);
      this.euler.set(0, 0, Math.sin(t * sp + i * 0.9) * 0.1, 'YXZ'); this.quat.setFromEuler(this.euler);
      this.mat.compose(this.pos.set(m.x, STAGE.h + bob, m.z), this.quat, this.scl); this.musicians.setMatrixAt(i, this.mat);
    }
    // conductor (index 12): baton sway on the podium, facing the stage
    this.euler.set(0, Math.PI, Math.sin(t * 3.1) * 0.16, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.mat.compose(this.pos.set(PODIUM.x, Math.abs(Math.sin(t * 3.1)) * 0.05, PODIUM.z), this.quat, this.scl); this.musicians.setMatrixAt(12, this.mat);
    this.musicians.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < 80; i++) {
      const wave = Math.abs(Math.sin(t * 3 + this.aPhase[i] + this.aGroup[i] * 0.9)) * 0.16;
      this.euler.set(0, Math.PI, Math.sin(t * 1.4 + this.aPhase[i]) * 0.06, 'YXZ'); this.quat.setFromEuler(this.euler);
      this.mat.compose(this.pos.set(this.ax[i], wave, this.az[i]), this.quat, this.scl); this.audience.setMatrixAt(i, this.mat);
    }
    this.audience.instanceMatrix.needsUpdate = true;
    const rm = this.ripples.material as THREE.MeshBasicMaterial;
    rm.opacity = 0.35 + Math.sin(t * 4) * 0.1;
    for (let k = 0; k < 4; k++) {
      const ph = (t * 0.55 + k * 0.25) % 1, s = 1 + ph * 5;
      this.euler.set(-Math.PI / 2, 0, 0, 'YXZ'); this.quat.setFromEuler(this.euler);
      this.mat.compose(this.pos.set(SECTION_POS[SECTIONS[k]].x, STAGE.h + 0.25, SECTION_POS[SECTIONS[k]].z), this.quat, this.scl.set(s, s, s));
      this.ripples.setMatrixAt(k, this.mat);
    }
    this.ripples.instanceMatrix.needsUpdate = true;
  }

  private startSet() {
    if (!this.charge(10, 'ORCHESTRA SET')) return;
    this.set = true; this.setT = 0; this.hits = 0; this.misses = 0;
    this.game.bus.emit('toast', { big: 'STREET ORCHESTRA', small: 'Hit E in the green zone 8 times - 3 misses ends the set' });
  }
  private endSet(paid: boolean) {
    this.set = false; this.setHud('');
    if (paid) {
      const pay = 150 + Math.floor(150 * Math.max(0, 1 - this.setT / 180));
      this.game.bus.emit('cash', { amount: pay, reason: 'orchestra set' });
      this.game.bus.emit('toast', { big: 'SET COMPLETE!', small: `+${pay} dollars - the plaza applauds` });
    } else this.game.bus.emit('toast', { big: 'SET OVER', small: 'No pay - the crowd drifts away' });
  }
  private startShift() {
    if (this.shift) return;
    this.shift = true; this.shiftT = 0; this.cueIdx = 0; this.sel = 0; this.hold = 0; this.wrongT = 0;
    this.game.bus.emit('toast', { big: 'CONDUCTING SHIFT', small: 'Cue 6 sections in order: A/D to pick, hold E 2 s on the right one' });
  }
  private endShift(pay: number, reason: string) {
    this.shift = false; this.hold = 0; this.setHud('');
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'conducting shift' });
    this.game.bus.emit('toast', { big: 'CONDUCTOR', small: reason });
  }
  private buyProgramme() {
    if (this.progCd > 0) return;
    if (!this.charge(5, 'PROGRAMME')) return;
    this.progCd = 30; this.game.player.health = Math.min(100, this.game.player.health + 10);
    this.game.bus.emit('toast', { big: 'PROGRAMME', small: '+10 HP - every tune, explained' });
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game;
    this.progCd = Math.max(0, this.progCd - dt); this.wrongCd = Math.max(0, this.wrongCd - dt);
    const near = this.nearDist() <= 600, open = this.isOpen();
    const want = near && open;
    if (this.near !== near || want !== this.group.visible) {
      this.group.visible = want;
      if (!want && this.set) this.endSet(false);
      if (!want && this.shift) this.endShift(0, 'Walked away - shift ended');
      if (!want) this.setHint('');
    }
    if (!want) { this.near = near; return; }
    this.near = near;
    if (!this.announced) { this.announced = true; g.bus.emit('toast', { big: 'STREET ORCHESTRA', small: '17:00-20:00 - tip hat sets and conducting shifts' }); }
    g.frameBlips.push({ x: STAGE.x, z: STAGE.z, color: '#ffd23e', size: 1.5 });
    this.refreshAll(g.time);
    if (this.set) {
      this.setT += dt;
      if (this.setT >= 180) { this.endSet(false); return; }
      if (Math.hypot(g.player.position.x - HAT.x, g.player.position.z - HAT.z) > 8) { this.endSet(false); return; }
      const pos = Math.sin(this.setT * 2.2) * 0.5 + 0.5;
      if (g.input.pressed('KeyE')) {
        if (pos >= 0.42 && pos <= 0.58) { this.hits++; g.shake += 0.005; if (this.hits >= 8) { this.endSet(true); return; } }
        else if (++this.misses >= 3) { this.endSet(false); return; }
      }
      this.hudT -= dt;
      if (this.hudT <= 0) {
        this.hudT = 0.08;
        let bar = ''; for (let k = 0; k <= 20; k++) bar += k === Math.round(pos * 20) ? '|' : (k >= 9 && k <= 12 ? '=' : '-');
        this.setHud(`SET  ·  hits ${this.hits}/8  ·  misses ${this.misses}/3  ·  ${Math.ceil(180 - this.setT)}s\n${bar}\nHit E in the green zone`);
      }
      return;
    }
    if (this.shift) {
      this.shiftT += dt;
      if (this.shiftT >= 300) { this.endShift(0, 'Out of time - the band packs up'); return; }
      if (Math.hypot(g.player.position.x - PODIUM.x, g.player.position.z - PODIUM.z) > 8) { this.endShift(0, 'Walked away - shift ended'); return; }
      if (g.input.pressed('KeyA')) this.sel = (this.sel + 3) % 4;
      if (g.input.pressed('KeyD')) this.sel = (this.sel + 1) % 4;
      const wantCue = CUES[this.cueIdx];
      if (g.input.down('KeyE')) {
        if (SECTIONS[this.sel] === wantCue) {
          this.wrongT = 0; this.hold += dt;
          if (this.hold >= 2) {
            this.hold = 0; this.cueIdx++;
            if (this.cueIdx >= CUES.length) { this.endShift(120 + Math.floor(130 * Math.max(0, 1 - this.shiftT / 300)), 'All 6 cues landed - the crowd roars'); return; }
            g.bus.emit('toast', { big: `CUE ${this.cueIdx}/6`, small: `Cued ${wantCue} - next: ${CUES[this.cueIdx]}` });
          }
        } else {
          this.hold = 0; this.wrongT += dt;
          if (this.wrongT >= 0.7) {
            this.wrongT = 0;
            if (this.wrongCd <= 0) { this.wrongCd = 2; g.bus.emit('toast', { big: 'WRONG CUE', small: `That was ${SECTIONS[this.sel]} - hold E on ${wantCue}` }); }
          }
        }
      } else { this.hold = 0; this.wrongT = 0; }
      this.hudT -= dt;
      if (this.hudT <= 0) {
        this.hudT = 0.1;
        this.setHud(`CONDUCTING  ·  cue ${this.cueIdx + 1}/6  ·  ${Math.ceil(300 - this.shiftT)}s left\nNeed: ${wantCue.toUpperCase()}   Picked: ${SECTIONS[this.sel].toUpperCase()} (${Math.floor(this.hold * 50)}%)\nA/D to pick, hold E 2 s`);
      }
      return;
    }
    if (g.player.vehicle || g.dead) { this.setHint(''); return; }
    const p = g.player.position;
    const dHat = Math.hypot(p.x - HAT.x, p.z - HAT.z);
    const dPod = Math.hypot(p.x - PODIUM.x, p.z - PODIUM.z);
    if (dHat < 3.5) {
      this.setHint(this.progCd > 0 ? 'E - 3-minute set · 10 dollars  (programme ready soon)' : 'E - 3-minute set · 10 dollars  ·  Shift+E - programme 5 dollars, +10 HP');
      if (g.input.pressed('KeyE')) {
        if (g.input.down('ShiftLeft') || g.input.down('ShiftRight')) this.buyProgramme(); else this.startSet();
      }
    } else if (dPod < 3.5) {
      this.setHint('E - Conducting shift · 5 minutes, cue 6 sections');
      if (g.input.pressed('KeyE')) this.startShift();
    } else this.setHint('');
  }
}
