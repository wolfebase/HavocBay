/**
 * S331 — The Cable Car Heist. A heist on the S58 skyline gondolas: plan at a
 * street terminal (pick a getaway: parachute / zipline / balloon), ride a
 * gondola between hero towers, cut the power mid-air, grab gold bars from the
 * safe while a laser sweeps the cabin, then descend to the far roof and land
 * in the target ring. Tower positions and roof heights are read at runtime
 * from city.baseJumpRoofs — never hardcoded. One gondola InstancedMesh, one
 * gold-bar InstancedMesh, one laser LineSegments, one merged kit mesh.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { mergeGeos, tint } from '../world/Materials';

const TRAVEL = 90, DWELL = 4, SAG = 5.5, ANCHOR_H = 7.5, HANG = 5.5, MAX_DIST = 600;
const HAUL_TIME = 60, COOLDOWN_MS = 600000, MAX_BARS = 6;
const GOLD = 0xc9a227, CYAN = 0x22d8ff, MAGENTA = 0xff3aa8, DARK = 0x22262e, STEEL = 0x8a939c, GLASS = 0x9adfff, ROOF = 0x3a4149;

interface Roof { name: string; x: number; z: number; roofY: number }
interface Loop { a: Roof; b: Roof; ax: number; ay: number; az: number; bx: number; by: number; bz: number }
interface Station { loop: number; end: 0 | 1; roof: Roof; kx: number; kz: number }
interface Getaway { id: string; name: string; cost: number; descent: number; heat: number; desc: string }
const GETAWAYS: Getaway[] = [
  { id: 'parachute', name: 'PARACHUTE', cost: 200, descent: 6, heat: 100, desc: 'Slow, quiet. 6 s descent, +1 star.' },
  { id: 'zipline', name: 'ZIPLINE', cost: 350, descent: 3, heat: 200, desc: 'Fast and loud. 3 s descent, +2 stars.' },
  { id: 'balloon', name: 'HOT-AIR BALLOON', cost: 500, descent: 9, heat: 300, desc: 'Floaty and slow. 9 s descent, +3 stars.' },
];
type Phase = 'idle' | 'board' | 'cut' | 'haul' | 'descend';

const _m = new THREE.Matrix4(); const _q = new THREE.Quaternion(); const _e = new THREE.Euler();
const _p = new THREE.Vector3(); const _s = new THREE.Vector3(1, 1, 1);

export class CableHeist implements System {
  private built = false;
  private loops: Loop[] = [];
  private stations: Station[] = [];
  private group = new THREE.Group();
  private dummy = new THREE.Object3D();
  private gondola!: THREE.InstancedMesh;
  private gondMat!: THREE.MeshStandardMaterial;
  private bars!: THREE.InstancedMesh;
  private laser!: THREE.LineSegments;
  private laserPos = new Float32Array(6);
  private hint = document.createElement('div');
  private panel = document.createElement('div');
  private panelTitle = document.createElement('div');
  private panelBody = document.createElement('div');
  private objective = document.createElement('div');
  private phase: Phase = 'idle';
  private getaway: Getaway = GETAWAYS[0];
  private loopIdx = 0; private startEnd: 0 | 1 = 0;
  private u = 0; private dir: 1 | -1 = 1; private dwell = 0;
  private gx = 0; private gy = 0; private gz = 0; private yaw = 0;
  private aboard = false; private offsetX = 0; private laserX = 0; private laserDir = 1;
  private grabbed = 0; private haulTimer = 0; private cooldownUntil = 0;
  private fallT = 0; private fromX = 0; private fromY = 0; private fromZ = 0; private landX = 0; private landZ = 0; private landY = 0;
  private visible = false; private lastHint = ''; private lastObj = '';

  constructor(private game: Game) {
    (game as any).cableHeist = this;
    const ui = document.getElementById('ui') ?? document.body;
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c4;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    this.panel.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:440px;background:rgba(10,14,18,.96);border:1px solid #c9a227;border-radius:10px;padding:16px 18px;color:#ffe9c4;font-family:Rajdhani,sans-serif;z-index:40;display:none;box-shadow:0 0 34px rgba(201,162,39,.35)';
    this.panelTitle.style.cssText = 'font-size:24px;font-weight:800;letter-spacing:2px;text-align:center;margin-bottom:8px;color:#ffd76a';
    this.panelTitle.textContent = 'CABLE CAR HEIST — GETAWAY';
    this.panelBody.style.cssText = 'font-size:16px;line-height:1.5;text-align:center';
    const close = document.createElement('button');
    close.textContent = 'CANCEL';
    close.style.cssText = 'display:block;margin:12px auto 0;padding:7px 22px;background:#5a1016;color:#ffe9c4;border:1px solid #c9a227;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
    close.addEventListener('click', () => { this.panel.style.display = 'none'; });
    this.panel.append(this.panelTitle, this.panelBody, close); ui.appendChild(this.panel);
    this.objective.style.cssText = 'position:fixed;left:50%;top:110px;transform:translateX(-50%);font-family:"Bebas Neue",sans-serif;font-size:22px;letter-spacing:3px;color:#ffd76a;text-shadow:0 0 12px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    ui.append(this.hint, this.objective);
    this.tryBuild();
  }

  debug() {
    return {
      active: this.phase !== 'idle', visible: this.built && this.group.visible, phase: this.phase,
      haul: this.grabbed, bars: MAX_BARS, getaway: this.getaway.id, loop: this.loops[this.loopIdx]?.a.name ?? null,
      u: +this.u.toFixed(3), dwell: +this.dwell.toFixed(1), haulTimer: Math.max(0, Math.round(this.haulTimer)),
      cooldown: Math.max(0, Math.round((this.cooldownUntil - Date.now()) / 1000)),
      built: this.built, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private findRoof(re: RegExp): Roof | undefined {
    return (this.game.city.baseJumpRoofs ?? []).find((r) => re.test(r.name));
  }
  private onCooldown() { return Date.now() < this.cooldownUntil; }

  private tryBuild() {
    if (this.built) return;
    const spire = this.findRoof(/meridian/i), gemini = this.findRoof(/gemini/i);
    const lattice = this.findRoof(/lattice/i), helix = this.findRoof(/helix/i);
    if (!spire || !gemini || !lattice || !helix) return; // skyline not built yet; poll in update
    const mk = (a: Roof, b: Roof): Loop => ({ a, b, ax: a.x, ay: a.roofY + ANCHOR_H, az: a.z, bx: b.x, by: b.roofY + ANCHOR_H, bz: b.z });
    this.loops = [mk(spire, gemini), mk(lattice, helix)];
    this.stations = [];
    this.loops.forEach((l, li) => {
      for (const end of [0, 1] as const) {
        const roof = end === 0 ? l.a : l.b;
        const rx = Math.round(roof.x / 82) * 82, rz = Math.round(roof.z / 82) * 82;
        const offX = Math.abs(rx - roof.x), offZ = Math.abs(rz - roof.z);
        const kx = offX <= offZ ? rx + Math.sign(roof.x - rx) * 14 : roof.x;
        const kz = offX <= offZ ? roof.z : rz + Math.sign(roof.z - rz) * 14;
        this.stations.push({ loop: li, end, roof, kx, kz });
      }
    });
    this.buildMeshes();
    this.built = true;
  }

  private cablePoint(l: Loop, u: number, out: THREE.Vector3) {
    out.set(l.ax + (l.bx - l.ax) * u, l.ay + (l.by - l.ay) * u - SAG * 4 * u * (1 - u), l.az + (l.bz - l.az) * u);
    return out;
  }

  private buildMeshes() {
    this.group.name = 'cable-heist';
    this.game.gfx.scene.add(this.group);
    // gondola: one InstancedMesh (single reserve / heist car)
    const parts: THREE.BufferGeometry[] = [];
    parts.push(tint(new THREE.BoxGeometry(0.18, HANG, 0.18).translate(0, -HANG / 2, 0), STEEL));
    parts.push(tint(new THREE.BoxGeometry(2.6, 0.16, 3.6).translate(0, -HANG + 1.3, 0), STEEL));
    parts.push(tint(new THREE.BoxGeometry(2.4, 2.2, 3.2).translate(0, -HANG + 1.1, 0), DARK));
    parts.push(tint(new THREE.BoxGeometry(2.2, 1.35, 3.0).translate(0, -HANG + 1.25, 0), GLASS));
    parts.push(tint(new THREE.BoxGeometry(2.8, 0.18, 3.7).translate(0, -HANG + 2.3, 0), ROOF));
    for (const [sx, sz] of [[-1.1, -1.5], [1.1, -1.5], [-1.1, 1.5], [1.1, 1.5]] as const)
      parts.push(tint(new THREE.BoxGeometry(0.09, 2.2, 0.09).translate(sx, -HANG + 1.1, sz), (sx < 0) === (sz < 0) ? CYAN : MAGENTA));
    // two guards in the cabin corners (stand-up read via the cut toast + sway)
    for (const sx of [-0.85, 0.85]) {
      parts.push(tint(new THREE.CylinderGeometry(0.2, 0.27, 1.0, 8).translate(sx, -HANG + 0.5, -1.3), 0x1c2733));
      parts.push(tint(new THREE.SphereGeometry(0.17, 8, 6).translate(sx, -HANG + 1.15, -1.3), 0xe8b08a));
      parts.push(tint(new THREE.BoxGeometry(0.12, 0.5, 0.12).translate(sx, -HANG + 1.5, -1.3), 0x222222)); // baton
    }
    // gold safe on the cabin floor
    parts.push(tint(new THREE.BoxGeometry(0.9, 0.7, 0.6).translate(0, -HANG + 0.35, 1.2), GOLD));
    this.gondMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3, metalness: 0.5, emissive: 0xffffff, emissiveIntensity: 0.1 });
    this.gondola = new THREE.InstancedMesh(mergeGeos(parts, true), this.gondMat, 1);
    this.gondola.name = 'cable-heist-gondola'; this.gondola.frustumCulled = false;
    this.gondola.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.gondola);
    // gold bars: one InstancedMesh, cabin-local slots
    const barGeo = mergeGeos([tint(new THREE.BoxGeometry(0.55, 0.14, 0.22), GOLD), tint(new THREE.BoxGeometry(0.55, 0.08, 0.22).translate(0, 0.12, 0), 0xffe27a)], true);
    this.bars = new THREE.InstancedMesh(barGeo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3, metalness: 0.7, emissive: 0x664400, emissiveIntensity: 0.4 }), MAX_BARS);
    this.bars.name = 'cable-heist-bars'; this.bars.frustumCulled = false; this.bars.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.bars);
    // laser: one LineSegments draw, sweeping across the cabin
    const lgeo = new THREE.BufferGeometry();
    lgeo.setAttribute('position', new THREE.BufferAttribute(this.laserPos, 3));
    this.laser = new THREE.LineSegments(lgeo, new THREE.LineBasicMaterial({ color: 0xff2233, transparent: true, opacity: 0.95 }));
    this.laser.name = 'cable-heist-laser'; this.laser.frustumCulled = false; this.laser.visible = false;
    this.group.add(this.laser);
    // kit: landing rings on both ends of both loops + kiosk beacons (one merged mesh)
    const kit: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, c: number) => kit.push(tint(new THREE.BoxGeometry(w, h, d).translate(x, y, z), c));
    for (const l of this.loops) for (const r of [l.a, l.b]) {
      const ring = new THREE.TorusGeometry(20, 0.35, 6, 40).rotateX(Math.PI / 2).translate(r.x, r.roofY + 0.15, r.z);
      kit.push(tint(ring, 0xffd76a));
      box(r.x, r.roofY + 0.6, r.z, 0.4, 1.2, 0.4, CYAN);
    }
    for (const s of this.stations) {
      box(s.kx, 1.5, s.kz, 0.3, 3, 0.3, CYAN);
      box(s.kx, 3.1, s.kz, 1.2, 0.25, 1.2, MAGENTA);
    }
    const kitMesh = new THREE.Mesh(mergeGeos(kit, true), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.3, emissive: 0x332200, emissiveIntensity: 0.3 }));
    kitMesh.name = 'cable-heist-kit';
    this.group.add(kitMesh);
    this.hideBars();
  }

  private hideBars() {
    for (let i = 0; i < MAX_BARS; i++) { this.dummy.position.set(0, -999, 0); this.dummy.scale.setScalar(0.001); this.dummy.rotation.set(0, 0, 0); this.dummy.updateMatrix(); this.bars.setMatrixAt(i, this.dummy.matrix); }
    this.dummy.scale.setScalar(1);
    this.bars.instanceMatrix.needsUpdate = true;
  }

  private openMenu(s: Station) {
    this.panelBody.innerHTML = '';
    this.panelBody.appendChild(document.createTextNode(`Heist on the ${s.roof.name} line. Pick a getaway, then board the gondola.`));
    this.panelBody.appendChild(document.createElement('br'));
    for (const gw of GETAWAYS) {
      const b = document.createElement('button');
      b.textContent = `${gw.name} — ${gw.cost} dollars · ${gw.descent} s descent`;
      b.title = gw.desc;
      b.style.cssText = 'display:block;margin:8px auto 0;padding:8px 16px;background:#1f3a3a;color:#ffe9c4;border:1px solid #c9a227;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
      b.addEventListener('click', () => {
        if (this.game.player.cash < gw.cost) { this.game.bus.emit('toast', { big: 'TOO POOR', small: `You need ${gw.cost} dollars for the ${gw.name.toLowerCase()}` }); return; }
        this.game.bus.emit('cash', { amount: -gw.cost, reason: `cable heist getaway: ${gw.id}` });
        this.getaway = gw; this.loopIdx = s.loop; this.startEnd = s.end; this.grabbed = 0; this.aboard = false;
        this.panel.style.display = 'none';
        this.phase = 'board';
        this.game.bus.emit('mission', { kind: 'start', id: 'cable-heist', text: `Cable heist — ${gw.name}` });
        this.game.bus.emit('toast', { big: 'HEIST ON', small: `Board the gondola at ${s.roof.name}. Press E inside to cut the power.` });
      });
      this.panelBody.appendChild(b);
    }
    this.panel.style.display = 'block';
  }
  private loopFor(s: Station) { return this.loops[s.loop]; }

  private nearStation(p: THREE.Vector3): Station | null {
    for (const s of this.stations) if (Math.hypot(p.x - s.kx, p.z - s.kz) < 3.5 && p.y < 2.5) return s;
    return null;
  }
  private dwellingAtStart(): boolean {
    return this.dwell > 0 && ((this.startEnd === 0 && this.u === 0) || (this.startEnd === 1 && this.u === 1));
  }

  private board() {
    this.aboard = true; this.offsetX = 0;
    this.game.player.frozen = true; this.game.player.velocity.set(0, 0, 0);
    this.game.bus.emit('toast', { big: 'ABOARD', small: 'Press E to cut the power — best mid-air.' });
  }
  private cutPower() {
    this.phase = 'haul'; this.haulTimer = HAUL_TIME; this.grabbed = 0;
    this.gondMat.emissiveIntensity = 0;
    this.laser.visible = true;
    this.game.bus.emit('crime', { kind: 'cable-heist-cut', heat: this.getaway.heat, position: this.game.player.position.clone() });
    this.game.bus.emit('toast', { big: 'POWER CUT', small: 'Guards are standing! Grab gold bars — mind the laser. A/D to sidestep.' });
    this.game.shake += 0.12;
  }
  private end(success: boolean, full: boolean) {
    let amount = 0;
    if (success) {
      amount = full ? 800 + this.grabbed * 200 : Math.round((800 + this.grabbed * 200) / 2);
      this.game.bus.emit('cash', { amount, reason: 'cable car heist' });
      try { (this.game as any).missions?.progress?.addRespect(1); } catch { /* respect is a nicety */ }
    }
    this.game.bus.emit('mission', { kind: success ? 'pass' : 'fail', id: 'cable-heist', text: success ? `+$${amount}` : 'haul lost' });
    this.game.bus.emit('toast', { big: success ? (full ? 'LANDED IN THE RING' : 'BAILED ON FOOT') : 'CAUGHT MID-AIR', small: success ? `+$${amount} dollars. Next heist in 10 minutes.` : 'The gold is gone. Try again when you are ready.' });
    this.phase = 'idle'; this.aboard = false; this.grabbed = 0; this.laser.visible = false;
    this.gondMat.emissiveIntensity = 0.1;
    this.game.player.frozen = false; this.hideBars();
    if (success) this.cooldownUntil = Date.now() + COOLDOWN_MS;
  }
  private failCaught() {
    this.game.bus.emit('crime', { kind: 'cable-heist-caught', heat: 100, position: this.game.player.position.clone() });
    this.game.player.frozen = false;
    const spot = (this.game as any).civic?.respawnPoint?.('busted') as THREE.Vector3 | undefined;
    this.game.player.teleport(spot ?? new THREE.Vector3(101, 0.18, -141.2));
    this.end(false, false);
  }

  private localToWorld(lx: number, ly: number, lz: number, out: THREE.Vector3) {
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    out.set(this.gx + lx * c + lz * s, this.gy + ly, this.gz - lx * s + lz * c);
    return out;
  }

  update(dt: number) {
    if (!this.built) { this.tryBuild(); return; }
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const nearAny = this.stations.some((s) => Math.hypot(p.x - s.kx, p.z - s.kz) < MAX_DIST || Math.hypot(p.x - s.roof.x, p.z - s.roof.z) < MAX_DIST);
    this.visible = nearAny;
    if (!nearAny && this.phase === 'idle') { this.group.visible = false; this.setHint(''); this.setObj(''); return; }
    this.group.visible = true;
    // gondola motion: patrol always; the heist rides the same car (held during descent)
    if (this.phase !== 'descend' && this.dwell > 0) {
      this.dwell -= dt;
      if (this.dwell <= 0) this.dir = this.dir === 1 ? -1 : 1;
    } else if (this.phase !== 'descend') {
      this.u += this.dir * dt / TRAVEL;
      if (this.u >= 1) { this.u = 1; this.dwell = DWELL; this.dir = -1; }
      else if (this.u <= 0) { this.u = 0; this.dwell = DWELL; this.dir = 1; }
    }
    const l = this.loops[this.loopIdx];
    this.cablePoint(l, this.u, _p);
    this.gx = _p.x; this.gy = _p.y; this.gz = _p.z;
    this.yaw = Math.atan2(l.bx - l.ax, l.bz - l.az) + (this.dir < 0 ? Math.PI : 0);
    const sway = this.phase === 'haul' ? Math.sin(performance.now() / 90) * 0.06 : Math.sin(this.u * 9) * 0.01;
    this.dummy.position.set(this.gx, this.gy, this.gz);
    this.dummy.rotation.set(sway, this.yaw, 0);
    this.dummy.scale.set(1, 1, 1); this.dummy.updateMatrix();
    this.gondola.setMatrixAt(0, this.dummy.matrix);
    this.gondola.instanceMatrix.needsUpdate = true;
    this.gondMat.emissiveIntensity += ((this.phase === 'haul' ? 0 : g.gfx.night * 0.35) - this.gondMat.emissiveIntensity) * Math.min(1, dt * 4);

    // aboard: carry the player with the car; A/D sidesteps inside the cabin
    if (this.aboard) {
      this.offsetX = THREE.MathUtils.clamp(this.offsetX + ((g.input.down('KeyD') ? 1 : 0) - (g.input.down('KeyA') ? 1 : 0)) * dt * 2.2, -1.4, 1.4);
      this.localToWorld(this.offsetX, -HANG + 0.94, 0, _p);
      g.player.body.setTranslation({ x: _p.x, y: _p.y, z: _p.z }, true);
      g.player.velocity.set(0, 0, 0);
      g.player.facing = this.yaw;
    }
    // gold bars follow the cabin while hauling
    if (this.phase === 'haul') {
      for (let i = 0; i < MAX_BARS; i++) {
        const taken = i < this.grabbed;
        const lx = (i % 3 - 1) * 0.75, lz = Math.floor(i / 3) * 0.65 - 0.65;
        if (taken) { this.dummy.position.set(0, -999, 0); this.dummy.scale.setScalar(0.001); }
        else { this.localToWorld(lx, -HANG + 0.85, lz, _p); this.dummy.position.copy(_p); this.dummy.scale.setScalar(1); }
        this.dummy.rotation.set(0, this.yaw, 0); this.dummy.updateMatrix();
        this.bars.setMatrixAt(i, this.dummy.matrix);
      }
      this.bars.instanceMatrix.needsUpdate = true;
      this.laserX += this.laserDir * dt * 2.4;
      if (this.laserX > 1.6) { this.laserX = 1.6; this.laserDir = -1; } else if (this.laserX < -1.6) { this.laserX = -1.6; this.laserDir = 1; }
      this.localToWorld(this.laserX, -HANG + 0.05, -1.7, _p);
      this.laserPos[0] = _p.x; this.laserPos[1] = _p.y; this.laserPos[2] = _p.z;
      this.localToWorld(this.laserX, -HANG + 0.05, 1.7, _p);
      this.laserPos[3] = _p.x; this.laserPos[4] = _p.y; this.laserPos[5] = _p.z;
      (this.laser.geometry as THREE.BufferGeometry).attributes.position.needsUpdate = true;
    }

    let hint = '';
    const onFoot = !g.player.vehicle;
    if (this.phase === 'idle') {
      const s = nearAny ? this.nearStation(p) : null;
      if (s && onFoot) {
        hint = this.onCooldown() ? `HEIST ON COOL-DOWN — ${Math.ceil((this.cooldownUntil - Date.now()) / 1000)} s` : `E — Plan the cable car heist at ${s.roof.name}`;
        if (g.input.pressed('KeyE') && !this.onCooldown()) this.openMenu(s);
      }
    } else if (this.phase === 'board') {
      if (!this.aboard) {
        hint = this.dwellingAtStart() ? `E — Board the gondola to ${this.startEnd === 0 ? l.b.name : l.a.name}` : 'Wait for the gondola to dwell at the terminal';
        if (hint.startsWith('E —') && this.dwellingAtStart() && onFoot && g.input.pressed('KeyE')) this.board();
      } else {
        hint = `Riding to ${this.dir > 0 ? l.b.name : l.a.name} — E to cut the power`;
        if (g.input.pressed('KeyE')) this.cutPower();
      }
    } else if (this.phase === 'haul') {
      this.haulTimer -= dt;
      hint = `Grab bars ${this.grabbed}/${MAX_BARS} · ${Math.ceil(this.haulTimer)} s · A/D sidestep · E grab`;
      if (g.input.pressed('KeyE')) {
        if (Math.abs(this.offsetX - this.laserX) < 0.45) {
          if (this.grabbed > 0) { this.grabbed--; this.hideBars(); }
          g.bus.emit('toast', { big: 'LASER!', small: 'Grab reset. Sidestep with A/D.' }); g.shake += 0.08;
        } else if (this.grabbed < MAX_BARS) {
          this.grabbed++;
          (g as any).floaters?.spawn?.('GOLD BAR', p, '#ffd76a', 1.3);
          if (this.grabbed >= MAX_BARS) this.startDescend();
        }
      }
      if (this.phase === 'haul' && this.haulTimer <= 0) {
        if (this.grabbed >= 1) this.startDescend(); else this.failCaught();
      }
    } else if (this.phase === 'descend') {
      this.fallT += dt;
      const t = Math.min(1, this.fallT / this.getaway.descent);
      this.landX += ((g.input.down('KeyD') ? 1 : 0) - (g.input.down('KeyA') ? 1 : 0)) * dt * 6;
      this.landZ += ((g.input.down('KeyW') ? 1 : 0) - (g.input.down('KeyS') ? 1 : 0)) * dt * 6;
      const far = this.dir > 0 ? l.b : l.a;
      const k = t * t * (3 - 2 * t);
      g.player.body.setTranslation({ x: this.fromX + (this.landX - this.fromX) * k, y: this.fromY + (this.landY - this.fromY) * k, z: this.fromZ + (this.landZ - this.fromZ) * k }, true);
      g.player.velocity.set(0, 0, 0);
      hint = `Descending by ${this.getaway.name} — steer with A/D/W/S · E to bail (half pay) · ${Math.max(0, Math.ceil(this.getaway.descent - this.fallT))} s`;
      if (g.input.pressed('KeyE')) { g.player.teleport(new THREE.Vector3(this.landX, far.roofY + 2.2, this.landZ)); this.end(true, false); }
      else if (t >= 1) {
        g.player.teleport(new THREE.Vector3(this.landX, far.roofY + 2.2, this.landZ));
        this.end(true, Math.hypot(this.landX - far.x, this.landZ - far.z) <= 20);
      }
    }
    this.setHint(hint);
    const obj = this.phase === 'idle' ? '' : this.phase === 'board' ? 'CABLE HEIST — RIDE THE GONDOLA'
      : this.phase === 'haul' ? `HAUL — ${this.grabbed}/${MAX_BARS} BARS · ${Math.max(0, Math.ceil(this.haulTimer))} s`
      : `DESCEND — LAND IN THE GOLD RING ON ${this.dir > 0 ? l.b.name : l.a.name}`;
    this.setObj(obj);
    if (this.stations.some((s) => Math.hypot(p.x - s.kx, p.z - s.kz) < 150))
      for (const s of this.stations) if (Math.hypot(p.x - s.kx, p.z - s.kz) < 150) g.frameBlips.push({ x: s.kx, z: s.kz, color: '#ffd76a' });
  }

  private startDescend() {
    this.aboard = false; this.game.player.frozen = false;
    const far = this.dir > 0 ? this.loops[this.loopIdx].b : this.loops[this.loopIdx].a;
    this.fromX = this.gx; this.fromY = this.gy - HANG; this.fromZ = this.gz;
    this.landX = far.x + (Math.random() - 0.5) * 8; this.landZ = far.z + (Math.random() - 0.5) * 8; this.landY = far.roofY + 2.2;
    this.fallT = 0; this.phase = 'descend'; this.laser.visible = false;
    this.game.player.frozen = true;
    this.hideBars();
    this.game.bus.emit('toast', { big: 'ESCAPE', small: `Away by ${this.getaway.name}. Land in the gold ring on ${far.name}.` });
  }

  private setHint(h: string) {
    if (h === this.lastHint) return; this.lastHint = h;
    this.hint.textContent = h; this.hint.style.opacity = h ? '1' : '0';
  }
  private setObj(o: string) {
    if (o === this.lastObj) return; this.lastObj = o;
    this.objective.textContent = o; this.objective.style.opacity = o ? '1' : '0';
  }
}
