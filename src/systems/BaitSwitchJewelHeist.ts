import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { Getaway } from './Getaway';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';

const CX = -222, CZ = 70;
const NEAR = 300;
const RUN_SECS = 240;
const VIEW = 12;
const _m = new THREE.Matrix4();
const _eye = new THREE.Vector3();
const _you = new THREE.Vector3();
const _col = new THREE.Color();

interface CaseDef { x: number; z: number; name: string; glass: THREE.Mesh; glassMat: THREE.MeshStandardMaterial; ring: InstHandle; worked: boolean; }
interface Guard { model: CharacterModel; x: number; z: number; yaw: number; wp: number; state: 'patrol' | 'lured'; lx: number; lz: number; dwell: number; alert: number; spotCd: number; }

const CASES: Array<[number, number, string]> = [
  [-234, 70, 'West Case'],
  [-222, 70, 'Centre Case'],
  [-210, 70, 'East Case'],
];
const WPS: Array<[number, number]> = [[-234, 69], [-210, 69], [-210, 73], [-234, 73], [-222, 70]];

function flatTint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const a = new Float32Array(n.getAttribute('position').count * 3);
  for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}

export class BaitSwitchJewelHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private cases: CaseDef[] = [];
  private guards: Guard[] = [];
  private gems!: InstBatch;
  private geos: THREE.BufferGeometry[] = [];
  private matsToDispose: THREE.Material[] = [];
  private startRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private starting = false;
  private runT = 0;
  private acc = 0;
  private real = -1;
  private workedCount = 0;
  private wrongStreak = 0;
  private completions = 0;
  private idleT = 0;

  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[-260, -12, 'the pawn counter'], [-316, 108, "the jeweller's cellar"]], 120, 'real jewels');
    (game as any).baitSwitchJewelHeist = this;
    this.group.name = 'bait-switch-jewel-heist';
    game.gfx.scene.add(this.group);
    this.build();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false); });
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    for (const [x, z] of CASES) {
      const base = new THREE.BoxGeometry(1.7, 0.9, 1.1); flatTint(base, 0x2b2f36); base.translate(x, 0.45, z); parts.push(base);
      const trim = new THREE.BoxGeometry(1.85, 0.12, 1.25); flatTint(trim, 0xd8a93a); trim.translate(x, 0.96, z); parts.push(trim);
      const door = new THREE.BoxGeometry(1.5, 2.4, 0.16); flatTint(door, 0x3a4150); door.translate(x, 1.2, z - 4.2); parts.push(door);
      const knob = new THREE.SphereGeometry(0.09, 8, 6); flatTint(knob, 0xffd23f); knob.translate(x + 0.55, 1.2, z - 4.05); parts.push(knob);
    }
    const canopy = new THREE.BoxGeometry(26, 0.18, 3.2); flatTint(canopy, 0x14181e); canopy.translate(CX, 3.4, CZ); parts.push(canopy);
    for (const px of [-236, -208]) {
      const pole = new THREE.CylinderGeometry(0.09, 0.11, 3.4, 6); flatTint(pole, 0x555a60); pole.translate(px, 1.7, CZ); parts.push(pole);
      const lamp = new THREE.SphereGeometry(0.18, 8, 6); flatTint(lamp, 0xffcf3f); lamp.translate(px, 3.5, CZ); parts.push(lamp);
    }
    const sign = new THREE.BoxGeometry(6, 0.9, 0.15); flatTint(sign, 0xffd23f); sign.translate(CX, 2.9, CZ); parts.push(sign);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const kit = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.2 }));
      kit.castShadow = false; kit.receiveShadow = true; kit.matrixAutoUpdate = false; kit.updateMatrix();
      kit.name = 'bait-switch-showcase'; kit.userData.noBatch = true;
      this.group.add(kit);
    }
    const glassGeo = new THREE.BoxGeometry(1.5, 0.7, 0.95);
    this.geos.push(glassGeo);
    for (let i = 0; i < CASES.length; i++) {
      const [x, z, name] = CASES[i];
      const mat = mats.unique({ color: 0x9fd8ff, roughness: 0.1, metalness: 0.2, transparent: true, opacity: 0.35, emissive: 0x335577, emissiveIntensity: 0.5 });
      this.matsToDispose.push(mat);
      const glass = new THREE.Mesh(glassGeo, mat);
      glass.position.set(x, 1.35, z); glass.castShadow = false; glass.userData.noBatch = true;
      this.group.add(glass);
      const ring = inst.add('ring', { x, y: 0.06, z, scale: 2.4, color: 0xffd23f, owner: this.group, visible: false });
      this.cases.push({ x, z, name, glass, glassMat: mat, ring, worked: false });
    }
    this.gems = inst.batch('orb', 3, { owner: this.group, base: new THREE.Matrix4().makeScale(0.22, 0.22, 0.22) });
    for (let i = 0; i < 3; i++) {
      _m.makeTranslation(CASES[i][0], 1.35, CASES[i][1]);
      this.gems.setMatrixAt(i, _m);
      this.gems.setColorAt(i, _col.setHex(0xffd23f));
    }
    this.gems.instanceMatrix.needsUpdate = true;
    if (this.gems.instanceColor) this.gems.instanceColor.needsUpdate = true;
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 22 || h < 3; }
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

  private async startHeist() {
    if (this.active || this.starting || this.disposed) return;
    if (!this.inHours()) { this.game.hud.toast('SHOWCASE AT REST', 'The jewel row opens 22:00 to 03:00'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT ONLY', 'Park the car - the cases are delicate'); return; }
    this.starting = true;
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      try {
        const pick = await dlg.play([
          { who: 'Lux', text: 'Three cases, identical glass. One is real. The other two are bait - trip one and a guard runs to the wrong door.' },
          { who: 'player', text: 'Wrong twice in a row?', choice: [{ label: '25 heat and 10 seconds - worth it', value: 'yes' }, { label: 'Not tonight', value: 'no' }] },
        ]);
        if (this.disposed || pick === 'no') { this.starting = false; return; }
      } catch { /* dialogue unavailable: carry on */ }
    }
    this.starting = false;
    this.begin();
  }

  private begin() {
    if (this.active || this.disposed) return;
    this.active = true; this.runT = RUN_SECS; this.acc = 0; this.workedCount = 0; this.wrongStreak = 0;
    this.real = Math.floor(Math.random() * 3);
    for (let i = 0; i < 3; i++) {
      const c = this.cases[i];
      c.worked = false; c.ring.setVisible(false);
      c.glassMat.color.set(0x9fd8ff); c.glassMat.emissive.set(0x335577); c.glassMat.emissiveIntensity = 0.5;
      this.gems.setColorAt(i, _col.setHex(0xffd23f));
    }
    if (this.gems.instanceColor) this.gems.instanceColor.needsUpdate = true;
    this.spawnGuards();
    this.game.bus.emit('mission', { kind: 'start', id: 'bait-switch-jewel-heist', text: 'Work the cases: bait pulls guards, the quiet one is real' });
    this.game.hud.toast('BAIT & SWITCH LIVE', 'Open a case - bait lures a guard to the wrong door');
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', CX, CZ);
  }

  private spawnGuards() {
    this.dropGuards();
    for (let i = 0; i < 3; i++) {
      const [x, z] = WPS[i];
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('police', false, () => 0.31 + i * 0.17));
      m.object.position.set(x, 0, z);
      m.whenReady.then(() => { if (!this.disposed && this.active) m.play('walk', 0); }).catch(() => {});
      this.group.add(m.object);
      this.guards.push({ model: m, x, z, yaw: 0, wp: (i + 1) % WPS.length, state: 'patrol', lx: x, lz: z, dwell: 0, alert: 0, spotCd: 0 });
    }
  }

  private dropGuards() {
    for (const g of this.guards) this.group.remove(g.model.object);
    this.guards.length = 0;
  }

  private lureGuard(caseIdx: number) {
    let best: Guard | null = null; let bd = Infinity;
    for (const g of this.guards) {
      if (g.state === 'lured') continue;
      const d = (g.x - this.cases[caseIdx].x) ** 2 + (g.z - this.cases[caseIdx].z) ** 2;
      if (d < bd) { bd = d; best = g; }
    }
    if (!best) return;
    best.state = 'lured';
    best.lx = this.cases[caseIdx].x;
    best.lz = this.cases[caseIdx].z - 4.2;
    best.dwell = 6;
    this.game.hud.toast('BAIT TRIPPED', `Guard running to the ${this.cases[caseIdx].name} door - work another case now`);
  }

  private openCase(i: number) {
    if (!this.active || this.disposed) return;
    const c = this.cases[i];
    if (!c || c.worked) return;
    c.worked = true; this.workedCount++;
    c.ring.setColor(0x3cdc5a); c.ring.setVisible(false);
    c.glassMat.color.set(0x9fffc8); c.glassMat.emissive.set(0x22aa44); c.glassMat.emissiveIntensity = 0.9;
    if (i === this.real) {
      this.wrongStreak = 0;
      this.gems.setColorAt(i, _col.setHex(0xffffff));
      if (this.gems.instanceColor) this.gems.instanceColor.needsUpdate = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'bait switch real jewels' });
      this.game.hud.toast('REAL JEWELS!', `The quiet case: +${PAY.job} dollars - no alarm`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', c.x, c.z);
      this.game.bus.emit('crime', { kind: 'bait-switch-real', heat: 0, position: this.game.player.position.clone() });
    } else {
      this.wrongStreak++;
      this.gems.setColorAt(i, _col.setHex(0x555555));
      if (this.gems.instanceColor) this.gems.instanceColor.needsUpdate = true;
      this.sound('/assets/audio/kenney-impact-sounds/thud_001.ogg', c.x, c.z);
      if (this.wrongStreak >= 2) {
        this.wrongStreak = 0;
        this.runT = Math.max(0, this.runT - 10);
        this.addHeat(25);
        this.game.hud.toast('WRONG TWICE!', '+25 heat and -10 seconds - the crew is onto the pattern');
        this.game.bus.emit('crime', { kind: 'bait-switch-wrong-twice', heat: 0, position: this.game.player.position.clone() });
      }
      this.lureGuard(i);
    }
    if (this.workedCount >= 3) { this.setHud(''); this.getaway.start(() => this.end(true), () => this.end(false)); }
  }

  private stepGuard(g: Guard, dt: number) {
    let tx: number, tz: number, speed: number;
    if (g.state === 'lured') {
      g.dwell -= dt; tx = g.lx; tz = g.lz; speed = 4.6;
      if (g.dwell <= 0) g.state = 'patrol';
    } else {
      const w = WPS[g.wp]; if (!w) return;
      tx = w[0]; tz = w[1]; speed = 3.0;
    }
    const dx = tx - g.x, dz = tz - g.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 1.2) {
      const step = Math.min(dist, speed * dt);
      g.x += (dx / dist) * step; g.z += (dz / dist) * step;
      g.yaw = Math.atan2(dx, dz);
      g.model.locomote(speed);
    } else if (g.state === 'patrol') {
      g.wp = (g.wp + 1) % WPS.length;
    }
    g.model.object.position.set(g.x, 0, g.z);
    g.model.object.rotation.y = g.yaw;
    g.model.update(dt);
  }

  private guardCheck() {
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return;
    const realCase = this.cases[this.real];
    if (!realCase || realCase.worked) return;
    if ((p.x - realCase.x) ** 2 + (p.z - realCase.z) ** 2 > 20.25) return;
    for (const g of this.guards) {
      if (g.state === 'lured' || g.spotCd > 0) continue;
      const dx = p.x - g.x, dz = p.z - g.z;
      if (dx * dx + dz * dz > VIEW * VIEW) continue;
      if (!los(this.game, _eye.set(g.x, 1.6, g.z), _you.set(p.x, p.y + 0.6, p.z))) continue;
      g.spotCd = 8;
      g.state = 'lured'; g.lx = p.x; g.lz = p.z; g.dwell = 5;
      this.addHeat(15);
      this.game.hud.toast('GUARD ON YOU', '+15 heat - a bait case pulls them off you');
      this.sound('/assets/audio/kenney-impact-sounds/thud_002.ogg', g.x, g.z);
      return;
    }
  }

  private end(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.getaway.stop();
    this.dropGuards();
    for (const c of this.cases) c.ring.setVisible(false);
    this.setHud('');
    if (ok) {
      this.completions++;
      this.game.bus.emit('mission', { kind: 'pass', id: 'bait-switch-jewel-heist' });
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'bait switch heist all cases' });
      this.game.hud.toast('HEIST BANKED', `All 3 cases worked: +${PAY.heist} dollars bonus`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', CX, CZ);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'bait-switch-jewel-heist' });
      this.game.hud.toast('HEIST FAILED', 'The showcase kept its jewels');
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, real: this.real, worked: this.workedCount, wrongStreak: this.wrongStreak, guards: this.guards.length, timeLeft: Math.max(0, Math.round(this.runT)), completions: this.completions, showcase: `${CX},${CZ}` };
  }

  dispose() {
    this.disposed = true;
    this.getaway.dispose();
    this.active = false;
    this.dropGuards();
    for (const c of this.cases) c.ring.remove();
    this.startRing.remove();
    this.gems.dispose();
    this.setHud('');
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    for (const m of this.matsToDispose) m.dispose();
    delete (this.game as any).baitSwitchJewelHeist;
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.idleT += d;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    if (!this.active) {
      const open = this.inHours();
      const atStart = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
      this.startRing.setVisible(open && onFoot && atStart);
      for (const c of this.cases) c.ring.setVisible(false);
      const pulse = 0.22 + Math.sin(this.idleT * 3) * 0.1;
      for (let i = 0; i < 3; i++) {
        _m.makeTranslation(CASES[i][0], 1.35 + Math.sin(this.idleT * 2 + i) * 0.05, CASES[i][1]);
        this.gems.setMatrixAt(i, _m);
      }
      this.gems.instanceMatrix.needsUpdate = true;
      if (open && onFoot && atStart && interact?.offer) {
        interact.offer({ id: 'bait-switch-start', x: CX, y: 1, z: CZ, r: 4, priority: 5, label: `Bait & switch heist - 3 cases, all 3 +${PAY.heist} dollars`, act: () => void this.startHeist() });
      }
      this.setHud(atStart && !open ? 'Jewel showcase closed - back 22:00 to 03:00' : '');
      return;
    }
    this.startRing.setVisible(false);
    this.runT -= d;
    if (this.runT <= 0) { this.runT = 0; this.end(false); return; }
    this.acc += d;
    if (this.acc >= 1) { this.acc -= 1; this.guardCheck(); }
    this.game.frameBlips.push(this.blip);
    for (const g of this.guards) { if (g.spotCd > 0) g.spotCd -= d; this.stepGuard(g, d); }
    for (let i = 0; i < this.cases.length; i++) {
      const c = this.cases[i];
      if (c.worked) continue;
      c.ring.setVisible(true);
      if (onFoot && interact?.offer && (p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 12.25) {
        interact.offer({ id: `bait-switch-case-${i}`, x: c.x, y: 1.2, z: c.z, r: 3.5, priority: 7, hold: 1.2, label: `Work ${c.name} - hold to open`, act: () => this.openCase(i) });
      }
    }
    const mm = Math.floor(Math.max(0, this.runT) / 60), ss = Math.floor(Math.max(0, this.runT) % 60);
    const realDone = this.real >= 0 && this.cases[this.real]?.worked;
    this.setHud(`BAIT & SWITCH ${this.workedCount}/3 - ${mm}:${ss < 10 ? '0' : ''}${ss} - ${realDone ? 'real jewels taken' : 'bait pulls guards, the quiet case is real'}`);
  }
}
