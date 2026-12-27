import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 615, CZ = 562, NEAR = 120;
const OPEN_H = 8, CLOSE_H = 18;
const MATCH_S = 240, SLOT_HOLD = 1.5, STAMPEDE_EVERY = 25, STAMPEDE_S = 4, CATCH_R = 3;
const GOALS: ReadonlyArray<readonly [number, number, string]> = [
  [603, 554, 'West Gate'], [627, 554, 'East Gate'], [603, 570, 'South West'], [627, 570, 'South East'],
];
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, col = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = col.r; a[i * 3 + 1] = col.g; a[i * 3 + 2] = col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };

function penguinGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, hex: number) => parts.push(tint(flat(g), hex));
  const body = new THREE.SphereGeometry(0.32, 12, 10); body.scale(0.85, 1.35, 0.9); body.translate(0, 0.52, 0); add(body, 0x23262e);
  const belly = new THREE.SphereGeometry(0.27, 12, 10); belly.scale(0.78, 1.2, 0.75); belly.translate(0, 0.5, 0.09); add(belly, 0xf2f4f6);
  const head = new THREE.SphereGeometry(0.21, 12, 10); head.translate(0, 0.98, 0.02); add(head, 0x1d2026);
  const beak = new THREE.ConeGeometry(0.06, 0.2, 8); beak.rotateX(Math.PI / 2); beak.translate(0, 0.96, 0.26); add(beak, 0xf08a2e);
  for (const s of [-1, 1]) {
    const eye = new THREE.SphereGeometry(0.028, 6, 5); eye.translate(s * 0.09, 1.03, 0.16); add(eye, 0xffffff);
    const flip = new THREE.BoxGeometry(0.07, 0.42, 0.2); flip.rotateZ(s * 0.35); flip.translate(s * 0.33, 0.55, 0); add(flip, 0x1d2026);
    const foot = new THREE.BoxGeometry(0.14, 0.04, 0.22); foot.translate(s * 0.12, 0.02, 0.08); add(foot, 0xf08a2e);
  }
  const tail = new THREE.ConeGeometry(0.11, 0.3, 6); tail.rotateX(-Math.PI / 2.4); tail.translate(0, 0.68, -0.3); add(tail, 0x1d2026);
  return mergeGeometries(parts, false)!;
}

interface Waddler { mesh: THREE.Mesh; x: number; z: number; tx: number; tz: number; yaw: number; phase: number; keeper: boolean; }

