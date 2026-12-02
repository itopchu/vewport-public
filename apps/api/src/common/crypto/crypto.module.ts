import { Module } from '@nestjs/common';
import { SecretCipher } from './secret-cipher.service';

/**
 * Provides the {@link SecretCipher} at-rest encryption seam. Imported by
 * any module that must store or resolve an encrypted secret (currently the
 * MediaModule for external-stream auth connections). ConfigModule is global
 * so the cipher can read `STREAM_SECRET_ENC_KEY` without an explicit import.
 */
@Module({
  providers: [SecretCipher],
  exports: [SecretCipher],
})
export class CryptoModule {}
