import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// Bell Tower Ear on the north ridge field: the fun is pitch you cannot see.
// Four bells, four tones (deep, low-mid, high-mid, bright) hung in a shuffled
// order. A round starts with the tower playing a 4-tone call; ring the bells
// in the order you heard it. A wrong bell makes the tower answer louder and
// drowns the next tone; ringing while an echo is still ringing drowns it too.
// 4 bells in order in 4 minutes pays PAY.gig.
const CX = 800, CZ = -1028;         // tower
const PX = 812, PZ = -1028;         // stall, 12 m east of the tower (interact point)
const NEAR = 300;
const OPEN_H = 10, CLOSE_H = 20;
const ROUND_T = 240, NEED = 4, PENALTY = 10;
const BELLS = 4;
const FREQ = [196, 262, 330, 392];  // deep, low-mid, high-mid, bright
const PITCH_NAME = ['deep', 'low-mid', 'high-mid', 'bright'];

const _col = new THREE.Color();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = geo.attributes.position.count;
  const c = new Float32Array(n * 3); _col.setHex(hex);
  for (let i = 0; i < n; i++) { c[i * 3] = _col.r; c[i * 3 + 1] = _col.g; c[i * 3 + 2] = _col.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return geo;
}

function shuffled(n: number): number[] {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

interface BellSlot { pivot: THREE.Group; mat: THREE.MeshStandardMaterial; swing: number; x: number; z: number }

export class BellTowerEar implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = 4;                    // ground height at the tower
  private bells: BellSlot[] = [];
  private pitchOfStation: number[];  // fixed shuffle: station order != pitch order
  private ring: InstHandle;
  private blip: Blip = { x: PX, z: PZ, color: '#ffd23f', size: 1.2 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  // run state
  private running = false;
  private phase: 'call' | 'ring' = 'ring';
  private seq: number[] = [];        // pitch indices in call order
  private progress = 0;
  private left = ROUND_T;
  private callQueue: number[] = [];  // pitches still to play in the call
  private callT = 0;
  private callStep = 0;
  private echoT = 0;                 // seconds until the last echo has died

  constructor(private game: Game) {
    (game as any).bellTowerEar = this;
    this.group.name = 'bell-tower-ear';
    this.game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* ridge fallback */ }
    this.pitchOfStation = shuffled(BELLS);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ + 5, scale: 4.5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud unavailable */ }
    game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.stop(false); });
  }

  private build() {
    const gy = this.gy, parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.rotateY(ry); g.translate(x, y, z); parts.push(tint(g, hex));
    };
    const cyl = (x: number, y: number, z: number, rTop: number, rBot: number, h: number, hex: number, seg = 10) => {
      const g = new THREE.CylinderGeometry(rTop, rBot, h, seg).toNonIndexed(); g.translate(x, y, z); parts.push(tint(g, hex));
    };
    // stone tower: tapered shaft, belfry with open arches, pyramidal cap
    cyl(CX, gy + 4.6, CZ, 2.1, 2.8, 9.2, 0x9a948a, 12);
    cyl(CX, gy + 9.4, CZ, 2.7, 2.3, 0.7, 0x6e6a62, 12);
    box(CX, gy + 10.7, CZ - 1.35, 5.4, 2.6, 0.5, 0x8a7a5e);          // back belfry wall
    box(CX, gy + 10.7, CZ + 1.35, 5.4, 2.6, 0.5, 0x8a7a5e);          // front belfry wall
    box(CX - 2.65, gy + 10.7, CZ, 0.5, 2.6, 3.2, 0x8a7a5e);          // side walls
    box(CX + 2.65, gy + 10.7, CZ, 0.5, 2.6, 3.2, 0x8a7a5e);
    box(CX, gy + 12.15, CZ, 5.8, 0.45, 3.6, 0x5a4a34);              // belfry deck
    const roof = new THREE.ConeGeometry(4.1, 2.4, 4).toNonIndexed();
    roof.rotateY(Math.PI / 4); roof.scale(1, 1, 0.72); roof.translate(CX, gy + 13.6, CZ); parts.push(tint(roof, 0x7a3d2c));
    const finial = new THREE.SphereGeometry(0.28, 8, 6).toNonIndexed();
    finial.translate(CX, gy + 15.1, CZ); parts.push(tint(finial, 0xffd23f));
    box(CX, gy + 1.2, CZ + 2.85, 1.4, 2.4, 0.15, 0x2c2118);         // door
    // four rope posts in front of the tower, one rope each up to the belfry
    for (let i = 0; i < BELLS; i++) {
      const sx = CX - 3.3 + i * 2.2;
      cyl(sx, gy + 1.1, CZ + 4.5, 0.14, 0.18, 2.2, 0x6b4e2e, 8);
      box(sx, gy + 2.3, CZ + 4.5, 0.5, 0.12, 0.5, 0x8a6a42);
      const rope = new THREE.BoxGeometry(0.05, 8.2, 0.05).toNonIndexed();
      rope.translate(sx, gy + 6.6, CZ + 4.5 - (i * 2.2 - 3.3) * 0.18); parts.push(tint(rope, 0xd8c9a8));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // bells: one shared bell shape, one unique material each so a ring can flash
    const bg = new THREE.CylinderGeometry(0.34, 0.58, 0.95, 12).toNonIndexed();
    bg.translate(0, -0.48, 0);
    const lip = new THREE.TorusGeometry(0.56, 0.09, 8, 14).toNonIndexed();
    lip.rotateX(Math.PI / 2); lip.translate(0, -0.95, 0);
    const bellGeo = mergeGeometries([bg, lip], false) ?? bg;
    for (let i = 0; i < BELLS; i++) {
      const pivot = new THREE.Group();
      pivot.position.set(CX - 2.1 + i * 1.4, gy + 11.9, CZ + 0.55);
      const mat = mats.unique({ color: 0xc99a3f, roughness: 0.35, metalness: 0.85, emissive: 0xff9a3d, emissiveIntensity: 0 });
      const bell = new THREE.Mesh(bellGeo, mat);
      bell.castShadow = false;
      pivot.add(bell);
      this.group.add(pivot);
      this.bells.push({ pivot, mat, swing: 0, x: CX - 3.3 + i * 2.2, z: CZ + 4.5 });
    }
    // dressing at the stall, 12 m off the ridge track
    props.add(this.group, 'stall', { x: PX, y: gy, z: PZ, rotY: -Math.PI / 2, text: 'BELLS BY EAR', color: 0xffd23f });
    props.add(this.group, 'neon', { x: PX, y: gy + 3.6, z: PZ - 1.6, rotY: -Math.PI / 2, text: 'BELLS', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: PX - 2.6, y: gy, z: PZ - 3.2 });
    props.add(this.group, 'crates', { x: PX + 3.4, y: gy, z: PZ + 2.4, rotY: 0.25 });
  }

  private windSpeed(): number {
    const w: any = (this.game as any).weather;
    if (w?.wind) return Math.hypot(w.wind.x, w.wind.z);
    return 3 + Math.sin(this.game.time * 0.4) * 1.5;   // local fallback breeze
  }

  private echoGap(): number {
    // wind carries the echo: stronger wind, longer to wait before the next tone is clean
    return Math.min(2.2, Math.max(1.0, 1.0 + this.windSpeed() * 0.08));
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  /** Synthesised bell tone through the audio engine; file fallback if it is not ready. */
  private tone(pitch: number, vol = 0.5, loud = false) {
    const eng: any = (this.game as any).audio?.eng;
    if (!eng?.ctx || !eng.ready) {
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 11, CZ) });
      return;
    }
    try {
      const ctx = eng.ctx, t = ctx.currentTime, f = FREQ[pitch] * (loud ? 1 : 1);
      const pan = eng.makePanner(CX, this.gy + 11, CZ, false);
      pan.connect(eng.bus('sfx'));
      const mk = (mult: number, v: number) => {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = 'sine'; o.frequency.value = f * mult;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(Math.max(0.001, v * (loud ? 1.5 : 1)), t + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, t + (loud ? 2.6 : 1.9));
        o.connect(g); g.connect(pan); o.start(t); o.stop(t + 2.8);
      };
      mk(1, vol); mk(2.76, vol * 0.35); mk(5.4, vol * 0.12);
    } catch { /* audio locked: stay silent, the swing still shows the ring */ }
  }

  private drownedEcho() {
    // the tower answers louder: every bell at once, then a long dead air
    for (let p = 0; p < BELLS; p++) this.tone(p, 0.28, true);
    this.echoT = this.echoGap() * 1.4;
  }

  private start() {
    if (this.running || !this.open()) return;
    this.running = true;
    this.seq = shuffled(BELLS);
    this.progress = 0; this.left = ROUND_T; this.echoT = 0;
    this.phase = 'call'; this.callQueue = [...this.seq]; this.callStep = 0; this.callT = 0.8;
    this.game.bus.emit('mission', { kind: 'start', id: 'bell-tower-ear', text: 'Listen to the call, ring 4 bells by ear' });
    this.game.hud.toast('THE CALL', 'Listen - 4 tones, then ring them in order');
  }

  private replayCall() {
    if (!this.running) return;
    this.phase = 'call';
    this.callQueue = this.seq.slice(this.progress);
    this.callStep = 0; this.callT = 0.4;
    this.game.hud.toast('THE CALL AGAIN', 'Listen, then keep ringing from where you left off');
  }

  private ringBell(station: number) {
    if (this.disposed) return;
    const bell = this.bells[station];
    if (!bell) return;
    const pitch = this.pitchOfStation[station];
    bell.swing = 1;
    bell.mat.emissiveIntensity = 1.6;
    this.tone(pitch, 0.55);
    if (!this.running || this.phase === 'call') return;   // free preview: learn the pitches
    // echo check on input only
    if (this.echoT > 0) {
      this.left = Math.max(0, this.left - PENALTY);
      this.drownedEcho();
      this.game.hud.toast('DROWNED ECHO', `Too soon - ${PENALTY} seconds lost, wait for quiet`);
      return;
    }
    if (pitch === this.seq[this.progress]) {
      this.progress++;
      this.echoT = this.echoGap();
      this.game.hud.toast(`RIGHT - ${PITCH_NAME[pitch].toUpperCase()}`, `${this.progress} of ${NEED} - next tone by ear`);
      if (this.progress >= NEED) this.stop(true);
    } else {
      this.left = Math.max(0, this.left - PENALTY);
      this.drownedEcho();
      this.game.hud.toast(`WRONG BELL - ${PITCH_NAME[pitch].toUpperCase()}`, `That was not the next tone - ${PENALTY} seconds lost`);
    }
  }

  private stop(ok: boolean) {
    if (!this.running) return;
    this.running = false; this.callQueue.length = 0;
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'bell-tower-ear' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'bell tower by ear' });
      this.game.hud.toast('BY EAR!', `4 bells in order - ${PAY.gig} dollars`);
    } else {
      this.game.hud.toast('THE BELLS FALL SILENT', `${this.progress} of ${NEED} bells in order`);
    }
  }

  busy(): boolean { return this.running; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    // bell swings decay on their own, run or not
    for (const b of this.bells) {
      if (b.swing > 0.001) {
        b.swing = Math.max(0, b.swing - d * 0.9);
        b.pivot.rotation.x = Math.sin(this.game.time * 9 + b.x) * 0.35 * b.swing;
        b.mat.emissiveIntensity = b.swing * 1.6;
      } else if (b.pivot.rotation.x !== 0) b.pivot.rotation.x = 0;
    }
    if (this.echoT > 0) this.echoT -= d;
    if (this.running) {
      this.left -= d;
      if (this.phase === 'call' && this.callQueue.length) {
        this.callT -= d;
        if (this.callT <= 0) {
          const p = this.callQueue.shift()!;
          this.callStep++;
          this.tone(p, 0.55);
          this.callT = Math.min(1.3, 0.85 + this.windSpeed() * 0.06);   // wind shifts echo timing
        }
      } else if (this.phase === 'call') {
        this.phase = 'ring';
        this.game.hud.toast('YOUR TURN', 'Ring the bells in the order you heard');
      }
      if (this.left <= 0) this.stop(false);
      this.setHud(this.phase === 'call'
        ? `LISTEN - tone ${this.callStep}/${NEED} - ${Math.ceil(this.left)}s left`
        : `BELLS ${this.progress}/${NEED} - ring by ear - ${Math.ceil(this.left)}s left`);
    } else {
      this.setHud('');
    }
    // offers: one entry offer at the stall, one tap offer per rope station
    const p = this.game.player?.position;
    if (p && !this.game.player.vehicle && !this.game.dead && (p.x - PX) ** 2 + (p.z - PZ) ** 2 < 36) {
      const label = !this.running
        ? (this.open() ? `Start the bells - ${PAY.gig} dollars` : 'Bells closed - opens 10:00')
        : this.phase === 'call' ? 'Hear the call again' : 'Hear the rest of the call';
      (this.game as any).interact?.offer({
        id: 'bell-tower-ear', x: PX, y: this.gy + 1, z: PZ, r: 4, priority: 3,
        label, act: () => { if (!this.running) this.start(); else this.replayCall(); },
      });
    }
    if (p && !this.game.player.vehicle && !this.game.dead) {
      for (let i = 0; i < BELLS; i++) {
        const b = this.bells[i];
        if ((p.x - b.x) ** 2 + (p.z - b.z) ** 2 < 11) {
          (this.game as any).interact?.offer({
            id: `bell-tower-ear-${i}`, x: b.x, y: this.gy + 1, z: b.z, r: 3.2, priority: 4,
            label: this.running && this.phase === 'ring' ? `Ring bell ${i + 1} - by ear` : `Ring bell ${i + 1} - listen`,
            act: () => this.ringBell(i),
          });
        }
      }
    }
    this.game.frameBlips.push(this.blip);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      progress: this.progress, phase: this.phase, left: Math.ceil(this.left),
      echo: Math.round(this.echoT * 10) / 10, wind: Math.round(this.windSpeed() * 10) / 10,
      open: this.open(), pitchOfStation: [...this.pitchOfStation],
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false; this.callQueue.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    for (const b of this.bells) b.mat.dispose();
    this.bells.length = 0;
    try { this.ring.remove(); } catch { /* already gone */ }
    this.hud?.remove();
    delete (this.game as any).bellTowerEar;
  }
}
