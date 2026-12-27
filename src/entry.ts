// First paint has no dependency on the physics engine, renderer, models or activity chunks.
import { isChunkError, staleReload, whenStaleFails } from './net/UpdateCheckGuard';
import { syncAccount } from './net/AccountUI';
import { isOnlineQuery } from './net/NetStorage';
import { JoinScreen } from './ui/JoinScreen';
import { bootFailedCard } from './ui/PageGuards';

const online = import.meta.env.PROD && isOnlineQuery();
const session = online ? syncAccount().catch(() => undefined) : Promise.resolve(undefined);
if (online) {
  new JoinScreen(undefined, session);
  performance.mark('hb:lobby');
}
function stage(step: number, text: string): void {
  const progress = document.querySelector<HTMLProgressElement>('#hb-boot progress');
  if (progress) progress.value = step;
  document.querySelectorAll('.hb-step').forEach(el => {
    el.textContent = text;
    el.setAttribute('data-step', String(step));
  });
}
async function begin(): Promise<void> {
  stage(1, 'Loading the city engine…');
  try {
    const { start } = await import('./main');
    start(session, stage);
  } catch (e) {
    if (isChunkError(e)) staleReload('entry');
    whenStaleFails(() => bootFailedCard('The game download was interrupted. Check your connection and try again.'));
  }
}
if (online) {
  let started = false;
  const launch = () => { if (!started) { started = true; void begin(); } };
  requestAnimationFrame(() => setTimeout(launch, 0));
  setTimeout(launch, 150); // background tabs can suspend animation frames
} else void begin();
