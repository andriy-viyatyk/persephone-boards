// The dialog for a new or a saved connection: its fields, the test, and the question whether its server can be trusted.
//
// Nothing is stored before the user saves, neither a password nor the trust.

import { ask, Dialog, icon } from "../lib/ui-kit/core.js";
import { element } from "./elements.js";
import { errorText } from "./errors.js";
import { t } from "./i18n.js";
import { kind } from "./kind.js";
import * as store from "./store.js";

/** Returns { record, records, left } of the store after it was saved, or undefined when the user has closed the dialog. `runsTest` starts the test at once. */
export function editConnection(before, { runsTest = false } = {}) {
    return new Promise((resolve) => {
        let saved;
        const editor = new Editor(before);
        const dialog = new Dialog({
            title: t(before ? "actions.editTitle" : "actions.addTitle"),
            content: editor.root,
            width: 520,
            // The check isn't within the promise: while a button waits for one, the dialog takes the focus from the field that is wrong.
            buttons: [
                { label: t("actions.test"), name: "test", atStart: true, onClick: () => editor.check({ isTest: true, takesFocus: true }) && editor.test() },
                { label: t("actions.save"), name: "save", variant: "primary", onClick: () => editor.check({ takesFocus: true }) && editor.save().then((result) => Boolean((saved = result))) },
                { label: t("actions.cancel"), name: "cancel" },
            ],
            onClose: () => resolve(saved),
        });
        editor.onTest = () => dialog.root.querySelector("[data-name=test]").click(); // so that the button shows it
        editor.load().then(() => {
            dialog.open();
            if (runsTest) editor.onTest();
        });
    });
}

class Editor {
    root = element("div", "cn-form");
    onTest = () => {};
    /** Its name → { spec, root, inputs, value } */
    fields = new Map();
    /** Of the saved connection, for the test and to know whether there is one. */
    savedSecret = "";
    /** What the user trusts: a host key, or a certificate. */
    trusted = null;
    /** Another number with each change, so that the answer to an older test is noticed. */
    revision = 0;
    /** What was entered before the last change. */
    shownValues = {};
    /** After the first try to save or test every change is checked. */
    isChecked = false;

    constructor(before) {
        this.before = before;
        this.trusted = (kind.trust && before?.[kind.trust.field]) || null;
        this.id = before?.id ?? crypto.randomUUID();
        for (const spec of kind.fields()) this.root.append(this.makeField(spec).root);
        this.result = element("div", "cn-result");
        this.result.setAttribute("role", "status");
        this.result.dataset.name = "test-result";
        this.root.append(this.result);
        this.root.addEventListener("input", () => this.onInput());
        this.showFields();
    }

    /** Before the dialog opens. Without the variables it opens too, and saving says what is wrong. */
    async load() {
        if (!this.before) return;
        try {
            this.savedSecret = await store.secretOf(this.before);
        } catch {
            // the field for the password then asks for it
        }
        this.showFields();
    }

    // ---- fields ----

    makeField(spec) {
        const start = this.before?.[spec.name] ?? spec.initial ?? "";
        const field = { spec, error: element("span", "pk-field-error"), inputs: [] };
        field.error.setAttribute("role", "alert");
        if (spec.choices) {
            const choices = spec.choices.map(({ value, label }) => {
                const input = element("input", "pk-radio");
                Object.assign(input, { type: "radio", name: spec.name, value, checked: value === start });
                field.inputs.push(input);
                return element("label", "pk-choice", input, label);
            });
            field.root = element("fieldset", "pk-choices", element("legend", "pk-field-label", spec.label), ...choices);
            field.root.dataset.layout = "row";
            field.read = () => field.inputs.find((input) => input.checked)?.value;
        } else if (spec.isCheckbox) {
            const input = element("input", "pk-checkbox");
            Object.assign(input, { type: "checkbox", name: spec.name, checked: Boolean(start) });
            field.inputs.push(input);
            field.root = element("label", "pk-choice", input, spec.label);
            field.read = () => input.checked;
        } else {
            const input = element("input", "pk-input");
            Object.assign(input, { type: spec.isSecret ? "password" : "text", name: spec.name, value: spec.isSecret ? "" : start, placeholder: spec.placeholder ?? "" });
            input.autocomplete = spec.isSecret ? "new-password" : "off";
            input.spellcheck = false;
            if (spec.isNumber) input.inputMode = "numeric";
            field.inputs.push(input);
            field.root = element("label", "pk-field", element("span", "pk-field-label", spec.label), input);
            if (spec.hint) field.root.append(element("span", "pk-field-hint", spec.hint));
            field.read = () => (spec.isSecret ? input.value : spec.isNumber ? Number(input.value.trim() || NaN) : input.value.trim());
            if (spec.isSecret) field.root = this.withClear(field);
        }
        field.root.classList.add("cn-field");
        if (spec.width) field.root.dataset.width = spec.width;
        field.root.dataset.name = spec.name;
        this.fields.set(spec.name, field);
        return field;
    }

    /** A saved password is never shown. It can be replaced by typing another one, and deleted with a checkbox. */
    withClear(field) {
        field.clear = element("input", "pk-checkbox");
        field.clear.type = "checkbox";
        field.clear.name = `clear-${field.spec.name}`;
        field.clearRow = element("label", "pk-choice", field.clear, field.spec.clearLabel);
        return element("div", "cn-secret", field.root, field.clearRow);
    }

    get values() {
        return Object.fromEntries([...this.fields].map(([name, field]) => [name, field.read()]));
    }

    /** The record as it would be saved now. */
    get record() {
        const record = { id: this.id, ...kind.record(this.values) };
        if (kind.trust) record[kind.trust.field] = this.trustFor(record);
        return record;
    }

