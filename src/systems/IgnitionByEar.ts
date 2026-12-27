import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 164, CZ = -82, KERB_Z = CZ + 11;
const RUN_S = 240;
const NEAR = 300;
const SPOTS: { x: number; z: number }[] = [
  { x: 136, z: KERB_Z }, { x: 149, z: KERB_Z }, { x: 162, z: KERB_Z }, { x: 175, z: KERB_Z }, { x: 188, z: KERB_Z },
];
const SIGN = { x: 171.5, z: KERB_Z };
const KINDS = ['sedan', 'hatchback', 'muscle', 'sedan', 'suv'];
const COLORS = [0xd8262c, 0x2a6fd8, 0xd8a41f, 0x3a9d54, 0x8a5ad8];
const CHOICES = ['CRANK', 'FLOOD-CLEAR', 'WAIT'] as const;
type State = 'hot' | 'cold' | 'flooded';
type Choice = (typeof CHOICES)[number];

interface Target {
  x: number; z: number; state: State; listened: boolean; started: boolean;
  vehicle: any | null; fallback: THREE.Group | null; heatDone: boolean;
}

export class IgnitionByEar implements System {
  static anchor = { x: CX, z: -82, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private targets: Target[] = [];
  private runLeft = 0;
  private runOn = false;
  private startedCount = 0;
  private choiceIdx = 0;
  private choiceT = 0;
  private clickT = 0;
  private hudT = 0;
  private blip: Blip = { x: CX, z: KERB_Z, color: '#ffd23f', size: 10 };
  private signMat = mats.unique({ color: 0x1c1f6e, emissive: 0xffa726, emissiveIntensity: 1.1, roughness: 0.5 });
  private ring: InstHandle | null = null;
  private beam: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).ignitionByEar = this;
    this.group.name = 'ignition-by-ear';
    this.game.gfx.scene.add(this.group);
    this.buildSign();
    this.ring = inst.add('ring', { x: SIGN.x, y: 0.06, z: SIGN.z, scale: 3, color: 0xffa726, owner: this.group });
    this.beam = inst.add('beam', { x: SIGN.x, y: 0, z: SIGN.z, sy: 16, color: 0xffa726, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { /* HUD not ready */ }
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'ignition-ear', name: 'IGNITION BY EAR', glyph: 'K', bg: '#7a4a12',
        rows: () => [
          { t: 'Hotwire by ear', s: this.runOn ? `${this.startedCount}/5 started - ${Math.ceil(this.runLeft)}s left` : 'Night run, 20:00-02:00', c: '#ffd23f' },
          { t: 'Start a run', s: `${PAY.job} per car, ${PAY.gig} for all 5`, act: () => this.start() },
        ],
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private buildSign() {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.22, 2.6, 0.22), mats.std({ color: 0x3a3f46, roughness: 0.6, metalness: 0.6 }));
    post.position.set(SIGN.x, 1.3, SIGN.z); post.castShadow = false;
    const panel = new THREE.Mesh(new THREE.BoxGeometry(3.4, 1.3, 0.14), this.signMat);
    panel.position.set(SIGN.x, 3.1, SIGN.z); panel.rotation.y = Math.PI / 4; panel.castShadow = false;
    this.group.add(post, panel);
  }

  private sound(url: string, rate: number, vol = 0.55) {
    try { (this.game as any).audio?.play(url, { volume: vol, rate, position: this.game.player.position }); } catch { /* optional */ }
  }

  private inHours() { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 2; }

