/**
 * S412 [N1] — boot-time self-test for the net wire codec (src/net/protocol.ts).
 * Runs protocolSelfTest() once in the constructor; zero per-frame work, no draws.
 */
import type { Game, System } from '../core/Game';
import { protocolSelfTest } from './protocol';

export class ProtocolCheck implements System {
  private readonly ok: boolean;

  constructor(game: Game) {
    (game as any).protocolCheck = this;
    this.ok = protocolSelfTest();
    if (!this.ok) console.warn('[net] protocolSelfTest FAILED — wire codec round-trip mismatch');
  }

  update(): void { /* one-shot self-test only; no per-frame work */ }

  debug(): { active: boolean; visible: boolean; selfTest: boolean } {
    return { active: true, visible: false, selfTest: this.ok };
  }
}
