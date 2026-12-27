/**
 * S4274 - Palm Strip Busker Jam: the ring is the jam. A busker plays on the
 * pavement east of street x=410 at (422, 20); six dancers ring him inside a
 * low rail. A jam auto-starts every 6 real minutes between 16:00 and 23:00
 * and lasts 60-90 s. Join with the one tap/E offer, then play only while the
 * ring dances: a still-ring play costs a 10 s wait. Six clean plays bank
 * PAY.job; a play that draws a cop adds 10 heat.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from './Bank';

const CX = 422, CZ = 20;
const PERIOD = 360; // 6 real minutes
const RAIL_R = 3.0, CROWD_R = 2.6;
const NEED = 6, STILL_COST = 10, PLAY_CD = 3;
const TURQ = 0x2fd8c8, CORAL = 0xff6b4a, SAND = 0xe8d0a0;
const SND = '/assets/audio/kenney-interface-sounds/';
const _pos = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  const c = new THREE.Color(hex), cnt = n.attributes.position.count, a = new Float32Array(cnt * 3);
  for (let i = 0; i < cnt; i++) c.toArray(a, i * 3);
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}
function part(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = tint(geo, hex);
  if (rx || ry || rz) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
  g.translate(x, y, z);
  return g;
}

export class PalmStripBuskerJam implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private folk: Crowd;
  private ring!: InstHandle;
  private lampMat = mats.unique({ color: 0x223333, emissive: CORAL, emissiveIntensity: 0.6, roughness: 0.4 });
  private lampGeo = new THREE.SphereGeometry(0.22, 10, 8);
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#2fd8c8', size: 9 };
  private disposed = false;
  private live = false;
  private joined = false;
  private dancing = false;
  private elapsed = 0;
  private duration = 75;
  private clean = 0;
  private misses = 0;
  private cdLeft = 0; // play cooldown (3 s) or still-ring penalty (10 s)
  private danceAcc = 0;
  private nextStart: number;
  private crowdPos: { x: number; z: number; yaw: number }[] = [];

  constructor(private game: Game) {
    (game as any).palmStripBuskerJam = this;
    this.nextStart = game.time + 8; // first jam soon, so the spot is never empty
    this.group.name = 'palm-strip-busker-jam';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);

    props.add(this.group, 'neon', { x: 425.2, y: 3.4, z: CZ, rotY: -Math.PI / 2, text: 'JAM', color: CORAL });
    props.add(this.group, 'lamp', { x: 424.6, z: CZ - 7, rotY: 0, color: TURQ });
    props.add(this.group, 'floodlight', { x: 424.6, z: CZ + 7, rotY: Math.PI, color: TURQ });

    this.buildSet();
    const lamp = new THREE.Mesh(this.lampGeo, this.lampMat);
    lamp.position.set(423.6, 1.7, CZ + 3.4);
    lamp.castShadow = false;
    this.group.add(lamp);

    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: RAIL_R, color: CORAL, owner: this.group });

    // 7 peds: index 0 is the busker, 1..6 the dancing ring.
    this.folk = crowd('beach', 7, { owner: this.group, act: (i) => (i === 0 ? 'work' : 'stand') });
    for (let i = 1; i < 7; i++) {
      const a = (i - 1) / 6 * Math.PI * 2;
      const x = CX + Math.sin(a) * CROWD_R, z = CZ + Math.cos(a) * CROWD_R;
      this.crowdPos.push({ x, z, yaw: Math.atan2(CX - x, CZ - z) });
      this.folk.setVisible(i, false);
    }
    this.placePeds();
    for (let i = 1; i < 7; i++) this.folk.setVisible(i, false); // ring gathers only while live

    try {
      this.car = game.spawnVehicle('sedan', new THREE.Vector3(417.3, 0.9, CZ - 6), Math.PI, 0x2fd8c8);
      this.car.input.handbrake = true; this.car.input.throttle = 0; this.car.input.steer = 0;
    } catch { this.car = null; }

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#8ef5e6;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private buildSet() {
    const parts: THREE.BufferGeometry[] = [
      part(new THREE.CircleGeometry(3.4, 28), SAND, CX, 0.03, CZ, -Math.PI / 2),
      part(new THREE.TorusGeometry(RAIL_R, 0.05, 8, 36), TURQ, CX, 1.05, CZ, Math.PI / 2),
    ];
    for (let i = 0; i < 8; i++) {
      const a = i / 8 * Math.PI * 2;
      parts.push(part(new THREE.CylinderGeometry(0.045, 0.045, 1.05, 8), CORAL, CX + Math.sin(a) * RAIL_R, 0.52, CZ + Math.cos(a) * RAIL_R));
    }
    // Case: open lid, base and a few coins, south of the busker.
    parts.push(part(new THREE.BoxGeometry(0.8, 0.18, 0.5), 0x8a5a30, CX, 0.09, CZ - 1.9));
    parts.push(part(new THREE.BoxGeometry(0.8, 0.05, 0.5), 0x6b4423, CX, 0.21, CZ - 1.9, -0.5, 0, 0));
    parts.push(part(new THREE.BoxGeometry(0.7, 0.04, 0.42), 0xa8763e, CX, 0.2, CZ - 1.7, 0.15, 0, 0));
    parts.push(part(new THREE.CylinderGeometry(0.05, 0.05, 0.02, 10), 0xffd23f, CX - 0.2, 0.22, CZ - 1.85));
    parts.push(part(new THREE.CylinderGeometry(0.05, 0.05, 0.02, 10), 0xffd23f, CX + 0.15, 0.22, CZ - 1.75));
    // Lamp pole under the jam lamp.
    parts.push(part(new THREE.CylinderGeometry(0.05, 0.06, 1.7, 8), 0x33524d, 423.6, 0.85, CZ + 3.4));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private placePeds() {
    this.folk.setAt(0, CX, 0, CZ - 0.7, Math.PI); // busker, facing the case
    for (let i = 1; i < 7; i++) {
      const c = this.crowdPos[i - 1];
      this.folk.setAt(i, c.x, 0, c.z, c.yaw);
    }
  }

  start() {
    if (this.disposed || this.live) return;
    this.live = true; this.joined = false; this.dancing = false;
    this.elapsed = 0; this.duration = 60 + Math.floor(Math.random() * 31);
    this.clean = 0; this.misses = 0; this.cdLeft = 0; this.danceAcc = 0;
    this.nextStart = this.game.time + PERIOD;
    for (let i = 1; i < 7; i++) { this.folk.setVisible(i, true); this.folk.act(i, 'dance'); }
    this.folk.act(0, 'work');
    this.placePeds();
    this.checkDance(true);
    this.game.hud.toast('PALM STRIP JAM', 'Join, then play only while the ring dances');
    this.sound('confirmation_001', 0.5);
  }

  stop() { this.end(false); }

  private end(finished: boolean) {
    if (!this.live) return;
    this.live = false; this.joined = false; this.cdLeft = 0;
    for (let i = 1; i < 7; i++) this.folk.setVisible(i, false);
    this.lampMat.emissive.setHex(CORAL); this.lampMat.emissiveIntensity = 0.5;
    if (finished) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'palm strip busker jam' });
      this.game.hud.toast('JAM BANKED!', `+${PAY.job} dollars - six clean plays`);
      this.sound('confirmation_001', 0.6);
    } else if (this.clean > 0) {
      this.game.hud.toast('JAM OVER', `${this.clean} clean play${this.clean === 1 ? '' : 's'} - six banks the jam`);
    }
    this.setHud('');
  }

  private checkDance(force: boolean) {
    const cycle = this.elapsed % 12;
    const now = cycle < 8; // 8 s dancing, then 4 s the ring catches its breath
    if (force || now !== this.dancing) {
      this.dancing = now;
      for (let i = 1; i < 7; i++) this.folk.act(i, now ? 'dance' : 'clap');
      this.lampMat.emissive.setHex(now ? TURQ : CORAL);
      this.ring.setColor(now ? TURQ : CORAL);
    }
    this.lampMat.emissiveIntensity = this.live && this.dancing ? 1.4 + Math.sin(this.elapsed * 8) * 0.5 : 0.5;
  }

  private join() {
    if (!this.live || this.joined) return;
    this.joined = true;
    this.game.hud.toast('IN THE RING', 'Play while the ring dances - a still ring costs 10 s');
    this.sound('click_001', 0.45);
  }

  private play() {
    if (!this.live || !this.joined || this.cdLeft > 0) return;
    if (!this.dancing) {
      this.misses++; this.cdLeft = STILL_COST;
      this.game.hud.toast('STILL RING!', 'No pay - wait for the dance, 10 s');
      this.sound('error_004', 0.5);
      return;
    }
    this.cdLeft = PLAY_CD; this.clean++;
    this.sound('drop_002', 0.55);
    if (Math.random() < 0.25) {
      try { this.game.wanted?.addHeat(10); } catch { /* heat optional */ }
      this.game.hud.toast('COP NOTICED!', `Play ${this.clean}/${NEED} - a cop adds 10 heat`);
    } else {
      this.game.hud.toast(`CLEAN PLAY ${this.clean}/${NEED}`, this.clean >= NEED ? 'Jam banked!' : 'Ring is dancing - keep playing');
    }
    if (this.clean >= NEED) this.end(true);
  }

  private sound(name: string, volume: number) {
    (this.game as any).audio?.play(`${SND}${name}.ogg`, { volume, position: _pos.set(CX, 1, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    if (!this.live && this.game.time >= this.nextStart) {
      const h = this.game.gfx.timeOfDay;
      if (h >= 16 && h < 23) this.start(); else this.nextStart = this.game.time + 30;
    }
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > 300 * 300) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;

    const p = this.game.player.position;
    const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 900; // 30 m

    if (this.live) {
      this.elapsed += dt;
      if (this.cdLeft > 0) this.cdLeft -= dt;
      this.danceAcc += dt;
      if (this.danceAcc >= 0.1) { this.danceAcc = 0; this.checkDance(false); } // 10 Hz only while live
      if (this.elapsed >= this.duration) { this.end(false); }
      else if (near) {
        this.game.frameBlips.push(this.blip);
        if (this.dancing) {
          const beat = (this.elapsed * 2.2) % 1;
          this.folk.beat(0, beat);
          for (let i = 1; i < 7; i++) this.folk.beat(i, (beat + i * 0.07) % 1);
        }
        if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
          (this.game as any).interact?.offer({
            id: 'palm-strip-jam', x: CX, y: 1, z: CZ, r: 6, priority: 5,
            label: !this.joined ? 'Join the busker jam - play to the ring'
              : this.cdLeft > 0 ? `Jam: wait ${Math.ceil(this.cdLeft)} s`
              : this.dancing ? `Play to the dancing ring - ${this.clean}/${NEED}` : `Play to the ring - still, ${this.clean}/${NEED}`,
            act: () => { if (this.joined) this.play(); else this.join(); },
          });
        }
        this.setHud(!this.joined ? 'Busker jam: join, then play only while the ring dances'
          : this.cdLeft > 0 ? `Wait ${Math.ceil(this.cdLeft)} s - ${this.clean}/${NEED} clean plays`
          : this.dancing ? `Ring dancing - play! ${this.clean}/${NEED}, ${Math.ceil(this.duration - this.elapsed)} s left`
          : `Ring still - ${this.clean}/${NEED}, ${Math.ceil(this.duration - this.elapsed)} s left`);
      } else this.setHud('');
    } else if (near && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
      this.setHud(`Busker jam every 6 minutes - next in ${Math.max(0, Math.ceil(this.nextStart - this.game.time))} s`);
    } else this.setHud('');
  }

  busy() { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, dancing: this.dancing, joined: this.joined, plays: this.clean, misses: this.misses, left: this.live ? Math.ceil(this.duration - this.elapsed) : 0 };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.ring?.remove();
    this.folk?.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry && m.geometry !== this.lampGeo) m.geometry.dispose();
    });
    this.lampGeo.dispose();
    this.lampMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).palmStripBuskerJam;
  }
}
