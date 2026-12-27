import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import type { Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

// Neon Strip Mirror Chase - the reflection is the password.
// One dark shopfront carries a pink MIRROR neon and four mirrors, merged into a
// single mesh. During a chase the sign reflection sweeps the mirrors, one at a
// time; only a mirror catching the reflection answers a flash. A dark flash
// costs 10 seconds, a flash from the lane raises heat, and six answers bank
// PAY.job. The front and the parked kerb car sit on the pavement east of the
// street x = 164 (road edge x = 173), ground y 0. At rest only the MIRROR
// sign and one ring of 3 m show.
const CX = 176, CZ = -451;
const MIRROR_X = 177.2; // shopfront plane, facing the street (-x)
const KERB_X = 173; // road edge: flashing west of this is a flash into the lane
const NEAR = 300;
const NEED = 6;
const DURATION = 150;
const SWEEP_S = 2.2; // seconds the reflection rests on one mirror
const MIRROR_Z: readonly number[] = [CZ - 12, CZ - 4, CZ + 4, CZ + 12];
const PANE: readonly number[] = [0xff3df0, 0x35e0ff, 0xff3df0, 0x35e0ff];

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class NeonStripMirrorChase implements System {
  static anchor = { x: 176, z: -451, r: 45 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private parked: Vehicle | null = null;
  private answers = 0;
  private left = 0;
  private flashCd = 0;
  private lit = -1;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ff3df0', size: 9 };
  private ring: InstHandle;
  private refl: InstHandle;
  private lampMat = mats.unique({ color: 0x2a2a22, emissive: 0xff3df0, emissiveIntensity: 1.2, roughness: 0.4 });
  private lampGeo = new THREE.BoxGeometry(0.55, 0.4, 0.25);
  private mirrorGeo: THREE.BufferGeometry | null = null;

  constructor(private game: Game) {
    (game as any).neonStripMirrorChase = this;
    this.group.name = 'neon-strip-mirror-chase';
    game.gfx.scene.add(this.group);
    props.add(this.group, 'neon', { x: 176.8, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'MIRROR', color: 0xff3df0 });
    props.add(this.group, 'lamp', { x: 175, z: CZ + 8, color: 0xffe9a8 });
    props.add(this.group, 'floodlight', { x: 174.5, z: CZ - 5, rotY: -Math.PI / 2, color: 0xffe9a8 });
    props.add(this.group, 'cones', { x: 175, z: CZ + 5, rotY: -Math.PI / 2, color: 0xff7a1a });
    inst.add('pole', { x: 175, y: 0, z: CZ - 3, sy: 3.1, sx: 0.09, sz: 0.09, color: 0x555c66, owner: this.group });
    const lamp = new THREE.Mesh(this.lampGeo, this.lampMat);
    lamp.position.set(175, 3.3, CZ - 3);
    lamp.castShadow = false;
    this.group.add(lamp);
    this.buildFront();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff3df0, owner: this.group });
    this.refl = inst.add('ring', { x: MIRROR_X - 0.7, y: 0.06, z: MIRROR_Z[0], scale: 2.4, color: 0xff3df0, owner: this.group, visible: false });
    this.parkKerbCar();
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'mirror-chase', name: 'MIRROR CHASE', glyph: 'M', bg: '#ff3df0',
      rows: () => [
        { t: 'Neon Strip Mirror Chase', s: this.active ? `${this.answers}/${NEED} answers - ${Math.ceil(this.left)}s left` : `Stake ${PAY.petty} dollars - bank ${PAY.job} dollars`, c: '#ff9ef5' },
        { t: 'Start a chase', s: this.active ? 'Already live' : 'Go to the front at 176, -451', act: () => this.start() },
      ],
    });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ff9ef5;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  busy(): boolean { return this.active; }

  private parkKerbCar() {
    if (this.disposed) return;
    const v = this.game.spawnVehicle('sedan', new THREE.Vector3(171.6, 0.9, CZ + 9), Math.PI, 0x35e0ff);
    if (!v) return;
    v.input.handbrake = true;
    this.parked = v;
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const wall = new THREE.BoxGeometry(0.3, 4.6, 36).toNonIndexed();
    wall.translate(MIRROR_X + 0.2, 2.3, CZ);
    parts.push(tint(wall, 0x141c26));
    for (let i = 0; i < 4; i++) {
      const z = MIRROR_Z[i];
      const frame = new THREE.BoxGeometry(0.35, 3.4, 4.4).toNonIndexed();
      frame.translate(MIRROR_X, 1.7, z);
      parts.push(tint(frame, 0x14343a));
      const pane = new THREE.BoxGeometry(0.12, 2.9, 3.9).toNonIndexed();
      pane.translate(MIRROR_X - 0.14, 1.6, z);
      parts.push(tint(pane, PANE[i]));
      const trim = new THREE.BoxGeometry(0.2, 0.18, 4.6).toNonIndexed();
      trim.translate(MIRROR_X - 0.1, 3.45, z);
      parts.push(tint(trim, 0xffd23f));
      const sill = new THREE.BoxGeometry(0.5, 0.22, 4.6).toNonIndexed();
      sill.translate(MIRROR_X - 0.05, 0.12, z);
      parts.push(tint(sill, 0x39424e));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.mirrorGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.15, metalness: 0.85, emissive: 0x101820, emissiveIntensity: 0.6 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'neon strip mirror chase stake')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars stake needed`);
      return;
    }
    this.answers = 0; this.left = DURATION; this.flashCd = 0; this.lit = -1;
    this.active = true;
    this.refl.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-strip-mirror-chase', text: 'Flash only the mirror catching the reflection' });
    this.game.hud.toast('MIRROR CHASE', 'The reflection sweeps the mirrors - flash only the lit one');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  stop() { this.end(false, 'Chase over'); }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.lit = -1;
    this.refl.setVisible(false);
    this.lampMat.emissive.setHex(0xff3df0);
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'neon strip mirror chase' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'neon-strip-mirror-chase' });
    } else this.game.bus.emit('mission', { kind: 'fail', id: 'neon-strip-mirror-chase' });
    this.game.hud.toast(ok ? 'MIRROR CHASE BANKED' : 'CHASE LOST', why);
  }

  private flash(i: number) {
    if (!this.active || this.flashCd > 0) return;
    this.flashCd = 1;
    if (this.game.player.position.x < KERB_X) {
      this.game.wanted.addHeat(12);
      this.game.hud.toast('FLASH INTO THE LANE', '+12 heat - stay on the pavement');
    }
    if (i !== this.lit) {
      this.left -= 10;
      this.game.hud.toast('DARK MIRROR', 'No reflection there - 10 s lost');
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      if (this.left <= 0) this.end(false, 'The dark flash ran the clock out');
      return;
    }
    this.answers++;
    this.game.hud.toast('REFLECTION ANSWER', `${this.answers}/${NEED} - the mirror answered`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
    if (this.answers >= NEED) this.end(true, `6 reflection answers - +${PAY.job} dollars`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR) {
      this.group.visible = false;
      this.setHud('');
      return;
    }
    this.group.visible = true;
    if (this.active) {
      this.lampMat.emissiveIntensity = 1.6 + Math.sin(this.game.time * 9) * 1.1;
      const idx = Math.floor((DURATION - this.left) / SWEEP_S) % 4;
      if (idx !== this.lit) {
        this.lit = idx;
        this.refl.set(MIRROR_X - 0.7, 0.06, MIRROR_Z[idx], 2.4);
        this.refl.setColor(PANE[idx]);
        this.lampMat.emissive.setHex(PANE[idx]);
      }
    } else {
      this.lampMat.emissiveIntensity = 0.7 + Math.sin(this.game.time * 2) * 0.3;
    }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!this.active) {
      if (onFoot && Math.hypot(p.x - CX, p.z - CZ) < 7) {
        (this.game as any).interact?.offer({ id: 'neon-strip-mirror-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: `Start a Mirror Chase - ${PAY.petty} dollars stake, ${PAY.job} dollars banked`, act: () => this.start() });
        this.setHud('MIRROR CHASE - tap to start');
      } else this.setHud('');
      return;
    }
    this.left -= d;
    this.flashCd = Math.max(0, this.flashCd - d);
    if (this.left <= 0) { this.end(false, 'The reflection went dark'); return; }
    this.game.frameBlips.push(this.blip);
    if (onFoot) {
      let nearest = -1, best = 4.5 * 4.5;
      for (let i = 0; i < 4; i++) {
        const dx = p.x - (MIRROR_X - 0.7), dz = p.z - MIRROR_Z[i];
        const d2 = dx * dx + dz * dz;
        if (d2 < best) { best = d2; nearest = i; }
      }
      if (nearest >= 0) {
        const litNow = nearest === this.lit;
        (this.game as any).interact?.offer({ id: `neon-strip-mirror-flash-${nearest}`, x: MIRROR_X - 0.7, y: 1.6, z: MIRROR_Z[nearest], r: 4.5, priority: 5,
          label: litNow ? `Flash the lit mirror - ${this.answers}/${NEED}` : `Flash a mirror - ${this.answers}/${NEED} - is it lit?`, act: () => this.flash(nearest) });
      }
    }
    this.setHud(`MIRROR ${this.answers}/${NEED} - ${Math.ceil(this.left)}s - flash only the lit mirror`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, answers: this.answers, lit: this.lit, left: Math.max(0, Math.ceil(this.left)), parked: !!this.parked && !this.parked.destroyed };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.parked && !this.parked.destroyed && this.game.player.vehicle !== this.parked) {
      try { this.game.removeVehicle(this.parked); } catch { /* already gone */ }
    }
    this.parked = null;
    this.ring.remove();
    this.refl.remove();
    this.lampGeo.dispose();
    this.lampMat.dispose();
    this.mirrorGeo?.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).neonStripMirrorChase;
  }
}
