//! Crash, ANR and other entries Android's DropBoxManager keeps (R-102).
//!
//! Source: `adb shell dumpsys dropbox` (listing) and
//! `dumpsys dropbox --print <date> <time> <tag>` (one entry's text). The
//! grammar below comes from AOSP `DropBoxManagerService.dump` and was checked
//! against Android 16 and Android 17 devices:
//!
//! ```text
//! Drop box contents: 4 entries
//! Max entries: 1000
//! Low priority rate limit period: 2000 ms
//! Low priority tags: {data_app_wtf, keymaster, ...}
//! Searching for: 2026-12-06 00:31:55 data_app_crash      (only with search args)
//!
//! ========================================                 (only with --print)
//! 2026-12-06 00:31:55 data_app_crash (text, 8569 bytes)
//!     SystemUptimeMs: 1234/Process: com.example/PID: 21291 ...   (listing excerpt)
//! <full entry text>                                         (only with --print)
//!
//! Usage: dumpsys dropbox [--print|--file] [YYYY-mm-dd] [HH:MM:SS] [tag]
//! ```
//!
//! An entry header is `<YYYY-MM-DD HH:MM:SS> <tag|(no tag)> <payload>` where the
//! payload is `(no file)`, `(contents lost)` or
//! `([compressed ]text|data, <n> bytes)`. The listing excerpt is the first 70
//! characters of a text entry with newlines turned into `/`, plus ` ...` when
//! cut. `--file` prints the entry's path instead, which is never treated as an
//! excerpt. Search arguments match when every argument is part of the entry's
//! date string or equals its tag, so the `--print` output is narrowed again
//! here by exact timestamp, tag and occurrence.
//!
//! Nothing read here is stored. The renderer gets parsed rows and, on request,
//! one entry's text capped at [`MAX_DROPBOX_TEXT_CHARS`].

use std::collections::HashMap;

use serde::Serialize;

/// Upper bound on the entry text handed to the renderer. AOSP caps app crash
/// and ANR entries near 192 KB, so this only trims unusual entries such as a
/// long kernel log.
pub const MAX_DROPBOX_TEXT_CHARS: usize = 512 * 1024;

/// Highest occurrence index accepted from the renderer. DropBoxManager keeps
/// at most `Max entries` (1000 by default) in total.
pub const MAX_DROPBOX_OCCURRENCE: u32 = 1000;

const PRINT_SEPARATOR: &str = "========================================";
const MAX_TAG_CHARS: usize = 128;

#[derive(specta::Type, Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DropboxEntryKind {
    /// `data_app_crash`, `system_app_crash`, `system_server_crash`.
    AppCrash,
    /// `*_anr` and `system_server_watchdog`.
    AppNotResponding,
    /// `*_native_crash` and `SYSTEM_TOMBSTONE*`.
    NativeCrash,
    /// `*_wtf` ("what a terrible failure" reports that did not crash).
    Wtf,
    Other,
}

#[derive(specta::Type, Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DropboxPayload {
    Text,
    CompressedText,
    Data,
    CompressedData,
    NoFile,
    ContentsLost,
}

impl DropboxPayload {
    /// Whether `--print` returns readable text for this entry.
    pub fn is_text(self) -> bool {
        matches!(self, Self::Text | Self::CompressedText)
    }
}

#[derive(specta::Type, Debug, Clone, Serialize, PartialEq, Eq)]
pub struct DropboxEntry {
    /// `YYYY-MM-DD HH:MM:SS` in the device's local time, as dumpsys prints it.
    pub timestamp: String,
    /// `None` for entries dumpsys lists as `(no tag)`.
    pub tag: Option<String>,
    /// Position among entries that share this timestamp and tag, oldest first.
    pub occurrence: u32,
    pub kind: DropboxEntryKind,
    pub payload: DropboxPayload,
    pub size_bytes: Option<u64>,
    /// Process name from the excerpt's `Process:` field, when present.
    pub process: Option<String>,
    /// The one-line excerpt dumpsys prints for text entries.
    pub excerpt: Option<String>,
}

#[derive(specta::Type, Debug, Clone, Serialize, PartialEq, Eq)]
pub struct DropboxListing {
    /// The count from `Drop box contents: N entries`.
    pub total_reported: Option<u32>,
    /// Entries in device order, oldest first.
    pub entries: Vec<DropboxEntry>,
    /// Lines that matched no known shape. Non-zero means the device's format
    /// differs from the one this parser knows.
    pub unparsed_lines: u32,
}

