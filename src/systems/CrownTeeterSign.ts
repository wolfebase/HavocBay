/**
 * S3747 Crown Heights kerb: a street sign teeters over the pavement.
 * The sign is the balance - it only falls toward the high side, so you
 * steady it by working the LOW side, not by pushing the top. Hold 1 s on
 * the low side while the sign leans the other way for PAY.petty; a
 * high-side push costs 10 s. Six steadies bank PAY.job. Auto-starts every
 * 6 real minutes for 60-90 s. Pavement east of street x = 0; lanes free.
 * At rest only the TEETER sign + one ring; sign mesh, worker and car are live-only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 12.5, CZ = -220.5;
const NEAR = 300, PED_NEAR = 120;
const NEED = 6, AUTO_EVERY = 360, FALL_LEAN = 0.38;

export class CrownTeeterSign implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private liveGroup = new THREE.Group(); // teetering sign + worker: only while a run is live
  private pivot = new THREE.Group();
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private active = false;
  private disposed = false;
  private elapsed = 0;
  private duration = 75;
  private steadies = 0;
  private lean = 0;
  private leanV = 0;
  private autoAcc = 335; // first auto-start ~25 s after load, then every 6 real minutes
  private leanAcc = 0;
  private ped: CharacterModel | null = null;
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private onDeath = () => { if (!this.disposed && this.active) this.end(false, false); };

  constructor(private game: Game) {
    (game as any).crownTeeterSign = this;
    this.group.name = 'crown-teeter-sign';
    this.liveGroup.name = 'crown-teeter-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    this.game.gfx.scene.add(this.group);

    // Hero: one merged mesh - two posts, crossbar, panel and trim - pivoted
    // at ground centre so it teeters toward +/-z without sinking a post.
    const parts: THREE.BufferGeometry[] = [];
    const part = (hex: number, w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      const n = g.attributes.position.count;
      const col = new Float32Array(n * 3);
      const c = new THREE.Color(hex);
      for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(x, y, z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
        new THREE.Vector3(1, 1, 1));
      g.applyMatrix4(m);
      parts.push(g);
    };
    part(0x8a939c, 0.14, 3.3, 0.14, 0, 1.65, -1.15);          // posts
    part(0x8a939c, 0.14, 3.3, 0.14, 0, 1.65, 1.15);
    part(0x6b7480, 0.12, 0.12, 2.4, 0, 1.25, 0);               // crossbar
    part(0x1f7a6d, 0.08, 1.5, 2.6, 0, 2.75, 0);                // panel (faces +/-x)
    part(0xffd23f, 0.1, 0.12, 2.7, 0, 3.44, 0);                // top trim
    part(0xffd23f, 0.1, 0.12, 2.7, 0, 2.06, 0);                // bottom trim
    part(0xffd23f, 0.1, 1.5, 0.12, 0, 2.75, -1.34);            // edge trims
    part(0xffd23f, 0.1, 1.5, 0.12, 0, 2.75, 1.34);
    part(0xd8d2c4, 0.5, 0.08, 0.5, 0, 0.04, -1.15);            // base plates
    part(0xd8d2c4, 0.5, 0.08, 0.5, 0, 0.04, 1.15);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 }));
      mesh.castShadow = true; mesh.receiveShadow = true;
      this.pivot.add(mesh);
    }
    this.pivot.position.set(CX, 0, CZ);
    this.liveGroup.add(this.pivot);

    // At rest: only this TEETER sign + the one ring (scale 2.4) on the pavement.
    props.add(this.group, 'sign', { x: 15.2, z: CZ, rotY: -Math.PI / 2, text: 'TEETER', color: 0xffd23f });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.4, color: 0xffd23f, owner: this.group });

    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.31));
      m.object.position.set(CX + 1.4, 0, CZ + 2.4);
      m.object.rotation.y = Math.atan2(CX - (CX + 1.4), CZ - (CZ + 2.4));
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.liveGroup.add(m.object);
      this.ped = m;
    } catch { /* dressing only */ }

    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd23f;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', this.onDeath);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, steadies: this.steadies, need: NEED, lean: +this.lean.toFixed(3), left: this.active ? Math.ceil(this.duration - this.elapsed) : 0 };
  }

  start() {
    if (this.disposed || this.active) return;
    this.active = true;
    this.steadies = 0;
    this.elapsed = 0;
    this.duration = 60 + Math.floor(Math.random() * 31);
    this.lean = (Math.random() < 0.5 ? -1 : 1) * 0.14;
    this.leanV = 0;
    this.leanAcc = 0;
    this.liveGroup.visible = true;
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(14.2, 0.9, CZ - 6.5), Math.PI, 0x2a6fd8);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
    this.game.hud.toast('SIGN TEETERING', `Work the low side - 6 steadies, ${this.duration}s`);
    this.sound('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', 0.5);
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-teeter-sign', text: 'Steady the teetering sign' });
  }

  stop() { if (this.active) this.end(false, false); }

  private end(ok: boolean, announce = true) {
    this.active = false;
    this.lean = 0; this.leanV = 0;
    this.pivot.rotation.x = 0;
    this.liveGroup.visible = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.setHud('');
    if (!announce) return;
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-teeter-sign' });
      this.game.hud.toast('SIGN SAVED', `+${PAY.job} dollars bonus`);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-teeter-sign' });
      this.game.hud.toast('SIGN LOST', 'The teetering sign came down');
    }
  }

  private sound(url: string, volume: number) {
    try { (this.game as any).audio?.play(url, { volume, position: new THREE.Vector3(CX, 1.5, CZ) }); } catch { /* audio optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  /** The hold completed: judge by which side the player stands on. */
  private work() {
    if (this.disposed || !this.active) return;
    const p = this.game.player.position;
    const dz = p.z - CZ;
    if (Math.abs(this.lean) < 0.05 || Math.abs(dz) < 0.4) {
      this.game.hud.toast('WAIT FOR THE LEAN', 'Stand on the low side, opposite the lean');
      return;
    }
    if (dz * this.lean < 0) {
      // Low side: the sign is falling away from you - work here to steady it.
      const was = this.lean;
      this.steadies++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'teeter sign steady' });
      this.game.hud.toast(`STEADY ${this.steadies}/${NEED}`, `+${PAY.petty} dollars`);
      this.sound('/assets/audio/kenney-digital-audio/drop_002.ogg', 0.5);
      this.lean *= 0.35;
      this.leanV = -Math.sign(was) * 0.85; // swings to the other side: run round
      if (this.steadies >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'teeter sign saved' });
        this.end(true);
      }
    } else {
      // High side: pushing the top makes it worse, and burns 10 s.
      this.elapsed += 10;
      this.lean += Math.sign(this.lean) * 0.12;
      this.leanV += Math.sign(this.lean) * 0.5;
      this.game.hud.toast('HIGH SIDE!', 'Pushing the top -10 seconds. Work the low side');
      this.sound('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.5);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    this.autoAcc += dt;
    if (!this.active && this.autoAcc >= AUTO_EVERY) { this.autoAcc = 0; this.start(); }
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    this.liveGroup.visible = this.active;
    if (this.active && this.ped && dx * dx + dz * dz < PED_NEAR * PED_NEAR) this.ped.update(dt);

    if (!this.active) {
      this.setHud('');
      return;
    }
    this.elapsed += dt;
    if (this.elapsed >= this.duration) { this.end(false); return; }
    const d = Math.min(dt, 0.05);
    // Balance core (G2): gravity pulls the lean further over, wind gusts
    // shove it; the only fix is a low-side steady (work()).
    this.leanV += (this.lean * 3.4 + Math.sin(this.game.time * 1.7 + 1.3) * 0.55 - this.leanV * 0.55) * d;
    this.lean += this.leanV * d;
    this.pivot.rotation.x = this.lean;

    // Fall check, 10 Hz only while live.
    this.leanAcc += dt;
    if (this.leanAcc >= 0.1) {
      this.leanAcc = 0;
      if (Math.abs(this.lean) > FALL_LEAN) {
        this.sound('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', 0.6);
        this.end(false);
        return;
      }
    }

    this.game.frameBlips.push(this.blip);
    const low = this.lean > 0.07 ? 'south' : this.lean < -0.07 ? 'north' : '';
    this.setHud(low ? `TEETER ${this.steadies}/${NEED} - low side: ${low} - ${Math.ceil(this.duration - this.elapsed)}s` : `TEETER ${this.steadies}/${NEED} - wait for the lean - ${Math.ceil(this.duration - this.elapsed)}s`);

    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'crown-teeter-sign', x: CX, y: 1, z: CZ, r: 4.2, priority: 6, hold: 1,
        label: low ? `Steady low side (${low}) - ${this.steadies}/${NEED}, +${PAY.petty} dollars` : `Steady the sign - ${this.steadies}/${NEED}`,
        act: () => this.work(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.ring?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    delete (this.game as any).crownTeeterSign;
  }
}
