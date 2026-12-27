/**
 * S435 [N15] — Player Menu: mute, block, report, befriend.
 * Hold Tab (hud mode `play`, no other panel open) for a right-side player
 * list sorted by distance; click while holding to pin it. Clicking a name
 * opens actions: Mute (client only), Block (net.blocked + {t:'block'}),
 * Report (reason picker, server-sourced context), Add friend and
 * Invite to party. Zero cost in net `off` mode: no DOM, update() returns.
 * Social state persists in game.profile ns `online.social`, the same keys
 * ChatUI / ChatBubbles / Nameplates already read (muted / blocked names,
 * plus blockedIds for the nameplate refresh). All text via textContent.
 */
import type { Game, System } from '../core/Game';
import type { Remote, SampleOut } from './Net';

const NS = 'online.social';
const REASONS = ['harassment', 'hate', 'sexual content', 'cheating', 'spam', 'other'] as const;

interface ProfileApi {
  get?: <T>(ns: string, key: string, def: T) => T;
  set?: (ns: string, key: string, value: unknown) => boolean;
}
interface Row { remote: Remote; dist: number; x: number; y: number; z: number; }

export class PlayerMenu implements System {
  private readonly game: Game;
  private active = false;
  private openFlag = false;
  private pinned = false;
  private tabWasDown = false;
  private rebuildTimer = 0;
  private selectedId: number | null = null;
  private reportMode = false;
  private readonly muted = new Set<string>(); // lower-cased names (ChatUI / ChatBubbles keys)
  private readonly blockedNames = new Set<string>();
  private readonly blockedIds = new Set<number>();
  private readonly friends = new Set<number>();
  private readonly partyInvited = new Set<number>();
  private reported = 0;
  private lastRtt = 0;
  private root: HTMLDivElement | null = null;
  private listEl: HTMLDivElement | null = null;
  private actionsEl: HTMLDivElement | null = null;
  private headEl: HTMLSpanElement | null = null;
  private readonly sample: SampleOut = { x: 0, y: 0, z: 0, yaw: 0, vx: 0, vy: 0, vz: 0, flags: 0, anim: 0, vehKind: 255, seat: 0, qx: 0, qy: 0, qz: 0, qw: 1 };

  constructor(game: Game) {
    (game as any).playerMenu = this;
    this.game = game;
    const net = this.net();
    if (!net || net.mode === 'off') return;
    this.active = true;
    this.loadSocial();
    this.buildDom();
    net.on?.('blocks', (msg: any) => {
      if (!Array.isArray(msg?.ids)) return;
      this.blockedIds.clear();
      if (!(net.blocked instanceof Set)) net.blocked = new Set<number>();
      net.blocked.clear();
      for (const id of msg.ids) if (Number.isInteger(id)) { this.blockedIds.add(id); net.blocked.add(id); }
      (this.game as any).chat?.refreshRoster?.();
    });
    net.on?.('leave', (m: any) => { this.blockedIds.delete(m.id); net.blocked?.delete(m.id); });
    net.on?.('sys', (msg: any) => {
      if (msg.notice === 'report' && msg.text?.startsWith('Report received')) {
        this.reported++; this.pSet('reports', this.reported);
      }
    });
    net.on?.('pong', (msg: any) => { if (typeof msg?.c === 'number') this.lastRtt = Math.max(0, performance.now() - msg.c); });
    net.on?.('leave', (msg: any) => { if (typeof msg?.id === 'number' && msg.id === this.selectedId) { this.selectedId = null; this.reportMode = false; this.renderActions(); } });
    window.addEventListener('keydown', (e) => {
      if (!this.active) return;
      if (e.code === 'Escape' && this.openFlag) { e.preventDefault(); this.close(); }
    }, true);
    this.root?.addEventListener('mousedown', () => {
      if (this.openFlag && !this.pinned && this.game.input.down('Tab')) {
        this.pinned = true;
        try { document.exitPointerLock?.(); } catch { /* already free */ }
        this.rebuild(true);
      }
    }, true);
  }

  get isOpen(): boolean { return this.openFlag; }

  // ---- net / profile helpers ----------------------------------------------

  private net(): any { return (this.game as any).net as any; }

  private profile(): ProfileApi | undefined { return (this.game as any).profile as ProfileApi | undefined; }