#[derive(specta::Type, Debug, Clone, Serialize, PartialEq, Eq)]
pub struct DropboxEntryText {
    pub timestamp: String,
    pub tag: String,
    pub occurrence: u32,
    pub text: String,
    pub truncated: bool,
}

/// Why `--print` output could not produce the requested entry's text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DropboxReadError {
    /// No printed entry matched (it rotated out, or the clock format differs).
    Missing,
    /// The entry exists but holds binary data or lost its contents.
    NotText,
}

struct EntryHeader {
    timestamp: String,
    tag: Option<String>,
    payload: DropboxPayload,
    size_bytes: Option<u64>,
}

/// Parse the `dumpsys dropbox` listing (no `--print`).
pub fn parse_dropbox_listing(stdout: &str) -> DropboxListing {
    let mut total_reported = None;
    let mut entries: Vec<DropboxEntry> = Vec::new();
    let mut unparsed_lines = 0u32;
    let mut seen: HashMap<(String, Option<String>), u32> = HashMap::new();
    // Index of the entry whose excerpt may follow on the next line.
    let mut excerpt_slot: Option<usize> = None;

    for line in stdout.lines() {
        if let Some(rest) = line.strip_prefix("Drop box contents: ") {
            total_reported = rest
                .trim()
                .strip_suffix("entries")
                .and_then(|count| count.trim().parse().ok());
            excerpt_slot = None;
            continue;
        }
        if line.trim().is_empty() || is_dump_preamble(line) {
            excerpt_slot = None;
            continue;
        }
        if let Some(header) = parse_entry_header(line) {
            let key = (header.timestamp.clone(), header.tag.clone());
            let occurrence = seen.entry(key).or_insert(0);
            let kind = classify_tag(header.tag.as_deref());
            entries.push(DropboxEntry {
                timestamp: header.timestamp,
                tag: header.tag,
                occurrence: *occurrence,
                kind,
                payload: header.payload,
                size_bytes: header.size_bytes,
                process: None,
                excerpt: None,
            });
            *occurrence += 1;
            excerpt_slot = Some(entries.len() - 1);
            continue;
        }
        if line.starts_with(' ') || line.starts_with('\t') {
            if let Some(index) = excerpt_slot.take() {
                let text = line.trim();
                // `--file` prints the entry's path here; that is not an excerpt.
                if !text.starts_with('/') && entries[index].payload.is_text() {
                    entries[index].process = excerpt_process(text);
                    entries[index].excerpt = Some(text.to_string());
                }
                continue;
            }
        }
        unparsed_lines = unparsed_lines.saturating_add(1);
        excerpt_slot = None;
    }

    DropboxListing {
        total_reported,
        entries,
        unparsed_lines,
    }
}

/// Pick one entry's text out of `dumpsys dropbox --print <date> <time> <tag>`.
///
/// The search can match more entries than the one wanted (several entries in
/// the same second, or a tag that also appears inside a date), so blocks are
/// matched again by exact timestamp and tag and the `occurrence`-th one is
/// returned, counted the same way [`parse_dropbox_listing`] counts.
pub fn select_printed_entry(
    stdout: &str,
    timestamp: &str,
    tag: &str,
    occurrence: u32,
) -> Result<DropboxEntryText, DropboxReadError> {
    let lines: Vec<&str> = stdout.lines().collect();
    let mut seen = 0u32;
    let mut index = 0usize;
    while index < lines.len() {
        let Some(header) = block_header_at(&lines, index) else {
            index += 1;
            continue;
        };
        let body_start = index + 2;
        let mut body_end = body_start;
        while body_end < lines.len() && block_header_at(&lines, body_end).is_none() {
            body_end += 1;
        }
        if header.timestamp == timestamp && header.tag.as_deref() == Some(tag) {
            if seen == occurrence {
                if !header.payload.is_text() {
                    return Err(DropboxReadError::NotText);
                }
                let mut body = &lines[body_start..body_end];
                // dumpsys ends every printed entry with one blank line.
                if let Some((last, rest)) = body.split_last() {
                    if last.trim().is_empty() {
                        body = rest;
                    }
                }
                let (text, truncated) = cap_text(body.join("\n"), MAX_DROPBOX_TEXT_CHARS);
                return Ok(DropboxEntryText {
                    timestamp: timestamp.to_string(),
                    tag: tag.to_string(),
                    occurrence,
                    text,
                    truncated,
                });
            }
            seen += 1;
        }
        index = body_end;
    }
    Err(DropboxReadError::Missing)
}

