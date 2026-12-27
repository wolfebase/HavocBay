/**
 * S3622 - Seaplane Mail, rebuilt: the float bob IS the drop. Rent the mail boat at the Sunset Shore post
 * office on the jetty (196, 640 - SeaplaneHarbour.ts builds the deck). A floatplane bobs on the water beside
 * the jetty; a parcel only lands while the float is HIGH in its bob - a low-float drop costs 10 s and does
 * not count. 4 high drops in 150 s pay PAY.job. Rent is PAY.petty, the boat stays yours 3 real minutes.
 * Renting and dropping are interact offers, so phones play with a tap.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { charge } from '../core/Wallet';
import { PAY } from './Bank';
import { props } from '../render/PropKit';
import { Boat, BOAT_DEFS, SEA_Y } from '../entities/Boat';

const HARBOUR = { x: 196, z: 640 };
const HUT = { x: 192, z: 640 }, DECK = 0.7; // the jetty of SeaplaneHarbour.ts; DECK lifts the kit onto its boards
const KIOSK = { x: HUT.x + 7, z: HUT.z - 0.8 }; // in front of the post office
const SPAWN = { x: 212, z: 647 }; // in the water beside the jetty
const PLANE = { x: 221, z: 640 }; // floatplane moored east of the jetty end, on the water
const RENT_SECONDS = 180;
const RUN_SECONDS = 150;
const DROP_R = 9;
const LOW_COST = 10; // seconds lost on a low-float drop
const HIGH_AT = 0.65; // bobNorm at or above this counts as high

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  return part(new THREE.BoxGeometry(w, h, d), x, y, z, 0, ry, 0, hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10, rx = 0, ry = 0, rz = 0) {
  return part(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, rx, ry, rz, hex);
}

interface Stop { x: number; z: number; name: string; }

// A ring of coastal post boxes around the harbour: south, east, north, west.
const STOPS: Stop[] = [
  { x: 262, z: 806, name: 'South Jetty' },
  { x: 424, z: 640, name: 'East Breakwater' },
  { x: 345, z: 705, name: 'Shoal Buoy' },
  { x: 100, z: 640, name: 'West Landing' },
];

export class SeaplaneMail implements System {
  static anchor = { x: HARBOUR.x, z: HARBOUR.z, r: 80 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: 0, z: 0, color: '#ffd23e', size: 9 };
  private vehicle: Boat | null = null;
  private stop = 0;
  private running = false;
  private runUntil = 0;
  private rentUntil = 0;
  private disposed = false;
  private pulseT = 0;
  private bobPhase = 0;
  private bobNorm = 0.5;
  private floatplane: THREE.Mesh | null = null;
  private lampMat = mats.unique({ color: 0x332211, emissive: 0xffc23a, emissiveIntensity: 1 });
  private myGeos: THREE.BufferGeometry[] = [];
  private parcel: InstHandle;

  constructor(private game: Game) {
    (game as any).seaplaneMail = this;
    this.group.name = 'seaplane-mail';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: 199, y: DECK + 0.06, z: 642, scale: 2.5, color: 0xffd23e, owner: this.group });
    this.parcel = inst.add('orb', { x: PLANE.x, y: 1, z: PLANE.z, scale: 0.45, color: 0xffd23e, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9b8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.cancel('Run aborted'); });
  }

  private told = false;
  busy(): boolean { return this.running || this.vehicle !== null; }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }

  private build() {
    // Post-office front on the dry wide end of the jetty (x 184-208, z 630-654): canopy, counter, mail
    // sacks - one merged mesh, one shared vertex-colour material. Props stay on the deck; water only gets
    // the floatplane. Six PropKit props at most.
    const paint = mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.15 });
    const parts: THREE.BufferGeometry[] = [];
    // timber posts + coral roof over the counter, facing the beach (north)
    for (const [px, pz] of [[187, 632], [205, 632], [187, 637], [205, 637]] as const)
      parts.push(cyl(0.14, 0.14, 3, px, DECK + 1.5, pz, 0x6a5232, 8));
    parts.push(box(20, 0.25, 6.5, 196, DECK + 3.15, 634.5, 0xff6b57)); // coral roof
    parts.push(box(20.4, 0.3, 0.18, 196, DECK + 3.05, 631.2, 0xf2efe6)); // white fascia
    parts.push(box(12, 1.05, 1.2, 196, DECK + 0.52, 633, 0x9a7a4e)); // counter
    parts.push(box(12.4, 0.12, 1.5, 196, DECK + 1.1, 633, 0x18b8c8)); // turquoise counter top
    // mail sacks in a row, plus turquoise crates by the counter
    parts.push(box(0.95, 0.7, 0.95, 190, DECK + 0.35, 636, 0xd9b77a));
    parts.push(box(0.9, 0.62, 0.9, 191.3, DECK + 0.31, 636.4, 0xff6b57));
    parts.push(box(0.95, 0.7, 0.95, 202, DECK + 0.35, 636, 0x18b8c8));
    parts.push(cyl(0.34, 0.38, 0.4, 190.6, DECK + 0.85, 636.2, 0xb8955a, 8));
    parts.push(box(0.9, 0.9, 0.9, 199, DECK + 0.45, 635.6, 0x18b8c8));
    parts.push(box(0.8, 0.8, 0.8, 199.9, DECK + 0.4, 636.4, 0xded4c0));
    const front = mergeGeometries(parts, false);
    if (front) { this.myGeos.push(front); const m = new THREE.Mesh(front, paint); m.name = 'mail-front'; m.receiveShadow = true; this.group.add(m); }
    // the one moving light: two mail lamps on the posts, driven by the float bob
    const lampGeo = mergeGeometries([part(new THREE.SphereGeometry(0.2, 10, 8), 187, DECK + 2.65, 632), part(new THREE.SphereGeometry(0.2, 10, 8), 205, DECK + 2.65, 632)], false);
    if (lampGeo) { this.myGeos.push(lampGeo); this.group.add(new THREE.Mesh(lampGeo, this.lampMat)); }
    // floatplane on the water east of the jetty: hull, wing, floats, tail, prop
    const fp: THREE.BufferGeometry[] = [
      box(2.2, 1, 8, 0, 0.4, 0, 0xf2f4f6),
      part(new THREE.ConeGeometry(1.05, 2.2, 8), 0, 0.4, 4.9, Math.PI / 2, 0, 0, 0xff6b57),
      box(1.8, 1.3, 3, 0, 1.4, -0.5, 0x18b8c8),
      box(1.9, 0.55, 2.4, 0, 1.55, -0.5, 0x24384e),
      box(11, 0.22, 2.4, 0, 1.6, 0.6, 0xf2f4f6),
      box(0.7, 0.26, 2.4, -5.6, 1.6, 0.6, 0xff6b57), box(0.7, 0.26, 2.4, 5.6, 1.6, 0.6, 0xff6b57),
      box(3.2, 0.18, 1.2, 0, 1.4, -4.3, 0xf2f4f6),
      box(0.18, 1.4, 1.2, 0, 2.1, -4.3, 0xff6b57),
      cyl(0.34, 0.34, 6.5, -1.55, -0.2, 0.3, 0x9a7a4e, 8, Math.PI / 2),
      cyl(0.34, 0.34, 6.5, 1.55, -0.2, 0.3, 0x9a7a4e, 8, Math.PI / 2),
      box(0.16, 1.1, 0.16, -1.55, 0.7, 1.2, 0x6a5232), box(0.16, 1.1, 0.16, 1.55, 0.7, 1.2, 0x6a5232),
      cyl(0.9, 0.9, 0.12, 0, 0.5, 5.2, 0x2b2f36, 14, Math.PI / 2),
    ];
    const fpGeo = mergeGeometries(fp, false);
    if (fpGeo) {
      this.myGeos.push(fpGeo);
      this.floatplane = new THREE.Mesh(fpGeo, paint);
      this.floatplane.name = 'mail-floatplane';
      this.floatplane.position.set(PLANE.x, SEA_Y + 0.35, PLANE.z);
      this.floatplane.rotation.y = -Math.PI / 2; // bow toward the jetty
      this.group.add(this.floatplane);
    }
    props.add(this.group, 'sign', { x: 199, y: DECK, z: 642, rotY: Math.PI, text: 'MAIL', color: 0x24384e });
    props.add(this.group, 'lamp', { x: 186, y: DECK, z: 634 });
    props.add(this.group, 'lamp', { x: 206, y: DECK, z: 651 });
    props.add(this.group, 'stall', { x: 188, y: DECK, z: 649, rotY: Math.PI, text: 'POST', color: 0xff6b57 });
    props.add(this.group, 'desk', { x: 204, y: DECK, z: 649, rotY: Math.PI, text: 'MAIL', color: 0x18b8c8 });
    props.add(this.group, 'barrels', { x: 188.5, y: DECK, z: 652.5, color: 0x18b8c8 });
    props.add(this.group, 'cones', { x: 202, y: DECK, z: 631.5, rotY: Math.PI / 2, color: 0xff6b57 });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private toast(big: string, small: string) { this.game.bus.emit('toast', { big, small }); }

  private rent() {
    if (this.vehicle || this.game.dead || this.game.player.vehicle) return;
    if (!charge(this.game, PAY.petty, 'seaplane mail rental')) { this.toast('NOT ENOUGH CASH', `${PAY.petty} dollars rents the mail boat`); return; }
    const first = STOPS[0];
    const yaw = Math.atan2(first.x - SPAWN.x, first.z - SPAWN.z);
    try {
      const b = new Boat(this.game, BOAT_DEFS.find((d) => d.id === 'speed-a') ?? BOAT_DEFS[0], new THREE.Vector3(SPAWN.x, SEA_Y, SPAWN.z), yaw);
      this.fleet()?.boats.push(b); this.vehicle = b;
    } catch { this.vehicle = null; this.toast('NO BOAT AVAILABLE', 'Try again in a moment'); return; }
    this.rentUntil = this.game.time + RENT_SECONDS; this.told = false;
    this.stop = 0; this.running = true; this.runUntil = this.game.time + RUN_SECONDS;
    this.game.bus.emit('mission', { kind: 'start', id: 'seaplane-mail', text: `Deliver mail to ${first.name}` });
    this.toast('MAIL RUN!', `First stop: ${first.name} - 4 stops in ${RUN_SECONDS} s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(HUT.x, 1, HUT.z) });
  }

  private floatHigh(): boolean { return this.bobNorm >= HIGH_AT; }
  private dropMail() {
    if (!this.running) return;
    const s = STOPS[this.stop];
    if (!this.floatHigh()) { // the bob is the drop: low float = soaked parcel, no count
      this.runUntil -= LOW_COST;
      this.toast('LOW FLOAT!', `Parcel soaked - ${LOW_COST} s lost. Wait for the high float.`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(s.x, 1, s.z) });
      return;
    }
    this.stop++;
    this.game.bus.emit('mission', { kind: 'objective', id: 'seaplane-mail', text: this.stop < STOPS.length ? `High drop at ${s.name} - next: ${STOPS[this.stop].name}` : 'All mail delivered' });
    this.toast('HIGH DROP!', `${this.stop} of ${STOPS.length} - ${s.name}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(s.x, 1, s.z) });
    this.game.shake = Math.max(this.game.shake, 0.006);
    if (this.stop >= STOPS.length) this.finish(true);
  }

  private finish(ok: boolean) {
    if (!this.running) return;
    this.running = false;
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'seaplane-mail' });
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'seaplane mail run' });
      this.toast('MAIL RUN COMPLETE!', `4 high drops - +${PAY.job} dollars`);
      try { (this.game as any).missions?.bark('wren', 'Every coastal post box stamped. Nice flying, pilot.'); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'seaplane-mail' });
      this.toast('MAIL RUN FAILED', `${this.stop} of ${STOPS.length} stops - no payout`);
    }
    this.setHud('');
  }

  private cancel(reason: string) {
    if (this.running) { this.running = false; this.game.bus.emit('mission', { kind: 'abandon', id: 'seaplane-mail' }); }
    this.releaseVehicle();
    this.setHud('');
    if (reason) this.toast('MAIL RUN CANCELLED', reason);
  }

  private fleet() { return (this.game as unknown as { boats?: { boats: Boat[]; active: Boat | null } }).boats; }
  private releaseVehicle() {
    const v = this.vehicle, f = this.fleet();
    if (v && f?.active !== v) { const i = f ? f.boats.indexOf(v) : -1; if (f && i >= 0) f.boats.splice(i, 1); v.dispose(); }
    this.vehicle = null;
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const g = this.game, p = g.player.position;
    const cam = g.gfx.camera.position;
    const nearHut = (p.x - KIOSK.x) ** 2 + (p.z - KIOSK.z) ** 2 < 9;
    const camNear = (cam.x - HARBOUR.x) ** 2 + (cam.z - HARBOUR.z) ** 2 < 300 * 300;
    this.group.visible = camNear || this.running || this.vehicle !== null;
    if (!camNear && !this.running && !this.vehicle) { this.setHud(''); this.ring.setVisible(false); return; }

    // The float bob drives everything: floatplane height, mail lamps, and whether a drop counts.
    this.bobPhase += dt * 1.15;
    this.bobNorm = (Math.sin(this.bobPhase) + 1) / 2;
    if (this.floatplane) {
      this.floatplane.position.y = SEA_Y + 0.35 + Math.sin(this.bobPhase) * 0.35;
      this.floatplane.rotation.z = Math.sin(this.bobPhase * 0.7) * 0.05;
      this.floatplane.rotation.x = Math.sin(this.bobPhase * 0.5) * 0.02;
    }
    this.lampMat.emissiveIntensity = 0.7 + this.bobNorm * 2.2;

    // Rental clock: hand the vehicle back when the 3 minutes run out.
    if (this.vehicle && g.time >= this.rentUntil) {
      if (this.fleet()?.active === this.vehicle) { if (!this.told) this.toast('RENTAL ENDED', 'Leave the mail boat when you are ready'); this.told = true; if (this.running) this.finish(false); }
      else { this.releaseVehicle(); if (this.running) this.finish(false); }
    }
    if (this.running && g.time >= this.runUntil) this.finish(false);
    if (this.running && g.dead) { this.cancel(''); return; }

    if (this.running) {
      const s = STOPS[this.stop];
      this.blip.x = s.x; this.blip.z = s.z; this.blip.color = '#ffd23e'; this.blip.size = 9;
      g.frameBlips.push(this.blip);
      const gy = this.groundY(s.x, s.z);
      this.pulseT += dt;
      const high = this.floatHigh();
      this.ring.set(s.x, gy + 0.15, s.z, 3 + Math.sin(this.pulseT * 4) * 0.4);
      this.ring.setColor(high ? 0x3cdc5a : 0xff7a3a); this.ring.setVisible(true);
      this.parcel.set(s.x, gy + 1.3 + Math.sin(this.bobPhase) * 0.5, s.z, 0.45);
      this.parcel.setColor(high ? 0x3cdc5a : 0xff7a3a); this.parcel.setVisible(true);
      if (g.player.vehicle || this.fleet()?.active) {
        (g as any).interact?.offer({
          id: 'seaplane-mail-drop', x: s.x, y: 1, z: s.z, r: DROP_R, priority: 4, vehicleOk: true,
          label: high ? `Drop mail at ${s.name} - HIGH FLOAT` : `Drop mail at ${s.name} - wait for high float`,
          act: () => this.dropMail(),
        });
      }
      if (this.running) {
        const left = Math.max(0, Math.ceil(this.runUntil - g.time));
        this.setHud(`MAIL RUN  ${this.stop + 1}/${STOPS.length}  ${s.name}  -  ${left} s  -  ${high ? 'HIGH FLOAT - DROP NOW' : 'WAIT FOR HIGH FLOAT'}`);
      }
    } else {
      this.parcel.setVisible(false);
      this.ring.set(199, DECK + 0.06, 642, 2.5); this.ring.setColor(0xffd23e); this.ring.setVisible(true);
      if (this.vehicle && g.time < this.rentUntil) {
        this.setHud(`Mail boat rented - ${Math.max(0, Math.ceil(this.rentUntil - g.time))} s left. Rent again at the post office for another run.`);
      } else this.setHud('');
    }

    if (!this.vehicle && !this.running && !g.dead && !g.player.vehicle && nearHut) {
      (g as any).interact?.offer({
        id: 'seaplane-mail-rent', x: KIOSK.x, y: 1.7, z: KIOSK.z, r: 3, priority: 3,
        label: `Rent mail boat - ${PAY.petty} dollars for ${RENT_SECONDS / 60} minutes`,
        act: () => this.rent(),
      });
    }
  }

  debug() {
    return {
      active: this.running || this.vehicle !== null,
      visible: this.group.visible,
      running: this.running,
      stop: this.stop,
      stops: STOPS.length,
      vehicle: !!this.vehicle,
      vehicleKind: 'boat',
      high: this.floatHigh(), bob: +this.bobNorm.toFixed(2),
      timeLeft: this.running ? Math.max(0, Math.ceil(this.runUntil - this.game.time)) : 0,
      rentLeft: this.vehicle ? Math.max(0, Math.ceil(this.rentUntil - this.game.time)) : 0,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.releaseVehicle();
    this.game.gfx.scene.remove(this.group);
    this.ring.remove(); this.parcel.remove();
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).seaplaneMail;
  }
}
