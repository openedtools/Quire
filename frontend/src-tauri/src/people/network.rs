//! The people map (plan Phase G, PG1, PG2, PG6): who was in meetings together, who mentioned
//! whom, and what each person committed to in the action items. Everything is computed on
//! request from the meetings, speakers, transcripts and summaries already on this computer, and
//! nothing is stored, so a changed or deleted meeting can never leave a stale link behind.

use aho_corasick::{AhoCorasick, AhoCorasickBuilder, MatchKind};
use chrono::{DateTime, Duration, NaiveDate, NaiveDateTime, Utc};
use once_cell::sync::Lazy;
use regex::Regex;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use crate::database::repositories::people::PeopleError;

/// Upper bound on transcript lines scanned for mentions in one request; the screens say when it
/// was reached.
const MAX_LINES_SCANNED: i64 = 200_000;
/// A first name shorter than this is too likely to be an ordinary word to match on its own.
const MIN_FIRST_NAME_LEN: usize = 3;
/// Mentions and commitments are listed newest first, up to this many.
const MAX_LISTED: usize = 200;
/// Owners in action items that match no one, listed on the map, up to this many.
const MAX_UNMATCHED: usize = 20;

/// Names that are also everyday words. At the start of a sentence, where speech-to-text writes a
/// capital anyway ("Will you send it?", "Mark the date"), they are not taken as a mention.
const COMMON_WORDS: &[&str] = &[
    "will", "mark", "may", "bill", "pat", "rose", "grace", "hope", "faith", "joy", "june", "april", "august",
    "art", "frank", "gene", "guy", "jack", "jean", "ray", "rich", "rob", "sue", "summer", "sunny", "dawn",
    "drew", "earl", "hunter", "chase", "carol", "max", "miles", "nick", "penny", "iris", "ivy", "lily",
    "amber", "ruby", "crystal", "holly", "olive", "rusty", "sandy", "wade", "warren", "sterling", "autumn",
    "page", "don", "dean", "bob", "bud", "buck", "cliff", "dale", "glen", "heath", "lane", "lee", "neil",
    "norm", "reed", "rod", "skip", "tim", "ted", "wes", "rocky", "star", "angel", "honey", "sky", "brook",
    "river", "storm", "bay", "cash", "royal", "king", "prince", "young", "rich", "price", "young", "sunday",
];

// ===================================================================== names in text

/// Who a matched name points to: one person, or several sharing that name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "ids", rename_all = "snake_case")]
pub enum NameTarget {
    Person(String),
    Ambiguous(Vec<String>),
}

impl NameTarget {
    fn includes(&self, id: &str) -> bool {
        match self {
            NameTarget::Person(p) => p == id,
            NameTarget::Ambiguous(ids) => ids.iter().any(|i| i == id),
        }
    }
}

fn capitalised(word: &str) -> String {
    let mut chars = word.chars();
    chars.next().map(|c| c.to_uppercase().chain(chars).collect()).unwrap_or_default()
}

/// Finds people's names in transcript lines: the full name, or the first name alone when it is
/// long enough. A first name shared by two people (or equal to someone's full name) is marked
/// ambiguous, never guessed. Matches are whole words with a capital first letter, as transcripts
/// write names, so a person called "Will" does not match "we will"; a name that is also an
/// everyday word does not count at the start of a sentence. Built on Aho-Corasick, so thousands
/// of people stay fast and nothing can grow past a size limit.
pub struct NameFinder {
    automaton: Option<AhoCorasick>,
    /// The key each pattern stands for
    pattern_keys: Vec<String>,
    keys: HashMap<String, NameTarget>,
}

impl NameFinder {
    pub fn new(people: &[(String, String)]) -> Self {
        let mut ids_by_key: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
        for (id, name) in people {
            let full = name.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
            if full.chars().count() < MIN_FIRST_NAME_LEN {
                continue;
            }
            ids_by_key.entry(full.clone()).or_default().insert(id.clone());
            if let Some(first) = full.split(' ').next() {
                if first != full && first.chars().count() >= MIN_FIRST_NAME_LEN {
                    ids_by_key.entry(first.to_string()).or_default().insert(id.clone());
                }
            }
        }
        let keys: HashMap<String, NameTarget> = ids_by_key
            .into_iter()
            .map(|(key, ids)| {
                let ids: Vec<String> = ids.into_iter().collect();
                let target = if ids.len() == 1 { NameTarget::Person(ids[0].clone()) } else { NameTarget::Ambiguous(ids) };
                (key, target)
            })
            .collect();
        // Each key as written in lower case and with a capital, so a non-ASCII first letter
        // ("Émile") is found as well as ASCII ones, which the automaton folds itself
        let mut patterns = Vec::new();
        let mut pattern_keys = Vec::new();
        for key in keys.keys() {
            for variant in [key.clone(), key.split(' ').map(capitalised).collect::<Vec<_>>().join(" ")] {
                if !patterns.contains(&variant) {
                    patterns.push(variant);
                    pattern_keys.push(key.clone());
                }
            }
        }
        let automaton = (!patterns.is_empty())
            .then(|| AhoCorasickBuilder::new().ascii_case_insensitive(true).match_kind(MatchKind::Standard).build(&patterns).ok())
            .flatten();
        NameFinder { automaton, pattern_keys, keys }
    }

    /// The keys (lower case) that can point to this person, for a quick database pre-filter.
    pub fn keys_for(&self, id: &str) -> Vec<String> {
        self.keys.iter().filter(|(_, t)| t.includes(id)).map(|(k, _)| k.clone()).collect()
    }

