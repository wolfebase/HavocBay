import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 422, CZ = 60;
const NEAR = 300;
const RUN_S = 180;
const SHADOW_R = 3.2;
const MARKS: ReadonlyArray<readonly [number, number]> = [
  [422, 49], [428, 52], [429, 60], [427, 69], [422, 71], [424, 60],
];

const _c = new THREE.Color();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();

function tinted(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _c.set(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class PalmSeaplaneShadow implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private plane: THREE.Mesh | null = null;
  private planeGeo: THREE.BufferGeometry | null = null;
  private sandGeo: THREE.BufferGeometry | null = null;
  private ring: InstBatch;
  private marks: InstBatch;
  private restRing!: ReturnType<typeof inst.add>;
  private ped: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private left = RUN_S;
  private claimed: boolean[] = new Array(MARKS.length).fill(false);
  private stands = 0;
  private penalties = 0;
  private markCool: number[] = new Array(MARKS.length).fill(0);
  private flight = 0;
  private px = CX; private py = 40; private pz = CZ;
  private shx = CX; private shz = CZ;
  private heading = 0;
  private checkAcc = 0;
  private blip = { x: CX, z: CZ, color: '#2fd8ff', size: 9, job: true };

  constructor(private game: Game) {
    (game as any).palmSeaplaneShadow = this;
    this.group.name = 'palm-seaplane-shadow';
    game.gfx.scene.add(this.group);
    this.buildPlane();
    // At rest only the PLANE sign (above the ring, ground stays clear) and one 2.5 m ring on the pavement.
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ, text: 'PLANE', color: 0x14b8c4 });
    this.restRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0x14b8c4, owner: this.group });
    this.ring = inst.batch('ring', 1, { owner: this.group, base: new THREE.Matrix4().makeScale(SHADOW_R, SHADOW_R, SHADOW_R), color: 0x2fd8ff });
    this.ring.visible = false; // moving shadow ring appears only while a run is live
    this.marks = inst.batch('disc', MARKS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.6, 1.6, 1.6), color: 0xff9d3c });
    this.marks.visible = false; // ground marks appear only while a run is live
    this.placeMarks();
    this.buildPed();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.stop(); });
  }

  private buildPlane() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) => {
      const g = tinted(geo, hex);
      g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz);
      g.translate(x, y, z);
      parts.push(g);
    };
    const coral = 0xff6b4a, sand = 0xd8c49a, teal = 0x14b8c4, cream = 0xf2ead8, dark = 0x22303a;
    add(new THREE.CylinderGeometry(0.55, 0.4, 7.5, 10), 0, 0.7, 0, Math.PI / 2, 0, 0, coral);
    add(new THREE.BoxGeometry(9.5, 0.18, 1.9), 0, 1.15, 0.6, 0, 0, 0, teal);
    add(new THREE.BoxGeometry(1.7, 0.15, 3.4), 0, 1.15, -3.4, 0, 0, 0, teal);
    add(new THREE.BoxGeometry(0.18, 1.3, 1.5), 0, 1.7, -4.1, 0, 0, 0, coral);
    add(new THREE.BoxGeometry(1.5, 0.45, 3.6), -1.4, -0.35, 0.2, 0, 0, 0, sand);
    add(new THREE.BoxGeometry(1.5, 0.45, 3.6), 1.4, -0.35, 0.2, 0, 0, 0, sand);
    add(new THREE.BoxGeometry(0.35, 0.35, 3.4), -1.4, -0.55, 0.2, 0, 0, 0, dark);
    add(new THREE.BoxGeometry(0.35, 0.35, 3.4), 1.4, -0.55, 0.2, 0, 0, 0, dark);
    add(new THREE.CylinderGeometry(0.28, 0.28, 0.5, 8), 0, 0.85, 3.9, Math.PI / 2, 0, 0, dark);
    add(new THREE.BoxGeometry(0.12, 2.4, 0.5), 0, 0.85, 4.2, 0, 0, 0, dark);
    add(new THREE.BoxGeometry(2.4, 0.12, 0.5), 0, 0.85, 4.2, 0, 0, 0, sand);
    add(new THREE.BoxGeometry(1.1, 0.4, 2.2), 0, 1.15, 1.2, 0, 0, 0, cream);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.planeGeo = geo;
    this.plane = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.25 }));
    this.plane.visible = false; // seaplane appears only while a run is live
    this.plane.castShadow = false;
    this.plane.frustumCulled = false;
    this.group.add(this.plane);
  }

  private buildPed() {
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('beach', false, () => 0.44)); } catch { /* default look */ }
    m.object.position.set(CX + 2, 0, CZ + 3);
    m.object.rotation.y = -Math.PI / 2;
    m.object.visible = false; // spotter appears only while a run is live
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.group.add(m.object);
    this.ped = m;
  }

  private placeMarks() {
    for (let i = 0; i < MARKS.length; i++) {
      _m.makeTranslation(MARKS[i][0], 0.06, MARKS[i][1]);
      this.marks.setMatrixAt(i, _m);
      this.marks.setColorAt(i, _c.set(this.claimed[i] ? 0x3cdc5a : this.running ? 0xff9d3c : 0x6b7a80));
    }
  }

  start() {
    if (this.running || this.disposed) return;
    this.running = true;
    this.left = RUN_S;
    this.stands = 0;
    this.penalties = 0;
    this.claimed.fill(false);
    this.markCool.fill(0);
    if (this.plane) this.plane.visible = true;
    this.ring.visible = true;
    this.marks.visible = true;
    if (this.ped) this.ped.object.visible = true;
    this.placeMarks();
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-seaplane-shadow', text: 'Chase the shadow' });
    this.game.hud.toast('SEAPLANE SHADOW', `Stand in the shadow - 6 stands, ${RUN_S / 60} minutes`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.running) return;
    const won = this.stands >= MARKS.length;
    this.running = false;
    if (this.plane) this.plane.visible = false;
    this.ring.visible = false;
    this.marks.visible = false;
    if (this.ped) this.ped.object.visible = false;
    this.placeMarks();
    this.game.bus.emit('mission', { kind: won ? 'pass' : 'fail', id: 'palm-seaplane-shadow' });
    if (won) this.game.hud.toast('SHADOWS NAILLED', `Clean run clears heat${this.penalties === 0 ? '' : ' (marks tripped)'}`);
    else if (this.left <= 0) this.game.hud.toast('TIME UP', `${this.stands} of ${MARKS.length} stands`);
    else this.game.hud.toast('SHADOW RUN ENDED', `${this.stands} of ${MARKS.length} stands`);
  }

  busy(): boolean { return this.running; }

  private claimStand() {
    const p = this.game.player.position;
    if ((p.x - this.shx) ** 2 + (p.z - this.shz) ** 2 > (SHADOW_R + 0.6) ** 2) return;
    let best = -1; let bestD = 49;
    for (let i = 0; i < MARKS.length; i++) {
      if (this.claimed[i]) continue;
      const d = (MARKS[i][0] - this.shx) ** 2 + (MARKS[i][1] - this.shz) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best < 0) {
      this.game.hud.toast('NO MARK UNDER THE SHADOW', 'Wait until the shadow reaches a mark');
      return;
    }
    this.claimed[best] = true;
    this.stands++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'seaplane shadow stand' });
    this.game.hud.toast(`STAND ${this.stands}/${MARKS.length}`, `+${PAY.petty} dollars`);
    this.placeMarks();
    if (this.stands >= MARKS.length) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'six seaplane shadow stands' });
      if (this.penalties === 0) { try { this.game.wanted.addHeat(-25); } catch { /* heat optional */ } this.game.hud.toast('CLEAN RUN', `+${PAY.job} dollars, 25 heat cleared`); }
      else this.game.hud.toast('ALL SIX STANDS', `+${PAY.job} dollars`);
      this.stop();
    }
  }

  private shadowCheck() {
    const p = this.game.player.position;
    const inShadow = (p.x - this.shx) ** 2 + (p.z - this.shz) ** 2 <= (SHADOW_R + 0.4) ** 2;
    for (let i = 0; i < MARKS.length; i++) {
      if (this.claimed[i]) continue;
      if (this.markCool[i] > 0) continue;
      const onMark = (p.x - MARKS[i][0]) ** 2 + (p.z - MARKS[i][1]) ** 2 < 1.8 * 1.8;
      const shadowNearMark = (this.shx - MARKS[i][0]) ** 2 + (this.shz - MARKS[i][1]) ** 2 < 25;
      if (onMark && !shadowNearMark && !inShadow) {
        this.markCool[i] = 6;
        this.penalties++;
        this.left = Math.max(0, this.left - 10);
        this.game.hud.toast('WRONG MARK', 'Chase the shadow, not the paint - 10 seconds lost');
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !far;
    if (far) { this.setHud(''); return; }
    const raining = (this.game as any).weather?.raining === true;
    this.flight += d * (this.running ? 0.16 : 0.09) * (raining ? 1.15 : 1);
    const a = this.flight;
    this.px = CX + Math.cos(a) * 21;
    this.pz = CZ + Math.sin(a) * 16.5;
    this.py = 39 + Math.sin(a * 2) * 2.5;
    this.heading = Math.atan2(-Math.sin(a) * 21, Math.cos(a) * 16.5);
    const bank = Math.sin(a) * 0.55;
    if (this.plane) {
      _e.set(Math.sin(a * 2) * 0.03, this.heading, bank, 'YXZ');
      _q.setFromEuler(_e);
      this.plane.position.set(this.px, this.py, this.pz);
      this.plane.quaternion.copy(_q);
    }
    const tod = this.game.gfx.timeOfDay;
    const ox = -6 + Math.max(-3, Math.min(3, (tod - 12) * 0.4)) + (raining ? Math.sin(this.game.time * 0.7) * 1.2 : 0);
    const oz = 5 + Math.sin(this.game.time * 0.4) * 0.8;
    this.shx = Math.max(421, Math.min(429, this.px + ox));
    this.shz = Math.max(44, Math.min(76, this.pz + oz));
    _m.makeTranslation(this.shx, 0.08, this.shz);
    this.ring.setMatrixAt(0, _m);
    this.ring.setColorAt(0, _c.set(this.running ? 0x2fd8ff : 0x8fc9d4));
    if (this.running && this.ped && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 14400) this.ped.update(d);
    if (this.running) {
      this.left -= d;
      this.checkAcc += d;
      if (this.checkAcc >= 0.1) {
        this.checkAcc = 0;
        for (let i = 0; i < this.markCool.length; i++) if (this.markCool[i] > 0) this.markCool[i] -= 0.1;
        this.shadowCheck();
      }
      this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - this.shx) ** 2 + (p.z - this.shz) ** 2 < 14) {
        (this.game as any).interact?.offer({
          id: 'palm-seaplane-shadow-work', x: this.shx, y: 1, z: this.shz, r: 3.6, priority: 7, hold: 1,
          label: `Hold in the shadow - stand ${this.stands + 1}/${MARKS.length}, +${PAY.petty} dollars`,
          act: () => this.claimStand(),
        });
      }
      this.setHud(`SHADOW ${this.stands}/${MARKS.length} - ${Math.ceil(Math.max(0, this.left))}s left${this.penalties ? ` - ${this.penalties} mark trip${this.penalties > 1 ? 's' : ''}` : ''}`);
      if (this.left <= 0) this.stop();
    } else {
      if (!this.game.player.vehicle && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
          (this.game as any).interact?.offer({
            id: 'palm-seaplane-shadow-start', x: CX + 2, y: 1, z: CZ + 3, r: 6, priority: 4, hold: 1,
            label: `Chase the shadow - 6 stands, ${RUN_S / 60} minutes`,
            act: () => this.start(),
          });
        }
      }
      this.setHud('');
    }
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      stands: this.stands, penalties: this.penalties,
      timeLeft: Math.ceil(Math.max(0, this.left)),
      shadowX: Math.round(this.shx), shadowZ: Math.round(this.shz),
      planeX: Math.round(this.px), planeY: Math.round(this.py), planeZ: Math.round(this.pz),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.planeGeo?.dispose();
    this.sandGeo?.dispose();
    this.restRing?.remove();
    this.ring.dispose();
    this.marks.dispose();
    this.hud?.remove();
    delete (this.game as any).palmSeaplaneShadow;
  }
}
