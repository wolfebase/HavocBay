import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const ROAD_X = 328, SX = 340, SZ = -12; // road centre x=328; stall on the east pavement, 12 m off centre (old 317,41 was crowded)
const LANE_X = 340; // crowd lane runs north-south on the pavement, clear of the lanes (x 337+)
const NEAR = 300;
const OPEN_H = 12, CLOSE_H = 20;
const GOAL = 12, RUN_S = 180, MAX_PEDS = 16;
const LANE_HALF = 2.2; // |x - LANE_X| above this counts as parted
const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

interface CrowdPed {
  model: CharacterModel;
  hx: number; hz: number; // home in the knot
  x: number; z: number; // current
  tx: number; tz: number; // step-aside target
  t: number; // 0..1 step progress, -1 idle
  parted: boolean;
  boostUntil: number; // game.time until this ped still boosts neighbours
  road: boolean; // shoved into the road
  ringDirty: boolean;
}

export class MegaphoneCrowdPart implements System {
  static anchor = { x: SX, z: SZ, r: 140 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private rings: InstBatch | null = null;
  private blip: Blip = { x: SX, z: SZ, color: '#ffd23f', size: 10 };
  private peds: CrowdPed[] = [];
  private running = false;
  private cleared = 0;
  private timeLeft = 0;
  private shouts = 0;
  private shoutCd = 0;
  private waveAcc = 0;
  private pulse = 0; // shout ring expansion, 0..1
  private pulseX = SX; private pulseZ = SZ;
  private lastKey = '';
  private openPrev = false;
  private useCityPeds = false;

  constructor(private game: Game) {
    (game as any).megaphoneCrowdPart = this;
    this.group.name = 'megaphone-crowd-part';
    this.game.gfx.scene.add(this.group);
    // Verify the city crowd exists; gameplay uses the local 16-ped knot so the
    // wave is deterministic and dispose() leaves nothing behind in Pedestrians.
    this.useCityPeds = typeof (this.game as any).pedestrians?.spawnAt === 'function';
    this.build();
    this.buildCrowd();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stopRun('wiped out'); });
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private build() {
    props.add(this.group, 'stall', { x: SX, z: SZ, rotY: -Math.PI / 2, text: 'SHOUT\nGIG', color: 0xffd23f });
    props.add(this.group, 'neon', { x: SX - 0.8, y: 4.3, z: SZ, rotY: -Math.PI / 2, text: 'SHOUT', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: SX + 1, z: SZ - 7 });
    props.add(this.group, 'bench', { x: SX - 2, z: SZ - 7, rotY: -Math.PI / 2 });
    props.add(this.group, 'crates', { x: SX - 1.5, z: SZ - 7, rotY: 0.3, color: 0xc98a3a });
    props.add(this.group, 'cones', { x: SX - 1.5, z: SZ + 3, rotY: -Math.PI / 2, color: 0xff7722 });
    this.rings = inst.batch('ring', MAX_PEDS + 1, { owner: this.group, base: new THREE.Matrix4().makeScale(1, 1, 1) });
    for (let i = 0; i < MAX_PEDS; i++) this.setRing(i, this.peds[i]?.x ?? LANE_X, 0.05, this.peds[i]?.z ?? SZ, 1.1, 0x888888);
    this.setRing(MAX_PEDS, SX, 0.05, SZ, 0.5, 0xffd23f);
    this.rings.handles[MAX_PEDS].setVisible(false);
  }

