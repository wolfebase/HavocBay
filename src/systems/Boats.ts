import * as THREE from 'three';
import { touchText } from '../ui/play/touchText';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { Boat, BOAT_DEFS, Wake, SEA_Y, waterHeight, waterLevelAt, bindWaterCity, bestYaw, seaDepth, runDepth } from '../entities/Boat';
import { terrainHeight } from '../world/Layout';
import { IslandMarine, avoidObstacles, inSlowZone } from './IslandMarine';
import { CharacterModel, MODELS, LOOKS } from '../entities/CharacterModel';
import { AUDIO } from '../audio/AudioEngine';
import type { LoopHandle } from '../audio/AudioEngine';

/** Shared prompt / readout panels for the custom enter-exit vehicles (boats, bikes). Several systems may set text; first non-empty wins. */
export function craftUi(game: Game) {
  let ui = (game as any).craftUi;
  if (ui) return ui as CraftUi;
  const root = document.getElementById('ui');
  const prompt = document.createElement('div');
  prompt.className = 'panel';
  prompt.id = 'craft-prompt';
  prompt.style.cssText = 'left:50%;bottom:160px;transform:translateX(-50%);font-size:24px;font-weight:700;background:rgba(0,0,0,.45);padding:6px 18px;border-radius:8px;opacity:0;transition:opacity .2s;pointer-events:none;';
  const hud = document.createElement('div');
  hud.className = 'panel';
  hud.id = 'craft-hud';
  hud.style.cssText = 'left:34px;bottom:34px;font-size:20px;font-weight:700;letter-spacing:2px;line-height:1.35;display:none;pointer-events:none;';
  root?.append(prompt, hud);
  const texts = new Map<string, string>();
  const huds = new Map<string, string>(), raw = new Map<string, string>();
  ui = {
    prompt, hud,
    setPrompt(id: string, t: string) {
      if (t !== raw.get(id)) { raw.set(id, t); texts.set(id, touchText(t)); }
      let s = ''; for (const v of texts.values()) if (v) { s = v; break; }
      if (prompt.textContent !== s) prompt.textContent = s;
      prompt.style.opacity = s && game.started ? '1' : '0';
    },
    setHud(id: string, html: string) {
      huds.set(id, html);
      let s = ''; for (const v of huds.values()) if (v) { s = v; break; }
      if (s) { if (hud.innerHTML !== s) hud.innerHTML = s; hud.style.display = 'block'; } else hud.style.display = 'none';
    },
  };
  (game as any).craftUi = ui;
  return ui as CraftUi;
}
export interface CraftUi { prompt: HTMLElement; hud: HTMLElement; setPrompt(id: string, t: string): void; setHud(id: string, html: string): void; }

/** Free land spot near (x,z) on a fixed collider whose top is above the water, or null. */
export function landSpot(game: Game, x: number, z: number): THREE.Vector3 | null {
  const hit = game.world.castRay(new RAPIER.Ray({ x, y: 9, z }, { x: 0, y: -1, z: 0 }), 20, true, undefined, undefined, undefined, undefined, (c) => { const b = c.parent(); return !b || b.isFixed(); });
  if (!hit) return null;
  const y = 9 - hit.timeOfImpact;
  return y > waterLevelAt(x, z) + 0.05 ? new THREE.Vector3(x, y, z) : null;
}

const ENGINE = AUDIO + 'oga/engine/engine_loop_1_0.wav';

/**
 * Drivable boats moored at the pier / marina / beach (+ a few AI cruisers). F near a boat to board, F to leave.
 * W/S throttle, A/D rudder, SPACE brake, SHIFT boost. Boarding sets game.flying (heli-style craft object) and game.boating.
 */
export class Boats implements System {
  boats: Boat[] = [];
  active: Boat | null = null;
  wake: Wake;
  private ui: ReturnType<typeof craftUi>;
  private loops = new Map<Boat, LoopHandle>();
  private loopRetry = 0;
  private prevCamDist = 6.5;
  private lastMouse = 0;
  private bowT = 0;
  private rider: CharacterModel | null = null;
  marine: IslandMarine | null = null;
  /** one instanced batch of tiny hull blobs standing in for every boat beyond FAR m */
  private imp: THREE.InstancedMesh;
  private impN = 0;
  private shadowOn = new WeakMap<Boat, boolean>();
  private rHold = 0;

