/**
 * S981 - Pinball Cabinet Heist: stack the machines, dodge the league.
 * At (-123,-123), 19:00-01:00, an on-foot interact.offer starts a 4-minute
 * heist: 4 blipped pinball cabinets in order, hold 1.5 s at each to crack its
 * glass (+PAY.petty, +25% while wanted). Finishing pays PAY.score.
 * A league rival ped plays one cabinet per minute; being caught within 3 m
 * costs 10 s. Verifies game.feature('ArcadeFrontDefence') for a cabinet
 * layout first (?.), else builds merged cabinet boxes at the fallback.
 * Perf: 4 cabinet meshes, one ped, one blip, one ring; idle outside hours
 * or when the camera is > 300 m and no heist is running.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Getaway } from './Getaway';

const CX = -123, CZ = -123;
const NEAR = 300;
const RUN_S = 240, COUNT = 4, HOLD_S = 1.5, RIVAL_PERIOD = 60, CATCH_D = 3, CATCH_COST = 10, CATCH_CD = 8;
const KEY = 'havocbay-pinball-cabinet-heist';
const KINDS = [
  { name: 'NEON RAMP', body: 0x1f6a8a, glass: 0x9ae8ff, top: 0xffd23f },
  { name: 'GOLD STACK', body: 0x8a6a1f, glass: 0xffe9a8, top: 0xff8a3c },
  { name: 'MIDNIGHT', body: 0x3a2a7a, glass: 0xc8b8ff, top: 0xff3c8a },
  { name: 'TIDE CHASER', body: 0x1f7a5a, glass: 0xa8ffd8, top: 0x3cdcff },
] as const;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}

interface Cab { x: number; z: number; ry: number; cracked: boolean; mat: THREE.MeshStandardMaterial }

export class PinballCabinetHeist implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private getaway: Getaway;
  private group = new THREE.Group();
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff3c8a', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private cabs: Cab[] = [];
  private idx = 0; private done = 0; private timeLeft = 0;
  private runs = 0; private wins = 0;
  private rival: CharacterModel | null = null;
  private rivalTimer = 0; private rivalTarget = 0; private rivalPlayT = 0; private catchCd = 0;
  private signMat = mats.unique({ color: 0x1a0a22, emissive: 0xff3c8a, emissiveIntensity: 0.9, roughness: 0.4 });

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[-175, -218, 'the arcade in the cellar'], [-93, -28, 'the laundry door']], 110, 'coin boxes');
    (game as any).pinballCabinetHeist = this;
    this.group.name = 'pinball-cabinet-heist';
    game.gfx.scene.add(this.group);
    this.load();
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.4, color: 0xff3c8a, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd9ec;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down mid-heist'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'pinball-heist', name: 'PINBALL HEIST', glyph: 'P', bg: '#7a2a5a',
        rows: () => [
          { t: 'Pinball Cabinet Heist', s: this.active ? `Cabinet ${this.idx + 1}/${COUNT} - ${Math.ceil(this.timeLeft)}s left` : '19:00-01:00, 4 cabinets, finish pays score', c: '#ff9ec8' },
          { t: 'Start a heist', s: this.active ? 'Heist live' : `Finish pays ${PAY.score} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  /** Verified against ArcadeFrontDefence: use its cabinet layout if it exposes one, else the fallback 2x2. */
  private layout(): { x: number; z: number; ry: number }[] {
    try {
      const d = this.game.feature<{ debug?: () => unknown }>('ArcadeFrontDefence')?.debug?.() as any;
      const list = d?.cabinetPositions ?? d?.cabinets ?? d?.spots;
      if (Array.isArray(list) && list.length >= COUNT) {
        const out: { x: number; z: number; ry: number }[] = [];
        for (let i = 0; i < COUNT; i++) { const c = list[i]; if (typeof c?.x === 'number' && typeof c?.z === 'number') out.push({ x: c.x, z: c.z, ry: typeof c.ry === 'number' ? c.ry : 0 }); }
        if (out.length === COUNT) return out;
      }
    } catch { /* fall through to fallback */ }
    return [
      { x: CX - 5, z: CZ - 5, ry: 0.4 }, { x: CX + 5, z: CZ - 5, ry: -0.4 },
      { x: CX - 5, z: CZ + 5, ry: -0.4 }, { x: CX + 5, z: CZ + 5, ry: 0.4 },
    ];
  }

  private build() {
    const spots = this.layout();
    for (let i = 0; i < COUNT; i++) {
      const k = KINDS[i], s = spots[i];
      const parts: THREE.BufferGeometry[] = [];
      part(parts, new THREE.BoxGeometry(1.5, 1.1, 0.9), k.body, s.x, 0.55, s.z, s.ry); // base box
      part(parts, new THREE.BoxGeometry(1.5, 0.55, 0.85), k.body, s.x, 1.38, s.z - 0.05, s.ry); // playfield slant base
      part(parts, new THREE.BoxGeometry(1.3, 0.5, 0.06), k.glass, s.x, 1.55, s.z + 0.42, s.ry); // glass face
      part(parts, new THREE.BoxGeometry(1.5, 0.35, 0.9), k.top, s.x, 1.85, s.z - 0.05, s.ry); // topper
      part(parts, new THREE.BoxGeometry(1.1, 0.18, 0.7), 0x14161c, s.x, 2.1, s.z - 0.05, s.ry); // light bar
      part(parts, new THREE.BoxGeometry(1.3, 0.08, 0.5), 0x2a2f3a, s.x, 0.12, s.z + 0.55, s.ry); // foot rail
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      const mat = mats.unique({ vertexColors: true, roughness: 0.45, metalness: 0.35 });
      const mesh = geo ? new THREE.Mesh(geo, mat) : new THREE.Mesh(new THREE.BoxGeometry(1.5, 2.1, 0.9), mat);
      mesh.name = `pinball-cabinet-${i}`; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
      this.cabs.push({ x: s.x, z: s.z, ry: s.ry, cracked: false, mat });
    }
    const sign = new THREE.Mesh(new THREE.BoxGeometry(9, 1.1, 0.15), this.signMat);
    sign.position.set(CX, 3.6, CZ - 3.6); sign.castShadow = false;
    this.group.add(sign);
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 19 || h < 1; }
  private defenceLive(): boolean {
    try { return this.game.feature<{ debug?: () => { active?: boolean } }>('ArcadeFrontDefence')?.debug?.().active === true; } catch { return false; }
  }
  private wantedLevel(): number { try { return this.game.wanted?.level ?? 0; } catch { return 0; } }
  private current(): Cab | null { return this.cabs[this.idx] ?? null; }

  private start() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 9) { this.game.hud.toast('PINBALL HEIST', 'Go to the pinball cabinets first'); return; }
    if (!this.openHours()) { this.game.hud.toast('PINBALL HEIST CLOSED', 'Open 19:00-01:00'); return; }
    if (this.defenceLive()) { this.game.hud.toast('FRONT DEFENCE LIVE', 'Finish the arcade front defence first'); return; }
    for (const c of this.cabs) { c.cracked = false; c.mat.color.set(0xffffff); }
    this.idx = 0; this.done = 0; this.timeLeft = RUN_S; this.active = true; this.runs++;
    this.rivalTimer = RIVAL_PERIOD; this.rivalTarget = 0; this.rivalPlayT = 0; this.catchCd = 0;
    this.save();
    this.spawnRival();
    this.game.bus.emit('mission', { kind: 'start', id: 'pinball-cabinet-heist', text: 'Crack 4 pinball cabinets - dodge the league rival, then get away' });
    this.game.hud.toast('PINBALL HEIST!', `Crack 4 cabinets in ${RUN_S / 60}:00 - then get away - finish pays ${PAY.score} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnRival() {
    if (this.rival) return;
    const female = Math.random() < 0.5;
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    try { m.applyLook(randomLook('gang', female, () => 0.2 + Math.random() * 0.7)); } catch { /* default look */ }
    m.object.position.set(CX + 8, 0, CZ - 8);
    m.whenReady.then(() => { if (!this.disposed && this.rival === m) { try { m.play('idle', 0); } catch { /* clip optional */ } } }).catch(() => {});
    this.group.add(m.object);
    this.rival = m;
  }

  private clearRival() {
    if (!this.rival) return;
    try { this.group.remove(this.rival.object); } catch { /* gone */ }
    this.rival = null;
  }

  private crack() {
    const c = this.current(); if (!c || c.cracked) return;
    c.cracked = true; c.mat.color.set(0x9aa0b0);
    const bonus = this.wantedLevel() > 0;
    const amt = bonus ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: amt, reason: 'pinball cabinet cracked' });
    try { this.game.wanted?.addHeat?.(25); } catch { /* wanted not ready */ }
    this.game.hud.toast(bonus ? `GLASS CRACKED +25% - ${this.idx + 1}/${COUNT}` : `GLASS CRACKED - ${this.idx + 1}/${COUNT}`, `+${amt} dollars from ${KINDS[this.idx].name}${bonus ? ' (wanted bonus)' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactGlass_medium_001.ogg', { volume: 0.5, position: new THREE.Vector3(c.x, 1.5, c.z) }); } catch { /* optional */ }
    this.done++; this.idx++;
    if (!this.current() && !this.getaway.on) {
      this.ring.setVisible(false);
      this.clearRival();
      this.setHud('');
      this.getaway.start(() => this.finish(), () => this.end(false, 'The getaway failed'));
    }
  }

  private finish() {
    if (!this.active) return;
    this.getaway.stop();
    this.wins++;
    this.game.bus.emit('cash', { amount: PAY.score, reason: 'pinball cabinet heist complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'pinball-cabinet-heist', text: `4 cabinets cracked - +${PAY.score} dollars` });
    this.game.hud.toast('HEIST BANKED!', `4 cabinets cracked - +${PAY.score} dollars`);
    this.save();
    this.end(true, '');
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.getaway.stop();
    this.clearRival();
    this.active = false; this.idx = 0;
    this.ring.setVisible(false); this.setHud('');
    if (!ok) { this.game.bus.emit('mission', { kind: 'fail', id: 'pinball-cabinet-heist', text: why }); this.game.hud.toast('HEIST OVER', why); }
  }

  /** Rival walks to a cabinet (one per minute), plays there, then moves on. Caught within 3 m: -10 s. */
  private updateRival(dt: number) {
    const m = this.rival; if (!m) return;
    if (this.catchCd > 0) this.catchCd -= dt;
    this.rivalTimer -= dt;
    const target = this.cabs[this.rivalTarget % COUNT];
    if (!target) return;
    const o = m.object;
    const d = Math.hypot(target.x - o.position.x, target.z - o.position.z);
    if (d > 1.6) {
      const sp = 2.6;
      o.position.x += (target.x - o.position.x) / d * sp * dt;
      o.position.z += (target.z - o.position.z) / d * sp * dt;
      o.rotation.y = Math.atan2(target.x - o.position.x, target.z - o.position.z);
      if (this.rivalPlayT <= 0) { try { m.play('walk', 0); } catch { /* clip optional */ } }
      this.rivalPlayT = 0;
    } else {
      this.rivalPlayT += dt;
      try { m.play('idle', 0); } catch { /* clip optional */ }
      if (this.rivalPlayT > 3) { this.rivalPlayT = 0; this.rivalTarget++; if (this.rivalTimer <= 0) this.rivalTimer = RIVAL_PERIOD; }
    }
    if (this.rivalTimer <= 0 && this.rivalPlayT <= 0 && d <= 1.6) this.rivalTimer = RIVAL_PERIOD;
    const p = this.game.player.position;
    if (this.catchCd <= 0 && Math.hypot(p.x - o.position.x, p.z - o.position.z) < CATCH_D) {
      this.catchCd = CATCH_CD;
      this.timeLeft = Math.max(0, this.timeLeft - CATCH_COST);
      o.position.set(CX + 8, 0, CZ - 8);
      this.rivalPlayT = 0;
      this.game.hud.toast('RIVAL CAUGHT YOU!', `League rival spotted you - -${CATCH_COST}s left`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_heavy_001.ogg', { volume: 0.5, position: new THREE.Vector3(p.x, 1, p.z) }); } catch { /* optional */ }
      if (this.timeLeft <= 0) this.end(false, `Spotted by the league rival with ${this.done}/${COUNT} cabinets cracked`);
    }
    try { m.update(dt); } catch { /* not ready */ }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) return;
    this.signMat.emissiveIntensity = 0.7 + Math.sin(this.game.time * 3) * 0.3;
    const p = this.game.player.position;

    if (!this.active) {
      this.ring.set(CX, 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setVisible(camNear);
      if (camNear) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.openHours() ? '#ff3c8a' : '#888888'; this.blip.size = 8; this.game.frameBlips.push(this.blip); }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 81) {
        (this.game as any).interact?.offer({
          id: 'pinball-cabinet-heist-start', x: CX, y: 1, z: CZ, r: 9, priority: 4,
          label: this.openHours()
            ? `Start pinball heist - 4 cabinets, then get away, finish pays ${PAY.score} dollars`
            : 'Pinball heist closed - open 19:00-01:00',
          act: () => this.start(),
        });
      }
      this.setHud(camNear ? `PINBALL HEIST - 4 cabinets, each ${PAY.petty} dollars (+25% while wanted), finish ${PAY.score} dollars - banked ${this.wins}` : '');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, `Out of time - ${this.done}/${COUNT} cabinets cracked`); return; }
    this.updateRival(dt);
    if (!this.active) return;
    const c = this.current();
    if (!c) return;
    this.blip.x = c.x; this.blip.z = c.z; this.blip.color = '#ff3c8a'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    this.ring.set(c.x, 0.06, c.z, 2.2 + Math.sin(this.game.time * 5) * 0.25);
    this.ring.setColor(this.wantedLevel() > 0 ? 0xffd23f : 0xff3c8a); this.ring.setVisible(true);
    if (!this.game.dead && !this.game.player.vehicle && (p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 12.25) {
      (this.game as any).interact?.offer({
        id: 'pinball-cabinet-heist-crack', x: c.x, y: 1.2, z: c.z, r: 3.5, priority: 6, hold: HOLD_S,
        label: `Crack ${KINDS[this.idx].name} glass ${this.idx + 1}/${COUNT} - hold to work, +${this.wantedLevel() > 0 ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars${this.wantedLevel() > 0 ? ' (wanted +25%)' : ''}`,
        act: () => this.crack(),
      });
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`CRACK ${KINDS[this.idx].name} ${this.idx + 1}/${COUNT} - ${this.done} cracked, ${this.wantedLevel() > 0 ? 'WANTED: +25% pay' : 'wanted: +25% pay'} - rival: ${this.rival ? `${Math.round(Math.hypot(p.x - (this.rival.object.position.x), p.z - this.rival.object.position.z))}m away` : 'gone'} - ${mins}:${String(secs).padStart(2, '0')} left`);
  }

  private load() {
    try { const s = JSON.parse(localStorage.getItem(KEY) ?? '{}'); this.runs = Number(s.runs) || 0; this.wins = Number(s.wins) || 0; } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem(KEY, JSON.stringify({ v: 1, runs: this.runs, wins: this.wins })); } catch { /* private mode */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, index: this.idx, done: this.done,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), runs: this.runs, wins: this.wins,
      open: this.openHours(), defenceLive: this.defenceLive(), wanted: this.wantedLevel(),
      rival: this.rival ? { x: Math.round(this.rival.object.position.x * 10) / 10, z: Math.round(this.rival.object.position.z * 10) / 10 } : null,
      cabinets: this.cabs.map((c) => ({ x: c.x, z: c.z, cracked: c.cracked })), x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true; this.active = false;
    this.clearRival();
    try { this.ring.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    for (const c of this.cabs) c.mat.dispose();
    this.cabs = [];
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).pinballCabinetHeist;
  }
}