    /** The trust belongs to one server. With another address it is gone, and with the old one it is there again. */
    trustFor(record) {
        return this.trusted && kind.trust.isSameServer(this.trustedFor ?? this.before, record) ? this.trusted : null;
    }

    /** The field for the password that the connection needs as it is now, if there is one. */
    get secretField() {
        const values = this.values;
        return [...this.fields.values()].find(({ spec }) => spec.isSecret && (spec.isShown?.(values) ?? true));
    }

    /** The saved password, as long as the connection still uses it. */
    get keptSecret() {
        return this.before && kind.secretName(this.record) === kind.secretName(this.before) ? this.savedSecret : "";
    }

    showFields() {
        const values = (this.shownValues = this.values);
        for (const { spec, root } of this.fields.values()) root.hidden = !(spec.isShown?.(values) ?? true);
        const secret = this.secretField;
        if (secret) {
            secret.clearRow.hidden = !this.keptSecret;
            secret.inputs[0].disabled = secret.clear.checked && !secret.clearRow.hidden;
            secret.inputs[0].placeholder = this.keptSecret ? t("fields.secretUnchanged") : (secret.spec.placeholder ?? "");
        }
        const note = kind.warning?.(values);
        this.warning ??= element("p", "cn-note");
        this.warning.dataset.tone = "warning";
        this.warning.replaceChildren(icon("warning"), element("span", "", note ?? ""));
        this.warning.hidden = !note;
        if (!this.warning.isConnected) this.fields.get(kind.warningAfter)?.root.after(this.warning);
    }

    onInput() {
        this.revision++;
        this.result.replaceChildren();
        kind.onInput?.(this.values, this.shownValues, (name, value) => (this.fields.get(name).inputs[0].value = value));
        this.showFields();
        if (this.isChecked) this.check();
    }

    /** Says at each field what is wrong with it. Returns whether nothing is. */
    check({ isTest = false, takesFocus = false } = {}) {
        this.isChecked = true;
        const values = this.values;
        const secret = this.secretField;
        let first;
        for (const field of this.fields.values()) {
            if (!field.spec.check && !field.spec.isSecret) continue;
            let text = field.root.hidden ? undefined : field.spec.check?.(values);
            if (!text && field === secret && field.spec.isRequired && !this.secret) {
                // One that was saved without a password, or is saved so now, can be saved again, but not tested.
                const isLeftOut = this.before && kind.secretName(this.record) === kind.secretName(this.before);
                if (isTest || !isLeftOut) text = t("fields.empty");
            }
            const [input] = field.inputs;
            field.error.textContent = text ?? "";
            if (text) {
                input.after(field.error);
                input.setAttribute("aria-invalid", "true");
                first ??= input;
            } else {
                field.error.remove();
                input.removeAttribute("aria-invalid");
            }
        }
        if (takesFocus) first?.focus();
        return !first;
    }

    get clears() {
        const field = this.secretField;
        return Boolean(field && !field.clearRow.hidden && field.clear.checked);
    }

    /** The password that the connection has now. */
    get secret() {
        if (!this.secretField || this.clears) return "";
        return this.secretField.read() || this.keptSecret;
    }

    // ---- save ----

    /** What the store returns, or nothing when it has failed. */
    async save() {
        const { record } = this;
        try {
            return { record, ...(await store.save(record, this.clears ? null : this.secretField?.read() || undefined, this.before)) };
        } catch (error) {
            this.showResult("danger", errorText(error));
        }
    }

    // ---- test and trust ----

    /** Returns false, so that the dialog stays. */
    async test() {
        const { record, revision } = this;
        this.showResult("busy", t("states.testing"));
        let result;
        try {
            result = await window.persephone.service.request({ op: "test", connection: kind.draft(record, this.secret) });
        } catch (error) {
            result = { ok: false, code: error?.code };
        }
        if (revision !== this.revision) return false;
        const found = kind.trust?.codes.includes(result?.code) ? kind.trust.found(result) : null;
        if (found) this.askTrust(record, found);
        else if (result?.ok) this.showResult("success", kind.successText(result), result.banner);
        else this.showResult("danger", errorText(result));
        return false;
    }

    /** `tone` is "busy" while the test runs. */
    showResult(tone, text, ...more) {
        const sign = tone === "busy" ? element("span", "pk-spinner") : icon(tone === "success" ? "success" : "error");
        const note = element("div", "cn-note", sign, element("div", "", text, ...more.filter(Boolean).map((part) => (part instanceof Element ? part : element("div", "cn-muted", part)))));
        note.dataset.tone = tone;
        this.result.replaceChildren(note);
        note.scrollIntoView({ block: "nearest" });
    }

    /** The server has shown a key or a certificate that isn't trusted, or not any more. */
    askTrust(record, found) {
        const { trust } = kind;
        const known = record[trust.field];
        const rows = element("dl", "cn-rows");
        const shown = [...trust.rows(found), ...(known ? [[t("trust.before"), trust.fingerprint(known)]] : [])];
        for (const [name, value] of shown) rows.append(element("dt", "", name), element("dd", "", value));

        const label = known ? trust.replaceLabel() : trust.label();
        const button = element("button", "pk-button", label);
        button.type = "button";
        button.dataset.name = "trust";
        if (known) button.dataset.variant = "danger";
        button.addEventListener("click", async () => {
            const { revision } = this;
            // Another key than before may be somebody who listens, and the test that follows sends the password.
            if (known && !(await ask({ ...trust.question(record, found), action: label, danger: true }))) return;
            if (revision !== this.revision) return;
            this.trusted = found;
            this.trustedFor = record;
            this.onTest();
        });
        this.showResult(known ? "danger" : "warning", trust.text(Boolean(known)), element("div", "", t("trust.compare")), rows, button);
    }
}
