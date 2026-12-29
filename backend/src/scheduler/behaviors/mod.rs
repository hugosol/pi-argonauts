//! Shared Behavior identities, catalog and revision-checked editing.
pub(crate) mod script_host;
use super::{DirectoryError, DefinitionRevision, JsonObject, edit_error, prepare_directory, read_files, with_definitions, check_behavior_references};
use crate::files::{FileAccess, PublishMode};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, path::Path};


#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Behavior {
    pub(crate) id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    group: Option<String>,
    pub(crate) name: String,
    #[serde(default = "default_visible")]
    pub(crate) visible: bool,
    pub(super) when: String,
    pub(super) description: String,
    pub(super) input_rule: String,
    pub(super) output_rule: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) task_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) map_file: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) script: Option<String>,
}

fn default_visible() -> bool { true }

impl Behavior {
    pub(super) fn validate_target(&self) -> Result<(), DirectoryError> {
        if !crate::tasks::valid_group(self.group.as_deref()) {
            return Err(edit_error("group-invalid", "分组名称不能为空或包含首尾空白。"));
        }
        if [self.task_id.is_some(), self.map_file.is_some(), self.script.is_some()].into_iter().filter(|present| *present).count() > 1 {
            return Err(edit_error("behavior-invalid", "Behavior 的 task_id、map_file 与 script 互斥；请只选择一个执行目标。"));
        }
        if self.script.as_deref().is_some_and(|script| {
            script.is_empty() || script.contains(['\\', ':', '\0']) || !script.ends_with(".ts")
                || script.split('/').any(|part| part.is_empty() || part == "." || part == "..")
                || !Path::new(script).is_relative()
        }) {
            return Err(edit_error("behavior-invalid", "script 必须是 scripts 目录内的相对 .ts 路径，不允许绝对路径或目录穿越。"));
        }
        Ok(())
    }
}

#[derive(Serialize)]
pub(crate) struct BehaviorProblem {
    code: &'static str,
    pub(crate) message: String,
    files: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) behavior_id: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct BehaviorCatalog {
    pub(crate) behaviors: Vec<Behavior>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) problems: Vec<BehaviorProblem>,
}

fn behavior_directory_error(error: DirectoryError) -> DirectoryError {
    DirectoryError {
        code: match error.code {
            "map-directory-create-failed" => "behavior-directory-create-failed",
            "map-directory-link-rejected" => "behavior-directory-link-rejected",
            _ => "behavior-directory-read-failed",
        },
        message: error.message.replacen("Map 目录", "共享 Behavior 目录", 1),
    }
}

pub(crate) fn read_behaviors(access: &FileAccess, directory: &Path) -> Result<BehaviorCatalog, DirectoryError> {
    // Reuse the Map directory boundary: only direct regular JSON files, no links
    // or reparse-point ancestors. Identity belongs to the parsed id, not the name.
    let files = read_files(access, directory).map_err(behavior_directory_error)?;
    let mut behaviors = Vec::with_capacity(files.files.len());
    let mut problems = Vec::new();
    let mut identities: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for name in files.files {
        let bytes = match access.read(directory.join(&name)) {
            Ok(bytes) => bytes,
            Err(error) => {
                problems.push(BehaviorProblem { code: "behavior-read-failed", message: format!("共享 Behavior {name} 读取失败：{error}"), files: vec![name], behavior_id: None });
                continue;
            }
        };
        let behavior: Behavior = match serde_json::from_slice::<JsonObject<Behavior>>(&bytes) {
            Ok(JsonObject(behavior)) => behavior,
            Err(error) => {
                let behavior_id = serde_json::from_slice::<serde_json::Value>(&bytes).ok()
                    .and_then(|value| value.get("id").and_then(|id| id.as_str()).map(str::to_owned));
                problems.push(BehaviorProblem { code: "behavior-invalid", message: format!("共享 Behavior {name} 结构无效：{error}"), files: vec![name], behavior_id });
                continue;
            }
        };
        if let Err(error) = behavior.validate_target() {
            problems.push(BehaviorProblem { code: error.code, message: format!("共享 Behavior {name}：{}", error.message), files: vec![name], behavior_id: Some(behavior.id) });
            continue;
        }
        identities.entry(behavior.id.clone()).or_default().push(name);
        behaviors.push(behavior);
    }
    // Even an invalid definition can declare an identity. Never hide that
    // ambiguity by choosing the remaining valid file as a winner.
    for problem in &problems {
        if let Some(id) = &problem.behavior_id {
            identities.entry(id.clone()).or_default().extend(problem.files.iter().cloned());
        }
    }
    behaviors.retain(|behavior| identities[&behavior.id].len() == 1);
    let mut conflicts = Vec::new();
    for (id, mut names) in identities {
        if names.len() > 1 {
            names.sort();
            conflicts.push(BehaviorProblem { code: "behavior-id-conflict", message: format!("共享 Behavior ID 冲突：{id}；相关文件：{}", names.join("、")), files: names, behavior_id: Some(id) });
        }
    }
    conflicts.extend(problems);
    Ok(BehaviorCatalog { behaviors, problems: conflicts })
}

