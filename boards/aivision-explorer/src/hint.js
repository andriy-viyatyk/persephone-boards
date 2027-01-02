// The hint that an agent gets with a value.
//
// The bridge of a board returns values without hints, so this makes it from the descriptor, line by line as `buildHint` of the library
// ai-vision does (dist/core/hint.js). When that changes, change this too. Two things differ: a session gets the members of a
// kind only once, and here they are always there; and a node may list fewer or more children than usual, which a descriptor doesn't tell.

const USUAL_CHILDREN = 20;

const oneLine = (text) => String(text).replace(/\s*[\r\n\v\f\u0085\u2028\u2029]+\s*/g, " ").trim();

export function hintOf(descriptor) {
    const { path, kind, summary, origin, restricted, overview, children = [], members = [] } = descriptor;
    return [
        `${oneLine(kind)} — ${oneLine(summary)}${origin ? ` [written by the ${oneLine(origin)}]` : ""}`,
        ...(restricted ? [`restricted: ${restricted}`] : []),
        ...(children.length ? ["children (live):", ...childLines(descriptor)] : []),
        ...(!path && overview ? [overview] : []),
        ...(members.length ? ["members:", ...memberLines(descriptor)] : []),
        `Details: call with path "${path ? `${path}.$help` : "$help"}".`,
    ].join("\n");
}

function childLines({ path, children, childrenTotal = children.length }) {
    const lines = children
        .slice(0, USUAL_CHILDREN)
        .map((child) => `  ${child.path} — ${oneLine(child.kind)}: ${oneLine(child.summary)}${child.restricted ? ` [restricted: ${oneLine(child.restricted)}]` : ""}`);
    const rest = childrenTotal - lines.length;
    if (rest > 0) lines.push(`  … +${rest} more — full list: call "${path ? `${path}.$describe` : "$describe"}" (its "children" field), with a larger maxLength if that is cut.`);
    return lines;
}

function memberLine({ name, kind, signature, summary, writable, caution }) {
    const flags = [writable && "writable", caution && `CAUTION: ${oneLine(caution)}`].filter(Boolean);
    return `  ${kind === "method" ? oneLine(signature ?? `${name}()`) : name} — ${oneLine(summary)}${flags.length ? ` [${flags.join("; ")}]` : ""}`;
}

/** In the order of the host, which puts the important ones first. Those of a group stand together, where its first one is. */
function memberLines({ members, groups = [] }) {
    const lines = [];
    const done = new Set();
    for (const member of members) {
        const { group } = member;
        if (!group) lines.push(memberLine(member));
        if (!group || done.has(group)) continue;
        done.add(group);
        const title = oneLine(groups.find(({ key }) => key === group)?.title ?? "").replace(/:+$/, "").trim();
        lines.push(`  ${title || group}:`, ...members.filter((one) => one.group === group).map((one) => "  " + memberLine(one)));
    }
    return lines;
}
