/**
 * S1222 Mole Hunt - one of the staff is feeding the rival.
 * Fallback shop kit at (365, -29): neither RoomPostDepot (41,-123) nor
 * RoomChandlery (369,369) sits at the anchor, so a merged counter/shelf
 * kit is built here. 09:00-18:00, on foot: start a 4-minute hunt, inspect
 * 4 blipped staff peds in order (hold 1.5 s, badge vs receipt), then eject
 * the mole. Wrong eject: -10 s and +25 heat. A lookout patrols the
 * counter - caught within 3 m costs 10 s. Checks pay PAY.petty (double if
 * under 40 s on that staff); finishing pays PAY.gig.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 365, CZ = -29;
const NEAR = 280;
const DURATION = 240;
const HOLD_S = 1.5;
const START_R = 7;
const WORK_R = 3.5;
const SPOT_R = 3;
const SPOT_COST = 10;
const FAST_PAY_S = 40;
const OPEN_H = 9, CLOSE_H = 18;
const COOLDOWN = 30;

const STAFF_X = [-9, -3, 3, 9];
const STAFF_Z = CZ + 4;
const LOOK_Z = CZ - 0.5;
const LOOK_MIN = CX - 11, LOOK_MAX = CX + 11;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  const g = flat(new THREE.BoxGeometry(w, h, d)); g.translate(x, y, z); return tint(g, hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10) {
  const g = flat(new THREE.CylinderGeometry(rt, rb, h, seg)); g.translate(x, y, z); return tint(g, hex);
}

interface Staff {
  model: CharacterModel | null;
  x: number; z: number; y: number;
  female: boolean;
  badge: number; receipt: number; isMole: boolean;
  checked: boolean; ejected: boolean;
  verdict: string;
}

export class MoleHunt implements System {
  static anchor = { x: CX, z: CZ, r: 110 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff5a6a', size: 9 };
  private geos: THREE.BufferGeometry[] = [];
  private staff: Staff[] = [];
  private lookout: CharacterModel | null = null;
  private lookX = LOOK_MIN;
  private lookDir = 1;
  private state: 'idle' | 'inspect' | 'eject' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private targetT = 0;
  private spotCd = 0;
  private spotAcc = 0;
  private cooldown = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).moleHunt = this;
    this.group.name = 'mole-hunt';
    this.dynGroup.name = 'mole-hunt-dyn';
    this.dynGroup.visible = false;
    this.buildKit();
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff5a6a, owner: this.dynGroup, visible: false });
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffb3ba;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (this.state !== 'idle') this.finish(false, 'Hunt over'); });
  }

  busy(): boolean { return this.state !== 'idle'; }

  debug() {
    return {
      active: this.state !== 'idle', visible: this.group.visible || this.dynGroup.visible,
      state: this.state, checked: this.idx, timeLeft: this.state === 'idle' ? 0 : Math.ceil(this.timeLeft),
      staff: this.staff.length, mole: this.staff.findIndex((s) => s.isMole),
      lookout: !!this.lookout, hoursOpen: this.hoursOpen(),
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private buildKit() {
    const y = this.ground(CX, CZ);
    const parts: THREE.BufferGeometry[] = [];
    // Ground pad, counter, shelves behind it, crates, sign board, lamp posts.
    parts.push(box(28, 0.08, 16, CX, y + 0.04, CZ, 0x6a6f66));
    parts.push(box(24, 1.05, 1.1, CX, y + 0.52, CZ - 2, 0x8a3b3b));
    parts.push(box(24.4, 0.08, 1.4, CX, y + 1.09, CZ - 2, 0x5e4426));
    for (let i = 0; i < 8; i++) parts.push(box(2.4, 0.28, 0.8, CX - 10.5 + i * 3, y + 1.25, CZ - 2.1, [0xd8c878, 0x7fb069, 0x4a90d9, 0xe07a5f][i % 4]));
    for (const sx of [-1, 1]) {
      parts.push(box(0.2, 3.4, 0.2, CX + sx * 11, y + 1.7, CZ - 4.6, 0x5e4426));
      parts.push(box(22, 0.12, 0.9, CX, y + 2.6, CZ - 4.6, 0x5e4426));
      parts.push(box(22, 0.12, 0.9, CX, y + 3.3, CZ - 4.6, 0x5e4426));
      for (let i = 0; i < 7; i++) parts.push(box(2.2, 0.5, 0.7, CX - 9 + i * 3, y + 2.85, CZ - 4.6, [0xc9a06a, 0x8aa86b, 0xb85c4a, 0x4a90d9][i % 4]));
    }
    for (let i = 0; i < 5; i++) parts.push(box(1.1, 1.1, 1.1, CX - 12 + i * 2.6, y + 0.55, CZ + 6.5, 0x9a7a4a));
    parts.push(box(9, 1.2, 0.2, CX, y + 4.1, CZ - 4.8, 0x163a74));
    parts.push(box(9.4, 0.16, 0.3, CX, y + 4.85, CZ - 4.8, 0xd8a838));
    parts.push(box(9.4, 0.16, 0.3, CX, y + 3.35, CZ - 4.8, 0xd8a838));
    parts.push(cyl(0.09, 0.09, 3.2, CX - 13, y + 1.6, CZ + 6, 0x3a3f44, 8));
    parts.push(cyl(0.09, 0.09, 3.2, CX + 13, y + 1.6, CZ + 6, 0x3a3f44, 8));
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.userData.noBatch = false;
    this.group.add(mesh);
  }

  private makePed(female: boolean, x: number, z: number, yaw: number): CharacterModel | null {
    try {
      const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('worker', female, () => 0.31 + x * 0.013));
      m.object.position.set(x, this.ground(x, z), z);
      m.object.rotation.y = yaw;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.dynGroup.add(m.object);
      return m;
    } catch { return null; }
  }

  private startHunt() {
    if (this.state !== 'idle' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('SHOP CLOSED', `Mole hunts run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const moleIdx = Math.floor(Math.random() * 4);
    this.staff = STAFF_X.map((ox, i) => ({
      model: null, x: CX + ox, z: STAFF_Z, y: this.ground(CX + ox, STAFF_Z),
      female: i % 2 === 1, badge: 200 + i * 17 + Math.floor(Math.random() * 9),
      receipt: 0, isMole: i === moleIdx, checked: false, ejected: false, verdict: '',
    }));
    for (const s of this.staff) {
      s.receipt = s.isMole ? s.badge + 37 : s.badge;
      s.model = this.makePed(s.female, s.x, s.z, Math.PI);
    }
    this.lookout = this.makePed(false, LOOK_MIN, LOOK_Z, Math.PI / 2);
    this.lookX = LOOK_MIN; this.lookDir = 1;
    this.idx = 0; this.timeLeft = DURATION; this.targetT = 0;
    this.spotCd = 0; this.spotAcc = 0;
    this.state = 'inspect';
    this.dynGroup.visible = true;
    this.markTarget();
    this.game.bus.emit('mission', { kind: 'start', id: 'mole-hunt', text: 'Check 4 staff badges, eject the mole' });
    this.game.hud.toast('MOLE HUNT', 'Check staff in order - find the badge that does not match');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private markTarget() {
    if (this.state === 'inspect' && this.idx < this.staff.length) {
      const s = this.staff[this.idx];
      this.ring.set(s.x, s.y + 0.06, s.z, 3);
      this.ring.setVisible(true);
      this.blip.x = s.x; this.blip.z = s.z;
    } else {
      this.ring.setVisible(false);
      this.blip.x = CX; this.blip.z = CZ;
    }
  }

  private checkStaff() {
    if (this.state !== 'inspect') return;
    const s = this.staff[this.idx];
    if (!s || s.checked) return;
    const fast = this.targetT < FAST_PAY_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    const match = s.receipt === s.badge;
    s.checked = true;
    s.verdict = match ? 'MATCH' : 'MISMATCH';
    this.game.bus.emit('cash', { amount: pay, reason: 'mole hunt staff check' });
    this.game.hud.toast(`STAFF ${this.idx + 1}/4 - ${s.verdict}`, `Badge ${s.badge} vs receipt ${s.receipt} - +${pay} dollars${fast ? ' (fast double)' : ''}`);
    try { (this.game as any).audio?.play(match ? '/assets/audio/kenney-interface-sounds/success_001.ogg' : '/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.idx++;
    this.targetT = 0;
    if (this.idx >= this.staff.length) {
      this.state = 'eject';
      this.markTarget();
      this.game.hud.toast('EJECT THE MOLE', 'One badge did not match - eject that staff member');
    } else {
      this.markTarget();
    }
  }

  private ejectStaff(i: number) {
    if (this.state !== 'eject') return;
    const s = this.staff[i];
    if (!s || s.ejected) return;
    if (s.isMole) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'mole hunt complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'mole-hunt' });
      this.game.hud.toast('MOLE EJECTED', `Right call - bonus +${PAY.gig} dollars`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
      this.finish(true);
      return;
    }
    s.ejected = true;
    if (s.model) { this.dynGroup.remove(s.model.object); s.model = null; }
    this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
    this.game.wanted.addHeat(25);
    this.game.hud.toast('WRONG EJECT!', `That badge matched - -${SPOT_COST}s, +25 heat`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (!this.staff.some((v) => !v.ejected)) this.finish(false, 'Every suspect ejected - mole still inside');
  }

  private finish(ok: boolean, why = '') {
    if (this.state === 'idle') return;
    this.state = 'idle';
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'mole-hunt' });
      this.game.hud.toast('MOLE HUNT FAILED', why || 'Out of time');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    for (const s of this.staff) if (s.model) { this.dynGroup.remove(s.model.object); s.model = null; }
    this.staff = [];
    if (this.lookout) { this.dynGroup.remove(this.lookout.object); this.lookout = null; }
    this.dynGroup.visible = false;
    this.ring.setVisible(false);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private updateLookout(dt: number) {
    const k = this.lookout;
    if (!k) return;
    this.lookX += this.lookDir * 1.7 * dt;
    if (this.lookX >= LOOK_MAX) { this.lookX = LOOK_MAX; this.lookDir = -1; }
    if (this.lookX <= LOOK_MIN) { this.lookX = LOOK_MIN; this.lookDir = 1; }
    const o = k.object;
    o.position.x = this.lookX;
    o.position.z = LOOK_Z;
    o.position.y = this.ground(o.position.x, o.position.z);
    o.rotation.y = this.lookDir > 0 ? Math.PI / 2 : -Math.PI / 2;
    try { k.play('walk', 0); } catch { /* clip loading */ }
    k.update(dt);
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.spotCd > 0) this.spotCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state !== 'idle') this.finish(false, 'Hunt over');
      this.setHud('');
      return;
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar;
    const inVehicle = !!this.game.player.vehicle;

    if (this.state !== 'idle') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the mole slipped away'); return; }
      if (this.state === 'inspect') this.targetT += dt;
      // 1 Hz lookout spot check
      this.spotAcc += dt;
      if (this.spotAcc >= 1) {
        this.spotAcc -= 1;
        if (this.spotCd <= 0 && this.lookout) {
          const lo = this.lookout.object.position;
          if (Math.hypot(p.x - lo.x, p.z - lo.z) < SPOT_R) {
            this.spotCd = 8;
            this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
            this.game.hud.toast('LOOKOUT CAUGHT YOU', `Spotted at the counter - -${SPOT_COST}s`);
            try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
          }
        }
      }
      const done = this.staff.filter((s) => s.checked).map((s) => `${this.staff.indexOf(s) + 1}:${s.verdict}`).join('  ');
      this.setHud(this.state === 'inspect'
        ? `STAFF ${Math.min(this.idx + 1, 4)}/4 - ${Math.ceil(this.timeLeft)}s left - ${done}`
        : `EJECT THE MOLE - ${Math.ceil(this.timeLeft)}s left - ${done}`);
      if (this.state === 'inspect') this.game.frameBlips.push(this.blip);
      else if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push(this.blip);
      if (camFar) return;
      this.updateLookout(dt);
      for (const s of this.staff) if (s.model && !s.ejected) s.model.update(dt);
      const inter = (this.game as any).interact;
      if (!inter || inVehicle) return;
      if (this.state === 'inspect') {
        const s = this.staff[this.idx];
        if (s && Math.hypot(p.x - s.x, p.z - s.z) < WORK_R) {
          inter.offer({
            id: 'mole-hunt-check', x: s.x, y: 1, z: s.z, r: WORK_R, priority: 8, hold: HOLD_S,
            label: `Hold to check staff ${this.idx + 1}/4 badge - ${this.targetT < FAST_PAY_S ? PAY.petty * 2 : PAY.petty} dollars`,
            act: () => this.checkStaff(),
          });
        }
      } else {
        this.staff.forEach((s, i) => {
          if (!s.ejected && Math.hypot(p.x - s.x, p.z - s.z) < WORK_R) {
            inter.offer({
              id: `mole-hunt-eject-${i}`, x: s.x, y: 1, z: s.z, r: WORK_R, priority: 9, hold: HOLD_S,
              label: `Hold to eject staff ${i + 1} (${s.verdict || 'unchecked'})`,
              act: () => this.ejectStaff(i),
            });
          }
        });
      }
      return;
    }

    if (camFar) { this.setHud(''); return; }
    if (!this.hoursOpen()) {
      this.setHud(`MOLE HUNTS ${OPEN_H}:00-${CLOSE_H}:00`);
      if (!inVehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
        (this.game as any).interact?.offer({ id: 'mole-hunt-closed', x: CX, y: 1, z: CZ, r: START_R, priority: 3,
          label: `Mole hunts ${OPEN_H}:00-${CLOSE_H}:00`, act: () => this.game.hud.toast('SHOP CLOSED', `Mole hunts run ${OPEN_H}:00-${CLOSE_H}:00`) });
      }
      return;
    }
    if (this.cooldown > 0) { this.setHud(`MOLE HUNT - next round in ${Math.ceil(this.cooldown)}s`); return; }
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push(this.blip);
    this.setHud(`MOLE HUNT - check 4 badges, bank ${PAY.gig} dollars`);
    if (!inVehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      (this.game as any).interact?.offer({ id: 'mole-hunt-start', x: CX, y: 1, z: CZ, r: START_R, priority: 7, hold: 1,
        label: `Start mole hunt - 4 staff, ${PAY.gig} dollars`, act: () => this.startHunt() });
    }
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).moleHunt;
  }
}