/// Resolve the shared identity with the same conflict and directory checks as
/// the public catalog; a Behavior ID is never a filename or a Task name.
pub(crate) fn resolve_behavior(directory: &Path, id: &str) -> Result<Behavior, DirectoryError> {
    with_definitions(&[directory.to_owned()], "behavior-directory-read-failed", |access| {
        let catalog = read_behaviors(access, directory)?;
        if let Some(problem) = catalog.problems.into_iter().find(|problem| problem.behavior_id.as_deref() == Some(id) || problem.behavior_id.is_none()) {
            return Err(edit_error("behavior-invalid", problem.message));
        }
        catalog.behaviors.into_iter().find(|behavior| behavior.id == id)
            .ok_or_else(|| edit_error("behavior-not-found", "目标 Behavior 不存在。"))
    })
}
pub(crate) async fn list_behaviors(state: crate::AppState) -> Result<BehaviorCatalog, DirectoryError> {

    match tokio::task::spawn_blocking(move || with_definitions(&[state.behavior_directory.clone()], "behavior-directory-read-failed", |access| read_behaviors(access, &state.behavior_directory))).await {
        Ok(Ok(catalog)) => Ok(catalog),
        Ok(Err(error)) => Err(error),
        Err(error) => Err(DirectoryError { code: "behavior-directory-read-failed", message: format!("共享 Behavior 目录读取失败：{error}") }),
    }
}
static NEXT_FILE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BehaviorIdentity { id: String }
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BehaviorSave {
    id: String,
    content: String,
    revision: Option<DefinitionRevision>,
}
// Resolve identity from current files, never from an ID interpreted as a path.
fn behavior_target(access: &FileAccess, directory: &Path, id: &str) -> Result<Option<DefinitionRevision>, DirectoryError> {
    let catalog = read_behaviors(access, directory)?;
    if let Some(problem) = catalog.problems.iter().find(|problem| problem.behavior_id.as_deref() == Some(id)) {
        return Err(edit_error("behavior-conflict", format!("{}；请重新加载。", problem.message)));
    }
    for file in read_files(access, directory).map_err(behavior_directory_error)?.files {
        let path = directory.join(&file);
        let metadata = access.symlink_metadata(&path).map_err(|e| edit_error("behavior-conflict", format!("Behavior 已变化：{e}；请重新加载。")))?;
        if !metadata.is_file() || crate::docks::browse::is_link_like(&metadata) {
            return Err(edit_error("behavior-conflict", "Behavior 文件已变化；请重新加载。"));
        }
        let original = access.read_to_string(path).map_err(|e| edit_error("behavior-read-failed", format!("Behavior 读取失败：{e}")))?;
        if serde_json::from_str::<serde_json::Value>(&original).ok().and_then(|value| value.get("id").and_then(|v| v.as_str()).map(str::to_owned)).as_deref() == Some(id) {
            return Ok(Some(DefinitionRevision { file, original }));
        }
    }
    Ok(None)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BehaviorDelete {
    id: String,
    revision: DefinitionRevision,
}

async fn with_behavior_delete<T: Send + 'static>(
    state: crate::AppState,
    operation: impl FnOnce(&FileAccess, &crate::AppState) -> Result<T, DirectoryError> + Send + 'static,
) -> Result<T, DirectoryError> {
    // Trigger saves validate Behaviors before publication. Take their edit lock first,
    // and keep it in the blocking job even if the HTTP request is dropped.
    let edit = state.triggers.edit.clone().lock_owned().await;
    tokio::task::spawn_blocking(move || {
        let _edit = edit;
        let paths = [state.behavior_directory.clone(), state.map_directory.clone(), state.triggers.path.clone()];
        with_definitions(&paths, "behavior-delete-failed", |access| operation(access, &state))
    }).await.map_err(|error| edit_error("behavior-delete-failed", error.to_string()))?
}

