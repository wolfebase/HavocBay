/**
 * S3522 - Carnival Barker, rebuilt as a barker's podium on the x = -246
 * pavement at (-234, 94). The fun is: the crowd is the prize - the ring
 * only pays while the crowd ring is leaning in, so you build the lean,
 * not the shout. One raised podium with a striped canopy, a bell and a
 * prize shelf; the bell rings and the shelf lamp breathes on one unique
 * emissive material. One offer starts a 120-second show; hold to work
 * 1 s for a Lean Call while the crowd leans in for PAY.petty - a
 * flat-crowd call costs 10 s - and 6 leaning calls bank PAY.job.
 * At most 6 PropKit props, 2 own materials, one ring of at most 3 m.
 * game.pedestrians is optional (?.) and calls are tap offers on phones.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from './Bank';

const CX = -234, CZ = 94;          // podium front: 12 m east of the x = -246 road, 12 m north of the z = 82 road
const NEAR = 300;
const SHOW_SECONDS = 120;
const GOAL = 6;
const CYCLE = 8;                   // seconds between lean windows
const WINDOW_END = 4.6;             // lean window runs about 1.3 - 4.6 s into each cycle
const LEAN_ON = 0.4;
const CROWD_N = 8;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx || ry || rz) g.rotateX(rx), g.rotateY(ry), g.rotateZ(rz);
  g.translate(x, y, z);
  const ni = g.toNonIndexed();
  g.dispose();
  list.push(tint(ni, hex));
}

export class CarnivalBarker implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private calls = 0;
  private leanT = 0;
  private lean = 0;
  private callCd = 0;
  private bellT = 0;
  private pedBoost = false;
  private lastBand = -1;
  private shows = 0;
  private glowMat: THREE.MeshStandardMaterial;
  private bellPivot = new THREE.Group();
  private folk: Crowd;
  private ownGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).carnivalBarker = this;
    this.group.name = 'carnival-barker';
    game.gfx.scene.add(this.group);
    this.glowMat = mats.unique({ color: 0x3a2a00, emissive: 0xffb340, emissiveIntensity: 1.1, roughness: 0.4, metalness: 0.7 });
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.folk = crowd('casual', CROWD_N, { owner: this.group });
    for (let i = 0; i < CROWD_N; i++) this.folk.setVisible(i, false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false, 'You went down mid-show'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'bargo', name: 'BARGO', glyph: 'B', bg: '#8a2f1f',
        rows: () => [
          { t: 'Barker Podium', s: this.active ? `Leaning ${this.leaning() ? 'IN' : 'flat'} - ${this.calls}/${GOAL} calls - ${Math.ceil(this.timeLeft)}s left` : `Start a show - 6 lean calls pays ${PAY.job} dollars`, c: '#ffd23f' },
          { t: this.active ? 'Lean Call' : 'Start the show', s: this.active ? `Hold: leaning pays ${PAY.petty} dollars, flat costs 10s` : `Each lean call pays ${PAY.petty} dollars`, act: () => { if (this.active) this.leanCall(); else this.startShow(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    // At most 6 PropKit props, all on the pavement east of the lanes.
    props.add(this.group, 'neon', { x: CX - 1.4, y: 3.55, z: CZ, rotY: -Math.PI / 2, text: 'BARGO', color: 0xffb340 });
    props.add(this.group, 'lamp', { x: CX + 1.6, z: CZ - 2.6 });
    props.add(this.group, 'floodlight', { x: CX + 1.6, z: CZ + 2.6, rotY: -Math.PI / 2 });
    props.add(this.group, 'stall', { x: CX + 1.9, z: CZ, rotY: -Math.PI / 2, text: 'PRIZES', color: 0xc8322f });
    props.add(this.group, 'sign', { x: CX + 2.2, z: CZ - 2.6, rotY: -Math.PI / 2, text: 'LEAN\nIN', color: 0xffb340 });
    props.add(this.group, 'cones', { x: CX + 2.2, z: CZ - 2.4 });

    // One merged podium: steel platform, glass fascia, striped canopy, prize shelf.
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(2.6, 0.45, 3.4), 0x6b7a86, CX, 0.225, CZ);
    part(parts, new THREE.BoxGeometry(2.7, 0.07, 3.5), 0xf2a83b, CX, 0.48, CZ);
    part(parts, new THREE.BoxGeometry(0.6, 0.15, 2.4), 0x55636e, CX - 1.55, 0.075, CZ);
    part(parts, new THREE.BoxGeometry(0.5, 0.3, 2.4), 0x6b7a86, CX - 1.15, 0.15, CZ);
    part(parts, new THREE.BoxGeometry(0.1, 0.9, 3.0), 0x9fd8e8, CX - 1.28, 0.95, CZ);
    part(parts, new THREE.BoxGeometry(0.5, 0.1, 3.0), 0xb57f22, CX - 1.0, 1.44, CZ);
    part(parts, new THREE.BoxGeometry(0.12, 1.5, 3.2), 0x9fd8e8, CX + 1.28, 0.9, CZ);
    for (const px of [CX - 1.25, CX + 1.25]) for (const pz of [CZ - 1.6, CZ + 1.6])
      part(parts, new THREE.CylinderGeometry(0.07, 0.07, 3.2, 8), 0x9aa8b2, px, 1.6, pz);
    for (let i = 0; i < 6; i++)
      part(parts, new THREE.BoxGeometry(3.1, 0.08, 0.48), i % 2 ? 0xf2e6c8 : 0xd8322a, CX, 3.38, CZ - 1.5 + i * 0.6, 0, 0, -0.1);
    part(parts, new THREE.BoxGeometry(0.14, 0.34, 3.4), 0xf2a83b, CX - 1.62, 3.12, CZ);
    part(parts, new THREE.BoxGeometry(0.6, 0.07, 2.2), 0x8a5a3a, CX + 0.7, 1.15, CZ);
    part(parts, new THREE.BoxGeometry(0.07, 0.5, 0.07), 0x5a3a22, CX + 0.45, 0.85, CZ - 0.95);
    part(parts, new THREE.BoxGeometry(0.07, 0.5, 0.07), 0x5a3a22, CX + 0.45, 0.85, CZ + 0.95);
    const prizes = [0x2f9e8f, 0xff3b8d, 0xffb340];
    for (let i = 0; i < 3; i++)
      part(parts, new THREE.BoxGeometry(0.34, 0.34, 0.34), prizes[i], CX + 0.7, 1.36, CZ - 0.7 + i * 0.7);
    part(parts, new THREE.BoxGeometry(0.1, 0.1, 0.5), 0x9aa8b2, CX - 1.0, 1.72, CZ);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.ownGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Bell and shelf lamp share the one unique emissive material.
    const bellGeo = new THREE.CylinderGeometry(0.13, 0.22, 0.3, 12);
    const knobGeo = new THREE.SphereGeometry(0.06, 10, 8);
    this.ownGeos.push(bellGeo, knobGeo);
    const bell = new THREE.Mesh(bellGeo, this.glowMat);
    const knob = new THREE.Mesh(knobGeo, this.glowMat);
    knob.position.y = 0.2;
    bell.castShadow = false; knob.castShadow = false;
    this.bellPivot.add(bell, knob);
    this.bellPivot.position.set(CX - 1.0, 1.6, CZ);
    this.group.add(this.bellPivot);
    const lampGeo = new THREE.BoxGeometry(0.2, 0.2, 0.2);
    this.ownGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.glowMat);
    lamp.position.set(CX + 0.7, 1.72, CZ);
    lamp.castShadow = false;
    this.group.add(lamp);
  }

  private nearSpot(r: number): boolean {
    const p = this.game.player.position;
    return !this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < r * r;
  }

  private leaning(): boolean { return this.lean > (this.pedBoost ? 0.3 : LEAN_ON); }

  private ringBell(strength = 0.8) {
    this.bellT = Math.max(this.bellT, strength);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.55, position: new THREE.Vector3(CX, 1.6, CZ) }); } catch { /* optional */ }
  }

  private startShow() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    if (!this.nearSpot(6)) { this.game.hud.toast('BARGO PODIUM', 'Stand at the podium first'); return; }
    this.active = true;
    this.timeLeft = SHOW_SECONDS;
    this.calls = 0;
    this.leanT = 0.4; this.lean = 0;
    this.callCd = 0; this.pedBoost = false; this.lastBand = -1;
    for (let i = 0; i < CROWD_N; i++) { this.folk.setVisible(i, true); this.placeCrowd(i); this.folk.act(i, 'stand'); }
    this.ringBell();
    this.game.bus.emit('mission', { kind: 'start', id: 'carnival-barker', text: 'Call 6 prizes while the crowd leans in' });
    this.game.hud.toast('SHOW STARTED', `Bell rung - wait for the lean, then call - 6 calls pays ${PAY.job} dollars`);
    this.setHud('BARGO - wait for the crowd to lean in');
  }

  private placeCrowd(i: number) {
    const a = (-65 + (i / (CROWD_N - 1)) * 130) * Math.PI / 180; // arc on the west pavement, facing the podium
    const r = 2.3 - this.lean * 0.4;
    this.folk.setAt(i, CX - Math.cos(a) * r, 0, CZ + Math.sin(a) * r, Math.PI / 2);
  }

  private leanCall() {
    if (!this.active || this.callCd > 0 || this.disposed) return;
    this.callCd = 1.2;
    if (this.leaning()) {
      this.calls++;
      this.ringBell(0.6);
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'bargo lean call' });
      this.game.hud.toast(`PRIZE CALLED ${this.calls}/${GOAL}!`, `Crowd leaning in - +${PAY.petty} dollars`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1.5, CZ) }); } catch { /* optional */ }
      if (this.calls >= GOAL) {
        this.shows++;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'bargo show banked' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'carnival-barker', text: `6 lean calls - +${PAY.job} dollars` });
        this.game.hud.toast('SHOW BANKED!', `6 lean calls - +${PAY.job} dollars`);
        this.stop(true);
      }
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('FLAT CROWD', 'Nobody leaning in - 10 seconds lost');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1.5, CZ) }); } catch { /* optional */ }
      if (this.timeLeft <= 0) this.stop(false, `Time up - ${this.calls}/${GOAL} calls`);
    }
  }

  private pedTick() {
    try {
      const peds: { position?: THREE.Vector3 }[] = (this.game as any).pedestrians?.peds ?? [];
      let near = 0;
      for (let i = 0; i < peds.length && near < 2; i++) {
        const pp = peds[i].position; if (!pp) continue;
        if ((pp.x - CX) ** 2 + (pp.z - CZ) ** 2 < 196) near++;
      }
      this.pedBoost = near >= 2;
    } catch { /* pedestrians optional */ }
  }

  private stop(ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    for (let i = 0; i < CROWD_N; i++) this.folk.setVisible(i, false);
    this.setHud('');
    if (!ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'carnival-barker', text: why });
      this.game.hud.toast('SHOW OVER', why);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    // The bell swings and the shelf lamp breathes on the one unique material.
    if (this.bellT > 0) {
      this.bellT = Math.max(0, this.bellT - d * 1.2);
      const k = this.bellT / 0.8;
      this.bellPivot.rotation.z = Math.sin(this.game.time * 34) * 0.35 * k;
      this.bellPivot.position.y = 1.6 + Math.abs(Math.sin(this.game.time * 34)) * 0.04 * k;
    } else { this.bellPivot.rotation.z = 0; this.bellPivot.position.y = 1.6; }
    this.glowMat.emissiveIntensity = 1.0 + Math.sin(this.game.time * 3) * 0.45 + (this.active && this.leaning() ? 0.8 : 0) + this.bellT * 0.8;

    if (!this.active) {
      this.ring.set(CX, 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.2);
      this.ring.setColor(0xffd23f); this.ring.setVisible(true);
      this.game.frameBlips.push(this.blip);
      if (this.nearSpot(6)) {
        (this.game as any).interact?.offer({
          id: 'carnival-barker-show', x: CX, y: 1, z: CZ, r: 6, priority: 5,
          label: `Start the BARGO show - 6 lean calls pays ${PAY.job} dollars`,
          act: () => this.startShow(),
        });
        this.setHud(`BARGO PODIUM - start a show, call prizes only while the crowd leans in - shows ${this.shows}`);
      } else this.setHud('');
      return;
    }

    this.timeLeft -= d;
    this.callCd = Math.max(0, this.callCd - d);
    if (this.timeLeft <= 0) { this.stop(false, `Time up - ${this.calls}/${GOAL} calls`); return; }
    this.leanT += d;
    if (this.leanT >= CYCLE) this.leanT -= CYCLE;
    const rise = Math.max(0, Math.min(1, (this.leanT - 1.0) / 0.5));
    const fall = Math.max(0, Math.min(1, (WINDOW_END - this.leanT) / 0.5));
    this.lean = rise * fall;
    const band = this.leaning() ? 2 : this.lean > 0.15 ? 1 : 0;
    if (band !== this.lastBand) {
      this.lastBand = band;
      for (let i = 0; i < CROWD_N; i++) this.folk.act(i, band === 2 ? 'cheer' : band === 1 ? 'clap' : 'stand');
    }
    this.pedTickAcc += d;
    if (this.pedTickAcc >= 1) { this.pedTickAcc = 0; this.pedTick(); }
    if (Math.hypot(cam.x - CX, cam.z - CZ) < 120) for (let i = 0; i < CROWD_N; i++) this.placeCrowd(i);
    this.ring.set(CX, 0.06, CZ, 2.4 + this.lean * 0.5);
    this.ring.setColor(this.leaning() ? 0x3cdc5a : this.lean > 0.15 ? 0xffd23f : 0xff5a2a);
    this.ring.setVisible(true);
    this.game.frameBlips.push(this.blip);
    if (this.nearSpot(6)) {
      (this.game as any).interact?.offer({
        id: 'carnival-barker-lean-call', x: CX, y: 1, z: CZ, r: 6, priority: 6, hold: 1,
        label: this.callCd > 0 ? `Lean Call - ${Math.ceil(this.callCd)}s` : this.leaning() ? `LEAN CALL! Crowd leaning in - +${PAY.petty} dollars (${this.calls}/${GOAL})` : `Lean Call - crowd flat, call costs 10s (${this.calls}/${GOAL})`,
        act: () => this.leanCall(),
      });
    }
    this.setHud(`BARGO ${this.calls}/${GOAL} CALLS - ${this.leaning() ? 'CROWD LEANING - CALL NOW!' : 'CROWD FLAT - WAIT FOR THE LEAN'} - ${Math.ceil(this.timeLeft)}s LEFT`);
  }

  private pedTickAcc = 0;

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, lean: Math.round(this.lean * 100) / 100, leaning: this.active ? this.leaning() : false, calls: this.calls, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), shows: this.shows, crowd: CROWD_N, x: CX, z: CZ };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); } catch { /* already gone */ }
    this.folk.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.ownGeos) g.dispose();
    this.ownGeos.length = 0;
    this.glowMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).carnivalBarker;
  }
}
