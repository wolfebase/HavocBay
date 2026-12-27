/**
 * S1116 - Dead Drop Payphones. A row of 4 payphone booths at x=-100,
 * z=-392..-351, 20:00-03:00. On foot at the first booth starts a 4-minute
 * drop run: hold 1.5 s at each booth in order to drop a cash packet
 * (PAY.petty each, +25% while wanted); finishing pays PAY.big. A
 * surveillance camera flashes every 25 s - caught within 8 m costs 10 s
 * and +50 heat - and a booth watcher paces the row: caught within 3 m
 * costs 10 s. Perf: one merged mesh per booth (4 total), one camera
 * pole, one ped, one blip, one ring. Far / closed = no work.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -100, CZ = -392;
const BOOTH_Z = [-392, -378.7, -365.3, -351];
const CAM_X = -95, CAM_Z = -371.5;
const RUN_TIME = 240, HOLD = 1.5, FAR = 350, FLASH_PERIOD = 25, FLASH_LEN = 3, FLASH_RANGE = 8, CATCH_RANGE = 3;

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

export class PayphoneDeadDrop implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private booths: THREE.Mesh[] = [];
  private boothY: number[] = [];
  private discs: InstHandle[] = [];
  private ring: InstHandle | null = null;
  private camOrb: InstHandle | null = null;
  private flashMesh: THREE.Mesh | null = null;
  private flashMat!: THREE.MeshBasicMaterial;
  private watcher: CharacterModel | null = null;
  private watcherZ = -392;
  private watcherDir = 1;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private disposed = false;
  private visible = false;
  private active = false;
  private stage = 0;
  private timeLeft = RUN_TIME;
  private flashCd = 14;
  private flashT = 0;
  private flashPenalized = false;
  private catchCd = 0;
  private done: boolean[] = [false, false, false, false];
  private wins = 0;

  constructor(private game: Game) {
    (game as any).payphoneDeadDrop = this;
    this.group.name = 'payphone-dead-drop';
    game.gfx.scene.add(this.group);
    this.buildBooths();
    this.buildCamera();
    this.buildWatcher();
    this.ring = inst.add('ring', { x: CX, y: 0.1, z: CZ, scale: 3, color: 0xff8c1a, owner: this.group });
    this.ring.setVisible(false);
    this.camOrb = inst.add('orb', { x: CAM_X, y: 3.6, z: CAM_Z, scale: 0.25, color: 0xff3333, owner: this.group });
    this.camOrb.setVisible(false);
    for (let i = 0; i < 4; i++) {
      const d = inst.add('disc', { x: CX, y: (this.boothY[i] ?? 0) + 0.06, z: BOOTH_Z[i], scale: 1.1, color: 0x3cdc5a, owner: this.group });
      d.setVisible(false);
      this.discs.push(d);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.finish(false); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'payphone', name: 'DROP', glyph: 'P', bg: '#8a4a1a',
        rows: () => [
          { t: 'Payphone Dead Drop', s: this.active ? `Booth ${this.stage + 1}/4 - ${Math.ceil(this.timeLeft)} s left` : (this.open() ? 'Open - start at the first booth' : 'Runs 20:00-03:00'), c: '#ffd23f' },
          { t: 'Drop 4 packets', s: `Each +${PAY.petty} dollars, finish +${PAY.big} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.visible, stage: this.stage, drops: this.done.filter(Boolean).length,
      timeLeft: Math.max(0, Math.round(this.timeLeft)), flashing: this.flashT > 0, watcherZ: Math.round(this.watcherZ),
      wins: this.wins, hours: this.open() ? 'open' : 'closed', x: CX, z: CZ };
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 3; }
  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return Math.max(0.4, y); } catch { /* fallback */ }
    return 0.4;
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private play(path: string, vol = 0.5) {
    (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, 3, -371.5) });
  }
  private boothPos(i: number) { return { x: CX, y: this.boothY[i] ?? 0.4, z: BOOTH_Z[i] }; }

  private buildBooths() {
    for (let i = 0; i < 4; i++) {
      const gy = this.groundY(CX, BOOTH_Z[i]);
      this.boothY.push(gy);
      const p: THREE.BufferGeometry[] = [];
      part(p, new THREE.BoxGeometry(1.3, 0.12, 1.9), 0x39424a, 0, 0.06, 0);              // plinth
      part(p, new THREE.BoxGeometry(0.1, 2.4, 1.8), 0x2e6b8a, -0.55, 1.26, 0);           // back wall
      part(p, new THREE.BoxGeometry(1.2, 2.4, 0.08), 0x2e6b8a, 0, 1.26, 0.86);           // side
      part(p, new THREE.BoxGeometry(1.2, 2.4, 0.08), 0x2e6b8a, 0, 1.26, -0.86);          // side
      part(p, new THREE.BoxGeometry(1.45, 0.12, 2.0), 0xd8dde2, 0, 2.52, 0);             // roof
      part(p, new THREE.BoxGeometry(0.08, 2.4, 0.12), 0x8a9098, 0.6, 1.26, 0.84);         // front post
      part(p, new THREE.BoxGeometry(0.08, 2.4, 0.12), 0x8a9098, 0.6, 1.26, -0.84);        // front post
      part(p, new THREE.BoxGeometry(0.08, 0.4, 1.8), 0xffd23f, 0.6, 2.26, 0);            // header sign band
      part(p, new THREE.BoxGeometry(0.04, 1.7, 1.55), 0x14202a, 0.58, 1.2, 0);           // dark front inset
      part(p, new THREE.BoxGeometry(0.3, 0.7, 0.42), 0xc8ccd2, 0.32, 1.35, -0.45);        // phone box
      part(p, new THREE.BoxGeometry(0.1, 0.38, 0.13), 0x15181c, 0.48, 1.38, -0.45);       // handset
      part(p, new THREE.BoxGeometry(0.5, 0.06, 0.6), 0x8a9098, 0.32, 0.85, 0);           // shelf
      part(p, new THREE.BoxGeometry(0.18, 0.5, 0.3), 0x2e6b8a, 0.32, 1.15, 0.5);          // packet slot
      const geo = mergeGeometries(p, false);
      p.forEach((g) => g.dispose());
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.4 }));
      mesh.position.set(CX, gy, BOOTH_Z[i]);
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.name = `payphone-booth-${i + 1}`;
      this.group.add(mesh);
      this.booths.push(mesh);
    }
  }

  private buildCamera() {
    const gy = this.groundY(CAM_X, CAM_Z);
    const p: THREE.BufferGeometry[] = [];
    part(p, new THREE.CylinderGeometry(0.09, 0.12, 3.6, 8), 0x39424a, 0, 1.8, 0);
    part(p, new THREE.BoxGeometry(0.5, 0.12, 0.12), 0x39424a, -0.35, 3.5, 0);
    part(p, new THREE.BoxGeometry(0.42, 0.18, 0.2), 0x15181c, -0.62, 3.42, 0);
    part(p, new THREE.BoxGeometry(0.06, 0.08, 0.08), 0xff4444, -0.68, 3.42, 0);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.6 }));
      mesh.position.set(CAM_X, gy, CAM_Z);
      mesh.castShadow = false; mesh.name = 'payphone-camera';
      this.group.add(mesh);
    }
    this.flashMat = mats.uniqueBasic({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false });
    this.flashMesh = new THREE.Mesh(new THREE.PlaneGeometry(5, 3.6), this.flashMat);
    this.flashMesh.position.set(CAM_X - 1.2, gy + 3.4, CAM_Z);
    this.flashMesh.rotation.y = -Math.PI / 2;
    this.flashMesh.visible = false;
    this.group.add(this.flashMesh);
  }

  private buildWatcher() {
    try {
      const ped = new CharacterModel(MODELS.man);
      ped.applyLook(randomLook('worker', false, () => 0.37));
      ped.object.position.set(-98.4, this.groundY(-98.4, this.watcherZ), this.watcherZ);
      ped.whenReady.then(() => ped.play('walk', 0)).catch(() => {});
      this.group.add(ped.object);
      this.watcher = ped;
    } catch { /* watcher optional */ }
  }

  private start() {
    const g = this.game;
    if (this.active || g.player.vehicle || g.dead) return;
    if (!this.open()) { g.hud.toast('BOOTH ROW CLOSED', 'Dead drops run 20:00-03:00'); return; }
    this.active = true; this.stage = 0; this.timeLeft = RUN_TIME;
    this.flashCd = 14; this.flashT = 0; this.flashPenalized = false; this.catchCd = 0;
    this.done = [false, false, false, false];
    this.discs.forEach((d) => d.setVisible(false));
    g.bus.emit('mission', { kind: 'start', id: 'payphone-dead-drop', text: 'Drop 4 cash packets at the payphones' });
    g.bus.emit('toast', { big: 'DROP RUN STARTED!', small: '4 booths, 4 minutes - hold at each one, duck the camera' });
    this.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
  }

  private dropPacket() {
    const g = this.game;
    if (!this.active || this.stage >= 4) return;
    const i = this.stage;
    const wanted = (g.wanted?.level ?? 0) > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    g.bus.emit('cash', { amount: pay, reason: 'payphone dead drop' });
    g.wanted?.addHeat(10);
    this.done[i] = true;
    this.discs[i]?.setColor(0x3cdc5a);
    this.discs[i]?.setVisible(true);
    this.play('/assets/audio/kenney-interface-sounds/drop_001.ogg', 0.5);
    if (this.stage === 3) {
      g.bus.emit('toast', { big: `PACKET ${i + 1}/4 DROPPED!`, small: `+${pay} dollars${wanted ? ' (wanted bonus)' : ''} - last booth, finish it` });
    } else {
      g.bus.emit('toast', { big: `PACKET ${i + 1}/4 DROPPED!`, small: `+${pay} dollars${wanted ? ' (wanted bonus)' : ''} - next booth blipped` });
    }
    this.stage++;
    if (this.stage >= 4) this.finish(true);
  }

  private finish(ok: boolean) {
    const g = this.game;
    if (!this.active) return;
    this.active = false;
    this.flashT = 0;
    this.flashMesh && (this.flashMesh.visible = false);
    this.ring?.setVisible(false);
    this.camOrb?.setVisible(false);
    this.discs.forEach((d) => d.setVisible(false));
    this.setHud('');
    if (ok) {
      this.wins++;
      g.bus.emit('cash', { amount: PAY.big, reason: 'payphone dead drop complete' });
      g.wanted?.addHeat(100);
      g.bus.emit('mission', { kind: 'pass', id: 'payphone-dead-drop', text: 'All 4 packets dropped' });
      g.bus.emit('toast', { big: 'ALL PACKETS BANKED!', small: `Dead drop complete - +${PAY.big} dollars` });
      g.shake += 0.04;
      this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    } else {
      g.bus.emit('mission', { kind: 'fail', id: 'payphone-dead-drop' });
      g.bus.emit('toast', { big: 'DROP RUN FAILED', small: 'The packets stayed in your pocket - try again at night' });
    }
  }

  private updateWatcher(dt: number) {
    if (!this.watcher) return;
    this.watcherZ += this.watcherDir * 1.5 * dt;
    if (this.watcherZ >= BOOTH_Z[3]) { this.watcherZ = BOOTH_Z[3]; this.watcherDir = -1; }
    if (this.watcherZ <= BOOTH_Z[0]) { this.watcherZ = BOOTH_Z[0]; this.watcherDir = 1; }
    const obj = this.watcher.object;
    obj.position.set(-98.4, this.groundY(-98.4, this.watcherZ), this.watcherZ);
    obj.rotation.y = this.watcherDir > 0 ? 0 : Math.PI;
    this.watcher.update(dt);
  }

  update(dt: number) {
    if (dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - CX, cam.z + 371.5);
    if (camDist > FAR && !this.active) {
      this.visible = false; this.group.visible = false; this.setHud('');
      return;
    }
    this.visible = true; this.group.visible = true;
    if (camDist < 140) this.updateWatcher(dt);
    const g = this.game, p = g.player;
    if (!this.active) {
      this.ring?.setVisible(false);
      if (!this.open()) {
        this.setHud('PAYPHONE DEAD DROP - runs 20:00-03:00');
        if (camDist < 260) { this.blip.x = CX; this.blip.z = BOOTH_Z[0]; this.blip.color = '#888888'; g.frameBlips.push(this.blip); }
        return;
      }
      const first = this.boothPos(0);
      if (!p.vehicle && !g.dead && Math.hypot(p.position.x - first.x, p.position.z - first.z) < 5) {
        (g as any).interact?.offer({
          id: 'payphone-dead-drop-start', x: first.x, y: first.y + 1, z: first.z, r: 5, priority: 4,
          label: `Start dead drop - 4 packets, finish +${PAY.big} dollars`,
          act: () => this.start(),
        });
        this.setHud(`PAYPHONE DEAD DROP - 4 packets, each +${PAY.petty} dollars, finish +${PAY.big} dollars - duck the camera`);
      } else {
        this.setHud('');
        if (camDist < 260) { this.blip.x = CX; this.blip.z = BOOTH_Z[0]; this.blip.color = '#ffd23f'; g.frameBlips.push(this.blip); }
      }
      return;
    }
    if (g.dead || p.vehicle) { this.finish(false); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.finish(false); return; }
    // Camera flash cycle.
    if (this.flashT > 0) {
      this.flashT -= dt;
      if (this.flashMesh) {
        this.flashMesh.visible = true;
        this.flashMat.opacity = 0.55 + Math.sin(g.time * 40) * 0.35;
      }
      if (!this.flashPenalized && Math.hypot(p.position.x - CAM_X, p.position.z - CAM_Z) < FLASH_RANGE) {
        this.flashPenalized = true;
        this.timeLeft = Math.max(0, this.timeLeft - 10);
        g.wanted?.addHeat(50);
        g.shake += 0.06;
        g.bus.emit('toast', { big: 'CAMERA CAUGHT YOU!', small: 'Flash spotted you - 10 seconds lost, +50 heat' });
        this.play('/assets/audio/kenney-impact-sounds/impactGeneric_light_001.ogg', 0.55);
        if (this.timeLeft <= 0) { this.finish(false); return; }
      }
      if (this.flashT <= 0 && this.flashMesh) this.flashMesh.visible = false;
    } else {
      this.flashCd -= dt;
      if (this.camOrb) {
        this.camOrb.setVisible(this.flashCd < 6);
        this.camOrb.setColor(this.flashCd < 3 ? 0xff2222 : 0xffaa33);
      }
      if (this.flashCd <= 0) {
        this.flashCd = FLASH_PERIOD; this.flashT = FLASH_LEN; this.flashPenalized = false;
        g.bus.emit('toast', { big: 'CAMERA FLASH!', small: 'Get 8 m from the camera pole - now!' });
        this.play('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
      }
    }
    // Watcher catch.
    this.catchCd = Math.max(0, this.catchCd - dt);
    const wDist = this.watcher ? Math.hypot(p.position.x - this.watcher.object.position.x, p.position.z - this.watcherZ) : 999;
    if (this.watcher && this.catchCd <= 0 && wDist < CATCH_RANGE) {
      this.catchCd = 6;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      g.wanted?.addHeat(30);
      g.shake += 0.05;
      this.watcherZ += this.watcherDir * 3;
      this.watcherZ = Math.min(BOOTH_Z[3], Math.max(BOOTH_Z[0], this.watcherZ));
      g.bus.emit('toast', { big: 'WATCHER SPOTTED YOU!', small: 'Booth watcher radioed it in - 10 seconds lost' });
      this.play('/assets/audio/kenney-impact-sounds/impactGeneric_light_001.ogg', 0.5);
      if (this.timeLeft <= 0) { this.finish(false); return; }
    }
    // Current booth: blip, ring, hold offer.
    const cur = this.boothPos(this.stage);
    this.blip.x = cur.x; this.blip.z = cur.z; this.blip.color = '#ff8c1a';
    g.frameBlips.push(this.blip);
    if (this.ring) {
      this.ring.set(cur.x, cur.y + 0.1, cur.z, 3 + Math.sin(g.time * 4) * 0.3);
      this.ring.setColor(0xff8c1a);
      this.ring.setVisible(true);
    }
    const dist = Math.hypot(p.position.x - cur.x, p.position.z - cur.z);
    if (!p.vehicle && dist < 4.5) {
      (g as any).interact?.offer({
        id: `payphone-dead-drop-${this.stage}`, x: cur.x, y: cur.y + 1, z: cur.z, r: 4.5, priority: 5, hold: HOLD,
        label: `Drop packet ${this.stage + 1}/4 - hold, +${PAY.petty} dollars`,
        act: () => this.dropPacket(),
      });
    }
    const mins = Math.floor(this.timeLeft / 60), secs = Math.ceil(this.timeLeft % 60);
    const warn = this.flashT > 0 ? ' - CAMERA FLASHING!' : this.flashCd < 6 ? ` - FLASH IN ${Math.ceil(this.flashCd)}s` : '';
    const wWarn = wDist < 6 ? ' - WATCHER NEAR!' : '';
    this.setHud(`DEAD DROP ${mins}:${String(secs).padStart(2, '0')} - PACKET ${this.stage + 1}/4 - ${Math.round(dist)} m away${warn}${wWarn}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.watcher?.object.parent) this.watcher.object.parent.remove(this.watcher.object);
    this.watcher = null;
    this.ring?.remove();
    this.camOrb?.remove();
    this.discs.forEach((d) => d.remove());
    this.discs.length = 0;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    this.flashMat?.dispose();
    delete (this.game as any).payphoneDeadDrop;
  }
}
