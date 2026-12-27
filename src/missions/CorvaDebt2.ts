import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const HOME = { x: -287, z: -205 };
const TIME_LIMIT = 300;
const NEAR = 320;
const SAVE_KEY = 'havocbay-corva-debt-2';
const STOPS: { x: number; z: number; label: string }[] = [
  { x: -287, z: -164, label: 'Tide & Spin back door' },
  { x: -257.5, z: -176, label: 'Crate stack by the crane rail' },
  { x: -316.5, z: -178, label: 'Fish stall ledger tin' },
  { x: -287, z: -228, label: 'Laundromat meter box' },
];

export class CorvaDebt2 implements System {
  static anchor = { x: HOME.x, z: HOME.z, r: 80 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: HOME.x, z: HOME.z, color: '#c86bff', size: 9 };
  private disposed = false;
  private talking = false;
  private active = false;
  private idx = 0;
  private left = TIME_LIMIT;
  private ledger = 0;
  private overheard = false;
  private rival = false;
  private rivalLeft = 0;
  private wrenUnlocked = false;
  private doneCount = 0;
  private bizName = 'Rust Docks laundromat';
  private ped: CharacterModel;
  private pedMode: 'hidden' | 'corva' | 'rival' = 'hidden';
  private pedX = HOME.x; private pedZ = HOME.z;

