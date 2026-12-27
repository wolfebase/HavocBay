import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';

const CX = 424, CZ = 152;
const NEAR = 300;
const RUN_SECS = 240;
const NOTCHES = 36;
const VIEW = 13, HALF = 0.55;
const _m = new THREE.Matrix4();
const _col = new THREE.Color();
const _eye = new THREE.Vector3();
const _you = new THREE.Vector3();

interface Safe {
  x: number; z: number; name: string;
  dial: number; stage: number; target: number;
  lockT: number; opened: boolean; warm: boolean;
  ring: InstHandle; dialMesh: THREE.Mesh; dialMat: THREE.MeshStandardMaterial;
}
interface Guard { model: CharacterModel; x: number; z: number; yaw: number; wp: number; alert: number; seeT: number; spotCd: number; cone: THREE.Mesh; coneMat: THREE.MeshBasicMaterial; }

const SAFE_DEFS: Array<[number, number, string]> = [
  [424, 140, 'North Safe'], [424, 180, 'South Safe'], [436, 152, 'East Safe'],
];
const WPS: Array<[number, number]> = [[424, 144], [436, 152], [419, 152], [424, 152]];

function flatTint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const a = new Float32Array(n.getAttribute('position').count * 3);
  for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}

export class SafeDialHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private safes: Safe[] = [];
  private guards: Guard[] = [];
  private safeBatch!: InstBatch;
  private dialGeo!: THREE.CylinderGeometry;
  private kitMat = mats.unique({ color: 0x22262b, roughness: 0.5, metalness: 0.6, emissive: 0xffcf3f, emissiveIntensity: 0.7 });
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private startRing!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private runT = 0;
  private acc = 0;
  private openedCount = 0;
  private completions = 0;
  private geoToDispose: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).safeDialHeist = this;
    this.group.name = 'safe-dial-heist';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false); });
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const board = new THREE.BoxGeometry(4.6, 3.2, 0.5); flatTint(board, 0x39424a); board.translate(CX, 1.6, CZ); parts.push(board);
    const roof = new THREE.BoxGeometry(5.4, 0.18, 1.5); flatTint(roof, 0xffd23f); roof.translate(CX, 3.3, CZ); parts.push(roof);
    const post = new THREE.CylinderGeometry(0.08, 0.1, 3.2, 6); flatTint(post, 0x555a60); post.translate(CX + 1.4, 1.6, CZ); parts.push(post);
    const lamp = new THREE.SphereGeometry(0.16, 8, 6); flatTint(lamp, 0xffcf3f); lamp.translate(CX + 1.4, 3.3, CZ); parts.push(lamp);
    const arrow = new THREE.BoxGeometry(0.5, 0.14, 0.14); flatTint(arrow, 0xff4433); arrow.translate(CX - 1.6, 2.6, CZ + 0.3); parts.push(arrow);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geoToDispose.push(geo);
      const kit = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.1 }));
      kit.castShadow = false; kit.receiveShadow = true; kit.matrixAutoUpdate = false; kit.updateMatrix();
      kit.name = 'safe-dial-kit'; kit.userData.noBatch = true;
      this.group.add(kit);
    }
    const lampGeo = new THREE.SphereGeometry(0.22, 8, 6);
    this.geoToDispose.push(lampGeo);
    const lampMesh = new THREE.Mesh(lampGeo, this.kitMat);
    lampMesh.position.set(CX - 0.6, 2.5, CZ + 0.4); lampMesh.castShadow = false; lampMesh.userData.noBatch = true;
    this.group.add(lampMesh);
    this.safeBatch = inst.batch('box', SAFE_DEFS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.1, 1.2, 0.7), color: 0x2a4a6b });
    this.dialGeo = new THREE.CylinderGeometry(0.28, 0.28, 0.14, 12);
    this.geoToDispose.push(this.dialGeo);
    for (let i = 0; i < SAFE_DEFS.length; i++) {
      const [x, z, name] = SAFE_DEFS[i];
      _m.makeTranslation(x, 0.6, z);
      this.safeBatch.setMatrixAt(i, _m);
      this.safeBatch.setColorAt(i, _col.setHex(0x2a4a6b));
      const dialMat = mats.unique({ color: 0x111111, roughness: 0.35, metalness: 0.7, emissive: 0xffcf3f, emissiveIntensity: 0.8 });
      const dialMesh = new THREE.Mesh(this.dialGeo, dialMat);
      dialMesh.position.set(x, 1.28, z); dialMesh.castShadow = false; dialMesh.userData.noBatch = true;
      this.group.add(dialMesh);
      const ring = inst.add('ring', { x, y: 0.06, z, scale: 2.2, color: 0xffd23f, owner: this.group, visible: false });
      this.safes.push({ x, z, name, dial: 0, stage: 0, target: 0, lockT: 0, opened: false, warm: false, ring, dialMesh, dialMat });
    }
    this.safeBatch.instanceMatrix.needsUpdate = true;
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 0 && h < 4; }
  private addHeat(h: number) {
    try { const w = (this.game as any).wanted ?? this.game.wanted; if (w && typeof w.addHeat === 'function') w.addHeat(h); } catch { /* toast-only */ }
  }
  private sound(path: string, x: number, z: number, vol = 0.55) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(x, 1.5, z) }); } catch { /* no audio */ }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  start() { this.begin(); }
  stop() { this.end(false); }

  private begin() {
    if (this.active || this.disposed) return;
    this.active = true; this.runT = RUN_SECS; this.openedCount = 0; this.acc = 0;
    for (let i = 0; i < this.safes.length; i++) {
      const s = this.safes[i];
      s.opened = false; s.stage = 0; s.lockT = 0; s.warm = false;
      s.dial = Math.floor(Math.random() * NOTCHES);
      s.target = this.nextTarget(s.dial);
      s.ring.setVisible(false);
      s.ring.setColor(0xffd23f);
      s.dialMat.emissive.setHex(0xffcf3f); s.dialMat.emissiveIntensity = 0.8;
      this.safeBatch.setColorAt(i, _col.setHex(0x2a4a6b));
      this.syncDial(s);
    }
    this.spawnGuards();
    this.game.bus.emit('mission', { kind: 'start', id: 'safe-dial-heist', text: 'Crack 3 safes - turn against the arrow' });
    this.game.hud.toast('SAFE HEIST LIVE', 'Turn the dial AGAINST the red arrow. Overshoot and it locks.');
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', CX, CZ);
  }

  private nextTarget(fromDial: number): number {
    const dist = 6 + Math.floor(Math.random() * 13);
    return ((fromDial - dist) % NOTCHES + NOTCHES) % NOTCHES;
  }

  private syncDial(s: Safe) {
    s.dialMesh.rotation.y = (s.dial / NOTCHES) * Math.PI * 2;
  }

  private current(): Safe | undefined { return this.safes[this.openedCount]; }

  private turn(s: Safe, step: number) {
    if (!this.active || s.opened || this.current() !== s || s.lockT > 0) return;
    const prev = s.dial;
    const dPrev = ((prev - s.target) % NOTCHES + NOTCHES) % NOTCHES;
    s.dial = ((prev - step) % NOTCHES + NOTCHES) % NOTCHES;
    const dNew = ((s.dial - s.target) % NOTCHES + NOTCHES) % NOTCHES;
    this.syncDial(s);
    if (s.dial === s.target) {
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', s.x, s.z, 0.65);
      s.dialMat.emissive.setHex(0x39e65a); s.dialMat.emissiveIntensity = 1.2;
      s.stage++;
      if (s.stage >= 3) { this.openSafe(s); return; }
      s.target = this.nextTarget(s.dial);
      this.game.hud.toast(`${s.name} CLICK ${s.stage}/3`, 'Stage cracked - keep turning against the arrow');
      return;
    }
    if (dNew > dPrev) {
      s.lockT = 5;
      this.runT = Math.max(0, this.runT - 10);
      this.addHeat(25);
      s.dialMat.emissive.setHex(0xff4433); s.dialMat.emissiveIntensity = 1.4;
      this.game.bus.emit('crime', { kind: 'safe-dial-overshoot', heat: 0, position: this.game.player.position.clone() });
      this.game.hud.toast('DIAL LOCKED!', 'You overshot the click - +25 heat, -10 seconds, 5 second lock');
      this.sound('/assets/audio/kenney-impact-sounds/thud_001.ogg', s.x, s.z, 0.7);
      return;
    }
    s.warm = dNew >= 1 && dNew <= 3;
    if (s.warm) {
      this.sound('/assets/audio/kenney-interface-sounds/click_002.ogg', s.x, s.z, 0.7);
      s.dialMat.emissive.setHex(0xffc833); s.dialMat.emissiveIntensity = 1.0;
    } else {
      this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', s.x, s.z, 0.4);
      s.dialMat.emissive.setHex(0xffcf3f); s.dialMat.emissiveIntensity = 0.8;
    }
  }

  private openSafe(s: Safe) {
    s.opened = true;
    const idx = this.safes.indexOf(s);
    this.safeBatch.setColorAt(idx, _col.setHex(0x2a6b3a));
    s.dialMat.emissive.setHex(0x39e65a); s.dialMat.emissiveIntensity = 1.2;
    s.ring.setColor(0x39e65a);
    this.openedCount++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'safe dial heist safe' });
    this.game.hud.toast(`SAFE OPEN ${this.openedCount}/3`, `+${PAY.job} dollars - ${this.openedCount >= 3 ? 'all three!' : 'next safe blipped'}`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', s.x, s.z, 0.65);
    if (this.openedCount >= this.safes.length) { this.end(true); return; }
    const next = this.current();
    if (next) { next.dial = Math.floor(Math.random() * NOTCHES); next.stage = 0; next.target = this.nextTarget(next.dial); this.syncDial(next); }
  }

  private spawnGuards() {
    this.dropGuards();
    for (let i = 0; i < 3; i++) {
      const [x, z] = WPS[i];
      const m = new CharacterModel(MODELS.man);
      try { m.applyLook(randomLook('police', false, () => 0.41 + i * 0.13)); } catch { /* default look */ }
      m.object.position.set(x, 0, z);
      m.whenReady.then(() => { if (!this.disposed && this.active) { try { m.play('walk', 0); } catch { /* clip optional */ } } }).catch(() => {});
      this.group.add(m.object);
      const coneGeo = new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
      const coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false });
      const cone = new THREE.Mesh(coneGeo, coneMat);
      cone.position.set(x, 0.08, z); cone.castShadow = false; cone.userData.noBatch = true;
      this.group.add(cone);
      this.geoToDispose.push(coneGeo);
      this.guards.push({ model: m, x, z, yaw: 0, wp: (i + 1) % WPS.length, alert: 0, seeT: 0, spotCd: 0, cone, coneMat });
    }
  }

  private dropGuards() {
    for (const g of this.guards) {
      this.group.remove(g.model.object);
      this.group.remove(g.cone);
      g.coneMat.dispose();
    }
    this.guards.length = 0;
  }

  private stepGuard(g: Guard, dt: number) {
    const w = WPS[g.wp];
    if (w) {
      const dx = w[0] - g.x, dz = w[1] - g.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 1.4) {
        const step = Math.min(dist, 3.2 * dt);
        g.x += (dx / dist) * step; g.z += (dz / dist) * step;
        g.yaw = Math.atan2(dx, dz);
        try { g.model.locomote(3.2); } catch { /* clip optional */ }
      } else g.wp = (g.wp + 1) % WPS.length;
    }
    g.model.object.position.set(g.x, 0, g.z);
    g.model.object.rotation.y = g.yaw;
    try { g.model.update(dt); } catch { /* not ready */ }
    g.cone.position.set(g.x, 0.08, g.z);
    g.cone.rotation.y = g.yaw;
    g.seeT -= dt;
    const p = this.game.player.position;
    const dx = p.x - g.x, dz = p.z - g.z;
    const dist = Math.hypot(dx, dz);
    if (g.seeT <= 0 && dist < VIEW && dist > 0.5 && !this.game.player.vehicle) {
      g.seeT = 0.2;
      const off = Math.atan2(dx, dz) - g.yaw;
      const inCone = Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF;
      if (inCone && los(this.game, _eye.set(g.x, 1.6, g.z), _you.set(p.x, p.y + 0.6, p.z))) g.alert = Math.min(1, g.alert + 0.34);
      else g.alert = Math.max(0, g.alert - 0.34);
    } else g.alert = Math.max(0, g.alert - dt * 0.25);
    g.coneMat.color.setHex(g.alert > 0.6 ? 0xff4433 : g.alert > 0.05 ? 0xffc833 : 0x66ff99);
    if (g.spotCd > 0) g.spotCd -= dt;
    if (g.alert >= 1 && g.spotCd <= 0) {
      g.spotCd = 8; g.alert = 0.4;
      this.addHeat(50);
      this.game.hud.toast('GUARD SPOTTED YOU!', '+50 heat - break line of sight');
      this.sound('/assets/audio/kenney-impact-sounds/thud_002.ogg', g.x, g.z);
    }
  }

  private end(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.dropGuards();
    for (const s of this.safes) s.ring.setVisible(false);
    this.setHud('');
    if (ok) {
      this.completions++;
      this.game.bus.emit('mission', { kind: 'pass', id: 'safe-dial-heist' });
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'safe dial heist' });
      this.game.hud.toast('HEIST COMPLETE', `All 3 safes: +${PAY.heist} dollars bonus`);
    } else if (this.runT <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'safe-dial-heist' });
      this.game.hud.toast('HEIST FAILED', 'The safes stayed shut');
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    const cur = this.current();
    return { active: this.active, visible: this.group.visible, opened: this.openedCount, timeLeft: Math.max(0, Math.round(this.runT)), dial: cur ? cur.dial : -1, stage: cur ? cur.stage : -1, locked: cur ? cur.lockT > 0 : false, guards: this.guards.length, completions: this.completions };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.dropGuards();
    for (const s of this.safes) { s.ring.remove(); s.dialMat.dispose(); }
    this.startRing.remove();
    this.safeBatch.dispose();
    this.kitMat.dispose();
    this.setHud('');
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geoToDispose) g.dispose();
    delete (this.game as any).safeDialHeist;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    if (!this.active) {
      const open = this.inHours();
      const atStart = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
      this.startRing.setVisible(open && onFoot && atStart);
      for (const s of this.safes) s.ring.setVisible(false);
      if (open && onFoot && atStart && interact?.offer) {
        interact.offer({ id: 'safe-dial-start', x: CX, y: 1, z: CZ, r: 4, priority: 5, label: `Start safe dial heist - 3 safes, finish +${PAY.heist} dollars`, act: () => this.begin() });
      }
      this.setHud(atStart && !open ? 'Safe heist closed - back 00:00 to 04:00' : '');
      return;
    }
    this.startRing.setVisible(false);
    this.runT -= d;
    if (this.runT <= 0) { this.runT = 0; this.end(false); return; }
    const cur = this.current();
    if (cur) {
      if (cur.lockT > 0) {
        cur.lockT -= d;
        if (cur.lockT <= 0) { cur.lockT = 0; cur.dialMat.emissive.setHex(0xffcf3f); cur.dialMat.emissiveIntensity = 0.8; }
      }
      this.blip.x = cur.x; this.blip.z = cur.z;
      this.game.frameBlips.push(this.blip);
      for (const s of this.safes) s.ring.setVisible(s === cur && cur.lockT <= 0);
      if (onFoot && interact?.offer) {
        const dist2 = (p.x - cur.x) ** 2 + (p.z - cur.z) ** 2;
        if (dist2 < 16 && cur.lockT <= 0) {
          interact.offer({ id: 'safe-dial-turn', x: cur.x, y: 1.2, z: cur.z, r: 4, priority: 7, label: `Turn dial against the arrow - 3 notches (stage ${cur.stage + 1}/3)`, act: () => this.turn(cur, 3) });
          if (dist2 < 4.84) {
            interact.offer({ id: 'safe-dial-nudge', x: cur.x, y: 1.2, z: cur.z, r: 2.2, priority: 8, label: `Nudge dial 1 notch against the arrow (stage ${cur.stage + 1}/3)`, act: () => this.turn(cur, 1) });
          }
        }
      }
    }
    this.acc += d;
    if (this.acc >= 1) {
      this.acc -= 1;
      if (cur && cur.lockT <= 0) {
        const dist = ((cur.dial - cur.target) % NOTCHES + NOTCHES) % NOTCHES;
        cur.warm = dist >= 1 && dist <= 3;
        if (cur.warm && cur.stage < 3) cur.dialMat.emissive.setHex(0xffc833);
      }
    }
    for (const g of this.guards) this.stepGuard(g, d);
    this.kitMat.emissiveIntensity = 0.5 + Math.sin(this.game.time * 3) * 0.35;
    if (cur) {
      const mm = Math.floor(Math.max(0, this.runT) / 60), ss = Math.floor(Math.max(0, this.runT) % 60);
      const state = cur.lockT > 0 ? `LOCKED ${Math.ceil(cur.lockT)}s` : cur.warm ? `DIAL WARM - CREEP WITH 1-NOTCH NUDGE` : 'TURN AGAINST THE ARROW - CREEP TO THE CLICK';
      this.setHud(`SAFE HEIST ${this.openedCount}/3 - ${mm}:${ss < 10 ? '0' : ''}${ss} - ${state}`);
    } else this.setHud('');
  }
}
