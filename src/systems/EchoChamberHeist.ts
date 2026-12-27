import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -517, CZ = 400; // east strip, vault wall faces +x (east, towards the Show spot)
const NEAR = 300;
const RUN_SECS = 300;
const WRONG_PENALTY = 10;
const WRONG_HEAT = 15;
const ECHO_WINDOW = 0.55;
const WALL_Z = [-9, -3, 3, 9];
const ECHO_DELAYS = [1.2, 1.8, 2.4, 3.0];
const _m = new THREE.Matrix4();
const _col = new THREE.Color();
const _v = new THREE.Vector3();

interface VaultWall {
  x: number; z: number; delay: number; mesh: THREE.Mesh; opened: boolean; sink: number;
}

function flatTint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const a = new Float32Array(n.getAttribute('position').count * 3);
  for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}

export class EchoChamberHeist implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private walls: VaultWall[] = [];
  private rings!: InstBatch;
  private startRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#cccccc', size: 11 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private opened = 0;
  private timeLeft = 0;
  private echoPhase: 'idle' | 'waiting' | 'window' = 'idle';
  private echoLeft = 0;
  private echoAge = 0;
  private acc = 0;
  private wins = 0;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private doorMat: THREE.MeshStandardMaterial;
  private wallMat: THREE.MeshStandardMaterial;
  private echoMat: THREE.MeshStandardMaterial;
  private cars: Vehicle[] = [];

  constructor(private game: Game) {
    (game as any).echoChamberHeist = this;
    this.group.name = 'echo-chamber-heist';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    // At most 4 materials: shared vertex-coloured shell, one shared wall material,
    // one door material, and one echo material shared by the echo line and arch lamp.
    this.doorMat = mats.unique({ color: 0x1c2733, roughness: 0.4, metalness: 0.7, emissive: 0xcccccc, emissiveIntensity: 0.35 });
    this.wallMat = mats.unique({ color: 0x5a6a7a, roughness: 0.35, metalness: 0.8, emissive: 0xffc833, emissiveIntensity: 0.25 });
    this.echoMat = mats.unique({ color: 0xf2f6ff, roughness: 0.5, metalness: 0.2, emissive: 0xffffff, emissiveIntensity: 0.6 });
    this.myMats.push(this.doorMat, this.wallMat, this.echoMat);
    this.build();
    this.startRing = inst.add('ring', { x: CX + 4, y: 0.08, z: CZ, scale: 3, color: 0xcccccc, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#aef3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try { const s = JSON.parse(localStorage.getItem('havocbay-echo-chamber') ?? '{}'); this.wins = Number(s.wins) || 0; } catch { /* first run */ }
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false, 'You went down mid-heist'); });
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 2; }

  private build() {
    // One strong shape, merged into one vertex-coloured mesh: weathered concrete vault
    // backing (west), floor, roof, side walls, and a steel echo arch over the east face.
    const parts: THREE.BufferGeometry[] = [];
    const floor = new THREE.BoxGeometry(9, 0.2, 26); flatTint(floor, 0x7d7d76); floor.translate(CX + 1, 0.1, CZ); parts.push(floor);
    const back = new THREE.BoxGeometry(0.6, 4.2, 26); flatTint(back, 0x83837a); back.translate(CX - 1.5, 2.1, CZ); parts.push(back);
    const roof = new THREE.BoxGeometry(9, 0.3, 26.6); flatTint(roof, 0x6b6b64); roof.translate(CX + 1, 4.3, CZ); parts.push(roof);
    for (const dz of [-12.6, 12.6]) {
      const side = new THREE.BoxGeometry(9, 4.2, 0.8); flatTint(side, 0x8f8f86); side.translate(CX + 1, 2.1, CZ + dz); parts.push(side);
    }
    // Steel echo arch: two posts + top and mid beams, all in the shell mesh.
    for (const dz of [-12.2, 12.2]) {
      const post = new THREE.BoxGeometry(0.5, 4.6, 0.5); flatTint(post, 0x9aa4ad); post.translate(CX + 0.8, 2.3, CZ + dz); parts.push(post);
    }
    const topBeam = new THREE.BoxGeometry(0.6, 0.6, 25.2); flatTint(topBeam, 0xb8c2cc); topBeam.translate(CX + 0.8, 4.6, CZ); parts.push(topBeam);
    const midBeam = new THREE.BoxGeometry(0.4, 0.4, 25); flatTint(midBeam, 0x87909a); midBeam.translate(CX + 0.8, 3.9, CZ); parts.push(midBeam);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const shell = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.15 }));
      shell.castShadow = false; shell.receiveShadow = true; shell.matrixAutoUpdate = false; shell.updateMatrix();
      shell.userData.noBatch = true;
      this.group.add(shell);
    }
    // Four vault walls on the east face (x = CX + 0.3), one shared material, each sinks when opened.
    const wallGeo = new THREE.BoxGeometry(0.5, 3.1, 3.4);
    this.myGeos.push(wallGeo);
    for (let i = 0; i < 4; i++) {
      const mesh = new THREE.Mesh(wallGeo, this.wallMat);
      mesh.position.set(CX + 0.3, 1.55, CZ + WALL_Z[i]);
      mesh.castShadow = false; mesh.userData.noBatch = true; mesh.userData.hero = true;
      this.group.add(mesh);
      this.walls.push({ x: CX + 0.3, z: CZ + WALL_Z[i], delay: ECHO_DELAYS[i], mesh, opened: false, sink: 0 });
    }
    // Vault door in the centre gap, glowing so the Show spot reads as a vault at night.
    const doorGeo = new THREE.BoxGeometry(0.3, 2.6, 2.2); this.myGeos.push(doorGeo);
    const door = new THREE.Mesh(doorGeo, this.doorMat);
    door.position.set(CX + 0.35, 1.3, CZ); door.castShadow = false; door.userData.noBatch = true; door.userData.hero = true;
    this.group.add(door);
    // Dim white echo line along the arch + arch lamp: one unique emissive material, both pulse together.
    const echoGeo = new THREE.BoxGeometry(0.18, 0.18, 24); this.myGeos.push(echoGeo);
    const echoLine = new THREE.Mesh(echoGeo, this.echoMat);
    echoLine.position.set(CX + 0.8, 3.55, CZ); echoLine.castShadow = false; echoLine.userData.noBatch = true;
    this.group.add(echoLine);
    const lampGeo = new THREE.BoxGeometry(0.5, 0.3, 0.5); this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.echoMat);
    lamp.position.set(CX + 0.8, 4.95, CZ); lamp.castShadow = false; lamp.userData.noBatch = true;
    this.group.add(lamp);
    // Dressing on the east side only (open ground, no road within 25 m) - 6 PropKit props max.
    props.add(this.group, 'sign', { x: CX + 6, z: CZ + 4, rotY: Math.PI / 2, text: 'ECHO', color: 0x8a8f96 });
    props.add(this.group, 'lamp', { x: CX + 6, z: CZ - 10 });
    props.add(this.group, 'crates', { x: CX + 7, z: CZ + 10, rotY: -0.25 });
    props.add(this.group, 'cones', { x: CX + 5, z: CZ - 4, rotY: Math.PI / 2 });
    props.add(this.group, 'floodlight', { x: CX + 8, z: CZ + 12, rotY: Math.PI });
    props.add(this.group, 'stall', { x: CX + 8, z: CZ - 12, rotY: Math.PI / 2, text: 'KNOCK 12, WIN', color: 0x8a8f96 });
    // One real parked car at the kerb, east of the arch.
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
    try {
      const v = this.game.spawnVehicle(kind, _v.set(CX + 11, 0.9, CZ + 13), Math.PI / 2, 0x2a6fd8);
      v.input.handbrake = true;
      this.cars.push(v);
    } catch { /* car optional: the vault wall still reads */ }
    this.rings = inst.batch('ring', 4, { owner: this.group, color: 0xdddddd });
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(this.walls[i].x, 0.09, this.walls[i].z);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _col.setHex(0xdddddd));
      this.rings.handles[i].setVisible(false);
    }
  }

  private startHeist() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.openHours()) { this.game.hud.toast('ECHO CHAMBER CLOSED', 'Heists run 20:00-02:00'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT ONLY', 'Leave the car and knock on the vault'); return; }
    this.active = true; this.idx = 0; this.opened = 0; this.timeLeft = RUN_SECS;
    this.echoPhase = 'idle'; this.acc = 0;
    this.wallMat.emissive.setHex(0xffc833); this.wallMat.emissiveIntensity = 0.25;
    for (const w of this.walls) { w.opened = false; w.sink = 0; w.mesh.position.y = 1.55; }
    this.game.bus.emit('mission', { kind: 'start', id: 'echo-chamber-heist', text: 'Knock, wait for the echo, knock again - open 4 vault walls' });
    this.game.hud.toast('ECHO CHAMBER', `Knock wall 1 - echo returns in ${ECHO_DELAYS[0]}s, then knock again`);
    this.playSound('bong_001.ogg', 0.5);
  }

  private knock(i: number) {
    if (!this.active || i !== this.idx) return;
    const w = this.walls[i];
    if (w.opened) return;
    if (this.echoPhase === 'idle') {
      this.echoPhase = 'waiting'; this.echoLeft = w.delay; this.echoAge = 0;
      this.game.hud.toast(`WALL ${i + 1} KNOCKED`, `Echo in ${w.delay.toFixed(1)}s - wait, then knock again`);
      this.playSound('select_001.ogg', 0.5);
      return;
    }
    if (this.echoPhase === 'window') { this.openWall(i); return; }
    // Knocked again before the echo arrived: wrong knock.
    this.wrongKnock(i, 'Too soon - the echo had not landed yet');
  }

  private wrongKnock(i: number, why: string) {
    this.echoPhase = 'idle'; this.echoLeft = 0; this.echoAge = 0;
    this.timeLeft = Math.max(0, this.timeLeft - WRONG_PENALTY);
    try { this.game.wanted?.addHeat?.(WRONG_HEAT); } catch { /* heat optional */ }
    this.game.hud.toast(`WRONG KNOCK - WALL ${i + 1}`, `${why} - 10 seconds off, +15 heat`);
    this.playSound('error_001.ogg', 0.5);
  }

  private openWall(i: number) {
    const w = this.walls[i];
    w.opened = true; this.opened++;
    this.echoPhase = 'idle'; this.echoLeft = 0; this.echoAge = 0;
    // Shared wall material: flash green only while this wall sinks, then restore amber.
    this.wallMat.emissive.setHex(0x3cdc5a); this.wallMat.emissiveIntensity = 0.9;
    this.game.bus.emit('cash', { amount: PAY.job, reason: `echo chamber wall ${i + 1} opened` });
    this.game.hud.toast(`WALL ${i + 1} OPEN!`, `The echo landed - +${PAY.job} dollars`);
    this.playSound('confirmation_001.ogg', 0.55);
    if (this.opened >= 4) { this.finish(true); return; }
    this.idx++;
    this.game.hud.toast(`NEXT: WALL ${this.idx + 1}`, `Echo in ${this.walls[this.idx].delay.toFixed(1)}s - knock, wait, knock again`);
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false; this.echoPhase = 'idle';
    if (ok) {
      this.wins++; try { localStorage.setItem('havocbay-echo-chamber', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'echo chamber heist - all four walls' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'echo-chamber-heist', text: 'All four walls opened on the echo' });
      this.game.hud.toast('VAULT OPEN!', `All four walls - +${PAY.heist} dollars heist bonus`);
      this.playSound('confirmation_001.ogg', 0.6);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'echo-chamber-heist', text: `Heist over - ${this.opened}/4 walls opened` });
      this.game.hud.toast('HEIST OVER', `${this.opened}/4 walls opened - banked walls keep their pay`);
    }
    this.setHud('');
  }

  stop(ok = false, why = '') { if (this.active) { if (why) this.game.hud.toast('ECHO CHAMBER', why); this.finish(ok); } }
  busy(): boolean { return this.active; }
  start() { this.startHeist(); }

  private playSound(file: string, volume: number) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume, position: _v.set(CX, 1.5, CZ) }); } catch { /* audio optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }

    const p = this.game.player.position;
    const hour = this.game.gfx.timeOfDay;
    const open = this.openHours();

    if (!this.active) {
      this.startRing.set(CX + 4, 0.09, CZ, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.startRing.setVisible(near);
      this.echoMat.emissiveIntensity = 0.55 + Math.sin(this.game.time * 2.2) * 0.3; // arch lamp breathes at rest
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = open ? '#cccccc' : '#888888'; this.blip.size = 9;
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && open && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
        (this.game as any).interact?.offer({
          id: 'echo-chamber-start', x: CX, y: 1, z: CZ, r: 10, priority: 4,
          label: `Echo Chamber Heist - 4 walls, all 4 pays ${PAY.heist} dollars`,
          act: () => this.startHeist(),
        });
      }
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 1600) {
        this.setHud(open ? `ECHO CHAMBER - knock, wait for the echo, knock again - wins ${this.wins}` : `ECHO CHAMBER - closed, heists 20:00-02:00 (now ${Math.floor(hour)}:00)`);
      } else this.setHud('');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    if (this.game.dead) { this.finish(false); return; }

    const w = this.walls[this.idx];
    if (!this.game.player.vehicle && (p.x - w.x) ** 2 + (p.z - w.z) ** 2 < 22) {
      (this.game as any).interact?.offer({
        id: `echo-chamber-knock-${this.idx}`, x: w.x, y: 1.2, z: w.z, r: 4.5, priority: 6,
        label: this.echoPhase === 'idle' ? `Knock wall ${this.idx + 1} - echo ${w.delay.toFixed(1)}s` : this.echoPhase === 'window' ? `KNOCK AGAIN - WALL ${this.idx + 1} NOW!` : `Wait - echo in ${Math.max(0, this.echoLeft).toFixed(1)}s`,
        act: () => this.knock(this.idx),
      });
    }

    // Echo timing: waiting -> window (knock again) -> missed.
    if (this.echoPhase === 'waiting') {
      this.echoLeft -= dt;
      if (this.echoLeft <= 0) { this.echoPhase = 'window'; this.echoAge = 0; this.game.hud.toast(`ECHO ON WALL ${this.idx + 1}!`, 'Knock again NOW'); this.playSound('bong_001.ogg', 0.55); }
    } else if (this.echoPhase === 'window') {
      this.echoAge += dt;
      if (this.echoAge > ECHO_WINDOW) this.wrongKnock(this.idx, 'The echo passed - you missed it');
    }

    // Echo ring expands over the delay, then pulses while the window is live.
    for (let i = 0; i < 4; i++) {
      const h = this.rings.handles[i]; if (!h) continue;
      if (i === this.idx && this.echoPhase !== 'idle') {
        const prog = this.echoPhase === 'window' ? 1 : 1 - Math.max(0, this.echoLeft) / w.delay;
        const scale = 1.2 + prog * 3.4 + (this.echoPhase === 'window' ? Math.sin(this.game.time * 14) * 0.25 : 0);
        _m.makeTranslation(this.walls[i].x, 0.09, this.walls[i].z);
        this.rings.setMatrixAt(i, _m);
        this.rings.setColorAt(i, _col.setHex(this.echoPhase === 'window' ? 0x3cdc5a : 0xdddddd));
        h.setVisible(true);
      } else if (i === this.idx) {
        _m.makeTranslation(this.walls[i].x, 0.09, this.walls[i].z);
        this.rings.setMatrixAt(i, _m);
        this.rings.setColorAt(i, _col.setHex(0xffc833));
        h.setVisible(true);
      } else h.setVisible(false);
    }

    // Opened walls sink away, one lerp per frame on at most four meshes.
    for (const wall of this.walls) {
      if (wall.opened && wall.sink < 1) {
        wall.sink = Math.min(1, wall.sink + dt * 1.6);
        wall.mesh.position.y = 1.55 - wall.sink * 2.7;
      }
    }
    if (this.opened > 0 && this.walls.every((wl) => !wl.opened || wl.sink >= 1)) { this.wallMat.emissive.setHex(0xffc833); this.wallMat.emissiveIntensity = 0.25; }
    // Echo line + arch lamp pulse together: dim breathe waiting, bright pulse in the window.
    this.echoMat.emissiveIntensity = this.echoPhase === 'window' ? 1.4 + Math.sin(this.game.time * 14) * 0.5 : this.echoPhase === 'waiting' ? 0.6 + (1 - Math.max(0, this.echoLeft) / w.delay) * 0.7 : 0.55 + Math.sin(this.game.time * 2.2) * 0.3;

    this.blip.x = w.x; this.blip.z = w.z; this.blip.color = '#dddddd'; this.blip.size = 11;
    this.game.frameBlips.push(this.blip);

    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      this.doorMat.emissiveIntensity = 0.35 + Math.sin(this.game.time * 2.4) * 0.15;
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    const echoTxt = this.echoPhase === 'waiting' ? `ECHO ${Math.max(0, this.echoLeft).toFixed(1)}s` : this.echoPhase === 'window' ? 'ECHO NOW - KNOCK AGAIN' : `WALL ${this.idx + 1} ECHO ${w.delay.toFixed(1)}s`;
    this.setHud(`ECHO ${this.opened}/4 - ${mins}:${String(secs).padStart(2, '0')} LEFT - ${echoTxt} - ${this.game.player.vehicle ? 'ON FOOT' : ''}`.trim());
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, opened: this.opened, wall: this.idx + 1,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), echoPhase: this.echoPhase,
      echoLeft: Math.round(this.echoLeft * 100) / 100, open: this.openHours(), wins: this.wins, x: CX, z: CZ,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const c of this.cars) { if (!c.destroyed && this.game.player?.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* already gone */ } } }
    this.cars.length = 0;
    try { this.rings?.dispose(); this.startRing?.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).echoChamberHeist;
  }
}
