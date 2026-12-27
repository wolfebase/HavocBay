import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { Player } from '../entities/Player';
import { Plane, PLANE_DEFS, FM } from '../entities/Plane';
import type { PlaneId, Livery } from '../entities/PlaneModels';
import { craftUi } from './Boats';
import { SEA_Y } from '../entities/Boat';
import { terrainHeight, RUNWAY, HIGHWAY_Z, HIGHWAY_Y } from '../world/Layout';
import { IslandAirfield } from './IslandAirfield';
import { Parachute } from './Parachute';
import { AirportLife } from './AirportLife';

const _f = new THREE.Vector3(), _r = new THREE.Vector3(), _u = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _dir = new THREE.Vector3();
const clamp = THREE.MathUtils.clamp;
const wrapPi = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * Player-flyable fixed-wing aircraft: Kestrel (stunt prop), Pelican (twin-prop seaplane), Arrow (jet with nose cannon).
 * F near a plane = fly. W/S throttle, Arrow Up/Down (or mouse Y) pitch (Down = nose up), A/D (or mouse X) roll, Q/E rudder,
 * SPACE wheel brakes, SHIFT boost, LMB cannon (Arrow), F exit (bail out + parachute when airborne). Sets game.flying while aboard.
 * Also owns the Parachute/Skydive system and the airport's AI airliners (registered from here so Game.ts needs a single line).
 */
export class Planes implements System {
  planes: Plane[] = [];
  flying: Plane | null = null;
  private ui: ReturnType<typeof craftUi>;
  private prevCamDist = 6.5;
  private stick = { x: 0, y: 0 };
  private kbPitch = 0;
  private heading = 0;
  private cannon = { heat: 0, lock: false, t: 0, n: 0, side: 0 };
  private lowT = 0; private lowGrace = 0; private lowCd = 0; private scanT = 0; private canyon = false;
  private rollAcc = 0; private rollIdle = 0; private pitchAcc = 0; private pitchIdle = 0; private trickCd = 0;
  private idleT = new WeakMap<Plane, number>();

  constructor(private game: Game) {
    (game as any).planes = this;
    this.ui = craftUi(game);
    try { this.populate(); } catch (e) { console.warn('planes failed to spawn', e); }
    game.bus.on('playerDied', () => { if (this.flying) this.exit(this.flying, true); });
    try { game.systems.push(new Parachute(game), new AirportLife(game), new IslandAirfield(game)); } catch (e) { console.warn('parachute / airport life failed', e); }
  }

