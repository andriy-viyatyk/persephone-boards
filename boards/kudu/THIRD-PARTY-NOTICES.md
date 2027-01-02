# Third-party notices

Everything vendored in `lib/` and its license text. License texts are included in `lib/`.

| Package | Version | License | License file | Role |
|---|---:|---|---|---|
| @xterm/headless | 6.0.0 | MIT | `lib/LICENSE-xterm-headless` | Terminal-resume screen mirror (service) |
| @xterm/addon-serialize | 0.14.0 | MIT | `lib/LICENSE-addon-serialize` | Terminal-resume screen mirror (service) |
| @xterm/addon-unicode11 | 0.9.0 | MIT | `lib/LICENSE-addon-unicode11` | Terminal-resume screen mirror (service) |

The three xterm packages are bundled into `lib/xterm-mirror.bundle.cjs`; rebuild with `node scripts/build-xterm-mirror.mjs` from `boards/kudu` (inputs and exact versions are in `package-lock.json` and `lib/VERSION.txt`). `@xterm/headless` and `@xterm/addon-serialize` ship no license file; their license files here are the xterm.js MIT text shipped with `@xterm/addon-unicode11`.

The board page uses persephone-ui-kit, MIT: a copy of its core, dates, advanced and av-grid packages in `lib/ui-kit/`, with `LICENSE.txt` and `VERSION.txt` there.
