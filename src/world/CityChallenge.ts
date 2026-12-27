/**
 * S326 — The Havoc Bay 24-Hour City Challenge. Press E at the gold arch on
 * the avenue (0, 14) between 07:00 and 21:00 for a 12-minute, 4-leg lap
 * using the modes the city already has, in order: RUN the avenue to
 * (369, 0) on foot, DRIVE east to (492, 164) in any vehicle, SWIM out to
 * the buoy at (262, 760) and back to the pier, then BOAT around the pier
 * loop (340,700) -> (184,700) -> (262,560). Switching mode mid-leg resets
 * that leg only; 60 s without moving ends the attempt. Finish for
 * 500-1000 dollars scaled by time left, +1 respect, best time persisted
 * in localStorage 'havocbay-citychallenge'. One merged mesh (arch +
 * buoys + finish gantry) + one InstancedMesh of leg rings: 2 draws.
 * debug() for the on-air test.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';

const ARCH_X = 0, ARCH_Z = 14, OPEN_H = 7, CLOSE_H = 21;
const LIMIT = 720, NEAR = 600, IDLE_LIMIT = 60, BEST_KEY = 'havocbay-citychallenge';
const COLOURS = [0x35e08a, 0xffd23e, 0x2ec4ff, 0xff8c1a];
const LEG_NAMES = ['RUN THE AVENUE', 'DRIVE EAST', 'SWIM THE BUOY', 'BOAT THE LOOP'];

type Mode = 'run' | 'drive' | 'swim' | 'boat';
interface Leg { mode: Mode; name: string; points: [number, number][]; radius: number[]; }
const LEGS: Leg[] = [
  { mode: 'run', name: LEG_NAMES[0], points: [[369, 0]], radius: [18] },
  { mode: 'drive', name: LEG_NAMES[1], points: [[492, 164]], radius: [20] },
  { mode: 'swim', name: LEG_NAMES[2], points: [[262, 760], [262, 560]], radius: [15, 14] },
  { mode: 'boat', name: LEG_NAMES[3], points: [[340, 700], [184, 700], [262, 560]], radius: [16, 16, 16] },
];

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number,
  x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}

export class CityChallenge implements System {
  readonly position = new THREE.Vector3(ARCH_X, 2, ARCH_Z);
  private group = new THREE.Group();
  private rings!: InstBatch;
  private hint: HTMLDivElement;
  private hud: HTMLDivElement;
  private hudLine!: HTMLElement;
  private mat = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private pos = new THREE.Vector3();
  private scl = new THREE.Vector3(1, 1, 1);
  private tmpCol = new THREE.Color();
  private visible = false;
  private running = false;
  private leg = 0; private sub = 0;
  private elapsed = 0; private legElapsed = 0;
  private idle = 0; private lastX = 0; private lastZ = 0; private idleTick = 0;
  private best = 0;
  private lastHint = ''; private lastLine = '';

  constructor(private game: Game) {
    (game as any).cityChallenge = this;
    try { this.best = Number(localStorage.getItem(BEST_KEY)) || 0; } catch { /* storage is a nicety */ }
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;top:64px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;color:#fff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    this.hud.innerHTML = '<div style="font-size:24px;font-weight:800;letter-spacing:3px;color:#ffd23e">CITY CHALLENGE</div><div id="hb-cc-line" style="font-size:18px;font-weight:700;letter-spacing:1px"></div>';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.hudLine = this.hud.querySelector('#hb-cc-line') as HTMLElement;
    this.buildKit();
    this.buildRings();
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  debug() {
    return {
      active: this.running, visible: this.visible, leg: this.running ? this.leg + 1 : 0,
      sub: this.sub, running: this.running, elapsed: +this.elapsed.toFixed(1),
      legElapsed: +this.legElapsed.toFixed(1), best: this.best,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  start() {
    if (!this.isOpen() || this.running) return false;
    this.running = true; this.leg = 0; this.sub = 0;
    this.elapsed = 0; this.legElapsed = 0; this.idle = 0; this.idleTick = 0;
    this.lastX = this.game.player.position.x; this.lastZ = this.game.player.position.z;
    this.hud.style.opacity = '1'; this.setHint('');
    this.setBlip();
    const g = this.game;
    g.bus.emit('toast', { big: 'CITY CHALLENGE — GO!', small: 'Leg 1: run east along the avenue to (369, 0)' });
    return true;
  }

  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private mode(): Mode | '' {
    const g = this.game;
    if ((g as any).boats?.active) return 'boat';
    if (g.player.vehicle) return 'drive';
    if ((g as any).swimming?.swimming || g.city.isWater(g.player.position.x, g.player.position.z)) return 'swim';
    return 'run';
  }
  private target(): [number, number] { return LEGS[this.leg].points[this.sub]; }
  private setBlip() {
    const g = this.game, [x, z] = this.target();
    const old = (g as any).__ccBlip as { x: number; z: number; color: string } | undefined;
    if (old) { const i = g.blips.indexOf(old as never); if (i >= 0) g.blips.splice(i, 1); }
    const b = { x, z, color: '#ffd23e', size: 14 };
    (g as any).__ccBlip = b; g.blips.push(b);
  }
  private clearBlip() {
    const g = this.game, old = (g as any).__ccBlip;
    if (old) { const i = g.blips.indexOf(old); if (i >= 0) g.blips.splice(i, 1); (g as any).__ccBlip = undefined; }
  }
  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  private buildKit() {
    const p: THREE.BufferGeometry[] = [];
    for (const s of [-1, 1]) { // start arch
      part(p, new THREE.BoxGeometry(0.6, 6.4, 0.6), 0x2b6fd8, ARCH_X, 3.2, ARCH_Z + s * 5.5);
      part(p, new THREE.BoxGeometry(0.7, 0.8, 11.6), 0xffd23e, ARCH_X, 6.5, ARCH_Z);
      part(p, new THREE.BoxGeometry(0.72, 0.35, 11.4), 0x35e08a, ARCH_X, 5.8, ARCH_Z);
      for (let i = -2; i <= 2; i++) part(p, new THREE.BoxGeometry(0.12, 6.3, 0.12), 0x8a8f99, ARCH_X + 0.35, 3.15, ARCH_Z + i * 2.7);
    }
    part(p, new THREE.BoxGeometry(3.2, 0.06, 11), 0xffd23e, ARCH_X, 0.04, ARCH_Z); // start mat
    for (const [bx, bz] of [[340, 700], [184, 700], [262, 760]]) { // course buoys
      part(p, new THREE.CylinderGeometry(0.5, 0.65, 1.1, 10), 0xff4040, bx, 0.4, bz);
      part(p, new THREE.SphereGeometry(0.42, 10, 8), 0xffffff, bx, 1.25, bz);
      part(p, new THREE.CylinderGeometry(0.05, 0.05, 2.2, 6), 0x8a8f99, bx, 2.2, bz);
      part(p, new THREE.SphereGeometry(0.22, 8, 6), 0xffd23e, bx, 3.4, bz);
    }
    const merged = mergeGeometries(p, false)!;
    const mesh = new THREE.Mesh(merged, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0.1 }));
    mesh.name = 'city-challenge-kit'; mesh.castShadow = true; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private buildRings() {
    const targets: [number, number, number][] = [
      [369, 0, 0], [492, 164, 1], [262, 760, 2], [262, 560, 2], [340, 700, 3], [184, 700, 3],
    ];
    this.rings = inst.batch('hoopThick', targets.length, { owner: this.group, base: new THREE.Matrix4().makeRotationX(Math.PI / 2).scale(new THREE.Vector3(3.2, 3.2, 3.2)) });
    this.rings.name = 'city-challenge-rings';
    for (let i = 0; i < targets.length; i++) {
      const [x, z, leg] = targets[i];
      const y = leg === 1 ? 0.5 : 0.6;
      this.pos.set(x, y, z); this.quat.identity();
      this.mat.compose(this.pos, this.quat, this.scl);
      this.rings.setMatrixAt(i, this.mat);
      this.rings.setColorAt(i, this.tmpCol.setHex(COLOURS[leg]));
    }
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
  }

  private advance() {
    const g = this.game;
    this.legElapsed = 0; this.sub++;
    if (this.sub >= LEGS[this.leg].points.length) { this.leg++; this.sub = 0; }
    if (this.leg >= LEGS.length) { this.finish(true); return; }
    g.bus.emit('toast', { big: `LEG ${this.leg + 1}: ${LEGS[this.leg].name}`, small: `Get ${LEGS[this.leg].mode === 'swim' ? 'in the water' : LEGS[this.leg].mode === 'boat' ? 'in a boat' : LEGS[this.leg].mode === 'drive' ? 'in a vehicle' : 'on foot'} — target marked` });
    this.setBlip();
  }

  private finish(win: boolean, reason = '') {
    const g = this.game;
    this.running = false; this.hud.style.opacity = '0'; this.clearBlip();
    if (win) {
      const pay = 500 + Math.floor(Math.max(0, LIMIT - this.elapsed) / LIMIT * 500);
      g.bus.emit('cash', { amount: pay, reason: 'City Challenge complete' });
      const pr = (g as any).missions?.progress;
      if (pr) { try { pr.addRespect(1); } catch { /* respect is a nicety, not the prize */ } }
      const mins = Math.floor(this.elapsed / 60), secs = Math.floor(this.elapsed % 60);
      if (!this.best || this.elapsed < this.best) {
        this.best = Math.round(this.elapsed);
        try { localStorage.setItem(BEST_KEY, String(this.best)); } catch { /* ignore */ }
      }
      g.bus.emit('toast', { big: 'CHALLENGE COMPLETE!', small: `${pay} dollars in ${mins}:${String(secs).padStart(2, '0')} · best ${Math.floor(this.best / 60)}:${String(this.best % 60).padStart(2, '0')}` });
    } else {
      g.bus.emit('toast', { big: 'CHALLENGE OVER', small: reason || 'Attempt ended' });
    }
  }

  private updateAttempt(dt: number) {
    const g = this.game, p = g.player;
    if (g.dead || p.health <= 0) { this.finish(false, 'You went down'); return; }
    this.elapsed += dt;
    if (this.elapsed >= LIMIT) { this.finish(false, '12 minutes up'); return; }
    const need = LEGS[this.leg].mode, have = this.mode();
    if (have !== need && !(this.leg === 2 && this.sub === 1 && have === 'run')) {
      this.legElapsed = 0; // switching mode mid-leg resets that leg only
      if (this.leg === 2 && this.sub === 1) this.sub = 0; // swim leg must be re-entered via the buoy
    } else {
      this.legElapsed += dt;
      const [tx, tz] = this.target();
      const d = Math.hypot(p.position.x - tx, p.position.z - tz);
      if (d <= LEGS[this.leg].radius[this.sub]) {
        // pier return may be reached on foot from the shore; buoy needs water
        if (this.leg === 2 && this.sub === 0 && !g.city.isWater(p.position.x, p.position.z)) {
          /* not yet in the water at the buoy */
        } else this.advance();
      }
    }
    // 60 s without moving ends the attempt
    this.idleTick += dt;
    if (this.idleTick >= 1) {
      this.idleTick = 0;
      if (Math.hypot(p.position.x - this.lastX, p.position.z - this.lastZ) < 0.5) this.idle++;
      else this.idle = 0;
      this.lastX = p.position.x; this.lastZ = p.position.z;
      if (this.idle >= IDLE_LIMIT) { this.finish(false, 'Leg abandoned — 60 s still'); return; }
    }
    const left = Math.max(0, LIMIT - this.elapsed);
    const line = `LEG ${this.leg + 1}/4 ${LEGS[this.leg].name} · ${this.legElapsed.toFixed(0)}s in leg · ${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, '0')} left${have !== need && !(this.leg === 2 && this.sub === 1 && have === 'run') ? ' — wrong mode!' : ''}`;
    if (line !== this.lastLine) { this.lastLine = line; this.hudLine.textContent = line; }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const open = this.isOpen();
    const nearArch = Math.hypot(p.x - ARCH_X, p.z - ARCH_Z) < NEAR;
    this.visible = this.running || (open && nearArch);
    this.group.visible = this.visible;
    if (this.running) {
      this.updateAttempt(dt);
      this.setHint('');
    } else {
      this.hud.style.opacity = '0';
      if (open && nearArch && !g.player.vehicle && !g.dead && Math.hypot(p.x - ARCH_X, p.z - ARCH_Z) < 6) {
        if (g.input.pressed('KeyE')) this.start();
        else this.setHint('E — START THE CITY CHALLENGE (12 min · 4 legs)');
      } else this.setHint('');
    }
    if (this.visible) {
      // pulse the active leg's rings, rest dim; bob buoys' rings gently
      const t = g.time;
      for (let i = 0; i < 6; i++) {
        const [x, z, leg] = [[369, 0, 0], [492, 164, 1], [262, 760, 2], [262, 560, 2], [340, 700, 3], [184, 700, 3]][i];
        const active = this.running && LEGS[this.leg].points[this.sub] &&
          Math.abs(LEGS[this.leg].points[this.sub][0] - x) < 0.5 && Math.abs(LEGS[this.leg].points[this.sub][1] - z) < 0.5;
        const s = active ? 1 + Math.sin(t * 4) * 0.12 : 1;
        this.pos.set(x, (leg === 1 ? 0.5 : 0.6) + Math.sin(t * 1.5 + i) * 0.08, z);
        this.quat.identity();
        this.scl.set(s, 1, s);
        this.mat.compose(this.pos, this.quat, this.scl);
        this.rings.setMatrixAt(i, this.mat);
      }
      this.scl.set(1, 1, 1);
      this.rings.instanceMatrix.needsUpdate = true;
    }
  }
}
