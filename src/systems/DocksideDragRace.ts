/** Dockside Drag Race - speedboat on a trailer at Sunset Shore (12, 468). Green Roll: launch in the last 1 s
 *  of the count for double pay; launch on red costs 10 s and rivals start 14 m ahead. 3 buoys, 3 rival Boat
 *  entities, 4 minutes, 11:00-19:00. Beam + poles run only; 4 own materials, 6 PropKit props. */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { Boat, BOAT_DEFS, SEA_Y, waterLevelAt } from '../entities/Boat';
import { terrainHeight } from '../world/Layout';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 12, CZ = 462; // boat on trailer, pavement of street x = 0, ground y 0
const WX = 12, WZ = 468; // water start, searched south of the pavement
const RACE_S = 240, PENALTY_S = 10, GATE_R = 13, NEAR = 300;
const OPEN_H = 11, CLOSE_H = 19;
const COUNT_S = 3.4, GREEN_WINDOW = 1.0, HEAD_START = 14;
const RIVAL_DEFS = ['speed-h', 'speed-a', 'wavejet'];
const RIVAL_SKILL = [0.82, 0.74, 0.68];

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

/** One transformed, coloured part into a merge list. Colour first, then position. */
function part(list: THREE.BufferGeometry[], geo: THREE.BufferGeometry, color: number, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  list.push(coloured(g, color));
}

