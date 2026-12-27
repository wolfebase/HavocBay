/**
 * S959 - Radio Tower Jam. SignalTower sits at (533, 41) in the east outskirts,
 * so this is a separate tall lattice mast on the north ridge at (1000, -720),
 * ground sampled from game.city.heightAt. 20:00-03:00 an on-foot player starts
 * a 4-minute climb: 4 relay stages in order around the mast, hold 1.5 s at
 * each to swap a jammer (+PAY.petty first time). A 30% wind gust per swap
 * knocks the player back one stage. A patrol ped at the base costs 10 s if
 * spotted within 4 m. Finishing pays PAY.score, drops a star
 * (game.wanted.addHeat(-100)) and jams the police band for 3 real minutes.
 * One merged mast mesh, one patrol ped, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, LOOKS } from '../entities/CharacterModel';

const CX = 1000, CZ = -720;
const RUN_S = 240, HOLD_S = 1.5, JAM_S = 180;
const HEIGHTS = [8, 16, 24, 32];
const STAGE_NAMES = ['BASE RELAY', 'MID RELAY', 'UPPER RELAY', 'MASTHEAD JAMMER'];
const STEEL = 0x8a9098, DARK = 0x33373d, RUST = 0x9a5a33, WOOD = 0x9a7448, GRAVEL = 0x8d867c;

interface Stage { x: number; z: number; h: number; a: number }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d); if (ry) g.rotateY(ry); g.translate(x, y, z); return tint(flat(g), hex);
}
function beam(x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, r: number, hex: number) {
  const dx = x2 - x1, dy = y2 - y1, dz = z2 - z1, len = Math.hypot(dx, dy, dz) || 1;
  const g = new THREE.CylinderGeometry(r, r, len, 6);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / len, dy / len, dz / len)));
  g.translate((x1 + x2) / 2, (y1 + y2) / 2, (z1 + z2) / 2);
  return tint(flat(g), hex);
}

export class RadioTowerJam implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private beacon!: THREE.Mesh;
  private beaconMat!: THREE.MeshBasicMaterial;
  private stages: Stage[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ff4a5a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private gy = 0;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private done: boolean[] = [false, false, false, false];
  private paid: boolean[] = [false, false, false, false];
  private climbT = 0;
  private climbH = 0;
  private jamUntil = 0;
  private spotCd = 0;
  private wins = 0;
  private disposed = false;
  private ped: CharacterModel | null = null;
  private pedX = CX + 7; private pedZ = CZ + 5; private pedTarget = 0;

  constructor(private game: Game) {
    (game as any).radioTowerJam = this;
    this.group.name = 'radio-tower-jam';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    for (let i = 0; i < 4; i++) {
      const a = Math.PI / 4 + i * (Math.PI / 2);
      this.stages.push({ x: CX + Math.cos(a) * 3.4, z: CZ + Math.sin(a) * 3.4, h: HEIGHTS[i], a });
    }
    this.build();
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 2.4, color: 0xff4a5a, owner: this.group });
    this.buildPed();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3c0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'radiotowerjam', name: 'RADIO JAM', glyph: 'J', bg: '#7a1220',
      rows: () => [
        { t: 'North ridge mast (1000, -720)', s: this.active ? `Stage ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s` : this.inHours() ? `20:00-03:00 - finish pays ${PAY.score} dollars` : 'Opens 20:00-03:00', c: '#ff8a9a' },
        { t: 'Start the climb', s: this.active ? 'Climb live' : `4 jammers, 4 minutes - each ${PAY.petty} dollars`, act: () => this.startRun() },
      ],
    });
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'Down at the mast - climb over'); });
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 3; }
  private ground(x: number, z: number) { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ } return this.gy; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const gy = this.gy, TOP = 36;
    parts.push(box(18, 0.3, 18, CX, gy + 0.15, CZ, GRAVEL));
    const wAt = (y: number) => 3.0 + (0.8 - 3.0) * (y / TOP);
    for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
      for (let y = 0; y < TOP; y += 4) {
        parts.push(beam(CX + sx * wAt(y) / 2, gy + y, CZ + sz * wAt(y) / 2, CX + sx * wAt(y + 4) / 2, gy + y + 4, CZ + sz * wAt(y + 4) / 2, 0.11, STEEL));
        parts.push(beam(CX + sx * wAt(y) / 2, gy + y, CZ + sz * wAt(y) / 2, CX - sx * wAt(y + 4) / 2, gy + y + 4, CZ + sz * wAt(y + 4) / 2, 0.07, DARK));
      }
      parts.push(box(0.6, 1.8, 0.6, CX + sx * 1.7, gy + 0.9, CZ + sz * 1.7, RUST));
    }
    // relay platforms + jammer boxes, one per stage
    for (let i = 0; i < 4; i++) {
      const s = this.stages[i], w = wAt(s.h) / 2 + 0.7;
      parts.push(box(2.6, 0.3, 2.6, CX, gy + s.h, CZ, WOOD));
      parts.push(box(0.9, 1.2, 0.6, s.x, gy + s.h + 0.75, s.z, i === 3 ? RUST : 0x2e6b3a));
      parts.push(box(0.5, 0.4, 0.5, s.x, gy + s.h + 1.6, s.z, 0xffd23f));
      parts.push(beam(CX, gy + s.h + 0.2, CZ, s.x, gy + s.h + 0.2, s.z, 0.06, STEEL));
      void w;
    }
    // spiral ladder steps up the mast
    for (let i = 0; i < 40; i++) {
      const a = i * 0.55, y = gy + 1.5 + (i / 39) * (TOP - 3);
      const r = wAt(y - gy) / 2 + 0.55;
      parts.push(box(0.55, 0.07, 0.24, CX + Math.cos(a) * r, y, CZ + Math.sin(a) * r, 0xf2b705, -a));
    }
    // masthead: antenna, crossbars, red light housing
    parts.push(box(0.5, 6, 0.5, CX, gy + TOP + 3, CZ, STEEL));
    parts.push(box(7, 0.18, 0.18, CX, gy + TOP + 2.2, CZ, DARK));
    parts.push(box(0.18, 0.18, 7, CX, gy + TOP + 3.4, CZ, DARK));
    parts.push(box(0.8, 0.8, 0.8, CX, gy + TOP + 1.2, CZ, 0x551111));
    // fence + base hut with a spare-jammer crate
    for (let i = 0; i < 9; i++) parts.push(box(0.15, 1.2, 0.15, CX - 8 + i * 2, gy + 0.6, CZ + 8, STEEL));
    parts.push(box(16.2, 0.1, 0.1, CX, gy + 1.15, CZ + 8, STEEL));
    parts.push(box(4, 2.6, 3, CX - 6, gy + 1.3, CZ - 6, 0xb8b0a0));
    parts.push(box(4.4, 0.2, 3.4, CX - 6, gy + 2.7, CZ - 6, RUST));
    parts.push(box(1.2, 0.8, 1.2, CX + 6, gy + 0.4, CZ + 6, 0x3a3f45));
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.name = 'radio-tower-jam-mast';
      this.group.add(mesh);
    }
    this.beaconMat = mats.uniqueBasic({ color: 0xff2233 });
    this.beacon = new THREE.Mesh(new THREE.SphereGeometry(0.4, 10, 8), this.beaconMat);
    this.beacon.position.set(CX, gy + TOP + 1.2, CZ);
    this.beacon.castShadow = false;
    this.beacon.name = 'radio-tower-jam-beacon';
    this.group.add(this.beacon);
  }

  private buildPed() {
    try {
      this.ped = new CharacterModel(MODELS.man);
      this.ped.applyLook(LOOKS.officer ?? undefined);
      this.ped.object.position.set(this.pedX, this.ground(this.pedX, this.pedZ) + 0.1, this.pedZ);
      this.ped.whenReady.then(() => { if (!this.disposed) this.ped?.play('idle', 0); }).catch(() => {});
      this.group.add(this.ped.object);
    } catch { this.ped = null; }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private sound() { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); }

  private startRun() {
    if (this.active) return;
    if (!this.inHours()) { this.game.hud.toast('RADIO TOWER JAM', 'Only 20:00-03:00 - the police band sleeps then'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('RADIO TOWER JAM', 'Climb on foot'); return; }
    if ((this.game.player.position.x - CX) ** 2 + (this.game.player.position.z - CZ) ** 2 > 64) { this.game.hud.toast('RADIO TOWER JAM', 'Get to the mast base first'); return; }
    this.active = true; this.idx = 0; this.timeLeft = RUN_S; this.climbT = 0; this.spotCd = 0;
    this.done = [false, false, false, false]; this.paid = [false, false, false, false];
    this.game.bus.emit('mission', { kind: 'start', id: 'radio-tower-jam', text: 'Swap 4 jammers up the mast in 4 minutes' });
    this.game.hud.toast('RADIO TOWER JAM', `4 jammers, ${RUN_S / 60} minutes - hold at each relay`);
    this.sound();
  }

  private swap(i: number) {
    if (!this.active || this.disposed || i !== this.idx || this.done[i] || this.climbT > 0) return;
    const p = this.game.player.position, s = this.stages[i];
    if (this.game.player.vehicle || (p.x - s.x) ** 2 + (p.z - s.z) ** 2 > 16) return;
    this.done[i] = true;
    if (!this.paid[i]) {
      this.paid[i] = true;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'jammer swapped' });
      this.game.hud.toast(`JAMMER ${i + 1}/4 SWAPPED`, `+${PAY.petty} dollars - ${STAGE_NAMES[i]}`);
    } else this.game.hud.toast(`JAMMER ${i + 1}/4 REWORKED`, `${STAGE_NAMES[i]} - already paid`);
    this.sound();
    this.climbT = 1.0; this.climbH = s.h;
    this.game.player.frozen = true;
    try { this.game.player.teleport(new THREE.Vector3(s.x, this.ground(s.x, s.z) + s.h, s.z)); } catch { /* stay put */ }
    if (i >= 3) { this.end(true, ''); return; }
    // wind gust: 30% knocks the player back one stage
    if (Math.random() < 0.3) {
      this.idx = i - 1;
      if (this.idx >= 0) this.done[this.idx] = false;
      this.game.hud.toast('WIND GUST!', `Blown back to relay ${this.idx + 1} - hold the ladder`);
      this.game.shake = Math.max(this.game.shake, 0.03);
    } else this.idx = i + 1;
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.climbT = 0;
    try { this.game.player.frozen = false; } catch { /* player gone */ }
    try { this.game.player.teleport(new THREE.Vector3(CX + 6, this.ground(CX + 6, CZ + 6) + 0.2, CZ + 6)); } catch { /* stay put */ }
    this.ring.setVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'radio-tower-jam' });
    if (ok) {
      this.wins++;
      this.jamUntil = this.game.time + JAM_S;
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'radio tower jam complete' });
      try { this.game.wanted?.addHeat?.(-100); } catch { /* wanted optional */ }
      this.game.hud.toast('POLICE BAND JAMMED!', `+${PAY.score} dollars - one star dropped, band dead ${JAM_S / 60} minutes`);
    } else this.game.hud.toast('CLIMB OVER', why || 'Run over - the band is still live');
  }

  private updatePed(dt: number) {
    if (!this.ped) return;
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > 140) return;
    const tx = this.pedTarget === 0 ? CX + 7 : CX - 7, tz = CZ + 5;
    const dx = tx - this.pedX, dz = tz - this.pedZ, d = Math.hypot(dx, dz);
    if (d < 0.6) { this.pedTarget = 1 - this.pedTarget; try { this.ped.play('idle', 0.15); } catch { /* anim */ } }
    else {
      const step = Math.min(d, 1.5 * dt);
      this.pedX += dx / d * step; this.pedZ += dz / d * step;
      this.ped.object.rotation.y = Math.atan2(dx, dz);
      try { this.ped.play('walk', 0.1); } catch { /* anim */ }
    }
    this.ped.object.position.set(this.pedX, this.ground(this.pedX, this.pedZ) + 0.1, this.pedZ);
    this.ped.update(dt);
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    const jammed = this.game.time < this.jamUntil;
    if (!this.active && camD2 > 400 * 400) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.beaconMat.color.setHex(jammed ? 0xff2233 : 0xff8844);
    this.beacon.scale.setScalar(jammed ? 1 + Math.sin(this.game.time * 6) * 0.35 : 1);
    this.updatePed(dt);

    if (this.active) {
      this.timeLeft -= dt;
      if (this.spotCd > 0) this.spotCd -= dt;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.end(false, 'Time up - 4 jammers in 4 minutes'); return; }
      // climb animation: ride the ladder up, then drop to the next ground stage
      if (this.climbT > 0) {
        this.climbT -= dt;
        if (this.climbT <= 0) {
          this.climbT = 0;
          try { this.game.player.frozen = false; } catch { /* player gone */ }
          if (this.idx < 4) {
            const s = this.stages[this.idx];
            try { this.game.player.teleport(new THREE.Vector3(s.x, this.ground(s.x, s.z) + 0.2, s.z)); } catch { /* stay put */ }
          }
        }
        return;
      }
      const s = this.stages[this.idx];
      this.blip.x = s.x; this.blip.z = s.z; this.blip.color = '#ff4a5a';
      this.game.frameBlips.push(this.blip);
      this.ring.set(s.x, this.ground(s.x, s.z) + 0.06, s.z, 2.2 + Math.sin(this.game.time * 4) * 0.25);
      this.ring.setColor(0xff4a5a); this.ring.setVisible(true);
      const left = Math.ceil(this.timeLeft);
      this.setHud(`RADIO TOWER JAM - ${STAGE_NAMES[this.idx]} ${this.idx + 1}/4 - ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left - hold to swap +${PAY.petty} dollars`);
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - s.x) ** 2 + (p.z - s.z) ** 2 <= 16) {
        (this.game as any).interact?.offer({
          id: 'radio-tower-jam-swap', x: s.x, y: 1, z: s.z, r: 4, priority: 9, hold: HOLD_S,
          label: `Swap ${STAGE_NAMES[this.idx]} jammer - hold to work, +${PAY.petty} dollars`,
          act: () => this.swap(this.idx),
        });
      }
      // patrol ped spotted within 4 m costs 10 s
      if (this.spotCd <= 0 && this.ped && (p.x - this.pedX) ** 2 + (p.z - this.pedZ) ** 2 < 16) {
        this.spotCd = 6; this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.game.shake = Math.max(this.game.shake, 0.04);
        this.game.hud.toast('PATROL SPOTTED YOU', '-10 s - keep moving');
        this.sound();
        if (this.timeLeft <= 0) this.end(false, 'Spotted - time up');
      }
      return;
    }

    // idle
    this.ring.set(CX, this.gy + 0.06, CZ, 2.6 + Math.sin(this.game.time * 2) * 0.2);
    this.ring.setColor(this.inHours() ? 0xff4a5a : 0x888888);
    this.ring.setVisible(true);
    if (this.inHours()) {
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ff4a5a';
      if (camD2 < 400 * 400) this.game.frameBlips.push(this.blip);
    }
    const p = this.game.player.position;
    const nearBase = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    if (nearBase && this.inHours()) {
      (this.game as any).interact?.offer({
        id: 'radio-tower-jam-start', x: CX, y: 1, z: CZ, r: 4.5, priority: 8,
        label: `Start Radio Tower Jam - 4 jammers in 4 minutes, finish ${PAY.score} dollars`,
        act: () => this.startRun(),
      });
      this.setHud(jammed ? `POLICE BAND JAMMED - ${Math.ceil(this.jamUntil - this.game.time)} s left` : `RADIO TOWER JAM - 20:00-03:00 - 4 jammers, finish ${PAY.score} dollars - jams won ${this.wins}`);
    } else this.setHud(jammed ? `POLICE BAND JAMMED - ${Math.ceil(this.jamUntil - this.game.time)} s left` : this.inHours() ? '' : 'RADIO TOWER JAM - 20:00-03:00 only');
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, stage: this.idx, timeLeft: Math.round(this.timeLeft), jammed: this.game.time < this.jamUntil, wins: this.wins, open: this.inHours() };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.game.player.frozen = false; } catch { /* player gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose(); // shared Mats materials stay cached for everyone
    });
    this.beaconMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).radioTowerJam;
  }
}
