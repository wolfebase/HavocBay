import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// Phone Snatch Sprint - Neon Strip, anchor (164, 41), east pavement x = 176.5
// (12.5 m east of street x = 164), ground y 0. The fun is the alarm: a phone
// only snatches clean while its owner alarm PINGS. Grab on the ping, not the blip.
// Quiet grabs cost 10 s. 4 ping grabs bank PAY.gig. Hours 18:00-24:00, owner chase kept.
// Show spot: 164, 2, 41 looking down the street at the coral kiosk.
const CX = 176.5, CZ = 41;
const NEAR = 300;
const RUN_SECS = 150;
const PING_LEN = 1.5; // seconds the alarm rings
const PING_CYCLE = 4.2; // ping, then quiet
const QUIET_PENALTY = 10;
const CATCH_R = 3;
const CATCH_PENALTY = 10;
const OWNER_SPEED = 5.1;
const CORAL = 0xff6a4a;
const DROP_DEFS = [
  { x: 174.5, z: 32 }, { x: 174.5, z: 50 }, { x: 175, z: 38 }, { x: 175, z: 44 },
];

export class PhoneSnatchSprint implements System {
  static anchor = { x: 164, z: 41, r: 60 };
  private group = new THREE.Group();
  private drops = DROP_DEFS.map((d) => ({ ...d, done: false }));
  private rings: InstHandle[] = [];
  private startRing: InstHandle | null = null;
  private phoneMesh: THREE.Mesh | null = null;
  private glow: THREE.MeshStandardMaterial;
  private blip: Blip = { x: CX, z: CZ, color: '#39d5ff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private pingT = 0; // time inside the current ping cycle
  private wasPinging = false;
  private catchCd = 0;
  private caught = 0;
  private snatched = 0; // ping grabs only
  private owner: CharacterModel | null = null;
  private ownerHome = new THREE.Vector3(CX, 0, CZ);
  private clocked = 0;
  private car: Vehicle | null = null;
  private geos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).phoneSnatchSprint = this;
    this.group.name = 'phone-snatch-sprint';
    this.glow = mats.unique({ color: 0x332200, emissive: 0xffd23f, emissiveIntensity: 1 });
    this.buildKiosk();
    this.buildDressing();
    this.spawnCar();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0x39d5ff, owner: this.group });
    for (const d of this.drops) {
      this.rings.push(inst.add('ring', { x: d.x, y: 0.06, z: d.z, scale: 2.4, color: 0x888888, owner: this.group }));
    }
    const phoneGeo = new THREE.BoxGeometry(0.45, 0.9, 0.08);
    this.geos.push(phoneGeo);
    this.phoneMesh = new THREE.Mesh(phoneGeo, this.glow);
    this.phoneMesh.userData.noBatch = true;
    this.phoneMesh.visible = false;
    this.group.add(this.phoneMesh);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'phonesnatch', name: 'PHONE SNATCH', glyph: 'P', bg: '#8a2a14',
      rows: () => [
        { t: 'Coral kiosk', s: this.active ? `Ping grabs ${this.snatched}/4 - ${Math.ceil(this.timeLeft)}s left` : 'Open 18:00-24:00', c: '#ffd23f' },
        { t: 'Start a sprint', s: `Grab on the alarm ping - finish pays ${PAY.gig} dollars`, act: () => this.start() },
      ],
    });
  }

  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material) {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildKiosk() {
    // Coral front (west face at x = 176.5, body runs east to 179.5), z 36-46.
    const coral: THREE.BufferGeometry[] = [];
    const dark: THREE.BufferGeometry[] = [];
    const box = (arr: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z); arr.push(g);
    };
    box(coral, 0.3, 3.2, 10, 176.5, 1.6, CZ); // front wall
    box(coral, 3, 0.35, 10.6, 178, 3.35, CZ); // canopy slab
    box(coral, 3, 0.9, 1.6, 176.7, 0.45, CZ); // counter along the front
    box(dark, 0.35, 3.2, 0.35, 176.4, 1.6, 36.2); // front pillars
    box(dark, 0.35, 3.2, 0.35, 176.4, 1.6, 45.8);
    box(dark, 0.35, 3.2, 0.35, 179.4, 1.6, 36.2);
    box(dark, 0.35, 3.2, 0.35, 179.4, 1.6, 45.8);
    box(dark, 3.2, 0.25, 10.8, 178, 0.12, CZ); // foot / plinth
    this.merged(coral, mats.std({ color: CORAL, roughness: 0.65 }));
    this.merged(dark, mats.std({ color: 0x23262b, roughness: 0.8 }));
    // Lit canopy underside + lamp orbs: the ONE glow material, pulsed with the alarm.
    const underGeo = new THREE.BoxGeometry(2.8, 0.08, 10.2);
    this.geos.push(underGeo);
    const under = new THREE.Mesh(underGeo, this.glow);
    under.position.set(178, 3.15, CZ);
    under.userData.noBatch = true;
    this.group.add(under);
    const orbGeo = new THREE.SphereGeometry(0.16, 10, 8);
    this.geos.push(orbGeo);
    for (let i = 0; i < 4; i++) {
      const orb = new THREE.Mesh(orbGeo, this.glow);
      orb.position.set(178, 2.95, CZ - 3.75 + i * 2.5);
      orb.userData.noBatch = true;
      this.group.add(orb);
    }
  }

  private buildDressing() {
    // At most 6 PropKit props, all on the east pavement (x >= 174), facing the street.
    props.add(this.group, 'sign', { x: 176.5, y: 0.35, z: 37.5, rotY: -Math.PI / 2, text: 'PHONE\nSNATCH', color: CORAL });
    props.add(this.group, 'lamp', { x: 174.2, z: 34.5, color: 0xffd23f });
    props.add(this.group, 'floodlight', { x: 179.5, z: 52, rotY: -Math.PI / 2, color: CORAL });
    props.add(this.group, 'stall', { x: 178.5, z: 31, rotY: -Math.PI / 2, text: 'PHONES', color: CORAL });
    props.add(this.group, 'desk', { x: 178.5, z: 51.5, rotY: -Math.PI / 2, text: 'DROPS' });
    props.add(this.group, 'cones', { x: 174.2, z: 55, rotY: Math.PI / 2 });
    this.game.gfx.scene.add(this.group);
  }

  private spawnCar() {
    try {
      // Kerb bay: 6.5 m east of the x = 164 street centre line, parallel to traffic.
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(170.5, 0.9, CZ), 0, CORAL);
      if (this.car?.input) this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 18 && h < 24;
  }

  private pinging(): boolean { return this.pingT < PING_LEN; }

  private start() {
    if (this.active || this.disposed || !this.isOpen()) return;
    if (this.game.player.vehicle || this.game.dead) return;
    this.active = true; this.idx = 0; this.timeLeft = RUN_SECS;
    this.pingT = 0; this.wasPinging = false;
    this.catchCd = 0; this.caught = 0; this.snatched = 0;
    for (const d of this.drops) d.done = false;
    this.spawnOwner();
    this.game.bus.emit('mission', { kind: 'start', id: 'phone-snatch-sprint', text: 'Snatch 4 phones on the alarm ping' });
    this.game.hud.toast('PHONE SNATCH SPRINT', 'Grab only while the alarm pings - quiet grabs cost 10 seconds');
    this.syncMarkers();
  }

  private spawnOwner() {
    if (this.owner) return;
    const d = this.drops[0];
    const m = new CharacterModel(MODELS.woman);
    m.applyLook(randomLook('casual', true, () => 0.47));
    m.object.position.set(d.x + 11, 0, d.z - 8);
    this.ownerHome.set(d.x + 11, 0, d.z - 8);
    m.whenReady.then(() => m.play('run', 0)).catch(() => {});
    this.group.add(m.object);
    this.owner = m;
  }

  private removeOwner() {
    if (!this.owner) return;
    this.group.remove(this.owner.object);
    this.owner = null;
  }

  private relocateOwner() {
    if (!this.owner) return;
    const d = this.drops[this.idx];
    if (!d) return;
    this.owner.object.position.set(d.x - 11, 0, d.z - 9);
    this.ownerHome.set(d.x - 11, 0, d.z - 9);
    this.owner.object.rotation.y = Math.atan2(d.x - this.owner.object.position.x, d.z - this.owner.object.position.z);
  }

  private syncMarkers() {
    this.startRing?.setVisible(!this.active);
    this.startRing?.setColor(0x39d5ff);
    for (let i = 0; i < this.drops.length; i++) {
      const d = this.drops[i];
      const r = this.rings[i];
      if (!r) continue;
      if (d.done) { r.setVisible(false); continue; }
      r.setVisible(true);
      r.setColor(this.active && i === this.idx ? (this.pinging() ? 0xffd23f : 0xff6a4a) : 0x888888);
    }
    if (this.phoneMesh) {
      const cur = this.active ? this.drops[this.idx] : null;
      this.phoneMesh.visible = !!cur && !cur.done;
      if (cur) this.phoneMesh.position.set(cur.x, 1.1, cur.z);
    }
  }

  private tryGrab(i: number) {
    if (!this.active || i !== this.idx) return;
    const d = this.drops[i];
    if (!d || d.done) return;
    if (!this.pinging()) {
      // Quiet phone: no count, 10 seconds gone.
      this.timeLeft = Math.max(1, this.timeLeft - QUIET_PENALTY);
      this.game.hud.toast('QUIET PHONE', `No ping - -${QUIET_PENALTY} seconds. Wait for the alarm`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(d.x, 1.5, d.z) });
      return;
    }
    d.done = true;
    this.snatched++;
    this.game.hud.toast('PING GRAB', `${this.snatched}/4 - clean snatch on the alarm`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: new THREE.Vector3(d.x, 1.5, d.z) });
    try { this.game.wanted?.addHeat?.(20); } catch { /* wanted optional */ }
    this.idx++;
    this.pingT = 0; this.wasPinging = false; // next drop starts its alarm fresh
    if (this.idx >= this.drops.length) { this.finish(true); return; }
    this.relocateOwner();
    this.syncMarkers();
  }

  private finish(ok: boolean) {
    const wasActive = this.active;
    this.active = false;
    this.removeOwner();
    if (wasActive) {
      if (ok) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'phone snatch sprint complete' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'phone-snatch-sprint' });
        this.game.hud.toast('SPRINT COMPLETE', `4 ping grabs banked - +${PAY.gig} dollars`);
      } else {
        this.game.bus.emit('mission', { kind: 'fail', id: 'phone-snatch-sprint' });
        this.game.hud.toast('SPRINT OVER', `${this.snatched}/4 ping grabs - no gig payout`);
      }
    }
    this.syncMarkers();
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, idx: this.idx, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), pinging: this.pinging(), pingGrabs: this.snatched, caught: this.caught, owner: !!this.owner, open: this.isOpen() };
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.elapsed += dt;
    // One emissive material: kiosk lamps + canopy + phone all pulse with the alarm.
    if (this.active) {
      this.pingT += dt;
      if (this.pingT >= PING_CYCLE) this.pingT -= PING_CYCLE;
      const ping = this.pinging();
      if (ping && !this.wasPinging) {
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 2, CZ) });
      }
      this.wasPinging = ping;
      this.glow.emissiveIntensity = ping ? 2.2 + Math.sin(this.elapsed * 18) * 0.7 : 0.25;
    } else {
      this.glow.emissiveIntensity = 0.9 + Math.sin(this.elapsed * 2) * 0.35;
    }

    if (!this.active) {
      if (this.isOpen() && !this.game.player.vehicle && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
          (this.game as any).interact?.offer({
            id: 'phone-snatch-start', x: CX, y: 1, z: CZ, r: 6, priority: 5, hold: 1,
            label: `Start phone snatch sprint - 4 ping grabs pay ${PAY.gig} dollars`,
            act: () => this.start(),
          });
        }
        this.blip.x = CX; this.blip.z = CZ;
        this.game.frameBlips.push(this.blip);
        this.setHud('Phone snatch: start the sprint - grab on the alarm ping');
      } else {
        this.clocked += dt;
        if (this.clocked > 0.5) { this.clocked = 0; this.setHud(this.isOpen() ? '' : 'Phone snatch sprint opens 18:00-24:00'); }
      }
      this.startRing?.set(CX, 0.06, CZ, 3 + Math.sin(this.elapsed * 3) * 0.3);
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    if (this.catchCd > 0) this.catchCd -= dt;

    const cur = this.drops[this.idx];
    if (cur) {
      this.blip.x = cur.x; this.blip.z = cur.z;
      this.game.frameBlips.push(this.blip);
      const ping = this.pinging();
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - cur.x) ** 2 + (p.z - cur.z) ** 2 < 12.25) {
        (this.game as any).interact?.offer({
          id: `phone-snatch-${this.idx}`, x: cur.x, y: 1.2, z: cur.z, r: 3.5, priority: 7,
          label: ping ? `PING! Grab phone ${this.idx + 1}/4 now` : `Wait for the ping - phone ${this.idx + 1}/4 (quiet grab costs 10s)`,
          act: () => this.tryGrab(this.idx),
        });
      }
      this.rings[this.idx]?.set(cur.x, 0.06, cur.z, ping ? 3 + Math.sin(this.elapsed * 12) * 0.4 : 2.4);
      if (this.phoneMesh) {
        this.phoneMesh.position.set(cur.x + Math.sin(this.elapsed * 2.4) * 0.25, 1.1 + Math.sin(this.elapsed * 3) * 0.12, cur.z);
        this.phoneMesh.rotation.y = Math.sin(this.elapsed * 1.6) * 0.5;
      }
      if (this.rings[this.idx]) this.rings[this.idx].setColor(ping ? 0xffd23f : 0xff6a4a);
    }

    if (this.owner) {
      const o = this.owner.object;
      const pp = this.game.player.position;
      const playerDist = Math.hypot(pp.x - o.position.x, pp.z - o.position.z);
      const dropDist = cur ? Math.hypot(cur.x - o.position.x, cur.z - o.position.z) : 999;
      const chasing = playerDist < 16 && dropDist > 2;
      const tx = chasing ? pp.x : (cur ? cur.x : this.ownerHome.x);
      const tz = chasing ? pp.z : (cur ? cur.z : this.ownerHome.z);
      const ddx = tx - o.position.x, ddz = tz - o.position.z;
      const dist = Math.hypot(ddx, ddz);
      if (dist > 0.6) {
        const step = Math.min(dist, OWNER_SPEED * dt);
        o.position.x += (ddx / dist) * step;
        o.position.z += (ddz / dist) * step;
        o.position.y = 0;
        o.rotation.y = Math.atan2(ddx, ddz);
      }
      this.owner.update(dt);
      if (this.catchCd <= 0 && !this.game.player.vehicle && !this.game.dead && playerDist < CATCH_R) {
        this.caught++;
        this.catchCd = 4;
        this.timeLeft = Math.max(1, this.timeLeft - CATCH_PENALTY);
        this.game.hud.toast('OWNER CAUGHT YOU', `-${CATCH_PENALTY} seconds - shake the owner off`);
        this.owner.object.position.set(this.ownerHome.x, 0, this.ownerHome.z);
      }
    }

    const mins = Math.floor(Math.max(0, this.timeLeft) / 60);
    const secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`${this.pinging() ? 'PING! ' : ''}PHONE SNATCH ${this.snatched}/4 - ${mins}:${String(secs).padStart(2, '0')} left${this.pinging() ? ' - grab now' : ' - wait for the ping'}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeOwner();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    for (const h of this.rings) h.remove();
    this.rings.length = 0;
    this.startRing?.remove();
    this.startRing = null;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.glow.dispose();
    delete (this.game as any).phoneSnatchSprint;
  }
}