    /// Every name found in the text, in order.
    pub fn find(&self, text: &str) -> Vec<NameTarget> {
        let Some(automaton) = &self.automaton else { return Vec::new() };
        // One space between words, so "Sam  Brown" is "Sam Brown"
        let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
        let mut found: Vec<(usize, usize, &str)> = automaton
            .find_overlapping_iter(&line)
            .filter_map(|m| {
                let (start, end) = (m.start(), m.end());
                let before = line[..start].chars().next_back();
                let after = line[end..].chars().next();
                let word = |c: Option<char>| c.is_some_and(|c| c.is_alphanumeric() || c == '-');
                if word(before) || word(after) {
                    return None;
                }
                let first = line[start..].chars().next()?;
                if first.is_lowercase() {
                    return None;
                }
                let key = self.pattern_keys[m.pattern().as_usize()].as_str();
                let sentence_start = line[..start].trim_end().chars().next_back().map_or(true, |c| matches!(c, '.' | '!' | '?' | ':' | ';' | '"' | '“'));
                if sentence_start && !key.contains(' ') && COMMON_WORDS.contains(&key) {
                    return None;
                }
                Some((start, end, key))
            })
            .collect();
        // Longest first at each place, then no overlaps
        found.sort_by(|a, b| a.0.cmp(&b.0).then((b.1 - b.0).cmp(&(a.1 - a.0))));
        let mut out = Vec::new();
        let mut taken_to = 0;
        for (start, end, key) in found {
            if start < taken_to {
                continue;
            }
            taken_to = end;
            if let Some(target) = self.keys.get(key) {
                out.push(target.clone());
            }
        }
        out
    }

    /// The one person an action item's owner names, if exactly one fits. The first name alone is
    /// used only when nothing else is written but an initial ("Sam", "Sam B."), so "Sam Smith"
    /// never claims Sam Brown's task.
    pub fn owner(&self, owner: &str) -> Option<String> {
        let cleaned = owner.trim().trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase();
        let words: Vec<&str> = cleaned.split_whitespace().collect();
        let full = words.join(" ");
        match self.keys.get(&full) {
            Some(NameTarget::Person(id)) => return Some(id.clone()),
            Some(NameTarget::Ambiguous(_)) => return None,
            None => {}
        }
        let initial_only = words.len() == 2 && words[1].trim_end_matches('.').chars().count() == 1;
        if words.len() == 1 || initial_only {
            if let Some(NameTarget::Person(id)) = self.keys.get(words[0]) {
                return Some(id.clone());
            }
        }
        None
    }
}

// ===================================================================== action items

/// One row of an action-items table in a summary.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ActionItem {
    pub owner: String,
    pub task: String,
    pub due: Option<String>,
    /// The transcript time the template asks the model to cite, as written ("12:05")
    pub time: Option<String>,
}

fn cells(line: &str) -> Vec<String> {
    let inner = line.trim().trim_start_matches('|').trim_end_matches('|');
    inner.split('|').map(|c| c.trim().replace("**", "").replace("__", "").trim().to_string()).collect()
}

fn is_separator(line: &str) -> bool {
    let c = cells(line);
    !c.is_empty() && c.iter().all(|cell| !cell.is_empty() && cell.chars().all(|ch| matches!(ch, '-' | ':' | ' ')))
}

/// Rows of every Markdown table in the summary that has an Owner column (the built-in templates
/// write action items, deliverables and planned work this way). Rows saying nothing was noted are
/// skipped.
pub fn action_items(markdown: &str) -> Vec<ActionItem> {
    let lines: Vec<&str> = markdown.lines().collect();
    let mut items = Vec::new();
    let mut i = 0;
    while i + 1 < lines.len() {
        let header = lines[i];
        if !(header.trim_start().starts_with('|') && is_separator(lines[i + 1])) {
            i += 1;
            continue;
        }
        let names: Vec<String> = cells(header).iter().map(|c| c.to_lowercase()).collect();
        let col = |pred: &dyn Fn(&str) -> bool| names.iter().position(|n| pred(n));
        let owner = col(&|n| matches!(n, "owner" | "owners" | "assignee" | "assigned to" | "who" | "responsible"));
        let task = col(&|n| {
            ["task", "action", "deliverable", "planned", "work", "item", "to do", "todo", "description", "experiment"].iter().any(|w| n.contains(w))
                || n == "what"
        });
        let due = col(&|n| n.starts_with("due") || n.contains("deadline") || n == "when");
        let time = col(&|n| n.contains("time"));
        i += 2;
        while i < lines.len() && lines[i].trim_start().starts_with('|') {
            if let (Some(o), Some(t)) = (owner, task) {
                let row = cells(lines[i]);
                let get = |c: usize| row.get(c).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
                if let (Some(owner_text), Some(task_text)) = (get(o), get(t)) {
                    let nothing = |s: &str| {
                        let l = s.to_lowercase();
                        l.starts_with("none") || l == "n/a" || l == "-" || l == "tbd"
                    };
                    if !nothing(&owner_text) && !nothing(&task_text) {
                        items.push(ActionItem {
                            owner: owner_text,
                            task: task_text,
                            due: due.and_then(get).filter(|d| !nothing(d)),
                            time: time.and_then(get),
                        });
                    }
                }
            }
            i += 1;
        }
    }
    items
}

static OWNER_SEPARATOR: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\s+and\s+|\s*[,&/;]\s*").unwrap());

/// Owners named in one cell: "Sam, Alex", "Sam and Alex", "Sam And Alex", "Sam & Alex", "Sam / Alex".
pub fn split_owners(owner: &str) -> Vec<String> {
    OWNER_SEPARATOR.split(owner).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()
}

fn summary_markdown(result: Option<String>) -> String {
    result
        .and_then(|r| serde_json::from_str::<serde_json::Value>(&r).ok())
        .and_then(|v| v.get("markdown").and_then(|m| m.as_str()).map(str::to_string))
        .unwrap_or_default()
}

// ===================================================================== what the screens get

