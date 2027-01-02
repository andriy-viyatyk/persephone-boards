// What is selected, as an agent gets it: its value and its hint. For a method or a property that can be changed also the controls for it.

import { ask, hasWords, notify, searchWords, SegmentedControl, Splitter, Textarea, texts } from "../lib/ui-kit/core.js";
import { byId, element, showValue, signOf, startCopyButton, tag, valueText } from "./elements.js";
import { formatTime } from "./events.js";
import { hintOf } from "./hint.js";
import { locale, t } from "./i18n.js";
import { assign, canRead, describe, errorText, hostName, invoke, placeOfMember, read, readsAtOnce, ROOT, sortedMembers } from "./model.js";

const details = {
    path: byId("path"), copyPath: byId("copyPath"), tags: byId("tags"), summary: byId("summary"), note: byId("note"), caution: byId("caution"),
    operation: byId("operation"), signature: byId("signature"), input: byId("input"), inputError: byId("inputError"), run: byId("run"),
    value: byId("value"), valueTitle: byId("valueTitle"), valueText: byId("valueText"), valueBusy: byId("valueBusy"), read: byId("read"),
    hint: byId("hint"), hintTitle: byId("hintTitle"), hintText: byId("hintText"),
    members: byId("members"), memberList: byId("memberList"), memberQuery: byId("memberQuery"),
};
const numbers = new Intl.NumberFormat(locale);

/** What is shown: { place, descriptor } or { event }. Compare with it after waiting: the user may have selected something else. */
let shown = {};
let openPlace = () => {};
let onPlain = () => {};
/** The field for arguments or for a new value; a new one for each place. */
let input = null;

/** The user has chosen a member from the list. */
export const onOpenPlace = (listener) => (openPlace = listener);
/** What looked like a node has only a value, so the tree has to be drawn again. */
export const onPlainValue = (listener) => (onPlain = listener);

const views = new SegmentedControl({ label: t("tabs.aria"), size: "small", value: "agent", onChange: showView });
byId("detailViews").append(views.mount());
details.value.after(new Splitter({ label: texts.resize, size: "38%", min: 90, minOther: 120 }).mount());

// ---- a place in the model ----

export const currentView = () => views.value;

export async function showPlace(place, view = "agent") {
    const mine = (shown = { place });
    const { path, kind, member } = place;
    const isNode = kind === "node";
    setTitle(path || t("path.root", { host: hostName() }), path !== ROOT);
    details.tags.replaceChildren(...[
        kind !== "unknown" && tag(isNode ? t("member.node") : kind === "help" ? "$help" : t(`member.${kind}`)),
        member?.writable && tag(t("member.writable")),
        place.restricted && tag(t("member.restricted"), "warning"),
    ].filter(Boolean));
    setSummary([place.summary, place.restricted].filter(Boolean).join("\n") || (kind === "help" ? t("help.summary") : kind === "unknown" ? t("unknown.summary") : ""));
    details.caution.textContent = member?.caution ? t("member.caution", { caution: member.caution }) : "";
    details.caution.hidden = !member?.caution;
    details.note.hidden = true;
    showOperation(place);
    showHint(member?.help ? t("help.title") : "", member?.help ?? "");
    views.update({ value: isNode ? view : "agent" });
    views.root.hidden = !isNode;
    showView();

    details.valueTitle.textContent = t("value.title");
    details.read.hidden = !canRead(place);
    details.value.hidden = path === ROOT;
    if (kind === "method") {
        setValueNote(t("value.notInvoked"));
        setIsWaiting(true);
    } else if (path !== ROOT && readsAtOnce(place)) readValue();
    else if (path !== ROOT) setValueNote(t("value.notRead"));

    if (isNode) await showDescriptor(mine);
}

