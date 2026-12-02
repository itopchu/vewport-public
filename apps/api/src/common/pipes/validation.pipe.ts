import { BadRequestException, ValidationError, ValidationPipe, ValidationPipeOptions } from '@nestjs/common';

function flattenErrors(errors: ValidationError[], path: string[] = []): string[] {
  const messages: string[] = [];
  for (const err of errors) {
    const here = [...path, err.property];
    if (err.constraints) {
      for (const msg of Object.values(err.constraints)) {
        messages.push(`${here.join('.')}: ${msg}`);
      }
    }
    if (err.children && err.children.length > 0) {
      messages.push(...flattenErrors(err.children, here));
    }
  }
  return messages;
}

export const validationPipeOptions: ValidationPipeOptions = {
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
  transformOptions: { enableImplicitConversion: true },
  stopAtFirstError: false,
  exceptionFactory: (errors) => {
    const details = flattenErrors(errors);
    return new BadRequestException({
      code: 'VALIDATION_ERROR',
      message: details[0] ?? 'Request validation failed',
      details,
    });
  },
};

export function createValidationPipe(): ValidationPipe {
  return new ValidationPipe(validationPipeOptions);
}