  constructor(private game: Game) {
    bindWaterCity(game.city);
    (game as any).boats = this;
    (game as any).boating = null;
    this.ui = craftUi(game);
    this.wake = new Wake(game.gfx.scene);
    this.imp = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.9, 1), new THREE.MeshBasicMaterial({ color: 0xffffff }), 64);
    this.imp.frustumCulled = false; this.imp.count = 0; this.imp.castShadow = false;
    game.gfx.scene.add(this.imp);
    try { this.populate(); } catch (e) { console.warn('boats failed to spawn', e); }
    try { this.marine = new IslandMarine(game, this, craftUi); } catch (e) { console.warn('island marine failed', e); }
    game.bus.on('playerDied', () => { if (this.active) this.exit(true); });
  }

  /** first open-water spot at x scanning south from z0 with at least `depth` m of water */
  private waterSpot(x: number, z0: number, depth = 1.6): THREE.Vector3 | null {
    const c = this.game.city;
    for (let z = z0; z < z0 + 500; z += 3) if (c.isWater(x, z) && SEA_Y - terrainHeight(x, z) >= depth) return new THREE.Vector3(x, SEA_Y, z);
    return null;
  }

  private populate() {
    const D = (id: string) => BOAT_DEFS.find((d) => d.id === id)!;
    const moor: [string, number, number, number][] = [
      // def, x, scan-from z, min depth (yaw is chosen automatically: toward the deepest open water)
      ['speed-a', 126, 600, 2.6], ['speed-h', 104, 610, 2.6], ['speed-f', -40, 590, 2.4],
      ['tug-a', -625, 560, 2.5], ['fish', -527, 600, 2.5], ['row', -140, 590, 2.2],
    ];
    for (const [id, x, z0, depth] of moor) {
      const p = this.waterSpot(x, z0, depth);
      if (p) this.boats.push(new Boat(this.game, D(id), p, bestYaw(p.x, p.z)));
    }
    // wavejets: marina, beach, reservoir
    for (const [x, z0] of [[-622, 650], [-535, 645], [-100, 600], [60, 600]] as [number, number][]) {
      const p = this.waterSpot(x, z0, 1.8);
      if (p) this.boats.push(new Boat(this.game, D('wavejet'), p, bestYaw(p.x, p.z)));
    }
    this.populateReservoir(D);
    // AI cruisers in open bay
    const loops: [number, number, number, number, string][] = [[60, 850, 240, 60, 'speed-a'], [-230, 830, 120, 50, 'fish']];
    for (const [cx, cz, rx, rz, id] of loops) {
      const pts: THREE.Vector2[] = [];
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2, x = cx + Math.cos(a) * rx, z = cz + Math.sin(a) * rz;
        if (this.game.city.isWater(x, z) && SEA_Y - terrainHeight(x, z) > 3) pts.push(new THREE.Vector2(x, z));
      }
      if (pts.length < 4) continue;
      const home = new THREE.Vector3(pts[0].x, SEA_Y, pts[0].y);
      const b = new Boat(this.game, D(id), home, Math.atan2(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
      b.driver = 'ai'; b.ai = { pts, i: 1 };
      this.boats.push(b);
    }
  }

  /** Havoc Reservoir (level ~28): a runabout and a wavejet near the middle, if the water is deep enough there. */
  private populateReservoir(D: (id: string) => (typeof BOAT_DEFS)[number]) {
    const c = this.game.city;
    for (const [id, dx, dz] of [['speed-a', 0, 0], ['wavejet', 25, 15]] as [string, number, number][]) {
      for (let r = 0; r < 120; r += 12) {
        const x = 250 + dx + r * 0.7, z = -1080 + dz + r * 0.3, lvl = c.waterLevel?.(x, z);
        if (lvl == null || lvl < SEA_Y + 5 || lvl - c.heightAt(x, z) < 2.5) continue;
        this.boats.push(new Boat(this.game, D(id), new THREE.Vector3(x, lvl, z), 0.8 + dx * 0.01));
        break;
      }
    }
  }

  // ------------------------------------------------------------------ physics step
  fixedUpdate(dt: number) {
    const g = this.game, t = g.time;
    this.marine?.pre(dt);
    for (const b of this.boats) {
      if (b.ferry) continue; // kinematic, piloted by IslandMarine
      if (b.wreck) { b.input.throttle = 0; b.input.steer = 0; }
      else if (b === this.active) {
        const inp = g.input;
        if (g.dead) { b.input.throttle = 0; b.input.steer = 0; b.input.brake = true; }
        else {
          b.input.throttle = inp.axis('KeyS', 'KeyW'); b.input.steer = inp.axis('KeyA', 'KeyD');
          b.input.brake = inp.down('Space'); b.input.boost = inp.down('ShiftLeft');
        }
      } else if (b.ai && b.driver === 'ai') this.drive(b);
      else { b.input.throttle = 0; b.input.steer = 0; }
      this.marine?.pre1(b);
      b.fixedUpdate(dt, t);
    }
  }

  private drive(b: Boat) {
    const ai = b.ai!;
    const tgt = ai.pts[ai.i];
    const dx = tgt.x - b.position.x, dz = tgt.y - b.position.z;
    if (Math.hypot(dx, dz) < 30) ai.i = (ai.i + 1) % ai.pts.length;
    let err = Math.atan2(dx, dz) - b.yaw; err = Math.atan2(Math.sin(err), Math.cos(err));
    let steer = THREE.MathUtils.clamp(-err * 1.6, -1, 1), thr = Math.abs(err) > 1 ? 0.3 : 0.6;
    // shore avoidance: look 45 m ahead
    const ax = b.position.x + Math.sin(b.yaw) * 45, az = b.position.z + Math.cos(b.yaw) * 45;
    if (!this.game.city.isWater(ax, az) || SEA_Y - terrainHeight(ax, az) < 1.5) { steer = 1; thr = 0.25; }
    const av = avoidObstacles(b.position.x, b.position.z, b.yaw);
    if (av) { steer = av; thr = Math.min(thr, 0.35); }
    if (inSlowZone(b.position.x, b.position.z)) thr = Math.min(thr, 0.2);
    b.input.throttle = thr; b.input.steer = steer; b.input.brake = false; b.input.boost = false;
  }

  // ------------------------------------------------------------------ frame update
  update(dt: number) {
    const g = this.game, p = g.player, inp = g.input;
    const cam = g.gfx.camera.position;
    let prompt = '';
    for (const b of this.boats) {
      b.syncMesh(dt);
      this.lod(b, cam);
      this.fx(b, dt, cam);
      this.sound(b, cam);
      // health -> wreck
      if (!b.wreck && b.health <= 0) this.destroy(b);
      if (b.wreck) {
        b.wreckT += dt;
        if (b.wreckT < 28 && b.position.distanceToSquared(cam) < 120 * 120) {
          const fx = (g as any).fx;
          if (Math.random() < dt * 14) fx?.emit?.('fire', _a.set(b.position.x + (Math.random() - 0.5) * 2, b.position.y + 0.8, b.position.z + (Math.random() - 0.5) * 2), { intensity: 0.8 });
          if (Math.random() < dt * 10) fx?.emit?.('engineSmoke', _a.set(b.position.x, b.position.y + 1, b.position.z), { damage: 1 });
        }
        if (b.wreckT > 40) { b.root.visible = false; }
        if (b.wreckT > 70) b.reset();
      }
      // stuck on land and abandoned -> tow home
      if (b.ferry) { /* scripted */ } else {
      if (!b.driver && b.strandedT > 60 && b.position.distanceTo(p.position) > 60) b.reset();
      if (b.position.y < -6) b.reset(); }
      if (!this.active && !(g as any).flying && !p.vehicle && !g.dead && !b.wreck && !b.ferry && b.driver !== 'player' && g.time - ((g as any).craftExitT ?? -9) > 0.35) {
        const d = Math.hypot(b.position.x - p.position.x, b.position.z - p.position.z);
        if (d < Math.max(5.2, b.hl + 2.2) && Math.abs(b.position.y - p.position.y) < 4.5 && !g.nearestVehicle(4.2)) {
          prompt = `F — ${b.driver === 'ai' ? 'hijack' : 'drive'} ${b.def.name}`;
          if (inp.pressed('KeyF')) { inp.consume('KeyF'); this.enter(b); }
        }
      }
    }
    this.ui.setPrompt('boat', this.active ? '' : prompt);
    this.imp.count = this.impN; this.imp.instanceMatrix.needsUpdate = true;
    if (this.imp.instanceColor) this.imp.instanceColor.needsUpdate = true;
    this.impN = 0;
    this.wake.update(dt);
    this.marine?.update(dt);
    if (this.active) this.updateRide(dt);
  }

  /** distance management: real model within FAR, one shared impostor instance beyond; shadows only within 150 m */
  private lod(b: Boat, cam: THREE.Vector3) {
    if (b.root.userData.hbElem == null) b.root.userData.hbElem = b.hl * 2;
    if (b.wreck && b.wreckT > 40) return;
    const d2 = b.position.distanceToSquared(cam);
    const full = b === this.active || d2 < FAR * FAR;
    b.root.visible = full;
    if (!full && this.impN < 64) {
      const i = this.impN++;
      _e.set(0, b.yaw, 0); _q.setFromEuler(_e);
      _im.compose(_a.set(b.position.x, b.position.y + 0.2, b.position.z), _q, _sc.set(b.hw * 2, 1, b.hl * 2));
      this.imp.setMatrixAt(i, _im); this.imp.setColorAt(i, _col.setHex(b.def.style.hull));
    }
    const sh = full && d2 < 150 * 150;
    if (this.shadowOn.get(b) !== sh) {
      this.shadowOn.set(b, sh);
      b.root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m !== b.model.glass) m.castShadow = sh; });
    }
  }

  /** hold R while pinned: put the boat back in open water, facing clear water */
  private unstick(b: Boat) {
    const px = b.position.x, pz = b.position.z;
    for (let r = 14; r <= 160; r += 12) for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2, x = px + Math.sin(a) * r, z = pz + Math.cos(a) * r;
      if (!this.game.city.isWater(x, z) || Math.abs(waterLevelAt(x, z) - waterLevelAt(px, pz)) > 0.3 || seaDepth(x, z) < 3) continue;
      const yaw = bestYaw(x, z);
      if (runDepth(x, z, yaw, 40, 8) < 2) continue;
      b.body.setTranslation({ x, y: waterLevelAt(x, z) + 0.3, z }, true);
      b.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
      b.body.setLinvel({ x: 0, y: 0, z: 0 }, true); b.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      b.wedgedT = 0; b.strandedT = 0;
      this.game.camYaw = yaw + Math.PI;
      return true;
    }
    return false;
  }

  private fx(b: Boat, dt: number, cam: THREE.Vector3) {
    if (b.wreck || b.sub < 0.3) return;
    if (b.position.distanceToSquared(cam) > 150 * 150) return;
    const asp = Math.abs(b.speed), thr = b.driver ? Math.abs(b.input.throttle) : 0;
    const fx = (this.game as any).fx, t = this.game.time;
    b.fxT -= dt; b.sprayT -= dt; b.smokeT -= dt;
    const y = waterHeight(b.position.x, b.position.z, t);
    // prop wash at the stern, even when barely moving
    if (asp < 3) {
      if (thr > 0.2 && b.sprayT <= 0) {
        b.sprayT = 0.07;
        const st = b.local(0, 0, -b.hl - 0.3, _a); st.y = waterHeight(st.x, st.z, t);
        this.wake.spawn(st.x, st.y + 0.05, st.z, 1.1, 3, 0.55 * thr);
        fx?.emit('waterSplash', st, { intensity: 0.22 * thr });
      }
      return;
    }
    const yaw = b.yaw, rx = Math.cos(yaw), rz = -Math.sin(yaw); // local +X in world
    if (b.fxT <= 0) {
      b.fxT = 1;
      const st = b.local(0, 0, -b.hl * 0.95, _a), sx = st.x, sz = st.z;
      // V wake: centre foam + two arms that drift outward at tan(19.5deg) of boat speed (Kelvin wedge), ~6 s
      const jt = b.def.jet;
      const wid = jt ? 0.55 + b.hw * 0.35 : 1.2 + b.hw * 0.5;
      this.wake.spawn(sx, y + 0.05, sz, wid, jt ? 4 : 4.5, Math.min(1, asp / 12));
      // jets leave a narrow V (tight wedge, small blobs, ~4 s fade)
      const u = (jt ? 0.2 : 0.354) * asp, str = (jt ? 0.7 : 0.55) * Math.min(1, asp / 14), sz2 = jt ? 0.55 + asp * 0.015 : 1.0 + asp * 0.05;
      this.wake.spawn(sx + rx * b.hw * 0.6, y + 0.05, sz + rz * b.hw * 0.6, sz2, jt ? 4 : 6, str, rx * u, rz * u, jt ? 0.7 : 0.9);
      this.wake.spawn(sx - rx * b.hw * 0.6, y + 0.05, sz - rz * b.hw * 0.6, sz2, jt ? 4 : 6, str, -rx * u, -rz * u, jt ? 0.7 : 0.9);
      // bow wave: bright foam at the stem + along both flanks, scaled by speed
      const bow = b.local(0, 0, b.hl * 0.9, _a);
      this.wake.spawn(bow.x, y + 0.06, bow.z, 0.9 + asp * 0.09, 2.2, Math.min(1, asp / 10));
      for (const s of [-1, 1]) { const f = b.local(s * (b.hw * 0.85 + asp * 0.02), 0, b.hl * 0.55, _a); this.wake.spawn(f.x, y + 0.06, f.z, 0.7 + asp * 0.05, 2.2, Math.min(0.9, asp / 12)); }
    }
    if (b.sprayT <= 0 && fx) {
      b.sprayT = 0.05;
      const k = Math.min(0.9, 0.15 + asp / 35);
      for (const s of [-1, 1]) { const bow = b.local(s * b.hw * 0.55, 0, b.hl * 0.75, _a); bow.y = waterHeight(bow.x, bow.z, t); fx.emit('waterSplash', bow, { intensity: k }); }
      // rooster tail / prop wash behind the engine(s) under power
      if (asp > 5 && thr > 0.3) {
        const st = b.local(0, 0, -b.hl - 0.4, _a); st.y = waterHeight(st.x, st.z, t);
        const kk = (0.45 + b.planing * 0.9) * (b.def.jet ? 0.6 + Math.min(1.4, asp / 22) : 1);
        fx.emit('waterSplash', st, { intensity: kk }); fx.emit('waterSplash', st, { intensity: kk * 0.7 });
        if (b.def.jet && asp > 14) { st.y += 0.5; fx.emit('waterSplash', st, { intensity: kk * 0.9 }); fx.emit('waterSplash', st, { intensity: kk * 0.6 }); }
      }
    }
    // slamming the bow into a crest: big burst
    if (b.slam > 2.5 && asp > 6 && b.smokeT <= 0 && fx) {
      b.smokeT = 0.5;
      const bow = b.local(0, 0, b.hl * 0.8, _a); bow.y = waterHeight(bow.x, bow.z, t);
      const k = Math.min(2.4, 0.7 + b.slam * 0.25);
      fx.emit('waterSplash', bow, { intensity: k }); fx.emit('waterSplash', bow, { intensity: k * 0.8 });
      this.wake.spawn(bow.x, bow.y + 0.06, bow.z, 2.5 + k, 2, 1);
      this.game.bus.emit('splash', { position: bow.clone(), speed: Math.min(14, b.slam * 2) });
    }
  }

  private sound(b: Boat, cam: THREE.Vector3) {
    const eng = (this.game as any).audio?.eng;
    if (!eng) return;
    const on = !!b.driver && !b.wreck && b.position.distanceToSquared(cam) < 110 * 110;
    let l = this.loops.get(b);
    if (!on) { if (l) { l.stop(); this.loops.delete(b); } return; }
    if (!l || !l.alive) {
      if (this.game.time < this.loopRetry) return;
      l = eng.loop(ENGINE, { volume: 0.0, rate: 0.7, position: b.position, filter: 1800 }) as LoopHandle;
      if (!l.alive) { this.loopRetry = this.game.time + 1; return; }
      this.loops.set(b, l);
    }
    const th = Math.abs(b.input.throttle), sp = Math.min(1, Math.abs(b.speed) / b.def.top);
    l.setRate(0.55 + sp * 0.8 + th * 0.25);
    l.setVolume((b === this.active ? 0.5 : 0.28) * (0.35 + 0.65 * Math.max(th, sp)));
    l.setPosition(b.position);
  }

  private destroy(b: Boat) {
    const g = this.game;
    b.wreck = true; b.wreckT = 0; b.driver = null; b.ai = null;
    if (this.active === b) this.exit(true);
    const at = b.position.clone();
    const dmg = (g as any).damage;
    if (dmg?.explode) dmg.explode(at, 8, 1); else g.bus.emit('explosion', { position: at, radius: 8 });
    b.body.applyImpulse({ x: 0, y: b.def.mass * 4, z: 0 }, true);
  }

  // ------------------------------------------------------------------ ride
  private enter(b: Boat) {
    const g = this.game, p = g.player;
    this.active = b; b.driver = 'player'; b.ai = null;
    (g as any).flying = b; (g as any).boating = b;
    p.body.setEnabled(false);
    b.moored = false;
    if (b.def.jet) this.seatRider(b);
    this.prevCamDist = g.camDist; g.camDist = 5.5;
    g.camYaw = b.yaw + Math.PI;
    b.body.wakeUp();
    g.hud.toast(b.def.name.toUpperCase(), 'W/S throttle · A/D rudder · SPACE brake · SHIFT boost · F leave', 5);
  }

  private seatRider(b: Boat) {
    try {
      if (!this.rider) { const r = new CharacterModel(MODELS.man); r.applyLook(LOOKS.player); this.rider = r; }
      const r = this.rider;
      b.vis.add(r.object);
      r.object.position.set(0, b.def.seatY - 0.52, -0.3);
      r.object.rotation.set(0.4, 0, 0);
      r.object.visible = true;
      r.play(r.has('drive') ? 'drive' : 'sit', 0.1);
    } catch { this.rider = null; }
  }

  private unseatRider() {
    const r = this.rider; if (!r) return;
    r.object.removeFromParent(); r.object.visible = false;
  }

  private updateRide(dt: number) {
    const g = this.game, p = g.player, b = this.active!, inp = g.input;
    // player rides at the helm
    const seat = b.local(0, b.def.seatY, -b.hl * 0.1, _a);
    p.body.setTranslation({ x: seat.x, y: seat.y + 0.9, z: seat.z }, false);
    p.position.copy(seat);
    p.velocity.set(0, 0, 0); p.moveSpeed = 0; p.grounded = true; p.facing = b.yaw;
    const rid = b.def.jet && this.rider && this.rider.object.parent === b.vis ? this.rider : null;
    p.mesh.visible = !rid; p.mesh.position.copy(seat); p.mesh.rotation.y = b.yaw;
    if (rid) {
      rid.update(dt);
      // lean the body into the turn on top of the hull's own lean, hands forward on the bars
      rid.object.rotation.set(0.4 + Math.min(0.25, Math.abs(b.speed) / 120), 0, b.visLean * 0.45);
    }
    // camera: arrows look, auto-centre behind the boat when the mouse is idle
    g.camYaw += inp.axis('ArrowRight', 'ArrowLeft') * 1.9 * dt;
    g.camPitch = THREE.MathUtils.clamp(g.camPitch + inp.axis('ArrowUp', 'ArrowDown') * 1.0 * dt, -0.2, 1.2);
    if (inp.mouseDX || inp.mouseDY || inp.axis('ArrowRight', 'ArrowLeft')) this.lastMouse = g.time;
    if (g.time - this.lastMouse > 1.5 && Math.abs(b.speed) > 3) {
      let d = b.yaw + Math.PI - g.camYaw; d = Math.atan2(Math.sin(d), Math.cos(d));
      g.camYaw += d * Math.min(1, 2.5 * dt);
      g.camPitch += (0.22 - g.camPitch) * Math.min(1, 1.2 * dt);
    }
    const stuck = b.wedgedT > 3 || b.strandedT > 3;
    this.rHold = stuck && inp.down('KeyR') ? this.rHold + dt : 0;
    if (this.rHold > 1) { this.rHold = 0; if (!this.unstick(b)) g.hud.toast('NO OPEN WATER NEARBY', 'try reversing (S)', 2); }
    const hp = Math.max(0, Math.round((b.health / b.maxHealth) * 100));
    const beached = stuck && b.strandedT <= 8 ? `<br><span style="color:#ff9a4a">STUCK — hold S to reverse · hold R to reset</span>` : b.strandedT > 8 ? `<br><span style="color:#ff9a4a">BEACHED — hold S to reverse · R to reset${b.strandedT > 15 ? ' · F to get out' : ''}</span>` : '';
    this.ui.setHud('boat', `${b.def.name.toUpperCase()}<br>SPD <span style="color:#ffd45a">${Math.abs(b.speed * 3.6).toFixed(0)}</span> km/h<br>HULL <span style="color:${hp < 40 ? '#ff5a4a' : '#9dff8a'}">${hp}%</span>${beached}${this.marine?.zoneHud(b) ?? ''}`);
    if (b.speed > 10) g.shake = Math.max(g.shake, Math.min(0.01, b.speed * 0.0002));
    if (g.dead) { this.exit(true); return; }
    if (inp.pressed('KeyF')) this.exit(false);
  }

  exit(bail: boolean) {
    const g = this.game, p = g.player, b = this.active;
    if (!b) return;
    // find a landing spot: dock / beach / pier first, else the water beside the hull
    let spot: THREE.Vector3 | null = null;
    const sin = Math.sin(b.yaw), cos = Math.cos(b.yaw);
    outer: for (const r of [b.hw + 1.6, b.hw + 3.5, b.hw + 6, b.hw + 9]) for (const a of [Math.PI / 2, -Math.PI / 2, 0, Math.PI, 0.8, -0.8, 2.3, -2.3]) {
      const lx = Math.sin(a) * r, lz = Math.cos(a) * r * (r > b.hw + 2 ? 1.3 : 0.6);
      const s = landSpot(g, b.position.x + lx * cos + lz * sin, b.position.z - lx * sin + lz * cos);
      if (s) { spot = s; break outer; }
    }
    if (!spot) {
      const sp = b.local(b.hw + 1.4, 0, 0, _a);
      spot = _a.set(sp.x, waterLevelAt(sp.x, sp.z), sp.z);
    }
    this.unseatRider();
    p.body.setEnabled(true);
    p.body.setTranslation({ x: spot.x, y: spot.y + 0.9 + 0.1, z: spot.z }, true);
    p.velocity.set(0, 0, 0);
    p.position.copy(spot);
    p.mesh.visible = true;
    b.driver = null; b.input.throttle = 0; b.input.steer = 0; b.input.brake = true; b.input.boost = false;
    b.moored = !b.ferry && false;
    this.active = null;
    (g as any).flying = null; (g as any).boating = null; (g as any).craftExitT = g.time;
    g.camDist = this.prevCamDist;
    this.ui.setHud('boat', '');
    if (bail) g.shake += 0.05;
  }
}
const _a = new THREE.Vector3(), _e = new THREE.Euler(), _q = new THREE.Quaternion(), _im = new THREE.Matrix4(), _sc = new THREE.Vector3(), _col = new THREE.Color();
const FAR = 450;
