import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

const CX = 13, CZ = 432;
const SH_X = 12.2, SH_Z = 424; // song shell: back on the house front (x 13.5), open to the street
const NEAR = 300;
const RUN_SECS = 240;
const BEAT = 0.6; // 100 BPM: the alarm pulses on this beat, you sing on the downbeat
const ON_BEAT = 0.18; // phase window either side of the beat
const SPIKE_LOCK = 1.2;
const _m = new THREE.Matrix4();
const _col = new THREE.Color();
const REG_Z = [424, 432, 440, 448, 456];
const REG_NAMES = ['Candle Register', 'Hymnal Register', 'Choir Register', 'Altar Register', 'Organ Register'];

interface Reg { x: number; z: number; name: string; cleared: boolean; }
interface Guard { model: CharacterModel; x: number; z: number; yaw: number; dir: number; }

function flatTint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const a = new Float32Array(n.getAttribute('position').count * 3);
  for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}

export class ChoirRobbery implements System {
  static anchor = { x: SH_X, z: SH_Z, r: 140 };
  private group = new THREE.Group(); // rest: SING sign + ring only
  private runGroup = new THREE.Group(); // run only: shell, registers, siren, desk, lamps
  private restRing!: InstHandle;
  private regs: Reg[] = REG_Z.map((z, i) => ({ x: CX, z, name: REG_NAMES[i], cleared: false }));
  private guards: Guard[] = [];
  private regBatch!: InstBatch;
  private ringBatch!: InstBatch;
  private sirenMat = mats.unique({ color: 0xff2211, emissive: 0xff2211, emissiveIntensity: 1.4 });
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private runT = 0;
  private heistT = 0;
  private beatIdx = -1;
  private cleared = 0;
  private spikes = 0;
  private lockT = 0;
  private nearIdx = -1;
  private nearAcc = 0;
  private completions = 0;
  private geoToDispose: THREE.BufferGeometry[] = [];
  private texes: THREE.Texture[] = [];

  constructor(private game: Game) {
    (game as any).choirRobbery = this;
    this.group.name = 'choir-robbery';
    this.runGroup.name = 'choir-robbery-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.restRing = inst.add('ring', { x: 12, y: 0.06, z: 424, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false); });
  }

