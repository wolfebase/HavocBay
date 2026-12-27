/**
 * S317 - The Havoc Bay Firefighter Shift. Fires break out on their own every
 * 6-10 real minutes (never within 20 m of the player, max 3 at a time), with
 * smoke, flames, a blip and a heat meter. A dispatch desk at block centre
 * (-123, -205) starts a 5-minute shift: hose 3 blipped fires to earn
 * 200-450 dollars, rescuing stranded peds pays 50 dollars each. On foot near
 * a fire, press E to take the hose, A/D to aim, hold E to spray; press E
 * beside a stranded ped and hold it 2 s to rescue them. Stealing the hose
 * truck at the desk raises wanted by one star. Registered on game.fireShift.
 * Procedural only: no external assets, pooled Points, instanced flames,
 * rings and peds - all work skipped when no fire is active.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { City } from '../world/City';
import { canvasTex } from '../world/Materials';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';

const DESK = { x: -123, z: -205 };
const TRUCK = { x: -123, z: -196 };
const SHIFT_TIME = 300;
const MAX_FIRES = 3;
const SPRAY_RANGE = 20;
const SMOKE_N = 800;
const SPRAY_N = 240;

interface Fire {
  x: number; z: number; y: number; heat: number; life: number; shift: boolean;
  pedX: number; pedZ: number; pedAlive: boolean; hold: number;
}

export class FireShift implements System {
  private fires: Fire[] = [];
  private nextAmbient = 180;
  private shiftLeft = 0;
  private shiftFires = 0;
  private rescued = 0;
  private hose = false;
  private aimYaw = Math.PI;
  private spraying = false;
  private truck: ReturnType<Game['spawnVehicle']> | null = null;
  private stoleTruck = false;
  private flames!: THREE.InstancedMesh;
  private rings!: InstBatch;
  private peds!: THREE.InstancedMesh;
  private smoke!: THREE.Points;
  private smokePos = new Float32Array(SMOKE_N * 3);
  private smokeVel = new Float32Array(SMOKE_N * 3);
  private smokeLife = new Float32Array(SMOKE_N);
  private spray!: THREE.Points;
  private sprayPos = new Float32Array(SPRAY_N * 3);
  private sprayVel = new Float32Array(SPRAY_N * 3);
  private sprayLife = new Float32Array(SPRAY_N);
  private light = new THREE.PointLight(0xff7a2a, 0, 30, 1.6);
  private hint!: HTMLDivElement;
  private panel!: HTMLDivElement;
  private lastHint = '';
  private lastPanel = '';
  private visible = false;
  private coneHandles: InstHandle[] = [];
  private kitGroup = new THREE.Group();
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _e = new THREE.Euler();
  private _s = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).fireShift = this;
    const ui = document.getElementById('ui') ?? document.body;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd0b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    ui.appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;top:86px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:18px;font-weight:700;letter-spacing:1px;color:#ffe2d4;background:rgba(40,12,8,.72);border:1px solid #ff6a3a;border-radius:9px;padding:7px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    ui.appendChild(this.panel);
    this.buildKit();
    this.buildParticles();
    try { this.truck = game.spawnVehicle('firetruck', new THREE.Vector3(TRUCK.x, 0.9, TRUCK.z), Math.PI, 0xd81c22); } catch { this.truck = null; }
    game.bus.on('playerEnterVehicle', (e) => {
      if (this.truck && e.vehicle === this.truck && this.shiftLeft <= 0 && !this.stoleTruck) {
        this.stoleTruck = true;
        try { game.wanted.addHeat(100); } catch { /* wanted not ready */ }
        game.bus.emit('toast', { big: 'STOLEN HOSE TRUCK!', small: 'That fire engine is not yours - wanted +1 star' });
      }
    });
    game.bus.on('playerExitVehicle', (e) => { if (this.truck && e.vehicle === this.truck) this.stoleTruck = false; });
  }

  debug() {
    return { active: this.fires.length > 0 || this.shiftLeft > 0, visible: this.visible,
      fires: this.fires.length, shift: Math.ceil(this.shiftLeft), hose: this.hose,
      rescued: this.rescued, heat: this.fires.length ? Math.round(this.fires[0].heat) : 0, truck: !!this.truck };
  }

  private groundY(x: number, z: number): number { try { return (this.game.city as any).heightAt?.(x, z) ?? 0; } catch { return 0; } }
  private playerDist(x: number, z: number): number { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
    const c = new THREE.Color(color);
    const n = geo.attributes.position.count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return geo;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, color: number) => {
      parts.push(this.coloured(new THREE.BoxGeometry(w, h, d).translate(x, y, z), color));
    };
    const dx = DESK.x, dz = DESK.z;
    box(dx, 0.5, dz, 3.4, 1.0, 1.2, 0x8a5a34); // dispatch desk
    box(dx, 1.05, dz, 3.6, 0.08, 1.3, 0xd8c8a8);
    box(dx - 2.2, 1.4, dz, 0.9, 0.9, 0.6, 0x9ad8ff); // radio / map board
    for (const sx of [-2.6, 2.6]) { box(dx + sx, 1.8, dz - 1.2, 0.18, 3.6, 0.18, 0x6a7078); box(dx + sx, 1.8, dz + 1.2, 0.18, 3.6, 0.18, 0x6a7078); }
    box(dx, 3.7, dz, 6.2, 0.14, 3.0, 0xc02028); // canopy
    box(dx + 3.6, 0.9, dz, 0.5, 1.8, 0.5, 0x3a4a5a); // hose reel drum post
    parts.push(this.coloured(new THREE.CylinderGeometry(0.55, 0.55, 0.3, 12).rotateX(Math.PI / 2).translate(dx + 3.6, 1.5, dz), 0x3a6a8a));
    box(dx - 3.4, 0.35, dz + 1.4, 0.4, 0.7, 0.4, 0xd81c22); // hydrant
    box(dx - 3.4, 0.8, dz + 1.4, 0.2, 0.15, 0.2, 0xffd23f);
    this.game.gfx.scene.add(this.kitGroup);
    for (const c of [[dx - 1.6, dz + 2.2], [dx + 1.6, dz + 2.2]] as const) this.coneHandles.push(inst.add(prop('cone'), { x: c[0], y: 0, z: c[1], owner: this.kitGroup }));
    const kit = new THREE.Mesh(mergeGeometries(parts, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }));
    kit.name = 'fire-shift-kit';
    this.game.gfx.scene.add(kit);
    const tex = canvasTex(768, 96, (g) => {
      g.fillStyle = '#2a0608'; g.fillRect(0, 0, 768, 96);
      g.font = 'bold 54px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff3a2a'; g.shadowBlur = 18; g.fillStyle = '#ffe2d4'; g.fillText('FIRE DISPATCH', 384, 50);
    });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(7, 0.9), new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 }));
    sign.position.set(dx, 3.05, dz - 1.55); sign.name = 'fire-dispatch-sign';
    this.game.gfx.scene.add(sign);
    this.light.position.set(dx, 3, dz); this.light.intensity = 0;
    this.game.gfx.scene.add(this.light);
  }

  private buildParticles() {
    const cone = new THREE.ConeGeometry(0.85, 2.8, 8).translate(0, 1.4, 0);
    this.flames = new THREE.InstancedMesh(cone, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.9, depthWrite: false }), 9);
    this.flames.frustumCulled = false; this.flames.name = 'fire-shift-flames';
    const cols = [new THREE.Color(0xff6a1a), new THREE.Color(0xffd23f), new THREE.Color(0xff8c2e)];
    for (let i = 0; i < 9; i++) this.flames.setColorAt(i, cols[i % 3]);
    this.flames.visible = false; this.game.gfx.scene.add(this.flames); // else all nine burn at (0, 0, 0), in the middle of a crossing, until the first shift
    this.rings = inst.batch('ring', 6, { base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2), color: 0xff5a2a });
    this.rings.name = 'fire-shift-rings';
    const body = this.coloured(new THREE.CylinderGeometry(0.32, 0.38, 1.45, 8).translate(0, 0.75, 0), 0xff8c2e);
    const head = this.coloured(new THREE.SphereGeometry(0.24, 8, 6).translate(0, 1.62, 0), 0xe8b88a);
    this.peds = new THREE.InstancedMesh(mergeGeometries([body, head], false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }), 3);
    this.peds.frustumCulled = false; this.peds.name = 'fire-shift-peds';
    this.peds.visible = false; this.game.gfx.scene.add(this.peds);
    this.smoke = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(this.smokePos, 3)),
      new THREE.PointsMaterial({ color: 0x44444a, size: 2.6, transparent: true, opacity: 0.32, depthWrite: false }));
    this.smoke.frustumCulled = false; this.smoke.name = 'fire-shift-smoke'; this.smoke.visible = false;
    this.game.gfx.scene.add(this.smoke);
    this.spray = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(this.sprayPos, 3)),
      new THREE.PointsMaterial({ color: 0xbfe8ff, size: 0.5, transparent: true, opacity: 0.85, depthWrite: false }));
    this.spray.frustumCulled = false; this.spray.name = 'fire-shift-spray'; this.spray.visible = false;
    this.game.gfx.scene.add(this.spray);
  }

  private pickFirePos(): { x: number; z: number } | null {
    for (let i = 0; i < 24; i++) {
      const k = Math.floor(Math.random() * (2 * City.HALF + 1)) - City.HALF;
      const along = Math.round((Math.random() * 2 - 1) * City.EXTENT);
      const off = (Math.random() < 0.5 ? 1 : -1) * (City.ROAD / 2 + 6);
      const x = Math.random() < 0.5 ? along : k * City.PITCH + off;
      const z = Math.random() < 0.5 ? k * City.PITCH + off : along;
      if (this.playerDist(x, z) < 20) continue;
      return { x, z };
    }
    return null;
  }

  private spawnFire(shift: boolean) {
    if (this.fires.length >= MAX_FIRES) return;
    const p = this.pickFirePos(); if (!p) return;
    const a = Math.random() * Math.PI * 2;
    this.fires.push({ x: p.x, z: p.z, y: this.groundY(p.x, p.z), heat: 100, life: 150, shift,
      pedX: p.x + Math.cos(a) * 6, pedZ: p.z + Math.sin(a) * 6, pedAlive: true, hold: 0 });
    this.game.bus.emit('toast', { big: shift ? 'SHIFT FIRE!' : 'FIRE!', small: `Fire at ${Math.round(p.x)}, ${Math.round(p.z)} - ${this.playerDist(p.x, p.z).toFixed(0)} m away` });
  }

  private startShift() {
    if (this.shiftLeft > 0) return;
    this.shiftLeft = SHIFT_TIME; this.shiftFires = 0; this.rescued = 0;
    for (let i = 0; i < 3; i++) this.spawnFire(true);
    this.game.bus.emit('toast', { big: 'FIRE SHIFT!', small: `5 minutes - hose 3 fires, rescue stranded peds` });
  }

  private endShift(won: boolean) {
    const was = this.shiftLeft > 0;
    this.shiftLeft = 0;
    if (!was) return;
    if (won) {
      const pay = Math.min(450, 200 + this.rescued * 50 + Math.ceil(this.shiftLeft) / 2);
      this.game.bus.emit('cash', { amount: pay, reason: 'fire shift' });
      this.game.bus.emit('toast', { big: 'SHIFT DONE!', small: `All fires out - +${pay} dollars, ${this.rescued} rescued` });
    } else {
      this.game.bus.emit('toast', { big: 'SHIFT FAILED', small: 'Out of time - the fires burned on' });
      for (const f of this.fires) if (f.shift) f.shift = false;
    }
  }

  stop() {
    if (this.shiftLeft <= 0 && !this.fires.length && !this.hose) return;
    this.shiftLeft = 0;
    this.fires.length = 0;
    this.hose = false;
    this.spraying = false;
    this.shiftFires = 0;
    this.rescued = 0;
    this.nextAmbient = 360;
    this.smoke.visible = false;
    this.spray.visible = false;
    this.updateFlames();
    this.light.intensity = 0;
    this.hint.textContent = ''; this.hint.style.opacity = '0'; this.lastHint = '';
    this.panel.textContent = ''; this.panel.style.opacity = '0'; this.lastPanel = '';
  }

  private nearestFire(maxD: number): Fire | null {
    let best: Fire | null = null; let bd = maxD;
    for (const f of this.fires) { const d = this.playerDist(f.x, f.z); if (d < bd) { bd = d; best = f; } }
    return best;
  }

  private setInstance(mesh: { setMatrixAt(i: number, m: THREE.Matrix4): void }, i: number, x: number, y: number, z: number, sy: number, scale: number) {
    this._e.set(0, sy, 0); this._q.setFromEuler(this._e);
    this._m.compose(new THREE.Vector3(x, y, z), this._q, this._s.set(scale, scale, scale));
    mesh.setMatrixAt(i, this._m);
  }

  private updateFlames() {
    this.flames.visible = this.peds.visible = this.fires.length > 0;
    const t = this.game.time;
    for (let i = 0; i < 9; i++) {
      const f = this.fires[Math.floor(i / 3)]; const j = i % 3;
      if (!f) { this.setInstance(this.flames, i, 0, -10, 0, 0, 0.001); continue; }
      const fl = 0.7 + Math.sin(t * 11 + i * 1.7) * 0.18 + f.heat / 400;
      this.setInstance(this.flames, i, f.x + (j - 1) * 0.8, f.y, f.z, 0, fl);
    }
    this.flames.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < 6; i++) {
      const f = this.fires[i < 3 ? i : i - 3];
      if (!f) { this.setInstance(this.rings, i, 0, -10, 0, 0, 0.001); continue; }
      if (i < 3) this.setInstance(this.rings, i, f.x, f.y + 0.12, f.z, 0, 1 + Math.sin(t * 4) * 0.12);
      else if (f.pedAlive) this.setInstance(this.rings, i, f.pedX, this.groundY(f.pedX, f.pedZ) + 0.12, f.pedZ, 0, 1 + Math.sin(t * 5) * 0.15);
      else this.setInstance(this.rings, i, 0, -10, 0, 0, 0.001);
    }
    this.rings.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < 3; i++) {
      const f = this.fires[i];
      if (f && f.pedAlive) this.setInstance(this.peds, i, f.pedX, this.groundY(f.pedX, f.pedZ), f.pedZ, Math.sin(t * 2 + i) * 0.4, 1);
      else this.setInstance(this.peds, i, 0, -10, 0, 0, 0.001);
    }
    this.peds.instanceMatrix.needsUpdate = true;
    const nf = this.nearestFire(90);
    this.light.intensity = nf ? 28 + Math.sin(t * 12) * 10 : 0;
    if (nf) this.light.position.set(nf.x, nf.y + 3, nf.z);
  }

  private updateSmoke(dt: number) {
    if (!this.fires.length) { this.smoke.visible = false; return; }
    this.smoke.visible = true;
    for (let i = 0; i < SMOKE_N; i++) {
      this.smokeLife[i] -= dt;
      if (this.smokeLife[i] <= 0) {
        const f = this.fires[(Math.random() * this.fires.length) | 0];
        this.smokePos[i * 3] = f.x + (Math.random() - 0.5) * 2; this.smokePos[i * 3 + 1] = f.y + 2.5; this.smokePos[i * 3 + 2] = f.z + (Math.random() - 0.5) * 2;
        this.smokeVel[i * 3] = (Math.random() - 0.5) * 1.2; this.smokeVel[i * 3 + 1] = 2.2 + Math.random() * 1.6; this.smokeVel[i * 3 + 2] = (Math.random() - 0.5) * 1.2;
        this.smokeLife[i] = 3 + Math.random() * 2;
      }
      this.smokePos[i * 3] += this.smokeVel[i * 3] * dt; this.smokePos[i * 3 + 1] += this.smokeVel[i * 3 + 1] * dt; this.smokePos[i * 3 + 2] += this.smokeVel[i * 3 + 2] * dt;
    }
    (this.smoke.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  private updateSpray(dt: number) {
    if (this.spraying) {
      const p = this.game.player.position;
      for (let i = 0; i < SPRAY_N; i++) {
        if (this.sprayLife[i] > 0) continue;
        this.sprayLife[i] = 0.55 + Math.random() * 0.15;
        this.sprayPos[i * 3] = p.x; this.sprayPos[i * 3 + 1] = p.y + 1.15; this.sprayPos[i * 3 + 2] = p.z;
        this.sprayVel[i * 3] = Math.sin(this.aimYaw) * (13 + Math.random() * 3) + (Math.random() - 0.5) * 2;
        this.sprayVel[i * 3 + 1] = 1.6 + Math.random() * 1.2;
        this.sprayVel[i * 3 + 2] = Math.cos(this.aimYaw) * (13 + Math.random() * 3) + (Math.random() - 0.5) * 2;
        break;
      }
      // refill several per frame so the arc stays dense
      let n = 3;
      for (let i = 0; i < SPRAY_N && n > 0; i++) if (this.sprayLife[i] <= 0) {
        this.sprayLife[i] = 0.55 + Math.random() * 0.15;
        this.sprayPos[i * 3] = p.x; this.sprayPos[i * 3 + 1] = p.y + 1.15; this.sprayPos[i * 3 + 2] = p.z;
        this.sprayVel[i * 3] = Math.sin(this.aimYaw) * 14 + (Math.random() - 0.5) * 2;
        this.sprayVel[i * 3 + 1] = 1.8 + Math.random() * 1.2;
        this.sprayVel[i * 3 + 2] = Math.cos(this.aimYaw) * 14 + (Math.random() - 0.5) * 2;
        n--;
      }
    }
    let any = false;
    for (let i = 0; i < SPRAY_N; i++) {
      if (this.sprayLife[i] <= 0) continue;
      any = true; this.sprayLife[i] -= dt;
      this.sprayVel[i * 3 + 1] -= 9.8 * dt;
      this.sprayPos[i * 3] += this.sprayVel[i * 3] * dt; this.sprayPos[i * 3 + 1] += this.sprayVel[i * 3 + 1] * dt; this.sprayPos[i * 3 + 2] += this.sprayVel[i * 3 + 2] * dt;
    }
    this.spray.visible = any;
    if (any) (this.spray.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  update(dt: number) {
    const g = this.game, p = g.player.position;
    this.visible = this.fires.length > 0 || this.shiftLeft > 0 || this.playerDist(DESK.x, DESK.z) < 150;
    const nearDesk = this.playerDist(DESK.x, DESK.z) < 4 && !g.player.vehicle;
    // ambient fires
    if (this.fires.length < MAX_FIRES && this.shiftLeft <= 0) {
      this.nextAmbient -= dt;
      if (this.nextAmbient <= 0) { this.nextAmbient = 360 + Math.random() * 240; this.spawnFire(false); }
    }
    // shift timer
    if (this.shiftLeft > 0) {
      this.shiftLeft -= dt;
      if (this.shiftLeft <= 0) this.endShift(false);
      else if (!this.fires.some((f) => f.shift)) this.endShift(true);
    }
    // fire heat / burnout
    for (let i = this.fires.length - 1; i >= 0; i--) {
      const f = this.fires[i];
      f.life -= dt; f.heat = Math.min(160, f.heat + 3 * dt);
      if (f.life <= 0) { this.fires.splice(i, 1); g.bus.emit('toast', { big: 'BURNED OUT', small: 'That fire burned itself out' }); }
    }
    // spray damage
    this.spraying = false;
    if (this.hose && !g.player.vehicle) {
      this.aimYaw += g.input.axis('KeyA', 'KeyD') * 2.4 * dt;
      if (g.input.down('KeyE')) {
        this.spraying = true;
        const f = this.nearestFire(SPRAY_RANGE);
        if (f) {
          const dx = f.x - p.x, dz = f.z - p.z, d = Math.hypot(dx, dz);
          const dot = (Math.sin(this.aimYaw) * dx + Math.cos(this.aimYaw) * dz) / Math.max(0.1, d);
          if (d < SPRAY_RANGE && dot > 0.6) {
            f.heat -= 30 * dt;
            if (f.heat <= 0) {
              const wasShift = f.shift;
              this.fires.splice(this.fires.indexOf(f), 1);
              this.hose = false;
              if (wasShift) { this.shiftFires++; g.bus.emit('toast', { big: 'FIRE OUT!', small: `${this.shiftFires} of 3 shift fires doused` }); }
              else { g.bus.emit('cash', { amount: 75, reason: 'fire doused' }); g.bus.emit('toast', { big: 'FIRE OUT!', small: 'Doused - +75 dollars' }); }
            }
          }
        }
      }
    }
    // rescue holds
    if (!g.player.vehicle && !this.hose) {
      for (const f of this.fires) {
        if (!f.pedAlive) continue;
        if (this.playerDist(f.pedX, f.pedZ) < 3 && g.input.down('KeyE')) {
          f.hold += dt;
          if (f.hold >= 2) {
            f.pedAlive = false; this.rescued++;
            g.bus.emit('cash', { amount: 50, reason: 'ped rescued' });
            g.bus.emit('toast', { big: 'RESCUED!', small: 'Ped safe - +50 dollars' });
          }
        } else f.hold = Math.max(0, f.hold - dt * 2);
      }
    }
    if (this.hose && g.input.pressed('KeyF')) { this.hose = false; g.bus.emit('toast', { big: 'HOSE DOWN', small: 'Reel it back in' }); }
    // E interactions (F enters/exits vehicles, so E is free)
    if (g.input.pressed('KeyE') && !g.dead) {
      if (nearDesk && this.shiftLeft <= 0) this.startShift();
      else if (!this.hose) {
        const f = this.nearestFire(SPRAY_RANGE + 4);
        if (f) {
          if (g.player.vehicle) { const ov = g.player.vehicle; g.player.exit(); g.bus.emit('playerExitVehicle', { vehicle: ov }); }
          this.hose = true;
          this.aimYaw = Math.atan2(f.x - p.x, f.z - p.z);
          g.bus.emit('toast', { big: 'HOSE UP!', small: 'A/D aim - hold E to spray - F to drop' });
        }
      }
    }
    // visuals (cheap, skipped entirely when idle)
    if (this.fires.length) {
      if (this.playerDist(this.fires[0].x, this.fires[0].z) < 600 || this.shiftLeft > 0) { this.updateFlames(); this.updateSmoke(dt); }
      for (const f of this.fires) g.frameBlips.push({ x: f.x, z: f.z, color: '#ff3a1a' });
    }
    this.updateSpray(dt);
    // hint / panel
    let hint = '';
    if (!g.player.vehicle && this.playerDist(DESK.x, DESK.z) < 4) hint = this.shiftLeft > 0 ? 'Shift running - hose the blips' : 'E - start fire shift (5 min, 3 fires)';
    else if (this.hose) hint = 'A/D aim - hold E to spray - F drop hose';
    else if (!g.player.vehicle) {
      for (const f of this.fires) if (f.pedAlive && this.playerDist(f.pedX, f.pedZ) < 3) { hint = `HOLD E - rescue (${Math.ceil(Math.max(0, 2 - f.hold))}s)`; break; }
      if (!hint) { const f = this.nearestFire(SPRAY_RANGE + 4); if (f) hint = 'E - take the hose'; }
    }
    if (hint !== this.lastHint) { this.hint.textContent = hint; this.hint.style.opacity = hint ? '1' : '0'; this.lastHint = hint; }
    const panel = this.shiftLeft > 0
      ? `FIRE SHIFT - ${Math.ceil(this.shiftLeft)}s - shift fires out ${this.shiftFires}/3 - rescued ${this.rescued}`
      : this.hose ? `HOSE - heat ${Math.max(0, Math.round(this.nearestFire(SPRAY_RANGE)?.heat ?? 0))}` : '';
    if (panel !== this.lastPanel) { this.panel.textContent = panel; this.panel.style.opacity = panel ? '1' : '0'; this.lastPanel = panel; }
  }

  dispose() {
    for (const h of this.coneHandles) h.remove(); this.coneHandles.length = 0;
    this.game.gfx.scene.remove(this.kitGroup);
    this.hint?.remove(); this.panel?.remove(); this.light?.parent?.remove(this.light);
    delete (this.game as any).fireShift;
  }
}
