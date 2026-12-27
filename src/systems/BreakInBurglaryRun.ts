import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -615, CZ = -447;
const NEAR = 300;
const RUN_SECS = 240;
const WORK_HOLD = 1.5;
const CATCH_R = 3;
const CATCH_PENALTY = 10;

interface WindowSpot { x: number; z: number; yaw: number; done: boolean; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0, hex = 0xffffff): THREE.BufferGeometry {
  g.rotateY(ry); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class BreakInBurglaryRun implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private windows: WindowSpot[] = [];
  private rings: InstHandle[] = [];
  private gems: InstHandle[] = [];
  private windowMats: THREE.MeshBasicMaterial[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private base = 0;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private catchCd = 0;
  private caught = 0;
  private alarmOn = false;
  private alarmPulse = 0;
  private elapsed = 0;
  private patrol: CharacterModel | null = null;
  private patrolIdx = 0;
  private patrolSpeed = 1.9;
  private waypoints: { x: number; z: number }[] = [];
  private clocked = 0;

  constructor(private game: Game) {
    (game as any).breakInBurglaryRun = this;
    this.group.name = 'break-in-burglary-run';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat fallback */ }
    this.windows = [
      { x: CX - 24, z: CZ - 20, yaw: Math.PI * 0.75, done: false },
      { x: CX + 24, z: CZ - 20, yaw: Math.PI * 0.25, done: false },
      { x: CX + 24, z: CZ + 20, yaw: -Math.PI * 0.25, done: false },
      { x: CX - 24, z: CZ + 20, yaw: -Math.PI * 0.75, done: false },
    ];
    this.waypoints = [
      { x: CX - 32, z: CZ - 32 }, { x: CX + 32, z: CZ - 32 }, { x: CX + 32, z: CZ },
      { x: CX + 32, z: CZ + 32 }, { x: CX, z: CZ + 32 }, { x: CX - 32, z: CZ + 32 },
      { x: CX - 32, z: CZ },
    ];
    this.buildHouses();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'breakin', name: 'BREAK-IN', glyph: 'B', bg: '#5b2d8a',
      rows: () => [
        { t: 'Suburb block', s: this.active ? `Window ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : 'Open 22:00-04:00', c: '#ffd23f' },
        { t: 'Start a run', s: `4 gems - ${PAY.score} dollars`, act: () => this.start() },
      ],
    });
  }

  private buildHouses() {
    const parts: THREE.BufferGeometry[] = [];
    const walls = [0xf2e3c4, 0xe8b4a0, 0xbcd6e8, 0xd8e8c0];
    const roofs = [0x9e3b32, 0x4a6a8a, 0x6a8a4a, 0x8a5a3a];
    for (let i = 0; i < 4; i++) {
      const w = this.windows[i];
      parts.push(part(new THREE.BoxGeometry(12, 4.2, 10), w.x, this.base + 2.1, w.z, w.yaw, walls[i]));
      const roof = new THREE.BoxGeometry(13.4, 0.35, 11.4);
      roof.rotateX(Math.PI / 4);
      roof.translate(w.x, this.base + 4.9, w.z);
      parts.push(tint(flat(roof), roofs[i]));
      parts.push(part(new THREE.BoxGeometry(1.1, 2.4, 0.2), w.x + Math.sin(w.yaw) * 5.2, this.base + 1.2, w.z + Math.cos(w.yaw) * 5.2, w.yaw, 0x4a2c18));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    for (const w of this.windows) {
      const wx = w.x + Math.sin(w.yaw) * 5.15, wz = w.z + Math.cos(w.yaw) * 5.15;
      const m = mats.uniqueBasic({ color: 0xffd23f });
      this.windowMats.push(m);
      const pane = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 1.4), m);
      pane.position.set(wx, this.base + 2.2, wz);
      pane.rotation.y = w.yaw;
      pane.userData.noBatch = true;
      this.group.add(pane);
      this.rings.push(inst.add('ring', { x: wx, y: this.base + 0.06, z: wz, scale: 2.2, color: 0x666666, owner: this.group }));
      this.gems.push(inst.add('orb', { x: wx, y: this.base + 2.2, z: wz, scale: 0.45, color: 0x39d5ff, owner: this.group }));
    }
    this.game.gfx.scene.add(this.group);
  }

  private isNight(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 22 || h < 4;
  }

  private start() {
    if (this.active || this.disposed || !this.isNight()) return;
    if (this.game.player.vehicle || this.game.dead) return;
    this.active = true; this.idx = 0; this.timeLeft = RUN_SECS;
    this.catchCd = 0; this.caught = 0; this.alarmOn = false;
    for (const w of this.windows) w.done = false;
    this.spawnPatrol();
    this.game.bus.emit('mission', { kind: 'start', id: 'break-in-burglary-run', text: 'Case 4 windows before dawn patrol finds you' });
    this.game.hud.toast('BREAK-IN', '4 windows, 4 gems - watch the patrol');
    this.syncMarkers(0);
  }

  private spawnPatrol() {
    if (this.patrol) return;
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('police', false, () => 0.31));
    m.object.position.set(this.waypoints[0].x, this.base, this.waypoints[0].z);
    m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
    this.group.add(m.object);
    this.patrol = m;
  }

  private removePatrol() {
    if (!this.patrol) return;
    this.group.remove(this.patrol.object);
    this.patrol = null;
  }

  private syncMarkers(pulsePhase: number) {
    void pulsePhase;
    for (let i = 0; i < this.windows.length; i++) {
      const w = this.windows[i];
      if (w.done) {
        this.rings[i]?.setVisible(false);
        this.gems[i]?.setVisible(false);
        this.windowMats[i].color.set(0x2ecc71);
      } else if (this.active && i === this.idx) {
        this.rings[i]?.setVisible(true);
        this.rings[i]?.setColor(0xffd23f);
        this.gems[i]?.setVisible(true);
        this.windowMats[i].color.set(0xffd23f);
      } else {
        this.rings[i]?.setVisible(true);
        this.rings[i]?.setColor(0x888888);
        this.gems[i]?.setVisible(false);
        this.windowMats[i].color.set(0x334455);
      }
    }
  }

  private caseWindow(i: number) {
    if (!this.active || i !== this.idx) return;
    const w = this.windows[i];
    w.done = true;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'gem from break-in' });
    this.game.hud.toast('GEM TAKEN', `+${PAY.petty} dollars - window ${i + 1}/4`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(w.x, this.base + 2, w.z) });
    if (i === 1) {
      this.alarmOn = true;
      this.alarmPulse = 0;
      this.game.wanted.addHeat(100);
      this.game.bus.emit('crime', { kind: 'break-in-alarm', heat: 0, position: new THREE.Vector3(w.x, this.base + 1, w.z) });
      this.game.hud.toast('ALARM TRIPPED', 'Heat up - keep moving');
    }
    this.idx++;
    this.syncMarkers(0);
    if (this.idx >= this.windows.length) this.finish(true);
  }

  private finish(ok: boolean) {
    const wasActive = this.active;
    this.active = false;
    this.removePatrol();
    if (wasActive) {
      if (ok) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'break-in run complete' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'break-in-burglary-run' });
        this.game.hud.toast('CLEAN GETAWAY', `+${PAY.score} dollars banked`);
      } else {
        this.game.bus.emit('mission', { kind: 'fail', id: 'break-in-burglary-run' });
        this.game.hud.toast('RUN BUSTED', 'Out of time - the gems stay in the houses');
      }
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, idx: this.idx, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), caught: this.caught, alarm: this.alarmOn, patrol: !!this.patrol, night: this.isNight() };
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.elapsed += dt;
    this.clocked += dt;

    if (!this.active) {
      if (this.isNight() && !this.game.player.vehicle && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
          (this.game as any).interact?.offer({
            id: 'break-in-start', x: CX, y: 1, z: CZ, r: 6, priority: 5, hold: 1,
            label: `Start break-in run - 4 gems, ${PAY.score} dollars`,
            act: () => this.start(),
          });
        }
        this.blip.x = CX; this.blip.z = CZ;
        this.game.frameBlips.push(this.blip);
        this.setHud('Break-in block: hold the start marker to case 4 windows');
      } else if (this.clocked > 0.5) {
        this.clocked = 0;
        this.setHud(this.isNight() ? '' : 'Break-in block opens 22:00-04:00');
      }
      this.syncMarkers(this.elapsed);
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    if (this.catchCd > 0) this.catchCd -= dt;

    const cur = this.windows[this.idx];
    if (cur) {
      this.blip.x = cur.x; this.blip.z = cur.z;
      this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - cur.x) ** 2 + (p.z - cur.z) ** 2 < 12.25) {
        (this.game as any).interact?.offer({
          id: `break-in-window-${this.idx}`, x: cur.x, y: 1.2, z: cur.z, r: 3.5, priority: 7, hold: WORK_HOLD,
          label: `Case window ${this.idx + 1}/4 - take a gem (+${PAY.petty} dollars)`,
          act: () => this.caseWindow(this.idx),
        });
      }
      const pulse = 2.2 + Math.sin(this.elapsed * 5) * 0.35;
      this.rings[this.idx]?.set(cur.x + Math.sin(cur.yaw) * 5.15, this.base + 0.06, cur.z + Math.cos(cur.yaw) * 5.15, pulse);
      this.gems[this.idx]?.set(cur.x + Math.sin(cur.yaw) * 5.15, this.base + 2.2 + Math.sin(this.elapsed * 3) * 0.12, cur.z + Math.cos(cur.yaw) * 5.15, 0.45);
      if (this.alarmOn) {
        this.alarmPulse += dt;
        this.windowMats[this.idx].color.setHex(Math.sin(this.alarmPulse * 10) > 0 ? 0xff3344 : 0xffd23f);
      }
    }
    this.setHud(`BREAK-IN ${this.idx}/4  ·  ${Math.ceil(this.timeLeft)}s left  ·  dodge the patrol`);

    if (this.patrol) {
      const pat = this.patrol;
      const target = this.waypoints[this.patrolIdx % this.waypoints.length];
      const dx2 = target.x - pat.object.position.x, dz2 = target.z - pat.object.position.z;
      const dist = Math.hypot(dx2, dz2);
      if (dist < 1.2) {
        this.patrolIdx = (this.patrolIdx + 1) % this.waypoints.length;
      } else {
        const step = Math.min(dist, this.patrolSpeed * dt);
        pat.object.position.x += (dx2 / dist) * step;
        pat.object.position.z += (dz2 / dist) * step;
        pat.object.position.y = this.base;
        pat.object.rotation.y = Math.atan2(dx2, dz2);
      }
      pat.update(dt);
      if (this.catchCd <= 0) {
        const pp = this.game.player.position;
        if (Math.hypot(pp.x - pat.object.position.x, pp.z - pat.object.position.z) < CATCH_R) {
          this.caught++;
          this.catchCd = 5;
          this.timeLeft = Math.max(1, this.timeLeft - CATCH_PENALTY);
          this.game.hud.toast('SPOTTED BY PATROL', `-${CATCH_PENALTY} seconds`);
        }
      }
    }
  }

  dispose() {
    this.disposed = true;
    this.removePatrol();
    for (const h of this.rings) h.remove();
    for (const h of this.gems) h.remove();
    this.rings.length = 0; this.gems.length = 0;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    for (const m of this.windowMats) m.dispose();
    delete (this.game as any).breakInBurglaryRun;
  }
}
