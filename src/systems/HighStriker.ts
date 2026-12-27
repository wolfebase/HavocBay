import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const ROAD_X = 164, SX = 175, SZ = -41; // road centre x=164; booth on the east sidewalk, 11 m off centre
const NEAR = 300;
const OPEN_H = 14, CLOSE_H = 22;
const GOAL = 5, RUN_S = 180;
const TOP = 0.85, PERFECT = 0.93, RED = 0.25;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const n = g.attributes.position.count;
  const r = ((hex >> 16) & 255) / 255, gg = ((hex >> 8) & 255) / 255, b = (hex & 255) / 255;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = r; arr[i * 3 + 1] = gg; arr[i * 3 + 2] = b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class HighStriker implements System {
  static anchor = { x: 164, z: -41, r: 140 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private ring!: InstHandle;
  private disc!: InstHandle;
  private beam!: InstHandle;
  private meter: InstBatch | null = null;
  private bulbs: InstBatch | null = null;
  private prize: unknown = null;
  private sweepT = 0; // >0 while the strike light sweeps the forecourt
  private swingV = 0; // meter value captured at swing time, for the hammer climb
  private lastBeamVis = false;
  private lastBulb = -2;
  private blip: Blip = { x: SX, z: SZ, color: '#ffd23f', size: 10 };
  private striker = new THREE.Group();
  private target!: THREE.Mesh;
  private bellMat = mats.unique({ color: 0xffc93c, emissive: 0xffaa00, emissiveIntensity: 0.6, metalness: 0.7, roughness: 0.3 });
  private mallet = new THREE.Group();
  private targetJolt = 0;
  private bellPulse = 0;
  private dent = 0; // 0..1 visual sag from red-band dents
  private peds: CharacterModel[] = [];
  private running = false;
  private bells = 0;
  private timeLeft = 0;
  private meterV = 0;
  private meterDir = 1;
  private swingCd = 0;
  private swingT = -1; // >=0 while the mallet is animating
  private lastLit = -1;
  private lastHudKey = '';
  private openPrev = false;

  constructor(private game: Game) {
    (game as any).highStriker = this;
    this.group.name = 'high-striker';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.buildStriker();
    this.buildCrowd();
    this.spawnPrize();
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
    props.add(this.group, 'tent', { x: 178.5, z: SZ, rotY: -Math.PI / 2, color: 0xffd23f });
    props.add(this.group, 'stall', { x: 178.5, z: SZ - 6.5, rotY: -Math.PI / 2, text: 'HIGH\nSTRIKER', color: 0xff3344 });
    props.add(this.group, 'neon', { x: 174.2, y: 4.3, z: SZ, rotY: -Math.PI / 2, text: 'BELL', color: 0xffd23f });
    props.add(this.group, 'neon', { x: 174.1, y: 5.6, z: SZ, rotY: -Math.PI / 2, text: 'STRIP\nBELL', color: 0xff33aa });
    props.add(this.group, 'sign', { x: 177.5, z: SZ + 4.2, rotY: -Math.PI / 2, text: 'PRIZE\nROW', color: 0x35e0ff });
    props.add(this.group, 'floodlight', { x: 179.5, z: SZ - 9, rotY: -Math.PI / 2, color: 0xffd23f });
    props.add(this.group, 'lamp', { x: SX + 1, z: SZ + 8 });
    props.add(this.group, 'crates', { x: 178.5, z: SZ + 6, rotY: 0.3, color: 0xc98a3a });
    props.add(this.group, 'cones', { x: 173.5, z: SZ + 3, rotY: -Math.PI / 2, color: 0xff7722 });
    this.disc = inst.add('disc', { x: SX - 1, y: 0.04, z: SZ, scale: 4.2, color: 0xffd23f, owner: this.group });
    this.beam = inst.add('beam', { x: SX, y: 0, z: SZ, sx: 0.35, sy: 5.6, sz: 0.35, color: 0xffd23f, owner: this.group, visible: false });
    this.ring = inst.add('ring', { x: SX - 1.4, y: 0.05, z: SZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.meter = inst.batch('orb', 12, {
      owner: this.group, base: new THREE.Matrix4().makeScale(0.22, 0.22, 0.22), color: 0x333333,
    });
    for (let i = 0; i < 12; i++) {
      _m.makeTranslation(SX - 0.55, 0.35 + i * 0.3, SZ + 1.35);
      this.meter.setMatrixAt(i, _m);
      this.meter.setColorAt(i, _c.setHex(0x333333));
    }
  }

  private buildStriker() {
    const steel: THREE.BufferGeometry[] = [];
    const addBox = (list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d);
      g.translate(x, y, z);
      list.push(tint(g, hex));
    };
    // painted fairground frame: cream posts, red backboard, gold trim, diagonal braces (merged, vertex colours)
    const brace = (x: number, y: number, z: number, rz: number, hex: number) => {
      const g = new THREE.BoxGeometry(0.16, 2.6, 0.16); g.rotateZ(rz); g.translate(x, y, z); steel.push(tint(g, hex));
    };
    addBox(steel, 2.2, 0.35, 2.6, 0, 0.18, 0, 0x2b2f36);
    addBox(steel, 1.9, 0.14, 2.3, 0, 0.4, 0, 0xffd23f); // plinth trim
    addBox(steel, 0.24, 3.4, 0.24, 0.2, 1.85, -1.0, 0xf2ead8); // cream posts
    addBox(steel, 0.24, 3.4, 0.24, 0.2, 1.85, 1.0, 0xf2ead8);
    addBox(steel, 0.24, 3.4, 0.24, -0.55, 1.85, -1.0, 0xb8302e); // front posts
    addBox(steel, 0.24, 3.4, 0.24, -0.55, 1.85, 1.0, 0xb8302e);
    addBox(steel, 0.18, 3.2, 1.9, 0.2, 2.05, 0, 0xb8302e); // backboard
    addBox(steel, 0.06, 3.2, 1.7, -0.06, 2.05, 0, 0xf2ead8); // cream face panel
    addBox(steel, 0.24, 0.2, 2.4, 0, 3.55, 0, 0xf2ead8); // top rail
    addBox(steel, 0.28, 0.12, 2.44, -0.02, 3.62, 0, 0xffd23f); // gold cap on the rail
    addBox(steel, 0.16, 0.7, 0.16, 0.15, 4.05, -0.85, 0x565e68);
    addBox(steel, 0.16, 0.7, 0.16, 0.15, 4.05, 0.85, 0x565e68);
    addBox(steel, 0.5, 0.18, 0.5, 0.15, 4.45, 0, 0x565e68);
    addBox(steel, 0.6, 0.12, 1.7, 0.15, 1.0, 0, 0xffd23f); // trim strip
    addBox(steel, 0.08, 0.3, 1.7, -0.1, 3.3, 0, 0xffd23f); // top-band marker
    addBox(steel, 0.08, 0.3, 1.7, -0.1, 0.85, 0, 0xff4433); // red-band marker
    brace(0.2, 1.9, -1.0, 0.42, 0x8a8f96);
    brace(0.2, 1.9, 1.0, -0.42, 0x8a8f96);
    brace(-0.55, 1.9, 0, 0, 0xd8dde2);
    const geo = mergeGeometries(steel, false);
    steel.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.45 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.striker.add(mesh);
    }
    // target puck on the west face (player side), spring-loaded look
    const tg = new THREE.CylinderGeometry(0.38, 0.38, 0.16, 20);
    tg.rotateZ(Math.PI / 2);
    this.target = new THREE.Mesh(tg, mats.std({ color: 0xff5522, roughness: 0.35, metalness: 0.4, emissive: 0x661100 }));
    this.target.position.set(-0.12, 2.9, 0);
    this.striker.add(this.target);
    // bell
    const bell = new THREE.Mesh(new THREE.SphereGeometry(0.34, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.62), this.bellMat);
    bell.scale.y = 0.85;
    bell.position.set(-0.12, 4.55, 0);
    this.striker.add(bell);
    // mallet: pivot group west of the striker, head child offset so rotation.z swings it up
    this.mallet.position.set(-1.15, 1.35, 0);
    const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.5, 8), mats.std({ color: 0x8a5a3a, roughness: 0.8 }));
    handle.position.y = 0.75;
    this.mallet.add(handle);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.55, 0.55), mats.std({ color: 0xd8dde2, roughness: 0.35, metalness: 0.7 }));
    head.position.y = 1.55;
    this.mallet.add(head);
    this.mallet.rotation.z = 0.55;
    this.striker.add(this.mallet);
    this.striker.position.set(SX, 0, SZ);
    this.striker.rotation.y = 0; // board faces -x (west) by construction
    this.group.add(this.striker);
    // chase-light bulbs along the top rail (inst orbs, recoloured only when the lit index changes)
    this.bulbs = inst.batch('orb', 9, {
      owner: this.group, base: new THREE.Matrix4().makeScale(0.11, 0.11, 0.11), color: 0x333333,
    });
    for (let i = 0; i < 9; i++) {
      _m.makeTranslation(SX - 0.1, 3.78, SZ - 1.1 + i * 0.275);
      this.bulbs.setMatrixAt(i, _m);
      this.bulbs.setColorAt(i, _c.setHex(0x333333));
    }
  }

  private spawnPrize() {
    try {
      if (typeof (this.game as any).spawnVehicle !== 'function') return;
      const v = (this.game as any).spawnVehicle('sports', new THREE.Vector3(180.5, 0.9, SZ + 9.5), Math.PI / 2, 0xd8322a);
      if (!v) return;
      v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
      this.prize = v;
    } catch { /* prize row stays empty, booth still runs */ }
  }

  private buildCrowd() {
    // two Strongman peds working the crowd by the striker, then the rest of the crowd
    const spots: Array<[number, number]> = [
      [172.6, SZ - 3.0], [172.6, SZ + 3.0],
      [172.2, SZ - 4.5], [172.6, SZ - 1.8], [172.2, SZ + 1.6], [172.6, SZ + 4.2],
      [173.2, SZ - 3.2], [173.2, SZ + 2.8],
    ];
    const looks: Array<'worker' | 'casual'> = ['worker', 'worker', 'casual', 'casual', 'casual', 'casual', 'casual', 'casual'];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook(looks[i] ?? 'casual', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(spots[i][0], 0, spots[i][1]);
      m.object.rotation.y = Math.atan2(SX - spots[i][0], SZ - spots[i][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    }
  }

  busy(): boolean { return this.running; }

  private startRun() {
    if (this.running || !this.open()) return;
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT', 'Step out to swing the mallet'); return; }
    this.running = true;
    this.bells = 0; this.timeLeft = RUN_S; this.meterV = 0; this.meterDir = 1;
    this.swingCd = 0; this.swingT = -1; this.dent = 0; this.lastLit = -1;
    this.game.bus.emit('mission', { kind: 'start', id: 'high-striker', text: `Ring ${GOAL} bells in ${RUN_S / 60} minutes` });
    this.game.hud.toast('HIGH STRIKER', `Ring ${GOAL} bells - chase the top band`);
    this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.4);
  }

  private stopRun(reason: string) {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'high-striker' });
    if (reason) this.game.hud.toast('STRIKER OVER', reason);
  }

  private win() {
    this.running = false;
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'high striker' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'high-striker' });
    this.game.hud.toast('BELL CHAMP', `+${PAY.gig} dollars - the crowd goes wild`);
    this.audio('/assets/audio/kenney-impact-sounds/impactBell_heavy_001.ogg', 0.7);
    for (const p of this.peds) { try { p.play('dance', 0.2); } catch { /* clip missing */ } }
    this.bellPulse = 1;
    this.setHud('');
  }

  private swing() {
    if (!this.running || this.swingCd > 0) return;
    this.swingCd = 0.55;
    this.swingT = 0;
    this.swingV = this.meterV;
    this.sweepT = 1; // strike light sweeps the forecourt on every strike
    this.targetJolt = 1;
    const v = this.meterV;
    if (v >= TOP) {
      this.bells++;
      this.bellPulse = 1;
      this.audio(v >= PERFECT ? '/assets/audio/kenney-impact-sounds/impactBell_heavy_003.ogg' : '/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', 0.7);
      this.audio('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
      const perfect = v >= PERFECT;
      this.game.hud.toast(perfect ? 'PERFECT BELL!' : 'BELL!', perfect ? 'Dead centre - the crowd roars' : `${this.bells}/${GOAL} bells - meter speeds up`);
      for (const p of this.peds) { try { p.play('dance', 0.2); } catch { /* clip missing */ } }
      if (this.bells >= GOAL) { this.win(); return; }
    } else if (v < RED) {
      this.timeLeft -= 10;
      this.dent = Math.min(1, this.dent + 0.35);
      if (this.game.player.cash >= 10) this.game.bus.emit('cash', { amount: -10, reason: 'dented striker' });
      this.audio('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.6);
      this.game.hud.toast('RED BAND', 'Dented striker - 10 dollars, 10 seconds lost');
    } else {
      this.audio('/assets/audio/kenney-impact-sounds/impactMetal_medium_000.ogg', 0.5);
      this.game.hud.toast('WEAK HIT', 'Aim higher - the top band rings the bell');
    }
  }

  private audio(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: { x: SX, y: 1, z: SZ } }); } catch { /* audio optional */ }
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
    if (open !== this.openPrev) { this.openPrev = open; if (!open && this.running) this.stopRun('the booth closed'); }

    // meter sweep: faster with every bell, ping-pong 0..1
    if (this.running) {
      const speed = 1 / Math.max(0.55, 1.2 - this.bells * 0.13);
      this.meterV += this.meterDir * speed * d;
      if (this.meterV >= 1) { this.meterV = 1; this.meterDir = -1; }
      if (this.meterV <= 0) { this.meterV = 0; this.meterDir = 1; }
      this.swingCd -= d;
      this.timeLeft -= d;
      if (this.timeLeft <= 0) {
        this.running = false;
        this.game.bus.emit('mission', { kind: 'fail', id: 'high-striker' });
        this.game.hud.toast('TIME UP', `${this.bells}/${GOAL} bells - the meter wins today`);
        this.setHud('');
      } else {
        const band = this.meterV >= TOP ? 'TOP - SWING!' : this.meterV < RED ? 'RED - DANGER' : 'rising...';
        const key = `${this.bells}|${Math.ceil(this.timeLeft)}|${band}`;
        if (key !== this.lastHudKey) {
          this.lastHudKey = key;
          this.setHud(`BELL ${this.bells}/${GOAL} - ${Math.ceil(this.timeLeft)}s - ${band}`);
        }
      }
    }

    // mallet swing animation: hammer climbs the rail with the meter value, then drops
    if (this.swingT >= 0) {
      this.swingT += d / 0.32;
      if (this.swingT >= 1) { this.swingT = -1; this.mallet.rotation.z = 0.55; this.mallet.position.y = 1.35; }
      else {
        const k = Math.min(1, this.swingT);
        this.mallet.rotation.z = 0.55 - Math.sin(k * Math.PI) * 1.35;
        this.mallet.position.y = 1.35 + Math.sin(k * Math.PI) * this.swingV * 1.1;
      }
    }
    // strike light: sweeps a circle over the forecourt on every strike, gold on a ring, red on a dent
    if (this.sweepT > 0) {
      this.sweepT = Math.max(0, this.sweepT - d * 1.1);
      const a = (1 - this.sweepT) * Math.PI * 4;
      this.beam.setTRS(SX - 1 + Math.cos(a) * 3.1, 0, SZ + Math.sin(a) * 3.1, 0.35, 5.6, 0.35);
      this.beam.setColor(this.meterV >= TOP || this.bellPulse > 0.3 ? 0xffd23f : 0xff5533);
      if (!this.lastBeamVis) { this.lastBeamVis = true; this.beam.setVisible(true); }
    } else if (this.lastBeamVis) { this.lastBeamVis = false; this.beam.setVisible(false); }
    // chase bulbs: run while a run is on, flare gold on a bell
    if (this.bulbs) {
      const lit = this.running ? Math.floor(this.game.time * 5) % 9 : (this.bellPulse > 0 ? 4 : -1);
      if (lit !== this.lastBulb) {
        this.lastBulb = lit;
        for (let i = 0; i < 9; i++) this.bulbs.setColorAt(i, _c.setHex(i === lit ? (this.bellPulse > 0 ? 0xffd23f : 0x33dd66) : 0x333333));
      }
    }
    if (this.disc) {
      this.disc.set(SX - 1, 0.04, SZ, 4.2 + this.bellPulse * 1.2);
      this.disc.setColor(this.bellPulse > 0.3 ? 0xffd23f : 0xcc7722);
    }
    if (this.targetJolt > 0) {
      this.targetJolt = Math.max(0, this.targetJolt - d * 3);
      this.target.position.x = -0.12 + this.targetJolt * 0.14;
    }
    if (this.bellPulse > 0) {
      this.bellPulse = Math.max(0, this.bellPulse - d * 1.6);
      this.bellMat.emissiveIntensity = 0.6 + this.bellPulse * 2.2;
    }
    this.striker.rotation.z = -this.dent * 0.03;

    // meter orbs: repaint only when the lit index changes
    if (this.meter) {
      const lit = this.running ? Math.min(11, Math.floor(this.meterV * 12)) : -1;
      if (lit !== this.lastLit) {
        this.lastLit = lit;
        for (let i = 0; i < 12; i++) {
          const hex = !this.running ? 0x333333 : i <= lit ? (this.meterV >= TOP ? 0xffd23f : this.meterV < RED ? 0xff4433 : 0x33dd66) : 0x333333;
          this.meter.setColorAt(i, _c.setHex(hex));
        }
      }
    }
    // ground ring pulses on a bell, settles otherwise
    this.ring.set(SX - 1.4, 0.05, SZ, 3 + this.bellPulse * 1.5);
    this.ring.setColor(this.bellPulse > 0.3 ? 0xffd23f : 0xff7722);

    if (dx * dx + dz * dz < 120 * 120) for (const p of this.peds) p.update(d);

    const p = this.game.player?.position;
    if (!p) return;
    const nearPlayer = (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 42;
    if (open && nearPlayer && !this.game.dead) {
      if (this.running) {
        if (!this.game.player.vehicle) (this.game as any).interact?.offer({
          id: 'high-striker-swing', x: SX, y: 1, z: SZ, r: 6.5, priority: 5,
          label: 'SWING the mallet', act: () => this.swing(),
        });
      } else if (!this.game.player.vehicle) {
        (this.game as any).interact?.offer({
          id: 'high-striker-start', x: SX, y: 1, z: SZ, r: 6.5, priority: 4,
          label: `Ring ${GOAL} bells - win ${PAY.gig} dollars`, act: () => this.startRun(),
        });
      }
    }
    if (open && nearPlayer && !this.running) this.game.frameBlips.push(this.blip);
  }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      bells: this.bells,
      timeLeft: Math.max(0, Math.round(this.timeLeft)),
      meter: Math.round(this.meterV * 100) / 100,
      open: this.open(),
      dent: Math.round(this.dent * 100) / 100,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.game.bus.emit('mission', { kind: 'abandon', id: 'high-striker' });
    this.ring?.remove();
    this.disc?.remove();
    this.beam?.remove();
    this.meter?.dispose();
    this.bulbs?.dispose();
    if (this.prize && !(this.prize as any).destroyed && this.game.player.vehicle !== this.prize) { try { this.game.removeVehicle(this.prize as any); } catch { /* gone */ } }
    this.prize = null;
    for (const p of this.peds) p.object.parent?.remove(p.object);
    this.peds.length = 0;
    this.hud?.remove();
    this.bellMat.dispose();
    this.striker.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).highStriker;
  }
}
