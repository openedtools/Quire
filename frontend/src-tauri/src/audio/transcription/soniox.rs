//! Live transcription with Soniox (plan Q3, spec F-MOD-3). Only when the cloud switch is on and
//! Soniox is chosen under Transcription: the speech the voice detector finds is streamed to
//! Soniox over one WebSocket per recording, words come back as they are recognised (shown as the
//! live preview, PP6), and at the end of each line a "finalize" message returns its final words
//! with Soniox's speaker number. Silence is not sent. If Soniox fails, the line and the rest of
//! the recording are transcribed by the local model instead, so a meeting is never lost.
//! Nothing here runs, and no connection is made, while the cloud switch is off.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message};

use super::provider::{TranscriptResult, TranscriptionError, TranscriptionProvider};

pub const URL: &str = "wss://stt-rt.soniox.com/transcribe-websocket";
pub const MODEL: &str = "stt-rt-v6";
/// Credential store account for the key (scope, provider)
pub const KEY_SCOPE: &str = "transcript";
pub const KEY_PROVIDER: &str = "soniox";
/// The end-of-finalize marker Soniox sends as a final token
const FIN: &str = "<fin>";
/// How long a line waits for Soniox to finalize it before the local model takes over
const FINALIZE_TIMEOUT: Duration = Duration::from_secs(8);
/// Soniox ends a stream after 20 s without audio or a keepalive
const KEEPALIVE_EVERY: Duration = Duration::from_secs(8);

// ---------------------------------------------------------------------------
// Pure parts (tested)
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize, Clone, PartialEq)]
pub struct Token {
    pub text: String,
    #[serde(default)]
    pub is_final: bool,
    #[serde(default)]
    pub speaker: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
pub struct Reply {
    #[serde(default)]
    pub tokens: Vec<Token>,
    #[serde(default)]
    pub finished: bool,
    #[serde(default)]
    pub error_code: Option<u32>,
    #[serde(default)]
    pub error_type: Option<String>,
    #[serde(default)]
    pub error_message: Option<String>,
}

/// One finished line: its words and the speaker who said most of them.
#[derive(Debug, Clone, PartialEq)]
pub struct Line {
    pub text: String,
    pub speaker: Option<String>,
}

/// What Soniox has said so far: final words of the line in progress, the current guess for the
/// words after them (replaced by every reply), and lines a finalize has closed.
#[derive(Debug, Default)]
pub struct Tokens {
    finals: Vec<Token>,
    guess: String,
    closed: VecDeque<Line>,
}

impl Tokens {
    pub fn apply(&mut self, tokens: Vec<Token>) {
        self.guess.clear();
        for token in tokens {
            if !token.is_final {
                self.guess.push_str(&token.text);
            } else if token.text == FIN {
                let line = close_line(&std::mem::take(&mut self.finals));
                self.closed.push_back(line);
            } else {
                self.finals.push(token);
            }
        }
    }

    /// The line in progress as it stands, for the live preview.
    pub fn preview(&self) -> String {
        let mut text: String = self.finals.iter().map(|t| t.text.as_str()).collect();
        text.push_str(&self.guess);
        text.trim().to_string()
    }

    pub fn take_closed(&mut self) -> Option<Line> {
        self.closed.pop_front()
    }
}

/// Joins a line's final words; the speaker is the one with the most characters in it.
pub fn close_line(tokens: &[Token]) -> Line {
    let text: String = tokens.iter().map(|t| t.text.as_str()).collect();
    let mut chars: HashMap<&str, usize> = HashMap::new();
    let mut first_seen: Vec<&str> = Vec::new();
    for t in tokens {
        if let Some(s) = t.speaker.as_deref() {
            if !chars.contains_key(s) {
                first_seen.push(s);
            }
            *chars.entry(s).or_default() += t.text.trim().chars().count();
        }
    }
    let speaker = first_seen.iter().max_by_key(|s| (chars[*s], std::cmp::Reverse(first_seen.iter().position(|x| x == *s)))).map(|s| s.to_string());
    Line { text: text.trim().to_string(), speaker }
}

/// The part of a finished line not yet sent: everything after the samples already streamed for
/// its preview, when the line starts with exactly those samples. None when it does not, so the
/// caller resends the whole line instead of guessing.
pub fn unsent<'a>(sent: &[f32], line: &'a [f32]) -> Option<&'a [f32]> {
    if line.len() >= sent.len() {
        (line[..sent.len()] == *sent).then(|| &line[sent.len()..])
    } else {
        // The preview ran past the line's end (the voice detector keeps the open line a little
        // longer than the line it closes): everything is already sent
        (sent[..line.len()] == *line).then(|| &line[line.len()..])
    }
}

