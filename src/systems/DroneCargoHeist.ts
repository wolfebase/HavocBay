import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

// Depot on the pavement corner 14 m west of avenue x=82 and 13 m north of
// street z=164: the whole 9x7 m depot fits on the pavement, clear of lanes.
// At rest only a DRONE sign + one ring show, on the pavement east of x=82.
const CX = 68, CZ = 151;
const SIGN_X = 94, SIGN_Z = 151;
const NEAR = 300;
const OPEN_H = 11, CLOSE_H = 19;
const RUN_S = 240, HOLD_S = 1, SWAP_R = 6;
const BAT_WARN = 120, BAT_DEAD = 180; // elapsed seconds
const POINTS: { x: number; y: number; z: number; name: string }[] = [
  { x: CX - 38, y: 16, z: CZ - 28, name: 'North Pad' },
  { x: CX + 40, y: 20, z: CZ - 20, name: 'East Tower' },
  { x: CX - 15, y: 14, z: CZ + 42, name: 'South Dock' },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) {
  g.translate(x, y, z); return tint(flat(g), hex);
}

export class DroneCargoHeist implements System {
  static anchor = { x: SIGN_X, z: SIGN_Z, r: 60 };
  private group = new THREE.Group();
  private dynGroup = new THREE.Group(); // depot + drones: run only
  private disposed = false;
  private geos: THREE.BufferGeometry[] = [];
  private ring: InstHandle;
  private targetRing: InstHandle;
  private targetBeam: InstHandle;
  private droneGeo!: THREE.BufferGeometry;
  private rotorGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.04, 12);
  private cargoGeo = new THREE.BoxGeometry(0.6, 0.45, 0.6);
  private playerDrone = new THREE.Group();
  private rivalDrone = new THREE.Group();
  private playerCargo = new THREE.Mesh(this.cargoGeo, mats.std({ color: 0xffd23f, roughness: 0.6 }));
  private rivalCargo = new THREE.Mesh(this.cargoGeo, mats.std({ color: 0xff4444, roughness: 0.6 }));
  private rotors: THREE.Mesh[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff9f1a', size: 9 };
  private active = false;
  private timeLeft = RUN_S;
  private idx = 0;
  private swapped = 0;
  private lost = 0;
  private warned = false;
  private mission = false;
  private pd = new THREE.Vector3(CX, 18, CZ);
  private pyaw = 0;
  private rd = new THREE.Vector3(CX + 8, 18, CZ + 8);
  private ryaw = 0;
  private rp = 0; // rival waypoint stage: 0 go to point, 1 orbit, then next
  private deliverySeen = false;

  constructor(private game: Game) {
    (game as any).droneCargoHeist = this;
    this.group.name = 'drone-cargo-heist';
    this.dynGroup.name = 'drone-cargo-heist-dyn';
    this.dynGroup.visible = false;
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.dynGroup);
    props.add(this.group, 'neon', { x: SIGN_X, y: 2.2, z: SIGN_Z, rotY: -Math.PI / 2, text: 'DRONE', color: 0xff9f1a });
    this.buildDepot();
    this.buildDrones();
    this.ring = inst.add('ring', { x: SIGN_X, y: 0.06, z: SIGN_Z, scale: 3, color: 0xff9f1a, owner: this.group });
    this.targetRing = inst.add('ring', { x: POINTS[0].x, y: 0.06, z: POINTS[0].z, scale: 4.5, color: 0xffd23f, owner: this.group });
    this.targetBeam = inst.add('beam', { x: POINTS[0].x, y: 0, z: POINTS[0].z, sy: 22, color: 0xffd23f, owner: this.group });
    this.targetRing.setVisible(false); this.targetBeam.setVisible(false);
    this.playerDrone.visible = false; this.rivalDrone.visible = false;
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
      this.game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You got downed'); });
  }

  private buildDepot() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, c: number) =>
      parts.push(part(new THREE.BoxGeometry(w, h, d), x, y, z, c));
    box(9, 0.3, 7, CX, 0.15, CZ, 0x4a4f57);
    box(9, 0.2, 7, CX, 0.4, CZ, 0x26c6d9);
    box(5.5, 2.8, 0.25, CX, 1.4, CZ - 2.6, 0x2b3038);
    box(5.5, 2.8, 0.25, CX, 1.4, CZ + 2.6, 0x2b3038);
    box(0.25, 2.8, 5.2, CX - 2.6, 1.4, CZ, 0x2b3038);
    box(0.25, 2.8, 5.2, CX + 2.6, 1.4, CZ, 0x2b3038);
    box(3, 1.1, 0.15, CX, 1.5, CZ + 2.72, 0xffe9a0);
    box(5, 0.7, 0.15, CX, 3.1, CZ - 2.72, 0xff9f1a);
    for (let i = 0; i < 3; i++) parts.push(part(new THREE.CylinderGeometry(0.18, 0.22, 3.2, 8), CX - 3 + i * 3, 1.6, CZ - 1.2, 0x8a8f96));
    parts.push(part(new THREE.BoxGeometry(1.6, 0.3, 1.2), CX - 1.5, 0.6, CZ + 1, 0xffd23f));
    parts.push(part(new THREE.BoxGeometry(1.6, 0.3, 1.2), CX + 1.5, 0.6, CZ + 1, 0xff4444));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.15 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.dynGroup.add(mesh);
    props.add(this.dynGroup, 'neon', { x: CX, y: 3.1, z: CZ + 2.9, text: 'DRONE DEPOT', color: 0xff9f1a });
    props.add(this.dynGroup, 'lamp', { x: CX - 5.5, z: CZ - 3.5, color: 0xffd23f });
    props.add(this.dynGroup, 'bench', { x: CX - 5.5, z: CZ + 3.5, rotY: Math.PI / 2, color: 0x26c6d9 });
  }

  private buildDrones() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(1, 0.28, 1), 0, 0, 0, 0xf2f0e8));
    parts.push(part(new THREE.BoxGeometry(0.34, 0.34, 0.34), 0, 0.22, 0, 0x26c6d9));
    for (const [ax, az] of [[-0.6, -0.6], [0.6, -0.6], [-0.6, 0.6], [0.6, 0.6]] as const) {
      parts.push(part(new THREE.CylinderGeometry(0.04, 0.04, 0.95, 6), ax, 0.1, az, 0x3a3a3a));
      parts.push(part(new THREE.CylinderGeometry(0.4, 0.4, 0.04, 12), ax, 0.3, az, 0x22262c));
    }
    parts.push(part(new THREE.BoxGeometry(0.08, 0.4, 0.08), -0.36, -0.32, 0, 0x22262c));
    parts.push(part(new THREE.BoxGeometry(0.08, 0.4, 0.08), 0.36, -0.32, 0, 0x22262c));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.droneGeo = geo; this.geos.push(geo);
    const mat = mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 });
    for (const [grp, cargo, color] of [[this.playerDrone, this.playerCargo, 0xff9f1a], [this.rivalDrone, this.rivalCargo, 0xff4444]] as const) {
      const body = new THREE.Mesh(this.droneGeo, mat);
      body.castShadow = false;
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(1.02, 0.1, 1.02), mats.basic({ color }));
      stripe.position.y = -0.12;
      cargo.position.y = -0.68; cargo.castShadow = false;
      grp.add(body, stripe, cargo);
      for (const [ax, az] of [[-0.6, -0.6], [0.6, -0.6], [-0.6, 0.6], [0.6, 0.6]] as const) {
        const r = new THREE.Mesh(this.rotorGeo, mats.basic({ color: 0xffffff, transparent: true, opacity: 0.35 }));
        r.position.set(ax, 0.32, az); r.castShadow = false;
        grp.add(r); this.rotors.push(r);
      }
      this.dynGroup.add(grp);
    }
  }

  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private nearDepot(m = 5) { const p = this.game.player.position; return Math.hypot(p.x - SIGN_X, p.z - SIGN_Z) < m; }

  private start() {
    if (this.active || !this.isOpen() || this.game.dead || this.game.player.vehicle) return;
    const dd = this.game.feature<{ debug?: () => { open?: boolean; drones?: number } }>('DroneDelivery');
    if (dd?.debug && !this.deliverySeen) { this.deliverySeen = true; try { dd.debug(); } catch { /* optional */ } }
    this.active = true; this.timeLeft = RUN_S; this.idx = 0; this.swapped = 0; this.lost = 0; this.warned = false; this.mission = true;
    this.pd.set(CX, 18, CZ); this.pyaw = Math.atan2(POINTS[0].x - CX, POINTS[0].z - CZ);
    this.rd.set(CX + 9, 18, CZ + 9); this.ryaw = this.pyaw; this.rp = 0;
    this.dynGroup.visible = true;
    this.playerDrone.visible = true; this.rivalDrone.visible = true;
    this.game.player.frozen = true;
    try { this.game.wanted?.addHeat(80); } catch { /* optional */ }
    this.game.bus.emit('crime', { kind: 'drone-heist', heat: 40, position: this.game.player.position.clone() });
    this.game.bus.emit('mission', { kind: 'start', id: 'drone-cargo-heist', text: 'Hijack the delivery drone' });
    this.game.hud.toast('DRONE HIJACKED!', 'A/D steer, W/S altitude - swap cargo at 3 drop points');
  }

  private end(ok: boolean, reason: string) {
    if (!this.active) { this.setHud(''); return; }
    this.active = false; this.mission = false;
    this.dynGroup.visible = false;
    this.playerDrone.visible = false; this.rivalDrone.visible = false;
    this.targetRing.setVisible(false); this.targetBeam.setVisible(false);
    this.game.player.frozen = false;
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'drone cargo heist' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'drone-cargo-heist' });
      this.game.hud.toast('HEIST BANKED!', `${reason} +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'drone-cargo-heist' });
      this.game.hud.toast('HEIST FAILED', reason);
    }
  }

  private swap() {
    if (!this.active || this.idx >= POINTS.length) return;
    this.swapped++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'drone cargo swap' });
    this.game.hud.toast(`CARGO SWAPPED ${this.swapped}/3`, `+${PAY.petty} dollars - next drop blipped`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.pd.x, this.pd.y, this.pd.z) });
    this.idx++;
    if (this.idx >= POINTS.length) this.end(true, 'All 3 cargo swapped');
  }

  private losePoint() {
    this.lost++; this.timeLeft = Math.max(1, this.timeLeft - 10);
    this.game.hud.toast('RIVAL GOT THE POINT!', '-10 seconds - next drop blipped');
    this.game.shake = Math.max(this.game.shake, 0.15);
    this.idx++;
    if (this.idx >= POINTS.length) this.end(false, 'Rival took the last point');
  }

  private steerDrone(pos: THREE.Vector3, yaw: number, dt: number, speed: number, target: { x: number; y: number; z: number }): number {
    const dx = target.x - pos.x, dy = target.y - pos.y, dz = target.z - pos.z;
    const d = Math.hypot(dx, dy, dz);
    const want = Math.atan2(dx, dz);
    let dyaw = Math.atan2(Math.sin(want - yaw), Math.cos(want - yaw));
    yaw += Math.max(-2.2 * dt, Math.min(2.2 * dt, dyaw));
    const step = Math.min(d, speed * dt);
    pos.x += Math.sin(yaw) * step * 0.85; pos.z += Math.cos(yaw) * step * 0.85;
    pos.y += THREE.MathUtils.clamp(dy, -speed * 0.7 * dt, speed * 0.7 * dt);
    return yaw;
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !far;
    if (far && !this.active) { this.setHud(''); return; }
    const open = this.isOpen();

    if (!this.active) {
      this.targetRing.setVisible(false); this.targetBeam.setVisible(false);
      if (!open && this.nearDepot(10)) this.setHud(`DRONE DEPOT CLOSED ${OPEN_H}:00-${CLOSE_H}:00`);
      else if (open && this.nearDepot(5) && !this.game.player.vehicle && !this.game.dead) this.setHud('HIJACK THE DELIVERY DRONE - 4 minutes, 3 drops');
      else this.setHud('');
      if (open && !this.game.player.vehicle && !this.game.dead && this.nearDepot(5)) {
        (this.game as any).interact?.offer({
          id: 'drone-cargo-heist-start', x: SIGN_X, y: 1, z: SIGN_Z, r: 5, priority: 5,
          label: `Hijack delivery drone - ${PAY.gig} dollars`, act: () => this.start(),
        });
      } else if (!open && this.nearDepot(5) && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'drone-cargo-heist-closed', x: SIGN_X, y: 1, z: SIGN_Z, r: 5, priority: 2,
          label: `Drone depot closed ${OPEN_H}:00-${CLOSE_H}:00`, act: () => this.game.hud.toast('DRONE DEPOT CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`),
        });
      }
      if (open && this.nearDepot(60) && !this.nearDepot(10)) { this.blip.x = SIGN_X; this.blip.z = SIGN_Z; this.blip.color = '#ff9f1a'; this.game.frameBlips.push(this.blip); }
      return;
    }

    // active hijack
    if (!open) { this.end(false, 'Depot network closed'); return; }
    this.timeLeft -= dt;
    const elapsed = RUN_S - this.timeLeft;
    if (this.timeLeft <= 0) { this.end(false, 'Out of time'); return; }
    if (elapsed >= BAT_WARN && !this.warned) {
      this.warned = true;
      this.game.hud.toast('BATTERY LOW', 'Forced landing in 60 seconds - finish the drops!');
    }
    if (elapsed >= BAT_DEAD) { this.end(false, 'Battery dead - forced landing'); return; }

    const inp = this.game.input;
    if (inp.down('KeyA')) this.pyaw += 1.8 * dt;
    if (inp.down('KeyD')) this.pyaw -= 1.8 * dt;
    if (inp.down('KeyW')) this.pd.y += 13 * dt;
    if (inp.down('KeyS')) this.pd.y -= 13 * dt;
    this.pd.y = THREE.MathUtils.clamp(this.pd.y, 6, 40);
    const boost = inp.down('ShiftLeft') || inp.down('ShiftRight') ? 1.35 : 1;
    this.pd.x += Math.sin(this.pyaw) * 19 * boost * dt;
    this.pd.z += Math.cos(this.pyaw) * 19 * boost * dt;
    this.pd.x = THREE.MathUtils.clamp(this.pd.x, -280, 380);
    this.pd.z = THREE.MathUtils.clamp(this.pd.z, -280, 380);

    const target = POINTS[this.idx];
    if (target) {
      // rival races the same point, slightly slower, waypoint-steered
      this.ryaw = this.steerDrone(this.rd, this.ryaw, dt, 13.5, target);
      const rd = Math.hypot(this.rd.x - target.x, this.rd.y - target.y, this.rd.z - target.z);
      const pd = Math.hypot(this.pd.x - target.x, this.pd.y - target.y, this.pd.z - target.z);
      if (rd < 3.2 && pd >= 3.2) { this.losePoint(); if (!this.active) return; }
      this.targetRing.set(target.x, 0.06, target.z, 4.5 + Math.sin(this.game.time * 4) * 0.3);
      this.targetRing.setVisible(true); this.targetBeam.setTRS(target.x, 0, target.z, 1, 22, 1); this.targetBeam.setVisible(true);
      this.blip.x = target.x; this.blip.z = target.z; this.blip.color = '#ffd23f'; this.game.frameBlips.push(this.blip);
      if (pd < SWAP_R) {
        const p = this.game.player.position;
        (this.game as any).interact?.offer({
          id: 'drone-cargo-heist-swap', x: p.x, y: 1, z: p.z, r: 4, priority: 9, hold: HOLD_S,
          label: `Swap cargo at ${target.name} - +${PAY.petty} dollars`, act: () => this.swap(),
        });
      }
    }

    this.playerDrone.position.copy(this.pd); this.playerDrone.rotation.y = this.pyaw;
    this.rivalDrone.position.copy(this.rd); this.rivalDrone.rotation.y = this.ryaw;
    this.playerDrone.visible = true; this.rivalDrone.visible = true;
    const spin = this.game.time * 28;
    for (let i = 0; i < this.rotors.length; i++) this.rotors[i].rotation.y = spin + i * 1.3;
    const mm = Math.max(0, Math.ceil(this.timeLeft / 60)), ss = String(Math.ceil(this.timeLeft % 60)).padStart(2, '0');
    const pct = Math.round(100 * (RUN_S - elapsed) / RUN_S);
    this.setHud(`CARGO ${this.swapped}/3 LOST ${this.lost}  ·  ${mm}:${ss}  ·  BATTERY ${pct}%${this.warned ? ' LOW' : ''}  ·  A/D steer, W/S altitude, hold prompt to swap`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      open: this.isOpen(), idx: this.idx, swapped: this.swapped, lost: this.lost,
      timeLeft: +this.timeLeft.toFixed(1),
      drone: [Math.round(this.pd.x), Math.round(this.pd.y), Math.round(this.pd.z)],
    };
  }

  dispose() {
    this.disposed = true;
    if (this.active) { this.active = false; this.game.player.frozen = false; }
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    this.rotorGeo.dispose(); this.cargoGeo.dispose();
    this.ring.remove(); this.targetRing.remove(); this.targetBeam.remove();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).droneCargoHeist;
  }
}
