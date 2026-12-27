/** Keyboard + mouse + gamepad input. Query with down()/pressed(); call endFrame() once per frame. */
import { LEAD } from '../physics/FrameLead';

export class Input {
  private keys = new Set<string>();
  private justPressed = new Set<string>();
  mouseDX = 0;
  mouseDY = 0;
  wheel = 0;
  mouseDown = [false, false, false];
  mousePressed = [false, false, false];
  /** Mouse-look gain (1 = default). Set from the pause menu; scales accumulated deltas. */
  lookGain = 1;
  /** Flip the vertical mouse-look sign. Set from the pause menu; persisted there. */
  invertY = false;
  /** Flip the horizontal mouse-look sign. Set from the pause menu; persisted there. */
  invertX = false;
  locked = false;
  lastActivity = performance.now();
  /** Virtual keys, used by the autopilot / test harness to drive the game. */
  virtual = new Set<string>();
  /** Touch stick on foot, camera-relative: x right, y forward, -1..1 (0, 0 = not used). Player walks the exact angle; axis() stays on / off. */
  stickX = 0;
  stickY = 0;

  /** Touch stick in a car: how far the wheel is turned, -1..1 (0 = not used). Keys stay on / off. */
  steerX = 0;
  /** Pad triggers in a car (gas - brake), or the stick in a helicopter: -1..1 (0 = not used). */
  driveY = 0;
  /** Set while a controller is connected (ui/play/PadControls.ts): Game calls it at the start of a frame, before anything reads the input. */
  poll: (() => void) | null = null;

  /** Set on a touch screen (systems/Interact.ts): called when somebody asks for the E key, so that a running game that needs it gets a button. */
  askedE: (() => void) | null = null;

  constructor(private canvas: HTMLCanvasElement) {
    window.addEventListener('keydown', (e) => {
      if (['Tab', 'Space', 'ArrowUp', 'ArrowDown', 'F1', 'F2', 'F3', 'F4'].includes(e.code)) e.preventDefault();
      if (!e.repeat) this.justPressed.add(e.code);
      this.keys.add(e.code);
      this.lastActivity = performance.now();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
    canvas.addEventListener('click', () => {
      if (!this.locked) canvas.requestPointerLock?.();
    });
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === canvas;
    });
    window.addEventListener('mousemove', (e) => {
      if (this.locked) {
        const gain = Number.isFinite(this.lookGain) && this.lookGain > 0 ? this.lookGain : 1;
        this.mouseDX += e.movementX * gain * (this.invertX ? -1 : 1);
        this.mouseDY += e.movementY * gain * (this.invertY ? -1 : 1);
        this.lastActivity = performance.now();
      }
    });
    window.addEventListener('mousedown', (e) => {
      // A tap on a phone sends a mouse click too, and `locked` is always true there: a tap on a map or chat button fired the gun.
      if (this.locked && e.target !== canvas) { this.lastActivity = performance.now(); return; }
      this.mouseDown[e.button] = true;
      this.mousePressed[e.button] = true;
      this.lastActivity = performance.now();
    });
    window.addEventListener('mouseup', (e) => (this.mouseDown[e.button] = false));
    window.addEventListener('wheel', (e) => (this.wheel += Math.sign(e.deltaY)));
    window.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  down(code: string): boolean {
    if (this.askedE && code === 'KeyE') this.askedE();
    return this.keys.has(code) || this.virtual.has(code);
  }
  pressed(code: string): boolean {
    if (this.askedE && code === 'KeyE') this.askedE();
    return this.justPressed.has(code);
  }
  /** Swallow a key press so nothing later this frame also reacts to it. */
  consume(code: string) {
    this.justPressed.delete(code);
  }
  /** Simulate a single key press (autopilot / tests). */
  tap(code: string) {
    this.justPressed.add(code);
  }
  axis(neg: string, pos: string): number {
    if (this.steerX !== 0 && pos === 'KeyD' && neg === 'KeyA') return this.steerX;
    if (this.driveY !== 0 && pos === 'KeyW' && neg === 'KeyS') return this.driveY;
    return (this.down(pos) ? 1 : 0) - (this.down(neg) ? 1 : 0);
  }
  idleSeconds(): number {
    return (performance.now() - this.lastActivity) / 1000;
  }
  endFrame() {
    LEAD.t = 0; // the picture is made: physics code sees plain positions again
    this.justPressed.clear();
    this.mouseDX = 0;
    this.mouseDY = 0;
    this.wheel = 0;
    this.mousePressed = [false, false, false];
  }
}