async function showDescriptor(mine) {
    const { place } = mine;
    let descriptor;
    try {
        descriptor = await describe(place.path);
    } catch (error) {
        if (mine !== shown) return;
        showHint(t("hint.title"), errorText(error), "danger");
        showMembers([]);
        return;
    }
    if (mine !== shown) return;
    mine.descriptor = descriptor;
    if (!descriptor) {
        // Only a value: then there is no hint for an agent either, and it isn't a branch.
        details.tags.replaceChildren(tag(t("member.property")));
        views.root.hidden = true;
        views.update({ value: "agent" });
        showView();
        onPlain();
        return;
    }
    details.tags.replaceChildren(tag(descriptor.kind), ...(descriptor.restricted ? [tag(t("member.restricted"), "warning")] : []));
    setSummary([descriptor.summary, descriptor.restricted].filter(Boolean).join("\n"));
    const isPageWithoutModel = ["BoardEditor", "BrowserEditor"].includes(descriptor.kind) && !(descriptor.members ?? []).some(({ name }) => name === "app");
    details.note.textContent = isPageWithoutModel ? t("note.noModel") : "";
    details.note.hidden = !isPageWithoutModel;
    showHint(t("hint.title"), hintOf(descriptor));
    showMembers(sortedMembers(descriptor));
}

// ---- an event ----

export function showEvent(event) {
    shown = { event };
    setTitle(event.kind, false);
    details.tags.replaceChildren(tag(`#${event.seq}`), tag(formatTime(event.time)));
    setSummary(event.text ?? "");
    for (const part of [details.note, details.caution, details.operation, details.read]) part.hidden = true;
    showHint("", "");
    views.root.hidden = true;
    views.update({ value: "agent" });
    showView();
    details.value.hidden = false;
    details.valueTitle.textContent = "JSON";
    setValue(event);
}

// ---- the parts ----

function setTitle(text, isPath) {
    details.path.textContent = details.path.title = text;
    details.copyPath.hidden = !isPath;
}

function setSummary(text) {
    details.summary.textContent = text;
}

/** Agent: value and hint. Members: all members of the node. */
function showView() {
    const isMembers = views.value === "members";
    details.value.closest(".av-details").dataset.view = views.value;
    details.members.hidden = !isMembers;
}

/** A method that wasn't invoked yet: its help has all the room, if it has one. */
function setIsWaiting(isWaiting) {
    details.value.parentElement.toggleAttribute("data-waiting", isWaiting);
}

function showHint(title, text, tone = "") {
    details.hint.hidden = !text;
    details.hintTitle.textContent = title;
    details.hintText.textContent = text;
    details.hintText.dataset.tone = tone;
    details.hintText.scrollTop = 0;
}

function setValue(value) {
    shown.value = { value };
    setIsWaiting(false);
    details.valueText.dataset.tone = "";
    details.valueText.scrollTop = 0;
    details.valueBusy.hidden = true;
    byId("copyValue").hidden = false;
    showValue(details.valueText, value);
    // An empty text would look as if nothing had come.
    if (value === "") setValueNote('""');
}

/** In place of a value: why there is none. */
function setValueNote(text, tone = "muted") {
    shown.value = undefined;
    setIsWaiting(false);
    details.valueText.dataset.tone = tone;
    details.valueText.textContent = text;
    details.valueBusy.hidden = true;
    byId("copyValue").hidden = true;
}

/** Waits for a value and shows it, unless something else is selected by then. Returns whether it has come. */
async function showAnswer(promise) {
    const mine = shown;
    const answer = (mine.answer = {});
    setValueNote("");
    details.valueBusy.hidden = false;
    try {
        const value = await promise;
        if (mine === shown && answer === mine.answer) setValue(value);
        return true;
    } catch (error) {
        if (mine === shown && answer === mine.answer) setValueNote(errorText(error), "danger");
        else if (mine !== shown) notify(`${mine.place.path}: ${errorText(error)}`, { tone: "danger" });
        return false;
    }
}

function readValue() {
    details.valueTitle.textContent = t("value.title");
    return showAnswer(read(shown.place.path));
}

details.read.addEventListener("click", async () => {
    const { place } = shown;
    const caution = readsAtOnce(place) ? "" : place.member?.caution;
    if (caution && !(await ask({ title: t("confirm.read", { path: place.path }), text: caution, action: t("read"), danger: true }))) return;
    if (shown.place === place) readValue();
});

