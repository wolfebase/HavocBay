import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';

const CX = 328, CZ = -266; // road centre (multiple of 82); props sit 11 m off on the sidewalk
const PX = CX + 11; // 339: sidewalk / desk / rooms
const NEAR = 300;
const RUN_SECS = 240;
const ROOM_Z = [-288, -276, -264];
const ROOM_NAMES = ['Lounge', 'Studio', 'Vault'];
const WIRE_COLS = [0xff4455, 0xffd23f, 0x39c8ff]; // red, amber, cyan
const WIRE_RATES = [0.72, 1.0, 1.35]; // three pitches from one tone file
const NOTE = '/assets/audio/kenney-digital-audio/tone1.ogg';
const VIEW = 13, HALF = 0.55;
const _m = new THREE.Matrix4();
const _eye = new THREE.Vector3();
const _you = new THREE.Vector3();
const _col = new THREE.Color();

interface Guard { model: CharacterModel; x: number; z: number; yaw: number; dir: number; alert: number; cone: THREE.Mesh; coneMat: THREE.MeshBasicMaterial; }
interface Room { z: number; name: string; panel: THREE.Mesh; mat: THREE.MeshStandardMaterial; ring: InstHandle; done: boolean; }

function flatTint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const a = new Float32Array(n.getAttribute('position').count * 3);
  for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}

