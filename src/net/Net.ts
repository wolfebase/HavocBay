/**
 * S413 [N2] — net core + the Loopback Room. Zero cost in `off` mode.
 * Modes (pickNetMode): `?auto` (the live stream) is never online (only `&net=loop`); `?offline` -> 'off';
 * `?online` / `?online=<ws url>` -> 'ws' (WsTransport connects); `?net=loop` -> 'loop' (fake server, 6 echo bots);
 * otherwise a production build (served by the game server, [S9]) is 'ws' and the dev server is 'off'.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { FLAG, MSG, NET_VERSION, REC_BYTES, SNAP_HEADER, STATE_BYTES, VEH_KINDS, newState, readRecord, readSnapshotHeader, writeRecord, writeSnapshotHeader, writeState } from './protocol';
import type { LookData, NetState, S2C } from './protocol';
import { randomLook } from '../entities/CharacterModel';
import type { Look } from '../entities/CharacterModel';

export interface Transport {
  readonly open: boolean;
  send(d: ArrayBuffer | string): void;
  close(): void;
  onMessage: (d: ArrayBuffer | string) => void;
}

export interface SampleOut { x: number; y: number; z: number; yaw: number; vx: number; vy: number; vz: number; flags: number; anim: number; vehKind: number; seat: number; qx: number; qy: number; qz: number; qw: number; }

export interface Remote {
  id: number; name: string; look: LookData | null; crew: string | undefined; passive: boolean;
  t: Float64Array; s: NetState[]; head: number; count: number; lastSeen: number;
}

const RING = 8;
const CHAT_LINES = [
  'anyone going to the drone show tonight?', 'race you to the pier', 'who parked a bus on the tram line?',
  'the diner pie is worth the trip, trust me', 'just saw a balloon over the farms', 'beach or docks first?',
  'someone call a boat, i want the sunset', 'driving the avenue, come join', 'the sky looks gold right now',
  'pigeons in the plaza are fearless today', 'i lost my car again, help', 'anyone up for a sunset drive?',
  'the market stalls are out early', 'just fed a stray cat, best day', 'who heard that thunder?',
  'pier at seven, no excuses', 'the lighthouse beam is on', 'new paint, what do you think?',
  'i am chasing a kite, wish me luck', 'the cafe coffee is dangerous', 'slow down on the bridge please',
  'found a shortcut through the alleys', 'the gulls stole my sandwich', 'nice weather for a walk',
  'i dare you to jump that ramp', 'the parade is coming again', 'let us race to the island',
  'who is driving that monster truck?', 'the night market smells amazing', 'one more lap around the block',
];

interface Bot { id: number; name: string; look: Look; female: boolean; kind: 'walk' | 'car'; radius: number; speed: number; phase: number; dir: number; }

export class LoopbackTransport implements Transport {
  open = true;
  onMessage: (d: ArrayBuffer | string) => void = () => undefined;
  private readonly bots: Bot[] = [];
  private snapTimer = 0;
  private chatTimer = 25 + Math.random() * 10;
  private acc = 0;

  constructor() {
    const names = ['NeonMoth', 'Captain_Rust', 'pier_rat', 'SaltyGiulia', 'DockRunner', 'vesper_vic'];
    for (let i = 0; i < 6; i++) {
      const female = i % 2 === 1;
      const look = randomLook('casual', female, () => 0.13 + i * 0.11);
      this.bots.push(i < 5
        ? { id: 101 + i, name: names[i], look, female, kind: 'walk', radius: 8 + i * 4.5, speed: 1.3 + (i % 3) * 0.25, phase: i * 1.31, dir: i % 2 ? -1 : 1 }
        : { id: 106, name: names[i], look, female, kind: 'car', radius: 0, speed: 12, phase: 0, dir: 1 });
    }
  }

  start(): void {
    const players = this.bots.map(b => ({ id: b.id, name: b.name, look: b.look as unknown as LookData, crew: undefined, passive: false }));
    this.onMessage(JSON.stringify({ t: 'welcome', id: 1, shard: 'loop', serverMs: performance.now(), clock: 0, rate: 1, weather: 'clear', players }));
  }

  send(d: ArrayBuffer | string): void {
    if (typeof d !== 'string') return;
    let o: any;
    try { o = JSON.parse(d); } catch { return; }
    if (o?.t === 'ping') { this.onMessage(JSON.stringify({ t: 'pong', c: o.c, s: performance.now() })); return; }
    if (o?.t === 'chat' || o?.t === 'emote' || o?.t === 'ev') {
      const name = (() => { try { return localStorage.getItem('hb.net.name') || 'You'; } catch { return 'You'; } })();
      this.onMessage(JSON.stringify({ ...o, id: 1, name }));
    }
  }

  close(): void { this.open = false; }

  tick(dt: number): void {
    this.acc += dt;
    while (this.acc >= 0.05) {
      this.acc -= 0.05;
      this.snapTimer += 0.05;
      for (const b of this.bots) {
        if (b.kind === 'walk') b.phase += (b.speed / b.radius) * b.dir * 0.05;
        else b.phase += b.speed * 0.05 * b.dir;
        if (b.kind === 'car' && (b.phase > 150 || b.phase < -150)) b.dir *= -1;
      }
      if (this.snapTimer >= 0.05) { this.snapTimer = 0; this.emitSnapshot(); }
    }
    this.chatTimer -= dt;
    if (this.chatTimer <= 0) {
      this.chatTimer = 25 + Math.random() * 20;
      const b = this.bots[Math.floor(Math.random() * 5)];
      this.onMessage(JSON.stringify({ t: 'chat', id: b.id, name: b.name, ch: 'near', text: CHAT_LINES[Math.floor(Math.random() * CHAT_LINES.length)], ts: performance.now() }));
    }
  }

  private emitSnapshot(): void {
    const buf = new ArrayBuffer(SNAP_HEADER + REC_BYTES * this.bots.length);
    const dv = new DataView(buf);
    const now = performance.now();
    writeSnapshotHeader(dv, 0, this.bots.length, now);
    this.bots.forEach((b, i) => {
      const s = newState();
      if (b.kind === 'walk') {
        s.x = 11.5 + Math.cos(b.phase) * b.radius; s.z = 22 + Math.sin(b.phase) * b.radius; s.y = 0.18;
        s.yaw = b.phase + (b.dir > 0 ? Math.PI / 2 : -Math.PI / 2);
        s.vx = -Math.sin(b.phase) * b.speed * b.dir; s.vz = Math.cos(b.phase) * b.speed * b.dir;
        s.anim = 1; s.health = 100;
      } else {
        const zz = b.phase; // z along road x = 2.2, ping-pong -150..150
        s.x = 2.2; s.z = zz; s.y = 0.64; s.yaw = b.dir > 0 ? 0 : Math.PI;
        s.vz = b.speed * b.dir; s.flags = FLAG.VEH; s.vehKind = VEH_KINDS.indexOf('sedan'); s.health = 100;
      }
      writeRecord(dv, SNAP_HEADER + i * REC_BYTES, b.id, s);
    });
    this.onMessage(buf);
  }
}

/** The one place that decides whether this page plays online. */
export function pickNetMode(search: string, dev: boolean): 'off' | 'loop' | 'ws' {
  const p = new URLSearchParams(search);
  if (p.has('auto')) return p.get('net') === 'loop' ? 'loop' : 'off'; // the stream page never goes online
  if (p.has('offline')) return 'off';
  if (p.has('online')) return 'ws';
  if (p.get('net') === 'loop') return 'loop';
  return dev ? 'off' : 'ws';
}

