import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';

const CX = 410, CZ = 287;
const START = { x: 421, z: 287 };
const DOOR_A = { x: 421, z: 283 };
const DOOR_B = { x: 399, z: 287 };
const NEAR = 300, KEY_DECAY = 90, RUN_SECS = 240, VIEW = 13, HALF = 0.55;
const _m = new THREE.Matrix4();
const _col = new THREE.Color();
const _eye = new THREE.Vector3();
const _you = new THREE.Vector3();
const WPS: Array<[number, number]> = [[421, 287], [410, 287], [399, 287], [410, 283], [410, 291], [421, 291]];

interface Guard { model: CharacterModel; x: number; z: number; yaw: number; wp: number; alert: number; seeT: number; spotCd: number; cone: THREE.Mesh; coneMat: THREE.MeshBasicMaterial; }

function flatTint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const a = new Float32Array(n.getAttribute('position').count * 3);
  for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}

export class TwoKeyVaultHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private guards: Guard[] = [];
  private keyBatch!: InstBatch;
  private doorA!: THREE.Mesh;
  private doorB!: THREE.Mesh;
  private doorAMat = mats.unique({ color: 0x8a6a2a, roughness: 0.35, metalness: 0.8, emissive: 0xffaa22, emissiveIntensity: 0.4 });
  private doorBMat = mats.unique({ color: 0x2a7a8a, roughness: 0.35, metalness: 0.8, emissive: 0x22ccff, emissiveIntensity: 0.4 });
  private blip: Blip = { x: DOOR_A.x, z: DOOR_A.z, color: '#ffd23f', size: 9 };
  private startRing!: InstHandle;
  private ringA!: InstHandle;
  private ringB!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: 'key1' | 'key2' | 'doors' | 'done' = 'done';
  private runT = 0;
  private decay = 0;
  private decayed = false;
  private penaltyDone = false;
  private key1Held = false;
  private key2Held = false;
  private doorAOpen = false;
  private doorBOpen = false;
  private acc = 0;
  private completions = 0;
  private geoToDispose: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).twoKeyVaultHeist = this;
    this.group.name = 'two-key-vault-heist';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.startRing = inst.add('ring', { x: START.x, y: 0.06, z: START.z, scale: 3, color: 0xffd23f, owner: this.group, visible: false });
    this.ringA = inst.add('ring', { x: DOOR_A.x, y: 0.06, z: DOOR_A.z, scale: 2.2, color: 0xffd23f, owner: this.group, visible: false });
    this.ringB = inst.add('ring', { x: DOOR_B.x, y: 0.06, z: DOOR_B.z, scale: 2.2, color: 0x22ccff, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({ key: 'two-key-vault', name: 'VAULT KEYS', glyph: 'K', bg: '#8a6a2a', rows: () => [
        { t: 'Two-Key Vault', s: this.active ? `${this.phase.toUpperCase()} - ${Math.max(0, Math.ceil(this.runT))}s left` : '22:00-03:00 - two keys, one decays', c: '#ffd23f' },
        { t: 'Start heist', s: `${PAY.heist} dollars`, act: () => this.start() },
      ] });
    }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) => {
      flatTint(g, hex); g.rotateY(ry); g.translate(x, y, z); parts.push(g);
    };
    add(new THREE.BoxGeometry(2.2, 6, 18), 0x39424a, 425, 3, 287); // east vault wall
    add(new THREE.BoxGeometry(3.2, 0.25, 19.2), 0x8a6a2a, 425, 6.1, 287); // roof trim
    add(new THREE.BoxGeometry(0.4, 5.6, 0.5), 0x555a60, 423.6, 2.8, 278.5);
    add(new THREE.BoxGeometry(0.4, 5.6, 0.5), 0x555a60, 423.6, 2.8, 295.5);
    add(new THREE.BoxGeometry(1.6, 3.2, 18.4), 0x2b3339, 426.3, 1.6, 287); // back wall
    add(new THREE.BoxGeometry(10, 4.6, 2.2), 0x39424a, 396, 2.3, 287); // west annex
    add(new THREE.BoxGeometry(11.2, 0.22, 3.2), 0x2a7a8a, 396, 4.7, 287);
    add(new THREE.BoxGeometry(0.5, 4.2, 0.5), 0x555a60, 397.6, 2.1, 282.5);
    add(new THREE.BoxGeometry(0.5, 4.2, 0.5), 0x555a60, 397.6, 2.1, 291.5);
    add(new THREE.BoxGeometry(1.8, 1.1, 0.3), 0xffd23f, 423.7, 3.4, 283); // door A lintel glow
    add(new THREE.BoxGeometry(1.8, 1.1, 0.3), 0x22ccff, 397.6, 3.4, 287); // door B lintel glow
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geoToDispose.push(geo);
      const vault = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.2 }));
      vault.castShadow = false; vault.receiveShadow = true; vault.matrixAutoUpdate = false; vault.updateMatrix();
      vault.name = 'two-key-vault'; vault.userData.noBatch = true;
      this.group.add(vault);
    }
    const doorGeo = new THREE.BoxGeometry(1.8, 2.6, 0.25);
    this.geoToDispose.push(doorGeo);
    this.doorA = new THREE.Mesh(doorGeo, this.doorAMat);
    this.doorA.position.set(DOOR_A.x + 0.6, 1.3, DOOR_A.z); this.doorA.castShadow = false; this.doorA.userData.noBatch = true;
    this.group.add(this.doorA);
    this.doorB = new THREE.Mesh(doorGeo, this.doorBMat);
    this.doorB.position.set(DOOR_B.x - 0.6, 1.3, DOOR_B.z); this.doorB.castShadow = false; this.doorB.userData.noBatch = true;
    this.group.add(this.doorB);
    props.add(this.group, 'stall', { x: START.x, z: START.z, rotY: -Math.PI / 2, text: 'KEYS', color: 0xffd23f });
    props.add(this.group, 'neon', { x: START.x, y: 4.2, z: START.z, rotY: -Math.PI / 2, text: 'KEYS', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: 418.5, z: 292.5 });
    props.add(this.group, 'lamp', { x: 401.5, z: 281.5 });
    props.add(this.group, 'crates', { x: 422.5, z: 291.5, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: 397.5, z: 291.5, rotY: -0.2 });
    this.keyBatch = inst.batch('orb', 2, { owner: this.group, base: new THREE.Matrix4().makeScale(0.28, 0.28, 0.28) });
    _m.makeTranslation(DOOR_A.x, 1.1, DOOR_A.z); this.keyBatch.setMatrixAt(0, _m);
    this.keyBatch.setColorAt(0, _col.setHex(0xffd23f));
    _m.makeTranslation(DOOR_B.x, 1.1, DOOR_B.z); this.keyBatch.setMatrixAt(1, _m);
    this.keyBatch.setColorAt(1, _col.setHex(0x22ccff));
    this.keyBatch.handles[0].setVisible(false);
    this.keyBatch.handles[1].setVisible(false);
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 22 || h < 3; }
  private addHeat(h: number) { try { const w = (this.game as any).wanted ?? this.game.wanted; if (w && typeof w.addHeat === 'function') w.addHeat(h); } catch { /* toast-only */ } }
  private sound(path: string, x: number, z: number) { try { (this.game as any).audio?.play(path, { volume: 0.55, position: new THREE.Vector3(x, 1.5, z) }); } catch { /* no audio */ } }
  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }
  private near(x: number, z: number, r: number): boolean { const p = this.game.player.position; return (p.x - x) ** 2 + (p.z - z) ** 2 < r * r; }

  start() {
    if (this.active || this.disposed) return;
    if (!this.inHours()) { this.game.hud.toast('VAULT AT REST', 'The key crew works 22:00 to 03:00'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT ONLY', 'Park the car and take the first key'); return; }
    this.active = true; this.phase = 'key1'; this.runT = RUN_SECS; this.decay = 0; this.decayed = false; this.penaltyDone = false;
    this.key1Held = false; this.key2Held = false; this.doorAOpen = false; this.doorBOpen = false; this.acc = 0;
    this.doorAMat.emissive.setHex(0xffaa22); this.doorAMat.emissiveIntensity = 0.4;
    this.doorBMat.emissive.setHex(0x22ccff); this.doorBMat.emissiveIntensity = 0.4;
    this.keyBatch.handles[0].setVisible(true);
    this.keyBatch.handles[1].setVisible(false);
    this.spawnGuards();
    this.game.bus.emit('mission', { kind: 'start', id: 'two-key-vault-heist', text: 'Take both keys, beat the decay, open both vault doors' });
    this.game.hud.toast('TWO-KEY HEIST LIVE', 'Take the first key at door A - the second will decay');
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', START.x, START.z);
  }

  private takeKey1() {
    if (!this.active || this.phase !== 'key1' || this.key1Held) return;
    this.key1Held = true; this.phase = 'key2'; this.decay = KEY_DECAY; this.decayed = false; this.penaltyDone = false;
    this.keyBatch.handles[0].setVisible(false);
    this.keyBatch.handles[1].setVisible(true);
    this.game.hud.toast('FIRST KEY TAKEN', 'Second key spawned at door B - it decays in 90 seconds');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', DOOR_A.x, DOOR_A.z);
  }

  private takeKey2() {
    if (!this.active || this.phase !== 'key2' || this.key2Held) return;
    this.key2Held = true; this.phase = 'doors';
    this.keyBatch.handles[1].setVisible(false);
    this.game.hud.toast('SECOND KEY TAKEN', 'Both keys live - open both doors before the timer runs out');
    this.sound('/assets/audio/kenney-interface-sounds/bong_002.ogg', DOOR_B.x, DOOR_B.z);
  }

  private openDoor(which: 'A' | 'B') {
    if (!this.active || this.phase !== 'doors') return;
    if (which === 'A' && this.doorAOpen) return;
    if (which === 'B' && this.doorBOpen) return;
    if (which === 'A') {
      this.doorAOpen = true; this.doorAMat.emissive.setHex(0x22aa44); this.doorAMat.emissiveIntensity = 1.2;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'two-key vault door A' });
      this.game.hud.toast('DOOR A OPEN', `+${PAY.job} dollars - door B still shut`);
    } else {
      this.doorBOpen = true; this.doorBMat.emissive.setHex(0x22aa44); this.doorBMat.emissiveIntensity = 1.2;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'two-key vault door B' });
      this.game.hud.toast('DOOR B OPEN', `+${PAY.job} dollars - door A still shut`);
    }
    this.sound('/assets/audio/kenney-impact-sounds/thud_001.ogg', which === 'A' ? DOOR_A.x : DOOR_B.x, which === 'A' ? DOOR_A.z : DOOR_B.z);
    if (this.doorAOpen && this.doorBOpen) this.finish(true);
  }

  private spawnGuards() {
    this.dropGuards();
    const defs: Array<[number, number]> = [[421, 287], [410, 287], [399, 287]];
    for (let i = 0; i < defs.length; i++) {
      const [x, z] = defs[i];
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.53 + i * 0.11));
      m.object.position.set(x, 0, z);
      m.whenReady.then(() => { if (!this.disposed && this.active) m.play('walk', 0); }).catch(() => {});
      this.group.add(m.object);
      const coneGeo = new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
      const coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.2, depthWrite: false });
      const cone = new THREE.Mesh(coneGeo, coneMat);
      cone.position.set(x, 0.08, z); cone.castShadow = false; cone.userData.noBatch = true;
      this.group.add(cone);
      this.geoToDispose.push(coneGeo);
      this.guards.push({ model: m, x, z, yaw: 0, wp: (i + 1) % WPS.length, alert: 0, seeT: 0, spotCd: 0, cone, coneMat });
    }
  }

  private dropGuards() {
    for (const g of this.guards) { this.group.remove(g.model.object); this.group.remove(g.cone); g.coneMat.dispose(); }
    this.guards.length = 0;
  }

  private stepGuard(g: Guard, dt: number) {
    const w = WPS[g.wp];
    if (w) {
      const dx = w[0] - g.x, dz = w[1] - g.z, dist = Math.hypot(dx, dz);
      if (dist > 1.4) {
        const step = Math.min(dist, 3.2 * dt);
        g.x += (dx / dist) * step; g.z += (dz / dist) * step; g.yaw = Math.atan2(dx, dz);
        g.model.locomote(3.2);
      } else g.wp = (g.wp + 1) % WPS.length;
    }
    g.model.object.position.set(g.x, 0, g.z);
    g.model.object.rotation.y = g.yaw;
    g.model.update(dt);
    g.cone.position.set(g.x, 0.08, g.z); g.cone.rotation.y = g.yaw;
    g.seeT -= dt;
    const p = this.game.player.position;
    const dx = p.x - g.x, dz = p.z - g.z, dist = Math.hypot(dx, dz);
    if (g.seeT <= 0 && dist < VIEW && dist > 0.5 && !this.game.player.vehicle) {
      g.seeT = 0.2;
      const off = Math.atan2(dx, dz) - g.yaw;
      if (Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF && los(this.game, _eye.set(g.x, 1.6, g.z), _you.set(p.x, p.y + 0.6, p.z))) g.alert = Math.min(1, g.alert + 0.34);
      else g.alert = Math.max(0, g.alert - 0.34);
    } else g.alert = Math.max(0, g.alert - dt * 0.25);
    g.coneMat.color.setHex(g.alert > 0.6 ? 0xff4433 : g.alert > 0.05 ? 0xffc833 : 0x66ff99);
    if (g.spotCd > 0) g.spotCd -= dt;
    if (g.alert >= 1 && g.spotCd <= 0) {
      g.spotCd = 8; g.alert = 0.4;
      this.addHeat(25);
      this.game.hud.toast('GUARD SPOTTED YOU!', '+25 heat - break line of sight');
    }
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false; this.phase = 'done';
    this.dropGuards();
    this.keyBatch.handles[0].setVisible(false);
    this.keyBatch.handles[1].setVisible(false);
    this.ringA.setVisible(false); this.ringB.setVisible(false); this.startRing.setVisible(false);
    this.setHud('');
    if (ok) {
      this.completions++;
      this.game.bus.emit('mission', { kind: 'pass', id: 'two-key-vault-heist' });
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'two-key vault heist' });
      this.game.hud.toast('VAULT OPENED', `Both doors: +${PAY.heist} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'two-key-vault-heist' });
      this.game.hud.toast('HEIST FAILED', 'The vault stayed shut');
    }
  }

  stop() { if (this.active) this.finish(false); }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, phase: this.phase, decay: Math.max(0, Math.round(this.decay)), decayed: this.decayed, key1: this.key1Held, key2: this.key2Held, doorA: this.doorAOpen, doorB: this.doorBOpen, timeLeft: Math.max(0, Math.round(this.runT)), guards: this.guards.length, completions: this.completions };
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.dropGuards();
    this.startRing.remove(); this.ringA.remove(); this.ringB.remove();
    this.keyBatch.dispose();
    this.doorAMat.dispose(); this.doorBMat.dispose();
    this.setHud(''); this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geoToDispose) g.dispose();
    delete (this.game as any).twoKeyVaultHeist;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    if (!this.active) {
      const open = this.inHours();
      const atStart = this.near(START.x, START.z, 6);
      this.startRing.setVisible(open && onFoot && atStart);
      this.ringA.setVisible(false); this.ringB.setVisible(false);
      if (open && onFoot && atStart && interact?.offer) {
        interact.offer({ id: 'two-key-vault-start', x: START.x, y: 1, z: START.z, r: 4, priority: 5, label: `Start two-key vault heist - both doors +${PAY.heist} dollars`, act: () => this.start() });
      }
      this.setHud(atStart && !open ? 'Vault heist closed - back 22:00 to 03:00' : '');
      return;
    }
    this.startRing.setVisible(false);
    this.runT -= d;
    if (this.runT <= 0) { this.runT = 0; this.finish(false); return; }
    // 1 Hz decay check, only while the player is near the vault (busy() keeps phones loaded)
    this.acc += d;
    if (this.acc >= 1) {
      this.acc -= 1;
      if ((this.phase === 'key2' || this.phase === 'doors') && this.decay > 0) {
        this.decay -= 1;
        if (this.decay <= 0 && !this.penaltyDone) {
          this.decay = 0; this.decayed = true; this.penaltyDone = true;
          this.runT = Math.max(0, this.runT - 10);
          this.addHeat(15);
          this.game.bus.emit('crime', { kind: 'two-key-vault-decay', heat: 0, position: this.game.player.position.clone() });
          this.game.hud.toast('SECOND KEY DECAYED!', '-10 seconds and +15 heat - second key recharged for 30s');
          this.sound('/assets/audio/kenney-impact-sounds/thud_002.ogg', DOOR_B.x, DOOR_B.z);
          this.decay = 30; // recharged, but the penalty was paid once
        }
      }
    }
    const target = this.phase === 'key1' ? DOOR_A : this.phase === 'key2' ? DOOR_B : !this.doorAOpen ? DOOR_A : DOOR_B;
    this.blip.x = target.x; this.blip.z = target.z;
    this.game.frameBlips.push(this.blip);
    this.ringA.setVisible(onFoot && (this.phase === 'key1' || (this.phase === 'doors' && !this.doorAOpen)));
    this.ringB.setVisible(onFoot && (this.phase === 'key2' || (this.phase === 'doors' && !this.doorBOpen)));
    if (onFoot && interact?.offer) {
      if (this.phase === 'key1' && this.near(DOOR_A.x, DOOR_A.z, 4)) {
        interact.offer({ id: 'two-key-vault-key1', x: DOOR_A.x, y: 1.2, z: DOOR_A.z, r: 4, priority: 7, label: 'Take first key - spawns decaying second key', act: () => this.takeKey1() });
      } else if (this.phase === 'key2' && this.near(DOOR_B.x, DOOR_B.z, 4)) {
        interact.offer({ id: 'two-key-vault-key2', x: DOOR_B.x, y: 1.2, z: DOOR_B.z, r: 4, priority: 7, label: `Take second key - charge ${Math.max(0, Math.ceil(this.decay))}s`, act: () => this.takeKey2() });
      } else if (this.phase === 'doors') {
        if (!this.doorAOpen && this.near(DOOR_A.x, DOOR_A.z, 4)) interact.offer({ id: 'two-key-vault-door-a', x: DOOR_A.x, y: 1.2, z: DOOR_A.z, r: 4, priority: 7, hold: 1, label: `Open vault door A with first key - ${PAY.job} dollars`, act: () => this.openDoor('A') });
        if (!this.doorBOpen && this.near(DOOR_B.x, DOOR_B.z, 4)) interact.offer({ id: 'two-key-vault-door-b', x: DOOR_B.x, y: 1.2, z: DOOR_B.z, r: 4, priority: 7, hold: 1, label: `Open vault door B with second key - ${PAY.job} dollars`, act: () => this.openDoor('B') });
      }
    }
    for (const g of this.guards) this.stepGuard(g, d);
    const mm = Math.floor(Math.max(0, this.runT) / 60), ss = Math.floor(Math.max(0, this.runT) % 60);
    const phaseTxt = this.phase === 'key1' ? 'TAKE FIRST KEY' : this.phase === 'key2' ? `KEY2 CHARGE ${Math.max(0, Math.ceil(this.decay))}s` : `OPEN BOTH DOORS - KEY2 ${Math.max(0, Math.ceil(this.decay))}s`;
    this.setHud(`VAULT ${mm}:${ss < 10 ? '0' : ''}${ss} - ${phaseTxt}`);
  }
}
