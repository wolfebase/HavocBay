import { LIMITS } from './protocol';
import type { Channel } from './protocol';
import type { Social } from './Social';
import './chat.css';

export interface ChatEntry {
  ch: string; name: string; text: string; system: boolean; seq: number; mine: boolean; at: string; id?: number; to?: string;
}
type Participant = { id: number; name: string };
export const CHANNEL_NAMES: Record<string, string> = { global: 'City', near: 'Nearby', party: 'Party', zone: 'District', venue: 'Venue', dm: 'Direct' };
const HINTS: Record<string, string> = {
  global: 'Everyone in this city', near: 'Anyone within 35 m', zone: 'Anyone within 600 m', party: 'Your party only',
};
interface Controls {
  open: () => void;
  close: () => void;
  send: () => void;
  channel: (ch: Channel) => void;
  direct: (peer: Participant) => void;
  choose: (peer: Participant, op: 'mute' | 'block' | 'report') => void;
  muted: (p: Participant) => boolean;
  blocked: (p: Participant) => boolean;
  players: () => Map<number, string>;
  social: () => Social | undefined;
}
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = 'hb-c-' + cls;
  if (text) node.textContent = text;
  return node;
}
function button(cls: string, text: string, click: () => void) {
  const b = el('button',cls,text);
  b.type = 'button';
  b.addEventListener('click',click);
  return b;
}

/** One real input on keyboard and touch. No game-loop repaint or untrusted markup. */
export class ChatPanel {
  private channelButtons = new Map<string, HTMLButtonElement>();
  private count = el('span','count');
  private audience = el('span','audience');
  private people = el('div','people');
  private peopleToggle = button('roster','People',()=>this.showPeople(!this.rosterLive));
  private notice = el('button','notice','Chat');
  private preview = el('span','preview');
  private invitation = el('div','invite');
  private hasMessages = false;
  private tally = el('span','unread');
  private length = el('span','length');
  private unread = 0;
  private lastSeq = -1;
  private selected: Participant | null = null;
  private rosterLive = false;
  private reply = el('div','direct');
  private root: HTMLDivElement;
  private lines: HTMLDivElement;
  private input: HTMLInputElement;
  private controls: Controls;

  constructor(root: HTMLDivElement, lines: HTMLDivElement, input: HTMLInputElement, controls: Controls) {
    this.root = root; this.lines = lines; this.input = input; this.controls = controls;
    root.classList.add('bay-chat');
    this.notice.type = 'button';
    this.notice.setAttribute('aria-label','Open city chat');
    this.notice.append(this.tally,el('kbd','key','Enter'));
    this.notice.addEventListener('click',controls.open);
    const title = el('div','title');
    const close = button('close','×',controls.close);
    close.setAttribute('aria-label','Close chat');
    title.append(el('strong','wordmark','BAY CHAT'),this.count,this.peopleToggle,close);
    const tabs = el('nav','tabs');
    tabs.setAttribute('aria-label','Send messages to');
    for (const ch of ['global','near','zone','party'] as Channel[]) {
      const b = button('tab',CHANNEL_NAMES[ch],()=>{ this.showPeople(false); controls.channel(ch); input.focus(); });
      b.dataset.channel = ch;
      tabs.appendChild(b);
      this.channelButtons.set(ch,b);
    }
    this.reply.hidden = true;
    this.people.hidden = true;
    this.people.setAttribute('aria-label','Player actions');
    this.people.setAttribute('role','region');
    lines.setAttribute('role','log');
    lines.setAttribute('aria-label','Chat history');
    lines.setAttribute('aria-live','polite');
    lines.setAttribute('tabindex','0');
    const intro = el('div','intro');
    intro.append(el('strong','invite-title','Bring a friend to the bay'), el('span','sub','Share the game link to play together.'));
    const copy = button('copy','Copy game link',async()=>{
      const url = location.origin + '/';
      try {
        await navigator.clipboard.writeText(url);
        copy.textContent = 'Copied ✓';
        setTimeout(()=>{ copy.textContent='Copy game link'; },2000);
      } catch { copy.textContent = url; }
    });
    this.invitation.append(intro,copy);
    this.invitation.hidden = true;
    const send = button('send','Send',()=>{controls.send(); input.focus();});
    send.id = 'hb-chat-send';
    const row = el('div','compose');
    row.append(input,this.length,send);
    const quick = el('div','quick');
    for (const text of ['Hey!', 'Need a ride?', 'Meet me here', 'Nice one!', 'Thanks!']) {
      quick.appendChild(button('phrase',text,()=>{ input.value = text; input.dispatchEvent(new Event('input')); input.focus(); }));
    }
    input.addEventListener('input',()=>this.reflect());
    root.append(this.notice,this.preview,title,tabs,this.reply,lines,this.people,this.audience,quick,row);
    for (const name of ['pointerdown','mousedown','touchstart','touchmove','wheel']) {
      root.addEventListener(name,e=>e.stopPropagation(),{passive:true});
    }
    window.visualViewport?.addEventListener('resize',this.fit);
    window.visualViewport?.addEventListener('scroll',this.fit);
    window.addEventListener('resize',this.fit);
    this.reflect();
    this.roster();
  }

