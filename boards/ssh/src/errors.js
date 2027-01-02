// What the codes of an error mean for the user. Those that only one board has are in its kind.

import { t } from "./i18n.js";
import { kind } from "./kind.js";

/** What went wrong, in the words of the user. `error` has a `code`, of the service or of Persephone. */
export const errorText = (error) => t(ERRORS[error?.code] ?? kind.errors[error?.code] ?? "errors.service");

const ERRORS = {
    malformed: "errors.malformed",
    "board-vars-declined": "errors.varsDeclined",
    "board-vars-unavailable": "errors.varsUnavailable",
    "window-unavailable": "errors.varsUnavailable",
    "service-unavailable": "errors.serviceUnavailable",
    "host-unreachable": "errors.hostUnreachable",
    "auth-failed": "errors.authFailed",
    "invalid-connection": "errors.invalidConnection",
    timeout: "errors.timeout",
};