export class PianoWireHeist implements System {
  static anchor = { x: PX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private rooms: Room[] = [];
  private guards: Guard[] = [];
  private wireBatch!: InstBatch;
  private startRing!: InstHandle;
  private alarmMat = mats.unique({ color: 0x441111, emissive: 0xff2211, emissiveIntensity: 0.4 });
  private blip: Blip = { x: PX, z: CZ, color: '#ff4455', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: 'show' | 'input' | 'done' = 'done';
  private room = 0;
  private pattern: number[] = [];
  private progress = 0;
  private showT = 0;
  private showIdx = -1;
  private interval = 0.62;
  private runT = 0;
  private acc = 0;
  private litState = -1;
  private completions = 0;
  private starting = false;
  private geos: THREE.BufferGeometry[] = [];
  private myMats: THREE.MeshStandardMaterial[] = [];

  constructor(private game: Game) {
    (game as any).pianoWireHeist = this;
    this.group.name = 'piano-wire-heist';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.startRing = inst.add('ring', { x: PX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false); });
  }

  private build() {
    // Hero dressing on the sidewalk, 11 m off the road centre, facing the street.
    props.add(this.group, 'desk', { x: PX, z: CZ, rotY: -Math.PI / 2, text: 'PIANO WIRE' });
    props.add(this.group, 'lamp', { x: PX + 1, z: CZ - 3.5, color: 0xffcf3f });
    props.add(this.group, 'neon', { x: PX, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'PIANO', color: 0xff4455 });
    props.add(this.group, 'crates', { x: PX + 1.5, z: CZ - 5.5, color: 0x8a5a3a });
    props.add(this.group, 'barrels', { x: PX + 1.5, z: CZ + 5.5, color: 0x2a6fd8 });
    // One merged kit: room frames, trim and the siren dome above the desk.
    const parts: THREE.BufferGeometry[] = [];
    for (const z of ROOM_Z) {
      const frame = new THREE.BoxGeometry(0.35, 3, 2.6); flatTint(frame, 0x39424a); frame.translate(PX + 2, 1.5, z); parts.push(frame);
      const trim = new THREE.BoxGeometry(0.12, 0.18, 2.7); flatTint(trim, 0xff4455); trim.translate(PX + 1.8, 3.05, z); parts.push(trim);
      const foot = new THREE.BoxGeometry(1.2, 0.18, 2.8); flatTint(foot, 0x22262b); foot.translate(PX + 1.4, 0.09, z); parts.push(foot);
    }
    const dome = new THREE.SphereGeometry(0.22, 8, 6); flatTint(dome, 0xff2211); dome.translate(PX, 3.4, CZ); parts.push(dome);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const kit = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.2 }));
      kit.castShadow = false; kit.receiveShadow = true; kit.matrixAutoUpdate = false; kit.updateMatrix();
      kit.name = 'piano-wire-kit'; kit.userData.noBatch = true;
      this.group.add(kit);
    }
    const panelGeo = new THREE.BoxGeometry(0.14, 1.5, 2.2);
    this.geos.push(panelGeo);
    for (let r = 0; r < ROOM_Z.length; r++) {
      const mat = mats.unique({ color: 0x22262b, roughness: 0.45, metalness: 0.6, emissive: 0xff4455, emissiveIntensity: 0.7 });
      this.myMats.push(mat);
      const panel = new THREE.Mesh(panelGeo, mat);
      panel.position.set(PX + 1.8, 1.55, ROOM_Z[r]); panel.castShadow = false; panel.userData.noBatch = true;
      this.group.add(panel);
      const ring = inst.add('ring', { x: PX + 1, y: 0.06, z: ROOM_Z[r], scale: 2.4, color: 0xff4455, owner: this.group, visible: false });
      this.rooms.push({ z: ROOM_Z[r], name: ROOM_NAMES[r], panel, mat, ring, done: false });
    }
    // One wire batch: 9 orbs, 3 per room, on the west face of each panel.
    this.wireBatch = inst.batch('orb', 9, { owner: this.group, base: new THREE.Matrix4().makeScale(0.18, 0.18, 0.18), color: 0x333333 });
    for (let i = 0; i < 9; i++) {
      _m.makeTranslation(PX + 1.7, 1.55, ROOM_Z[(i / 3) | 0] + (i % 3 - 1) * 0.7);
      this.wireBatch.setMatrixAt(i, _m);
      this.wireBatch.setColorAt(i, _col.setHex(0x333333));
    }
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 21 || h < 2; }
  private addHeat(h: number) {
    try { const w = (this.game as any).wanted ?? this.game.wanted; if (w && typeof w.addHeat === 'function') w.addHeat(h); } catch { /* toast-only */ }
  }
  private sound(path: string, x: number, z: number, rate = 1) {
    try { (this.game as any).audio?.play(path, { volume: 0.6, position: new THREE.Vector3(x, 1.5, z), rate }); } catch { /* no audio */ }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  start() { this.begin(); }
  stop() { this.end(false); }

  private async startHeist() {
    if (this.active || this.starting || this.disposed) return;
    if (!this.inHours()) { this.game.hud.toast('HEIST AT REST', 'The piano shop wires up 21:00 to 02:00'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT ONLY', 'Park the car - wire cutting is done by hand'); return; }
    this.starting = true;
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      try {
        const pick = await dlg.play([
          { who: 'Marisol', text: 'Three rooms, three piano phrases. Watch the wires light and listen - then cut them in that order.' },
          { who: 'player', text: 'Wrong wire?', choice: [{ label: 'Alarm, 20 heat, replay faster - deal', value: 'yes' }, { label: 'Not tonight', value: 'no' }] },
        ]);
        if (this.disposed || pick === 'no') { this.starting = false; return; }
      } catch { /* dialogue unavailable: carry on */ }
    }
    this.starting = false;
    this.begin();
  }

  private begin() {
    if (this.active || this.disposed) return;
    this.active = true; this.room = 0; this.runT = RUN_SECS; this.acc = 0;
    for (const r of this.rooms) { r.done = false; r.mat.emissive.setHex(0xff4455); r.mat.emissiveIntensity = 0.7; r.ring.setVisible(false); }
    this.spawnGuards();
    this.game.bus.emit('mission', { kind: 'start', id: 'piano-wire-heist', text: 'Play each 3-note phrase, then cut the wires in order' });
    this.game.hud.toast('PIANO WIRE HEIST', 'Listen to the phrase, then cut the wires in order');
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', PX, CZ);
    this.newPhrase();
  }

  private newPhrase() {
    this.pattern = [];
    for (let i = 0; i < 3; i++) this.pattern.push((Math.random() * 3) | 0);
    this.progress = 0;
    this.phase = 'show';
    this.showT = 0; this.showIdx = -1;
    this.setWire(-1);
    this.game.hud.toast(`ROOM ${this.room + 1}/3 - ${this.rooms[this.room].name}`, 'Watch and listen: 3 notes');
  }

  private setWire(idx: number) {
    if (idx === this.litState) return;
    this.litState = idx;
    const base = this.room * 3;
    for (let i = 0; i < 3; i++) {
      const done = this.phase === 'input' && i < this.progress;
      const lit = i === idx;
      this.wireBatch.setColorAt(base + i, _col.setHex(done ? 0x39e65a : lit ? WIRE_COLS[i] : 0x333333));
    }
  }

  private cutWire(i: number) {
    if (!this.active || this.phase !== 'input') return;
    if (i !== this.pattern[this.progress]) {
      this.addHeat(20);
      this.runT = Math.max(0, this.runT - 10);
      this.interval = Math.max(0.32, this.interval - 0.12); // replay faster
      this.game.hud.toast('WRONG WIRE!', 'Alarm! +20 heat, -10 seconds - phrase replaying faster');
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', PX, this.rooms[this.room].z, 1.2);
      this.sound('/assets/audio/kenney-interface-sounds/error_002.ogg', PX, this.rooms[this.room].z, 0.9);
      this.game.bus.emit('crime', { kind: 'piano-wire-wrong', heat: 0, position: this.game.player.position.clone() });
      this.rooms[this.room].mat.emissive.setHex(0xff2211);
      this.newPhrase(); // same room, fresh phrase, faster tempo
      return;
    }
    this.progress++;
    this.setWire(i);
    this.sound(NOTE, PX, this.rooms[this.room].z, WIRE_RATES[i]);
    if (this.progress >= this.pattern.length) {
      const r = this.rooms[this.room];
      r.done = true;
      r.mat.emissive.setHex(0x22aa44); r.mat.emissiveIntensity = 0.9;
      r.ring.setVisible(false);
      this.game.hud.toast(`ROOM CLEARED ${this.room + 1}/3`, `${r.name} - wires cut in tune`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', PX, r.z);
      this.room++;
      if (this.room >= this.rooms.length) this.end(true);
      else this.newPhrase();
    }
  }

  private spawnGuards() {
    this.dropGuards();
    const defs: Array<[number, number]> = [[PX + 1, -292], [PX + 1, -284], [PX + 1, -276], [PX + 1, -268]];
    for (let i = 0; i < defs.length; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.31 + i * 0.11));
      m.object.position.set(defs[i][0], 0, defs[i][1]);
      m.whenReady.then(() => { if (!this.disposed && this.active) m.play('walk', 0); }).catch(() => {});
      this.group.add(m.object);
      const coneGeo = new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
      this.geos.push(coneGeo);
      const coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false });
      const cone = new THREE.Mesh(coneGeo, coneMat);
      cone.position.set(defs[i][0], 0.08, defs[i][1]); cone.castShadow = false; cone.userData.noBatch = true;
      this.group.add(cone);
      this.guards.push({ model: m, x: defs[i][0], z: defs[i][1], yaw: i % 2 ? Math.PI : 0, dir: i % 2 ? -1 : 1, alert: 0, cone, coneMat });
    }
  }

  private dropGuards() {
    for (const g of this.guards) {
      this.group.remove(g.model.object);
      this.group.remove(g.cone);
      g.coneMat.dispose();
    }
    this.guards.length = 0;
  }

  private stepGuards(d: number) {
    // Patrol the sidewalk; sight check is 1 Hz (acc), movement is smooth.
    for (const g of this.guards) {
      g.z += g.dir * 1.6 * d;
      if (g.z > -257) { g.z = -257; g.dir = -1; }
      if (g.z < -305) { g.z = -305; g.dir = 1; }
      g.yaw = g.dir > 0 ? 0 : Math.PI;
      g.model.object.position.set(g.x, 0, g.z);
      g.model.object.rotation.y = g.yaw;
      g.model.locomote(1.6);
      g.model.update(d);
      g.cone.position.set(g.x, 0.08, g.z);
      g.cone.rotation.y = g.yaw;
    }
  }

  private checkSight() {
    // 1 Hz: guards spot a player standing in their cone with line of sight.
    const p = this.game.player.position;
    for (const g of this.guards) {
      const dx = p.x - g.x, dz = p.z - g.z;
      const dist = Math.hypot(dx, dz);
      if (dist < VIEW && dist > 0.5 && !this.game.player.vehicle) {
        const off = Math.atan2(dx, dz) - g.yaw;
        if (Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF && los(this.game, _eye.set(g.x, 1.6, g.z), _you.set(p.x, p.y + 0.6, p.z))) {
          g.alert = Math.min(1, g.alert + 0.5);
        } else g.alert = Math.max(0, g.alert - 0.5);
      } else g.alert = Math.max(0, g.alert - 0.5);
      g.coneMat.color.setHex(g.alert > 0.6 ? 0xff4433 : g.alert > 0.05 ? 0xffc833 : 0x66ff99);
      if (g.alert >= 1) {
        g.alert = 0.3;
        this.addHeat(30);
        this.game.hud.toast('GUARD SPOTTED YOU!', '+30 heat - step behind the piano crates');
        this.sound('/assets/audio/kenney-interface-sounds/error_003.ogg', g.x, g.z);
      }
    }
  }

  private end(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.phase = 'done';
    this.dropGuards();
    this.setWire(-1);
    for (const r of this.rooms) r.ring.setVisible(false);
    this.setHud('');
    if (ok) {
      this.completions++;
      this.game.bus.emit('mission', { kind: 'pass', id: 'piano-wire-heist' });
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'piano wire heist' });
      this.game.hud.toast('HEIST COMPLETE', `All 3 rooms cut in tune: +${PAY.heist} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'piano-wire-heist' });
      this.game.hud.toast('HEIST FAILED', 'The piano shop kept its wires');
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, phase: this.phase, room: this.room, progress: this.progress, patternLen: this.pattern.length, timeLeft: Math.max(0, Math.round(this.runT)), guards: this.guards.length, completions: this.completions, spot: `${PX},${CZ}` };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.dropGuards();
    for (const r of this.rooms) r.ring.remove();
    this.startRing.remove();
    this.wireBatch?.dispose();
    this.alarmMat.dispose();
    for (const m of this.myMats) m.dispose();
    for (const g of this.geos) g.dispose();
    this.setHud('');
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).pianoWireHeist;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    if (!this.active) {
      const open = this.inHours();
      const atDesk = (p.x - PX) ** 2 + (p.z - CZ) ** 2 < 36;
      this.startRing.setVisible(open && onFoot && atDesk);
      if (open && onFoot && atDesk && interact?.offer) {
        interact.offer({ id: 'piano-wire-start', x: PX, y: 1, z: CZ, r: 4, priority: 5, label: `Start piano wire heist - 3 rooms, finish +${PAY.heist} dollars`, act: () => void this.startHeist() });
      }
      this.setHud(atDesk && !open ? 'Piano heist closed - back 21:00 to 02:00' : '');
      return;
    }
    this.startRing.setVisible(false);
    this.runT -= d;
    if (this.runT <= 0) { this.runT = 0; this.end(false); return; }
    this.acc += d;
    if (this.acc >= 1) { this.acc -= 1; this.checkSight(); } // 1 Hz sight / sequence guard
    if (this.phase === 'show') {
      this.showT += d;
      const step = Math.floor(this.showT / this.interval);
      if (step !== this.showIdx) {
        this.showIdx = step;
        if (step < this.pattern.length) {
          this.setWire(this.pattern[step]);
          this.sound(NOTE, PX, this.rooms[this.room].z, WIRE_RATES[this.pattern[step]]);
        } else {
          this.phase = 'input';
          this.setWire(-1);
          this.game.hud.toast('YOUR CUT', 'Cut the 3 wires in the order you heard');
        }
      }
    }
    const room = this.rooms[this.room];
    if (room && !room.done) {
      room.ring.setVisible(true);
      this.blip.x = PX + 1; this.blip.z = room.z;
      this.game.frameBlips.push(this.blip);
      if (this.phase === 'input' && onFoot && interact?.offer) {
        for (let i = 0; i < 3; i++) {
          interact.offer({ id: `piano-wire-${this.room}-${i}`, x: PX + 1.7, y: 1.55, z: room.z + (i - 1) * 0.7, r: 1.6, priority: 8, label: `Cut wire ${i + 1} - ${this.progress}/${this.pattern.length}`, act: () => this.cutWire(i) });
        }
      } else if (this.phase === 'show' && interact?.offer && onFoot) {
        interact.offer({ id: 'piano-wire-listen', x: PX + 1.7, y: 1.55, z: room.z, r: 2, priority: 2, label: 'Listen to the phrase', act: () => {} });
      }
    }
    this.stepGuards(d);
    this.alarmMat.emissiveIntensity = this.phase === 'input' ? 0.25 : 1.4 + Math.sin(this.game.time * 8) * 0.6;
    const mm = Math.floor(Math.max(0, this.runT) / 60), ss = Math.floor(Math.max(0, this.runT) % 60);
    const txt = this.phase === 'show' ? 'LISTEN: WATCH THE WIRES' : `CUT ${this.progress}/${this.pattern.length} - ROOM ${this.room + 1}/3 ${room?.name ?? ''}`;
    this.setHud(`PIANO HEIST ${this.room}/3 - ${mm}:${ss < 10 ? '0' : ''}${ss} - ${txt}`);
  }
}
