import type { Repository } from 'typeorm';
import { SecretCipher } from '../../../common/crypto/secret-cipher.service';
import type { MediaContent } from '../entities/media-content.entity';
import type { MediaFolder } from '../entities/media-folder.entity';
import type { StreamConnection } from '../entities/stream-connection.entity';

/** The exact ConfigService type SecretCipher's constructor expects. */
type CipherConfig = ConstructorParameters<typeof SecretCipher>[0];

/**
 * Shared fakes for the new MediaService constructor params (the
 * `stream_connections` repo + the SecretCipher) so the existing hand-rolled
 * media specs don't each re-declare them. The stream-connection repo is a
 * no-op (`findOne` → null, `find` → []) for specs that don't exercise the
 * stream path; the SecretCipher is real but key-less by default (its
 * encrypt/decrypt throw, mirroring an unconfigured dev environment) — pass a
 * 32-char key to get a working cipher.
 */
export function fakeStreamConnectionRepo(): Repository<StreamConnection> {
  return {
    async findOne(): Promise<StreamConnection | null> {
      return null;
    },
    async find(): Promise<StreamConnection[]> {
      return [];
    },
    create(input: Partial<StreamConnection>): StreamConnection {
      return input as StreamConnection;
    },
    async save(entity: StreamConnection): Promise<StreamConnection> {
      return entity;
    },
    async delete(): Promise<{ affected: number }> {
      return { affected: 0 };
    },
  } as unknown as Repository<StreamConnection>;
}

/**
 * A no-op `media_contents` repo for specs that don't exercise the blob path
 * (embed / stream / ownership reads): `findOne` → null so a find-or-create
 * mints a fresh blob, `create`/`save` echo the input. Specs that DO exercise
 * the blob find-or-create (upload / office / import) pass a capturing mock.
 */
export function fakeMediaContentRepo(): Repository<MediaContent> {
  return {
    async findOne(): Promise<MediaContent | null> {
      return null;
    },
    create(input: Partial<MediaContent>): MediaContent {
      return input as MediaContent;
    },
    async save(entity: MediaContent): Promise<MediaContent> {
      return entity;
    },
    async update(): Promise<{ affected: number }> {
      return { affected: 1 };
    },
    async delete(): Promise<{ affected: number }> {
      return { affected: 0 };
    },
  } as unknown as Repository<MediaContent>;
}

/**
 * A `media_folders` repo for specs that don't exercise the folders/move path:
 * `findOne` → null (so a move() to a non-null folder 404s unless overridden).
 * Specs that DO exercise move() pass a capturing mock that returns an org-owned
 * folder. Echoes create/save for completeness.
 */
export function fakeMediaFolderRepo(): Repository<MediaFolder> {
  return {
    async findOne(): Promise<MediaFolder | null> {
      return null;
    },
    async find(): Promise<MediaFolder[]> {
      return [];
    },
    create(input: Partial<MediaFolder>): MediaFolder {
      return input as MediaFolder;
    },
    async save(entity: MediaFolder): Promise<MediaFolder> {
      return entity;
    },
    async delete(): Promise<{ affected: number }> {
      return { affected: 0 };
    },
  } as unknown as Repository<MediaFolder>;
}

/** A SecretCipher with the given key (≥32 chars). Omit for a key-less cipher. */
export function fakeSecretCipher(key?: string): SecretCipher {
  return new SecretCipher({
    get: () => key,
  } as unknown as CipherConfig);
}
