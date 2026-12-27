import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { Player } from '../entities/Player';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -410, CZ = 61;
const SX = CX + 11, SZ = CZ;
const NEAR = 300;
const OPEN_H = 10, CLOSE_H = 18;
const RUN_TIME = 120;
const START_Y = 45;
const DESCENT = 4.2;
const DIVE_DESCENT = 8.5;
const STEER_SPEED = 9;
const RING_R = 3.4;
const STREET_PENALTY = 10;
const GUARD_HEAT = 10;
const GUARD_X = -395, GUARD_Z = 68;

const RINGS: { x: number; y: number; z: number; label: string }[] = [
  { x: -451, y: 13, z: 20, label: 'West Roof' },
  { x: -369, y: 16, z: 20, label: 'East Roof' },
  { x: -451, y: 11, z: 61, label: 'South Roof' },
  { x: -369, y: 14, z: 61, label: 'Inner Roof' },
];

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _trans = { x: 0, y: 0, z: 0 };

export class RoofDropParachute implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private baseRing!: InstHandle;
  private rings!: InstBatch;
  private chute!: THREE.Mesh;
  private chuteMat: THREE.Material;
  private guard: CharacterModel | null = null;
  private blip: Blip = { x: SX, z: SZ, color: '#ff8c1a', size: 9 };
  private state: 'idle' | 'active' = 'idle';
  private dropping = false;
  private hits = 0;
  private target = 0;
  private timeLeft = 0;
  private dx = CX; private dy = START_Y; private dz = CZ;
  private vx = 0; private vz = 0;
  private steerX = 0; private steerZ = 0; private steerT = 0;
  private cut = false; // chute released: fast fall, wind no longer pushes, steer weaker
  private windX = 1.5; private windZ = 0.8;
  private windAng = 0.6; private windSpd = 3; private windLocal = false;
  private windAcc = 0; private idleAcc = 0;
  private sock: THREE.Group | null = null;
  private shownHudKey = '';

  constructor(private game: Game) {
    (game as any).roofDropParachute = this;
    this.group.name = 'roof-drop-parachute';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.runGroup.name = 'roof-drop-run-only';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.build();
    this.buildWindsock();
    this.baseRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: 0xff8c1a, owner: this.group });
    this.rings = inst.batch('ring', RINGS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(3.2, 3.2, 3.2) });
    for (let i = 0; i < RINGS.length; i++) {
      _m.makeTranslation(RINGS[i].x, RINGS[i].y + 0.12, RINGS[i].z);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(0x9aa3ad));
    }
    this.rings.visible = false;
    this.chuteMat = mats.unique({ color: 0xff6a2a, roughness: 0.55, side: THREE.DoubleSide });
    const geo = new THREE.SphereGeometry(2.2, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2);
    this.chute = new THREE.Mesh(geo, this.chuteMat);
    this.chute.castShadow = false;
    this.chute.visible = false;
    this.group.add(this.chute);
    try {
      const g = new CharacterModel(MODELS.man);
      g.applyLook(randomLook('police', false, () => 0.3));
      g.object.position.set(GUARD_X, 0, GUARD_Z);
      g.object.rotation.y = -Math.PI / 2;
      g.whenReady.then(() => { if (!this.disposed) { try { g.play('idle', 0); } catch { /* clip optional */ } } }).catch(() => {});
      this.runGroup.add(g.object);
      this.guard = g;
    } catch { this.guard = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  busy(): boolean { return this.state === 'active'; }

  start() {
    if (this.disposed || this.state === 'active') return;
    this.state = 'active';
    this.hits = 0;
    this.target = 0;
    this.timeLeft = RUN_TIME;
    this.setRunVisible(true);
    this.refreshRingColors();
    this.game.bus.emit('mission', { kind: 'start', id: 'roof-drop-parachute', text: `Land in ${RINGS.length} rooftop rings` });
    this.game.hud.toast('ROOF DROP', `Land in ${RINGS.length} rooftop rings - cut the chute against the wind`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
    this.launchDrop(this.game.player.position.x, this.game.player.position.z);
  }

  stop() {
    if (this.state === 'idle') return;
    this.state = 'idle';
    this.dropping = false;
    this.chute.visible = false;
    this.setRunVisible(false);
    this.setHud('');
    this.refreshRingColors();
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private sound(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(SX, 1, SZ) }); } catch { /* optional */ }
  }

  private addHeat(h: number) {
    try { this.game.wanted?.addHeat?.(h); } catch { /* wanted optional */ }
  }

  private build() {
    props.add(this.group, 'sign', { x: SX, z: SZ, rotY: -Math.PI / 2, text: 'DROP', color: 0xff8c1a });
    props.add(this.group, 'lamp', { x: SX + 2, z: SZ - 6, color: 0xffd27a });
  }

  private setRunVisible(v: boolean) {
    this.runGroup.visible = v;
    this.rings.visible = v;
  }

  private refreshRingColors() {
    for (let i = 0; i < RINGS.length; i++) {
      if (i < this.hits) this.rings.setColorAt(i, _c.setHex(0x3cdc5a));
      else if (this.state === 'active' && i === this.target) this.rings.setColorAt(i, _c.setHex(0xffd23f));
      else this.rings.setColorAt(i, _c.setHex(0x9aa3ad));
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private buildWindsock() {
    try {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 5, 6), mats.std({ color: 0x8a8f96, roughness: 0.6 }));
      pole.position.y = 2.5; pole.castShadow = false;
      const sock = new THREE.Group();
      const cloth = new THREE.Mesh(new THREE.ConeGeometry(0.42, 1.9, 8), mats.basic({ color: 0xff8c1a }));
      cloth.rotation.z = -Math.PI / 2; cloth.position.x = 0.95; cloth.castShadow = false;
      sock.add(cloth); sock.position.y = 5;
      const g = new THREE.Group();
      g.add(pole, sock); g.position.set(SX, 0, SZ - 4);
      this.runGroup.add(g); this.sock = sock;
    } catch { this.sock = null; }
  }

  // Wind from game.weather?.wind (10 Hz while dropping, ~4 Hz when idle), clamped so
  // steering at STEER_SPEED can still fight it. No weather: local veering gust model.
  private sampleWind() {
    const w = (this.game as any).weather?.wind;
    if (w && typeof w.x === 'number' && typeof w.z === 'number' && (w.x || w.z)) {
      const sp = Math.hypot(w.x, w.z);
      if (sp > 0.1) {
        const k = Math.min(1, 6.0 / Math.max(sp, 0.001));
        this.windX = Math.max(-6.0, Math.min(6.0, w.x * k));
        this.windZ = Math.max(-6.0, Math.min(6.0, w.z * k));
        this.windSpd = Math.hypot(this.windX, this.windZ); this.windLocal = false; return;
      }
    }
    this.windLocal = true;
    this.windAng += (Math.random() - 0.5) * 0.3;
    const gust = 0.75 + 0.25 * Math.sin(this.game.time * 0.37) * Math.sin(this.game.time * 1.13 + 1.7);
    this.windSpd = Math.max(2.5, Math.min(6.0, (3.5 + Math.random() * 3) * gust));
    this.windX = Math.cos(this.windAng) * this.windSpd;
    this.windZ = Math.sin(this.windAng) * this.windSpd;
  }

  private sampleWindIdle() {
    this.idleAcc += 0.1;
    if (this.idleAcc < 0.25) return;
    this.idleAcc = 0; this.sampleWind();
  }

  private windName(): string {
    return Math.abs(this.windX) > Math.abs(this.windZ)
      ? (this.windX > 0 ? 'east' : 'west') : (this.windZ > 0 ? 'south' : 'north');
  }

  private cutChute() {
    if (!this.dropping || this.cut) return;
    this.cut = true;
    this.chute.visible = false;
    this.game.hud.toast('CHUTE CUT', 'Diving - no wind, no lift');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private launchDrop(fromX: number, fromZ: number) {
    if (this.state !== 'active' || this.dropping || this.disposed) return;
    if ((this.game as any).flying) {
      this.game.hud.toast('RIDE FIRST', 'Step off the ride, then drop');
      return;
    }
    this.dx = fromX; this.dy = START_Y; this.dz = fromZ;
    this.vx = 0; this.vz = 0;
    this.steerX = 0; this.steerZ = 0; this.steerT = 0; this.cut = false;
    this.windAcc = 0;
    this.sampleWind();
    this.dropping = true;
    this.chute.visible = true;
    this.game.hud.toast('CHUTE OUT', `${RINGS[this.target].label} - wind ${this.windName()} ${Math.round(this.windSpd)}`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
  }

  private placePlayer(x: number, y: number, z: number) {
    try {
      _trans.x = x; _trans.y = y + Player.HALF_H + Player.RADIUS; _trans.z = z;
      this.game.player.body.setTranslation(_trans, true);
    } catch { try { this.game.player.position.set(x, y, z); } catch { /* body gone */ } }
  }

  private endDrop() {
    this.dropping = false;
    this.chute.visible = false;
  }

  private captureRing() {
    const r = RINGS[this.target];
    this.placePlayer(r.x, r.y, r.z);
    this.endDrop();
    this.hits++;
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    if (this.hits >= RINGS.length) {
      this.state = 'idle';
      this.setRunVisible(false);
      this.game.bus.emit('mission', { kind: 'pass', id: 'roof-drop-parachute', text: `All ${RINGS.length} rings landed` });
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'roof drop parachute' });
      this.game.hud.toast('ALL ROOFS LANDED', `${PAY.gig} dollars banked - the street never saw you`);
      this.refreshRingColors();
      this.setHud('');
      return;
    }
    this.target = this.hits;
    this.refreshRingColors();
    this.game.hud.toast('ROOF LANDED', `${this.hits}/${RINGS.length} - next: ${RINGS[this.target].label}`);
  }

  private streetLanding() {
    const wasCut = this.cut;
    this.placePlayer(this.dx, 0, this.dz);
    this.endDrop();
    this.timeLeft = Math.max(0, this.timeLeft - STREET_PENALTY);
    let nearGuard = false;
    try { nearGuard = (this.dx - GUARD_X) ** 2 + (this.dz - GUARD_Z) ** 2 < 14 * 14; } catch { nearGuard = false; }
    if (nearGuard) {
      this.addHeat(GUARD_HEAT);
      this.game.hud.toast('SPOTTED ON THE STREET', `-${STREET_PENALTY}s and +${GUARD_HEAT} heat - the guard saw you`);
    } else if (wasCut) {
      this.game.hud.toast('OVERSHOT THE PAD', `-${STREET_PENALTY}s - cut too late, wind carried you past`);
    } else {
      this.game.hud.toast('WIND-BLIND DROP', `-${STREET_PENALTY}s - never cut the chute, wind owns you`);
    }
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
    if (this.timeLeft <= 0) this.failRun('Out of time');
  }

  private failRun(reason: string) {
    if (this.state === 'idle') return;
    this.state = 'idle';
    this.dropping = false;
    this.chute.visible = false;
    this.setRunVisible(false);
    this.game.bus.emit('mission', { kind: 'fail', id: 'roof-drop-parachute', text: reason });
    this.game.hud.toast('DROP FAILED', `${reason} - ${this.hits}/${RINGS.length} rings`);
    this.refreshRingColors();
    this.setHud('');
  }

  private steerOffers() {
    const p = this.game.player.position;
    (this.game as any).interact?.offer({
      id: 'roofdrop-west', x: this.dx, y: 1, z: this.dz, r: 8, priority: 8,
      label: 'Steer west', act: () => { this.steerX = -1; this.steerZ = 0; this.steerT = 1.2; },
    });
    (this.game as any).interact?.offer({
      id: 'roofdrop-east', x: this.dx, y: 1, z: this.dz, r: 8, priority: 8,
      label: 'Steer east', act: () => { this.steerX = 1; this.steerZ = 0; this.steerT = 1.2; },
    });
    (this.game as any).interact?.offer({
      id: 'roofdrop-back', x: this.dx, y: 1, z: this.dz, r: 8, priority: 8,
      label: 'Steer back', act: () => { this.steerX = 0; this.steerZ = -1; this.steerT = 1.2; },
    });
    (this.game as any).interact?.offer({
      id: 'roofdrop-fwd', x: this.dx, y: 1, z: this.dz, r: 8, priority: 8,
      label: 'Steer forward', act: () => { this.steerX = 0; this.steerZ = 1; this.steerT = 1.2; },
    });
    if (!this.cut) {
      (this.game as any).interact?.offer({
        id: 'roofdrop-cut', x: this.dx, y: 1, z: this.dz, r: 8, priority: 8,
        label: `Cut the chute - wind ${this.windName()} ${Math.round(this.windSpd)}`, act: () => this.cutChute(),
      });
    }
    void p;
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    if (!this.dropping && camD2 > NEAR * NEAR) {
      this.group.visible = false;
      this.setHud('');
      return;
    }
    this.group.visible = true;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead && !(this.game as any).flying;
    const nearBase = (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 36;
    this.game.frameBlips.push(this.blip);
    try { if (this.guard && camD2 < 120 * 120) this.guard.update(d); } catch { /* not ready */ }
    if (!this.dropping) {
      this.sampleWindIdle();
      if (this.sock && this.windSpd > 0.1) this.sock.rotation.y = -Math.atan2(this.windZ, this.windX);
    }

    if (this.dropping) {
      this.windAcc += d;
      if (this.windAcc >= 0.1) { this.windAcc = 0; this.sampleWind(); } // 10 Hz, live weather wind
      let kx = 0, kz = 0;
      try { kx = this.game.input.axis('KeyA', 'KeyD'); kz = this.game.input.axis('KeyS', 'KeyW'); } catch { /* no input */ }
      this.steerT = Math.max(0, this.steerT - d);
      const sx = this.steerT > 0 ? this.steerX : kx;
      const sz = this.steerT > 0 ? this.steerZ : kz;
      if (this.cut) {
        // Chute gone: no wind push, weaker steer, fast fall. Cut early and you
        // fall short; cut late and the wind already carried you past the pad.
        this.vx += (sx * STEER_SPEED * 0.7 - this.vx) * Math.min(1, d * 4);
        this.vz += (sz * STEER_SPEED * 0.7 - this.vz) * Math.min(1, d * 4);
      } else {
        this.vx += (this.windX + sx * STEER_SPEED - this.vx) * Math.min(1, d * 3.5);
        this.vz += (this.windZ + sz * STEER_SPEED - this.vz) * Math.min(1, d * 3.5);
      }
      this.dx += this.vx * d;
      this.dz += this.vz * d;
      this.dy -= (this.cut ? DIVE_DESCENT : DESCENT) * d;
      this.placePlayer(this.dx, Math.max(0, this.dy), this.dz);
      if (!this.cut) {
        this.chute.position.set(this.dx, this.dy + 3.4, this.dz);
        this.chute.rotation.z = -this.vx * 0.05;
        this.chute.rotation.x = this.vz * 0.05;
      }
      const r = RINGS[this.target];
      const dist2 = (this.dx - r.x) ** 2 + (this.dz - r.z) ** 2;
      if (this.dy <= r.y + 1.0) {
        if (dist2 < RING_R * RING_R) { this.captureRing(); return; }
        this.streetLanding(); return; // missed the pad at roof height: overshot / wind-blind
      }
      if (this.dy <= 0.7) { this.streetLanding(); return; }
      const dist = Math.sqrt(dist2);
      const key = `${this.hits}|${Math.round(this.dy)}|${this.windName()}|${Math.round(dist)}|${this.cut ? 1 : 0}`;
      if (key !== this.shownHudKey) {
        this.shownHudKey = key;
        this.setHud(`${this.cut ? 'DIVING' : 'CHUTE'} ${this.hits}/${RINGS.length} - ALT ${Math.max(0, Math.round(this.dy))}m - ${Math.round(dist)}m to ${r.label} - WIND ${this.windName()} ${Math.round(this.windSpd)}`);
      }
      this.steerOffers();
      return;
    }

    if (this.state === 'active') {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.failRun('Out of time'); return; }
      this.setHud(`ROOF DROP ${this.hits}/${RINGS.length} - ${Math.ceil(this.timeLeft)}s left - next: ${RINGS[this.target].label}`);
      if (onFoot) {
        (this.game as any).interact?.offer({
          id: 'roofdrop-jump', x: p.x, y: 1, z: p.z, r: 8, priority: 7,
          label: `Jump again - ${RINGS[this.target].label} (${this.hits}/${RINGS.length})`,
          act: () => this.launchDrop(p.x, p.z),
        });
      }
      return;
    }

    this.setHud(nearBase ? (this.open() ? `ROOF DROP - ${RINGS.length} roofs, wind ${this.windName()} ${Math.round(this.windSpd)}` : `ROOF DROP - opens ${OPEN_H}:00-${CLOSE_H}:00`) : '');
    if (onFoot && this.open() && nearBase) {
      (this.game as any).interact?.offer({
        id: 'roofdrop-start', x: SX, y: 1, z: SZ, r: 6, priority: 5,
        label: `Start the roof drop - ${PAY.gig} dollars for ${RINGS.length} rings, wind ${this.windName()} ${Math.round(this.windSpd)}`,
        act: () => this.start(),
      });
    }
  }

  debug() {
    return {
      active: this.state === 'active' || this.dropping,
      visible: this.group.visible,
      state: this.state, dropping: this.dropping, hits: this.hits, target: this.target,
      timeLeft: Math.max(0, Math.round(this.timeLeft)),
      x: +this.dx.toFixed(1), y: +this.dy.toFixed(1), z: +this.dz.toFixed(1),
      wind: [Math.round(this.windX * 100) / 100, Math.round(this.windZ * 100) / 100],
      windLocal: this.windLocal, cut: this.cut,
      hours: this.open() ? 'open' : 'closed',
    };
  }

  dispose() {
    this.disposed = true;
    this.dropping = false;
    this.state = 'idle';
    try { this.chute.geometry.dispose(); } catch { /* gone */ }
    try { this.chuteMat.dispose(); } catch { /* shared-safe */ }
    try { this.sock?.parent?.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); }); } catch { /* gone */ }
    this.rings.dispose();
    this.baseRing.remove();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).roofDropParachute;
  }
}
