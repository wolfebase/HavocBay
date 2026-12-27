/**
 * S822 - Flying Airwork Ladder: banners, drops and dead air.
 * At the island airfield (fallback 369, -178), hours 08:00-18:00, an
 * interact.offer starts a 4-minute ladder: 5 blipped air tasks in order
 * (banner / drop / dead-air runs). Fly near the current task and hold to
 * work 1 s to fly it: each pays PAY.petty, finishing pays PAY.score and
 * raises flying skill. A gust (35% per task) throws the aircraft - hold
 * to work 1 s to correct it or lose that task. A clean pass (20% per
 * task) pays double. Extends FlyingSkillTutorPro / IslandAirfield only
 * through game.feature(...)? .debug() / presence probes and game.skills
 * through (skills as any).award('flying', n) with a field fallback.
 * One craft, one blip, one hoop + one orb; idle outside hours or when
 * no ladder is live.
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

const AX = 369, AZ = -178; // alley ground, 14 m south of street z=-164
const TASKS = 5, LADDER_S = 240, WORK_R = 18, NEAR_R = 45, GUST_S = 8;
const OPEN_H = 8, CLOSE_H = 18, NEAR = 340;

interface AirTask { name: string; kind: 'banner' | 'drop' | 'dead air'; x: number; y: number; z: number; hint: string; }
const TASK_POS: AirTask[] = [
  { name: 'Banner run', kind: 'banner', x: 429, y: 50, z: -41, hint: 'Stream the banner steady over the field' },
  { name: 'Supply drop', kind: 'drop', x: 390, y: 38, z: 0, hint: 'Slip low and drop the crate on the mark' },
  { name: 'Dead air', kind: 'dead air', x: 309, y: 55, z: -41, hint: 'No wind, no power - hold the line level' },
  { name: 'Banner run', kind: 'banner', x: 329, y: 48, z: -102, hint: 'Second banner - keep it taut and level' },
  { name: 'Final drop', kind: 'drop', x: 369, y: 42, z: -122, hint: 'Last crate - steady hands pay double' },
];

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class FlyingAirworkLadder implements System {
  static anchor = { x: AX, z: AZ, r: 90 };
  private group = new THREE.Group();
  private hoop!: InstHandle;
  private orb!: InstHandle;
  private blip: Blip = { x: AX, z: AZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private task = 0;
  private left = 0;
  private gust = false;
  private gustLeft = 0;
  private rolled = false;
  private clean = false;
  private grace = 0;
  private ladders = 0;
  private usingFallbackVehicle = false;
  private craft: THREE.Mesh | null = null;
  private banner: THREE.Mesh | null = null;

  constructor(private game: Game) {
    (game as any).flyingAirworkLadder = this;
    this.group.name = 'flying-airwork-ladder';
    this.buildPad();
    this.game.gfx.scene.add(this.group);
    this.hoop = inst.add('hoop', { x: TASK_POS[0].x, y: TASK_POS[0].y, z: TASK_POS[0].z, scale: 12, color: 0xffd23f, owner: this.group, visible: false });
    this.orb = inst.add('orb', { x: AX, y: 62, z: AZ, scale: 2.5, color: 0xffd23f, owner: this.group, visible: false });
    props.add(this.group, 'sign', { x: AX, z: AZ, text: 'AIRWORK LADDER', color: 0x8a5a28 });
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endLadder('You went down on the airwork run', 0); });
  }

  busy(): boolean { return this.active; }

  debug() {
    const h = this.game.gfx?.timeOfDay ?? -1;
    return {
      active: this.active, visible: this.group.visible, task: this.task, tasks: TASKS,
      gust: this.gust, clean: this.clean, ladders: this.ladders,
      timeLeft: Math.max(0, Math.ceil(this.left)), hour: h,
      open: h >= OPEN_H && h < CLOSE_H, x: AX, z: AZ,
      proActive: this.proActive(), airfieldSeen: this.airfieldSeen(),
    };
  }

  private buildPad() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number) => { geo.translate(x, y, z); parts.push(geo); };
    // Airwork hut, banner rack and a crate stack - one merged, vertex-coloured mesh.
    add(coloured(new THREE.BoxGeometry(6, 3, 4.2), 0x7a5a2e), AX - 6, 1.5, AZ - 4);
    add(coloured(new THREE.BoxGeometry(6.8, 0.18, 4.8), 0x3d2c14), AX - 6, 3.1, AZ - 4);
    add(coloured(new THREE.BoxGeometry(4.4, 1, 0.12), 0xffd23f), AX - 6, 2.2, AZ - 1.8);
    add(coloured(new THREE.BoxGeometry(1.2, 2.2, 1.2), 0xb07a3a), AX + 4, 1.1, AZ - 2);
    add(coloured(new THREE.BoxGeometry(1.05, 1.05, 1.05), 0xd8a44a), AX + 4, 2.72, AZ - 2);
    add(coloured(new THREE.BoxGeometry(1.05, 1.05, 1.05), 0x8a5a28), AX + 5.3, 0.53, AZ - 2);
    add(coloured(new THREE.CylinderGeometry(0.09, 0.09, 5.4, 6), 0x39434e), AX + 7, 2.7, AZ - 3);
    add(coloured(new THREE.BoxGeometry(3, 0.6, 0.12), 0xffd23f), AX + 7, 5.5, AZ - 3);
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.75 }));
      mesh.name = 'airwork-pad'; mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Small craft marker with a banner sheet trailing behind it (banner tasks).
    const cparts: THREE.BufferGeometry[] = [];
    const cadd = (geo: THREE.BufferGeometry, x: number, y: number, z: number) => { geo.translate(x, y, z); cparts.push(geo); };
    cadd(coloured(new THREE.BoxGeometry(3.2, 0.18, 0.9), 0xffd23f), 0, 0, 0);
    cadd(coloured(new THREE.BoxGeometry(0.9, 0.12, 1.5), 0xd8dde2), -1.4, 0, 0);
    cadd(coloured(new THREE.BoxGeometry(1.6, 0.6, 0.14), 0xff6a10), -1.4, 0.5, 0);
    const cgeo = mergeGeometries(cparts.map((p) => p.toNonIndexed()), false);
    cparts.forEach((g) => g.dispose());
    if (cgeo) {
      this.craft = new THREE.Mesh(cgeo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.3 }));
      this.craft.name = 'airwork-craft-marker'; this.craft.castShadow = false; this.craft.visible = false;
      this.group.add(this.craft);
    }
    const bparts: THREE.BufferGeometry[] = [];
    const badd = (geo: THREE.BufferGeometry, x: number, y: number, z: number) => { geo.translate(x, y, z); bparts.push(geo); };
    badd(coloured(new THREE.BoxGeometry(0.05, 0.05, 6), 0xd8dde2), 0, -0.4, 3);
    badd(coloured(new THREE.BoxGeometry(4.6, 1.1, 0.06), 0xff6a10), 0, -0.4, 6.4);
    badd(coloured(new THREE.BoxGeometry(4.6, 0.18, 0.07), 0xffffff), 0, -0.15, 6.4);
    const bgeo = mergeGeometries(bparts.map((p) => p.toNonIndexed()), false);
    bparts.forEach((g) => g.dispose());
    if (bgeo) {
      this.banner = new THREE.Mesh(bgeo, mats.std({ vertexColors: true, roughness: 0.6, side: THREE.DoubleSide }));
      this.banner.name = 'airwork-banner'; this.banner.castShadow = false; this.banner.visible = false;
      this.group.add(this.banner);
    }
  }

  private planesApi(): { debugPlace?: (kind: string, x: number, y: number, z: number, heading?: number, speed?: number) => unknown } | undefined {
    return ((this.game as any).planes ?? this.game.feature('Planes')) as any;
  }

  private proActive(): boolean {
    try { return (this.game.feature('FlyingSkillTutorPro') as any)?.debug?.().active === true; } catch { return false; }
  }

  private airfieldSeen(): boolean {
    try {
      if (this.game.feature('IslandAirfield')) return true;
      if ((this.game as any).islandAirfield) return true;
      const planes: any = (this.game as any).planes ?? this.game.feature('Planes');
      return !!planes && typeof planes.debugPlace === 'function';
    } catch { return false; }
  }

  private hoursOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private startLadder() {
    const g = this.game, p = g.player;
    if (this.active || this.disposed || g.dead || p.vehicle || (g as any).flying) return;
    if (!this.hoursOpen()) { g.hud.toast('AIRWORK CLOSED', `Airwork runs ${OPEN_H}:00 to ${CLOSE_H}:00 - come back in daylight`); return; }
    if (Math.hypot(p.position.x - AX, p.position.z - AZ) > 9) { g.hud.toast('AIRWORK', 'Go to the island airfield hut first'); return; }
    if (this.proActive()) { g.hud.toast('AIRWORK', 'Finish the pro circuit first'); return; }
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
    if (!launched) { g.hud.toast('AIRWORK', 'No craft free right now - try again shortly'); return; }
    this.active = true; this.task = 0; this.left = LADDER_S; this.gust = false; this.rolled = false; this.grace = 3;
    this.rollClean();
    g.bus.emit('mission', { kind: 'start', id: 'flying-airwork-ladder', text: '5 airwork tasks - banners, drops, dead air' });
    g.hud.toast('AIRWORK LADDER OUT', `5 tasks, each ${PAY.petty} dollars, finish pays ${PAY.score} dollars - clean passes pay double`);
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
    this.game.hud.toast('FLYING SKILL', `+${points} flying skill - finish the ladder to bank it`);
  }

  private rollClean() { this.clean = Math.random() < 0.2; }

  private flyTask() {
    const t = TASK_POS[this.task];
    const pay = this.clean ? PAY.petty * 2 : PAY.petty;
    const wasClean = this.clean;
    this.game.bus.emit('cash', { amount: pay, reason: wasClean ? `clean ${t.kind} pass` : `${t.kind} airwork task` });
    this.game.hud.toast(wasClean ? 'CLEAN PASS!' : `TASK ${this.task + 1}/${TASKS} - ${t.name.toUpperCase()}`, `+${pay} dollars${wasClean ? ' - double for a clean pass' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.gust = false; this.rolled = false; this.task++;
    if (this.task >= TASKS) { this.endLadder(`All 5 airwork tasks done in ${Math.round(LADDER_S - this.left)}s`, PAY.score); return; }
    this.rollClean();
  }

  private correctGust() {
    this.gust = false;
    this.game.hud.toast('GUST CORRECTED', 'Craft steady - work the task');
  }

  private loseTask() {
    const t = TASK_POS[this.task];
    this.gust = false;
    this.game.hud.toast('GUST TOOK THE TASK', `${t?.name ?? 'Task'} lost - fly the next one`);
    this.task++;
    if (this.task >= TASKS) { this.endLadder('The last task was lost to a gust', 0); return; }
    this.rollClean();
  }

  private rollGust() {
    this.rolled = true;
    if (Math.random() < 0.35) {
      this.gust = true; this.gustLeft = GUST_S;
      const craft = (this.game as any).flying;
      try {
        const lv = craft?.body?.linvel?.();
        if (lv && typeof craft.body.setLinvel === 'function') craft.body.setLinvel({ x: lv.x + 3, y: Math.min(lv.y + 2, 6), z: lv.z - 3 }, true);
      } catch { /* gust stays a hazard warning only */ }
      this.game.hud.toast('GUST!', `Wind shove - hold to work 1 s to correct, or lose task ${this.task + 1} in ${GUST_S} s`);
    }
  }

  private endLadder(why: string, pay: number) {
    if (!this.active) return;
    this.active = false; this.gust = false;
    this.hoop.setVisible(false); this.orb.setVisible(false);
    if (this.craft) this.craft.visible = false;
    if (this.banner) this.banner.visible = false;
    if (pay > 0) {
      this.ladders++;
      this.game.bus.emit('cash', { amount: pay, reason: 'airwork ladder complete' });
      this.awardFlying(10);
    }
    this.game.bus.emit('mission', { kind: pay > 0 ? 'pass' : 'fail', id: 'flying-airwork-ladder', text: `${why} - task ${Math.min(this.task, TASKS)}/${TASKS}` });
    this.game.hud.toast(pay > 0 ? 'AIRWORK BANKED!' : 'AIRWORK OVER', why + (pay > 0 ? ` +${pay} dollars` : ''));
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
      this.hoop.setVisible(false); this.orb.setVisible(false);
      if (this.banner) this.banner.visible = false;
      if (!camNear) { this.setHud(''); return; }
      const open = this.hoursOpen();
      this.blip.x = AX; this.blip.z = AZ; this.blip.color = open ? '#ffd23f' : '#8a939b'; this.blip.size = 8;
      g.frameBlips.push(this.blip);
      if (open && !g.dead && !p.vehicle && !(g as any).flying && Math.hypot(p.position.x - AX, p.position.z - AZ) < 6) {
        (g as any).interact?.offer({
          id: 'flying-airwork-start', x: AX, y: 1.2, z: AZ, r: 6, priority: 4,
          label: `Start airwork ladder - 5 tasks, finish pays ${PAY.score} dollars`,
          act: () => this.startLadder(),
        });
      }
      this.setHud(open
        ? `AIRWORK LADDER - 5 tasks, each ${PAY.petty} dollars, clean passes pay double, finish pays ${PAY.score} dollars`
        : `AIRWORK CLOSED - runs ${OPEN_H}:00 to ${CLOSE_H}:00`);
      return;
    }
    this.left -= dt;
    if (this.left <= 0) { this.endLadder(`Out of time on task ${this.task + 1} of ${TASKS}`, 0); return; }
    if (this.grace > 0) this.grace -= dt;
    else if (!this.craftPos() && !this.usingFallbackVehicle) { this.endLadder('You left the craft', 0); return; }
    const pos = this.craftPos() ?? p.position;
    const t = TASK_POS[this.task];
    if (!t) { this.endLadder('All tasks done', PAY.score); return; }
    const d3 = Math.hypot(pos.x - t.x, pos.y - t.y, pos.z - t.z);
    const dh = Math.hypot(pos.x - t.x, pos.z - t.z);
    this.blip.x = t.x; this.blip.z = t.z; this.blip.color = this.gust ? '#ff5a3a' : '#ffd23f'; this.blip.size = 10;
    g.frameBlips.push(this.blip);
    this.hoop.set(t.x, t.y, t.z, 12 + (this.gust ? Math.sin(g.time * 6) * 0.8 : Math.sin(g.time * 4) * 0.5));
    this.hoop.setColor(this.gust ? 0xff5a3a : 0xffd23f);
    this.hoop.setVisible(true);
    this.orb.set(t.x, t.y + 14 + Math.sin(g.time * 5) * 1.5, t.z, this.gust ? 3 : 1.6);
    this.orb.setColor(this.gust ? 0xff5a3a : 0xffd23f);
    this.orb.setVisible(dh < NEAR_R);
    if (this.craft) {
      this.craft.visible = camNear;
      this.craft.position.set(pos.x, pos.y, pos.z);
      this.craft.rotation.y = Math.atan2(pos.x - t.x, pos.z - t.z);
    }
    if (this.banner) {
      this.banner.visible = camNear && t.kind === 'banner';
      this.banner.position.set(pos.x, pos.y - 0.4, pos.z);
      this.banner.rotation.y = this.craft ? this.craft.rotation.y : 0;
    }
    if (!this.rolled && dh < 30 && Math.abs(pos.y - t.y) < 22) this.rollGust();
    if (this.gust) {
      this.gustLeft -= dt;
      if (d3 < WORK_R) {
        (g as any).interact?.offer({
          id: 'flying-airwork-gust', x: t.x, y: t.y, z: t.z, r: WORK_R, priority: 8, hold: 1, vehicleOk: true,
          label: `Gust! Correct the craft - hold to work - ${Math.ceil(this.gustLeft)}s or lose task ${this.task + 1}`,
          act: () => this.correctGust(),
        });
      }
      if (this.gustLeft <= 0) { this.loseTask(); if (!this.active) return; }
    } else if (d3 < WORK_R) {
      (g as any).interact?.offer({
        id: 'flying-airwork-task', x: t.x, y: t.y, z: t.z, r: WORK_R, priority: 6, hold: 1, vehicleOk: true,
        label: `${t.name} ${this.task + 1}/${TASKS} - ${t.hint} - hold to work - +${this.clean ? PAY.petty * 2 : PAY.petty} dollars${this.clean ? ' (clean pass)' : ''}`,
        act: () => this.flyTask(),
      });
    }
    this.setHud(this.gust
      ? `GUST ON ${t.name.toUpperCase()} - CORRECT IT - ${Math.ceil(this.gustLeft)}s - ${Math.ceil(this.left)}s left`
      : `${t.name.toUpperCase()} ${this.task + 1}/${TASKS} - ${Math.round(dh)}m - ${Math.ceil(this.left)}s left${this.clean ? ' - CLEAN PASS AVAILABLE' : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.gust = false;
    try { this.hoop.remove(); } catch { /* already gone */ }
    try { this.orb.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).flyingAirworkLadder;
  }
}
