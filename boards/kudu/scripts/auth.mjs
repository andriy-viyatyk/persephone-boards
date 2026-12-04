import { spawn } from "node:child_process";
import { allowBearerHost, validTenant } from "./connections.mjs";

const cache = new Map();
const pending = new Map();
const EARLY_REFRESH_MS = 5 * 60_000;
const CLI_TIMEOUT_MS = 30_000;
let stopped = false;

const error = (code, message) => Object.assign(new Error(message), { code });
function tenantArgs(tenant) {
    if (typeof tenant !== "string" || !validTenant(tenant)) throw error("invalid-connection", "The Azure tenant is invalid.");
    return tenant ? ["--tenant", tenant] : [];
}
function cliFailure(code, message) { return error(code, message); }
function runAz(tenant) {
    return new Promise((resolve, reject) => {
        if (stopped) return reject(cliFailure("service-unavailable", "The Kudu service is shutting down."));
        const args = ["account", "get-access-token", "--output", "json", ...tenantArgs(tenant)];
        const env = { ...process.env, AZURE_CORE_NO_COLOR: "1", AZURE_CORE_ONLY_SHOW_ERRORS: "1", AZURE_CORE_DISABLE_CONFIRM_PROMPT: "1", AZURE_CORE_COLLECT_TELEMETRY: "false" };
        const windows = process.platform === "win32";
        const command = windows ? (process.env.ComSpec || "cmd.exe") : "az";
        const commandArgs = windows
            ? ["/d", "/s", "/c", `az account get-access-token --output json${tenant ? ` --tenant ${tenant}` : ""}`]
            : args;
        let child, stdout = "", stderr = "", settled = false, timer;
        const finish = (fn, value) => { if (settled) return; settled = true; clearTimeout(timer); fn(value); };
        try { child = spawn(command, commandArgs, { windowsVerbatimArguments: windows, windowsHide: true, shell: false, env, stdio: ["ignore", "pipe", "pipe"] }); }
        catch (e) { return finish(reject, cliFailure(e?.code === "ENOENT" ? "cli-missing" : "auth-failed", e?.code === "ENOENT" ? "Install Azure CLI to use Azure sign-in." : "Azure sign-in failed.")); }
        timer = setTimeout(() => { child.kill(); finish(reject, cliFailure("timeout", "Azure sign-in timed out.")); }, CLI_TIMEOUT_MS);
        timer.unref?.();
        child.stdout.on("data", (chunk) => { if (stdout.length < 64 * 1024) stdout += chunk.toString("utf8").slice(0, 64 * 1024 - stdout.length); });
        child.stderr.on("data", (chunk) => { if (stderr.length < 16 * 1024) stderr += chunk.toString("utf8").slice(0, 16 * 1024 - stderr.length); });
        child.once("error", (e) => finish(reject, cliFailure(e?.code === "ENOENT" ? "cli-missing" : "auth-failed", e?.code === "ENOENT" ? "Install Azure CLI to use Azure sign-in." : "Azure sign-in failed.")));
        child.once("close", (code) => {
            if (code !== 0) {
                const noCli = code === 9009 || /is not recognized|not found/iu.test(stderr);
                const noLogin = /az login|not logged in|no account|login required/iu.test(stderr);
                return finish(reject, cliFailure(noCli ? "cli-missing" : noLogin ? "cli-login" : "auth-failed",
                    noCli ? "Install Azure CLI to use Azure sign-in." : noLogin ? "Run az login, then test the connection again." : "Azure sign-in failed."));
            }
            try {
                const parsed = JSON.parse(stdout);
                const token = parsed.accessToken;
                const expiryMs = Number.isFinite(Number(parsed.expires_on)) ? Number(parsed.expires_on) * 1000 : Date.parse(parsed.expiresOn || "");
                if (typeof token !== "string" || !token || !Number.isFinite(expiryMs) || expiryMs <= Date.now()) throw new Error();
                finish(resolve, { token, expiresAt: expiryMs });
            } catch { finish(reject, cliFailure("auth-failed", "Azure returned an invalid access token response.")); }
        });
    });
}
export async function getToken(tenant = "", force = false) {
    if (stopped) throw error("service-unavailable", "The Kudu service is shutting down.");
    tenantArgs(tenant);
    if (force) cache.delete(tenant);
    const current = cache.get(tenant);
    if (current && current.expiresAt - Date.now() > EARLY_REFRESH_MS) return current.token;
    if (pending.has(tenant)) return pending.get(tenant);
    const task = runAz(tenant).then((value) => { cache.set(tenant, value); return value.token; }).finally(() => pending.delete(tenant));
    pending.set(tenant, task);
    return task;
}
export function invalidateToken(tenant = "") { cache.delete(tenant); }
export function clearAuth() { stopped = true; cache.clear(); }
export function resetAuthForTests() { stopped = false; cache.clear(); pending.clear(); }
export { allowBearerHost };
