import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 82, CZ = 41;
const NEAR = 300;
const WAR_SECS = 240;
const HOLD_SECS = 1.5;
const N_SPOTS = 5;
const SPOT_R = 19;
const GOLD = 0xffd45a;
const GOLD_CSS = '#ffd45a';
const RIVAL = 0xff6b3d;
const RIVAL_CSS = '#ff6b3d';
const COOLDOWN_SECS = 15;

interface Spot { x: number; z: number; planted: boolean; }
interface Rival { model: CharacterModel; x: number; z: number; target: number; phase: 'wait' | 'hunt' | 'work'; t: number; }

const tmpM = new THREE.Matrix4();
const tmpQ = new THREE.Quaternion();
const tmpV = new THREE.Vector3();
const tmpS = new THREE.Vector3(1, 1, 1);
const tmpC = new THREE.Color();
const UP = new THREE.Vector3(0, 1, 0);

export class TurfFlagWar implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private disposed = false;
  private spots: Spot[] = [];
  private cx = CX; private cz = CZ;
  private war: { t: number; uprooted: number } | null = null;
  private rivals: Rival[] = [];
  private cooldown = 0;
  private wins = 0; private cleanSweeps = 0;
  private poles!: InstBatch;
  private flags!: InstBatch;
  private startRing!: InstHandle;
  private targetRing!: InstHandle;
  private beacon!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: GOLD_CSS, size: 12 };

  constructor(private game: Game) {
    (game as any).turfFlagWar = this;
    this.group.name = 'turf-flag-war';
    this.game.gfx.scene.add(this.group);
    for (let i = 0; i < N_SPOTS; i++) this.spots.push({ x: CX + Math.cos(i * (Math.PI * 2 / N_SPOTS) + 0.4) * SPOT_R, z: CZ + Math.sin(i * (Math.PI * 2 / N_SPOTS) + 0.4) * SPOT_R, planted: false });
    this.poles = inst.batch('pole', N_SPOTS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.09, 3, 0.09) });
    this.flags = inst.batch('box', N_SPOTS, { owner: this.group, base: new THREE.Matrix4().makeScale(1.7, 0.95, 0.06) });
    this.layoutFlags();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: GOLD, owner: this.group });
    this.targetRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.4, color: GOLD, owner: this.group, visible: false });
    this.beacon = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.2, sy: 26, sz: 1.2, color: GOLD, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-turf-flag-war') ?? '{}');
      this.wins = Number(s.wins) || 0; this.cleanSweeps = Number(s.clean) || 0;
    } catch { /* first run */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.war) this.endWar(false, 'You went down'); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'turf-flag', name: 'FLAG WAR', glyph: 'F', bg: '#8a6a1a', rows: () => [
          { t: 'Contested block', s: this.war ? `War live - ${this.plantedCount()}/${N_SPOTS} flags, ${Math.max(0, Math.ceil(this.war.t))}s left` : `Plant 5 flags in ${WAR_SECS}s - clean sweep pays double`, c: GOLD_CSS },
          { t: 'Start flag war', s: `${PAY.petty} dollars a flag, ${PAY.job} dollars to claim`, act: () => this.startWar() },
        ]});
      } catch { /* phone not ready */ }
    }
  }

  private save() {
    try { localStorage.setItem('havocbay-turf-flag-war', JSON.stringify({ wins: this.wins, clean: this.cleanSweeps })); } catch { /* private mode */ }
  }

  busy(): boolean { return this.war !== null; }

  debug() {
    return { active: this.war !== null, visible: this.group.visible, planted: this.plantedCount(), uprooted: this.war?.uprooted ?? 0, timeLeft: this.war ? Math.ceil(this.war.t) : 0, spots: this.spots.length, rivals: this.rivals.length, wins: this.wins, cleanSweeps: this.cleanSweeps, block: `${this.cx},${this.cz}` };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private plantedCount(): number { let n = 0; for (const s of this.spots) if (s.planted) n++; return n; }
  private currentSpot(): number { for (let i = 0; i < this.spots.length; i++) if (!this.spots[i].planted) return i; return -1; }

  private layoutFlags() {
    for (let i = 0; i < this.spots.length; i++) {
      const s = this.spots[i];
      tmpM.compose(tmpV.set(s.x, 0, s.z), tmpQ.identity(), tmpS);
      this.poles.setMatrixAt(i, tmpM);
      tmpM.compose(tmpV.set(s.x, 2.9, s.z), tmpQ.setFromAxisAngle(UP, i * 0.7), tmpS);
      this.flags.setMatrixAt(i, tmpM);
      this.flags.setColorAt(i, tmpC.setHex(s.planted ? GOLD : 0x6a7280));
      this.flags.handles[i].setVisible(s.planted);
    }
  }

  private resolveCentre(): { x: number; z: number } {
    try {
      const tw = this.game.feature<{ debug?: () => { war?: string | null } }>('TurfWars');
      const w = tw?.debug?.()?.war;
      if (typeof w === 'string') {
        const [x, z] = w.split(',').map(Number);
        if (Number.isFinite(x) && Number.isFinite(z) && Math.hypot(x - CX, z - CZ) <= 90) return { x, z };
      }
    } catch { /* TurfWars absent / streamed out */ }
    return { x: CX, z: CZ };
  }

  private startWar() {
    if (this.war || this.disposed || this.cooldown > 0) return;
    const c = this.resolveCentre();
    this.cx = c.x; this.cz = c.z;
    this.spots = [];
    for (let i = 0; i < N_SPOTS; i++) {
      const a = i * (Math.PI * 2 / N_SPOTS) + 0.4;
      this.spots.push({ x: c.x + Math.cos(a) * SPOT_R, z: c.z + Math.sin(a) * SPOT_R, planted: false });
    }
    this.layoutFlags();
    this.war = { t: WAR_SECS, uprooted: 0 };
    this.spawnRivals();
    this.game.bus.emit('mission', { kind: 'start', id: 'turf-flag-war', text: 'Turf flag war' });
    this.game.bus.emit('toast', { big: 'FLAG WAR', small: `Plant 5 flags at (${c.x}, ${c.z}) in ${WAR_SECS}s - hold to plant - rivals uproot flags` });
    this.game.shake = Math.max(this.game.shake, 0.03);
  }

  private spawnRivals() {
    this.clearRivals();
    for (let i = 0; i < 2; i++) {
      const m = new CharacterModel(MODELS[i ? 'woman' : 'man']);
      m.applyLook(randomLook('gang', i === 1, () => 0.25 + i * 0.18));
      const a = i * Math.PI + 0.8;
      const x = this.cx + Math.cos(a) * 26, z = this.cz + Math.sin(a) * 26;
      m.object.position.set(x, 0, z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.rivals.push({ model: m, x, z, target: -1, phase: 'wait', t: 3 + i * 3 });
    }
  }

  private clearRivals() {
    for (const r of this.rivals) this.group.remove(r.model.object);
    this.rivals.length = 0;
  }

  private plant(i: number) {
    if (!this.war || this.currentSpot() !== i || this.spots[i].planted) return;
    this.spots[i].planted = true;
    this.flags.setColorAt(i, tmpC.setHex(GOLD));
    this.flags.handles[i].setVisible(true);
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'turf flag planted' });
    this.game.hud.toast('FLAG PLANTED', `+${PAY.petty} dollars - ${this.plantedCount()}/${N_SPOTS} flags`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.4, position: new THREE.Vector3(this.spots[i].x, 1.5, this.spots[i].z) });
    if (this.plantedCount() >= N_SPOTS) this.finishWar();
  }

  private finishWar() {
    if (!this.war) return;
    const clean = this.war.uprooted === 0;
    const pay = clean ? PAY.job * 2 : PAY.job;
    this.war = null;
    this.wins++; if (clean) this.cleanSweeps++;
    this.save();
    this.game.bus.emit('cash', { amount: pay, reason: clean ? 'clean flag sweep' : 'turf flag war' });
    this.game.bus.emit('crime', { kind: 'turfFlagWar', heat: 40, position: this.game.player.position.clone() });
    this.game.bus.emit('mission', { kind: 'pass', id: 'turf-flag-war', text: 'Block claimed' });
    this.game.hud.toast(clean ? 'CLEAN SWEEP - BLOCK YOURS' : 'BLOCK CLAIMED', `+${pay} dollars${clean ? ' (double - no uproots)' : ''} - block (${this.cx}, ${this.cz})`);
    this.claimBlock();
    this.clearRivals();
    this.resetBlock();
    this.cooldown = COOLDOWN_SECS;
    this.setHud('');
  }

  private endWar(ok: boolean, why: string) {
    if (!this.war) return;
    this.war = null;
    this.clearRivals();
    this.resetBlock();
    this.cooldown = COOLDOWN_SECS;
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'turf-flag-war', text: 'Flag war lost' });
      this.game.hud.toast('FLAG WAR LOST', why);
    }
    this.setHud('');
  }

  private resetBlock() {
    this.cx = CX; this.cz = CZ;
    for (let i = 0; i < this.spots.length; i++) {
      const a = i * (Math.PI * 2 / N_SPOTS) + 0.4;
      this.spots[i].x = CX + Math.cos(a) * SPOT_R;
      this.spots[i].z = CZ + Math.sin(a) * SPOT_R;
      this.spots[i].planted = false;
    }
    this.layoutFlags();
  }

  private claimBlock() {
    try {
      const gt: any = this.game.feature('GangTerritories');
      if (!gt) return;
      const terrs: Array<{ key: string; x: number; z: number }> = gt.territories ?? [];
      let best: { key: string; x: number; z: number } | null = null;
      for (const t of terrs) if (!best || Math.hypot(t.x - this.cx, t.z - this.cz) < Math.hypot(best.x - this.cx, best.z - this.cz)) best = t;
      if (!best) return;
      if (typeof gt.claimTerritory === 'function') gt.claimTerritory(best.key);
      else if (typeof gt.claim === 'function') gt.claim(best.key);
      else if (typeof gt.flip === 'function') { try { gt.flip({ key: best.key, x: best.x, z: best.z }); } catch { gt.owners?.set?.(best.key, 'player'); } }
      else gt.owners?.set?.(best.key, 'player');
      if (typeof gt.persist === 'function') { try { gt.persist(); } catch { /* keep playing */ } }
      const m = (gt.markers ?? []).find((x: any) => x?.terr?.key === best!.key);
      if (m && typeof gt.refreshMarker === 'function') { try { gt.refreshMarker(m); } catch { /* marker stays */ } }
    } catch { /* GangTerritories absent / streamed out: the pay still landed */ }
  }

  private updateRivals(dt: number) {
    if (!this.war) return;
    for (const r of this.rivals) {
      if (r.phase === 'wait') {
        r.t -= dt;
        if (r.t <= 0) {
          let bi = -1, bd = Infinity;
          for (let i = 0; i < this.spots.length; i++) { const d = Math.hypot(this.spots[i].x - r.x, this.spots[i].z - r.z); if (this.spots[i].planted && d < bd) { bi = i; bd = d; } }
          if (bi >= 0) { r.target = bi; r.phase = 'hunt'; }
          else r.t = 3;
        }
        r.model.update(dt);
        continue;
      }
      const s = r.target >= 0 ? this.spots[r.target] : null;
      if (!s || !s.planted) { r.phase = 'wait'; r.t = 2 + Math.random() * 3; r.target = -1; r.model.update(dt); continue; }
      const dx = s.x - r.x, dz = s.z - r.z, d = Math.hypot(dx, dz);
      if (r.phase === 'hunt') {
        if (d > 1.2) {
          const sp = 3.6 * dt;
          r.x += (dx / d) * sp; r.z += (dz / d) * sp;
          r.model.object.position.set(r.x, 0, r.z);
          r.model.object.rotation.y = Math.atan2(dx, dz);
          r.model.play('run', 0.15);
        } else { r.phase = 'work'; r.t = 2.4; r.model.play('idle', 0.15); }
      } else {
        r.t -= dt;
        if (r.t <= 0) {
          if (s.planted) {
            s.planted = false;
            this.war.uprooted++;
            this.flags.handles[r.target].setVisible(false);
            this.flags.setColorAt(r.target, tmpC.setHex(RIVAL));
            this.game.hud.toast('FLAG UPROOTED', `A rival tore down flag ${r.target + 1} - plant it again`);
            (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4, position: new THREE.Vector3(s.x, 1.5, s.z) });
          }
          r.phase = 'wait'; r.t = 4 + Math.random() * 3; r.target = -1;
        }
      }
      r.model.update(dt);
    }
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const g = this.game;
    if (this.cooldown > 0) this.cooldown -= dt;
    const cam = g.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near || this.war !== null;
    if (!near && !this.war) { this.startRing.setVisible(false); this.setHud(''); return; }
    const p = g.player.position;
    const onFoot = !g.player.vehicle && !g.dead;
    this.startRing.setVisible(!this.war && onFoot && this.cooldown <= 0);
    if (this.war) {
      this.war.t -= dt;
      if (this.war.t <= 0) { this.endWar(false, 'Out of time - the block kept its old colours'); return; }
      const cur = this.currentSpot();
      this.targetRing.setVisible(cur >= 0);
      this.beacon.setVisible(cur >= 0);
      if (cur >= 0) {
        const s = this.spots[cur];
        this.targetRing.set(s.x, 0.06, s.z, 2.4 + Math.sin(g.time * 4) * 0.25);
        this.beacon.setTRS(s.x, 0, s.z, 1.2, 26, 1.2);
        this.blip.x = s.x; this.blip.z = s.z; this.blip.color = GOLD_CSS;
        g.frameBlips.push(this.blip);
        if (onFoot && (p.x - s.x) ** 2 + (p.z - s.z) ** 2 < 16) {
          const idx = cur;
          (g as any).interact?.offer({
            id: 'turf-flag-plant', x: s.x, y: 1, z: s.z, r: 4, priority: 6, hold: HOLD_SECS,
            label: `Plant flag ${this.plantedCount() + 1}/${N_SPOTS} - hold to plant - +${PAY.petty} dollars`,
            act: () => this.plant(idx),
          });
        }
      }
      const mm = Math.floor(Math.max(0, this.war.t) / 60), ss = Math.floor(Math.max(0, this.war.t) % 60);
      this.setHud(`FLAG WAR ${this.plantedCount()}/${N_SPOTS} - ${mm}:${String(ss).padStart(2, '0')} left${this.war.uprooted ? ` - uprooted ${this.war.uprooted}x (no double)` : ' - clean so far (double)'}`);
      this.updateRivals(dt);
      return;
    }
    this.targetRing.setVisible(false);
    this.beacon.setVisible(false);
    this.setHud(this.cooldown > 0 ? `FLAG WAR - next war in ${Math.ceil(this.cooldown)}s` : '');
    if (!g.started || !onFoot) return;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (g as any).interact?.offer({
        id: 'turf-flag-start', x: CX, y: 1, z: CZ, r: 5, priority: 5,
        label: `Start flag war - 5 flags, ${WAR_SECS}s - ${PAY.job} dollars${this.wins ? ` (won ${this.wins}x, ${this.cleanSweeps} clean)` : ''}`,
        act: () => this.startWar(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.war = null;
    this.clearRivals();
    this.poles.dispose(); this.flags.dispose();
    this.startRing.remove(); this.targetRing.remove(); this.beacon.remove();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).turfFlagWar;
  }
}
