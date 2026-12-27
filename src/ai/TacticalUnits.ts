import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { City } from '../world/City';
import { Driver } from './Driver';
import type { Vehicle } from '../entities/Vehicle';
import { POLICE_V2 } from './FireDirector';
import { inView, roadWarning } from './PoliceTactics';

interface Van { car: Vehicle; driver: Driver; deployed: boolean; spikeCd: number; }
interface Strip { mesh: THREE.Mesh; x: number; z: number; yaw: number; age: number; hit: boolean; }

const _v = new THREE.Vector3();
const _w = new THREE.Vector3();

function ridgebackTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas'); c.width = 256; c.height = 64;
  const g = c.getContext('2d')!;
  g.fillStyle = '#e8ebee'; g.fillRect(0, 0, 256, 64);
  g.fillStyle = '#15181c'; g.font = 'bold 34px Arial'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('RIDGEBACK', 128, 34);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

function buildHeliMesh(): THREE.Group {
  const grp = new THREE.Group();
  const dark = mats.std({ color: 0x1a1e24, roughness: 0.55, metalness: 0.5 });
  const accent = mats.std({ color: 0x2e6fd8, emissive: 0x2e6fd8, emissiveIntensity: 0.8, roughness: 0.4 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(2.6, 2.2, 6.4), dark); body.position.y = 1.2;
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.4, 2.4), accent); cabin.position.set(0, 1.1, 2.6);
  const tail = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 5.5), dark); tail.position.set(0, 1.5, -5.4);
  const fin = new THREE.Mesh(new THREE.BoxGeometry(0.2, 1.6, 1.2), dark); fin.position.set(0, 2.2, -7.8);
  const mast = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.6, 0.3), dark); mast.position.set(0, 2.6, 0);
  const rotor = new THREE.Mesh(new THREE.CylinderGeometry(5.4, 5.4, 0.08, 20), dark);
  rotor.position.set(0, 3.05, 0); rotor.name = 'rotor';
  const tailRotor = new THREE.Mesh(new THREE.CylinderGeometry(1.0, 1.0, 0.06, 12), dark);
  tailRotor.rotation.z = Math.PI / 2; tailRotor.position.set(0.55, 1.9, -7.8); tailRotor.name = 'tailRotor';
  const beam = new THREE.Mesh(new THREE.ConeGeometry(2.2, 55, 12, 1, true),
    mats.basic({ color: 0xbfd6ff, transparent: true, opacity: 0.12, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
  beam.position.set(0, -26, 2.2); beam.rotation.x = Math.PI;
  for (const m of [body, cabin, tail, fin, mast, rotor, tailRotor, beam]) { m.castShadow = false; m.matrixAutoUpdate = false; grp.add(m); }
  rotor.matrixAutoUpdate = true;
  grp.visible = false;
  return grp;
}

/** ★★★★ Ridgeback armoured vans + spike strips; ★★★★★ Halberd heli engine-disable pulse. Nothing spawns below 4 stars. */
export class TacticalUnits implements System {
  private vans: Van[] = [];
  private strips: Strip[] = [];
  private vanCd = 0;
  private heliCd = 60;
  private heli: THREE.Group | null = null;
  private heliState: 'idle' | 'approach' | 'hover' | 'leave' = 'idle';
  private heliT = 0;
  private heliFrom = new THREE.Vector3();
  private heliHover = new THREE.Vector3();
  private ring: THREE.Mesh | null = null;
  private ringT = 1;
  private disables = 0;
  private level = 0;
  private tex: THREE.CanvasTexture | null = null;
  private decalMat: THREE.MeshStandardMaterial | null = null;

  constructor(private game: Game) {
    (game as any).tactical = this;
    game.bus.on('wantedChanged', (e) => {
      this.level = e.level;
      if (e.level < 4) this.releaseVans();
      if (e.level < 5 && this.heliState !== 'idle') this.heliState = 'leave';
    });
  }

  private ensureDecal(): THREE.MeshStandardMaterial {
    if (!this.decalMat) {
      this.tex = ridgebackTexture();
      this.decalMat = mats.std({ map: this.tex, roughness: 0.6 });
    }
    return this.decalMat;
  }

  private spawnVan() {
    const g = this.game, pp = g.player.position, P = City.PITCH, E = City.EXTENT;
    for (let tries = 0; tries < 10; tries++) {
      const horiz = Math.random() < 0.5;
      const line = City.snapRoad((horiz ? pp.z : pp.x) + (Math.random() - 0.5) * 200);
      // behind the player: pick the side opposite the player's facing when on foot / driving
      const f = g.player.vehicle?.forward() ?? _w.set(Math.sin(g.camYaw), 0, Math.cos(g.camYaw));
      const away = horiz ? -Math.sign(f.x || (Math.random() - 0.5)) : -Math.sign(f.z || (Math.random() - 0.5));
      const along = THREE.MathUtils.clamp((horiz ? pp.x : pp.z) + away * (130 + Math.random() * 60), -E + 20, E - 20);
      const frac = ((along / P) % 1 + 1) % 1;
      if (frac < 0.18 || frac > 0.82) continue;
      const dir = (horiz ? pp.x : pp.z) > along ? 1 : -1;
      const pos = horiz ? new THREE.Vector3(along, 0.9, line + dir * 2.2) : new THREE.Vector3(line - dir * 2.2, 0.9, along);
      if (g.city.isWater(pos.x, pos.z)) continue;
      if (g.vehicles.some((v) => v.position.distanceTo(pos) < 14)) continue;
      if (POLICE_V2 && inView(g, pos.x, pos.y, pos.z)) continue;
      const yaw = horiz ? (dir > 0 ? Math.PI / 2 : -Math.PI / 2) : dir > 0 ? 0 : Math.PI;
      const car = g.spawnVehicle('van', pos, yaw, 0x1d232b);
      car.driver = 'ai'; car.siren = true; car.health = 250; // 2.5x standard
      const mat = this.ensureDecal();
      for (const s of [1, -1]) {
        const d = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 0.8), mat);
        d.position.set(s * (car.spec.hx + 0.03), 1.15, 0);
        d.rotation.y = s > 0 ? Math.PI / 2 : -Math.PI / 2;
        d.castShadow = false; d.matrixAutoUpdate = false;
        car.mesh.add(d);
      }
      const driver = g.traffic.adopt(car, 1);
      driver.civilian = false; driver.obeySignals = false; driver.cruise = 27;
      driver.goal = _v.set(pp.x, 0, pp.z).clone();
      this.vans.push({ car, driver, deployed: false, spikeCd: 0 });
      g.bus.emit('toast', { big: 'RIDGEBACK INBOUND', small: 'armoured unit on your tail' });
      return;
    }
  }

  private releaseVans() {
    for (const v of this.vans) {
      if (!this.game.vehicles.includes(v.car)) continue;
      v.car.siren = false; v.driver.goal = null; v.driver.aggression = 0; v.driver.cruise = 12;
      v.driver.civilian = true; v.driver.hold = false;
      this.game.traffic.drivers.set(v.car, v.driver);
    }
    this.vans.length = 0;
  }

  private dropStrip(): boolean {
    const g = this.game, pp = g.player.position, pv = g.player.vehicle;
    const f = pv?.forward() ?? _w.set(Math.sin(g.camYaw), 0, Math.cos(g.camYaw));
    let x = pp.x + f.x * 40, z = pp.z + f.z * 40, yaw = Math.atan2(f.x, f.z) + Math.PI / 2;
    if (POLICE_V2) {
      // across the player's road, well ahead: laid before they get there, not under their nose
      if (!pv || Math.abs(pv.speed) < 8) return false;
      const ns = Math.abs(f.z) >= Math.abs(f.x), dir = (ns ? f.z : f.x) >= 0 ? 1 : -1, line = City.snapRoad(ns ? pp.x : pp.z);
      if (Math.abs((ns ? pp.x : pp.z) - line) > 10) return false;
      const along = (Math.floor(((ns ? pp.z : pp.x) + dir * (115 + Math.random() * 60)) / City.PITCH) + 0.5) * City.PITCH;
      if (Math.abs(along) > City.EXTENT - 20 || (along - (ns ? pp.z : pp.x)) * dir < 80) return false;
      x = ns ? line - dir * 4.5 : along; z = ns ? along : line + dir * 4.5; yaw = ns ? 0 : Math.PI / 2;
      if (inView(g, x, 0, z, 110)) return false;
    }
    if (g.city.isWater(x, z)) return false;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(9, 0.08, 0.6),
      mats.std({ color: 0x2a2d31, roughness: 0.5, metalness: 0.6 }));
    mesh.position.set(x, 0.22, z); mesh.rotation.y = yaw; mesh.castShadow = false;
    g.gfx.scene.add(mesh);
    this.strips.push({ mesh, x, z, yaw, age: 0, hit: false });
    if (POLICE_V2) roadWarning(g, 'SPIKE STRIP AHEAD', 'yellow dot on the map - go round it');
    return true;
  }

  private spawnHeli() {
    const g = this.game;
    if (!this.heli) { this.heli = buildHeliMesh(); g.gfx.scene.add(this.heli); }
    const pp = g.player.position;
    const a = POLICE_V2 ? Math.PI / 2 - g.camYaw + (Math.random() - 0.5) * 1.4 : Math.random() * Math.PI * 2; // from behind the camera
    this.heliFrom.set(pp.x + Math.cos(a) * 240, 60, pp.z + Math.sin(a) * 240);
    this.heliHover.set(pp.x, 60, pp.z);
    this.heli.position.copy(this.heliFrom);
    this.heli.visible = true;
    this.heliState = 'approach'; this.heliT = 0;
    g.bus.emit('toast', { big: 'HALBERD HELI', small: 'engine-disable squad on station' });
  }

  private pulseDisable() {
    const g = this.game, pv = g.player.vehicle;
    if (pv && !pv.destroyed) {
      (pv as any).disabledUntil = g.time + 6;
      pv.input.throttle = 0; pv.input.steer = 0;
      this.disables++;
      g.shake = Math.max(g.shake, 0.6);
      g.bus.emit('toast', { big: 'ENGINE DISABLED - RUN', small: 'EMP pulse from the Halberd' });
    }
    if (!this.ring) {
      this.ring = new THREE.Mesh(new THREE.TorusGeometry(1, 0.12, 8, 40),
        mats.uniqueBasic({ color: 0x66aaff, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }));
      this.ring.rotation.x = Math.PI / 2;
      g.gfx.scene.add(this.ring);
    }
    this.ring.visible = true;
    this.ring.position.set(g.player.position.x, g.player.position.y + 1.2, g.player.position.z);
    this.ringT = 0;
  }

  fixedUpdate() {
    const g = this.game, pv = g.player.vehicle;
    if (pv && (pv as any).disabledUntil > g.time) { pv.input.throttle = 0; pv.input.steer = 0; pv.input.handbrake = true; }
  }

  update(dt: number) {
    const g = this.game;
    if (this.level < 4 && this.heliState === 'idle' && this.ringT >= 1 && this.strips.length === 0) return;
    // prune dead / removed vans
    for (let i = this.vans.length - 1; i >= 0; i--) {
      const v = this.vans[i];
      if (!g.vehicles.includes(v.car) || v.car.destroyed) {
        if (g.vehicles.includes(v.car) && !v.car.destroyed) g.removeVehicle(v.car);
        this.vans.splice(i, 1);
      }
    }
    if (this.level >= 4) {
      this.vanCd -= dt;
      if (this.vans.length < 2 && this.vanCd <= 0) { const n = this.vans.length; this.spawnVan(); this.vanCd = POLICE_V2 && this.vans.length === n ? 1 : 20; }
      for (const v of this.vans) {
        const car = v.car;
        v.driver.goal = _v.set(g.player.position.x, 0, g.player.position.z).clone();
        if (v.deployed) { car.input.throttle = 0; car.input.steer = 0; car.input.handbrake = true; continue; }
        v.spikeCd -= dt;
        if (Math.abs(car.speed) < 1.5 && car.position.distanceTo(g.player.position) < 25) {
          v.deployed = true; v.driver.hold = true;
          if (POLICE_V2) (car as any).__swat = true;
          (g as any).footCops?.deploy?.(car);
        } else if (v.spikeCd <= 0 && car.position.distanceTo(g.player.position) < 140) {
          v.spikeCd = this.dropStrip() || !POLICE_V2 ? 45 : 2;
        }
      }
    }
    // spike strips: age out, pop the player's tyres once
    for (let i = this.strips.length - 1; i >= 0; i--) {
      const s = this.strips[i]; s.age += dt;
      const pv = g.player.vehicle;
      if (POLICE_V2) {
        // Roadblocks.pop does the real thing (rims, drag, sparks); setting the flag here had only stopped it from happening
        g.frameBlips.push({ x: s.x, z: s.z, color: '#ffd23a' });
        const c = Math.cos(s.yaw), n = Math.sin(s.yaw);
        for (const v of g.vehicles) {
          if (v.destroyed || (v as any).tiresPopped || v.position.y > 2.2) continue;
          const dx = v.position.x - s.x, dz = v.position.z - s.z;
          if (dx * dx + dz * dz < 30 && Math.abs(dx * c - dz * n) < 4.8 && Math.abs(dx * n + dz * c) < 1.5) { s.hit = true; (g as any).roadblocks?.pop?.(v); }
        }
      } else if (!s.hit && pv && !pv.destroyed && !((pv as any).tiresPopped)
        && Math.hypot(pv.position.x - s.x, pv.position.z - s.z) < 3.5) {
        s.hit = true; (pv as any).tiresPopped = true;
        g.bus.emit('tiresPopped', { vehicle: pv });
        g.bus.emit('toast', { big: 'TYRES POPPED', small: 'Ridgeback spike strip' });
      }
      if (s.age > 90) { s.mesh.removeFromParent(); (s.mesh.geometry as THREE.BufferGeometry).dispose(); (s.mesh.material as THREE.Material).dispose(); this.strips.splice(i, 1); }
    }
    // Halberd heli
    if (this.level >= 5) {
      this.heliCd -= dt;
      if (this.heliState === 'idle' && this.heliCd <= 0) { this.spawnHeli(); this.heliCd = 90; }
    }
    if (this.heli && this.heliState !== 'idle') {
      const h = this.heli, rotor = h.getObjectByName('rotor') as THREE.Mesh | undefined;
      if (rotor) rotor.rotation.y += dt * 22;
      this.heliT += dt;
      if (this.heliState === 'approach') {
        const d = _v.subVectors(this.heliHover, h.position);
        const dist = d.length();
        if (dist < 12) { this.heliState = 'hover'; this.heliT = 0; this.pulseDisable(); }
        else { h.position.addScaledVector(d.normalize(), Math.min(dist, 38 * dt)); }
        h.rotation.y = Math.atan2(_v.subVectors(this.heliHover, h.position).x, _v.subVectors(this.heliHover, h.position).z);
      } else if (this.heliState === 'hover') {
        h.position.x += (g.player.position.x - h.position.x) * Math.min(1, dt * 0.5);
        h.position.z += (g.player.position.z - h.position.z) * Math.min(1, dt * 0.5);
        h.position.y = 60;
        h.rotation.y = Math.atan2(g.player.position.x - h.position.x, g.player.position.z - h.position.z);
        if (this.heliT > 8) this.heliState = 'leave';
      } else {
        h.position.y += 12 * dt;
        h.position.x += Math.sin(h.rotation.y) * 30 * dt;
        h.position.z += Math.cos(h.rotation.y) * 30 * dt;
        if (h.position.distanceTo(g.gfx.camera.position) > 700) { this.heliState = 'idle'; h.visible = false; }
      }
    }
    if (this.ring && this.ringT < 1) {
      this.ringT = Math.min(1, this.ringT + dt / 0.8);
      const s = 1 + this.ringT * 42;
      this.ring.scale.set(s, s, s);
      (this.ring.material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - this.ringT);
      if (this.ringT >= 1) this.ring.visible = false;
    }
  }

  debug() {
    return {
      active: this.level >= 4 || this.heliState !== 'idle',
      visible: this.vans.length > 0 || this.heliState !== 'idle' || this.strips.length > 0,
      vans: this.vans.length,
      heli: this.heliState !== 'idle' ? this.heliState : 0,
      disables: this.disables,
      strips: this.strips.length,
      level: this.level,
    };
  }
}
