// Entry point of lib/xterm-mirror.bundle.cjs (built by scripts/build-xterm-mirror.mjs).
// Identical copy in boards/ssh/scripts and boards/kudu/scripts.
module.exports = {
    Terminal: require("@xterm/headless").Terminal,
    SerializeAddon: require("@xterm/addon-serialize").SerializeAddon,
    Unicode11Addon: require("@xterm/addon-unicode11").Unicode11Addon,
};
