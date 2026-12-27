import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 93, CZ = 62;
const NEAR = 300;
const OPEN_H = 10, CLOSE_H = 18;
const SESSION = 300;
const CAR_MARGIN = 2.6;

export class ShadowGarage implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private shadedAcc = 0;
  private shadedMinutes = 0;
  private wasShaded = false;
  private acc = 0;
  private prevHour = -1;
  private shX = CX;
  private shZ = CZ;
  private shW = 16;
  private shD = 12;
  private shadow: THREE.Mesh;
  private shadowMat: THREE.MeshBasicMaterial;
  private ring: InstHandle;
  private parked: Vehicle | null = null;
  private fallbackCar: THREE.Group | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#7fd8ff', size: 10 };

  constructor(private game: Game) {
    (game as any).shadowGarage = this;
    this.group.name = 'shadow-garage';
    game.gfx.scene.add(this.group);
    this.shadowMat = mats.uniqueBasic({ color: 0x0a0e1a, transparent: true, opacity: 0.55, depthWrite: false });
    this.shadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), this.shadowMat);
    this.shadow.position.y = 0.07; this.shadow.renderOrder = 2; this.shadow.userData.noBatch = true;
    this.group.add(this.shadow);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0x7fd8ff, owner: this.group });
    this.buildDressing();
    this.spawnShowCar();
    this.updateShadow(true);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aee6ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop('Busted flat on your back'); });
  }

  private buildDressing() {
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ + 1, rotY: -Math.PI / 2, text: 'SHADOW', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX, z: CZ - 9 });
    props.add(this.group, 'lamp', { x: CX, z: CZ + 9 });
    props.add(this.group, 'crates', { x: CX + 0.6, z: CZ - 7.5, rotY: 0.3 });
    props.add(this.group, 'crates', { x: CX + 0.6, z: CZ + 7.5, rotY: -0.25 });
    props.add(this.group, 'barrels', { x: CX - 1.2, z: CZ - 5.4, rotY: 0.15 });
    props.add(this.group, 'bench', { x: CX, z: CZ + 4.6, rotY: Math.PI / 2 });
    this.buildSundial();
  }

  private buildSundial() {
    // The game was about the shadow of a tower at (71, 54); there was no
    // collider and the shadow is a painted plane driven by the hour, so the
    // tower is gone. A 3 m sundial on the pavement casts the same idea.
    const stone = mats.std({ color: 0x8a8f96, roughness: 0.9 });
    const brass = mats.std({ color: 0xb8924e, roughness: 0.35, metalness: 0.8 });
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, rx = 0, ry = 0) => {
      const m = new THREE.Mesh(this.geo(geo), mat);
      m.position.set(x, y, z); m.rotation.set(rx, ry, 0);
      m.castShadow = false; m.receiveShadow = true; m.userData.noBatch = true;
      this.group.add(m);
      return m;
    };
    add(new THREE.CylinderGeometry(2.3, 2.5, 0.35, 20), stone, CX, 0.18, CZ);
    add(new THREE.CylinderGeometry(0.55, 0.75, 0.5, 12), stone, CX, 0.6, CZ);
    // Gnomon: a tall brass plate leaning off a stone plinth, tip at 3 m.
    const gnomon = add(new THREE.BoxGeometry(0.18, 2.4, 0.7), brass, CX, 1.9, CZ - 0.15);
    gnomon.rotation.x = -0.32;
    add(new THREE.SphereGeometry(0.16, 10, 8), brass, CX, 3.0, CZ - 0.55);
    // Compass ring with hour ticks on the paving.
    const ringGeo = new THREE.TorusGeometry(1.7, 0.05, 6, 28);
    ringGeo.rotateX(Math.PI / 2);
    add(ringGeo, brass, CX, 0.38, CZ);
    const ticks: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const t = new THREE.BoxGeometry(0.1, 0.08, i % 3 === 0 ? 0.5 : 0.3);
      t.translate(Math.sin(a) * 1.7, 0.4, Math.cos(a) * 1.7);
      ticks.push(t.toNonIndexed());
    }
    const tgeo = mergeGeometries(ticks, false);
    ticks.forEach((g) => g.dispose());
    if (tgeo) add(tgeo, brass, CX, 0, CZ);
  }

  private geo(g: THREE.BufferGeometry): THREE.BufferGeometry { this.myGeos.push(g); return g; }

  private spawnShowCar() {
    if (typeof (this.game as any).spawnVehicle === 'function') {
      try {
        const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CX, 0.9, CZ + 3), Math.PI / 2, 0x2f6fd8);
        v.input.handbrake = true;
        this.parked = v;
        return;
      } catch { /* fall through to procedural car */ }
    }
    const parts: THREE.BufferGeometry[] = [];
    const low = new THREE.BoxGeometry(4.4, 0.7, 1.9); low.translate(0, 0.55, 0); parts.push(low.toNonIndexed());
    const cab = new THREE.BoxGeometry(2.2, 0.65, 1.7); cab.translate(-0.2, 1.2, 0); parts.push(cab.toNonIndexed());
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    const g = new THREE.Group();
    const mesh = new THREE.Mesh(this.geo(merged), mats.std({ color: 0x2f6fd8, roughness: 0.35, metalness: 0.6 }));
    mesh.castShadow = false; mesh.position.set(CX, 0, CZ + 3); mesh.rotation.y = Math.PI / 2;
    g.add(mesh); this.group.add(g); this.fallbackCar = g;
  }

  private shadowFromHour(hour: number) {
    const t = Math.max(0, Math.min(1, (hour - OPEN_H) / (CLOSE_H - OPEN_H)));
    this.shX = 78 + t * 32;
    this.shZ = CZ + 2 - t * 4;
    this.shW = 19 - t * 9;
    this.shD = 14 - t * 5;
  }

  private updateShadow(force = false) {
    const hour = this.game.gfx?.timeOfDay ?? 14;
    if (!force && Math.abs(hour - this.prevHour) < 0.001) return;
    this.prevHour = hour;
    this.shadowFromHour(hour);
    this.shadow.position.x = this.shX; this.shadow.position.z = this.shZ;
    this.shadow.scale.set(this.shW, this.shD, 1);
    const closed = hour < OPEN_H || hour >= CLOSE_H;
    this.shadow.visible = !closed;
    this.shadowMat.opacity = closed ? 0 : 0.55;
    this.ring.set(this.shX, 0.06, this.shZ, Math.max(2, this.shW * 0.32));
    this.ring.setVisible(!closed);
  }

  private isShaded(): boolean {
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) return false;
    const p = v.position;
    return Math.abs(p.x - this.shX) + CAR_MARGIN < this.shW * 0.5
      && Math.abs(p.z - this.shZ) + CAR_MARGIN < this.shD * 0.5
      && Math.abs(v.speedKmh) < 5;
  }

  private inHours(): boolean {
    const h = this.game.gfx?.timeOfDay ?? 14;
    return h >= OPEN_H && h < CLOSE_H;
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true; this.timeLeft = SESSION; this.shadedAcc = 0; this.shadedMinutes = 0; this.wasShaded = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'shadow-garage', text: 'Park in the sundial shadow - 4 shaded minutes, no blip' });
    this.game.hud.toast('SHADOW GARAGE', 'Park fully inside the moving sundial shadow and hold still');
  }

  stop(why = 'Park called off') {
    if (!this.active) return;
    this.active = false; this.wasShaded = false;
    this.game.bus.emit('mission', { kind: 'fail', id: 'shadow-garage' });
    this.game.hud.toast('SHADOW PARK OVER', why);
    this.setHud('');
  }

  private bankMinute() {
    this.shadedMinutes++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'shadow garage minute' });
    this.game.hud.toast(`SHADED ${this.shadedMinutes}/4`, `+${PAY.job} dollars - invisible to the heat`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(this.shX, 1, this.shZ) });
    if (this.shadedMinutes >= 4) {
      this.active = false; this.wasShaded = false;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'shadow garage gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'shadow-garage' });
      this.game.hud.toast('GIG BANKED', `+${PAY.gig} dollars - four shaded minutes, never blipped`);
      this.setHud('');
    }
  }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.acc += d;
    if (this.acc >= 1) { this.acc = 0; this.updateShadow(); }

    if (!this.active) {
      const p = this.game.player.position;
      const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144;
      const driving = !!this.game.player.vehicle && !this.game.dead;
      if (near && driving && this.inHours()) {
        (this.game as any).interact?.offer({
          id: 'shadow-garage-start', x: CX, y: 1, z: CZ, r: 12, priority: 4, vehicleOk: true,
          label: `Park in the shadow - ${PAY.job} dollars a minute, ${PAY.gig} for four`,
          act: () => this.start(),
        });
        this.setHud('SHADOW GARAGE - park fully inside the sundial shadow, hold still');
      } else {
        this.setHud(near ? (this.inHours() ? 'SHADOW GARAGE - drive here and park in the shadow' : 'SHADOW GARAGE - open 10:00 to 18:00') : '');
      }
      return;
    }

    const shaded = this.isShaded();
    if (shaded && !this.wasShaded) this.game.hud.toast('IN THE SHADOW', 'Hold still - a shaded park is never blipped');
    if (!shaded && this.wasShaded) {
      this.shadedAcc = 0;
      try { this.game.wanted?.addHeat(10); } catch { /* wanted optional */ }
      this.game.hud.toast('OUT OF THE SHADOW', '+10 heat - the shadow moved, chase the light');
    }
    this.wasShaded = shaded;
    if (shaded) {
      this.shadedAcc += d;
      if (this.shadedAcc >= 60) { this.shadedAcc = 0; this.bankMinute(); if (!this.active) return; }
    }
    if (!shaded) {
      this.blip.x = this.shX; this.blip.z = this.shZ;
      this.game.frameBlips.push(this.blip);
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop('Out of time - the sun kept climbing'); return; }
    if (!this.game.player.vehicle || this.game.dead) { this.stop('No car, no shadow'); return; }
    this.setHud(`SHADOW GARAGE ${this.shadedMinutes}/4 shaded - ${Math.ceil(this.shadedAcc)}s in shadow - ${Math.ceil(this.timeLeft)}s left - ${shaded ? 'HIDDEN' : 'EXPOSED'}`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, busy: this.active,
      shaded: this.active && this.wasShaded, shadedMinutes: this.shadedMinutes,
      timeLeft: Math.max(0, Math.round(this.timeLeft)), open: this.inHours(),
      shadow: { x: Math.round(this.shX), z: Math.round(this.shZ), w: Math.round(this.shW), d: Math.round(this.shD) },
      hour: Math.round((this.game.gfx?.timeOfDay ?? 14) * 10) / 10,
    };
  }

  dispose() {
    this.disposed = true; this.active = false;
    if (this.parked && !this.parked.destroyed && this.game.player.vehicle !== this.parked) {
      try { this.game.removeVehicle(this.parked); } catch { /* already gone */ }
    }
    this.parked = null;
    this.ring?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.shadowMat.dispose();
    delete (this.game as any).shadowGarage;
  }
}
