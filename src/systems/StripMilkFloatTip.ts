/**
 * S3673 - Neon Strip delivery gone wrong: the milk float tips on x = 164.
 * At rest only a MILK neon (gold) and one green ring, 3 m across, at
 * (152, -20) on the pavement 12 m west of street x = 164, ground y 0. The float is the clock -
 * a crate only tips while the float rocks over the kerb, so you catch on the
 * rock, not on the bell. While a run is live, one real milk-float van, a
 * merged stack of 6 milk crates and a driver ped appear; they disappear
 * again when the run ends. Auto-starts every 6 real minutes at 18:00-24:00
 * for 60-90 s; hold 1 s to catch a crate: on the rock it pays PAY.petty,
 * still it costs 10 s. Six rock catches pay PAY.job and clear 25 heat. The
 * crates lean with the rock (period 2.4 s), checked 10 Hz.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 152, CZ = -20;
const CRATE_X = 152, CRATE_Z = -22.9;
const NEAR = 300;
const NEED = 6;
const PERIOD = 2.4; // seconds per rock cycle
const AUTO_EVERY = 360; // 6 real minutes

function tint(geo: THREE.BufferGeometry, hex: number) {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class StripMilkFloatTip implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private group = new THREE.Group();
  private crateGroup = new THREE.Group();
  private crateMesh: THREE.Mesh | null = null;
  private crateGeo: THREE.BufferGeometry | null = null;
  private ring: InstHandle;
  private float: Vehicle | null = null;
  private ped: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CRATE_Z, color: '#7df9ff', size: 8 };
  private disposed = false;

  private live = false;
  private timeLeft = 0;
  private liveT = 0;
  private rockAcc = 0;
  private rocking = false;
  private rockCatches = 0;
  private cratesLeft = NEED;
  private nextAuto = 0;

  constructor(private game: Game) {
    (game as any).stripMilkFloatTip = this;
    this.nextAuto = game.time + 120;
    this.group.name = 'strip-milk-float-tip';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: 0x2fbf71, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef4ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    this.makePed(); // hidden until a run is live
    this.crateGroup.visible = false;
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    // At rest: only this MILK sign and the ring in the constructor.
    props.add(this.group, 'neon', { x: CX, y: 3.2, z: CZ, rotY: Math.PI / 2, text: 'MILK', color: 0xffc42a });
    this.crateGroup.position.set(CRATE_X, 0, CRATE_Z);
    this.group.add(this.crateGroup);
  }

  private makePed() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.41));
      m.object.position.set(CX - 1.8, 0, CZ - 1.5);
      m.object.rotation.y = Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      m.object.visible = false;
      this.group.add(m.object);
      this.ped = m;
    } catch { /* ped is dressing only */ }
  }

  /** 6 crates, one merged mesh: 4 on the ground, 2 stacked on top. `left` trims from the top. */
  private rebuildCrates() {
    if (this.crateMesh) { this.crateGroup.remove(this.crateMesh); this.crateMesh = null; }
    if (this.crateGeo) { this.crateGeo.dispose(); this.crateGeo = null; }
    const spots: [number, number, number, number][] = [
      [-0.48, 0.43, 0.45, 0x1a5fa8], [0.48, 0.43, 0.45, 0xf2ead8],
      [-0.48, 0.43, -0.45, 0xf2ead8], [0.48, 0.43, -0.45, 0x1a5fa8],
      [-0.48, 1.29, 0, 0xf2ead8], [0.48, 1.29, 0, 0x1a5fa8],
    ];
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < this.cratesLeft && i < spots.length; i++) {
      const [sx, sy, sz, col] = spots[i];
      const g = new THREE.BoxGeometry(0.88, 0.86, 0.88).toNonIndexed();
      g.translate(sx, sy, sz);
      parts.push(tint(g, col));
      const lid = new THREE.BoxGeometry(0.92, 0.07, 0.92).toNonIndexed();
      lid.translate(sx, sy + 0.46, sz);
      parts.push(tint(lid, col === 0x1a5fa8 ? 0x9fc8f0 : 0xffffff));
    }
    if (!parts.length) return;
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.crateGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.crateGroup.add(mesh);
    this.crateMesh = mesh;
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.timeLeft = 60 + Math.floor(Math.random() * 31);
    this.liveT = 0;
    this.rockAcc = 0;
    this.rocking = false;
    this.rockCatches = 0;
    this.cratesLeft = NEED;
    this.rebuildCrates();
    this.crateGroup.visible = true;
    this.crateGroup.rotation.x = 0;
    if (this.ped) this.ped.object.visible = true;
    try {
      this.float = this.game.spawnVehicle('van', new THREE.Vector3(CX, 0.9, CZ), 0, 0xefe6c8);
      this.float.input.handbrake = true;
    } catch { this.float = null; }
    this.game.bus.emit('mission', { kind: 'start', id: 'strip-milk-float-tip', text: 'Catch crates on the rock' });
    this.game.hud.toast('MILK FLOAT TIPPING', 'Catch a crate only while the float rocks');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(CRATE_X, 1, CRATE_Z) });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.rocking = false;
    this.crateGroup.rotation.x = 0;
    this.crateGroup.visible = false;
    if (this.ped) this.ped.object.visible = false;
    if (this.float && !this.float.destroyed && this.game.player.vehicle !== this.float) {
      try { this.game.removeVehicle(this.float); } catch { /* gone */ }
    }
    this.float = null;
    this.cratesLeft = NEED;
    this.setHud('');
    this.nextAuto = this.game.time + AUTO_EVERY;
  }

  busy(): boolean { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, rocking: this.rocking, rockCatches: this.rockCatches, cratesLeft: this.cratesLeft, timeLeft: +this.timeLeft.toFixed(1), tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private catchCrate() {
    if (!this.live || this.disposed || this.cratesLeft <= 0) return;
    this.cratesLeft--;
    if (this.rocking) {
      this.rockCatches++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'milk float rock catch' });
      this.game.hud.toast(`ROCK CATCH ${this.rockCatches}/${NEED}`, `+${PAY.petty} dollars - caught on the rock`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CRATE_X, 1, CRATE_Z) });
      if (this.rockCatches >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'milk float load banked' });
        try { this.game.wanted.addHeat(-25); } catch { /* heat optional */ }
        this.game.bus.emit('mission', { kind: 'pass', id: 'strip-milk-float-tip' });
        this.game.hud.toast('LOAD BANKED', `+${PAY.job} dollars and 25 heat cleared`);
        this.stop();
        return;
      }
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'milk float still catch' });
      this.game.hud.toast('STILL FLOAT', 'Caught it still - -10 seconds, wait for the rock');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.45, position: new THREE.Vector3(CRATE_X, 1, CRATE_Z) });
      if (this.timeLeft <= 0) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'strip-milk-float-tip' });
        this.game.hud.toast('FLOAT SETTLED', 'Out of time - next tip in 6 minutes');
        this.stop();
        return;
      }
    }
    this.rebuildCrates();
    if (this.cratesLeft <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'strip-milk-float-tip' });
      this.game.hud.toast('CRATES GONE', `Only ${this.rockCatches}/${NEED} on the rock - no load pay`);
      this.stop();
    }
  }

  private openHour() { const h = this.game.gfx.timeOfDay; return h >= 18 && h < 24; }

  update(dt: number) {
    if (this.disposed) return;
    if (!this.live && this.openHour() && this.game.time >= this.nextAuto) this.start();
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    if (this.live && this.ped && dx * dx + dz * dz < 14400) this.ped.update(dt);
    if (!this.live) {
      this.ring.setVisible(true);
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && this.openHour() && (p.x - CRATE_X) ** 2 + (p.z - CRATE_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'strip-milk-float-join', x: CRATE_X, y: 1, z: CRATE_Z, r: 6, priority: 4,
          label: `Join the milk-float tip - ${NEED} crates on the rock`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.ring.setVisible(true);
    this.ring.setColor(this.rocking ? 0x7df9ff : 0x445566);
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'strip-milk-float-tip' });
      this.game.hud.toast('FLOAT SETTLED', 'Out of time - next tip in 6 minutes');
      this.stop();
      return;
    }
    this.liveT += dt;
    this.rockAcc += dt;
    if (this.rockAcc >= 0.1) { // 10 Hz rock check, only while live
      this.rockAcc = 0;
      this.rocking = Math.sin((this.liveT % PERIOD) / PERIOD * Math.PI * 2) > 0.45;
    }
    this.crateGroup.rotation.x = Math.sin((this.liveT % PERIOD) / PERIOD * Math.PI * 2) * 0.22;
    this.setHud(`MILK FLOAT ${this.rockCatches}/${NEED} on the rock - ${this.rocking ? 'ROCKING - catch now!' : 'still'} - ${Math.ceil(this.timeLeft)} s`);
    if (this.game.frameBlips && dx * dx + dz * dz < 90000) this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CRATE_X) ** 2 + (p.z - CRATE_Z) ** 2 < 12.25) {
      (this.game as any).interact?.offer({
        id: 'strip-milk-float-catch', x: CRATE_X, y: 1, z: CRATE_Z, r: 3.5, priority: 5, hold: 1,
        label: this.rocking ? `CATCH ON THE ROCK - ${this.rockCatches}/${NEED}` : `Float is still - wait for the rock (${this.rockCatches}/${NEED})`,
        act: () => this.catchCrate(),
      });
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.live = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    if (this.float && !this.float.destroyed && this.game.player.vehicle !== this.float) {
      try { this.game.removeVehicle(this.float); } catch { /* gone */ }
    }
    this.float = null;
    this.ring.remove();
    if (this.crateGeo) this.crateGeo.dispose();
    this.crateGeo = null;
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).stripMilkFloatTip;
  }
}
