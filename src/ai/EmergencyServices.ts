import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { City } from '../world/City';
import type { Driver } from './Driver';
import type { Vehicle } from '../entities/Vehicle';

interface Job { v: Vehicle; d: Driver; site: THREE.Vector3; state: 'enroute' | 'working' | 'leaving'; t: number; workT: number; }

const N = 110; // water particles
const G = 9.8;

/**
 * Ambient emergency response (pure ambience, capped at 1 firetruck + 1 ambulance):
 *  - after an explosion / destroyed vehicle a firetruck drives to the wreck, parks, sprays water for ~24 s, then leaves;
 *  - after downed pedestrians an ambulance parks nearby with lights for ~20 s, then leaves.
 * Cars come from Traffic.spawnOnRoad and use the normal Driver (goal routing, sirens yield by other traffic).
 */
export class EmergencyServices implements System {
  fire: Job | null = null;
  amb: Job | null = null;
  private fireQ: { pos: THREE.Vector3; at: number }[] = [];
  private ambQ: { pos: THREE.Vector3; at: number }[] = [];
  private fireCd = 0; private ambCd = 0;
  private hits: number[] = [];
  private retry = { fire: 0, amb: 0 };
  // water spray pool
  private mesh: THREE.InstancedMesh;
  private px = new Float32Array(N); private py = new Float32Array(N); private pz = new Float32Array(N);
  private vx = new Float32Array(N); private vy = new Float32Array(N); private vz = new Float32Array(N);
  private life = new Float32Array(N);
  private cursor = 0;
  private m = new THREE.Matrix4(); private q = new THREE.Quaternion(); private sc = new THREE.Vector3(); private ps = new THREE.Vector3();
  private time = 0;

