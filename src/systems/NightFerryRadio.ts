import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import type { MusicBus, MusicStation } from '../audio/MusicBus';

/**
 * Night Ferry Radio - one station, one caller, one tip (backlog S1683).
 * 22:00-02:00 at the ferry desk (-369, 663). A caller phones in and asks for a
 * station by name. Read the request, pick it on the phone, then play the pick
 * at the desk: right station pays a tip, wrong station makes them hang up and
 * the next caller waits much longer. Playing through game.music when it is
 * available; the tip still banks when it is not (local radio kit fallback).
 */

const CX = -369, CZ = 663;
const NEAR = 300;
const RING_SECS = 30;
const LIVE_SECS = 45;
const BASE_WAIT = 12;
const WRONG_WAIT = 40;

const CALLERS = [
  { name: 'Mara the ferryman', line: 'Night crossing, cold deck. Put something on that will not scare the gulls.' },
  { name: 'Old Tomas', line: 'I have waited forty years for a ferry that plays proper music. Do not rush me.' },
  { name: 'Juno, deckhand', line: 'Last boat in, last song out. Make it count, DJ.' },
  { name: 'Priya the night nurse', line: 'Shift over, ferry due. I need a station to carry me home.' },
  { name: 'Silas, harbour watch', line: 'Fog, lights, diesel hum. Give me the one that fits the water.' },
  { name: 'Kit the stowaway', line: 'No name, no ID, one request. You know the drill.' },
];

const FALLBACK_STATIONS: MusicStation[] = [
  { id: 'lowtide', name: 'LOWTIDE', freq: '88.1', genre: 'Lo-fi beats', colour: '#7fb7ff', tagline: '', tracks: [] },
  { id: 'neon', name: 'NEON FM', freq: '101.7', genre: 'Synthwave', colour: '#ff3cac', tagline: '', tracks: [] },
  { id: 'funktion', name: 'FUNKTION', freq: '94.3', genre: 'Funk & fusion', colour: '#ffb347', tagline: '', tracks: [] },
  { id: 'costa', name: 'COSTA BRISA', freq: '99.5', genre: 'Bossa & beach lounge', colour: '#2ee6c5', tagline: '', tracks: [] },
  { id: 'island', name: 'ISLAND PULSE', freq: '105.9', genre: 'Reggae & island grooves', colour: '#7cff6b', tagline: '', tracks: [] },
  { id: 'redline', name: 'REDLINE 97', freq: '97.1', genre: 'Rock & drive', colour: '#ff4b3a', tagline: '', tracks: [] },
  { id: 'afterglow', name: 'AFTERGLOW', freq: '103.3', genre: 'House & dance-pop', colour: '#b26bff', tagline: '', tracks: [] },
  { id: 'backbeat', name: 'BACKBEAT 91', freq: '91.7', genre: 'Instrumental hip-hop', colour: '#ffe14d', tagline: '', tracks: [] },
  { id: 'smoke', name: 'SMOKE & KEYS', freq: '107.5', genre: 'Jazz', colour: '#d9a066', tagline: '', tracks: [] },
];

type State = 'idle' | 'ringing' | 'live' | 'cooldown';
const WOOD = 0x9a7b58, CREAM = 0xf2ece0, SEA = 0x5f9a94, NAVY = 0x24384e;
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z); return tint(flat(g), hex);
}

