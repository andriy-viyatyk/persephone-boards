// The signature in the file, as far as it can be told without checking it.

import { note, section, sheet } from "./elements.js";
import { formatBytes, hex } from "./format.js";
import { t } from "./i18n.js";

export function showSignature({ signature }) {
    if (!signature.present) return { content: sheet(...section(t("section.signature"), [["", t("signature.none")], ["", note(t("signature.catalog"))]])) };
    return {
        content: sheet(
            ...section(t("section.signature"), [
                ["", t("signature.present")],
                [t("field.type"), signature.certTypeName],
                [t("field.size"), formatBytes(signature.size)],
                [t("field.offset"), hex(signature.offset, 8)],
            ]),
            ...(signature.certNames.length ? section(t("section.certificateNames"), [...signature.certNames.map((name) => ["", name]), ["", note(t("note.certificateNames"))]]) : []),
        ),
    };
}
