/**
 * S885 - Rival Crew Payday: steal their stash, keep their name out of it.
 * At the rival safehouse (-19, 61, 19:00-23:00) an interact.offer opens a
 * dialogue (ace, then brisk) accepting a rival stash run: 3 blipped stashes
 * in order, hold to work 1.5 s at each. Rival guards (at most 6 peds) converge
 * on the current stash and shove you off - hold to work 1 s to shoulder one
 * off. All 3 stashes in 4 minutes pays PAY.gig; a guard calling it in raises
 * heat 0.5 star via game.wanted.addHeat(50). GangTerritories is consulted
 * only through game.feature()?. - it exposes no safehouse API, so the
 * (-19, 61) fallback is the safehouse. Perf: one blip, one ring, one beam,
 * at most 6 peds, early-out far / outside hours when idle.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const HX = -19, HZ = 61;
const NEAR = 300, CAM_NEAR = 130;
const RUN_S = 240, WORK_S = 1.5, SHOULDER_S = 1;
const GUARDS_PER_STASH = 4, MAX_GUARDS = 6, PRESS_R = 2.6, CHASE_R = 14;
const STASHES: ReadonlyArray<readonly [number, number]> = [[150, 104], [188, 66], [138, 58]];
const KEY = 'havocbay-rival-crew-payday';

interface Guard { model: CharacterModel; x: number; z: number; pressing: boolean; phase: number; }

export class RivalCrewPayday implements System {
  static anchor = { x: HX, z: HZ, r: 90 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private beam!: InstHandle;
  private homeRing!: InstHandle;
  private stashBoxes: InstHandle[] = [];
  private blip: Blip = { x: HX, z: HZ, color: '#ff3344', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private signMat = mats.unique({ color: 0x140810, emissive: 0xff3344, emissiveIntensity: 0.9, roughness: 0.4 });
  private disposed = false;
  private active = false;
  private talking = false;
  private idx = 0;
  private timeLeft = 0;
  private guards: Guard[] = [];
  private calledIn = false;
  private runs = 0;
  private wins = 0;

  constructor(private game: Game) {
    (game as any).rivalCrewPayday = this;
    this.group.name = 'rival-crew-payday';
    game.gfx.scene.add(this.group);
    this.load();
    this.build();
    this.homeRing = inst.add('ring', { x: HX, y: 0.06, z: HZ, scale: 2.6, color: 0xff3344, owner: this.group, visible: false });
    this.ring = inst.add('ring', { x: HX, y: 0.06, z: HZ, scale: 2.2, color: 0xffd23f, owner: this.group, visible: false });
    this.beam = inst.add('beam', { x: HX, y: 0, z: HZ, sx: 1.1, sy: 26, sz: 1.1, color: 0xffd23f, owner: this.group, visible: false });
    for (const [x, z] of STASHES) this.stashBoxes.push(inst.add('box', { x, y: 0.55, z, sx: 1.1, sy: 1.1, sz: 1.1, color: 0xb07a2e, owner: this.group }));
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd9d9;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down mid-run'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'rival-payday', name: 'RIVAL PAYDAY', glyph: 'R', bg: '#8a1f2e',
        rows: () => [
          { t: 'Rival Crew Payday', s: this.active ? `Stash ${this.idx + 1}/${STASHES.length} - ${Math.ceil(this.timeLeft)}s left` : '19:00-23:00, 3 stashes, finish pays gig', c: '#ff8a8a' },
          { t: 'Take the run', s: this.active ? 'Run live' : `Finish pays ${PAY.gig} dollars`, act: () => this.openBriefing() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number) => { g.translate(x, y, z); parts.push(g.toNonIndexed()); };
    add(new THREE.BoxGeometry(9, 3.4, 0.4), HX, 1.7, HZ - 3);            // back wall
    add(new THREE.BoxGeometry(0.4, 3.4, 6), HX - 4.5, 1.7, HZ);           // left wall
    add(new THREE.BoxGeometry(0.4, 3.4, 6), HX + 4.5, 1.7, HZ);           // right wall
    add(new THREE.BoxGeometry(9.6, 0.35, 7), HX, 3.55, HZ - 0.5);          // roof slab
    add(new THREE.BoxGeometry(1.4, 2.6, 0.25), HX - 1.6, 1.3, HZ - 3.1);  // door
    add(new THREE.BoxGeometry(2, 1.1, 0.3), HX + 1.8, 2.2, HZ - 3.1);      // shutter window
    add(new THREE.BoxGeometry(1.2, 0.5, 1.2), HX - 5.6, 0.25, HZ - 2.4);   // crate
    add(new THREE.BoxGeometry(1.2, 0.5, 1.2), HX + 5.6, 0.25, HZ + 1.6);   // crate
    add(new THREE.BoxGeometry(0.18, 3.2, 0.18), HX - 4.6, 1.6, HZ - 3.4);  // pole
    add(new THREE.BoxGeometry(0.18, 3.2, 0.18), HX + 4.6, 1.6, HZ - 3.4);  // pole
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x4a2a3a, roughness: 0.85 }));
      mesh.name = 'rival-safehouse'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sign = new THREE.Mesh(new THREE.BoxGeometry(6.4, 0.9, 0.15), this.signMat);
    sign.position.set(HX, 4.1, HZ - 3.7); sign.castShadow = false;
    this.group.add(sign);
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 19 && h < 23; }
  private current(): readonly [number, number] | null { return this.active ? STASHES[this.idx] ?? null : null; }
  private rivalFlavour(): string {
    try {
      const gt = this.game.feature<{ ownedCount?: () => number }>('GangTerritories');
      const n = gt?.ownedCount?.();
      return typeof n === 'number' ? `Your crew holds ${n} turf${n === 1 ? '' : 's'}.` : 'The rival crew still holds their turf.';
    } catch { return ''; }
  }

  private async openBriefing() {
    if (this.disposed || this.active || this.talking || this.game.dead || this.game.player.vehicle) return;
    if (Math.hypot(this.game.player.position.x - HX, this.game.player.position.z - HZ) > 7) { this.game.hud.toast('RIVAL PAYDAY', 'Go to the rival safehouse first'); return; }
    if (!this.openHours()) { this.game.hud.toast('RIVAL PAYDAY CLOSED', 'Open 19:00-23:00'); return; }
    const dlg = (this.game as any).dialogue as { play(lines: unknown[]): Promise<string | null> } | undefined;
    if (!dlg) { this.startRun(); return; }
    this.talking = true;
    try {
      const pick = await dlg.play([
        { who: 'ace', text: `Rival safehouse, night run. ${this.rivalFlavour()} Three stashes, in order, four minutes. Guards will come - shoulder them off, don't let them radio it in.` },
        { who: 'brisk', text: 'Ace briefed it clean. Hold to crack each stash, hold to shoulder a guard. All three and the gig is yours - and keep our names out of it.' },
        { who: 'player', text: 'Three stashes, four minutes, no heat if I am careful. Deal.', choice: [{ label: 'Take the run', value: 'yes' }, { label: 'Not tonight', value: 'no' }] },
      ]);
      if (pick === 'no' || this.disposed) return;
      this.startRun();
    } catch { /* dialogue optional */ } finally { this.talking = false; }
  }

  private startRun() {
    if (this.disposed || this.active) return;
    this.idx = 0; this.timeLeft = RUN_S; this.calledIn = false; this.active = true; this.runs++; this.save();
    this.spawnGuards();
    this.game.bus.emit('mission', { kind: 'start', id: 'rival-crew-payday', text: 'Steal 3 rival stashes in order - hold to work, shoulder guards off' });
    this.game.hud.toast('RIVAL PAYDAY!', `3 stashes in ${RUN_S / 60}:00 - finish pays ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnGuards() {
    this.clearGuards();
    const cur = this.current(); if (!cur) return;
    const n = Math.min(GUARDS_PER_STASH, MAX_GUARDS);
    for (let i = 0; i < n; i++) {
      const female = Math.random() < 0.4;
      const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
      try { m.applyLook(randomLook('gang', female, () => 0.1 + Math.random() * 0.8)); } catch { /* default look */ }
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.5;
      const x = cur[0] + Math.cos(a) * 16, z = cur[1] + Math.sin(a) * 16;
      m.object.position.set(x, 0, z);
      m.whenReady.then(() => { if (!this.disposed) { try { m.play('walk', 0); } catch { /* clip optional */ } } }).catch(() => {});
      this.group.add(m.object);
      this.guards.push({ model: m, x, z, pressing: false, phase: Math.random() * 6 });
    }
  }

  private clearGuards() {
    for (const g of this.guards) { try { this.group.remove(g.model.object); } catch { /* gone */ } }
    this.guards.length = 0;
  }

  private stealStash() {
    const cur = this.current(); if (!cur) return;
    const n = this.idx + 1;
    this.game.hud.toast(`STASH ${n}/${STASHES.length} STOLEN`, n === STASHES.length ? 'All three - run!' : 'Next stash blipped');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5, position: new THREE.Vector3(cur[0], 1, cur[1]) }); } catch { /* optional */ }
    this.idx++;
    if (!this.current()) { this.finish(); return; }
    this.calledIn = false;
    this.spawnGuards();
  }

  private shoulderGuard() {
    const g = this.guards.find((v) => v.pressing) ?? this.guards[0];
    if (!g) return;
    this.clearGuard(g);
    this.game.hud.toast('GUARD SHOULDERED OFF!', `${this.guards.length} guard${this.guards.length === 1 ? '' : 's'} still coming`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private clearGuard(g: Guard) {
    const i = this.guards.indexOf(g);
    if (i >= 0) this.guards.splice(i, 1);
    try { this.group.remove(g.model.object); } catch { /* gone */ }
  }

  private finish() {
    if (!this.active) return;
    this.wins++;
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'rival crew payday' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'rival-crew-payday', text: `3 stashes stolen - +${PAY.gig} dollars` });
    this.game.hud.toast('PAYDAY BANKED!', `3 stashes stolen - +${PAY.gig} dollars, their name stays clean`);
    this.save();
    this.active = false; this.idx = 0; this.clearGuards();
    this.ring.setVisible(false); this.beam.setVisible(false); this.setHud('');
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.idx = 0; this.clearGuards();
    this.ring.setVisible(false); this.beam.setVisible(false); this.setHud('');
    if (!ok) { this.game.bus.emit('mission', { kind: 'fail', id: 'rival-crew-payday', text: why }); this.game.hud.toast('RUN OVER', why); }
  }

  private updateGuards(dt: number, px: number, pz: number, cur: readonly [number, number], camNear: boolean) {
    const distToStash = Math.hypot(px - cur[0], pz - cur[1]);
    for (const g of this.guards) {
      const tx = distToStash < CHASE_R ? px : cur[0];
      const tz = distToStash < CHASE_R ? pz : cur[1];
      const dx = tx - g.x, dz = tz - g.z;
      const d = Math.hypot(dx, dz);
      g.pressing = d < PRESS_R && distToStash < 6;
      if (g.pressing && !this.calledIn) {
        this.calledIn = true;
        try { this.game.wanted?.addHeat?.(50); } catch { /* wanted optional */ }
        this.game.hud.toast('GUARD RADIOED IT IN!', '+0.5 star heat - shoulder them off!');
      }
      if (d > 0.4) {
        const speed = g.pressing ? 0 : distToStash < CHASE_R ? 4.2 : 3.2;
        g.x += (dx / d) * speed * dt; g.z += (dz / d) * speed * dt;
        g.model.object.position.set(g.x, 0, g.z);
        g.model.object.rotation.y = Math.atan2(dx, dz);
      } else if (camNear) {
        g.model.object.position.x = g.x; g.model.object.position.z = g.z;
      }
      if (camNear) {
        try { g.model.play(g.pressing || d <= 0.4 ? 'idle' : 'walk', 0.1); g.model.update(dt); } catch { /* not ready */ }
      }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - HX, cam.z - HZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) return;
    this.signMat.emissiveIntensity = 0.7 + Math.sin(this.game.time * 3) * 0.3;
    const p = this.game.player.position;
    if (!this.active) {
      if (!this.openHours() && !camNear) return;
      this.homeRing.set(HX, 0.06, HZ, 2.6 + Math.sin(this.game.time * 3) * 0.25);
      this.homeRing.setVisible(camNear);
      if (camNear) { this.blip.x = HX; this.blip.z = HZ; this.blip.color = this.openHours() ? '#ff3344' : '#888888'; this.blip.size = 8; this.game.frameBlips.push(this.blip); }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - HX) ** 2 + (p.z - HZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'rival-crew-payday-start', x: HX, y: 1, z: HZ, r: 7, priority: 4,
          label: this.openHours() ? `Rival stash run - 3 stashes, finish pays ${PAY.gig} dollars` : 'Rival payday closed - open 19:00-23:00',
          act: () => { void this.openBriefing(); },
        });
      }
      this.setHud(camNear ? `RIVAL CREW PAYDAY - 3 stashes in ${RUN_S / 60}:00, finish ${PAY.gig} dollars - open 19:00-23:00 - wins ${this.wins}` : '');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'Out of time - the rival crew took their stash back'); return; }
    const cur = this.current(); if (!cur) return;
    const pulse = 2.2 + Math.sin(this.game.time * 5) * 0.25;
    this.ring.set(cur[0], 0.06, cur[1], pulse);
    this.ring.setColor(0xffd23f); this.ring.setVisible(true);
    this.beam.set(cur[0], 0, cur[1], 1.1); this.beam.setVisible(true);
    this.blip.x = cur[0]; this.blip.z = cur[1]; this.blip.color = '#ffd23f'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    const nearStash = (p.x - cur[0]) ** 2 + (p.z - cur[1]) ** 2 < 16;
    const pressing = this.guards.some((g) => g.pressing);
    const nearGuard = this.guards.some((g) => (p.x - g.x) ** 2 + (p.z - g.z) ** 2 < 16);
    if (!this.game.dead && !this.game.player.vehicle && nearStash && !pressing) {
      (this.game as any).interact?.offer({
        id: `rival-crew-payday-stash-${this.idx}`, x: cur[0], y: 1.2, z: cur[1], r: 4, priority: 6, hold: WORK_S,
        label: `Crack stash ${this.idx + 1}/${STASHES.length} - hold to work - ${Math.ceil(this.timeLeft)}s left`,
        act: () => this.stealStash(),
      });
    }
    if (!this.game.dead && !this.game.player.vehicle && (pressing || nearGuard)) {
      const g = this.guards.find((v) => v.pressing) ?? this.guards[0];
      if (g) (this.game as any).interact?.offer({
        id: 'rival-crew-payday-shoulder', x: g.x, y: 1.2, z: g.z, r: 4, priority: 7, hold: SHOULDER_S,
        label: pressing ? `SHOULDER GUARD OFF - hold to work - stash ${this.idx + 1}/${STASHES.length}` : `Shoulder guard ${this.idx + 1}/${STASHES.length} - hold to work`,
        act: () => this.shoulderGuard(),
      });
    }
    this.updateGuards(dt, p.x, p.z, cur, camNear);
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(pressing
      ? `STASH ${this.idx + 1}/${STASHES.length} - GUARD ON YOU - SHOULDER THEM OFF - ${mins}:${String(secs).padStart(2, '0')} left`
      : `STASH ${this.idx + 1}/${STASHES.length} - HOLD TO CRACK - ${this.guards.length} guard${this.guards.length === 1 ? '' : 's'} coming - ${Math.round(Math.hypot(p.x - cur[0], p.z - cur[1]))}m away - ${mins}:${String(secs).padStart(2, '0')} left`);
  }

  private load() {
    try { const s = JSON.parse(localStorage.getItem(KEY) ?? '{}'); this.runs = Number(s.runs) || 0; this.wins = Number(s.wins) || 0; } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem(KEY, JSON.stringify({ v: 1, runs: this.runs, wins: this.wins })); } catch { /* private mode */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, talking: this.talking, index: this.idx,
      stolen: this.idx, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      guards: this.guards.length, runs: this.runs, wins: this.wins, open: this.openHours(), x: HX, z: HZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true; this.active = false; this.talking = false;
    this.clearGuards();
    for (const h of this.stashBoxes) { try { h.remove(); } catch { /* gone */ } }
    try { this.ring.remove(); } catch { /* gone */ }
    try { this.beam.remove(); } catch { /* gone */ }
    try { this.homeRing.remove(); } catch { /* gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).rivalCrewPayday;
  }
}
