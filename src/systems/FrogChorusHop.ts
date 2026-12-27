import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -900, CZ = -1200;
const NEAR = 300;
const OPEN_H = 18, CLOSE_H = 22;
const TIME_LIMIT = 300;
const CHORUSES = 4;
const FROGS = 12;
const POND_R = 4.5;
const STALL = { x: -888, z: -1200 };
const SPAWN = { x: -922, z: -1206 };
const HOME = { x: CX, z: CZ };

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _up = new THREE.Vector3(0, 1, 0);
const _c = new THREE.Color();

interface Frog {
  leader: boolean;
  x: number; z: number; yaw: number;
  sx: number; sz: number;
  bob: number; fleeT: number; chaseCd: number; arrived: boolean;
}

function heightAt(game: Game, x: number, z: number): number {
  try {
    const y = game.city?.heightAt?.(x, z);
    if (typeof y === 'number' && Number.isFinite(y)) return y;
  } catch { /* flat fallback */ }
  return 0;
}

export class FrogChorusHop implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private frogs: Frog[] = [];
  private batch: InstBatch | null = null;
  private pondRing: InstHandle | null = null;
  private blip = { x: HOME.x, z: HOME.z, color: '#7dff5a', size: 8 };
  private disposed = false;
  private running = false;
  private chorus = 0;
  private elapsed = 0;
  private between = 0;
  private leaderActive = false;
  private grace = 0;
  private scatterT = 0;
  private acc = 0;
  private lastHud = '';
  private hud: HTMLDivElement | null = null;
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).frogChorusHop = this;
    this.group.name = 'frog-chorus-hop';
    game.gfx.scene.add(this.group);
    this.build();
    this.makeFrogKind();
    this.batch = inst.batch('frog-chorus-frog', FROGS, { owner: this.group });
    this.batch.count = FROGS;
    this.batch.visible = true;
    this.pondRing = inst.add('ring', { x: HOME.x, y: heightAt(this.game, HOME.x, HOME.z) + 0.12, z: HOME.z, scale: POND_R, color: 0x7dff5a, owner: this.group });
    this.spawnChorus();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#c8ff9e;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* HUD may be absent */ }
  }

  private build() {
    const stallY = heightAt(this.game, STALL.x, STALL.z);
    props.add(this.group, 'stall', { x: STALL.x, y: stallY, z: STALL.z, rotY: 0.2, text: 'FROGS', color: 0x3fae4a });
    props.add(this.group, 'neon', { x: STALL.x, y: stallY + 4.2, z: STALL.z - 0.6, text: 'FROGS', color: 0x7dff5a });
    props.add(this.group, 'lamp', { x: STALL.x - 2, y: heightAt(this.game, STALL.x - 2, STALL.z + 4), z: STALL.z + 4, color: 0xffd98a });
    props.add(this.group, 'crates', { x: STALL.x + 4, y: heightAt(this.game, STALL.x + 4, STALL.z + 2), z: STALL.z + 2, rotY: -0.3, color: 0x6b8f3a });
    props.add(this.group, 'barrels', { x: STALL.x + 4, y: heightAt(this.game, STALL.x + 4, STALL.z - 3), z: STALL.z - 3, rotY: 0.4, color: 0x3f7a44 });
    props.add(this.group, 'bench', { x: STALL.x - 5, y: heightAt(this.game, STALL.x - 5, STALL.z - 4), z: STALL.z - 4, rotY: 0.5, color: 0x8a6a40 });
    this.buildPond();
  }

  private buildPond() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const x = HOME.x + Math.cos(a) * POND_R, z = HOME.z + Math.sin(a) * POND_R;
      const pad = new THREE.CylinderGeometry(0.7, 0.7, 0.08, 10);
      pad.translate(x, heightAt(this.game, x, z) + 0.08, z);
      parts.push(pad.toNonIndexed());
      const reed = new THREE.BoxGeometry(0.08, 1.6, 0.08).toNonIndexed();
      reed.translate(x + Math.cos(a) * 0.5, heightAt(this.game, x, z) + 0.8, z + Math.sin(a) * 0.5);
      parts.push(reed);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x3f8f3a, roughness: 0.8 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private makeFrogKind() {
    if (inst.hasKind('frog-chorus-frog')) return;
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.SphereGeometry(0.3, 10, 8);
    body.scale(1, 0.65, 1.25); body.translate(0, 0.2, 0);
    parts.push(body.toNonIndexed());
    const head = new THREE.SphereGeometry(0.2, 10, 8);
    head.translate(0, 0.34, 0.32);
    parts.push(head.toNonIndexed());
    for (const sx of [-1, 1]) {
      const eye = new THREE.SphereGeometry(0.08, 8, 6);
      eye.translate(sx * 0.11, 0.52, 0.36);
      parts.push(eye.toNonIndexed());
      const leg = new THREE.BoxGeometry(0.12, 0.14, 0.3).toNonIndexed();
      leg.translate(sx * 0.3, 0.08, -0.18);
      parts.push(leg);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    inst.defineKind('frog-chorus-frog', geo, mats.std({ color: 0xffffff, roughness: 0.6 }));
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.running; }
  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      chorus: this.chorus + 1,
      remaining: Math.max(0, Math.ceil(TIME_LIMIT - this.elapsed)),
      frogs: this.frogs.length,
      leaderActive: this.leaderActive,
      scatter: this.scatterT > 0,
    };
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  start() { void this.startChorus(true); }
  stop() { this.endChorus(false); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private async startChorus(skipTalk = false) {
    if (this.running || this.disposed) return;
    if (!skipTalk) {
      const dialogue = (this.game as any).dialogue;
      if (dialogue && typeof dialogue.play === 'function') {
        try {
          const pick = await dialogue.play([
            { who: 'Warden', text: 'The leader croaks, the chorus follows. Croak it near the pond and escort it home.' },
            { who: 'player', text: 'What if I chase a follower?', choice: [{ label: 'Ten seconds off', value: 'yes' }, { label: 'Not tonight', value: 'no' }] },
          ]);
          if (this.disposed || pick === 'no') return;
        } catch { /* talk is optional: start anyway */ }
      }
    }
    this.running = true;
    this.chorus = 0;
    this.elapsed = 0;
    this.between = 0;
    this.leaderActive = false;
    this.grace = 0;
    this.scatterT = 0;
    this.spawnChorus();
    this.game.bus.emit('mission', { kind: 'start', id: 'frog-chorus-hop', text: 'Bring 4 frog choruses home' });
    this.game.hud.toast('FROG CHORUS', 'Croak the leader - the chorus follows');
  }

  private spawnChorus() {
    this.frogs.length = 0;
    for (let i = 0; i < FROGS; i++) {
      const a = (i / FROGS) * Math.PI * 2 + (this.chorus * 0.6);
      const r = i === 0 ? 0 : 2.2 + (i % 3) * 0.9;
      const x = SPAWN.x + Math.cos(a) * r, z = SPAWN.z + Math.sin(a) * r;
      this.frogs.push({
        leader: i === 0, x, z, yaw: a, sx: x, sz: z,
        bob: i * 0.8, fleeT: 0, chaseCd: 0, arrived: false,
      });
    }
    if (this.batch) {
      this.batch.count = FROGS;
      this.batch.visible = true;
      for (let i = 0; i < FROGS; i++) {
        this.batch.setColorAt(i, _c.setHex(i === 0 ? 0xd8ff3c : (i % 3 === 0 ? 0x2f9e44 : 0x57c24d)));
      }
    }
  }

  private endChorus(won: boolean) {
    if (!this.running) return;
    this.running = false;
    this.leaderActive = false;
    this.scatterT = 0;
    this.setHud('');
    if (this.disposed) return;
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'frog chorus' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'frog-chorus-hop' });
      this.game.hud.toast('CHORUS HOME', `+${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'frog-chorus-hop' });
      this.game.hud.toast('TIME UP', 'The frogs went quiet');
    }
  }

  private croak() {
    if (!this.running || this.scatterT > 0 || this.disposed) return;
    const p = this.game.player.position;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.6, position: _p.set(p.x, p.y + 1, p.z) });
    if (!this.leaderActive) {
      this.leaderActive = true;
      this.game.hud.toast('CROAK!', 'The chorus follows the leader');
    }
    this.grace = 5;
  }

  private scatter(kind: 'leader' | 'follower', f: Frog) {
    if (this.scatterT > 0) return;
    this.elapsed += 10;
    this.scatterT = 3;
    this.leaderActive = false;
    this.grace = 0;
    for (const frog of this.frogs) if (!frog.arrived) frog.fleeT = 2.5;
    (this.game as any).pedestrians?.scare?.(_p.set(f.x, 1, f.z), 12);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/back_003.ogg', { volume: 0.6, position: _p.set(f.x, 1, f.z) });
    this.game.hud.toast(kind === 'leader' ? 'LEADER SCATTERED' : 'FOLLOWER CHASED', '+10 seconds');
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz <= NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const player = this.game.player;
    const onFoot = !player.vehicle && !this.game.dead;
    const pp = player.position;

    if (!this.running && this.open() && onFoot &&
      (pp.x - STALL.x) ** 2 + (pp.z - STALL.z) ** 2 < 64) {
      (this.game as any).interact?.offer({
        id: 'frog-chorus-start', x: STALL.x, y: 1, z: STALL.z, r: 4, priority: 3,
        label: `Lead the frog chorus - ${PAY.gig} dollars`,
        act: () => { void this.startChorus(); },
      });
    }

    if (this.running) {
      this.elapsed += d;
      if (this.elapsed >= TIME_LIMIT) { this.endChorus(false); return; }
      if (this.grace > 0) this.grace -= d;
      if (this.scatterT > 0) this.scatterT -= d;

      if (this.between > 0) {
        this.between -= d;
        if (this.between <= 0) this.spawnChorus();
      } else {
        const lead = this.frogs[0];
        if (lead && onFoot && (pp.x - lead.x) ** 2 + (pp.z - lead.z) ** 2 < 49) {
          (this.game as any).interact?.offer({
            id: 'frog-chorus-croak', x: lead.x, y: 1, z: lead.z, r: 4, priority: 4,
            label: this.leaderActive ? 'Croak the leader again' : 'Croak the leader',
            act: () => this.croak(),
          });
        }
        this.stepFrogs(d, true);
        this.checkChorus();
      }

      this.acc += d;
      if (this.acc >= 0.1) {
        this.acc = 0;
        this.leaderCheck();
      }
      this.setHud(`CHORUS ${this.chorus + 1}/4 - ${Math.max(0, Math.ceil(TIME_LIMIT - this.elapsed))}s left - croak the leader`);
      this.game.frameBlips.push(this.blip);
    } else {
      this.setHud('');
      this.stepFrogs(d, false);
      if (this.open()) this.game.frameBlips.push(this.blip);
    }
  }

  private leaderCheck() {
    if (!this.running || this.between > 0 || this.scatterT > 0 || !this.frogs.length) return;
    const pp = this.game.player.position;
    const lead = this.frogs[0];
    if ((pp.x - lead.x) ** 2 + (pp.z - lead.z) ** 2 < 4.84 && this.grace <= 0 && !lead.arrived) {
      this.scatter('leader', lead);
      return;
    }
    for (const f of this.frogs) {
      if (f.leader || f.arrived) continue;
      if (f.chaseCd > 0) continue;
      if ((pp.x - f.x) ** 2 + (pp.z - f.z) ** 2 < 4.84) {
        f.chaseCd = 6;
        this.scatter('follower', f);
        return;
      }
    }
  }

  private checkChorus() {
    if (!this.frogs.length || !this.frogs.every((f) => f.arrived)) return;
    this.chorus++;
    if (this.chorus >= CHORUSES) { this.endChorus(true); return; }
    this.leaderActive = false;
    this.between = 1.5;
    this.game.hud.toast(`CHORUS ${this.chorus} HOME`, 'Next chorus croaking');
  }

  private stepFrogs(d: number, running: boolean) {
    const pp = this.game.player.position;
    const lead = this.frogs[0];
    for (let i = 0; i < this.frogs.length; i++) {
      const f = this.frogs[i];
      if (f.chaseCd > 0) f.chaseCd -= d;
      let tx = f.sx, tz = f.sz, speed = 0;
      if (f.arrived) {
        tx = f.x; tz = f.z;
      } else if (f.fleeT > 0) {
        f.fleeT -= d;
        const ax = f.x - pp.x, az = f.z - pp.z;
        const len = Math.hypot(ax, az) || 1;
        tx = f.x + (ax / len) * 5; tz = f.z + (az / len) * 5; speed = 4.6;
      } else if (running && this.leaderActive && lead) {
        if (f.leader) {
          if ((pp.x - lead.x) ** 2 + (pp.z - lead.z) ** 2 < 900) {
            tx = HOME.x; tz = HOME.z; speed = 3.3;
          }
        } else {
          const a = i * 2.399 + this.game.time * 0.12;
          tx = lead.x + Math.cos(a) * 1.8; tz = lead.z + Math.sin(a) * 1.8;
          speed = 4.0;
        }
      } else {
        tx = f.sx + Math.cos(this.game.time * 0.25 + i * 1.3) * 0.8;
        tz = f.sz + Math.sin(this.game.time * 0.25 + i * 1.3) * 0.8;
        speed = 0.5;
      }
      const mx = tx - f.x, mz = tz - f.z;
      const dist = Math.hypot(mx, mz);
      if (dist > 0.2 && speed > 0) {
        const step = Math.min(dist, speed * d);
        f.x += (mx / dist) * step;
        f.z += (mz / dist) * step;
        f.yaw = Math.atan2(mx, mz);
        f.bob += d * 8;
      }
      if (running && this.leaderActive && (f.x - HOME.x) ** 2 + (f.z - HOME.z) ** 2 < POND_R * POND_R && dist < 0.6) {
        f.arrived = true;
      }
    }
    if (!this.batch) return;
    for (let i = 0; i < this.frogs.length; i++) {
      const f = this.frogs[i];
      const moving = Math.abs(Math.sin(f.bob)) > 0.01;
      const y = heightAt(this.game, f.x, f.z) + 0.02 + (moving && !f.arrived ? Math.abs(Math.sin(f.bob)) * 0.22 : 0);
      _q.setFromAxisAngle(_up, f.yaw);
      _p.set(f.x, y, f.z);
      _s.setScalar(f.leader ? 1.35 : 1);
      _m.compose(_p, _q, _s);
      this.batch.setMatrixAt(i, _m);
    }
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.hud?.remove();
    this.pondRing?.remove();
    this.pondRing = null;
    this.batch?.dispose();
    this.batch = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    delete (this.game as any).frogChorusHop;
  }
}
