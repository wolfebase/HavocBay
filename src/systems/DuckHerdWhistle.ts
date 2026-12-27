import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -300, CZ = -1000;
const NEAR = 300;
const OPEN_H = 9, CLOSE_H = 17;
const TIME_LIMIT = 300;
const FLOCKS = 4;
const PER_KIND = 6;
const PEN_R = 4.2;
const WHISTLE_RANGE = 26;
const SCATTER_TIME = 3.5;

const MALLARD: { x: number; z: number } = { x: -315, z: -994 };
const RUNNER: { x: number; z: number } = { x: -285, z: -1006 };
const SPAWN: { x: number; z: number } = { x: -300, z: -1006 };

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _up = new THREE.Vector3(0, 1, 0);
const _c = new THREE.Color();

type DuckState = 'idle' | 'follow' | 'penned' | 'scatter';

interface Duck {
  kind: 0 | 1;
  x: number; z: number; yaw: number;
  state: DuckState;
  slot: number;
  bob: number;
  scatter: number;
}

function heightAt(game: Game, x: number, z: number): number {
  try {
    const y = game.city?.heightAt?.(x, z);
    if (typeof y === 'number' && Number.isFinite(y)) return y;
  } catch { /* flat fallback */ }
  return 50;
}

export class DuckHerdWhistle implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private ducks: Duck[] = [];
  private batch: InstBatch | null = null;
  private penRing: InstHandle | null = null;
  private blip = { x: CX, z: CZ, color: '#7ee6ff', size: 8 };
  private disposed = false;
  private running = false;
  private between = 0;
  private flock = 0;
  private elapsed = 0;
  private herdX = SPAWN.x;
  private herdZ = SPAWN.z;
  private herdPhase = 0;
  private lastRingPen: 0 | 1 = 0;
  private acc = 0;
  private lastHud = '';
  private hud: HTMLDivElement | null = null;
  private built = false;

  constructor(private game: Game) {
    (game as any).duckHerdWhistle = this;
    this.group.name = 'duck-herd-whistle';
    game.gfx.scene.add(this.group);
    this.build();
    this.makeDuckKind();
    this.batch = inst.batch('duck-herd-duck', PER_KIND * 2, { owner: this.group });
    this.batch.count = 0;
    this.batch.visible = false;
    this.penRing = inst.add('ring', { x: MALLARD.x, y: heightAt(this.game, MALLARD.x, MALLARD.z) + 0.1, z: MALLARD.z, scale: PEN_R, color: 0x35e0ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* HUD may be absent */ }
  }

  private build() {
    if (this.built) return;
    this.built = true;
    const y = heightAt(this.game, CX, CZ);
    props.add(this.group, 'stall', { x: CX - 3, z: CZ + 3, rotY: 0.15, text: 'DUCKS', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX + 4, z: CZ + 4, rotY: -0.3, color: 0xd8a24a });
    props.add(this.group, 'neon', { x: CX - 3, y: y + 4.2, z: CZ + 2.2, text: 'DUCKS', color: 0x35e0ff });
    props.add(this.group, 'bench', { x: CX + 6, z: CZ - 3, rotY: 0.4, color: 0x8a6a40 });
    props.add(this.group, 'lamp', { x: CX + 7, z: CZ + 3, color: 0xffd98a });
    this.buildPen(MALLARD.x, MALLARD.z, 0x2f9fd8);
    this.buildPen(RUNNER.x, RUNNER.z, 0xffc93c);
    const parts: THREE.BufferGeometry[] = [];
    const post = (x: number, z: number) => {
      const g = new THREE.BoxGeometry(0.18, 1.1, 0.18).toNonIndexed();
      g.translate(x, heightAt(this.game, x, z) + 0.55, z);
      parts.push(g);
    };
    for (let i = 0; i < 5; i++) { post(CX - 9 + i * 4.5, CZ - 7); post(CX - 9 + i * 4.5, CZ - 1.5); }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x6b4a2a, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private buildPen(x: number, z: number, accent: number) {
    const parts: THREE.BufferGeometry[] = [];
    const post = (px: number, pz: number) => {
      const g = new THREE.BoxGeometry(0.16, 1.0, 0.16).toNonIndexed();
      g.translate(px, heightAt(this.game, px, pz) + 0.5, pz);
      parts.push(g);
    };
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      post(x + Math.cos(a) * PEN_R, z + Math.sin(a) * PEN_R);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: accent, roughness: 0.6 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private makeDuckKind() {
    if ((inst as any).kinds?.has?.('duck-herd-duck')) return;
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.SphereGeometry(0.34, 10, 8);
    body.scale(1.25, 0.75, 0.95);
    body.translate(0, 0.32, 0);
    parts.push(body.toNonIndexed());
    const head = new THREE.SphereGeometry(0.17, 10, 8);
    head.translate(0.38, 0.62, 0);
    parts.push(head.toNonIndexed());
    const beak = new THREE.ConeGeometry(0.09, 0.22, 8);
    beak.rotateZ(-Math.PI / 2);
    beak.translate(0.58, 0.6, 0);
    parts.push(beak.toNonIndexed());
    const tail = new THREE.ConeGeometry(0.13, 0.3, 8);
    tail.rotateZ(Math.PI / 2.4);
    tail.translate(-0.48, 0.42, 0);
    parts.push(tail.toNonIndexed());
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    inst.defineKind('duck-herd-duck', geo, mats.std({ color: 0xffffff, roughness: 0.75 }));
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
      flock: this.flock,
      following: this.ducks.filter((d) => d.state === 'follow').length,
      scattered: this.ducks.filter((d) => d.state === 'scatter').length,
      penned: this.ducks.filter((d) => d.state === 'penned').length,
      herd: { x: Math.round(this.herdX), z: Math.round(this.herdZ) },
      remaining: Math.max(0, Math.ceil(TIME_LIMIT - this.elapsed)),
      scatter: this.ducks.some((d) => d.state === 'scatter'),
    };
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private async startHerd() {
    if (this.running || this.disposed) return;
    const dialogue = (this.game as any).dialogue;
    if (dialogue && typeof dialogue.play === 'function') {
      try {
        const pick = await dialogue.play([
          { who: 'Keeper', text: 'Low whistle calls them in, high whistle scatters them. Stand between the herd and its pen, then pitch them in.' },
          { who: 'player', text: 'What if I pitch it wrong?', choice: [{ label: 'They split up', value: 'yes' }, { label: 'Not today', value: 'no' }] },
        ]);
        if (this.disposed || pick === 'no') return;
      } catch { /* talk is optional: start anyway */ }
    }
    this.running = true;
    this.flock = 0;
    this.elapsed = 0;
    this.spawnFlock();
    this.game.bus.emit('mission', { kind: 'start', id: 'duck-herd-whistle', text: 'Pen 4 flocks of ducks' });
    this.game.hud.toast('DUCK HERD', 'Low calls them in, high scatters them');
  }

  private spawnFlock() {
    this.ducks.length = 0;
    this.herdX = SPAWN.x;
    this.herdZ = SPAWN.z;
    this.herdPhase = 0;
    for (let k = 0 as 0 | 1; k <= 1; k = (k + 1) as 0 | 1) {
      for (let i = 0; i < PER_KIND; i++) {
        const a = (i / PER_KIND) * Math.PI * 2 + k * 0.5;
        this.ducks.push({
          kind: k,
          x: SPAWN.x + Math.cos(a) * (2 + (i % 2)),
          z: SPAWN.z + Math.sin(a) * (2 + (i % 2)),
          yaw: a,
          state: 'idle',
          slot: i,
          bob: i * 0.7,
          scatter: 0,
        });
      }
    }
    if (this.batch) {
      this.batch.count = this.ducks.length;
      this.batch.visible = true;
      for (let i = 0; i < this.ducks.length; i++) this.batch.setColorAt(i, _c.setHex(this.ducks[i].kind === 0 ? 0x9a5a2a : 0xececec));
    }
  }

  private endHerd(won: boolean) {
    if (!this.running) return;
    this.running = false;
    this.ducks.length = 0;
    if (this.batch) { this.batch.visible = false; this.batch.count = 0; }
    this.setHud('');
    if (this.disposed) return;
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'duck herd' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'duck-herd-whistle' });
      this.game.hud.toast('FLOCKS PENNED', `+${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'duck-herd-whistle' });
      this.game.hud.toast('TIME UP', 'The ducks wandered off');
    }
  }

  stop() { this.endHerd(false); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private whistle(low: boolean) {
    if (!this.running || this.between > 0 || this.disposed) return;
    const p = this.game.player.position;
    const range2 = WHISTLE_RANGE * WHISTLE_RANGE;
    let hit = 0;
    for (const d of this.ducks) {
      if (d.state === 'penned') continue;
      const dx = d.x - p.x, dz = d.z - p.z;
      if (dx * dx + dz * dz > range2) continue;   // out of earshot: keeps its old state, so a pitch splits the herd
      if (low) {
        if (d.state !== 'follow') { d.state = 'follow'; d.scatter = 0; hit++; }
      } else if (d.state !== 'scatter') {
        d.state = 'scatter'; d.scatter = SCATTER_TIME; hit++;   // high pitch breaks the follow and startles the idle
      }
    }
    (this.game as any).audio?.play(low ? '/assets/audio/kenney-interface-sounds/select_001.ogg' : '/assets/audio/kenney-interface-sounds/back_003.ogg', { volume: 0.55, position: _p.set(p.x, p.y + 1, p.z) });
    if (hit > 0) {
      this.game.hud.toast(low ? 'LOW WHISTLE' : 'HIGH WHISTLE', low ? `${hit} duck${hit > 1 ? 's' : ''} called in - lead them to their pen` : `${hit} duck${hit > 1 ? 's' : ''} scattered - low whistle to call them back`);
    } else {
      this.game.hud.toast('NO DUCKS HEARD IT', 'Get within earshot of the herd');
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) return;
    const d = Math.min(dt, 0.05);
    const player = this.game.player;
    const inRange = !player.vehicle && !this.game.dead &&
      (player.position.x - CX) ** 2 + (player.position.z - CZ) ** 2 < 64;

    if (!this.running && this.open() && inRange) {
      (this.game as any).interact?.offer({
        id: 'duck-herd-start', x: CX - 3, y: 1, z: CZ + 3, r: 4, priority: 3,
        label: `Whistle the ducks - ${PAY.gig} dollars`,
        act: () => { void this.startHerd(); },
      });
    }

    if (!this.running) { this.setHud(''); return; }
    this.elapsed += d;
    if (this.elapsed >= TIME_LIMIT) { this.endHerd(false); return; }

    if (this.between > 0) {
      this.between -= d;
      if (this.between <= 0) this.spawnFlock();
    } else {
      if (player.position && !player.vehicle) {
        (this.game as any).interact?.offer({
          id: 'duck-herd-low', x: player.position.x, y: 1, z: player.position.z, r: 4, priority: 4,
          label: 'Low whistle - call them in', act: () => this.whistle(true),
        });
        (this.game as any).interact?.offer({
          id: 'duck-herd-high', x: player.position.x, y: 1, z: player.position.z, r: 4, priority: 4,
          label: 'High whistle - scatter them', act: () => this.whistle(false),
        });
      }
      this.stepDucks(d);
    }

    this.acc += d;
    if (this.acc >= 1) {
      this.acc = 0;
      const mall = this.ducks.filter((x) => x.kind === 0 && x.state === 'penned').length;
      const run = this.ducks.filter((x) => x.kind === 1 && x.state === 'penned').length;
      const fol = this.ducks.filter((x) => x.state === 'follow').length;
      const scat = this.ducks.filter((x) => x.state === 'scatter').length;
      this.setHud(`DUCKS ${this.flock + 1}/4 - penned ${mall + run}/12 - ${Math.max(0, Math.ceil(TIME_LIMIT - this.elapsed))}s${fol ? ` - following ${fol}` : scat ? ' - scattered!' : ' - low whistle to call in'}`);
      if (this.ducks.length === PER_KIND * 2 && mall === PER_KIND && run === PER_KIND) {
        this.flock++;
        if (this.flock >= FLOCKS) { this.endHerd(true); return; }
        this.between = 1.5;
        this.game.hud.toast(`FLOCK ${this.flock} PENNED`, 'Next flock incoming');
      }
    }

    const wantRing: 0 | 1 = this.ducks.some((d) => d.kind === 1 && d.state === 'follow') && !this.ducks.some((d) => d.kind === 0 && d.state === 'follow') ? 1 : 0;
    if (wantRing !== this.lastRingPen) {
      this.lastRingPen = wantRing;
      const pen = wantRing === 0 ? MALLARD : RUNNER;
      this.penRing?.set(pen.x, heightAt(this.game, pen.x, pen.z) + 0.1, pen.z, PEN_R, 0);
    }
    this.game.frameBlips.push(this.blip);
  }

  private stepDucks(d: number) {
    const p = this.game.player.position;
    this.herdPhase += d * 0.12;
    this.herdX = SPAWN.x + Math.sin(this.herdPhase) * 6;
    this.herdZ = SPAWN.z + Math.cos(this.herdPhase * 0.8) * 5;
    for (let i = 0; i < this.ducks.length; i++) {
      const duck = this.ducks[i];
      if (duck.state === 'penned') continue;
      let tx = duck.x, tz = duck.z, speed = 0;
      if (duck.state === 'scatter') {
        duck.scatter -= d;
        if (duck.scatter <= 0) { duck.state = 'idle'; continue; }
        const ax = duck.x - p.x, az = duck.z - p.z;
        const len = Math.hypot(ax, az) || 1;
        tx = duck.x + (ax / len) * 6; tz = duck.z + (az / len) * 6; speed = 4.5;
      } else if (duck.state === 'follow') {
        const a = (duck.slot / PER_KIND) * Math.PI * 2 + this.game.time * 0.15;
        tx = p.x + Math.cos(a) * 2.2; tz = p.z + Math.sin(a) * 2.2; speed = duck.kind === 0 ? 4.6 : 5.0;
        const pen = duck.kind === 0 ? MALLARD : RUNNER;
        if ((p.x - pen.x) ** 2 + (p.z - pen.z) ** 2 < 49 && (duck.x - pen.x) ** 2 + (duck.z - pen.z) ** 2 < (PEN_R + 0.5) * (PEN_R + 0.5)) {
          duck.state = 'penned';
          duck.x = pen.x + Math.cos(duck.slot * 1.1) * 1.8;
          duck.z = pen.z + Math.sin(duck.slot * 1.1) * 1.8;
          continue;
        }
      } else {
        tx = this.herdX + Math.cos(duck.slot * 1.7 + this.game.time * 0.2) * 3;
        tz = this.herdZ + Math.sin(duck.slot * 1.7 + this.game.time * 0.2) * 3;
        speed = 0.9;
      }
      for (let j = 0; j < this.ducks.length; j++) {
        if (j === i) continue;
        const o = this.ducks[j];
        const sx = duck.x - o.x, sz = duck.z - o.z;
        if (sx * sx + sz * sz < 0.81 && sx * sx + sz * sz > 0.0001) { tx += sx * 1.5; tz += sz * 1.5; }
      }
      const mx = tx - duck.x, mz = tz - duck.z;
      const dist = Math.hypot(mx, mz);
      if (dist > 0.15 && speed > 0) {
        const step = Math.min(dist, speed * d);
        duck.x += (mx / dist) * step;
        duck.z += (mz / dist) * step;
        duck.yaw = Math.atan2(mx, mz);
      }
      duck.bob += d * (speed > 1 ? 9 : 2);
    }
    if (!this.batch) return;
    for (let i = 0; i < this.ducks.length; i++) {
      const duck = this.ducks[i];
      const y = heightAt(this.game, duck.x, duck.z) + 0.05 + (duck.state === 'penned' ? 0 : Math.abs(Math.sin(duck.bob)) * 0.04);
      _q.setFromAxisAngle(_up, duck.yaw);
      _p.set(duck.x, y, duck.z);
      _m.compose(_p, _q, _s);
      this.batch.setMatrixAt(i, _m);
    }
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.hud?.remove();
    this.penRing?.remove();
    this.batch?.dispose();
    this.batch = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) mesh.geometry.dispose();
    });
    delete (this.game as any).duckHerdWhistle;
  }
}
