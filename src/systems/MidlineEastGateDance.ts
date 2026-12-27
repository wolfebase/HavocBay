import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

// The fun is: the beat is the gate - the crew only hits a move on the downbeat, so you join on the beat, not between bars.
// CX 176, CZ 12: pavement east of street x = 164 (12 m off the line), ground y 0, flat. Crowd, dancers and speaker stack
// appear only while a set is live; the neon, lamp, stall and chalk ring stay as dressing. Lanes stay free.
// Downtown glass / steel / amber. Beat every 2 s: hold the offer on the downbeat, +PAY.petty a beat, -10 s off it, 6 beats pay PAY.job.
const CX = 176, CZ = 12;
const NEAR = 300;
const NEED = 6;
const CROWD_MAX = 8;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const CROWD_COLS = [0xffb02e, 0x35e0ff, 0xff5a7a, 0x7dff6a, 0xff8a3d, 0xc58aff, 0xffffff, 0x39e6ff];
const DANCERS: Array<[number, number, boolean]> = [
  [174.6, 10.6, false], [174.6, 13.4, true], [177.4, 10.6, true], [177.4, 13.4, false],
];
const CROWD_SPOTS: Array<[number, number]> = [
  [171.4, 8.6], [172.2, 15.4], [171.8, 11.4], [172.6, 13.2], [173.2, 9.4], [173.2, 14.8], [171.2, 12.0], [173.8, 12.0],
];

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class MidlineEastGateDance implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private dancers: CharacterModel[] = [];
  private ring!: InstHandle;
  private crowd!: InstBatch;
  private speaker!: THREE.Mesh;
  private speakerGeo: THREE.BufferGeometry | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb02e', size: 9, job: true };
  private disposed = false;
  private live = false;
  private joined = false;
  private beats = 0;
  private paid = false;
  private remain = 0;
  private nextAuto = 15;
  private acc = 0;
  private phase = 0; // 1 Hz tick: 0 fires the downbeat, 1 closes the beat window
  private beatOpen = false;
  private hitThisBeat = false;
  private crowdShown = -1;
  private pulse = 0;
  private lastRingScale = -1;

  constructor(private game: Game) {
    (game as any).midlineEastGateDance = this;
    this.group.name = 'midline-east-gate-dance';
    this.group.userData.hero = true;
    this.game.gfx.scene.add(this.group);

    // Permanent dressing only (3 PropKit props). Kit below appears only while a set is live.
    props.add(this.group, 'neon', { x: 171, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'DANCE', color: 0xffb02e });
    props.add(this.group, 'lamp', { x: 180, z: 12 });
    props.add(this.group, 'stall', { x: 180, z: 18, rotY: -Math.PI / 2, text: 'BEATS', color: 0xffb02e });

    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 4, color: 0xffb02e, owner: this.group });
    this.speaker = this.buildSpeaker();
    this.speaker.visible = false;
    this.group.add(this.speaker);

    for (let i = 0; i < DANCERS.length; i++) {
      const m = new CharacterModel(MODELS[DANCERS[i][2] ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', DANCERS[i][2], () => 0.21 + i * 0.13));
      m.object.position.set(DANCERS[i][0], 0, DANCERS[i][1]);
      m.object.rotation.y = -Math.PI / 2;
      m.object.visible = false;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.dancers.push(m);
      this.group.add(m.object);
    }

    this.crowd = inst.batch('sphere', CROWD_MAX, { owner: this.group, base: new THREE.Matrix4().makeScale(0.42, 0.55, 0.42) });
    this.crowd.visible = false;
    this.crowd.count = 0;

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
  }

  // One merged mesh: two steel speaker towers on a plinth, glass front panels and amber trim.
  private buildSpeaker(): THREE.Mesh {
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number) => { parts.push(tint(g.toNonIndexed(), hex)); };
    const box = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return g;
    };
    push(box(2.6, 0.25, 1.4, 179, 0.13, 16.6), 0x4a5058); // plinth
    for (const dx of [-0.62, 0.62]) {
      push(box(1.1, 1.9, 1.1, 179 + dx, 1.2, 16.6), 0x2e343c); // tower body
      push(box(1.16, 0.18, 1.16, 179 + dx, 2.24, 16.6), 0x39424a); // cap
      push(box(0.9, 1.5, 0.06, 179 + dx - 0.02, 1.2, 16.02), 0x7fd4e8); // glass front
      push(box(1.16, 0.12, 1.16, 179 + dx, 0.32, 16.6), 0xffb02e); // amber foot trim
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), mats.std({ color: 0x39424a }));
    this.speakerGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.7 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    return mesh;
  }

  busy() { return this.live; }

  start() {
    if (this.disposed || this.live) return;
    this.live = true;
    this.joined = false;
    this.beats = 0;
    this.paid = false;
    this.remain = 60 + Math.random() * 30; // 60 to 90 s
    this.acc = 0;
    this.phase = 0;
    this.beatOpen = false;
    this.hitThisBeat = false;
    this.speaker.visible = true;
    for (const d of this.dancers) { d.object.visible = true; d.dance(1, 120); }
    this.setCrowd(3);
    this.game.hud.toast('EAST GATE DANCE!', 'Hold on the downbeat - 6 beats pays the set');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.end(); }

  private end() {
    if (!this.live) return;
    this.live = false;
    this.joined = false;
    this.beatOpen = false;
    this.speaker.visible = false;
    for (const d of this.dancers) { d.object.visible = false; d.dance(0); }
    this.setCrowd(0);
    this.setHud('');
  }

  private setCrowd(n: number) {
    if (this.crowdShown === n) return;
    this.crowdShown = n;
    this.crowd.visible = n > 0;
    this.crowd.count = n;
    for (let i = 0; i < n; i++) {
      _m.makeTranslation(CROWD_SPOTS[i][0], 0.95, CROWD_SPOTS[i][1]);
      this.crowd.setMatrixAt(i, _m);
      this.crowd.setColorAt(i, _c.setHex(CROWD_COLS[i % CROWD_COLS.length]));
    }
    this.crowd.instanceMatrix.needsUpdate = true;
  }

  private join() {
    if (!this.live || this.joined) return;
    this.joined = true;
    this.beats = 0;
    this.paid = false;
    this.game.hud.toast('YOU JOIN THE CREW', 'Hold the prompt on the downbeat');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private workBeat() {
    if (!this.live || !this.joined) return;
    if (this.beatOpen && !this.hitThisBeat) {
      this.hitThisBeat = true;
      this.beats++;
      this.setCrowd(Math.min(CROWD_MAX, 3 + this.beats));
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'east gate dance beat' });
      this.game.hud.toast(`BEAT ${this.beats}/${NEED}`, `+${PAY.petty} dollars - next downbeat`);
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.beats >= NEED && !this.paid) {
        this.paid = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'east gate dance set' });
        this.game.hud.toast('SET NAILED', `All ${NEED} beats - +${PAY.job} dollars`);
      }
    } else {
      this.remain = Math.max(0, this.remain - 10);
      this.game.hud.toast('OFF BEAT!', 'The crew only hits on the downbeat -10s');
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.remain <= 0) this.end();
    }
  }

  // 1 Hz beat check, only while live. Even ticks fire the downbeat, odd ticks close the window.
  private tickBeat() {
    if (!this.live) return;
    if (this.phase === 0) {
      this.beatOpen = true;
      this.hitThisBeat = false;
      this.pulse = 1;
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.25, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      if (this.beatOpen && this.joined && !this.hitThisBeat) {
        this.remain = Math.max(0, this.remain - 10);
        this.game.hud.toast('MISSED BEAT', 'Hold on the downbeat -10s');
        if (this.remain <= 0) { this.end(); return; }
      }
      this.beatOpen = false;
    }
    this.phase = 1 - this.phase;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;

    if (!this.live && this.game.time >= this.nextAuto) {
      this.nextAuto = this.game.time + 300; // every 5 real minutes
      this.start();
    }

    if (this.live) {
      this.remain -= d;
      if (this.remain <= 0) { this.end(); }
      else {
        this.acc += d;
        if (this.acc >= 1) { this.acc -= 1; this.tickBeat(); }
        this.pulse = Math.max(0, this.pulse - d * 1.6);
        const scale = 4 + (this.beatOpen ? this.pulse * 0.7 : 0);
        if (Math.abs(scale - this.lastRingScale) > 0.01) {
          this.lastRingScale = scale;
          this.ring.set(CX, 0.05, CZ, scale, 0);
        }
        this.game.frameBlips.push(this.blip);
        const p = this.game.player.position;
        const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 196;
        if (!this.game.dead && !this.game.player.vehicle && near) {
          (this.game as any).interact?.offer({
            id: 'midline-east-gate-dance', x: CX, y: 1, z: CZ, r: 8, priority: 4,
            hold: this.joined ? 0.6 : 0,
            label: this.joined
              ? (this.beatOpen ? `BEAT! Hold - ${this.beats}/${NEED}` : `Wait for the beat - ${this.beats}/${NEED}`)
              : `Join the dance - 6 beats, ${PAY.job} dollars`,
            act: () => { if (this.joined) this.workBeat(); else this.join(); },
          });
          this.setHud(this.joined
            ? (this.beatOpen ? `BEAT! Hold now - ${this.beats}/${NEED}, ${Math.ceil(this.remain)}s` : `Wait for the beat - ${this.beats}/${NEED}, ${Math.ceil(this.remain)}s`)
            : `DANCE - join on the beat - ${PAY.job} dollars`);
        } else this.setHud('');
      }
    } else {
      this.setHud('');
      if (this.lastRingScale !== 4) { this.lastRingScale = 4; this.ring.set(CX, 0.05, CZ, 4, 0); }
    }

    if (dx * dx + dz * dz < 120 * 120) for (const dancer of this.dancers) dancer.update(d);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, beats: this.beats, need: NEED, joined: this.joined, beatOpen: this.beatOpen, remain: Math.max(0, Math.ceil(this.remain)), crowd: this.crowdShown };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    for (const d of this.dancers) d.dance(0);
    this.game.gfx.scene.remove(this.group);
    this.speakerGeo?.dispose();
    this.ring?.remove();
    this.crowd?.dispose();
    this.hud?.remove();
    delete (this.game as any).midlineEastGateDance;
  }
}
