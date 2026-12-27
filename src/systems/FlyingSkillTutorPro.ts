/**
 * S768 - Flying Skill Tutor Pro: 5-gate circuit with gusts and clean passes.
 * At the island airfield (fallback 380, -152) an interact.offer starts a
 * 3-minute circuit. Fly near each blipped gate in order and hold to work 1 s
 * to thread it: each pays PAY.petty, finishing pays PAY.score and raises
 * flying skill. A gust (40% per gate) shoves the craft - hold to work 1 s
 * to correct it or lose the gate. A clean pass (20% per gate) pays double.
 * Extends FlyingSkillTutor only through its public debug() (its lesson
 * starter is private) and game.skills through (skills as any).award('flying',
 * n), with a direct field bump + toast fallback. One blip, five shared
 * hoops, at most one small craft-marker mesh, idle when no circuit is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';
import { IS_TOUCH } from '../core/Tier';
import { keyHint } from '../ui/KeyHint';

const AX = 380, AZ = -152;
const GATES = 5, CIRCUIT_S = 180, GATE_R = 16, NEAR_R = 45, GUST_S = 8;
const NEAR = 340;

interface Gate { x: number; y: number; z: number; }
const GATE_POS: Gate[] = [
  { x: 380, y: 48, z: -152 },
  { x: 429, y: 52, z: -41 },
  { x: 390, y: 55, z: 0 },
  { x: 309, y: 50, z: -41 },
  { x: 329, y: 45, z: -102 },
];

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class FlyingSkillTutorPro implements System {
  static anchor = { x: AX, z: AZ, r: 90 };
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
  private gust = false;
  private gustLeft = 0;
  private rolled = false;
  private clean = false;
  private grace = 0;
  private circuits = 0;
  private usingFallbackVehicle = false;
  private craft: THREE.Mesh | null = null;

  constructor(private game: Game) {
    (game as any).flyingSkillTutorPro = this;
    this.group.name = 'flying-skill-tutor-pro';
    this.buildPad();
    props.add(this.group, 'sign', { x: AX + 2, z: AZ + 4, text: 'FLYING PRO', color: 0x2e6f7a });
    this.game.gfx.scene.add(this.group);
    for (let i = 0; i < GATES; i++) {
      this.hoops.push(inst.add('hoop', { x: GATE_POS[i].x, y: GATE_POS[i].y, z: GATE_POS[i].z, scale: 11, color: 0xffd23f, owner: this.group, visible: false }));
    }
    this.orb = inst.add('orb', { x: AX, y: 62, z: AZ, scale: 2.5, color: 0xffd23f, owner: this.group, visible: false });
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#b8f4ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endCircuit('You went down on the circuit', 0); });
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, gate: this.gate, gates: GATES, gust: this.gust, clean: this.clean, circuits: this.circuits, timeLeft: Math.max(0, Math.ceil(this.left)), x: AX, z: AZ };
  }

  private buildPad() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number) => { geo.translate(x, y, z); parts.push(geo); };
    add(coloured(new THREE.BoxGeometry(6, 3, 4.2), 0x2e6f7a), AX - 5, 1.5, AZ);
    add(coloured(new THREE.BoxGeometry(6.8, 0.18, 4.8), 0x15333a), AX - 5, 3.1, AZ);
    add(coloured(new THREE.BoxGeometry(4.4, 1, 0.12), 0xffd23f), AX - 5, 2.2, AZ + 2.2);
    add(coloured(new THREE.CylinderGeometry(0.09, 0.09, 5.4, 6), 0x39434e), AX + 3.5, 2.7, AZ + 1);
    add(coloured(new THREE.BoxGeometry(3, 0.6, 0.12), 0xffd23f), AX + 3.5, 5.5, AZ + 1);
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.75 }));
      mesh.name = 'pro-tutor-pad'; mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const cparts: THREE.BufferGeometry[] = [];
    const cadd = (geo: THREE.BufferGeometry, x: number, y: number, z: number) => { geo.translate(x, y, z); cparts.push(geo); };
    cadd(coloured(new THREE.BoxGeometry(3.2, 0.18, 0.9), 0xffd23f), 0, 0, 0);
    cadd(coloured(new THREE.BoxGeometry(0.9, 0.12, 1.5), 0xd8dde2), -1.4, 0, 0);
    cadd(coloured(new THREE.BoxGeometry(1.6, 0.6, 0.14), 0xffd23f), -1.4, 0.5, 0);
    const cgeo = mergeGeometries(cparts.map((p) => p.toNonIndexed()), false);
    cparts.forEach((g) => g.dispose());
    if (cgeo) {
      this.craft = new THREE.Mesh(cgeo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.3 }));
      this.craft.name = 'pro-craft-marker'; this.craft.castShadow = false; this.craft.visible = false;
      this.group.add(this.craft);
    }
  }

  private planesApi(): { debugPlace?: (kind: string, x: number, y: number, z: number, heading?: number, speed?: number) => unknown } | undefined {
    return ((this.game as any).planes ?? this.game.feature('Planes')) as any;
  }

  private tutorActive(): boolean {
    try {
      const t = this.game.feature('FlyingSkillTutor') as { debug?: () => { active?: boolean } } | undefined;
      return t?.debug?.().active === true;
    } catch { return false; }
  }

  private startCircuit() {
    const g = this.game, p = g.player;
    if (this.active || this.disposed || g.dead || p.vehicle || (g as any).flying) return;
    if (Math.hypot(p.position.x - AX, p.position.z - AZ) > 9) { g.hud.toast('FLYING PRO', 'Go to the island airfield hut first'); return; }
    if (this.tutorActive()) { g.hud.toast('FLYING PRO', 'Finish the basic lesson first'); return; }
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
    if (!launched) { g.hud.toast('FLYING PRO', 'No craft free right now - try again shortly'); return; }
    this.active = true; this.gate = 0; this.left = CIRCUIT_S; this.gust = false; this.rolled = false; this.grace = 3;
    this.rollClean();
    g.bus.emit('mission', { kind: 'start', id: 'flying-skill-tutor-pro', text: 'Thread 5 pro gates - correct gusts, clean passes pay double' });
    g.hud.toast('PRO CIRCUIT OUT', `5 gates, each ${PAY.petty} dollars, finish pays ${PAY.score} dollars - clean passes pay double`);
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
    } catch { /* toast only */ }
    this.game.hud.toast('FLYING SKILL', `+${points} flying skill - finish the circuit to bank it`);
  }

  private rollClean() { this.clean = Math.random() < 0.2; }

  private threadGate() {
    const pay = this.clean ? PAY.petty * 2 : PAY.petty;
    const wasClean = this.clean;
    this.game.bus.emit('cash', { amount: pay, reason: wasClean ? 'clean pro gate' : 'pro gate threaded' });
    this.game.hud.toast(wasClean ? 'CLEAN PASS!' : `GATE ${this.gate + 1}/${GATES} THREADED`, `+${pay} dollars${wasClean ? ' - double for a clean pass' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.gust = false; this.rolled = false; this.gate++;
    if (this.gate >= GATES) { this.endCircuit(`All 5 gates threaded in ${Math.round(CIRCUIT_S - this.left)}s`, PAY.score); return; }
    this.rollClean();
  }

  private correctGust() {
    this.gust = false;
    this.game.hud.toast('GUST CORRECTED', 'Craft steady - thread the gate');
  }

  private loseGate() {
    this.gust = false;
    this.game.hud.toast('GUST TOOK THE GATE', `Gate ${this.gate + 1} lost - fly the next one`);
    this.gate++;
    if (this.gate >= GATES) { this.endCircuit('The last gate was lost to a gust', 0); return; }
    this.rollClean();
  }

  private rollGust() {
    this.rolled = true;
    if (Math.random() < 0.4) {
      this.gust = true; this.gustLeft = GUST_S;
      const craft = (this.game as any).flying;
      try {
        const lv = craft?.body?.linvel?.();
        if (lv && typeof craft.body.setLinvel === 'function') craft.body.setLinvel({ x: lv.x + 3, y: Math.min(lv.y + 2, 6), z: lv.z - 3 }, true);
      } catch { /* gust stays a hazard warning only */ }
      this.game.hud.toast('GUST!', `Wind shove - hold to work 1 s to correct, or lose gate ${this.gate + 1} in ${GUST_S} s`);
    }
  }

  private endCircuit(why: string, pay: number) {
    if (!this.active) return;
    this.active = false; this.gust = false;
    for (const h of this.hoops) h.setVisible(false);
    this.orb.setVisible(false);
    if (this.craft) this.craft.visible = false;
    if (pay > 0) {
      this.circuits++;
      this.game.bus.emit('cash', { amount: pay, reason: 'pro flying circuit complete' });
      this.awardFlying(8);
    }
    this.game.bus.emit('mission', { kind: pay > 0 ? 'pass' : 'fail', id: 'flying-skill-tutor-pro', text: `${why} - gate ${Math.min(this.gate, GATES)}/${GATES}` });
    this.game.hud.toast(pay > 0 ? 'CIRCUIT BANKED!' : 'CIRCUIT OVER', why + (pay > 0 ? ` +${pay} dollars` : ''));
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
          id: 'flying-pro-start', x: AX, y: 1.2, z: AZ, r: 6, priority: 4,
          label: `Start pro circuit - 5 gates, finish pays ${PAY.score} dollars`,
          act: () => this.startCircuit(),
        });
      }
      this.setHud(`FLYING PRO - 5 gates, each ${PAY.petty} dollars, clean passes pay double, finish pays ${PAY.score} dollars`);
      return;
    }
    this.left -= dt;
    if (this.left <= 0) { this.endCircuit(`Out of time on gate ${this.gate + 1} of ${GATES}`, 0); return; }
    if (this.grace > 0) this.grace -= dt;
    else if (!this.craftPos() && !this.usingFallbackVehicle) { this.endCircuit('You left the craft', 0); return; }
    const pos = this.craftPos() ?? p.position;
    const gate = GATE_POS[this.gate];
    if (!gate) { this.endCircuit('All gates done', PAY.score); return; }
    const d3 = Math.hypot(pos.x - gate.x, pos.y - gate.y, pos.z - gate.z);
    const dh = Math.hypot(pos.x - gate.x, pos.z - gate.z);
    this.blip.x = gate.x; this.blip.z = gate.z; this.blip.color = this.gust ? '#ff5a3a' : '#ffd23f'; this.blip.size = 10;
    g.frameBlips.push(this.blip);
    for (let i = 0; i < this.hoops.length; i++) {
      this.hoops[i].set(GATE_POS[i].x, GATE_POS[i].y, GATE_POS[i].z, 11 + (i === this.gate ? Math.sin(g.time * 4) * 0.6 : 0));
      this.hoops[i].setColor(i === this.gate ? (this.gust ? 0xff5a3a : 0xffd23f) : 0x5a6a7a);
      this.hoops[i].setVisible(i === this.gate);
    }
    this.orb.set(gate.x, gate.y + 14 + Math.sin(g.time * 5) * 1.5, gate.z, this.gust ? 3 : 1.6);
    this.orb.setColor(this.gust ? 0xff5a3a : 0xffd23f);
    this.orb.setVisible(dh < NEAR_R);
    if (this.craft) {
      this.craft.visible = camNear;
      this.craft.position.set(pos.x, pos.y, pos.z);
      this.craft.rotation.y = Math.atan2(pos.x - gate.x, pos.z - gate.z);
    }
    if (!this.rolled && dh < 30 && Math.abs(pos.y - gate.y) < 22) this.rollGust();
    if (this.gust) {
      this.gustLeft -= dt;
      if (d3 < GATE_R) {
        (g as any).interact?.offer({
          id: 'flying-pro-gust', x: gate.x, y: gate.y, z: gate.z, r: GATE_R, priority: 8, hold: 1, vehicleOk: true,
          label: `Gust! Correct the craft - hold to work - ${Math.ceil(this.gustLeft)}s or lose gate ${this.gate + 1}`,
          act: () => this.correctGust(),
        });
      }
      if (this.gustLeft <= 0) { this.loseGate(); if (!this.active) return; }
    } else if (d3 < GATE_R) {
      (g as any).interact?.offer({
        id: 'flying-pro-gate', x: gate.x, y: gate.y, z: gate.z, r: GATE_R, priority: 6, hold: 1, vehicleOk: true,
        label: `Thread gate ${this.gate + 1}/${GATES} - hold to work - +${this.clean ? PAY.petty * 2 : PAY.petty} dollars${this.clean ? ' (clean pass)' : ''}`,
        act: () => this.threadGate(),
      });
    }
    this.setHud(this.gust
      ? `GUST ON GATE ${this.gate + 1}/${GATES} - CORRECT IT - ${Math.ceil(this.gustLeft)}s - ${Math.ceil(this.left)}s left`
      : `GATE ${this.gate + 1}/${GATES} - ${Math.round(dh)}m - ${Math.ceil(this.left)}s left${this.clean ? ' - CLEAN PASS AVAILABLE' : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.gust = false;
    for (const h of this.hoops) { try { h.remove(); } catch { /* already gone */ } }
    try { this.orb.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).flyingSkillTutorPro;
  }
}
