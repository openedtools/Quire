//! Live words as they are spoken (plan PP6).
//!
//! While someone is speaking, the pipeline offers the open line's audio so far about once a
//! second. The worker transcribes it only when no final line is waiting, and emits it as
//! `transcript-preview`. Only the newest offer is kept. When the line closes the generation moves
//! on, so a preview that finishes late for a line that has already closed is dropped and never
//! shows after its final line. Previews are never saved.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::Notify;

/// Sample rate of the audio the pipeline hands over
pub const SAMPLE_RATE: usize = 16_000;
/// No preview until the open line holds this much audio
pub const MIN_PREVIEW_SAMPLES: usize = SAMPLE_RATE * 8 / 10;
/// Offer again once the line has grown by this much
pub const PREVIEW_STEP_SAMPLES: usize = SAMPLE_RATE * 7 / 10;

#[derive(Debug, Clone, PartialEq)]
pub struct PreviewRequest {
    pub generation: u64,
    /// Seconds from the start of the recording
    pub start_secs: f64,
    pub samples: Vec<f32>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct PreviewUpdate {
    pub text: String,
    pub audio_start_time: f64,
    pub generation: u64,
}

static ENABLED: AtomicBool = AtomicBool::new(true);
static GENERATION: AtomicU64 = AtomicU64::new(0);
static SLOT: Mutex<Option<PreviewRequest>> = Mutex::new(None);
static WAKE: LazyLock<Notify> = LazyLock::new(Notify::new);
/// When the last preview finished and how long it took
static LAST_RUN: Mutex<Option<(Instant, Duration)>> = Mutex::new(None);

/// A preview already running cannot be stopped, so a final line can wait for it. To keep that
/// rare on a slow engine, the next preview waits twice as long as the last one took: previews
/// then use at most about a third of the engine's time.
pub fn room_after(since_last: Duration, last_took: Duration) -> bool {
    since_last >= last_took * 2
}

pub fn engine_has_room() -> bool {
    LAST_RUN.lock().ok().and_then(|l| *l).map_or(true, |(at, took)| room_after(at.elapsed(), took))
}

pub fn took(duration: Duration) {
    if let Ok(mut last) = LAST_RUN.lock() {
        *last = Some((Instant::now(), duration));
    }
}

/// "Show words as they are spoken", read when a recording starts.
pub fn set_enabled(on: bool) {
    ENABLED.store(on, Ordering::SeqCst);
}

pub fn enabled() -> bool {
    ENABLED.load(Ordering::SeqCst)
}

/// A new recording: nothing pending.
pub fn reset() {
    GENERATION.fetch_add(1, Ordering::SeqCst);
    SHOWN.lock().map(|mut s| s.clear()).ok();
    LAST_RUN.lock().map(|mut l| *l = None).ok();
    SLOT.lock().map(|mut s| *s = None).ok();
}

/// The last draft shown for each recent line, by the time its line starts: when a finished piece
/// comes back empty or fails, its words are kept from here, so words the person saw are never
/// lost (the owner's report, 2026-12-01).
static SHOWN: Mutex<std::collections::VecDeque<(f64, String)>> = Mutex::new(std::collections::VecDeque::new());
const SHOWN_KEPT: usize = 16;

/// A draft was shown for the line starting at `start_secs`.
pub fn shown(start_secs: f64, text: &str) {
    if text.trim().is_empty() {
        return;
    }
    if let Ok(mut shown) = SHOWN.lock() {
        shown.retain(|(start, _)| (start - start_secs).abs() > 0.01);
        shown.push_back((start_secs, text.trim().to_string()));
        while shown.len() > SHOWN_KEPT {
            shown.pop_front();
        }
    }
}

/// The draft shown for the piece starting at `start_secs` and lasting `duration_secs`, taken so it
/// is used once. A draft belongs to a piece when it started within it.
pub fn take_shown(start_secs: f64, duration_secs: f64) -> Option<String> {
    let mut shown = SHOWN.lock().ok()?;
    let i = shown.iter().rposition(|(start, _)| *start >= start_secs - 0.05 && *start < start_secs + duration_secs.max(0.1))?;
    shown.remove(i).map(|(_, text)| text)
}

/// The open line closed (or was cut): earlier previews are out of date.
pub fn line_closed() {
    GENERATION.fetch_add(1, Ordering::SeqCst);
    SLOT.lock().map(|mut s| *s = None).ok();
}

/// Whether to offer the open line again: long enough, and grown since the last offer.
pub fn should_offer(open_samples: usize, last_offered: usize) -> bool {
    open_samples >= MIN_PREVIEW_SAMPLES && open_samples >= last_offered + PREVIEW_STEP_SAMPLES
}

/// Offer the open line's audio so far. Replaces any offer not yet taken.
pub fn offer(start_secs: f64, samples: Vec<f32>) {
    if !enabled() {
        return;
    }
    let request = PreviewRequest { generation: GENERATION.load(Ordering::SeqCst), start_secs, samples };
    if let Ok(mut slot) = SLOT.lock() {
        *slot = Some(request);
    }
    WAKE.notify_one();
}

/// The newest offer, if any.
pub fn take() -> Option<PreviewRequest> {
    SLOT.lock().ok().and_then(|mut s| s.take())
}

/// Still the same open line?
pub fn is_current(generation: u64) -> bool {
    GENERATION.load(Ordering::SeqCst) == generation
}

/// Resolves when an offer is waiting.
pub async fn wait() {
    WAKE.notified().await
}

#[cfg(test)]
mod tests {
    use super::*;

    // The slot is global; one test drives it start to finish so tests cannot interleave.
    #[test]
    fn the_slot_keeps_only_the_newest_offer_and_closing_a_line_drops_it() {
        set_enabled(true);
        reset();
        offer(1.0, vec![0.1; 10]);
        offer(1.0, vec![0.2; 20]);
        let newest = take().expect("an offer");
        assert_eq!(newest.samples.len(), 20, "only the newest offer is kept");
        assert!(take().is_none(), "taking empties the slot");
        assert!(is_current(newest.generation));

        line_closed();
        assert!(!is_current(newest.generation), "a preview for a closed line is out of date");
        offer(5.0, vec![0.3; 5]);
        line_closed();
        assert!(take().is_none(), "closing a line drops its pending offer");

        set_enabled(false);
        offer(6.0, vec![0.4; 5]);
        assert!(take().is_none(), "nothing is offered when the setting is off");
        set_enabled(true);
    }

    #[test]
    fn a_slow_engine_previews_less_often() {
        let took = Duration::from_millis(900);
        assert!(!room_after(Duration::from_millis(1000), took));
        assert!(room_after(Duration::from_millis(1800), took));
        assert!(room_after(Duration::from_millis(100), Duration::from_millis(40)), "a fast engine is barely held back");
    }

    #[test]
    fn offers_start_after_a_short_wait_and_then_come_about_every_second() {
        assert!(!should_offer(MIN_PREVIEW_SAMPLES - 1, 0));
        assert!(should_offer(MIN_PREVIEW_SAMPLES, 0));
        assert!(!should_offer(MIN_PREVIEW_SAMPLES + 100, MIN_PREVIEW_SAMPLES));
        assert!(should_offer(MIN_PREVIEW_SAMPLES + PREVIEW_STEP_SAMPLES, MIN_PREVIEW_SAMPLES));
    }
}
