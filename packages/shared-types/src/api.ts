/** Direction used by every paginated collection endpoint. */
export enum SortOrder {
  ASC = 'ASC',
  DESC = 'DESC',
}

export interface PaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface PaginatedResult<T> {
  data: T[];
  meta: PaginationMeta;
}

export interface ApiSuccessResponse<T, TMeta = PaginationMeta> {
  success: true;
  data: T;
  meta?: TMeta;
}

export interface ApiErrorPayload {
  code: string;
  message: string;
  details?: unknown;
  [key: string]: unknown;
}

export interface ApiErrorResponse {
  success: false;
  error: ApiErrorPayload;
}

export type ApiResponse<T> = ApiSuccessResponse<T> | ApiErrorResponse;