  /** effective airspace radius: the city disc (1000 m) joined with a 700 m corridor along the Fortuna Bridge out to Isla Fortuna */
  private airR(x: number, z: number): number {
    const ax = -410, az = 700, bx = -450, bz = 2050, dx = bx - ax, dz = bz - az;
    const t = clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz), 0, 1);
    const d = Math.hypot(x - (ax + dx * t), z - (az + dz * t));
    return Math.min(Math.hypot(x, z), 1000 + d - 700);
  }

  private lm(name: string) { return this.game.city.landmarks.find((l) => l.name === name)?.position; }

  private populate() {
    const g = this.game, c = g.city;
    const term = this.lm('Havoc Bay International') ?? new THREE.Vector3(833, 0, 200);
    // nudge a spot along z until no small prop (bins, cones, ...) is within 6 m
    const clear = (x: number, z: number) => { const st = Math.abs(x - RUNWAY.x) < 2 ? -8 : 8; for (let k = 0; k < 8; k++) { if (!c.props.some((p) => Math.hypot(p.position.x - x, p.position.z - (z + k * st)) < 6)) return z + k * st; } return z; };
    const add = (id: PlaneId, x: number, z: number, yaw: number, livery: Livery = 'red', y?: number) => { if (id !== 'pelican') z = clear(x, z); this.planes.push(new Plane(g, id, new THREE.Vector3(x, y ?? c.heightAt(x, z), z), yaw, livery)); };
    // apron next to the hangar (hangar sits ~200 m north of the terminal centre): both face north along the runway axis
    add('kestrel', term.x - 45, term.z - 170, -Math.PI / 2, 'red'); // noses point west, out toward the taxiway (x = runway + 63), not at the hangar
    add('arrow', term.x - 45, term.z - 125, -Math.PI / 2, 'white');
    // runway threshold (south end), lined up on the centre line
    add('kestrel', RUNWAY.x, RUNWAY.z1 - 30, Math.PI, 'yellow');
    // Isla Fortuna: Kestrel at the west threshold of the strip (heading east) + one by the hangar, Pelican moored off the north bluff
    const fs = (c as any).rural?.airstrips?.find((a: any) => /fortuna/i.test(a.name));
    if (fs) {
      { const tx = fs.x - fs.len / 2 + 30, ty = c.heightAt(tx, fs.z); this.planes.push(new Plane(g, 'kestrel', new THREE.Vector3(tx, ty, fs.z), fs.yaw ?? Math.PI / 2, 'white')); } // exactly on the centre line, nose along the strip axis
      add('kestrel', fs.x - 60, fs.z + fs.width / 2 + 10, Math.PI / 2, 'yellow');
      for (let r = 260; r < 900; r += 20) {
        let done = false;
        for (const a of [-1.2, -0.8, -1.6, -2.0, -0.4]) {
          const x = fs.x + Math.cos(a) * r, z = fs.z + Math.sin(a) * r;
          if (c.isWater(x, z) && SEA_Y - terrainHeight(x, z) >= 2.0 && c.isWater(x - 12, z) && c.isWater(x + 12, z) && c.isWater(x, z - 12) && c.isWater(x, z + 12)) { add('pelican', x, z, Math.PI / 2, 'white', SEA_Y); done = true; break; }
        }
        if (done) break;
      }
    }
    // seaplane moored west of the pier
    for (let z = 610; z < 1000; z += 3) {
      const x = 80;
      if (c.isWater(x, z) && SEA_Y - terrainHeight(x, z) >= 2.0 && c.isWater(x - 9, z) && c.isWater(x + 9, z)) { add('pelican', x, z, Math.PI, 'white', SEA_Y); break; }
    }
  }

  // ------------------------------------------------------------------ physics step
  fixedUpdate(dt: number) {
    const g = this.game, inp = g.input;
    for (const c of this.planes) {
      const flown = this.flying === c;
      if (flown && !g.dead) {
        const i = c.input;
        const kt = FM.INVERT_PITCH ? inp.axis('ArrowUp', 'ArrowDown') : inp.axis('ArrowDown', 'ArrowUp');
        this.kbPitch += clamp(kt - this.kbPitch, -(kt === 0 ? FM.KB_CENTER : FM.KB_RAMP * 2.2) * dt, (kt === 0 ? FM.KB_CENTER : FM.KB_RAMP) * dt);
        i.pitch = clamp(this.kbPitch + this.stick.y, -1, 1);
        i.bank = clamp(inp.axis('KeyA', 'KeyD') + this.stick.x, -1, 1);
        i.roll = inp.axis('ArrowLeft', 'ArrowRight');
        // airspace limit: beyond 1000 m from the city centre blend in an auto-bank toward it (fully in control by 1400 m)
        const rr = this.airR(c.position.x, c.position.z), ak = clamp((rr - 1000) / 400, 0, 1);
        if (ak > 0 && !c.grounded) {
          const err = wrapPi(Math.atan2(-c.position.x, -c.position.z) - c.yaw);
          i.bank = i.bank * (1 - ak) + clamp(-err * 2.5, -1, 1) * ak; i.roll *= 1 - ak;
        }
        i.yaw = inp.axis('KeyE', 'KeyQ');
        i.brake = inp.down('Space'); i.boost = inp.down('ShiftLeft');
        c.throttle = clamp(c.throttle + inp.axis('KeyS', 'KeyW') * 0.55 * dt, 0, 1);
      } else if (!flown) {
        const i = c.input; i.pitch = i.roll = i.bank = i.yaw = 0; i.brake = c.grounded; i.boost = false;
        c.throttle = Math.max(0, c.throttle - 0.4 * dt);
      }
      c.step(dt, flown);
    }
  }

  // ------------------------------------------------------------------ frame update
  update(dt: number) {
    const g = this.game, p = g.player, inp = g.input;
    let prompt = '';
    // mouse stick (read + swallow so the orbit camera does not also turn)
    if (this.flying && inp.locked) {
      this.stick.x += inp.mouseDX * FM.MOUSE_SENS; this.stick.y += inp.mouseDY * FM.MOUSE_SENS;
      inp.mouseDX = 0; inp.mouseDY = 0;
    }
    const decay = Math.exp(-1.6 * dt);
    this.stick.x = clamp(this.stick.x * decay, -1, 1); this.stick.y = clamp(this.stick.y * decay, -1, 1);

    for (const c of this.planes) {
      const flown = this.flying === c;
      c.animate(dt, flown);
      if (c.state === 'parked') {
        if (c.health <= 0) { this.destroy(c); continue; }
        if (!flown && c.position.y < -8) { this.reset(c); continue; }
        if (!flown) {
          // abandoned far from home and from the player: put it back after a while
          const away = c.position.distanceTo(c.home) > 150 && c.position.distanceTo(p.position) > 250;
          const t = away ? (this.idleT.get(c) ?? 0) + dt : 0;
          this.idleT.set(c, t);
          if (t > 60) { this.reset(c); continue; }
          if (!(g as any).flying && !p.vehicle && !g.dead && g.time - ((g as any).craftExitT ?? -9) > 0.35 && this.reach(c, p.position) && !g.nearestVehicle(4.2)) {
            prompt = `F — fly ${c.name}`;
            if (inp.pressed('KeyF')) { inp.consume('KeyF'); this.enter(c); }
          }
          if (c.position.distanceToSquared(p.position) < 400 * 400) g.frameBlips.push({ x: c.position.x, z: c.position.z, color: '#9ad1ff' });
        }
      } else if (c.state === 'wreck') {
        c.wreckT += dt;
        if (c.wreckT > FM.RESPAWN_S) this.reset(c);
      }
    }
    this.ui.setPrompt('plane', this.flying ? '' : prompt);
    if (this.flying) this.updateFlying(this.flying, dt); else this.ui.setHud('plane', '');
  }

  /** player within reach of the fuselage / wings (plane-local distance) */
  private reach(c: Plane, pos: THREE.Vector3) {
    _a.copy(pos).sub(c.position);
    const q = c.model.group.quaternion;
    _f.set(0, 0, 1).applyQuaternion(q); _f.y = 0; _f.normalize();
    _r.set(_f.z, 0, -_f.x);
    const lon = _a.dot(_f), lat = _a.dot(_r), half = c.def.exitX - 1.2;
    return Math.hypot(Math.max(0, Math.abs(lat) - half), Math.max(0, Math.abs(lon) - 3)) < 3.2 && Math.abs(_a.y) < 4 && c.state === 'parked';
  }

  /** Console test hook: put the player in an airborne (or ground) plane at a given state. kind = 'kestrel' | 'pelican' | 'arrow'. heading = atan2(fx,fz), speed m/s. */
  debugPlace(kind: PlaneId, x: number, y: number, z: number, heading = 0, speed = 40) {
    const g = this.game;
    if (this.flying) this.exit(this.flying, true);
    const c = this.planes.find((q) => q.def.id === kind && q.state === 'parked') ?? this.planes.find((q) => q.def.id === kind);
    if (!c) { console.warn('debugPlace: no such plane', kind); return null; }
    if (c.state !== 'parked') { c.removeBody(); c.state = 'parked'; c.spawn(); }
    c.health = c.maxHealth;
    c.body.setTranslation({ x, y, z }, true);
    c.body.setRotation({ x: 0, y: Math.sin(heading / 2), z: 0, w: Math.cos(heading / 2) }, true);
    c.body.setLinvel({ x: Math.sin(heading) * speed, y: 0, z: Math.cos(heading) * speed }, true);
    c.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    c.throttle = speed > 8 ? 0.8 : 0; c.holdHdg = heading;
    c.sync?.();
    this.enter(c);
    g.camYaw = heading + Math.PI;
    return c;
  }

  private enter(c: Plane) {
    const g = this.game, p = g.player;
    this.flying = c;
    (g as any).flying = c;
    p.body.setEnabled(false);
    p.mesh.visible = false;
    c.wake();
    this.prevCamDist = g.camDist;
    g.camDist = c.def.camDist;
    this.heading = c.yaw;
    g.camYaw = this.heading + Math.PI;
    this.stick.x = this.stick.y = 0;
    this.lowT = this.lowGrace = 0; this.rollAcc = this.pitchAcc = 0; this.cannon.heat = 0; this.cannon.lock = false;
    c.input.pitch = c.input.roll = c.input.bank = c.input.yaw = 0;
    g.hud.toast(c.name.toUpperCase(), 'W/S throttle · ↑/↓ or mouse pitch · A/D bank · ←/→ barrel roll · Q/E rudder · SPACE brake · SHIFT boost' + (c.def.cannon ? ' · LMB cannon' : '') + ' · F exit', 7);
  }

  private updateFlying(c: Plane, dt: number) {
    const g = this.game, p = g.player, inp = g.input, d = c.def;
    // keep the (hidden, disabled) player glued to the airframe so camera, police AI and audio follow
    p.position.copy(c.position);
    p.mesh.visible = false;
    p.body.setTranslation({ x: c.position.x, y: c.position.y + Player.HALF_H + Player.RADIUS, z: c.position.z }, false);
    p.velocity.set(0, 0, 0);
    const w = (g as any).weapons; if (w) w.cd = Math.max(w.cd ?? 0, 0.2);
    // chase camera: yaw follows heading, pitch follows the nose a little
    _f.set(0, 0, 1).applyQuaternion(c.model.group.quaternion);
    if (Math.hypot(_f.x, _f.z) > 0.35) this.heading = Math.atan2(_f.x, _f.z);
    g.camYaw += wrapPi(this.heading + Math.PI - g.camYaw) * Math.min(1, 3.2 * dt);
    g.camPitch += (clamp(0.2 - c.euler.pitch * 0.45, -0.3, 1.0) - g.camPitch) * Math.min(1, 2.5 * dt);
    if (c.stall > 0.1) g.shake = Math.max(g.shake, 0.01 + c.stall * 0.02);
    // HUD
    const alt = Math.max(0, c.position.y - Math.max(g.city.heightAt(c.position.x, c.position.z), g.city.isWater(c.position.x, c.position.z) ? SEA_Y : -99));
    const hull = Math.max(0, Math.round(c.health));
    const thr = Math.round(c.throttle * 100);
    const gold = (s: string) => `<span style="color:#ffd45a">${s}</span>`;
    let html = `SPD ${gold((c.speed * 3.6).toFixed(0))} km/h &nbsp; ALT ${gold(alt.toFixed(0))} m<br>THR ${gold(String(thr))}% <span style="letter-spacing:0">${'█'.repeat(Math.round(thr / 10))}<span style="opacity:.25">${'█'.repeat(10 - Math.round(thr / 10))}</span></span><br>`;
    html += `V/S ${gold((c.vspeed >= 0 ? '+' : '') + c.vspeed.toFixed(1))} m/s &nbsp; HULL <span style="color:${hull < 35 ? '#ff5a4a' : '#9dff8a'}">${hull}%</span><br>`;
    html += c.grounded ? `<span style="color:#9dff8a">${c.onWater ? 'AFLOAT' : 'GEAR DOWN'}</span>` : `<span style="opacity:.6">AIRBORNE</span>`;
    if (c.grounded && !c.onWater && c.airspeed >= d.vs * 1.0 && c.throttle > 0.3) html += ` &nbsp; <span style="color:#7dff9a;opacity:${Math.floor(g.time * 4) % 2 ? 1 : 0.45}">ROTATE ▼ PULL BACK</span>`;
    if (c.stall > 0.15 && Math.floor(g.time * 6) % 2 === 0) html += ` &nbsp; <span style="color:#ff4a3a">STALL</span>`;
    if (d.cannon) html += `<br>GUN <span style="color:${this.cannon.lock ? '#ff5a4a' : '#9dd0ff'}">${this.cannon.lock ? 'OVERHEAT' : Math.round((1 - this.cannon.heat) * 100) + '%'}</span>`;
    this.ui.setHud('plane', html);
    this.ui.setPrompt('airspace', this.airR(c.position.x, c.position.z) > 1000 && Math.floor(g.time * 3) % 2 === 0 ? 'TURN BACK — LEAVING HAVOC BAY AIRSPACE' : '');
    if (g.dead) { this.exit(c, true); return; }
    this.cannonUpdate(c, dt);
    this.stunts(c, dt, alt);
    if (inp.pressed('KeyF')) this.exit(c, false);
  }

  // ------------------------------------------------------------------ exit / bail
  exit(c: Plane, force: boolean, lift = 2.7) {
    const g = this.game, p = g.player;
    if (this.flying !== c) return;
    const q = c.model.group.quaternion;
    _f.set(0, 0, 1).applyQuaternion(q); _r.set(-1, 0, 0).applyQuaternion(q); _u.set(0, 1, 0).applyQuaternion(q);
    const lv = c.body.linvel();
    const agl = c.position.y - Math.max(g.city.heightAt(c.position.x, c.position.z), g.city.isWater(c.position.x, c.position.z) ? SEA_Y : -99);
    const low = c.grounded || agl < 4;
    const onGround = low && c.speed < 14;
    if (low && !onGround && !force) { g.hud.toast('TOO FAST', 'slow down below 50 km/h to get out', 1.5); return; }
    let px: number, py: number, pz: number, bail = false;
    if (onGround) {
      _dir.copy(_r); _dir.y = 0; _dir.normalize();
      px = c.position.x + _dir.x * c.def.exitX; pz = c.position.z + _dir.z * c.def.exitX;
      py = g.city.isWater(px, pz) ? c.position.y + 1.2 : Math.max(g.city.heightAt(px, pz), 0) + 0.1;
    } else {
      bail = true;
      px = c.position.x + _u.x * lift; py = c.position.y + _u.y * lift; pz = c.position.z + _u.z * lift;
    }
    p.body.setEnabled(true);
    p.body.setTranslation({ x: px, y: py + Player.HALF_H + Player.RADIUS + 0.05, z: pz }, true);
    p.position.set(px, py, pz);
    if (bail) p.velocity.set(lv.x * 0.8, lv.y * 0.8 + 2, lv.z * 0.8); else p.velocity.set(0, 0, 0);
    p.facing = Math.atan2(_f.x, _f.z);
    p.mesh.visible = true;
    this.flying = null;
    (g as any).flying = null;
    (g as any).craftExitT = g.time;
    g.camDist = this.prevCamDist;
    this.ui.setHud('plane', '');
    this.ui.setPrompt('airspace', '');
    c.input.pitch = c.input.roll = c.input.bank = c.input.yaw = 0;
    if (onGround) c.throttle = 0;
    if (bail) g.bus.emit('toast', { big: 'BAILED OUT', small: 'SPACE — parachute (auto-opens low)' });
  }

  // ------------------------------------------------------------------ crash / respawn
  private destroy(c: Plane) {
    const g = this.game;
    if (this.flying === c) this.exit(c, true, 7); // bail well clear of the fireball
    c.state = 'wreck'; c.wreckT = 0; c.throttle = 0; c.rpm = 0;
    c.char();
    const at = c.position.clone();
    const dmg = (g as any).damage;
    if (dmg?.explode) dmg.explode(at, 9, 1); else g.bus.emit('explosion', { position: at, radius: 9 });
    c.body.applyImpulse({ x: (Math.random() - 0.5) * 3000, y: 5000, z: (Math.random() - 0.5) * 3000 }, true);
    c.body.setAngularDamping(1.5); c.body.setLinearDamping(0.3);
    g.bus.emit('toast', { big: 'AIRCRAFT DESTROYED', small: c.name });
  }
  private reset(c: Plane) {
    if (this.flying === c) return;
    c.removeBody(); c.state = 'parked'; c.spawn();
  }

  // ------------------------------------------------------------------ nose cannon (Arrow)
  private cannonUpdate(c: Plane, dt: number) {
    const g = this.game, cn = this.cannon, inp = g.input;
    cn.heat = Math.max(0, cn.heat - 0.3 * dt);
    if (cn.lock && cn.heat < 0.45) cn.lock = false;
    if (!c.def.cannon || !inp.mouseDown[0] || cn.lock || !inp.locked || c.model.muzzles.length === 0) return;
    cn.t -= dt;
    let n = 0;
    while (cn.t <= 0 && n++ < 4) {
      cn.t += 1 / 18;
      cn.heat += 0.011;
      if (cn.heat >= 1) { cn.lock = true; break; }
      this.fireRound(c);
    }
  }

  private fireRound(c: Plane) {
    const g = this.game, cn = this.cannon;
    c.model.group.updateMatrixWorld(true);
    const mz = c.model.muzzles[cn.side++ % c.model.muzzles.length];
    const origin = _a.copy(mz).applyMatrix4(c.model.group.matrixWorld).clone();
    _f.set(0, 0, 1).applyQuaternion(c.model.group.quaternion);
    const dir = _dir.copy(_f); dir.x += (Math.random() - 0.5) * 0.008; dir.y += (Math.random() - 0.5) * 0.008; dir.z += (Math.random() - 0.5) * 0.008; dir.normalize();
    const max = 700;
    const ray = new RAPIER.Ray(origin, dir);
    const hit = g.world.castRay(ray, max, true, undefined, undefined, undefined, c.body);
    let dist = hit ? hit.timeOfImpact : max;
    let veh: any = hit ? g.vehicleByCollider.get(hit.collider.handle) : undefined, ped: any = null, target: any = null;
    const ph = (g as any).pedestrians?.hitscan?.(origin, dir, dist);
    if (ph && ph.dist < dist) { ped = ph.ped; dist = ph.dist; veh = undefined; }
    const th = (g as any).targets?.hitscan?.(origin, dir, dist);
    if (th && th.dist < dist) { target = th.target; ped = null; dist = th.dist; veh = undefined; }
    const at = (g as any).airTargets as { hitscan(o: THREE.Vector3, d: THREE.Vector3, m: number): { point: THREE.Vector3; dist: number; target: any } | null }[] | undefined;
    if (at) for (const t of at) { const ah = t.hitscan(origin, dir, dist); if (ah && ah.dist < dist) { target = ah.target; ped = null; veh = undefined; dist = ah.dist; } }
    const any = !!(hit || ph || th || target);
    const end = origin.clone().addScaledVector(dir, dist);
    const fx = (g as any).fx;
    if (target) target.damage(45, dir.clone());
    else if (ped) { (g as any).pedestrians?.damage?.(ped, 60, dir.clone()); fx?.emit?.('bloodPuff', end, { dir: dir.clone().negate() }); }
    else if (veh) {
      veh.health -= 14; (g as any).damage?.blamePlayer(veh);
      veh.body.applyImpulseAtPoint({ x: dir.x * 900, y: 0, z: dir.z * 900 }, end, true);
      fx?.emit?.('sparks', end, { dir: dir.clone().negate() });
      if (veh.kind === 'police') g.bus.emit('crime', { kind: 'shootCop', heat: 30, position: end });
      else if (veh.driver === 'ai') g.bus.emit('crime', { kind: 'shootCar', heat: 10, position: end });
    } else if (any) fx?.emit?.('bulletImpact', end, { dir: dir.clone().negate() });
    cn.n++;
    if (any && cn.n % 5 === 0 && dist > 25) {
      const dm = (g as any).damage;
      if (dm?.explode) dm.explode(end, 4.2, 0.4);
      (g as any).weapons?.blast?.(end, 5);
    }
    if (cn.n % 6 === 0) g.bus.emit('crime', { kind: 'gunfire', heat: g.wanted.level > 0 ? 3 : 8, position: origin });
    g.bus.emit('shot', { from: origin, to: end, weapon: 'smg', byPlayer: true, hit: any });
  }

  // ------------------------------------------------------------------ stunts
  private payout(amount: number, label: string) {
    const g = this.game;
    g.bus.emit('cash', { amount, reason: 'flight bonus' });
    g.bus.emit('toast', { big: `${label} +$${amount}`, small: 'flight bonus' });
  }

  private prevP = new THREE.Vector3(); private prevOk = false; private lmCd = 0;
  /** 'flew under the Fortuna Bridge' and 'threaded the Gemini sky-bridge gap': plane-plane crossing tests between frames */
  private landmarkStunts(c: Plane, air: boolean, dt: number) {
    const g = this.game, p = c.position, pv = this.prevP;
    if (this.prevOk && air && this.lmCd <= 0) {
      const bx = -410;
      if ((pv.x - bx) * (p.x - bx) < 0 && p.z > 890 && p.z < 1490) {
        const wl = g.city.waterLevel(p.x, p.z);
        if (wl !== null && p.y < 13.2 && p.y > wl + 0.8) { this.lmCd = 10; this.stuntEvent('bridge', 'UNDER THE FORTUNA BRIDGE', 600 + Math.round(c.speed * 4)); }
      }
      const gm = g.city.landmarks.find((l) => /gemini/i.test(l.name));
      const roof = (g.city as any).baseJumpRoofs?.find((r: any) => /gemini/i.test(r.name));
      if (roof && gm) {
        const sx = roof.x, sz = roof.z + 16, base = roof.roofY - 172;
        if ((pv.x - sx) * (p.x - sx) < 0 && Math.abs(p.z - sz) < 5.5 && p.y > base + 6 && p.y < base + 150) { this.lmCd = 10; this.stuntEvent('gemini', 'THREADED THE GEMINI GAP', 900 + Math.round(c.speed * 5)); }
      }
    }
    this.lmCd -= dt;
    pv.copy(p); this.prevOk = air;
  }

  private stuntEvent(kind: string, label: string, amount: number) {
    this.payout(amount, label);
    (this.game.bus as any).emit('planeStunt', { kind, amount });
    try { (this.game as any).stunts?.award?.(label, amount); } catch { /* optional */ }
  }

  private stunts(c: Plane, dt: number, alt: number) {
    const g = this.game;
    this.trickCd -= dt; this.lowCd -= dt;
    const air = !c.grounded && c.state === 'parked';
    // barrel rolls and loops: integrate commanded body rotation
    const w = c.wLocal;
    if (air && c.speed > 25 && alt > 12) {
      if (Math.abs(c.input.roll) > 0.3 && Math.abs(w.z) > 0.8) { this.rollAcc += w.z * dt; this.rollIdle = 0; } else if ((this.rollIdle += dt) > 1) this.rollAcc = 0;
      if (Math.abs(w.x) > 0.5 && c.input.pitch > 0.3 && w.x < 0) { this.pitchAcc += -w.x * dt; this.pitchIdle = 0; } else if ((this.pitchIdle += dt) > 1.2) this.pitchAcc = 0;
      if (Math.abs(this.rollAcc) > Math.PI * 2 * 0.93 && this.trickCd <= 0) { this.rollAcc = 0; this.trickCd = 1.5; this.payout(250, 'BARREL ROLL'); }
      if (this.pitchAcc > Math.PI * 2 * 0.93 && this.trickCd <= 0) { this.pitchAcc = 0; this.trickCd = 1.5; this.payout(400, 'LOOP'); }
    } else { this.rollAcc = this.pitchAcc = 0; }
    // low pass: under the Skyway deck, or through a canyon of towers, < 30 m up at > 150 km/h
    this.scanT -= dt;
    if (this.scanT <= 0) {
      this.scanT = 0.2;
      const x = c.position.x, y = c.position.y, z = c.position.z;
      let inC = false;
      if (Math.abs(z - HIGHWAY_Z) < 12 && x > -320 && x < 350 && y < HIGHWAY_Y - 1.2 && y > 1.5) inC = true;
      else if (alt < 30 && air) {
        _f.set(0, 0, 1).applyQuaternion(c.model.group.quaternion); _r.set(-1, 0, 0).applyQuaternion(c.model.group.quaternion);
        let l = false, r = false;
        for (const b of g.city.buildings) {
          if (b.h < alt + 10) continue;
          const dx = Math.max(Math.abs(b.x - x) - b.w / 2, 0), dz = Math.max(Math.abs(b.z - z) - b.d / 2, 0);
          if (dx > 30 || dz > 30 || Math.hypot(dx, dz) > 28) continue;
          const side = (b.x - x) * _r.x + (b.z - z) * _r.z;
          if (side > 0) r = true; else l = true;
          if (l && r) { inC = true; break; }
        }
      }
      this.canyon = inC;
    }
    this.landmarkStunts(c, air, dt);
    const ok = this.canyon && air && alt < 30 && c.speed > 41.7;
    if (ok) { this.lowT += dt; this.lowGrace = 0.6; } else if ((this.lowGrace -= dt) <= 0) this.lowT = 0;
    if (this.lowT > 3 && this.lowCd <= 0) { this.lowT = 0; this.lowCd = 8; this.payout(400 + Math.round(c.speed * 3.6), 'LOW PASS'); }
  }

  dispose() { for (const c of this.planes) c.dispose(); }
}