  start() {
    if (this.disposed || this.runOn) return;
    this.clearTargets();
    this.targets = SPOTS.map((s, i) => ({ x: s.x, z: s.z, state: (['hot', 'cold', 'flooded', 'hot', 'cold'] as State[])[i], listened: false, started: false, vehicle: null, fallback: null, heatDone: false }));
    for (let i = 0; i < this.targets.length; i++) this.spawnCar(this.targets[i], i);
    // shuffle hidden states so the pattern is not memorised
    for (let i = this.targets.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; const t = this.targets[i].state; this.targets[i].state = this.targets[j].state; this.targets[j].state = t; }
    this.runOn = true; this.runLeft = RUN_S; this.startedCount = 0; this.choiceIdx = 0; this.choiceT = 0; this.clickT = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'ignition-by-ear', text: 'Start 5 cars by ear' });
    this.game.hud.toast('IGNITION BY EAR', 'Listen: high fast = hot, low slow = cold, dull double = flooded. Tap when the choice matches.');
    this.sound('/assets/audio/kenney-interface-sounds/click_002.ogg', 1, 0.5);
  }

  private spawnCar(t: Target, i: number) {
    const spawn = (this.game as any).spawnVehicle?.bind(this.game);
    if (typeof spawn === 'function') {
      try {
        const v = spawn(KINDS[i % KINDS.length], new THREE.Vector3(t.x, 0.9, t.z), Math.PI / 2, COLORS[i % COLORS.length]);
        if (v) { t.vehicle = v; try { v.input.handbrake = true; } catch { /* gone */ } return; }
      } catch { /* fall through to fallback */ }
    }
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(1.9, 0.7, 4.4).toNonIndexed(); body.translate(0, 0.6, 0); parts.push(body);
    const cab = new THREE.BoxGeometry(1.7, 0.6, 2.2).toNonIndexed(); cab.translate(0, 1.2, -0.2); parts.push(cab);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const g = new THREE.Group();
    const mesh = new THREE.Mesh(geo, mats.std({ color: COLORS[i % COLORS.length], roughness: 0.4, metalness: 0.5 }));
    mesh.castShadow = false; mesh.rotation.y = Math.PI / 2; g.add(mesh); g.name = 'ignition-fallback-car';
    g.position.set(t.x, 0, t.z);
    this.group.add(g);
    t.fallback = g;
  }

  private carPos(t: Target): { x: number; z: number } | null {
    if (t.vehicle && !t.vehicle.destroyed) { try { return { x: t.vehicle.position.x, z: t.vehicle.position.z }; } catch { /* stale */ } }
    if (t.fallback) return { x: t.fallback.position.x, z: t.fallback.position.z };
    return null;
  }

  private clearTargets() {
    for (const t of this.targets) {
      if (t.vehicle && !t.vehicle.destroyed && this.game.player.vehicle !== t.vehicle) {
        try { (this.game as any).removeVehicle?.(t.vehicle); } catch { /* already gone */ }
      }
      if (t.fallback) { this.group.remove(t.fallback); t.fallback.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); }); }
    }
    this.targets = [];
  }

  stop(pass: boolean) {
    if (!this.runOn) return;
    this.runOn = false;
    this.setHud('');
    if (!pass) this.game.bus.emit('mission', { kind: 'abandon', id: 'ignition-by-ear' });
    this.clearTargets();
  }

  private fail() {
    this.game.hud.toast('TIME UP', 'The lot quiets down - try again');
    this.game.bus.emit('mission', { kind: 'fail', id: 'ignition-by-ear' });
    this.stop(false);
  }

  private finish() {
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'ignition by ear gig' });
    this.game.hud.toast('GIG COMPLETE', `+${PAY.gig} dollars - five cars by ear`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 1, 0.6);
    this.game.bus.emit('mission', { kind: 'pass', id: 'ignition-by-ear' });
    this.stop(true);
  }

  private applyChoice(t: Target, idx: number) {
    const choice = CHOICES[idx];
    const n = this.targets.indexOf(t) + 1;
    if (choice === 'CRANK') {
      if (t.state === 'hot') {
        t.started = true; t.listened = false; this.startedCount++;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'ignition by ear car' });
        this.game.hud.toast(`CAR ${n} STARTED`, `+${PAY.job} dollars - it caught`);
        this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 1.1, 0.6);
        if (t.vehicle) { try { t.vehicle.input.handbrake = false; } catch { /* gone */ } }
        if (this.startedCount >= 5) this.finish();
      } else {
        t.state = 'flooded'; t.listened = false; this.runLeft = Math.max(0, this.runLeft - 10);
        this.game.hud.toast(`CAR ${n} FLOODED`, '-10 seconds - wrong crank. Clear it next.');
        this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.8, 0.6);
      }
    } else if (choice === 'FLOOD-CLEAR') {
      if (t.state === 'flooded') {
        t.state = 'hot'; t.listened = false;
        this.game.hud.toast(`CAR ${n} CLEARED`, 'Starter drained - listen, then crank when it sounds hot.');
        this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 1, 0.55);
      } else {
        this.game.hud.toast(`CAR ${n}`, 'Nothing to clear - listen again.');
        this.sound('/assets/audio/kenney-interface-sounds/click_004.ogg', 0.8, 0.4);
      }
    } else { // WAIT
      if (t.state === 'cold') { t.state = 'hot'; this.game.hud.toast(`CAR ${n} WARMED`, 'It idles warmer - listen, then crank.'); }
      else if (t.state === 'hot') { t.state = 'cold'; this.game.hud.toast(`CAR ${n} COOLED`, 'Too long waiting - listen again.'); }
      else this.game.hud.toast(`CAR ${n} SOAKED`, 'Waiting does not clear a flood.');
      t.listened = false;
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.9, 0.45);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.runOn; }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { if (this.group.visible) this.group.visible = false; return; }
    this.group.visible = true;
    this.signMat.emissiveIntensity = 0.8 + Math.sin(this.game.time * 2.2) * 0.35;
    const p = this.game.player.position;
    const interact = (this.game as any).interact;

    if (!this.runOn) {
      if (!this.game.dead && (p.x - SIGN.x) ** 2 + (p.z - SIGN.z) ** 2 < 49) {
        interact?.offer({
          id: 'ignition-start', x: SIGN.x, y: 1, z: SIGN.z, r: 7, priority: 4, vehicleOk: true,
          label: this.inHours() ? `Start ignition by ear - ${PAY.job} per car, ${PAY.gig} for 5` : 'Ignition by ear runs 20:00-02:00',
          act: () => { if (this.inHours()) this.start(); else this.game.hud.toast('CLOSED', 'Ignition by ear runs 20:00-02:00'); },
        });
      }
      if (this.lastHud) this.setHud('');
      return;
    }

    this.runLeft -= d;
    if (this.runLeft <= 0) { this.fail(); return; }
    // blip nearest unstarted car (one blip)
    let nearest: Target | null = null, bd = Infinity;
    for (const t of this.targets) {
      if (t.started) continue;
      const cp = this.carPos(t); if (!cp) continue;
      const dd = (cp.x - p.x) ** 2 + (cp.z - p.z) ** 2;
      if (dd < bd) { bd = dd; nearest = t; }
    }
    if (nearest) { const cp = this.carPos(nearest); if (cp) { this.blip.x = cp.x; this.blip.z = cp.z; this.game.frameBlips.push(this.blip); } }

    // driven-off heat: once per started car
    for (const t of this.targets) {
      if (!t.started || t.heatDone || !t.vehicle || t.vehicle.destroyed) continue;
      try { if (t.vehicle.driver === 'player' && Math.abs(t.vehicle.speed) > 2) { t.heatDone = true; (this.game as any).wanted?.addHeat?.(25); this.game.hud.toast('CAR DRIVEN OFF', '+25 heat'); } } catch { /* stale */ }
    }

    // 1 Hz click check: nearest unstarted car in earshot clicks by hidden state
    this.clickT -= d;
    if (this.clickT <= 0 && nearest && bd < 256) {
      const t = nearest;
      if (t.state === 'hot') { this.clickT = 0.35; this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', 1.7, 0.5); this.sound('/assets/audio/kenney-interface-sounds/click_002.ogg', 1.9, 0.3); }
      else if (t.state === 'cold') { this.clickT = 1.1; this.sound('/assets/audio/kenney-interface-sounds/click_005.ogg', 0.55, 0.55); }
      else { this.clickT = 1.6; this.sound('/assets/audio/kenney-interface-sounds/click_003.ogg', 0.85, 0.5); this.sound('/assets/audio/kenney-interface-sounds/glitch_001.ogg', 0.7, 0.25); }
    } else if (this.clickT <= 0) this.clickT = 0.5;

    // offers for the nearest unstarted car within reach
    if (nearest && !this.game.dead && bd < 36) {
      const cp = this.carPos(nearest)!;
      const n = this.targets.indexOf(nearest) + 1;
      if (!nearest.listened) {
        interact?.offer({
          id: `ignition-listen-${n}`, x: cp.x, y: 1, z: cp.z, r: 6, priority: 6, vehicleOk: true,
          label: `Listen to starter - car ${n} (1 Hz clicks: pitch and gap)`,
          act: () => { nearest!.listened = true; this.choiceIdx = 0; this.choiceT = 0; this.game.hud.toast(`CAR ${n}`, 'Listen, then tap when the choice matches the sound.'); },
        });
      } else {
        this.choiceT -= d;
        if (this.choiceT <= 0) { this.choiceT = 1.1; this.choiceIdx = (this.choiceIdx + 1) % 3; }
        const ch = CHOICES[this.choiceIdx];
        interact?.offer({
          id: `ignition-choice-${n}`, x: cp.x, y: 1, z: cp.z, r: 6, priority: 6, vehicleOk: true,
          label: `Car ${n}: ${ch}`,
          act: () => { if (nearest && !nearest.started) this.applyChoice(nearest, this.choiceIdx); },
        });
        // walking away forgets the listen
        if (bd >= 49) { nearest.listened = false; }
      }
    }
    // cycle the listening prompt away when leaving
    for (const t of this.targets) if (t.listened && !t.started) { const cp = this.carPos(t); if (cp && (cp.x - p.x) ** 2 + (cp.z - p.z) ** 2 >= 49) t.listened = false; }

    this.hudT -= d;
    if (this.hudT <= 0) { this.hudT = 0.25; this.setHud(`IGNITION BY EAR  ${this.startedCount}/5 started  ${Math.ceil(this.runLeft)}s left  - listen, no gauges`); }
  }

  debug() {
    return {
      active: this.runOn, visible: this.group.visible,
      started: this.startedCount, targets: this.targets.length,
      timeLeft: this.runOn ? Math.ceil(this.runLeft) : 0, inHours: this.inHours(),
    };
  }

  dispose() {
    this.disposed = true;
    this.stop(false);
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ring?.remove(); this.beam?.remove();
    this.signMat.dispose();
    this.hud?.remove();
    delete (this.game as any).ignitionByEar;
  }
}