  private makeChalk(): THREE.Mesh {
    const cv = document.createElement('canvas'); cv.width = 256; cv.height = 340;
    const c = cv.getContext('2d')!;
    c.fillStyle = '#2e3a34'; c.fillRect(0, 0, 256, 340);
    c.strokeStyle = '#d8c9a0'; c.lineWidth = 6; c.strokeRect(8, 8, 240, 324);
    c.fillStyle = '#f2ece0'; c.textAlign = 'center';
    c.font = '700 30px Rajdhani, Arial, sans-serif'; c.fillText("TONIGHT'S", 128, 58); c.fillText('SONG', 128, 96);
    c.font = '700 24px Rajdhani, Arial, sans-serif'; c.fillStyle = '#e8c96a'; c.fillText('Hymn of the', 128, 160); c.fillText('Harbour', 128, 192);
    c.font = '400 20px Rajdhani, Arial, sans-serif'; c.fillStyle = '#f2ece0'; c.fillText('sing on the', 128, 258); c.fillText('downbeat', 128, 288);
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
    this.texes.push(tex);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 1.45), mats.uniqueBasic({ map: tex, toneMapped: false }));
    m.castShadow = false; m.userData.noBatch = true;
    return m;
  }

  private build() {
    // At rest: only the SING sign + 2.5 m ring on the pavement.
    props.add(this.group, 'sign', { x: 12, z: 424, rotY: -Math.PI / 2, text: 'SING', color: 0x1f7a6d });
    // Run only: open-air song stage: half shell of seven curved wooden ribs (5 m wide, 3.4 m high, 2 m deep),
    // back on the house front at x 13.5, opening west to the street. One merged mesh + bulb string.
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, color: number) => { g.translate(x, y, z); parts.push(flatTint(g, color)); };
    for (let i = 0; i < 7; i++) {
      const rib = new THREE.TorusGeometry(2.5, 0.09, 8, 22, Math.PI); rib.rotateY(Math.PI / 2); rib.scale(1, 1.36, 1);
      add(rib, 11.6 + i * 0.3, 0, SH_Z, i % 2 ? 0x9a7b58 : 0x8a6c4c);
    }
    add(new THREE.BoxGeometry(0.12, 1.1, 5.2), 13.5, 0.55, SH_Z, 0x7a5230); // low back panel on the house front
    add(new THREE.BoxGeometry(2.1, 0.14, 5.2), SH_X, 0.07, SH_Z, 0x6b4a26); // stage floor
    add(new THREE.BoxGeometry(0.6, 0.3, 5.4), 10.9, 0.15, SH_Z, 0x9a7b58); // step 1
    add(new THREE.BoxGeometry(0.55, 0.2, 5.4), 10.3, 0.1, SH_Z, 0x8a6c4c); // step 2
    add(new THREE.BoxGeometry(0.55, 0.1, 5.4), 9.8, 0.05, SH_Z, 0x9a7b58); // step 3
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geoToDispose.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.userData.noBatch = true; this.runGroup.add(mesh);
    }
    const skin = new THREE.CylinderGeometry(2.5, 2.5, 2, 20, 1, true, 0, Math.PI);
    skin.rotateZ(Math.PI / 2); skin.scale(1, 1.36, 1); skin.translate(SH_X, 0, SH_Z);
    this.geoToDispose.push(skin);
    const skinMesh = new THREE.Mesh(skin, mats.std({ color: 0xf2ece0, roughness: 0.9, side: THREE.DoubleSide }));
    skinMesh.castShadow = false; skinMesh.matrixAutoUpdate = false; skinMesh.updateMatrix(); skinMesh.userData.noBatch = true;
    this.runGroup.add(skinMesh);
    // Warm bulbs along the front edge of the shell.
    const bulbParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 9; i++) {
      const a = (i / 8) * Math.PI;
      const s = new THREE.SphereGeometry(0.09, 8, 6); s.translate(11.45, Math.sin(a) * 3.4, SH_Z + Math.cos(a) * 2.5);
      bulbParts.push(s);
    }
    const bulbGeo = mergeGeometries(bulbParts.map((g) => g.toNonIndexed()), false);
    bulbParts.forEach((g) => g.dispose());
    if (bulbGeo) {
      this.geoToDispose.push(bulbGeo);
      const bulbs = new THREE.Mesh(bulbGeo, mats.unique({ color: 0xffd9a0, emissive: 0xffb84d, emissiveIntensity: 1.2 }));
      bulbs.castShadow = false; bulbs.matrixAutoUpdate = false; bulbs.updateMatrix(); bulbs.userData.noBatch = true;
      this.runGroup.add(bulbs);
    }
    // Chalk board with tonight's song on an easel, by the steps.
    const chalk = this.makeChalk();
    chalk.position.set(10.5, 0.95, SH_Z + 3.1); chalk.rotation.y = -Math.PI / 2;
    this.runGroup.add(chalk);
    const legL = new THREE.BoxGeometry(0.08, 1.7, 0.08); legL.translate(10.5, 0.85, SH_Z + 2.95); this.geoToDispose.push(legL);
    const legR = new THREE.BoxGeometry(0.08, 1.7, 0.08); legR.translate(10.5, 0.85, SH_Z + 3.25); this.geoToDispose.push(legR);
    const legGeo = mergeGeometries([legL.toNonIndexed(), legR.toNonIndexed()], false);
    if (legGeo) { this.geoToDispose.push(legGeo); const lm = new THREE.Mesh(legGeo, mats.std({ color: 0x6b4a26, roughness: 0.85 })); lm.castShadow = false; lm.matrixAutoUpdate = false; lm.updateMatrix(); this.runGroup.add(lm); }
    // Alarm siren above the shell.
    const sirenGeo = new THREE.SphereGeometry(0.22, 8, 6);
    this.geoToDispose.push(sirenGeo);
    const siren = new THREE.Mesh(sirenGeo, this.sirenMat);
    siren.position.set(SH_X, 3.6, SH_Z); siren.castShadow = false; siren.userData.noBatch = true;
    this.runGroup.add(siren);
    props.add(this.runGroup, 'desk', { x: SH_X - 1.5, z: SH_Z, rotY: -Math.PI / 2, text: 'CHOIR' });
    props.add(this.runGroup, 'lamp', { x: CX - 1.2, z: CZ - 6 });
    props.add(this.runGroup, 'lamp', { x: CX - 1.2, z: CZ + 6 });
    // One batch for all five registers, one batch for their ground rings.
    this.regBatch = inst.batch('box', 5, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(2.2, 1.05, 1.0) });
    this.ringBatch = inst.batch('ring', 5, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(1.6, 1, 1.6) });
    for (let i = 0; i < 5; i++) {
      _m.makeTranslation(this.regs[i].x, 0.53, this.regs[i].z);
      this.regBatch.setMatrixAt(i, _m);
      this.regBatch.setColorAt(i, _col.setHex(0xd9a93a));
      _m.makeTranslation(this.regs[i].x, 0.06, this.regs[i].z);
      this.ringBatch.setMatrixAt(i, _m);
      this.ringBatch.setColorAt(i, _col.setHex(0xffd23f));
    }
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 21 || h < 2; }
  private addHeat(h: number) {
    try { const w = (this.game as any).wanted ?? this.game.wanted; if (w && typeof w.addHeat === 'function') w.addHeat(h); } catch { /* toast-only */ }
  }
  private sound(path: string, x: number, z: number, vol = 0.55) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(x, 1.5, z) }); } catch { /* no audio */ }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private beatPhase(): number { return (this.heistT / BEAT) % 1; }
  private onBeat(): boolean { const ph = this.beatPhase(); return ph < ON_BEAT || ph > 1 - ON_BEAT; }

  private start() {
    if (this.active || this.disposed) return;
    if (!this.inHours()) { this.game.hud.toast('CHOIR AT REST', 'The choir only robs 21:00 to 02:00'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT ONLY', 'Park the car and sing on the beat'); return; }
    this.active = true;
    this.runGroup.visible = true;
    this.runT = RUN_SECS; this.heistT = 0; this.cleared = 0; this.spikes = 0; this.lockT = 0; this.beatIdx = -1; this.nearIdx = -1;
    for (let i = 0; i < 5; i++) {
      this.regs[i].cleared = false;
      this.regBatch.setColorAt(i, _col.setHex(0xd9a93a));
      this.ringBatch.setColorAt(i, _col.setHex(0xffd23f));
    }
    this.spawnGuards();
    this.game.bus.emit('mission', { kind: 'start', id: 'choir-robbery', text: 'Sing over the alarm: 5 registers, on the beat' });
    this.game.hud.toast('CHOIR HEIST LIVE', 'The alarm pulses on a beat - sing on the downbeat');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', CX, CZ);
  }

  private spawnGuards() {
    this.dropGuards();
    // The choir stands in the shell, facing the street, while the heist sings.
    for (let i = 0; i < 4; i++) {
      const z = SH_Z - 1.8 + i * 1.2;
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.37 + i * 0.11));
      m.object.position.set(SH_X + 0.4, 0, z);
      m.object.rotation.y = Math.PI / 2;
      this.runGroup.add(m.object);
      this.guards.push({ model: m, x: SH_X + 0.4, z, yaw: Math.PI / 2, dir: 0 });
    }
  }

  private dropGuards() {
    for (const g of this.guards) this.runGroup.remove(g.model.object);
    this.guards.length = 0;
  }

  private sing(i: number) {
    if (!this.active || this.lockT > 0 || this.regs[i].cleared) return;
    const reg = this.regs[i];
    if (this.onBeat()) {
      reg.cleared = true; this.cleared++;
      this.regBatch.setColorAt(i, _col.setHex(0x3cdc5a));
      this.ringBatch.setColorAt(i, _col.setHex(0x3cdc5a));
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'choir register' });
      this.game.hud.toast(`SUNG! ${this.cleared}/5`, `${reg.name} +${PAY.job} dollars - masked, no spike`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', reg.x, reg.z, 0.7);
      if (this.cleared >= 5) this.end(true);
    } else {
      this.spikes++;
      this.runT = Math.max(0, this.runT - 10);
      this.lockT = SPIKE_LOCK;
      this.addHeat(20);
      this.ringBatch.setColorAt(i, _col.setHex(0xff4433));
      this.game.bus.emit('crime', { kind: 'choir-alarm-spike', heat: 0, position: this.game.player.position.clone() });
      this.game.hud.toast('ALARM SPIKE!', 'Off the beat: -10 seconds, +20 heat - wait for the downbeat');
      this.sound('/assets/audio/kenney-impact-sounds/thud_001.ogg', reg.x, reg.z, 0.7);
    }
  }

  private end(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    this.dropGuards();
    this.setHud('');
    if (ok) {
      this.completions++;
      this.game.bus.emit('mission', { kind: 'pass', id: 'choir-robbery' });
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'choir robbery heist' });
      this.game.hud.toast('HEIST COMPLETE', `All 5 registers: +${PAY.heist} dollars bonus`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'choir-robbery' });
      this.game.hud.toast('HEIST FAILED', 'The choir kept the hymnals');
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, cleared: this.cleared, spikes: this.spikes,
      timeLeft: Math.max(0, Math.round(this.runT)), onBeat: this.active && this.onBeat(),
      guards: this.guards.length, completions: this.completions,
      hasPedestrians: !!(this.game as any).pedestrians, hasAudio: !!(this.game as any).audio,
      hasWanted: !!(this.game as any).wanted, place: `${SH_X},${SH_Z}`,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.dropGuards();
    this.restRing.remove();
    this.regBatch.dispose();
    this.ringBatch.dispose();
    this.sirenMat.dispose();
    this.setHud('');
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const t of this.texes) t.dispose();
    for (const g of this.geoToDispose) g.dispose();
    delete (this.game as any).choirRobbery;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;

    if (!this.active) {
      this.runGroup.visible = false;
      const open = this.inHours();
      const atStart = (p.x - SH_X) ** 2 + (p.z - SH_Z) ** 2 < 36;
      if (open && onFoot && atStart && interact?.offer) {
        interact.offer({ id: 'choir-robbery-start', x: SH_X, y: 1, z: SH_Z, r: 4, priority: 5, label: `Start choir heist - 5 registers, finish +${PAY.heist} dollars`, act: () => this.start() });
      }
      this.setHud(atStart && !open ? 'Choir closed - back 21:00 to 02:00' : '');
      return;
    }

    this.runGroup.visible = true;
    this.heistT += d;
    this.runT -= d;
    this.lockT = Math.max(0, this.lockT - d);
    if (this.runT <= 0) { this.runT = 0; this.end(false); return; }

    // Beat tick: a soft pulse on the downbeat, only while a register is near.
    const bi = Math.floor(this.heistT / BEAT);
    if (bi !== this.beatIdx) {
      this.beatIdx = bi;
      if (this.nearIdx >= 0) this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', this.regs[this.nearIdx].x, this.regs[this.nearIdx].z, 0.3);
    }
    // Beat check only 10 Hz, and only near a register.
    this.nearAcc += d;
    if (this.nearAcc >= 0.1) {
      this.nearAcc = 0;
      this.nearIdx = -1;
      for (let i = 0; i < 5; i++) {
        if (!this.regs[i].cleared && (p.x - this.regs[i].x) ** 2 + (p.z - this.regs[i].z) ** 2 < 25) { this.nearIdx = i; break; }
      }
    }
    const phase = this.beatPhase();
    const pulse = 1 - Math.min(1, Math.min(phase, 1 - phase) / ON_BEAT);
    this.sirenMat.emissiveIntensity = 0.4 + pulse * 1.8;
    const cur = this.regs.find((r) => !r.cleared);
    if (cur) {
      this.blip.x = cur.x; this.blip.z = cur.z;
      this.game.frameBlips.push(this.blip);
    }
    if (onFoot && interact?.offer && this.lockT <= 0 && this.nearIdx >= 0) {
      const reg = this.regs[this.nearIdx];
      interact.offer({
        id: `choir-robbery-sing-${this.nearIdx}`, x: reg.x, y: 1.2, z: reg.z, r: 5, priority: 7,
        label: this.onBeat() ? `SING NOW - ${reg.name}!` : `Sing over the alarm - ${reg.name} (wait for the beat)`,
        act: () => this.sing(this.nearIdx),
      });
    }
    // Pulse the current register's ring on the beat.
    for (let i = 0; i < 5; i++) {
      if (i === this.nearIdx && !this.regs[i].cleared) {
        _m.makeTranslation(this.regs[i].x, 0.06, this.regs[i].z);
        this.ringBatch.setMatrixAt(i, _m);
        this.ringBatch.setColorAt(i, _col.setHex(pulse > 0.6 ? 0x3cdc5a : 0xffd23f));
      }
    }
    // The choir stands in the shell, swaying on the beat while it sings.
    for (const g of this.guards) {
      g.model.object.position.set(g.x, Math.sin(this.heistT * 5.2 + g.z) * 0.03, g.z);
      g.model.object.rotation.y = Math.PI / 2;
      g.model.locomote(0);
      g.model.update(d);
    }
    const mm = Math.floor(Math.max(0, this.runT) / 60), ss = Math.floor(Math.max(0, this.runT) % 60);
    this.setHud(`CHOIR ${this.cleared}/5 - ${mm}:${ss < 10 ? '0' : ''}${ss} - ${this.lockT > 0 ? 'ALARM SPIKE!' : this.nearIdx >= 0 ? (this.onBeat() ? 'SING NOW!' : 'wait for the beat...') : 'find a register (gold)'}`);
  }
}