pub(crate) async fn check_behavior_delete(state: crate::AppState, identity: BehaviorIdentity) -> Result<serde_json::Value, DirectoryError> {
    with_behavior_delete(state, move |access, state| {
        let revision = behavior_target(access, &state.behavior_directory, &identity.id)?
            .ok_or_else(|| edit_error("behavior-conflict", "Behavior 已移除；请重新加载。"))?;
        check_behavior_references(access, &state.map_directory, &state.triggers.path, &identity.id)?;
        Ok(serde_json::json!({ "id": identity.id, "revision": revision }))
    }).await
}

pub(crate) async fn delete_behavior(state: crate::AppState, target: BehaviorDelete) -> Result<BehaviorCatalog, DirectoryError> {
    with_behavior_delete(state, move |access, state| {
        // Never carry the pre-confirmation reference result into this request.
        let root = prepare_directory(access, &state.behavior_directory).map_err(behavior_directory_error)?;
        let check_target = || -> Result<(), DirectoryError> {
            if behavior_target(access, &root, &target.id)?.as_ref() != Some(&target.revision) {
                return Err(edit_error("behavior-conflict", "Behavior 文件已变化或移除；请重新加载后再删除。"));
            }
            Ok(())
        };
        check_target()?;
        check_behavior_references(access, &state.map_directory, &state.triggers.path, &target.id)?;
        check_target()?;
        access.remove_file(root.join(&target.revision.file))
            .map_err(|error| edit_error("behavior-delete-failed", format!("Behavior {} 删除失败：{error}", target.revision.file)))?;
        read_behaviors(access, &root)
    }).await
}

pub(crate) fn new_behavior() -> serde_json::Value {
    // Compile the documentation example into the application; no runtime repo access.
    let mut example: serde_json::Value = serde_json::from_str(include_str!("../../../../docs/example/behaviors/weather-capability.json")).expect("bundled weather example");
    example.as_object_mut().expect("example object").remove("id");
    example
}

pub(crate) async fn edit_behavior(state: crate::AppState, identity: BehaviorIdentity) -> Result<serde_json::Value, DirectoryError> {
    match tokio::task::spawn_blocking(move || with_definitions(&[state.behavior_directory.clone()], "behavior-write-failed", |access| {
        let revision = behavior_target(access, &state.behavior_directory, &identity.id)?
            .ok_or_else(|| edit_error("behavior-conflict", "Behavior 已移除；请重新加载。"))?;
        let mut content: serde_json::Value = serde_json::from_str(&revision.original)
            .map_err(|e| edit_error("behavior-invalid", format!("Behavior JSON 无效：{e}")))?;
        content.as_object_mut().ok_or_else(|| edit_error("behavior-invalid", "Behavior 必须为 JSON 对象。"))?.remove("id");
        Ok::<_, DirectoryError>(serde_json::json!({ "id": identity.id, "content": content, "revision": revision }))
    })).await {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(error)) => Err(error),
        Err(error) => Err(edit_error("behavior-read-failed", error.to_string())),
    }
}

pub(crate) async fn save_behavior(state: crate::AppState, draft: BehaviorSave) -> Result<Behavior, DirectoryError> {
    match tokio::task::spawn_blocking(move || save_behavior_definition(&state, draft, false)).await {
        Ok(Ok(behavior)) => Ok(behavior),
        Ok(Err(error)) => Err(error),
        Err(error) => Err(edit_error("behavior-write-failed", error.to_string())),
    }
}

