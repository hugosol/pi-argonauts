//! Hand-maintained option metadata. Each operation loads one complete, validated snapshot.
//! No generated defaults, watcher, or stale-cache fallback.
use crate::tasks::{Harness, Task, TaskError, TaskType};
use serde::{Deserialize, Serialize};
use std::{collections::{BTreeMap, BTreeSet}, path::Path};

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Catalog {
    pub harnesses: Vec<HarnessOption>,
    pub models: Vec<ModelOption>,
    pub skills: Vec<SkillOption>,
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct HarnessOption {
    pub id: Harness,
    pub label: String,
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ModelOption {
    pub id: String,
    pub label: String,
    pub provider_model: Option<String>,
    #[serde(default)]
    pub thinking: BTreeMap<String, Vec<String>>,
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SkillOption {
    pub id: String,
    pub label: String,
    pub native_name: String,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskOptions {
    harnesses: Vec<String>,
    models: Vec<String>,
    thinking: BTreeMap<String, BTreeMap<String, Vec<String>>>,
    skills: Vec<String>,
    labels: BTreeMap<String, BTreeMap<String, String>>,
}

/// Runtime context is supplied by the launch owner, never by extension metadata.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExecutionRole {
    #[serde(alias = "chiefDelegated")]
    Standalone,
    Manager,
    Node,
    NestedManager,
    Chief,
}

impl From<TaskType> for ExecutionRole {
    fn from(task_type: TaskType) -> Self {
        match task_type { TaskType::Normal => Self::Standalone, TaskType::Manager => Self::Manager, TaskType::Chief => Self::Chief }
    }
}

#[derive(Clone, Copy, Serialize)]
pub(crate) struct ExtensionScope {
    pub(crate) role: ExecutionRole,
    delivery: Option<DeliveryMode>,
}

impl From<ExecutionRole> for ExtensionScope {
    fn from(role: ExecutionRole) -> Self {
        let delivery = matches!(role, ExecutionRole::Node | ExecutionRole::NestedManager)
            .then_some(DeliveryMode::Stepped);
        Self { role, delivery }
    }
}

impl ExtensionScope {
    pub(crate) fn with_single_delivery(self) -> Self { Self { delivery: Some(DeliveryMode::Single), ..self } }

    pub(crate) fn has_business_tools(self) -> bool { self.delivery.is_some() }

    pub(crate) fn applies_to(self, id: &str, tui: bool) -> bool {
        match id {
            "omp-node-agent" | "pi-node-agent" => self.delivery == Some(DeliveryMode::Stepped),
            "omp-chief-report" | "pi-chief-report" => self.delivery == Some(DeliveryMode::Single),
            "omp-herdr-agent-state" | "pi-herdr-agent-state" => tui,
            _ => true,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
enum DeliveryMode { Stepped, Single }

impl Catalog {
    pub fn load(path: &Path) -> Result<Self, TaskError> {
        Self::parse(path, &Self::read(path)?)
    }

    pub(super) fn read(path: &Path) -> Result<String, TaskError> {
        crate::files::FileStore::default().read_to_string(path)
            .map_err(|error| TaskError::Metadata(format!("选项元数据 {}：读取失败：{error}", path.display())))
    }

    pub(super) fn parse(path: &Path, raw: &str) -> Result<Self, TaskError> {
        let result = (|| -> Result<Self, String> {
            let catalog: Self = toml::from_str(raw).map_err(|e| format!("TOML：{e}"))?;
            catalog.validate()?;
            Ok(catalog)
        })();
        result.map_err(|reason| {
            TaskError::Metadata(format!("选项元数据 {}：{reason}", path.display()))
        })
    }

    fn validate(&self) -> Result<(), String> {
        fn identifiers<'a>(
            items: impl Iterator<Item = (&'a str, &'a str)>,
            kind: &str,
        ) -> Result<(), String> {
            let mut seen = BTreeSet::new();
            for (id, label) in items {
                if id.trim().is_empty() || id.trim() != id || label.trim().is_empty() {
                    return Err(format!("{kind} 标识或显示名称为空/含首尾空白：{id:?}"));
                }
                if !seen.insert(id) {
                    return Err(format!("{kind} 重复标识：{id}"));
                }
            }
            Ok(())
        }
        identifiers(
            self.harnesses.iter().map(|v| (v.id.label(), v.label.as_str())),
            "harness",
        )?;
        identifiers(
            self.models
                .iter()
                .map(|v| (v.id.as_str(), v.label.as_str())),
            "model",
        )?;
        identifiers(
            self.skills
                .iter()
                .map(|v| (v.id.as_str(), v.label.as_str())),
            "skill",
        )?;
        if self.harnesses.is_empty() {
            return Err("harnesses 不能为空".into());
        }
        if !self.models.iter().any(|v| v.id == "default") {
            return Err("models 缺少 default".into());
        }
        for model in &self.models {
            if model.id == "default" {
                if model.provider_model.is_some() || !model.thinking.is_empty() {
                    return Err("default 模型不能指定 provider_model 或 thinking 覆盖".into());
                }
                continue;
            }
            let mapping = model.provider_model.as_deref().unwrap_or("");
            if !mapping.split_once('/').is_some_and(|(provider, name)| {
                !provider.trim().is_empty() && !name.trim().is_empty()
            }) || mapping.trim() != mapping
            {
                return Err(format!("model {} 需要完整 provider/model 映射", model.id));
            }
            if model.thinking.is_empty() {
                return Err(format!("model {} 缺少 harness 适用关系", model.id));
            }
            for (harness, levels) in &model.thinking {
                if !self.harnesses.iter().any(|v| v.id.label() == harness) {
                    return Err(format!("model {} 引用未知 harness {harness}", model.id));
                }
                let mut seen = BTreeSet::new();
                for level in levels {
                    if level.trim().is_empty()
                        || level.trim() != level
                        || level == "default"
                        || !seen.insert(level)
                    {
                        return Err(format!(
                            "model {} / {harness} thinking 非法或重复：{level:?}",
                            model.id
                        ));
                    }
                }
            }
        }
        for skill in &self.skills {
            if skill.native_name.trim().is_empty()
                || skill.native_name.contains(char::is_whitespace)
            {
                return Err(format!("skill {} 的 native_name 无效", skill.id));
            }
        }
        Ok(())
    }

    pub fn supported_thinking(&self, harness: Harness, model: &str) -> &[String] {
        self.models
            .iter()
            .find(|v| v.id == model)
            .and_then(|v| v.thinking.get(harness.label()))
            .map(Vec::as_slice)
            .unwrap_or(&[])
    }

    pub fn validate_selection(
        &self,
        harness: Harness,
        model: &str,
        thinking: &str,
        skill: Option<&str>,
    ) -> Result<(), TaskError> {
        if !self.harnesses.iter().any(|v| v.id == harness) {
            return Err(TaskError::UnknownHarness(harness.label().into()));
        }
        let selected = self
            .models
            .iter()
            .find(|v| v.id == model)
            .filter(|v| v.id == "default" || v.thinking.contains_key(harness.label()))
            .ok_or_else(|| TaskError::UnknownModel(model.into()))?;
        if selected.id == "default" && thinking != "default" {
            return Err(TaskError::ThinkingRequiresDefaultModel);
        }
        if thinking != "default" {
            if !self.models.iter().any(|v| {
                v.thinking
                    .values()
                    .any(|levels| levels.iter().any(|level| level == thinking))
            }) {
                return Err(TaskError::UnknownThinking(thinking.into()));
            }
            if !self
                .supported_thinking(harness, model)
                .iter()
                .any(|v| v == thinking)
            {
                return Err(TaskError::ThinkingUnsupported {
                    harness,
                    model: model.into(),
                    thinking: thinking.into(),
                    supported: self.supported_thinking(harness, model).to_vec(),
                });
            }
        }
        if let Some(skill) = skill {
            if harness == Harness::PiDurable { return Err(TaskError::DurableOptionsUnsupported); }
            if !self.skills.iter().any(|v| v.id == skill) {
                return Err(TaskError::UnknownSkill(skill.into()));
            }
        }
        Ok(())
    }

    pub fn options(&self) -> TaskOptions {
        let mut thinking = BTreeMap::new();
        for harness in &self.harnesses {
            let mut models = BTreeMap::new();
            for model in &self.models {
                if model.id == "default" || model.thinking.contains_key(harness.id.label()) {
                    models.insert(
                        model.id.clone(),
                        self.supported_thinking(harness.id, &model.id).to_vec(),
                    );
                }
            }
            thinking.insert(harness.id.label().into(), models);
        }
        let labels = BTreeMap::from([
            (
                "harnesses".into(),
                self.harnesses
                    .iter()
                    .map(|v| (v.id.label().into(), v.label.clone()))
                    .collect(),
            ),
            (
                "models".into(),
                self.models
                    .iter()
                    .map(|v| (v.id.clone(), v.label.clone()))
                    .collect(),
            ),
            (
                "skills".into(),
                self.skills
                    .iter()
                    .map(|v| (v.id.clone(), v.label.clone()))
                    .collect(),
            ),
        ]);
        TaskOptions {
            harnesses: self.harnesses.iter().map(|v| v.id.label().into()).collect(),
            models: self.models.iter().map(|v| v.id.clone()).collect(),
            skills: self.skills.iter().map(|v| v.id.clone()).collect(),
            thinking,
            labels,
        }
    }

    pub(crate) fn resolve_trigger_for_launch(&self, task: &Task, send_initial_message: bool) -> Result<ResolvedTriggerConfig, TaskError> {
        let skill = task.trigger.skill.as_deref().filter(|_| send_initial_message);
        self.validate_selection(task.harness, &task.trigger.model, &task.trigger.thinking, skill)?;
        Ok(ResolvedTriggerConfig {
            provider_model: self.models.iter()
                .find(|v| v.id == task.trigger.model)
                .and_then(|v| v.provider_model.clone()),
            thinking: (task.trigger.thinking != "default").then(|| task.trigger.thinking.clone()),
            native_skill: skill.and_then(|id| self.skills.iter().find(|v| v.id == id))
                .map(|v| v.native_name.clone()),
        })
    }

}

#[derive(Serialize)]
pub(crate) struct ResolvedPreset {
    pub(crate) scope: ExtensionScope,
    pub(crate) trigger: ResolvedTriggerConfig,
    pub(crate) env: ResolvedEnvConfig,
}

#[derive(Serialize)]
pub(crate) struct ResolvedEnvConfig {
    pub(crate) suite_args: Vec<String>,
    pub(crate) connect_argo_entrypoint: String,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct ResolvedTriggerConfig {
    pub provider_model: Option<String>,
    pub thinking: Option<String>,
    pub native_skill: Option<String>,
}

