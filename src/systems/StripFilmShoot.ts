/**
 * S2673 Film Shoot on the Strip - extras wanted, no experience.
 * A film crew sets up on the sidewalk plaza at (176, 94) - 12 m off the
 * x=164 road and 12 m off the z=82 road, lanes stay free. Every 2-3 in-game
 * hours (11:00-20:00) the director calls action for 60-90 s. Join as an
 * extra, stay inside the marked frame for 30 s and bank PAY.job - a car
 * passing on the road ruins the take and resets your hold.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook, type LookKind } from '../entities/CharacterModel';

const CX = 176, CZ = 82; // anchor / road corner (props sit 12 m north, on the plaza)
const PX = 184, PZ = 94; // studio car, ground y 0
const FRAME_X = 182, FRAME_Z = 94, FRAME_R = 2.6;
const CAM_X = 180, CAM_Z = 94; // camera rig, facing east at the car
const NEAR = 300;
const HOLD_S = 30;
const ROAD_X = 164;

export class StripFilmShoot implements System {
  static anchor = { x: CX, z: CZ, r: 120 };

  private group = new THREE.Group();
  private frameRing!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: PX, z: PZ, color: '#ff3344', size: 9 };
  private active = false;
  private elapsed = 0;
  private duration = 75;
  private nextIn = 6; // first shoot comes quickly so the show spot is alive
  private pollT = 0;
  private joined = false;
  private paid = false;
  private holdT = 0;
  private lastResetT = -99;
  private recMat = mats.uniqueBasic({ color: 0xff2222 });
  private rec: THREE.Mesh | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private carGroup: THREE.Group | null = null;
  private peds: CharacterModel[] = [];
  private disposed = false;
  private onDeath = () => { if (!this.disposed && this.joined) this.forfeit('Cut - you were down'); };

  constructor(private game: Game) {
    (game as any).stripFilmShoot = this;
    this.group.name = 'strip-film-shoot';
    this.game.gfx.scene.add(this.group);
    props.add(this.group, 'lamp', { x: 184, z: 100 }); // small FILMING lamp stays
    props.add(this.group, 'sign', { x: 183, z: 99, rotY: -Math.PI / 2, scale: 0.6, text: 'FILMING', color: 0xa33a3a });
    this.buildSet();
    this.buildRig();
    this.frameRing = inst.add('ring', { x: FRAME_X, y: 0.06, z: FRAME_Z, scale: FRAME_R, color: 0xffcc33, owner: this.group, visible: true });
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
        key: 'strip-film', name: 'FILM CREW', glyph: 'F', bg: '#8f1f2e',
        rows: () => [
          { t: this.active ? 'Camera rolling' : 'Film shoot on the Strip', s: this.active ? `Hold the frame for ${HOLD_S} s` : `Next shoot 11:00-20:00, in ${Math.ceil(this.nextIn)}s`, c: '#ffcc33' },
          { t: 'Call action now', s: `Extra pays ${PAY.job} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, joined: this.joined, paid: this.paid, holdT: Math.round(this.holdT), elapsed: Math.round(this.elapsed), duration: Math.round(this.duration), nextIn: Math.round(this.nextIn), hoursOpen: this.hoursOpen(), busy: this.busy() };
  }

  private hoursOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 20; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private ni(g: THREE.BufferGeometry) { return g.index ? g.toNonIndexed() : g; }
  // Studio front-half car on trestles at (184,94) + painted canvas along z=95.5.
  private buildSet() {
    const cream: THREE.BufferGeometry[] = [], coral: THREE.BufferGeometry[] = [], chrome: THREE.BufferGeometry[] = [], wood: THREE.BufferGeometry[] = [], dark: THREE.BufferGeometry[] = [];
    const box = (list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, rx = 0) => {
      const g = this.ni(new THREE.BoxGeometry(w, h, d)); if (rx) g.rotateX(rx); g.translate(x, y, z); list.push(g);
    };
    const car = new THREE.Group(); car.position.set(PX, 0, PZ); this.carGroup = car;
    // trestles (static, in main group) + front half of a rounded 1950s car, cut behind the seats
    const tr = new THREE.Group(); tr.position.set(PX, 0, PZ);
    box(wood, 0.14, 0.55, 0.14, -0.8, 0.27, -0.55); box(wood, 0.14, 0.55, 0.14, -0.8, 0.27, 0.55);
    box(wood, 0.14, 0.55, 0.14, 0.8, 0.27, -0.55); box(wood, 0.14, 0.55, 0.14, 0.8, 0.27, 0.55);
    box(wood, 0.24, 0.08, 1.3, -0.8, 0.56, 0); box(wood, 0.24, 0.08, 1.3, 0.8, 0.56, 0);
    this.group.add(tr);
    box(cream, 2.2, 0.5, 1.6, 0, 0.85, 0); // lower body
    box(coral, 0.9, 0.45, 1.5, -0.65, 1.28, 0); // hood, front at -x
    box(coral, 0.7, 0.08, 1.35, -0.55, 1.55, 0);
    box(cream, 0.08, 0.55, 1.4, -0.35, 1.75, 0, -0.35); // windscreen
    box(cream, 0.55, 0.5, 0.65, 0.45, 1.45, -0.38); box(cream, 0.55, 0.5, 0.65, 0.45, 1.45, 0.38); // seats, cut behind
    box(chrome, 0.12, 0.5, 1.3, -1.12, 0.9, 0); // grille
    box(dark, 0.1, 0.4, 1.1, 1.1, 0.9, 0); // clean cut face
    const mergeInto = (parent: THREE.Object3D, parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
      if (!geo) return; this.myGeos.push(geo);
      const m = new THREE.Mesh(geo, mat); m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); parent.add(m);
    };
    mergeInto(car, cream, mats.std({ color: 0xefe4cc, roughness: 0.35, metalness: 0.3 }));
    mergeInto(car, coral, mats.std({ color: 0xd9705a, roughness: 0.35, metalness: 0.3 }));
    mergeInto(car, chrome, mats.look('chrome'));
    mergeInto(car, dark, mats.std({ color: 0x22262b, roughness: 0.5, metalness: 0.4 }));
    mergeInto(tr, wood, mats.look('wood')); wood.length = 0; // used again below in world places: without this the trolley's planks lay at (0, 0) too
    const lampMat = mats.unique({ color: 0xfff2cc, emissive: 0xffc27a, emissiveIntensity: 1.4, roughness: 0.4 }); this.myMats.push(lampMat);
    for (const dz of [-0.55, 0.55]) { const g = this.ni(new THREE.SphereGeometry(0.14, 10, 8)); g.scale(0.7, 1, 1); g.translate(-1.15, 1.05, dz); this.myGeos.push(g); car.add(new THREE.Mesh(g, lampMat)); }
    this.group.add(car);
    // painted canvas 3.4 x 2.2 m on two wooden rollers along the plaza edge z=95.5
    const canvas: THREE.BufferGeometry[] = [], sky: THREE.BufferGeometry[] = [], sea: THREE.BufferGeometry[] = [], road: THREE.BufferGeometry[] = [];
    const sheet = (list: THREE.BufferGeometry[], w: number, h: number, x: number, y: number, z: number) => {
      const g = this.ni(new THREE.BoxGeometry(w, h, 0.03)); g.translate(x, y, z); list.push(g);
    };
    sheet(canvas, 3.4, 2.2, PX, 1.25, 95.5);
    const sun = this.ni(new THREE.SphereGeometry(0.22, 12, 8)); sun.scale(1, 1, 0.4); sun.translate(PX + 1.1, 2.0, 95.46); sky.push(sun);
    const r1 = this.ni(new THREE.CylinderGeometry(0.09, 0.09, 3.6, 10)); r1.rotateZ(Math.PI / 2); r1.translate(PX - 1.7, 0.09, 95.5); wood.push(r1);
    const r2 = this.ni(new THREE.CylinderGeometry(0.09, 0.09, 3.6, 10)); r2.rotateZ(Math.PI / 2); r2.translate(PX + 1.7, 0.09, 95.5); wood.push(r2);
    const leg = (x: number, z: number) => { const g = this.ni(new THREE.BoxGeometry(0.08, 2.2, 0.08)); g.translate(x, 1.1, z); wood.push(g); };
    leg(PX - 1.6, 95.5); leg(PX + 1.6, 95.5);
    sheet(sky, 3.36, 1.0, PX, 1.8, 95.46); // evening sky
    sheet(sea, 3.36, 0.55, PX, 1.0, 95.46); // sea
    sheet(road, 1.2, 0.5, PX - 0.6, 0.55, 95.46); // coast road
    mergeInto(this.group, canvas, mats.std({ color: 0xefe4cc, roughness: 0.9 }));
    mergeInto(this.group, sky, mats.std({ color: 0xd9705a, roughness: 0.9 }));
    mergeInto(this.group, sea, mats.std({ color: 0x4f8a7a, roughness: 0.9 }));
    mergeInto(this.group, road, mats.std({ color: 0x4a525c, roughness: 0.9 }));
    mergeInto(this.group, wood, mats.look('wood'));
  }
  private buildRig() {
    const rig = new THREE.Group(); rig.name = 'film-camera-rig'; rig.position.set(CAM_X, 0, CAM_Z); rig.rotation.y = -Math.PI / 2;
    const geo = (g: THREE.BufferGeometry) => { this.myGeos.push(g); return g; };
    const body = new THREE.Mesh(geo(new THREE.BoxGeometry(1.1, 0.65, 1.5)), mats.std({ color: 0x22262b, roughness: 0.5, metalness: 0.5 }));
    body.position.set(0, 1.35, 0); body.castShadow = false;
    const lens = new THREE.Mesh(geo(new THREE.CylinderGeometry(0.24, 0.28, 0.55, 14).rotateX(Math.PI / 2)), mats.std({ color: 0x111418, roughness: 0.3, metalness: 0.7 }));
    lens.position.set(0, 1.35, -1.0);
    const top = new THREE.Mesh(geo(new THREE.BoxGeometry(0.7, 0.3, 0.7)), mats.std({ color: 0x3a4149, roughness: 0.6 }));
    top.position.set(0, 1.85, 0);
    rig.add(body, lens, top);
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      const leg = new THREE.Mesh(geo(new THREE.CylinderGeometry(0.05, 0.05, 1.5, 8)), mats.std({ color: 0x9aa3ad, roughness: 0.35, metalness: 0.8 }));
      leg.position.set(Math.sin(a) * 0.42, 0.72, Math.cos(a) * 0.42);
      leg.rotation.set(Math.cos(a) * 0.45, 0, -Math.sin(a) * 0.45);
      rig.add(leg);
    }
    this.rec = new THREE.Mesh(geo(new THREE.SphereGeometry(0.09, 10, 8)), this.recMat);
    this.rec.position.set(0.45, 1.6, -0.6); this.rec.visible = false;
    rig.add(this.rec);
    this.group.add(rig);
  }

  private makePeds() {
    const defs: { model: string; x: number; z: number; yaw: number; kind: LookKind; female: boolean; seed: number }[] = [
      { model: 'man', x: 182, z: 96.8, yaw: -Math.PI / 2, kind: 'business', female: false, seed: 0.31 }, // director, by the canvas
      { model: 'woman', x: 181, z: 92.2, yaw: 0, kind: 'casual', female: true, seed: 0.57 }, // extras face the camera
      { model: 'man', x: 185, z: 92.2, yaw: 0, kind: 'casual', female: false, seed: 0.83 },
    ];
    for (const d of defs) {
      try {
        const m = new CharacterModel(MODELS[d.model]);
        m.applyLook(randomLook(d.kind, d.female, () => d.seed));
        m.object.position.set(d.x, 0, d.z); m.object.rotation.y = d.yaw;
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.group.add(m.object); this.peds.push(m);
      } catch { /* ped optional */ }
    }
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true; this.elapsed = 0; this.duration = 60 + Math.random() * 30;
    this.joined = false; this.paid = false; this.holdT = 0; this.lastResetT = -99;
    this.frameRing.setColor(0xff3344); this.frameRing.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'strip-film-shoot', text: 'Film shoot on the Strip - hold the frame' });
    this.game.hud.toast('ACTION!', 'Join as an extra and hold still in the frame');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(PX, 1, PZ) }); } catch { /* optional */ }
  }

  stop() { this.endShoot(false); }

  private join() {
    if (!this.active || this.joined || this.paid || this.game.player.vehicle || this.game.dead) return;
    this.joined = true; this.holdT = 0;
    this.game.hud.toast('YOU ARE ON CAMERA', `Hold still in the frame for ${HOLD_S} seconds`);
  }

  private forfeit(why: string) {
    if (!this.joined) return;
    this.joined = false; this.holdT = 0;
    this.game.hud.toast('TAKE LOST', why);
    this.game.bus.emit('mission', { kind: 'fail', id: 'strip-film-shoot', text: why });
  }

  private endShoot(done: boolean) {
    if (!this.active) return;
    this.active = false; this.joined = false; this.holdT = 0;
    this.frameRing.setColor(0xffcc33);
    this.nextIn = 120 + Math.random() * 60; // 2-3 in-game hours (1 h = 60 real s)
    this.setHud('');
    if (done) this.game.bus.emit('mission', { kind: 'pass', id: 'strip-film-shoot', text: 'Take paid' });
    else this.game.bus.emit('mission', { kind: 'fail', id: 'strip-film-shoot', text: 'Shoot wrapped' });
  }

  private pay() {
    if (this.paid) return;
    this.paid = true; this.joined = false;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'extra on the film shoot' });
    this.game.hud.toast('TAKE PAID', `+${PAY.job} dollars - cut!`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.endShoot(true);
  }

  private resetTake() {
    if (this.holdT <= 0) return;
    this.holdT = 0; this.lastResetT = this.elapsed;
    this.game.hud.toast('CAR IN SHOT', 'A passing car ruined the take - hold again');
  }

  private checkTake() {
    // 1 Hz: in-frame, still enough, and no car on the road near the plaza.
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) { this.forfeit('You left the set'); return; }
    if (Math.hypot(p.x - FRAME_X, p.z - FRAME_Z) > FRAME_R) { this.forfeit('You left the frame'); return; }
    this.holdT += 1;
    if (this.elapsed - this.lastResetT > 5) {
      for (const v of this.game.vehicles ?? []) {
        if (!v || v.destroyed || v === this.game.player.vehicle) continue;
        if (Math.abs(v.position.x - ROAD_X) < 9 && Math.abs(v.position.z - PZ) < 16 && Math.abs(v.speed ?? 0) > 2) { this.resetTake(); break; }
      }
    }
    if (this.joined && this.holdT >= HOLD_S) this.pay();
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !far;
    if (far) { this.setHud(''); return; }
    if (this.carGroup) this.carGroup.rotation.x = Math.sin(this.game.time * 0.8) * 0.02;
    if (this.camNear(cam)) for (const m of this.peds) { try { m.update(d); } catch { /* clip loading */ } }
    if (this.rec) this.rec.visible = this.active && Math.floor(this.game.time * 2) % 2 === 0;

    if (!this.active && this.hoursOpen()) {
      this.nextIn -= d;
      if (this.nextIn <= 0) this.start();
    }
    if (!this.active) { this.setHud(''); return; }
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
      this.setHud(`ON CAMERA - hold still, ${Math.max(0, HOLD_S - Math.round(this.holdT))}s left`);
    } else if (!this.paid && !this.game.player.vehicle && Math.hypot(p.x - FRAME_X, p.z - FRAME_Z) < 8) {
      (this.game as any).interact?.offer({
        id: 'strip-film-extra', x: FRAME_X, y: 1, z: FRAME_Z, r: 8, priority: 8,
        label: `Join as extra - hold the frame for ${PAY.job} dollars`,
        act: () => this.join(),
      });
      this.setHud('Camera rolling - join as an extra in the frame');
    } else if (Math.hypot(p.x - PX, p.z - PZ) < 30) {
      this.setHud(`Camera rolling - ${Math.ceil(this.duration - this.elapsed)}s left`);
    } else this.setHud('');
    if (this.elapsed >= this.duration) { this.joined && this.forfeit('Cut - the shoot wrapped'); this.endShoot(false); }
  }

  private camNear(cam: THREE.Vector3): boolean { return (cam.x - PX) ** 2 + (cam.z - PZ) ** 2 < 120 * 120; }

  dispose() {
    this.disposed = true; this.active = false; this.joined = false;
    for (const m of this.peds) this.group.remove(m.object);
    this.peds.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.frameRing.remove();
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.recMat.dispose();
    this.hud?.remove();
    delete (this.game as any).stripFilmShoot;
  }
}
