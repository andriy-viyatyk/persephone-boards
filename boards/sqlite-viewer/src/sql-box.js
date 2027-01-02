// The text of the query. It is a textarea of the kit, with colours that are painted over its text and never in it.

import { Textarea } from "../lib/ui-kit/core.js";

const MAX_COLOURED = 100_000; // characters; a longer text stays as it is

const KEYWORDS =
    "ABORT ACTION ADD AFTER ALL ALTER ALWAYS ANALYZE AND AS ASC ATTACH AUTOINCREMENT BEFORE BEGIN BETWEEN BY CASCADE CASE CAST CHECK COLLATE COLUMN COMMIT CONFLICT CONSTRAINT " +
    "CREATE CROSS CURRENT CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP DATABASE DEFAULT DEFERRABLE DEFERRED DELETE DESC DETACH DISTINCT DO DROP EACH ELSE END ESCAPE EXCEPT " +
    "EXCLUDE EXCLUSIVE EXISTS EXPLAIN FAIL FILTER FIRST FOLLOWING FOR FOREIGN FROM FULL GENERATED GLOB GROUP GROUPS HAVING IF IGNORE IMMEDIATE IN INDEX INDEXED INITIALLY INNER " +
    "INSERT INSTEAD INTERSECT INTO IS ISNULL JOIN KEY LAST LEFT LIKE LIMIT MATCH MATERIALIZED NATURAL NO NOT NOTHING NOTNULL NULL NULLS OF OFFSET ON OR ORDER OTHERS OUTER OVER " +
    "PARTITION PLAN PRAGMA PRECEDING PRIMARY QUERY RAISE RANGE RECURSIVE REFERENCES REGEXP REINDEX RELEASE RENAME REPLACE RESTRICT RETURNING RIGHT ROLLBACK ROW ROWS SAVEPOINT " +
    "SELECT SET TABLE TEMP TEMPORARY THEN TIES TO TRANSACTION TRIGGER UNBOUNDED UNION UNIQUE UPDATE USING VACUUM VALUES VIEW VIRTUAL WHEN WHERE WINDOW WITH WITHOUT";

// What is quoted, or a comment, comes first: a keyword in it is none. A quote that isn't closed goes on to the end.
const TOKENS = new RegExp(
    [String.raw`(?<comment>--[^\n]*|/\*[^]*?(?:\*/|$))`, String.raw`(?<text>'(?:[^']|'')*(?:'|$))`, String.raw`"(?:[^"]|"")*(?:"|$)|\[[^\]]*\]|` + "`[^`]*`", String.raw`(?<![\w$.])(?<keyword>${KEYWORDS.replaceAll(" ", "|")})(?![\w$])`].join("|"),
    "gi",
);

export class SqlBox extends Textarea {
    onMount() {
        this.listen(this.root, "input", () => this.keepLines()); // before that of the kit, which reads the text
        super.onMount();
        this.root.id = "sql-text";
        this.listen(this.root, "input", () => this.paint());
        this.paint();
    }

    onUpdate(changes) {
        super.onUpdate(changes);
        if ("value" in changes) this.paint();
    }

    /** Lines that come by script and not from the keyboard, as when an agent types, are put into elements, which the kit reads as one line. */
    keepLines() {
        if (!this.root.querySelector("div")) return;
        this.root.textContent = this.root.innerText;
        getSelection().selectAllChildren(this.root);
        getSelection().collapseToEnd();
    }

    paint() {
        const pieces = []; // the browser may have divided the text into several nodes
        const nodes = document.createTreeWalker(this.root, NodeFilter.SHOW_TEXT);
        let text = "";
        while (nodes.nextNode()) {
            pieces.push({ node: nodes.currentNode, start: text.length });
            text += nodes.currentNode.data;
        }
        const placeOf = (at) => {
            const piece = pieces.findLast(({ start }) => start <= at);
            return [piece.node, at - piece.start];
        };
        const colours = { comment: new Highlight(), text: new Highlight(), keyword: new Highlight() };
        for (const { 0: found, index, groups } of text.length > MAX_COLOURED ? [] : text.matchAll(TOKENS)) {
            const kind = Object.keys(colours).find((name) => groups[name]);
            if (!kind) continue;
            const range = new Range();
            range.setStart(...placeOf(index));
            range.setEnd(...placeOf(index + found.length));
            colours[kind].add(range);
        }
        for (const [name, highlight] of Object.entries(colours)) CSS.highlights.set(`sql-${name}`, highlight);
    }
}
