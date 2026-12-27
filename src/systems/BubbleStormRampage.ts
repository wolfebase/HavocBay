/**
 * S1215 - Bubble Storm Rampage: pop your way out of a wanted level.
 * At the bubble-machine arch (152, -304), on the pavement of street x = 164,
 * hours 16:00-22:00, a vehicleOk
 * interact offer starts a 4-minute storm: drive through 10 blipped bubble
 * gates in a round of the block, popping the 60-bubble field with the car. A gate popped
 * clean under 8 s pays PAY.petty double. Inside a bubble the wanted level
 * drains and patrol units lose sight (game.wanted.units[].sees = false);
 * a bubble that bursts on a patrol car costs 10 s and +50 heat.
 * Finish pays PAY.big. BubbleTrouble exposes no reusable bubble-field API
 * (its spots are private to its own round), so this uses a local
 * inst.batch('sphere', 60) field. One arch kit, one gate hoop, one blip,
 * 1 Hz pop / patrol scan.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

const CX = 152, CZ = -304;
const STORM_T = 240, GATES = 20, BUBBLES = 60, GATE_R = 7.5, CLEAN_T = 8;
const OPEN_H = 16, CLOSE_H = 22, NEAR = 320, SCAN_T = 1;
const COLOURS = [0x7fe8ff, 0xff9de2, 0xffe066, 0x9dff8a, 0xc39bff, 0xff9a7a];
const GATE_AT: readonly (readonly [number, number])[] = [[164, -285], [164, -262], [185, -246], [205, -246], [225, -246], [246, -265], [246, -287], [246, -309], [225, -328], [185, -328]];

interface Bubble { x: number; y: number; z: number; r: number; phase: number; popped: boolean; }
interface WantedLike { level: number; heat: number; addHeat(h: number): void; units?: { car?: { position?: THREE.Vector3; destroyed?: boolean }; driver?: unknown; sees?: boolean }[]; }

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class BubbleStormRampage implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // arch only: visible while a storm runs
  private bubbles!: InstBatch;
  private ring!: InstHandle;
  private gateHoop!: InstHandle;
  private beam!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#7fe8ff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private active = false;
  private idx = 0;
  private left = 0;
  private gateT = 0;
  private scanAcc = 0;
  private pops = 0;
  private bursts = 0;
  private storms = 0;
  private bestPops = 0;
  private bubblesField: Bubble[] = [];
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();
  private _v = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).bubbleStormRampage = this;
    this.group.name = 'bubble-storm-rampage';
    game.gfx.scene.add(this.group);
    this.runGroup.name = 'bubble-storm-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.buildArch();
    props.add(this.group, 'sign', { x: CX, z: CZ + 3, rotY: Math.PI / 2, text: 'BUBBLE\nSTORM', color: 0x4a7a8a });
    this.bubbles = inst.batch('sphere', BUBBLES, { owner: this.group });
    this.ring = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 3, color: 0x7fe8ff, owner: this.group });
    this.gateHoop = inst.add('hoopThick', { x: CX, y: 2.2, z: CZ, scale: 4, color: 0x7fe8ff, owner: this.group });
    this.gateHoop.setVisible(false);
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, scale: 1, color: 0x7fe8ff, owner: this.group });
    this.beam.setVisible(false);
    this.resetField();
    try { const s = JSON.parse(localStorage.getItem('havocbay-bubble-storm') ?? '{}'); this.bestPops = Number(s.bestPops) || 0; } catch { /* first run */ }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfefff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down mid-storm'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'bubble-storm', name: 'BUBBLE STORM', glyph: 'O', bg: '#1a6a8a',
        rows: () => [
          { t: 'Bubble Storm Rampage', s: this.active ? `Gate ${this.idx + 1}/${GATES} - ${Math.ceil(this.left)}s left, ${this.pops} popped` : this.open() ? `20 gates in 4 minutes, finish ${PAY.big} dollars` : `Closed - ${OPEN_H}:00-${CLOSE_H}:00`, c: '#7fe8ff' },
          { t: 'Start the storm', s: this.active ? 'Storm live' : `Drive the gates, finish pays ${PAY.big} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private wanted(): WantedLike | undefined { return (this.game as any).wanted as WantedLike | undefined; }
  private gatePos(i: number): { x: number; z: number } { const g = GATE_AT[i % GATE_AT.length]; return { x: g[0], z: g[1] }; }

  private buildArch() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) => { parts.push(paint(new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z), hex)); };
    const cyl = (x: number, y: number, z: number, rT: number, rB: number, h: number, hex: number, seg = 12) => { parts.push(paint(new THREE.CylinderGeometry(rT, rB, h, seg).translate(x, y, z), hex)); };
    box(CX - 1.2, 2.6, CZ, 0.8, 5.2, 1, 0x2a7a9a); box(CX + 1.2, 2.6, CZ, 0.8, 5.2, 1, 0x2a7a9a);
    box(CX, 5.5, CZ, 3.4, 0.8, 1.2, 0x1a3a4a); box(CX, 6.1, CZ, 3.6, 0.3, 1.5, 0xc9a227);
    box(CX, 4.9, CZ, 2.6, 0.9, 0.15, 0x7fe8ff);
    cyl(CX, 1.2, CZ + 1.4, 0.7, 0.9, 2.4, 0x9aa2aa, 14); cyl(CX, 2.55, CZ + 1.4, 0.9, 0.9, 0.3, 0xc9a227, 14);
    cyl(CX - 0.9, 0.8, CZ + 1.4, 0.32, 0.38, 1.2, 0x7fe8ff, 10); cyl(CX + 0.9, 0.8, CZ + 1.4, 0.32, 0.38, 1.2, 0xff9de2, 10);
    box(CX - 0.9, 1.7, CZ + 1.4, 0.9, 0.25, 0.9, 0xbfefff); box(CX + 0.9, 1.7, CZ + 1.4, 0.9, 0.25, 0.9, 0xffc9ec);
    for (let i = 0; i < 3; i++) cyl(CX - 1.2 + i * 1.2, 0.45, CZ - 1.6, 0.22, 0.26, 0.9, 0x6b4a2e, 8);
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.08 }));
    mesh.name = 'bubble-storm-arch'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.userData.noBatch = false;
    this.runGroup.add(mesh);
  }

  private resetField() {
    this.bubblesField = [];
    for (let i = 0; i < BUBBLES; i++) {
      this.bubblesField.push({ x: 164 + ((i * 7) % 11) - 5, y: 1.4 + ((i * 7) % 10) * 0.28, z: CZ + ((i * 29) % 82) - 41, r: 1.3 + ((i * 3) % 4) * 0.35, phase: i * 1.17, popped: false });
    }
  }

  private start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.open()) { this.game.hud.toast('BUBBLE STORM', `Closed - ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!this.game.player.vehicle) { this.game.hud.toast('BUBBLE STORM', 'Get in a car first - the storm is a drive-through'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 9) { this.game.hud.toast('BUBBLE STORM', 'Go to the bubble-machine arch first'); return; }
    this.active = true; this.idx = 0; this.left = STORM_T; this.gateT = 0; this.scanAcc = 0; this.pops = 0; this.bursts = 0;
    this.resetField();
    this.game.bus.emit('mission', { kind: 'start', id: 'bubble-storm-rampage', text: 'Drive 20 bubble gates, twice round the block, in 4 minutes' });
    this.game.hud.toast('BUBBLE STORM!', `20 gates in 4 minutes - inside a bubble, heat drains. Finish pays ${PAY.big} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
  }

  private popBubble(b: Bubble, byCar: boolean) {
    b.popped = true; this.pops++;
    if (byCar) this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.45);
  }

  private advanceGate() {
    const clean = this.gateT < CLEAN_T;
    const pay = clean ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'bubble gate popped' });
    this.game.hud.toast(clean ? `GATE ${this.idx + 1}/${GATES} - CLEAN POP!` : `GATE ${this.idx + 1}/${GATES} POPPED`, `+${pay} dollars${clean ? ' (under 8s, double)' : ''}`);
    this.sound(clean ? '/assets/audio/kenney-interface-sounds/confirmation_001.ogg' : '/assets/audio/kenney-interface-sounds/select_001.ogg', 0.55);
    this.idx++;
    if (this.idx >= GATES) { this.finish(); return; }
    this.gateT = 0;
  }

  private finish() {
    this.active = false; this.storms++;
    if (this.pops > this.bestPops) { this.bestPops = this.pops; try { localStorage.setItem('havocbay-bubble-storm', JSON.stringify({ bestPops: this.bestPops })); } catch { /* private mode */ } }
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'bubble storm rampage complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'bubble-storm-rampage', text: `All 20 gates - +${PAY.big} dollars, ${this.pops} bubbles popped` });
    this.game.hud.toast('STORM POPPED!', `All 20 gates - +${PAY.big} dollars - ${this.pops} bubbles popped`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.65);
    this.setHud(''); this.gateHoop.setVisible(false); this.beam.setVisible(false); this.runGroup.visible = false; this.hideBubbles();
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (!ok) { this.game.bus.emit('mission', { kind: 'fail', id: 'bubble-storm-rampage', text: why }); this.game.hud.toast('STORM LOST', why); }
    this.setHud(''); this.gateHoop.setVisible(false); this.beam.setVisible(false); this.runGroup.visible = false; this.hideBubbles();
  }

  private sound(path: string, volume: number) { try { (this.game as any).audio?.play(path, { volume }); } catch { /* optional */ } }

  private hideBubbles() {
    for (let i = 0; i < BUBBLES; i++) { this._m.makeScale(0.001, 0.001, 0.001); this.bubbles.setMatrixAt(i, this._m); }
    this.bubbles.count = BUBBLES; this.bubbles.visible = true;
  }

  private syncBubbles() {
    const t = this.game.time;
    for (let i = 0; i < BUBBLES; i++) {
      const b = this.bubblesField[i]; if (!b) continue;
      if (b.popped) { this._m.makeScale(0.001, 0.001, 0.001); this.bubbles.setMatrixAt(i, this._m); continue; }
      const y = b.y + Math.sin(t * 1.5 + b.phase) * 0.3;
      const s = b.r * (1 + Math.sin(t * 3 + b.phase) * 0.06);
      this._m.makeTranslation(b.x, y, b.z).scale(this._v.set(s, s, s));
      this.bubbles.setMatrixAt(i, this._m);
      this._c.setHex(COLOURS[i % COLOURS.length]);
      this.bubbles.setColorAt(i, this._c);
    }
    this.bubbles.count = BUBBLES; this.bubbles.visible = true;
  }

  /** 1 Hz: car pops bubbles, patrol-car bursts cost time + heat, being inside a bubble drains heat and blinds units. */
  private scan() {
    if (!this.active) return;
    const p = this.game.player.position;
    const veh = this.game.player.vehicle;
    const w = this.wanted();
    let inside = false;
    for (const b of this.bubblesField) {
      if (b.popped) continue;
      const dx = p.x - b.x, dz = p.z - b.z;
      const reach = b.r + (veh ? 1.6 : 0.8);
      if (dx * dx + dz * dz < reach * reach) {
        inside = true; // inside a bubble this tick: heat drains, patrols lose sight (car pops it too)
        if (veh) this.popBubble(b, true);
      }
    }
    if (inside) this.shelter(w);
    // Bubble bursting on a patrol car: cost 10 s + 50 heat.
    if (w?.units) {
      for (const u of w.units) {
        const cp = u.car?.position; if (!cp || u.car?.destroyed) continue;
        for (const b of this.bubblesField) {
          if (b.popped) continue;
          if (Math.hypot(cp.x - b.x, cp.z - b.z) < b.r + 1.4) {
            b.popped = true; this.bursts++;
            this.left = Math.max(0, this.left - 10);
            try { w.addHeat(50); } catch { /* heat optional */ }
            this.game.hud.toast('BUBBLE BURST ON A PATROL CAR!', '-10s and +50 heat - keep bubbles off the cops');
            this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.55);
            break;
          }
        }
      }
    }
  }

  private shelter(w: WantedLike | undefined) {
    if (!w) return;
    try { if ((w.level ?? 0) > 0 || (w.heat ?? 0) > 0) w.addHeat(-25); } catch { /* heat optional */ }
    if (w.units) for (const u of w.units) { try { if (u) u.sees = false; } catch { /* unit shape varies */ } }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.visible = near;
    this.group.visible = near;
    this.runGroup.visible = this.active;
    if (!near) { this.setHud(''); if (!this.active) return; }
    const p = this.game.player.position;
    const hour = Math.floor(this.game.gfx.timeOfDay);

    if (!this.active) {
      this.hideBubbles();
      this.ring.set(CX, 0.08, CZ, 3.4 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setColor(this.open() ? 0x7fe8ff : 0x5a6a72);
      this.ring.setVisible(near);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#7fe8ff'; this.blip.size = 8;
      if (near && Math.hypot(p.x - CX, p.z - CZ) < 40) this.game.frameBlips.push(this.blip);
      if (near && !this.game.dead && Math.hypot(p.x - CX, p.z - CZ) < 7) {
        (this.game as any).interact?.offer({
          id: 'bubble-storm-start', x: CX, y: 1, z: CZ, r: 7, priority: 4, vehicleOk: true,
          label: this.open() ? `Start Bubble Storm - 20 gates in 4 min, finish pays ${PAY.big} dollars` : `Bubble Storm (closed - ${OPEN_H}:00-${CLOSE_H}:00)`,
          act: () => this.start(),
        });
      }
      this.setHud(near ? (this.open()
        ? `BUBBLE STORM - 20 gates in 4 minutes, each ${PAY.petty} dollars (double under 8s), finish ${PAY.big} dollars${this.bestPops ? ` - best ${this.bestPops} pops` : ''}`
        : `BUBBLE STORM - closed (open ${OPEN_H}:00-${CLOSE_H}:00) - hour ${hour}:00`) : '');
      return;
    }

    this.left -= dt; this.gateT += dt;
    if (this.left <= 0) { this.end(false, `Out of time on gate ${this.idx + 1} of ${GATES}`); return; }
    this.scanAcc += dt;
    if (this.scanAcc >= SCAN_T) { this.scanAcc = 0; this.scan(); }
    if (near) this.syncBubbles();
    const g = this.gatePos(this.idx);
    if (this.game.player.vehicle && Math.hypot(p.x - g.x, p.z - g.z) < GATE_R) { this.advanceGate(); return; }
    if (near) {
      const pulse = 4 + Math.sin(this.game.time * 4) * 0.4;
      this.ring.set(g.x, 0.08, g.z, pulse); this.ring.setColor(0x7fe8ff); this.ring.setVisible(true);
      this.gateHoop.set(g.x, 2.2, g.z, 4 + Math.sin(this.game.time * 3) * 0.3); this.gateHoop.setColor(0x7fe8ff); this.gateHoop.setVisible(true);
      this.beam.setTRS(g.x, 0, g.z, 1.6, 18, 1.6, 0); this.beam.setColor(0x7fe8ff); this.beam.setVisible(true);
      this.blip.x = g.x; this.blip.z = g.z; this.blip.color = '#7fe8ff'; this.blip.size = 11;
      this.game.frameBlips.push(this.blip);
      const mins = Math.floor(Math.max(0, this.left) / 60), secs = Math.floor(Math.max(0, this.left) % 60);
      this.setHud(`BUBBLE GATE ${this.idx + 1}/${GATES} - ${mins}:${String(secs).padStart(2, '0')} left - gate ${Math.round(this.gateT)}s (clean < ${CLEAN_T}s = double) - popped ${this.pops}${this.game.player.vehicle ? '' : ' - GET IN A CAR'}${this.game.wanted.level ? ` - wanted ${this.game.wanted.level}` : ''}`);
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.visible, idx: this.idx, gates: GATES,
      timeLeft: Math.max(0, Math.round(this.left * 10) / 10), gateT: Math.round(this.gateT * 10) / 10,
      pops: this.pops, bursts: this.bursts, storms: this.storms, bestPops: this.bestPops,
      open: this.open(), wantedLevel: this.game.wanted?.level ?? -1, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.setHud(''); this.hud?.remove(); this.hud = null;
    try { this.bubbles.dispose(); this.ring.remove(); this.gateHoop.remove(); this.beam.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).bubbleStormRampage;
  }
}
