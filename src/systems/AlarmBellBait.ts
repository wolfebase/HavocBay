import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -260, CZ = 60;
const NEAR = 350;
const RUN_SECS = 240;
const ARM_CYCLE = 25;
const ARMED_WINDOW = 18;
const RING_HOLD = 1;
const SHOPKEEPER_SPEED = 4.6;
const SHOPKEEPER_CD = 6;

interface Alarm {
  x: number; z: number; yaw: number; name: string;
  cycle: number;
  bell: THREE.Mesh;
  orb: InstHandle;
  swing: number;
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

export class AlarmBellBait implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private alarms: Alarm[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffcf3f', size: 10 };
  private targetRing: InstHandle;
  private startRing: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private runT = 0;
  private elapsed = 0;
  private rings = 0;
  private keeper: CharacterModel | null = null;
  private keeperCd = 0;
  private keeperWarned = false;
  private prevHour = -1;

  constructor(private game: Game) {
    (game as any).alarmBellBait = this;
    this.group.name = 'alarm-bell-bait';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.targetRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffcf3f, owner: this.group, visible: false });
    this.startRing = inst.add('ringThin', { x: CX, y: 0.06, z: CZ, scale: 2.2, color: 0x39e6ff, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false); });
  }

  private build() {
    const defs: Array<[number, number, string, number]> = [
      [-282, 30, 'Harbor Tackle', 0.35],
      [-302, 54, 'Neon Noodles', -0.3],
      [-280, 58, 'Tidewater Books', 0.2],
      [-300, 36, 'Salt & Pepper Grocer', -0.45],
    ];
    const parts: THREE.BufferGeometry[] = [];
    const palette = [0x2e7d6b, 0xd8553a, 0x3a6bd8, 0xc9a227];
    const bellGeo = new THREE.ConeGeometry(0.34, 0.55, 10);
    bellGeo.translate(0, -0.38, 0);
    const bellMat = mats.std({ color: 0xd8a83a, roughness: 0.35, metalness: 0.85 });
    defs.forEach(([x, z, name, yaw], i) => {
      const fx = Math.sin(yaw), fz = Math.cos(yaw);
      const px = x + fx * 2.6, pz = z + fz * 2.6;
      const wall = new THREE.BoxGeometry(6.4, 3.4, 0.5);
      part(parts, wall, 0x8a8f96, x - fx * 0.6, 1.7, z - fz * 0.6, yaw);
      const awn = new THREE.BoxGeometry(6.8, 0.18, 2.2);
      part(parts, awn, palette[i], x + fx * 0.7, 3.05, z + fz * 0.7, yaw);
      const door = new THREE.BoxGeometry(1.1, 2.2, 0.15);
      part(parts, door, 0x3b2a1c, x - fx * 0.2, 1.1, z - fz * 0.2, yaw);
      const win = new THREE.BoxGeometry(2.4, 1.3, 0.12);
      part(parts, win, 0x9fd8e8, x + fx * 1.4, 1.5, z + fz * 1.4, yaw);
      const sign = new THREE.BoxGeometry(3.4, 0.7, 0.14);
      part(parts, sign, 0x14181c, x + fx * 1.05, 3.6, z + fz * 1.05, yaw);
      const housing = new THREE.BoxGeometry(0.9, 0.5, 0.7);
      part(parts, housing, 0x22262b, px, 3.35, pz, yaw);
      const pole = new THREE.CylinderGeometry(0.07, 0.07, 2.6, 6);
      part(parts, pole, 0x555a60, px + fx * 0.7, 1.3, pz + fz * 0.7, yaw);
      const bell = new THREE.Mesh(bellGeo, bellMat);
      bell.position.set(px, 3.12, pz);
      bell.castShadow = false;
      bell.name = `alarm-bell-${i}`;
      this.group.add(bell);
      const orb = inst.add('orb', { x: px, y: 2.2, z: pz, scale: 0.22, color: 0xffcf3f, owner: this.group, visible: false });
      this.alarms.push({ x: px, z: pz, yaw, name, cycle: i * 5, bell, orb, swing: 0 });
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
      kit.name = 'alarm-bell-kit';
      this.group.add(kit);
    }
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 18 || h < 2;
  }

  private wanted(): { addHeat(h: number): void; level: number } | undefined {
    try { return (this.game as any).wanted ?? this.game.wanted; } catch { return undefined; }
  }

  private addHeat(h: number) {
    const w = this.wanted();
    if (w && typeof w.addHeat === 'function') { try { w.addHeat(h); } catch { /* toast-only alarms */ } }
  }

  private level(): number {
    const w = this.wanted();
    return w && typeof w.level === 'number' ? w.level : 0;
  }

  private startRun() {
    if (this.active || this.disposed) return;
    if (!this.inHours()) {
      this.game.hud.toast('ALARMS CLOSED', 'Shop alarms run 18:00 to 02:00');
      return;
    }
    this.active = true;
    this.idx = 0;
    this.runT = RUN_SECS;
    this.elapsed = 0;
    this.rings = 0;
    this.keeperCd = 0;
    this.keeperWarned = false;
    this.alarms.forEach((a, i) => { a.cycle = i * 5; a.swing = 0; });
    this.addHeat(150);
    this.game.bus.emit('mission', { kind: 'start', id: 'alarm-bell-bait', text: 'Ring 4 shop alarms and pull the cops away' });
    this.game.hud.toast('BAIT RUN', 'Heat loaded - ring the 4 shop alarms in order');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', CX, CZ);
  }

  private ringAlarm() {
    if (!this.active) return;
    const a = this.alarms[this.idx];
    if (!a) return;
    const midArm = a.cycle >= ARMED_WINDOW;
    if (midArm) {
      this.runT -= 10;
      this.game.hud.toast('MID-ARM!', '-10 seconds: that bell was still arming');
    }
    const wantedPay = this.level() > 0;
    const pay = wantedPay ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'alarm bell bait' });
    this.addHeat(-50);
    a.swing = 1;
    this.rings++;
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', a.x, a.z);
    this.game.hud.toast('BELL RUNG', `${a.name}: +${pay} dollars, a cop pulled away, -0.5 star${wantedPay ? ' (wanted bonus)' : ''}${midArm ? ' (mid-arm)' : ''}`);
    this.idx++;
    if (this.idx >= this.alarms.length) {
      this.endRun(true);
      return;
    }
    if (this.idx === this.alarms.length - 1) {
      this.spawnKeeper();
      this.keeperWarned = false;
    }
  }

  private spawnKeeper() {
    if (this.keeper || this.disposed) return;
    const a = this.alarms[this.alarms.length - 1];
    if (!a) return;
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.42));
    m.object.position.set(a.x + 1.5, 0, a.z + 1.5);
    m.whenReady.then(() => { if (!this.disposed) m.play('run', 0); }).catch(() => {});
    this.group.add(m.object);
    this.keeper = m;
  }

  private dropKeeper() {
    if (!this.keeper) return;
    this.group.remove(this.keeper.object);
    this.keeper = null;
  }

  private endRun(ok: boolean) {
    if (!this.active && !this.keeper) return;
    const wasActive = this.active;
    this.active = false;
    this.dropKeeper();
    this.setHud('');
    if (wasActive) {
      this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'alarm-bell-bait' });
      if (ok) {
        this.game.bus.emit('cash', { amount: PAY.big, reason: 'alarm bell bait complete' });
        this.game.hud.toast('ALL BELLS RUNG', `+${PAY.big} dollars - the precinct chased ghosts`);
      } else {
        this.game.hud.toast('BAIT RUN FAILED', 'The shopkeepers kept their bells quiet');
      }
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
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }

    const h = this.game.gfx.timeOfDay;
    if (Math.floor(h) !== this.prevHour) this.prevHour = Math.floor(h);
    const open = this.inHours();

    for (const a of this.alarms) {
      if (this.active) a.cycle = (a.cycle + dt) % ARM_CYCLE;
      const armed = a.cycle < ARMED_WINDOW;
      a.orb.setVisible(near);
      a.orb.setColor(this.active && this.alarms[this.idx] === a ? 0xff5533 : armed ? 0xffcf3f : 0x666666);
      if (a.swing > 0) {
        a.swing = Math.max(0, a.swing - dt * 1.6);
        a.bell.rotation.z = Math.sin(this.elapsed * 22) * 0.55 * a.swing;
        a.bell.rotation.x = Math.cos(this.elapsed * 18) * 0.3 * a.swing;
      } else {
        a.bell.rotation.z = 0;
        a.bell.rotation.x = 0;
      }
    }

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;

    if (!this.active) {
      this.startRing.setVisible(open && onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36);
      this.targetRing.setVisible(false);
      if (open && onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36 && interact?.offer) {
        interact.offer({
          id: 'alarm-bell-bait-start', x: CX, y: 1, z: CZ, r: 4, priority: 5,
          label: `Start alarm bait run - 4 bells, heat +150, finish +${PAY.big} dollars`,
          act: () => this.startRun(),
        });
      }
      this.setHud(open || (p.x - CX) ** 2 + (p.z - CZ) ** 2 > 900
        ? ''
        : 'Shop alarms closed - back 18:00 to 02:00');
      return;
    }

    this.startRing.setVisible(false);
    this.elapsed += dt;
    this.runT -= dt;
    if (this.runT <= 0) { this.runT = 0; this.endRun(false); return; }

    const target = this.alarms[this.idx];
    if (!target) { this.endRun(false); return; }
    const armed = target.cycle < ARMED_WINDOW;
    this.targetRing.set(target.x, 0.06, target.z, 2.6 + Math.sin(this.elapsed * 6) * 0.35);
    this.targetRing.setVisible(true);
    this.blip.x = target.x;
    this.blip.z = target.z;
    this.blip.color = armed ? '#ffcf3f' : '#ff5533';
    this.game.frameBlips.push(this.blip);

    if (onFoot && interact?.offer) {
      interact.offer({
        id: `alarm-bell-bait-${this.idx}`, x: target.x, y: 1.2, z: target.z, r: 3.5, priority: 7, hold: RING_HOLD,
        label: armed
          ? `Ring ${target.name} - hold, +${PAY.petty} dollars, cop pulled away`
          : `Ring ${target.name} mid-arm - hold, -10 seconds`,
        act: () => this.ringAlarm(),
      });
    }

    if (this.idx === this.alarms.length - 1 && this.keeper) {
      const k = this.keeper;
      const kx = k.object.position.x, kz = k.object.position.z;
      const ddx = p.x - kx, ddz = p.z - kz;
      const dist = Math.hypot(ddx, ddz);
      if (dist > 0.1) {
        const step = Math.min(dist, SHOPKEEPER_SPEED * dt);
        k.object.position.x += (ddx / dist) * step;
        k.object.position.z += (ddz / dist) * step;
        k.object.rotation.y = Math.atan2(ddx, ddz);
        k.update(dt);
      }
      if (!this.keeperWarned && dist < 14) {
        this.keeperWarned = true;
        this.game.hud.toast('SHOPKEEPER!', 'He is rushing the last bell - do not let him reach you');
      }
      if (dist < 3 && this.keeperCd <= 0) {
        this.runT -= 10;
        this.keeperCd = SHOPKEEPER_CD;
        this.keeperWarned = false;
        this.game.hud.toast('CAUGHT!', '-10 seconds - the shopkeeper grabbed you');
        const a = this.alarms[this.alarms.length - 1];
        if (a) k.object.position.set(a.x + 1.5, 0, a.z + 1.5);
      }
    }
    if (this.keeperCd > 0) this.keeperCd -= dt;

    const mm = Math.floor(this.runT / 60), ss = Math.floor(this.runT % 60);
    this.setHud(`BELL BAIT ${this.rings}/4 - ${mm}:${ss < 10 ? '0' : ''}${ss} - ${target.name} ${armed ? 'ARMED' : 'ARMING - ring costs 10s'}${this.keeper ? ' - SHOPKEEPER NEAR' : ''}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      bells: this.alarms.length,
      ringed: this.rings,
      current: this.idx,
      timeLeft: Math.max(0, Math.round(this.runT)),
      wantedLevel: this.level(),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.dropKeeper();
    for (const a of this.alarms) a.orb.remove();
    this.targetRing.remove();
    this.startRing.remove();
    this.setHud('');
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const child of [...this.group.children]) {
      const m = child as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    }
    delete (this.game as any).alarmBellBait;
  }
}
