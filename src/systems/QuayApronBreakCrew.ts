/**
 * S2743 Break Crew on the Quay Apron - one beat, whole apron.
 * A 4-ped break crew dances on the dock yard at (-474.5, 228), ground y 0, flat,
 * to a 1 Hz beat. Join as the hype ped: tap the offer on the beat 8 times
 * and the crowd ring grows with every hit - the crowd, not a timer, pays.
 * Miss 3 beats and the set ends early. Sets run 60-90 s, 17:00-23:00,
 * starting by themselves every 90-150 s. At rest only the BREAK sign and its
 * 2.5 m ring show at -474.5, 228; stage, speakers, crew and crowd appear
 * only while a set is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook, type LookKind } from '../entities/CharacterModel';

const CX = -474.5, CZ = 228; // 17.5 m east of street x -492, ground y 0
const NEAR = 300;
const NEED = 8; // on-beat hype taps to bank the set
const MAX_MISS = 3;
const MAX_CROWD = 24;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class QuayApronBreakCrew implements System {
  static anchor = { x: CX, z: CZ, r: 120 };

  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private beatRing!: InstHandle;
  private crowd!: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd98a', size: 9 };
  private active = false;
  private elapsed = 0;
  private duration = 75;
  private nextIn = 5; // first set comes quickly so the show spot is alive
  private pollT = 0;
  private joined = false;
  private paid = false;
  private hits = 0;
  private misses = 0;
  private crowdShown = -1;
  private beatT = 0; // seconds since the last beat
  private hitThisBeat = false;
  private beatFlash = false;
  private lastFlash = false;
  private speakerGlow = mats.unique({ color: 0x111111, emissive: 0xffb03a, emissiveIntensity: 0.6 });
  private myGeos: THREE.BufferGeometry[] = [];
  private peds: CharacterModel[] = [];
  private disposed = false;
  private onDeath = () => { if (!this.disposed) this.leaveHype('Down on the apron - hype ended'); };

  constructor(private game: Game) {
    (game as any).quayApronBreakCrew = this;
    this.group.name = 'quay-apron-break-crew';
    this.runGroup.name = 'quay-apron-break-crew-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    props.add(this.group, 'sign', { x: CX, y: 0, z: CZ, rotY: Math.PI / 2, text: 'BREAK', color: 0xffd23f });
    // dark-wood stage, scaled to ~4 x 3 m, back to the street side; one warm lamp
    props.add(this.runGroup, 'stage', { x: CX - 7, z: CZ, rotY: Math.PI / 2, scale: 0.45, text: 'BREAK CREW', color: 0x4a3520 });
    props.add(this.runGroup, 'lamp', { x: CX + 9, z: CZ + 7 });
    props.add(this.runGroup, 'crates', { x: CX + 9, z: CZ - 6, rotY: 0.3, color: 0x8a6a42 });
    this.buildSpeakers();
    this.makePeds();
    this.beatRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.crowd = inst.batch('box', MAX_CROWD, { owner: this.runGroup, base: _m.clone().makeScale(0.45, 0.9, 0.45) });
    this.crowd.count = 0;
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', this.onDeath);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, joined: this.joined, paid: this.paid, hits: this.hits, misses: this.misses, crowd: this.crowdShown, elapsed: Math.round(this.elapsed), duration: Math.round(this.duration), nextIn: Math.round(this.nextIn), beatT: Math.round(this.beatT * 10) / 10, hoursOpen: this.hoursOpen(), busy: this.busy() };
  }

  private hoursOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 17 && h < 23; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private buildSpeakers() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.rotateY(ry); g.translate(x, y, z); parts.push(g);
    };
    box(1.1, 1.5, 0.8, CX - 8, 0.75, CZ - 6.5, Math.PI / 2);
    box(0.9, 1.1, 0.7, CX - 8, 2.05, CZ - 6.5, Math.PI / 2);
    box(1.1, 1.5, 0.8, CX - 8, 0.75, CZ + 6.5, Math.PI / 2);
    box(0.9, 1.1, 0.7, CX - 8, 2.05, CZ + 6.5, Math.PI / 2);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const stack = new THREE.Mesh(geo, mats.std({ color: 0x1c1f24, roughness: 0.6, metalness: 0.4 }));
    stack.castShadow = false; stack.receiveShadow = true;
    this.runGroup.add(stack);
    const face = new THREE.Mesh(new THREE.CircleGeometry(0.32, 16), this.speakerGlow);
    this.myGeos.push(face.geometry);
    face.position.set(CX - 7.54, 1.0, CZ - 6.5); face.rotation.y = Math.PI / 2;
    this.runGroup.add(face);
  }

  private makePeds() {
    const defs: { model: string; x: number; z: number; yaw: number; kind: LookKind; female: boolean; seed: number; k: number }[] = [
      { model: 'man', x: CX - 6, z: CZ - 1.5, yaw: Math.PI / 2, kind: 'gang', female: false, seed: 0.31, k: 2 },
      { model: 'woman', x: CX - 5, z: CZ + 1.5, yaw: Math.PI / 2, kind: 'casual', female: true, seed: 0.47, k: 4 },
      { model: 'man', x: CX - 3, z: CZ - 0.5, yaw: Math.PI / 2, kind: 'gang', female: false, seed: 0.63, k: 3 },
      { model: 'woman', x: CX - 2, z: CZ + 1, yaw: Math.PI / 2, kind: 'beach', female: true, seed: 0.79, k: 2 },
    ];
    for (const d of defs) {
      try {
        const m = new CharacterModel(MODELS[d.model]);
        m.applyLook(randomLook(d.kind, d.female, () => d.seed));
        m.object.position.set(d.x, 0, d.z); m.object.rotation.y = d.yaw;
        m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip loading */ } }).catch(() => {});
        this.runGroup.add(m.object); this.peds.push(m);
      } catch { /* ped optional */ }
    }
  }

  private setDancing(on: boolean) {
    for (let i = 0; i < this.peds.length; i++) {
      try {
        if (on) this.peds[i].dance([2, 4, 3, 2][i % 4], 60); // 60 bpm = one beat per second
        else this.peds[i].dance(0);
      } catch { /* clip loading */ }
    }
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true; this.runGroup.visible = true; this.elapsed = 0; this.duration = 60 + Math.random() * 30;
    this.joined = false; this.paid = false; this.hits = 0; this.misses = 0;
    this.beatT = 0; this.hitThisBeat = false; this.pollT = 0;
    this.layoutCrowd(4);
    this.setDancing(true);
    this.beatRing.setVisible(true); this.beatRing.setColor(0xffd23f);
    this.game.bus.emit('mission', { kind: 'start', id: 'quay-apron-break-crew', text: 'Break crew on the quay apron - hype on the beat' });
    this.game.hud.toast('BREAK CREW!', 'Tap the hype prompt on the beat, 8 times');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
  }

  stop() { this.endSet(false, 'Set over'); }

  private hype() {
    if (!this.active || this.paid || this.game.player.vehicle || this.game.dead) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 12) return;
    if (!this.joined) {
      this.joined = true;
      this.game.hud.toast('YOU ARE THE HYPE', 'Tap on the beat - 8 hits pays');
      return;
    }
    // On-beat window: within 0.35 s either side of the beat (beatT counts up from each beat).
    const near = this.beatT <= 0.35 || this.beatT >= 0.65;
    if (!near) {
      this.game.hud.toast('OFF BEAT', 'Wait for the flash, then tap');
      return;
    }
    if (this.hitThisBeat) return; // one hit per beat
    this.hitThisBeat = true;
    this.hits++;
    this.beatFlash = true;
    this.beatRing.setColor(0x3cdc5a);
    this.layoutCrowd(Math.min(MAX_CROWD, 4 + this.hits * 2));
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.35, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
    if (this.hits >= NEED) this.pay();
  }

  private pay() {
    if (this.paid) return;
    this.paid = true;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'hype the quay apron break crew' });
    this.game.hud.toast('CROWD GOES WILD', `+${PAY.job} dollars - the set is yours`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.endSet(true, 'Set paid');
  }

  private leaveHype(why: string) {
    if (!this.joined) return;
    this.joined = false; this.setHud('');
    this.game.hud.toast('HYPE LOST', why);
  }

  private endSet(done: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.joined = false; this.paid = this.paid || done;
    this.nextIn = 90 + Math.random() * 60;
    this.setDancing(false);
    this.runGroup.visible = false;
    this.crowd.count = 0; this.crowdShown = 0;
    this.beatRing.setVisible(true); this.beatRing.setColor(0xffd23f);
    this.setHud('');
    if (done) this.game.bus.emit('mission', { kind: 'pass', id: 'quay-apron-break-crew', text: why });
    else this.game.bus.emit('mission', { kind: 'fail', id: 'quay-apron-break-crew', text: why });
  }

  // Crowd dots in a ring around the crew; only re-laid when the count changes.
  private layoutCrowd(n: number) {
    if (n === this.crowdShown) return;
    this.crowdShown = n;
    this.crowd.count = n;
    for (let i = 0; i < n; i++) {
      const a = (i / Math.max(1, MAX_CROWD)) * Math.PI * 2 + 0.4;
      const r = 6 + (i % 3) * 1.8;
      _m.makeRotationY(a).setPosition(CX + Math.sin(a) * r, 0.45, CZ + Math.cos(a) * r);
      this.crowd.setMatrixAt(i, _m);
      _c.setHSL((i * 0.37) % 1, 0.65, 0.55);
      this.crowd.setColorAt(i, _c);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !far;
    if (far) { this.setHud(''); return; }
    if (this.active && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) for (const m of this.peds) { try { m.update(d); } catch { /* clip loading */ } }

    if (!this.active && this.hoursOpen()) {
      this.nextIn -= d;
      if (this.nextIn <= 0) this.start();
    }
    if (!this.active) { this.setHud(''); return; }

    this.elapsed += d;
    this.beatT += d;
    this.game.frameBlips.push(this.blip);
    // 1 Hz beat: judge the previous second, then open a fresh beat.
    this.pollT += d;
    if (this.pollT >= 1) {
      this.pollT -= 1; this.beatT = Math.max(0, this.beatT - 1);
      if (this.joined && !this.paid) {
        if (!this.hitThisBeat) {
          this.misses++;
          this.beatRing.setColor(0xff4433);
          if (this.misses >= MAX_MISS) { this.leaveHype('Missed 3 beats - set over'); this.endSet(false, 'Too many missed beats'); return; }
        } else {
          this.misses = 0; // a hit clears the miss streak
        }
      }
      this.hitThisBeat = false;
    }
    this.beatFlash = false;
    // Beat flash on the ring / speaker glow, once per beat, written only on change.
    const flash = this.beatT < 0.18;
    if (flash !== this.lastFlash) {
      this.lastFlash = flash;
      if (!this.beatFlash) this.beatRing.setColor(flash ? 0xffd23f : 0xffb03a);
      this.speakerGlow.emissiveIntensity = flash ? 1.6 : 0.6;
    }

    const p = this.game.player?.position;
    if (!p || this.game.dead) { this.setHud(''); return; }
    if (this.joined) {
      this.setHud(`HYPE ${this.hits}/${NEED} - tap on the beat${this.misses ? ` - ${MAX_MISS - this.misses} miss${MAX_MISS - this.misses === 1 ? '' : 'es'} left` : ''}`);
    } else if (!this.paid && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 12) {
      (this.game as any).interact?.offer({
        id: 'quay-apron-break-hype', x: CX, y: 1, z: CZ, r: 12, priority: 8,
        label: `Hype the crew on the beat - ${NEED} hits pays ${PAY.job} dollars`,
        act: () => this.hype(),
      });
      this.setHud('Break crew on the beat - join as hype');
    } else if (Math.hypot(p.x - CX, p.z - CZ) < 30) {
      this.setHud(`Break crew - ${Math.ceil(this.duration - this.elapsed)}s left, crowd ${this.crowdShown}`);
    } else this.setHud('');
    if (this.elapsed >= this.duration) this.endSet(false, 'Set wrapped');
  }

  dispose() {
    this.disposed = true; this.active = false; this.joined = false;
    for (const m of this.peds) this.runGroup.remove(m.object);
    this.peds.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.beatRing.remove();
    this.crowd.dispose();
    for (const g of this.myGeos) g.dispose();
    this.speakerGlow.dispose();
    this.hud?.remove();
    delete (this.game as any).quayApronBreakCrew;
  }
}
