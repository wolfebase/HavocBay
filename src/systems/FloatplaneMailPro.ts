/**
 * S861 - Floatplane Mail Pro: mail, mist, and a wet landing.
 * At the seaplane dock (357, 98, 16 m off street z=82, 08:00-17:00) start a 4-minute
 * mail run in a real Pelican (Planes.debugPlace, `?.`) - 5 blipped docks
 * in order. Hold 1 s at a dock to land and drop mail for PAY.petty each,
 * finishing all 5 pays PAY.job. A mist bank (35% per dock) hides the ring
 * and the dock: hold to fly by instruments inside a 25 s window or lose
 * that dock. A priority bag (20%) pays double. Extends FloatplaneMail /
 * SeaplaneMail only by consulting their debug() state with `?.`.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { SEA_Y } from '../entities/Boat';

const BASE = { x: 357, z: 98 };
const RUN_S = 240, DOCK_COUNT = 5, DROP_R = 20, LAND_ALT = 8, MIST_WINDOW = 25;
const OPEN_H = 8, CLOSE_H = 17, CAM_NEAR = 320;
const PLANE_KINDS = ['seaplane', 'plane', 'floatplane', 'flying-boat', 'seaplane-mail'];
const NAMES = ['North Buoy', 'East Breakwater', 'South Jetty', 'West Landing', 'Harbour Light'];

interface Dock { x: number; z: number; name: string; mist: boolean; priority: boolean; }

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry); g.translate(x, y, z); parts.push(tint(flat(g), hex));
}
function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  part(parts, new THREE.BoxGeometry(w, h, d), hex, x, y, z, ry);
}

export class FloatplaneMailPro implements System {
  static anchor = { x: BASE.x, z: BASE.z, r: 120 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private mistDisc: THREE.Mesh;
  private mistMat: THREE.MeshBasicMaterial;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: BASE.x, z: BASE.z, color: '#ffd23e', size: 9 };
  private docks: Dock[] = [];
  private idx = 0; private delivered = 0;
  private running = false; private runUntil = 0; private mistUntil = 0;
  private plane: any = null; private vehicle: Vehicle | null = null;
  private pulseT = 0; private disposed = false; private active = false;

  constructor(private game: Game) {
    (game as any).floatplaneMailPro = this;
    this.group.name = 'floatplane-mail-pro';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: BASE.x, y: 0.15, z: BASE.z, scale: 3, color: 0xffd23e, owner: this.group });
    this.mistMat = mats.uniqueBasic({ color: 0xdfe8ee, transparent: true, opacity: 0.45 }) as THREE.MeshBasicMaterial;
    this.mistDisc = new THREE.Mesh(new THREE.CircleGeometry(15, 20), this.mistMat);
    this.mistDisc.rotation.x = -Math.PI / 2; this.mistDisc.visible = false; this.mistDisc.castShadow = false;
    this.group.add(this.mistDisc);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9b8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.cancel('Run aborted'); });
  }

  busy(): boolean { return this.running; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // Landing platform, posts, mail hut and beacon on the dock.
    box(parts, 9, 0.4, 9, BASE.x, 0.6, BASE.z, 0x7a5c38);
    for (const [dx, dz] of [[-4, -4], [4, -4], [-4, 4], [4, 4]] as const)
      part(parts, new THREE.CylinderGeometry(0.16, 0.16, 1.6, 8), 0x5a4630, BASE.x + dx, 0.2, BASE.z + dz);
    box(parts, 4.4, 2.4, 3.2, BASE.x - 8, 1.4, BASE.z - 6, 0xd8cfb8);
    box(parts, 4.9, 0.22, 3.7, BASE.x - 8, 2.75, BASE.z - 6, 0xb85a2e);
    box(parts, 4.4, 0.7, 0.14, BASE.x - 8, 2.05, BASE.z - 4.35, 0xffd23e);
    box(parts, 3.2, 0.5, 1, BASE.x + 6, 0.35, BASE.z + 4, 0x8a6a44);
    for (let i = 0; i < 3; i++) box(parts, 0.9, 0.7, 0.9, BASE.x + 4.6 + i * 1.05, 0.45, BASE.z + 4, i % 2 ? 0xc9a24a : 0x9a7a4e);
    part(parts, new THREE.CylinderGeometry(0.09, 0.11, 4.2, 8), 0x8a8f99, BASE.x + 5, 2.4, BASE.z - 5);
    box(parts, 0.55, 0.45, 0.55, BASE.x + 5, 4.65, BASE.z - 5, 0xffd23e);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.15 }));
    mesh.name = 'floatplane-mail-pro-dock'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private toast(big: string, small: string) { this.game.bus.emit('toast', { big, small }); }
  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 0;
  }
  private surfY(x: number, z: number): number {
    try { const w = this.game.city.waterLevel(x, z); if (w !== null && Number.isFinite(w)) return w; } catch { /* fallback */ }
    return this.groundY(x, z);
  }
  private planesApi(): any { return (this.game as any).planes ?? this.game.feature('Planes'); }
  private otherBusy(): string | null {
    try {
      const fp: any = this.game.feature('FloatplaneMail');
      if (fp?.debug?.().chartering) return 'The charter Pelican is already flying';
      const sm: any = this.game.feature('SeaplaneMail');
      if (sm?.debug?.().running) return 'A seaplane mail run is already under way';
    } catch { /* other features are optional */ }
    return null;
  }

  private makeDocks(): Dock[] {
    const out: Dock[] = [];
    const radii = [210, 195, 230, 180, 205];
    for (let i = 0; i < DOCK_COUNT; i++) {
      const a = -0.4 + (i * Math.PI * 2) / DOCK_COUNT;
      const ix = BASE.x + Math.cos(a) * radii[i], iz = BASE.z + Math.sin(a) * radii[i];
      let x = ix, z = iz;
      outer: for (let ring = 0; ring <= 12; ring++) {
        for (let k = 0; k < 8; k++) {
          const t = a + (k / 8) * Math.PI * 2;
          const cx = ix + Math.cos(t) * ring * 8, cz = iz + Math.sin(t) * ring * 8;
          let clash = false;
          for (const d of out) if (Math.hypot(d.x - cx, d.z - cz) < 50) clash = true;
          if (!clash && this.game.city.isWater(cx, cz)) { x = cx; z = cz; break outer; }
        }
      }
      out.push({ x, z, name: NAMES[i], mist: Math.random() < 0.35, priority: Math.random() < 0.2 });
    }
    return out;
  }

  private startRun() {
    const g = this.game;
    if (this.running || g.dead) return;
    const busy = this.otherBusy();
    if (busy) { this.toast('MAIL DOCK BUSY', busy); return; }
    const docks = this.makeDocks();
    const first = docks[0];
    const heading = Math.atan2(first.x - BASE.x, first.z - BASE.z);
    this.plane = null; this.vehicle = null;
    const api: any = this.planesApi();
    if (api && typeof api.debugPlace === 'function') {
      try { this.plane = api.debugPlace('pelican', BASE.x, SEA_Y + 1.2, BASE.z, heading, 30) ?? null; } catch { this.plane = null; }
    }
    if (!this.plane) {
      let kind = 'van';
      for (const k of PLANE_KINDS) if (k in VEHICLE_SPECS) { kind = k; break; }
      if (!('van' in VEHICLE_SPECS) && !PLANE_KINDS.some((k) => k in VEHICLE_SPECS)) kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
      try {
        this.vehicle = g.spawnVehicle(kind, new THREE.Vector3(BASE.x, this.groundY(BASE.x, BASE.z) + 0.9, BASE.z), heading, 0xffd23e);
        this.vehicle.input.handbrake = true;
      } catch { this.vehicle = null; }
      if (!this.vehicle) { this.toast('NO FLOATPLANE AVAILABLE', 'Try again in a moment'); return; }
      this.toast('FLOATPLANE MAIL RUN', this.plane ? 'In the Pelican - follow the blip' : 'Mail craft ready - follow the blip');
    }
    this.docks = docks; this.idx = 0; this.delivered = 0;
    this.running = true; this.runUntil = g.time + RUN_S;
    this.armMist();
    g.bus.emit('mission', { kind: 'start', id: 'floatplane-mail-pro', text: `Deliver mail to ${first.name}` });
    this.toast('FLOATPLANE MAIL RUN!', `First dock: ${first.name} - ${DOCK_COUNT} docks in ${RUN_S / 60} minutes`);
    try { (g as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(BASE.x, 1, BASE.z) }); } catch { /* no audio */ }
  }

  private armMist() {
    const d = this.docks[this.idx];
    this.mistUntil = d?.mist ? this.game.time + MIST_WINDOW : 0;
  }

  private advance() {
    this.idx++; this.armMist();
    if (this.idx >= this.docks.length) this.finish(this.delivered === DOCK_COUNT);
  }

  private deliverDock() {
    if (!this.running) return;
    const d = this.docks[this.idx]; if (!d) return;
    const pay = d.priority ? PAY.petty * 2 : PAY.petty;
    this.delivered++;
    this.game.bus.emit('cash', { amount: pay, reason: 'floatplane mail drop' });
    this.game.bus.emit('mission', { kind: 'objective', id: 'floatplane-mail-pro', text: `Mail dropped at ${d.name} - ${this.delivered}/${DOCK_COUNT}` });
    this.toast('MAIL DROPPED', `${d.name} - +${pay} dollars${d.priority ? ' (priority bag, double pay)' : ''}${d.mist ? ' - by instruments' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(d.x, 1, d.z) }); } catch { /* no audio */ }
    this.game.shake = Math.max(this.game.shake, 0.006);
    this.advance();
  }

  private loseDock() {
    if (!this.running) return;
    const d = this.docks[this.idx]; if (!d) return;
    this.game.bus.emit('mission', { kind: 'objective', id: 'floatplane-mail-pro', text: `Mist swallowed ${d.name} - dock lost` });
    this.toast('MIST - DOCK LOST', `${d.name} - fly by instruments within ${MIST_WINDOW} s next time`);
    this.advance();
  }

  private finish(ok: boolean) {
    if (!this.running) return;
    this.running = false; this.mistUntil = 0;
    this.mistDisc.visible = false; this.ring.setVisible(false); this.setHud('');
    if (this.vehicle && !this.vehicle.destroyed && this.game.player.vehicle !== this.vehicle) this.game.removeVehicle(this.vehicle);
    this.vehicle = null;
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'floatplane-mail-pro' });
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'floatplane mail run' });
      this.toast('MAIL RUN COMPLETE!', `All ${DOCK_COUNT} docks - +${PAY.job} dollars`);
      try { (this.game as any).missions?.bark('wren', 'Wet landings, dry mail. The bay post office pays well tonight.'); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'floatplane-mail-pro' });
      this.toast('MAIL RUN FAILED', `${this.delivered} of ${DOCK_COUNT} docks - no job payout`);
    }
  }

  private cancel(reason: string) {
    if (!this.running) return;
    this.running = false; this.mistUntil = 0;
    this.mistDisc.visible = false; this.ring.setVisible(false); this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'floatplane-mail-pro' });
    this.toast('MAIL RUN CANCELLED', reason);
  }

  private lowAtDock(d: Dock): boolean {
    const p = this.game.player.position;
    if (this.plane && this.plane.position) return this.plane.grounded === true || p.y - this.surfY(d.x, d.z) <= LAND_ALT;
    return true; // ground craft / on foot: proximity is enough
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const g = this.game, p = g.player.position, cam = g.gfx.camera.position;
    this.active = this.running || this.inHours();
    const camNear = (cam.x - BASE.x) ** 2 + (cam.z - BASE.z) ** 2 < CAM_NEAR * CAM_NEAR;
    this.group.visible = camNear || this.running;
    if (!camNear && !this.running) { this.setHud(''); this.ring.setVisible(false); return; }

    if (this.running) {
      if (g.time >= this.runUntil) { this.finish(false); return; }
      if (g.dead) { this.cancel(''); return; }
      if (this.plane && this.planesApi()?.flying !== this.plane) { this.finish(false); this.toast('PLANE LEFT', 'Get back in the Pelican to keep the run'); return; }
      const d = this.docks[this.idx];
      if (!d) { this.finish(this.delivered === DOCK_COUNT); return; }
      if (d.mist && this.mistUntil > 0 && g.time >= this.mistUntil) { this.loseDock(); return; }
      this.pulseT += dt;
      this.blip.x = d.x; this.blip.z = d.z; this.blip.color = d.mist ? '#eaf4ff' : '#ffd23e'; this.blip.size = 9;
      g.frameBlips.push(this.blip);
      this.mistDisc.visible = d.mist;
      if (d.mist) {
        this.mistDisc.position.set(d.x, this.surfY(d.x, d.z) + 0.4, d.z);
        this.mistMat.opacity = 0.38 + 0.12 * Math.sin(this.pulseT * 2.2);
        this.ring.setVisible(false);
      } else {
        this.mistMat.opacity = 0.45;
        this.ring.set(d.x, this.surfY(d.x, d.z) + 0.15, d.z, 3.2 + Math.sin(this.pulseT * 4) * 0.4);
        this.ring.setColor(d.priority ? 0xff7de0 : 0xffd23e); this.ring.setVisible(true);
      }
      const near = (p.x - d.x) ** 2 + (p.z - d.z) ** 2 < DROP_R * DROP_R;
      const low = near && this.lowAtDock(d);
      if (near) {
        (g as any).interact?.offer({
          id: 'floatplane-mail-pro-drop', x: d.x, y: 1, z: d.z, r: DROP_R, priority: 6, vehicleOk: true, hold: 1,
          label: low
            ? (d.mist
              ? `Fly by instruments - ${d.name} hidden in mist - hold to work`
              : `Land & drop mail - ${d.name}${d.priority ? ' (priority - double pay)' : ''} - hold to work`)
            : `Descend low over ${d.name} to land`,
          act: () => { if (this.lowAtDock(d)) this.deliverDock(); },
        });
      }
      const left = Math.max(0, Math.ceil(this.runUntil - g.time));
      const tags = [d.mist ? `MIST - ${Math.max(0, Math.ceil(this.mistUntil - g.time))} s to fly by instruments` : '', d.priority ? 'PRIORITY bag' : '', low ? '' : 'descend low'].filter(Boolean).join(' - ');
      this.setHud(`FLOATPLANE MAIL  ${this.idx + 1}/${DOCK_COUNT}  ${d.name}  -  ${left} s left${tags ? '  -  ' + tags : ''}`);
      return;
    }

    // Idle at the dock.
    this.mistDisc.visible = false;
    const nearBase = (p.x - BASE.x) ** 2 + (p.z - BASE.z) ** 2 < 36;
    this.ring.set(BASE.x, 0.15, BASE.z, 3); this.ring.setColor(0xffd23e);
    this.ring.setVisible(this.inHours() && !g.dead);
    if (!this.inHours()) {
      if (nearBase) this.setHud(`Floatplane mail dock - opens 08:00-17:00`);
      else this.setHud('');
      return;
    }
    this.setHud('');
    if (nearBase && !g.dead) {
      (g as any).interact?.offer({
        id: 'floatplane-mail-pro-start', x: BASE.x, y: 1, z: BASE.z, r: 6, priority: 5, vehicleOk: true,
        label: `Start floatplane mail run - ${DOCK_COUNT} docks in ${RUN_S / 60} minutes - ${PAY.petty} each, +${PAY.job} complete`,
        act: () => this.startRun(),
      });
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, running: this.running,
      dock: this.idx, docks: this.docks.length, delivered: this.delivered,
      timeLeft: this.running ? Math.max(0, Math.ceil(this.runUntil - this.game.time)) : 0,
      mist: this.docks[this.idx]?.mist ?? false,
      priority: this.docks[this.idx]?.priority ?? false,
      plane: !!this.plane, vehicle: !!this.vehicle,
    };
  }

  dispose() {
    this.disposed = true; this.running = false;
    if (this.vehicle && !this.vehicle.destroyed && this.game.player.vehicle !== this.vehicle) this.game.removeVehicle(this.vehicle);
    this.vehicle = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ring.remove();
    this.mistMat.dispose();
    this.hud?.remove();
    delete (this.game as any).floatplaneMailPro;
  }
}