#[derive(Debug, Clone, Default, Deserialize)]
pub struct MapFilter {
    /// Meetings at or after this instant (RFC 3339; the screen sends the start of a local day).
    /// A bare date "YYYY-MM-DD" means the start of that UTC day.
    pub from: Option<String>,
    /// Meetings before this instant (RFC 3339; the screen sends the start of the day after the
    /// last local day). A bare date means the end of that UTC day.
    pub to: Option<String>,
    pub folder_id: Option<String>,
    /// Two people are linked only after this many shared meetings (at least 1)
    pub min_shared: Option<usize>,
    pub include_mentions: Option<bool>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct MapMeeting {
    pub id: String,
    pub title: String,
    pub created_at: String,
    pub folder_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct MapPerson {
    pub id: String,
    pub name: String,
    /// Meetings in the filter they were in
    pub meetings: usize,
    pub is_me: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum LinkKind {
    /// Both were in the meeting
    Met,
    /// One mentioned the other, who was not in the meeting
    Mentioned,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct MapLink {
    pub a: String,
    pub b: String,
    pub kind: LinkKind,
    /// The meetings behind the link, newest first
    pub meeting_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct PeopleMap {
    /// Everyone with at least one link
    pub people: Vec<MapPerson>,
    pub links: Vec<MapLink>,
    pub meetings: Vec<MapMeeting>,
    /// The person marked as yourself, whether or not they are on this map
    pub me: Option<MapPerson>,
    /// Meetings in the filter
    pub meetings_in_range: usize,
    /// Of those, meetings with no named speaker, which add no one to the map
    pub meetings_without_names: usize,
    /// Mentions of a name two people share, neither of them in the room, not drawn
    pub ambiguous_mentions: usize,
    /// Action-item owners in these meetings that match no one in People
    pub unmatched_owners: Vec<String>,
    /// The mention scan stopped at its limit; older meetings in the filter may lack mentions
    pub lines_capped: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct MeetsWith {
    pub person_id: String,
    pub name: String,
    pub meetings: usize,
    pub last_met: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Commitment {
    pub meeting_id: String,
    pub meeting_title: String,
    pub meeting_created_at: String,
    pub task: String,
    pub due: Option<String>,
    pub time: Option<String>,
    /// The owner as the summary wrote it
    pub owner: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Mention {
    pub meeting_id: String,
    pub meeting_title: String,
    pub meeting_created_at: String,
    pub transcript_id: String,
    pub text: String,
    pub audio_start_time: Option<f64>,
    /// Who said it, when that speaker is named
    pub speaker_id: Option<String>,
    pub speaker_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct PersonLinks {
    pub meets_with: Vec<MeetsWith>,
    pub committed_to: Vec<Commitment>,
    /// Meetings they were talked about in but not in, newest first
    pub mentioned_in: Vec<Mention>,
    /// Mentions of a name they share with someone else, not counted above
    pub ambiguous_mentions: usize,
    /// The mention scan stopped at its limit; older mentions may be missing
    pub lines_capped: bool,
}

// ===================================================================== reading the database

/// A stored time in any of the forms the app has written (RFC 3339, or SQLite's text form).
pub fn parse_time(text: &str) -> Option<DateTime<Utc>> {
    let t = text.trim();
    if let Ok(d) = DateTime::parse_from_rfc3339(t) {
        return Some(d.with_timezone(&Utc));
    }
    for format in ["%Y-%m-%d %H:%M:%S%.f%:z", "%Y-%m-%d %H:%M:%S%.f%z"] {
        if let Ok(d) = DateTime::parse_from_str(t, format) {
            return Some(d.with_timezone(&Utc));
        }
    }
    for format in ["%Y-%m-%d %H:%M:%S%.f", "%Y-%m-%dT%H:%M:%S%.f"] {
        if let Ok(d) = NaiveDateTime::parse_from_str(t, format) {
            return Some(d.and_utc());
        }
    }
    NaiveDate::parse_from_str(t, "%Y-%m-%d").ok().map(|d| d.and_hms_opt(0, 0, 0).unwrap().and_utc())
}

fn bound(text: Option<&str>, end: bool) -> Option<DateTime<Utc>> {
    let t = text?.trim();
    let at = parse_time(t)?;
    // A bare date as the end means the whole of that day
    Some(if end && t.len() == 10 { at + Duration::days(1) } else { at })
}

fn in_range(created_at: &str, filter: &MapFilter) -> bool {
    let Some(at) = parse_time(created_at) else { return filter.from.is_none() && filter.to.is_none() };
    bound(filter.from.as_deref(), false).map_or(true, |f| at >= f) && bound(filter.to.as_deref(), true).map_or(true, |t| at < t)
}

async fn all_people(pool: &SqlitePool) -> Result<Vec<(String, String, bool)>, PeopleError> {
    let rows: Vec<(String, String, i64)> = sqlx::query_as("SELECT id, name, is_me FROM people").fetch_all(pool).await?;
    Ok(rows.into_iter().map(|(id, name, me)| (id, name, me != 0)).collect())
}

async fn all_meetings(pool: &SqlitePool) -> Result<Vec<MapMeeting>, PeopleError> {
    let rows: Vec<(String, String, String, Option<String>)> =
        sqlx::query_as("SELECT id, title, created_at, folder_id FROM meetings ORDER BY created_at DESC").fetch_all(pool).await?;
    Ok(rows.into_iter().map(|(id, title, created_at, folder_id)| MapMeeting { id, title, created_at, folder_id }).collect())
}

/// (meeting, person) for every named speaker, once per meeting.
async fn attendance(pool: &SqlitePool) -> Result<Vec<(String, String)>, PeopleError> {
    Ok(sqlx::query_as("SELECT DISTINCT meeting_id, person_id FROM meeting_speakers WHERE person_id IS NOT NULL")
        .fetch_all(pool)
        .await?)
}

struct Line {
    transcript_id: String,
    meeting_id: String,
    text: String,
    start: Option<f64>,
    speaker_id: Option<String>,
}

fn escape_like(s: &str) -> String {
    s.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")
}

/// Transcript lines of the given meetings (newest meeting first), optionally only those that
/// contain one of `words` (SQLite's LIKE folds ASCII case; each word is also tried with a
/// capital for other letters). Returns the lines and whether the limit was reached.
async fn lines_of(pool: &SqlitePool, meeting_ids: &[String], words: &[String]) -> Result<(Vec<Line>, bool), PeopleError> {
    if meeting_ids.is_empty() {
        return Ok((Vec::new(), false));
    }
    let mut like = Vec::new();
    for w in words {
        for variant in [w.clone(), w.split(' ').map(capitalised).collect::<Vec<_>>().join(" ")] {
            let pattern = format!("%{}%", escape_like(&variant));
            if !like.contains(&pattern) {
                like.push(pattern);
            }
        }
    }
    let word_filter = if like.is_empty() {
        String::new()
    } else {
        format!(" AND ({})", vec!["t.transcript LIKE ? ESCAPE '\\'"; like.len()].join(" OR "))
    };
    let sql = format!(
        r#"SELECT t.id, t.meeting_id, t.transcript, t.audio_start_time, ms.person_id
           FROM transcripts t
           JOIN meetings m ON m.id = t.meeting_id
           LEFT JOIN meeting_speakers ms ON ms.meeting_id = t.meeting_id AND ms.speaker_key = t.speaker
           WHERE t.meeting_id IN (SELECT value FROM json_each(?)){word_filter}
           ORDER BY m.created_at DESC, t.audio_start_time ASC
           LIMIT ?"#
    );
    let mut query = sqlx::query_as::<_, (String, String, String, Option<f64>, Option<String>)>(&sql)
        .bind(serde_json::to_string(meeting_ids).unwrap_or_else(|_| "[]".into()));
    for pattern in &like {
        query = query.bind(pattern);
    }
    let rows = query.bind(MAX_LINES_SCANNED).fetch_all(pool).await?;
    let capped = rows.len() as i64 >= MAX_LINES_SCANNED;
    Ok((
        rows.into_iter()
            .map(|(transcript_id, meeting_id, text, start, speaker_id)| Line { transcript_id, meeting_id, text, start, speaker_id })
            .collect(),
        capped,
    ))
}

fn pair(a: &str, b: &str) -> (String, String) {
    if a < b { (a.to_string(), b.to_string()) } else { (b.to_string(), a.to_string()) }
}

/// The meetings a filter selects, newest first (the map and the topics share it).
pub async fn filtered_meetings(pool: &SqlitePool, filter: &MapFilter) -> Result<Vec<MapMeeting>, PeopleError> {
    Ok(all_meetings(pool)
        .await?
        .into_iter()
        .filter(|m| in_range(&m.created_at, filter))
        .filter(|m| filter.folder_id.as_ref().map_or(true, |f| m.folder_id.as_ref() == Some(f)))
        .collect())
}

/// The map for the filter (PG1, PG3).
pub async fn people_map(pool: &SqlitePool, filter: &MapFilter) -> Result<PeopleMap, PeopleError> {
    let people = all_people(pool).await?;
    let meetings = filtered_meetings(pool, filter).await?;
    let order: HashMap<&str, usize> = meetings.iter().enumerate().map(|(i, m)| (m.id.as_str(), i)).collect();

    let mut present: HashMap<String, BTreeSet<String>> = HashMap::new();
    for (meeting, person) in attendance(pool).await? {
        if order.contains_key(meeting.as_str()) {
            present.entry(meeting).or_default().insert(person);
        }
    }

    let mut met: BTreeMap<(String, String), BTreeSet<String>> = BTreeMap::new();
    for (meeting, attendees) in &present {
        let list: Vec<&String> = attendees.iter().collect();
        for i in 0..list.len() {
            for j in (i + 1)..list.len() {
                met.entry(pair(list[i], list[j])).or_default().insert(meeting.clone());
            }
        }
    }

    let finder = NameFinder::new(&people.iter().map(|(id, name, _)| (id.clone(), name.clone())).collect::<Vec<_>>());
    let mut mentioned: BTreeMap<(String, String), BTreeSet<String>> = BTreeMap::new();
    let mut ambiguous_mentions = 0;
    let mut lines_capped = false;
    if filter.include_mentions.unwrap_or(true) {
        let ids: Vec<String> = meetings.iter().map(|m| m.id.clone()).collect();
        let (lines, capped) = lines_of(pool, &ids, &[]).await?;
        lines_capped = capped;
        for line in lines {
            let attendees = present.get(&line.meeting_id);
            let here = |id: &str| attendees.is_some_and(|a| a.contains(id));
            for target in finder.find(&line.text) {
                match target {
                    // When one of the people sharing the name was there, it is probably them
                    NameTarget::Ambiguous(ids) => {
                        if !ids.iter().any(|i| here(i)) {
                            ambiguous_mentions += 1;
                        }
                    }
                    NameTarget::Person(id) => {
                        // Only a mention of someone who was not there adds anything new
                        if here(&id) {
                            continue;
                        }
                        if let Some(speaker) = line.speaker_id.as_ref().filter(|s| **s != id) {
                            mentioned.entry(pair(speaker, &id)).or_default().insert(line.meeting_id.clone());
                        }
                    }
                }
            }
        }
    }

    // Action-item owners that match no one, so the screen can say which names to add or fix
    let summaries: Vec<(String, Option<String>)> =
        sqlx::query_as("SELECT meeting_id, result FROM summary_processes WHERE result IS NOT NULL").fetch_all(pool).await?;
    let mut unmatched: BTreeMap<String, String> = BTreeMap::new();
    for (meeting_id, result) in summaries {
        if !order.contains_key(meeting_id.as_str()) {
            continue;
        }
        for item in action_items(&summary_markdown(result)) {
            for owner in split_owners(&item.owner) {
                if finder.owner(&owner).is_none() && unmatched.len() < MAX_UNMATCHED {
                    unmatched.entry(owner.to_lowercase()).or_insert(owner);
                }
            }
        }
    }

    let newest_first = |ids: &BTreeSet<String>| {
        let mut v: Vec<String> = ids.iter().cloned().collect();
        v.sort_by_key(|id| order.get(id.as_str()).copied().unwrap_or(usize::MAX));
        v
    };
    let min_shared = filter.min_shared.unwrap_or(1).max(1);
    let mut links: Vec<MapLink> = met
        .iter()
        .filter(|(_, m)| m.len() >= min_shared)
        .map(|((a, b), m)| MapLink { a: a.clone(), b: b.clone(), kind: LinkKind::Met, meeting_ids: newest_first(m) })
        .collect();
    links.extend(mentioned.iter().map(|((a, b), m)| MapLink {
        a: a.clone(),
        b: b.clone(),
        kind: LinkKind::Mentioned,
        meeting_ids: newest_first(m),
    }));

    let mut count: HashMap<&str, usize> = HashMap::new();
    for attendees in present.values() {
        for p in attendees {
            *count.entry(p.as_str()).or_default() += 1;
        }
    }
    let to_map = |(id, name, me): &(String, String, bool)| MapPerson {
        id: id.clone(),
        name: name.clone(),
        meetings: count.get(id.as_str()).copied().unwrap_or(0),
        is_me: *me,
    };
    let linked: HashSet<&str> = links.iter().flat_map(|l| [l.a.as_str(), l.b.as_str()]).collect();
    let used: BTreeSet<&str> = links.iter().flat_map(|l| l.meeting_ids.iter().map(String::as_str)).collect();
    let without_names = meetings.iter().filter(|m| !present.contains_key(&m.id)).count();
    Ok(PeopleMap {
        people: people.iter().filter(|(id, _, _)| linked.contains(id.as_str())).map(to_map).collect(),
        me: people.iter().find(|(_, _, me)| *me).map(to_map),
        meetings_in_range: meetings.len(),
        meetings_without_names: without_names,
        meetings: meetings.into_iter().filter(|m| used.contains(m.id.as_str())).collect(),
        links,
        ambiguous_mentions,
        unmatched_owners: unmatched.into_values().collect(),
        lines_capped,
    })
}

/// The person page's new sections (PG2).
pub async fn person_links(pool: &SqlitePool, person_id: &str) -> Result<PersonLinks, PeopleError> {
    let people = all_people(pool).await?;
    if !people.iter().any(|(id, _, _)| id == person_id) {
        return Err(PeopleError::Invalid("Person not found".into()));
    }
    let names: HashMap<&str, &str> = people.iter().map(|(id, name, _)| (id.as_str(), name.as_str())).collect();
    let meetings = all_meetings(pool).await?;
    let by_id: HashMap<&str, &MapMeeting> = meetings.iter().map(|m| (m.id.as_str(), m)).collect();

    let mut present: HashMap<String, BTreeSet<String>> = HashMap::new();
    for (meeting, person) in attendance(pool).await? {
        if by_id.contains_key(meeting.as_str()) {
            present.entry(meeting).or_default().insert(person);
        }
    }

    // Meets most with
    let mut with: HashMap<String, (usize, String)> = HashMap::new();
    for (meeting, attendees) in &present {
        if !attendees.contains(person_id) {
            continue;
        }
        let when = by_id.get(meeting.as_str()).map(|m| m.created_at.clone()).unwrap_or_default();
        for other in attendees.iter().filter(|p| p.as_str() != person_id) {
            let e = with.entry(other.clone()).or_insert((0, String::new()));
            e.0 += 1;
            if when > e.1 {
                e.1 = when.clone();
            }
        }
    }
    let mut meets_with: Vec<MeetsWith> = with
        .into_iter()
        .map(|(id, (n, last))| MeetsWith { name: names.get(id.as_str()).unwrap_or(&"").to_string(), person_id: id, meetings: n, last_met: last })
        .collect();
    meets_with.sort_by(|a, b| b.meetings.cmp(&a.meetings).then(b.last_met.cmp(&a.last_met)).then(a.name.cmp(&b.name)));

    let finder = NameFinder::new(&people.iter().map(|(id, name, _)| (id.clone(), name.clone())).collect::<Vec<_>>());

    // Committed to: action-item owners in every summary that name this person
    let summaries: Vec<(String, Option<String>)> =
        sqlx::query_as("SELECT meeting_id, result FROM summary_processes WHERE result IS NOT NULL").fetch_all(pool).await?;
    let mut committed_to = Vec::new();
    for (meeting_id, result) in summaries {
        let Some(meeting) = by_id.get(meeting_id.as_str()) else { continue };
        for item in action_items(&summary_markdown(result)) {
            if split_owners(&item.owner).iter().any(|o| finder.owner(o).as_deref() == Some(person_id)) {
                committed_to.push(Commitment {
                    meeting_id: meeting.id.clone(),
                    meeting_title: meeting.title.clone(),
                    meeting_created_at: meeting.created_at.clone(),
                    task: item.task,
                    due: item.due,
                    time: item.time,
                    owner: item.owner,
                });
            }
        }
    }
    committed_to.sort_by(|a, b| b.meeting_created_at.cmp(&a.meeting_created_at));
    committed_to.truncate(MAX_LISTED);

    // Mentioned in: lines naming them in meetings they were not in. Only lines that contain one
    // of their names are read from the database.
    let keys = finder.keys_for(person_id);
    let absent: Vec<String> = meetings.iter().filter(|m| !present.get(&m.id).is_some_and(|a| a.contains(person_id))).map(|m| m.id.clone()).collect();
    let (lines, lines_capped) = if keys.is_empty() { (Vec::new(), false) } else { lines_of(pool, &absent, &keys).await? };
    let mut mentioned_in = Vec::new();
    let mut ambiguous_mentions = 0;
    for line in lines {
        let here = |id: &str| present.get(&line.meeting_id).is_some_and(|a| a.contains(id));
        let mut named = false;
        for target in finder.find(&line.text) {
            match target {
                NameTarget::Person(id) if id == person_id => named = true,
                NameTarget::Ambiguous(ids) if ids.iter().any(|i| i == person_id) && !ids.iter().any(|i| here(i)) => ambiguous_mentions += 1,
                _ => {}
            }
        }
        if named && mentioned_in.len() < MAX_LISTED {
            if let Some(meeting) = by_id.get(line.meeting_id.as_str()) {
                mentioned_in.push(Mention {
                    meeting_id: meeting.id.clone(),
                    meeting_title: meeting.title.clone(),
                    meeting_created_at: meeting.created_at.clone(),
                    transcript_id: line.transcript_id.clone(),
                    text: line.text.clone(),
                    audio_start_time: line.start,
                    speaker_name: line.speaker_id.as_deref().and_then(|s| names.get(s)).map(|s| s.to_string()),
                    speaker_id: line.speaker_id.clone(),
                });
            }
        }
    }

    Ok(PersonLinks { meets_with, committed_to, mentioned_in, ambiguous_mentions, lines_capped })
}

/// Marks one person as yourself (or no one), so the map can hide you (PG3).
pub async fn set_me(pool: &SqlitePool, person_id: Option<&str>) -> Result<(), PeopleError> {
    let mut tx = pool.begin().await?;
    sqlx::query("UPDATE people SET is_me = 0 WHERE is_me = 1").execute(&mut *tx).await?;
    if let Some(id) = person_id {
        let done = sqlx::query("UPDATE people SET is_me = 1 WHERE id = ?").bind(id).execute(&mut *tx).await?;
        if done.rows_affected() == 0 {
            return Err(PeopleError::Invalid("Person not found".into()));
        }
    }
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    fn finder(names: &[(&str, &str)]) -> NameFinder {
        NameFinder::new(&names.iter().map(|(i, n)| (i.to_string(), n.to_string())).collect::<Vec<_>>())
    }

    fn person_ids(found: Vec<NameTarget>) -> Vec<String> {
        found.into_iter().map(|t| match t { NameTarget::Person(id) => id, NameTarget::Ambiguous(_) => "?".into() }).collect()
    }

    #[test]
    fn names_match_whole_words_capitalised_longest_first() {
        let f = finder(&[("sam", "Sam Brown"), ("alex", "Alex Rivera"), ("will", "Will Park")]);
        assert_eq!(person_ids(f.find("Ask Sam about the tap")), vec!["sam"]);
        assert_eq!(person_ids(f.find("Sam Brown and Alex will fix it")), vec!["sam", "alex"]);
        assert!(f.find("we will ask samantha").is_empty(), "lower case and longer words never match");
        assert!(f.find("Samantha said so").is_empty());
        assert_eq!(person_ids(f.find("Sam's bench is new")), vec!["sam"], "a possessive is still a mention");
        assert!(f.find("the Alex-style shed").is_empty(), "a hyphenated word is a longer word");
        assert_eq!(person_ids(f.find("Sam  Brown said")), vec!["sam"], "spacing inside a name is loose");
        assert_eq!(person_ids(f.find("Then Sam Browning arrived")), vec!["sam"], "a longer word falls back to the first name");
    }

    #[test]
    fn an_everyday_word_at_the_start_of_a_sentence_is_not_a_mention() {
        let f = finder(&[("will", "Will Park"), ("mark", "Mark Ode"), ("sam", "Sam Brown")]);
        assert!(f.find("Will you send it?").is_empty());
        assert!(f.find("Thanks. Mark the date.").is_empty());
        assert_eq!(person_ids(f.find("Ask Will about it")), vec!["will"], "mid-sentence it is a name");
        assert_eq!(person_ids(f.find("Will Park sent it")), vec!["will"], "the full name always counts");
        assert_eq!(person_ids(f.find("Sam said yes.")), vec!["sam"], "an ordinary name at the start still counts");
    }

    #[test]
    fn names_with_accents_match() {
        let f = finder(&[("zoe", "Zoë Hart"), ("jose", "José Ortega"), ("emile", "Émile Roux")]);
        assert_eq!(person_ids(f.find("Zoë and José agreed, then Émile left.")), vec!["zoe", "jose", "emile"]);
        assert!(f.find("the émile draft").is_empty(), "lower case is not a name");
    }

    #[test]
    fn a_shared_first_name_is_ambiguous_never_guessed() {
        let f = finder(&[("s1", "Sam Brown"), ("s2", "Sam Ortiz"), ("j", "Jo")]);
        assert_eq!(f.find("Ask Sam to order"), vec![NameTarget::Ambiguous(vec!["s1".into(), "s2".into()])]);
        assert_eq!(person_ids(f.find("Ask Sam Ortiz to order")), vec!["s2"]);
        assert!(f.find("Jo said").is_empty(), "two-letter names are too short to match alone");
        assert_eq!(f.owner("Sam"), None);
        assert_eq!(f.owner("Sam Ortiz"), Some("s2".into()));
    }

    #[test]
    fn owners_match_one_person_or_none() {
        let f = finder(&[("sam", "Sam Brown"), ("alex", "Alex Rivera")]);
        assert_eq!(f.owner("Sam"), Some("sam".into()));
        assert_eq!(f.owner("sam brown"), Some("sam".into()));
        assert_eq!(f.owner("Sam B."), Some("sam".into()));
        assert_eq!(f.owner("**Alex**"), Some("alex".into()));
        assert_eq!(f.owner("Sam Smith"), None, "another surname never claims Sam Brown's task");
        assert_eq!(f.owner("The treasurer"), None);
        assert_eq!(split_owners("Sam and Alex"), vec!["Sam", "Alex"]);
        assert_eq!(split_owners("Sam And Alex"), vec!["Sam", "Alex"]);
        assert_eq!(split_owners("Sam, Alex & Jo / Kim"), vec!["Sam", "Alex", "Jo", "Kim"]);
        assert_eq!(split_owners("Alexandra"), vec!["Alexandra"], "and inside a name is not a separator");
    }

    #[test]
    fn thousands_of_people_stay_quick() {
        let people: Vec<(String, String)> = (0..3000).map(|i| (format!("p{i}"), format!("Person{i} Surname{i}"))).collect();
        let started = std::time::Instant::now();
        let f = NameFinder::new(&people);
        let line = "Then Person1234 Surname1234 said the budget \u{2014} “fine” \u{2014} was agreed with Person77.";
        for _ in 0..2000 {
            assert_eq!(f.find(line).len(), 2);
        }
        assert!(started.elapsed().as_secs() < 5, "took {:?}", started.elapsed());
    }

    #[test]
    fn action_items_come_from_tables_with_an_owner_column() {
        let md = "# Pond benches\n\n## Action Items\n| **Owner** | Task | Due | Reference Transcript Segment | Segment Time stamp |\n| --- | --- | --- | --- | --- |\n| **Sam** | Order two benches | Friday | \"I'll order them\" | 01:20 |\n| Alex | Fix the tap | None noted | | 02:05 |\n| None noted in this section | | | | |\n\n## Decisions\n| Decision | Why |\n| --- | --- |\n| Buy benches | Old ones broke |\n";
        assert_eq!(
            action_items(md),
            vec![
                ActionItem { owner: "Sam".into(), task: "Order two benches".into(), due: Some("Friday".into()), time: Some("01:20".into()) },
                ActionItem { owner: "Alex".into(), task: "Fix the tap".into(), due: None, time: Some("02:05".into()) },
            ]
        );
        assert!(action_items("No tables here").is_empty());
        assert!(action_items("| Owner | Task |\n| --- | --- |").is_empty(), "a header alone has no items");
    }

    #[test]
    fn deliverables_and_planned_work_count_as_commitments() {
        let md = "| Deliverable | Owner | Due Date |\n| --- | --- | --- |\n| Draft the pond budget | Kim | 3 Dec |\n\n| Person | Owner | Planned Work |\n|---|---|---|\n| x | Alex | Paint the shed |";
        let items = action_items(md);
        assert_eq!(items.iter().map(|i| (i.owner.as_str(), i.task.as_str())).collect::<Vec<_>>(), vec![("Kim", "Draft the pond budget"), ("Alex", "Paint the shed")]);
        assert_eq!(items[0].due.as_deref(), Some("3 Dec"));
    }

    #[test]
    fn times_are_read_in_every_stored_form() {
        let want = parse_time("2026-11-30T19:12:20Z").unwrap();
        assert_eq!(parse_time("2026-11-30 19:12:20.123+00:00").unwrap().timestamp(), want.timestamp());
        assert_eq!(parse_time("2026-11-30 19:12:20").unwrap(), want);
        assert_eq!(parse_time("2026-11-30").unwrap(), parse_time("2026-11-30T00:00:00Z").unwrap());
        assert!(parse_time("yesterday").is_none());
    }

    async fn pool() -> SqlitePool {
        let pool = SqlitePoolOptions::new().max_connections(1).connect("sqlite::memory:").await.unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        pool
    }

    async fn meeting_at(pool: &SqlitePool, id: &str, at: &str, folder: Option<&str>) {
        if let Some(f) = folder {
            sqlx::query("INSERT OR IGNORE INTO folders (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)")
                .bind(f).bind(f).bind(at).bind(at).execute(pool).await.unwrap();
        }
        sqlx::query("INSERT INTO meetings (id, title, created_at, updated_at, folder_id) VALUES (?, ?, ?, ?, ?)")
            .bind(id).bind(format!("Meeting {id}")).bind(at).bind(at).bind(folder)
            .execute(pool).await.unwrap();
    }

    async fn meeting(pool: &SqlitePool, id: &str, day: &str, folder: Option<&str>) {
        meeting_at(pool, id, &format!("{day}T10:00:00Z"), folder).await;
    }

    async fn person(pool: &SqlitePool, id: &str, name: &str) {
        sqlx::query("INSERT INTO people (id, name, created_at, updated_at) VALUES (?, ?, '2026-01-01', '2026-01-01')")
            .bind(id).bind(name).execute(pool).await.unwrap();
    }

    async fn speaker(pool: &SqlitePool, meeting: &str, key: &str, person: Option<&str>) {
        sqlx::query("INSERT INTO meeting_speakers (id, meeting_id, speaker_key, person_id, created_at) VALUES (?, ?, ?, ?, '2026-01-01')")
            .bind(format!("{meeting}-{key}")).bind(meeting).bind(key).bind(person).execute(pool).await.unwrap();
    }

    async fn line(pool: &SqlitePool, id: &str, meeting: &str, start: f64, key: &str, text: &str) {
        sqlx::query("INSERT INTO transcripts (id, meeting_id, transcript, timestamp, audio_start_time, speaker) VALUES (?, ?, ?, '10:00', ?, ?)")
            .bind(id).bind(meeting).bind(text).bind(start).bind(key).execute(pool).await.unwrap();
    }

    async fn summary(pool: &SqlitePool, meeting: &str, markdown: &str) {
        let result = serde_json::json!({ "markdown": markdown }).to_string();
        sqlx::query("INSERT INTO summary_processes (meeting_id, status, created_at, updated_at, result) VALUES (?, 'completed', '2026-01-01', '2026-01-01', ?)")
            .bind(meeting).bind(result).execute(pool).await.unwrap();
    }

    /// A made-up garden club: Sam and Alex meet twice, Sam and Kim once, and Alex mentions Joanna,
    /// who was not there; one meeting has no named speakers.
    async fn garden_club() -> SqlitePool {
        let pool = pool().await;
        for (id, name) in [("sam", "Sam Brown"), ("alex", "Alex Rivera"), ("kim", "Kim Lee"), ("jo", "Joanna Diaz")] {
            person(&pool, id, name).await;
        }
        meeting(&pool, "m1", "2026-10-01", Some("club")).await;
        meeting(&pool, "m2", "2026-11-01", Some("club")).await;
        meeting(&pool, "m3", "2026-11-15", None).await;
        meeting(&pool, "m4", "2026-11-20", None).await;
        for (m, k, p) in [("m1", "S1", "sam"), ("m1", "S2", "alex"), ("m2", "S1", "sam"), ("m2", "S2", "alex"), ("m3", "S1", "sam"), ("m3", "S2", "kim")] {
            speaker(&pool, m, k, Some(p)).await;
        }
        speaker(&pool, "m4", "S1", None).await;
        line(&pool, "l1", "m1", 1.0, "S1", "Welcome to the pond committee.").await;
        line(&pool, "l2", "m2", 5.0, "S2", "Ask Joanna, she has the keys to the shed.").await;
        line(&pool, "l3", "m3", 3.0, "S2", "Sam Brown will order benches.").await;
        line(&pool, "l4", "m4", 2.0, "S1", "Nobody named here, but Joanna came by.").await;
        summary(&pool, "m2", "## Action Items\n| **Owner** | Task | Due |\n| --- | --- | --- |\n| Sam | Order two benches | Friday |\n| Joanna | Bring the shed keys | Monday |\n| The treasurer | Pay | |").await;
        pool
    }

    #[tokio::test]
    async fn the_map_links_people_who_met_and_who_mentioned_whom() {
        let pool = garden_club().await;
        let map = people_map(&pool, &MapFilter::default()).await.unwrap();
        assert_eq!(map.meetings_in_range, 4);
        assert_eq!(map.meetings_without_names, 1, "m4 has no named speaker");
        let link = |a: &str, b: &str, kind: LinkKind| map.links.iter().find(|l| l.a == a && l.b == b && l.kind == kind).map(|l| l.meeting_ids.clone());
        assert_eq!(link("alex", "sam", LinkKind::Met), Some(vec!["m2".into(), "m1".into()]), "newest first");
        assert_eq!(link("kim", "sam", LinkKind::Met), Some(vec!["m3".into()]));
        assert_eq!(link("alex", "jo", LinkKind::Mentioned), Some(vec!["m2".into()]));
        assert!(link("kim", "sam", LinkKind::Mentioned).is_none(), "a mention of someone in the room adds nothing");
        assert_eq!(map.links.len(), 3, "the unnamed speaker's mention of Joanna draws no line");
        let jo = map.people.iter().find(|p| p.id == "jo").unwrap();
        assert_eq!(jo.meetings, 0, "mentioned only");
        assert_eq!(map.people.iter().find(|p| p.id == "sam").unwrap().meetings, 3);
        assert_eq!(map.unmatched_owners, vec!["The treasurer".to_string()]);
        assert!(!map.lines_capped);
        assert!(map.me.is_none());
    }

    #[tokio::test]
    async fn filters_narrow_the_map() {
        let pool = garden_club().await;
        let club = people_map(&pool, &MapFilter { folder_id: Some("club".into()), ..Default::default() }).await.unwrap();
        assert_eq!(club.meetings_in_range, 2);
        assert!(club.people.iter().all(|p| p.id != "kim"));
        let november = people_map(&pool, &MapFilter { from: Some("2026-11-01".into()), to: Some("2026-11-30".into()), ..Default::default() }).await.unwrap();
        assert_eq!(november.meetings_in_range, 3);
        let twice = people_map(&pool, &MapFilter { min_shared: Some(2), include_mentions: Some(false), ..Default::default() }).await.unwrap();
        assert_eq!(twice.links.len(), 1);
        assert_eq!((twice.links[0].a.as_str(), twice.links[0].b.as_str()), ("alex", "sam"));
    }

    #[tokio::test]
    async fn the_date_filter_uses_the_instants_the_screen_sends() {
        // A meeting at 8 pm on 30 November five hours west of UTC is stored as 1 December, 01:00
        let pool = pool().await;
        meeting_at(&pool, "late", "2026-12-01 01:00:00+00:00", None).await;
        let local_30th = MapFilter { from: Some("2026-11-30T05:00:00Z".into()), to: Some("2026-12-01T05:00:00Z".into()), ..Default::default() };
        assert_eq!(people_map(&pool, &local_30th).await.unwrap().meetings_in_range, 1, "it belongs to the local 30th");
        let local_1st = MapFilter { from: Some("2026-12-01T05:00:00Z".into()), ..Default::default() };
        assert_eq!(people_map(&pool, &local_1st).await.unwrap().meetings_in_range, 0);
    }

    #[tokio::test]
    async fn an_ambiguous_name_with_one_of_them_in_the_room_is_not_counted() {
        let pool = pool().await;
        for (id, name) in [("s1", "Sam Brown"), ("s2", "Sam Ortiz"), ("kim", "Kim Lee")] {
            person(&pool, id, name).await;
        }
        meeting(&pool, "m1", "2026-11-01", None).await;
        speaker(&pool, "m1", "S1", Some("kim")).await;
        speaker(&pool, "m1", "S2", Some("s1")).await;
        line(&pool, "a", "m1", 1.0, "S1", "Thanks, Sam.").await;
        meeting(&pool, "m2", "2026-11-02", None).await;
        speaker(&pool, "m2", "S1", Some("kim")).await;
        line(&pool, "b", "m2", 1.0, "S1", "Ask Sam later.").await;
        let map = people_map(&pool, &MapFilter::default()).await.unwrap();
        assert_eq!(map.ambiguous_mentions, 1, "only m2, where neither Sam was there");
        assert_eq!(person_links(&pool, "s2").await.unwrap().ambiguous_mentions, 1);
    }

    #[tokio::test]
    async fn a_person_page_shows_who_they_meet_what_they_promised_and_where_they_were_mentioned() {
        let pool = garden_club().await;
        let sam = person_links(&pool, "sam").await.unwrap();
        assert_eq!(sam.meets_with.iter().map(|m| (m.person_id.as_str(), m.meetings)).collect::<Vec<_>>(), vec![("alex", 2), ("kim", 1)]);
        assert_eq!(sam.committed_to.len(), 1);
        assert_eq!(sam.committed_to[0].task, "Order two benches");
        assert_eq!(sam.committed_to[0].due.as_deref(), Some("Friday"));
        assert!(sam.mentioned_in.is_empty(), "Sam was in m3, where he was named");

        let jo = person_links(&pool, "jo").await.unwrap();
        assert_eq!(jo.committed_to.len(), 1, "Joanna owns the shed keys");
        assert_eq!(jo.mentioned_in.len(), 2, "by Alex in m2 and by an unnamed speaker in m4");
        assert_eq!(jo.mentioned_in.iter().find(|m| m.meeting_id == "m2").unwrap().speaker_name.as_deref(), Some("Alex Rivera"));
        assert_eq!(jo.mentioned_in.iter().find(|m| m.meeting_id == "m4").unwrap().speaker_name, None);
        assert!(!jo.lines_capped);
    }

    #[tokio::test]
    async fn a_deleted_meeting_leaves_nothing_behind() {
        let pool = garden_club().await;
        sqlx::query("DELETE FROM meetings WHERE id = 'm2'").execute(&pool).await.unwrap();
        let map = people_map(&pool, &MapFilter::default()).await.unwrap();
        assert!(map.links.iter().all(|l| !l.meeting_ids.contains(&"m2".to_string())));
        assert!(map.links.iter().all(|l| l.kind != LinkKind::Mentioned), "the mention lived in m2");
        let sam = person_links(&pool, "sam").await.unwrap();
        assert!(sam.committed_to.is_empty(), "its action items went with it");
        assert_eq!(sam.meets_with.iter().find(|m| m.person_id == "alex").unwrap().meetings, 1);
    }

    #[tokio::test]
    async fn one_person_at_most_is_me() {
        let pool = garden_club().await;
        set_me(&pool, Some("sam")).await.unwrap();
        set_me(&pool, Some("alex")).await.unwrap();
        let map = people_map(&pool, &MapFilter::default()).await.unwrap();
        assert_eq!(map.people.iter().filter(|p| p.is_me).map(|p| p.id.as_str()).collect::<Vec<_>>(), vec!["alex"]);
        assert_eq!(map.me.as_ref().map(|m| m.id.as_str()), Some("alex"));
        let outside = people_map(&pool, &MapFilter { folder_id: Some("nowhere".into()), ..Default::default() }).await.unwrap();
        assert_eq!(outside.me.map(|m| m.id), Some("alex".to_string()), "known even when not on this map");
        set_me(&pool, None).await.unwrap();
        assert!(people_map(&pool, &MapFilter::default()).await.unwrap().me.is_none());
        assert!(set_me(&pool, Some("nobody")).await.is_err());
    }
}