  constructor(private game: Game) {
    (game as any).emergency = this;
    this.mesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.13, 5, 4), new THREE.MeshBasicMaterial({ color: 0xcfe9ff, transparent: true, opacity: 0.7, depthWrite: false }), N);
    this.mesh.frustumCulled = false; this.mesh.count = 0;
    game.gfx.scene.add(this.mesh);
    const bus = game.bus;
    bus.on('explosion', (e) => { if (e.radius >= 4) this.queue(this.fireQ, e.position, 8); });
    bus.on('vehicleDestroyed', (e) => this.queue(this.fireQ, e.vehicle.position, 6));
    bus.on('pedHit', (e) => {
      if (e.killed) this.queue(this.ambQ, e.position, 7);
      else { this.hits.push(this.time); this.hits = this.hits.filter((t) => this.time - t < 20); if (this.hits.length >= 3) { this.queue(this.ambQ, e.position, 7); this.hits.length = 0; } }
    });
  }

  private queue(q: { pos: THREE.Vector3; at: number }[], p: THREE.Vector3, delay: number) {
    if (q.some((s) => s.pos.distanceTo(p) < 35)) return;
    if (q.length > 3) q.shift();
    q.push({ pos: p.clone(), at: this.time + delay });
  }

  private dispatch(kind: 'firetruck' | 'ambulance', site: THREE.Vector3): Job | null {
    const r = this.game.traffic.spawnOnRoad(kind, 140, 240, 0.4);
    if (!r) return null;
    r.v.siren = true;
    r.d.civilian = false; r.d.obeySignals = false; r.d.cruise = kind === 'firetruck' ? 19 : 24;
    r.d.goal = site.clone().setY(0);
    return { v: r.v, d: r.d, site, state: 'enroute', t: 0, workT: 0 };
  }

  private step(job: Job | null, dt: number, kind: 'fire' | 'amb'): Job | null {
    if (!job) return null;
    const g = this.game, v = job.v;
    if (!g.vehicles.includes(v) || v.destroyed) return null;
    job.t += dt;
    const p = v.position, dist = Math.hypot(p.x - job.site.x, p.z - job.site.z);
    if (job.state === 'enroute') {
      if (dist < (kind === 'fire' ? 34 : 22) && Math.abs(v.speed) < 12 || job.t > 100) { job.state = 'working'; job.d.hold = true; job.workT = 0; }
    } else if (job.state === 'working') {
      job.workT += dt;
      if (kind === 'fire') this.spray(v, job.site, dt);
      if (job.workT > (kind === 'fire' ? 24 : 20)) {
        job.state = 'leaving'; job.t = 0;
        job.d.hold = false;
        const pp = g.player.position, E = City.EXTENT - 30;
        const a = Math.atan2(p.z - pp.z, p.x - pp.x);
        job.d.goal = new THREE.Vector3(THREE.MathUtils.clamp(p.x + Math.cos(a) * 300, -E, E), 0, THREE.MathUtils.clamp(p.z + Math.sin(a) * 300, -E, E));
        job.d.cruise = 15;
        if (kind === 'amb') v.siren = false;
      }
    } else {
      if (kind === 'fire' && job.t > 3) v.siren = false;
      if (job.t > 20) { job.d.goal = null; job.d.civilian = true; job.d.obeySignals = true; job.d.aggression = 0; return null; } // rejoins traffic; Traffic despawns it when far
    }
    return job;
  }

  /** Arc water from the truck's nozzle onto the site. */
  private spray(v: Vehicle, site: THREE.Vector3, dt: number) {
    const f = v.forward(), p = v.position;
    const nx = p.x + f.x * 2.6, ny = p.y + 2.9, nz = p.z + f.z * 2.6;
    const hx = site.x - nx, hz = site.z - nz, D = Math.hypot(hx, hz);
    const T = Math.min(1.7, 0.7 + D / 55);
    const vy0 = (1.0 - ny + 0.5 * G * T * T) / T;
    let n = Math.floor(dt * 70 + Math.random());
    while (n-- > 0) {
      const i = this.cursor; this.cursor = (this.cursor + 1) % N;
      this.px[i] = nx; this.py[i] = ny; this.pz[i] = nz;
      this.vx[i] = hx / T + (Math.random() - 0.5) * 1.2; this.vz[i] = hz / T + (Math.random() - 0.5) * 1.2; this.vy[i] = vy0 + (Math.random() - 0.5) * 0.8;
      this.life[i] = T * 1.15;
    }
  }

  private integrate(dt: number) {
    let j = 0;
    const fx = (this.game as any).fx;
    for (let i = 0; i < N; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      this.vy[i] -= G * dt;
      this.px[i] += this.vx[i] * dt; this.py[i] += this.vy[i] * dt; this.pz[i] += this.vz[i] * dt;
      if (this.py[i] < 0.2 && this.vy[i] < 0) {
        this.life[i] = 0;
        if (fx && Math.random() < 0.06) fx.emit('waterSplash', this.ps.set(this.px[i], 0.3, this.pz[i]), { intensity: 0.6 });
        continue;
      }
      this.sc.set(0.9, 0.9, 0.9);
      this.m.compose(this.ps.set(this.px[i], this.py[i], this.pz[i]), this.q, this.sc);
      this.mesh.setMatrixAt(j++, this.m);
    }
    this.mesh.count = j;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    this.time += dt;
    this.fireCd -= dt; this.ambCd -= dt;
    this.fire = this.step(this.fire, dt, 'fire');
    this.amb = this.step(this.amb, dt, 'amb');
    this.integrate(dt);
    if (!this.fire && this.fireCd <= 0 && this.fireQ.length && this.fireQ[0].at <= this.time && this.time > this.retry.fire) {
      const s = this.fireQ[0];
      this.fire = this.dispatch('firetruck', s.pos);
      if (this.fire) { this.fireQ.shift(); this.fireCd = 70; } else this.retry.fire = this.time + 4;
    }
    if (!this.amb && this.ambCd <= 0 && this.ambQ.length && this.ambQ[0].at <= this.time && this.time > this.retry.amb) {
      const s = this.ambQ[0];
      this.amb = this.dispatch('ambulance', s.pos);
      if (this.amb) { this.ambQ.shift(); this.ambCd = 60; } else this.retry.amb = this.time + 4;
    }
    // drop stale queue entries
    if (this.fireQ.length && this.time - this.fireQ[0].at > 90) this.fireQ.shift();
    if (this.ambQ.length && this.time - this.ambQ[0].at > 90) this.ambQ.shift();
  }
}
