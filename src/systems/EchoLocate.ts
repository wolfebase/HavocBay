import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// Echo Locate: sound triangulation, no marker. Three wall bells ring in turn; the
// echo delay (0.1-0.9 s) and pitch of each bell encode its distance to the hidden
// safe. Walk by ear, claim within 5 m, five safes bank the heist.
const CX = 41, CZ = 205;
const STALL_X = 41, STALL_Z = 178; // 14 m off the z=164 road centre, on the sidewalk
const NEAR = 300;
const RUN_TIME = 240;
const SAFE_COUNT = 5;
const MOVE_EVERY = 20;
const PING_GAP = 1.9; // seconds between bell strikes
const BELL_FILES = '/assets/audio/kenney-interface-sounds/bong_001.ogg';
const ECHO_FILE = '/assets/audio/kenney-digital-audio/highUp.ogg';

// Three bells on sidewalks, spread into a triangle for triangulation.
const BELLS: { x: number; z: number; rotY: number; label: string }[] = [
  { x: 14, z: 178, rotY: Math.PI / 2, label: 'WEST' },
  { x: 68, z: 178, rotY: -Math.PI / 2, label: 'EAST' },
  { x: 41, z: 232, rotY: 0, label: 'SOUTH' },
];
// Hidden safe spots, all on sidewalks (z=178 / z=232 / x=14 / x=68 strips).
const SPOTS: [number, number][] = [
  [20, 178], [62, 178], [41, 232], [14, 196], [68, 196],
  [14, 218], [68, 218], [28, 232], [54, 232], [41, 178],
];
const _pos = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _sv = new THREE.Vector3();
const _col = new THREE.Color();

