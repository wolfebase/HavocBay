import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 340, CZ = -360;
const NEAR = 300;
const CALL_EVERY = 1.15;
const GAP = 0.6;
const NEED = 6;
const CALL_COLS = [0xff2d78, 0x35e0ff, 0xffd98a];
const CALL_WORDS = ['READY', 'STEADY', 'CLAP!'];
const _geo: THREE.BufferGeometry[] = [];

function flatTint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const a = new Float32Array(n.getAttribute('position').count * 3);
  for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}

export class NeonStripFilmCrewArrival implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private lampMat = mats.unique({ color: 0xffe9b0, roughness: 0.3, emissive: 0xffd98a, emissiveIntensity: 0.5 });
  private lampMesh!: THREE.Mesh;
  private peds: CharacterModel[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ff2d78', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private joined = false;
  private clean = 0;
  private runT = 0;
  private phaseT = 0;
  private callIdx = 0;
  private roundDone = false;
  private between = false;
  private checkAcc = 0;
  private nextAuto = 12;
  private lastLamp = -1;
  private lastRingCol = -1;
  private takes = 0;

  constructor(private game: Game) {
    (game as any).neonStripFilmCrewArrival = this;
    this.group.name = 'neon-strip-film-crew-arrival';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff2d78, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number) => parts.push(flatTint(g, hex));
    // Mark rail: two rails along the pavement (north-south), dolly platform and camera on legs.
    for (const dx of [-0.55, 0.55]) push(new THREE.BoxGeometry(0.12, 0.08, 13).translate(CX + dx, 0.04, CZ), 0x8a8f96);
    push(new THREE.BoxGeometry(1.5, 0.14, 1.6).translate(CX, 0.12, CZ), 0x3a3f47);
    push(new THREE.BoxGeometry(1.6, 0.08, 1.8).translate(CX, 0.22, CZ), 0x35e0ff);
    push(new THREE.BoxGeometry(0.8, 0.55, 1.1).translate(CX, 0.75, CZ), 0x22262b);
    push(new THREE.BoxGeometry(0.62, 0.42, 0.8).translate(CX - 0.15, 0.78, CZ), 0x11141a);
    push(new THREE.BoxGeometry(0.1, 0.1, 0.5).translate(CX - 0.75, 0.75, CZ), 0x35e0ff);
    for (const dx of [-0.5, 0.5]) for (const dz of [-0.55, 0.55]) {
      push(new THREE.CylinderGeometry(0.05, 0.05, 0.6, 8).translate(CX + dx, 0.3, CZ + dz), 0x6b7280);
      push(new THREE.CylinderGeometry(0.28, 0.28, 0.12, 12).rotateX(Math.PI / 2).translate(CX + dx, 0.06, CZ + dz), 0x181b20);
    }
    // Clapboard on a stand, east of the dolly.
    push(new THREE.BoxGeometry(0.08, 1.3, 0.08).translate(CX + 1.8, 0.65, CZ - 1.4), 0x6b7280);
    push(new THREE.BoxGeometry(0.55, 0.4, 0.06).translate(CX + 1.8, 1.35, CZ - 1.4), 0xf2ead8);
    push(new THREE.BoxGeometry(0.55, 0.09, 0.06).translate(CX + 1.8, 1.58, CZ - 1.4), 0xff2d78);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      _geo.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.6 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.name = 'film-dolly-rail'; mesh.userData.noBatch = true;
      this.group.add(mesh);
    }
    // Clap lamp: one unique emissive material, flashes warm on the third call.
    const lg = new THREE.SphereGeometry(0.28, 12, 10);
    _geo.push(lg);
    this.lampMesh = new THREE.Mesh(lg, this.lampMat);
    this.lampMesh.position.set(CX + 1.8, 2.0, CZ - 1.4);
    this.lampMesh.castShadow = false; this.lampMesh.userData.noBatch = true;
    this.group.add(this.lampMesh);
    pushLampBase(this.group, CX + 1.8, CZ - 1.4, _geo);
    props.add(this.group, 'neon', { x: CX + 2.2, y: 3.4, z: CZ - 7, rotY: Math.PI, text: 'FILM', color: 0xff2d78 });
    props.add(this.group, 'lamp', { x: CX + 2.6, z: CZ + 7.5, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX - 1.6, z: CZ - 7.5, rotY: Math.PI / 2, color: 0x35e0ff });
    props.add(this.group, 'stall', { x: CX + 3.4, z: CZ + 7.5, rotY: -Math.PI / 2, text: 'FILM\nSET', color: 0xff2d78 });
  }

  private sound(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(CX, 1.5, CZ) }); } catch { /* no audio */ }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private setLamp(v: number) { if (v !== this.lastLamp) { this.lastLamp = v; this.lampMat.emissiveIntensity = v; } }
  private setRingCol(hex: number) { if (hex !== this.lastRingCol) { this.lastRingCol = hex; this.ring.setColor(hex); } }

  start() {
    if (this.active || this.disposed) return;
    this.active = true; this.joined = false; this.clean = 0;
    this.runT = 60 + Math.random() * 30;
    this.callIdx = 0; this.phaseT = 0; this.roundDone = false; this.between = false; this.checkAcc = 0;
    this.spawnCrew();
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-strip-film-crew', text: 'Clap only on the third call - 6 clean claps' });
    this.game.hud.toast('FILM CREW ON THE PAVEMENT', 'Calls run READY, STEADY, CLAP - clap on the third only');
    this.sound('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg');
  }
  stop() {
    if (!this.active) return;
    this.active = false;
    this.clearCrew();
    this.setLamp(0.5); this.setRingCol(0xff2d78);
    this.setHud('');
    this.nextAuto = this.game.time + 360;
  }
  private finish(ok: boolean) {
    if (!this.active) return;
    this.takes++;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'film crew clean take' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'neon-strip-film-crew' });
      this.game.hud.toast('TAKE BANKED', `6 clean claps: +${PAY.job} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'neon-strip-film-crew' });
      this.game.hud.toast('CREW PACKED UP', `Only ${this.clean} clean clap${this.clean === 1 ? '' : 's'} - next crew in 6 minutes`);
    }
    this.stop();
  }
  private spawnCrew() {
    this.clearCrew();
    const spots: Array<[number, number, number, boolean]> = [
      [CX + 1.2, CZ - 3.2, Math.PI, false], [CX - 1.6, CZ - 1.2, 0, true], [CX + 0.6, CZ + 3.4, Math.PI, false],
    ];
    for (let i = 0; i < 3; i++) {
      try {
        const m = new CharacterModel(i === 1 ? MODELS.woman : MODELS.man);
        m.applyLook(randomLook('worker', spots[i][3], () => 0.21 + i * 0.13));
        m.object.position.set(spots[i][0], 0, spots[i][1]);
        m.object.rotation.y = spots[i][2];
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.group.add(m.object);
        this.peds.push(m);
      } catch { /* crew dressing is optional */ }
    }
  }
  private clearCrew() {
    for (const m of this.peds) this.group.remove(m.object);
    this.peds.length = 0;
  }
  private clap() {
    if (!this.active || this.disposed) return;
    if (!this.joined) {
      this.joined = true;
      this.game.hud.toast('ON THE CREW', 'Wait for the third call: READY, STEADY, CLAP');
      return;
    }
    if (this.between) { this.game.hud.toast('TOO EARLY', 'The next call has not started yet'); return; }
    if (this.callIdx === 2 && !this.roundDone) {
      this.roundDone = true;
      this.clean++;
      this.setLamp(3.2);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
      this.game.hud.toast(`CLEAN CLAP ${this.clean}/${NEED}`, this.clean >= NEED ? 'That is the take' : 'Third call, every time');
      if (this.clean >= NEED) this.finish(true);
      return;
    }
    if (this.callIdx === 2) return; // second tap on the same third call: already counted
    this.runT = Math.max(0, this.runT - 10);
    this.game.hud.toast('WRONG ORDER!', `Clapped on call ${this.callIdx + 1} - wait for the third, -10 seconds`);
    this.sound('/assets/audio/kenney-interface-sounds/error_004.ogg');
  }
  busy(): boolean { return this.active; }
  debug() {
    return { active: this.active, visible: this.group.visible, joined: this.joined, clean: this.clean, call: this.callIdx + 1, timeLeft: Math.max(0, Math.round(this.runT)), takes: this.takes, peds: this.peds.length, panel: `${CX},${CZ}` };
  }
  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearCrew();
    this.ring.remove();
    this.lampMat.dispose();
    this.setHud('');
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of _geo) g.dispose();
    _geo.length = 0;
    delete (this.game as any).neonStripFilmCrewArrival;
  }
  update(dt: number) {
    if (!this.active && this.game.time >= this.nextAuto) {
      const h = this.game.gfx.timeOfDay;
      if (h >= 17 && h < 23) this.start();
      else this.nextAuto = this.game.time + 30;
    }
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    if (!this.active) {
      this.setLamp(0.5); this.setRingCol(0xff2d78);
      this.ring.setVisible(true);
      this.setHud('');
      return;
    }
    this.ring.setVisible(true);
    this.runT -= d;
    if (this.runT <= 0) { this.runT = 0; this.finish(false); return; }
    // Call check at 10 Hz only while live.
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      this.phaseT += 0.1;
      if (this.between) {
        if (this.phaseT >= GAP) { this.between = false; this.phaseT = 0; this.callIdx = 0; this.roundDone = false; }
      } else if (this.phaseT >= CALL_EVERY) {
        this.phaseT = 0;
        if (this.callIdx < 2) {
          this.callIdx++;
          this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg');
          if (this.callIdx === 2) this.sound('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg');
        } else { this.between = true; }
      }
    }
    this.setRingCol(CALL_COLS[this.callIdx]);
    this.setLamp(this.callIdx === 2 && !this.between ? 2.4 : 0.9);
    if (cam.x - CX < 120 && cam.x - CX > -120 && Math.abs(cam.z - CZ) < 120) {
      for (const m of this.peds) { try { m.update(dt); } catch { /* anim optional */ } }
    }
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
      (this.game as any).interact?.offer({
        id: 'film-crew-clap', x: CX, y: 1, z: CZ, r: 5, priority: 6,
        label: this.joined ? `CLAP! clean ${this.clean}/${NEED} - third call only` : `Join film crew - clap on the third call, ${PAY.job} dollars`,
        act: () => this.clap(),
      });
      this.game.frameBlips.push(this.blip);
    }
    const word = this.between ? 'between calls' : CALL_WORDS[this.callIdx];
    this.setHud(`FILM ${this.clean}/${NEED} - ${word} - ${Math.ceil(this.runT)}s`);
  }
}

function pushLampBase(group: THREE.Group, x: number, z: number, geos: THREE.BufferGeometry[]) {
  const g = new THREE.BoxGeometry(0.5, 0.12, 0.5);
  geos.push(g);
  const m = new THREE.Mesh(g, mats.std({ color: 0x3a3f47, roughness: 0.5, metalness: 0.6 }));
  m.position.set(x, 0.06, z); m.castShadow = false; m.userData.noBatch = true;
  group.add(m);
}