  constructor(private game: Game) {
    (game as any).corvaDebt2 = this;
    this.group.name = 'corva-debt-2';
    game.gfx.scene.add(this.group);
    this.load();
    try {
      const defs = (game as any).businesses?.defs as { id?: string; name?: string }[] | undefined;
      const laund = defs?.find((d) => d.id === 'laundromat');
      if (laund?.name) this.bizName = laund.name;
    } catch { /* businesses optional: fallback spot still works */ }
    this.build();
    this.ring = inst.add('ring', { x: HOME.x, y: 0.05, z: HOME.z, scale: 2.4, color: 0xc86bff, owner: this.group });
    this.ped = new CharacterModel(MODELS.woman);
    this.ped.applyLook(randomLook('worker', true, () => 0.31));
    this.ped.whenReady.then(() => this.ped.play('idle', 0)).catch(() => {});
    this.ped.object.visible = false;
    this.group.add(this.ped.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#e2c8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.registerPhone();
    game.bus.on('playerDied', () => { if (!this.disposed) this.abort(); });
    this.setHud(this.wrenUnlocked ? 'WREN WHISPER HEARD - Silas Wren owes you a look-in' : '');
  }

  busy() { return this.talking || this.active; }
  debug() { return { active: this.busy(), visible: this.group.visible, idx: this.idx, left: Math.ceil(this.active ? this.left : 0), ledger: this.ledger, overheard: this.overheard, rival: this.rival, wrenUnlocked: this.wrenUnlocked, done: this.doneCount, contact: 'corva' }; }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}');
      this.wrenUnlocked = s.wrenUnlocked === true;
      this.doneCount = Math.max(0, Number(s.done) || 0);
      this.ledger = this.wrenUnlocked ? Math.max(0, Number(s.ledger) || 0) : 0;
    } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ wrenUnlocked: this.wrenUnlocked, done: this.doneCount, ledger: this.ledger })); } catch { /* private mode */ }
  }
  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    phone.registerApp({
      key: 'corva-debt-2', name: 'CORVA II', glyph: 'C', bg: '#6a2d8f',
      rows: () => [
        { t: 'Mama Corva - Wren whisper', s: this.active ? `Stop ${this.idx + 1}/4 - ${Math.ceil(this.left)}s` : this.wrenUnlocked ? 'Whisper heard - Wren-side errand unlocked' : 'Talk at the Rust Docks laundromat', c: '#c86bff' },
        { t: this.bizName, s: `${HOME.x}, ${HOME.z} - follow the purple blip`, act: () => { (this.game as any).waypoint = { x: HOME.x, z: HOME.z }; } },
      ],
    });
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) => {
      const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
      g.translate(x, y, z);
      const c = new THREE.Color(hex); const n = g.attributes.position.count; const a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      parts.push(g);
    };
    box(HOME.x, 0.55, HOME.z, 6, 1.1, 2.2, 0x2e8f9e);
    box(HOME.x, 1.45, HOME.z, 7, 0.25, 3, 0x7a4a2a);
    box(HOME.x - 3.4, 1.6, HOME.z, 0.2, 3.2, 0.2, 0x6a4a2a);
    box(HOME.x + 3.4, 1.6, HOME.z, 0.2, 3.2, 0.2, 0x6a4a2a);
    box(HOME.x, 3.3, HOME.z, 7.4, 0.3, 3.4, 0xc86bff);
    box(HOME.x, 2.55, HOME.z + 1.6, 5.6, 0.6, 0.15, 0x2a1a3a);
    box(HOME.x - 1.6, 2.55, HOME.z + 1.6, 1.4, 0.35, 0.2, 0xffd23f);
    box(HOME.x + 1.6, 2.55, HOME.z + 1.6, 1.4, 0.35, 0.2, 0xffd23f);
    box(HOME.x - 5, 0.4, HOME.z + 2, 1.2, 0.8, 1.2, 0xb8a888);
    box(HOME.x + 5, 0.4, HOME.z + 2, 1.2, 0.8, 1.2, 0x8a7a5e);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.name = 'corva-debt-2-laundromat';
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private masked(): boolean {
    try {
      const w = this.game.feature<{ isMasked?: () => boolean }>('WardrobeMasks');
      if (w && typeof w.isMasked === 'function') return w.isMasked();
    } catch { /* fall through */ }
    return (this.game as any).wardrobeMasks?.isMasked?.() === true;
  }
  private rate(): number { return this.masked() ? 1.1 : 1; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }
  private showPed(mode: 'corva' | 'rival', x: number, z: number) {
    this.pedMode = mode; this.pedX = x; this.pedZ = z;
    if (mode === 'corva') this.ped.applyLook(randomLook('worker', true, () => 0.31));
    else this.ped.applyLook(randomLook('gang', false, () => 0.57));
    this.ped.object.visible = true;
    this.ped.object.position.set(x, 0, z);
    this.ped.object.rotation.y = Math.PI;
    this.ped.whenReady.then(() => this.ped.play('idle', 0)).catch(() => {});
  }
  private hidePed() { this.pedMode = 'hidden'; this.ped.object.visible = false; }

  private async intro() {
    if (this.talking || this.active) return;
    this.talking = true;
    this.showPed('corva', HOME.x + 1.2, HOME.z + 2.6);
    const m = this.masked();
    const pick = await (this.game as any).dialogue?.play([
      { who: 'corva', text: 'Back from the ferry, and already owing me rent on time. The machines eat coins, kid. People eat debts.' },
      { who: 'player', text: 'Work, Mama. What is the job?', choice: [{ label: 'Four errands, five minutes', value: 'yes' }, { label: 'Not today', value: 'no' }] },
      { who: 'corva', text: 'Four stops, in order. Hold on each one and settle it. Petty cash each, the ledger keeps score, and the clock keeps us honest.' },
      { who: 'wren', text: '...psst. Silas Wren. If Corva counts every tin twice, count her once for me. One clean look at the ledger and I owe you a favour. No names. Just a whisper.' },
      { who: 'corva', text: m ? 'You wear a mask, so people talk less. I will pay a little extra for quiet hands.' : 'Run clean and I pay clean. Go - stop one is the back door.' },
    ], { at: { x: HOME.x, y: 0, z: HOME.z }, lookAt: { x: HOME.x, y: 1, z: HOME.z + 4 }, letterbox: true });
    this.talking = false;
    if (this.disposed) return;
    this.hidePed();
    if (pick === 'no') { this.game.hud.toast('NO DEAL YET', 'Mama Corva keeps the ledger open.'); return; }
    this.active = true; this.idx = 0; this.left = TIME_LIMIT; this.ledger = 0; this.overheard = false; this.rival = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'corva-debt-2', text: 'Four errands for Mama Corva - hear the Wren whisper' });
    this.game.hud.toast('FOUR STOPS', `Settle each in order - ${TIME_LIMIT} seconds - follow the purple blip`);
    (this.game as any).missions?.bark('corva', 'Four stops, five minutes. The whisper was free - the work is not.');
    (this.game as any).missions?.bark('wren', 'Psst. One look at Corva ledger and Silas Wren owes you.');
  }

  private settle() {
    if (!this.active) return;
    const pay = Math.round(PAY.petty * this.rate());
    this.game.bus.emit('cash', { amount: pay, reason: 'Corva errand settle' });
    this.ledger += pay;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
    this.idx++;
    if (this.idx >= STOPS.length) { this.finish(true); return; }
    this.game.hud.toast(`SETTLED ${this.idx}/4`, `+${pay} dollars - ledger ${this.ledger} dollars - next: ${STOPS[this.idx].label}`);
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false; this.rival = false; this.hidePed();
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'corva-debt-2' });
      this.game.hud.toast('ERRANDS LOST', 'The loads sat in the sun. Mama Corva will re-open the ledger.');
      this.setHud(this.wrenUnlocked ? 'WREN WHISPER HEARD - Silas Wren owes you a look-in' : '');
      return;
    }
    const jobPay = Math.round(PAY.job * this.rate());
    this.game.bus.emit('cash', { amount: jobPay, reason: 'Corva Debts II complete' });
    this.ledger += jobPay;
    this.doneCount++; this.wrenUnlocked = true;
    (this.game as any).wrenErrandUnlocked = true;
    this.save();
    this.game.bus.emit('mission', { kind: 'pass', id: 'corva-debt-2' });
    this.game.hud.toast('LEDGER SETTLED', `+${jobPay} dollars - Wren-side errand unlocked`);
    (this.game as any).missions?.bark('wren', 'Whisper kept. Silas Wren has work for you now - docks side.');
    this.setHud('WREN WHISPER HEARD - Silas Wren owes you a look-in');
  }

  private abort() { if (this.talking) this.talking = false; if (this.active) this.finish(false); this.hidePed(); }

  private offer(id: string, x: number, z: number, r: number, label: string, act: () => void, hold?: number) {
    (this.game as any).interact?.offer({ id, x, y: 1, z, r, priority: 5, label, act, ...(hold ? { hold } : {}) });
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - HOME.x, cam.z - HOME.z) > NEAR;
    this.group.visible = !camFar || this.busy();
    if (camFar && !this.busy()) { this.setHud(this.wrenUnlocked ? 'WREN WHISPER HEARD - Silas Wren owes you a look-in' : ''); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead && !this.talking;
    if (!this.active && !this.talking && onFoot && this.dist(HOME.x, HOME.z) < 6) {
      this.ring.set(HOME.x, 0.05, HOME.z, 2.4 + Math.sin(this.game.time * 3) * 0.2);
      this.offer('corva-debt-2-intro', HOME.x, HOME.z, 6, this.wrenUnlocked ? 'Run Corva errands again - 4 stops' : `Talk to Mama Corva - 4 errands, ${PAY.petty} dollars each`, () => { void this.intro(); });
    }
    if (this.pedMode !== 'hidden') this.ped.update(dt);
    if (!this.active) return;

    this.left -= dt;
    if (this.left <= 0) { this.finish(false); return; }
    const stop = STOPS[this.idx];
    if (!stop) { this.finish(true); return; }
    this.blip.x = this.rival ? this.pedX : stop.x; this.blip.z = this.rival ? this.pedZ : stop.z;
    this.game.frameBlips.push(this.blip);
    this.ring.set(stop.x, 0.05, stop.z, 2.2 + Math.sin(this.game.time * 4) * 0.2);

    // Rival overhears once, at the second stop.
    if (!this.overheard && this.idx === 1 && !this.rival && onFoot && this.dist(stop.x, stop.z) < 6) {
      this.rival = true; this.rivalLeft = 8;
      this.showPed('rival', stop.x + 2.5, stop.z + 2);
      this.game.hud.toast('OVERHEARD', 'A rival heard the whisper - keep talking for 1 second');
    }
    if (this.rival) {
      this.rivalLeft -= dt;
      this.offer('corva-debt-2-hush', this.pedX, this.pedZ, 6, 'Keep talking - hush the rival', () => {
        if (!this.rival) return;
        this.rival = false; this.overheard = true; this.hidePed();
        this.game.hud.toast('TALK KEPT', 'The rival walks off. The whisper stays yours.');
      }, 1);
      if (this.rivalLeft <= 0) {
        this.rival = false; this.overheard = true; this.hidePed();
        this.left = Math.max(0, this.left - 10);
        this.game.hud.toast('WHISPER LOST', 'The rival ran - 10 seconds gone');
      }
      this.setHud(`CORVA ${this.idx + 1}/4 - ${stop.label} - ${Math.ceil(this.left)}s - hush the rival!`);
      return;
    }

    if (onFoot && this.dist(stop.x, stop.z) < 5) {
      const pay = Math.round(PAY.petty * this.rate());
      this.offer('corva-debt-2-stop', stop.x, stop.z, 5, `Settle ${this.idx + 1}/4 - ${stop.label} - ${pay} dollars`, () => this.settle(), 2);
    }
    this.setHud(`CORVA ${this.idx + 1}/4 - ${stop.label} - ${Math.ceil(this.left)}s - ledger ${this.ledger} dollars`);
  }

  dispose() {
    this.disposed = true;
    this.abort();
    this.ring?.remove();
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).corvaDebt2;
    delete (this.game as any).wrenErrandUnlocked;
  }
}
