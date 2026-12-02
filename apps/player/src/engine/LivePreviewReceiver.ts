import type { Socket } from 'socket.io-client';
import {
  isLivePreviewMessage,
  type LivePreviewBounds,
} from '@vewport/shared-types';
import { logger } from '../utils/logger';

/**
 * State machine for the player-side WebRTC preview receiver.
 *
 *   idle      → waiting for an offer.
 *   receiving → an offer arrived; we're negotiating SDP + ICE.
 *   live      → ICE connection state moved to 'connected', media flowing.
 *   ended     → peer connection closed (cleanly or due to error).
 *
 * The state transition graph is intentionally one-way per session:
 * once we move to `ended` we tear down the entire connection — a fresh
 * offer must arrive to start a new session, which restarts the cycle.
 */
export type ReceiverState = 'idle' | 'receiving' | 'live' | 'ended';

/**
 * Payload shapes the server uses to signal preview events. These mirror
 * the gateway's `preview:*-from-server` events declared in
 * `apps/api/src/modules/screens/gateways/screens.gateway.ts`.
 */
interface OfferFromServer {
  screenId: string;
  sdp: string;
  sessionId: string;
}

interface IceFromServer {
  screenId: string;
  candidate: RTCIceCandidateInit;
}

interface EndFromServer {
  screenId: string;
}

export interface LivePreviewReceiverOptions {
  /**
   * The shared `socket.io-client` Socket already connected to the
   * `/screens` namespace. The receiver attaches three listeners and
   * removes them all in `destroy()`.
   */
  socket: Socket;
  /**
   * Optional ICE configuration. Defaults to Google's public STUN if
   * the player wasn't given a `VITE_WEBRTC_ICE_SERVERS` value.
   */
  iceServers?: RTCIceServer[];
  /**
   * Mount point — the receiver creates a fullscreen `<video>` sibling
   * here. We don't replace the mount's children so the rest of the
   * player UI (placeholder, debug overlay, etc.) keeps rendering
   * underneath the preview surface.
   */
  mountTo: HTMLElement;
}

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
];

/**
 * Session 7.1 Track C — receiver-side grace period before teardown.
 *
 * When `iceConnectionState` momentarily transitions to `'disconnected'`
 * we delay the teardown for `RECEIVER_RECONNECT_GRACE_MS` so a transient
 * blip (≤3s of WiFi instability is common) doesn't tear the video down
 * out from under the viewer. While the timer is pending we render a small
 * "Reconnecting…" badge above the existing "LIVE PREVIEW" tag. If ICE
 * recovers naturally, the badge is removed and the video keeps playing.
 * If the grace expires, OR ICE transitions to a hard failure state
 * (`'failed'` / `'closed'`), the receiver tears down.
 */
export const RECEIVER_RECONNECT_GRACE_MS = 5_000;

/**
 * Player-side receiver for the designer's "live preview" feature.
 *
 * Responsibilities:
 *  - Listen for `preview:offer-from-server` on the shared socket.
 *  - On offer: build a fresh `RTCPeerConnection`, attach the incoming
 *    track to a fullscreen `<video>` element, answer with SDP, relay
 *    local ICE back to the server.
 *  - On ICE-from-server: feed it into the active peer connection.
 *  - On end-from-server (or ICE failure / disconnect): tear down.
 *
 * The receiver NEVER throws out of any socket handler. Every error
 * branch logs a warning and tears down — a partially-initialised peer
 * connection is always wrong, so we'd rather end the session and let
 * the designer issue a fresh offer than leave a phantom video element
 * pinned to the screen.
 */
export class LivePreviewReceiver {
  private readonly socket: Socket;
  private readonly iceServers: RTCIceServer[];
  private readonly mountTo: HTMLElement;
  private pc: RTCPeerConnection | null = null;
  private remoteStream: MediaStream | null = null;
  private videoEl: HTMLVideoElement | null = null;
  private overlayEl: HTMLDivElement | null = null;
  /**
   * Session 7.1 Track C — small "Reconnecting…" badge anchored above the
   * "LIVE PREVIEW" overlay. `null` whenever we aren't in the grace period.
   */
  private reconnectBadgeEl: HTMLDivElement | null = null;
  /**
   * Session 7.1 Track C — pending grace-period timeout. While non-null the
   * receiver is in the "wait and see" window; the video element is left in
   * place. Cleared on natural ICE recovery, on grace expiry, on hard ICE
   * failure, and during `teardown()` / `destroy()`.
   */
  private reconnectGraceTimer: ReturnType<typeof setTimeout> | null = null;
  private state: ReceiverState = 'idle';
  private currentScreenId: string | null = null;
  private readonly listeners = new Set<(s: ReceiverState) => void>();
  private destroyed = false;

