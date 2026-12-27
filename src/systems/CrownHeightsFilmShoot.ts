/**
 * S3742 Crown Heights Film Shoot - the director rebuild.
 * A camera rig on a tripod and a director ped on the pavement at (-16, 12),
 * north of street z = 0. The director only calls ACTION while you hold still:
 * stillness fills his patience, and one step over 2 m calls CUT and costs
 * 10 s. Hold to work 1 s in frame during ACTION for a clean take; 6 clean
 * takes in a 120 s shoot pay PAY.job for PAY.petty. At rest only the gold
 * FILM sign and one ring show.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -16, CZ = 12; // pavement centre, street z = 0, ground y 0
const FRAME_R = 3; // ring radius (at most 3 m)
const CAM_X = -13, CAM_Z = 12; // camera rig, east of the frame
const NEAR = 300;
const TAKE_GOAL = 6;
const DURATION = 120;
const ACTION_T = 3.5; // director holds ACTION this long
const CUT_COST = 10; // seconds of lockout for a cut

type Phase = 'wait' | 'action';

export class CrownHeightsFilmShoot implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  static spot = [-16, 2, -6, -16, 1, 12];

  private group = new THREE.Group();
  private restGroup = new THREE.Group();
  private setGroup = new THREE.Group();
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffcc33', size: 9 };
  private active = false;
  private paid = false;
  private elapsed = 0;
  private takes = 0;
  private phase: Phase = 'wait';
  private patience = 0;
  private actionT = 0;
  private penaltyT = 0;
  private anchorX = CX;
  private anchorZ = CZ;
  private actionX = CX;
  private actionZ = CZ;
  private director: CharacterModel | null = null;
  private lampMat = mats.unique({ color: 0x442200, emissive: 0xffcc33, emissiveIntensity: 0.6, roughness: 0.4 });
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private onDeath = () => { if (!this.disposed && this.active) this.endShoot(false); };

  constructor(private game: Game) {
    (game as any).crownHeightsFilmShoot = this;
    this.group.name = 'crown-heights-film-shoot';
    this.restGroup.name = 'crown-film-rest';
    this.setGroup.name = 'crown-film-set';
    this.setGroup.visible = false;
    this.group.add(this.restGroup, this.setGroup);
    this.game.gfx.scene.add(this.group);

    // At rest: only the gold FILM sign on the pavement edge (z 10.2, off the street) and the ring.
    props.add(this.restGroup, 'sign', { x: CX, z: 10.2, rotY: Math.PI, text: 'FILM', color: 0xffcc33 });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: FRAME_R, color: 0xffcc33, owner: this.group });

    this.buildRig();
    // Set dressing (hidden at rest): 5 more PropKit props, 6 in total.
    props.add(this.setGroup, 'floodlight', { x: -12.3, z: 10.9, rotY: -Math.PI / 2, color: 0xffcc33 });
    props.add(this.setGroup, 'tent', { x: -19.6, z: 13.4, rotY: Math.PI / 2, color: 0x8f1f2e });
    props.add(this.setGroup, 'stall', { x: -19.2, z: 10.9, rotY: Math.PI / 2, text: 'FILM CREW', color: 0xffcc33 });
    props.add(this.setGroup, 'neon', { x: -18.6, y: 4, z: 10.6, rotY: Math.PI / 2, text: 'FILMING', color: 0xffcc33 });
    props.add(this.setGroup, 'lamp', { x: -11.6, z: 10.8, color: 0xffcc33 });
    inst.add('shadow', { x: CAM_X, y: 0.05, z: CAM_Z, scale: 1.6, color: 0x000000, owner: this.setGroup });

    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('business', false, () => 0.31));
      m.object.position.set(-11.8, 0, 13.2);
      m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.setGroup.add(m.object);
      this.director = m;
    } catch { /* director optional */ }

    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', this.onDeath);
  }

  busy(): boolean { return this.active; }

  debug() { return { active: this.active, visible: this.group.visible, takes: this.takes, phase: this.phase, penaltyT: Math.round(this.penaltyT), elapsed: Math.round(this.elapsed) }; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  /** Camera on a tripod: one vertex-coloured merged mesh + take lamp and rig lamp on the one lamp material. */
  private buildRig() {
    const parts: THREE.BufferGeometry[] = [];
    const part = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const t = g.toNonIndexed();
      const n = t.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      t.setAttribute('color', new THREE.BufferAttribute(a, 3));
      t.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(1, 1, 1)));
      parts.push(t);
    };
    part(new THREE.BoxGeometry(1.1, 0.65, 1.5), 0x22262b, 0, 1.35, 0);
    part(new THREE.CylinderGeometry(0.24, 0.28, 0.55, 14), 0x111418, 0, 1.35, -1, Math.PI / 2);
    part(new THREE.BoxGeometry(0.7, 0.3, 0.7), 0x3a4149, 0, 1.85, 0);
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      part(new THREE.CylinderGeometry(0.05, 0.05, 1.5, 8), 0x9aa3ad, Math.sin(a) * 0.42, 0.72, Math.cos(a) * 0.42, Math.cos(a) * 0.45, 0, -Math.sin(a) * 0.45);
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    const rig = new THREE.Group();
    rig.name = 'film-camera-rig';
    rig.position.set(CAM_X, 0, CAM_Z);
    rig.rotation.y = Math.PI / 2; // lens (-z local) faces the frame to the west
    if (merged) {
      this.myGeos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.6 }));
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      rig.add(mesh);
    }
    const takeGeo = new THREE.SphereGeometry(0.09, 10, 8);
    this.myGeos.push(takeGeo);
    const takeLamp = new THREE.Mesh(takeGeo, this.lampMat);
    takeLamp.position.set(0, 2.1, 0); takeLamp.castShadow = false;
    rig.add(takeLamp);
    const rigGeo = new THREE.BoxGeometry(0.28, 0.18, 0.28);
    this.myGeos.push(rigGeo);
    const rigLamp = new THREE.Mesh(rigGeo, this.lampMat);
    rigLamp.position.set(-12.3, 2.3, 10.9); rigLamp.castShadow = false;
    this.setGroup.add(rigLamp);
    rig.updateMatrix(); rig.matrixAutoUpdate = false;
    this.setGroup.add(rig);
  }

  start() {
    if (this.active || this.disposed || this.game.dead || this.game.player.vehicle) return;
    if (!charge(this.game, PAY.petty, 'film shoot extra fee')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to join the shoot`);
      return;
    }
    this.active = true; this.paid = false; this.elapsed = 0; this.takes = 0;
    this.phase = 'wait'; this.patience = 0; this.penaltyT = 0;
    const p = this.game.player.position;
    this.anchorX = p.x; this.anchorZ = p.z;
    this.setGroup.visible = true;
    this.ring.setColor(0xff3344);
    this.lampMat.emissive.set(0xffcc33);
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-heights-film-shoot', text: 'Film shoot - hold still for the director' });
    this.game.hud.toast('ACTION - HOLD STILL', `Director calls takes when you stand still - ${TAKE_GOAL} clean takes pay ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
  }

  stop() { this.endShoot(false); }

  private beginAction() {
    const p = this.game.player.position;
    this.phase = 'action'; this.actionT = ACTION_T;
    this.actionX = p.x; this.actionZ = p.z;
    this.game.hud.toast('ACTION!', 'Hold still and hold to work - stay in frame');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  /** The take offer completed: a clean take only while ACTION holds, still and in the ring. */
  private cleanTake() {
    if (!this.active || this.phase !== 'action' || this.penaltyT > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - this.actionX, p.z - this.actionZ) > 2 || Math.hypot(p.x - CX, p.z - CZ) > FRAME_R) { this.cut('You drifted out of frame'); return; }
    this.takes++;
    this.game.hud.toast(`GOOD TAKE ${this.takes}/${TAKE_GOAL}`, 'Clean take - hold still again for the next');
    if (this.takes >= TAKE_GOAL) { this.pay(); return; }
    this.phase = 'wait'; this.patience = 0;
    this.anchorX = p.x; this.anchorZ = p.z;
  }

  /** One step over 2 m (or out of the ring) calls CUT: 10 s lockout, patience reset. */
  private cut(why: string) {
    if (!this.active || this.penaltyT > 0) return;
    this.phase = 'wait'; this.patience = 0; this.penaltyT = CUT_COST;
    const p = this.game.player.position;
    this.anchorX = p.x; this.anchorZ = p.z;
    this.lampMat.emissive.set(0xff2222);
    this.game.hud.toast('CUT!', `${why} - ${CUT_COST} s lockout, ${this.takes}/${TAKE_GOAL} takes kept`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private pay() {
    if (this.paid || !this.active) return;
    this.paid = true;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'extra on the Crown Heights film shoot' });
    this.game.hud.toast('TAKE PAID', `+${PAY.job} dollars - ${TAKE_GOAL} clean takes, cut!`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.endShoot(true);
  }

  private endShoot(done: boolean) {
    if (!this.active) return;
    this.active = false; this.paid = false; this.takes = 0; this.penaltyT = 0; this.phase = 'wait';
    this.setGroup.visible = false;
    this.ring.setColor(0xffcc33);
    this.setHud('');
    if (done) this.game.bus.emit('mission', { kind: 'pass', id: 'crown-heights-film-shoot', text: 'Shoot paid' });
    else this.game.bus.emit('mission', { kind: 'fail', id: 'crown-heights-film-shoot', text: 'Shoot wrapped' });
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !far;
    if (far) { this.setHud(''); return; }

    const p = this.game.player?.position;
    if (!this.active) {
      this.setGroup.visible = false;
      if (p && !this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'crown-film-start', x: CX, y: 1, z: CZ, r: 6, priority: 8,
          label: `Start film shoot - ${PAY.petty} dollars, ${TAKE_GOAL} takes pay ${PAY.job}`,
          act: () => this.start(),
        });
      }
      this.setHud('');
      return;
    }

    this.elapsed += d;
    if (this.elapsed >= DURATION) { this.endShoot(false); return; }
    this.game.frameBlips.push(this.blip);
    if (this.penaltyT > 0) this.penaltyT -= d;
    if (!p || this.game.dead || this.game.player.vehicle) { this.endShoot(false); return; }

    // One moving thing: the lamps share one emissive material, bright on ACTION, red on CUT.
    if (this.phase === 'action') this.lampMat.emissiveIntensity = 2 + Math.sin(this.game.time * 12) * 1;
    else if (this.penaltyT > 0) this.lampMat.emissiveIntensity = 0.3;
    else this.lampMat.emissiveIntensity = 0.6 + Math.sin(this.game.time * 3) * 0.2;
    if (this.penaltyT <= 0 && this.lampMat.emissive.getHex() === 0xff2222) this.lampMat.emissive.set(0xffcc33);

    if (this.director && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) {
      try {
        this.director.object.rotation.y = Math.atan2(p.x - this.director.object.position.x, p.z - this.director.object.position.z);
        this.director.update(d);
      } catch { /* clip loading */ }
    }

    const leftRing = Math.hypot(p.x - CX, p.z - CZ) > FRAME_R;
    if (this.phase === 'action') {
      this.actionT -= d;
      if (Math.hypot(p.x - this.actionX, p.z - this.actionZ) > 2 || leftRing) this.cut('You moved more than 2 m');
      else if (this.actionT <= 0) {
        this.phase = 'wait'; this.patience = 0;
        this.anchorX = p.x; this.anchorZ = p.z;
        this.game.hud.toast('NO TAKE', 'ACTION passed - hold still so the director calls again');
      } else {
        (this.game as any).interact?.offer({
          id: 'crown-film-take', x: CX, y: 1, z: CZ, r: 5, priority: 9, hold: 1,
          label: `Hold still - stay in frame ${this.takes}/${TAKE_GOAL}`,
          act: () => this.cleanTake(),
        });
      }
    } else if (this.penaltyT <= 0) {
      if (Math.hypot(p.x - this.anchorX, p.z - this.anchorZ) > 2 || leftRing) this.cut('You moved more than 2 m');
      else if (Math.hypot(p.x - this.anchorX, p.z - this.anchorZ) <= 1) {
        this.patience += d * 0.35;
        if (this.patience >= 1) this.beginAction();
      } else this.patience = Math.max(0, this.patience - d * 0.5);
    }

    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 900;
    if (!nearPlayer) this.setHud('');
    else if (this.penaltyT > 0) this.setHud(`CUT - ${Math.ceil(this.penaltyT)}s lockout - ${this.takes}/${TAKE_GOAL} takes`);
    else if (this.phase === 'action') this.setHud(`ACTION ${this.takes}/${TAKE_GOAL} - HOLD STILL!`);
    else this.setHud(`DIRECTOR WATCHING ${this.takes}/${TAKE_GOAL} - hold still, ${Math.ceil(DURATION - this.elapsed)}s left`);
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.setGroup.visible = false;
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).crownHeightsFilmShoot;
  }
}
