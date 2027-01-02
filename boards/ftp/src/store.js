// Records and passwords in Persephone's variables of this board. A record never has a password in it: that is in a variable of its own,
// whose name the kind knows. The service in scripts/ reads the same variables, each time it needs them.

import { kind } from "./kind.js";

const { var: variables } = window.persephone;

/** All connections. Throws an error with a `code`: "malformed", when what is stored isn't a list of connections, or one of Persephone. */
export const load = () => kind.load();

/** Reads again and writes at once: the same board may be open in another window, and what was added there has to stay. */
async function change(edit) {
    const records = edit(await load());
    await kind.persist(records);
    return records;
}

/** The saved password of a connection, or "" when there is none. */
export async function secretOf(record) {
    const name = kind.secretName(record);
    return (name && (await variables.get(name))) || "";
}

/**
 * Stores a new or changed record. `secret`: a new password, `null` to delete the saved one, `undefined` to leave it as it is.
 * Returns the connections, and the names of passwords that aren't needed any more but couldn't be deleted.
 */
export async function save(record, secret, before) {
    const name = kind.secretName(record);
    const nameBefore = before && kind.secretName(before);
    // First the password: a connection without one would fail, a password without a connection is found by nobody.
    if (name && secret) await variables.set(name, secret);
    const records = await change((all) => (all.some(({ id }) => id === record.id) ? all.map((other) => (other.id === record.id ? record : other)) : [...all, record]));
    const isOld = nameBefore && (nameBefore !== name || secret === null);
    return { records, left: isOld ? await forget([nameBefore]) : [] };
}

export const setWritable = (id, writable) => change((all) => all.map((record) => (record.id === id ? { ...record, writable } : record)));

/** Deletes connections with all their passwords. One whose password can't be deleted stays, so that it can be tried again. */
export async function remove(ids) {
    const gone = new Set();
    for (const id of ids) if ((await forget(kind.secretNames(id))).length === 0) gone.add(id);
    const records = await change((all) => all.filter(({ id }) => !gone.has(id)));
    return { records, left: ids.filter((id) => !gone.has(id)) };
}

/** Deletes passwords, and returns the names of those where it didn't work. */
export async function forget(names) {
    const left = [];
    for (const name of names) {
        try {
            await variables.delete(name);
        } catch {
            left.push(name);
        }
    }
    return left;
}