/// 16 kHz float samples as 16-bit little-endian PCM, what Soniox is told to expect.
pub fn pcm16(samples: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(samples.len() * 2);
    for s in samples {
        let v = (s.clamp(-1.0, 1.0) * i16::MAX as f32).round() as i16;
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

/// The first message of a stream. The key is not in it: it goes in the connection's header.
pub fn config_message(language: Option<&str>) -> String {
    let mut config = serde_json::json!({
        "model": MODEL,
        "audio_format": "pcm_s16le",
        "sample_rate": 16000,
        "num_channels": 1,
        "enable_speaker_diarization": true,
    });
    if let Some(lang) = language.map(str::trim).filter(|l| !l.is_empty() && *l != "auto" && *l != "auto-translate") {
        config["language_hints"] = serde_json::json!([lang]);
    }
    config.to_string()
}

/// "Speaker 3" from Soniox's "3", for the transcript's speaker list.
pub fn speaker_index(label: &str) -> Option<usize> {
    label.trim().parse::<usize>().ok().filter(|n| *n >= 1).map(|n| n - 1)
}

// ---------------------------------------------------------------------------
// Speaker labels of the current recording, applied when the meeting is saved
// ---------------------------------------------------------------------------

static LABELS: Mutex<Vec<(f64, String)>> = Mutex::new(Vec::new());

/// The open line last streamed (its start and preview generation), for the previews Soniox's
/// replies produce: a reply carries the line it was streamed for, not the one open when it arrives
static OPEN_LINE: Mutex<(f64, u64)> = Mutex::new((0.0, 0));

pub fn open_line() -> (f64, u64) {
    OPEN_LINE.lock().map(|s| *s).unwrap_or((0.0, 0))
}

pub fn reset_labels() {
    LABELS.lock().map(|mut l| l.clear()).ok();
    OPEN_LINE.lock().map(|mut s| *s = (0.0, 0)).ok();
}

pub fn record_label(audio_start_time: f64, speaker: String) {
    LABELS.lock().map(|mut l| l.push((audio_start_time, speaker))).ok();
}

/// The labels of the last Soniox recording. Kept until they are applied or the next recording
/// starts, so a meeting that finalizes meanwhile (an import) does not use them up.
pub fn labels() -> Vec<(f64, String)> {
    LABELS.lock().map(|l| l.clone()).unwrap_or_default()
}

pub fn clear_labels() {
    reset_labels();
}

/// Matches Soniox's speaker for each line to the saved lines by start time. Returns the
/// assignment for every line, or None when fewer than 80 % of the lines match (the labels belong
/// to another recording, or most lines were transcribed locally).
pub fn assign_labels(lines: &[(String, f64)], labels: &[(f64, String)]) -> Option<Vec<(String, Option<usize>)>> {
    if lines.is_empty() || labels.is_empty() {
        return None;
    }
    let mut matched = 0usize;
    let assignments: Vec<(String, Option<usize>)> = lines
        .iter()
        .map(|(id, start)| {
            let label = labels.iter().find(|(t, _)| (t - start).abs() < 0.005).and_then(|(_, s)| speaker_index(s));
            if label.is_some() {
                matched += 1;
            }
            (id.clone(), label)
        })
        .collect();
    (matched * 5 >= lines.len() * 4).then_some(assignments)
}

// ---------------------------------------------------------------------------
// The connection
// ---------------------------------------------------------------------------

/// Emits a live preview line for the open line (set by the engine, which has the app handle).
pub type PreviewSink = Arc<dyn Fn(String) + Send + Sync>;

struct Shared {
    tokens: Tokens,
    failed: Option<String>,
}

pub struct SonioxSession {
    out: mpsc::UnboundedSender<Message>,
    shared: Arc<Mutex<Shared>>,
    /// Samples of the open line already streamed for its preview
    sent: Mutex<Vec<f32>>,
}

impl SonioxSession {
    pub async fn connect(api_key: &str, language: Option<&str>, on_preview: PreviewSink) -> Result<Arc<Self>, String> {
        if !crate::cloud::cloud_allowed() {
            return Err(crate::cloud::SWITCH_OFF.to_string());
        }
        let mut request = URL.into_client_request().map_err(|e| e.to_string())?;
        request.headers_mut().insert(
            "Authorization",
            format!("Bearer {}", api_key.trim()).parse().map_err(|_| "The Soniox key has characters a key cannot have".to_string())?,
        );
        // net: cloud: streams speech to Soniox for live transcription; cloud switch on and Soniox chosen under Transcription
        let connected = tokio::time::timeout(Duration::from_secs(10), tokio_tungstenite::connect_async(request)).await;
        let (socket, _) = match connected {
            Ok(Ok(pair)) => pair,
            Ok(Err(e)) => return Err(describe_connect_error(&e)),
            Err(_) => return Err("Soniox did not answer within 10 seconds".to_string()),
        };
        let (mut sink, mut stream) = socket.split();
        sink.send(Message::Text(config_message(language))).await.map_err(|_| "Could not start the Soniox stream".to_string())?;

        let (out, mut outgoing) = mpsc::unbounded_channel::<Message>();
        let shared = Arc::new(Mutex::new(Shared { tokens: Tokens::default(), failed: None }));

        // Writer: audio and control messages, a keepalive when quiet, and the end of the stream
        // when the session is dropped (the channel closes)
        tokio::spawn(async move {
            loop {
                match tokio::time::timeout(KEEPALIVE_EVERY, outgoing.recv()).await {
                    Ok(Some(message)) => {
                        if sink.send(message).await.is_err() {
                            break;
                        }
                    }
                    Ok(None) => {
                        // An empty text message ends a Soniox stream
                        let _ = sink.send(Message::Text(String::new())).await;
                        let _ = sink.close().await;
                        break;
                    }
                    Err(_) => {
                        if sink.send(Message::Text(r#"{"type":"keepalive"}"#.to_string())).await.is_err() {
                            break;
                        }
                    }
                }
            }
        });

        // Reader: tokens into the shared state, the open line to the preview
        let reader_shared = shared.clone();
        tokio::spawn(async move {
            while let Some(message) = stream.next().await {
                let text = match message {
                    Ok(Message::Text(text)) => text,
                    Ok(Message::Close(_)) | Err(_) => break,
                    Ok(_) => continue,
                };
                let Ok(reply) = serde_json::from_str::<Reply>(&text) else { continue };
                let mut state = match reader_shared.lock() {
                    Ok(s) => s,
                    Err(_) => break,
                };
                if reply.error_code.is_some() || reply.error_type.is_some() {
                    // The message names the problem; it carries no audio or transcript
                    state.failed = Some(format!(
                        "Soniox stopped the stream ({})",
                        reply.error_type.or(reply.error_message).unwrap_or_else(|| "error".to_string())
                    ));
                    break;
                }
                state.tokens.apply(reply.tokens);
                let preview = state.tokens.preview();
                drop(state);
                if !preview.is_empty() {
                    on_preview(preview);
                }
                if reply.finished {
                    break;
                }
            }
            if let Ok(mut state) = reader_shared.lock() {
                state.failed.get_or_insert_with(|| "The connection to Soniox closed".to_string());
            }
        });

        Ok(Arc::new(Self { out, shared, sent: Mutex::new(Vec::new()) }))
    }

    fn failure(&self) -> Option<String> {
        self.shared.lock().ok().and_then(|s| s.failed.clone())
    }

    fn send_audio(&self, samples: &[f32]) -> Result<(), String> {
        // Soniox takes up to about 2 MB a message; 30 s of audio is about 1 MB
        for chunk in samples.chunks(16_000 * 30) {
            self.out.send(Message::Binary(pcm16(chunk))).map_err(|_| "The connection to Soniox closed".to_string())?;
        }
        Ok(())
    }

    /// Streams the new part of the open line; Soniox's words come back through the preview sink.
    pub fn stream_open_line(&self, samples: &[f32]) -> Result<(), String> {
        if let Some(why) = self.failure() {
            return Err(why);
        }
        let mut sent = self.sent.lock().map_err(|_| "Soniox state is unavailable".to_string())?;
        match unsent(&sent, samples) {
            Some(rest) if !rest.is_empty() => {
                self.send_audio(rest)?;
                sent.extend_from_slice(rest);
            }
            Some(_) => {}
            // A different line (the last one closed without a final, or the start moved): its
            // audio is already in the stream and is closed with the next final
            None => {
                self.send_audio(samples)?;
                *sent = samples.to_vec();
            }
        }
        Ok(())
    }

    /// Sends what is left of a finished line, finalizes it and returns its words and speaker.
    pub async fn finish_line(&self, samples: &[f32]) -> Result<Line, String> {
        if let Some(why) = self.failure() {
            return Err(why);
        }
        let resend_whole = {
            let mut sent = self.sent.lock().map_err(|_| "Soniox state is unavailable".to_string())?;
            let resend = match unsent(&sent, samples) {
                Some(rest) => {
                    self.send_audio(rest)?;
                    false
                }
                None => !sent.is_empty(),
            };
            sent.clear();
            resend
        };
        if resend_whole {
            // What was streamed is not the start of this line: close it and drop its words, then
            // send the whole line so its text matches its audio exactly
            self.finalize_and_wait().await?;
            self.send_audio(samples)?;
        } else if samples.is_empty() {
            return Ok(Line { text: String::new(), speaker: None });
        }
        self.finalize_and_wait().await
    }

    async fn finalize_and_wait(&self) -> Result<Line, String> {
        self.out
            .send(Message::Text(r#"{"type":"finalize"}"#.to_string()))
            .map_err(|_| "The connection to Soniox closed".to_string())?;
        let deadline = tokio::time::Instant::now() + FINALIZE_TIMEOUT;
        loop {
            {
                let mut state = self.shared.lock().map_err(|_| "Soniox state is unavailable".to_string())?;
                if let Some(line) = state.tokens.take_closed() {
                    return Ok(line);
                }
                if let Some(why) = state.failed.clone() {
                    return Err(why);
                }
            }
            if tokio::time::Instant::now() >= deadline {
                return Err("Soniox did not finish the line in time".to_string());
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
    }
}

fn describe_connect_error(e: &tokio_tungstenite::tungstenite::Error) -> String {
    use tokio_tungstenite::tungstenite::Error;
    match e {
        Error::Http(response) if response.status().as_u16() == 401 || response.status().as_u16() == 403 => {
            "Soniox did not accept the key".to_string()
        }
        Error::Http(response) => format!("Soniox refused the connection ({})", response.status().as_u16()),
        _ => "Could not reach Soniox".to_string(),
    }
}

// ---------------------------------------------------------------------------
// As a transcription provider, with the local model as fallback
// ---------------------------------------------------------------------------

/// Transcribes a line on this computer when Soniox cannot (set by the engine).
pub type LocalFallback = Arc<dyn Fn(Vec<f32>) -> futures_util::future::BoxFuture<'static, Result<String, String>> + Send + Sync>;

pub struct SonioxProvider {
    /// Dropped on giving up, which closes the stream (no keepalives, no further billing)
    session: Mutex<Option<Arc<SonioxSession>>>,
    gave_up: Mutex<Option<String>>,
    notice: Mutex<Option<String>>,
    local: LocalFallback,
}

impl SonioxProvider {
    pub fn new(session: Arc<SonioxSession>, local: LocalFallback) -> Self {
        Self { session: Mutex::new(Some(session)), gave_up: Mutex::new(None), notice: Mutex::new(None), local }
    }

    /// Soniox could not be reached at the start: the whole recording is local, said once.
    pub fn local_only(why: String, local: LocalFallback) -> Self {
        let notice = format!("{why}. This recording is transcribed on this computer instead.");
        Self { session: Mutex::new(None), gave_up: Mutex::new(Some(why)), notice: Mutex::new(Some(notice)), local }
    }

    /// The open session, unless Soniox was given up or the cloud switch was turned off since
    /// the recording started (then the stream closes at once).
    fn active(&self) -> Option<Arc<SonioxSession>> {
        if !crate::cloud::cloud_allowed() {
            self.give_up("Sending data to cloud services was turned off".to_string());
            return None;
        }
        self.session.lock().ok().and_then(|s| s.clone())
    }

    fn give_up(&self, why: String) {
        // Dropping the session ends the stream
        let closed = self.session.lock().ok().and_then(|mut s| s.take()).is_some();
        if closed {
            log::warn!("Soniox: {}; the rest of this recording is transcribed on this computer", why);
        }
        if let Ok(mut g) = self.gave_up.lock() {
            if g.is_none() {
                *g = Some(why.clone());
                if let Ok(mut n) = self.notice.lock() {
                    *n = Some(format!("{why}. The rest of this recording is transcribed on this computer."));
                }
            }
        }
    }

    /// Streams the open line for the live preview; quiet when Soniox is not in use.
    pub fn preview(&self, start_secs: f64, generation: u64, samples: &[f32]) {
        OPEN_LINE.lock().map(|mut s| *s = (start_secs, generation)).ok();
        if let Some(session) = self.active() {
            if let Err(why) = session.stream_open_line(samples) {
                self.give_up(why);
            }
        }
    }

    /// A message for the person, once, when Soniox stopped being used.
    pub fn take_notice(&self) -> Option<String> {
        self.notice.lock().ok().and_then(|mut n| n.take())
    }
}

#[async_trait]
impl TranscriptionProvider for SonioxProvider {
    async fn transcribe(&self, audio: Vec<f32>, _language: Option<String>) -> Result<TranscriptResult, TranscriptionError> {
        if let Some(session) = self.active() {
            match session.finish_line(&audio).await {
                Ok(line) => {
                    return Ok(TranscriptResult { text: line.text, confidence: None, is_partial: false, speaker: line.speaker });
                }
                Err(why) => self.give_up(why),
            }
        }
        let text = (self.local)(audio).await.map_err(TranscriptionError::EngineFailed)?;
        Ok(TranscriptResult { text, confidence: None, is_partial: false, speaker: None })
    }

    async fn is_model_loaded(&self) -> bool {
        true
    }

    async fn get_current_model(&self) -> Option<String> {
        Some(MODEL.to_string())
    }

    fn provider_name(&self) -> &'static str {
        "Soniox"
    }
}

// ---------------------------------------------------------------------------
// The key, for the settings screen. The key itself never goes back to the window.
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn api_soniox_key_saved() -> Result<bool, String> {
    crate::secrets::get_async(crate::secrets::account(KEY_SCOPE, KEY_PROVIDER))
        .await
        .map(|k| k.is_some_and(|k| !k.trim().is_empty()))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn api_soniox_save_key(key: String) -> Result<(), String> {
    let key = key.trim().to_string();
    if key.is_empty() {
        return Err("Type a Soniox key first".to_string());
    }
    crate::secrets::set_async(crate::secrets::account(KEY_SCOPE, KEY_PROVIDER), key).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn api_soniox_remove_key() -> Result<(), String> {
    crate::secrets::delete_async(crate::secrets::account(KEY_SCOPE, KEY_PROVIDER)).await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(text: &str, is_final: bool, speaker: Option<&str>) -> Token {
        Token { text: text.to_string(), is_final, speaker: speaker.map(str::to_string) }
    }

    #[test]
    fn guesses_are_replaced_finals_kept_and_fin_closes_the_line() {
        let mut tokens = Tokens::default();
        tokens.apply(vec![t("Hel", false, Some("1"))]);
        assert_eq!(tokens.preview(), "Hel");
        tokens.apply(vec![t("Hello", true, Some("1")), t(" wor", false, Some("1"))]);
        assert_eq!(tokens.preview(), "Hello wor");
        tokens.apply(vec![t(" world.", true, Some("1")), t(FIN, true, None)]);
        assert_eq!(tokens.preview(), "");
        assert_eq!(tokens.take_closed(), Some(Line { text: "Hello world.".into(), speaker: Some("1".into()) }));
        assert_eq!(tokens.take_closed(), None);
    }

    #[test]
    fn a_line_belongs_to_the_speaker_with_the_most_words_ties_to_the_first() {
        let line = close_line(&[t("Yes", true, Some("2")), t(" I think we should go ahead", true, Some("1"))]);
        assert_eq!(line.speaker.as_deref(), Some("1"));
        let tie = close_line(&[t("Ok", true, Some("2")), t(" ok", true, Some("1"))]);
        assert_eq!(tie.speaker.as_deref(), Some("2"));
        assert_eq!(close_line(&[t("Hi", true, None)]).speaker, None);
    }

    #[test]
    fn only_the_unsent_rest_of_a_line_is_sent_when_it_starts_with_what_was_sent() {
        let line = [0.1, 0.2, 0.3, 0.4];
        assert_eq!(unsent(&[0.1, 0.2], &line), Some(&line[2..]));
        assert_eq!(unsent(&[], &line), Some(&line[..]));
        assert_eq!(unsent(&[0.2], &line), None);
        // A preview that ran past the line's end: nothing more to send
        assert_eq!(unsent(&[0.1, 0.2, 0.3, 0.4, 0.5], &line), Some(&line[4..]));
        assert_eq!(unsent(&[0.1, 0.9, 0.3, 0.4, 0.5], &line), None);
    }

    #[test]
    fn audio_is_16_bit_little_endian_and_clipped() {
        assert_eq!(pcm16(&[0.0, 1.0, -1.0, 2.0]), vec![0, 0, 0xff, 0x7f, 0x01, 0x80, 0xff, 0x7f]);
    }

    #[test]
    fn the_config_asks_for_speakers_and_carries_no_key() {
        let c: serde_json::Value = serde_json::from_str(&config_message(Some("de"))).unwrap();
        assert_eq!(c["model"], MODEL);
        assert_eq!(c["audio_format"], "pcm_s16le");
        assert_eq!(c["sample_rate"], 16000);
        assert_eq!(c["enable_speaker_diarization"], true);
        assert_eq!(c["language_hints"], serde_json::json!(["de"]));
        assert!(c.get("api_key").is_none());
        let auto: serde_json::Value = serde_json::from_str(&config_message(Some("auto"))).unwrap();
        assert!(auto.get("language_hints").is_none());
    }

    #[test]
    fn labels_apply_only_when_most_lines_match_by_start_time() {
        let lines: Vec<(String, f64)> = (0..5).map(|i| (format!("l{i}"), i as f64 * 3.0)).collect();
        let labels: Vec<(f64, String)> = vec![(0.0, "1".into()), (3.0, "2".into()), (6.0, "1".into()), (9.0, "2".into())];
        let assigned = assign_labels(&lines, &labels).expect("4 of 5 match");
        assert_eq!(assigned[0], ("l0".to_string(), Some(0)));
        assert_eq!(assigned[1], ("l1".to_string(), Some(1)));
        assert_eq!(assigned[4], ("l4".to_string(), None));
        assert!(assign_labels(&lines, &labels[..3]).is_none());
        assert!(assign_labels(&[], &labels).is_none());
    }

    #[test]
    fn replies_and_errors_parse() {
        let r: Reply = serde_json::from_str(r#"{"tokens":[{"text":"Hi","start_ms":0,"end_ms":200,"confidence":0.9,"is_final":true,"speaker":"1"}],"final_audio_proc_ms":200,"total_audio_proc_ms":400}"#).unwrap();
        assert_eq!(r.tokens, vec![t("Hi", true, Some("1"))]);
        let e: Reply = serde_json::from_str(r#"{"tokens":[],"error_code":401,"error_type":"unauthenticated","error_message":"Invalid API key"}"#).unwrap();
        assert_eq!(e.error_code, Some(401));
    }

    #[test]
    fn soniox_speaker_numbers_start_at_one() {
        assert_eq!(speaker_index("1"), Some(0));
        assert_eq!(speaker_index("12"), Some(11));
        assert_eq!(speaker_index("0"), None);
        assert_eq!(speaker_index("x"), None);
    }
}
