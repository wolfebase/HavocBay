/**
 * S1688 - Tide Gate Turf: the water redraws the line.
 * Shore strip at (186, 584), 12:00-20:00, on foot. The fun is a tide that redraws
 * turf: six flag zones flood and drain on a staggered 90 s cycle, so you plant a
 * flag where the water is about to leave instead of holding one corner. A flag
 * planted in flooded water washes away after 10 s; a flag still standing when
 * its zone drains pays PAY.job. Four distinct zones paid in a run is a win;
 * all six pays PAY.gig once. Losing a flag to the water costs 10 s and 10 heat.
 * One start offer, plant offers per zone, one blip, at most 6 local peds,
 * tide logic at 1 Hz, camera > 300 m returns early.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 186, CZ = 584;
const NEAR = 300;
const RUN_SECONDS = 240;
const TIDE_CYCLE = 90;          // seconds per zone flood/drain cycle
const FLOOD_START = 0.35;        // phase: water comes in
const FLOOD_END = 0.65;          // phase: water leaves
const WASH_SECONDS = 10;         // flooded flag survives this long
const ZONE_X = [154, 166, 178, 194, 206, 218];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();

interface Zone {
  x: number; phase: number; flooded: boolean; planted: boolean; washT: number;
  ring: InstHandle; water: InstHandle;
}

function tinted(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const n = g.attributes.position.count * 3;
  const arr = new Float32Array(n);
  _c.set(hex);
  for (let i = 0; i < n; i += 3) { arr[i] = _c.r; arr[i + 1] = _c.g; arr[i + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class TideGateTurf implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private runs = 0;
  private wins = 0;
  private paidZones = new Set<number>();
  private gigPaid = false;
  private acc1Hz = 0;
  private cityPedCount = 0;
  private zones: Zone[] = [];
  private poles: InstBatch | null = null;
  private cloth: InstBatch | null = null;
  private peds: CharacterModel[] = [];
  private deckGeo: THREE.BufferGeometry | null = null;
  private gy = 0; // sand height at the strip (below zero south of z 550)
  private blip: Blip = { x: CX, z: CZ, color: '#35d6ff', size: 10 };

  constructor(private game: Game) {
    (game as any).tideGateTurf = this;
    this.group.name = 'tide-gate-turf';
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    this.group.position.y = this.gy;
    this.game.gfx.scene.add(this.group);
    this.buildDeck();
    props.add(this.group, 'gantry', { x: CX, z: 573, rotY: Math.PI / 2, text: 'TIDE GATE', color: 0x35d6ff });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: 579.5, text: 'TIDE', color: 0x35d6ff });
    props.add(this.group, 'barrels', { x: 160, z: 590, rotY: 0.4, color: 0x2f8f5b });
    props.add(this.group, 'barrels', { x: 212, z: 590, rotY: -0.3, color: 0xc8432a });
    props.add(this.group, 'crates', { x: 152, z: 589, rotY: 0.5 });
    props.add(this.group, 'lamp', { x: CX - 14, z: 588 });
    props.add(this.group, 'lamp', { x: CX + 14, z: 588 });
    props.add(this.group, 'floodlight', { x: CX, z: 579 });
    props.add(this.group, 'bench', { x: CX, z: 590.5, rotY: Math.PI });
    props.add(this.group, 'cones', { x: 148, z: 587.5, rotY: 0.2 });
    props.add(this.group, 'cones', { x: 224, z: 587.5, rotY: -0.2 });

    for (let i = 0; i < 6; i++) {
      this.zones.push({
        x: ZONE_X[i], phase: 0, flooded: false, planted: false, washT: 0,
        ring: inst.add('ring', { x: ZONE_X[i], y: this.gy + 0.07, z: CZ, scale: 3.4, color: 0xffd23f, owner: this.group }),
        water: inst.add('disc', { x: ZONE_X[i], y: this.gy + 0.06, z: CZ, scale: 3.2, color: 0x35b6ff, owner: this.group, visible: false }),
      });
    }
    // One flag batch (poles + cloth) for all six zones, positioned once.
    this.poles = inst.batch('pole', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(0.12, 1.7, 0.12) });
    this.cloth = inst.batch('box', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(0.95, 0.55, 0.06) });
    for (let i = 0; i < 6; i++) {
      _m.makeTranslation(ZONE_X[i], 0, CZ);
      this.poles.setMatrixAt(i, _m);
      _q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
      _p.set(ZONE_X[i] + 0.52, 1.38, CZ);
      _s.set(1, 1, 1);
      _m.compose(_p, _q, _s);
      this.cloth.setMatrixAt(i, _m);
      this.poles.handles[i].setVisible(false);
      this.cloth.handles[i].setVisible(false);
    }
    const looks = ['gang', 'beach', 'casual', 'worker', 'gang', 'casual'] as const;
    for (let i = 0; i < 6; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook(looks[i], i % 2 === 1, () => 0.23 + i * 0.11));
      m.object.position.set(ZONE_X[i] + (i % 2 ? 4.2 : -4.2), 0, CZ + 3.6);
      m.object.rotation.y = i % 2 ? -Math.PI / 2 : Math.PI / 2;
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* gone */ } }).catch(() => {});
      this.peds.push(m);
      this.group.add(m.object);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private buildDeck() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 6; i++) {
      const slab = new THREE.BoxGeometry(7.4, 0.18, 7.4);
      slab.translate(ZONE_X[i], 0.09, CZ); parts.push(tinted(slab, i % 2 ? 0x5a6670 : 0x6b7680));
      const rim = new THREE.BoxGeometry(7.8, 0.07, 0.4);
      rim.translate(ZONE_X[i], 0.12, CZ - 3.7); parts.push(tinted(rim, 0x35d6ff));
      const rim2 = rim.clone(); rim2.translate(0, 0, 7.4); parts.push(tinted(rim2, 0x35d6ff));
    }
    for (const sx of [-1, 1]) {
      const gate = new THREE.BoxGeometry(0.3, 2.6, 0.3);
      gate.translate(CX + sx * 6, 1.3, 579); parts.push(tinted(gate, 0x2a4a55));
      const cap = new THREE.BoxGeometry(0.5, 0.16, 0.5);
      cap.translate(CX + sx * 6, 2.68, 579); parts.push(tinted(cap, 0xffd23f));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.deckGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.receiveShadow = true; mesh.castShadow = false;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 12 && h < 20; }
  busy(): boolean { return this.active; }

  private snd(path: string, vol: number) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, 1.2, CZ) }); } catch { /* optional */ }
  }

  private addHeat(h: number) {
    try { this.game.wanted?.addHeat?.(h); } catch { /* wanted optional */ }
  }

  async start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.openHours()) { this.game.hud.toast('TIDE GATE CLOSED', 'The turf runs 12:00-20:00'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('GET OUT FIRST', 'Plant flags on foot'); return; }
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      const pick = await dlg.play([
        { who: 'Marisol', text: 'The tide redraws the shore every 90 seconds. Plant flags where the water is about to leave, and hold them through the turn.' },
        { who: 'player', text: 'Four zones paid is a win. All six, and the shore is ours.', choice: [{ label: 'Take the turf', value: 'yes' }, { label: 'Not now', value: 'no' }] },
      ]);
      if (this.disposed || this.active || this.game.dead || pick === 'no') return;
    }
    this.active = true; this.timeLeft = RUN_SECONDS; this.runs++;
    this.paidZones.clear(); this.gigPaid = false; this.acc1Hz = 0;
    for (const z of this.zones) { z.planted = false; z.washT = 0; }
    this.syncFlags();
    this.game.bus.emit('mission', { kind: 'start', id: 'tide-gate-turf', text: 'Plant flags as the water leaves - hold four zones through a turn' });
    this.game.hud.toast('TIDE GATE TURF', `Plant ahead of the tide - ${PAY.job} per zone, ${PAY.gig} for all six`);
    this.snd('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  stop() { if (this.active) this.end(false, 'Run called off'); }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    for (const z of this.zones) { z.planted = false; z.washT = 0; }
    this.syncFlags();
    this.setHud('');
    if (won) {
      this.wins++;
      this.game.hud.toast('SHORE TAKEN', `${this.paidZones.size}/6 zones held - the tide keeps your flag`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'tide-gate-turf' });
    } else {
      this.game.hud.toast('TIDE TAKES THE SHORE', why);
      this.game.bus.emit('mission', { kind: 'fail', id: 'tide-gate-turf' });
    }
  }

  private syncFlags() {
    for (let i = 0; i < 6; i++) {
      this.poles?.handles[i].setVisible(this.zones[i].planted);
      this.cloth?.handles[i].setVisible(this.zones[i].planted);
    }
  }

  private plant(i: number) {
    const z = this.zones[i];
    if (!this.active || z.planted) return;
    z.planted = true; z.washT = 0;
    this.syncFlags();
    const state = z.flooded ? (z.phase >= 0.55 ? 'Water leaving - hold it' : 'Water rising - wash risk') : 'Dry - plant ahead of the tide';
    this.game.hud.toast(`FLAG ${i + 1} PLANTED`, state);
    this.snd('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.45);
  }

  /** 1 Hz: tide phases, flood/drain transitions, wash losses, ring/water visuals. */
  private tick1Hz() {
    const peds: { position?: THREE.Vector3 }[] | undefined = (this.game as any).pedestrians?.peds;
    this.cityPedCount = peds?.length ?? 0;
    if (this.active) this.timeLeft -= 1;
    for (let i = 0; i < 6; i++) {
      const z = this.zones[i];
      const phase = (((this.game.time + i * (TIDE_CYCLE / 6)) % TIDE_CYCLE) + TIDE_CYCLE) % TIDE_CYCLE / TIDE_CYCLE;
      const flooded = phase >= FLOOD_START && phase < FLOOD_END;
      if (this.active && z.planted && flooded) {
        z.washT += 1;
        if (z.washT >= WASH_SECONDS) {
          z.planted = false; z.washT = 0;
          this.timeLeft = Math.max(0, this.timeLeft - 10);
          this.addHeat(10);
          this.game.hud.toast('FLAG LOST TO THE WATER', '10 seconds and 10 heat - plant where the water is about to leave');
          this.snd('/assets/audio/kenney-interface-sounds/click_002.ogg', 0.5);
        }
      } else z.washT = 0;
      if (this.active && z.planted && z.flooded && !flooded) {
        // Held through the turn: the zone drained with the flag standing.
        z.planted = false; z.washT = 0;
        this.paidZones.add(i);
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'tide gate flag held' });
        this.game.hud.toast(`FLAG ${i + 1} HELD`, `+${PAY.job} dollars through the turn`);
        if (this.paidZones.size >= 6 && !this.gigPaid) {
          this.gigPaid = true;
          this.game.bus.emit('cash', { amount: PAY.gig, reason: 'tide gate all six zones' });
          this.game.hud.toast('ALL SIX FLAGS', `+${PAY.gig} dollars - the shore is yours`);
        }
      }
      z.flooded = flooded; z.phase = phase;
      z.water.setVisible(flooded);
      z.ring.setColor(z.planted ? 0x3cdc5a : flooded ? (phase >= 0.55 ? 0x35d6ff : 0xff9040) : 0xffd23f);
    }
    if (this.active) this.syncFlags();
    if (this.active && this.timeLeft <= 0) {
      this.end(this.paidZones.size >= 4, `Time up - only ${this.paidZones.size}/6 zones held`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.acc1Hz += dt;
    if (this.acc1Hz >= 1) { this.acc1Hz = 0; this.tick1Hz(); }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const nearStart = onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49;
    if (!this.active) {
      this.game.frameBlips.push(this.blip);
      if (this.openHours() && nearStart) {
        (this.game as any).interact?.offer({
          id: 'tide-gate-turf-start', x: CX, y: 1, z: CZ, r: 7, priority: 3,
          label: `Take the turf - ${PAY.job} per zone, ${PAY.gig} for all six`,
          act: () => void this.start(),
        });
        this.setHud(`TIDE GATE 12:00-20:00 - plant flags where the water is about to leave (${PAY.job} per zone, ${PAY.gig} for all six)`);
      } else this.setHud(this.openHours() ? '' : 'TIDE GATE 12:00-20:00 - the shore waits');
      for (const m of this.peds) m.update(dt);
      return;
    }
    // Blip the unplanted zone closest to draining.
    let best = -1, bestEta = 1e9;
    for (let i = 0; i < 6; i++) {
      const z = this.zones[i];
      if (z.planted) continue;
      const eta = z.flooded ? (FLOOD_END - z.phase) * TIDE_CYCLE : (FLOOD_END + 1 - z.phase) * TIDE_CYCLE;
      if (eta < bestEta) { bestEta = eta; best = i; }
    }
    if (best >= 0) { this.blip.x = ZONE_X[best]; this.blip.z = CZ; }
    this.game.frameBlips.push(this.blip);
    for (let i = 0; i < 6; i++) {
      const z = this.zones[i];
      if (z.planted || !onFoot) continue;
      if ((p.x - z.x) ** 2 + (p.z - CZ) ** 2 > 25) continue;
      (this.game as any).interact?.offer({
        id: `tide-gate-turf-plant-${i}`, x: z.x, y: 1, z: CZ, r: 5, priority: 4,
        label: z.flooded ? (z.phase >= 0.55 ? `Plant flag ${i + 1} - water leaving!` : `Plant flag ${i + 1} - water rising`) : `Plant flag ${i + 1} - dry, ahead of the tide`,
        act: () => this.plant(i),
      });
    }
    this.setHud(`TIDE ${this.paidZones.size}/6 zones - ${Math.max(0, Math.ceil(this.timeLeft))}s left - flags planted: ${this.zones.filter((z) => z.planted).length}`);
    for (const m of this.peds) m.update(dt);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, runs: this.runs, wins: this.wins,
      paidZones: this.paidZones.size, timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      planted: this.zones.filter((z) => z.planted).length,
      flooded: this.zones.filter((z) => z.flooded).length,
      open: this.openHours(), cityPedCount: this.cityPedCount, peds: this.peds.length,
    };
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.peds.length = 0;
    for (const z of this.zones) { z.ring.remove(); z.water.remove(); }
    this.zones.length = 0;
    this.poles?.dispose(); this.poles = null;
    this.cloth?.dispose(); this.cloth = null;
    this.deckGeo?.dispose(); this.deckGeo = null;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).tideGateTurf;
  }
}
