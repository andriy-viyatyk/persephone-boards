## 1.0.1

- Added an exec-channel fallback for trusted SSH servers that reject the SFTP subsystem; exec filenames cannot contain newlines.
- Added shared SSH file watches with reconnect recovery and own-save suppression; Explorer folders still do not auto-refresh.

## 1.0.0

- Added trusted SFTP Explorer trees, remote file reads and staged writes; a crash can leave a stray temporary file.
- Added saved SSH connections, secure credential storage, explicit host-key trust and one-shot connection tests.
