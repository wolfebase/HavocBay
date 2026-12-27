/**
 * S1198 - Rain Mirror Run. Wet-street puddle mirrors around (-94, -190),
 * 15:00-22:00, rain preferred. On foot at the start kiosk for a 4-minute
 * run with 150 heat pre-loaded: step 4 puddle mirrors in order (hold 1 s
 * each, PAY.petty each, +25% while wanted), vanishing into the reflection
 * and bleeding heat. Each step clears one camera scan; a scan that
 * completes every 25 s re-flags you (-10 s, +50 heat). Finish pays
 * PAY.big. Perf: one merged mirror kit, one inst puddle batch, one beam
 * handle, one blip, 1 Hz scan check.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { globalUniforms } from '../render/Gfx';

const CX = -94, CZ = -190;
const RUN_TIME = 240, HOLD = 1, SCAN_PERIOD = 25, FAR = 320, START_R = 6;
const OPEN_H = 15, CLOSE_H = 22;
const MIRRORS: { x: number; z: number; name: string }[] = [
  { x: -94, z: -190, name: 'Kiosk Mirror' },
  { x: -94, z: -134, name: 'North Alley Mirror' },
  { x: -118, z: -192, name: 'West Drain Mirror' },
  { x: -46, z: -218, name: 'East Underpass Mirror' },
];

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  p.push(tint(flat(g), hex));
}

export class RainMirrorRun implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private puddles!: InstBatch;
  private beam: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private disposed = false;
  private visible = false;
  private gy = 0;
  private active = false;
  private stage = 0;
  private timeLeft = RUN_TIME;
  private scanT = SCAN_PERIOD;
  private acc = 0;
  private wins = 0;
  private tmpMat = new THREE.Matrix4();
  private tmpCol = new THREE.Color();

  constructor(private game: Game) {
    (game as any).rainMirrorRun = this;
    this.group.name = 'rain-mirror-run';
    game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = Math.max(0.2, y); } catch { /* fallback */ }
    this.buildKit();
    this.puddles = inst.batch('disc', MIRRORS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.7, 1, 1.7) });
    this.puddles.name = 'rain-mirror-run-puddles';
    this.beam = inst.add('beam', { x: CX, y: this.gy, z: CZ, sx: 1.4, sy: 7, sz: 1.4, color: 0xff4f6a, owner: this.group });
    this.beam.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.finish(false); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'rainmirror', name: 'MIRROR', glyph: 'M', bg: '#1a6a8a',
        rows: () => [
          { t: 'Rain Mirror Run', s: this.active ? `Mirror ${this.stage + 1}/4 - ${Math.ceil(this.timeLeft)} s left` : (this.open() ? (this.raining() ? 'Rain is up - run at the kiosk' : 'Open - dry run, rain preferred') : 'Runs 15:00-22:00'), c: '#ffd23f' },
          { t: 'Step 4 mirrors', s: `Each +${PAY.petty} dollars, finish +${PAY.big} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.visible, stage: this.stage, timeLeft: Math.max(0, Math.round(this.timeLeft)),
      scan: Math.ceil(this.scanT), raining: this.raining(), wins: this.wins, hours: this.open() ? 'open' : 'closed', x: CX, z: CZ };
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private raining(): boolean {
    try {
      const w = (this.game as any).weather;
      if (w && typeof w.cur?.rain === 'number') return w.cur.rain > 0.25;
      if (typeof w?.wet === 'number') return w.wet > 0.4;
    } catch { /* fall through */ }
    try { if (globalUniforms.uWet.value > 0.4) return true; } catch { /* fall through */ }
    try {
      const rm = (this.game as any).rainMirror;
      if (rm && typeof rm.debug === 'function') return rm.debug()?.active === true;
    } catch { /* fall through */ }
    return Math.floor(this.game.time / 480) % 2 === 0; // local rain timer fallback
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private play(path: string, vol = 0.5) {
    (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, this.gy + 2, CZ) });
  }
  private addHeat(h: number) { try { this.game.wanted?.addHeat(h); } catch { /* wanted optional */ } }
  private wanted(): boolean { try { return (this.game.wanted?.level ?? 0) > 0; } catch { return false; } }

  private buildKit() {
    const p: THREE.BufferGeometry[] = [];
    // Start kiosk at CX/CZ: counter, roof, sign pole.
    part(p, new THREE.BoxGeometry(3.4, 1.15, 1.6), 0x274b5a, CX, this.gy + 0.58, CZ);
    part(p, new THREE.BoxGeometry(3.8, 0.12, 2.0), 0x8a4a1a, CX, this.gy + 1.62, CZ);
    part(p, new THREE.CylinderGeometry(0.09, 0.09, 2.6, 8), 0x555c66, CX + 1.3, this.gy + 1.3, CZ - 0.5);
    part(p, new THREE.BoxGeometry(1.5, 0.6, 0.08), 0x22e6ff, CX + 1.3, this.gy + 2.7, CZ - 0.5);
    // One camera pole + tilted mirror frame per mirror.
    for (const m of MIRRORS) {
      part(p, new THREE.CylinderGeometry(0.09, 0.11, 3.1, 8), 0x3a3f46, m.x + 1.6, this.gy + 1.55, m.z + 1.6);
      part(p, new THREE.BoxGeometry(0.55, 0.35, 0.3), 0x15181c, m.x + 1.6, this.gy + 3.1, m.z + 1.6, 0.6);
      part(p, new THREE.BoxGeometry(1.5, 1.1, 0.1), 0x22e6ff, m.x, this.gy + 0.75, m.z, 0.6);
      part(p, new THREE.BoxGeometry(1.7, 1.3, 0.08), 0x11141a, m.x, this.gy + 0.75, m.z - 0.06, 0.6);
      part(p, new THREE.CylinderGeometry(0.07, 0.07, 0.8, 8), 0x3a3f46, m.x, this.gy + 0.4, m.z - 0.1, 0.6);
    }
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 }));
    mesh.name = 'rain-mirror-run-kit';
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private start() {
    const g = this.game;
    if (this.active || g.player.vehicle || g.dead) return;
    if (!this.open()) { g.hud.toast('MIRRORS DARK', 'Rain Mirror Run runs 15:00-22:00'); return; }
    this.active = true; this.stage = 0; this.timeLeft = RUN_TIME; this.scanT = SCAN_PERIOD; this.acc = 0;
    this.addHeat(150);
    g.bus.emit('mission', { kind: 'start', id: 'rain-mirror-run', text: 'Step 4 puddle mirrors before the cameras re-flag you' });
    g.bus.emit('toast', { big: 'MIRROR RUN!', small: `4 mirrors, 4 minutes${this.raining() ? ' - rain is up' : ' - dry streets, rain preferred'} - heat is on you` });
    this.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
  }

  private stepMirror() {
    const g = this.game;
    if (!this.active || this.stage >= MIRRORS.length) return;
    const i = this.stage;
    const bonus = this.wanted();
    const pay = bonus ? Math.round(PAY.petty * 1.25) : PAY.petty;
    g.bus.emit('cash', { amount: pay, reason: 'puddle mirror step' });
    this.addHeat(-25); // vanish into the reflection
    this.scanT = SCAN_PERIOD; // each step clears one camera scan
    this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.55);
    this.stage++;
    if (this.stage >= MIRRORS.length) { this.finish(true); return; }
    g.bus.emit('toast', { big: `MIRROR ${i + 1} VANISHED!`, small: `+${pay} dollars${bonus ? ' (wanted bonus)' : ''} - next: ${MIRRORS[this.stage].name}, scan cleared` });
  }

  private finish(ok: boolean) {
    const g = this.game;
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    this.beam?.setVisible(false);
    if (ok) {
      this.wins++;
      g.bus.emit('cash', { amount: PAY.big, reason: 'rain mirror run complete' });
      this.addHeat(-100);
      g.bus.emit('mission', { kind: 'pass', id: 'rain-mirror-run', text: 'All 4 mirrors vanished - heat bled off' });
      g.bus.emit('toast', { big: 'ALL MIRRORS VANISHED!', small: `Cameras lost you - +${PAY.big} dollars` });
      this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    } else {
      g.bus.emit('mission', { kind: 'fail', id: 'rain-mirror-run' });
      g.bus.emit('toast', { big: 'RUN FAILED', small: 'The cameras kept the footage - try again 15:00-22:00' });
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    if (camDist > FAR && !this.active) {
      this.visible = false; this.group.visible = false; this.setHud('');
      return;
    }
    this.visible = true; this.group.visible = true;
    const rain = this.raining();
    const p = this.game.player;

    if (!this.active) {
      this.beam?.setVisible(false);
      this.puddles.visible = rain && this.open();
      if (this.open() && rain) this.refreshPuddles(this.game.time, -1);
      if (!this.open()) {
        this.setHud(camDist < 260 ? 'RAIN MIRROR RUN - mirrors run 15:00-22:00' : '');
        if (camDist < 260) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#7d9db0'; this.game.frameBlips.push(this.blip); }
        return;
      }
      if (!p.vehicle && !this.game.dead && Math.hypot(p.position.x - CX, p.position.z - CZ) < START_R) {
        (this.game as any).interact?.offer({
          id: 'rain-mirror-run-start', x: CX, y: this.gy + 1, z: CZ, r: START_R, priority: 4,
          label: `Step the puddle mirrors - 4 mirrors, finish +${PAY.big} dollars`,
          act: () => this.start(),
        });
        this.setHud(`RAIN MIRROR RUN - 4 mirrors, each +${PAY.petty} dollars, finish +${PAY.big} dollars${rain ? ' - rain is up' : ' - dry, rain preferred'}`);
      } else {
        this.setHud('');
        if (camDist < 260) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.game.frameBlips.push(this.blip); }
      }
      return;
    }

    // Active run.
    const g = this.game;
    if (g.dead || p.vehicle) { this.finish(false); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.finish(false); return; }
    // 1 Hz camera-scan check.
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      this.scanT -= 1;
      if (this.scanT <= 0) {
        this.scanT = SCAN_PERIOD;
        this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.addHeat(50);
        this.play('/assets/audio/kenney-impact-sounds/impactGeneric_light_001.ogg', 0.5);
        g.bus.emit('toast', { big: 'CAMERA RE-FLAGGED YOU!', small: 'A scan finished - 10 seconds lost, +50 heat' });
        if (this.timeLeft <= 0) { this.timeLeft = 0; this.finish(false); return; }
      }
    }
    const cur = MIRRORS[this.stage];
    this.blip.x = cur.x; this.blip.z = cur.z; this.blip.color = '#22e6ff';
    g.frameBlips.push(this.blip);
    this.puddles.visible = true;
    this.refreshPuddles(g.time, this.stage);
    if (this.beam) {
      this.beam.set(cur.x, this.gy, cur.z, 1 + Math.sin(g.time * 4) * 0.15);
      this.beam.setColor(this.scanT <= 6 ? 0xff2244 : 0xff4f6a);
      this.beam.setVisible(true);
    }
    if (!p.vehicle && Math.hypot(p.position.x - cur.x, p.position.z - cur.z) < 3.5) {
      (g as any).interact?.offer({
        id: 'rain-mirror-run-step', x: cur.x, y: this.gy + 1, z: cur.z, r: 3.5, priority: 5, hold: HOLD,
        label: `Step ${cur.name} ${this.stage + 1}/4 - hold, vanish +${PAY.petty} dollars`,
        act: () => this.stepMirror(),
      });
    }
    const mins = Math.floor(this.timeLeft / 60), secs = Math.ceil(this.timeLeft % 60);
    this.setHud(`MIRROR RUN ${mins}:${String(secs).padStart(2, '0')} - ${cur.name} ${this.stage + 1}/4 - scan ${Math.ceil(this.scanT)}s${this.wanted() ? ' - wanted +25%' : ''}${rain ? ' - rain' : ''}`);
  }

  private refreshPuddles(t: number, next: number) {
    for (let i = 0; i < MIRRORS.length; i++) {
      const done = next >= 0 && i < next;
      const s = done ? 0.35 : i === next ? 1 + Math.sin(t * 4) * 0.12 : 0.85;
      this.tmpMat.makeScale(s, 1, s);
      this.tmpMat.setPosition(MIRRORS[i].x, this.gy + 0.06, MIRRORS[i].z);
      this.puddles.setMatrixAt(i, this.tmpMat);
      this.puddles.setColorAt(i, this.tmpCol.setHex(done ? 0x2fae5a : i === next ? 0xffd23f : 0x4d8fc0));
    }
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.puddles?.dispose();
    this.beam?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    delete (this.game as any).rainMirrorRun;
  }
}