  // ----- Session 7.1 Track B — collab data-channel overlay state -----
  /**
   * The remote-side `'collab'` data channel, surfaced by the
   * `ondatachannel` event. `null` until the designer's offer creates
   * one (offers without a collab channel still produce a working
   * video-only preview).
   */
  private collabChannel: RTCDataChannel | null = null;
  /**
   * Container that holds the cursor dot SVG + the per-element selection
   * rect divs. Created lazily on first cursor or selection message and
   * removed in `detachCollabOverlays()` / `teardown()`. Sized to fill
   * the `<video>` element so child positions can be expressed in the
   * same `[0, 1] * videoWidth` math the wire format uses.
   */
  private collabOverlayEl: HTMLDivElement | null = null;
  /**
   * Single SVG `<circle>` host for the cursor dot. We keep the same
   * element across cursor messages and just update its `cx`/`cy`
   * attributes — re-creating an SVG node on every cursor frame would
   * be wasteful at 60Hz.
   */
  private collabCursorSvg: SVGSVGElement | null = null;
  private collabCursorCircle: SVGCircleElement | null = null;
  /**
   * Per-cursor-message hide timer. Each new cursor message refreshes
   * the timer; if no cursor arrives for two seconds the dot fades. We
   * don't tie this to selection messages — selections are independent
   * of cursor presence.
   */
  private collabCursorTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * The current set of selection-rect `<div>` elements. Cleared and
   * rebuilt on every selection message — selections are infrequent
   * enough that re-rendering all rects is simpler than diffing.
   */
  private collabSelectionRects: HTMLDivElement[] = [];

  constructor(opts: LivePreviewReceiverOptions) {
    this.socket = opts.socket;
    this.iceServers =
      opts.iceServers && opts.iceServers.length > 0
        ? opts.iceServers
        : DEFAULT_ICE_SERVERS;
    this.mountTo = opts.mountTo;

    this.socket.on('preview:offer-from-server', this.onOffer);
    this.socket.on('preview:ice-from-server', this.onIce);
    this.socket.on('preview:end-from-server', this.onEnd);
  }

