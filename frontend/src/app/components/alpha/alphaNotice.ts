// Wording and links shared by the alpha banner and the first-use
// acknowledgement. A change to what users acknowledge needs a new
// ALPHA_NOTICE_KEY (and the backend's NOTICE_KEYS) so everyone sees it once.

import type { NoticeKey } from "@/app/lib/mikeApi";

export const ALPHA_NOTICE_KEY: NoticeKey = "nora-alpha-v1";

export const ALPHA_FEEDBACK_EMAIL = "patrick@norafoundation.io";

export const ALPHA_FEEDBACK_MAILTO = `mailto:${ALPHA_FEEDBACK_EMAIL}?subject=${encodeURIComponent(
    "NORA One alpha feedback",
)}`;

export const ALPHA_BANNER_TEXT =
    "NORA One is in alpha and may contain errors. It is not legal advice and does not replace a lawyer.";

/** Session storage key: a dismissed banner returns in the next session. */
export const ALPHA_BANNER_DISMISS_KEY = "nora.alphaBanner.dismissed";
