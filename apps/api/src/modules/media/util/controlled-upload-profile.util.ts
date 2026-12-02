import { MEDIA_UPLOAD_HTTP_MIME_TYPES } from '@vewport/shared-types';

/** MP4 requires its own rollout opt-in; existing image deployments stay bounded. */
export function controlledUploadMimeTypes(videoEnabled: boolean): string[] {
  return videoEnabled
    ? [...MEDIA_UPLOAD_HTTP_MIME_TYPES, 'video/mp4']
    : [...MEDIA_UPLOAD_HTTP_MIME_TYPES];
}
