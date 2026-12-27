/**
 * S1328 Hovercraft Mudflat Chase - skim the flats, chase the craft.
 * 08:00-18:00 at (-176, 304) on the pavement of street x=-164, in a vehicle:
 * start a 4-minute chase. Skim 4 blipped mudflat gates in order; hold 1.5 s
 * at each to ride the cushion (PAY.petty each, double when the gate was under
 * 40 s). The tide cuts the flats every 25 s - completing a gate mid-cut
 * costs 10 s - and a rival craft chases the same gates; being overtaken
 * costs 10 s. Finish all 4 before the clock (and before the rival) to bank
 * PAY.big. Gates sit on the pavements of streets x=-164 and z=328 and in
 * the open block between them, never in a lane.
 * game.feature('Hovercraft') exposes no public spawn/pilot API (its craft
 * state is private, only debug()), so this builds its own two local craft
 * meshes from mats, checked via ?. first - falling back to (-176, 304).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

const CX = -176, CZ = 304;
const NEAR = 300;
const DURATION = 240;
const HOLD_S = 1.5;
const PENALTY = 10;
const FAST_S = 40;
const TIDE_PERIOD = 25;
const OPEN_H = 8, CLOSE_H = 18;
const COOLDOWN = 20;
const GATE_R = 14;

// third field: axis the gate posts stand on ('z' for x-road pavements, 'x' otherwise)
const GATES: readonly (readonly [number, number, 'x' | 'z'])[] = [
  [-154, 263, 'z'], [-126, 304, 'x'], [-154, 318, 'x'], [-176, 263, 'x'],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) {
  return tint(flat(g.translate(x, y, z)), hex);
}

export class HovercraftMudflatChase implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private readonly set = new THREE.Group();
  private dyn = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private craft: THREE.Mesh | null = null;   // player's skim craft
  private rivalCraft: THREE.Mesh | null = null;
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8ff', size: 10 };
  private state: 'idle' | 'active' = 'idle';
  private gate = 0;
  private done = 0;
  private sinceGate = 0;
  private timeLeft = 0;
  private runT = 0;
  private tideCut = false;
  private pollT = 0;
  private cooldown = 0;
  private rivalDone = 0;
  private rivalX = CX;
  private rivalZ = CZ;
  private rivalYaw = 0;
  private rivalPenalizedFor = -1;
  private disposed = false;
  private _v = new THREE.Vector3();
  private _q = new THREE.Quaternion();
  private _e = new THREE.Euler();
  private _m = new THREE.Matrix4();

  constructor(private game: Game) {
    (game as any).hovercraftMudflatChase = this;
    this.group.name = 'hovercraft-mudflat-chase';
    this.set.name = 'hovercraft-mudflat-chase-set';
    this.group.add(this.set);
    this.dyn.name = 'hovercraft-mudflat-chase-dyn';
    this.dyn.visible = false;
    this.buildStatic();
    this.buildCrafts();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dyn);
    this.ring = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 3, color: 0x2fd8ff, owner: this.dyn, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#a8ecff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    this.set.visible = false;
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dyn.visible,
      gate: this.gate, done: this.done, rivalDone: this.rivalDone,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      tideCut: this.tideCut,
      hoursOpen: this.hoursOpen(),
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private merge(parts: THREE.BufferGeometry[], parent: THREE.Group): THREE.Mesh | null {
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return null;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.12 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    // mud banks + tidal channels in the open block east of street x=-164 and
    // north of street z=328 (x -152..-128, z 288..312), never in a lane
    for (let i = 0; i < 6; i++) {
      const x = CX + 24 + i * 5, z = CZ - 16 + (i % 3) * 12;
      parts.push(part(new THREE.BoxGeometry(8, 0.5, 10), x, 0.15, z, i % 2 ? 0x6b5a3e : 0x7a6a48));
      parts.push(part(new THREE.BoxGeometry(6, 0.3, 8), x + 4, 0.1, z + 4, 0x3d5a63));
    }
    // reeds
    for (let i = 0; i < 24; i++) {
      const x = CX + 24 + ((i * 37) % 24), z = CZ - 16 + ((i * 53) % 24);
      parts.push(part(new THREE.CylinderGeometry(0.08, 0.12, 2.2 + (i % 3) * 0.5, 5), x, 1.1, z, 0x3d7a3a));
    }
    // gate posts + floats (static; the live ring marks the current gate)
    for (const [x, z, axis] of GATES) {
      for (const s of [-1, 1]) {
        const px = axis === 'x' ? x + s * 5 : x, pz = axis === 'z' ? z + s * 5 : z;
        parts.push(part(new THREE.CylinderGeometry(0.22, 0.26, 4.4, 7), px, 2.2, pz, 0x39434e));
        parts.push(part(new THREE.SphereGeometry(0.3, 8, 6), px, 4.6, pz, 0xffd23f));
      }
      parts.push(axis === 'x'
        ? part(new THREE.BoxGeometry(10.4, 0.25, 0.25), x, 4.4, z, 0xffd23f)
        : part(new THREE.BoxGeometry(0.25, 0.25, 10.4), x, 4.4, z, 0xffd23f));
      parts.push(part(new THREE.BoxGeometry(4, 0.4, 4), x, 0.2, z, 0x9aa0a6));
    }
    const mesh = this.merge(parts, this.set);
    if (mesh) mesh.name = 'mudflat-dressing';
    // start deck: stays visible idle, on the west pavement of street x=-164
    const deck: THREE.BufferGeometry[] = [];
    deck.push(part(new THREE.BoxGeometry(5, 0.4, 10), CX, 0.2, CZ, 0x8a5a30));
    deck.push(part(new THREE.BoxGeometry(0.3, 0.2, 10.4), CX - 2.6, 1.1, CZ, 0x2fd8ff));
    for (const s of [-1, 1]) deck.push(part(new THREE.BoxGeometry(0.3, 2.2, 0.3), CX - 2.6, 1.1, CZ + s * 5, 0x4a3a28));
    const deckMesh = this.merge(deck, this.group);
    if (deckMesh) deckMesh.name = 'mudflat-start-deck';
    props.add(this.group, 'lamp', { x: CX - 2, z: CZ - 8, color: 0x2fd8ff });
    props.add(this.group, 'crates', { x: CX - 6, z: CZ + 8, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: CX - 4, z: CZ + 8, color: 0x2fd8ff });
  }

  private buildCraftGeo(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(4.2, 1.1, 8.4), 0, 1.0, 0, 0xf2f4f6));
    parts.push(part(new THREE.BoxGeometry(3.2, 0.7, 2.2), 0, 1.0, 4.8, 0xf2f4f6));
    parts.push(part(new THREE.BoxGeometry(3.6, 0.9, 2.4), 0, 1.75, -1.2, 0x9ad6f2));
    parts.push(part(new THREE.BoxGeometry(4.0, 0.25, 8.2), 0, 0.45, 0, 0x2a2f36));
    for (const s of [-1, 1]) {
      parts.push(part(new THREE.BoxGeometry(0.3, 0.55, 8.2), s * 2.15, 0.55, 0, 0x2a2f36));
      parts.push(part(new THREE.BoxGeometry(0.15, 1.0, 0.15), s * 2.0, 2.1, 2.6, 0xffd45a));
    }
    parts.push(part(new THREE.CylinderGeometry(0.7, 0.7, 1.6, 10), 0, 2.6, -3.4, 0x555b66));
    parts.push(part(new THREE.CylinderGeometry(1.05, 1.05, 0.18, 12), 0, 3.5, -3.4, 0x22262c));
    parts.push(part(new THREE.BoxGeometry(0.7, 0.5, 0.7), 0, 1.85, -0.4, 0xff3aa8));
    parts.push(part(new THREE.BoxGeometry(0.7, 0.5, 0.7), 0, 1.85, 1.1, 0xff3aa8));
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) this.geos.push(merged);
    return merged ?? new THREE.BoxGeometry(4, 1, 8);
  }

  private buildCrafts() {
    const geo = this.buildCraftGeo();
    const mat = mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.25 });
    this.craft = new THREE.Mesh(geo, mat);
    this.craft.name = 'mudflat-player-craft';
    this.craft.castShadow = false; this.craft.frustumCulled = false; this.craft.visible = false;
    this.rivalCraft = new THREE.Mesh(geo, mat);
    this.rivalCraft.name = 'mudflat-rival-craft';
    this.rivalCraft.castShadow = false; this.rivalCraft.frustumCulled = false; this.rivalCraft.visible = false;
    this.dyn.add(this.craft, this.rivalCraft);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private start() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('CHASE CLOSED', `Mudflat chases run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!this.game.player.vehicle) { this.game.hud.toast('NEED A VEHICLE', 'Get in a vehicle to skim the mudflats'); return; }
    try {
      const hc = this.game.feature<{ debug?: () => unknown }>('Hovercraft');
      if (hc?.debug) hc.debug(); // craft APIs are private; local craft meshes are the fallback
    } catch { /* optional */ }
    this.state = 'active';
    this.gate = 0; this.done = 0; this.sinceGate = 0;
    this.timeLeft = DURATION; this.runT = 0; this.pollT = 0; this.tideCut = false;
    this.rivalDone = 0; this.rivalX = CX; this.rivalZ = CZ; this.rivalYaw = 0; this.rivalPenalizedFor = -1;
    this.set.visible = true;
    this.dyn.visible = true;
    if (this.craft) this.craft.visible = true;
    if (this.rivalCraft) this.rivalCraft.visible = true;
    this.markGate();
    this.game.bus.emit('crime', { kind: 'mudflat-chase', heat: 20, position: this.game.player.position.clone() });
    this.game.bus.emit('mission', { kind: 'start', id: 'hovercraft-mudflat-chase', text: 'Skim 4 mudflat gates - beat the rival craft' });
    this.game.hud.toast('MUDFLAT CHASE', 'Skim to the blipped gate and hold to ride the cushion');
  }

  private markGate() {
    if (this.gate >= GATES.length) { this.ring.setVisible(false); return; }
    const [x, z] = GATES[this.gate];
    this.ring.set(x, 0.08, z, 3); this.ring.setColor(this.tideCut ? 0xff5544 : 0x2fd8ff); this.ring.setVisible(true);
    this.blip.x = x; this.blip.z = z;
  }

  private rideCushion() {
    if (this.state !== 'active' || this.gate >= GATES.length) return;
    const fast = this.sinceGate < FAST_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.done++;
    this.sinceGate = 0;
    if (this.tideCut) {
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      this.game.hud.toast(`GATE ${this.done}/4 RIDDEN MID-TIDE-CUT`, `+${pay} dollars - -${PENALTY} seconds`);
    } else {
      this.game.hud.toast(`GATE ${this.done}/4 RIDDEN`, `+${pay} dollars${fast ? ' (under 40 s - double)' : ''}`);
    }
    this.game.bus.emit('cash', { amount: pay, reason: 'mudflat gate cushion' });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.gate++;
    if (this.done >= GATES.length) this.finish(true);
    else this.markGate();
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'mudflat chase complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'hovercraft-mudflat-chase' });
      this.game.hud.toast('CHASE WON', `All 4 gates ridden - bonus +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'hovercraft-mudflat-chase' });
      this.game.hud.toast('CHASE OVER', why || 'Out of time');
    }
    this.set.visible = false;
    this.dyn.visible = false;
    if (this.craft) this.craft.visible = false;
    if (this.rivalCraft) this.rivalCraft.visible = false;
    this.ring.setVisible(false);
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private updateRival(dt: number) {
    const ti = Math.min(this.rivalDone, GATES.length - 1);
    const tx = GATES[ti][0], tz = GATES[ti][1];
    const dx = tx - this.rivalX, dz = tz - this.rivalZ;
    const dist = Math.hypot(dx, dz);
    if (dist > 0.5) {
      const step = Math.min(dist, 1.4 * dt);
      this.rivalX += (dx / dist) * step;
      this.rivalZ += (dz / dist) * step;
      this.rivalYaw = Math.atan2(dx, dz);
    }
    // rival reaches a gate by driving to it (~9 m/s), slightly ahead of a slow player
    if (this.rivalDone < GATES.length && dist < 2) {
      this.rivalDone++;
      if (this.rivalDone >= GATES.length) { this.finish(false, 'The rival craft beat you to the last gate'); return; }
      if (this.rivalDone > this.done && this.rivalPenalizedFor !== this.rivalDone) {
        this.rivalPenalizedFor = this.rivalDone;
        this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
        this.game.hud.toast('OVERTAKEN BY THE RIVAL', `Rival took gate ${this.rivalDone}/4 - -${PENALTY} seconds`);
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      }
    }
    if (this.rivalCraft) {
      this.rivalCraft.position.set(this.rivalX, 0.6 + Math.sin(this.runT * 1.6) * 0.12, this.rivalZ);
      this.rivalCraft.rotation.set(0, this.rivalYaw, 0);
    }
  }

  private poseCraft(x: number, z: number, yaw: number, t: number) {
    if (!this.craft) return;
    this.craft.position.set(x, 0.6 + Math.sin(t * 1.4) * 0.12, z);
    this.craft.rotation.set(0, yaw, Math.sin(t * 1.1) * 0.02);
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Chase over');
      this.setHud('');
      return;
    }

    if (this.state === 'active') {
      this.timeLeft -= dt; this.runT += dt; this.sinceGate += dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
      // 1 Hz tide check
      this.pollT -= dt;
      if (this.pollT <= 0) {
        this.pollT = 1;
        const cut = Math.floor(this.runT / TIDE_PERIOD) % 2 === 1;
        if (cut !== this.tideCut) {
          this.tideCut = cut;
          this.markGate();
          if (cut) this.game.hud.toast('TIDE CUTTING THE FLATS', 'Gates are under water - mid-cut gates cost 10 s');
        }
      }
      // player craft follows the player (vehicle or on foot once started)
      const facing = this.game.player.facing || 0;
      this.poseCraft(p.x, p.z, facing, this.runT);
      this.updateRival(dt);
      if (this.state !== 'active') return;
      if (this.gate < GATES.length) {
        const [gx, gz] = GATES[this.gate];
        this.blip.x = gx; this.blip.z = gz;
        this.game.frameBlips.push(this.blip);
        const secs = Math.ceil(this.timeLeft);
        const nearGate = Math.hypot(p.x - gx, p.z - gz) < GATE_R;
        this.setHud(`MUDFLAT CHASE - gate ${Math.min(this.gate + 1, 4)}/4 - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left - rival ${this.rivalDone}/4${this.tideCut ? ' - TIDE CUT' : ''}${nearGate ? ' - HOLD TO RIDE' : ''}`);
        if (nearGate) {
          const inter = (this.game as any).interact;
          if (inter) inter.offer({
            id: 'hovercraft-mudflat-cushion', x: gx, y: 1, z: gz, r: GATE_R, priority: 9, hold: HOLD_S, vehicleOk: true,
            label: `Hold to ride the cushion ${this.gate + 1}/4 - ${this.sinceGate < FAST_S ? PAY.petty * 2 : PAY.petty} dollars${this.tideCut ? ' (mid-tide-cut: -10 s)' : ''}`,
            act: () => this.rideCushion(),
          });
        }
      }
      return;
    }

    // idle: far / closed / on foot -> no work
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const inter = (this.game as any).interact;
    if (!this.hoursOpen()) {
      this.setHud(`MUDFLAT CHASES ${OPEN_H}:00-${CLOSE_H}:00`);
      if (inter && Math.hypot(p.x - CX, p.z - CZ) < 8) {
        inter.offer({
          id: 'hovercraft-mudflat-closed', x: CX, y: 1, z: CZ, r: 8, priority: 3, vehicleOk: true,
          label: `Mudflat chases ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => this.game.hud.toast('CHASE CLOSED', `Mudflat chases run ${OPEN_H}:00-${CLOSE_H}:00`),
        });
      }
      return;
    }
    this.setHud(this.cooldown > 0 ? `MUDFLAT CHASE - next craft in ${Math.ceil(this.cooldown)}s` : `MUDFLAT CHASE - 4 gates, finish pays ${PAY.big} dollars`);
    if (inter && this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 12) {
      inter.offer({
        id: 'hovercraft-mudflat-start', x: CX, y: 1, z: CZ, r: 12, priority: 8, vehicleOk: true,
        label: `Start mudflat chase - 4 gates, ${PAY.big} dollars`,
        act: () => this.start(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.set.visible = false;
    this.dyn.visible = false;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).hovercraftMudflatChase;
  }
}