  private pGet<T>(key: string, def: T): T {
    try { return this.profile()?.get?.(NS, key, def) ?? def; } catch { return def; }
  }

  private pSet(key: string, value: unknown): void {
    try { this.profile()?.set?.(NS, key, value); } catch { /* profile optional */ }
  }

  private loadSocial(): void {
    const muted = this.pGet<string[]>('muted', []);
    if (Array.isArray(muted)) for (const n of muted) if (typeof n === 'string' && n) this.muted.add(n.toLowerCase());
    const blocked = this.pGet<string[]>('blocked', []);
    if (Array.isArray(blocked)) for (const n of blocked) if (typeof n === 'string' && n) this.blockedNames.add(n.toLowerCase());
    // A short-lived room ID may belong to a different player on the next visit.
    const friends = this.pGet<number[]>('friends', []);
    if (Array.isArray(friends)) for (const id of friends) if (typeof id === 'number') this.friends.add(id);
    this.reported = this.pGet<number>('reports', 0) || 0;
    const nb = this.net()?.blocked;
    if (nb instanceof Set) for (const id of this.blockedIds) nb.add(id);
  }

  private saveNames(): void {
    this.pSet('muted', [...this.muted]);
    this.pSet('blocked', [...this.blockedNames]);
    this.pSet('blockedIds', []);
    this.pSet('friends', [...this.friends]);
  }

  /** Keep ChatUI's in-memory sets in step (it only loads the profile once). */
  private syncChatSets(): void {
    const chat: any = (this.game as any).chat;
    if (!chat) return;
    try { if (chat.muted instanceof Set) { chat.muted.clear(); for (const n of this.muted) chat.muted.add(n); } } catch { /* ignore */ }
    try { if (chat.blocked instanceof Set) { chat.blocked.clear(); for (const n of this.blockedNames) chat.blocked.add(n); } } catch { /* ignore */ }
  }

  private toast(big: string, small = ''): void {
    try { this.game.bus.emit('toast', { big, small }); } catch { /* hud not ready */ }
  }

  // ---- DOM -----------------------------------------------------------------

  private buildDom(): void {
    const host = document.getElementById('ui') ?? document.body;
    const root = document.createElement('div');
    root.id = 'hb-players';
    const head = document.createElement('div');
    head.id = 'hb-players-head';
    const title = document.createElement('span');
    title.textContent = 'PLAYERS';
    const count = document.createElement('span');
    count.id = 'hb-players-count';
    const hint = document.createElement('span');
    hint.id = 'hb-players-hint';
    hint.textContent = 'hold TAB';
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = 'X';
    close.setAttribute('aria-label', 'Close player list');
    close.addEventListener('click', () => this.close());
    head.append(title, count, hint, close);
    const list = document.createElement('div');
    list.id = 'hb-players-list';
    const actions = document.createElement('div');
    actions.id = 'hb-players-actions';
    root.append(head, list, actions);
    host.appendChild(root);
    const style = document.createElement('style');
    style.textContent = [
      '#hb-players{position:absolute;right:16px;top:16px;width:340px;max-width:calc(100vw - 32px);max-height:calc(100vh - 32px);',
      'display:none;flex-direction:column;z-index:35;pointer-events:auto;background:rgba(4,10,18,.9);',
      'border:1px solid rgba(255,210,90,.45);border-radius:12px;padding:10px 12px;font-family:Rajdhani,system-ui,sans-serif;color:#fff}',
      '#hb-players.open{display:flex}',
      '#hb-players-head{display:flex;align-items:center;gap:10px;font-weight:700;letter-spacing:.12em;font-size:15px}',
      '#hb-players-count{color:#ffd25a}#hb-players-hint{margin-left:auto;opacity:.55;font-weight:400;letter-spacing:.06em;font-size:12px}',
      '#hb-players-head button{background:transparent;border:1px solid rgba(255,255,255,.25);color:#fff;border-radius:6px;width:26px;height:24px;cursor:pointer}',
      '#hb-players-list{display:flex;flex-direction:column;gap:5px;margin-top:8px;overflow-y:auto}',
      '.hb-player-row{display:flex;align-items:center;gap:8px;text-align:left;width:100%;padding:8px 10px;border:1px solid rgba(255,255,255,.14);',
      'border-radius:9px;background:rgba(255,255,255,.05);color:#fff;cursor:pointer;font:inherit}',
      '.hb-player-row.sel{border-color:#ffd25a;background:rgba(255,210,90,.14)}',
      '.hb-player-main{flex:1;min-width:0}.hb-player-name{font-weight:700;font-size:17px;line-height:1.1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.hb-player-meta{font-size:13px;opacity:.72;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.hb-player-tags{display:flex;gap:4px}.hb-tag{font-size:10px;font-weight:700;letter-spacing:.08em;padding:2px 5px;border-radius:5px}',
      '.hb-tag.friend{background:#2ea86a}.hb-tag.party{background:#b7791f}.hb-tag.muted{background:#555}.hb-tag.blocked{background:#a02c2c}',
      '.hb-ping{display:flex;gap:2px;align-items:flex-end}.hb-ping i{display:block;width:4px;background:#2ea86a;border-radius:1px}',
      '#hb-players-actions{margin-top:8px;display:none;flex-direction:column;gap:5px}',
      '#hb-players-actions.open{display:flex}',
      '#hb-players-actions .hb-act-title{font-weight:700;color:#ffd25a;font-size:15px}',
      '.hb-act{padding:8px 10px;border:1px solid rgba(255,255,255,.2);border-radius:8px;background:rgba(255,255,255,.06);color:#fff;cursor:pointer;text-align:left;font:inherit}',
      '.hb-act:hover{border-color:#ffd25a}',
      '.hb-players-empty{padding:12px 4px;opacity:.7;font-size:15px}',
    ].join('');
    document.head.appendChild(style);
    this.root = root;
    this.headEl = count;
    this.listEl = list;
    this.actionsEl = actions;
  }