  private buildCrowd() {
    // Dense knot: two columns straddling the lane, z 29..53.
    for (let i = 0; i < MAX_PEDS; i++) {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const x = LANE_X + (col === 0 ? -1.5 : 1.5) + ((i * 37) % 10 - 5) * 0.06;
      const z = SZ - 12 + row * 3.15 + ((i * 53) % 10 - 5) * 0.05;
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.07));
      m.object.position.set(x, 0, z);
      m.object.rotation.y = Math.atan2(LANE_X - x, SZ - z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.peds.push({ model: m, hx: x, hz: z, x, z, tx: x, tz: z, t: -1, parted: false, boostUntil: -1, road: false, ringDirty: true });
    }
  }

  busy(): boolean { return this.running; }

  private setRing(i: number, x: number, y: number, z: number, scale: number, hex: number) {
    if (!this.rings) return;
    _p.set(x, y, z); _s.set(scale, scale, scale); _q.identity();
    _m.compose(_p, _q, _s);
    this.rings.setMatrixAt(i, _m);
    this.rings.setColorAt(i, _c.setHex(hex));
  }

  private audio(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: { x: SX, y: 1, z: SZ } }); } catch { /* audio optional */ }
  }

  private startRun() {
    if (this.running || !this.open()) return;
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT', 'Step out to shout'); return; }
    this.running = true;
    this.cleared = 0; this.timeLeft = RUN_S; this.shouts = 0; this.shoutCd = 0; this.waveAcc = 0;
    for (const p of this.peds) {
      p.x = p.hx; p.z = p.hz; p.tx = p.hx; p.tz = p.hz; p.t = -1; p.parted = false; p.boostUntil = -1; p.road = false;
      p.model.object.position.set(p.hx, 0, p.hz);
      try { p.model.play('idle', 0.1); } catch { /* clip missing */ }
      p.ringDirty = true;
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'megaphone-crowd-part', text: `Clear a lane of ${GOAL} peds in ${RUN_S / 60} minutes` });
    this.game.hud.toast('MEGAPHONE GIG', `Shout a lane through ${GOAL} peds - side shouts chain best`);
    this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.4);
  }

  private stopRun(reason: string) {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'megaphone-crowd-part' });
    if (reason) this.game.hud.toast('GIG OVER', reason);
  }

  private win() {
    this.running = false;
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'megaphone crowd-part' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'megaphone-crowd-part' });
    this.game.hud.toast('LANE CLEARED!', `+${PAY.gig} dollars - the crowd parts like water`);
    this.audio('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
    for (const p of this.peds) { try { p.model.play('dance', 0.2); } catch { /* clip missing */ } }
    this.setHud('');
  }

  private shout() {
    if (!this.running || this.shoutCd > 0) return;
    const pp = this.game.player?.position;
    if (!pp) return;
    this.shoutCd = 1.2; this.shouts++;
    this.pulse = 1; this.pulseX = pp.x; this.pulseZ = pp.z;
    this.audio('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.5);
    // City crowd hears it too, if present (visual only; our knot is the game).
    try { (this.game as any).pedestrians?.scare?.(pp, 12); } catch { /* optional */ }
    const nearKnot: CrowdPed[] = [];
    for (const p of this.peds) {
      if (p.parted || p.t >= 0) continue;
      if ((p.x - pp.x) ** 2 + (p.z - pp.z) ** 2 < 12.25) nearKnot.push(p);
    }
    const dense = nearKnot.length >= 6; // shouting straight into a knot scatters it
    if (dense) {
      this.timeLeft -= 10;
      this.game.hud.toast('DENSE KNOT!', 'Shouting into the knot scatters peds - 10 seconds lost');
      this.audio('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
      for (let i = 0; i < 3 && nearKnot.length; i++) {
        const p = nearKnot[(Math.random() * nearKnot.length) | 0];
        this.scatter(p);
      }
      return;
    }
    // Clean shout: seed the wave in the peds closest to the player.
    nearKnot.sort((a, b) => (a.x - pp.x) ** 2 + (a.z - pp.z) ** 2 - ((b.x - pp.x) ** 2 + (b.z - pp.z) ** 2));
    let seeded = 0;
    for (const p of nearKnot) {
      if (seeded >= 3) break;
      if (Math.random() < 0.72) { this.stepAside(p); seeded++; }
    }
    if (seeded) this.game.hud.toast('SHOUT!', `${seeded} ped${seeded > 1 ? 's' : ''} step aside - the wave is rolling`);
  }

  private stepAside(p: CrowdPed) {
    const side = p.x >= LANE_X ? 1 : -1;
    const push = 2.4 + Math.random() * 0.9;
    p.tx = p.x + side * push;
    p.tz = p.z + (Math.random() - 0.5) * 0.8;
    p.t = 0; p.parted = true; p.road = false;
    p.boostUntil = this.game.time + 6;
    try { p.model.play('run', 0.1); } catch { /* clip missing */ }
    p.ringDirty = true;
  }

  private scatter(p: CrowdPed) {
    // Panicked ped dashes sideways - sometimes straight into the road lanes.
    const toRoad = Math.random() < 0.45;
    p.tx = toRoad ? ROAD_X - 3.2 : LANE_X + (Math.random() < 0.5 ? -1 : 1) * (3.2 + Math.random() * 1.2);
    p.tz = p.z + (Math.random() - 0.5) * 3;
    p.t = 0; p.parted = true;
    p.boostUntil = this.game.time + 4;
    p.ringDirty = true;
    if (toRoad) {
      p.road = true;
      this.timeLeft -= 10;
      try { this.game.wanted.addHeat(10); } catch { /* wanted optional */ }
      this.game.hud.toast('PED IN THE ROAD!', '10 seconds lost and +10 heat');
      this.audio('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.6);
    } else {
      try { p.model.play('run', 0.1); } catch { /* clip missing */ }
    }
  }

  private stepWave() {
    // 10 Hz: unparted peds next to a boosted ped are more likely to step aside.
    for (const p of this.peds) {
      if (p.parted || p.t >= 0) continue;
      let boost = 0;
      for (const q of this.peds) {
        if (q === p || !q.parted || this.game.time > q.boostUntil) continue;
        if ((q.x - p.x) ** 2 + (q.z - p.z) ** 2 < 12.25) boost++;
      }
      if (boost > 0 && Math.random() < 0.38 + boost * 0.22) this.stepAside(p);
    }
  }

  private refreshCleared() {
    let n = 0;
    for (const p of this.peds) if (p.parted && Math.abs(p.x - LANE_X) >= LANE_HALF && !p.road) n++;
    if (n !== this.cleared) {
      this.cleared = n;
      if (this.running && n >= GOAL) this.win();
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - SX, dz = cam.z - SZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const open = this.open();
    if (open !== this.openPrev) { this.openPrev = open; if (!open && this.running) this.stopRun('the corner closed'); }

    // Step-aside tweens (hands-free: the wave spreads on its own).
    for (let i = 0; i < this.peds.length; i++) {
      const p = this.peds[i];
      if (p.t >= 0) {
        p.t += d / 0.8;
        const k = Math.min(1, p.t);
        p.x = p.hx + (p.tx - p.hx) * k;
        p.z = p.hz + (p.tz - p.hz) * k;
        p.model.object.position.set(p.x, 0, p.z);
        p.ringDirty = true;
        if (k >= 1) {
          p.t = -1; p.x = p.tx; p.z = p.tz;
          p.model.object.position.set(p.x, 0, p.z);
          try { p.model.play('idle', 0.15); } catch { /* clip missing */ }
          p.ringDirty = true;
        }
      }
      if (p.ringDirty) {
        p.ringDirty = false;
        this.setRing(i, p.x, 0.05, p.z, p.parted ? 1.4 : 1.1, p.road ? 0xff3333 : p.parted ? 0x3cdc5a : 0x888888);
      }
    }
    // Shout pulse ring.
    if (this.pulse > 0) {
      this.pulse = Math.max(0, this.pulse - d * 1.8);
      this.rings?.handles[MAX_PEDS].setVisible(this.pulse > 0);
      if (this.pulse > 0) this.setRing(MAX_PEDS, this.pulseX, 0.05, this.pulseZ, 1 + (1 - this.pulse) * 5, 0xffd23f);
    }

    if (this.running) {
      this.shoutCd -= d;
      this.timeLeft -= d;
      if (this.timeLeft <= 0) {
        this.running = false;
        this.game.bus.emit('mission', { kind: 'fail', id: 'megaphone-crowd-part' });
        this.game.hud.toast('TIME UP', `${this.cleared}/${GOAL} peds parted - the knot holds today`);
        this.setHud('');
      } else {
        this.waveAcc += d;
        if (this.waveAcc >= 0.1) { // 10 Hz, only while a run is live near the crowd
          this.waveAcc = 0;
          const pp = this.game.player?.position;
          if (pp && (pp.x - LANE_X) ** 2 + (pp.z - SZ) ** 2 < 60 * 60) this.stepWave();
        }
        this.refreshCleared();
        const key = `${this.cleared}|${Math.ceil(this.timeLeft)}|${this.shouts}`;
        if (key !== this.lastKey) {
          this.lastKey = key;
          this.setHud(`SHOUT ${this.cleared}/${GOAL} parted - ${Math.ceil(this.timeLeft)}s - ${this.shouts} shouts`);
        }
      }
    }

    if (dx * dx + dz * dz < 120 * 120) for (const p of this.peds) p.model.update(d);

    const pp = this.game.player?.position;
    if (!pp) return;
    const nearStall = (pp.x - SX) ** 2 + (pp.z - SZ) ** 2 < 42;
    const nearCrowd = (pp.x - LANE_X) ** 2 + (pp.z - SZ) ** 2 < 81;
    if (open && !this.game.dead && !this.game.player.vehicle) {
      if (this.running) {
        if (nearCrowd) (this.game as any).interact?.offer({
          id: 'megaphone-shout', x: LANE_X, y: 1, z: SZ, r: 9, priority: 5,
          label: 'SHOUT through the crowd', act: () => this.shout(),
        });
      } else if (nearStall) {
        (this.game as any).interact?.offer({
          id: 'megaphone-start', x: SX, y: 1, z: SZ, r: 6.5, priority: 4,
          label: `Part a lane of ${GOAL} peds - win ${PAY.gig} dollars`, act: () => this.startRun(),
        });
      }
    }
    if (open && nearStall && !this.running) this.game.frameBlips.push(this.blip);
  }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      cleared: this.cleared,
      shouts: this.shouts,
      timeLeft: Math.max(0, Math.round(this.timeLeft)),
      open: this.open(),
      useCityPeds: this.useCityPeds,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.game.bus.emit('mission', { kind: 'abandon', id: 'megaphone-crowd-part' });
    this.rings?.dispose();
    this.rings = null;
    for (const p of this.peds) p.model.object.parent?.remove(p.model.object);
    this.peds.length = 0;
    this.hud?.remove();
    delete (this.game as any).megaphoneCrowdPart;
  }
}