export class Net implements System {
  mode: 'off' | 'loop' | 'ws' = 'off';
  online = false;
  localId = 1;
  players = new Map<number, Remote>();
  ghostsOff = false;

  private readonly game: Game;
  private transport: Transport | null = null;
  private readonly listeners = new Map<string, ((msg: any) => void)[]>();
  private offset = 0;
  private clockSynced = false;
  private rtt = 0;
  private seq = 0;
  private sendTimer = 0;
  private pingTimer = 0;
  private sendBuf = new ArrayBuffer(STATE_BYTES);
  private readonly scratch = newState();
  private lastPos = new THREE.Vector3(1e9, 0, 0);
  private lastFlags = -1;
  private stillSince = 0;
  private sentThisSec = 0; private recvThisSec = 0;
  private sentRate = 0; private recvRate = 0; private secAcc = 0;
  private ghostMesh: THREE.InstancedMesh | null = null;
  private ghostCount = 0;
  private readonly m4 = new THREE.Matrix4();
  private readonly q4 = new THREE.Quaternion();
  private readonly v3 = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly s3 = new THREE.Vector3(1, 1, 1);
  private readonly outSample: SampleOut = { x: 0, y: 0, z: 0, yaw: 0, vx: 0, vy: 0, vz: 0, flags: 0, anim: 0, vehKind: 255, seat: 0, qx: 0, qy: 0, qz: 0, qw: 1 };
  private readonly chrono = new Int32Array(RING);