export class NightFerryRadio implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private raft = new THREE.Group();
  private onAir: THREE.Mesh | null = null;
  private onAirTex: THREE.CanvasTexture | null = null;
  private onAirMat: THREE.MeshBasicMaterial | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private lampMat = mats.unique({ color: 0x330000, emissive: 0xff3020, emissiveIntensity: 1.2, roughness: 0.4 });
  private dialMat = mats.unique({ color: 0x201410, emissive: 0xffc27a, emissiveIntensity: 1.2, roughness: 0.4 });
  private blip: Blip = { x: CX, z: CZ, color: '#ff3cac', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private state: State = 'idle';
  private wait = 6; // seconds until next caller (1 Hz tick)
  private phaseT = 0; // seconds left in ringing / live
  private caller: { name: string; line: string } | null = null;
  private requested: MusicStation | null = null;
  private pick: MusicStation | null = null;
  private tunedId: string | null = null;
  private streak = 0;
  private earned = 0;
  private acc = 0;
  private ringColor = 0xff3cac;

  constructor(private game: Game) {
    (game as any).nightFerryRadio = this;
    this.group.name = 'night-ferry-radio';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.build();
    this.group.add(this.raft);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3.2, color: 0xff3cac, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3d9;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'ferry-radio', name: 'FERRY RADIO', glyph: 'R', bg: '#8e1b4e',
          rows: () => this.rows(),
        });
      } catch { /* phone app is optional */ }
    }
  }

  // Visitor sees (no run): a pirate radio raft - planks on drums, hut with one lit window, 9 m mast, hammock.
  private build() {
    const P: THREE.BufferGeometry[] = [];
    const dy = 0.25; // raft deck over the water
    for (let i = 0; i < 6; i++) P.push(part(new THREE.BoxGeometry(5.4, 0.12, 0.72), CX, dy, CZ - 2.2 + i * 0.88, i % 2 ? WOOD : 0x8a6a48));
    for (const [dx, dz] of [[-1.8, -1.6], [1.8, -1.6], [-1.8, 1.6], [1.8, 1.6], [0, 0]] as const)
      P.push(part(new THREE.CylinderGeometry(0.42, 0.42, 0.7, 10), CX + dx, -0.1, CZ + dz, 0x6b4f34));
    // Hut: weathered boards, pitched roof, one lit window (dialMat).
    P.push(part(new THREE.BoxGeometry(2.4, 1.9, 2.0), CX - 0.6, dy + 0.95, CZ - 0.6, SEA));
    P.push(part(new THREE.BoxGeometry(2.7, 0.12, 2.3), CX - 0.6, dy + 2.0, CZ - 0.6, 0x6b4f34, 0, 0, 0.12));
    P.push(part(new THREE.BoxGeometry(0.7, 1.5, 0.08), CX - 0.6, dy + 0.75, CZ + 0.45, NAVY)); // door
    P.push(part(new THREE.BoxGeometry(0.55, 0.55, 0.06), CX + 0.5, dy + 1.35, CZ + 0.45, 0xffe0a8)); // window frame
    // Mast 9 m with stays and a slow red lamp, radio console, hammock.
    P.push(part(new THREE.CylinderGeometry(0.06, 0.08, 9, 8), CX + 1.6, dy + 4.5, CZ - 0.8, WOOD, 0.04, 0, 0.03));
    P.push(part(new THREE.CylinderGeometry(0.02, 0.02, 7.4, 6), CX + 0.8, dy + 4.4, CZ - 0.8, 0x555a60, 0, 0, 0.42));
    P.push(part(new THREE.CylinderGeometry(0.02, 0.02, 7.4, 6), CX + 2.4, dy + 4.4, CZ - 0.8, 0x555a60, 0, 0, -0.42));
    P.push(part(new THREE.CylinderGeometry(0.02, 0.02, 7.0, 6), CX + 1.6, dy + 4.3, CZ + 0.9, 0x555a60, 0.45, 0, 0));
    P.push(part(new THREE.BoxGeometry(0.9, 0.45, 0.4), CX + 0.4, dy + 0.35, CZ + 1.6, 0x2a2f38)); // console
    P.push(part(new THREE.BoxGeometry(1.9, 0.05, 0.6), CX + 0.6, dy + 0.55, CZ + 2.2, CREAM, 0.12, 0, 0)); // hammock
    P.push(part(new THREE.CylinderGeometry(0.04, 0.04, 1.4, 6), CX + 0.6, dy + 0.6, CZ + 1.55, WOOD, 0.4, 0, 0));
    P.push(part(new THREE.CylinderGeometry(0.04, 0.04, 1.4, 6), CX + 0.6, dy + 0.6, CZ + 2.85, WOOD, -0.4, 0, 0));
    const geo = mergeGeometries(P, false);
    P.forEach((g) => g.dispose());
    if (geo) { this.myGeos.push(geo); const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 })); m.castShadow = false; this.raft.add(m); }
    const win = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.42, 0.05), this.dialMat);
    win.position.set(CX + 0.5, dy + 1.35, CZ + 0.48); win.castShadow = false; this.raft.add(win);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 8), this.lampMat);
    lamp.position.set(CX + 1.6, dy + 9.1, CZ - 0.8); lamp.castShadow = false; this.raft.add(lamp);
    props.add(this.group, 'sign', { x: CX - 3.4, y: dy, z: CZ - 1.8, rotY: 0.3, text: 'LAST\nFERRY', color: NAVY });
    // ON AIR - small red letters, only while a call is live.
    try {
      const cv = document.createElement('canvas'); cv.width = 256; cv.height = 64;
      const c = cv.getContext('2d')!; c.fillStyle = '#1a0d0d'; c.fillRect(0, 0, 256, 64);
      c.fillStyle = '#ff3020'; c.font = '700 40px Rajdhani, Arial, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('ON AIR', 128, 34);
      this.onAirTex = new THREE.CanvasTexture(cv); this.onAirTex.colorSpace = THREE.SRGBColorSpace;
      this.onAirMat = new THREE.MeshBasicMaterial({ map: this.onAirTex });
      const g = new THREE.PlaneGeometry(1.1, 0.28); this.myGeos.push(g);
      this.onAir = new THREE.Mesh(g, this.onAirMat);
      this.onAir.position.set(CX - 0.6, dy + 2.35, CZ + 0.45); this.onAir.visible = false; this.raft.add(this.onAir);
    } catch { this.onAir = null; }
  }

  private music(): MusicBus | undefined { return (this.game as any).music as MusicBus | undefined; }

  private stations(): MusicStation[] {
    const m = this.music();
    if (m?.available) { const live = m.stations(); if (live.length) return live; }
    return FALLBACK_STATIONS;
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 22 || h < 2; }

  private snd(path: string, vol = 0.45) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, 1.5, CZ) }); } catch { /* optional */ }
  }

  private newCall() {
    const pool = this.stations();
    const current = this.music()?.station;
    const choices = pool.filter((s) => s.id !== current);
    this.requested = choices.length ? choices[Math.floor(Math.random() * choices.length)] : pool[0] ?? FALLBACK_STATIONS[0];
    this.caller = CALLERS[Math.floor(Math.random() * CALLERS.length)];
    this.pick = null;
    this.state = 'ringing';
    this.phaseT = RING_SECS;
    this.setRing(true, 0xff3cac);
    this.snd('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
    this.game.hud.toast('INCOMING CALL', `${this.caller.name} wants ${this.requested.name}`);
  }

  private setRing(on: boolean, color: number) {
    if (this.ringColor !== color) { this.ringColor = color; this.ring.setColor(color); }
    this.ring.setVisible(on);
  }

  start() {
    if (this.disposed || this.state === 'ringing' || this.state === 'live') return;
    this.newCall();
  }

  stop() { if (!this.disposed) this.endCall(false, true); }

  private accept() {
    if (this.state !== 'ringing' || !this.caller || !this.requested) return;
    this.state = 'live';
    this.phaseT = LIVE_SECS;
    this.setRing(true, 0xffd23f);
    this.snd('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
    this.game.hud.toast(`${this.caller.name.toUpperCase()} ON AIR`, `Play ${this.requested.name} at the desk`);
    const d = (this.game as any).dialogue;
    if (d && typeof d.play === 'function') {
      try {
        d.play([
          { who: this.caller.name, text: this.caller.line },
          { who: 'player', text: `Put ${this.requested.name} on, ${this.requested.freq}.` },
        ]).catch(() => { /* dialogue is optional */ });
      } catch { /* dialogue is optional */ }
    }
  }

  private decline() {
    if (this.state !== 'ringing') return;
    this.game.hud.toast('CALL DECLINED', 'The line goes quiet. Next caller later.');
    this.endCall(false, false);
    this.wait = WRONG_WAIT;
  }

  private endCall(_played: boolean, silent: boolean) {
    if (this.state === 'idle') return;
    this.state = 'cooldown';
    this.caller = null; this.requested = null; this.pick = null;
    this.setRing(false, this.ringColor);
    if (!silent) this.game.hud.toast('CALL OVER', '');
    this.wait = this.state === 'cooldown' ? WRONG_WAIT : BASE_WAIT;
  }

  private hangUp(reason: string) {
    this.streak = 0;
    this.snd('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
    this.game.hud.toast('CALLER HUNG UP', reason);
    this.endCall(false, true);
    this.wait = WRONG_WAIT;
  }

  private tune(id: string) {
    const m = this.music();
    if (!m) return false;
    const start = () => {
      if (this.disposed) return;
      if (!this.game.player?.vehicle) m.setVoicing('full');
      if (m.play(id)) { this.tunedId = id; }
    };
    if (m.available) { start(); return true; }
    try { Promise.resolve(m.allowPhone()).then(start).catch(() => { /* local kit fallback */ }); } catch { /* local kit fallback */ }
    return true; // phone unlock requested; judged as played either way
  }

  private playPick() {
    if (this.state !== 'live' || !this.requested) return;
    if (!this.pick) { this.game.hud.toast('NO PICK YET', 'Pick a station on the phone, then play it here'); return; }
    const right = this.pick.id === this.requested.id;
    this.tune(this.pick.id);
    if (right) {
      const tip = PAY.job + Math.min(4, this.streak) * 20;
      this.streak++;
      this.earned += tip;
      this.game.bus.emit('cash', { amount: tip, reason: 'night ferry radio tip' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'night-ferry-radio', text: `Tip banked: ${this.requested.name}` });
      this.snd('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.5);
      this.game.hud.toast('TIP BANKED', `+${tip} dollars for ${this.requested.name}`);
      this.endCall(true, true);
      this.wait = BASE_WAIT + Math.floor(Math.random() * 9);
    } else {
      this.hangUp(`${this.pick.name} was not what ${this.caller?.name ?? 'the caller'} asked for`);
    }
  }

  private atDesk(dist2: number) { return dist2 < 36; } // 6 m

  private rows(): { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] {
    const rows: { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] = [];
    const open = this.isOpen();
    if (this.state === 'ringing' && this.caller && this.requested) {
      rows.push({ t: `CALL: ${this.caller.name}`, s: `Wants ${this.requested.name} ${this.requested.freq} - ${this.requested.genre}`, c: '#ff3cac' });
      rows.push({ t: this.caller.line, s: 'Tap Take, then play it at the desk', dim: true });
      rows.push({ t: 'Take the call', s: `Play ${this.requested.name} - tip ${PAY.job} dollars`, act: () => this.accept() });
      rows.push({ t: 'Decline', s: 'Next caller waits longer', act: () => this.decline() });
    } else if (this.state === 'live' && this.caller && this.requested) {
      rows.push({ t: `${this.caller.name} ON AIR`, s: `Requested ${this.requested.name} ${this.requested.freq} - ${Math.max(0, Math.ceil(this.phaseT))}s patience`, c: '#ffd23f' });
      rows.push({ t: this.pick ? `Pick: ${this.pick.name}` : 'No pick yet', s: 'Wrong station = hang up + longer wait', dim: !this.pick });
    } else {
      rows.push({ t: open ? 'Line open' : 'Closed', s: open ? `Next caller in ${Math.max(0, Math.ceil(this.wait))}s` : '22:00-02:00', dim: !open, c: '#ff3cac' });
      rows.push({ t: 'Streak', s: `${this.streak} in a row - tips banked ${this.earned} dollars`, dim: true });
    }
    const p = this.game.player?.position;
    const nearDesk = p ? this.atDesk((p.x - CX) ** 2 + (p.z - CZ) ** 2) : false;
    for (const s of this.stations()) {
      const current = s.id === this.tunedId || this.music()?.station === s.id;
      const isReq = this.state === 'live' && this.requested?.id === s.id;
      rows.push({
        t: `${current ? '▶ ' : ''}${s.name}${isReq ? '  ★ requested' : ''}`,
        s: `${s.freq} · ${s.genre}${nearDesk ? ' · plays now' : ' · pick, then play at the desk'}`,
        c: s.colour,
        act: () => {
          if (this.state !== 'live') { this.game.hud.toast('NO LIVE CALL', 'Take a call first'); return; }
          this.pick = s;
          if (nearDesk) { this.playPick(); return; }
          this.snd('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.35);
          this.game.hud.toast('PICK READY', `${s.name} - play it at the desk`);
        },
      });
    }
    rows.push({ t: 'Play pick at desk', s: this.pick ? `${this.pick.name} armed` : 'Pick a station above first', dim: !this.pick, act: () => this.playPick() });
    return rows;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) return;
    const p = this.game.player.position;
    const nearDesk = this.atDesk((p.x - CX) ** 2 + (p.z - CZ) ** 2);

    // 1 Hz call logic.
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      const open = this.isOpen();
      if (this.state === 'idle' && open && !this.game.dead) {
        this.wait -= 1;
        if (this.wait <= 0) this.newCall();
      } else if (this.state === 'cooldown') {
        this.wait -= 1;
        if (this.wait <= 0) { this.state = 'idle'; this.wait = BASE_WAIT; }
      } else if (this.state === 'ringing') {
        this.phaseT -= 1;
        if (this.phaseT <= 0) this.hangUp('Nobody picked up');
      } else if (this.state === 'live') {
        this.phaseT -= 1;
        if (this.phaseT <= 0) this.hangUp('Out of patience - no station played');
      }
    }

    // Ring pulse (only while ringing, only when the camera is close).
    if (this.state === 'ringing' || this.state === 'live') {
      this.ring.set(CX, 0.06, CZ, 3.2 + Math.sin(this.game.time * 4) * 0.5);
    }
    // Desk dial breathes while a call is live.
    this.dialMat.emissiveIntensity = this.state === 'live' ? 1.4 + Math.sin(this.game.time * 5) * 0.5 : 1.2;
    this.lampMat.emissiveIntensity = 0.4 + 0.8 * (0.5 + 0.5 * Math.sin(this.game.time * 1.2)); // slow red lamp
    this.raft.position.y = Math.sin(this.game.time * 0.8) * 0.05;
    if (this.onAir) this.onAir.visible = this.state === 'live';

    if (this.state === 'ringing' || this.state === 'live') this.game.frameBlips.push(this.blip);

    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (onFoot && nearDesk) {
      if (this.state === 'ringing' && this.caller && this.requested) {
        (this.game as any).interact?.offer({
          id: 'night-ferry-take', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: `Take call - ${this.caller.name} wants ${this.requested.name}`,
          act: () => this.accept(),
        });
      } else if (this.state === 'live') {
        (this.game as any).interact?.offer({
          id: 'night-ferry-play', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: this.pick ? `Play ${this.pick.name} at the desk` : 'Play pick - choose a station on the phone first',
          act: () => this.playPick(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'night-ferry-listen', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: this.isOpen() ? 'Night Ferry Radio - line open, caller soon' : 'Night Ferry Radio - opens 22:00',
          act: () => this.game.hud.toast('NIGHT FERRY RADIO', this.isOpen() ? 'Open the FERRY RADIO phone app' : 'Opens 22:00-02:00'),
        });
      }
    }
    this.setHud(
      this.state === 'live' && this.requested && (nearDesk || (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 3600)
        ? `ON AIR - ${this.caller?.name ?? ''} wants ${this.requested.name} ${this.requested.freq}`
        : this.state === 'ringing' && this.requested && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 3600
          ? `INCOMING - ${this.caller?.name ?? ''} wants ${this.requested.name}`
          : '',
    );
  }

  busy(): boolean { return this.state === 'live' || this.state === 'ringing'; }

  debug() {
    return {
      active: this.state === 'live' || this.state === 'ringing',
      visible: this.group.visible,
      state: this.state,
      caller: this.caller?.name ?? null,
      requested: this.requested?.id ?? null,
      pick: this.pick?.id ?? null,
      tuned: this.tunedId,
      streak: this.streak,
      earned: this.earned,
    };
  }

  dispose() {
    this.disposed = true;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    for (const g of this.myGeos) g.dispose();
    this.onAirTex?.dispose(); this.onAirMat?.dispose();
    this.dialMat.dispose(); this.lampMat.dispose();
    delete (this.game as any).nightFerryRadio;
  }
}
