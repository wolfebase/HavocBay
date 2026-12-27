import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { BeltGround } from '../world/BeltGround';

const CX = -120, CZ = -598;
const NEAR = 350;
const RUN_SECS = 240;
const LEARN_CYCLE = 25;
const LEARN_WINDOW = 8;
const HOLD_SECS = 2;
const PATROL_SPEED = 3.2;
const CATCH_CD = 6;

interface AlarmBox {
  x: number; z: number; yaw: number; name: string;
  mesh: THREE.Mesh;
  mat: THREE.MeshStandardMaterial;
  orb: InstHandle;
  cut: boolean;
  pulse: number;
}

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  p.push(tint(flat(g), hex));
}

export class AlarmSabotage implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  static spot = [-133, 2, -559, -117, 2, -596];
  private belt: BeltGround | null = null;
  private group = new THREE.Group();
  private boxes: AlarmBox[] = [];
  private boxGeo: THREE.BoxGeometry | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ff5533', size: 9 };
  private targetRing: InstHandle;
  private startRing: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private runT = 0;
  private elapsed = 0;
  private cutCount = 0;
  private learnT = LEARN_CYCLE;
  private learnAcc = 0;
  private patrol: CharacterModel | null = null;
  private patrolWp = 0;
  private catchCd = 0;
  private warnedLearn = false;
  private completions = 0;

  constructor(private game: Game) {
    (game as any).alarmSabotage = this;
    this.group.name = 'alarm-sabotage';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.targetRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff5533, owner: this.group, visible: false });
    this.startRing = inst.add('ringThin', { x: CX, y: 0.06, z: CZ, scale: 2.2, color: 0x39e6ff, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false); });
    this.buildClockIdea();
    this.belt = new BeltGround(game.gfx.scene, { name: 'ALARM ROW', x0: -141, x1: -94, z0: -623, z1: -570, gate: ['s', -136], path: [[-136, -505.6]], floor: 'paving', edge: 'hedge', trees: [[-145, -621], [-126, -627], [-108, -627], [-138, -627]], tree: 'round', people: [[-138, -571, 2.5], [-137, -572, -0.8], [-131, -571, 2.7], [-138, -575, 1.1]] });
  }

  private buildClockIdea() {
    const gy = (() => { try { const v = this.game.city.heightAt(-133, -577); return Number.isFinite(v) ? v : 0; } catch { return 0; } })();
    const parts: THREE.BufferGeometry[] = [];
    const paint = (g: THREE.BufferGeometry, hex: number) => {
      const o = g.index ? g.toNonIndexed() : g; if (o !== g) g.dispose();
      o.deleteAttribute('uv');
      const n = o.attributes.position.count, a = new Float32Array(n * 3), c = new THREE.Color(hex);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      o.setAttribute('color', new THREE.BufferAttribute(a, 3)); parts.push(o);
    };
    paint(new THREE.CylinderGeometry(0.12, 0.16, 2.4, 8).translate(-133, gy + 1.2, -577), 0x2c3134);
    paint(new THREE.BoxGeometry(1.5, 1.5, 1.5).translate(-133, gy + 2.6, -577), 0x23262a);
    const times = [0.4, 1.9, -0.9, 2.6];
    for (let i = 0; i < 4; i++) {
      const ry = i * Math.PI / 2, dx = Math.sin(ry) * 0.78, dz = Math.cos(ry) * 0.78;
      paint(new THREE.CylinderGeometry(0.62, 0.62, 0.06, 16).rotateX(Math.PI / 2).rotateY(ry).translate(-133 + dx, gy + 2.6, -577 + dz), 0xefe4cc);
      const hx = -133 + dx + Math.sin(ry) * 0.05, hz = -577 + dz + Math.cos(ry) * 0.05;
      paint(new THREE.BoxGeometry(0.07, 0.34, 0.04).translate(0, 0.13, 0).rotateZ(times[i]).rotateY(ry).translate(hx, gy + 2.62, hz), 0x222222);
      paint(new THREE.BoxGeometry(0.05, 0.5, 0.04).translate(0, 0.21, 0).rotateZ(times[i] * 1.7).rotateY(ry).translate(hx, gy + 2.62, hz), 0x444444);
    }
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6 }));
    mesh.name = 'alarm-row-clock'; mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private build() {
    const defs: Array<[number, number, string, number]> = [
      [-132, -584, 'Pier Kiosk Box', 0.4],
      [-104, -606, 'Harbour Gate Box', -0.35],
      [-130, -617, 'Old Pier Box', 0.15],
      [-98, -578, 'Fuel Depot Box', -0.5],
    ];
    this.boxGeo = new THREE.BoxGeometry(1.1, 0.7, 0.55);
    const boxGeo = this.boxGeo;
    const parts: THREE.BufferGeometry[] = [];
    const palette = [0x2e7d6b, 0xd8553a, 0x3a6bd8, 0xc9a227];
    defs.forEach(([x, z, name, yaw], i) => {
      const fx = Math.sin(yaw), fz = Math.cos(yaw);
      const px = x + fx * 2.4, pz = z + fz * 2.4;
      const wall = new THREE.BoxGeometry(6.4, 3.4, 0.5);
      part(parts, wall, 0x8a8f96, x - fx * 0.6, 1.7, z - fz * 0.6, yaw);
      const awn = new THREE.BoxGeometry(6.8, 0.18, 2.2);
      part(parts, awn, palette[i], x + fx * 0.7, 3.05, z + fz * 0.7, yaw);
      const pole = new THREE.CylinderGeometry(0.08, 0.08, 3.1, 6);
      part(parts, pole, 0x555a60, px + fx * 0.6, 1.55, pz + fz * 0.6, yaw);
      const back = new THREE.BoxGeometry(1.4, 0.95, 0.18);
      part(parts, back, 0x22262b, px, 2.6, pz, yaw);
      const mat = mats.unique({ color: 0xffcf3f, roughness: 0.4, metalness: 0.7, emissive: 0xffaa22, emissiveIntensity: 0.6 });
      const mesh = new THREE.Mesh(boxGeo, mat);
      mesh.position.set(px, 2.6, pz);
      mesh.rotation.y = yaw;
      mesh.castShadow = false;
      mesh.name = `sabotage-box-${i}`;
      mesh.userData.noBatch = true;
      this.group.add(mesh);
      const orb = inst.add('orb', { x: px, y: 3.25, z: pz, scale: 0.2, color: 0xffcf3f, owner: this.group, visible: false });
      this.boxes.push({ x: px, z: pz, yaw, name, mesh, mat, orb, cut: false, pulse: 0 });
    });
    const post = new THREE.CylinderGeometry(0.09, 0.11, 2.9, 6);
    part(parts, post, 0x2a6f7a, CX, 1.45, CZ);
    const board = new THREE.BoxGeometry(2.6, 0.8, 0.12);
    part(parts, board, 0xffcf3f, CX, 3.1, CZ);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const kit = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.08 }));
      kit.castShadow = false;
      kit.receiveShadow = true;
      kit.matrixAutoUpdate = false;
      kit.updateMatrix();
      kit.name = 'alarm-sabotage-kit';
      this.group.add(kit);
    }
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 20 || h < 2;
  }

  private wantedLevel(): number {
    try {
      const w = (this.game as any).wanted ?? this.game.wanted;
      return w && typeof w.level === 'number' ? w.level : 0;
    } catch { return 0; }
  }

  private addHeat(h: number) {
    try {
      const w = (this.game as any).wanted ?? this.game.wanted;
      if (w && typeof w.addHeat === 'function') w.addHeat(h);
    } catch { /* toast-only */ }
  }

  private learning(): boolean {
    return this.active && this.learnT <= LEARN_WINDOW;
  }

  private startRun() {
    if (this.active || this.disposed) return;
    if (!this.inHours()) {
      this.game.hud.toast('ALARMS ASLEEP', 'Sabotage runs 20:00 to 02:00');
      return;
    }
    this.active = true;
    this.idx = 0;
    this.runT = RUN_SECS;
    this.elapsed = 0;
    this.cutCount = 0;
    this.learnT = LEARN_CYCLE;
    this.learnAcc = 0;
    this.catchCd = 0;
    this.warnedLearn = false;
    this.boxes.forEach((b) => { b.cut = false; b.pulse = 0; this.setBoxState(b); });
    this.spawnPatrol();
    this.game.bus.emit('mission', { kind: 'start', id: 'alarm-sabotage', text: 'Snip 4 alarm boxes in order before the alarm learns' });
    this.game.hud.toast('SABOTAGE LIVE', 'Cut 4 alarm boxes in order - the alarm learns every 25 seconds');
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', CX, CZ);
  }

  private setBoxState(b: AlarmBox) {
    if (b.cut) {
      b.mat.color.set(0x39e65a); b.mat.emissive.set(0x1a7a35); b.mat.emissiveIntensity = 0.5;
    } else if (this.learning() && this.boxes[this.idx] === b) {
      b.mat.color.set(0xff5533); b.mat.emissive.set(0xff2211); b.mat.emissiveIntensity = 1.1;
    } else {
      b.mat.color.set(0xffcf3f); b.mat.emissive.set(0xffaa22); b.mat.emissiveIntensity = 0.6;
    }
  }

  private spawnPatrol() {
    if (this.patrol || this.disposed || this.boxes.length === 0) return;
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.51));
    m.object.position.set(this.boxes[0].x + 2, 0, this.boxes[0].z + 2);
    m.whenReady.then(() => { if (!this.disposed && this.active) m.play('walk', 0); }).catch(() => {});
    this.group.add(m.object);
    this.patrol = m;
    this.patrolWp = 1 % this.boxes.length;
  }

  private dropPatrol() {
    if (!this.patrol) return;
    this.group.remove(this.patrol.object);
    this.patrol = null;
  }

  private snip() {
    if (!this.active) return;
    const b = this.boxes[this.idx];
    if (!b || b.cut) return;
    const midLearn = this.learning();
    if (midLearn) {
      this.runT -= 10;
      this.addHeat(50);
      this.game.hud.toast('CUT MID-LEARN!', '-10 seconds and +0.5 star - the alarm was learning');
    }
    const wanted = this.wantedLevel() > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'alarm wire snipped' });
    this.addHeat(20);
    b.cut = true;
    b.pulse = 1;
    this.cutCount++;
    this.setBoxState(b);
    this.sound('/assets/audio/kenney-interface-sounds/click_002.ogg', b.x, b.z);
    this.game.hud.toast(`WIRE SNIPPED ${this.cutCount}/4`, `${b.name}: +${pay} dollars${wanted ? ' (wanted bonus)' : ''}`);
    this.idx++;
    if (this.idx >= this.boxes.length) {
      this.endRun(true);
    }
  }

  private learnTick() {
    this.learnT -= 1;
    if (this.learnT > LEARN_WINDOW && !this.warnedLearn) {
      /* countdown only */
    }
    if (this.learnT <= LEARN_WINDOW && !this.warnedLearn) {
      this.warnedLearn = true;
      this.game.hud.toast('ALARM LEARNING', 'Cutting now costs 10 seconds and heat - wait it out');
    }
    if (this.learnT <= 0) {
      this.learnT = LEARN_CYCLE;
      this.warnedLearn = false;
      let reArmed: AlarmBox | null = null;
      for (let i = this.boxes.length - 1; i >= 0; i--) {
        if (this.boxes[i].cut) { reArmed = this.boxes[i]; break; }
      }
      if (reArmed) {
        reArmed.cut = false;
        this.cutCount = Math.max(0, this.cutCount - 1);
        this.idx = this.boxes.indexOf(reArmed);
        this.setBoxState(reArmed);
        this.game.hud.toast('ALARM LEARNED!', `${reArmed.name} re-armed - cut it again before time runs out`);
        this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', reArmed.x, reArmed.z);
      }
    }
    for (const b of this.boxes) this.setBoxState(b);
  }

  private endRun(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.dropPatrol();
    this.setHud('');
    this.targetRing.setVisible(false);
    if (ok) {
      this.completions++;
      this.game.bus.emit('mission', { kind: 'pass', id: 'alarm-sabotage' });
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'alarm sabotage complete' });
      this.game.hud.toast('ALL WIRES CUT', `+${PAY.heist} dollars - the night stays dark`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'alarm-sabotage' });
      this.game.hud.toast('SABOTAGE FAILED', 'The alarms kept their pattern');
    }
  }

  private sound(path: string, x: number, z: number) {
    try {
      (this.game as any).audio?.play(path, { volume: 0.55, position: new THREE.Vector3(x, 1.5, z) });
    } catch { /* no audio */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    this.belt?.tick(this.game);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    for (const b of this.boxes) {
      b.orb.setVisible(this.active && !b.cut);
      b.orb.setColor(this.active && this.boxes[this.idx] === b ? 0xff5533 : 0xffcf3f);
      if (b.pulse > 0) {
        b.pulse = Math.max(0, b.pulse - dt * 2);
        b.mesh.scale.setScalar(1 + b.pulse * 0.25);
      } else if (b.mesh.scale.x !== 1) b.mesh.scale.setScalar(1);
    }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    const open = this.inHours();
    if (!this.active) {
      const atStart = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
      this.startRing.setVisible(open && onFoot && atStart);
      this.targetRing.setVisible(false);
      if (open && onFoot && atStart && interact?.offer) {
        interact.offer({
          id: 'alarm-sabotage-start', x: CX, y: 1, z: CZ, r: 4, priority: 5,
          label: `Start alarm sabotage - 4 boxes, finish +${PAY.heist} dollars`,
          act: () => this.startRun(),
        });
      }
      this.setHud(atStart && !open ? 'Sabotage closed - back 20:00 to 02:00' : '');
      return;
    }
    this.startRing.setVisible(false);
    this.elapsed += dt;
    this.runT -= dt;
    if (this.runT <= 0) { this.runT = 0; this.endRun(false); return; }
    this.learnAcc += dt;
    if (this.learnAcc >= 1) { this.learnAcc -= 1; this.learnTick(); }
    const target = this.boxes[this.idx];
    if (!target) { this.endRun(false); return; }
    this.targetRing.set(target.x, 0.06, target.z, 2.6 + Math.sin(this.elapsed * 6) * 0.35);
    this.targetRing.setVisible(true);
    this.blip.x = target.x;
    this.blip.z = target.z;
    this.blip.color = this.learning() ? '#ff5533' : '#ffcf3f';
    this.game.frameBlips.push(this.blip);
    if (onFoot && interact?.offer) {
      const wanted = this.wantedLevel() > 0;
      const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
      interact.offer({
        id: `alarm-sabotage-${this.idx}`, x: target.x, y: 1.2, z: target.z, r: 3.5, priority: 7, hold: HOLD_SECS,
        label: this.learning()
          ? `Snip ${target.name} mid-learn - hold, -10 seconds, +${pay} dollars`
          : `Snip ${target.name} ${this.cutCount + 1}/4 - hold, +${pay} dollars`,
        act: () => this.snip(),
      });
    }
    if (this.patrol) {
      const k = this.patrol;
      const wp = this.boxes[this.patrolWp];
      if (wp) {
        const wdx = wp.x - k.object.position.x, wdz = wp.z - k.object.position.z;
        const dist = Math.hypot(wdx, wdz);
        if (dist > 1.2) {
          const step = Math.min(dist, PATROL_SPEED * dt);
          k.object.position.x += (wdx / dist) * step;
          k.object.position.z += (wdz / dist) * step;
          k.object.rotation.y = Math.atan2(wdx, wdz);
          k.update(dt);
        } else {
          this.patrolWp = (this.patrolWp + 1) % this.boxes.length;
        }
      }
      const cdx = p.x - k.object.position.x, cdz = p.z - k.object.position.z;
      if (Math.hypot(cdx, cdz) < 3 && this.catchCd <= 0) {
        this.runT -= 10;
        this.catchCd = CATCH_CD;
        this.game.hud.toast('SPOTTED BY PATROL!', '-10 seconds - the patrol walked in on you');
        const first = this.boxes[0];
        if (first) k.object.position.set(first.x + 2, 0, first.z + 2);
        this.patrolWp = 1 % this.boxes.length;
      }
    }
    if (this.catchCd > 0) this.catchCd -= dt;
    const mm = Math.floor(this.runT / 60), ss = Math.floor(this.runT % 60);
    this.setHud(`ALARM SABOTAGE ${this.cutCount}/4 - ${mm}:${ss < 10 ? '0' : ''}${ss} - ${target.name}${this.learning() ? ' - ALARM LEARNING' : ` - learns in ${this.learnT}s`}${this.patrol ? ' - PATROL WALKING' : ''}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      boxes: this.boxes.length,
      cut: this.cutCount,
      current: this.idx,
      timeLeft: Math.max(0, Math.round(this.runT)),
      learnIn: Math.max(0, Math.round(this.learnT)),
      learning: this.learning(),
      patrol: !!this.patrol,
      completions: this.completions,
      wantedLevel: this.wantedLevel(),
    };
  }

  dispose() {
    this.belt?.dispose(); this.belt = null;
    this.disposed = true;
    this.active = false;
    this.dropPatrol();
    for (const b of this.boxes) { b.orb.remove(); b.mat.dispose(); }
    this.targetRing.remove();
    this.startRing.remove();
    this.setHud('');
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    const seen = new Set<THREE.BufferGeometry>();
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !seen.has(m.geometry)) { seen.add(m.geometry); m.geometry.dispose(); }
    });
    delete (this.game as any).alarmSabotage;
  }
}
