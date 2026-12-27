/**
 * S2017 - Dam Spillway Slide: open the gate, ride the water down.
 * Havoc Reservoir dam at (250, -960), water level 28, crest 32. 10:00-18:00.
 * The fun is a gate that changes the course: each surge needs one gate (LEFT
 * or RIGHT), shown in the HUD and by the gate lamps. Tap the single gate
 * offer at the console to set that gate; a surge then runs hands-free down
 * the matching chute. A wrong gate costs 10 s, a stalled surge costs 10 s.
 * Ride 4 surges to the basin in 4 minutes for PAY.big. Raft, gate, water
 * patch and blip are the only moving pieces; surge logic runs at 1 Hz.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';

const CX = 250, CZ = -960;
const NEAR = 300;
const WATER = 28, CREST = WATER + 4;
const LEFT_X = 236, RIGHT_X = 264;
const TOP_Z = -954, STEP_Z = 18, SURGES = 4, DURATION = 240;
const WINDOW = 15, SLIDE_T = 2.6, PENALTY = 10;

export class DamSpillwaySlide implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // gate, raft, water patch: run only
  private ring: InstHandle;
  private gate!: THREE.Mesh;
  private gateMat = mats.unique({ color: 0x6d7278, roughness: 0.5, metalness: 0.6 });
  private raft!: THREE.Group;
  private water!: THREE.Mesh;
  private waterMat = mats.uniqueBasic({ color: 0x3fb8e8, transparent: true, opacity: 0.25, depthWrite: false });
  private lampL!: THREE.Mesh;
  private lampR!: THREE.Mesh;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 10 };
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private active = false;
  private surges = 0;
  private gateSide: 'L' | 'R' = 'L';
  private needed: 'L' | 'R' = 'L';
  private endsAt = 0;
  private windowLeft = WINDOW;
  private sliding = 0; // seconds left in current slide animation
  private slideFrom = new THREE.Vector3();
  private slideTo = new THREE.Vector3();
  private wrongPenalized = false;
  private touched = false;
  private acc = 0;
  private prevH = -1;
  private wins = 0;

  constructor(private game: Game) {
    (game as any).damSpillwaySlide = this;
    this.group.name = 'dam-spillway-slide';
    this.runGroup.name = 'dam-spillway-slide-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: CREST + 0.08, z: CZ + 8, scale: 3, color: 0x35e0ff, owner: this.group });
    this.ring.setVisible(false); // run only
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aee9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud?.region?.('bc')?.appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'dam-slide', name: 'DAM SLIDE', glyph: 'W', bg: '#1a6a8a',
        rows: () => [
          { t: 'Dam Spillway Slide', s: this.active ? `${this.surges}/4 surges - ${Math.max(0, Math.ceil(this.endsAt - this.game.time))}s left` : 'Dam 10:00-18:00 at 250, -960', c: '#35e0ff' },
          { t: this.active ? 'Set the gate' : 'Ride the dam', s: this.active ? `Needed ${this.needed === 'L' ? 'LEFT' : 'RIGHT'} - finish ${PAY.big} dollars` : `4 surges, finish ${PAY.big} dollars`, act: () => this.active ? this.toggleGate() : this.start() },
        ],
      });
    }
  }

  busy() { return this.active; }

  private ground(x: number, z: number): number {
    try { const y = this.game.city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 12;
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 10 && h < 18;
  }

  private build() {
    const concrete: THREE.BufferGeometry[] = [], steel: THREE.BufferGeometry[] = [], wood: THREE.BufferGeometry[] = [];
    const add = (list: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number) => {
      const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed(); g.translate(x, y, z); list.push(g);
    };
    // Dam wall (south face) + crest deck slab, built once, merged per material.
    add(concrete, CX, WATER - 4, CZ, 72, 12, 4);
    add(concrete, CX, CREST - 0.25, CZ, 72, 0.5, 12);
    add(concrete, CX, WATER + 1, CZ + 4, 72, 2, 3);
    // Two chute side walls running south from the face.
    for (const x of [LEFT_X, RIGHT_X]) {
      add(concrete, x - 3.2, WATER - 2, CZ + 12, 1.2, 6, STEP_Z * SURGES + 6);
      add(concrete, x + 3.2, WATER - 2, CZ + 12, 1.2, 6, STEP_Z * SURGES + 6);
    }
    // Basin lip + control plinth under the console.
    add(concrete, CX, 10.5, CZ + STEP_Z * SURGES + 4, 40, 2, 4);
    add(concrete, CX, CREST - 0.4, CZ + 8, 3, 0.8, 2.4);
    // Console frame + beacon mast.
    add(steel, CX, CREST + 1.2, CZ + 8, 0.25, 2.4, 0.25);
    add(steel, CX + 1.4, CREST + 1.2, CZ + 8, 0.25, 2.4, 0.25);
    add(steel, CX + 0.7, CREST + 2.5, CZ + 8, 3, 0.3, 1.4);
    add(steel, LEFT_X, CREST - 1, CZ + 2, 0.4, 6, 0.4);
    add(steel, RIGHT_X, CREST - 1, CZ + 2, 0.4, 6, 0.4);
    add(wood, CX - 6, CREST + 0.15, CZ + 8, 2.4, 0.3, 1.2);
    add(wood, CX + 6, CREST + 0.15, CZ + 8, 2.4, 0.3, 1.2);
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
      if (!geo) return; this.myGeos.push(geo);
      const m = new THREE.Mesh(geo, mat); m.castShadow = false; m.receiveShadow = true;
      m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m);
    };
    mk(concrete, mats.std({ color: 0xb9b4a8, roughness: 0.9 })); // Greystone Dam concrete (RuralWorld)
    mk(steel, mats.std({ color: 0x4a5058, roughness: 0.4, metalness: 0.7 }));
    mk(wood, mats.look('wood'));
    // The one gate mesh: slides across the closed chute, colour = active gate.
    const gateGeo = new THREE.BoxGeometry(6, 5.4, 0.8); this.myGeos.push(gateGeo);
    this.gate = new THREE.Mesh(gateGeo, this.gateMat);
    this.gate.position.set(RIGHT_X, CREST - 2.6, CZ + 1); this.gate.castShadow = false;
    this.runGroup.add(this.gate);
    // Gate lamp posts (single small meshes, re-coloured in place).
    const lampGeo = new THREE.SphereGeometry(0.35, 8, 6); this.myGeos.push(lampGeo);
    this.lampL = new THREE.Mesh(lampGeo, mats.uniqueBasic({ color: 0x888888 }));
    this.lampL.position.set(LEFT_X, CREST + 0.8, CZ + 1); this.group.add(this.lampL);
    this.lampR = new THREE.Mesh(lampGeo, mats.uniqueBasic({ color: 0x888888 }));
    this.lampR.position.set(RIGHT_X, CREST + 0.8, CZ + 1); this.group.add(this.lampR);
    // The one raft: hull + rim + seat, merged, moved by position only.
    const raftParts: THREE.BufferGeometry[] = [];
    const rp = (x: number, y: number, z: number, sx: number, sy: number, sz: number) => {
      const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed(); g.translate(x, y, z); raftParts.push(g);
    };
    rp(0, 0.25, 0, 3.2, 0.5, 2.2); rp(-1.6, 0.55, 0, 0.3, 0.6, 2.2); rp(1.6, 0.55, 0, 0.3, 0.6, 2.2);
    rp(0, 0.55, -1.1, 3.2, 0.6, 0.3); rp(0, 0.55, 1.1, 3.2, 0.6, 0.3);
    rp(0, 0.8, 0, 1.2, 0.25, 1.2);
    const raftGeo = mergeGeometries(raftParts, false); raftParts.forEach((g) => g.dispose());
    if (raftGeo) {
      this.myGeos.push(raftGeo);
      this.raft = new THREE.Group();
      const hull = new THREE.Mesh(raftGeo, mats.std({ color: 0xe8641f, roughness: 0.6 }));
      hull.castShadow = false; this.raft.add(hull);
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(3.3, 0.12, 0.4), mats.basic({ color: 0xffffff }));
      this.myGeos.push(stripe.geometry); stripe.position.y = 0.55; this.raft.add(stripe);
      this.raft.position.set(CX, CREST - 0.4, TOP_Z); this.runGroup.add(this.raft);
    }
    // The one water patch: a bright sheet along the last fired chute.
    const waterGeo = new THREE.PlaneGeometry(5.4, STEP_Z + 4); waterGeo.rotateX(-Math.PI / 2); this.myGeos.push(waterGeo);
    this.water = new THREE.Mesh(waterGeo, this.waterMat);
    this.water.position.set(CX, CREST - 0.7, TOP_Z + STEP_Z / 2); this.water.visible = false;
    this.runGroup.add(this.water);
    // No-run visitor sees only the dam-coloured chute walls, the gate console
    // and the two dim gate lamps; one lamp per gate, no gantry or neon.
    props.add(this.group, 'sign', { x: CX, y: CREST + 0.2, z: CZ + 8, text: 'DAM SLIDE', color: 0x6b4a2e });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud?.toast('DAM CLOSED', 'Spillway slide runs 10:00-18:00'); return; }
    this.active = true; this.surges = 0; this.endsAt = this.game.time + DURATION;
    this.gateSide = 'L'; this.needed = Math.random() < 0.5 ? 'L' : 'R';
    this.windowLeft = WINDOW; this.wrongPenalized = false; this.touched = false; this.sliding = 0;
    if (this.raft) this.raft.position.set(CX, CREST - 0.4, TOP_Z);
    this.water.visible = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'dam-spillway-slide', text: 'Ride 4 surges to the basin' });
    this.game.hud?.toast('SPILLWAY LIVE', `4 surges, finish pays ${PAY.big} dollars`);
  }

  private stop(ok: boolean) {
    if (!this.active) return;
    this.active = false; this.sliding = 0;
    if (this.raft) this.raft.position.set(CX, CREST - 0.4, TOP_Z);
    this.water.visible = false;
    if (ok) { this.wins++; this.game.hud?.toast('BASIN REACHED', `+${PAY.big} dollars`); }
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'dam-spillway-slide' });
    this.setHud('');
  }

  private toggleGate() {
    if (!this.active) return;
    this.touched = true;
    this.gateSide = this.gateSide === 'L' ? 'R' : 'L';
    if (this.gateSide !== this.needed && !this.wrongPenalized) {
      this.wrongPenalized = true;
      this.endsAt -= PENALTY;
      this.game.hud?.toast('WRONG GATE', `-${PENALTY}s - current wants ${this.needed === 'L' ? 'LEFT' : 'RIGHT'}`);
    } else if (this.gateSide === this.needed) {
      this.game.hud?.toast('GATE SET', `Surge ${this.surges + 1} - ${this.needed === 'L' ? 'LEFT' : 'RIGHT'}`);
    }
  }

  private fireSurge() {
    const fromX = this.raft ? this.raft.position.x : CX;
    const fromZ = this.raft ? this.raft.position.z : TOP_Z;
    const fromY = this.raft ? this.raft.position.y : CREST - 0.4;
    const toX = this.needed === 'L' ? LEFT_X : RIGHT_X;
    const toZ = TOP_Z + STEP_Z * (this.surges + 1);
    const toY = Math.max(11, Math.min(CREST - 0.4 - (this.surges + 1) * 4.2, this.ground(toX, toZ) + 1.2));
    this.slideFrom.set(fromX, fromY, fromZ); this.slideTo.set(toX, toY, toZ);
    this.sliding = SLIDE_T;
    this.surges++;
    this.water.position.set(toX, Math.max(toY + 0.5, CREST - 4 - this.surges * 3), (fromZ + toZ) / 2);
    this.water.visible = true;
    this.needed = Math.random() < 0.5 ? 'L' : 'R';
    this.gateSide = 'L'; this.wrongPenalized = false; this.touched = false; this.windowLeft = WINDOW;
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(toX, CREST, toZ) });
    if (this.surges >= SURGES) { this.stop(true); return; }
    this.game.hud?.toast(`SURGE ${this.surges}/4`, `Next wants ${this.needed === 'L' ? 'LEFT' : 'RIGHT'}`);
  }

  private hzCheck() {
    if (!this.active) return;
    if (this.sliding > 0) return;
    if (this.game.time >= this.endsAt) { this.stop(false); this.game.hud?.toast('TIME UP', `${this.surges} of 4 surges`); return; }
    this.windowLeft -= 1;
    if (this.touched && this.gateSide === this.needed) { this.fireSurge(); return; }
    if (this.windowLeft <= 0) {
      this.endsAt -= PENALTY; this.windowLeft = WINDOW; this.wrongPenalized = false;
      this.game.hud?.toast('SURGE STALLED', `-${PENALTY}s - set ${this.needed === 'L' ? 'LEFT' : 'RIGHT'}`);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.runGroup.visible = this.active;
    this.ring.setVisible(this.active);
    // Gate slides to cover the closed chute; lamps show which gate the current wants.
    const wantX = this.gateSide === 'L' ? RIGHT_X : LEFT_X;
    this.gate.position.x += (wantX - this.gate.position.x) * Math.min(1, d * 6);
    (this.lampL.material as THREE.MeshBasicMaterial).color.setHex(this.active ? (this.needed === 'L' ? 0x3cdc5a : 0x2a2a2a) : 0x333333);
    (this.lampR.material as THREE.MeshBasicMaterial).color.setHex(this.active ? (this.needed === 'R' ? 0x3cdc5a : 0x2a2a2a) : 0x333333);
    this.gateMat.color.setHex(this.gateSide === 'L' ? 0x6d7278 : 0x8a5a36);
    if (this.raft) {
      if (this.sliding > 0) {
        this.sliding -= d;
        const k = 1 - Math.max(0, this.sliding) / SLIDE_T;
        this.raft.position.lerpVectors(this.slideFrom, this.slideTo, k * k * (3 - 2 * k));
        this.raft.rotation.z = Math.sin(this.game.time * 9) * 0.04;
        this.waterMat.opacity = 0.55;
      } else {
        this.raft.position.y += Math.sin(this.game.time * 2.2) * 0.006;
        this.waterMat.opacity = Math.max(0.2, this.waterMat.opacity - d * 0.4);
      }
    }
    if (this.active) this.game.frameBlips.push(this.blip);
    else if (this.open()) { this.blip.x = CX; this.blip.z = CZ + 8; this.game.frameBlips.push(this.blip); }
    // Gate console offer: one offer, tap / E toggles the gate (or starts a run).
    const p = this.game.player?.position;
    if (p && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - (CZ + 8)) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'dam-spillway-slide', x: CX, y: CREST + 1, z: CZ + 8, r: 4, priority: 3,
        label: this.active ? `Gate ${this.gateSide === 'L' ? 'LEFT' : 'RIGHT'} - wants ${this.needed === 'L' ? 'LEFT' : 'RIGHT'}` : `Ride the spillway - ${PAY.big} dollars`,
        act: () => (this.active ? this.toggleGate() : this.start()),
      });
    }
    if (this.active) {
      const left = Math.max(0, Math.ceil(this.endsAt - this.game.time));
      this.setHud(`SLIDE ${this.surges}/4 - gate ${this.needed === 'L' ? 'LEFT' : 'RIGHT'} - ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left`);
    } else this.setHud(this.open() && p && (p.x - CX) ** 2 + (p.z - (CZ + 8)) ** 2 < 400 ? 'Spillway slide - 4 surges to the basin' : '');
    // 1 Hz surge / timeout logic.
    this.acc += d;
    if (this.acc >= 1) { this.acc = 0; this.hzCheck(); }
    this.prevH = this.game.gfx.timeOfDay;
  }

  debug() {
    return { active: this.active, visible: this.group.visible, surges: this.surges, gate: this.gateSide, needed: this.needed, open: this.open(), wins: this.wins, prevH: this.prevH };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.gateMat.dispose(); this.waterMat.dispose();
    (this.lampL?.material as THREE.Material | undefined)?.dispose();
    (this.lampR?.material as THREE.Material | undefined)?.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).damSpillwaySlide;
  }
}