/// Check the renderer's entry selector before it reaches the device shell.
/// The timestamp must be exactly `YYYY-MM-DD HH:MM:SS`, and the tag must be a
/// plain DropBox tag that dumpsys cannot read as an option.
pub fn validate_dropbox_selector(
    timestamp: &str,
    tag: &str,
    occurrence: u32,
) -> Result<(), String> {
    if !valid_timestamp(timestamp) {
        return Err(format!(
            "dropbox timestamp must look like YYYY-MM-DD HH:MM:SS, got {timestamp:?}"
        ));
    }
    let tag_ok = !tag.is_empty()
        && tag.chars().count() <= MAX_TAG_CHARS
        && !tag.starts_with('-')
        && tag
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'));
    if !tag_ok {
        return Err(format!("dropbox tag {tag:?} is not a plain DropBox tag"));
    }
    if occurrence > MAX_DROPBOX_OCCURRENCE {
        return Err(format!(
            "dropbox occurrence {occurrence} is above the {MAX_DROPBOX_OCCURRENCE} limit"
        ));
    }
    Ok(())
}

fn block_header_at(lines: &[&str], index: usize) -> Option<EntryHeader> {
    if lines.get(index)?.trim_end() != PRINT_SEPARATOR {
        return None;
    }
    parse_entry_header(lines.get(index + 1)?)
}

fn is_dump_preamble(line: &str) -> bool {
    const PREFIXES: [&str; 6] = [
        "Max entries:",
        "Low priority rate limit period:",
        "Low priority tags:",
        "Searching for:",
        "Usage: dumpsys dropbox",
        "(No entries found.)",
    ];
    PREFIXES.iter().any(|prefix| line.starts_with(prefix))
}

fn parse_entry_header(line: &str) -> Option<EntryHeader> {
    let line = line.trim_end();
    let timestamp = line.get(..19)?;
    if !valid_timestamp(timestamp) {
        return None;
    }
    let rest = line.get(19..)?.strip_prefix(' ')?;
    let open = rest.rfind(" (")?;
    let tag_text = &rest[..open];
    let descriptor = rest[open + 2..].strip_suffix(')')?;
    if tag_text.is_empty() {
        return None;
    }
    let tag = (tag_text != "(no tag)").then(|| tag_text.to_string());
    let (payload, size_bytes) = parse_payload(descriptor)?;
    Some(EntryHeader {
        timestamp: timestamp.to_string(),
        tag,
        payload,
        size_bytes,
    })
}

fn parse_payload(descriptor: &str) -> Option<(DropboxPayload, Option<u64>)> {
    match descriptor {
        "no file" => return Some((DropboxPayload::NoFile, None)),
        "contents lost" => return Some((DropboxPayload::ContentsLost, None)),
        _ => {}
    }
    let (kind, size) = descriptor.split_once(", ")?;
    let bytes = size.strip_suffix(" bytes")?.parse::<u64>().ok()?;
    let payload = match kind {
        "text" => DropboxPayload::Text,
        "compressed text" => DropboxPayload::CompressedText,
        "data" => DropboxPayload::Data,
        "compressed data" => DropboxPayload::CompressedData,
        _ => return None,
    };
    Some((payload, Some(bytes)))
}

fn valid_timestamp(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 19 {
        return false;
    }
    bytes.iter().enumerate().all(|(index, byte)| match index {
        4 | 7 => *byte == b'-',
        10 => *byte == b' ',
        13 | 16 => *byte == b':',
        _ => byte.is_ascii_digit(),
    })
}

fn classify_tag(tag: Option<&str>) -> DropboxEntryKind {
    let Some(tag) = tag else {
        return DropboxEntryKind::Other;
    };
    if tag.ends_with("_native_crash") || tag.starts_with("SYSTEM_TOMBSTONE") {
        DropboxEntryKind::NativeCrash
    } else if tag.ends_with("_crash") {
        DropboxEntryKind::AppCrash
    } else if tag.ends_with("_anr") || tag == "system_server_watchdog" {
        DropboxEntryKind::AppNotResponding
    } else if tag.ends_with("_wtf") {
        DropboxEntryKind::Wtf
    } else {
        DropboxEntryKind::Other
    }
}