  /**
   * Tear down everything: peer connection, DOM elements, socket
   * listeners. Idempotent — safe to call multiple times.
   */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    try {
      this.socket.off('preview:offer-from-server', this.onOffer);
      this.socket.off('preview:ice-from-server', this.onIce);
      this.socket.off('preview:end-from-server', this.onEnd);
    } catch (error: unknown) {
      logWarn('socket detach failed', error);
    }
    this.teardown();
    this.listeners.clear();
  }

  getState(): ReceiverState {
    return this.state;
  }

  /**
   * Subscribe to receiver state transitions. Returns an unsubscribe.
   */
  onStateChange(cb: (s: ReceiverState) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  // ---- Socket handlers (arrow methods so `socket.off` matches identity) ----

  private readonly onOffer = (raw: unknown): void => {
    void this.handleOffer(raw).catch((error: unknown) => {
      logWarn('offer handler crashed', error);
      this.teardown();
    });
  };

  private async handleOffer(raw: unknown): Promise<void> {
    const payload = parseOffer(raw);
    if (!payload) {
      logWarn('ignoring malformed preview:offer-from-server payload', raw);
      return;
    }
    if (this.destroyed) return;

    // Fresh session: tear down any prior peer connection. This is the
    // correct behaviour even if the prior session is technically still
    // "live" — the designer is the source of truth for which preview
    // is active, and they just sent a new offer.
    this.teardown();
    this.currentScreenId = payload.screenId;
    this.setState('receiving');

    let pc: RTCPeerConnection;
    try {
      pc = new RTCPeerConnection({ iceServers: this.iceServers });
    } catch (error: unknown) {
      logWarn('failed to construct RTCPeerConnection', error);
      this.teardown();
      return;
    }
    this.pc = pc;

    // Session 7.1 Track B — accept the designer's `'collab'` data channel.
    // The designer creates the channel BEFORE its `createOffer()` so it
    // lands in the SDP; the player surfaces it as an `RTCDataChannelEvent`.
    pc.ondatachannel = (ev: RTCDataChannelEvent): void => {
      this.attachCollabChannel(ev.channel);
    };

    pc.onicecandidate = (event: RTCPeerConnectionIceEvent): void => {
      if (!event.candidate) return;
      const candidateInit = event.candidate.toJSON();
      try {
        this.socket.emit('preview:ice', {
          screenId: payload.screenId,
          candidate: candidateInit,
        });
      } catch (error: unknown) {
        logWarn('failed to emit ICE candidate', error);
      }
    };

    pc.ontrack = (event: RTCTrackEvent): void => {
      const incoming = event.streams[0] ?? new MediaStream([event.track]);
      this.attachMedia(incoming);
    };

    pc.oniceconnectionstatechange = (): void => {
      const ice = pc.iceConnectionState;
      if (ice === 'connected' || ice === 'completed') {
        // Track C — natural recovery while the grace timer was pending.
        // Cancel the timer, hide the badge, keep the video element.
        if (this.reconnectGraceTimer !== null) {
          clearTimeout(this.reconnectGraceTimer);
          this.reconnectGraceTimer = null;
          this.hideReconnectBadge();
        }
        this.setState('live');
        return;
      }
      if (ice === 'disconnected') {
        // Track C — DO NOT tear down. Show the "Reconnecting…" badge and
        // arm the 5s grace timer. If a second `'disconnected'` fires while
        // the timer is already pending we keep the existing timer (the
        // sender's restartIce attempt will likely flip ICE back to
        // `'connected'` first and clear it).
        if (this.reconnectGraceTimer === null) {
          this.showReconnectBadge();
          this.reconnectGraceTimer = setTimeout(() => {
            // Grace expired — the connection didn't recover and the sender
            // didn't successfully ICE-restart in time. Tear down so the
            // viewer isn't staring at a frozen frame indefinitely.
            this.reconnectGraceTimer = null;
            logWarn(
              'ICE disconnected for ' +
                String(RECEIVER_RECONNECT_GRACE_MS) +
                'ms — tearing down preview',
              null,
            );
            this.teardown();
          }, RECEIVER_RECONNECT_GRACE_MS);
        }
        return;
      }
      if (ice === 'failed' || ice === 'closed') {
        // Hard failure — skip the grace period entirely. Cancel any pending
        // grace timer and tear down immediately.
        if (this.reconnectGraceTimer !== null) {
          clearTimeout(this.reconnectGraceTimer);
          this.reconnectGraceTimer = null;
        }
        logWarn('ICE state ' + ice + ' — tearing down preview', null);
        this.teardown();
      }
    };

    pc.onconnectionstatechange = (): void => {
      const conn = pc.connectionState;
      if (conn === 'failed' || conn === 'closed') {
        this.teardown();
      }
    };

    try {
      await pc.setRemoteDescription({ type: 'offer', sdp: payload.sdp });
    } catch (error: unknown) {
      logWarn('setRemoteDescription failed', error);
      this.teardown();
      return;
    }

    let answer: RTCSessionDescriptionInit;
    try {
      answer = await pc.createAnswer();
    } catch (error: unknown) {
      logWarn('createAnswer failed', error);
      this.teardown();
      return;
    }

    try {
      await pc.setLocalDescription(answer);
    } catch (error: unknown) {
      logWarn('setLocalDescription failed', error);
      this.teardown();
      return;
    }

    if (this.destroyed) {
      // Edge case: caller destroyed us while we were awaiting setLocal.
      this.teardown();
      return;
    }

    try {
      this.socket.emit('preview:answer', {
        screenId: payload.screenId,
        sdp: answer.sdp ?? '',
      });
    } catch (error: unknown) {
      logWarn('failed to emit answer', error);
      this.teardown();
    }
  }

  private readonly onIce = (raw: unknown): void => {
    void this.handleIce(raw).catch((error: unknown) => {
      logWarn('ice handler crashed', error);
    });
  };

  private async handleIce(raw: unknown): Promise<void> {
    const payload = parseIce(raw);
    if (!payload) {
      logWarn('ignoring malformed preview:ice-from-server payload', raw);
      return;
    }
    const pc = this.pc;
    if (!pc) {
      // Tolerant: a server may have buffered ICE during a brief
      // teardown / re-offer race. Drop on the floor.
      return;
    }
    try {
      await pc.addIceCandidate(payload.candidate);
    } catch (error: unknown) {
      logWarn('addIceCandidate failed', error);
    }
  }

  private readonly onEnd = (raw: unknown): void => {
    const payload = parseEnd(raw);
    if (!payload) {
      logWarn('ignoring malformed preview:end-from-server payload', raw);
      return;
    }
    if (
      this.currentScreenId !== null &&
      payload.screenId !== this.currentScreenId
    ) {
      // End for a different screen — ignore. Shouldn't happen in practice
      // because each player only knows about its own screen, but cheap
      // to guard against a server-side bug.
      return;
    }
    this.teardown();
  };

  // ---- DOM helpers ----

  private attachMedia(stream: MediaStream): void {
    if (this.destroyed) return;
    this.remoteStream = stream;
    if (!this.videoEl) {
      const video = document.createElement('video');
      video.autoplay = true;
      video.playsInline = true;
      // Muted is REQUIRED for autoplay in every browser shipping today;
      // the designer is the only audience and they hear their own audio
      // locally, so muting the player end is correct semantically too.
      video.muted = true;
      video.setAttribute('aria-label', 'Live preview');
      const styles: Partial<CSSStyleDeclaration> = {
        position: 'fixed',
        top: '0',
        left: '0',
        right: '0',
        bottom: '0',
        width: '100vw',
        height: '100vh',
        objectFit: 'contain',
        background: 'black',
        zIndex: '9999',
      };
      Object.assign(video.style, styles);
      this.mountTo.appendChild(video);
      this.videoEl = video;
    }
    this.videoEl.srcObject = stream;
    // Best-effort start — if play() is rejected (rare since we're muted),
    // the browser will retry on the next user gesture or once enough
    // data is buffered.
    const playPromise = this.videoEl.play();
    if (playPromise && typeof playPromise.then === 'function') {
      playPromise.catch((error: unknown) => {
        logWarn('video.play() rejected', error);
      });
    }
    if (!this.overlayEl) {
      const overlay = document.createElement('div');
      overlay.textContent = 'LIVE PREVIEW';
      const styles: Partial<CSSStyleDeclaration> = {
        position: 'fixed',
        top: '12px',
        left: '12px',
        background: 'rgba(220, 38, 38, 0.9)',
        color: 'white',
        padding: '4px 8px',
        font: '12px sans-serif',
        borderRadius: '4px',
        zIndex: '10000',
        pointerEvents: 'none',
      };
      Object.assign(overlay.style, styles);
      this.mountTo.appendChild(overlay);
      this.overlayEl = overlay;
    }
  }

  /**
   * Track C — render the small "Reconnecting…" badge above the existing
   * "LIVE PREVIEW" red badge. Idempotent: noop if already shown.
   */
  private showReconnectBadge(): void {
    if (this.destroyed) return;
    if (this.reconnectBadgeEl) return;
    const badge = document.createElement('div');
    badge.textContent = 'Reconnecting…';
    badge.setAttribute('aria-live', 'polite');
    const styles: Partial<CSSStyleDeclaration> = {
      position: 'fixed',
      // Sits a row above the LIVE PREVIEW overlay (which is at top:12px,
      // height ~20px including padding). 36px clears it with a small gap.
      top: '36px',
      left: '12px',
      background: 'rgba(63, 63, 70, 0.85)',
      color: 'rgb(212, 212, 216)',
      padding: '2px 6px',
      font: '10px sans-serif',
      borderRadius: '3px',
      zIndex: '10000',
      pointerEvents: 'none',
    };
    Object.assign(badge.style, styles);
    this.mountTo.appendChild(badge);
    this.reconnectBadgeEl = badge;
  }

  /**
   * Track C — remove the "Reconnecting…" badge. Idempotent.
   */
  private hideReconnectBadge(): void {
    if (!this.reconnectBadgeEl) return;
    try {
      this.reconnectBadgeEl.remove();
    } catch (error: unknown) {
      logWarn('reconnect badge removal failed', error);
    }
    this.reconnectBadgeEl = null;
  }

  // ----- Session 7.1 Track B — collab data-channel + overlays -----

  /**
   * Attach handlers to a freshly-arrived `'collab'` data channel.
   * Replaces any previously-attached channel (cleanly closing it
   * first) — re-offers from the designer can hand us a new channel
   * mid-session and we never want two live at once.
   */
  private attachCollabChannel(channel: RTCDataChannel): void {
    if (this.destroyed) {
      try {
        channel.close();
      } catch (error: unknown) {
        logWarn('collab channel close (post-destroy) failed', error);
      }
      return;
    }
    if (this.collabChannel && this.collabChannel !== channel) {
      try {
        this.collabChannel.close();
      } catch (error: unknown) {
        logWarn('previous collab channel close failed', error);
      }
    }
    this.collabChannel = channel;
    channel.onmessage = (msg: MessageEvent): void => {
      this.onCollabMessage(msg);
    };
    channel.onclose = (): void => {
      // Wipe the overlay — the designer is gone, the cursor and
      // selection are stale. The video element may still play out the
      // remainder of its buffered frames; we don't touch it here.
      if (this.collabChannel === channel) {
        this.collabChannel = null;
      }
      this.detachCollabOverlays();
    };
    channel.onerror = (): void => {
      // Best-effort — the video track is the real product. Any fatal
      // error fires `onclose` shortly after and we'll clean up there.
    };
  }

  /**
   * Parse + dispatch a single inbound collab message. Never throws out
   * of this method — malformed payloads are logged and dropped.
   */
  private onCollabMessage(event: MessageEvent): void {
    if (this.destroyed) return;
    const raw = event.data;
    if (typeof raw !== 'string') {
      logWarn('non-string collab payload dropped', null);
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error: unknown) {
      logWarn('collab JSON parse failed', error);
      return;
    }
    if (!isLivePreviewMessage(parsed)) {
      logWarn('collab payload failed schema validation', null);
      return;
    }
    switch (parsed.kind) {
      case 'cursor':
        this.renderCollabCursor(parsed.x, parsed.y);
        return;
      case 'selection':
        this.renderCollabSelection(parsed.bounds);
        return;
      case 'ping':
        // Liveness probe — no UI effect.
        return;
      default: {
        // Exhaustiveness guard for the discriminated union.
        const _exhaustive: never = parsed;
        void _exhaustive;
        return;
      }
    }
  }

  /**
   * Show or move the cursor dot. Coordinates are NORMALIZED [0, 1]
   * canvas-space; we multiply by the live `<video>` dimensions so the
   * dot tracks the same point across resolutions. Dot auto-hides 2s
   * after the last cursor message.
   */
  private renderCollabCursor(x: number, y: number): void {
    const overlay = this.ensureCollabOverlay();
    if (!overlay) return;
    if (!this.collabCursorSvg || !this.collabCursorCircle) {
      const svgNs = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(svgNs, 'svg');
      svg.setAttribute('width', '100%');
      svg.setAttribute('height', '100%');
      svg.style.position = 'absolute';
      svg.style.top = '0';
      svg.style.left = '0';
      svg.style.right = '0';
      svg.style.bottom = '0';
      svg.style.pointerEvents = 'none';
      const circle = document.createElementNS(svgNs, 'circle');
      circle.setAttribute('r', '6');
      circle.setAttribute('fill', 'rgba(38,95,224,0.85)');
      circle.setAttribute('stroke', 'rgba(255,255,255,0.85)');
      circle.setAttribute('stroke-width', '1.5');
      svg.appendChild(circle);
      overlay.appendChild(svg);
      this.collabCursorSvg = svg;
      this.collabCursorCircle = circle;
    }
    const rect = overlay.getBoundingClientRect();
    const w = rect.width > 0 ? rect.width : overlay.clientWidth;
    const h = rect.height > 0 ? rect.height : overlay.clientHeight;
    const cx = clampUnit(x) * w;
    const cy = clampUnit(y) * h;
    this.collabCursorCircle.setAttribute('cx', String(cx));
    this.collabCursorCircle.setAttribute('cy', String(cy));
    this.collabCursorSvg.style.opacity = '1';

    if (this.collabCursorTimer !== null) {
      clearTimeout(this.collabCursorTimer);
    }
    this.collabCursorTimer = setTimeout(() => {
      this.collabCursorTimer = null;
      if (this.collabCursorSvg) {
        this.collabCursorSvg.style.opacity = '0';
      }
    }, 2000);
  }

  /**
   * Replace the selection rects on the overlay. An empty `bounds`
   * array clears them — that's the wire-format way to "deselect".
   */
  private renderCollabSelection(
    bounds: ReadonlyArray<LivePreviewBounds>,
  ): void {
    const overlay = this.ensureCollabOverlay();
    if (!overlay) return;
    // Drop existing rects.
    for (const rectEl of this.collabSelectionRects) {
      try {
        rectEl.remove();
      } catch (error: unknown) {
        logWarn('selection rect removal failed', error);
      }
    }
    this.collabSelectionRects = [];
    if (bounds.length === 0) return;

    const rect = overlay.getBoundingClientRect();
    const w = rect.width > 0 ? rect.width : overlay.clientWidth;
    const h = rect.height > 0 ? rect.height : overlay.clientHeight;

    for (const b of bounds) {
      const div = document.createElement('div');
      const styles: Partial<CSSStyleDeclaration> = {
        position: 'absolute',
        left: clampUnit(b.x) * w + 'px',
        top: clampUnit(b.y) * h + 'px',
        width: Math.max(0, b.w) * w + 'px',
        height: Math.max(0, b.h) * h + 'px',
        border: '1.5px dashed rgb(38, 95, 224)',
        background: 'rgba(38, 95, 224, 0.08)',
        boxSizing: 'border-box',
        pointerEvents: 'none',
        borderRadius: '2px',
      };
      Object.assign(div.style, styles);
      overlay.appendChild(div);
      this.collabSelectionRects.push(div);
    }
  }

  /**
   * Lazily create the overlay container. Sized to fill the viewport
   * (matching the `<video>` element's fullscreen styling) and pinned
   * with `pointer-events: none` so it never intercepts clicks on the
   * underlying canvas / video.
   */
  private ensureCollabOverlay(): HTMLDivElement | null {
    if (this.destroyed) return null;
    if (this.collabOverlayEl) return this.collabOverlayEl;
    const overlay = document.createElement('div');
    overlay.dataset['testid'] = 'live-preview-collab-overlay';
    const styles: Partial<CSSStyleDeclaration> = {
      position: 'fixed',
      top: '0',
      left: '0',
      right: '0',
      bottom: '0',
      width: '100vw',
      height: '100vh',
      pointerEvents: 'none',
      // Above the `<video>` (zIndex 9999) and the LIVE badge (10000)
      // so the dot/rects sit on top, but still below any future modal
      // dialogs the player itself might raise.
      zIndex: '10001',
      overflow: 'hidden',
    };
    Object.assign(overlay.style, styles);
    this.mountTo.appendChild(overlay);
    this.collabOverlayEl = overlay;
    return overlay;
  }

  /**
   * Wipe every collab-overlay DOM node. Called on channel close, on
   * teardown, and on `destroy()`. Idempotent.
   */
  private detachCollabOverlays(): void {
    if (this.collabCursorTimer !== null) {
      clearTimeout(this.collabCursorTimer);
      this.collabCursorTimer = null;
    }
    this.collabSelectionRects = [];
    this.collabCursorCircle = null;
    this.collabCursorSvg = null;
    if (this.collabOverlayEl) {
      try {
        this.collabOverlayEl.remove();
      } catch (error: unknown) {
        logWarn('collab overlay removal failed', error);
      }
      this.collabOverlayEl = null;
    }
  }

  private teardown(): void {
    // Track C — clear the grace timer first so a late-firing callback can
    // never re-enter teardown after we've already started cleaning up. Also
    // hide the "Reconnecting…" badge — the session is over either way.
    if (this.reconnectGraceTimer !== null) {
      clearTimeout(this.reconnectGraceTimer);
      this.reconnectGraceTimer = null;
    }
    this.hideReconnectBadge();

    if (this.remoteStream) {
      try {
        for (const track of this.remoteStream.getTracks()) {
          track.stop();
        }
      } catch (error: unknown) {
        logWarn('track stop failed during teardown', error);
      }
      this.remoteStream = null;
    }
    // Track B — close the collab data channel BEFORE the peer
    // connection so we don't get a redundant `onclose` from the pc's
    // implicit teardown. The DOM overlay is wiped next.
    if (this.collabChannel) {
      try {
        this.collabChannel.onmessage = null;
        this.collabChannel.onclose = null;
        this.collabChannel.onerror = null;
        this.collabChannel.close();
      } catch (error: unknown) {
        logWarn('collab channel close failed', error);
      }
      this.collabChannel = null;
    }
    this.detachCollabOverlays();
    if (this.pc) {
      const pc = this.pc;
      this.pc = null;
      try {
        pc.onicecandidate = null;
        pc.ontrack = null;
        pc.ondatachannel = null;
        pc.oniceconnectionstatechange = null;
        pc.onconnectionstatechange = null;
        pc.close();
      } catch (error: unknown) {
        logWarn('peer connection close failed', error);
      }
    }
    if (this.videoEl) {
      try {
        this.videoEl.srcObject = null;
        this.videoEl.remove();
      } catch (error: unknown) {
        logWarn('video element removal failed', error);
      }
      this.videoEl = null;
    }
    if (this.overlayEl) {
      try {
        this.overlayEl.remove();
      } catch (error: unknown) {
        logWarn('overlay element removal failed', error);
      }
      this.overlayEl = null;
    }
    this.currentScreenId = null;
    this.setState('ended');
  }

  private setState(next: ReceiverState): void {
    if (this.state === next) return;
    this.state = next;
    for (const cb of this.listeners) {
      try {
        cb(next);
      } catch (error: unknown) {
        logWarn('state listener threw', error);
      }
    }
  }
}

