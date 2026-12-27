/**
 * S3901 - The Rust Docks Quay Piano: every note pays more, one wrong note feeds the heat.
 * Pavement east of street x = -492 at (-480, -440), facing the road. A 3-minute set for
 * PAY.petty: one key glows hotter each note, hold 1 s on the glowing key and the pay climbs
 * with the streak. A wrong key costs 10 s and raises the heat. Six in a row pays PAY.gig;
 * a clean set clears 25 heat. Banking early is the push-your-luck call: notes paid are
 * already yours, but every extra note is a hotter key.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = -480, CZ = -440;
const NEAR = 300;
const SET_S = 180, HOLD_S = 1, PENALTY = 10, STREAK_GIG = 6;
const KEY_X = CX - 0.95;
const KEY_Z = [-2, -1, 0, 1, 2].map((d) => CZ + d);

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) => {
  const g = new THREE.BoxGeometry(w, h, d);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return tint(flat(g), hex);
};

export class RustDocksQuayPiano implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // piano, lamp, orbs, pianist: visible only while a set is live
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private keyOrbs: InstBatch | null = null;
  private ring: InstHandle | null = null;
  private lampMat = mats.unique({ color: 0x1a1a22, emissive: 0x2fd8c8, emissiveIntensity: 1.2, roughness: 0.4 });
  private lampMesh: THREE.Mesh | null = null;
  private pianist: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private set = false;
  private left = 0;
  private target = 0;
  private streak = 0;
  private notes = 0;
  private wrongs = 0;
  private gigPaid = false;
  private checkAcc = 0;
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8c8', size: 8 };
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).rustDocksQuayPiano = this;
    this.group.name = 'rust-docks-quay-piano';
    this.runGroup.name = 'rust-docks-quay-piano-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.buildPianist();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9ff2e6;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'quay-piano', name: 'QUAY PIANO', glyph: 'P', bg: '#134e4a',
          rows: () => [{ t: 'Rust Docks Quay Piano', s: this.set ? `Set live - ${Math.ceil(this.left)}s left, streak ${this.streak}` : `Start a set - entry ${PAY.petty} dollars`, act: () => { if (!this.set) this.start(); } }],
        });
      } catch { /* phone app optional */ }
    }
  }

  private sound(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* no audio yet */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // Grand piano: extruded top-view outline (straight keyboard edge west, curved tail east).
    const shape = new THREE.Shape();
    shape.moveTo(-0.85, -1.25); shape.lineTo(-0.85, 1.25); shape.lineTo(0.55, 1.25);
    shape.quadraticCurveTo(1.35, 0.9, 1.3, 0); shape.quadraticCurveTo(1.35, -0.9, 0.55, -1.25); shape.closePath();
    const body = new THREE.ExtrudeGeometry(shape, { depth: 0.34, bevelEnabled: false });
    body.rotateX(-Math.PI / 2);
    body.translate(CX, 0.58, CZ);
    parts.push(tint(flat(body), 0x3d1f16));
    // Soundboard rim + keybed.
    parts.push(box(0.45, 0.1, 2.5, CX - 0.95, 0.95, CZ, 0x6b3a22));
    parts.push(box(1.6, 0.06, 2.3, CX + 0.2, 0.93, CZ, 0x8a5a2e));
    for (let i = 0; i < 5; i++) parts.push(box(0.55, 0.07, 0.85, KEY_X, 1.02, KEY_Z[i], 0xf2ead2));
    for (let i = 0; i < 4; i++) parts.push(box(0.4, 0.09, 0.32, KEY_X + 0.05, 1.04, CZ - 1.5 + i, 0x111111));
    // Open lid, hinged on the east edge and lifted.
    const lid = new THREE.BoxGeometry(1.7, 0.045, 2.1);
    lid.translate(-0.85, 0, 0); lid.rotateZ(0.42); lid.translate(CX + 0.75, 1.02, CZ);
    parts.push(tint(flat(lid), 0x4a2518));
    parts.push(box(0.08, 0.1, 2.2, CX + 0.72, 1.02, CZ, 0x2a140c));
    // Three legs, pedal lyre and stool.
    for (const [lx, lz] of [[-0.6, -1.05], [-0.6, 1.05], [0.95, 0]] as const) {
      const leg = new THREE.CylinderGeometry(0.05, 0.075, 0.58, 6);
      leg.translate(CX + lx, 0.29, CZ + lz);
      parts.push(tint(flat(leg), 0x241108));
    }
    parts.push(box(0.5, 0.08, 0.35, CX + 1.15, 0.45, CZ, 0x2a140c));
    parts.push(box(0.12, 0.08, 0.5, CX + 1.15, 0.4, CZ, 0xc8a24a));
    parts.push(box(0.6, 0.5, 0.55, CX - 1.85, 0.25, CZ, 0x5a2d1c));
    parts.push(box(0.64, 0.1, 0.58, CX - 1.85, 0.55, CZ, 0x8a5a2e));
    parts.push(box(0.55, 0.08, 0.55, CX - 2.9, 0.04, CZ + 1.2, 0x2a2a30)); // tip hat
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.15 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    // Key lamp on a unique emissive material (glows with the target key).
    const pole = new THREE.CylinderGeometry(0.04, 0.05, 1.5, 6);
    pole.translate(CX - 1.45, 0.75, CZ + 1.6);
    this.myGeos.push(flat(pole));
    const poleMesh = new THREE.Mesh(this.myGeos[this.myGeos.length - 1], mats.std({ color: 0x2a2a30, roughness: 0.5, metalness: 0.6 }));
    this.runGroup.add(poleMesh);
    const shade = new THREE.CylinderGeometry(0.16, 0.3, 0.28, 8);
    shade.translate(CX - 1.45, 1.62, CZ + 1.6);
    this.myGeos.push(flat(shade));
    this.lampMesh = new THREE.Mesh(this.myGeos[this.myGeos.length - 1], this.lampMat);
    this.myMats.push(this.lampMat);
    this.runGroup.add(this.lampMesh);
    // One orb per key: the glowing one is hotter and brighter.
    this.keyOrbs = inst.batch('orb', 5, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(0.16, 0.16, 0.16) });
    for (let i = 0; i < 5; i++) {
      this._m.makeTranslation(KEY_X - 0.2, 1.4, KEY_Z[i]);
      this.keyOrbs.setMatrixAt(i, this._m);
      this.keyOrbs.setColorAt(i, this._c.setHex(0x33504d));
    }
    // Rest front: one ring at the spot (owner = main group, so it stays when runGroup hides).
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.8, color: 0x2fd8c8, owner: this.group });
    props.add(this.group, 'neon', { x: CX - 3.2, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'PIANO', color: 0x2fd8c8 });
    props.add(this.runGroup, 'lamp', { x: CX + 2.2, z: CZ - 3.2, color: 0xffb85c });
    props.add(this.runGroup, 'floodlight', { x: CX + 2.6, z: CZ + 3.4, rotY: Math.PI, color: 0xffb85c });
  }

  private buildCar() {
    if (this.car) return;
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(-485.5, 0.9, CZ + 7), 0, 0xb3552a);
      if (v) { v.input.handbrake = true; this.car = v; }
    } catch { /* car optional */ }
  }

  private removeCar() {
    const v = this.car; this.car = null;
    if (v && !v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* already gone */ } }
  }

  private buildPianist() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.42));
      m.object.position.set(CX - 1.85, 0, CZ);
      m.object.rotation.y = Math.PI / 2;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.runGroup.add(m.object);
      this.pianist = m;
    } catch { /* ped optional */ }
  }

  private hotColor(): number {
    if (this.streak >= 4) return 0xff4a2a;
    if (this.streak >= 2) return 0xffb85c;
    return 0x2fd8c8;
  }

  private pickTarget() {
    let t = this.target;
    while (t === this.target) t = Math.floor(Math.random() * 5);
    this.target = t;
    this.keyOrbs?.setColorAt(t, this._c.setHex(this.hotColor()));
    this.ring?.set(KEY_X, 0.06, KEY_Z[t], 1.4);
    this.ring?.setColor(this.hotColor());
    this.lampMat.emissive.setHex(this.hotColor());
  }

  private start() {
    if (this.set || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'quay piano set')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed for a set`);
      return;
    }
    this.set = true; this.left = SET_S; this.streak = 0; this.notes = 0; this.wrongs = 0; this.gigPaid = false;
    this.runGroup.visible = true;
    this.buildCar();
    this.target = Math.floor(Math.random() * 5);
    this.pickTarget();
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
    this.game.bus.emit('mission', { kind: 'start', id: 'rust-docks-quay-piano', text: 'Quay piano set: play the glowing key' });
    this.game.hud.toast('SET LIVE', 'Hold the glowing key - each note pays more, a wrong key costs 10 s');
  }

  private endSet(banked: boolean) {
    if (!this.set) return;
    this.set = false;
    const clean = this.wrongs === 0 && this.notes > 0;
    this.game.bus.emit('mission', { kind: banked ? 'pass' : 'fail', id: 'rust-docks-quay-piano' });
    if (banked && clean) {
      try { this.game.wanted.addHeat(-25); } catch { /* wanted optional */ }
      this.game.hud.toast('CLEAN SET', `Banked - 25 heat cleared after ${this.notes} notes`);
    } else if (banked) {
      this.game.hud.toast('SET BANKED', `${this.notes} notes played, ${this.wrongs} wrong - heat stays`);
    } else {
      this.game.hud.toast('SET OVER', `Time up - ${this.notes} notes, ${this.wrongs} wrong`);
    }
    for (let i = 0; i < 5; i++) this.keyOrbs?.setColorAt(i, this._c.setHex(0x33504d));
    this.runGroup.visible = false;
    this.removeCar();
    this.ring?.set(CX, 0.06, CZ, 2.8); this.ring?.setColor(0x2fd8c8); this.ring?.setVisible(true);
    this.setHud('');
  }

  private stop() { this.endSet(false); }

  private playKey(i: number) {
    if (!this.set || this.disposed) return;
    if (i === this.target) {
      this.streak++; this.notes++;
      const pay = PAY.petty + (this.streak - 1) * 20;
      this.game.bus.emit('cash', { amount: pay, reason: 'quay piano note' });
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
      if (this.streak === STREAK_GIG && !this.gigPaid) {
        this.gigPaid = true;
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'quay piano six in a row' });
        this.game.hud.toast('SIX IN A ROW', `+${PAY.gig} dollars gig pay - one more note, hotter key`);
      } else {
        this.game.hud.toast('NOTE HIT', `+${pay} dollars - next key glows hotter`);
      }
      this.pickTarget();
    } else {
      this.streak = 0; this.wrongs++;
      this.left = Math.max(1, this.left - PENALTY);
      try { this.game.wanted.addHeat(15); } catch { /* wanted optional */ }
      this.sound('/assets/audio/kenney-interface-sounds/error_004.ogg');
      this.game.hud.toast('WRONG KEY', '-10 seconds - heat rises, streak lost');
    }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    this.game.frameBlips.push(this.blip);

    if (!this.set) {
      if (onFoot && nearPlayer) {
        (this.game as any).interact?.offer({
          id: 'quay-piano-start', x: CX, y: 1, z: CZ, r: 4, priority: 4,
          label: `Start a piano set - entry ${PAY.petty} dollars`,
          act: () => this.start(),
        });
        this.setHud('QUAY PIANO - start a 3-minute set');
      } else this.setHud('');
    } else {
      this.left -= dt;
      if (this.left <= 0) { this.endSet(false); return; }
      this.checkAcc += dt;
      if (this.checkAcc >= 0.1) { // key check 10 Hz only while live
        this.checkAcc = 0;
        this.lampMat.emissiveIntensity = 1.1 + Math.sin(this.game.time * 5) * 0.5 + this.streak * 0.15;
        this.ring?.set(KEY_X, 0.06, KEY_Z[this.target], 1.3 + Math.sin(this.game.time * 5) * 0.15);
      }
      if (onFoot && nearPlayer) {
        for (let i = 0; i < 5; i++) {
          const hot = i === this.target;
          (this.game as any).interact?.offer({
            id: `quay-piano-key-${i}`, x: KEY_X, y: 1, z: KEY_Z[i], r: 4, priority: hot ? 6 : 4, hold: HOLD_S,
            label: hot ? `Hold - glowing key ${i + 1} - pays ${PAY.petty + this.streak * 20} dollars` : `Hold - key ${i + 1} (wrong: -10 s, heat)`,
            act: () => this.playKey(i),
          });
        }
        (this.game as any).interact?.offer({
          id: 'quay-piano-bank', x: CX, y: 1, z: CZ, r: 4, priority: 2,
          label: 'Bank the set and stop playing',
          act: () => this.endSet(true),
        });
      }
      this.setHud(`QUAY PIANO - key ${this.target + 1} - streak ${this.streak} - ${Math.ceil(this.left)}s`);
    }
    if (this.pianist && dx * dx + dz * dz < 120 * 120) this.pianist.update(dt);
  }

  busy(): boolean { return this.set; }

  debug() {
    return {
      active: this.set,
      visible: this.group.visible,
      set: this.set,
      target: this.target,
      streak: this.streak,
      notes: this.notes,
      wrongs: this.wrongs,
      left: Math.ceil(this.left),
      car: !!this.car,
      ped: !!this.pianist,
    };
  }

  dispose() {
    this.disposed = true;
    this.set = false;
    this.removeCar();
    if (this.pianist) { this.pianist.object.parent?.remove(this.pianist.object); this.pianist = null; }
    this.keyOrbs?.dispose(); this.keyOrbs = null;
    this.ring?.remove(); this.ring = null;
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.setHud(''); this.hud?.remove(); this.hud = null;
    delete (this.game as any).rustDocksQuayPiano;
  }
}
