/**
 * S3886 Harbour Tide Gate - the tide is the key.
 * Rust Docks front at (-630, -260) on a quay strip x -645..-620, ground y 0.
 * The gate only passes while the water sits in its band (2.2-3.4 m on the
 * gauge): lock passes are safe but only work in the band, rush passes work
 * any time and raise heat. One 150 s Level Pass costs PAY.petty; six passes
 * bank PAY.gig. Out-of-band lock attempts cost 10 s. The tide rises into the
 * band on a 60 s cycle, so a pass can be banked inside a minute.
 * One merged static set (vertex colours, one material), one moving gate
 * panel, waterline and gauge lamp on one unique emissive material.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { charge } from '../core/Wallet';
import { PAY } from './Bank';

const SX = -630, SZ = -260;          // front / offer point, quay strip x -645..-620
const GATE_X = -645;                  // quay wall / gate line
const NEAR = 300;
const RUN_S = 150;
const GOAL = 6;
const PERIOD = 60;                    // tide cycle: rises into the band within 60 s
const BAND_LO = 2.2, BAND_HI = 3.4;   // gauge metres
const _col = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  _col.setHex(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = _col.r; a[i * 3 + 1] = _col.g; a[i * 3 + 2] = _col.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.rotateX(rx); n.rotateY(ry); n.rotateZ(rz); n.translate(x, y, z);
  return tint(n, hex);
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0, rz = 0): THREE.BufferGeometry {
  return part(new THREE.BoxGeometry(w, h, d), x, y, z, 0, ry, rz, hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 9, rx = 0, rz = 0): THREE.BufferGeometry {
  return part(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, rx, 0, rz, hex);
}

export class HarbourTideGate implements System {
  static anchor = { x: SX, z: SZ, r: 50 };

  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // gate, jetty, lock house, water, lamps: run only, GATE sign + ring stay at rest
  private disposed = false;
  private panel: THREE.Mesh | null = null;
  private water: THREE.Mesh | null = null;
  private waterline: THREE.Mesh | null = null;
  private lampMesh: THREE.Mesh | null = null;
  private glowMat: THREE.MeshStandardMaterial | null = null;
  private ring!: InstHandle;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private blip: Blip = { x: SX, z: SZ, color: '#2fe8c8', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  private running = false;
  private passes = 0;
  private timeLeft = 0;
  private tide = 1.0;
  private inBand = false;
  private panelY = 0;
  private glowBand = false;
  private glowInit = false;

  constructor(private game: Game) {
    (game as any).harbourTideGate = this;
    this.group.name = 'harbour-tide-gate';
    this.group.add(this.runGroup);
    this.runGroup.visible = false;
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: SX, y: 0.06, z: SZ, scale: 2.6, color: 0x2fe8c8, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'tidegate', name: 'TIDE GATE', glyph: 'T', bg: '#0e7d8a',
        rows: () => [
          { t: 'Rust Docks Tide Gate', s: this.running ? `${this.passes}/${GOAL} passes - ${Math.ceil(Math.max(0, this.timeLeft))}s left` : `Tide ${this.tide.toFixed(1)} m - band ${BAND_LO}-${BAND_HI} m`, c: '#2fe8c8' },
          { t: 'Start a Level Pass', s: `${RUN_S} s - ${GOAL} passes - +${PAY.gig} dollars`, act: () => this.start() },
        ],
      });
    }
  }

  busy(): boolean { return this.running; }
  debug() { return { active: this.running, visible: this.group.visible, tide: +this.tide.toFixed(2), inBand: this.inBand, passes: this.passes, timeLeft: Math.max(0, Math.ceil(this.timeLeft)) }; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material, target: THREE.Object3D): THREE.Mesh {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), mat);
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    target.add(mesh);
    return mesh;
  }

  private build() {
    const kit = mats.std({ vertexColors: true, roughness: 0.72, metalness: 0.35 });
    const rust = 0x8a4a2e, rustDark = 0x5f3320, teal = 0x2f8f96, tealDark = 0x1f5f66;
    const concrete = 0x8d8f8a, wood = 0x7a5a36, woodDark = 0x4f3a22, cream = 0xd8c9a8, white = 0xe8e2d2;
    const P: THREE.BufferGeometry[] = [];
    // Quay apron x -645..-620, z -270..-250
    P.push(box(25, 0.3, 20, -632.5, 0.15, -260, concrete));
    P.push(box(25, 0.12, 0.8, -632.5, 0.36, -249.6, rustDark)); // kerb lip east edge
    // Quay wall at x -645.5, gap z -262.2..-257.8 for the gate
    P.push(box(1.2, 2.2, 10.2, -645.5, 1.1, -267.1, rustDark));
    P.push(box(1.2, 2.2, 10.2, -645.5, 1.1, -252.9, rustDark));
    P.push(box(1.5, 0.25, 10.2, -645.5, 2.32, -267.1, rust));
    P.push(box(1.5, 0.25, 10.2, -645.5, 2.32, -252.9, rust));
    // Piles under wall and jetty
    for (let z = -270; z <= -250; z += 3) P.push(cyl(0.22, 0.26, 3.4, -645.5, 0.2, z, woodDark));
    // Jetty west of the quay: deck x -660..-645, z -263..-257
    P.push(box(15, 0.3, 6, -652.5, 0.9, -260, wood));
    for (let x = -659; x <= -646; x += 2.6) {
      P.push(cyl(0.2, 0.24, 3.2, x, 0.1, -262.8, woodDark));
      P.push(cyl(0.2, 0.24, 3.2, x, 0.1, -257.2, woodDark));
    }
    for (let x = -658; x <= -647; x += 3.6) {
      P.push(box(0.18, 1.1, 0.18, x, 1.6, -262.8, rust));
      P.push(box(0.18, 1.1, 0.18, x, 1.6, -257.2, rust));
    }
    P.push(box(15, 0.14, 0.14, -652.5, 2.15, -262.8, rustDark));
    P.push(box(15, 0.14, 0.14, -652.5, 2.15, -257.2, rustDark));
    // Gate frame: posts + beam + braces spanning the 4.4 m gap
    P.push(box(0.9, 5.6, 0.9, GATE_X, 2.8, -262.2, rust));
    P.push(box(0.9, 5.6, 0.9, GATE_X, 2.8, -257.8, rust));
    P.push(box(0.9, 1.1, 5.8, GATE_X, 5.9, -260, rustDark));
    P.push(box(0.45, 0.45, 5.0, GATE_X, 4.6, -260, teal));
    P.push(box(0.3, 3.6, 0.3, GATE_X, 3.4, -260, rustDark, 0, 0.55)); // diagonal brace
    // Level gauge post east of the gate, ticks 0..4 m
    P.push(box(0.4, 5.2, 0.4, -641.8, 2.6, -262.8, tealDark));
    P.push(box(0.7, 0.35, 0.7, -641.8, 5.35, -262.8, rust));
    for (let m = 0; m <= 8; m++) {
      const y = 0.3 + (m / 8) * 4.4;
      P.push(box(0.55, 0.09, 0.55, -641.55, y, -262.8, m >= 4 && m <= 7 ? teal : white));
    }
    P.push(box(0.1, 1.15, 0.5, -641.55, 2.85, -262.8, teal)); // painted band zone
    // Weathered lock house at x -628, z -265.5
    P.push(box(6, 3.2, 5, -628, 1.6, -265.5, cream));
    P.push(box(6.4, 0.25, 5.4, -628, 3.32, -265.5, rustDark));
    P.push(box(3.9, 0.35, 6.2, -629.95, 4.25, -265.5, rust, 0, 0.42)); // gable roof, ridge along z
    P.push(box(3.9, 0.35, 6.2, -626.05, 4.25, -265.5, rustDark, 0, -0.42));
    P.push(box(1.1, 2.1, 0.2, -625.1, 1.05, -265.5, woodDark)); // door on east face
    P.push(box(1.6, 1.2, 0.15, -628, 2.0, -262.95, teal));       // window, front
    P.push(box(1.6, 1.2, 0.15, -628, 2.0, -268.05, tealDark));
    P.push(box(0.7, 1.4, 0.7, -630.5, 4.4, -266.5, rustDark)); // chimney
    P.push(box(1.2, 0.9, 1.2, -626.5, 0.45, -262.2, wood));     // crate stack by door
    P.push(box(0.9, 0.8, 0.9, -626.9, 1.3, -262.4, rust));
    // Real boat at the jetty, west of the quay
    P.push(box(7, 1.5, 2.6, -654, 0.1, -260, rustDark));
    P.push(box(2.2, 1.2, 2.2, -650.6, 0.5, -260, rust, Math.PI / 4)); // bow
    P.push(box(6.6, 0.25, 2.3, -654, 0.95, -260, wood));
    P.push(box(2.6, 1.6, 2.2, -655, 1.7, -260, cream)); // cabin
    P.push(box(2.8, 0.2, 2.4, -655, 2.6, -260, rustDark));
    P.push(box(0.9, 0.9, 0.9, -653.4, 1.5, -260, teal));
    P.push(cyl(0.09, 0.09, 4.2, -656.5, 2.9, -260, white));
    P.push(box(0.5, 1.2, 0.5, -657.2, 1.6, -260, woodDark));
    this.merged(P, kit, this.runGroup);
    // Sliding gate panel (rises into the beam when the level is in the band)
    const panelParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) panelParts.push(box(0.35, 3.2, 0.7, GATE_X, 1.6, -261.6 + i * 1.05, tealDark));
    panelParts.push(box(0.5, 0.5, 4.6, GATE_X, 3.3, -260, rust));
    panelParts.push(box(0.5, 0.45, 4.6, GATE_X, 0.3, -260, rustDark));
    this.panel = this.merged(panelParts, kit, this.runGroup);
    this.panel.matrixAutoUpdate = true; // rises with the tide
    // Water west of the quay
    const wg = new THREE.PlaneGeometry(26, 32).rotateX(-Math.PI / 2);
    this.myGeos.push(wg);
    this.water = new THREE.Mesh(wg, mats.basic({ color: 0x1d7f9c }));
    this.water.position.set(-657, 0, -260);
    this.water.renderOrder = 1;
    this.runGroup.add(this.water);
    // One unique emissive material: gauge lamp + moving waterline strip
    this.glowMat = mats.unique({ color: 0x111111, emissive: 0xff9a2a, emissiveIntensity: 1.2, roughness: 0.4 });
    this.myMats.push(this.glowMat);
    const lampGeo = new THREE.SphereGeometry(0.28, 10, 8);
    this.myGeos.push(lampGeo);
    this.lampMesh = new THREE.Mesh(lampGeo, this.glowMat);
    this.lampMesh.position.set(-641.8, 5.75, -262.8);
    this.runGroup.add(this.lampMesh);
    const wlGeo = new THREE.BoxGeometry(0.18, 0.22, 20).toNonIndexed();
    this.myGeos.push(wlGeo);
    this.waterline = new THREE.Mesh(wlGeo, this.glowMat);
    this.waterline.position.set(-644.8, 0.5, -260);
    this.runGroup.add(this.waterline);
    // Dressing: exactly 6 PropKit props, run only
    props.add(this.runGroup, 'neon', { x: -624.9, y: 4.2, z: -265.5, rotY: Math.PI / 2, text: 'TIDE', color: 0x2fe8c8 });
    props.add(this.runGroup, 'lamp', { x: -624, z: -253, color: 0xffd9a0 });
    props.add(this.runGroup, 'floodlight', { x: -638, z: -267, rotY: Math.PI / 2, color: 0xbfd8ff });
    props.add(this.runGroup, 'sign', { x: -630, z: -253.2, text: 'TIDE\nBAND', color: 0x2fe8c8 });
    props.add(this.runGroup, 'barrels', { x: -623, z: -267, rotY: -0.2, color: 0x2f8f96 });
    props.add(this.runGroup, 'cones', { x: -633, z: -253, rotY: 0.15, color: 0xff5a2a });
    props.add(this.group, 'sign', { x: SX, y: 0, z: SZ, rotY: Math.PI / 2, text: 'GATE', color: 0x2fe8c8 });
  }

  private sampleTide() {
    let t = 2.3 + 1.3 * Math.sin((Math.PI * 2 * this.game.time) / PERIOD);
    const w = (this.game as any).weather;
    const wx = typeof w?.wind?.x === 'number' ? w.wind.x : typeof w?.cur?.wind?.x === 'number' ? w.cur.wind.x : 0;
    t += Math.min(0.25, Math.abs(wx) * 0.02);
    this.tide = Math.max(0.7, Math.min(3.8, t));
    this.inBand = this.tide >= BAND_LO && this.tide <= BAND_HI;
  }

  start() {
    if (this.running || this.disposed || this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'tide gate level pass')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.running = true; this.runGroup.visible = true; this.passes = 0; this.timeLeft = RUN_S;
    this.game.bus.emit('mission', { kind: 'start', id: 'harbour-tide-gate', text: `Level pass - ${GOAL} passes while the tide is in the band` });
    this.game.hud.toast('LEVEL PASS', `6 passes in ${RUN_S} s - lock it, or rush it for heat`);
  }

  private stop() { if (this.running) this.finish(false); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private finish(win: boolean) {
    if (!this.running) return;
    this.running = false;
    this.runGroup.visible = false;
    this.ring.setColor(0x2fe8c8);
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'harbour tide gate level pass' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'harbour-tide-gate' });
      this.game.hud.toast('LEVEL PASS BANKED', `6 passes - +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'harbour-tide-gate' });
      this.game.hud.toast('TIDE PASS FAILED', `${this.passes}/${GOAL} passes - the water waited for no one`);
    }
    this.setHud('');
  }

  private pass(rushed: boolean) {
    if (!this.running) return;
    if (!rushed && !this.inBand) {
      this.timeLeft -= 10;
      this.game.hud.toast('GATE SHUT', `Tide ${this.tide.toFixed(1)} m - outside ${BAND_LO}-${BAND_HI} m, -10 s`);
      if (this.timeLeft <= 0) this.finish(false);
      return;
    }
    this.passes++;
    if (rushed) {
      try { this.game.wanted?.addHeat(25); } catch { /* wanted optional */ }
      this.game.hud.toast(`RUSHED PASS ${this.passes}/${GOAL}`, 'Fast through - +25 heat');
    } else {
      this.game.hud.toast(`LOCK PASS ${this.passes}/${GOAL}`, 'Safe, while the level holds');
    }
    if (this.passes >= GOAL) this.finish(true);
  }

  private sound() {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: new THREE.Vector3(SX, 2, SZ) }); } catch { /* audio optional */ }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - SX, dz = cam.z - SZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    this.sampleTide();
    if (this.running) {
      // Waterline follows the gauge; panel rises in the band; glow flips on band change only.
      if (this.water) this.water.position.y = -0.55 + this.tide * 0.32;
      if (this.waterline) this.waterline.position.y = 0.15 + this.tide * 0.42;
      const targetY = this.inBand ? 2.9 : 0;
      this.panelY += (targetY - this.panelY) * Math.min(1, d * 2);
      if (this.panel) this.panel.position.y = this.panelY;
      if ((!this.glowInit || this.inBand !== this.glowBand) && this.glowMat) {
        this.glowInit = true; this.glowBand = this.inBand;
        this.glowMat.emissive.setHex(this.inBand ? 0x2fe8c8 : 0xff9a2a);
        this.glowMat.emissiveIntensity = this.inBand ? 1.8 : 0.9;
      }
      this.ring.setColor(this.inBand ? 0x2fe8c8 : 0xff9a2a);
    }
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    const atFront = (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 25;
    const atGate = (p.x - GATE_X) ** 2 + (p.z - SZ) ** 2 < 20;
    if (!this.running && !this.game.player.vehicle && !this.game.dead && atFront) {
      interact?.offer({
        id: 'harbour-tide-gate-start', x: SX, y: 1, z: SZ, r: 5, priority: 3,
        label: this.inBand ? `Start Level Pass - tide ${this.tide.toFixed(1)} m IN THE BAND - ${PAY.petty} dollars` : `Start Level Pass - tide ${this.tide.toFixed(1)} m, band ${BAND_LO}-${BAND_HI} m - ${PAY.petty} dollars`,
        act: () => this.start(),
      });
    }
    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(false); return; }
      this.setHud(`TIDE ${this.tide.toFixed(1)} m ${this.inBand ? 'IN BAND' : 'WAIT'} - ${this.passes}/${GOAL} passes - ${Math.ceil(this.timeLeft)}s`);
      if (!this.game.player.vehicle && !this.game.dead && atGate) {
        interact?.offer({
          id: 'harbour-tide-gate-lock', x: GATE_X, y: 1, z: SZ, r: 4.5, priority: 5, hold: 1,
          label: this.inBand ? `Lock pass ${this.passes + 1}/${GOAL} - hold to work - safe in the band` : `Lock pass - hold to work - shut at ${this.tide.toFixed(1)} m (-10 s)`,
          act: () => this.pass(false),
        });
        interact?.offer({
          id: 'harbour-tide-gate-rush', x: GATE_X, y: 1, z: SZ, r: 4.5, priority: 4, hold: 1,
          label: `Rush pass ${this.passes + 1}/${GOAL} - hold to work - any level, +25 heat`,
          act: () => this.pass(true),
        });
      }
    } else if (atFront) {
      this.setHud(`TIDE ${this.tide.toFixed(1)} m - ${this.inBand ? 'IN BAND - start a Level Pass' : `band ${BAND_LO}-${BAND_HI} m`}`);
    } else this.setHud('');
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.ring?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.myGeos.length = 0; this.myMats.length = 0;
    delete (this.game as any).harbourTideGate;
  }
}