  private rebuild(force = false): void {
    if (!this.root || !this.listEl) return;
    const net = this.net();
    const players: Remote[] = net?.players ? [...net.players.values()] : [];
    if (this.headEl) this.headEl.textContent = String(players.length);
    const rows: Row[] = [];
    const pp = this.game.player?.position;
    const px = pp ? pp.x : 0, pz = pp ? pp.z : 0;
    for (const r of players) {
      if (r.id === net?.localId) continue;
      let dist = Infinity, x = 0, y = 0, z = 0;
      if (typeof net?.sample === 'function' && typeof net.serverNow === 'function'
        && net.sample(r.id, net.serverNow() - 100, this.sample)) {
        x = this.sample.x; y = this.sample.y; z = this.sample.z;
        const dx = x - px, dz = z - pz;
        dist = Math.hypot(dx, dz);
      }
      rows.push({ remote: r, dist, x, y, z });
    }
    rows.sort((a, b) => a.dist - b.dist);
    const list = this.listEl;
    list.textContent = '';
    if (rows.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'hb-players-empty';
      empty.textContent = 'No other players in the city yet.';
      list.appendChild(empty);
    }
    for (const row of rows) list.appendChild(this.makeRow(row));
    void force;
    this.renderActions();
  }

  private makeRow(row: Row): HTMLButtonElement {
    const r = row.remote;
    const name = (r.name || `Player ${r.id}`).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 24);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'hb-player-row' + (this.selectedId === r.id ? ' sel' : '');
    const main = document.createElement('div');
    main.className = 'hb-player-main';
    const nameEl = document.createElement('div');
    nameEl.className = 'hb-player-name';
    nameEl.textContent = name;
    const meta = document.createElement('div');
    meta.className = 'hb-player-meta';
    meta.textContent = this.metaText(row);
    main.append(nameEl, meta);
    const tags = document.createElement('div');
    tags.className = 'hb-player-tags';
    if (this.friends.has(r.id)) tags.appendChild(this.tag('FRIEND', 'friend'));
    if (this.partyInvited.has(r.id)) tags.appendChild(this.tag('PARTY?', 'party'));
    if (this.muted.has(name.toLowerCase())) tags.appendChild(this.tag('MUTED', 'muted'));
    if (this.blockedIds.has(r.id) || this.blockedNames.has(name.toLowerCase())) tags.appendChild(this.tag('BLOCKED', 'blocked'));
    const ping = document.createElement('div');
    ping.className = 'hb-ping';
    ping.append(...this.pingBars(r));
    btn.append(main, tags, ping);
    btn.addEventListener('click', () => {
      this.selectedId = r.id;
      this.reportMode = false;
      this.rebuild();
    });
    return btn;
  }

  private tag(text: string, cls: string): HTMLSpanElement {
    const s = document.createElement('span');
    s.className = `hb-tag ${cls}`;
    s.textContent = text;
    return s;
  }

  private pingBars(r: Remote): HTMLElement[] {
    const raw = (r as any).ping;
    const ms = typeof raw === 'number' && Number.isFinite(raw) ? raw : this.lastRtt;
    const lit = ms <= 0 ? 4 : ms < 80 ? 4 : ms < 160 ? 3 : ms < 300 ? 2 : 1;
    const bars: HTMLElement[] = [];
    for (let i = 0; i < 4; i++) {
      const bar = document.createElement('i');
      bar.style.height = `${5 + i * 4}px`;
      bar.style.background = i < lit ? (lit >= 3 ? '#2ea86a' : lit === 2 ? '#e0a52e' : '#c0392b') : 'rgba(255,255,255,.25)';
      bars.push(bar);
    }
    return bars;
  }

  private metaText(row: Row): string {
    const dist = Number.isFinite(row.dist) ? `${Math.round(row.dist)} m` : '— m';
    let place = 'unknown';
    if (Number.isFinite(row.dist)) {
      try {
        const v = (this.game as any).venues?.venueAt?.(row.x, row.y, row.z);
        const venueName = typeof v === 'string' ? v : v?.name;
        place = venueName || this.game.city.districtAt(row.x, row.z).name;
      } catch { place = 'unknown'; }
    }
    return `${dist} · ${place}`;
  }

  private renderActions(): void {
    const el = this.actionsEl;
    if (!el) return;
    el.textContent = '';
    const net = this.net();
    const target = this.selectedId !== null && net?.players ? net.players.get(this.selectedId) : undefined;
    if (!this.openFlag || !target) { el.classList.remove('open'); return; }
    el.classList.add('open');
    const name = target.name || `Player ${target.id}`;
    if (this.reportMode) {
      const title = document.createElement('div');
      title.className = 'hb-act-title';
      title.textContent = `REPORT ${name.toUpperCase()}`;
      el.appendChild(title);
      for (const reason of REASONS) {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'hb-act'; b.textContent = reason;
        b.addEventListener('click', () => this.doReport(target, reason));
        el.appendChild(b);
      }
      const back = document.createElement('button');
      back.type = 'button'; back.className = 'hb-act'; back.textContent = 'Back';
      back.addEventListener('click', () => { this.reportMode = false; this.renderActions(); });
      el.appendChild(back);
      return;
    }
    const title = document.createElement('div');
    title.className = 'hb-act-title';
    title.textContent = name.toUpperCase();
    el.appendChild(title);
    const isMuted = this.muted.has(name.toLowerCase());
    const isBlocked = this.blockedIds.has(target.id) || this.blockedNames.has(name.toLowerCase());
    this.act(el, isMuted ? 'Unmute' : 'Mute', () => this.toggleMute(target));
    this.act(el, isBlocked ? 'Unblock' : 'Block', () => this.toggleBlock(target));
    if (!isBlocked) this.act(el, 'Direct message', () => { this.close(); (this.game as any).chat?.direct?.(target); });
    this.act(el, 'Report…', () => { this.reportMode = true; this.renderActions(); });
    this.act(el, this.friends.has(target.id) ? 'Remove friend' : 'Add friend', () => this.toggleFriend(target));
    this.act(el, this.partyInvited.has(target.id) ? 'Party invited' : 'Invite to party', () => this.inviteParty(target));
  }

  private act(parent: HTMLElement, label: string, fn: () => void): void {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'hb-act'; b.textContent = label;
    b.addEventListener('click', fn);
    parent.appendChild(b);
  }

  // ---- actions --------------------------------------------------------------

  chatAction(id: number, action: 'mute'|'block'): void {
    const r = this.net()?.players?.get(id);
    if (r) { if (action === 'mute') this.toggleMute(r); else this.toggleBlock(r); }
  }

  private toggleMute(r: Remote): void {
    const key = (r.name || '').toLowerCase();
    if (!key) return;
    if (this.muted.has(key)) this.muted.delete(key); else this.muted.add(key);
    this.saveNames(); this.syncChatSets();
    this.toast(this.muted.has(key) ? `MUTED ${r.name}` : `UNMUTED ${r.name}`, this.muted.has(key) ? 'their chat and bubbles are hidden' : '');
    this.rebuild();
  }

  private toggleBlock(r: Remote): void {
    const key = (r.name || '').toLowerCase();
    const net = this.net();
    if (!(net?.blocked instanceof Set)) { if (net) net.blocked = new Set<number>(); }
    const blocked = net?.blocked as Set<number> | undefined;
    if (this.blockedIds.has(r.id) || this.blockedNames.has(key)) {
      this.blockedIds.delete(r.id);
      if (key) this.blockedNames.delete(key);
      if (blocked instanceof Set) blocked.delete(r.id);
      net?.sendJson?.({ t: 'block', id: r.id, on: false, targetName: r.name });
      this.toast(`UNBLOCKED ${r.name}`, '');
    } else {
      this.blockedIds.add(r.id);
      if (key) this.blockedNames.add(key);
      if (blocked instanceof Set) blocked.add(r.id);
      net?.sendJson?.({ t: 'block', id: r.id, on: true, targetName: r.name });
      this.toast(`BLOCKED ${r.name}`, 'hidden from your world - no chat, bubbles or nameplate');
    }
    this.saveNames(); this.syncChatSets();
    this.rebuild();
  }

  private doReport(r: Remote, reason: string): void {
    this.net()?.sendJson?.({ t: 'report', id: r.id, targetName:r.name, reason });
    this.selectedId = null;
    this.reportMode = false;
    this.rebuild();
  }

  private toggleFriend(r: Remote): void {
    if (this.friends.has(r.id)) {
      this.friends.delete(r.id);
      this.net()?.sendJson?.({ t: 'friend', op: 'remove', id: r.id });
      this.toast(`REMOVED FRIEND`, r.name);
    } else {
      this.friends.add(r.id);
      this.net()?.sendJson?.({ t: 'friend', op: 'add', id: r.id });
      this.toast(`FRIEND REQUEST SENT`, r.name);
    }
    this.saveNames();
    this.rebuild();
  }

  private inviteParty(r: Remote): void {
    this.net()?.sendJson?.({ t: 'party', op: 'invite', id: r.id });
    this.partyInvited.add(r.id);
    this.toast(`PARTY INVITE SENT`, r.name);
    this.rebuild();
  }

  // ---- open / close ---------------------------------------------------------

  private canOpen(): boolean {
    const g = this.game as any;
    if (document.getElementById('ui')?.dataset.mode !== 'play') return false;
    if (g.pauseMenu?.isOpen || g.chat?.isOpen || g.phone?.open || g.gunShop?.isOpen || g.wardrobe?.isOpen) return false;
    const t = document.activeElement as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return false;
    return true;
  }

  open(): void {
    if (!this.active || this.openFlag || !this.canOpen()) return;
    this.openFlag = true;
    this.pinned = false;
    try { document.exitPointerLock?.(); } catch { /* already free */ }
    if (this.root) this.root.classList.add('open');
    this.rebuild();
  }

  close(): void {
    if (!this.openFlag) return;
    this.openFlag = false;
    this.pinned = false;
    this.selectedId = null;
    this.reportMode = false;
    if (this.root) this.root.classList.remove('open');
    if (this.actionsEl) this.actionsEl.classList.remove('open');
  }

  toggle(): void { this.openFlag ? this.close() : this.open(); }

  update(dt: number): void {
    if (!this.active) return;
    const down = this.game.input.down('Tab');
    // the touch MAP button holds a virtual Tab: that opens the map, not the player list
    if (down && !this.tabWasDown && !this.game.input.virtual.has('Tab')) this.open();
    if (!down && this.tabWasDown && this.openFlag && !this.pinned) this.close();
    this.tabWasDown = down;
    if (this.openFlag) {
      this.rebuildTimer -= dt;
      if (this.rebuildTimer <= 0) { this.rebuildTimer = 0.5; this.rebuild(); }
    }
  }

  debug(): { active: boolean; visible: boolean; open: boolean; muted: number; blocked: number; reported: number; players: number; pinned: boolean } {
    return {
      active: this.active,
      visible: this.openFlag,
      open: this.openFlag,
      muted: this.muted.size,
      blocked: Math.max(this.blockedIds.size, (this.net()?.blocked instanceof Set ? this.net().blocked.size : 0)),
      reported: this.reported,
      players: this.net()?.players?.size ?? 0,
      pinned: this.pinned,
    };
  }
}
