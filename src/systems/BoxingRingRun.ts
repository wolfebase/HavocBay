/**
 * S1501 Boxing Ring Run - the crowd talks back (G5).
 * One opponent in a fixed ring at (518, 126), 17:00-23:00, on foot. Jab
 * (offer) only while the opponent is OPEN: clean jabs heat the crowd, and a
 * hot crowd (heat >= 60) drains the opponent's stamina faster and pays
 * PAY.job per hot jab. Feints make a jab whiff (flail: -25 heat, -10 s),
 * clinches block it. Tire the opponent to 0 stamina to win the round:
 * PAY.gig if the crowd is still hot at the bell, else PAY.job.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

const CX = 518, CZ = 126;
const NEAR = 260;
const DURATION = 150;
const PENALTY = 10;
const JAB_R = 4.5;
const COOLDOWN = 20;
const HOT = 60;
const JAB_CD = 0.6;
const CROWD_LINES = ['Ooh! Clean one!', 'He is feeling it!', 'That jab! The crowd is on fire!', 'Keep him moving!'];
const BOO_LINES = ['Boo! Missed him!', 'Flailing! That is not boxing!', 'Get in closer, kid!'];
const TAUNT_LINES = ['Feint! He is selling it!', 'Break the clinch!', 'He is tiring - now!'];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, ry = 0) {
  if (ry) g.rotateY(ry); g.translate(x, y, z);
  return tint(flat(g), hex);
}

type Stance = 'open' | 'feint' | 'clinch';
type OppMode = 'idle' | 'fight' | 'leaving';

export class BoxingRingRun implements System {
  static anchor = { x: CX, z: CZ, r: 110 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private beltMat: THREE.MeshStandardMaterial;
  private doorRing: InstHandle | null = null;
  private cornerRing: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private state: 'idle' | 'active' = 'idle';
  private timeLeft = 0;
  private cooldown = 0;
  private pollT = 0;
  private disposed = false;
  private wins = 0;
  private starting = false;
  private opp: CharacterModel | null = null;
  private oppMode: OppMode = 'idle';
  private oppX = CX; private oppZ = CZ; private oppAngle = 0.8;
  private stance: Stance = 'open'; private stanceT = 2.5;
  private leaveT = 0; private lastAnim = '';
  private heat = 0; private stamina = 100;
  private clean = 0; private flails = 0; private jabCd = 0; private hotTicks = 0;
  private belt: THREE.Mesh | null = null;

  constructor(private game: Game) {
    (game as any).boxingRingRun = this;
    this.group.name = 'boxing-ring-run';
    this.dyn.name = 'boxing-ring-run-dyn';
    this.dyn.visible = false;
    this.beltMat = mats.unique({ color: 0xd9a521, metalness: 0.9, roughness: 0.3, emissive: 0x664d00, emissiveIntensity: 0.6 });
    this.buildRing();
    this.buildRest();
    this.buildBelt();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dyn);
    this.doorRing = inst.add('ring', { x: CX, y: this.ground(CX, CZ) + 0.06, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.cornerRing = inst.add('ring', { x: CX, y: this.ground(CX, CZ) + 0.06, z: CZ, scale: 3.2, color: 0xffd23f, owner: this.dyn, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-boxing-ring-run') ?? '{}').wins) || 0; } catch { /* first run */ }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dyn.visible,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(),
      heat: Math.round(this.heat),
      stamina: Math.round(this.stamina),
      stance: this.stance,
      clean: this.clean, flails: this.flails, wins: this.wins,
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= 17 && h < 23; }

  private buildRing() {
    const parts: THREE.BufferGeometry[] = [];
    const gy = (x: number, z: number) => this.ground(x, z);
    // Platform, apron, canvas and corner pads.
    parts.push(part(new THREE.BoxGeometry(10, 0.7, 10), CX, gy(CX, CZ) + 0.35, CZ, 0x2b3440));
    parts.push(part(new THREE.BoxGeometry(9.2, 0.15, 9.2), CX, gy(CX, CZ) + 0.78, CZ, 0xd8d2c4));
    for (const [dx, dz] of [[-4.6, -4.6], [4.6, 4.6], [4.6, -4.6], [-4.6, 4.6]]) {
      parts.push(part(new THREE.BoxGeometry(1.1, 0.5, 1.1), CX + dx, gy(CX + dx, CZ + dz) + 1.1, CZ + dz, 0xc0392b));
    }
    // Posts and three rope heights around the square.
    for (const sx of [-5, 5]) for (const sz of [-5, 5]) {
      parts.push(part(new THREE.CylinderGeometry(0.09, 0.11, 1.7, 6), CX + sx, gy(CX + sx, CZ + sz) + 1.6, CZ + sz, 0x8a8f96));
    }
    for (const h of [1.15, 1.45, 1.75]) {
      parts.push(part(new THREE.BoxGeometry(10.2, 0.09, 0.09), CX, gy(CX, CZ - 5) + h, CZ - 5, 0xc0392b));
      parts.push(part(new THREE.BoxGeometry(10.2, 0.09, 0.09), CX, gy(CX, CZ + 5) + h, CZ + 5, 0xc0392b));
      parts.push(part(new THREE.BoxGeometry(0.09, 0.09, 10.2), CX - 5, gy(CX - 5, CZ) + h, CZ, 0xc0392b));
      parts.push(part(new THREE.BoxGeometry(0.09, 0.09, 10.2), CX + 5, gy(CX + 5, CZ) + h, CZ, 0xc0392b));
    }
    // Floodlight poles, benches and a sponsor backdrop.
    for (const [dx, dz] of [[-9, -9], [9, -9], [-9, 9], [9, 9]]) {
      parts.push(part(new THREE.CylinderGeometry(0.09, 0.11, 5, 6), CX + dx, gy(CX + dx, CZ + dz) + 2.5, CZ + dz, 0x3a3f4a));
      parts.push(part(new THREE.BoxGeometry(1.3, 0.3, 0.4), CX + dx, gy(CX + dx, CZ + dz) + 5.1, CZ + dz, 0xffe9b0));
    }
    for (let i = 0; i < 4; i++) {
      const bx = CX - 11 + i * 3, bz = CZ + 12;
      parts.push(part(new THREE.BoxGeometry(2.6, 0.45, 0.6), bx, gy(bx, bz) + 0.55, bz, 0x6b4a2f));
      parts.push(part(new THREE.BoxGeometry(2.6, 0.7, 0.15), bx, gy(bx, bz + 0.3) + 1.1, bz + 0.3, 0x4a3320));
    }
    parts.push(part(new THREE.BoxGeometry(13, 2.4, 0.3), CX, gy(CX, CZ - 12) + 2.2, CZ - 12, 0x1d2430));
    parts.push(part(new THREE.BoxGeometry(13, 0.5, 0.35), CX, gy(CX, CZ - 12) + 3.7, CZ - 12, 0xd63a6e));
    const merged = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (merged) {
      this.geos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.1 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      // Live only: platform, ropes, floodlights, benches and backdrop appear with a run.
      this.dyn.add(mesh);
    }
  }

  /** At rest: only the BOXING sign (2.5 m south of the ring) and the 2.5 m ring at (518, 126). */
  private buildRest() {
    props.add(this.group, 'sign', { x: CX, z: CZ + 3.5, text: 'BOXING', color: 0xffd23f });
  }

  private buildBelt() {
    const geo = new THREE.BoxGeometry(0.9, 0.22, 0.12);
    this.geos.push(geo);
    this.belt = new THREE.Mesh(geo, this.beltMat);
    this.belt.position.set(CX, this.ground(CX, CZ) + 1.6, CZ);
    this.belt.castShadow = false;
    this.belt.visible = false;
    this.dyn.add(this.belt);
  }

  private makePed(female: boolean, kind: 'gang' | 'casual' | 'business', seed: number): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook(kind, female, () => 0.1 + seed * 0.13));
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* not ready */ } }).catch(() => {});
    this.dyn.add(m.object);
    return m;
  }

  private ensureOpp() {
    if (this.opp) return;
    this.opp = this.makePed(false, 'gang', 5);
    this.opp.object.visible = false;
  }

  private bark(text: string) {
    try { this.game.bus.emit('bark', { text, position: new THREE.Vector3(CX, this.ground(CX, CZ) + 2.1, CZ) }); } catch { /* optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, this.ground(CX, CZ) + 1, CZ) }); } catch { /* optional */ }
  }

  private async start() {
    if (this.state === 'active' || this.starting || this.cooldown > 0 || this.game.player.vehicle) return;
    if (!this.hoursOpen()) { this.game.hud.toast('RING CLOSED', 'The ring runs 17:00-23:00'); return; }
    this.starting = true;
    try {
      const pick = await (this.game as any).dialogue?.play([
        { who: 'Rico', text: 'One round. Keep the crowd hot and I wilt - jab only when I am open.' },
        { who: 'player', text: 'What is in it for me?', choice: [{ label: 'Take the round', value: 'yes' }, { label: 'Not now', value: 'no' }] },
      ]);
      if (pick === 'no' || this.disposed) return;
    } catch { /* dialogue optional - walk straight in */ } finally { this.starting = false; }
    this.ensureOpp();
    this.state = 'active';
    this.timeLeft = DURATION; this.pollT = 0;
    this.heat = 20; this.stamina = 100; this.clean = 0; this.flails = 0; this.jabCd = 0; this.hotTicks = 0;
    this.stance = 'open'; this.stanceT = 2.5; this.lastAnim = '';
    this.oppMode = 'fight'; this.oppAngle = 0.8;
    this.oppX = CX + 2.5; this.oppZ = CZ;
    if (this.opp) { this.opp.object.visible = true; this.opp.object.position.set(this.oppX, this.ground(this.oppX, this.oppZ), this.oppZ); }
    if (this.belt) this.belt.visible = false;
    this.dyn.visible = true;
    this.markOpp();
    this.game.bus.emit('mission', { kind: 'start', id: 'boxing-ring-run', text: 'Tire Rico out - keep the crowd hot' });
    this.game.hud.toast('ROUND START', `Tire him in ${DURATION} s - hot crowd pays ${PAY.job} per jab, ${PAY.gig} for the round`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
  }

  private markOpp() {
    this.cornerRing?.set(this.oppX, this.ground(this.oppX, this.oppZ) + 0.06, this.oppZ, 3.2);
    this.cornerRing?.setColor(this.stance === 'feint' ? 0xff3d3d : this.stance === 'clinch' ? 0x4db8ff : this.heat >= HOT ? 0xff8c1a : 0xffd23f);
    this.cornerRing?.setVisible(true);
    this.blip.x = this.oppX; this.blip.z = this.oppZ;
  }

  private jab() {
    if (this.state !== 'active' || this.oppMode !== 'fight' || this.jabCd > 0) return;
    this.jabCd = JAB_CD;
    if (this.stance === 'feint') {
      this.flails++;
      this.heat = Math.max(0, this.heat - 25);
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      this.bark(BOO_LINES[this.flails % BOO_LINES.length]);
      this.game.hud.toast('FLAIL!', `Whiffed into a feint - crowd cools, -${PENALTY} seconds`);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.55);
      if (this.opp) { try { this.opp.play('punch', 0.05, true); } catch { /* not ready */ } }
      if (this.timeLeft <= 0) this.finish(false, false, 'Out of time - the crowd went home');
      return;
    }
    if (this.stance === 'clinch') {
      this.heat = Math.max(0, this.heat - 8);
      this.stamina = Math.max(0, this.stamina - 3);
      this.bark('Break it up, ref!');
      this.game.hud.toast('CLINCHED', 'Blocked - wait for OPEN, then jab');
      this.sound('/assets/audio/kenney-impact-sounds/impactPunch_medium_001.ogg', 0.5);
      return;
    }
    this.clean++;
    const hot = this.heat >= HOT;
    this.heat = Math.min(100, this.heat + 18);
    this.stamina = Math.max(0, this.stamina - (hot ? 22 : 12));
    if (this.opp) { try { this.opp.play('hit', 0.05, true); } catch { /* not ready */ } }
    this.bark(CROWD_LINES[this.clean % CROWD_LINES.length]);
    if (hot) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'hot-crowd jab' });
      this.game.hud.toast('CLEAN JAB!', `Crowd hot - +${PAY.job} dollars`);
    } else {
      this.game.hud.toast('CLEAN JAB!', `Crowd heating - ${Math.round(this.heat)}%`);
    }
    this.sound('/assets/audio/kenney-impact-sounds/impactPunch_medium_001.ogg', 0.6);
    if (this.stamina <= 0) this.finish(true, hot || this.heat >= HOT);
  }

  private finish(ok: boolean, byHeat = false, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      const pay = byHeat ? PAY.gig : PAY.job;
      this.wins++;
      try { localStorage.setItem('havocbay-boxing-ring-run', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
      this.game.bus.emit('cash', { amount: pay, reason: byHeat ? 'round won by crowd heat' : 'round won' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'boxing-ring-run' });
      this.game.hud.toast(byHeat ? 'CROWD CARRIES YOU!' : 'ROUND WON', `+${pay} dollars${byHeat ? ' - crowd was hot at the bell' : ''} - clean ${this.clean}, flails ${this.flails}`);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.55);
      if (this.belt) this.belt.visible = true;
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'boxing-ring-run' });
      this.game.hud.toast('ROUND LOST', why || 'Out of time - the crowd went home');
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
      if (this.belt) this.belt.visible = false;
    }
    if (this.oppMode === 'fight') { this.oppMode = 'leaving'; this.leaveT = 3.5; }
    this.dyn.visible = true;
    this.cornerRing?.setVisible(false);
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private updateOpponent(dt: number) {
    const m = this.opp; if (!m) return;
    const o = m.object;
    if (this.oppMode === 'leaving') {
      this.leaveT -= dt;
      const away = o.position.x < CX ? -1 : 1;
      o.position.x += away * 1.8 * dt;
      o.position.y = this.ground(o.position.x, o.position.z);
      o.rotation.y = away > 0 ? Math.PI / 2 : -Math.PI / 2;
      try { m.play('walk', 0.1); m.update(dt); } catch { /* not ready */ }
      if (this.leaveT <= 0) { this.oppMode = 'idle'; o.visible = false; this.dyn.visible = false; }
      return;
    }
    if (this.oppMode !== 'fight') return;
    this.stanceT -= dt;
    if (this.stanceT <= 0) {
      this.stance = (['open', 'feint', 'clinch'] as Stance[])[Math.floor(Math.random() * 3)];
      // Tired opponents telegraph longer and mostly stay open.
      if (this.stamina < 35 && this.stance !== 'open') this.stance = 'open';
      this.stanceT = 2.2 + Math.random() * 1.4 + (100 - this.stamina) * 0.012;
      this.bark(TAUNT_LINES[Math.floor(Math.random() * TAUNT_LINES.length)]);
      this.markOpp();
    }
    const p = this.game.player.position;
    if (this.stance === 'clinch') {
      const dx = p.x - this.oppX, dz = p.z - this.oppZ, d = Math.hypot(dx, dz);
      if (d > 1.1) { this.oppX += (dx / d) * Math.min(d - 1.1, 2.2 * dt); this.oppZ += (dz / d) * Math.min(d - 1.1, 2.2 * dt); }
    } else {
      this.oppAngle += dt * (0.45 + (this.stamina / 100) * 0.85) * (this.stance === 'feint' ? 2.1 : 1);
      const r = 2.6 - (this.stance === 'feint' ? 0.7 : 0);
      this.oppX = CX + Math.sin(this.oppAngle) * r;
      this.oppZ = CZ + Math.cos(this.oppAngle) * r;
    }
    o.position.set(this.oppX, this.ground(this.oppX, this.oppZ), this.oppZ);
    o.rotation.y = Math.atan2(p.x - this.oppX, p.z - this.oppZ);
    const anim = this.stance === 'feint' ? 'punch' : this.stance === 'clinch' ? 'idle' : 'walk';
    if (anim !== this.lastAnim) { this.lastAnim = anim; try { m.play(anim, 0.1); } catch { /* not ready */ } }
    try { m.update(dt); } catch { /* not ready */ }
    this.markOpp();
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) < NEAR * NEAR;
    this.group.visible = near;
    if (this.belt && this.state !== 'active') this.belt.rotation.y += dt * 0.8;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player;
    if (this.game.dead) {
      if (this.state === 'active') this.finish(false, false, 'Night over');
      this.setHud('');
      return;
    }
    if (this.oppMode === 'leaving' && this.opp) this.updateOpponent(dt);
    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.jabCd > 0) this.jabCd -= dt;
      if (this.timeLeft <= 0) { this.finish(false, false, 'Out of time'); return; }
      // 1 Hz crowd check: heat cools, a hot crowd drains stamina, nearby peds cheer.
      this.pollT -= dt;
      if (this.pollT <= 0) {
        this.pollT = 1;
        this.heat = Math.max(0, this.heat - 4);
        if (this.heat >= HOT) {
          this.hotTicks++;
          this.stamina = Math.max(0, this.stamina - 3);
          if (this.stamina <= 0) { this.finish(true, true); return; }
        }
        const peds: { position: THREE.Vector3 }[] = (this.game as any).pedestrians?.peds ?? [];
        let nearPeds = 0;
        for (let i = 0; i < peds.length; i++) if (Math.hypot(peds[i].position.x - CX, peds[i].position.z - CZ) < 16) nearPeds++;
        if (nearPeds >= 3) this.heat = Math.min(100, this.heat + 2);
        if (this.heat >= HOT && this.hotTicks % 3 === 0) this.bark(CROWD_LINES[this.hotTicks % CROWD_LINES.length]);
      }
      if ((cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) < 130 * 130) this.updateOpponent(dt);
      const secs = Math.ceil(this.timeLeft);
      this.setHud(`RICO - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left - CROWD ${Math.round(this.heat)}%${this.heat >= HOT ? ' HOT!' : ''} - STAMINA ${Math.round(this.stamina)}% - ${this.stance.toUpperCase()}${this.stance === 'open' ? ' - JAB NOW!' : ''}`);
      const inter = (this.game as any).interact;
      if (inter && !p.vehicle && this.oppMode === 'fight' && Math.hypot(p.position.x - this.oppX, p.position.z - this.oppZ) < JAB_R) {
        inter.offer({
          id: 'boxing-ring-run-jab', x: this.oppX, y: this.ground(this.oppX, this.oppZ) + 1, z: this.oppZ, r: JAB_R, priority: 9,
          label: this.stance === 'open' ? `Jab - clean hit${this.heat >= HOT ? `, +${PAY.job} dollars` : ''}` : this.stance === 'feint' ? 'Jab - he is feinting!' : 'Jab - clinched',
          act: () => this.jab(),
        });
      }
      this.game.frameBlips.push(this.blip);
      return;
    }

    this.setHud(this.hoursOpen()
      ? (this.cooldown > 0 ? `RING - next round in ${Math.ceil(this.cooldown)}s${this.wins ? ` - rounds won: ${this.wins}` : ''}` : `BOXING RING - keep the crowd hot, win ${PAY.gig} dollars`)
      : 'BOXING RING - open 17:00-23:00');
    const inter = (this.game as any).interact;
    if (inter && !p.vehicle && Math.hypot(p.position.x - CX, p.position.z - CZ) < 6) {
      inter.offer({
        id: 'boxing-ring-run-start', x: CX, y: this.ground(CX, CZ) + 1, z: CZ, r: 6, priority: 5,
          label: this.hoursOpen()
            ? (this.cooldown > 0 ? `Ring card in ${Math.ceil(this.cooldown)}s` : `Take the ring card - crowd-hot round, ${PAY.gig} dollars`)
            : 'Ring card - open 17:00-23:00',
        act: () => this.start(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    this.doorRing?.remove(); this.doorRing = null;
    this.cornerRing?.remove(); this.cornerRing = null;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.beltMat.dispose();
    this.belt = null;
    this.opp = null; this.oppMode = 'idle';
    delete (this.game as any).boxingRingRun;
  }
}
