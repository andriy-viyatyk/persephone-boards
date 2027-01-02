// A rating: an empty circle for none, then five stars. The kit has nothing like it.

import { element } from "./elements.js";
import { t } from "./i18n.js";

const STAR = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.6l1.95 4 4.4.62-3.18 3.1.75 4.38L8 11.64 4.08 13.7l.75-4.38-3.18-3.1 4.4-.62z"/></svg>';
const NONE = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.2"/></svg>';

const ratingOf = (value) => Math.max(0, Math.min(5, Number(value) || 0));

/** `root` is the element; `value` can be read and set. `onRate(value)`: the user has chosen another one. */
export function createRating({ value = 0, compact = false, className = "", onRate = () => {} } = {}) {
    const root = element("div", `rating-stars${compact ? " rating-compact" : ""} ${className}`);
    root.setAttribute("role", "radiogroup");
    root.setAttribute("aria-label", t("metadata.rating"));
    let rating = ratingOf(value);
    const buttons = Array.from({ length: 6 }, (_, stars) => {
        const button = element("button", stars ? "rating-star" : "rating-none");
        button.type = "button";
        button.innerHTML = stars ? STAR : NONE;
        button.title = `${t("metadata.rating")}: ${stars}`;
        button.setAttribute("role", "radio");
        button.setAttribute("aria-label", button.title);
        button.addEventListener("click", (event) => {
            event.stopPropagation();
            if (stars === rating) return;
            rating = stars;
            show();
            onRate(stars);
        });
        return button;
    });
    root.append(...buttons);

    function show() {
        buttons.forEach((button, stars) => {
            button.classList.toggle("on", stars ? stars <= rating : rating === 0);
            button.setAttribute("aria-checked", String(stars === rating));
        });
    }
    show();
    return {
        root,
        get value() {
            return rating;
        },
        set value(next) {
            rating = ratingOf(next);
            show();
        },
    };
}
