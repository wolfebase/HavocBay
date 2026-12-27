/**
 * S1436 Print Shop Heist - ink, plates and a jammed press.
 * The fun is TIMING the machine: each press burst pays PAY.petty and fills the
 * ink meter. Over 80% ink the next 1 Hz check jams the press (10 s locked,
 * +50 heat, pressmen rush in), so run bursts, feed paper to reset the meter,
 * and slip out between bursts. 6 bursts in 4 minutes pays PAY.heist.
 * Night only (21:00-02:00), on foot, in the brick print workshop yard
 * at (220, -540), north of the ring road, clear of every road.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import { Getaway } from './Getaway';

const CX = 220, CZ = -540; // brick print workshop on open ground north of street z = -492
const PRESS_X = CX, PRESS_Z = CZ;
const PAPER_X = CX, PAPER_Z = CZ + 4.5; // paper stack, inside, south of the press
const NEAR = 260;
const DURATION = 240;
const BURSTS = 6;
const INK_PER_BURST = 24;
const INK_JAM = 80;
const JAM_S = 10;
const HOLD_RUN = 1.5;
const HOLD_PAPER = 1.2;
const OPEN_H = 21, CLOSE_H = 2;
const COOLDOWN = 20;

const PATROL: readonly (readonly [number, number])[] = [
  [CX - 4, CZ - 3.5], [CX + 4, CZ - 3.5], [CX + 4, CZ + 3.5], [CX - 4, CZ + 3.5],
];

export class PrintShopHeist implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private getaway: Getaway;

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private paperRing: InstHandle;
  private beam: InstHandle;
  private platen: THREE.Mesh;
  private lampMat: THREE.MeshStandardMaterial;
  private gaugeMat: THREE.MeshBasicMaterial;
  private gauge!: THREE.Mesh;
  private geos: THREE.BufferGeometry[] = [];
  private peds: CharacterModel[] = [];
  private pedWp: number[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: PRESS_X, z: PRESS_Z, color: '#ffcc33', size: 10 };
  private state: 'idle' | 'active' = 'idle';
  private bursts = 0;
  private ink = 0;
  private jamT = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private acc1 = 0; // 1 Hz ink check accumulator
  private animT = 0; // platen burst animation
  private lastGaugeInk = -1;
  private lastLamp = '';
  private disposed = false;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[300, -399, 'the corner kiosk'], [300, -503, 'the blue back door'], [369, -421, 'the parcel shelf']], 120, 'printing plates');
    (game as any).printShopHeist = this;
    this.group.name = 'print-shop-heist';
    this.dynGroup.name = 'print-shop-heist-dyn';
    this.dynGroup.visible = false;
    this.lampMat = mats.unique({ color: 0x222222, emissive: 0x33ff66, emissiveIntensity: 1.4, roughness: 0.4 });
    this.gaugeMat = mats.uniqueBasic({ color: 0x33ff66 });
    this.platen = this.buildPress();
    props.add(this.group, 'neon', { x: CX - 4.4, y: 3.05, z: CZ + 5.65, text: 'PRINT SHOP', color: 0xffcc33 });
    props.add(this.group, 'crates', { x: CX + 8, z: CZ + 7, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: CX - 8.2, z: CZ + 6.5, rotY: 0.2 });
    props.add(this.group, 'lamp', { x: CX + 8.4, z: CZ + 3.5 });
    this.buildGauge();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: PRESS_X, y: 0.06, z: PRESS_Z, scale: 3.5, color: 0xffcc33, owner: this.group });
    this.paperRing = inst.add('ring', { x: PAPER_X, y: 0.06, z: PAPER_Z, scale: 2, color: 0x33ccff, owner: this.dynGroup, visible: false });
    this.beam = inst.add('beam', { x: PRESS_X, y: 0, z: PRESS_Z, sx: 1.2, sy: 14, sz: 1.2, color: 0xffcc33, owner: this.dynGroup, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active') this.finish(false, 'Run over'); });
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible,
      state: this.state,
      bursts: this.bursts,
      ink: Math.round(this.ink),
      jammed: this.jamT > 0,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(),
      wantedSeen: typeof (this.game as any).wanted?.addHeat === 'function',
      pedestriansSeen: Array.isArray((this.game as any).pedestrians?.peds),
      pressmen: this.peds.length,
    };
  }

  // On-air / harness entry point: no args, no hour gate (the offer gates hours).
  start(): void {
    if (this.state === 'active' || this.cooldown > 0 || this.disposed) return;
    if (this.game.dead) return;
    this.state = 'active';
    this.bursts = 0;
    this.ink = 0;
    this.jamT = 0;
    this.timeLeft = DURATION;
    this.acc1 = 0;
    this.dynGroup.visible = true;
    this.paperRing.setVisible(true);
    this.beam.setVisible(true);
    this.spawnPressmen();
    try { this.game.wanted?.addHeat?.(20); } catch { /* wanted optional */ }
    this.game.bus.emit('crime', { kind: 'print-shop-heist', heat: 20, position: this.game.player.position.clone() });
    this.game.bus.emit('mission', { kind: 'start', id: 'print-shop-heist', text: 'Run 6 press bursts - feed paper before ink passes 80%, then get away' });
    this.game.hud.toast('PRINT SHOP HEIST', `6 bursts in 4 minutes - feed paper before the ink jams`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  stop(): void {
    if (this.state !== 'active') return;
    this.getaway.stop();
    this.endRun(false);
    this.cooldown = 15;
    this.setHud('');
  }

  private hoursOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H || h < CLOSE_H;
  }

  private tryStart(): void {
    if (!this.hoursOpen()) {
      this.game.hud.toast('PRINT SHOP SHUT', `Heists run ${OPEN_H}:00-${CLOSE_H}:00`);
      return;
    }
    this.start();
  }

  private buildPress(): THREE.Mesh {
    // Brick workshop shell (merged), dark-metal press (merged), paper stacks.
    const parts: THREE.BufferGeometry[] = [];
    const metal: THREE.BufferGeometry[] = [];
    const paper: THREE.BufferGeometry[] = [];
    const box = (list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (yaw) g.rotateY(yaw);
      g.translate(x, y, z);
      list.push(g);
    };
    const cyl = (list: THREE.BufferGeometry[], r: number, h: number, x: number, y: number, z: number, rx = 0) => {
      const g = new THREE.CylinderGeometry(r, r, h, 14).toNonIndexed();
      if (rx) g.rotateX(rx);
      g.translate(x, y, z);
      list.push(g);
    };
    const addMesh = (list: THREE.BufferGeometry[], mat: THREE.Material) => {
      const merged = mergeGeometries(list, false);
      list.forEach((g) => g.dispose());
      if (!merged) return;
      this.geos.push(merged);
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    // Brick shell: slab, back/side walls, front wall with a door gap, roof.
    box(parts, 13, 0.25, 11, CX, 0.12, CZ); // yard slab
    box(parts, 13, 3.8, 0.4, CX, 1.9, CZ - 5); // back wall
    box(parts, 0.4, 3.8, 11, CX - 6.5, 1.9, CZ); // west wall
    box(parts, 0.4, 3.8, 11, CX + 6.5, 1.9, CZ); // east wall
    box(parts, 1.3, 3.8, 0.4, CX - 5.85, 1.9, CZ + 5); // front wall, west of door
    box(parts, 10.1, 3.8, 0.4, CX + 1.45, 1.9, CZ + 5); // front wall, east of door
    box(parts, 1.6, 1.2, 0.4, CX - 4.4, 3.2, CZ + 5); // lintel above door
    box(parts, 13.6, 0.35, 11.6, CX, 4.0, CZ); // roof slab with eaves
    box(parts, 13.6, 0.35, 0.5, CX, 3.65, CZ + 5.6); // front eave trim
    box(parts, 0.5, 0.35, 11.6, CX - 6.7, 3.65, CZ); // west eave trim
    box(parts, 0.5, 0.35, 11.6, CX + 6.7, 3.65, CZ); // east eave trim
    box(parts, 2.2, 0.15, 1.4, CX - 4.4, 0.3, CZ + 5.9); // door step
    addMesh(parts, mats.look('brick'));
    // Dark press frame, rollers, ink drums and the sign board.
    box(metal, 4.6, 0.8, 3.2, PRESS_X, 0.65, PRESS_Z);
    box(metal, 0.45, 3, 0.45, PRESS_X - 2, 2.3, PRESS_Z - 1.3);
    box(metal, 0.45, 3, 0.45, PRESS_X + 2, 2.3, PRESS_Z - 1.3);
    box(metal, 4.6, 0.5, 0.5, PRESS_X, 3.9, PRESS_Z - 1.3);
    cyl(metal, 0.55, 4, PRESS_X, 3.1, PRESS_Z - 1.3, Math.PI / 2);
    cyl(metal, 0.4, 4, PRESS_X, 2.3, PRESS_Z - 1.3, Math.PI / 2);
    cyl(metal, 0.5, 1.1, PRESS_X - 3.4, 0.8, PRESS_Z + 1.6);
    cyl(metal, 0.5, 1.1, PRESS_X + 3.4, 0.8, PRESS_Z + 1.6);
    box(metal, 5.4, 0.9, 0.15, CX + 1.8, 2.9, CZ + 5.22); // sign board on front wall
    box(metal, 5.7, 0.12, 0.2, CX + 1.8, 3.42, CZ + 5.22); // sign board top trim
    addMesh(metal, mats.std({ color: 0x37424a, roughness: 0.45, metalness: 0.7 }));
    // Paper stacks at the feed point.
    box(paper, 1.4, 0.5, 1.1, PAPER_X, 0.5, PAPER_Z);
    box(paper, 1.4, 0.5, 1.1, PAPER_X, 1.0, PAPER_Z);
    box(paper, 1.4, 0.5, 1.1, PAPER_X, 1.5, PAPER_Z);
    addMesh(paper, mats.std({ color: 0xe8e2d4, roughness: 0.9 }));
    // Ajar wooden door in the gap.
    const doorGeo = new THREE.BoxGeometry(1.5, 2.6, 0.12);
    this.geos.push(doorGeo);
    const door = new THREE.Mesh(doorGeo, mats.look('darkwood'));
    door.position.set(CX - 4.4, 1.3, CZ + 5.15);
    door.rotation.y = 0.35;
    door.castShadow = false;
    door.userData.noBatch = true;
    this.group.add(door);
    // Moving platen: its own mesh, animated in update only while a burst runs.
    const geo = new THREE.BoxGeometry(3.6, 0.35, 2.2);
    this.geos.push(geo);
    const platen = new THREE.Mesh(geo, mats.std({ color: 0x2e6f8e, roughness: 0.4, metalness: 0.6 }));
    platen.position.set(PRESS_X, 1.35, PRESS_Z - 1.3);
    platen.castShadow = false;
    platen.userData.noBatch = true;
    this.group.add(platen);
    // Ink lamp above the press (unique material, colour follows the meter).
    const lampGeo = new THREE.SphereGeometry(0.28, 12, 10);
    this.geos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(PRESS_X, 4.6, PRESS_Z - 1.3);
    lamp.castShadow = false;
    this.group.add(lamp);
    return platen;
  }

  private buildGauge(): void {
    // Ink meter: a thin bar on the press front, scaled by ink level.
    const geo = new THREE.BoxGeometry(1, 0.18, 0.12);
    this.geos.push(geo);
    this.gauge = new THREE.Mesh(geo, this.gaugeMat);
    this.gauge.position.set(PRESS_X - 1.8, 1.1, PRESS_Z + 1.65);
    this.gauge.castShadow = false;
    this.gauge.userData.noBatch = true;
    this.group.add(this.gauge);
  }

  private refreshGauge(): void {
    const ink = Math.round(Math.min(100, this.ink));
    if (ink === this.lastGaugeInk) return;
    this.lastGaugeInk = ink;
    const frac = Math.max(0.02, ink / 100);
    this.gauge.scale.x = 3.6 * frac;
    this.gauge.position.x = PRESS_X - 1.8 + (3.6 * frac) / 2;
    const key = ink > INK_JAM ? 'red' : ink > 60 ? 'amber' : 'green';
    if (key !== this.lastLamp) {
      this.lastLamp = key;
      const c = key === 'red' ? 0xff3322 : key === 'amber' ? 0xffaa22 : 0x33ff66;
      this.gaugeMat.color.setHex(c);
      this.lampMat.emissive.setHex(c);
    }
  }

  private spawnPressmen(): void {
    if (this.peds.length) return;
    for (let i = 0; i < 3; i++) {
      try {
        const m = new CharacterModel(i === 1 ? MODELS.woman : MODELS.man);
        m.applyLook(randomLook('worker', i === 1, () => 0.23 + i * 0.17));
        const [x, z] = PATROL[i % PATROL.length];
        m.object.position.set(x, 0, z);
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.dynGroup.add(m.object);
        this.peds.push(m);
        this.pedWp.push((i + 1) % PATROL.length);
      } catch { /* pressman unavailable: heist still runs */ }
    }
  }

  private clearPeds(): void {
    for (const m of this.peds) this.dynGroup.remove(m.object);
    this.peds.length = 0;
    this.pedWp.length = 0;
  }

  private runBurst(): void {
    if (this.state !== 'active' || this.jamT > 0) return;
    this.bursts++;
    this.ink = Math.min(120, this.ink + INK_PER_BURST);
    this.animT = 1.1;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'print shop burst' });
    this.game.hud.toast(`BURST ${this.bursts}/${BURSTS}`, `+${PAY.petty} dollars - ink ${Math.round(this.ink)}%${this.ink > INK_JAM ? ' - OVER 80%: FEED PAPER NOW' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.bursts >= BURSTS && !this.getaway.on) {
      this.ring.setVisible(false);
      this.paperRing.setVisible(false);
      this.beam.setVisible(false);
      this.setHud('');
      this.getaway.start(() => this.finish(true), () => this.finish(false));
    }
  }

  private feedPaper(): void {
    if (this.state !== 'active') return;
    this.ink = 0;
    this.game.hud.toast('PAPER FED', 'Ink meter reset - run the press again');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45 }); } catch { /* optional */ }
  }

  private jam(): void {
    this.jamT = JAM_S;
    this.ink = 40; // cleared ink, but the press is locked for the full 10 s
    try { this.game.wanted?.addHeat?.(50); } catch { /* wanted optional */ }
    this.game.bus.emit('crime', { kind: 'print-shop-jam', heat: 50, position: this.game.player.position.clone() });
    try {
      const scare = (this.game as any).pedestrians?.scare;
      if (typeof scare === 'function') scare(new THREE.Vector3(PRESS_X, 0, PRESS_Z), 25);
    } catch { /* pedestrians optional */ }
    this.game.hud.toast('PRESS JAMMED!', `+50 heat - press locked ${JAM_S}s, pressmen inbound`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.55 }); } catch { /* optional */ }
  }

  private finish(ok: boolean, why = ''): void {
    if (this.state !== 'active') return;
    this.getaway.stop();
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'print shop heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'print-shop-heist' });
      this.game.hud.toast('HEIST CASH BANKED', `All ${BURSTS} bursts - +${PAY.heist} dollars`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'print-shop-heist' });
      this.game.hud.toast('PRINT HEIST FAILED', why || 'Out of time');
    }
    this.endRun(false);
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private endRun(_silent: boolean): void {
    this.state = 'idle';
    this.jamT = 0;
    this.ink = 0;
    this.dynGroup.visible = false;
    this.paperRing.setVisible(false);
    this.beam.setVisible(false);
    this.clearPeds();
    this.refreshGauge();
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private updatePressmen(dt: number): void {
    const rushing = this.jamT > 0;
    for (let i = 0; i < this.peds.length; i++) {
      const m = this.peds[i];
      const o = m.object;
      let tx: number, tz: number, speed: number;
      if (rushing) { tx = PRESS_X - 1.5 + i * 1.5; tz = PRESS_Z + 2.2; speed = 4.2; }
      else {
        const [wx, wz] = PATROL[this.pedWp[i] % PATROL.length];
        tx = wx; tz = wz; speed = 1.6;
      }
      const dx = tx - o.position.x, dz = tz - o.position.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.8) {
        if (!rushing) this.pedWp[i] = (this.pedWp[i] + 1) % PATROL.length;
        try { m.play('idle', 0); } catch { /* clip loading */ }
      } else {
        o.position.x += (dx / dist) * speed * dt;
        o.position.z += (dz / dist) * speed * dt;
        o.rotation.y = Math.atan2(dx, dz);
        try { m.locomote(speed); } catch { /* clip loading */ }
      }
      try { m.update(dt); } catch { /* not ready yet */ }
    }
  }

  update(dt: number): void {
    if (this.getaway.tick(dt)) return;
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    if (this.cooldown > 0) this.cooldown -= d;
    const p = this.game.player?.position;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar;
    if (this.animT > 0) {
      this.animT -= d;
      this.platen.position.z = PRESS_Z - 1.3 + Math.sin(Math.max(0, this.animT) * 9) * 0.5;
      if (this.animT <= 0) this.platen.position.z = PRESS_Z - 1.3;
    }
    if (this.state === 'active') {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the night shift caught up'); return; }
      if (this.jamT > 0) this.jamT -= d;
      // 1 Hz ink check: catches bursts that pushed the meter over 80%.
      this.acc1 += d;
      if (this.acc1 >= 1) {
        this.acc1 = 0;
        if (this.ink > INK_JAM && this.jamT <= 0) this.jam();
      }
      this.refreshGauge();
      this.beam.setColor(this.jamT > 0 ? 0xff3322 : this.ink > INK_JAM ? 0xffaa22 : 0xffcc33);
      this.setHud(`PRESS ${this.bursts}/${BURSTS} - INK ${Math.round(this.ink)}%${this.jamT > 0 ? ` - JAMMED ${Math.ceil(this.jamT)}s` : this.ink > INK_JAM ? ' - FEED PAPER NOW' : ''} - ${Math.ceil(this.timeLeft)}s left`);
      this.game.frameBlips.push(this.blip);
      if (camFar || !p || this.game.dead) { this.setHud(this.game.dead ? '' : this.lastHud); return; }
      if (!camFar && cam && Math.hypot(cam.x - PRESS_X, cam.z - PRESS_Z) < 140) this.updatePressmen(d);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle) {
        const inPress = Math.hypot(p.x - PRESS_X, p.z - PRESS_Z) < 4.5;
        const inPaper = Math.hypot(p.x - PAPER_X, p.z - PAPER_Z) < 4;
        if (inPress && this.jamT <= 0) {
          inter.offer({
            id: 'print-shop-run', x: PRESS_X, y: 1, z: PRESS_Z, r: 4.5, priority: 7, hold: HOLD_RUN,
            label: `Hold to run press - burst ${this.bursts + 1}/${BURSTS}, +${PAY.petty} dollars, ink ${Math.round(this.ink)}%`,
            act: () => this.runBurst(),
          });
        } else if (inPress) {
          inter.offer({
            id: 'print-shop-jammed', x: PRESS_X, y: 1, z: PRESS_Z, r: 4.5, priority: 7,
            label: `Press jammed - ${Math.ceil(this.jamT)}s`,
            act: () => this.game.hud.toast('PRESS JAMMED', `Wait ${Math.ceil(this.jamT)}s, or feed paper at the stack`),
          });
        }
        if (inPaper) {
          inter.offer({
            id: 'print-shop-paper', x: PAPER_X, y: 1, z: PAPER_Z, r: 4, priority: 6, hold: HOLD_PAPER,
            label: `Hold to feed paper - reset ink (${Math.round(this.ink)}%)`,
            act: () => this.feedPaper(),
          });
        }
      }
      return;
    }
    this.refreshGauge();
    if (camFar || !p) { this.setHud(''); return; }
    if (this.game.dead || this.game.player.vehicle) return;
    const near = Math.hypot(p.x - PRESS_X, p.z - PRESS_Z) < 6;
    if (!near) { this.setHud(''); return; }
    if (this.cooldown > 0) {
      this.setHud(`PRINT SHOP - press restocking (${Math.ceil(this.cooldown)}s)`);
      return;
    }
    if (!this.hoursOpen()) {
      this.setHud(`PRINT HEISTS ${OPEN_H}:00-${CLOSE_H}:00 - the night press is dark`);
      const inter = (this.game as any).interact;
      if (inter) inter.offer({
        id: 'print-shop-closed', x: PRESS_X, y: 1, z: PRESS_Z, r: 6, priority: 3,
        label: `Print heists ${OPEN_H}:00-${CLOSE_H}:00`,
        act: () => this.game.hud.toast('PRINT SHOP SHUT', `Heists run ${OPEN_H}:00-${CLOSE_H}:00`),
      });
      return;
    }
    this.setHud(`PRINT SHOP HEIST - 6 bursts, feed paper before 80% ink, bank ${PAY.heist} dollars`);
    const inter = (this.game as any).interact;
    if (inter) inter.offer({
      id: 'print-shop-start', x: PRESS_X, y: 1, z: PRESS_Z, r: 6, priority: 5, hold: 1,
      label: `Start print shop heist - 6 bursts, bank ${PAY.heist} dollars, then get away`,
      act: () => this.tryStart(),
    });
  }

  dispose(): void {
    this.getaway.dispose();
    this.disposed = true;
    this.endRun(true);
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    this.lampMat.dispose();
    this.gaugeMat.dispose();
    this.ring.remove();
    this.paperRing.remove();
    this.beam.remove();
    this.hud?.remove();
    delete (this.game as any).printShopHeist;
  }
}
