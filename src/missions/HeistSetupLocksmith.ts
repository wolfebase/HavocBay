import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -41, CZ = -82;
const NEAR = 300;
const RUN_T = 180;
const COOLDOWN = 20;
const STORE_KEY = 'havocbay-locksmith-run';
const TOOLS = [
  { name: 'Bump-key set', x: -55, z: -94 },
  { name: 'Silent snips', x: -27, z: -94 }, // pavement 12 m south of the z=-82 street (was in the lane at z=-76)
  { name: 'Master plug kit', x: -41, z: -57 },
];

interface Stall { x: number; z: number; name: string; got: boolean }

export class HeistSetupLocksmith implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private rings: InstHandle[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private phase: 'idle' | 'talking' | 'running' | 'done' = 'idle';
  private stalls: Stall[] = TOOLS.map((t) => ({ ...t, got: false }));
  private timeLeft = RUN_T;
  private cooldown = 0;
  private talking = false;
  private rival: CharacterModel | null = null;
  private rivalX = 0;
  private rivalZ = 0;
  private rivalAng = 0;
  private rivalSpeed = 1.6;
  private rivalWarned = false;
  private bonusApplied = false;
  private completed = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private runGen = 0;
  private actStart = () => { void this.start(); };

  constructor(private game: Game) {
    (game as any).heistSetupLocksmith = this;
    this.group.name = 'heist-setup-locksmith';
    this.game.gfx.scene.add(this.group);
    this.load();
    this.buildStalls();
    for (const s of this.stalls) {
      this.rings.push(inst.add('ring', { x: s.x, y: 0.06, z: s.z, scale: 2.2, color: 0xffd23f, owner: this.group, visible: false }));
    }
    const rival = new CharacterModel(MODELS.man);
    rival.applyLook(randomLook('gang', false, () => 0.37));
    rival.whenReady.then(() => { if (!this.disposed) rival.play('idle', 0); }).catch(() => {});
    rival.object.visible = false;
    this.group.add(rival.object);
    this.rival = rival;
    this.buildHud();
    this.registerPhone();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.fail('You went down mid-run'); });
  }

  busy(): boolean { return this.phase === 'running' || this.phase === 'talking'; }

  private load(): void {
    try { this.completed = Number(JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}').completed) || 0; } catch { this.completed = 0; }
  }
  private save(): void { try { localStorage.setItem(STORE_KEY, JSON.stringify({ completed: this.completed, bonus: 1.2 })); } catch { /* private mode */ } }

  private buildStalls(): void {
    const parts: THREE.BufferGeometry[] = [];
    const coloured = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, ry = 0): void => {
      const c = new THREE.Color(color); const n = geo.attributes.position.count; const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      if (ry) geo.rotateY(ry);
      geo.translate(x, y, z);
      parts.push(geo);
    };
    for (const s of this.stalls) {
      coloured(new THREE.BoxGeometry(3.2, 0.25, 2), 0x6b4a2f, s.x, 0.85, s.z);
      coloured(new THREE.BoxGeometry(0.14, 1.7, 0.14), 0x4a3826, s.x - 1.4, 0.85, s.z - 0.8);
      coloured(new THREE.BoxGeometry(0.14, 1.7, 0.14), 0x4a3826, s.x + 1.4, 0.85, s.z - 0.8);
      coloured(new THREE.BoxGeometry(3.6, 0.12, 2.2), 0xd83a2e, s.x, 1.78, s.z - 0.2);
      coloured(new THREE.BoxGeometry(0.7, 0.45, 0.5), 0x2e5a3a, s.x - 0.8, 1.12, s.z + 0.2);
      coloured(new THREE.BoxGeometry(0.5, 0.35, 0.4), 0xffd23f, s.x + 0.7, 1.08, s.z + 0.3);
      coloured(new THREE.CylinderGeometry(0.05, 0.05, 1.5, 6), 0x9a9aa2, s.x + 1.1, 0.75, s.z + 0.6);
    }
    const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildHud(): void {
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
  }
  private setHud(s: string): void {
    if (!this.hud || s === this.lastHud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private registerPhone(): void {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    try {
      phone.registerApp({
        key: 'locksmith', name: 'LOCKSMITH', glyph: 'L', bg: '#7a4a1a',
        rows: () => [
          { t: 'Corva: locksmith tools first, crew second', s: this.phase === 'running' ? `Tool ${this.stalls.filter((s) => s.got).length}/3 - ${Math.ceil(this.timeLeft)}s left` : this.phase === 'done' ? 'Setup complete - finale reward +20%' : `${this.completed} completed - ${PAY.petty} dollars per tool`, c: '#ffd23f' },
          { t: 'Start the locksmith run', s: `3 stalls, 180 seconds, ${PAY.petty * 3} dollars`, act: () => { void this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }
  private sound(file: string, vol = 0.5): void {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: vol, position: this.game.player.position.clone() }); } catch { /* optional */ }
  }

  private planner(): any { return (this.game as any).heists ?? (this.game as any).heistPlanner ?? null; }

  private firstHeistTake(): number {
    try {
      const h = this.planner();
      if (h && typeof h.list === 'function') {
        const defs = h.list();
        if (Array.isArray(defs) && defs[0]?.take?.length === 2) return Math.round(Number(defs[0].take[1]) || 0);
      }
    } catch { /* planner optional */ }
    return PAY.heist * 2;
  }

  /** Planner has no setup-bonus hook today: try every plausible name with `?.`, else toast only. */
  private applyPlannerBonus(): boolean {
    const h = this.planner();
    if (!h) return false;
    const hooks = ['applySetupBonus', 'boostSetup', 'completeSetup', 'markSetupComplete', 'setupBonus', 'raiseTake', 'boostReward', 'applyBonus'];
    for (const key of hooks) {
      if (typeof h[key] !== 'function') continue;
      try { h[key]('locksmith-run', 1.2); return true; } catch { /* signature may differ; fall through */ }
    }
    return false;
  }

  stop(): void {
    if (!this.talking && this.phase !== 'running' && this.phase !== 'talking') { this.setHud(''); return; }
    this.runGen++;
    this.talking = false; this.phase = 'idle';
    this.timeLeft = RUN_T; this.rivalWarned = false; this.bonusApplied = false;
    for (const s of this.stalls) s.got = false;
    this.hideRival();
    for (const r of this.rings) r.setVisible(false);
    this.setHud('');
  }

  private async start(): Promise<void> {
    if (this.disposed || this.talking || this.phase === 'running') return;
    if (this.cooldown > 0) { this.game.hud.toast('LOCKSMITH', `Corva needs ${Math.ceil(this.cooldown)}s before another run`); return; }
    const gen = this.runGen;
    this.talking = true; this.phase = 'talking';
    this.game.bus.emit('mission', { kind: 'objective', id: 'heist-locksmith', text: 'Talk to Corva' });
    let pick: string | null = null;
    try {
      pick = await (this.game as any).dialogue?.play([
        { who: 'corva', text: `Tools first, crew second. The vault crew only moves if the locks are already beaten. Three stalls, three tools, 180 seconds.` },
        { who: 'player', text: 'What are we buying?', choice: [{ label: 'Take the run', value: 'yes' }, { label: 'Not now', value: 'no' }] },
        { who: 'corva', text: `${PAY.petty} dollars a tool, and a rival watches the last stall. Buy fast, keep your distance, and the finale pays 20% better.` },
      ], { at: { x: CX, y: 0, z: CZ }, lookAt: { x: CX, y: 1, z: CZ + 3 } });
    } catch { pick = null; }
    if (this.disposed || gen !== this.runGen) return;
    this.talking = false;
    if (pick === 'no') { this.phase = 'idle'; this.game.hud.toast('NOT NOW', 'Corva keeps the list warm'); return; }
    this.phase = 'running'; this.timeLeft = RUN_T; this.bonusApplied = false; this.rivalWarned = false;
    for (const s of this.stalls) s.got = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'heist-locksmith', text: 'Buy 3 locksmith tools' });
    this.game.hud.toast('LOCKSMITH RUN', `3 tools, 180 seconds, ${PAY.petty} dollars each - follow the amber blip`);
    this.sound('bong_001.ogg');
  }

  private current(): Stall | null { return this.stalls.find((s) => !s.got) ?? null; }

  private buy(s: Stall): void {
    if (this.phase !== 'running' || s.got || this.current() !== s) return;
    if (this.game.player.cash < PAY.petty) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed for the ${s.name}`); this.sound('error_004.ogg'); return; }
    const isLast = this.stalls.every((o) => o === s || o.got);
    if (isLast && this.rival && this.rival.object.visible) {
      const d = Math.hypot(this.game.player.position.x - this.rivalX, this.game.player.position.z - this.rivalZ);
      if (d < 4) { this.game.hud.toast('RIVAL TOO CLOSE', 'Back off the last stall and come back when he turns away'); this.rivalSpeed = 2.4; this.sound('error_004.ogg'); return; }
    }
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'locksmith tool: ' + s.name });
    s.got = true;
    this.sound('bong_001.ogg');
    const left = this.stalls.filter((o) => !o.got).length;
    if (left > 0) {
      const next = this.current();
      this.game.bus.emit('mission', { kind: 'objective', id: 'heist-locksmith', text: `Next: ${next?.name}` });
      this.game.hud.toast('TOOL SECURED', `${s.name} - ${left} to go`);
    } else this.complete();
  }

  private complete(): void {
    this.phase = 'done'; this.cooldown = COOLDOWN; this.completed += 1; this.save();
    this.hideRival();
    const boosted = Math.round(this.firstHeistTake() * 1.2);
    const hooked = this.applyPlannerBonus();
    this.bonusApplied = hooked;
    this.game.bus.emit('mission', { kind: 'pass', id: 'heist-locksmith' });
    this.game.hud.toast('SETUP COMPLETE', hooked ? `Finale reward +20% - up to ${boosted.toLocaleString()} dollars` : `Finale reward +20% (toast only) - up to ${boosted.toLocaleString()} dollars`);
    this.sound('bong_001.ogg', 0.6);
  }

  private fail(reason: string): void {
    if (this.phase !== 'running') return;
    this.phase = 'done'; this.cooldown = COOLDOWN; this.hideRival();
    this.game.bus.emit('mission', { kind: 'fail', id: 'heist-locksmith' });
    this.game.hud.toast('RUN FAILED', reason);
    this.sound('error_004.ogg');
  }

  private showRival(s: Stall): void {
    if (!this.rival) return;
    this.rivalX = s.x + 2.4; this.rivalZ = s.z + 1.6; this.rivalAng = 0;
    this.rival.object.position.set(this.rivalX, 0, this.rivalZ);
    this.rival.object.visible = true;
  }
  private hideRival(): void { if (this.rival) this.rival.object.visible = false; }

  private updateRival(dt: number): void {
    if (!this.rival || !this.rival.object.visible || this.phase !== 'running') return;
    const last = this.stalls[2];
    if (!last || last.got) { this.hideRival(); return; }
    const p = this.game.player.position;
    const pd = Math.hypot(p.x - this.rivalX, p.z - this.rivalZ);
    if (pd < 1.5) { this.fail('The rival caught you at the last stall'); return; }
    if (pd < 11) {
      if (!this.rivalWarned) { this.rivalWarned = true; this.game.hud.toast('RIVAL SPOTTED', 'Keep moving - do not let him reach you'); }
      const dx = p.x - this.rivalX, dz = p.z - this.rivalZ, d = Math.max(0.01, Math.hypot(dx, dz));
      this.rivalX += (dx / d) * this.rivalSpeed * dt; this.rivalZ += (dz / d) * this.rivalSpeed * dt;
      this.rival.object.rotation.y = Math.atan2(dx, dz);
      this.rival.locomote(this.rivalSpeed);
    } else {
      this.rivalAng += dt * 0.55;
      this.rivalX = last.x + Math.cos(this.rivalAng) * 3.2;
      this.rivalZ = last.z + Math.sin(this.rivalAng) * 3.2;
      this.rival.object.rotation.y = Math.atan2(-Math.sin(this.rivalAng), Math.cos(this.rivalAng));
      this.rival.locomote(1.4);
    }
    this.rival.object.position.set(this.rivalX, 0, this.rivalZ);
    this.rival.update(dt);
  }

  update(dt: number): void {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const nearCam = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = nearCam;
    if (!nearCam && this.phase !== 'running') { this.setHud(''); return; }
    if (this.cooldown > 0) this.cooldown -= dt;

    if (this.phase === 'idle' && nearCam) {
      const p = this.game.player.position;
      const near = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
      if (near) {
        this.setHud(`LOCKSMITH RUN - 3 tools, 180 seconds, ${PAY.petty} dollars each - finale reward +20%`);
        (this.game as any).interact?.offer({ id: 'heist-locksmith', x: CX, y: 1, z: CZ, r: 4, priority: 4, label: `Locksmith run - 3 tools for ${PAY.petty * 3} dollars`, act: this.actStart });
      } else this.setHud('');
    } else if (this.phase === 'done') {
      this.setHud(this.cooldown > 0 ? `SETUP COMPLETE - finale reward +20% - next run in ${Math.ceil(this.cooldown)}s` : '');
    }

    if (this.phase !== 'running') { for (const r of this.rings) r.setVisible(false); return; }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.fail('Out of time - the stalls went dark'); return; }
    const cur = this.current();
    if (!cur) return;
    this.blip.x = cur.x; this.blip.z = cur.z;
    this.game.frameBlips.push(this.blip);
    this.rings.forEach((r, i) => {
      const isCur = this.stalls[i] === cur;
      r.setVisible(isCur);
      if (isCur) { const pulse = 2.2 + Math.sin(this.game.time * 5) * 0.3; r.set(cur.x, 0.06, cur.z, pulse); r.setColor(0xffd23f); }
    });
    if (this.stalls.indexOf(cur) === 2 && !cur.got && this.rival && !this.rival.object.visible) this.showRival(cur);
    this.setHud(`LOCKSMITH ${this.stalls.filter((s) => s.got).length}/3 - ${cur.name} - ${Math.ceil(this.timeLeft)}s - ${PAY.petty} dollars`);
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - cur.x) ** 2 + (p.z - cur.z) ** 2 < 16) {
      (this.game as any).interact?.offer({
        id: 'heist-locksmith-tool', x: cur.x, y: 1, z: cur.z, r: 4, priority: 5,
        label: `Buy ${cur.name} - ${PAY.petty} dollars`, act: () => this.buy(cur),
      });
    }
    if (nearCam) this.updateRival(dt);
  }

  debug() {
    return {
      active: this.phase === 'running' || this.phase === 'talking',
      visible: this.group.visible,
      phase: this.phase,
      collected: this.stalls.filter((s) => s.got).length,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      bonusApplied: this.bonusApplied,
      completed: this.completed,
      rivalVisible: this.rival?.object.visible ?? false,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    for (const r of this.rings) { try { r.remove(); } catch { /* already removed */ } }
    this.rings.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).heistSetupLocksmith;
  }
}