// ---- Pure parsing helpers (no DOM, no socket) ----

/**
 * Clamp a normalized coordinate into [0, 1]. The wire-format contract
 * for the collab channel expects [0, 1] but a buggy designer build
 * could push out-of-range values; the receiver is defensive.
 */
function clampUnit(v: number): number {
  if (!Number.isFinite(v)) return 0;
  if (v < 0) return 0;
  if (v > 1) return 1;
  return v;
}

function parseOffer(raw: unknown): OfferFromServer | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Record<string, unknown>;
  if (typeof candidate['screenId'] !== 'string') return null;
  if (typeof candidate['sdp'] !== 'string' || candidate['sdp'].length === 0) {
    return null;
  }
  if (typeof candidate['sessionId'] !== 'string') return null;
  return {
    screenId: candidate['screenId'],
    sdp: candidate['sdp'],
    sessionId: candidate['sessionId'],
  };
}

function parseIce(raw: unknown): IceFromServer | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Record<string, unknown>;
  if (typeof candidate['screenId'] !== 'string') return null;
  const c = candidate['candidate'];
  if (!c || typeof c !== 'object') return null;
  return {
    screenId: candidate['screenId'],
    candidate: c as RTCIceCandidateInit,
  };
}

function parseEnd(raw: unknown): EndFromServer | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Record<string, unknown>;
  if (typeof candidate['screenId'] !== 'string') return null;
  return { screenId: candidate['screenId'] };
}


function logWarn(message: string, error: unknown): void {
  const detail =
    error instanceof Error
      ? error.message
      : error === null || error === undefined
        ? ''
        : String(error);
  if (detail.length > 0) {
    logger.warn('[sc-player][LivePreviewReceiver] ' + message + ': ' + detail);
  } else {
    logger.warn('[sc-player][LivePreviewReceiver] ' + message);
  }
}
