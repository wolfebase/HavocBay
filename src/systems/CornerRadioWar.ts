import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// Corner Radio War: louder wins the corner. Push your luck on volume -
// every track you play grows the crowd and the cash, while a rival station
// plays louder every 20 s until a cop or a complaint ends it. Four tracks
// bank the gig. Open 16:00-22:00, on foot, at a street-corner speaker.
const CX = 123, CZ = 328;          // anchor / blip (road z=328, east-west)
const SX = 123, SZ = 317;          // speaker on the north sidewalk
const NEAR = 260;
const OPEN_H = 16, CLOSE_H = 22;
const TRACK_TIME = 8;              // seconds a track rings out
const RIVAL_EVERY = 20;            // seconds between rival escalations
const MAX_CROWD = 6;
const TRACKS: { name: string; vibe: string }[] = [
  { name: 'Harbour Static', vibe: 'brass over surf noise' },
  { name: 'Neon Alley', vibe: 'driving synth, no brakes' },
  { name: 'Block Party Reel', vibe: 'live horns, crowd shouting' },
  { name: 'Last Call Anthem', vibe: 'the one everybody knows' },
];

export class CornerRadioWar implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private ring: InstHandle;
  private speaker!: THREE.Group;
  private coneMat!: THREE.MeshBasicMaterial;
  private cone!: THREE.Mesh<THREE.CircleGeometry>;
  private blip: Blip = { x: CX, z: CZ, color: '#ff4fd8', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private crowd: CharacterModel[] = [];
  private useCityPeds = false;

  private active = false;          // war live
  private playing = false;         // a track is ringing out
  private trackT = 0;
  private tracksPlayed = 0;
  private playingIdx = -1;
  private rivalLevel = 0;          // escalations so far
  private rivalT = 0;
  private crowdTarget = 0;
  private crowdShown = 0;
  private complaint = 0;            // 0..100, past 100 = complaint shuts you down
  private cooldown = 0;             // 10 s lockout after a complaint
  private acc = 0;                 // 1 Hz crowd / cop check
  private pulse = 0;
  private earned = 0;
  private best = 0;

  constructor(private game: Game) {
    (game as any).cornerRadioWar = this;
    this.group.name = 'corner-radio-war';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: SX, y: 0.06, z: SZ, scale: 5, color: 0xff4fd8, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3ee;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.loadBest();
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'corner-radio', name: 'CORNER RADIO', glyph: 'R', bg: '#c2189b',
        rows: () => this.rows(),
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endWar('You went down mid-set'); });
  }

  private loadBest() { try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-corner-radio') ?? '{}').best) || 0; } catch { /* first run */ } }
  private saveBest() { try { localStorage.setItem('havocbay-corner-radio', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const tint = (g: THREE.BufferGeometry, hex: number) => {
      const c = new THREE.Color(hex);
      const n = g.getAttribute('position').count;
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      return g;
    };
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z);
      parts.push(tint(g, hex));
    };
    // Speaker stack on a crate: two boxes, horns, a crate and a banner pole.
    box(1.1, 1.4, 0.8, SX, 0.7, SZ, 0x23232b);
    box(1.0, 1.0, 0.7, SX, 1.95, SZ, 0x35353f);
    box(0.5, 0.5, 0.1, SX, 2.15, SZ + 0.4, 0xff4fd8);
    box(0.3, 0.3, 0.1, SX - 0.25, 1.55, SZ + 0.45, 0xffe14d);
    box(0.3, 0.3, 0.1, SX + 0.25, 1.55, SZ + 0.45, 0xffe14d);
    box(1.2, 0.7, 1.2, SX, 0.35, SZ + 1.4, 0x8a5a3a);
    box(0.12, 3.2, 0.12, SX + 2.2, 1.6, SZ, 0x555a63);
    box(0.12, 3.2, 0.12, SX - 2.2, 1.6, SZ, 0x555a63);
    box(4.4, 0.55, 0.08, SX, 3.05, SZ, 0xc2189b);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.speaker = new THREE.Group(); this.speaker.add(mesh);
      this.group.add(this.speaker);
    } else this.speaker = new THREE.Group();
    // Sound cone: a flat disc that swells while a track rings out.
    this.coneMat = mats.uniqueBasic({ color: 0xff4fd8, transparent: true, opacity: 0.22, depthWrite: false });
    this.myMats.push(this.coneMat);
    this.cone = new THREE.Mesh(new THREE.CircleGeometry(1, 24).rotateX(-Math.PI / 2), this.coneMat);
    this.geos.push(this.cone.geometry);
    this.cone.position.set(SX, 0.1, SZ);
    this.cone.renderOrder = 1;
    this.group.add(this.cone);
  }

  private openHours() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private rows() {
    const head: { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] = [
      { t: 'CORNER RADIO WAR', s: this.active ? `Track ${Math.min(this.tracksPlayed + 1, 4)}/4 - rival louder x${this.rivalLevel} - complaint ${Math.round(this.complaint)}%` : this.openHours() ? 'Open 16:00-22:00 - louder wins the corner' : 'Closed - opens 16:00', c: '#ff9bee' },
      { t: 'Start the war', s: this.active ? 'Already live' : this.cooldown > 0 ? `${Math.ceil(this.cooldown)} s lockout` : `${PAY.gig} dollars for 4 tracks`, dim: this.active || this.cooldown > 0, act: () => this.startWar() },
    ];
    const tracks = TRACKS.map((tr, i) => ({
      t: `${i + 1}. ${tr.name}`, s: i < this.tracksPlayed ? 'Played - crowd grew' : i === this.tracksPlayed ? `${tr.vibe} - ${i === 3 ? PAY.gig : PAY.petty} dollars` : tr.vibe,
      c: i === this.tracksPlayed ? '#ffd23f' : undefined, dim: !this.active || i !== this.tracksPlayed || this.playing, act: () => this.playTrack(i),
    }));
    return [...head, ...tracks];
  }

  busy(): boolean { return this.active || this.playing; }

  private startWar() {
    if (this.active || this.cooldown > 0) return;
    if (!this.openHours()) { this.game.hud.toast('CORNER RADIO', 'Opens 16:00 - closes 22:00'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT', 'Park up and work the corner'); return; }
    if (this.game.dead) return;
    this.active = true; this.playing = false; this.tracksPlayed = 0;
    this.rivalLevel = 0; this.rivalT = 0; this.complaint = 0; this.crowdTarget = 1; this.earned = 0; this.playingIdx = -1;
    this.useCityPeds = typeof (this.game as any).pedestrians?.spawnAt === 'function';
    if (this.useCityPeds) this.inviteCityPeds();
    this.game.bus.emit('mission', { kind: 'start', id: 'corner-radio-war', text: 'Out-play the rival station: 4 tracks' });
    this.game.hud.toast('CORNER RADIO WAR', 'Pick a track - every play grows the crowd');
    this.setHud('RADIO WAR - pick a track');
  }

  private inviteCityPeds() {
    const peds = (this.game as any).pedestrians as { spawnAt?: (x: number, z: number, yaw: number, kind: string, setup: (p: any) => void) => unknown; goTo?: (p: any, x: number, z: number, cb: any, speed?: number) => void; beh?: { setAct?: (p: any, act: string, dur: number, yaw: number | null) => void } } | undefined;
    if (!peds?.spawnAt) return;
    try {
      for (let k = 0; k < MAX_CROWD; k++) {
        const a = (k / MAX_CROWD) * Math.PI * 2;
        const p: any = peds.spawnAt(SX + Math.cos(a) * 5.5, SZ + Math.sin(a) * 5.5, 0, 'casual', (q: any) => { q.speed = 1; });
        if (p && peds.goTo) peds.goTo(p, SX + Math.cos(a) * 4.2, SZ + Math.sin(a) * 4.2, (q: any) => peds.beh?.setAct?.(q, 'watch', 60, Math.atan2(SZ - q.position.z, SX - q.position.x)), 1.4);
      }
    } catch { /* decorative only; local crowd peds still show */ }
  }

  private playTrack(idx: number) {
    if (!this.active) { this.startWar(); if (!this.active) return; }
    if (this.playing || idx !== this.tracksPlayed) return;
    if (!this.openHours()) { this.endWar('The corner closed for the night'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT', 'You cannot DJ from a car'); return; }
    this.playing = true; this.playingIdx = idx; this.trackT = TRACK_TIME;
    this.pulse = 0;
    const m = (this.game as any).music;
    if (m && typeof m.setMood === 'function') { try { m.setMood('drive'); } catch { /* music optional */ } }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(SX, 1.5, SZ) });
    this.game.hud.toast(`NOW PLAYING ${idx + 1}/4`, TRACKS[idx].name);
  }

  private finishTrack() {
    this.playing = false; this.tracksPlayed++;
    const last = this.tracksPlayed >= TRACKS.length;
    if (last) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'corner radio gig' });
      this.earned += PAY.gig;
      this.game.hud.toast('GIG BANKED', `+${PAY.gig} dollars - you owned the corner`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'corner-radio-war' });
      if (this.tracksPlayed > this.best) { this.best = this.tracksPlayed; this.saveBest(); }
      this.active = false; this.clearLocalCrowd();
      this.setHud('');
      return;
    }
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'corner radio track' });
    this.earned += PAY.petty;
    this.complaint = Math.min(100, this.complaint + 30);
    this.crowdTarget = Math.min(MAX_CROWD, 1 + this.tracksPlayed);
    this.game.hud.toast(`TRACK ${this.tracksPlayed}/4`, `+${PAY.petty} dollars - crowd ${this.crowdTarget} strong`);
  }

  private endWar(reason: string) {
    if (!this.active && !this.playing) return;
    this.active = false; this.playing = false;
    this.clearLocalCrowd();
    this.game.bus.emit('mission', { kind: 'fail', id: 'corner-radio-war' });
    this.game.hud.toast('WAR OVER', reason);
    this.setHud('');
  }

  private onComplaint() {
    this.game.wanted.addHeat(25);
    this.cooldown = 10;
    this.active = false; this.playing = false;
    this.clearLocalCrowd();
    this.game.bus.emit('mission', { kind: 'fail', id: 'corner-radio-war' });
    this.game.hud.toast('COMPLAINT!', '10 s lockout and 25 heat - the neighbours won');
    this.setHud('');
  }

  private ensureCrowd() {
    if (this.useCityPeds || this.disposed) return;
    while (this.crowd.length < this.crowdTarget) {
      const i = this.crowd.length;
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.13));
      const a = (i / MAX_CROWD) * Math.PI * 2 + 0.4;
      m.object.position.set(SX + Math.cos(a) * 4.2, 0, SZ + Math.sin(a) * 4.2);
      m.object.rotation.y = Math.atan2(SX - m.object.position.x, SZ - m.object.position.z);
      m.whenReady.then(() => { if (!this.disposed) m.play('dance', 0); }).catch(() => {});
      this.group.add(m.object);
      this.crowd.push(m);
    }
    this.crowdShown = this.crowd.length;
  }

  private clearLocalCrowd() {
    for (const m of this.crowd) this.group.remove(m.object); // CharacterModel has no dispose(); geometries are shared/cached
    this.crowd.length = 0;
    this.crowdTarget = 0; this.crowdShown = 0;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    if (this.openHours()) this.game.frameBlips.push(this.blip);

    if (this.cooldown > 0) { this.cooldown -= d; if (this.cooldown <= 0) this.cooldown = 0; }

    // 1 Hz: crowd growth, rival escalation, cop check.
    this.acc += d;
    if (this.acc >= 1) {
      this.acc = 0;
      if (this.active) {
        if (!this.openHours()) { this.endWar('The corner closed for the night'); }
        else {
        this.rivalT += 1;
        if (this.rivalT >= RIVAL_EVERY) {
          this.rivalT = 0; this.rivalLevel++;
          this.complaint = Math.min(100, this.complaint + 8);
          if (this.rivalLevel >= 4) { this.endWar('Rival station went louder four times'); }
          else this.game.hud.toast('RIVAL ESCALATES', `Rival louder x${this.rivalLevel} - play a track now`);
        }
        this.ensureCrowd();
        if (this.game.wanted.level >= 3) this.endWar('Cops shut the corner down');
        else if (this.complaint >= 100) this.onComplaint();
        }
      }
    }

    // Track playback.
    if (this.playing) {
      this.trackT -= d; this.pulse += d;
      const beat = 0.5 + 0.5 * Math.sin(this.pulse * 6.28 * 2.4);
      this.cone.scale.setScalar(3 + beat * 5);
      this.coneMat.opacity = 0.14 + beat * 0.18;
      this.speaker.scale.setScalar(1 + beat * 0.03);
      if (this.trackT <= 0) {
        this.cone.scale.setScalar(1); this.coneMat.opacity = 0.1; this.speaker.scale.setScalar(1);
        this.finishTrack();
      }
    } else {
      this.cone.scale.setScalar(this.active ? 2.5 : 1.4);
      this.coneMat.opacity = this.active ? 0.2 : 0.1;
    }

    for (const m of this.crowd) m.update(d);

    // Offers: start / next track, on foot, near the speaker.
    const p = this.game.player.position;
    const atSpeaker = (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 36;
    if (atSpeaker && !this.game.player.vehicle && !this.game.dead && this.openHours() && this.cooldown <= 0) {
      if (!this.active) {
        (this.game as any).interact?.offer({ id: 'corner-radio-start', x: SX, y: 1, z: SZ, r: 6, priority: 3, label: `Start the radio war - ${PAY.gig} dollars for 4 tracks`, act: () => this.startWar() });
      } else if (!this.playing) {
        (this.game as any).interact?.offer({ id: 'corner-radio-play', x: SX, y: 1, z: SZ, r: 6, priority: 3, label: `Play track ${this.tracksPlayed + 1}: ${TRACKS[this.tracksPlayed].name}`, act: () => this.playTrack(this.tracksPlayed) });
      }
    }
    if (this.active && !this.playing && atSpeaker) {
      this.setHud(`RADIO WAR ${this.tracksPlayed}/4 - rival x${this.rivalLevel} - complaint ${Math.round(this.complaint)}% - pick a track`);
    } else if (this.playing) {
      this.setHud(`NOW PLAYING ${this.playingIdx + 1}/4 - ${TRACKS[this.playingIdx].name} - ${Math.ceil(this.trackT)}s`);
    } else if (this.cooldown > 0) {
      this.setHud(`COMPLAINT LOCKOUT - ${Math.ceil(this.cooldown)}s`);
    } else if (atSpeaker && this.openHours()) {
      this.setHud('CORNER RADIO - open 16:00-22:00');
    } else this.setHud('');
  }

  debug() {
    return { active: this.active, visible: this.group.visible, tracks: this.tracksPlayed, rival: this.rivalLevel, crowd: this.crowdShown, complaint: Math.round(this.complaint), playing: this.playing, best: this.best };
  }

  dispose() {
    this.disposed = true;
    this.clearLocalCrowd();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).cornerRadioWar;
  }
}
