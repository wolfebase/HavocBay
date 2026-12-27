/**
 * S737 - Flying Skill Tutor: thermals and touch-downs.
 * At the airfield (388, -60, in the suburbs park) an interact.offer rents a plane for
 * PAY.petty, then 4 blipped air gates in order. Fly through a gate and hold
 * to work 1 s to slot through it: each pays PAY.petty, finishing pays
 * PAY.score and raises the flying skill. A thermal (35% per gate, guaranteed
 * on gate 2) lifts the plane early: hold to work 1 s to trim, or lose that
 * gate. The last gate flies low over the touch-down pad at (388, -52).
 * Show spot: 403,2,-60,12,388,2,-60.
 * Planes are the real Kestrel via Planes.debugPlace() ((game as any).planes;
 * Planes is pushed directly, not via addSystem, so game.feature('Planes') is
 * only a fallback). If no plane can be launched, any VEHICLE_SPECS kind with
 * plane/air/craft/jet/heli in its name is spawned instead; otherwise the
 * rental is refused. Skills.award() is private, so flying gains use the
 * (skills as any).award('flying', n) precedent, with a direct field bump +
 * toast as fallback. One lesson, one blip, idle when no lesson is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { IS_TOUCH } from '../core/Tier';
import { keyHint } from '../ui/KeyHint';
import { props } from '../render/PropKit';

const AX = 388, AZ = -60;
const GATES = 4, LESSON_S = 240, GATE_R = 16, NEAR_R = 45, THERMAL_S = 8;
const NEAR = 320;

interface Gate { x: number; y: number; z: number; }
const GATE_POS: Gate[] = [
  { x: AX + 60, y: 48, z: AZ },
  { x: AX + 40, y: 54, z: AZ - 50 },
  { x: AX - 15, y: 50, z: AZ - 65 },
  { x: AX, y: 14, z: AZ + 8 },
];

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class FlyingSkillTutor implements System {
  static anchor = { x: AX, z: AZ, r: 120 };
  private group = new THREE.Group();
  private hoops: InstHandle[] = [];
  private orb!: InstHandle;
  private blip: Blip = { x: AX, z: AZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private gate = 0;
  private left = 0;
  private thermal = false;
  private thermalLeft = 0;
  private thermalRolled = false;
  private grace = 0;
  private lessons = 0;
  private usingFallbackVehicle = false;

  constructor(private game: Game) {
    (game as any).flyingSkillTutor = this;
    this.group.name = 'flying-skill-tutor';
    this.buildAirfield();
    this.game.gfx.scene.add(this.group);
    for (let i = 0; i < GATES; i++) {
      this.hoops.push(inst.add('hoop', { x: GATE_POS[i].x, y: GATE_POS[i].y, z: GATE_POS[i].z, scale: 11, color: 0xffd23f, owner: this.group, visible: false }));
    }
    this.orb = inst.add('orb', { x: AX, y: 60, z: AZ, scale: 2.5, color: 0xff5a3a, owner: this.group, visible: false });
    props.add(this.group, 'bench', { x: AX + 6, z: AZ - 1, rotY: -0.3, color: 0x4a3a26 });
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endLesson('You went down in the lesson', 0); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'flying-tutor', name: 'FLYING TUTOR', glyph: 'P', bg: '#1d5f7a',
        rows: () => [
          { t: 'Flying Skill Tutor', s: this.active ? `Gate ${this.gate + 1}/${GATES} - ${Math.ceil(this.left)}s left` : `Rent at ${AX}, ${AZ} - 4 gates, finish pays ${PAY.score} dollars`, c: '#ffd23f' },
          { t: 'Rent a lesson plane', s: this.active ? 'Lesson live' : `${PAY.petty} dollars, each gate ${PAY.petty} dollars`, act: () => this.startLesson() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, gate: this.gate, gates: GATES, thermal: this.thermal, lessons: this.lessons, timeLeft: Math.max(0, Math.ceil(this.left)), x: AX, z: AZ };
  }

  private buildAirfield() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number) => { geo.translate(x, y, z); parts.push(geo); };
    add(coloured(new THREE.BoxGeometry(7, 3.2, 4.4), 0x8a5a3a), AX - 6, 1.6, AZ - 4);
    add(coloured(new THREE.BoxGeometry(7.8, 0.18, 5), 0x4e3018), AX - 6, 3.3, AZ - 4);
    add(coloured(new THREE.BoxGeometry(4.6, 1, 0.12), 0xffd23f), AX - 6, 2.2, AZ - 1.72);
    add(coloured(new THREE.CylinderGeometry(0.09, 0.09, 5.4, 6), 0x39434e), AX + 3.5, 2.7, AZ - 3);
    add(coloured(new THREE.BoxGeometry(3, 0.6, 0.12), 0x59d8ff), AX + 3.5, 5.5, AZ - 3);
    add(coloured(new THREE.CylinderGeometry(0.07, 0.09, 3.6, 6), 0x6a7078), AX + 8, 1.8, AZ + 2);
    const sock = new THREE.ConeGeometry(0.32, 1.1, 8); sock.rotateZ(-Math.PI / 2); sock.translate(AX + 8.65, 3.55, AZ + 2); parts.push(coloured(sock, 0xd8641e));
    add(coloured(new THREE.BoxGeometry(2.4, 0.5, 0.12), 0x2a6fa8), AX + 5, 0.25, AZ + 8);
    for (const dx of [-7.5, 7.5]) add(coloured(new THREE.CylinderGeometry(0.07, 0.07, 1.4, 6), 0x4a3a26), AX + dx, 0.7, AZ + 8);
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.75 }));
    mesh.name = 'tutor-airfield'; mesh.castShadow = false;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private planesApi(): { debugPlace?: (kind: string, x: number, y: number, z: number, heading?: number, speed?: number) => unknown } | undefined {
    return ((this.game as any).planes ?? this.game.feature('Planes')) as any;
  }

  private startLesson() {
    const g = this.game, p = g.player;
    if (this.active || this.disposed || g.dead || p.vehicle || (g as any).flying) return;
    if (Math.hypot(p.position.x - AX, p.position.z - AZ) > 9) { g.hud.toast('FLYING TUTOR', 'Go to the airfield hut first'); return; }
    if (p.cash < PAY.petty) { g.hud.toast('LESSON RENTAL', `${PAY.petty} dollars needed`); return; }
    this.usingFallbackVehicle = false;
    let launched = false;
    try {
      const api = this.planesApi();
      if (api && typeof api.debugPlace === 'function') launched = api.debugPlace('kestrel', AX, 55, AZ, Math.PI / 2, 40) != null;
    } catch { launched = false; }
    if (!launched) {
      const kind = Object.keys(VEHICLE_SPECS).find((k) => /plane|air|craft|jet|heli/i.test(k));
      if (kind) {
        try {
          const v = g.spawnVehicle(kind, new THREE.Vector3(AX + 10, 1, AZ + 6), Math.PI / 2, 0xffd23f);
          if (v) { this.usingFallbackVehicle = true; launched = true; }
        } catch { launched = false; }
      }
    }
    if (!launched) { g.hud.toast('LESSON RENTAL', 'No plane free right now - try again shortly'); return; }
    g.bus.emit('cash', { amount: -PAY.petty, reason: 'flying lesson rental' });
    this.active = true; this.gate = 0; this.left = LESSON_S; this.thermal = false; this.thermalRolled = false; this.grace = 3;
    g.bus.emit('mission', { kind: 'start', id: 'flying-skill-tutor', text: 'Fly 4 air gates - hold to slot through each' });
    g.hud.toast('LESSON OUT', `4 gates, each ${PAY.petty} dollars, finish pays ${PAY.score} dollars - trim thermals or lose a gate`);
    try { (g as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private craftPos(): THREE.Vector3 | null {
    const craft = (this.game as any).flying ?? (this.game as any).planes?.flying ?? this.game.player.vehicle;
    return craft?.position ?? null;
  }

  private awardFlying(points: number) {
    const skills = (this.game as any).skills;
    try {
      if (skills && typeof skills.award === 'function') { skills.award('flying', points); this.game.hud.toast('FLYING SKILL UP', `Flying skill +${points} - ${IS_TOUCH ? 'open the SKILLS phone app to see all five' : keyHint('K', true) + ' to see all five'}`); return; }
      if (skills && typeof skills.flying === 'number') {
        const before = skills.flying;
        skills.flying = Math.min(100, before + points);
        this.game.hud.toast('FLYING SKILL UP', `Flying ${before} to ${skills.flying}`);
        return;
      }
    } catch { /* fall through to toast only */ }
    this.game.hud.toast('FLYING SKILL', `+${points} flying skill - finish the lesson to bank it`);
  }

  private slotGate() {
    const g = this.game;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'air gate slotted' });
    const last = this.gate === GATES - 1;
    g.hud.toast(last ? 'TOUCH-DOWN GATE!' : `GATE ${this.gate + 1}/${GATES} SLOTTED`, `+${PAY.petty} dollars${this.thermal ? ' - thermal trimmed' : ''}`);
    try { (g as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.thermal = false; this.thermalRolled = false;
    this.gate++;
    if (this.gate >= GATES) { this.endLesson('All 4 gates slotted - touch down and bank it', PAY.score); return; }
    this.rollThermal();
  }

  private trimThermal() {
    if (!this.thermal) return;
    this.thermal = false;
    this.game.hud.toast('THERMAL TRIMMED', 'Plane steady - gate still yours');
    this.slotGate();
  }

  private loseGate() {
    this.thermal = false;
    this.game.hud.toast('THERMAL TOOK THE GATE', `Gate ${this.gate + 1} missed - fly the next one`);
    this.gate++;
    if (this.gate >= GATES) { this.endLesson('The last gate was lost to a thermal', 0); return; }
    this.rollThermal();
  }

  private rollThermal() {
    this.thermalRolled = true;
    if (this.gate === 1 || Math.random() < 0.35) {
      this.thermal = true; this.thermalLeft = THERMAL_S;
      const craft = (this.game as any).flying;
      try {
        const lv = craft?.body?.linvel?.();
        if (lv && typeof craft.body.setLinvel === 'function') craft.body.setLinvel({ x: lv.x, y: Math.min(lv.y + 2.5, 6), z: lv.z }, true);
      } catch { /* thermal stays a hazard warning only */ }
      this.game.hud.toast('THERMAL!', `Lift surge - hold to work 1 s to trim, or lose gate ${this.gate + 1} in ${THERMAL_S} s`);
    }
  }

  private endLesson(why: string, pay: number) {
    if (!this.active) return;
    this.active = false; this.thermal = false;
    for (const h of this.hoops) h.setVisible(false);
    this.orb.setVisible(false);
    if (pay > 0) {
      this.lessons++;
      this.game.bus.emit('cash', { amount: pay, reason: 'flying lesson complete' });
      this.awardFlying(5);
    }
    this.game.bus.emit('mission', { kind: pay > 0 ? 'pass' : 'fail', id: 'flying-skill-tutor', text: `${why} - gate ${Math.min(this.gate, GATES)}/${GATES}` });
    this.game.hud.toast(pay > 0 ? 'LESSON BANKED!' : 'LESSON OVER', why + (pay > 0 ? ` +${pay} dollars` : ''));
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const g = this.game, p = g.player, cam = g.gfx.camera.position;
    const camNear = Math.hypot(cam.x - AX, cam.z - AZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!this.active) {
      if (!camNear) { this.setHud(''); return; }
      this.blip.x = AX; this.blip.z = AZ; this.blip.color = '#ffd23f'; this.blip.size = 8;
      g.frameBlips.push(this.blip);
      if (!g.dead && !p.vehicle && !(g as any).flying && Math.hypot(p.position.x - AX, p.position.z - AZ) < 6) {
        (g as any).interact?.offer({
          id: 'flying-tutor-rent', x: AX, y: 1.2, z: AZ, r: 6, priority: 4,
          label: `Rent a lesson plane - ${PAY.petty} dollars, 4 gates, finish pays ${PAY.score} dollars`,
          act: () => this.startLesson(),
        });
      }
      this.setHud(`FLYING TUTOR - rent a plane for ${PAY.petty} dollars - 4 air gates, finish pays ${PAY.score} dollars`);
      return;
    }
    this.left -= dt;
    if (this.left <= 0) { this.endLesson(`Out of time on gate ${this.gate + 1} of ${GATES}`, 0); return; }
    if (this.grace > 0) this.grace -= dt;
    else if (!this.craftPos() && !this.usingFallbackVehicle) { this.endLesson('You left the plane', 0); return; }
    const pos = this.craftPos() ?? p.position;
    const gate = GATE_POS[this.gate];
    if (!gate) { this.endLesson('All gates done', PAY.score); return; }
    const d3 = Math.hypot(pos.x - gate.x, pos.y - gate.y, pos.z - gate.z);
    const dh = Math.hypot(pos.x - gate.x, pos.z - gate.z);
    this.blip.x = gate.x; this.blip.z = gate.z; this.blip.color = this.thermal ? '#ff5a3a' : '#ffd23f'; this.blip.size = 10;
    g.frameBlips.push(this.blip);
    for (let i = 0; i < this.hoops.length; i++) {
      this.hoops[i].set(GATE_POS[i].x, GATE_POS[i].y, GATE_POS[i].z, 11 + (i === this.gate ? Math.sin(g.time * 4) * 0.6 : 0));
      this.hoops[i].setColor(i === this.gate ? (this.thermal ? 0xff5a3a : 0xffd23f) : 0x5a6a7a);
      this.hoops[i].setVisible(i === this.gate);
    }
    this.orb.set(gate.x, gate.y + 14 + Math.sin(g.time * 5) * 1.5, gate.z, this.thermal ? 3 : 1.6);
    this.orb.setColor(this.thermal ? 0xff5a3a : 0xffd23f);
    this.orb.setVisible(dh < NEAR_R);
    if (!this.thermalRolled && dh < 30 && Math.abs(pos.y - gate.y) < 22) this.rollThermal();
    if (this.thermal) {
      this.thermalLeft -= dt;
      if (d3 < GATE_R) {
        (g as any).interact?.offer({
          id: 'flying-tutor-trim', x: gate.x, y: gate.y, z: gate.z, r: GATE_R, priority: 8, hold: 1, vehicleOk: true,
          label: `Thermal! Trim the plane - hold to work - ${Math.ceil(this.thermalLeft)}s or lose gate ${this.gate + 1}`,
          act: () => this.trimThermal(),
        });
      }
      if (this.thermalLeft <= 0) { this.loseGate(); if (!this.active) return; }
    } else if (d3 < GATE_R) {
      (g as any).interact?.offer({
        id: 'flying-tutor-gate', x: gate.x, y: gate.y, z: gate.z, r: GATE_R, priority: 6, hold: 1, vehicleOk: true,
        label: `Slot gate ${this.gate + 1}/${GATES} - hold to work - +${PAY.petty} dollars`,
        act: () => this.slotGate(),
      });
    }
    this.setHud(this.thermal
      ? `THERMAL ON GATE ${this.gate + 1}/${GATES} - TRIM IT - ${Math.ceil(this.thermalLeft)}s - ${Math.ceil(this.left)}s left`
      : `GATE ${this.gate + 1}/${GATES} - ${Math.round(dh)}m - ALT ${Math.max(0, Math.round(pos.y - gate.y)) >= 0 ? 'in band' : 'low'} - ${Math.ceil(this.left)}s left`);
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.thermal = false;
    for (const h of this.hoops) { try { h.remove(); } catch { /* already gone */ } }
    try { this.orb.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).flyingSkillTutor;
  }
}