  constructor(game: Game) {
    (game as any).net = this;
    this.game = game;
    this.mode = pickNetMode(location.search, !!import.meta.env.DEV);
    if (this.mode === 'off') return;
    if (this.mode === 'loop') {
      const lb = new LoopbackTransport();
      this.transport = lb;
      lb.onMessage = (d) => this.receive(d);
      lb.start();
      this.sendJson({ t: 'hello', v: NET_VERSION, name: 'You', look: {} });
      this.buildGhosts();
    }
  }

  setTransport(t: Transport): void {
    if (this.mode !== 'ws') return;
    this.transport = t;
    t.onMessage = (d) => this.receive(d);
    this.buildGhosts();
  }

  /** Forget every remote player (socket lost); the next welcome re-lists them. Listeners get a 'leave' each. */
  reset(): void {
    const ids = [...this.players.keys()];
    this.players.clear();
    for (const id of ids) this.emit('leave', { t: 'leave', id });
    this.online = false;
    this.clockSynced = false;
  }

  on(type: string, fn: (msg: any) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn); this.listeners.set(type, arr);
  }

  private emit(type: string, msg: any): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    for (const fn of arr) { try { fn(msg); } catch { /* listener must not kill net */ } }
  }

  sendJson(o: Record<string, unknown>): void {
    if (!this.transport?.open) return;
    this.transport.send(JSON.stringify(o));
    this.sentThisSec++;
  }

  serverNow(): number { return performance.now() + this.offset; }

  debug(): { active: boolean; visible: boolean; mode: string; players: number; rttMs: number; sentPerSec: number; recvPerSec: number } {
    return { active: this.mode !== 'off', visible: this.ghostCount > 0, mode: this.mode, players: this.players.size, rttMs: Math.round(this.rtt), sentPerSec: this.sentRate, recvPerSec: this.recvRate };
  }

  private makeRemote(id: number, name = '', look: LookData | null = null, crew?: string, passive = false): Remote {
    const r: Remote = { id, name, look, crew, passive, t: new Float64Array(RING), s: Array.from({ length: RING }, () => newState()), head: 0, count: 0, lastSeen: 0 };
    this.players.set(id, r);
    return r;
  }

  private pushRecord(id: number, serverMs: number, s: NetState): void {
    let r = this.players.get(id);
    if (!r) r = this.makeRemote(id);
    const i = r.head % RING;
    r.t[i] = serverMs;
    const dst = r.s[i];
    dst.flags = s.flags; dst.seq = s.seq; dst.x = s.x; dst.y = s.y; dst.z = s.z;
    dst.yaw = s.yaw; dst.pitch = s.pitch; dst.vx = s.vx; dst.vy = s.vy; dst.vz = s.vz;
    dst.anim = s.anim; dst.health = s.health; dst.vehKind = s.vehKind; dst.seat = s.seat;
    dst.qx = s.qx; dst.qy = s.qy; dst.qz = s.qz;
    r.head++; r.count = Math.min(r.count + 1, RING); r.lastSeen = serverMs;
  }

  sample(id: number, tMs: number, out: SampleOut): boolean {
    const r = this.players.get(id);
    if (!r || r.count === 0) return false;
    // chronological indices (oldest -> newest)
    const n = r.count;
    for (let i = 0; i < n; i++) this.chrono[i] = (r.head - n + i + RING * 2) % RING;
    const a = this.chrono[0]; const b = this.chrono[n - 1];
    const t0 = r.t[a]; const t1 = r.t[b];
    if (tMs <= t0) { this.fill(out, r.s[a]); return true; }
    if (tMs >= t1) {
      if (n >= 2) {
        const prev = r.s[this.chrono[n - 2]];
        const dt = tMs - t1;
        if (dt <= 250) {
          this.fill(out, r.s[b]);
          out.x += r.s[b].vx * dt / 1000; out.y += r.s[b].vy * dt / 1000; out.z += r.s[b].vz * dt / 1000;
          void prev;
          return true;
        }
      }
      this.fill(out, r.s[b]);
      return true;
    }
    let k = n - 1;
    for (let i = 0; i < n; i++) {
      if (r.t[this.chrono[i]] > tMs) { k = i; break; }
    }
    if (k === 0) { this.fill(out, r.s[this.chrono[0]]); return true; }
    const i0 = this.chrono[k - 1]; const i1 = this.chrono[k];
    const p0 = r.s[i0]; const p1 = r.s[i1];
    const h = r.t[i1] - r.t[i0];
    const s = h > 0 ? (tMs - r.t[i0]) / h : 0;
    const s2 = s * s; const s3 = s2 * s;
    const h00 = 2 * s3 - 3 * s2 + 1; const h10 = s3 - 2 * s2 + s; const h01 = -2 * s3 + 3 * s2; const h11 = s3 - s2;
    const hh = h / 1000;
    out.x = h00 * p0.x + h10 * hh * p0.vx + h01 * p1.x + h11 * hh * p1.vx;
    out.y = h00 * p0.y + h10 * hh * p0.vy + h01 * p1.y + h11 * hh * p1.vy;
    out.z = h00 * p0.z + h10 * hh * p0.vz + h01 * p1.z + h11 * hh * p1.vz;
    let dy = p1.yaw - p0.yaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    out.yaw = p0.yaw + dy * s;
    out.vx = p0.vx + (p1.vx - p0.vx) * s; out.vy = p0.vy + (p1.vy - p0.vy) * s; out.vz = p0.vz + (p1.vz - p0.vz) * s;
    out.flags = p1.flags; out.anim = p1.anim; out.vehKind = p1.vehKind; out.seat = p1.seat;
    out.qx = p1.qx; out.qy = p1.qy; out.qz = p1.qz;
    out.qw = Math.sqrt(Math.max(0, 1 - p1.qx * p1.qx - p1.qy * p1.qy - p1.qz * p1.qz));
    return true;
  }

  private fill(out: SampleOut, s: NetState): void {
    out.x = s.x; out.y = s.y; out.z = s.z; out.yaw = s.yaw; out.vx = s.vx; out.vy = s.vy; out.vz = s.vz;
    out.flags = s.flags; out.anim = s.anim; out.vehKind = s.vehKind; out.seat = s.seat;
    out.qx = s.qx; out.qy = s.qy; out.qz = s.qz;
    out.qw = Math.sqrt(Math.max(0, 1 - s.qx * s.qx - s.qy * s.qy - s.qz * s.qz));
  }

  private buildGhosts(): void {
    if (this.ghostMesh || (this.game as any).remotePlayers) return;
    const mesh = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.34, 1.1, 3, 8), new THREE.MeshBasicMaterial({ color: 0x35e0ff, transparent: true, opacity: 0.5, depthWrite: false }), 64);
    mesh.frustumCulled = false; mesh.name = 'net-ghosts';
    this.game.gfx.scene.add(mesh);
    this.ghostMesh = mesh;
  }

  private receive(d: ArrayBuffer | string): void {
    if (typeof d !== 'string') {
      if (d.byteLength < SNAP_HEADER || new DataView(d).getUint8(0) !== MSG.SNAPSHOT) return;
      const dv = new DataView(d);
      const h = readSnapshotHeader(dv, 0);
      for (let i = 0; i < h.count && SNAP_HEADER + i * REC_BYTES + REC_BYTES <= dv.byteLength; i++) {
        const id = readRecord(dv, SNAP_HEADER + i * REC_BYTES, this.scratch);
        this.pushRecord(id, h.serverMs, this.scratch);
      }
      this.recvThisSec++;
      return;
    }
    let msg: any;
    try { msg = JSON.parse(d); } catch { return; }
    if (!msg || typeof msg.t !== 'string') return;
    this.online = this.mode === 'ws' && !!this.transport?.open;
    if (msg.t === 'correct') {
      // [S6] server judged the last STATE impossible: snap back to the last good position.
      const x = msg.x; const y = msg.y; const z = msg.z;
      const p = this.game.player;
      if (p && Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        if (p.vehicle && p.vehicle.body?.isValid?.()) {
          p.vehicle.body.setTranslation({ x, y, z }, true);
          p.vehicle.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        } else if (typeof (p as any).teleport === 'function') {
          p.teleport(new THREE.Vector3(x, y, z)); // teleport adds the capsule offset to a feet-level y, like Net sends
        }
      }
    } else if (msg.t === 'welcome') {
      // Fresh session (first join or reconnect): drop stale remotes, hard-sync the clock to the server's.
      for (const id of [...this.players.keys()]) { this.players.delete(id); this.emit('leave', { t: 'leave', id }); }
      if (typeof msg.serverMs === 'number') { this.offset = msg.serverMs - performance.now(); this.clockSynced = true; }
      this.localId = msg.id ?? 1;
      for (const p of msg.players ?? []) if (p.id !== this.localId) this.makeRemote(p.id, p.name ?? '', p.look ?? null, p.crew, !!p.passive);
    } else if (msg.t === 'join') {
      const r = this.makeRemote(msg.id ?? 0, msg.name ?? '', msg.look ?? null);
      if (msg.name) r.name = msg.name; if (msg.look) r.look = msg.look;
    } else if (msg.t === 'leave') {
      this.players.delete(msg.id);
    } else if (msg.t === 'pong') {
      const now = performance.now();
      this.rtt = now - msg.c;
      const target = (msg.s + this.rtt / 2) - now;
      if (!this.clockSynced || Math.abs(target - this.offset) > 1000) { this.offset = target; this.clockSynced = true; }
      else this.offset += 0.1 * (target - this.offset);
    }
    this.emit(msg.t, msg);
  }

  update(dt: number): void {
    if (this.mode === 'off') return;
    this.online = this.mode === 'ws' && !!this.transport?.open;
    if (this.transport instanceof LoopbackTransport) this.transport.tick(dt);
    this.secAcc += dt;
    if (this.secAcc >= 1) { this.secAcc -= 1; this.sentRate = this.sentThisSec; this.recvRate = this.recvThisSec; this.sentThisSec = 0; this.recvThisSec = 0; }

    // send loop (50 ms, 500 ms when idle)
    this.sendTimer -= dt;
    const p = this.game.player;
    if (p && this.sendTimer <= 0) {
      const st = this.scratch;
      st.seq = (this.seq = (this.seq + 1) & 0xffff);
      let flags = 0;
      if (p.vehicle) {
        const v = p.vehicle;
        st.x = v.position.x; st.y = v.position.y; st.z = v.position.z; st.yaw = v.yaw;
        st.vx = v.body.linvel().x; st.vy = v.body.linvel().y; st.vz = v.body.linvel().z;
        flags |= FLAG.VEH; if (v.siren) flags |= FLAG.SIREN;
        st.vehKind = Math.max(0, VEH_KINDS.indexOf(v.kind));
        const q = v.quaternion; const sg = q.w < 0 ? -1 : 1; st.qx = q.x * sg; st.qy = q.y * sg; st.qz = q.z * sg; // wire keeps qw >= 0
        st.anim = 0;
      } else {
        st.x = p.position.x; st.y = p.position.y; st.z = p.position.z; st.yaw = p.facing;
        st.vx = p.velocity.x; st.vy = p.velocity.y; st.vz = p.velocity.z;
        if (p.crouch) flags |= FLAG.CROUCH;
        if (p.aimHold) flags |= FLAG.AIM;
        if (this.game.dead) flags |= FLAG.DEAD;
        st.vehKind = 255;
        const emotes = (this.game as any).emotes;
        st.anim = emotes?.current !== undefined && emotes.current !== null ? 100 + emotes.current : (Math.hypot(p.velocity.x, p.velocity.z) > 0.5 ? 1 : 0);
      }
      // [N17] passive unless PvpRules says otherwise (it starts passive): the server only lets a hit land when neither
      // side carries PASSIVE, and only with PVP=1 at all. Nothing set this flag before, so every player looked opted in.
      if ((this.game as any).pvp?.passive !== false) flags |= FLAG.PASSIVE;
      st.flags = flags; st.health = p.health; st.seat = 0; st.pitch = 0;
      const dv = new DataView(this.sendBuf);
      writeState(dv, 0, st);
      if (this.transport?.open) { this.transport.send(this.sendBuf); this.sentThisSec++; }
      const moved = p.position.distanceToSquared(this.lastPos);
      const idle = moved < 0.05 * 0.05 && flags === this.lastFlags;
      if (idle) {
        if (this.stillSince === 0) this.stillSince = performance.now();
        else if (performance.now() - this.stillSince > 1000) this.sendTimer = 0.5;
        else this.sendTimer = 0.05;
      } else { this.stillSince = 0; this.sendTimer = 0.05; }
      this.lastPos.copy(p.position); this.lastFlags = flags;
    }

    this.pingTimer -= dt;
    if (this.pingTimer <= 0) { this.pingTimer = 2; this.sendJson({ t: 'ping', c: performance.now() }); }

    // ghost capsules until RemotePlayers exists
    if (this.ghostMesh && !(this.game as any).remotePlayers && !this.ghostsOff) {
      let n = 0;
      for (const r of this.players.values()) {
        if (n >= 64) break;
        if (!this.sample(r.id, this.serverNow() - 100, this.outSample)) continue;
        this.q4.setFromAxisAngle(this.up, this.outSample.yaw);
        this.v3.set(this.outSample.x, this.outSample.y + 1.0, this.outSample.z);
        this.m4.compose(this.v3, this.q4, this.s3);
        this.ghostMesh.setMatrixAt(n++, this.m4);
      }
      this.ghostMesh.count = n;
      this.ghostMesh.instanceMatrix.needsUpdate = true;
      this.ghostCount = n;
    } else if (this.ghostMesh) {
      this.ghostMesh.count = 0;
      this.ghostCount = 0;
    } else this.ghostCount = 0;
  }
}
