import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 475, CZ = -1090;
const NEAR = 300;
const NEED = 5;
const RUN_SECS = 360;
const DENSE = 4;
const OPEN_H = 19, CLOSE_H = 24;

interface CrowdPed { m: CharacterModel; x: number; z: number; tx: number; tz: number; yaw: number; speed: number; active: boolean; }

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class NightMarketPickpocket implements System {
  static anchor = { x: CX, z: -1090, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff5a9e', size: 9 };
  private ring: InstHandle;
  private bulbs!: InstBatch;
  private crowd: CrowdPed[] = [];
  private mark: CharacterModel | null = null;
  private markX = CX + 4; private markZ = CZ - 4;
  private running = false;
  private picks = 0;
  private left = 0;
  private coolT = 0;
  private density = 0;
  private phase = 0;
  private acc = 0;
  private spot = 0;

  private static spots: { x: number; z: number }[] = [
    { x: CX + 4, z: CZ - 4 }, { x: CX - 5, z: CZ + 3 }, { x: CX + 8, z: CZ + 4 },
    { x: CX - 8, z: CZ - 3 }, { x: CX + 1, z: CZ + 7 }, { x: CX + 6, z: CZ - 8 },
  ];

  constructor(private game: Game) {
    (game as any).nightMarketPickpocket = this;
    this.group.name = 'night-market-pickpocket';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.makePeople();
    this.ring = inst.add('ring', { x: this.markX, y: this.gy(this.markX, this.markZ) + 0.06, z: this.markZ, scale: 1.6, color: 0xff5a9e, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 53.2;
  }

  private build() {
    const y0 = this.gy(CX, CZ);
    // Stall row on the east slope, 12 m off the ridge track, plus helpers.
    props.add(this.group, 'stall', { x: CX - 6, y: this.gy(CX - 6, CZ), z: CZ - 5, rotY: 0.25, text: 'NOODLES', color: 0xff8a3c });
    props.add(this.group, 'stall', { x: CX + 1, y: this.gy(CX + 1, CZ), z: CZ - 6, rotY: -0.15, text: 'SPICES', color: 0x2f8f5b });
    props.add(this.group, 'stall', { x: CX + 8, y: this.gy(CX + 8, CZ), z: CZ - 5, rotY: 0.1, text: 'TEA & TOYS', color: 0xff5a9e });
    props.add(this.group, 'stall', { x: CX - 3, y: this.gy(CX - 3, CZ + 8), z: CZ + 8, rotY: Math.PI - 0.2, text: 'LANTERNS', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: CX + 2, y: this.gy(CX + 2, CZ - 7) + 4.2, z: CZ - 7, text: 'MARKET', color: 0xff5a9e });
    props.add(this.group, 'lamp', { x: CX - 9, y: this.gy(CX - 9, CZ), z: CZ + 2 });
    props.add(this.group, 'lamp', { x: CX + 11, y: this.gy(CX + 11, CZ), z: CZ + 1 });
    props.add(this.group, 'floodlight', { x: CX - 11, y: this.gy(CX - 11, CZ), z: CZ - 8, rotY: 0.6 });
    props.add(this.group, 'crates', { x: CX - 10, y: this.gy(CX - 10, CZ - 2), z: CZ - 2, rotY: 0.4 });
    props.add(this.group, 'cart', { x: CX + 12, y: this.gy(CX + 12, CZ + 5), z: CZ + 5, rotY: -0.5 });
    props.add(this.group, 'bench', { x: CX - 4, y: this.gy(CX - 4, CZ + 11), z: CZ + 11, rotY: 0.1 });
    props.add(this.group, 'barrels', { x: CX + 13, y: this.gy(CX + 13, CZ - 4), z: CZ - 4, rotY: 0.3 });
    // One SharedInst batch of warm stall bulbs (R3).
    this.bulbs = inst.batch('orb', 8, { owner: this.group, base: _m.makeScale(0.18, 0.18, 0.18) });
    const spots = [[-6, -3.4], [1, -4.4], [8, -3.4], [-3, 6.4], [-9, 2], [11, 1], [-11, -8], [12, 5]] as const;
    for (let i = 0; i < spots.length; i++) {
      const x = CX + spots[i][0], z = CZ + spots[i][1];
      _m.makeTranslation(x, this.gy(x, z) + 3.1, z);
      this.bulbs.setMatrixAt(i, _m);
      _c.setHex(i % 2 ? 0xffd23f : 0xff8ab0);
      this.bulbs.setColorAt(i, _c);
    }
    this.bulbs.instanceMatrix.needsUpdate = true;
    void y0;
  }

  private makePeople() {
    for (let i = 0; i < 12; i++) {
      const female = i % 2 === 1;
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', female, () => 0.15 + i * 0.07));
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      const x = CX + (Math.random() * 26 - 13), z = CZ + (Math.random() * 18 - 9);
      this.crowd.push({ m, x, z, tx: x, tz: z, yaw: Math.random() * Math.PI * 2, speed: 1.1 + Math.random() * 0.7, active: true });
      m.object.position.set(x, this.gy(x, z), z);
    }
    this.mark = new CharacterModel(MODELS.man);
    this.mark.applyLook(randomLook('worker', false, () => 0.42));
    this.mark.whenReady.then(() => this.mark?.play('idle', 0)).catch(() => {});
    this.group.add(this.mark.object);
    this.mark.object.position.set(this.markX, this.gy(this.markX, this.markZ), this.markZ);
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  start() {
    if (this.disposed || this.running) return;
    this.running = true; this.picks = 0; this.left = RUN_SECS; this.coolT = 0; this.spot = 0; this.density = 0;
    this.placeMark();
    this.game.bus.emit('mission', { kind: 'start', id: 'night-market-pickpocket', text: 'Pick 5 pockets in the crowd' });
    this.game.hud.toast('NIGHT MARKET', 'Wait for the crowd, then pick pockets');
    this.setHud(`PICK 0/${NEED} - crowd is your cover`);
  }

  stop() {
    if (!this.running) { this.setHud(''); return; }
    this.running = false;
    this.game.bus.emit('mission', { kind: 'abandon', id: 'night-market-pickpocket' });
    this.setHud('');
    this.ring.setVisible(false);
  }

  busy(): boolean { return this.running; }

  private placeMark() {
    const s = NightMarketPickpocket.spots[this.spot % NightMarketPickpocket.spots.length];
    this.markX = s.x; this.markZ = s.z;
    if (this.mark) { this.mark.object.position.set(s.x, this.gy(s.x, s.z), s.z); this.mark.object.rotation.y = Math.random() * Math.PI * 2; this.mark.play('idle', 0.1); }
    this.ring.set(this.markX, this.gy(this.markX, this.markZ) + 0.06, this.markZ, 1.6);
    this.ring.setColor(this.density >= DENSE ? 0x3cdc5a : 0xff5a9e);
    this.ring.setVisible(true);
  }

  private doPick() {
    if (!this.running || this.coolT > 0) return;
    if (this.density >= DENSE) {
      this.picks++;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
      if (this.picks >= NEED) {
        this.running = false;
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'night market pickpocket' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'night-market-pickpocket' });
        this.game.hud.toast('CLEAN HANDS', `5 pockets - +${PAY.gig} dollars`);
        this.setHud(''); this.ring.setVisible(false);
        return;
      }
      this.spot++;
      this.placeMark();
      this.setHud(`PICK ${this.picks}/${NEED} - ${Math.ceil(this.left / 60)} min left`);
    } else {
      this.coolT = 10;
      this.game.wanted.addHeat(10);
      this.game.bus.emit('crime', { kind: 'thin-crowd-pick', heat: 0, position: this.game.player.position.clone() });
      this.game.hud.toast('SEEN!', 'Thin crowd - 10 heat, lay low 10 s');
      this.setHud(`SEEN! ${this.picks}/${NEED} - lay low`);
    }
  }

  private refreshDensity() {
    let n = 0;
    for (const c of this.crowd) if (c.active && (c.x - this.markX) ** 2 + (c.z - this.markZ) ** 2 < 81) n++;
    try {
      const peds: { position?: THREE.Vector3 }[] = (this.game as any).pedestrians?.peds ?? [];
      for (let i = 0; i < peds.length; i++) {
        const p = peds[i]?.position; if (!p) continue;
        if ((p.x - this.markX) ** 2 + (p.z - this.markZ) ** 2 < 81) n++;
      }
    } catch { /* city peds optional */ }
    this.density = n;
    if (this.running) {
      this.ring.setColor(n >= DENSE ? 0x3cdc5a : 0xffc833);
      this.setHud(n >= DENSE ? `PICK ${this.picks}/${NEED} - crowd thick, pick now` : `PICK ${this.picks}/${NEED} - crowd ${n}, wait for ${DENSE}+`);
    }
  }

  private stepCrowd(dt: number) {
    this.phase += dt * 0.09;
    const thick = 0.5 + 0.5 * Math.sin(this.phase) * Math.cos(this.phase * 0.37 + 1.3);
    const want = Math.round(3 + 9 * thick);
    for (let i = 0; i < this.crowd.length; i++) {
      const c = this.crowd[i];
      c.active = i < want;
      c.m.object.visible = c.active;
      if (!c.active) continue;
      const dx = c.tx - c.x, dz = c.tz - c.z, d = Math.hypot(dx, dz);
      if (d < 1.2) {
        const a = Math.random() * Math.PI * 2, r = 4 + Math.random() * 9;
        c.tx = CX + Math.cos(a) * r; c.tz = CZ + Math.sin(a) * r * 0.65;
      } else {
        const wantYaw = Math.atan2(dx, dz);
        c.yaw += Math.atan2(Math.sin(wantYaw - c.yaw), Math.cos(wantYaw - c.yaw)) * Math.min(1, dt * 4);
        c.x += Math.sin(c.yaw) * c.speed * dt; c.z += Math.cos(c.yaw) * c.speed * dt;
        c.m.locomote(c.speed);
      }
      c.m.object.position.set(c.x, this.gy(c.x, c.z), c.z);
      c.m.object.rotation.y = c.yaw;
      c.m.update(dt);
    }
    if (this.mark) {
      this.mark.object.position.set(this.markX, this.gy(this.markX, this.markZ), this.markZ);
      this.mark.update(dt);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    if (dx * dx + dz * dz < 160 * 160) this.stepCrowd(d);

    if (this.coolT > 0) this.coolT -= d;
    if (this.running) {
      this.left -= d;
      if (this.left <= 0) {
        this.running = false;
        this.game.bus.emit('mission', { kind: 'fail', id: 'night-market-pickpocket' });
        this.game.hud.toast('CROWD THINNED OUT', `Only ${this.picks} of ${NEED} pockets`);
        this.setHud(''); this.ring.setVisible(false);
      } else {
        this.acc += d;
        if (this.acc >= 1) { this.acc = 0; this.refreshDensity(); }
      }
    }

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const nearStall = onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49;
    const nearMark = onFoot && (p.x - this.markX) ** 2 + (p.z - this.markZ) ** 2 < 16;
    if (this.open() && (this.running || nearStall) && dx * dx + dz * dz < 150 * 150) this.game.frameBlips.push(this.blip);
    if (this.running) {
      if (nearMark && onFoot) {
        (this.game as any).interact?.offer({
          id: 'night-market-pickpocket-pick', x: this.markX, y: this.gy(this.markX, this.markZ) + 1, z: this.markZ, r: 4, priority: 3,
          label: this.coolT > 0 ? `Seen - lay low ${Math.ceil(this.coolT)}s` : this.density >= DENSE ? 'Pick pocket - crowd thick!' : `Pick pocket - crowd ${this.density}, wait...`,
          act: () => this.doPick(),
        });
      }
    } else if (nearStall && this.open()) {
      (this.game as any).interact?.offer({
        id: 'night-market-pickpocket-start', x: CX, y: this.gy(CX, CZ) + 1, z: CZ, r: 4, priority: 3,
        label: `Work the crowd - 5 pockets, ${PAY.gig} dollars`,
        act: () => this.start(),
      });
    } else if (nearStall && !this.open()) {
      this.setHud(`Market opens 19:00 - crowd cover, 5 pockets for ${PAY.gig} dollars`);
    } else if (!this.running) this.setHud('');
  }

  debug() {
    return { active: this.running, visible: this.group.visible, picks: this.picks, density: this.density, open: this.open(), crowd: this.crowd.filter((c) => c.active).length };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    this.bulbs.dispose();
    this.hud?.remove();
    delete (this.game as any).nightMarketPickpocket;
  }
}
