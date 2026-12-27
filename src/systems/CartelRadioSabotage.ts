/**
 * S1241 - Cartel Radio Sabotage. SignalTower sits at (533, 41) and
 * RadioTowerJam at (1000, -720); neither exposes a transmitter API, so this
 * is a separate cartel relay mast at (533, -41), ground from city.heightAt.
 * 19:00-23:00 an on-foot player starts a 4-minute sabotage: 4 blipped
 * transmitters in order around the mast, hold 2 s at each to cut the feed
 * (+PAY.petty, double if cut under 40 s into the run). Every 25 s a jammer
 * pulse re-lights a cut transmitter and a cut made mid-pulse costs 10 s.
 * A cartel guard ped patrols the mast; caught within 3 m costs 10 s and
 * +50 heat. Finishing pays PAY.heist. One merged mast kit, 4 transmitter
 * meshes, one ped, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Getaway } from './Getaway';

const CX = 533, CZ = -41;
const RUN_S = 240, HOLD_S = 2, PULSE_EVERY = 25, PULSE_LEN = 3;
const NEAR = 300;
const NAMES = ['CARTEL FM', 'RELAY B', 'RELAY C', 'MASTHEAD'];
const STEEL = 0x8a9098, DARK = 0x33373d, RUST = 0x9a5a33, WOOD = 0x9a7448, GRAVEL = 0x8d867c;
const CARTEL = 0xc23b2e, GLOW = 0xff5a2a;

interface Tx { x: number; z: number; mesh: THREE.Mesh; mat: THREE.MeshStandardMaterial; }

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

export class CartelRadioSabotage implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private beacon!: THREE.Mesh;
  private beaconMat!: THREE.MeshBasicMaterial;
  private txs: Tx[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ff5a2a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private gy = 0;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private done: boolean[] = [false, false, false, false];
  private paid: boolean[] = [false, false, false, false];
  private lastCut = [-1, -1, -1, -1];
  private pulseT = 0;          // time until next pulse (1 Hz tick)
  private pulseUntil = -1;     // game.time until pulse window ends
  private pulseFlash = 0;
  private spotCd = 0;
  private wins = 0;
  private disposed = false;
  private ped: CharacterModel | null = null;
  private pedX = CX + 9; private pedZ = CZ - 6; private pedTarget = 0;
  private waypoints: { x: number; z: number }[] = [];
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[464, -11, 'the coal hatch'], [464, 71, 'the laundry door'], [464, 153, 'the ice cellar']], 120, 'radio parts');
    (game as any).cartelRadioSabotage = this;
    this.group.name = 'cartel-radio-sabotage';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    this.waypoints = [
      { x: CX + 9, z: CZ - 6 }, { x: CX + 9, z: CZ + 8 },
      { x: CX - 9, z: CZ + 8 }, { x: CX - 9, z: CZ - 6 },
    ];
    this.build();
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 2.4, color: 0xff5a2a, owner: this.group });
    this.buildPed();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3a0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'cartelradio', name: 'CARTEL RADIO', glyph: 'R', bg: '#7a1220',
      rows: () => [
        { t: 'Cartel relay mast (533, -41)', s: this.active ? `Transmitter ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s` : this.inHours() ? `19:00-23:00 - finish pays ${PAY.heist} dollars` : 'Opens 19:00-23:00', c: '#ff9a7a' },
        { t: 'Knock them off air', s: this.active ? 'Sabotage live' : `4 transmitters, 4 minutes, then get away - each ${PAY.petty} dollars`, act: () => this.startRun() },
      ],
    });
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'Down at the mast - the signal lives on'); });
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 19 && h < 23; }
  private ground(x: number, z: number) { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ } return this.gy; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const gy = this.gy, TOP = 30;
    parts.push(box(20, 0.3, 20, CX, gy + 0.15, CZ, GRAVEL));
    const wAt = (y: number) => 3.2 + (0.8 - 3.2) * (y / TOP);
    for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
      for (let y = 0; y < TOP; y += 4) {
        parts.push(beam(CX + sx * wAt(y) / 2, gy + y, CZ + sz * wAt(y) / 2, CX + sx * wAt(y + 4) / 2, gy + y + 4, CZ + sz * wAt(y + 4) / 2, 0.11, STEEL));
        parts.push(beam(CX + sx * wAt(y) / 2, gy + y, CZ + sz * wAt(y) / 2, CX - sx * wAt(y + 4) / 2, gy + y + 4, CZ - sz * wAt(y + 4) / 2, 0.07, DARK));
      }
      parts.push(box(0.6, 1.8, 0.6, CX + sx * 1.8, gy + 0.9, CZ + sz * 1.8, CARTEL));
    }
    // masthead: antenna, crossbars, dish housing
    parts.push(box(0.5, 6, 0.5, CX, gy + TOP + 3, CZ, STEEL));
    parts.push(box(8, 0.18, 0.18, CX, gy + TOP + 2.2, CZ, CARTEL));
    parts.push(box(0.18, 0.18, 8, CX, gy + TOP + 3.4, CZ, CARTEL));
    parts.push(box(1.6, 1.2, 1.6, CX, gy + TOP + 1.2, CZ, 0x551111));
    // cartel hut, crates, fence, cable drums
    parts.push(box(4.5, 2.8, 3.2, CX - 7, gy + 1.4, CZ - 7, 0xb8b0a0));
    parts.push(box(5, 0.2, 3.7, CX - 7, gy + 2.9, CZ - 7, CARTEL));
    parts.push(box(1.3, 0.9, 1.3, CX + 7, gy + 0.45, CZ + 7, RUST));
    parts.push(box(1.1, 0.8, 1.1, CX + 7.6, gy + 1.3, CZ + 6.4, WOOD, 0.4));
    parts.push(box(1.2, 1.0, 1.2, CX + 6.2, gy + 0.5, CZ + 7.8, DARK, -0.3));
    for (let i = 0; i < 9; i++) parts.push(box(0.15, 1.2, 0.15, CX - 8.5 + i * 2.1, gy + 0.6, CZ + 9, STEEL));
    parts.push(box(17.4, 0.1, 0.1, CX, gy + 1.15, CZ + 9, STEEL));
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      parts.push(beam(CX + Math.cos(a) * 2.4, gy + 0.4, CZ + Math.sin(a) * 2.4, CX + Math.cos(a) * 2.4, gy + 1.4, CZ + Math.sin(a) * 2.4, 0.08, WOOD));
    }
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.name = 'cartel-radio-sabotage-mast';
      this.group.add(mesh);
    }
    // 4 transmitter boxes around the mast, each with its own emissive face
    for (let i = 0; i < 4; i++) {
      const a = Math.PI / 4 + i * (Math.PI / 2);
      const x = CX + Math.cos(a) * 6.5, z = CZ + Math.sin(a) * 6.5;
      const base = new THREE.Mesh(new THREE.BoxGeometry(1.3, 1.6, 0.9), mats.std({ color: 0x3a3f45, roughness: 0.5, metalness: 0.6 }));
      base.position.set(x, this.ground(x, z) + 0.8, z); base.rotation.y = -a + Math.PI / 2;
      base.castShadow = false; base.receiveShadow = true; base.name = `cartel-tx-${i}`;
      this.group.add(base);
      const mat = mats.unique({ color: 0x1a0d08, emissive: GLOW, emissiveIntensity: 1.6, roughness: 0.4 });
      const face = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.1, 0.12), mat);
      face.position.set(x + Math.sin(-a + Math.PI / 2) * 0.48, this.ground(x, z) + 0.85, z + Math.cos(-a + Math.PI / 2) * 0.48);
      face.rotation.y = -a + Math.PI / 2; face.castShadow = false; face.name = `cartel-tx-face-${i}`;
      this.group.add(face);
      const dish = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.7, 0.12, 12), mats.std({ color: 0xd8dbe0, roughness: 0.35, metalness: 0.7 }));
      dish.position.set(x + Math.cos(a) * 0.6, this.ground(x, z) + 2.2, z + Math.sin(a) * 0.6);
      dish.rotation.set(Math.PI / 2.4, 0, a); dish.castShadow = false;
      this.group.add(dish);
      this.txs.push({ x, z, mesh: face, mat });
    }
    this.beaconMat = mats.uniqueBasic({ color: GLOW });
    this.beacon = new THREE.Mesh(new THREE.SphereGeometry(0.45, 10, 8), this.beaconMat);
    this.beacon.position.set(CX, gy + TOP + 1.2, CZ);
    this.beacon.castShadow = false; this.beacon.name = 'cartel-radio-sabotage-beacon';
    this.group.add(this.beacon);
  }

  private buildPed() {
    try {
      this.ped = new CharacterModel(MODELS.man);
      this.ped.applyLook(randomLook('gang', false, () => 0.35));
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
    if (!this.inHours()) { this.game.hud.toast('CARTEL RADIO SABOTAGE', 'Only 19:00-23:00 - the cartel sleeps on air then'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('CARTEL RADIO SABOTAGE', 'Cut the feed on foot'); return; }
    if ((this.game.player.position.x - CX) ** 2 + (this.game.player.position.z - CZ) ** 2 > 64) { this.game.hud.toast('CARTEL RADIO SABOTAGE', 'Get to the mast base first'); return; }
    this.active = true; this.idx = 0; this.timeLeft = RUN_S; this.elapsed = 0;
    this.done = [false, false, false, false]; this.paid = [false, false, false, false];
    this.lastCut = [-1, -1, -1, -1]; this.pulseT = PULSE_EVERY; this.pulseUntil = -1; this.pulseFlash = 0; this.spotCd = 0;
    for (const t of this.txs) { t.mat.emissiveIntensity = 1.6; }
    this.game.bus.emit('mission', { kind: 'start', id: 'cartel-radio-sabotage', text: 'Cut 4 transmitters at the cartel mast in 4 minutes, then get away' });
    this.game.hud.toast('CARTEL RADIO SABOTAGE', `4 transmitters, ${RUN_S / 60} minutes - hold to cut each feed`);
    this.sound();
  }

  private cut(i: number) {
    if (!this.active || this.disposed || i !== this.idx || this.done[i]) return;
    const p = this.game.player.position, t = this.txs[i];
    if (!t || this.game.player.vehicle || (p.x - t.x) ** 2 + (p.z - t.z) ** 2 > 16) return;
    this.done[i] = true; this.lastCut[i] = this.elapsed;
    t.mat.emissiveIntensity = 0.08;
    const midPulse = this.game.time < this.pulseUntil;
    if (!this.paid[i]) {
      this.paid[i] = true;
      const fast = this.elapsed < 40;
      const pay = fast ? PAY.petty * 2 : PAY.petty;
      this.game.bus.emit('cash', { amount: pay, reason: fast ? 'fast transmitter cut' : 'transmitter cut' });
      this.game.hud.toast(`FEED ${i + 1}/4 CUT`, `+${pay} dollars${fast ? ' - double, cut in under 40 s' : ''} - ${NAMES[i]}`);
    } else {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'transmitter re-cut' });
      this.game.hud.toast(`FEED ${i + 1}/4 RE-CUT`, `+${PAY.petty} dollars - ${NAMES[i]} back off air`);
    }
    if (midPulse) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.shake = Math.max(this.game.shake, 0.04);
      this.game.hud.toast('CUT MID-PULSE!', '-10 s - the jammer pulse caught your sparks');
    }
    this.sound();
    if (i >= 3) {
      if (!this.getaway.on) { this.ring.setVisible(false); this.setHud(''); this.getaway.start(() => this.end(true, ''), () => this.end(false, 'The getaway failed')); }
      return;
    }
    this.idx = i + 1;
    while (this.idx < 4 && this.done[this.idx]) this.idx++;
    if (this.idx >= 4 && !this.getaway.on) {
      this.ring.setVisible(false); this.setHud('');
      this.getaway.start(() => this.end(true, ''), () => this.end(false, 'The getaway failed'));
    }
  }

  private firePulse() {
    let best = -1, bestT = -1;
    for (let i = 0; i < 4; i++) if (this.done[i] && this.lastCut[i] > bestT) { bestT = this.lastCut[i]; best = i; }
    if (best < 0) return;
    this.done[best] = false; this.lastCut[best] = -1;
    this.txs[best].mat.emissiveIntensity = 1.6;
    this.pulseUntil = this.game.time + PULSE_LEN; this.pulseFlash = PULSE_LEN;
    this.game.hud.toast('JAMMER PULSE!', `${NAMES[best]} re-lit - cut it again before the feed locks on`);
    this.game.shake = Math.max(this.game.shake, 0.03);
    this.sound();
    // re-order: the re-lit transmitter becomes the next target again
    if (best < this.idx) this.idx = best;
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.getaway.stop();
    this.active = false; this.pulseUntil = -1; this.pulseFlash = 0;
    this.ring.setVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'cartel-radio-sabotage' });
    if (ok) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'cartel radio sabotage complete' });
      this.game.hud.toast('CARTEL OFF AIR!', `+${PAY.heist} dollars - the rival station is silent`);
    } else this.game.hud.toast('SABOTAGE OVER', why || 'The cartel is still on air');
  }

  private updatePed(dt: number) {
    if (!this.ped) return;
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > 140) return;
    const wp = this.waypoints[this.pedTarget];
    const dx = wp.x - this.pedX, dz = wp.z - this.pedZ, d = Math.hypot(dx, dz);
    if (d < 0.6) { this.pedTarget = (this.pedTarget + 1) % this.waypoints.length; try { this.ped.play('idle', 0.15); } catch { /* anim */ } }
    else {
      const step = Math.min(d, 1.6 * dt);
      this.pedX += dx / d * step; this.pedZ += dz / d * step;
      this.ped.object.rotation.y = Math.atan2(dx, dz);
      try { this.ped.play('walk', 0.1); } catch { /* anim */ }
    }
    this.ped.object.position.set(this.pedX, this.ground(this.pedX, this.pedZ) + 0.1, this.pedZ);
    this.ped.update(dt);
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    if (!this.active && camD2 > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const pulsing = this.game.time < this.pulseUntil;
    if (this.pulseFlash > 0) this.pulseFlash -= dt;
    this.beaconMat.color.setHex(pulsing ? 0xff2233 : GLOW);
    this.beacon.scale.setScalar(pulsing ? 1 + Math.sin(this.game.time * 10) * 0.4 : 1);
    this.updatePed(dt);

    if (this.active) {
      this.timeLeft -= dt; this.elapsed += dt;
      if (this.spotCd > 0) this.spotCd -= dt;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.end(false, 'Time up - 4 transmitters in 4 minutes'); return; }
      // 1 Hz pulse clock
      this.pulseT -= dt;
      if (this.pulseT <= 0) { this.pulseT = PULSE_EVERY; this.firePulse(); }
      const t = this.txs[this.idx];
      if (t) {
        this.blip.x = t.x; this.blip.z = t.z; this.blip.color = '#ff5a2a';
        this.game.frameBlips.push(this.blip);
        this.ring.set(t.x, this.ground(t.x, t.z) + 0.06, t.z, 2.2 + Math.sin(this.game.time * 4) * 0.25);
        this.ring.setColor(0xff5a2a); this.ring.setVisible(true);
        const left = Math.ceil(this.timeLeft);
        this.setHud(`CARTEL RADIO - ${NAMES[this.idx]} ${this.idx + 1}/4 - ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left${pulsing ? ' - PULSE!' : ` - pulse in ${Math.ceil(this.pulseT)}s`} - hold to cut +${PAY.petty} dollars`);
        const p = this.game.player.position;
        if (!this.game.player.vehicle && !this.game.dead && (p.x - t.x) ** 2 + (p.z - t.z) ** 2 <= 16) {
          (this.game as any).interact?.offer({
            id: 'cartel-radio-cut', x: t.x, y: 1, z: t.z, r: 4, priority: 9, hold: HOLD_S,
            label: `Cut ${NAMES[this.idx]} feed - hold to work, +${PAY.petty} dollars`,
            act: () => this.cut(this.idx),
          });
        }
      }
      // guard ped caught within 3 m
      if (this.spotCd <= 0 && this.ped && (this.game.player.position.x - this.pedX) ** 2 + (this.game.player.position.z - this.pedZ) ** 2 < 9) {
        this.spotCd = 6; this.timeLeft = Math.max(0, this.timeLeft - 10);
        try { this.game.wanted.addHeat(50); } catch { /* wanted optional */ }
        this.game.shake = Math.max(this.game.shake, 0.05);
        this.game.hud.toast('CARTEL GUARD SPOTTED YOU', '-10 s and the heat is on - break away');
        this.sound();
        if (this.timeLeft <= 0) this.end(false, 'Spotted - time up');
      }
      return;
    }

    // idle
    this.ring.set(CX, this.gy + 0.06, CZ, 2.6 + Math.sin(this.game.time * 2) * 0.2);
    this.ring.setColor(this.inHours() ? 0xff5a2a : 0x888888); this.ring.setVisible(true);
    if (this.inHours() && camD2 < NEAR * NEAR) {
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ff5a2a';
      this.game.frameBlips.push(this.blip);
    }
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36 && this.inHours()) {
      (this.game as any).interact?.offer({
        id: 'cartel-radio-start', x: CX, y: 1, z: CZ, r: 4.5, priority: 8,
        label: `Sabotage Cartel Radio - 4 transmitters in 4 minutes, then get away, finish ${PAY.heist} dollars`,
        act: () => this.startRun(),
      });
      this.setHud(`CARTEL RADIO SABOTAGE - 19:00-23:00 - 4 transmitters, finish ${PAY.heist} dollars - silenced ${this.wins}`);
    } else this.setHud(this.inHours() ? '' : 'CARTEL RADIO SABOTAGE - 19:00-23:00 only');
  }

  busy(): boolean { return this.active || this.getaway.on; }

  debug() {
    return { active: this.active, visible: this.group.visible, stage: this.idx, timeLeft: Math.round(this.timeLeft), pulsing: this.game.time < this.pulseUntil, wins: this.wins, open: this.inHours() };
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.getaway.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const t of this.txs) t.mat.dispose();
    this.beaconMat.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).cartelRadioSabotage;
  }
}
