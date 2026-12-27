/**
 * S2697 Film Shoot on Midline - extras wanted, no experience.
 * A film crew sets up on the pavement at (340, -204), 12 m east of the
 * x=328 road; the driving lane stays free. Every 2-3 in-game hours
 * (11:00-20:00) the director calls action for 60-90 s. Join as an extra,
 * stay inside the marked frame for 30 s and bank PAY.job - a car passing
 * on the road ruins the take and resets your hold. Stillness is the skill.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook, type LookKind } from '../entities/CharacterModel';

const CX = 340, CZ = -204; // anchor, on the pavement 12 m east of the x=328 road
const PX = 340, PZ = -204; // plaza centre, ground y 0
const FRAME_X = 340, FRAME_Z = -204, FRAME_R = 2.5;
const CAM_X = 343.5, CAM_Z = -209; // crane rail car on the pavement, arm 6 m along it to the frame
const NEAR = 300;
const HOLD_S = 30;
// Show spot: 340,2,-196,14,340,1,-204 (was 205,-205, inside a building).

export class MidlineFilmShoot implements System {
  static anchor = { x: CX, z: CZ, r: 120 };

  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // tent, crates, cones: run only
  private arm: THREE.Group | null = null; // crane arm pivot, drifts up and down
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
  private peds: CharacterModel[] = [];
  private disposed = false;
  private onDeath = () => { if (!this.disposed && this.joined) this.forfeit('Cut - you were down'); };

  constructor(private game: Game) {
    (game as any).midlineFilmShoot = this;
    this.group.name = 'midline-film-shoot';
    this.runGroup.name = 'midline-film-run';
    this.runGroup.visible = false;
    game.gfx.scene.add(this.group);
    this.group.add(this.runGroup);
    // At rest: only the SHOOT sign and one ring (below). Lamps, rig, set
    // dressing and peds all live in runGroup and appear only on a shoot.
    props.add(this.group, 'sign', { x: 340, y: 0, z: -199, rotY: Math.PI / 2, text: 'SHOOT', color: 0xffb03a });
    props.add(this.runGroup, 'lamp', { x: 340, z: -209.5 });
    props.add(this.runGroup, 'floodlight', { x: 340, z: -200.5, rotY: -Math.PI / 2 });
    props.add(this.runGroup, 'tent', { x: 340, z: -209, rotY: Math.PI / 2, color: 0x2f6fd8 });
    props.add(this.runGroup, 'crates', { x: 340, z: -208, rotY: -0.3 });
    props.add(this.runGroup, 'cones', { x: 339.5, z: -201.5, rotY: Math.PI / 2 });
    this.buildRig();
    this.buildSetDressing();
    this.frameRing = inst.add('ring', { x: FRAME_X, y: 0.06, z: FRAME_Z, scale: FRAME_R, color: 0xffcc33, owner: this.group, visible: true });
    this.makePeds();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', this.onDeath);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'midline-film', name: 'MIDLINE FILM', glyph: 'F', bg: '#8f1f2e',
        rows: () => [
          { t: this.active ? 'Camera rolling' : 'Film shoot on Midline', s: this.active ? `Hold the frame for ${HOLD_S} s` : `Next shoot 11:00-20:00, in ${Math.ceil(this.nextIn)}s`, c: '#ffcc33' },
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

  private tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    return g;
  }

  private buildRig() {
    // Rail car on two rails running along the pavement (z), dark steel, brass wheels.
    const steel = mats.std({ color: 0x2e343c, roughness: 0.45, metalness: 0.7 });
    const brass = mats.std({ color: 0xb8924e, roughness: 0.35, metalness: 0.85 });
    const geo = (g: THREE.BufferGeometry) => { this.myGeos.push(g); return g; };
    for (const rx of [CAM_X - 0.45, CAM_X + 0.45]) {
      const rail = new THREE.Mesh(geo(new THREE.BoxGeometry(0.12, 0.14, 11)), steel);
      rail.position.set(rx, 0.1, -204); rail.castShadow = false; this.runGroup.add(rail);
    }
    for (let i = 0; i < 6; i++) {
      const tie = new THREE.Mesh(geo(new THREE.BoxGeometry(1.5, 0.08, 0.3)), mats.std({ color: 0x4a3826, roughness: 0.9 }));
      tie.position.set(CAM_X, 0.05, -209.5 + i * 2.2); this.runGroup.add(tie);
    }
    const car = new THREE.Group(); car.name = 'midline-film-crane-car'; car.position.set(CAM_X, 0, CAM_Z); this.runGroup.add(car);
    const deck = new THREE.Mesh(geo(new THREE.BoxGeometry(1.6, 0.28, 2.6)), steel); deck.position.y = 0.42; car.add(deck);
    for (const wx of [-0.55, 0.55]) for (const wz of [-0.9, 0.9]) {
      const wheel = new THREE.Mesh(geo(new THREE.CylinderGeometry(0.3, 0.3, 0.16, 14).rotateZ(Math.PI / 2)), brass);
      wheel.position.set(wx, 0.3, wz); car.add(wheel);
    }
    const post = new THREE.Mesh(geo(new THREE.CylinderGeometry(0.14, 0.2, 2.3, 10)), steel); post.position.y = 1.7; car.add(post);
    // Arm pivots at the post head: 6 m along the pavement, counterweight behind,
    // camera head at the end with its lens pointing west at the frame.
    const arm = new THREE.Group(); arm.name = 'midline-film-arm'; arm.position.y = 2.85; car.add(arm); this.arm = arm;
    const boom = new THREE.Mesh(geo(new THREE.BoxGeometry(0.3, 0.3, 6.4)), steel); boom.position.set(0, 0, 2.9); arm.add(boom);
    const weight = new THREE.Mesh(geo(new THREE.BoxGeometry(0.95, 0.95, 0.7)), mats.std({ color: 0x1c2026, roughness: 0.5, metalness: 0.6 }));
    weight.position.set(0, -0.35, -1.1); arm.add(weight);
    const head = new THREE.Group(); head.position.set(0, 0, 6.0); arm.add(head);
    const body = new THREE.Mesh(geo(new THREE.BoxGeometry(1.0, 0.6, 1.3)), steel); body.castShadow = false; head.add(body);
    const lens = new THREE.Mesh(geo(new THREE.CylinderGeometry(0.24, 0.29, 0.6, 14).rotateZ(Math.PI / 2)), brass);
    lens.position.set(-0.8, 0, 0); head.add(lens);
    const top = new THREE.Mesh(geo(new THREE.BoxGeometry(0.7, 0.28, 0.7)), mats.std({ color: 0x3a4149, roughness: 0.6 }));
    top.position.set(0, 0.42, 0); head.add(top);
    this.rec = new THREE.Mesh(geo(new THREE.SphereGeometry(0.09, 10, 8)), this.recMat);
    this.rec.position.set(-0.4, 0.35, -0.5); this.rec.visible = false; head.add(this.rec);
  }

  private buildSetDressing() {
    // Director's chair (walnut, canvas seat) and a clapper board, west of the frame.
    const parts: THREE.BufferGeometry[] = [];
    const put = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0, rx = 0) => {
      if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); parts.push(this.tint(g.toNonIndexed(), hex)); parts[parts.length - 1].translate(x, y, z);
    };
    const cx = 341.2, cz = -200.6; // chair, facing west toward the frame
    for (const lx of [-0.28, 0.28]) { put(new THREE.BoxGeometry(0.06, 0.45, 0.06), 0x6b4a33, cx + lx, 0.225, cz + 0.2); put(new THREE.BoxGeometry(0.06, 0.45, 0.06), 0x6b4a33, cx + lx, 0.225, cz - 0.2); }
    put(new THREE.BoxGeometry(0.62, 0.05, 0.5), 0xefe4cc, cx, 0.46, cz);
    put(new THREE.BoxGeometry(0.62, 0.12, 0.05), 0x6b4a33, cx + 0.28, 0.75, cz);
    put(new THREE.BoxGeometry(0.62, 0.12, 0.05), 0x6b4a33, cx + 0.28, 0.55, cz);
    put(new THREE.BoxGeometry(0.06, 0.5, 0.06), 0x6b4a33, cx + 0.28, 0.35, cz + 0.2); put(new THREE.BoxGeometry(0.06, 0.5, 0.06), 0x6b4a33, cx + 0.28, 0.35, cz - 0.2);
    // clapper board at the foot of the chair, stripes up
    put(new THREE.BoxGeometry(0.34, 0.04, 0.12), 0x1c2026, cx + 0.9, 0.02, cz + 0.6);
    put(new THREE.BoxGeometry(0.34, 0.04, 0.12), 0x1c2026, cx + 0.9, 0.45, cz + 0.6, 0, -0.7);
    for (let i = 0; i < 3; i++) put(new THREE.BoxGeometry(0.08, 0.015, 0.12), 0xefe4cc, cx + 0.78 + i * 0.11, 0.46 + Math.sin(-0.7) * (i - 1) * 0.11 * 0, cz + 0.6);
    const merged = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; this.runGroup.add(mesh);
  }

  private makePeds() {
    const defs: { model: string; x: number; z: number; yaw: number; kind: LookKind; female: boolean; seed: number }[] = [
      { model: 'man', x: 339, z: -202, yaw: Math.PI, kind: 'business', female: false, seed: 0.41 }, // director, faces the frame
      { model: 'woman', x: 338.5, z: -208, yaw: Math.PI / 2, kind: 'casual', female: true, seed: 0.67 }, // extra, faces the camera
      { model: 'man', x: 338.5, z: -202.5, yaw: Math.PI / 2, kind: 'casual', female: false, seed: 0.89 },
    ];
    for (const d of defs) {
      try {
        const m = new CharacterModel(MODELS[d.model]);
        m.applyLook(randomLook(d.kind, d.female, () => d.seed));
        m.object.position.set(d.x, 0, d.z); m.object.rotation.y = d.yaw;
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.runGroup.add(m.object); this.peds.push(m);
      } catch { /* ped optional */ }
    }
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true; this.elapsed = 0; this.duration = 60 + Math.random() * 30;
    this.runGroup.visible = true;
    this.joined = false; this.paid = false; this.holdT = 0; this.lastResetT = -99;
    this.frameRing.setColor(0xff3344); this.frameRing.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'midline-film-shoot', text: 'Film shoot on Midline - hold the frame' });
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
    this.game.bus.emit('mission', { kind: 'fail', id: 'midline-film-shoot', text: why });
  }

  private endShoot(done: boolean) {
    if (!this.active) return;
    this.active = false; this.joined = false; this.holdT = 0;
    this.runGroup.visible = false;
    this.frameRing.setColor(0xffcc33);
    this.nextIn = 120 + Math.random() * 60; // 2-3 in-game hours (1 h = 60 real s)
    this.setHud('');
    this.game.bus.emit('mission', { kind: done ? 'pass' : 'fail', id: 'midline-film-shoot', text: done ? 'Take paid' : 'Shoot wrapped' });
  }

  private pay() {
    if (this.paid) return;
    this.paid = true; this.joined = false;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'extra on the Midline film shoot' });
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
    // 1 Hz: in-frame, on foot, and no car on the road near the plaza.
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) { this.forfeit('You left the set'); return; }
    if (Math.hypot(p.x - FRAME_X, p.z - FRAME_Z) > FRAME_R) { this.forfeit('You left the frame'); return; }
    this.holdT += 1;
    if (this.elapsed - this.lastResetT > 5) {
      for (const v of this.game.vehicles ?? []) {
        if (!v || v.destroyed || v === this.game.player.vehicle) continue;
        if ((v.position.x - FRAME_X) ** 2 + (v.position.z - FRAME_Z) ** 2 < 196 && Math.abs(v.speed ?? 0) > 2) { this.resetTake(); break; }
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
    if (this.active && (cam.x - PX) ** 2 + (cam.z - PZ) ** 2 < 120 * 120) {
      for (const m of this.peds) { try { m.update(d); } catch { /* clip loading */ } }
      if (this.arm) this.arm.rotation.x = Math.sin(this.game.time * 0.3) * 0.11 + Math.sin(this.game.time * 1.1) * 0.03;
    }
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
        id: 'midline-film-extra', x: FRAME_X, y: 1, z: FRAME_Z, r: 8, priority: 8,
        label: `Join as extra - hold the frame for ${PAY.job} dollars`,
        act: () => this.join(),
      });
      this.setHud('Camera rolling - join as an extra in the frame');
    } else if (Math.hypot(p.x - PX, p.z - PZ) < 30) {
      this.setHud(`Camera rolling - ${Math.ceil(this.duration - this.elapsed)}s left`);
    } else this.setHud('');
    if (this.elapsed >= this.duration) { if (this.joined) this.forfeit('Cut - the shoot wrapped'); this.endShoot(false); }
  }

  dispose() {
    this.disposed = true; this.active = false; this.joined = false;
    for (const m of this.peds) this.runGroup.remove(m.object);
    this.peds.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.frameRing.remove();
    for (const g of this.myGeos) g.dispose();
    this.recMat.dispose();
    this.hud?.remove();
    delete (this.game as any).midlineFilmShoot;
  }
}