  // iOS keyboard scrolls the visual viewport without resizing the page.
  private fit = () => {
    if (!this.root.classList.contains('open')) return;
    const vv = window.visualViewport;
    const height = vv?.height ?? innerHeight;
    this.root.style.setProperty('--chat-vh',height + 'px');
    this.root.style.setProperty('--chat-y',(vv?.offsetTop ?? 0) + 'px');
    this.root.classList.toggle('compact',height < 360);
    this.root.classList.toggle('short',height < 230);
  };
  setOpen(open: boolean) {
    if (open) { this.fit(); this.unread = 0; this.badge(); this.roster(); this.lines.scrollTop = this.lines.scrollHeight; }
    else { this.showPeople(false); this.preview.textContent = ''; }
  }
  reflect() {
    const left = LIMITS.CHAT_MAX - this.input.value.length;
    this.length.textContent = left < 30 ? String(left) : '';
  }
  channel(ch: Channel, target?: Participant) {
    for (const [key,b] of this.channelButtons) b.setAttribute('aria-pressed', String(!target && ch === key));
    this.reply.hidden = !target;
    this.reply.replaceChildren();
    if (target) this.reply.append(el('strong','dmname','Direct to ' + target.name),button('cancel','End direct',()=>this.controls.channel('global')));
    this.input.placeholder = target ? 'Message ' + target.name : 'Message ' + CHANNEL_NAMES[ch];
    this.audience.textContent = target ? 'Only you and ' + target.name : (HINTS[ch] ?? 'Nearby players') + '  ·  /help for commands';
  }
  private badge() {
    const label = this.unread > 9 ? '9+' : this.unread ? String(this.unread) : '';
    this.tally.textContent = label;
    const touch = document.querySelector<HTMLElement>('#hb-touch-top [data-btn="chat"]');
    if (touch) touch.dataset.unread = label;
  }
  private showPeople(on: boolean, selected: Participant | null = null) {
    this.rosterLive = on;
    this.selected = selected;
    this.root.classList.toggle('browsing',on);
    this.people.hidden = !on;
    this.peopleToggle.textContent = on ? 'Messages' : 'People';
    this.peopleToggle.setAttribute('aria-expanded',String(on));
    if (on) { this.input.blur(); this.roster(); }
    else this.people.replaceChildren();
  }
  roster() {
    const players = this.controls.players();
    this.count.textContent = (players.size + 1) + ' in city';
    this.invitation.hidden = !!players.size || this.hasMessages;
    if (!this.rosterLive) return;
    this.people.replaceChildren();
    const p = this.selected;
    const social = this.controls.social();
    if (p && players.get(p.id) === p.name) {
      this.people.append(button('link','‹ Everyone',()=>this.showPeople(true)),el('strong','selected',p.name));
      const actions = el('div','actions');
      if (!this.controls.blocked(p)) {
        actions.append(button('dm','Direct message',()=>{this.showPeople(false); this.controls.direct(p); this.input.focus();}));
        if (social && !social.isPartyMember(p.id) && !this.controls.muted(p)) {
          const invite = button('link','Invite to party',()=>{
            social.inviteParty(p.id);
            invite.textContent = 'Invite sent';
            invite.disabled = true;
          });
          actions.append(invite);
        }
        actions.append(button('link',this.controls.muted(p) ? 'Unmute' : 'Mute',()=>this.controls.choose(p,'mute')));
      }
      actions.append(button('link',this.controls.blocked(p) ? 'Unblock' : 'Block',()=>this.controls.choose(p,'block')));
      actions.append(button('report','Report',()=>{
        this.people.replaceChildren(el('span','reportnote','Send a report about ' + p.name + ' with up to four recent messages they sent you?'),
          button('report','Send report',()=>{this.showPeople(false);this.controls.choose(p,'report');}),
          button('link','Cancel',()=>this.roster()));
      }));
      this.people.append(actions);
      return;
    }
    const invite = social?.pendingParty;
    if (invite && players.get(invite.id) === invite.name && !this.controls.blocked(invite) && !this.controls.muted(invite)) {
      this.people.append(button('dm','Join ' + invite.name + '’s party',()=>{
        if (invite !== social?.pendingParty) { this.roster(); return; }
        social.acceptInvite();
        this.showPeople(false);
        this.controls.channel('party');
      }));
    } else if (social && social.partyIds.length) {
      this.people.append(button('link','Leave party',()=>{ social.leaveParty(); this.roster(); }));
    }
    if (!players.size) this.people.append(el('span','quiet','You have the city to yourself. Invite a friend to join you.'));
    for (const [id,name] of players) {
      const peer = {id,name};
      const state = this.controls.blocked(peer) ? 'Blocked' : this.controls.muted(peer) ? 'Muted' : 'Message or manage';
      const b = button('person',name,()=>this.showPeople(true,peer));
      b.append(el('span','sub',state + '  ›'));
      this.people.appendChild(b);
    }
  }
  fade() { this.preview.textContent = ''; }
  append(e: ChatEntry) {
    if (e.seq <= this.lastSeq) return;
    this.lastSeq = e.seq;
    const opened = this.root.classList.contains('open');
    const atEnd = opened && this.lines.scrollHeight - this.lines.scrollTop - this.lines.clientHeight < 28;
    const row = el('div',e.system ? 'system' : 'message');
    if (!e.system) {
      const who = e.to ? 'To ' + e.to : e.mine ? 'You' : e.name;
      const meta = el('div','meta');
      const label = el('span','channel',CHANNEL_NAMES[e.ch] ?? 'City');
      label.dataset.channel = e.ch;
      const author = !e.mine && e.id ? button('author',who,()=>this.showPeople(true,{id:e.id!,name:e.name})) : el('strong','self',who);
      meta.append(label,author,el('time','time',e.at));
      row.append(meta);
    }
    const body = el('span','body',e.text); body.dir='auto';
    row.append(body);
    this.lines.appendChild(row);
    if (!e.system) { this.hasMessages=true; this.invitation.remove(); }
    else if (!this.hasMessages) this.lines.appendChild(this.invitation);
    if (this.lines.childElementCount > 100) this.lines.firstElementChild?.remove();
    if (opened && (e.mine || atEnd)) this.lines.scrollTop = this.lines.scrollHeight;
    if (!opened && !e.mine) {
      this.preview.textContent = e.system ? e.text : e.ch === 'dm' ? 'Direct message from ' + e.name : e.name + ' · ' + e.text;
      if (!e.system) {this.unread++;this.badge();}
    }
  }
}
