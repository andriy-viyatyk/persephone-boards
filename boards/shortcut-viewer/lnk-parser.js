// Windows Shell Link (.lnk) parser — [MS-SHLLINK] (Microsoft Open Specifications).
//
// Pure, offline JS over a DataView: parse(bytes) returns plain data (numbers, strings, Dates,
// raw flag words) and no display text, so app.js owns all wording and translation. Every
// optional structure is read through safe(), so a malformed block costs that block only; its
// error lands in result.warnings instead of failing the whole file.
(() => {
    const LINK_CLSID = "00021401-0000-0000-C000-000000000046";

    // LinkFlags bit → name, in bit order (MS-SHLLINK 2.1.1).
    const LINK_FLAGS = [
        "HasLinkTargetIDList", "HasLinkInfo", "HasName", "HasRelativePath", "HasWorkingDir",
        "HasArguments", "HasIconLocation", "IsUnicode", "ForceNoLinkInfo", "HasExpString",
        "RunInSeparateProcess", "Unused1", "HasDarwinID", "RunAsUser", "HasExpIcon", "NoPidlAlias",
        "Unused2", "RunWithShimLayer", "ForceNoLinkTrack", "EnableTargetMetadata",
        "DisableLinkPathTracking", "DisableKnownFolderTracking", "DisableKnownFolderAlias",
        "AllowLinkToLink", "UnaliasOnSave", "PreferEnvironmentPath", "KeepLocalIDListForUNCTarget",
    ];

    const FILE_ATTRIBUTES = [
        [0x1, "READONLY"], [0x2, "HIDDEN"], [0x4, "SYSTEM"], [0x10, "DIRECTORY"], [0x20, "ARCHIVE"],
        [0x80, "NORMAL"], [0x100, "TEMPORARY"], [0x200, "SPARSE_FILE"], [0x400, "REPARSE_POINT"],
        [0x800, "COMPRESSED"], [0x1000, "OFFLINE"], [0x2000, "NOT_CONTENT_INDEXED"], [0x4000, "ENCRYPTED"],
    ];

    // Root shell folders a target ID list commonly starts with.
    const KNOWN_CLSIDS = {
        "20D04FE0-3AEA-1069-A2D8-08002B30309D": "This PC",
        "450D8FBA-AD25-11D0-98A8-0800361B1103": "Documents",
        "208D2C60-3AEA-1069-A2D7-08002B30309D": "Network",
        "F02C1A0D-BE21-4350-88B0-7367FC96EF3C": "Network",
        "645FF040-5081-101B-9F08-00AA002F954E": "Recycle Bin",
        "26EE0668-A00A-44D7-9371-BEB064C98683": "Control Panel",
        "21EC2020-3AEA-1069-A2DD-08002B30309D": "Control Panel",
        "5399E694-6CE5-4D6C-8FCE-1D8870FDCBA0": "Control Panel",
        "59031A47-3F72-44A7-89C5-5595FE6B30EE": "User folder",
        "031E4825-7B94-4DC3-B131-E946B44C8DD5": "Libraries",
        "679F85CB-0220-4080-B29B-5540CC05AAB6": "Quick access",
        "4234D49B-0245-4DF3-B780-3893943456E1": "Applications",
        "871C5380-42A0-1069-A2EA-08002B30309D": "Internet",
        "2227A280-3AEA-1069-A2DE-08002B30309D": "Printers",
        "018D5C66-4533-4307-9B53-224DE2ED1FE6": "OneDrive",
        "B4BFCC3A-DB2C-424C-B029-7FE99A87C641": "Desktop",
    };

    // Known folder GUIDs (KnownFolderDataBlock) → the folder's canonical name.
    const KNOWN_FOLDERS = {
        "B4BFCC3A-DB2C-424C-B029-7FE99A87C641": "Desktop",
        "FDD39AD0-238F-46AF-ADB4-6C85480369C7": "Documents",
        "374DE290-123F-4565-9164-39C4925E467B": "Downloads",
        "4BD8D571-6D19-48D3-BE97-422220080E43": "Music",
        "33E28130-4E1E-4676-835A-98395C3BC3BB": "Pictures",
        "18989B1D-99B5-455B-841C-AB7C74E4DDFC": "Videos",
        "905E63B6-C1BF-494E-B29C-65B732D3D21A": "Program Files",
        "7C5A40EF-A0FB-4BFC-874A-C0F2E0B9FA8E": "Program Files (x86)",
        "6365D5A7-0F0D-45E5-87F6-0DA56B6A4F7D": "Program Files Common",
        "F38BF404-1D43-42F2-9305-67DE0B28FC23": "Windows",
        "1AC14E77-02E7-4E5D-B744-2EB1AE5198B7": "System32",
        "D65231B0-B2F1-4857-A4CE-A8E7C6EA7D27": "SysWOW64",
        "62AB5D82-FDC1-4DC3-A9DD-070D1D495D97": "ProgramData",
        "3EB685DB-65F9-4CF6-A03A-E3EF65729F3D": "AppData (Roaming)",
        "F1B32785-6FBA-4FCF-9D55-7B8E7F157091": "AppData (Local)",
        "A520A1A4-1780-4FF6-BD18-167343C5AF16": "AppData (LocalLow)",
        "5E6C858F-0E22-4760-9AFE-EA3317B67173": "User profile",
        "A77F5D77-2E2B-44C3-A6A2-ABA601054A51": "Start menu programs",
        "625B53C3-AB48-4EC1-BA1F-A1EF4146FC19": "Start menu",
        "B97D20BB-F46A-4C97-BA10-5E3608430854": "Startup",
        "0139D44E-6AFE-49F2-8690-3DAFCAE6FFB8": "Common programs",
        "82A5EA35-D9CD-47C5-9629-E15D2F714E6E": "Common startup",
        "A4115719-D62E-491D-AA7C-E74B8BE3B067": "Common start menu",
        "C4AA340D-F20F-4863-AFEF-F87EF2E6BA25": "Public desktop",
        "DFDF76A2-C82A-4D63-906A-5644AC457385": "Public",
        "AE50C081-EBD2-438A-8655-8A092E34987A": "Recent items",
        "8983036C-27C0-404B-8F08-102D10DCFD74": "Send to",
        "1777F761-68AD-4D8A-87BD-30B759FA33DD": "Favorites",
        "BFB9D5E0-C6A9-404C-B2B2-AE6DB6AF4968": "Links",
        "A63293E8-664E-48DB-A079-DF759E0509F7": "Templates",
        "9E3995AB-1F9C-4F13-B827-48B24B6C7174": "User pinned",
    };

    // Property keys worth a name (format GUID → { pid → name }); other properties show raw keys.
    const PROPERTY_NAMES = {
        "9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3": {
            2: "AppUserModel.RelaunchCommand", 3: "AppUserModel.RelaunchIconResource",
            4: "AppUserModel.RelaunchDisplayNameResource", 5: "AppUserModel.ID",
            6: "AppUserModel.IsDestListSeparator", 8: "AppUserModel.ExcludeFromShowInNewInstall",
            9: "AppUserModel.PreventPinning", 11: "AppUserModel.StartPinOption",
            12: "AppUserModel.HostEnvironment", 14: "AppUserModel.InstalledBy",
            26: "AppUserModel.ToastActivatorCLSID",
        },
        "B725F130-47EF-101A-A5F1-02608C9EEBAC": {
            2: "ItemFolderNameDisplay", 4: "ItemTypeText", 10: "ItemNameDisplay", 12: "Size",
            13: "FileAttributes", 14: "DateModified", 15: "DateCreated", 16: "DateAccessed",
        },
        "28636AA6-953D-11D2-B5D6-00C04FD918D0": { 30: "ParsingPath", 11: "ItemType" },
        "F29F85E0-4FF9-1068-AB91-08002B27B3D9": { 2: "Title", 3: "Subject", 4: "Author", 6: "Comment" },
        "E3E0584C-B788-4A5A-BB20-7F5A44C9ACDD": { 6: "ItemFolderPathDisplay" },
        "446D16B1-8DAD-4870-A748-402EA43D788C": { 100: "ThumbnailCacheId", 104: "VolumeId" },
        "46588AE2-4CBC-4338-BBFC-139326986DCE": { 4: "Owner SID" },
    };
    const NAMED_PROPERTY_FORMAT = "D5CDD505-2E9C-101B-9397-08002B2CF9AE";

    const ansiDecoder = new TextDecoder("windows-1252");
    const utf16Decoder = new TextDecoder("utf-16le");

    function parse(input) {
        const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const warnings = [];
        const safe = (label, fn) => {
            try { return fn(); } catch (e) { warnings.push(label + ": " + (e && e.message ? e.message : String(e))); return null; }
        };
        const need = (offset, length, what) => {
            if (offset < 0 || offset + length > bytes.length) throw new Error(what + " runs past the end of the file");
        };
        const u8 = (o) => { need(o, 1, "byte"); return view.getUint8(o); };
        const u16 = (o) => { need(o, 2, "word"); return view.getUint16(o, true); };
        const u32 = (o) => { need(o, 4, "dword"); return view.getUint32(o, true); };
        const i32 = (o) => { need(o, 4, "dword"); return view.getInt32(o, true); };
        const i16 = (o) => { need(o, 2, "word"); return view.getInt16(o, true); };

        const guid = (o) => {
            need(o, 16, "GUID");
            const h = (n, w) => n.toString(16).toUpperCase().padStart(w, "0");
            const tail = [];
            for (let i = 8; i < 16; i++) tail.push(h(bytes[o + i], 2));
            return h(u32(o), 8) + "-" + h(u16(o + 4), 4) + "-" + h(u16(o + 6), 4) + "-"
                + tail.slice(0, 2).join("") + "-" + tail.slice(2).join("");
        };
        const filetime = (o) => {
            need(o, 8, "FILETIME");
            const ticks = u32(o + 4) * 4294967296 + u32(o);
            if (ticks === 0) return null;
            return new Date(ticks / 10000 - 11644473600000);
        };
        // Null-terminated string within [o, end).
        const cstrAnsi = (o, end) => {
            const stop = Math.min(end == null ? bytes.length : end, bytes.length);
            let e = o;
            while (e < stop && bytes[e] !== 0) e++;
            return ansiDecoder.decode(bytes.subarray(o, e));
        };
        const cstrUnicode = (o, end) => {
            const stop = Math.min(end == null ? bytes.length : end, bytes.length);
            let e = o;
            while (e + 1 < stop && (bytes[e] !== 0 || bytes[e + 1] !== 0)) e += 2;
            return utf16Decoder.decode(bytes.subarray(o, e));
        };
        const dosDateTime = (o) => {
            const date = u16(o), time = u16(o + 2);
            if (!date) return null;
            const day = date & 0x1f, month = (date >> 5) & 0x0f, year = ((date >> 9) & 0x7f) + 1980;
            const sec = (time & 0x1f) * 2, min = (time >> 5) & 0x3f, hour = (time >> 11) & 0x1f;
            if (!day || !month || month > 12) return null;
            return { year, month, day, hour, min, sec };
        };

        // ── ShellLinkHeader (76 bytes) ─────────────────────────────────────────────────────────
        if (bytes.length < 0x4c) throw new Error("NOT_LNK");
        if (u32(0) !== 0x4c || guid(4) !== LINK_CLSID) throw new Error("NOT_LNK");

        const flags = u32(20);
        const has = (name) => (flags & (1 << LINK_FLAGS.indexOf(name))) !== 0;
        const hotKey = u16(64);
        const header = {
            flags,
            flagNames: LINK_FLAGS.filter((_, bit) => flags & (1 << bit)),
            fileAttributes: u32(24),
            attributeNames: FILE_ATTRIBUTES.filter(([bit]) => u32(24) & bit).map(([, name]) => name),
            created: filetime(28),
            accessed: filetime(36),
            modified: filetime(44),
            targetSize: u32(52),
            iconIndex: i32(56),
            showCommand: u32(60),
            hotKey: hotKey ? { key: hotKey & 0xff, modifiers: (hotKey >> 8) & 0xff } : null,
        };

        let offset = 0x4c;
        const result = {
            fileSize: bytes.length,
            header,
            idList: null,
            linkInfo: null,
            strings: {},
            extra: { blocks: [] },
            warnings,
        };

        // The body after the header: a truncated file keeps everything read before the cut.
        safe("Shortcut body", () => {
            // ── LinkTargetIDList ─────────────────────────────────────────────────────────────────
            if (has("HasLinkTargetIDList")) {
                const size = u16(offset);
                const start = offset + 2;
                result.idList = safe("Target ID list", () => parseIdList(start, start + size));
                offset = start + size;
            }

            // ── LinkInfo ─────────────────────────────────────────────────────────────────────────
            if (has("HasLinkInfo")) {
                const size = u32(offset);
                const start = offset;
                result.linkInfo = safe("Link info", () => parseLinkInfo(start, size));
                offset = start + size;
            }

            // ── StringData ───────────────────────────────────────────────────────────────────────
            const unicode = has("IsUnicode");
            const stringFields = [
                ["HasName", "name"], ["HasRelativePath", "relativePath"], ["HasWorkingDir", "workingDir"],
                ["HasArguments", "arguments"], ["HasIconLocation", "iconLocation"],
            ];
            let stringsOk = true;
            for (const [flag, key] of stringFields) {
                if (!has(flag) || !stringsOk) continue;
                const value = safe("String " + key, () => {
                    const count = u16(offset);
                    const length = unicode ? count * 2 : count;
                    need(offset + 2, length, "string " + key);
                    const raw = bytes.subarray(offset + 2, offset + 2 + length);
                    offset += 2 + length;
                    return unicode ? utf16Decoder.decode(raw) : ansiDecoder.decode(raw);
                });
                if (value == null) stringsOk = false; // a broken count makes every later offset meaningless
                else result.strings[key] = value;
            }

            // ── ExtraData ────────────────────────────────────────────────────────────────────────
            if (stringsOk) {
                safe("Extra data", () => {
                    while (offset + 4 <= bytes.length) {
                        const size = u32(offset);
                        if (size < 4) break; // TerminalBlock
                        if (size < 8 || offset + size > bytes.length) throw new Error("block at " + offset + " runs past the end of the file");
                        const signature = u32(offset + 4);
                        const start = offset;
                        const block = safe("Extra data block 0x" + signature.toString(16).toUpperCase(),
                            () => parseExtraBlock(signature, start, size));
                        result.extra.blocks.push(block || { signature, size, kind: "unreadable" });
                        offset += size;
                    }
                });
            }

        });

        // ── helpers that need the closures above ─────────────────────────────────────────────

        function parseIdList(start, end) {
            const items = [];
            let o = start;
            while (o + 2 <= end) {
                const size = u16(o);
                if (size === 0) break; // TerminalID
                if (size < 3 || o + size > end) throw new Error("item at " + o + " has a bad size");
                items.push(safe("Shell item " + items.length, () => parseShellItem(o, size)) || { type: u8(o + 2), kind: "unreadable" });
                o += size;
            }
            return { items, path: shellItemsPath(items) };
        }

        function parseShellItem(o, size) {
            const end = o + size;
            const type = u8(o + 2);
            const base = { type, size };
            if (type === 0x1f) {
                const clsid = guid(o + 4);
                return { ...base, kind: "root", clsid, name: KNOWN_CLSIDS[clsid] || null };
            }
            if ((type & 0x70) === 0x20) {
                return { ...base, kind: "volume", name: cstrAnsi(o + 3, end) };
            }
            if ((type & 0x70) === 0x30) {
                const isUnicode = (type & 0x04) !== 0;
                const fileSize = u32(o + 4);
                const modified = dosDateTime(o + 8);
                const attributes = u16(o + 12);
                let nameEnd;
                let shortName;
                if (isUnicode) {
                    shortName = cstrUnicode(o + 14, end);
                    nameEnd = o + 14 + (shortName.length + 1) * 2;
                } else {
                    shortName = cstrAnsi(o + 14, end);
                    nameEnd = o + 14 + shortName.length + 1;
                    if ((nameEnd - o) % 2) nameEnd++; // aligned to 2 within the item, not the file
                }
                const ext = findExtension(nameEnd, end);
                return {
                    ...base,
                    kind: (type & 0x01) ? "folder" : "file",
                    name: (ext && ext.longName) || shortName,
                    shortName,
                    fileSize,
                    modified,
                    created: ext ? ext.created : null,
                    accessed: ext ? ext.accessed : null,
                    attributes,
                };
            }
            if ((type & 0x70) === 0x40) {
                return { ...base, kind: "network", name: cstrAnsi(o + 5, end) };
            }
            if (type === 0x61) {
                // URI item (not in MS-SHLLINK): flags at +3 (0x80 = UTF-16), a data-size dword at +4,
                // then the URI. Only the common empty-data form is decoded; others are listed by kind.
                const uriFlags = u8(o + 3);
                const uri = u32(o + 4) === 0
                    ? ((uriFlags & 0x80) ? cstrUnicode(o + 8, end) : cstrAnsi(o + 8, end))
                    : null;
                return { ...base, kind: "uri", name: uri || null };
            }
            return { ...base, kind: "other", name: null };
        }

        // The 0xBEEF0004 extension block of a file entry: long (Unicode) name and timestamps.
        function findExtension(from, end) {
            for (let o = from; o + 8 <= end; o++) {
                if (u32(o + 4) !== 0xbeef0004) continue;
                const size = u16(o);
                const version = u16(o + 2);
                const blockEnd = Math.min(o + size, end);
                const nameOffset = version >= 9 ? 46 : version >= 8 ? 30 : version >= 7 ? 26 : 18;
                return {
                    created: dosDateTime(o + 8),
                    accessed: dosDateTime(o + 12),
                    longName: o + nameOffset < blockEnd ? cstrUnicode(o + nameOffset, blockEnd) : null,
                };
            }
            return null;
        }

        function shellItemsPath(items) {
            const parts = [];
            for (const item of items) {
                if (!item || !item.name) continue;
                if (item.kind === "root") continue; // "This PC" etc. is not part of a file path
                if (item.kind === "volume") parts.push(item.name.replace(/\\+$/, ""));
                else parts.push(item.name);
            }
            if (!parts.length) return null;
            const uri = items.find((item) => item && item.kind === "uri" && item.name);
            if (uri && parts.length === 1) return uri.name;
            return parts.join("\\");
        }

        function parseLinkInfo(start, size) {
            const headerSize = u32(start + 4);
            const infoFlags = u32(start + 8);
            const volumeIdOffset = u32(start + 12);
            const localBasePathOffset = u32(start + 16);
            const networkOffset = u32(start + 20);
            const suffixOffset = u32(start + 24);
            const end = start + size;
            const info = { flags: infoFlags, volume: null, localBasePath: null, network: null, commonPathSuffix: null };

            if (infoFlags & 0x1) {
                info.volume = safe("Volume ID", () => {
                    const v = start + volumeIdOffset;
                    const vSize = u32(v);
                    const labelOffset = u32(v + 12);
                    const label = labelOffset === 0x14 ? cstrUnicode(v + u32(v + 16), v + vSize) : cstrAnsi(v + labelOffset, v + vSize);
                    return { driveType: u32(v + 4), serialNumber: u32(v + 8), label };
                });
                info.localBasePath = headerSize >= 0x24 && u32(start + 28)
                    ? cstrUnicode(start + u32(start + 28), end)
                    : cstrAnsi(start + localBasePathOffset, end);
            }
            if (infoFlags & 0x2) {
                info.network = safe("Network location", () => {
                    const n = start + networkOffset;
                    const nSize = u32(n);
                    const nFlags = u32(n + 4);
                    const netNameOffset = u32(n + 8);
                    const deviceNameOffset = u32(n + 12);
                    const providerType = u32(n + 16);
                    const unicodeNames = netNameOffset > 0x14;
                    const netName = unicodeNames ? cstrUnicode(n + u32(n + 20), n + nSize) : cstrAnsi(n + netNameOffset, n + nSize);
                    let deviceName = null;
                    if (nFlags & 0x1) {
                        deviceName = unicodeNames ? cstrUnicode(n + u32(n + 24), n + nSize) : cstrAnsi(n + deviceNameOffset, n + nSize);
                    }
                    return { netName, deviceName, providerType: (nFlags & 0x2) ? providerType : null };
                });
            }
            info.commonPathSuffix = headerSize >= 0x24 && u32(start + 32)
                ? cstrUnicode(start + u32(start + 32), end)
                : (suffixOffset ? cstrAnsi(start + suffixOffset, end) : null);
            return info;
        }

        function fixedString(o, ansiLength, unicodeLength) {
            const unicodeText = cstrUnicode(o + ansiLength, o + ansiLength + unicodeLength);
            return unicodeText || cstrAnsi(o, o + ansiLength);
        }

        function parseExtraBlock(signature, o, size) {
            const base = { signature, size };
            switch (signature) {
                case 0xa0000001:
                    return { ...base, kind: "environment", target: fixedString(o + 8, 260, 520) };
                case 0xa0000007:
                    return { ...base, kind: "iconEnvironment", target: fixedString(o + 8, 260, 520) };
                case 0xa0000006:
                    return { ...base, kind: "darwin", id: fixedString(o + 8, 260, 520) };
                case 0xa0000002:
                    return {
                        ...base, kind: "console",
                        fillAttributes: u16(o + 8),
                        popupFillAttributes: u16(o + 10),
                        bufferSize: [i16(o + 12), i16(o + 14)],
                        windowSize: [i16(o + 16), i16(o + 18)],
                        windowOrigin: [i16(o + 20), i16(o + 22)],
                        fontSize: u32(o + 32),
                        fontFamily: u32(o + 36),
                        fontWeight: u32(o + 40),
                        faceName: cstrUnicode(o + 44, o + 108),
                        cursorSize: u32(o + 108),
                        fullScreen: u32(o + 112) !== 0,
                        quickEdit: u32(o + 116) !== 0,
                        insertMode: u32(o + 120) !== 0,
                        autoPosition: u32(o + 124) !== 0,
                        historyBufferSize: u32(o + 128),
                        historyBuffers: u32(o + 132),
                        historyNoDup: u32(o + 136) !== 0,
                    };
                case 0xa0000004:
                    return { ...base, kind: "codePage", codePage: u32(o + 8) };
                case 0xa000000b: {
                    const id = guid(o + 8);
                    return { ...base, kind: "knownFolder", id, name: KNOWN_FOLDERS[id] || null, offset: u32(o + 24) };
                }
                case 0xa0000005:
                    return { ...base, kind: "specialFolder", id: u32(o + 8), offset: u32(o + 12) };
                case 0xa0000008:
                    return { ...base, kind: "shim", layer: cstrUnicode(o + 8, o + size) };
                case 0xa0000003: {
                    // TrackerDataBlock: Length, Version, MachineID[16], Droid[32], DroidBirth[32].
                    return {
                        ...base, kind: "tracker",
                        machineId: cstrAnsi(o + 16, o + 32),
                        volumeId: guid(o + 32),
                        objectId: guid(o + 48),
                        birthVolumeId: guid(o + 64),
                        birthObjectId: guid(o + 80),
                        mac: uuidNode(o + 48),
                        objectTime: uuidTime(o + 48),
                    };
                }
                case 0xa0000009:
                    return { ...base, kind: "propertyStore", properties: parsePropertyStore(o + 8, o + size) };
                case 0xa000000c: {
                    const items = parseIdList(o + 8, o + size);
                    return { ...base, kind: "vistaIdList", items: items.items, path: items.path };
                }
                default:
                    return { ...base, kind: "unknown" };
            }
        }

        // A version-1 UUID (the tracker's object id) carries the creating machine's MAC address.
        function uuidNode(o) {
            const version = (u16(o + 6) >> 12) & 0xf;
            if (version !== 1) return null;
            const mac = [];
            for (let i = 10; i < 16; i++) mac.push(bytes[o + i].toString(16).toUpperCase().padStart(2, "0"));
            return mac.join(":");
        }
        function uuidTime(o) {
            const version = (u16(o + 6) >> 12) & 0xf;
            if (version !== 1) return null;
            const low = u32(o), mid = u16(o + 4), high = u16(o + 6) & 0x0fff;
            // 100 ns intervals since 1582-10-15.
            const ticks = (high * 65536 + mid) * 4294967296 + low;
            return new Date(ticks / 10000 - 12219292800000);
        }

        function parsePropertyStore(start, end) {
            const props = [];
            let o = start;
            while (o + 4 <= end) {
                const storageSize = u32(o);
                if (storageSize === 0) break;
                if (o + storageSize > end) throw new Error("property storage runs past its block");
                const formatId = guid(o + 8);
                const named = formatId === NAMED_PROPERTY_FORMAT;
                let p = o + 24;
                const storageEnd = o + storageSize;
                while (p + 4 <= storageEnd) {
                    const valueSize = u32(p);
                    if (valueSize === 0) break;
                    const valueEnd = p + valueSize;
                    let key, valueAt;
                    if (named) {
                        const nameSize = u32(p + 4);
                        key = cstrUnicode(p + 9, p + 9 + nameSize);
                        valueAt = p + 9 + nameSize;
                    } else {
                        const pid = u32(p + 4);
                        key = pid;
                        valueAt = p + 9;
                    }
                    const value = safe("Property " + formatId + "/" + key, () => typedValue(valueAt, valueEnd));
                    const name = named ? key : (PROPERTY_NAMES[formatId] && PROPERTY_NAMES[formatId][key]) || null;
                    props.push({ formatId, key, name, type: value ? value.type : null, value: value ? value.value : null });
                    p = valueEnd;
                }
                o = storageEnd;
            }
            return props;
        }

        function typedValue(o, end) {
            const type = u16(o);
            const v = o + 4;
            switch (type) {
                case 0x1f: { // VT_LPWSTR
                    const count = u32(v);
                    return { type, value: cstrUnicode(v + 4, Math.min(end, v + 4 + count * 2)) };
                }
                case 0x1e: { // VT_LPSTR
                    const count = u32(v);
                    return { type, value: cstrAnsi(v + 4, Math.min(end, v + 4 + count)) };
                }
                case 0x08: { // VT_BSTR
                    const byteLength = u32(v);
                    return { type, value: cstrUnicode(v + 4, Math.min(end, v + 4 + byteLength)) };
                }
                case 0x0b: return { type, value: u16(v) !== 0 }; // VT_BOOL
                case 0x02: return { type, value: i16(v) };
                case 0x12: return { type, value: u16(v) };
                case 0x03: case 0x16: return { type, value: i32(v) };
                case 0x13: case 0x17: return { type, value: u32(v) };
                case 0x11: return { type, value: u8(v) };
                case 0x14: case 0x15: { // VT_I8 / VT_UI8
                    const n = u32(v + 4) * 4294967296 + u32(v);
                    return { type, value: n };
                }
                case 0x40: return { type, value: filetime(v) }; // VT_FILETIME
                case 0x48: return { type, value: "{" + guid(v) + "}" }; // VT_CLSID
                default: return { type, value: null };
            }
        }

        // ── derived: the target the shell would resolve ──────────────────────────────────────
        const li = result.linkInfo;
        let linkInfoPath = null;
        if (li) {
            if (li.localBasePath) linkInfoPath = joinPath(li.localBasePath, li.commonPathSuffix);
            else if (li.network && li.network.netName) linkInfoPath = joinPath(li.network.netName, li.commonPathSuffix);
        }
        const envBlock = result.extra.blocks.find((b) => b.kind === "environment");
        const vistaBlock = result.extra.blocks.find((b) => b.kind === "vistaIdList");
        result.target = {
            path: linkInfoPath || (envBlock && envBlock.target) || (result.idList && result.idList.path)
                || (vistaBlock && vistaBlock.path) || null,
            source: linkInfoPath ? "linkInfo" : envBlock && envBlock.target ? "environment"
                : result.idList && result.idList.path ? "idList" : vistaBlock && vistaBlock.path ? "vistaIdList" : null,
            environmentPath: envBlock ? envBlock.target : null,
            // Installer-advertised (MSI): Windows Installer resolves the program at launch; the saved
            // path is only where the shell found the icon.
            advertised: has("HasDarwinID"),
            // A shortcut to a shell object (Control Panel item, Recycle Bin, …) has a root item but no path.
            shellObject: !linkInfoPath && result.idList && result.idList.items.length
                ? (result.idList.items.find((i) => i && i.kind === "root") || null) : null,
        };
        result.flags = Object.fromEntries(LINK_FLAGS.map((name, bit) => [name, (flags & (1 << bit)) !== 0]));
        return result;
    }

    function joinPath(base, suffix) {
        if (!suffix) return base;
        if (!base) return suffix;
        return /[\\/]$/.test(base) ? base + suffix : base + "\\" + suffix;
    }

    window.LnkParser = { parse, LINK_FLAGS };
})();
