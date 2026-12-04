# Kudu VFS mock

A dependency-free Node.js 20+ HTTP server for the Kudu VFS API. It is test infrastructure in `_test/`; it is not a board and is never included in a board release.

## Run

```sh
node server.mjs --root ./data --user kudu-test --password change-me
```

The root folder is created when absent. Credentials can also be supplied with `KUDU_MOCK_USER` and `KUDU_MOCK_PASSWORD`; both are required. The mock uses plain HTTP because EPIC-223 allows HTTP only for publishing credentials in this test setup. Basic credentials are checked on every request, while Bearer tokens are rejected.

The default listener is `0.0.0.0:8090`; for example, browse `http://localhost:8090/api/vfs/`. Use disposable data: the API can create, overwrite, and delete files under the selected root.

## Switches

| Switch | Default | Meaning |
|---|---:|---|
| `--root <dir>` | required | Filesystem directory served at `/api/vfs/`; created if missing |
| `--user <name>` | env | Basic-auth user; alternatively `KUDU_MOCK_USER` |
| `--password <secret>` | env | Basic-auth password; alternatively `KUDU_MOCK_PASSWORD` |
| `--port <number>` | `8090` | Listen port (`0` asks the OS for an available port) |
| `--host <address>` | `0.0.0.0` | Listen address |
| `--range on\|off` | `on` | `on` serves one `bytes=a-b`, `bytes=a-`, or suffix byte range as `206`; `off` ignores Range |
| `--delay <ms>` | `0` | Delay before each response |
| `--max-upload <bytes>` | unlimited | Reject larger PUT bodies with `413`; streamed partial uploads are removed |

`GET` and `HEAD` support files and directory listings. Directory listings are also returned when a folder URL omits its trailing slash. Existing file PUT and file DELETE require `If-Match: *` or the current ETag. Folder PUT accepts an empty body and creates missing parents; non-empty folder DELETE requires `?recursive=true`. Requests are logged as method, URL path, status, and elapsed milliseconds; authorization headers are never logged. Symlinks are omitted from listings and resolved paths are kept inside the selected root.

## User systemd unit

Copy `kudu-vfs-mock.service` to `~/.config/systemd/user/kudu-vfs-mock.service`, edit the checkout and data paths in `ExecStart`, then create `~/.config/kudu-vfs-mock.env`:

```sh
KUDU_MOCK_USER=kudu-test
KUDU_MOCK_PASSWORD=replace-this
```

Protect that environment file (`chmod 600 ~/.config/kudu-vfs-mock.env`), then run:

```sh
systemctl --user daemon-reload
systemctl --user enable --now kudu-vfs-mock.service
systemctl --user status kudu-vfs-mock.service
```

The unit is a template for a user service; it does not enable lingering or configure a firewall.
