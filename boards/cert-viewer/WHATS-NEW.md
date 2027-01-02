# What's New

## 2.0.0

- New look, the same as in Persephone 5.0.28, rebuilt with persephone-ui-kit.
- The list shows everything that is in a file: certificates, requests, private keys (never their content), and blocks that can't be read. Before, only certificates were listed, and a damaged one beside them was left out without a word. A file with a single certificate has no list.
- A certificate is called by its short name, and a website certificate without a subject by its first host name. In a list of more than 20 one can search.
- Every value can be copied, also host names and extensions.
- The dates say how far away they are, for example “in 3 months”. Expired certificates and those that soon will be are marked in the list.
- “Raw / Details” is now “PEM”. What else it showed is in the overview.
- Reload keeps the selected certificate. The width of the list is remembered.
- After a cancelled password, a button asks for it again.
- Fixed: CRL distribution points showed “[object Object]”, and Authority information access showed nothing.
- Fixed: a certificate request showed the number of its signature algorithm instead of its name.
- Fixed: a PKCS#12 file that has only a private key asked for its password again and again.
- Fixed: Reload didn't work for the certificate of a website.

## 1.1.2
- Opens certificate files in the Persephone Boards VS Code extension (it starts without `persephone.intent` there).

## 1.1.1
- Improved certificate capability discovery.

## 1.1.0

- Interface languages: Ukrainian, Polish, Lithuanian, Latvian, Estonian, Belarusian, Romanian, Slovak, Hungarian, German, French, Spanish, Italian, Portuguese (Brazil), Chinese (Simplified), Japanese, Korean.
- Interface text moved to a language pack (`lang/en.json`) so the board can be translated; requires Persephone with board bridge 1.36.0.

## 1.0.1

- The board icon is now in color, so it stays visible on the dark theme.

## 1.0.0

- Added offline, read-only X.509 certificate, CSR, PKCS#7, and PKCS#12 inspection.
- Added `certificate.view` capability handling with leaf-first chain rendering and page-state restore.
