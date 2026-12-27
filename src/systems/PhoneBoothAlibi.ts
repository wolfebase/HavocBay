import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -205, CZ = 421;
const NEAR = 300;
const DURATION = 90;
const CHECK_AT = 30;
const RECHECK_IN = 20;
const CHECK_R = 8;
const RETURN_R = 6;
const OPEN_H = 19, CLOSE_H = 24;
const ACCENT = 0x2fd8ff;

// Sidewalk spots 11 m off a road line (z = 421 is 11 m off the z = 410 street).
const SAFE_SPOTS: readonly (readonly [number, number])[] = [
  [-153, 421], [-257, 421], [-205, 503], [-153, 503], [-257, 503], [-123, 421],
];

type Phase = 'idle' | 'to-check' | 'to-return' | 'done';

export class PhoneBoothAlibi implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8ff', size: 9 };
  private ringBooth!: InstHandle;
  private ringSafe!: InstHandle;
  private beamSafe!: InstHandle;
  private glowMat: THREE.MeshStandardMaterial;
  private phoneLight: THREE.Mesh;

  private phase: Phase = 'idle';
  private remaining = 0;
  private elapsed = 0;
  private checksDone = 0;
  private nextCheckAt = 0;
  private safeX = CX;
  private safeZ = CZ;
  private filed = 0;
  private cleared = 0;
  private acc = 0;
  private lastShownSec = -1;

  constructor(private game: Game) {
    (game as any).phoneBoothAlibi = this;
    this.group.name = 'phone-booth-alibi';
    game.gfx.scene.add(this.group);
    this.glowMat = mats.unique({ color: 0x113340, emissive: ACCENT, emissiveIntensity: 0.9, roughness: 0.4 });
    this.phoneLight = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.55, 0.1), this.glowMat);
    this.build();
    this.makeHud();
    this.load();
    this.registerPhone();
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    props.add(this.group, 'desk', { x: CX + 4, z: CZ + 2, rotY: Math.PI, text: 'ALIBI FILES', color: ACCENT });
    props.add(this.group, 'lamp', { x: CX - 7, z: CZ - 1 });
    props.add(this.group, 'crates', { x: CX + 5.5, z: CZ + 3.5, rotY: 0.3, color: 0x8a6a40 });
    props.add(this.group, 'neon', { x: CX - 1, y: 4.2, z: CZ + 3.4, rotY: Math.PI, text: 'ALIBI', color: ACCENT });
    props.add(this.group, 'bench', { x: CX - 3, z: CZ + 3.2, rotY: Math.PI });
    props.add(this.group, 'barrels', { x: CX + 7.5, z: CZ - 2, rotY: 0.2, color: 0x2a6fd8 });
    this.buildBooth();
    this.ringBooth = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.2, color: ACCENT, owner: this.group });
    this.ringSafe = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0xffd23f, owner: this.group, visible: false });
    this.beamSafe = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.6, sy: 26, sz: 1.6, color: 0xffd23f, owner: this.group, visible: false });
    this.phoneLight.position.set(CX - 0.55, 1.55, CZ + 0.55);
    this.group.add(this.phoneLight);
  }

  private buildBooth() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      const n = g.attributes.position.count;
      const col = new Float32Array(n * 3);
      const c = new THREE.Color(hex);
      for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.translate(x, y, z);
      parts.push(g);
    };
    add(0.12, 2.5, 0.12, CX - 1, 1.25, CZ - 1, 0x24404d);
    add(0.12, 2.5, 0.12, CX + 1, 1.25, CZ - 1, 0x24404d);
    add(0.12, 2.5, 0.12, CX - 1, 1.25, CZ + 1, 0x24404d);
    add(0.12, 2.5, 0.12, CX + 1, 1.25, CZ + 1, 0x24404d);
    add(2.5, 0.18, 2.5, CX, 2.6, CZ, 0x24404d);
    add(2.3, 0.5, 2.3, CX, 0.25, CZ, 0x16262e);
    add(2.3, 0.9, 0.1, CX, 1.15, CZ - 1, 0x2a4a58);
    add(2.3, 0.9, 0.1, CX, 1.15, CZ + 1, 0x2a4a58);
    add(0.1, 0.9, 2.3, CX - 1, 1.15, CZ, 0x2a4a58);
    add(0.1, 0.9, 2.3, CX + 1, 1.15, CZ, 0x2a4a58);
    add(0.5, 1.1, 0.4, CX, 1.05, CZ, 0x3a2e22);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private makeHud() {
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8ecff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private load() {
    try { const s = JSON.parse(localStorage.getItem('havocbay-phone-booth-alibi') ?? '{}'); this.filed = Number(s.filed) || 0; this.cleared = Number(s.cleared) || 0; } catch { /* first run */ }
  }

  private save() {
    try { localStorage.setItem('havocbay-phone-booth-alibi', JSON.stringify({ filed: this.filed, cleared: this.cleared })); } catch { /* private mode */ }
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    try {
      phone.registerApp({
        key: 'phonebooth-alibi', name: 'ALIBI', glyph: 'A', bg: '#123f4d',
        rows: () => [
          { t: 'Phone Booth Alibi', s: this.phase === 'idle' ? `Open ${OPEN_H}:00-${CLOSE_H}:00` : `${this.phase} - ${Math.max(0, Math.ceil(this.remaining))}s left`, c: '#2fd8ff' },
          { t: this.phase === 'idle' ? 'File an alibi' : 'Return to the booth', s: this.phase === 'idle' ? `${PAY.job} dollars if clean` : 'Run the clock', act: () => { if (this.phase === 'idle') this.start(); else this.stop(); } },
        ],
      });
    } catch { /* phone tier unavailable */ }
  }

  private addHeat(h: number) {
    try { const w = (this.game as any).wanted ?? this.game.wanted; if (w && typeof w.addHeat === 'function') w.addHeat(h); } catch { /* wanted is a bonus */ }
  }

  private open() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private onFoot() {
    return !this.game.player.vehicle && !this.game.dead;
  }

  private pickSafe() {
    for (let i = 0; i < SAFE_SPOTS.length; i++) {
      const s = SAFE_SPOTS[(this.filed + i) % SAFE_SPOTS.length];
      if ((s[0] - CX) ** 2 + (s[1] - CZ) ** 2 > 45 * 45) { this.safeX = s[0]; this.safeZ = s[1]; return; }
    }
    this.safeX = SAFE_SPOTS[0][0]; this.safeZ = SAFE_SPOTS[0][1];
  }

  async requestAlibi() {
    if (this.phase !== 'idle' || !this.open()) return;
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      try {
        const pick = await dlg.play([
          { who: 'Switchboard', text: 'Alibi service. We pin you somewhere else, on record. Cops check the spot. Be back at the booth before the clock dies.' },
          { who: 'player', text: 'Pin it.', choice: [{ label: 'File the call', value: 'yes' }, { label: 'Not now', value: 'no' }] },
        ]);
        if (this.disposed || pick !== 'yes') return;
      } catch { /* dialogue optional: file anyway */ }
    }
    this.start();
  }

  start() {
    if (this.disposed || this.phase !== 'idle' || !this.open()) return;
    this.pickSafe();
    this.phase = 'to-check';
    this.elapsed = 0;
    this.remaining = DURATION;
    this.checksDone = 0;
    this.nextCheckAt = CHECK_AT;
    this.filed++;
    this.save();
    this.ringSafe.set(this.safeX, 0.05, this.safeZ, 3);
    this.beamSafe.set(this.safeX, 0, this.safeZ, 1);
    this.ringSafe.setVisible(true); this.beamSafe.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'phone-booth-alibi', text: 'Alibi filed - reach the blipped spot' });
    this.game.hud.toast('ALIBI FILED', `You were somewhere else. Cops check in ${CHECK_AT}s.`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    this.lastShownSec = -1;
  }

  stop() {
    if (this.phase === 'idle') return;
    this.phase = 'idle';
    this.ringSafe.setVisible(false); this.beamSafe.setVisible(false);
    this.setHud('');
    this.lastShownSec = -1;
  }

  cancel() { this.stop(); }

  busy() { return this.phase !== 'idle'; }

  private playerNear(x: number, z: number, r: number) {
    const p = this.game.player.position;
    return (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;
  }

  private doCheck() {
    if (this.phase === 'to-check' && this.elapsed >= this.nextCheckAt) {
      if (this.playerNear(this.safeX, this.safeZ, CHECK_R)) {
        this.phase = 'to-return';
        this.game.hud.toast('COP CHECK PASSED', 'On record at the safe spot. Run back to the booth!');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45 });
      } else {
        this.checksDone++;
        this.remaining = Math.max(0, this.remaining - 10);
        this.addHeat(15);
        this.game.hud.toast('CHECK MISSED', '-10 seconds and +15 heat. Get to the blip!');
        if (this.checksDone >= 2) { this.game.hud.toast('ALIBI BUSTED', 'The story fell apart'); this.game.bus.emit('mission', { kind: 'fail', id: 'phone-booth-alibi' }); this.stop(); return; }
        this.nextCheckAt = this.elapsed + RECHECK_IN;
      }
    }
  }

  private succeed() {
    this.phase = 'done';
    this.cleared++;
    this.save();
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'alibi cleared' });
    this.addHeat(-20);
    this.game.hud.toast('ALIBI HOLDS', `+${PAY.job} dollars - 20 heat wiped`);
    this.game.bus.emit('mission', { kind: 'pass', id: 'phone-booth-alibi' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    this.stop();
  }

  private expire() {
    this.game.hud.toast('ALIBI EXPIRED', 'The clock ran out - story blown');
    this.game.bus.emit('mission', { kind: 'fail', id: 'phone-booth-alibi' });
    this.stop();
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (this.ringBooth) this.ringBooth.setVisible(near);
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const active = this.phase !== 'idle';
    this.glowMat.emissiveIntensity = active ? 1.6 + Math.sin(this.game.time * 6) * 0.6 : 0.9;

    if (active) {
      this.elapsed += d;
      this.remaining = Math.max(0, this.remaining - d);
      this.acc += d;
      if (this.acc >= 1) {
        this.acc -= 1;
        this.doCheck();
        if (this.phase === 'to-return' && this.playerNear(CX, CZ, RETURN_R) && !this.game.player.vehicle) this.succeed();
        else if (this.remaining <= 0 && this.phase !== 'idle') this.expire();
      }
      const sec = Math.ceil(this.remaining);
      if (sec !== this.lastShownSec) {
        this.lastShownSec = sec;
        if (this.phase === 'to-check') this.setHud(`ALIBI - reach the safe spot - check in ${Math.max(0, Math.ceil(this.nextCheckAt - this.elapsed))}s - ${sec}s left`);
        else if (this.phase === 'to-return') this.setHud(`ALIBI - return to the booth - ${sec}s left`);
      }
      this.blip.x = this.phase === 'to-return' ? CX : this.safeX;
      this.blip.z = this.phase === 'to-return' ? CZ : this.safeZ;
      this.blip.color = this.phase === 'to-return' ? '#2fd8ff' : '#ffd23f';
      this.game.frameBlips.push(this.blip);
      return;
    }

    this.setHud('');
    if (this.open() && this.onFoot() && this.playerNear(CX, CZ, 4)) {
      (this.game as any).interact?.offer({
        id: 'phone-booth-alibi', x: CX, y: 1, z: CZ, r: 4, priority: 3,
        label: `File an alibi - ${PAY.job} dollars if clean`,
        act: () => void this.requestAlibi(),
      });
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#2fd8ff';
      this.game.frameBlips.push(this.blip);
    }
  }

  debug() {
    return {
      active: this.phase !== 'idle',
      visible: this.group.visible,
      phase: this.phase,
      remaining: Math.round(this.remaining),
      safeX: this.safeX,
      safeZ: this.safeZ,
      filed: this.filed,
      cleared: this.cleared,
      open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.hud?.remove();
    this.hud = null;
    this.ringBooth.remove();
    this.ringSafe.remove();
    this.beamSafe.remove();
    this.phoneLight.geometry.dispose();
    this.glowMat.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).phoneBoothAlibi;
  }
}
