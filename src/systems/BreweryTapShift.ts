/**
 * S675 - Brewery Tap Shift: pour cold, keep the head.
 * At the brewery tap bar (82, 41 - the fallback / show spot; game.brewery's
 * own barPos is private and its debug() only reports x/z, so this portable
 * 6-tap station is built here and game.brewery is consulted with ?. for
 * presence / hours flavour) an interact.offer starts a 3-minute tap shift.
 * 6 thirsty peds (pool of 6, at most 8) each want a blipped tap: hold to
 * work 1 s to pour, each pays PAY.petty, finishing all 6 pays PAY.job.
 * A foam-over (30% per pour, guaranteed once by the 2nd pour so the shift
 * always shows one) blocks the next pour for 10 s unless you hold to work
 * 1 s to wipe the tap. One blip, one ped pool, idle when no shift is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const BX = 96, BZ = 41;             // tap bar in the yard 14 m off the x=82 street, long side along z
const SHIFT_SECONDS = 180;
const FOAM_SECONDS = 10;
const NEAR = 300;
const TAPS = 6;
const TAP_Z = (i: number) => BZ - 4.8 + i * 1.92; // taps run along z, customer side is +x
const HANDLE_COLOURS = [0xd84a6a, 0x3a8ad8, 0xffd76a, 0x3ad88a, 0xff7a3a, 0x9a4ad8];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = (g as THREE.BufferGeometry).attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  (g as THREE.BufferGeometry).setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  g.rotateY(ry);
  g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}

export class BreweryTapShift implements System {
  static anchor = { x: BX, z: BZ, r: 60 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private foamBlob!: InstHandle;
  private blip: Blip = { x: BX, z: BZ, color: '#ffb03a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private order: number[] = [0, 1, 2, 3, 4, 5];
  private done = 0;
  private timeLeft = 0;
  private foam = false;
  private foamLeft = 0;
  private foamTap = 0;
  private shifts = 0;
  private peds: CharacterModel[] = [];
  private pint!: THREE.Mesh;
  private pintMat = mats.unique({ color: 0xffb03a, roughness: 0.25, emissive: 0xff8a1a, emissiveIntensity: 0.35 });

  constructor(private game: Game) {
    (game as any).breweryTapShift = this;
    this.group.name = 'brewery-tap-shift';
    this.game.gfx.scene.add(this.group);
    this.buildBar();
    this.pint = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.11, 0.34, 10), this.pintMat);
    this.pint.name = 'tap-shift-pint'; this.pint.castShadow = false; this.pint.visible = false;
    this.group.add(this.pint);
    this.ring = inst.add('ring', { x: BX, y: 0.06, z: BZ, scale: 2, color: 0xffb03a, owner: this.group, visible: false });
    this.foamBlob = inst.add('sphere', { x: BX, y: 1.5, z: BZ, scale: 0.35, color: 0xfff2c0, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false, 'You went down mid-shift'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'tap-shift', name: 'TAP SHIFT', glyph: 'T', bg: '#6e4522',
        rows: () => [
          { t: 'Brewery Tap Shift', s: this.active ? `Pint ${this.done + 1}/${TAPS} - ${Math.ceil(this.timeLeft)}s left` : '3 minutes, 6 taps, wipe the foam', c: '#ffb03a' },
          { t: 'Start a shift', s: this.active ? 'Shift live' : `Finish pays ${PAY.job} dollars`, act: () => this.startShift() },
        ],
      });
    } catch { /* phone optional */ }
    this.spawnPeds();
  }

  private breweryInfo() {
    try { return (this.game as any).brewery?.debug?.() ?? null; } catch { return null; }
  }

  private buildBar() {
    const parts: THREE.BufferGeometry[] = [];
    // counter, top, back shelf, canopy + posts, chalkboard (long axis along z)
    part(parts, new THREE.BoxGeometry(1.2, 1.05, 13), 0x7a4e28, BX, 0.53, BZ);
    part(parts, new THREE.BoxGeometry(1.4, 0.08, 13.4), 0x4e3018, BX, 1.09, BZ);
    part(parts, new THREE.BoxGeometry(0.3, 0.08, 13), 0x5a3a1e, BX - 0.4, 2.1, BZ);
    part(parts, new THREE.BoxGeometry(2.6, 0.08, 14), 0x8a3a2a, BX - 0.3, 3.1, BZ);
    for (const dz of [-6.4, 6.4]) part(parts, new THREE.BoxGeometry(0.14, 3.1, 0.14), 0x4e3018, BX - 1.1, 1.55, BZ + dz);
    part(parts, new THREE.BoxGeometry(0.12, 2.2, 4.4), 0x20301e, BX - 0.85, 2.2, BZ - 3);
    part(parts, new THREE.BoxGeometry(0.1, 1.2, 2.2), 0x1a1a1a, BX - 0.85, 2.2, BZ + 4.2);
    // 6 taps with coloured handles + 6 stools on the customer side (+x)
    for (let i = 0; i < TAPS; i++) {
      const z = TAP_Z(i);
      part(parts, new THREE.BoxGeometry(0.08, 0.45, 0.08), 0x9aa2aa, BX - 0.3, 1.32, z);
      part(parts, new THREE.BoxGeometry(0.18, 0.14, 0.18), HANDLE_COLOURS[i], BX - 0.3, 1.58, z);
      part(parts, new THREE.BoxGeometry(0.5, 0.05, 0.5), 0x8a5426, BX + 1.5, 0.03, z);
      part(parts, new THREE.BoxGeometry(0.06, 0.5, 0.06), 0x9aa2aa, BX + 1.5, 0.25, z);
    }
    // two kegs + crate at the ends
    for (const dz of [-6.9, 6.9]) {
      part(parts, new THREE.CylinderGeometry(0.42, 0.42, 0.95, 12), 0xb87333, BX + 0.4, 0.48, BZ + dz);
      part(parts, new THREE.CylinderGeometry(0.14, 0.14, 0.18, 8), 0x9aa2aa, BX + 0.4, 1.05, BZ + dz);
    }
    part(parts, new THREE.BoxGeometry(0.9, 0.6, 0.9), 0x4e3018, BX - 1.6, 0.3, BZ - 6.9);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
    mesh.name = 'tap-shift-bar'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private spawnPeds() {
    for (let i = 0; i < TAPS; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      try { m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.11)); } catch { /* default look */ }
      m.object.position.set(BX, 0, TAP_Z(i));
      m.object.rotation.y = -Math.PI / 2;
      m.object.visible = false;
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    }
  }

  private startShift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - BX, p.z - BZ) > 6) { this.game.hud.toast('TAP SHIFT', 'Go to the tap bar first'); return; }
    this.active = true; this.done = 0; this.timeLeft = SHIFT_SECONDS;
    this.foam = false; this.foamLeft = 0;
    this.order = [0, 1, 2, 3, 4, 5];
    for (let i = this.order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = this.order[i]; this.order[i] = this.order[j]; this.order[j] = t;
    }
    this.peds.forEach((m, i) => { m.object.position.set(BX, 0, TAP_Z(this.order[i])); m.object.visible = true; });
    this.showCurrent();
    this.game.bus.emit('mission', { kind: 'start', id: 'brewery-tap-shift', text: 'Pour 6 pints - wipe any foam-over' });
    this.game.hud.toast('TAP SHIFT', `6 pints in 3 minutes - finish pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private showCurrent() {
    const tap = this.order[this.done] ?? 0;
    this.blip.x = BX + 1.5; this.blip.z = TAP_Z(tap); this.blip.color = this.foam ? '#ff5a3a' : '#ffb03a'; this.blip.size = 9;
    this.ring.set(this.blip.x, 0.06, this.blip.z, 1.8); this.ring.setVisible(true);
    this.pint.position.set(BX - 0.3, 1.28, TAP_Z(tap)); this.pint.visible = !this.foam;
  }

  private pour() {
    if (!this.active || this.foam) return;
    const tap = this.order[this.done] ?? 0;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'brewery tap pour' });
    this.game.hud.toast(`PINT ${this.done + 1}/${TAPS}`, `+${PAY.petty} dollars - cold and clean`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    const ped = this.peds[this.done];
    if (ped) ped.object.visible = false;
    this.done++;
    if (this.done >= TAPS) { this.finishShift(); return; }
    // Foam-over: 30% per pour, guaranteed once by the 2nd pour.
    if (this.done === 2 || Math.random() < 0.3) {
      this.foam = true; this.foamLeft = FOAM_SECONDS; this.foamTap = tap;
      this.foamBlob.set(BX - 0.3, 1.55, TAP_Z(tap), 0.5); this.foamBlob.setVisible(true);
      this.ring.set(BX + 1.5, 0.06, TAP_Z(tap), 1.8); this.ring.setColor(0xff5a3a);
      this.blip.x = BX + 1.5; this.blip.z = TAP_Z(tap); this.blip.color = '#ff5a3a';
      this.pint.visible = false;
      this.game.hud.toast('FOAM-OVER!', 'Hold to work 1 s to wipe the tap');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
    } else {
      this.showCurrent();
    }
  }

  private wipe() {
    if (!this.active || !this.foam) return;
    this.foam = false; this.foamBlob.setVisible(false);
    this.game.hud.toast('TAP WIPED', 'Head kept - back to pouring');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showCurrent();
  }

  private finishShift() {
    this.shifts++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'brewery tap shift complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'brewery-tap-shift', text: `6 pints poured - +${PAY.job} dollars` });
    this.game.hud.toast('SHIFT BANKED!', `6 pints poured - +${PAY.job} dollars`);
    this.endShift(true);
  }

  private endShift(_ok = false, why = '') {
    if (!this.active) return;
    this.active = false; this.foam = false;
    this.ring.setVisible(false); this.foamBlob.setVisible(false); this.pint.visible = false;
    for (const m of this.peds) m.object.visible = false;
    this.setHud('');
    if (!_ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'brewery-tap-shift', text: why }); this.game.hud.toast('SHIFT OVER', why); }
  }


  private waitBase: ({ x: number; y: number; z: number; yaw: number } | null)[] = [];
  private breathePeople(items: readonly (CharacterModel | { model: CharacterModel })[], dt: number) {
    const cam = this.game.gfx.camera.position;
    const t = this.game.time;
    for (let i = 0; i < items.length; i++) {
      const item = items[i]; if (!item) continue;
      const m = 'model' in item ? item.model : item;
      const o = m.object;
      if (!o.visible) continue;
      const dx = cam.x - o.position.x, dz = cam.z - o.position.z;
      let b = this.waitBase[i];
      if (!b || Math.abs(o.position.x - b.x) > 0.5 || Math.abs(o.position.z - b.z) > 0.5) {
        b = { x: o.position.x, y: o.position.y, z: o.position.z, yaw: o.rotation.y };
        this.waitBase[i] = b;
      }
      if (dx * dx + dz * dz > 3600) {
        if (o.rotation.x !== 0 || o.rotation.y !== b.yaw || o.position.y !== b.y) { o.rotation.x = 0; o.rotation.y = b.yaw; o.position.y = b.y; }
        continue;
      }
      try { if (m.current !== 'idle') m.play('idle', 0.15); } catch { /* clip optional */ }
      const ph = i * 1.37;
      if (i % 4 === 2) { o.rotation.y = b.yaw + Math.sin(t * 0.7 + ph) * 0.03; o.rotation.x = 0.09 + Math.sin(t * 0.9 + ph) * 0.02; o.position.y = b.y + Math.sin(t * 1.2 + ph) * 0.006; }
      else if (i % 4 === 3) { o.rotation.y = b.yaw + Math.sin(t * 1.1 + ph) * 0.06; o.rotation.x = 0; o.position.y = b.y + Math.abs(Math.sin(t * 5.5 + ph)) * 0.045; }
      else { o.rotation.y = b.yaw + Math.sin(t * 1.3 + ph) * 0.11; o.rotation.x = 0; o.position.y = b.y + Math.sin(t * 1.05 + ph) * 0.009; }
      try { m.update(dt); } catch { /* not ready */ }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - BX, cam.z - BZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) return;
    const p = this.game.player.position;
    if (!this.active) {
      this.ring.set(BX, 0.06, BZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setVisible(camNear);
      if (camNear) { this.blip.x = BX; this.blip.z = BZ; this.blip.color = '#ffb03a'; this.blip.size = 8; this.game.frameBlips.push(this.blip); }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - BX) ** 2 + (p.z - BZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'brewery-tap-shift-start', x: BX, y: 1, z: BZ, r: 4.5, priority: 4,
          label: `Start tap shift - 6 pints, finish pays ${PAY.job} dollars`,
          act: () => this.startShift(),
        });
      }
      this.setHud('');
      const near60 = (cam.x - BX) ** 2 + (cam.z - BZ) ** 2 < 3600;
      for (const m of this.peds) m.object.visible = near60;
      this.breathePeople(this.peds, dt);
      return;
    }
    this.timeLeft -= dt;
    if (this.foam) {
      this.foamLeft -= dt;
      this.pintMat.emissiveIntensity = 0.4 + Math.sin(this.game.time * 10) * 0.3;
      if (this.foamLeft <= 0) {
        this.foam = false; this.foamBlob.setVisible(false);
        this.game.hud.toast('FOAM RAN OVER', '10 seconds lost - the next pint waits');
        this.showCurrent();
      }
    }
    if (this.timeLeft <= 0) { this.endShift(false, `Out of time on pint ${this.done + 1} of ${TAPS}`); return; }
    this.game.frameBlips.push(this.blip);
    this.ring.set(this.blip.x, 0.06, this.blip.z, 1.8 + Math.sin(this.game.time * 5) * 0.25);
    if (this.foam) {
      if ((p.x - this.blip.x) ** 2 + (p.z - this.blip.z) ** 2 < 12.25) {
        (this.game as any).interact?.offer({
          id: 'brewery-tap-shift-wipe', x: this.blip.x, y: 1.3, z: this.blip.z, r: 3.5, priority: 5, hold: 1,
          label: `Wipe the foam-over - hold to work - ${Math.ceil(this.foamLeft)}s left`,
          act: () => this.wipe(),
        });
      }
    } else if ((p.x - this.blip.x) ** 2 + (p.z - this.blip.z) ** 2 < 12.25) {
      (this.game as any).interact?.offer({
        id: 'brewery-tap-shift-pour', x: this.blip.x, y: 1.3, z: this.blip.z, r: 3.5, priority: 5, hold: 1,
        label: `Pour pint ${this.done + 1}/${TAPS} - hold to work, +${PAY.petty} dollars`,
        act: () => this.pour(),
      });
    }
    if (Math.hypot(cam.x - BX, cam.z - BZ) < 120) {
      for (const m of this.peds) if (m.object.visible) { try { m.update(dt); } catch { /* not ready */ } }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.foam
      ? `FOAM-OVER - WIPE THE TAP - ${Math.ceil(this.foamLeft)}s left - ${this.done}/${TAPS} poured`
      : `PINT ${this.done + 1}/${TAPS} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - this.blip.x, p.z - this.blip.z))}m to the tap`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, poured: this.done,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      foam: this.foam, shifts: this.shifts, peds: this.peds.length,
      brewery: !!this.breweryInfo(), x: BX, z: BZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); this.foamBlob.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.pintMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).breweryTapShift;
  }
}