// ---- invoke and assign ----

function showOperation({ kind, member, path }) {
    input?.root.remove();
    input?.dispose();
    input = null;
    const isMethod = kind === "method";
    details.operation.hidden = !isMethod && !member?.writable;
    if (details.operation.hidden) return;
    details.signature.textContent = isMethod ? (member.signature ?? `${member.name}()`) : "";
    details.signature.hidden = !isMethod;
    input = new Textarea({
        label: t(isMethod ? "args.label" : "value.label", { name: member.name }),
        placeholder: t(isMethod ? "args.placeholder" : "value.placeholder"),
        maxRows: 10,
        onChange: () => setInputError(""),
    });
    input.root.dataset.name = "input";
    details.input.append(input.mount());
    input.root.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
        event.preventDefault();
        run();
    });
    setInputError("");
    details.run.textContent = t(isMethod ? "invoke" : "assign");
    details.run.title = path;
}

function setInputError(text) {
    details.inputError.textContent = text;
    details.inputError.hidden = !text;
    input?.update({ invalid: Boolean(text) });
}

/** The arguments of a method: a JSON array, and none when the field is empty. Or the new value of a property. */
function parseInput(isMethod) {
    const text = input.value.trim();
    if (isMethod && !text) return [];
    let value;
    try {
        value = JSON.parse(text);
    } catch {
        throw new Error(t("input.noJson"));
    }
    if (isMethod && !Array.isArray(value)) throw new Error(t("input.noArray"));
    return value;
}

async function run() {
    const { place } = shown;
    const isMethod = place.kind === "method";
    let value;
    try {
        value = parseInput(isMethod);
    } catch (error) {
        setInputError(error.message);
        input.focus();
        return;
    }
    const { caution } = place.member;
    const title = t(isMethod ? "confirm.invoke" : "confirm.assign", { path: place.path });
    if (caution && !(await ask({ title, text: caution, action: t(isMethod ? "invoke" : "assign"), danger: true }))) return;
    if (shown.place !== place) return;
    details.valueTitle.textContent = t(isMethod ? "value.title" : "assigned.title");
    await showAnswer(isMethod ? invoke(place.path, value) : assign(place.path, value));
}
details.run.addEventListener("click", run);

// ---- members ----

function showMembers(members) {
    views.update({
        items: [
            { value: "agent", label: t("tab.agent"), name: "agent" },
            { value: "members", label: `${t("tab.members")} ${numbers.format(members.length)}`, name: "members" },
        ],
    });
    details.memberQuery.value = "";
    const rows = members.map((member) => memberRow(placeOfMember(member, shown.place.path)));
    details.memberList.replaceChildren(...rows, ...(rows.length ? [] : [element("div", "av-empty", t("members.empty"))]));
    details.memberList.scrollTop = 0;
}

function memberRow(place) {
    const { member, kind, path } = place;
    const row = element("button", "av-member");
    row.type = "button";
    row.dataset.name = path;
    const name = element("span", "av-member-name");
    name.append(signOf(kind), element("span", "", member.name));
    if (member.writable) name.append(tag(t("member.writable")));
    const text = element("span", "av-member-text");
    if (member.signature) text.append(element("code", "", member.signature));
    text.append(element("span", "", member.summary));
    if (member.caution) text.append(element("span", "av-member-caution", t("member.caution", { caution: member.caution })));
    row.append(name, text);
    row.addEventListener("click", () => openPlace(place));
    return row;
}

details.memberQuery.addEventListener("input", () => {
    const words = searchWords(details.memberQuery.value);
    for (const row of details.memberList.querySelectorAll(".av-member")) row.hidden = !hasWords(row.textContent, words);
});

startCopyButton(details.copyPath, () => shown.place.path);
startCopyButton(byId("copyValue"), () => valueText(shown.value?.value));
startCopyButton(byId("copyHint"), () => details.hintText.textContent);
