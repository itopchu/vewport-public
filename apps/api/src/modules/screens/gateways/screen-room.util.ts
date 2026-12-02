/**
 * Canonical room/key names for the `/screens` Socket.IO namespace.
 *
 * A screen joins its own dedicated room so commands and config updates fan
 * to just that device. The org-scoped room is used by the web dashboard
 * (Session 2.4) to subscribe to status changes for every screen it owns.
 */

export function screenRoom(screenId: string): string {
  return 'screen:' + screenId;
}

/**
 * Room joined by every designer socket of a given user on the `/screens`
 * namespace. Targeting this room (instead of an in-process socket handle)
 * lets the socket.io Redis adapter deliver `preview:*-from-server` events to
 * the designer's browser tabs even when the originating message was handled
 * by a DIFFERENT api replica. A user may have multiple tabs open — they all
 * join the same room, so the fan-out reaches every tab in one emit.
 */
export function designerRoom(userId: string): string {
  return 'designer:' + userId;
}

export function orgStatusRoom(orgId: string): string {
  return 'org:' + orgId + ':status';
}

/**
 * Room joined by every screen owned by a video wall (Phase 8 clock sync).
 * The `videowall:tick` event fans out to this room so all panels of one
 * wall receive the same authoritative playback position in a single emit.
 */
export function videoWallRoom(videoWallId: string): string {
  return 'videowall:' + videoWallId;
}

export function orgPresenceKey(orgId: string): string {
  return 'org:' + orgId + ':online';
}
