// What happens in the host: the events that an agent can wait for, newest first.

import { byId } from "./elements.js";
import { locale, t } from "./i18n.js";
import { errorText, eventsSince, recentEvents, waitForEvent } from "./model.js";
import { TwoLineList } from "./rows.js";

const MAX_EVENTS = 200; // as many as the host keeps

const note = byId("eventsNote");
const timeFormat = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
let events = [];
/** Another number with each start: an older wait ends when its answer comes. */
let feed = 0;
let onSelect = () => {};

const list = new TwoLineList({ label: t("tab.events"), empty: t("events.empty"), onChange: (value, item) => onSelect(item.event) });
list.root.dataset.name = "events";
byId("events").append(list.mount());

export const onSelectEvent = (listener) => (onSelect = listener);
export const clearEvent = () => list.value !== null && list.update({ value: null });
export const formatTime = (time) => (time && !Number.isNaN(Date.parse(time)) ? timeFormat.format(new Date(time)) : "");

const lastSeq = () => events[0]?.seq ?? 0;

/** Returns whether there was a new one. */
function add(more) {
    const known = new Set(events.map((event) => event.seq));
    const fresh = (Array.isArray(more) ? more : []).filter((event) => event && !known.has(event.seq));
    if (fresh.length === 0) return false;
    events = [...fresh, ...events].sort((a, b) => b.seq - a.seq).slice(0, MAX_EVENTS);
    list.update({
        items: events.map((event) => ({
            value: event.seq,
            label: event.kind,
            name: `event-${event.seq}`,
            line: event.text ?? "",
            trailing: formatTime(event.time),
            tooltip: event.text,
            event,
        })),
    });
    return true;
}

/** Reads what has happened, and then waits for more as long as the board is open. */
export async function startEvents() {
    const mine = ++feed;
    note.hidden = true;
    try {
        list.update({ loading: events.length === 0 });
        const recent = await recentEvents();
        if (mine !== feed) return;
        list.update({ loading: false });
        add(recent);
        while (mine === feed) {
            const answer = await waitForEvent();
            if (mine !== feed || answer?.pending) continue;
            // The wait says only that there is something, and may say it again for the same event.
            if (!add(await eventsSince(lastSeq()))) await new Promise((done) => setTimeout(done, 250));
        }
    } catch (error) {
        if (mine !== feed) return;
        list.update({ loading: false });
        note.firstElementChild.textContent = t("error.liveFeed", { error: errorText(error) });
        note.hidden = false;
    }
}

note.querySelector("button").addEventListener("click", startEvents);
