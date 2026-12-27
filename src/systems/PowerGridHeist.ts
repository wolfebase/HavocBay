/**
 * S1417 - Power Grid Heist. Flip 3 breakers to black out the substation at
 * (328, 82), then crack the vault in the dark while 3 guards sweep with
 * torches. At rest only a GRID neon + one ring at the gate (340, 90),
 * shifted 8 m north along the east pavement from (340, 82) so its front
 * clears the ICE front at (333, 82); the substation rig appears only
 * while a run is live. Hours 20:00-02:00, on foot, 4-minute heist. G4 stealth: the
 * lights are the enemy - a torch cone on you within 3 m adds 50 heat, and
 * flipping a breaker under a watching guard costs 10 s.
 * Perf: one merged substation mesh, one vault mesh, 3 guard peds, one blip,
 * 1 Hz blackout / timeout check, no offers in a vehicle.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { Getaway } from './Getaway';

const CX = 328, CZ = 82;
const NEAR = 300;
const DURATION = 240;
const VIEW = 14, HALF = 0.6;
const SPOT_RANGE = 3, WATCH_RANGE = 12;

const BREAKERS: { x: number; z: number }[] = [
  { x: 320, z: 90 }, { x: 336, z: 90 }, { x: 328, z: 102 },
];
const VAULT = { x: 328, z: 108 };
const GATE = { x: 340, z: 90 }; // 8 m north along the east pavement from (340, 82)
const PATROL: { x: number; z: number }[] = [
  { x: 317, z: 88 }, { x: 339, z: 88 }, { x: 339, z: 104 }, { x: 317, z: 104 },
];

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  g.translate(x, y, z);
  p.push(tint(flat(g), hex));
}

interface Guard {
  model: CharacterModel;
  cone: THREE.Mesh;
  coneMat: THREE.MeshBasicMaterial;
  orb: InstHandle;
  x: number; z: number; yaw: number; wp: number; wait: number; spotCd: number;
}

export class PowerGridHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private readonly set = new THREE.Group();
  private guards: Guard[] = [];
  private restRing: InstHandle | null = null;
  private restSign: THREE.Group | null = null;
  private rings: InstHandle[] = [];
  private lamps: InstHandle[] = [];
  private doorMat: THREE.MeshStandardMaterial | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private active = false;
  private blackout = false;
  private flipped: boolean[] = [false, false, false];
  private remaining = 0;
  private acc = 0;
  private visible = false;
  private disposed = false;
  private lastSound = '';
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[274, 11, 'the coal hatch'], [192, 11, 'the laundry door'], [110, 11, 'the ice cellar']], 120, 'vault money');
    (game as any).powerGridHeist = this;
    this.group.name = 'power-grid-heist';
    this.set.name = 'power-grid-heist-set';
    this.group.add(this.set);
    game.gfx.scene.add(this.group);
    this.buildSubstation();
    this.buildVault();
    for (let i = 0; i < BREAKERS.length; i++) {
      this.rings.push(inst.add('ring', { x: BREAKERS[i].x, y: 0.1, z: BREAKERS[i].z, scale: 2, color: 0xffd23f, owner: this.set }));
    }
    this.buildGuards();
    for (const lp of [{ x: 318, z: 86 }, { x: 338, z: 86 }, { x: 328, z: 112 }]) {
      this.lamps.push(inst.add('orb', { x: lp.x, y: 4.2, z: lp.z, scale: 0.35, color: 0xffd23f, owner: this.set }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'powergrid', name: 'POWER GRID', glyph: 'P', bg: '#1f6fbf',
        rows: () => [{
          t: 'Substation heist', s: this.active ? `Blackout ${this.flipped.filter(Boolean).length}/3 - ${Math.ceil(this.remaining)}s left` : this.open() ? 'Open 20:00-02:00 - on foot at the gate' : 'Closed - runs 20:00-02:00',
          c: '#ffd23f', act: () => this.start(),
        }],
      });
    } catch { /* phone optional */ }
    this.set.visible = false;
    this.restSign = props.add(this.group, 'neon', { x: GATE.x, y: 4.2, z: GATE.z, rotY: -Math.PI / 2, text: 'GRID', color: 0xffd23f });
    this.restRing = inst.add('ring', { x: GATE.x, y: 0.05, z: GATE.z, scale: 2.5, color: 0xffd23f, owner: this.group });
  }

  busy(): boolean { return this.active || this.getaway.on; }

  debug() {
    return { active: this.active, visible: this.visible, blackout: this.blackout,
      breakers: this.flipped.filter(Boolean).length, remaining: Math.max(0, Math.ceil(this.remaining)),
      guards: this.guards.length, open: this.open(), x: CX, z: CZ };
  }

  start() {
    if (this.active || this.disposed) return;
    this.set.visible = true;
    this.active = true; this.blackout = false;
    this.flipped = [false, false, false];
    this.remaining = DURATION; this.acc = 0;
    for (const r of this.rings) r.setVisible(true);
    for (const g of this.guards) { g.cone.visible = true; g.orb.setVisible(true); }
    this.refreshLights();
    this.game.hud.toast('POWER GRID HEIST', `Flip 3 breakers, then crack the vault, then get away - ${DURATION}s`);
    this.game.bus.emit('mission', { kind: 'start', id: 'power-grid-heist', text: 'Flip the breakers, work the vault in the dark, then get away' });
    this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  stop(success = false) {
    if (!this.active) return;
    this.getaway.stop();
    this.set.visible = false;
    this.active = false;
    this.game.bus.emit('mission', { kind: success ? 'pass' : 'fail', id: 'power-grid-heist', text: success ? 'Vault cracked' : 'Heist aborted' });
    this.setHud('');
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 2; }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return Math.max(0, y); } catch { /* fallback */ }
    return 0;
  }

  private play(path: string, vol = 0.5) {
    const key = path + vol;
    if (key === this.lastSound) return;
    this.lastSound = key;
    (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private addHeat(n: number) {
    try { this.game.wanted?.addHeat(n); } catch { /* wanted optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private buildSubstation() {
    const gy = this.groundY(CX, CZ + 8);
    const p: THREE.BufferGeometry[] = [];
    part(p, new THREE.BoxGeometry(30, 0.3, 28), 0x4a5058, CX, gy + 0.15, CZ + 10);
    for (const [x, z] of [[316, 85], [340, 85], [316, 112], [340, 112]] as const) {
      part(p, new THREE.BoxGeometry(8, 3.2, 6), 0x5a6470, x, gy + 1.6, z);
      part(p, new THREE.CylinderGeometry(0.15, 0.15, 4.6, 6), 0x2e343c, x, gy + 2.3, z + 2.4);
    }
    for (let i = 0; i < 5; i++) part(p, new THREE.BoxGeometry(0.18, 3, 0.18), 0x3a424c, CX - 12 + i * 6, gy + 1.5, CZ + 6);
    for (let i = 0; i < 3; i++) part(p, new THREE.BoxGeometry(2.2, 1.6, 1.2), 0x7a8896, CX - 6 + i * 6, gy + 0.8, CZ + 20);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.45 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.name = 'power-grid-substation';
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.set.add(mesh);
  }

  private buildVault() {
    const gy = this.groundY(VAULT.x, VAULT.z);
    const p: THREE.BufferGeometry[] = [];
    part(p, new THREE.BoxGeometry(6, 3.4, 5), 0x6b7684, VAULT.x, gy + 1.7, VAULT.z);
    part(p, new THREE.BoxGeometry(6.6, 0.4, 5.6), 0x3a424c, VAULT.x, gy + 3.5, VAULT.z);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.6 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.name = 'power-grid-vault';
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.set.add(mesh);
    this.doorMat = mats.unique({ color: 0x332211, emissive: 0xffd23f, emissiveIntensity: 1.1, roughness: 0.4, metalness: 0.6 });
    const door = new THREE.Mesh(new THREE.BoxGeometry(2.2, 2.4, 0.25), this.doorMat);
    door.position.set(VAULT.x, gy + 1.2, VAULT.z - 2.6); door.castShadow = false; door.name = 'power-grid-vault-door';
    this.set.add(door);
  }

  private buildGuards() {
    for (let i = 0; i < 3; i++) {
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      model.applyLook(randomLook('police', i % 2 === 1, () => 0.31 + i * 0.17));
      model.whenReady.then(() => { if (!this.disposed) model.play('idle', 0); }).catch(() => {});
      this.set.add(model.object);
      const coneMat = mats.uniqueBasic({ color: 0xffe9a0, transparent: true, opacity: 0.22, depthWrite: false });
      const cone = new THREE.Mesh(
        new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2), coneMat);
      cone.position.set(PATROL[i].x, 0.09, PATROL[i].z);
      this.set.add(cone);
      const orb = inst.add('orb', { x: PATROL[i].x, y: 1.6, z: PATROL[i].z, scale: 0.18, color: 0xfff2b0, owner: this.set });
      this.guards.push({ model, cone, coneMat, orb, x: PATROL[i].x, z: PATROL[i].z, yaw: 0, wp: (i + 1) % PATROL.length, wait: 0, spotCd: 0 });
    }
  }

  private refreshLights() {
    const dark = this.blackout;
    for (const l of this.lamps) l.setColor(dark ? 0x333333 : 0xffd23f);
    for (let i = 0; i < this.rings.length; i++) {
      this.rings[i].setColor(this.flipped[i] ? 0x3cdc5a : dark ? 0x888888 : 0xffd23f);
    }
    if (this.doorMat) {
      this.doorMat.emissive.setHex(dark ? 0x223322 : 0xffd23f);
      this.doorMat.emissiveIntensity = dark ? 0.4 : 1.1;
    }
  }

  private watched(x: number, z: number): boolean {
    const p = this.game.player.position;
    void p;
    for (const g of this.guards) {
      const dx = x - g.x, dz = z - g.z;
      if (dx * dx + dz * dz > WATCH_RANGE * WATCH_RANGE) continue;
      const off = Math.atan2(dx, dz) - g.yaw;
      if (Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF) return true;
    }
    return false;
  }

  private flip(i: number) {
    if (!this.active || this.flipped[i]) return;
    this.flipped[i] = true;
    const b = BREAKERS[i];
    if (this.watched(b.x, b.z)) {
      this.remaining -= 10;
      this.game.hud.toast('SEEN FLIPPING IT', 'A guard watched - 10 seconds lost');
    }
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'breaker flipped' });
    this.game.hud.toast(`BREAKER ${this.flipped.filter(Boolean).length}/3`, `+${PAY.petty} dollars`);
    this.play('/assets/audio/kenney-interface-sounds/drop_001.ogg');
    if (this.flipped.every(Boolean)) {
      this.blackout = true;
      this.refreshLights();
      this.game.hud.toast('BLACKOUT', 'The substation is dark - work the vault now');
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'power-grid-heist', text: 'Substation blacked out' });
      this.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_001.ogg', 0.55);
    } else this.refreshLights();
  }

  private crackVault() {
    if (!this.active || !this.blackout) return;
    if (!this.getaway.on) {
      for (const r of this.rings) r.setVisible(false);
      for (const g of this.guards) { g.cone.visible = false; g.orb.setVisible(false); }
      this.setHud('');
      this.getaway.start(() => {
        this.game.bus.emit('cash', { amount: PAY.heist, reason: 'power grid vault' });
        this.addHeat(100);
        this.game.hud.toast('VAULT CRACKED', `+${PAY.heist} dollars in the dark`);
        this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
        this.resetSite();
        this.stop(true);
      }, () => this.stop(false));
    }
  }

  private resetSite() {
    this.blackout = false;
    this.flipped = [false, false, false];
    this.refreshLights();
  }

  private stepGuard(g: Guard, d: number) {
    g.spotCd -= d;
    if (g.wait > 0) { g.wait -= d; return; }
    const t = PATROL[g.wp];
    const dx = t.x - g.x, dz = t.z - g.z, dist = Math.hypot(dx, dz);
    if (dist < 1) { g.wp = (g.wp + 1) % PATROL.length; g.wait = 1.2 + (g.wp % 2) * 0.8; return; }
    const speed = this.active ? 2.6 : 1.6;
    const step = Math.min(dist, speed * d);
    g.x += (dx / dist) * step; g.z += (dz / dist) * step;
    g.yaw = Math.atan2(dx, dz);
    g.model.object.position.set(g.x, this.groundY(g.x, g.z), g.z);
    g.model.object.rotation.y = g.yaw;
    g.model.locomote(speed);
    g.model.update(d);
    g.cone.position.set(g.x, 0.09, g.z);
    g.cone.rotation.y = g.yaw;
    g.orb.set(g.x + Math.sin(g.yaw) * 0.6, 1.6, g.z + Math.cos(g.yaw) * 0.6, 0.18);
    // Torch spot: in the cone and within 3 m.
    const p = this.game.player.position;
    const px = p.x - g.x, pz = p.z - g.z, pd = Math.hypot(px, pz);
    if (this.active && pd < SPOT_RANGE && g.spotCd <= 0) {
      const off = Math.atan2(px, pz) - g.yaw;
      if (Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF) {
        g.spotCd = 4;
        this.addHeat(50);
        this.game.hud.toast('TORCH SPOT', 'A guard lit you up - heat +50');
        this.play('/assets/audio/kenney-interface-sounds/error_001.ogg');
      }
    }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR && !this.active) {
      if (this.visible) { this.visible = false; this.group.visible = false; this.setHud(''); }
      return;
    }
    this.visible = true; this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const nearGate = (p.x - GATE.x) ** 2 + (p.z - GATE.z) ** 2 < 20.25;

    // 1 Hz: timeout + lamp refresh (real timer, never clock-jump based).
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      if (this.active) {
        if (this.remaining <= 0) {
          this.game.hud.toast('HEIST FAILED', 'The grid came back on');
          this.resetSite();
          this.stop(false);
        } else this.refreshLights();
      }
    }

    // Guards patrol day and night so the show spot stays alive.
    for (const g of this.guards) this.stepGuard(g, d);

    // One blip: gate when idle, next breaker, then the vault.
    if (this.active) {
      const idx = this.flipped.findIndex((f) => !f);
      const t = idx >= 0 ? BREAKERS[idx] : VAULT;
      this.blip.x = t.x; this.blip.z = t.z; this.blip.color = this.blackout ? '#3cdc5a' : '#ffd23f';
    } else {
      this.blip.x = GATE.x; this.blip.z = GATE.z; this.blip.color = this.open() ? '#ffd23f' : '#888888';
    }
    this.game.frameBlips.push(this.blip);

    if (this.active) {
      this.remaining -= d;
      this.setHud(`POWER GRID ${this.flipped.filter(Boolean).length}/3 BREAKERS${this.blackout ? ' - BLACKOUT: CRACK THE VAULT' : ''} - ${Math.max(0, Math.ceil(this.remaining))}s`);
    } else if (onFoot && nearGate && this.open()) {
      this.setHud('POWER GRID HEIST - 20:00-02:00, on foot: flip 3 breakers, then the vault in the dark');
    } else this.setHud('');

    if (!onFoot) return;
    const interact = (this.game as any).interact;
    if (!interact?.offer) return;

    if (!this.active && this.open() && nearGate) {
      interact.offer({ id: 'power-grid-start', x: GATE.x, y: 1, z: GATE.z, r: 4.5, priority: 5,
        label: `Start power grid heist - ${DURATION}s, then get away`, act: () => this.start() });
      return;
    }
    if (!this.active) return;

    for (let i = 0; i < BREAKERS.length; i++) {
      if (this.flipped[i]) continue;
      const b = BREAKERS[i];
      if ((p.x - b.x) ** 2 + (p.z - b.z) ** 2 < 12.25) {
        interact.offer({ id: `power-grid-breaker-${i}`, x: b.x, y: 1, z: b.z, r: 3.5, priority: 7, hold: 1.5,
          label: `Flip breaker ${i + 1} of 3 - +${PAY.petty} dollars`, act: () => this.flip(i) });
      }
    }
    if (this.blackout && (p.x - VAULT.x) ** 2 + (p.z - VAULT.z) ** 2 < 12.25) {
      interact.offer({ id: 'power-grid-vault', x: VAULT.x, y: 1, z: VAULT.z, r: 3.5, priority: 9, hold: 3,
        label: `Crack the vault in the dark - +${PAY.heist} dollars`, act: () => this.crackVault() });
    }
  }

  dispose() {
    this.disposed = true;
    this.set.visible = false;
    this.stop();
    this.getaway.dispose();
    this.setHud('');
    this.hud?.remove();
    this.restSign?.removeFromParent(); // shared PropKit geometry: detach before the traverse below
    this.restRing?.remove();
    for (const r of this.rings) r.remove();
    for (const l of this.lamps) l.remove();
    for (const g of this.guards) {
      g.coneMat.dispose();
      g.cone.geometry.dispose();
      g.orb.remove();
    }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    if (this.doorMat) this.doorMat.dispose();
    delete (this.game as any).powerGridHeist;
  }
}