/// `SystemUptimeMs: 1/Process: com.example/PID: 2 ...` -> `com.example`.
fn excerpt_process(excerpt: &str) -> Option<String> {
    let start = excerpt.find("Process: ")? + "Process: ".len();
    let rest = &excerpt[start..];
    let end = rest.find('/').unwrap_or(rest.len());
    let name = rest[..end].trim().trim_end_matches(" ...").trim();
    let plausible = !name.is_empty()
        && name.len() <= 255
        && !name.contains(char::is_whitespace)
        && name.chars().all(|c| !c.is_control());
    plausible.then(|| name.to_string())
}

fn cap_text(text: String, max_chars: usize) -> (String, bool) {
    match text.char_indices().nth(max_chars) {
        Some((cut, _)) => (text[..cut].to_string(), true),
        None => (text, false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Synthetic samples in the shape Android 16/17 devices print (CRLF, as adb
    // delivers it on Windows). Package names and numbers are made up.
    const LISTING: &str = concat!(
        "Drop box contents: 7 entries\r\n",
        "Max entries: 1000\r\n",
        "Low priority rate limit period: 2000 ms\r\n",
        "Low priority tags: {data_app_wtf, keymaster, system_server_wtf}\r\n",
        "\r\n",
        "2026-11-30 09:15:02 storage_trim (text, 15 bytes)\r\n",
        "    internal 0 7969\r\n",
        "2026-11-30 09:15:02 storage_trim (text, 23 bytes)\r\n",
        "    unknown 12 345\r\n",
        "2026-11-30 09:15:02 SYSTEM_TOMBSTONE_PROTO_WITH_HEADERS (data, 0 bytes)\r\n",
        "2026-11-30 09:15:09 SYSTEM_LAST_KMSG (compressed text, 13608 bytes)\r\n",
        "    [    0.000000] Booting Linux on physical CPU 0x0000000000 ...\r\n",
        "2026-12-01 14:02:41 data_app_crash (text, 2226 bytes)\r\n",
        "    SystemUptimeMs: 4417021/Process: com.example.notes/PID: 2490/UID: 10321 ...\r\n",
        "2026-12-01 14:03:10 data_app_anr (compressed text, 40112 bytes)\r\n",
        "    Process: com.example.player/PID: 3011/UID: 10400/Frozen: false/Flags: 0x8 ...\r\n",
        "2026-12-01 14:05:00 (no tag) (contents lost)\r\n",
        "\r\n",
        "Usage: dumpsys dropbox [--print|--file] [YYYY-mm-dd] [HH:MM:SS] [tag]\r\n",
    );

    const PRINTED: &str = concat!(
        "Drop box contents: 9 entries\r\n",
        "Max entries: 1000\r\n",
        "Low priority rate limit period: 2000 ms\r\n",
        "Low priority tags: {data_app_wtf, keymaster}\r\n",
        "Searching for: 2026-11-30 09:15:02 storage_trim\r\n",
        "\r\n",
        "========================================\r\n",
        "2026-11-30 09:15:02 storage_trim (text, 15 bytes)\r\n",
        "internal 0 7969\r\n",
        "\r\n",
        "========================================\r\n",
        "2026-11-30 09:15:02 storage_trim (text, 23 bytes)\r\n",
        "unknown 12 345\r\n",
        "second line\r\n",
        "\r\n",
    );

    const PRINTED_CRASH: &str = concat!(
        "Drop box contents: 9 entries\r\n",
        "Max entries: 1000\r\n",
        "Low priority rate limit period: 2000 ms\r\n",
        "Low priority tags: {data_app_wtf}\r\n",
        "Searching for: 2026-12-01 14:02:41 data_app_crash\r\n",
        "\r\n",
        "========================================\r\n",
        "2026-12-01 14:02:41 data_app_crash (text, 2226 bytes)\r\n",
        "SystemUptimeMs: 4417021\r\n",
        "Process: com.example.notes\r\n",
        "PID: 2490\r\n",
        "\r\n",
        "java.lang.IllegalStateException: boom\r\n",
        "\tat com.example.notes.MainActivity.onCreate(MainActivity.java:42)\r\n",
        "\r\n",
    );

    #[test]
    fn lists_entries_with_kind_payload_and_process() {
        let listing = parse_dropbox_listing(LISTING);
        assert_eq!(listing.total_reported, Some(7));
        assert_eq!(listing.unparsed_lines, 0);
        assert_eq!(listing.entries.len(), 7);

        let crash = &listing.entries[4];
        assert_eq!(crash.timestamp, "2026-12-01 14:02:41");
        assert_eq!(crash.tag.as_deref(), Some("data_app_crash"));
        assert_eq!(crash.kind, DropboxEntryKind::AppCrash);
        assert_eq!(crash.payload, DropboxPayload::Text);
        assert_eq!(crash.size_bytes, Some(2226));
        assert_eq!(crash.process.as_deref(), Some("com.example.notes"));

        let anr = &listing.entries[5];
        assert_eq!(anr.kind, DropboxEntryKind::AppNotResponding);
        assert_eq!(anr.payload, DropboxPayload::CompressedText);
        assert_eq!(anr.process.as_deref(), Some("com.example.player"));

        let tombstone = &listing.entries[2];
        assert_eq!(tombstone.kind, DropboxEntryKind::NativeCrash);
        assert_eq!(tombstone.payload, DropboxPayload::Data);
        assert_eq!(tombstone.excerpt, None);

        let kernel = &listing.entries[3];
        assert_eq!(kernel.kind, DropboxEntryKind::Other);
        assert_eq!(kernel.process, None);

        let lost = &listing.entries[6];
        assert_eq!(lost.tag, None);
        assert_eq!(lost.payload, DropboxPayload::ContentsLost);
        assert_eq!(lost.size_bytes, None);
    }

    #[test]
    fn same_second_entries_get_increasing_occurrences() {
        let listing = parse_dropbox_listing(LISTING);
        let trims: Vec<u32> = listing
            .entries
            .iter()
            .filter(|entry| entry.tag.as_deref() == Some("storage_trim"))
            .map(|entry| entry.occurrence)
            .collect();
        assert_eq!(trims, vec![0, 1]);
        assert_eq!(listing.entries[4].occurrence, 0);
    }

    #[test]
    fn file_paths_and_unknown_lines_are_not_excerpts() {
        let with_paths = concat!(
            "Drop box contents: 1 entries\n",
            "\n",
            "2026-12-01 14:02:41 data_app_crash (text, 2226 bytes)\n",
            "    /data/system/dropbox/data_app_crash@1764619361000.txt\n",
            "something new in a later Android\n",
        );
        let listing = parse_dropbox_listing(with_paths);
        assert_eq!(listing.entries.len(), 1);
        assert_eq!(listing.entries[0].excerpt, None);
        assert_eq!(listing.entries[0].process, None);
        assert_eq!(listing.unparsed_lines, 1);
    }

    #[test]
    fn empty_and_unrecognised_dumps_list_nothing() {
        let empty = parse_dropbox_listing(
            "Drop box contents: 0 entries\nMax entries: 1000\n\n(No entries found.)\n",
        );
        assert_eq!(empty.total_reported, Some(0));
        assert!(empty.entries.is_empty());
        assert_eq!(empty.unparsed_lines, 0);

        let denied = parse_dropbox_listing(
            "Permission Denial: can't dump DropBoxManagerService from pid=1, uid=2000\n",
        );
        assert!(denied.entries.is_empty());
        assert_eq!(denied.unparsed_lines, 1);
        assert_eq!(denied.total_reported, None);
    }

    #[test]
    fn headers_with_bad_dates_or_payloads_are_rejected() {
        for line in [
            "2026-12-1 14:02:41 data_app_crash (text, 2226 bytes)",
            "2026-12-01T14:02:41 data_app_crash (text, 2226 bytes)",
            "2026-12-01 14:02:41 data_app_crash (text, many bytes)",
            "2026-12-01 14:02:41 data_app_crash (spreadsheet, 5 bytes)",
            "2026-12-01 14:02:41  (text, 5 bytes)",
            "2026-12-01 14:02:41 data_app_crash",
        ] {
            assert!(parse_entry_header(line).is_none(), "{line}");
        }
    }

    #[test]
    fn prints_the_exact_occurrence_without_the_trailing_blank() {
        let first = select_printed_entry(PRINTED, "2026-11-30 09:15:02", "storage_trim", 0)
            .expect("first entry");
        assert_eq!(first.text, "internal 0 7969");
        assert!(!first.truncated);
        let second = select_printed_entry(PRINTED, "2026-11-30 09:15:02", "storage_trim", 1)
            .expect("second entry");
        assert_eq!(second.text, "unknown 12 345\nsecond line");
        assert_eq!(
            select_printed_entry(PRINTED, "2026-11-30 09:15:02", "storage_trim", 2),
            Err(DropboxReadError::Missing)
        );
    }

    #[test]
    fn crash_text_keeps_blank_lines_and_tabs_inside_the_body() {
        let entry = select_printed_entry(PRINTED_CRASH, "2026-12-01 14:02:41", "data_app_crash", 0)
            .expect("crash entry");
        assert_eq!(
            entry.text,
            "SystemUptimeMs: 4417021\nProcess: com.example.notes\nPID: 2490\n\n\
java.lang.IllegalStateException: boom\n\tat com.example.notes.MainActivity.onCreate(MainActivity.java:42)"
        );
    }

    #[test]
    fn other_tags_and_missing_entries_are_not_returned() {
        assert_eq!(
            select_printed_entry(PRINTED_CRASH, "2026-12-01 14:02:41", "data_app_anr", 0),
            Err(DropboxReadError::Missing)
        );
        assert_eq!(
            select_printed_entry(
                "Drop box contents: 3 entries\n\n(No entries found.)\n",
                "2026-12-01 14:02:41",
                "data_app_crash",
                0
            ),
            Err(DropboxReadError::Missing)
        );
    }

    #[test]
    fn binary_entries_are_refused() {
        let printed = concat!(
            "========================================\n",
            "2026-11-30 09:15:02 SYSTEM_TOMBSTONE_PROTO_WITH_HEADERS (data, 0 bytes)\n",
            "/data/system/dropbox/SYSTEM_TOMBSTONE_PROTO_WITH_HEADERS@1764512102000.dat\n",
            "\n",
        );
        assert_eq!(
            select_printed_entry(
                printed,
                "2026-11-30 09:15:02",
                "SYSTEM_TOMBSTONE_PROTO_WITH_HEADERS",
                0
            ),
            Err(DropboxReadError::NotText)
        );
    }

    #[test]
    fn long_text_is_capped_on_a_character_boundary() {
        let body = "\u{e9}".repeat(MAX_DROPBOX_TEXT_CHARS + 10);
        let printed = format!(
            "{PRINT_SEPARATOR}\n2026-12-01 14:02:41 data_app_crash (text, 5 bytes)\n{body}\n\n"
        );
        let entry = select_printed_entry(&printed, "2026-12-01 14:02:41", "data_app_crash", 0)
            .expect("entry");
        assert!(entry.truncated);
        assert_eq!(entry.text.chars().count(), MAX_DROPBOX_TEXT_CHARS);
    }

    #[test]
    fn selectors_that_could_reach_the_shell_as_options_are_refused() {
        assert!(validate_dropbox_selector("2026-12-01 14:02:41", "data_app_crash", 0).is_ok());
        assert!(validate_dropbox_selector("2026-12-01 14:02:41", "SYSTEM_TOMBSTONE", 3).is_ok());
        for (timestamp, tag, occurrence) in [
            ("2026-12-01", "data_app_crash", 0),
            ("2026-12-01 14:02:41; ls", "data_app_crash", 0),
            ("2026-12-01 14:02:41", "--print", 0),
            ("2026-12-01 14:02:41", "-p", 0),
            ("2026-12-01 14:02:41", "data app crash", 0),
            ("2026-12-01 14:02:41", "a$(reboot)", 0),
            ("2026-12-01 14:02:41", "", 0),
            (
                "2026-12-01 14:02:41",
                "data_app_crash",
                MAX_DROPBOX_OCCURRENCE + 1,
            ),
        ] {
            assert!(
                validate_dropbox_selector(timestamp, tag, occurrence).is_err(),
                "{timestamp:?} {tag:?} {occurrence}"
            );
        }
        let long_tag = "a".repeat(MAX_TAG_CHARS + 1);
        assert!(validate_dropbox_selector("2026-12-01 14:02:41", &long_tag, 0).is_err());
    }
}
