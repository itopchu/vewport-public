import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { WsException } from '@nestjs/websockets';
import type { Socket } from 'socket.io';
import type { Screen } from '../entities/screen.entity';

/**
 * Defense-in-depth guard for `/screens` WS message handlers.
 *
 * Token authentication happens once in the namespace middleware installed
 * by `ScreensGateway.afterInit` — this guard simply asserts the socket still
 * carries a resolved device on `client.data`. If a client somehow bypasses the
 * middleware (e.g. a future refactor), any subscribe handler protected by this
 * guard rejects before the handler runs.
 *
 * A device is EITHER a `screen` (the standalone-screen device) OR a `tile` (a
 * wall-native video-wall panel). Both authenticate
 * through the same player handshake, so both reach the shared `heartbeat`
 * handler; requiring only one of the two keeps the screen path unchanged (a
 * screen socket still carries `client.data.screen` and passes exactly as
 * before) while letting a tile socket through.
 */
@Injectable()
export class ScreenTokenWsGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const client = context.switchToWs().getClient<Socket>();
    const screen = client.data['screen'] as Screen | undefined;
    const tile = client.data['tile'] as unknown;
    if (!screen && !tile) {
      throw new WsException('Unauthorized');
    }
    return true;
  }
}
