import { setNetScope } from './NetStorage';
import './account.css';

type Session = { name?:string; account?:string; lastPlace?:unknown; scope?:string; outfits?:unknown };
type Mode = 'register' | 'login' | 'recover' | 'logout';
let current: Session = {};
const label = () => current.account ? 'Account · ' + current.account : 'Sign in / create account';
function applySession(data: Session) {
  current = data;
  const scope = data.scope || '';
  setNetScope(scope);
  try {
    const before = localStorage.getItem('hb.net.scope') || '';
    if (before !== scope) {
      for (const k of ['name','last','resume','adult']) localStorage.removeItem('hb.net.' + k);
      if (scope) localStorage.setItem('hb.net.scope',scope);
      else localStorage.removeItem('hb.net.scope');
    }
    if (data.name) localStorage.setItem('hb.net.name',data.name);
    if (scope && data.lastPlace) localStorage.setItem('hb.net.last',JSON.stringify(data.lastPlace));
    if (scope && data.outfits) localStorage.setItem('havocbay-outfit-v1', JSON.stringify(data.outfits));
  } catch { /* server identity still works with localStorage disabled */ }
  document.querySelectorAll('.hb-account-trigger').forEach(el => { el.textContent = label(); });
}
export async function syncAccount(): Promise<Session> {
  const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(),2000);
  try {
    const r = await fetch('/api/session',{cache:'no-store',signal:ctrl.signal});
    if (r.ok) applySession(await r.json());
  } catch { /* the game has its own offline entry */ } finally { clearTimeout(timer); }
  return current;
}
export function mountAccount(host:HTMLElement) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'hb-account-trigger'; b.textContent = label();
  b.addEventListener('click', () => openAccount(current.account ? 'logout' : 'login'));
  host.appendChild(b);
}

function openAccount(initial: Mode) {
  const dialog = document.createElement('dialog');
  dialog.id = 'hb-account';
  dialog.setAttribute('aria-labelledby','hb-account-title');
  document.body.appendChild(dialog);
  let busy = false, reload = false;
  dialog.addEventListener('keydown', e => e.stopPropagation());
  dialog.addEventListener('cancel', e => { if (busy || reload) e.preventDefault(); });
  dialog.addEventListener('close', () => { dialog.remove(); if (reload) location.reload(); });
  const node = <K extends keyof HTMLElementTagNameMap>(parent:HTMLElement, tag:K, text='') => {
    const el = document.createElement(tag); el.textContent = text; parent.appendChild(el); return el;
  };
  function render(mode: Mode) {
    dialog.replaceChildren();
    const register = mode==='register', recover = mode==='recover', logout = mode==='logout';
    const title = {register:'Save across devices',login:'Welcome back',recover:'Recover account',logout:'Your account'}[mode];
    node(dialog,'small','HAVOC BAY   /   PLAYER ID');
    node(dialog,'h2',title).id = 'hb-account-title';
    node(dialog,'p',logout ? 'Signed in as '+current.account+'. Sign out before sharing this device. Your online save stays with your account.' :
      register ? 'Keep your current guest progress. Your private account name is separate from the name other players see.' :
      recover ? 'Use your one-time recovery code. You’ll get a new code after resetting your password.' :
      'Bring your wallet, outfit and last safe spot here. Signing in ends play on your other device.');
    const form = node(dialog,'form');
    const field = (caption:string, name:string, type:string, complete:string) => {
      const wrap = node(form,'label',caption);
      const el = node(wrap,'input');
      el.required = true; el.name = name; el.type = type; el.spellcheck = false;
      el.setAttribute('autocomplete',complete); el.autocapitalize = 'off';
      el.maxLength = name==='handle' ? 32 : 128;
      return el;
    };
    if (!logout) {
      const handle = field('Account name','handle','text','username');
      handle.placeholder = 'Letters, digits or underscore'; handle.pattern = '[a-zA-Z0-9_]{4,32}';
      if (recover) field('Recovery code','code','password','off');
      const pass = field(recover?'New password':'Password','password','password',register || recover?'new-password':'current-password');
      pass.minLength = 15; pass.placeholder = 'At least 15 characters';
    }
    if (register) {
      const wrap = node(form,'label'); wrap.className = 'hb-age';
      const check = node(wrap,'input'); check.type = 'checkbox'; check.required = true; check.name = 'adult';
      const caption = node(wrap,'span','I’m 18 or older and accept the ');
      const a = node(caption,'a','Terms of Use'); a.href = '/legal/terms.html'; a.target = '_blank'; a.rel='noopener';
    }
    const notice = node(form,'div'); notice.setAttribute('role','alert');
    const submit = node(form,'button',{register:'Create account',login:'Sign in',recover:'Reset password',logout:'Sign out'}[mode]);
    submit.type='submit'; submit.className='hb-primary';
    if (!logout) {
      const nav = node(dialog,'nav');
      for (const [target,caption] of [['login','Sign in'],['register','Create account'],['recover','Forgot password?']] as const) {
        if (target === mode) continue;
        node(nav,'button',caption).onclick = () => { if (!busy) render(target); };
      }
    }
    node(dialog,'button','Back to game').onclick = () => { if (!busy) dialog.close(); };
    form.onsubmit = async e => {
      e.preventDefault();
      if (busy) return;
      const fields = new FormData(form);
      busy = true; submit.disabled = true; notice.textContent = '';
      const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(),20000);
      try {
        const res = await fetch('/api/account/'+mode, {method:'POST',signal:ctrl.signal,cache:'no-store',credentials:'same-origin',
          headers:{'Content-Type':'application/json'},body:JSON.stringify({handle:fields.get('handle'),password:fields.get('password'),code:fields.get('code'),adult:fields.has('adult')})});
        const data = await res.json();
        if (!res.ok || !data.ok) { notice.textContent = data.error || 'Try again in a moment.'; return; }
        form.reset(); reload = true; applySession(data);
        if (register) try { localStorage.setItem('hb.net.adult','1'); } catch { /* private mode */ }
        if (!data.recovery) { dialog.close(); return; }
        dialog.replaceChildren();
        node(dialog,'small','ACCOUNT SAVED');
        node(dialog,'h2','Keep this code safe').id = 'hb-account-title';
        node(dialog,'p','Save this one-time recovery code in your password manager. It is shown only once. There is no email reset. Never share it in chat.');
        const code = node(dialog,'code',data.recovery);
        const copy = node(dialog,'button','Copy recovery code');
        copy.onclick = async () => {
          try { await navigator.clipboard.writeText(data.recovery); copy.textContent='Copied'; }
          catch { const sel=window.getSelection(); sel?.selectAllChildren(code); copy.textContent='Select and copy the code'; }
        };
        const done = node(dialog,'button','I saved it · Continue'); done.className='hb-primary'; done.onclick = () => dialog.close();
      } catch { notice.textContent = 'Could not reach the account service. Check your connection.'; }
      finally { busy = false; submit.disabled = false; clearTimeout(timer); }
    };
  }
  render(initial);
  dialog.showModal();
}
