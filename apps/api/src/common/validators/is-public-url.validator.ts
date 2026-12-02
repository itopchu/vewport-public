import {
  registerDecorator,
  type ValidationArguments,
  type ValidationOptions,
} from 'class-validator';
import { isPublicUrl } from '../../modules/widgets/util/is-public-url';

/**
 * class-validator constraint that rejects any URL pointing at a private,
 * loopback, link-local, `.local`/`.localhost`, or IPv6 ULA host — i.e. a
 * server-side request forgery (SSRF) target. Reuses the shared
 * {@link isPublicUrl} helper so the webhook-delivery worker and the
 * create/update DTOs enforce one identical allow-rule.
 *
 * Applied to user-supplied destination URLs that the API will later fetch
 * server-side (outbound webhooks), so a tenant cannot register an endpoint
 * that turns the API into a private-network scanner or a cloud-metadata
 * (169.254.169.254) reader.
 *
 * A `null`/`undefined` value passes (combine with `@IsOptional()` /
 * presence checks); only a present, non-public string fails.
 */
export function IsPublicUrl(
  validationOptions?: ValidationOptions,
): PropertyDecorator {
  return function registerIsPublicUrl(
    object: object,
    propertyName: string | symbol,
  ): void {
    registerDecorator({
      name: 'isPublicUrl',
      target: object.constructor,
      propertyName: propertyName.toString(),
      options: validationOptions,
      validator: {
        validate(value: unknown): boolean {
          if (value === null || value === undefined) {
            return true;
          }
          if (typeof value !== 'string') {
            return false;
          }
          return isPublicUrl(value);
        },
        defaultMessage(args: ValidationArguments): string {
          return (
            args.property +
            ' must be a public http(s) URL — private, loopback, link-local, ' +
            'metadata, and .local addresses are not allowed'
          );
        },
      },
    });
  };
}
