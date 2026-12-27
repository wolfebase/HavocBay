/**
 * S915 - Signal Tower Sabotage. At the harbour signal tower (533, 41;
 * SignalTower has no public lamp API, so game.feature('SignalTower') is
 * only probed for presence and (533, 41) is the fallback) during
 * 19:00-24:00, start a 4-minute sabotage on foot. Work the 3 blipped
 * ladder stages in order - hold 1.5 s at each to cut a relay (PAY.petty
 * each). Cutting all 3 pays PAY.gig (double for a clean climb) and blacks
 * out the tower lights for 5 real minutes. A signalman ped patrols the
 * base and spots you within 4 m: -10 s and the clean bonus is lost.
 * One ped, one blip, one ring per stage; skipped outside hours / >300 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 533, CZ = 41;
const RUN_S = 240, HOLD_S = 1.5, SPOT_R = 4, SPOT_COST = 10;
const BLACKOUT_S = 300, SPOT_CD = 8, COOLDOWN_S = 20, NEAR = 300;
const OPEN_H = 19, CLOSE_H = 24;
// Ladder-foot stage points around the mast, spiral outward; relay heights rise.
const STAGES: readonly (readonly [number, number, number])[] = [
  [CX + 3.2, CZ + 3.2, 8], [CX - 3.2, CZ - 3.2, 16], [CX + 3.2, CZ - 3.2, 24],
];
const WAYPOINTS: readonly (readonly [number, number])[] = [
  [CX - 8, CZ + 8], [CX + 8, CZ + 8], [CX + 8, CZ - 8], [CX - 8, CZ - 8],
];

export class SignalTowerSabotage implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private rings: InstHandle[] = [];
  private baseRing: InstHandle;
  private lampMats: THREE.MeshBasicMaterial[] = [];
  private beaconMat = mats.uniqueBasic({ color: 0xff3344 });
  private lampMeshes: THREE.Mesh[] = [];
  private beacon: THREE.Mesh | null = null;
  private ped: CharacterModel | null = null;
  private pedPos = new THREE.Vector3(CX - 8, 0, CZ + 8);
  private pedWp = 1;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private phase: 'idle' | 'running' = 'idle';
  private stage = 0;
  private timeLeft = 0;
  private spotted = false;
  private spotCd = 0;
  private blackoutLeft = 0;
  private cooldown = 0;
  private cutFlash = 0;
  private blip: Blip = { x: STAGES[0][0], z: STAGES[0][1], color: '#ff4444', size: 10 };
  private disposed = false;

  constructor(private game: Game) {
    (game as any).signalTowerSabotage = this;
    this.group.name = 'signal-tower-sabotage';
    this.game.gfx.scene.add(this.group);
    let gy = 0;
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) gy = y; } catch { /* flat */ }
    this.pedPos.y = gy;
    this.buildRelays(gy);
    this.baseRing = inst.add('ring', { x: CX, y: gy + 0.06, z: CZ, scale: 4, color: 0xff4444, owner: this.group });
    this.baseRing.setVisible(false);
    for (const [x, , z] of STAGES) {
      const r = inst.add('ring', { x, y: gy + 0.06, z, scale: 2, color: 0xffd23f, owner: this.group });
      r.setVisible(false); this.rings.push(r);
    }
    this.ped = new CharacterModel(MODELS.man);
    this.ped.applyLook(randomLook('worker', true, () => 0.7));
    this.ped.object.position.copy(this.pedPos);
    this.ped.whenReady.then(() => { if (!this.disposed && this.ped) this.ped.play('walk', 0); }).catch(() => {});
    this.group.add(this.ped.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ff9a8a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false); });
  }

  debug() {
    return {
      active: this.phase === 'running', visible: this.group.visible,
      phase: this.phase, stage: this.stage, timeLeft: Math.round(this.timeLeft),
      spotted: this.spotted, blackout: Math.round(this.blackoutLeft),
      ped: !!this.ped,
    };
  }

  busy() { return this.phase === 'running'; }

  private towerPresent(): boolean {
    try {
      const t = this.game.feature<{ debug?: () => unknown }>('SignalTower');
      if (t) { try { t.debug?.(); } catch { /* present but unready */ } return true; }
    } catch { /* not streamed in */ }
    return false;
  }

  private buildRelays(gy: number) {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      g.translate(x, y, z); parts.push(g);
    };
    const cyl = (r: number, h: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.CylinderGeometry(r, r, h, 8).toNonIndexed();
      const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      g.translate(x, y, z); parts.push(g);
    };
    for (const [, , h] of STAGES) {
      box(1.1, 0.8, 0.5, CX + 1.6, gy + h, CZ, 0x33373d);
      box(0.9, 0.18, 0.18, CX + 1.6, gy + h + 0.55, CZ, 0x8a9098);
      cyl(0.05, h, CX + 1.6, gy + h / 2, CZ, 0x555b63);
    }
    box(1.6, 1.0, 1.6, CX, gy + 25.6, CZ, 0x22262b);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.5 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    for (const [, , h] of STAGES) {
      const m = mats.uniqueBasic({ color: 0xffd94d });
      this.lampMats.push(m);
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.26, 10, 8), m);
      lamp.position.set(CX + 1.6, gy + h, CZ + 0.45); lamp.castShadow = false;
      this.group.add(lamp); this.lampMeshes.push(lamp);
    }
    this.beacon = new THREE.Mesh(new THREE.SphereGeometry(0.45, 12, 10), this.beaconMat);
    this.beacon.position.set(CX, gy + 26.6, CZ); this.beacon.castShadow = false;
    this.group.add(this.beacon);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string, vol: number, x: number, z: number) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(x, 1, z) }); } catch { /* optional */ }
  }

  private startRun() {
    if (this.phase !== 'idle' || this.cooldown > 0 || this.blackoutLeft > 0) return;
    this.phase = 'running'; this.stage = 0; this.timeLeft = RUN_S;
    this.spotted = false; this.spotCd = 0; this.cutFlash = 0;
    this.game.hud.toast('SABOTAGE STARTED', `Cut 3 relays in ${RUN_S / 60} minutes - stay out of the signalman's way`);
    this.game.bus.emit('mission', { kind: 'start', id: 'signal-tower-sabotage', text: 'Cut the 3 signal tower relays' });
    this.game.bus.emit('mission', { kind: 'objective', id: 'signal-tower-sabotage', text: 'Work relay 1 - hold 1.5s' });
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5, CX, CZ);
  }

  private cutRelay() {
    if (this.phase !== 'running' || this.stage >= STAGES.length) return;
    const [x, , z] = STAGES[this.stage];
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'signal relay cut' });
    this.game.hud.toast(`RELAY ${this.stage + 1}/3 CUT`, `+${PAY.petty} dollars${this.stage < 2 ? ' - next stage blipped' : ' - tower going dark'}`);
    this.sound('/assets/audio/kenney-impact-sounds/impactMetal_heavy_000.ogg', 0.6, x, z);
    this.cutFlash = 0.5;
    this.stage++;
    if (this.stage >= STAGES.length) { this.finishRun(); return; }
    const [nx, , nz] = STAGES[this.stage];
    this.game.bus.emit('mission', { kind: 'objective', id: 'signal-tower-sabotage', text: `Work relay ${this.stage + 1} - hold 1.5s` });
  }

  private finishRun() {
    const clean = !this.spotted;
    const pay = clean ? PAY.gig * 2 : PAY.gig;
    this.blackoutLeft = BLACKOUT_S;
    this.phase = 'idle'; this.cooldown = COOLDOWN_S;
    this.game.bus.emit('cash', { amount: pay, reason: 'signal tower blackout' });
    this.game.bus.emit('crime', { kind: 'signal-tower-sabotage', heat: 60, position: new THREE.Vector3(CX, 1, CZ) });
    try { this.game.wanted.addHeat(60); } catch { /* wanted not ready */ }
    this.game.bus.emit('mission', { kind: 'pass', id: 'signal-tower-sabotage', text: `Tower blacked out - +${pay} dollars${clean ? ' (clean bonus)' : ''}` });
    this.game.hud.toast('BAY BLACKED OUT!', `+${pay} dollars - tower dark for 5 minutes${clean ? ' - clean climb, double pay' : ' - spotted, no bonus'}`);
    this.sound('/assets/audio/kenney-digital-audio/powerDown_000.ogg', 0.6, CX, CZ);
    this.setHud('');
  }

  private endRun(win: boolean) {
    if (this.phase === 'idle') return;
    this.phase = 'idle'; this.cooldown = COOLDOWN_S;
    if (!win) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'signal-tower-sabotage', text: `Sabotage cut short - ${this.stage}/3 relays cut` });
      this.game.hud.toast('SABOTAGE LOST', `${this.stage} of 3 relays cut before the run ended`);
    }
    this.setHud('');
  }

  private updatePed(dt: number) {
    if (!this.ped) return;
    const [tx, tz] = WAYPOINTS[this.pedWp];
    const dx = tx - this.pedPos.x, dz = tz - this.pedPos.z, d = Math.hypot(dx, dz);
    if (d < 0.6) { this.pedWp = (this.pedWp + 1) % WAYPOINTS.length; return; }
    const step = Math.min(d, 1.8 * dt);
    this.pedPos.x += (dx / d) * step; this.pedPos.z += (dz / d) * step;
    this.ped.object.position.copy(this.pedPos);
    this.ped.object.rotation.y = Math.atan2(dx, dz);
    this.ped.update(dt);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    if (!camNear && this.phase === 'idle') {
      this.group.visible = false; this.baseRing.setVisible(false);
      for (const r of this.rings) r.setVisible(false);
      this.setHud(''); return;
    }
    this.group.visible = true;
    if (this.blackoutLeft > 0) this.blackoutLeft -= dt;
    if (this.cooldown > 0) this.cooldown -= dt;
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= OPEN_H && hour < CLOSE_H;
    const p = this.game.player?.position;
    const onFoot = !this.game.player?.vehicle && !this.game.dead;
    const blacked = this.blackoutLeft > 0;
    // Beacon / lamps: lit while powered, dead during blackout; cut relays go dark one by one.
    const powered = !blacked;
    this.beaconMat.color.setHex(powered ? 0xff3344 : 0x44111a);
    if (this.beacon) this.beacon.scale.setScalar(powered ? 1 + Math.sin(this.game.time * 3) * 0.15 : 0.6);
    for (let i = 0; i < this.lampMats.length; i++) {
      const cut = this.phase === 'running' && i < this.stage;
      this.lampMats[i].color.setHex(!powered || cut ? 0x2a1a1a : i === (this.phase === 'running' ? this.stage : -1) ? 0xffd94d : 0x66ccff);
    }
    if (this.cutFlash > 0) this.cutFlash -= dt;
    if (open && !blacked) this.updatePed(dt);

    const interact = (this.game as any).interact;
    if (this.phase === 'idle') {
      const d = p ? Math.hypot(p.x - CX, p.z - CZ) : 999;
      this.baseRing.setVisible(open && !blacked && this.cooldown <= 0 && d < 40);
      for (const r of this.rings) r.setVisible(false);
      if (p && open && !blacked && this.cooldown <= 0 && onFoot && d < 5) {
        interact?.offer({
          id: 'signal-tower-sabotage-start', x: CX, y: 1, z: CZ, r: 5, priority: 7,
          label: `Sabotage the signal tower - 3 relays, 4 minutes, ${PAY.gig} dollars`,
          act: () => this.startRun(),
        });
      }
      this.setHud(!open ? `SIGNAL TOWER SABOTAGE - night only ${OPEN_H}:00-${CLOSE_H}:00 (now ${Math.floor(hour)}:00)` :
        blacked ? `TOWER BLACKED OUT - ${Math.ceil(this.blackoutLeft)}s of darkness left` :
        this.cooldown > 0 ? `Next sabotage in ${Math.ceil(this.cooldown)}s` :
        `SIGNAL TOWER - sabotage pays ${PAY.gig} dollars (clean climb double)`);
      return;
    }
    // running
    this.timeLeft -= dt;
    if (this.spotCd > 0) this.spotCd -= dt;
    if (this.timeLeft <= 0) { this.endRun(false); return; }
    const [sx, , sz] = STAGES[this.stage];
    this.blip.x = sx; this.blip.z = sz;
    this.game.frameBlips.push(this.blip);
    for (let i = 0; i < this.rings.length; i++) {
      this.rings[i].setVisible(i === this.stage);
      if (i === this.stage) this.rings[i].set(sx, this.pedPos.y + 0.06, sz, 2 + Math.sin(this.game.time * 4) * 0.4);
    }
    this.baseRing.setVisible(false);
    const pDist = p ? Math.hypot(p.x - sx, p.z - sz) : 999;
    if (p && onFoot && pDist < 4) {
      interact?.offer({
        id: 'signal-tower-sabotage-cut', x: sx, y: 1, z: sz, r: 4, priority: 9, hold: HOLD_S,
        label: `Cut relay ${this.stage + 1}/3 - hold 1.5s - +${PAY.petty} dollars`,
        act: () => this.cutRelay(),
      });
    }
    // Signalman spot: within 4 m costs 10 s and kills the clean bonus.
    if (p && this.spotCd <= 0 && Math.hypot(p.x - this.pedPos.x, p.z - this.pedPos.z) < SPOT_R) {
      this.spotted = true; this.spotCd = SPOT_CD; this.timeLeft = Math.max(1, this.timeLeft - SPOT_COST);
      this.game.hud.toast('SPOTTED!', `Signalman saw you - -${SPOT_COST}s and no clean bonus`);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.6, this.pedPos.x, this.pedPos.z);
    }
    const secs = Math.max(0, Math.ceil(this.timeLeft));
    this.setHud(`SABOTAGE ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} - RELAY ${Math.min(3, this.stage + 1)}/3 - ${pDist < 4 ? 'HOLD TO CUT' : `${Math.round(pDist)}m to relay`} - ${this.spotted ? 'SPOTTED - no bonus' : 'clean so far - double pay'}`);
  }

  dispose() {
    this.disposed = true;
    if (this.phase === 'running') this.phase = 'idle';
    if (this.ped) { this.group.remove(this.ped.object); this.ped = null; }
    this.baseRing.remove();
    for (const r of this.rings) r.remove();
    this.rings = [];
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    for (const m of this.lampMats) m.dispose();
    this.beaconMat.dispose();
    this.hud?.remove();
    delete (this.game as any).signalTowerSabotage;
  }
}