export class DocksideDragRace implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // beam + poles: run only
  private ring!: InstHandle; // gate / count ring: race only
  private restRing!: InstHandle; // ring around the trailer boat: at rest
  private lightOrb!: InstHandle; // red / green light on the beam: run only
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: 'idle' | 'count' | 'run' | 'done' = 'idle';
  private left = 0;
  private countLeft = COUNT_S;
  private prevCount = COUNT_S;
  private gate = 0;
  private start: THREE.Vector3 = new THREE.Vector3(CX, SEA_Y, WZ);
  private gates: { x: number; z: number }[] = [];
  private playerBoat: Boat | null = null;
  private rivals: { boat: Boat | null; gate: number; finished: boolean; skill: number }[] = [];
  private prevCamDist = 6.5;
  private launched = false;
  private launchKind: 'none' | 'green' | 'red' | 'neutral' = 'none';
  private ramCd = 0;
  private races = 0;
  private wins = 0;
  private wheels: THREE.Mesh[] = [];
  private pulseMat: THREE.MeshStandardMaterial | null = null;
  private signTex: THREE.Texture | null = null;
  private signMat: THREE.Material | null = null;

  constructor(private game: Game) {
    (game as any).docksideDragRace = this;
    this.group.name = 'dockside-drag-race';
    this.start = this.waterSpot(WX, WZ);
    this.buildGates();
    this.buildFront();
    game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: WX, y: 0.1, z: WZ, scale: 3, color: 0xffd23f, owner: this.group, visible: false });
    this.restRing = inst.add('ring', { x: CX, y: 0.1, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.lightOrb = inst.add('orb', { x: this.start.x, y: 4.6, z: this.start.z + 3, scale: 0.6, color: 0xff4433, owner: this.runGroup, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down mid-drag'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'dockside-drag', name: 'DOCKSIDE DRAG', glyph: 'D', bg: '#0e4d5c',
        rows: () => [
          { t: 'Dockside Drag Race', s: this.active ? `Gate ${this.gate + 1}/3 - ${Math.ceil(this.left)}s left - ${this.launchKind === 'green' ? 'GREEN x2' : this.launchKind === 'red' ? 'RED -10s' : 'launch on green for double'}` : `Start at ${CX}, ${CZ}, ${OPEN_H}:00-${CLOSE_H}:00 - launch on green for double pay`, c: '#ffd23f' },
          { t: 'Start a drag', s: this.active ? 'Race live' : '3 rival boats, 3 buoys', act: () => this.startRace() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, phase: this.phase, gate: this.gate, races: this.races, wins: this.wins, launch: this.launchKind, timeLeft: Math.max(0, Math.ceil(this.left)), x: CX, z: CZ };
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private waterSpot(x: number, z0: number): THREE.Vector3 {
    const c = this.game.city;
    for (let z = z0; z < z0 + 500; z += 3)
      if (c.isWater(x, z) && SEA_Y - terrainHeight(x, z) >= 2.2) return new THREE.Vector3(x, SEA_Y, z);
    return new THREE.Vector3(x, SEA_Y, z0 + 60);
  }

  private buildGates() {
    const z = this.start.z;
    this.gates = [
      { x: this.start.x - 28, z: z + 65 },
      { x: this.start.x + 30, z: z + 145 },
      { x: this.start.x - 22, z: z + 230 },
    ];
  }

  private makeSign(): THREE.Mesh {
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 96;
    const c = cv.getContext('2d')!;
    c.fillStyle = '#123a52'; c.fillRect(0, 0, 512, 96);
    c.fillStyle = '#ff8a5a'; c.fillRect(0, 82, 512, 14);
    c.font = '700 62px Rajdhani, Arial, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillStyle = '#ffd98a'; c.fillText('REGATTA', 256, 44);
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; this.signTex = tex;
    const mat = new THREE.MeshBasicMaterial({ map: tex }); this.signMat = mat;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(2.8, 0.52), mat);
    m.position.set(16, 2.28, 471.44); m.rotation.y = Math.PI;
    return m;
  }

  private buildFront() {
    // --- One strong shape: speedboat (6 m, bow west) on a trailer, beside a board hut. ---
    const parts: THREE.BufferGeometry[] = [];
    // trailer frame + bunks + tongue
    part(parts, new THREE.BoxGeometry(6.4, 0.12, 0.12), 0x39434e, 12.5, 0.55, 460.4);
    part(parts, new THREE.BoxGeometry(6.4, 0.12, 0.12), 0x39434e, 12.5, 0.55, 461.6);
    for (const x of [10.2, 12.5, 14.8]) part(parts, new THREE.BoxGeometry(0.12, 0.12, 1.32), 0x2c343c, x, 0.55, 461);
    for (const z of [460.55, 461.45]) part(parts, new THREE.BoxGeometry(5.6, 0.08, 0.5), 0x6a4a2c, 12.5, 0.66, z);
    part(parts, new THREE.BoxGeometry(1.0, 0.09, 0.09), 0x39434e, 9.0, 0.52, 461, 0, 0, -0.35);
    part(parts, new THREE.BoxGeometry(0.14, 0.42, 0.14), 0x6a4a2c, 8.9, 0.3, 461);
    for (const z of [460.05, 461.95]) part(parts, new THREE.BoxGeometry(0.9, 0.14, 0.34), 0x1d4f8a, 11.3, 0.74, z); // fenders
    // boat: hull (extruded plan, bow at -x), navy waterline, deck, cockpit, screen, motor
    const shape = new THREE.Shape();
    shape.moveTo(-3, 0); shape.lineTo(-2.3, 0.72); shape.lineTo(-0.4, 0.85); shape.lineTo(2.6, 0.85);
    shape.lineTo(3, 0.55); shape.lineTo(3, -0.55); shape.lineTo(2.6, -0.85); shape.lineTo(-0.4, -0.85);
    shape.lineTo(-2.3, -0.72); shape.closePath();
    const hull = new THREE.ExtrudeGeometry(shape, { depth: 0.5, bevelEnabled: false });
    hull.rotateX(-Math.PI / 2);
    part(parts, hull, 0x9a5f33, 12.5, 0.72, 461);
    part(parts, new THREE.BoxGeometry(5.8, 0.18, 1.76), 0x1d3a6e, 12.5, 0.82, 461); // navy waterline band
    part(parts, new THREE.BoxGeometry(5.2, 0.08, 1.5), 0xf0e6cc, 12.5, 1.24, 461); // deck
    part(parts, new THREE.BoxGeometry(1.7, 0.1, 1.3), 0x39434e, 13.0, 1.3, 461); // cockpit floor
    part(parts, new THREE.BoxGeometry(0.7, 0.45, 1.2), 0x2a323a, 12.8, 1.52, 461); // seat
    part(parts, new THREE.BoxGeometry(0.06, 0.55, 1.3), 0x9fd8e8, 12.1, 1.6, 461, 0, 0, 0.35); // windscreen
    part(parts, new THREE.BoxGeometry(0.35, 0.5, 0.6), 0x22262c, 15.35, 1.15, 461); // outboard
    part(parts, new THREE.BoxGeometry(0.3, 0.3, 0.5), 0xff6b4a, 15.35, 1.5, 461); // motor cowl
    for (const z of [460.72, 461.28]) part(parts, new THREE.BoxGeometry(5.4, 0.1, 0.08), 0x6a3d20, 12.5, 1.3, z); // gunwales
    // boat-club hut: vertical boards, front -z, coral roof trim, door, porthole backing
    for (let i = 0; i < 7; i++) {
      const col = i % 2 ? 0xa97746 : 0xb98a5a;
      part(parts, new THREE.BoxGeometry(0.78, 2.4, 0.08), col, 13.4 + i * 0.8, 1.2, 471.55); // front boards
      part(parts, new THREE.BoxGeometry(0.78, 2.4, 0.08), col, 13.4 + i * 0.8, 1.2, 474.45); // back boards
    }
    for (const x of [13.05, 18.95]) for (let i = 0; i < 3; i++)
      part(parts, new THREE.BoxGeometry(0.08, 2.4, 0.9), i % 2 ? 0xa97746 : 0xb98a5a, x, 1.2, 472.05 + i * 0.95); // side boards
    part(parts, new THREE.BoxGeometry(6.6, 0.12, 3.9), 0x7a5230, 16, 2.52, 473, -0.1, 0, 0); // roof slab
    part(parts, new THREE.BoxGeometry(6.6, 0.14, 0.16), 0xff6b4a, 16, 2.42, 471.42); // coral eaves trim
    part(parts, new THREE.BoxGeometry(0.85, 2.0, 0.07), 0x3a2c1e, 17.2, 1.0, 471.5); // door
    part(parts, new THREE.BoxGeometry(1.0, 0.1, 0.4), 0x8a8f96, 17.2, 0.05, 471.2); // door step
    part(parts, new THREE.CircleGeometry(0.3, 20), 0x1c2a36, 15, 1.6, 471.5, 0, Math.PI, 0); // porthole glass
    part(parts, new THREE.CylinderGeometry(0.09, 0.09, 2.4, 6), 0x39434e, 16, 1.2, 470.8); // corner post
    const geo = mergeGeometries(parts.map((p) => p), false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.15 }));
      mesh.name = 'trailer-boat-hut'; mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    // chrome: porthole ring + two cleats (one shared look material)
    const chrome: THREE.BufferGeometry[] = [];
    part(chrome, new THREE.TorusGeometry(0.32, 0.05, 8, 20), 0xffffff, 15, 1.6, 471.48);
    part(chrome, new THREE.CylinderGeometry(0.07, 0.07, 0.18, 8), 0xffffff, 10.3, 1.32, 460.6, Math.PI / 2, 0, 0);
    part(chrome, new THREE.CylinderGeometry(0.07, 0.07, 0.18, 8), 0xffffff, 10.3, 1.32, 461.4, Math.PI / 2, 0, 0);
    const cgeo = mergeGeometries(chrome, false);
    chrome.forEach((g) => g.dispose());
    if (cgeo) { const cm = new THREE.Mesh(cgeo, mats.look('chrome')); cm.castShadow = false; this.group.add(cm); }
    // one unique emissive material: trailer wheels + hut lamp both pulse from it
    this.pulseMat = mats.unique({ color: 0x2a1a08, emissive: 0xff9f2e, emissiveIntensity: 1, roughness: 0.4 });
    const wheelGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.18, 14); wheelGeo.rotateX(Math.PI / 2);
    for (const z of [460.05, 461.95]) {
      const w = new THREE.Mesh(wheelGeo, this.pulseMat);
      w.position.set(11.3, 0.36, z); w.castShadow = false; this.group.add(w); this.wheels.push(w);
    }
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.14, 12, 10), this.pulseMat);
    lamp.position.set(13.8, 2.15, 471.4); this.group.add(lamp);
    this.group.add(this.makeSign());
    // at most 6 PropKit props
    props.add(this.group, 'stall', { x: 17, z: 458.5, rotY: Math.PI, text: 'BAIT & LURES', color: 0x2f8f5b });
    props.add(this.group, 'sign', { x: 19.5, z: 463, rotY: -Math.PI / 2, text: 'REGATTA', color: 0x1d8fa8 });
    props.add(this.group, 'lamp', { x: 9.5, z: 466 });
    props.add(this.group, 'desk', { x: 17, z: 466, rotY: Math.PI, text: 'TICKETS' });
    props.add(this.group, 'barrels', { x: 18.8, z: 463 });
    props.add(this.group, 'cones', { x: 9.5, z: 457.5, rotY: 0 });
    // Run only: start beam + poles at the water start
    const rp: THREE.BufferGeometry[] = [];
    const x = this.start.x, z = this.start.z;
    part(rp, new THREE.CylinderGeometry(0.09, 0.09, 4.6, 6), 0x39434e, x - 8, 2.3, z + 3);
    part(rp, new THREE.CylinderGeometry(0.09, 0.09, 4.6, 6), 0x39434e, x + 8, 2.3, z + 3);
    part(rp, new THREE.BoxGeometry(16.6, 0.7, 0.14), 0xff8a2e, x, 4.6, z + 3);
    const rm = mergeGeometries(rp, false);
    rp.forEach((g) => g.dispose());
    if (rm) {
      const m = new THREE.Mesh(rm, mats.std({ vertexColors: true, roughness: 0.7 }));
      m.name = 'drag-start-beam'; m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix();
      this.runGroup.add(m);
    }
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
  }

  private def(id: string) { return BOAT_DEFS.find((d) => d.id === id) ?? BOAT_DEFS[0]; }

  private startRace() {
    if (this.active || this.disposed || this.game.dead || !this.open()) return;
    const p = this.game.player;
    if (p.vehicle || (this.game as any).flying) { this.game.hud.toast('DOCKSIDE DRAG', 'Step out of your vehicle first'); return; }
    if (Math.hypot(p.position.x - CX, p.position.z - CZ) > 14 && Math.hypot(p.position.x - this.start.x, p.position.z - this.start.z) > 14) {
      this.game.hud.toast('DOCKSIDE DRAG', `Go to the trailer at ${CX}, ${CZ}`); return;
    }
    try {
      this.playerBoat = new Boat(this.game, this.def('speed-a'), this.start.clone(), 0);
    } catch (e) { console.warn('drag player boat spawn failed', e); this.playerBoat = null; }
    if (!this.playerBoat) { this.game.hud.toast('DOCKSIDE DRAG', 'No race boat available right now'); return; }
    this.playerBoat.moored = false; this.playerBoat.driver = 'player'; this.playerBoat.reset();
    this.rivals = [];
    for (let i = 0; i < 3; i++) {
      try {
        const pos = new THREE.Vector3(this.start.x + (i - 1) * 9, SEA_Y, this.start.z + 7);
        const b = new Boat(this.game, this.def(RIVAL_DEFS[i]), pos, 0);
        b.moored = false; b.driver = 'ai'; b.reset();
        this.rivals.push({ boat: b, gate: 0, finished: false, skill: RIVAL_SKILL[i] });
      } catch (e) { console.warn('drag rival spawn failed', e); this.rivals.push({ boat: null, gate: 0, finished: false, skill: RIVAL_SKILL[i] }); }
    }
    this.prevCamDist = this.game.camDist; this.game.camDist = 5.5;
    p.body.setEnabled(false);
    this.phase = 'count'; this.countLeft = COUNT_S; this.prevCount = COUNT_S; this.left = RACE_S; this.gate = 0;
    this.launched = false; this.launchKind = 'none'; this.ramCd = 0;
    this.active = true; this.races++;
    this.game.bus.emit('mission', { kind: 'start', id: 'dockside-drag-race', text: 'Beat 3 rival boats through 3 buoy gates - launch on green for double pay' });
    this.game.hud.toast('GREEN ROLL', 'Hold - the boat rolls off only on green!');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private applyPenalty(why: string) {
    this.left -= PENALTY_S;
    this.game.hud.toast(why, `-${PENALTY_S} s - ${Math.max(0, Math.ceil(this.left))} s left`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.45 }); } catch { /* optional */ }
  }

  private registerLaunch() {
    if (!this.active || this.phase !== 'count' || this.launched) return;
    this.launched = true;
    if (this.countLeft <= GREEN_WINDOW) {
      this.launchKind = 'green';
      this.game.hud.toast('GREEN ROLL!', 'Clean launch - every gate and the finish pay double');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    } else {
      this.launchKind = 'red';
      this.applyPenalty('RED LAUNCH!');
      for (const r of this.rivals) {
        if (!r.boat) continue;
        const t = r.boat.body.translation();
        r.boat.body.setTranslation({ x: t.x, y: waterLevelAt(t.x, t.z) + 0.1, z: t.z + HEAD_START }, true);
        r.boat.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        r.skill = Math.min(1, r.skill + 0.12); // dropped a place: rivals start ahead and sharper
      }
      this.game.hud.toast('DROPPED A PLACE', 'Rivals start 14 m ahead');
    }
  }

  private payMult(): number { return this.launchKind === 'green' ? 2 : 1; }

  private gateCleared(i: number) {
    const pay = PAY.petty * this.payMult();
    this.game.bus.emit('cash', { amount: pay, reason: 'dockside drag gate' });
    this.game.hud.toast(`GATE ${i + 1}/3`, `+${pay} dollars${this.launchKind === 'green' ? ' - green double' : ''} - next buoy blipped`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.gate++;
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.phase = 'done';
    const g = this.game, p = g.player;
    if (this.playerBoat) {
      try { this.playerBoat.driver = null; this.playerBoat.input.throttle = 0; this.playerBoat.input.steer = 0; this.playerBoat.input.brake = true; this.playerBoat.dispose(); } catch { /* gone */ }
      this.playerBoat = null;
    }
    for (const r of this.rivals) if (r.boat) { try { r.boat.dispose(); } catch { /* gone */ } }
    this.rivals = [];
    p.body.setEnabled(true);
    p.body.setTranslation({ x: CX, y: 1.5, z: CZ + 2 }, true);
    p.velocity.set(0, 0, 0); p.position.set(CX, 1.5, CZ + 2);
    p.mesh.visible = true; g.camDist = this.prevCamDist;
    if (won) {
      this.wins++;
      const pay = PAY.score * this.payMult();
      g.bus.emit('cash', { amount: pay, reason: 'dockside drag win' });
      g.bus.emit('mission', { kind: 'pass', id: 'dockside-drag-race', text: 'Dockside drag won' });
      g.hud.toast('DRAG WON!', `${why} - +${pay} dollars`);
      try { g.wanted?.addHeat(-30); } catch { /* optional */ }
    } else {
      g.bus.emit('mission', { kind: 'fail', id: 'dockside-drag-race', text: why });
      g.hud.toast('DRAG OVER', why);
    }
    this.phase = 'idle'; this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  fixedUpdate(dt: number) {
    if (!this.active || this.game.dead) return;
    const inp = this.game.input;
    if (this.playerBoat) {
      if (this.phase === 'count') {
        if (!this.launched && inp.axis('KeyS', 'KeyW') > 0.3) this.registerLaunch();
        if (this.launched) {
          this.playerBoat.input.throttle = inp.axis('KeyS', 'KeyW');
          this.playerBoat.input.steer = inp.axis('KeyA', 'KeyD');
          this.playerBoat.input.brake = inp.down('Space');
          this.playerBoat.input.boost = inp.down('ShiftLeft');
        } else {
          this.playerBoat.input.throttle = 0; this.playerBoat.input.steer = 0; this.playerBoat.input.brake = true;
        }
      } else if (this.phase === 'run') {
        this.playerBoat.input.throttle = inp.axis('KeyS', 'KeyW');
        this.playerBoat.input.steer = inp.axis('KeyA', 'KeyD');
        this.playerBoat.input.brake = inp.down('Space');
        this.playerBoat.input.boost = inp.down('ShiftLeft');
      }
      this.playerBoat.fixedUpdate(dt, this.game.time);
    }
    for (const r of this.rivals) {
      if (!r.boat || r.finished) continue;
      const b = r.boat;
      if (this.phase !== 'run') { b.input.throttle = 0; b.input.steer = 0; b.input.brake = true; b.fixedUpdate(dt, this.game.time); continue; }
      const tgt = this.gates[r.gate];
      if (!tgt) { b.input.throttle = 0; b.fixedUpdate(dt, this.game.time); continue; }
      const dx = tgt.x - b.position.x, dz = tgt.z - b.position.z;
      if (Math.hypot(dx, dz) < GATE_R) { r.gate++; if (r.gate >= this.gates.length) { r.finished = true; b.input.throttle = 0; } }
      const errN = Math.atan2(Math.sin(Math.atan2(dx, dz) - b.yaw), Math.cos(Math.atan2(dx, dz) - b.yaw));
      const ax = b.position.x + Math.sin(b.yaw) * 45, az = b.position.z + Math.cos(b.yaw) * 45;
      let steer = THREE.MathUtils.clamp(-errN * 1.6, -1, 1);
      let thr = Math.abs(errN) > 1 ? 0.3 : 0.55 + r.skill * 0.3;
      if (!this.game.city.isWater(ax, az) || SEA_Y - terrainHeight(ax, az) < 1.5) { steer = 1; thr = Math.min(thr, 0.3); }
      b.input.steer = steer; b.input.throttle = thr; b.input.brake = false; b.input.boost = false;
      b.fixedUpdate(dt, this.game.time);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const g = this.game, p = g.player, cam = g.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const camNear = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = camNear || this.active;
    this.runGroup.visible = this.active;
    // the one moving thing at rest: trailer wheels turn, lamp + wheels pulse
    if (camNear && this.pulseMat) {
      this.pulseMat.emissiveIntensity = 0.7 + Math.sin(g.time * 3) * 0.5;
      for (const w of this.wheels) w.rotation.z -= dt * 0.9;
    }
    if (!camNear && !this.active) { this.setHud(''); this.restRing.setVisible(false); return; }
    if (!this.active) {
      this.restRing.set(CX, 0.1, CZ, 2.5 + Math.sin(g.time * 3) * 0.25);
      this.restRing.setVisible(camNear);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.open() ? '#ffd23f' : '#8a8f96'; this.blip.size = 8;
      g.frameBlips.push(this.blip);
      if (this.open() && !g.dead && !p.vehicle && !(g as any).flying && Math.hypot(p.position.x - CX, p.position.z - CZ) < 12)
        (g as any).interact?.offer({ id: 'dockside-drag-start', x: CX, y: 1.2, z: CZ, r: 12, priority: 4, vehicleOk: true,
          label: `Start a dockside drag - launch on green for double, 3 gates, finish pays ${PAY.score} dollars`, act: () => this.startRace() });
      this.setHud(this.open() ? `DOCKSIDE DRAG - launch on green for double, ${PAY.petty} dollars a gate, finish ${PAY.score} dollars - ${this.races ? `${this.wins}/${this.races} won` : 'first race free'}` : `DOCKSIDE DRAG CLOSED - back ${OPEN_H}:00-${CLOSE_H}:00`);
      return;
    }
    // ---- live race ----
    this.restRing.setVisible(false);
    this.lightOrb.setVisible(true);
    this.lightOrb.set(this.start.x, 4.6, this.start.z + 3, 0.6);
    if (this.phase === 'count') {
      this.countLeft -= dt;
      const green = this.countLeft <= GREEN_WINDOW;
      if (this.prevCount > GREEN_WINDOW && green) this.game.hud.toast('GREEN!', 'Launch now - double pay');
      this.prevCount = this.countLeft;
      this.lightOrb.setColor(green ? 0x3cdc5a : 0xff4433);
      this.ring.set(this.start.x, waterLevelAt(this.start.x, this.start.z) + 0.15, this.start.z, 6 + Math.sin(g.time * 6) * 0.6);
      this.ring.setColor(green ? 0x3cdc5a : 0xff4433);
      this.ring.setVisible(true);
      this.blip.x = this.start.x; this.blip.z = this.start.z; this.blip.color = green ? '#3cdc5a' : '#ff5a3a'; this.blip.size = 10;
      g.frameBlips.push(this.blip);
      if (!this.launched) {
        (g as any).interact?.offer({
          id: 'dockside-launch', x: this.start.x, y: 1.2, z: this.start.z, r: 40, priority: 6,
          label: green ? 'LAUNCH! Green roll - double pay' : 'LAUNCH - red! -10 s and rivals ahead',
          act: () => this.registerLaunch(),
        });
      }
      if (this.countLeft <= 0) {
        if (!this.launched) { this.launched = true; this.launchKind = 'neutral'; }
        this.phase = 'run';
        this.game.hud.toast('GO!', this.launchKind === 'green' ? 'Green roll - chase the buoy blip' : 'Green - chase the buoy blip');
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      }
      this.setHud(`GREEN ROLL - ${green ? 'GREEN - LAUNCH!' : 'RED - WAIT'} ${Math.max(0, this.countLeft).toFixed(1)}${this.launchKind === 'green' ? ' - x2 pay' : ''}`);
      this.syncAll();
      if (this.playerBoat) {
        const seat = this.playerBoat.local(0, this.playerBoat.def.seatY, -this.playerBoat.hl * 0.1);
        p.body.setTranslation({ x: seat.x, y: seat.y + 0.9, z: seat.z }, false);
        p.position.copy(seat); p.velocity.set(0, 0, 0); p.moveSpeed = 0; p.grounded = true;
        p.facing = this.playerBoat.yaw; p.mesh.visible = true; p.mesh.position.copy(seat); p.mesh.rotation.y = this.playerBoat.yaw;
      }
      return;
    }
    if (this.phase !== 'run') { this.setHud(''); return; }
    this.left -= dt;
    if (this.left <= 0) { this.end(false, `Out of time on gate ${this.gate + 1} of 3`); return; }
    this.ramCd -= dt;
    if (!this.playerBoat) { this.end(false, 'Race boat lost'); return; }
    const pb = this.playerBoat;
    this.syncAll();
    const seat = pb.local(0, pb.def.seatY, -pb.hl * 0.1);
    p.body.setTranslation({ x: seat.x, y: seat.y + 0.9, z: seat.z }, false);
    p.position.copy(seat); p.velocity.set(0, 0, 0); p.moveSpeed = 0; p.grounded = true;
    p.facing = pb.yaw; p.mesh.visible = true; p.mesh.position.copy(seat); p.mesh.rotation.y = pb.yaw;
    const tgt = this.gates[this.gate];
    if (tgt) {
      this.blip.x = tgt.x; this.blip.z = tgt.z; this.blip.color = '#3cdc5a'; this.blip.size = 10;
      g.frameBlips.push(this.blip);
      this.ring.set(tgt.x, waterLevelAt(tgt.x, tgt.z) + 0.15, tgt.z, GATE_R + Math.sin(g.time * 4) * 0.5);
      this.ring.setColor(0xffd23f);
      this.ring.setVisible(true);
      if (Math.hypot(pb.position.x - tgt.x, pb.position.z - tgt.z) < GATE_R) {
        this.gateCleared(this.gate);
        if (this.gate >= this.gates.length) {
          const rivalDone = this.rivals.some((r) => r.finished);
          this.end(!rivalDone, rivalDone ? 'A rival crossed the last buoy first' : 'You crossed all 3 buoys first');
          return;
        }
      }
    } else this.ring.setVisible(false);
    if (this.rivals.some((r) => r.finished)) { this.end(false, 'A rival finished all 3 buoys first'); return; }
    if (this.ramCd <= 0) {
      for (const r of this.rivals) {
        if (!r.boat || r.finished) continue;
        if (Math.hypot(pb.position.x - r.boat.position.x, pb.position.z - r.boat.position.z) < 4.5 && Math.abs(pb.speed) > 3) {
          this.ramCd = 3;
          this.applyPenalty('RIVAL RAM!');
          try { g.wanted?.addHeat(30); } catch { /* optional */ }
          break;
        }
      }
    }
    const dist = tgt ? Math.round(Math.hypot(pb.position.x - tgt.x, pb.position.z - tgt.z)) : 0;
    const rivalsAhead = this.rivals.filter((r) => r.gate > this.gate || r.finished).length;
    this.setHud(`GATE ${Math.min(3, this.gate + 1)}/3 - ${Math.ceil(this.left)}s - ${dist}m - ${rivalsAhead} rival${rivalsAhead === 1 ? '' : 's'} ahead${this.launchKind === 'green' ? ' - x2' : ''} - ${Math.round(Math.abs(pb.speed) * 3.6)} km/h`);
  }

  private syncAll() {
    if (this.playerBoat) this.playerBoat.syncMesh(0);
    for (const r of this.rivals) if (r.boat) r.boat.syncMesh(0);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.playerBoat) { try { this.playerBoat.dispose(); } catch { /* gone */ } this.playerBoat = null; }
    for (const r of this.rivals) if (r.boat) { try { r.boat.dispose(); } catch { /* gone */ } }
    this.rivals = [];
    try { this.ring.remove(); } catch { /* already gone */ }
    try { this.restRing.remove(); } catch { /* already gone */ }
    try { this.lightOrb.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.pulseMat?.dispose(); this.pulseMat = null;
    this.signMat?.dispose(); this.signMat = null;
    this.signTex?.dispose(); this.signTex = null;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).docksideDragRace;
  }
}
