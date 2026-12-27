/**
 * S1135 - Seal Chase Derby: chase the seals, tag them all.
 * At the sand haul-out at (-130, 540), 08:00-17:00, an interact.offer
 * (on foot) starts a 4-minute derby: 4 blipped seal hauls in order, hold
 * 1 s at each haul to tag a seal. Each tag pays PAY.petty (double on a
 * haul with 3+ seals, +25% while wanted); finishing pays PAY.gig.
 * A tide surge every 30 s sends the seals to sea - a tag mid-surge
 * costs 10 s. A gull shadow circles the sand.
 *
 * Checked src/world/Seals.ts first: it keeps all 14 seals in one
 * InstancedMesh with no per-seal positions exposed, so the derby
 * builds its own 12-seal haul-out (one InstancedMesh, one inst haul
 * batch, one blip) and falls back to (-130, 540) regardless.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const CX = -130, CZ = 540;
const NEAR = 200;
const ROUND_SECONDS = 240;
const SURGE_EVERY = 30;
const SURGE_SECS = 6;
const OPEN_H = 8, CLOSE_H = 17;
const HAUL_R = 4;

interface Haul { x: number; z: number; seals: number; name: string; }

const HAULS: Haul[] = [
  { x: -155, z: 522, seals: 2, name: 'West Rocks' },
  { x: -105, z: 528, seals: 3, name: 'East Sandbar' },
  { x: -148, z: 568, seals: 4, name: 'South Flats' },
  { x: -111, z: 572, seals: 3, name: 'Far Haul' },
];
const COATS = [0x8a8f96, 0x6b7280, 0x9aa0a6, 0x7a6a58, 0x5d6066, 0xa8a29a, 0x848a8e, 0x707880];
const SEAL_N = 12; // 3 per haul

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, a = new Float32Array(n * 3), c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };

function sealGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(1, 12, 9); body.scale(0.38, 0.3, 1.05); body.translate(0, 0.22, 0);
  parts.push(tint(flat(body), 0xffffff));
  const head = new THREE.SphereGeometry(0.27, 11, 8); head.translate(0, 0.34, 0.98);
  parts.push(tint(flat(head), 0xf0ece2));
  const muzzle = new THREE.BoxGeometry(0.22, 0.13, 0.22); muzzle.translate(0, 0.29, 1.22);
  parts.push(tint(flat(muzzle), 0xcbbfa8));
  for (const s of [-1, 1]) {
    const flip = new THREE.BoxGeometry(0.42, 0.05, 0.22); flip.rotateZ(s * 0.5); flip.translate(s * 0.42, 0.14, 0.55);
    parts.push(tint(flat(flip), 0xe8e2d4));
    const fluke = new THREE.BoxGeometry(0.34, 0.05, 0.34); fluke.rotateZ(s * 0.45); fluke.rotateX(-0.35); fluke.translate(s * 0.2, 0.2, -1.12);
    parts.push(tint(flat(fluke), 0xe8e2d4));
  }
  const tail = new THREE.CylinderGeometry(0.1, 0.16, 0.35, 7); tail.rotateX(Math.PI / 2); tail.translate(0, 0.22, -1.08);
  parts.push(tint(flat(tail), 0xf0ece2));
  return mergeGeometries(parts, false)!;
}

export class SealChaseDerby implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private sealMesh!: THREE.InstancedMesh;
  private hauls!: InstBatch;
  private startRing!: InstHandle;
  private beam!: InstHandle;
  private gull!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private signMat = mats.unique({ color: 0x2a1a08, emissive: 0xffd23f, emissiveIntensity: 0.9, roughness: 0.4 });
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private surgeIn = SURGE_EVERY;
  private surgeLeft = 0;
  private wins = 0;
  private realSeals = false;
  private mat = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private pos = new THREE.Vector3();
  private scl = new THREE.Vector3();
  private tmp = new THREE.Color();
  private sealPhase = new Float32Array(SEAL_N);
  private sealOff: { x: number; z: number }[] = [];

  constructor(private game: Game) {
    (game as any).sealChaseDerby = this;
    this.group.name = 'seal-chase-derby';
    game.gfx.scene.add(this.group);
    try { this.realSeals = !!game.feature('Seals')?.debug; } catch { /* seals optional */ }
    for (let i = 0; i < SEAL_N; i++) {
      this.sealPhase[i] = i * 1.37;
      const a = (i % 3) * (Math.PI * 2 / 3) + 0.5;
      this.sealOff.push({ x: Math.cos(a) * 1.6, z: Math.sin(a) * 1.6 });
    }
    this.buildKit();
    this.buildSeals();
    this.hauls = inst.batch('ring', HAULS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 1, 2.2) });
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.2, sy: 16, sz: 1.2, color: 0xffd23f, owner: this.group, visible: false });
    this.gull = inst.add('orb', { x: CX, y: 0.35, z: CZ, sx: 1.5, sy: 0.35, sz: 1.5, color: 0x1c2024, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9c8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.load();
    game.bus.on('playerDied', () => { if (!this.disposed) this.endDerby(false, 'You went down mid-derby'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'seal-derby', name: 'SEAL DERBY', glyph: 'S', bg: '#2a6f8a',
        rows: () => [
          { t: 'Seal Chase Derby', s: this.active ? `Haul ${this.idx + 1}/${HAULS.length} - ${Math.ceil(this.timeLeft)}s left` : `08:00-17:00, 4 hauls, finish pays ${PAY.gig} dollars`, c: '#8ad8ff' },
          { t: 'Start a derby', s: this.active ? 'Derby live' : `Finish pays ${PAY.gig} dollars`, act: () => this.startDerby() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => { g.translate(x, y, z); parts.push(tint(flat(g), hex)); };
    add(new THREE.CylinderGeometry(9, 10.5, 0.4, 22), 0xd9c68a, CX, 0.2, CZ);
    for (const [dx, dz, r] of [[-4.5, -3, 1.0], [4, 3.5, 1.2], [5.5, -2.5, 0.8], [-3.5, 4, 0.7]] as [number, number, number][]) {
      const rock = new THREE.SphereGeometry(r, 9, 7); rock.scale(1, 0.55, 1);
      add(rock, 0x7d7d78, CX + dx, 0.45, CZ + dz);
    }
    for (const dx of [-3, 3]) add(new THREE.BoxGeometry(0.22, 2.6, 0.22), 0x5a4632, CX + dx, 1.3, CZ - 4);
    add(new THREE.BoxGeometry(7, 0.18, 0.9), 0x7a5a38, CX, 2.6, CZ - 4);
    add(new THREE.BoxGeometry(1.2, 0.8, 1.0), 0x9a7a4a, CX - 5, 0.4, CZ + 3);
    add(new THREE.BoxGeometry(1.3, 0.1, 1.1), 0xb08a54, CX - 5, 0.85, CZ + 3);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
    mesh.name = 'seal-derby-sand'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    const sign = new THREE.Mesh(new THREE.BoxGeometry(0.18, 1.0, 6.4), this.signMat);
    sign.position.set(CX, 3.3, CZ - 4); sign.castShadow = false;
    this.group.add(sign);
  }

  private buildSeals() {
    this.sealMesh = new THREE.InstancedMesh(sealGeometry(), mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.02 }), SEAL_N);
    this.sealMesh.name = 'seal-derby-seals'; this.sealMesh.frustumCulled = false; this.sealMesh.visible = false;
    this.sealMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < SEAL_N; i++) this.tmp.setHex(COATS[i % COATS.length]), this.sealMesh.setColorAt(i, this.tmp);
    if (this.sealMesh.instanceColor) this.sealMesh.instanceColor.needsUpdate = true;
    this.mat.makeScale(0.001, 1, 0.001).setPosition(0, -999, 0);
    for (let i = 0; i < SEAL_N; i++) this.sealMesh.setMatrixAt(i, this.mat);
    this.group.add(this.sealMesh);
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private wantedLevel(): number { try { return this.game.wanted?.level ?? 0; } catch { return 0; } }
  private tagPay(haul: Haul): number {
    const base = haul.seals >= 3 ? PAY.petty * 2 : PAY.petty;
    return this.wantedLevel() > 0 ? Math.round(base * 1.25) : base;
  }
  private haulOf(i: number): Haul { return HAULS[Math.min(HAULS.length - 1, Math.floor(i / 3))]; }

  private startDerby() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('SEAL DERBY', 'Stand on the sand at the haul-out first'); return; }
    if (!this.openHours()) { this.game.hud.toast('DERBY CLOSED', 'Derbies run 08:00-17:00'); return; }
    this.active = true; this.idx = 0; this.timeLeft = ROUND_SECONDS;
    this.surgeIn = SURGE_EVERY; this.surgeLeft = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'seal-chase-derby', text: 'Tag all 4 seal hauls before the clock runs out' });
    this.game.hud.toast('SEAL CHASE DERBY!', `Tag 4 hauls in 4 minutes - finish pays ${PAY.gig} dollars${this.realSeals ? ' (harbour seals nearby)' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private tag() {
    if (!this.active) return;
    const haul = HAULS[this.idx];
    if (!haul) return;
    const surging = this.surgeLeft > 0;
    const pay = this.tagPay(haul);
    if (surging) this.timeLeft -= 10;
    this.game.bus.emit('cash', { amount: pay, reason: `seal tagged at ${haul.name}` });
    this.game.hud.toast(surging ? `TAGGED MID-SURGE - ${this.idx + 1}/${HAULS.length}` : `SEAL TAGGED - ${this.idx + 1}/${HAULS.length}`,
      `+${pay} dollars${haul.seals >= 3 ? ' (big haul double)' : ''}${this.wantedLevel() > 0 ? ' (wanted +25%)' : ''}${surging ? ' - tide cost 10 seconds' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.idx++;
    if (this.idx >= HAULS.length) this.finishDerby();
  }

  private finishDerby() {
    this.wins++; this.save();
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'seal chase derby complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'seal-chase-derby', text: `All 4 hauls tagged - +${PAY.gig} dollars` });
    this.game.hud.toast('DERBY BANKED!', `All 4 hauls tagged - +${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.endDerby(true);
  }

  private endDerby(_ok = false, why = '') {
    if (!this.active) return;
    this.active = false; this.idx = 0; this.surgeLeft = 0;
    this.beam.setVisible(false); this.setHud('');
    if (!_ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'seal-chase-derby', text: why });
      this.game.hud.toast('DERBY OVER', why);
    }
  }

  private updateSeals(dt: number) {
    const t = this.game.time;
    const surgeK = this.surgeLeft > 0 ? 1 - this.surgeLeft / SURGE_SECS : 0;
    for (let i = 0; i < SEAL_N; i++) {
      const haul = this.haulOf(i);
      const off = this.sealOff[i];
      let x = haul.x + off.x, z = haul.z + off.z, y = 0.35 + Math.sin(t * 2.2 + this.sealPhase[i]) * 0.05;
      if (this.active && i >= this.idx * 3 && i < (this.idx + 1) * 3 && this.surgeLeft > 0) {
        // current haul is swept seaward (+z, away from the sand centre)
        z += surgeK * 7; y -= surgeK * 0.25;
      }
      this.pos.set(x, y, z);
      this.euler.set(Math.sin(t * 1.4 + this.sealPhase[i]) * 0.1, Math.atan2(CX - x, CZ - z) + Math.sin(t * 0.8 + this.sealPhase[i]) * 0.3, 0, 'YXZ');
      this.quat.setFromEuler(this.euler);
      this.scl.setScalar(0.95 + (i % 3) * 0.08);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.sealMesh.setMatrixAt(i, this.mat);
    }
    this.sealMesh.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = near || this.active;
    this.sealMesh.visible = near || this.active;
    if (!near && !this.active) { this.setHud(''); this.gull.setVisible(false); return; }
    this.signMat.emissiveIntensity = 0.7 + Math.sin(this.game.time * 3) * 0.3;
    // Gull shadow circles the sand (faster during a surge).
    const ga = this.game.time * (this.surgeLeft > 0 ? 1.1 : 0.3);
    this.gull.setTRS(CX + Math.cos(ga) * 12, 0.35, CZ + Math.sin(ga) * 12, 1.5, 0.35, 1.5);
    this.gull.setVisible(near || this.active);
    if (this.sealMesh.visible) this.updateSeals(dt);

    if (!this.active) {
      this.startRing.set(CX, 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
      this.startRing.setVisible(near);
      this.beam.setVisible(false);
      for (let i = 0; i < HAULS.length; i++) {
        this.hauls.setMatrixAt(i, this.mat.makeTranslation(HAULS[i].x, 0.06, HAULS[i].z));
        this.hauls.setColorAt(i, this.tmp.setHex(0x5a7a8a));
      }
      this.hauls.visible = near;
      if (near) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.openHours() ? '#ffd23f' : '#888888'; this.blip.size = 8; this.game.frameBlips.push(this.blip); }
      const p = this.game.player.position;
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'seal-derby-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: this.openHours() ? `Start seal derby - 4 hauls, finish pays ${PAY.gig} dollars` : 'Seal derby closed - open 08:00-17:00',
          act: () => this.startDerby(),
        });
      }
      this.setHud(near ? `SEAL DERBY - 4 hauls, each ${PAY.petty} dollars${this.wantedLevel() > 0 ? ' (+25% while wanted)' : ''}, finish ${PAY.gig} dollars - derbies won ${this.wins}${this.openHours() ? '' : ' - CLOSED 08:00-17:00'}` : '');
      return;
    }

    // Derby live.
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endDerby(false, 'Out of time - the seals scattered'); return; }
    if (this.surgeLeft > 0) this.surgeLeft -= dt;
    else {
      this.surgeIn -= dt;
      if (this.surgeIn <= 0) {
        this.surgeLeft = SURGE_SECS; this.surgeIn = SURGE_EVERY;
        this.game.hud.toast('TIDE SURGE!', 'The seals are heading for sea - a tag now costs 10 seconds');
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.45 }); } catch { /* optional */ }
      }
    }
    const haul = HAULS[this.idx];
    if (!haul) { this.finishDerby(); return; }
    for (let i = 0; i < HAULS.length; i++) {
      this.hauls.setMatrixAt(i, this.mat.makeTranslation(HAULS[i].x, 0.06, HAULS[i].z));
      if (i < this.idx) this.tmp.setHex(0x3cdc5a);
      else if (i === this.idx) this.tmp.setHex(this.surgeLeft > 0 ? 0xff5a3c : 0xffd23f);
      else this.tmp.setHex(0x5a7a8a);
      this.hauls.setColorAt(i, this.tmp);
    }
    this.hauls.visible = true;
    this.beam.setTRS(haul.x, 0, haul.z, 1.2, 16, 1.2);
    this.beam.setColor(this.surgeLeft > 0 ? 0xff5a3c : 0xffd23f);
    this.beam.setVisible(true);
    this.startRing.setVisible(false);
    this.blip.x = haul.x; this.blip.z = haul.z; this.blip.color = '#ffd23f'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const dist = Math.hypot(p.x - haul.x, p.z - haul.z);
    if (!this.game.dead && !this.game.player.vehicle && dist < HAUL_R + 1.5) {
      (this.game as any).interact?.offer({
        id: `seal-derby-haul-${this.idx}`, x: haul.x, y: 1.2, z: haul.z, r: 4, priority: 6, hold: 1,
        label: `Tag a seal at ${haul.name} ${this.idx + 1}/${HAULS.length} - hold to work, +${this.tagPay(haul)} dollars${haul.seals >= 3 ? ' (big haul double)' : ''}${this.wantedLevel() > 0 ? ' (wanted +25%)' : ''}${this.surgeLeft > 0 ? ' - SURGE: costs 10s' : ''}`,
        act: () => this.tag(),
      });
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`SEAL DERBY - ${haul.name} ${this.idx + 1}/${HAULS.length} - tagged ${this.idx} - ${Math.round(dist)}m away - ${mins}:${String(secs).padStart(2, '0')} left${this.surgeLeft > 0 ? ` - TIDE SURGE ${Math.ceil(this.surgeLeft)}s` : ` - surge in ${Math.ceil(this.surgeIn)}s`}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, idx: this.idx, tagged: this.idx,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      surgeLeft: Math.max(0, Math.round(this.surgeLeft * 10) / 10), surgeIn: Math.max(0, Math.round(this.surgeIn * 10) / 10),
      open: this.openHours(), wins: this.wins, seals: SEAL_N, realSeals: this.realSeals, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private load() { try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-seal-derby') ?? '{}').wins) || 0; } catch { this.wins = 0; } }
  private save() { try { localStorage.setItem('havocbay-seal-derby', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }

  dispose() {
    this.disposed = true; this.active = false;
    try { this.startRing.remove(); this.beam.remove(); this.gull.remove(); } catch { /* gone */ }
    try { this.hauls.dispose(); } catch { /* gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).sealChaseDerby;
  }
}
