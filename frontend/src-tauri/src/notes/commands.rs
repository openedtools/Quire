use super::models::UserNotes;
use crate::database::repositories::user_notes::{UserNotesError, UserNotesRepository};
use crate::state::AppState;
use log::error as log_error;

fn ui_error(context: &str, e: UserNotesError) -> String {
    if matches!(e, UserNotesError::Db(_)) {
        log_error!("{}: {}", context, e);
    }
    e.to_string()
}

/// The notes for a meeting, or None when there are none.
#[tauri::command]
pub async fn api_get_user_notes(
    state: tauri::State<'_, AppState>,
    meeting_id: String,
) -> Result<Option<UserNotes>, String> {
    UserNotesRepository::get(state.db_manager.pool(), &meeting_id)
        .await
        .map_err(|e| ui_error("api_get_user_notes", e))
}

/// Save the notes for a meeting. Empty notes remove the row. Returns what is stored now.
#[tauri::command]
pub async fn api_save_user_notes(
    state: tauri::State<'_, AppState>,
    meeting_id: String,
    body_blocks: String,
    body_markdown: String,
) -> Result<Option<UserNotes>, String> {
    let pool = state.db_manager.pool();
    let saved = UserNotesRepository::save(pool, &meeting_id, &body_blocks, &body_markdown)
        .await
        .map_err(|e| ui_error("api_save_user_notes", e))?;
    crate::markdown_export::schedule(pool, &meeting_id, crate::markdown_export::NOTES_DELAY);
    Ok(saved)
}

/// Image types My notes accepts (spec F-NOTE-4).
const NOTE_IMAGE_TYPES: [&str; 5] = ["png", "jpg", "jpeg", "gif", "webp"];
/// The largest image kept, so one paste cannot fill the disk by accident.
const NOTE_IMAGE_MAX_BYTES: usize = 20 * 1024 * 1024;

/// Save an image added to My notes beside the database, in the app's data folder, and return its
/// full path so the editor can show it. The file name the person had is not kept: the name is a
/// random id, so nothing about the image's origin is written into the path.
#[tauri::command]
pub async fn api_save_note_image(
    note_key: String,
    file_name: String,
    bytes: Vec<u8>,
) -> Result<String, String> {
    let ext = std::path::Path::new(&file_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .filter(|e| NOTE_IMAGE_TYPES.contains(&e.as_str()))
        .ok_or_else(|| "Use a PNG, JPEG, GIF or WebP image".to_string())?;
    if bytes.is_empty() || bytes.len() > NOTE_IMAGE_MAX_BYTES {
        return Err("That image is empty or larger than 20 MB".to_string());
    }
    // The key names a folder: keep only the characters an id uses
    let key: String = note_key
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if key.is_empty() {
        return Err("No meeting to add the image to".to_string());
    }
    let root = crate::paths::app_data_dir().ok_or_else(|| "No app data folder".to_string())?;
    let dir = root.join("note-images").join(&key);
    tokio::fs::create_dir_all(&dir).await.map_err(|e| e.to_string())?;
    let path = dir.join(format!("{}.{}", uuid::Uuid::new_v4(), ext));
    tokio::fs::write(&path, &bytes).await.map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod note_image_tests {
    use super::*;

    #[tokio::test]
    async fn refuses_other_file_types_and_empty_or_huge_images() {
        assert!(api_save_note_image("m1".into(), "notes.txt".into(), vec![1]).await.is_err());
        assert!(api_save_note_image("m1".into(), "x.png".into(), vec![]).await.is_err());
        assert!(api_save_note_image("m1".into(), "x.png".into(), vec![0; NOTE_IMAGE_MAX_BYTES + 1]).await.is_err());
        assert!(api_save_note_image("!!!".into(), "x.png".into(), vec![1]).await.is_err());
    }
}
