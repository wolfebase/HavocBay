/**
 * S1045 - Power Station Blackout Heist. The real Tidewater Power Station room
 * lives at (451, 41) (src/world/RoomPowerStation.ts, checked via
 * game.powerStation), so this heist uses a merged breaker-cabinet yard at the
 * mandated fallback site (556, 356). Hours 18:00-23:00, on foot: start the
 * 4-minute blackout, then pull 4 breakers in order (hold 1.5 s each, PAY.petty
 * per pull, +25% while wanted). A pulled breaker re-closes after 25 s; a pull
 * made while another is mid-close (under 5 s left) costs 10 s. A station
 * guard patrols the yard - caught within 3 m costs 10 s. Pull all four to bank
 * PAY.big and darken the yard lamps for 60 s.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 556, CZ = 356;
const NEAR = 400;
const HOURS: [number, number] = [18, 23];
const HEIST_LEN = 240;
const PULL_HOLD = 1.5;
const RE_CLOSE = 25;
const MID_CLOSE = 5;
const DARK_LEN = 60;
const BREAKERS = [
  { x: 548, z: 351 }, { x: 564, z: 351 }, { x: 548, z: 361 }, { x: 564, z: 361 },
];
const PATROL = [
  { x: 543, z: 348 }, { x: 569, z: 348 }, { x: 569, z: 364 }, { x: 543, z: 364 },
];
const LAMPS = [
  { x: 543, z: 356 }, { x: 569, z: 356 }, { x: 556, z: 346 }, { x: 556, z: 366 },
  { x: 549, z: 351 }, { x: 563, z: 361 },
];

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function bx(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  return paint(new THREE.BoxGeometry(w, h, d).toNonIndexed().translate(x, y, z), hex);
}

export class PowerStationBlackoutHeist implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private visible = false;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private ring: InstHandle;
  private cabMats: THREE.MeshStandardMaterial[] = [];
  private lampMats: THREE.MeshStandardMaterial[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private guard: CharacterModel;
  private guardIdx = 0;
  private catchCd = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private timeLeft = 0;
  private pulled: boolean[] = [false, false, false, false];
  private reclose: number[] = [0, 0, 0, 0]; // seconds until each pulled breaker re-closes
  private darkLeft = 0;
  private done = 0;

  constructor(private game: Game) {
    (game as any).powerStationBlackoutHeist = this;
    this.group.name = 'power-station-blackout-heist';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: BREAKERS[0].x, y: 0.06, z: BREAKERS[0].z, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.ring.setVisible(false);
    this.guard = new CharacterModel(MODELS.man);
    this.guard.applyLook(randomLook('police', false, () => 0.42));
    this.guard.object.position.set(PATROL[0].x, 0, PATROL[0].z);
    this.guard.whenReady.then(() => this.guard.play('idle', 0)).catch(() => {});
    this.group.add(this.guard.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  debug() {
    return { active: this.active, visible: this.visible, pulled: this.done, timeLeft: Math.ceil(this.timeLeft),
      darkLeft: Math.ceil(this.darkLeft), guard: this.guard.object.visible, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }
  busy() { return this.active || this.darkLeft > 0; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(bx(34, 0.08, 26, CX, 0.04, CZ, 0x3a3d42));
    parts.push(bx(34, 0.08, 26, CX, 0.045, CZ, 0x2e3136));
    for (const s of [-17, 17]) for (let z = CZ - 12; z <= CZ + 12; z += 4) parts.push(bx(0.15, 2.2, 0.15, CX + s, 1.1, z, 0x8a8f96));
    for (const s of [-12, 12]) for (let x = CX - 16; x <= CX + 16; x += 4) parts.push(bx(0.15, 2.2, 0.15, x, 1.1, CZ + s, 0x8a8f96));
    parts.push(bx(34, 0.1, 0.1, CX, 2.2, CZ - 12, 0x8a8f96));
    parts.push(bx(34, 0.1, 0.1, CX, 2.2, CZ + 12, 0x8a8f96));
    parts.push(bx(0.1, 2.2, 24, CX - 17, 2.2, CZ, 0x8a8f96));
    parts.push(bx(0.1, 2.2, 24, CX + 17, 2.2, CZ, 0x8a8f96));
    for (const ox of [-10, -3, 3, 10]) {
      parts.push(bx(3.6, 2.2, 2.8, CX + ox, 1.1, CZ - 8, 0x5a6068));
      parts.push(bx(3.8, 0.12, 3.0, CX + ox, 2.26, CZ - 8, 0xd9a83a));
      parts.push(bx(0.18, 2.2, 0.18, CX + ox - 1.2, 1.1, CZ - 9.3, 0x2a3038));
      parts.push(bx(0.18, 2.2, 0.18, CX + ox + 1.2, 1.1, CZ - 9.3, 0x2a3038));
    }
    parts.push(bx(0.12, 5.5, 0.12, CX + 14, 2.75, CZ + 9, 0x2a3038));
    parts.push(bx(0.12, 5.5, 0.12, CX - 14, 2.75, CZ + 9, 0x2a3038));
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.geos.push(geo);
      const kit = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.4 }));
      kit.castShadow = false; kit.receiveShadow = true; kit.name = 'breaker-yard-kit';
      this.group.add(kit);
    }
    const cabGeo = new THREE.BoxGeometry(1.6, 2.1, 0.7).toNonIndexed();
    this.geos.push(cabGeo);
    for (const b of BREAKERS) {
      const m = mats.unique({ color: 0x1c3a5e, roughness: 0.5, metalness: 0.6, emissive: 0xffd23f, emissiveIntensity: 1.4 });
      this.cabMats.push(m);
      const cab = new THREE.Mesh(cabGeo, m);
      cab.position.set(b.x, 1.05, b.z);
      cab.rotation.y = b.x < CX ? Math.PI / 2 : -Math.PI / 2;
      cab.castShadow = false; cab.name = 'breaker-cabinet';
      this.group.add(cab);
    }
    const lampGeo = new THREE.SphereGeometry(0.22, 10, 8).toNonIndexed();
    this.geos.push(lampGeo);
    for (const l of LAMPS) {
      const m = mats.unique({ color: 0x333333, emissive: 0x9adfff, emissiveIntensity: 1.6 });
      this.lampMats.push(m);
      const poleGeo = new THREE.CylinderGeometry(0.07, 0.07, 3.4, 6).toNonIndexed();
      this.geos.push(poleGeo);
      const pole = new THREE.Mesh(poleGeo, mats.std({ color: 0x2a3038, roughness: 0.5, metalness: 0.7 }));
      pole.position.set(l.x, 1.7, l.z); pole.castShadow = false;
      this.group.add(pole);
      const bulb = new THREE.Mesh(lampGeo, m);
      bulb.position.set(l.x, 3.5, l.z); bulb.castShadow = false; bulb.name = 'yard-lamp';
      this.group.add(bulb);
    }
  }

  private inHours() { const h = this.game.gfx.timeOfDay; return h >= HOURS[0] && h < HOURS[1]; }
  private near(x: number, z: number, r: number) {
    const p = this.game.player.position;
    return (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;
  }
  private target() { return this.pulled.indexOf(false); }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private start() {
    if (this.active) return;
    this.active = true; this.timeLeft = HEIST_LEN; this.done = 0;
    this.pulled = [false, false, false, false];
    this.reclose = [0, 0, 0, 0];
    this.game.bus.emit('mission', { kind: 'start', id: 'power-station-blackout', text: 'Pull all 4 breakers before they re-close' });
    this.game.hud.toast('BLACKOUT STARTED', 'Pull 4 breakers in 4 minutes - the guard patrols the yard');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private pull(i: number) {
    if (!this.active || this.pulled[i]) return;
    if (this.reclose.some((t) => t > 0 && t <= MID_CLOSE)) {
      this.timeLeft -= 10;
      this.game.hud.toast('MID-CLOSE PULL', 'A breaker was about to re-close -10 s');
    }
    this.pulled[i] = true; this.done++;
    this.reclose[i] = RE_CLOSE;
    const wanted = this.game.wanted.level > 0;
    const amt = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: amt, reason: 'breaker pulled' });
    this.game.bus.emit('crime', { kind: 'breaker-pull', heat: 25, position: new THREE.Vector3(BREAKERS[i].x, 0, BREAKERS[i].z) });
    this.cabMats[i].emissiveIntensity = 0.08;
    this.cabMats[i].color.set(0x2a3038);
    this.game.hud.toast(`BREAKER ${this.done}/4 PULLED`, wanted ? `+${amt} dollars (wanted bonus)` : `+${amt} dollars - it re-closes in 25 s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(BREAKERS[i].x, 1, BREAKERS[i].z) });
    if (this.done >= 4) this.finish();
  }

  private finish() {
    this.active = false; this.darkLeft = DARK_LEN;
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'power station blackout' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'power-station-blackout' });
    this.game.hud.toast('DISTRICT DARK', `Blackout complete - +${PAY.big} dollars in the dark`);
    this.ring.setVisible(false);
  }

  private abort(reason: string) {
    if (!this.active) return;
    this.active = false;
    this.pulled = [false, false, false, false];
    this.reclose = [0, 0, 0, 0];
    this.resetCabinetMats();
    this.game.bus.emit('mission', { kind: 'fail', id: 'power-station-blackout' });
    this.game.hud.toast('BLACKOUT FAILED', reason);
    this.ring.setVisible(false);
  }

  private resetCabinetMats() {
    for (const m of this.cabMats) { m.emissiveIntensity = 1.4; m.color.set(0x1c3a5e); }
  }

  private updateGuard(dt: number) {
    const g = this.guard.object;
    g.visible = this.active;
    if (!this.active) return;
    const t = PATROL[this.guardIdx];
    const dx = t.x - g.position.x, dz = t.z - g.position.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.4) { this.guardIdx = (this.guardIdx + 1) % PATROL.length; return; }
    g.position.x += (dx / d) * 2.4 * dt;
    g.position.z += (dz / d) * 2.4 * dt;
    g.rotation.y = Math.atan2(dx, dz);
    this.guard.play('walk', 0.1);
    this.guard.update(dt);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.visible = !far;
    this.group.visible = !far;
    if (far) { this.setHud(''); return; }
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const hours = this.inHours();

    if (this.active) {
      this.timeLeft -= dt;
      for (let i = 0; i < 4; i++) {
        if (!this.pulled[i]) continue;
        this.reclose[i] -= dt;
        if (this.reclose[i] <= 0) {
          this.pulled[i] = false; this.done--;
          this.resetCabinetMats();
          this.game.hud.toast('BREAKER RE-CLOSED', 'A breaker snapped back - pull it again');
        }
      }
      if (this.timeLeft <= 0) { this.abort('Out of time - the grid held'); return; }
      this.updateGuard(dt);
      this.catchCd -= dt;
      const p = this.game.player.position, g = this.guard.object.position;
      if (this.catchCd <= 0 && Math.hypot(p.x - g.x, p.z - g.z) < 3) {
        this.catchCd = 6;
        this.timeLeft -= 10;
        this.game.wanted.addHeat(30);
        this.game.hud.toast('GUARD SPOTTED YOU', '-10 s - break line of sight and keep pulling');
        if (this.timeLeft <= 0) { this.abort('The guard caught you out of time'); return; }
      }
      const ti = this.target();
      if (ti >= 0) {
        const b = BREAKERS[ti];
        this.ring.set(b.x, 0.06, b.z, 2.4);
        this.ring.setColor(this.reclose.some((t) => t > 0 && t <= MID_CLOSE) ? 0xff5544 : 0xffd23f);
        this.ring.setVisible(true);
        this.blip.x = b.x; this.blip.z = b.z;
        this.game.frameBlips.push(this.blip);
        if (onFoot && this.near(b.x, b.z, 3.5)) {
          (this.game as any).interact?.offer({
            id: 'power-station-blackout-pull', x: b.x, y: 1, z: b.z, r: 3.5, priority: 5,
            label: `Pull breaker ${ti + 1} of 4 - hold to work`, hold: PULL_HOLD,
            act: () => this.pull(ti),
          });
        }
        const soon = this.reclose.filter((t) => t > 0).map((t) => Math.ceil(t));
        this.setHud(`BLACKOUT ${Math.ceil(this.timeLeft)}s - breakers ${this.done}/4 - next: #${ti + 1}` +
          (soon.length ? ` - re-closing: ${soon.join(', ')}s` : '') + ' - dodge the guard');
      } else {
        this.setHud(`BLACKOUT ${Math.ceil(this.timeLeft)}s - breakers ${this.done}/4`);
      }
      return;
    }

    if (this.darkLeft > 0) {
      this.darkLeft -= dt;
      const dim = Math.max(0.08, this.darkLeft / DARK_LEN);
      for (const m of this.lampMats) m.emissiveIntensity = 1.6 * dim;
      this.setHud(`DISTRICT DARK - ${Math.ceil(this.darkLeft)} s left`);
      if (this.darkLeft <= 0) {
        for (const m of this.lampMats) m.emissiveIntensity = 1.6;
        this.resetCabinetMats();
        this.setHud('');
      }
      this.guard.object.visible = false;
      return;
    }
    for (const m of this.lampMats) if (m.emissiveIntensity !== 1.6) m.emissiveIntensity = 1.6;
    this.guard.object.visible = false;

    if (onFoot && hours && this.near(CX, CZ, 6)) {
      (this.game as any).interact?.offer({
        id: 'power-station-blackout-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
        label: 'Start blackout heist - 4 breakers, 4 minutes',
        act: () => this.start(),
      });
      this.setHud('');
    } else if (onFoot && this.near(CX, CZ, 12)) {
      this.setHud(hours ? 'BLACKOUT HEIST - ready at the breaker yard' : `BREAKER YARD - blackout heist ${HOURS[0]}:00-${HOURS[1]}:00`);
    } else {
      this.setHud('');
    }
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    this.hud?.remove();
    for (const g of this.geos) g.dispose();
    for (const m of this.cabMats) m.dispose();
    for (const m of this.lampMats) m.dispose();
    delete (this.game as any).powerStationBlackoutHeist;
  }
}
