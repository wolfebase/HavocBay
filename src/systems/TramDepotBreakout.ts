import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -186, CZ = 526.5; // open ground: 22 m east of street x=-164, 34.5 m south of street z=492
const GATE_X = -186, GATE_Z = 546.5;
const NEAR = 350, OPEN_H = 6, CLOSE_H = 22;
const DURATION = 240, HOLD_S = 2, ALARM_PERIOD = 30, ALARM_LEN = 6;
const CATCH_R = 3, WORK_R = 4.5;
const TRAM_X = [-28.5, -9.5, 9.5, 28.5];
const WAYPOINTS: [number, number][] = [[CX - 30, CZ - 12], [CX + 30, CZ - 12], [CX + 30, CZ + 16], [CX - 30, CZ + 16]];

interface TramShell {
  x: number; z: number; done: boolean;
  stripeMat: THREE.MeshStandardMaterial;
}

export class TramDepotBreakout implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private trams: TramShell[] = [];
  private gateRing: InstHandle;
  private targetRing: InstHandle;
  private guard: CharacterModel | null = null;
  private guardWp = 0;
  private guardCd = 0;
  private guardMoving = false;
  private alarmMat: THREE.MeshStandardMaterial | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff9f2e', size: 10 };
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private wasAlarming = false;
  private visible = false;
  private tramKind: string | null = null;

  constructor(private game: Game) {
    (game as any).tramDepotBreakout = this;
    this.tramKind = 'tram' in VEHICLE_SPECS ? 'tram' : 'tram-like' in VEHICLE_SPECS ? 'tram-like' : null;
    this.group.name = 'tram-depot-breakout';
    this.game.gfx.scene.add(this.group);
    this.buildDepot();
    this.buildTrams();
    this.gateRing = inst.add('ring', { x: GATE_X, y: 0.06, z: GATE_Z, scale: 3, color: 0xff9f2e, owner: this.group });
    this.targetRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4.5, color: 0xff9f2e, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endBreakout(false, 'Run over - you went down'); });
  }

  debug() {
    return { active: this.active, visible: this.visible, hotwired: this.idx, goal: TRAM_X.length,
      timeLeft: Math.round(this.timeLeft), alarming: this.alarming(), tramKind: this.tramKind, guard: !!this.guard };
  }

  busy() { return this.active; }

  private alarming() { return this.active && (this.elapsed % ALARM_PERIOD) < ALARM_LEN; }

  private inHours() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
    const c = new THREE.Color(hex);
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed().translate(x, y, z);
    const n = g.attributes.position.count;
    const a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    parts.push(g);
  }

  private mergeAdd(parts: THREE.BufferGeometry[], parent: THREE.Object3D) {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    parent.add(mesh);
  }

  private buildDepot() {
    const parts: THREE.BufferGeometry[] = [];
    // shed wall + roof behind the sidings, fence line, gate pillars, crates, gantry
    this.box(parts, 90, 7, 0.6, CX, 3.5, CZ - 14, 0x4a525c);
    this.box(parts, 92, 0.5, 4, CX, 7.3, CZ - 14, 0x2c333c);
    this.box(parts, 90, 2.2, 0.4, CX, 4.6, CZ - 13.6, 0xd84f3a);
    for (const dx of [-44, -22, 0, 22, 44]) this.box(parts, 0.5, 7, 0.5, CX + dx, 3.5, CZ - 13.6, 0x6a747e);
    for (let i = 0; i < 18; i++) this.box(parts, 0.18, 1.6, 0.18, CX - 47 + i * 5.5, 0.8, CZ + 16, 0x7a828c);
    this.box(parts, 96, 0.18, 0.18, CX, 1.6, CZ + 16, 0x7a828c);
    this.box(parts, 1, 4.6, 1, GATE_X - 4, 2.3, GATE_Z, 0xf2a516);
    this.box(parts, 1, 4.6, 1, GATE_X + 4, 2.3, GATE_Z, 0xf2a516);
    this.box(parts, 9, 0.6, 1.2, GATE_X, 4.7, GATE_Z, 0x37414d);
    for (const dx of [-30, -10, 10, 30]) {
      this.box(parts, 1.4, 1.4, 1.4, CX + dx, 0.7, CZ + 13, 0x8a5a3a);
      this.box(parts, 1.1, 1.1, 1.1, CX + dx + 1.6, 0.55, CZ + 13.5, 0x5a6a72);
    }
    this.box(parts, 0.4, 5, 0.4, CX - 6, 2.5, CZ - 6, 0x3a3c40);
    this.box(parts, 0.4, 5, 0.4, CX + 6, 2.5, CZ - 6, 0x3a3c40);
    this.box(parts, 12.6, 0.4, 0.4, CX, 5.1, CZ - 6, 0x3a3c40);
    this.mergeAdd(parts, this.group);
    // alarm beacon: own material so it can flash during alarms
    this.alarmMat = mats.unique({ color: 0x550000, emissive: 0xff2222, emissiveIntensity: 0.2 });
    const beacon = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.6, 0.8), this.alarmMat);
    beacon.position.set(CX, 5.5, CZ - 6);
    beacon.castShadow = false;
    this.group.add(beacon);
    // rails + sleepers for the four sidings
    for (const dx of TRAM_X) {
      this.box(parts, 0.14, 0.14, 24, CX + dx - 0.75, 0.08, CZ, 0x9aa2ab);
      this.box(parts, 0.14, 0.14, 24, CX + dx + 0.75, 0.08, CZ, 0x9aa2ab);
      for (let i = 0; i < 8; i++) this.box(parts, 2.2, 0.06, 0.3, CX + dx, 0.03, CZ - 10.5 + i * 3, 0x4a3a28);
    }
    this.mergeAdd(parts, this.group);
  }

  private buildTrams() {
    // No tram vehicle kind exists in VEHICLE_SPECS, so the fleet is merged tram shells.
    for (const dx of TRAM_X) {
      const x = CX + dx;
      const parts: THREE.BufferGeometry[] = [];
      this.box(parts, 2.6, 2.6, 11, x, 1.75, CZ, 0x2a6fd8);
      this.box(parts, 2.7, 0.5, 11.2, x, 3.25, CZ, 0xbfc5cc);
      this.box(parts, 2.62, 0.7, 10.6, x, 2.45, CZ, 0x1a2028);
      this.box(parts, 2.4, 0.8, 0.3, x, 1.5, CZ + 5.55, 0xd8dee6);
      this.box(parts, 2.4, 0.8, 0.3, x, 1.5, CZ - 5.55, 0xd8dee6);
      this.box(parts, 1.8, 0.7, 1.6, x, 0.55, CZ + 3.4, 0x22242a);
      this.box(parts, 1.8, 0.7, 1.6, x, 0.55, CZ - 3.4, 0x22242a);
      this.box(parts, 0.5, 0.35, 0.5, x - 0.7, 3.0, CZ + 5.7, 0xffe9a0);
      this.box(parts, 0.5, 0.35, 0.5, x + 0.7, 3.0, CZ + 5.7, 0xffe9a0);
      this.mergeAdd(parts, this.group);
      const stripeMat = mats.unique({ color: 0xff9f2e, emissive: 0xff9f2e, emissiveIntensity: 0.7 });
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.28, 9.6), stripeMat);
      stripe.position.set(x + 1.34, 1.55, CZ);
      stripe.castShadow = false;
      this.group.add(stripe);
      this.trams.push({ x, z: CZ, done: false, stripeMat });
    }
  }

  private startBreakout() {
    if (this.active || this.game.player.vehicle || this.game.dead) return;
    if (!this.inHours()) { this.game.hud.toast('DEPOT CLOSED', `Open ${OPEN_H}:00 to ${CLOSE_H}:00`); return; }
    this.active = true;
    this.idx = 0;
    this.timeLeft = DURATION;
    this.elapsed = 0;
    this.wasAlarming = false;
    this.guardCd = 0;
    this.guardWp = 0;
    for (const t of this.trams) {
      t.done = false;
      t.stripeMat.color.set(0xff9f2e); t.stripeMat.emissive.set(0xff9f2e); t.stripeMat.emissiveIntensity = 0.7;
    }
    const g = new CharacterModel(MODELS['man']);
    g.applyLook(randomLook('police', false, () => 0.42));
    g.object.position.set(WAYPOINTS[0][0], 0, WAYPOINTS[0][1]);
    g.whenReady.then(() => g.play('idle', 0)).catch(() => {});
    this.group.add(g.object);
    this.guard = g;
    this.gateRing.setVisible(false);
    this.targetRing.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'tram-depot-breakout', text: 'Hotwire 4 trams in 4 minutes' });
    this.game.bus.emit('crime', { kind: 'tram-depot-breakout', heat: 30, position: this.game.player.position.clone() });
    this.game.hud.toast('TRAM DEPOT BREAKOUT', `Hotwire ${TRAM_X.length} trams in order - ${DURATION / 60} minutes`);
  }

  private endBreakout(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (this.guard) { this.group.remove(this.guard.object); this.guard = null; }
    this.targetRing.setVisible(false);
    this.setHud('');
    if (this.alarmMat) this.alarmMat.emissiveIntensity = 0.2;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'tram depot breakout' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'tram-depot-breakout' });
      this.game.hud.toast('FLEET STOLEN', `+${PAY.big} dollars - the depot is yours`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tram-depot-breakout' });
      this.game.hud.toast('BREAKOUT BLOWN', why);
    }
  }

  private hotwire() {
    const t = this.trams[this.idx];
    if (!this.active || !t || t.done) return;
    t.done = true;
    this.idx++;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'tram hotwired' });
    t.stripeMat.color.set(0x3cdc5a); t.stripeMat.emissive.set(0x3cdc5a); t.stripeMat.emissiveIntensity = 1.4;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(t.x, 1.5, t.z) });
    if (this.alarming()) {
      this.timeLeft -= 10;
      this.game.hud.toast('HOTWIRED MID-ALARM', `+${pay} dollars - alarm costs 10 seconds`);
    } else {
      this.game.hud.toast('TRAM HOTWIRED', `+${pay} dollars${wanted ? ' (wanted +25%)' : ''} - ${this.idx}/${TRAM_X.length}`);
    }
    if (this.idx >= TRAM_X.length) this.endBreakout(true, '');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.visible = this.active || (!camFar && this.inHours());
    this.group.visible = !camFar || this.active;
    if (camFar && !this.active) return;
    if (!this.active) {
      this.gateRing.setVisible(!camFar && this.inHours());
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && this.inHours()
        && (p.x - GATE_X) ** 2 + (p.z - GATE_Z) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'tram-depot-breakout', x: GATE_X, y: 1, z: GATE_Z, r: 7, priority: 4,
          label: `Break into the tram depot - ${TRAM_X.length} trams, ${PAY.big} dollars payout`,
          act: () => this.startBreakout(),
        });
      } else if (!camFar) {
        this.setHud(this.inHours() ? '' : `Tram Depot Breakout - open ${OPEN_H}:00 to ${CLOSE_H}:00`);
      }
      return;
    }
    this.elapsed += dt;
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endBreakout(false, 'Out of time - the yard locked down'); return; }
    // alarm: 6 s sounding every 30 s
    const alarming = this.alarming();
    if (alarming && !this.wasAlarming) {
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.7, position: new THREE.Vector3(CX, 2, CZ) });
      this.game.hud.toast('DEPOT ALARM', 'Hotwiring now costs 10 seconds');
    }
    if (this.alarmMat) this.alarmMat.emissiveIntensity = alarming ? (Math.floor(this.elapsed * 6) % 2 ? 2.2 : 0.2) : 0.2;
    this.wasAlarming = alarming;
    // yard guard patrols the sidings
    this.guardCd = Math.max(0, this.guardCd - dt);
    const p = this.game.player.position;
    if (this.guard) {
      const [wx, wz] = WAYPOINTS[this.guardWp];
      const gx = this.guard.object.position.x, gz = this.guard.object.position.z;
      const dx = wx - gx, dz = wz - gz, dist = Math.hypot(dx, dz);
      if (dist < 1.2) {
        this.guardWp = (this.guardWp + 1) % WAYPOINTS.length;
        if (this.guardMoving) { this.guardMoving = false; this.guard.play('idle', 0.2); }
      } else {
        if (!this.guardMoving) { this.guardMoving = true; this.guard.play('walk', 0.2); }
        const step = Math.min(dist, 2.1 * dt);
        this.guard.object.position.set(gx + (dx / dist) * step, 0, gz + (dz / dist) * step);
        this.guard.object.rotation.y = Math.atan2(dx, dz);
      }
      this.guard.update(dt);
      if (!this.game.player.vehicle && this.guardCd <= 0 && Math.hypot(p.x - gx, p.z - gz) < CATCH_R) {
        this.guardCd = 6;
        this.timeLeft -= 10;
        this.game.hud.toast('YARD GUARD SPOTTED YOU', '-10 seconds - break line of sight');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_002.ogg', { volume: 0.6, position: new THREE.Vector3(gx, 1.5, gz) });
      }
    }
    // current tram: blip, ring, hold-to-hotwire offer
    const cur = this.trams[this.idx];
    if (cur) {
      this.blip.x = cur.x; this.blip.z = cur.z;
      this.game.frameBlips.push(this.blip);
      this.targetRing.set(cur.x, 0.06, cur.z, 4.5);
      const wanted = this.game.wanted.level > 0;
      if (!this.game.player.vehicle && !this.game.dead
        && (p.x - cur.x) ** 2 + (p.z - cur.z) ** 2 < WORK_R * WORK_R) {
        (this.game as any).interact?.offer({
          id: 'tram-depot-hotwire', x: cur.x, y: 1, z: cur.z, r: WORK_R, priority: 6, hold: HOLD_S,
          label: `Hold to hotwire tram ${this.idx + 1}/${TRAM_X.length} - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`,
          act: () => this.hotwire(),
        });
      }
    }
    const wanted = this.game.wanted.level > 0;
    this.setHud(`TRAM BREAKOUT ${this.idx}/${TRAM_X.length} - ${Math.ceil(this.timeLeft)}s left${alarming ? ' - ALARM!' : ''}${wanted ? ' - wanted +25%' : ''}`);
  }

  dispose() {
    this.disposed = true;
    if (this.guard) { this.group.remove(this.guard.object); this.guard = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    if (this.alarmMat) this.alarmMat.dispose();
    for (const t of this.trams) t.stripeMat.dispose();
    this.gateRing.remove();
    this.targetRing.remove();
    this.hud?.remove();
    delete (this.game as any).tramDepotBreakout;
  }
}