export class PenguinPoloSprint implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private puck!: THREE.Mesh;
  private penguins: Waddler[] = [];
  private startRing!: InstHandle;
  private goalRings: InstHandle[] = [];
  private puckRing!: InstHandle;
  private keeperRing!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff8c2e', size: 10 };
  private active = false;
  private disposed = false;
  private goalIdx = 0;
  private timeLeft = 0;
  private goalTime = 0;
  private lastStampede = 0;
  private stampedeUntil = 0;
  private stampedeCd = 0;
  private catchCd = 0;
  private slotted = 0;
  private geo!: THREE.BufferGeometry;
  private acc = 0;
  private flockSeen = 0;

  constructor(private game: Game) {
    (game as any).penguinPoloSprint = this;
    this.group.name = 'penguin-polo-sprint';
    this.runGroup.name = 'penguin-polo-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb26b;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.build();
    this.resetPuck();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3.2, color: 0xffd23f, owner: this.group });
    this.puckRing = inst.add('disc', { x: CX, y: 0.05, z: CZ, scale: 1.1, color: 0xff8c2e, owner: this.group });
    this.keeperRing = inst.add('ringThin', { x: CX, y: 0.06, z: CZ, scale: 2.2, color: 0xff4444, owner: this.group });
    for (const [gx, gz] of GOALS) this.goalRings.push(inst.add('ring', { x: gx, y: 0.06, z: gz, scale: 3, color: 0x3cdc5a, owner: this.group }));
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return THREE.MathUtils.clamp(y, -0.55, 0.6); } catch { /* fallback */ }
    return 0;
  }

  private build() {
    // Static dressing: one sign only. The rink, goals and flock appear on a run.
    const signParts: THREE.BufferGeometry[] = [];
    const addSign = (g: THREE.BufferGeometry, hex: number) => signParts.push(tint(flat(g), hex));
    const sy = this.groundY(CX, CZ - 17);
    const post = new THREE.BoxGeometry(0.22, 2.6, 0.22); post.translate(CX, sy + 1.3, CZ - 17); addSign(post, 0x5a4632);
    const board = new THREE.BoxGeometry(3.2, 0.9, 0.12); board.translate(CX, sy + 2.4, CZ - 17); addSign(board, 0x2a6fd8);
    const signGeo = mergeGeometries(signParts, false); signParts.forEach((g) => g.dispose());
    if (signGeo) {
      const sign = new THREE.Mesh(signGeo, mats.std({ vertexColors: true, roughness: 0.85, flatShading: true }));
      sign.castShadow = false; sign.receiveShadow = true; sign.matrixAutoUpdate = false; sign.updateMatrix();
      this.group.add(sign);
    }
    // Run-only rink: radius 14 with an uneven, hand-cut edge.
    const disc = new THREE.CylinderGeometry(14, 14, 0.14, 28);
    const dp = disc.getAttribute('position');
    for (let i = 0; i < dp.count; i++) {
      const x = dp.getX(i), z = dp.getZ(i), r = Math.hypot(x, z);
      if (r > 0.5) { const th = Math.atan2(z, x); const k = 1 + 0.12 * Math.sin(3 * th + 1.3) + 0.06 * Math.sin(7 * th); dp.setX(i, x * k); dp.setZ(i, z * k); }
    }
    disc.computeVertexNormals();
    const rink = new THREE.Mesh(disc, mats.std({ color: 0x9fd4e8, roughness: 0.7 }));
    rink.position.set(CX, this.groundY(CX, CZ) + 0.07, CZ);
    rink.receiveShadow = true; rink.castShadow = false; rink.matrixAutoUpdate = false; rink.updateMatrix();
    this.runGroup.add(rink);
    const centreGeo = new THREE.CylinderGeometry(3, 3, 0.16, 20);
    const centre = new THREE.Mesh(centreGeo, mats.std({ color: 0xbfe8f4, roughness: 0.7 }));
    centre.position.set(CX, this.groundY(CX, CZ) + 0.08, CZ);
    centre.receiveShadow = true; centre.castShadow = false; centre.matrixAutoUpdate = false; centre.updateMatrix();
    this.runGroup.add(centre);
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, hex: number) => parts.push(tint(flat(g), hex));
    for (const [gx, gz] of GOALS) {
      const gy = this.groundY(gx, gz);
      for (const sgn of [-1, 1]) {
        const post = new THREE.CylinderGeometry(0.12, 0.12, 1.9, 8); post.translate(gx + sgn * 1.6, gy + 0.95, gz); add(post, 0xffd23f);
      }
      const bar = new THREE.BoxGeometry(3.4, 0.14, 0.14); bar.translate(gx, gy + 1.9, gz); add(bar, 0xffd23f);
      const back = new THREE.BoxGeometry(3.4, 1.9, 0.1); back.translate(gx, gy + 0.95, gz - 1.6); add(back, 0x2a6fd8);
    }
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2, px = CX + Math.cos(a) * 13, pz = CZ + Math.sin(a) * 13;
      const pole = new THREE.CylinderGeometry(0.12, 0.12, 3.2, 8); pole.translate(px, this.groundY(px, pz) + 1.6, pz); add(pole, 0x6a4a2e);
      const flag = new THREE.BoxGeometry(1.3, 0.7, 0.06); flag.translate(px + 0.7, this.groundY(px, pz) + 2.9, pz); add(flag, i % 2 ? 0xff6b35 : 0xffd23f);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, flatShading: true }));
      mesh.receiveShadow = true; mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    this.geo = penguinGeometry();
    const mat = mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.02, flatShading: true });
    for (let i = 0; i < 6; i++) {
      const m = new THREE.Mesh(this.geo, mat);
      m.castShadow = false; m.frustumCulled = false;
      this.runGroup.add(m);
      const a = (i / 6) * Math.PI * 2;
      this.penguins.push({ mesh: m, x: CX + Math.cos(a) * 6, z: CZ + Math.sin(a) * 5, tx: CX, tz: CZ, yaw: 0, phase: i * 1.13, keeper: i === 0 });
    }
    const puckGeo = new THREE.CylinderGeometry(0.55, 0.55, 0.22, 20);
    this.puck = new THREE.Mesh(puckGeo, mats.unique({ color: 0xff6b1a, roughness: 0.45, emissive: 0xff6b1a, emissiveIntensity: 0.35 }));
    this.puck.castShadow = false; this.puck.frustumCulled = false;
    this.runGroup.add(this.puck);
    this.puckGeo = puckGeo;
  }
  private puckGeo!: THREE.BufferGeometry;
  private pvx = 0; private pvz = 0;

  private resetPuck() {
    this.pvX(CX, CZ);
  }
  private pvX(x: number, z: number) { this.pvx = 0; this.pvz = 0; this.puck.position.set(x, this.groundY(x, z) + 0.16, z); }

  busy() { return this.active; }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private start() {
    if (this.active || !this.open() || this.game.player.vehicle || this.game.dead) return;
    this.active = true; this.runGroup.visible = true; this.goalIdx = 0; this.slotted = 0; this.timeLeft = MATCH_S; this.goalTime = 0;
    this.lastStampede = this.game.time; this.stampedeUntil = 0; this.catchCd = 0; this.stampedeCd = 0;
    this.pvX(CX, CZ);
    for (const p of this.penguins) { p.tx = p.x; p.tz = p.z; }
    this.game.bus.emit('mission', { kind: 'start', id: 'penguin-polo-sprint', text: 'Penguin Polo Sprint - slot 4 pucks' });
    this.game.bus.emit('toast', { big: 'POLO SPRINT!', small: `Slot 4 pucks in ${MATCH_S / 60} minutes - walk into the puck to nudge it` });
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.puck.position });
  }

  private end(win: boolean) {
    if (!this.active) return;
    this.active = false; this.runGroup.visible = false; this.stampedeUntil = 0;
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'penguin-polo-sprint' });
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'penguin polo sprint win' });
      this.game.bus.emit('toast', { big: 'POLO CHAMPION!', small: `+${PAY.big} dollars - the penguins applaud` });
    } else {
      this.game.bus.emit('toast', { big: 'TIME UP', small: `Only ${this.slotted} of 4 goals slotted` });
    }
    this.setHud('');
  }

  private slot() {
    if (!this.active) return;
    const fast = this.goalTime < 40;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.slotted++;
    if (this.stampedeUntil > this.game.time) {
      this.timeLeft -= 10;
      this.game.bus.emit('toast', { big: 'MID-STAMPEDE SLOT!', small: 'Cost 10 seconds - the flock scattered the puck' });
    }
    this.game.bus.emit('cash', { amount: pay, reason: 'penguin polo goal' });
    this.game.bus.emit('toast', { big: fast ? 'FAST GOAL!' : 'GOAL!', small: `+${pay} dollars${fast ? ' (double - under 40s)' : ''} - goal ${this.slotted}/4` });
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: this.puck.position });
    this.goalIdx++;
    this.goalTime = 0;
    if (this.goalIdx >= GOALS.length) { this.end(true); return; }
    const [gx, gz] = GOALS[this.goalIdx];
    this.pvX(gx - 4, gz);
  }

  private stampede() {
    this.stampedeUntil = this.game.time + STAMPEDE_S;
    const a = Math.random() * Math.PI * 2, sp = 6 + Math.random() * 3;
    this.pvx = Math.cos(a) * sp; this.pvz = Math.sin(a) * sp;
    for (const p of this.penguins) {
      if (p.keeper) continue;
      p.tx = this.puck.position.x + (Math.random() - 0.5) * 10;
      p.tz = this.puck.position.z + (Math.random() - 0.5) * 8;
    }
    this.game.bus.emit('toast', { big: 'PENGUIN STAMPEDE!', small: 'The flock scatters the puck - slots now cost 10 seconds' });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private offer(id: string, x: number, z: number, r: number, label: string, act: () => void, hold?: number) {
    (this.game as any).interact?.offer({ id, x, y: 1, z, r, priority: 5, label, act, ...(hold ? { hold } : {}) });
  }

  private wander(p: Waddler) {
    p.tx = CX + (Math.random() - 0.5) * 22; p.tz = CZ + (Math.random() - 0.5) * 16;
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.runGroup.visible = this.active;
    if (!near) { if (this.active) this.end(false); this.setHud(''); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const open = this.open();
    const flock = (this.game as any).penguins;
    this.flockSeen = flock?.penguinCount?.() ?? 0;
    const px = this.puck.position.x, pz = this.puck.position.z;
    const goal = this.active ? GOALS[this.goalIdx] : null;

    // 1 Hz stampede / keeper-cooldown housekeeping (timer only, cheap)
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      if (this.active && this.game.time - this.lastStampede >= STAMPEDE_EVERY) { this.lastStampede = this.game.time; this.stampede(); }
    }

    // puck physics + player nudge
    if (this.active && onFoot) {
      const dx = px - p.x, dz = pz - p.z, d = Math.hypot(dx, dz);
      if (d < 2.4 && d > 0.001) { this.pvx += (dx / d) * 26 * dt; this.pvz += (dz / d) * 26 * dt; }
    }
    if (this.active) {
      this.pvx -= this.pvx * 1.6 * dt; this.pvz -= this.pvz * 1.6 * dt;
      const sp = Math.hypot(this.pvx, this.pvz);
      if (sp > 8) { this.pvx *= 8 / sp; this.pvz *= 8 / sp; }
      this.puck.position.x += this.pvx * dt; this.puck.position.z += this.pvz * dt;
      this.puck.position.x = THREE.MathUtils.clamp(this.puck.position.x, CX - 13, CX + 13);
      this.puck.position.z = THREE.MathUtils.clamp(this.puck.position.z, CZ - 12, CZ + 12);
      this.puck.position.y = this.groundY(this.puck.position.x, this.puck.position.z) + 0.16;
      this.puck.rotation.y += dt * 2.2;
      this.timeLeft -= dt; this.goalTime += dt;
      if (this.timeLeft <= 0) { this.end(false); return; }
    }

    // penguins: keeper guards current goal, others waddle / stampede
    const stampeding = this.stampedeUntil > this.game.time;
    for (const w of this.penguins) {
      if (this.active && w.keeper && goal) {
        w.tx = goal[0] + Math.sin(this.game.time * 0.9 + w.phase) * 2.2;
        w.tz = goal[1] + Math.cos(this.game.time * 0.7 + w.phase) * 2.2;
      } else if (this.active && stampeding) {
        if (Math.hypot(w.tx - w.x, w.tz - w.z) < 1.5) this.wander(w);
      } else if (Math.hypot(w.tx - w.x, w.tz - w.z) < 1.2) {
        this.wander(w);
      }
      const dx = w.tx - w.x, dz = w.tz - w.z, d = Math.hypot(dx, dz) || 1;
      const speed = stampeding ? 5.2 : (w.keeper && this.active ? 3.4 : 1.5);
      const step = Math.min(d, speed * dt);
      if (d > 0.05) {
        w.x += (dx / d) * step; w.z += (dz / d) * step;
        const want = Math.atan2(dx, dz); let dy = want - w.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        w.yaw += dy * Math.min(1, 6 * dt);
      }
      const bob = Math.abs(Math.sin(this.game.time * 9 + w.phase)) * 0.09;
      w.mesh.position.set(w.x, this.groundY(w.x, w.z) + bob, w.z);
      w.mesh.rotation.set(bob * 0.9, w.yaw, 0);
    }
    const keeper = this.penguins[0];
    this.keeperRing.set(keeper.x, this.groundY(keeper.x, keeper.z) + 0.06, keeper.z, 2.2);
    this.keeperRing.setVisible(this.active);
    this.puckRing.set(this.puck.position.x, this.puck.position.y + 0.04, this.puck.position.z, 1.1 + Math.sin(this.game.time * 4) * 0.15);
    this.puckRing.setVisible(this.active);
    this.goalRings.forEach((h, i) => {
      const [gx, gz] = GOALS[i];
      h.set(gx, this.groundY(gx, gz) + 0.06, gz, i === this.goalIdx && this.active ? 3.2 + Math.sin(this.game.time * 5) * 0.25 : 3);
      h.setColor(i === this.goalIdx && this.active ? 0xffd23f : (i < this.goalIdx ? 0x3cdc5a : 0x9fd4e8));
      h.setVisible(this.active);
    });
    this.startRing.setVisible(!this.active && open);

    // keeper catch: within 3 m costs 10 s, with cooldown
    if (this.active && onFoot && this.game.time >= this.catchCd) {
      if (Math.hypot(p.x - keeper.x, p.z - keeper.z) < CATCH_R) {
        this.timeLeft -= 10; this.catchCd = this.game.time + 5;
        this.game.bus.emit('toast', { big: 'CAUGHT BY THE KEEPER!', small: 'Cost 10 seconds - keep your distance' });
        if (this.timeLeft <= 0) { this.end(false); return; }
      }
    }

    // offers + blip + HUD
    if (!this.active) {
      if (open && onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 25) {
        this.offer('penguin-polo-start', CX, CZ, 5, `Penguin Polo Sprint - 4 goals, ${PAY.big} dollars`, () => this.start());
      } else if (!open && onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
        this.setHud(`Penguin Polo Sprint - open ${OPEN_H}:00-${CLOSE_H}:00`);
      } else this.setHud('');
    } else if (goal && onFoot) {
      this.blip.x = goal[0]; this.blip.z = goal[1]; this.blip.color = '#ffd23f'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
      if (Math.hypot(px - goal[0], pz - goal[1]) < 3.2 && Math.hypot(p.x - goal[0], p.z - goal[1]) < 4.5) {
        const fast = this.goalTime < 40;
        this.offer('penguin-polo-slot', goal[0], goal[1], 4.5, `Slot the puck into ${goal[2]} - ${fast ? PAY.petty * 2 : PAY.petty} dollars`, () => this.slot(), SLOT_HOLD);
      }
      const stamp = stampeding ? ' - STAMPEDE!' : '';
      this.setHud(`PENGUIN POLO ${this.slotted}/4 - ${goal[2]} - ${Math.ceil(this.timeLeft)}s${stamp}`);
    } else this.setHud('');

    // quiet flock note, no allocation: keep flockSeen referenced for debug only
    void this.flockSeen;
  }

  debug() {
    return { active: this.active, visible: this.group.visible, busy: this.busy(), goal: this.goalIdx, slotted: this.slotted, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), stampede: this.stampedeUntil > this.game.time, penguins: this.penguins.length, flock: this.flockSeen, open: this.open(), tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.geo) m.geometry.dispose(); });
    if (this.geo) this.geo.dispose();
    this.startRing.remove(); this.puckRing.remove(); this.keeperRing.remove();
    for (const h of this.goalRings) h.remove();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).penguinPoloSprint;
  }
}
