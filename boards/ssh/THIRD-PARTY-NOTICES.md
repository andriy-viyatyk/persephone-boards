# Third-party notices

The runtime bundle is built from these pinned packages. Their license texts are included in `lib/`.

| Package | Version | License | License file |
|---|---:|---|---|
| ssh2 | 1.17.0 | MIT | `lib/LICENSE` and `lib/LICENSE-ssh2` |
| asn1 | 0.2.6 | MIT | `lib/LICENSE-asn1` |
| bcrypt-pbkdf | 1.0.2 | BSD-3-Clause | `lib/LICENSE-bcrypt-pbkdf` |
| safer-buffer | 2.1.2 | MIT | `lib/LICENSE-safer-buffer` |
| tweetnacl | 0.14.5 | Unlicense | `lib/LICENSE-tweetnacl` |
| @xterm/headless | 6.0.0 | MIT | `lib/LICENSE-xterm-headless` |
| @xterm/addon-serialize | 0.14.0 | MIT | `lib/LICENSE-addon-serialize` |
| @xterm/addon-unicode11 | 0.9.0 | MIT | `lib/LICENSE-addon-unicode11` |

Build inputs and the exact esbuild and transitive versions are recorded in `package-lock.json` and `lib/VERSION.txt`. Rebuild with `node scripts/build-ssh2.mjs` from `boards/ssh`. `cpu-features` and native `.node` modules are optional and intentionally not included; ssh2 falls back to its JavaScript implementation.

The terminal-resume screen mirror (`@xterm/headless`, `@xterm/addon-serialize`, `@xterm/addon-unicode11`) is bundled into `lib/xterm-mirror.bundle.cjs`; rebuild with `node scripts/build-xterm-mirror.mjs` from `boards/ssh`. `@xterm/headless` and `@xterm/addon-serialize` ship no license file; their license files here are the xterm.js MIT text shipped with `@xterm/addon-unicode11`.

The board page uses persephone-ui-kit, MIT: a copy of its core, dates, advanced and av-grid packages in `lib/ui-kit/`, with `LICENSE.txt` and `VERSION.txt` there.
