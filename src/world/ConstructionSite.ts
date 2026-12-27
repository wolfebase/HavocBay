/**
 * S3763 - Palm Flats construction site, rebuilt around the swing.
 * One coral tower crane faces north; its load is a metronome. The trolley
 * swings the load between a park position by the mast and the Swing Gate
 * every 8 s (gate at the swing extreme, where it dwells longest), and the
 * load also pendulums side to side. The Swing Gate shift (hut offer, 120 s,
 * hours 07:00-19:00) pays PAY.petty per pass: hold 1 s at the gate ring
 * only while the load is at the gate. A swing that leaves the gate with
 * you standing there and no pass costs 10 s; 6 passes pay PAY.job.
 * All static geometry is one vertex-coloured merge; the load and the
 * mast beacon share one unique emissive material. Mixer theft and the
 * canteen offer are kept. Procedural only.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { mergeGeos, tint } from './Materials';

const CX = 451, CZ = 123;
const MAST = { x: CX, z: CZ + 5 }; // mast at (451, 128), jib runs north
const GATE = { x: CX, z: CZ - 15 }; // swing-gate ring at (451, 108)
const FENCE_Z = CZ - 22; // north fence line (451, 101)
const HUT = { x: CX + 7, z: CZ - 7 }; // site hut (458, 116), door faces north
const PARK_Z = 126, GATE_Z = 108;
const PERIOD = 8, GOAL = 6, SHIFT_TIME = 120, GATE_WIN = 1.8;
const SAND = 0xd9c49a, SAND2 = 0xc4ad7d, CONCRETE = 0xb8b4aa, CONCRETE2 = 0x9a968e;
const CORAL = 0xff6a4a, TURQ = 0x2fd8c8, STUCCO = 0xe6dcc4, STEEL = 0x5a6068, DARK = 0x2a2c30;
const RUST = 0xb05a1a, YELLOW = 0xf2b705, RED = 0xd8121f;

export class ConstructionSite implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private root = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ring!: InstHandle;
  private ringColor = -1;
  private trolley = new THREE.Group();
  private pivot = new THREE.Group();
  private cable!: THREE.Mesh;
  private loadMesh!: THREE.Mesh;
  private beaconMat!: THREE.MeshStandardMaterial;
  private mixer: any = null;
  private parked: any = null;
  private cols: any[] = [];
  private propGroups: THREE.Object3D[] = [];
  private disposed = false;
  private shifting = false;
  private shiftLeft = 0;
  private passes = 0;
  private swingT = 0;
  private loadZ = PARK_Z;
  private atGate = false;
  private wasAtGate = false;
  private passedThisSwing = false;
  private nearGateSeen = false;
  private stealCool = 0;
  private blip = { x: CX, z: CZ, color: '#ff6a4a', size: 8 };

  constructor(private game: Game) {
    (game as any).constructionSite = this;
    this.root.name = 'construction-site';
    game.gfx.scene.add(this.root);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.buildSite();
    this.buildCrane();
    this.ring = inst.add('ring', { x: GATE.x, y: 0.06, z: GATE.z, scale: 3, color: 0xffd23f, owner: this.root });
    this.mixer = this.spawn('truck-flat', CX + 11, CZ + 11, -Math.PI / 2, YELLOW);
    this.parked = this.spawn('sedan', CX + 32, CZ, Math.PI / 2, TURQ);
    game.bus.on('playerEnterVehicle', (e) => {
      if (this.disposed || e.vehicle !== this.mixer || this.game.time - this.stealCool <= 5) return;
      this.stealCool = this.game.time;
      game.bus.emit('crime', { kind: 'mixer-theft', heat: 100, position: game.player.position.clone() });
      game.bus.emit('toast', { big: 'MIXER STOLEN', small: 'The site crew called it in: +1 star' });
    });
    game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false); });
  }

  private spawn(kind: string, x: number, z: number, yaw: number, color: number) {
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, 0.9, z), yaw, color);
      try { (v as any).input.handbrake = true; } catch { /* parked */ }
      return v;
    } catch { return null; }
  }

  debug() {
    const p = this.game.player.position;
    return { active: this.shifting, visible: this.root.visible, shifting: this.shifting, passes: this.passes,
      goal: GOAL, shiftLeft: +this.shiftLeft.toFixed(0), loadZ: +this.loadZ.toFixed(1), atGate: this.atGate,
      mixer: !!this.mixer, parked: !!this.parked, playerDist: +Math.hypot(p.x - CX, p.z - CZ).toFixed(1) };
  }

  busy() { return this.shifting; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    try { this.cols.push(this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.9))); } catch { /* no physics yet */ }
  }

  private onShift() { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 19; }

  private addProp(kind: Parameters<typeof props.add>[1], o: Parameters<typeof props.add>[2]) {
    const g = props.add(this.root, kind, o); this.propGroups.push(g); return g;
  }

  /** One tinted box part for the merged static geometry. Colour first. */
  private part(parts: THREE.BufferGeometry[], hex: number, x: number, y: number, z: number, w: number, h: number, d: number, ry = 0) {
    const g = tint(new THREE.BoxGeometry(w, h, d), hex);
    if (ry) g.rotateY(ry);
    g.translate(x, y, z);
    parts.push(g);
  }

  private buildSite() {
    const P: THREE.BufferGeometry[] = [];
    // Palm Flats sand apron + gate lane + pad under the ring
    this.part(P, SAND, CX, 0.1, CZ, 46, 0.2, 46);
    this.part(P, CONCRETE, CX, 0.22, CZ - 13, 10, 0.04, 26);
    this.part(P, CONCRETE, GATE.x, 0.22, GATE.z, 7, 0.04, 7);
    // Fence: posts every 4 m, two rails per side, gap at the gate (x 448..454)
    const x0 = CX - 22, x1 = CX + 1 + 21, z0 = CZ - 22, z1 = CZ + 22;
    for (let x = x0; x <= x1; x += 4) {
      this.part(P, STEEL, x, 1.7, z0, 0.25, 3.4, 0.25);
      this.part(P, STEEL, x, 1.7, z1, 0.25, 3.4, 0.25);
    }
    for (let z = z0 + 4; z <= z1; z += 4) {
      this.part(P, STEEL, x0, 1.7, z, 0.25, 3.4, 0.25);
      this.part(P, STEEL, x1, 1.7, z, 0.25, 3.4, 0.25);
    }
    this.part(P, STEEL, x0 + 10, 0.9, z1, 22, 0.14, 0.1); this.part(P, STEEL, x0 + 10, 2.7, z1, 22, 0.14, 0.1);
    this.part(P, STEEL, x1 - 10, 0.9, z1, 22, 0.14, 0.1); this.part(P, STEEL, x1 - 10, 2.7, z1, 22, 0.14, 0.1);
    this.part(P, STEEL, x0 + 10, 0.9, z0, 22, 0.14, 0.1); this.part(P, STEEL, x0 + 10, 2.7, z0, 22, 0.14, 0.1);
    this.part(P, STEEL, x1 - 10, 0.9, z0, 22, 0.14, 0.1); this.part(P, STEEL, x1 - 10, 2.7, z0, 22, 0.14, 0.1);
    this.part(P, STEEL, x0, 0.9, CZ, 0.14, 0.14, 22); this.part(P, STEEL, x0, 2.7, CZ, 0.14, 0.14, 22);
    this.part(P, STEEL, x1, 0.9, CZ, 0.14, 0.14, 22); this.part(P, STEEL, x1, 2.7, CZ, 0.14, 0.14, 22);
    // Gate posts + barrier arm (the gate the load swings to)
    this.part(P, CORAL, CX - 3, 2.2, FENCE_Z, 0.6, 4.4, 0.6);
    this.part(P, CORAL, CX + 3, 2.2, FENCE_Z, 0.6, 4.4, 0.6);
    this.part(P, TURQ, CX, 4.7, FENCE_Z, 7.2, 0.22, 0.22);
    // Site hut: stucco walls, coral roof, turquoise glass, door north
    const h = HUT;
    this.part(P, STUCCO, h.x, 1.75, h.z, 7, 3.1, 4.4);
    this.part(P, CORAL, h.x, 3.45, h.z, 7.5, 0.2, 5);
    this.part(P, DARK, h.x, 1.35, h.z - 2.24, 2.2, 2.3, 0.18);
    this.part(P, TURQ, h.x - 2.1, 1.9, h.z - 2.24, 2, 1.2, 0.06);
    this.part(P, TURQ, h.x + 2.1, 1.9, h.z - 2.24, 2, 1.2, 0.06);
    this.solid(h.x, 0.2, h.z, 3.5, 1.6, 2.2);
    // Material stacks and sand piles, kept inside the fence
    for (let i = 0; i < 6; i++) this.part(P, STEEL, CX - 17, 0.35 + i * 0.35, CZ - 12, 9, 0.3, 0.4);
    for (let i = 0; i < 6; i++) this.part(P, i % 2 ? CONCRETE : CONCRETE2, CX + 19, 0.45, CZ - 15 + i * 1.1, 1.1, 0.9, 1.1);
    for (let i = 0; i < 4; i++) {
      const pile = tint(new THREE.CylinderGeometry(0.5, 2.1, 1.3, 9), SAND2);
      pile.translate(CX - 18 + i * 4, 0.65, CZ + 16);
      P.push(pile);
    }
    for (let i = 0; i < 5; i++) this.part(P, RUST, CX - 20 + i * 1.1, 0.5, CZ + 8, 0.12, 1, 0.12, 0.3 * i);
    const geo = mergeGeos(P, true);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.15 }));
    mesh.name = 'construction-site-static'; mesh.receiveShadow = true; mesh.castShadow = false;
    this.root.add(mesh);
    // Six PropKit props: neon SITE sign, lamp, floodlight, desk, stall, cones
    this.addProp('neon', { x: MAST.x, y: 26.2, z: MAST.z - 24.4, rotY: Math.PI, text: 'SITE', color: TURQ });
    this.addProp('lamp', { x: CX - 18, z: CZ - 13, color: CORAL });
    this.addProp('floodlight', { x: CX + 19, z: CZ - 13, rotY: -0.6, color: 0xfff0c8 });
    this.addProp('desk', { x: HUT.x + 4.6, z: HUT.z - 1.6, rotY: 0.3, text: 'GUIDE' });
    this.addProp('stall', { x: HUT.x - 6.2, z: HUT.z - 1, rotY: 0.15, text: 'CANTEEN', color: YELLOW });
    this.addProp('cones', { x: CX + 5, z: FENCE_Z + 2.5, rotY: Math.PI / 2 });
  }

  private buildCrane() {
    const P: THREE.BufferGeometry[] = [];
    // Coral mast rails + braces, base plate
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) this.part(P, CORAL, MAST.x + sx * 0.9, 12, MAST.z + sz * 0.9, 0.45, 24, 0.45);
    for (let y = 4; y < 24; y += 4) this.part(P, DARK, MAST.x, y, MAST.z, 2.3, 0.25, 2.3);
    this.part(P, CONCRETE2, MAST.x, 0.3, MAST.z, 4, 0.6, 4);
    // Jib north (front), counter-jib south, apex and counterweight
    this.part(P, CORAL, MAST.x, 24.3, MAST.z - 12, 0.7, 0.7, 24);
    this.part(P, CORAL, MAST.x, 24.3, MAST.z + 4, 0.7, 0.7, 8);
    this.part(P, CORAL, MAST.x, 27.2, MAST.z, 0.6, 6, 0.6);
    this.part(P, TURQ, MAST.x, 24.3, GATE_Z - 0.6, 1.4, 1.4, 1.4);
    this.part(P, DARK, MAST.x, 23, MAST.z + 6.5, 3.4, 1.6, 2.2);
    this.part(P, CORAL, MAST.x, 23, MAST.z - 2.5, 2.2, 2, 2.2); // cab
    this.part(P, TURQ, MAST.x, 23.2, MAST.z - 3.65, 1.8, 1, 0.1); // cab glass, north face
    const geo = mergeGeos(P, true);
    const mast = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35 }));
    mast.name = 'construction-site-crane'; mast.castShadow = true;
    this.root.add(mast);
    this.solid(MAST.x, 0.3, MAST.z, 1.2, 1.5, 1.2);
    // Beacon on the apex: the one unique emissive material, shared with the load
    this.beaconMat = mats.unique({ color: 0x113333, emissive: TURQ, emissiveIntensity: 1.2, roughness: 0.4 });
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.55, 10, 8), this.beaconMat);
    beacon.position.set(MAST.x, 30.5, MAST.z); beacon.name = 'construction-site-beacon';
    this.root.add(beacon);
    // Trolley, cable and load: the moving part
    this.trolley.position.set(MAST.x, 23.9, PARK_Z);
    this.root.add(this.trolley);
    const tGeo = mergeGeos([
      tint(new THREE.BoxGeometry(1.6, 0.9, 1.6), DARK),
      tint(new THREE.BoxGeometry(1.7, 0.18, 1.7).translate(0, 0.55, 0), TURQ),
    ], true);
    this.trolley.add(new THREE.Mesh(tGeo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35 })));
    this.pivot.position.set(0, -0.45, 0);
    this.trolley.add(this.pivot);
    this.cable = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 1, 5), mats.std({ color: DARK, roughness: 0.6, metalness: 0.5 }));
    this.cable.name = 'construction-site-cable';
    this.pivot.add(this.cable);
    this.loadMesh = new THREE.Mesh(mergeGeometries([
      new THREE.BoxGeometry(4.6, 0.5, 0.5),
      new THREE.BoxGeometry(4.8, 0.14, 0.75).translate(0, 0.34, 0),
      new THREE.BoxGeometry(0.2, 0.6, 0.55).translate(-1.5, 0, 0),
      new THREE.BoxGeometry(0.2, 0.6, 0.55).translate(1.5, 0, 0),
    ].map((g) => g.toNonIndexed())), this.beaconMat);
    this.loadMesh.name = 'construction-site-load'; this.loadMesh.castShadow = true;
    this.pivot.add(this.loadMesh);
    this.layoutSwing(0);
  }

  /** Position the trolley / cable / load from the swing phase (0 = park, pi/2 = gate). */
  private layoutSwing(theta: number) {
    const s = 0.5 + 0.5 * Math.sin(theta);
    const z = PARK_Z + (GATE_Z - PARK_Z) * s;
    const xOff = 2.2 * Math.cos(theta);
    const cableLen = 9 + 2 * Math.sin(theta);
    this.loadZ = z;
    this.trolley.position.z = z;
    this.cable.scale.y = cableLen; this.cable.position.y = -cableLen / 2;
    this.loadMesh.position.y = -cableLen;
    this.pivot.rotation.z = Math.asin(Math.max(-0.4, Math.min(0.4, xOff / cableLen)));
    this.atGate = Math.abs(z - GATE_Z) <= GATE_WIN;
  }

  private startShift() {
    if (this.shifting) return;
    if (!this.onShift()) { this.toast('SITE CLOSED', 'The swing shift runs 07:00 to 19:00'); return; }
    this.shifting = true; this.shiftLeft = SHIFT_TIME; this.passes = 0;
    this.passedThisSwing = false; this.nearGateSeen = false;
    this.toast('SWING GATE SHIFT', `Pass ${GOAL} loads at the gate - ${PAY.petty} dollars each, ${PAY.job} for ${GOAL}`);
  }

  private endShift(banked: boolean) {
    if (!this.shifting) return;
    this.shifting = false; this.setHud('');
    if (!banked) this.toast('SHIFT OVER', `${this.passes} of ${GOAL} loads passed`);
  }

  private passLoad() {
    if (!this.shifting || !this.atGate || this.passedThisSwing) return;
    this.passedThisSwing = true; this.passes++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'swing gate pass' });
    if (this.passes >= GOAL) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'swing gate shift' });
      this.shifting = false; this.setHud('');
      this.toast('SHIFT BANKED!', `${GOAL} loads passed - +${PAY.petty} each and +${PAY.job} dollars`);
    } else {
      this.toast('LOAD PASSED!', `${this.passes} of ${GOAL} - +${PAY.petty} dollars`);
    }
  }

  private buyCoffee() {
    if (!charge(this.game, PAY.petty, 'canteen coffee')) { this.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.toast('CANTEEN', `Coffee - ${PAY.petty} dollars, back to the gate`);
  }

  private toast(big: string, small: string) {
    try { this.game.hud.toast(big, small); } catch { this.game.bus.emit('toast', { big, small }); }
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const p = this.game.player.position;
    const dist = Math.hypot(p.x - CX, p.z - CZ);
    this.root.visible = dist <= 300;
    if (dist > 300) { if (this.shifting) this.endShift(false); this.setHud(''); return; }
    // The load swings on its own cycle, shift or not: it is the metronome.
    this.swingT += Math.min(dt, 0.05);
    const theta = this.swingT * (Math.PI * 2 / PERIOD);
    this.layoutSwing(theta);
    this.beaconMat.emissiveIntensity = 0.9 + 0.6 * Math.sin(this.game.time * 3) + (this.atGate ? 0.9 : 0);
    const rc = this.atGate ? 0x3cdc5a : 0xffd23f;
    if (rc !== this.ringColor) { this.ringColor = rc; this.ring.setColor(rc); }
    // A swing that leaves the gate with you standing there and no pass costs 10 s.
    if (this.wasAtGate && !this.atGate && this.shifting && !this.passedThisSwing && this.nearGateSeen) {
      this.shiftLeft -= 10;
      this.game.shake = Math.max(this.game.shake, 0.02);
      this.toast('SWING MISSED', '10 seconds lost - hold while the load is at the gate');
    }
    if (this.atGate) this.wasAtGate = true;
    if (!this.atGate) { this.wasAtGate = false; this.passedThisSwing = false; this.nearGateSeen = false; }
    if (dist < 150) this.game.frameBlips.push(this.blip);
    const interact = (this.game as any).interact;
    if (!interact || this.game.dead) { if (this.shifting) this.setHud(`SWING GATE ${this.passes}/${GOAL} - ${Math.ceil(Math.max(0, this.shiftLeft))}s`); return; }
    if (this.shifting) {
      this.shiftLeft -= dt;
      if (this.shiftLeft <= 0) { this.endShift(false); return; }
      const nearGate = Math.hypot(p.x - GATE.x, p.z - GATE.z) < 4;
      if (this.atGate && nearGate) this.nearGateSeen = true;
      if (this.atGate && nearGate && !this.game.player.vehicle) {
        interact.offer({
          id: 'swing-gate-pass', x: GATE.x, y: 1, z: GATE.z, r: 4, priority: 6, hold: 1,
          label: `Pass the load - ${PAY.petty} dollars`, act: () => this.passLoad(),
        });
      }
      const state = this.atGate ? (nearGate ? 'LOAD AT THE GATE - HOLD to pass!' : 'LOAD AT THE GATE - get to the ring!') : 'load swinging...';
      this.setHud(`SWING GATE ${this.passes}/${GOAL} - ${Math.ceil(this.shiftLeft)}s - ${state}`);
      return;
    }
    this.setHud('');
    if (!this.game.player.vehicle && Math.hypot(p.x - GATE.x, p.z - GATE.z) < 4) {
      interact.offer({ id: 'swing-gate', x: GATE.x, y: 1, z: GATE.z, r: 4, priority: 2,
        label: 'Swing Gate - the hut starts the shift', act: () => this.toast('SWING GATE', 'Start a shift at the hut, then hold at the ring when the load swings in') });
    }
    if (!this.game.player.vehicle && Math.hypot(p.x - HUT.x, p.z - (HUT.z - 2.6)) < 3.5) {
      interact.offer({ id: 'swing-gate-shift', x: HUT.x, y: 1, z: HUT.z - 2.6, r: 4, priority: 5,
        label: `Swing Gate shift - ${PAY.petty} dollars a pass, ${PAY.job} for ${GOAL}`,
        act: () => this.startShift() });
    }
    if (!this.game.player.vehicle && Math.hypot(p.x - (HUT.x - 6.2), p.z - (HUT.z - 1)) < 3) {
      interact.offer({ id: 'swing-canteen', x: HUT.x - 6.2, y: 1, z: HUT.z - 1, r: 3.5, priority: 4, hold: 1,
        label: `Canteen coffee - ${PAY.petty} dollars`, act: () => this.buyCoffee() });
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.shifting = false; this.setHud('');
    this.hud?.remove();
    try { this.ring?.remove(); } catch { /* already gone */ }
    for (const v of [this.mixer, this.parked]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* gone */ } }
    }
    this.mixer = null; this.parked = null;
    for (const c of this.cols) { try { (this.game.world as any).removeCollider?.(c, false); } catch { /* gone */ } }
    this.cols.length = 0;
    this.beaconMat?.dispose();
    // Shared vertex-colour / steel materials stay; dispose only geometry built here.
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      if (this.propGroups.some((g) => { let n: THREE.Object3D | null = m; while (n) { if (n === g) return true; n = n.parent; } return false; })) return;
      m.geometry.dispose();
    });
    this.game.gfx.scene.remove(this.root);
    delete (this.game as any).constructionSite;
  }
}
