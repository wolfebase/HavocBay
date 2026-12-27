import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -144, CZ = 340; // pavement south of street z = 328, west edge off the x = -164 road; all dressing stays south of the road
const NEAR = 260, DURATION = 240, MAX_RIOTERS = 12, MAX_COPS = 3, MILESTONE = 5;

interface Rioter { model: CharacterModel; x: number; z: number; angle: number; speed: number; animT: number; active: boolean; }
interface Cop { model: CharacterModel; x: number; z: number; active: boolean; }

export class OneManRiot implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff5533', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private phase: 'idle' | 'live' | 'cooldown' = 'idle';
  private timeLeft = 0;
  private joined = 0;
  private milestonePaid = false;
  private shoveCd = 0;
  private boxedT = 0;
  private fleeT = 0;
  private acc = 0;
  private elapsed = 0;
  private rioters: Rioter[] = [];
  private cops: Cop[] = [];
  private ambient: CharacterModel[] = [];
  private startBusy = false;

  constructor(private game: Game) {
    (game as any).oneManRiot = this;
    this.group.name = 'one-man-riot';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 7, color: 0xff5533, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb27a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.phase === 'live') this.endRiot('BUSTED', 'You went down in the street'); });
    this.spawnAmbient();
  }

  private build() {
    props.add(this.group, 'sign', { x: CX - 8, z: CZ + 9, rotY: 0, text: 'RIOT\nTONIGHT', color: 0xff5533 });
    props.add(this.group, 'neon', { x: CX + 6, y: 4.2, z: CZ + 9, rotY: 0, text: 'ONE MAN RIOT', color: 0xff5533 });
    props.add(this.group, 'barrier', { x: CX - 9, z: CZ + 7, rotY: Math.PI / 2, color: 0xd8322a });
    props.add(this.group, 'barrier', { x: CX, z: CZ + 7, rotY: Math.PI / 2, color: 0xd8322a });
    props.add(this.group, 'barrier', { x: CX + 9, z: CZ + 7, rotY: Math.PI / 2, color: 0xd8322a });
    props.add(this.group, 'crates', { x: CX - 9, z: CZ + 11, rotY: 0.3, color: 0x8a5a3a });
    props.add(this.group, 'crates', { x: CX + 12, z: CZ + 2, rotY: -0.4, color: 0x8a5a3a });
    props.add(this.group, 'lamp', { x: CX - 5, z: CZ + 4, color: 0xf0b01c });
    props.add(this.group, 'lamp', { x: CX + 5, z: CZ + 4, color: 0xf0b01c });
    props.add(this.group, 'cones', { x: CX + 14, z: CZ + 4, rotY: Math.PI / 2, color: 0xf0621c });
    props.add(this.group, 'bench', { x: CX + 11, z: CZ + 9, rotY: -0.3, color: 0x24332f });
    props.add(this.group, 'barrels', { x: CX + 13, z: CZ + 10, color: 0xc8432a });
    props.add(this.group, 'floodlight', { x: CX, z: CZ + 11, rotY: Math.PI, color: 0xff5533 });
  }

  private spawnAmbient() {
    const spots: [number, number, number][] = [[CX - 4, CZ + 3, 0.6], [CX + 4, CZ + 4, -0.7], [CX, CZ + 5, 1.2]];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      try { m.applyLook(randomLook('casual', i % 2 === 1, () => 0.21 + i * 0.13)); } catch { /* keep default */ }
      m.object.position.set(spots[i][0], 0, spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.ambient.push(m);
    }
  }

  private makeRioter(i: number): Rioter {
    const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
    try { m.applyLook(randomLook(i % 3 === 0 ? 'gang' : 'casual', i % 2 === 1, () => 0.3 + i * 0.07)); } catch { /* keep default */ }
    const a = (i / MAX_RIOTERS) * Math.PI * 2;
    const r = { model: m, x: CX + Math.sin(a) * 6, z: CZ + Math.cos(a) * 6, angle: a, speed: 0.35 + (i % 4) * 0.12, animT: Math.random() * 2, active: false };
    m.object.position.set(r.x, 0, r.z);
    m.whenReady.then(() => { if (!this.disposed && r.active) m.play('punch', 0.1, true); }).catch(() => {});
    this.group.add(m.object);
    return r;
  }

  private makeCop(i: number): Cop {
    const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
    try { m.applyLook(randomLook('police', i % 2 === 1, () => 0.4 + i * 0.11)); } catch { /* keep default */ }
    const c = { model: m, x: CX - 10 + i * 10, z: CZ + 16, active: false };
    m.object.position.set(c.x, 0, c.z);
    m.whenReady.then(() => { if (!this.disposed && c.active) m.play('run', 0); }).catch(() => {});
    this.group.add(m.object);
    return c;
  }

  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 18 && h < 23;
  }

  private addHeat(n: number) {
    try { this.game.wanted?.addHeat(n); } catch { /* wanted not ready */ }
  }

  private async startRiot(force = false) {
    if (this.phase !== 'idle' || this.startBusy || (!force && !this.openHours())) return;
    this.startBusy = true;
    try {
      const dlg = force ? undefined : (this.game as any).dialogue;
      if (dlg && typeof dlg.play === 'function') {
        const pick = await dlg.play([
          { who: 'Rioter', text: 'One shove and this whole street turns. You in?' },
          { who: 'player', text: 'Start it.', choice: [{ label: 'Start the riot', value: 'yes' }, { label: 'Not tonight', value: 'no' }] },
        ]);
        if (this.disposed || this.phase !== 'idle' || pick === 'no') return;
      }
    } catch { /* dialogue optional: carry on */ }
    this.startBusy = false;
    if (this.disposed || this.phase !== 'idle') return;
    this.phase = 'live';
    this.timeLeft = DURATION; this.elapsed = 0; this.joined = 0; this.milestonePaid = false;
    this.shoveCd = 0; this.boxedT = 0; this.fleeT = 0; this.acc = 0;
    for (let i = 0; i < MAX_RIOTERS; i++) if (!this.rioters[i]) this.rioters[i] = this.makeRioter(i);
    for (let i = 0; i < MAX_COPS; i++) if (!this.cops[i]) this.cops[i] = this.makeCop(i);
    this.rioters[0].active = true;
    this.rioters[0].model.object.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'one-man-riot', text: 'Start a one-man riot' });
    this.game.bus.emit('crime', { kind: 'riot-start', heat: 15, position: this.game.player.position.clone() });
    this.addHeat(15);
    this.game.hud.toast('RIOT STARTED', 'Shove people to grow the crowd - cash out before the cops box you');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private shove() {
    if (this.phase !== 'live' || this.shoveCd > 0 || this.boxedT > 0 || this.joined >= MAX_RIOTERS) return;
    this.shoveCd = 1.2;
    this.joined++;
    const r = this.rioters[this.joined - 1];
    if (r) {
      r.active = true;
      r.model.object.visible = true;
      r.model.object.position.set(r.x, 0, r.z);
      try { r.model.play('punch', 0.05, true); } catch { /* clip optional */ }
    }
    const pay = 30 + this.joined * 10;
    this.game.bus.emit('cash', { amount: pay, reason: 'riot shove' });
    this.addHeat(8);
    try { (this.game as any).pedestrians?.scare?.(this.game.player.position, 18); } catch { /* optional */ }
    this.game.hud.toast(`RIOT x${this.joined}`, `+${pay} dollars - heat rising`);
    if (this.joined === MILESTONE && !this.milestonePaid) {
      this.milestonePaid = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'riot milestone five' });
      this.game.hud.toast('CROWD OF FIVE', `Milestone +${PAY.job} dollars - cash out for ${PAY.gig} scaled`);
    }
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private cashOut() {
    if (this.phase !== 'live') return;
    const pay = Math.round((PAY.gig * this.joined) / MAX_RIOTERS) + (this.milestonePaid ? PAY.gig : 0);
    this.game.bus.emit('cash', { amount: Math.max(pay, 40), reason: 'riot cash-out' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'one-man-riot', text: `Riot cashed out with ${this.joined} rioters` });
    this.game.hud.toast('CASHED OUT', `+${Math.max(pay, 40)} dollars - the street goes quiet`);
    this.endRiot('', '', true);
  }

  private endRiot(big: string, small: string, ok = false) {
    const wasLive = this.phase === 'live';
    this.phase = 'idle';
    for (const r of this.rioters) { r.active = false; r.model.object.visible = false; }
    for (const c of this.cops) { c.active = false; c.model.object.visible = false; }
    if (wasLive && !ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'one-man-riot', text: 'Riot fizzled' });
      if (big) this.game.hud.toast(big, small);
    }
    this.setHud('');
  }

  private crowdTick() {
    if (this.phase !== 'live') return;
    const p = this.game.player.position;
    const wantCops = this.joined < 3 ? 0 : this.joined < 7 ? 1 : this.joined < 10 ? 2 : 3;
    for (let i = 0; i < wantCops; i++) {
      const c = this.cops[i];
      if (!c) continue;
      if (!c.active) {
        c.active = true;
        c.model.object.visible = true;
        c.x = CX + (i - 1) * 10; c.z = CZ + 22;
        try { c.model.play('run', 0); } catch { /* clip optional */ }
        this.game.hud.toast('COP INBOUND', `Heat rising - ${wantCops} cop${wantCops > 1 ? 's' : ''} closing in`);
      }
    }
    if (this.boxedT > 0) return;
    let near = 0;
    for (const c of this.cops) if (c.active && (c.x - p.x) ** 2 + (c.z - p.z) ** 2 < 36) near++;
    if (near >= 2) {
      this.boxedT = 3;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.addHeat(25);
      this.game.hud.toast('BOXED IN', '+25 heat and -10 seconds - break away');
      for (const c of this.cops) if (c.active) { c.x += Math.sign(c.x - p.x) * 6; c.z += Math.sign(c.z - p.z) * 6; }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.phase === 'live'; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.game.frameBlips.push(this.blip);
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const distSq = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (this.phase === 'live') {
      this.timeLeft -= d; this.elapsed += d; this.shoveCd = Math.max(0, this.shoveCd - d);
      this.boxedT = Math.max(0, this.boxedT - d);
      if (distSq > 1600) { this.fleeT += d; if (this.fleeT > 4) { this.endRiot('RIOT FIZZLED', 'You ran too far - no cash-out'); return; } }
      else this.fleeT = 0;
      if (this.timeLeft <= 0) { this.endRiot('TIME UP', 'The riot burned out'); return; }
      this.acc += d;
      if (this.acc >= 1) { this.acc = 0; this.crowdTick(); }
      if (onFoot && distSq < 49) {
        if (this.joined < MAX_RIOTERS && this.boxedT <= 0) {
          (this.game as any).interact?.offer({ id: 'one-man-riot-shove', x: CX, y: 1, z: CZ, r: 7, priority: 6, label: `Shove - join rioter ${this.joined + 1}/${MAX_RIOTERS}`, act: () => this.shove() });
        }
        if (this.joined >= 1) {
          const pay = Math.round((PAY.gig * this.joined) / MAX_RIOTERS) + (this.milestonePaid ? PAY.gig : 0);
          (this.game as any).interact?.offer({ id: 'one-man-riot-cashout', x: CX, y: 1, z: CZ, r: 7, priority: 7, label: `Cash out - ${Math.max(pay, 40)} dollars`, act: () => this.cashOut() });
        }
      }
      const mins = Math.ceil(this.timeLeft / 60), secs = Math.ceil(this.timeLeft % 60);
      this.setHud(`RIOT ${this.joined}/${MAX_RIOTERS} - ${mins}:${String(secs).padStart(2, '0')} left${this.boxedT > 0 ? ' - BOXED!' : ''}`);
      for (const r of this.rioters) {
        if (!r.active) continue;
        r.angle += r.speed * d;
        r.x = CX + Math.sin(r.angle) * (4.5 + (this.joined % 3));
        r.z = CZ + Math.cos(r.angle) * (4.5 + (this.joined % 3));
        r.model.object.position.set(r.x, 0, r.z);
        r.model.object.rotation.y = Math.atan2(p.x - r.x, p.z - r.z);
        r.animT -= d;
        if (r.animT <= 0) { r.animT = 1.6 + Math.random() * 1.4; try { r.model.play(Math.random() < 0.6 ? 'punch' : 'dance', 0.1, true); } catch { /* clip optional */ } }
        r.model.update(d);
      }
      for (const c of this.cops) {
        if (!c.active) continue;
        const ddx = p.x - c.x, ddz = p.z - c.z, dist = Math.hypot(ddx, ddz);
        if (dist > 2.2) {
          const sp = this.boxedT > 0 ? 3.2 : 4.6;
          c.x += (ddx / dist) * sp * d; c.z += (ddz / dist) * sp * d;
          c.model.object.position.set(c.x, 0, c.z);
          c.model.object.rotation.y = Math.atan2(ddx, ddz);
        }
        c.model.update(d);
      }
      for (const m of this.ambient) m.update(d);
      return;
    }

    for (const m of this.ambient) m.update(d);
    if (onFoot && distSq < 36) {
      if (this.openHours()) {
        (this.game as any).interact?.offer({ id: 'one-man-riot-start', x: CX, y: 1, z: CZ, r: 6, priority: 5, label: `Start a one-man riot - ${PAY.gig} dollars scaled`, act: () => void this.startRiot() });
        this.setHud('ONE MAN RIOT - shove a crowd, cash out before the cops box you');
      } else {
        this.setHud('');
        (this.game as any).interact?.offer({ id: 'one-man-riot-closed', x: CX, y: 1, z: CZ, r: 6, priority: 5, label: 'Riot tonight - 18:00 to 23:00', act: () => this.game.hud.toast('RIOT TONIGHT', 'Back at 18:00 - the street sleeps now') });
      }
    } else this.setHud('');
  }

  debug() {
    return { active: this.phase === 'live', visible: this.group.visible, phase: this.phase, joined: this.joined, timeLeft: Math.ceil(this.timeLeft) };
  }

  start() { void this.startRiot(true); }
  stop() { if (this.phase === 'live') this.endRiot('RIOT CALLED OFF', 'You let the street go quiet'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  dispose() {
    this.disposed = true;
    this.phase = 'idle';
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ring.remove();
    this.hud?.remove();
    for (const r of this.rioters) r.model.object.parent?.remove(r.model.object);
    for (const c of this.cops) c.model.object.parent?.remove(c.model.object);
    for (const m of this.ambient) m.object.parent?.remove(m.object);
    delete (this.game as any).oneManRiot;
  }
}
