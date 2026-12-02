import type { ScreenNowPlaying } from './player-content';

/**
 * Safe external-agent view of the existing scoped Now Playing endpoint.
 * A fresh correlated playhead is a player report, not proof of painted pixels.
 * Without it the composition/index may be the server's first-item fallback.
 */
export type AgentScreenObservation = Omit<ScreenNowPlaying, 'emergencyOverrideUrl'> & {
  screenId: string;
  evidence: 'player-report' | 'server-selection';
};
