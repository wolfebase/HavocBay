/**
 * Skywriter Chase - tail the ad plane, spell it wrong.
 * Hours 12:00-19:00, anchored at (0, -205). When the real Skywriter
 * (src/world/Skywriter.ts, 11:00-13:00 at 260,760) is up, its position is
 * read through ?.debug() at 1 Hz and tailed; otherwise a merged fallback
 * rival plane circles (0, -205) at 55 m. In a plane, an interact.offer
 * starts a 4-minute chase: collect 4 letter orbs in order to spell a rival
 * ad. Hold 1 s at each for PAY.petty (double when the letter is taken
 * under 40 s after the previous one). The smoke trail drifts every 25 s -
 * collecting mid-drift costs 10 s - and losing the plane for 10 s costs
 * 10 s. Finishing banks PAY.big. One merged plane kit, one orb batch,
 * one blip, 1 Hz tail check.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 0, CZ = -205;
const OPEN_H = 12, CLOSE_H = 19;
const NEAR = 320;
const TOTAL_S = 240;
const ORB_R = 12;
const TAIL_R = 180;
const DRIFT_EVERY = 25, DRIFT_DUR = 6;
const LOSE_LIMIT = 10;
const DOUBLE_WINDOW = 40;
const LETTER_COLORS = [0xffd23f, 0xff5a3a, 0x3cdc5a, 0x3ab0ff];
const WORDS = ['DICE', 'FIZZ', 'ZORA', 'MINT', 'RAZE', 'LAVA', 'JAZZ', 'QUIZ'];
const ORB_COLORS = LETTER_COLORS.map((c) => new THREE.Color(c));

const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class SkywriterChase implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private prop: THREE.Mesh;
  private planeGeo!: THREE.BufferGeometry;
  private orbs!: InstBatch;
  private beam!: InstHandle;
  private puffs: InstHandle[] = [];
  private puffPos = new Float32Array(0);
  private puffAge: number[] = [];
  private puffHead = 0;
  private puffT = 0;
  private blip: Blip = { x: CX, z: CZ, color: '#ff5a3a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = 0;
  private word = '';
  private idx = 0;
  private lastLetterT = 0;
  private driftSince = 0;
  private driftUntil = -1;
  private lost = 0;
  private hzAcc = 0;
  private usingSky = false;
  private target = new THREE.Vector3(CX, 55, CZ);
  private fpAng = 0;
  private wins = 0;

  constructor(private game: Game) {
    (game as any).skywriterChase = this;
    this.group.name = 'skywriter-chase';
    this.planeGeo = this.buildPlane();
    const plane = new THREE.Mesh(this.planeGeo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.15 }));
    plane.castShadow = false; plane.frustumCulled = false;
    this.group.add(plane);
    this.prop = new THREE.Mesh(new THREE.CylinderGeometry(2.1, 2.1, 0.14, 20).rotateX(Math.PI / 2), mats.std({ color: 0x222222, roughness: 0.6 }));
    this.prop.position.set(0, 0.25, 3.9);
    this.prop.frustumCulled = false;
    this.group.add(this.prop);
    this.group.rotation.order = 'YXZ';
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);
    this.orbs = inst.batch('orb', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2) });
    this.beam = inst.add('beam', { x: CX, y: 55, z: CZ, color: 0xffd23f, owner: this.group, visible: false });
    for (let i = 0; i < 14; i++) {
      this.puffs.push(inst.add('orb', { x: CX, y: 55, z: CZ, scale: 0.7, color: 0xf2f6ff, owner: this.group, visible: false }));
      this.puffAge.push(0);
    }
    this.puffPos = new Float32Array(this.puffs.length * 3);
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down'); });
  }

  busy() { return this.active; }

  private buildPlane(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(tint(new THREE.CylinderGeometry(1.05, 0.62, 7.4, 10).rotateX(Math.PI / 2), 0xf2ead8));
    parts.push(tint(new THREE.SphereGeometry(0.85, 10, 8).scale(1, 0.9, 1.15).translate(0, 0.1, 3.6), 0xff5a3a));
    parts.push(tint(new THREE.BoxGeometry(11.4, 0.18, 1.7).translate(0, 1.7, 0.2), 0xff2e88));
    parts.push(tint(new THREE.BoxGeometry(9.4, 0.18, 1.5).translate(0, -0.7, 0.2), 0xd81e6e));
    for (const sx of [-3.6, 3.6]) parts.push(tint(new THREE.CylinderGeometry(0.09, 0.09, 2.4, 6).translate(sx, 0.5, 0.2), 0x39434e));
    parts.push(tint(new THREE.BoxGeometry(1.5, 0.95, 2.0).translate(0, 1.15, -0.7), 0x24313d));
    parts.push(tint(new THREE.BoxGeometry(4.6, 0.15, 1.2).translate(0, 0.35, -3.5), 0xff2e88));
    parts.push(tint(new THREE.BoxGeometry(0.16, 2.3, 1.3).translate(0, 1.0, -3.5), 0xd81e6e));
    parts.push(tint(new THREE.CylinderGeometry(0.55, 0.55, 0.3, 10).rotateZ(Math.PI / 2).translate(-0.9, -1.2, 0.6), 0x1c1c1c));
    parts.push(tint(new THREE.CylinderGeometry(0.55, 0.55, 0.3, 10).rotateZ(Math.PI / 2).translate(0.9, -1.2, 0.6), 0x1c1c1c));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    return geo ?? new THREE.BoxGeometry(1, 1, 1);
  }

  private inHours() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private inPlane(): boolean {
    try { return !!(this.game as any).planes?.flying; } catch { return false; }
  }

  private addHeat(h: number) { try { this.game.wanted?.addHeat?.(h); } catch { /* wanted optional */ } }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  /** 1 Hz: read the real Skywriter (if up) and run the tail / drift checks. */
  private hzTick() {
    let sky: { active?: boolean; visible?: boolean; x?: number; y?: number; z?: number } | null = null;
    try { sky = (this.game as any).skywriter?.debug?.() ?? null; } catch { sky = null; }
    this.usingSky = !!(sky?.active && sky?.visible && typeof sky.x === 'number');
    if (this.usingSky) this.target.set(sky!.x!, sky!.y!, sky!.z!);
    if (!this.active) return;
    const p = this.game.player.position;
    const d = Math.hypot(p.x - this.target.x, p.y - this.target.y, p.z - this.target.z);
    if (d > TAIL_R) {
      this.lost++;
      if (this.lost >= LOSE_LIMIT) {
        this.lost = 0; this.left -= 10; this.addHeat(25);
        this.game.hud.toast('LOST THE PLANE', '10 seconds gone - get back on its tail');
      }
    } else this.lost = 0;
    if (this.game.time - this.driftSince >= DRIFT_EVERY && this.game.time >= this.driftUntil) {
      this.driftSince = this.game.time; this.driftUntil = this.game.time + DRIFT_DUR;
      this.game.hud.toast('SMOKE DRIFT', 'The trail is veering - a collect now costs 10 seconds');
    }
  }

  private moveFallback(dt: number) {
    if (this.usingSky) { // real Skywriter owns its own ribbon; hide fallback puffs
      for (let i = 0; i < this.puffs.length; i++) if (this.puffAge[i] > 0) { this.puffAge[i] = 0; this.puffs[i].setVisible(false); }
      this.prop.rotation.z -= dt * 38; return; // target comes from Skywriter.debug() at 1 Hz
    }
    const drifting = this.active && this.game.time < this.driftUntil;
    const speed = 26 * (drifting ? 0.55 : 1);
    this.fpAng += (speed / 90) * dt;
    const wob = drifting ? Math.sin(this.game.time * 0.9) * 22 : 0;
    const r = 90 + wob;
    this.target.set(CX + Math.cos(this.fpAng) * r, 55 + (drifting ? Math.sin(this.game.time * 1.3) * 6 : 0), CZ + Math.sin(this.fpAng) * r);
    const yaw = Math.atan2(Math.cos(this.fpAng), Math.sin(this.fpAng)) + Math.PI / 2;
    this.group.position.copy(this.target);
    this.group.rotation.set(drifting ? Math.sin(this.game.time * 1.3) * 0.12 : 0, yaw, drifting ? Math.sin(this.game.time * 0.9) * 0.3 : 0);
    this.prop.rotation.z -= dt * 38;
    // Thin ribbon behind the plane (only the fallback draws its own): puffs
    // start ~1.4 m wide, widen to at most ~3 m (plane is 11.4 m wide), then go.
    this.puffT += dt;
    if (this.puffT > 0.09) {
      this.puffT = 0;
      const pi = this.puffHead;
      this.puffHead = (pi + 1) % this.puffs.length;
      const px = this.target.x - Math.cos(yaw) * 5, py = this.target.y, pz = this.target.z - Math.sin(yaw) * 5;
      this.puffPos[pi * 3] = px; this.puffPos[pi * 3 + 1] = py; this.puffPos[pi * 3 + 2] = pz;
      this.puffs[pi].set(px, py, pz, 0.7);
      this.puffs[pi].setColor(0xf2f6ff); this.puffs[pi].setVisible(true);
      this.puffAge[pi] = 3.2;
    }
    for (let i = 0; i < this.puffs.length; i++) {
      if (this.puffAge[i] <= 0) continue;
      this.puffAge[i] -= dt;
      if (this.puffAge[i] <= 0) { this.puffs[i].setVisible(false); continue; }
      this.puffs[i].set(this.puffPos[i * 3], this.puffPos[i * 3 + 1], this.puffPos[i * 3 + 2], 0.7 + (1 - this.puffAge[i] / 3.2) * 0.8);
    }
  }

  private placeOrb() {
    const a = this.game.time * 1.7 + this.idx * 2.4;
    const orb = { x: this.target.x + Math.cos(a) * 55, y: this.target.y + Math.sin(this.idx * 2.1) * 8, z: this.target.z + Math.sin(a) * 55 };
    this.orbPos.set(orb.x, orb.y, orb.z);
    this.updateOrbs();
  }

  private orbPos = new THREE.Vector3();

  private updateOrbs() {
    for (let i = 0; i < 4; i++) {
      if (!this.active || i < this.idx) { _m.makeScale(0, 0, 0); }
      else if (i === this.idx) {
        const pulse = 1 + Math.sin(this.game.time * 5) * 0.15;
        _m.makeTranslation(this.orbPos.x, this.orbPos.y, this.orbPos.z).scale(_v.set(pulse, pulse, pulse));
      } else _m.makeScale(0, 0, 0);
      this.orbs.setMatrixAt(i, _m);
      this.orbs.setColorAt(i, ORB_COLORS[i]);
    }
    this.orbs.instanceMatrix.needsUpdate = true;
    if (this.active) {
      this.beam.setTRS(this.orbPos.x, this.orbPos.y, this.orbPos.z, 1, 26, 1);
      this.beam.setColor(LETTER_COLORS[this.idx]);
      this.beam.setVisible(true);
    } else this.beam.setVisible(false);
  }

  private startChase() {
    if (this.active || !this.inHours() || !this.inPlane()) return;
    this.word = WORDS[Math.floor(this.game.time / 60) % WORDS.length];
    this.idx = 0; this.left = TOTAL_S; this.lost = 0;
    this.driftSince = this.game.time; this.driftUntil = -1;
    this.lastLetterT = this.game.time;
    this.active = true;
    this.addHeat(50);
    this.game.bus.emit('mission', { kind: 'start', id: 'skywriter-chase', text: `Tail the ad plane and spell ${this.word}` });
    this.game.hud.toast('SKYWRITER CHASE', `Spell the rival ad ${this.word} - 4 letters, finish +${PAY.big} dollars`);
    this.placeOrb();
    this.updateOrbs();
  }

  private collect() {
    if (!this.active) return;
    const letter = this.word[this.idx] ?? '?';
    const fast = this.game.time - this.lastLetterT < DOUBLE_WINDOW;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `letter ${letter}` });
    if (this.game.time < this.driftUntil) {
      this.left -= 10;
      this.game.hud.toast(`LETTER ${letter}`, `+${pay} dollars - mid-drift, 10 seconds gone`);
    } else {
      this.game.hud.toast(`LETTER ${letter}`, fast ? `+${pay} dollars - fast, double pay` : `+${pay} dollars - ${this.idx + 1}/4`);
    }
    this.idx++; this.lastLetterT = this.game.time;
    if (this.idx >= 4) { this.end(true, ''); return; }
    this.placeOrb();
    this.updateOrbs();
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.beam.setVisible(false);
    this.updateOrbs();
    if (ok) {
      this.wins++;
      this.game.bus.emit('mission', { kind: 'pass', id: 'skywriter-chase' });
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'skywriter chase complete' });
      this.game.hud.toast('AD SABOTAGED', `${this.word} spelled wrong - banked +${PAY.big} dollars`);
      this.addHeat(-50);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'skywriter-chase' });
      this.game.hud.toast('CHASE OVER', why || 'Out of time');
    }
    this.setHud('');
  }

  update(dt: number) {
    if (dt <= 0) return;
    this.hzAcc += dt;
    if (this.hzAcc >= 1) { this.hzAcc = 0; this.hzTick(); }
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR || this.active;
    const open = this.inHours();
    if (!open && !this.active) { this.group.visible = false; this.setHud(''); return; }
    if (this.active) this.left -= dt;
    // Fallback plane only when the real one is not writing; Skywriter stays tailed via debug().
    const showFallback = open && !this.usingSky && camNear;
    this.group.visible = showFallback;
    if (showFallback || this.active) this.moveFallback(dt);
    if (this.active && this.left <= 0) { this.end(false, 'Out of time'); return; }
    if (this.active && (this.game.dead || !this.inPlane())) { this.end(false, 'You left your plane'); return; }
    if (this.active) {
      this.blip.x = this.target.x; this.blip.z = this.target.z; this.blip.color = '#ff5a3a'; this.blip.size = 9;
      this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      const orbD = Math.hypot(p.x - this.orbPos.x, p.y - this.orbPos.y, p.z - this.orbPos.z);
      if (orbD < ORB_R) {
        const letter = this.word[this.idx] ?? '?';
        const fast = this.game.time - this.lastLetterT < DOUBLE_WINDOW;
        (this.game as any).interact?.offer({
          id: 'skywriter-chase-letter', x: this.orbPos.x, y: this.orbPos.y, z: this.orbPos.z, r: ORB_R,
          priority: 8, hold: 1, vehicleOk: true,
          label: `Hold to collect ${letter} ${this.idx + 1}/4 - +${fast ? PAY.petty * 2 : PAY.petty} dollars${fast ? ' (double)' : ''}${this.game.time < this.driftUntil ? ' - mid-drift -10s' : ''}`,
          act: () => this.collect(),
        });
      }
      this.updateOrbs();
      const tailD = Math.hypot(p.x - this.target.x, p.y - this.target.y, p.z - this.target.z);
      this.setHud(`SKYWRITER CHASE - ${this.word.slice(0, this.idx)}${this.idx < 4 ? '_' : ''}${this.idx < 4 ? this.word.slice(this.idx) : ''} - next ${this.word[this.idx] ?? ''} ${this.idx + 1}/4 - ${Math.max(0, Math.ceil(this.left))}s - ${Math.round(tailD)}m to plane${this.game.time < this.driftUntil ? ' - SMOKE DRIFTING' : ''}${this.lost > 0 ? ` - LOST ${this.lost}s` : ''}`);
      return;
    }
    if (showFallback) {
      this.blip.x = this.target.x; this.blip.z = this.target.z; this.blip.color = '#ff2e88'; this.blip.size = 8;
      this.game.frameBlips.push(this.blip);
    }
    const p = this.game.player.position;
    if (open && !this.game.dead && this.inPlane()) {
      (this.game as any).interact?.offer({
        id: 'skywriter-chase-start', x: p.x, y: p.y, z: p.z, r: 10, priority: 5, vehicleOk: true,
        label: `Tail the ad plane - spell a rival ad - finish +${PAY.big} dollars`,
        act: () => this.startChase(),
      });
      this.setHud('SKYWRITER CHASE 12:00-19:00 - in a plane, start the chase on the prompt');
    } else {
      this.setHud(open && !this.inPlane() ? 'SKYWRITER CHASE 12:00-19:00 - get in a plane to tail the ad plane' : '');
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, usingSky: this.usingSky, word: this.active ? this.word : '', idx: this.idx, left: this.active ? Math.max(0, Math.ceil(this.left)) : 0, wins: this.wins, x: +this.target.x.toFixed(1), y: +this.target.y.toFixed(1), z: +this.target.z.toFixed(1) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.planeGeo) m.geometry.dispose(); });
    this.planeGeo.dispose();
    this.orbs.dispose();
    this.beam.remove();
    for (const h of this.puffs) h.remove();
    this.hud?.remove();
    delete (this.game as any).skywriterChase;
  }
}
