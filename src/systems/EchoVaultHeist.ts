import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -372, CZ = -103; // the middle of the set (it said -148, in the middle of FoghornGetaway)
const DOOR_X = -372, DOOR_Z = -96;
const NEAR = 300;
const RUN_S = 240;
const TONE_FILE = '/assets/audio/kenney-digital-audio/tone1.ogg';
const TONE_RATE = [0.62, 0.78, 0.94, 1.12, 1.32];
const TONE_NAME = ['Low hum', 'Low-mid hum', 'Mid hum', 'High-mid hum', 'High hum'];
const TONE_COL = [0x35e0ff, 0x7dffa8, 0xffd23f, 0xff8a3c, 0xd86bff];
const ORBS: { x: number; z: number }[] = [
  { x: -380, z: -103 }, { x: -376, z: -103 }, { x: -372, z: -103 }, { x: -368, z: -103 }, { x: -364, z: -103 },
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class EchoVaultHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: DOOR_X, z: DOOR_Z, color: '#35e0ff', size: 10 };
  private orbs!: InstBatch;
  private poles!: InstBatch;
  private ring: ReturnType<typeof inst.add> | null = null;
  private doorPivot = new THREE.Group();
  private doorGeos: THREE.BufferGeometry[] = [];
  private doorMat = mats.unique({ color: 0x2a3a44, roughness: 0.35, metalness: 0.85 });
  private stripMat = mats.uniqueBasic({ color: 0x35e0ff });
  private flashUntil = [-1, -1, -1, -1, -1];
  private orbBright = [-1, -1, -1, -1, -1];

  private guard: CharacterModel | null = null;
  private gx = -378; private gz = -109; private gyaw = Math.PI / 2;
  private guardTarget = { x: -366, z: -109 };
  private guardAlert = 0; private guardLookT = 0;

  private running = false;
  private briefing = false;
  private timeLeft = 0;
  private round = 0;
  private phase: 'listen' | 'input' = 'listen';
  private seq: number[] = [];
  private progress = 0;
  private playIdx = 0;
  private nextPlayAt = 0;
  private flashDirty = false;
  private best = 0;

  constructor(private game: Game) {
    (game as any).echoVaultHeist = this;
    this.group.name = 'echo-vault';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.makeGuard();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8eaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.loadBest();
    this.registerPhone();
    try {
      const eng = (this.game as any).audio?.eng;
      if (eng && typeof eng.preload === 'function') eng.preload([TONE_FILE, '/assets/audio/kenney-interface-sounds/error_001.ogg', '/assets/audio/kenney-interface-sounds/success_001.ogg', '/assets/audio/kenney-interface-sounds/bong_001.ogg']);
    } catch { /* audio optional */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private loadBest() {
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-echo-vault') ?? '{}').best) || 0; } catch { this.best = 0; }
  }
  private saveBest() {
    try { localStorage.setItem('havocbay-echo-vault', JSON.stringify({ best: this.best })); } catch { /* private mode */ }
  }
  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    phone.registerApp({
      key: 'echo', name: 'ECHO VAULT', glyph: 'E', bg: '#0e5f7a',
      rows: () => [
        { t: 'Echo Vault', s: this.running ? `Round ${this.round + 1}/3 - ${this.phase === 'listen' ? 'listening' : 'repeat the hum'}` : this.openNow() ? 'Open 19:00-23:00 - hear the hum' : 'Closed 19:00-23:00', c: '#35e0ff' },
        { t: this.running ? 'Hear the hum again' : 'Start the heist', s: this.running ? 'Resets this round' : `Up to ${PAY.heist} dollars`, act: () => { if (this.disposed) return; if (this.running) this.replayHum(); else this.startViaDialogue(); } },
        { t: `Best rounds cleared`, s: `${this.best} of 3`, c: '#ffd23f' },
      ],
    });
  }

  private build() {
    props.add(this.group, 'tank', { x: DOOR_X, z: DOOR_Z - 1.5, text: 'ECHO\nVAULT', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: DOOR_X, y: 4.2, z: DOOR_Z - 0.6, text: 'ECHO', color: 0x35e0ff });
    props.add(this.group, 'floodlight', { x: -380, z: -109, rotY: Math.PI / 2 });
    props.add(this.group, 'desk', { x: -364, z: -98, rotY: 0.5, text: 'VAULT' });
    props.add(this.group, 'crates', { x: -378, z: -111, rotY: 0.3, color: 0x35e0ff });
    props.add(this.group, 'barrels', { x: -366, z: -111 });

    const mk = (g: THREE.BufferGeometry) => { this.doorGeos.push(g); return g; };
    this.doorPivot.position.set(DOOR_X - 1.05, 0, DOOR_Z - 0.2);
    const frame = new THREE.Mesh(mk(new THREE.BoxGeometry(2.3, 3.1, 0.35)), mats.std({ color: 0x14181d, roughness: 0.5, metalness: 0.6 }));
    frame.position.set(1.05, 1.55, 0);
    const door = new THREE.Group();
    const panel = new THREE.Mesh(mk(new THREE.BoxGeometry(2.0, 2.8, 0.16)), this.doorMat);
    panel.position.set(1.0, 1.45, -0.1);
    const wheel = new THREE.Mesh(mk(new THREE.TorusGeometry(0.42, 0.07, 8, 20)), mats.std({ color: 0x9aa4ad, roughness: 0.3, metalness: 0.9 }));
    wheel.position.set(1.0, 1.45, -0.22);
    const strip = new THREE.Mesh(mk(new THREE.BoxGeometry(2.0, 0.1, 0.05)), this.stripMat);
    strip.position.set(1.0, 2.78, -0.2);
    door.add(panel, wheel, strip);
    door.userData.noBatch = true;
    this.doorPivot.add(frame, door);
    (this.doorPivot as any).door = door;
    this.group.add(this.doorPivot);

    this.orbs = inst.batch('orb', 5, { owner: this.group, color: 0xffffff });
    this.poles = inst.batch('pole', 5, { owner: this.group, color: 0x555e66 });
    for (let i = 0; i < 5; i++) {
      _m.makeScale(0.35, 0.35, 0.35); _m.setPosition(ORBS[i].x, 1.25, ORBS[i].z);
      this.orbs.setMatrixAt(i, _m);
      this.orbs.setColorAt(i, _c.setHex(TONE_COL[i]));
      _m.makeScale(0.16, 1.1, 0.16); _m.setPosition(ORBS[i].x, 0, ORBS[i].z);
      this.poles.setMatrixAt(i, _m);
    }
    this.ring = inst.add('ring', { x: DOOR_X, y: 0.05, z: DOOR_Z, scale: 3, color: 0x35e0ff, owner: this.group });
  }

  private makeGuard() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('police', false, () => 0.31));
    m.object.position.set(this.gx, 0, this.gz);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.guard = m;
  }

  private openNow(): boolean { const h = this.game.gfx.timeOfDay; return h >= 19 && h < 23; }

  start() { this.startHeist(); }
  busy() { return this.running; }

  private async startViaDialogue() {
    if (this.running || this.briefing) return;
    const dlg = (this.game as any).dialogue;
    if (!dlg || typeof dlg.play !== 'function') { this.startHeist(); return; }
    this.briefing = true;
    try {
      const pick = await dlg.play([
        { who: 'Wren', text: 'The vault door hums a tune and only opens for the same tune back. Three rounds. Listen, then tap the orbs in order.' },
        { who: 'player', text: 'And a wrong hum?', choice: [{ label: 'Wake the guard', value: 'yes' }, { label: 'Not tonight', value: 'no' }] },
      ]);
      if (!this.disposed && pick !== 'no') this.startHeist();
    } catch { if (!this.disposed) this.startHeist(); }
    this.briefing = false;
  }

  private startHeist() {
    if (this.running) return;
    this.running = true;
    this.timeLeft = RUN_S;
    this.round = 0;
    this.blip.x = DOOR_X; this.blip.z = DOOR_Z;
    this.game.bus.emit('mission', { kind: 'start', id: 'echo-vault', text: 'Repeat the hum: 3 rounds' });
    this.game.hud.toast('ECHO VAULT', 'Listen to the hum, then tap the orbs in the same order');
    this.beginRound();
  }

  private beginRound() {
    const len = 3 + this.round;
    this.seq = [];
    while (this.seq.length < len) this.seq.push((Math.random() * 5) | 0);
    if (this.seq.every((v) => v === this.seq[0])) this.seq[1] = (this.seq[0] + 1) % 5;
    this.progress = 0;
    this.phase = 'listen';
    this.playIdx = 0;
    this.nextPlayAt = this.game.time + 1.0;
    if (this.ring) { this.ring.set(DOOR_X, 0.05, DOOR_Z, 3); this.ring.setColor(0x35e0ff); this.ring.setVisible(true); }
    this.flashAll(false);
  }

  private replayHum() {
    if (!this.running) return;
    this.progress = 0;
    this.phase = 'listen';
    this.playIdx = 0;
    this.nextPlayAt = this.game.time + 0.6;
    this.flashAll(false);
  }

  private playTone(i: number, when: number) {
    try {
      (this.game as any).audio?.play?.(TONE_FILE, { volume: 0.55, rate: TONE_RATE[i], position: new THREE.Vector3(ORBS[i].x, 1.25, ORBS[i].z), delay: Math.max(0, when - this.game.time) });
    } catch { /* audio optional */ }
    this.flash(i, true);
  }

  private flash(i: number, on: boolean) {
    this.flashUntil[i] = on ? this.game.time + 0.38 : -1;
    this.orbBright[i] = on ? 1 : 0;
    _m.makeScale(on ? 0.55 : 0.35, on ? 0.55 : 0.35, on ? 0.55 : 0.35);
    _m.setPosition(ORBS[i].x, 1.25, ORBS[i].z);
    this.orbs.setMatrixAt(i, _m);
    this.orbs.setColorAt(i, _c.setHex(on ? 0xffffff : TONE_COL[i]));
    this.flashDirty = true;
  }
  private flashAll(on: boolean) { for (let i = 0; i < 5; i++) if (this.orbBright[i] !== (on ? 1 : 0)) this.flash(i, on); }

  private onTone(i: number) {
    if (!this.running || this.phase !== 'input') return;
    this.playTone(i, this.game.time);
    if (this.seq[this.progress] === i) {
      this.progress++;
      if (this.progress >= this.seq.length) this.clearRound();
    } else {
      this.wrongTone();
    }
  }

  private clearRound() {
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'echo vault round' });
    this.game.hud.toast(`ROUND ${this.round + 1} CLEAR`, `+${PAY.job} dollars - listen again`);
    try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.round++;
    if (this.round > this.best) { this.best = this.round; this.saveBest(); }
    if (this.round >= 3) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'echo vault heist' });
      this.game.hud.toast('VAULT OPEN', `Heist bonus +${PAY.heist} dollars`);
      const door = (this.doorPivot as any).door as THREE.Group | undefined;
      if (door) door.rotation.y = -1.9;
      this.stop(true);
      return;
    }
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'echo-vault', text: `Round ${this.round} clear` });
    this.beginRound();
  }

  private wrongTone() {
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    try { this.game.wanted?.addHeat?.(25); } catch { /* wanted optional */ }
    try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.55 }); } catch { /* optional */ }
    this.game.hud.toast('WRONG HUM', '+25 heat and -10 seconds - the guard is awake');
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'echo-vault', text: 'Wrong hum - guard awake' });
    const p = this.game.player.position;
    this.guardTarget = { x: p.x, z: p.z };
    this.guardAlert = 7; this.guardLookT = 0;
    if (this.ring) { this.ring.setColor(0xff4433); }
    this.progress = 0;
    this.phase = 'listen';
    this.playIdx = 0;
    this.nextPlayAt = this.game.time + 1.2;
    this.flashAll(false);
  }

  stop(pass: boolean) {
    if (!this.running) return;
    this.running = false;
    const door = (this.doorPivot as any).door as THREE.Group | undefined;
    if (door) door.rotation.y = 0;
    if (this.ring) this.ring.setVisible(false);
    this.flashAll(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: pass ? 'pass' : 'fail', id: 'echo-vault' });
  }

  private stepGuard(dt: number, camDist: number) {
    if (!this.guard) return;
    let speed = 1.4;
    let tx = this.guardTarget.x, tz = this.guardTarget.z;
    if (this.guardAlert > 0) {
      this.guardAlert -= dt;
      speed = 3.4;
      if (Math.hypot(tx - this.gx, tz - this.gz) < 1.6) {
        speed = 0;
        this.guardLookT += dt;
        this.gyaw += dt * 1.6;
        if (this.guardLookT > 3 || this.guardAlert <= 0) { this.guardTarget = { x: -366, z: -109 }; this.guardAlert = 0; this.guardLookT = 0; }
      }
    } else {
      if (Math.hypot(tx - this.gx, tz - this.gz) < 1) this.guardTarget = this.guardTarget.x < -371 ? { x: -366, z: -109 } : { x: -378, z: -109 };
    }
    if (speed > 0) {
      const want = Math.atan2(tx - this.gx, tz - this.gz);
      let off = want - this.gyaw;
      while (off > Math.PI) off -= Math.PI * 2;
      while (off < -Math.PI) off += Math.PI * 2;
      this.gyaw += off * Math.min(1, dt * 6);
      this.gx += Math.sin(this.gyaw) * speed * dt;
      this.gz += Math.cos(this.gyaw) * speed * dt;
    }
    if (camDist < 120) {
      this.guard.object.position.set(this.gx, 0, this.gz);
      this.guard.object.rotation.y = this.gyaw;
      this.guard.locomote(speed);
      this.guard.update(dt);
    }
  }

  private offer() {
    const p = this.game.player.position;
    if (this.game.dead || this.game.player.vehicle) return;
    const near = (x: number, z: number, r: number) => (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;
    const it = (this.game as any).interact;
    if (!it || typeof it.offer !== 'function') return;
    if (this.running) {
      if (this.phase === 'input') {
        for (let i = 0; i < 5; i++) {
          if (near(ORBS[i].x, ORBS[i].z, 2.4)) {
            it.offer({ id: `echo-tone-${i}`, x: ORBS[i].x, y: 1.2, z: ORBS[i].z, r: 2.4, priority: 6, label: `Hum - ${TONE_NAME[i]}`, act: () => this.onTone(i) });
          }
        }
      }
      if (near(DOOR_X, DOOR_Z, 4)) {
        it.offer({ id: 'echo-hear', x: DOOR_X, y: 1, z: DOOR_Z, r: 4, priority: 5, label: 'Hear the hum again', act: () => this.replayHum() });
      }
      return;
    }
    if (!near(DOOR_X, DOOR_Z, 8)) return;
    if (!this.openNow()) {
      this.setHud('ECHO VAULT  19:00-23:00');
      it.offer({ id: 'echo-closed', x: DOOR_X, y: 1, z: DOOR_Z, r: 8, priority: 3, label: 'Echo Vault - closed, opens 19:00', act: () => this.game.hud.toast('CLOSED', 'Echo Vault runs 19:00-23:00') });
      return;
    }
    this.setHud('');
    it.offer({ id: 'echo-start', x: DOOR_X, y: 1, z: DOOR_Z, r: 8, priority: 5, label: `Echo Vault - repeat the hum, up to ${PAY.heist} dollars`, act: () => this.startViaDialogue() });
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const camDist = Math.sqrt(dx * dx + dz * dz);
    this.stripMat.color.setHex(this.running ? 0x35e0ff : 0x1a4a5a);
    if (this.running) {
      this.game.frameBlips.push(this.blip);
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.game.hud.toast('TIME UP', `Round ${this.round + 1} of 3`); this.stop(false); return; }
      if (this.phase === 'listen') this.setHud(`ROUND ${this.round + 1}/3  LISTEN: ${this.playIdx > 0 ? `${this.playIdx} of ${this.seq.length} - ${TONE_NAME[this.seq[this.playIdx - 1]]}` : '...'}`);
      if (this.phase === 'listen' && this.game.time >= this.nextPlayAt) {
        if (this.playIdx < this.seq.length) {
          this.playTone(this.seq[this.playIdx], this.game.time);
          this.playIdx++;
          this.nextPlayAt = this.game.time + 0.62;
        } else {
          this.phase = 'input';
          this.setHud(`ROUND ${this.round + 1}/3  Repeat the hum  ${Math.ceil(this.timeLeft)}s`);
        }
      }
      for (let i = 0; i < 5; i++) {
        if (this.flashUntil[i] > 0 && this.game.time >= this.flashUntil[i]) this.flash(i, false);
      }
      const dots = this.seq.slice(0, this.progress).map(() => '●').join('') + this.seq.slice(this.progress).map(() => '○').join('');
      if (this.phase === 'input') this.setHud(`ROUND ${this.round + 1}/3  ${dots}  ${Math.ceil(this.timeLeft)}s`);
    } else {
      const p = this.game.player.position;
      if ((p.x - DOOR_X) ** 2 + (p.z - DOOR_Z) ** 2 >= 100) this.setHud('');
    }
    this.offer();
    this.stepGuard(dt, camDist);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, round: this.round, progress: this.progress,
      phase: this.phase, seqLength: this.seq.length, timeLeft: this.timeLeft, open: this.openNow(),
      guardAlert: this.guardAlert, best: this.best,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.doorGeos) g.dispose();
    this.doorMat.dispose();
    this.stripMat.dispose();
    this.orbs.dispose();
    this.poles.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).echoVaultHeist;
  }
}
