import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 184, CZ = 700;
const NEAR = 400;
const HUNT_TIME = 240;
const SPOT_COUNT = 4;
const WINCH_HOLD = 1.5;
const BELL_SPEED = 6;
const ARRIVE_DIST = 6;
const SURGE_CHANCE = 0.3;
const SURGE_DIST = 10;
const OPEN_H = 9, CLOSE_H = 17;

function tint(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(color);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class DivingBellHunt implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private bellGroup = new THREE.Group();
  private lampMat = mats.unique({ color: 0xffe9a0, emissive: 0xffcc44, emissiveIntensity: 1.4 });
  private spots: { x: number; z: number; done: boolean; surged: boolean; surgeRolled: boolean }[] = [];
  private spotOrbs: InstHandle[] = [];
  private bellRing!: InstHandle;
  private targetRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private hunting = false;
  private timeLeft = 0;
  private spotIdx = 0;
  private bellX = CX;
  private bellZ = CZ;
  private bellY = 0;
  private waterY = 0;
  private acc = 1;
  private diveShopLinked = false;

  constructor(private game: Game) {
    (game as any).divingBellHunt = this;
    this.group.name = 'diving-bell-hunt';
    this.game.gfx.scene.add(this.group);
    this.bellGroup.name = 'diving-bell-moving';
    this.group.add(this.bellGroup);
    this.buildStatic();
    this.buildBell();
    this.bellRing = inst.add('ring', { x: CX, y: 0.3, z: CZ, scale: 3.4, color: 0xffd23f, owner: this.group });
    this.targetRing = inst.add('ring', { x: CX, y: 0.3, z: CZ, scale: 2.2, color: 0x3cdc5a, owner: this.group, visible: false });
    for (let i = 0; i < SPOT_COUNT; i++) {
      this.spotOrbs.push(inst.add('orb', { x: CX, y: 1.2, z: CZ, scale: 0.45, color: 0xffd23f, owner: this.group, visible: false }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffe9a0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private waterLevel(): number {
    try {
      const y = this.game.city.waterLevel(CX, CZ);
      if (y !== null && Number.isFinite(y)) return y;
    } catch { /* no water table */ }
    return 0;
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, color: number) => {
      g.translate(x, y, z);
      parts.push(tint(g, color));
    };
    // Surface raft at the anchor: deck, mast, crane arm, cable.
    add(new THREE.BoxGeometry(9, 0.5, 7), CX, 0.45, CZ, 0x7d5432);
    add(new THREE.BoxGeometry(9.4, 0.3, 7.4), CX, 0.2, CZ, 0x5a3d26);
    add(new THREE.CylinderGeometry(0.22, 0.28, 7, 8), CX - 3.4, 4, CZ - 2.2, 0x8a8f96);
    add(new THREE.BoxGeometry(6.5, 0.28, 0.28), CX - 1.2, 7.2, CZ - 2.2, 0xb0b6bd);
    add(new THREE.CylinderGeometry(0.07, 0.07, 6.2, 6), CX + 1.9, 3.8, CZ - 2.2, 0x333333);
    add(new THREE.CylinderGeometry(0.5, 0.65, 1.1, 10), CX - 3.4, 7.7, CZ - 2.2, 0xff6a4a);
    add(new THREE.BoxGeometry(1.4, 0.7, 1.4), CX + 3.2, 0.9, CZ + 2.2, 0x0f8a8a);
    add(new THREE.BoxGeometry(1.6, 0.25, 1.6), CX + 3.2, 1.35, CZ + 2.2, 0xd8dde2);
    add(new THREE.CylinderGeometry(0.55, 0.55, 0.8, 10), CX - 3.2, 0.9, CZ + 2.4, 0x35c1c9);
    add(new THREE.CylinderGeometry(0.55, 0.55, 0.8, 10), CX + 3.4, 0.9, CZ - 2.4, 0xffd23f);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.25 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildBell() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, color: number) => {
      g.translate(x, y, z);
      parts.push(tint(g, color));
    };
    add(new THREE.CylinderGeometry(2.3, 2.5, 2.6, 14), 0, 0, 0, 0x2a6f8a);
    add(new THREE.SphereGeometry(2.3, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), 0, 1.3, 0, 0x35c1c9);
    add(new THREE.CylinderGeometry(2.65, 2.65, 0.4, 14), 0, -1.4, 0, 0xffd23f);
    add(new THREE.CylinderGeometry(0.35, 0.35, 1.2, 8), 0, 2.7, 0, 0x8a8f96);
    add(new THREE.SphereGeometry(0.45, 10, 8), 0, 3.4, 0, 0xff6a4a);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      add(new THREE.CylinderGeometry(0.42, 0.42, 0.18, 10), Math.cos(a) * 2.35, 0.4, Math.sin(a) * 2.35, 0x9ae8ff);
    }
    add(new THREE.BoxGeometry(1.1, 0.5, 0.7), 0, -1.85, 0, 0x7d5432);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.55 }));
    mesh.castShadow = false;
    this.bellGroup.add(mesh);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.32, 10, 8), this.lampMat);
    lamp.position.set(0, 1.0, 0);
    this.bellGroup.add(lamp);
    this.bellGroup.position.set(CX, this.bellY, CZ);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private open() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private startHunt() {
    if (this.hunting) return;
    const shop = this.game.feature<{ debug(): { rental?: boolean } | undefined }>('RoomDiveShop');
    this.diveShopLinked = !!shop;
    this.spots = [];
    for (let i = 0; i < SPOT_COUNT; i++) {
      const a = (i / SPOT_COUNT) * Math.PI * 2 + 0.5 + Math.random() * 0.5;
      const r = 16 + i * 9 + Math.random() * 8;
      this.spots.push({ x: CX + Math.cos(a) * r, z: CZ + Math.sin(a) * r, done: false, surged: false, surgeRolled: false });
    }
    this.spotIdx = 0;
    this.timeLeft = HUNT_TIME;
    this.hunting = true;
    this.bellX = CX; this.bellZ = CZ;
    for (let i = 0; i < SPOT_COUNT; i++) {
      const o = this.spotOrbs[i];
      if (o) { o.set(this.spots[i].x, this.waterY + 1.2, this.spots[i].z, 0.45); o.setVisible(true); }
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'diving-bell-hunt', text: 'Winch up 4 treasures before the tide takes the bell' });
    this.game.bus.emit('toast', { big: 'DIVING BELL DOWN!', small: `4 treasures - ${HUNT_TIME} s - follow the green ring` });
    this.game.bus.emit('mission', { kind: 'objective', id: 'diving-bell-hunt', text: 'Reach the green ring, then hold to winch' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private winch() {
    if (!this.hunting || this.spotIdx >= this.spots.length) return;
    const spot = this.spots[this.spotIdx];
    if (!spot || spot.done) return;
    if (Math.hypot(this.bellX - spot.x, this.bellZ - spot.z) > ARRIVE_DIST + 1) return;
    spot.done = true;
    const hot = (this.game.wanted?.level ?? 0) > 0;
    const pay = hot ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'diving bell treasure' });
    this.game.bus.emit('toast', { big: 'TREASURE WINCHED UP!', small: `+${pay} dollars${hot ? ' (wanted bonus +25%)' : ''} - ${this.spotIdx + 1}/4` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6 });
    const orb = this.spotOrbs[this.spotIdx];
    if (orb) orb.setVisible(false);
    this.spotIdx++;
    if (this.spotIdx >= this.spots.length) this.finishHunt(true);
  }

  private finishHunt(ok: boolean) {
    if (!this.hunting) return;
    this.hunting = false;
    for (const o of this.spotOrbs) o.setVisible(false);
    this.targetRing.setVisible(false);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'diving-bell-hunt' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'diving bell hunt complete' });
      this.game.bus.emit('toast', { big: 'WRECK CLEARED!', small: `Full payout +${PAY.big} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'THE TIDE WINS', small: 'Bell hauled back - treasures kept are yours' });
    }
    this.setHud('');
  }

  busy() { return this.hunting; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar || this.hunting;
    this.bellRing.setVisible(this.group.visible);
    if (camFar && !this.hunting) { this.setHud(''); return; }
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      this.waterY = this.waterLevel();
      this.diveShopLinked = !!this.game.feature('RoomDiveShop');
    }
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= OPEN_H && hour < CLOSE_H;
    const p = this.game.player.position;
    const atBell = Math.hypot(p.x - CX, p.z - CZ) < 7;

    // Idle bell bobbing on the tide at the anchor.
    this.bellY = this.waterY - 0.6 + Math.sin(this.game.time * 0.8) * 0.18;
    this.lampMat.emissiveIntensity = 1.1 + Math.sin(this.game.time * 3) * 0.5;

    if (!this.hunting) {
      this.bellX += (CX - this.bellX) * Math.min(1, dt * 0.6);
      this.bellZ += (CZ - this.bellZ) * Math.min(1, dt * 0.6);
      this.bellGroup.position.set(this.bellX, this.bellY, this.bellZ);
      this.bellRing.set(this.bellX, this.waterY + 0.3, this.bellZ, 3.4 + Math.sin(this.game.time * 2) * 0.25);
      if (!this.game.dead && !this.game.player.vehicle && atBell) {
        if (open) {
          (this.game as any).interact?.offer({
            id: 'diving-bell-lower', x: CX, y: this.waterY + 1, z: CZ, r: 7, priority: 4,
            label: `Lower the diving bell - 4 treasures, ${PAY.big} dollars finish`,
            act: () => this.startHunt(),
          });
        } else {
          (this.game as any).interact?.offer({
            id: 'diving-bell-closed', x: CX, y: this.waterY + 1, z: CZ, r: 7, priority: 1,
            label: `Bell returns 09:00-17:00 (now ${Math.floor(hour)}:00)`,
            act: () => this.game.bus.emit('toast', { big: 'BELL AT REST', small: 'Crew works the wreck 09:00-17:00' }),
          });
        }
      }
      this.setHud(open ? '' : 'DIVING BELL - 09:00-17:00');
      return;
    }

    // Hunting: bell steams to the current spot, tide surges may shove it off.
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.finishHunt(false); return; }
    const spot = this.spots[this.spotIdx];
    if (!spot) { this.finishHunt(true); return; }
    const dx = spot.x - this.bellX, dz = spot.z - this.bellZ;
    const dist = Math.hypot(dx, dz);
    if (dist > ARRIVE_DIST) {
      const step = Math.min(dist - ARRIVE_DIST, BELL_SPEED * dt);
      this.bellX += (dx / dist) * step;
      this.bellZ += (dz / dist) * step;
    } else if (!spot.surgeRolled) {
      spot.surgeRolled = true;
      if (Math.random() < SURGE_CHANCE) {
        spot.surged = true;
        const a = Math.random() * Math.PI * 2;
        this.bellX += Math.cos(a) * SURGE_DIST;
        this.bellZ += Math.sin(a) * SURGE_DIST;
        this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.game.bus.emit('toast', { big: 'TIDE SURGE!', small: 'Bell drifted 10 m - 10 s lost, back to the spot' });
        this.game.bus.emit('mission', { kind: 'objective', id: 'diving-bell-hunt', text: 'Tide surge! Wait for the bell to return' });
      }
    }
    this.bellGroup.position.set(this.bellX, this.bellY, this.bellZ);
    this.bellRing.set(this.bellX, this.waterY + 0.3, this.bellZ, 3.4);
    this.targetRing.set(spot.x, this.waterY + 0.3, spot.z, 2.2 + Math.sin(this.game.time * 4) * 0.3);
    this.targetRing.setVisible(true);
    this.blip.x = spot.x; this.blip.z = spot.z;
    this.game.frameBlips.push(this.blip);
    const bellReady = dist <= ARRIVE_DIST;
    const atSpot = Math.hypot(p.x - spot.x, p.z - spot.z) < 6;
    if (!this.game.dead && !this.game.player.vehicle && bellReady && atSpot) {
      (this.game as any).interact?.offer({
        id: 'diving-bell-winch', x: spot.x, y: this.waterY + 1, z: spot.z, r: 6, priority: 5, hold: WINCH_HOLD,
        label: `Hold to winch treasure ${this.spotIdx + 1}/4 - ${PAY.petty} dollars`,
        act: () => this.winch(),
      });
    }
    const hot = (this.game.wanted?.level ?? 0) > 0;
    this.setHud(`BELL ${this.spotIdx + 1}/4 - ${Math.ceil(this.timeLeft)} s - ${bellReady ? (atSpot ? 'HOLD TO WINCH' : 'Bell ready - move to the ring') : 'Bell steaming'}${hot ? ' - WANTED BONUS +25%' : ''}`);
  }

  debug() {
    return {
      active: this.hunting, visible: this.group.visible, hunting: this.hunting,
      spot: this.spotIdx, timeLeft: Math.round(this.timeLeft),
      spots: this.spots.map((s) => ({ x: Math.round(s.x), z: Math.round(s.z), done: s.done })),
      bell: { x: Math.round(this.bellX), z: Math.round(this.bellZ) },
      open: this.open(), diveShop: this.diveShopLinked,
    };
  }

  dispose() {
    this.disposed = true;
    this.hunting = false;
    this.group.visible = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.lampMat.dispose();
    this.bellRing.remove();
    this.targetRing.remove();
    for (const o of this.spotOrbs) o.remove();
    this.hud?.remove();
    delete (this.game as any).divingBellHunt;
  }
}
