import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

/**
 * S887 - Hostage Swap Heist. Night (20:00-02:00) at the harbour fence
 * (-205, -205): talk to Corva, escort one hostage ped to the blipped
 * exchange within 4 minutes, hold 2 s to take the cash crate, then reach
 * the blipped boat before two cop cars box it. Win: PAY.heist + 300 heat.
 * One ped, at most 2 cop cars, one blip at a time.
 */
const FENCE = { x: -205, z: -205 };
const ESCORT_TIME = 240;
const ESCAPE_TIME = 120;
const HOLD_S = 2;
const LOST_RANGE = 15;
const NEAR = 280;

type Phase = 'idle' | 'escort' | 'crate' | 'escape' | 'done';

interface BoatLike { position: THREE.Vector3; wreck?: boolean; ferry?: boolean; driver?: string | null }

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class HostageSwapHeist implements System {
  static anchor = { x: FENCE.x, z: FENCE.z, r: 80 };

  private group = new THREE.Group();
  private ring: InstHandle | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private phase: Phase = 'idle';
  private disposed = false;
  private starting = false;
  private timer = 0;
  private lostT = 0;
  private boxT = 0;
  private cooldownUntil = 0;
  private hostage: CharacterModel | null = null;
  private crateMesh: THREE.Mesh | null = null;
  private crateMat: THREE.MeshStandardMaterial | null = null;
  private cops: Vehicle[] = [];
  private exchange = { x: FENCE.x + 40, z: FENCE.z };
  private boatPt = { x: FENCE.x, z: FENCE.z + 60 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: FENCE.x, z: FENCE.z, color: '#ff5a3c', size: 10 };
  private fenceY = 0;

  constructor(private game: Game) {
    (game as any).hostageSwapHeist = this;
    this.group.name = 'hostage-swap-heist';
    this.game.gfx.scene.add(this.group);
    try { this.fenceY = this.game.city.heightAt(FENCE.x, FENCE.z); if (!Number.isFinite(this.fenceY)) this.fenceY = 0; } catch { this.fenceY = 0; }
    this.buildFence();
    this.ring = inst.add('ring', { x: FENCE.x, y: this.fenceY + 0.06, z: FENCE.z, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.fenceY;
  }

  private isWater(x: number, z: number): boolean {
    try { return this.game.city.isWater(x, z); } catch { return false; }
  }

  private buildFence() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z);
      parts.push(paint(g, hex));
    };
    const y = this.fenceY;
    // chain-link harbour fence: two posts, rails, mesh panel, lamp post + sign
    for (const dx of [-3, 3]) {
      box(FENCE.x + dx, y + 1.1, FENCE.z, 0.25, 2.2, 0.25, 0x4a545e);
      box(FENCE.x + dx, y + 2.3, FENCE.z, 0.4, 0.1, 0.4, 0xc8a23a);
    }
    box(FENCE.x, y + 2.15, FENCE.z, 6.4, 0.12, 0.12, 0x6a7680);
    box(FENCE.x, y + 1.1, FENCE.z, 6.4, 0.1, 0.1, 0x6a7680);
    box(FENCE.x, y + 0.05, FENCE.z, 6.4, 0.1, 0.8, 0x33383d);
    box(FENCE.x, y + 1.15, FENCE.z, 6.2, 2.05, 0.06, 0x2e3a44);
    box(FENCE.x + 4.2, y + 1.6, FENCE.z + 1.2, 0.18, 3.2, 0.18, 0x3a434b);
    box(FENCE.x + 4.2, y + 3.25, FENCE.z + 1.2, 1.1, 0.14, 0.5, 0x1a1e22);
    box(FENCE.x + 4.2, y + 3.05, FENCE.z + 1.2, 0.7, 0.22, 0.06, 0xffd23f);
    box(FENCE.x - 4.5, y + 1.2, FENCE.z + 0.8, 2.2, 1.0, 0.12, 0x8a2a20);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 20 || h < 2;
  }

  private onCooldown(): boolean { return Date.now() < this.cooldownUntil; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.phase === 'escort' || this.phase === 'crate' || this.phase === 'escape'; }

  debug() {
    return {
      active: this.phase !== 'idle' && this.phase !== 'done',
      visible: this.group.visible,
      phase: this.phase,
      timer: Math.max(0, Math.round(this.timer)),
      exchange: this.exchange, boat: this.boatPt,
      hostage: !!this.hostage, cops: this.cops.filter((c) => !c.destroyed).length,
    };
  }

  private pickExchange(): { x: number; z: number } {
    for (const r of [38, 46, 54, 34]) {
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2 + r * 0.07;
        const x = FENCE.x + Math.cos(a) * r, z = FENCE.z + Math.sin(a) * r;
        if (!this.isWater(x, z)) return { x, z };
      }
    }
    return { x: FENCE.x + 40, z: FENCE.z };
  }

  private pickBoat(ex: { x: number; z: number }): { x: number; z: number } {
    const boats = ((this.game as any).boats?.boats as BoatLike[] | undefined) ?? [];
    let best: BoatLike | null = null;
    let bd = 220;
    for (const b of boats) {
      if (!b?.position || b.wreck || b.ferry || b.driver === 'player') continue;
      const d = Math.hypot(b.position.x - ex.x, b.position.z - ex.z);
      if (d < bd) { bd = d; best = b; }
    }
    if (best) return { x: best.position.x, z: best.position.z };
    for (const r of [35, 50, 70, 90]) {
      for (let k = 0; k < 12; k++) {
        const a = (k / 12) * Math.PI * 2;
        const x = ex.x + Math.cos(a) * r, z = ex.z + Math.sin(a) * r;
        if (this.isWater(x, z)) return { x, z };
      }
    }
    return { x: ex.x, z: ex.z + 55 };
  }

  private async start() {
    if (this.phase !== 'idle' || this.starting || this.onCooldown() || !this.openHours()) return;
    this.starting = true;
    const d = (this.game as any).dialogue as { play(lines: unknown[]): Promise<string | null> } | undefined;
    if (d && typeof d.play === 'function') {
      try {
        const pick = await d.play([
          { who: 'corva', text: 'Corva: One hostage, one crate, one boat. Bring the hostage to the exchange - I will mark it. Four minutes, no stops.' },
          { who: 'corva', text: 'Take the cash crate, then get to the boat. Cops will try to box it. Five thousand if you do not lose the hostage.' },
          { who: 'player', text: 'Face for a fortune. Deal.', choice: [{ label: 'Run the swap', value: 'yes' }, { label: 'Not tonight', value: 'no' }] },
        ]);
        if (pick !== 'yes' || this.disposed) { this.starting = false; return; }
      } catch { /* dialogue optional: fall through */ }
    }
    this.starting = false;
    if (this.disposed || this.phase !== 'idle') return;
    this.exchange = this.pickExchange();
    this.boatPt = this.pickBoat(this.exchange);
    this.phase = 'escort';
    this.timer = ESCORT_TIME;
    this.lostT = 0;
    this.spawnHostage();
    this.ring?.set(this.exchange.x, this.groundY(this.exchange.x, this.exchange.z) + 0.06, this.exchange.z, 3);
    this.ring?.setColor(0x3cdc5a);
    this.game.bus.emit('mission', { kind: 'start', id: 'hostage-swap-heist', text: 'Escort the hostage to the exchange' });
    this.game.hud.toast('THE SWAP', 'Escort the hostage to the green blip - 4 minutes');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(FENCE.x, 1, FENCE.z) });
  }

  private spawnHostage() {
    this.removeHostage();
    const m = new CharacterModel(MODELS.woman);
    try { m.applyLook(randomLook('business', true, () => 0.37)); } catch { /* default look */ }
    const x = FENCE.x + 2.5, z = FENCE.z + 2;
    m.object.position.set(x, this.groundY(x, z), z);
    m.object.rotation.y = Math.PI * 0.75;
    this.group.add(m.object);
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.hostage = m;
  }

  private removeHostage() {
    if (this.hostage) {
      this.hostage.object.removeFromParent();
      this.hostage = null;
    }
  }

  private showCrate() {
    this.removeCrate();
    const geo = new THREE.BoxGeometry(1.3, 0.9, 0.9).toNonIndexed();
    const strapGeo = new THREE.BoxGeometry(1.34, 0.12, 0.94).toNonIndexed();
    strapGeo.translate(0, 0.32, 0);
    const merged = mergeGeometries([geo, strapGeo], false);
    if (!merged) return;
    this.geos.push(merged);
    this.crateMat = mats.unique({ color: 0xc9a227, roughness: 0.45, metalness: 0.55, emissive: 0x664d00, emissiveIntensity: 0.6 });
    this.crateMesh = new THREE.Mesh(merged, this.crateMat);
    this.crateMesh.position.set(this.exchange.x, this.groundY(this.exchange.x, this.exchange.z) + 0.45, this.exchange.z);
    this.crateMesh.rotation.y = 0.4;
    this.crateMesh.castShadow = false;
    this.group.add(this.crateMesh);
    this.ring?.set(this.exchange.x, this.groundY(this.exchange.x, this.exchange.z) + 0.06, this.exchange.z, 3);
    this.ring?.setColor(0xffd23f);
  }

  private removeCrate() {
    if (this.crateMesh) {
      this.group.remove(this.crateMesh);
      if (!this.geos.includes(this.crateMesh.geometry)) this.geos.push(this.crateMesh.geometry);
      this.crateMesh = null;
    }
    if (this.crateMat) { this.crateMat.dispose(); this.crateMat = null; }
  }

  private spawnCops() {
    this.clearCops();
    const dx = this.boatPt.x - this.exchange.x, dz = this.boatPt.z - this.exchange.z;
    const len = Math.max(1, Math.hypot(dx, dz));
    const ux = dx / len, uz = dz / len;
    const spots: [number, number][] = [
      [this.boatPt.x - ux * 16, this.boatPt.z - uz * 16],
      [this.boatPt.x - ux * 24 + uz * 8, this.boatPt.z - uz * 24 - ux * 8],
    ];
    for (const [x, z] of spots) {
      if (this.isWater(x, z)) continue;
      try {
        const car = this.game.spawnVehicle('police', new THREE.Vector3(x, 1, z), Math.atan2(dx, dz));
        car.driver = 'ai';
        car.siren = true;
        car.input.handbrake = false;
        this.cops.push(car);
      } catch { /* vehicle pool busy */ }
    }
    if (this.cops.length) {
      this.game.bus.emit('crime', { kind: 'hostage-swap', heat: 60, position: new THREE.Vector3(this.boatPt.x, 1, this.boatPt.z) });
      this.game.hud.toast('COP CARS!', 'They are rolling to box the boat - get aboard fast');
    }
  }

  private clearCops() {
    for (const c of this.cops) {
      if (c.destroyed) continue;
      if (this.game.player.vehicle === c) continue;
      try { this.game.removeVehicle(c); } catch { /* already gone */ }
    }
    this.cops.length = 0;
  }

  private takeCrate() {
    if (this.phase !== 'crate') return;
    this.removeCrate();
    this.phase = 'escape';
    this.timer = ESCAPE_TIME;
    this.boxT = 0;
    this.ring?.set(this.boatPt.x, 0.06, this.boatPt.z, 4);
    this.ring?.setColor(0xff5a3c);
    this.spawnCops();
    this.game.bus.emit('mission', { kind: 'objective', id: 'hostage-swap-heist', text: 'Escape by boat' });
    this.game.hud.toast('CRATE TAKEN', 'Reach the blipped boat - now');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.exchange.x, 1, this.exchange.z) });
  }

  private end(win: boolean, reason: string) {
    if (this.phase === 'done' || this.phase === 'idle') return;
    this.phase = 'done';
    this.removeHostage();
    this.removeCrate();
    this.clearCops();
    this.ring?.set(FENCE.x, this.fenceY + 0.06, FENCE.z, 2.5);
    this.ring?.setColor(0xffd23f);
    this.setHud('');
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'hostage swap heist' });
      this.game.wanted.addHeat(300);
      this.game.bus.emit('mission', { kind: 'pass', id: 'hostage-swap-heist' });
      this.game.hud.toast('SWAP COMPLETE', `+${PAY.heist} dollars - three stars of heat`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'hostage-swap-heist' });
      this.game.hud.toast('SWAP FAILED', reason);
    }
    (this.game as any).music?.setMood?.('calm');
    if (win) this.cooldownUntil = Date.now() + 600000;
    window.setTimeout(() => { if (!this.disposed && this.phase === 'done') this.phase = 'idle'; }, 4000);
  }

  private updateHostage(dt: number) {
    const h = this.hostage;
    if (!h) return;
    const p = this.game.player.position;
    const hp = h.object.position;
    const dx = p.x - hp.x, dz = p.z - hp.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 0.6) {
      const speed = dist > 8 ? 6.4 : dist > 3.5 ? 5.0 : 3.2;
      const step = Math.min(dist - 1.2, speed * dt);
      if (step > 0) {
        hp.x += (dx / dist) * step;
        hp.z += (dz / dist) * step;
        hp.y = this.groundY(hp.x, hp.z);
        h.object.rotation.y = Math.atan2(dx, dz);
        h.locomote(speed);
      }
    } else {
      h.locomote(0);
    }
    if (this.game.gfx.camera.position.distanceToSquared(hp) < 140 * 140) h.update(dt);
  }

  private steerCop(car: Vehicle, dt: number) {
    if (car.destroyed) return;
    const dx = this.boatPt.x - car.position.x, dz = this.boatPt.z - car.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 6) { car.input.throttle = 0; car.input.steer = 0; return; }
    let ang = 0;
    try {
      const f = car.forward(new THREE.Vector3()); f.y = 0;
      ang = Math.atan2(f.z * dx - f.x * dz, f.x * dx + f.z * dz);
    } catch { ang = Math.atan2(dx, dz) - car.yaw; }
    car.input.throttle = Math.abs(ang) > 2 ? -0.5 : 0.65;
    car.input.steer = THREE.MathUtils.clamp(-ang * 2.2, -1, 1);
    void dt;
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const nearCam = Math.hypot(cam.x - FENCE.x, cam.z - FENCE.z) < NEAR || this.busy();
    this.group.visible = nearCam;
    if (!nearCam) return;
    const p = this.game.player.position;
    const tod = this.game.gfx.timeOfDay;

    if (this.phase === 'idle') {
      if (!this.onCooldown() && this.openHours() && !this.game.player.vehicle && !this.game.dead
        && Math.hypot(p.x - FENCE.x, p.z - FENCE.z) < 6) {
        (this.game as any).interact?.offer({
          id: 'hostage-swap-heist', x: FENCE.x, y: this.fenceY + 1, z: FENCE.z, r: 5, priority: 5,
          label: `Talk to Corva - hostage swap (${PAY.heist} dollars)`,
          act: () => { void this.start(); },
        });
        this.setHud(this.starting ? 'Corva is talking...' : 'Corva waits by the harbour fence');
      } else if (Math.hypot(p.x - FENCE.x, p.z - FENCE.z) < 6 && !this.onCooldown()) {
        this.setHud('The swap runs 20:00-02:00');
      } else {
        this.setHud(this.onCooldown() && Math.hypot(p.x - FENCE.x, p.z - FENCE.z) < 6 ? 'The swap is on a cooldown' : '');
      }
      return;
    }

    if (this.game.dead) { this.end(false, 'You were taken down'); return; }

    if (this.phase === 'escort') {
      this.timer -= dt;
      this.updateHostage(dt);
      const dP = Math.hypot(p.x - this.exchange.x, p.z - this.exchange.z);
      const dH = this.hostage ? Math.hypot(this.hostage.object.position.x - this.exchange.x, this.hostage.object.position.z - this.exchange.z) : 999;
      const dLost = this.hostage ? Math.hypot(this.hostage.object.position.x - p.x, this.hostage.object.position.z - p.z) : 0;
      if (dLost > LOST_RANGE) {
        this.lostT += dt;
        if (this.lostT >= 3) { this.end(false, 'The hostage wandered off - swap blown'); return; }
      } else this.lostT = Math.max(0, this.lostT - dt * 2);
      this.blip.x = this.exchange.x; this.blip.z = this.exchange.z; this.blip.color = '#3cdc5a';
      this.game.frameBlips.push(this.blip);
      if (dP < 6 && dH < 9) {
        this.phase = 'crate';
        this.showCrate();
        this.game.bus.emit('mission', { kind: 'checkpoint', id: 'hostage-swap-heist', text: 'Hostage delivered - take the crate' });
        this.game.hud.toast('EXCHANGE REACHED', 'Hold at the cash crate');
        return;
      }
      this.setHud(`ESCORT THE HOSTAGE - ${Math.ceil(this.timer)} s - keep them within 15 m`);
      if (this.timer <= 0) this.end(false, 'Out of time - the buyers walked');
      return;
    }

    if (this.phase === 'crate') {
      this.updateHostage(dt);
      this.timer -= dt;
      if (Math.hypot(p.x - this.exchange.x, p.z - this.exchange.z) < 3.5 && !this.game.player.vehicle) {
        (this.game as any).interact?.offer({
          id: 'hostage-swap-crate', x: this.exchange.x, y: this.groundY(this.exchange.x, this.exchange.z) + 1, z: this.exchange.z,
          r: 3.5, priority: 6, hold: HOLD_S,
          label: `Take the cash crate - hold ${HOLD_S} s`,
          act: () => this.takeCrate(),
        });
      }
      this.blip.x = this.exchange.x; this.blip.z = this.exchange.z; this.blip.color = '#ffd23f';
      this.game.frameBlips.push(this.blip);
      this.setHud(`TAKE THE CASH CRATE - ${Math.ceil(this.timer)} s`);
      if (this.timer <= 0) this.end(false, 'Out of time - the buyers walked');
      return;
    }

    if (this.phase === 'escape') {
      this.timer -= dt;
      this.updateHostage(dt);
      for (const c of this.cops) this.steerCop(c, dt);
      const boating = !!(this.game as any).boating;
      const dBoat = Math.hypot(p.x - this.boatPt.x, p.z - this.boatPt.z);
      if (boating && dBoat < 16) { this.end(true, ''); return; }
      let boxed = false;
      for (const c of this.cops) {
        if (!c.destroyed && Math.hypot(c.position.x - this.boatPt.x, c.position.z - this.boatPt.z) < 6) boxed = true;
      }
      if (boxed) {
        this.boxT += dt;
        if (this.boxT >= 1.5) { this.end(false, 'Cop cars boxed the boat'); return; }
      } else this.boxT = Math.max(0, this.boxT - dt * 2);
      this.blip.x = this.boatPt.x; this.blip.z = this.boatPt.z; this.blip.color = '#ff5a3c';
      this.game.frameBlips.push(this.blip);
      this.setHud(`ESCAPE BY BOAT - ${Math.ceil(this.timer)} s${boxed ? ' - COPS BOXING THE BOAT!' : ''}`);
      if (this.timer <= 0) this.end(false, 'Out of time - the boat left');
      void tod;
    }
  }

  dispose() {
    this.disposed = true;
    this.removeHostage();
    this.removeCrate();
    this.clearCops();
    this.ring?.remove();
    this.ring = null;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    delete (this.game as any).hostageSwapHeist;
  }
}
