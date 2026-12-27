/** S460 [N20] — Friends, Party and Join. Shift+Tab opens the CREW panel
 *  (Friends / Requests / Party). Wire: protocol.ts `friend`, `party`,
 *  `partyState`, `friendList`/`friendStatus`, `ev partyWaypoint`, `joinShard`.
 *  Zero cost in net `off` mode. Persisted in profile `online.social`;
 *  party members get gold blips (size 8) from a reused pool; `isPartyMember`
 *  / `partyIds` serve the nameplate lane. */
import type { Game, System } from '../core/Game';
import type { Remote, SampleOut } from './Net';

const NS = 'online.social';
const INVITE_SECONDS = 60;

interface FriendRec { id: number; name: string; online: boolean; shard: string; }
interface PartyRec { party: number; leader: number; members: FriendRec[]; }
interface ProfileApi {
  get?: <T>(ns: string, key: string, def: T) => T;
  set?: (ns: string, key: string, value: unknown) => boolean;
}

export class Social implements System {
  private readonly game: Game;
  private active = false;
  private openFlag = false;
  private tab = 0; // 0 friends, 1 requests, 2 party
  private readonly friends = new Map<number, FriendRec>();
  private readonly requests = new Map<number, string>();
  private party: PartyRec | null = null;
  private inviteFrom: { id: number; name: string; until: number } | null = null;
  private lastToastAt = 0;
  private rebuildTimer = 0;
  private root: HTMLDivElement | null = null;
  private tabsEl: HTMLDivElement | null = null;
  private bodyEl: HTMLDivElement | null = null;
  private readonly sample: SampleOut = { x: 0, y: 0, z: 0, yaw: 0, vx: 0, vy: 0, vz: 0, flags: 0, anim: 0, vehKind: 255, seat: 0, qx: 0, qy: 0, qz: 0, qw: 1 };
  private readonly blipPool: { x: number; z: number; color: string; size: number }[] = [];

  constructor(game: Game) {
    (game as any).social = this;
    this.game = game;
    const net = this.net();
    if (!net || net.mode === 'off') return;
    this.active = true;
    this.load();
    this.buildDom();
    net.on?.('friend', (m: any) => this.onFriend(m));
    net.on?.('friendList', (m: any) => this.onFriendList(m));
    net.on?.('friendStatus', (m: any) => this.onFriendStatus(m));
    net.on?.('party', (m: any) => this.onParty(m));
    net.on?.('partyState', (m: any) => this.onPartyState(m));
    net.on?.('welcome', () => { this.inviteFrom = null; this.party = null; });
    net.on?.('join', (m: any) => this.onJoinLeave(m, true));
    net.on?.('leave', (m: any) => this.onJoinLeave(m, false));
    net.on?.('ev', (m: any) => this.onEv(m));
    window.addEventListener('keydown', this.onKeyDown, true);
  }

  // ---- helpers -------------------------------------------------------------

