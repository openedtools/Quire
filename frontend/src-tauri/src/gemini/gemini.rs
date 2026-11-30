//! Gemini model list (plan Q1, spec F-MOD-4). Gemini is reached through Google's OpenAI-compatible
//! endpoint, so summaries and Ask reuse the OpenAI-style client; only the list of models lives here.

use serde::{Deserialize, Serialize};
use std::sync::RwLock;
use std::time::{Duration, Instant};
use tauri::command;

/// Google's OpenAI-compatible base address
pub const BASE_URL: &str = "https://generativelanguage.googleapis.com/v1beta/openai";

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub struct GeminiModel {
    pub id: String,
}

#[derive(Debug, Deserialize)]
struct ApiModel {
    id: String,
}

#[derive(Debug, Deserialize)]
struct ApiResponse {
    data: Vec<ApiModel>,
}

struct CacheEntry {
    models: Vec<GeminiModel>,
    fetched_at: Instant,
}

static MODELS_CACHE: RwLock<Option<CacheEntry>> = RwLock::new(None);
const CACHE_TTL_SECS: u64 = 300;

/// Shown when the list cannot be fetched (no key, the cloud switch off, or an error)
pub const FALLBACK_MODELS: &[&str] = &["gemini-2.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.5-flash-lite"];

fn fallback() -> Vec<GeminiModel> {
    FALLBACK_MODELS.iter().map(|id| GeminiModel { id: id.to_string() }).collect()
}

/// The list names models "models/gemini-..."; requests take the bare name.
pub fn bare_id(id: &str) -> &str {
    id.strip_prefix("models/").unwrap_or(id)
}

/// Text chat models only: no embedding, speech, image or live-audio models.
pub fn is_chat_model(id: &str) -> bool {
    let id = bare_id(id).to_lowercase();
    id.starts_with("gemini")
        && !["embed", "tts", "image", "live", "audio", "aqa", "robotics", "computer-use"].iter().any(|w| id.contains(w))
}

fn chat_models(data: Vec<ApiModel>) -> Vec<GeminiModel> {
    let mut models: Vec<GeminiModel> = data
        .into_iter()
        .filter(|m| is_chat_model(&m.id))
        .map(|m| GeminiModel { id: bare_id(&m.id).to_string() })
        .collect();
    models.sort_by(|a, b| a.id.cmp(&b.id));
    models.dedup();
    models
}

#[command]
pub async fn get_gemini_models(api_key: Option<String>) -> Result<Vec<GeminiModel>, String> {
    // Cloud model lists need the cloud switch (spec F-MOD-5); otherwise the built-in list
    if !crate::cloud::cloud_allowed() {
        return Ok(fallback());
    }
    let api_key = match api_key.filter(|k| !k.trim().is_empty()) {
        Some(key) => Some(key),
        None => crate::secrets::get_async(crate::secrets::account("summary", "gemini")).await.ok().flatten(),
    };
    let Some(api_key) = api_key.map(|k| k.trim().to_string()).filter(|k| !k.is_empty()) else {
        return Ok(fallback());
    };
    if let Ok(cache) = MODELS_CACHE.read() {
        if let Some(entry) = cache.as_ref() {
            if entry.fetched_at.elapsed() < Duration::from_secs(CACHE_TTL_SECS) {
                return Ok(entry.models.clone());
            }
        }
    }
    // net: cloud: lists Gemini models; cloud switch on and a saved key
    let response = match reqwest::Client::new()
        .get(format!("{}/models", BASE_URL))
        .header("Authorization", format!("Bearer {}", api_key))
        .timeout(Duration::from_secs(5))
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            log::warn!("Gemini model list returned status {}; using the built-in list", r.status());
            return Ok(fallback());
        }
        Err(_) => {
            log::warn!("Gemini model list could not be fetched; using the built-in list");
            return Ok(fallback());
        }
    };
    let models = match response.json::<ApiResponse>().await {
        Ok(body) => chat_models(body.data),
        Err(_) => return Ok(fallback()),
    };
    if models.is_empty() {
        return Ok(fallback());
    }
    if let Ok(mut cache) = MODELS_CACHE.write() {
        *cache = Some(CacheEntry { models: models.clone(), fetched_at: Instant::now() });
    }
    Ok(models)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_text_models_and_strips_the_prefix() {
        let data = ["models/gemini-2.5-flash-lite", "models/text-embedding-004", "models/gemini-2.5-flash-preview-tts",
            "models/gemini-2.0-flash-live-001", "models/imagen-3.0", "models/gemini-3.1-flash-lite", "gemini-2.5-flash-lite"]
            .iter()
            .map(|id| ApiModel { id: id.to_string() })
            .collect();
        let ids: Vec<String> = chat_models(data).into_iter().map(|m| m.id).collect();
        assert_eq!(ids, vec!["gemini-2.5-flash-lite", "gemini-3.1-flash-lite"]);
    }

    #[test]
    fn fallback_models_are_chat_models() {
        assert!(FALLBACK_MODELS.iter().all(|id| is_chat_model(id)));
    }

    #[test]
    fn summaries_go_to_googles_openai_compatible_endpoint_with_a_bearer_key() {
        use crate::summary::llm_client::{provider_endpoint_with, LLMProvider};
        let (url, headers) = provider_endpoint_with(&LLMProvider::Gemini, "k", None, None, true).unwrap();
        assert_eq!(url, "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
        assert_eq!(headers.get("authorization").unwrap(), "Bearer k");
        assert!(provider_endpoint_with(&LLMProvider::Gemini, "k", None, None, false).is_err());
        assert_eq!(LLMProvider::from_str("gemini").unwrap(), LLMProvider::Gemini);
    }
}
