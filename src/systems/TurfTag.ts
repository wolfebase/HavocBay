/**
 * S1888 - Turf Tag: stack tags before the crew scrubs them.
 * Spray a wall and its tag fades over 60 s while rival crew scrub it.
 * Retagging a fading wall STACKS a layer (max 3): 2 layers pay double,
 * 3 pay triple and are scrub-proof for 30 s. Each layer also pulls
 * rivals in faster and lets more of them scrub at once, so stacking
 * one wall deep beats spreading thin. 4 walls on dry open ground at
 * (1391, 100), 12:00-20:00, on foot. A wall held 60 s
 * pays PAY.job x layers; all 4 pay PAY.gig. A scrub strips a layer
 * (or costs 10 s of hold on a 1-layer wall) and adds 10 heat.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 1391, CZ = 100, NEAR = 300, RUN_SECONDS = 240;
const WALL_X = [CX - 22, CX - 4, CX + 14, CX + 32], WALL_Z = CZ - 2;
const HOLD_GOAL = 60, TAG_LIFE = 60, ERASE_TIME = 5;
const MAX_LAYERS = 3, SHIELD_TIME = 30;
const LAYER_COLORS = [0x35e0ff, 0xff4fd8, 0xffd23f];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface WallState {
  x: number; tagged: boolean; paid: boolean; held: number; age: number;
  layers: number; shield: number; mats: THREE.MeshBasicMaterial[];
}
interface Crew {
  model: CharacterModel; x: number; z: number; yaw: number;
  tx: number; tz: number; target: number; eraseT: number; speed: number;
}

export class TurfTag implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private acc1Hz = 0;
  private walls: WallState[] = [];
  private crew: Crew[] = [];
  private rings: InstBatch | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private wins = 0;
  private gy = 0;

  constructor(private game: Game) {
    (game as any).turfTag = this;
    this.group.name = 'turf-tag';
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = Math.max(0.3, y); } catch { /* flat fallback */ }
    this.group.position.y = this.gy;
    this.game.gfx.scene.add(this.group);
    this.build();
    this.makeCrew();
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(3, 3, 3) });
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(WALL_X[i], this.gy + 0.06, WALL_Z - 1.2);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(0x35e0ff));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    // Four freestanding brick tag walls, one merged mesh, one shared material.
    const parts: THREE.BufferGeometry[] = [];
    for (const x of WALL_X) {
      const body = new THREE.BoxGeometry(5, 2.4, 0.5).toNonIndexed(); body.translate(x, 1.2, WALL_Z); parts.push(body);
      const cap = new THREE.BoxGeometry(5.4, 0.22, 0.7).toNonIndexed(); cap.translate(x, 2.51, WALL_Z); parts.push(cap);
      const foot = new THREE.BoxGeometry(5.6, 0.24, 1.1).toNonIndexed(); foot.translate(x, 0.12, WALL_Z); parts.push(foot);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x9a5a4a, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Three stacked tag planes per wall (one per layer), each its own
    // material so a layer can fade independently; front layer is closest
    // to the sidewalk side the player approaches from.
    const planeGeo = new THREE.PlaneGeometry(3.6, 1.8);
    this.myGeos.push(planeGeo);
    for (const x of WALL_X) {
      const wallMats: THREE.MeshBasicMaterial[] = [];
      for (let l = 0; l < MAX_LAYERS; l++) {
        const mat = mats.uniqueBasic({ color: LAYER_COLORS[l], transparent: true, opacity: 0, depthWrite: false }) as THREE.MeshBasicMaterial;
        this.myMats.push(mat); wallMats.push(mat);
        const p = new THREE.Mesh(planeGeo, mat);
        p.position.set(x, 1.25, WALL_Z - 0.28 - l * 0.06); p.rotation.y = Math.PI;
        this.group.add(p);
      }
      this.walls.push({ x, tagged: false, paid: false, held: 0, age: 0, layers: 0, shield: 0, mats: wallMats });
    }
    // Hub dressing: stall, crates, neon TAG, lamp and bench on dry ground.
    props.add(this.group, 'stall', { x: CX, z: CZ + 4, rotY: Math.PI, text: 'TURF TAG', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX - 11, z: CZ + 4, rotY: 0.3 });
    props.add(this.group, 'crates', { x: CX + 11, z: CZ + 4, rotY: -0.25 });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: WALL_Z - 0.4, rotY: Math.PI, text: 'TAG', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX - 8, z: CZ + 3 });
    props.add(this.group, 'bench', { x: CX + 8, z: CZ + 3, rotY: Math.PI });
  }

  private makeCrew() {
    for (let i = 0; i < 6; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('gang', i % 2 === 1, () => 0.11 + i * 0.13));
      const x = CX - 19 + i * 10, z = CZ + 3 + (i % 2) * 3;
      m.object.position.set(x, 0, z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.crew.push({ model: m, x, z, yaw: 0, tx: x, tz: z, target: -1, eraseT: 0, speed: 2.4 + (i % 3) * 0.4 });
    }
  }

  busy() { return this.active; }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= 12 && h < 20;
  }

  private async startRun() {
    if (this.active || this.disposed) return;
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT', 'Get out of the vehicle to spray'); return; }
    if (!this.hoursOpen()) { this.game.hud.toast('TURF TAG', 'Runs 12:00-20:00'); return; }
    // Optional talk scene; without a dialogue system the run just starts.
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      try {
        const pick = await dlg.play([
          { who: 'Wren', text: 'Four walls on the corner, rival crew included. Retag a fading wall to stack layers: two pay double, three are scrub-proof for 30 seconds.' },
          { who: 'player', text: 'And if they scrub it?', choice: [{ label: 'Stack deep, not wide', value: 'yes' }, { label: 'Not now', value: 'no' }] },
        ]);
        if (this.disposed || pick === 'no') return;
      } catch { /* dialogue hiccup: start anyway */ }
    }
    this.active = true; this.timeLeft = RUN_SECONDS;
    for (const w of this.walls) { w.tagged = false; w.paid = false; w.held = 0; w.age = 0; w.layers = 0; w.shield = 0; this.setTagVisual(w); }
    for (const c of this.crew) { c.target = -1; c.eraseT = 0; }
    this.game.bus.emit('mission', { kind: 'start', id: 'turf-tag', text: 'Tag 4 walls, hold each 60 s' });
    this.game.hud.toast('TURF TAG', `Hold all 4 walls for ${PAY.gig} dollars`);
  }

  private spray(i: number) {
    if (!this.active || this.disposed) return;
    const w = this.walls[i]; if (!w || w.paid) return;
    const stacking = w.tagged && w.layers < MAX_LAYERS;
    if (stacking) {
      w.layers++;
      if (w.layers === MAX_LAYERS) w.shield = SHIELD_TIME;
    } else if (!w.tagged) {
      w.layers = 1;
    } else if (w.shield <= 0) {
      w.shield = SHIELD_TIME; // re-spraying a 3-stack re-arms its shield
    }
    w.tagged = true; w.age = 0;
    this.setTagVisual(w);
    this.updateRing(i);
    if (stacking) {
      this.game.hud.toast(`WALL ${i + 1} STACKED x${w.layers}`, w.layers >= MAX_LAYERS ? `Scrub-proof for ${SHIELD_TIME}s - pays ${PAY.job * MAX_LAYERS} dollars` : `Next layer pays ${PAY.job * (w.layers + 1)} dollars - rivals coming faster`);
    } else {
      this.game.hud.toast(`WALL ${i + 1} TAGGED`, `Retag before it fades to stack - hold ${HOLD_GOAL}s for ${PAY.job} dollars`);
    }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(w.x, 1.5, WALL_Z) }); } catch { /* sound optional */ }
  }

  // Opacity follows the fade; a paid wall stays solid. Layer planes below
  // the top one stay a touch brighter so the stack reads at a glance.
  private setTagVisual(w: WallState) {
    const fade = w.paid ? 1 : 0.9 * (1 - w.age / TAG_LIFE) + 0.25;
    for (let l = 0; l < MAX_LAYERS; l++) {
      const m = w.mats[l]; if (!m) continue;
      m.opacity = l < w.layers ? Math.min(1, fade + (w.paid ? 0 : l * 0.06)) : 0;
      m.color.setHex(w.paid ? 0x3cdc5a : LAYER_COLORS[l]);
    }
  }

  private updateRing(i: number) {
    const w = this.walls[i]; if (!this.rings || !w) return;
    this.rings.setColorAt(i, _c.setHex(w.paid ? 0x3cdc5a : w.layers >= 1 ? LAYER_COLORS[w.layers - 1] : 0x35e0ff));
  }

  private endRun(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'turf-tag' });
    this.game.hud.toast(ok ? 'CORNER IS YOURS' : 'TIME UP', ok ? `${PAY.gig} dollars bonus` : 'The corner slipped away');
    if (ok) this.wins++;
    this.setHud('');
  }

  private tick1Hz() {
    if (this.active) {
      this.timeLeft--;
      for (const w of this.walls) {
        if (!w.tagged) continue;
        w.held++; w.age++;
        if (w.age >= TAG_LIFE) {
          w.tagged = false; w.layers = 0; w.shield = 0;
          this.game.hud.toast('TAG FADED', 'Spray it again to keep holding');
          this.setTagVisual(w);
        } else this.setTagVisual(w);
        if (!w.paid && w.held >= HOLD_GOAL) {
          const mult = Math.max(1, w.layers);
          w.paid = true; w.tagged = true;
          this.game.bus.emit('cash', { amount: PAY.job * mult, reason: `turf tag held x${mult}` });
          this.game.hud.toast(mult > 1 ? `WALL HELD x${mult}` : 'WALL HELD', `+${PAY.job * mult} dollars`);
          this.setTagVisual(w);
          this.updateRing(this.walls.indexOf(w));
          if (this.walls.every((v) => v.paid)) {
            this.game.bus.emit('cash', { amount: PAY.gig, reason: 'all 4 turf tags held' });
            this.endRun(true); return;
          }
        }
      }
      if (this.timeLeft <= 0) { this.endRun(false); return; }
      let paid = 0, stacks = 0, maxL = 0;
      for (const w of this.walls) { if (w.paid) paid++; if (!w.paid && w.tagged) { stacks += w.layers; if (w.layers > maxL) maxL = w.layers; } }
      this.setHud(`TURF TAG ${paid}/4 held - ${this.timeLeft}s - stacks ${stacks} (best x${maxL})`);
    }
  }

  private updateCrew(dt: number) {
    const p = this.game.player.position;
    for (const c of this.crew) {
      // Deeper stacks attract rivals first and faster: try 3 layers,
      // then 2, then 1, nearest first; cap = layer count (1/2/3 scrubbers).
      if (c.target < 0 && this.active) {
        const counts = [0, 0, 0, 0];
        for (const o of this.crew) if (o.target >= 0) counts[o.target]++;
        let best = -1, bestD = 1e9;
        for (let wantL = MAX_LAYERS; wantL >= 1 && best < 0; wantL--) {
          for (let i = 0; i < 4; i++) {
            const w = this.walls[i];
            if (!w.tagged || w.paid || w.layers !== wantL || counts[i] >= wantL) continue;
            const d = (w.x - c.x) ** 2 + (WALL_Z - 1.5 - c.z) ** 2;
            if (d < bestD) { bestD = d; best = i; }
          }
        }
        if (best >= 0) { c.target = best; c.tx = this.walls[best].x; c.tz = WALL_Z - 1.5; }
      }
      if (c.target >= 0) {
        const dx = c.tx - c.x, dz = c.tz - c.z, d = Math.hypot(dx, dz);
        const rush = 1 + 0.3 * Math.max(0, (this.walls[c.target]?.layers ?? 1) - 1);
        if (d > 1.6) {
          c.yaw = Math.atan2(dx, dz);
          c.x += Math.sin(c.yaw) * c.speed * rush * dt; c.z += Math.cos(c.yaw) * c.speed * rush * dt;
          c.model.locomote(c.speed * rush);
        } else {
          c.model.locomote(0);
          const w = this.walls[c.target];
          const playerNear = (p.x - w.x) ** 2 + (p.z - WALL_Z) ** 2 < 12.25; // 3.5 m: player defends
          if (this.active && w.tagged && !w.paid && !playerNear && w.shield <= 0) {
            c.eraseT += dt;
            if (c.eraseT >= ERASE_TIME) {
              c.eraseT = 0;
              w.held = Math.max(0, w.held - 10);
              w.age = Math.min(TAG_LIFE, w.age + 15);
              if (w.layers > 1) { w.layers--; this.game.hud.toast('LAYER SCRUBBED!', `Wall x${w.layers} left - +10 heat`); }
              else this.game.hud.toast('SCRUBBED!', 'Lost 10 s of hold - +10 heat');
              try { this.game.wanted.addHeat(10); } catch { /* heat optional */ }
              try { (this.game as any).pedestrians?.scare?.(new THREE.Vector3(w.x, 1, WALL_Z), 20); } catch { /* peds optional */ }
              this.setTagVisual(w); this.updateRing(c.target);
              c.target = -1;
            }
          } else {
            if (playerNear && c.eraseT > 0) this.game.hud.toast('DEFENDED', 'The crew backs off');
            if (w.shield > 0 && c.eraseT > 0) this.game.hud.toast('SHIELD HELD', `Scrub-proof ${Math.ceil(w.shield)}s`);
            c.eraseT = Math.max(0, c.eraseT - dt * 2);
            if (!w.tagged || w.paid) c.target = -1;
          }
        }
      } else {
        // Idle patrol along the strip.
        if (Math.hypot(c.tx - c.x, c.tz - c.z) < 1) {
          c.tx = CX - 20 + ((gameTimeRand() * 50) | 0); c.tz = CZ + 3 + ((gameTimeRand() * 4) | 0);
        }
        const dx = c.tx - c.x, dz = c.tz - c.z, d = Math.hypot(dx, dz);
        if (d > 0.5) {
          c.yaw = Math.atan2(dx, dz);
          c.x += Math.sin(c.yaw) * c.speed * 0.6 * dt; c.z += Math.cos(c.yaw) * c.speed * 0.6 * dt;
          c.model.locomote(c.speed * 0.6);
        } else c.model.locomote(0);
      }
      c.model.object.position.set(c.x, 0, c.z);
      c.model.object.rotation.y = c.yaw;
      c.model.update(dt);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.setHud(''); return; }
    const p = this.game.player.position;
    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 150 * 150;
    if (nearPlayer) this.updateCrew(Math.min(dt, 0.05));
    // Start offer at the stall hub.
    if (!this.active && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - (CZ + 4)) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'turf-tag-start', x: CX, y: 1, z: CZ + 4, r: 4, priority: 3,
        label: `Start Turf Tag - ${PAY.gig} dollars for all 4`,
        act: () => void this.startRun(),
      });
    }
    // Spray / refresh offers at each wall during a run.
    if (this.active) {
      for (const w of this.walls) if (w.shield > 0) w.shield = Math.max(0, w.shield - dt);
      for (let i = 0; i < 4; i++) {
        const w = this.walls[i];
        if (w.paid) continue;
        if (!this.game.player.vehicle && !this.game.dead && (p.x - w.x) ** 2 + (p.z - WALL_Z) ** 2 < 16) {
          const label = !w.tagged ? `Spray wall ${i + 1} - hold ${HOLD_GOAL}s for ${PAY.job} dollars`
            : w.layers < MAX_LAYERS ? `Stack wall ${i + 1} x${w.layers + 1} (${TAG_LIFE - w.age}s left, ${w.held}/${HOLD_GOAL}s, pays ${PAY.job * (w.layers + 1)})`
            : `Re-spray wall ${i + 1} x3 (${TAG_LIFE - w.age}s left${w.shield > 0 ? `, shield ${Math.ceil(w.shield)}s` : ''})`;
          (this.game as any).interact?.offer({
            id: `turf-tag-${i}`, x: w.x, y: 1, z: WALL_Z, r: 4, priority: 4,
            label,
            act: () => this.spray(i),
          });
        }
      }
      // One blip: nearest wall not yet paid.
      let bi = 0, bd = 1e9;
      for (let i = 0; i < 4; i++) {
        if (this.walls[i].paid) continue;
        const d = (p.x - WALL_X[i]) ** 2 + (p.z - WALL_Z) ** 2;
        if (d < bd) { bd = d; bi = i; }
      }
      this.blip.x = WALL_X[bi]; this.blip.z = WALL_Z;
      this.game.frameBlips.push(this.blip);
      this.acc1Hz += dt;
      if (this.acc1Hz >= 1) { this.acc1Hz = 0; this.tick1Hz(); }
    } else this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    const paid = this.walls.filter((w) => w.paid).length;
    return { active: this.active, visible: this.group.visible, walls: this.walls.length, paid, crew: this.crew.length, wins: this.wins, hoursOpen: this.hoursOpen() };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove();
    this.rings?.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    delete (this.game as any).turfTag;
  }
}

let _seed = 12345;
function gameTimeRand() { _seed = (_seed * 1103515245 + 12345) & 0x7fffffff; return _seed / 0x7fffffff; }