  private net(): any { return (this.game as any).net as any; }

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
    if (now - this.lastToastAt < 5000) return;
    this.lastToastAt = now; this.toast(big, small);
  }

  private load(): void {
    const ids = this.pGet<number[]>('friends', []);
    if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'number') this.friends.set(id, { id, name: '', online: false, shard: '' });
    const reqs = this.pGet<[number, string][]>('social.requests', []);
    if (Array.isArray(reqs)) for (const r of reqs) if (Array.isArray(r) && typeof r[0] === 'number') this.requests.set(r[0], String(r[1] ?? ''));
    const saved = this.pGet<PartyRec | null>('social.party', null);
    if (saved && Array.isArray(saved.members)) this.party = { party: saved.party ?? 0, leader: saved.leader ?? 0, members: saved.members };
  }

  private save(): void { this.pSet('friends', [...this.friends.keys()]); this.pSet('social.requests', [...this.requests.entries()]); this.pSet('social.party', this.party); }

  /** Party membership for the nameplate lane (excludes self). */
  isPartyMember(id: number): boolean { return !!this.party && id !== this.net()?.localId && this.party.members.some((m) => m.id === id); }
  get partyIds(): number[] { return this.party ? this.party.members.map((m) => m.id) : []; }
  private get isLeader(): boolean { return !!this.party && this.party.leader === this.net()?.localId; }

  // ---- incoming wire -------------------------------------------------------

  private onFriend(m: any): void {
    const id = m?.id;
    if (typeof id !== 'number') return;
    if (m.op === 'request') {
      this.requests.set(id, String(m.name ?? `Player ${id}`));
      this.save();
      this.toastThrottled('FRIEND REQUEST', `${m.name ?? `Player ${id}`} wants to be friends`);
    } else if (m.op === 'accepted') {
      this.requests.delete(id);
      const prev = this.friends.get(id);
      this.friends.set(id, { id, name: String(m.name ?? prev?.name ?? `Player ${id}`), online: true, shard: prev?.shard ?? '' });
      this.save();
      this.toast('FRIEND ADDED', m.name ?? `Player ${id}`);
    } else if (m.op === 'removed') {
      this.friends.delete(id);
      this.requests.delete(id);
      this.save();
      this.toastThrottled('FRIEND REMOVED', `Player ${id}`);
    }
    this.refresh();
  }

  private onFriendList(m: any): void {
    if (!Array.isArray(m?.friends)) return;
    this.friends.clear();
    for (const f of m.friends) {
      if (typeof f?.id !== 'number') continue;
      this.friends.set(f.id, { id: f.id, name: String(f.name ?? `Player ${f.id}`), online: !!f.online, shard: String(f.shard ?? '') });
    }
    if (Array.isArray(m.requests)) {
      this.requests.clear();
      for (const r of m.requests) if (typeof r?.id === 'number') this.requests.set(r.id, String(r.name ?? `Player ${r.id}`));
    }
    this.save();
    this.refresh();
  }

  private onFriendStatus(m: any): void {
    if (typeof m?.id !== 'number') return;
    const f = this.friends.get(m.id);
    if (!f) return;
    const was = f.online;
    f.online = !!m.online;
    if (typeof m.name === 'string' && m.name) f.name = m.name;
    if (typeof m.shard === 'string') f.shard = m.shard;
    if (was !== f.online) this.toastThrottled(f.online ? 'FRIEND ONLINE' : 'FRIEND OFFLINE', f.name || `Player ${f.id}`);
    this.save();
    this.refresh();
  }

  private onParty(m: any): void {
    const id = m?.id;
    if (m.op === 'invite' && typeof id === 'number' && id !== this.net()?.localId) {
      if ((this.game as any).chat?.isHidden?.(id, String(m.name ?? ''))) return;
      this.inviteFrom = { id, name: String(m.name ?? `Player ${id}`), until: performance.now() + INVITE_SECONDS * 1000 };
      this.toast(`${this.inviteFrom.name} invited you to a party`, 'Join via Chat → People within 60 s');
      (this.game as any).chat?.partyInvite?.(this.inviteFrom.name);
      this.refresh();
      return;
    }
    if (m.op === 'left' && typeof id === 'number') {
      if (this.party) {
        this.party.members = this.party.members.filter((mem) => mem.id !== id);
        if (this.party.members.length === 0 || id === this.net()?.localId) this.party = null;
        this.save();
      }
      this.toastThrottled('LEFT PARTY', `Player ${id}`);
    } else if (m.op === 'kicked' && typeof id === 'number' && id === this.net()?.localId) {
      this.party = null;
      this.save();
      this.toast('KICKED FROM PARTY', '');
    } else if (m.op === 'expired' && id === this.inviteFrom?.id) {
      this.inviteFrom = null;
      (this.game as any).chat?.refreshRoster?.();
      this.toast('PARTY INVITE EXPIRED', '');
    } else if (m.op === 'joined' && typeof id === 'number') {
      if (this.party && !this.party.members.some((mem) => mem.id === id)) {
        this.party.members.push({ id, name: String(m.name ?? `Player ${id}`), online: true, shard: '' });
        this.save();
      }
    }
    this.refresh();
  }

  private onPartyState(m: any): void {
    if (!Array.isArray(m?.members)) return;
    this.party = {
      party: typeof m.party === 'number' ? m.party : 0,
      leader: typeof m.leader === 'number' ? m.leader : 0,
      members: m.members.map((mem: any) => ({ id: mem.id, name: String(mem.name ?? `Player ${mem.id}`), online: true, shard: '' })).filter((mem: FriendRec) => typeof mem.id === 'number'),
    };
    this.save();
    this.refresh();
  }

  private onJoinLeave(m: any, joined: boolean): void {
    const id = m?.id;
    if (typeof id !== 'number' || id === this.net()?.localId) return;
    const f = this.friends.get(id);
    if (!f) return;
    if (joined && !f.online) { f.online = true; if (typeof m.name === 'string' && m.name) f.name = m.name; this.toastThrottled('FRIEND ONLINE', f.name); }
    else if (!joined && f.online) { f.online = false; this.toastThrottled('FRIEND OFFLINE', f.name); }
    this.save();
    this.refresh();
  }

  private onEv(m: any): void {
    if (m?.kind !== 'partyWaypoint' || m.from === this.net()?.localId || typeof m.x !== 'number' || typeof m.z !== 'number') return;
    (this.game as any).waypoint = { x: m.x, z: m.z };
    this.toast('PARTY WAYPOINT', `${m.name ?? 'Party leader'} set a GPS waypoint`);
  }

  // ---- DOM -----------------------------------------------------------------

  private buildDom(): void {
    const host = document.getElementById('ui') ?? document.body;
    const root = document.createElement('div');
    root.id = 'hb-crew';
    const head = document.createElement('div');
    head.id = 'hb-crew-head';
    const title = document.createElement('span');
    title.textContent = 'CREW';
    const hint = document.createElement('span');
    hint.id = 'hb-crew-hint';
    hint.textContent = 'SHIFT+TAB · 1/2/3 TABS · Y ACCEPT · ESC CLOSE';
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = 'X';
    close.setAttribute('aria-label', 'Close crew panel');
    close.addEventListener('click', () => this.close());
    head.append(title, hint, close);
    const tabs = document.createElement('div');
    tabs.id = 'hb-crew-tabs';
    for (const [i, label] of ['FRIENDS', 'REQUESTS', 'PARTY'].entries()) {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = label;
      b.addEventListener('click', () => { this.tab = i; this.render(); }); tabs.appendChild(b);
    }
    const body = document.createElement('div');
    body.id = 'hb-crew-body';
    root.append(head, tabs, body);
    host.appendChild(root);
    const style = document.createElement('style');
    style.textContent = '#hb-crew{position:absolute;left:16px;top:16px;width:360px;max-width:calc(100vw - 32px);max-height:calc(100vh - 32px);display:none;flex-direction:column;z-index:35;pointer-events:auto;background:rgba(4,10,18,.9);border:1px solid rgba(255,210,90,.45);border-radius:12px;padding:10px 12px;font-family:Rajdhani,system-ui,sans-serif;color:#fff}'
      + '#hb-crew.open{display:flex}#hb-crew-head{display:flex;align-items:center;gap:10px;font-weight:700;letter-spacing:.12em;font-size:15px}'
      + '#hb-crew-hint{margin-left:auto;opacity:.55;font-weight:400;letter-spacing:.04em;font-size:11px;text-align:right}'
      + '#hb-crew-head button{background:transparent;border:1px solid rgba(255,255,255,.25);color:#fff;border-radius:6px;width:26px;height:24px;cursor:pointer}'
      + '#hb-crew-tabs{display:flex;gap:6px;margin-top:10px}#hb-crew-tabs button{flex:1;padding:7px 4px;border:1px solid rgba(255,255,255,.18);border-radius:8px;background:rgba(255,255,255,.06);color:#fff;cursor:pointer;font:inherit;font-weight:700;letter-spacing:.08em;font-size:13px}'
      + '#hb-crew-tabs button.on{border-color:#ffd25a;background:rgba(255,210,90,.16);color:#ffd25a}'
      + '#hb-crew-body{display:flex;flex-direction:column;gap:5px;margin-top:8px;overflow-y:auto}'
      + '.hb-crew-row{display:flex;align-items:center;gap:8px;padding:8px 10px;border:1px solid rgba(255,255,255,.14);border-radius:9px;background:rgba(255,255,255,.05)}'
      + '.hb-crew-main{flex:1;min-width:0}.hb-crew-name{font-weight:700;font-size:17px;line-height:1.1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
      + '.hb-crew-meta{font-size:13px;opacity:.72;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
      + '.hb-crew-dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px}'
      + '.hb-crew-actions{display:flex;gap:5px;flex-wrap:wrap;margin-top:4px}.hb-crew-act{padding:5px 9px;border:1px solid rgba(255,255,255,.2);border-radius:7px;background:rgba(255,255,255,.06);color:#fff;cursor:pointer;font:inherit;font-size:13px}'
      + '.hb-crew-act:hover{border-color:#ffd25a}.hb-crew-empty{padding:12px 4px;opacity:.7;font-size:15px}'
      + '.hb-crew-note{padding:8px 10px;border:1px solid rgba(255,210,90,.4);border-radius:9px;background:rgba(255,210,90,.1);font-size:14px}';
    document.head.appendChild(style);
    this.root = root;
    this.tabsEl = tabs;
    this.bodyEl = body;
  }

  private refresh(): void { if (this.openFlag) this.render(); }

  private remoteName(id: number): string {
    const r = this.net()?.players?.get?.(id) as Remote | undefined;
    return r?.name || this.friends.get(id)?.name || `Player ${id}`;
  }

  private distTo(id: number): number {
    const net = this.net();
    if (!net?.players?.get?.(id) || typeof net.sample !== 'function') return NaN;
    if (!net.sample(id, net.serverNow() - 100, this.sample)) return NaN;
    const p = this.game.player?.position;
    return p ? Math.hypot(this.sample.x - p.x, this.sample.z - p.z) : NaN;
  }

  private render(): void {
    if (!this.bodyEl || !this.tabsEl) return;
    for (const [i, btn] of [...this.tabsEl.children].entries()) btn.classList.toggle('on', i === this.tab);
    const body = this.bodyEl;
    body.textContent = '';
    if (this.inviteFrom) {
      const note = document.createElement('div');
      note.className = 'hb-crew-note';
      const left = Math.max(0, Math.ceil((this.inviteFrom.until - performance.now()) / 1000));
      note.textContent = `${this.inviteFrom.name} invited you to a party — press Y (${left} s)`;
      body.appendChild(note);
    }
    if (this.tab === 0) this.renderFriends(body);
    else if (this.tab === 1) this.renderRequests(body);
    else this.renderParty(body);
  }

  private row(body: HTMLElement, name: string, meta: string, online: boolean): HTMLDivElement {
    const row = document.createElement('div');
    row.className = 'hb-crew-row';
    const main = document.createElement('div');
    main.className = 'hb-crew-main';
    const nameEl = document.createElement('div');
    nameEl.className = 'hb-crew-name';
    const dot = document.createElement('span');
    dot.className = 'hb-crew-dot';
    dot.style.background = online ? '#2ea86a' : '#666';
    nameEl.append(dot, document.createTextNode(name));
    const metaEl = document.createElement('div');
    metaEl.className = 'hb-crew-meta';
    metaEl.textContent = meta;
    main.append(nameEl, metaEl);
    const actions = document.createElement('div');
    actions.className = 'hb-crew-actions';
    row.append(main, actions);
    body.appendChild(row);
    return actions;
  }

  private act(parent: HTMLDivElement, label: string, fn: () => void): void {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'hb-crew-act'; b.textContent = label;
    b.addEventListener('click', fn); parent.appendChild(b);
  }

  private renderFriends(body: HTMLDivElement): void {
    const list = [...this.friends.values()].sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
    if (!list.length) {
      const e = document.createElement('div');
      e.className = 'hb-crew-empty';
      e.textContent = 'No friends yet. Add one from the player list (hold TAB).';
      body.appendChild(e);
      return;
    }
    for (const f of list) {
      const dd = this.distTo(f.id);
      const d = Number.isFinite(dd) ? Math.round(dd) + ' m' : '— m';
      const actions = this.row(body, f.name || `Player ${f.id}`, f.online ? `${d}${f.shard ? ' · ' + f.shard : ''}` : 'offline', f.online);
      if (f.online) {
        this.act(actions, 'Invite to party', () => this.inviteParty(f.id));
        this.act(actions, 'Join shard', () => this.joinShard(f.id));
      }
      this.act(actions, 'Remove', () => this.removeFriend(f.id));
    }
  }

  private renderRequests(body: HTMLDivElement): void {
    if (!this.requests.size) {
      const e = document.createElement('div');
      e.className = 'hb-crew-empty';
      e.textContent = 'No friend requests.';
      body.appendChild(e);
      return;
    }
    for (const [id, name] of this.requests) {
      const actions = this.row(body, name || `Player ${id}`, 'friend request', true);
      this.act(actions, 'Accept', () => this.acceptFriend(id));
      this.act(actions, 'Decline', () => this.declineFriend(id));
    }
  }

  private renderParty(body: HTMLDivElement): void {
    if (!this.party) {
      const e = document.createElement('div');
      e.className = 'hb-crew-empty';
      e.textContent = 'Not in a party. Invite a friend from the Friends tab.';
      body.appendChild(e);
      return;
    }
    const members = [...this.party.members].sort((a, b) => a.id === this.party!.leader ? -1 : b.id === this.party!.leader ? 1 : a.name.localeCompare(b.name));
    for (const m of members) {
      const d = Number.isFinite(this.distTo(m.id)) ? Math.round(this.distTo(m.id)) + ' m' : '— m';
      const actions = this.row(body, `${m.id === this.party!.leader ? '★ ' : ''}${m.name || `Player ${m.id}`}`, d, true);
      if (this.isLeader && m.id !== this.net()?.localId) this.act(actions, 'Kick', () => this.kick(m.id));
    }
    const actions = this.row(body, 'Party', this.isLeader ? 'you lead this party' : 'leader is elsewhere', true);
    if (this.isLeader) this.act(actions, 'Set party waypoint', () => this.setPartyWaypoint());
    this.act(actions, 'Leave party', () => this.leaveParty());
  }

  // ---- actions -------------------------------------------------------------

  get pendingParty() { return this.inviteFrom && this.inviteFrom.until > performance.now() ? this.inviteFrom : null; }

  inviteParty(id: number): void { this.net()?.sendJson?.({ t: 'party', op: 'invite', id }); this.toast('PARTY INVITE SENT', this.remoteName(id)); }
  private joinShard(id: number): void { this.net()?.sendJson?.({ t: 'joinShard', id }); this.toast('JOINING SHARD', this.remoteName(id)); }

  private removeFriend(id: number): void {
    this.friends.delete(id);
    this.net()?.sendJson?.({ t: 'friend', op: 'remove', id });
    this.save();
    this.toast('FRIEND REMOVED', this.remoteName(id));
    this.render();
  }

  private acceptFriend(id: number): void {
    const name = this.requests.get(id) ?? this.remoteName(id);
    this.net()?.sendJson?.({ t: 'friend', op: 'accept', id });
    this.requests.delete(id);
    this.friends.set(id, { id, name, online: true, shard: '' });
    this.save();
    this.toast('FRIEND ADDED', this.remoteName(id));
    this.render();
  }

  private declineFriend(id: number): void {
    this.net()?.sendJson?.({ t: 'friend', op: 'remove', id });
    this.requests.delete(id);
    this.save();
    this.render();
  }

  acceptInvite(): void {
    if (!this.inviteFrom || !this.pendingParty) return;
    const {id,name} = this.inviteFrom;
    if (this.net()?.players?.get(id)?.name !== name || (this.game as any).chat?.isHidden?.(id,name)) return;
    this.net()?.sendJson?.({ t: 'party', op: 'accept', id: this.inviteFrom.id });
    this.toast('JOINING PARTY', this.inviteFrom.name); this.inviteFrom = null; this.refresh();
  }

  private kick(id: number): void {
    if (!this.isLeader) return;
    this.net()?.sendJson?.({ t: 'party', op: 'kick', id });
    this.party!.members = this.party!.members.filter((m) => m.id !== id);
    this.save();
    this.render();
  }

  leaveParty(): void { this.net()?.sendJson?.({ t: 'party', op: 'leave' }); this.party = null; this.save(); this.render(); }

  private setPartyWaypoint(): void {
    const wp = (this.game as any).waypoint as { x: number; z: number } | undefined;
    if (!wp) { this.toast('NO WAYPOINT', 'set a GPS waypoint first (big map)'); return; }
    this.net()?.sendJson?.({ t: 'ev', kind: 'partyWaypoint', x: wp.x, z: wp.z, from: this.net()?.localId });
    this.toast('PARTY WAYPOINT SHARED', `${Math.round(wp.x)}, ${Math.round(wp.z)}`);
  }

  // ---- open / close / keys -------------------------------------------------

  private canOpen(): boolean {
    if (document.getElementById('ui')?.dataset.mode !== 'play') return false;
    const g = this.game as any;
    if (g.pauseMenu?.isOpen || g.chat?.isOpen || g.phone?.open || g.gunShop?.isOpen || g.wardrobe?.isOpen) return false;
    const t = document.activeElement as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return false;
    return true;
  }

  open(): void {
    if (!this.active || this.openFlag || !this.canOpen()) return;
    try { (this.game as any).playerMenu?.close?.(); } catch { /* optional */ }
    this.openFlag = true;
    try { document.exitPointerLock?.(); } catch { /* already free */ }
    this.root?.classList.add('open'); this.render();
  }

  close(): void { if (this.openFlag) { this.openFlag = false; this.root?.classList.remove('open'); } }

  toggle(): void { this.openFlag ? this.close() : this.open(); }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (!this.active) return;
    if (e.code === 'Tab' && e.shiftKey) { e.preventDefault(); e.stopPropagation(); this.toggle(); return; }
    if (!this.openFlag) return;
    if (e.code === 'Escape') { e.preventDefault(); e.stopPropagation(); this.close(); }
    else if (e.code === 'Digit1' || e.code === 'Digit2' || e.code === 'Digit3') { e.preventDefault(); this.tab = Number(e.code.slice(5)) - 1; this.render(); }
    else if (e.code === 'KeyY') { e.preventDefault(); this.acceptInvite(); }
  };

  update(dt: number): void {
    if (!this.active) return;
    if (this.openFlag) {
      // Shift+Tab also trips the hold-Tab player list via input.down; keep it shut.
      try { if ((this.game as any).playerMenu?.isOpen) (this.game as any).playerMenu.close(); } catch { /* optional */ }
      this.rebuildTimer -= dt;
      if (this.rebuildTimer <= 0) { this.rebuildTimer = 0.5; this.render(); }
    }
    if (this.inviteFrom && performance.now() > this.inviteFrom.until) {
      this.inviteFrom = null; (this.game as any).chat?.refreshRoster?.();
    }
    // Gold blips for party members, reused pool entries (frameBlips reset per frame).
    if (!this.party) return;
    const blips = this.game.frameBlips;
    let n = 0;
    for (const m of this.party.members) {
      if (m.id === this.net()?.localId) continue;
      if (!this.net()?.players?.get?.(m.id) || typeof this.net().sample !== 'function') continue;
      if (!this.net().sample(m.id, this.net().serverNow() - 100, this.sample)) continue;
      const b = this.blipPool[n] ?? (this.blipPool[n] = { x: 0, z: 0, color: '#ffd45a', size: 8 });
      b.x = this.sample.x;
      b.z = this.sample.z;
      blips.push(b);
      n++;
    }
  }

  debug(): { active: boolean; visible: boolean; open: boolean; friends: number; online: number; party: number; requests: number; leader: boolean } {
    let online = 0; for (const f of this.friends.values()) if (f.online) online++;
    return { active: this.active, visible: this.openFlag, open: this.openFlag, friends: this.friends.size, online, party: this.party?.members.length ?? 0, requests: this.requests.size, leader: this.isLeader };
  }
}
