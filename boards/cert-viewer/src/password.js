// Asks for the password of a PKCS#12 file until it opens.

import { Dialog } from "../lib/ui-kit/core.js";
import { element } from "./elements.js";
import { t } from "./i18n.js";

/** `open(password)` returns what was read, or throws an error with `needsPassword`. Returns undefined when the user cancels. */
export function askPassword(open) {
    return new Promise((resolve, reject) => {
        let result;
        let failure;
        const field = element("label", "pk-field");
        const input = element("input", "pk-input");
        const error = element("span", "pk-field-error");
        input.type = "password";
        input.autocomplete = "off";
        input.dataset.name = "password";
        error.setAttribute("role", "alert");
        field.append(element("span", "pk-field-label", t("password.label")), input, error);
        const content = element("div", "cv-password");
        content.append(element("span", "", t("password.help")), field);

        // A page that was opened in the background can't take the keyboard: then the field gets it together with the page.
        const takeFocus = () => input.focus();
        window.addEventListener("focus", takeFocus);

        const submit = async () => {
            const password = input.value;
            input.value = ""; // it isn't kept longer than needed
            error.textContent = "";
            input.removeAttribute("aria-invalid");
            try {
                result = await open(password);
            } catch (cause) {
                if (!cause.needsPassword) {
                    failure = cause;
                    return true;
                }
                error.textContent = t("password.rejected");
                input.setAttribute("aria-invalid", "true");
                input.focus();
                return false;
            }
        };
        new Dialog({
            title: t("password.title"),
            icon: "lock",
            content,
            width: 420,
            buttons: [{ label: t("password.open"), variant: "primary", onClick: submit, name: "open" }, { label: t("password.cancel"), name: "cancel" }],
            onClose: () => {
                window.removeEventListener("focus", takeFocus);
                if (failure) reject(failure);
                else resolve(result);
            },
        }).open();
    });
}