interface PingEv { t: number; bell: number; echo: boolean; rate: number; delay: number; }

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(hex);
  const n = g.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class EchoLocate implements System {
  static anchor = { x: 41, z: 205, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: STALL_X, z: STALL_Z, color: '#35e0ff', size: 9 };
  private rings: InstBatch;
  private bellMats: THREE.MeshStandardMaterial[] = [];
  private bellGeos: THREE.BufferGeometry[] = [];
  private safeGeo: THREE.BufferGeometry | null = null;
  private safeMesh: THREE.Mesh | null = null;
  private active = false;
  private timeLeft = 0;
  private found = 0;
  private order: [number, number][] = [];
  private safeIdx = 0;
  private moveT = 0;
  private pinging = false;
  private pingT = 0;
  private pingCd = 0;
  private guessCd = 0;
  private events: PingEv[] = [];
  private delays: number[] = [-1, -1, -1];
  private ringAge: number[] = [-1, -1, -1];
  private tickAcc = 0;
  private localCtx: AudioContext | null = null;

  constructor(private game: Game) {
    (game as any).echoLocate = this;
    this.group.name = 'echo-locate';
    this.game.gfx.scene.add(this.group);
    props.add(this.group, 'stall', { x: STALL_X, z: STALL_Z, rotY: Math.PI, text: 'ECHO', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: STALL_X, y: 4.3, z: STALL_Z - 1.2, rotY: Math.PI, text: 'ECHO', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: STALL_X + 4.4, z: STALL_Z + 3, color: 0xffd98a });
    props.add(this.group, 'crates', { x: STALL_X - 3.6, z: STALL_Z + 2.8, rotY: 0.4, color: 0xb07a3a });
    props.add(this.group, 'barrels', { x: STALL_X + 3.2, z: STALL_Z - 3, rotY: 0.2, color: 0x35e0ff });
    for (let i = 0; i < BELLS.length; i++) this.buildBell(i);
    this.buildSafe();
    this.rings = inst.batch('ring', 3, { owner: this.group, base: new THREE.Matrix4().makeScale(1, 1, 1), color: 0x35e0ff });
    this.rings.count = 3;
    for (let i = 0; i < 3; i++) {
      this.rings.setColorAt(i, _col.setHex(0x35e0ff));
      _m.makeTranslation(BELLS[i].x, 0.07, BELLS[i].z); _m.scale(_sv.set(0.01, 1, 0.01));
      this.rings.setMatrixAt(i, _m);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private buildBell(i: number) {
    const b = BELLS[i];
    const parts: THREE.BufferGeometry[] = [];
    parts.push(tint(new THREE.BoxGeometry(1.5, 1.9, 0.18), 0x3a3f46)); // wall plate
    parts.push(tint(new THREE.CylinderGeometry(0.52, 0.66, 0.7, 14).rotateX(Math.PI / 2), 0xd8b13a)); // bell body
    parts.push(tint(new THREE.SphereGeometry(0.22, 10, 8), 0x8a6f1e)); // clapper
    parts.push(tint(new THREE.BoxGeometry(0.7, 0.18, 0.5), 0x22262c)); // cap
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.bellGeos.push(geo);
    const mat = mats.unique({ vertexColors: true, roughness: 0.55, metalness: 0.6, emissive: 0x35e0ff, emissiveIntensity: 0 });
    this.bellMats.push(mat);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(b.x, 2.1, b.z);
    mesh.rotation.y = b.rotY;
    mesh.castShadow = false;
    mesh.userData.hero = true;
    this.group.add(mesh);
  }

  private buildSafe() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(tint(new THREE.BoxGeometry(1.1, 1.3, 0.7), 0x2e4a3a)); // body
    parts.push(tint(new THREE.BoxGeometry(1.16, 0.14, 0.76), 0x1c2e24)); // base
    parts.push(tint(new THREE.CylinderGeometry(0.22, 0.22, 0.1, 12).rotateX(Math.PI / 2), 0xd8b13a)); // dial
    parts.push(tint(new THREE.BoxGeometry(0.5, 0.3, 0.06), 0x111111)); // handle plate
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.safeGeo = geo;
    this.safeMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.5 }));
    this.safeMesh.position.set(SPOTS[0][0], 0.65, SPOTS[0][1]);
    this.safeMesh.visible = false;
    this.safeMesh.castShadow = false;
    this.group.add(this.safeMesh);
  }

  busy() { return this.active; }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 16 && h < 23; }
  private safePos(): [number, number] { return this.order[this.safeIdx % this.order.length] ?? SPOTS[0]; }

  private start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('ECHO CLOSED', 'Open 16:00 to 23:00'); return; }
    this.active = true; this.timeLeft = RUN_TIME; this.found = 0; this.moveT = 0;
    this.pinging = false; this.pingCd = 0; this.guessCd = 0; this.events.length = 0;
    this.delays = [-1, -1, -1]; this.ringAge = [-1, -1, -1];
    this.order = SPOTS.map((s) => [s[0], s[1]] as [number, number]);
    for (let i = this.order.length - 1; i > 0; i--) {
      const j = (Math.random() * (i + 1)) | 0;
      const tmp = this.order[i]; this.order[i] = this.order[j]; this.order[j] = tmp;
    }
    this.safeIdx = (Math.random() * this.order.length) | 0;
    if (this.safeMesh) { const [x, z] = this.safePos(); this.safeMesh.position.set(x, 0.65, z); }
    this.game.bus.emit('mission', { kind: 'start', id: 'echo-locate', text: 'Hear the safe: ping the bells, triangulate, claim all 5' });
    this.game.hud.toast('ECHO LOCATE', 'Ping the bells - delay and pitch give distance');
    this.ping();
  }

  private stop(finished: boolean) {
    if (!this.active && !finished) return;
    this.active = false; this.pinging = false; this.events.length = 0;
    if (this.safeMesh) this.safeMesh.visible = false;
    this.ringAge = [-1, -1, -1];
    this.game.bus.emit('mission', { kind: finished ? 'pass' : 'fail', id: 'echo-locate' });
    this.setHud('');
  }

  // delay 0.1-0.9 s + pitch (near = high rate) encode bell->safe distance.
  private ping() {
    if (!this.active || this.pinging || this.pingCd > 0 || this.game.player.vehicle || this.game.dead) return;
    const [sx, sz] = this.safePos();
    this.events.length = 0;
    for (let i = 0; i < 3; i++) {
      const d = Math.hypot(BELLS[i].x - sx, BELLS[i].z - sz);
      const norm = Math.min(1, d / 90);
      const delay = 0.1 + norm * 0.8;
      const rate = 1.55 - norm * 1.0;
      this.events.push({ t: i * PING_GAP, bell: i, echo: false, rate, delay });
      this.events.push({ t: i * PING_GAP + delay, bell: i, echo: true, rate: rate * 0.82, delay });
    }
    this.events.sort((a, b) => a.t - b.t);
    this.pinging = true; this.pingT = 0; this.pingCd = 3 * PING_GAP + 1.2;
    this.game.hud.toast('PING', 'Listen: bell, then echo - short and high means close');
  }

  private playTone(file: string, rate: number, bell: number, echo: boolean) {
    const b = BELLS[bell];
    let ok = false;
    try {
      const audio = (this.game as any).audio;
      if (audio && typeof audio.play === 'function') {
        ok = audio.play(file, { volume: echo ? 0.55 : 0.7, rate, position: _pos.set(b.x, 2.1, b.z) }) !== false;
      }
    } catch { ok = false; }
    if (ok) return;
    // Local fallback: raw WebAudio ping, only when the shared engine is absent.
    try {
      let ctx = (this.game as any).audio?.eng?.ctx as AudioContext | null | undefined;
      if (!ctx) { ctx = this.localCtx; if (!ctx) { ctx = new AudioContext(); this.localCtx = ctx; } }
      if (!ctx || ctx.state === 'suspended') void ctx?.resume();
      if (!ctx) return;
      const osc = ctx.createOscillator(); const gain = ctx.createGain();
      osc.type = 'sine'; osc.frequency.value = echo ? 620 * rate : 740 * rate;
      gain.gain.setValueAtTime(0.18, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(); osc.stop(ctx.currentTime + 0.4);
    } catch { /* audio is best-effort */ }
  }

  private claim() {
    if (!this.active || this.guessCd > 0) return;
    this.guessCd = 2.5;
    const p = this.game.player.position;
    const [sx, sz] = this.safePos();
    if (Math.hypot(p.x - sx, p.z - sz) < 5) {
      this.found++;
      this.delays = [-1, -1, -1];
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'echo safe' });
      try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
      if (this.found >= SAFE_COUNT) {
        this.game.bus.emit('cash', { amount: PAY.heist, reason: 'echo locate heist' });
        this.game.hud.toast('HEIST BANKED', `All 5 safes - +${PAY.heist} dollars`);
        this.stop(true);
      } else {
        this.safeIdx = (this.safeIdx + 2) % this.order.length; // next hidden spot, clear of the last one
        if (this.safeMesh) this.safeMesh.position.set(this.safePos()[0], 0.65, this.safePos()[1]);
        this.game.hud.toast('SAFE CRACKED', `+${PAY.job} dollars - ${this.found}/${SAFE_COUNT}, ping again`);
        this.ping();
      }
    } else {
      this.timeLeft -= 10;
      try { const w = this.game.wanted; if (w && typeof w.addHeat === 'function') w.addHeat(15); } catch { /* heat optional */ }
      try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
      this.game.hud.toast('WRONG GUESS', 'No safe here - 10 seconds lost, 15 heat added');
    }
  }

  private moveSafe() {
    this.safeIdx = (this.safeIdx + 1) % this.order.length; // one bell-gap on
    this.delays = [-1, -1, -1];
    if (this.safeMesh) this.safeMesh.position.set(this.safePos()[0], 0.65, this.safePos()[1]);
    this.game.hud.toast('SAFE SHIFTED', 'The safe moved - ping the bells again');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    if (this.pingCd > 0) this.pingCd -= dt;
    if (this.guessCd > 0) this.guessCd -= dt;

    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.game.hud.toast('TIME UP', `${this.found}/${SAFE_COUNT} safes`); this.stop(false); return; }
      this.moveT += dt;
      if (this.moveT >= MOVE_EVERY) { this.moveT = 0; this.moveSafe(); }
      this.tickAcc += dt;
      if (this.tickAcc >= 1) { this.tickAcc = 0; /* 1 Hz: ping/claim cooldowns already gated; nothing else needed */ }

      // Play the scheduled bell strikes / echoes.
      if (this.pinging) {
        this.pingT += d;
        while (this.events.length && this.events[0].t <= this.pingT) {
          const ev = this.events.shift()!;
          this.playTone(ev.echo ? ECHO_FILE : BELL_FILES, ev.rate, ev.bell, ev.echo);
          if (ev.echo) {
            this.delays[ev.bell] = ev.delay;
            this.ringAge[ev.bell] = 0;
          }
          const mat = this.bellMats[ev.bell];
          if (mat) mat.emissiveIntensity = 1.6;
        }
        if (!this.events.length && this.pingT > 3 * PING_GAP + 1) this.pinging = false;
      }
      for (let i = 0; i < 3; i++) {
        const mat = this.bellMats[i];
        if (mat && mat.emissiveIntensity > 0) mat.emissiveIntensity = Math.max(0, mat.emissiveIntensity - dt * 4);
        if (this.ringAge[i] >= 0) {
          this.ringAge[i] += d;
          const age = this.ringAge[i];
          const scale = 1 + age * 16;
          _m.makeTranslation(BELLS[i].x, 0.07, BELLS[i].z);
          _m.scale(_sv.set(scale, 1, scale));
          this.rings.setMatrixAt(i, _m);
          if (age > 1.3) { this.ringAge[i] = -1; _m.makeTranslation(BELLS[i].x, 0.07, BELLS[i].z); _m.scale(_sv.set(0.01, 1, 0.01)); this.rings.setMatrixAt(i, _m); }
        }
      }
      const [sx, sz] = this.safePos();
      const toSafe = Math.hypot(p.x - sx, p.z - sz);
      if (this.safeMesh) this.safeMesh.visible = toSafe < 12;
      const fmt = (v: number) => (v < 0 ? '--' : v.toFixed(2));
      this.setHud(`ECHO ${this.found}/${SAFE_COUNT} - ${Math.ceil(this.timeLeft)}s - bells ${fmt(this.delays[0])} ${fmt(this.delays[1])} ${fmt(this.delays[2])}${toSafe < 12 ? ' - safe in sight' : ''}`);
      if (!this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({ id: 'echo-locate-ping', x: p.x, y: 1, z: p.z, r: 3, priority: 4, label: this.pinging ? 'Bells ringing...' : 'Ping the bells', act: () => this.ping() });
        if (toSafe < 12) (this.game as any).interact?.offer({ id: 'echo-locate-claim', x: p.x, y: 1, z: p.z, r: 3, priority: 5, label: 'Claim the safe here', act: () => this.claim() });
        if (Math.hypot(p.x - STALL_X, p.z - STALL_Z) < 5) (this.game as any).interact?.offer({ id: 'echo-locate-end', x: STALL_X, y: 1, z: STALL_Z, r: 5, priority: 3, label: 'End the run', act: () => this.stop(false) });
      }
    } else {
      if (this.open()) { this.blip.x = STALL_X; this.blip.z = STALL_Z; this.game.frameBlips.push(this.blip); }
      const pNear = Math.hypot(p.x - STALL_X, p.z - STALL_Z) < 5;
      if (pNear && !this.game.player.vehicle && !this.game.dead && this.open()) {
        (this.game as any).interact?.offer({ id: 'echo-locate-start', x: STALL_X, y: 1, z: STALL_Z, r: 5, priority: 3, label: `Hear the safe - 5 safes, ${PAY.job} dollars each`, act: () => this.start() });
        this.setHud('ECHO - ping the bells, walk by ear, no marker');
      } else this.setHud('');
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, found: this.found, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), safeIdx: this.safeIdx, open: this.open(), pinging: this.pinging, delays: [...this.delays] };
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.rings.dispose();
    for (const g of this.bellGeos) g.dispose();
    if (this.safeGeo) this.safeGeo.dispose();
    for (const m of this.bellMats) m.dispose();
    this.hud?.remove(); this.setHud('');
    if (this.localCtx) { void this.localCtx.close().catch(() => {}); this.localCtx = null; }
    delete (this.game as any).echoLocate;
  }
}