fn save_behavior_definition(state: &crate::AppState, draft: BehaviorSave, unique_binding: bool) -> Result<Behavior, DirectoryError> {
    with_definitions(&[state.behavior_directory.clone()], "behavior-write-failed", |access| {
        if draft.id.is_empty() { return Err(edit_error("behavior-invalid", "Behavior ID 不能为空。")); }
        let mut content: serde_json::Value = serde_json::from_str(&draft.content)
            .map_err(|e| edit_error("behavior-invalid", format!("Behavior JSON 无效：{e}")))?;
        let object = content.as_object_mut().ok_or_else(|| edit_error("behavior-invalid", "Behavior 内容必须为 JSON 对象。"))?;
        if object.contains_key("id") { return Err(edit_error("behavior-invalid", "请移除 Behavior 内容中的顶层 id；使用独立 Behavior ID。")); }
        if !object.contains_key("group") {
            if let Some(revision) = behavior_target(access, &state.behavior_directory, &draft.id)? {
                let JsonObject(existing): JsonObject<Behavior> = serde_json::from_str(&revision.original)
                    .map_err(|error| edit_error("behavior-invalid", error.to_string()))?;
                if let Some(group) = existing.group { object.insert("group".into(), group.into()); }
            }
        }
        object.insert("id".into(), serde_json::Value::String(draft.id.clone()));
        let JsonObject(behavior): JsonObject<Behavior> = serde_path_to_error::deserialize(content)
            .map_err(|e| edit_error("behavior-invalid", format!("Behavior 结构无效：{e}")))?;
        behavior.validate_target()?;
        let bytes = serde_json::to_vec_pretty(&behavior).map_err(|e| edit_error("behavior-write-failed", e.to_string()))?;
        let root = prepare_directory(access, &state.behavior_directory).map_err(behavior_directory_error)?;
        let check = || -> Result<(), DirectoryError> {
            prepare_directory(access, &root).map_err(behavior_directory_error)?;
            let current = behavior_target(access, &root, &draft.id)?;
            if unique_binding {
                let catalog = read_behaviors(access, &root)?;
                if !catalog.problems.is_empty() { return Err(edit_error("ambiguous-request", "Behavior 目录包含无法排除身份或绑定冲突的定义。")); }
                if catalog.behaviors.iter().any(|existing| (draft.revision.is_none() || existing.id != behavior.id) && ((behavior.task_id.is_some() && behavior.task_id == existing.task_id) || (behavior.map_file.is_some() && behavior.map_file == existing.map_file))) {
                    return Err(edit_error("target-conflict", "该目标已有 Behavior 绑定；不复用或覆盖。"));
                }
            }
            if draft.revision.is_none() && current.is_some() {
                return Err(edit_error("behavior-conflict", "Behavior ID 已存在；请使用不同 ID 或重新加载。"));
            }
            if draft.revision != current { return Err(edit_error("behavior-conflict", "Behavior 文件已变化或移除；请重新加载后再编辑。")); }
            Ok(())
        };
        check()?;
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
        let serial = NEXT_FILE.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let name = format!("behavior-{stamp}-{}-{serial}", std::process::id());
        let target = root.join(draft.revision.as_ref().map_or_else(|| format!("{name}.json"), |revision| revision.file.clone()));
        let mode = if draft.revision.is_some() { PublishMode::Replace } else { PublishMode::Create };
        access.publish_checked(&target, &bytes, mode, |_| check(),
            |error| edit_error("behavior-write-failed", format!("Behavior 写入失败：{error}")))?;
        Ok(behavior)
    })
}
pub(crate) async fn set_behavior_group(state: crate::AppState, id: String, input: crate::tasks::GroupInput) -> Result<serde_json::Value, DirectoryError> {
    if !crate::tasks::valid_group(input.group.as_deref()) {
        return Err(edit_error("group-invalid", "分组名称不能为空或包含首尾空白。"));
    }
    match tokio::task::spawn_blocking(move || with_definitions(&[state.behavior_directory.clone()], "behavior-write-failed", |access| {
        let revision = behavior_target(access, &state.behavior_directory, &id)?
            .ok_or_else(|| edit_error("behavior-conflict", "Behavior 已移除；请重新加载。"))?;
        let JsonObject(mut behavior): JsonObject<Behavior> = serde_json::from_str(&revision.original)
            .map_err(|error| edit_error("behavior-invalid", error.to_string()))?;
        behavior.validate_target()?;
        behavior.group = input.group;
        let bytes = serde_json::to_vec_pretty(&behavior).map_err(|error| edit_error("behavior-write-failed", error.to_string()))?;
        let root = prepare_directory(access, &state.behavior_directory).map_err(behavior_directory_error)?;
        access.publish_checked(&root.join(&revision.file), &bytes, PublishMode::Replace, |_| {
            if behavior_target(access, &state.behavior_directory, &id)?.as_ref() != Some(&revision) {
                return Err(edit_error("behavior-conflict", "Behavior 文件已变化；请重新加载。"));
            }
            Ok(())
        }, |error| edit_error("behavior-write-failed", error.to_string()))?;
        let mut value = serde_json::to_value(behavior).map_err(|error| edit_error("behavior-write-failed", error.to_string()))?;
        value["revision"] = serde_json::json!({"file":revision.file,"original":String::from_utf8(bytes).expect("JSON is UTF-8")});
        Ok(value)
    })).await {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(error)) => Err(error),
        Err(error) => Err(edit_error("behavior-write-failed", error.to_string())),
    }
}
