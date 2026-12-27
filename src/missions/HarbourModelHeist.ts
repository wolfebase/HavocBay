import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { HeistPlan, HeistDef } from './HeistPlanner';

const HX = -452, HZ = -384; // harbour models hall, in the open dock yard by the quay
const SX = -141, SZ = -109; // safehouse board fallback
const NEAR = 280;
const DURATION = 300; // 5 minutes
const STAGE_TIME = 2;
const ALARM_WINDOW = 6;
const ALARM_CHANCE = 0.3;

interface Stage { id: string; label: string; verb: string; x: number; z: number; detail: string }

const STAGES: Stage[] = [
  { id: 'scope', label: 'SCOPE', verb: 'Scope the trophy case', x: HX, z: HZ + 4, detail: 'Note the torch, the case and the guard rota.' },
  { id: 'grab', label: 'GRAB', verb: 'Grab the harbour model', x: HX - 2, z: HZ - 2, detail: 'Take the model, the torch and the trophy.' },
  { id: 'escape', label: 'ESCAPE', verb: 'Escape through the south gate', x: HX, z: HZ + 44, detail: 'Out before the hall wakes up.' },
  { id: 'split', label: 'SPLIT', verb: 'Split the take at the van', x: HX - 8, z: HZ + 44, detail: 'Count it out by crew skill.' },
];

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class HarbourModelHeist implements System {
  static anchor = { x: HX, z: HZ, r: 90 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private blip: Blip = { x: HX, z: HZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private trophy!: THREE.Mesh;
  private trophyMat = mats.unique({ color: 0xd8a820, roughness: 0.25, metalness: 0.85, emissive: 0xffaa00, emissiveIntensity: 0.55 });
  private ped: CharacterModel | null = null;
  private active = false;
  private starting = false;
  private disposed = false;
  private stage = 0;
  private timeLeft = 0;
  private alarm = false;
  private alarmT = 0;
  private stagePay = 0;
  private plan: HeistPlan | null = null;
  private planDef: HeistDef | null = null;
  private lastShare = 0;

  constructor(private game: Game) {
    (game as any).harbourModelHeist = this;
    this.group.name = 'harbour-model-heist';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: HX, y: 0.06, z: HZ + 4, scale: 2.6, color: 0xffd23f, owner: this.group });
    this.ring.setVisible(false);
    const m = new CharacterModel(MODELS.woman);
    m.applyLook(randomLook('worker', true, () => 0.37));
    m.object.position.set(HX + 3.2, 0, HZ + 6.5);
    m.object.rotation.y = Math.PI;
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.group.add(m.object);
    this.ped = m;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;white-space:pre-line';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build(): void {
    const parts: THREE.BufferGeometry[] = [];
    const push = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, ry = 0) => {
      const g = coloured(geo, color);
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      parts.push(g);
    };
    // Hall shell: floor, walls (gap on south face for the door), roof slab, pediment.
    push(new THREE.BoxGeometry(18, 0.3, 14), 0x6e6255, HX, 0.15, HZ);
    push(new THREE.BoxGeometry(18, 5, 0.4), 0x4a5a6e, HX, 2.5, HZ + 7);
    push(new THREE.BoxGeometry(18, 5, 0.4), 0x4a5a6e, HX, 2.5, HZ - 7);
    push(new THREE.BoxGeometry(0.4, 5, 14), 0x4a5a6e, HX - 9, 2.5, HZ);
    push(new THREE.BoxGeometry(0.4, 5, 14), 0x4a5a6e, HX + 9, 2.5, HZ);
    push(new THREE.BoxGeometry(18.6, 0.4, 14.6), 0x37414f, HX, 5.2, HZ);
    push(new THREE.BoxGeometry(6, 1.6, 0.4), 0x2b3a4a, HX, 5.9, HZ + 7);
    // Windows / shutters on the north face.
    for (let i = -2; i <= 2; i++) push(new THREE.BoxGeometry(2, 1.8, 0.15), 0xbfd9e8, HX + i * 3.4, 3.1, HZ + 6.75);
    // Display cases (glass tops via bright trim), pedestal, crates, lamp posts.
    for (const dx of [-6, 0, 6]) {
      push(new THREE.BoxGeometry(2.6, 0.9, 1.1), 0x5a3a24, HX + dx, 0.75, HZ - 3);
      push(new THREE.BoxGeometry(2.8, 0.08, 1.3), 0xd8a820, HX + dx, 1.22, HZ - 3);
    }
    push(new THREE.BoxGeometry(1.2, 1.15, 1.2), 0x8a7a5a, HX - 2, 0.9, HZ - 2);
    push(new THREE.BoxGeometry(1.5, 0.1, 1.5), 0xd8a820, HX - 2, 1.52, HZ - 2);
    push(new THREE.BoxGeometry(1.1, 1.1, 1.1), 0x7a4a2a, HX + 6.5, 0.85, HZ + 4);
    push(new THREE.BoxGeometry(0.9, 0.9, 0.9), 0x6a6f78, HX + 7.2, 0.75, HZ + 4.8);
    for (const s of [-1, 1]) {
      push(new THREE.CylinderGeometry(0.09, 0.09, 3.4, 8), 0x333333, HX + s * 7.5, 1.7, HZ + 8.4);
      push(new THREE.SphereGeometry(0.28, 10, 8), 0xffd23f, HX + s * 7.5, 3.55, HZ + 8.4);
    }
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }));
      mesh.receiveShadow = true;
      mesh.castShadow = false;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.group.add(mesh);
    }
    // The trophy: gold model on the pedestal, pulsing when a heist is live.
    this.trophy = new THREE.Mesh(new THREE.OctahedronGeometry(0.34), this.trophyMat);
    this.trophy.position.set(HX - 2, 2.0, HZ - 2);
    this.trophy.castShadow = false;
    this.group.add(this.trophy);
    // Torch / guide beam at the hall door.
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.3, 6, 8, 1, true), mats.basic({ color: 0xffd23f, transparent: true, opacity: 0.25, depthWrite: false }));
    beam.position.set(HX, 3, HZ + 8.6);
    this.group.add(beam);
  }

  private planner(): { planFor(id: string): HeistPlan | null; skillFor(id: string, role: string): number; list(): HeistDef[] } | null {
    const p = this.game.feature<{ planFor(id: string): HeistPlan | null; skillFor(id: string, role: string): number; list(): HeistDef[] }>('HeistPlanner');
    return p && typeof p.planFor === 'function' && typeof p.list === 'function' ? p : null;
  }

  private readPlan(): void {
    this.plan = null;
    this.planDef = null;
    const p = this.planner();
    if (!p) return;
    try {
      this.plan = p.planFor('harbour-model');
      this.planDef = p.list().find((d) => d.id === 'harbour-model') ?? null;
    } catch { /* planner optional */ }
  }

  private crewShare(): number {
    // Gross is PAY.heist. With a real plan, crew cuts (from the def, if any)
    // come off the top and the rest is split by skill; without one, flat 60/40.
    if (this.plan && this.planDef) {
      let cuts = 0;
      for (const slot of this.planDef.crew) {
        const opt = slot.options.find((o) => o.name === this.plan!.crew[slot.role]);
        if (opt) cuts += Math.round((PAY.heist * opt.cut) / 100);
      }
      const rest = Math.max(0, PAY.heist - cuts);
      const skills = Object.values(this.plan.skills);
      const avg = skills.length ? skills.reduce((a, b) => a + b, 0) / skills.length : 3;
      return Math.max(0, Math.round(rest * (0.45 + (avg - 3) * 0.08)));
    }
    if (this.plan) {
      const skills = Object.values(this.plan.skills);
      const avg = skills.length ? skills.reduce((a, b) => a + b, 0) / skills.length : 3;
      return Math.max(0, Math.round(PAY.heist * (0.45 + (avg - 3) * 0.05)));
    }
    return Math.round(PAY.heist * 0.6);
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private async startHeist(): Promise<void> {
    if (this.active || this.starting || this.disposed) return;
    this.starting = true;
    const d = (this.game as any).dialogue as { play(lines: unknown[]): Promise<string | null> } | undefined;
    if (d && typeof d.play === 'function') {
      try {
        const pick = await d.play([
          { who: 'hollis', text: 'Hollis: The harbour model has sat in that hall for twenty years. Tonight the torch goes with it.' },
          { who: 'hollis', text: 'Scope it, grab it, get through the south gate, then split the take at the van. Five minutes. No fuss.' },
          { who: 'player', text: 'What is my cut?', choice: [{ label: 'Crew skill decides - take the job', value: 'yes' }, { label: 'Not tonight', value: 'no' }] },
        ]);
        if (pick !== 'yes' || this.disposed) { this.starting = false; return; }
      } catch { /* dialogue optional: fall through and run */ }
    }
    this.starting = false;
    this.readPlan();
    this.active = true;
    this.stage = 0;
    this.timeLeft = DURATION;
    this.alarm = false;
    this.stagePay = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'harbour-model-heist', text: 'Harbour Model Heist' });
    this.game.hud.toast('HEIST ON', 'Scope the trophy case - 5 minutes on the clock.');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private completeStage(): void {
    const st = STAGES[this.stage];
    this.stagePay += PAY.petty;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'harbour-model stage: ' + st.id });
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'harbour-model-heist', text: st.label });
    this.game.hud.toast(st.label + ' DONE', `+${PAY.petty} dollars. ${this.stage < STAGES.length - 1 ? 'Next: ' + STAGES[this.stage + 1].verb : 'Banking the split.'}`);
    this.stage++;
    if (this.stage >= STAGES.length) { this.finish(true); return; }
    this.alarm = Math.random() < ALARM_CHANCE;
    this.alarmT = ALARM_WINDOW;
    if (this.alarm) this.game.hud.toast('ALARM!', 'Quiet it before the hall wakes up - hold to work for 1 second.');
  }

  private quietAlarm(): void {
    this.alarm = false;
    this.game.hud.toast('ALARM QUIET', 'The hall sleeps on. Keep moving.');
  }

  private tripAlarm(): void {
    this.alarm = false;
    try { this.game.wanted.addHeat(50); } catch { /* wanted optional */ }
    this.game.bus.emit('crime', { kind: 'harbour-model-alarm', heat: 50, position: this.game.player.position.clone() });
    this.game.hud.toast('ALARM RANG', 'Heat up half a star. The next stage is still yours.');
  }

  private finish(ok: boolean): void {
    const was = this.active;
    this.active = false;
    this.alarm = false;
    this.setHud('');
    this.ring.setVisible(false);
    if (!was) return;
    if (ok) {
      const share = this.crewShare();
      this.lastShare = share;
      this.game.bus.emit('cash', { amount: share, reason: 'harbour-model split' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'harbour-model-heist', text: `Split banked +${share}` });
      this.game.hud.toast('HEIST BANKED', `${share} dollars is your share of the ${PAY.heist} dollar take.`);
      this.trophy.position.set(HX - 2, 2.0, HZ - 2);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'harbour-model-heist', text: 'Time expired' });
      this.game.hud.toast('TIME EXPIRED', 'The hall locks up. Hollis will find another night.');
    }
  }

  busy(): boolean { return this.active; }

  update(dt: number): void {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - HX) * (cam.x - HX) + (cam.z - HZ) * (cam.z - HZ) < NEAR * NEAR;
    this.group.visible = near;
    if (!near && !this.active) return;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    // Trophy glint only when close / live.
    if (near) {
      this.trophy.rotation.y += dt * (this.active ? 3.2 : 0.6);
      this.trophy.position.y = 2.0 + Math.sin(this.game.time * 2.2) * 0.05;
      this.trophyMat.emissiveIntensity = this.active ? 1.1 + Math.sin(this.game.time * 6) * 0.45 : 0.55;
      if (Math.hypot(cam.x - HX, cam.z - HZ) < 120 && this.ped) { try { this.ped.update(dt); } catch { /* not ready */ } }
    }
    if (!this.active) {
      // Idle blip at the hall (one blip), plus the start offer.
      if (near) this.game.frameBlips.push(this.blip);
      this.setHud('');
      if (onFoot && !this.starting) {
        const atHall = (p.x - HX) ** 2 + (p.z - (HZ + 6)) ** 2 < 36;
        const atSafehouse = (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 36 && !this.planner();
        if (atHall) (this.game as any).interact?.offer({
          id: 'harbour-model-start', x: HX, y: 1, z: HZ + 6, r: 6, priority: 3,
          label: 'Plan the Harbour Model Heist with Hollis', act: () => { void this.startHeist(); },
        });
        else if (atSafehouse) (this.game as any).interact?.offer({
          id: 'harbour-model-safehouse', x: SX, y: 1, z: SZ, r: 6, priority: 3,
          label: 'Plan the Harbour Model Heist at the safehouse', act: () => { void this.startHeist(); },
        });
      }
      return;
    }
    // Live heist: one blip on the current stage.
    const st = STAGES[Math.min(this.stage, STAGES.length - 1)];
    this.blip.x = st.x; this.blip.z = st.z;
    this.blip.color = this.alarm ? '#ff4444' : '#ffd23f';
    this.game.frameBlips.push(this.blip);
    this.ring.set(st.x, 0.06, st.z, 2.6 + Math.sin(this.game.time * 4) * 0.25);
    this.ring.setColor(this.alarm ? 0xff4444 : 0xffd23f);
    this.ring.setVisible(true);
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    if (this.alarm) {
      this.alarmT -= dt;
      if (this.alarmT <= 0) this.tripAlarm();
    }
    const mm = Math.floor(Math.max(0, this.timeLeft) / 60);
    const ss = Math.floor(Math.max(0, this.timeLeft) % 60).toString().padStart(2, '0');
    this.setHud(this.alarm
      ? `ALARM ${Math.ceil(this.alarmT)}s - QUIET IT NOW\n${st.label}: ${st.verb} - ${mm}:${ss}`
      : `${st.label} ${this.stage + 1}/4 - ${st.verb}\n${st.detail} - ${mm}:${ss}`);
    if (!onFoot) return;
    const nearStage = (p.x - st.x) ** 2 + (p.z - st.z) ** 2 < 16;
    if (!nearStage) return;
    if (this.alarm) {
      (this.game as any).interact?.offer({
        id: 'harbour-model-alarm', x: st.x, y: 1, z: st.z, r: 4, priority: 5, hold: 1,
        label: 'Quiet the alarm', act: () => this.quietAlarm(),
      });
    } else {
      (this.game as any).interact?.offer({
        id: 'harbour-model-stage-' + st.id, x: st.x, y: 1, z: st.z, r: 4, priority: 4, hold: STAGE_TIME,
        label: `${st.verb} - hold to work`, act: () => this.completeStage(),
      });
    }
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      stage: STAGES[this.stage]?.id ?? 'done',
      stageIndex: this.stage,
      timeLeft: Math.round(Math.max(0, this.timeLeft)),
      alarm: this.alarm,
      stagePay: this.stagePay,
      lastShare: this.lastShare,
      hasPlan: !!this.plan,
      hall: { x: HX, z: HZ },
    };
  }

  dispose(): void {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.trophyMat.dispose();
    try { this.ring.remove(); } catch { /* already gone */ }
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).harbourModelHeist;
  }
}
