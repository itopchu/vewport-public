import { SetMetadata } from '@nestjs/common';

export const PUBLICATION_REVIEW_POLICY_KEY = 'vewport:publication-review-policy';
export type PublicationReviewPolicy = 'always' | 'screen-patch' | 'screen-bulk' | 'immutable-import';

/** Paired with PublicationReviewGuard after authentication, tenancy, role and scopes. */
export const RequirePublicationReview = (policy: PublicationReviewPolicy) => SetMetadata(PUBLICATION_REVIEW_POLICY_KEY, policy);
