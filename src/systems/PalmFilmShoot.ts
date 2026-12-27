/**
 * S2824 Palm Flats Film Shoot - the extra who steals the scene.
 * The fun is: the take is the score - hold the mark through three good
 * takes while the director calls cuts, so stillness, not speed, wins.
 * A crew sets up on the west pavement of street x = 328
 * (mark 317, -434, 11 m off the road centre; lanes stay free) every
 * 4 real minutes for 90 s. Join as an extra, stand in the ring and hold
 * still for 6 s per take: each good take pays PAY.petty, moving more
 * than 2 m from the mark fails it, and the director may call an early
 * cut (20%). Three good takes pay PAY.job on top.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook, type LookKind } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = 328, CZ = -410; // crossing / anchor, ground y 0, flat
const MARK_X = 317, MARK_Z = -434; // the extra's mark, on the west pavement of street x = 328
const MARK_R = 2;
const NEAR = 300;
const SHOOT_S = 90;
const INTERVAL_S = 240; // 4 real minutes
const TAKE_S = 6; // still seconds for one good take
const TAKES_NEEDED = 3;
const MOVE_LIMIT = 2; // metres from the mark that fails a take

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = (g.attributes.position.count);
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const out = tint(g.toNonIndexed(), hex);
  out.rotateX(rx); out.rotateY(ry); out.rotateZ(rz); out.translate(x, y, z);
  return out;
}
function addPart(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  parts.push(part(g, hex, x, y, z, rx, ry, rz));
}

export class PalmFilmShoot implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private setGroup = new THREE.Group(); // props + crew, only while a shoot is live
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: MARK_X, z: MARK_Z, color: '#ff3344', size: 9 };
  private active = false;
  private elapsed = 0;
  private nextIn = 4; // first shoot lands fast so the show spot is alive
  private pollT = 0;
  private joined = false;
  private takes = 0;
  private takeT = 0; // still seconds banked on the current take
  private cutRolled = false;
  private anchorX = MARK_X;
  private anchorZ = MARK_Z;
  private peds: CharacterModel[] = [];
  private camCar: Vehicle | null = null;
  private clapperGeo: THREE.BufferGeometry | null = null;
  private disposed = false;
  private onDeath = () => { if (!this.disposed && this.joined) this.unjoin('Cut - you were down'); };

  constructor(private game: Game) {
    (game as any).palmFilmShoot = this;
    this.group.name = 'palm-film-shoot';
    this.setGroup.name = 'palm-film-set';
    this.setGroup.visible = false;
    this.group.add(this.setGroup);
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: MARK_X, y: 0.06, z: MARK_Z, scale: 1.5, color: 0xffcc33, owner: this.group });
    // At rest only this SHOOT sign and the 3 m ring show; the set is live-only.
    props.add(this.group, 'neon', { x: 317.5, y: 3.4, z: -438, rotY: Math.PI / 2, text: 'SHOOT', color: 0xff3344 });
    this.buildSet();
    this.makePeds();
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', this.onDeath);
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'palm-film', name: 'PALM FILM', glyph: 'F', bg: '#b3122e',
        rows: () => [
          { t: this.active ? 'Camera rolling' : 'Film shoot on the pavement', s: this.active ? `Hold the mark - take ${Math.min(this.takes + 1, TAKES_NEEDED)} of ${TAKES_NEEDED}` : `Next shoot in ${Math.max(0, Math.ceil(this.nextIn))}s`, c: '#ffcc33' },
          { t: 'Call action now', s: `Extra pays ${PAY.petty} dollars a take`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, joined: this.joined, takes: this.takes, takeT: Math.round(this.takeT), elapsed: Math.round(this.elapsed), nextIn: Math.round(this.nextIn), busy: this.busy() };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  /** All six PropKit props on the west pavement strip x 315.8-317.5, plus the merged clapper. */
  private buildSet() {
    props.add(this.setGroup, 'lamp', { x: 316.8, z: -431.5 });
    props.add(this.setGroup, 'floodlight', { x: 317.3, z: -432.5, rotY: Math.PI / 2 });
    props.add(this.setGroup, 'desk', { x: 316.3, z: -437, rotY: Math.PI, text: 'CREW' });
    props.add(this.setGroup, 'cones', { x: 315.8, z: -435, rotY: Math.PI / 2 });
    const parts: THREE.BufferGeometry[] = [
      part(new THREE.BoxGeometry(0.56, 0.42, 0.04), 0x15171a, 0, 1.05, 0),
      part(new THREE.BoxGeometry(0.56, 0.05, 0.045), 0xe8e8e8, 0, 1.29, 0),
      part(new THREE.BoxGeometry(0.18, 0.05, 0.05), 0xe8e8e8, -0.18, 1.38, 0, 0, 0, -0.42),
      part(new THREE.BoxGeometry(0.18, 0.05, 0.05), 0x15171a, 0, 1.38, 0, 0, 0, -0.42),
      part(new THREE.BoxGeometry(0.18, 0.05, 0.05), 0xe8e8e8, 0.18, 1.38, 0, 0, 0, -0.42),
      part(new THREE.BoxGeometry(0.56, 0.06, 0.045), 0xff3344, 0, 0.92, 0.005),
      part(new THREE.CylinderGeometry(0.025, 0.025, 0.85, 8), 0x9aa3ad, 0, 0.42, 0),
      part(new THREE.BoxGeometry(0.5, 0.04, 0.5), 0x2a2d31, 0, 0.02, 0),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.clapperGeo = geo;
      const clapper = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.2 }));
      clapper.position.set(317.2, 0, -436.5); clapper.rotation.y = Math.PI / 2;
      clapper.castShadow = false;
      this.setGroup.add(clapper);
    }
  }

  private makePeds() {
    const defs: { model: string; x: number; z: number; yaw: number; kind: LookKind; female: boolean; seed: number }[] = [
      { model: 'woman', x: 317, z: -437.5, yaw: 0, kind: 'business', female: true, seed: 0.31 }, // director, faces the mark
      { model: 'man', x: 315.8, z: -439, yaw: Math.PI, kind: 'worker', female: false, seed: 0.57 }, // camera crew, faces the mark
    ];
    for (const d of defs) {
      try {
        const m = new CharacterModel(MODELS[d.model]);
        m.applyLook(randomLook(d.kind, d.female, () => d.seed));
        m.object.position.set(d.x, 0, d.z); m.object.rotation.y = d.yaw;
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.setGroup.add(m.object); this.peds.push(m);
      } catch { /* ped optional */ }
    }
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true; this.elapsed = 0;
    this.joined = false; this.takes = 0; this.takeT = 0; this.cutRolled = false;
    this.anchorX = MARK_X; this.anchorZ = MARK_Z;
    this.setGroup.visible = true;
    this.ring.setColor(0xff3344); this.ring.setVisible(true);
    this.spawnCamCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-film-shoot', text: 'Palm Flats film shoot - hold the mark' });
    this.game.hud.toast('ACTION!', 'Join as an extra and hold the mark');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(MARK_X, 1, MARK_Z) }); } catch { /* optional */ }
  }

  stop() { this.endShoot(false); }
  cancel() { this.endShoot(false); }
  abort() { this.endShoot(false); }

  private spawnCamCar() {
    if (this.camCar && !this.camCar.destroyed) return;
    try {
      // Kerb bay 6.5 m west of the road centre (328 -> 321.5), like the game's parked cars.
      this.camCar = this.game.spawnVehicle('van', new THREE.Vector3(321.5, 0.9, -434), Math.PI / 2, 0x2a6fd8);
      this.camCar.input.handbrake = true;
    } catch { this.camCar = null; }
  }

  private removeCamCar() {
    if (this.camCar && !this.camCar.destroyed && this.game.player.vehicle !== this.camCar) {
      try { this.game.removeVehicle(this.camCar); } catch { /* already gone */ }
    }
    this.camCar = null;
  }

  private join() {
    if (!this.active || this.joined || this.game.player.vehicle || this.game.dead) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - MARK_X, p.z - MARK_Z) > MARK_R + 1.5) return;
    this.joined = true; this.takeT = 0; this.cutRolled = false;
    this.anchorX = p.x; this.anchorZ = p.z;
    this.game.hud.toast('YOU ARE ON CAMERA', 'Hold still in the ring');
  }

  private unjoin(why: string) {
    if (!this.joined) return;
    this.joined = false; this.takeT = 0;
    this.game.hud.toast('CUT', why);
  }

  /** A failed take costs the take, not the job: stand back on the mark and hold again. */
  private failTake(why: string) {
    this.takeT = 0; this.cutRolled = false;
    const p = this.game.player.position;
    this.anchorX = p.x; this.anchorZ = p.z;
    this.game.hud.toast('TAKE FAILED', why);
  }

  private goodTake() {
    this.takes++; this.takeT = 0; this.cutRolled = false;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'good take on the Palm Flats film shoot' });
    this.game.hud.toast(`TAKE ${this.takes} - GOOD!`, `+${PAY.petty} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.takes >= TAKES_NEEDED) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'three good takes on the Palm Flats film shoot' });
      this.game.hud.toast('THREE GOOD TAKES', `+${PAY.job} dollars - you stole the scene!`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'palm-film-shoot', text: 'Three good takes' });
      this.endShoot(true);
    }
  }

  private endShoot(done: boolean) {
    if (!this.active) return;
    this.active = false; this.joined = false; this.takeT = 0;
    this.setGroup.visible = false;
    this.ring.setColor(0xffcc33);
    this.removeCamCar();
    this.nextIn = INTERVAL_S;
    this.setHud('');
    if (!done) this.game.bus.emit('mission', { kind: 'fail', id: 'palm-film-shoot', text: 'Shoot wrapped' });
  }

  private checkTake() {
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) { this.unjoin('You left the set'); return; }
    if (Math.hypot(p.x - MARK_X, p.z - MARK_Z) > MARK_R + 0.5) { this.failTake('You left the mark'); return; }
    if (Math.hypot(p.x - this.anchorX, p.z - this.anchorZ) > MOVE_LIMIT) { this.failTake('You moved more than 2 m'); return; }
    this.takeT++;
    if (this.takeT === 3 && !this.cutRolled) {
      this.cutRolled = true;
      if (Math.random() < 0.2) { this.failTake('The director called cut early'); return; }
    }
    if (this.takeT >= TAKE_S) this.goodTake();
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - MARK_X) ** 2 + (cam.z - MARK_Z) ** 2 > NEAR * NEAR;
    this.group.visible = !far;
    if (far) { this.setHud(''); return; }
    if (this.active && (cam.x - MARK_X) ** 2 + (cam.z - MARK_Z) ** 2 < 120 * 120) {
      for (const m of this.peds) { try { m.update(d); } catch { /* clip loading */ } }
    }
    if (!this.active) {
      this.nextIn -= d;
      if (this.nextIn <= 0) this.start();
      else this.setHud('');
      return;
    }
    this.elapsed += d;
    this.game.frameBlips.push(this.blip);
    this.pollT += d;
    if (this.pollT >= 1) {
      this.pollT -= 1;
      if (this.joined) this.checkTake();
    }
    const p = this.game.player?.position;
    if (!p || this.game.dead) { this.setHud(''); return; }
    if (this.joined) {
      this.setHud(`ON CAMERA - take ${Math.min(this.takes + 1, TAKES_NEEDED)} of ${TAKES_NEEDED} - hold still, ${TAKE_S - this.takeT}s left`);
    } else if (!this.game.player.vehicle && Math.hypot(p.x - MARK_X, p.z - MARK_Z) < 8) {
      (this.game as any).interact?.offer({
        id: 'palm-film-extra', x: MARK_X, y: 1, z: MARK_Z, r: 8, priority: 8,
        label: `Join as extra - hold the mark for ${PAY.petty} dollars a take`,
        act: () => this.join(),
      });
      this.setHud(`Camera rolling - ${Math.ceil(SHOOT_S - this.elapsed)}s left, join in the ring`);
    } else if (Math.hypot(p.x - CX, p.z - CZ) < 30) {
      this.setHud(`Camera rolling - ${Math.ceil(SHOOT_S - this.elapsed)}s left`);
    } else this.setHud('');
    if (this.elapsed >= SHOOT_S) { if (this.joined) this.unjoin('Cut - the shoot wrapped'); this.endShoot(false); }
  }

  dispose() {
    this.disposed = true;
    this.endShoot(false);
    this.removeCamCar();
    for (const m of this.peds) this.setGroup.remove(m.object);
    this.peds.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    this.clapperGeo?.dispose();
    this.clapperGeo = null;
    this.hud?.remove();
    delete (this.game as any).palmFilmShoot;
  }
}
