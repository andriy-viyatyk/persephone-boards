# Third-party notices

The runtime bundle is built from these pinned packages. Their license texts are included in `lib/`.

| Package | Version | License | License file |
|---|---:|---|---|
| ssh2 | 1.17.0 | MIT | `lib/LICENSE` and `lib/LICENSE-ssh2` |
| asn1 | 0.2.6 | MIT | `lib/LICENSE-asn1` |
| bcrypt-pbkdf | 1.0.2 | BSD-3-Clause | `lib/LICENSE-bcrypt-pbkdf` |
| safer-buffer | 2.1.2 | MIT | `lib/LICENSE-safer-buffer` |
| tweetnacl | 0.14.5 | Unlicense | `lib/LICENSE-tweetnacl` |
| av-grid (board page only) | 2.14.0 | MIT | `lib/LICENSE-av-grid` |

Build inputs and the exact esbuild and transitive versions are recorded in `package-lock.json` and `lib/VERSION.txt`. Rebuild with `node scripts/build-ssh2.mjs` from `boards/ssh`. `cpu-features` and native `.node` modules are optional and intentionally not included; ssh2 falls back to its JavaScript implementation.
