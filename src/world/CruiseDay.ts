/**
 * S330 - Cruise Arrival Day. Every 3rd in-game day, 09:00-13:00, a giant
 * original ocean liner berths at the cruise terminal (-654.6, -471): horn blast, gangways
 * lower, and 120 instanced tourists pour ashore in camera-toting groups,
 * looping quay -> terminal gate -> harbour streets and back. Press E at the welcome desk
 * (-622, -451) for a 5-minute guide shift: lead 6 photo spots in order, hold
 * E for 2 s at each, pay 200-450 dollars. Press E at the souvenir stall for
 * an 8 dollar trinket (+10 HP). At 13:00 the liner sails, confetti burst.
 * Liner one merged mesh, tourists one InstancedMesh, confetti one Points
 * pool: 3 draws, all gated to the event and to the player being < 600 m
 * from the berth. Procedural only.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { CRUISE_BERTH, castOff } from './FerryStops';

// She takes the berth of the ship at the cruise terminal (RoomCruiseTerminal.ts) for the day: 9 m of water, the quay and its gangway.
const SHIP = CRUISE_BERTH;
const DESK = { x: -622, z: -451 };
const DESK_BLIP = { x: DESK.x, z: DESK.z, color: '#ffd166', size: 6 };
const STALL = { x: -613, z: -451 };
const GANG_X = -638.5, GANG_Z = [-480, -496], GANG_TILT = 0.168; // 13 m ramps, foot on the quay, head at the hull
const OPEN_H = 9, CLOSE_H = 13, HOLD = 2, SHIFT_LEN = 300, SPOT_WAIT = 60;
const TOURISTS = 120;
const LOOP: { x: number; z: number }[] = [
  { x: -630, z: -459 }, { x: -598, z: -459 }, { x: -594, z: -446 }, { x: -503, z: -446 }, { x: -503, z: -421 }, { x: -481, z: -421 },
  { x: -421, z: -421 }, { x: -421, z: -481 }, { x: -481, z: -481 }, { x: -481, z: -421 }, { x: -503, z: -421 }, { x: -503, z: -446 }, { x: -594, z: -446 }, { x: -598, z: -459 },
];
const SPOTS: { x: number; z: number; name: string }[] = [
  { x: -638, z: -472, name: 'the quay rail' }, { x: -604, z: -457, name: 'the terminal sign' },
  { x: -506, z: -446, name: 'the terminal gate' }, { x: -481, z: -421, name: 'the ring road corner' },
  { x: -421, z: -421, name: 'the harbour street' }, { x: -421, z: -481, name: 'the north corner' },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number) { parts.push(tint(flat(g), hex)); }

function linerGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  part(p, new THREE.BoxGeometry(17, 5.5, 118).translate(0, 1.8, 0), 0x24304a); // hull
  part(p, new THREE.BoxGeometry(16.4, 1.6, 116).translate(0, 4.9, 0), 0x1a2338); // hull cap / waterline
  part(p, new THREE.CylinderGeometry(2.2, 4.6, 6, 10).rotateX(Math.PI / 2).translate(0, 2.2, -62), 0x24304a); // stern taper
  part(p, new THREE.CylinderGeometry(4.6, 2.2, 6, 10).rotateX(Math.PI / 2).translate(0, 2.2, 62), 0x24304a); // bow taper
  for (let d = 0; d < 4; d++) {
    const y = 6.2 + d * 2.6, w = 15.6 - d * 0.5;
    part(p, new THREE.BoxGeometry(w, 2.3, 108 - d * 4).translate(0, y, -d * 1.5), d === 0 ? 0xe8e2d4 : 0xd8d0bc); // decks
    part(p, new THREE.BoxGeometry(w + 0.6, 0.35, 110 - d * 4).translate(0, y + 1.3, -d * 1.5), 0x2f6fb8); // deck trim
  }
  part(p, new THREE.BoxGeometry(9, 2.8, 16).translate(0, 17.4, 30), 0xf2c14e); // bridge
  part(p, new THREE.BoxGeometry(9.6, 1.2, 17).translate(0, 19.2, 30), 0x24304a); // bridge top
  for (const dz of [-18, -34]) { // funnels
    part(p, new THREE.CylinderGeometry(1.6, 1.9, 6.5, 12).translate(-3.4, 17.8, dz), 0xc83a2e);
    part(p, new THREE.CylinderGeometry(1.7, 1.7, 1.1, 12).translate(-3.4, 21.2, dz), 0x24304a);
    part(p, new THREE.CylinderGeometry(1.6, 1.9, 6.5, 12).translate(3.4, 17.8, dz), 0xc83a2e);
    part(p, new THREE.CylinderGeometry(1.7, 1.7, 1.1, 12).translate(3.4, 21.2, dz), 0x24304a);
  }
  for (let i = 0; i < 8; i++) { // lifeboats both sides
    part(p, new THREE.BoxGeometry(1.6, 1.1, 4.2).translate(-8.6, 7.6, -38 + i * 10), 0xf2c14e);
    part(p, new THREE.BoxGeometry(1.6, 1.1, 4.2).translate(8.6, 7.6, -38 + i * 10), 0xf2c14e);
  }
  part(p, new THREE.SphereGeometry(0.9, 10, 8).translate(0, 13.2, 58), 0xffe9a0); // bow light
  return mergeGeometries(p, false)!.scale(1, 1, 0.8); // 104 m: fits between the cargo ship and the small boats at z -534
}

function touristGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  part(p, new THREE.CylinderGeometry(0.3, 0.4, 1.2, 8).translate(0, 0.7, 0), 0xffffff); // shirt (instance colour tints)
  part(p, new THREE.SphereGeometry(0.26, 8, 6).translate(0, 1.52, 0), 0xe8c39a); // head
  part(p, new THREE.BoxGeometry(0.4, 0.5, 0.14).translate(0.42, 0.75, 0), 0x3a3f4a); // camera bag
  part(p, new THREE.BoxGeometry(0.5, 0.14, 0.34).translate(-0.45, 0.7, 0), 0x8a5a2e); // shopping bag
  part(p, new THREE.BoxGeometry(0.55, 0.2, 0.4).translate(0, 0.1, 0), 0x4a4470); // feet
  return mergeGeometries(p, false)!;
}

interface Tourist { x: number; z: number; wp: number; pause: number; phase: number; speed: number; }

export class CruiseDay implements System {
  static anchor = { x: -622, z: -451, r: 300 };
  private group = new THREE.Group();
  private tourists!: THREE.InstancedMesh;
  private ship!: THREE.Mesh;
  private gangways!: THREE.Group;
  private confetti!: THREE.Points;
  private confettiPos!: Float32Array;
  private confettiVel!: Float32Array;
  private confettiLife!: Float32Array;
  private hint = document.createElement('div');
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();
  private crowd: Tourist[] = [];
  private active = false;
  private visible = false;
  private forced = false;
  private forcedLeft = 0;
  private day = 0;
  private lastHour = -1;
  private arrivalT = 0; // seconds since arrival (gangways lower)
  private sailing = false;
  private sailingT = 0;
  private pose = { x: SHIP.x, z: SHIP.z, yaw: Math.PI, v: 0 };
  /** true while the liner has the berth: the ship of the terminal stays away until nobody is near to see it come back */
  hasBerth = false;
  private guiding = false;
  private spotIdx = 0;
  private holdT = 0;
  private spotWait = 0;
  private shiftLeft = 0;
  private trinketCd = 0;
  private hintLast = '';

  constructor(private game: Game) {
    (game as any).cruiseDay = this;
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    for (let i = 0; i < TOURISTS; i++) {
      const s = LOOP[i % LOOP.length];
      this.crowd.push({ x: s.x + (Math.random() - 0.5) * 14, z: s.z + (Math.random() - 0.5) * 14, wp: (i % LOOP.length + 1) % LOOP.length, pause: Math.random() * 3, phase: Math.random() * 6.28, speed: 1.0 + Math.random() * 0.5 });
    }
    this.build();
  }

  debug() {
    return { active: this.active || this.guiding, visible: this.visible, tourists: this.active ? TOURISTS : 0, guiding: this.guiding, spot: this.guiding ? this.spotIdx : -1, day: this.day, hour: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  /** Cheat / on-air helper: bring the liner in now, whatever the clock says. */
  start() {
    if (this.active && !this.sailing) return;
    this.active = true; this.hasBerth = true; this.moor(); this.forced = true; this.forcedLeft = 240; this.sailing = false; this.arrivalT = 0;
    this.game.bus.emit('toast', { big: 'CRUISE ARRIVAL DAY', small: 'The liner is in! Tourists pouring ashore — guide shift at the welcome desk' });
    this.game.bus.emit('horn', { position: new THREE.Vector3(SHIP.x, 10, SHIP.z) });
    this.game.shake += 0.06;
  }

  private build() {
    this.group.name = 'cruise-day';
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);
    this.ship = new THREE.Mesh(linerGeometry(), mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.25 }));
    this.moor();
    this.ship.frustumCulled = false;
    this.group.add(this.ship);
    // Gangways: two ramps from pier to ship, lowered by rotating down in update.
    this.gangways = new THREE.Group();
    for (const z of GANG_Z) {
      const g = new THREE.Mesh(new THREE.BoxGeometry(13.4, 0.16, 1.8), mats.std({ color: 0x8a8f96, roughness: 0.6, metalness: 0.5 }));
      g.position.set(GANG_X, 4, z);
      g.frustumCulled = false;
      this.gangways.add(g);
    }
    this.group.add(this.gangways);
    // Desk + stall kit.
    const p: THREE.BufferGeometry[] = [];
    part(p, new THREE.BoxGeometry(4.5, 1.2, 1.8).translate(DESK.x, 0.6, DESK.z), 0xf2c14e);
    part(p, new THREE.BoxGeometry(4.5, 0.25, 2).translate(DESK.x, 1.35, DESK.z), 0xc83a2e);
    part(p, new THREE.BoxGeometry(3.4, 1.1, 1.6).translate(STALL.x, 0.55, STALL.z), 0x2e8a4e);
    part(p, new THREE.CylinderGeometry(0.14, 0.14, 3.2, 8).translate(STALL.x - 1.4, 1.6, STALL.z), 0x8a5a2e);
    part(p, new THREE.CylinderGeometry(0.14, 0.14, 3.2, 8).translate(STALL.x + 1.4, 1.6, STALL.z), 0x8a5a2e);
    part(p, new THREE.BoxGeometry(3.6, 0.18, 1.8).translate(STALL.x, 3.2, STALL.z), 0xc83a2e);
    part(p, new THREE.CylinderGeometry(0.35, 0.35, 0.7, 10).translate(STALL.x - 0.7, 1.5, STALL.z), 0xe8e2d4);
    part(p, new THREE.CylinderGeometry(0.35, 0.35, 0.7, 10).translate(STALL.x + 0.7, 1.5, STALL.z), 0x7ec8ff);
    const kit = new THREE.Mesh(mergeGeometries(p, false)!, mats.std({ vertexColors: true, roughness: 0.7 }));
    kit.frustumCulled = false;
    this.group.add(kit);
    // Tourists.
    this.tourists = new THREE.InstancedMesh(touristGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), TOURISTS);
    this.tourists.name = 'cruise-day-tourists'; this.tourists.frustumCulled = false;
    const palette = [0xe84a4a, 0x4a90e8, 0x9be85a, 0xffd166, 0xc9a6ff, 0xff9ec6, 0xffffff, 0x7ec8ff];
    for (let i = 0; i < TOURISTS; i++) this.tourists.setColorAt(i, this.col.set(palette[i % palette.length]));
    if (this.tourists.instanceColor) this.tourists.instanceColor.needsUpdate = true;
    this.group.add(this.tourists);
    // Confetti pool.
    const N = 300;
    this.confettiPos = new Float32Array(N * 3); this.confettiVel = new Float32Array(N * 3); this.confettiLife = new Float32Array(N);
    for (let i = 0; i < N; i++) { this.confettiLife[i] = -1; this.confettiPos[i * 3 + 1] = -20; }
    const cg = new THREE.BufferGeometry();
    cg.setAttribute('position', new THREE.BufferAttribute(this.confettiPos, 3));
    this.confetti = new THREE.Points(cg, new THREE.PointsMaterial({ color: 0xffe9a0, size: 0.4, transparent: true, opacity: 0.95, depthWrite: false }));
    this.confetti.name = 'cruise-day-confetti'; this.confetti.frustumCulled = false; this.confetti.renderOrder = 4;
    this.group.add(this.confetti);
  }

  /** At the berth, bow to the north. */
  get inPort() { return this.active; }
  private moor() { this.pose.x = SHIP.x; this.pose.z = SHIP.z; this.pose.yaw = Math.PI; this.pose.v = 0; this.ship.position.set(SHIP.x, -0.6, SHIP.z); this.ship.rotation.y = Math.PI; }

  private endEvent(sail: boolean) {
    this.active = false; this.forced = false; this.guiding = false;
    if (sail) { this.sailing = true; this.sailingT = 0; this.burstConfetti(); this.game.bus.emit('toast', { big: 'FAREWELL!', small: 'The liner sails for the next port' }); }
    this.setHint('');
  }

  private burstConfetti() {
    for (let i = 0; i < this.confettiLife.length; i++) {
      this.confettiLife[i] = 2.5 + Math.random() * 2;
      this.confettiPos[i * 3] = SHIP.x + (Math.random() - 0.5) * 30;
      this.confettiPos[i * 3 + 1] = 8 + Math.random() * 8;
      this.confettiPos[i * 3 + 2] = SHIP.z + (Math.random() - 0.5) * 60;
      this.confettiVel[i * 3] = (Math.random() - 0.5) * 4;
      this.confettiVel[i * 3 + 1] = 1 + Math.random() * 2;
      this.confettiVel[i * 3 + 2] = (Math.random() - 0.5) * 4;
    }
  }

  private setHint(text: string) {
    if (text === this.hintLast) return;
    this.hintLast = text; this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0';
  }

  private endShift(ok: boolean) {
    this.guiding = false; this.holdT = 0; this.spotWait = 0;
    if (ok) {
      const pay = 200 + Math.round(this.shiftLeft * 0.6);
      this.game.bus.emit('cash', { amount: pay, reason: 'cruise guide shift' });
      this.game.bus.emit('toast', { big: 'GUIDE SHIFT DONE!', small: `All 6 photo spots — +${pay} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'SHIFT RESET', small: 'A group waited too long — start the shift again' });
    }
    this.spotIdx = 0;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player, t = g.time;
    const hour = g.gfx.timeOfDay;
    if (this.lastHour >= 0 && hour < this.lastHour - 1) this.day++; // dawn rollover
    this.lastHour = hour;
    if (this.trinketCd > 0) this.trinketCd -= dt;
    // Event window: every 3rd in-game day, 09:00-13:00, or a forced start.
    if (!this.active && !this.sailing && this.day % 3 === 0 && hour >= OPEN_H && hour < CLOSE_H) this.start();
    if (this.active && this.forced) { this.forcedLeft -= dt; if (this.forcedLeft <= 0) this.endEvent(true); }
    else if (this.active && hour >= CLOSE_H) this.endEvent(true);
    if (this.sailing) {
      this.sailingT += dt;
      castOff(this.pose, this.sailingT, dt); // sideways off the quay, then ahead and round to the open sea
      this.ship.position.set(this.pose.x, -0.6, this.pose.z); this.ship.rotation.y = this.pose.yaw;
      if (this.sailingT > 170) { this.sailing = false; this.moor(); }
    }
    const off = Math.hypot(p.position.x - SHIP.x, p.position.z - SHIP.z), nearPier = off < 600;
    if (this.hasBerth && !this.active && !this.sailing && off > 300) this.hasBerth = false;
    this.visible = (this.active || this.sailing) && nearPier;
    this.group.visible = this.visible;
    if (!this.visible) { this.setHint(''); return; }
    if (this.active) this.arrivalT += dt;
    // Gangways ease down over the first 20 s of arrival.
    const lower = Math.min(1, this.arrivalT / 20);
    this.gangways.children.forEach((c) => { c.rotation.z = -GANG_TILT - 0.4 * (1 - lower); c.position.y = 4 - lower * 2.9; });
    // Tourists walk the loop, pausing at each stop.
    let anyConfetti = false;
    for (let i = 0; i < this.crowd.length; i++) {
      const c = this.crowd[i];
      if (c.pause > 0) { c.pause -= dt; }
      else {
        const wp = LOOP[c.wp], dx = wp.x - c.x, dz = wp.z - c.z, d = Math.hypot(dx, dz);
        if (d < 1.2) { c.pause = 2 + (i % 5); c.wp = (c.wp + 1) % LOOP.length; }
        else { c.x += (dx / d) * c.speed * dt; c.z += (dz / d) * c.speed * dt; }
      }
      const bob = c.pause > 0 ? 0 : Math.abs(Math.sin(t * 6 + c.phase)) * 0.05;
      const wp = LOOP[c.wp];
      this.dummy.position.set(c.x, this.groundY(c.x, c.z) + bob, c.z);
      this.dummy.rotation.set(0, Math.atan2(wp.x - c.x, wp.z - c.z), Math.sin(t * 2 + c.phase) * 0.04);
      this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix(); this.tourists.setMatrixAt(i, this.dummy.matrix);
    }
    this.tourists.instanceMatrix.needsUpdate = true;
    // Confetti physics.
    for (let i = 0; i < this.confettiLife.length; i++) {
      if (this.confettiLife[i] < 0) continue;
      anyConfetti = true; this.confettiLife[i] -= dt;
      if (this.confettiLife[i] <= 0) { this.confettiLife[i] = -1; this.confettiPos[i * 3 + 1] = -20; continue; }
      this.confettiVel[i * 3 + 1] -= 2.2 * dt;
      this.confettiPos[i * 3] += this.confettiVel[i * 3] * dt;
      this.confettiPos[i * 3 + 1] += this.confettiVel[i * 3 + 1] * dt;
      this.confettiPos[i * 3 + 2] += this.confettiVel[i * 3 + 2] * dt;
    }
    if (anyConfetti) this.confetti.geometry.attributes.position.needsUpdate = true;
    if (!this.active) { this.setHint(''); return; }
    // --- Interactions ---
    if (this.guiding) {
      this.shiftLeft -= dt;
      this.spotWait += dt;
      if (this.shiftLeft <= 0) { this.endShift(false); return; }
      if (this.spotWait > SPOT_WAIT) { this.endShift(false); return; }
      const spot = SPOTS[this.spotIdx];
      g.frameBlips.push({ x: spot.x, z: spot.z, color: '#ffd166', size: 6 });
      const near = !p.vehicle && Math.hypot(p.position.x - spot.x, p.position.z - spot.z) < 4.5;
      if (near && g.input.down('KeyE')) {
        this.holdT += dt;
        if (this.holdT >= HOLD) {
          this.spotIdx++; this.holdT = 0; this.spotWait = 0;
          if (this.spotIdx >= SPOTS.length) { this.endShift(true); return; }
          g.bus.emit('toast', { big: `PHOTO SPOT ${this.spotIdx}!`, small: `Next: ${SPOTS[this.spotIdx].name}` });
        }
      } else this.holdT = 0;
      this.setHint(`GUIDE SHIFT — ${SPOTS[this.spotIdx].name} (${this.spotIdx + 1}/6) · HOLD E ${this.holdT.toFixed(1)}/${HOLD} · ${Math.ceil(this.spotWait)}/${SPOT_WAIT}s wait · ${Math.ceil(this.shiftLeft)}s left`);
      return;
    }
    g.frameBlips.push(DESK_BLIP);
    const nearDesk = !p.vehicle && Math.hypot(p.position.x - DESK.x, p.position.z - DESK.z) < 4.5;
    const nearStall = !p.vehicle && Math.hypot(p.position.x - STALL.x, p.position.z - STALL.z) < 4;
    if (g.input.pressed('KeyE') && nearDesk) {
      this.guiding = true; this.spotIdx = 0; this.holdT = 0; this.spotWait = 0; this.shiftLeft = SHIFT_LEN;
      g.bus.emit('toast', { big: 'GUIDE SHIFT!', small: 'Lead 6 photo spots in order — hold E at each, do not keep a group waiting' });
      return;
    }
    if (g.input.pressed('KeyE') && nearStall && this.trinketCd <= 0) {
      this.trinketCd = 30;
      g.bus.emit('cash', { amount: -8, reason: 'souvenir trinket' });
      p.health = Math.min(100, p.health + 10);
      g.bus.emit('toast', { big: 'TRINKET!', small: '-8 dollars, +10 HP — a little piece of the liner' });
      return;
    }
    this.setHint(nearDesk ? 'E — Guide shift (6 photo spots, 5 min)' : nearStall ? (this.trinketCd > 0 ? `Souvenir stall ready in ${Math.ceil(this.trinketCd)} s` : 'E — Souvenir trinket (8 dollars, +10 HP)') : '');
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.18;
  }
}
