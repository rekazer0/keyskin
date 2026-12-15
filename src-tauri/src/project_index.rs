use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::Manager;

const PROJECT_INDEX_FILE: &str = "project-index.json";
const PROJECT_INDEX_VERSION: u32 = 1;
const DEFAULT_RETENTION_LIMIT: u32 = 27;

static PROJECT_INDEX_LOCK: Mutex<()> = Mutex::new(());

fn default_version() -> u32 {
    PROJECT_INDEX_VERSION
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectIndexEntry {
    pub path: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_name: Option<String>,
    pub at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct ProjectIndexStore {
    #[serde(default = "default_version")]
    version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    retention_limit: Option<u32>,
    #[serde(default)]
    entries: Vec<ProjectIndexEntry>,
}

impl Default for ProjectIndexStore {
    fn default() -> Self {
        Self {
            version: PROJECT_INDEX_VERSION,
            retention_limit: None,
            entries: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectIndexState {
    pub entries: Vec<ProjectIndexEntry>,
    pub retention_limit: Option<u32>,
    pub path: String,
}

fn non_empty(value: Option<String>) -> Option<String> {
    value.filter(|text| !text.trim().is_empty())
}

fn normalize_entry(entry: ProjectIndexEntry) -> Option<ProjectIndexEntry> {
    if entry.path.trim().is_empty() || entry.name.trim().is_empty() {
        return None;
    }
    Some(ProjectIndexEntry {
        path: entry.path,
        name: entry.name,
        project_name: non_empty(entry.project_name),
        at: entry.at,
        source: non_empty(entry.source),
    })
}

fn project_index_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?
        .join(PROJECT_INDEX_FILE))
}

fn read_store_path(path: &Path) -> Result<ProjectIndexStore, String> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == ErrorKind::NotFound => {
            return Ok(ProjectIndexStore::default())
        }
        Err(error) => return Err(error.to_string()),
    };
    let mut store: ProjectIndexStore =
        serde_json::from_slice(&bytes).map_err(|error| format!("项目索引文件无效：{error}"))?;
    store.version = PROJECT_INDEX_VERSION;
    store.entries = store
        .entries
        .into_iter()
        .filter_map(normalize_entry)
        .collect();
    Ok(store)
}

fn trim_entries(entries: &mut Vec<ProjectIndexEntry>, limit: u32) -> bool {
    if limit > 0 && entries.len() > limit as usize {
        entries.truncate(limit as usize);
        return true;
    }
    false
}

fn snapshot(store: ProjectIndexStore, path: &Path) -> ProjectIndexState {
    ProjectIndexState {
        entries: store.entries,
        retention_limit: store.retention_limit,
        path: path.to_string_lossy().into_owned(),
    }
}

fn load_store_with_migration(
    path: &Path,
    legacy_entries: Option<Vec<ProjectIndexEntry>>,
    legacy_limit: Option<u32>,
) -> Result<ProjectIndexState, String> {
    let mut store = read_store_path(path)?;
    let mut changed = false;

    if store.retention_limit.is_none() {
        if let Some(limit) = legacy_limit {
            store.retention_limit = Some(limit);
            changed = true;
        }
    }

    if let Some(legacy) = legacy_entries {
        let mut merged_any = false;
        for candidate in legacy.into_iter().filter_map(normalize_entry) {
            if let Some(existing) = store
                .entries
                .iter_mut()
                .find(|item| item.path == candidate.path)
            {
                if candidate.at > existing.at {
                    existing.at = candidate.at;
                    existing.name = candidate.name;
                    if candidate.project_name.is_some() {
                        existing.project_name = candidate.project_name;
                    }
                    if candidate.source.is_some() {
                        existing.source = candidate.source;
                    }
                    merged_any = true;
                } else {
                    if existing.source.is_none() && candidate.source.is_some() {
                        existing.source = candidate.source;
                        merged_any = true;
                    }
                    if existing.project_name.is_none() && candidate.project_name.is_some() {
                        existing.project_name = candidate.project_name;
                        merged_any = true;
                    }
                }
            } else {
                store.entries.push(candidate);
                merged_any = true;
            }
        }
        if merged_any {
            store
                .entries
                .sort_by_key(|entry| std::cmp::Reverse(entry.at));
            let effective_limit = store
                .retention_limit
                .or(legacy_limit)
                .unwrap_or(DEFAULT_RETENTION_LIMIT);
            trim_entries(&mut store.entries, effective_limit);
            changed = true;
        }
    }

    if changed {
        crate::write_model_store_path(path, &store)?;
    }

    Ok(snapshot(store, path))
}

fn upsert_entry_path(
    path: &Path,
    entry: ProjectIndexEntry,
    replaced_path: Option<String>,
    limit: Option<u32>,
) -> Result<ProjectIndexState, String> {
    let mut entry = normalize_entry(entry).ok_or_else(|| "项目索引记录无效".to_string())?;
    let mut store = read_store_path(path)?;
    let replaced = non_empty(replaced_path);
    let previous = store.entries.iter().find(|item| item.path == entry.path);
    if entry.project_name.is_none() && replaced.is_none() && entry.path.starts_with("template:") {
        entry.project_name = previous.and_then(|item| item.project_name.clone());
    }
    if entry.source.is_none() {
        entry.source = previous.and_then(|item| item.source.clone());
    }
    if let Some(project_name) = &entry.project_name {
        entry.name = project_name.clone();
    }

    store
        .entries
        .retain(|item| item.path != entry.path && replaced.as_deref() != Some(item.path.as_str()));
    store.entries.insert(0, entry);

    if store.retention_limit.is_none() {
        store.retention_limit = limit;
    }
    let effective_limit = limit
        .or(store.retention_limit)
        .unwrap_or(DEFAULT_RETENTION_LIMIT);
    trim_entries(&mut store.entries, effective_limit);

    crate::write_model_store_path(path, &store)?;
    Ok(snapshot(store, path))
}

fn remove_entries_path(path: &Path, paths: Vec<String>) -> Result<ProjectIndexState, String> {
    let mut store = read_store_path(path)?;
    let targets: HashSet<String> = paths.into_iter().collect();
    if targets.is_empty() {
        return Ok(snapshot(store, path));
    }
    let before = store.entries.len();
    store.entries.retain(|item| !targets.contains(&item.path));
    if store.entries.len() != before {
        crate::write_model_store_path(path, &store)?;
    }
    Ok(snapshot(store, path))
}

fn clear_entries_path(path: &Path) -> Result<ProjectIndexState, String> {
    let mut store = read_store_path(path)?;
    if !store.entries.is_empty() {
        store.entries.clear();
        crate::write_model_store_path(path, &store)?;
    }
    Ok(snapshot(store, path))
}

fn trim_store_path(path: &Path, limit: u32) -> Result<ProjectIndexState, String> {
    let mut store = read_store_path(path)?;
    let limit_changed = store.retention_limit != Some(limit);
    store.retention_limit = Some(limit);
    let trimmed = trim_entries(&mut store.entries, limit);
    if limit_changed || trimmed {
        crate::write_model_store_path(path, &store)?;
    }
    Ok(snapshot(store, path))
}

#[tauri::command]
pub async fn load_project_index(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    legacy_entries: Option<Vec<ProjectIndexEntry>>,
    legacy_limit: Option<u32>,
) -> Result<ProjectIndexState, String> {
    super::ensure_main_window(&window)?;
    let path = project_index_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = PROJECT_INDEX_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        load_store_with_migration(&path, legacy_entries, legacy_limit)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn upsert_project_index_entry(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    entry: ProjectIndexEntry,
    replaced_path: Option<String>,
    limit: Option<u32>,
) -> Result<ProjectIndexState, String> {
    super::ensure_main_window(&window)?;
    let path = project_index_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = PROJECT_INDEX_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        upsert_entry_path(&path, entry, replaced_path, limit)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn remove_project_index_entries(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    paths: Vec<String>,
) -> Result<ProjectIndexState, String> {
    super::ensure_main_window(&window)?;
    let path = project_index_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = PROJECT_INDEX_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        remove_entries_path(&path, paths)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn clear_project_index(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<ProjectIndexState, String> {
    super::ensure_main_window(&window)?;
    let path = project_index_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = PROJECT_INDEX_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        clear_entries_path(&path)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn trim_project_index(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    limit: u32,
) -> Result<ProjectIndexState, String> {
    super::ensure_main_window(&window)?;
    let path = project_index_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = PROJECT_INDEX_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        trim_store_path(&path, limit)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    fn temp_index_path() -> PathBuf {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        std::env::temp_dir().join(format!(
            "keyskin-project-index-{}-{}.json",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ))
    }

    fn entry(path: &str, name: &str, at: u64, source: Option<&str>) -> ProjectIndexEntry {
        ProjectIndexEntry {
            path: path.into(),
            name: name.into(),
            project_name: None,
            at,
            source: source.map(Into::into),
        }
    }

    #[test]
    fn migration_merges_multiple_instances_dedupes_and_preserves_metadata() {
        let path = temp_index_path();
        let first = load_store_with_migration(
            &path,
            Some(vec![
                entry("/skins/a.bds", "A.bds", 200, Some("/src/a")),
                entry("/skins/b.bds", "B.bds", 100, None),
            ]),
            Some(27),
        )
        .unwrap();
        assert_eq!(first.entries.len(), 2);
        assert_eq!(first.retention_limit, Some(27));

        // Second instance migrates its legacy localStorage entries into the same unified index.
        let merged = load_store_with_migration(
            &path,
            Some(vec![
                entry("/skins/c.bds", "C.bds", 300, Some("/src/c")),
                ProjectIndexEntry {
                    path: "/skins/a.bds".into(),
                    name: "A-old.bds".into(),
                    project_name: Some("自定义A".into()),
                    at: 150,
                    source: None,
                },
                entry("/skins/b.bds", "B-new.bds", 250, Some("/src/b")),
            ]),
            Some(5),
        )
        .unwrap();

        assert_eq!(
            merged
                .entries
                .iter()
                .map(|item| item.path.as_str())
                .collect::<Vec<_>>(),
            vec!["/skins/c.bds", "/skins/b.bds", "/skins/a.bds"]
        );
        assert_eq!(merged.retention_limit, Some(27));
        assert_eq!(merged.entries[1].name, "B-new.bds");
        assert_eq!(merged.entries[1].source.as_deref(), Some("/src/b"));
        // Newer timestamp on /skins/a.bds is kept while missing project_name is backfilled.
        assert_eq!(merged.entries[2].at, 200);
        assert_eq!(merged.entries[2].name, "A.bds");
        assert_eq!(merged.entries[2].source.as_deref(), Some("/src/a"));
        assert_eq!(merged.entries[2].project_name.as_deref(), Some("自定义A"));

        fs::remove_file(path).unwrap();
    }

    #[test]
    fn upsert_remove_trim_and_clear_operate_atomically_across_calls() {
        let path = temp_index_path();
        upsert_entry_path(
            &path,
            entry("template:celadon-dew:1", "青瓷玉露", 10, Some("/src/t1")),
            None,
            Some(27),
        )
        .unwrap();
        // Reopening without source preserves the existing source link.
        let preserved = upsert_entry_path(
            &path,
            entry("template:celadon-dew:1", "青瓷玉露", 20, None),
            None,
            Some(27),
        )
        .unwrap();
        assert_eq!(preserved.entries[0].source.as_deref(), Some("/src/t1"));

        // First save replaces template entry with concrete file path and keeps source.
        let replaced = upsert_entry_path(
            &path,
            entry("/skins/custom.bds", "custom.bds", 30, Some("/src/t1")),
            Some("template:celadon-dew:1".into()),
            Some(27),
        )
        .unwrap();
        assert_eq!(replaced.entries.len(), 1);
        assert_eq!(replaced.entries[0].path, "/skins/custom.bds");

        upsert_entry_path(
            &path,
            entry("/skins/2.bds", "2.bds", 40, None),
            None,
            Some(27),
        )
        .unwrap();
        upsert_entry_path(
            &path,
            entry("/skins/3.bds", "3.bds", 50, None),
            None,
            Some(27),
        )
        .unwrap();

        let trimmed = trim_store_path(&path, 2).unwrap();
        assert_eq!(
            trimmed
                .entries
                .iter()
                .map(|item| item.path.as_str())
                .collect::<Vec<_>>(),
            vec!["/skins/3.bds", "/skins/2.bds"]
        );
        assert_eq!(trimmed.retention_limit, Some(2));

        let removed = remove_entries_path(&path, vec!["/skins/3.bds".into()]).unwrap();
        assert_eq!(removed.entries.len(), 1);
        assert_eq!(removed.entries[0].path, "/skins/2.bds");

        let cleared = clear_entries_path(&path).unwrap();
        assert!(cleared.entries.is_empty());
        assert_eq!(cleared.retention_limit, Some(2));

        fs::remove_file(path).unwrap();
    }
}
