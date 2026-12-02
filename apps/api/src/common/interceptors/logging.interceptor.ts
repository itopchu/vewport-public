import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { Request, Response } from 'express';
import { Observable, tap } from 'rxjs';
import { httpDiagnosticLabel } from '../logging/http-diagnostic.util';

@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const diagnostic = httpDiagnosticLabel(request);
    const start = process.hrtime.bigint();

    return next.handle().pipe(
      tap({
        next: () => this.log(diagnostic, response.statusCode, start),
        error: (err: unknown) => {
          const status =
            err &&
            typeof err === 'object' &&
            'status' in err &&
            typeof (err as { status: unknown }).status === 'number'
              ? (err as { status: number }).status
              : 500;
          this.log(diagnostic, status, start);
        },
      }),
    );
  }

  private log(diagnostic: string, status: number, start: bigint): void {
    const elapsedMs = Number(process.hrtime.bigint() - start) / 1_000_000;
    this.logger.log(`${diagnostic} ${status} ${elapsedMs.toFixed(1)}ms`);
  }
}
