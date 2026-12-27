/**
 * S466 [N21] — Hangouts: invite people to your place.
 *
 * An owned safehouse (game.properties respawnPoint, falling back to the
 * PAD, a street corner out of the newcomer's first view) becomes a hangout. In net loop/ws mode the host
 * opens it with `{ t: 'hangout', op: 'open' | 'close', x, z, name }` (the
 * server relays to party + online friends); guests get a GPS waypoint and
 * door access, everyone else sees PRIVATE. The hangout is a venue channel
 * (`hangout:<ownerId>`) and a safe zone (see isSafeZone). The host can
 * switch the music vibe (an `ev` hangoutMusic message that sets the radio
 * station on clients inside) and place up to 6 party props (speaker,
 * string lights, cooler, neon sign, beanbags, disco ball) — one merged
 * mesh + one glow mesh, saved in profile ns `online.hangout`.
 *
 * Zero net traffic in `off` mode: hosting then is a local demo at the
 * house pad so the kit is still visible on stream. No per-frame
 * allocation; offers only when near the house, DOM only while open.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const NS = 'online.hangout';
const HOUSE_R = 18; // safe-zone / inside radius
const DOOR_R = 4.5;
const PAD = { x: 11.5, z: -60 } as const; // one block behind the Start Corner camera
const MAX_PROPS = 6;
const PROP_KINDS = ['speaker', 'lights', 'cooler', 'neon', 'beanbags', 'disco'] as const;
type PropKind = (typeof PROP_KINDS)[number];

interface HangoutMsg {
  t?: string; kind?: string; op?: string; ownerId?: number; from?: number;
  x?: number; z?: number; name?: string; district?: string; guests?: number;
  gone?: boolean; station?: number; prop?: string; props?: string[]; channel?: string;
}

interface ProfileApi {
  get?: <T>(ns: string, key: string, def: T) => T;
  set?: (ns: string, key: string, value: unknown) => boolean;
}

interface NetLike {
  mode?: string; online?: boolean; localId?: number;
  players?: Map<number, { id: number; name?: string }>;
  on?: (type: string, fn: (msg: any) => void) => void;
  sendJson?: (o: Record<string, unknown>) => void;
}

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, color: number, ry = 0): THREE.BufferGeometry {
  const g = coloured(new THREE.BoxGeometry(w, h, d), color);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return g;
}
function ball(r: number, x: number, y: number, z: number, color: number, squash = 1): THREE.BufferGeometry {
  const g = coloured(new THREE.SphereGeometry(r, 10, 8), color);
  g.scale(1, squash, 1);
  g.translate(x, y, z);
  return g;
}

export class Hangouts implements System {
  private readonly game: Game;
  private active = false;
  private hosting = false;
  private hostId = 0; // owner of the hangout the local player is invited to
  private remote: { ownerId: number; name: string; x: number; z: number; district: string; guests: number } | null = null;
  private readonly guests = new Set<number>();
  private joined = 0; // owner id whose door the local player already went through
  private wasAt: { x: number; z: number } | null = null; // the party we stood in when a connection dropped
  private inside = false;
  private doorOpen = false; // local player is on the guest list / host
  private houseX: number = PAD.x;
  private houseZ: number = PAD.z;
  private houseName = 'Your Place';
  private houseDistrict = 'Crown Heights';
  private station = 1;
  private props: PropKind[] = [];
  private houseCheckT = 0;
  private houseKnown = false;
  private kit: THREE.Group | null = null;
  private glowMat: THREE.MeshBasicMaterial | null = null;
  private mainMesh: THREE.Mesh | null = null;
  private glowMesh: THREE.Mesh | null = null;
  private root: HTMLDivElement | null = null;
  private panelOpen = false;
  private lastToastAt = 0;

  constructor(game: Game) {
    (game as any).hangouts = this;
    this.game = game;
    this.station = this.pGet<number>('station', 1);
    const saved = this.pGet<PropKind[]>('props', []);
    if (Array.isArray(saved)) this.props = saved.filter((p) => (PROP_KINDS as readonly string[]).includes(p)).slice(0, MAX_PROPS);
    this.refreshHouse();
    this.buildKit();
    const net = this.net();
    if (net && net.mode !== 'off' && typeof net.on === 'function') {
      this.active = true;
      net.on('hangout', (m: any) => this.onHangout(m as HangoutMsg));
      net.on('ev', (m: any) => this.onEv(m as HangoutMsg));
      net.on('welcome', () => { this.keepSeat(); this.remote = null; this.joined = 0; this.guests.clear(); if (this.hosting) setTimeout(() => this.announce(), 0); }); // reconnected: new ids, the server lists open places again
      net.on('leave', (m: any) => { if (typeof m?.id === 'number') { this.guests.delete(m.id); if (this.remote?.ownerId === m.id) this.dropRemote(); } });
    }
  }

  private net(): NetLike | undefined { return (this.game as any).net as NetLike | undefined; }
  private pGet<T>(key: string, def: T): T {
    try { return ((this.game as any).profile as ProfileApi | undefined)?.get?.(NS, key, def) ?? def; } catch { return def; }
  }
  private pSet(key: string, value: unknown): void {
    try { (this.game as any).profile?.set?.(NS, key, value); } catch { /* profile optional */ }
  }
  private toast(big: string, small = ''): void {
    try { this.game.bus.emit('toast', { big, small }); } catch { /* hud not ready */ }
  }
  private toastThrottled(big: string, small = ''): void {
    const now = performance.now();
    if (now - this.lastToastAt < 4000) return;
    this.lastToastAt = now; this.toast(big, small);
  }
  private localName(): string {
    try { return localStorage.getItem('hb.net.name') || 'You'; } catch { return 'You'; }
  }

  /** Resolve the hangout house: respawn safehouse, else the spawn pad. */
  private refreshHouse(): void {
    let found = false;
    try {
      const rp = (this.game as any).properties?.respawnPoint?.() as THREE.Vector3 | null | undefined;
      if (rp && Number.isFinite(rp.x) && Number.isFinite(rp.z)) {
        this.houseX = rp.x; this.houseZ = rp.z; found = true;
      }
    } catch { /* fall through to pad */ }
    if (!found) { this.houseX = PAD.x; this.houseZ = PAD.z; }
    try {
      const d = this.game.city?.districtAt(this.houseX, this.houseZ);
      if (d?.name) { this.houseDistrict = d.name; this.houseName = `${d.name} Hangout`; }
    } catch { /* district optional */ }
    const at = this.remote && !this.hosting ? this.remote : null; // the arch stands where the party is
    if (this.kit) this.kit.position.set(at ? at.x : this.houseX, 0.18, at ? at.z : this.houseZ);
    this.houseKnown = true;
  }

  // ---- 3D kit: one main merged mesh + one glow merged mesh (2 draws) ----
  private buildKit(): void {
    const group = new THREE.Group();
    group.name = 'hangouts';
    group.position.set(this.houseX, 0.18, this.houseZ);
    const main: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    // Pad ring + welcome arch posts + hanging banner bar.
    const ring = coloured(new THREE.TorusGeometry(3.2, 0.07, 6, 32), 0xffd25a);
    ring.rotateX(Math.PI / 2); ring.translate(0, 0.1, 0);
    main.push(ring);
    main.push(box(0.22, 2.6, 0.22, -2.2, 1.3, 0, 0x39424a));
    main.push(box(0.22, 2.6, 0.22, 2.2, 1.3, 0, 0x39424a));
    main.push(box(4.8, 0.3, 0.3, 0, 2.7, 0, 0x2b333b));
    // Neon sign bar (bright, pulsing) + two bunting strands.
    glow.push(box(3.4, 0.22, 0.1, 0, 2.45, 0, 0xff4fd8));
    for (let i = 0; i < 5; i++) {
      const a = (i / 4) * Math.PI;
      glow.push(ball(0.09, -1.8 + Math.cos(a) * 0, 2.55 - Math.sin(a) * 0.35, 0.35, i % 2 ? 0xffe066 : 0x35e0ff));
    }
    const propKit = this.propGeos(0, 0);
    main.push(...propKit.main);
    glow.push(...propKit.glow);
    const mergedMain = mergeGeometries(main.map((g) => g.toNonIndexed()), false);
    const mergedGlow = mergeGeometries(glow.map((g) => g.toNonIndexed()), false);
    if (mergedMain) {
      const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0.2 });
      this.mainMesh = new THREE.Mesh(mergedMain, mat);
      this.mainMesh.matrixAutoUpdate = false; this.mainMesh.updateMatrix();
      this.mainMesh.castShadow = false;
      group.add(this.mainMesh);
    }
    if (mergedGlow) {
      this.glowMat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false });
      this.glowMesh = new THREE.Mesh(mergedGlow, this.glowMat);
      this.glowMesh.matrixAutoUpdate = false; this.glowMesh.updateMatrix();
      group.add(this.glowMesh);
    }
    this.kit = group;
    this.game.gfx.scene.add(group);
  }

  /** Geometries for one prop kind placed at local (x, z). */
  private propGeos(x: number, z: number): { main: THREE.BufferGeometry[]; glow: THREE.BufferGeometry[] } {
    const main: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    for (const kind of this.props) {
      const px = x + (PROP_KINDS.indexOf(kind) - 2.5) * 1.7;
      const pz = z + ((PROP_KINDS.indexOf(kind) % 2) ? 2.6 : -2.6);
      if (kind === 'speaker') {
        main.push(box(0.7, 1.1, 0.5, px, 0.55, pz, 0x22262c));
        main.push(box(0.5, 0.4, 0.06, px, 0.85, pz + 0.27, 0x111418));
        glow.push(box(0.5, 0.12, 0.06, px, 0.35, pz + 0.27, 0x35e0ff));
      } else if (kind === 'lights') {
        for (let i = 0; i < 6; i++) glow.push(ball(0.09, px - 1.2 + i * 0.48, 2.1 - Math.sin((i / 5) * Math.PI) * 0.3, pz, i % 2 ? 0xffe066 : 0xff4fd8));
      } else if (kind === 'cooler') {
        main.push(box(0.8, 0.55, 0.5, px, 0.28, pz, 0x2ea86a));
        main.push(box(0.84, 0.1, 0.54, px, 0.6, pz, 0xe8f2ea));
      } else if (kind === 'neon') {
        glow.push(box(1.6, 0.5, 0.1, px, 1.6, pz, 0x35e0ff));
        glow.push(box(0.12, 0.12, 0.12, px - 0.7, 1.6, pz + 0.1, 0xffd25a));
        glow.push(box(0.12, 0.12, 0.12, px + 0.7, 1.6, pz + 0.1, 0xffd25a));
      } else if (kind === 'beanbags') {
        main.push(ball(0.45, px - 0.5, 0.22, pz, 0xff5a7a, 0.55));
        main.push(ball(0.45, px + 0.5, 0.22, pz + 0.3, 0x35e0ff, 0.55));
        main.push(ball(0.4, px, 0.2, pz - 0.4, 0xffd25a, 0.55));
      } else { // disco
        const d = coloured(new THREE.IcosahedronGeometry(0.45, 1), 0xc9d6ff);
        d.translate(px, 2.4, pz);
        main.push(d);
        glow.push(ball(0.08, px, 2.4, pz, 0xffffff));
        main.push(box(0.08, 2.4, 0.08, px, 1.2, pz, 0x39424a));
      }
    }
    return { main, glow };
  }

  /** Rebuild only the prop parts: main + glow meshes are recreated from the saved list. */
  private rebuildProps(): void {
    if (!this.kit) return;
    // Cheap rebuild: dispose and rebuild whole kit (rare, on prop change only).
    for (const child of [...this.kit.children]) {
      this.kit.remove(child);
      const mesh = child as THREE.Mesh;
      mesh.geometry?.dispose?.();
    }
    this.mainMesh = null; this.glowMesh = null;
    // Re-run build body minus group creation by rebuilding fresh.
    const keep = this.kit;
    this.game.gfx.scene.remove(keep);
    this.kit = null;
    this.buildKit();
  }

  // ---- wire ----------------------------------------------------------------
  private onHangout(m: HangoutMsg): void {
    const net = this.net();
    if (!net || net.mode === 'off') return;
    if (m.op === 'open' && typeof m.ownerId === 'number' && m.ownerId !== net.localId) {
      const x = Number(m.x) || 0; const z = Number(m.z) || 0;
      if (this.remote?.ownerId === m.ownerId && this.remote.x === x && this.remote.z === z) return; // the same news over both wires
      this.remote = { ownerId: m.ownerId, name: m.name ?? `Player ${m.ownerId}`, x, z, district: m.district ?? 'Havoc Bay', guests: Number(m.guests) || 0 };
      this.doorOpen = true;
      const seat = this.wasAt, me = this.game.player.position;
      if (seat && seat.x === x && seat.z === z && Math.hypot(me.x - x, me.z - z) < HOUSE_R) { this.wasAt = null; this.joinHangout(true); return; } // same party after a dropped connection: still a guest
      try { (this.game as any).waypoint = { x, z }; } catch { /* optional */ }
      this.toast('HANGOUT OPEN', `${this.remote.name}'s place - ${this.remote.district} - waypoint set`);
    } else if (m.op === 'close' && typeof m.ownerId === 'number' && this.remote?.ownerId === m.ownerId) {
      this.dropRemote();
      if (m.gone) return; // the host's line dropped: keep our seat for when they are back
      this.wasAt = null;
      this.toast('HANGOUT CLOSED', `${m.name ?? 'Host'} closed the hangout`);
    } else if (m.op === 'join' && typeof m.ownerId === 'number' && this.hosting) {
      if (typeof m.from === 'number') { this.guests.add(m.from); this.doorOpen = true; }
      this.toast('GUEST ARRIVING', `${m.name ?? 'A friend'} joined the hangout`);
      this.refreshPanel();
    } else if (m.op === 'leave' && typeof m.ownerId === 'number') {
      if (typeof m.from === 'number') this.guests.delete(m.from);
      this.refreshPanel();
    } else if (m.op === 'music' && typeof m.station === 'number') {
      this.guestMusic(m.ownerId, m.station);
    } else if (m.op === 'props' && Array.isArray(m.props)) {
      // Remote hosts share their prop list; only mirror it when near theirs.
      if (this.remote && Math.hypot(this.game.player.position.x - this.remote.x, this.game.player.position.z - this.remote.z) < 60) {
        this.props = m.props.filter((p): p is PropKind => (PROP_KINDS as readonly string[]).includes(p)).slice(0, MAX_PROPS);
        this.rebuildProps();
      }
    }
  }

  private onEv(m: HangoutMsg): void {
    const net = this.net();
    if (!net || net.mode === 'off' || !m.kind || !m.kind.startsWith('hangout')) return;
    if (typeof m.from === 'number' && m.from === net.localId) return; // loopback echo of our own send
    if (m.kind === 'hangoutMusic' && typeof m.station === 'number') this.guestMusic(m.from, m.station);
    else if (m.kind === 'hangoutOpen' && typeof m.from === 'number') {
      this.onHangout({ op: 'open', ownerId: m.from, from: m.from, x: m.x, z: m.z, name: m.name, district: m.district, guests: m.guests });
    } else if (m.kind === 'hangoutClose' && typeof m.from === 'number') {
      this.onHangout({ op: 'close', ownerId: m.from, from: m.from, name: m.name });
    }
  }

  private keepSeat(): void { if (this.remote && this.joined === this.remote.ownerId) this.wasAt = { x: this.remote.x, z: this.remote.z }; }
  private leaveHangout(ownerId: number): void {
    this.joined = 0;
    const net = this.net();
    if (net?.mode !== 'off') net!.sendJson?.({ t: 'hangout', op: 'leave', ownerId });
  }
  private dropRemote(): void {
    this.keepSeat();
    this.remote = null; this.joined = 0; this.doorOpen = this.hosting;
    if (this.kit) this.kit.position.set(this.houseX, 0.18, this.houseZ);
  }
  /** The host changed the music: only guests standing at that place hear it. */
  private guestMusic(ownerId: number | undefined, station: number): void {
    const r = this.remote, p = this.game.player.position;
    if (!r || r.ownerId !== ownerId || station === this.station || Math.hypot(p.x - r.x, p.z - r.z) > HOUSE_R) return;
    this.applyMusic(station);
  }
  private applyMusic(station: number): void {
    this.station = ((station - 1) % 9 + 9) % 9 + 1;
    const radio = (this.game as any).audio?.radio;
    if (radio && typeof radio.setStation === 'function' && radio.stationIndex !== this.station) {
      try { radio.setStation(this.station); } catch { /* radio optional */ }
    }
    this.toast('HANGOUT MUSIC', `Station ${this.station} - everyone inside hears it`);
  }

  // ---- actions ---------------------------------------------------------------
  private openHangout(): void {
    this.hosting = true; this.doorOpen = true;
    this.announce();
    this.toast('HANGOUT OPEN', `${this.houseName} - friends can come over`);
    this.openPanel();
  }
  private announce(): void {
    this.hostId = this.net()?.localId ?? 1;
    const net = this.net();
    if (net?.mode !== 'off') {
      net!.sendJson?.({ t: 'hangout', op: 'open', ownerId: this.hostId, x: this.houseX, z: this.houseZ, name: this.localName(), district: this.houseDistrict, guests: this.guests.size });
      net!.sendJson?.({ t: 'ev', kind: 'hangoutOpen', from: this.hostId, x: this.houseX, z: this.houseZ, name: this.localName(), district: this.houseDistrict, guests: this.guests.size });
    }
  }
  private closeHangout(): void {
    this.hosting = false; this.guests.clear(); this.doorOpen = false;
    const net = this.net();
    if (net?.mode !== 'off') {
      net!.sendJson?.({ t: 'hangout', op: 'close', ownerId: this.hostId, from: this.hostId, name: this.localName() });
      net!.sendJson?.({ t: 'ev', kind: 'hangoutClose', from: this.hostId, name: this.localName() });
    }
    this.toast('HANGOUT CLOSED', 'Your place is private again');
    this.closePanel();
  }
  private joinHangout(quiet = false): void {
    if (!this.remote) return;
    const net = this.net();
    this.doorOpen = true;
    this.joined = this.remote.ownerId;
    if (net?.mode !== 'off') {
      net!.sendJson?.({ t: 'hangout', op: 'join', ownerId: this.remote.ownerId, from: net!.localId, name: this.localName() });
    }
    if (!quiet) this.toast('WELCOME IN', `You are at ${this.remote.name}'s place`);
  }
  private cycleMusic(): void {
    const next = this.station >= 9 ? 1 : this.station + 1;
    this.applyMusic(next);
    this.pSet('station', next);
    const net = this.net();
    if (net?.mode !== 'off') {
      net!.sendJson?.({ t: 'hangout', op: 'music', ownerId: this.hostId, station: next });
      net!.sendJson?.({ t: 'ev', kind: 'hangoutMusic', from: net!.localId, station: next });
    }
  }
  private placeProp(): void {
    if (this.props.length >= MAX_PROPS) { this.toast('PROP LIMIT', 'Up to 6 party props'); return; }
    const kind = PROP_KINDS.find((k) => !this.props.includes(k)) ?? 'speaker';
    this.props.push(kind);
    this.pSet('props', [...this.props]);
    this.rebuildProps();
    const net = this.net();
    if (net?.mode !== 'off' && this.hosting) net!.sendJson?.({ t: 'hangout', op: 'props', ownerId: this.hostId, props: [...this.props] });
    this.toast('PROP PLACED', kind.toUpperCase());
    this.refreshPanel();
  }
  private removeProp(): void {
    if (!this.props.length) return;
    this.props.pop();
    this.pSet('props', [...this.props]);
    this.rebuildProps();
    this.refreshPanel();
  }

  /** Venue channel id for the current hangout (chat lane picks this up). */
  venueChatId(): string { return `hangout:${this.hosting ? this.hostId : this.remote?.ownerId ?? this.net()?.localId ?? 1}`; }
  /** Safe zone: inside any hangout radius (host's or an open remote one). */
  isSafeZone(x: number, z: number): boolean {
    if (Math.hypot(x - this.houseX, z - this.houseZ) < HOUSE_R) return this.hosting || this.inside;
    if (this.remote && Math.hypot(x - this.remote.x, z - this.remote.z) < HOUSE_R) return true;
    return false;
  }

  // ---- DOM panel (host controls) --------------------------------------------
  private openPanel(): void {
    if (this.panelOpen || this.root) { this.refreshPanel(); return; }
    const host = document.getElementById('ui') ?? document.body;
    const root = document.createElement('div');
    root.id = 'hb-hangout';
    const head = document.createElement('div'); head.id = 'hb-hangout-head'; head.textContent = 'HANGOUT';
    const info = document.createElement('div'); info.id = 'hb-hangout-info';
    const row = document.createElement('div'); row.id = 'hb-hangout-row';
    const music = document.createElement('button'); music.type = 'button'; music.textContent = 'Music vibe';
    const prop = document.createElement('button'); prop.type = 'button'; prop.textContent = 'Place prop';
    const unprop = document.createElement('button'); unprop.type = 'button'; unprop.textContent = 'Remove prop';
    const close = document.createElement('button'); close.type = 'button'; close.textContent = 'End hangout';
    const hide = document.createElement('button'); hide.type = 'button'; hide.textContent = 'Hide';
    hide.addEventListener('click', () => this.closePanel());
    music.addEventListener('click', () => this.cycleMusic());
    prop.addEventListener('click', () => this.placeProp());
    unprop.addEventListener('click', () => this.removeProp());
    close.addEventListener('click', () => this.closeHangout());
    row.append(music, prop, unprop, close, hide);
    root.append(head, info, row);
    host.appendChild(root);
    const style = document.createElement('style');
    style.textContent = '#hb-hangout{position:absolute;left:50%;top:96px;transform:translateX(-50%);min-width:320px;background:rgba(4,10,18,.92);border:1px solid rgba(255,210,90,.5);border-radius:12px;padding:12px 14px;z-index:35;font-family:Rajdhani,system-ui,sans-serif;color:#fff}'
      + '#hb-hangout-head{font-weight:700;letter-spacing:.15em;color:#ffd25a;font-size:20px}'
      + '#hb-hangout-info{opacity:.85;font-size:15px;margin:6px 0 10px}'
      + '#hb-hangout-row{display:flex;gap:6px;flex-wrap:wrap}#hb-hangout-row button{padding:7px 14px;min-height:44px;border:1px solid rgba(255,255,255,.25);border-radius:8px;background:rgba(255,255,255,.07);color:#fff;cursor:pointer;font:inherit;font-weight:700}'
      + '#hb-hangout-row button:hover{border-color:#ffd25a;color:#ffd25a}';
    document.head.appendChild(style);
    this.root = root; this.panelOpen = true;
    this.refreshPanel();
  }
  private refreshPanel(): void {
    if (!this.root) return;
    const info = this.root.querySelector('#hb-hangout-info');
    if (info) info.textContent = `${this.houseName} · ${this.guests.size === 1 ? '1 guest' : `${this.guests.size} guests`} · props ${this.props.length}/${MAX_PROPS} · music ${this.station}/9`;
  }
  private closePanel(): void {
    if (this.root) { this.root.remove(); this.root = null; }
    this.panelOpen = false;
  }

  // ---- per frame ---------------------------------------------------------------
  update(dt: number): void {
    const p = this.game.player;
    if (!p) return;
    this.houseCheckT -= dt;
    if (this.houseCheckT <= 0) {
      this.houseCheckT = 2;
      const ox = this.houseX, oz = this.houseZ;
      this.refreshHouse();
      if (ox !== this.houseX || oz !== this.houseZ) this.rebuildProps();
    }
    const dx = p.position.x - this.houseX;
    const dz = p.position.z - this.houseZ;
    const dist = Math.hypot(dx, dz);
    this.inside = dist < HOUSE_R && (this.hosting || this.doorOpen);
    if (this.panelOpen && dist > HOUSE_R) this.closePanel(); // walked away: the party goes on, the panel does not follow
    if (this.glowMat && dist < 220) this.glowMat.opacity = 0.8 + 0.2 * Math.sin(this.game.time * 2.4);
    const host = this.remote && !this.hosting ? this.remote : null; // a friend's door is at the friend's place, not at ours
    if (host && this.joined === host.ownerId && Math.hypot(p.position.x - host.x, p.position.z - host.z) > HOUSE_R + 6) this.leaveHangout(host.ownerId); // walked away: the host's guest count follows
    if ((host ? Math.hypot(p.position.x - host.x, p.position.z - host.z) : dist) > DOOR_R + 1) return;
    const interact = (this.game as any).interact as { offer?: (o: object) => void } | undefined;
    if (!interact?.offer) return;
    if (host) {
      if (this.joined === host.ownerId) return;
      interact.offer({
        id: 'hangout-door', x: host.x, y: 0.18, z: host.z, r: DOOR_R, priority: 6,
        label: this.doorOpen ? 'Enter hangout' : `PRIVATE - ${host.name}'s hangout`,
        act: () => { if (this.doorOpen) this.joinHangout(); else this.toastThrottled('PRIVATE', 'Only invited guests can come in'); },
      });
      return;
    }
    interact.offer({
      id: 'hangout-house', x: this.houseX, y: 0.18, z: this.houseZ, r: DOOR_R, priority: 4, // above the odds and ends of the street, below any job (8)
      label: this.hosting ? 'Hangout open - manage' : 'Host a hangout',
      act: () => { if (this.hosting) this.openPanel(); else this.openHangout(); },
    });
  }

  debug(): { active: boolean; visible: boolean; hosting: boolean; guests: number; inside: boolean; props: number; house: string; station: number } {
    return {
      active: true, visible: !!this.kit, hosting: this.hosting, guests: this.guests.size,
      inside: this.inside, props: this.props.length, house: this.houseName, station: this.station,
    };
  }
}
